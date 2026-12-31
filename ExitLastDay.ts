/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Exit / Offboarding -> the last working day. From the day AFTER it, a person
// whose exit HR has accepted (status "clearance") has left: Job Status becomes
// Resigned / Terminated from the last day, the Employee record Inactive and
// the login blocked — while clearance and the settlement carry on. A timer
// does it (every company, Dhaka date). Someone who was already past their last
// day when this started, or a Superadmin, is never changed by the timer: they
// wait under "Review" on the Exit page for HR (exit_requests.needs_review).
//
// Layer "exit_last_day" (explicit-only): Change last day, and Review.
// What was changed on the record is kept in exit_requests.separated_prev, so a
// later last day or a cancelled exit puts it back. Every change is in exit_events.

import type { Express } from "express";
import type { AlertType } from "./Alerts";
import { setAccountBlocked, isSeparatedJobStatus } from "./AccountBlock";
import { companyStore } from "./companyContext";
import { contextForCompany } from "./CompanyRoutes";
import { upsertService } from "./HROperationsRoutes";
import { runsBackgroundJobs } from "./jobRunner";
import { logUserAccess } from "./UserAccessLog";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;

export const dhakaToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date());
const isDay = (v: any): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const longDay = (v: string | null) => (v ? new Date(`${v}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—");

export async function ensureExitLastDaySchema(dbPool: any): Promise<void> {
  if (!dbPool) return;
  const add = async (column: string): Promise<boolean> => {
    try {
      await dbPool.query(`ALTER TABLE exit_requests ADD COLUMN ${column}`);
      return true;
    } catch (err: any) {
      if (err.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Could not extend exit_requests: " + err.message);
      return false;
    }
  };
  await add("separated_at DATETIME NULL");
  await add("separated_by INT NULL");
  await add("separated_prev TEXT NULL");
  // Only when the column is new: whoever is past the last day already waits
  // for HR instead of being changed by the timer.
  if (await add("needs_review TINYINT(1) NOT NULL DEFAULT 0")) {
    await dbPool
      .query("UPDATE exit_requests SET needs_review = 1 WHERE status = 'clearance' AND last_working_day IS NOT NULL AND last_working_day < ?", [dhakaToday()])
      .catch((err: any) => console.warn("⚠️ Could not mark exits for review: " + err.message));
  }
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS exit_events (
        id INT AUTO_INCREMENT PRIMARY KEY,
        exit_id INT NOT NULL,
        action VARCHAR(30) NOT NULL,
        detail VARCHAR(500) NOT NULL,
        reason VARCHAR(255) NULL,
        actor_id INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_exit_events (exit_id, id),
        FOREIGN KEY (exit_id) REFERENCES exit_requests(id) ON DELETE CASCADE,
        FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure exit_events table exists: " + err.message);
  }
}

const EXIT_SQL = "SELECT id, user_id, exit_type, status, DATE_FORMAT(last_working_day, '%Y-%m-%d') AS last_day, DATE_FORMAT(notice_date, '%Y-%m-%d') AS notice_day, separated_at, separated_prev, needs_review FROM exit_requests";
const EMP_SQL = "/*unscoped*/ SELECT id, is_active, job_status, DATE_FORMAT(job_status_effective_date, '%Y-%m-%d') AS status_from FROM all_employees WHERE user_id = ?";

const logEvent = (queryDB: QueryDB, exitId: number, action: string, detail: string, reason: string | null, by: number | null) =>
  queryDB("INSERT INTO exit_events (exit_id, action, detail, reason, actor_id) VALUES (?, ?, ?, ?, ?)", [exitId, action, detail.slice(0, 500), reason, by]).catch((err: any) =>
    console.warn("⚠️ Exit event not written: " + err.message)
  );

const loadExit = async (queryDB: QueryDB, id: number): Promise<any | null> => ((await queryDB(`${EXIT_SQL} WHERE id = ?`, [id])) || [])[0] || null;

// The person has left. Safe to call twice: only the first call does anything.
// Returns true when something on the record or the login really changed.
export async function markLeft(queryDB: QueryDB, exitId: number, by: number | null): Promise<boolean> {
  const x = await loadExit(queryDB, exitId);
  if (!x || x.separated_at) return false;
  const claim: any = await queryDB("UPDATE exit_requests SET separated_at = NOW(), separated_by = ?, needs_review = 0 WHERE id = ? AND separated_at IS NULL", [by, exitId]);
  if (!Number(claim?.affectedRows ?? 1)) return false;
  try {
    const userId = Number(x.user_id);
    const day = x.last_day || dhakaToday();
    const word = x.exit_type === "termination" ? "Terminated" : "Resigned";
    const emps: any[] = (await queryDB(EMP_SQL, [userId])) || [];
    const u: any = ((await queryDB("/*unscoped*/ SELECT role, is_blocked, blocked_reason FROM users WHERE id = ?", [userId])) || [])[0] || {};
    const wasBlocked = !!Number(u.is_blocked || 0);
    const canBlock = u.role !== "superadmin";
    const untouched = emps.every((e) => !Number(e.is_active) && isSeparatedJobStatus(e.job_status) && e.status_from) && (wasBlocked || !canBlock);
    // HR had already done it by hand: nothing to change, nothing to put back.
    if (untouched) return false;
    const service: any[] = (await queryDB("SELECT employee_id, service_status FROM hr_employee_service").catch(() => [])) || [];
    const prev = {
      blocked: wasBlocked,
      blocked_reason: u.blocked_reason || null,
      employees: emps.map((e) => ({
        id: Number(e.id),
        is_active: Number(e.is_active) ? 1 : 0,
        job_status: e.job_status ?? null,
        status_from: e.status_from ?? null,
        service_status: service.find((s) => Number(s.employee_id) === Number(e.id))?.service_status ?? null
      }))
    };
    await queryDB("UPDATE exit_requests SET separated_prev = ? WHERE id = ?", [JSON.stringify(prev), exitId]);
    for (const e of emps) {
      const already = isSeparatedJobStatus(e.job_status);
      await queryDB("/*unscoped*/ UPDATE all_employees SET job_status = ?, job_status_effective_date = ?, is_active = 0 WHERE id = ?", [
        already ? e.job_status : word,
        already && e.status_from ? e.status_from : day,
        Number(e.id)
      ]);
      await upsertService(queryDB, Number(e.id), { service_status: "separated" }, by).catch((err: any) => console.warn("⚠️ Service status: " + err.message));
    }
    const reason = `${word} — last day ${longDay(day)}`;
    if (canBlock && !wasBlocked) {
      await setAccountBlocked(queryDB, userId, true, reason, by);
      await logUserAccess(queryDB, {
        userId,
        actorId: by,
        actorName: by ? null : "System",
        source: "exit",
        action: by ? "Login blocked by Exit / Offboarding" : "Login blocked after the last working day",
        changes: [{ what: "Login", from: "Open", to: `Blocked · ${reason}` }]
      });
    }
    await logEvent(queryDB, exitId, "left", `${word}, last day ${longDay(day)}. Now Inactive${canBlock ? "" : " (a Superadmin's login stays open)"}`, null, by);
    return true;
  } catch (err) {
    // Tried again on the next round.
    await queryDB("UPDATE exit_requests SET separated_at = NULL, separated_by = NULL WHERE id = ?", [exitId]).catch(() => {});
    throw err;
  }
}

// The exit was cancelled, or the last day moved ahead: what markLeft() changed
// goes back. A record HR has changed again since then is left as it is.
export async function undoLeft(queryDB: QueryDB, exitId: number, by: number | null, why: string): Promise<boolean> {
  const x = await loadExit(queryDB, exitId);
  if (!x?.separated_at) return false;
  let prev: any = null;
  try {
    prev = x.separated_prev ? JSON.parse(x.separated_prev) : null;
  } catch {
    prev = null;
  }
  if (prev) {
    const now: any[] = (await queryDB(EMP_SQL, [Number(x.user_id)])) || [];
    const mine = (prev.employees || []).filter((p: any) => {
      const e = now.find((n) => Number(n.id) === Number(p.id));
      return e && !Number(e.is_active) && isSeparatedJobStatus(e.job_status);
    });
    for (const p of mine) await queryDB("/*unscoped*/ UPDATE all_employees SET job_status = ?, job_status_effective_date = ? WHERE id = ?", [p.job_status, p.status_from, p.id]);
    if (!prev.blocked) await setAccountBlocked(queryDB, Number(x.user_id), false, null, by);
    for (const p of mine) {
      await queryDB("/*unscoped*/ UPDATE all_employees SET is_active = ? WHERE id = ?", [p.is_active, p.id]);
      await upsertService(queryDB, p.id, { service_status: p.service_status }, by).catch(() => {});
    }
    if (!prev.blocked) {
      await logUserAccess(queryDB, { userId: Number(x.user_id), actorId: by, source: "exit", action: "Login opened by Exit / Offboarding", changes: [{ what: "Login", from: "Blocked", to: `Open · ${why}` }] });
    }
    await logEvent(queryDB, exitId, "back", "Active again", why.slice(0, 255), by);
  }
  await queryDB("UPDATE exit_requests SET separated_at = NULL, separated_by = NULL, separated_prev = NULL WHERE id = ?", [exitId]);
  return !!prev;
}

// Whether each account still works here: its Employee record(s), or — for a
// login without one — the login itself.
export async function activeByUser(queryDB: QueryDB): Promise<Map<number, boolean>> {
  const users: any[] = (await queryDB("SELECT id, is_blocked FROM users").catch(() => [])) || [];
  const emps: any[] = (await queryDB("/*unscoped*/ SELECT user_id, is_active FROM all_employees WHERE user_id IS NOT NULL").catch(() => [])) || [];
  const out = new Map<number, boolean>(users.map((u) => [Number(u.id), !Number(u.is_blocked || 0)]));
  const byEmp = new Map<number, boolean>();
  for (const e of emps) byEmp.set(Number(e.user_id), !!byEmp.get(Number(e.user_id)) || !!Number(e.is_active ?? 1));
  for (const [id, on] of byEmp) out.set(id, on);
  return out;
}

interface ExitLastDayDeps {
  authenticateToken: any;
  requireAdmin: any;
  requireModule: (k: "exit_offboarding") => any;
  requireModuleLayer: (k: "exit_offboarding", layer: "exit_last_day") => any;
  queryDB: QueryDB;
  notify: (userIds: any[], type: AlertType, title: string, message: string, exitId: number, exceptUserId?: any) => Promise<void>;
  hrUserIds: () => Promise<number[]>;
  // Runs the timer (off when there is no MySQL).
  schedule: boolean;
}

export function registerExitLastDayRoutes(app: Express, deps: ExitLastDayDeps) {
  const { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB, notify, hrUserIds } = deps;
  const module = [authenticateToken, requireAdmin, requireModule("exit_offboarding")];
  const gate = [...module, requireModuleLayer("exit_offboarding", "exit_last_day")];
  const isSuperadmin = async (userId: number) => ((await queryDB("/*unscoped*/ SELECT role FROM users WHERE id = ?", [userId])) || [])[0]?.role === "superadmin";

  // What happened to this exit's dates and the person's record.
  app.get("/api/exit-requests/:id(\\d+)/events", ...module, async (req: any, res) => {
    try {
      const x = await loadExit(queryDB, Number(req.params.id));
      if (!x) return res.status(404).json({ error: "Exit request not found." });
      const rows: any[] = (await queryDB("/*unscoped*/ SELECT v.id, v.action, v.detail, v.reason, v.created_at, u.name AS by_name FROM exit_events v LEFT JOIN users u ON u.id = v.actor_id WHERE v.exit_id = ? ORDER BY v.id DESC", [x.id])) || [];
      res.json(rows.map((r) => ({ id: Number(r.id), action: r.action, detail: r.detail, reason: r.reason, at: r.created_at, by: r.by_name || "Automatic" })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Body: { last_working_day: "YYYY-MM-DD", reason }
  app.put("/api/exit-requests/:id(\\d+)/last-day", ...gate, async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const by = Number(req.user.id);
      const day = String(req.body?.last_working_day || "").trim();
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 255) : "";
      if (!isDay(day)) return res.status(400).json({ error: "Pick the new last day." });
      if (!reason) return res.status(400).json({ error: "Write why the last day changes." });
      const x = await loadExit(queryDB, id);
      if (!x) return res.status(404).json({ error: "Exit request not found." });
      if (x.status !== "pending" && x.status !== "clearance") return res.status(409).json({ error: `This exit is ${x.status} — its last day can't be changed.` });
      if (x.notice_day && day < x.notice_day) return res.status(400).json({ error: "The last day is before the notice." });
      if (day === x.last_day) return res.status(400).json({ error: "That is the last day already." });
      await queryDB("UPDATE exit_requests SET last_working_day = ?, needs_review = 0 WHERE id = ?", [day, id]);
      await logEvent(queryDB, id, "last_day", `Last day ${longDay(x.last_day)} → ${longDay(day)}`, reason, by);
      const past = day < dhakaToday();
      if (x.separated_at) {
        if (!past) await undoLeft(queryDB, id, by, `last day moved to ${longDay(day)}`);
        // Still in the past: only the date on the record moves.
        else if (x.separated_prev)
          await queryDB("/*unscoped*/ UPDATE all_employees SET job_status_effective_date = ? WHERE user_id = ? AND is_active = 0 AND job_status_effective_date = ?", [day, Number(x.user_id), x.last_day]);
      } else if (past && x.status === "clearance") {
        await markLeft(queryDB, id, by);
      }
      await notify([x.user_id], "resignation", "Last Working Day Changed", `Your last working day is now ${longDay(day)}${x.last_day ? ` (it was ${longDay(x.last_day)})` : ""}.`, id, by);
      res.json({ last_working_day: day, ...(await accountOf(id)) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Review: the people HR ticked, all past their last day and still Active.
  app.post("/api/exit-requests/mark-left", ...gate, async (req: any, res) => {
    try {
      const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0))].slice(0, 500) as number[];
      if (!ids.length) return res.status(400).json({ error: "Tick at least one person." });
      const today = dhakaToday();
      const done: number[] = [];
      const skipped: number[] = [];
      for (const id of ids) {
        const x = await loadExit(queryDB, id);
        if (!x || x.status !== "clearance" || !x.last_day || x.last_day >= today || x.separated_at) {
          skipped.push(id);
          continue;
        }
        await markLeft(queryDB, id, Number(req.user.id));
        done.push(id);
      }
      res.json({ done, skipped });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  const accountOf = async (id: number) => {
    const x = await loadExit(queryDB, id);
    return { employee_active: x ? (await activeByUser(queryDB)).get(Number(x.user_id)) ?? true : true, separated_at: x?.separated_at || null, needs_review: !!Number(x?.needs_review || 0) };
  };

  // One company: everyone accepted whose last day is over.
  const sweep = async () => {
    const rows: any[] = (await queryDB(`${EXIT_SQL} WHERE status = 'clearance' AND separated_at IS NULL AND needs_review = 0 AND last_working_day IS NOT NULL AND last_working_day < ?`, [dhakaToday()])) || [];
    for (const x of rows) {
      try {
        if (await isSuperadmin(Number(x.user_id))) {
          await queryDB("UPDATE exit_requests SET needs_review = 1 WHERE id = ?", [x.id]);
          continue;
        }
        if (!(await markLeft(queryDB, Number(x.id), null))) continue;
        const who = ((await queryDB("/*unscoped*/ SELECT name FROM users WHERE id = ?", [x.user_id])) || [])[0]?.name || "An employee";
        await notify(await hrUserIds(), "exit_offboarding", `${who} Is Now Inactive`, `Their last working day was ${longDay(x.last_day)}. Clearance and the settlement are still open.`, Number(x.id), x.user_id);
      } catch (err: any) {
        console.warn(`⚠️ Exit ${x.id} after the last day: ${err.message}`);
      }
    }
  };
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const companies: any[] = (await queryDB("/*unscoped*/ SELECT id FROM companies").catch(() => [])) || [];
      for (const id of companies.length ? companies.map((c) => Number(c.id)) : [1]) await companyStore.run(await contextForCompany(queryDB, id), sweep);
    } catch (err: any) {
      console.warn("⚠️ Exit last-day check: " + err.message);
    } finally {
      running = false;
    }
  };
  if (deps.schedule && runsBackgroundJobs()) {
    setTimeout(() => void tick(), 60 * 1000).unref?.();
    setInterval(() => void tick(), 10 * 60 * 1000).unref?.();
  }

  return { accountOf };
}
