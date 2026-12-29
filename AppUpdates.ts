/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> Users -> App updates (Users layer "app_updates",
// explicit-only): one row per working account — whether the Android app on
// their phone is the newest one on the server — and a reminder to those who
// haven't updated.
//
// The phone says its own version each time the app opens
// (POST /api/tracking/app-info, every signed-in account). Sign-ins
// (user_sessions, kept 30 days) tell the rest: who uses the app without
// having said a version yet, and who only uses the website or an iPhone.

import type { Express } from "express";
import { createAlert } from "./Alerts";
import { latestApkBuild, minApkBuild } from "./AndroidApkRoute";
import { describeAgent } from "./ActiveUsersRoutes";

type Query = (sql: string, params?: any[]) => Promise<any>;

interface Deps {
  authenticateToken: any;
  requireAdmin: any;
  requireModule: (key: any) => any;
  requireModuleLayer: (key: any, layer: any) => any;
  queryDB: Query;
}

const todayDhaka = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date());
// versionCode = minutes since 1 Jan 2026 UTC (android/app/build.gradle);
// 1 = built before that numbering, so its date is not known.
const BUILD_ZERO = Date.UTC(2026, 0, 1);
const builtAt = (build: number | null) => (build && build > 1 ? new Date(BUILD_ZERO + build * 60000).toISOString() : null);
const iso = (v: any) => {
  const t = v ? new Date(v).getTime() : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

export function registerAppUpdatesRoutes(app: Express, deps: Deps) {
  const { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB } = deps;
  const guard = [authenticateToken, requireAdmin, requireModule("users"), requireModuleLayer("users", "app_updates")];

  async function load(viewer: any) {
    const latest = latestApkBuild();
    const min = latest == null ? 0 : Math.min(minApkBuild(), latest);
    const [users, emps, depts, states, sessions, devices]: any[] = await Promise.all([
      queryDB("SELECT id, name, username, role, is_blocked, last_login_at, app_update_reminded_on FROM users"),
      queryDB("SELECT user_id, employee_id, name, designation, department, department_id, is_active FROM all_employees WHERE user_id IS NOT NULL"),
      queryDB("SELECT id, name FROM departments").catch(() => []),
      queryDB("SELECT user_id, app_build, app_version FROM tracking_device_state WHERE app_build IS NOT NULL"),
      queryDB("SELECT user_id, client, device_row_id, user_agent, last_seen_at FROM user_sessions ORDER BY last_seen_at DESC"),
      queryDB("SELECT id, device_name FROM user_devices").catch(() => [])
    ]);
    const empOf = new Map<number, any>();
    for (const e of emps || []) {
      const had = empOf.get(Number(e.user_id));
      if (!had || (!Number(had.is_active) && Number(e.is_active))) empOf.set(Number(e.user_id), e);
    }
    const deptName = new Map<number, string>((depts || []).map((d: any) => [Number(d.id), String(d.name)]));
    const stateOf = new Map<number, any>((states || []).map((x: any) => [Number(x.user_id), x]));
    const devName = new Map<number, string>((devices || []).map((d: any) => [Number(d.id), String(d.device_name || "")]));
    // Newest first, so the first one seen of each kind is the latest.
    const lastApp = new Map<number, any>();
    const lastOther = new Map<number, any>();
    for (const r of sessions || []) {
      const uid = Number(r.user_id);
      const m = r.client === "app" && /Android/i.test(String(r.user_agent || "")) ? lastApp : lastOther;
      if (!m.has(uid)) m.set(uid, r);
    }
    return (users || [])
      .filter((u: any) => {
        // People who left or can't sign in have nothing to update. A plain
        // Admin never sees a Superadmin's account (same as the Users list).
        if (Number(u.is_blocked)) return false;
        if (u.role === "superadmin" && viewer.role !== "superadmin") return false;
        const e = empOf.get(Number(u.id));
        return !e || Number(e.is_active) !== 0;
      })
      .map((u: any) => {
        const uid = Number(u.id);
        const e = empOf.get(uid);
        const st = stateOf.get(uid);
        const build = st ? Number(st.app_build) : null;
        const a = lastApp.get(uid);
        const o = lastOther.get(uid);
        const status = build != null && latest != null ? (build >= latest ? "updated" : "old") : build != null || a ? "unknown" : "none";
        const s = status === "none" ? o : a;
        const os = s ? describeAgent(s.user_agent).os : "";
        const device = !s
          ? null
          : status !== "none"
          ? devName.get(Number(s.device_row_id)) || os
          : s.client === "pwa"
          ? `Home Screen (${os})`
          : s.client === "app"
          ? `App (${os})`
          : "Website only";
        return {
          user_id: uid,
          name: e?.name || u.name,
          employee_id: e?.employee_id || u.username || null,
          designation: e?.designation || null,
          department: (e?.department_id && deptName.get(Number(e.department_id))) || e?.department || null,
          status,
          // The app itself won't open without the update (AppUpdatePrompt.tsx).
          required: status === "old" && (build as number) < min,
          version: st?.app_version || null,
          built_at: builtAt(build),
          device,
          seen_at: iso(s?.last_seen_at) || iso(u.last_login_at),
          reminded_on: u.app_update_reminded_on ? String(u.app_update_reminded_on).slice(0, 10) : null
        };
      });
  }

  app.get("/api/users/app-updates", ...guard, async (req: any, res) => {
    try {
      const latest = latestApkBuild();
      res.json({ has_apk: latest != null, latest_built_at: builtAt(latest), today: todayDhaka(), people: await load(req.user) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Body: { user_ids }. Only people in this viewer's list who haven't
  // updated (or whose version isn't known), once a day each.
  app.post("/api/users/app-updates/remind", ...guard, async (req: any, res) => {
    try {
      const ids = new Set((Array.isArray(req.body?.user_ids) ? req.body.user_ids : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0));
      if (!ids.size) return res.status(400).json({ error: "Pick who to remind." });
      if (latestApkBuild() == null) return res.status(400).json({ error: "There is no app on the server to update to. Put CredenceHR.apk in the server's downloads folder first." });
      const today = todayDhaka();
      const picked = (await load(req.user)).filter((p: any) => ids.has(p.user_id) && (p.status === "old" || p.status === "unknown"));
      let sent = 0;
      for (const p of picked) {
        // Claimed first, so two people pressing Remind together remind once.
        const r: any = await queryDB("UPDATE users SET app_update_reminded_on = ? WHERE id = ? AND (app_update_reminded_on IS NULL OR app_update_reminded_on < ?)", [today, p.user_id, today]);
        if (!Number(r?.affectedRows)) continue;
        await createAlert(queryDB, {
          userId: p.user_id,
          type: "app_update",
          title: "Update the CredenceHR app",
          message: "A newer app is ready. Tap here on your phone to update.",
          relatedType: "app_update",
          relatedId: p.user_id
        });
        sent++;
      }
      res.json({ success: true, sent, already: picked.length - sent });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}
