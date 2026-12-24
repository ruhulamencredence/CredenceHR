/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Payroll Module (Self Service -> Payroll / Admin Panel -> Payroll) — split
// into its own file from day one (same reasoning as
// BillClaimRoutes.ts, AttendanceRoutes.ts, LeaveRoutes.ts, etc. —
// keeps server.ts from growing further) and registered from inside
// startServer() via registerPayrollRoutes(), reusing that request's
// authenticateToken/requireAdmin/queryDB/requireModule rather than a second
// Express app or DB connection.
//
// Data model (see payroll_schema.sql / ensurePayrollSchema below):
//   salary_structures  — one row per (employee, effective_date). An
//                         employee's "current" structure is always resolved
//                         as the most recent row on or before the date in
//                         question — never overwritten in place — so past
//                         payroll runs keep referring to the numbers that
//                         were actually in effect at the time.
//   employee_advances  — company loans/advances recovered in fixed monthly
//                         installments; paid_amount accumulates every time a
//                         payroll run that deducted this advance is marked
//                         Paid, and status flips to 'completed' once
//                         paid_amount reaches total_amount.
//   payrolls           — one processed row per (employee, month_year),
//                         enforced by a UNIQUE KEY so generating twice for
//                         the same employee/month is refused, not duplicated.
//
// employee_id everywhere below points at all_employees(id) — the Employee
// Directory roster (Admin Panel -> Employees) — NOT users(id). Payroll
// covers the whole company roster, most of whom never get a login account,
// so all_employees is the correct anchor the same way employee_supervisors
// already uses it.
//
// Permission-gated behind the 'payroll' Admin Panel module throughout — a
// Superadmin always has access, anyone else needs it explicitly granted
// (Admin Panel -> Users -> Module Access), exactly like every other module.

import { isMonth, loanCutFor, logLoanEvent } from "./LoanPlan";
import { loadRunSplits, splitAmounts, syncPaymentSplits } from "./PayrollPaymentSplit";
import { tellAccounts } from "./LoanRequestRoutes";
import type { Express } from "express";
import { createAlert } from "./Alerts";
import { applyAttendanceRule, applySubmittedDays, loadAttendanceRules, markRunDraftDone } from "./PayrollRunDrafts";
import { finalizeAdvanceRequest, rejectAdvanceRequest } from "./LoanRequestRoutes";
import { monthLocked, lockedMessage, settlePaidPayroll, batchFor } from "./PayrollApprovalRoutes";
import { getHolidayMap, getHolidayMapsByGroup, getEmployeeBranchTypeMap, getEmployeeBranchTypeByEmployeeId, HolidayAppliesTo } from "./holidayRoutes";
import { loadRoster, lateThresholds, nightShiftCheckIn } from "./RosterRoutes";
import { loadSiteEntries } from "./SiteAttendanceRoutes";
import { activeCompanyId } from "./companyContext";
import { isMailerConfigured, sendMail } from "./mailer";
import { computePayLines, savePayLines, loadPayLines } from "./PayrollItemsRoutes";
import { payableOt } from "./OvertimeRoutes";
import { setLateMarksProvider, type LateMarks } from "./lateMarks";

interface PayrollRouteDeps {
  authenticateToken: any;
  requireAdmin: any;
  queryDB: (sql: string, params?: any[]) => Promise<any>;
  // Same requireModule(moduleKey) factory every other Admin Panel module
  // uses (server.ts) — a Superadmin always passes; an Admin/User needs the
  // 'payroll' key granted via Admin Panel -> Users -> Module Access.
  requireModule: (moduleKey: "payroll" | "attendance_reports") => any;
  // Payroll's permission layers (server.ts PAYROLL_LAYER_KEYS) — used for
  // the salary month setting, which needs "salary_month" ticked.
  requireModuleLayer: (moduleKey: "payroll", layer: "salary_month" | "salary_hold" | "audit_approve" | "accounts_pay" | "access_log" | "loans_manage" | "bonus_manage" | "payroll_calculate") => any;
  hasModuleLayer: (user: any, moduleKey: "payroll" | "attendance_reports" | "break_time", layer: "salary_month" | "salary_hold" | "audit_approve" | "accounts_pay" | "access_log" | "late_list" | "dept_summary" | "custom_report" | "hrd_review" | "read" | "payroll_calculate" | "bonus_manage" | "salary_amounts") => Promise<boolean>;
  // The Monthly Attendance Report's per-person month (AttendanceRoutes.ts) —
  // the Department Summary adds it up so both always agree.
  computeMonthlyReport: (user: any, query: any) => Promise<any>;
  // Attendance Reports' Department-wise scope (null = every Department).
  getAttendanceReportDeptScope: (userId: number) => Promise<string[] | null>;
  // The account's granted Admin Panel modules — the Dashboard calendar lets
  // an 'attendance_reports' holder open their own Department's calendars.
  getAdminModules: (userId: number) => Promise<string[]>;
}

