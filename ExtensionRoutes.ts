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
      const [canAdd, canEdit, canDelete] = await Promise.all([
        hasModuleLayer(req.user, MOD, "ext_add"),
        hasModuleLayer(req.user, MOD, "ext_edit"),
        hasModuleLayer(req.user, MOD, "ext_delete")
      ]);
      // The PDF list's heading: the company's letterhead name and address
      // (HR Operations -> Settings), the same as on HR letters.
      const st = await loadSettings(queryDB).catch(() => ({} as Record<string, string>));
      res.json({
        can: { add: canAdd, edit: canEdit, delete: canDelete },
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
