/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
// Admin Panel -> Settings & Administration -> Manage Extension (module
// "manage_extension", 13 Dec 2026).
//
// The office desk phone extension(s) of each employee
// (all_employees.extension_no — the same field as Employees -> Edit ->
// Employee Info -> Extension No.), shown in the Employee Directory.
//
// Four separate ticks in Users -> Module Access:
//   read        View   — the list, the counts, Export
//   ext_add     Add    — give an extension to someone who has none
//   ext_edit    Edit / Update — change an extension someone already has
//   ext_delete  Delete — remove someone's extension
// The last three are explicit-only (EXPLICIT_ONLY_LAYERS); the server checks
// each one on its route, the page only hides the buttons.
//
// Every add / change / delete is written to extension_change_log (who, when,
// from, to) — the page's "Last changed" column. The log only ever adds rows.
//
// The same number on two people is allowed (a shared front-desk line) — the
// page only flags it.
//
// Office numbers (14 Dec 2026): extensions that belong to no person —
// Reception, Conference Room, Kitchen, Security Guard Post… — kept per
// office (branch) in office_extensions, each as Section ("Kitchen") + Name /
// place ("Ground Floor") + number; printed at the foot of that office's
// column in the PDF as "Administrative Support". Two more ticks:
//   office_view    View — the list on the page and in the PDF / Excel
//                  (on by default for accounts with no saved ticks)
//   office_manage  Add / Edit / Delete — explicit-only
// Changes go to office_extension_log (same shape as extension_change_log).
import type { Express } from "express";
import { loadSettings } from "./HROperationsRoutes";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;

export const EXTENSION_MAX_LEN = 60;

export async function ensureExtensionSchema(dbPool: { query: (sql: string) => Promise<any> }) {
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS extension_change_log (
        id INT AUTO_INCREMENT PRIMARY KEY,
        employee_id INT NOT NULL,
        action VARCHAR(10) NOT NULL,
        old_value VARCHAR(255) NULL,
        new_value VARCHAR(255) NULL,
        actor_id INT NULL,
        actor_name VARCHAR(255) NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_ext_log_emp (employee_id, id)
      )
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS office_extensions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        company_id INT NOT NULL DEFAULT 1,
        branch_id INT NULL,
        section VARCHAR(120) NOT NULL,
        label VARCHAR(160) NOT NULL,
        extension_no VARCHAR(60) NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_office_ext_branch (branch_id),
        KEY idx_office_extensions_company (company_id)
      )
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS office_extension_log (
        id INT AUTO_INCREMENT PRIMARY KEY,
        office_ext_id INT NOT NULL,
        action VARCHAR(10) NOT NULL,
        old_value VARCHAR(400) NULL,
        new_value VARCHAR(400) NULL,
        actor_id INT NULL,
        actor_name VARCHAR(255) NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_office_ext_log (office_ext_id, id)
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ extension schema: " + err.message);
  }
}

