/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> Timesheet Corrections: the In / Out changes people ask for
// from their Timesheet (attendance_corrections), apart from Remote Attendance.
// One row a request: who, which day and project, the time on record now and
// the time asked for, the reason and file, and — while pending — whose turn it
// is. Approving / rejecting goes through the same endpoints as before
// (/api/my-approvals/:id/act on the approval chain, or the single-step
// /api/attendance/corrections/:id/decision when there is no chain); `approve`
// on a row says which one this account may use, null when it isn't their turn.
// Access: the "timesheet_corrections" Admin Panel module; the off-site list
// (kind=offsite) the "attendance" module (Superadmin always).

import type { Express } from "express";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;

interface Deps {
  authenticateToken: any;
  requireAdmin: any;
  queryDB: QueryDB;
  getAdminModules: (userId: number) => Promise<string[]>;
  getCurrentStepApprovers: (request: any) => Promise<{ user_id: number; user_name: string | null }[]>;
}

const ymd = (v: any) => (v instanceof Date ? v.toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }) : String(v ?? "").slice(0, 10));
// "HH:MM" on the Dhaka wall clock, or null (the database keeps local times as text).
const hm = (v: any) => {
  if (!v) return null;
  if (v instanceof Date) return v.toLocaleTimeString("en-GB", { timeZone: "Asia/Dhaka", hour: "2-digit", minute: "2-digit", hour12: false });
  const m = String(v).match(/(\d{2}):(\d{2})/);
  return m ? `${m[1]}:${m[2]}` : null;
};

export function registerTimesheetCorrectionRoutes(app: Express, deps: Deps) {
  const { authenticateToken, requireAdmin, queryDB, getAdminModules, getCurrentStepApprovers } = deps;

  // kind=edit (default): changes asked for from the Timesheet — the
  // "timesheet_corrections" module. kind=offsite: a Check In / Out given outside
  // the person's Project (offsite_in / offsite_out), waiting the same way —
  // shown under Remote Attendance, so the "attendance" module.
  app.get("/api/timesheet-corrections", authenticateToken, requireAdmin, async (req: any, res: any) => {
    try {
      const offsite = req.query.kind === "offsite";
      if (req.user.role !== "superadmin") {
        const mods = await getAdminModules(Number(req.user.id));
        if (!mods.includes(offsite ? "attendance" : "timesheet_corrections"))
          return res.status(403).json({ error: "You don't have access to this section. Ask your Superadmin to grant it." });
      }
      const status = ["pending", "approved", "rejected"].includes(String(req.query.status)) ? String(req.query.status) : "pending";
      const limit = status === "pending" ? 2000 : 500;
      const rows: any[] =
        (await queryDB(
          `SELECT c.id, c.user_id, c.project_id, c.attendance_date, c.requested_check_in_at, c.requested_check_out_at, c.remarks,
                  c.file_name, (c.file_data IS NOT NULL) AS has_file, c.offsite_in, c.offsite_out, c.in_place, c.out_place, c.status, c.admin_remarks, c.reviewed_at, c.created_at,
                  COALESCE(e.name, u.name) AS name, e.employee_id AS code, e.designation, e.department,
                  p.project_name, r.name AS reviewed_by_name,
                  -- The time on record when it was asked for (kept on the request; once
                  -- approved the Timesheet already shows the new one), else today's record.
                  CASE WHEN c.prev_recorded = 1 THEN c.prev_check_in_at ELSE a.check_in_at END AS cur_in,
                  CASE WHEN c.prev_recorded = 1 THEN c.prev_check_out_at ELSE a.check_out_at END AS cur_out
             FROM attendance_corrections c
             JOIN users u ON u.id = c.user_id
             LEFT JOIN all_employees e ON e.user_id = c.user_id
             LEFT JOIN projects p ON p.id = c.project_id
             LEFT JOIN users r ON r.id = c.reviewed_by
             LEFT JOIN attendance a ON a.user_id = c.user_id AND a.project_id = c.project_id AND a.attendance_date = c.attendance_date
            WHERE c.status = ? AND ${offsite ? "(c.offsite_in = 1 OR c.offsite_out = 1)" : "c.offsite_in = 0 AND c.offsite_out = 0"}
            ORDER BY ${status === "pending" ? "c.created_at ASC" : "COALESCE(c.reviewed_at, c.updated_at) DESC"}
            LIMIT ${limit}`,
          [status]
        )) || [];
      const ids = rows.map((r) => Number(r.id));
      const chains: any[] = ids.length
        ? (await queryDB(`SELECT * FROM approval_requests WHERE source_type = 'attendance_correction' AND source_id IN (${ids.map(() => "?").join(",")})`, ids)) || []
        : [];
      const chainOf = new Map<number, any>(chains.map((c) => [Number(c.source_id), c]));
      const isSuper = req.user.role === "superadmin";
      const me = Number(req.user.id);
      const mods = isSuper ? [] : await getAdminModules(me);
      const canDecideDirect = isSuper || mods.includes("attendance") || mods.includes("timesheet_corrections");

      const out = [];
      for (const r of rows) {
        const ar = chainOf.get(Number(r.id));
        let waiting: string[] = [];
        let approve: any = null;
        let history: any[] = [];
        if (ar) {
          try {
            history = JSON.parse(ar.actions_json || "[]").map((a: any) => ({ approver: a.approver_name || "", action: a.action || "", at: a.acted_at || null, note: a.note || a.remarks || "" }));
          } catch {
            history = [];
          }
          if (r.status === "pending" && ar.status === "pending") {
            const approvers = await getCurrentStepApprovers(ar).catch(() => []);
            waiting = approvers.map((a) => a.user_name || "").filter(Boolean);
            if (isSuper || approvers.some((a) => Number(a.user_id) === me)) approve = { via: "chain", request_id: Number(ar.id) };
          }
        } else if (r.status === "pending" && canDecideDirect && (isSuper || Number(r.user_id) !== me)) {
          approve = { via: "correction", id: Number(r.id) };
        }
        out.push({
          id: Number(r.id),
          user_id: Number(r.user_id),
          name: r.name || "",
          code: r.code || "",
          designation: r.designation || "",
          department: r.department || "",
          project: r.project_name || "",
          date: ymd(r.attendance_date),
          current_in: hm(r.cur_in),
          current_out: hm(r.cur_out),
          requested_in: hm(r.requested_check_in_at),
          requested_out: hm(r.requested_check_out_at),
          reason: r.remarks || "",
          has_file: !!Number(r.has_file),
          in_place: Number(r.offsite_in) ? r.in_place || "" : null,
          out_place: Number(r.offsite_out) ? r.out_place || "" : null,
          file_name: r.file_name || null,
          status: r.status,
          step: ar ? `${Number(ar.current_step) || 1} of ${Number(ar.total_steps) || 1}` : null,
          waiting_on: waiting,
          history,
          applied: ymd(r.created_at),
          decided_by: r.reviewed_by_name || null,
          decided_at: r.reviewed_at ? ymd(r.reviewed_at) : null,
          admin_remarks: r.admin_remarks || null,
          approve,
          own: Number(r.user_id) === me
        });
      }
      res.json({ rows: out });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });
}
