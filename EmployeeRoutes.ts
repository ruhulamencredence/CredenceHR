/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Employee Directory (Admin Panel -> Employees) routes, moved out of server.ts unchanged.
// The shared helpers they use are passed in by startServer().

import { employeeFilterOptions, employeeMatches, loadBranchIndex, readEmployeeFilter } from "./EmployeeFilters";
import { applyDueEmployeeTransfers } from "./EmployeeTransferRoutes";
import { keptRecordsOf } from "./EmployeeRecordsGuard";
import { recordEmployeeEditHistory } from "./EmployeeTransferRoutes";
import { applyDueHrActions } from "./HROperationsRoutes";
import { activeCompanyId } from "./companyContext";
import { createAlert } from "./Alerts";
import { isSeparatedJobStatus } from "./AccountBlock";
import { EMPLOYEE_BOOL_FIELDS } from "./memoryDbFallback";
import bcrypt from "bcryptjs";
import { emergencyContactsOf, readEmergencyContacts, saveEmergencyContacts } from "./EmergencyContacts";
import { contactSimStatus, linkContactToSim, simsInStock } from "./SimContactLink";
import { logExtensionChange } from "./ExtensionRoutes";
import { clearEmployeeDirectoryCache } from "./EmployeeDirectoryRoutes";
import type { Express } from "express";
import { passwordProblem } from "./src/lib/passwordPolicy";
import { employeeFieldProblem } from "./EmployeeValidation";
import { autoLinkByEmployeeId, employeeIdConflict, orphanLoginForEmployeeId, syncEmployeeLoginId } from "./EmployeeLoginId";
import { askedForChoice, saveWithWaitingChoice, settleWaiting, parseWaitingChoice, waitingRequests, WaitingChoiceNeeded } from "./SupervisorChange";
import { requestApprovalReconcile } from "./approvalReconcile";
import { jobBaseLeaveChanged, leaveChangeText } from "./LeaveJobBase";
import { divisionOfBranchType } from "./BranchDivision";
import { newEmployeeTeamProblem, putInTeam, reportingDetailByEmployee } from "./DepartmentTeams";
import { checkInSummaryByUser, cleanAttendanceProjects, replaceAttendanceProjectList } from "./AttendanceProjects";

export interface RegisterEmployeeRoutesDeps {
  ADMIN_MODULE_KEYS: any;
  EMPLOYEE_EXT_FIELDS: any;
  authenticateToken: any;
  getModulePermissionLayersForModule: (userId: number, moduleKey: string) => Promise<string[]>;
  hasModuleLayer: (user: any, moduleKey: any, layer: string) => Promise<boolean>;
  normalizeEmployeeExtValue: any;
  queryDB: any;
  requireAdmin: any;
  requireModule: any;
  requireModuleLayer: any;
  todayInDhaka: any;
}

