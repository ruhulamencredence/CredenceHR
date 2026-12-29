/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// An Approval Template for a whole team (Admin Panel -> Approvals ->
// Templates -> "Assign to Teams"): department_team_templates, at most one per
// team and Request Type. Which Template a request takes, first match wins
// (server.ts resolveApprovalTemplate):
//   1. the person's own pick          employee_template_assignments
//   2. their team's Template          department_team_templates
//   3. the Request Type's default     approval_templates.is_default
// "Their team" is the one DepartmentTeams.ts uses for the Supervisor step: the
// team they are a member of, else their Department's "everyone else" team — so
// someone who joins or changes team takes the new team's chain by themselves.
// The Supervisor and Head steps in front of the Template are unchanged. Only
// new requests take a changed Template; one already waiting finishes on its own.
//
// Access: Approvals + the explicit-only layer "team_templates", to see and to
// set. Taking away people's own picks also needs edit_add, as on "Assign to
// Employees".

import type { Express } from "express";
import { applyAutoTeams } from "./DepartmentTeams";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;

export const TEMPLATE_REQUEST_TYPES = ["bill_claim", "leave", "timesheet", "asset", "vehicle", "mobile", "loan"];

export async function ensureTeamTemplatesSchema(dbPool: any): Promise<void> {
  try {
    await dbPool.query(`CREATE TABLE IF NOT EXISTS department_team_templates (
      id INT AUTO_INCREMENT PRIMARY KEY,
      team_id INT NOT NULL,
      request_type VARCHAR(30) NOT NULL,
      template_id INT NOT NULL,
      assigned_by INT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_team_request_type (team_id, request_type),
      FOREIGN KEY (team_id) REFERENCES department_teams(id) ON DELETE CASCADE,
      FOREIGN KEY (template_id) REFERENCES approval_templates(id) ON DELETE CASCADE,
      FOREIGN KEY (assigned_by) REFERENCES users(id) ON DELETE SET NULL
    )`);
  } catch (err: any) {
    console.warn("⚠️ Team approval templates (department_team_templates): " + err.message);
  }
}

// The active Template of this person's team for this Request Type, or null.
export async function resolveTeamTemplate(queryDB: QueryDB, employeeUserId: number, requestType: string): Promise<any | null> {
  await applyAutoTeams(queryDB); // a new joiner may only now get their team
  const e = ((await queryDB("SELECT id, department_id FROM all_employees WHERE user_id = ? ORDER BY is_active DESC LIMIT 1", [employeeUserId])) || [])[0];
  if (!e) return null;
  const team =
    ((await queryDB(
      `SELECT t.id FROM department_team_members m JOIN department_teams t ON t.id = m.team_id JOIN departments d ON d.id = t.department_id
        WHERE m.employee_id = ? AND t.is_active = 1 AND d.is_active = 1 LIMIT 1`,
      [e.id]
    )) || [])[0] ||
    (e.department_id == null
      ? null
      : ((await queryDB(
          `SELECT t.id FROM department_teams t JOIN departments d ON d.id = t.department_id
            WHERE t.department_id = ? AND t.everyone_else = 1 AND t.is_active = 1 AND d.is_active = 1 LIMIT 1`,
          [e.department_id]
        )) || [])[0]);
  if (!team) return null;
  return (
    ((await queryDB(
      `SELECT t.* FROM department_team_templates dt JOIN approval_templates t ON t.id = dt.template_id
        WHERE dt.team_id = ? AND dt.request_type = ? AND t.is_active = 1 LIMIT 1`,
      [team.id, requestType]
    )) || [])[0] || null
  );
}

export interface TeamRow {
  id: number;
  name: string;
  department_id: number;
  department: string;
  supervisor_user_id: number | null;
  everyone_else: boolean;
  skip_head: boolean;
  head_user_id: number | null;
}
interface TeamMap {
  teams: Map<number, TeamRow>;
  // login (users.id) -> team; and active employees per team
  byUser: Map<number, TeamRow>;
  people: Map<number, number>;
}

