/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Empty / used-up items that go back to the store when a new one is asked for
// (toner, cartridge, water jar…). Self Service -> My Asset.
//
//   asset_return_items — the words that make an item "one that comes back"
//     ("Toner" covers "HP 17A Toner"), set by whoever has
//     users.can_manage_asset_empties. No words = nothing changes anywhere.
//   asset_requisition_items.empty_* — what the employee said when asking: how
//     many empty ones they return, why not all, and who brings them.
//   asset_empties — one row per handed-over line: how many were expected back,
//     how many the store has. status 'due' until all are in, or written off.
//
// Seeing and receiving what is due: users.can_view_asset_empties. An employee
// always sees what they themselves still have to return.

import type { Express } from "express";
import type { AlertType } from "./Alerts";
import { runsBackgroundJobs } from "./jobRunner";

type Query = (sql: string, params?: any[]) => Promise<any>;
export interface Person {
  kind: "self" | "employee" | "other";
  employeeId: number | null;
  name: string | null;
  mobile: string | null;
}
type ReadPerson = (raw: any, label: string) => Promise<Person>;
interface Actor {
  id: number;
  name?: string | null;
}

const REASONS = ["first", "later", "lost"];
const REMIND_EVERY_DAYS = 7;
const round = (n: number) => Math.round(n * 100) / 100;
const bad = (message: string) => Object.assign(new Error(message), { statusCode: 400 });
const ones = (n: number, item: string) => `${n} empty ${item}`;