export function registerEmployeeRoutes(app: Express, deps: RegisterEmployeeRoutesDeps) {
  const { ADMIN_MODULE_KEYS, EMPLOYEE_EXT_FIELDS, authenticateToken, getModulePermissionLayersForModule, hasModuleLayer, normalizeEmployeeExtValue, queryDB, requireAdmin, requireModule, requireModuleLayer, todayInDhaka } = deps;

  // Employee Directory (Admin Panel -> Employees) — plain hand-entered company
  // roster, gated behind the "employees" AdminModuleKey like every other tab
  // (a Superadmin always has it; an Admin/User only once the Superadmin grants
  // it via PUT /api/users/:id/module-permissions). Not linked to login
  // accounts (User rows) — most listed employees never get one.
  app.get("/api/employees", authenticateToken, requireAdmin, requireModule("employees"), async (req, res) => {
    try {
      // Promote any future-dated Transfer whose Effective Date has now
      // arrived before the list is read — see EmployeeTransferRoutes.ts.
      // No cron exists in this codebase, so this list (the most common way
      // an Employee's current Department/Designation gets read) is where
      // that lazily happens for everyone, not just whoever next opens the
      // Transfer modal for that one employee.
      await applyDueEmployeeTransfers(queryDB, todayInDhaka());
      // Same lazy catch-up for approved HR Operations actions (grade,
      // confirmation, separation…) whose Effective Date has arrived.
      await applyDueHrActions(queryDB, todayInDhaka());
      // Logins whose Login ID is an unlinked employee's Employee ID (EmployeeLoginId.ts).
      await autoLinkByEmployeeId(queryDB);
      const rows = await queryDB("SELECT * FROM all_employees");
      const allSorted = [...rows].sort((a: any, b: any) => (a.name || "").localeCompare(b.name || ""));
      // ?slim=1 : who's who only (pickers) — id, code, name, designation, department, active.
      if (String(req.query.slim || "") === "1") {
        return res.json(
          allSorted.map((e: any) => ({
            id: e.id,
            employee_id: e.employee_id || null,
            name: e.name,
            designation: e.designation || null,
            department: e.department || null,
            is_active: !!Number(e.is_active)
          }))
        );
      }
      // Who each one reports to — the person their requests go to first: the
      // Direct Supervisor (Employees -> Supervisor), else their team's
      // Supervisor, else the Head (not when the team skips the Head) — with
      // where it comes from, for the Supervisor column and its filter.
      const [line, directRows, nameRows, checkIns]: any[] = await Promise.all([
        reportingDetailByEmployee(queryDB),
        queryDB("SELECT es.employee_id, sup.name FROM employee_supervisors es JOIN all_employees sup ON sup.id = es.supervisor_id WHERE es.is_direct = 1 ORDER BY es.id DESC").catch(() => []),
        queryDB("SELECT u.id, COALESCE(e.name, u.name) AS name FROM users u LEFT JOIN all_employees e ON e.user_id = u.id").catch(() => []),
        // Where each login may check in (Users -> Module Access -> Remote
        // Attendance), for the "Check-in at" column and its filter.
        checkInSummaryByUser(queryDB, todayInDhaka()).catch(() => new Map())
      ]);
      const checkInOf = (e: any) => (e.user_id ? (checkIns as Map<number, any>).get(Number(e.user_id)) || null : null);
      const directOf = new Map<number, string>();
      for (const r of directRows || []) if (!directOf.has(Number(r.employee_id))) directOf.set(Number(r.employee_id), String(r.name || ""));
      const nameOfUser = new Map<number, string>((nameRows || []).map((r: any) => [Number(r.id), String(r.name || "")]));
      const reportsTo = (id: number): { name: string; source: "direct" | "team" | "head"; why: string | null } | null => {
        const direct = directOf.get(id);
        if (direct) return { name: direct, source: "direct", why: null };
        const r = line.get(id);
        const name = r ? nameOfUser.get(r.user_id) : null;
        if (!r || !name) return null;
        return { name, source: r.source, why: r.source === "team" ? r.team_name : r.department_name ? `${r.department_name} Head` : null };
      };
      // ?page=&limit=&q=&status=all|active|inactive : one page of the directory,
      // searched on the server — { rows, total, counts: { all, active, inactive } }.
      const paged = req.query.limit !== undefined;
      const pageLimit = Math.min(200, Math.max(1, Math.floor(Number(req.query.limit)) || 50));
      const pageNo = Math.max(1, Math.floor(Number(req.query.page)) || 1);
      const status = String(req.query.status || "all");
      const q = String(req.query.q || "").trim().toLowerCase();
      // ?department=<name> narrows to one department; "__none__" = no department set.
      const departmentFilter = String(req.query.department || "").trim().toLowerCase();
      // ?supervisor=none : only the ones nobody's requests go to first.
      const noSupervisorOnly = String(req.query.supervisor || "") === "none";
      // ?checkin=any|list|branch|none : by where they may check in ("none" =
      // limited, and nothing counts today). Only people with a login.
      const checkinFilter = String(req.query.checkin || "");
      const checkinMatch = (e: any) => {
        if (!checkinFilter) return true;
        const c = checkInOf(e);
        if (!c) return false;
        return checkinFilter === "none" ? c.cannot : c.mode === checkinFilter;
      };
      const checkinCounts = { any: 0, list: 0, branch: 0, none: 0 };
      for (const e of allSorted) {
        if (!Number(e.is_active)) continue;
        const c = checkInOf(e);
        if (!c) continue;
        (checkinCounts as any)[c.mode]++;
        if (c.cannot) checkinCounts.none++;
      }
      const noSupervisorCount = allSorted.filter((e: any) => !!Number(e.is_active) && !reportsTo(Number(e.id))).length;
      const activeCount = allSorted.filter((e: any) => !!Number(e.is_active)).length;
      // The Directory's Filters (EmployeeFilters.ts) — over the same rows.
      const empFilter = readEmployeeFilter(req.query);
      const branchIdx = paged ? await loadBranchIndex(queryDB) : null;
      const matched = paged
        ? allSorted.filter((e: any) => {
            if (!employeeMatches(e, empFilter, branchIdx!)) return false;
            if (noSupervisorOnly && reportsTo(Number(e.id))) return false;
            if (!checkinMatch(e)) return false;
            const active = !!Number(e.is_active);
            if (status === "active" && !active) return false;
            if (status === "inactive" && active) return false;
            if (departmentFilter) {
              const d = String(e.department || "").trim().toLowerCase();
              if (departmentFilter === "__none__" ? d !== "" : d !== departmentFilter) return false;
            }
            if (!q) return true;
            return [e.name, e.employee_id, e.designation, e.department, e.branch, e.email, e.phone].some((v) => String(v || "").toLowerCase().includes(q));
          })
        : allSorted;
      // ?group=department : the list Department by Department (A→Z, "No
      // department" last; by name inside), with each Department's totals over
      // every matched row (not only this page) for the header rows.
      const byDept = paged && String(req.query.group || "") === "department";
      const deptKey = (e: any) => String(e.department || "").trim();
      if (byDept) matched.sort((a: any, b: any) => (deptKey(a) ? 0 : 1) - (deptKey(b) ? 0 : 1) || deptKey(a).localeCompare(deptKey(b)) || (a.name || "").localeCompare(b.name || ""));
      const groups = byDept
        ? (() => {
            const m = new Map<string, { department: string; count: number; active: number; inactive: number; has_login: number }>();
            for (const e of matched) {
              const k = deptKey(e);
              const g = m.get(k) || { department: k, count: 0, active: 0, inactive: 0, has_login: 0 };
              g.count++;
              if (Number(e.is_active)) g.active++;
              else g.inactive++;
              if (e.user_id) g.has_login++;
              m.set(k, g);
            }
            return [...m.values()];
          })()
        : null;
      const sorted = paged ? matched.slice((pageNo - 1) * pageLimit, pageNo * pageLimit) : allSorted;
      const shaped =
        sorted.map((e: any) => {
          const out: Record<string, any> = {
            id: e.id,
            employee_id: e.employee_id || null,
            name: e.name,
            designation: e.designation || null,
            department: e.department || null,
            // The structured Department (Admin Panel -> Departments) this row
            // is linked to, if any — `department` above stays a plain-text
            // mirror of departments.name for every existing reader (Notices
            // targeting, Attendance Reports, this panel's own search) that
            // never learned about department_id.
            department_id: e.department_id || null,
            // Same "structured link, free-text `branch` above stays a plain
            // mirror for existing readers" reasoning as department_id — see
            // resolveEmployeeBranch's own comment.
            branch: e.branch || null,
            branch_id: e.branch_id || null,
            email: e.email || null,
            phone: e.phone || null,
            is_active: !!Number(e.is_active),
            created_at: e.created_at,
            user_id: e.user_id || null,
            // Office Attendance device PIN — the edit form shows (and keeps) it.
            zk_device_pin: e.zk_device_pin ?? null,
            // Whose employee (the list mixes companies in All companies mode).
            company_id: Number(e.company_id ?? 1),
            reports_to_name: reportsTo(Number(e.id))?.name || null,
            reports_to_source: reportsTo(Number(e.id))?.source || null,
            reports_to_why: reportsTo(Number(e.id))?.why || null,
            checkin: checkInOf(e)
          };
          for (const field of EMPLOYEE_EXT_FIELDS) {
            out[field] = (EMPLOYEE_BOOL_FIELDS as readonly string[]).includes(field)
              ? !!Number(e[field])
              : e[field] ?? null;
          }
          return out;
        });
      res.json(
        paged
          ? {
              rows: shaped,
              total: matched.length,
              page: pageNo,
              limit: pageLimit,
              counts: { all: allSorted.length, active: activeCount, inactive: allSorted.length - activeCount, no_supervisor: noSupervisorCount, checkin: checkinCounts },
              ...(groups ? { groups } : {}),
              // ?options=1 : the choices for each filter, from these rows.
              ...(String(req.query.options || "") === "1" ? { options: employeeFilterOptions(allSorted, branchIdx!) } : {})
            }
          : shaped
      );
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/employees/by-user/:userId — the Employee record linked to one
  // login account (Admin Panel -> Users -> "Employee" on a row). Same fields
  // the Employees list shows, so it needs the same "employees" module.
  app.get("/api/employees/by-user/:userId", authenticateToken, requireAdmin, requireModule("employees"), async (req, res) => {
    try {
      const userId = Number(req.params.userId);
      if (!Number.isFinite(userId)) return res.status(400).json({ error: "Bad account id." });
      const rows: any[] = await queryDB("SELECT * FROM all_employees WHERE user_id = ?", [userId]);
      const e = rows[0];
      if (!e) return res.json({ linked: false });
      const out: Record<string, any> = {
        id: e.id,
        employee_id: e.employee_id || null,
        name: e.name,
        designation: e.designation || null,
        department: e.department || null,
        branch: e.branch || null,
        email: e.email || null,
        phone: e.phone || null,
        is_active: !!Number(e.is_active),
        user_id: e.user_id || null
      };
      for (const field of EMPLOYEE_EXT_FIELDS) {
        out[field] = (EMPLOYEE_BOOL_FIELDS as readonly string[]).includes(field) ? !!Number(e[field]) : e[field] ?? null;
      }
      res.json({ linked: true, employee: out });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Users with no all_employees row pointing at them yet — the pool "Link
  // Existing User" (below) can attach to an Employee that was added to the
  // directory AFTER its login already existed (the reverse of create-login,
  // which makes a brand-new login instead of reusing one). Scoped to the
  // "employees" module, not "users", so an Admin who only has Employees
  // access can still use this picker without also needing Users access.
  app.get("/api/employees/unlinked-users", authenticateToken, requireAdmin, requireModule("employees"), async (req: any, res) => {
    try {
      const rows: any = await queryDB(
        `SELECT id, name, email, username, role FROM users
         WHERE id NOT IN (SELECT user_id FROM all_employees WHERE user_id IS NOT NULL)`
      );
      // Same "plain Admin never sees the Superadmin account" rule as the
      // Users list.
      const visible = req.user.role === "superadmin" ? rows : rows.filter((u: any) => u.role !== "superadmin");
      res.json(visible.map((u: any) => ({ id: u.id, name: u.name, email: u.email || null, username: u.username || null, role: u.role })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/employees/link-suggestions — every login with no Employee
  // record linked to it (Employee Tracking lists them under "No employee
  // record"), each with the unlinked Employee it most likely belongs to:
  // the same email, an Employee ID equal to its username, or the same name
  // (ignoring Md. / Mohammad / Mst.… and punctuation). Only a match that is
  // the one and only candidate on both sides is suggested; nothing is linked
  // here — Admin Panel -> Employees -> "Unlinked logins" shows the list and
  // links each confirmed pair through PUT /:id/link-user. Same Employees
  // module as Link Existing; the Superadmin account only for the Superadmin.
  app.get("/api/employees/link-suggestions", authenticateToken, requireAdmin, requireModule("employees"), async (req: any, res) => {
    try {
      const users: any[] = await queryDB(
        `SELECT id, name, email, username, role FROM users
         WHERE id NOT IN (SELECT user_id FROM all_employees WHERE user_id IS NOT NULL)`
      );
      const visible = req.user.role === "superadmin" ? users : users.filter((u: any) => u.role !== "superadmin");
      const emps: any[] = await queryDB(
        "SELECT id, employee_id, name, designation, department, email, personal_email, is_active FROM all_employees WHERE user_id IS NULL"
      );
      const low = (s: any) => String(s || "").trim().toLowerCase();
      const FILLER = new Set(["md", "mohammad", "mohammed", "muhammad", "mohd", "mst", "mosammat", "mosamat", "most", "sree", "sri", "shri", "engr", "dr", "mr", "mrs", "ms", "sk", "sheikh"]);
      const nameKey = (s: any) =>
        String(s || "").toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter((w) => w && !FILLER.has(w)).sort().join(" ");
      const candidates = (u: any): { emp: any; why: string }[] => {
        const email = low(u.email);
        const uname = low(u.username);
        const nk = nameKey(u.name);
        const byEmail = email ? emps.filter((e) => low(e.email) === email || low(e.personal_email) === email) : [];
        if (byEmail.length) return byEmail.map((emp) => ({ emp, why: "same email" }));
        const byId = uname ? emps.filter((e) => low(e.employee_id) === uname) : [];
        if (byId.length) return byId.map((emp) => ({ emp, why: "Employee ID = username" }));
        const byName = nk.length >= 3 ? emps.filter((e) => nameKey(e.name) === nk) : [];
        return byName.map((emp) => ({ emp, why: "same name" }));
      };
      const found = visible.map((u: any) => ({ u, c: candidates(u) }));
      // An Employee two logins point at is nobody's suggestion.
      const claims = new Map<number, number>();
      for (const f of found) if (f.c.length === 1) claims.set(Number(f.c[0].emp.id), (claims.get(Number(f.c[0].emp.id)) || 0) + 1);
      const rows = found
        .map(({ u, c }) => {
          const one = c.length === 1 && claims.get(Number(c[0].emp.id)) === 1 ? c[0] : null;
          return {
            user: { id: Number(u.id), name: u.name, email: u.email || null, username: u.username || null, role: u.role },
            suggestion: one
              ? { id: Number(one.emp.id), employee_id: one.emp.employee_id || null, name: one.emp.name, designation: one.emp.designation || null, department: one.emp.department || null, is_active: !!Number(one.emp.is_active), why: one.why }
              : null,
            candidates: c.length
          };
        })
        .sort((a, b) => Number(!!b.suggestion) - Number(!!a.suggestion) || String(a.user.name || "").localeCompare(String(b.user.name || "")));
      res.json({
        rows,
        employees: emps
          .map((e) => ({ id: Number(e.id), employee_id: e.employee_id || null, name: e.name, designation: e.designation || null, department: e.department || null, is_active: !!Number(e.is_active) }))
          .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Resolves a submitted department_id (Admin Panel -> Departments) into the
  // pair actually written to all_employees — falls back to the legacy
  // free-text `department` field when no department_id is given (old API
  // callers/import scripts that predate the Departments table), and to
  // null/null when neither is given. `department` is kept in sync with the
  // Department's own name (mirrored, not dropped) so every existing reader
  // that only ever knew about the free-text column — Notices targeting,
  // Attendance Reports, this panel's own search/filter — keeps working
  // unchanged; department_id is the new source of truth for the Supervisor/
  // Approval Workflow wiring (see resolveDepartmentSupervisor).
  async function resolveEmployeeDepartment(body: any): Promise<{ department_id: number | null; department_name: string | null }> {
    const departmentId = body.department_id ? Number(body.department_id) : null;
    if (departmentId) {
      const rows = await queryDB("SELECT id, name FROM departments WHERE id = ?", [departmentId]);
      if (rows.length > 0) return { department_id: Number(rows[0].id), department_name: rows[0].name };
    }
    const legacyText = body.department && String(body.department).trim() ? String(body.department).trim() : null;
    return { department_id: null, department_name: legacyText };
  }

  // Exact same shape as resolveEmployeeDepartment above, for Branch (Admin
  // Panel -> Branches — which of an Employee's own Holiday Calendars, Head
  // Office or Project site, applies to them is driven entirely by their
  // Branch's branch_type, see getEmployeeBranchTypeMap in holidayRoutes.ts).
  // `branch` is kept in sync with the resolved Branch's own name (mirrored,
  // not dropped) for every existing reader that only ever knew the free-text
  // column — same reasoning as department/department_id.
  async function resolveEmployeeBranch(body: any): Promise<{ branch_id: number | null; branch_name: string | null; branch_type?: string | null }> {
    const branchId = body.branch_id ? Number(body.branch_id) : null;
    if (branchId) {
      const rows = await queryDB("SELECT * FROM branches WHERE id = ?", [branchId]);
      if (rows.length > 0) return { branch_id: Number(rows[0].id), branch_name: rows[0].branch_name, branch_type: rows[0].branch_type };
    }
    const legacyText = body.branch && String(body.branch).trim() ? String(body.branch).trim() : null;
    return { branch_id: null, branch_name: legacyText };
  }

  // create_login (optional): when true, a users row is created in the SAME
  // request as the all_employees row and linked via all_employees.user_id —
  // this is how "adding an Employee" can also make them a User with their own
  // login, instead of the two always being separate (see all_employees'
  // schema.sql comment). login_email/login_username/login_password drive the
  // new account; login_email falls back to the Employee's own `email` field
  // when not given separately, since most companies log in with the same
  // work email already on the directory row. Mirrors POST /api/users' own
  // validation (password length, duplicate email/username) so a bad login
  // request fails BEFORE the Employee row is ever inserted — never leaves a
  // half-created Employee-with-broken-login behind.
  //
  // login_project_ids/login_module_keys (optional, only used when create_login
  // is true): lets the same request that creates the login also grant Project
  // Access (user_project_permissions — same table/shape PUT /api/users/:id/
  // projects writes) and Admin Panel Module Access (admin_module_permissions —
  // same table PUT /api/users/:id/module-permissions writes), instead of
  // requiring a second trip to Admin Panel -> Users afterward. Module grants
  // stay Superadmin-only, same as that dedicated endpoint — a plain Admin
  // (even with the "employees" module) can still create the login and set
  // Project Access, but login_module_keys is silently ignored for them.
  // Office Attendance (ZKTeco) device PIN — the number this Employee is
  // enrolled under on the office terminals, which is how their punches in
  // zk_attendance_logs are matched to them (see zkSync.ts). Only touched when
  // the request actually carries zk_device_pin, so older callers that never
  // send it leave an existing PIN alone. Returns an error message for a PIN
  // already given to someone else (the column is UNIQUE), null when fine.
  async function checkZkDevicePin(body: any, employeeId: number | null): Promise<{ set: boolean; pin: string | null; error: string | null }> {
    if (!body || !Object.prototype.hasOwnProperty.call(body, "zk_device_pin")) return { set: false, pin: null, error: null };
    const pin = body.zk_device_pin != null && String(body.zk_device_pin).trim() ? String(body.zk_device_pin).trim().slice(0, 20) : null;
    if (pin) {
      const taken = await queryDB("SELECT id, name FROM all_employees WHERE zk_device_pin = ?", [pin]);
      const other = taken.find((r: any) => Number(r.id) !== Number(employeeId));
      if (other) return { set: true, pin, error: `Attendance Device PIN ${pin} is already used by ${other.name}.` };
    }
    return { set: true, pin, error: null };
  }

  app.post("/api/employees", authenticateToken, requireAdmin, requireModule("employees"), async (req: any, res) => {
    try {
      const { employee_id, name, designation, department, department_id, email, phone, is_active, create_login, login_email, login_username, login_password, login_project_ids, login_module_keys } = req.body;
      if (!name || !String(name).trim()) return res.status(400).json({ error: "Name is required" });
      const fieldBad = employeeFieldProblem(req.body || {}, todayInDhaka());
      if (fieldBad) return res.status(400).json({ error: fieldBad });
      // What a new employee's record can't be without (30 Dec 2026). Edit doesn't ask: older records may lack some.
      const has = (k: string) => String(req.body[k] ?? "").trim() !== "";
      const lacking = [
        ["Employee ID", has("employee_id")],
        ["Designation", has("designation")],
        ["Department", has("department_id") || has("department")],
        ["Joining Date", has("joining_date")],
        ["Gender", has("gender")],
        ["Date of Birth", has("date_of_birth")],
        ["Branch", has("branch_id") || has("branch")],
        ["Job Base", has("job_base")],
        ["Employment Category", has("employment_category")]
      ].filter(([, ok]) => !ok).map(([label]) => label);
      if (lacking.length) return res.status(400).json({ error: `Still needed: ${lacking.join(", ")}.` });
      const emergency = readEmergencyContacts(req.body.emergency_contacts || []);
      if ("error" in emergency) return res.status(400).json({ error: emergency.error });
      const zkPin = await checkZkDevicePin(req.body, null);
      if (zkPin.error) return res.status(400).json({ error: zkPin.error });
      // Device PIN left blank: the Employee ID is the PIN (it's what HR
      // enrols them under on the ZKT machine). Taken by someone else -> say
      // so, so HR types the right one instead of the punches going to them.
      if (!zkPin.pin) {
        const code = employee_id != null ? String(employee_id).trim() : "";
        if (code && code.length <= 20) {
          const taken = await queryDB("SELECT id, name FROM all_employees WHERE zk_device_pin = ?", [code]);
          if (taken.length) {
            return res.status(400).json({ error: `Attendance Device PIN ${code} (the Employee ID, used when the PIN is left blank) is already used by ${taken[0].name}. Type this employee's Device PIN.` });
          }
          zkPin.set = true;
          zkPin.pin = code;
        }
      }
      // The Employee ID is also the Login ID (EmployeeLoginId.ts): never twice —
      // except the login with that Login ID that has no employee record: that
      // is this person, and the new employee is linked to it (below).
      const orphanLogin = await orphanLoginForEmployeeId(queryDB, employee_id);
      const idClash = await employeeIdConflict(queryDB, employee_id, orphanLogin ? { userId: orphanLogin } : {});
      if (idClash) return res.status(409).json({ error: idClash });
      if (orphanLogin && create_login) {
        return res.status(409).json({ code: "has_login", error: `${String(employee_id).trim()} already has a login (with no employee record). Save without "Also create a login account" — the employee is linked to that login.` });
      }
      const branch = await resolveEmployeeBranch(req.body);

      // A new employee is complete from the first day (30 Dec 2026): a Direct Supervisor (who their requests go to), a
      // login when they are Active, and where that login may check in. The first person of a company has nobody to pick.
      const willBeActive = !(is_active === false || isSeparatedJobStatus(req.body.job_status));
      const supervisorId = Number(req.body.supervisor_id) || null;
      if (supervisorId) {
        const s: any[] = await queryDB("SELECT id, is_active FROM all_employees WHERE id = ?", [supervisorId]);
        if (!s.length) return res.status(400).json({ error: "Selected supervisor was not found in the Employee list." });
        if (!Number(s[0].is_active)) return res.status(400).json({ error: "The selected Supervisor is not an active employee." });
      } else if ((await queryDB("SELECT id FROM all_employees WHERE is_active = 1 LIMIT 1")).length) {
        return res.status(400).json({ error: "Set the Supervisor (Supervisor tab) before adding the employee." });
      }
      const supervisorFrom = req.body.supervisor_effective_date ? String(req.body.supervisor_effective_date).trim().slice(0, 10) : null;
      if (supervisorFrom && !/^\d{4}-\d{2}-\d{2}$/.test(supervisorFrom)) return res.status(400).json({ error: "The Supervisor's Effective Date must be YYYY-MM-DD." });
      if (willBeActive && !create_login && !orphanLogin) {
        return res.status(400).json({ error: 'An active employee needs a login: turn on "Also create a login account for this employee".' });
      }
      // Their team (optional): left blank, the new-joiner rules or the "everyone else" team decide, as before.
      const rawTeam = req.body.team_id;
      const teamId = rawTeam === null || rawTeam === undefined || rawTeam === "" ? null : Number(rawTeam);
      if (teamId !== null) {
        const problem = !willBeActive ? { status: 400, error: "Only an active employee can be in a team." } : await newEmployeeTeamProblem(queryDB, hasModuleLayer, req.user, teamId, !!(create_login || orphanLogin));
        if (problem) return res.status(problem.status).json({ error: problem.error });
      }
      const checkIn = req.body.check_in;
      let checkInRows: { project_id: number; valid_from: string | null; valid_to: string | null }[] = [];
      if (create_login || orphanLogin) {
        if (!checkIn || !["any", "list", "branch"].includes(checkIn.mode)) return res.status(400).json({ error: "Set where they may check in (Check-in tab) before adding the employee." });
        if (checkIn.mode === "branch" && !branch.branch_id) return res.status(400).json({ error: 'Check-in is "Their Branch": pick the Branch (Status tab).' });
        if (checkIn.mode === "list") {
          const clean = await cleanAttendanceProjects(queryDB, checkIn.projects);
          if ("error" in clean) return res.status(400).json({ error: clean.error });
          if (!clean.rows.length) return res.status(400).json({ error: "Add at least one check-in project (Check-in tab)." });
          checkInRows = clean.rows;
        }
      }

      let newUserId: number | null = null;
      let grantedProjectIds: number[] = [];
      let grantedModuleKeys: string[] = [];

      if (create_login) {
        const loginEmail = (login_email && String(login_email).trim()) || (email && String(email).trim()) || null;
        // Login ID = the Employee ID; a typed username only when there is none.
        const loginUsername =
          (employee_id && String(employee_id).trim()) || (login_username && String(login_username).trim() ? String(login_username).trim() : null);
        if (!loginEmail && !loginUsername) {
          return res.status(400).json({ error: "Give the employee an Employee ID (their Login ID) to create a login." });
        }
        const pwBad = passwordProblem(login_password, { email: loginEmail, username: loginUsername, name });
        if (pwBad) {
          return res.status(400).json({ error: pwBad });
        }
        if (loginEmail) {
          const existingEmail = await queryDB("SELECT id FROM users WHERE email = ?", [loginEmail]);
          if (existingEmail.length > 0) return res.status(400).json({ error: "That login email is already registered." });
        }
        if (loginUsername) {
          const existingUsername = await queryDB("SELECT id FROM users WHERE username = ?", [loginUsername]);
          if (existingUsername.length > 0) return res.status(400).json({ error: "That Login ID is already used by another account." });
        }

        const password_hash = await bcrypt.hash(String(login_password), 10);
        const userResult = await queryDB(
          "INSERT INTO users (name, email, username, password_hash, role) VALUES (?, ?, ?, ?, 'user')",
          [String(name).trim(), loginEmail, loginUsername, password_hash]
        );
        newUserId = userResult.insertId;

        // Project Access — open to any Admin who reached this endpoint (same
        // rule PUT /api/users/:id/projects follows: requires the "employees"/
        // "users" module, not Superadmin specifically).
        if (Array.isArray(login_project_ids)) {
          grantedProjectIds = Array.from(new Set(login_project_ids.map((pid: any) => Number(pid)).filter((pid: number) => Number.isFinite(pid))));
          for (const pid of grantedProjectIds) {
            await queryDB("INSERT INTO user_project_permissions (user_id, project_id) VALUES (?, ?)", [newUserId, pid]);
          }
        }

        // Module Access — Superadmin-only grant, same gate PUT
        // /api/users/:id/module-permissions enforces; quietly skipped for a
        // plain Admin instead of failing the whole request.
        if (req.user.role === "superadmin" && Array.isArray(login_module_keys)) {
          grantedModuleKeys = login_module_keys.filter((m: any) => (ADMIN_MODULE_KEYS as readonly string[]).includes(m));
          for (const moduleKey of grantedModuleKeys) {
            await queryDB("INSERT INTO admin_module_permissions (user_id, module_key, company_id) VALUES (?, ?, ?)", [newUserId, moduleKey, activeCompanyId()]);
          }
        }
      }

      // Employee Info / Status / Contact tab fields — all optional, all
      // normalized the same way (trim to null, dates left as-is, booleans to
      // 0/1). See EMPLOYEE_EXT_FIELDS.
      const extColumns = EMPLOYEE_EXT_FIELDS;
      const extValues = extColumns.map((field) => normalizeEmployeeExtValue(field, req.body[field]));
      // Division is the Branch's type (BranchDivision.ts); with no Branch the typed value stays.
      if (branch.branch_id) {
        const di = extColumns.indexOf("division" as any);
        if (di >= 0) extValues[di] = divisionOfBranchType(branch.branch_type);
      }
      const dept = await resolveEmployeeDepartment(req.body);

      const columns = ["employee_id", "name", "designation", "department", "department_id", "branch", "branch_id", "email", "phone", "is_active", "user_id", ...extColumns];
      const placeholders = columns.map(() => "?").join(", ");
      const values = [
        employee_id && String(employee_id).trim() ? String(employee_id).trim() : null,
        String(name).trim(),
        designation && String(designation).trim() ? String(designation).trim() : null,
        dept.department_name,
        dept.department_id,
        branch.branch_name,
        branch.branch_id,
        email && String(email).trim() ? String(email).trim() : null,
        phone && String(phone).trim() ? String(phone).trim() : null,
        // Resigned / Terminated / Inactive (or an imported Hold / Regain) is never active.
        is_active === false || isSeparatedJobStatus(req.body.job_status) ? 0 : 1,
        newUserId,
        ...extValues
      ];
      const result = await queryDB(
        `INSERT INTO all_employees (${columns.join(", ")}) VALUES (${placeholders})`,
        values
      );
      if (zkPin.set && zkPin.pin) {
        await queryDB("UPDATE all_employees SET zk_device_pin = ? WHERE id = ?", [zkPin.pin, result.insertId]);
      }
      {
        const ext: any[] = (await queryDB("SELECT extension_no FROM all_employees WHERE id = ?", [result.insertId]).catch(() => [])) || [];
        if (await logExtensionChange(queryDB, Number(result.insertId), null, ext[0]?.extension_no, Number(req.user?.id) || null, "New Employee")) clearEmployeeDirectoryCache();
      }
      if (!newUserId && orphanLogin && (await autoLinkByEmployeeId(queryDB, Number(result.insertId)))) newUserId = orphanLogin;
      if (teamId !== null) await putInTeam(queryDB, Number(result.insertId), teamId);
      if (supervisorId) {
        await queryDB("INSERT INTO employee_supervisors (employee_id, supervisor_id, effective_date, is_direct) VALUES (?, ?, ?, 1)", [Number(result.insertId), supervisorId, supervisorFrom]);
        requestApprovalReconcile();
      }
      await saveEmergencyContacts(queryDB, Number(result.insertId), emergency.contacts, Number(req.user?.id) || null, todayInDhaka(), false);
      if (newUserId && (create_login || orphanLogin)) {
        if (checkIn.mode === "branch") await queryDB("UPDATE users SET attendance_projects_by_branch = 1 WHERE id = ?", [newUserId]);
        else await replaceAttendanceProjectList(queryDB, newUserId, checkInRows, Number(req.user?.id));
      }
      const simGiven = await linkContactToSim(queryDB, Number(result.insertId), Number(req.user?.id) || null);
      res.status(201).json({ id: result.insertId, supervisor_has_login: supervisorId ? await supervisorHasLogin(supervisorId) : null, sim_given: simGiven, user_id: newUserId, project_ids: grantedProjectIds, module_keys: grantedModuleKeys });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Personal Contact: the two emergency numbers of the form (EmergencyContacts.ts).
  app.get("/api/employees/:id(\\d+)/emergency-contacts", authenticateToken, requireAdmin, requireModule("employees"), async (req: any, res) => {
    try {
      if (!(await queryDB("SELECT id FROM all_employees WHERE id = ?", [Number(req.params.id)])).length) return res.status(404).json({ error: "Employee not found" });
      res.json(await emergencyContactsOf(queryDB, Number(req.params.id)));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Under Contact No. in the form: is this number a SIM in SIM Management, and whose.
  app.get("/api/employees/contact-sim", authenticateToken, requireAdmin, requireModule("employees"), async (req: any, res) => {
    try {
      res.json(await contactSimStatus(queryDB, String(req.query.phone || "").slice(0, 60), Number(req.query.employee_id) || null));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The numbers Contact No. can be picked from: number, operator and type only — no limit or bill.
  app.get("/api/employees/sim-stock", authenticateToken, requireAdmin, requireModule("employees"), requireModuleLayer("employees", "emp_sim_pick"), async (req: any, res) => {
    try {
      res.json(await simsInStock(queryDB, Number(req.query.employee_id) || null));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The days themselves are shown to whoever may work with the Joiner & Probation rules.
  const maySeeLeave = async (user: any): Promise<boolean> => {
    if (user?.role === "superadmin") return true;
    const rows: any[] = (await queryDB("SELECT can_manage_leave FROM users WHERE id = ?", [Number(user?.id)]).catch(() => [])) || [];
    return !!Number(rows[0]?.can_manage_leave || 0) && (await getModulePermissionLayersForModule(Number(user.id), "leave_manage")).includes("joiner_rules");
  };

  app.put("/api/employees/:id", authenticateToken, requireAdmin, requireModule("employees"), async (req: any, res) => {
    try {
      // Catch up any future-dated Transfer whose Effective Date has arrived
      // BEFORE reading `existing`, so the history's FROM values are the true
      // current state (and a due-but-unapplied Transfer can't land later and
      // silently overwrite this edit) — same reasoning as POST /transfer.
      await applyDueEmployeeTransfers(queryDB, todayInDhaka());

      const id = Number(req.params.id);
      const existing = await queryDB("SELECT * FROM all_employees WHERE id = ?", [id]);
      if (existing.length === 0) return res.status(404).json({ error: "Employee not found" });

      const { employee_id, name, designation, department, department_id, email, phone, is_active } = req.body;
      if (!name || !String(name).trim()) return res.status(400).json({ error: "Name is required" });
      const fieldBad = employeeFieldProblem(req.body || {}, todayInDhaka(), existing[0]);
      if (fieldBad) return res.status(400).json({ error: fieldBad });
      const emergency = req.body.emergency_contacts === undefined ? null : readEmergencyContacts(req.body.emergency_contacts);
      if (emergency && "error" in emergency) return res.status(400).json({ error: emergency.error });
      const zkPin = await checkZkDevicePin(req.body, id);
      if (zkPin.error) return res.status(400).json({ error: zkPin.error });
      if (String(employee_id ?? "").trim().toLowerCase() !== String(existing[0].employee_id ?? "").trim().toLowerCase()) {
        const orphanLogin = existing[0].user_id ? null : await orphanLoginForEmployeeId(queryDB, employee_id);
        const idClash = await employeeIdConflict(queryDB, employee_id, { employeeRowId: id, userId: existing[0].user_id || orphanLogin || null });
        if (idClash) return res.status(409).json({ error: idClash });
      }
      const branch = await resolveEmployeeBranch(req.body);

      const extColumns = EMPLOYEE_EXT_FIELDS;
      const extValues = extColumns.map((field) => normalizeEmployeeExtValue(field, req.body[field]));
      // Division is the Branch's type (BranchDivision.ts); with no Branch the typed value stays.
      if (branch.branch_id) {
        const di = extColumns.indexOf("division" as any);
        if (di >= 0) extValues[di] = divisionOfBranchType(branch.branch_type);
      }
      const dept = await resolveEmployeeDepartment(req.body);
      const setClause = ["employee_id = ?", "name = ?", "designation = ?", "department = ?", "department_id = ?", "branch = ?", "branch_id = ?", "email = ?", "phone = ?", "is_active = ?", ...extColumns.map((c) => `${c} = ?`)].join(", ");

      const newEmployeeCode = employee_id && String(employee_id).trim() ? String(employee_id).trim() : null;
      const newName = String(name).trim();
      const newDesignation = designation && String(designation).trim() ? String(designation).trim() : null;
      const newEmail = email && String(email).trim() ? String(email).trim() : null;
      const newPhone = phone && String(phone).trim() ? String(phone).trim() : null;
      // Resigned / Terminated / Inactive (or an imported Hold / Regain) is never active.
      const newIsActive = is_active === false || isSeparatedJobStatus(req.body.job_status) ? 0 : 1;

      // Another Department can mean another team Supervisor.
      let deptWaiting: Awaited<ReturnType<typeof waitingRequests>> = [];
      if (Number(dept.department_id || 0) !== Number(existing[0].department_id || 0)) {
        deptWaiting = await waitingRequests([id], () => queryDB("UPDATE all_employees SET department_id = ? WHERE id = ?", [dept.department_id, id]));
        if (deptWaiting.length && !parseWaitingChoice(req.body.waiting)) throw new WaitingChoiceNeeded(deptWaiting);
      }

      // Audit trail — Department/Designation changes go to employee_transfers
      // (so they appear in the same Transfer History as a Transfer-modal
      // change), every other changed field to employee_change_log. Recorded
      // before the UPDATE, same order as POST /transfer. See
      // recordEmployeeEditHistory in EmployeeTransferRoutes.ts.
      const after: Record<string, any> = {
        employee_id: newEmployeeCode,
        name: newName,
        email: newEmail,
        phone: newPhone,
        is_active: newIsActive,
        branch: branch.branch_name,
        branch_id: branch.branch_id,
        department_id: dept.department_id,
        department: dept.department_name,
        designation: newDesignation
      };
      extColumns.forEach((c, i) => { after[c] = extValues[i]; });
      await recordEmployeeEditHistory(queryDB, {
        employeeId: id,
        before: existing[0],
        after,
        trackedFields: ["employee_id", "name", "email", "phone", "is_active", "branch", "branch_id", ...extColumns],
        actionBy: req.user?.id ?? null,
        today: todayInDhaka()
      });

      await queryDB(
        `UPDATE all_employees SET ${setClause} WHERE id = ?`,
        [
          newEmployeeCode,
          newName,
          newDesignation,
          dept.department_name,
          dept.department_id,
          branch.branch_name,
          branch.branch_id,
          newEmail,
          newPhone,
          newIsActive,
          ...extValues,
          id
        ]
      );
      if (emergency && "contacts" in emergency) await saveEmergencyContacts(queryDB, id, emergency.contacts, Number(req.user?.id) || null, todayInDhaka(), true);
      if (deptWaiting.length) await settleWaiting(deptWaiting, parseWaitingChoice(req.body.waiting)!, req.user?.id ?? null);
      // Set inactive here: requests waiting on them move on (approvalReconcile.ts).
      requestApprovalReconcile();
      if (zkPin.set && (existing[0].zk_device_pin ?? null) !== zkPin.pin) {
        await queryDB("UPDATE all_employees SET zk_device_pin = ? WHERE id = ?", [zkPin.pin, id]);
      }
      {
        const ext: any[] = (await queryDB("SELECT extension_no FROM all_employees WHERE id = ?", [id]).catch(() => [])) || [];
        if (await logExtensionChange(queryDB, id, existing[0].extension_no, ext[0]?.extension_no, Number(req.user?.id) || null, "Employees → Edit")) clearEmployeeDirectoryCache();
      }
      // A new Employee ID becomes the login's Login ID too.
      await syncEmployeeLoginId(queryDB, id, existing[0].employee_id);
      // No login yet, and one has this Employee ID as its Login ID: link it.
      if (!existing[0].user_id) await autoLinkByEmployeeId(queryDB, id);
      const simGiven = await linkContactToSim(queryDB, id, Number(req.user?.id) || null);
      // Probation <-> confirmed: the Leave balance moves with the Job Base. The
      // date counts only when it was changed in this save (else it is the old one).
      const effWas = String(existing[0].job_base_effective_date ?? "").slice(0, 10);
      const effNow = String(after.job_base_effective_date ?? "").slice(0, 10);
      const leave = await jobBaseLeaveChanged({ employeeId: id, before: existing[0].job_base, after: after.job_base, effectiveDate: effNow && effNow !== effWas ? effNow : null, actorId: Number(req.user?.id) || null });
      res.json({ success: true, sim_given: simGiven, leave_note: leave?.items.length ? ((await maySeeLeave(req.user)) ? leaveChangeText(leave) : "Their leave balance was updated with the Job Base.") : "" });
    } catch (err: any) {
      if (askedForChoice(res, err)) return;
      res.status(500).json({ error: err.message });
    }
  });

  // Only an Employee with no pay or service records can be deleted (one
  // added by mistake); anyone else is marked Resigned / Terminated, which
  // keeps their salary runs, advances, letters… (EmployeeRecordsGuard.ts).
  // Needs the explicit Employees layer "Delete employee records".
  app.delete("/api/employees/:id", authenticateToken, requireAdmin, requireModule("employees"), requireModuleLayer("employees", "employee_delete"), async (req, res) => {
    try {
      const id = Number(req.params.id);
      const existing = await queryDB("SELECT * FROM all_employees WHERE id = ?", [id]);
      if (existing.length === 0) return res.status(404).json({ error: "Employee not found" });
      const kept = await keptRecordsOf(queryDB, id);
      if (kept.length) {
        const list = kept.map((k) => `${k.count} ${k.label}${k.count === 1 ? "" : "s"}`).join(", ");
        return res.status(409).json({
          error: `${existing[0].name || "This employee"} has ${list}, which must be kept. Set their Job Status to Resigned or Terminated instead of deleting.`,
          kept
        });
      }
      await queryDB("DELETE FROM all_employees WHERE id = ?", [id]);
      res.json({ success: true });
    } catch (err: any) {
      // The database's own guard (ON DELETE RESTRICT) caught a record we
      // didn't count.
      if (err?.code === "ER_ROW_IS_REFERENCED_2" || err?.errno === 1451) {
        return res.status(409).json({ error: "This employee has records that must be kept. Set their Job Status to Resigned or Terminated instead of deleting." });
      }
      res.status(500).json({ error: err.message });
    }
  });

  // Supervisor tab (Admin Panel -> Employees -> Edit -> Supervisor). The
  // Supervisor is always another row picked from the same all_employees
  // list — never typed free-hand — so these endpoints only ever store
  // supervisor_id, never a name. A given employee can be changed to a
  // different supervisor, or have one added/removed, at any time.
  app.get("/api/employees/:id/supervisors", authenticateToken, requireAdmin, requireModule("employees"), async (req, res) => {
    try {
      const id = Number(req.params.id);
      const rows = await queryDB(
        `SELECT es.id, es.employee_id, es.supervisor_id, es.effective_date, es.is_direct,
                s.name AS supervisor_name, s.employee_id AS supervisor_employee_code
         FROM employee_supervisors es
         JOIN all_employees s ON s.id = es.supervisor_id
         WHERE es.employee_id = ?
         ORDER BY es.effective_date DESC, es.id DESC`,
        [id]
      );
      res.json(rows.map((r: any) => ({
        id: r.id,
        employee_id: r.employee_id,
        supervisor_id: r.supervisor_id,
        supervisor_name: r.supervisor_name,
        supervisor_employee_code: r.supervisor_employee_code || null,
        effective_date: r.effective_date,
        is_direct: !!Number(r.is_direct)
      })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // One Direct Supervisor per employee: it is who their requests go to, so
  // saving one makes any other row an "other" supervisor (24 Dec 2026: a second
  // Direct row left the list showing one person and the requests with another).
  const onlyDirect = (employeeId: number, rowId: number) =>
    queryDB("UPDATE employee_supervisors SET is_direct = 0 WHERE employee_id = ? AND id <> ? AND is_direct = 1", [employeeId, rowId]);
  // A Direct Supervisor without a login can't receive requests: the screen says so.
  const supervisorHasLogin = async (supId: number) =>
    !!Number((((await queryDB("SELECT user_id FROM all_employees WHERE id = ?", [supId])) || [])[0] || {}).user_id);

  // Requests still waiting on someone else than this employee's Supervisor,
  // and handing them over (or not) without changing the Supervisor again.
  app.get("/api/employees/:id/waiting-requests", authenticateToken, requireAdmin, requireModule("employees"), async (req, res) => {
    try {
      if (!(await queryDB("SELECT id FROM all_employees WHERE id = ?", [Number(req.params.id)])).length) return res.status(404).json({ error: "Employee not found" });
      res.json(await waitingRequests([Number(req.params.id)]));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post("/api/employees/:id/waiting-requests", authenticateToken, requireAdmin, requireModule("employees"), async (req: any, res) => {
    try {
      if (!(await queryDB("SELECT id FROM all_employees WHERE id = ?", [Number(req.params.id)])).length) return res.status(404).json({ error: "Employee not found" });
      const choice = parseWaitingChoice(req.body?.waiting);
      if (!choice) return res.status(400).json({ error: "Choose who decides the waiting requests." });
      res.json(await settleWaiting(await waitingRequests([Number(req.params.id)]), choice, req.user?.id ?? null));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/employees/:id/supervisors", authenticateToken, requireAdmin, requireModule("employees"), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const { supervisor_id, effective_date, is_direct } = req.body;
      const supId = Number(supervisor_id);
      if (!supId || !Number.isFinite(supId)) return res.status(400).json({ error: "Please select an employee as the Supervisor." });
      if (supId === id) return res.status(400).json({ error: "An employee cannot be their own supervisor." });

      const employeeExists = await queryDB("SELECT id FROM all_employees WHERE id = ?", [id]);
      if (employeeExists.length === 0) return res.status(404).json({ error: "Employee not found" });
      const supExists = await queryDB("SELECT id FROM all_employees WHERE id = ?", [supId]);
      if (supExists.length === 0) return res.status(400).json({ error: "Selected supervisor was not found in the Employee list." });

      const from = effective_date && String(effective_date).trim() ? String(effective_date).trim() : null;
      // Already in the list: that row is changed, not added twice.
      const same = await queryDB("SELECT id FROM employee_supervisors WHERE employee_id = ? AND supervisor_id = ? ORDER BY is_direct DESC, id DESC", [id, supId]);
      const rowId = await saveWithWaitingChoice([id], req.body.waiting, req.user?.id ?? null, async () => {
        let row = Number(same[0]?.id || 0);
        if (row) await queryDB("UPDATE employee_supervisors SET effective_date = COALESCE(?, effective_date), is_direct = ? WHERE id = ?", [from, is_direct ? 1 : 0, row]);
        else row = Number((await queryDB("INSERT INTO employee_supervisors (employee_id, supervisor_id, effective_date, is_direct) VALUES (?, ?, ?, ?)", [id, supId, from, is_direct ? 1 : 0])).insertId);
        if (is_direct) await onlyDirect(id, row);
        return row;
      });
      requestApprovalReconcile();
      res.status(201).json({ id: rowId, has_login: await supervisorHasLogin(supId) });
    } catch (err: any) {
      if (askedForChoice(res, err)) return;
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/employees/:id/supervisors/:supervisorRowId", authenticateToken, requireAdmin, requireModule("employees"), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const rowId = Number(req.params.supervisorRowId);
      const { supervisor_id, effective_date, is_direct } = req.body;
      const supId = Number(supervisor_id);
      if (!supId || !Number.isFinite(supId)) return res.status(400).json({ error: "Please select an employee as the Supervisor." });
      if (supId === id) return res.status(400).json({ error: "An employee cannot be their own supervisor." });

      const existing = await queryDB("SELECT id FROM employee_supervisors WHERE id = ? AND employee_id = ?", [rowId, id]);
      if (existing.length === 0) return res.status(404).json({ error: "Supervisor record not found" });

      await saveWithWaitingChoice([id], req.body.waiting, req.user?.id ?? null, async () => {
        await queryDB("UPDATE employee_supervisors SET supervisor_id = ?, effective_date = ?, is_direct = ? WHERE id = ?", [
          supId,
          effective_date && String(effective_date).trim() ? String(effective_date).trim() : null,
          is_direct ? 1 : 0,
          rowId
        ]);
        if (is_direct) await onlyDirect(id, rowId);
      });
      requestApprovalReconcile();
      res.json({ success: true, has_login: await supervisorHasLogin(supId) });
    } catch (err: any) {
      if (askedForChoice(res, err)) return;
      res.status(500).json({ error: err.message });
    }
  });

  app.delete("/api/employees/:id/supervisors/:supervisorRowId", authenticateToken, requireAdmin, requireModule("employees"), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const rowId = Number(req.params.supervisorRowId);
      const existing = await queryDB("SELECT id FROM employee_supervisors WHERE id = ? AND employee_id = ?", [rowId, id]);
      if (existing.length === 0) return res.status(404).json({ error: "Supervisor record not found" });
      await saveWithWaitingChoice([id], req.body?.waiting, req.user?.id ?? null, () => queryDB("DELETE FROM employee_supervisors WHERE id = ?", [rowId]));
      requestApprovalReconcile();
      res.json({ success: true });
    } catch (err: any) {
      if (askedForChoice(res, err)) return;
      res.status(500).json({ error: err.message });
    }
  });

  // ==========================================================================
  // Payment Accounts (Admin Panel -> Employees -> Edit -> Payment tab) — an
  // Employee's Net Salary payroll disbursement split across any number of
  // Bank/MFS accounts, each carrying a percentage. Read by Run Payroll's
  // Preview & Calculate + Submit steps (PayrollRoutes.ts) to build each
  // employee's payment_split; a payroll row's own split is a SNAPSHOT taken
  // at generation time (payroll_payment_splits), so editing an employee's
  // accounts here never rewrites a past, already-generated payroll.
  // ==========================================================================
  app.get("/api/employees/:id/payment-accounts", authenticateToken, requireAdmin, requireModule("employees"), async (req, res) => {
    try {
      const id = Number(req.params.id);
      const rows = await queryDB(
        "SELECT * FROM employee_payment_accounts WHERE employee_id = ? ORDER BY sort_order ASC, id ASC",
        [id]
      );
      res.json(
        rows.map((r: any) => ({
          id: r.id,
          employee_id: r.employee_id,
          account_type: r.account_type,
          account_label: r.account_label,
          bank_name: r.bank_name,
          branch_name: r.branch_name,
          provider: r.provider,
          account_number: r.account_number,
          routing_number: r.routing_number || null,
          account_name: r.account_name || null,
          percentage: Number(r.percentage),
          is_active: !!Number(r.is_active),
          sort_order: Number(r.sort_order)
        }))
      );
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Audit trail for the salary accounts: every add / change / removal goes to
  // employee_change_log (field "payment_account", old → new, who), and the
  // employee is told — changing where a salary is paid is the classic
  // payroll-fraud step, so it must never happen silently.
  const paymentAccountText = (r: any): string | null => {
    if (!r) return null;
    const type = r.account_type === "mfs" ? "MFS" : r.account_type === "cash" ? "Cash" : "Bank";
    const where = [r.bank_name || r.provider, r.branch_name].filter(Boolean).join(", ");
    const tail = Number(r.is_active ?? 1) ? "" : " (inactive)";
    const extra = [r.routing_number ? `routing ${r.routing_number}` : "", r.account_name ? `name ${r.account_name}` : ""].filter(Boolean).join(", ");
    return `${type} "${r.account_label || ""}"${where ? ` ${where}` : ""}${r.account_number ? ` ${r.account_number}` : ""}${extra ? ` (${extra})` : ""} — ${Number(r.percentage)}%${tail}`;
  };
  async function logPaymentAccountChange(employeeId: number, before: any, after: any, actorId: number) {
    const oldText = paymentAccountText(before);
    const newText = paymentAccountText(after);
    if (oldText === newText) return;
    await queryDB("INSERT INTO employee_change_log (employee_id, field_name, old_value, new_value, action_by) VALUES (?, 'payment_account', ?, ?, ?)", [
      employeeId,
      oldText,
      newText,
      actorId || null
    ]).catch((err: any) => console.warn("⚠️ Could not log a payment account change: " + err.message));
    const emp: any[] = await queryDB("SELECT user_id FROM all_employees WHERE id = ?", [employeeId]).catch(() => []);
    const uid = Number(emp[0]?.user_id || 0);
    if (!uid || uid === Number(actorId)) return;
    const last4 = (r: any) => (r?.account_number ? `…${String(r.account_number).slice(-4)}` : "");
    const what = !before ? `A salary account ${last4(after)} was added` : !after ? `Your salary account ${last4(before)} was removed` : `Your salary account ${last4(before)} was changed${after.account_number !== before.account_number ? ` to ${last4(after)}` : ""}`;
    await createAlert(queryDB, {
      userId: uid,
      type: "hr_action",
      title: "Salary account changed",
      message: `${what}. If you didn't ask for this, tell HR right away.`,
      relatedType: "employee",
      relatedId: employeeId
    }).catch(() => {});
  }

  // Shared validation for POST/PUT below — throws with a message safe to
  // send straight back to the client.
  function validatePaymentAccountBody(body: any) {
    const accountType: "bank" | "mfs" | "cash" = body?.account_type === "mfs" ? "mfs" : body?.account_type === "cash" ? "cash" : "bank";
    let accountLabel = typeof body?.account_label === "string" ? body.account_label.trim().slice(0, 100) : "";
    // Cash has no account behind it — the label defaults, the number stays empty.
    if (accountType === "cash" && !accountLabel) accountLabel = "Cash";
    if (!accountLabel) throw new Error(accountType === "mfs" ? "Give this MFS account a label (e.g. bKash 1)." : "Give this Bank account a label (e.g. Bank 1).");
    const accountNumber = accountType === "cash" ? "" : typeof body?.account_number === "string" ? body.account_number.trim().slice(0, 100) : "";
    if (accountType !== "cash" && !accountNumber) throw new Error(accountType === "mfs" ? "Mobile/Wallet number is required." : "Account number is required.");
    const percentage = Number(body?.percentage);
    if (!Number.isFinite(percentage) || percentage <= 0 || percentage > 100) throw new Error("Percentage must be greater than 0 and at most 100.");
    // Bangladesh bank routing numbers are 9 digits; only Bank accounts have one.
    const routingNumber = accountType === "bank" && typeof body?.routing_number === "string" ? body.routing_number.replace(/\s+/g, "") : "";
    if (routingNumber && !/^\d{9}$/.test(routingNumber)) throw new Error("Routing number must be 9 digits.");
    const accountName = accountType !== "cash" && typeof body?.account_name === "string" ? body.account_name.trim().slice(0, 150) : "";
    return {
      accountType,
      accountLabel,
      bankName: accountType === "bank" && typeof body?.bank_name === "string" ? body.bank_name.trim().slice(0, 150) || null : null,
      branchName: accountType === "bank" && typeof body?.branch_name === "string" ? body.branch_name.trim().slice(0, 150) || null : null,
      provider: accountType === "mfs" && typeof body?.provider === "string" ? body.provider.trim().slice(0, 50) || null : null,
      accountNumber,
      routingNumber: routingNumber || null,
      accountName: accountName || null,
      percentage: Math.round(percentage * 100) / 100
    };
  }

  app.post("/api/employees/:id/payment-accounts", authenticateToken, requireAdmin, requireModule("employees"), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const employeeExists = await queryDB("SELECT id FROM all_employees WHERE id = ?", [id]);
      if (employeeExists.length === 0) return res.status(404).json({ error: "Employee not found" });

      const v = validatePaymentAccountBody(req.body);
      const existingActive = await queryDB("SELECT percentage FROM employee_payment_accounts WHERE employee_id = ? AND is_active = 1", [id]);
      const currentTotal = existingActive.reduce((sum: number, r: any) => sum + Number(r.percentage), 0);
      if (currentTotal + v.percentage > 100.001) {
        return res.status(400).json({ error: `Total percentage across this employee's active accounts would be ${(currentTotal + v.percentage).toFixed(2)}% — it can't exceed 100%.` });
      }

      const result = await queryDB(
        `INSERT INTO employee_payment_accounts
           (employee_id, account_type, account_label, bank_name, branch_name, provider, account_number, routing_number, account_name, percentage, is_active, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        [id, v.accountType, v.accountLabel, v.bankName, v.branchName, v.provider, v.accountNumber, v.routingNumber, v.accountName, v.percentage, existingActive.length]
      );
      const added: any[] = await queryDB("SELECT * FROM employee_payment_accounts WHERE id = ?", [result.insertId]);
      await logPaymentAccountChange(id, null, added[0], Number(req.user?.id));
      res.status(201).json({ id: result.insertId });
    } catch (err: any) {
      res.status(err.message?.includes("required") || err.message?.includes("Percentage") || err.message?.includes("label") || err.message?.includes("Routing") ? 400 : 500).json({ error: err.message });
    }
  });

  app.put("/api/employees/:id/payment-accounts/:rowId", authenticateToken, requireAdmin, requireModule("employees"), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const rowId = Number(req.params.rowId);
      const existing = await queryDB("SELECT * FROM employee_payment_accounts WHERE id = ? AND employee_id = ?", [rowId, id]);
      if (existing.length === 0) return res.status(404).json({ error: "Payment account not found" });

      const v = validatePaymentAccountBody(req.body);
      const isActive = req.body?.is_active === false ? false : true;
      if (isActive) {
        const otherActive = await queryDB("SELECT id, percentage FROM employee_payment_accounts WHERE employee_id = ? AND is_active = 1 AND id <> ?", [id, rowId]);
        const otherTotal = otherActive.reduce((sum: number, r: any) => sum + Number(r.percentage), 0);
        if (otherTotal + v.percentage > 100.001) {
          return res.status(400).json({ error: `Total percentage across this employee's active accounts would be ${(otherTotal + v.percentage).toFixed(2)}% — it can't exceed 100%.` });
        }
      }

      await queryDB(
        `UPDATE employee_payment_accounts
         SET account_type = ?, account_label = ?, bank_name = ?, branch_name = ?, provider = ?, account_number = ?, routing_number = ?, account_name = ?, percentage = ?, is_active = ?
         WHERE id = ?`,
        [v.accountType, v.accountLabel, v.bankName, v.branchName, v.provider, v.accountNumber, v.routingNumber, v.accountName, v.percentage, isActive ? 1 : 0, rowId]
      );
      const updated: any[] = await queryDB("SELECT * FROM employee_payment_accounts WHERE id = ?", [rowId]);
      await logPaymentAccountChange(id, existing[0], updated[0], Number(req.user?.id));
      res.json({ success: true });
    } catch (err: any) {
      res.status(err.message?.includes("required") || err.message?.includes("Percentage") || err.message?.includes("label") || err.message?.includes("Routing") ? 400 : 500).json({ error: err.message });
    }
  });

  app.delete("/api/employees/:id/payment-accounts/:rowId", authenticateToken, requireAdmin, requireModule("employees"), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const rowId = Number(req.params.rowId);
      const existing = await queryDB("SELECT * FROM employee_payment_accounts WHERE id = ? AND employee_id = ?", [rowId, id]);
      if (existing.length === 0) return res.status(404).json({ error: "Payment account not found" });
      await queryDB("DELETE FROM employee_payment_accounts WHERE id = ?", [rowId]);
      await logPaymentAccountChange(id, existing[0], null, Number(req.user?.id));
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Gives an ALREADY-EXISTING Employee Directory row a login account after the
  // fact — same validation/insert logic POST /api/employees' create_login
  // branch uses, just for a row that was added before this feature existed (or
  // added without the checkbox ticked at the time). No-ops with a 400 if this
  // employee already has one (all_employees.user_id already set).
  //
  // login_project_ids/login_module_keys — same optional Project Access /
  // Module Access grant POST /api/employees' create_login branch supports; see
  // the comment there. Module grants stay Superadmin-only.
  app.post("/api/employees/:id/create-login", authenticateToken, requireAdmin, requireModule("employees"), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const existing = await queryDB("SELECT * FROM all_employees WHERE id = ?", [id]);
      if (existing.length === 0) return res.status(404).json({ error: "Employee not found" });
      const employee = existing[0];
      if (employee.user_id) return res.status(400).json({ error: "This employee already has a login account." });

      const { login_email, login_username, login_password, login_project_ids, login_module_keys } = req.body;
      const loginEmail = (login_email && String(login_email).trim()) || (employee.email && String(employee.email).trim()) || null;
      // Login ID = the Employee ID (EmployeeLoginId.ts); a typed username only when there is none.
      const loginUsername =
        (employee.employee_id && String(employee.employee_id).trim()) ||
        (login_username && String(login_username).trim() ? String(login_username).trim() : null);
      if (!loginEmail && !loginUsername) {
        return res.status(400).json({ error: "Give the employee an Employee ID (their Login ID) to create a login." });
      }
      const pwBad = passwordProblem(login_password, { email: loginEmail, username: loginUsername, name: employee.name });
      if (pwBad) {
        return res.status(400).json({ error: pwBad });
      }
      if (loginEmail) {
        const existingEmail = await queryDB("SELECT id FROM users WHERE email = ?", [loginEmail]);
        if (existingEmail.length > 0) return res.status(400).json({ error: "That login email is already registered." });
      }
      if (loginUsername) {
        const existingUsername = await queryDB("SELECT id FROM users WHERE username = ?", [loginUsername]);
        if (existingUsername.length > 0) return res.status(400).json({ error: "That Login ID is already used by another account." });
      }

      const password_hash = await bcrypt.hash(String(login_password), 10);
      const userResult = await queryDB(
        "INSERT INTO users (name, email, username, password_hash, role) VALUES (?, ?, ?, ?, 'user')",
        [employee.name, loginEmail, loginUsername, password_hash]
      );
      const newUserId = userResult.insertId;
      await queryDB("UPDATE all_employees SET user_id = ? WHERE id = ?", [newUserId, id]);

      let grantedProjectIds: number[] = [];
      if (Array.isArray(login_project_ids)) {
        grantedProjectIds = Array.from(new Set(login_project_ids.map((pid: any) => Number(pid)).filter((pid: number) => Number.isFinite(pid))));
        for (const pid of grantedProjectIds) {
          await queryDB("INSERT INTO user_project_permissions (user_id, project_id) VALUES (?, ?)", [newUserId, pid]);
        }
      }

      let grantedModuleKeys: string[] = [];
      if (req.user.role === "superadmin" && Array.isArray(login_module_keys)) {
        grantedModuleKeys = login_module_keys.filter((m: any) => (ADMIN_MODULE_KEYS as readonly string[]).includes(m));
        for (const moduleKey of grantedModuleKeys) {
          await queryDB("INSERT INTO admin_module_permissions (user_id, module_key, company_id) VALUES (?, ?, ?)", [newUserId, moduleKey, activeCompanyId()]);
        }
      }

      res.status(201).json({ success: true, user_id: newUserId, project_ids: grantedProjectIds, module_keys: grantedModuleKeys });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Links an EXISTING login account to an existing Employee row — the reverse
  // situation from create-login above: the User was created first (or on its
  // own) and the matching Employee directory entry only got added afterward,
  // so the two ended up as separate, unlinked records. Sets all_employees.
  // user_id directly instead of inserting a new users row. One user can only
  // ever be linked to one Employee row, same as create-login's own 1:1
  // assumption.
  app.put("/api/employees/:id/link-user", authenticateToken, requireAdmin, requireModule("employees"), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const existing = await queryDB("SELECT * FROM all_employees WHERE id = ?", [id]);
      if (existing.length === 0) return res.status(404).json({ error: "Employee not found" });
      if (existing[0].user_id) return res.status(400).json({ error: "This employee already has a linked login account." });

      const userId = Number(req.body?.user_id);
      if (!Number.isFinite(userId)) return res.status(400).json({ error: "Select a user account to link." });

      const userRows: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [userId]);
      if (userRows.length === 0) return res.status(404).json({ error: "User not found" });
      // A plain Admin must never be able to link the Superadmin's own account,
      // even by guessing its id directly — same rule as every other per-user
      // Admin action.
      if (userRows[0].role === "superadmin" && req.user.role !== "superadmin") {
        return res.status(404).json({ error: "User not found" });
      }

      const alreadyLinked: any = await queryDB("SELECT id FROM all_employees WHERE user_id = ?", [userId]);
      if (alreadyLinked.length > 0) {
        return res.status(400).json({ error: "This user account is already linked to another employee." });
      }

      await queryDB("UPDATE all_employees SET user_id = ? WHERE id = ?", [userId, id]);
      await syncEmployeeLoginId(queryDB, id);
      res.json({ success: true, user_id: userId });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Undoes a link (either from create-login or link-user above) — in case the
  // wrong account got attached. The Employee row goes back to having no
  // user_id; the users row itself is left untouched either way.
  app.delete("/api/employees/:id/link-user", authenticateToken, requireAdmin, requireModule("employees"), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const existing = await queryDB("SELECT * FROM all_employees WHERE id = ?", [id]);
      if (existing.length === 0) return res.status(404).json({ error: "Employee not found" });
      if (!existing[0].user_id) return res.status(400).json({ error: "This employee has no linked login account." });

      await queryDB("UPDATE all_employees SET user_id = NULL WHERE id = ?", [id]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}
