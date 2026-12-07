/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// PEPM: the MPR cycle after the project asks for material.
//
//   Project asks (an MPR row: entries)  ->  Purchase dispatches  ->  Project receives
//
// Purchase picks the rows to work on in the MPR Entries report (filter, tick,
// "Send to Dispatch"); only those rows are in Dispatch Material.
// Dispatch Material (Admin Panel -> PEPM Management -> Reports, after Budget
// Submission Status): Purchase sends material against MPR rows, all of a row's
// remaining Qty or part of it, with supplier / rate / P.O. / challan. Either on
// screen or from the "Daily Site Requirement and Delivery Status" Excel they
// fill and upload (the page reads the sheet, this file checks and saves it).
// Permission: the Reports layer "dispatch_material" (explicit-only) — the
// rows this account sent to Dispatch Material or dispatched itself. With
// "dispatch_all" too (explicit-only), everyone's rows.
//
// Material Receive (Self Service -> PEPM Operation, switch
// users.can_receive_material): "My MPR in Dispatch" shows where the rows this
// account entered (its own Job entries) stand in Dispatch Material, read only.
// "On the way": an account with the switch, for the projects it holds
// (user_project_permissions), confirms what arrived — all of it, or less,
// with a note. When the row's whole Qty has arrived the row is complete and
// leaves the open MPR Entries report.
//
// Every dispatch, receipt and cancellation is written to mpr_fulfil_log (the
// row's timeline). Nothing is ever deleted: a wrong dispatch is cancelled
// (while not yet received), with a reason.

import { onTeam, teamScopeSql } from "./PepmTeam";
import type { Express } from "express";
import { resolveMinLeadDays, addDaysToDateStr, materialRules, materialKey } from "./deliveryDateConditions";
import { poLinesFor } from "./PoImportRoutes";

interface Deps {
  authenticateToken: any;
  requireAdmin: any;
  requireModule: (moduleKey: any) => any;
  requireModuleLayer: (moduleKey: any, layer: any) => any;
  hasModuleLayer: (user: any, moduleKey: any, layer: string) => Promise<boolean>;
  queryDB: (sql: string, params?: any[]) => Promise<any>;
  parseQtyNumber: (value: any) => number | null;
  toDateOnlyString: (value: any) => string | null;
  todayInDhaka: () => string;
  createAlert: (queryDB: any, params: { userId: number; type: any; title: string; message: string; relatedType?: string; relatedId?: number }) => Promise<void>;
}

export async function ensureMprDispatchSchema(dbPool: any): Promise<void> {
  const run = async (label: string, sql: string, ignore: string[] = []) => {
    try {
      await dbPool.query(sql);
    } catch (err: any) {
      if (!ignore.includes(err.code)) console.warn(`⚠️ MPR dispatch (${label}): ${err.message}`);
    }
  };
  await run(
    "mpr_dispatches",
    `CREATE TABLE IF NOT EXISTS mpr_dispatches (
      id INT AUTO_INCREMENT PRIMARY KEY,
      entry_id INT NOT NULL,
      qty DECIMAL(14,2) NOT NULL,
      dispatch_date DATE NOT NULL,
      supplier VARCHAR(255) NULL,
      rate DECIMAL(14,2) NULL,
      po_no VARCHAR(255) NULL,
      challan_no VARCHAR(100) NULL,
      vehicle_no VARCHAR(100) NULL,
      note VARCHAR(1000) NULL,
      source VARCHAR(20) NOT NULL DEFAULT 'screen',
      status VARCHAR(20) NOT NULL DEFAULT 'sent',
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      received_qty DECIMAL(14,2) NULL,
      received_date DATE NULL,
      received_note VARCHAR(1000) NULL,
      received_by INT NULL,
      received_at TIMESTAMP NULL DEFAULT NULL,
      cancelled_by INT NULL,
      cancelled_at TIMESTAMP NULL DEFAULT NULL,
      cancel_reason VARCHAR(1000) NULL,
      KEY idx_mpr_dispatch_entry (entry_id),
      KEY idx_mpr_dispatch_status (status)
    ) DEFAULT CHARSET=utf8mb4`
  );
  await run(
    "mpr_fulfil_log",
    `CREATE TABLE IF NOT EXISTS mpr_fulfil_log (
      id INT AUTO_INCREMENT PRIMARY KEY,
      entry_id INT NOT NULL,
      dispatch_id INT NULL,
      action VARCHAR(20) NOT NULL,
      qty DECIMAL(14,2) NULL,
      detail VARCHAR(1000) NULL,
      user_id INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      KEY idx_mpr_fulfil_log_entry (entry_id)
    ) DEFAULT CHARSET=utf8mb4`
  );
  // Each MPR row's totals, kept in step with its dispatches (refreshEntry).
  const cols: [string, string][] = [
    ["md_status", "VARCHAR(20) NOT NULL DEFAULT 'pending'"],
    ["md_target_qty", "DECIMAL(14,2) NULL"],
    ["md_dispatched_qty", "DECIMAL(14,2) NOT NULL DEFAULT 0"],
    ["md_received_qty", "DECIMAL(14,2) NOT NULL DEFAULT 0"],
    ["md_last_dispatch_date", "DATE NULL"],
    ["md_received_date", "DATE NULL"],
    // Sent to Dispatch Material from the MPR Entries report (when, by whom).
    ["md_queued_at", "TIMESTAMP NULL DEFAULT NULL"],
    ["md_queued_by", "INT NULL"],
    // The project confirmed it still needs the row (My MPR in Dispatch ->
    // Confirm). Cleared whenever the row leaves Dispatch Material.
    ["md_confirmed_at", "TIMESTAMP NULL DEFAULT NULL"],
    ["md_confirmed_by", "INT NULL"]
  ];
  // What the project fills in on receiving (Material Receive form).
  const recvCols: [string, string][] = [
    ["received_time", "TIME NULL"],
    ["received_supplier", "VARCHAR(255) NULL"],
    ["truck_no", "VARCHAR(40) NULL"],
    // 'van' | 'truck' — what brought the material (a truck has a number, a van none).
    ["vehicle_type", "VARCHAR(10) NULL"],
    ["po_status", "VARCHAR(40) NULL"],
    ["received_by_text", "VARCHAR(255) NULL"]
  ];
  for (const [c, d] of recvCols) await run(`mpr_dispatches.${c}`, `ALTER TABLE mpr_dispatches ADD COLUMN ${c} ${d}`, ["ER_DUP_FIELDNAME"]);
  for (const [c, d] of cols) await run(`entries.${c}`, `ALTER TABLE entries ADD COLUMN ${c} ${d}`, ["ER_DUP_FIELDNAME"]);
  // Self Service switch: confirm material received for one's own projects.
  await run("users.can_receive_material", "ALTER TABLE users ADD COLUMN can_receive_material TINYINT(1) NOT NULL DEFAULT 0", ["ER_DUP_FIELDNAME"]);
  // Self Service switch: take one's own MPR rows back out of Dispatch Material.
  await run("users.can_return_dispatch", "ALTER TABLE users ADD COLUMN can_return_dispatch TINYINT(1) NOT NULL DEFAULT 0", ["ER_DUP_FIELDNAME"]);
}

// PO Status choices on the Material Receive form.
export const PO_STATUSES = ["PO Received", "PO Pending", "Without PO"];

export const MD_STATUS_LABEL: Record<string, string> = {
  pending: "Not dispatched",
  partly_dispatched: "Partly dispatched",
  dispatched: "Dispatched",
  partly_received: "Partly received",
  received: "Received"
};