// Everyone's team at once — the same rule as resolveTeamTemplate.
export async function loadTeamMap(queryDB: QueryDB): Promise<TeamMap> {
  const out: TeamMap = { teams: new Map(), byUser: new Map(), people: new Map() };
  try {
    await applyAutoTeams(queryDB);
    const [emps, teams, members]: any[] = await Promise.all([
      queryDB("SELECT id, department_id, user_id, is_active FROM all_employees"),
      queryDB(
        `SELECT t.id, t.name, t.department_id, t.supervisor_user_id, t.everyone_else, t.skip_head, d.name AS department, d.head_user_id
           FROM department_teams t JOIN departments d ON d.id = t.department_id
          WHERE t.is_active = 1 AND d.is_active = 1 ORDER BY d.name, t.everyone_else, t.name`
      ),
      queryDB("SELECT team_id, employee_id FROM department_team_members")
    ]);
    const catchAll = new Map<number, TeamRow>();
    for (const t of teams || []) {
      const row: TeamRow = {
        id: Number(t.id),
        name: String(t.name || ""),
        department_id: Number(t.department_id),
        department: String(t.department || ""),
        supervisor_user_id: t.supervisor_user_id == null ? null : Number(t.supervisor_user_id),
        everyone_else: Number(t.everyone_else) === 1,
        skip_head: Number(t.skip_head) === 1,
        head_user_id: t.head_user_id == null ? null : Number(t.head_user_id)
      };
      out.teams.set(row.id, row);
      if (row.everyone_else) catchAll.set(row.department_id, row);
    }
    const memberOf = new Map<number, TeamRow>();
    for (const m of members || []) {
      const t = out.teams.get(Number(m.team_id));
      if (t) memberOf.set(Number(m.employee_id), t);
    }
    // Active records last, so a login's active record decides its team.
    for (const e of [...(emps || [])].sort((a: any, b: any) => Number(a.is_active ?? 1) - Number(b.is_active ?? 1))) {
      const t = memberOf.get(Number(e.id)) || (e.department_id == null ? undefined : catchAll.get(Number(e.department_id)));
      if (e.user_id != null) {
        if (t) out.byUser.set(Number(e.user_id), t);
        else out.byUser.delete(Number(e.user_id));
      }
      if (t && Number(e.is_active ?? 1) === 1) out.people.set(t.id, (out.people.get(t.id) || 0) + 1);
    }
  } catch (err: any) {
    console.warn("⚠️ Could not read the teams for approval templates: " + err.message);
  }
  return out;
}

// Every team's Template, for one Request Type or all of them.
export async function teamTemplateRows(queryDB: QueryDB, requestType?: string): Promise<{ team_id: number; request_type: string; template_id: number; template_name: string; is_active: number }[]> {
  try {
    return (
      (await queryDB(
        `SELECT dt.team_id, dt.request_type, dt.template_id, t.name AS template_name, t.is_active
           FROM department_team_templates dt JOIN approval_templates t ON t.id = dt.template_id${requestType ? " WHERE dt.request_type = ?" : ""}`,
        requestType ? [requestType] : []
      )) || []
    ).map((r: any) => ({ team_id: Number(r.team_id), request_type: String(r.request_type), template_id: Number(r.template_id), template_name: String(r.template_name), is_active: Number(r.is_active) }));
  } catch {
    return []; // no table yet
  }
}

export async function teamsUsingTemplate(queryDB: QueryDB, templateId: number): Promise<number> {
  return (await teamTemplateRows(queryDB)).filter((r) => r.template_id === templateId).length;
}

