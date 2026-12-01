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
  "extreme_late_deduction_days"
] as const;

const monthName = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleString("en-US", { month: "long", year: "numeric" });
};
const whole = (v: any) => Math.max(0, Math.round(Number(v) || 0));

export async function ensurePayrollRunDraftsSchema(queryDB: QueryDB) {
  await queryDB(`
    CREATE TABLE IF NOT EXISTS payroll_run_drafts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL DEFAULT 1,
      month_year VARCHAR(7) NOT NULL,
      status ENUM('submitted','returned','done') NOT NULL DEFAULT 'submitted',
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
  if (await hasModuleLayer(user, "payroll", "read").catch(() => false)) return { employees };
  const d = await draftOf(queryDB, monthYear);
  if (!d || d.status !== "submitted") return { error: `HR hasn't submitted ${monthName(monthYear)}'s attendance yet.` };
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
      present_days: whole(hr.present_days),
      absent_days: whole(hr.absent_days),
      leave_days: whole(hr.leave_days),
      lwp_days: whole(hr.lwp_days),
      // Delay + Extreme Delay together, as the calculation takes them.
      late_count: whole(hr.late_count) + whole(hr.extreme_late_count),
      late_deduction_days: whole(hr.late_deduction_days) + whole(hr.extreme_late_deduction_days)
    });
  }
  return { employees: out };
}

// The month's payrolls were made: the submitted month is done.
export async function markRunDraftDone(queryDB: QueryDB, monthYear: string, userId: number) {
  await queryDB("UPDATE payroll_run_drafts SET status = 'done', done_by = ?, done_at = NOW() WHERE month_year = ? AND status = 'submitted'", [userId, monthYear]).catch(() => {});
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
        for (const f of DAY_FIELDS) row[f] = whole(r?.[f]);
        if (row.total_working_days < 1) return res.status(400).json({ error: "Every included employee needs at least 1 working day." });
        if (row.present_days + row.absent_days + row.leave_days + row.lwp_days > row.total_working_days)
          return res.status(400).json({ error: "Present + Absent + Leave + LWP can't be more than the working days." });
        rows.push(row);
      }
      if (rows.length === 0) return res.status(400).json({ error: "Include at least one employee." });
      if (rows.length > 20000) return res.status(400).json({ error: "Too many employees in one month." });
      const existing = await draftOf(queryDB, month);
      if (existing?.status === "done") return res.status(400).json({ error: `${monthName(month)} has already been calculated and submitted by Accounts.` });
      const json = JSON.stringify(rows);
      if (existing) {
        await queryDB(
          "UPDATE payroll_run_drafts SET status = 'submitted', rows_json = ?, employee_count = ?, submitted_by = ?, submitted_at = NOW(), returned_by = NULL, returned_at = NULL, return_note = NULL WHERE id = ?",
          [json, rows.length, req.user.id, existing.id]
        );
      } else {
        await queryDB("INSERT INTO payroll_run_drafts (month_year, status, rows_json, employee_count, submitted_by, submitted_at) VALUES (?, 'submitted', ?, ?, ?, NOW())", [
          month,
          json,
          rows.length,
          req.user.id
        ]);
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
      if (!d || d.status !== "submitted") return res.status(400).json({ error: "This month isn't waiting on Accounts." });
      const done: any = await queryDB(
        "UPDATE payroll_run_drafts SET status = 'returned', returned_by = ?, returned_at = NOW(), return_note = ? WHERE id = ? AND status = 'submitted'",
        [req.user.id, note, d.id]
      );
      if (!Number(done?.affectedRows)) return res.status(409).json({ error: "This month changed meanwhile — open it again." });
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
