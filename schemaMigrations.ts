/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { ensureAccountBlockSchema } from "./AccountBlock";
import { widenEnum } from "./enumWiden";
import { getStartupMarker, setStartupMarker } from "./startupOnce";
import { ensureOnboardingSchema } from "./OnboardingSelfServiceRoutes";
import { ensureHrReminderSchema } from "./HrRemindersRoutes";
import { ensureActiveUsersSchema } from "./ActiveUsersRoutes";
import { ensureSessionSecuritySchema } from "./SessionSecurity";
import { ensureAlertsSchema } from "./Alerts";
import { ensureAssetManagementSchema } from "./AssetManagementRoutes";
import { ensureBillClaimPolicySchema } from "./BillClaimPolicy";
import { ensureChatSchema } from "./ChatRoutes";
import { ensureCompanySchema } from "./CompanyRoutes";
import { ensureDeviceSchema } from "./DeviceRoutes";
import { ensureAppAccessSchema } from "./AppAccess";
import { ensureDocumentVaultSchema } from "./DocumentVaultRoutes";
import { ensureEmployeeTransferSchema } from "./EmployeeTransferRoutes";
import { ensureExitOffboardingSchema } from "./ExitOffboardingRoutes";
import { ensureGrievanceSchema } from "./GrievanceRoutes";
import { ensureHROperationsSchema } from "./HROperationsRoutes";
import { ensureEmployee360Schema } from "./HrOps360Routes";
import { ensureInfoRequestsSchema } from "./HrOpsInfoRequestsRoutes";
import { ensureHrReportsSchema } from "./HrOpsReportsRoutes";
import { ensureHrQuickReportsSchema } from "./HrQuickReports";
import { ensureLoanRequestSchema } from "./LoanRequestRoutes";
import { ensureLoanPlanSchema } from "./LoanPlan";
import { ensureProfilePhotoRequestSchema } from "./profileRoutes";
import { ensureEmployeePhotoSchema } from "./EmployeePhotos";
import { ensureMeetingCalendarSchema } from "./MeetingCalendar";
import { ensureSitePhotoSchema } from "./SitePhotoRoutes";
import { ensureAssetEmptiesSchema } from "./AssetEmpties";
import { ensureMobileBillSchema } from "./MobileBillRoutes";
import { ensureSimInventorySchema } from "./SimInventory";
import { ensureAttendanceAdminEditSchema } from "./AttendanceAdminEdit";
import { ensureDataImportLogSchema } from "./DataImportRoutes";
import { ensurePayrollApprovalSchema } from "./PayrollApprovalRoutes";
import { ensurePayrollItemsSchema } from "./PayrollItemsRoutes";
import { ensurePayrollSchema } from "./PayrollRoutes";
import { ensurePerformanceSchema } from "./PerformanceRoutes";
import { ensureRecruitmentSchema } from "./RecruitmentRoutes";
import { ensureSiteAttendanceSchema } from "./SiteAttendanceRoutes";
import { ensureTaskSchema } from "./TaskRoutes";
import { ensureTargetSchema } from "./TargetRoutes";
import { ensureVehicleManagementSchema } from "./VehicleManagementRoutes";
import { ensureWebPushSchema } from "./WebPushService";
import { ensureHolidayCalendarSchema } from "./holidayRoutes";
import mysql from "mysql2/promise";

