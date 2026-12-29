/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Employee Tracking routes (phone pings and heartbeat, live board, status, notices, history),
// moved out of server.ts unchanged. The shared helpers they use are passed in by startServer().

import { autoLinkByEmployeeId } from "./EmployeeLoginId";
import { wallMinutes } from "./TrackingStayReport";
import { createPlaceNames } from "./PlaceNames";
import { getTrackingScope, inTrackingScope, TRACKING_SCOPE_DENIED } from "./TrackingScope";
import { trackingWindowFor, trackingWindowsFor } from "./TrackingSchedule";
import { latestApkBuild } from "./AndroidApkRoute";
import type { Express } from "express";

export interface RegisterEmployeeTrackingRoutesDeps {
  announceNotice: any;
  authenticateToken: any;
  getAdminModules: any;
  liveTracking: any;
  queryDB: any;
  requireAdmin: any;
  requireModule: any;
  requireModuleLayer: any;
  requireTrackingAccess: any;
}

export function registerEmployeeTrackingRoutes(app: Express, deps: RegisterEmployeeTrackingRoutesDeps) {
  const { announceNotice, authenticateToken, getAdminModules, liveTracking, queryDB, requireAdmin, requireModule, requireModuleLayer, requireTrackingAccess } = deps;
  // Remembers what the phone said about itself; a ping (a real fix) proves
  // Location is on, so it also clears an earlier "off" report.
  const saveTrackingState = async (userId: number, st: any, fromPing = false) => {
    const flag = (v: any) => (v === null || v === undefined ? null : v ? 1 : 0);
    const battery = st?.battery_pct != null && Number.isFinite(Number(st.battery_pct)) ? Math.round(Number(st.battery_pct)) : null;
    const mode = typeof st?.mode === "string" ? String(st.mode).slice(0, 10) : null;
    try {
      await queryDB(
        `INSERT INTO tracking_device_state (user_id, location_on, foreground_granted, background_granted, precise_granted, mode, battery_pct, reported_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE location_on = VALUES(location_on),
           foreground_granted = COALESCE(VALUES(foreground_granted), foreground_granted),
           background_granted = COALESCE(VALUES(background_granted), background_granted),
           precise_granted = COALESCE(VALUES(precise_granted), precise_granted),
           mode = COALESCE(VALUES(mode), mode), battery_pct = COALESCE(VALUES(battery_pct), battery_pct), reported_at = NOW()`,
        [userId, fromPing ? 1 : flag(st?.location_on), flag(st?.foreground), flag(st?.background), flag(st?.precise), mode, battery]
      );
    } catch {
      // Table missing / in-memory mode — the plain ping history still works.
    }
  };

  // Android app versions (versionCode = minutes since 1 Jan 2026 UTC, set at
  // build time — android/app/build.gradle). Built before Tracking Schedule
  // (14 Nov 2026, 06:37 UTC) the app doesn't know it at all and keeps its
  // tracking notification after the scheduled time; built before the exact
  // end-of-schedule stop (15 Nov, 08:11 UTC) it stops at its next check.
  const APK_BUILD_SCHEDULE = 456877;
  const APK_BUILD_SCHEDULE_STOP = 458411;
  const appStatus = (build: any): "old" | "update" | "ok" | null => {
    if (build === null || build === undefined) return null;
    const b = Number(build);
    if (!Number.isFinite(b)) return null;
    if (b < APK_BUILD_SCHEDULE) return "old";
    const latest = latestApkBuild();
    return b < APK_BUILD_SCHEDULE_STOP || (latest != null && b < latest) ? "update" : "ok";
  };

  // The Android app says which version it is, each time it opens — every
  // signed-in account, tracked or not (Users -> App updates, AppUpdates.ts).
  app.post("/api/tracking/app-info", authenticateToken, async (req: any, res) => {
    try {
      const build = Number(req.body?.build);
      if (!Number.isInteger(build) || build < 0) return res.status(400).json({ error: "build is required." });
      const version = typeof req.body?.version === "string" ? req.body.version.slice(0, 40) : null;
      await queryDB(
        `INSERT INTO tracking_device_state (user_id, app_build, app_version, app_reported_at) VALUES (?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE app_build = VALUES(app_build), app_version = VALUES(app_version), app_reported_at = NOW()`,
        [req.user.id, build, version]
      );
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/tracking/ping", authenticateToken, requireTrackingAccess, async (req: any, res) => {
    try {
      const lat = Number(req.body.lat);
      const lng = Number(req.body.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        return res.status(400).json({ error: "lat/lng are required." });
      }
      // Outside this person's Tracking Schedule nothing is stored; the phone
      // is told to stop until the next start (TrackingSchedule.ts).
      const win = await trackingWindowFor(queryDB, Number(req.user.id)).catch(() => null);
      if (win && !win.on) {
        await saveTrackingState(Number(req.user.id), { mode: "off_sched" });
        return res.json({ success: true, off_schedule: true, next_start: win.next_start });
      }
      const accuracy_m = req.body.accuracy_m != null && Number.isFinite(Number(req.body.accuracy_m)) ? Math.round(Number(req.body.accuracy_m)) : null;
      const battery_pct = req.body.battery_pct != null && Number.isFinite(Number(req.body.battery_pct)) ? Math.round(Number(req.body.battery_pct)) : null;
      const recorded_at = req.body.recorded_at ? new Date(req.body.recorded_at) : new Date();
      // The phone's own word that a fix came from a mock-location app.
      const is_mock = req.body.mock === true ? 1 : 0;
      // A phone standing still re-sends its last fix as a heartbeat: nothing new
      // to store (that only added duplicate rows), but it still answers
      // "should I go live?".
      if (!req.body.repeat) {
        // Fixes collected since the last send, oldest first (the batch ends
        // with the lat/lng above, which is skipped here so it isn't stored twice).
        const extra: any[] = Array.isArray(req.body.points) ? req.body.points.slice(-300) : [];
        for (const pt of extra) {
          const plat = Number(pt?.lat);
          const plng = Number(pt?.lng);
          const pat = pt?.recorded_at ? new Date(pt.recorded_at) : null;
          if (!Number.isFinite(plat) || !Number.isFinite(plng) || !pat || Number.isNaN(pat.getTime())) continue;
          if (pat.getTime() >= recorded_at.getTime()) continue;
          await queryDB("INSERT INTO location_pings (user_id, lat, lng, accuracy_m, battery_pct, recorded_at, is_mock) VALUES (?, ?, ?, ?, ?, ?, ?)", [
            req.user.id,
            plat,
            plng,
            pt?.accuracy_m != null && Number.isFinite(Number(pt.accuracy_m)) ? Math.round(Number(pt.accuracy_m)) : null,
            battery_pct,
            pat,
            pt?.mock === true ? 1 : 0
          ]);
        }
        await queryDB(
          "INSERT INTO location_pings (user_id, lat, lng, accuracy_m, battery_pct, recorded_at, is_mock) VALUES (?, ?, ?, ?, ?, ?, ?)",
          [req.user.id, lat, lng, accuracy_m, battery_pct, recorded_at, is_mock]
        );
      }
      await saveTrackingState(Number(req.user.id), { battery_pct, mode: req.body.mode, foreground: true }, true);
      const live_until = await liveTracking.onPing(Number(req.user.id), { lat, lng, accuracy_m, battery_pct, recorded_at, still: !!req.body.repeat, mock: !!is_mock });
      res.json({ success: true, live_until, schedule_until: win?.until ?? null });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Heartbeat from the APK, sent every couple of minutes and whenever the app
  // comes back to the front — works even with no GPS fix (e.g. Location off).
  app.post("/api/tracking/state", authenticateToken, requireTrackingAccess, async (req: any, res) => {
    try {
      const win = await trackingWindowFor(queryDB, Number(req.user.id)).catch(() => null);
      await saveTrackingState(Number(req.user.id), win && !win.on ? { ...(req.body || {}), mode: "off_sched" } : req.body || {});
      res.json(win && !win.on ? { success: true, off_schedule: true, next_start: win.next_start } : { success: true, schedule_until: win?.until ?? null });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Live board (Admin Panel -> Employee Tracking): the SINGLE most recent ping
  // per user, plus how long ago it was — this is the "where is everyone right
  // now" map, not a history. Only users with at least one ping ever show up.
  // ---- Nearest project & own branch (Employee Tracking) ----
  // Straight-line distance in metres.
  const metresBetween = (lat1: number, lng1: number, lat2: number, lng2: number) => {
    const R = 6371000;
    const rad = (d: number) => (d * Math.PI) / 180;
    const dLat = rad(lat2 - lat1);
    const dLng = rad(lng2 - lng1);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
    return Math.round(2 * R * Math.asin(Math.sqrt(h)));
  };
  // Inside a site's own radius = at it; a site with no radius counts this.
  const DEFAULT_SITE_RADIUS_M = 200;
  const NEAR_M = 1000;
  // The company's projects and branches that have a location set.
  const loadSites = async () => {
    const located = (r: any) => r.location_lat != null && r.location_lng != null && Number.isFinite(Number(r.location_lat)) && Number.isFinite(Number(r.location_lng));
    const site = (r: any, name: string) => ({
      id: Number(r.id),
      name,
      lat: Number(r.location_lat),
      lng: Number(r.location_lng),
      radius_m: Number(r.location_radius) > 0 ? Number(r.location_radius) : DEFAULT_SITE_RADIUS_M,
      label: r.location_label || null
    });
    const projects: any[] = (await queryDB("SELECT id, project_name, location_lat, location_lng, location_label, location_radius FROM projects", []).catch(() => [])) || [];
    const branches: any[] = (await queryDB("SELECT id, branch_name, location_lat, location_lng, location_label, location_radius FROM branches", []).catch(() => [])) || [];
    return {
      projects: projects.filter(located).map((r) => site(r, r.project_name)),
      unlocatedProjects: projects.filter((r) => !located(r)).map((r) => String(r.project_name)),
      branches: new Map(branches.map((r) => [Number(r.id), located(r) ? site(r, r.branch_name) : { id: Number(r.id), name: r.branch_name, lat: null, lng: null, radius_m: null, label: null }]))
    };
  };
  // Who each login is on the Employee record: ID, designation, department, branch.
  const employeeByUser = async () => {
    const rows: any[] =
      (await queryDB("SELECT user_id, employee_id, designation, department, branch, branch_id FROM all_employees WHERE user_id IS NOT NULL", []).catch(() => [])) || [];
    return new Map<number, any>(rows.map((r) => [Number(r.user_id), r]));
  };
  const placeFacts = (lat: number, lng: number, emp: any, sites: Awaited<ReturnType<typeof loadSites>>) => {
    let nearest: any = null;
    for (const p of sites.projects) {
      const d = metresBetween(lat, lng, p.lat, p.lng);
      if (!nearest || d < nearest.distance_m) nearest = { id: p.id, name: p.name, distance_m: d, radius_m: p.radius_m };
    }
    if (nearest) nearest.status = nearest.distance_m <= nearest.radius_m ? "at_site" : nearest.distance_m <= NEAR_M ? "near" : "away";
    let branch: any = null;
    const b = emp?.branch_id != null ? sites.branches.get(Number(emp.branch_id)) : null;
    if (b) {
      branch = { id: b.id, name: b.name, distance_m: null, radius_m: b.radius_m, status: "no_location" };
      if (b.lat != null) {
        branch.distance_m = metresBetween(lat, lng, b.lat, b.lng);
        branch.status = branch.distance_m <= b.radius_m ? "at_branch" : "away";
      }
    } else if (emp?.branch) {
      branch = { id: null, name: emp.branch, distance_m: null, radius_m: null, status: "no_location" };
    }
    return { nearest_project: nearest, own_branch: branch };
  };

  // Names for the places in the History Report (EmployeeTrackingPanel). The
  // page sends one point per place (nearby points already grouped, ~50 m);
  // each comes back as the project / branch it is inside (from our own
  // database — no outside service), or else its street address, looked up on
  // the server and kept for everyone (PlaceNames.ts), plus the nearest
  // project / branch and how far. An address still being looked up comes
  // back pending; the page asks again for those.
  const placeNames = createPlaceNames(queryDB);
  const PLACES_MAX = 80;
  const PLACES_WAIT_MS = 12000;
  app.post("/api/tracking/places", authenticateToken, requireAdmin, requireModule("tracking"), requireModuleLayer("tracking", "read"), async (req: any, res) => {
    try {
      const lang = req.body?.lang === "bn" ? "bn" : "en";
      const raw: any[] = Array.isArray(req.body?.points) ? req.body.points.slice(0, PLACES_MAX) : [];
      const points = raw.map((p) => ({ lat: Number(p?.lat), lng: Number(p?.lng) })).map((p) => (Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180 ? p : null));
      const sites = await loadSites();
      const all = [...sites.projects.map((x) => ({ ...x, kind: "project" })), ...[...sites.branches.values()].filter((b: any) => b.lat != null).map((b: any) => ({ ...b, kind: "branch" }))];
      const facts = points.map((p) => {
        if (!p) return null;
        let inside: any = null;
        let nearest: any = null;
        for (const x of all) {
          const d = metresBetween(p.lat, p.lng, x.lat, x.lng);
          if (d <= x.radius_m && (!inside || d < inside.distance_m)) inside = { name: x.name, kind: x.kind, distance_m: d };
          if (!nearest || d < nearest.distance_m) nearest = { name: x.name, kind: x.kind, distance_m: d };
        }
        return { inside, nearest: nearest && nearest.distance_m <= 20000 ? nearest : null };
      });
      // Addresses only for points that are not at a project / branch.
      const keyOf = (p: { lat: number; lng: number }) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}|${lang}`;
      const need = points.map((p, i) => (p && !facts[i]?.inside ? p : null));
      const kept = await placeNames.stored([...new Set(need.filter(Boolean).map((p) => keyOf(p!)))]);
      const found = new Map<string, string | null>(kept);
      const missing = need.filter((p): p is { lat: number; lng: number } => !!p && !found.has(keyOf(p)));
      const seen = new Set<string>();
      const jobs = missing
        .filter((p) => (seen.has(keyOf(p)) ? false : (seen.add(keyOf(p)), true)))
        .map((p) => placeNames.lookUp(p.lat, p.lng, lang).then((a) => found.set(keyOf(p), a)));
      if (jobs.length) await Promise.race([Promise.all(jobs), new Promise((r) => setTimeout(r, PLACES_WAIT_MS))]);
      res.json({
        places: points.map((p, i) => {
          if (!p) return { site: null, nearest: null, address: null, pending: false };
          const f = facts[i]!;
          if (f.inside) return { site: f.inside, nearest: null, address: null, pending: false };
          const k = keyOf(p);
          return { site: null, nearest: f.nearest, address: found.get(k) ?? null, pending: !found.has(k) };
        })
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The company's project sites for the map's "Projects" layer, and which
  // projects have no location yet (left out of the nearest-project check).
  app.get("/api/tracking/sites", authenticateToken, requireAdmin, requireModule("tracking"), requireModuleLayer("tracking", "read"), async (_req: any, res) => {
    try {
      const sites = await loadSites();
      res.json({ projects: sites.projects, unlocated_projects: sites.unlocatedProjects, near_m: NEAR_M, default_radius_m: DEFAULT_SITE_RADIUS_M });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Each account's newest location, without reading the whole table: it keeps
  // every location ever sent (tens of thousands a day), and loading all of it
  // each minute for every open Tracking page held up the whole server. The
  // newest row's id comes straight from the (user_id, recorded_at) index; the
  // rows themselves are then read with the normal company scope.
  const latestPings = async (): Promise<any[]> => {
    const ids: any[] =
      (await queryDB(
        `/*unscoped*/ SELECT (SELECT lp.id FROM location_pings lp WHERE lp.user_id = u.id ORDER BY lp.recorded_at DESC, lp.id DESC LIMIT 1) AS ping_id FROM users u`,
        []
      )) || [];
    const list = ids.map((r) => Math.trunc(Number(r.ping_id))).filter((n) => n > 0);
    if (!list.length) return [];
    // Written as numbers, not "id IN (?…)": that form means "one record" to companyScope.ts and could widen the scope.
    return (await queryDB(`SELECT p.*, TIMESTAMPDIFF(MINUTE, p.recorded_at, NOW()) AS minutes_ago FROM location_pings p WHERE p.id IN (${list.join(",")})`, [])) || [];
  };

  app.get("/api/tracking/live", authenticateToken, requireAdmin, requireModule("tracking"), requireModuleLayer("tracking", "read"), async (req: any, res) => {
    try {
      const scope = await getTrackingScope(queryDB, req.user);
      const latest = (await latestPings()).filter((r: any) => inTrackingScope(scope, r.user_id));
      const users = await queryDB("SELECT id, name, email, role FROM users", []);
      const userMap = new Map<number, any>(users.map((u: any) => [u.id, u]));
      // With the nearest company project and the distance from the person's
      // own branch (Employee record), and who they are on that record.
      const [sites, emps] = await Promise.all([loadSites(), employeeByUser()]);
      const result = latest
        .map(({ minutes_ago: _ago, ...r }: any) => {
          const emp = emps.get(Number(r.user_id));
          return {
            ...r,
            user_name: userMap.get(r.user_id)?.name || null,
            user_email: userMap.get(r.user_id)?.email || null,
            employee_code: emp?.employee_id || null,
            designation: emp?.designation || null,
            department: emp?.department || null,
            // Why this viewer sees them; nothing when they see everyone.
            seen_via: scope?.viaByUser.get(Number(r.user_id)) || null,
            ...placeFacts(Number(r.lat), Number(r.lng), emp, sites)
          };
        })
        .sort((a: any, b: any) => (a.recorded_at < b.recorded_at ? 1 : -1));
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Employee Tracking -> "Currently Under Tracking" / "Currently Not Tracked"
  // (and the same pair on the Admin Dashboard's quick card): every active
  // employee of the company, split by whether their phone has sent a location
  // in the last TRACKING_LIVE_MIN minutes (same 20 min the Live map uses
  // before a dot turns grey). Anyone not tracked gets the reason.
  const TRACKING_LIVE_MIN = 20;
  const TRACKING_STATE_MIN = 8;
  // Only the people `user` may track (TrackingScope.ts).
  const trackingStatusRows = async (user: any) => {
    // A login whose Login ID is an unlinked employee's Employee ID is linked
    // first, so it shows under its Department, not "No employee record".
    await autoLinkByEmployeeId(queryDB);
    const scope = await getTrackingScope(queryDB, user);
    const allEmployees: any[] = (await queryDB(
      `SELECT e.id, e.employee_id, e.name, e.designation, e.department, e.user_id, u.can_use_tracking
         FROM all_employees e LEFT JOIN users u ON u.id = e.user_id
        WHERE e.is_active = 1`,
      []
    )) || [];
    const employees = scope ? allEmployees.filter((e) => scope.employeePks.has(Number(e.id))) : allEmployees;
    const pings: any[] = (await latestPings()).map((r) => ({ user_id: r.user_id, last_ping: r.recorded_at, minutes_ago: r.minutes_ago }));
    const byUser = new Map<number, any>(pings.map((p) => [Number(p.user_id), p]));
    const states: any[] =
      (await queryDB(
        `SELECT user_id, location_on, foreground_granted, background_granted, mode, app_build, app_version, TIMESTAMPDIFF(MINUTE, reported_at, NOW()) AS state_minutes_ago FROM tracking_device_state`,
        []
      ).catch(() =>
        queryDB(
          `SELECT user_id, location_on, foreground_granted, background_granted, mode, TIMESTAMPDIFF(MINUTE, reported_at, NOW()) AS state_minutes_ago FROM tracking_device_state`,
          []
        ).catch(() => [])
      )) || [];
    const stateByUser = new Map<number, any>(states.map((x) => [Number(x.user_id), x]));
    // Tracking Schedule: who is outside their tracking time right now.
    const windows = await trackingWindowsFor(
      queryDB,
      employees.filter((e) => e.user_id).map((e) => ({ user_id: Number(e.user_id), employee_pk: Number(e.id) }))
    ).catch(() => new Map());
    const rows = employees.map((e) => {
      const p = e.user_id ? byUser.get(Number(e.user_id)) : null;
      const minutesAgo = p && p.minutes_ago != null ? Number(p.minutes_ago) : null;
      const enabled = !!e.user_id && !!Number(e.can_use_tracking);
      // The phone's own heartbeat (every ~2 min while the app runs); older than
      // TRACKING_STATE_MIN means the app isn't running or the phone is offline.
      const st = e.user_id ? stateByUser.get(Number(e.user_id)) : null;
      const stateFresh = !!st && st.state_minutes_ago != null && Number(st.state_minutes_ago) <= TRACKING_STATE_MIN;
      const locOff = stateFresh && st.location_on !== null && !Number(st.location_on);
      const noPerm = stateFresh && st.foreground_granted !== null && !Number(st.foreground_granted);
      const noAllTime = stateFresh && st.background_granted !== null && !Number(st.background_granted);
      const pingFresh = minutesAgo != null && minutesAgo <= TRACKING_LIVE_MIN;
      // Fresh heartbeat with Location on = the phone is reporting, even if it
      // hasn't moved (no new fix is sent while standing still).
      // …but a phone that has given no GPS fix for 2 hours is not really being
      // tracked (battery saver / weak signal), whatever its heartbeat says.
      const gpsOn = stateFresh && !locOff && !noPerm && st.location_on !== null && !!Number(st.location_on);
      const alive = gpsOn && minutesAgo != null && minutesAgo <= 120;
      // A location received in the last TRACKING_LIVE_MIN minutes always
      // counts — the same rule as the green dot on the map and in "Reporting
      // now" (before, a fresh location could still be left out here when
      // the phone's last heartbeat said otherwise or the switch was off, so
      // the two disagreed).
      const win: any = e.user_id ? windows.get(Number(e.user_id)) : null;
      const offSchedule = enabled && !!win && !win.on;
      const tracked = !offSchedule && (pingFresh || (enabled && !locOff && !noPerm && alive));
      const reason = tracked
        ? null
        : offSchedule
        ? "Off schedule (not tracked at this time)"
        : !e.user_id
        ? "No login account"
        : !enabled
        ? "Tracking not turned on"
        : locOff
        ? "Phone Location (GPS) is OFF"
        : noPerm
        ? "Location permission removed in the phone"
        : noAllTime
        ? "Location is not set to 'Allow all the time'"
        : gpsOn
        ? "Phone is on but gives no GPS fix (battery saver or weak signal)"
        : minutesAgo == null && !st
        ? "Never sent a location"
        : "App closed or phone offline";
      const standing = tracked && !pingFresh;
      return {
        employee_pk: e.id,
        employee_id: e.employee_id || "",
        name: e.name,
        designation: e.designation || "",
        department: e.department || "Unassigned",
        user_id: e.user_id || null,
        seen_via: scope?.viaByEmployee.get(Number(e.id)) || null,
        tracking_enabled: enabled,
        tracked,
        last_ping: p?.last_ping || null,
        minutes_ago: minutesAgo,
        standing_still: standing,
        off_schedule: offSchedule,
        next_start: offSchedule ? win.next_start : null,
        reason,
        // The phone's Android app: "old" = keeps tracking after the schedule.
        app_version: st?.app_version || null,
        app_status: appStatus(st?.app_build)
      };
    });
    // Accounts sending locations with no active employee record linked to
    // them (all_employees.user_id) — they are on the map too, so count them
    // here, under "No employee record". Only for a viewer who sees everyone.
    if (!scope) {
      const linked = new Set<number>(allEmployees.filter((e) => e.user_id).map((e) => Number(e.user_id)));
      const loose = pings.filter((p) => !linked.has(Number(p.user_id)) && p.minutes_ago != null && Number(p.minutes_ago) <= TRACKING_LIVE_MIN);
      if (loose.length) {
        const ids = loose.map((p) => Number(p.user_id));
        const users: any[] = (await queryDB(`SELECT id, name FROM users WHERE id IN (${ids.map(() => "?").join(",")})`, ids)) || [];
        const nameOf = new Map<number, string>(users.map((u) => [Number(u.id), String(u.name || "")]));
        for (const p of loose) {
          rows.push({
            employee_pk: null,
            employee_id: "",
            name: nameOf.get(Number(p.user_id)) || "User",
            designation: "",
            department: "No employee record",
            user_id: Number(p.user_id),
            seen_via: null,
            tracking_enabled: true,
            tracked: true,
            last_ping: p.last_ping,
            minutes_ago: Number(p.minutes_ago),
            standing_still: false,
            off_schedule: false,
            next_start: null,
            reason: null,
            app_version: null,
            app_status: null
          });
        }
      }
    }
    return rows;
  };
  // Sending a notice from the Not Tracked list needs the Notices module too.
  const canSendTrackingNotice = async (user: any) =>
    user.role === "superadmin" || (await getAdminModules(user.id)).includes("notices");

  app.get("/api/tracking/status", authenticateToken, requireAdmin, requireModule("tracking"), requireModuleLayer("tracking", "read"), async (req: any, res) => {
    try {
      const rows = await trackingStatusRows(req.user);
      // Location updates per minute over the last 30 minutes (oldest first),
      // counting only the people in this viewer's tracking scope — the bar
      // chart on the Employee Tracking page.
      const inScope = new Set<number>(rows.filter((r) => r.user_id).map((r) => Number(r.user_id)));
      const recent: any[] =
        (await queryDB(
          `SELECT user_id, TIMESTAMPDIFF(MINUTE, recorded_at, NOW()) AS m
             FROM location_pings WHERE recorded_at >= NOW() - INTERVAL 30 MINUTE`,
          []
        ).catch(() => [])) || [];
      const perMinute = new Array(30).fill(0);
      for (const p of recent) {
        const m = Number(p.m);
        if (!inScope.has(Number(p.user_id)) || !Number.isFinite(m) || m < 0 || m > 29) continue;
        perMinute[29 - m] += 1;
      }
      res.json({
        live_minutes: TRACKING_LIVE_MIN,
        tracked: rows.filter((r) => r.tracked).length,
        not_tracked: rows.filter((r: any) => !r.tracked && !r.off_schedule).length,
        off_schedule: rows.filter((r: any) => r.off_schedule).length,
        old_app: rows.filter((r: any) => r.app_status === "old").length,
        can_send_notice: await canSendTrackingNotice(req.user),
        updates_per_minute: perMinute,
        employees: rows
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Employee Tracking -> Currently Not Tracked -> Send Notice. Saved as an
  // ordinary Notice for the picked accounts (Admin Panel -> Notices lists it,
  // marked "Employee Tracking", with who has seen it), plus one
  // tracking_notice_recipients row per person recording why they weren't
  // tracked right then. Only people currently not tracked who have a login.

  app.post("/api/tracking/notices", authenticateToken, requireAdmin, requireModule("tracking"), requireModule("notices"), async (req: any, res) => {
    try {
      const title = String(req.body?.title || "").trim();
      const message = String(req.body?.message || "").trim();
      if (!title) return res.status(400).json({ error: "Title is required." });
      if (!message) return res.status(400).json({ error: "Message is required." });
      const wanted = new Set<number>((Array.isArray(req.body?.user_ids) ? req.body.user_ids : []).map(Number).filter((n: number) => Number.isFinite(n) && n > 0));
      if (wanted.size === 0) return res.status(400).json({ error: "Pick at least one employee." });
      const rows = (await trackingStatusRows(req.user)).filter((r) => !r.tracked && r.user_id && wanted.has(Number(r.user_id)));
      if (rows.length === 0) return res.status(400).json({ error: "None of the picked employees is currently not tracked." });
      const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const html = message.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, "<br/>")}</p>`).join("");
      const result = await queryDB(
        "INSERT INTO notices (title, content_html, target_type, is_active, created_by, source) VALUES (?, ?, 'specific', 1, ?, 'tracking')",
        [title.slice(0, 200), html, req.user.id]
      );
      const noticeId = result.insertId;
      for (const r of rows) {
        await queryDB("INSERT IGNORE INTO notice_targets (notice_id, user_id) VALUES (?, ?)", [noticeId, r.user_id]);
        await queryDB(
          "INSERT INTO tracking_notice_recipients (notice_id, user_id, employee_pk, reason, last_ping, sent_by) VALUES (?, ?, ?, ?, ?, ?)",
          [noticeId, r.user_id, r.employee_pk, r.reason, r.last_ping || null, req.user.id]
        );
      }
      void announceNotice(noticeId, title, rows.map((r) => Number(r.user_id)), req.user.id);
      res.status(201).json({ id: noticeId, sent_to: rows.length, skipped: wanted.size - rows.length });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Month-end Tracking Notice Report: everyone sent a not-tracked notice in
  // the month (YYYY-MM), how many times, when, why, and whether they opened it.
  app.get("/api/tracking/notice-report", authenticateToken, requireAdmin, requireModule("tracking"), async (req: any, res) => {
    try {
      const month = /^\d{4}-\d{2}$/.test(String(req.query.month || "")) ? String(req.query.month) : null;
      if (!month) return res.status(400).json({ error: "month=YYYY-MM is required." });
      const [y, m] = month.split("-").map(Number);
      const from = `${month}-01 00:00:00`;
      const next = m === 12 ? `${y + 1}-01-01 00:00:00` : `${y}-${String(m + 1).padStart(2, "0")}-01 00:00:00`;
      const scope = await getTrackingScope(queryDB, req.user);
      const allSends: any[] = (await queryDB(
        `SELECT r.notice_id, r.user_id, r.employee_pk, r.reason, r.sent_at, n.title, s.name AS sent_by_name,
                (SELECT d.dismissed_at FROM notice_dismissals d WHERE d.notice_id = r.notice_id AND d.user_id = r.user_id LIMIT 1) AS seen_at
           FROM tracking_notice_recipients r
           JOIN notices n ON n.id = r.notice_id
           LEFT JOIN users s ON s.id = r.sent_by
          WHERE r.sent_at >= ? AND r.sent_at < ?
          ORDER BY r.sent_at`,
        [from, next]
      )) || [];
      const sends = allSends.filter((x) => inTrackingScope(scope, x.user_id));
      const employees: any[] = (await queryDB("SELECT id, employee_id, name, designation, department, user_id FROM all_employees", [])) || [];
      const empByUser = new Map<number, any>(employees.filter((e) => e.user_id).map((e) => [Number(e.user_id), e]));
      const users: any[] = (await queryDB("SELECT id, name FROM users", [])) || [];
      const userName = new Map<number, string>(users.map((u) => [Number(u.id), u.name]));
      const byUser = new Map<number, any>();
      for (const s of sends) {
        const uid = Number(s.user_id);
        const e = empByUser.get(uid);
        const row = byUser.get(uid) || {
          user_id: uid,
          employee_id: e?.employee_id || "",
          name: e?.name || userName.get(uid) || "Unknown",
          designation: e?.designation || "",
          department: e?.department || "Unassigned",
          notices: 0,
          seen: 0,
          sends: [] as any[]
        };
        row.notices += 1;
        if (s.seen_at) row.seen += 1;
        row.sends.push({ notice_id: s.notice_id, title: s.title, sent_at: s.sent_at, reason: s.reason, sent_by: s.sent_by_name || null, seen_at: s.seen_at || null });
        byUser.set(uid, row);
      }
      const rows = Array.from(byUser.values()).sort((a, b) => b.notices - a.notices || a.department.localeCompare(b.department) || a.name.localeCompare(b.name));
      res.json({
        month,
        total_notices: new Set(sends.map((s) => s.notice_id)).size,
        total_sends: sends.length,
        employees: rows
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Path history for ONE user (Admin Panel -> Employee Tracking -> click a user
  // -> "View path today"), optionally bounded by from/to — lets an Admin/
  // Superadmin play back where that user actually went, not just their latest dot.
  // One person's latest location (Dashboard / Employee Tracking -> Under
  // tracking list -> tap a person: TrackingPersonMap.tsx). Same module +
  // Read layer + Tracking scope as the live board.
  app.get("/api/tracking/latest", authenticateToken, requireAdmin, requireModule("tracking"), requireModuleLayer("tracking", "read"), async (req: any, res) => {
    try {
      const user_id = Number(req.query.user_id);
      if (!user_id) return res.status(400).json({ error: "user_id is required" });
      if (!inTrackingScope(await getTrackingScope(queryDB, req.user), user_id)) return res.status(403).json({ error: TRACKING_SCOPE_DENIED });
      const rows: any[] =
        (await queryDB(
          "SELECT user_id, lat, lng, accuracy_m, battery_pct, recorded_at, is_mock, TIMESTAMPDIFF(MINUTE, recorded_at, NOW()) AS minutes_ago FROM location_pings WHERE user_id = ? ORDER BY recorded_at DESC LIMIT 1",
          [user_id]
        )) || [];
      res.json(rows[0] || null);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/tracking/history", authenticateToken, requireAdmin, requireModule("tracking"), requireModuleLayer("tracking", "read"), async (req: any, res) => {
    try {
      const user_id = req.query.user_id ? Number(req.query.user_id) : null;
      if (!user_id) return res.status(400).json({ error: "user_id is required" });
      if (!inTrackingScope(await getTrackingScope(queryDB, req.user), user_id)) return res.status(403).json({ error: TRACKING_SCOPE_DENIED });
      const from = req.query.from ? String(req.query.from) : null;
      const to = req.query.to ? String(req.query.to) : null;
      // Only the days asked for, with a day to spare on each side: the exact
      // cut (by the location's own wall-clock day) is made below.
      const isDay = (d: string | null): d is string => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d);
      const bounds = [isDay(from) ? " AND recorded_at >= DATE_SUB(?, INTERVAL 1 DAY)" : "", isDay(to) ? " AND recorded_at < DATE_ADD(?, INTERVAL 2 DAY)" : ""].join("");
      const rows = await queryDB(`SELECT * FROM location_pings WHERE user_id = ?${bounds} ORDER BY recorded_at DESC`, [user_id, ...[from, to].filter(isDay)]);
      // Time-of-day window (HH:MM, 24h), independent of the from/to DATE filter
      // above — e.g. from=2026-09-01&to=2026-09-30&from_time=09:00&to_time=18:00
      // narrows a report to "office hours" across that whole month, for
      // "where was this employee between X and Y" style reports. from_time >
      // to_time (e.g. 22:00 -> 06:00) is treated as an overnight window that
      // wraps past midnight rather than an always-empty one.
      const from_time = req.query.from_time ? String(req.query.from_time) : null;
      const to_time = req.query.to_time ? String(req.query.to_time) : null;
      const filtered = rows.filter((r: any) => {
        // The ping's own wall-clock date/time (as the app shows it) — not
        // toISOString(), which is UTC and moved a 09:00–18:00 window six
        // hours on a server running on Bangladesh time.
        const wm = wallMinutes(r.recorded_at);
        const iso = wm != null ? new Date(wm * 60000).toISOString() : new Date(r.recorded_at).toISOString();
        const day = iso.slice(0, 10);
        if (from && day < from) return false;
        if (to && day > to) return false;
        if (from_time || to_time) {
          const hm = iso.slice(11, 16); // "HH:MM"
          if (from_time && to_time) {
            const overnight = from_time > to_time;
            const inWindow = overnight ? (hm >= from_time || hm <= to_time) : (hm >= from_time && hm <= to_time);
            if (!inWindow) return false;
          } else if (from_time && hm < from_time) {
            return false;
          } else if (to_time && hm > to_time) {
            return false;
          }
        }
        return true;
      });
      // Was capped at 500 — fine for a quick "view path today" playback, but a
      // report spanning a wider date/time range shouldn't silently lose points.
      // At one ping every 5-10 min, 5000 rows covers roughly a month before
      // truncating.
      res.json(filtered.slice(0, 5000));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}
