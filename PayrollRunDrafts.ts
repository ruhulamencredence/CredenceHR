/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Run Payroll, split between HR and Accounts.
//
//   HR ("Payroll" layer)             steps 1–2: month, Attendance & Leave →
//                                    "Submit to Accounts" (saved here).
//   Accounts ("Run Payroll —         steps 3–5 on that submitted month:
//    Adjustments, Calculate &        Adjustments (OT, Bonus, Fine), Preview &
//    Submit", payroll_calculate)     Calculate, Submit — or "Return to HR".
//
// The days Accounts calculates with are always the ones HR submitted: an
// account without HR's layer gets its attendance fields taken from the saved
// month, never from what its browser sends (applySubmittedDays). HR can
// change and submit again until Accounts submits the month.
//
// One row per company and salary month (payroll_run_drafts, company-owned).

import type { Express } from "express";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;

interface Deps {
  authenticateToken: any;
  requireAdmin: any;
  requireModule: (moduleKey: "payroll") => any;
  requireModuleLayer: (moduleKey: "payroll", layer: any) => any;
  hasModuleLayer: (user: any, moduleKey: "payroll", layer: any) => Promise<boolean>;
  queryDB: QueryDB;
  createAlert: (queryDB: QueryDB, params: { userId: number; type: any; title: string; message: string; relatedType?: string; relatedId?: number }) => Promise<void>;
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY_FIELDS = [
  "total_working_days",
  "present_days",
  "absent_days",
  "leave_days",
  "lwp_days",
  "late_count",
  "late_deduction_days",
  "extreme_late_count",
  "extreme_late_deduction_days",
  // The Attendance Sheet's own columns (Run Payroll step 2): kept with the
  // month so HR's sheet, its Excel and Accounts all see the same days.
  "weekly_holidays",
  "govt_holidays",
  "cl_days",
  "sl_days",
  "other_leave_days"
] as const;

const monthName = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleString("en-US", { month: "long", year: "numeric" });
};
const whole = (v: any) => Math.max(0, Math.round(Number(v) || 0));
// Day counts that can be a half day (half-day leave): to the nearest 0.5.
const HALF_FIELDS = new Set(["present_days", "absent_days", "leave_days", "lwp_days", "cl_days", "sl_days", "other_leave_days"]);
const days = (f: string, v: any) => (HALF_FIELDS.has(f) ? Math.max(0, Math.round((Number(v) || 0) * 2) / 2) : whole(v));

export async function ensurePayrollRunDraftsSchema(queryDB: QueryDB) {
  await queryDB(`
    CREATE TABLE IF NOT EXISTS payroll_run_drafts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL DEFAULT 1,
      month_year VARCHAR(7) NOT NULL,
      status ENUM('submitted','returned','done','review') NOT NULL DEFAULT 'submitted',
      rows_json MEDIUMTEXT NOT NULL,
      employee_count INT NOT NULL DEFAULT 0,
      submitted_by INT NULL,
      submitted_at TIMESTAMP NULL DEFAULT NULL,
      returned_by INT NULL,
      returned_at TIMESTAMP NULL DEFAULT NULL,
      return_note VARCHAR(1000) NULL,
      done_by INT NULL,
      done_at TIMESTAMP NULL DEFAULT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_payroll_run_draft (company_id, month_year)
    )
  `);
  // review = the days are with the HR Director / MD (days-first order).
  await queryDB("ALTER TABLE payroll_run_drafts MODIFY COLUMN status ENUM('submitted','returned','done','review') NOT NULL DEFAULT 'submitted'").catch((e: any) =>
    console.warn("⚠️ payroll_run_drafts.status: " + e.message)
  );
}

// Payroll -> Salary Setup -> "Fixed / No late cut": how attendance counts
// for a person, set once (by HR, the "Payroll" layer) for every month after.
// fixed_salary = the salary is not attendance-based (every day payable);
// no_late_cut = lates are counted and shown but no day is cut for them.
export async function ensurePayrollAttendanceRulesSchema(queryDB: QueryDB) {
  await queryDB(`
    CREATE TABLE IF NOT EXISTS payroll_attendance_rules (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL DEFAULT 1,
      employee_id INT NOT NULL,
      fixed_salary TINYINT(1) NOT NULL DEFAULT 0,
      no_late_cut TINYINT(1) NOT NULL DEFAULT 0,
      reason VARCHAR(500) NULL,
      updated_by INT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_payroll_attendance_rule (company_id, employee_id)
    )
  `);
}

