/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> Data Import: bring existing records in from an Excel/CSV
// sheet instead of typing them one by one.
//
//   employees          all_employees (matched on Employee ID: new ones are
//                      added, existing ones updated — only the cells filled
//                      in the sheet change)
//   leave              leave_applications (history; no balance is touched)
//   movement_claims    claims (Check In/Out check in / check out)
//   bill_claims        bill_claims (Bill Claim)
//   remote_attendance  attendance (Remote Attendance check in / check out)
//   office_attendance  zk_attendance_logs (office In/Out punches, kept on an
//                      inactive "Imported attendance" device so the ZKTeco
//                      sync never touches them)
//   salary             salary_structures (Payroll -> Salary Setup): one row
//                      per (employee, effective date) — only Gross, or Gross
//                      split into Basic / House Rent / … Needs the Payroll
//                      layer "salary_bulk_upload" as well as the module.
//   payment_accounts   employee_payment_accounts (Employees -> Payment tab):
//                      one row per Bank / MFS / Cash account; "add" keeps
//                      the accounts on file, "replace" turns Off the ones of
//                      the employees in the sheet that the sheet doesn't list.
//
// Every kind is one POST with the sheet's rows (already matched to field
// keys by the page): dry_run=true only checks and says what each row would
// do; dry_run=false writes. Rows are always checked the same way, so what
// the check showed is what the import does. Rows already in the system are
// skipped, so importing the same sheet twice adds nothing.
//
// Leave, claims and check in/out belong to a login (users.id); the Employee
// ID resolves to it through all_employees.user_id. Times are Bangladesh wall
// clock ('YYYY-MM-DD HH:MM:SS'), the same way an approved Timesheet
// correction writes them. Historical rows don't open approval requests.

import { syncDivision } from "./BranchDivision";
import { linkContactToSim } from "./SimContactLink";
import type { Express } from "express";
import bcrypt from "bcryptjs";
import { applyAccessTemplate, ensureDefaultAccessTemplate } from "./AccessTemplateDefaults";
import { recordEmployeeEditHistory } from "./EmployeeTransferRoutes";
import { jobBaseLeaveChanged, leaveChangeText } from "./LeaveJobBase";
import { activeCompanyId, activeGroupId } from "./companyContext";
import { passwordProblem } from "./src/lib/passwordPolicy";
import { employeeFieldProblem } from "./EmployeeValidation";

// Edit Employee's Job Base choices; common spellings are read as them.
const JOB_BASES: [RegExp, string][] = [
  [/^(permanent|confirmed|regular)$/, "Permanent"],
  [/^(probation|probationary|on probation)$/, "Probation"],
  [/^(contractual|contract|contract basis)$/, "Contractual"],
  [/^(intern|internship|interns?hip)$/, "Intern"]
];
export const jobBaseOf = (v: unknown): string | null => {
  const t = String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  for (const [re, name] of JOB_BASES) if (re.test(t)) return name;
  return null;
};
import { leaveDayCount } from "./leaveDayCount";
import { employeeIdConflict } from "./EmployeeLoginId";
import { createAlert } from "./Alerts";
import { logExtensionChange } from "./ExtensionRoutes";
import { clearEmployeeDirectoryCache } from "./EmployeeDirectoryRoutes";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;

interface DataImportDeps {
  authenticateToken: any;
  requireAdmin: any;
  queryDB: QueryDB;
  getAdminModules: (userId: number) => Promise<string[]>;
  // A kind with a `layer` also needs that permission layer of its module.
  hasModuleLayer: (user: any, moduleKey: any, layer: string) => Promise<boolean>;
  today: () => string;
  // Same balance change a Leave Application makes when it's submitted.
  adjustLeaveTypeBalance: (userId: number, leaveType: string, delta: number) => Promise<void>;
  // Gives an account with no leave balance yet its default one; returns who got it.
  ensureDefaultLeaveBalances: (userIds: number[]) => Promise<Set<number>>;
}

type FieldType = "text" | "date" | "time" | "number" | "yesno";
interface Field {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  aliases?: string[];
  example?: string | number;
  note?: string;
}
interface Kind {
  key: string;
  title: string;
  description: string;
  module: string;
  layer?: string;
  // HR Data Import layer this kind needs (besides its module). Module access
  // alone never allows importing.
  importLayer?: string;
  // The page asks Add or Replace (sent as body.mode).
  modes?: boolean;
  fields: Field[];
}

const EMP: Field = { key: "employee_id", label: "Employee ID", type: "text", required: true, aliases: ["emp id", "employee code", "code", "id no"], example: "CHL-1024" };

export const IMPORT_KINDS: Kind[] = [
  {
    key: "employees",
    title: "Employee Details",
    description:
      "Adds new employees and updates existing ones, matched on Employee ID. Empty cells leave what's already saved. Fill Login ID and Password to create the employee's login in the same upload. Payment Type / Bank Name / Account Number add the salary Bank, MFS or Cash account (Employees -> Payment).",
    module: "employees",
    importLayer: "import_employees",
    fields: [
      EMP,
      { key: "name", label: "Name", type: "text", required: true, aliases: ["employee name", "full name"], example: "Rahim Uddin" },
      { key: "designation", label: "Designation", type: "text", example: "Site Engineer" },
      { key: "department", label: "Department", type: "text", aliases: ["dept"], example: "Engineering", note: "Matched to Admin Panel -> Departments by name" },
      { key: "branch", label: "Branch", type: "text", example: "Head Office", note: "Matched to Admin Panel -> Branches by name" },
      { key: "email", label: "Email", type: "text", aliases: ["office email", "work email"], example: "rahim@company.com" },
      { key: "phone", label: "Phone", type: "text", aliases: ["phone no"], example: "01711000000" },
      { key: "extension_no", label: "Extension No", type: "text", aliases: ["extension", "ext", "ext no", "extension number", "pabx"], example: "105", note: "Office desk phone extension; several: 105, 210" },
      { key: "mobile", label: "Mobile", type: "text", aliases: ["mobile no"] },
      { key: "personal_email", label: "Personal Email", type: "text" },
      { key: "joining_date", label: "Joining Date", type: "date", aliases: ["date of joining", "doj"], example: "2024-01-15" },
      { key: "gender", label: "Gender", type: "text", example: "Male" },
      { key: "date_of_birth", label: "Date of Birth", type: "date", aliases: ["dob", "birth date"], example: "1990-05-20" },
      { key: "blood_group", label: "Blood Group", type: "text", example: "B+" },
      { key: "nid_ssn", label: "NID", type: "text", aliases: ["nid no", "national id"] },
      { key: "nationality", label: "Nationality", type: "text" },
      { key: "religion", label: "Religion", type: "text" },
      { key: "marital_status", label: "Marital Status", type: "text" },
      { key: "job_status", label: "Job Status", type: "text", example: "Active" },
      { key: "employment_category", label: "Employment Category", type: "text" },
      { key: "job_base", label: "Job Base", type: "text", example: "Permanent", note: "Permanent, Probation, Contractual or Intern" },
      { key: "division", label: "Division", type: "text" },
      { key: "unit", label: "Unit", type: "text" },
      { key: "present_address", label: "Present Address", type: "text" },
      { key: "permanent_address", label: "Permanent Address", type: "text" },
      { key: "zk_device_pin", label: "Device PIN", type: "text", aliases: ["attendance pin", "zk pin", "machine id"], note: "Office attendance device PIN" },
      { key: "is_active", label: "Active", type: "yesno", example: "Yes", note: "Yes / No" },
      {
        key: "login_id",
        label: "Login ID",
        type: "text",
        aliases: ["user name", "username", "user id", "login", "login email"],
        example: "rahim",
        note: "They sign in with their Employee ID; an email here signs in too. Blank with a Password = Employee ID only. Creates their login (role User) with the default Access Template; skipped if they already have one"
      },
      { key: "login_password", label: "Password", type: "text", aliases: ["pass", "login password"], example: "1234", note: "Any password" },
      {
        key: "payment_type",
        label: "Payment Type",
        type: "text",
        aliases: ["salary payment type", "payment method", "pay by"],
        example: "Bank",
        note: "Bank / MFS / Cash — how salary is paid (Employees -> Payment). Empty with an Account Number: Bank (MFS if a Provider is given)"
      },
      { key: "payment_bank_name", label: "Bank Name", type: "text", aliases: ["payment bank", "salary bank"], example: "Dutch-Bangla Bank" },
      { key: "payment_branch_name", label: "Bank Branch", type: "text", aliases: ["bank branch name", "payment branch"], example: "Gulshan Branch" },
      { key: "payment_provider", label: "MFS Provider", type: "text", aliases: ["mfs", "wallet provider"], example: "bKash" },
      {
        key: "payment_account_number",
        label: "Account Number",
        type: "text",
        aliases: ["bank account", "bank account number", "account no", "account", "wallet number", "mfs number"],
        example: "1234567890123",
        note: "Bank account number, or the MFS wallet number. Not needed for Cash"
      },
      { key: "payment_percentage", label: "Payment %", type: "number", aliases: ["payment percent", "share %", "percentage"], example: 100, note: "Share of net salary paid here (default 100). An account the employee already has is skipped" }
    ]
  },
  {
    key: "leave",
    title: "Leave History",
    description: "Past leave per employee. Approved / Pending leave in the current leave year is taken off the balance; older leave isn't. HR's Leave Summary Report sheet (one block per employee) can be uploaded as it is.",
    module: "leave_applications",
    importLayer: "import_leave",
    fields: [
      EMP,
      { key: "leave_type", label: "Leave Type", type: "text", required: true, aliases: ["type"], example: "Casual", note: "Casual / Sick / Without Pay, or a Leave Category name" },
      { key: "from_date", label: "From Date", type: "date", required: true, aliases: ["start date", "from"], example: "2026-08-10" },
      { key: "to_date", label: "To Date", type: "date", required: true, aliases: ["end date", "to"], example: "2026-08-11" },
      { key: "days", label: "Days", type: "number", aliases: ["day count", "total days"], example: 2, note: "Left empty: counted from the dates" },
      { key: "half_day", label: "Half Day", type: "yesno", note: "Yes / No" },
      { key: "status", label: "Status", type: "text", example: "Approved", note: "Approved / Pending / Rejected (default Approved)" },
      { key: "apply_date", label: "Apply Date", type: "date", aliases: ["applied on"] },
      { key: "purpose", label: "Purpose", type: "text", aliases: ["reason", "remarks"], example: "Family program" }
    ]
  },
  {
    key: "movement_claims",
    title: "Check In/Out History",
    description:
      "Past check in/out records (check in / check out for official movement). The \"Multiple Check In/Out Details Report\" sheet can be uploaded as it is — each Check In is paired with the same person's next Check Out. A row with only a Check In, only a Check Out, or neither is still imported (the remarks say which was missing) — only a row with no date, or whose person has no login, is refused.",
    module: "claims",
    importLayer: "import_movement_claims",
    fields: [
      EMP,
      { key: "date", label: "Date", type: "date", required: true, example: "2026-08-12" },
      { key: "check_in", label: "Check In", type: "time", aliases: ["in time", "start time"], example: "10:15" },
      { key: "check_out", label: "Check Out", type: "time", aliases: ["out time", "end time"], example: "13:40" },
      { key: "check_out_date", label: "Check Out Date", type: "date", aliases: ["out date"], note: "Only when the Check Out was on a later day" },
      { key: "purpose", label: "Purpose", type: "text", aliases: ["visited company"], example: "Site visit - Mirpur", note: "Empty = \"Movement\"" },
      { key: "distance_km", label: "Distance (km)", type: "number", aliases: ["distance", "km"], example: 12.5 },
      { key: "remarks", label: "Remarks", type: "text", aliases: ["check in remarks"] },
      { key: "location", label: "Location (Latitude, Longitude)", type: "text", aliases: ["location", "coordinates", "latlng", "lat lng", "check in location"], example: "23.7196951, 90.4238284", note: "Shown on the map; used for Check In and, if the row has a Check Out, for Check Out too (unless Check Out Location is given)" },
      { key: "check_out_location", label: "Check Out Location", type: "text", aliases: ["check out coordinates"], note: "Latitude, Longitude - only when different from Location" },
      { key: "check_in_place", label: "Check In Address", type: "text", aliases: ["check in place"] },
      { key: "check_out_remarks", label: "Check Out Remarks", type: "text" },
      { key: "check_out_place", label: "Check Out Address", type: "text", aliases: ["check out place"] }
    ]
  },
  {
    key: "bill_claims",
    title: "Bill Claim History",
    description: "Past Bill Claims with their amounts and status — or the \"Claim Report\" exactly as it comes.",
    module: "bill_claim",
    importLayer: "import_bill_claims",
    fields: [
      EMP,
      { key: "claim_no", label: "Claim No.", type: "text", aliases: ["claim no", "claim number"], example: "087703", note: "Same Claim No. again is skipped" },
      { key: "claim_date", label: "Claim Date", type: "date", required: true, aliases: ["date", "bill date"], example: "2026-08-31", note: "The day of the bill" },
      { key: "created_date", label: "Created Date", type: "date", aliases: ["submitted date", "submission date"], example: "2026-09-02", note: "The day it was filed; empty = Claim Date" },
      { key: "from_date", label: "Bills From", type: "date", aliases: ["from date", "period from"], example: "2026-08-01" },
      { key: "to_date", label: "Bills To", type: "date", aliases: ["to date", "period to"], example: "2026-08-31" },
      { key: "category", label: "Category", type: "text", aliases: ["categories", "claim category"], example: "Transport" },
      { key: "amount", label: "Amount", type: "number", required: true, aliases: ["claim amount"], example: 1850 },
      { key: "approved_amount", label: "Approved Amount", type: "number", example: 1800 },
      { key: "disbursed_amount", label: "Disbursed Amount", type: "number", aliases: ["sanctioned / disbursed amount", "sanctioned amount", "paid amount"], example: 1800 },
      { key: "description", label: "Description", type: "text", aliases: ["details", "remarks"] },
      { key: "status", label: "Status", type: "text", example: "Approved", note: "Approved / Disbursed / Pending / Rejected (default Approved)" }
    ]
  },
  {
    key: "remote_attendance",
    title: "Check In / Check Out",
    description: "Remote Attendance (project site) check in and check out times.",
    module: "attendance",
    importLayer: "import_attendance",
    fields: [
      EMP,
      { key: "date", label: "Date", type: "date", required: true, example: "2026-09-01" },
      { key: "check_in", label: "Check In", type: "time", required: true, aliases: ["in time", "in"], example: "09:05" },
      { key: "check_out", label: "Check Out", type: "time", aliases: ["out time", "out"], example: "18:10" },
      { key: "project", label: "Project", type: "text", aliases: ["project name", "site"], example: "Credence Tower", note: "Left empty: the employee's assigned Attendance Project" },
      { key: "remarks", label: "Remarks", type: "text" }
    ]
  },
  {
    key: "salary",
    title: "Salary Structure",
    description:
      "Each employee's monthly salary from an effective date. Fill only Gross, or split it into Basic, House Rent, Medical, Conveyance and Other — then Gross is their total. Earlier salaries stay on file.",
    module: "payroll",
    layer: "salary_bulk_upload",
    fields: [
      EMP,
      { key: "effective_date", label: "Effective Date", type: "date", required: true, aliases: ["effective from", "from date", "with effect from", "w.e.f"], example: "2026-10-01" },
      { key: "gross_salary", label: "Gross Salary", type: "number", aliases: ["gross", "total salary", "monthly salary", "salary"], example: 45000, note: "Alone: the whole salary. With the parts below: must equal their total (or leave it empty)" },
      { key: "basic_salary", label: "Basic", type: "number", aliases: ["basic salary"], note: "Optional split — when any part is filled, Basic is required" },
      { key: "house_rent", label: "House Rent", type: "number", aliases: ["house rent allowance", "hra"] },
      { key: "medical_allowance", label: "Medical", type: "number", aliases: ["medical allowance"] },
      { key: "conveyance_allowance", label: "Conveyance", type: "number", aliases: ["conveyance allowance", "transport allowance"] },
      { key: "other_allowance", label: "Other Allowance", type: "number", aliases: ["other", "others"] },
      { key: "tax_deduction", label: "Tax (monthly)", type: "number", aliases: ["tax", "income tax"] },
      { key: "pf_deduction", label: "PF (monthly)", type: "number", aliases: ["pf", "provident fund"] }
    ]
  },
  {
    key: "payment_accounts",
    title: "Payment Accounts",
    description:
      "Each employee's salary Bank / MFS / Cash accounts — one row per account, with the share of net salary paid into it. Add keeps the accounts on file; Replace turns Off the ones the sheet doesn't list.",
    module: "employees",
    importLayer: "import_payment_accounts",
    modes: true,
    fields: [
      EMP,
      { key: "account_type", label: "Type", type: "text", required: true, aliases: ["account type", "payment type", "payment method", "pay by"], example: "Bank", note: "Bank, MFS or Cash" },
      { key: "bank_name", label: "Bank Name", type: "text", aliases: ["bank"], example: "Dutch-Bangla Bank", note: "Bank only" },
      { key: "branch_name", label: "Branch", type: "text", aliases: ["bank branch", "branch name"], example: "Gulshan", note: "Bank only" },
      { key: "routing_number", label: "Routing Number", type: "text", aliases: ["routing", "routing no", "routing no."], example: "090261725", note: "Bank only, 9 digits" },
      { key: "provider", label: "MFS Provider", type: "text", aliases: ["mfs", "wallet", "provider", "wallet provider"], example: "bKash", note: "MFS only: bKash, Nagad, Rocket…" },
      { key: "account_number", label: "Account Number", type: "text", aliases: ["account no", "a/c no", "ac no", "account no.", "wallet number", "mobile number", "mfs number"], example: "1051100012345", note: "Wallet number for MFS; empty for Cash" },
      { key: "account_name", label: "Account Name", type: "text", aliases: ["account holder", "holder name", "name on account", "account holder name"], example: "Rahim Uddin", note: "Name the account is held in" },
      { key: "percentage", label: "Percentage", type: "number", aliases: ["%", "payment %", "share %", "percent", "share"], example: 70, note: "Share of net salary. Empty = 100 when it is the employee's only row. An employee's accounts can't total more than 100" },
      { key: "account_label", label: "Label", type: "text", aliases: ["account label"], note: "Optional; empty = the bank / MFS name" }
    ]
  },
  {
    key: "office_attendance",
    title: "Attendance (Office In / Out)",
    description: "Daily office In and Out times, counted like device punches in every attendance report and payroll.",
    module: "office_attendance",
    importLayer: "import_office_attendance",
    fields: [
      EMP,
      { key: "date", label: "Date", type: "date", required: true, example: "2026-09-01" },
      { key: "in_time", label: "In Time", type: "time", aliases: ["check in", "in"], example: "09:02" },
      { key: "out_time", label: "Out Time", type: "time", aliases: ["check out", "out"], example: "18:05" }
    ]
  }
];

