/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Remote Attendance: the Projects one account may check in at.
//
// user_attendance_projects holds one row per (account, Project), each with an
// optional valid_from / valid_to (a temporary site, e.g. two weeks at Savar).
// Rules:
//  - no rows at all for an account  -> not restricted ("Any project"), the
//    account's usual Project access applies (AttendanceRoutes.ts);
//  - any rows                       -> only the Projects whose dates cover
//    the day. Rows that have run out stay listed (greyed in Module Access) but
//    no longer count, so an account whose only Project has ended can't check
//    in anywhere until an Admin adds one or clears the list.
// A Superadmin is never restricted.
//
// It replaces the single users.attendance_project_id ("Allowed project for
// check-in"): that value is copied into this table once at start-up and the
// column is no longer read for the rule. The feature-permissions endpoint
// still accepts attendance_project_id from an older screen and turns it into
// a one-row list.

import type { Express } from "express";
import { getStartupMarker, setStartupMarker } from "./startupOnce";

type Query = (sql: string, params?: any[]) => Promise<any>;

export interface AttendanceProjectRow {
  project_id: number;
  project_name: string;
  valid_from: string | null;
  valid_to: string | null;
  active: boolean;
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const ymdOrNull = (v: any): string | null => {
  const s = v == null ? "" : String(v).slice(0, 10);
  return YMD.test(s) ? s : null;
};

export async function ensureAttendanceProjectsSchema(dbPool: any): Promise<void> {
  if (!dbPool) return;
  await dbPool.query(`CREATE TABLE IF NOT EXISTS user_attendance_projects (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    project_id INT NOT NULL,
    valid_from DATE NULL,
    valid_to DATE NULL,
    created_by INT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_user_attendance_project (user_id, project_id),
    INDEX idx_uap_project (project_id),
    CONSTRAINT fk_uap_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_uap_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
  )`);
  // "Update Out Time": a per-account switch (off by default), and on the
  // attendance row the first Out Time given plus how often it was replaced.
  for (const sql of [
    "ALTER TABLE users ADD COLUMN can_update_check_out TINYINT(1) NOT NULL DEFAULT 0",
    // New accounts get it ON (17 Dec, HR's request); existing ones keep theirs.
    "ALTER TABLE users ALTER COLUMN can_update_check_out SET DEFAULT 1",
    "ALTER TABLE attendance ADD COLUMN check_out_first_at TIMESTAMP NULL DEFAULT NULL",
    "ALTER TABLE attendance ADD COLUMN check_out_update_count INT NOT NULL DEFAULT 0",
    // Several check-in Projects: Out given at another Project than the In
    // (the day stays one row, on the In's Project; this says where Out was).
    "ALTER TABLE attendance ADD COLUMN check_out_project_id INT NULL DEFAULT NULL",
    // An approved off-site In / Out: where it was really given ("Outside every
    // project area · 9.9 km from …"), shown instead of the row's Project.
    // Cleared by an ordinary punch.
    "ALTER TABLE attendance ADD COLUMN check_in_place VARCHAR(255) NULL DEFAULT NULL",
    "ALTER TABLE attendance ADD COLUMN check_out_place VARCHAR(255) NULL DEFAULT NULL",
    // Off-site attendance: an In / Out given outside the account's own
    // check-in Projects goes to the Timesheet approval chain as an
    // attendance correction, with where it was given (AttendanceRoutes.ts).
    "ALTER TABLE attendance_corrections ADD COLUMN offsite_in TINYINT(1) NOT NULL DEFAULT 0",
    "ALTER TABLE attendance_corrections ADD COLUMN offsite_out TINYINT(1) NOT NULL DEFAULT 0",
    "ALTER TABLE attendance_corrections ADD COLUMN in_lat DECIMAL(10,7) NULL",
    "ALTER TABLE attendance_corrections ADD COLUMN in_lng DECIMAL(10,7) NULL",
    "ALTER TABLE attendance_corrections ADD COLUMN in_distance_m INT NULL",
    "ALTER TABLE attendance_corrections ADD COLUMN in_place VARCHAR(255) NULL",
    "ALTER TABLE attendance_corrections ADD COLUMN out_lat DECIMAL(10,7) NULL",
    "ALTER TABLE attendance_corrections ADD COLUMN out_lng DECIMAL(10,7) NULL",
    "ALTER TABLE attendance_corrections ADD COLUMN out_distance_m INT NULL",
    "ALTER TABLE attendance_corrections ADD COLUMN out_place VARCHAR(255) NULL",
    // What the day's In / Out were just before an approved correction
    // replaced them, so the request keeps showing "was → asked for" after it
    // is approved (server.ts finalizeAttendanceCorrection; ApprovalDetailsRoutes.ts).
    "ALTER TABLE attendance_corrections ADD COLUMN prev_recorded TINYINT(1) NOT NULL DEFAULT 0",
    "ALTER TABLE attendance_corrections ADD COLUMN prev_check_in_at DATETIME NULL",
    "ALTER TABLE attendance_corrections ADD COLUMN prev_check_out_at DATETIME NULL",
    // "Their Branch": check in only at the Project the person's Branch
    // (Employees -> Branch, Admin Panel -> Branches -> linked Project) is
    // tied to — follows the Branch when it changes. The stored list stays
    // but isn't used while this is on.
    "ALTER TABLE users ADD COLUMN attendance_projects_by_branch TINYINT(1) NOT NULL DEFAULT 0"
  ]) {
    await dbPool.query(sql).catch((err: any) => {
      if (err?.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Attendance: " + err.message);
    });
  }
  // Once: the old single "Allowed project for check-in" becomes a one-row list.
  if (!(await getStartupMarker(dbPool, "attendance_projects_from_pin"))) {
    await dbPool.query(
      `INSERT IGNORE INTO user_attendance_projects (user_id, project_id)
       SELECT u.id, u.attendance_project_id FROM users u
       JOIN projects p ON p.id = u.attendance_project_id
       WHERE u.attendance_project_id IS NOT NULL AND u.role <> 'superadmin'`
    );
    await setStartupMarker(dbPool, "attendance_projects_from_pin");
  }
}

// Every listed Project of one account, with whether it counts on `ymd`.
export async function listAttendanceProjects(queryDB: Query, userId: number, ymd: string): Promise<AttendanceProjectRow[]> {
  const rows: any[] = await queryDB(
    `SELECT a.project_id, p.project_name,
            DATE_FORMAT(a.valid_from, '%Y-%m-%d') AS valid_from,
            DATE_FORMAT(a.valid_to, '%Y-%m-%d') AS valid_to
     FROM user_attendance_projects a JOIN projects p ON p.id = a.project_id
     WHERE a.user_id = ? ORDER BY p.project_name`,
    [userId]
  ).catch(() => []);
  return (rows || []).map((r: any) => ({
    project_id: Number(r.project_id),
    project_name: String(r.project_name || ""),
    valid_from: r.valid_from || null,
    valid_to: r.valid_to || null,
    active: (!r.valid_from || r.valid_from <= ymd) && (!r.valid_to || r.valid_to >= ymd)
  }));
}

export interface BranchProject {
  branch_name: string | null;
  project_id: number | null;
  project_name: string | null;
}

// The person's Branch (their Employee record) and the Project that Branch is
// linked to in Admin Panel -> Branches. Branch name text from an import that
// isn't linked by id is matched by name.
export async function branchProjectOf(queryDB: Query, userId: number): Promise<BranchProject> {
  const e: any = ((await queryDB("SELECT branch, branch_id FROM all_employees WHERE user_id = ? ORDER BY is_active DESC, id LIMIT 1", [userId]).catch(() => [])) as any[])[0];
  if (!e) return { branch_name: null, project_id: null, project_name: null };
  const b: any = e.branch_id
    ? ((await queryDB("SELECT b.branch_name, b.project_id, p.project_name FROM branches b LEFT JOIN projects p ON p.id = b.project_id WHERE b.id = ?", [Number(e.branch_id)]).catch(() => [])) as any[])[0]
    : e.branch
      ? ((await queryDB("SELECT b.branch_name, b.project_id, p.project_name FROM branches b LEFT JOIN projects p ON p.id = b.project_id WHERE LOWER(TRIM(b.branch_name)) = LOWER(TRIM(?)) LIMIT 1", [String(e.branch)]).catch(() => [])) as any[])[0]
      : null;
  return {
    branch_name: b?.branch_name || e.branch || null,
    project_id: b?.project_id && b?.project_name ? Number(b.project_id) : null,
    project_name: b?.project_id ? b?.project_name || null : null
  };
}

const byBranchOn = async (queryDB: Query, userId: number) =>
  !!Number((((await queryDB("SELECT attendance_projects_by_branch AS v FROM users WHERE id = ?", [userId]).catch(() => [])) as any[])[0] || {}).v);

// What one account may check in at on `ymd`: limited or not, and the
// Projects that count. "Their Branch" gives the Branch's Project (none when
// the Branch has no linked Project — then nowhere).
export async function checkInProjectsFor(queryDB: Query, userId: number, role: string, ymd: string): Promise<{ limited: boolean; byBranch: boolean; rows: AttendanceProjectRow[] }> {
  if (role === "superadmin") return { limited: false, byBranch: false, rows: [] };
  if (await byBranchOn(queryDB, userId)) {
    const bp = await branchProjectOf(queryDB, userId);
    return {
      limited: true,
      byBranch: true,
      rows: bp.project_id ? [{ project_id: bp.project_id, project_name: bp.project_name || "", valid_from: null, valid_to: null, active: true }] : []
    };
  }
  const rows = await listAttendanceProjects(queryDB, userId, ymd);
  return { limited: rows.length > 0, byBranch: false, rows };
}

// The Projects an account is limited to on `ymd`, or null when it isn't
// limited (no list and not "Their Branch", or a Superadmin).
export async function restrictedAttendanceProjects(queryDB: Query, userId: number, role: string, ymd: string): Promise<Set<number> | null> {
  const r = await checkInProjectsFor(queryDB, userId, role, ymd);
  if (!r.limited) return null;
  return new Set(r.rows.filter((x) => x.active).map((x) => x.project_id));
}

// Every login's check-in places at once (Employees list: "Check-in at"
// column and filter) — the same rule as checkInProjectsFor, in four queries.
// mode: "any" (not limited), "list" (Only these projects), "branch" (Their
// Branch); cannot = limited and nothing counts on `ymd`.
export interface CheckInSummary {
  mode: "any" | "list" | "branch";
  projects: { name: string; valid_from: string | null; valid_to: string | null; active: boolean }[];
  branch_name: string | null;
  cannot: boolean;
}
export async function checkInSummaryByUser(queryDB: Query, ymd: string): Promise<Map<number, CheckInSummary>> {
  const out = new Map<number, CheckInSummary>();
  const [users, lists, emps, branches]: any[] = await Promise.all([
    queryDB("SELECT id, role, attendance_projects_by_branch AS by_branch FROM users").catch(() => []),
    queryDB(
      `SELECT a.user_id, p.project_name, DATE_FORMAT(a.valid_from, '%Y-%m-%d') AS valid_from, DATE_FORMAT(a.valid_to, '%Y-%m-%d') AS valid_to
         FROM user_attendance_projects a JOIN projects p ON p.id = a.project_id ORDER BY p.project_name`
    ).catch(() => []),
    queryDB("SELECT user_id, branch, branch_id, is_active, id FROM all_employees WHERE user_id IS NOT NULL ORDER BY is_active DESC, id").catch(() => []),
    queryDB("SELECT b.id, b.branch_name, b.project_id, p.project_name FROM branches b LEFT JOIN projects p ON p.id = b.project_id").catch(() => [])
  ]);
  const listOf = new Map<number, CheckInSummary["projects"]>();
  for (const r of lists || []) {
    const k = Number(r.user_id);
    if (!listOf.has(k)) listOf.set(k, []);
    listOf.get(k)!.push({
      name: String(r.project_name || ""),
      valid_from: r.valid_from || null,
      valid_to: r.valid_to || null,
      active: (!r.valid_from || r.valid_from <= ymd) && (!r.valid_to || r.valid_to >= ymd)
    });
  }
  const branchById = new Map<number, any>((branches || []).map((b: any) => [Number(b.id), b]));
  const branchByName = new Map<string, any>();
  for (const b of branches || []) {
    const k = String(b.branch_name || "").trim().toLowerCase();
    if (k && !branchByName.has(k)) branchByName.set(k, b);
  }
  const empOf = new Map<number, any>();
  for (const e of emps || []) if (!empOf.has(Number(e.user_id))) empOf.set(Number(e.user_id), e);
  for (const u of users || []) {
    const id = Number(u.id);
    if (u.role === "superadmin") {
      out.set(id, { mode: "any", projects: [], branch_name: null, cannot: false });
      continue;
    }
    if (Number(u.by_branch) === 1) {
      const e = empOf.get(id);
      const b = e ? (e.branch_id ? branchById.get(Number(e.branch_id)) : e.branch ? branchByName.get(String(e.branch).trim().toLowerCase()) : null) : null;
      const has = !!(b?.project_id && b?.project_name);
      out.set(id, {
        mode: "branch",
        projects: has ? [{ name: String(b.project_name), valid_from: null, valid_to: null, active: true }] : [],
        branch_name: b?.branch_name || e?.branch || null,
        cannot: !has
      });
      continue;
    }
    const rows = listOf.get(id) || [];
    out.set(id, rows.length ? { mode: "list", projects: rows, branch_name: null, cannot: !rows.some((r) => r.active) } : { mode: "any", projects: [], branch_name: null, cannot: false });
  }
  return out;
}

interface Deps {
  authenticateToken: any;
  requireAdmin: any;
  requireModule: (key: any) => any;
  requireModuleLayer: (key: any, layer: string) => any;
  queryDB: Query;
  todayInDhaka: () => string;
}

// Checks that the caller may change this account's list — same guard as
// PUT /api/users/:id/feature-permissions (UserManagement.ts): an Admin can't
// reach the Superadmin or another Admin. Sends the error itself.
async function guardTarget(queryDB: Query, req: any, res: any, userId: number): Promise<any | null> {
  const rows: any[] = await queryDB("SELECT id, role FROM users WHERE id = ?", [userId]);
  if (!rows.length || (rows[0].role === "superadmin" && req.user.role !== "superadmin")) {
    res.status(404).json({ error: "User not found" });
    return null;
  }
  if (rows[0].role === "admin" && req.user.role !== "superadmin") {
    res.status(403).json({ error: "Only the Superadmin can change another Admin's permissions." });
    return null;
  }
  if (rows[0].role === "superadmin") {
    res.status(400).json({ error: "A Superadmin can check in at any project." });
    return null;
  }
  return rows[0];
}

// [{ project_id, valid_from?, valid_to? }] -> checked rows, or an error text.
export async function cleanAttendanceProjects(queryDB: Query, input: any): Promise<{ rows: { project_id: number; valid_from: string | null; valid_to: string | null }[] } | { error: string }> {
  if (!Array.isArray(input)) return { error: "projects must be a list." };
  const out = new Map<number, { project_id: number; valid_from: string | null; valid_to: string | null }>();
  for (const raw of input) {
    const id = Number(raw?.project_id);
    if (!Number.isInteger(id) || id <= 0) return { error: "Each project needs a valid project_id." };
    const from = ymdOrNull(raw?.valid_from);
    const to = ymdOrNull(raw?.valid_to);
    if ((raw?.valid_from && !from) || (raw?.valid_to && !to)) return { error: "Dates must be YYYY-MM-DD." };
    if (from && to && to < from) return { error: "A project's To date can't be before its From date." };
    out.set(id, { project_id: id, valid_from: from, valid_to: to });
  }
  if (out.size > 200) return { error: "Too many projects." };
  if (out.size) {
    const ids = [...out.keys()];
    const found: any[] = await queryDB(`SELECT id FROM projects WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
    if (found.length !== ids.length) return { error: "One of the projects no longer exists." };
  }
  return { rows: [...out.values()] };
}

export async function replaceAttendanceProjectList(queryDB: Query, userId: number, rows: { project_id: number; valid_from: string | null; valid_to: string | null }[], by: number) {
  // Picking projects (or Any project) turns "Their Branch" off.
  await queryDB("UPDATE users SET attendance_projects_by_branch = 0 WHERE id = ?", [userId]).catch(() => {});
  await queryDB("DELETE FROM user_attendance_projects WHERE user_id = ?", [userId]);
  for (const r of rows) {
    await queryDB(
      "INSERT INTO user_attendance_projects (user_id, project_id, valid_from, valid_to, created_by) VALUES (?, ?, ?, ?, ?)",
      [userId, r.project_id, r.valid_from, r.valid_to, by]
    );
  }
  // The old single-project column follows along so nothing still reading it
  // can see a stale pin: the only Project when there's exactly one, else none.
  await queryDB("UPDATE users SET attendance_project_id = ? WHERE id = ?", [rows.length === 1 ? rows[0].project_id : null, userId]).catch(() => {});
}

export function registerAttendanceProjectRoutes(app: Express, deps: Deps): { replaceAttendanceProjects: typeof replaceAttendanceProjectList } {
  const { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB, todayInDhaka } = deps;
  const gate = [authenticateToken, requireAdmin, requireModule("users")];
  // One account's settings for Module Access: the stored list, whether
  // "Their Branch" is on, and that Branch with its Project.
  const describe = async (userId: number) => ({
    today: todayInDhaka(),
    projects: await listAttendanceProjects(queryDB, userId, todayInDhaka()),
    by_branch: await byBranchOn(queryDB, userId),
    branch: await branchProjectOf(queryDB, userId)
  });

  // One account's list (Module Access -> Remote Attendance).
  app.get("/api/users/:id(\\d+)/attendance-projects", ...gate, async (req: any, res) => {
    try {
      const target = await guardTarget(queryDB, req, res, Number(req.params.id));
      if (!target) return;
      res.json(await describe(Number(req.params.id)));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Replace one account's list ([] = any project again), or { by_branch: true }
  // for "Their Branch".
  app.put("/api/users/:id(\\d+)/attendance-projects", ...gate, requireModuleLayer("users", "edit_add"), async (req: any, res) => {
    try {
      const userId = Number(req.params.id);
      const target = await guardTarget(queryDB, req, res, userId);
      if (!target) return;
      if (req.body?.by_branch === true) {
        await queryDB("UPDATE users SET attendance_projects_by_branch = 1 WHERE id = ?", [userId]);
        return res.json(await describe(userId));
      }
      const clean = await cleanAttendanceProjects(queryDB, req.body?.projects);
      if ("error" in clean) return res.status(400).json({ error: clean.error });
      await replaceAttendanceProjectList(queryDB, userId, clean.rows, Number(req.user.id));
      res.json(await describe(userId));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Several accounts at once: add these projects, remove them, or make them
  // the whole list. Accounts the caller may not change are skipped and named.
  app.put("/api/users/attendance-projects/bulk", ...gate, requireModuleLayer("users", "edit_add"), async (req: any, res) => {
    try {
      const mode = req.body?.mode === "remove" ? "remove" : req.body?.mode === "replace" ? "replace" : req.body?.mode === "branch" ? "branch" : "add";
      const ids = Array.isArray(req.body?.user_ids) ? [...new Set(req.body.user_ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0))] : [];
      if (!ids.length) return res.status(400).json({ error: "Pick at least one person." });
      if (ids.length > 1000) return res.status(400).json({ error: "Too many people at once." });
      const clean = mode === "branch" ? { rows: [] as { project_id: number; valid_from: string | null; valid_to: string | null }[] } : await cleanAttendanceProjects(queryDB, req.body?.projects);
      if ("error" in clean) return res.status(400).json({ error: clean.error });
      if (mode !== "replace" && mode !== "branch" && !clean.rows.length) return res.status(400).json({ error: "Pick at least one project." });
      const users: any[] = await queryDB(`SELECT id, name, role FROM users WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
      let changed = 0;
      const skipped: string[] = [];
      for (const u of users) {
        if (u.role === "superadmin" || (u.role === "admin" && req.user.role !== "superadmin")) {
          skipped.push(String(u.name));
          continue;
        }
        if (mode === "branch") {
          await queryDB("UPDATE users SET attendance_projects_by_branch = 1 WHERE id = ?", [Number(u.id)]);
          changed++;
          continue;
        }
        const current = await listAttendanceProjects(queryDB, Number(u.id), todayInDhaka());
        const map = new Map(current.map((r) => [r.project_id, { project_id: r.project_id, valid_from: r.valid_from, valid_to: r.valid_to }]));
        if (mode === "replace") map.clear();
        for (const r of clean.rows) {
          if (mode === "remove") map.delete(r.project_id);
          else map.set(r.project_id, r);
        }
        await replaceAttendanceProjectList(queryDB, Number(u.id), [...map.values()], Number(req.user.id));
        changed++;
      }
      res.json({ changed, skipped });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  return { replaceAttendanceProjects: replaceAttendanceProjectList };
}