export interface AttendanceRule {
  fixed_salary: boolean;
  no_late_cut: boolean;
  reason: string | null;
}

export async function loadAttendanceRules(queryDB: QueryDB): Promise<Map<number, AttendanceRule>> {
  const rows: any[] = (await queryDB("SELECT employee_id, fixed_salary, no_late_cut, reason FROM payroll_attendance_rules").catch(() => [])) || [];
  return new Map(rows.map((r) => [Number(r.employee_id), { fixed_salary: !!Number(r.fixed_salary), no_late_cut: !!Number(r.no_late_cut), reason: r.reason || null }]));
}

// A person's rule applied to their days — the same on HR's sheet and in the
// calculation, so a browser can't pay a Fixed person less (or a late cut a
// "No late cut" person).
export function applyAttendanceRule<T extends Record<string, any>>(row: T, rule: AttendanceRule | undefined): T {
  if (!rule) return row;
  const out: any = { ...row };
  if (rule.fixed_salary) {
    out.absent_days = 0;
    out.lwp_days = 0;
    out.present_days = Math.max(0, whole(out.total_working_days) - days("leave_days", out.leave_days));
  }
  if (rule.fixed_salary || rule.no_late_cut) {
    out.late_deduction_days = 0;
    out.extreme_late_deduction_days = 0;
  }
  return out;
}

async function draftOf(queryDB: QueryDB, monthYear: string) {
  const rows: any[] =
    (await queryDB(
      `SELECT d.*, s.name AS submitted_by_name, r.name AS returned_by_name
         FROM payroll_run_drafts d
         LEFT JOIN users s ON s.id = d.submitted_by
         LEFT JOIN users r ON r.id = d.returned_by
        WHERE d.month_year = ? LIMIT 1`,
      [monthYear]
    )) || [];
  return rows[0] || null;
}

const publicDraft = (d: any) =>
  d && {
    month_year: d.month_year,
    status: d.status,
    employee_count: Number(d.employee_count) || 0,
    submitted_by_name: d.submitted_by_name || null,
    submitted_at: d.submitted_at,
    returned_by_name: d.returned_by_name || null,
    returned_at: d.returned_at,
    return_note: d.return_note || null,
    done_at: d.done_at,
    employees: (() => {
      try {
        return JSON.parse(d.rows_json || "[]");
      } catch {
        return [];
      }
    })()
  };

// Calculating without HR's "Payroll" layer (Accounts): the days come from
// the month HR submitted, whatever the browser sent, and only the people HR
// included. With HR's layer too (or Superadmin) the rows are used as sent.
export async function applySubmittedDays(
  queryDB: QueryDB,
  hasModuleLayer: Deps["hasModuleLayer"],
  user: any,
  monthYear: string,
  employees: any[]
): Promise<{ employees: any[] } | { error: string }> {
  const rules = await loadAttendanceRules(queryDB);
  const withRules = (list: any[]) => list.map((r) => applyAttendanceRule(r, rules.get(Number(r?.employee_id))));
  // Days-first order: nobody calculates until the HR Director and the MD have
  // seen the days (the month is "calc"), and then only with those days.
  const daysOrder = (await monthFlow(queryDB, monthYear)) === "days";
  if (daysOrder) {
    const b: any = ((await queryDB("SELECT status FROM payroll_batches WHERE month_year = ? LIMIT 1", [monthYear]).catch(() => [])) || [])[0];
    const st = String(b?.status || "draft");
    if (st !== "calc") {
      if (st === "md_final" || st === "approved" || st === "paid" || st === "corrections") return { error: `${monthName(monthYear)}'s salaries are already with the MD / Accounts — ask for them back first.` };
      return { error: `${monthName(monthYear)}'s days are ${DAYS_STAGE_TEXT[st] || "being fixed by HR"} — Accounts calculates once the MD has seen them.` };
    }
  } else if (await hasModuleLayer(user, "payroll", "read").catch(() => false)) return { employees: withRules(employees || []) };
  const d = await draftOf(queryDB, monthYear);
  // Days-first order: Accounts may calculate again (after the MD sent it back) with the same days.
  if (!d || !(d.status === "submitted" || (daysOrder && d.status === "done"))) return { error: `HR hasn't submitted ${monthName(monthYear)}'s attendance yet.` };
  const byId = new Map<number, any>();
  try {
    for (const r of JSON.parse(d.rows_json || "[]")) byId.set(Number(r.employee_id), r);
  } catch {
    // an unreadable month counts as empty
  }
  const out: any[] = [];
  for (const row of employees || []) {
    const hr = byId.get(Number(row?.employee_id));
    if (!hr) continue;
    out.push({
      ...row,
      total_working_days: whole(hr.total_working_days),
      present_days: days("present_days", hr.present_days),
      absent_days: days("absent_days", hr.absent_days),
      leave_days: days("leave_days", hr.leave_days),
      lwp_days: days("lwp_days", hr.lwp_days),
      // Delay + Extreme Delay together, as the calculation takes them.
      late_count: whole(hr.late_count) + whole(hr.extreme_late_count),
      late_deduction_days: whole(hr.late_deduction_days) + whole(hr.extreme_late_deduction_days)
    });
  }
  return { employees: withRules(out) };
}