export async function ensureAssetEmptiesSchema(dbPool: any) {
  if (!dbPool) return;
  const run = async (sql: string) => {
    try {
      await dbPool.query(sql);
    } catch (err: any) {
      if (err.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Asset empties: " + err.message);
    }
  };
  await run("ALTER TABLE users ADD COLUMN can_view_asset_empties TINYINT(1) NOT NULL DEFAULT 0");
  await run("ALTER TABLE users ADD COLUMN can_manage_asset_empties TINYINT(1) NOT NULL DEFAULT 0");
  for (const col of [
    "empty_word VARCHAR(60) NULL",
    "empty_promised DECIMAL(10,2) NULL",
    "empty_reason VARCHAR(10) NULL",
    "empty_via_kind VARCHAR(10) NULL",
    "empty_via_employee_id INT NULL",
    "empty_via_name VARCHAR(150) NULL",
    "empty_via_mobile VARCHAR(30) NULL"
  ]) {
    await run(`ALTER TABLE asset_requisition_items ADD COLUMN ${col}`);
  }
  await run(`CREATE TABLE IF NOT EXISTS asset_return_items (
    id INT AUTO_INCREMENT PRIMARY KEY,
    group_id INT NOT NULL DEFAULT 1,
    word VARCHAR(60) NOT NULL,
    strict TINYINT(1) NOT NULL DEFAULT 0,
    created_by INT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uniq_asset_return_word (group_id, word)
  )`);
  await run(`CREATE TABLE IF NOT EXISTS asset_empties (
    id INT AUTO_INCREMENT PRIMARY KEY,
    group_id INT NOT NULL DEFAULT 1,
    requisition_id INT NOT NULL,
    requisition_item_id INT NOT NULL,
    employee_user_id INT NOT NULL,
    word VARCHAR(60) NOT NULL,
    item_name VARCHAR(150) NOT NULL,
    unit VARCHAR(50) NULL,
    expected DECIMAL(10,2) NOT NULL,
    received DECIMAL(10,2) NOT NULL DEFAULT 0,
    reason VARCHAR(10) NULL,
    status VARCHAR(12) NOT NULL DEFAULT 'due',
    sent_at DATETIME NULL,
    via_kind VARCHAR(10) NULL,
    via_employee_id INT NULL,
    via_name VARCHAR(150) NULL,
    via_mobile VARCHAR(30) NULL,
    reminded_at DATETIME NULL,
    closed_by INT NULL,
    closed_at DATETIME NULL,
    write_off_reason VARCHAR(300) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uniq_asset_empty_item (requisition_item_id),
    INDEX idx_asset_empties_due (group_id, status),
    INDEX idx_asset_empties_person (employee_user_id, status),
    FOREIGN KEY (requisition_id) REFERENCES asset_requisitions(id) ON DELETE CASCADE,
    FOREIGN KEY (employee_user_id) REFERENCES users(id) ON DELETE CASCADE
  )`);
}

const groupOf = async (queryDB: Query, userId: number): Promise<number> =>
  Number(((await queryDB("/*unscoped*/ SELECT group_id FROM users WHERE id = ?", [userId])) || [])[0]?.group_id) || 1;

async function wordsOf(queryDB: Query, group: number): Promise<{ word: string; strict: boolean }[]> {
  const rows: any[] = (await queryDB("/*unscoped*/ SELECT word, strict FROM asset_return_items WHERE group_id = ? ORDER BY id", [group]).catch(() => [])) || [];
  return rows.map((r) => ({ word: String(r.word), strict: !!Number(r.strict) }));
}
// The longest word found in the name wins ("Gas cylinder" before "Gas").
const matchWord = <T extends { word: string }>(words: T[], name: string): T | null =>
  words.filter((w) => name.toLowerCase().includes(w.word.toLowerCase())).sort((a, b) => b.word.length - a.word.length)[0] || null;

// How many empty ones should come back for `given` new ones: all of them, or
// only what was promised when it is the first time this person takes it.
const expectedFor = (it: any, given: number) => round(it.empty_reason === "first" ? Math.min(Number(it.empty_promised) || 0, given) : given);

// For a list of requisition lines (raw rows): what the approver and the store
// need to see about the empty ones.
export async function withEmptyInfo<T extends Record<string, any>>(queryDB: Query, items: T[], employeeOf: (it: T) => number): Promise<T[]> {
  const mine = items.filter((it) => it.empty_word);
  if (!mine.length) return items;
  try {
    const people = [...new Set(mine.map(employeeOf).filter(Boolean))];
    if (!people.length) return items;
    const marks = people.map(() => "?").join(",");
    const due: any[] =
      (await queryDB(
        `/*unscoped*/ SELECT employee_user_id, word, SUM(expected - received) AS n, DATE_FORMAT(MIN(created_at), '%Y-%m-%d') AS since
           FROM asset_empties WHERE status = 'due' AND employee_user_id IN (${marks}) GROUP BY employee_user_id, word`,
        people
      )) || [];
    const strict: any[] =
      (await queryDB(`/*unscoped*/ SELECT u.id, i.word FROM users u JOIN asset_return_items i ON i.group_id = u.group_id AND i.strict = 1 WHERE u.id IN (${marks})`, people)) || [];
    const same = (a: any, b: any) => String(a).toLowerCase() === String(b).toLowerCase();
    return items.map((it) => {
      if (!it.empty_word) return it;
      const who = employeeOf(it);
      const d = due.find((x) => Number(x.employee_user_id) === who && same(x.word, it.empty_word));
      return {
        ...it,
        empty_strict: strict.some((s) => Number(s.id) === who && same(s.word, it.empty_word)),
        empty_due: d ? Number(d.n) : 0,
        empty_due_since: d ? d.since : null
      };
    });
  } catch {
    return items;
  }
}
// The same in words, for the plain lists (Approvals -> details):
// "returns 1 of 2 empty, through … · will return later · 1 empty still due since 12 Nov".
const REASON_TEXT: Record<string, string> = { first: "first time taking it", later: "will return later", lost: "lost or thrown away" };
export const emptyText = (it: any): string => {
  if (!it.empty_word) return "";
  const n = Number(it.empty_promised) || 0;
  const due = Number(it.empty_due) || 0;
  const since = it.empty_due_since ? ` since ${new Date(`${it.empty_due_since}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}` : "";
  return [
    `returns ${n} of ${Number(it.quantity)} empty${n && it.empty_via_name ? `, through ${it.empty_via_name}` : ""}`,
    n < Number(it.quantity) ? REASON_TEXT[it.empty_reason] || "no reason given" : "",
    due ? `${due} empty still due${since}` : ""
  ]
    .filter(Boolean)
    .join(" · ");
};

export interface PromisedEmpty {
  word: string;
  promised: number;
  reason: string | null;
  via: Person;
}

export function registerAssetEmptiesRoutes(
  app: Express,
  deps: {
    authenticateToken: any;
    queryDB: Query;
    createAlert: (queryDB: Query, p: { userId: number; type: AlertType; title: string; message: string; relatedType?: string; relatedId?: number }) => Promise<void>;
    readPerson: ReadPerson;
    logEvent: (requisitionId: number, actor: Actor, action: string, message: string, opts?: { details?: any; notify?: boolean }) => Promise<void>;
  }
) {
  const { authenticateToken, queryDB, createAlert, readPerson, logEvent } = deps;

  const tell = (userId: number, title: string, message: string, relatedType: string, relatedId: number) =>
    createAlert(queryDB, { userId, type: "asset_requisition" as AlertType, title, message, relatedType, relatedId }).catch(() => {});
  // The store: everyone Empties due is turned on for, or the Superadmins while it is nobody's.
  const keepers = async (group: number): Promise<number[]> => {
    const rows: any[] =
      (await queryDB(
        "/*unscoped*/ SELECT id, role, (can_view_asset_empties = 1 OR can_manage_asset_empties = 1) AS given FROM users WHERE group_id = ? AND COALESCE(is_blocked, 0) = 0 AND (role = 'superadmin' OR can_view_asset_empties = 1 OR can_manage_asset_empties = 1)",
        [group]
      )) || [];
    const given = rows.filter((r) => Number(r.given));
    return (given.length ? given : rows).map((r) => Number(r.id));
  };
  const tellCarrier = async (via: Person, from: Actor, what: string, requisitionId: number) => {
    if (via.kind !== "employee" || !via.employeeId) return;
    const u: any[] = (await queryDB("/*unscoped*/ SELECT user_id FROM all_employees WHERE id = ?", [via.employeeId])) || [];
    const id = Number(u[0]?.user_id);
    if (id && id !== Number(from.id)) await tell(id, "Please take this to the store", `${from.name || "A colleague"} is sending ${what} to the store through you.`, "asset_empty_carry", requisitionId);
  };

  // ---------- used by AssetManagementRoutes.ts ----------

  // The New Requisition form: for each line, what is said about the empty ones
  // (null = this item has none). Throws "Item #…" on a wrong answer.
  async function readPromised(userId: number, lines: { item_name: string; quantity: number }[], raw: any[]): Promise<(PromisedEmpty | null)[]> {
    const words = await wordsOf(queryDB, await groupOf(queryDB, userId));
    const out: (PromisedEmpty | null)[] = [];
    for (let i = 0; i < lines.length; i++) {
      const hit = matchWord(words, lines[i].item_name);
      const e = raw[i]?.empty;
      if (!hit) {
        out.push(null);
        continue;
      }
      const nobody: Person = { kind: "self", employeeId: null, name: null, mobile: null };
      // An app that is not updated yet does not ask: taken as "none said".
      if (!e) {
        out.push({ word: hit.word, promised: 0, reason: null, via: nobody });
        continue;
      }
      const n = Number(e.quantity);
      const max = lines[i].quantity;
      if (!Number.isFinite(n) || n < 0 || n > max) throw new Error(`Item #${i + 1}: empty ones must be between 0 and ${max}.`);
      const reason = n < max ? (REASONS.includes(e.reason) ? String(e.reason) : null) : null;
      if (n < max && !reason) throw new Error(`Item #${i + 1}: pick why not all the empty ones are coming back.`);
      let via = nobody;
      if (n > 0) {
        try {
          via = await readPerson(e.via, "Sent through");
        } catch (err: any) {
          throw new Error(`Item #${i + 1}: ${err.message}`);
        }
      }
      out.push({ word: hit.word, promised: round(n), reason, via });
    }
    return out;
  }
  const savePromised = (itemId: number, p: PromisedEmpty) =>
    queryDB(
      "UPDATE asset_requisition_items SET empty_word = ?, empty_promised = ?, empty_reason = ?, empty_via_kind = ?, empty_via_employee_id = ?, empty_via_name = ?, empty_via_mobile = ? WHERE id = ?",
      [p.word, p.promised, p.reason, p.via.kind, p.via.employeeId, p.via.name, p.via.mobile, itemId]
    );
  // After the requisition is in: whoever carries the empty ones knows.
  async function tellCarriers(actor: Actor, requisitionId: number, lines: { item_name: string }[], promised: (PromisedEmpty | null)[]) {
    const by = new Map<number, { via: Person; what: string[] }>();
    promised.forEach((p, i) => {
      if (!p || !p.promised || p.via.kind !== "employee" || !p.via.employeeId) return;
      const x = by.get(p.via.employeeId) || { via: p.via, what: [] };
      x.what.push(ones(p.promised, lines[i].item_name));
      by.set(p.via.employeeId, x);
    });
    for (const x of by.values()) await tellCarrier(x.via, actor, x.what.join(", "), requisitionId).catch(() => {});
  }
  // The Supervisor changed a line: a new name may bring in (or take out) the
  // empty ones, a smaller quantity lowers what was promised.
  async function lineEdited(userId: number, itemId: number) {
    const it: any = ((await queryDB("SELECT * FROM asset_requisition_items WHERE id = ?", [itemId])) || [])[0];
    if (!it) return;
    const hit = matchWord(await wordsOf(queryDB, await groupOf(queryDB, userId)), String(it.item_name));
    if (!hit && !it.empty_word) return;
    // A word taken off the list since stays with what was asked, unless the name itself changed.
    if (!hit && String(it.item_name).toLowerCase().includes(String(it.empty_word).toLowerCase())) return;
    const promised = Math.min(Number(it.empty_promised) || 0, Number(it.quantity));
    await queryDB("UPDATE asset_requisition_items SET empty_word = ?, empty_promised = ? WHERE id = ?", [hit ? hit.word : null, hit ? promised : null, itemId]);
  }

  // The hand-over form: what the store says it got back for each line. Throws
  // (400) before anything is handed over.
  interface HandoverEmpty {
    item: any;
    expected: number;
    received: number;
  }
  async function readHandover(requisition: any, requested: any[], raw: any[], given: { quantity: number }[], rawBy: any): Promise<{ lines: HandoverEmpty[]; by: Person }> {
    const lines: HandoverEmpty[] = [];
    const checked = await withEmptyInfo(queryDB, requested, () => Number(requisition.employee_user_id));
    for (let i = 0; i < given.length; i++) {
      const at = raw[i]?.requested_index;
      const item = checked[at === undefined || at === null || at === "" ? i : Number(at)];
      if (!item?.id || !item.empty_word) continue;
      const expected = expectedFor(item, given[i].quantity);
      const received = Number(raw[i]?.empty_received ?? 0);
      if (!Number.isFinite(received) || received < 0 || received > expected) throw bad(`Item #${i + 1}: empty ones received must be between 0 and ${expected}.`);
      if (item.empty_strict && received < expected) throw bad(`Item #${i + 1}: ${item.item_name} is given only when the empty ones are back (${expected - received} missing).`);
      if (expected > 0) lines.push({ item, expected, received: round(received) });
    }
    const by = lines.some((l) => l.received > 0) ? await readPerson(rawBy, "Empty brought by") : { kind: "self" as const, employeeId: null, name: null, mobile: null };
    return { lines, by };
  }
  // For the hand-over message: " Still to return: 1 empty HP 17A Toner."
  const stillDue = (h: { lines: HandoverEmpty[] }) => {
    const l = h.lines.filter((x) => x.received < x.expected);
    return l.length ? ` Still to return: ${l.map((x) => ones(round(x.expected - x.received), x.item.item_name)).join(", ")}.` : "";
  };
  // After the hand-over. The new item is already given: a failure here is logged, never an error to the store.
  async function saveHandover(requisition: any, h: { lines: HandoverEmpty[]; by: Person }, actor: Actor) {
    try {
      if (!h.lines.length) return;
      const group = await groupOf(queryDB, Number(requisition.employee_user_id));
      for (const l of h.lines) {
        const done = l.received >= l.expected;
        await queryDB(
          `/*unscoped*/ INSERT INTO asset_empties (group_id, requisition_id, requisition_item_id, employee_user_id, word, item_name, unit, expected, received, reason, status, closed_by, closed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [group, requisition.id, l.item.id, requisition.employee_user_id, l.item.empty_word, l.item.item_name, l.item.unit, l.expected, l.received, l.item.empty_reason || null, done ? "received" : "due", done ? actor.id : null, done ? new Date() : null]
        );
      }
      const from = h.by.kind === "self" ? "the employee" : `${h.by.name}${h.by.mobile ? ` (${h.by.mobile})` : ""}`;
      const got = h.lines.filter((l) => l.received > 0).map((l) => `${l.received} of ${l.expected} empty ${l.item.item_name}`);
      await logEvent(Number(requisition.id), actor, "empties", `${got.length ? `${actor.name || "The store"} received ${got.join(", ")}, brought by ${from}.` : "No empty one came back with the hand-over."}${stillDue(h)}`, { notify: false });
    } catch (err: any) {
      console.warn(`⚠️ Could not record the empty items of Asset Requisition #${requisition.id}: ${err.message}`);
    }
  }

  // ---------- routes ----------

  // Fresh from the database each time: a tick taken away works at once.
  const access = async (userId: number) => {
    const u: any = ((await queryDB("/*unscoped*/ SELECT id, role, group_id, can_view_asset_empties, can_manage_asset_empties FROM users WHERE id = ?", [userId])) || [])[0];
    const manage = u?.role === "superadmin" || !!Number(u?.can_manage_asset_empties);
    return { group: Number(u?.group_id) || 1, manage, view: manage || !!Number(u?.can_view_asset_empties) };
  };
  const route = (need: "any" | "view" | "manage", fn: (req: any, res: any, a: { group: number; manage: boolean; view: boolean }) => Promise<any>) => async (req: any, res: any) => {
    try {
      const a = await access(req.user.id);
      if (need !== "any" && !a[need]) return res.status(403).json({ error: need === "manage" ? "Setting which items come back is not turned on for your account." : "Empties due is not turned on for your account." });
      await fn(req, res, a);
    } catch (err: any) {
      res.status(err.statusCode || 500).json({ error: err.message });
    }
  };
  const SELECT = `/*unscoped*/ SELECT x.*, DATE_FORMAT(x.created_at, '%Y-%m-%d') AS since, DATEDIFF(NOW(), x.created_at) AS days, u.name AS user_name,
      e.name AS emp_name, e.employee_id AS emp_code, e.department AS emp_department
    FROM asset_empties x JOIN users u ON u.id = x.employee_user_id
    LEFT JOIN all_employees e ON e.id = (SELECT MIN(e2.id) FROM all_employees e2 WHERE e2.user_id = x.employee_user_id)`;
  const shape = (r: any) => ({
    id: Number(r.id),
    requisition_id: Number(r.requisition_id),
    item_name: r.item_name,
    unit: r.unit || "pcs",
    left: round(Number(r.expected) - Number(r.received)),
    since: r.since,
    days: Math.max(0, Number(r.days) || 0),
    reason: r.reason || null,
    sent: !!r.sent_at,
    via_kind: r.via_kind || null,
    via_name: r.via_name || null,
    via_mobile: r.via_kind === "other" ? r.via_mobile || null : null,
    via_employee_id: r.via_employee_id ? Number(r.via_employee_id) : null,
    employee_name: r.emp_name || r.user_name,
    employee_code: r.emp_code || null,
    department: r.emp_department || null
  });
  const one = async (group: number, id: any) => ((await queryDB(`${SELECT} WHERE x.id = ? AND x.group_id = ?`, [Number(id) || 0, group])) || [])[0];

  // GET /api/assets/return-items — the words, and what this account may do.
  app.get("/api/assets/return-items", authenticateToken, route("any", async (_req, res, a) => {
    const due = a.view ? Number(((await queryDB("/*unscoped*/ SELECT COUNT(*) AS n FROM asset_empties WHERE group_id = ? AND status = 'due'", [a.group])) || [])[0]?.n) || 0 : 0;
    res.json({ items: await wordsOf(queryDB, a.group), can_view: a.view, can_manage: a.manage, due });
  }));

  // PUT /api/assets/return-items — { items: [{ word, strict }] }, the whole list.
  app.put("/api/assets/return-items", authenticateToken, route("manage", async (req, res, a) => {
    const raw = req.body?.items;
    if (!Array.isArray(raw) || raw.length > 100) throw bad("Send the list of items.");
    const items = new Map<string, { word: string; strict: number }>();
    for (const r of raw) {
      const word = String(r?.word ?? "").replace(/\s+/g, " ").trim();
      if (word.length < 3 || word.length > 60) throw bad("Write each item in 3 to 60 letters.");
      if (items.has(word.toLowerCase())) throw bad(`"${word}" is already in the list.`);
      items.set(word.toLowerCase(), { word, strict: r?.strict ? 1 : 0 });
    }
    const list = [...items.values()];
    for (const i of list) {
      await queryDB("/*unscoped*/ INSERT INTO asset_return_items (group_id, word, strict, created_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE word = VALUES(word), strict = VALUES(strict)", [a.group, i.word, i.strict, req.user.id]);
    }
    await queryDB(`/*unscoped*/ DELETE FROM asset_return_items WHERE group_id = ?${list.length ? ` AND word NOT IN (${list.map(() => "?").join(",")})` : ""}`, [a.group, ...list.map((i) => i.word)]);
    res.json({ success: true, items: await wordsOf(queryDB, a.group) });
  }));

  // GET /api/assets/empties/mine — what I still have to return.
  app.get("/api/assets/empties/mine", authenticateToken, route("any", async (req, res) => {
    const rows: any[] = (await queryDB(`${SELECT} WHERE x.employee_user_id = ? AND x.status = 'due' ORDER BY x.id`, [req.user.id])) || [];
    res.json({ rows: rows.map(shape) });
  }));

  // GET /api/assets/empties — everyone's, for the store. On its way first, then the oldest.
  app.get("/api/assets/empties", authenticateToken, route("view", async (_req, res, a) => {
    const rows: any[] = (await queryDB(`${SELECT} WHERE x.group_id = ? AND x.status = 'due' ORDER BY (x.sent_at IS NULL), x.id`, [a.group])) || [];
    res.json({ rows: rows.map(shape) });
  }));

  // POST /api/assets/empties/:id/send — the employee sends it to the store, by themself or through someone.
  app.post("/api/assets/empties/:id/send", authenticateToken, route("any", async (req, res, a) => {
    const x = await one(a.group, req.params.id);
    if (!x || Number(x.employee_user_id) !== Number(req.user.id)) return res.status(404).json({ error: "Not found." });
    const via = await readPerson(req.body?.via, "Sent through");
    const r: any = await queryDB(
      "/*unscoped*/ UPDATE asset_empties SET sent_at = NOW(), via_kind = ?, via_employee_id = ?, via_name = ?, via_mobile = ? WHERE id = ? AND status = 'due'",
      [via.kind, via.employeeId, via.name, via.mobile, x.id]
    );
    if (!Number(r?.affectedRows)) return res.status(409).json({ error: "The store has already closed this one." });
    res.json({ success: true });
    const what = ones(shape(x).left, x.item_name);
    const through = via.kind === "self" ? "" : ` through ${via.name}${via.kind === "other" && via.mobile ? ` (${via.mobile})` : ""}`;
    await logEvent(Number(x.requisition_id), req.user, "empties", `${req.user.name || "The employee"} sent ${what} to the store${through}.`, { notify: false });
    for (const id of await keepers(a.group).catch(() => [])) {
      if (id !== Number(req.user.id)) await tell(id, "Empty item on its way", `${req.user.name || "An employee"} is sending ${what}${through}. Receive it in My Asset -> Empties due.`, "asset_empties", Number(x.id));
    }
    await tellCarrier(via, req.user, what, Number(x.requisition_id)).catch(() => {});
  }));

  // POST /api/assets/empties/:id/receive — { quantity, by }. Some of them may come first.
  app.post("/api/assets/empties/:id/receive", authenticateToken, route("view", async (req, res, a) => {
    const x = await one(a.group, req.params.id);
    if (!x) return res.status(404).json({ error: "Not found." });
    if (x.status !== "due") return res.status(409).json({ error: "This one is already closed." });
    const left = shape(x).left;
    const n = round(Number(req.body?.quantity ?? left));
    if (!(n > 0) || n > left) throw bad(`Received must be between 1 and ${left}.`);
    const by = await readPerson(req.body?.by, "Brought by");
    // One statement, so two people receiving at once cannot count it twice.
    const r: any = await queryDB(
      `/*unscoped*/ UPDATE asset_empties SET status = IF(received + ? >= expected, 'received', 'due'), closed_by = IF(received + ? >= expected, ?, NULL), closed_at = IF(received + ? >= expected, NOW(), NULL),
          sent_at = NULL, received = received + ? WHERE id = ? AND status = 'due' AND received + ? <= expected`,
      [n, n, req.user.id, n, n, x.id, n]
    );
    if (!Number(r?.affectedRows)) return res.status(409).json({ error: "Someone else has just received it. Reload the list." });
    const rest = round(left - n);
    res.json({ success: true, left: rest });
    const from = by.kind === "self" ? shape(x).employee_name : `${by.name}${by.mobile && by.kind === "other" ? ` (${by.mobile})` : ""}`;
    const more = rest ? ` ${rest} still to return.` : "";
    await logEvent(Number(x.requisition_id), req.user, "empties", `${req.user.name || "The store"} received ${ones(n, x.item_name)}, brought by ${from}.${more}`, { notify: false });
    if (Number(x.employee_user_id) !== Number(req.user.id)) await tell(Number(x.employee_user_id), "Empty item received", `The store received ${ones(n, x.item_name)}, brought by ${from}.${more}`, "asset_handover", Number(x.requisition_id));
  }));

  // POST /api/assets/empties/:id/write-off — { reason }: it is not coming back.
  app.post("/api/assets/empties/:id/write-off", authenticateToken, route("view", async (req, res, a) => {
    const x = await one(a.group, req.params.id);
    if (!x) return res.status(404).json({ error: "Not found." });
    const reason = String(req.body?.reason ?? "").trim().slice(0, 300);
    if (!reason) throw bad("Write why it is not coming back.");
    const r: any = await queryDB("/*unscoped*/ UPDATE asset_empties SET status = 'written_off', write_off_reason = ?, closed_by = ?, closed_at = NOW() WHERE id = ? AND status = 'due'", [reason, req.user.id, x.id]);
    if (!Number(r?.affectedRows)) return res.status(409).json({ error: "This one is already closed." });
    res.json({ success: true });
    const what = ones(shape(x).left, x.item_name);
    await logEvent(Number(x.requisition_id), req.user, "empties", `${req.user.name || "The store"} wrote off ${what}: ${reason}`, { notify: false });
    if (Number(x.employee_user_id) !== Number(req.user.id)) await tell(Number(x.employee_user_id), "Empty item written off", `You no longer have to return ${what}. Reason: ${reason}`, "asset_handover", Number(x.requisition_id));
  }));

  // Once a week, in office hours: what a person still has to return, in one
  // message. Not for one said to be lost, nor within a week of sending it.
  if (runsBackgroundJobs()) {
    const tick = async () => {
      try {
        const hour = new Date(Date.now() + 6 * 3600e3).getUTCHours();
        if (hour < 10 || hour >= 18) return;
        const DUE = `status = 'due' AND COALESCE(reason, '') <> 'lost' AND GREATEST(created_at, COALESCE(reminded_at, created_at), COALESCE(sent_at, created_at)) <= NOW() - INTERVAL ${REMIND_EVERY_DAYS} DAY`;
        const rows: any[] =
          (await queryDB(`/*unscoped*/ SELECT id, requisition_id, employee_user_id, item_name, expected - received AS n FROM asset_empties WHERE ${DUE} AND employee_user_id IN (SELECT id FROM users WHERE COALESCE(is_blocked, 0) = 0) ORDER BY id`)) || [];
        const by = new Map<number, any[]>();
        for (const x of rows) {
          // Claimed before it is sent, so it goes once.
          const r: any = await queryDB(`/*unscoped*/ UPDATE asset_empties SET reminded_at = NOW() WHERE id = ? AND ${DUE}`, [x.id]);
          if (Number(r?.affectedRows)) by.set(Number(x.employee_user_id), [...(by.get(Number(x.employee_user_id)) || []), x]);
        }
        for (const [userId, list] of by) {
          await tell(userId, "Empty item to return", `Please return to the store: ${list.map((x) => ones(Number(x.n), x.item_name)).join(", ")}. Send it from My Asset.`, "asset_handover", Number(list[0].requisition_id));
        }
      } catch {
        // tried again next round
      }
    };
    setInterval(() => void tick(), 30 * 60 * 1000).unref?.();
    setTimeout(() => void tick(), 45 * 1000).unref?.();
  }

  return { readPromised, savePromised, tellCarriers, lineEdited, readHandover, stillDue, saveHandover };
}
