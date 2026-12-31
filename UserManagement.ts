/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// User Management (Admin Panel -> Users) routes, split out of server.ts on
// purpose — same convention as profileRoutes.ts/holidayRoutes.ts/Alerts.ts:
// server.ts is already huge, so this module goes in its own file instead of
// growing it further. Registered from inside startServer() via
// registerUserManagementRoutes(), reusing that same request's
// `app`/`authenticateToken`/`requireAdmin`/`requireSuperAdmin`/
// `requireModule`/`queryDB` rather than creating a second Express app or a
// second DB connection.
//
// Extracted as-is from server.ts's "6. User Management (Admin Only)" and
// "6. User <-> Project Permissions (Admin-only)" sections — no logic
// changed, only moved.

import { clearLoginLock } from "./LoginGuard";
import type { Express } from "express";
import { endAllSessions } from "./SessionSecurity";
import bcrypt from "bcryptjs";
import { activeCompanyId } from "./companyContext";
import { appOn } from "./AppAccess";
import { TEMPLATE_FEATURES, ensureAccessTemplateSchema, ensureDefaultAccessTemplate, ensureRoleAccessTemplates } from "./AccessTemplateDefaults";
import { passwordProblem } from "./src/lib/passwordPolicy";
import { packRows } from "./src/lib/compactRows";
import { getTrackingScopeLists, TRACKING_RULES, trackingRulePeople } from "./TrackingScope";
import { employeeIdConflict } from "./EmployeeLoginId";
import { keptUserRecordsOf } from "./UserRecordsGuard";

interface UserManagementRouteDeps {
  authenticateToken: any;
  requireAdmin: any;
  requireSuperAdmin: any;
  // Gate for the Module Access endpoints below — a Superadmin always passes;
  // a plain Admin passes once the Superadmin has switched on their
  // can_grant_module_access flag (see server.ts's ensureDatabaseSchema for
  // the full explanation). The handlers themselves still restrict what a
  // delegated Admin can do with it — see the 'user'-target-only check below.
  requireModuleGrantAccess: any;
  // Same requireModule(moduleKey) factory used by every other Admin Panel
  // module in server.ts — pass "users" through it here so a Superadmin can
  // grant/revoke the Users module's access independently of every other
  // module.
  requireModule: (moduleKey: "users") => any;
  // Who is a Head / Supervisor is Departments data: shown in the Users list
  // only to an account with the Departments module's Read layer.
  hasModuleLayer?: (user: any, moduleKey: any, layer: string) => Promise<boolean>;
  // AttendanceProjects.ts: replaces an account's check-in Project list — an
  // older screen sending the single attendance_project_id lands there too.
  replaceAttendanceProjects?: (queryDB: any, userId: number, rows: { project_id: number; valid_from: string | null; valid_to: string | null }[], by: number) => Promise<void>;
  // Per-module action gate (Read Only/Edit-Add/Entry-Upload/Delete-Trash/
  // Permanent Delete) — "users" is wired up to it below: create/reset-
  // password/change-email/feature-permissions/project-assignment need
  // "edit_add", Bulk Add Users needs "entry_upload", delete needs
  // "delete_trash". The Module Access / Module Access Layers / role-promote
  // / per-feature-toggle endpoints further down are deliberately left on
  // their existing gates (requireModuleGrantAccess / requireSuperAdmin) —
  // those are separate, stricter permission dimensions, not part of the
  // "users" module grant. See requireModuleLayer() in server.ts.
  requireModuleLayer: (moduleKey: "users", layer: "read" | "edit_add" | "entry_upload" | "delete_trash" | "permanent_delete") => any;
  queryDB: (sql: string, params?: any[]) => Promise<any>;
  // Valid module keys for the module-permissions PUT below — same
  // ADMIN_MODULE_KEYS array defined once in server.ts.
  adminModuleKeys: readonly string[];
  // Every (module_key -> its allowed layer keys) the module-permission-layers
  // PUT below validates against — same MODULE_LAYER_KEY_SETS map defined
  // once in server.ts. Most modules share the generic Read Only/Edit-Add/
  // Entry-Upload/Delete-Trash/Permanent-Delete set (PERMISSION_LAYER_KEYS in
  // server.ts/src/types.ts), but a module_key here can point at its own
  // distinct set instead (e.g. "leave_manage" uses operation-specific
  // layers — see LEAVE_MANAGE_LAYER_KEYS in server.ts) — this route treats
  // every module_key the same way regardless, just via a different allowed
  // set. A module_key not present in this map doesn't support layers yet.
  moduleLayerKeySets: Record<string, readonly string[]>;
}