// Which order a salary month follows (8 Dec 2026). 'days' = the days go to
// the HR Director and the MD before Accounts calculates, and the MD approves
// the salaries with amounts before payment (payroll_batches.flow). A month
// already under way the old way (salaries made, or days already with
// Accounts) keeps the old order to the end.
export async function monthFlow(queryDB: QueryDB, monthYear: string): Promise<"days" | "old"> {
  const b: any = ((await queryDB("SELECT status, flow FROM payroll_batches WHERE month_year = ? LIMIT 1", [monthYear]).catch(() => [])) || [])[0];
  if (b?.flow === "days") return "days";
  if (b?.flow === "old") return "old";
  if (b && b.status !== "draft") return "old";
  const runs: any = ((await queryDB("SELECT COUNT(*) AS n FROM payrolls WHERE month_year = ?", [monthYear]).catch(() => [])) || [])[0];
  if (Number(runs?.n) > 0) return "old";
  const d: any = ((await queryDB("SELECT status FROM payroll_run_drafts WHERE month_year = ? LIMIT 1", [monthYear]).catch(() => [])) || [])[0];
  if (d && d.status !== "review") return "old";
  return "days";
}
const DAYS_STAGE_TEXT: Record<string, string> = {
  days_hrd: "with the HR Director",
  days_md: "with the MD",
  draft: "with HR"
};

// The month's payrolls were made: the submitted month is done.
export async function markRunDraftDone(queryDB: QueryDB, monthYear: string, userId: number) {
  await queryDB("UPDATE payroll_run_drafts SET status = 'done', done_by = ?, done_at = NOW() WHERE month_year = ? AND status = 'submitted'", [userId, monthYear]).catch(() => {});
}

// Who holds a Payroll layer (Superadmins when nobody does).
export async function payrollLayerHolders(queryDB: QueryDB, layer: string): Promise<number[]> {
  const rows: any[] = (await queryDB("SELECT DISTINCT user_id FROM admin_module_permission_layers WHERE module_key = 'payroll' AND layer_key = ?", [layer]).catch(() => [])) || [];
  const ids = rows.map((r) => Number(r.user_id)).filter(Boolean);
  if (ids.length) return ids;
  const supers: any[] = (await queryDB("SELECT id FROM users WHERE role = 'superadmin'").catch(() => [])) || [];
  return supers.map((r) => Number(r.id)).filter(Boolean);
}

async function calculatorIds(queryDB: QueryDB): Promise<number[]> {
  const rows: any[] =
    (await queryDB("SELECT DISTINCT user_id FROM admin_module_permission_layers WHERE module_key = 'payroll' AND layer_key = 'payroll_calculate'").catch(() => [])) || [];
  const ids = rows.map((r) => Number(r.user_id)).filter(Boolean);
  if (ids.length) return ids;
  const supers: any[] = (await queryDB("SELECT id FROM users WHERE role = 'superadmin'").catch(() => [])) || [];
  return supers.map((r) => Number(r.id)).filter(Boolean);
}