// Self-healing migration — same pattern as ensureHolidayCalendarSchema in
// holidayRoutes.ts: CREATE TABLE IF NOT EXISTS means a normal server restart
// is enough to pick this up on an already-running database, no manual SQL
// required. Called from server.ts's ensureSchemaMigrations() alongside every
// other table.
export async function ensurePayrollSchema(dbPool: any): Promise<void> {
  if (!dbPool) return;
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS salary_structures (
        id INT AUTO_INCREMENT PRIMARY KEY,
        employee_id INT NOT NULL,
        basic_salary DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
        house_rent DECIMAL(10, 2) DEFAULT 0.00,
        medical_allowance DECIMAL(10, 2) DEFAULT 0.00,
        conveyance_allowance DECIMAL(10, 2) DEFAULT 0.00,
        other_allowance DECIMAL(10, 2) DEFAULT 0.00,
        gross_salary DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
        tax_deduction DECIMAL(10, 2) DEFAULT 0.00,
        pf_deduction DECIMAL(10, 2) DEFAULT 0.00,
        effective_date DATE NOT NULL,
        created_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (employee_id) REFERENCES all_employees(id) ON DELETE CASCADE,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
        INDEX idx_salary_structures_employee_date (employee_id, effective_date)
      )
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS employee_advances (
        id INT AUTO_INCREMENT PRIMARY KEY,
        employee_id INT NOT NULL,
        total_amount DECIMAL(10, 2) NOT NULL,
        monthly_installment DECIMAL(10, 2) NOT NULL,
        paid_amount DECIMAL(10, 2) DEFAULT 0.00,
        reason VARCHAR(255) NULL,
        status ENUM('active', 'completed') DEFAULT 'active',
        created_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (employee_id) REFERENCES all_employees(id) ON DELETE CASCADE,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS payrolls (
        id INT AUTO_INCREMENT PRIMARY KEY,
        employee_id INT NOT NULL,
        month_year VARCHAR(7) NOT NULL,
        total_working_days INT NOT NULL,
        present_days INT NOT NULL DEFAULT 0,
        absent_days INT NOT NULL DEFAULT 0,
        leave_days INT NOT NULL DEFAULT 0,
        lwp_days INT NOT NULL DEFAULT 0,
        overtime_hours DECIMAL(5, 2) DEFAULT 0.00,
        basic_amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
        allowances_total DECIMAL(10, 2) DEFAULT 0.00,
        overtime_amount DECIMAL(10, 2) DEFAULT 0.00,
        bonus_amount DECIMAL(10, 2) DEFAULT 0.00,
        gross_earned DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
        absent_deduction DECIMAL(10, 2) DEFAULT 0.00,
        tax_deduction DECIMAL(10, 2) DEFAULT 0.00,
        pf_deduction DECIMAL(10, 2) DEFAULT 0.00,
        advance_deduction DECIMAL(10, 2) DEFAULT 0.00,
        other_deduction DECIMAL(10, 2) DEFAULT 0.00,
        total_deduction DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
        net_salary DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
        payment_status ENUM('unpaid', 'processed', 'paid') DEFAULT 'unpaid',
        payment_method VARCHAR(50) DEFAULT 'Bank Transfer',
        remarks TEXT NULL,
        generated_by INT NULL,
        paid_by INT NULL,
        paid_at TIMESTAMP NULL DEFAULT NULL,
        processed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (employee_id) REFERENCES all_employees(id) ON DELETE CASCADE,
        FOREIGN KEY (generated_by) REFERENCES users(id) ON DELETE SET NULL,
        FOREIGN KEY (paid_by) REFERENCES users(id) ON DELETE SET NULL,
        UNIQUE KEY unique_employee_month (employee_id, month_year)
      )
    `);
    // Snapshot of the employee's Payment (Bank/MFS split) accounts AT THE
    // MOMENT a payroll row was generated — a copy of the relevant
    // employee_payment_accounts rows plus each one's actual disbursed amount
    // for this run (net_salary * percentage / 100), never a live reference.
    // Same "snapshot at creation time" convention as payrolls.basic_amount
    // etc. themselves: if the employee's split is edited next month, every
    // past payroll's disbursement record stays exactly as it was actually
    // paid out. A payroll row with no rows here at all just means that
    // employee had no split configured — paid out via payrolls.payment_method
    // as a single disbursement, unchanged legacy behavior.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS payroll_payment_splits (
        id INT AUTO_INCREMENT PRIMARY KEY,
        payroll_id INT NOT NULL,
        account_type ENUM('bank', 'mfs', 'cash') NOT NULL DEFAULT 'bank',
        account_label VARCHAR(100) NOT NULL,
        bank_name VARCHAR(150) NULL,
        branch_name VARCHAR(150) NULL,
        provider VARCHAR(50) NULL,
        account_number VARCHAR(100) NOT NULL,
        percentage DECIMAL(5, 2) NOT NULL DEFAULT 0.00,
        amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (payroll_id) REFERENCES payrolls(id) ON DELETE CASCADE
      )
    `);
    // Cash as a third kind next to Bank / MFS (tables made before it existed).
    await dbPool.query(`ALTER TABLE payroll_payment_splits MODIFY COLUMN account_type ENUM('bank', 'mfs', 'cash') NOT NULL DEFAULT 'bank'`);
    // ---- Salary Structure Setup: Components & Pay Grades ------------------
    // salary_components — the reusable catalogue of Earning/Deduction line
    // items shown on the "Salary Templates / Components Setup" page (Basic,
    // House Rent, Conveyance, Medical, Special Allowance, PF, Tax, Advance
    // Salary, Fine/Penalty...). Nothing here touches payroll math directly —
    // it's config data that Pay Grades (below) and, eventually, a richer
    // Salary Structure form are built from.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS salary_components (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        component_type ENUM('earning', 'deduction') NOT NULL,
        description VARCHAR(255) NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
        UNIQUE KEY unique_component_name (name)
      )
    `);
    // pay_grades — "Grade 1", "Grade 2"... each with a base Basic Salary and
    // a set of components (via pay_grade_components below) that together
    // describe the designation's default pay package. Assigning a grade to
    // an employee (POST .../assign) turns this into an actual
    // salary_structures row for that employee.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS pay_grades (
        id INT AUTO_INCREMENT PRIMARY KEY,
        grade_name VARCHAR(100) NOT NULL,
        grade_code VARCHAR(20) NULL,
        basic_salary DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
        description VARCHAR(255) NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
        UNIQUE KEY unique_grade_name (grade_name)
      )
    `);
    // pay_grade_components — the amount a given grade pays/deducts for each
    // component. Deleting a grade cascades here; a component that's in use
    // on a grade is protected from deletion (see the DELETE route below) so
    // grades never end up referencing a component that no longer exists.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS pay_grade_components (
        id INT AUTO_INCREMENT PRIMARY KEY,
        pay_grade_id INT NOT NULL,
        component_id INT NOT NULL,
        amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
        FOREIGN KEY (pay_grade_id) REFERENCES pay_grades(id) ON DELETE CASCADE,
        FOREIGN KEY (component_id) REFERENCES salary_components(id) ON DELETE RESTRICT,
        UNIQUE KEY unique_grade_component (pay_grade_id, component_id)
      )
    `);
    // ---- Loan/Advance Requests (employee submit -> Admin approve/reject) --
    // Fills the gap called out in docs/changes/PayrollModule_wiring_notes.md: logs a
    // *request* separately from the actual employee_advances row. Approving
    // one INSERTs into employee_advances (advance_id records which row) —
    // rejecting just closes the request out with a remark. Modeled on
    // BillClaimRoutes.ts's bill_claims pending -> decision shape.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS advance_requests (
        id INT AUTO_INCREMENT PRIMARY KEY,
        employee_id INT NOT NULL,
        total_amount DECIMAL(10, 2) NOT NULL,
        monthly_installment DECIMAL(10, 2) NOT NULL,
        reason VARCHAR(255) NULL,
        status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
        requested_by INT NULL,
        decided_by INT NULL,
        decision_remarks VARCHAR(255) NULL,
        advance_id INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        decided_at TIMESTAMP NULL DEFAULT NULL,
        FOREIGN KEY (employee_id) REFERENCES all_employees(id) ON DELETE CASCADE,
        FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE SET NULL,
        FOREIGN KEY (decided_by) REFERENCES users(id) ON DELETE SET NULL,
        FOREIGN KEY (advance_id) REFERENCES employee_advances(id) ON DELETE SET NULL
      )
    `);
    // ---- Pending Bonuses (stage a bonus before payroll is generated) ------
    // Fills the other gap called out in the wiring notes: lets
    // BonusIncentiveManagementPanel.tsx "stage" a bonus for an employee who
    // has no payroll run yet for the month. The Run Payroll Wizard's
    // attendance-summary step reads these back per employee/month, and
    // generate/generate-bulk delete the matching rows once the run that
    // used them is actually created, so a staged bonus is never applied
    // twice. Multiple rows per employee/month are allowed (e.g. a Festival
    // Bonus staged separately from a Performance Bonus) — they sum on read.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS pending_bonuses (
        id INT AUTO_INCREMENT PRIMARY KEY,
        employee_id INT NOT NULL,
        month_year VARCHAR(7) NOT NULL,
        amount DECIMAL(10, 2) NOT NULL,
        reason VARCHAR(255) NULL,
        created_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (employee_id) REFERENCES all_employees(id) ON DELETE CASCADE,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
        INDEX idx_pending_bonuses_emp_month (employee_id, month_year)
      )
    `);
    // ---- Late Attendance Policy ---------------------------------------------
    // late_policy_settings — same "never update in place" history pattern as
    // salary_structures: changing the shift start time / grace period / lates-
    // per-deduction-day inserts a NEW row with a new effective_date rather than
    // overwriting the old one, so a payroll run for an old month always applies
    // whatever policy was actually in force that month, and Admin Panel can show
    // a change history (who changed what, when). "Current" policy for a given
    // month = the most recent row with effective_date <= that month's 1st.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS late_policy_settings (
        id INT AUTO_INCREMENT PRIMARY KEY,
        shift_start_time TIME NOT NULL DEFAULT '09:00:00',
        grace_minutes INT NOT NULL DEFAULT 10,
        lates_per_deduction_day INT NOT NULL DEFAULT 3,
        extreme_grace_minutes INT NOT NULL DEFAULT 60,
        extreme_lates_per_deduction_day INT NOT NULL DEFAULT 1,
        effective_date DATE NOT NULL,
        created_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
        INDEX idx_late_policy_effective (effective_date)
      )
    `);
    // extreme_grace_minutes/extreme_lates_per_deduction_day — Extreme Delay,
    // a second, stricter check-in cutoff past the normal Delay grace period
    // (e.g. checking in past 10:00 instead of just past 9:10). Added via
    // ALTER since the table above may already exist on a running database
    // from before this tier existed.
    try {
      await dbPool.query(`ALTER TABLE late_policy_settings ADD COLUMN extreme_grace_minutes INT NOT NULL DEFAULT 60`);
    } catch (err: any) {
      if (err.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Could not add late_policy_settings.extreme_grace_minutes column: " + err.message);
    }
    try {
      await dbPool.query(`ALTER TABLE late_policy_settings ADD COLUMN extreme_lates_per_deduction_day INT NOT NULL DEFAULT 1`);
    } catch (err: any) {
      if (err.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Could not add late_policy_settings.extreme_lates_per_deduction_day column: " + err.message);
    }
    // Seed one default row (09:00 start, 10 min grace i.e. late past 9:10, 3
    // lates = 1 day deducted; Extreme Delay past 10:00, every occurrence = 1
    // day deducted) so the feature works out of the box on a fresh install —
    // only when the table is completely empty, never overwriting an Admin's
    // own settings.
    const [existingPolicyRows] = await dbPool.query(`SELECT COUNT(*) AS c FROM late_policy_settings`);
    if (Number(existingPolicyRows?.[0]?.c || 0) === 0) {
      await dbPool.query(
        `INSERT INTO late_policy_settings (shift_start_time, grace_minutes, lates_per_deduction_day, extreme_grace_minutes, extreme_lates_per_deduction_day, effective_date)
         VALUES ('09:00:00', 10, 3, 60, 1, '2000-01-01')`
      );
    }
    // ---- Salary month ---------------------------------------------------------
    // salary_month_settings — the day a salary month starts. 1 = the calendar
    // month; 26 = "26 to 25", where the September salary month runs from
    // 26 August to 25 September (named after the month it ends in). Same
    // never-update-in-place history as late_policy_settings: a change inserts
    // a row with the first salary month it applies to (effective_month), so
    // re-running an old month keeps that month's own period. A company
    // setting (companyScope.ts SHARE_KINDS "payroll_setup") — a sister company
    // may use the mother company's.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS salary_month_settings (
        id INT AUTO_INCREMENT PRIMARY KEY,
        company_id INT NOT NULL DEFAULT 1,
        start_day TINYINT NOT NULL DEFAULT 1,
        effective_month CHAR(7) NOT NULL,
        created_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_salary_month_company (company_id),
        INDEX idx_salary_month_effective (effective_month)
      )
    `);
    // late_waivers — HR/Admin excusing one specific (employee, date) late
    // mark so it's dropped from that month's late count before the "3 lates =
    // 1 day" threshold is evaluated. A row here means "don't count this day",
    // nothing more — deleting the row un-waives it.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS late_waivers (
        id INT AUTO_INCREMENT PRIMARY KEY,
        employee_id INT NOT NULL,
        waiver_date DATE NOT NULL,
        reason VARCHAR(255) NULL,
        waived_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (employee_id) REFERENCES all_employees(id) ON DELETE CASCADE,
        FOREIGN KEY (waived_by) REFERENCES users(id) ON DELETE SET NULL,
        UNIQUE KEY unique_employee_waiver_date (employee_id, waiver_date)
      )
    `);
    // payrolls needs a place to record what the late policy actually charged
    // on this specific run, for the payslip and for history — added via
    // ALTER since the table above may already exist on a running database.
    try {
      await dbPool.query(`ALTER TABLE payrolls ADD COLUMN late_count INT NOT NULL DEFAULT 0`);
    } catch (err: any) {
      if (err.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Could not add payrolls.late_count column: " + err.message);
    }
    // Half-day leave (6 Dec 2026): Present / Absent / Leave / LWP days can be
    // x.5. Widening INT to DECIMAL keeps every saved value as it is.
    await dbPool
      .query(
        `ALTER TABLE payrolls MODIFY COLUMN present_days DECIMAL(5,1) NOT NULL DEFAULT 0, MODIFY COLUMN absent_days DECIMAL(5,1) NOT NULL DEFAULT 0, MODIFY COLUMN leave_days DECIMAL(5,1) NOT NULL DEFAULT 0, MODIFY COLUMN lwp_days DECIMAL(5,1) NOT NULL DEFAULT 0`
      )
      .catch((err: any) => console.warn("⚠️ Could not let payroll days hold half days: " + err.message));
    try {
      await dbPool.query(`ALTER TABLE payrolls ADD COLUMN late_deduction_days INT NOT NULL DEFAULT 0`);
    } catch (err: any) {
      if (err.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Could not add payrolls.late_deduction_days column: " + err.message);
    }
    // A waived late day may carry a supporting file (approval mail, doctor's
    // note…) — kept on the waiver row (base64 in, LONGBLOB stored).
    for (const [name, def] of [
      ["attachment_name", "VARCHAR(255) NULL"],
      ["attachment_mime", "VARCHAR(100) NULL"],
      ["attachment_data", "LONGBLOB NULL"]
    ] as const) {
      try {
        await dbPool.query(`ALTER TABLE late_waivers ADD COLUMN ${name} ${def}`);
      } catch (err: any) {
        if (err.code !== "ER_DUP_FIELDNAME") console.warn(`⚠️ Could not add late_waivers.${name}: ` + err.message);
      }
    }
    // Salary Hold — a held run can't be Processed or marked Paid until it is
    // released (POST /api/payroll/:id/hold, /release; "salary_hold" layer).
    for (const [name, def] of [
      ["is_held", "TINYINT(1) NOT NULL DEFAULT 0"],
      ["hold_reason", "VARCHAR(255) NULL"],
      ["held_by", "INT NULL"],
      ["held_at", "DATETIME NULL"],
      ["released_by", "INT NULL"],
      ["released_at", "DATETIME NULL"]
    ]) {
      try {
        await dbPool.query(`ALTER TABLE payrolls ADD COLUMN ${name} ${def}`);
      } catch (err: any) {
        if (err.code !== "ER_DUP_FIELDNAME") console.warn(`⚠️ Could not add payrolls.${name} column: ` + err.message);
      }
    }
    try {
      await dbPool.query(`ALTER TABLE payrolls ADD COLUMN late_deduction_amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00`);
    } catch (err: any) {
      if (err.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Could not add payrolls.late_deduction_amount column: " + err.message);
    }
  } catch (err: any) {
    console.warn("⚠️ Could not ensure payroll tables exist: " + err.message);
  }
}

const MONTH_YEAR_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

// "YYYY-MM" plus n months.
function shiftMonthYear(monthYear: string, n: number): string {
  const [y, m] = monthYear.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// The dates a salary month covers. startDay 1 is the calendar month; any
// other day D runs from D of the month before to D-1 of the named month
// (startDay 26: "2026-09" = 2026-08-26 .. 2026-09-25). D is kept to 2..28 so
// every month has that day.
export function salaryPeriodFor(monthYear: string, startDay: number): { start: string; end: string; dates: string[] } {
  const sd = Math.min(28, Math.max(1, Math.round(Number(startDay) || 1)));
  const [y, m] = monthYear.split("-").map(Number);
  const startUtc = sd === 1 ? Date.UTC(y, m - 1, 1) : Date.UTC(y, m - 2, sd);
  const endUtc = sd === 1 ? Date.UTC(y, m, 0) : Date.UTC(y, m - 1, sd - 1);
  const dates: string[] = [];
  for (let t = startUtc; t <= endUtc; t += 86400000) dates.push(new Date(t).toISOString().slice(0, 10));
  return { start: dates[0], end: dates[dates.length - 1], dates };
}

// A day count to the nearest half day (half-day leave): 2.5 stays 2.5.
const halfStep = (v: any) => Math.round((Number(v) || 0) * 2) / 2;
function num(v: any, fallback: any = 0): number {
  const n = Number(v);
  if (Number.isFinite(n)) return n;
  // The fallback is often a DECIMAL column, which the pool hands back as a
  // string ("0.00") — returned as-is it turned PUT /api/payroll/:id's sums
  // into NaN for every field the request left out.
  const f = Number(fallback);
  return Number.isFinite(f) ? f : 0;
}

// Amounts that only ever add to (or are) a salary line. A negative one would
// cut the net pay without showing up as a deduction, so it is refused —
// a cut goes in Other Deduction.
const NON_NEGATIVE_FIELDS: [string, string][] = [
  ["overtime_hours", "Overtime hours"],
  ["overtime_amount", "Overtime amount"],
  ["bonus_amount", "Bonus"],
  ["other_deduction", "Other deduction"]
];
function negativeAmount(src: any): string | null {
  for (const [key, label] of NON_NEGATIVE_FIELDS) {
    const v = src?.[key];
    if (v !== undefined && v !== null && v !== "" && Number(v) < 0) return `${label} can't be negative — put a cut in Other Deduction instead.`;
  }
  return null;
}

// Ghost-employee control: an inactive employee (resigned, terminated or
// switched off) is paid only for a month that began before they left — the
// last month's salary. With no leaving date on record nothing is paid.
async function inactiveEmployeeBlock(queryDB: (sql: string, params?: any[]) => Promise<any>, employeeId: number, monthYear: string): Promise<string | null> {
  const rows: any[] = await queryDB(
    `SELECT is_active, DATE_FORMAT(COALESCE(job_status_effective_date, status_effective_date), '%Y-%m-%d') AS left_on
       FROM all_employees WHERE id = ?`,
    [employeeId]
  );
  if (!rows.length || Number(rows[0].is_active ?? 1) === 1) return null;
  const leftOn = rows[0].left_on ? String(rows[0].left_on) : "";
  if (leftOn && leftOn >= `${monthYear}-01`) return null;
  return leftOn
    ? `This employee left on ${leftOn} — there is no salary for ${monthYear}.`
    : "This employee is inactive. Set their leaving date (Employees → Status) before running a last salary.";
}

// Rounds to 2 decimals the same way every DECIMAL(10,2) column here stores.
function money(v: number): number {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

// The attendance a payroll run may be saved with: no more days than the
// month has working days, counted together, and no more unpaid days
// (Absent + LWP + Late-policy) than that either — otherwise the run showed
// e.g. 40 present out of 26 and could cut more pay than the month's salary.
function payDaysProblem(d: { workingDays: number; present: number; absent: number; leave: number; lwp: number; lateDeductionDays: number }): string | null {
  if (d.workingDays > 31) return `Working days (${d.workingDays}) can't be more than 31.`;
  const total = d.present + d.absent + d.leave + d.lwp;
  if (total > d.workingDays) {
    return `Present ${d.present} + Absent ${d.absent} + Leave ${d.leave} + LWP ${d.lwp} = ${total} days, more than the ${d.workingDays} working days.`;
  }
  const unpaid = d.absent + d.lwp + d.lateDeductionDays;
  if (unpaid > d.workingDays) {
    return `Unpaid days (Absent ${d.absent} + LWP ${d.lwp} + Late-policy ${d.lateDeductionDays} = ${unpaid}) are more than the ${d.workingDays} working days.`;
  }
  return null;
}

const negativeNetMessage = (net: number) =>
  `Deductions are more than the earnings (Net Salary would be ${net}). Check the attendance, advance and deduction figures.`;

// Currency string for the Email Payslip HTML body — same ৳/en-BD formatting
// PayrollModule.tsx and its panels use on the client.
function fmtMoney(v: number): string {
  return `৳${(Number(v) || 0).toLocaleString("en-BD", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// One employee's payslip as an HTML email body — the "Email Payslips" gap
// called out in docs/changes/PayrollModule_wiring_notes.md. Deliberately a plain HTML
// table rather than a re-creation of the branded jsPDF letterhead (that
// PDF is built client-side using the browser's Image/Canvas APIs, which
// aren't available in this Node server) — the figures are identical, just
// laid out as an email instead of a PDF attachment.
function buildPayslipEmailHtml(record: any): string {
  const [y, m] = String(record.month_year).split("-").map(Number);
  const monthLabel = y && m ? new Date(y, m - 1, 1).toLocaleString("en-US", { month: "long", year: "numeric" }) : record.month_year;
  const cell = "padding:6px 8px; border-bottom:1px solid #e2e8f0;";
  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 560px; margin: 0 auto; color:#0f172a;">
      <h2 style="color:#1e3a8a; margin-bottom:2px;">Payslip — ${monthLabel}</h2>
      <p style="color:#475569; margin-top:0; font-size:13px;">
        ${record.employee_name}${record.employee_code ? ` (${record.employee_code})` : ""} · ${record.designation || "—"} · ${record.department || "—"}
      </p>
      <table style="width:100%; border-collapse:collapse; font-size:13px;">
        <tr style="background:#2563eb; color:#ffffff;">
          <th style="padding:6px 8px; text-align:left;">Earnings</th>
          <th style="padding:6px 8px; text-align:right;">Amount</th>
          <th style="padding:6px 8px; text-align:left;">Deductions</th>
          <th style="padding:6px 8px; text-align:right;">Amount</th>
        </tr>
        <tr>
          <td style="${cell}">Basic Salary</td><td style="${cell} text-align:right;">${fmtMoney(record.basic_amount)}</td>
          <td style="${cell}">Absent / LWP / Late Deduction</td><td style="${cell} text-align:right;">${fmtMoney(record.absent_deduction)}</td>
        </tr>
        <tr>
          <td style="${cell}">Allowances</td><td style="${cell} text-align:right;">${fmtMoney(record.allowances_total)}</td>
          <td style="${cell}">Tax Deduction</td><td style="${cell} text-align:right;">${fmtMoney(record.tax_deduction)}</td>
        </tr>
        <tr>
          <td style="${cell}">Overtime${Number(record.overtime_hours) > 0 && Number(record.overtime_amount) > 0 ? ` (${Number(record.overtime_hours)} h × ${fmtMoney(Math.round((Number(record.overtime_amount) / Number(record.overtime_hours)) * 100) / 100)})` : ""}</td><td style="${cell} text-align:right;">${fmtMoney(record.overtime_amount)}</td>
          <td style="${cell}">Provident Fund</td><td style="${cell} text-align:right;">${fmtMoney(record.pf_deduction)}</td>
        </tr>
        <tr>
          <td style="padding:6px 8px;">Bonus</td><td style="padding:6px 8px; text-align:right;">${fmtMoney(record.bonus_amount)}</td>
          <td style="padding:6px 8px;">Advance Recovery</td><td style="padding:6px 8px; text-align:right;">${fmtMoney(record.advance_deduction)}</td>
        </tr>
        ${(() => {
          const lines: any[] = Array.isArray(record.pay_lines) ? record.pay_lines : [];
          const earn = lines.filter((l) => l.kind === "earning");
          const ded = lines.filter((l) => l.kind === "deduction");
          const rows = Math.max(earn.length, ded.length);
          let html = "";
          for (let i = 0; i < rows; i++) {
            const e = earn[i];
            const d = ded[i];
            html += `<tr>
          <td style="${cell}">${e ? e.name : ""}</td><td style="${cell} text-align:right;">${e ? fmtMoney(e.amount) : ""}</td>
          <td style="${cell}">${d ? d.name : ""}</td><td style="${cell} text-align:right;">${d ? fmtMoney(d.amount) : ""}</td>
        </tr>`;
          }
          if (Number(record.other_deduction) > 0)
            html += `<tr><td style="${cell}"></td><td style="${cell}"></td><td style="${cell}">Other Deduction</td><td style="${cell} text-align:right;">${fmtMoney(record.other_deduction)}</td></tr>`;
          return html;
        })()}
        <tr style="background:#f1f5f9; font-weight:bold;">
          <td style="padding:6px 8px;">Gross Earned</td><td style="padding:6px 8px; text-align:right;">${fmtMoney(record.gross_earned)}</td>
          <td style="padding:6px 8px;">Total Deduction</td><td style="padding:6px 8px; text-align:right;">${fmtMoney(record.total_deduction)}</td>
        </tr>
      </table>
      <p style="font-size:15px; font-weight:bold; margin-top:14px;">Net Salary: ${fmtMoney(record.net_salary)}</p>
      <p style="font-size:11px; color:#64748b;">
        Attendance: ${record.present_days} present / ${record.absent_days} absent / ${record.leave_days} leave / ${record.lwp_days} LWP out of ${record.total_working_days} working days
      </p>
      ${record.remarks ? `<p style="font-size:11px; color:#64748b;">Remarks: ${record.remarks}</p>` : ""}
      <p style="font-size:10px; color:#94a3b8; margin-top:20px;">This is an automated message from the Payroll system. Please do not reply directly to this email.</p>
    </div>
  `;
}

// Leave approved for days whose salary was already processed/paid (e.g. a
// sick day filed after the payslip went out): those days were cut as Absent,
// so the cut is paid back with the next salary as an Arrear
// (salary_adjustments, PayrollItemsRoutes.ts). Set up by
// registerPayrollRoutes; server.ts's finalizeLeaveApplicationApproval calls
// it. Returns what it created, for the employee's alert.
export interface LateLeaveArrear {
  for_month: string;
  start_month: string;
  days: number;
  amount: number;
}
let lateLeaveArrearImpl: ((leaveId: number, actorId: number | null) => Promise<LateLeaveArrear[]>) | null = null;
export async function arrearForLateLeave(leaveId: number, actorId: number | null): Promise<LateLeaveArrear[]> {
  return lateLeaveArrearImpl ? lateLeaveArrearImpl(leaveId, actorId) : [];
}
export const LATE_LEAVE_ARREAR_PREFIX = "Leave approved after salary";

// A day whose salary month is already closed for this account's Employee —
// its payroll run is Processed or Paid (the same "closed" a late leave
// uses above). Attendance on such a day is no longer changed: Timesheet
// corrections (and off-site punches) for it are refused, and an approver
// can't approve one. Returns that salary month ("YYYY-MM") or null when the
// day is still open. Set inside registerPayrollRoutes.
let closedPayMonthImpl: ((userId: number, dateStr: string) => Promise<string | null>) | null = null;
export async function closedPayMonthFor(userId: number, dateStr: string): Promise<string | null> {
  return closedPayMonthImpl ? closedPayMonthImpl(userId, dateStr) : null;
}
export function closedPayMonthMessage(monthYear: string): string {
  const [y, m] = monthYear.split("-").map(Number);
  const name = new Date(Date.UTC(y, (m || 1) - 1, 1)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  return `The salary for ${name} has already been processed, so attendance in that salary month can't be changed any more. Ask Payroll if it really must be corrected.`;
}

const todayInDhakaStr = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });


// Late Attendance Policy -> days of pay deducted for a month's (not waived)
// late days. extreme_lates_per_deduction_day = 0 (owner's decision, 23 Nov
// 2026): Extreme Delay has no deduction of its own — its days are still
// marked Extreme, but they count together with the Delay days (every
// lates_per_deduction_day lates of either kind = 1 day). 1 or more: each tier
// is counted on its own, as before. Never `|| 1` on the extreme value — that
// would turn the 0 back into 1.
export function lateDeductionsFor(late: number, extreme: number, policy: any): { late: number; extreme: number; combined: boolean } {
  const per = Math.max(1, Math.round(Number(policy?.lates_per_deduction_day)) || 1);
  const raw = policy?.extreme_lates_per_deduction_day;
  if (raw != null && Number(raw) === 0) return { late: Math.floor((late + extreme) / per), extreme: 0, combined: true };
  const extremePer = Math.max(1, Math.round(Number(raw)) || 1);
  return { late: Math.floor(late / per), extreme: Math.floor(extreme / extremePer), combined: false };
}
/** The policy's Extreme value as stored (0 stays 0; missing = 1). */
export const extremePerDayOf = (policy: any): number =>
  policy?.extreme_lates_per_deduction_day != null && Number(policy.extreme_lates_per_deduction_day) === 0 ? 0 : Math.max(1, Math.round(Number(policy?.extreme_lates_per_deduction_day)) || 1);

export function registerPayrollRoutes(app: Express, deps: PayrollRouteDeps) {
  const { authenticateToken, requireAdmin, requireModule, requireModuleLayer, hasModuleLayer, getAdminModules, queryDB, getAttendanceReportDeptScope, computeMonthlyReport } = deps;

  // Builds one employee's payroll disbursement split for a given Net Salary,
  // from that employee's active employee_payment_accounts rows (Admin Panel
  // -> Employees -> Edit -> Payment tab). Returns [] when the employee has no
  // accounts configured — the caller falls back to the run's single global
  // Payment Method for that employee, unchanged legacy behavior. Each
  // account's amount is net_salary * percentage / 100, rounded the same way
  // every other money figure here is (money()); if the accounts don't add up
  // to exactly 100%, the remainder is simply undistributed (not an error) —
  // the same "informational, not enforced by generation" spirit as
  // payment_method itself.
  async function buildPaymentSplit(employeeId: number, netSalary: number) {
    const accounts = await queryDB(
      "SELECT * FROM employee_payment_accounts WHERE employee_id = ? AND is_active = 1 ORDER BY sort_order ASC, id ASC",
      [employeeId]
    );
    const amounts = splitAmounts(netSalary, accounts.map((a: any) => Number(a.percentage)));
    return accounts.map((a: any, i: number) => ({
      account_type: a.account_type,
      account_label: a.account_label,
      bank_name: a.bank_name,
      branch_name: a.branch_name,
      provider: a.provider,
      account_number: a.account_number,
      percentage: Number(a.percentage),
      amount: amounts[i]
    }));
  }
  async function savePaymentSplit(payrollId: number, paymentSplit: any[]) {
    for (const split of paymentSplit) {
      await queryDB(
        `INSERT INTO payroll_payment_splits
           (payroll_id, account_type, account_label, bank_name, branch_name, provider, account_number, percentage, amount)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          payrollId, split.account_type, split.account_label, split.bank_name, split.branch_name,
          split.provider, split.account_number, split.percentage, split.amount
        ]
      );
    }
  }

  // Self Service -> Payroll landing ping. Kept for the existing frontend
  // call (PayrollModule.tsx) that confirms the module is wired end-to-end;
  // now reports "active" since real endpoints exist below instead of the
  // original "coming_soon" placeholder.
  app.get("/api/payroll/status", authenticateToken, requireModule("payroll"), async (req: any, res) => {
    try {
      res.json({ status: "active" });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Dashboard ----------------------------------------------------------
  // Everything the Payroll Dashboard (PayrollModule.tsx) needs in one round
  // trip: the selected month's totals broken down by payment_status, the
  // company-wide bonus/deduction totals, the active headcount, a
  // department-wise breakdown of that month's net salary, and a trailing
  // 6-month expense trend (zero-filled for months with no runs yet) so the
  // chart never has gaps.
  app.get("/api/payroll/dashboard-summary", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const requested = req.query.month_year ? String(req.query.month_year) : "";
      const monthYear = MONTH_YEAR_RE.test(requested) ? requested : new Date().toISOString().slice(0, 7);

      const statusRows = await queryDB(
        `SELECT payment_status,
                COUNT(*) AS cnt,
                COALESCE(SUM(net_salary), 0) AS amt,
                COALESCE(SUM(bonus_amount), 0) AS bonus,
                COALESCE(SUM(total_deduction), 0) AS deductions
         FROM payrolls
         WHERE month_year = ?
         GROUP BY payment_status`,
        [monthYear]
      );

      const summary: Record<"unpaid" | "processed" | "paid", { count: number; amount: number }> = {
        unpaid: { count: 0, amount: 0 },
        processed: { count: 0, amount: 0 },
        paid: { count: 0, amount: 0 }
      };
      let totalExpense = 0;
      let totalBonus = 0;
      let totalDeductions = 0;
      for (const row of statusRows) {
        const key = row.payment_status as "unpaid" | "processed" | "paid";
        if (summary[key]) summary[key] = { count: Number(row.cnt), amount: money(num(row.amt)) };
        totalExpense = money(totalExpense + num(row.amt));
        totalBonus = money(totalBonus + num(row.bonus));
        totalDeductions = money(totalDeductions + num(row.deductions));
      }

      const activeEmployeesRows = await queryDB(`SELECT COUNT(*) AS cnt FROM all_employees WHERE is_active = 1`);
      const activeEmployees = Number(activeEmployeesRows[0]?.cnt || 0);

      const deptRows = await queryDB(
        `SELECT COALESCE(NULLIF(e.department, ''), 'Unassigned') AS department,
                COALESCE(SUM(p.net_salary), 0) AS total
         FROM payrolls p
         JOIN all_employees e ON e.id = p.employee_id
         WHERE p.month_year = ?
         GROUP BY department
         ORDER BY total DESC`,
        [monthYear]
      );

      // Trailing 6 months including the selected one, oldest first.
      const [yy, mm] = monthYear.split("-").map(Number);
      const monthKeys: string[] = [];
      for (let i = 5; i >= 0; i--) {
        const d = new Date(yy, mm - 1 - i, 1);
        monthKeys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
      }
      const trendRows = await queryDB(
        `SELECT month_year, COALESCE(SUM(net_salary), 0) AS total
         FROM payrolls
         WHERE month_year IN (?, ?, ?, ?, ?, ?)
         GROUP BY month_year`,
        monthKeys
      );
      const trendMap = new Map<string, number>(trendRows.map((r: any) => [r.month_year, money(num(r.total))]));
      const monthlyTrend = monthKeys.map((k) => ({ month_year: k, total: trendMap.get(k) || 0 }));

      res.json({
        month_year: monthYear,
        total_expense: totalExpense,
        total_bonus: totalBonus,
        total_deductions: totalDeductions,
        active_employees: activeEmployees,
        paid: summary.paid,
        unpaid: summary.unpaid,
        processed: summary.processed,
        department_distribution: deptRows.map((r: any) => ({ department: r.department, total: money(num(r.total)) })),
        monthly_trend: monthlyTrend
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Lightweight active-employee picker for the "Process Payroll" quick
  // action — deliberately scoped to Payroll's own module permission (same
  // pattern LeaveRoutes.ts uses for its own "SELECT * FROM all_employees")
  // rather than requiring the separate 'employees' module too.
  app.get("/api/payroll/employees", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const rows = await queryDB(
        `SELECT id, employee_id AS employee_code, name, department, designation
         FROM all_employees
         WHERE is_active = 1
         ORDER BY name ASC`
      );
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Employee Salary Profiles / Payroll List (Payroll -> Payroll List) — one
  // row per employee's payroll run for the selected month, with the
  // combined allowances_total column broken back out into House Rent /
  // Medical / Other so the list can show the same categories the Salary
  // Structure was built from. The breakdown isn't stored per-run (only the
  // combined total is, see the `payrolls` table comment), but it's fully
  // recoverable: /generate always scaled every allowance category by the
  // same present/working-days ratio, so re-applying that ratio to the
  // structure that was in effect for that month reproduces the exact
  // earned split, not an estimate.
  app.get("/api/payroll/employee-list", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const requested = req.query.month_year ? String(req.query.month_year) : "";
      const monthYear = MONTH_YEAR_RE.test(requested) ? requested : new Date().toISOString().slice(0, 7);
      const department = req.query.department ? String(req.query.department).trim() : "";
      const paymentStatus = req.query.payment_status ? String(req.query.payment_status) : "";
      const search = req.query.search ? String(req.query.search).trim() : "";

      const conditions: string[] = ["p.month_year = ?"];
      const params: any[] = [monthYear];
      if (department) {
        conditions.push("e.department = ?");
        params.push(department);
      }
      if (["unpaid", "processed", "paid"].includes(paymentStatus)) {
        conditions.push("p.payment_status = ?");
        params.push(paymentStatus);
      }
      if (search) {
        conditions.push("(e.name LIKE ? OR e.employee_id LIKE ?)");
        params.push(`%${search}%`, `%${search}%`);
      }

      const rows = await queryDB(
        `SELECT p.id, p.employee_id, p.month_year, p.total_working_days, p.present_days,
                p.basic_amount, p.allowances_total, p.tax_deduction, p.pf_deduction,
                p.advance_deduction, p.other_deduction, p.absent_deduction, p.total_deduction,
                p.net_salary, p.payment_status, p.item_earnings, p.item_deductions, p.is_held, p.hold_reason,
                e.name AS employee_name, e.employee_id AS employee_code, e.designation, e.department
         FROM payrolls p
         JOIN all_employees e ON e.id = p.employee_id
         WHERE ${conditions.join(" AND ")}
         ORDER BY e.name ASC`,
        params
      );

      // One salary structure per employee — the one in effect as of the
      // selected month's last day, same resolution rule /generate uses.
      const structureRows = await queryDB(
        `SELECT ss.employee_id, ss.house_rent, ss.medical_allowance, ss.conveyance_allowance, ss.other_allowance
         FROM (
           SELECT s.*, ROW_NUMBER() OVER (PARTITION BY s.employee_id ORDER BY s.effective_date DESC, s.id DESC) AS rn
           FROM salary_structures s
           WHERE s.effective_date <= ?
         ) ss
         WHERE ss.rn = 1`,
        [(await getSalaryPeriod(monthYear)).end]
      );
      const structureByEmployee = new Map<number, any>(structureRows.map((s: any) => [s.employee_id, s]));

      const records = rows.map((r: any) => {
        const structure = structureByEmployee.get(r.employee_id);
        // Split the run's own allowances_total across the structure's
        // allowance lines in proportion, so the columns always add up to what
        // was actually paid (full amounts now; prorated on older runs).
        const structureAllowances = structure
          ? num(structure.house_rent) + num(structure.medical_allowance) + num(structure.conveyance_allowance) + num(structure.other_allowance)
          : 0;
        const ratio = structureAllowances > 0 ? num(r.allowances_total) / structureAllowances : 0;
        const houseRent = structure ? money(num(structure.house_rent) * ratio) : 0;
        const medicalAllowance = structure ? money(num(structure.medical_allowance) * ratio) : 0;
        const otherAllowance = structure
          ? money((num(structure.conveyance_allowance) + num(structure.other_allowance)) * ratio)
          : money(num(r.allowances_total) - houseRent - medicalAllowance);
        return {
          id: r.id,
          employee_id: r.employee_id,
          employee_code: r.employee_code,
          employee_name: r.employee_name,
          designation: r.designation,
          department: r.department,
          month_year: r.month_year,
          basic_salary: num(r.basic_amount),
          house_rent: houseRent,
          medical_allowance: medicalAllowance,
          other_allowance: otherAllowance,
          tax_deduction: num(r.tax_deduction),
          pf_deduction: num(r.pf_deduction),
          other_deduction: money(num(r.other_deduction) + num(r.advance_deduction) + num(r.absent_deduction)),
          item_earnings: num(r.item_earnings),
          item_deductions: num(r.item_deductions),
          total_deduction: num(r.total_deduction),
          net_salary: num(r.net_salary),
          payment_status: r.payment_status,
          is_held: Number(r.is_held || 0) === 1,
          hold_reason: r.hold_reason || null
        };
      });

      res.json({ month_year: monthYear, records });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Salary Structures -----------------------------------------------
  // A history table, not an edit-in-place record — see the table comment.

  // List salary structure rows, optionally scoped to one employee, most
  // recent effective_date first. Used both for the per-employee history view
  // and (with ?employee_id=) to populate an edit form with the latest row.
  app.get("/api/payroll/salary-structures", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const employeeId = req.query.employee_id ? Number(req.query.employee_id) : null;
      const params: any[] = [];
      let sql = `
        SELECT s.*, e.name AS employee_name, e.employee_id AS employee_code, e.designation, e.department
        FROM salary_structures s
        JOIN all_employees e ON e.id = s.employee_id
      `;
      if (employeeId) {
        sql += " WHERE s.employee_id = ?";
        params.push(employeeId);
      }
      sql += " ORDER BY s.employee_id ASC, s.effective_date DESC, s.id DESC";
      const rows = await queryDB(sql, params);
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The structure actually in effect for one employee right now (most recent
  // effective_date <= today) — what Generate Payroll uses under the hood,
  // exposed directly so the Admin UI can preview it before generating.
  app.get("/api/payroll/salary-structures/current/:employeeId", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const employeeId = Number(req.params.employeeId);
      const rows = await queryDB(
        `SELECT * FROM salary_structures
         WHERE employee_id = ? AND effective_date <= CURDATE()
         ORDER BY effective_date DESC, id DESC LIMIT 1`,
        [employeeId]
      );
      if (rows.length === 0) return res.status(404).json({ error: "No salary structure set for this employee yet." });
      res.json(rows[0]);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // New structure row (a raise/promotion/correction) — gross_salary is
  // always computed here from basic + the four allowances, never trusted
  // from the request body, so it can never drift from its own parts.
  app.post("/api/payroll/salary-structures", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const { employee_id, basic_salary, house_rent, medical_allowance, conveyance_allowance, other_allowance, tax_deduction, pf_deduction, effective_date } = req.body || {};
      if (!employee_id) return res.status(400).json({ error: "employee_id is required." });
      if (!effective_date) return res.status(400).json({ error: "effective_date is required." });

      const empRows = await queryDB("SELECT id FROM all_employees WHERE id = ?", [Number(employee_id)]);
      if (empRows.length === 0) return res.status(404).json({ error: "Employee not found." });

      const basic = num(basic_salary);
      if (basic <= 0) return res.status(400).json({ error: "Basic Salary must be a positive number." });
      const hr = num(house_rent);
      const med = num(medical_allowance);
      const conv = num(conveyance_allowance);
      const other = num(other_allowance);
      const tax = num(tax_deduction);
      const pf = num(pf_deduction);
      const gross = money(basic + hr + med + conv + other);

      const result = await queryDB(
        `INSERT INTO salary_structures
           (employee_id, basic_salary, house_rent, medical_allowance, conveyance_allowance, other_allowance, gross_salary, tax_deduction, pf_deduction, effective_date, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [Number(employee_id), basic, hr, med, conv, other, gross, tax, pf, effective_date, req.user.id]
      );
      res.json({ success: true, id: result.insertId, gross_salary: gross });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to save salary structure." });
    }
  });

  // Corrects an existing structure row in place (typo fix) — does NOT
  // create a new history entry. For an actual raise/promotion use POST
  // above instead, so the old numbers stay on file for past payroll runs.
  app.put("/api/payroll/salary-structures/:id", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM salary_structures WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Salary structure not found." });
      const existing = rows[0];

      const basic = num(req.body?.basic_salary, existing.basic_salary);
      const hr = num(req.body?.house_rent, existing.house_rent);
      const med = num(req.body?.medical_allowance, existing.medical_allowance);
      const conv = num(req.body?.conveyance_allowance, existing.conveyance_allowance);
      const other = num(req.body?.other_allowance, existing.other_allowance);
      const tax = num(req.body?.tax_deduction, existing.tax_deduction);
      const pf = num(req.body?.pf_deduction, existing.pf_deduction);
      const effectiveDate = req.body?.effective_date || existing.effective_date;
      if (basic <= 0) return res.status(400).json({ error: "Basic Salary must be a positive number." });
      const gross = money(basic + hr + med + conv + other);

      await queryDB(
        `UPDATE salary_structures
         SET basic_salary = ?, house_rent = ?, medical_allowance = ?, conveyance_allowance = ?, other_allowance = ?, gross_salary = ?, tax_deduction = ?, pf_deduction = ?, effective_date = ?
         WHERE id = ?`,
        [basic, hr, med, conv, other, gross, tax, pf, effectiveDate, req.params.id]
      );
      res.json({ success: true, gross_salary: gross });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to update salary structure." });
    }
  });

  // Removing a structure row never touches already-generated payroll rows —
  // those keep the amounts they were generated with (basic_amount etc. are
  // copied at generate-time, not referenced live).
  app.delete("/api/payroll/salary-structures/:id", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const result = await queryDB("DELETE FROM salary_structures WHERE id = ?", [req.params.id]);
      if (result.affectedRows === 0) return res.status(404).json({ error: "Salary structure not found." });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Salary Structure Setup: Components & Pay Grades ---------------------
  // "বেতন কাঠামো সেটআপ" — Salary Templates/Components Setup (Earning &
  // Deduction line items) and Pay Grade Management (Grade 1, Grade 2...).
  // Config data consumed by the Pay Grades below; POST .../assign is the
  // bridge from a Grade into an actual employee salary_structures row.

  // ---- Salary Components ----
  app.get("/api/payroll/salary-components", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const type = req.query.component_type ? String(req.query.component_type) : "";
      const conditions: string[] = [];
      const params: any[] = [];
      if (type === "earning" || type === "deduction") {
        conditions.push("component_type = ?");
        params.push(type);
      }
      if (req.query.active_only === "1") conditions.push("is_active = 1");
      const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
      const rows = await queryDB(
        `SELECT * FROM salary_components ${where} ORDER BY component_type ASC, name ASC`,
        params
      );
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/payroll/salary-components", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 100) : "";
      const componentType = req.body?.component_type === "deduction" ? "deduction" : req.body?.component_type === "earning" ? "earning" : "";
      const description = typeof req.body?.description === "string" ? req.body.description.trim().slice(0, 255) : null;
      if (!name) return res.status(400).json({ error: "Component name is required." });
      if (!componentType) return res.status(400).json({ error: "component_type must be 'earning' or 'deduction'." });

      const result = await queryDB(
        `INSERT INTO salary_components (name, component_type, description, created_by) VALUES (?, ?, ?, ?)`,
        [name, componentType, description, req.user.id]
      );
      res.json({ success: true, id: result.insertId });
    } catch (err: any) {
      if (err && err.code === "ER_DUP_ENTRY") {
        return res.status(400).json({ error: "A component with this name already exists." });
      }
      res.status(500).json({ error: err.message || "Failed to save component." });
    }
  });

  app.put("/api/payroll/salary-components/:id", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM salary_components WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Component not found." });
      const existing = rows[0];

      const name = typeof req.body?.name === "string" && req.body.name.trim() ? req.body.name.trim().slice(0, 100) : existing.name;
      const componentType = req.body?.component_type === "deduction" ? "deduction" : req.body?.component_type === "earning" ? "earning" : existing.component_type;
      const description = req.body?.description !== undefined ? String(req.body.description || "").trim().slice(0, 255) || null : existing.description;
      const isActive = req.body?.is_active === false || req.body?.is_active === 0 ? 0 : 1;

      await queryDB(
        `UPDATE salary_components SET name = ?, component_type = ?, description = ?, is_active = ? WHERE id = ?`,
        [name, componentType, description, isActive, req.params.id]
      );
      res.json({ success: true });
    } catch (err: any) {
      if (err && err.code === "ER_DUP_ENTRY") {
        return res.status(400).json({ error: "A component with this name already exists." });
      }
      res.status(500).json({ error: err.message || "Failed to update component." });
    }
  });

  // A component already used on a Pay Grade is protected by the FK
  // (ON DELETE RESTRICT) — the caller is told to deactivate it instead of
  // deleting, same escape hatch is_active gives every other list here.
  app.delete("/api/payroll/salary-components/:id", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const result = await queryDB("DELETE FROM salary_components WHERE id = ?", [req.params.id]);
      if (result.affectedRows === 0) return res.status(404).json({ error: "Component not found." });
      res.json({ success: true });
    } catch (err: any) {
      if (err && (err.code === "ER_ROW_IS_REFERENCED_2" || err.code === "ER_ROW_IS_REFERENCED")) {
        return res.status(400).json({ error: "This component is used on one or more Pay Grades — deactivate it instead of deleting." });
      }
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Pay Grades ----
  async function loadGradeWithComponents(queryDB: any, gradeId: number) {
    const gradeRows = await queryDB("SELECT * FROM pay_grades WHERE id = ?", [gradeId]);
    if (gradeRows.length === 0) return null;
    const componentRows = await queryDB(
      `SELECT pgc.id, pgc.component_id, pgc.amount, sc.name, sc.component_type, sc.is_active
       FROM pay_grade_components pgc
       JOIN salary_components sc ON sc.id = pgc.component_id
       WHERE pgc.pay_grade_id = ?
       ORDER BY sc.component_type ASC, sc.name ASC`,
      [gradeId]
    );
    return { ...gradeRows[0], components: componentRows };
  }

  app.get("/api/payroll/pay-grades", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const grades = await queryDB("SELECT * FROM pay_grades ORDER BY grade_name ASC");
      const componentRows = await queryDB(
        `SELECT pgc.pay_grade_id, pgc.component_id, pgc.amount, sc.name, sc.component_type
         FROM pay_grade_components pgc
         JOIN salary_components sc ON sc.id = pgc.component_id`
      );
      const byGrade = new Map<number, any[]>();
      for (const c of componentRows) {
        if (!byGrade.has(c.pay_grade_id)) byGrade.set(c.pay_grade_id, []);
        byGrade.get(c.pay_grade_id)!.push(c);
      }
      const withTotals = grades.map((g: any) => {
        const comps = byGrade.get(g.id) || [];
        const earnings = comps.filter((c: any) => c.component_type === "earning").reduce((s: number, c: any) => s + num(c.amount), 0);
        const deductions = comps.filter((c: any) => c.component_type === "deduction").reduce((s: number, c: any) => s + num(c.amount), 0);
        return { ...g, components: comps, gross_salary: money(num(g.basic_salary) + earnings), total_deductions: money(deductions) };
      });
      res.json(withTotals);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/payroll/pay-grades/:id", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const grade = await loadGradeWithComponents(queryDB, Number(req.params.id));
      if (!grade) return res.status(404).json({ error: "Pay Grade not found." });
      res.json(grade);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Body: { grade_name, grade_code?, basic_salary, description?, components: [{component_id, amount}] }
  app.post("/api/payroll/pay-grades", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const gradeName = typeof req.body?.grade_name === "string" ? req.body.grade_name.trim().slice(0, 100) : "";
      if (!gradeName) return res.status(400).json({ error: "Grade name is required." });
      const basic = num(req.body?.basic_salary);
      if (basic <= 0) return res.status(400).json({ error: "Basic Salary must be a positive number." });
      const gradeCode = typeof req.body?.grade_code === "string" ? req.body.grade_code.trim().slice(0, 20) || null : null;
      const description = typeof req.body?.description === "string" ? req.body.description.trim().slice(0, 255) || null : null;
      const components: Array<{ component_id: any; amount: any }> = Array.isArray(req.body?.components) ? req.body.components : [];

      const result = await queryDB(
        `INSERT INTO pay_grades (grade_name, grade_code, basic_salary, description, created_by) VALUES (?, ?, ?, ?, ?)`,
        [gradeName, gradeCode, basic, description, req.user.id]
      );
      const gradeId = result.insertId;

      for (const c of components) {
        const componentId = Number(c?.component_id);
        const amount = num(c?.amount);
        if (!componentId || amount <= 0) continue;
        await queryDB(
          `INSERT INTO pay_grade_components (pay_grade_id, component_id, amount) VALUES (?, ?, ?)`,
          [gradeId, componentId, amount]
        );
      }

      const grade = await loadGradeWithComponents(queryDB, gradeId);
      res.json({ success: true, id: gradeId, grade });
    } catch (err: any) {
      if (err && err.code === "ER_DUP_ENTRY") {
        return res.status(400).json({ error: "A Pay Grade with this name already exists." });
      }
      res.status(500).json({ error: err.message || "Failed to save Pay Grade." });
    }
  });

  // Replaces the grade's component set wholesale — same "history isn't
  // needed here" reasoning as Employee Advances edits: a grade is a live
  // template, not a per-employee record, so correcting it in place is fine.
  app.put("/api/payroll/pay-grades/:id", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM pay_grades WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Pay Grade not found." });
      const existing = rows[0];

      const gradeName = typeof req.body?.grade_name === "string" && req.body.grade_name.trim() ? req.body.grade_name.trim().slice(0, 100) : existing.grade_name;
      const basic = req.body?.basic_salary !== undefined ? num(req.body.basic_salary, existing.basic_salary) : existing.basic_salary;
      if (basic <= 0) return res.status(400).json({ error: "Basic Salary must be a positive number." });
      const gradeCode = req.body?.grade_code !== undefined ? String(req.body.grade_code || "").trim().slice(0, 20) || null : existing.grade_code;
      const description = req.body?.description !== undefined ? String(req.body.description || "").trim().slice(0, 255) || null : existing.description;
      const isActive = req.body?.is_active === false || req.body?.is_active === 0 ? 0 : 1;

      await queryDB(
        `UPDATE pay_grades SET grade_name = ?, grade_code = ?, basic_salary = ?, description = ?, is_active = ? WHERE id = ?`,
        [gradeName, gradeCode, basic, description, isActive, req.params.id]
      );

      if (Array.isArray(req.body?.components)) {
        await queryDB("DELETE FROM pay_grade_components WHERE pay_grade_id = ?", [req.params.id]);
        for (const c of req.body.components) {
          const componentId = Number(c?.component_id);
          const amount = num(c?.amount);
          if (!componentId || amount <= 0) continue;
          await queryDB(
            `INSERT INTO pay_grade_components (pay_grade_id, component_id, amount) VALUES (?, ?, ?)`,
            [req.params.id, componentId, amount]
          );
        }
      }

      const grade = await loadGradeWithComponents(queryDB, Number(req.params.id));
      res.json({ success: true, grade });
    } catch (err: any) {
      if (err && err.code === "ER_DUP_ENTRY") {
        return res.status(400).json({ error: "A Pay Grade with this name already exists." });
      }
      res.status(500).json({ error: err.message || "Failed to update Pay Grade." });
    }
  });

  app.delete("/api/payroll/pay-grades/:id", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const result = await queryDB("DELETE FROM pay_grades WHERE id = ?", [req.params.id]);
      if (result.affectedRows === 0) return res.status(404).json({ error: "Pay Grade not found." });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Turns a Pay Grade template into an actual salary_structures row for one
  // employee — the bridge between "Grade Management" and the existing
  // per-employee Salary Structure history. Deduction components other than
  // Tax/PF (e.g. a grade-level "Fine") don't have a column to land in on
  // salary_structures (Advance Salary already has its own employee_advances
  // table instead) — those are reported back as `unmapped_deductions` so the
  // caller can show a note rather than silently dropping them.
  app.post("/api/payroll/pay-grades/:id/assign", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const grade = await loadGradeWithComponents(queryDB, Number(req.params.id));
      if (!grade) return res.status(404).json({ error: "Pay Grade not found." });

      const employeeId = Number(req.body?.employee_id);
      if (!employeeId) return res.status(400).json({ error: "employee_id is required." });
      const empRows = await queryDB("SELECT id FROM all_employees WHERE id = ?", [employeeId]);
      if (empRows.length === 0) return res.status(404).json({ error: "Employee not found." });

      const effectiveDate = req.body?.effective_date || new Date().toISOString().slice(0, 10);

      let houseRent = 0, medical = 0, conveyance = 0, otherAllowance = 0, tax = 0, pf = 0;
      const unmappedDeductions: Array<{ name: string; amount: number }> = [];
      for (const c of grade.components) {
        const label = String(c.name).toLowerCase();
        const amt = num(c.amount);
        if (c.component_type === "earning") {
          if (label.includes("house")) houseRent += amt;
          else if (label.includes("medical")) medical += amt;
          else if (label.includes("conveyance") || label.includes("transport")) conveyance += amt;
          else otherAllowance += amt;
        } else {
          if (label.includes("tax")) tax += amt;
          else if (label.includes("provident") || label === "pf" || label.includes(" pf")) pf += amt;
          else unmappedDeductions.push({ name: c.name, amount: amt });
        }
      }

      const basic = num(grade.basic_salary);
      const gross = money(basic + houseRent + medical + conveyance + otherAllowance);

      const result = await queryDB(
        `INSERT INTO salary_structures
           (employee_id, basic_salary, house_rent, medical_allowance, conveyance_allowance, other_allowance, gross_salary, tax_deduction, pf_deduction, effective_date, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [employeeId, basic, money(houseRent), money(medical), money(conveyance), money(otherAllowance), gross, money(tax), money(pf), effectiveDate, req.user.id]
      );
      res.json({ success: true, id: result.insertId, gross_salary: gross, unmapped_deductions: unmappedDeductions });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to assign Pay Grade." });
    }
  });

  // ---- Employee Advances --------------------------------------------------

  app.get("/api/payroll/advances", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const employeeId = req.query.employee_id ? Number(req.query.employee_id) : null;
      const status = req.query.status ? String(req.query.status) : null;
      const conditions: string[] = [];
      const params: any[] = [];
      if (employeeId) {
        conditions.push("a.employee_id = ?");
        params.push(employeeId);
      }
      if (status) {
        conditions.push("a.status = ?");
        params.push(status);
      }
      const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
      const rows = await queryDB(
        `SELECT a.*, e.name AS employee_name, e.employee_id AS employee_code,
            (a.total_amount - a.paid_amount) AS remaining_amount
         FROM employee_advances a
         JOIN all_employees e ON e.id = a.employee_id
         ${where}
         ORDER BY a.status ASC, a.created_at DESC`,
        params
      );
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/payroll/advances", authenticateToken, requireAdmin, requireModuleLayer("payroll", "loans_manage"), async (req: any, res) => {
    try {
      const { employee_id, total_amount, monthly_installment, reason } = req.body || {};
      if (!employee_id) return res.status(400).json({ error: "employee_id is required." });
      const empRows = await queryDB("SELECT id FROM all_employees WHERE id = ?", [Number(employee_id)]);
      if (empRows.length === 0) return res.status(404).json({ error: "Employee not found." });

      const total = num(total_amount);
      const installment = num(monthly_installment);
      if (total <= 0) return res.status(400).json({ error: "Total Amount must be a positive number." });
      if (installment <= 0) return res.status(400).json({ error: "Monthly Installment must be a positive number." });
      if (installment > total) return res.status(400).json({ error: "Monthly Installment can't be more than the Total Amount." });

      // Loan or Salary Advance (shown apart on the Top Sheet).
      const kind = req.body?.kind === "loan" ? "loan" : "advance";
      // Optional first salary month to take installments (LoanPlan.ts); it
      // waits for Accounts to pay it out before anything is taken.
      const start = req.body?.repay_start_month ? String(req.body.repay_start_month) : null;
      if (start && !isMonth(start)) return res.status(400).json({ error: "Pick the month installments start." });
      const result = await queryDB(
        `INSERT INTO employee_advances (employee_id, total_amount, monthly_installment, reason, created_by, kind, disbursement_status, repay_start_month)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
        [Number(employee_id), total, installment, typeof reason === "string" ? reason.trim().slice(0, 255) : null, req.user.id, kind, start]
      );
      await logLoanEvent(queryDB, { advanceId: Number(result.insertId), event: "created", amount: total, by: req.user.id });
      await tellAccounts(queryDB, createAlert, Number(result.insertId));
      res.json({ success: true, id: result.insertId });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to save advance." });
    }
  });

  // Lets an Admin correct the installment/reason, or manually close out an
  // advance (status='completed') without waiting for paid_amount to catch
  // up — e.g. the employee settled the rest in cash outside of Payroll.
  app.put("/api/payroll/advances/:id", authenticateToken, requireAdmin, requireModuleLayer("payroll", "loans_manage"), async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM employee_advances WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Advance not found." });
      const existing = rows[0];

      const installment = num(req.body?.monthly_installment, existing.monthly_installment);
      if (installment <= 0) return res.status(400).json({ error: "Monthly Installment must be a positive number." });
      const reason = req.body?.reason !== undefined ? String(req.body.reason).trim().slice(0, 255) : existing.reason;
      const status = req.body?.status === "completed" ? "completed" : req.body?.status === "active" ? "active" : existing.status;

      const kind = req.body?.kind === "loan" || req.body?.kind === "advance" ? req.body.kind : existing.kind || "advance";
      await queryDB(
        "UPDATE employee_advances SET monthly_installment = ?, reason = ?, status = ?, kind = ? WHERE id = ?",
        [installment, reason, status, kind, req.params.id]
      );
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to update advance." });
    }
  });

  // Only removable before any money has actually been recovered against it —
  // once a Paid payroll run has deducted something, deleting the advance
  // would leave that payroll's advance_deduction pointing at nothing.
  app.delete("/api/payroll/advances/:id", authenticateToken, requireAdmin, requireModuleLayer("payroll", "loans_manage"), async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM employee_advances WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Advance not found." });
      if (Number(rows[0].paid_amount) > 0) {
        return res.status(400).json({ error: "This advance already has payments recovered against it and can't be deleted — mark it Completed instead." });
      }
      if (rows[0].disbursed_at) {
        return res.status(400).json({ error: "This one has been paid out to the employee and can't be deleted — mark it Completed instead." });
      }
      await queryDB("DELETE FROM employee_advances WHERE id = ?", [req.params.id]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Loan/Advance Requests (employee submit -> Admin approve/reject) -----
  // Fills the gap called out in docs/changes/PayrollModule_wiring_notes.md: an employee
  // with a linked login (all_employees.user_id) can submit a request here
  // without needing 'payroll' module access; an Admin with that access then
  // approves it (which creates the real employee_advances row — identical
  // validation to POST /api/payroll/advances above) or rejects it with a
  // remark. The existing "New Loan / Advance" flow is unchanged — an Admin
  // can still log one directly with no request step, exactly as before.

  // The employee's own side (apply, follow, cancel) is LoanRequestRoutes.ts
  // (/api/my-loans, behind users.can_view_loan_request).

  app.get("/api/payroll/advance-requests", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const status = req.query.status ? String(req.query.status) : "pending";
      const conditions: string[] = [];
      const params: any[] = [];
      if (status !== "all") {
        conditions.push("r.status = ?");
        params.push(status);
      }
      const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
      const rows = await queryDB(
        `SELECT r.*, e.name AS employee_name, e.employee_id AS employee_code
         FROM advance_requests r
         JOIN all_employees e ON e.id = r.employee_id
         ${where}
         ORDER BY (r.status = 'pending') DESC, r.created_at DESC`,
        params
      );
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // A Payroll holder's decision. A request still inside its approval
  // chain (chain_status 'in_progress') is decided there first.
  app.post("/api/payroll/advance-requests/:id/decision", authenticateToken, requireAdmin, requireModuleLayer("payroll", "loans_manage"), async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM advance_requests WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Request not found." });
      const request = rows[0];
      if (request.status !== "pending") return res.status(400).json({ error: "This request has already been decided." });
      if (request.chain_status === "in_progress") {
        return res.status(400).json({ error: "This request is still with its approvers (Approve Applications) — it comes here once they approve it." });
      }
      const action = req.body?.action;
      const remarks = typeof req.body?.remarks === "string" ? req.body.remarks.trim().slice(0, 255) : null;
      if (action === "reject") {
        await rejectAdvanceRequest(queryDB, createAlert, Number(request.id), req.user.id, remarks);
        return res.json({ success: true, status: "rejected" });
      }
      if (action !== "approve") return res.status(400).json({ error: "action must be 'approve' or 'reject'." });
      const made = await finalizeAdvanceRequest(queryDB, createAlert, Number(request.id), req.user.id, remarks);
      res.json({ success: true, status: "approved", advance_id: made.advance_id });
    } catch (err: any) {
      res.status(Number.isInteger(err?.statusCode) ? err.statusCode : 500).json({ error: err.message || "Failed to record the decision." });
    }
  });

  // ---- Pending Bonuses (stage a bonus before payroll is generated) --------
  // Fills the other gap called out in the wiring notes: lets
  // BonusIncentiveManagementPanel.tsx "stage" a bonus for an employee who
  // has no payroll run yet for the month. GET .../wizard/attendance-summary
  // below reads these back per employee/month as pending_bonus_amount, and
  // generate/generate-bulk delete the matching rows once the run that used
  // them is actually created, so a staged bonus is never applied twice.
  app.get("/api/payroll/pending-bonuses", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const monthYear = req.query.month_year ? String(req.query.month_year) : null;
      const conditions: string[] = [];
      const params: any[] = [];
      if (monthYear) {
        conditions.push("b.month_year = ?");
        params.push(monthYear);
      }
      const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
      const rows = await queryDB(
        `SELECT b.*, e.name AS employee_name, e.employee_id AS employee_code, e.department
         FROM pending_bonuses b
         JOIN all_employees e ON e.id = b.employee_id
         ${where}
         ORDER BY b.created_at DESC`,
        params
      );
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/payroll/pending-bonuses", authenticateToken, requireAdmin, requireModuleLayer("payroll", "bonus_manage"), async (req: any, res) => {
    try {
      const employeeId = Number(req.body?.employee_id);
      const monthYear = String(req.body?.month_year || "");
      const amount = money(num(req.body?.amount));
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 255) : null;
      if (!employeeId) return res.status(400).json({ error: "employee_id is required." });
      if (!MONTH_YEAR_RE.test(monthYear)) return res.status(400).json({ error: "month_year must be in 'YYYY-MM' format." });
      if (amount <= 0) return res.status(400).json({ error: "Amount must be a positive number." });

      const empRows = await queryDB("SELECT id FROM all_employees WHERE id = ?", [employeeId]);
      if (empRows.length === 0) return res.status(404).json({ error: "Employee not found." });

      const existing = await queryDB("SELECT id FROM payrolls WHERE employee_id = ? AND month_year = ?", [employeeId, monthYear]);
      if (existing.length > 0) {
        return res.status(400).json({ error: "Payroll for this employee/month already exists — apply the bonus directly to that run instead (Bonus & Incentive's main table)." });
      }

      const result = await queryDB(
        `INSERT INTO pending_bonuses (employee_id, month_year, amount, reason, created_by) VALUES (?, ?, ?, ?, ?)`,
        [employeeId, monthYear, amount, reason, req.user.id]
      );
      res.json({ success: true, id: result.insertId });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to stage bonus." });
    }
  });

  app.delete("/api/payroll/pending-bonuses/:id", authenticateToken, requireAdmin, requireModuleLayer("payroll", "bonus_manage"), async (req: any, res) => {
    try {
      const result = await queryDB("DELETE FROM pending_bonuses WHERE id = ?", [req.params.id]);
      if (result.affectedRows === 0) return res.status(404).json({ error: "Pending bonus not found." });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Payroll runs --------------------------------------------------------

  app.get("/api/payroll", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const monthYear = req.query.month_year ? String(req.query.month_year) : null;
      const employeeId = req.query.employee_id ? Number(req.query.employee_id) : null;
      const paymentStatus = req.query.payment_status ? String(req.query.payment_status) : null;
      const conditions: string[] = [];
      const params: any[] = [];
      if (monthYear) {
        conditions.push("p.month_year = ?");
        params.push(monthYear);
      }
      if (employeeId) {
        conditions.push("p.employee_id = ?");
        params.push(employeeId);
      }
      if (paymentStatus) {
        conditions.push("p.payment_status = ?");
        params.push(paymentStatus);
      }
      const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
      const rows = await queryDB(
        `SELECT p.*, e.name AS employee_name, e.employee_id AS employee_code, e.designation, e.department
         FROM payrolls p
         JOIN all_employees e ON e.id = p.employee_id
         ${where}
         ORDER BY p.month_year DESC, e.name ASC`,
        params
      );
      const lines = await loadPayLines(queryDB, rows.map((r: any) => Number(r.id)));
      res.json(rows.map((r: any) => ({ ...r, pay_lines: lines.get(Number(r.id)) || [] })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Whether this account may hold / release salaries (Payroll -> "Salary
  // Hold / Release" layer). Registered before GET /api/payroll/:id.
  app.get("/api/payroll/hold-access", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      res.json({ can_hold: await hasModuleLayer(req.user, "payroll", "salary_hold") });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Hold one employee's salary for a month: the run stays on the list (and
  // its payslip), but can't be Processed or marked Paid until released.
  app.post("/api/payroll/:id/hold", authenticateToken, requireAdmin, requireModuleLayer("payroll", "salary_hold"), async (req: any, res) => {
    try {
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 255) : "";
      if (!reason) return res.status(400).json({ error: "Write the reason for holding this salary." });
      const rows = await queryDB("SELECT id, payment_status, is_held FROM payrolls WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Payroll record not found." });
      if (rows[0].payment_status === "paid") return res.status(400).json({ error: "A Paid salary can't be held." });
      await queryDB(
        "UPDATE payrolls SET is_held = 1, hold_reason = ?, held_by = ?, held_at = NOW(), released_by = NULL, released_at = NULL WHERE id = ?",
        [reason, req.user.id, req.params.id]
      );
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/payroll/:id/release", authenticateToken, requireAdmin, requireModuleLayer("payroll", "salary_hold"), async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT id, is_held FROM payrolls WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Payroll record not found." });
      if (!Number(rows[0].is_held)) return res.status(400).json({ error: "This salary isn't on hold." });
      await queryDB("UPDATE payrolls SET is_held = 0, released_by = ?, released_at = NOW() WHERE id = ?", [req.user.id, req.params.id]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET current policy + full change history (newest first) for the Settings
  // screen — one call gives the form its defaults and the table its rows.
  // Registered BEFORE /api/payroll/:id below: Express matches GET routes in
  // registration order, and :id matches any single path segment — including
  // the literal string "late-policy" — so this route must come first or
  // every call here 404s as "Payroll record not found" (the :id handler's
  // own not-found message), which is exactly what happened until this was
  // moved: AdminDashboard.tsx's safeGet swallowed the 404 silently, so
  // Quick View's Delay/Extreme Delay badges silently stayed "—" for
  // everyone, Superadmin included, not just a module-granted account.
  app.get("/api/payroll/late-policy", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const rows = await queryDB(
        `SELECT lp.*, u.name AS changed_by_name
         FROM late_policy_settings lp LEFT JOIN users u ON u.id = lp.created_by
         ORDER BY lp.effective_date DESC, lp.id DESC`
      );
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to load late policy history." });
    }
  });

  // ---- Salary month setting (Payroll -> Salary Structure Setup) -------------
  // GET: the start day in force now, the current salary month and its dates,
  // and the change history. Anyone with Payroll can read it.
  app.get("/api/payroll/salary-month", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
      const current = await salaryMonthOf(today);
      const period = await getSalaryPeriod(current);
      const history = await queryDB(
        `SELECT s.id, s.start_day, s.effective_month, s.created_at, u.name AS changed_by_name
         FROM salary_month_settings s LEFT JOIN users u ON u.id = s.created_by
         ORDER BY s.effective_month DESC, s.id DESC`
      );
      res.json({
        can_edit: await hasModuleLayer(req.user, "payroll", "salary_month"),
        start_day: period.startDay,
        current_month: current,
        current_period: { start: period.start, end: period.end, days: period.dates.length },
        history
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to load the salary month setting." });
    }
  });

  // POST { start_day: 1-28, effective_month: "YYYY-MM" } — from that salary
  // month on, a month runs from start_day of the month before to the day
  // before start_day (1 = calendar month). Needs Payroll's "Salary Month
  // Setting" layer (server.ts PAYROLL_LAYER_KEYS).
  app.post("/api/payroll/salary-month", authenticateToken, requireAdmin, requireModuleLayer("payroll", "salary_month"), async (req: any, res) => {
    try {
      const startDay = Math.round(num(req.body?.start_day, NaN));
      const effectiveMonth = typeof req.body?.effective_month === "string" ? req.body.effective_month.trim() : "";
      if (!Number.isFinite(startDay) || startDay < 1 || startDay > 28) {
        return res.status(400).json({ error: "The start day must be between 1 and 28." });
      }
      if (!MONTH_YEAR_RE.test(effectiveMonth)) return res.status(400).json({ error: "Pick the first salary month it applies to." });
      const result = await queryDB(
        "INSERT INTO salary_month_settings (start_day, effective_month, created_by) VALUES (?, ?, ?)",
        [startDay, effectiveMonth, req.user.id]
      );
      const period = await getSalaryPeriod(effectiveMonth);
      res.json({ success: true, id: result.insertId, period: { start: period.start, end: period.end, days: period.dates.length } });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to save the salary month setting." });
    }
  });

  app.get("/api/payroll/:id", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const rows = await queryDB(
        `SELECT p.*, e.name AS employee_name, e.employee_id AS employee_code, e.designation, e.department
         FROM payrolls p
         JOIN all_employees e ON e.id = p.employee_id
         WHERE p.id = ?`,
        [req.params.id]
      );
      if (rows.length === 0) return res.status(404).json({ error: "Payroll record not found." });
      // The Bank/MFS split snapshot taken when this row was generated (see
      // buildPaymentSplit/generate-bulk) — [] for a run predating this
      // feature, or one where the employee had no split configured.
      const split = (await loadRunSplits(queryDB, [rows[0]])).get(Number(rows[0].id));
      const lines = await loadPayLines(queryDB, [Number(rows[0].id)]);
      res.json({
        ...rows[0],
        pay_lines: lines.get(Number(rows[0].id)) || [],
        payment_split: split?.splits || []
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Email Payslips -------------------------------------------------------
  // Fills the "Email Payslips" gap called out in docs/changes/PayrollModule_wiring_notes.md
  // for PayslipManagementPanel.tsx. Sends the payslip figures as an HTML
  // email (buildPayslipEmailHtml above) via the shared SMTP mailer
  // (mailer.ts) to the employee's Employee Directory email (falling back to
  // their personal email) — nothing sends if SMTP_* isn't configured in .env,
  // and that's reported back as a normal { error } response rather than a
  // silent failure.

  function payslipPdfAttachment(b64: any, record: any): { filename: string; content: Buffer; contentType: string } | { error: string } | null {
    if (!b64) return null;
    const content = Buffer.from(String(b64).replace(/^data:[^,]*,/, ""), "base64");
    if (content.subarray(0, 5).toString("latin1") !== "%PDF-") return { error: "The payslip PDF is not a valid PDF." };
    if (content.length > 5 * 1024 * 1024) return { error: "The payslip PDF is too big." };
    const name = String(record.employee_name || "Employee").replace(/[^\w]+/g, "_");
    return { filename: `Payslip_${name}_${record.month_year}.pdf`, content, contentType: "application/pdf" };
  }

  app.post("/api/payroll/:id/email", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const rows = await queryDB(
        `SELECT p.*, e.name AS employee_name, e.employee_id AS employee_code, e.designation, e.department,
                e.email AS employee_email, e.personal_email AS employee_personal_email
         FROM payrolls p JOIN all_employees e ON e.id = p.employee_id WHERE p.id = ?`,
        [req.params.id]
      );
      if (rows.length === 0) return res.status(404).json({ error: "Payroll record not found." });
      const record = rows[0];
      record.pay_lines = (await loadPayLines(queryDB, [Number(record.id)])).get(Number(record.id)) || [];
      const to = record.employee_email || record.employee_personal_email;
      if (!to) return res.status(400).json({ error: `${record.employee_name} has no email on file in the Employee Directory.` });

      // The payslip PDF the browser built (lib/payslipPdf.ts — the same file
      // as Payroll -> Payslips -> PDF), attached when sent.
      const pdf = payslipPdfAttachment(req.body?.pdf_base64, record);
      if (pdf && "error" in pdf) return res.status(400).json({ error: pdf.error });
      const result = await sendMail({ to, subject: `Payslip — ${record.month_year}`, html: buildPayslipEmailHtml(record), attachments: pdf && !("error" in pdf) ? [pdf] : undefined });
      if (!result.success) return res.status(400).json({ error: result.error });
      res.json({ success: true, to, attached: !!pdf });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to email payslip." });
    }
  });

  app.post("/api/payroll/email-bulk", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const monthYear = String(req.body?.month_year || "");
      if (!MONTH_YEAR_RE.test(monthYear)) return res.status(400).json({ error: "month_year must be in 'YYYY-MM' format." });
      if (!isMailerConfigured()) {
        return res.status(400).json({ error: "Email sending isn't set up on the server yet — set SMTP_HOST/SMTP_USER/SMTP_PASS in .env, then restart the server." });
      }
      const rows = await queryDB(
        `SELECT p.*, e.name AS employee_name, e.employee_id AS employee_code, e.designation, e.department,
                e.email AS employee_email, e.personal_email AS employee_personal_email
         FROM payrolls p JOIN all_employees e ON e.id = p.employee_id WHERE p.month_year = ?`,
        [monthYear]
      );
      const results: any[] = [];
      const linesByRun = await loadPayLines(queryDB, rows.map((r: any) => Number(r.id)));
      for (const record of rows) {
        record.pay_lines = linesByRun.get(Number(record.id)) || [];
        const to = record.employee_email || record.employee_personal_email;
        if (!to) {
          results.push({ employee_id: record.employee_id, employee_name: record.employee_name, success: false, error: "No email on file." });
          continue;
        }
        const result = await sendMail({ to, subject: `Payslip — ${record.month_year}`, html: buildPayslipEmailHtml(record) });
        results.push({ employee_id: record.employee_id, employee_name: record.employee_name, success: result.success, error: result.error });
      }
      res.json({ month_year: monthYear, results });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to email payslips." });
    }
  });

  // ---- Late Attendance Policy helpers ---------------------------------------
  // Resolves whichever late_policy_settings row was actually in effect for a
  // given month (most recent effective_date on or before that month's 1st) —
  // same "look back to what was true then" resolution salary_structures uses,
  // so re-running payroll math for an old month never picks up today's policy.
  // ---- Salary month helpers -------------------------------------------------
  // Start day in force for a salary month (latest setting whose
  // effective_month is on or before it); 1 = calendar month when none is set.
  async function getSalaryMonthStartDay(monthYear: string): Promise<number> {
    const rows = await queryDB(
      "SELECT start_day FROM salary_month_settings WHERE effective_month <= ? ORDER BY effective_month DESC, id DESC LIMIT 1",
      [monthYear]
    );
    return Math.min(28, Math.max(1, Number(rows?.[0]?.start_day) || 1));
  }
  // A salary month always starts the day after the previous one ended, so
  // the month a new start day takes effect is a one-off shorter (or longer)
  // month — e.g. calendar months until August, then a 26th start from
  // September: August is 1–31 Aug and September 1–25 Sep — and no day is
  // ever counted in two salary months or in none.
  async function getSalaryPeriod(monthYear: string) {
    const startDay = await getSalaryMonthStartDay(monthYear);
    const own = salaryPeriodFor(monthYear, startDay);
    const prev = shiftMonthYear(monthYear, -1);
    const prevEnd = salaryPeriodFor(prev, await getSalaryMonthStartDay(prev)).end;
    const startUtc = Date.parse(`${prevEnd}T00:00:00Z`) + 86400000;
    const endUtc = Date.parse(`${own.end}T00:00:00Z`);
    const dates: string[] = [];
    for (let t = startUtc; t <= endUtc; t += 86400000) dates.push(new Date(t).toISOString().slice(0, 10));
    return { startDay, start: dates[0], end: own.end, dates };
  }
  // The salary month a date falls in: with a 26th start, 26 Sep belongs to
  // the October salary month.
  async function salaryMonthOf(dateStr: string): Promise<string> {
    const calMonth = dateStr.slice(0, 7);
    for (const m of [calMonth, shiftMonthYear(calMonth, 1)]) {
      const p = await getSalaryPeriod(m);
      if (p.start <= dateStr && dateStr <= p.end) return m;
    }
    return calMonth;
  }

  // See arrearForLateLeave above. Per salary month the leave touches whose
  // run is already Processed/Paid: the leave's days that run cut as Absent
  // (cutDaysUnderLeave), at most the days that run cut as
  // Absent/LWP less what earlier late leaves already gave back, priced at
  // that run's own per-day gross. Settled in the first month after it that
  // has no Processed/Paid run yet, in one go.
  closedPayMonthImpl = async (userId, dateStr) => {
    const day = String(dateStr || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
    const emps: any[] = (await queryDB("SELECT id FROM all_employees WHERE user_id = ?", [userId])) || [];
    if (!emps.length) return null;
    const m = await salaryMonthOf(day);
    const ids = emps.map((e: any) => Number(e.id));
    const runs: any[] =
      (await queryDB(`SELECT payment_status FROM payrolls WHERE month_year = ? AND employee_id IN (${ids.map(() => "?").join(",")})`, [m, ...ids])) || [];
    return runs.some((r: any) => r.payment_status === "processed" || r.payment_status === "paid") ? m : null;
  };

  // The days of a leave (inside one salary month) that the run can have cut
  // as Absent: working days on the person's own calendar / Duty Roster with
  // no attendance — a weekend, a holiday or a day they came to work was never
  // cut. A half-day leave's day (its last) gives back half.
  async function cutDaysUnderLeave(employeeId: number, userId: number, from: string, to: string, halfDay: string | null, run: any): Promise<number> {
    const group = (await getEmployeeBranchTypeByEmployeeId(queryDB)).get(employeeId) || (await getEmployeeBranchTypeMap(queryDB)).get(userId) || "head_office";
    const maps = await getHolidayMapsByGroup(queryDB, from, to);
    const holidays = (await loadRoster(queryDB, from, to, [employeeId])).holidaysFor(employeeId, maps[group]);
    const came = new Set<string>();
    const dateOf = (v: any) => String(v instanceof Date ? v.toLocaleDateString("en-CA") : v).slice(0, 10);
    for (const r of await queryDB("SELECT attendance_date FROM attendance WHERE user_id = ? AND attendance_date BETWEEN ? AND ? AND check_in_at IS NOT NULL", [userId, from, to])) came.add(dateOf(r.attendance_date));
    const [emp] = await queryDB("SELECT id, zk_device_pin FROM all_employees WHERE id = ?", [employeeId]);
    if (emp?.zk_device_pin) {
      const punches = await queryDB(
        "SELECT DATE(punch_time) AS attendance_date FROM zk_attendance_logs WHERE punch_time >= ? AND punch_time < DATE_ADD(?, INTERVAL 1 DAY) AND device_user_pin = ? GROUP BY DATE(punch_time)",
        [from, to, emp.zk_device_pin]
      );
      for (const r of punches) came.add(dateOf(r.attendance_date));
    }
    // The site muster roll: present / late came; "leave" was paid already.
    for (const r of await loadSiteEntries(queryDB, from, to, employeeId)) if (["present", "late", "leave"].includes(r.status)) came.add(dateOf(r.attendance_date));
    // A run made before the month was over counted the days still to come as
    // present — unless somebody changed it afterwards.
    const madeOn = run.processed_at && !run.last_edited_by ? dateOf(run.processed_at) : null;
    let days = 0;
    for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
      const d = new Date(t).toISOString().slice(0, 10);
      if (holidays.has(d) || came.has(d) || (madeOn && d > madeOn)) continue;
      days += d === halfDay ? 0.5 : 1;
    }
    return days;
  }

  lateLeaveArrearImpl = async (leaveId, actorId) => {
    const rows: any[] = await queryDB("SELECT * FROM leave_applications WHERE id = ?", [leaveId]);
    const leave = rows.find((r: any) => Number(r.id) === leaveId);
    if (!leave || leave.status !== "approved" || leave.leave_type === "without_pay") return [];
    const emps: any[] = await queryDB("SELECT id FROM all_employees WHERE user_id = ?", [Number(leave.user_id)]);
    const employeeId = Number(emps[0]?.id || 0);
    if (!employeeId) return [];
    const from = String(leave.start_date).slice(0, 10);
    const to = String(leave.end_date).slice(0, 10);
    const runs: any[] = await queryDB("SELECT * FROM payrolls WHERE employee_id = ?", [employeeId]);
    const closed = new Set(runs.filter((r: any) => r.payment_status === "processed" || r.payment_status === "paid").map((r: any) => String(r.month_year)));
    const made: LateLeaveArrear[] = [];
    const firstMonth = await salaryMonthOf(from);
    const lastMonth = await salaryMonthOf(to);
    for (let m = firstMonth; m <= lastMonth; m = shiftMonthYear(m, 1)) {
      const run = runs.find((r: any) => String(r.month_year) === m && (r.payment_status === "processed" || r.payment_status === "paid"));
      if (!run) continue;
      const p = await getSalaryPeriod(m);
      const s = from > p.start ? from : p.start;
      const e = to < p.end ? to : p.end;
      const leaveDays = await cutDaysUnderLeave(employeeId, Number(leave.user_id), s, e, Number(leave.is_half_day) ? to : null, run);
      const workingDays = Math.max(1, Number(run.total_working_days) || 1);
      const perDay = (num(run.basic_amount) + num(run.allowances_total)) / workingDays;
      if (!(perDay > 0) || leaveDays <= 0) continue;
      const earlier: any[] = await queryDB("SELECT * FROM salary_adjustments WHERE employee_id = ? AND kind = 'arrear' AND for_month = ?", [employeeId, m]);
      const mine = earlier.filter((a: any) => a.status !== "cancelled" && String(a.reason || "").startsWith(LATE_LEAVE_ARREAR_PREFIX));
      if (mine.some((a: any) => String(a.reason || "").includes(`#${leaveId})`))) continue;
      const alreadyBack = mine.reduce((t: number, a: any) => t + num(a.total_amount), 0);
      const cutDays = Math.max(0, halfStep(num(run.absent_days)) + halfStep(num(run.lwp_days)));
      const room = money(perDay * cutDays - alreadyBack);
      const amount = Math.min(money(perDay * leaveDays), room);
      if (!(amount > 0)) continue;
      const days = Math.round((amount / perDay) * 100) / 100;
      let start = shiftMonthYear(m, 1);
      while (closed.has(start)) start = shiftMonthYear(start, 1);
      const reason = `${LATE_LEAVE_ARREAR_PREFIX}: ${from === to ? from : `${from} to ${to}`} (${days} day${days === 1 ? "" : "s"}, leave #${leaveId})`;
      await queryDB(
        `INSERT INTO salary_adjustments (employee_id, kind, for_month, total_amount, installment_amount, start_month, reason, status, created_by)
         VALUES (?, 'arrear', ?, ?, ?, ?, ?, 'active', ?)`,
        [employeeId, m, amount, amount, start, reason.slice(0, 500), actorId]
      );
      made.push({ for_month: m, start_month: start, days, amount });
    }
    return made;
  };

  async function getLatePolicyForMonth(monthYear: string) {
    const rows = await queryDB(
      `SELECT * FROM late_policy_settings WHERE effective_date <= ? ORDER BY effective_date DESC, id DESC LIMIT 1`,
      [`${monthYear}-01`]
    );
    return (
      rows[0] || {
        shift_start_time: "09:00:00",
        grace_minutes: 10,
        lates_per_deduction_day: 3,
        extreme_grace_minutes: 60,
        extreme_lates_per_deduction_day: 1
      }
    );
  }

  // For every employee with a linked login, finds each calendar day in
  // [monthStart, monthEnd] where their earliest check-in (Remote GPS or
  // Office ZKTeco, whichever is earlier when both exist) is later than
  // shift_start_time + grace_minutes. Returns a Map<employee_id, string[]> of
  // the actual late dates (not just a count) so a waiver UI can show and
  // toggle each one individually. Holidays and any date already in
  // late_waivers for that employee are excluded before the caller ever sees
  // them, so "late_count" downstream is always the number that should count
  // toward the lates-per-deduction-day threshold.
  //
  // Every late check-in lands in exactly one of two mutually exclusive tiers
  // — "Delay" (past shift_start_time + grace_minutes) or the stricter
  // "Extreme Delay" (past shift_start_time + extreme_grace_minutes) — never
  // both, so a single late morning is never double-counted. Returns both
  // maps so the caller can price/report them separately.
  async function computeLateDatesByEmployee(
    employees: any[],
    monthStart: string,
    monthEnd: string,
    holidayMapsByGroup: Record<HolidayAppliesTo, Map<string, any>>,
    branchTypeByUserId: Map<number, HolidayAppliesTo>,
    policy: any,
    excludeWaivers: boolean = true
  ): Promise<{ lateDatesByEmployee: Map<number, string[]>; extremeLateDatesByEmployee: Map<number, string[]> }> {
    const userIdToEmployeeId = new Map<number, number>();
    for (const e of employees) {
      if (e.user_id) userIdToEmployeeId.set(Number(e.user_id), Number(e.id));
    }
    // Duty Roster (RosterRoutes.ts): an Off day is never late, a rostered
    // shift is a working day even on a calendar Weekend/Holiday, and late is
    // measured from that shift's own start time.
    const roster = await loadRoster(queryDB, monthStart, monthEnd, employees.map((e: any) => Number(e.id)));
    // Head Office and Project-site Employees can each have their own
    // Weekend/Holiday calendar — a date late-marked for one group can be an
    // ordinary working day for the other, so "is this date a holiday" is
    // resolved per-user, never off one shared map.
    const isHolidayForUser = (userId: number, dateStr: string) => {
      const base = holidayMapsByGroup[branchTypeByUserId.get(userId) || "head_office"];
      const employeeId = userIdToEmployeeId.get(userId);
      return !!(employeeId ? roster.holidaysFor(employeeId, base) : base).get(dateStr);
    };

    const userIds = employees.filter((e: any) => e.user_id).map((e: any) => Number(e.user_id));
    const firstCheckInByUserDate = new Map<number, Map<string, Date>>();
    // Remote check-ins kept on their own as well, for night shifts below.
    const remoteFirstByUserDate = new Map<number, Map<string, Date>>();

    if (userIds.length > 0) {
      const placeholders = userIds.map(() => "?").join(",");
      const remoteRows = await queryDB(
        `SELECT user_id, attendance_date, MIN(check_in_at) AS first_check_in
         FROM attendance
         WHERE attendance_date BETWEEN ? AND ? AND check_in_at IS NOT NULL AND user_id IN (${placeholders})
         GROUP BY user_id, attendance_date`,
        [monthStart, monthEnd, ...userIds]
      );
      for (const r of remoteRows) {
        const dateStr = String(r.attendance_date).slice(0, 10);
        if (isHolidayForUser(Number(r.user_id), dateStr)) continue;
        if (!firstCheckInByUserDate.has(r.user_id)) firstCheckInByUserDate.set(r.user_id, new Map());
        firstCheckInByUserDate.get(r.user_id)!.set(dateStr, new Date(r.first_check_in));
        if (!remoteFirstByUserDate.has(Number(r.user_id))) remoteFirstByUserDate.set(Number(r.user_id), new Map());
        remoteFirstByUserDate.get(Number(r.user_id))!.set(dateStr, new Date(r.first_check_in));
      }

      const pinToUserId = new Map<string, number>();
      for (const e of employees) {
        if (e.user_id && e.zk_device_pin) pinToUserId.set(e.zk_device_pin, Number(e.user_id));
      }
      if (pinToUserId.size > 0) {
        const pins = Array.from(pinToUserId.keys());
        const pinPlaceholders = pins.map(() => "?").join(",");
        const officeRows = await queryDB(
          `SELECT device_user_pin, DATE(punch_time) AS attendance_date, MIN(punch_time) AS first_punch
           FROM zk_attendance_logs WHERE punch_time >= ? AND punch_time < DATE_ADD(?, INTERVAL 1 DAY) AND device_user_pin IN (${pinPlaceholders})
           GROUP BY device_user_pin, DATE(punch_time)`,
          [monthStart, monthEnd, ...pins]
        );
        for (const r of officeRows) {
          const dateStr = String(r.attendance_date).slice(0, 10);
          const userId = pinToUserId.get(r.device_user_pin);
          if (!userId) continue;
          if (isHolidayForUser(userId, dateStr)) continue;
          const punchTime = new Date(r.first_punch);
          if (!firstCheckInByUserDate.has(userId)) firstCheckInByUserDate.set(userId, new Map());
          const existing = firstCheckInByUserDate.get(userId)!.get(dateStr);
          // Keep whichever source's check-in was earlier that day.
          if (!existing || punchTime < existing) firstCheckInByUserDate.get(userId)!.set(dateStr, punchTime);
        }

        // Night shifts: the first punch of such a date is usually the
        // previous night's check-out, so the arrival is re-read from that
        // date's punches near the shift's start (nightShiftCheckIn).
        const nightPins = pins.filter((pin) => {
          const employeeId = userIdToEmployeeId.get(pinToUserId.get(pin)!);
          if (!employeeId) return false;
          for (const d of roster.daysOf(employeeId).values()) if (d.shift?.crosses_midnight) return true;
          return false;
        });
        if (nightPins.length) {
          const punchRows = await queryDB(
            `SELECT device_user_pin, punch_time FROM zk_attendance_logs
             WHERE punch_time >= ? AND punch_time < DATE_ADD(?, INTERVAL 1 DAY) AND device_user_pin IN (${nightPins.map(() => "?").join(",")})`,
            [monthStart, monthEnd, ...nightPins]
          );
          const punchesByUserDate = new Map<string, Date[]>();
          for (const r of punchRows) {
            const userId = pinToUserId.get(r.device_user_pin);
            if (!userId) continue;
            const t = new Date(r.punch_time);
            const key = `${userId}|${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
            if (!punchesByUserDate.has(key)) punchesByUserDate.set(key, []);
            punchesByUserDate.get(key)!.push(t);
          }
          for (const pin of nightPins) {
            const userId = pinToUserId.get(pin)!;
            const employeeId = userIdToEmployeeId.get(userId)!;
            for (const [dateStr, d] of roster.daysOf(employeeId)) {
              if (!d.shift?.crosses_midnight || dateStr < monthStart || dateStr > monthEnd) continue;
              const office = nightShiftCheckIn(punchesByUserDate.get(`${userId}|${dateStr}`) || [], d.shift);
              const remote = remoteFirstByUserDate.get(userId)?.get(dateStr) || null;
              const arrival = office && remote ? (office < remote ? office : remote) : office || remote;
              if (!firstCheckInByUserDate.has(userId)) firstCheckInByUserDate.set(userId, new Map());
              if (arrival) firstCheckInByUserDate.get(userId)!.set(dateStr, arrival);
              else firstCheckInByUserDate.get(userId)!.delete(dateStr);
            }
          }
        }
      }
    }

    // Waivers for this window, keyed the same "employeeId_date" way so a
    // lookup is a single Set.has() per day below. The drill-down view passes
    // excludeWaivers=false so it can show already-waived days too (flagged
    // separately) instead of silently dropping them.
    let waivedKeys = new Set<string>();
    if (excludeWaivers) {
      const waiverRows = await queryDB(
        `SELECT employee_id, waiver_date FROM late_waivers WHERE waiver_date BETWEEN ? AND ?`,
        [monthStart, monthEnd]
      );
      waivedKeys = new Set<string>(waiverRows.map((w: any) => `${w.employee_id}_${String(w.waiver_date).slice(0, 10)}`));
    }

    // Re-keyed by Employee, so Site Attendance (supervisor muster roll —
    // Employees who may have no login at all) can join in: a Late / Present
    // entry with an arrival time counts like any other first check-in.
    const firstCheckInByEmployeeDate = new Map<number, Map<string, Date>>();
    for (const [userId, dateMap] of firstCheckInByUserDate.entries()) {
      const employeeId = userIdToEmployeeId.get(userId);
      if (employeeId) firstCheckInByEmployeeDate.set(employeeId, new Map(dateMap));
    }
    const employeeIds = new Set<number>(employees.map((e: any) => Number(e.id)));
    const siteEntries = (await loadSiteEntries(queryDB, monthStart, monthEnd)).filter(
      (r: any) => employeeIds.has(Number(r.employee_id)) && r.in_time && (r.status === "late" || r.status === "present")
    );
    if (siteEntries.length) {
      const groupByEmployee = await getEmployeeBranchTypeByEmployeeId(queryDB);
      for (const r of siteEntries) {
        const employeeId = Number(r.employee_id);
        const dateStr = String(r.attendance_date instanceof Date ? r.attendance_date.toLocaleDateString("en-CA") : r.attendance_date).slice(0, 10);
        if (roster.holidaysFor(employeeId, holidayMapsByGroup[groupByEmployee.get(employeeId) || "head_office"]).get(dateStr)) continue;
        const at = new Date(`${dateStr}T${String(r.in_time).slice(0, 5)}:00`);
        if (!firstCheckInByEmployeeDate.has(employeeId)) firstCheckInByEmployeeDate.set(employeeId, new Map());
        const existing = firstCheckInByEmployeeDate.get(employeeId)!.get(dateStr);
        if (!existing || at < existing) firstCheckInByEmployeeDate.get(employeeId)!.set(dateStr, at);
      }
    }

    const lateDatesByEmployee = new Map<number, string[]>();
    const extremeLateDatesByEmployee = new Map<number, string[]>();
    for (const [employeeId, dateMap] of firstCheckInByEmployeeDate.entries()) {
      for (const [dateStr, checkInAt] of dateMap.entries()) {
        if (waivedKeys.has(`${employeeId}_${dateStr}`)) continue;
        // The rostered shift's start (and grace) when there is one, else the
        // Late Attendance Policy's.
        const th = lateThresholds(policy, roster.shiftOn(employeeId, dateStr));
        const minutesOfDay = checkInAt.getHours() * 60 + checkInAt.getMinutes();
        if (minutesOfDay > th.extreme) {
          if (!extremeLateDatesByEmployee.has(employeeId)) extremeLateDatesByEmployee.set(employeeId, []);
          extremeLateDatesByEmployee.get(employeeId)!.push(dateStr);
        } else if (minutesOfDay > th.delay) {
          if (!lateDatesByEmployee.has(employeeId)) lateDatesByEmployee.set(employeeId, []);
          lateDatesByEmployee.get(employeeId)!.push(dateStr);
        }
      }
    }
    for (const dates of lateDatesByEmployee.values()) dates.sort();
    for (const dates of extremeLateDatesByEmployee.values()) dates.sort();
    return { lateDatesByEmployee, extremeLateDatesByEmployee };
  }

  // POST always INSERTs a new row (history preserved) rather than updating
  // the existing one in place — identical reasoning to salary_structures: a
  // month that already had payroll generated under the old policy must stay
  // explainable, and a future-dated effective_date lets Admin schedule a
  // change in advance.
  app.post("/api/payroll/late-policy", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const shiftStart = typeof req.body?.shift_start_time === "string" ? req.body.shift_start_time.trim() : "";
      const graceMinutes = Math.round(num(req.body?.grace_minutes, NaN));
      const latesPerDay = Math.round(num(req.body?.lates_per_deduction_day, NaN));
      const extremeGraceMinutes = Math.round(num(req.body?.extreme_grace_minutes, NaN));
      const extremeLatesPerDay = Math.round(num(req.body?.extreme_lates_per_deduction_day, NaN));
      const effectiveDate = typeof req.body?.effective_date === "string" ? req.body.effective_date.trim() : "";

      if (!/^\d{2}:\d{2}(:\d{2})?$/.test(shiftStart)) {
        return res.status(400).json({ error: "shift_start_time must be in HH:MM format." });
      }
      if (!Number.isFinite(graceMinutes) || graceMinutes < 0) {
        return res.status(400).json({ error: "grace_minutes must be a non-negative number." });
      }
      if (!Number.isFinite(latesPerDay) || latesPerDay < 1) {
        return res.status(400).json({ error: "lates_per_deduction_day must be at least 1." });
      }
      if (!Number.isFinite(extremeGraceMinutes) || extremeGraceMinutes < 0) {
        return res.status(400).json({ error: "extreme_grace_minutes must be a non-negative number." });
      }
      if (extremeGraceMinutes <= graceMinutes) {
        return res.status(400).json({ error: "Extreme Delay's grace period must be greater than Delay's grace period." });
      }
      // 0 = Extreme Delay has no deduction of its own; it counts with the lates (lateDeductionsFor).
      if (!Number.isFinite(extremeLatesPerDay) || extremeLatesPerDay < 0) {
        return res.status(400).json({ error: "extreme_lates_per_deduction_day must be 0 or more." });
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) {
        return res.status(400).json({ error: "effective_date must be in YYYY-MM-DD format." });
      }

      const normalizedTime = shiftStart.length === 5 ? `${shiftStart}:00` : shiftStart;
      const result = await queryDB(
        `INSERT INTO late_policy_settings
           (shift_start_time, grace_minutes, lates_per_deduction_day, extreme_grace_minutes, extreme_lates_per_deduction_day, effective_date, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [normalizedTime, graceMinutes, latesPerDay, extremeGraceMinutes, extremeLatesPerDay, effectiveDate, req.user.id]
      );
      res.json({ success: true, id: result.insertId });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to save late policy." });
    }
  });

  // Per-employee, per-day drill-down for one month — backs the "View Late
  // Days" modal, showing every late date plus whether it's currently waived,
  // so HR can toggle a specific day on/off without affecting any other day.
  app.get("/api/payroll/late-summary/:employeeId", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const employeeId = Number(req.params.employeeId);
      const requested = req.query.month_year ? String(req.query.month_year) : "";
      const monthYear = MONTH_YEAR_RE.test(requested) ? requested : new Date().toISOString().slice(0, 7);
      // The salary month's own dates (1st..last day, or e.g. 26 Aug..25 Sep
      // with a 26th start — see salary_month_settings).
      const period = await getSalaryPeriod(monthYear);
      const monthStart = period.start;
      const monthEnd = period.end;

      const empRows = await queryDB(
        "SELECT id, name, employee_id AS employee_code, user_id, zk_device_pin FROM all_employees WHERE id = ?",
        [employeeId]
      );
      if (empRows.length === 0) return res.status(404).json({ error: "Employee not found." });

      const holidayMapsByGroup = await getHolidayMapsByGroup(queryDB, monthStart, monthEnd);
      const branchTypeByUserId = await getEmployeeBranchTypeMap(queryDB);
      const policy = await getLatePolicyForMonth(monthYear);

      // Reuse the same computation but unwaived (pass no waivers) so this
      // view can show every raw late day, including already-waived ones,
      // then mark which are currently waived separately.
      const allWaivers = await queryDB(
        "SELECT id, waiver_date, reason, attachment_name FROM late_waivers WHERE employee_id = ? AND waiver_date BETWEEN ? AND ?",
        [employeeId, monthStart, monthEnd]
      );
      const waiverByDate = new Map<string, any>(allWaivers.map((w: any) => [String(w.waiver_date).slice(0, 10), w]));

      const { lateDatesByEmployee, extremeLateDatesByEmployee } = await computeLateDatesByEmployee(
        [empRows[0]], monthStart, monthEnd, holidayMapsByGroup, branchTypeByUserId, policy, false
      );
      const rawLateDates: string[] = lateDatesByEmployee.get(employeeId) || [];
      const rawExtremeLateDates: string[] = extremeLateDatesByEmployee.get(employeeId) || [];

      const days = rawLateDates.map((d) => ({
        date: d,
        extreme: false,
        waived: waiverByDate.has(d),
        waiver_id: waiverByDate.get(d)?.id || null,
        reason: waiverByDate.get(d)?.reason || null,
        attachment_name: waiverByDate.get(d)?.attachment_name || null
      }));
      const extremeDays = rawExtremeLateDates.map((d) => ({
        date: d,
        extreme: true,
        waived: waiverByDate.has(d),
        waiver_id: waiverByDate.get(d)?.id || null,
        reason: waiverByDate.get(d)?.reason || null,
        attachment_name: waiverByDate.get(d)?.attachment_name || null
      }));
      const countedLate = days.filter((d) => !d.waived).length;
      const countedExtremeLate = extremeDays.filter((d) => !d.waived).length;

      res.json({
        employee_id: employeeId,
        month_year: monthYear,
        period_start: monthStart,
        period_end: monthEnd,
        policy: {
          shift_start_time: policy.shift_start_time,
          grace_minutes: policy.grace_minutes,
          lates_per_deduction_day: policy.lates_per_deduction_day,
          extreme_grace_minutes: policy.extreme_grace_minutes,
          extreme_lates_per_deduction_day: policy.extreme_lates_per_deduction_day
        },
        days: [...days, ...extremeDays].sort((a, b) => a.date.localeCompare(b.date)),
        late_count: countedLate,
        deduction_days: lateDeductionsFor(countedLate, countedExtremeLate, policy).late,
        extreme_late_count: countedExtremeLate,
        extreme_deduction_days: lateDeductionsFor(countedLate, countedExtremeLate, policy).extreme,
        lates_combined: lateDeductionsFor(0, 0, policy).combined
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to load late-day details." });
    }
  });

  // Self-service counterpart to the two Admin-only endpoints above: the
  // CALLER'S OWN attendance standing for a month, so an employee can see the
  // Delay/Extreme Delay count that's going to cost them salary while there's
  // still time to do something about it, instead of meeting it for the first
  // time as a deduction line on their payslip.
  //
  // Deliberately NOT requireAdmin/requireModule("payroll"): it resolves the
  // employee from the authenticated user (all_employees.user_id = req.user.id)
  // and never accepts an employee id from the request, so it can only ever
  // report on the caller themselves.
  //
  // Every figure is computed with the same helpers, policy and waivers the
  // payroll wizard uses (getHolidayMap / getLatePolicyForMonth /
  // computeLateDatesByEmployee), because a number here that disagreed with the
  // eventual deduction would be worse than showing nothing at all.
  // The salary month's dates (e.g. January = 26 Dec .. 25 Jan with a 26th
  // start; salary_month_settings) for the Timesheet's month view, and the
  // salary month today falls in. Only these dates: the same calendar every
  // account's own Dashboard card already shows, nothing about anyone's pay.
  // ?months=YYYY-MM,YYYY-MM (up to 24).
  app.get("/api/salary-periods", authenticateToken, async (req: any, res) => {
    try {
      const current = await salaryMonthOf(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }));
      const months = [...new Set(String(req.query.months || "").split(",").map((m) => m.trim()).filter((m) => MONTH_YEAR_RE.test(m)))].slice(0, 24);
      if (!months.includes(current)) months.push(current);
      const periods: Record<string, { start: string; end: string }> = {};
      for (const m of months) {
        const p = await getSalaryPeriod(m);
        periods[m] = { start: p.start, end: p.end };
      }
      res.json({ current, periods });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/my-attendance-summary", authenticateToken, async (req: any, res) => {
    try {
      const requested = req.query.month_year ? String(req.query.month_year) : "";
      // Default: the salary month today falls in (with a 26th start, 26 Sep
      // onwards is already the October salary month).
      const monthYear = MONTH_YEAR_RE.test(requested)
        ? requested
        : await salaryMonthOf(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }));
      // The salary month's own dates (1st..last day, or e.g. 26 Aug..25 Sep
      // with a 26th start — see salary_month_settings).
      const period = await getSalaryPeriod(monthYear);
      const monthStart = period.start;
      const monthEnd = period.end;

      const empRows = await queryDB(
        "SELECT id, user_id, zk_device_pin, joining_date FROM all_employees WHERE user_id = ? LIMIT 1",
        [req.user.id]
      );
      // No Employee record is linked to this login, so there's no payroll
      // identity to report on — say so plainly rather than 404, and let the
      // caller render nothing.
      if (empRows.length === 0) return res.json({ linked: false, month_year: monthYear });
      const employee = empRows[0];

      const branchTypeByUserId = await getEmployeeBranchTypeMap(queryDB, Number(employee.user_id));
      const myGroup: HolidayAppliesTo = branchTypeByUserId.get(Number(employee.user_id)) || "head_office";
      // This person's calendar with their Duty Roster laid over it (an Off
      // day is not a working day; a rostered shift on a Weekend is).
      const holidayMap = (await loadRoster(queryDB, monthStart, monthEnd, [Number(employee.id)])).holidaysFor(Number(employee.id), await getHolidayMap(queryDB, monthStart, monthEnd, myGroup));
      // Days before this person's Joining Date aren't theirs to attend — they
      // count as neither working days nor Absent, so someone who joins on the
      // 28th doesn't open their dashboard to 27 days "absent".
      const joiningDate = employee.joining_date ? String(employee.joining_date).slice(0, 10) : null;
      const isWorkingDay = (dateStr: string) => !holidayMap.has(dateStr) && (!joiningDate || dateStr >= joiningDate);
      let workingDays = 0;
      for (const dateStr of period.dates) {
        if (isWorkingDay(dateStr)) workingDays++;
      }
      if (!joiningDate) workingDays = Math.max(1, workingDays);

      // Present days — the same two sources the payroll wizard reads: Remote
      // Attendance check-ins, plus Office (ZKTeco) punches for any day with no
      // remote row. Held in a Set so a day recorded in both counts once.
      const presentDays = new Set<string>();
      const remoteRows = await queryDB(
        `SELECT attendance_date FROM attendance
         WHERE user_id = ? AND attendance_date BETWEEN ? AND ? AND check_in_at IS NOT NULL`,
        [employee.user_id, monthStart, monthEnd]
      );
      for (const r of remoteRows) {
        const dateStr = String(r.attendance_date).slice(0, 10);
        if (!holidayMap.has(dateStr)) presentDays.add(dateStr);
      }
      if (employee.zk_device_pin) {
        const officeRows = await queryDB(
          `SELECT DATE(punch_time) AS attendance_date FROM zk_attendance_logs
           WHERE device_user_pin = ? AND punch_time >= ? AND punch_time < DATE_ADD(?, INTERVAL 1 DAY)
           GROUP BY DATE(punch_time)`,
          [employee.zk_device_pin, monthStart, monthEnd]
        );
        for (const r of officeRows) {
          const dateStr = String(r.attendance_date).slice(0, 10);
          if (!holidayMap.has(dateStr)) presentDays.add(dateStr);
        }
      }

      // Approved Leave overlapping this month, clipped to the part that
      // actually falls inside it (a range can straddle two months).
      let leaveDays = 0;
      const leaveRows = await queryDB(
        `SELECT start_date, end_date FROM leave_applications
         WHERE user_id = ? AND status = 'approved' AND start_date <= ? AND end_date >= ?`,
        [employee.user_id, monthEnd, monthStart]
      );
      // Only working days without attendance count as leave (a Friday or
      // holiday inside the leave isn't a working day lost) — same rule as
      // the payroll wizard's attendance summary.
      const leaveDates = new Set<string>();
      for (const l of leaveRows) {
        const start = String(l.start_date).slice(0, 10);
        const end = String(l.end_date).slice(0, 10);
        for (const d of period.dates) if (d >= start && d <= end && !holidayMap.has(d) && !presentDays.has(d)) leaveDates.add(d);
      }
      leaveDays = Math.min(workingDays, leaveDates.size);

      const policy = await getLatePolicyForMonth(monthYear);
      // Single-employee call — both Record keys point at the same
      // already-myGroup-scoped holidayMap above, since whichever one
      // computeLateDatesByEmployee's internal per-user lookup picks for
      // this one employee resolves to the correct map either way.
      const { lateDatesByEmployee, extremeLateDatesByEmployee } = await computeLateDatesByEmployee(
        [employee], monthStart, monthEnd, { head_office: holidayMap, project_site: holidayMap }, branchTypeByUserId, policy
      );
      // Keyed by Number(e.id) inside computeLateDatesByEmployee, so look it up
      // the same way rather than with whatever type the driver handed back.
      const lateCount = lateDatesByEmployee.get(Number(employee.id))?.length || 0;
      const extremeLateCount = extremeLateDatesByEmployee.get(Number(employee.id))?.length || 0;
      const latesPerDay = Number(policy.lates_per_deduction_day || 1);
      const extremeLatesPerDay = extremePerDayOf(policy);
      const deducted = lateDeductionsFor(lateCount, extremeLateCount, policy);

      // Working days elapsed so far. For the month in progress, counting the
      // whole month would report every day still to come as a day not yet
      // attended, which reads as alarming and isn't true yet; a past month
      // just uses the full figure. Local Y/M/D rather than toISOString(),
      // which is UTC and rolls back a day for timezones ahead of it (see the
      // same note on toDateOnly in server.ts).
      // Today in Dhaka (the server's own clock may be UTC). A working day
      // with no check-in — today included — counts as Absent.
      const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
      let workingDaysSoFar = workingDays;
      if (today >= monthStart && today <= monthEnd) {
        let elapsed = 0;
        for (const dateStr of period.dates) {
          if (dateStr > today) break;
          if (isWorkingDay(dateStr)) elapsed++;
        }
        workingDaysSoFar = joiningDate ? elapsed : Math.max(1, elapsed);
      }

      // Absence — working days elapsed so far, minus days actually present
      // and days on approved Leave. A Delay/Extreme Delay day still counts as
      // present (it's a late check-in, not a missed day), so this is purely
      // "didn't show up and wasn't on approved Leave," floored at 0 since a
      // day recorded as both present and on Leave (edge case) shouldn't go
      // negative.
      const absentDays = Math.max(0, workingDaysSoFar - presentDays.size - leaveDays);

      res.json({
        linked: true,
        month_year: monthYear,
        period_start: monthStart,
        period_end: monthEnd,
        working_days: workingDays,
        working_days_so_far: workingDaysSoFar,
        present_days: presentDays.size,
        leave_days: leaveDays,
        absent_days: absentDays,
        late_count: lateCount,
        late_deduction_days: deducted.late,
        extreme_late_count: extremeLateCount,
        extreme_late_deduction_days: deducted.extreme,
        lates_combined: deducted.combined,
        policy: {
          shift_start_time: policy.shift_start_time,
          grace_minutes: policy.grace_minutes,
          lates_per_deduction_day: latesPerDay,
          extreme_grace_minutes: policy.extreme_grace_minutes,
          extreme_lates_per_deduction_day: extremeLatesPerDay
        }
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to load your attendance summary." });
    }
  });

  // Self Service -> Timesheet: which of this account's own days in
  // [from, to] were a Delay or an Extreme Delay, using the same per-month
  // late policy, holiday calendar, office punches and waivers the payroll
  // wizard and the month summary above use. Returns { "YYYY-MM-DD": "delay" |
  // "extreme" }; days that weren't late are simply absent from the map.
  app.get("/api/my-late-days", authenticateToken, async (req: any, res) => {
    try {
      const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
      const from = String(req.query.from || "");
      const to = String(req.query.to || "");
      if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) {
        return res.status(400).json({ error: "from and to must be YYYY-MM-DD dates, from on or before to." });
      }
      const empRows = await queryDB("SELECT id, user_id, zk_device_pin FROM all_employees WHERE user_id = ? LIMIT 1", [req.user.id]);
      if (empRows.length === 0) return res.json({ linked: false, days: {} });
      const employee = empRows[0];
      const branchTypeByUserId = await getEmployeeBranchTypeMap(queryDB, Number(employee.user_id));
      const myGroup: HolidayAppliesTo = branchTypeByUserId.get(Number(employee.user_id)) || "head_office";

      const days: Record<string, "delay" | "extreme"> = {};
      // Policy can change month to month, so resolve each salary month on its
      // own (capped at 14 — the Timesheet range is at most a year).
      let monthYear = await salaryMonthOf(from);
      for (let i = 0; i < 14; i++) {
        const period = await getSalaryPeriod(monthYear);
        if (period.start > to) break;
        const monthStart = period.start < from ? from : period.start;
        const monthEnd = period.end > to ? to : period.end;
        const holidayMap = (await loadRoster(queryDB, monthStart, monthEnd, [Number(employee.id)])).holidaysFor(Number(employee.id), await getHolidayMap(queryDB, monthStart, monthEnd, myGroup));
        const policy = await getLatePolicyForMonth(monthYear);
        const { lateDatesByEmployee, extremeLateDatesByEmployee } = await computeLateDatesByEmployee(
          [employee], monthStart, monthEnd, { head_office: holidayMap, project_site: holidayMap }, branchTypeByUserId, policy
        );
        for (const d of lateDatesByEmployee.get(Number(employee.id)) || []) days[d] = "delay";
        for (const d of extremeLateDatesByEmployee.get(Number(employee.id)) || []) days[d] = "extreme";
        monthYear = shiftMonthYear(monthYear, 1);
      }
      res.json({ linked: true, days });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to load your late days." });
    }
  });

  // Attendance Reports -> who came late on one day (Delay / Extreme Delay),
  // by the same late policy, holiday calendars, office punches and waivers
  // payroll uses. Needs the "Late list" layer of Attendance Reports
  // (explicit-only) and keeps to that account's Departments. Read by the
  // CredenceHR AI Assistant ("aj ke ke late").
  // Monthly Attendance Report -> Department Summary: per department, how many
  // were Present / Absent / on Leave / Delay / Extreme Delay — on one day
  // (?mode=day&date=) or added up over a month (?mode=month&year=&month=,
  // person-days). Present / Absent / Leave come from the Monthly report
  // itself (computeMonthlyReport: same holidays, roster, leave, joining date
  // and Department scope); Delay / Extreme Delay from the late policy payroll
  // uses (computeLateDatesByEmployee). Delay days are also Present days.
  // ?departments=A,B narrows; active employees only. Needs the Attendance
  // Reports layer "dept_summary". Returns the totals per department and one
  // row per person (for "who is it" and the Excel export).
  // ---- Attendance Report Builder (Monthly Attendance Report -> Custom Report)
  // One row per person per day in [from, to] (at most 92 days) with every
  // attendance fact — status, In / Out, hours, Delay / Extreme Delay and
  // minutes late, early leave, overtime, missing Out, shift, source,
  // project, leave type, holiday — filtered by any conditions on any of them
  // ("In after 09:05", "Out before 18:00", "hours < 8", "status absent"),
  // shown as detail rows or summarised by employee / department /
  // designation / date with "only groups where late >= 3". Present / Absent /
  // Leave come from the Monthly report (computeMonthlyReport: holidays,
  // roster, leave, joining date, Department scope); Delay / Extreme Delay
  // from payroll's late policy; shift start / end from the Duty Roster, else
  // the late policy's start and the office end time given (default 18:00).
  // Needs the Attendance Reports layer "custom_report".
  const CR_FIELDS: Record<string, "time" | "number" | "enum" | "text" | "bool" | "date"> = {
    date: "date", weekday: "enum", employee_name: "text", employee_code: "text", designation: "text", department: "text", status: "enum",
    in_time: "time", out_time: "time", work_hours: "number", late: "enum", late_minutes: "number", early_leave_minutes: "number",
    overtime_minutes: "number", missing_out: "bool", shift: "text", shift_start: "time", shift_end: "time", source: "enum", project: "text", leave_type: "text", holiday: "text",
    employment_category: "text", office_type: "enum", branch: "text"
  };
  const CR_GROUPS = ["none", "employee", "department", "designation", "employment_category", "office_type", "branch", "date", "weekday", "status"];
  const CR_METRICS = ["employees", "days", "present", "absent", "leave", "leave_pending", "late", "delay", "extreme", "missing_out", "early_leave", "overtime_days", "avg_in", "avg_out", "avg_hours", "total_ot_hours", "attendance_pct"];
  const minOf = (hm: string | null) => (hm && /^\d{1,2}:\d{2}/.test(hm) ? Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5)) : null);
  const hmOf = (m: number | null) => (m == null || !Number.isFinite(m) ? null : `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(Math.round(m) % 60).padStart(2, "0")}`);
  const timeOf = (v: any) => /(\d{2}:\d{2})/.exec(String(v || ""))?.[1] || null;

  // filters: the Monthly Attendance Report's own (departments, branch_ids,
  // project_ids, branch_type, user_id, status) — passed to computeMonthlyReport.
  async function attendanceCustomRows(user: any, from: string, to: string, officeEnd: string, filters: Record<string, any> = {}) {
    const months: string[] = [];
    for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = shiftMonthYear(m, 1)) months.push(m);
    const people = new Map<number, any>();
    const days: { uid: number; d: any }[] = [];
    for (const m of months) {
      const rep = await computeMonthlyReport(user, { status: "active", ...filters, year: Number(m.slice(0, 4)), month: Number(m.slice(5, 7)) });
      for (const u of rep.users || []) {
        people.set(Number(u.user_id), u);
        for (const d of u.days || []) if (d.date >= from && d.date <= to && !d.future && !d.before_joining) days.push({ uid: Number(u.user_id), d });
      }
    }
    const uids = [...people.keys()];
    const emps: any[] = uids.length
      ? ((await queryDB(
          `SELECT ae.id, ae.name, ae.employee_id AS employee_code, ae.designation, ae.department, ae.user_id, ae.zk_device_pin, ae.company_id, ae.employment_category, b.branch_name, b.branch_type FROM all_employees ae LEFT JOIN branches b ON b.id = ae.branch_id WHERE ae.user_id IN (${uids.map(() => "?").join(",")}) ORDER BY ae.is_active ASC`,
          uids
        )) || []).filter((e: any) => Number(e.company_id ?? 1) === activeCompanyId())
      : [];
    const empByUser = new Map<number, any>(emps.map((e: any) => [Number(e.user_id), e]));
    const roster = await loadRoster(queryDB, from, to, emps.map((e: any) => Number(e.id)));
    // Delay / Extreme Delay and each salary month's late policy.
    const late = new Map<string, "delay" | "extreme">();
    const policyByDate = new Map<string, any>();
    if (emps.length) {
      const holidayMapsByGroup = await getHolidayMapsByGroup(queryDB, from, to);
      const branchTypeByUserId = await getEmployeeBranchTypeMap(queryDB);
      let monthYear = await salaryMonthOf(from);
      for (let i = 0; i < 6; i++) {
        const period = await getSalaryPeriod(monthYear);
        if (period.start > to) break;
        const a = period.start < from ? from : period.start;
        const b = period.end > to ? to : period.end;
        if (a <= b) {
          const policy = await getLatePolicyForMonth(monthYear);
          for (let d = a; d <= b; d = new Date(Date.parse(d + "T00:00:00Z") + 864e5).toISOString().slice(0, 10)) policyByDate.set(d, policy);
          const { lateDatesByEmployee, extremeLateDatesByEmployee } = await computeLateDatesByEmployee(emps, a, b, holidayMapsByGroup, branchTypeByUserId, policy);
          for (const e of emps) {
            for (const d of lateDatesByEmployee.get(Number(e.id)) || []) late.set(`${e.user_id}|${d}`, "delay");
            for (const d of extremeLateDatesByEmployee.get(Number(e.id)) || []) late.set(`${e.user_id}|${d}`, "extreme");
          }
        }
        monthYear = shiftMonthYear(monthYear, 1);
      }
    }
    const WD = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const endDefault = minOf(officeEnd) ?? 18 * 60;
    return days.map(({ uid, d }) => {
      const u = people.get(uid);
      const e = empByUser.get(uid) || {};
      const rd = e.id ? roster.get(Number(e.id), d.date) : undefined;
      const shift = rd && !rd.is_off ? rd.shift : null;
      const policy = policyByDate.get(d.date);
      const startMin = shift ? minOf(timeOf(shift.start_time)) : minOf(timeOf(policy?.shift_start_time) || "09:00");
      const endMin = shift ? minOf(timeOf(shift.end_time)) : endDefault;
      const inT = timeOf(d.check_in_at);
      const outT = timeOf(d.check_out_at);
      const outNext = !!(d.check_out_at && String(d.check_out_at).slice(0, 10) > d.date);
      const inM = minOf(inT);
      const outM = outT ? minOf(outT)! + (outNext ? 1440 : 0) : null;
      // "leave_pending": a Leave Application not yet approved — neither Leave
      // nor Absent, and left out of the working days for Attendance %.
      const status = d.present ? "present" : d.day_type ? (d.day_type === "weekend" ? "weekend" : d.day_type === "off" ? "off" : "holiday") : d.leave_type ? "leave" : d.leave_pending ? "leave_pending" : "absent";
      const lateKind = d.present ? late.get(`${uid}|${d.date}`) || "none" : "none";
      const endAdj = endMin != null && startMin != null && endMin < startMin ? endMin + 1440 : endMin;
      // Worked on a rostered Off day / Weekend / Holiday: never late or
      // early, and every minute worked is overtime (as payroll counts it).
      const offDay = !!(rd?.is_off || (!shift && d.day_type));
      const worked = inM != null && outM != null && outM > inM ? outM - inM : 0;
      return {
        date: d.date,
        weekday: WD[new Date(d.date + "T00:00:00Z").getUTCDay()],
        user_id: uid,
        employee_name: e.name || u?.user_name || "",
        employee_code: e.employee_code || "",
        designation: e.designation || "",
        department: u?.department || e.department || "No department",
        // Management / Non-Management (Employee record), Head Office / Project
        // Side and the Branch / Site — for the builder's filters and group-by.
        employment_category: e.employment_category || "",
        office_type: e.branch_type === "project_site" ? "Project Side" : "Head Office",
        branch: e.branch_name || "",
        status,
        in_time: inT,
        out_time: outT,
        work_hours: inM != null && outM != null && outM > inM ? Math.round(((outM - inM) / 60) * 100) / 100 : null,
        late: lateKind,
        late_minutes: !offDay && inM != null && startMin != null && inM > startMin ? inM - startMin : 0,
        early_leave_minutes: !offDay && outM != null && endAdj != null && outM < endAdj ? endAdj - outM : 0,
        overtime_minutes: offDay ? worked : outM != null && endAdj != null && outM > endAdj ? outM - endAdj : 0,
        missing_out: !!(d.present && inT && !outT),
        shift: shift ? shift.name : rd?.is_off ? "Off" : "",
        shift_start: hmOf(startMin),
        shift_end: hmOf(endMin),
        source: d.source || "",
        project: d.project_name || "",
        leave_type: d.leave_type || d.leave_pending || "",
        leave_half: !!d.leave_half,
        holiday: d.holiday_title || "",
        remarks: [d.check_in_remarks, d.check_out_remarks].filter(Boolean).join(" · ")
      };
    });
  }

  const crMatch = (row: any, c: { field: string; op: string; value?: any; value2?: any }) => {
    const type = CR_FIELDS[c.field];
    const v = row[c.field];
    if (!type) return true;
    if (c.op === "is_empty") return v === null || v === "" || v === undefined;
    if (c.op === "not_empty") return !(v === null || v === "" || v === undefined);
    if (type === "bool") return c.op === "is_false" ? !v : !!v;
    if (type === "time") {
      const m = minOf(v);
      const a = minOf(String(c.value || ""));
      const b = minOf(String(c.value2 || ""));
      if (m == null || a == null) return false;
      if (c.op === "after") return m > a;
      if (c.op === "at_or_after") return m >= a;
      if (c.op === "before") return m < a;
      if (c.op === "at_or_before") return m <= a;
      if (c.op === "between") return b != null && m >= a && m <= b;
      return false;
    }
    if (type === "number") {
      const n = Number(v);
      const a = Number(c.value);
      if (v === null || v === undefined || !Number.isFinite(n) || !Number.isFinite(a)) return false;
      return c.op === "gt" ? n > a : c.op === "gte" ? n >= a : c.op === "lt" ? n < a : c.op === "lte" ? n <= a : c.op === "eq" ? n === a : c.op === "between" ? n >= a && n <= Number(c.value2) : false;
    }
    if (type === "date") {
      const a = String(c.value || "");
      return c.op === "after" ? v > a : c.op === "before" ? v < a : c.op === "eq" ? v === a : true;
    }
    const list = (Array.isArray(c.value) ? c.value : String(c.value ?? "").split(",")).map((x: any) => String(x).trim().toLowerCase()).filter(Boolean);
    const sv = String(v ?? "").toLowerCase();
    if (c.op === "in" || c.op === "eq") return list.includes(sv);
    if (c.op === "not_in" || c.op === "neq") return !list.includes(sv);
    if (c.op === "contains") return list.some((x: string) => sv.includes(x));
    return true;
  };

  const crSummarise = (rows: any[], groupBy: string) => {
    const keyOf = (r: any) => (groupBy === "employee" ? `${r.employee_name}${r.employee_code ? ` (${r.employee_code})` : ""}` : groupBy === "none" ? "All" : String(r[groupBy] ?? "") || (groupBy === "employment_category" || groupBy === "branch" ? "Not set" : ""));
    const groups = new Map<string, any[]>();
    for (const r of rows) {
      const k = keyOf(r);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(r);
    }
    const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
    return [...groups.entries()].map(([key, rs]) => {
      const present = rs.filter((r) => r.status === "present");
      const working = rs.filter((r) => ["present", "absent", "leave"].includes(r.status));
      const ins = present.map((r) => minOf(r.in_time)).filter((x): x is number => x != null);
      const outs = present.map((r) => minOf(r.out_time)).filter((x): x is number => x != null);
      const hours = present.map((r) => r.work_hours).filter((x) => x != null) as number[];
      const first = rs[0];
      return {
        key,
        department: groupBy === "employee" ? first.department : undefined,
        designation: groupBy === "employee" ? first.designation : undefined,
        employees: new Set(rs.map((r) => r.user_id)).size,
        days: rs.length,
        present: present.length,
        absent: rs.filter((r) => r.status === "absent").length,
        leave: rs.filter((r) => r.status === "leave").length,
        leave_pending: rs.filter((r) => r.status === "leave_pending").length,
        holiday: rs.filter((r) => r.status === "holiday").length,
        weekend: rs.filter((r) => r.status === "weekend").length,
        off: rs.filter((r) => r.status === "off").length,
        late: rs.filter((r) => r.late !== "none").length,
        delay: rs.filter((r) => r.late === "delay").length,
        extreme: rs.filter((r) => r.late === "extreme").length,
        missing_out: rs.filter((r) => r.missing_out).length,
        early_leave: rs.filter((r) => r.early_leave_minutes > 0).length,
        overtime_days: rs.filter((r) => r.overtime_minutes > 0).length,
        avg_in: hmOf(avg(ins)),
        avg_out: hmOf(avg(outs)),
        avg_hours: avg(hours) == null ? null : Math.round(avg(hours)! * 100) / 100,
        total_ot_hours: Math.round((rs.reduce((a, r) => a + (r.overtime_minutes || 0), 0) / 60) * 100) / 100,
        attendance_pct: working.length ? Math.round(((present.filter((r) => true).length + rs.filter((r) => r.status === "leave").length) / working.length) * 1000) / 10 : null
      };
    });
  };

  // Delay / Extreme delay per login and date (lateMarks.ts), the same rule as
  // the Department Summary below, for the Month Wise In/Out Times grid.
  setLateMarksProvider(async (userIds, from, to) => {
    const marks: LateMarks = new Map();
    const emps: any[] = ((await queryDB(
      `SELECT id, user_id, zk_device_pin, company_id FROM all_employees WHERE user_id IN (${userIds.map(() => "?").join(",")})`,
      userIds
    )) || []).filter((e: any) => Number(e.company_id ?? 1) === activeCompanyId());
    if (!emps.length) return marks;
    const holidayMapsByGroup = await getHolidayMapsByGroup(queryDB, from, to);
    const branchTypeByUserId = await getEmployeeBranchTypeMap(queryDB);
    let monthYear = await salaryMonthOf(from);
    for (let i = 0; i < 3; i++) {
      const period = await getSalaryPeriod(monthYear);
      if (period.start > to) break;
      const a = period.start < from ? from : period.start;
      const b = period.end > to ? to : period.end;
      if (a <= b) {
        const policy = await getLatePolicyForMonth(monthYear);
        const { lateDatesByEmployee, extremeLateDatesByEmployee } = await computeLateDatesByEmployee(emps, a, b, holidayMapsByGroup, branchTypeByUserId, policy);
        for (const e of emps) {
          const uid = Number(e.user_id);
          if (!marks.has(uid)) marks.set(uid, new Map());
          const m = marks.get(uid)!;
          for (const d of lateDatesByEmployee.get(Number(e.id)) || []) m.set(d, "delay");
          for (const d of extremeLateDatesByEmployee.get(Number(e.id)) || []) m.set(d, "extreme");
        }
      }
      monthYear = shiftMonthYear(monthYear, 1);
    }
    return marks;
  });

  const crGate = async (req: any, res: any) => {
    if (await hasModuleLayer(req.user, "attendance_reports", "custom_report")) return true;
    res.status(403).json({ error: "You don't have access to the Attendance Report Builder. Ask your Superadmin to grant it." });
    return false;
  };

  // Monthly Attendance Report -> Date Wise: every person's day (one date or a
  // range up to 92 days) in one list — In / Out, hours, Delay, status, place,
  // remarks — the same rows as the Report Builder (so the numbers agree), with
  // the Month Wise filters. Grouped by Department on the page and in the PDF /
  // Excel. Same access as the old Date Wise (the attendance_reports module and
  // the account's Department scope, applied inside computeMonthlyReport).
  app.get("/api/attendance/report/date-wise", authenticateToken, requireAdmin, requireModule("attendance_reports"), async (req: any, res) => {
    try {
      const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
      const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
      let from = DATE_RE.test(String(req.query.from || "")) ? String(req.query.from) : today;
      let to = DATE_RE.test(String(req.query.to || "")) ? String(req.query.to) : from;
      if (from > to) [from, to] = [to, from];
      if (to > today) to = today;
      if (from > to) from = to;
      // Up to 92 days, as the Report Builder ("a department from October to
      // today" was refused at 31).
      if ((Date.parse(to) - Date.parse(from)) / 864e5 + 1 > 92) return res.status(400).json({ error: "Pick at most 92 days (about 3 months)." });
      const pick = (k: string) => (req.query[k] !== undefined && req.query[k] !== "" ? String(req.query[k]) : undefined);
      const filters: Record<string, any> = {};
      for (const k of ["departments", "department", "branch_ids", "project_ids", "branch_type", "user_id", "status"]) if (pick(k) !== undefined) filters[k] = pick(k);
      const rows = await attendanceCustomRows(req.user, from, to, "18:00", filters);
      rows.sort((a, c) => a.department.localeCompare(c.department) || a.date.localeCompare(c.date) || a.employee_name.localeCompare(c.employee_name));
      // For the "Employee wise" arrangement (one section per person, as the
      // old PiHR report): each person's Join Date and Branch, and each day's
      // break minutes — the breaks only for an account that may see the Break
      // Time report (module break_time, layer "read"), else left out.
      const uids = [...new Set(rows.map((r) => Number(r.user_id)))];
      const employees: Record<number, { joining_date: string | null; branch: string }> = {};
      let breaks: Record<string, number> | null = null;
      if (uids.length) {
        const ph = uids.map(() => "?").join(",");
        const emps: any[] =
          (await queryDB(`SELECT e.user_id, e.joining_date, b.branch_name FROM all_employees e LEFT JOIN branches b ON b.id = e.branch_id WHERE e.user_id IN (${ph})`, uids).catch(() => [])) || [];
        for (const e of emps) {
          const jd = e.joining_date instanceof Date ? e.joining_date.toISOString().slice(0, 10) : e.joining_date ? String(e.joining_date).slice(0, 10) : null;
          employees[Number(e.user_id)] = { joining_date: jd, branch: e.branch_name || "" };
        }
        if (await hasModuleLayer(req.user, "break_time", "read")) {
          breaks = {};
          const br: any[] =
            (await queryDB(
              `SELECT user_id, DATE_FORMAT(break_date, '%Y-%m-%d') AS d, SUM(COALESCE(minutes, TIMESTAMPDIFF(MINUTE, started_at, COALESCE(ended_at, NOW())))) AS m
                 FROM employee_breaks WHERE user_id IN (${ph}) AND break_date BETWEEN ? AND ? GROUP BY user_id, break_date`,
              [...uids, from, to]
            ).catch(() => [])) || [];
          for (const b of br) breaks[`${b.user_id}|${b.d}`] = Math.max(0, Number(b.m) || 0);
        }
      }
      res.json({ from, to, rows, employees, breaks });
    } catch (err: any) {
      res.status(err?.statusCode || 500).json({ error: err.message });
    }
  });

  app.post("/api/attendance/report/custom", authenticateToken, requireAdmin, async (req: any, res) => {
    try {
      if (!(await crGate(req, res))) return;
      const b = req.body || {};
      const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
      const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
      let from = DATE_RE.test(String(b.from || "")) ? String(b.from) : today;
      let to = DATE_RE.test(String(b.to || "")) ? String(b.to) : from;
      if (to > today) to = today;
      if (from > to) [from, to] = [to, from];
      if ((Date.parse(to) - Date.parse(from)) / 864e5 + 1 > 92) return res.status(400).json({ error: "Pick at most 92 days (about 3 months)." });
      const officeEnd = /^\d{2}:\d{2}$/.test(String(b.office_end || "")) ? String(b.office_end) : "18:00";
      const conditions = (Array.isArray(b.conditions) ? b.conditions : []).filter((c: any) => c && CR_FIELDS[c.field]).slice(0, 12);
      const match = b.match === "any" ? "any" : "all";
      const groupBy = CR_GROUPS.includes(b.group_by) ? b.group_by : "none";
      const view = b.view === "summary" ? "summary" : "detail";
      const departments: string[] = Array.isArray(b.departments) ? b.departments.map(String) : [];
      const employee = String(b.employee || "").trim().toLowerCase();
      const employeeIds: number[] = Array.isArray(b.employee_ids) ? b.employee_ids.map(Number).filter(Boolean) : [];
      // The Month Wise / Date Wise filters (Office / Project, Branch / Site,
      // Project, Active / Inactive) go to computeMonthlyReport as they do there.
      const listOf = (v: any) => (Array.isArray(v) ? v : v == null || v === "" ? [] : String(v).split(",")).map((x: any) => String(x).trim()).filter(Boolean);
      const filters: Record<string, any> = {};
      if (b.branch_type === "head_office" || b.branch_type === "project_site") filters.branch_type = b.branch_type;
      if (listOf(b.branch_ids).length) filters.branch_ids = listOf(b.branch_ids).join(",");
      if (listOf(b.project_ids).length) filters.project_ids = listOf(b.project_ids).join(",");
      if (["active", "inactive", "all"].includes(String(b.status))) filters.status = String(b.status);
      const categories = listOf(b.employment_categories).map((x: string) => x.toLowerCase());
      const designations = listOf(b.designations).map((x: string) => x.toLowerCase());
      let rows = await attendanceCustomRows(req.user, from, to, officeEnd, filters);
      if (categories.length) rows = rows.filter((r) => categories.includes((r.employment_category || "not set").toLowerCase()));
      if (designations.length) rows = rows.filter((r) => designations.includes((r.designation || "").toLowerCase()));
      if (departments.length) rows = rows.filter((r) => departments.includes(r.department));
      if (employeeIds.length) rows = rows.filter((r) => employeeIds.includes(r.user_id));
      if (employee) rows = rows.filter((r) => r.employee_name.toLowerCase().includes(employee) || r.employee_code.toLowerCase() === employee);
      if (conditions.length) rows = rows.filter((r) => (match === "any" ? conditions.some((c: any) => crMatch(r, c)) : conditions.every((c: any) => crMatch(r, c))));
      rows.sort((a, c) => a.date.localeCompare(c.date) || a.department.localeCompare(c.department) || a.employee_name.localeCompare(c.employee_name));
      const totals = crSummarise(rows, "none")[0] || null;
      // Who made the report — printed at the bottom of the PDF / Excel.
      const me: any = ((await queryDB("SELECT name, designation, department FROM all_employees WHERE user_id = ? ORDER BY is_active DESC LIMIT 1", [req.user.id]).catch(() => [])) || [])[0] || {};
      const meUser: any = ((await queryDB("SELECT name FROM users WHERE id = ?", [req.user.id]).catch(() => [])) || [])[0] || {};
      const generated_by = { name: me.name || meUser.name || "", designation: me.designation || "", department: me.department || "" };
      if (view === "summary") {
        let groups = crSummarise(rows, groupBy === "none" ? "department" : groupBy);
        const h = b.having;
        if (h && CR_METRICS.includes(h.metric) && Number.isFinite(Number(h.value))) {
          const n = Number(h.value);
          groups = groups.filter((g: any) => {
            const v = Number(g[h.metric]);
            return h.op === "lte" ? v <= n : h.op === "eq" ? v === n : h.op === "lt" ? v < n : h.op === "gt" ? v > n : v >= n;
          });
        }
        const sortBy = CR_METRICS.includes(b.sort) ? b.sort : null;
        groups.sort((a: any, c: any) => (sortBy ? Number(c[sortBy] ?? 0) - Number(a[sortBy] ?? 0) : 0) || String(a.key).localeCompare(String(c.key)));
        return res.json({ from, to, view, group_by: groupBy === "none" ? "department" : groupBy, office_end: officeEnd, total_rows: rows.length, totals, groups, generated_by });
      }
      res.json({ from, to, view, office_end: officeEnd, total_rows: rows.length, totals, rows: rows.slice(0, 20000), generated_by });
    } catch (err: any) {
      res.status(Number.isInteger(err?.statusCode) ? err.statusCode : 500).json({ error: err.message || "Failed to build the report." });
    }
  });

  // The people the builder's Employee picker may offer (the same Department
  // scope as the report) — Name · Employee ID · Designation · Department.
  app.get("/api/attendance/report/custom/people", authenticateToken, requireAdmin, async (req: any, res) => {
    try {
      if (!(await crGate(req, res))) return;
      const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
      const rep = await computeMonthlyReport(req.user, { year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)), status: "active", limit: 200, page: 1 });
      const all: any[] = [];
      const pages = Math.max(1, Math.ceil(Number(rep.total || 0) / 200));
      for (let p = 1; p <= pages; p++) {
        const r = p === 1 ? rep : await computeMonthlyReport(req.user, { year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)), status: "active", limit: 200, page: p });
        all.push(...(r.users || []));
      }
      const uids = all.map((u) => Number(u.user_id));
      const emps: any[] = uids.length ? (await queryDB(`SELECT user_id, employee_id AS employee_code, designation FROM all_employees WHERE user_id IN (${uids.map(() => "?").join(",")})`, uids)) || [] : [];
      const byUser = new Map<number, any>(emps.map((e: any) => [Number(e.user_id), e]));
      res.json(all.map((u) => ({ user_id: Number(u.user_id), name: u.user_name, employee_code: byUser.get(Number(u.user_id))?.employee_code || "", designation: byUser.get(Number(u.user_id))?.designation || "", department: u.department || "" })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/attendance/report/department-summary", authenticateToken, requireAdmin, async (req: any, res) => {
    try {
      if (!(await hasModuleLayer(req.user, "attendance_reports", "dept_summary"))) {
        return res.status(403).json({ error: "You don't have access to the Department Summary. Ask your Superadmin to grant it." });
      }
      const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
      const mode = req.query.mode === "month" ? "month" : "day";
      let year: number, month: number, date: string | null = null;
      if (mode === "day") {
        date = String(req.query.date || "");
        if (!DATE_RE.test(date)) return res.status(400).json({ error: "A valid date (YYYY-MM-DD) is required." });
        year = Number(date.slice(0, 4));
        month = Number(date.slice(5, 7));
      } else {
        year = Number(req.query.year);
        month = Number(req.query.month);
        if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
          return res.status(400).json({ error: "A valid year and month (1-12) are required." });
        }
      }
      const wanted = String(req.query.departments || "")
        .split(",")
        .map((d) => d.trim())
        .filter(Boolean);
      const report = await computeMonthlyReport(req.user, {
        year,
        month,
        status: "active",
        ...(req.query.project_id ? { project_id: req.query.project_id } : {})
      });
      const users: any[] = (report.users || []).filter((u: any) => !wanted.length || wanted.includes(u.department || ""));
      const prefix = `${year}-${String(month).padStart(2, "0")}`;
      const monthStart = `${prefix}-01`;
      const monthEnd = `${prefix}-${String(report.days_in_month).padStart(2, "0")}`;
      const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
      const from = mode === "day" ? date! : monthStart;
      const to = mode === "day" ? date! : monthEnd < today ? monthEnd : today;

      // Delay / Extreme Delay dates per login, salary month by salary month
      // (the late policy can differ between them).
      const delayByUser = new Map<number, Set<string>>();
      const extremeByUser = new Map<number, Set<string>>();
      const empRows: any[] = users.length
        ? ((await queryDB(
            `SELECT id, name, employee_id AS employee_code, designation, department, user_id, zk_device_pin, company_id
               FROM all_employees WHERE user_id IN (${users.map(() => "?").join(",")})`,
            users.map((u: any) => Number(u.user_id))
          )) || []).filter((e: any) => Number(e.company_id ?? 1) === activeCompanyId())
        : [];
      const empByUser = new Map<number, any>(empRows.map((e: any) => [Number(e.user_id), e]));
      if (empRows.length && from <= to) {
        const holidayMapsByGroup = await getHolidayMapsByGroup(queryDB, from, to);
        const branchTypeByUserId = await getEmployeeBranchTypeMap(queryDB);
        let monthYear = await salaryMonthOf(from);
        for (let i = 0; i < 3; i++) {
          const period = await getSalaryPeriod(monthYear);
          if (period.start > to) break;
          const a = period.start < from ? from : period.start;
          const b = period.end > to ? to : period.end;
          if (a <= b) {
            const policy = await getLatePolicyForMonth(monthYear);
            const { lateDatesByEmployee, extremeLateDatesByEmployee } = await computeLateDatesByEmployee(empRows, a, b, holidayMapsByGroup, branchTypeByUserId, policy);
            for (const e of empRows) {
              const uid = Number(e.user_id);
              for (const d of lateDatesByEmployee.get(Number(e.id)) || []) {
                if (!delayByUser.has(uid)) delayByUser.set(uid, new Set());
                delayByUser.get(uid)!.add(d);
              }
              for (const d of extremeLateDatesByEmployee.get(Number(e.id)) || []) {
                if (!extremeByUser.has(uid)) extremeByUser.set(uid, new Set());
                extremeByUser.get(uid)!.add(d);
              }
            }
          }
          monthYear = shiftMonthYear(monthYear, 1);
        }
      }

      const people = users.map((u: any) => {
        const e = empByUser.get(Number(u.user_id)) || {};
        const days: any[] = mode === "day" ? [u.days?.[Number(date!.slice(8, 10)) - 1]].filter(Boolean) : u.days || [];
        let working = 0, present = 0, absent = 0, leave = 0, delay = 0, extreme = 0;
        let checkIn: string | null = null, leaveType: string | null = null, off: string | null = null;
        for (const d of days) {
          if (d.future || d.before_joining) continue;
          const isWorking = !d.day_type;
          if (isWorking) working++;
          if (d.present) {
            if (isWorking) present++;
            checkIn = d.check_in_at || checkIn;
            const ext = extremeByUser.get(Number(u.user_id))?.has(d.date);
            if (ext) extreme++;
            else if (delayByUser.get(Number(u.user_id))?.has(d.date)) delay++;
          } else if (!isWorking) off = d.holiday_title || d.day_type;
          else if (d.leave_type) {
            leave++;
            leaveType = d.leave_type;
          } else if (d.leave_pending) {
            // Applied, not yet approved: not Absent, not a working day counted.
            working--;
          } else absent++;
        }
        return {
          user_id: Number(u.user_id),
          name: e.name || u.user_name,
          employee_code: e.employee_code || "",
          designation: e.designation || "",
          department: u.department || "No department",
          working,
          present,
          absent,
          leave,
          delay,
          extreme,
          check_in_at: mode === "day" ? checkIn : null,
          leave_type: mode === "day" ? leaveType : null,
          off: mode === "day" ? off : null
        };
      });

      const byDept = new Map<string, any>();
      for (const p of people) {
        if (!byDept.has(p.department)) byDept.set(p.department, { department: p.department, employees: 0, working: 0, present: 0, absent: 0, leave: 0, delay: 0, extreme: 0 });
        const t = byDept.get(p.department);
        t.employees++;
        for (const k of ["working", "present", "absent", "leave", "delay", "extreme"]) t[k] += p[k];
      }
      const pct = (t: any) => (t.working > 0 ? Math.round(((t.present + t.leave) / t.working) * 1000) / 10 : null);
      const departments = [...byDept.values()].map((t) => ({ ...t, attendance_pct: pct(t) })).sort((a, b) => a.department.localeCompare(b.department));
      const total: any = { employees: 0, working: 0, present: 0, absent: 0, leave: 0, delay: 0, extreme: 0 };
      for (const t of departments) for (const k of Object.keys(total)) total[k] += t[k];
      total.attendance_pct = pct(total);
      res.json({ mode, date, year, month, from, to, departments, total, people });
    } catch (err: any) {
      res.status(Number.isInteger(err?.statusCode) ? err.statusCode : 500).json({ error: err.message || "Failed to load the Department Summary." });
    }
  });

  app.get("/api/attendance/report/late", authenticateToken, requireAdmin, async (req: any, res) => {
    try {
      if (!(await hasModuleLayer(req.user, "attendance_reports", "late_list"))) {
        return res.status(403).json({ error: "You don't have access to the late list. Ask your Superadmin to grant it." });
      }
      const date = String(req.query.date || "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: "A valid date (YYYY-MM-DD) is required." });
      const deptScope = req.user.role === "superadmin" ? null : await getAttendanceReportDeptScope(req.user.id);
      const employees = (
        await queryDB(
          `SELECT id, name, employee_id AS employee_code, designation, department, user_id, zk_device_pin, company_id
           FROM all_employees WHERE is_active = 1 ORDER BY name ASC`
        )
      ).filter((e: any) => Number(e.company_id ?? 1) === activeCompanyId() && (!deptScope || deptScope.includes(e.department)));
      if (!employees.length) return res.json({ date, late: [], total: 0 });
      const holidayMapsByGroup = await getHolidayMapsByGroup(queryDB, date, date);
      const branchTypeByUserId = await getEmployeeBranchTypeMap(queryDB);
      const policy = await getLatePolicyForMonth(await salaryMonthOf(date));
      const { lateDatesByEmployee, extremeLateDatesByEmployee } = await computeLateDatesByEmployee(
        employees, date, date, holidayMapsByGroup, branchTypeByUserId, policy
      );
      const late = employees
        .map((e: any) => ({
          e,
          kind: (extremeLateDatesByEmployee.get(Number(e.id)) || []).includes(date) ? "extreme" : (lateDatesByEmployee.get(Number(e.id)) || []).includes(date) ? "delay" : null
        }))
        .filter((x: any) => x.kind);
      // First arrival for each of them (app check-in or device punch).
      const userIds = late.map((x: any) => x.e.user_id).filter(Boolean);
      const pins = late.map((x: any) => x.e.zk_device_pin).filter(Boolean);
      const firstIn = new Map<number, string>();
      const keep = (id: number, t: any) => { const v = String(t || ""); if (v && (!firstIn.has(id) || v < firstIn.get(id)!)) firstIn.set(id, v); };
      if (userIds.length) {
        for (const r of await queryDB(`SELECT user_id, MIN(check_in_at) AS t FROM attendance WHERE attendance_date = ? AND check_in_at IS NOT NULL AND user_id IN (${userIds.map(() => "?").join(",")}) GROUP BY user_id`, [date, ...userIds]))
          keep(Number(r.user_id), r.t);
      }
      if (pins.length) {
        const byPin = new Map<string, number>(late.filter((x: any) => x.e.zk_device_pin && x.e.user_id).map((x: any) => [String(x.e.zk_device_pin), Number(x.e.user_id)]));
        for (const r of await queryDB(`SELECT device_user_pin, MIN(punch_time) AS t FROM zk_attendance_logs WHERE DATE(punch_time) = ? AND device_user_pin IN (${pins.map(() => "?").join(",")}) GROUP BY device_user_pin`, [date, ...pins]).catch(() => []))
          if (byPin.has(String(r.device_user_pin))) keep(byPin.get(String(r.device_user_pin))!, r.t);
      }
      res.json({
        date,
        total: employees.length,
        shift_start: policy.shift_start_time || null,
        late: late.map((x: any) => ({
          employee_id: x.e.id, name: x.e.name, employee_code: x.e.employee_code || null, designation: x.e.designation || null,
          department: x.e.department || null, kind: x.kind, first_in: x.e.user_id ? firstIn.get(Number(x.e.user_id)) || null : null
        }))
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to load the late list." });
    }
  });

  // ---- Dashboard calendar: attendance status -------------------------------
  // The Dashboard's Global Calendar marks each day with Delay / Extreme
  // Delay — always the viewer's own only — and Leave, whose scope is:
  //   - everyone: their own;
  //   - an account granted 'attendance_reports' (Monthly Attendance
  //     Report): everyone in their own Department;
  //   - the Superadmin: every employee.
  async function calendarViewableEmployees(user: any): Promise<any[]> {
    const COLS = "id, name, employee_id AS employee_code, department, user_id, zk_device_pin, company_id";
    const inCompany = (rows: any[]) => rows.filter((e: any) => Number(e.company_id ?? 1) === activeCompanyId());
    if (user.role === "superadmin") {
      return inCompany(await queryDB(`SELECT ${COLS} FROM all_employees WHERE is_active = 1 AND user_id IS NOT NULL ORDER BY name ASC`));
    }
    // Everyone else sees themselves (and, with Attendance Reports, their own
    // department) — read just those rows, not the whole company's, since
    // this runs on every Dashboard open.
    // (Filtered again in JS: the in-memory fallback DB ignores WHERE.)
    const me = inCompany(await queryDB(`SELECT ${COLS} FROM all_employees WHERE is_active = 1 AND user_id = ?`, [Number(user.id)])).find(
      (e: any) => Number(e.user_id) === Number(user.id) && Number(e.is_active ?? 1) === 1
    );
    if (!me) return [];
    const canSeeDepartment =
      (user.role === "admin" || user.role === "user") && (await getAdminModules(user.id)).includes("attendance_reports");
    if (!canSeeDepartment || !me.department) return [me];
    return inCompany(
      await queryDB(`SELECT ${COLS} FROM all_employees WHERE is_active = 1 AND user_id IS NOT NULL AND department = ? ORDER BY name ASC`, [me.department])
    ).filter((e: any) => e.department === me.department && e.user_id != null);
  }

  // The viewer's own Present / Absent / Delay / Extreme Delay and the Leave
  // of the people this account may see, in [from, to] (at most ~6 weeks, one
  // calendar grid):
  //   { me: user_id, people: [{ user_id, name, department }],
  //     days: { "YYYY-MM-DD": [{ user_id, kind: "present" | "absent" | "delay" | "extreme" | "leave",
  //                               leave_type?, status? }] } }
  app.get("/api/calendar-attendance", authenticateToken, async (req: any, res) => {
    try {
      const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
      const from = String(req.query.from || "");
      const to = String(req.query.to || "");
      if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) {
        return res.status(400).json({ error: "from and to must be YYYY-MM-DD dates, from on or before to." });
      }
      if ((new Date(to).getTime() - new Date(from).getTime()) / 86400000 > 62) {
        return res.status(400).json({ error: "The range can be at most 62 days." });
      }
      const employees = await calendarViewableEmployees(req.user);
      const people = employees.map((e: any) => ({ user_id: Number(e.user_id), name: e.name, department: e.department || null }));
      const me = Number(req.user.id);
      if (employees.length === 0) return res.json({ me, people, days: {} });

      type Mark = { user_id: number; kind: "delay" | "extreme" | "leave" | "present" | "absent"; leave_type?: string; status?: string };
      const days: Record<string, Mark[]> = {};
      const userIdByEmployeeId = new Map<number, number>(employees.map((e: any) => [Number(e.id), Number(e.user_id)]));
      // One mark per person per day: Leave wins over a late check-in.
      const marked = new Set<string>();
      const add = (d: string, m: Mark) => {
        if (marked.has(`${m.user_id}|${d}`)) return;
        marked.add(`${m.user_id}|${d}`);
        (days[d] ||= []).push(m);
      };

      // Approved and still-pending Leave (rejected ones aren't leave at all);
      // approved rows first so a pending one never covers them.
      const userIds = people.map((p) => p.user_id);
      const leaveRows = await queryDB(
        `SELECT user_id, leave_type, start_date, end_date, status FROM leave_applications
         WHERE user_id IN (${userIds.map(() => "?").join(",")}) AND status IN ('approved', 'pending')
           AND start_date <= ? AND end_date >= ?
         ORDER BY status = 'approved' DESC`,
        [...userIds, to, from]
      );
      for (const l of leaveRows) {
        const start = String(l.start_date instanceof Date ? l.start_date.toLocaleDateString("en-CA") : l.start_date).slice(0, 10);
        const end = String(l.end_date instanceof Date ? l.end_date.toLocaleDateString("en-CA") : l.end_date).slice(0, 10);
        const cursor = new Date(`${start < from ? from : start}T00:00:00`);
        const last = end > to ? to : end;
        for (let guard = 0; guard < 70; guard++) {
          const d = cursor.toLocaleDateString("en-CA");
          if (d > last) break;
          add(d, { user_id: Number(l.user_id), kind: "leave", leave_type: l.leave_type, status: l.status });
          cursor.setDate(cursor.getDate() + 1);
        }
      }

      // Lates — the viewer's own only, with the same policy, waivers and
      // holiday calendars as the payroll. The policy is per salary month, so
      // resolve each one the range touches.
      const self = employees.filter((e: any) => Number(e.user_id) === me);
      const branchTypeByUserId = await getEmployeeBranchTypeMap(queryDB, me);
      let monthYear = await salaryMonthOf(from);
      for (let i = 0; i < 4 && self.length > 0; i++) {
        const period = await getSalaryPeriod(monthYear);
        if (period.start > to) break;
        const monthStart = period.start < from ? from : period.start;
        const monthEnd = period.end > to ? to : period.end;
        const holidayMaps = await getHolidayMapsByGroup(queryDB, monthStart, monthEnd);
        const policy = await getLatePolicyForMonth(monthYear);
        const { lateDatesByEmployee, extremeLateDatesByEmployee } = await computeLateDatesByEmployee(
          self, monthStart, monthEnd, holidayMaps, branchTypeByUserId, policy
        );
        for (const [kind, map] of [["extreme", extremeLateDatesByEmployee], ["delay", lateDatesByEmployee]] as const) {
          for (const [employeeId, dates] of map.entries()) {
            const userId = userIdByEmployeeId.get(Number(employeeId));
            if (userId) for (const d of dates) add(d, { user_id: userId, kind });
          }
        }
        monthYear = shiftMonthYear(monthYear, 1);
      }

      // The viewer's own Present / Absent days (Employee 360's day-by-day
      // attendance: office machine, Check In / Out, Site Attendance, Leave,
      // holidays and the Duty Roster). A late day is already Delay /
      // Extreme above. Absent only up to yesterday (today isn't over), and
      // only for someone with any attendance in the range — a person whose
      // attendance isn't recorded at all isn't shown absent every day
      // (the payroll counts them present the same way).
      if (self.length > 0) {
        try {
          const emp: any = ((await queryDB("SELECT * FROM all_employees WHERE id = ?", [Number(self[0].id)])) as any[])[0];
          if (emp) {
            const { loadAttendanceData, computeAttendanceDays } = await import("./HrOps360Routes");
            const today = new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 10);
            const dayRows = computeAttendanceDays(await loadAttendanceData(queryDB, from, to, emp), emp, from, to, today, (k) => k);
            const anyPresent = dayRows.some((d) => d.status === "present");
            for (const d of dayRows) {
              if (d.status === "present") add(d.date, { user_id: me, kind: "present" });
              else if (d.status === "absent" && anyPresent && d.date < today) add(d.date, { user_id: me, kind: "absent" });
            }
          }
        } catch (e: any) {
          console.warn("⚠️ Calendar present / absent: " + (e?.message || e));
        }
      }

      res.json({ me, people, days });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to load attendance for the calendar." });
    }
  });

  // Excuse (or re-include) one specific late day for one employee. Unique
  // key on (employee_id, waiver_date) means calling this twice for the same
  // day just no-ops the second time rather than erroring.
  app.post("/api/payroll/late-waivers", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const employeeId = Number(req.body?.employee_id);
      const waiverDate = typeof req.body?.waiver_date === "string" ? req.body.waiver_date.trim() : "";
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 255) : "";
      if (!employeeId) return res.status(400).json({ error: "employee_id is required." });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(waiverDate)) return res.status(400).json({ error: "waiver_date must be in YYYY-MM-DD format." });
      // Every waiver says why (it takes a day's pay cut off); a supporting
      // file is optional — image, PDF or Office document, at most 5 MB.
      if (reason.length < 3) return res.status(400).json({ error: "Write why this late day is waived." });
      let file: Buffer | null = null;
      let fileName: string | null = null;
      let fileMime: string | null = null;
      if (typeof req.body?.file_base64 === "string" && req.body.file_base64) {
        file = Buffer.from(req.body.file_base64, "base64");
        if (!file.length) return res.status(400).json({ error: "The attachment is empty." });
        if (file.length > 5 * 1024 * 1024) return res.status(400).json({ error: "Attachment must be 5MB or smaller." });
        fileMime = String(req.body.file_mimetype || "application/octet-stream").slice(0, 100);
        const okType =
          /^image\/(png|jpe?g|gif|webp|heic|heif)$/.test(fileMime) ||
          fileMime === "application/pdf" ||
          /^application\/(msword|vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet)|vnd\.ms-excel)$/.test(fileMime);
        if (!okType) return res.status(400).json({ error: "Attach an image, PDF, Word or Excel file." });
        fileName = String(req.body.file_name || "attachment").replace(/[\\/\r\n"]/g, "_").slice(0, 255);
      }

      const result = await queryDB(
        `INSERT IGNORE INTO late_waivers (employee_id, waiver_date, reason, waived_by, attachment_name, attachment_mime, attachment_data) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [employeeId, waiverDate, reason, req.user.id, fileName, fileMime, file]
      );
      res.json({ success: true, id: result.insertId || null });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to waive late day." });
    }
  });

  // The file attached to a waiver (Payroll module, same as the waiver itself).
  app.get("/api/payroll/late-waivers/:id/attachment", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const rows: any[] = await queryDB("SELECT attachment_name, attachment_mime, attachment_data FROM late_waivers WHERE id = ?", [Number(req.params.id)]);
      const w = rows[0];
      if (!w || !w.attachment_data) return res.status(404).json({ error: "No attachment on this waiver." });
      const buf: Buffer = Buffer.isBuffer(w.attachment_data) ? w.attachment_data : Buffer.from(w.attachment_data);
      res.setHeader("Content-Type", w.attachment_mime || "application/octet-stream");
      res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(w.attachment_name || "attachment")}"`);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.send(buf);
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to load the attachment." });
    }
  });

  // Undo a waiver — the day counts toward lateness again from here on.
  app.delete("/api/payroll/late-waivers/:id", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      await queryDB("DELETE FROM late_waivers WHERE id = ?", [Number(req.params.id)]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to remove waiver." });
    }
  });

  // ---- Payroll Processing Wizard -------------------------------------------
  // Backs the 5-step "Run Payroll" wizard (Select Month -> Attendance & Leave
  // Sync -> Adjustments -> Preview & Calculate -> Submit). Attendance/Leave
  // Sync and Preview are read-only best-effort helpers; the actual write
  // still goes through the same rules as a single POST /generate (one row
  // per employee/month, salary structure required) — generate-bulk below
  // just loops that per employee instead of the wizard calling /generate
  // once per row itself.

  // Step 2 data source: for each active employee, a best-effort
  // present/absent/leave count for the month, auto-filled from whatever
  // attendance the app already has — Remote (GPS) attendance and Office
  // (ZKTeco) punches for employees with a linked login (`user_id`), Approved
  // Leave Applications for leave days. An employee with neither a login nor
  // a ZK device PIN has no attendance source at all (most of the roster,
  // per all_employees) — for those, `has_attendance_data: false` and the
  // wizard defaults them to fully present so the Admin can hand-correct
  // instead of the page silently guessing.
  app.get("/api/payroll/wizard/attendance-summary", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const requested = req.query.month_year ? String(req.query.month_year) : "";
      const monthYear = MONTH_YEAR_RE.test(requested) ? requested : new Date().toISOString().slice(0, 7);
      // The salary month's own dates (1st..last day, or e.g. 26 Aug..25 Sep
      // with a 26th start — see salary_month_settings).
      const period = await getSalaryPeriod(monthYear);
      const daysInMonth = period.dates.length;
      const monthStart = period.start;
      const monthEnd = period.end;

      // Head Office and Project-site Employees can each have their own
      // Weekend/Holiday calendar — every per-employee figure below (working
      // days, present/absent, lates) is resolved against THEIR OWN group's
      // calendar, not one shared one. branchTypeByUserId resolves via
      // all_employees.branch_id -> branches.branch_type.
      const holidayMapsByGroup = await getHolidayMapsByGroup(queryDB, monthStart, monthEnd);
      const branchTypeByUserId = await getEmployeeBranchTypeMap(queryDB);
      // Only used for the wizard's own month-level display figures (days_in_month/
      // working_days at the bottom of this route) — every per-employee figure
      // below uses that employee's own group instead. Head Office is the
      // arbitrary but harmless default for a single summary number covering
      // a mixed roster.
      const workingDaysDisplay = Math.max(1, daysInMonth - holidayMapsByGroup.head_office.size);

      // Multi-company: salary is run by the Employee's own company only — someone
      // also assigned to a sister company shows in its lists, not its payroll.
      const employees = (
        await queryDB(
          `SELECT id, employee_id AS employee_code, name, department, designation, user_id, zk_device_pin, company_id
           FROM all_employees WHERE is_active = 1 ORDER BY name ASC`
        )
      ).filter((e: any) => Number(e.company_id ?? 1) === activeCompanyId());
      // Per-employee working days — this employee's OWN group's holiday
      // count subtracted from the month, not the shared display figure
      // above. Keyed by all_employees.id (not user_id — an employee with no
      // login still needs a working-days figure for has_attendance_data:
      // false rows below, which default to fully present).
      // Resolved per Employee (branch_id), so a no-login Employee still gets
      // their own branch's calendar.
      const groupByEmployeeId = await getEmployeeBranchTypeByEmployeeId(queryDB);
      const groupOf = (e: any): HolidayAppliesTo =>
        groupByEmployeeId.get(Number(e.id)) || (e.user_id ? branchTypeByUserId.get(Number(e.user_id)) : undefined) || "head_office";
      // Each Employee's own calendar with their Duty Roster laid over it — an
      // Off day is not a working day, a rostered shift on a Weekend is.
      const roster = await loadRoster(queryDB, monthStart, monthEnd, employees.map((e: any) => Number(e.id)));
      const holidaysOf = (e: any) => roster.holidaysFor(Number(e.id), holidayMapsByGroup[groupOf(e)]);
      const employeeByUserId = new Map<number, any>(employees.filter((e: any) => e.user_id).map((e: any) => [Number(e.user_id), e]));
      const holidaysOfUser = (userId: number) => {
        const e = employeeByUserId.get(Number(userId));
        return e ? holidaysOf(e) : holidayMapsByGroup[branchTypeByUserId.get(Number(userId)) || "head_office"];
      };
      const workingDaysByEmployeeId = new Map<number, number>(
        employees.map((e: any) => [Number(e.id), Math.max(1, daysInMonth - holidaysOf(e).size)])
      );

      const existingRows = await queryDB("SELECT employee_id FROM payrolls WHERE month_year = ?", [monthYear]);
      const alreadyGenerated = new Set<number>(existingRows.map((r: any) => Number(r.employee_id)));

      const structureRows = await queryDB(
        `SELECT ss.employee_id FROM (
           SELECT s.employee_id, ROW_NUMBER() OVER (PARTITION BY s.employee_id ORDER BY s.effective_date DESC, s.id DESC) AS rn
           FROM salary_structures s WHERE s.effective_date <= ?
         ) ss WHERE ss.rn = 1`,
        [monthEnd]
      );
      const hasStructure = new Set<number>(structureRows.map((r: any) => Number(r.employee_id)));

      const userIds = employees.filter((e: any) => e.user_id).map((e: any) => Number(e.user_id));
      const presentDaysByUser = new Map<number, Set<string>>();
      if (userIds.length > 0) {
        // queryDB uses dbPool.execute() (prepared statements), which does NOT
        // expand an array into an IN (?) list the way dbPool.query() would
        // (see LeaveRoutes.ts's own note on this) — a single '?' bound to an
        // array here silently matched zero rows instead of erroring, which is
        // why Present/Leave read as 0 for every employee even with real
        // attendance on file. Building the placeholder list ourselves and
        // spreading userIds as individual params is the fix.
        const placeholders = userIds.map(() => "?").join(",");
        const remoteRows = await queryDB(
          `SELECT user_id, attendance_date FROM attendance
           WHERE attendance_date BETWEEN ? AND ? AND check_in_at IS NOT NULL AND user_id IN (${placeholders})`,
          [monthStart, monthEnd, ...userIds]
        );
        for (const r of remoteRows) {
          const dateStr = String(r.attendance_date).slice(0, 10);
          if (holidaysOfUser(Number(r.user_id)).has(dateStr)) continue;
          if (!presentDaysByUser.has(r.user_id)) presentDaysByUser.set(r.user_id, new Set());
          presentDaysByUser.get(r.user_id)!.add(dateStr);
        }
      }

      // Office (ZKTeco) fallback, same pin-based join AttendanceRoutes.ts's
      // monthly report uses — fills in a day that has no Remote row at all.
      const pinToUserId = new Map<string, number>();
      for (const e of employees) {
        if (e.user_id && e.zk_device_pin) pinToUserId.set(e.zk_device_pin, Number(e.user_id));
      }
      if (pinToUserId.size > 0) {
        const pins = Array.from(pinToUserId.keys());
        const pinPlaceholders = pins.map(() => "?").join(",");
        const officeRows = await queryDB(
          `SELECT device_user_pin, DATE(punch_time) AS attendance_date
           FROM zk_attendance_logs WHERE punch_time >= ? AND punch_time < DATE_ADD(?, INTERVAL 1 DAY) AND device_user_pin IN (${pinPlaceholders})
           GROUP BY device_user_pin, DATE(punch_time)`,
          [monthStart, monthEnd, ...pins]
        );
        for (const r of officeRows) {
          const dateStr = String(r.attendance_date).slice(0, 10);
          const userId = pinToUserId.get(r.device_user_pin);
          if (!userId) continue;
          if (holidaysOfUser(userId).has(dateStr)) continue;
          if (!presentDaysByUser.has(userId)) presentDaysByUser.set(userId, new Set());
          presentDaysByUser.get(userId)!.add(dateStr);
        }
      }

      // Site Attendance (supervisor muster roll) — keyed by Employee, since
      // most people marked this way have no login. Any confirmed entry at all
      // (even Absent) means this Employee's attendance IS tracked, so their
      // unmarked working days count as absent rather than defaulting to
      // fully present.
      const sitePresentByEmployee = new Map<number, Set<string>>();
      const siteLeaveByEmployee = new Map<number, Set<string>>();
      const siteTracked = new Set<number>();
      const employeeById = new Map<number, any>(employees.map((e: any) => [Number(e.id), e]));
      for (const r of await loadSiteEntries(queryDB, monthStart, monthEnd)) {
        const employeeId = Number(r.employee_id);
        const e = employeeById.get(employeeId);
        if (!e) continue;
        siteTracked.add(employeeId);
        const dateStr = String(r.attendance_date instanceof Date ? r.attendance_date.toLocaleDateString("en-CA") : r.attendance_date).slice(0, 10);
        if (holidaysOf(e).has(dateStr)) continue;
        const target = r.status === "present" || r.status === "late" ? sitePresentByEmployee : r.status === "leave" ? siteLeaveByEmployee : null;
        if (!target) continue;
        if (!target.has(employeeId)) target.set(employeeId, new Set());
        target.get(employeeId)!.add(dateStr);
      }

      // Approved Leave Applications overlapping this month — clipped to the
      // days that actually fall inside the month, since a leave range can
      // straddle two months but only the overlapping part counts here.
      // The dates each person is on approved leave this period. Counted below
      // only on their working days that have no attendance: a leave that
      // runs over a Friday / holiday used to add those days too, which
      // pushed present + leave past the working days and hid a real absent
      // day (absent = working - present - leave), so it was paid.
      // "Leave Without Pay" is kept apart (lwpDatesByUser): those days are
      // unpaid, so they are counted as LWP (cut from the pay), not as leave.
      const leaveDatesByUser = new Map<number, Set<string>>();
      const lwpDatesByUser = new Map<number, Set<string>>();
      // Which kind each paid leave day is (casual / sick / other) — the
      // Attendance Sheet's CL and SL columns.
      const leaveKindByUserDate = new Map<string, string>();
      // Half-day leave (6 Dec 2026): how much of each "user|date" is paid
      // leave / LWP — 1 for a whole day, 0.5 for the half day (the LAST day of
      // a half-day application; two halves on one date make 1). A date not in
      // these maps is a whole day.
      const paidUnits = new Map<string, number>();
      const lwpUnits = new Map<string, number>();
      if (userIds.length > 0) {
        const leavePlaceholders = userIds.map(() => "?").join(",");
        const leaveRows = await queryDB(
          `SELECT user_id, leave_type, start_date, end_date, is_half_day FROM leave_applications
           WHERE status = 'approved' AND start_date <= ? AND end_date >= ? AND user_id IN (${leavePlaceholders})`,
          [monthEnd, monthStart, ...userIds]
        );
        for (const l of leaveRows) {
          const start = String(l.start_date).slice(0, 10);
          const end = String(l.end_date).slice(0, 10);
          const lwpLeave = l.leave_type === "without_pay";
          const target = lwpLeave ? lwpDatesByUser : leaveDatesByUser;
          const units = lwpLeave ? lwpUnits : paidUnits;
          const set = target.get(Number(l.user_id)) || new Set<string>();
          for (const d of period.dates)
            if (d >= start && d <= end) {
              set.add(d);
              const k = `${l.user_id}|${d}`;
              units.set(k, Math.min(1, (units.get(k) || 0) + (Number(l.is_half_day) && d === end ? 0.5 : 1)));
              if (!lwpLeave) leaveKindByUserDate.set(k, String(l.leave_type || ""));
            }
          target.set(Number(l.user_id), set);
        }
      }

      // Any bonus staged via Bonus & Incentive -> "Stage" for an employee
      // who had no run yet for this month (POST /api/payroll/pending-bonuses)
      // — summed per employee so the wizard's Step 3 Bonus field starts
      // pre-filled instead of 0, and generate/generate-bulk below consume
      // (delete) these rows once the run is actually created.
      const pendingBonusRows = await queryDB(
        "SELECT employee_id, SUM(amount) AS total FROM pending_bonuses WHERE month_year = ? GROUP BY employee_id",
        [monthYear]
      );
      const pendingBonusByEmployee = new Map<number, number>(
        pendingBonusRows.map((r: any) => [Number(r.employee_id), Number(r.total) || 0])
      );

      // Late Attendance Policy — whichever policy was in effect for this
      // month, applied against each employee's actual check-in times. Lates
      // already had any waived day dropped inside computeLateDatesByEmployee.
      const latePolicy = await getLatePolicyForMonth(monthYear);
      const { lateDatesByEmployee, extremeLateDatesByEmployee } = await computeLateDatesByEmployee(
        employees, monthStart, monthEnd, holidayMapsByGroup, branchTypeByUserId, latePolicy
      );

      // Running Payroll before the month is over (e.g. on the 28th): the
      // working days still to come can't have attendance yet, so they're
      // counted as expected-present instead of Absent — otherwise everyone's
      // pay would be cut for days that simply haven't happened.
      const todayStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
      const upcomingDaysOf = (e: any) => {
        const hol = holidaysOf(e);
        let n = 0;
        for (const dateStr of period.dates) if (dateStr > todayStr && !hol.has(dateStr)) n++;
        return n;
      };

      // Overtime approved for the salary month (OvertimeRoutes.ts): hours,
      // rate and amount fill in by themselves; HR may change them, with a
      // reason (generate-bulk).
      const otByEmployee = await payableOt(queryDB, monthStart, monthEnd, employees.map((e: any) => Number(e.id))).catch(() => new Map());
      let otPendingTotal = 0;
      for (const v of otByEmployee.values()) otPendingTotal += v.pending;

      // Attendance Sheet (Run Payroll step 2): which of the company's sheets
      // a person is on — Head Office, Project or Security — and the site they
      // are grouped under, from their branch (Admin Panel -> Branches).
      const branchRows: any[] = (await queryDB("SELECT id, branch_name, branch_type FROM branches").catch(() => [])) || [];
      const branchById = new Map<number, any>(branchRows.map((b: any) => [Number(b.id), b]));
      const empBranchRows: any[] = (await queryDB("SELECT id, branch_id FROM all_employees").catch(() => [])) || [];
      const branchIdOf = new Map<number, number>(empBranchRows.filter((r: any) => r.branch_id != null).map((r: any) => [Number(r.id), Number(r.branch_id)]));
      const SECURITY_RE = /\bsecurity\b|\bguard\b|^\s*s\s*\/\s*g\s*$/i;
      const sheetOf = (e: any) => {
        const b = branchById.get(branchIdOf.get(Number(e.id)) || 0);
        const site = b?.branch_name ? String(b.branch_name) : null;
        if (SECURITY_RE.test(String(e.designation || "")) || /\bsecurity\b/i.test(String(e.department || ""))) return { sheet: "security", site };
        return { sheet: b?.branch_type === "project_site" ? "project" : "head_office", site };
      };
      const attendanceRules = await loadAttendanceRules(queryDB);

      const result = employees.map((e: any) => {
        const ot = otByEmployee.get(Number(e.id));
        // has_attendance_data must mean "we actually found at least one
        // present day for this person", not just "their pin is registered
        // somewhere in the system" — pinToUserId.has(own pin) was always
        // true for anyone with a pin configured, even with zero punches on
        // file, which is what made the "Synced" badge show up falsely.
        const workingDays = workingDaysByEmployeeId.get(Number(e.id)) || 1;
        const presentDates = new Set<string>([
          ...(e.user_id ? presentDaysByUser.get(Number(e.user_id)) || [] : []),
          ...(sitePresentByEmployee.get(Number(e.id)) || [])
        ]);
        const siteLeaveDays = [...(siteLeaveByEmployee.get(Number(e.id)) || [])].filter((d) => !presentDates.has(d)).length;
        const hasAttendanceData = presentDates.size > 0 || siteTracked.has(Number(e.id));
        const upcomingDays = upcomingDaysOf(e);
        const hol = holidaysOf(e);
        // Each leave date's paid / LWP share (half day = 0.5). A whole day of
        // leave on a day with attendance counts as present (as before); a
        // half day counts 0.5 leave / LWP and only the other half as present
        // (or absent, with no attendance).
        let appLeaveDays = 0;
        let lwpRaw = 0;
        let halfPresent = 0;
        if (e.user_id) {
          const uid = Number(e.user_id);
          const dates = new Set<string>([...(leaveDatesByUser.get(uid) || []), ...(lwpDatesByUser.get(uid) || [])]);
          for (const d of dates) {
            if (hol.has(d) || siteLeaveByEmployee.get(Number(e.id))?.has(d)) continue;
            const k = `${uid}|${d}`;
            const paid = paidUnits.get(k) || 0;
            const unpaid = Math.min(lwpUnits.get(k) || 0, 1 - paid);
            if (presentDates.has(d)) {
              if (paid + unpaid >= 1) continue;
              halfPresent += paid + unpaid;
            }
            appLeaveDays += paid;
            lwpRaw += unpaid;
          }
        }
        const leave = Math.min(workingDays, appLeaveDays + siteLeaveDays);
        // Approved Leave Without Pay: working days with no attendance, not
        // already counted as paid leave (a day is only ever one of them).
        const lwp = Math.min(workingDays - leave, lwpRaw);
        // A leave day still to come was also counted among the upcoming
        // "expected present" days: present + leave never pass the working days.
        const present = Math.min(workingDays - leave - lwp, hasAttendanceData ? presentDates.size - halfPresent + upcomingDays : workingDays);
        const absent = Math.max(0, workingDays - present - leave - lwp);
        const lateCount = lateDatesByEmployee.get(e.id)?.length || 0;
        const extremeLateCount = extremeLateDatesByEmployee.get(e.id)?.length || 0;
        // Extreme = 0: both kinds counted together (lateDeductionsFor).
        const { late: lateDeductionDays, extreme: extremeLateDeductionDays } = lateDeductionsFor(lateCount, extremeLateCount, latePolicy);
        // The sheet's day columns: weekly holidays / Govt. holidays in the
        // period (their own calendar + Duty Roster), and paid leave by kind.
        let weeklyHolidays = 0;
        let govtHolidays = 0;
        for (const d of period.dates) {
          const h: any = hol.get(d);
          if (!h) continue;
          if (h.day_type === "weekend") weeklyHolidays++;
          else govtHolidays++;
        }
        let cl = 0;
        let sl = 0;
        if (e.user_id)
          for (const d of leaveDatesByUser.get(Number(e.user_id)) || []) {
            const k = `${e.user_id}|${d}`;
            const share = paidUnits.get(k) || 1;
            if (hol.has(d) || siteLeaveByEmployee.get(Number(e.id))?.has(d)) continue;
            // A whole day with attendance is a present day; a half day still counts its half.
            if (presentDates.has(d) && share + Math.min(lwpUnits.get(k) || 0, 1 - share) >= 1) continue;
            const kind = leaveKindByUserDate.get(k);
            if (kind === "casual") cl += share;
            else if (kind === "sick") sl += share;
          }
        cl = Math.min(cl, leave);
        sl = Math.min(sl, leave - cl);
        const rule = attendanceRules.get(Number(e.id));
        const where = sheetOf(e);
        const ruled = applyAttendanceRule(
          {
            total_working_days: workingDays,
            present_days: present,
            absent_days: hasAttendanceData ? absent : 0,
            leave_days: leave,
            lwp_days: lwp,
            late_deduction_days: lateDeductionDays,
            extreme_late_deduction_days: extremeLateDeductionDays
          },
          rule
        );
        return {
          employee_id: e.id,
          employee_code: e.employee_code,
          employee_name: e.name,
          department: e.department,
          designation: e.designation,
          total_working_days: ruled.total_working_days,
          present_days: ruled.present_days,
          absent_days: ruled.absent_days,
          leave_days: ruled.leave_days,
          lwp_days: ruled.lwp_days,
          weekly_holidays: weeklyHolidays,
          govt_holidays: govtHolidays,
          cl_days: cl,
          sl_days: sl,
          other_leave_days: Math.max(0, leave - cl - sl),
          sheet: where.sheet,
          site: where.site,
          fixed_salary: !!rule?.fixed_salary,
          no_late_cut: !!rule?.no_late_cut,
          overtime_hours: ot ? ot.hours : 0,
          overtime_rate: ot ? ot.rate : 0,
          overtime_amount: ot ? ot.amount : 0,
          ot_from_approval: !!ot,
          ot_pending: ot ? ot.pending : 0,
          ot_normal_minutes: ot ? ot.normal_minutes : 0,
          ot_off_minutes: ot ? ot.off_minutes : 0,
          ot_normal_rate: ot ? ot.normal_rate : 0,
          ot_off_rate: ot ? ot.off_rate : 0,
          late_count: lateCount,
          late_deduction_days: ruled.late_deduction_days,
          extreme_late_count: extremeLateCount,
          extreme_late_deduction_days: ruled.extreme_late_deduction_days,
          pending_bonus_amount: pendingBonusByEmployee.get(e.id) || 0,
          has_attendance_data: hasAttendanceData,
          has_salary_structure: hasStructure.has(e.id),
          already_generated: alreadyGenerated.has(e.id)
        };
      });

      res.json({
        month_year: monthYear,
        period_start: monthStart,
        period_end: monthEnd,
        ot_pending_total: otPendingTotal,
        days_in_month: daysInMonth,
        working_days: workingDaysDisplay,
        late_policy: {
          shift_start_time: latePolicy.shift_start_time,
          grace_minutes: latePolicy.grace_minutes,
          lates_per_deduction_day: latePolicy.lates_per_deduction_day,
          extreme_grace_minutes: latePolicy.extreme_grace_minutes,
          extreme_lates_per_deduction_day: latePolicy.extreme_lates_per_deduction_day
        },
        employees: result
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to load attendance summary." });
    }
  });

  // Step 4 data source: runs the exact same payroll math as POST /generate
  // for each row the wizard is about to submit, but never writes anything —
  // lets the Admin see the final Basic/Allowances/Deductions/Net Salary
  // breakdown (and catch a missing Salary Structure or a duplicate run)
  // before committing in Step 5.
  app.post("/api/payroll/generate-preview", authenticateToken, requireAdmin, requireModuleLayer("payroll", "payroll_calculate"), async (req: any, res) => {
    try {
      const monthYear = String(req.body?.month_year || "");
      if (!MONTH_YEAR_RE.test(monthYear)) return res.status(400).json({ error: "month_year must be in 'YYYY-MM' format." });
      // Accounts calculates with the days HR submitted (PayrollRunDrafts.ts).
      const days = await applySubmittedDays(queryDB, hasModuleLayer as any, req.user, monthYear, Array.isArray(req.body?.employees) ? req.body.employees : []);
      if ("error" in days) return res.status(400).json({ error: days.error });
      const rows: any[] = days.employees;

      const existingRows = await queryDB("SELECT employee_id FROM payrolls WHERE month_year = ?", [monthYear]);
      const alreadyGenerated = new Set<number>(existingRows.map((r: any) => Number(r.employee_id)));

      // The salary in force by the salary month's own last day (25th with a
      // 26th start), not the calendar month's.
      const structuresUntil = (await getSalaryPeriod(monthYear)).end;
      const results = [];
      for (const row of rows) {
        const employeeId = Number(row?.employee_id);
        if (!employeeId) {
          results.push({ employee_id: row?.employee_id, error: "Missing employee_id." });
          continue;
        }
        if (alreadyGenerated.has(employeeId)) {
          results.push({ employee_id: employeeId, already_generated: true, error: `Payroll for ${monthYear} already exists for this employee.` });
          continue;
        }
        const structureRows = await queryDB(
          `SELECT * FROM salary_structures WHERE employee_id = ? AND effective_date <= ? ORDER BY effective_date DESC, id DESC LIMIT 1`,
          [employeeId, structuresUntil]
        );
        if (structureRows.length === 0) {
          results.push({ employee_id: employeeId, error: "No Salary Structure set up for this employee yet." });
          continue;
        }
        const structure = structureRows[0];

        const workingDays = Math.max(1, Math.round(num(row.total_working_days)));
        const present = Math.max(0, halfStep(num(row.present_days)));
        const absent = Math.max(0, halfStep(num(row.absent_days)));
        const lwp = Math.max(0, halfStep(num(row.lwp_days)));
        const lateCount = Math.max(0, Math.round(num(row.late_count)));
        const lateDeductionDays = Math.max(0, Math.round(num(row.late_deduction_days)));
        const otAmount = money(num(row.overtime_amount));
        const bonus = money(num(row.bonus_amount));
        const otherDed = money(num(row.other_deduction));
        const daysProblem = payDaysProblem({ workingDays, present, absent, leave: Math.max(0, halfStep(num(row.leave_days))), lwp, lateDeductionDays });
        if (daysProblem) {
          results.push({ employee_id: employeeId, error: daysProblem });
          continue;
        }

        const grossSalary = Number(structure.gross_salary);
        const basicSalary = Number(structure.basic_salary);
        const allowancesTotal = money(grossSalary - basicSalary);
        const perDayGross = grossSalary / workingDays;
        // Late Attendance Policy folds in here as extra unpaid-equivalent
        // days, same rate as an absence — "3 lates = 1 day" means the 4th
        // "day" charged is priced exactly like an Absent/LWP day, not a
        // separate line item.
        const unpaidDays = absent + lwp + lateDeductionDays;
        const lateDeductionAmount = money(perDayGross * lateDeductionDays);
        // Earnings are the full monthly amounts; every unpaid day (Absent,
        // LWP and Late-policy days) is priced at the per-day gross and taken
        // off once, as absent_deduction. Paid Leave days cost nothing, and
        // Gross Earned - Total Deduction always equals Net Salary.
        const basicAmount = money(basicSalary);
        const allowancesEarned = money(allowancesTotal);
        const absentDeduction = money(perDayGross * unpaidDays);
        const grossEarned = money(basicAmount + allowancesEarned + otAmount + bonus);
        const taxDeduction = money(Number(structure.tax_deduction) || 0);
        const pfDeduction = money(Number(structure.pf_deduction) || 0);

        // Loans / advances by their plan (LoanPlan.ts); loan = the Loan part on
        // its own (employee_advances.kind) for the Top Sheet.
        const { total: advanceDeduction, loan: loanDeduction } = await loanCutFor(queryDB, employeeId, monthYear);

        // Allowance & Adjustment lines (PayrollItemsRoutes.ts).
        const pay = await computePayLines(queryDB, employeeId, monthYear);
        const grossWithItems = money(grossEarned + pay.earnings);
        const totalDeduction = money(absentDeduction + taxDeduction + pfDeduction + advanceDeduction + otherDed + pay.deductions);
        const netSalary = money(grossWithItems - totalDeduction);
        if (netSalary < 0) {
          results.push({ employee_id: employeeId, error: negativeNetMessage(netSalary) });
          continue;
        }
        const paymentSplit = await buildPaymentSplit(employeeId, netSalary);

        results.push({
          employee_id: employeeId,
          basic_amount: basicAmount,
          allowances_earned: allowancesEarned,
          overtime_amount: otAmount,
          bonus_amount: bonus,
          item_earnings: pay.earnings,
          item_deductions: pay.deductions,
          pay_lines: pay.lines,
          gross_earned: grossWithItems,
          absent_deduction: absentDeduction,
          late_count: lateCount,
          late_deduction_days: lateDeductionDays,
          late_deduction_amount: lateDeductionAmount,
          tax_deduction: taxDeduction,
          pf_deduction: pfDeduction,
          advance_deduction: advanceDeduction,
          loan_deduction: loanDeduction,
          other_deduction: otherDed,
          total_deduction: totalDeduction,
          net_salary: netSalary,
          payment_split: paymentSplit
        });
      }

      res.json({ month_year: monthYear, results });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to calculate payroll preview." });
    }
  });

  // Step 5: commits Step 3/4's rows the same way POST /generate does, one
  // INSERT per employee — just looped server-side so the wizard's "Submit"
  // is a single request. Any row that fails (duplicate, missing structure,
  // employee not found) is reported per-employee in `results` rather than
  // aborting the whole batch, so a batch of 50 with one bad row still
  // processes the other 49.
  app.post("/api/payroll/generate-bulk", authenticateToken, requireAdmin, requireModuleLayer("payroll", "payroll_calculate"), async (req: any, res) => {
    try {
      const monthYear = String(req.body?.month_year || "");
      if (!MONTH_YEAR_RE.test(monthYear)) return res.status(400).json({ error: "month_year must be in 'YYYY-MM' format." });
      const lock = await monthLocked(queryDB, monthYear);
      if (lock) return res.status(400).json({ error: lockedMessage(lock) });
      // Accounts submits with the days HR submitted (PayrollRunDrafts.ts).
      const days = await applySubmittedDays(queryDB, hasModuleLayer as any, req.user, monthYear, Array.isArray(req.body?.employees) ? req.body.employees : []);
      if ("error" in days) return res.status(400).json({ error: days.error });
      const rows: any[] = days.employees;
      const method = typeof req.body?.payment_method === "string" && req.body.payment_method.trim() ? req.body.payment_method.trim().slice(0, 50) : "Bank Transfer";

      // Overtime as approved (OvertimeRoutes.ts) — a row that pays other
      // hours or another amount needs a reason, kept in ot_payroll_changes.
      const otPeriod = await getSalaryPeriod(monthYear);
      const otSource = await payableOt(queryDB, otPeriod.start, otPeriod.end, rows.map((r: any) => Number(r?.employee_id)).filter(Boolean)).catch(() => new Map());

      const results = [];
      for (const row of rows) {
        const employeeId = Number(row?.employee_id);
        if (!employeeId) {
          results.push({ employee_id: row?.employee_id, success: false, error: "Missing employee_id." });
          continue;
        }
        try {
          const empRows = await queryDB("SELECT id, company_id FROM all_employees WHERE id = ?", [employeeId]);
          if (empRows.length === 0) {
            results.push({ employee_id: employeeId, success: false, error: "Employee not found." });
            continue;
          }
          if (Number(empRows[0].company_id ?? 1) !== activeCompanyId()) {
            results.push({ employee_id: employeeId, success: false, error: "This employee's salary is run by their own company." });
            continue;
          }
          const blocked = negativeAmount(row) || (await inactiveEmployeeBlock(queryDB, employeeId, monthYear));
          if (blocked) {
            results.push({ employee_id: employeeId, success: false, error: blocked });
            continue;
          }
          const existing = await queryDB("SELECT id FROM payrolls WHERE employee_id = ? AND month_year = ?", [employeeId, monthYear]);
          if (existing.length > 0) {
            results.push({ employee_id: employeeId, success: false, error: `Payroll for ${monthYear} already exists for this employee.` });
            continue;
          }
          const structureRows = await queryDB(
            `SELECT * FROM salary_structures WHERE employee_id = ? AND effective_date <= ? ORDER BY effective_date DESC, id DESC LIMIT 1`,
            [employeeId, otPeriod.end]
          );
          if (structureRows.length === 0) {
            results.push({ employee_id: employeeId, success: false, error: "No Salary Structure set up for this employee yet." });
            continue;
          }
          const structure = structureRows[0];

          const workingDays = Math.max(1, Math.round(num(row.total_working_days)));
          const present = Math.max(0, halfStep(num(row.present_days)));
          const absent = Math.max(0, halfStep(num(row.absent_days)));
          const leave = Math.max(0, halfStep(num(row.leave_days)));
          const lwp = Math.max(0, halfStep(num(row.lwp_days)));
          const lateCount = Math.max(0, Math.round(num(row.late_count)));
          const lateDeductionDays = Math.max(0, Math.round(num(row.late_deduction_days)));
          const otHours = num(row.overtime_hours);
          const otAmount = money(num(row.overtime_amount));
          const bonus = money(num(row.bonus_amount));
          const otherDed = money(num(row.other_deduction));
          const daysProblem = payDaysProblem({ workingDays, present, absent, leave, lwp, lateDeductionDays });
          if (daysProblem) {
            results.push({ employee_id: employeeId, success: false, error: daysProblem });
            continue;
          }
          const otWas = otSource.get(employeeId) || { hours: 0, amount: 0 };
          const otChanged = Math.abs(otHours - otWas.hours) > 0.009 || Math.abs(otAmount - otWas.amount) > 0.009;
          const otReason = typeof row.ot_change_reason === "string" ? row.ot_change_reason.trim().slice(0, 500) : "";
          if (otChanged && otReason.length < 3) {
            results.push({ employee_id: employeeId, success: false, error: `Overtime changed from ${otWas.hours} h (approved) to ${otHours} h — give the reason.` });
            continue;
          }
          const note = typeof row.remarks === "string" ? row.remarks.trim().slice(0, 1000) : null;

          const grossSalary = Number(structure.gross_salary);
          const basicSalary = Number(structure.basic_salary);
          const allowancesTotal = money(grossSalary - basicSalary);
          const perDayGross = grossSalary / workingDays;
          const unpaidDays = absent + lwp + lateDeductionDays;
          const lateDeductionAmount = money(perDayGross * lateDeductionDays);
          // Earnings are the full monthly amounts; every unpaid day (Absent,
        // LWP and Late-policy days) is priced at the per-day gross and taken
        // off once, as absent_deduction. Paid Leave days cost nothing, and
        // Gross Earned - Total Deduction always equals Net Salary.
        const basicAmount = money(basicSalary);
          const allowancesEarned = money(allowancesTotal);
          const absentDeduction = money(perDayGross * unpaidDays);
          const grossEarned = money(basicAmount + allowancesEarned + otAmount + bonus);
          const taxDeduction = money(Number(structure.tax_deduction) || 0);
          const pfDeduction = money(Number(structure.pf_deduction) || 0);

          // Loans / advances by their plan (LoanPlan.ts); loan = the Loan part on
          // its own (employee_advances.kind) for the Top Sheet.
          const { total: advanceDeduction, loan: loanDeduction } = await loanCutFor(queryDB, employeeId, monthYear);

          // Allowance & Adjustment lines (PayrollItemsRoutes.ts).
          const pay = await computePayLines(queryDB, employeeId, monthYear);
          const grossWithItems = money(grossEarned + pay.earnings);
          const totalDeduction = money(absentDeduction + taxDeduction + pfDeduction + advanceDeduction + otherDed + pay.deductions);
          const netSalary = money(grossWithItems - totalDeduction);
          if (netSalary < 0) {
            results.push({ employee_id: employeeId, success: false, error: negativeNetMessage(netSalary) });
            continue;
          }
          const paymentSplit = await buildPaymentSplit(employeeId, netSalary);
          // An employee with a configured Bank/MFS split is paid out that
          // way regardless of the run's single global Payment Method
          // dropdown — that dropdown only applies as the fallback for
          // employees with no split configured (see buildPaymentSplit).
          const effectiveMethod = paymentSplit.length > 0 ? "Split (Bank/MFS)" : method;

          const result = await queryDB(
            `INSERT INTO payrolls
               (employee_id, month_year, total_working_days, present_days, absent_days, leave_days, lwp_days, overtime_hours,
                basic_amount, allowances_total, overtime_amount, bonus_amount, gross_earned,
                absent_deduction, late_count, late_deduction_days, late_deduction_amount,
                tax_deduction, pf_deduction, advance_deduction, other_deduction, total_deduction,
                net_salary, payment_status, payment_method, remarks, generated_by, item_earnings, item_deductions)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', ?, ?, ?, ?, ?)`,
            [
              employeeId, monthYear, workingDays, present, absent, leave, lwp, otHours,
              basicAmount, allowancesEarned, otAmount, bonus, grossWithItems,
              absentDeduction, lateCount, lateDeductionDays, lateDeductionAmount,
              taxDeduction, pfDeduction, advanceDeduction, otherDed, totalDeduction,
              netSalary, effectiveMethod, note, req.user.id, pay.earnings, pay.deductions
            ]
          );
          await savePayLines(queryDB, Number(result.insertId), employeeId, monthYear, pay.lines);
          if (loanDeduction) await queryDB("UPDATE payrolls SET loan_deduction = ? WHERE id = ?", [loanDeduction, Number(result.insertId)]);
          await savePaymentSplit(Number(result.insertId), paymentSplit);
          // Consume any staged bonus for this employee/month now that a
          // real run exists — prevents it from being offered/applied again.
          await queryDB("DELETE FROM pending_bonuses WHERE employee_id = ? AND month_year = ?", [employeeId, monthYear]);
          if (otChanged) {
            await queryDB(
              "INSERT INTO ot_payroll_changes (employee_id, month_year, from_hours, to_hours, from_amount, to_amount, reason, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
              [employeeId, monthYear, otWas.hours, otHours, otWas.amount, otAmount, otReason, req.user.id]
            ).catch(() => {});
          }
          results.push({ employee_id: employeeId, success: true, id: result.insertId, net_salary: netSalary, payment_split: paymentSplit });
        } catch (rowErr: any) {
          results.push({ employee_id: employeeId, success: false, error: rowErr?.code === "ER_DUP_ENTRY" ? "Payroll for this employee/month has already been generated." : (rowErr?.message || "Failed to generate payroll.") });
        }
      }

      // Made: the month HR submitted is done (no more changes from HR).
      if (results.some((r: any) => r.success)) await markRunDraftDone(queryDB, monthYear, Number(req.user.id));
      res.json({ month_year: monthYear, results });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to process payroll batch." });
    }
  });

  // Generate one employee's payroll for one month. Pulls the salary
  // structure in effect as of the LAST day of the salary month (so a mid-month
  // raise applies from the month it took effect, not retroactively to
  // structures set up after the fact) and any active advance(s) for the
  // employee, then computes every earnings/deduction column server-side —
  // the request body only supplies attendance counts and the few figures
  // that genuinely vary run-to-run (overtime, bonus, ad-hoc deduction).
  app.post("/api/payroll/generate", authenticateToken, requireAdmin, requireModuleLayer("payroll", "payroll_calculate"), async (req: any, res) => {
    try {
      // Accounts: the days HR submitted for this employee (PayrollRunDrafts.ts).
      if (MONTH_YEAR_RE.test(String(req.body?.month_year || ""))) {
        const days = await applySubmittedDays(queryDB, hasModuleLayer as any, req.user, String(req.body.month_year), [req.body || {}]);
        if ("error" in days) return res.status(400).json({ error: days.error });
        if (!days.employees.length) return res.status(400).json({ error: "This employee isn't in the month HR submitted." });
        req.body = days.employees[0];
      }
      const {
        employee_id,
        month_year,
        total_working_days,
        present_days,
        absent_days,
        leave_days,
        lwp_days,
        late_count,
        late_deduction_days,
        overtime_hours,
        overtime_amount,
        bonus_amount,
        other_deduction,
        payment_method,
        remarks
      } = req.body || {};

      if (!employee_id) return res.status(400).json({ error: "employee_id is required." });
      const lockG = month_year ? await monthLocked(queryDB, String(month_year)) : null;
      if (lockG) return res.status(400).json({ error: lockedMessage(lockG) });
      if (!month_year || !MONTH_YEAR_RE.test(String(month_year))) {
        return res.status(400).json({ error: "month_year must be in 'YYYY-MM' format." });
      }
      const empRows = await queryDB("SELECT id, name, company_id FROM all_employees WHERE id = ?", [Number(employee_id)]);
      if (empRows.length === 0) return res.status(404).json({ error: "Employee not found." });
      if (Number(empRows[0].company_id ?? 1) !== activeCompanyId())
        return res.status(400).json({ error: "This employee's salary is run by their own company." });
      const negG = negativeAmount(req.body);
      if (negG) return res.status(400).json({ error: negG });
      const goneG = await inactiveEmployeeBlock(queryDB, Number(employee_id), String(month_year));
      if (goneG) return res.status(400).json({ error: goneG });

      const existing = await queryDB("SELECT id FROM payrolls WHERE employee_id = ? AND month_year = ?", [Number(employee_id), String(month_year)]);
      if (existing.length > 0) {
        return res.status(400).json({ error: `Payroll for ${month_year} has already been generated for this employee.` });
      }

      const structureRows = await queryDB(
        `SELECT * FROM salary_structures
         WHERE employee_id = ? AND effective_date <= ?
         ORDER BY effective_date DESC, id DESC LIMIT 1`,
        [Number(employee_id), (await getSalaryPeriod(String(month_year))).end]
      );
      if (structureRows.length === 0) {
        return res.status(400).json({ error: "This employee has no Salary Structure set up yet — add one before generating Payroll." });
      }
      const structure = structureRows[0];

      const workingDays = Math.max(1, Math.round(num(total_working_days)));
      const present = Math.max(0, halfStep(num(present_days)));
      const absent = Math.max(0, halfStep(num(absent_days)));
      const leave = Math.max(0, halfStep(num(leave_days)));
      const lwp = Math.max(0, halfStep(num(lwp_days)));
      const lateCount = Math.max(0, Math.round(num(late_count)));
      const lateDeductionDays = Math.max(0, Math.round(num(late_deduction_days)));
      const otHours = num(overtime_hours);
      const otAmount = money(num(overtime_amount));
      const bonus = money(num(bonus_amount));
      const otherDed = money(num(other_deduction));
      const daysProblem = payDaysProblem({ workingDays, present, absent, leave, lwp, lateDeductionDays });
      if (daysProblem) return res.status(400).json({ error: daysProblem });
      const method = typeof payment_method === "string" && payment_method.trim() ? payment_method.trim().slice(0, 50) : "Bank Transfer";
      const note = typeof remarks === "string" ? remarks.trim().slice(0, 1000) : null;

      const grossSalary = Number(structure.gross_salary);
      const basicSalary = Number(structure.basic_salary);
      const allowancesTotal = money(grossSalary - basicSalary);
      const perDayGross = grossSalary / workingDays;

      // Basic + Allowances scale with days actually present; Absent/LWP/Late-
      // deduction days are the ones that cost the employee pay (Leave days
      // are paid, hence excluded here).
      const unpaidDays = absent + lwp + lateDeductionDays;
      const lateDeductionAmount = money(perDayGross * lateDeductionDays);
      // Earnings are the full monthly amounts; every unpaid day (Absent,
        // LWP and Late-policy days) is priced at the per-day gross and taken
        // off once, as absent_deduction. Paid Leave days cost nothing, and
        // Gross Earned - Total Deduction always equals Net Salary.
        const basicAmount = money(basicSalary);
      const allowancesEarned = money(allowancesTotal);
      const absentDeduction = money(perDayGross * unpaidDays);
      const grossEarned = money(basicAmount + allowancesEarned + otAmount + bonus);

      const taxDeduction = money(Number(structure.tax_deduction) || 0);
      const pfDeduction = money(Number(structure.pf_deduction) || 0);

      // Active advances for this employee — deduct up to whatever's left on
      // each one, never more than the outstanding balance, and never more
      // than net pay can absorb across all of them combined.
      // Loans / advances by their plan (LoanPlan.ts); loan = the Loan part on
      // its own (employee_advances.kind) for the Top Sheet.
      const { total: advanceDeduction, loan: loanDeduction } = await loanCutFor(queryDB, Number(employee_id), String(month_year));

      // Allowance & Adjustment lines (PayrollItemsRoutes.ts).
      const pay = await computePayLines(queryDB, Number(employee_id), String(month_year));
      const grossWithItems = money(grossEarned + pay.earnings);
      const totalDeduction = money(absentDeduction + taxDeduction + pfDeduction + advanceDeduction + otherDed + pay.deductions);
      const netSalary = money(grossWithItems - totalDeduction);
      if (netSalary < 0) return res.status(400).json({ error: negativeNetMessage(netSalary) });
      const paymentSplit = await buildPaymentSplit(Number(employee_id), netSalary);

      const result = await queryDB(
        `INSERT INTO payrolls
           (employee_id, month_year, total_working_days, present_days, absent_days, leave_days, lwp_days, overtime_hours,
            basic_amount, allowances_total, overtime_amount, bonus_amount, gross_earned,
            absent_deduction, late_count, late_deduction_days, late_deduction_amount,
            tax_deduction, pf_deduction, advance_deduction, other_deduction, total_deduction,
            net_salary, payment_status, payment_method, remarks, generated_by, item_earnings, item_deductions)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', ?, ?, ?, ?, ?)`,
        [
          Number(employee_id), month_year, workingDays, present, absent, leave, lwp, otHours,
          basicAmount, allowancesEarned, otAmount, bonus, grossWithItems,
          absentDeduction, lateCount, lateDeductionDays, lateDeductionAmount,
          taxDeduction, pfDeduction, advanceDeduction, otherDed, totalDeduction,
          netSalary, paymentSplit.length > 0 ? "Split (Bank/MFS)" : method, note, req.user.id, pay.earnings, pay.deductions
        ]
      );
      await savePaymentSplit(Number(result.insertId), paymentSplit);
      await savePayLines(queryDB, Number(result.insertId), Number(employee_id), String(month_year), pay.lines);
      if (loanDeduction) await queryDB("UPDATE payrolls SET loan_deduction = ? WHERE id = ?", [loanDeduction, Number(result.insertId)]);
      // Consume any staged bonus for this employee/month now that a real
      // run exists — prevents it from being offered/applied again.
      await queryDB("DELETE FROM pending_bonuses WHERE employee_id = ? AND month_year = ?", [Number(employee_id), month_year]);
      res.json({ success: true, id: result.insertId, net_salary: netSalary });
    } catch (err: any) {
      if (err && err.code === "ER_DUP_ENTRY") {
        return res.status(400).json({ error: "Payroll for this employee/month has already been generated." });
      }
      res.status(500).json({ error: err.message || "Failed to generate payroll." });
    }
  });

  // Edits an un-paid or processed run (e.g. correcting attendance counts
  // after the fact) — recomputes the same way generate does. Once Paid, a
  // run is part of the disbursed record and can no longer be edited here
  // (undo the payment first via a Superadmin-reviewed process outside this
  // route, same caution the app takes with Conveyance disbursement).
  // Editing a generated run, split like Run Payroll: the days are HR's
  // ("Payroll"); OT, fine and payment method HR's or Accounts' Run Payroll
  // layer; the bonus Accounts' ("Bonus", or Run Payroll, which sets it in
  // step 3). Bonus & Incentive applies a bonus this way.
  const payrollEditGate = async (req: any, res: any, next: any) => {
    try {
      const [prepare, calc, bonusLayer, amounts] = await Promise.all([
        hasModuleLayer(req.user, "payroll", "read"),
        hasModuleLayer(req.user, "payroll", "payroll_calculate"),
        hasModuleLayer(req.user, "payroll", "bonus_manage"),
        hasModuleLayer(req.user, "payroll", "salary_amounts")
      ]);
      if (!prepare && !calc && !bonusLayer) return res.status(403).json({ error: "You don't have access to change payroll runs." });
      // HR without "See salary amounts" changes days only.
      req.payrollEdit = { days: prepare, money: (prepare && amounts) || calc, bonus: (bonusLayer || calc) && amounts };
      next();
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };
  app.put("/api/payroll/:id", authenticateToken, requireAdmin, payrollEditGate, async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM payrolls WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Payroll record not found." });
      const existing = rows[0];
      if (existing.payment_status === "paid") {
        return res.status(400).json({ error: "A Paid payroll run can't be edited." });
      }
      const lockE = await monthLocked(queryDB, String(existing.month_year));
      if (lockE) return res.status(400).json({ error: lockedMessage(lockE) });
      const negE = negativeAmount(req.body);
      if (negE) return res.status(400).json({ error: negE });

      const workingDays = Math.max(1, Math.round(num(req.body?.total_working_days, existing.total_working_days)));
      const present = Math.max(0, halfStep(num(req.body?.present_days, existing.present_days)));
      const absent = Math.max(0, halfStep(num(req.body?.absent_days, existing.absent_days)));
      const leave = Math.max(0, halfStep(num(req.body?.leave_days, existing.leave_days)));
      const lwp = Math.max(0, halfStep(num(req.body?.lwp_days, existing.lwp_days)));
      const daysProblem = payDaysProblem({ workingDays, present, absent, leave, lwp, lateDeductionDays: Math.max(0, Math.round(num(existing.late_deduction_days))) });
      if (daysProblem) return res.status(400).json({ error: daysProblem });
      const otHours = num(req.body?.overtime_hours, existing.overtime_hours);
      const otAmount = money(num(req.body?.overtime_amount, existing.overtime_amount));
      const bonus = money(num(req.body?.bonus_amount, existing.bonus_amount));
      const otherDed = money(num(req.body?.other_deduction, existing.other_deduction));
      const method = typeof req.body?.payment_method === "string" && req.body.payment_method.trim() ? req.body.payment_method.trim().slice(0, 50) : existing.payment_method;
      const note = req.body?.remarks !== undefined ? String(req.body.remarks).trim().slice(0, 1000) : existing.remarks;
      // Bonus is Accounts' ("Bonus" layer); with only that layer nothing else may change.
      const same = (a: any, b: any) => Math.abs(Number(a || 0) - Number(b || 0)) < 0.005;
      if (!same(existing.bonus_amount, bonus) && !req.payrollEdit?.bonus)
        return res.status(403).json({ error: "Only Accounts (Payroll → Bonus — add / change) can change a bonus." });
      const daysChanged =
        workingDays !== Number(existing.total_working_days) ||
        present !== Number(existing.present_days) ||
        absent !== Number(existing.absent_days) ||
        leave !== Number(existing.leave_days) ||
        lwp !== Number(existing.lwp_days);
      if (daysChanged && !req.payrollEdit?.days) return res.status(403).json({ error: "The attendance days are HR's (Payroll → Payroll) — ask HR to change them." });
      const moneyChanged = !same(otHours, existing.overtime_hours) || !same(otAmount, existing.overtime_amount) || !same(otherDed, existing.other_deduction) || method !== existing.payment_method;
      if (moneyChanged && !req.payrollEdit?.money) return res.status(403).json({ error: "With the Bonus permission only the bonus can be changed." });

      const structureRows = await queryDB(
        `SELECT * FROM salary_structures
         WHERE employee_id = ? AND effective_date <= ?
         ORDER BY effective_date DESC, id DESC LIMIT 1`,
        [existing.employee_id, (await getSalaryPeriod(String(existing.month_year))).end]
      );
      if (structureRows.length === 0) {
        return res.status(400).json({ error: "This employee no longer has a Salary Structure covering this month." });
      }
      const structure = structureRows[0];
      const grossSalary = Number(structure.gross_salary);
      const basicSalary = Number(structure.basic_salary);
      const allowancesTotal = money(grossSalary - basicSalary);
      const perDayGross = grossSalary / workingDays;
      // Keep the Late-policy days this run was generated with.
      const lateDeductionDays = Math.max(0, Math.round(num(existing.late_deduction_days)));
      const unpaidDays = absent + lwp + lateDeductionDays;
      const lateDeductionAmount = money(perDayGross * lateDeductionDays);

      // Earnings are the full monthly amounts; every unpaid day (Absent,
        // LWP and Late-policy days) is priced at the per-day gross and taken
        // off once, as absent_deduction. Paid Leave days cost nothing, and
        // Gross Earned - Total Deduction always equals Net Salary.
        const basicAmount = money(basicSalary);
      const allowancesEarned = money(allowancesTotal);
      const absentDeduction = money(perDayGross * unpaidDays);
      const grossEarned = money(basicAmount + allowancesEarned + otAmount + bonus);
      const taxDeduction = money(Number(structure.tax_deduction) || 0);
      const pfDeduction = money(Number(structure.pf_deduction) || 0);

      // Loans / advances by their plan (LoanPlan.ts); loan = the Loan part on
      // its own (employee_advances.kind) for the Top Sheet.
      const { total: advanceDeduction, loan: loanDeduction } = await loanCutFor(queryDB, Number(existing.employee_id), String(existing.month_year));

      // Allowance & Adjustment lines, worked out again for this run (its own
      // earlier lines don't count against an adjustment's balance).
      const pay = await computePayLines(queryDB, Number(existing.employee_id), String(existing.month_year), Number(existing.id));
      const grossWithItems = money(grossEarned + pay.earnings);
      const totalDeduction = money(absentDeduction + taxDeduction + pfDeduction + advanceDeduction + otherDed + pay.deductions);
      const netSalary = money(grossWithItems - totalDeduction);
      if (netSalary < 0) return res.status(400).json({ error: negativeNetMessage(netSalary) });

      await queryDB(
        `UPDATE payrolls SET
           total_working_days = ?, present_days = ?, absent_days = ?, leave_days = ?, lwp_days = ?, overtime_hours = ?,
           basic_amount = ?, allowances_total = ?, overtime_amount = ?, bonus_amount = ?, gross_earned = ?,
           absent_deduction = ?, late_deduction_amount = ?, tax_deduction = ?, pf_deduction = ?, advance_deduction = ?, other_deduction = ?, total_deduction = ?,
           net_salary = ?, payment_method = ?, remarks = ?, item_earnings = ?, item_deductions = ?, last_edited_by = ?
         WHERE id = ?`,
        [
          workingDays, present, absent, leave, lwp, otHours,
          basicAmount, allowancesEarned, otAmount, bonus, grossWithItems,
          absentDeduction, lateDeductionAmount, taxDeduction, pfDeduction, advanceDeduction, otherDed, totalDeduction,
          netSalary, method, note, pay.earnings, pay.deductions, req.user.id, req.params.id
        ]
      );
      await savePayLines(queryDB, Number(existing.id), Number(existing.employee_id), String(existing.month_year), pay.lines);
      await queryDB("UPDATE payrolls SET loan_deduction = ? WHERE id = ?", [loanDeduction, Number(existing.id)]);
      await syncPaymentSplits(queryDB, Number(existing.id), netSalary);
      // HR's day change from Approval (Edit days): who, what and why, in the month's history.
      const why = typeof req.body?.change_reason === "string" ? req.body.change_reason.trim().slice(0, 500) : "";
      if (daysChanged) {
        const [bt] = ((await queryDB("SELECT id FROM payroll_batches WHERE month_year = ? LIMIT 1", [existing.month_year]).catch(() => [])) || []) as any[];
        const [emp] = ((await queryDB("SELECT name FROM all_employees WHERE id = ?", [existing.employee_id]).catch(() => [])) || []) as any[];
        const what = `${emp?.name || "Employee"}: P/A/L/LWP ${existing.present_days}/${existing.absent_days}/${existing.leave_days}/${existing.lwp_days} → ${present}/${absent}/${leave}/${lwp}${why ? ` — ${why}` : ""}`;
        if (bt) await queryDB("INSERT INTO payroll_batch_events (batch_id, action, user_id, note) VALUES (?, 'days_changed', ?, ?)", [bt.id, req.user.id, what.slice(0, 1000)]).catch(() => {});
      }
      res.json({ success: true, net_salary: netSalary });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to update payroll." });
    }
  });

  // One employee's salary, outside the month's own approval (e.g. a salary
  // released from hold after the month went to Accounts): the HR Director
  // approves it (Payroll layer "hrd_review"; "audit_approve" still works for
  // an account set up before the HR Director step), Accounts pays it.
  // The month has to be past HR already (PayrollApprovalRoutes.ts).
  app.post("/api/payroll/:id/process", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      if (!(await hasModuleLayer(req.user, "payroll", "hrd_review")) && !(await hasModuleLayer(req.user, "payroll", "audit_approve"))) {
        return res.status(403).json({ error: "You don't have the HR Director review permission." });
      }
      const rows = await queryDB("SELECT * FROM payrolls WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Payroll record not found." });
      if (rows[0].payment_status !== "unpaid") return res.status(400).json({ error: "Only an Unpaid payroll run can be marked Processed." });
      if (Number(rows[0].is_held)) return res.status(400).json({ error: "This salary is on hold. Release it first." });
      const b = await batchFor(queryDB, String(rows[0].month_year));
      if (!b || !["approved", "paid"].includes(b.status)) {
        return res.status(400).json({ error: "This month's salary has to reach Accounts first (Payroll → Approval)." });
      }
      // Same duty split as approving the month (PayrollApprovalRoutes.ts).
      const me = Number(req.user.id);
      if (req.user.role !== "superadmin" && [rows[0].generated_by, rows[0].last_edited_by, b.submitted_by].some((u) => Number(u) === me)) {
        return res.status(403).json({ error: "You ran, changed or submitted this salary — someone else has to approve it." });
      }
      const pr: any = await queryDB("UPDATE payrolls SET payment_status = 'processed' WHERE id = ? AND payment_status = 'unpaid' AND COALESCE(is_held, 0) = 0", [req.params.id]);
      if (pr && pr.affectedRows === 0) return res.status(409).json({ error: "This payroll run was just changed by someone else — reload it." });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Marks the run as actually disbursed AND, in the same step, applies its
  // advance_deduction against the employee's active advance(s) — the one
  // moment this app permanently records that money as recovered. Only
  // Accounts, and only once Audit has processed it.
  app.post("/api/payroll/:id/mark-paid", authenticateToken, requireAdmin, requireModuleLayer("payroll", "accounts_pay"), async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM payrolls WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Payroll record not found." });
      const payroll = rows[0];
      if (payroll.payment_status === "paid") return res.status(400).json({ error: "This payroll run is already marked Paid." });
      if (Number(payroll.is_held)) return res.status(400).json({ error: "This salary is on hold. Release it first." });
      if (payroll.payment_status !== "processed") return res.status(400).json({ error: "Audit has to approve (process) this salary before it can be paid." });
      const bp = await batchFor(queryDB, String(payroll.month_year));
      const meP = Number(req.user.id);
      if (req.user.role !== "superadmin" && [payroll.generated_by, payroll.last_edited_by, bp?.submitted_by, bp?.audited_by].some((u) => Number(u) === meP)) {
        return res.status(403).json({ error: "You ran, changed, submitted or approved this salary — someone else from Accounts has to pay it." });
      }
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body?.payment_date || "")) ? String(req.body.payment_date) : todayInDhakaStr();
      const method = typeof req.body?.payment_method === "string" ? req.body.payment_method.trim().slice(0, 50) || null : null;
      const reference = typeof req.body?.payment_reference === "string" ? req.body.payment_reference.trim().slice(0, 150) || null : null;
      const paidNow = await settlePaidPayroll(queryDB, payroll, req.user.id, { date, method, reference });
      if (!paidNow) return res.status(409).json({ error: "This payroll run was just marked Paid by someone else." });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to mark as paid." });
    }
  });

  app.delete("/api/payroll/:id", authenticateToken, requireAdmin, requireModule("payroll"), async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM payrolls WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Payroll record not found." });
      if (rows[0].payment_status === "paid") {
        return res.status(400).json({ error: "A Paid payroll run can't be deleted." });
      }
      const lockD = await monthLocked(queryDB, String(rows[0].month_year));
      if (lockD) return res.status(400).json({ error: lockedMessage(lockD) });
      await queryDB("DELETE FROM payrolls WHERE id = ?", [req.params.id]);
      // Its bonus waits for the month again (the run had used up the staged
      // one), so running the salary once more doesn't lose it.
      const bonus = money(num(rows[0].bonus_amount));
      if (bonus > 0) {
        await queryDB(
          `INSERT INTO pending_bonuses (employee_id, month_year, amount, reason, created_by) VALUES (?, ?, ?, ?, ?)`,
          [Number(rows[0].employee_id), String(rows[0].month_year), bonus, "Bonus of the deleted salary run", req.user.id]
        );
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}