export function registerMprDispatchRoutes(app: Express, deps: Deps) {
  const { authenticateToken, requireAdmin, requireModule, requireModuleLayer, hasModuleLayer, queryDB, parseQtyNumber, toDateOnlyString, todayInDhaka, createAlert } = deps;
  const dispatchGate = [authenticateToken, requireAdmin, requireModule("reports"), requireModuleLayer("reports", "dispatch_material")];
  // Everyone's rows, or only this account's own (sent here or dispatched by it).
  const seesAll = (req: any) => hasModuleLayer(req.user, "reports", "dispatch_all");
  const OWN_SQL = " AND (e.md_queued_by = ? OR EXISTS (SELECT 1 FROM mpr_dispatches od WHERE od.entry_id = e.id AND od.created_by = ?))";
  const isOwn = (r: any, userId: number, dispatches: { createdById?: number }[] = []) =>
    Number(r.md_queued_by) === userId || dispatches.some((d) => d.createdById === userId);

  const bad = (message: string, status = 400) => Object.assign(new Error(message), { status });
  const handler = (fn: (req: any, res: any) => Promise<any>) => async (req: any, res: any) => {
    try {
      await fn(req, res);
    } catch (err: any) {
      const status = Number(err?.status) || 500;
      if (status >= 500) console.warn("⚠️ MPR dispatch:", err?.message || err);
      res.status(status).json({ error: err?.message || "Something went wrong." });
    }
  };
  const str = (v: any, max = 255) => (v === null || v === undefined ? "" : String(v).trim().slice(0, max));
  const num = (v: any): number | null => {
    if (v === null || v === undefined || v === "") return null;
    const n = parseQtyNumber(v);
    return n === null || !Number.isFinite(n) ? null : n;
  };
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const EPS = 0.005;
  // A date from the screen or Excel: YYYY-MM-DD, DD/MM/YY(YY) or DD-MM-YY(YY).
  const dateOf = (v: any): string | null => {
    const s = str(v, 40);
    if (!s) return null;
    let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
    if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
    m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(s);
    if (m) {
      const y = m[3].length === 2 ? `20${m[3]}` : m[3];
      return `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
    }
    return null;
  };

  const log = (entryId: number, dispatchId: number | null, action: string, qty: number | null, detail: string, userId: number) =>
    queryDB("INSERT INTO mpr_fulfil_log (entry_id, dispatch_id, action, qty, detail, user_id) VALUES (?, ?, ?, ?, ?, ?)", [
      entryId,
      dispatchId,
      action,
      qty,
      detail.slice(0, 1000),
      userId
    ]).catch(() => undefined);

  // The Qty the row asked for: its own requisitioned Qty, else the Budget
  // row's Req. Qty. null when neither is a number. The part closed short
  // (set aside, Undelivered MPR) is no longer owed, so it comes off.
  async function targetOf(entryId: number): Promise<number | null> {
    const rows: any[] =
      (await queryDB(
        `SELECT e.requisitioned_qty, COALESCE(e.closed_short_qty, 0) AS closed_short_qty, bi.req_qty FROM entries e LEFT JOIN budget_items bi ON bi.id = e.budget_item_id WHERE e.id = ?`,
        [entryId]
      )) || [];
    const r = rows[0];
    if (!r) return null;
    const base = askedOf(r);
    return base === null ? null : Math.max(0, r2(base - (Number(r.closed_short_qty) || 0)));
  }
  // What a row asked for, before anything was closed short.
  const askedOf = (r: any): number | null => {
    const own = r.requisitioned_qty === null || r.requisitioned_qty === undefined ? null : Number(r.requisitioned_qty);
    if (own !== null && Number.isFinite(own) && own > 0) return own;
    const fromBudget = num(r.req_qty);
    return fromBudget !== null && fromBudget > 0 ? fromBudget : null;
  };

  // Works the row's totals and status out from its dispatches again.
  //   received          the whole Qty has arrived (no Qty known: everything sent has arrived)
  //   dispatched        the whole Qty is sent, some of it still on the way
  //   partly_dispatched part is sent and on the way, more to send
  //   partly_received   what was sent has arrived, but less than the whole Qty
  //   pending           nothing sent yet
  // A short receipt counts only what arrived, so the rest can be sent again.
  async function refreshEntry(entryId: number) {
    const target = await targetOf(entryId);
    const ds: any[] = (await queryDB("SELECT * FROM mpr_dispatches WHERE entry_id = ? AND status <> 'cancelled'", [entryId])) || [];
    let sent = 0,
      open = 0,
      recv = 0,
      covered = 0,
      lastDispatch: string | null = null,
      lastReceived: string | null = null;
    for (const d of ds) {
      const q = Number(d.qty) || 0;
      sent += q;
      const dd = toDateOnlyString(d.dispatch_date);
      if (dd && (!lastDispatch || dd > lastDispatch)) lastDispatch = dd;
      if (d.status === "received") {
        const rq = Number(d.received_qty) || 0;
        recv += rq;
        covered += rq;
        const rd = toDateOnlyString(d.received_date);
        if (rd && (!lastReceived || rd > lastReceived)) lastReceived = rd;
      } else {
        open += 1;
        covered += q;
      }
    }
    let status = "pending";
    if (target !== null && recv >= target - EPS) status = "received";
    else if (target === null && ds.length > 0 && open === 0) status = "received";
    else if (open > 0) status = target !== null && covered >= target - EPS ? "dispatched" : "partly_dispatched";
    else if (recv > 0) status = "partly_received";
    await queryDB(
      `UPDATE entries SET md_status = ?, md_target_qty = ?, md_dispatched_qty = ?, md_received_qty = ?, md_last_dispatch_date = ?, md_received_date = ? WHERE id = ?`,
      [status, target, r2(sent), r2(recv), lastDispatch, status === "received" ? lastReceived : null, entryId]
    );
    return { status, target, sent: r2(sent), received: r2(recv), remaining: target === null ? null : Math.max(0, r2(target - covered)) };
  }

  // One MPR row as the Dispatch page shows it.
  const ROW_SQL = `
    SELECT e.id, e.entry_date, e.item_name, e.job_name, e.delivery_date, e.requisitioned_qty, e.project_id, e.budget_id, e.created_by, e.for_project_id,
      e.md_status, e.md_target_qty, e.md_dispatched_qty, e.md_received_qty, e.md_last_dispatch_date, e.md_received_date, e.md_queued_at, e.md_queued_by, e.md_confirmed_at,
      qu.name AS queued_by_name, cu.name AS confirmed_by_name,
      p.project_name, m.mpr_no, j.job_no, b.budget_name, u.name AS user_name,
      bi.specification, bi.unit, bi.req_qty
    FROM entries e
    JOIN projects p ON e.project_id = p.id
    JOIN jobs j ON e.job_id = j.id
    JOIN mpr_numbers m ON e.mpr_id = m.id
    LEFT JOIN users u ON e.created_by = u.id
    LEFT JOIN users qu ON e.md_queued_by = qu.id
    LEFT JOIN users cu ON e.md_confirmed_by = cu.id
    LEFT JOIN budgets b ON e.budget_id = b.id
    LEFT JOIN budget_items bi ON bi.id = e.budget_item_id
    WHERE e.deleted_at IS NULL`;
  const rowOut = (r: any, dispatches: any[] = []) => {
    const target = r.md_target_qty !== null && r.md_target_qty !== undefined ? Number(r.md_target_qty) : r.requisitioned_qty != null ? Number(r.requisitioned_qty) : num(r.req_qty);
    const covered = dispatches.reduce((n, d) => n + (d.status === "received" ? Number(d.receivedQty) || 0 : d.status === "sent" ? Number(d.qty) || 0 : 0), 0);
    return {
      id: Number(r.id),
      entryDate: toDateOnlyString(r.entry_date),
      projectId: Number(r.project_id),
      projectName: r.project_name,
      mprNo: r.mpr_no,
      jobNo: r.job_no,
      jobName: r.job_name || "",
      budgetName: r.budget_name || "",
      item: r.item_name,
      specification: r.specification || "",
      unit: r.unit || "",
      qty: target,
      deliveryDate: toDateOnlyString(r.delivery_date),
      requestedBy: r.user_name || "",
      status: r.md_status || "pending",
      dispatchedQty: Number(r.md_dispatched_qty) || 0,
      receivedQty: Number(r.md_received_qty) || 0,
      remaining: target === null ? null : Math.max(0, r2(target - covered)),
      lastDispatchDate: toDateOnlyString(r.md_last_dispatch_date),
      receivedDate: toDateOnlyString(r.md_received_date),
      queuedAt: r.md_queued_at || null,
      queuedBy: r.queued_by_name || "",
      confirmedAt: r.md_confirmed_at || null,
      confirmedBy: r.confirmed_by_name || "",
      dispatches
    };
  };
  const dispatchOut = (d: any) => ({
    id: Number(d.id),
    entryId: Number(d.entry_id),
    qty: Number(d.qty),
    dispatchDate: toDateOnlyString(d.dispatch_date),
    supplier: d.supplier || "",
    rate: d.rate === null || d.rate === undefined ? null : Number(d.rate),
    poNo: d.po_no || "",
    challanNo: d.challan_no || "",
    vehicleNo: d.vehicle_no || "",
    note: d.note || "",
    source: d.source,
    status: d.status,
    sentBy: d.sent_by_name || "",
    createdById: Number(d.created_by) || 0,
    sentAt: d.created_at,
    receivedQty: d.received_qty === null || d.received_qty === undefined ? null : Number(d.received_qty),
    receivedDate: toDateOnlyString(d.received_date),
    receivedNote: d.received_note || "",
    receivedBy: d.received_by_name || "",
    receivedTime: d.received_time ? String(d.received_time).slice(0, 5) : "",
    receivedSupplier: d.received_supplier || "",
    truckNo: d.truck_no || "",
    vehicleType: d.vehicle_type || "",
    poStatus: d.po_status || "",
    receivedByText: d.received_by_text || "",
    cancelReason: d.cancel_reason || ""
  });
  const DISPATCH_SQL = `
    SELECT d.*, us.name AS sent_by_name, ur.name AS received_by_name
    FROM mpr_dispatches d
    LEFT JOIN users us ON us.id = d.created_by
    LEFT JOIN users ur ON ur.id = d.received_by`;
  async function dispatchesFor(entryIds: number[]): Promise<Map<number, any[]>> {
    const out = new Map<number, any[]>();
    if (!entryIds.length) return out;
    for (let i = 0; i < entryIds.length; i += 500) {
      const part = entryIds.slice(i, i + 500);
      const rows: any[] = (await queryDB(`${DISPATCH_SQL} WHERE d.entry_id IN (${part.map(() => "?").join(",")}) ORDER BY d.dispatch_date ASC, d.id ASC`, part)) || [];
      for (const d of rows) {
        const list = out.get(Number(d.entry_id)) || [];
        list.push(dispatchOut(d));
        out.set(Number(d.entry_id), list);
      }
    }
    return out;
  }

  // ---- Dispatch Material ------------------------------------------------------
  // view: open (not yet fully received; the default), received, all.
  app.get(
    "/api/mpr-dispatch/rows",
    ...dispatchGate,
    handler(async (req, res) => {
      const view = ["open", "received", "all"].includes(String(req.query.view)) ? String(req.query.view) : "open";
      // Only rows Purchase sent here from the MPR Entries report — and,
      // without "dispatch_all", only this account's own.
      const all = await seesAll(req);
      const me = Number(req.user.id);
      let sql = `${ROW_SQL} AND e.md_queued_at IS NOT NULL`;
      const params: any[] = [];
      if (!all) {
        sql += OWN_SQL;
        params.push(me, me);
      }
      if (view === "open") sql += " AND e.md_status <> 'received'";
      if (view === "received") sql += " AND e.md_status = 'received'";
      sql += " ORDER BY e.delivery_date ASC, p.project_name ASC, e.id ASC";
      const rows: any[] = (await queryDB(sql, params)) || [];
      const ds = await dispatchesFor(rows.map((r) => Number(r.id)));
      // Purchase orders put on these rows by Reports -> P.O Import.
      const pos = await poLinesFor(queryDB, rows.map((r) => Number(r.id)));
      res.setHeader("Cache-Control", "no-store");
      res.json({ all, rows: rows.map((r) => ({ ...rowOut(r, ds.get(Number(r.id)) || []), pos: pos.get(Number(r.id)) || [] })) });
    })
  );

  // Sends material: [{ entryId, qty, dispatchDate, supplier, rate, poNo, note }]. Challan No and
  // Vehicle No are not taken here: the project writes them when it receives the material
  // (POST /api/material-receive). Rows sent before that keep the ones they were given.
  // Checks every line first; saves only when all of them are right.
  app.post(
    "/api/mpr-dispatch/dispatch",
    ...dispatchGate,
    handler(async (req, res) => {
      const items: any[] = Array.isArray(req.body?.items) ? req.body.items.slice(0, 2000) : [];
      const source = req.body?.source === "excel" ? "excel" : "screen";
      if (!items.length) throw bad("Pick at least one MPR row to dispatch.");
      const today = todayInDhaka();
      const all = await seesAll(req);
      const me = Number(req.user.id);
      const errors: { index: number; entryId: number; error: string }[] = [];
      const clean: any[] = [];
      // Qty being sent in this same batch per row, so two lines can't overshoot together.
      const inBatch = new Map<number, number>();
      for (let i = 0; i < items.length; i++) {
        const it = items[i] || {};
        const entryId = Number(it.entryId);
        const fail = (error: string) => errors.push({ index: i, entryId, error });
        const rows: any[] = entryId ? (await queryDB(`${ROW_SQL} AND e.id = ?`, [entryId])) || [] : [];
        if (!rows[0]) {
          fail("MPR row not found (deleted, or not in this company).");
          continue;
        }
        const qty = num(it.qty);
        if (qty === null || qty <= 0) {
          fail("Enter the Qty sent.");
          continue;
        }
        const date = it.dispatchDate ? dateOf(it.dispatchDate) : today;
        if (!date) {
          fail("Dispatch date isn't a date.");
          continue;
        }
        if (date > today) {
          fail("Dispatch date can't be in the future.");
          continue;
        }
        if (rows[0].md_status === "received") {
          fail("This MPR row is already fully received.");
          continue;
        }
        if (!rows[0].md_queued_at) {
          fail("This MPR row isn't in Dispatch Material — send it there from the MPR Entries report first.");
          continue;
        }
        const ds = (await dispatchesFor([entryId])).get(entryId) || [];
        if (!all && !isOwn(rows[0], me, ds)) {
          fail("Someone else sent this MPR row to Dispatch Material — it isn't in your list.");
          continue;
        }
        const row = rowOut(rows[0], ds);
        const already = inBatch.get(entryId) || 0;
        if (row.remaining !== null && qty + already > row.remaining + EPS) {
          fail(`Only ${r2(row.remaining - already)} ${row.unit || ""} left to send on this row.`.replace(/\s+\./, "."));
          continue;
        }
        inBatch.set(entryId, already + qty);
        const rate = num(it.rate);
        clean.push({
          entryId,
          qty: r2(qty),
          date,
          supplier: str(it.supplier) || null,
          rate: rate === null ? null : r2(rate),
          poNo: str(it.poNo) || null,
          note: str(it.note, 1000) || null,
          row
        });
      }
      if (errors.length) {
        res.status(400).json({ error: `${errors.length} line${errors.length === 1 ? " needs" : "s need"} fixing — nothing was dispatched.`, errors });
        return;
      }
      const userId = Number(req.user.id);
      const byProject = new Map<number, { name: string; lines: string[] }>();
      for (const c of clean) {
        const r: any = await queryDB(
          `INSERT INTO mpr_dispatches (entry_id, qty, dispatch_date, supplier, rate, po_no, note, source, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [c.entryId, c.qty, c.date, c.supplier, c.rate, c.poNo, c.note, source, userId]
        );
        const id = Number(r.insertId);
        await log(
          c.entryId,
          id,
          "dispatch",
          c.qty,
          [c.supplier && `Supplier ${c.supplier}`, c.poNo && `P.O. ${c.poNo}`, c.note]
            .filter(Boolean)
            .join(" · "),
          userId
        );
        await refreshEntry(c.entryId);
        const p = byProject.get(c.row.projectId) || { name: c.row.projectName, lines: [] };
        p.lines.push(`${c.row.mprNo} ${c.row.item}: ${c.qty} ${c.row.unit || ""}`.trim());
        byProject.set(c.row.projectId, p);
      }
      // Tell the project's receivers what is on its way.
      for (const [projectId, p] of byProject) {
        const people: any[] =
          (await queryDB(
            `SELECT DISTINCT u.id FROM users u JOIN user_project_permissions upp ON upp.user_id = u.id
             WHERE upp.project_id = ? AND u.can_receive_material = 1 AND COALESCE(u.is_blocked, 0) = 0`,
            [projectId]
          ).catch(() => [])) || [];
        for (const u of people) {
          await createAlert(queryDB, {
            userId: Number(u.id),
            type: "mpr_dispatch",
            title: "Material dispatched",
            message: `${p.name}: ${p.lines.slice(0, 4).join("; ")}${p.lines.length > 4 ? ` and ${p.lines.length - 4} more` : ""}. Confirm it in Material Receive when it arrives.`,
            relatedType: "mpr_dispatch"
          });
        }
      }
      res.status(201).json({ dispatched: clean.length });
    })
  );

  // MPR Entries report -> "Send to Dispatch": these rows go to Dispatch Material.
  app.post(
    "/api/mpr-dispatch/queue",
    ...dispatchGate,
    handler(async (req, res) => {
      const ids = [...new Set<number>((Array.isArray(req.body?.entryIds) ? req.body.entryIds : []).map(Number).filter((n: number) => n > 0))].slice(0, 2000);
      if (!ids.length) throw bad("Tick at least one MPR row.");
      const rows: any[] = (await queryDB(`${ROW_SQL} AND e.id IN (${ids.map(() => "?").join(",")})`, ids)) || [];
      let added = 0,
        already = 0,
        done = 0;
      for (const r of rows) {
        if (r.md_status === "received") {
          done++;
          continue;
        }
        if (r.md_queued_at) {
          already++;
          continue;
        }
        await queryDB("UPDATE entries SET md_queued_at = NOW(), md_queued_by = ? WHERE id = ? AND md_queued_at IS NULL", [Number(req.user.id), Number(r.id)]);
        await log(Number(r.id), null, "queue", null, "Sent to Dispatch Material", Number(req.user.id));
        await refreshEntry(Number(r.id));
        added++;
      }
      res.json({ added, already, received: done, missing: ids.length - rows.length });
    })
  );
  // Back out of Dispatch Material — only while nothing has been sent on the row.
  app.post(
    "/api/mpr-dispatch/unqueue",
    ...dispatchGate,
    handler(async (req, res) => {
      const ids = [...new Set<number>((Array.isArray(req.body?.entryIds) ? req.body.entryIds : []).map(Number).filter((n: number) => n > 0))].slice(0, 2000);
      if (!ids.length) throw bad("Pick at least one MPR row.");
      let removed = 0,
        notYours = 0;
      const kept: number[] = [];
      const all = await seesAll(req);
      for (const id of ids) {
        if (!all) {
          const mine: any[] = (await queryDB("SELECT id FROM entries WHERE id = ? AND md_queued_by = ?", [id, Number(req.user.id)])) || [];
          if (!mine.length) {
            notYours++;
            continue;
          }
        }
        const sent: any[] = (await queryDB("SELECT COUNT(*) AS n FROM mpr_dispatches WHERE entry_id = ? AND status <> 'cancelled'", [id])) || [];
        if (Number(sent[0]?.n || 0) > 0) {
          kept.push(id);
          continue;
        }
        const r: any = await queryDB("UPDATE entries SET md_queued_at = NULL, md_queued_by = NULL, md_confirmed_at = NULL, md_confirmed_by = NULL WHERE id = ? AND md_queued_at IS NOT NULL", [id]);
        if (Number(r?.affectedRows)) {
          await log(id, null, "unqueue", null, "Taken out of Dispatch Material", Number(req.user.id));
          removed++;
        }
      }
      res.json({ removed, kept: kept.length, notYours });
    })
  );

  // A dispatch sent by mistake, while it isn't received yet.
  app.post(
    "/api/mpr-dispatch/dispatches/:id/cancel",
    ...dispatchGate,
    handler(async (req, res) => {
      const reason = str(req.body?.reason, 1000);
      if (!reason) throw bad("Say why it is cancelled.");
      const d: any = ((await queryDB("SELECT * FROM mpr_dispatches WHERE id = ?", [Number(req.params.id)])) || [])[0];
      if (!d) throw bad("Dispatch not found.", 404);
      if (d.status !== "sent") throw bad(d.status === "received" ? "Already received — it can't be cancelled." : "Already cancelled.");
      if (!(await seesAll(req)) && Number(d.created_by) !== Number(req.user.id)) {
        const mine: any[] = (await queryDB("SELECT id FROM entries WHERE id = ? AND md_queued_by = ?", [Number(d.entry_id), Number(req.user.id)])) || [];
        if (!mine.length) throw bad("Someone else sent this — you can't cancel it.", 403);
      }
      await queryDB("UPDATE mpr_dispatches SET status = 'cancelled', cancelled_by = ?, cancelled_at = NOW(), cancel_reason = ? WHERE id = ? AND status = 'sent'", [
        Number(req.user.id),
        reason,
        Number(d.id)
      ]);
      await log(Number(d.entry_id), Number(d.id), "cancel", Number(d.qty), reason, Number(req.user.id));
      res.json(await refreshEntry(Number(d.entry_id)));
    })
  );

  // ---- Material Receive (Self Service) ---------------------------------------
  async function canReceive(user: any): Promise<boolean> {
    if (user?.role === "superadmin") return true;
    const rows: any[] = (await queryDB("SELECT can_receive_material FROM users WHERE id = ?", [Number(user?.id)]).catch(() => [])) || [];
    return !!Number(rows[0]?.can_receive_material);
  }
  // The projects this account receives for: every one for an Admin or the
  // Superadmin, else the ones it was given (user_project_permissions).
  async function myProjectIds(user: any): Promise<number[] | null> {
    if (user.role === "superadmin" || user.role === "admin") return null;
    const rows: any[] = (await queryDB("SELECT project_id FROM user_project_permissions WHERE user_id = ?", [Number(user.id)])) || [];
    return rows.map((r) => Number(r.project_id));
  }
  const receiveGate = async (req: any) => {
    if (!(await canReceive(req.user))) throw bad("Material Receive isn't turned on for your account.", 403);
  };

  // The rows of this account's Project team(s) (PepmTeam.ts — every entry of
  // the Projects it was given) that Purchase took into Dispatch Material —
  // every status, read only.
  app.get(
    "/api/material-receive/my-mpr",
    authenticateToken,
    handler(async (req, res) => {
      await receiveGate(req);
      const team = teamScopeSql("e", req.user);
      const rows: any[] =
        (await queryDB(`${ROW_SQL} AND e.md_queued_at IS NOT NULL AND ${team.sql} ORDER BY e.md_status = 'received', e.delivery_date ASC, e.id ASC`, team.params)) || [];
      const ds = await dispatchesFor(rows.map((r) => Number(r.id)));
      // Where a take-back's new Delivery Date may fall (the date picker's limits).
      const out = [];
      for (const r of rows) {
        const w = await deliveryWindow(r, req.user.role);
        out.push({ ...rowOut(r, ds.get(Number(r.id)) || []), newDeliveryMin: w.min, newDeliveryMax: w.max });
      }
      res.setHeader("Cache-Control", "no-store");
      res.json({ rows: out });
    })
  );

  // Rows of my projects with material on the way (open), or the last 60 days
  // of what arrived (?view=received).
  app.get(
    "/api/material-receive",
    authenticateToken,
    handler(async (req, res) => {
      await receiveGate(req);
      const ids = await myProjectIds(req.user);
      res.setHeader("Cache-Control", "no-store");
      if (ids && !ids.length) return res.json({ rows: [] });
      const received = req.query.view === "received";
      let sql = ROW_SQL;
      const params: any[] = [];
      if (ids) {
        sql += ` AND e.project_id IN (${ids.map(() => "?").join(",")})`;
        params.push(...ids);
      }
      sql += received
        ? ` AND EXISTS (SELECT 1 FROM mpr_dispatches d WHERE d.entry_id = e.id AND d.status = 'received' AND d.received_date >= CURDATE() - INTERVAL 60 DAY)`
        : ` AND EXISTS (SELECT 1 FROM mpr_dispatches d WHERE d.entry_id = e.id AND d.status = 'sent')`;
      sql += " ORDER BY e.delivery_date ASC, e.id ASC";
      const rows: any[] = (await queryDB(sql, params)) || [];
      const ds = await dispatchesFor(rows.map((r) => Number(r.id)));
      res.json({ rows: rows.map((r) => rowOut(r, ds.get(Number(r.id)) || [])) });
    })
  );

  // "My MPR in Dispatch" -> Confirm: the project tells Purchase it does need
  // the row as it is (no take back) — while nothing has been sent on it.
  // Same switch as Take back; Purchase hears about it.
  app.post(
    "/api/material-receive/confirm",
    authenticateToken,
    handler(async (req, res) => {
      await receiveGate(req);
      const me = Number(req.user.id);
      if (req.user.role !== "superadmin") {
        const rows: any[] = (await queryDB("SELECT can_return_dispatch FROM users WHERE id = ?", [me])) || [];
        if (!Number(rows[0]?.can_return_dispatch)) throw bad("Confirming rows in Dispatch isn't turned on for your account.", 403);
      }
      const ids = [...new Set<number>((Array.isArray(req.body?.entryIds) ? req.body.entryIds : []).map(Number).filter((n: number) => n > 0))].slice(0, 500);
      if (!ids.length) throw bad("Pick at least one MPR row.");
      let confirmed = 0;
      const byQueuer = new Map<number, string[]>();
      for (const id of ids) {
        const entry: any = ((await queryDB(`${ROW_SQL} AND e.id = ?`, [id])) || [])[0];
        if (!entry || !(await onTeam(queryDB, req.user, entry.project_id, entry.created_by, entry.for_project_id)) || !entry.md_queued_at || entry.md_confirmed_at) continue;
        const sent: any[] = (await queryDB("SELECT COUNT(*) AS n FROM mpr_dispatches WHERE entry_id = ? AND status <> 'cancelled'", [id])) || [];
        if (Number(sent[0]?.n || 0) > 0) continue;
        const r: any = await queryDB("UPDATE entries SET md_confirmed_at = NOW(), md_confirmed_by = ? WHERE id = ? AND md_queued_at IS NOT NULL AND md_confirmed_at IS NULL", [me, id]);
        if (!Number(r?.affectedRows)) continue;
        await log(id, null, "confirm", null, "Confirmed by the project — still needed", me);
        confirmed++;
        const queuer = Number(entry.md_queued_by);
        if (queuer && queuer !== me) {
          const list = byQueuer.get(queuer) || [];
          list.push(`${entry.project_name} · ${entry.mpr_no} ${entry.item_name}`);
          byQueuer.set(queuer, list);
        }
      }
      for (const [userId, lines] of byQueuer) {
        await createAlert(queryDB, {
          userId,
          type: "mpr_dispatch",
          title: "MPR confirmed by the project",
          message: `${req.user.name || "The project"} confirmed: ${lines.slice(0, 4).join("; ")}${lines.length > 4 ? ` and ${lines.length - 4} more` : ""}`,
          relatedType: "mpr_dispatch"
        }).catch(() => {});
      }
      res.json({ confirmed });
    })
  );

  // "My MPR in Dispatch" -> Take back: the project takes rows it entered back
  // out of Dispatch Material, like Purchase's unqueue — only while nothing has
  // been sent on the row — and picks the row's new Delivery Date. Needs
  // Material Receive and its own switch (users.can_return_dispatch, off by
  // default). Purchase hears about it.
  // The new date follows the same rules as editing a Delivery Date
  // (EntriesRoutes.ts): not before today / the entry date, inside the
  // Budget's delivery range, and the Condition Set's "job_edit" notice.
  // The window a new Delivery Date must fall in: from the latest of today,
  // the entry date, the Budget's "from" and today + the notice days, up to
  // the Budget's "to" (null = open). The take-back date picker uses it too.
  async function deliveryWindow(entry: any, role: string) {
    const today = todayInDhaka();
    const entryDate = toDateOnlyString(entry.entry_date) || "";
    let from: string | null = null,
      to: string | null = null;
    if (entry.budget_id) {
      const b: any = ((await queryDB("SELECT delivery_date_from, delivery_date_to FROM budgets WHERE id = ?", [entry.budget_id])) || [])[0];
      from = toDateOnlyString(b?.delivery_date_from);
      to = toDateOnlyString(b?.delivery_date_to);
    }
    // The stricter of the general rule and this material's condition.
    const general = await resolveMinLeadDays(queryDB, "job_edit", { projectId: entry.project_id, budgetId: entry.budget_id, userRole: role });
    const mat = (await materialRules(queryDB, "job_edit", role)).get(materialKey(entry.item_name));
    const lead = mat && mat.days > (general ?? -1) ? mat.days : general;
    const earliest = lead !== null ? addDaysToDateStr(today, lead) : null;
    const min = [today, entryDate, from, earliest].filter(Boolean).sort().pop() as string;
    return { min, max: to, from, to, lead, earliest, floor: entryDate > today ? entryDate : today };
  }
  async function newDeliveryProblem(entry: any, date: string, role: string): Promise<string | null> {
    const w = await deliveryWindow(entry, role);
    if (date < w.floor) return `The new Delivery Date can't be earlier than ${w.floor}.`;
    if ((w.from && date < w.from) || (w.to && date > w.to)) return `Delivery Date must be between ${w.from || "—"} and ${w.to || "—"} for this Budget.`;
    if (w.earliest && date < w.earliest) return `Delivery Date needs at least ${w.lead} day(s) notice — the earliest allowed date is ${w.earliest}.`;
    if (w.max && w.min > w.max) return "No Delivery Date is possible inside this Budget's range any more — ask Purchase / the Admin.";
    return null;
  }
  app.post(
    "/api/material-receive/take-back",
    authenticateToken,
    handler(async (req, res) => {
      await receiveGate(req);
      const me = Number(req.user.id);
      if (req.user.role !== "superadmin") {
        const rows: any[] = (await queryDB("SELECT can_return_dispatch FROM users WHERE id = ?", [me])) || [];
        if (!Number(rows[0]?.can_return_dispatch)) throw bad("Taking rows back from Dispatch isn't turned on for your account.", 403);
      }
      const ids = [...new Set<number>((Array.isArray(req.body?.entryIds) ? req.body.entryIds : []).map(Number).filter((n: number) => n > 0))].slice(0, 500);
      if (!ids.length) throw bad("Pick at least one MPR row.");
      const reason = str(req.body?.reason, 1000);
      const newDate = dateOf(req.body?.deliveryDate);
      if (!newDate) throw bad("Pick the new Delivery Date.");
      let removed = 0,
        kept = 0,
        notYours = 0;
      const byQueuer = new Map<number, string[]>();
      for (const id of ids) {
        const entry: any = ((await queryDB(`${ROW_SQL} AND e.id = ?`, [id])) || [])[0];
        if (!entry || !(await onTeam(queryDB, req.user, entry.project_id, entry.created_by, entry.for_project_id))) {
          notYours++;
          continue;
        }
        const sent: any[] = (await queryDB("SELECT COUNT(*) AS n FROM mpr_dispatches WHERE entry_id = ? AND status <> 'cancelled'", [id])) || [];
        if (Number(sent[0]?.n || 0) > 0) {
          kept++;
          continue;
        }
        const problem = await newDeliveryProblem(entry, newDate, req.user.role);
        if (problem) throw bad(problem);
        const r: any = await queryDB("UPDATE entries SET md_queued_at = NULL, md_queued_by = NULL, md_confirmed_at = NULL, md_confirmed_by = NULL WHERE id = ? AND md_queued_at IS NOT NULL", [id]);
        if (!Number(r?.affectedRows)) continue;
        // The new Delivery Date, kept in the row's edit history (MPR Edit Log).
        const oldDate = toDateOnlyString(entry.delivery_date);
        if (oldDate !== newDate) {
          await queryDB("UPDATE entries SET delivery_date = ? WHERE id = ?", [newDate, id]);
          await queryDB("INSERT INTO entry_edit_history (entry_id, edited_by, field_name, old_value, new_value) VALUES (?, ?, 'delivery_date', ?, ?)", [id, me, oldDate, newDate]);
        }
        await log(id, null, "unqueue", null, `Taken back by the project · new Delivery Date ${newDate}${reason ? ` — ${reason}` : ""}`, me);
        removed++;
        const queuer = Number(entry.md_queued_by);
        if (queuer && queuer !== me) {
          const list = byQueuer.get(queuer) || [];
          list.push(`${entry.project_name} · ${entry.mpr_no} ${entry.item_name} (new delivery ${newDate})`);
          byQueuer.set(queuer, list);
        }
      }
      for (const [userId, lines] of byQueuer) {
        await createAlert(queryDB, {
          userId,
          type: "mpr_dispatch",
          title: "MPR taken back from Dispatch",
          message: `${req.user.name || "The project"} took back: ${lines.slice(0, 4).join("; ")}${lines.length > 4 ? ` and ${lines.length - 4} more` : ""}${reason ? `. Reason: ${reason}` : ""}`,
          relatedType: "mpr_dispatch"
        }).catch(() => {});
      }
      res.json({ removed, kept, notYours });
    })
  );

  // ---- Receiving -------------------------------------------------------------
  // What the project fills in once per delivery (one truck / challan):
  // { receivedDate, receivedTime, timeEdited, supplier, challanNo, vehicleType,
  // truckNo, poStatus, receivedBy, remarks }. Project, MPR No, material and Qty
  // come from each dispatch; Supplier too when Purchase gave one, else the
  // project types it. Challan No is required. Vehicle: "van" (no number) or
  // "truck" (Truck No required, numbers only: 11-2345).
  // A receiving date other than today needs a remark; so does a time the page
  // says was edited when it is more than TIME_GRACE_MIN minutes before now
  // (the date is checked here for certain; that the time was edited is the
  // page's word). The remark is the item's note, or `remarks` for the delivery.
  // Per item: { receivedQty, note } — less than was sent needs a note.
  const TIME_GRACE_MIN = 10;
  const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  function deliveryOf(body: any) {
    const date = body?.receivedDate ? dateOf(body.receivedDate) : todayInDhaka();
    if (!date) throw bad("Received date isn't a date.");
    if (date > todayInDhaka()) throw bad("Received date can't be in the future.");
    const time = str(body?.receivedTime, 8);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw bad("Enter the receiving time.");
    const nowTime = new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Dhaka", hour: "2-digit", minute: "2-digit", hour12: false });
    if (date === todayInDhaka() && time > nowTime) throw bad("Receiving time can't be in the future.");
    const challanNo = str(body?.challanNo, 100);
    if (!challanNo) throw bad("Enter the challan number.");
    const vehicleType = str(body?.vehicleType, 10).toLowerCase();
    if (vehicleType !== "van" && vehicleType !== "truck") throw bad("Pick Van or Truck.");
    let truckNo = "";
    if (vehicleType === "truck") {
      truckNo = str(body?.truckNo, 40).replace(/^-+|-+$/g, "");
      if (!truckNo) throw bad("Enter the truck number.");
      if (!/^[0-9]+(-[0-9]+)*$/.test(truckNo)) throw bad("Truck No can only have numbers (e.g. 11-2345).");
    }
    const poStatus = str(body?.poStatus, 40);
    if (!PO_STATUSES.includes(poStatus)) throw bad("Pick the PO status.");
    const receivedBy = str(body?.receivedBy);
    if (!receivedBy) throw bad("Enter who received it.");
    const minutesAgo = date === todayInDhaka() ? toMinutes(nowTime) - toMinutes(time) : 0;
    const changed = date !== todayInDhaka() || (body?.timeEdited === true && minutesAgo > TIME_GRACE_MIN);
    return { date, time, challanNo, vehicleType, truckNo, poStatus, receivedBy, supplier: str(body?.supplier), changed, remarks: str(body?.remarks, 1000) };
  }
  type Delivery = ReturnType<typeof deliveryOf>;

  // Checks one dispatch against the delivery; throws with the reason.
  async function checkReceipt(user: any, dispatchId: number, line: any, dl: Delivery) {
    const d: any = ((await queryDB("SELECT * FROM mpr_dispatches WHERE id = ?", [dispatchId])) || [])[0];
    if (!d) throw bad("Dispatch not found.", 404);
    const entry: any = ((await queryDB(`${ROW_SQL} AND e.id = ?`, [Number(d.entry_id)])) || [])[0];
    if (!entry) throw bad("MPR row not found.", 404);
    const ids = await myProjectIds(user);
    if (ids && !ids.includes(Number(entry.project_id))) throw bad("This isn't one of your projects.", 403);
    if (d.status !== "sent") throw bad(d.status === "received" ? "Already received." : "This dispatch was cancelled by Purchase.");
    const qty = num(line?.receivedQty);
    if (qty === null || qty < 0) throw bad("Enter the Qty that arrived.");
    if (qty > Number(d.qty) + EPS) throw bad(`More than was sent (${Number(d.qty)}).`);
    const sentOn = toDateOnlyString(d.dispatch_date);
    if (sentOn && dl.date < sentOn) throw bad(`Received date can't be before it was sent (${sentOn}).`);
    const supplier = str(d.supplier) || dl.supplier;
    if (!supplier) throw bad("Enter the supplier name.");
    const note = str(line?.note, 1000);
    const short = qty < Number(d.qty) - EPS;
    if (short && !note) throw bad("Less than was sent — say why (short, damaged…).");
    // The date / time was changed: a remark says why (this item's note, or the delivery's).
    const remark = note || (dl.changed ? dl.remarks : "");
    if (dl.changed && !remark) throw bad("The receiving date / time was changed — say why in Remarks.");
    return { d, entry, qty: r2(qty), note: remark, short, supplier };
  }
  type Receipt = Awaited<ReturnType<typeof checkReceipt>>;

  // Saves one checked receipt; false when someone received it meanwhile.
  async function saveReceipt(userId: number, c: Receipt, dl: Delivery): Promise<boolean> {
    const { d, qty, note, short, supplier } = c;
    const done: any = await queryDB(
      `UPDATE mpr_dispatches SET status = 'received', received_qty = ?, received_date = ?, received_time = ?, received_supplier = ?, challan_no = ?, vehicle_type = ?, truck_no = ?, po_status = ?,
         received_by_text = ?, received_note = ?, received_by = ?, received_at = NOW() WHERE id = ? AND status = 'sent'`,
      [qty, dl.date, dl.time, str(d.supplier) ? null : supplier, dl.challanNo, dl.vehicleType, dl.truckNo || null, dl.poStatus, dl.receivedBy, note || null, userId, Number(d.id)]
    );
    if (!Number(done?.affectedRows)) return false;
    const recvDetail = [dl.time, dl.changed && "Date / time changed", `Challan ${dl.challanNo}`, dl.vehicleType === "van" ? "Van" : `Truck ${dl.truckNo}`, dl.poStatus, `Received by ${dl.receivedBy}`, !str(d.supplier) && `Supplier ${supplier}`].filter(Boolean).join(" · ");
    await log(Number(d.entry_id), Number(d.id), "receive", qty, short ? `${recvDetail} · Short by ${r2(Number(d.qty) - qty)} — ${note}` : [recvDetail, note].filter(Boolean).join(" · "), userId);
    return true;
  }

  // Purchase hears about short receipts — one alert per Purchase account.
  async function alertShort(list: Receipt[]) {
    const byUser = new Map<number, string[]>();
    for (const c of list) {
      if (!c.short || !c.d.created_by) continue;
      const lines = byUser.get(Number(c.d.created_by)) || [];
      lines.push(`${c.entry.project_name} · ${c.entry.mpr_no} ${c.entry.item_name}: ${c.qty} of ${Number(c.d.qty)} arrived — ${c.note}`);
      byUser.set(Number(c.d.created_by), lines);
    }
    for (const [userId, lines] of byUser) {
      await createAlert(queryDB, {
        userId,
        type: "mpr_dispatch",
        title: "Material received short",
        message: `${lines.slice(0, 4).join("; ")}${lines.length > 4 ? ` and ${lines.length - 4} more` : ""}`,
        relatedType: "mpr_dispatch"
      }).catch(() => {});
    }
  }

  // Several items of one delivery (same project and P.O.; one truck, one challan) at once:
  // { items: [{ dispatchId, receivedQty, note }], ...delivery }. Every item
  // is checked first; nothing is saved unless all of them are right.
  app.post(
    "/api/material-receive/bulk",
    authenticateToken,
    handler(async (req, res) => {
      await receiveGate(req);
      const items: any[] = Array.isArray(req.body?.items) ? req.body.items.slice(0, 200) : [];
      if (!items.length) throw bad("Pick at least one item.");
      const dl = deliveryOf(req.body);
      const seen = new Set<number>();
      const errors: { dispatchId: number; error: string }[] = [];
      const ok: Receipt[] = [];
      for (const it of items) {
        const dispatchId = Number(it?.dispatchId);
        if (seen.has(dispatchId)) continue;
        seen.add(dispatchId);
        try {
          ok.push(await checkReceipt(req.user, dispatchId, it, dl));
        } catch (e: any) {
          errors.push({ dispatchId, error: e.message });
        }
      }
      if (errors.length) {
        res.status(400).json({ error: `${errors.length} item${errors.length === 1 ? " needs" : "s need"} fixing — nothing was received.`, errors });
        return;
      }
      const saved: Receipt[] = [];
      const entries = new Set<number>();
      for (const c of ok) {
        if (await saveReceipt(Number(req.user.id), c, dl)) {
          saved.push(c);
          entries.add(Number(c.d.entry_id));
        }
      }
      let complete = 0;
      for (const id of entries) if ((await refreshEntry(id)).status === "received") complete++;
      await alertShort(saved);
      res.json({ received: saved.length, skipped: ok.length - saved.length, complete });
    })
  );

  // One dispatch: { receivedQty, note, ...delivery }.
  app.post(
    "/api/material-receive/:dispatchId",
    authenticateToken,
    handler(async (req, res) => {
      await receiveGate(req);
      const dl = deliveryOf(req.body);
      const c = await checkReceipt(req.user, Number(req.params.dispatchId), req.body, dl);
      if (!(await saveReceipt(Number(req.user.id), c, dl))) throw bad("Already received.");
      const now = await refreshEntry(Number(c.d.entry_id));
      await alertShort([c]);
      res.json(now);
    })
  );

  // ---- Timeline of one MPR row ------------------------------------------------
  // For Dispatch Material, the MPR Entries report (Reports "read"), or a
  // receiver of the row's project.
  app.get(
    "/api/mpr-dispatch/entries/:id/timeline",
    authenticateToken,
    handler(async (req, res) => {
      const entryId = Number(req.params.id);
      const entry: any = ((await queryDB(`${ROW_SQL} AND e.id = ?`, [entryId])) || [])[0];
      if (!entry) throw bad("MPR row not found.", 404);
      let ok = (await hasModuleLayer(req.user, "reports", "dispatch_material")) || (await hasModuleLayer(req.user, "reports", "read"));
      if (!ok && (await canReceive(req.user))) {
        // A receiver of the row's project, or the one who entered the row.
        const ids = await myProjectIds(req.user);
        ok = !ids || ids.includes(Number(entry.project_id)) || Number(entry.created_by) === Number(req.user.id);
      }
      if (!ok) throw bad("You don't have access to this MPR row.", 403);
      res.setHeader("Cache-Control", "no-store");
      res.json(await timelineOf(entry));
    })
  );
  async function timelineOf(entry: any) {
    const rows: any[] =
      (await queryDB(
        `SELECT l.*, u.name AS user_name FROM mpr_fulfil_log l LEFT JOIN users u ON u.id = l.user_id WHERE l.entry_id = ? ORDER BY l.created_at ASC, l.id ASC`,
        [Number(entry.id)]
      )) || [];
    return {
      row: rowOut(entry, (await dispatchesFor([Number(entry.id)])).get(Number(entry.id)) || []),
      events: [
        { action: "request", qty: entry.md_target_qty ?? entry.requisitioned_qty ?? null, detail: `Delivery date ${toDateOnlyString(entry.delivery_date) || "—"}`, at: toDateOnlyString(entry.entry_date), by: entry.user_name || "" },
        ...rows.map((l) => ({ action: l.action, qty: l.qty === null ? null : Number(l.qty), detail: l.detail || "", at: l.created_at, by: l.user_name || "" }))
      ]
    };
  }

  // =========================================================================
  // Undelivered MPR & Close short (PEPM Reports layer "close_short",
  // explicit-only). A row whose material won't (all) arrive inside its
  // Budget: the rest is set aside — no longer owed, Purchase can't dispatch
  // it, its Budget allocation stays with the row (nothing else can take it)
  // until someone decides where it goes. Nothing is deleted; Undo puts it
  // back while the Budget's last delivery date hasn't passed.
  // =========================================================================
  const closeGate = [authenticateToken, requireModule("reports"), requireModuleLayer("reports", "close_short")];
  // Per row: asked, received, on the way (sent, not received), set aside,
  // and what can still be set aside (asked - set aside - received - on the way).
  const UNDELIVERED_SQL = `
    SELECT e.id, e.item_name, e.delivery_date, e.requisitioned_qty, e.created_by, e.budget_id, e.project_id,
           COALESCE(e.closed_short_qty, 0) AS closed_short_qty, e.closed_short_at, e.closed_short_reason,
           csu.name AS closed_short_by_name, bi.req_qty, bi.unit, j.job_no, m.mpr_no, p.project_name, u.name AS owner_name,
           b.budget_name, b.delivery_date_to,
           COALESCE((SELECT SUM(d.received_qty) FROM mpr_dispatches d WHERE d.entry_id = e.id AND d.status = 'received'), 0) AS received_qty,
           COALESCE((SELECT SUM(d.qty) FROM mpr_dispatches d WHERE d.entry_id = e.id AND d.status = 'sent'), 0) AS on_way_qty,
           (SELECT ROUND(COALESCE(e.computed_amount, 0) / NULLIF(e.requisitioned_qty, 0), 4)) AS unit_amount
    FROM entries e
    LEFT JOIN budget_items bi ON bi.id = e.budget_item_id
    LEFT JOIN jobs j ON j.id = e.job_id
    LEFT JOIN mpr_numbers m ON m.id = e.mpr_id
    LEFT JOIN projects p ON p.id = e.project_id
    LEFT JOIN users u ON u.id = e.created_by
    LEFT JOIN users csu ON csu.id = e.closed_short_by
    LEFT JOIN budgets b ON b.id = e.budget_id
    WHERE e.deleted_at IS NULL`;
  const undeliveredOut = (r: any, today: string) => {
    const asked = askedOf(r) ?? 0;
    const setAside = Number(r.closed_short_qty) || 0;
    const received = Number(r.received_qty) || 0;
    const onWay = Number(r.on_way_qty) || 0;
    const owed = Math.max(0, r2(asked - setAside - received));
    const due = toDateOnlyString(r.delivery_date);
    const unitAmount = Number(r.unit_amount) || 0;
    return {
      id: Number(r.id),
      jobNo: r.job_no,
      mprNo: r.mpr_no,
      item: r.item_name,
      unit: r.unit || "",
      projectId: Number(r.project_id),
      projectName: r.project_name,
      owner: r.owner_name || "",
      budgetId: r.budget_id ? Number(r.budget_id) : null,
      budgetName: r.budget_name || "",
      budgetLastDate: toDateOnlyString(r.delivery_date_to),
      deliveryDate: due,
      passed: !!due && due < today,
      asked,
      received,
      onWay,
      setAside,
      owed,
      canSetAside: Math.max(0, r2(asked - setAside - received - onWay)),
      owedValue: r2(owed * unitAmount),
      setAsideValue: r2(setAside * unitAmount),
      setAsideAt: r.closed_short_at ? new Date(r.closed_short_at).toISOString() : null,
      setAsideBy: r.closed_short_by_name || "",
      setAsideReason: r.closed_short_reason || ""
    };
  };

  // Budgets with MPR rows, newest first — the page's Budget picker.
  app.get(
    "/api/mpr/undelivered/budgets",
    ...closeGate,
    handler(async (_req, res) => {
      const rows: any[] =
        (await queryDB(
          `SELECT b.id, b.budget_name, b.delivery_date_from, b.delivery_date_to, COUNT(e.id) AS rows_n
           FROM budgets b JOIN entries e ON e.budget_id = b.id AND e.deleted_at IS NULL
           GROUP BY b.id ORDER BY COALESCE(b.delivery_date_to, b.created_at) DESC, b.id DESC`
        )) || [];
      res.json(rows.map((b) => ({ id: Number(b.id), name: b.budget_name, from: toDateOnlyString(b.delivery_date_from), to: toDateOnlyString(b.delivery_date_to), rows: Number(b.rows_n) })));
    })
  );

  // GET /api/mpr/undelivered?budget_id=&project_id=&show=passed|all
  //   { rows: still owed, setAside: rows with a part set aside, totals }
  app.get(
    "/api/mpr/undelivered",
    ...closeGate,
    handler(async (req, res) => {
      const today = todayInDhaka();
      const budgetId = Number(req.query.budget_id) || null;
      const projectId = Number(req.query.project_id) || null;
      const params: any[] = [];
      let where = "";
      if (budgetId) {
        where += " AND e.budget_id = ?";
        params.push(budgetId);
      }
      if (projectId) {
        where += " AND e.project_id = ?";
        params.push(projectId);
      }
      const all = ((await queryDB(`${UNDELIVERED_SQL}${where} ORDER BY e.delivery_date ASC, e.id ASC LIMIT 5000`, params)) || []).map((r: any) => undeliveredOut(r, today));
      const owedRows = all.filter((r: any) => r.owed > EPS && (req.query.show === "all" || r.passed || (r.budgetLastDate && r.deliveryDate && r.deliveryDate > r.budgetLastDate)));
      const setAside = all.filter((r: any) => r.setAside > EPS);
      res.json({
        rows: owedRows,
        setAside,
        totals: {
          rows: all.length,
          owedRows: all.filter((r: any) => r.owed > EPS).length,
          owedValue: r2(all.reduce((n: number, r: any) => n + r.owedValue, 0)),
          setAsideRows: setAside.length,
          setAsideValue: r2(setAside.reduce((n: number, r: any) => n + r.setAsideValue, 0))
        }
      });
    })
  );

  // POST /api/mpr/close-short { items: [{ entryId, qty }], reason }
  app.post(
    "/api/mpr/close-short",
    ...closeGate,
    handler(async (req, res) => {
      const me = Number(req.user.id);
      const reason = str(req.body?.reason, 500);
      if (reason.length < 3) throw bad("Write why the rest is set aside.");
      const items: { entryId: number; qty: number }[] = (Array.isArray(req.body?.items) ? req.body.items : [])
        .map((x: any) => ({ entryId: Number(x?.entryId), qty: num(x?.qty) ?? 0 }))
        .filter((x: any) => x.entryId > 0)
        .slice(0, 500);
      if (!items.length) throw bad("Pick at least one MPR row.");
      const today = todayInDhaka();
      const problems: string[] = [];
      let done = 0;
      for (const it of items) {
        const r: any = ((await queryDB(`${UNDELIVERED_SQL} AND e.id = ?`, [it.entryId])) || [])[0];
        if (!r) {
          problems.push(`Row #${it.entryId} not found.`);
          continue;
        }
        const row = undeliveredOut(r, today);
        if (!(it.qty > 0)) {
          problems.push(`${row.mprNo}: enter how much to set aside.`);
          continue;
        }
        if (it.qty > row.canSetAside + EPS) {
          problems.push(
            `${row.mprNo}: at most ${row.canSetAside} can be set aside${row.onWay > 0 ? ` (${row.onWay} is on the way — cancel that dispatch first to set it aside too)` : ""}.`
          );
          continue;
        }
        const qty = r2(it.qty);
        await queryDB(
          "UPDATE entries SET closed_short_qty = COALESCE(closed_short_qty, 0) + ?, closed_short_at = NOW(), closed_short_by = ?, closed_short_reason = ? WHERE id = ?",
          [qty, me, reason, it.entryId]
        );
        await refreshEntry(it.entryId);
        await log(it.entryId, null, "close_short", qty, `Set aside — ${reason}`, me);
        await queryDB("INSERT INTO entry_edit_history (entry_id, edited_by, field_name, old_value, new_value) VALUES (?, ?, 'close_short', ?, ?)", [
          it.entryId,
          me,
          String(row.setAside),
          `${qty}${row.unit ? ` ${row.unit}` : ""} set aside — ${reason}`.slice(0, 1000)
        ]).catch(() => undefined);
        done++;
      }
      if (!done && problems.length) throw bad(problems.join(" "));
      res.json({ done, problems });
    })
  );

  // POST /api/mpr/close-short/undo { entryId } — the set-aside Qty is owed
  // again; only while the Budget's last delivery date hasn't passed.
  app.post(
    "/api/mpr/close-short/undo",
    ...closeGate,
    handler(async (req, res) => {
      const me = Number(req.user.id);
      const entryId = Number(req.body?.entryId);
      const r: any = ((await queryDB(`${UNDELIVERED_SQL} AND e.id = ?`, [entryId])) || [])[0];
      if (!r) throw bad("MPR row not found.", 404);
      const row = undeliveredOut(r, todayInDhaka());
      if (!(row.setAside > 0)) throw bad("Nothing is set aside on this row.");
      if (row.budgetLastDate && row.budgetLastDate < todayInDhaka())
        throw bad(`This Budget's last delivery date (${row.budgetLastDate}) has passed — the set-aside Qty can't be owed in it again.`);
      await queryDB("UPDATE entries SET closed_short_qty = 0, closed_short_at = NULL, closed_short_by = NULL, closed_short_reason = NULL WHERE id = ?", [entryId]);
      await refreshEntry(entryId);
      await log(entryId, null, "close_short_undo", row.setAside, "Set-aside Qty owed again", me);
      await queryDB("INSERT INTO entry_edit_history (entry_id, edited_by, field_name, old_value, new_value) VALUES (?, ?, 'close_short_undo', ?, ?)", [
        entryId,
        me,
        String(row.setAside),
        `${row.setAside}${row.unit ? ` ${row.unit}` : ""} owed again`
      ]).catch(() => undefined);
      res.json({ success: true });
    })
  );

  return { refreshEntry, canReceive, myProjectIds };
}