export function registerTeamTemplateRoutes(
  app: Express,
  deps: { authenticateToken: any; requireAdmin: any; requireModule: any; requireModuleLayer: any; queryDB: QueryDB; onChange?: () => void }
) {
  const { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB, onChange } = deps;
  const guard = [authenticateToken, requireAdmin, requireModule("approvals"), requireModuleLayer("approvals", "team_templates")];

  // Every team with its Template for ?request_type=, its Supervisor and Head
  // (null when the team skips it), how many people, and who has an own pick.
  app.get("/api/team-template-assignments", ...guard, async (req: any, res) => {
    try {
      const type = String(req.query?.request_type || "");
      if (!TEMPLATE_REQUEST_TYPES.includes(type)) return res.status(400).json({ error: "Pick a Request Type." });
      const [map, rows, picks, users, emps, def] = await Promise.all([
        loadTeamMap(queryDB),
        teamTemplateRows(queryDB, type),
        queryDB("SELECT eta.employee_user_id, t.name AS template_name FROM employee_template_assignments eta JOIN approval_templates t ON t.id = eta.template_id WHERE eta.request_type = ? AND t.is_active = 1", [type]),
        queryDB("SELECT id, name FROM users"),
        queryDB("SELECT user_id, employee_id, designation, department FROM all_employees WHERE user_id IS NOT NULL"),
        queryDB("SELECT id, name FROM approval_templates WHERE request_type = ? AND is_default = 1 AND is_active = 1 LIMIT 1", [type])
      ]);
      const nameOf = new Map<number, string>((users || []).map((u: any) => [Number(u.id), String(u.name)]));
      const empOf = new Map<number, any>((emps || []).map((e: any) => [Number(e.user_id), e]));
      const tplOf = new Map(rows.map((r) => [r.team_id, r]));
      const own = new Map<number, any[]>();
      for (const p of picks || []) {
        const uid = Number(p.employee_user_id);
        const t = map.byUser.get(uid);
        if (!t || !nameOf.has(uid)) continue;
        const e = empOf.get(uid);
        own.set(t.id, [...(own.get(t.id) || []), { user_id: uid, name: nameOf.get(uid), employee_code: e?.employee_id || null, designation: e?.designation || null, template_name: p.template_name }]);
      }
      res.json({
        default_template: (def || [])[0] || null,
        teams: [...map.teams.values()].map((t) => {
          const tpl = tplOf.get(t.id);
          const head = t.head_user_id && !t.skip_head && t.head_user_id !== t.supervisor_user_id ? nameOf.get(t.head_user_id) || null : null;
          return {
            id: t.id,
            name: t.name,
            department_id: t.department_id,
            department: t.department,
            department_head: t.head_user_id ? nameOf.get(t.head_user_id) || null : null,
            supervisor_name: t.supervisor_user_id ? nameOf.get(t.supervisor_user_id) || null : null,
            head_step_name: head,
            everyone_else: t.everyone_else,
            people: map.people.get(t.id) || 0,
            template_id: tpl?.template_id || null,
            template_name: tpl?.template_name || null,
            template_active: tpl ? tpl.is_active === 1 : null,
            own_picks: (own.get(t.id) || []).sort((a, b) => String(a.name).localeCompare(String(b.name)))
          };
        })
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // One Template for one or more teams; template_id: null = back to the default.
  app.put("/api/team-template-assignments", ...guard, async (req: any, res) => {
    try {
      const type = String(req.body?.request_type || "");
      const raw = req.body?.template_id;
      const templateId = raw === null || raw === undefined || raw === "" ? null : Number(raw);
      const ids: number[] = [...new Set<number>((Array.isArray(req.body?.team_ids) ? req.body.team_ids : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0))];
      if (!TEMPLATE_REQUEST_TYPES.includes(type)) return res.status(400).json({ error: "Pick a Request Type." });
      if (!ids.length) return res.status(400).json({ error: "Pick at least one team." });
      if (ids.length > 1000) return res.status(400).json({ error: "Too many teams at once (max 1000)." });
      // Only teams of the company being worked in (the read is scoped).
      const { teams } = await loadTeamMap(queryDB);
      if (ids.some((id) => !teams.has(id))) return res.status(404).json({ error: "Team not found — reload the page." });
      if (templateId !== null) {
        const t = ((await queryDB("SELECT id, request_type, is_active FROM approval_templates WHERE id = ?", [templateId])) || [])[0];
        if (!t) return res.status(404).json({ error: "Template not found." });
        if (t.request_type !== type) return res.status(400).json({ error: "That template is for a different Request Type." });
        if (!Number(t.is_active)) return res.status(400).json({ error: "That template is inactive — activate it first, or pick a different one." });
      }
      for (const id of ids) {
        if (templateId === null) await queryDB("DELETE FROM department_team_templates WHERE team_id = ? AND request_type = ?", [id, type]);
        else
          await queryDB(
            `INSERT INTO department_team_templates (team_id, request_type, template_id, assigned_by) VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE template_id = VALUES(template_id), assigned_by = VALUES(assigned_by)`,
            [id, type, templateId, req.user.id]
          );
      }
      onChange?.();
      res.json({ success: true, updated: ids.length });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}