// "105,210 / 301" -> "105, 210, 301": digits, *, #, + and - only; the parts
// kept in the order written, repeats dropped.
export function normalizeExtension(raw: any): { value: string | null; error?: string } {
  const s = String(raw ?? "").trim();
  if (!s) return { value: null };
  const parts = s.split(/[,;/\s]+/).map((p) => p.trim()).filter(Boolean);
  for (const p of parts) {
    if (!/^[0-9*#+-]{1,12}$/.test(p)) return { value: null, error: `"${p}" isn't an extension — use digits (several: 105, 210).` };
  }
  const value = Array.from(new Set(parts)).join(", ");
  if (value.length > EXTENSION_MAX_LEN) return { value: null, error: "Too many extensions for one person." };
  return { value };
}

const partsOf = (v: string | null | undefined) =>
  String(v || "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);

interface Deps {
  authenticateToken: any;
  requireAdmin: any;
  requireModuleLayer: (moduleKey: any, layer: any) => any;
  hasModuleLayer: (user: any, moduleKey: any, layer: string) => Promise<boolean>;
  queryDB: QueryDB;
  // The Employee Directory keeps a 1-minute cache; cleared so a change shows at once.
  onChanged?: () => void;
}

/**
 * Log an extension change made somewhere else (Employees -> Edit / New
 * Employee, Data Import) into the same history Manage Extension shows.
 * Nothing is written when the value did not change. Never throws.
 */
export async function logExtensionChange(
  queryDB: (sql: string, params?: any[]) => Promise<any>,
  employeeId: number,
  beforeRaw: any,
  afterRaw: any,
  actorId: number | null,
  source?: string
): Promise<boolean> {
  try {
    const before = String(beforeRaw ?? "").trim() || null;
    const after = String(afterRaw ?? "").trim() || null;
    if (before === after) return false;
    const action = !before ? "add" : !after ? "delete" : "edit";
    const me: any[] = actorId ? (await queryDB("SELECT name FROM users WHERE id = ?", [actorId]).catch(() => [])) || [] : [];
    const who = me[0]?.name || null;
    await queryDB(
      "INSERT INTO extension_change_log (employee_id, action, old_value, new_value, actor_id, actor_name) VALUES (?, ?, ?, ?, ?, ?)",
      [employeeId, action, before, after, actorId, who && source ? `${who} (${source})` : who || source || null]
    );
    return true;
  } catch (e: any) {
    console.warn("⚠️ extension log: " + (e?.message || e));
    return false;
  }
}

export function registerExtensionRoutes(app: Express, deps: Deps) {
  const { authenticateToken, requireAdmin, requireModuleLayer, hasModuleLayer, queryDB, onChanged } = deps;
  const MOD = "manage_extension";

  // Everyone in the active company (active and inactive), with their
  // extension, who last changed it and the actions this account may do.
  app.get("/api/extensions", authenticateToken, requireAdmin, requireModuleLayer(MOD, "read"), async (req: any, res) => {
    try {
      const rows: any[] =
        (await queryDB(
          `SELECT e.id, e.employee_id, e.name, e.designation, e.department, e.is_active, e.extension_no,
                  COALESCE(NULLIF(TRIM(e.branch), ''), br.branch_name) AS branch,
                  l.created_at AS changed_at, l.actor_name AS changed_by, l.action AS last_action
           FROM all_employees e
           LEFT JOIN branches br ON br.id = e.branch_id
           LEFT JOIN (
             SELECT x.employee_id, x.created_at, x.actor_name, x.action
             FROM extension_change_log x
             INNER JOIN (SELECT employee_id, MAX(id) AS max_id FROM extension_change_log GROUP BY employee_id) m ON m.max_id = x.id
           ) l ON l.employee_id = e.id
           ORDER BY e.name ASC`
        )) || [];
      const [canAdd, canEdit, canDelete, canOffice] = await Promise.all([
        hasModuleLayer(req.user, MOD, "ext_add"),
        hasModuleLayer(req.user, MOD, "ext_edit"),
        hasModuleLayer(req.user, MOD, "ext_delete"),
        hasModuleLayer(req.user, MOD, "office_view")
      ]);
      // The PDF list's heading: the company's letterhead name and address
      // (HR Operations -> Settings), the same as on HR letters.
      const st = await loadSettings(queryDB).catch(() => ({} as Record<string, string>));
      res.json({
        can: { add: canAdd, edit: canEdit, delete: canDelete, office: canOffice },
        letterhead: { name: st.company_name || "", address: st.company_address || "" },
        employees: rows.map((r) => ({
          id: Number(r.id),
          employee_id: r.employee_id || null,
          name: r.name,
          designation: r.designation || null,
          department: r.department || null,
          branch: r.branch || null,
          is_active: !!Number(r.is_active),
          extension_no: r.extension_no || null,
          changed_at: r.changed_at || null,
          changed_by: r.changed_by || null,
          last_action: r.last_action || null
        }))
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Could not load extensions." });
    }
  });

  // Employee Directory -> "Extension numbers": the same list, read-only, for
  // accounts given users.can_view_extension_list (Module Access; off by
  // default). Only what the printed list has — active people with an
  // extension, and the office numbers; no history, no ids, no phone numbers.
  app.get("/api/extensions/list", authenticateToken, async (req: any, res) => {
    try {
      if (req.user?.role !== "superadmin") {
        const me: any[] = (await queryDB("SELECT can_view_extension_list FROM users WHERE id = ?", [req.user.id])) || [];
        if (!Number(me[0]?.can_view_extension_list)) return res.status(403).json({ error: "You don't have access to the extension list." });
      }
      const [people, office, st] = await Promise.all([
        queryDB(
          `SELECT e.employee_id, e.name, e.designation, e.department, e.extension_no,
                  COALESCE(NULLIF(TRIM(e.branch), ''), br.branch_name) AS branch
           FROM all_employees e
           LEFT JOIN branches br ON br.id = e.branch_id
           WHERE e.is_active = 1 AND TRIM(COALESCE(e.extension_no, '')) <> ''
           ORDER BY e.name ASC`
        ),
        queryDB(
          `SELECT br.branch_name AS branch, o.section, o.label, o.extension_no
           FROM office_extensions o LEFT JOIN branches br ON br.id = o.branch_id
           ORDER BY br.branch_name ASC, o.id ASC`
        ),
        loadSettings(queryDB).catch(() => ({} as Record<string, string>))
      ]);
      res.json({
        letterhead: { name: st.company_name || "", address: st.company_address || "" },
        people: (people || []).map((r: any) => ({
          employee_id: r.employee_id || null,
          name: r.name,
          designation: r.designation || null,
          department: r.department || null,
          branch: r.branch || null,
          extension_no: r.extension_no
        })),
        office: (office || []).map((o: any) => ({ branch: o.branch || null, section: o.section, label: o.label, extension_no: o.extension_no }))
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Could not load the extension list." });
    }
  });

  // ---- Office numbers (not a person). Registered before /:employeeId so
  // POST /api/extensions/office is not taken for an employee id.
  const OFFICE_TEXT_MAX = { section: 120, label: 160 };
  const describe = (r: any) => (r ? `${r.branch_name || "No office"} › ${r.section} › ${r.label}: ${r.extension_no}` : null);
  const loadOffice = async (id: number) =>
    ((await queryDB(
      `SELECT o.id, o.branch_id, br.branch_name, o.section, o.label, o.extension_no
       FROM office_extensions o LEFT JOIN branches br ON br.id = o.branch_id WHERE o.id = ?`,
      [id]
    )) || [])[0] || null;
  const logOffice = async (req: any, id: number, action: string, before: any, after: any) => {
    const me: any[] = (await queryDB("SELECT name FROM users WHERE id = ?", [req.user.id]).catch(() => [])) || [];
    await queryDB(
      "INSERT INTO office_extension_log (office_ext_id, action, old_value, new_value, actor_id, actor_name) VALUES (?, ?, ?, ?, ?, ?)",
      [id, action, describe(before), describe(after), req.user.id, me[0]?.name || null]
    ).catch((e: any) => console.warn("⚠️ office extension log: " + e.message));
  };
  // Checks and cleans what the form sent; { error } when something is wrong.
  const readOfficeBody = async (body: any) => {
    const section = String(body?.section ?? "").trim().replace(/\s+/g, " ");
    const label = String(body?.label ?? "").trim().replace(/\s+/g, " ");
    if (!section) return { error: "Write the section (e.g. Reception, Kitchen)." };
    if (!label) return { error: "Write the name or place (e.g. Ground Floor)." };
    if (section.length > OFFICE_TEXT_MAX.section || label.length > OFFICE_TEXT_MAX.label) return { error: "Too long — keep it short." };
    const n = normalizeExtension(body?.extension_no);
    if (n.error) return { error: n.error };
    if (!n.value) return { error: "Write the extension number." };
    let branchId: number | null = null;
    if (body?.branch_id !== undefined && body?.branch_id !== null && String(body.branch_id) !== "") {
      branchId = Number(body.branch_id);
      if (!Number.isInteger(branchId) || branchId <= 0) return { error: "Pick an office." };
      const br: any[] = (await queryDB("SELECT id FROM branches WHERE id = ?", [branchId])) || [];
      if (!br.length) return { error: "That office no longer exists." };
    } else return { error: "Pick an office." };
    return { section, label, extension_no: n.value, branch_id: branchId };
  };

  app.get("/api/extensions/office", authenticateToken, requireAdmin, requireModuleLayer(MOD, "office_view"), async (req: any, res) => {
    try {
      const rows: any[] =
        (await queryDB(
          `SELECT o.id, o.branch_id, br.branch_name, o.section, o.label, o.extension_no, o.updated_at,
                  l.actor_name AS changed_by, l.created_at AS changed_at
           FROM office_extensions o
           LEFT JOIN branches br ON br.id = o.branch_id
           LEFT JOIN (
             SELECT x.office_ext_id, x.created_at, x.actor_name
             FROM office_extension_log x
             INNER JOIN (SELECT office_ext_id, MAX(id) AS max_id FROM office_extension_log GROUP BY office_ext_id) m ON m.max_id = x.id
           ) l ON l.office_ext_id = o.id
           ORDER BY br.branch_name ASC, o.id ASC`
        )) || [];
      const branches: any[] = (await queryDB("SELECT id, branch_name FROM branches ORDER BY branch_name ASC")) || [];
      res.json({
        can: { manage: await hasModuleLayer(req.user, MOD, "office_manage") },
        branches: branches.map((b) => ({ id: Number(b.id), name: b.branch_name })),
        items: rows.map((r) => ({
          id: Number(r.id),
          branch_id: r.branch_id == null ? null : Number(r.branch_id),
          branch: r.branch_name || null,
          section: r.section,
          label: r.label,
          extension_no: r.extension_no,
          changed_at: r.changed_at || null,
          changed_by: r.changed_by || null
        }))
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Could not load office numbers." });
    }
  });

  app.post("/api/extensions/office", authenticateToken, requireAdmin, requireModuleLayer(MOD, "office_manage"), async (req: any, res) => {
    try {
      const b: any = await readOfficeBody(req.body);
      if (b.error) return res.status(400).json({ error: b.error });
      const r: any = await queryDB("INSERT INTO office_extensions (branch_id, section, label, extension_no) VALUES (?, ?, ?, ?)", [b.branch_id, b.section, b.label, b.extension_no]);
      const id = Number(r?.insertId);
      await logOffice(req, id, "add", null, await loadOffice(id));
      res.json({ success: true, id });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Could not save the office number." });
    }
  });

  app.put("/api/extensions/office/:id", authenticateToken, requireAdmin, requireModuleLayer(MOD, "office_manage"), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const before = Number.isInteger(id) && id > 0 ? await loadOffice(id) : null;
      if (!before) return res.status(404).json({ error: "Office number not found." });
      const b: any = await readOfficeBody(req.body);
      if (b.error) return res.status(400).json({ error: b.error });
      if (b.branch_id === (before.branch_id == null ? null : Number(before.branch_id)) && b.section === before.section && b.label === before.label && b.extension_no === before.extension_no) {
        return res.json({ success: true, unchanged: true });
      }
      await queryDB("UPDATE office_extensions SET branch_id = ?, section = ?, label = ?, extension_no = ? WHERE id = ?", [b.branch_id, b.section, b.label, b.extension_no, id]);
      await logOffice(req, id, "edit", before, await loadOffice(id));
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Could not save the office number." });
    }
  });

  app.delete("/api/extensions/office/:id", authenticateToken, requireAdmin, requireModuleLayer(MOD, "office_manage"), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const before = Number.isInteger(id) && id > 0 ? await loadOffice(id) : null;
      if (!before) return res.status(404).json({ error: "Office number not found." });
      await queryDB("DELETE FROM office_extensions WHERE id = ?", [id]);
      await logOffice(req, id, "delete", before, null);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Could not delete the office number." });
    }
  });

  app.get("/api/extensions/office/:id/history", authenticateToken, requireAdmin, requireModuleLayer(MOD, "office_view"), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      // Only a number of the active company (office_extensions is company-scoped).
      if (!Number.isInteger(id) || id <= 0 || !(await loadOffice(id))) return res.status(404).json({ error: "Office number not found." });
      const rows: any[] =
        (await queryDB("SELECT action, old_value, new_value, actor_name, created_at FROM office_extension_log WHERE office_ext_id = ? ORDER BY id DESC LIMIT 50", [id])) || [];
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Shared by Add / Edit / Delete: checks the person is in this company and
  // in the state the action expects, saves, logs.
  const change = (action: "add" | "edit" | "delete") => async (req: any, res: any) => {
    try {
      const id = Number(req.params.employeeId);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Pick an employee." });
      const found: any[] = (await queryDB("SELECT id, name, extension_no FROM all_employees WHERE id = ?", [id])) || [];
      if (!found.length) return res.status(404).json({ error: "Employee not found." });
      const before: string | null = found[0].extension_no ? String(found[0].extension_no) : null;
      let after: string | null = null;
      if (action === "delete") {
        if (!before) return res.status(400).json({ error: `${found[0].name} has no extension to delete.` });
      } else {
        const n = normalizeExtension(req.body?.extension_no);
        if (n.error) return res.status(400).json({ error: n.error });
        if (!n.value) return res.status(400).json({ error: "Write the extension number." });
        if (action === "add" && before) {
          return res.status(409).json({ error: `${found[0].name} already has extension ${before}. Changing it needs Edit / Update.` });
        }
        if (action === "edit" && !before) {
          return res.status(400).json({ error: `${found[0].name} has no extension yet — add one instead.` });
        }
        if (action === "edit" && n.value === before) return res.json({ success: true, extension_no: before, unchanged: true });
        after = n.value;
      }
      await queryDB("UPDATE all_employees SET extension_no = ? WHERE id = ?", [after, id]);
      const me: any[] = (await queryDB("SELECT name FROM users WHERE id = ?", [req.user.id]).catch(() => [])) || [];
      await queryDB(
        "INSERT INTO extension_change_log (employee_id, action, old_value, new_value, actor_id, actor_name) VALUES (?, ?, ?, ?, ?, ?)",
        [id, action, before, after, req.user.id, me[0]?.name || null]
      ).catch((e: any) => console.warn("⚠️ extension log: " + e.message));
      onChanged?.();
      // Who else already uses any of these numbers (allowed, just told).
      let shared: { name: string; extension_no: string }[] = [];
      if (after) {
        const mine = partsOf(after);
        const others: any[] = (await queryDB("SELECT name, extension_no FROM all_employees WHERE id <> ? AND extension_no IS NOT NULL AND extension_no <> ''", [id])) || [];
        shared = others.filter((o) => partsOf(o.extension_no).some((p) => mine.includes(p))).map((o) => ({ name: o.name, extension_no: o.extension_no }));
      }
      res.json({ success: true, extension_no: after, shared });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Could not save the extension." });
    }
  };

  app.post("/api/extensions/:employeeId", authenticateToken, requireAdmin, requireModuleLayer(MOD, "ext_add"), change("add"));
  app.put("/api/extensions/:employeeId", authenticateToken, requireAdmin, requireModuleLayer(MOD, "ext_edit"), change("edit"));
  app.delete("/api/extensions/:employeeId", authenticateToken, requireAdmin, requireModuleLayer(MOD, "ext_delete"), change("delete"));

  // One person's changes, newest first (the page's history popup).
  app.get("/api/extensions/:employeeId/history", authenticateToken, requireAdmin, requireModuleLayer(MOD, "read"), async (req: any, res) => {
    try {
      const id = Number(req.params.employeeId);
      const emp: any[] = (await queryDB("SELECT id FROM all_employees WHERE id = ?", [id])) || [];
      if (!emp.length) return res.status(404).json({ error: "Employee not found." });
      const rows: any[] =
        (await queryDB(
          "SELECT action, old_value, new_value, actor_name, created_at FROM extension_change_log WHERE employee_id = ? ORDER BY id DESC LIMIT 50",
          [id]
        )) || [];
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}
