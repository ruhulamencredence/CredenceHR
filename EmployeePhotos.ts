/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Employees -> "Photos": which active employees have no profile photo, in
// their own words of why — nobody added one, one waits for the Superadmin
// (profileRoutes.ts), or there is no login to add it with — and a reminder to
// those who can add it. Who appears follows the account's usual Department /
// company scope (the strict query scope set by requireModule).
//
// Layers (both explicit-only): "emp_photos" = the list and its Excel,
// "emp_photo_remind" = send the reminder (needs "emp_photos" as well).

import type { Express } from "express";
import { createAlert } from "./Alerts";

type Query = (sql: string, params?: any[]) => Promise<any>;

interface Deps {
  authenticateToken: any;
  requireAdmin: any;
  requireModule: (key: any) => any;
  requireModuleLayer: (key: any, layer: string) => any;
  queryDB: Query;
}

export async function ensureEmployeePhotoSchema(dbPool: any) {
  if (!dbPool) return;
  try {
    // The day (Dhaka) this account was last asked to add a photo.
    await dbPool.query("ALTER TABLE users ADD COLUMN photo_reminded_on DATE NULL");
  } catch (err: any) {
    if (err.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Could not add users.photo_reminded_on column: " + err.message);
  }
}

const todayDhaka = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date());

export function registerEmployeePhotoRoutes(app: Express, deps: Deps) {
  const { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB } = deps;
  const guard = [authenticateToken, requireAdmin, requireModule("employees"), requireModuleLayer("employees", "emp_photos")];

  async function load() {
    const [emps, photos, waiting, users]: any[] = await Promise.all([
      queryDB("SELECT id, user_id, employee_id, name, designation, department, email, is_active FROM all_employees ORDER BY name"),
      queryDB("SELECT user_id FROM user_profile_details WHERE photo_data IS NOT NULL"),
      queryDB("SELECT user_id FROM profile_photo_requests WHERE status = 'pending'"),
      queryDB("SELECT id, is_blocked, photo_reminded_on FROM users")
    ]);
    const has = new Set((photos || []).map((r: any) => Number(r.user_id)));
    const asked = new Set((waiting || []).map((r: any) => Number(r.user_id)));
    const userOf = new Map<number, any>((users || []).map((u: any) => [Number(u.id), u]));
    return (emps || [])
      .filter((e: any) => Number(e.is_active ?? 1) !== 0)
      .map((e: any) => {
        const uid = Number(e.user_id) || null;
        const u = uid ? userOf.get(uid) : null;
        const blocked = !!u && !!Number(u.is_blocked);
        // "login": they can't add one themself — no login, or a blocked one.
        const state = uid && has.has(uid) ? "ok" : uid && asked.has(uid) ? "waiting" : !u || blocked ? "login" : "none";
        return {
          id: Number(e.id),
          user_id: uid,
          employee_id: e.employee_id || "",
          name: e.name,
          designation: e.designation || "",
          department: String(e.department || "").trim(),
          email: e.email || null,
          state,
          blocked,
          reminded_on: u?.photo_reminded_on ? String(u.photo_reminded_on).slice(0, 10) : null
        };
      });
  }

  // Those with a photo are only counted (per department); the rest are named.
  app.get("/api/employees/photos", ...guard, async (_req: any, res) => {
    try {
      const all = await load();
      const departments: Record<string, { total: number; none: number }> = {};
      for (const p of all) {
        const d = (departments[p.department] ||= { total: 0, none: 0 });
        d.total++;
        if (p.state === "none") d.none++;
      }
      res.json({ total: all.length, with_photo: all.filter((p: any) => p.state === "ok").length, today: todayDhaka(), departments, people: all.filter((p: any) => p.state !== "ok") });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Body: { ids: [employee id] }. Only people this account can see, who can
  // still add a photo, and once a day each.
  app.post("/api/employees/photos/remind", ...guard, requireModuleLayer("employees", "emp_photo_remind"), async (req: any, res) => {
    try {
      const ids = new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0));
      if (!ids.size) return res.status(400).json({ error: "Pick who to remind." });
      const today = todayDhaka();
      const picked = (await load()).filter((p: any) => ids.has(p.id) && p.state === "none");
      let sent = 0;
      for (const p of picked) {
        // Claimed first, so two people pressing Send together remind once.
        const r: any = await queryDB("UPDATE users SET photo_reminded_on = ? WHERE id = ? AND (photo_reminded_on IS NULL OR photo_reminded_on < ?)", [today, p.user_id, today]);
        if (!Number(r?.affectedRows)) continue;
        await createAlert(queryDB, {
          userId: p.user_id,
          type: "profile_photo",
          title: "Add your profile photo",
          message: "Your profile has no photo yet. Tap here to add one.",
          relatedType: "profile_photo_reminder",
          relatedId: p.user_id
        });
        sent++;
      }
      res.json({ success: true, sent, already: picked.length - sent, today });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}