// Why a login was made for someone who isn't an Employee (Add New User).
export async function ensureUserExtraColumns(queryDB: (sql: string, params?: any[]) => Promise<any>): Promise<void> {
  try {
    await queryDB("/*unscoped*/ ALTER TABLE users ADD COLUMN non_employee_reason VARCHAR(255) NULL");
  } catch (err: any) {
    if (err?.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ users.non_employee_reason: " + err?.message);
  }
}


export function registerUserManagementRoutes(app: Express, deps: UserManagementRouteDeps) {
  const { authenticateToken, requireAdmin, requireSuperAdmin, requireModuleGrantAccess, requireModule, requireModuleLayer, queryDB, adminModuleKeys, moduleLayerKeySets, replaceAttendanceProjects } = deps;

  // ---------------------------------------------------------------------
  // Access audit log + Access Templates (Admin Panel -> Users, Phase 3).
  // ---------------------------------------------------------------------
  queryDB(`
    CREATE TABLE IF NOT EXISTS user_access_audit (
      id INT AUTO_INCREMENT PRIMARY KEY,
      target_user_id INT NOT NULL,
      actor_user_id INT NULL,
      action VARCHAR(64) NOT NULL,
      detail TEXT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_user_access_audit_target (target_user_id, created_at)
    )
  `).catch((err: any) => console.warn("⚠️ Could not ensure user_access_audit table exists: " + err.message));
  queryDB(`
    CREATE TABLE IF NOT EXISTS access_templates (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      description VARCHAR(255) NULL,
      features_json TEXT NULL,
      modules_json TEXT NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      -- made after the company migration on a new database, so it carries
      -- the column itself (CompanyRoutes.ts adds it to older ones)
      company_id INT NOT NULL DEFAULT 1,
      INDEX idx_access_templates_company (company_id)
    )
  `)
    .then(() => ensureAccessTemplateSchema(queryDB))
    .catch((err: any) => console.warn("⚠️ Could not ensure access_templates table exists: " + err.message));

  // Every successful change to one account (PUT/DELETE /api/users/:id/...) is
  // recorded after the response goes out: who did it, which endpoint, and
  // the request body (passwords never stored). An "X-Access-Template" header
  // marks changes made by applying a template.
  const AUDIT_SECRET_KEYS = new Set(["password", "new_password", "newPassword", "login_password"]);
  app.use("/api/users/:id", (req: any, res: any, next: any) => {
    const targetId = Number(req.params.id);
    if (!["PUT", "DELETE"].includes(req.method) || !Number.isFinite(targetId)) return next();
    // Path below /api/users/:id ("/role", "/feature-permissions", "/" for a
    // delete) — read now, since Express rewrites req.path once routing moves on.
    const subPath = String(req.path || "/").replace(/^\//, "");
    res.on("finish", () => {
      if (res.statusCode >= 400 || !req.user) return;
      const action = subPath || (req.method === "DELETE" ? "delete" : "update");
      const body: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(req.body || {})) {
        if (!AUDIT_SECRET_KEYS.has(k)) body[k] = v;
      }
      const template = typeof req.headers["x-access-template"] === "string" ? req.headers["x-access-template"].slice(0, 100) : null;
      const detail = JSON.stringify(template ? { ...body, _template: template } : body).slice(0, 4000);
      queryDB("INSERT INTO user_access_audit (target_user_id, actor_user_id, action, detail) VALUES (?, ?, ?, ?)", [
        targetId,
        req.user.id,
        action.slice(0, 64),
        detail
      ]).catch((err: any) => console.warn("⚠️ Could not write user access audit: " + err.message));
    });
    next();
  });

  // GET /api/users/:id/access-audit — the "Activity" list in the Manage panel.
  app.get("/api/users/:id/access-audit", authenticateToken, requireAdmin, requireModule("users"), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const [rows, users]: [any, any] = await Promise.all([
        queryDB("SELECT * FROM user_access_audit WHERE target_user_id = ? ORDER BY id DESC LIMIT 100", [id]),
        queryDB("SELECT id, name FROM users")
      ]);
      const nameById = new Map<number, string>(users.map((u: any) => [Number(u.id), u.name]));
      const list = (rows as any[])
        .filter((r) => Number(r.target_user_id) === id)
        .sort((a, b) => Number(b.id) - Number(a.id))
        .slice(0, 100)
        .map((r) => {
          let detail: any = null;
          try {
            detail = r.detail ? JSON.parse(r.detail) : null;
          } catch {
            detail = null;
          }
          return {
            id: Number(r.id),
            action: r.action,
            detail,
            actor_name: r.actor_user_id ? nameById.get(Number(r.actor_user_id)) || null : null,
            created_at: r.created_at
          };
        });
      res.json(list);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Access Templates — named presets ("Driver", "Field Staff"…): feature
  // switches to turn on and Admin Panel modules to add. Applying one is done
  // by the client through the normal per-user endpoints (so every permission
  // check and the audit log above still apply per account). One template is
  // the "default for new logins" — Data Import -> Employee Details applies it
  // to every login it creates (AccessTemplateDefaults.ts).
  function parseTemplateBody(body: any) {
    const name = typeof body?.name === "string" ? body.name.trim().slice(0, 100) : "";
    if (!name) throw Object.assign(new Error("Template name is required."), { status: 400 });
    const description = typeof body?.description === "string" ? body.description.trim().slice(0, 255) : "";
    const features = (Array.isArray(body?.features) ? body.features : []).filter((f: any) => TEMPLATE_FEATURES.includes(f));
    let modules = (Array.isArray(body?.modules) ? body.modules : []).filter((m: any) => adminModuleKeys.includes(m));
    const access = parseTemplateAccess(body?.access);
    // Saved from Module Access: the switches and modules lists follow it, so
    // "Apply template" from the Users list and Data Import give the same.
    if (access) {
      modules = access.modules;
      for (const f of TEMPLATE_FEATURES) if (access.flags[f] === true && !features.includes(f)) features.push(f);
    }
    return { name, description, features, modules, is_default: body?.is_default === true, access };
  }
  // { modules, layers: {module: [layer]}, flags: {key: bool}, app: {can, custom, items} }.
  // Only applied in the browser through each account's own access endpoints,
  // which check the person doing it — here it is just kept tidy and small.
  function parseTemplateAccess(a: any) {
    if (!a || typeof a !== "object") return null;
    const keyOk = (k: any) => typeof k === "string" && /^[a-z0-9_]{1,60}$/.test(k);
    const modules = (Array.isArray(a.modules) ? a.modules : []).filter((m: any) => adminModuleKeys.includes(m));
    const layers: Record<string, string[]> = {};
    if (a.layers && typeof a.layers === "object")
      for (const [m, ls] of Object.entries(a.layers)) {
        // Only real layers of a module that has them (an unknown key would
        // later be granted by Data Import / Onboarding as is).
        const allowed = moduleLayerKeySets[m];
        if (!allowed || !Array.isArray(ls)) continue;
        layers[m] = [...new Set((ls as any[]).filter((l) => keyOk(l) && allowed.includes(l)))].slice(0, 60) as string[];
      }
    const flags: Record<string, boolean> = {};
    if (a.flags && typeof a.flags === "object") for (const [k, v] of Object.entries(a.flags)) if (keyOk(k) && typeof v === "boolean") flags[k] = v;
    const app =
      a.app && typeof a.app === "object"
        ? { can: a.app.can !== false, custom: !!a.app.custom, items: [...new Set((Array.isArray(a.app.items) ? a.app.items : []).filter(keyOk))].slice(0, 300) }
        : null;
    return { modules, layers, flags, app };
  }
  // Makes `id` the only default among this company's templates.
  async function setDefaultTemplate(id: number) {
    const rows: any[] = (await queryDB("SELECT id FROM access_templates")) || [];
    for (const r of rows) await queryDB("UPDATE access_templates SET is_default = ? WHERE id = ?", [Number(r.id) === id ? 1 : 0, Number(r.id)]);
  }
  function serializeTemplate(r: any) {
    const parse = (v: any) => {
      try {
        const a = JSON.parse(v || "[]");
        return Array.isArray(a) ? a : [];
      } catch {
        return [];
      }
    };
    return {
      id: Number(r.id),
      name: r.name,
      description: r.description || "",
      features: parse(r.features_json),
      modules: parse(r.modules_json),
      is_default: Number(r.is_default || 0) === 1,
      access: (() => {
        try {
          return r.access_json ? JSON.parse(r.access_json) : null;
        } catch {
          return null;
        }
      })()
    };
  }

  app.get("/api/access-templates", authenticateToken, requireAdmin, requireModule("users"), async (_req: any, res) => {
    try {
      await ensureDefaultAccessTemplate(queryDB);
      await ensureRoleAccessTemplates(queryDB, activeCompanyId());
      const rows: any = await queryDB("SELECT * FROM access_templates");
      res.json((rows as any[]).map(serializeTemplate).sort((a, b) => a.name.localeCompare(b.name)));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/access-templates", authenticateToken, requireAdmin, requireModule("users"), requireModuleLayer("users", "edit_add"), async (req: any, res) => {
    try {
      const t = parseTemplateBody(req.body);
      const result: any = await queryDB(
        "INSERT INTO access_templates (name, description, features_json, modules_json, access_json, created_by) VALUES (?, ?, ?, ?, ?, ?)",
        [t.name, t.description, JSON.stringify(t.features), JSON.stringify(t.modules), t.access ? JSON.stringify(t.access) : null, req.user.id]
      );
      if (t.is_default) await setDefaultTemplate(Number(result.insertId));
      res.json({ id: Number(result.insertId), ...t });
    } catch (err: any) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  app.put("/api/access-templates/:id", authenticateToken, requireAdmin, requireModule("users"), requireModuleLayer("users", "edit_add"), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const t = parseTemplateBody(req.body);
      // Edited in the Access Templates list (switches + modules only): a
      // full Module Access copy it holds follows those lists.
      let access: any = t.access;
      if (!access) {
        const cur: any[] = (await queryDB("SELECT access_json FROM access_templates WHERE id = ?", [id])) || [];
        try {
          access = cur[0]?.access_json ? JSON.parse(cur[0].access_json) : null;
        } catch {
          access = null;
        }
        if (access) {
          access.modules = t.modules;
          access.layers = Object.fromEntries(Object.entries(access.layers || {}).filter(([m]) => m === "leave_manage" || t.modules.includes(m)));
          for (const f of TEMPLATE_FEATURES) access.flags = { ...(access.flags || {}), [f]: t.features.includes(f) };
        }
      }
      const result: any = await queryDB(
        "UPDATE access_templates SET name = ?, description = ?, features_json = ?, modules_json = ?, access_json = ? WHERE id = ?",
        [t.name, t.description, JSON.stringify(t.features), JSON.stringify(t.modules), access ? JSON.stringify(access) : null, id]
      );
      if (!result.affectedRows) return res.status(404).json({ error: "Template not found." });
      // Unticking the default only happens by making another one the default.
      if (t.is_default) await setDefaultTemplate(id);
      res.json({ id, ...t, access });
    } catch (err: any) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  app.delete("/api/access-templates/:id", authenticateToken, requireAdmin, requireModule("users"), requireModuleLayer("users", "delete_trash"), async (req: any, res) => {
    try {
      const rows: any[] = await queryDB("SELECT id, is_default FROM access_templates WHERE id = ?", [Number(req.params.id)]);
      if (Number(rows[0]?.is_default || 0) === 1) {
        return res.status(400).json({ error: "This is the default for new logins — make another template the default first." });
      }
      await queryDB("DELETE FROM access_templates WHERE id = ?", [Number(req.params.id)]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // 6. User Management (Admin Only)
  // Add New User: who the login is for. An Employee's login comes from their
  // Employee record (this list), and a new joiner's from HR Operations ->
  // Onboarding — never a free-standing login for a staff member, which later
  // turns into a duplicate account when the Employee is imported. A login for
  // someone who isn't an Employee (auditor, vendor, a system account) needs a
  // reason (users.non_employee_reason).
  app.get("/api/users/employees-without-login", authenticateToken, requireAdmin, requireModule("users"), requireModuleLayer("users", "edit_add"), async (_req: any, res) => {
    try {
      const rows: any[] =
        (await queryDB(
          "SELECT id, name, employee_id, designation, department, email FROM all_employees WHERE user_id IS NULL AND COALESCE(is_active, 1) = 1 ORDER BY name"
        )) || [];
      res.json(rows.map((r) => ({ id: Number(r.id), name: r.name, employee_id: r.employee_id, designation: r.designation, department: r.department, email: r.email })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/users", authenticateToken, requireAdmin, requireModule("users"), requireModuleLayer("users", "edit_add"), async (req: any, res) => {
    try {
      const { password, role } = req.body;
      let { name, email } = req.body;
      const employeeRowId = req.body.employee_id ? Number(req.body.employee_id) : null;
      const nonEmployeeReason = String(req.body.non_employee_reason || "").trim().slice(0, 255);
      let employee: any = null;
      if (employeeRowId) {
        const rows: any[] = (await queryDB("SELECT id, name, employee_id, email, user_id FROM all_employees WHERE id = ?", [employeeRowId])) || [];
        employee = rows[0];
        if (!employee) return res.status(404).json({ error: "Employee not found." });
        if (employee.user_id) return res.status(400).json({ error: "This employee already has a login." });
        name = employee.name;
        email = String(email || employee.email || "").trim() || null;
      } else if (nonEmployeeReason.length < 5) {
        return res.status(400).json({
          error:
            "Pick the Employee this login is for. A new joiner gets their login from HR Operations → Onboarding → New Joiners. For someone who isn't an employee, say who they are (at least 5 letters)."
        });
      }
      if (!name || (!email && !employee?.employee_id) || !password) {
        return res.status(400).json({ error: "Name, email and password are required" });
      }
      const pwBad = passwordProblem(password, { email, name });
      if (pwBad) {
        return res.status(400).json({ error: pwBad });
      }

      if (email) {
        const existing = await queryDB("SELECT id FROM users WHERE email = ?", [email]);
        if (existing.length > 0) {
          return res.status(400).json({ error: "Email already registered" });
        }
      }
      // An Employee signs in with their Employee ID (EmployeeLoginId.ts).
      const username = employee?.employee_id ? String(employee.employee_id).trim() : null;
      if (username) {
        const clash = await queryDB("SELECT id FROM users WHERE username = ?", [username]);
        if (clash.length > 0) return res.status(400).json({ error: "That Employee ID is already another account's Login ID." });
      }

      // Only a Superadmin may hand out the Admin role. A plain Admin creating a new
      // account (even if they asked for role: "admin") always gets a regular User —
      // deciding who becomes an Admin is a Superadmin-only power.
      const userRole = role === "admin" && req.user.role === "superadmin" ? "admin" : "user";
      const password_hash = await bcrypt.hash(password, 10);

      const result = await queryDB(
        "INSERT INTO users (name, email, username, password_hash, role, non_employee_reason) VALUES (?, ?, ?, ?, ?, ?)",
        [name, email || null, username, password_hash, userRole, employee ? null : nonEmployeeReason]
      );
      if (employee) await queryDB("UPDATE all_employees SET user_id = ? WHERE id = ? AND user_id IS NULL", [result.insertId, employee.id]);

      res.json({ success: true, id: result.insertId, name, email, username, role: userRole, employee_id: employee ? Number(employee.id) : null });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to create user" });
    }
  });

  // Superadmin/Admin resets a user's password when they've forgotten it — no old
  // password needed, unlike a normal self-service "change password" flow (this
  // app doesn't have one; a forgotten password is always solved by an Admin from
  // here). Same "can't touch the Superadmin's own account" rule as every other
  // per-user Admin action.
  app.put("/api/users/:id/reset-password", authenticateToken, requireAdmin, requireModule("users"), requireModuleLayer("users", "edit_add"), async (req: any, res) => {
    try {
      const { id } = req.params;
      const { new_password } = req.body;
      const pwBad = passwordProblem(new_password);
      if (pwBad) {
        return res.status(400).json({ error: pwBad });
      }

      const rows: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (rows.length === 0) return res.status(404).json({ error: "User not found" });
      // A plain Admin must never be able to reach the Superadmin's account, even by
      // guessing its id directly — the Users list already hides it from them.
      if (rows[0].role === "superadmin" && req.user.role !== "superadmin") {
        return res.status(404).json({ error: "User not found" });
      }

      const password_hash = await bcrypt.hash(String(new_password), 10);
      await queryDB("UPDATE users SET password_hash = ? WHERE id = ?", [password_hash, id]);
      // A reset lifts a sign-in lock (LoginGuard.ts).
      await clearLoginLock(queryDB, Number(id));
      // Whoever was signed in with the old password is signed out.
      await endAllSessions(queryDB, Number(id), "password");
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to reset password" });
    }
  });

  // Superadmin/Admin changes a user's Login ID (the email address they log in
  // with) — same idea as reset-password above: the Admin sets it directly, no
  // confirmation email or old-value check needed. Same "can't touch the
  // Superadmin's own account" rule as every other per-user Admin action.
  app.put("/api/users/:id/email", authenticateToken, requireAdmin, requireModule("users"), requireModuleLayer("users", "edit_add"), async (req: any, res) => {
    try {
      const { id } = req.params;
      const new_email = String(req.body.new_email || "").trim();
      if (!new_email) {
        return res.status(400).json({ error: "New Login ID (email) is required." });
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(new_email)) {
        return res.status(400).json({ error: "Enter a valid email address." });
      }

      const rows: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (rows.length === 0) return res.status(404).json({ error: "User not found" });
      // A plain Admin must never be able to reach the Superadmin's account, even by
      // guessing its id directly — the Users list already hides it from them.
      if (rows[0].role === "superadmin" && req.user.role !== "superadmin") {
        return res.status(404).json({ error: "User not found" });
      }

      const dup: any = await queryDB("SELECT id FROM users WHERE email = ? AND id != ?", [new_email, id]);
      if (dup.length > 0) {
        return res.status(400).json({ error: "Email already registered" });
      }

      await queryDB("UPDATE users SET email = ? WHERE id = ?", [new_email, id]);
      res.json({ success: true, email: new_email });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to update Login ID" });
    }
  });

  // Same page, same gate: the username a user can also sign in with (an
  // employee's is their Employee ID until someone sets another one here —
  // syncEmployeeLoginId in EmployeeLoginId.ts leaves a chosen one alone).
  // Letters, digits, dot, dash and underscore; no spaces, no "@" (that is an
  // email). Can't be anyone else's username or email, nor another employee's
  // Employee ID (those are Login IDs too).
  app.put("/api/users/:id/username", authenticateToken, requireAdmin, requireModule("users"), requireModuleLayer("users", "edit_add"), async (req: any, res) => {
    try {
      const { id } = req.params;
      const newUsername = String(req.body?.new_username ?? "").trim();
      if (!newUsername) return res.status(400).json({ error: "New username is required." });
      if (!/^[A-Za-z0-9._-]{3,50}$/.test(newUsername)) {
        return res.status(400).json({ error: "Username: 3–50 letters, digits, dot (.), dash (-) or underscore (_) — no spaces or @." });
      }
      const rows: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (rows.length === 0) return res.status(404).json({ error: "User not found" });
      if (rows[0].role === "superadmin" && req.user.role !== "superadmin") {
        return res.status(404).json({ error: "User not found" });
      }
      const own: any[] = (await queryDB("/*unscoped*/ SELECT id FROM all_employees WHERE user_id = ?", [id])) || [];
      const clash = await employeeIdConflict(queryDB, newUsername, { userId: Number(id), employeeRowId: own[0]?.id ? Number(own[0].id) : null });
      if (clash) return res.status(400).json({ error: clash.replace(/Pick another Employee ID\.?$/, "Pick another username.") });
      await queryDB("UPDATE users SET username = ? WHERE id = ?", [newUsername, id]);
      res.json({ success: true, username: newUsername });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to update username" });
    }
  });

  app.get("/api/users", authenticateToken, requireAdmin, requireModule("users"), async (req: any, res) => {
    try {
      const users = await queryDB(
        "SELECT id, name, email, username, role, created_at, last_login_lat, last_login_lng, last_login_at, can_edit_delivery_date, can_job_edit, can_use_attendance, can_view_login_location, can_access_user_panel, can_manage_leave, can_view_movement_claims, can_view_bill_claims, can_use_tracking, can_view_budget_module, can_view_leave_summary, can_view_timesheet, can_view_leave_application, can_view_my_leave, can_use_calls, can_use_disappearing, can_send_chat_video, can_use_link_preview, can_translate_chat, can_mention_all_chat, can_use_chat_bubbles, can_select_chat_messages, can_view_chat_albums, can_use_chat_notify_options, can_report_chat_messages, can_use_chat_join_controls, can_use_chat_linked_groups, can_summarize_chat, can_transcribe_chat, can_use_chat_threads, can_view_chat_notices, can_use_chat_groups_filter, can_view_chat_communities, can_share_screen, can_use_call_extras, can_add_call_people, can_share_to_chat, can_use_chat_privacy, can_use_chat_notes, can_use_chat_auto_reply, can_send_chat_audio, can_use_chat_quick_replies, can_select_chats, can_export_chat, can_view_message_info, can_view_chat_calendar, can_manage_chat_calendar, can_send_site_photos, can_view_site_photos, can_manage_site_photos, can_view_asset_empties, can_manage_asset_empties, can_edit_chat_photos, can_set_chat_camera_ratio, can_message_group_members, can_schedule_chat_message, can_use_chat_approvals, can_send_chat_contact, can_send_chat_location, can_send_chat_poll, can_use_chat, can_use_mail, can_view_mail_directory, can_use_mail_groups, can_receive_material, can_return_dispatch, can_give_feedback, can_use_fingerprint, can_view_roster, can_view_my_ot, can_approve_team_ot, can_view_team_checkinout, can_take_break, can_save_ride_places, can_update_check_out, can_add_adhoc_approver, can_view_approval_history, can_view_extension_list, can_use_assistant_voice, can_sign_documents, can_view_payslip, can_request_items, can_email_reports, can_view_group_dashboard, can_view_tasks, can_view_mobile_bill, can_view_service_book, can_view_loan_request, can_view_targets, can_use_ai_assistant, can_handle_assistant_support, can_export_assistant_reports, can_grant_module_access, attendance_project_id, is_blocked, blocked_reason, blocked_at FROM users ORDER BY created_at DESC"
      );
      // Attach each Admin's module_permissions so the Superadmin's "Module Access"
      // UI has them without a separate round trip per row. Only role='admin' rows
      // carry a real (possibly empty) list — a Superadmin implicitly has every
      // module and a plain User never opens the Admin Panel, so both get [].
      const modulePermRows: any = await queryDB("SELECT user_id, module_key FROM admin_module_permissions WHERE company_id = ?", [activeCompanyId()]);
      const modulesByUser = new Map<number, string[]>();
      for (const row of modulePermRows) {
        const list = modulesByUser.get(row.user_id) || [];
        list.push(row.module_key);
        modulesByUser.set(row.user_id, list);
      }
      // Same idea, one level more granular — see PERMISSION_LAYER_MODULES.
      const layerRows: any = await queryDB("SELECT user_id, module_key, layer_key FROM admin_module_permission_layers WHERE company_id = ?", [activeCompanyId()]);
      const layersByUser = new Map<number, Record<string, string[]>>();
      for (const row of layerRows) {
        const byModule = layersByUser.get(row.user_id) || {};
        (byModule[row.module_key] ||= []).push(row.layer_key);
        layersByUser.set(row.user_id, byModule);
      }

      // Last Login Location is sensitive (it's a precise coordinate, not just a
      // name) — only a Superadmin sees it by default. A plain Admin only sees it
      // if the Superadmin has explicitly switched on can_view_login_location for
      // THEIR OWN account. Enforced here server-side (not just hidden in the UI)
      // so a direct API call can't bypass it either.
      const requester = users.find((u: any) => u.id === req.user.id);
      const canSeeLocation =
        req.user.role === "superadmin" || (!!requester && !!Number(requester.can_view_login_location));

      // A plain Admin must never see the Superadmin's account in the Users list —
      // not even a read-only row. Enforced here server-side (not just hidden in the
      // UI) so a direct API call can't expose it either. Only the Superadmin itself
      // sees its own row.
      const visibleUsers = req.user.role === "superadmin"
        ? users
        : users.filter((u: any) => u.role !== "superadmin");

      // Whether the linked Employee record is active (no record: counts as active),
      // so pickers can leave out people who have left.
      const empRows: any[] = (await queryDB("SELECT user_id, is_active, employee_id, designation, department, department_id, email FROM all_employees WHERE user_id IS NOT NULL").catch(() => [])) || [];
      const deptRows: any[] = (await queryDB("SELECT id, name FROM departments").catch(() => [])) || [];
      const deptName = new Map(deptRows.map((d: any) => [Number(d.id), String(d.name)]));
      const inactiveUsers = new Set(empRows.filter((e: any) => Number(e.is_active) === 0).map((e: any) => Number(e.user_id)));
      const departmentByUser = new Map<number, string>();
      // Who's who for every picker: "Name · Employee ID · Designation · Department".
      const empByUser = new Map<number, { employee_code: string | null; designation: string | null }>();
      for (const e of empRows) {
        const uid = Number(e.user_id);
        const dept = (e.department_id && deptName.get(Number(e.department_id))) || e.department;
        if (dept && !departmentByUser.has(uid)) departmentByUser.set(uid, String(dept));
        if (!empByUser.has(uid)) empByUser.set(uid, { employee_code: e.employee_id || null, designation: e.designation || null });
      }
      // ?slim=1 : who's who only, for pickers and filters (no access switches).
      if (String(req.query.slim || "") === "1") {
        return res.json(
          visibleUsers.map((u: any) => ({
            id: u.id,
            name: u.name,
            email: u.email,
            username: u.username,
            role: u.role,
            is_blocked: u.is_blocked,
            employee_active: !inactiveUsers.has(Number(u.id)),
            employee_code: empByUser.get(Number(u.id))?.employee_code || null,
            designation: empByUser.get(Number(u.id))?.designation || null,
            department: departmentByUser.get(Number(u.id)) || null
          }))
        );
      }
      // Department Head (departments.head_user_id) and team Supervisor
      // (department_teams.supervisor_user_id) — only for an account allowed to
      // read Departments (Superadmin always); otherwise the fields are left out.
      const seesDeptRoles =
        req.user.role === "superadmin" || (!!deps.hasModuleLayer && (await deps.hasModuleLayer(req.user, "departments", "read").catch(() => false)));
      const headOf = new Map<number, string[]>();
      const supervisorOf = new Map<number, string[]>();
      if (seesDeptRoles) {
        const add = (m: Map<number, string[]>, uid: any, label: string) => {
          const k = Number(uid);
          if (!k) return;
          const list = m.get(k) || [];
          if (!list.includes(label)) list.push(label);
          m.set(k, list);
        };
        const heads: any[] = (await queryDB("SELECT head_user_id, name FROM departments WHERE head_user_id IS NOT NULL").catch(() => [])) || [];
        for (const h of heads) add(headOf, h.head_user_id, String(h.name));
        const sups: any[] =
          (await queryDB("SELECT t.supervisor_user_id, d.name FROM department_teams t JOIN departments d ON d.id = t.department_id WHERE t.supervisor_user_id IS NOT NULL").catch(() => [])) || [];
        for (const t of sups) add(supervisorOf, t.supervisor_user_id, String(t.name));
      }
      // The employee profile's email, offered in Change Login ID — only to those
      // who can change it there.
      const canEditLogins = req.user.role === "superadmin" || (!!deps.hasModuleLayer && (await deps.hasModuleLayer(req.user, "users", "edit_add").catch(() => false)));
      const profileEmail = new Map<number, string>();
      if (canEditLogins) {
        for (const e of empRows) {
          const mail = String(e.email || "").trim();
          if (mail && !profileEmail.has(Number(e.user_id))) profileEmail.set(Number(e.user_id), mail);
        }
      }
      // Mobile App on (AppAccess.ts): the account's own switch, or the
      // workspace's "New accounts get the Mobile App" when it has none.
      const appRows: any[] = (await queryDB("SELECT id, can_use_app, group_id, role, is_platform_admin FROM users").catch(() => [])) || [];
      const appOnById = new Map<number, boolean>();
      for (const r of appRows) appOnById.set(Number(r.id), r.role === "superadmin" || Number(r.is_platform_admin || 0) === 1 ? true : await appOn(queryDB, r));
      const rows = visibleUsers.map((u: any) => ({
        ...u,
        app_on: appOnById.get(Number(u.id)) ?? true,
        dept_head_of: seesDeptRoles ? headOf.get(Number(u.id)) || [] : undefined,
        dept_supervisor_of: seesDeptRoles ? supervisorOf.get(Number(u.id)) || [] : undefined,
        employee_active: !inactiveUsers.has(Number(u.id)),
        // From the linked Employee record (Users page department filter).
        department: departmentByUser.get(Number(u.id)) || null,
        employee_code: empByUser.get(Number(u.id))?.employee_code || null,
        designation: empByUser.get(Number(u.id))?.designation || null,
        profile_email: canEditLogins ? profileEmail.get(Number(u.id)) || null : undefined,
        last_login_lat: canSeeLocation ? u.last_login_lat : undefined,
        last_login_lng: canSeeLocation ? u.last_login_lng : undefined,
        last_login_at: canSeeLocation ? u.last_login_at : undefined,
        can_edit_delivery_date: u.can_edit_delivery_date === undefined ? true : !!Number(u.can_edit_delivery_date),
        can_job_edit: !!Number(u.can_job_edit),
        can_use_attendance: u.role === "superadmin" ? true : !!Number(u.can_use_attendance),
        // Pinned Project for Remote Attendance (Admin Panel -> Users -> "Attend.
        // Project", right next to can_use_attendance) — null means unrestricted.
        // Never set for 'superadmin'.
        attendance_project_id: u.role === "superadmin" ? null : (u.attendance_project_id ?? null),
        can_use_tracking: u.role === "superadmin" ? true : !!Number(u.can_use_tracking),
        can_view_login_location: u.role === "superadmin" ? true : !!Number(u.can_view_login_location),
        can_access_user_panel: u.role === "admin" ? !!Number(u.can_access_user_panel) : false,
        can_manage_leave: u.role === "superadmin" ? true : !!Number(u.can_manage_leave),
        can_view_movement_claims: u.role === "superadmin" ? true : !!Number(u.can_view_movement_claims),
        can_view_bill_claims: u.role === "superadmin" ? true : !!Number(u.can_view_bill_claims),
        can_view_budget_module: u.role === "superadmin" ? true : u.can_view_budget_module === undefined ? true : !!Number(u.can_view_budget_module),
        can_view_leave_summary: u.role === "superadmin" ? true : !!Number(u.can_view_leave_summary),
        can_view_timesheet: u.role === "superadmin" ? true : !!Number(u.can_view_timesheet),
        can_use_calls: u.role === "superadmin" ? true : !!Number(u.can_use_calls),
        can_use_disappearing: u.role === "superadmin" ? true : !!Number(u.can_use_disappearing || 0),
        can_send_chat_video: u.role === "superadmin" ? true : !!Number(u.can_send_chat_video || 0),
        can_use_link_preview: u.role === "superadmin" ? true : !!Number(u.can_use_link_preview || 0),
        can_translate_chat: u.role === "superadmin" ? true : !!Number(u.can_translate_chat || 0),
        can_mention_all_chat: u.role === "superadmin" ? true : !!Number(u.can_mention_all_chat || 0),
        can_use_chat_bubbles: u.role === "superadmin" ? true : !!Number(u.can_use_chat_bubbles || 0),
        can_select_chat_messages: u.role === "superadmin" ? true : !!Number(u.can_select_chat_messages || 0),
        can_view_chat_albums: u.role === "superadmin" ? true : !!Number(u.can_view_chat_albums || 0),
        can_use_chat_notify_options: u.role === "superadmin" ? true : !!Number(u.can_use_chat_notify_options || 0),
        can_report_chat_messages: u.role === "superadmin" ? true : !!Number(u.can_report_chat_messages || 0),
        can_use_chat_join_controls: u.role === "superadmin" ? true : !!Number(u.can_use_chat_join_controls || 0),
        can_use_chat_linked_groups: u.role === "superadmin" ? true : !!Number(u.can_use_chat_linked_groups || 0),
        can_summarize_chat: u.role === "superadmin" ? true : !!Number(u.can_summarize_chat || 0),
        can_transcribe_chat: u.role === "superadmin" ? true : !!Number(u.can_transcribe_chat || 0),
        can_use_chat_threads: u.role === "superadmin" ? true : !!Number(u.can_use_chat_threads || 0),
        can_view_chat_notices: u.role === "superadmin" ? true : !!Number(u.can_view_chat_notices || 0),
        can_use_chat_groups_filter: u.role === "superadmin" ? true : !!Number(u.can_use_chat_groups_filter || 0),
        can_view_chat_communities: u.role === "superadmin" ? true : !!Number(u.can_view_chat_communities || 0),
        can_share_screen: u.role === "superadmin" ? true : !!Number(u.can_share_screen || 0),
        can_use_call_extras: u.role === "superadmin" ? true : !!Number(u.can_use_call_extras || 0),
        can_add_call_people: u.role === "superadmin" ? true : !!Number(u.can_add_call_people || 0),
        can_share_to_chat: u.role === "superadmin" ? true : !!Number(u.can_share_to_chat || 0),
        can_use_chat_privacy: u.role === "superadmin" ? true : !!Number(u.can_use_chat_privacy || 0),
        can_use_chat_notes: u.role === "superadmin" ? true : !!Number(u.can_use_chat_notes || 0),
        can_use_chat_auto_reply: u.role === "superadmin" ? true : !!Number(u.can_use_chat_auto_reply || 0),
        can_send_chat_audio: u.role === "superadmin" ? true : !!Number(u.can_send_chat_audio || 0),
        can_use_chat_quick_replies: u.role === "superadmin" ? true : !!Number(u.can_use_chat_quick_replies || 0),
        can_select_chats: u.role === "superadmin" ? true : !!Number(u.can_select_chats || 0),
        can_export_chat: u.role === "superadmin" ? true : !!Number(u.can_export_chat || 0),
        can_view_message_info: u.role === "superadmin" ? true : !!Number(u.can_view_message_info || 0),
        can_view_chat_calendar: u.role === "superadmin" ? true : !!Number(u.can_view_chat_calendar || 0),
        can_manage_chat_calendar: u.role === "superadmin" ? true : !!Number(u.can_manage_chat_calendar || 0),
        can_send_site_photos: u.role === "superadmin" ? true : !!Number(u.can_send_site_photos || 0),
        can_view_site_photos: u.role === "superadmin" ? true : !!Number(u.can_view_site_photos || 0),
        can_manage_site_photos: u.role === "superadmin" ? true : !!Number(u.can_manage_site_photos || 0),
        can_view_asset_empties: u.role === "superadmin" ? true : !!Number(u.can_view_asset_empties || 0),
        can_manage_asset_empties: u.role === "superadmin" ? true : !!Number(u.can_manage_asset_empties || 0),
        can_edit_chat_photos: u.role === "superadmin" ? true : !!Number(u.can_edit_chat_photos || 0),
        can_set_chat_camera_ratio: u.role === "superadmin" ? true : !!Number(u.can_set_chat_camera_ratio || 0),
        can_message_group_members: u.role === "superadmin" ? true : !!Number(u.can_message_group_members || 0),
        can_schedule_chat_message: u.role === "superadmin" ? true : !!Number(u.can_schedule_chat_message || 0),
        can_use_chat_approvals: u.role === "superadmin" ? true : !!Number(u.can_use_chat_approvals || 0),
        can_send_chat_contact: u.role === "superadmin" ? true : !!Number(u.can_send_chat_contact || 0),
        can_send_chat_location: u.role === "superadmin" ? true : !!Number(u.can_send_chat_location || 0),
        can_send_chat_poll: u.role === "superadmin" ? true : !!Number(u.can_send_chat_poll || 0),
        can_use_chat: u.role === "superadmin" ? true : Number(u.can_use_chat ?? 1) !== 0,
        can_use_mail: u.role === "superadmin" ? true : !!Number(u.can_use_mail),
        can_view_mail_directory: u.role === "superadmin" ? true : !!Number(u.can_view_mail_directory || 0),
        can_use_mail_groups: u.role === "superadmin" ? true : !!Number(u.can_use_mail_groups || 0),
        can_receive_material: u.role === "superadmin" ? true : !!Number(u.can_receive_material || 0),
        can_return_dispatch: u.role === "superadmin" ? true : !!Number(u.can_return_dispatch || 0),
        can_give_feedback: u.role === "superadmin" ? true : !!Number(u.can_give_feedback || 0),
        can_use_fingerprint: u.role === "superadmin" ? true : !!Number(u.can_use_fingerprint || 0),
        can_view_roster: u.role === "superadmin" ? true : !!Number(u.can_view_roster),
        can_view_my_ot: u.role === "superadmin" ? true : !!Number(u.can_view_my_ot || 0),
        can_approve_team_ot: u.role === "superadmin" ? true : !!Number(u.can_approve_team_ot || 0),
        can_view_team_checkinout: u.role === "superadmin" ? true : !!Number(u.can_view_team_checkinout || 0),
        can_take_break: u.role === "superadmin" ? true : !!Number(u.can_take_break),
        can_save_ride_places: u.role === "superadmin" ? true : !!Number(u.can_save_ride_places),
        can_update_check_out: u.role === "superadmin" ? true : !!Number(u.can_update_check_out),
        can_add_adhoc_approver: u.role === "superadmin" ? true : !!Number(u.can_add_adhoc_approver || 0),
        can_view_approval_history: u.role === "superadmin" ? true : !!Number(u.can_view_approval_history || 0),
        can_view_extension_list: u.role === "superadmin" ? true : !!Number(u.can_view_extension_list || 0),
        can_use_assistant_voice: u.role === "superadmin" ? true : !!Number(u.can_use_assistant_voice || 0),
        can_sign_documents: u.role === "superadmin" ? true : !!Number(u.can_sign_documents),
        can_view_payslip: u.role === "superadmin" ? true : !!Number(u.can_view_payslip),
        can_request_items: u.role === "superadmin" ? true : !!Number(u.can_request_items),
        can_email_reports: u.role === "superadmin" ? true : !!Number(u.can_email_reports),
        can_view_group_dashboard: u.role === "superadmin" ? true : !!Number(u.can_view_group_dashboard),
        can_view_tasks: u.role === "superadmin" ? true : !!Number(u.can_view_tasks),
        can_view_mobile_bill: u.role === "superadmin" ? true : !!Number(u.can_view_mobile_bill),
        can_view_service_book: u.role === "superadmin" ? true : !!Number(u.can_view_service_book),
        can_view_loan_request: u.role === "superadmin" ? true : !!Number(u.can_view_loan_request),
        can_view_targets: u.role === "superadmin" ? true : !!Number(u.can_view_targets),
        can_use_ai_assistant: u.role === "superadmin" ? true : Number(u.can_use_ai_assistant ?? 1) !== 0,
        can_handle_assistant_support: u.role === "superadmin" ? true : !!Number(u.can_handle_assistant_support || 0),
        can_export_assistant_reports: u.role === "superadmin" ? true : !!Number(u.can_export_assistant_reports || 0),
        can_view_leave_application: u.role === "superadmin" ? true : !!Number(u.can_view_leave_application),
        can_view_my_leave: u.role === "superadmin" ? true : !!Number(u.can_view_my_leave),
        can_grant_module_access: u.role === "admin" ? !!Number(u.can_grant_module_access) : false,
        module_permissions: (u.role === "admin" || u.role === "user") ? (modulesByUser.get(u.id) || []) : [],
        module_permission_layers: (u.role === "admin" || u.role === "user") ? (layersByUser.get(u.id) || {}) : {}
      }));
      // ?compact=1 : the same rows with nothing left out, only sent small
      // (src/lib/compactRows.ts) — the Users page.
      res.json(String(req.query.compact || "") === "1" ? packRows(rows) : rows);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Bulk User Import (Admin Panel -> Users -> Bulk Add Users): each row is just
  // { sl, project_name, password }. The Project Name becomes both the account's
  // display Name and its login ID (Project Name with spaces stripped + lowercased,
  // stored in users.username) — these users log in with Project Name + Password,
  // no email. Rules enforced per row, same order as given:
  //  - Project Name and Password are required.
  //  - Password must be exactly 6 characters.
  //  - A row is skipped (not imported) if its Project Name (login ID) is already
  //    taken by an existing user OR an earlier row in this same import.
  //  - A row is skipped if its Password matches any OTHER account's password —
  //    either an existing user's (checked via bcrypt against the stored hash,
  //    since passwords are never stored in plain text) or an earlier row in this
  //    same import. This is a deliberate business rule: no two accounts may share
  //    a password, even though the login ID would still disambiguate them.
  // Every row is reported back as either created or skipped (with a reason) so the
  // Admin can see exactly what happened without guessing from a single count.
  app.post("/api/users/bulk", authenticateToken, requireAdmin, requireModule("users"), requireModuleLayer("users", "entry_upload"), async (req, res) => {
    try {
      const rows = req.body?.rows;
      if (!Array.isArray(rows) || rows.length === 0) {
        return res.status(400).json({ error: "No rows to import" });
      }

      const existingUsers = await queryDB("SELECT username, password_hash FROM users");
      const existingUsernames = new Set(
        existingUsers.map((u: any) => (u.username || "").toLowerCase()).filter(Boolean)
      );
      // Grows as rows are created, so later rows in the same batch are also checked
      // against passwords created earlier in this same batch (not just pre-existing ones).
      const hashesToCheck: string[] = existingUsers.map((u: any) => u.password_hash).filter(Boolean);
      const usedPasswordsInBatch = new Set<string>();

      const created: any[] = [];
      const skipped: any[] = [];

      for (let i = 0; i < rows.length; i++) {
        const row = rows[i] || {};
        const sl = row.sl ?? i + 1;
        const projectName = String(row.project_name ?? "").trim();
        const password = String(row.password ?? "");

        if (!projectName || !password) {
          skipped.push({ sl, project_name: projectName, reason: "Project Name and Password are required" });
          continue;
        }
        if (password.length !== 6) {
          skipped.push({ sl, project_name: projectName, reason: "Password must be exactly 6 characters" });
          continue;
        }

        const username = projectName.replace(/\s+/g, "").toLowerCase();
        if (existingUsernames.has(username)) {
          skipped.push({ sl, project_name: projectName, reason: "A user for this Project Name already exists" });
          continue;
        }

        if (usedPasswordsInBatch.has(password)) {
          skipped.push({ sl, project_name: projectName, reason: "Duplicate password (already used earlier in this import)" });
          continue;
        }
        let passwordReused = false;
        for (const hash of hashesToCheck) {
          if (await bcrypt.compare(password, hash)) {
            passwordReused = true;
            break;
          }
        }
        if (passwordReused) {
          skipped.push({ sl, project_name: projectName, reason: "This password is already used by another account" });
          continue;
        }

        const password_hash = await bcrypt.hash(password, 10);
        const result = await queryDB(
          "INSERT INTO users (name, email, username, password_hash, role) VALUES (?, NULL, ?, ?, 'user')",
          [projectName, username, password_hash]
        );

        existingUsernames.add(username);
        usedPasswordsInBatch.add(password);
        hashesToCheck.push(password_hash);
        created.push({ sl, id: result.insertId, project_name: projectName, username });
      }

      res.json({
        success: true,
        created,
        skipped,
        created_count: created.length,
        skipped_count: skipped.length
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Bulk import failed" });
    }
  });

  // Promote/demote a User <-> Admin. Superadmin-only — deciding who is an Admin and
  // who stays a plain User is the whole point of the Superadmin role, so this is
  // never reachable by a regular Admin even though they can otherwise manage users.
  app.put("/api/users/:id/role", authenticateToken, requireSuperAdmin, async (req: any, res) => {
    try {
      const { id } = req.params;
      const { role } = req.body;
      if (!["admin", "user"].includes(role)) {
        return res.status(400).json({ error: "Invalid role" });
      }

      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role === "superadmin") {
        return res.status(400).json({ error: "The Superadmin account's role can't be changed here." });
      }

      await queryDB("UPDATE users SET role = ? WHERE id = ?", [role, id]);
      // Demoting an Admin back to a plain User clears any module grants they had —
      // otherwise they'd silently keep them if a Superadmin later re-promotes them
      // without noticing the stale grants. Same reasoning for the two other
      // Admin-only toggles (Login Location visibility, User Panel access).
      if (role === "user") {
        await queryDB("DELETE FROM admin_module_permissions WHERE user_id = ?", [id]);
        await queryDB("DELETE FROM admin_module_permission_layers WHERE user_id = ?", [id]);
        await queryDB("DELETE FROM attendance_report_department_access WHERE user_id = ?", [id]);
        await queryDB("DELETE FROM leave_application_department_access WHERE user_id = ?", [id]);
        await queryDB("DELETE FROM bill_claim_department_access WHERE user_id = ?", [id]);
        await queryDB("DELETE FROM duty_roster_department_access WHERE user_id = ?", [id]).catch(() => {});
        await queryDB("DELETE FROM claim_department_access WHERE user_id = ?", [id]).catch(() => {});
        await queryDB("UPDATE users SET can_view_login_location = 0, can_access_user_panel = 0 WHERE id = ?", [id]);
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The Self Service switches and Department scopes inside the Module Access
  // popup (Check In/Out, Timesheet, Leave Application, Monthly Attendance
  // Report departments…) follow the same rule as the modules themselves: a
  // Superadmin can set them for anyone; an Admin with can_grant_module_access
  // (requireModuleGrantAccess, used before this) only for a role='user'
  // account, never another Admin.
  const requireUserTargetUnlessSuperadmin = async (req: any, res: any, next: any) => {
    if (req.user?.role === "superadmin") return next();
    try {
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [req.params.id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "user") {
        return res.status(403).json({ error: "Only the Superadmin can change another Admin's access." });
      }
      next();
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  // Sets which Admin Panel modules a given Admin or User may access — the tabs
  // are: projects, mprs, imports, reports, users, recycle, editlog, etc. Normally
  // Superadmin-only; a plain Admin reaches these two routes only once the
  // Superadmin has switched on can_grant_module_access for THEIR account (see
  // requireModuleGrantAccess in server.ts) — and even then, the PUT below still
  // blocks them from touching another 'admin' account, so a delegated Admin can
  // only ever grant/revoke Module Access for a plain 'user'.
  app.get("/api/users/:id/module-permissions", authenticateToken, requireModuleGrantAccess, async (req, res) => {
    try {
      const { id } = req.params;
      const rows: any = await queryDB("SELECT module_key FROM admin_module_permissions WHERE user_id = ? AND company_id = ?", [id, activeCompanyId()]);
      res.json({ modules: rows.map((r: any) => r.module_key) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/users/:id/module-permissions", authenticateToken, requireModuleGrantAccess, async (req: any, res) => {
    try {
      const { id } = req.params;
      const modules: string[] = Array.isArray(req.body?.modules) ? req.body.modules : [];
      const valid = modules.filter((m) => adminModuleKeys.includes(m));

      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Module access only applies to Admin and User accounts." });
      }
      // A delegated (non-superadmin) Admin using can_grant_module_access can only
      // ever reach a role='user' target — promoting what another ADMIN can see in
      // the Admin Panel stays exclusively the Superadmin's call, same as who gets
      // promoted to 'admin' in the first place (PUT /api/users/:id/role below).
      if (req.user.role !== "superadmin" && target[0].role !== "user") {
        return res.status(403).json({ error: "Only the Superadmin can set another Admin's Module Access." });
      }

      // Module Access is per company — this saves the active company's set.
      await queryDB("DELETE FROM admin_module_permissions WHERE user_id = ? AND company_id = ?", [id, activeCompanyId()]);
      for (const moduleKey of valid) {
        await queryDB("INSERT INTO admin_module_permissions (user_id, module_key, company_id) VALUES (?, ?, ?)", [id, moduleKey, activeCompanyId()]);
      }
      res.json({ success: true, modules: valid });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Granular per-module action layers (Read Only/Edit-Add/Entry-Upload/
  // Delete-Trash/Permanent Delete) for ONE module at a time — Admin Panel ->
  // Users -> Module Access shows this checkbox row once a module listed in
  // PERMISSION_LAYER_MODULES (rolled out module by module — see that
  // constant in server.ts/src/types.ts for the current list) is itself
  // ticked above. Layered ON TOP of admin_module_permissions, same
  // "only meaningful/only saved while the module checkbox is ticked" rule
  // as the Department-scope endpoints just below. Same gate
  // (requireModuleGrantAccess) and same delegated-Admin restriction (only a
  // Superadmin may touch another 'admin' target) as the module-permissions
  // pair above, since this is just a finer-grained extension of that same
  // grant.
  app.get("/api/users/:id/module-permission-layers", authenticateToken, requireModuleGrantAccess, async (req, res) => {
    try {
      const { id } = req.params;
      const moduleKey = String(req.query?.module || "");
      const rows: any = await queryDB(
        "SELECT layer_key FROM admin_module_permission_layers WHERE user_id = ? AND module_key = ? AND company_id = ?",
        [id, moduleKey, activeCompanyId()]
      );
      res.json({ layers: rows.map((r: any) => r.layer_key) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/users/:id/module-permission-layers", authenticateToken, requireModuleGrantAccess, async (req: any, res) => {
    try {
      const { id } = req.params;
      const moduleKey = String(req.body?.module || "");
      const allowedLayerKeys = moduleLayerKeySets[moduleKey];
      if (!allowedLayerKeys) {
        return res.status(400).json({ error: "This module doesn't support permission layers yet." });
      }
      const layers: string[] = Array.isArray(req.body?.layers) ? req.body.layers : [];
      const valid = layers.filter((l) => allowedLayerKeys.includes(l));

      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Permission layers only apply to Admin and User accounts." });
      }
      if (req.user.role !== "superadmin" && target[0].role !== "user") {
        return res.status(403).json({ error: "Only the Superadmin can set another Admin's permission layers." });
      }

      await queryDB("DELETE FROM admin_module_permission_layers WHERE user_id = ? AND module_key = ? AND company_id = ?", [id, moduleKey, activeCompanyId()]);
      for (const layerKey of valid) {
        await queryDB(
          "INSERT INTO admin_module_permission_layers (user_id, module_key, layer_key, company_id) VALUES (?, ?, ?, ?)",
          [id, moduleKey, layerKey, activeCompanyId()]
        );
      }
      res.json({ success: true, module: moduleKey, layers: valid });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Superadmin: department-wise scope for the 'attendance_reports' module
  // specifically (Admin Panel -> Users -> Module Access -> "Attendance
  // Report Departments", shown once that module's own checkbox above is
  // ticked). Layered on TOP of module-permissions, not a replacement for it —
  // the account still needs 'attendance_reports' granted there for any of
  // this to matter; see requireModule("attendance_reports") in
  // AttendanceRoutes.ts and getAttendanceReportDeptScope() in server.ts,
  // which every GET /api/attendance/report/* route now calls. No rows for a
  // user means unrestricted — every Department visible, exactly like before
  // this feature existed — so granting the module alone (leaving this unset)
  // keeps today's behavior. Applies equally to role 'admin' and role 'user'
  // accounts, and to accounts that supervise no Department at all — the
  // Department picker in the modal only uses supervisor_user_id client-side
  // to pre-tick a sensible starting selection, it isn't required here.
  app.get("/api/users/:id/attendance-report-departments", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const rows: any = await queryDB(
        "SELECT department FROM attendance_report_department_access WHERE user_id = ? ORDER BY department ASC",
        [id]
      );
      res.json({ departments: rows.map((r: any) => r.department) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/users/:id/attendance-report-departments", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const requested: string[] = Array.isArray(req.body?.departments) ? req.body.departments : [];

      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Attendance Report Department access only applies to Admin and User accounts." });
      }

      // Only real Department names (Admin Panel -> Departments) can be scoped
      // to — silently drops anything else (a stale/typo'd name) instead of
      // rejecting the whole request, same forgiving convention the
      // module-permissions `valid = modules.filter(...)` above uses.
      const realDepartments: any = await queryDB("SELECT name FROM departments");
      const realNames = new Set(realDepartments.map((d: any) => d.name));
      const valid = Array.from(
        new Set(requested.map((d) => String(d).trim()).filter((d) => d && realNames.has(d)))
      );

      await queryDB("DELETE FROM attendance_report_department_access WHERE user_id = ?", [id]);
      for (const department of valid) {
        await queryDB("INSERT INTO attendance_report_department_access (user_id, department) VALUES (?, ?)", [id, department]);
      }
      res.json({ success: true, departments: valid });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Superadmin: department-wise scope for the 'leave_applications' module —
  // exact same shape/rules as the 'attendance_report_departments' pair above,
  // just backed by leave_application_department_access instead (Admin Panel
  // -> Users -> Module Access -> "Leave Application Departments", shown once
  // 'leave_applications' is ticked). No rows for a user means unrestricted —
  // every Department's Leave Applications visible, exactly like granting the
  // module alone. Applies equally to role 'admin' and role 'user' accounts,
  // and to accounts that supervise no Department at all — the Department
  // picker in the modal only uses supervisor_user_id client-side to pre-tick
  // a sensible starting selection, it isn't required here.
  app.get("/api/users/:id/leave-application-departments", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const rows: any = await queryDB(
        "SELECT department FROM leave_application_department_access WHERE user_id = ? ORDER BY department ASC",
        [id]
      );
      res.json({ departments: rows.map((r: any) => r.department) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/users/:id/leave-application-departments", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const requested: string[] = Array.isArray(req.body?.departments) ? req.body.departments : [];

      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Leave Application Department access only applies to Admin and User accounts." });
      }

      // Only real Department names (Admin Panel -> Departments) can be scoped
      // to — same forgiving convention as attendance-report-departments above.
      const realDepartments: any = await queryDB("SELECT name FROM departments");
      const realNames = new Set(realDepartments.map((d: any) => d.name));
      const valid = Array.from(
        new Set(requested.map((d) => String(d).trim()).filter((d) => d && realNames.has(d)))
      );

      await queryDB("DELETE FROM leave_application_department_access WHERE user_id = ?", [id]);
      for (const department of valid) {
        await queryDB("INSERT INTO leave_application_department_access (user_id, department) VALUES (?, ?)", [id, department]);
      }
      res.json({ success: true, departments: valid });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Superadmin: department-wise scope for the 'bill_claim' module — exact
  // same shape/rules as the 'attendance_report_departments'/'leave_
  // application_departments' pairs above, just backed by bill_claim_
  // department_access instead (Admin Panel -> Users -> Module Access ->
  // "Bill Claim Departments", shown once 'bill_claim' is ticked). No
  // rows for a user means unrestricted — every Department's Conveyance Bill
  // Claims visible, exactly like granting the module alone. Applies equally
  // to role 'admin' and role 'user' accounts, and to accounts that supervise
  // no Department at all — the Department picker in the modal only uses
  // supervisor_user_id client-side to pre-tick a sensible starting
  // selection, it isn't required here.
  app.get("/api/users/:id/bill-claim-departments", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const rows: any = await queryDB(
        "SELECT department FROM bill_claim_department_access WHERE user_id = ? ORDER BY department ASC",
        [id]
      );
      res.json({ departments: rows.map((r: any) => r.department) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/users/:id/bill-claim-departments", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const requested: string[] = Array.isArray(req.body?.departments) ? req.body.departments : [];

      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Bill Claim Department access only applies to Admin and User accounts." });
      }

      // Only real Department names (Admin Panel -> Departments) can be scoped
      // to — same forgiving convention as attendance-report-departments above.
      const realDepartments: any = await queryDB("SELECT name FROM departments");
      const realNames = new Set(realDepartments.map((d: any) => d.name));
      const valid = Array.from(
        new Set(requested.map((d) => String(d).trim()).filter((d) => d && realNames.has(d)))
      );

      await queryDB("DELETE FROM bill_claim_department_access WHERE user_id = ?", [id]);
      for (const department of valid) {
        await queryDB("INSERT INTO bill_claim_department_access (user_id, department) VALUES (?, ?)", [id, department]);
      }
      res.json({ success: true, departments: valid });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Department scope for the 'claims' module (Check In/Out tab,
  // MovementClaimRoutes.ts, claim_department_access) — same shape and rules as
  // bill-claim-departments above: no rows = every Department.
  app.get("/api/users/:id/claim-departments", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const rows: any = await queryDB("SELECT department FROM claim_department_access WHERE user_id = ? ORDER BY department ASC", [req.params.id]).catch(() => []);
      res.json({ departments: rows.map((r: any) => r.department) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/users/:id/claim-departments", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const requested: string[] = Array.isArray(req.body?.departments) ? req.body.departments : [];
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Check In/Out Department access only applies to Admin and User accounts." });
      }
      const realDepartments: any = await queryDB("SELECT name FROM departments");
      const realNames = new Set(realDepartments.map((d: any) => d.name));
      const valid = Array.from(new Set(requested.map((d) => String(d).trim()).filter((d) => d && realNames.has(d))));
      await queryDB("DELETE FROM claim_department_access WHERE user_id = ?", [id]);
      for (const department of valid) {
        await queryDB("INSERT INTO claim_department_access (user_id, department) VALUES (?, ?)", [id, department]);
      }
      res.json({ success: true, departments: valid });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Department scope for the 'duty_roster' module (RosterRoutes.ts,
  // duty_roster_department_access): ticked Departments = this account sees
  // and sets only those Departments' roster and can't change the shifts; no
  // rows = every Department (HR's full setup). Same shape and rules as
  // bill-claim-departments above.
  app.get("/api/users/:id/roster-departments", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const rows: any = await queryDB("SELECT department FROM duty_roster_department_access WHERE user_id = ? ORDER BY department ASC", [id]);
      res.json({ departments: rows.map((r: any) => r.department) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/users/:id/roster-departments", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const requested: string[] = Array.isArray(req.body?.departments) ? req.body.departments : [];
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Duty Roster Department access only applies to Admin and User accounts." });
      }
      const realDepartments: any = await queryDB("SELECT name FROM departments");
      const realNames = new Set(realDepartments.map((d: any) => d.name));
      const valid = Array.from(new Set(requested.map((d) => String(d).trim()).filter((d) => d && realNames.has(d))));
      await queryDB("DELETE FROM duty_roster_department_access WHERE user_id = ?", [id]);
      for (const department of valid) {
        await queryDB("INSERT INTO duty_roster_department_access (user_id, department) VALUES (?, ?)", [id, department]);
      }
      res.json({ success: true, departments: valid });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Employee Tracking -> whom this account may see (TrackingScope.ts):
  // Departments, single Employees and the rules (their teams / direct reports /
  // the Department they head); all empty = everyone. The GET also returns the
  // Employees to pick from (Name · ID · Designation · Department) and whom
  // each rule covers right now.
  app.get("/api/users/:id/tracking-scope", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const lists = await getTrackingScopeLists(queryDB, Number(req.params.id));
      const people = await trackingRulePeople(queryDB, Number(req.params.id));
      const employees: any[] =
        (await queryDB("SELECT id, employee_id, name, designation, department FROM all_employees WHERE is_active = 1 ORDER BY name ASC", [])) || [];
      res.json({
        ...lists,
        rule_people: Object.fromEntries(TRACKING_RULES.map((r) => [r, { labels: people[r].labels, employee_ids: people[r].employee_ids }])),
        employees: employees.map((e) => ({ id: Number(e.id), employee_id: e.employee_id || "", name: e.name, designation: e.designation || "", department: e.department || "" }))
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/users/:id/tracking-scope", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Employee Tracking scope only applies to Admin and User accounts." });
      }
      const requestedDepts: string[] = Array.isArray(req.body?.departments) ? req.body.departments : [];
      const requestedEmps: number[] = Array.isArray(req.body?.employee_ids) ? req.body.employee_ids : [];
      // Only real Departments and Employees — anything else is dropped.
      const realDepartments: any = await queryDB("SELECT name FROM departments");
      const realNames = new Set(realDepartments.map((d: any) => d.name));
      const departments = Array.from(new Set(requestedDepts.map((d) => String(d).trim()).filter((d) => d && realNames.has(d))));
      const realEmployees: any = await queryDB("SELECT id FROM all_employees");
      const realIds = new Set<number>(realEmployees.map((e: any) => Number(e.id)));
      const employee_ids = Array.from(new Set(requestedEmps.map(Number).filter((n) => realIds.has(n))));
      // A page from before the rules existed doesn't send them: left as they are.
      if (Array.isArray(req.body?.rules)) {
        const rules = TRACKING_RULES.filter((r) => req.body.rules.includes(r));
        for (const r of rules) await queryDB("INSERT IGNORE INTO tracking_rule_access (user_id, rule_key) VALUES (?, ?)", [id, r]);
        for (const r of TRACKING_RULES) if (!rules.includes(r)) await queryDB("DELETE FROM tracking_rule_access WHERE user_id = ? AND rule_key = ?", [id, r]);
      }
      await queryDB("DELETE FROM tracking_department_access WHERE user_id = ?", [id]);
      for (const department of departments) {
        await queryDB("INSERT INTO tracking_department_access (user_id, department) VALUES (?, ?)", [id, department]);
      }
      await queryDB("DELETE FROM tracking_employee_access WHERE user_id = ?", [id]);
      for (const pk of employee_ids) {
        await queryDB("INSERT INTO tracking_employee_access (user_id, employee_pk) VALUES (?, ?)", [id, pk]);
      }
      res.json({ success: true, departments, employee_ids });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Superadmin-only: grant/revoke a given Admin's ability to see OTHER users' Last
  // Login Location (the exact GPS coordinates captured at login) in Admin Panel ->
  // Users. OFF by default for every Admin — a Superadmin always sees it and this
  // never needs to be (and can't be) granted to a plain 'user' account.
  app.put("/api/users/:id/login-location-access", authenticateToken, requireSuperAdmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canView = !!req.body?.can_view_login_location;

      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin") {
        return res.status(400).json({ error: "Login Location access only applies to Admin accounts." });
      }

      await queryDB("UPDATE users SET can_view_login_location = ? WHERE id = ?", [canView ? 1 : 0, id]);
      res.json({ success: true, can_view_login_location: canView });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Superadmin-only: grant/revoke a given Admin's ability to ALSO use the User
  // Panel (mark Remote Attendance, submit Claims/Conveyance Bills, enter Job/MPR
  // data) alongside their normal Admin Panel — the same on/off switch pattern as
  // login-location-access above. OFF by default for every Admin; never applies to
  // a plain User (already has it by definition) or to a Superadmin.
  app.put("/api/users/:id/user-panel-access", authenticateToken, requireSuperAdmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canAccess = !!req.body?.can_access_user_panel;

      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin") {
        return res.status(400).json({ error: "User Panel access only applies to Admin accounts." });
      }

      await queryDB("UPDATE users SET can_access_user_panel = ? WHERE id = ?", [canAccess ? 1 : 0, id]);
      res.json({ success: true, can_access_user_panel: canAccess });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Superadmin-only: grant/revoke a given Admin OR User account's ability to edit
  // OTHER accounts' Leave balances on Self Service -> Leave Management (see
  // GET/PUT /api/leave-balances below) — same on/off switch pattern as
  // user-panel-access above, but (unlike that one) applies to BOTH roles since
  // Leave Management isn't Admin Panel-only. Never applies to the Superadmin
  // itself, which always has this implicitly.
  app.put("/api/users/:id/leave-management-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canManage = !!req.body?.can_manage_leave;

      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Leave Management access only applies to Admin and User accounts." });
      }

      await queryDB("UPDATE users SET can_manage_leave = ? WHERE id = ?", [canManage ? 1 : 0, id]);
      res.json({ success: true, can_manage_leave: canManage });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Superadmin-only: grant/revoke a given Admin OR User account's ability to
  // see/use the Check In/Out (GPS Check In/Out) section on their own User
  // Panel at all — same on/off switch pattern as leave-management-access above,
  // applying to BOTH roles. Nothing shows (and the underlying /api/claims/*
  // self-service routes are blocked server-side too — see requireMovementClaimAccess)
  // until the Superadmin explicitly grants it, matching every other module in
  // this app. Never applies to the Superadmin itself, which always has this
  // implicitly.
  app.put("/api/users/:id/movement-claim-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canView = !!req.body?.can_view_movement_claims;

      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Check In/Out access only applies to Admin and User accounts." });
      }

      await queryDB("UPDATE users SET can_view_movement_claims = ? WHERE id = ?", [canView ? 1 : 0, id]);
      res.json({ success: true, can_view_movement_claims: canView });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Superadmin-only: grant/revoke a given Admin OR User account's ability to
  // see/use the Bill Claim section on their own User Panel at all —
  // same on/off switch pattern as movement-claim-access above.
  app.put("/api/users/:id/bill-claim-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canView = !!req.body?.can_view_bill_claims;

      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Bill Claim access only applies to Admin and User accounts." });
      }

      await queryDB("UPDATE users SET can_view_bill_claims = ? WHERE id = ?", [canView ? 1 : 0, id]);
      res.json({ success: true, can_view_bill_claims: canView });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Superadmin-only: grant/revoke a given Admin OR User account's ability to
  // see/use the core Budget/Jobs/Job Entry Details workflow ("Select a
  // Budget", "Jobs", "Job Entry Details" — mobile tiles, BottomNav tabs, and
  // the Navbar/GlobalSidebar "Jobs" menu's Entry/Jobs/Entry Details items) on
  // their own User Panel at all — same on/off switch pattern as
  // movement-claim-access above, except ON by default (see the ALTER TABLE),
  // so this only ever needs to be called to turn it OFF for a given account.
  app.put("/api/users/:id/budget-module-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canView = !!req.body?.can_view_budget_module;

      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Budget/Jobs access only applies to Admin and User accounts." });
      }

      await queryDB("UPDATE users SET can_view_budget_module = ? WHERE id = ?", [canView ? 1 : 0, id]);
      res.json({ success: true, can_view_budget_module: canView });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Superadmin-only: grant/revoke a given Admin OR User account's ability to
  // see/use Self Service -> Timesheet at all — same on/off switch pattern as
  // movement-claim-access above.
  app.put("/api/users/:id/timesheet-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canView = !!req.body?.can_view_timesheet;

      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Timesheet access only applies to Admin and User accounts." });
      }

      await queryDB("UPDATE users SET can_view_timesheet = ? WHERE id = ?", [canView ? 1 : 0, id]);
      res.json({ success: true, can_view_timesheet: canView });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Superadmin-only: grant/revoke a given Admin OR User account's ability to
  // see/use Self Service -> Leave Application at all — same on/off switch
  // pattern as movement-claim-access above. Leave Application and the old
  // "My Leave" are one page now (LeaveReviewPage.tsx: apply + own balance),
  // Superadmin-only (or a delegated Admin, same gate as the switches above):
  // grant/revoke a given Admin OR User account's Chat audio/video calls
  // (CallRoutes.ts) — OFF by default.
  // Superadmin-only (or a delegated Admin, same gate as the switches above):
  // Admin Dashboard "See all companies (group view)" — in the mother company,
  // Quick View / attendance / leave figures cover every company of the group
  // (see DASHBOARD_GROUP_SCOPE_PATHS in server.ts). OFF by default.
  // Self Service -> My Tasks (TaskRoutes.ts): tasks given to this account,
  // Request to HR, and — for a department head — My Team. OFF by default.
  app.put("/api/users/:id/tasks-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_view_tasks;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "My Tasks only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_tasks = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_view_tasks: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Self Service -> My SIM & Bill (MobileBillRoutes.ts): own SIMs, limits,
  // bills, and applying for a higher limit. OFF by default.
  app.put("/api/users/:id/mobile-bill-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_view_mobile_bill;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "My SIM & Bill only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_mobile_bill = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_view_mobile_bill: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Profile -> My Service Book: the
  // employee's own read-only Employee 360 (HrOps360Routes.ts). OFF by default.
  app.put("/api/users/:id/service-book-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_view_service_book;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "My Service Book only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_service_book = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_view_service_book: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Self Service -> My Loan / Advance (LoanRequestRoutes.ts). OFF by default.
  app.put("/api/users/:id/loan-request-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_view_loan_request;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Loan / Advance requests only apply to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_loan_request = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_view_loan_request: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Self Service -> My Targets (TargetRoutes.ts). OFF by default.
  app.put("/api/users/:id/targets-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_view_targets;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "My Targets only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_targets = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_view_targets: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat (ChatRoutes.ts) — ON by default for everyone; this turns it off (or
  // back on) for one account.
  app.put("/api/users/:id/chat-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_use_chat;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Chat access only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_chat = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_use_chat: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // AI Assistant (AiAssistantRoutes.ts) — ON by default for everyone; this
  // turns it off (or back on) for one account.
  app.put("/api/users/:id/ai-assistant-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_use_ai_assistant;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "AI Assistant access only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_ai_assistant = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_use_ai_assistant: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Assistant report download (PDF / Excel under a list answer) — OFF by
  // default; the chat route sends the full table only to accounts with it.
  app.put("/api/users/:id/assistant-report-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_export_assistant_reports;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Assistant report download only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_export_assistant_reports = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_export_assistant_reports: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Assistant live support (AssistantSupportRoutes.ts) — OFF by default.
  app.put("/api/users/:id/assistant-support-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_handle_assistant_support;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Assistant live support only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_handle_assistant_support = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_handle_assistant_support: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/users/:id/group-dashboard-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_view_group_dashboard;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Group view only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_group_dashboard = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_view_group_dashboard: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Credence Mail (MailRoutes.ts) — OFF by default, per account.
  app.put("/api/users/:id/mail-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_use_mail;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Mail access only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_mail = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_use_mail: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Credence Mail -> Mailboxes -> Email Directory — OFF by default, per account.
  app.put("/api/users/:id/mail-directory-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_view_mail_directory;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Email Directory access only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_mail_directory = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_view_mail_directory: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Employee Directory -> Extension numbers (GET /api/extensions/list) — OFF by default, per account.
  app.put("/api/users/:id/extension-list-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_view_extension_list;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Extension numbers access only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_extension_list = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_view_extension_list: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // PEPM Operation -> Material Receive (MprDispatchRoutes.ts) — OFF by default.
  app.put("/api/users/:id/material-receive-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_receive_material;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Material Receive only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_receive_material = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_receive_material: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Sign in with fingerprint (FingerprintRoutes.ts) — OFF by default. Turning
  // it off also removes the account's saved fingerprints.
  app.put("/api/users/:id/fingerprint-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_use_fingerprint;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Fingerprint login only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_fingerprint = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      if (!enabled) await queryDB("DELETE FROM fingerprint_logins WHERE user_id = ?", [id]).catch(() => {});
      res.json({ success: true, can_use_fingerprint: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Self Service -> Give feedback (FeedbackRoutes.ts) — OFF by default.
  app.put("/api/users/:id/feedback-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_give_feedback;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Feedback only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_give_feedback = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_give_feedback: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Material Receive -> take an MPR row back out of Dispatch Material
  // (MprDispatchRoutes.ts) — OFF by default.
  app.put("/api/users/:id/return-dispatch-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_return_dispatch;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Take back from Dispatch only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_return_dispatch = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_return_dispatch: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Credence Mail -> Tools -> My groups — OFF by default, per account.
  app.put("/api/users/:id/mail-groups-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_use_mail_groups;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "My groups access only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_mail_groups = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_use_mail_groups: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Documents to Sign (ESignRoutes.ts) — OFF by default, per account.
  app.put("/api/users/:id/sign-documents-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_sign_documents;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Documents to Sign access only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_sign_documents = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_sign_documents: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Email reports (ReportEmailRoutes.ts) — OFF by default, per account.
  app.put("/api/users/:id/report-email-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_email_reports;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Email reports access only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_email_reports = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_email_reports: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // SIM & ID Card requests (RequisitionRoutes.ts) — OFF by default, per account.
  app.put("/api/users/:id/request-items-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_request_items;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "SIM & ID Card requests only apply to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_request_items = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_request_items: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // My Payslip (PayslipRoutes.ts) — OFF by default, per account.
  app.put("/api/users/:id/payslip-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_view_payslip;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "My Payslip access only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_payslip = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_view_payslip: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // My Duty Roster (RosterRoutes.ts) — OFF by default, per account.
  app.put("/api/users/:id/roster-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_view_roster;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "My Duty Roster access only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_roster = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_view_roster: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // My OT (OvertimeRoutes.ts) — OFF by default, per account.
  app.put("/api/users/:id/my-ot-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_view_my_ot;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "My OT access only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_my_ot = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_view_my_ot: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Team OT (OvertimeRoutes.ts) — OFF by default, per account.
  app.put("/api/users/:id/team-ot-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_approve_team_ot;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Team OT access only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_approve_team_ot = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_approve_team_ot: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // My Team -> Check In/Out (MyTeamRoutes.ts) — OFF by default, per account.
  app.put("/api/users/:id/team-checkinout-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_view_team_checkinout;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Team Check In/Out access only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_team_checkinout = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_view_team_checkinout: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Break Time (BreakRoutes.ts) — OFF by default, per account.
  app.put("/api/users/:id/break-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_take_break;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Break Time access only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_take_break = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_take_break: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Remote Attendance -> "Update Out Time" the same day (AttendanceRoutes.ts) — OFF by default, per account.
  app.put("/api/users/:id/check-out-update-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_update_check_out;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Update Out Time only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_update_check_out = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_update_check_out: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Book a Ride -> saved places (VehicleManagementRoutes.ts) — OFF by default, per account.
  app.put("/api/users/:id/ride-places-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_save_ride_places;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Saved places only apply to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_save_ride_places = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_save_ride_places: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Approvals -> add an ad-hoc approver to a request waiting on them
  // (ApprovalRoutes.ts) — OFF by default, per account.
  app.put("/api/users/:id/adhoc-approver-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_add_adhoc_approver;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_add_adhoc_approver = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_add_adhoc_approver: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Self Service -> approval history of their own Bill Claim / Leave
  // (ApprovalHistoryRoutes.ts) — OFF by default, per account.
  app.put("/api/users/:id/approval-history-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_view_approval_history;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_approval_history = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_view_approval_history: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // AI Assistant -> voice (speak / listen, AiAssistantRoutes.ts) — OFF by
  // default, per account; the speech is sent to Google to be written down.
  app.put("/api/users/:id/assistant-voice-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const enabled = !!req.body?.can_use_assistant_voice;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_assistant_voice = ? WHERE id = ?", [enabled ? 1 : 0, id]);
      res.json({ success: true, can_use_assistant_voice: enabled });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> poll (ChatRoutes.ts POST /api/chat/rooms/:id/messages (messageType poll)).
  app.put("/api/users/:id/chat-poll-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_send_chat_poll;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_send_chat_poll = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_send_chat_poll: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> location (ChatRoutes.ts POST /api/chat/rooms/:id/messages (messageType location)).
  app.put("/api/users/:id/chat-location-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_send_chat_location;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_send_chat_location = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_send_chat_location: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> contact (ChatRoutes.ts POST /api/chat/rooms/:id/messages (messageType contact)).
  app.put("/api/users/:id/chat-contact-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_send_chat_contact;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_send_chat_contact = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_send_chat_contact: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> audio files played in the chat (ChatRoutes.ts POST /api/chat/rooms/:id/messages).
  app.put("/api/users/:id/chat-audio-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_send_chat_audio;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_send_chat_audio = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_send_chat_audio: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> quick replies (ChatQuickReplies.ts).
  app.put("/api/users/:id/chat-quick-replies-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_use_chat_quick_replies;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_chat_quick_replies = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_use_chat_quick_replies: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> select several chats, mark all as read (ChatSelectChats.ts).
  app.put("/api/users/:id/chat-select-chats-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_select_chats;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_select_chats = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_select_chats: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> export chat (ChatExport.ts).
  app.put("/api/users/:id/chat-export-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_export_chat;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_export_chat = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_export_chat: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> message info: who has seen an own message, and when (ChatRoutes.ts /messages/:id/info).
  app.put("/api/users/:id/chat-message-info-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_view_message_info;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_message_info = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_view_message_info: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> Calendar: see the meeting schedule (MeetingCalendar.ts).
  app.put("/api/users/:id/chat-calendar-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_view_chat_calendar;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_chat_calendar = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_view_chat_calendar: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> Calendar: set, change and cancel meetings (MeetingCalendar.ts).
  app.put("/api/users/:id/chat-calendar-manage-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_manage_chat_calendar;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_manage_chat_calendar = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_manage_chat_calendar: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> Project Photos (SitePhotoRoutes.ts): send, the photo team, manage.
  app.put("/api/users/:id/site-photos-send-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_send_site_photos;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_send_site_photos = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_send_site_photos: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.put("/api/users/:id/site-photos-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_view_site_photos;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_site_photos = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_view_site_photos: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.put("/api/users/:id/site-photos-manage-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_manage_site_photos;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_manage_site_photos = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_manage_site_photos: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // My Asset -> Empties due: see and receive (AssetEmpties.ts).
  app.put("/api/users/:id/asset-empties-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_view_asset_empties;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_asset_empties = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_view_asset_empties: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // My Asset -> Empties due: which items ask for the empty one (AssetEmpties.ts).
  app.put("/api/users/:id/asset-empties-manage-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_manage_asset_empties;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_manage_asset_empties = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_manage_asset_empties: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> approvals sheet (src/components/chat/ChatApprovals.tsx (uses the existing approval endpoints)).
  app.put("/api/users/:id/chat-approvals-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_use_chat_approvals;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_chat_approvals = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_use_chat_approvals: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> scheduled messages (ChatRoutes.ts /api/chat/rooms/:id/scheduled).
  app.put("/api/users/:id/chat-schedule-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_schedule_chat_message;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_schedule_chat_message = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_schedule_chat_message: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> last seen and privacy (ChatRoutes.ts /api/chat/me/privacy).
  app.put("/api/users/:id/chat-privacy-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_use_chat_privacy;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_chat_privacy = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_use_chat_privacy: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> edit photos before sending (draw, text, box, blur, crop in the
  // attach preview, all on the device; the edited photo is what is sent).
  app.put("/api/users/:id/chat-photo-edit-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_edit_chat_photos;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_edit_chat_photos = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_edit_chat_photos: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> camera: choose the photo ratio (4:3, 16:9, 1:1). Only what the camera screen on their own phone offers.
  app.put("/api/users/:id/chat-camera-ratio-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_set_chat_camera_ratio;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_set_chat_camera_ratio = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_set_chat_camera_ratio: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> "Message <name>" on someone's message in a group: opens the
  // one-to-one chat with them (the same POST /api/chat/rooms direct as New chat).
  app.put("/api/users/:id/chat-member-message-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_message_group_members;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_message_group_members = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_message_group_members: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> message yourself (ChatRoutes.ts /api/chat/self, "My notes").
  app.put("/api/users/:id/chat-notes-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_use_chat_notes;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_chat_notes = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_use_chat_notes: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> auto reply (ChatAutoReply.ts).
  app.put("/api/users/:id/chat-auto-reply-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_use_chat_auto_reply;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_chat_auto_reply = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_use_chat_auto_reply: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> screen sharing (CallLayer.tsx / GroupCallLayer.tsx; the server drops the share signal of an account without it).
  app.put("/api/users/:id/chat-screen-share-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_share_screen;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_share_screen = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_share_screen: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Calls -> reactions and a message from inside a one-to-one call (CallLayer.tsx; the server drops the reaction of an account without it).
  app.put("/api/users/:id/call-extras-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_use_call_extras;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_call_extras = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_use_call_extras: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Calls -> ring more people into a one-to-one call (CallRoutes.ts call:add refuses an account without it).
  app.put("/api/users/:id/call-people-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_add_call_people;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_add_call_people = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_add_call_people: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> share from the phone's Share list (ChatRoutes.ts POST messages?via=share refuses an account without it).
  app.put("/api/users/:id/chat-share-in-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_share_to_chat;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_share_to_chat = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_share_to_chat: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> transcribe voice messages (ChatRoutes.ts POST /api/chat/messages/:id/transcribe).
  app.put("/api/users/:id/chat-transcribe-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_transcribe_chat;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_transcribe_chat = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_transcribe_chat: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/users/:id/chat-threads-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_use_chat_threads;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_chat_threads = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_use_chat_threads: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/users/:id/chat-notices-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_view_chat_notices;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_chat_notices = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_view_chat_notices: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/users/:id/chat-groups-filter-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_use_chat_groups_filter;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_chat_groups_filter = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_use_chat_groups_filter: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/users/:id/chat-communities-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_view_chat_communities;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_chat_communities = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_view_chat_communities: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> AI summary of unread messages (ChatRoutes.ts POST /api/chat/rooms/:id/summary).
  app.put("/api/users/:id/chat-summary-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_summarize_chat;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_summarize_chat = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_summarize_chat: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> department / project groups (a group whose people follow a department or a project).
  app.put("/api/users/:id/chat-linked-groups-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_use_chat_linked_groups;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_chat_linked_groups = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_use_chat_linked_groups: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> group join controls (invite-link expiry, approval of new members).
  app.put("/api/users/:id/chat-join-controls-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_use_chat_join_controls;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_chat_join_controls = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_use_chat_join_controls: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> report a message to HR (ChatReportRoutes.ts).
  app.put("/api/users/:id/chat-report-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_report_chat_messages;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_report_chat_messages = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_report_chat_messages: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> notification options.
  app.put("/api/users/:id/chat-notify-options-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_use_chat_notify_options;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_chat_notify_options = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_use_chat_notify_options: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> photo albums (display only).
  app.put("/api/users/:id/chat-albums-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_view_chat_albums;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_view_chat_albums = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_view_chat_albums: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> select several messages (forward them together).
  app.put("/api/users/:id/chat-select-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_select_chat_messages;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_select_chat_messages = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_select_chat_messages: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> bubbles (Android app: a chat floats over other apps).
  app.put("/api/users/:id/chat-bubbles-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_use_chat_bubbles;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_chat_bubbles = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_use_chat_bubbles: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> @all / @everyone in a group.
  app.put("/api/users/:id/chat-mention-all-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_mention_all_chat;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_mention_all_chat = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_mention_all_chat: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> translate (ChatRoutes.ts POST /api/chat/messages/:id/translate).
  app.put("/api/users/:id/chat-translate-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_translate_chat;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_translate_chat = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_translate_chat: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> link previews (ChatRoutes.ts GET /api/chat/link-preview).
  app.put("/api/users/:id/chat-link-preview-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_use_link_preview;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_link_preview = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_use_link_preview: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> sending videos (ChatRoutes.ts POST /api/chat/rooms/:id/messages).
  app.put("/api/users/:id/chat-video-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_send_chat_video;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_send_chat_video = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_send_chat_video: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Chat -> Disappearing messages (ChatRoutes.ts PATCH /api/chat/rooms/:id).
  app.put("/api/users/:id/disappearing-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_use_disappearing;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "This only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_disappearing = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_use_disappearing: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/users/:id/calls-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canUse = !!req.body?.can_use_calls;
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Calls access only applies to Admin and User accounts." });
      }
      await queryDB("UPDATE users SET can_use_calls = ? WHERE id = ?", [canUse ? 1 : 0, id]);
      res.json({ success: true, can_use_calls: canUse });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // so this one switch sets both columns.
  app.put("/api/users/:id/leave-application-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canView = !!req.body?.can_view_leave_application;

      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "Leave Application access only applies to Admin and User accounts." });
      }

      await queryDB("UPDATE users SET can_view_leave_application = ?, can_view_my_leave = ? WHERE id = ?", [canView ? 1 : 0, canView ? 1 : 0, id]);
      res.json({ success: true, can_view_leave_application: canView });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Kept for older app builds that still send the separate "My Leave"
  // switch — it now sets the same Leave Application access as the route above.
  app.put("/api/users/:id/my-leave-access", authenticateToken, requireModuleGrantAccess, requireUserTargetUnlessSuperadmin, async (req, res) => {
    try {
      const { id } = req.params;
      const canView = !!req.body?.can_view_my_leave;

      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role !== "admin" && target[0].role !== "user") {
        return res.status(400).json({ error: "My Leave access only applies to Admin and User accounts." });
      }

      await queryDB("UPDATE users SET can_view_leave_application = ?, can_view_my_leave = ? WHERE id = ?", [canView ? 1 : 0, canView ? 1 : 0, id]);
      res.json({ success: true, can_view_my_leave: canView });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Toggle the per-user feature permissions (Admin-only):
  //  - can_edit_delivery_date: lets the user edit an entry's Delivery Date after it's
  //    been submitted, AND (unlike can_job_edit) even after the whole Budget is Final
  //    Submitted. Every other field stays locked either way. ON by default for everyone.
  //  - can_job_edit: unlocks the "Job Edit" section on the User Page — without it a
  //    user can't add, edit or delete any MPR inside a Job whose Budget has already
  //    been Final Submitted. OFF by default; the Admin must switch it on per user.
  //  - can_use_attendance: shows the Remote Attendance Check In/Out card on the
  //    User's own Dashboard at all. OFF by default; the Admin must switch it on
  //    per user. Separate from the "attendance" Admin Panel module (reviewing
  //    everyone else's records).
  //  - can_view_leave_summary: shows the Leave Summary card on the User's own
  //    Dashboard at all. OFF by default; the Admin must switch it on per user.
  //    Same toggle pattern as can_use_attendance above.
  //  - attendance_project_id: pins this 'user' OR 'admin' account to exactly one
  //    Project for Remote Attendance — send a Project id to set it, or null to
  //    clear it back to unrestricted. Ignored for a 'superadmin' target (never
  //    pinned). Completely separate from user_project_permissions (the "Projects"
  //    column/Manage Projects modal), which only ever governs the Budget/Jobs/MPR
  //    workflow, not Attendance.
  // Any field can be sent alone; the others keep their current value.
  app.put("/api/users/:id/feature-permissions", authenticateToken, requireAdmin, requireModule("users"), requireModuleLayer("users", "edit_add"), async (req: any, res) => {
    try {
      const { id } = req.params;
      const existingRows = await queryDB(
        "SELECT role, can_edit_delivery_date, can_job_edit, can_use_attendance, can_use_tracking, can_view_leave_summary, attendance_project_id FROM users WHERE id = ?",
        [id]
      );
      if (existingRows.length === 0) return res.status(404).json({ error: "User not found" });
      // A plain Admin must never be able to reach the Superadmin's account, even by
      // guessing its id directly — the Users list already hides it from them.
      if (existingRows[0].role === "superadmin" && req.user.role !== "superadmin") {
        return res.status(404).json({ error: "User not found" });
      }
      // Nor another Admin's account — every OTHER Admin-targeting action in this
      // file (Change Login ID, Reset Password, Delete) already stops here too;
      // these feature toggles had been missing the same check, letting any Admin
      // with the "users" module flip another Admin's own feature flags.
      if (existingRows[0].role === "admin" && req.user.role !== "superadmin") {
        return res.status(403).json({ error: "Only the Superadmin can change another Admin's permissions." });
      }
      const current = existingRows[0];
      const can_edit_delivery_date =
        req.body.can_edit_delivery_date !== undefined
          ? (req.body.can_edit_delivery_date ? 1 : 0)
          : (current.can_edit_delivery_date ? 1 : 0);
      const can_job_edit =
        req.body.can_job_edit !== undefined
          ? (req.body.can_job_edit ? 1 : 0)
          : (current.can_job_edit ? 1 : 0);
      const can_use_attendance =
        req.body.can_use_attendance !== undefined
          ? (req.body.can_use_attendance ? 1 : 0)
          : (current.can_use_attendance ? 1 : 0);
      const can_use_tracking =
        req.body.can_use_tracking !== undefined
          ? (req.body.can_use_tracking ? 1 : 0)
          : (current.can_use_tracking ? 1 : 0);
      const can_view_leave_summary =
        req.body.can_view_leave_summary !== undefined
          ? (req.body.can_view_leave_summary ? 1 : 0)
          : (current.can_view_leave_summary ? 1 : 0);
      // Never lets a 'superadmin' target end up pinned, no matter what's sent.
      let attendance_project_id: number | null =
        current.attendance_project_id != null ? Number(current.attendance_project_id) : null;
      if (existingRows[0].role !== "superadmin" && req.body.attendance_project_id !== undefined) {
        attendance_project_id =
          req.body.attendance_project_id === null || req.body.attendance_project_id === ""
            ? null
            : Number(req.body.attendance_project_id);
        if (attendance_project_id !== null && !Number.isFinite(attendance_project_id)) {
          return res.status(400).json({ error: "Invalid attendance_project_id" });
        }
      }
      // can_grant_module_access is Superadmin-settable only, even though this
      // whole endpoint is reachable by any Admin with the "users" module (see
      // the role check above for why that's safe for the OTHER fields here) —
      // a delegated Admin granting itself or another Admin this same delegated
      // power would defeat the point of it. Silently ignored (not an error) from
      // anyone else, same as every other field here that's simply absent from
      // req.body keeping its current value.
      let can_grant_module_access: number | null = null;
      if (req.user.role === "superadmin" && existingRows[0].role === "admin" && req.body.can_grant_module_access !== undefined) {
        can_grant_module_access = req.body.can_grant_module_access ? 1 : 0;
      }
      if (can_grant_module_access !== null) {
        await queryDB("UPDATE users SET can_grant_module_access = ? WHERE id = ?", [can_grant_module_access, id]);
      }
      await queryDB(
        "UPDATE users SET can_edit_delivery_date = ?, can_job_edit = ?, can_use_attendance = ?, can_use_tracking = ?, can_view_leave_summary = ?, attendance_project_id = ? WHERE id = ?",
        [can_edit_delivery_date, can_job_edit, can_use_attendance, can_use_tracking, can_view_leave_summary, attendance_project_id, id]
      );
      // The single "Allowed project for check-in" is now a list
      // (user_attendance_projects): sending it replaces the list with that one
      // Project, or clears it (any project) with null.
      if (existingRows[0].role !== "superadmin" && req.body.attendance_project_id !== undefined && replaceAttendanceProjects) {
        await replaceAttendanceProjects(queryDB, Number(id), attendance_project_id ? [{ project_id: attendance_project_id, valid_from: null, valid_to: null }] : [], Number(req.user.id));
      }
      res.json({
        success: true,
        can_edit_delivery_date: !!can_edit_delivery_date,
        can_job_edit: !!can_job_edit,
        can_use_attendance: !!can_use_attendance,
        can_use_tracking: !!can_use_tracking,
        can_view_leave_summary: !!can_view_leave_summary,
        attendance_project_id,
        ...(can_grant_module_access !== null ? { can_grant_module_access: !!can_grant_module_access } : {})
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete("/api/users/:id", authenticateToken, requireAdmin, requireModule("users"), requireModuleLayer("users", "delete_trash"), async (req: any, res) => {
    try {
      const { id } = req.params;
      if (Number(id) === req.user.id) {
        return res.status(400).json({ error: "Cannot delete your own admin account" });
      }
      const target: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (target.length === 0) return res.status(404).json({ error: "User not found" });
      if (target[0].role === "superadmin") {
        return res.status(400).json({ error: "The Superadmin account can't be deleted." });
      }
      // Only the Superadmin may remove another Admin account — a plain Admin (even
      // with the Users module) can only manage/delete regular Users.
      if (target[0].role === "admin" && req.user.role !== "superadmin") {
        return res.status(403).json({ error: "Only the Superadmin can remove an Admin account." });
      }
      // A login with work behind it (attendance, claims, leave, tasks,
      // documents…) is never deleted — those records would go with it
      // (UserRecordsGuard.ts). Block login keeps everything.
      const kept = await keptUserRecordsOf(queryDB, Number(id));
      if (kept.length) {
        const list = kept.map((k) => `${k.count} ${k.label}${k.count === 1 ? "" : "s"}`).join(", ");
        return res.status(409).json({
          error: `This login has records that must be kept (${list}). Use Block login instead — it stops the sign-in and keeps everything.`,
          kept
        });
      }
      await queryDB("DELETE FROM user_project_permissions WHERE user_id = ?", [id]);
      await queryDB("DELETE FROM admin_module_permissions WHERE user_id = ?", [id]);
      await queryDB("DELETE FROM attendance_report_department_access WHERE user_id = ?", [id]);
      await queryDB("DELETE FROM leave_application_department_access WHERE user_id = ?", [id]);
      await queryDB("DELETE FROM bill_claim_department_access WHERE user_id = ?", [id]);
      await queryDB("DELETE FROM duty_roster_department_access WHERE user_id = ?", [id]).catch(() => {});
      await queryDB("DELETE FROM claim_department_access WHERE user_id = ?", [id]).catch(() => {});
      // A deleted user might still be linked from an Employees directory row
      // (all_employees.user_id — no FK/cascade on that column) — clear it so
      // the Employee doesn't keep showing a stale "Has Login" badge for an
      // account that no longer exists.
      await queryDB("UPDATE all_employees SET user_id = NULL WHERE user_id = ?", [id]);
      await queryDB("DELETE FROM users WHERE id = ?", [id]);
      res.json({ success: true });
    } catch (err: any) {
      // The database's own guard (ON DELETE RESTRICT) caught a record the list above missed.
      if (err?.code === "ER_ROW_IS_REFERENCED_2" || err?.errno === 1451) {
        return res.status(409).json({ error: "This login has records that must be kept. Use Block login instead — it stops the sign-in and keeps everything." });
      }
      res.status(500).json({ error: err.message });
    }
  });

  // 6. User <-> Project Permissions (Admin-only)
  // Which User can see/use which Project — set from the Admin Panel.
  app.get("/api/permissions", authenticateToken, requireAdmin, requireModule("users"), async (req, res) => {
    try {
      const perms = await queryDB("SELECT * FROM user_project_permissions");
      res.json(perms);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Replaces the full set of Project permissions for one User in one call
  // (Admin Panel sends the complete list of checked Project IDs each save).
  app.put("/api/users/:id/projects", authenticateToken, requireAdmin, requireModule("users"), requireModuleLayer("users", "edit_add"), async (req: any, res) => {
    try {
      const { id } = req.params;
      const { project_ids } = req.body;
      if (!Array.isArray(project_ids)) {
        return res.status(400).json({ error: "project_ids must be an array" });
      }

      const userRows: any = await queryDB("SELECT id, role FROM users WHERE id = ?", [id]);
      if (userRows.length === 0) {
        return res.status(404).json({ error: "User not found" });
      }
      // Same rule as the Users list — a plain Admin can't reach the Superadmin's
      // account by id even though it's never shown to them.
      if (userRows[0].role === "superadmin" && req.user.role !== "superadmin") {
        return res.status(404).json({ error: "User not found" });
      }

      await queryDB("DELETE FROM user_project_permissions WHERE user_id = ?", [id]);
      const uniqueProjectIds = Array.from(new Set(project_ids.map((pid: any) => Number(pid))));
      for (const pid of uniqueProjectIds) {
        await queryDB("INSERT INTO user_project_permissions (user_id, project_id) VALUES (?, ?)", [Number(id), pid]);
      }

      res.json({ success: true, project_ids: uniqueProjectIds });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}