export function registerPayrollRunDraftRoutes(app: Express, deps: Deps) {
  const { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB, createAlert } = deps;
  void ensurePayrollRunDraftsSchema(queryDB).catch((err) => console.warn("⚠️ Could not create payroll_run_drafts: " + err.message));
  void ensurePayrollAttendanceRulesSchema(queryDB).catch((err) => console.warn("⚠️ Could not create payroll_attendance_rules: " + err.message));

  // Fixed / No late cut — who has a rule (Salary Setup's list, the sheet's
  // labels, the Excel note). Reading follows Payroll's read rule.
  app.get("/api/payroll/attendance-rules", authenticateToken, requireAdmin, requireModule("payroll"), async (_req: any, res) => {
    try {
      const rows: any[] =
        (await queryDB(
          `SELECT r.employee_id, r.fixed_salary, r.no_late_cut, r.reason, r.updated_at, u.name AS updated_by_name,
                  e.name, e.employee_id AS employee_code, e.designation, e.department
             FROM payroll_attendance_rules r
             LEFT JOIN all_employees e ON e.id = r.employee_id
             LEFT JOIN users u ON u.id = r.updated_by
            ORDER BY e.name`
        )) || [];
      res.json(
        rows.map((r) => ({
          employee_id: Number(r.employee_id),
          name: r.name || "",
          employee_code: r.employee_code || "",
          designation: r.designation || "",
          department: r.department || "",
          fixed_salary: !!Number(r.fixed_salary),
          no_late_cut: !!Number(r.no_late_cut),
          reason: r.reason || null,
          updated_by_name: r.updated_by_name || null,
          updated_at: r.updated_at
        }))
      );
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Set or clear one person's rule — HR ("Payroll" layer). Both off removes it.
  app.put("/api/payroll/attendance-rules/:employeeId", authenticateToken, requireAdmin, requireModuleLayer("payroll", "read"), async (req: any, res) => {
    try {
      const employeeId = Number(req.params.employeeId);
      if (!Number.isInteger(employeeId) || employeeId <= 0) return res.status(400).json({ error: "Pick an employee." });
      const emp: any[] = (await queryDB("SELECT id FROM all_employees WHERE id = ? LIMIT 1", [employeeId])) || [];
      if (!emp.length) return res.status(404).json({ error: "Employee not found." });
      const fixed = !!req.body?.fixed_salary;
      const noLate = !fixed && !!req.body?.no_late_cut;
      const reason = String(req.body?.reason ?? "").trim().slice(0, 500);
      if (!fixed && !noLate) {
        await queryDB("DELETE FROM payroll_attendance_rules WHERE employee_id = ?", [employeeId]);
        return res.json({ success: true, removed: true });
      }
      if (reason.length < 3) return res.status(400).json({ error: "Write why (kept with the setting)." });
      const existing: any[] = (await queryDB("SELECT id FROM payroll_attendance_rules WHERE employee_id = ? LIMIT 1", [employeeId])) || [];
      if (existing.length) {
        await queryDB("UPDATE payroll_attendance_rules SET fixed_salary = ?, no_late_cut = ?, reason = ?, updated_by = ? WHERE id = ?", [fixed ? 1 : 0, noLate ? 1 : 0, reason, req.user.id, existing[0].id]);
      } else {
        await queryDB("INSERT INTO payroll_attendance_rules (employee_id, fixed_salary, no_late_cut, reason, updated_by) VALUES (?, ?, ?, ?, ?)", [employeeId, fixed ? 1 : 0, noLate ? 1 : 0, reason, req.user.id]);
      }
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // The month as HR submitted it (or null) — for both sides of Run Payroll.
  app.get("/api/payroll/run-drafts/:month", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const month = String(req.params.month || "");
      if (!MONTH_RE.test(month)) return res.status(400).json({ error: "month must be YYYY-MM." });
      res.json(publicDraft(await draftOf(queryDB, month)));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Months waiting on Accounts (the Payroll dashboard's notice).
  app.get("/api/payroll/run-drafts", authenticateToken, requireAdmin, requireModule("payroll"), async (_req: any, res) => {
    try {
      const rows: any[] =
        (await queryDB(
          `SELECT d.month_year, d.status, d.employee_count, d.submitted_at, d.returned_at, d.return_note, s.name AS submitted_by_name, r.name AS returned_by_name
             FROM payroll_run_drafts d LEFT JOIN users s ON s.id = d.submitted_by LEFT JOIN users r ON r.id = d.returned_by
            WHERE d.status IN ('submitted','returned') ORDER BY d.month_year DESC`
        )) || [];
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // HR: Submit to Accounts (again, after a change or a return).
  app.post("/api/payroll/run-drafts", authenticateToken, requireAdmin, requireModuleLayer("payroll", "read"), async (req: any, res) => {
    try {
      const month = String(req.body?.month_year || "");
      if (!MONTH_RE.test(month)) return res.status(400).json({ error: "month_year must be YYYY-MM." });
      const list = Array.isArray(req.body?.employees) ? req.body.employees : [];
      const rows: any[] = [];
      const seen = new Set<number>();
      for (const r of list) {
        const id = Number(r?.employee_id);
        if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
        seen.add(id);
        const row: any = { employee_id: id };
        for (const f of DAY_FIELDS) row[f] = days(f, r?.[f]);
        const remarks = String(r?.remarks ?? "").trim().slice(0, 300);
        if (remarks) row.remarks = remarks;
        if (row.total_working_days < 1) return res.status(400).json({ error: "Every included employee needs at least 1 working day." });
        if (row.present_days + row.absent_days + row.leave_days + row.lwp_days > row.total_working_days)
          return res.status(400).json({ error: "Present + Absent + Leave + LWP can't be more than the working days." });
        rows.push(row);
      }
      if (rows.length === 0) return res.status(400).json({ error: "Include at least one employee." });
      if (rows.length > 20000) return res.status(400).json({ error: "Too many employees in one month." });
      const existing = await draftOf(queryDB, month);
      if (existing?.status === "done") return res.status(400).json({ error: `${monthName(month)} has already been calculated and submitted by Accounts.` });
      // Days-first order: the days go to the HR Director (then the MD) before
      // Accounts — or, once the MD changed some, straight on to Accounts.
      const daysOrder = (await monthFlow(queryDB, month)) === "days";
      let batch: any = ((await queryDB("SELECT * FROM payroll_batches WHERE month_year = ? LIMIT 1", [month]).catch(() => [])) || [])[0] || null;
      let nextDraft = "submitted";
      if (daysOrder) {
        const st = String(batch?.status || "draft");
        if (st !== "draft" && st !== "days_fix") {
          const where = st === "days_hrd" ? "with the HR Director" : st === "days_md" ? "with the MD" : "with Accounts";
          return res.status(400).json({ error: `${monthName(month)}'s days are ${where} — take them back first (Payroll → Approval).` });
        }
        nextDraft = st === "days_fix" ? "submitted" : "review";
      }
      const json = JSON.stringify(rows);
      if (existing) {
        await queryDB(
          "UPDATE payroll_run_drafts SET status = ?, rows_json = ?, employee_count = ?, submitted_by = ?, submitted_at = NOW(), returned_by = NULL, returned_at = NULL, return_note = NULL WHERE id = ?",
          [nextDraft, json, rows.length, req.user.id, existing.id]
        );
      } else {
        await queryDB("INSERT INTO payroll_run_drafts (month_year, status, rows_json, employee_count, submitted_by, submitted_at) VALUES (?, ?, ?, ?, ?, NOW())", [
          month,
          nextDraft,
          json,
          rows.length,
          req.user.id
        ]);
      }
      if (daysOrder) {
        if (!batch) {
          await queryDB("INSERT INTO payroll_batches (month_year, status, flow) VALUES (?, 'draft', 'days')", [month]);
          batch = ((await queryDB("SELECT * FROM payroll_batches WHERE month_year = ? LIMIT 1", [month])) || [])[0];
        }
        const toCalc = batch.status === "days_fix";
        await queryDB(
          toCalc
            ? "UPDATE payroll_batches SET status = 'calc', flow = 'days', audit_note = NULL WHERE id = ?"
            : "UPDATE payroll_batches SET status = 'days_hrd', flow = 'days', submitted_by = ?, submitted_at = CURRENT_TIMESTAMP, audit_note = NULL, hrd_by = NULL, hrd_at = NULL, hrd_note = NULL, hrd_mode = NULL, md_sent_at = NULL, md_back_at = NULL, md_signed = NULL WHERE id = ?",
          toCalc ? [batch.id] : [req.user.id, batch.id]
        );
        await queryDB("INSERT INTO payroll_batch_events (batch_id, action, user_id, note) VALUES (?, ?, ?, ?)", [
          batch.id,
          toCalc ? "md_days_fixed" : "days_sent",
          req.user.id,
          `${rows.length} employees`
        ]).catch(() => {});
        const to = toCalc ? await calculatorIds(queryDB) : await payrollLayerHolders(queryDB, "hrd_review");
        for (const id of to) {
          if (id === Number(req.user.id)) continue;
          await createAlert(queryDB, {
            userId: id,
            type: "payroll_approval",
            title: toCalc ? "Payroll ready to calculate" : "Attendance for HR Director Review",
            message: toCalc
              ? `${req.user.name || "HR"} fixed ${monthName(month)}'s days as the MD asked (${rows.length} employees). Open Payroll → Run Payroll to add OT, Bonus and Fine, calculate and send it to the MD.`
              : `${req.user.name || "HR"} sent ${monthName(month)}'s attendance (${rows.length} employees, days only) for review. Open Payroll → Approval.`
          }).catch(() => {});
        }
        return res.json({ success: true, status: toCalc ? "calc" : "days_hrd", draft: publicDraft(await draftOf(queryDB, month)) });
      }
      for (const id of await calculatorIds(queryDB)) {
        if (id === Number(req.user.id)) continue;
        await createAlert(queryDB, {
          userId: id,
          type: "payroll_approval",
          title: "Payroll ready to calculate",
          message: `${req.user.name || "HR"} submitted ${monthName(month)}'s attendance & leave for ${rows.length} employees. Open Payroll → Run Payroll to add OT, Bonus and Fine, calculate and submit.`
        }).catch(() => {});
      }
      res.json({ success: true, draft: publicDraft(await draftOf(queryDB, month)) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Accounts: Return to HR, with a note.
  app.post("/api/payroll/run-drafts/:month/return", authenticateToken, requireAdmin, requireModuleLayer("payroll", "payroll_calculate"), async (req: any, res) => {
    try {
      const month = String(req.params.month || "");
      if (!MONTH_RE.test(month)) return res.status(400).json({ error: "month must be YYYY-MM." });
      const note = String(req.body?.note || "").trim().slice(0, 1000);
      if (note.length < 3) return res.status(400).json({ error: "Write what HR should check (at least 3 characters)." });
      const d = await draftOf(queryDB, month);
      const daysOrder = (await monthFlow(queryDB, month)) === "days";
      const batch: any = daysOrder ? ((await queryDB("SELECT id, status FROM payroll_batches WHERE month_year = ? LIMIT 1", [month]).catch(() => [])) || [])[0] : null;
      // Days-first order: Accounts may send the days back while the month is
      // with it (before or after calculating; nothing paid) — HR fixes them
      // and they go through the HR Director and the MD again.
      const okDays = daysOrder && batch?.status === "calc" && d && (d.status === "submitted" || d.status === "done");
      if (!d || (!okDays && d.status !== "submitted")) return res.status(400).json({ error: "This month isn't waiting on Accounts." });
      const done: any = await queryDB(
        "UPDATE payroll_run_drafts SET status = 'returned', returned_by = ?, returned_at = NOW(), return_note = ? WHERE id = ? AND status = ?",
        [req.user.id, note, d.id, d.status]
      );
      if (!Number(done?.affectedRows)) return res.status(409).json({ error: "This month changed meanwhile — open it again." });
      if (okDays) {
        await queryDB("UPDATE payroll_batches SET status = 'draft', audit_note = ? WHERE id = ? AND status = 'calc'", [note, batch.id]);
        await queryDB("INSERT INTO payroll_batch_events (batch_id, action, user_id, note) VALUES (?, 'days_returned', ?, ?)", [batch.id, req.user.id, note]).catch(() => {});
      }
      if (d.submitted_by && Number(d.submitted_by) !== Number(req.user.id)) {
        await createAlert(queryDB, {
          userId: Number(d.submitted_by),
          type: "payroll_approval",
          title: "Payroll returned to HR",
          message: `${req.user.name || "Accounts"} returned ${monthName(month)}'s attendance & leave: ${note}`
        }).catch(() => {});
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}
