/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Leave Management — Leave Balances (self-service "mine" + Leave Manager's
// full/bulk view+edit), and Leave Applications (approvers/relievers lookup,
// mine, submit, reliever decision, Admin/Leave-Manager list, and decision).
// Split out of server.ts on purpose — server.ts is already ~8,300 lines in
// one file, so this moves out as-is (no logic changes) the same way Personal
// Data, Users, Holidays, Bill Claims, Attendance, and Approvals
// already were. Registered from inside startServer() via
// registerLeaveRoutes(), reusing that same request's
// `app`/`authenticateToken`/`queryDB`/etc. rather than creating a second
// Express app or a second DB connection.
//
// Dependencies below are all defined elsewhere in server.ts and shared with
// other modules (e.g. getCurrentStepApprovers also backs the Approval
// Workflow/Bill Claims, createAlert is the general notification
// helper from Alerts.ts), so they're threaded through as deps rather than
// duplicated or re-imported directly.

import type { Express } from "express";
import { companyStore, activeGroupId, DEFAULT_COMPANY_ID, DEFAULT_GROUP_ID } from "./companyContext";
import { runsBackgroundJobs } from "./jobRunner";
import { leaveDayCount } from "./leaveDayCount";
import { leaveDaysFrom } from "./leaveYearSplit";
import type { LeaveYearLedger } from "./leaveYearLedger";
import { JOINER_KEYS, isProbation, joinerRulesOn, joinerValue, loadJoinerRules, monthsLeftFrom, prorata, type JoinerKey } from "./LeaveJoiner";
import { recordEmployeeEditHistory } from "./EmployeeTransferRoutes";
import { registerLeaveReportRoutes } from "./LeaveReportRoutes";
import { registerPendingLeaveRoutes } from "./PendingLeaveRoutes";

type LeaveLayer = "edit_balance" | "bulk_set_balance" | "add_category" | "edit_policy" | "year_settings" | "workflow_manage" | "leave_rules" | "joiner_rules" | "fix_leave_year" | "report_balance" | "report_analysis" | "report_summary" | "report_approver" | "behalf_apply" | "behalf_approve";

import { attachPersonInfo } from "./personInfo";
import { DEFAULT_MEDICAL_FILE_POLICY, MAX_LEAVE_FILES, medicalFileNeeded, parseLeaveFiles, saveLeaveFiles, type LeaveFile, type MedicalFileMode } from "./leaveFiles";
// Carry-forward at the year rollover: category (balance key) -> most days that
// carry over, and each account's balance from just before the rollover.
interface LeaveCarry {
  max: Record<string, number>;
  prev: Map<number, Record<string, number>>;
}

interface LeaveRouteDeps {
  authenticateToken: any;
  queryDB: (sql: string, params?: any[]) => Promise<any>;
  // Same requireAdmin / requireModule(moduleKey) gates every other Admin Panel
  // module in server.ts uses — threaded through here for the 'leave_applications'
  // module's own read-only report (GET /api/leave-applications/report*), kept
  // separate from requireLeaveManager below (that's the can_manage_leave
  // toggle, a different feature).
  requireAdmin: (req: any, res: any, next: any) => Promise<any>;
  requireModule: (moduleKey: any) => any;
  // Department-wise scope for the 'leave_applications' module — see
  // leave_application_department_access table comment in server.ts's initDB().
  getLeaveApplicationDeptScope: (userId: number) => Promise<string[] | null>;
  requireLeaveManager: (req: any, res: any, next: any) => Promise<any>;
  // Finer-grained gate layered on top of requireLeaveManager above — one of
  // "edit_balance"/"bulk_set_balance"/"add_category"/"edit_policy"/
  // "year_settings"/"workflow_manage" (see LEAVE_MANAGE_LAYER_KEYS in
  // server.ts). Applied to each of Leave Manage's write routes below, one
  // layer per route.
  requireLeaveManagerLayer: (layer: LeaveLayer | readonly LeaveLayer[]) => any;
  hasLeaveManageAccess: (userId: number, role: string) => Promise<boolean>;
  getApprovalChain: () => Promise<any[]>;
  getCurrentStepApprovers: (request: any) => Promise<{ user_id: number; user_name: string | null }[]>;
  createAlert: (...args: any[]) => Promise<any>;
  approveLeaveApplicationReliever: (leaveId: number, relieverUserId: number, remarks: string | null) => Promise<any>;
  rejectLeaveApplicationReliever: (leaveId: number, relieverUserId: number, remarks: string | null) => Promise<any>;
  // Custom Leave Categories in Leave Type — shared with server.ts's own
  // finalizeLeaveApplicationApproval/rejectLeaveApplicationRecord/
  // approveLeaveApplicationReliever so every caller resolves a Leave Type
  // (fixed OR custom category key) the exact same way. See their doc
  // comments in server.ts for the full design.
  isValidLeaveType: (leaveType: string) => Promise<boolean>;
  getLeaveTypeLabel: (leaveType: string) => Promise<string>;
  getLeaveTypeBalance: (userId: number, leaveType: string) => Promise<number>;
  adjustLeaveTypeBalance: (userId: number, leaveType: string, delta: number) => Promise<void>;
  // Which Leave Year an application's days come off, and go back to.
  leaveYearLedger: LeaveYearLedger;
  // Per-Leave-Category Policy (Leave Manage -> "Leave Policies") — used by
  // POST /api/leave-applications below to decide whether a Reliever is
  // required for this submission, and if not, to hand the application
  // straight to the Dynamic Approval Engine itself (the same two calls
  // approveLeaveApplicationReliever makes once a real Reliever approves).
  createTemplateApprovalRequest: (
    requestType: "bill_claim" | "leave" | "timesheet",
    sourceType: "bill_claim" | "attendance_correction" | "leave_application",
    sourceId: number,
    requestedBy: number
  ) => Promise<{ autoApproved: boolean; template: any | null }>;
  finalizeLeaveApplicationApproval: (leaveId: number, approvedBy: number | null, remarks: string | null) => Promise<void>;
  notifyLeaveFirstApprovers: (leaveId: number) => Promise<void>;
}

export function registerLeaveRoutes(app: Express, deps: LeaveRouteDeps) {
  const {
    authenticateToken,
    queryDB,
    requireAdmin,
    requireModule,
    getLeaveApplicationDeptScope,
    requireLeaveManager,
    requireLeaveManagerLayer,
    hasLeaveManageAccess,
    getApprovalChain,
    getCurrentStepApprovers,
    createAlert,
    approveLeaveApplicationReliever,
    rejectLeaveApplicationReliever,
    isValidLeaveType,
    getLeaveTypeLabel,
    getLeaveTypeBalance,
    adjustLeaveTypeBalance,
    leaveYearLedger,
    createTemplateApprovalRequest,
    finalizeLeaveApplicationApproval,
    notifyLeaveFirstApprovers
  } = deps;

  // Every custom Leave Category defined so far, as a category_key -> label
  // map — used by the list endpoints below to attach leave_type_label to
  // each row in one query instead of an async getLeaveTypeLabel() call per
  // row. Fixed types use the same static labels getLeaveTypeLabel does.
  async function buildLeaveTypeLabelResolver(): Promise<(leaveType: string) => string> {
    const categories: any = await queryDB("SELECT id, category_key, label FROM leave_categories");
    const labelByKey = new Map<string, string>();
    for (const c of categories) labelByKey.set(c.category_key, c.label);
    return (leaveType: string) => {
      if (leaveType === "casual") return "Casual";
      if (leaveType === "sick") return "Sick";
      if (leaveType === "without_pay") return "Leave Without Pay";
      return labelByKey.get(leaveType) || leaveType;
    };
  }

  // Sum of day_count already deducted from an account's balance for leave
  // taken THIS calendar year (status != 'rejected' — a rejected application's
  // day_count was already given back at decision time, so it never actually
  // reduced the balance). Scoped by the leave's start_date, since that's what
  // "this year's usage" means for annual leave accounting, not when it was
  // applied for.
  //
  // Used by both "Set Balance in Bulk" and the single-account PUT below, so
  // setting a new balance never blindly overwrites what an account has
  // already spent this year — the new balance becomes (new total - already
  // used), floored at 0. This also doubles as the year-end reset: once the
  // calendar year turns over, no leave has been taken against it yet, so
  // "already used" is naturally 0 and re-running Set Balance in Bulk gives
  // everyone a clean fresh balance with no separate year-end job needed.
  // custom: category_key -> days used this year, for any custom Leave
  // Category that's actually been applied for (Set Balance in Bulk/the
  // single-account PUT below can now dock this off a custom category's new
  // total the same way it already did for the 3 fixed ones — see both
  // callers below).
  // The Leave Year (Leave Manage -> Year Settings, e.g. 26 Dec – 25 Dec)
  // that `today` falls in. label = the year it ends in, so a 01-01 year keeps
  // its calendar year and a year starting 26 Dec 2026 is 2027.
  const dhakaToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
  async function leaveYearStartMd(): Promise<string> {
    const rows: any[] = (await queryDB("SELECT start_month_day FROM leave_year_settings WHERE id = ?", [activeGroupId()]).catch(() => [])) || [];
    return normalizeMonthDay(rows[0]?.start_month_day) || "01-01";
  }
  function leaveYearWindow(md: string, today: string): { start: string; end: string; label: number } {
    const y = Number(today.slice(0, 4));
    const startOf = (yy: number) => {
      // 29 Feb in a year without it starts on 1 Mar.
      const d = new Date(`${yy}-${md}T00:00:00Z`);
      return isNaN(d.getTime()) ? `${yy}-03-01` : d.toISOString().slice(0, 10);
    };
    let start = startOf(y);
    if (today < start) start = startOf(y - 1);
    const next = new Date(`${startOf(Number(start.slice(0, 4)) + 1)}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() - 1);
    const end = next.toISOString().slice(0, 10);
    return { start, end, label: Number(end.slice(0, 4)) };
  }
  async function currentLeaveYear() {
    return leaveYearWindow(await leaveYearStartMd(), dhakaToday());
  }

  // What already came off the balance in the current Leave Year: leave from
  // its first day on, waiting or approved — this year's, and any booked for
  // a later year (taken off the balance when it was sent). Before 6 Dec 2026
  // this read the calendar year and left out leave booked for next year, so
  // a Set Balance in December gave those days back.
  // A leave that crosses into this year from the last one (24–27 Dec with the
  // year starting 26 Dec) counts only its days from the first day on
  // (leaveYearSplit.ts); before 15 Dec 2026 it counted wholly in the year it
  // started in.
  async function getUsedThisYear(userId: number): Promise<{ casual: number; sick: number; without_pay: number; custom: Record<string, number> }> {
    const { start, end, label } = await currentLeaveYear();
    const rows: any = await queryDB(
      "SELECT id, user_id, leave_type, start_date, end_date, day_count FROM leave_applications WHERE user_id = ? AND status IN ('pending', 'approved') AND end_date >= ?",
      [userId, start]
    );
    const used = { casual: 0, sick: 0, without_pay: 0, custom: {} as Record<string, number> };
    for (const r of rows) {
      let dc = await leaveDaysFrom(queryDB, r, start);
      // Days of a coming year that haven't come off this balance (leaveYearLedger.ts).
      if (String(r.end_date).slice(0, 10) > end) dc -= await leaveYearLedger.notTakenYet(Number(r.id), label);
      if (r.leave_type === "casual") used.casual += dc;
      else if (r.leave_type === "sick") used.sick += dc;
      else if (r.leave_type === "without_pay") used.without_pay += dc;
      else used.custom[r.leave_type] = (used.custom[r.leave_type] || 0) + dc;
    }
    return used;
  }

  // Turns a Leave Category's display label into its stable slug/key — same
  // algorithm the frontend uses to preview the key before POSTing (see
  // LeaveManage.tsx's slugifyCategory), but this is the authoritative copy:
  // the server always derives the key itself from the label it stores/looks
  // up, never trusts one passed in from the client.
  function slugifyCategoryLabel(label: string): string {
    return (
      "custom_" +
      label
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
    );
  }

  // Resolves a Leave Category's key to its id, creating the category (with a
  // best-effort title-cased label derived from the key) if it doesn't exist
  // yet. Normally every key reaching here was already created via POST
  // /api/leave-categories when the admin added it in the bulk panel — this is
  // just a safety net so a stale/unknown key in a bulk-apply payload never
  // silently fails instead of being applied.
  async function findOrCreateCategoryByKey(key: string, createdBy: number): Promise<number> {
    const existing: any = await queryDB("SELECT id, category_key, label FROM leave_categories WHERE category_key = ?", [key]);
    if (existing.length > 0) return Number(existing[0].id);
    const fallbackLabel =
      key
        .replace(/^custom_/, "")
        .replace(/_/g, " ")
        .replace(/\b\w/g, (c: string) => c.toUpperCase())
        .trim() || key;
    const result: any = await queryDB(
      "INSERT INTO leave_categories (category_key, label, created_by) VALUES (?, ?, ?)",
      [key, fallbackLabel, createdBy]
    );
    return Number(result.insertId);
  }

  // Applies a set of fixed/custom category balances to many accounts at
  // once, docking whatever each account has already used this calendar year
  // off the new total (same "new total - already used, floored at 0" rule
  // getUsedThisYear's doc comment explains) — the exact inner loop PUT
  // /api/leave-balances/bulk below used to have inline, now shared with the
  // Leave Balance Workflow "Apply Now"/auto-rollover path
  // (applyAllActiveWorkflows below) so both ways of bulk-setting balances
  // can never drift out of sync.
  // Who has leave balances: every Admin / User, and a Superadmin who is also
  // an employee (has an Employee record) — the company's own Superadmin
  // takes leave like anyone else. A system-owner Superadmin with no
  // Employee record stays out, as before.
  const LEAVE_PEOPLE = (a: string) =>
    `(${a}.role IN ('admin', 'user') OR (${a}.role = 'superadmin' AND EXISTS (SELECT 1 FROM all_employees lpe WHERE lpe.user_id = ${a}.id)))`;

  async function applyBalancesToTargets(
    targetIds: number[],
    fixedValues: Partial<Record<"casual_leave" | "sick_leave" | "leave_without_pay", number>>,
    customValues: Record<string, number>,
    actingUserId: number,
    carry?: LeaveCarry,
    // A person's FIRST balance / the year rollover: apply the Joiner & Probation rules (LeaveJoiner.ts).
    joiner = false
  ): Promise<void> {
    const joinerRules = joiner ? await loadJoinerRules(queryDB) : null;
    const joinerOn = !!joinerRules && joinerRulesOn(joinerRules);
    const joinerEmp = new Map<number, any>();
    if (joinerOn) {
      for (const e of ((await queryDB("SELECT user_id, joining_date, job_base FROM all_employees WHERE user_id IS NOT NULL").catch(() => [])) as any[]) || []) joinerEmp.set(Number(e.user_id), e);
    }
    const leaveYear = await currentLeaveYear();
    const categoryIdByKey = new Map<string, number>();
    for (const key of Object.keys(customValues)) {
      categoryIdByKey.set(key, await findOrCreateCategoryByKey(key, actingUserId));
    }

    // Days carried into the new Leave Year: what the account had left before
    // this rollover (the snapshot), up to the category's carry-forward limit.
    const carried = (userId: number, key: string) => {
      if (!carry || carry.max[key] === undefined) return 0;
      return Math.max(0, Math.min(carry.prev.get(userId)?.[key] || 0, carry.max[key]));
    };

    for (const userId of targetIds) {
      const used = await getUsedThisYear(userId);
      // This person's Casual / Sick / Without Pay days, after the Joiner & Probation rules.
      const fv: Partial<Record<JoinerKey, number>> = { ...fixedValues };
      if (joinerOn && joinerRules) {
        for (const k of JOINER_KEYS) if (fv[k] !== undefined) fv[k] = joinerValue(fv[k] as number, joinerRules[k], joinerEmp.get(userId), leaveYear);
      }

      if (Object.keys(fv).length > 0) {
        const existingRows: any = await queryDB("SELECT * FROM leave_balances WHERE user_id = ?", [userId]);
        const existing = existingRows[0];
        const nextCasual =
          fv.casual_leave !== undefined ? Math.max(0, fv.casual_leave - used.casual) + carried(userId, "casual_leave") : Number(existing?.casual_leave || 0);
        const nextSick =
          fv.sick_leave !== undefined ? Math.max(0, fv.sick_leave - used.sick) + carried(userId, "sick_leave") : Number(existing?.sick_leave || 0);
        const nextLwp =
          fv.leave_without_pay !== undefined
            ? Math.max(0, fv.leave_without_pay - used.without_pay) + carried(userId, "leave_without_pay")
            : Number(existing?.leave_without_pay || 0);

        if (existing) {
          await queryDB(
            "UPDATE leave_balances SET casual_leave = ?, sick_leave = ?, leave_without_pay = ? WHERE user_id = ?",
            [nextCasual, nextSick, nextLwp, userId]
          );
        } else {
          await queryDB(
            "INSERT INTO leave_balances (user_id, casual_leave, sick_leave, leave_without_pay) VALUES (?, ?, ?, ?)",
            [userId, nextCasual, nextSick, nextLwp]
          );
        }
      }

      for (const key of Object.keys(customValues)) {
        const nextBalance = Math.max(0, customValues[key] - (used.custom[key] || 0)) + carried(userId, key);
        await queryDB(
          "INSERT INTO leave_category_balances (user_id, category_id, balance) VALUES (?, ?, ?) " +
            "ON DUPLICATE KEY UPDATE balance = VALUES(balance)",
          [userId, categoryIdByKey.get(key), nextBalance]
        );
      }
    }
  }

  // Leave Manage -> "Leave Balance Workflows" — resolves every active
  // workflow's per-category balances onto the accounts it targets (General
  // -> every account, a Designation workflow -> every account whose Employee
  // Directory row has that Designation) and applies them via
  // applyBalancesToTargets above. General is always applied first so a
  // Designation workflow's own values for the categories it defines
  // naturally win (applied second, same accounts). Used by both the manual
  // "Apply Now" button (POST /api/leave-balance-workflows/apply) and the
  // year-end auto-rollover (checkAndRunLeaveYearRollover below). Returns how
  // many (workflow, account) balance writes actually happened, so callers can
  // tell "nothing to apply" apart from a real 0-account workflow.
  async function applyAllActiveWorkflows(
    actingUserId: number | null,
    onlyWorkflowId?: number,
    onlyUserIds?: number[],
    carry?: LeaveCarry,
    // Only Casual / Sick / LWP — for accounts that already have a custom
    // category balance set by hand, which mustn't be overwritten.
    fixedOnly = false,
    joiner = false
  ): Promise<number> {
    const workflows: any = onlyWorkflowId
      ? await queryDB("SELECT * FROM leave_balance_workflows WHERE id = ? AND is_active = 1", [onlyWorkflowId])
      : await queryDB("SELECT * FROM leave_balance_workflows WHERE is_active = 1");
    if (workflows.length === 0) return 0;
    workflows.sort((a: any, b: any) => (a.scope_type === "general" ? 0 : 1) - (b.scope_type === "general" ? 0 : 1));

    const [users, employees, items] = await Promise.all([
      // People still here only (see the bulk balance set below).
      queryDB(
        `SELECT id FROM users u WHERE ${LEAVE_PEOPLE("u")} AND COALESCE(u.is_blocked, 0) = 0 AND NOT EXISTS (SELECT 1 FROM all_employees e WHERE e.user_id = u.id AND e.is_active = 0)`
      ),
      queryDB("SELECT * FROM all_employees WHERE user_id IS NOT NULL"),
      queryDB("SELECT * FROM leave_balance_workflow_items")
    ]);
    const designationByUserId = new Map<number, string>();
    for (const e of employees) {
      if (e.designation) designationByUserId.set(Number(e.user_id), String(e.designation).trim().toLowerCase());
    }
    const itemsByWorkflow = new Map<number, any[]>();
    for (const it of items) {
      const wid = Number(it.workflow_id);
      if (!itemsByWorkflow.has(wid)) itemsByWorkflow.set(wid, []);
      itemsByWorkflow.get(wid)!.push(it);
    }
    const only = onlyUserIds ? new Set(onlyUserIds.map(Number)) : null;
    const allUserIds = users.map((u: any) => Number(u.id)).filter((id: number) => !only || only.has(id));

    let appliedCount = 0;
    for (const wf of workflows) {
      const targetIds =
        wf.scope_type === "general"
          ? allUserIds
          : allUserIds.filter((id: number) => designationByUserId.get(id) === String(wf.designation || "").trim().toLowerCase());
      if (targetIds.length === 0) continue;

      const wfItems = itemsByWorkflow.get(Number(wf.id)) || [];
      const fixedValues: Partial<Record<"casual_leave" | "sick_leave" | "leave_without_pay", number>> = {};
      const customValues: Record<string, number> = {};
      for (const it of wfItems) {
        const val = Number(it.balance_days) || 0;
        if (it.category_key === "casual_leave" || it.category_key === "sick_leave" || it.category_key === "leave_without_pay") {
          fixedValues[it.category_key as "casual_leave" | "sick_leave" | "leave_without_pay"] = val;
        } else {
          customValues[it.category_key] = val;
        }
      }
      if (fixedOnly) for (const k of Object.keys(customValues)) delete customValues[k];
      if (Object.keys(fixedValues).length === 0 && Object.keys(customValues).length === 0) continue;

      await applyBalancesToTargets(targetIds, fixedValues, customValues, actingUserId as number, carry, joiner);
      appliedCount += targetIds.length;
    }
    return appliedCount;
  }

  // Leave Manage -> "Year Settings" — MM-DD validation shared by GET/PUT
  // /api/leave-year-settings below. 2024 is just a leap-year canvas so Feb 29
  // validates/adds correctly; no actual year is stored.
  function normalizeMonthDay(value: any): string | null {
    const s = typeof value === "string" ? value.trim() : "";
    const m = /^(\d{1,2})-(\d{1,2})$/.exec(s);
    if (!m) return null;
    const month = Number(m[1]);
    const day = Number(m[2]);
    if (month < 1 || month > 12) return null;
    const daysInMonth = new Date(2024, month, 0).getDate();
    if (day < 1 || day > daysInMonth) return null;
    return `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  function dayAfterMonthDay(monthDay: string): string {
    const [month, day] = monthDay.split("-").map(Number);
    const d = new Date(2024, month - 1, day);
    d.setDate(d.getDate() + 1);
    return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  // Runs once at startup and then every 6 hours (see setInterval near the
  // bottom of this function) — the closest thing to a real year-end cron job
  // this app has. A no-op unless Year Settings' auto_rollover is on AND
  // today has reached this year's start_month_day AND this calendar year
  // hasn't already been rolled over (last_rollover_year), so it's safe to
  // call this often; it only ever actually applies workflows once per year.
  // ---- Leave rules: carry-forward at the year rollover, monthly accrual --------
  // A Leave Type's policy key ("casual" …) as the balance key the workflows use.
  const BALANCE_KEY: Record<string, string> = { casual: "casual_leave", sick: "sick_leave", without_pay: "leave_without_pay" };
  const balanceKeyOf = (policyKey: string) => BALANCE_KEY[policyKey] || policyKey;

  // The carry-forward rules (category -> most days carried) with every
  // account's balance as it stands now, taken BEFORE the rollover rewrites
  // balances. null = no category has a carry-forward rule.
  async function loadCarry(): Promise<LeaveCarry | null> {
    const rules: any[] = (await queryDB("SELECT category_key, carry_forward_max FROM leave_category_policies WHERE carry_forward_max IS NOT NULL")) || [];
    if (!rules.length) return null;
    const max: Record<string, number> = {};
    for (const r of rules) max[balanceKeyOf(String(r.category_key))] = Math.max(0, Number(r.carry_forward_max) || 0);
    const prev = new Map<number, Record<string, number>>();
    const put = (userId: number, key: string, v: number) => {
      const o = prev.get(userId) || {};
      o[key] = v;
      prev.set(userId, o);
    };
    for (const b of ((await queryDB("SELECT * FROM leave_balances")) as any[]) || []) {
      for (const k of ["casual_leave", "sick_leave", "leave_without_pay"]) if (max[k] !== undefined) put(Number(b.user_id), k, Number(b[k]) || 0);
    }
    const customKeys = Object.keys(max).filter((k) => !["casual_leave", "sick_leave", "leave_without_pay"].includes(k));
    if (customKeys.length) {
      const rows: any[] = (await queryDB("SELECT b.user_id, c.category_key, b.balance FROM leave_category_balances b JOIN leave_categories c ON c.id = b.category_id")) || [];
      for (const r of rows) if (max[r.category_key] !== undefined) put(Number(r.user_id), String(r.category_key), Number(r.balance) || 0);
    }
    // Leave already booked in the new Leave Year came off the OLD balance when
    // it was sent; the new year's balance takes it (getUsedThisYear), so it is
    // added back here — otherwise it would come off twice. A leave crossing
    // the boundary gives back only its new-year days (leaveYearSplit.ts).
    const { start } = await currentLeaveYear();
    const booked: any[] =
      (await queryDB("SELECT id, user_id, leave_type, start_date, end_date, day_count FROM leave_applications WHERE status IN ('pending', 'approved') AND end_date >= ? AND leave_type <> 'without_pay'", [start])) || [];
    for (const b of booked) {
      const key = balanceKeyOf(String(b.leave_type));
      if (max[key] === undefined) continue;
      // Booked for a coming year and never taken off the old balance: nothing to add back.
      const d = (await leaveDaysFrom(queryDB, b, start)) - (await leaveYearLedger.notTakenYet(Number(b.id), 0));
      if (d > 0) put(Number(b.user_id), key, (prev.get(Number(b.user_id))?.[key] || 0) + d);
    }
    return { max, prev };
  }

  // A category with a carry-forward rule that no active Balance Workflow
  // sets (e.g. an accrual-only Earn Leave) isn't rewritten by the rollover:
  // its balance just loses what is above the carry-forward limit.
  async function capUntouchedCarryCategories(carry: LeaveCarry): Promise<void> {
    const touched = new Set<string>(
      (((await queryDB(
        "SELECT DISTINCT i.category_key FROM leave_balance_workflow_items i JOIN leave_balance_workflows w ON w.id = i.workflow_id WHERE w.is_active = 1"
      )) as any[]) || []).map((r: any) => String(r.category_key))
    );
    for (const [key, cap] of Object.entries(carry.max)) {
      if (touched.has(key)) continue;
      if (["casual_leave", "sick_leave", "leave_without_pay"].includes(key)) {
        await queryDB(`UPDATE leave_balances SET ${key} = LEAST(${key}, ?)`, [cap]);
      } else {
        const cat: any[] = (await queryDB("SELECT id FROM leave_categories WHERE category_key = ?", [key])) || [];
        if (cat[0]) await queryDB("UPDATE leave_category_balances SET balance = LEAST(balance, ?) WHERE category_id = ?", [cap, Number(cat[0].id)]);
      }
    }
  }

  // Monthly accrual: for every Leave Type with "days earned per month", each
  // eligible account (employee record active, joined before the month began,
  // gender / months-of-service rule met) is credited once per COMPLETED month
  // from the month the rule was turned on. Each credit is logged
  // (leave_accrual_log, one row per account + type + month), so running it
  // again — or on two servers at once — never credits a month twice.
  async function runLeaveAccrual(): Promise<{ months: number; credited: number; days: number }> {
    const out = { months: 0, credited: 0, days: 0 };
    const rules: any[] = (await queryDB("SELECT * FROM leave_category_policies WHERE accrual_per_month > 0 AND accrual_from IS NOT NULL")) || [];
    if (!rules.length) return out;
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
    const thisMonth = today.slice(0, 7);
    const emps: any[] =
      (await queryDB(
        `SELECT e.user_id, e.gender, e.joining_date FROM all_employees e
           JOIN users u ON u.id = e.user_id
          WHERE e.user_id IS NOT NULL AND COALESCE(e.is_active, 1) = 1 AND e.joining_date IS NOT NULL
            AND ${LEAVE_PEOPLE("u")} AND COALESCE(u.is_blocked, 0) = 0`
      )) || [];
    for (const r of rules) {
      const key = String(r.category_key);
      const rules1 = await getLeavePolicy(key);
      let ym = String(r.accrual_from);
      // At most the last 36 months, in case the server was off for long.
      const floor = (() => {
        const d = new Date(`${thisMonth}-01T00:00:00Z`);
        d.setUTCMonth(d.getUTCMonth() - 36);
        return d.toISOString().slice(0, 7);
      })();
      if (ym < floor) ym = floor;
      while (ym < thisMonth) {
        const first = `${ym}-01`;
        const done = new Set<number>(
          (((await queryDB("SELECT user_id FROM leave_accrual_log WHERE category_key = ? AND month_year = ?", [key, ym])) as any[]) || []).map((x: any) => Number(x.user_id))
        );
        for (const e of emps) {
          const uid = Number(e.user_id);
          if (done.has(uid)) continue;
          const joined = ymd(e.joining_date);
          if (!joined || joined > first) continue;
          if (eligibilityProblem(rules1, key, e, first)) continue;
          let delta = rules1.accrual_per_month;
          if (rules1.balance_cap !== null) delta = Math.max(0, Math.min(delta, rules1.balance_cap - (await getLeaveTypeBalance(uid, key))));
          const ins: any = await queryDB("INSERT IGNORE INTO leave_accrual_log (user_id, category_key, month_year, days) VALUES (?, ?, ?, ?)", [uid, key, ym, delta]);
          if (typeof ins?.affectedRows === "number" && ins.affectedRows === 0) continue; // another run got there first
          if (delta > 0) {
            await adjustLeaveTypeBalance(uid, key, delta);
            out.credited++;
            out.days += delta;
          }
        }
        out.months++;
        const d = new Date(`${ym}-01T00:00:00Z`);
        d.setUTCMonth(d.getUTCMonth() + 1);
        ym = d.toISOString().slice(0, 7);
      }
    }
    return out;
  }
  async function checkAndRunLeaveAccrual(): Promise<void> {
    try {
      const groups: any[] = await queryDB("SELECT g.id, (SELECT c.id FROM companies c WHERE c.group_id = g.id AND c.is_mother = 1 LIMIT 1) AS mother_id FROM company_groups g").catch(() => []);
      if (!groups.length) {
        await runLeaveAccrual();
        return;
      }
      for (const g of groups) {
        const r = await companyStore.run({ companyId: Number(g.mother_id || DEFAULT_COMPANY_ID), groupId: Number(g.id), wholeGroup: true }, () => runLeaveAccrual());
        if (r.credited) console.log(`✅ Leave accrual: ${r.days} day(s) credited to ${r.credited} account(s) (group ${g.id}).`);
      }
    } catch (err: any) {
      console.warn("⚠️ Leave accrual failed: " + err.message);
    }
  }

  // ---- Balance snapshots (Leave Manage -> Balance Snapshots) ---------------
  // Every account's balance per Leave Type, copied into
  // leave_balance_snapshots / _rows before anything rewrites them all — the
  // Leave Year rollover, Apply Now, Set Balance in Bulk — or by hand. The
  // rollover's copy is the closed year's last balance, so it can still be
  // seen after the new year starts. taken_days: that Leave Year's days on
  // waiting or approved applications (a leave crossing the year edge counts
  // only its days inside, as getUsedThisYear does).
  const dayBefore = (ymd: string) => new Date(Date.parse(`${ymd}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const dayAfter = (ymd: string) => new Date(Date.parse(`${ymd}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  type SnapshotKind = "rollover" | "apply_now" | "bulk_set" | "manual";
  async function takeBalanceSnapshot(kind: SnapshotKind, win: { start: string; end: string; label: number }, takenBy: number | null, note: string | null = null): Promise<number> {
    const groupId = activeGroupId();
    const ins: any = await queryDB(
      "INSERT INTO leave_balance_snapshots (group_id, leave_year, year_start, year_end, kind, taken_by, note) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [groupId, win.label, win.start, win.end, kind, takenBy, note]
    );
    const snapshotId = Number(ins.insertId);
    try {
      // key -> label for every Leave Type, and the policy key leave_type uses.
      const cats: any[] = (await queryDB("SELECT id, category_key, label FROM leave_categories")) || [];
      const labelOf = new Map<string, string>([
        ["casual_leave", "Casual"],
        ["sick_leave", "Sick"],
        ["leave_without_pay", "Leave Without Pay"]
      ]);
      for (const c of cats) labelOf.set(String(c.category_key), String(c.label));
      const rows = new Map<string, { user_id: number; key: string; balance: number; taken: number }>();
      const put = (uid: number, key: string, field: "balance" | "taken", v: number) => {
        const k = `${uid}|${key}`;
        const r = rows.get(k) || { user_id: uid, key, balance: 0, taken: 0 };
        r[field] += v;
        rows.set(k, r);
      };
      for (const b of ((await queryDB("SELECT user_id, casual_leave, sick_leave, leave_without_pay FROM leave_balances")) as any[]) || []) {
        for (const key of ["casual_leave", "sick_leave", "leave_without_pay"]) put(Number(b.user_id), key, "balance", Number(b[key]) || 0);
      }
      for (const b of ((await queryDB("SELECT b.user_id, c.category_key, b.balance FROM leave_category_balances b JOIN leave_categories c ON c.id = b.category_id")) as any[]) || []) {
        put(Number(b.user_id), String(b.category_key), "balance", Number(b.balance) || 0);
      }
      const apps: any[] =
        (await queryDB(
          "SELECT user_id, leave_type, start_date, end_date, day_count FROM leave_applications WHERE status IN ('pending', 'approved') AND end_date >= ? AND start_date <= ?",
          [win.start, win.end]
        )) || [];
      const nextStart = dayAfter(win.end);
      for (const a of apps) {
        const inYear = (await leaveDaysFrom(queryDB, a, win.start)) - (await leaveDaysFrom(queryDB, a, nextStart));
        if (inYear > 0) put(Number(a.user_id), balanceKeyOf(String(a.leave_type)), "taken", inYear);
      }
      const list = [...rows.values()];
      for (let i = 0; i < list.length; i += 300) {
        const part = list.slice(i, i + 300);
        await queryDB(
          `INSERT INTO leave_balance_snapshot_rows (snapshot_id, user_id, balance_key, label, balance, taken_days) VALUES ${part.map(() => "(?, ?, ?, ?, ?, ?)").join(", ")}`,
          part.flatMap((r) => [snapshotId, r.user_id, r.key, labelOf.get(r.key) || r.key, r.balance, r.taken])
        );
      }
      await queryDB("UPDATE leave_balance_snapshots SET account_count = ? WHERE id = ?", [new Set(list.map((r) => r.user_id)).size, snapshotId]);
      return snapshotId;
    } catch (err) {
      // Never leave a half-written snapshot behind.
      await queryDB("DELETE FROM leave_balance_snapshots WHERE id = ?", [snapshotId]).catch(() => {});
      throw err;
    }
  }

  async function checkAndRunLeaveYearRollover(): Promise<void> {
    // Multi-company: each group keeps its own Year Settings (row id = group
    // id) and rolls over only its own people.
    const groups: any[] = await queryDB("SELECT g.id, (SELECT c.id FROM companies c WHERE c.group_id = g.id AND c.is_mother = 1 LIMIT 1) AS mother_id FROM company_groups g").catch(() => []);
    if (!groups.length) return rolloverGroup(DEFAULT_GROUP_ID);
    for (const g of groups) {
      await companyStore.run({ companyId: Number(g.mother_id || DEFAULT_COMPANY_ID), groupId: Number(g.id), wholeGroup: true }, () => rolloverGroup(Number(g.id)));
    }
  }

  async function rolloverGroup(groupId: number): Promise<void> {
    try {
      const rows: any = await queryDB("SELECT * FROM leave_year_settings WHERE id = ?", [groupId]);
      const settings = rows[0];
      if (!settings || !Number(settings.auto_rollover)) return;

      const startMonthDay = normalizeMonthDay(settings.start_month_day) || "01-01";
      // The Leave Year today is in (Dhaka date), named by the year it ends in:
      // with 01-01 that is the calendar year, as before; a year starting
      // 26 Dec 2026 is 2027, so it rolls over on 26 Dec.
      const today = dhakaToday();
      const win = leaveYearWindow(startMonthDay, today);
      const currentYear = win.label;

      const lastRolloverYear = settings.last_rollover_year ? Number(settings.last_rollover_year) : null;
      if (lastRolloverYear === currentYear) return;

      // Only roll over near the start of a Leave Year (first 31 days — room
      // for the server being down on the day). Turning auto-rollover on, or
      // moving the start date, in the middle of a year used to roll over at
      // once: every balance reset to the full year's days plus carry, on top
      // of what was already taken. Now that year is just marked as in place
      // and the next rollover waits for the next start date (HR can still
      // use Apply Now by hand).
      const daysIn = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${win.start}T00:00:00Z`)) / 86400000);
      if (daysIn > 31) {
        await queryDB("UPDATE leave_year_settings SET last_rollover_year = ? WHERE id = ?", [currentYear, groupId]);
        await leaveYearLedger.settleNext(currentYear, true);
        console.log(`ℹ️ Leave Year ${currentYear} is ${daysIn} days in (group ${groupId}): marked as in place, no mid-year rollover.`);
        return;
      }

      const superadmins: any = await queryDB("SELECT id FROM users WHERE role = 'superadmin' LIMIT 1");
      const actingUserId = superadmins[0] ? Number(superadmins[0].id) : settings.updated_by ? Number(settings.updated_by) : null;
      if (!actingUserId) return;

      // The closed year's last balances, copied before the rollover rewrites
      // them. No copy, no rollover: it is tried again at the next check.
      // A copy left by an earlier try that stopped half-way is reused.
      const closed = leaveYearWindow(startMonthDay, dayBefore(win.start));
      const had: any[] = (await queryDB("SELECT id FROM leave_balance_snapshots WHERE group_id = ? AND kind = 'rollover' AND leave_year = ? LIMIT 1", [groupId, closed.label]).catch(() => [])) || [];
      const closedId = had.length ? Number(had[0].id) : await takeBalanceSnapshot("rollover", closed, null, `Before the Leave Year ${currentYear} rollover`);

      await leaveYearLedger.prepareClosed(closedId);
      const carry = await loadCarry();
      await applyAllActiveWorkflows(actingUserId, undefined, undefined, carry || undefined, false, true);
      if (carry) await capUntouchedCarryCategories(carry);
      await leaveYearLedger.settleNext(currentYear);
      await queryDB("UPDATE leave_year_settings SET last_rollover_year = ? WHERE id = ?", [currentYear, groupId]);
      console.log(`✅ Leave Year auto-rollover applied for ${currentYear} (start date ${startMonthDay}, group ${groupId}).`);
    } catch (err: any) {
      console.warn("⚠️ Leave Year auto-rollover check failed: " + err.message);
    }
  }

  // Default balance for an account that has never had one (a new employee's
  // login, an imported login, …): the active Balance Workflows (General, then
  // its Designation's) are applied to it the first time a balance is needed —
  // same values and the same "minus leave already taken this year" as
  // Apply Now. An account with any balance row is never touched. Returns the
  // accounts that got their default balance just now.
  // Accounts the default balance was just tried for. When no active
  // workflow gives an account a row, "missing" stays true — without this,
  // every Dashboard open of that account re-ran every workflow (reading
  // every account and Employee), the heaviest part of the Dashboard at
  // ~1,500 staff. Tried again after an hour (or on the next restart).
  const defaultTriedAt = new Map<number, number>();
  const DEFAULT_RETRY_MS = 60 * 60 * 1000;

  async function ensureDefaultLeaveBalances(userIds: number[]): Promise<Set<number>> {
    const now = Date.now();
    const ids = [...new Set(userIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))].filter(
      (id) => now - (defaultTriedAt.get(id) || 0) > DEFAULT_RETRY_MS
    );
    if (!ids.length) return new Set();
    try {
      const ph = ids.map(() => "?").join(",");
      const [users, withFixed, withCustom] = await Promise.all([
        queryDB(`SELECT id FROM users u WHERE ${LEAVE_PEOPLE("u")} AND u.id IN (${ph})`, ids),
        queryDB(`SELECT user_id FROM leave_balances WHERE user_id IN (${ph})`, ids),
        queryDB(`SELECT user_id FROM leave_category_balances WHERE user_id IN (${ph})`, ids)
      ]);
      // Casual / Sick / LWP are judged on their own row: an account that only
      // had a custom category set by hand used to count as "has a balance"
      // and never got its Casual / Sick defaults (shown as 0).
      const hasFixed = new Set<number>((withFixed || []).map((r: any) => Number(r.user_id)));
      const hasCustom = new Set<number>((withCustom || []).map((r: any) => Number(r.user_id)));
      const all = (users || []).map((u: any) => Number(u.id)).filter((id: number) => !hasFixed.has(id));
      if (!all.length) return new Set();
      const missing = all.filter((id: number) => !hasCustom.has(id));
      const fixedOnly = all.filter((id: number) => hasCustom.has(id));
      if (defaultTriedAt.size > 20000) defaultTriedAt.clear();
      for (const id of all) defaultTriedAt.set(id, now);
      const sa: any[] = (await queryDB("SELECT id FROM users WHERE role = 'superadmin' LIMIT 1")) || [];
      const actor = sa[0] ? Number(sa[0].id) : null;
      if (missing.length) await applyAllActiveWorkflows(actor, undefined, missing, undefined, false, true);
      if (fixedOnly.length) await applyAllActiveWorkflows(actor, undefined, fixedOnly, undefined, true, true);
      return new Set(all);
    } catch (err: any) {
      console.warn("⚠️ Could not set the default leave balance: " + err.message);
      return new Set();
    }
  }

  // Self Service -> Leave Application / Leave Summary card (own balance only).
  // Always returns the requesting account's own single row, even if that
  // account also holds can_manage_leave (Leave Manager) access — unlike
  // GET /api/leave-balances below, this never switches to the "every
  // Admin/User's balances" shape, so self-service screens can't accidentally
  // pick up a *different* account's balance via rows[0]. A missing
  // leave_balances row just reads as 0/0/0.
  app.get("/api/leave-balances/mine", authenticateToken, async (req: any, res) => {
    try {
      await ensureDefaultLeaveBalances([Number(req.user.id)]);
      const [rows, categories, myCategoryBalances] = await Promise.all([
        queryDB("SELECT * FROM leave_balances WHERE user_id = ?", [req.user.id]),
        queryDB("SELECT id, category_key, label FROM leave_categories"),
        queryDB("SELECT * FROM leave_category_balances WHERE user_id = ?", [req.user.id])
      ]);
      const b = rows[0];
      const categoryById = new Map<number, any>();
      for (const c of categories) categoryById.set(Number(c.id), c);
      const customLeaves = myCategoryBalances
        .map((cb: any) => {
          const cat = categoryById.get(Number(cb.category_id));
          return cat ? { key: cat.category_key, label: cat.label, balance: Number(cb.balance) } : null;
        })
        .filter(Boolean);
      res.json([{
        user_id: req.user.id,
        user_name: req.user.name,
        user_role: req.user.role,
        casual_leave: b ? Number(b.casual_leave) : 0,
        sick_leave: b ? Number(b.sick_leave) : 0,
        leave_without_pay: b ? Number(b.leave_without_pay) : 0,
        updated_at: b ? b.updated_at : null,
        custom_leaves: customLeaves,
        // The Leave Year now (Year Settings) — what "this year" means on the Leave screens.
        leave_year: await currentLeaveYear()
      }]);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Self Service -> Leave Management (Leave Balances)
  // GET: a Superadmin or any can_manage_leave-granted account gets EVERY
  // Admin/User's balances (for editing); everyone else gets back only their own
  // single row (read-only view alongside the Leave Application page). A missing
  // leave_balances row just reads as 0/0/0 rather than needing one seeded at
  // account-creation time.
  app.get("/api/leave-balances", authenticateToken, async (req: any, res) => {
    try {
      const canManageAll = await hasLeaveManageAccess(req.user.id, req.user.role);

      if (canManageAll && req.query.limit !== undefined) {
        // Paged for the Leave Manage screen: ?page=&limit=&q= (name search). Only the
        // rows on the requested page get their balances read (and their default
        // balances ensured), so the screen no longer waits on every account at once.
        const limit = Math.min(200, Math.max(1, Math.floor(Number(req.query.limit)) || 50));
        const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
        // q: name / Employee ID / designation; dept: one department ("-" = none);
        // balance: "zero" (nothing left of Casual + Sick) or "has".
        const q = String(req.query.q || "").trim().toLowerCase();
        const deptFilter = String(req.query.dept || "").trim();
        const balanceFilter = String(req.query.balance || "").trim();
        const [allUsers, empRows, wfRows]: any[] = await Promise.all([
          queryDB(`SELECT id, name, role, is_blocked FROM users u WHERE ${LEAVE_PEOPLE("u")}`),
          queryDB("SELECT user_id, employee_id, designation, department, is_active FROM all_employees WHERE user_id IS NOT NULL"),
          queryDB("SELECT scope_type, designation FROM leave_balance_workflows WHERE is_active = 1").catch(() => [])
        ]);
        const departmentByUserId = new Map<number, string>();
        const empByUserId = new Map<number, any>();
        for (const e of empRows) {
          if (e.department) departmentByUserId.set(Number(e.user_id), e.department);
          if (!empByUserId.has(Number(e.user_id))) empByUserId.set(Number(e.user_id), e);
        }
        const departments = Array.from(new Set<string>(departmentByUserId.values())).sort((a, b) => a.localeCompare(b));
        // Active employees unless ?status=inactive / all — someone who has
        // left doesn't show up by default.
        const statusFilter = String(req.query.status || "active");
        let matched = allUsers.filter((u: any) => {
          const e = empByUserId.get(Number(u.id));
          const inactive = !!e && Number(e.is_active ?? 1) === 0;
          if (statusFilter === "active" ? inactive : statusFilter === "inactive" ? !inactive : false) return false;
          if (q && ![u.name, e?.employee_id, e?.designation].some((v) => String(v || "").toLowerCase().includes(q))) return false;
          if (deptFilter) {
            const d = departmentByUserId.get(Number(u.id)) || "";
            if (deptFilter === "-" ? !!d : d !== deptFilter) return false;
          }
          return true;
        });
        if (balanceFilter === "zero" || balanceFilter === "has") {
          const mids: number[] = matched.map((u: any) => Number(u.id));
          await ensureDefaultLeaveBalances(mids);
          // By user id (in chunks), the same way the page's own rows are read.
          const all: any[] = [];
          for (let i = 0; i < mids.length; i += 500) {
            const chunk = mids.slice(i, i + 500);
            if (chunk.length)
              all.push(...(((await queryDB(`SELECT user_id, casual_leave, sick_leave FROM leave_balances WHERE user_id IN (${chunk.map(() => "?").join(",")})`, chunk)) || []) as any[]));
          }
          const left = new Map<number, number>(all.map((b: any) => [Number(b.user_id), Number(b.casual_leave || 0) + Number(b.sick_leave || 0)]));
          matched = matched.filter((u: any) => ((left.get(Number(u.id)) || 0) > 0) === (balanceFilter === "has"));
        }
        // Why an account reads 0: no balance row at all means no active
        // Leave Balance Workflow covers it (none General, none for its
        // designation) — or it has no Employee record to take a designation from.
        const hasGeneral = (wfRows || []).some((w: any) => w.scope_type === "general");
        const wfDesignations = new Set<string>((wfRows || []).filter((w: any) => w.scope_type !== "general").map((w: any) => String(w.designation || "").trim().toLowerCase()));
        const blockedIds = new Set<number>(allUsers.filter((u: any) => Number(u.is_blocked || 0)).map((u: any) => Number(u.id)));
        const zeroReason = (uid: number, row: any): string | null => {
          if (row && Number(row.casual_leave || 0) + Number(row.sick_leave || 0) > 0) return null;
          if (row) return "Casual and Sick are 0 — set to 0, or used up this year";
          const e = empByUserId.get(uid);
          if (blockedIds.has(uid)) return "Login is blocked — workflows skip blocked accounts";
          if (e && Number(e.is_active ?? 1) === 0) return "Employee record is inactive (left) — workflows skip it";
          if (!hasGeneral && !e) return "No Employee record (no designation) and no General Leave Balance Workflow";
          if (!hasGeneral && !wfDesignations.has(String(e.designation || "").trim().toLowerCase()))
            return `No active Leave Balance Workflow for "${e.designation || "no designation"}" (and no General one)`;
          return "Not set yet — open Leave Balance Workflows and Apply";
        };
        const pageUsers = matched.slice((page - 1) * limit, page * limit);
        const ids: number[] = pageUsers.map((u: any) => Number(u.id));
        await ensureDefaultLeaveBalances(ids);
        const marks = ids.map(() => "?").join(",");
        const [balances, categories, categoryBalances]: any[] = ids.length
          ? await Promise.all([
              queryDB(`SELECT * FROM leave_balances WHERE user_id IN (${marks})`, ids),
              queryDB("SELECT id, category_key, label FROM leave_categories"),
              queryDB(`SELECT * FROM leave_category_balances WHERE user_id IN (${marks})`, ids)
            ])
          : [[], [], []];
        const byUser = new Map<number, any>();
        for (const b of balances) byUser.set(Number(b.user_id), b);
        const categoryById = new Map<number, any>();
        for (const c of categories) categoryById.set(Number(c.id), c);
        const customLeavesByUser = new Map<number, { key: string; label: string; balance: number }[]>();
        for (const cb of categoryBalances) {
          const cat = categoryById.get(Number(cb.category_id));
          if (!cat) continue;
          const uid = Number(cb.user_id);
          if (!customLeavesByUser.has(uid)) customLeavesByUser.set(uid, []);
          customLeavesByUser.get(uid)!.push({ key: cat.category_key, label: cat.label, balance: Number(cb.balance) });
        }
        return res.json({
          total: matched.length,
          page,
          limit,
          departments,
          rows: pageUsers.map((u: any) => {
            const b = byUser.get(Number(u.id));
            return {
              user_id: u.id,
              user_name: u.name,
              user_role: u.role,
              department: departmentByUserId.get(Number(u.id)) || null,
              employee_code: empByUserId.get(Number(u.id))?.employee_id || null,
              designation: empByUserId.get(Number(u.id))?.designation || null,
              casual_leave: b ? Number(b.casual_leave) : 0,
              sick_leave: b ? Number(b.sick_leave) : 0,
              leave_without_pay: b ? Number(b.leave_without_pay) : 0,
              updated_at: b ? b.updated_at : null,
              custom_leaves: customLeavesByUser.get(Number(u.id)) || [],
              zero_reason: zeroReason(Number(u.id), b)
            };
          })
        });
      }

      if (canManageAll) {
        const users: any = await queryDB(`SELECT id, name, role FROM users u WHERE ${LEAVE_PEOPLE("u")}`);
        await ensureDefaultLeaveBalances(users.map((u: any) => Number(u.id)));
        const [balances, employees, categories, categoryBalances] = await Promise.all([
          queryDB("SELECT * FROM leave_balances"),
          // Department comes from the Employee Directory row linked to this
          // login account (all_employees.user_id) — no department column of
          // its own on users/leave_balances, so "Set Balance in Bulk" below
          // can group/filter by it without a schema change.
          queryDB("SELECT * FROM all_employees"),
          queryDB("SELECT id, category_key, label FROM leave_categories"),
          queryDB("SELECT * FROM leave_category_balances")
        ]);
        const byUser = new Map<number, any>();
        for (const b of balances) byUser.set(Number(b.user_id), b);
        const departmentByUserId = new Map<number, string>();
        for (const e of employees) {
          if (e.user_id != null && e.department) departmentByUserId.set(Number(e.user_id), e.department);
        }
        const categoryById = new Map<number, any>();
        for (const c of categories) categoryById.set(Number(c.id), c);
        const customLeavesByUser = new Map<number, { key: string; label: string; balance: number }[]>();
        for (const cb of categoryBalances) {
          const cat = categoryById.get(Number(cb.category_id));
          if (!cat) continue;
          const uid = Number(cb.user_id);
          if (!customLeavesByUser.has(uid)) customLeavesByUser.set(uid, []);
          customLeavesByUser.get(uid)!.push({ key: cat.category_key, label: cat.label, balance: Number(cb.balance) });
        }

        // People who have left (Employee record inactive) only when asked
        // for with ?status=all / inactive.
        const allStatus = String(req.query.status || "active");
        const leftIds = new Set<number>(employees.filter((e: any) => e.user_id != null && Number(e.is_active ?? 1) === 0).map((e: any) => Number(e.user_id)));
        const shownUsers = users.filter((u: any) => (allStatus === "all" ? true : allStatus === "inactive" ? leftIds.has(Number(u.id)) : !leftIds.has(Number(u.id))));
        res.json(shownUsers.map((u: any) => {
          const b = byUser.get(u.id);
          return {
            user_id: u.id,
            user_name: u.name,
            user_role: u.role,
            department: departmentByUserId.get(u.id) || null,
            casual_leave: b ? Number(b.casual_leave) : 0,
            sick_leave: b ? Number(b.sick_leave) : 0,
            leave_without_pay: b ? Number(b.leave_without_pay) : 0,
            updated_at: b ? b.updated_at : null,
            custom_leaves: customLeavesByUser.get(Number(u.id)) || []
          };
        }));
      } else {
        const [rows, categories, myCategoryBalances] = await Promise.all([
          queryDB("SELECT * FROM leave_balances WHERE user_id = ?", [req.user.id]),
          queryDB("SELECT id, category_key, label FROM leave_categories"),
          queryDB("SELECT * FROM leave_category_balances WHERE user_id = ?", [req.user.id])
        ]);
        const b = rows[0];
        const categoryById = new Map<number, any>();
        for (const c of categories) categoryById.set(Number(c.id), c);
        const customLeaves = myCategoryBalances
          .map((cb: any) => {
            const cat = categoryById.get(Number(cb.category_id));
            return cat ? { key: cat.category_key, label: cat.label, balance: Number(cb.balance) } : null;
          })
          .filter(Boolean);
        res.json([{
          user_id: req.user.id,
          user_name: req.user.name,
          user_role: req.user.role,
          casual_leave: b ? Number(b.casual_leave) : 0,
          sick_leave: b ? Number(b.sick_leave) : 0,
          leave_without_pay: b ? Number(b.leave_without_pay) : 0,
          updated_at: b ? b.updated_at : null,
          custom_leaves: customLeaves
        }]);
      }
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Leave Manage -> Set Balance in Bulk -> Add Category, AND Self Service ->
  // Leave Application's Leave Type dropdown (NewLeaveApplicationModal) —
  // every custom Leave Category defined so far. Open to ANY authenticated
  // account (not just Leave Managers, unlike POST below): a plain User still
  // needs this list to see/apply for a custom category on their own Leave
  // Application, the same way they can already see Casual/Sick/LWP.
  app.get("/api/leave-categories", authenticateToken, async (req: any, res) => {
    try {
      const rows: any = await queryDB("SELECT id, category_key, label FROM leave_categories ORDER BY label ASC");
      res.json(rows.map((r: any) => ({ id: Number(r.id), key: r.category_key, label: r.label })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST: define a new custom Leave Category. The key is always derived
  // server-side from the label (slugifyCategoryLabel) — never trusts a key
  // from the client. If a category with the same resulting key already
  // exists (e.g. two Leave Managers typed the same/similar name), that
  // existing one is handed back instead of erroring, so "Add Category" in
  // the bulk panel always ends up pointing at one shared category.
  app.post("/api/leave-categories", authenticateToken, requireLeaveManager, requireLeaveManagerLayer("add_category"), async (req: any, res) => {
    try {
      const label = typeof req.body?.label === "string" ? req.body.label.trim().slice(0, 100) : "";
      if (!label) return res.status(400).json({ error: "Category name is required." });
      const key = slugifyCategoryLabel(label);
      if (key === "custom_") {
        return res.status(400).json({ error: "Category name must contain at least one letter or number." });
      }

      const existing: any = await queryDB("SELECT id, category_key, label FROM leave_categories WHERE category_key = ?", [key]);
      if (existing.length > 0) {
        return res.json({ id: Number(existing[0].id), key: existing[0].category_key, label: existing[0].label });
      }

      const result: any = await queryDB(
        "INSERT INTO leave_categories (category_key, label, created_by) VALUES (?, ?, ?)",
        [key, label, req.user.id]
      );
      res.json({ id: Number(result.insertId), key, label });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Per-Leave-Category Policy (Leave Manage -> "Leave Policies"). Open to ANY
  // authenticated account, same reasoning as GET /api/leave-categories above
  // — NewLeaveApplicationModal reads this too (to hide the Reliever picker
  // and show the advance-notice minimum for whatever Leave Type is picked),
  // not just the Leave Manage screen. A category with no row yet (a custom
  // category defined before this feature existed) is filled in with the same
  // "no restriction, Reliever required" defaults leave_category_policies is
  // seeded with, so callers never have to special-case a missing row.
  // Leave rules (Leave Manage layer "leave_rules"): all off by default.
  const DEFAULT_LEAVE_RULES = { min_service_months: 0, gender: "any" as string, accrual_per_month: 0, balance_cap: null as number | null, carry_forward_max: null as number | null, accrual_from: null as string | null };
  const DEFAULT_LEAVE_POLICY = { min_advance_notice_days: 0, reliever_required: true, max_consecutive_days: null as number | null, require_paid_leave_exhausted: false, count_off_days: true, probation_mode: "full" as string, joiner_prorata: false, ...DEFAULT_MEDICAL_FILE_POLICY, ...DEFAULT_LEAVE_RULES };
  const numOrNull = (v: any) => (v === null || v === undefined ? null : Number(v));
  async function getLeavePolicy(categoryKey: string) {
    const rows: any = await queryDB("SELECT * FROM leave_category_policies WHERE category_key = ?", [categoryKey]);
    if (rows.length === 0) return { category_key: categoryKey, ...DEFAULT_LEAVE_POLICY };
    const r = rows[0];
    return {
      category_key: categoryKey,
      min_advance_notice_days: Number(r.min_advance_notice_days) || 0,
      reliever_required: !!Number(r.reliever_required),
      max_consecutive_days: r.max_consecutive_days === null ? null : Number(r.max_consecutive_days),
      require_paid_leave_exhausted: !!Number(r.require_paid_leave_exhausted),
      // Weekends/holidays inside a leave come off the balance (default) or not.
      count_off_days: r.count_off_days === undefined || r.count_off_days === null ? true : !!Number(r.count_off_days),
      probation_mode: ["prorata", "none"].includes(String(r.probation_mode)) ? String(r.probation_mode) : "full",
      joiner_prorata: !!Number(r.joiner_prorata || 0),
      medical_file_mode: (["optional", "required"].includes(String(r.medical_file_mode)) ? String(r.medical_file_mode) : "off") as MedicalFileMode,
      medical_file_min_days: Math.max(1, Number(r.medical_file_min_days) || 1),
      medical_file_allow_later: r.medical_file_allow_later === undefined || r.medical_file_allow_later === null ? true : !!Number(r.medical_file_allow_later),
      min_service_months: Number(r.min_service_months) || 0,
      gender: ["female", "male"].includes(String(r.gender)) ? String(r.gender) : "any",
      accrual_per_month: Number(r.accrual_per_month) || 0,
      balance_cap: numOrNull(r.balance_cap),
      carry_forward_max: numOrNull(r.carry_forward_max),
      accrual_from: r.accrual_from ? String(r.accrual_from) : null
    };
  }
  type LeaveRules = typeof DEFAULT_LEAVE_RULES;

  // Whole months between two YYYY-MM-DD dates (joining -> asOf).
  const monthsBetween = (from: string, asOf: string) => {
    const [fy, fm, fd] = from.split("-").map(Number);
    const [ty, tm, td] = asOf.split("-").map(Number);
    return (ty - fy) * 12 + (tm - fm) - (td < fd ? 1 : 0);
  };
  const ymd = (v: any): string | null => {
    if (!v) return null;
    if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, "0")}-${String(v.getDate()).padStart(2, "0")}`;
    const s = String(v).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
  };
  // Who may use a Leave Type (gender, months of service), from the employee
  // record linked to the account. null = allowed, else the reason to show.
  function eligibilityProblem(rules: LeaveRules, label: string, emp: any, onDate: string): string | null {
    if (rules.gender !== "any") {
      const g = String(emp?.gender || "").trim().toLowerCase();
      if (!g) return `${label} depends on gender, and yours isn't on your employee record. Ask HR to fill it in.`;
      if (g !== rules.gender) return `${label} is only for ${rules.gender} employees.`;
    }
    if (rules.min_service_months > 0) {
      const joined = ymd(emp?.joining_date);
      if (!joined) return `${label} needs ${rules.min_service_months} months of service, and your joining date isn't on your employee record. Ask HR to fill it in.`;
      const served = monthsBetween(joined, onDate);
      if (served < rules.min_service_months) return `${label} needs ${rules.min_service_months} months of service (you have ${Math.max(0, served)}).`;
    }
    return null;
  }

  app.get("/api/leave-policies", authenticateToken, async (req: any, res) => {
    try {
      const [fixedTypes, categories]: [any, any] = await Promise.all([
        Promise.resolve(["casual", "sick", "without_pay"]),
        queryDB("SELECT category_key FROM leave_categories")
      ]);
      const keys = [...fixedTypes, ...categories.map((c: any) => c.category_key)];
      const policies = await Promise.all(keys.map((k: string) => getLeavePolicy(k)));
      res.json(policies);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // PUT: Leave Manager (requireLeaveManager — same gate as every other Leave
  // Manage write below) sets the policy for one Leave Type. Upserts so a
  // custom category can be configured the first time without a pre-existing
  // row.
  app.put("/api/leave-policies/:categoryKey", authenticateToken, requireLeaveManager, requireLeaveManagerLayer("edit_policy"), async (req: any, res) => {
    try {
      const categoryKey = String(req.params.categoryKey || "").trim();
      if (!categoryKey || !(await isValidLeaveType(categoryKey))) {
        return res.status(400).json({ error: "Unknown Leave Type." });
      }
      const minAdvanceNoticeDays = Math.max(0, Math.trunc(Number(req.body?.min_advance_notice_days)) || 0);
      const relieverRequired = !!req.body?.reliever_required;
      const maxConsecutiveDaysRaw = req.body?.max_consecutive_days;
      const maxConsecutiveDays =
        maxConsecutiveDaysRaw === null || maxConsecutiveDaysRaw === undefined || maxConsecutiveDaysRaw === ""
          ? null
          : Math.max(1, Math.trunc(Number(maxConsecutiveDaysRaw)) || 1);
      const requirePaidLeaveExhausted = !!req.body?.require_paid_leave_exhausted;
      // Left out of the request (an older screen) = keep what is saved.
      const saved = await getLeavePolicy(categoryKey);
      const countOffDays = req.body?.count_off_days === undefined ? saved.count_off_days : !!req.body.count_off_days;
      const fileMode = req.body?.medical_file_mode === undefined ? saved.medical_file_mode : String(req.body.medical_file_mode);
      if (!["off", "optional", "required"].includes(fileMode)) return res.status(400).json({ error: "Choose whether a medical file is asked for." });
      const fileMinDays = req.body?.medical_file_min_days === undefined ? saved.medical_file_min_days : Number(req.body.medical_file_min_days);
      if (!Number.isInteger(fileMinDays) || fileMinDays < 1 || fileMinDays > 365) return res.status(400).json({ error: "The days for the medical file must be a whole number from 1 to 365." });
      const fileAllowLater = req.body?.medical_file_allow_later === undefined ? saved.medical_file_allow_later : !!req.body.medical_file_allow_later;

      await queryDB(
        `INSERT INTO leave_category_policies (category_key, min_advance_notice_days, reliever_required, max_consecutive_days, require_paid_leave_exhausted, count_off_days, medical_file_mode, medical_file_min_days, medical_file_allow_later, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE min_advance_notice_days = VALUES(min_advance_notice_days), reliever_required = VALUES(reliever_required),
           max_consecutive_days = VALUES(max_consecutive_days), require_paid_leave_exhausted = VALUES(require_paid_leave_exhausted),
           count_off_days = VALUES(count_off_days), medical_file_mode = VALUES(medical_file_mode), medical_file_min_days = VALUES(medical_file_min_days),
           medical_file_allow_later = VALUES(medical_file_allow_later), updated_by = VALUES(updated_by)`,
        [categoryKey, minAdvanceNoticeDays, relieverRequired, maxConsecutiveDays, requirePaidLeaveExhausted, countOffDays ? 1 : 0, fileMode, fileMinDays, fileAllowLater ? 1 : 0, req.user.id]
      );
      res.json(await getLeavePolicy(categoryKey));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // PUT: the Leave Rules of one Leave Type (layer "leave_rules"): who may apply
  // (gender, months of service), days earned per month and the cap on the
  // balance, and how many days carry into the next Leave Year. Turning
  // accrual on starts it with the NEXT month — nothing is back-paid.
  app.put("/api/leave-policies/:categoryKey/rules", authenticateToken, requireLeaveManager, requireLeaveManagerLayer("leave_rules"), async (req: any, res) => {
    try {
      const categoryKey = String(req.params.categoryKey || "").trim();
      if (!categoryKey || !(await isValidLeaveType(categoryKey))) return res.status(400).json({ error: "Unknown Leave Type." });
      const b = req.body || {};
      const gender = ["any", "female", "male"].includes(String(b.gender)) ? String(b.gender) : null;
      if (!gender) return res.status(400).json({ error: "Who may apply must be Everyone, Female or Male." });
      const minService = Math.trunc(Number(b.min_service_months) || 0);
      if (minService < 0 || minService > 600) return res.status(400).json({ error: "Months of service must be between 0 and 600." });
      const accrual = Math.round((Number(b.accrual_per_month) || 0) * 10) / 10;
      if (accrual < 0 || accrual > 31) return res.status(400).json({ error: "Days earned per month must be between 0 and 31." });
      const opt = (v: any, label: string): number | null | "bad" => {
        if (v === null || v === undefined || v === "") return null;
        const n = Math.round(Number(v) * 10) / 10;
        return Number.isFinite(n) && n >= 0 && n <= 9999 ? n : "bad";
      };
      const cap = opt(b.balance_cap, "Balance cap");
      const carry = opt(b.carry_forward_max, "Carry-forward limit");
      if (cap === "bad" || carry === "bad") return res.status(400).json({ error: "Balance cap and carry-forward limit must be numbers (0 or more), or blank." });

      const before = await getLeavePolicy(categoryKey);
      // Accrual starts next month, whenever it is switched on (or back on).
      let accrualFrom: string | null = before.accrual_from;
      if (accrual > 0 && (before.accrual_per_month <= 0 || !accrualFrom)) {
        const d = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }).slice(0, 7) + "-01T00:00:00Z");
        d.setUTCMonth(d.getUTCMonth() + 1);
        accrualFrom = d.toISOString().slice(0, 7);
      }
      if (accrual <= 0) accrualFrom = null;
      await queryDB(
        `INSERT INTO leave_category_policies (category_key, min_service_months, gender, accrual_per_month, balance_cap, carry_forward_max, accrual_from, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE min_service_months = VALUES(min_service_months), gender = VALUES(gender), accrual_per_month = VALUES(accrual_per_month),
           balance_cap = VALUES(balance_cap), carry_forward_max = VALUES(carry_forward_max), accrual_from = VALUES(accrual_from), updated_by = VALUES(updated_by)`,
        [categoryKey, minService, gender, accrual, cap, carry, accrualFrom, req.user.id]
      );
      res.json(await getLeavePolicy(categoryKey));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST: credit any completed month that is still owed (also runs by itself).
  // ---- Joiner & Probation rules (LeaveJoiner.ts; Leave Manage layer "joiner_rules") ----
  const JOINER_POLICY_KEYS = ["casual", "sick", "without_pay"];
  app.put("/api/leave-policies/:categoryKey/joiner-rules", authenticateToken, requireLeaveManager, requireLeaveManagerLayer("joiner_rules"), async (req: any, res) => {
    try {
      const categoryKey = String(req.params.categoryKey || "").trim();
      if (!JOINER_POLICY_KEYS.includes(categoryKey)) return res.status(400).json({ error: "These rules are for Casual, Sick and Leave Without Pay." });
      const mode = ["prorata", "none"].includes(String(req.body?.probation_mode)) ? String(req.body.probation_mode) : "full";
      const joinerProrata = req.body?.joiner_prorata ? 1 : 0;
      await queryDB(
        `INSERT INTO leave_category_policies (category_key, probation_mode, joiner_prorata, updated_by) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE probation_mode = VALUES(probation_mode), joiner_prorata = VALUES(joiner_prorata), updated_by = VALUES(updated_by)`,
        [categoryKey, mode, joinerProrata, req.user.id]
      );
      res.json(await getLeavePolicy(categoryKey));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The full-year Casual / Sick / Without Pay days a person's Balance Workflows give
  // (General first, then their Designation's) — what pro-rata starts from.
  async function workflowFullValues(userId: number): Promise<Partial<Record<JoinerKey, number>>> {
    const wfs: any[] = (await queryDB("SELECT * FROM leave_balance_workflows WHERE is_active = 1").catch(() => [])) || [];
    const items: any[] = (await queryDB("SELECT * FROM leave_balance_workflow_items").catch(() => [])) || [];
    const emp: any = (((await queryDB("SELECT designation FROM all_employees WHERE user_id = ? LIMIT 1", [userId]).catch(() => [])) as any[]) || [])[0];
    const des = String(emp?.designation || "").trim().toLowerCase();
    const out: Partial<Record<JoinerKey, number>> = {};
    wfs.sort((a, b) => (a.scope_type === "general" ? 0 : 1) - (b.scope_type === "general" ? 0 : 1));
    for (const wf of wfs) {
      if (wf.scope_type !== "general" && String(wf.designation || "").trim().toLowerCase() !== des) continue;
      for (const it of items.filter((i) => Number(i.workflow_id) === Number(wf.id))) {
        if ((JOINER_KEYS as readonly string[]).includes(it.category_key)) out[it.category_key as JoinerKey] = Number(it.balance_days) || 0;
      }
    }
    return out;
  }

  // Confirmation (Job Base: Probation -> something else): what HR is offered to add.
  // A Leave Type held back during Probation ("none") is offered its pro-rata share
  // from the confirmation month, less what was already taken this year; one given
  // pro-rata during Probation (Sick) keeps what it has, so 0 is offered.
  app.get("/api/leave-joiner/confirmation-preview", authenticateToken, requireLeaveManager, requireLeaveManagerLayer("joiner_rules"), async (req: any, res) => {
    try {
      const empId = Number(req.query.employee_id);
      const emp: any = (((await queryDB("SELECT id, name, employee_id, user_id, joining_date, job_base FROM all_employees WHERE id = ?", [empId])) as any[]) || [])[0];
      if (!emp) return res.status(404).json({ error: "Employee not found." });
      const rules = await loadJoinerRules(queryDB);
      if (!joinerRulesOn(rules) || !emp.user_id || isProbation(emp)) return res.json({ enabled: false });
      const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
      const months = monthsLeftFrom(today, await currentLeaveYear());
      const full = await workflowFullValues(Number(emp.user_id));
      const used = await getUsedThisYear(Number(emp.user_id));
      const items: any[] = [];
      for (const k of JOINER_KEYS) {
        if (k === "leave_without_pay" || rules[k].probation_mode === "full" || full[k] === undefined) continue;
        const policyKey = k === "casual_leave" ? "casual" : "sick";
        const current = await getLeaveTypeBalance(Number(emp.user_id), policyKey);
        const taken = k === "casual_leave" ? used.casual : used.sick;
        const target = rules[k].probation_mode === "none" ? Math.max(0, prorata(full[k] as number, months) - taken) : current;
        items.push({
          category_key: policyKey,
          label: policyKey === "casual" ? "Casual" : "Sick",
          full: full[k],
          months,
          used: taken,
          current,
          add: Math.max(0, Math.round((target - current) * 2) / 2),
          note: rules[k].probation_mode === "none" ? "" : "already given during Probation"
        });
      }
      res.json({
        enabled: items.length > 0,
        employee: { id: Number(emp.id), name: emp.name, employee_id: emp.employee_id, joining_date: emp.joining_date ? String(emp.joining_date).slice(0, 10) : null },
        confirmation_date: today,
        months,
        items
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/leave-joiner/confirmation-apply", authenticateToken, requireLeaveManager, requireLeaveManagerLayer("joiner_rules"), async (req: any, res) => {
    try {
      const empId = Number(req.body?.employee_id);
      const emp: any = (((await queryDB("SELECT id, user_id, job_base FROM all_employees WHERE id = ?", [empId])) as any[]) || [])[0];
      if (!emp || !emp.user_id) return res.status(404).json({ error: "This employee has no login, so there is no leave balance to change." });
      if (isProbation(emp)) return res.status(400).json({ error: "This employee is still on Probation." });
      const items: any[] = Array.isArray(req.body?.items) ? req.body.items : [];
      const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
      const done: { category_key: string; added: number }[] = [];
      for (const it of items) {
        const key = String(it?.category_key || "");
        const add = Math.round(Number(it?.add) * 2) / 2;
        if (!["casual", "sick"].includes(key) || !Number.isFinite(add) || add < 0 || add > 366) return res.status(400).json({ error: "Each amount must be 0 or more days." });
        if (add === 0) continue;
        const before = await getLeaveTypeBalance(Number(emp.user_id), key);
        await adjustLeaveTypeBalance(Number(emp.user_id), key, add);
        const field = `leave_${key}_balance`;
        await recordEmployeeEditHistory(queryDB, { employeeId: empId, before: { [field]: before }, after: { [field]: before + add }, trackedFields: [field], actionBy: req.user?.id ?? null, today }).catch(() => {});
        done.push({ category_key: key, added: add });
      }
      res.json({ success: true, added: done });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/leave-accrual/run", authenticateToken, requireLeaveManager, requireLeaveManagerLayer("leave_rules"), async (_req: any, res) => {
    try {
      res.json(await runLeaveAccrual());
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // PUT: "Set Balance in Bulk" — apply Casual/Sick/Leave-without-Pay and/or any
  // custom Leave Category balances to many accounts in one go instead of
  // editing rows one at a time. req.body.departments: [] or omitted = every
  // Admin/User account (Global); otherwise every account linked (via
  // all_employees.user_id) to one of the given Department names. Same
  // requireLeaveManager gate as the single-account PUT below.
  //
  // Every field is now OPTIONAL — only casual_leave/sick_leave/
  // leave_without_pay keys actually present in the body get touched; the
  // others are left exactly as they already are in the DB. This lets the bulk
  // panel apply e.g. just a custom "Maternity Leave" balance without also
  // being forced to re-enter the three fixed ones. custom_categories (if
  // present) is a { [category_key]: balance } map — see
  // findOrCreateCategoryByKey above for how unknown keys are handled.
  // NOTE: registered BEFORE PUT /api/leave-balances/:userId on purpose — Express
  // matches routes in registration order and :userId would otherwise swallow
  // this exact path (matching "bulk" as if it were a userId) and 404 first.
  app.put("/api/leave-balances/bulk", authenticateToken, requireLeaveManager, requireLeaveManagerLayer("bulk_set_balance"), async (req: any, res) => {
    try {
      const body = req.body || {};

      const fixedFieldKeys = ["casual_leave", "sick_leave", "leave_without_pay"] as const;
      const fixedValues: Partial<Record<(typeof fixedFieldKeys)[number], number>> = {};
      for (const field of fixedFieldKeys) {
        const raw = body[field];
        if (raw === undefined || raw === null || raw === "") continue;
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0) {
          return res.status(400).json({ error: "Leave balances must be non-negative numbers." });
        }
        fixedValues[field] = n;
      }

      const customCategoriesInput =
        body.custom_categories && typeof body.custom_categories === "object" ? body.custom_categories : {};
      const customValues: Record<string, number> = {};
      for (const key of Object.keys(customCategoriesInput)) {
        const n = Number(customCategoriesInput[key]);
        if (!Number.isFinite(n) || n < 0) {
          return res.status(400).json({ error: "Leave balances must be non-negative numbers." });
        }
        customValues[key] = n;
      }

      if (Object.keys(fixedValues).length === 0 && Object.keys(customValues).length === 0) {
        return res.status(400).json({ error: "Enter at least one leave balance to apply." });
      }

      const departments: string[] = Array.isArray(body.departments)
        ? body.departments.map((d: any) => String(d).trim()).filter(Boolean)
        : [];

      // People still here only — blocked logins and inactive Employee records are left out.
      const users: any = await queryDB(
        `SELECT id, name, role FROM users u WHERE ${LEAVE_PEOPLE("u")} AND COALESCE(u.is_blocked, 0) = 0 AND NOT EXISTS (SELECT 1 FROM all_employees e WHERE e.user_id = u.id AND e.is_active = 0)`
      );

      let targetIds: number[];
      if (departments.length === 0) {
        // No department filter -> Global, every Admin/User account.
        targetIds = users.map((u: any) => Number(u.id));
      } else {
        const employees: any = await queryDB("SELECT * FROM all_employees");
        const departmentByUserId = new Map<number, string>();
        for (const e of employees) {
          if (e.user_id != null && e.department) departmentByUserId.set(Number(e.user_id), e.department);
        }
        const deptSet = new Set(departments);
        targetIds = users
          .map((u: any) => Number(u.id))
          .filter((id: number) => {
            const dept = departmentByUserId.get(id);
            return dept ? deptSet.has(dept) : false;
          });
      }

      if (targetIds.length === 0) {
        return res.status(400).json({ error: "No matching accounts found for that selection." });
      }

      // A copy of everyone's balance before the bulk change.
      await takeBalanceSnapshot("bulk_set", await currentLeaveYear(), Number(req.user.id) || null, departments.length ? `Departments: ${departments.join(", ")}` : "All accounts");
      await applyBalancesToTargets(targetIds, fixedValues, customValues, req.user.id);

      res.json({
        success: true,
        updated_count: targetIds.length,
        // Note: these are the entered annual totals, not necessarily each
        // account's resulting balance — accounts with leave already taken
        // this year were adjusted down individually above. The Leave
        // Manage table is re-fetched right after this call, so it always
        // shows each account's real adjusted balance.
        ...fixedValues
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // PUT: set one account's Casual/Sick/Leave-without-Pay balance. Superadmin or
  // can_manage_leave-granted only (requireLeaveManager) — a plain account can
  // never edit even its own row here.
  app.put("/api/leave-balances/:userId", authenticateToken, requireLeaveManager, requireLeaveManagerLayer("edit_balance"), async (req: any, res) => {
    try {
      const { userId } = req.params;
      const casual = Number(req.body?.casual_leave);
      const sick = Number(req.body?.sick_leave);
      const lwp = Number(req.body?.leave_without_pay);
      if ([casual, sick, lwp].some((n) => !Number.isFinite(n) || n < 0)) {
        return res.status(400).json({ error: "Leave balances must be non-negative numbers." });
      }

      const target: any = await queryDB(`SELECT id, role FROM users u WHERE u.id = ? AND ${LEAVE_PEOPLE("u")}`, [userId]);
      if (target.length === 0) {
        const any: any = await queryDB("SELECT id FROM users WHERE id = ?", [userId]);
        if (!any.length) return res.status(404).json({ error: "User not found" });
        return res.status(400).json({ error: "Leave balances apply to a Superadmin only when they have an Employee record." });
      }

      // Same already-spent-this-year adjustment as "Set Balance in Bulk"
      // above — see getUsedThisYear for why.
      const used = await getUsedThisYear(Number(userId));
      const adjCasual = Math.max(0, casual - used.casual);
      const adjSick = Math.max(0, sick - used.sick);
      const adjLwp = Math.max(0, lwp - used.without_pay);

      const existing: any = await queryDB("SELECT id FROM leave_balances WHERE user_id = ?", [userId]);
      if (existing.length > 0) {
        await queryDB(
          "UPDATE leave_balances SET casual_leave = ?, sick_leave = ?, leave_without_pay = ? WHERE user_id = ?",
          [adjCasual, adjSick, adjLwp, userId]
        );
      } else {
        await queryDB(
          "INSERT INTO leave_balances (user_id, casual_leave, sick_leave, leave_without_pay) VALUES (?, ?, ?, ?)",
          [userId, adjCasual, adjSick, adjLwp]
        );
      }

      res.json({ success: true, user_id: Number(userId), casual_leave: adjCasual, sick_leave: adjSick, leave_without_pay: adjLwp });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Gate for Self Service -> Leave Application (the Reliever picker and the
  // actual submit route below) — an account needs can_view_leave_application
  // (Superadmin implicit) before it can open/use the New Leave Application
  // flow at all, same on/off pattern as requireLeaveManager. NOT applied to
  // GET /api/leave-applications/mine — that route is also shared by
  // LeaveSummaryCard/LeaveReviewPage (gated separately by
  // can_view_leave_summary), so gating it here would wrongly hide those too.
  const requireLeaveApplicationAccess = async (req: any, res: any, next: any) => {
    if (!req.user) return res.status(401).json({ error: "Access token required" });
    if (req.user.role === "superadmin") return next();
    try {
      const rows: any = await queryDB("SELECT * FROM users WHERE id = ?", [req.user.id]);
      if (rows.length > 0 && !!Number(rows[0].can_view_leave_application)) return next();
      return res.status(403).json({ error: "You don't have access to Leave Application. Ask your Superadmin to grant it." });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  // Self Service -> Leave Application
  // GET: every Admin/Superadmin account, for the New Leave Application modal's
  // Approver picker. Any authenticated account can call this (unlike
  // GET /api/users, which is Admin-only) since a plain User still needs to pick
  // someone to route their application to.
  app.get("/api/leave-applications/approvers", authenticateToken, async (req: any, res) => {
    try {
      const approvers = await queryDB("SELECT id, name FROM users WHERE role IN ('admin','superadmin') ORDER BY name ASC");
      res.json(approvers);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Reliever picker (NewLeaveApplicationModal) — unlike the old Approver
  // picker above, a Reliever can be ANY account (role='user' included, same
  // "role permissiveness" as a Template step's approvers), just never the
  // applicant themselves.
  app.get("/api/leave-applications/relievers", authenticateToken, requireLeaveApplicationAccess, async (req: any, res) => {
    try {
      const relievers = await queryDB("SELECT id, name FROM users WHERE id != ? ORDER BY name ASC", [req.user.id]);
      res.json(await attachPersonInfo(queryDB, relievers));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET: the current account's own submitted Leave Applications, newest first,
  // with the Approver's name attached — see LeaveReviewPage.tsx. For legacy
  // rows (approver_id set, pre-Part-5) that's the applicant's own pick, same
  // as always; for new Template-driven rows (approver_id NULL) it's instead
  // whoever the Dynamic Approval Engine currently has it waiting on (Part 3's
  // getCurrentStepApprovers), so the applicant can still see who to nudge.
  app.get("/api/leave-applications/mine", authenticateToken, async (req: any, res) => {
    try {
      const rows = await queryDB(
        `SELECT la.*, u.name AS approver_name, rv.name AS reliever_name, fb.name AS filed_by_name
         FROM leave_applications la
         LEFT JOIN users u ON u.id = la.approver_id
         LEFT JOIN users rv ON rv.id = la.reliever_id
         LEFT JOIN users fb ON fb.id = la.filed_by
         WHERE la.user_id = ? ORDER BY la.created_at DESC`,
        [req.user.id]
      );
      const leaveTypeLabelFor = await buildLeaveTypeLabelResolver();
      let approvalByLeaveId = new Map<number, any>();
      if (rows.length > 0) {
        // requested_by, not an IN (source_id...) list — queryDB uses
        // dbPool.execute() (prepared statements), which does NOT expand an
        // array into an IN (?) list the way dbPool.query() would.
        // By the applications' own ids, not requested_by: a leave HR filed for
        // this person (or imported) has someone else as requested_by, and its
        // approver used to show blank here (29 Nov 2026). Newest request per
        // application wins.
        const ids = rows.map((r: any) => Number(r.id));
        const approvalRequests = await queryDB(
          `SELECT * FROM approval_requests WHERE source_type = 'leave_application' AND source_id IN (${ids.map(() => "?").join(",")}) ORDER BY id ASC`,
          ids
        );
        approvalByLeaveId = new Map(approvalRequests.map((ar: any) => [Number(ar.source_id), ar]));
      }
      // Who approved/rejected each finished one — shown as "Decided By".
      const deciderIds: number[] = Array.from(new Set<number>(rows.flatMap((r: any) => [Number(r.decided_by), Number(r.cancelled_by)]).filter((id: number) => id > 0)));
      const deciderNames = new Map<number, string>();
      for (const id of deciderIds) {
        const u: any = await queryDB("SELECT id, name FROM users WHERE id = ?", [id]);
        if (u.length > 0) deciderNames.set(id, u[0].name);
      }
      // Medical files (names only) and whether one can still be added.
      const filesOf = new Map<number, { id: number; name: string }[]>();
      const fileRows: any[] =
        (await queryDB(
          "SELECT f.id, f.leave_application_id, f.file_name FROM leave_application_files f JOIN leave_applications la ON la.id = f.leave_application_id WHERE la.user_id = ? ORDER BY f.id",
          [req.user.id]
        ).catch(() => [])) || [];
      for (const f of fileRows) filesOf.set(Number(f.leave_application_id), [...(filesOf.get(Number(f.leave_application_id)) || []), { id: Number(f.id), name: String(f.file_name) }]);
      const fileModes = new Map<string, MedicalFileMode>();
      for (const t of new Set<string>(rows.map((r: any) => String(r.leave_type)))) fileModes.set(t, (await getLeavePolicy(t)).medical_file_mode);
      const enriched = await Promise.all(
        rows.map(async (r: any) => {
          const ar = approvalByLeaveId.get(Number(r.id));
          let currentApproverName = r.approver_name;
          let currentStep: number | null = null;
          let totalSteps: number | null = null;
          let noApprover = false;
          let stuck = false;
          if (ar) {
            totalSteps = Number(ar.total_steps);
            currentStep = Number(ar.current_step);
            if (ar.status === "pending") {
              const approvers = await getCurrentStepApprovers(ar);
              currentApproverName = approvers.length > 0 ? approvers.map((a) => a.user_name || `User #${a.user_id}`).join(" or ") : null;
              // No Supervisor and no Template yet — the page says so.
              noApprover = Number(ar.awaiting_approver) === 1;
              // On a Layer with nobody active on it — the page says so
              // instead of a blank (HR must add someone to the Layer).
              stuck = !noApprover && approvers.length === 0;
            }
          }
          // Still with the Reliever (no approval request yet): name them, the
          // way the Leave admin list does, instead of a blank (29 Nov 2026).
          if (!ar && r.status === "pending" && r.reliever_status === "pending" && r.reliever_name) {
            currentApproverName = `${r.reliever_name} (Reliever)`;
          }
          return {
            ...r,
            day_count: Number(r.day_count),
            is_continuous: !!Number(r.is_continuous),
            is_prefix: !!Number(r.is_prefix),
            is_suffix: !!Number(r.is_suffix),
            is_half_day: !!Number(r.is_half_day),
            include_extra_work_dates: !!Number(r.include_extra_work_dates),
            is_foreign_leave: !!Number(r.is_foreign_leave),
            approver_name: currentApproverName,
            current_step: currentStep,
            total_steps: totalSteps,
            no_approver: noApprover,
            stuck,
            reliever_name: r.reliever_name || null,
            decided_by_name: deciderNames.get(Number(r.decided_by)) || null,
            cancelled_by_name: deciderNames.get(Number(r.cancelled_by)) || null,
            medical_files: filesOf.get(Number(r.id)) || [],
            medical_file_later: !!Number(r.medical_file_later),
            medical_file_can_add: mayAddMedicalFile(r, fileModes.get(String(r.leave_type)) || "off") && (filesOf.get(Number(r.id))?.length || 0) < MAX_LEAVE_FILES,
            leave_type_label: leaveTypeLabelFor(r.leave_type)
          };
        })
      );
      res.json(enriched);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST: submit a new Leave Application. Recomputes day_count server-side from
  // start_date/end_date/is_half_day (never trusts the client's number), then
  // immediately deducts it from the account's leave_balances row for the
  // matching column — casual/sick/without_pay -> casual_leave/sick_leave/
  // leave_without_pay — refusing the whole request if that would go negative.
  // Dynamic Approval Engine (Part 5) — the applicant no longer picks their own
  // Approver here (that field is gone from the request body entirely); this is
  // instead routed through the submitting Employee's assigned Template for
  // request_type 'leave' (Part 3's createTemplateApprovalRequest), falling
  // back to that request_type's default, and to a straight auto-approve if
  // neither exists. Old, already-pending applications from before this change
  // (which DO have an approver_id) are untouched and keep working exactly as
  // before via POST /api/leave-applications/:id/decision below.
  // Another application of this account (waiting or approved) covering any
  // of start..end. Two single-day half days may share a date (morning and
  // afternoon). With beforeId, only applications made before that one.
  const overlappingLeave = async (userId: number, start: string, end: string, halfDay: boolean, beforeId?: number) => {
    const rows: any[] = await queryDB(
      `SELECT id, start_date, end_date, is_half_day FROM leave_applications
        WHERE user_id = ? AND status IN ('pending', 'approved') AND start_date <= ? AND end_date >= ?${beforeId ? " AND id < ?" : ""}
        ORDER BY id`,
      beforeId ? [userId, end, start, beforeId] : [userId, end, start]
    );
    const day = (v: any) => (v instanceof Date ? v.toLocaleDateString("en-CA") : String(v).slice(0, 10));
    const singleHalf = halfDay && start === end;
    const halves = rows.filter((r) => !!Number(r.is_half_day) && day(r.start_date) === day(r.end_date) && day(r.start_date) === start);
    if (singleHalf && halves.length === rows.length && halves.length < 2) return null;
    return rows[0] ? { start: day(rows[0].start_date), end: day(rows[0].end_date) } : null;
  };
  const overlapMessage = (c: { start: string; end: string }) =>
    `You already have a leave application for ${c.start === c.end ? c.start : `${c.start} to ${c.end}`} that is waiting or approved. Choose other dates, or withdraw that one first (while it is waiting).`;

  // Withdraw: the applicant takes back their OWN application while it is
  // still waiting (Reliever or any Approval Layer — not once the last Layer
  // approved) and before its first day. Nothing is deleted: status
  // 'withdrawn', who / when / why in cancelled_by / cancelled_at /
  // cancel_reason. The days go back (not Leave Without Pay — nothing was
  // taken), the approval request leaves every queue ('cancelled', with a
  // "withdrawn" step in its trail) and whoever it was waiting on is told.
  // byHr: Leave on Behalf — HR withdraws one HR filed (the employee can't).
  async function withdrawLeaveApplication(id: number, actor: { id: number; name: string }, reason: string, byHr = false) {
    const a: any = (((await queryDB("SELECT * FROM leave_applications WHERE id = ?", [id])) as any[]) || [])[0];
    if (!a) return { status: 404, error: "Leave Application not found" };
    if (byHr) {
      if (!a.filed_by) return { status: 403, error: "Only a leave filed through Leave on Behalf can be withdrawn here." };
    } else {
      if (Number(a.user_id) !== Number(actor.id)) return { status: 403, error: "Only the person who applied can withdraw it." };
      if (a.filed_by) return { status: 403, error: "HR filed this leave for you — ask HR to withdraw it." };
    }
    if (a.status !== "pending") {
      return { status: 400, error: a.status === "approved" ? "This leave is already approved — it can't be changed now." : `This leave is already ${a.status}.` };
    }
    if (String(a.start_date).slice(0, 10) < dhakaToday()) return { status: 400, error: "The leave's date has passed — it can't be withdrawn now." };
    const reqs: any[] = (await queryDB("SELECT * FROM approval_requests WHERE source_type = 'leave_application' AND source_id = ? AND status = 'pending'", [id])) || [];
    const waiting = new Set<number>();
    for (const r of reqs) for (const p of await getCurrentStepApprovers(r).catch(() => [])) waiting.add(Number(p.user_id));
    if (a.reliever_status === "pending" && a.reliever_id) waiting.add(Number(a.reliever_id));
    // One wins: two clicks, or an approver acting at the same moment.
    const upd: any = await queryDB(
      "UPDATE leave_applications SET status = 'withdrawn', cancelled_by = ?, cancelled_at = NOW(), cancel_reason = ? WHERE id = ? AND status = 'pending'",
      [actor.id, reason, id]
    );
    if (typeof upd?.affectedRows === "number" && upd.affectedRows === 0) return { status: 409, error: "Someone acted on this leave a moment ago — reload to see what happened." };
    await leaveYearLedger.giveBack(a);
    for (const r of reqs) {
      let trail: any[] = [];
      try {
        trail = JSON.parse(r.actions_json || "[]");
      } catch {
        trail = [];
      }
      trail.push({ step_order: Number(r.current_step), approver_id: actor.id, approver_name: actor.name, action: "withdrawn", remarks: reason, acted_at: new Date().toISOString() });
      await queryDB("UPDATE approval_requests SET status = 'cancelled', actions_json = ? WHERE id = ? AND status = 'pending'", [JSON.stringify(trail), r.id]);
    }
    const label = await getLeaveTypeLabel(a.leave_type);
    const s1 = String(a.start_date).slice(0, 10);
    const e1 = String(a.end_date).slice(0, 10);
    const days = s1 === e1 ? s1 : `${s1} to ${e1}`;
    const whose = byHr ? `${(((await queryDB("SELECT name FROM users WHERE id = ?", [Number(a.user_id)])) as any[]) || [])[0]?.name || "an employee"}'s` : "their";
    for (const uid of waiting) {
      if (uid === Number(actor.id)) continue;
      await createAlert(queryDB, {
        userId: uid,
        type: "leave_application",
        title: "Leave Application Withdrawn",
        message: `${actor.name}${byHr ? " (HR)" : ""} withdrew ${whose} ${label} Leave (${days}, ${Number(a.day_count)} day${Number(a.day_count) === 1 ? "" : "s"}). Reason: ${reason}. Nothing for you to do.`,
        relatedType: "leave_application",
        relatedId: id
      }).catch(() => {});
    }
    return { status: 200, refunded: a.leave_type !== "without_pay" ? Number(a.day_count) : 0 };
  }

  const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

  // GET: what a Leave Application for these dates would take off the
  // CALLER'S OWN balance, under the Leave Type's policy — so the form shows
  // the same Day Count the submit below will deduct (weekends and holidays
  // left out when the policy says so). Same gate as submitting.
  app.get("/api/leave-applications/day-count", authenticateToken, requireLeaveApplicationAccess, async (req: any, res) => {
    try {
      const leaveType = String(req.query.leave_type || "");
      const start = String(req.query.start_date || "");
      const end = String(req.query.end_date || "");
      if (!(await isValidLeaveType(leaveType))) return res.status(400).json({ error: "Select a valid Leave Type." });
      if (!DATE_ONLY_RE.test(start) || !DATE_ONLY_RE.test(end) || end < start) return res.status(400).json({ error: "Pick a Start and End Date." });
      const policy = await getLeavePolicy(leaveType);
      const halfDay = String(req.query.is_half_day || "") === "1";
      const { dayCount, offDays } = await leaveDayCount(queryDB, Number(req.user.id), start, end, halfDay, policy.count_off_days);
      res.json({ day_count: dayCount, count_off_days: policy.count_off_days, off_days: offDays, ...(await leaveYearsOf(Number(req.user.id), leaveType, start, end, dayCount)) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The Leave Year(s) these dates come off, what is left there, and why it can't be sent (if so).
  async function leaveYearsOf(userId: number, leaveType: string, start: string, end: string, dayCount: number) {
    if (leaveType === "without_pay" || dayCount <= 0) return { years: [], problem: null };
    const parts = await leaveYearLedger.split({ user_id: userId, leave_type: leaveType, start_date: start, end_date: end, day_count: dayCount });
    const now = await currentLeaveYear();
    return {
      years: parts.map((p) => ({ label: p.label, start: p.start, end: p.end, days: p.days, left: p.source === "none" ? null : p.left, when: p.label < now.label ? "past" : p.label > now.label ? "coming" : "now" })),
      problem: leaveYearLedger.shortage(parts)
    };
  }

  // One leave application, for the employee themselves (POST
  // /api/leave-applications) or filed by HR for them (Leave on Behalf,
  // POST /api/leave-behalf): the same Leave Policy, balance, overlap and
  // approval rules either way. behalf: who filed it, the employee's letter,
  // and — for "Record approved" — who signed the letter.
  type LeaveBehalf = { by: { id: number; name: string }; letter: { name: string; mime: string; buffer: Buffer } | null; approvedBy: { id: number; name: string } | null };
  async function submitLeaveApplication(applicant: { id: number; name: string }, body: any, behalf: LeaveBehalf | null): Promise<{ status: number; json: any }> {
    const reply = (status: number, json: any) => ({ status, json });
    {
      const {
        leave_type, start_date, end_date, is_continuous, is_prefix, is_suffix,
        is_half_day, include_extra_work_dates, is_foreign_leave, purpose, reliever_id
      } = body || {};
      // "Apply again" after a Withdraw: the new one points at the old one —
      // only the applicant's own withdrawn application.
      let replacesId: number | null = null;
      if (!behalf && Number(body?.replaces_id) > 0) {
        const old: any = (((await queryDB("SELECT id FROM leave_applications WHERE id = ? AND user_id = ? AND status = 'withdrawn'", [Number(body.replaces_id), applicant.id])) as any[]) || [])[0];
        replacesId = old ? Number(old.id) : null;
      }

      if (typeof leave_type !== "string" || !(await isValidLeaveType(leave_type))) {
        return reply(400, { error: "Select a valid Leave Type." });
      }
      if (!start_date || !end_date || String(end_date) < String(start_date)) {
        return reply(400, { error: "Start Date and End Date are required, and End Date can't be before Start Date." });
      }
      const trimmedPurpose = typeof purpose === "string" ? purpose.trim() : "";
      if (!trimmedPurpose) return reply(400, { error: "Purpose is required." });

      // Per-Leave-Category Policy (Leave Manage -> "Leave Policies") — every
      // rule below is enforced here, server-side, never just hidden/validated
      // in the form, since a tampered client request must not be able to skip
      // it either.
      const policy = await getLeavePolicy(leave_type);

      // Advance notice: Start Date must be at least N calendar days from today.
      if (policy.min_advance_notice_days > 0) {
        const todayRows: any = await queryDB("SELECT CURDATE() AS today");
        const todayStr = String(todayRows[0].today).slice(0, 10);
        const today = new Date(`${todayStr}T00:00:00`);
        const start = new Date(`${start_date}T00:00:00`);
        const noticeDays = Math.round((start.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
        if (noticeDays < policy.min_advance_notice_days) {
          return reply(400, {
            error: `This Leave Type must be applied at least ${policy.min_advance_notice_days} day${policy.min_advance_notice_days === 1 ? "" : "s"} before the Start Date.`
          });
        }
      }

      // Sick Leave, and a backdated application (Start Date before today),
      // never need a Reliever — nothing to hand over for a day already gone
      // or an illness that wasn't planned. Any reliever_id sent is ignored.
      const todayRow: any = await queryDB("SELECT CURDATE() AS today");
      const isBackdated = String(start_date) < String(todayRow[0]?.today || "").slice(0, 10);
      let relieverUserId: number | null = null;
      // Filed by HR for someone who doesn't use the app: no Reliever step
      // (nobody to hand over to through the app).
      if (!behalf && policy.reliever_required && leave_type !== "sick" && !isBackdated) {
        relieverUserId = Number(reliever_id);
        if (!relieverUserId || !Number.isFinite(relieverUserId)) {
          return reply(400, { error: "Select a Reliever." });
        }
        if (relieverUserId === Number(applicant.id)) {
          return reply(400, { error: "You can't select yourself as Reliever." });
        }
        const relieverRows: any = await queryDB("SELECT id, name FROM users WHERE id = ?", [relieverUserId]);
        if (relieverRows.length === 0) {
          return reply(400, { error: "Selected Reliever not found." });
        }
      }

      // Days between start/end, inclusive of both ends — every calendar day,
      // or only working days when this Leave Type's policy leaves weekends
      // and holidays out (leaveDayCount.ts). Half Day trims 0.5 off (floored
      // at 0.5). Computed here, never taken from the client, so a tampered
      // request can't change what gets deducted.
      if (!DATE_ONLY_RE.test(String(start_date)) || !DATE_ONLY_RE.test(String(end_date))) {
        return reply(400, { error: "Start Date and End Date must be dates (YYYY-MM-DD)." });
      }
      const { dayCount } = await leaveDayCount(queryDB, Number(applicant.id), String(start_date), String(end_date), !!is_half_day, policy.count_off_days);
      if (dayCount <= 0) {
        return reply(400, {
          error: policy.count_off_days ? "Day Count must be greater than 0." : "Every day you picked is a weekend or holiday, so no leave is needed for them."
        });
      }

      // Joiner & Probation rules: a Leave Type set to "none" during Probation can't be applied for.
      if (policy.probation_mode === "none") {
        const jb: any = await queryDB("SELECT job_base FROM all_employees WHERE user_id = ? LIMIT 1", [applicant.id]);
        if (isProbation(jb[0])) return reply(400, { error: `${await getLeaveTypeLabel(leave_type)} isn't available during Probation.` });
      }
      // Leave rules: who may use this Leave Type (gender, months of service).
      if (policy.gender !== "any" || policy.min_service_months > 0) {
        const empRows: any = await queryDB("SELECT gender, joining_date FROM all_employees WHERE user_id = ? LIMIT 1", [applicant.id]);
        const problem = eligibilityProblem(policy, await getLeaveTypeLabel(leave_type), empRows[0], String(start_date));
        if (problem) return reply(400, { error: problem });
      }

      if (policy.max_consecutive_days !== null && dayCount > policy.max_consecutive_days) {
        return reply(400, {
          error: `This Leave Type allows at most ${policy.max_consecutive_days} consecutive day${policy.max_consecutive_days === 1 ? "" : "s"} per application.`
        });
      }

      // Medical certificate / prescription, when this Leave Type asks for one.
      // HR's Leave on Behalf has its own letter instead.
      let medicalFiles: LeaveFile[] = [];
      let medicalLater = false;
      if (!behalf && policy.medical_file_mode !== "off") {
        const parsed = parseLeaveFiles(body?.medical_files);
        if (parsed.error) return reply(400, { error: parsed.error });
        medicalFiles = parsed.files;
        if (medicalFiles.length === 0 && medicalFileNeeded(policy, dayCount)) {
          medicalLater = policy.medical_file_allow_later && body?.medical_file_later === true;
          if (!medicalLater) {
            const n = policy.medical_file_min_days;
            return reply(400, {
              code: "MEDICAL_FILE_NEEDED",
              error: `${(await getLeaveTypeLabel(leave_type)).replace(/\s*leave$/i, "")} Leave of ${n} day${n === 1 ? "" : "s"} or more needs a medical certificate or prescription. Add it in the Leave Application form${policy.medical_file_allow_later ? `, or tick "I'll add it later" there` : ""}.`
            });
          }
        }
      }

      // Leave-Without-Pay style rule: only once Casual AND Sick are both 0.
      if (policy.require_paid_leave_exhausted) {
        const [casualBalance, sickBalance] = await Promise.all([
          // In the Leave Year of these dates, not today's.
          leaveYearLedger.leftOn(applicant.id, "casual", String(start_date), String(end_date)),
          leaveYearLedger.leftOn(applicant.id, "sick", String(start_date), String(end_date))
        ]);
        if (casualBalance > 0 || sickBalance > 0) {
          return reply(400, { error: "You must exhaust your Casual Leave and Sick Leave balances before applying for this Leave Type." });
        }
      }

      // Not on a day already covered by another application that is waiting
      // or approved.
      const clash = await overlappingLeave(applicant.id, String(start_date), String(end_date), !!is_half_day);
      if (clash) return reply(409, { error: overlapMessage(clash) });

      // Leave Without Pay has no limit: no balance to check or take days from
      // (before 6 Dec 2026 a 0 Without Pay balance refused it).
      const unlimited = leave_type === "without_pay";
      // Each day comes off the Leave Year it falls in (leaveYearLedger.ts).
      // Checked and taken in one step: of several applications sent at once,
      // only as many as the balance covers get through.
      const asked = { user_id: applicant.id, leave_type, start_date, end_date, day_count: dayCount };
      const taken = unlimited ? { parts: [], error: null } : await leaveYearLedger.take(asked);
      if (taken.error) {
        // Taken by an application for the same days sent at the same moment?
        const sameDays = await overlappingLeave(applicant.id, String(start_date), String(end_date), !!is_half_day);
        if (sameDays) return reply(409, { error: overlapMessage(sameDays) });
        return reply(400, { error: taken.error });
      }

      const result: any = await queryDB(
        `INSERT INTO leave_applications
          (user_id, leave_type, start_date, end_date, day_count, is_continuous, is_prefix, is_suffix, is_half_day, include_extra_work_dates, is_foreign_leave, purpose, approver_id, status, apply_date, reliever_id, reliever_status, replaces_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'pending', CURDATE(), ?, ?, ?)`,
        [
          applicant.id, leave_type, start_date, end_date, dayCount,
          !!is_continuous, !!is_prefix, !!is_suffix, !!is_half_day, !!include_extra_work_dates, !!is_foreign_leave,
          trimmedPurpose, relieverUserId, relieverUserId ? "pending" : null, replacesId
        ]
      );
      // Two applications for the same days sent at the same moment both pass
      // the check above; the later one is taken back here.
      const raced = await overlappingLeave(applicant.id, String(start_date), String(end_date), !!is_half_day, Number(result.insertId));
      if (raced) {
        await queryDB("DELETE FROM leave_applications WHERE id = ?", [result.insertId]);
        await leaveYearLedger.undo(asked, taken.parts);
        return reply(409, { error: overlapMessage(raced) });
      }
      await leaveYearLedger.record(Number(result.insertId), taken.parts);
      if (await leaveYearLedger.overbooked(asked, Number(result.insertId), taken.parts)) {
        await queryDB("DELETE FROM leave_applications WHERE id = ?", [result.insertId]);
        await leaveYearLedger.undo(asked, taken.parts);
        return reply(409, { error: "Another application took those days a moment ago, and the coming Leave Year has not enough left." });
      }

      // Before the approval starts, so approvers never see it without its file.
      if (medicalFiles.length || medicalLater) {
        try {
          if (medicalLater) await queryDB("UPDATE leave_applications SET medical_file_later = 1 WHERE id = ?", [result.insertId]);
          await saveLeaveFiles(queryDB, Number(result.insertId), applicant.id, medicalFiles);
        } catch (err: any) {
          await queryDB("DELETE FROM leave_applications WHERE id = ?", [result.insertId]);
          await leaveYearLedger.undo(asked, taken.parts);
          console.warn("⚠️ Leave Application's medical file could not be saved: " + err.message);
          return reply(500, { error: "The file could not be saved, so the application was not sent. Try again." });
        }
      }

      if (behalf) {
        await queryDB("UPDATE leave_applications SET filed_by = ? WHERE id = ?", [behalf.by.id, result.insertId]);
        if (behalf.letter) {
          await queryDB(
            "INSERT INTO leave_application_letters (leave_application_id, file_name, file_mimetype, file_data, uploaded_by) VALUES (?, ?, ?, ?, ?)",
            [result.insertId, behalf.letter.name, behalf.letter.mime, behalf.letter.buffer, behalf.by.id]
          );
        }
      }

      if (behalf?.approvedBy) {
        // The letter already carries the approval: recorded as approved at
        // once, no approval steps.
        await finalizeLeaveApplicationApproval(
          result.insertId,
          behalf.approvedBy.id,
          `Recorded as approved by ${behalf.by.name} (HR, Leave on Behalf) from the employee's letter, signed by ${behalf.approvedBy.name}.`
        );
      } else if (relieverUserId) {
        // Reliever workflow — the request sits waiting on the picked Reliever
        // first; the Dynamic Approval Engine (createTemplateApprovalRequest)
        // only gets invoked once that Reliever Approves — see
        // approveLeaveApplicationReliever / POST
        // /api/leave-applications/:id/reliever-decision below.
        await createAlert(queryDB, {
          userId: relieverUserId,
          type: "leave_approval",
          title: "You've Been Selected as Reliever",
          message: `${applicant.name} selected you as Reliever for their Leave Application (${start_date} to ${end_date}). Please review it.`,
          relatedType: "leave_application",
          relatedId: result.insertId
        });
      } else {
        // This Leave Type's policy doesn't require a Reliever — skip straight
        // to the Dynamic Approval Engine, exactly what approveLeaveApplicationReliever
        // does once a real Reliever approves.
        const { autoApproved } = await createTemplateApprovalRequest("leave", "leave_application", result.insertId, applicant.id);
        if (autoApproved) {
          await finalizeLeaveApplicationApproval(result.insertId, null, "Auto-approved (no Approval Template configured for Leave, and no Reliever required for this Leave Type).");
        } else {
          await notifyLeaveFirstApprovers(result.insertId);
        }
      }

      return reply(200, { success: true, id: result.insertId, day_count: dayCount });
    }
  }

  app.post("/api/leave-applications", authenticateToken, requireLeaveApplicationAccess, async (req: any, res) => {
    try {
      const r = await submitLeaveApplication({ id: Number(req.user.id), name: req.user.name }, req.body, null);
      res.status(r.status).json(r.json);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The applicant's own application, for its medical files.
  const ownLeave = async (req: any) =>
    (((await queryDB("SELECT id, user_id, leave_type, start_date, end_date, status, medical_file_later FROM leave_applications WHERE id = ? AND user_id = ?", [Number(req.params.id), Number(req.user.id)])) as any[]) || [])[0] || null;
  // Add one after sending: while it waits and the Leave Type asks for a file,
  // or whenever it was sent with "I'll add it later" (also once approved).
  const mayAddMedicalFile = (a: any, mode: MedicalFileMode) => (a.status === "pending" && mode !== "off") || (["pending", "approved"].includes(a.status) && !!Number(a.medical_file_later));

  app.post("/api/leave-applications/:id/medical-files", authenticateToken, async (req: any, res) => {
    try {
      const a = await ownLeave(req);
      if (!a) return res.status(404).json({ error: "Leave Application not found" });
      if (!mayAddMedicalFile(a, (await getLeavePolicy(a.leave_type)).medical_file_mode)) return res.status(400).json({ error: "A file can't be added to this leave now." });
      const had = Number((((await queryDB("SELECT COUNT(*) AS n FROM leave_application_files WHERE leave_application_id = ?", [a.id])) as any[]) || [])[0]?.n || 0);
      const { files, error } = parseLeaveFiles(req.body?.medical_files, had);
      if (error) return res.status(400).json({ error });
      if (!files.length) return res.status(400).json({ error: "Choose a file first." });
      await saveLeaveFiles(queryDB, Number(a.id), Number(req.user.id), files);
      // Whoever it waits on now is told — the file may be what they wait for.
      if (a.status === "pending") {
        const reqs: any[] = (await queryDB("SELECT * FROM approval_requests WHERE source_type = 'leave_application' AND source_id = ? AND status = 'pending'", [a.id])) || [];
        const label = await getLeaveTypeLabel(a.leave_type);
        const waiting = new Set<number>();
        for (const r of reqs) for (const p of await getCurrentStepApprovers(r).catch(() => [])) waiting.add(Number(p.user_id));
        for (const uid of waiting) {
          await createAlert(queryDB, {
            userId: uid,
            type: "leave_approval",
            title: "Medical File Added",
            message: `${req.user.name} added a medical file to their ${label} Leave (${String(a.start_date).slice(0, 10)} to ${String(a.end_date).slice(0, 10)}).`,
            relatedType: "leave_application",
            relatedId: Number(a.id)
          }).catch(() => {});
        }
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The applicant opens their own file (approvers: /api/approval-details/file).
  app.get("/api/leave-applications/:id/medical-files/:fileId", authenticateToken, async (req: any, res) => {
    try {
      const a = await ownLeave(req);
      const f: any = a && (((await queryDB("SELECT file_name, file_mimetype, file_data FROM leave_application_files WHERE id = ? AND leave_application_id = ?", [Number(req.params.fileId), a.id])) as any[]) || [])[0];
      if (!f) return res.status(404).json({ error: "File not found." });
      res.setHeader("Content-Type", f.file_mimetype);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(f.file_name)}"`);
      res.setHeader("Cache-Control", "private, no-store");
      res.send(Buffer.isBuffer(f.file_data) ? f.file_data : Buffer.from(f.file_data));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The applicant withdraws their own waiting application (reason required).
  app.post("/api/leave-applications/:id/withdraw", authenticateToken, async (req: any, res) => {
    try {
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 1000) : "";
      if (reason.length < 3) return res.status(400).json({ error: "Write why you are withdrawing it." });
      const r = await withdrawLeaveApplication(Number(req.params.id), { id: Number(req.user.id), name: req.user.name }, reason);
      if (r.status !== 200) return res.status(r.status).json({ error: r.error });
      res.json({ success: true, refunded: r.refunded });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST: the picked Reliever Approves or Rejects — must happen BEFORE the
  // request can move into the Dynamic Approval Engine at all (see the design
  // note above POST /api/leave-applications). Only the reliever_id on this
  // specific application, or a Superadmin (override, same pattern as every
  // other decision route here), may act — and only once, while
  // reliever_status is still 'pending'.
  app.post("/api/leave-applications/:id/reliever-decision", authenticateToken, async (req: any, res) => {
    try {
      const { action, remarks } = req.body || {};
      if (action !== "approved" && action !== "rejected") {
        return res.status(400).json({ error: "action must be 'approved' or 'rejected'." });
      }
      const trimmedRemarks = typeof remarks === "string" ? remarks.trim().slice(0, 1000) || null : null;
      if (action === "rejected" && !trimmedRemarks) {
        return res.status(400).json({ error: "Please give a reason so the applicant understands why." });
      }

      const rows: any = await queryDB("SELECT * FROM leave_applications WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Leave Application not found" });
      const application = rows[0];
      if (application.reliever_id === null) {
        return res.status(400).json({ error: "This Leave Application has no Reliever assigned." });
      }
      if (req.user.role !== "superadmin" && Number(application.reliever_id) !== Number(req.user.id)) {
        return res.status(403).json({ error: "Only the Reliever picked on this Leave Application can act on it." });
      }
      if (application.reliever_status !== "pending") {
        return res.status(400).json({ error: "You've already reviewed this Leave Application." });
      }
      if (application.status !== "pending") {
        return res.status(400).json({ error: "This Leave Application has already been reviewed." });
      }

      if (action === "approved") {
        await approveLeaveApplicationReliever(Number(req.params.id), req.user.id, trimmedRemarks);
      } else {
        await rejectLeaveApplicationReliever(Number(req.params.id), req.user.id, trimmedRemarks);
      }

      res.json({ success: true, reliever_status: action });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET: every Leave Application any Admin/Superadmin needs to review — a
  // Superadmin sees all of them, a plain Admin only sees the ones where THEY
  // were picked as the Approver. Self Service -> Leave Approvals.
  app.get("/api/leave-applications", authenticateToken, async (req: any, res) => {
    try {
      if (req.user.role !== "admin" && req.user.role !== "superadmin") {
        return res.status(403).json({ error: "Admin access required" });
      }
      const [applications, users, approvalRequests] = await Promise.all([
        queryDB("SELECT * FROM leave_applications ORDER BY created_at DESC"),
        queryDB("SELECT id, name, role FROM users"),
        // Dynamic Approval Engine (Part 5) — same enrichment
        // GET /api/leave-applications/mine does for the applicant's own view,
        // so this Admin-facing list can also show who a Template-routed
        // application (approver_id NULL) is currently waiting on, instead of
        // a blank Approver column.
        queryDB("SELECT * FROM approval_requests WHERE source_type = 'leave_application'")
      ]);
      const userMap = new Map<number, any>(users.map((u: any) => [Number(u.id), u]));
      const approvalByLeaveId = new Map<number, any>(approvalRequests.map((ar: any) => [Number(ar.source_id), ar]));
      const leaveTypeLabelFor = await buildLeaveTypeLabelResolver();
      const visible = req.user.role === "superadmin"
        ? applications
        : applications.filter((a: any) => Number(a.approver_id) === Number(req.user.id));

      const enriched = await Promise.all(
        visible.map(async (a: any) => {
          const ar = approvalByLeaveId.get(Number(a.id));
          let approverName = userMap.get(Number(a.approver_id))?.name || null;
          let currentStep: number | null = null;
          let totalSteps: number | null = null;
          if (ar) {
            totalSteps = Number(ar.total_steps);
            currentStep = Number(ar.current_step);
            if (ar.status === "pending") {
              const approvers = await getCurrentStepApprovers(ar);
              approverName = approvers.length > 0 ? approvers.map((x: any) => x.user_name || `User #${x.user_id}`).join(" or ") : null;
            }
          }
          // Still with the Reliever (no approval request yet) — name them,
          // so the list says who it's waiting on instead of a blank Approver.
          if (!approverName && a.status === "pending" && a.reliever_status === "pending" && a.reliever_id) {
            const relieverName = userMap.get(Number(a.reliever_id))?.name;
            if (relieverName) approverName = `${relieverName} (Reliever)`;
          }
          // Passed its first Approval Layer (the Department Supervisor
          // auto-layer when the applicant's Department has one configured,
          // otherwise the Template's own first Layer) — true once current_step
          // has moved past step 1, or the whole chain is already fully
          // 'approved' (a superset of "passed step 1"). Used by the Admin
          // Dashboard's On Leave Today/Tomorrow counts and Leave Calendar so
          // an application already cleared by the first reviewer shows as a
          // real Leave instead of staying "Pending" for however many more
          // Layers are left above it — see AdminDashboard.tsx.
          const supervisorLayerApproved =
            a.status === "approved" || (!!ar && ar.status === "pending" && currentStep != null && currentStep > 1);
          return {
            ...a,
            day_count: Number(a.day_count),
            is_continuous: !!Number(a.is_continuous),
            is_prefix: !!Number(a.is_prefix),
            is_suffix: !!Number(a.is_suffix),
            is_half_day: !!Number(a.is_half_day),
            include_extra_work_dates: !!Number(a.include_extra_work_dates),
            is_foreign_leave: !!Number(a.is_foreign_leave),
            user_name: userMap.get(Number(a.user_id))?.name || "(account removed)",
            approver_name: approverName,
            decided_by_name: a.decided_by ? (userMap.get(Number(a.decided_by))?.name || null) : null,
            current_step: currentStep,
            total_steps: totalSteps,
            supervisor_layer_approved: supervisorLayerApproved,
            reliever_name: a.reliever_id ? (userMap.get(Number(a.reliever_id))?.name || null) : null,
            reliever_status: a.reliever_status || null,
            leave_type_label: leaveTypeLabelFor(a.leave_type)
          };
        })
      );
      res.json(enriched);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Monthly Leave Application report (Admin Panel -> Users -> Module Access ->
  // "Monthly Leave Application"). Gated by its own 'leave_applications'
  // module — separate from can_manage_leave (Leave Manage/Leave Balances,
  // above) and from the old approver-based GET /api/leave-applications /
  // "Leave Approvals" page — so a Superadmin can grant just "see every Leave
  // Application" (optionally narrowed to one or more Departments) to an Admin
  // OR a plain User account, without also handing them Approve/Reject power
  // or a Leave-balance-editing role. requireAdmin here also lets a plain
  // 'user' role through once they hold ANY module (same convention every
  // other Admin Panel tab uses), so this module works for role 'user' too,
  // exactly as the example in the spec asks for.
  //
  // Distinct Department list for this report's Department filter dropdown —
  // same plain-text `department` mirror column (all_employees.department)
  // GET /api/attendance/report/departments already reads, kept in sync with
  // the structured Department by resolveEmployeeDepartment. A Superadmin, or
  // an Admin/User with no scope rows at all (see getLeaveApplicationDeptScope),
  // sees every real Department; a scoped account's dropdown only ever offers
  // the Department(s) they've actually been granted.
  app.get("/api/leave-applications/report/departments", authenticateToken, requireAdmin, requireModule("leave_applications"), async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT DISTINCT department FROM all_employees WHERE user_id IS NOT NULL AND department IS NOT NULL AND department <> ''");
      let departmentsList = rows.map((r: any) => r.department).sort((a: string, b: string) => a.localeCompare(b));

      if (req.user.role !== "superadmin") {
        const scope = await getLeaveApplicationDeptScope(req.user.id);
        if (scope) {
          const allowed = new Set(scope);
          departmentsList = departmentsList.filter((d: string) => allowed.has(d));
        }
      }

      res.json(departmentsList);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET: every submitted Leave Application (every applicant, every status),
  // each enriched with the applicant's Department — unlike GET
  // /api/leave-applications above, visibility here is driven ENTIRELY by the
  // Department scope, never by who the Approver is. A Superadmin, or an
  // Admin/User with no scope rows at all, sees every application; a scoped
  // account only ever sees applications from accounts whose linked Employee
  // Directory row (all_employees.user_id) has a Department they've been
  // granted. An applicant with no linked Employee row (so no Department at
  // all) is only ever visible to an unrestricted (unscoped) viewer — a
  // scoped account can't accidentally see them just because they're
  // "uncategorized". An optional ?department= filter narrows further (or is
  // rejected 403 if it names a Department outside the caller's own scope,
  // same convention GET /api/attendance/report/monthly uses).
  app.get("/api/leave-applications/report", authenticateToken, requireAdmin, requireModule("leave_applications"), async (req: any, res) => {
    try {
      const requestedDepartment = req.query.department ? String(req.query.department).trim() : null;

      const deptScope = req.user.role === "superadmin" ? null : await getLeaveApplicationDeptScope(req.user.id);
      if (deptScope && requestedDepartment && !deptScope.includes(requestedDepartment)) {
        return res.status(403).json({ error: "You don't have access to this Department's Leave Applications." });
      }

      // ?since=YYYY-MM-DD: only applications still running on/after that day,
      // plus every pending one (the Admin Dashboard reads it this way).
      const since = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.since || "")) ? String(req.query.since) : null;
      const [applications, users, employees, approvalRequests] = await Promise.all([
        since
          ? queryDB("SELECT * FROM leave_applications WHERE end_date >= ? OR status = 'pending' ORDER BY created_at DESC", [since])
          : queryDB("SELECT * FROM leave_applications ORDER BY created_at DESC"),
        queryDB("SELECT id, name, role FROM users"),
        queryDB("SELECT user_id, department FROM all_employees WHERE user_id IS NOT NULL"),
        queryDB("SELECT * FROM approval_requests WHERE source_type = 'leave_application'")
      ]);
      const userMap = new Map<number, any>(users.map((u: any) => [Number(u.id), u]));
      const departmentByUserId = new Map<number, string>();
      for (const e of employees) {
        if (e.user_id != null && e.department) departmentByUserId.set(Number(e.user_id), e.department);
      }
      const approvalByLeaveId = new Map<number, any>(approvalRequests.map((ar: any) => [Number(ar.source_id), ar]));
      const leaveTypeLabelFor = await buildLeaveTypeLabelResolver();

      const visible = applications.filter((a: any) => {
        const dept = departmentByUserId.get(Number(a.user_id)) || null;
        if (requestedDepartment) return dept === requestedDepartment;
        if (!deptScope) return true;
        return !!dept && deptScope.includes(dept);
      });

      // ?slim=1: only what the Admin Dashboard draws (who, which days, status, whether it
      // cleared its first Approval Layer) — no approver look-ups or the other columns.
      if (String(req.query.slim || "") === "1") {
        return res.json(
          visible.map((a: any) => {
            const ar = approvalByLeaveId.get(Number(a.id));
            const step = ar ? Number(ar.current_step) : null;
            return {
              id: a.id,
              user_id: a.user_id,
              user_name: userMap.get(Number(a.user_id))?.name || "(account removed)",
              leave_type: a.leave_type,
              leave_type_label: leaveTypeLabelFor(a.leave_type),
              start_date: a.start_date,
              end_date: a.end_date,
              day_count: Number(a.day_count),
              status: a.status,
              supervisor_layer_approved: a.status === "approved" || (!!ar && ar.status === "pending" && step != null && step > 1)
            };
          })
        );
      }

      // ?page=&limit=&q= : one page of the list (q = name search) — only that page is
      // enriched (approver look-ups), and the answer is { rows, total, page, limit }.
      const paged = req.query.limit !== undefined;
      const pageLimit = Math.min(200, Math.max(1, Math.floor(Number(req.query.limit)) || 50));
      const pageNo = Math.max(1, Math.floor(Number(req.query.page)) || 1);
      const nameQ = String(req.query.q || "").trim().toLowerCase();
      const matched = paged && nameQ ? visible.filter((a: any) => String(userMap.get(Number(a.user_id))?.name || "(account removed)").toLowerCase().includes(nameQ)) : visible;
      const source = paged ? matched.slice((pageNo - 1) * pageLimit, pageNo * pageLimit) : visible;

      // The name of the Approval Layer a pending application waits at
      // ("Supervisor", "HR"…) — Approval Chain -> the template step's label.
      const stepRows: any[] = await queryDB("SELECT template_id, step_order, approver_type, label FROM approval_template_steps").catch(() => []);
      const stepLabel = new Map<string, string>(
        stepRows.map((st: any) => [`${st.template_id}:${st.step_order}`, String(st.label || st.approver_type || "").trim()])
      );
      const enriched = await Promise.all(
        source.map(async (a: any) => {
          const ar = approvalByLeaveId.get(Number(a.id));
          let approverName = userMap.get(Number(a.approver_id))?.name || null;
          let currentStep: number | null = null;
          let totalSteps: number | null = null;
          if (ar) {
            totalSteps = Number(ar.total_steps);
            currentStep = Number(ar.current_step);
            if (ar.status === "pending") {
              const approvers = await getCurrentStepApprovers(ar);
              approverName = approvers.length > 0 ? approvers.map((x: any) => x.user_name || `User #${x.user_id}`).join(" or ") : null;
            }
          }
          // Still with the Reliever (no approval request yet) — name them,
          // so the list says who it's waiting on instead of a blank Approver.
          if (!approverName && a.status === "pending" && a.reliever_status === "pending" && a.reliever_id) {
            const relieverName = userMap.get(Number(a.reliever_id))?.name;
            if (relieverName) approverName = `${relieverName} (Reliever)`;
          }
          // Passed its first Approval Layer — same signal GET
          // /api/leave-applications computes, see that route's comment. The
          // Admin Dashboard (a module-gated account can see it too, unlike
          // GET /api/leave-applications above which is real-role-only) reads
          // this report as its data source specifically so a granted account
          // gets the same On Leave Today/Tomorrow/Leave Calendar figures a
          // Superadmin sees.
          const supervisorLayerApproved =
            a.status === "approved" || (!!ar && ar.status === "pending" && currentStep != null && currentStep > 1);
          return {
            ...a,
            day_count: Number(a.day_count),
            is_continuous: !!Number(a.is_continuous),
            is_prefix: !!Number(a.is_prefix),
            is_suffix: !!Number(a.is_suffix),
            is_half_day: !!Number(a.is_half_day),
            include_extra_work_dates: !!Number(a.include_extra_work_dates),
            is_foreign_leave: !!Number(a.is_foreign_leave),
            user_name: userMap.get(Number(a.user_id))?.name || "(account removed)",
            department: departmentByUserId.get(Number(a.user_id)) || null,
            cancelled_by_name: a.cancelled_by ? userMap.get(Number(a.cancelled_by))?.name || null : null,
            approver_name: approverName,
            decided_by_name: a.decided_by ? (userMap.get(Number(a.decided_by))?.name || null) : null,
            current_step: currentStep,
            total_steps: totalSteps,
            // An auto-supervisor step (supervisor_step_user_id) is step 1 and
            // shifts the template's steps by one — same as getCurrentStepApprovers.
            current_step_label:
              ar && ar.status === "pending"
                ? ar.supervisor_step_user_id && Number(ar.current_step) === 1
                  ? "Supervisor"
                  : ar.head_step_user_id && Number(ar.current_step) === (ar.supervisor_step_user_id ? 2 : 1)
                    ? "Head of Department"
                    : stepLabel.get(`${ar.template_id}:${Number(ar.current_step) - (ar.supervisor_step_user_id ? 1 : 0) - (ar.head_step_user_id ? 1 : 0)}`) || null
                : null,
            supervisor_layer_approved: supervisorLayerApproved,
            reliever_name: a.reliever_id ? (userMap.get(Number(a.reliever_id))?.name || null) : null,
            reliever_status: a.reliever_status || null,
            leave_type_label: leaveTypeLabelFor(a.leave_type)
          };
        })
      );
      res.json(paged ? { rows: enriched, total: matched.length, page: pageNo, limit: pageLimit } : enriched);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST: Approve or Reject a pending Leave Application submitted the OLD way
  // (applicant picked their own Approver — approver_id is set). Kept working
  // exactly as before, UNCHANGED, purely so any application already 'pending'
  // from before Part 5 shipped doesn't get stranded (Part 5's own migration
  // promise: never break an in-flight request). Only the Approver the account
  // picked when applying, or any Superadmin (override), may act — and only
  // while it's still 'pending'. Approve just flips the status (day_count was
  // already deducted at submission time, so nothing else to do). Reject gives
  // the day_count back to the account's leave_balances row for that Leave
  // Type, since it was never actually taken.
  //
  // NEW applications (submitted after Part 5) have approver_id NULL and are
  // routed through the Dynamic Approval Engine instead — decide those via
  // POST /api/approvals/:id/act (Admin Panel queue) or POST
  // /api/my-approvals/:id/act (personal queue), not this route.
  app.post("/api/leave-applications/:id/decision", authenticateToken, async (req: any, res) => {
    try {
      if (req.user.role !== "admin" && req.user.role !== "superadmin") {
        return res.status(403).json({ error: "Admin access required" });
      }
      const { remarks } = req.body || {};
      // "approved"/"rejected" is what the Approve Application queue sends.
      const action = req.body?.action === "approved" ? "approve" : req.body?.action === "rejected" ? "reject" : req.body?.action;
      if (action !== "approve" && action !== "reject") {
        return res.status(400).json({ error: "action must be 'approve' or 'reject'" });
      }
      const trimmedRemarks = typeof remarks === "string" ? remarks.trim().slice(0, 1000) : null;
      if (action === "reject" && !trimmedRemarks) {
        return res.status(400).json({ error: "Please give a reason so the account understands why." });
      }

      const rows: any = await queryDB("SELECT * FROM leave_applications WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Leave Application not found" });
      const application = rows[0];
      if (application.status !== "pending") {
        return res.status(400).json({ error: "This Leave Application has already been reviewed." });
      }
      if (application.approver_id === null) {
        return res.status(400).json({
          error: "This Leave Application is routed through the Approval Workflow \u2014 use the Approvals queue (or your Pending Approvals on the Dashboard) instead."
        });
      }
      if (req.user.role !== "superadmin" && Number(application.approver_id) !== Number(req.user.id)) {
        return res.status(403).json({ error: "Only the Approver picked on this Leave Application can act on it." });
      }

      // Back to the Leave Year(s) they came off (leaveYearLedger.ts).
      if (action === "reject") await leaveYearLedger.giveBack(application);

      await queryDB(
        "UPDATE leave_applications SET status = ?, remarks = ?, decided_by = ?, decided_at = NOW() WHERE id = ?",
        [action === "approve" ? "approved" : "rejected", trimmedRemarks, req.user.id, req.params.id]
      );

      // Notify the applicant via their Alerts bell (web + mobile, same
      // component). First alert type wired up — more modules to follow later.
      const leaveTypeLabel = await getLeaveTypeLabel(application.leave_type);
      await createAlert(queryDB, {
        userId: application.user_id,
        type: "leave_application",
        title: action === "approve" ? "Leave Application Approved" : "Leave Application Rejected",
        message:
          action === "approve"
            ? `Your ${leaveTypeLabel} Leave (${application.start_date} to ${application.end_date}) has been approved.`
            : `Your ${leaveTypeLabel} Leave (${application.start_date} to ${application.end_date}) was rejected.${
                trimmedRemarks ? ` Reason: ${trimmedRemarks}` : ""
              }`,
        relatedType: "leave_application",
        relatedId: application.id
      });

      res.json({ success: true, status: action === "approve" ? "approved" : "rejected" });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Leave Manage -> "Year Settings". GET is Leave-Manager-only (unlike
  // leave-categories/leave-policies above, nothing outside Leave Manage
  // itself needs this).
  app.get("/api/leave-year-settings", authenticateToken, requireLeaveManager, async (req: any, res) => {
    try {
      const rows: any = await queryDB("SELECT * FROM leave_year_settings WHERE id = ?", [activeGroupId()]);
      const r = rows[0];
      res.json({
        close_month_day: r?.close_month_day || "12-31",
        start_month_day: r?.start_month_day || "01-01",
        auto_rollover: !!Number(r?.auto_rollover || 0),
        last_rollover_year: r?.last_rollover_year ?? null
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // PUT: close_month_day is required; start_month_day is optional — if
  // omitted, it's auto-suggested as the very next day after close_month_day
  // (the same suggestion the frontend already shows before saving, computed
  // again here so a client that skips it still gets a sane value).
  app.put("/api/leave-year-settings", authenticateToken, requireLeaveManager, requireLeaveManagerLayer("year_settings"), async (req: any, res) => {
    try {
      const body = req.body || {};
      const closeMonthDay = normalizeMonthDay(body.close_month_day);
      if (!closeMonthDay) return res.status(400).json({ error: "Year Close Date must be a valid date (MM-DD)." });
      const startMonthDay =
        body.start_month_day !== undefined && body.start_month_day !== null && String(body.start_month_day).trim() !== ""
          ? normalizeMonthDay(body.start_month_day)
          : dayAfterMonthDay(closeMonthDay);
      if (!startMonthDay) return res.status(400).json({ error: "Year Start Date must be a valid date (MM-DD)." });
      const autoRollover = !!body.auto_rollover;

      await queryDB(
        `INSERT INTO leave_year_settings (close_month_day, start_month_day, auto_rollover, updated_by, id) VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE close_month_day = VALUES(close_month_day), start_month_day = VALUES(start_month_day),
           auto_rollover = VALUES(auto_rollover), updated_by = VALUES(updated_by)`,
        [closeMonthDay, startMonthDay, autoRollover, req.user.id, activeGroupId()]
      );

      const rows: any = await queryDB("SELECT * FROM leave_year_settings WHERE id = ?", [activeGroupId()]);
      const r = rows[0];
      res.json({
        close_month_day: r.close_month_day,
        start_month_day: r.start_month_day,
        auto_rollover: !!Number(r.auto_rollover),
        last_rollover_year: r.last_rollover_year ?? null
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Leave Manage -> "Leave Balance Workflows". GET returns every workflow
  // (General first) with its per-category items already resolved to labels,
  // plus the distinct Designations found in the Employee Directory (for the
  // "new Designation workflow" picker) — Leave-Manager-only, same reasoning
  // as Year Settings above.
  app.get("/api/leave-balance-workflows", authenticateToken, requireLeaveManager, async (req: any, res) => {
    try {
      const [workflows, items, customCategories, employees] = await Promise.all([
        queryDB("SELECT * FROM leave_balance_workflows"),
        queryDB("SELECT * FROM leave_balance_workflow_items"),
        queryDB("SELECT id, category_key, label FROM leave_categories"),
        queryDB("SELECT DISTINCT designation FROM all_employees WHERE designation IS NOT NULL AND designation <> ''")
      ]);
      const labelByKey = new Map<string, string>([
        ["casual_leave", "Casual Leave"],
        ["sick_leave", "Sick Leave"],
        ["leave_without_pay", "Leave without Pay"]
      ]);
      for (const c of customCategories) labelByKey.set(c.category_key, c.label);

      const sorted = [...workflows].sort((a: any, b: any) => {
        if (a.scope_type === "general" && b.scope_type !== "general") return -1;
        if (a.scope_type !== "general" && b.scope_type === "general") return 1;
        return String(a.name || "").localeCompare(String(b.name || ""));
      });

      res.json({
        workflows: sorted.map((wf: any) => ({
          id: Number(wf.id),
          name: wf.name,
          scope_type: wf.scope_type,
          designation: wf.designation || null,
          is_active: !!Number(wf.is_active),
          items: items
            .filter((it: any) => Number(it.workflow_id) === Number(wf.id))
            .map((it: any) => ({
              category_key: it.category_key,
              label: labelByKey.get(it.category_key) || it.category_key,
              balance_days: Number(it.balance_days)
            }))
        })),
        designations: (employees as any[]).map((e: any) => String(e.designation)).sort((a: string, b: string) => a.localeCompare(b))
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST: create a new Designation-scoped workflow shell (General already
  // exists — seeded once at startup, id=1, never created here). Items are
  // added afterwards via PUT below, same "create the shell, then edit it"
  // flow leave-categories/leave-policies already use.
  app.post("/api/leave-balance-workflows", authenticateToken, requireLeaveManager, requireLeaveManagerLayer("workflow_manage"), async (req: any, res) => {
    try {
      const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 100) : "";
      const designation = typeof req.body?.designation === "string" ? req.body.designation.trim().slice(0, 255) : "";
      if (!name) return res.status(400).json({ error: "Workflow name is required." });
      if (!designation) return res.status(400).json({ error: "Designation is required for a new workflow." });

      const existing: any = await queryDB(
        "SELECT id FROM leave_balance_workflows WHERE scope_type = 'designation' AND LOWER(designation) = LOWER(?)",
        [designation]
      );
      if (existing.length > 0) {
        return res.status(400).json({ error: `A workflow for "${designation}" already exists.` });
      }

      const result: any = await queryDB(
        "INSERT INTO leave_balance_workflows (name, scope_type, designation, is_active, created_by) VALUES (?, 'designation', ?, 1, ?)",
        [name, designation, req.user.id]
      );
      res.json({ id: Number(result.insertId), name, scope_type: "designation", designation, is_active: true, items: [] });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // PUT: rename/toggle a workflow and/or replace its items in one call.
  // General (id=1, scope_type 'general') keeps its name/designation locked —
  // only its items and is_active can change. items, when present, fully
  // REPLACES this workflow's per-category balances (delete-then-insert,
  // simpler and safer than trying to diff against what's already there).
  app.put("/api/leave-balance-workflows/:id", authenticateToken, requireLeaveManager, requireLeaveManagerLayer("workflow_manage"), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const rows: any = await queryDB("SELECT * FROM leave_balance_workflows WHERE id = ?", [id]);
      const workflow = rows[0];
      if (!workflow) return res.status(404).json({ error: "Workflow not found." });

      if (workflow.scope_type !== "general") {
        if (typeof req.body?.name === "string" && req.body.name.trim()) {
          await queryDB("UPDATE leave_balance_workflows SET name = ? WHERE id = ?", [req.body.name.trim().slice(0, 100), id]);
        }
        if (typeof req.body?.designation === "string" && req.body.designation.trim()) {
          const designation = req.body.designation.trim().slice(0, 255);
          const clash: any = await queryDB(
            "SELECT id FROM leave_balance_workflows WHERE scope_type = 'designation' AND LOWER(designation) = LOWER(?) AND id != ?",
            [designation, id]
          );
          if (clash.length > 0) return res.status(400).json({ error: `A workflow for "${designation}" already exists.` });
          await queryDB("UPDATE leave_balance_workflows SET designation = ? WHERE id = ?", [designation, id]);
        }
      }
      if (req.body?.is_active !== undefined) {
        await queryDB("UPDATE leave_balance_workflows SET is_active = ? WHERE id = ?", [req.body.is_active ? 1 : 0, id]);
      }

      if (Array.isArray(req.body?.items)) {
        const items: { category_key: string; balance_days: number }[] = [];
        for (const raw of req.body.items) {
          const categoryKey = typeof raw?.category_key === "string" ? raw.category_key.trim() : "";
          if (!categoryKey) continue;
          const balanceDays = Number(raw?.balance_days);
          if (!Number.isFinite(balanceDays) || balanceDays < 0) {
            return res.status(400).json({ error: "Each Leave Balance Workflow amount must be a non-negative number." });
          }
          items.push({ category_key: categoryKey, balance_days: balanceDays });
        }
        await queryDB("DELETE FROM leave_balance_workflow_items WHERE workflow_id = ?", [id]);
        for (const item of items) {
          await queryDB("INSERT INTO leave_balance_workflow_items (workflow_id, category_key, balance_days) VALUES (?, ?, ?)", [
            id,
            item.category_key,
            item.balance_days
          ]);
        }
      }

      const [updatedRows, updatedItems]: [any, any] = await Promise.all([
        queryDB("SELECT * FROM leave_balance_workflows WHERE id = ?", [id]),
        queryDB("SELECT * FROM leave_balance_workflow_items WHERE workflow_id = ?", [id])
      ]);
      const wf = updatedRows[0];
      res.json({
        id: Number(wf.id),
        name: wf.name,
        scope_type: wf.scope_type,
        designation: wf.designation || null,
        is_active: !!Number(wf.is_active),
        items: updatedItems.map((it: any) => ({ category_key: it.category_key, balance_days: Number(it.balance_days) }))
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // DELETE: Designation-scoped workflows only — General (id=1) can never be
  // removed, it's the always-present fallback every account without a
  // matching Designation workflow still gets.
  app.delete("/api/leave-balance-workflows/:id", authenticateToken, requireLeaveManager, requireLeaveManagerLayer("workflow_manage"), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const rows: any = await queryDB("SELECT * FROM leave_balance_workflows WHERE id = ?", [id]);
      const workflow = rows[0];
      if (!workflow) return res.status(404).json({ error: "Workflow not found." });
      if (workflow.scope_type === "general") return res.status(400).json({ error: "The General workflow can't be deleted." });
      await queryDB("DELETE FROM leave_balance_workflows WHERE id = ?", [id]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST: apply every active Leave Balance Workflow right now (General, then
  // each active Designation workflow) — the same thing the year-end
  // auto-rollover does automatically, triggered by hand. Optional
  // workflow_id applies just that one workflow instead of all of them.
  // Balance snapshots: the list (newest first) and one snapshot's balances,
  // for whoever may see every account's balance in Leave Manage (the same
  // figures, kept from a past moment). Taking one by hand is for whoever may
  // Apply Now (layer workflow_manage), as that is what rewrites everyone's.
  app.get("/api/leave-balance-snapshots", authenticateToken, requireLeaveManager, async (req: any, res) => {
    try {
      const rows: any[] =
        (await queryDB(
          `SELECT s.id, s.leave_year, s.year_start, s.year_end, s.kind, s.note, s.account_count, s.created_at, u.name AS taken_by_name
             FROM leave_balance_snapshots s LEFT JOIN users u ON u.id = s.taken_by
            WHERE s.group_id = ? ORDER BY s.id DESC LIMIT 200`,
          [activeGroupId()]
        )) || [];
      const ymd = (v: any) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null);
      res.json(rows.map((r) => ({ ...r, year_start: ymd(r.year_start), year_end: ymd(r.year_end) })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/leave-balance-snapshots/:id", authenticateToken, requireLeaveManager, async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const head: any[] = (await queryDB("SELECT * FROM leave_balance_snapshots WHERE id = ? AND group_id = ?", [id, activeGroupId()])) || [];
      if (!head.length) return res.status(404).json({ error: "Snapshot not found." });
      const rows: any[] = (await queryDB("SELECT user_id, balance_key, label, balance + booked_next - late_days AS balance, taken_days + late_days AS taken_days FROM leave_balance_snapshot_rows WHERE snapshot_id = ?", [id])) || [];
      const uids = [...new Set(rows.map((r) => Number(r.user_id)))];
      const people = new Map<number, any>();
      if (uids.length) {
        const ph = uids.map(() => "?").join(",");
        const users: any[] = (await queryDB(`SELECT id, name FROM users WHERE id IN (${ph})`, uids)) || [];
        const emps: any[] = (await queryDB(`SELECT user_id, employee_id, designation, department, is_active FROM all_employees WHERE user_id IN (${ph})`, uids)) || [];
        const empBy = new Map<number, any>(emps.map((e) => [Number(e.user_id), e]));
        for (const u of users) {
          const e = empBy.get(Number(u.id));
          people.set(Number(u.id), {
            user_id: Number(u.id),
            name: u.name,
            employee_code: e?.employee_id || "",
            designation: e?.designation || "",
            department: e?.department || "",
            is_active: e ? Number(e.is_active ?? 1) === 1 : true,
            balances: {} as Record<string, number>,
            taken: {} as Record<string, number>
          });
        }
      }
      // Leave Types in a fixed order: Casual, Sick, Without Pay, then the rest.
      const types = new Map<string, string>();
      for (const k of ["casual_leave", "sick_leave", "leave_without_pay"]) types.set(k, "");
      for (const r of rows) {
        if (!types.get(r.balance_key)) types.set(r.balance_key, r.label || r.balance_key);
        const p = people.get(Number(r.user_id));
        if (!p) continue; // the account was deleted since
        p.balances[r.balance_key] = Number(r.balance) || 0;
        p.taken[r.balance_key] = Number(r.taken_days) || 0;
      }
      const ymd = (v: any) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null);
      res.json({
        snapshot: { ...head[0], year_start: ymd(head[0].year_start), year_end: ymd(head[0].year_end) },
        types: [...types.entries()].filter(([, l]) => l).map(([key, label]) => ({ key, label })),
        people: [...people.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)))
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Leave sent after a Leave Year was closed, for dates of that year, that came
  // off the new year (before leaveYearLedger.ts): the list, and putting the
  // picked ones right. Layer fix_leave_year (explicit-only).
  app.get("/api/leave-year-fixes", authenticateToken, requireLeaveManager, requireLeaveManagerLayer("fix_leave_year"), async (_req: any, res) => {
    try {
      const labelFor = await buildLeaveTypeLabelResolver();
      res.json(
        (await leaveYearLedger.wrongYear()).map((x) => ({
          id: Number(x.app.id),
          name: x.app.name,
          employee_code: x.app.employee_code || "",
          designation: x.app.designation || "",
          department: x.app.department || "",
          leave_label: labelFor(x.app.leave_type),
          start_date: String(x.app.start_date).slice(0, 10),
          end_date: String(x.app.end_date).slice(0, 10),
          status: x.app.status,
          days: x.days,
          leave_year: x.year.label,
          left: x.left,
          can: x.can,
          returns_only: x.returns_only,
          rewritten: x.rewritten,
          balance: x.balance
        }))
      );
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post("/api/leave-year-fixes", authenticateToken, requireLeaveManager, requireLeaveManagerLayer("fix_leave_year"), async (req: any, res) => {
    try {
      const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((n: number) => n > 0).slice(0, 500);
      if (!ids.length) return res.status(400).json({ error: "Pick at least one application." });
      res.json(await leaveYearLedger.fixWrongYear(ids));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/leave-balance-snapshots", authenticateToken, requireLeaveManager, requireLeaveManagerLayer("workflow_manage"), async (req: any, res) => {
    try {
      const note = String(req.body?.note || "").trim().slice(0, 255) || null;
      const id = await takeBalanceSnapshot("manual", await currentLeaveYear(), Number(req.user.id) || null, note);
      res.json({ success: true, id });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/leave-balance-workflows/apply", authenticateToken, requireLeaveManager, requireLeaveManagerLayer("workflow_manage"), async (req: any, res) => {
    try {
      const onlyId = req.body?.workflow_id !== undefined && req.body?.workflow_id !== null ? Number(req.body.workflow_id) : undefined;
      // A copy of everyone's balance before Apply Now rewrites it.
      const snapId = await takeBalanceSnapshot("apply_now", await currentLeaveYear(), Number(req.user.id) || null, onlyId !== undefined ? `Workflow #${onlyId} only` : null);
      const appliedCount = await applyAllActiveWorkflows(req.user.id, onlyId);
      // Without the automatic rollover, Apply Now is what starts the year: its booked days are off the balance now.
      if (appliedCount && onlyId === undefined && !(await leaveYearLedger.context()).waiting) await leaveYearLedger.settleNext((await currentLeaveYear()).label);
      if (appliedCount === 0) {
        // Nothing was changed, so the copy taken just before is not needed.
        await queryDB("DELETE FROM leave_balance_snapshots WHERE id = ?", [snapId]).catch(() => {});
        return res.status(400).json({ error: "No matching accounts, or the workflow(s) have no balances set yet." });
      }
      res.json({ success: true, updated_count: appliedCount });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Kick off the year-end auto-rollover check once at startup, then every 6
  // hours — see checkAndRunLeaveYearRollover's own doc comment above.
  // One process only under PM2 cluster mode (jobRunner.ts).
  if (runsBackgroundJobs()) {
    checkAndRunLeaveYearRollover();
    setInterval(checkAndRunLeaveYearRollover, 6 * 60 * 60 * 1000);
    // Monthly accrual (Leave Rules), checked at start and every 6 hours too.
    setTimeout(checkAndRunLeaveAccrual, 30_000);
    setInterval(checkAndRunLeaveAccrual, 6 * 60 * 60 * 1000);
  }

  // ---- Leave on Behalf (Leave Manage) ----------------------------------
  // HR files a leave for an employee who doesn't use the app, from their
  // letter. It is the employee's own application (their balance, their
  // approval chain) with filed_by = the HR account, through
  // submitLeaveApplication — the same rules as the employee's own form.
  // Layers (explicit-only, off until ticked): behalf_apply files and
  // withdraws them; behalf_approve also records one as approved at once when
  // the letter is already signed (the letter is then required, and the
  // signer can be neither the employee nor whoever files it).
  const behalfGate = [authenticateToken, requireLeaveManager, requireLeaveManagerLayer("behalf_apply")];
  const MAX_LETTER_BYTES = 5 * 1024 * 1024;
  async function mayRecordApproved(user: any): Promise<boolean> {
    if (user?.role === "superadmin") return true;
    const rows: any[] = (await queryDB("SELECT layer_key FROM admin_module_permission_layers WHERE user_id = ? AND module_key = 'leave_manage'", [Number(user.id)]).catch(() => [])) || [];
    return rows.some((r) => r.layer_key === "behalf_approve");
  }
  // The employee, only from the people this account can see (company scope).
  async function behalfEmployee(userId: number): Promise<{ id: number; name: string } | null> {
    if (!(userId > 0)) return null;
    const rows: any[] = (await queryDB("SELECT u.id, u.name FROM users u JOIN all_employees e ON e.user_id = u.id WHERE u.id = ? LIMIT 1", [userId])) || [];
    return rows[0] ? { id: Number(rows[0].id), name: String(rows[0].name) } : null;
  }
  async function behalfLeaveTypes(): Promise<{ key: string; label: string }[]> {
    const cats: any[] = (await queryDB("SELECT category_key, label FROM leave_categories ORDER BY label")) || [];
    return [
      { key: "casual", label: "Casual Leave" },
      { key: "sick", label: "Sick Leave" },
      ...cats.map((c) => ({ key: String(c.category_key), label: String(c.label) })),
      { key: "without_pay", label: "Leave Without Pay" }
    ];
  }

  app.get("/api/leave-behalf/options", ...behalfGate, async (req: any, res) => {
    try {
      const people: any[] =
        (await queryDB(
          `SELECT u.id AS user_id, u.name, e.employee_id AS employee_code, e.designation, e.department, e.is_active
             FROM users u JOIN all_employees e ON e.user_id = u.id
            ORDER BY u.name`
        )) || [];
      res.json({
        people: people.map((p) => ({ user_id: Number(p.user_id), name: p.name, employee_code: p.employee_code || "", designation: p.designation || "", department: p.department || "", active: Number(p.is_active ?? 1) === 1 })),
        types: await behalfLeaveTypes(),
        can_record_approved: await mayRecordApproved(req.user)
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The picked employee's balance per Leave Type and how many wait.
  app.get("/api/leave-behalf/employee/:userId", ...behalfGate, async (req: any, res) => {
    try {
      const emp = await behalfEmployee(Number(req.params.userId));
      if (!emp) return res.status(404).json({ error: "Employee not found." });
      const types = await behalfLeaveTypes();
      const balances: { key: string; label: string; balance: number | null }[] = [];
      for (const t of types) balances.push({ key: t.key, label: t.label, balance: t.key === "without_pay" ? null : await getLeaveTypeBalance(emp.id, t.key) });
      const w: any[] = (await queryDB("SELECT COUNT(*) AS n FROM leave_applications WHERE user_id = ? AND status = 'pending'", [emp.id])) || [];
      res.json({ user_id: emp.id, name: emp.name, balances, waiting: Number(w[0]?.n || 0) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/leave-behalf/day-count", ...behalfGate, async (req: any, res) => {
    try {
      const emp = await behalfEmployee(Number(req.query.user_id));
      if (!emp) return res.status(404).json({ error: "Employee not found." });
      const leaveType = String(req.query.leave_type || "");
      const start = String(req.query.start_date || "");
      const end = String(req.query.end_date || "");
      if (!(await isValidLeaveType(leaveType))) return res.status(400).json({ error: "Select a valid Leave Type." });
      if (!DATE_ONLY_RE.test(start) || !DATE_ONLY_RE.test(end) || end < start) return res.status(400).json({ error: "Pick a Start and End Date." });
      const policy = await getLeavePolicy(leaveType);
      const { dayCount } = await leaveDayCount(queryDB, emp.id, start, end, String(req.query.is_half_day || "") === "1", policy.count_off_days);
      res.json({ day_count: dayCount, ...(await leaveYearsOf(emp.id, leaveType, start, end, dayCount)) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/leave-behalf", ...behalfGate, async (req: any, res) => {
    try {
      const b = req.body || {};
      const me = { id: Number(req.user.id), name: String(req.user.name || "HR") };
      const emp = await behalfEmployee(Number(b.user_id));
      if (!emp) return res.status(400).json({ error: "Select the employee." });
      if (emp.id === me.id) return res.status(400).json({ error: "Apply for your own leave from My Leave." });

      let letter: LeaveBehalf["letter"] = null;
      if (b.letter && typeof b.letter.file_base64 === "string" && b.letter.file_base64) {
        const mime = String(b.letter.file_mimetype || "").toLowerCase();
        if (!(mime.startsWith("image/") || mime === "application/pdf")) return res.status(400).json({ error: "The letter must be a photo or a PDF." });
        const buffer = Buffer.from(String(b.letter.file_base64).replace(/^data:[^,]*,/, ""), "base64");
        if (!buffer.length) return res.status(400).json({ error: "The letter file is empty." });
        if (buffer.length > MAX_LETTER_BYTES) return res.status(400).json({ error: "The letter must be 5MB or smaller." });
        letter = { name: String(b.letter.file_name || "letter").slice(0, 255), mime, buffer };
      }

      let approvedBy: LeaveBehalf["approvedBy"] = null;
      if (b.mode === "approved") {
        if (!(await mayRecordApproved(req.user))) return res.status(403).json({ error: "You may send it for approval, but not record it as approved." });
        if (!letter) return res.status(400).json({ error: "Attach the signed letter to record it as approved." });
        const signerId = Number(b.approved_by);
        if (!(signerId > 0)) return res.status(400).json({ error: "Select who signed the letter." });
        if (signerId === me.id) return res.status(400).json({ error: "You can't be the one who approved it — pick who signed the letter." });
        if (signerId === emp.id) return res.status(400).json({ error: "The employee can't approve their own leave." });
        const sr: any[] = (await queryDB("SELECT id, name FROM users WHERE id = ?", [signerId])) || [];
        if (!sr[0]) return res.status(400).json({ error: "The approver was not found." });
        approvedBy = { id: signerId, name: String(sr[0].name) };
      }

      // Only the form's own fields go through.
      const body = {
        leave_type: b.leave_type,
        start_date: b.start_date,
        end_date: b.end_date,
        is_half_day: !!b.is_half_day,
        purpose: b.purpose
      };
      const r = await submitLeaveApplication(emp, body, { by: me, letter, approvedBy });
      res.status(r.status).json(r.json);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Everything filed through Leave on Behalf (newest first).
  app.get("/api/leave-behalf", ...behalfGate, async (_req: any, res) => {
    try {
      const rows: any[] =
        (await queryDB(
          `SELECT la.id, la.user_id, la.leave_type, la.start_date, la.end_date, la.day_count, la.is_half_day, la.purpose, la.status, la.created_at,
                  la.filed_by, la.decided_by, la.remarks, la.cancel_reason,
                  u.name, e.employee_id AS employee_code, e.designation, e.department,
                  fb.name AS filed_by_name, db.name AS decided_by_name,
                  (SELECT COUNT(*) FROM leave_application_letters l WHERE l.leave_application_id = la.id) AS has_letter
             FROM leave_applications la
             JOIN users u ON u.id = la.user_id
             LEFT JOIN all_employees e ON e.user_id = la.user_id
             LEFT JOIN users fb ON fb.id = la.filed_by
             LEFT JOIN users db ON db.id = la.decided_by
            WHERE la.filed_by IS NOT NULL
            ORDER BY la.id DESC LIMIT 500`
        )) || [];
      const labelOf = await buildLeaveTypeLabelResolver();
      const ymd = (v: any) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null);
      const out = [];
      for (const r of rows) {
        let waiting: string[] = [];
        if (r.status === "pending") {
          const ar: any[] = (await queryDB("SELECT * FROM approval_requests WHERE source_type = 'leave_application' AND source_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1", [r.id])) || [];
          if (ar[0]) waiting = (await getCurrentStepApprovers(ar[0]).catch(() => [])).map((p) => String(p.user_name || "")).filter(Boolean);
        }
        out.push({
          id: Number(r.id),
          user_id: Number(r.user_id),
          name: r.name,
          employee_code: r.employee_code || "",
          designation: r.designation || "",
          department: r.department || "",
          leave_type: r.leave_type,
          leave_label: labelOf(String(r.leave_type)),
          start_date: ymd(r.start_date),
          end_date: ymd(r.end_date),
          day_count: Number(r.day_count),
          purpose: r.purpose,
          status: r.status,
          created_at: r.created_at,
          filed_by: Number(r.filed_by),
          filed_by_name: r.filed_by_name || "",
          decided_by_name: r.decided_by_name || "",
          remarks: r.remarks || "",
          cancel_reason: r.cancel_reason || "",
          has_letter: Number(r.has_letter) > 0,
          waiting_on: waiting
        });
      }
      res.json(out);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/leave-behalf/:id/letter", ...behalfGate, async (req: any, res) => {
    try {
      const rows: any[] =
        (await queryDB(
          `SELECT l.file_name, l.file_mimetype, l.file_data FROM leave_application_letters l
             JOIN leave_applications la ON la.id = l.leave_application_id
            WHERE l.leave_application_id = ? AND la.filed_by IS NOT NULL`,
          [Number(req.params.id)]
        )) || [];
      const f = rows[0];
      if (!f) return res.status(404).json({ error: "No letter." });
      const buffer: Buffer = Buffer.isBuffer(f.file_data) ? f.file_data : Buffer.from(f.file_data);
      res.setHeader("Content-Type", f.file_mimetype || "application/octet-stream");
      res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(f.file_name || "letter")}"`);
      res.setHeader("Cache-Control", "private, no-store");
      res.send(buffer);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/leave-behalf/:id/withdraw", ...behalfGate, async (req: any, res) => {
    try {
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 1000) : "";
      if (reason.length < 3) return res.status(400).json({ error: "Write why it is being withdrawn." });
      // Only one this account can see (company scope).
      const seen: any[] = (await queryDB("SELECT la.id FROM leave_applications la JOIN all_employees e ON e.user_id = la.user_id WHERE la.id = ? LIMIT 1", [Number(req.params.id)])) || [];
      if (!seen[0]) return res.status(404).json({ error: "Leave Application not found" });
      const r = await withdrawLeaveApplication(Number(req.params.id), { id: Number(req.user.id), name: req.user.name }, reason, true);
      if (r.status !== 200) return res.status(r.status).json({ error: r.error });
      res.json({ success: true, refunded: r.refunded });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Leave Manage -> Reports (LeaveReportRoutes.ts).
  // Admin Dashboard -> Pending Leave Application (PendingLeaveRoutes.ts).
  registerPendingLeaveRoutes(app, { authenticateToken, requireAdmin, requireModule, queryDB, getLeaveApplicationDeptScope, getApprovalChain, buildLeaveTypeLabelResolver });
  registerLeaveReportRoutes(app, { authenticateToken, queryDB, requireLeaveManager, requireLeaveManagerLayer, getCurrentStepApprovers, currentLeaveYear, leaveYearStartMd, leaveYearWindow });

  return { ensureDefaultLeaveBalances };
}