// Self-healing migrations for tables added AFTER the original schema.sql was written.
// Anyone who imported schema.sql before this table existed (an already-running,
// pre-existing database) would otherwise hit "Table doesn't exist" the first time this
// feature is used — CREATE TABLE IF NOT EXISTS here means a normal server restart is
// enough to pick it up, no manual SQL required.
export async function ensureSchemaMigrations(dbPool: mysql.Pool | null, deps: { EMPLOYEE_EXT_FIELD_DDL: any; getApprovalChain: any; queryDB: any }) {
  const { EMPLOYEE_EXT_FIELD_DDL, getApprovalChain, queryDB } = deps;
  if (!dbPool) return;
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS budget_submissions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        budget_id INT NOT NULL,
        user_id INT NOT NULL,
        submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_budget_user (budget_id, user_id),
        FOREIGN KEY (budget_id) REFERENCES budgets(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure budget_submissions table exists: " + err.message);
  }
  // Final Submit of ONE Job (Jobs list -> Submit) — locks just that Job's
  // entries for that user; budget_submissions above still locks a whole Budget.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS job_submissions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        job_id INT NOT NULL,
        budget_id INT NULL,
        user_id INT NOT NULL,
        submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_job_user (job_id, user_id),
        KEY idx_job_submissions_budget (budget_id),
        FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure job_submissions table exists: " + err.message);
  }

  // Global Calendar (Weekend/Holiday) — table + schema owned by holidayRoutes.ts,
  // only the call site lives here, same as every other self-healing migration
  // in this function.
  await ensureHolidayCalendarSchema(dbPool);

  // Personal Alerts (bell icon, web + mobile) — table + schema owned by
  // Alerts.ts, only the call site lives here, same as every other
  // self-healing migration in this function.
  await ensureAlertsSchema(dbPool);

  // Payroll Module (salary_structures / employee_advances / payrolls) —
  // table + schema owned by PayrollRoutes.ts, only the call site lives here,
  // same as every other self-healing migration in this function.
  await ensurePayrollSchema(dbPool);
  await ensurePayrollApprovalSchema(dbPool);
  await ensureLoanRequestSchema(dbPool);
  // Paying loans out and their repayment plans (LoanPlan.ts).
  await ensureLoanPlanSchema(dbPool);
  // Profile photo approval (profileRoutes.ts) — after user_profile_details.
  await ensureProfilePhotoRequestSchema(dbPool);
  await ensureEmployeePhotoSchema(dbPool);
  // Payroll -> Allowance & Adjustment (PayrollItemsRoutes.ts) — after
  // ensurePayrollSchema, since its tables point at payrolls.
  await ensurePayrollItemsSchema(dbPool);

  // Asset Management (Employee Profile -> My Assets / New Requisition /
  // Requisition Status, plus Admin Panel -> Asset Management) — table +
  // schema owned by AssetManagementRoutes.ts, only the call site lives here,
  // same as every other self-healing migration in this function.
  await ensureAssetManagementSchema(dbPool);

  // Vehicle Requisition & Management (Self Service -> Book a Ride / Ride
  // Status, plus Admin Panel -> Vehicle Management) — table + schema owned
  // by VehicleManagementRoutes.ts, only the call site lives here.
  await ensureVehicleManagementSchema(dbPool);

  // Employee Transfer (Admin Panel -> Employees -> "Transfer / Change Role")
  // — table + schema owned by EmployeeTransferRoutes.ts, only the call site
  // lives here, same as every other self-healing migration in this function.
  await ensureEmployeeTransferSchema(dbPool);

  // World-class HRM extension modules — Exit/Offboarding, Performance
  // Management, Recruitment/ATS, Grievance & Disciplinary, Document Vault
  // (HR Analytics has no tables of its own, just aggregation queries over
  // these and existing tables) — each owns its schema in its own file, same
  // self-healing pattern as every migration above.
  await ensureExitOffboardingSchema(dbPool);
  await ensurePerformanceSchema(dbPool);
  await ensureRecruitmentSchema(dbPool);
  await ensureGrievanceSchema(dbPool);
  await ensureTaskSchema(dbPool);
  await ensureTargetSchema(dbPool);
  await ensureMobileBillSchema(dbPool);
  await ensureSimInventorySchema(dbPool);
  await ensureAttendanceAdminEditSchema(dbPool);
  await ensureDataImportLogSchema(dbPool);
  await ensureDocumentVaultSchema(dbPool);
  // HR Operations (personnel actions, letters, onboarding, service book) —
  // HROperationsRoutes.ts.
  await ensureHROperationsSchema(dbPool);
  await ensureEmployee360Schema(dbPool);
  await ensureHrReportsSchema(dbPool);
  await ensureHrQuickReportsSchema(dbPool);
  await ensureInfoRequestsSchema(dbPool);
  await ensureSiteAttendanceSchema(dbPool);
  // Chat (Direct/Group/Community messaging) — table + schema owned by
  // ChatRoutes.ts, only the call site lives here, same as every other
  // self-healing migration in this function.
  await ensureChatSchema(dbPool);

  // Multi-company (CompanyRoutes.ts) — existing data becomes company 1. Runs
  // after the module tables exist; again at the very end for the tables made
  // further down this function (departments, admin_module_permission_layers…),
  // which on a brand-new database don't exist yet at this point.
  await ensureCompanySchema(dbPool);

  // Mobile app device access (DeviceRoutes.ts).
  await ensureDeviceSchema(queryDB).catch((e: any) => console.warn("⚠️ Device access tables: " + e.message));
  // Mobile App access, separate from the website (AppAccess.ts).
  await ensureAppAccessSchema(queryDB).catch((e: any) => console.warn("⚠️ Mobile app access tables: " + e.message));
  await ensureActiveUsersSchema(queryDB).catch((e: any) => console.warn("⚠️ Active users table: " + e.message));
  await ensureSessionSecuritySchema(queryDB).catch((e: any) => console.warn("⚠️ Session security: " + e.message));

  // Desktop/browser notifications (WebPushService.ts).
  await ensureWebPushSchema(queryDB).catch((e: any) => console.warn("⚠️ Web push tables: " + e.message));

  // Bill Claim Policy: categories, rules and each claim's bill lines (BillClaimPolicy.ts).
  await ensureBillClaimPolicySchema(queryDB, (sql) => dbPool.query(sql)).catch((e: any) => console.warn("⚠️ Bill claim policy tables: " + e.message));

  // Personal Data (ProfilePage.tsx -> PersonalDataForm.tsx) — one row per user,
  // created on first save. Position/Department are deliberately NOT columns
  // here — they're read live from all_employees (via all_employees.user_id)
  // by profileRoutes.ts instead, so the Employees module stays the single
  // source of truth for both. Same self-healing pattern as the other tables
  // in this function.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS user_profile_details (
        user_id INT PRIMARY KEY,
        first_name VARCHAR(150) NULL,
        last_name VARCHAR(150) NULL,
        date_of_birth DATE NULL,
        country VARCHAR(100) NULL,
        state VARCHAR(100) NULL,
        city VARCHAR(100) NULL,
        full_address TEXT NULL,
        photo_mimetype VARCHAR(150) NULL,
        photo_data LONGBLOB NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure user_profile_details table exists: " + err.message);
  }

  // Entry edit history audit table — same self-healing pattern as budget_submissions
  // above, so an already-running database picks it up on next restart automatically.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS entry_edit_history (
        id INT AUTO_INCREMENT PRIMARY KEY,
        entry_id INT NOT NULL,
        edited_by INT,
        field_name VARCHAR(50) NOT NULL,
        old_value VARCHAR(255),
        new_value VARCHAR(255),
        edited_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE,
        FOREIGN KEY (edited_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure entry_edit_history table exists: " + err.message);
  }

  // Permanent Delete Log — Superadmin-only audit trail of every entry ever
  // erased from the Job Recycle bin (DELETE /api/entries/:id/permanent, which
  // hard-deletes the entries row). No FK to entries on purpose: the row this
  // refers to is already gone by the time the log is read, so every
  // identifying field here is a plain snapshot taken right before that
  // DELETE, not a live join — see schema.sql's comment on this table.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS entry_permanent_delete_log (
        id INT AUTO_INCREMENT PRIMARY KEY,
        entry_id INT NOT NULL,
        entry_date DATE,
        job_name VARCHAR(30),
        job_no VARCHAR(100),
        project_name VARCHAR(150),
        mpr_no VARCHAR(100),
        item_name VARCHAR(255),
        requisitioned_qty DECIMAL(14,2),
        entry_created_by_name VARCHAR(100),
        entry_deleted_by_name VARCHAR(100),
        entry_deleted_at TIMESTAMP NULL,
        permanently_deleted_by INT NULL,
        permanently_deleted_by_name VARCHAR(100) NOT NULL,
        permanently_deleted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (permanently_deleted_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure entry_permanent_delete_log table exists: " + err.message);
  }

  // Delivery Date "minimum lead time" conditions — Admin Panel -> PEPM Manage
  // -> Data Import -> Condition Set (see deliveryDateConditions.ts's resolver
  // and EntriesRoutes.ts's enforcement). Two independent condition_types
  // ("entry" — New Job Entry/Add MPR, "job_edit" — changing an existing
  // entry's Delivery Date), each with one Global row (scope='global',
  // scope_id=0) plus any number of Project/Budget override rows. scope_id
  // is 0 (not NULL) for the Global row specifically so the unique key below
  // can actually enforce "only one Global row per condition_type" — MySQL
  // treats every NULL in a unique index as distinct from every other NULL,
  // which would silently allow duplicate Global rows otherwise.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS delivery_date_conditions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        condition_type ENUM('entry','job_edit') NOT NULL,
        scope ENUM('global','project','budget') NOT NULL DEFAULT 'global',
        scope_id INT NOT NULL DEFAULT 0,
        min_lead_days INT NOT NULL DEFAULT 0,
        apply_to_admins TINYINT(1) NOT NULL DEFAULT 0,
        enabled TINYINT(1) NOT NULL DEFAULT 0,
        updated_by INT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uniq_delivery_condition (condition_type, scope, scope_id),
        FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
    // Seed the two Global rows (disabled by default) so the resolver and the
    // Condition Set UI always have a row to read/upsert against instead of
    // needing separate "does a Global row exist yet" branches everywhere.
    await dbPool.query(
      `INSERT IGNORE INTO delivery_date_conditions (condition_type, scope, scope_id, min_lead_days, apply_to_admins, enabled) VALUES
       ('entry', 'global', 0, 0, 0, 0),
       ('job_edit', 'global', 0, 0, 0, 0)`
    );
  } catch (err: any) {
    console.warn("⚠️ Could not ensure delivery_date_conditions table exists: " + err.message);
  }

  // Per-Leave-Category Policy (Self Service -> Leave Manage -> "Leave
  // Policies") — see schema.sql's leave_category_policies comment for the
  // full design. Seeded with today's actual behavior (Reliever always
  // required, no other restriction) so an existing install's behavior never
  // silently changes on upgrade — a Leave Manager has to explicitly turn a
  // restriction on.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS leave_category_policies (
        id INT AUTO_INCREMENT PRIMARY KEY,
        category_key VARCHAR(100) NOT NULL,
        min_advance_notice_days INT NOT NULL DEFAULT 0,
        reliever_required TINYINT(1) NOT NULL DEFAULT 1,
        max_consecutive_days INT NULL DEFAULT NULL,
        require_paid_leave_exhausted TINYINT(1) NOT NULL DEFAULT 0,
        updated_by INT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uniq_leave_category_policy (category_key),
        FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
    await dbPool.query(
      `INSERT IGNORE INTO leave_category_policies (category_key, min_advance_notice_days, reliever_required, max_consecutive_days, require_paid_leave_exhausted) VALUES
       ('casual', 0, 1, NULL, 0),
       ('sick', 0, 1, NULL, 0),
       ('without_pay', 0, 1, NULL, 0),
       ('custom_earn_leave', 0, 0, NULL, 0)`
    );
  } catch (err: any) {
    console.warn("⚠️ Could not ensure leave_category_policies table exists: " + err.message);
  }

  // Leave rules on top of the policy (LeaveRoutes.ts, Leave Manage layer
  // "leave_rules"): who may apply (gender, months of service), days earned
  // each month, a cap on the balance, and how much carries into the next
  // Leave Year. All OFF by default (0 / NULL / 'any'), so nothing changes
  // until a Leave Manager turns a rule on.
  for (const [col, def] of [
    ["min_service_months", "INT NOT NULL DEFAULT 0"],
    ["gender", "VARCHAR(10) NOT NULL DEFAULT 'any'"],
    ["accrual_per_month", "DECIMAL(4,1) NOT NULL DEFAULT 0"],
    ["balance_cap", "DECIMAL(5,1) NULL DEFAULT NULL"],
    ["carry_forward_max", "DECIMAL(5,1) NULL DEFAULT NULL"],
    ["accrual_from", "CHAR(7) NULL DEFAULT NULL"],
    // 1 = weekends/holidays inside a leave come off the balance too (the
    // old rule); 0 = only the applicant's working days do (leaveDayCount.ts).
    ["count_off_days", "TINYINT(1) NOT NULL DEFAULT 1"],
    // Joiner & Probation rules (LeaveJoiner.ts, Leave Manage layer "joiner_rules"): both off by default.
    ["probation_mode", "VARCHAR(10) NOT NULL DEFAULT 'full'"],
    ["joiner_prorata", "TINYINT(1) NOT NULL DEFAULT 0"],
    // Medical certificate / prescription (leaveFiles.ts): off | optional |
    // required (from medical_file_min_days days). Off until HR turns it on.
    ["medical_file_mode", "VARCHAR(10) NOT NULL DEFAULT 'off'"],
    ["medical_file_min_days", "INT NOT NULL DEFAULT 3"],
    ["medical_file_allow_later", "TINYINT(1) NOT NULL DEFAULT 1"]
  ] as [string, string][]) {
    try {
      await dbPool.query(`ALTER TABLE leave_category_policies ADD COLUMN ${col} ${def}`);
    } catch (err: any) {
      if (err.code !== "ER_DUP_FIELDNAME") console.warn(`⚠️ leave_category_policies.${col}: ` + err.message);
    }
  }
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS leave_accrual_log (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        category_key VARCHAR(100) NOT NULL,
        month_year CHAR(7) NOT NULL,
        days DECIMAL(5,1) NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_leave_accrual (user_id, category_key, month_year)
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure leave_accrual_log table exists: " + err.message);
  }

  // Job Edit Approval queue — same self-healing pattern as entry_edit_history above.
  // See schema.sql's job_edit_requests comment for the full explanation.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS job_edit_requests (
        id INT AUTO_INCREMENT PRIMARY KEY,
        -- NULL for a still-pending 'add_job' request — there's no real Job yet to
        -- point at, only what's proposed in payload; backfilled once approved.
        job_id INT NULL,
        entry_id INT NULL,
        action ENUM('add_item', 'delete_entry', 'add_job') NOT NULL,
        payload TEXT NULL,
        status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
        requested_by INT NOT NULL,
        reviewed_by INT NULL,
        reviewed_at TIMESTAMP NULL DEFAULT NULL,
        review_note VARCHAR(500) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE,
        FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE SET NULL,
        FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure job_edit_requests table exists: " + err.message);
  }

  // Job Edit's "Add New Job" — self-heal an existing job_edit_requests table (created
  // before 'add_job' existed) onto the new shape: job_id must become nullable (a
  // brand-new Job doesn't exist yet while its request is pending) and the action
  // ENUM needs the new 'add_job' member. Both MODIFY COLUMN calls are naturally
  // idempotent — safe to run on every startup, fresh installs included.
  try {
    await dbPool.query(`ALTER TABLE job_edit_requests MODIFY COLUMN job_id INT NULL`);
  } catch (err: any) {
    console.warn("⚠️ Could not make job_edit_requests.job_id nullable: " + err.message);
  }
  try {
    await dbPool.query(`ALTER TABLE job_edit_requests MODIFY COLUMN action ENUM('add_item', 'delete_entry', 'add_job') NOT NULL`);
  } catch (err: any) {
    console.warn("⚠️ Could not add 'add_job' to job_edit_requests.action: " + err.message);
  }

  // Self-healing column additions for the Admin-set Delivery Date window feature —
  // ignore the error if the column already exists (older MySQL doesn't support
  // "ADD COLUMN IF NOT EXISTS" reliably, so this is the portable approach).
  try {
    await dbPool.query(`ALTER TABLE budgets ADD COLUMN delivery_date_from DATE DEFAULT NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add budgets.delivery_date_from column: " + err.message);
    }
  }
  try {
    await dbPool.query(`ALTER TABLE budgets ADD COLUMN delivery_date_to DATE DEFAULT NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add budgets.delivery_date_to column: " + err.message);
    }
  }

  // Self-healing column additions for the "Job Recycle" soft-delete feature — Users
  // can delete their own (unlocked) entries, but a delete only sets deleted_at /
  // deleted_by instead of erasing the row, so the Admin can review + restore it from
  // the Recycle bin. Ignore the error if the column already exists.
  try {
    await dbPool.query(`ALTER TABLE entries ADD COLUMN deleted_at TIMESTAMP NULL DEFAULT NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add entries.deleted_at column: " + err.message);
    }
  }
  try {
    await dbPool.query(`ALTER TABLE entries ADD COLUMN deleted_by INT NULL DEFAULT NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add entries.deleted_by column: " + err.message);
    }
  }

  // GET /api/entries and /api/entries/mpr-usage both start with `WHERE
  // e.deleted_at IS NULL`, and a plain 'user' account (the majority of
  // accounts) additionally filters `AND e.created_by = ?` — created_by has
  // no FK (an entry's creator can be deleted without taking their entries
  // with them), so it was never indexed at all. Without this, every one of
  // those calls was a full table scan of `entries`, which only grows over
  // the life of the app and is hit on nearly every Dashboard open. Ignore
  // the error if it already exists (older MySQL has no
  // "CREATE INDEX IF NOT EXISTS").
  await dbPool
    .query(`CREATE INDEX idx_entries_deleted_created ON entries (deleted_at, created_by)`)
    .catch(() => {});

  // entries.item_name must be able to hold the full imported budget_items.description
  // (VARCHAR(255)) it's matched against in GET /api/entries — an older, shorter column
  // here silently truncates long item names on insert, which then never matches the
  // Description in budget_items, so Specification/Req. Qty/etc. show blank in Job
  // Entry Details for those rows. Widen it on every startup so this self-heals on an
  // existing database too, not just fresh installs from schema.sql.
  try {
    await dbPool.query(`ALTER TABLE entries MODIFY COLUMN item_name VARCHAR(255) NOT NULL`);
  } catch (err: any) {
    console.warn("⚠️ Could not widen entries.item_name column: " + err.message);
  }

  // Self-healing column addition: pins each entry to the EXACT imported Budget Excel
  // row (budget_items.id) its Item Name came from, instead of only being matched back
  // to it by description text. Multiple Excel rows under the same MRF No can share the
  // exact same "Description of Materials" text (different Qty/Specification/Sl.No.) —
  // without this column those were indistinguishable, so entry creation collapsed them
  // down to one entry per unique description instead of one entry per Excel row.
  try {
    await dbPool.query(`ALTER TABLE entries ADD COLUMN budget_item_id INT NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add entries.budget_item_id column: " + err.message);
    }
  }

  // Rate/Amount/Category columns — filled in by POST /api/budgets/:id/approve, which
  // matches each entry's Item Name (+ Specification) against the Rate File's "Rate" and
  // "Materials Category" sheets. NULL means "not yet approved" or "no match found"
  // (distinguished by rate_calculated_at: NULL there means never attempted, NOT NULL
  // with matched_rate still NULL means it WAS attempted but genuinely has no match —
  // i.e. belongs in the Admin's Missing Rate / Missing Category review list).
  const entryRateColumns: [string, string][] = [
    ["matched_rate", "DECIMAL(14,2) NULL"],
    ["computed_amount", "DECIMAL(16,2) NULL"],
    ["category_head", "VARCHAR(150) NULL"],
    ["category_sub1", "VARCHAR(150) NULL"],
    ["category_sub2", "VARCHAR(150) NULL"],
    ["category_sub3", "VARCHAR(150) NULL"],
    ["category_sector", "VARCHAR(100) NULL"],
    ["rate_calculated_at", "TIMESTAMP NULL DEFAULT NULL"]
  ];
  for (const [col, def] of entryRateColumns) {
    try {
      await dbPool.query(`ALTER TABLE entries ADD COLUMN ${col} ${def}`);
    } catch (err: any) {
      if (err.code !== "ER_DUP_FIELDNAME") {
        console.warn(`⚠️ Could not add entries.${col} column: ` + err.message);
      }
    }
  }

  // Tracks the Admin's "Approve & Calculate" action per Budget (who ran it, when) —
  // shown in the Budget list so the Admin can see which Budgets still need it / were
  // last recalculated when.
  try {
    await dbPool.query(`ALTER TABLE budgets ADD COLUMN rate_approved_at TIMESTAMP NULL DEFAULT NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add budgets.rate_approved_at column: " + err.message);
    }
  }
  try {
    await dbPool.query(`ALTER TABLE budgets ADD COLUMN rate_approved_by INT NULL DEFAULT NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add budgets.rate_approved_by column: " + err.message);
    }
  }

  // Self-healing column addition: per-entry editable Requisitioned Qty, so a User can
  // split one Item's total Qty across several entries (each with its own Delivery
  // Date) instead of always requisitioning the whole thing in one entry. Capped
  // server-side in POST/PUT /api/entries against budget_items.req_qty.
  try {
    await dbPool.query(`ALTER TABLE entries ADD COLUMN requisitioned_qty DECIMAL(14,2) NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add entries.requisitioned_qty column: " + err.message);
    }
  }

  // "Submit" (publish) gate for the Admin's Import Rate File / Import Budget from
  // Excel workflow — a freshly created/imported Budget starts hidden from Users
  // (is_published = FALSE) until the Admin reviews it and clicks "Submit" on the
  // System Management & Reports → Data Import page. GET /api/budgets filters
  // unpublished Budgets out for non-admin callers so Users simply never see a Budget
  // that hasn't been submitted yet.
  try {
    await dbPool.query(`ALTER TABLE budgets ADD COLUMN is_published TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add budgets.is_published column: " + err.message);
    }
  }
  try {
    await dbPool.query(`ALTER TABLE budgets ADD COLUMN published_at TIMESTAMP NULL DEFAULT NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add budgets.published_at column: " + err.message);
    }
  }

  // Bulk User Import (Admin Panel -> Users -> Bulk Add Users): these users log in
  // with a Project Name (no email) + Password, so users.username stores that login
  // ID (the Project Name with all spaces stripped + lowercased). email is relaxed to
  // nullable since bulk-created users never get one. See POST /api/users/bulk and the
  // updated POST /api/auth/login below.
  try {
    await dbPool.query(`ALTER TABLE users ADD COLUMN username VARCHAR(150) NULL UNIQUE AFTER email`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add users.username column: " + err.message);
    }
  }
  try {
    await dbPool.query(`ALTER TABLE users MODIFY COLUMN email VARCHAR(150) NULL`);
  } catch (err: any) {
    console.warn("⚠️ Could not relax users.email to nullable: " + err.message);
  }
  try {
    // Login-location capture: only the latest login's coordinates are kept
    // (overwritten each login), not a history table. See POST /api/auth/login.
    await dbPool.query(`ALTER TABLE users ADD COLUMN last_login_lat DECIMAL(10, 7) NULL`);
    await dbPool.query(`ALTER TABLE users ADD COLUMN last_login_lng DECIMAL(10, 7) NULL`);
    await dbPool.query(`ALTER TABLE users ADD COLUMN last_login_at TIMESTAMP NULL`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.last_login_lat/lng/at columns: " + err.message);
  }
  try {
    // Feature permissions (Admin Panel -> Users). Defaults match schema.sql: delivery
    // date edit ON for everyone, Job Edit OFF until an Admin turns it on per user.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_edit_delivery_date TINYINT(1) NOT NULL DEFAULT 1`);
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_job_edit TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    // Column already exists — safe to ignore on every server restart after the first.
  }
  try {
    // Gate for the Remote Attendance Check In/Out card on a plain User's own
    // Dashboard (User Panel) — OFF by default; an Admin/Superadmin must grant
    // it per account (Admin Panel -> Users -> Feature Permissions), same
    // pattern as can_job_edit above. This is separate from the "attendance"
    // Admin Panel module (admin_module_permissions), which is about an
    // Admin/User REVIEWING everyone else's attendance records, not their own
    // ability to check in/out.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_use_attendance TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    // Column already exists — safe to ignore on every server restart after the first.
  }
  // New accounts get this switched ON (17 Dec — HR asked that every new user
  // starts with it); existing accounts keep whatever they had.
  await dbPool.query(`ALTER TABLE users ALTER COLUMN can_use_attendance SET DEFAULT 1`).catch(() => {});
  try {
    // Superadmin-only grant: lets a plain Admin see the "Last Login Location" column
    // in Admin Panel -> Users. OFF by default; a Superadmin always sees it regardless.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_view_login_location TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_view_login_location column: " + err.message);
  }
  try {
    // Superadmin-only grant, ONLY ever meaningful for role='admin': lets that Admin
    // ALSO set OTHER accounts' "Module Access" (Admin Panel -> Users -> Modules —
    // the admin_module_permissions rows GET/PUT /api/users/:id/module-permissions
    // manages) themselves, instead of every such grant needing the Superadmin.
    // Same on/off switch pattern as can_view_login_location above. Deliberately
    // narrower than that switch's own power, though: a delegated Admin using this
    // can only set Module Access for role='user' targets, never for another 'admin'
    // — promoting what an ADMIN can reach stays exclusively the Superadmin's call
    // (enforced server-side in UserManagement.ts's module-permissions handler, not
    // just hidden in the UI). OFF by default; a Superadmin always has this
    // implicitly and is never itself a valid target.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_grant_module_access TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_grant_module_access column: " + err.message);
  }
  try {
    // Superadmin-only grant: lets a plain Admin ALSO use the User Panel (mark
    // Remote Attendance, submit Claims/Conveyance Bills, enter Job/MPR data) on top
    // of their normal Admin Panel — the same on/off switch pattern as
    // can_view_login_location above. OFF by default; only ever meaningful for
    // role='admin' (a plain 'user' already has this by definition, a Superadmin's
    // own account is never granted it — see PUT /api/users/:id/user-panel-access).
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_access_user_panel TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_access_user_panel column: " + err.message);
  }
  try {
    // Superadmin-only grant: lets an Admin or User account ALSO edit other
    // accounts' Leave balances on Self Service -> Leave Management (see the
    // leave_balances table below) — same on/off switch pattern as
    // can_access_user_panel above, but (unlike that one) applies to BOTH 'admin'
    // and 'user' roles. OFF by default; a Superadmin always has this implicitly.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_manage_leave TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_manage_leave column: " + err.message);
  }
  try {
    // Superadmin-only grants: whether this Admin or User account can see/use the
    // Check In/Out (GPS Check In/Out) and Bill Claim sections on their
    // own User Panel at all — same on/off pattern as can_manage_leave above, gated
    // for BOTH 'admin' and 'user' roles. OFF by default; a Superadmin always has
    // both implicitly.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_view_movement_claims TINYINT(1) NOT NULL DEFAULT 0`);
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_view_bill_claims TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_view_movement_claims/can_view_bill_claims columns: " + err.message);
  }
  try {
    // Gate for the mobile app's background Employee Tracking ping loop — OFF by
    // default; an Admin/Superadmin must grant it per account (Admin Panel -> Users
    // -> Feature Permissions), same pattern as can_use_attendance above. Separate
    // from the "tracking" Admin Panel module (admin_module_permissions), which is
    // about VIEWING everyone's live location, not this account's own device
    // reporting its location.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_use_tracking TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    // Column already exists — safe to ignore on every server restart after the first.
  }
  // New accounts get this switched ON (17 Dec — HR asked that every new user
  // starts with it); existing accounts keep whatever they had.
  await dbPool.query(`ALTER TABLE users ALTER COLUMN can_use_tracking SET DEFAULT 1`).catch(() => {});
  try {
    // Superadmin-only grant: whether this Admin or User account can see/use the
    // core MPR entry workflow on their own User Panel — "Select a Budget", "Jobs"
    // and "Job Entry Details" (the mobile tile menu's three main tiles, the
    // Navbar/GlobalSidebar "Jobs" menu's Entry/Jobs/Entry Details items, and the
    // BottomNav's Budget/Jobs/Entries tabs). One combined switch for all three,
    // same on/off pattern as can_view_movement_claims/can_view_bill_claims
    // above, applying to BOTH 'admin' and 'user' roles. ON by default (unlike
    // those two) so every existing account keeps today's behavior until a
    // Superadmin explicitly turns it off; a Superadmin always has it implicitly.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_view_budget_module TINYINT(1) NOT NULL DEFAULT 1`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_view_budget_module column: " + err.message);
  }
  try {
    // Admin/Superadmin-granted per account (Admin Panel -> Users -> Leave):
    // shows the Leave Summary card on THIS account's own Dashboard. Always
    // true for role === 'superadmin'. OFF by default for 'admin'/'user' —
    // same toggle pattern as can_use_attendance/can_use_tracking above.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_view_leave_summary TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_view_leave_summary column: " + err.message);
  }
  try {
    // Superadmin-only grants: whether this Admin or User account can see/use
    // the Self Service -> Timesheet / Leave Application / My Leave sections at
    // all — same on/off pattern as can_view_movement_claims/can_view_
    // bill_claims above, applying to BOTH 'admin' and 'user' roles. OFF
    // by default; a Superadmin always has all three implicitly. Employee
    // Directory deliberately keeps NO such gate — every account can browse it
    // regardless of role or module access (see GlobalSidebar.tsx).
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_view_timesheet TINYINT(1) NOT NULL DEFAULT 0`);
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_view_leave_application TINYINT(1) NOT NULL DEFAULT 0`);
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_view_my_leave TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_view_timesheet/can_view_leave_application/can_view_my_leave columns: " + err.message);
  }
  {
    // New accounts get this switched ON (17 Dec — HR asked that every new user
    // starts with it); existing accounts keep whatever they had.
    await dbPool.query(`ALTER TABLE users ALTER COLUMN can_view_timesheet SET DEFAULT 1`).catch(() => {});
  }
  // Admin Panel -> Users -> Block / Unblock (AccountBlock.ts).
  await ensureAccountBlockSchema(dbPool);
  // New Joiner Onboarding: temporary-login columns + its two tables.
  await ensureOnboardingSchema(dbPool);
  await ensureHrReminderSchema(dbPool);
  try {
    // Chat -> Disappearing messages (ChatRoutes.ts): turning them ON in a
    // chat needs this switch — OFF until given in Module Access, because the
    // messages and files are then deleted for good (no record is kept).
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_use_disappearing TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_use_disappearing column: " + err.message);
  }
  try {
    // Chat -> sending videos (ChatRoutes.ts): a video is big (up to 50 MB of
    // server disk each), so sending one needs this switch — OFF until given
    // in Module Access. Watching a video someone sent needs nothing.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_send_chat_video TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_send_chat_video column: " + err.message);
  }
  try {
    // Chat -> link previews (ChatRoutes.ts GET /api/chat/link-preview): the
    // server opens the pasted address to read its title and picture, so this is
    // OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_use_link_preview TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_use_link_preview column: " + err.message);
  }
  try {
    // Chat -> poll (ChatRoutes.ts POST /api/chat/rooms/:id/messages (messageType poll)): sending one needs this switch — OFF until
    // given in Module Access. Seeing / answering one needs nothing.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_send_chat_poll TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_send_chat_poll column: " + err.message);
  }
  try {
    // Chat -> location (ChatRoutes.ts POST /api/chat/rooms/:id/messages (messageType location)): sending one needs this switch — OFF until
    // given in Module Access. Seeing / answering one needs nothing.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_send_chat_location TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_send_chat_location column: " + err.message);
  }
  try {
    // Chat -> contact (ChatRoutes.ts POST /api/chat/rooms/:id/messages (messageType contact)): sending one needs this switch — OFF until
    // given in Module Access. Seeing / answering one needs nothing.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_send_chat_contact TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_send_chat_contact column: " + err.message);
  }
  try {
    // Chat -> approvals sheet (src/components/chat/ChatApprovals.tsx (uses the existing approval endpoints)): the button shows only with this
    // switch — OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_use_chat_approvals TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_use_chat_approvals column: " + err.message);
  }
  try {
    // Chat -> scheduled messages (ChatRoutes.ts /api/chat/rooms/:id/scheduled): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_schedule_chat_message TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_schedule_chat_message column: " + err.message);
  }
  try {
    // Chat -> last seen and privacy (ChatRoutes.ts /api/chat/me/privacy): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_use_chat_privacy TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_use_chat_privacy column: " + err.message);
  }
  try {
    // Chat -> auto reply (ChatAutoReply.ts): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_use_chat_auto_reply TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_use_chat_auto_reply column: " + err.message);
  }
  try {
    // Chat -> audio files played in the chat (ChatRoutes.ts, a file with an audio type): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_send_chat_audio TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_send_chat_audio column: " + err.message);
  }
  try {
    // Chat -> quick replies (ChatQuickReplies.ts): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_use_chat_quick_replies TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_use_chat_quick_replies column: " + err.message);
  }
  try {
    // Chat -> select several chats, mark all as read (ChatSelectChats.ts): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_select_chats TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_select_chats column: " + err.message);
  }
  try {
    // Chat -> export chat (ChatExport.ts): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_export_chat TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_export_chat column: " + err.message);
  }
  try {
    // Chat -> message info (ChatRoutes.ts): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_view_message_info TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_view_message_info column: " + err.message);
  }
  try {
    // Chat -> message yourself (ChatRoutes.ts /api/chat/self): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_use_chat_notes TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_use_chat_notes column: " + err.message);
  }
  try {
    // Chat -> edit photos before sending (chat/ChatAttachPreview.tsx): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_edit_chat_photos TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_edit_chat_photos column: " + err.message);
  }
  try {
    // Chat -> camera: photo ratio 4:3 / 16:9 / 1:1 (chat/ChatCamera.tsx): ON by default (chatDefaults below).
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_set_chat_camera_ratio TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_set_chat_camera_ratio column: " + err.message);
  }
  try {
    // Chat -> "Message <name>" on a group member's message (chat/ChatExtras.tsx MessageMenu): ON by default (chatDefaults below).
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_message_group_members TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_message_group_members column: " + err.message);
  }  // The small profile photo every avatar shows (profileRoutes.ts photoThumb):
  // made once from photo_data, cleared when the photo changes.
  try {
    await dbPool.query(`ALTER TABLE user_profile_details ADD COLUMN photo_thumb MEDIUMBLOB NULL`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add user_profile_details.photo_thumb column: " + err.message);
  }

  try {
    // Chat -> screen sharing (CallLayer.tsx / GroupCallLayer.tsx; the server drops the share signal of an account without it): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_share_screen TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_share_screen column: " + err.message);
  }
  try {
    // Calls -> reactions and in-call message (CallLayer.tsx): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_use_call_extras TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_use_call_extras column: " + err.message);
  }
  try {
    // Calls -> ring more people into a one-to-one call (CallRoutes.ts call:add): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_add_call_people TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_add_call_people column: " + err.message);
  }
  try {
    // Chat -> "Credence Chat" in the phone's Share list (ShareToChat.java, lib/shareIn.ts): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_share_to_chat TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_share_to_chat column: " + err.message);
  }
  try {
    // Chat -> notification options (a push when someone reacts to your message; "Mentions only" per group chat): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_use_chat_notify_options TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_use_chat_notify_options column: " + err.message);
  }
  try {
    // Employee Directory -> Extension numbers (the whole list by office, with PDF): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_view_extension_list TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_view_extension_list column: " + err.message);
  }
  try {
    // Chat -> photo albums (several photos sent together show as one grid bubble; display only): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_view_chat_albums TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_view_chat_albums column: " + err.message);
  }
  try {
    // Chat -> select several messages (forward them together: ChatRoutes.ts POST /api/chat/messages/forward-many): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_select_chat_messages TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_select_chat_messages column: " + err.message);
  }
  try {
    // Chat -> @all / @everyone in a group (ChatRoutes.ts notifyNewMessage; the message box suggests it only to these accounts): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_mention_all_chat TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_mention_all_chat column: " + err.message);
  }
  try {
    // Chat -> bubbles (Android 11+: a chat's notification can float over other apps, PushNotificationService.ts
    // bubble flag, ChatNotify.java): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_use_chat_bubbles TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_use_chat_bubbles column: " + err.message);
  }
  try {
    // Chat -> translate (ChatRoutes.ts POST /api/chat/messages/:id/translate): OFF until given in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_translate_chat TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_translate_chat column: " + err.message);
  }
  try {
    // Chat audio/video calls (CallRoutes.ts) — a Self Service switch, OFF
    // until a Superadmin turns it on per account in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_use_calls TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_use_calls column: " + err.message);
  }
  try {
    // Chat (ChatRoutes.ts) — ON for every account, as Chat was before it got
    // a switch; turned off per account in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_use_chat TINYINT(1) NOT NULL DEFAULT 1`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_use_chat column: " + err.message);
  }
  try {
    // AI Assistant (AiAssistantRoutes.ts) — ON for everyone; HR can switch it
    // off per account in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_use_ai_assistant TINYINT(1) NOT NULL DEFAULT 1`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_use_ai_assistant column: " + err.message);
  }
  try {
    // Assistant report download (AiAssistantRoutes.ts) — the PDF / Excel
    // buttons under a list answer. OFF until ticked in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_export_assistant_reports TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_export_assistant_reports column: " + err.message);
  }
  try {
    // Assistant live support (AssistantSupportRoutes.ts) — answers people who
    // ask the Assistant for a human, and can receive transferred chats. A
    // Superadmin always can; OFF for everyone else until turned on.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_handle_assistant_support TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_handle_assistant_support column: " + err.message);
  }
  try {
    // Self Service -> My Tasks (TaskRoutes.ts) — OFF until turned on per
    // account in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_view_tasks TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_view_tasks column: " + err.message);
  }
  try {
    // Self Service -> My Targets (TargetRoutes.ts) — OFF until turned on per
    // account in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_view_targets TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_view_targets column: " + err.message);
  }
  try {
    // Self Service -> My Loan / Advance (LoanRequestRoutes.ts) — OFF until
    // turned on per account in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_view_loan_request TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_view_loan_request column: " + err.message);
  }
  try {
    // Profile -> "My Service Book" (the
    // employee's own read-only Employee 360, HrOps360Routes.ts) — OFF until
    // turned on per account in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_view_service_book TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_view_service_book column: " + err.message);
  }
  try {
    // Self Service -> My Mobile SIM (MobileBillRoutes.ts) — OFF until turned
    // on per account in Module Access.
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_view_mobile_bill TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_view_mobile_bill column: " + err.message);
  }
  try {
    // Admin Dashboard "See all companies (group view)" — OFF until turned on
    // per account in Module Access (under Admin Dashboard).
    await dbPool.query(`ALTER TABLE users ADD COLUMN can_view_group_dashboard TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add users.can_view_group_dashboard column: " + err.message);
  }
  try {
    // Leave Application and "My Leave" became one page with one access
    // switch: an account that had either one has both (it could already open
    // the page, and now can also submit from it). Only touches rows where the
    // two differ, so it's a no-op on every restart after the first.
    await dbPool.query(
      `UPDATE users SET can_view_leave_application = 1, can_view_my_leave = 1
       WHERE can_view_leave_application <> can_view_my_leave`
    );
  } catch (err: any) {
    console.warn("⚠️ Could not merge Leave Application / My Leave access: " + err.message);
  }
  try {
    // Admin/Superadmin-granted per account (Admin Panel -> Users -> "Attend.
    // Project", right next to can_use_attendance): pins a 'user' OR 'admin'
    // account to exactly one Project for Remote Attendance. NULL by default
    // (unrestricted — same behavior as before this column existed). When set,
    // the account's own Attendance card only offers this one Project and the
    // server rejects check-in/check-out against any other one, even for
    // role='admin' (who is otherwise unrestricted on Projects). Never applies
    // to 'superadmin'. Nullable FK so a deleted Project just clears the pin
    // instead of blocking the delete or leaving a dangling id.
    await dbPool.query(`ALTER TABLE users ADD COLUMN attendance_project_id INT NULL`);
    await dbPool.query(
      `ALTER TABLE users ADD CONSTRAINT fk_users_attendance_project FOREIGN KEY (attendance_project_id) REFERENCES projects(id) ON DELETE SET NULL`
    );
  } catch (err: any) {
    // Column/constraint already exists — safe to ignore on every server restart after the first.
  }
  try {
    // Project location pin (Admin Panel -> Projects -> "Set Location on Map"), a
    // free OpenStreetMap/Leaflet picker — no paid maps API key required.
    await dbPool.query(`ALTER TABLE projects ADD COLUMN location_lat DECIMAL(10, 7) NULL`);
    await dbPool.query(`ALTER TABLE projects ADD COLUMN location_lng DECIMAL(10, 7) NULL`);
    await dbPool.query(`ALTER TABLE projects ADD COLUMN location_label VARCHAR(255) NULL`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add projects.location_lat/lng/label columns: " + err.message);
  }
  try {
    // Optional site-radius circle (meters) drawn around the project's pin in the
    // map picker — e.g. to mark the approximate boundary of a site.
    await dbPool.query(`ALTER TABLE projects ADD COLUMN location_radius INT NULL`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add projects.location_radius column: " + err.message);
  }
  try {
    // Postal address of the project (Admin Panel -> Projects -> Address). Filled
    // from the map pin when left empty; editing it never moves the pin.
    await dbPool.query(`ALTER TABLE projects ADD COLUMN address VARCHAR(500) NULL`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add projects.address column: " + err.message);
  }

  // Job No is scoped PER USER PER BUDGET instead of system-wide (each user's own
  // submissions start again from JOB-0001 independently of everyone else's, AND start
  // again from JOB-0001 whenever they switch to a different Budget) — self-heal an
  // existing database onto the new (created_by, budget_id, job_no) shape:
  // 1. Add the created_by column if it isn't there yet.
  try {
    await dbPool.query(`ALTER TABLE jobs ADD COLUMN created_by INT NULL DEFAULT NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add jobs.created_by column: " + err.message);
    }
  }
  // 1b. Add the budget_id column if it isn't there yet.
  try {
    await dbPool.query(`ALTER TABLE jobs ADD COLUMN budget_id INT NULL DEFAULT NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add jobs.budget_id column: " + err.message);
    }
  }
  // 2. Drop the old global UNIQUE on job_no alone (it blocks two different users from
  // ever both having a "JOB-0001") — the index is named "job_no" by default when
  // declared inline as `job_no VARCHAR(100) UNIQUE NOT NULL` in the original schema.
  try {
    await dbPool.query(`ALTER TABLE jobs DROP INDEX job_no`);
  } catch (err: any) {
    if (err.code !== "ER_CANT_DROP_FIELD_OR_KEY") {
      console.warn("⚠️ Could not drop old jobs.job_no unique index: " + err.message);
    }
  }
  // 2b. Drop the previous (created_by, job_no) composite unique key too — it's being
  // replaced by (created_by, budget_id, job_no) below.
  try {
    await dbPool.query(`ALTER TABLE jobs DROP INDEX unique_user_job_no`);
  } catch (err: any) {
    if (err.code !== "ER_CANT_DROP_FIELD_OR_KEY") {
      console.warn("⚠️ Could not drop old jobs.unique_user_job_no key: " + err.message);
    }
  }
  // 3. Add the new composite UNIQUE (created_by, budget_id, job_no) so uniqueness is
  // enforced per user PER BUDGET instead of per user system-wide.
  try {
    await dbPool.query(`ALTER TABLE jobs ADD UNIQUE KEY unique_user_budget_job_no (created_by, budget_id, job_no)`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_KEYNAME") {
      console.warn("⚠️ Could not add jobs.unique_user_budget_job_no key: " + err.message);
    }
  }
  // 3b. Add a FOREIGN KEY on jobs.budget_id (older DBs upgraded via ALTER above won't
  // have it from the CREATE TABLE definition).
  try {
    await dbPool.query(`ALTER TABLE jobs ADD FOREIGN KEY (budget_id) REFERENCES budgets(id) ON DELETE SET NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_KEYNAME" && err.code !== "ER_FK_DUP_NAME") {
      console.warn("⚠️ Could not add jobs.budget_id foreign key: " + err.message);
    }
  }

  // Rate File reference data (imported wholesale from an Admin-uploaded Excel with two
  // sheets: "Rate" — a materials price list — and "Materials Category" — a Head /
  // Sub-1 / Sub-2 / Sub-3 classification tree. Both are plain reference/lookup tables,
  // fully replaced on every re-import rather than merged, since they're always
  // re-uploaded as a complete sheet from a source-of-truth Excel file, not edited
  // row-by-row in the app.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS rate_list (
        id INT AUTO_INCREMENT PRIMARY KEY,
        materials_name VARCHAR(255) NOT NULL,
        unit VARCHAR(50) NULL,
        rate DECIMAL(14,2) NULL,
        specification VARCHAR(255) NULL,
        assigned_person VARCHAR(150) NULL,
        remarks VARCHAR(255) NULL,
        -- TRUE for a rate the Admin typed in directly (Approve & Calculate -> "No rate
        -- match" -> manual entry) instead of one that came from the imported Excel.
        -- Re-importing the Rate File only replaces is_manual = FALSE rows (see
        -- POST /api/rate-file/import), so a manually-entered rate survives future
        -- re-imports instead of silently disappearing until the Admin remembers to
        -- also add it to the Excel.
        is_manual TINYINT(1) NOT NULL DEFAULT 0,
        added_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure rate_list table exists: " + err.message);
  }
  try {
    await dbPool.query(`ALTER TABLE rate_list ADD COLUMN is_manual TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add rate_list.is_manual column: " + err.message);
    }
  }
  try {
    await dbPool.query(`ALTER TABLE rate_list ADD COLUMN added_by INT NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add rate_list.added_by column: " + err.message);
    }
  }
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS material_categories (
        id INT AUTO_INCREMENT PRIMARY KEY,
        sl_no INT NULL,
        head VARCHAR(150) NULL,
        sub1 VARCHAR(150) NULL,
        sub2 VARCHAR(150) NULL,
        sub3 VARCHAR(150) NULL,
        details VARCHAR(255) NULL,
        sector VARCHAR(100) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure material_categories table exists: " + err.message);
  }
  // Single-row table (id is always 1) holding the original uploaded Rate File itself,
  // same "keep the source file, not just the parsed rows" approach as budgets.file_data.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS rate_file_meta (
        id INT PRIMARY KEY,
        original_filename VARCHAR(255) NULL,
        file_mimetype VARCHAR(150) NULL,
        file_data LONGBLOB NULL,
        imported_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure rate_file_meta table exists: " + err.message);
  }
  // Superadmin role: widen the users.role ENUM so a 'superadmin' account can be
  // seeded (see seedAdminFromEnv). Safe to re-run — MySQL just re-declares the
  // same ENUM if it's already there.
  try {
    await dbPool.query(`ALTER TABLE users MODIFY COLUMN role ENUM('superadmin','admin','user') DEFAULT 'user'`);
  } catch (err: any) {
    console.warn("⚠️ Could not widen users.role ENUM to include superadmin: " + err.message);
  }
  // Per-Admin module access, set by the Superadmin (Admin Panel -> Users -> Module
  // Access). Which Admin Panel tabs ('projects','mprs','imports','reports','users',
  // 'recycle','editlog') an Admin account may open.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS admin_module_permissions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        module_key VARCHAR(50) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_user_module (user_id, module_key),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure admin_module_permissions table exists: " + err.message);
  }
  // Granular per-module action layers (Read Only/Edit-Add/Entry-Upload/
  // Delete-Trash/Permanent Delete — see PERMISSION_LAYERS in src/types.ts),
  // layered ON TOP of admin_module_permissions above: a row here is only
  // meaningful for an account that already has module_key granted there. Set
  // by the Superadmin (Admin Panel -> Users -> Module Access, shown once a
  // module listed in PERMISSION_LAYER_MODULES is checked). One row per
  // (user, module, layer) — a module with NO rows here for a given user
  // falls back to "every layer except permanent_delete" (see
  // requireModuleLayer() below), so granting the module alone keeps today's
  // full-access behavior, exactly like every other module not yet on this
  // system at all. Rolled out module by module, starting with 'departments'.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS admin_module_permission_layers (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        module_key VARCHAR(50) NOT NULL,
        layer_key VARCHAR(30) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_user_module_layer (user_id, module_key, layer_key),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure admin_module_permission_layers table exists: " + err.message);
  }
  // Department-wise scoping for the 'attendance_reports' module only — set by
  // the Superadmin on top of admin_module_permissions (Admin Panel -> Users ->
  // Module Access -> "Attendance Report Departments", shown once
  // 'attendance_reports' itself is checked). A row here means the account may
  // ONLY see that one Department's rows on the Monthly Attendance Report /
  // Department filter / Date Wise report — GET /api/attendance/report/* in
  // AttendanceRoutes.ts filters on it via getAttendanceReportDeptScope()
  // below. No rows at all for a user (the common case — every existing grant
  // before this feature) means unrestricted, exactly like today: every
  // Department is visible. This is deliberately independent of whether the
  // account is a Department Supervisor (departments.supervisor_user_id) —
  // that's only used client-side to pre-tick a sensible default the first
  // time the modal opens; a non-Supervisor account can be scoped here too,
  // and a Supervisor can be left unscoped (full access) if the tick is
  // removed. Stores the plain-text Department name (not department_id) so it
  // reads the same way GET /api/attendance/report/departments and the
  // department query param on the report routes already do — see the mirror-
  // column comment there. PUT /api/departments/:id already re-writes
  // all_employees.department on a rename; the same rename also re-writes this
  // table's rows so a scoped grant doesn't silently go stale (see that route).
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS attendance_report_department_access (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        department VARCHAR(150) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_user_department (user_id, department),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure attendance_report_department_access table exists: " + err.message);
  }
  // Department-wise scoping for the 'leave_applications' module only —
  // identical design to attendance_report_department_access above, just for
  // the "Monthly Leave Application" report (Admin Panel -> Users -> Module
  // Access -> "Leave Application Departments", shown once 'leave_applications'
  // itself is checked) instead of the Attendance Report. A row here means the
  // account may ONLY see Leave Applications from that one Department —
  // GET /api/leave-applications/report* in LeaveRoutes.ts filters on it via
  // getLeaveApplicationDeptScope() below. No rows at all for a user means
  // unrestricted (every Department visible). Independent of whether the
  // account is a Department Supervisor (departments.supervisor_user_id) —
  // that's only used client-side to pre-tick a sensible default the first
  // time the modal opens; a non-Supervisor account can be scoped here too,
  // and a Supervisor can be left unscoped (full access) if the tick is
  // removed. Stores the plain-text Department name (not department_id), same
  // as attendance_report_department_access, so a rename (PUT
  // /api/departments/:id) can re-write this table's rows too and keep a
  // scoped grant from silently going stale.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS leave_application_department_access (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        department VARCHAR(150) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_user_department (user_id, department),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure leave_application_department_access table exists: " + err.message);
  }
  // Department-wise scoping for the 'bill_claim' module only — identical
  // design to attendance_report_department_access/leave_application_
  // department_access above, just for the Admin Panel's "Conveyance Bill
  // Claim" tab (Admin Panel -> Users -> Module Access -> "Bill Claim
  // Departments", shown once 'bill_claim' itself is checked). A row here
  // means the account may ONLY see Bill Claims submitted by users
  // whose linked Employee Directory row has that one Department —
  // GET /api/bill-claims in BillClaimRoutes.ts filters on it via
  // getBillClaimDeptScope() below. No rows at all for a user means
  // unrestricted (every Department's claims visible), exactly like granting
  // the module alone. Same rename-sync convention as the other two tables —
  // see PUT /api/departments/:id in DepartmentsAndBranches.ts.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS bill_claim_department_access (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        department VARCHAR(150) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_user_department (user_id, department),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure bill_claim_department_access table exists: " + err.message);
  }
  // "Remote Attendance" — one row per (user, project, calendar day). check_in_* is
  // filled when the User taps Check In (server-validated to be inside the Project's
  // location_radius circle around location_lat/location_lng); check_out_* likewise
  // when they later tap Check Out the same day. Distances are stored so the
  // Superadmin's Remote Attendance report can show exactly how far the check-in/out
  // was from the site, not just pass/fail.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS attendance (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        project_id INT NOT NULL,
        attendance_date DATE NOT NULL,
        check_in_at TIMESTAMP NULL DEFAULT NULL,
        check_in_lat DECIMAL(10, 7) NULL,
        check_in_lng DECIMAL(10, 7) NULL,
        check_in_distance_m INT NULL,
        check_out_at TIMESTAMP NULL DEFAULT NULL,
        check_out_lat DECIMAL(10, 7) NULL,
        check_out_lng DECIMAL(10, 7) NULL,
        check_out_distance_m INT NULL,
        check_in_remarks TEXT NULL,
        check_out_remarks TEXT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_user_project_date (user_id, project_id, attendance_date),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure attendance table exists: " + err.message);
  }
  try {
    // Optional free-text note a User can attach to their own Check In / Check
    // Out (e.g. "Site visit delayed — traffic", "Left early, cleared with PM").
    // Nullable/empty on both — remarks are never required.
    await dbPool.query(`ALTER TABLE attendance ADD COLUMN check_in_remarks TEXT NULL`);
    await dbPool.query(`ALTER TABLE attendance ADD COLUMN check_out_remarks TEXT NULL`);
  } catch (err: any) {
    if (err.code !== 'ER_DUP_FIELDNAME') console.warn("⚠️ Could not add attendance.check_in_remarks/check_out_remarks columns: " + err.message);
  }
  await addAccuracyColumns(dbPool, 'attendance', ['check_in_accuracy_m', 'check_out_accuracy_m']);
  // Employee Tracking (Admin Panel -> Employee Tracking, ADMIN_MODULE_KEYS
  // "tracking") — every location ping the APK's background service sends while
  // it's running (see POST /api/tracking/ping), roughly every 5-10 minutes,
  // whether the app is in the foreground, minimized, or fully backgrounded. We
  // keep a full history (not just the latest point), so an Admin/Superadmin can
  // both see everyone's CURRENT position (latest row per user) and play back
  // WHERE a given user has been on a given day. Rows aren't pruned automatically
  // — see the recycle-bin-style cleanup pattern elsewhere if this needs capping.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS location_pings (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        lat DECIMAL(10, 7) NOT NULL,
        lng DECIMAL(10, 7) NOT NULL,
        accuracy_m INT NULL,
        battery_pct INT NULL,
        recorded_at TIMESTAMP NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        INDEX idx_location_pings_user_time (user_id, recorded_at),
        INDEX idx_location_pings_time (recorded_at)
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure location_pings table exists: " + err.message);
  }
  // 1 = the phone said this fix came from a mock-location ("fake GPS") app
  // (Android Location.isMock(); APK DutyTrackingService / LiveTrackingService).
  try {
    await dbPool.query("ALTER TABLE location_pings ADD COLUMN is_mock TINYINT(1) NOT NULL DEFAULT 0");
  } catch (err: any) {
    if (err?.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Could not add location_pings.is_mock: " + err.message);
  }
  // "The last 30 minutes, everyone" (updates per minute on the Tracking page) without reading the whole table.
  try {
    await dbPool.query("ALTER TABLE location_pings ADD INDEX idx_location_pings_time (recorded_at)");
  } catch (err: any) {
    if (err?.code !== "ER_DUP_KEYNAME") console.warn("⚠️ Could not add idx_location_pings_time: " + err.message);
  }
  // Remote Attendance Check In / Out refused because the phone said the
  // position came from a mock-location ("fake GPS") app (AttendanceRoutes.ts
  // refuseMockFix). Nothing is recorded as attendance; this keeps who tried.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS attendance_mock_attempts (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        kind ENUM('in','out') NOT NULL,
        lat DECIMAL(10, 7) NULL,
        lng DECIMAL(10, 7) NULL,
        accuracy_m INT NULL,
        project_id INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        INDEX idx_attendance_mock_user_time (user_id, created_at)
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure attendance_mock_attempts table exists: " + err.message);
  }
  // What the phone itself says about location, sent with every heartbeat of the
  // APK's tracking (POST /api/tracking/state) — one row per user. Lets Employee
  // Tracking tell "Phone Location is OFF" / "permission removed" / "app closed"
  // / "standing still" apart, instead of only "no ping lately".
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS tracking_device_state (
        user_id INT PRIMARY KEY,
        location_on TINYINT(1) NULL,
        foreground_granted TINYINT(1) NULL,
        background_granted TINYINT(1) NULL,
        precise_granted TINYINT(1) NULL,
        mode VARCHAR(10) NULL,
        battery_pct INT NULL,
        reported_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure tracking_device_state table exists: " + err.message);
  }
  try {
    // The day (Dhaka) this account was last asked to update the app (AppUpdates.ts).
    await dbPool.query("ALTER TABLE users ADD COLUMN app_update_reminded_on DATE NULL");
  } catch {
    // already there
  }
  // Which Android app the phone has (its versionCode / name), reported when
  // the app opens — Employee Tracking shows who still has an app too old to
  // stop at the end of their Tracking Schedule.
  for (const [col, def] of [["app_build", "INT NULL"], ["app_version", "VARCHAR(40) NULL"], ["app_reported_at", "DATETIME NULL"]] as const) {
    try {
      await dbPool.query(`ALTER TABLE tracking_device_state ADD COLUMN ${col} ${def}`);
    } catch {
      // already there
    }
  }
  // Notices — Superadmin/Admin -> User popup shown right after the User logs in,
  // with optional custom Lottie animation (pasted JSON or a hosted URL) + free-form
  // text/HTML. See ADMIN_MODULE_KEYS ("notices") and the /api/notices* routes below.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS notices (
        id INT AUTO_INCREMENT PRIMARY KEY,
        title VARCHAR(200) NOT NULL,
        content_html MEDIUMTEXT NOT NULL,
        lottie_json MEDIUMTEXT NULL,
        lottie_url VARCHAR(500) NULL,
        target_type ENUM('all','specific') NOT NULL DEFAULT 'all',
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS notice_targets (
        id INT AUTO_INCREMENT PRIMARY KEY,
        notice_id INT NOT NULL,
        user_id INT NOT NULL,
        UNIQUE KEY unique_notice_user (notice_id, user_id),
        FOREIGN KEY (notice_id) REFERENCES notices(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS notice_dismissals (
        id INT AUTO_INCREMENT PRIMARY KEY,
        notice_id INT NOT NULL,
        user_id INT NOT NULL,
        dismissed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_notice_user_dismiss (notice_id, user_id),
        FOREIGN KEY (notice_id) REFERENCES notices(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    // Notices sent from Employee Tracking -> "Currently Not Tracked": one row
    // per recipient, with why they weren't tracked at that moment — the
    // month-end Tracking Notice Report reads these.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS tracking_notice_recipients (
        id INT AUTO_INCREMENT PRIMARY KEY,
        notice_id INT NOT NULL,
        user_id INT NOT NULL,
        employee_pk INT NULL,
        reason VARCHAR(80) NULL,
        last_ping DATETIME NULL,
        sent_by INT NULL,
        sent_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_tnr_sent (sent_at),
        INDEX idx_tnr_user (user_id),
        FOREIGN KEY (notice_id) REFERENCES notices(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `).catch((e: any) => console.warn("⚠️ Could not ensure tracking_notice_recipients table exists: " + e.message));
    await dbPool.query(`ALTER TABLE notices ADD COLUMN source VARCHAR(30) NULL`).catch((e: any) => {
      if (e.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Could not add notices.source: " + e.message);
    });
  } catch (err: any) {
    console.warn("⚠️ Could not ensure notices/notice_targets/notice_dismissals tables exist: " + err.message);
  }
  // Employee Directory (Admin Panel -> Employees, ADMIN_MODULE_KEYS "employees").
  // Plain hand-entered reference data — employee_id/designation/department/
  // email/phone, none of it required except name — not linked to a login
  // account. Table name/columns mirror an existing `all_employees` export 1:1
  // so that data can be imported straight into this table if needed.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS all_employees (
        id INT AUTO_INCREMENT PRIMARY KEY,
        employee_id VARCHAR(50) NULL,
        name VARCHAR(255) NOT NULL,
        designation VARCHAR(255) NULL,
        department VARCHAR(255) NULL,
        email VARCHAR(255) NULL,
        phone VARCHAR(50) NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        middle_name VARCHAR(255) NULL,
        gender VARCHAR(20) NULL,
        date_of_birth DATE NULL,
        nid_ssn VARCHAR(50) NULL,
        nationality VARCHAR(100) NULL,
        marital_status VARCHAR(30) NULL,
        blood_group VARCHAR(10) NULL,
        religion VARCHAR(50) NULL,
        is_foreigner TINYINT(1) NOT NULL DEFAULT 0,
        division VARCHAR(255) NULL,
        branch VARCHAR(255) NULL,
        unit VARCHAR(255) NULL,
        status_effective_date DATE NULL,
        job_status VARCHAR(50) NULL,
        job_status_effective_date DATE NULL,
        job_base VARCHAR(50) NULL,
        job_base_effective_date DATE NULL,
        review_month VARCHAR(20) NULL,
        employment_category VARCHAR(50) NULL,
        employment_category_effective_date DATE NULL,
        designation_effective_date DATE NULL,
        mobile VARCHAR(50) NULL,
        telephone VARCHAR(50) NULL,
        personal_email VARCHAR(255) NULL,
        present_address TEXT NULL,
        present_country VARCHAR(100) NULL,
        present_state VARCHAR(100) NULL,
        present_city VARCHAR(100) NULL,
        present_zip VARCHAR(20) NULL,
        permanent_address TEXT NULL,
        permanent_country VARCHAR(100) NULL,
        permanent_state VARCHAR(100) NULL,
        permanent_city VARCHAR(100) NULL,
        permanent_zip VARCHAR(20) NULL
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure all_employees table exists: " + err.message);
  }
  // Supervisor assignments for an Employee Directory row (Admin Panel ->
  // Employees -> Edit -> Supervisor tab). The Supervisor is always another
  // row from the same all_employees list, picked from a dropdown — never
  // typed free-hand. See EMPLOYEE_EXT_FIELDS / /api/employees/:id/supervisors.
  // The row marked is_direct = 1 (an Employee may have several Supervisor
  // rows, but only ONE "Direct Supervisor") is what resolveSupervisorApprover
  // uses for the Approval Workflow auto-layer below — PROVIDED that Direct
  // Supervisor's own Employee Directory row is linked to a login account
  // (all_employees.user_id); a Supervisor with no login can't act on
  // approvals, so that case falls through to the Department Supervisor.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS employee_supervisors (
        id INT AUTO_INCREMENT PRIMARY KEY,
        employee_id INT NOT NULL,
        supervisor_id INT NOT NULL,
        effective_date DATE NULL,
        is_direct TINYINT(1) NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (employee_id) REFERENCES all_employees(id) ON DELETE CASCADE,
        FOREIGN KEY (supervisor_id) REFERENCES all_employees(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure employee_supervisors table exists: " + err.message);
  }
  // Multi-account Payroll disbursement split (Admin Panel -> Employees ->
  // Edit -> Payment tab) — an Employee's Net Salary can be paid out split
  // across any number of Bank accounts and/or MFS (bKash/Nagad/Rocket)
  // accounts, each carrying a percentage of Net Salary rather than a single
  // account. No row here at all (the common case) means unchanged legacy
  // behavior — Run Payroll's single global Payment Method dropdown decides
  // how that employee gets paid, exactly as before this feature existed.
  // percentage is validated at the API layer to sum to at most 100 across an
  // employee's active rows, not enforced by the DB — same reasoning as
  // approval_templates.is_default's "at most one default" comment above.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS employee_payment_accounts (
        id INT AUTO_INCREMENT PRIMARY KEY,
        employee_id INT NOT NULL,
        account_type ENUM('bank', 'mfs', 'cash') NOT NULL DEFAULT 'bank',
        account_label VARCHAR(100) NOT NULL,
        bank_name VARCHAR(150) NULL,
        branch_name VARCHAR(150) NULL,
        provider VARCHAR(50) NULL,
        account_number VARCHAR(100) NOT NULL,
        percentage DECIMAL(5, 2) NOT NULL DEFAULT 0.00,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        sort_order INT NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (employee_id) REFERENCES all_employees(id) ON DELETE CASCADE
      )
    `);
    // Cash as a third kind next to Bank / MFS (tables made before it existed).
    await dbPool.query(`ALTER TABLE employee_payment_accounts MODIFY COLUMN account_type ENUM('bank', 'mfs', 'cash') NOT NULL DEFAULT 'bank'`);
    // Bank routing number and the name the account is held in (Payment tab,
    // Data Import -> Payment Accounts). Added one at a time: an existing
    // column just fails with "Duplicate column" and is left as it is.
    for (const [col, def] of [
      ["routing_number", "VARCHAR(20) NULL"],
      ["account_name", "VARCHAR(150) NULL"]
    ]) {
      try {
        await dbPool.query(`ALTER TABLE employee_payment_accounts ADD COLUMN ${col} ${def}`);
      } catch {
        /* already there */
      }
    }
  } catch (err: any) {
    console.warn("⚠️ Could not ensure employee_payment_accounts table exists: " + err.message);
  }
  // Departments (Admin Panel -> Departments, its own AdminModuleKey/module
  // permission) — real org-structure master data: every Employee Directory
  // row optionally belongs to exactly one Department (all_employees.
  // department_id below), and a Department optionally has a Supervisor — a
  // login account (users.id), NOT an all_employees.id like
  // employee_supervisors above, since the Supervisor needs to actually act
  // on Approval Workflow requests in the app. Unless
  // include_supervisor_approval is turned off, that Supervisor is
  // automatically inserted as this Department's first Approval Workflow
  // layer, ahead of whatever Approval Template applies (see
  // resolveDepartmentSupervisor / createTemplateApprovalRequest below) —
  // defaults ON, so simply setting a Supervisor is enough; no separate
  // Template step needs to be built for "my manager approves first".
  // Deliberately a SEPARATE concept from employee_supervisors (Admin Panel ->
  // Employees -> Edit -> Supervisor tab). Both now feed the same Approval
  // Workflow auto-layer (see resolveSupervisorApprover below): the Employee's
  // own "Direct Supervisor" (employee_supervisors) is tried FIRST, and only
  // when that Employee has none (or that Supervisor has no login account to
  // act with) does the Department Supervisor apply as the fallback.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS departments (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(150) NOT NULL UNIQUE,
        supervisor_user_id INT NULL,
        include_supervisor_approval TINYINT(1) NOT NULL DEFAULT 1,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (supervisor_user_id) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure departments table exists: " + err.message);
  }
  // Chat -> Calendar (MeetingCalendar.ts): its two switches and tables, which point at departments.
  await ensureMeetingCalendarSchema(dbPool);
  await ensureSitePhotoSchema(dbPool);
  // My Asset -> Empties due (AssetEmpties.ts): its two switches and tables, which point at requisitions.
  await ensureAssetEmptiesSchema(dbPool);
  // Branches (Admin Panel -> Branches, its own AdminModuleKey/module
  // permission — see DepartmentsAndBranches.ts) — a GPS-pinned site, kept
  // separate from Projects since Projects also back MPR Entries, Bulk Add
  // Users logins and Budget/Job reports. This table's own CREATE TABLE lived
  // only in schema.sql (a static reference file, not auto-run) until now —
  // no self-healing migration ever created it for a database that was
  // bootstrapped purely from this file's own migrations, which would leave
  // DepartmentsAndBranches.ts's /api/branches routes erroring against a
  // table that never existed. Matches schema.sql's definition, plus
  // branch_type below (new).
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS branches (
        id INT AUTO_INCREMENT PRIMARY KEY,
        branch_name VARCHAR(150) UNIQUE NOT NULL,
        created_by INT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        location_lat DECIMAL(10, 7) NULL,
        location_lng DECIMAL(10, 7) NULL,
        location_label VARCHAR(255) NULL,
        location_radius INT NULL,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure branches table exists: " + err.message);
  }
  // branch_type — which Holiday Calendar (Admin Panel -> Holidays) applies to
  // every Employee at this Branch: 'head_office' or 'project_site'. Added
  // after the table itself so ER_DUP_FIELDNAME below just means "already
  // has it" on a database that already had `branches` (from schema.sql)
  // before this column existed. Defaults to 'project_site' — the old,
  // single, undifferentiated calendar's dates get copied into BOTH groups
  // (see the holiday_calendar migration further down), so which default a
  // not-yet-classified Branch gets doesn't silently lose anyone's holidays;
  // an Admin can reclassify any Branch afterwards.
  try {
    await dbPool.query(`ALTER TABLE branches ADD COLUMN branch_type ENUM('head_office', 'project_site') NOT NULL DEFAULT 'project_site'`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add branches.branch_type column: " + err.message);
    }
  }
  // is_archived — a retired Branch / Project is hidden from lists and pickers
  // (Admin Panel can still show it) instead of being deleted, which would take
  // its history with it. Default 0: nothing existing changes.
  for (const table of ["branches", "projects"]) {
    try {
      await dbPool.query(`ALTER TABLE ${table} ADD COLUMN is_archived TINYINT(1) NOT NULL DEFAULT 0`);
    } catch (err: any) {
      if (err.code !== "ER_DUP_FIELDNAME") console.warn(`⚠️ Could not add ${table}.is_archived column: ` + err.message);
    }
  }
  // project_id — the Project (attendance check-in site + PEPM) this Branch
  // is kept in step with, so Admin Panel -> Branches is the one place to
  // keep a site's name and map pin. At most one Branch per Project. Only
  // when the column is first added, every Branch is linked to the Project
  // of the same name in the same company — no existing id anywhere changes.
  try {
    await dbPool.query(`ALTER TABLE branches ADD COLUMN project_id INT NULL`);
    try {
      await dbPool.query(`ALTER TABLE branches ADD UNIQUE KEY unique_branch_project (project_id)`);
      await dbPool.query(`ALTER TABLE branches ADD CONSTRAINT fk_branches_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL`);
    } catch (err: any) {
      console.warn("⚠️ Could not index branches.project_id: " + err.message);
    }
    try {
      await dbPool.query(
        `UPDATE branches b JOIN projects p ON p.project_name = b.branch_name AND p.company_id = b.company_id SET b.project_id = p.id WHERE b.project_id IS NULL`
      );
    } catch (err: any) {
      if (err.code !== "ER_BAD_FIELD_ERROR") throw err;
      await dbPool.query(`UPDATE branches b JOIN projects p ON p.project_name = b.branch_name SET b.project_id = p.id WHERE b.project_id IS NULL`);
    }
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add branches.project_id column: " + err.message);
    }
  }
  // "Check In/Out" — a free-form (not tied to a fixed Project geofence) point A
  // -> point B travel record: a User checks in with a Purpose (why/where they're
  // heading out for office work) then later checks out once they get there/finish.
  // Used for TA/DA-style reimbursement review in the Admin Panel -> Check In/Out
  // tab. Only one row per User may have status = 'open' at a time (enforced in
  // POST /api/claims/check-in) — distance_km is computed server-side on check-out.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS claims (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        purpose VARCHAR(255) NOT NULL,
        status ENUM('open','completed') NOT NULL DEFAULT 'open',
        check_in_at TIMESTAMP NULL DEFAULT NULL,
        check_in_lat DECIMAL(10, 7) NULL,
        check_in_lng DECIMAL(10, 7) NULL,
        check_in_remarks TEXT NULL,
        check_out_at TIMESTAMP NULL DEFAULT NULL,
        check_out_lat DECIMAL(10, 7) NULL,
        check_out_lng DECIMAL(10, 7) NULL,
        check_out_remarks TEXT NULL,
        distance_km DECIMAL(10, 2) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure claims table exists: " + err.message);
  }
  await addAccuracyColumns(dbPool, 'claims', ['check_in_accuracy_m', 'check_out_accuracy_m']);
  // "Bill Claim" — Admin Panel tab restricted to the Superadmin and any
  // Admin the Superadmin explicitly grants the "bill_claim" module to (see
  // ADMIN_MODULE_KEYS). One BILL groups several conveyance/travel line ITEMS for a
  // single User into one claim document. Each item is either pulled in from that
  // User's own completed "Check In/Out" (the `claims` table above — its
  // distance_km carries straight over so an Amount can be computed at a Rate/KM)
  // or entered fully by hand for a trip that was never logged as a Check In/Out
  // check-in/out at all (e.g. a one-off fare, or a trip from before this feature
  // existed). Item fields are copied from the source Claim at insert time rather
  // than just referencing it, so a bill's line items stay intact and printable
  // even if that Claim is later edited or removed elsewhere.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS conveyance_bills (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        bill_date DATE NOT NULL,
        remarks TEXT NULL,
        created_by INT NULL,
        -- Set once this Bill has actually been paid out (Admin Panel -> Conveyance
        -- Disbursement — its own "disbursement" AdminModuleKey, see
        -- ADMIN_MODULE_KEYS). Kept separate from the Bill/items above so an Admin
        -- can be trusted to BUILD bills without also being trusted to authorize
        -- payouts, and vice versa. voucher_no is reprinted on the Payment Voucher
        -- PDF every time; see POST /api/conveyance-bills/:id/disburse and .../undisburse.
        is_disbursed TINYINT(1) NOT NULL DEFAULT 0,
        voucher_no VARCHAR(100) NULL,
        disbursed_at TIMESTAMP NULL DEFAULT NULL,
        disbursed_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
        FOREIGN KEY (disbursed_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS conveyance_bill_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        bill_id INT NOT NULL,
        source ENUM('movement_claim','manual') NOT NULL DEFAULT 'manual',
        -- Which Check In/Out this item came from, if any. UNIQUE so the same
        -- Claim can never end up billed twice across any Bill.
        claim_id INT NULL UNIQUE,
        entry_date DATE NOT NULL,
        particulars VARCHAR(255) NOT NULL,
        from_location VARCHAR(255) NULL,
        to_location VARCHAR(255) NULL,
        distance_km DECIMAL(10, 2) NULL,
        rate_per_km DECIMAL(10, 2) NULL,
        amount DECIMAL(12, 2) NOT NULL,
        remarks TEXT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (bill_id) REFERENCES conveyance_bills(id) ON DELETE CASCADE,
        FOREIGN KEY (claim_id) REFERENCES claims(id) ON DELETE SET NULL
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure conveyance_bills/conveyance_bill_items tables exist: " + err.message);
  }
  // Conveyance Disbursement columns — for a conveyance_bills table that already
  // existed before this feature (a fresh install gets these straight from the
  // CREATE TABLE above). Each ADD COLUMN/FOREIGN KEY is its own try/catch since
  // an already-existing column throws and would otherwise skip the rest.
  try {
    await dbPool.query(`ALTER TABLE conveyance_bills ADD COLUMN is_disbursed TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    // Column already exists — safe to ignore on every server restart after the first.
  }
  try {
    await dbPool.query(`ALTER TABLE conveyance_bills ADD COLUMN voucher_no VARCHAR(100) NULL`);
  } catch (err: any) {}
  try {
    await dbPool.query(`ALTER TABLE conveyance_bills ADD COLUMN disbursed_at TIMESTAMP NULL DEFAULT NULL`);
  } catch (err: any) {}
  try {
    await dbPool.query(`ALTER TABLE conveyance_bills ADD COLUMN disbursed_by INT NULL`);
  } catch (err: any) {}
  try {
    await dbPool.query(`ALTER TABLE conveyance_bills ADD FOREIGN KEY (disbursed_by) REFERENCES users(id) ON DELETE SET NULL`);
  } catch (err: any) {}
  // "Bill Claim" (User Panel) — a User-submitted expense claim filled
  // in by hand (unlike the live GPS check-in/out `claims` table above), optionally
  // spanning several days (a multi-day tour) and optionally carrying a receipt/
  // attachment (same FileReader/Base64 -> LONGBLOB pattern as budgets.file_data —
  // no multipart/multer). Starts 'pending'; an Admin with the "bill_claim" module
  // then Approves (which attaches it onto an official Conveyance Bill as a
  // conveyance_bill_items row, source = 'bill_claim') or Rejects it with remarks.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS bill_claims (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        claim_date DATE NOT NULL,
        from_date DATE NOT NULL,
        to_date DATE NOT NULL,
        category ENUM('Transport','Fuel','Toll','Parking','Others') NOT NULL DEFAULT 'Others',
        amount DECIMAL(12, 2) NOT NULL,
        description TEXT NULL,
        file_name VARCHAR(255) NULL,
        file_mimetype VARCHAR(150) NULL,
        file_data LONGBLOB NULL,
        status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
        admin_remarks TEXT NULL,
        reviewed_by INT NULL,
        reviewed_at TIMESTAMP NULL DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
    // Lets an Approved bill_claim be attached onto a Conveyance Bill as its own
    // line item (source = 'bill_claim'), alongside the existing 'movement_claim'/
    // 'manual' sources — UNIQUE so the same claim can never be billed twice.
    await dbPool.query(`
      ALTER TABLE conveyance_bill_items
        MODIFY COLUMN source ENUM('movement_claim','manual','bill_claim') NOT NULL DEFAULT 'manual'
    `);
    const [ucCol]: any = await dbPool.query(`SHOW COLUMNS FROM conveyance_bill_items LIKE 'bill_claim_id'`);
    if (!ucCol || ucCol.length === 0) {
      await dbPool.query(`
        ALTER TABLE conveyance_bill_items
          ADD COLUMN bill_claim_id INT NULL UNIQUE AFTER claim_id,
          ADD FOREIGN KEY (bill_claim_id) REFERENCES bill_claims(id) ON DELETE SET NULL
      `);
    }
  } catch (err: any) {
    console.warn("⚠️ Could not ensure bill_claims table / conveyance_bill_items.bill_claim_id exists: " + err.message);
  }
  // Approved Amount — set by the approver at Approvals-tab decision time (Admin
  // Panel -> Approvals). Lets the approver partially approve a Conveyance Bill
  // Claim (approve for less than what was claimed); Remaining Amount (Claim
  // Amount - Approved Amount) is derived live from these two, never stored.
  // NULL until a decision is made (still 'pending') and for anything decided
  // before this feature existed.
  try {
    await dbPool.query(`ALTER TABLE bill_claims ADD COLUMN approved_amount DECIMAL(12, 2) NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add bill_claims.approved_amount column: " + err.message);
    }
  }
  // Who filed the claim when it isn't the claimant themself — an Admin with
  // Conveyance -> "Claim on Behalf" (POST /api/bill-claims/on-behalf/:userId).
  // NULL for a claim the employee filed on their own.
  try {
    await dbPool.query(`ALTER TABLE bill_claims ADD COLUMN filed_by INT NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add bill_claims.filed_by column: " + err.message);
    }
  }
  // Editing a claim before it is locked (BillClaimRoutes.ts):
  //   first_submitted_at  the date window ("bills for the last N days") is
  //                       counted from here, so a returned claim fixed days
  //                       later still accepts its own dates
  //   version             +1 on every edit; an approver's Approve/Return/Reject
  //                       carries the version they looked at, so nothing is
  //                       approved that they haven't seen
  //   edit_state          'returned' while sent back to the employee
  //   return_reason       the approver's reason for the Return
  //   reclaim_allowed     Rejected, but the approver ticked "allow re-claim":
  //                       the employee may edit and resubmit it
  for (const [col, ddl] of [
    ["first_submitted_at", "DATETIME NULL"],
    ["version", "INT NOT NULL DEFAULT 1"],
    ["edit_state", "VARCHAR(20) NULL"],
    ["return_reason", "TEXT NULL"],
    ["reclaim_allowed", "TINYINT(1) NOT NULL DEFAULT 0"]
  ] as const) {
    try {
      await dbPool.query(`ALTER TABLE bill_claims ADD COLUMN ${col} ${ddl}`);
      if (col === "first_submitted_at") await dbPool.query(`UPDATE bill_claims SET first_submitted_at = created_at WHERE first_submitted_at IS NULL`);
    } catch (err: any) {
      if (err.code !== "ER_DUP_FIELDNAME") console.warn(`⚠️ Could not add bill_claims.${col} column: ` + err.message);
    }
  }
  // A claim's reference number, 26120001 (billClaimRef.ts) — new claims only;
  // older ones stay NULL and show BC-<id>. UNIQUE: never given twice.
  try {
    await dbPool.query(`ALTER TABLE bill_claims ADD COLUMN ref_no VARCHAR(16) NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Could not add bill_claims.ref_no column: " + err.message);
  }
  try {
    await dbPool.query(`ALTER TABLE bill_claims ADD UNIQUE INDEX uq_bill_claims_ref_no (ref_no)`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_KEYNAME") console.warn("⚠️ Could not add bill_claims.ref_no index: " + err.message);
  }
  // Every submit / edit / return / reject / resubmit of a Conveyance Bill
  // Claim, with the claim as it stood afterwards (snapshot_json) — what the
  // approvers' "changed since you last saw it" is worked out from.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS bill_claim_history (
        id INT AUTO_INCREMENT PRIMARY KEY,
        bill_claim_id INT NOT NULL,
        action VARCHAR(20) NOT NULL,
        actor_id INT NULL,
        actor_name VARCHAR(255) NULL,
        reason TEXT NULL,
        version INT NOT NULL DEFAULT 1,
        snapshot_json MEDIUMTEXT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_uch_claim (bill_claim_id),
        FOREIGN KEY (bill_claim_id) REFERENCES bill_claims(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure bill_claim_history table: " + err.message);
  }
  // Lets a Bill Claim reference one or more of the User's own completed
  // Check In/Out (check-in/out), each with its own Amount — see the long
  // comment on this table in schema.sql. UNIQUE claim_id means a given check-in/
  // out can only ever be referenced by ONE Bill Claim.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS bill_claim_references (
        id INT AUTO_INCREMENT PRIMARY KEY,
        bill_claim_id INT NOT NULL,
        claim_id INT NOT NULL UNIQUE,
        amount DECIMAL(12, 2) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (bill_claim_id) REFERENCES bill_claims(id) ON DELETE CASCADE,
        FOREIGN KEY (claim_id) REFERENCES claims(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure bill_claim_references table exists: " + err.message);
  }
  // Approval Workflow — a single global, ORDERED chain of Admin/Superadmin
  // approvers (Admin Panel -> Approvals, Superadmin-only to edit). See the long
  // comment above these tables in schema.sql for the full flow.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS approval_chain_steps (
        id INT AUTO_INCREMENT PRIMARY KEY,
        step_order INT NOT NULL,
        user_id INT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_step_order (step_order),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS approval_requests (
        id INT AUTO_INCREMENT PRIMARY KEY,
        source_type ENUM('attendance','claim','bill_claim','attendance_correction') NOT NULL,
        event_type ENUM('check_in','check_out','submit') NOT NULL,
        source_id INT NOT NULL,
        requested_by INT NOT NULL,
        status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
        current_step INT NOT NULL DEFAULT 1,
        total_steps INT NOT NULL,
        actions_json MEDIUMTEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    // Widen the ENUMs for existing databases created before Bill Claims /
    // Attendance Correction / Asset Requisition requests routed through this same Approval Workflow engine.
    await dbPool.query(`
      ALTER TABLE approval_requests
        MODIFY COLUMN source_type ENUM('attendance','claim','bill_claim','attendance_correction','leave_application','asset_requisition','vehicle_requisition','mobile_limit_request','advance_request') NOT NULL,
        MODIFY COLUMN event_type ENUM('check_in','check_out','submit') NOT NULL
    `);
    // 'returned': a Bill Claim sent back to the employee to fix
    // (it leaves every queue until they resubmit; the chain then restarts at
    // Layer 1). Only bill_claim requests use it.
    // 'cancelled': a Leave Application taken back by the applicant, or
    // cancelled by HR (LeaveRoutes.ts) — it leaves every queue.
    await dbPool.query(`ALTER TABLE approval_requests MODIFY COLUMN status ENUM('pending','approved','rejected','returned','cancelled') NOT NULL DEFAULT 'pending'`);
    // GET /api/my-approvals (PendingApprovalsCard — hit on every Dashboard
    // open, by every account) starts with `WHERE status = 'pending'`, which
    // was an unindexed full table scan of every approval request ever
    // created. Ignore the error if it already exists.
    await dbPool.query(`CREATE INDEX idx_approval_requests_status ON approval_requests (status)`).catch(() => {});
    // Approve Application -> History reads only rows touched since its From date.
    await dbPool.query(`CREATE INDEX idx_approval_requests_updated ON approval_requests (updated_at)`).catch(() => {});
    // The Monthly Attendance Report (and the Admin Dashboard that reads it)
    // reads one month by date; claims and leave are read from a date on.
    await dbPool.query(`CREATE INDEX idx_attendance_date ON attendance (attendance_date)`).catch(() => {});
    await dbPool.query(`CREATE INDEX idx_bill_claims_claim_date ON bill_claims (claim_date)`).catch(() => {});
    await dbPool.query(`CREATE INDEX idx_leave_applications_end_date ON leave_applications (end_date)`).catch(() => {});
  } catch (err: any) {
    console.warn("⚠️ Could not ensure approval_chain_steps/approval_requests tables exist: " + err.message);
  }
  // ============================================================================
  // Approval Workflow TEMPLATES (Dynamic Approval Engine — Part 1 of 5).
  // Superadmin can pre-build any number of named templates, each an ORDERED list
  // of Layers/Steps, one per request_type (Bill Claim / Leave
  // Application / Timesheet=Attendance Correction). See the long design comment
  // above approval_chain_steps for the OLD single-global-chain engine this is
  // replacing — that table/engine is left untouched here; Part 5 migrates it
  // into this new system without breaking any in-flight request.
  // ============================================================================
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS approval_templates (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(150) NOT NULL,
        request_type ENUM('bill_claim','leave','timesheet') NOT NULL,
        -- Company-wide fallback for this request_type — used whenever a
        -- submitting Employee has no row in employee_template_assignments
        -- for this request_type. "At most one default per request_type" is
        -- enforced in the API layer (Part 2), not a DB constraint — MySQL
        -- can't express a conditional-unique index this cleanly without a
        -- generated column.
        is_default TINYINT(1) NOT NULL DEFAULT 0,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
    // One row per Layer/Step inside a template, in step_order (1, 2, 3...).
    // Deliberately holds NO approver column itself — a step's approver(s) live
    // in approval_template_step_approvers below, since a step can hold more
    // than one Employee (see that table's comment).
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS approval_template_steps (
        id INT AUTO_INCREMENT PRIMARY KEY,
        template_id INT NOT NULL,
        step_order INT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_template_step_order (template_id, step_order),
        FOREIGN KEY (template_id) REFERENCES approval_templates(id) ON DELETE CASCADE
      )
    `);
    // One or more Approvers per Step. ANY ONE of a step's approvers Approving
    // is enough to clear that step and move the request to the next one —
    // this is how "put a whole Department on Layer 2" is modeled: every
    // member of that Department gets their own row here against the same
    // step_id. A single named individual on a step is just the n=1 case of
    // this same table.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS approval_template_step_approvers (
        id INT AUTO_INCREMENT PRIMARY KEY,
        step_id INT NOT NULL,
        user_id INT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_step_user (step_id, user_id),
        FOREIGN KEY (step_id) REFERENCES approval_template_steps(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    // Per-Employee, per-Request-Type template pick (Admin Panel -> new
    // "Template Assignment" screen, Part 2). At most one row per
    // (employee_user_id, request_type) — the active row is REPLACED, never
    // duplicated, whenever an Admin re-assigns that Employee's template for
    // that request type. Missing row = no explicit assignment -> falls back
    // to approval_templates.is_default for that request_type (Part 3) -> if
    // there's no default either, the request auto-approves (Part 3 edge case).
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS employee_template_assignments (
        id INT AUTO_INCREMENT PRIMARY KEY,
        employee_user_id INT NOT NULL,
        request_type ENUM('bill_claim','leave','timesheet') NOT NULL,
        template_id INT NOT NULL,
        assigned_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY unique_employee_request_type (employee_user_id, request_type),
        FOREIGN KEY (employee_user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (template_id) REFERENCES approval_templates(id) ON DELETE CASCADE,
        FOREIGN KEY (assigned_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure approval_templates/approval_template_steps/approval_template_step_approvers/employee_template_assignments tables exist: " + err.message);
  }
  // Dynamic Approval Engine (Part 3) — which Template (if any) is driving a
  // given approval_requests row. NULL means it's riding the OLD global chain
  // (approval_chain_steps, via getApprovalChain()) exactly as before; a value
  // here means current_step is a step_order into THIS template's own steps
  // instead (see getCurrentStepApprovers). Placed here (after
  // approval_templates exists) since it's an FK onto that table. Self-healing
  // ADD COLUMN, same ER_DUP_FIELDNAME-ignoring pattern as every other column
  // addition in this file.
  try {
    await dbPool.query(`ALTER TABLE approval_requests ADD COLUMN template_id INT NULL`);
    await dbPool.query(`ALTER TABLE approval_requests ADD FOREIGN KEY (template_id) REFERENCES approval_templates(id) ON DELETE SET NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME" && err.code !== "ER_DUP_KEYNAME" && err.code !== "ER_FK_DUP_NAME") {
      console.warn("⚠️ Could not add approval_requests.template_id column: " + err.message);
    }
  }
  // Supervisor auto-layer (see resolveSupervisorApprover /
  // createTemplateApprovalRequest) — when set,
  // this request's step_order 1 is the Supervisor (Employee's own Direct
  // Supervisor, or the Department Supervisor as fallback) rather than the
  // Template's own step 1 (the Template's steps shift down to step_order 2, 3,
  // ... — see getCurrentStepApprovers), and total_steps already includes this
  // extra layer. NULL means this request has no Supervisor gate (no usable
  // Direct Supervisor or Department Supervisor found, or the Supervisor would
  // have been approving their own request) — current_step 1 is then the
  // Template's own step 1, exactly as before this feature existed.
  try {
    await dbPool.query(`ALTER TABLE approval_requests ADD COLUMN supervisor_step_user_id INT NULL`);
    await dbPool.query(`ALTER TABLE approval_requests ADD FOREIGN KEY (supervisor_step_user_id) REFERENCES users(id) ON DELETE SET NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME" && err.code !== "ER_DUP_KEYNAME" && err.code !== "ER_FK_DUP_NAME") {
      console.warn("⚠️ Could not add approval_requests.supervisor_step_user_id column: " + err.message);
    }
  }
  // Ad-hoc approver: the current Layer's approver asks one more person to
  // approve first (POST /api/my-approvals/:id/adhoc). While adhoc_approver_id
  // is set the request waits on that person only; their Approve hands it back
  // to the same Layer (getCurrentStepApprovers / performApprovalAction).
  for (const col of ["adhoc_approver_id INT NULL", "adhoc_added_by INT NULL", "adhoc_note VARCHAR(500) NULL"]) {
    try {
      await dbPool.query(`ALTER TABLE approval_requests ADD COLUMN ${col}`);
    } catch (err: any) {
      if (err.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Could not add approval_requests." + col.split(" ")[0] + ": " + err.message);
    }
  }
  // Who may add one (Module Access switch, off by default; Superadmin always).
  try {
    await dbPool.query("ALTER TABLE users ADD COLUMN can_add_adhoc_approver TINYINT(1) NOT NULL DEFAULT 0");
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Could not add users.can_add_adhoc_approver: " + err.message);
  }
  // Self Service -> see the approval history of their own Bill Claim / Leave
  // (each layer's name, action, time and remarks). Off by default; Superadmin always.
  try {
    await dbPool.query("ALTER TABLE users ADD COLUMN can_view_approval_history TINYINT(1) NOT NULL DEFAULT 0");
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Could not add users.can_view_approval_history: " + err.message);
  }
  // AI Assistant — voice (speak a question, hear the answer). Off by default;
  // the speech goes to Google (Gemini) to be written down (AiAssistantRoutes.ts).
  try {
    await dbPool.query("ALTER TABLE users ADD COLUMN can_use_assistant_voice TINYINT(1) NOT NULL DEFAULT 0");
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Could not add users.can_use_assistant_voice: " + err.message);
  }
  // Approver Type override (Template editor's "Layer 1" card) — when a
  // Template is built with its first Layer explicitly set to something other
  // than the default virtual "Supervisor" position (i.e. an Employee or Admin
  // picked by hand), skip_auto_supervisor is set true so
  // createTemplateApprovalRequest skips resolveSupervisorApprover entirely
  // and that Template's own step_order 1 becomes the request's real first
  // step. Defaults to 0/false for every existing template, so this is a
  // zero-behavior-change addition until a Superadmin opts a template into it.
  try {
    await dbPool.query(`ALTER TABLE approval_templates ADD COLUMN skip_auto_supervisor TINYINT(1) NOT NULL DEFAULT 0`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add approval_templates.skip_auto_supervisor column: " + err.message);
    }
  }
  // Per-step Approver Type — 'employee' (the existing pick-any-user behavior,
  // unchanged) or 'admin' (the same picker, filtered to Admin/Superadmin
  // accounts). Purely a UI label/filter on top of the existing
  // approval_template_step_approvers mechanism; defaults to 'employee' so
  // every pre-existing step keeps behaving exactly as before.
  try {
    await dbPool.query(`ALTER TABLE approval_template_steps ADD COLUMN approver_type ENUM('employee','admin') NOT NULL DEFAULT 'employee'`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add approval_template_steps.approver_type column: " + err.message);
    }
  }
  // Widen approver_type for 'vehicle_maintainer' — a Vehicle Requisition
  // template's FINAL Layer can be handed to whoever holds the
  // 'vehicle_maintainer' module grant instead of a plain employee/admin
  // approver. Reaching that Layer skips the separate Approve step entirely:
  // the Vehicle Maintainer's own vehicle+driver Assign action (see PUT
  // .../approve-and-assign in VehicleManagementRoutes.ts) both closes the
  // approval chain and confirms the ride in one action, since their job at
  // that point is only to hand over a vehicle, not to review the request.
  try {
    // 'asset_fulfiller' is the Asset Requisition equivalent: an 'asset'
    // Template's FINAL Layer whose approver fulfills/hands over the items
    // (typing what was handed over) instead of approving — see PUT
    // /api/assets/requisitions/:id/approve-and-fulfill in AssetManagementRoutes.ts.
    await dbPool.query(`ALTER TABLE approval_template_steps MODIFY COLUMN approver_type ENUM('employee','admin','vehicle_maintainer','asset_fulfiller','conveyance_disburser') NOT NULL DEFAULT 'employee'`);
  } catch (err: any) {
    console.warn("⚠️ Could not widen approval_template_steps.approver_type to include 'vehicle_maintainer': " + err.message);
  }
  // Custom per-step Layer name (Template editor) — NULL means "use the
  // generic/position-based name" (ApprovalTemplateManager.tsx's LAYER_NAMES,
  // e.g. Asset Requisition's Layer 3 = "Inventory/Store Disbursement"). That
  // position-based fallback is exactly right for a template built in the
  // original fixed order, but once a Superadmin freely drags Layers around
  // (adding one, or moving an existing one like Inventory earlier), the
  // label needs to travel WITH the step's own approvers instead of jumping
  // to whichever generic name that position happens to carry — this column
  // lets a Layer keep its intended identity across any reorder.
  try {
    await dbPool.query(`ALTER TABLE approval_template_steps ADD COLUMN label VARCHAR(100) NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add approval_template_steps.label column: " + err.message);
    }
  }
  // request_type: conveyance, leave, timesheet, asset (Asset Requisition),
  // vehicle (Vehicle Requisition), mobile (Mobile Bill limit raise —
  // MobileBillRoutes.ts), loan (loan / salary advance — LoanRequestRoutes.ts).
  // widenEnum only ever adds values: the old chain of narrower MODIFYs blanked
  // 'vehicle' / 'mobile' / 'loan' on every restart under a non-strict
  // sql_mode (see enumWiden.ts).
  const REQUEST_TYPES = ["bill_claim", "leave", "timesheet", "asset", "vehicle", "mobile", "loan"];
  for (const table of ["approval_templates", "employee_template_assignments"]) {
    try {
      await widenEnum(dbPool, table, "request_type", REQUEST_TYPES, "NOT NULL");
    } catch (err: any) {
      console.warn(`⚠️ Could not widen ${table}.request_type: ` + err.message);
    }
  }
  await repairBlankTemplateRequestTypes(dbPool);
  // Timesheet -> click any date's row to manually fix that day's In/Out Time
  // (typically a day with no attendance at all, but any day can be corrected).
  // Submitting one NEVER touches the `attendance` table directly — it only
  // records the REQUEST here, 'pending' until an Admin reviews it. Routed
  // through the exact same global Approval Workflow chain as Attendance Check
  // In/Out and Bill Claims (see createApprovalRequest/
  // POST /api/approvals/:id/act) — no separate review page needed, it already
  // shows up in the existing Admin Panel -> Approvals queue. Only on the LAST
  // step's Approve does finalizeAttendanceCorrection actually write the
  // requested times into `attendance` (creating that day's row if it didn't
  // exist yet); a Reject leaves `attendance` untouched. Optional remarks (why
  // the edit is needed) and an optional Image/PDF attachment, same
  // FileReader/Base64 -> LONGBLOB pattern as bill_claims.file_data.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS attendance_corrections (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        project_id INT NOT NULL,
        attendance_date DATE NOT NULL,
        requested_check_in_at DATETIME NULL,
        requested_check_out_at DATETIME NULL,
        remarks TEXT NULL,
        file_name VARCHAR(255) NULL,
        file_mimetype VARCHAR(150) NULL,
        file_data LONGBLOB NULL,
        status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
        admin_remarks TEXT NULL,
        reviewed_by INT NULL,
        reviewed_at TIMESTAMP NULL DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure attendance_corrections table exists: " + err.message);
  }
  await addAccuracyColumns(dbPool, 'attendance_corrections', ['in_accuracy_m', 'out_accuracy_m']);
  // Self Service -> Leave Management — one row per Admin/User account holding how
  // many days of each leave type they currently have left. A missing row just
  // means 0 for all three (see GET/PUT /api/leave-balances below); it's only
  // created on first save, not when the account itself is created.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS leave_balances (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        casual_leave DECIMAL(5, 1) NOT NULL DEFAULT 0,
        sick_leave DECIMAL(5, 1) NOT NULL DEFAULT 0,
        leave_without_pay DECIMAL(5, 1) NOT NULL DEFAULT 0,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY unique_user_leave (user_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure leave_balances table exists: " + err.message);
  }
  // Custom Leave Categories (Leave Manage -> Set Balance in Bulk -> Add
  // Category) — see schema.sql's comment on leave_categories for the design.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS leave_categories (
        id INT AUTO_INCREMENT PRIMARY KEY,
        category_key VARCHAR(100) NOT NULL,
        label VARCHAR(100) NOT NULL,
        created_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_leave_category_key (category_key),
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure leave_categories table exists: " + err.message);
  }
  // Earn Leave (accrual leave) didn't exist as a category at all before, so
  // no account could ever apply for it and Leave Policies had nothing to
  // configure for it. Seeded once as an ordinary Custom Leave Category (same
  // row shape "Add Category" in the bulk panel would create) so it gets the
  // whole existing pipeline — Set Balance in Bulk, Leave Policies, Leave
  // Application submission — for free, with no separate code path. Balance
  // itself is NOT auto-accrued here; a Leave Manager sets it via Set Balance
  // in Bulk or a Leave Balance Workflow (see leave_balance_workflows below)
  // same as any other category.
  try {
    await dbPool.query(
      `INSERT IGNORE INTO leave_categories (category_key, label, created_by) VALUES ('custom_earn_leave', 'Earn Leave', NULL)`
    );
  } catch (err: any) {
    console.warn("⚠️ Could not seed the Earn Leave category: " + err.message);
  }
  // Per-account balance for each Custom Leave Category above — the dynamic
  // equivalent of leave_balances' fixed three columns.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS leave_category_balances (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        category_id INT NOT NULL,
        balance DECIMAL(5, 1) NOT NULL DEFAULT 0,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY unique_user_category (user_id, category_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (category_id) REFERENCES leave_categories(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure leave_category_balances table exists: " + err.message);
  }
  // Leave balance snapshots (Leave Manage -> Balance Snapshots): every
  // account's balance per Leave Type copied before anything rewrites them all
  // (the Leave Year rollover, Apply Now, Set Balance in Bulk) or by hand, so a
  // closed year's balances can still be seen. One header row per snapshot
  // (group_id: the company group's), one row per account per Leave Type.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS leave_balance_snapshots (
        id INT AUTO_INCREMENT PRIMARY KEY,
        group_id INT NULL,
        leave_year INT NOT NULL,
        year_start DATE NULL,
        year_end DATE NULL,
        kind VARCHAR(20) NOT NULL,
        taken_by INT NULL,
        note VARCHAR(255) NULL,
        account_count INT NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_lbs_group_year (group_id, leave_year)
      )
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS leave_balance_snapshot_rows (
        id INT AUTO_INCREMENT PRIMARY KEY,
        snapshot_id INT NOT NULL,
        user_id INT NOT NULL,
        balance_key VARCHAR(100) NOT NULL,
        label VARCHAR(150) NULL,
        balance DECIMAL(6, 1) NOT NULL DEFAULT 0,
        taken_days DECIMAL(6, 1) NOT NULL DEFAULT 0,
        UNIQUE KEY uq_lbsr (snapshot_id, user_id, balance_key),
        INDEX idx_lbsr_user (user_id),
        FOREIGN KEY (snapshot_id) REFERENCES leave_balance_snapshots(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure leave balance snapshot tables exist: " + err.message);
  }
  // Leave comes off the Leave Year it falls in (leaveYearLedger.ts): the
  // rollover snapshot keeps what a closed year still has. late_ready: its
  // booked_next / carry_max are filled.
  for (const sql of [
    "ALTER TABLE leave_balance_snapshots ADD COLUMN late_ready TINYINT(1) NOT NULL DEFAULT 0",
    "ALTER TABLE leave_balance_snapshot_rows ADD COLUMN booked_next DECIMAL(6, 1) NOT NULL DEFAULT 0",
    "ALTER TABLE leave_balance_snapshot_rows ADD COLUMN late_days DECIMAL(6, 1) NOT NULL DEFAULT 0",
    "ALTER TABLE leave_balance_snapshot_rows ADD COLUMN carry_max DECIMAL(6, 1) NULL"
  ]) {
    try {
      await dbPool.query(sql);
    } catch {
      // Already there.
    }
  }
  // Leave Manage -> "Year Settings" — a single row (id=1) holding the
  // recurring HR Leave Year close/start dates (MM-DD, no year component —
  // the same close/start date applies every year) and whether the year
  // should roll over automatically. start_month_day is normally just the day
  // after close_month_day (suggested client-side), but stored separately
  // since an admin can still override it. See checkAndRunLeaveYearRollover in
  // LeaveRoutes.ts for what "auto_rollover" actually does once the start
  // date arrives — applies every active Leave Balance Workflow below to
  // every account, same as clicking "Apply Now" by hand.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS leave_year_settings (
        id INT PRIMARY KEY DEFAULT 1,
        close_month_day VARCHAR(5) NOT NULL DEFAULT '12-31',
        start_month_day VARCHAR(5) NOT NULL DEFAULT '01-01',
        auto_rollover TINYINT(1) NOT NULL DEFAULT 0,
        last_rollover_year INT NULL,
        updated_by INT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
    await dbPool.query(
      `INSERT IGNORE INTO leave_year_settings (id, close_month_day, start_month_day, auto_rollover) VALUES (1, '12-31', '01-01', 0)`
    );
  } catch (err: any) {
    console.warn("⚠️ Could not ensure leave_year_settings table exists: " + err.message);
  }
  // Leave Manage -> "Leave Balance Workflows" — a named set of per-category
  // annual balances, applied to accounts either Globally ("General", scope_type
  // 'general', exactly one such row — seeded below, id=1, can never be
  // deleted) or to every account whose Employee Directory row has a matching
  // Designation (scope_type 'designation', e.g. "Manager", "GM"). Applying
  // (POST /api/leave-balance-workflows/apply, or the year-end auto-rollover
  // above) runs General first, then each active Designation workflow, so a
  // Designation-specific balance for a category overrides the General one
  // for just that category, for just accounts with that Designation — any
  // category the Designation workflow doesn't mention keeps its General
  // value. See leave_balance_workflow_items below for the per-category
  // amounts themselves.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS leave_balance_workflows (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        scope_type ENUM('general', 'designation') NOT NULL DEFAULT 'designation',
        designation VARCHAR(255) NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
    await dbPool.query(
      `INSERT IGNORE INTO leave_balance_workflows (id, name, scope_type, designation, is_active) VALUES (1, 'General', 'general', NULL, 1)`
    );
  } catch (err: any) {
    console.warn("⚠️ Could not ensure leave_balance_workflows table exists: " + err.message);
  }
  // Per-Leave-Category balance amount within a Leave Balance Workflow above.
  // category_key matches "Set Balance in Bulk"'s own key naming — the 3 fixed
  // 'casual_leave'/'sick_leave'/'leave_without_pay' balance-column names, or a
  // custom category's leave_categories.category_key (e.g. 'custom_earn_leave').
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS leave_balance_workflow_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        workflow_id INT NOT NULL,
        category_key VARCHAR(100) NOT NULL,
        balance_days DECIMAL(5, 1) NOT NULL DEFAULT 0,
        UNIQUE KEY uniq_workflow_category (workflow_id, category_key),
        FOREIGN KEY (workflow_id) REFERENCES leave_balance_workflows(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure leave_balance_workflow_items table exists: " + err.message);
  }
  // Self Service -> Leave Application — one row per submitted application.
  // Submitting one immediately deducts day_count from the matching
  // leave_balances column (see POST /api/leave-applications below).
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS leave_applications (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        leave_type VARCHAR(64) NOT NULL,
        start_date DATE NOT NULL,
        end_date DATE NOT NULL,
        day_count DECIMAL(5, 1) NOT NULL,
        is_continuous TINYINT(1) NOT NULL DEFAULT 0,
        is_prefix TINYINT(1) NOT NULL DEFAULT 0,
        is_suffix TINYINT(1) NOT NULL DEFAULT 0,
        is_half_day TINYINT(1) NOT NULL DEFAULT 0,
        include_extra_work_dates TINYINT(1) NOT NULL DEFAULT 0,
        is_foreign_leave TINYINT(1) NOT NULL DEFAULT 0,
        purpose TEXT NOT NULL,
        approver_id INT NOT NULL,
        status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
        apply_date DATE NOT NULL,
        remarks TEXT NULL,
        decided_by INT NULL,
        decided_at TIMESTAMP NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (approver_id) REFERENCES users(id)
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure leave_applications table exists: " + err.message);
  }
  // Which Leave Year each application's days came off (leaveYearLedger.ts).
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS leave_application_year_days (
        id INT AUTO_INCREMENT PRIMARY KEY,
        leave_application_id INT NOT NULL,
        leave_year INT NOT NULL,
        source VARCHAR(10) NOT NULL,
        snapshot_id INT NULL,
        days DECIMAL(5, 1) NOT NULL,
        returned_at TIMESTAMP NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_layd (leave_application_id, leave_year),
        INDEX idx_layd_year (leave_year, source),
        FOREIGN KEY (leave_application_id) REFERENCES leave_applications(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure leave_application_year_days table exists: " + err.message);
  }
  // Widen an already-created leave_applications table (from before Approve/Reject
  // existed) with the decision columns — safe no-op if they're already there.
  try {
    await dbPool.query(`ALTER TABLE leave_applications ADD COLUMN remarks TEXT NULL`);
  } catch (err: any) {
    // Already exists on a fresh install — ignore silently.
  }
  try {
    await dbPool.query(`ALTER TABLE leave_applications ADD COLUMN decided_by INT NULL`);
  } catch (err: any) {
    // Already exists on a fresh install — ignore silently.
  }
  try {
    await dbPool.query(`ALTER TABLE leave_applications ADD COLUMN decided_at TIMESTAMP NULL`);
  } catch (err: any) {
    // Already exists on a fresh install — ignore silently.
  }
  // Custom Leave Categories in Leave Type (see leave_categories/
  // leave_category_balances above) — leave_type used to be a hardcoded
  // ENUM('casual', 'sick', 'without_pay'), which made it impossible to submit
  // a Leave Application against a custom category (only its balance could be
  // set, never spent). Widened to VARCHAR so it can also hold a Leave
  // Category's category_key (e.g. "custom_maternity_leave") — see
  // isValidLeaveType/getLeaveTypeLabel/getLeaveTypeBalance/
  // adjustLeaveTypeBalance below for how both kinds of value are handled from
  // here on. MODIFY COLUMN is naturally idempotent — safe to run on every
  // startup, unlike an ADD COLUMN, and a fresh install already gets VARCHAR(64)
  // from the CREATE TABLE above so this is a no-op there.
  try {
    await dbPool.query(`ALTER TABLE leave_applications MODIFY COLUMN leave_type VARCHAR(64) NOT NULL`);
  } catch (err: any) {
    console.warn("⚠️ Could not widen leave_applications.leave_type to VARCHAR: " + err.message);
  }
  // Dynamic Approval Engine (Part 5) — Leave Application no longer has the
  // applicant pick their own Approver at submission; it's now routed through
  // this Employee's assigned Template for request_type 'leave' instead (same
  // as Conveyance/Timesheet, Part 3), tracked via its own approval_requests
  // row (source_type 'leave_application'). approver_id is widened to NULL-able
  // here purely so NEW applications can leave it unset — existing PENDING
  // applications keep whatever approver_id they already had and are decided
  // exactly as before via POST /api/leave-applications/:id/decision (see that
  // route and resolveApprovalTemplate's design note for the full migration
  // story). This MODIFY COLUMN is naturally idempotent — safe to run on every
  // startup, unlike an ADD COLUMN.
  try {
    await dbPool.query(`ALTER TABLE leave_applications MODIFY COLUMN approver_id INT NULL`);
  } catch (err: any) {
    console.warn("⚠️ Could not widen leave_applications.approver_id to NULL-able: " + err.message);
  }

  // Reliever workflow — the applicant now picks a Reliever (ANY account, not
  // just Admin/Superadmin) when applying; the request sits waiting on that
  // Reliever's own Approve/Reject FIRST (reliever_status/reliever_* below),
  // completely separate from — and before — the Dynamic Approval Engine
  // (Part 5) routing above. Only once the Reliever Approves does
  // createTemplateApprovalRequest ever get called for this application (see
  // POST /api/leave-applications and POST
  // /api/leave-applications/:id/reliever-decision). Reliever Rejecting ends
  // the application immediately, exactly like a normal Template-step Reject
  // (refunds the day_count) — it never reaches the Approval Engine at all.
  // All ADD COLUMNs, safe no-ops on a DB that already has them.
  // Cancelled: taken back by the applicant while waiting, or cancelled by HR
  // (Leave Manage layer "cancel_leave") — the days go back to the balance.
  // Widening the ENUM keeps every existing row as it is.
  await dbPool
    .query(`ALTER TABLE leave_applications MODIFY COLUMN status ENUM('pending', 'approved', 'rejected', 'cancelled') NOT NULL DEFAULT 'pending'`)
    .catch(() => {});
  // Withdrawn (7 Dec 2026): the applicant took back their own application
  // before the last approval and before its first day (LeaveRoutes.ts
  // /withdraw). Who / when / why go in cancelled_by / cancelled_at /
  // cancel_reason. replaces_id: "Apply again" links the new one to it.
  // Widening only — existing rows keep their value.
  await dbPool
    .query(`ALTER TABLE leave_applications MODIFY COLUMN status ENUM('pending', 'approved', 'rejected', 'cancelled', 'withdrawn') NOT NULL DEFAULT 'pending'`)
    .catch(() => {});
  await dbPool.query(`ALTER TABLE leave_applications ADD COLUMN replaces_id INT NULL`).catch(() => {});
  for (const col of ["cancelled_by INT NULL", "cancelled_at DATETIME NULL", "cancel_reason TEXT NULL"]) {
    await dbPool.query(`ALTER TABLE leave_applications ADD COLUMN ${col}`).catch(() => {});
  }
  // Leave on Behalf (Leave Manage): filed_by = the HR account that filed
  // it for an employee who doesn't use the app (NULL: the employee did).
  // The employee's letter is kept in its own table, so the many
  // SELECT * FROM leave_applications never carry the file.
  await dbPool.query(`ALTER TABLE leave_applications ADD COLUMN filed_by INT NULL`).catch(() => {});
  await dbPool
    .query(
      `CREATE TABLE IF NOT EXISTS leave_application_letters (
        leave_application_id INT PRIMARY KEY,
        file_name VARCHAR(255) NOT NULL,
        file_mimetype VARCHAR(100) NOT NULL,
        file_data MEDIUMBLOB NOT NULL,
        uploaded_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (leave_application_id) REFERENCES leave_applications(id) ON DELETE CASCADE
      )`
    )
    .catch((err: any) => console.warn("⚠️ Could not ensure leave_application_letters table exists: " + err.message));
  // The applicant's medical certificate / prescription (leaveFiles.ts), up to
  // 3 per application. medical_file_later = sent with "I'll add it later".
  await dbPool.query(`ALTER TABLE leave_applications ADD COLUMN medical_file_later TINYINT(1) NOT NULL DEFAULT 0`).catch(() => {});
  await dbPool
    .query(
      `CREATE TABLE IF NOT EXISTS leave_application_files (
        id INT AUTO_INCREMENT PRIMARY KEY,
        leave_application_id INT NOT NULL,
        file_name VARCHAR(255) NOT NULL,
        file_mimetype VARCHAR(100) NOT NULL,
        file_data MEDIUMBLOB NOT NULL,
        uploaded_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_leave_application_files_leave (leave_application_id),
        FOREIGN KEY (leave_application_id) REFERENCES leave_applications(id) ON DELETE CASCADE
      )`
    )
    .catch((err: any) => console.warn("⚠️ Could not ensure leave_application_files table exists: " + err.message));
  try {
    await dbPool.query(`ALTER TABLE leave_applications ADD COLUMN reliever_id INT NULL`);
  } catch (err: any) {
    // Already exists on a fresh install — ignore silently.
  }
  try {
    await dbPool.query(`ALTER TABLE leave_applications ADD COLUMN reliever_status ENUM('pending','approved','rejected') NULL DEFAULT NULL`);
  } catch (err: any) {
    // Already exists on a fresh install — ignore silently.
  }
  try {
    await dbPool.query(`ALTER TABLE leave_applications ADD COLUMN reliever_remarks TEXT NULL`);
  } catch (err: any) {
    // Already exists on a fresh install — ignore silently.
  }
  try {
    await dbPool.query(`ALTER TABLE leave_applications ADD COLUMN reliever_decided_by INT NULL`);
  } catch (err: any) {
    // Already exists on a fresh install — ignore silently.
  }
  try {
    await dbPool.query(`ALTER TABLE leave_applications ADD COLUMN reliever_decided_at TIMESTAMP NULL`);
  } catch (err: any) {
    // Already exists on a fresh install — ignore silently.
  }
  // GET /api/my-approvals (PendingApprovalsCard) looks up a Reliever's
  // still-pending queue with `WHERE reliever_id = ? AND reliever_status =
  // 'pending' AND status = 'pending'` — without this, that's a full scan of
  // every Leave Application ever filed, on every Dashboard open. Ignore the
  // error if it already exists.
  await dbPool
    .query(`CREATE INDEX idx_leave_applications_reliever ON leave_applications (reliever_id, reliever_status, status)`)
    .catch(() => {});

  // Links an Employee Directory row (all_employees) to the login account (a
  // users row) created for it at the same time — see POST /api/employees'
  // create_login option. NULL for the (still-normal) case of a directory
  // entry with no account. Self-healing for any database created before this
  // feature existed, same ER_DUP_FIELDNAME-ignoring pattern as every other
  // column addition above.
  try {
    await dbPool.query(`ALTER TABLE all_employees ADD COLUMN user_id INT NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") {
      console.warn("⚠️ Could not add all_employees.user_id column: " + err.message);
    }
  }

  // Links an Employee Directory row to its structured Department (Admin Panel
  // -> Departments, above) — self-healing for any database created before
  // this feature existed, same pattern as user_id above. Placed after
  // `departments` exists, since this is an FK onto that table.
  try {
    await dbPool.query(`ALTER TABLE all_employees ADD COLUMN department_id INT NULL`);
    await dbPool.query(`ALTER TABLE all_employees ADD FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME" && err.code !== "ER_DUP_KEYNAME" && err.code !== "ER_FK_DUP_NAME") {
      console.warn("⚠️ Could not add all_employees.department_id column: " + err.message);
    }
  }

  // One-time-per-value migration: seed `departments` from any distinct
  // legacy free-text all_employees.department values that don't have a
  // matching Department row yet, then backfill department_id for every
  // directory row still missing it. Safe to run on every startup —
  // INSERT...SELECT...WHERE NOT EXISTS only inserts names not already there,
  // and the UPDATE only touches rows still NULL, so a department_id an Admin
  // already reassigned (or deliberately cleared) is never touched again.
  try {
    await dbPool.query(`
      INSERT INTO departments (name)
      SELECT DISTINCT TRIM(e.department) FROM all_employees e
      WHERE e.department IS NOT NULL AND TRIM(e.department) <> ''
        AND NOT EXISTS (SELECT 1 FROM departments d WHERE d.name = TRIM(e.department))
    `);
    await dbPool.query(`
      UPDATE all_employees e
      JOIN departments d ON d.name = TRIM(e.department)
      SET e.department_id = d.id
      WHERE e.department_id IS NULL AND e.department IS NOT NULL AND TRIM(e.department) <> ''
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not migrate free-text all_employees.department values into the departments table: " + err.message);
  }

  // Links an Employee Directory row to its structured Branch (above) — same
  // "self-healing FK column" pattern as department_id just above, and the
  // same reason it's needed: which Holiday Calendar (head_office vs
  // project_site) applies to this Employee is driven entirely by their
  // Branch's branch_type (see getEmployeeBranchTypeMap in holidayRoutes.ts),
  // so every Employee needs a real link to a Branch row, not just the old
  // free-text all_employees.branch string.
  try {
    await dbPool.query(`ALTER TABLE all_employees ADD COLUMN branch_id INT NULL`);
    await dbPool.query(`ALTER TABLE all_employees ADD FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE SET NULL`);
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME" && err.code !== "ER_DUP_KEYNAME" && err.code !== "ER_FK_DUP_NAME") {
      console.warn("⚠️ Could not add all_employees.branch_id column: " + err.message);
    }
  }

  // One-time-per-value migration: seed `branches` from any distinct legacy
  // free-text all_employees.branch values that don't have a matching Branch
  // row yet, then backfill branch_id for every directory row still missing
  // it — same shape as the department_id backfill above. A branch created
  // this way (rather than explicitly in Admin Panel -> Branches) has no GPS
  // pin yet and defaults to branch_type='project_site' (the column default);
  // an Admin can reclassify it or add a location afterwards.
  try {
    await dbPool.query(`
      INSERT INTO branches (branch_name)
      SELECT DISTINCT TRIM(e.branch) FROM all_employees e
      WHERE e.branch IS NOT NULL AND TRIM(e.branch) <> ''
        AND NOT EXISTS (SELECT 1 FROM branches b WHERE b.branch_name = TRIM(e.branch))
    `);
    await dbPool.query(`
      UPDATE all_employees e
      JOIN branches b ON b.branch_name = TRIM(e.branch)
      SET e.branch_id = b.id
      WHERE e.branch_id IS NULL AND e.branch IS NOT NULL AND TRIM(e.branch) <> ''
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not migrate free-text all_employees.branch values into the branches table: " + err.message);
  }

  // Employee Info / Status / Contact tab columns (Admin Panel -> Employees ->
  // Edit) added after the original all_employees table — self-healing for any
  // database created before these existed, same ER_DUP_FIELDNAME-ignoring
  // pattern as user_id above. EMPLOYEE_EXT_FIELDS is the single source of
  // truth for these column names/types, shared with the GET/POST/PUT
  // /api/employees handlers further down.
  for (const { name, ddl } of EMPLOYEE_EXT_FIELD_DDL) {
    try {
      await dbPool.query(`ALTER TABLE all_employees ADD COLUMN ${name} ${ddl}`);
    } catch (err: any) {
      if (err.code !== "ER_DUP_FIELDNAME") {
        console.warn(`⚠️ Could not add all_employees.${name} column: ` + err.message);
      }
    }
  }

  // Chat extras on with Chat (9 Dec 2026): these Chat switches (and screen
  // sharing, with Calls) used to start off. Now a new account gets them on
  // (column default 1), and ONCE every existing account is given them; after
  // that, an account an admin unticks stays off (startupOnce marker).
  {
    const chatDefaults = [
      "can_send_chat_video", "can_use_link_preview", "can_send_chat_poll", "can_send_chat_location", "can_send_chat_contact",
      "can_schedule_chat_message", "can_use_chat_bubbles", "can_select_chat_messages", "can_view_chat_albums",
      "can_use_chat_notify_options", "can_use_chat_threads", "can_view_chat_notices", "can_use_chat_groups_filter",
      "can_view_chat_communities", "can_use_chat_linked_groups", "can_use_chat_join_controls", "can_share_screen",
      "can_message_group_members", "can_set_chat_camera_ratio"
    ];
    for (const col of chatDefaults) {
      try {
        await dbPool.query(`ALTER TABLE users ALTER COLUMN ${col} SET DEFAULT 1`);
      } catch (err: any) {
        console.warn(`⚠️ Could not set users.${col} default: ` + err.message);
      }
    }
    try {
      if (!(await getStartupMarker(dbPool, "chat_extras_on_by_default"))) {
        const [r]: any = await dbPool.query(`UPDATE users SET ${chatDefaults.map((c) => `${c} = 1`).join(", ")}`);
        await setStartupMarker(dbPool, "chat_extras_on_by_default", String(r?.affectedRows ?? ""));
      }
    } catch (err: any) {
      console.warn("⚠️ Could not turn the Chat extras on: " + err.message);
    }
    // Added after the marker above had run: "Message <name>" in groups goes on
    // ONCE for every existing account (20 Dec 2026); an admin's untick stays.
    try {
      if (!(await getStartupMarker(dbPool, "chat_member_message_on_by_default"))) {
        const [r]: any = await dbPool.query(`UPDATE users SET can_message_group_members = 1`);
        await setStartupMarker(dbPool, "chat_member_message_on_by_default", String(r?.affectedRows ?? ""));
      }
    } catch (err: any) {
      console.warn("⚠️ Could not turn Chat: message a group member on: " + err.message);
    }
    // The camera's photo ratio: the same, for everyone (30 Dec 2026).
    try {
      if (!(await getStartupMarker(dbPool, "chat_camera_ratio_on_by_default"))) {
        const [r]: any = await dbPool.query(`UPDATE users SET can_set_chat_camera_ratio = 1`);
        await setStartupMarker(dbPool, "chat_camera_ratio_on_by_default", String(r?.affectedRows ?? ""));
      }
    } catch (err: any) {
      console.warn("⚠️ Could not turn Chat: camera photo ratio on: " + err.message);
    }
  }

  // ============================================================================
  // Dynamic Approval Engine (Part 5) — one-time migration of the OLD global
  // Approval Chain into the NEW Template system, so a company that already had
  // a working chain configured doesn't suddenly have every Conveyance/Leave/
  // Timesheet request auto-approve the moment this feature ships (Part 3/5's
  // "no Template configured -> auto-approve" edge case is only meant to fire
  // for a genuinely unconfigured company). For EACH request_type that has NO
  // Templates at all yet, this clones the old chain's steps/approvers 1:1 into
  // a brand-new, already-active, already-default Template — so behavior is
  // unchanged by default, and the Superadmin can later build a real,
  // distinct-per-type Template whenever they're ready to.
  //
  // Deliberately per-request_type and gated on "zero Templates exist yet",
  // not just "no default exists yet" — so it never overwrites or duplicates
  // anything once an Admin has started customizing that request_type, and it
  // safely no-ops on every subsequent restart once the one-time clone is done.
  // If the old chain has zero steps (nothing was ever configured), nothing is
  // created — a fresh install auto-approving until someone builds a Template
  // is the correct, intended behavior in that case.
  // ============================================================================
  // Runs ONCE (startupOnce.ts): before, every restart re-created a
  // "Migrated Global Chain" template for any of these types an admin had
  // removed all templates from. An install that already has any template
  // ran it long ago — it is only marked done.
  try {
    const alreadyDone = !!(await getStartupMarker(dbPool, "approval_chain_to_templates"));
    const [anyTemplate]: any = alreadyDone ? [[{ n: 1 }]] : await dbPool.query("SELECT COUNT(*) AS n FROM approval_templates");
    const chain = Number(anyTemplate?.[0]?.n || 0) > 0 ? [] : await getApprovalChain();
    if (chain.length > 0) {
      const requestTypes: { key: "bill_claim" | "leave" | "timesheet"; label: string }[] = [
        { key: "bill_claim", label: "Bill Claim" },
        { key: "leave", label: "Leave Application" },
        { key: "timesheet", label: "Timesheet" }
      ];
      for (const rt of requestTypes) {
        const existingTemplates = await queryDB("SELECT COUNT(*) AS cnt FROM approval_templates WHERE request_type = ?", [rt.key]);
        if (Number(existingTemplates[0]?.cnt || 0) > 0) continue;
        const templateResult = await queryDB(
          "INSERT INTO approval_templates (name, request_type, is_default, is_active, created_by) VALUES (?, ?, 1, 1, NULL)",
          [`Migrated Global Chain \u2014 ${rt.label}`, rt.key]
        );
        const templateId = templateResult.insertId;
        for (const step of chain) {
          const stepResult = await queryDB("INSERT INTO approval_template_steps (template_id, step_order) VALUES (?, ?)", [templateId, step.step_order]);
          await queryDB("INSERT INTO approval_template_step_approvers (step_id, user_id) VALUES (?, ?)", [stepResult.insertId, step.user_id]);
        }
        console.log(`\u2705 Migrated the old global Approval Chain into a default Template for '${rt.key}' (Admin Panel -> Approvals -> Templates).`);
      }
    }
    if (!alreadyDone) await setStartupMarker(dbPool, "approval_chain_to_templates");
  } catch (err: any) {
    console.warn("⚠️ Could not migrate the old global Approval Chain into default Templates: " + err.message);
  }

  // Payroll -> "See salary amounts" (salary_amounts) is new and explicit-only:
  // without it amounts show as ***** and Payroll can't be changed. Once, when
  // it ships, every account that already has Payroll gets it, so nobody loses
  // what they saw the day before; an account with Payroll but no ticked
  // layers keeps its default ones too (the same list as server.ts
  // hasModuleLayer). After this it is given only when ticked.
  try {
    if (!(await getStartupMarker(dbPool, "payroll_salary_amounts_grant"))) {
      const [holders]: any = await dbPool.query("SELECT DISTINCT user_id FROM admin_module_permissions WHERE module_key = 'payroll'");
      for (const h of holders || []) {
        const uid = Number(h.user_id);
        const [had]: any = await dbPool.query("SELECT layer_key FROM admin_module_permission_layers WHERE user_id = ? AND module_key = 'payroll'", [uid]);
        const layers = (had || []).length > 0 ? ["salary_amounts"] : ["read", "approval_sheet", "month_compare", "top_sheet", "salary_amounts"];
        for (const l of layers) {
          await dbPool.query("INSERT IGNORE INTO admin_module_permission_layers (user_id, module_key, layer_key) VALUES (?, 'payroll', ?)", [uid, l]);
        }
      }
      await setStartupMarker(dbPool, "payroll_salary_amounts_grant", String((holders || []).length));
    }
  } catch (err: any) {
    console.warn("⚠️ Could not give existing Payroll accounts the new See salary amounts layer: " + err.message);
  }

  // Notices -> each operation its own layer (28 Nov 2026, owner's choice):
  // every account that already has Notices keeps writing, editing and
  // publishing as before — only Delete becomes its own tick. Once.
  try {
    if (!(await getStartupMarker(dbPool, "notice_layers_split"))) {
      const [holders]: any = await dbPool.query("SELECT DISTINCT user_id FROM admin_module_permissions WHERE module_key = 'notices'");
      for (const h of holders || []) {
        const uid = Number(h.user_id);
        for (const l of ["read", "notice_create", "notice_edit", "notice_publish"]) {
          await dbPool.query("INSERT IGNORE INTO admin_module_permission_layers (user_id, module_key, layer_key) VALUES (?, 'notices', ?)", [uid, l]);
        }
      }
      await setStartupMarker(dbPool, "notice_layers_split", String((holders || []).length));
    }
  } catch (err: any) {
    console.warn("⚠️ Could not give existing Notices accounts the new operation layers: " + err.message);
  }

  // Second pass (see the first call above): on a brand-new database this is
  // what gives departments and Module Access layers their company_id. On an
  // existing one every step is already done and is skipped.
  await ensureCompanySchema(dbPool);

  // Bill Claim -> Edit / Delete became their own ticks (explicit only, Dec
  // 2026, so an auditor can be given Bill Claim to look without changing
  // anything). Once, when it ships, every account that already has Bill Claim
  // gets both, so nobody loses what they could do the day before; one with no
  // ticked layers also keeps its defaults (server.ts hasModuleLayer). After
  // this they are given only when ticked. Per company, like Module Access.
  try {
    if (!(await getStartupMarker(dbPool, "bill_claim_edit_delete_grant"))) {
      const [holders]: any = await dbPool.query("SELECT DISTINCT user_id, company_id FROM admin_module_permissions WHERE module_key = 'bill_claim'");
      for (const h of holders || []) {
        const uid = Number(h.user_id);
        const cid = Number(h.company_id ?? 1);
        const [had]: any = await dbPool.query("SELECT layer_key FROM admin_module_permission_layers WHERE user_id = ? AND module_key = 'bill_claim' AND company_id = ?", [uid, cid]);
        const layers = (had || []).length > 0 ? ["bill_edit", "bill_delete"] : ["read", "rules_readers", "bill_edit", "bill_delete"];
        for (const l of layers) {
          await dbPool.query("INSERT IGNORE INTO admin_module_permission_layers (user_id, module_key, layer_key, company_id) VALUES (?, 'bill_claim', ?, ?)", [uid, l, cid]);
        }
      }
      await setStartupMarker(dbPool, "bill_claim_edit_delete_grant", String((holders || []).length));
    }
  } catch (err: any) {
    console.warn("⚠️ Could not give existing Bill Claim accounts the new Edit / Delete layers: " + err.message);
  }
}

// Templates / assignments whose request_type was blanked by the old ENUM
// chain (see enumWiden.ts). The type is worked out from what the template
// was actually used for — approval requests made on it, its other
// assignments, a Vehicle Maintainer layer — and, failing that, its name.
// Anything still unknown is left as is and logged.
async function repairBlankTemplateRequestTypes(dbPool: any): Promise<void> {
  try {
    const [blank]: any = await dbPool.query("SELECT id, name FROM approval_templates WHERE request_type = ''");
    const SOURCE_TO_TYPE: Record<string, string> = {
      bill_claim: "bill_claim",
      leave_application: "leave",
      attendance_correction: "timesheet",
      asset_requisition: "asset",
      vehicle_requisition: "vehicle",
      mobile_limit_request: "mobile",
      advance_request: "loan"
    };
    for (const t of blank || []) {
      let type: string | null = null;
      try {
        const [used]: any = await dbPool.query("SELECT source_type FROM approval_requests WHERE template_id = ? LIMIT 1", [t.id]);
        type = SOURCE_TO_TYPE[used?.[0]?.source_type] || null;
      } catch {
        /* older DB without template_id — try the next clue */
      }
      if (!type) {
        const [asg]: any = await dbPool.query("SELECT request_type FROM employee_template_assignments WHERE template_id = ? AND request_type <> '' LIMIT 1", [t.id]);
        type = asg?.[0]?.request_type || null;
      }
      if (!type) {
        const [vm]: any = await dbPool.query("SELECT id FROM approval_template_steps WHERE template_id = ? AND approver_type = 'vehicle_maintainer' LIMIT 1", [t.id]);
        if (vm?.length) type = "vehicle";
      }
      if (!type) {
        const n = String(t.name || "").toLowerCase();
        type = /vehicle|ride|car|গাড়ি|গাড়ি/.test(n) ? "vehicle" : /mobile|sim|phone|মোবাইল/.test(n) ? "mobile" : /loan|advance|ঋণ|অগ্রিম/.test(n) ? "loan" : null;
      }
      if (type) {
        await dbPool.query("UPDATE approval_templates SET request_type = ? WHERE id = ?", [type, t.id]);
        console.log(`✔ Approval template #${t.id} "${t.name}": Request Type restored to '${type}'.`);
      } else {
        console.warn(`⚠️ Approval template #${t.id} "${t.name}" has no Request Type and none could be worked out — set it again in Approval Chain -> Templates.`);
      }
    }
    // Assignments: take the type from their template; drop a blank row when
    // the employee already has a proper one for that type.
    const [blankAsg]: any = await dbPool.query(
      "SELECT eta.id, eta.employee_user_id, t.request_type FROM employee_template_assignments eta JOIN approval_templates t ON t.id = eta.template_id WHERE eta.request_type = '' AND t.request_type <> ''"
    );
    for (const a of blankAsg || []) {
      const [dup]: any = await dbPool.query("SELECT id FROM employee_template_assignments WHERE employee_user_id = ? AND request_type = ?", [a.employee_user_id, a.request_type]);
      if (dup?.length) await dbPool.query("DELETE FROM employee_template_assignments WHERE id = ?", [a.id]);
      else await dbPool.query("UPDATE employee_template_assignments SET request_type = ? WHERE id = ?", [a.request_type, a.id]);
    }
  } catch (err: any) {
    console.warn("⚠️ Could not repair blank approval template Request Types: " + err.message);
  }
}

// How sure the phone was of the spot (metres, its own estimate) for each Remote
// Attendance punch, off-site request and Check In/Out — kept next to the
// coordinates so a wrong-looking place can be told apart from a good GPS fix.
// Written by a separate small UPDATE after the punch (never part of it).
async function addAccuracyColumns(dbPool: any, table: string, cols: string[]) {
  for (const col of cols) {
    try {
      await dbPool.query(`ALTER TABLE ${table} ADD COLUMN ${col} INT NULL`);
    } catch (err: any) {
      if (err.code !== 'ER_DUP_FIELDNAME') console.warn(`⚠️ Could not add ${table}.${col}: ` + err.message);
    }
  }
}