const MAX_ROWS = 5000;
const IMPORT_DEVICE_NAME = "Imported attendance (Excel)";
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const str = (v: any) => (v === undefined || v === null ? "" : String(v).trim());
const pad = (n: number) => String(n).padStart(2, "0");
const validDate = (y: number, m: number, d: number) => {
  if (!(y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : null;
};

// 2026-09-01, 2026/9/1, 01/09/2026, 1-9-2026 (day first, as written in
// Bangladesh), 1-Sep-2026, 1 Sep 2026, Sep 1, 2026 — with or without a time after.
export function parseDate(v: any): string | null {
  const s = str(v).replace(/,/g, " ").replace(/\s+/g, " ");
  if (!s) return null;
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return validDate(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  if (m) return validDate(+m[3], +m[2], +m[1]);
  m = s.match(/^(\d{1,2})[-\s]([A-Za-z]{3,})[-\s](\d{4})/);
  if (m && MONTHS.includes(m[2].slice(0, 3).toLowerCase())) return validDate(+m[3], MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, +m[1]);
  m = s.match(/^([A-Za-z]{3,})\s(\d{1,2})\s(\d{4})/);
  if (m && MONTHS.includes(m[1].slice(0, 3).toLowerCase())) return validDate(+m[3], MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, +m[2]);
  return null;
}

// 9:05, 09:05:30, 9.05, 6:10 PM, 1810 — or the time part of a date-time.
export function parseTime(v: any): string | null {
  let s = str(v).toUpperCase();
  if (!s) return null;
  const dt = s.match(/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}[ T](.+)$/) || s.match(/\d{1,2}[-/.]\d{1,2}[-/.]\d{4}[ T](.+)$/);
  if (dt) s = dt[1].trim();
  let m = s.match(/^(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*(AM|PM)?$/);
  if (!m) {
    const compact = s.match(/^(\d{3,4})\s*(AM|PM)?$/);
    if (compact) m = [s, compact[1].slice(0, -2), compact[1].slice(-2), undefined as any, compact[2]] as any;
  }
  if (!m) return null;
  let h = +m[1];
  const min = +m[2];
  const sec = m[3] ? +m[3] : 0;
  if (m[4] === "PM" && h < 12) h += 12;
  if (m[4] === "AM" && h === 12) h = 0;
  if (h > 23 || min > 59 || sec > 59) return null;
  return `${pad(h)}:${pad(min)}:${pad(sec)}`;
}

const parseNumber = (v: any): number | null => {
  const s = str(v).replace(/[,৳\s]|tk\.?/gi, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
};
const parseYesNo = (v: any): boolean | null => {
  const s = str(v).toLowerCase();
  if (!s) return null;
  if (["yes", "y", "true", "1", "active", "হ্যাঁ"].includes(s)) return true;
  if (["no", "n", "false", "0", "inactive", "না"].includes(s)) return false;
  return null;
};
const parseStatus = (v: any): "approved" | "pending" | "rejected" | null => {
  const s = str(v).toLowerCase();
  if (!s || s.startsWith("approv") || s === "paid" || s === "done") return "approved";
  if (s.startsWith("pend")) return "pending";
  if (s.startsWith("reject") || s === "declined") return "rejected";
  return null;
};
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000) + 1;

interface RowResult {
  row: number;
  status: "create" | "update" | "skip" | "error";
  message: string;
  employee?: string;
}

// leave_applications.remarks on imported leave: whether the import has
// already taken it off the balance.
const IMPORTED = "Imported from Excel";
const IMPORTED_DEDUCTED = "Imported from Excel (balance deducted)";

// Attendance imports need a written reason; every real import (not a check)
// is kept in data_import_runs: who, when, which file, the reason, the counts
// and each row's result — HR Data Import -> Import history.
export const REASON_KINDS = new Set(["remote_attendance", "office_attendance"]);
const MAX_LOGGED_ROWS = 5000;

export async function ensureDataImportLogSchema(dbPool: any): Promise<void> {
  try {
    await dbPool.query(
      `CREATE TABLE IF NOT EXISTS data_import_runs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        company_id INT NOT NULL DEFAULT 1,
        kind VARCHAR(40) NOT NULL,
        kind_title VARCHAR(100) NULL,
        file_name VARCHAR(255) NULL,
        reason VARCHAR(1000) NULL,
        total INT NOT NULL DEFAULT 0,
        created INT NOT NULL DEFAULT 0,
        updated INT NOT NULL DEFAULT 0,
        skipped INT NOT NULL DEFAULT 0,
        errors INT NOT NULL DEFAULT 0,
        results MEDIUMTEXT NULL,
        imported_by INT NULL,
        imported_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_data_import_runs_kind (company_id, kind, imported_at)
      )`
    );
    // Add / Replace (Payment Accounts); empty for the other kinds.
    await dbPool.query("ALTER TABLE data_import_runs ADD COLUMN mode VARCHAR(10) NULL").catch(() => {});
  } catch (err: any) {
    console.warn("⚠️ Could not ensure data_import_runs: " + err.message);
  }
}

// ---- Payment Accounts import helpers ------------------------------------
type PayAcc = { type: "bank" | "mfs" | "cash"; label: string; bank: string | null; branch: string | null; routing: string | null; provider: string | null; number: string; name: string | null; pct: number | null };
type PayGroup = { rows: { acc?: PayAcc; error?: string; n: number }[]; bad: string | null; existing: any[]; done: number; changed: boolean; total: number; offText: string[] };
const MFS_NAMES: Record<string, string> = { bkash: "bKash", nagad: "Nagad", rocket: "Rocket", upay: "Upay", surecash: "SureCash", tap: "Tap", mcash: "mCash" };
// One account = its type and number (Cash has no number: one Cash per employee).
const payKey = (type: string, number: any) => `${type}|${String(number || "").replace(/\s+/g, "")}`;
const payShort = (a: any) => {
  const kind = a.account_type === "mfs" ? "MFS" : a.account_type === "cash" ? "Cash" : "Bank";
  const where = a.bank_name || a.provider || "";
  return `${kind}${where ? ` ${where}` : ""}${a.account_number ? ` ${a.account_number}` : ""}`;
};
// Same wording as the Payment tab's change log (EmployeeRoutes.ts paymentAccountText).
const payText = (r: any): string | null => {
  if (!r) return null;
  const type = r.account_type === "mfs" ? "MFS" : r.account_type === "cash" ? "Cash" : "Bank";
  const where = [r.bank_name || r.provider, r.branch_name].filter(Boolean).join(", ");
  const extra = [r.routing_number ? `routing ${r.routing_number}` : "", r.account_name ? `name ${r.account_name}` : ""].filter(Boolean).join(", ");
  const tail = Number(r.is_active ?? 1) ? "" : " (inactive)";
  return `${type} "${r.account_label || ""}"${where ? ` ${where}` : ""}${r.account_number ? ` ${r.account_number}` : ""}${extra ? ` (${extra})` : ""} — ${Number(r.percentage)}%${tail}`;
};
// Reads one Payment Accounts row without touching the database.
function parsePayAcc(v: any): PayAcc {
  const bad = (m: string): never => {
    throw new Error(m);
  };
  const t = norm(str(v.account_type));
  let type: PayAcc["type"] | null = null;
  if (["bank", "banktransfer", "banking", "bankaccount"].includes(t)) type = "bank";
  else if (["mfs", "mobile", "mobilebanking", "wallet", ...Object.keys(MFS_NAMES)].includes(t)) type = "mfs";
  else if (["cash", "cashpayment", "handcash"].includes(t)) type = "cash";
  if (!type) return bad(`Type "${str(v.account_type)}" — write Bank, MFS or Cash.`);
  const provider = type === "mfs" ? str(v.provider).slice(0, 50) || MFS_NAMES[t] || "" : "";
  let number = type === "cash" ? "" : str(v.account_number).replace(/\s+/g, "").slice(0, 100);
  if (type === "mfs") number = number.replace(/[-+]/g, "").replace(/^880/, "0").replace(/^88(?=01)/, "");
  if (type !== "cash" && !number) bad(type === "mfs" ? "MFS needs the wallet number in Account Number." : "Bank needs the Account Number.");
  // Excel drops a phone number's leading 0 (1711000000 -> 01711000000).
  if (type === "mfs" && /^1[3-9]\d{8}$/.test(number)) number = "0" + number;
  if (type === "mfs" && !/^01[3-9]\d{8}$/.test(number)) bad(`MFS number "${str(v.account_number)}" must be 11 digits starting 01.`);
  let routing = type === "bank" ? str(v.routing_number).replace(/\s+/g, "") : "";
  if (/^\d{8}$/.test(routing)) routing = "0" + routing; // Excel dropped the leading 0
  if (routing && !/^\d{9}$/.test(routing)) bad(`Routing Number "${str(v.routing_number)}" must be 9 digits.`);
  let pct: number | null = null;
  if (str(v.percentage)) {
    const p = parseNumber(str(v.percentage).replace(/%/g, ""));
    if (p === null || !Number.isFinite(p) || p <= 0 || p > 100) bad(`Percentage "${str(v.percentage)}" must be more than 0 and at most 100.`);
    pct = Math.round(Number(p) * 100) / 100;
  }
  const bank = type === "bank" ? str(v.bank_name).slice(0, 150) || null : null;
  return {
    type,
    label: str(v.account_label).slice(0, 100) || (type === "bank" ? bank || "Bank" : type === "mfs" ? provider || "MFS" : "Cash"),
    bank,
    branch: type === "bank" ? str(v.branch_name).slice(0, 150) || null : null,
    routing: routing || null,
    provider: provider || null,
    number,
    name: type === "cash" ? null : str(v.account_name).slice(0, 150) || null,
    pct
  };
}

export function registerDataImportRoutes(app: Express, deps: DataImportDeps) {
  const { authenticateToken, requireAdmin, queryDB, getAdminModules, hasModuleLayer, today, adjustLeaveTypeBalance, ensureDefaultLeaveBalances } = deps;

  const allowedKinds = async (user: any) => {
    if (user?.role === "superadmin") return IMPORT_KINDS;
    const mods = await getAdminModules(Number(user.id)).catch(() => [] as string[]);
    const out: Kind[] = [];
    for (const k of IMPORT_KINDS) {
      if (!mods.includes(k.module)) continue;
      if (k.layer && !(await hasModuleLayer(user, k.module, k.layer).catch(() => false))) continue;
      // Separate import permission: Module Access -> HR Data Import -> that
      // kind's tick. Having the data's own module is not enough.
      if (k.importLayer && !(mods.includes("data_import") && (await hasModuleLayer(user, "data_import", k.importLayer).catch(() => false)))) continue;
      out.push(k);
    }
    return out;
  };

  app.get("/api/data-import/kinds", authenticateToken, requireAdmin, async (req: any, res) => {
    try {
      res.json({ max_rows: MAX_ROWS, kinds: await allowedKinds(req.user) });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || String(err) });
    }
  });

  app.post("/api/data-import/:kind", authenticateToken, requireAdmin, async (req: any, res) => {
    try {
      const kind = (await allowedKinds(req.user)).find((k) => k.key === req.params.kind);
      if (!kind) return res.status(403).json({ error: "You don't have access to this import." });
      const rows: any[] = Array.isArray(req.body?.rows) ? req.body.rows : [];
      if (rows.length === 0) return res.status(400).json({ error: "The sheet has no rows." });
      if (rows.length > MAX_ROWS) return res.status(400).json({ error: `At most ${MAX_ROWS} rows at a time — split the sheet.` });
      const dryRun = req.body?.dry_run !== false;
      const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 1000) : "";
      const fileName = typeof req.body?.file_name === "string" ? req.body.file_name.trim().slice(0, 255) : "";
      if (!dryRun && REASON_KINDS.has(kind.key) && !reason) return res.status(400).json({ error: "Write the reason for this attendance import." });
      let mode: "add" | "replace" | null = null;
      if (kind.modes) {
        if (req.body?.mode !== "add" && req.body?.mode !== "replace") return res.status(400).json({ error: "Choose Add or Replace." });
        mode = req.body.mode;
      }
      const results = await runImport(kind, rows, dryRun, req.user, reason, mode);
      if (!dryRun && kind.key === "employees") clearEmployeeDirectoryCache();
      const count = (s: string) => results.filter((r) => r.status === s).length;
      const summary = { total: results.length, create: count("create"), update: count("update"), skip: count("skip"), error: count("error") };
      let runId: number | null = null;
      if (!dryRun) {
        const r: any = await queryDB(
          `INSERT INTO data_import_runs (company_id, kind, kind_title, file_name, reason, mode, total, created, updated, skipped, errors, results, imported_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [activeCompanyId(), kind.key, kind.title, fileName || null, reason || null, mode, summary.total, summary.create, summary.update, summary.skip, summary.error, JSON.stringify(results.slice(0, MAX_LOGGED_ROWS)), Number(req.user.id) || null]
        ).catch((e: any) => {
          console.warn("⚠️ Could not log the import: " + e.message);
          return null;
        });
        runId = r?.insertId ? Number(r.insertId) : null;
      }
      res.json({ dry_run: dryRun, summary, results, run_id: runId });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || String(err) });
    }
  });

  // Import history: the runs of the imports this account may do.
  app.get("/api/data-import/runs", authenticateToken, requireAdmin, async (req: any, res) => {
    try {
      const kinds = (await allowedKinds(req.user)).map((k) => k.key);
      const want = String(req.query.kind || "");
      const list = want ? kinds.filter((k) => k === want) : kinds;
      if (!list.length) return res.json([]);
      const rows: any[] =
        (await queryDB(
          `SELECT r.id, r.kind, r.kind_title, r.file_name, r.reason, r.mode, r.total, r.created, r.updated, r.skipped, r.errors, r.imported_at, u.name AS imported_by_name
             FROM data_import_runs r LEFT JOIN users u ON u.id = r.imported_by
            WHERE r.company_id = ? AND r.kind IN (${list.map(() => "?").join(",")})
            ORDER BY r.id DESC LIMIT 200`,
          [activeCompanyId(), ...list]
        ).catch(() => [])) || [];
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || String(err) });
    }
  });

  app.get("/api/data-import/runs/:id(\\d+)", authenticateToken, requireAdmin, async (req: any, res) => {
    try {
      const r: any = ((await queryDB("SELECT r.*, u.name AS imported_by_name FROM data_import_runs r LEFT JOIN users u ON u.id = r.imported_by WHERE r.id = ? AND r.company_id = ?", [Number(req.params.id), activeCompanyId()])) as any[])[0];
      if (!r) return res.status(404).json({ error: "Import not found." });
      if (!(await allowedKinds(req.user)).some((k) => k.key === r.kind)) return res.status(403).json({ error: "You don't have access to this import." });
      let results: any[] = [];
      try {
        results = JSON.parse(r.results || "[]");
      } catch {
        results = [];
      }
      res.json({ ...r, results });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || String(err) });
    }
  });

  // Payment Accounts: the active accounts now on file, as import rows — to
  // download, fix and upload again (Replace). Same permission as the import.
  app.get("/api/data-import/payment_accounts/current", authenticateToken, requireAdmin, async (req: any, res) => {
    try {
      if (!(await allowedKinds(req.user)).some((k) => k.key === "payment_accounts")) return res.status(403).json({ error: "You don't have access to this import." });
      const rows: any[] =
        (await queryDB(
          `SELECT e.employee_id AS code, e.name, a.account_type, a.bank_name, a.branch_name, a.routing_number, a.provider, a.account_number, a.account_name, a.percentage, a.account_label
             FROM employee_payment_accounts a JOIN all_employees e ON e.id = a.employee_id
            WHERE a.is_active = 1
            ORDER BY e.employee_id, a.sort_order, a.id`
        ).catch(() => [])) || [];
      res.json(
        rows.map((r) => ({
          employee_id: r.code || "",
          employee_name: r.name || "",
          account_type: r.account_type === "mfs" ? "MFS" : r.account_type === "cash" ? "Cash" : "Bank",
          bank_name: r.bank_name || "",
          branch_name: r.branch_name || "",
          routing_number: r.routing_number || "",
          provider: r.provider || "",
          account_number: r.account_number || "",
          account_name: r.account_name || "",
          percentage: Number(r.percentage),
          account_label: r.account_label || ""
        }))
      );
    } catch (err: any) {
      res.status(500).json({ error: err?.message || String(err) });
    }
  });

  // ---------------------------------------------------------------------

  async function runImport(kind: Kind, rawRows: any[], dryRun: boolean, user: any, reason = "", mode: "add" | "replace" | null = null): Promise<RowResult[]> {
    // Employees of the company being worked in, by Employee ID.
    const employees: any[] = (await queryDB("SELECT * FROM all_employees")) || [];
    const byCode = new Map<string, any>();
    for (const e of employees) if (str(e.employee_id)) byCode.set(str(e.employee_id).toLowerCase(), e);

    const rows = rawRows.map((r, i) => ({ n: Number(r?.__row) || i + 2, v: r || {} }));
    const out: RowResult[] = [];
    const ctx: Ctx = { dryRun, user, byCode, employees, reason, mode, rows };
    const handler = HANDLERS[kind.key];
    const prepared = handler.prepare ? await handler.prepare(ctx) : {};
    for (const { n, v } of rows) {
      const missing = kind.fields.filter((f) => f.required && !str(v[f.key])).map((f) => f.label);
      if (missing.length) {
        out.push({ row: n, status: "error", message: `Missing ${missing.join(", ")}.`, employee: str(v.employee_id) || undefined });
        continue;
      }
      try {
        out.push({ row: n, ...(await handler.row(v, ctx, prepared)) });
      } catch (err: any) {
        out.push({ row: n, status: "error", message: err?.message || String(err), employee: str(v.employee_id) || undefined });
      }
    }
    return out;
  }

  type Ctx = { dryRun: boolean; user: any; byCode: Map<string, any>; employees: any[]; reason?: string; mode?: "add" | "replace" | null; rows?: { n: number; v: any }[] };
  type Handler = {
    prepare?: (ctx: Ctx) => Promise<any>;
    row: (v: any, ctx: Ctx, prep: any) => Promise<Omit<RowResult, "row">>;
  };
  const fail = (message: string): never => {
    throw new Error(message);
  };
  const empOf = (v: any, ctx: Ctx) => {
    const e = ctx.byCode.get(str(v.employee_id).toLowerCase());
    if (!e) fail(`No employee with ID ${str(v.employee_id)} in this company — import Employee Details first.`);
    return e;
  };
  const loginOf = (v: any, ctx: Ctx) => {
    const e = empOf(v, ctx);
    if (!e.user_id) fail(`${e.name} has no login account — this record belongs to a login (Admin Panel -> Users).`);
    return { emp: e, userId: Number(e.user_id) };
  };
  const dateOf = (v: any, key: string, label: string, required = true) => {
    if (!str(v[key])) return required ? fail(`${label} is empty.`) : null;
    return parseDate(v[key]) || fail(`${label} "${str(v[key])}" isn't a date — use YYYY-MM-DD or DD/MM/YYYY.`);
  };
  const timeOf = (v: any, key: string, label: string) => {
    if (!str(v[key])) return null;
    return parseTime(v[key]) || fail(`${label} "${str(v[key])}" isn't a time — use HH:MM (e.g. 09:05 or 6:10 PM).`);
  };

  const HANDLERS: Record<string, Handler> = {
    // ---- Employee details ----------------------------------------------
    employees: {
      prepare: async (ctx) => {
        const departments: any[] = (await queryDB("SELECT id, name FROM departments").catch(() => [])) || [];
        const branches: any[] = (await queryDB("SELECT id, branch_name FROM branches").catch(() => [])) || [];
        const pins: any[] = (await queryDB("SELECT id, name, employee_id, zk_device_pin FROM all_employees WHERE zk_device_pin IS NOT NULL").catch(() => [])) || [];
        // Every existing login — emails and usernames are unique system-wide.
        const logins: any[] = (await queryDB("/*unscoped*/ SELECT email, username FROM users").catch(() => [])) || [];
        const takenLogins = new Set<string>();
        for (const l of logins) {
          if (l.email) takenLogins.add(String(l.email).toLowerCase());
          if (l.username) takenLogins.add(String(l.username).toLowerCase());
        }
        // New logins get the company's default Access Template (Admin Panel ->
        // Users -> Access Templates) — only when the importer may grant
        // access themself (Superadmin, or "Can grant module access"), the
        // same rule the Module Access switches follow.
        let canGrant = ctx.user?.role === "superadmin";
        if (!canGrant && ctx.user?.id) {
          const me: any[] = (await queryDB("SELECT can_grant_module_access FROM users WHERE id = ?", [ctx.user.id]).catch(() => [])) || [];
          canGrant = Number(me[0]?.can_grant_module_access || 0) === 1;
        }
        const defaultTemplate = canGrant ? await ensureDefaultAccessTemplate(queryDB).catch(() => null) : null;
        // Salary payment accounts already on file (Employees -> Payment), by employee.
        // Logins with no employee record (their employee was deleted, the
        // login kept): an employee imported again under that Employee ID —
        // which is that login's Login ID — is linked back to it instead of
        // failing "already the Login ID of …".
        const linkedUserIds = new Set<number>(
          (((await queryDB("/*unscoped*/ SELECT user_id FROM all_employees WHERE user_id IS NOT NULL").catch(() => [])) || []) as any[]).map((r) => Number(r.user_id))
        );
        const orphanLogins = new Map<string, { id: number; name: string }>();
        // Only ordinary accounts of this group: an Admin's or the Superadmin's
        // login is never put under an employee record by an import (that is
        // done by hand in Users), and another group's logins are not reached.
        for (const u of ((await queryDB("/*unscoped*/ SELECT id, name, username, email FROM users WHERE role = 'user' AND group_id = ?", [activeGroupId()]).catch(() => [])) || []) as any[]) {
          if (linkedUserIds.has(Number(u.id))) continue;
          for (const k of [u.username, u.email]) if (k) orphanLogins.set(String(k).trim().toLowerCase(), { id: Number(u.id), name: String(u.name || "") });
        }
        const accountRows: any[] = (await queryDB("SELECT employee_id, account_type, account_number, percentage, is_active FROM employee_payment_accounts").catch(() => [])) || [];
        const accounts = new Map<number, any[]>();
        for (const a of accountRows) accounts.set(Number(a.employee_id), [...(accounts.get(Number(a.employee_id)) || []), a]);
        return {
          defaultTemplate,
          takenLogins,
          dept: new Map(departments.map((d) => [norm(String(d.name)), d])),
          branch: new Map(branches.map((b) => [norm(String(b.branch_name)), b])),
          pinOwner: new Map(pins.map((p) => [String(p.zk_device_pin), p])),
          seenCodes: new Set<string>(),
          orphanLogins,
          claimedUsers: new Set<number>(),
          accounts
        };
      },
      row: async (v, ctx, prep) => {
        const code = str(v.employee_id);
        if (code.length > 50) fail("Employee ID is longer than 50 characters.");
        const codeKey = code.toLowerCase();
        if (prep.seenCodes.has(codeKey)) fail(`Employee ID ${code} appears twice in the sheet.`);
        prep.seenCodes.add(codeKey);
        const existing = ctx.byCode.get(codeKey);
        // The Employee ID is also the Login ID (EmployeeLoginId.ts): a new one
        // can't match another company's employee or another account's login —
        // except the login that is this same person's, left without an
        // employee record (relink below).
        let relink: { id: number; name: string } | null = null;
        // Already imported but not linked to a login, while that person's old
        // login (Login ID = this Employee ID) is still there: link it now.
        let relinkExisting: { id: number; name: string } | null = null;
        if (existing && !existing.user_id && code) {
          const orphan = prep.orphanLogins.get(codeKey);
          if (orphan && !prep.claimedUsers.has(orphan.id)) {
            relinkExisting = orphan;
            prep.claimedUsers.add(orphan.id);
          }
        }
        if (!existing && code) {
          const orphan = prep.orphanLogins.get(codeKey);
          // Employee ID = Login ID: the same ID is the same person, whatever the name says.
          if (orphan && !prep.claimedUsers.has(orphan.id)) {
            relink = orphan;
            prep.claimedUsers.add(orphan.id);
          }
          const clash = await employeeIdConflict(queryDB, code, relink ? { userId: relink.id } : {});
          if (clash) fail(clash);
        }
        const set: Record<string, any> = { name: str(v.name) };
        const notes: string[] = [];
        const textKeys = [
          "designation", "email", "phone", "extension_no", "mobile", "personal_email", "gender", "blood_group", "nid_ssn", "nationality",
          "religion", "marital_status", "job_status", "employment_category", "job_base", "division", "unit", "present_address", "permanent_address"
        ];
        // Column sizes on employees (schemaMigrations.ts) — a longer value would
        // fail the whole row on Import even though the preview passed.
        const maxLen: Record<string, number> = { extension_no: 60, gender: 20, blood_group: 10, nid_ssn: 50, nationality: 100, marital_status: 30, religion: 50 };
        for (const k of textKeys) if (str(v[k])) set[k] = str(v[k]).slice(0, k.endsWith("_address") ? 2000 : maxLen[k] || 255);
        // Job Base is the kind of employment (Edit Employee's list), never a
        // place — "Head Office" / "Project" belong in Division / Branch.
        if (set.job_base) {
          const jb = jobBaseOf(set.job_base);
          if (jb) set.job_base = jb;
          else {
            notes.push(`Job Base "${str(v.job_base)}" isn't Permanent, Probation, Contractual or Intern — not changed`);
            delete set.job_base;
          }
        }
        if (set.blood_group) {
          // "B+", "b +ve", "AB(-)", "O positive" -> B+ / AB- / O+; anything else ("Not Defined") is left empty
          const m = String(set.blood_group).toUpperCase().replace(/\s+/g, "").match(/^(AB|A|B|O)\(?(\+|-|\+VE|-VE|POSITIVE|NEGATIVE|POS|NEG)\)?$/);
          if (m) set.blood_group = m[1] + (/^(\+|\+VE|POS)/.test(m[2]) ? "+" : "-");
          else { notes.push(`Blood Group "${str(v.blood_group)}" isn't a blood group — left empty`); delete set.blood_group; }
        }
        for (const [k, label] of [["joining_date", "Joining Date"], ["date_of_birth", "Date of Birth"]] as const) {
          const d = dateOf(v, k, label, false);
          if (d) set[k] = d;
        }
        {
          const bad = employeeFieldProblem(set, today(), existing || null);
          if (bad) fail(bad);
        }
        if (str(v.is_active)) {
          const a = parseYesNo(v.is_active);
          if (a === null) fail(`Active "${str(v.is_active)}" — write Yes or No.`);
          set.is_active = a ? 1 : 0;
        }
        if (str(v.department)) {
          const d = prep.dept.get(norm(str(v.department)));
          set.department = d ? d.name : str(v.department);
          set.department_id = d ? Number(d.id) : null;
          if (!d) notes.push(`Department "${str(v.department)}" isn't in Departments — saved as text`);
        }
        if (str(v.branch)) {
          const b = prep.branch.get(norm(str(v.branch)));
          set.branch = b ? b.branch_name : str(v.branch);
          set.branch_id = b ? Number(b.id) : null;
          if (!b) notes.push(`Branch "${str(v.branch)}" isn't in Branches — saved as text`);
        }
        if (str(v.zk_device_pin)) {
          const pin = str(v.zk_device_pin).slice(0, 20);
          const owner = prep.pinOwner.get(pin);
          if (owner && (!existing || Number(owner.id) !== Number(existing.id))) {
            // Say which record has it — often the same person entered twice.
            const sameName = String(owner.name || "").trim().toLowerCase() === String(set.name || "").trim().toLowerCase();
            fail(
              `Device PIN ${pin} already belongs to ${owner.name} (Employee ID ${owner.employee_id || "none"})` +
                (sameName ? " — the same name, so this person is probably in Employees twice. Keep one record (or clear the PIN on the other) and import again." : ".")
            );
          }
          set.zk_device_pin = pin;
          prep.pinOwner.set(pin, { id: existing ? existing.id : -1, name: set.name, employee_id: code });
        }

        // Login ID + Password -> the employee's own login (role User), same as
        // Admin Panel -> Employees -> "Create login". An email signs in as is;
        // anything else is a username, stored the way sign-in reads it (no
        // spaces, lower case).
        let login: { email: string | null; username: string | null; password: string } | null = null;
        // Login ID left blank with a Password: they sign in with the Employee ID.
        const loginId = str(v.login_id) || (str(v.login_password) ? code : "");
        const password = str(v.login_password);
        if (loginId || password) {
          if (!loginId) fail("Password given without a Login ID.");
          if (!password) fail("Login ID given without a Password.");
          const pwBad = passwordProblem(password, { email: loginId });
          if (pwBad) fail(pwBad);
          if (existing?.user_id || relink || relinkExisting) {
            notes.push("Already has a login — Login ID / Password ignored");
          } else {
            const isEmail = loginId.includes("@");
            const id = isEmail ? loginId.toLowerCase().slice(0, 255) : loginId.replace(/\s+/g, "").toLowerCase().slice(0, 100);
            if (prep.takenLogins.has(id)) fail(`Login ID "${id}" is already used by another account.`);
            prep.takenLogins.add(id);
            // The Employee ID becomes their Login ID as well.
            if (code && code.toLowerCase() !== id) {
              if (prep.takenLogins.has(code.toLowerCase())) fail(`Employee ID ${code} is already another account's Login ID.`);
              prep.takenLogins.add(code.toLowerCase());
            }
            login = { email: isEmail ? id : null, username: isEmail ? null : id, password };
            notes.push(code ? `Login ID: ${code}${isEmail ? ` (and ${id})` : ""}` : `Login: ${id}${!isEmail && id !== loginId ? ` (written "${loginId}")` : ""}`);
            notes.push(
              prep.defaultTemplate
                ? `Access: "${prep.defaultTemplate.name}" template`
                : "Access: none given (only the Superadmin or an account that can grant module access gives the default template)"
            );
          }
        }
        // Salary payment account (Bank / MFS / Cash) from the Payment Type..Payment % columns.
        let pay: { type: "bank" | "mfs" | "cash"; label: string; bank: string | null; branch: string | null; provider: string | null; number: string; pct: number } | null = null;
        if (["payment_type", "payment_bank_name", "payment_branch_name", "payment_provider", "payment_account_number", "payment_percentage"].some((k) => str(v[k]))) {
          const t = norm(str(v.payment_type));
          const provider = str(v.payment_provider).slice(0, 50);
          let type: "bank" | "mfs" | "cash" | null = null;
          if (!t) type = provider ? "mfs" : "bank";
          else if (["bank", "banktransfer", "banking"].includes(t)) type = "bank";
          else if (["mfs", "mobile", "mobilebanking", "bkash", "nagad", "rocket", "upay", "surecash", "wallet"].includes(t)) type = "mfs";
          else if (["cash", "cashpayment"].includes(t)) type = "cash";
          if (!type) fail(`Payment Type "${str(v.payment_type)}" — write Bank, MFS or Cash.`);
          const number = type === "cash" ? "" : str(v.payment_account_number).slice(0, 100);
          if (type !== "cash" && !number) fail(type === "mfs" ? "MFS needs the wallet number in Account Number." : "Bank needs the Account Number.");
          const pctRaw = str(v.payment_percentage) ? parseNumber(v.payment_percentage) : 100;
          if (pctRaw === null || !Number.isFinite(pctRaw) || pctRaw <= 0 || pctRaw > 100) fail(`Payment % "${str(v.payment_percentage)}" must be more than 0 and at most 100.`);
          const pct = Math.round(Number(pctRaw) * 100) / 100;
          const bank = type === "bank" ? str(v.payment_bank_name).slice(0, 150) || null : null;
          const mine: any[] = existing ? prep.accounts.get(Number(existing.id)) || [] : [];
          const same = mine.find((a: any) => a.account_type === type && String(a.account_number || "") === number);
          if (same) {
            notes.push(`${type === "cash" ? "Cash" : type === "mfs" ? "MFS" : "Bank"} account already there — not added again`);
          } else {
            const used = mine.filter((a: any) => Number(a.is_active) !== 0).reduce((n: number, a: any) => n + Number(a.percentage || 0), 0);
            if (used + pct > 100.001) fail(`Payment accounts would total ${(used + pct).toFixed(2)}% — can't exceed 100%.`);
            pay = {
              type,
              label: (type === "bank" ? bank : type === "mfs" ? provider : "Cash") || (type === "bank" ? "Bank" : type === "mfs" ? "MFS" : "Cash"),
              bank,
              branch: type === "bank" ? str(v.payment_branch_name).slice(0, 150) || null : null,
              provider: type === "mfs" ? provider || null : null,
              number,
              pct
            };
            notes.push(`${type === "cash" ? "Cash" : type === "mfs" ? "MFS" : "Bank"} payment${number ? " " + number : ""} ${pct}%`);
          }
        }
        const addPayment = async (employeeId: number) => {
          if (!pay) return;
          const have: any[] = prep.accounts.get(employeeId) || [];
          if (!ctx.dryRun) {
            await queryDB(
              `INSERT INTO employee_payment_accounts (employee_id, account_type, account_label, bank_name, branch_name, provider, account_number, percentage, is_active, sort_order)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
              [employeeId, pay.type, pay.label, pay.bank, pay.branch, pay.provider, pay.number, pay.pct, have.length]
            );
            // Same trail as Employees -> Payment tab (EmployeeRoutes.ts).
            const kind = pay.type === "mfs" ? "MFS" : pay.type === "cash" ? "Cash" : "Bank";
            await queryDB("INSERT INTO employee_change_log (employee_id, field_name, old_value, new_value, action_by) VALUES (?, 'payment_account', NULL, ?, ?)", [
              employeeId,
              `${kind} "${pay.label}"${pay.bank || pay.provider ? ` ${pay.bank || pay.provider}` : ""}${pay.number ? ` ${pay.number}` : ""} — ${pay.pct}% (Data Import)`,
              Number(ctx.user?.id) || null
            ]).catch(() => {});
          }
          prep.accounts.set(employeeId, [...have, { account_type: pay.type, account_number: pay.number, percentage: pay.pct, is_active: 1 }]);
        };
        const createLogin = async (employeeId: number) => {
          if (!login || ctx.dryRun) return;
          const hash = await bcrypt.hash(login.password, 10);
          // Signs in with the Employee ID (and the email, if one was given).
          const u = await queryDB("INSERT INTO users (name, email, username, password_hash, role) VALUES (?, ?, ?, ?, 'user')", [
            set.name,
            login.email,
            code || login.username,
            hash
          ]);
          await queryDB("UPDATE all_employees SET user_id = ? WHERE id = ?", [u.insertId, employeeId]);
          if (prep.defaultTemplate) {
            await applyAccessTemplate(queryDB, Number(u.insertId), prep.defaultTemplate, Number(ctx.user.id) || null, activeCompanyId());
          }
        };

        if (existing) {
          if (relinkExisting) {
            if (!ctx.dryRun) await queryDB("UPDATE all_employees SET user_id = ? WHERE id = ? AND user_id IS NULL", [relinkExisting.id, Number(existing.id)]);
            existing.user_id = relinkExisting.id;
            notes.unshift(`Linked to the existing login of ${relinkExisting.name} (Login ID ${code})`);
          }
          const changed = Object.keys(set).filter((k) => str(existing[k]) !== str(set[k]));
          if (changed.length === 0 && !login && !pay && !relinkExisting) return { status: "skip", message: ["Already up to date", ...notes].join(". "), employee: `${set.name} (${code})` };
          if (!ctx.dryRun && changed.length > 0) {
            await recordEmployeeEditHistory(queryDB, {
              employeeId: Number(existing.id),
              before: existing,
              after: { ...existing, ...set },
              trackedFields: changed.filter((k) => !["department", "department_id", "designation"].includes(k)),
              actionBy: Number(ctx.user.id) || null,
              today: today()
            }).catch(() => undefined);
            await queryDB(`UPDATE all_employees SET ${changed.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, [...changed.map((k) => set[k]), Number(existing.id)]);
            await syncDivision(queryDB, { employeeIds: [Number(existing.id)] }).catch(() => {});
            if (changed.includes("job_base")) {
              const leave = leaveChangeText(await jobBaseLeaveChanged({ employeeId: Number(existing.id), before: existing.job_base, after: set.job_base, actorId: Number(ctx.user.id) || null }));
              if (leave) notes.push(leave.replace(/\.$/, ""));
            }
            if (changed.includes("phone")) await linkContactToSim(queryDB, Number(existing.id), Number(ctx.user.id) || null);
            if (changed.includes("extension_no")) await logExtensionChange(queryDB, Number(existing.id), existing.extension_no, set.extension_no, Number(ctx.user.id) || null, "Data Import");
          }
          await createLogin(Number(existing.id));
          await addPayment(Number(existing.id));
          const what = [changed.length ? `Changes: ${changed.join(", ")}` : null, login ? "New login" : null, pay ? "Payment account added" : null].filter(Boolean) as string[];
          if (relinkExisting && !what.length) what.push("Login linked");
          return { status: "update", message: [...what, ...notes].join(". "), employee: `${set.name} (${code})` };
        }
        // New employee with no Device PIN: the Employee ID is the PIN (the
        // one they're enrolled under on the ZKT machine) — unless someone
        // already has it, then it's left empty and the row says so.
        if (!set.zk_device_pin && code && code.length <= 20) {
          const owner = prep.pinOwner.get(code);
          if (owner) notes.push(`Device PIN left empty — ${code} is already ${owner.name}'s`);
          else {
            set.zk_device_pin = code;
            prep.pinOwner.set(code, { id: -1, name: set.name, employee_id: code });
            notes.push(`Device PIN ${code} (the Employee ID)`);
          }
        }
        if (!ctx.dryRun) {
          const cols = ["employee_id", ...Object.keys(set)];
          if (!("is_active" in set)) cols.push("is_active");
          const vals = cols.map((c) => (c === "employee_id" ? code : c === "is_active" && !("is_active" in set) ? 1 : set[c]));
          if (relink) {
            cols.push("user_id");
            vals.push(relink.id);
          }
          const r = await queryDB(`INSERT INTO all_employees (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, vals);
          ctx.byCode.set(codeKey, { id: r.insertId, employee_id: code, ...set, ...(relink ? { user_id: relink.id } : {}) });
          await syncDivision(queryDB, { employeeIds: [Number(r.insertId)] }).catch(() => {});
          if (set.phone) await linkContactToSim(queryDB, Number(r.insertId), Number(ctx.user.id) || null);
          if (set.extension_no) await logExtensionChange(queryDB, Number(r.insertId), null, set.extension_no, Number(ctx.user.id) || null, "Data Import");
          await createLogin(Number(r.insertId));
          await addPayment(Number(r.insertId));
        }
        return {
          status: "create",
          message: [relink ? `New employee — linked to the existing login of ${relink.name} (Login ID ${code})` : login ? "New employee with login" : "New employee", ...notes].join(". "),
          employee: `${set.name} (${code})`
        };
      }
    },

    // ---- Leave history -------------------------------------------------
    leave: {
      prepare: async () => {
        const cats: any[] = (await queryDB("SELECT category_key, label FROM leave_categories").catch(() => [])) || [];
        const existing: any[] =
          (await queryDB("SELECT id, user_id, leave_type, start_date, end_date, day_count, status, remarks FROM leave_applications").catch(() => [])) || [];
        // Start of the current leave year (Leave Manage -> Year Settings, default 1 Jan).
        // Leave from that day on comes off this year's balance; older leave doesn't —
        // its year's balance was already replaced at rollover.
        const ys: any[] = (await queryDB("SELECT start_month_day FROM leave_year_settings WHERE id = ?", [activeGroupId()]).catch(() => [])) || [];
        const md = /^(\d{1,2})-(\d{1,2})$/.exec(String(ys[0]?.start_month_day || "01-01").trim());
        const [sm, sd] = md ? [Number(md[1]), Number(md[2])] : [1, 1];
        const t = today();
        const thisYearStart = `${t.slice(0, 4)}-${String(sm).padStart(2, "0")}-${String(sd).padStart(2, "0")}`;
        const yearStart = t >= thisYearStart ? thisYearStart : `${Number(t.slice(0, 4)) - 1}${thisYearStart.slice(4)}`;
        return { cats, existing, yearStart };
      },
      row: async (v, ctx, prep) => {
        const { emp, userId } = loginOf(v, ctx);
        const t = norm(str(v.leave_type));
        let leaveType: string | null =
          ["casual", "casualleave", "cl"].includes(t)
            ? "casual"
            : ["sick", "sickleave", "sl", "medical", "medicalleave"].includes(t)
            ? "sick"
            : ["withoutpay", "lwp", "leavewithoutpay", "unpaid", "unpaidleave"].includes(t)
            ? "without_pay"
            : null;
        if (!leaveType) {
          const c = prep.cats.find((x: any) => norm(String(x.label)) === t || norm(String(x.category_key)) === t || norm(String(x.label)) === t + "leave");
          if (c) leaveType = c.category_key;
        }
        if (!leaveType) fail(`Leave Type "${str(v.leave_type)}" isn't Casual, Sick, Without Pay or a Leave Category.`);
        const from = dateOf(v, "from_date", "From Date") as string;
        const to = dateOf(v, "to_date", "To Date") as string;
        if (to < from) fail("To Date is before From Date.");
        const half = parseYesNo(v.half_day) === true;
        // Days left blank: counted the way a Leave Application would be — every
        // calendar day, or only working days when this Leave Type's policy
        // leaves weekends and holidays out.
        let days: number | null;
        if (str(v.days)) days = parseNumber(v.days);
        else if (half) days = 0.5;
        else {
          const pol: any[] = (await queryDB("SELECT count_off_days FROM leave_category_policies WHERE category_key = ?", [leaveType]).catch(() => [])) || [];
          const countOff = !pol.length || pol[0].count_off_days == null || !!Number(pol[0].count_off_days);
          days = countOff ? daysBetween(from, to) : (await leaveDayCount(queryDB, Number(userId), from, to, false, false)).dayCount;
          if (!days) fail(`Every day from ${from} to ${to} is a weekend or holiday, so there's no leave to import.`);
        }
        if (days === null || !Number.isFinite(days) || days <= 0 || days > 366) fail(`Days "${str(v.days)}" isn't a valid number of days.`);
        days = Math.round(Number(days) * 2) / 2;
        const status = parseStatus(v.status) || fail(`Status "${str(v.status)}" — write Approved, Pending or Rejected.`);
        const applyDate = (dateOf(v, "apply_date", "Apply Date", false) as string | null) || from;
        const overlap = prep.existing.find(
          (l: any) => Number(l.user_id) === userId && l.status !== "rejected" && String(l.start_date).slice(0, 10) <= to && String(l.end_date).slice(0, 10) >= from
        );
        const who = `${emp.name} (${str(v.employee_id)})`;
        // Approved / Pending leave in the current leave year comes off the
        // balance, like a Leave Application does when it's submitted.
        const deducts = (st: string, start: string) => st !== "rejected" && start >= prep.yearStart;
        const label = (lt: string) =>
          lt === "casual" ? "Casual" : lt === "sick" ? "Sick" : lt === "without_pay" ? "Without Pay" : prep.cats.find((c: any) => c.category_key === lt)?.label || lt;
        if (overlap && status !== "rejected") {
          // Imported earlier, before imports took leave off the balance: take it off now, once.
          const s0 = String(overlap.start_date).slice(0, 10);
          if (overlap.id && overlap.remarks === IMPORTED && deducts(String(overlap.status), s0)) {
            const d0 = Number(overlap.day_count) || 0;
            if (!ctx.dryRun) {
              // An account getting its default balance only now already has this
              // leave counted in it (the default is minus leave taken this year).
              const fresh = await ensureDefaultLeaveBalances([userId]);
              if (!fresh.has(userId)) await adjustLeaveTypeBalance(userId, String(overlap.leave_type), -d0);
              await queryDB("UPDATE leave_applications SET remarks = ? WHERE id = ?", [IMPORTED_DEDUCTED, overlap.id]);
            }
            overlap.remarks = IMPORTED_DEDUCTED;
            return { status: "update", message: `Already imported — ${d0} day(s) now taken off the ${label(String(overlap.leave_type))} balance.`, employee: who };
          }
          return { status: "skip", message: `Already has leave ${s0} to ${String(overlap.end_date).slice(0, 10)}.`, employee: who };
        }
        const deduct = deducts(status, from);
        if (!ctx.dryRun) {
          if (deduct) await adjustLeaveTypeBalance(userId, leaveType!, -days);
          await queryDB(
            `INSERT INTO leave_applications (user_id, leave_type, start_date, end_date, day_count, is_half_day, purpose, status, apply_date, remarks, decided_by, decided_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [userId, leaveType, from, to, days, half ? 1 : 0, str(v.purpose), status, applyDate, deduct ? IMPORTED_DEDUCTED : IMPORTED, status === "pending" ? null : Number(ctx.user.id), status === "pending" ? null : new Date()]
          );
        }
        prep.existing.push({ user_id: userId, leave_type: leaveType, start_date: from, end_date: to, day_count: days, status, remarks: deduct ? IMPORTED_DEDUCTED : IMPORTED });
        return {
          status: "create",
          message: `${days} day(s) ${status}${deduct ? ` — taken off the ${label(leaveType!)} balance` : from < prep.yearStart ? " — earlier leave year, balance not changed" : ""}`,
          employee: who
        };
      }
    },

    // ---- Check in/out -----------------------------------------------
    movement_claims: {
      prepare: async () => ({ existing: ((await queryDB("SELECT user_id, check_in_at FROM claims").catch(() => [])) || []) as any[] }),
      row: async (v, ctx, prep) => {
        const { emp, userId } = loginOf(v, ctx);
        const date = dateOf(v, "date", "Date") as string;
        const tout = timeOf(v, "check_out", "Check Out");
        const tin = timeOf(v, "check_in", "Check In");
        // A row is never dropped for a missing time: with only a Check Out,
        // the visit is placed at that time; with neither, at the start of the
        // day. The remarks say which time the file didn't have.
        const missing = !tin && !tout ? "No Check In / Check Out time in the file" : !tin ? "Only a Check Out in the file (no Check In)" : "";
        const outDate = (dateOf(v, "check_out_date", "Check Out Date", false) as string | null) || date;
        if (tin && tout && `${outDate} ${tout}` < `${date} ${tin}`) fail("Check Out is before Check In.");
        const dist = str(v.distance_km) ? parseNumber(v.distance_km) : null;
        if (dist !== null && (!Number.isFinite(dist) || dist < 0)) fail(`Distance "${str(v.distance_km)}" isn't a number.`);
        const inAt = tin ? `${date} ${tin}` : tout ? `${outDate} ${tout}` : `${date} 00:00:00`;
        // "latitude, longitude" (as copied from a map) -> the two numbers, or a clear row error.
        const coords = (raw: any, label: string): [number, number] | null => {
          const t = str(raw);
          if (!t) return null;
          const m = /^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(t);
          const la = m ? Number(m[1]) : NaN;
          const lo = m ? Number(m[2]) : NaN;
          if (!m || Math.abs(la) > 90 || Math.abs(lo) > 180) fail(`${label} "${t}" isn't "latitude, longitude" (for example 23.7196951, 90.4238284).`);
          return [la, lo];
        };
        const locIn = coords(v.location, "Location");
        const locOut = coords(v.check_out_location, "Check Out Location") || (tout ? locIn : null);
        const who = `${emp.name} (${str(v.employee_id)})`;
        if (prep.existing.some((c: any) => Number(c.user_id) === userId && String(c.check_in_at).slice(0, 16) === inAt.slice(0, 16)))
          return { status: "skip", message: `Already has a claim checked in at ${inAt.slice(0, 16)}.`, employee: who };
        // Remarks plus the address, when the file has one.
        const note = (remarks: string, place: string) => [remarks, place ? `Address: ${place}` : ""].filter(Boolean).join("\n") || null;
        if (!ctx.dryRun) {
          // A past visit with no Check Out is saved as finished (no check-out
          // time) — an imported 'open' claim would stop the employee from
          // checking in to a new one.
          await queryDB(
            `INSERT INTO claims (user_id, purpose, status, check_in_at, check_in_remarks, check_out_at, check_out_remarks, distance_km, check_in_lat, check_in_lng, check_out_lat, check_out_lng)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              userId,
              str(v.purpose).slice(0, 255) || "Movement",
              "completed",
              inAt,
              [note(str(v.remarks), str(v.check_in_place)) || "Imported from Excel", missing].filter(Boolean).join("\n"),
              tout ? `${outDate} ${tout}` : null,
              tout ? note(str(v.check_out_remarks), str(v.check_out_place)) : null,
              dist,
              locIn ? locIn[0] : null,
              locIn ? locIn[1] : null,
              locOut ? locOut[0] : null,
              locOut ? locOut[1] : null
            ]
          );
        }
        // Not added to prep.existing: "Already has a claim" only looks at claims saved before this
        // upload, so two different lines of one file at the same minute are both kept.
        return {
          status: "create",
          message: tin && tout ? `${tin.slice(0, 5)} – ${tout.slice(0, 5)}${outDate !== date ? ` (${outDate})` : ""}` : tin ? `Checked in ${tin.slice(0, 5)} — no Check Out in the file` : `${missing}${tout ? ` — Check Out ${tout.slice(0, 5)}` : ""}`,
          employee: who
        };
      }
    },

    // ---- Conveyance bill claims ----------------------------------------
    bill_claims: {
      prepare: async () => {
        const existing: any[] = (await queryDB("SELECT user_id, claim_date, category, amount, admin_remarks FROM bill_claims").catch(() => [])) || [];
        const cats: any[] = (await queryDB("SELECT id, name FROM bill_claim_categories").catch(() => [])) || [];
        // Bills earlier imports made for disbursed claims, one per employee per month.
        const bills: any[] = (await queryDB("SELECT id, user_id, remarks FROM conveyance_bills WHERE remarks LIKE 'Imported from Excel%'").catch(() => [])) || [];
        return {
          existing,
          claimNos: new Set(existing.map((c) => /Claim No\. (\S+)/.exec(String(c.admin_remarks || ""))?.[1]).filter(Boolean) as string[]),
          cats: new Map(cats.map((c) => [norm(String(c.name)), c])),
          bills: new Map<string, number>(bills.map((b) => [`${b.user_id}|${b.remarks}`, Number(b.id)]))
        };
      },
      row: async (v, ctx, prep) => {
        const { emp, userId } = loginOf(v, ctx);
        const billDate = dateOf(v, "claim_date", "Claim Date") as string;
        const claimDate = (dateOf(v, "created_date", "Created Date", false) as string | null) || billDate;
        const from = (dateOf(v, "from_date", "Bills From", false) as string | null) || billDate;
        const to = (dateOf(v, "to_date", "Bills To", false) as string | null) || from;
        if (to < from) fail("Bills To is before Bills From.");
        const amount = parseNumber(v.amount);
        if (amount === null || !Number.isFinite(amount) || amount <= 0) fail(`Amount "${str(v.amount)}" isn't a number above 0.`);
        const money = (key: string, label: string) => {
          const n = str(v[key]) ? parseNumber(v[key]) : null;
          if (n !== null && (!Number.isFinite(n) || n < 0)) fail(`${label} "${str(v[key])}" isn't a number.`);
          return n;
        };
        const approvedRaw = money("approved_amount", "Approved Amount");
        const disbursedRaw = money("disbursed_amount", "Disbursed Amount");
        // "Disbursed" (or "Paid") is Approved and already paid out.
        const disbursed = /^(disburs|paid|sanction)/i.test(str(v.status));
        const status = disbursed ? "approved" : parseStatus(v.status) || fail(`Status "${str(v.status)}" — write Approved, Disbursed, Pending or Rejected.`);
        const category = str(v.category).slice(0, 100) || "Others";
        const approved = disbursed ? (disbursedRaw || approvedRaw || amount) : status === "approved" ? (approvedRaw ?? amount) : approvedRaw;
        const claimNo = str(v.claim_no);
        const who = `${emp.name} (${str(v.employee_id)})`;
        if (claimNo ? prep.claimNos.has(claimNo) : prep.existing.some(
            (c: any) => Number(c.user_id) === userId && String(c.claim_date).slice(0, 10) === claimDate && String(c.category) === category && Number(c.amount) === Number(amount)
          ))
          return { status: "skip", message: claimNo ? `Claim No. ${claimNo} is already there.` : `Same claim (${claimDate}, ${category}, ${amount}) is already there.`, employee: who };
        const billKey = `${userId}|Imported from Excel — disbursed claims ${claimDate.slice(0, 7)}`;
        if (!ctx.dryRun) {
          const res = await queryDB(
            `INSERT INTO bill_claims (user_id, claim_date, from_date, to_date, category, amount, approved_amount, description, status, admin_remarks, reviewed_by, reviewed_at, first_submitted_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              userId, claimDate, from, to, category, amount, approved, str(v.description) || null, status,
              claimNo ? `Imported from Excel — Claim No. ${claimNo}` : "Imported from Excel",
              status === "pending" ? null : Number(ctx.user.id), status === "pending" ? null : new Date(), `${claimDate} 00:00:00`
            ]
          );
          const cat = prep.cats.get(norm(category));
          await queryDB(
            "INSERT INTO bill_claim_items (bill_claim_id, category_id, category_name, bill_date, amount, description) VALUES (?, ?, ?, ?, ?, ?)",
            [res.insertId, cat ? Number(cat.id) : null, cat ? String(cat.name) : category, billDate, amount, str(v.description).slice(0, 500) || null]
          );
          if (disbursed) {
            let billId = prep.bills.get(billKey);
            if (!billId) {
              const b = await queryDB(
                "INSERT INTO conveyance_bills (user_id, bill_date, remarks, created_by, is_disbursed, disbursed_at, disbursed_by) VALUES (?, ?, ?, ?, 1, ?, ?)",
                [userId, claimDate, billKey.slice(billKey.indexOf("|") + 1), Number(ctx.user.id), `${claimDate} 12:00:00`, Number(ctx.user.id)]
              );
              billId = Number(b.insertId);
              prep.bills.set(billKey, billId);
            }
            await queryDB(
              `INSERT INTO conveyance_bill_items (bill_id, source, bill_claim_id, entry_date, particulars, amount, remarks)
               VALUES (?, 'bill_claim', ?, ?, ?, ?, ?)`,
              [billId, res.insertId, billDate, (str(v.description) || `${category} claim`).slice(0, 255), approved, claimNo ? `Claim No. ${claimNo}` : null]
            );
          }
        }
        if (claimNo) prep.claimNos.add(claimNo);
        prep.existing.push({ user_id: userId, claim_date: claimDate, category, amount });
        return { status: "create", message: `${category} ${amount} — ${disbursed ? `disbursed ${approved}` : status}${claimNo ? ` (Claim No. ${claimNo})` : ""}`, employee: who };
      }
    },

    // ---- Remote attendance check in / out -------------------------------
    remote_attendance: {
      prepare: async () => {
        const projects: any[] = (await queryDB("SELECT id, project_name FROM projects").catch(() => [])) || [];
        // Each account's check-in Projects with their From/To dates
        // (user_attendance_projects, AttendanceProjects.ts).
        const listed: any[] =
          (await queryDB("SELECT user_id, project_id, DATE_FORMAT(valid_from, '%Y-%m-%d') AS f, DATE_FORMAT(valid_to, '%Y-%m-%d') AS t FROM user_attendance_projects").catch(() => [])) || [];
        const userProjects = new Map<number, { id: number; f: string | null; t: string | null }[]>();
        for (const r of listed) {
          const k = Number(r.user_id);
          if (!userProjects.has(k)) userProjects.set(k, []);
          userProjects.get(k)!.push({ id: Number(r.project_id), f: r.f || null, t: r.t || null });
        }
        const existing: any[] = (await queryDB("SELECT id, user_id, project_id, attendance_date, check_in_at, check_out_at FROM attendance").catch(() => [])) || [];
        return {
          projects: new Map(projects.map((p) => [norm(String(p.project_name)), p])),
          projectById: new Map(projects.map((p) => [Number(p.id), p])),
          userProjects,
          existing
        };
      },
      row: async (v, ctx, prep) => {
        const { emp, userId } = loginOf(v, ctx);
        const date = dateOf(v, "date", "Date") as string;
        const tin = timeOf(v, "check_in", "Check In") || fail("Check In is empty.");
        const tout = timeOf(v, "check_out", "Check Out");
        if (tout && tout < tin) fail("Check Out is before Check In.");
        let project: any = null;
        if (str(v.project)) project = prep.projects.get(norm(str(v.project))) || fail(`Project "${str(v.project)}" isn't in Projects.`);
        else {
          // Blank Project: the employee's only check-in Project on that date.
          const onDay = (prep.userProjects.get(userId) || []).filter((r: any) => (!r.f || r.f <= date) && (!r.t || r.t >= date));
          if (onDay.length > 1) fail("Project is empty and this employee has more than one check-in Project that day — fill in the Project.");
          project = (onDay[0] && prep.projectById.get(onDay[0].id)) || fail("Project is empty and this employee has no check-in Project that day.");
        }
        const who = `${emp.name} (${str(v.employee_id)})`;
        const same = prep.existing.find((a: any) => Number(a.user_id) === userId && Number(a.project_id) === Number(project.id) && String(a.attendance_date).slice(0, 10) === date);
        if (same) {
          // Only fills a missing check out — never replaces recorded times.
          if (!same.check_out_at && tout) {
            if (!ctx.dryRun) await queryDB("UPDATE attendance SET check_out_at = ?, check_out_remarks = ? WHERE id = ?", [`${date} ${tout}`, str(v.remarks) || (ctx.reason ? `Imported: ${ctx.reason}` : "Imported from Excel"), Number(same.id)]);
            same.check_out_at = `${date} ${tout}`;
            return { status: "update", message: `Adds the missing check out ${tout.slice(0, 5)}.`, employee: who };
          }
          return { status: "skip", message: `Already checked in on ${date} at ${project.project_name}.`, employee: who };
        }
        if (!ctx.dryRun) {
          await queryDB(
            `INSERT INTO attendance (user_id, project_id, attendance_date, check_in_at, check_in_remarks, check_out_at, check_out_remarks)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [userId, Number(project.id), date, `${date} ${tin}`, str(v.remarks) || (ctx.reason ? `Imported: ${ctx.reason}` : "Imported from Excel"), tout ? `${date} ${tout}` : null, null]
          );
        }
        prep.existing.push({ user_id: userId, project_id: Number(project.id), attendance_date: date, check_in_at: `${date} ${tin}`, check_out_at: tout ? `${date} ${tout}` : null });
        return { status: "create", message: `${project.project_name}: ${tin.slice(0, 5)}${tout ? ` – ${tout.slice(0, 5)}` : ""}`, employee: who };
      }
    },

    // ---- Office attendance (In / Out punches) ---------------------------
    // ---- Salary structure -------------------------------------------------
    salary: {
      prepare: async () => {
        const rows: any[] = (await queryDB("SELECT * FROM salary_structures").catch(() => [])) || [];
        const generated: any[] = (await queryDB("SELECT employee_id, month_year FROM payrolls").catch(() => [])) || [];
        return {
          // (employee, date) -> the row already on file
          byKey: new Map<string, any>(rows.map((r: any) => [`${r.employee_id}|${String(parseDate(r.effective_date) || r.effective_date).slice(0, 10)}`, r])),
          generated: new Set(generated.map((g: any) => `${g.employee_id}|${g.month_year}`))
        };
      },
      row: async (v, ctx, prep) => {
        const emp = empOf(v, ctx);
        const who = `${emp.name} (${str(v.employee_id)})`;
        const date = dateOf(v, "effective_date", "Effective Date") as string;
        const amount = (key: string, label: string) => {
          const n = parseNumber(v[key]);
          if (n === null) return null;
          if (Number.isNaN(n) || n < 0) fail(`${label} "${str(v[key])}" isn't an amount.`);
          return Math.round(n * 100) / 100;
        };
        const gross = amount("gross_salary", "Gross Salary");
        const parts = {
          basic: amount("basic_salary", "Basic"),
          house: amount("house_rent", "House Rent"),
          medical: amount("medical_allowance", "Medical"),
          conveyance: amount("conveyance_allowance", "Conveyance"),
          other: amount("other_allowance", "Other Allowance")
        };
        const tax = amount("tax_deduction", "Tax") || 0;
        const pf = amount("pf_deduction", "PF") || 0;
        const split = Object.values(parts).some((x) => x !== null);
        let s: { basic: number; house: number; medical: number; conveyance: number; other: number; gross: number };
        if (split) {
          if (!parts.basic) fail("Basic is required when the salary is split into parts.");
          const total = Math.round(((parts.basic || 0) + (parts.house || 0) + (parts.medical || 0) + (parts.conveyance || 0) + (parts.other || 0)) * 100) / 100;
          if (gross !== null && Math.abs(gross - total) > 0.5) fail(`Gross ${gross} doesn't match the parts' total ${total}.`);
          s = { basic: parts.basic || 0, house: parts.house || 0, medical: parts.medical || 0, conveyance: parts.conveyance || 0, other: parts.other || 0, gross: total };
        } else {
          if (gross === null) fail("Gross Salary is empty — fill Gross, or Basic and the other parts.");
          // Gross only: it is all Basic (payroll prices days off on the gross).
          s = { basic: gross!, house: 0, medical: 0, conveyance: 0, other: 0, gross: gross! };
        }
        if (s.gross <= 0) fail("The salary must be more than 0.");
        const desc = split ? `Gross ৳${s.gross.toLocaleString("en-US")} (Basic ${s.basic.toLocaleString("en-US")} + allowances)` : `Gross ৳${s.gross.toLocaleString("en-US")}`;
        const note = prep.generated.has(`${emp.id}|${date.slice(0, 7)}`) ? ` Payroll for ${date.slice(0, 7)} is already generated — regenerate it to use this salary.` : "";
        const key = `${emp.id}|${date}`;
        const had = prep.byKey.get(key);
        const values = [s.basic, s.house, s.medical, s.conveyance, s.other, s.gross, tax, pf];
        if (had) {
          const same =
            [had.basic_salary, had.house_rent, had.medical_allowance, had.conveyance_allowance, had.other_allowance, had.gross_salary, had.tax_deduction, had.pf_deduction].every(
              (x: any, i: number) => Math.abs(Number(x || 0) - values[i]) < 0.005
            );
          if (same) return { status: "skip", message: `Same salary from ${date} is already there.`, employee: who };
          if (!ctx.dryRun)
            await queryDB(
              "UPDATE salary_structures SET basic_salary = ?, house_rent = ?, medical_allowance = ?, conveyance_allowance = ?, other_allowance = ?, gross_salary = ?, tax_deduction = ?, pf_deduction = ? WHERE id = ?",
              [...values, Number(had.id)]
            );
          return { status: "update", message: `Salary from ${date} corrected: ৳${Number(had.gross_salary).toLocaleString("en-US")} → ${desc}.${note}`, employee: who };
        }
        if (!ctx.dryRun) {
          const r = await queryDB(
            `INSERT INTO salary_structures
               (employee_id, basic_salary, house_rent, medical_allowance, conveyance_allowance, other_allowance, gross_salary, tax_deduction, pf_deduction, effective_date, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [Number(emp.id), ...values, date, ctx.user.id]
          );
          prep.byKey.set(key, { id: r.insertId, basic_salary: s.basic, house_rent: s.house, medical_allowance: s.medical, conveyance_allowance: s.conveyance, other_allowance: s.other, gross_salary: s.gross, tax_deduction: tax, pf_deduction: pf });
        } else {
          prep.byKey.set(key, { id: 0, basic_salary: s.basic, house_rent: s.house, medical_allowance: s.medical, conveyance_allowance: s.conveyance, other_allowance: s.other, gross_salary: s.gross, tax_deduction: tax, pf_deduction: pf });
        }
        return { status: "create", message: `${desc} from ${date}.${note}`, employee: who };
      }
    },
    // ---- Payment accounts (Employees -> Payment tab) ---------------------
    // Rows are grouped by employee and checked together first: if any row of
    // an employee is wrong (or the shares go over 100%), none of that
    // employee's rows is imported, so nobody is left half-changed.
    payment_accounts: {
      prepare: async (ctx) => {
        const all: any[] = (await queryDB("SELECT * FROM employee_payment_accounts ORDER BY sort_order ASC, id ASC").catch(() => [])) || [];
        const onFile = new Map<number, any[]>();
        for (const a of all) onFile.set(Number(a.employee_id), [...(onFile.get(Number(a.employee_id)) || []), a]);
        const parsed = new Map<any, { acc?: PayAcc; error?: string; n: number; code: string }>();
        const groups = new Map<string, PayGroup>();
        for (const { n, v } of ctx.rows || []) {
          const code = str(v.employee_id).toLowerCase();
          if (!code) continue;
          let g = groups.get(code);
          if (!g) {
            const emp = ctx.byCode.get(code);
            g = { rows: [], bad: null, existing: emp ? onFile.get(Number(emp.id)) || [] : [], done: 0, changed: false, total: 0, offText: [] };
            groups.set(code, g);
          }
          let entry: { acc?: PayAcc; error?: string; n: number; code: string };
          try {
            if (!str(v.account_type)) fail("Missing Type.");
            entry = { acc: parsePayAcc(v), n, code };
          } catch (e: any) {
            entry = { error: e.message, n, code };
          }
          parsed.set(v, entry);
          g.rows.push(entry);
        }
        // One Bank / MFS number pays one person: another employee's active
        // account (or another employee's rows in this sheet) with it is an error.
        const owner = new Map<string, number>();
        for (const a of all) if (Number(a.is_active) && a.account_type !== "cash") owner.set(payKey(a.account_type, a.account_number), Number(a.employee_id));
        const byId = new Map<number, any>(ctx.employees.map((e) => [Number(e.id), e]));
        for (const [code, g] of groups) {
          const emp = ctx.byCode.get(code);
          if (!emp) continue;
          for (const r of g.rows) {
            if (!r.acc || r.acc.type === "cash") continue;
            const k = payKey(r.acc.type, r.acc.number);
            const other = owner.get(k);
            if (other !== undefined && other !== Number(emp.id)) {
              const o = byId.get(other);
              r.error = `${r.acc.number} is already ${o ? `${o.name}'s (${o.employee_id})` : "another employee's"} — one number can't pay two people.`;
            } else owner.set(k, Number(emp.id));
          }
        }
        for (const g of groups.values()) {
          const first = g.rows.find((r) => r.error);
          if (first) {
            g.bad = `Not imported: row ${first.n} of this employee has a problem — fix it and import again.`;
            continue;
          }
          const accs = g.rows.map((r) => r.acc as PayAcc);
          if (accs.length === 1 && accs[0].pct === null) accs[0].pct = 100;
          const noPct = g.rows.find((r) => r.acc?.pct === null);
          if (noPct) {
            g.bad = `Write the Percentage — this employee has ${accs.length} accounts in the sheet (row ${noPct.n} has none).`;
            continue;
          }
          const seen = new Set<string>();
          for (const r of g.rows) {
            const k = payKey(r.acc!.type, r.acc!.number);
            if (seen.has(k)) {
              g.bad = `Row ${r.n} repeats an account already in the sheet for this employee.`;
              break;
            }
            seen.add(k);
          }
          if (g.bad) continue;
          // Add keeps the active accounts the sheet doesn't list; Replace doesn't.
          const kept = ctx.mode === "replace" ? 0 : g.existing.filter((a) => Number(a.is_active) && !seen.has(payKey(a.account_type, a.account_number))).reduce((t, a) => t + Number(a.percentage || 0), 0);
          g.total = Math.round((kept + accs.reduce((t, a) => t + Number(a.pct), 0)) * 100) / 100;
          if (g.total > 100.001) g.bad = `This employee's accounts would total ${g.total}%${kept ? ` (${kept}% already on file)` : ""} — can't be more than 100%.`;
        }
        return { parsed, groups };
      },
      row: async (v, ctx, prep) => {
        const emp = empOf(v, ctx);
        const who = `${emp.name} (${str(v.employee_id)})`;
        const entry = prep.parsed.get(v);
        const g: PayGroup = prep.groups.get(str(v.employee_id).toLowerCase());
        if (!entry || !g) fail("Row couldn't be read.");
        if (entry.error) fail(entry.error);
        if (g.bad) fail(g.bad);
        const acc: PayAcc = entry.acc;
        const employeeId = Number(emp.id);
        const actor = Number(ctx.user?.id) || null;
        const log = (before: any, after: any) =>
          ctx.dryRun
            ? Promise.resolve()
            : queryDB("INSERT INTO employee_change_log (employee_id, field_name, old_value, new_value, action_by) VALUES (?, 'payment_account', ?, ?, ?)", [
                employeeId,
                payText(before),
                after ? payText(after) + " (Data Import)" : null,
                actor
              ]).catch(() => {});
        const index = g.done;
        g.done++;
        const notes: string[] = [];
        // Replace: on the employee's first row, turn Off what the sheet doesn't list.
        if (index === 0 && ctx.mode === "replace") {
          const listed = new Set(g.rows.map((r) => payKey(r.acc!.type, r.acc!.number)));
          for (const a of g.existing) {
            if (!Number(a.is_active) || listed.has(payKey(a.account_type, a.account_number))) continue;
            if (!ctx.dryRun) {
              await queryDB("UPDATE employee_payment_accounts SET is_active = 0 WHERE id = ?", [Number(a.id)]);
              await log(a, { ...a, is_active: 0 });
            }
            a.is_active = 0;
            g.changed = true;
            g.offText.push(payShort(a));
          }
          if (g.offText.length) notes.push(`Turned Off (not in the sheet): ${g.offText.join(", ")}`);
        }
        const match = g.existing.find((a) => payKey(a.account_type, a.account_number) === payKey(acc.type, acc.number));
        const sortOrder = ctx.mode === "replace" ? index : match ? Number(match.sort_order) : g.existing.length;
        const values = {
          account_type: acc.type,
          account_label: acc.label,
          bank_name: acc.bank,
          branch_name: acc.branch,
          provider: acc.provider,
          account_number: acc.number,
          routing_number: acc.routing,
          account_name: acc.name,
          percentage: Number(acc.pct),
          is_active: 1
        };
        let status: "create" | "update" | "skip";
        if (!match) {
          status = "create";
          if (!ctx.dryRun) {
            const r: any = await queryDB(
              `INSERT INTO employee_payment_accounts (employee_id, account_type, account_label, bank_name, branch_name, provider, account_number, routing_number, account_name, percentage, is_active, sort_order)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
              [employeeId, acc.type, acc.label, acc.bank, acc.branch, acc.provider, acc.number, acc.routing, acc.name, acc.pct, sortOrder]
            );
            await log(null, values);
            g.existing.push({ id: r?.insertId, employee_id: employeeId, ...values, sort_order: sortOrder });
          } else g.existing.push({ id: 0, employee_id: employeeId, ...values, sort_order: sortOrder });
          notes.unshift(`New ${payShort(values)} — ${acc.pct}%`);
        } else {
          const same =
            Number(match.is_active) === 1 &&
            Math.abs(Number(match.percentage) - Number(acc.pct)) < 0.001 &&
            (["account_label", "bank_name", "branch_name", "provider", "routing_number", "account_name"] as const).every((k) => str(match[k]) === str((values as any)[k]));
          if (same) {
            status = "skip";
            notes.unshift(`${payShort(values)} — ${acc.pct}% already on file`);
          } else {
            status = "update";
            if (!ctx.dryRun) {
              await queryDB(
                `UPDATE employee_payment_accounts SET account_label = ?, bank_name = ?, branch_name = ?, provider = ?, routing_number = ?, account_name = ?, percentage = ?, is_active = 1, sort_order = ? WHERE id = ?`,
                [acc.label, acc.bank, acc.branch, acc.provider, acc.routing, acc.name, acc.pct, sortOrder, Number(match.id)]
              );
              await log(match, values);
            }
            notes.unshift(`${Number(match.is_active) ? "Updated" : "Turned back On"} ${payShort(values)} — ${acc.pct}%`);
            Object.assign(match, values, { sort_order: sortOrder });
          }
        }
        if (status !== "skip") g.changed = true;
        // Last row of this employee: the total, and the employee is told once.
        if (g.done === g.rows.length) {
          notes.push(g.total < 99.999 ? `Total ${g.total}% — the other ${Math.round((100 - g.total) * 100) / 100}% isn't paid into any account` : `Total ${g.total}%`);
          if (!ctx.dryRun && g.changed && emp.user_id && Number(emp.user_id) !== Number(ctx.user?.id)) {
            await createAlert(queryDB, {
              userId: Number(emp.user_id),
              type: "hr_action",
              title: "Salary account changed",
              message: "HR updated the accounts your salary is paid into (Data Import). If you didn't ask for this, tell HR right away.",
              relatedType: "employee",
              relatedId: employeeId
            }).catch(() => {});
          }
        }
        return { status, message: notes.join(". ") + ".", employee: who };
      }
    },
    office_attendance: {
      prepare: async (ctx) => {
        const devices: any[] = (await queryDB("SELECT id, name, ip_address FROM zk_devices").catch(() => [])) || [];
        let device = devices.find((d) => d.ip_address === "import" && d.name === IMPORT_DEVICE_NAME);
        const pins: any[] = (await queryDB("SELECT id, zk_device_pin FROM all_employees WHERE zk_device_pin IS NOT NULL").catch(() => [])) || [];
        const punches: any[] = (await queryDB("SELECT device_user_pin, punch_time FROM zk_attendance_logs").catch(() => [])) || [];
        return {
          device,
          takenPins: new Set(pins.map((p) => String(p.zk_device_pin))),
          punchKeys: new Set(punches.map((p) => `${p.device_user_pin}|${String(p.punch_time).slice(0, 16)}`)),
          newPins: new Map<number, string>()
        };
      },
      row: async (v, ctx, prep) => {
        const emp = empOf(v, ctx);
        const date = dateOf(v, "date", "Date") as string;
        const tin = timeOf(v, "in_time", "In Time");
        const tout = timeOf(v, "out_time", "Out Time");
        if (!tin && !tout) fail("Both In Time and Out Time are empty.");
        if (tin && tout && tout < tin) fail("Out Time is before In Time.");
        const who = `${emp.name} (${str(v.employee_id)})`;
        // An employee without a device PIN gets one (E + their record id), so
        // these punches are theirs in every attendance report.
        let pin: string = emp.zk_device_pin ? String(emp.zk_device_pin) : prep.newPins.get(Number(emp.id)) || "";
        let pinNote = "";
        if (!pin) {
          pin = `E${emp.id}`;
          if (prep.takenPins.has(pin)) fail(`Couldn't give ${emp.name} a Device PIN (${pin} is taken) — set one in Employees.`);
          prep.newPins.set(Number(emp.id), pin);
          prep.takenPins.add(pin);
          pinNote = ` Device PIN ${pin} given (had none).`;
          if (!ctx.dryRun) {
            await queryDB("UPDATE all_employees SET zk_device_pin = ? WHERE id = ?", [pin, Number(emp.id)]);
            emp.zk_device_pin = pin;
          }
        }
        const times = [tin, tout].filter(Boolean) as string[];
        const fresh = times.filter((t) => !prep.punchKeys.has(`${pin}|${date} ${t.slice(0, 5)}`));
        if (fresh.length === 0) return { status: "skip", message: `Punches on ${date} are already there.`, employee: who };
        if (!ctx.dryRun) {
          if (!prep.device) {
            // One per company; the port keeps (ip, port) unique across companies.
            const r = await queryDB("INSERT INTO zk_devices (name, ip_address, port, is_active) VALUES (?, 'import', ?, 0)", [IMPORT_DEVICE_NAME, activeCompanyId()]);
            prep.device = { id: r.insertId };
          }
          for (const t of fresh) {
            await queryDB("INSERT IGNORE INTO zk_attendance_logs (device_id, device_user_pin, punch_time) VALUES (?, ?, ?)", [Number(prep.device.id), pin, `${date} ${t}`]);
          }
        }
        for (const t of fresh) prep.punchKeys.add(`${pin}|${date} ${t.slice(0, 5)}`);
        return { status: "create", message: `${[tin, tout].map((t) => (t ? t.slice(0, 5) : "—")).join(" – ")}.${pinNote}`, employee: who };
      }
    }
  };
}
