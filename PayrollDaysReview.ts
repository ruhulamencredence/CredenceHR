/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Payroll -> Approval, days-first order (8 Dec 2026, payroll_batches.flow =
// 'days'): before Accounts calculates, HR's days (no amounts) go to the HR
// Director and then, on paper, to the MD.
//
//   days_hrd  HR sent the days (Run Payroll -> "Send to HR Director"). The
//             HR Director reviews them in the app (layer "hrd_review") or
//             signs the printed sheet and HR attaches it.
//   days_md   HR prints the Attendance Sheet for the MD and attaches his copy
//             when it comes back: no changes -> "calc" (Accounts); changes ->
//             "days_fix": HR fixes the days in Run Payroll and sends them on.
//   return    the HR Director (days_hrd) or HR itself (recall) -> "draft".
//
// After that Accounts calculates and sends the salaries to the MD with
// amounts (PayrollApprovalRoutes.ts: to-md-final / md-final).

import type { Express } from "express";
import { applyAttendanceRule, loadAttendanceRules, payrollLayerHolders } from "./PayrollRunDrafts";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;

interface Deps {
  authenticateToken: any;
  requireAdmin: any;
  requireModule: (moduleKey: "payroll") => any;
  hasModuleLayer: (user: any, moduleKey: "payroll", layer: any) => Promise<boolean>;
  queryDB: QueryDB;
  createAlert: (queryDB: QueryDB, params: { userId: number; type: any; title: string; message: string; relatedType?: string; relatedId?: number }) => Promise<void>;
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SECURITY_RE = /\bsecurity\b|\bguard\b|^\s*s\s*\/\s*g\s*$/i;
const monthName = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleString("en-US", { month: "long", year: "numeric" });
};

export function registerPayrollDaysReviewRoutes(app: Express, deps: Deps) {
  const { authenticateToken, requireAdmin, requireModule, hasModuleLayer, queryDB, createAlert } = deps;
  // Each route checks its own Payroll layer (hasModuleLayer also needs the
  // Payroll module): the HR Director / MD may hold no "Payroll" layer at all.
  void requireModule;
  const gate = [authenticateToken, requireAdmin];
  const bad = (res: any, msg: string, code = 400) => res.status(code).json({ error: msg });
  const layer = (req: any, l: string) => hasModuleLayer(req.user, "payroll", l).catch(() => false);
  const batchOf = async (month: string) => ((await queryDB("SELECT * FROM payroll_batches WHERE month_year = ? LIMIT 1", [month])) || [])[0] || null;
  const event = (batchId: number, action: string, userId: number, note: string | null) =>
    queryDB("INSERT INTO payroll_batch_events (batch_id, action, user_id, note) VALUES (?, ?, ?, ?)", [batchId, action, userId, note]).catch(() => {});
  const notify = async (ids: number[], title: string, message: string, except: number) => {
    for (const id of Array.from(new Set(ids))) {
      if (!id || id === except) continue;
      await createAlert(queryDB, { userId: id, type: "payroll_approval", title, message, relatedType: "payroll_batch" }).catch(() => {});
    }
  };

  // The days HR sent, with who each person is — for the HR Director / MD
  // review in Approval (days only, never an amount).
  app.get("/api/payroll/days-review/:month/sheet", ...gate, async (req: any, res: any) => {
    try {
      const month = String(req.params.month || "");
      if (!MONTH_RE.test(month)) return bad(res, "Choose a month.");
      const may = await Promise.all(["read", "hrd_review", "payroll_calculate", "payroll_view", "md_approve"].map((l) => layer(req, l)));
      if (!may.some(Boolean)) return bad(res, "You don't have permission to see this. Ask your Superadmin to grant it.", 403);
      const d: any = ((await queryDB("SELECT status, rows_json FROM payroll_run_drafts WHERE month_year = ? LIMIT 1", [month])) || [])[0];
      if (!d) return res.json({ rows: [] });
      let list: any[] = [];
      try {
        list = JSON.parse(d.rows_json || "[]");
      } catch {
        list = [];
      }
      const ids = list.map((r) => Number(r.employee_id)).filter(Boolean);
      const emps: any[] = ids.length
        ? (await queryDB(
            `SELECT e.id, e.name, e.employee_id AS code, e.designation, e.department, b.branch_name, b.branch_type
               FROM all_employees e LEFT JOIN branches b ON b.id = e.branch_id
              WHERE e.id IN (${ids.map(() => "?").join(",")})`,
            ids
          )) || []
        : [];
      const byId = new Map<number, any>(emps.map((e) => [Number(e.id), e]));
      const rules = await loadAttendanceRules(queryDB);
      const rows = list
        .map((r) => {
          const e = byId.get(Number(r.employee_id));
          const rule = rules.get(Number(r.employee_id));
          const x: any = applyAttendanceRule(r, rule);
          const sheet = SECURITY_RE.test(String(e?.designation || "")) || /\bsecurity\b/i.test(String(e?.department || "")) ? "security" : e?.branch_type === "project_site" ? "project" : "head_office";
          return {
            employee_id: Number(r.employee_id),
            employee_name: e?.name || `#${r.employee_id}`,
            employee_code: e?.code || null,
            designation: e?.designation || null,
            department: e?.department || null,
            site: e?.branch_name || null,
            sheet,
            ...Object.fromEntries(
              ["total_working_days", "present_days", "absent_days", "leave_days", "lwp_days", "late_count", "late_deduction_days", "extreme_late_count", "extreme_late_deduction_days", "weekly_holidays", "govt_holidays", "cl_days", "sl_days", "other_leave_days"].map((k) => [k, Number(x[k]) || 0])
            ),
            remarks: r.remarks || "",
            fixed_salary: !!rule?.fixed_salary,
            no_late_cut: !!rule?.no_late_cut
          };
        })
        .sort((a, b) => String(a.department || "").localeCompare(String(b.department || "")) || a.employee_name.localeCompare(b.employee_name));
      res.json({ status: d.status, rows });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // HR Director: the days reviewed in the app, or (paper) HR records the
  // signed copy. On to the MD.
  app.post("/api/payroll/days-review/:month/hrd-done", ...gate, async (req: any, res: any) => {
    try {
      const month = String(req.params.month || "");
      const b = await batchOf(month);
      if (!b || b.flow !== "days" || b.status !== "days_hrd") return bad(res, "These days aren't with the HR Director.");
      const paper = req.body?.mode === "paper";
      const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 1000) || null : null;
      if (paper) {
        if (!(await layer(req, "read"))) return bad(res, "Only HR records the HR Director's paper copy.", 403);
        const f: any[] = await queryDB("SELECT id FROM payroll_review_files WHERE batch_id = ? AND stage = 'hrd'", [b.id]);
        if (!f.length) return bad(res, "Attach the HR Director's signed copy first.");
      } else {
        if (!(await layer(req, "hrd_review"))) return bad(res, "You don't have the HR Director review permission.", 403);
        if (req.user.role !== "superadmin" && Number(b.submitted_by) === Number(req.user.id)) return bad(res, "You sent these days — another HR Director has to review them.", 403);
      }
      const got: any = await queryDB(
        "UPDATE payroll_batches SET status = 'days_md', hrd_by = ?, hrd_at = CURRENT_TIMESTAMP, hrd_note = ?, hrd_mode = ?, md_sent_at = CURRENT_TIMESTAMP, md_sent_by = ? WHERE id = ? AND status = 'days_hrd'",
        [req.user.id, note, paper ? "paper" : "app", req.user.id, b.id]
      );
      if (!Number(got?.affectedRows)) return bad(res, "This month was just changed by someone else — reload it.", 409);
      await event(b.id, paper ? "days_hrd_paper" : "days_hrd_reviewed", req.user.id, note);
      await notify([Number(b.submitted_by)], "Attendance Reviewed by HR Director", `${monthName(month)}'s days were reviewed${note ? `: ${note}` : ""}. Print the Attendance Sheet for the MD from Payroll → Approval.`, req.user.id);
      res.json({ success: true, status: "days_md" });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The MD's copy of the days came back (HR, with its scan attached).
  app.post("/api/payroll/days-review/:month/md-back", ...gate, async (req: any, res: any) => {
    try {
      if (!(await layer(req, "read"))) return bad(res, "Only HR records the MD's copy.", 403);
      const month = String(req.params.month || "");
      const b = await batchOf(month);
      if (!b || b.flow !== "days" || b.status !== "days_md") return bad(res, "These days aren't with the MD.");
      const f: any[] = await queryDB("SELECT id FROM payroll_review_files WHERE batch_id = ? AND stage = 'md'", [b.id]);
      if (!f.length) return bad(res, "Attach the scan / photo of the MD's copy first.");
      const changes = !!req.body?.changes;
      const received = DATE_RE.test(String(req.body?.received_date || "")) ? String(req.body.received_date) : null;
      const signed = req.body?.signed === false ? 0 : 1;
      const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 1000) || null : null;
      if (changes && !note) return bad(res, "Write what the MD changed.");
      const next = changes ? "days_fix" : "calc";
      const got: any = await queryDB(
        "UPDATE payroll_batches SET status = ?, md_back_at = CURRENT_TIMESTAMP, md_back_by = ?, md_received_date = ?, md_signed = ?, audit_note = ? WHERE id = ? AND status = 'days_md'",
        [next, req.user.id, received, signed, changes ? note : null, b.id]
      );
      if (!Number(got?.affectedRows)) return bad(res, "This month was just changed by someone else — reload it.", 409);
      // No changes: the days are Accounts' to calculate. Changes: HR edits them in Run Payroll.
      await queryDB(
        changes
          ? "UPDATE payroll_run_drafts SET status = 'returned', returned_by = ?, returned_at = NOW(), return_note = ? WHERE month_year = ? AND status = 'review'"
          : "UPDATE payroll_run_drafts SET status = 'submitted' WHERE month_year = ? AND status = 'review'",
        changes ? [req.user.id, `MD's changes: ${note}`, month] : [month]
      );
      await event(b.id, changes ? "days_md_changes" : "days_md_ok", req.user.id, note);
      if (!changes) {
        await notify(
          await payrollLayerHolders(queryDB, "payroll_calculate"),
          "Payroll ready to calculate",
          `The MD has seen ${monthName(month)}'s days. Open Payroll → Run Payroll to add OT, Bonus and Fine, calculate and send it to the MD for approval.`,
          req.user.id
        );
      }
      res.json({ success: true, status: next });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Back to HR: the HR Director (with a note), or HR taking the days back.
  app.post("/api/payroll/days-review/:month/return", ...gate, async (req: any, res: any) => {
    try {
      const month = String(req.params.month || "");
      const b = await batchOf(month);
      if (!b || b.flow !== "days" || !["days_hrd", "days_md", "days_fix"].includes(b.status)) return bad(res, "These days can't be taken back now.");
      const [hrd, edit] = await Promise.all([layer(req, "hrd_review"), layer(req, "read")]);
      if (!(edit || (hrd && b.status === "days_hrd"))) return bad(res, "You can't send these days back now.", 403);
      const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 1000) : "";
      if (note.length < 3) return bad(res, "Write why it goes back to HR.");
      const got: any = await queryDB("UPDATE payroll_batches SET status = 'draft', audit_note = ? WHERE id = ? AND status = ?", [note, b.id, b.status]);
      if (!Number(got?.affectedRows)) return bad(res, "This month was just changed by someone else — reload it.", 409);
      await queryDB(
        "UPDATE payroll_run_drafts SET status = 'returned', returned_by = ?, returned_at = NOW(), return_note = ? WHERE month_year = ? AND status IN ('review','returned')",
        [req.user.id, note, month]
      );
      await event(b.id, "days_returned", req.user.id, note);
      await notify([Number(b.submitted_by)], "Attendance Returned to HR", `${req.user.name || "Someone"} returned ${monthName(month)}'s days: ${note}`, req.user.id);
      res.json({ success: true, status: "draft" });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}
