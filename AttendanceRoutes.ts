/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Remote Attendance — check-in/check-out, status, mine, corrections
// (request + Admin approval), the Admin's full Attendance list, and the
// Attendance Reports (daily/monthly/department-wise). Split out of server.ts
// on purpose — server.ts is already ~9,900 lines in one file, so this moves
// out as-is (no logic changes) the same way Personal Data, Users, Holidays,
// and Bill Claims already were. Registered from inside
// startServer() via registerAttendanceRoutes(), reusing that same request's
// `app`/`authenticateToken`/`queryDB`/etc. rather than creating a second
// Express app or a second DB connection.
//
// NOT included here (still in server.ts): the ZK biometric device routes
// (/api/zk-devices/*, /api/office-attendance) — a separate "office_attendance"
// module, not "Remote Attendance".
//
// Dependencies below are all defined elsewhere in server.ts and shared with
// other modules (e.g. createApprovalRequest/attachApprovalStatuses also back
// Leave/Claims, haversineMeters also backs Check In/Out), so they're
// threaded through as deps rather than duplicated or re-imported directly.

import type { Express } from "express";
// Imported directly rather than threaded through AttendanceRouteDeps below
// (like every other dependency in this file is) — same as PayrollRoutes.ts
// already does for holidayRoutes.ts's getHolidayMap, since holidayRoutes.ts
// has no dependency back on this file.
import { getHolidayMapsByGroup, getEmployeeBranchTypeMap } from "./holidayRoutes";
import { lateMarksFor } from "./lateMarks";
import { loadRoster, NIGHT_SHIFT_EARLY_WINDOW_MIN, type RosterShift } from "./RosterRoutes";
import { loadSiteEntries } from "./SiteAttendanceRoutes";
import { restrictedAttendanceProjects } from "./AttendanceProjects";
import { activeReliefDuties } from "./GuardRoutes";
import { closedPayMonthFor, closedPayMonthMessage } from "./PayrollRoutes";
import { loadPunchGap, farEnoughFromIn } from "./zkPunchRule";
import { closeOffsiteRequest, reconcileOffsiteIn } from "./OffsiteReconcile";
import { companyStore, DEFAULT_COMPANY_ID } from "./companyContext";
import { runsBackgroundJobs } from "./jobRunner";
import { createAlert } from "./Alerts";

interface AttendanceRouteDeps {
  authenticateToken: any;
  requireAdmin: any;
  requireModule: (moduleKey: any) => any;
  queryDB: (sql: string, params?: any[]) => Promise<any>;
  haversineMeters: (lat1: number, lng1: number, lat2: number, lng2: number) => number;
  todayInDhaka: () => string;
  createApprovalRequest: (...args: any[]) => Promise<any>;
  createTemplateApprovalRequest: (...args: any[]) => Promise<any>;
  notifyAttendanceCorrectionFirstApprovers: (correctionId: number) => Promise<void>;
  finalizeAttendanceCorrection: (correctionId: number, approvedBy: number, remarks: string | null) => Promise<any>;
  rejectAttendanceCorrection: (correctionId: number, rejectedBy: number, remarks: string | null) => Promise<any>;
  attachApprovalStatuses: (sourceType: "attendance" | "claim", rows: any[]) => Promise<any[]>;
  attachAttendanceCorrectionApproval: (rows: any[]) => Promise<any[]>;
  getAdminModules: (userId: number) => Promise<string[]>;
  // Department-wise scope for the 'attendance_reports' module only — see the
  // attendance_report_department_access table comment in server.ts's
  // initDB() for the full design. null = unrestricted (every Department
  // visible, same as before this feature existed); otherwise the exact list
  // of Department names (matching the all_employees.department mirror
  // column) this account may see on any of the three report routes below.
  getAttendanceReportDeptScope: (userId: number) => Promise<string[] | null>;
}

export function registerAttendanceRoutes(app: Express, deps: AttendanceRouteDeps): { computeMonthlyReport: (user: any, query: any) => Promise<any> } {
  const {
    authenticateToken,
    requireAdmin,
    requireModule,
    queryDB,
    haversineMeters,
    todayInDhaka,
    createApprovalRequest,
    createTemplateApprovalRequest,
    notifyAttendanceCorrectionFirstApprovers,
    finalizeAttendanceCorrection,
    rejectAttendanceCorrection,
    attachApprovalStatuses,
    attachAttendanceCorrectionApproval,
    getAdminModules,
    getAttendanceReportDeptScope
  } = deps;

  // 2b. Remote Attendance — a User checks in/out for a Project they have access to;
  // the server only accepts it if the device's reported coordinates fall inside
  // that Project's location_radius circle around location_lat/location_lng (a
  // Project with no pin/radius set yet can't take attendance at all — nothing to
  // measure the distance against). One row per (user, project, calendar day):
  // Check In fills check_in_*, a later Check Out the same day fills check_out_*.

  // Which project IDs the calling user may act on for Remote Attendance on
  // `ymd` (today unless given): the account's own check-in list when an Admin
  // set one (Module Access -> Remote Attendance, user_attendance_projects —
  // only the Projects whose From/To dates cover the day, or Their Branch's
  // Project; see AttendanceProjects.ts), otherwise ("Any project") every
  // project of the company. A Superadmin is never limited.
  async function getAllowedProjectIds(userId: number, role: string, ymd: string = todayInDhaka()): Promise<Set<number> | null> {
    // A relief guard duty (Duty Roster -> Guard Posts) running now opens its
    // post's Project for check-in / out — from 30 min before the shift to 30
    // min after it, and only then (GuardRoutes.ts activeReliefDuties).
    const relief = ((await activeReliefDuties(queryDB, userId).catch(() => [])) as any[]).map((d) => Number(d.project_id));
    const listed = await restrictedAttendanceProjects(queryDB, userId, role, ymd);
    if (listed) {
      for (const id of relief) listed.add(id);
      return listed;
    }
    // "Any project" (no list, not by Branch): any of the company's projects,
    // for a User too — not just the ones they have Budget / MPR access to.
    return null; // null = no restriction
  }

  // Loads the Project and validates it has a location + radius set, returning a
  // ready-to-use { project, distance } once the given lat/lng is confirmed to be
  // inside the circle — or sends the appropriate error response itself and
  // returns null so the caller can just `if (!ctx) return;`.
  async function resolveAttendanceLocation(req: any, res: any, project_id: number, lat: number, lng: number) {
    const allowed = await getAllowedProjectIds(req.user.id, req.user.role);
    if (allowed && !allowed.has(project_id)) {
      res.status(403).json({ error: "You don't have access to this project." });
      return null;
    }
    const projects = await queryDB("SELECT * FROM projects WHERE id = ?", [project_id]);
    if (projects.length === 0) {
      res.status(404).json({ error: "Project not found." });
      return null;
    }
    const project = projects[0];
    if (project.location_lat == null || project.location_lng == null) {
      res.status(400).json({ error: "This project has no location set yet. Ask your Admin to set it on the map." });
      return null;
    }
    if (!project.location_radius) {
      res.status(400).json({ error: "This project has no attendance radius set yet. Ask your Admin to set one on the map." });
      return null;
    }
    const distance = Math.round(
      haversineMeters(lat, lng, Number(project.location_lat), Number(project.location_lng))
    );
    if (distance > Number(project.location_radius)) {
      res.status(403).json({
        error: `You're ${distance}m away from ${project.project_name} — outside the allowed ${project.location_radius}m attendance circle.`,
        distance_m: distance,
        radius_m: Number(project.location_radius)
      });
      return null;
    }
    return { project, distance };
  }

  // How sure the phone was of the spot (metres, its own estimate). Kept next to
  // the punch by a separate small UPDATE — a failure here never fails a punch.
  const accuracyOf = (body: any): number | null => {
    const a = Number(body?.accuracy_m);
    return body?.accuracy_m != null && Number.isFinite(a) && a >= 0 ? Math.min(99999, Math.round(a)) : null;
  };
  const saveAccuracy = async (table: "attendance" | "attendance_corrections", col: string, id: number, acc: number | null) => {
    if (acc == null || !id) return;
    try {
      await queryDB(`UPDATE ${table} SET ${col} = ? WHERE id = ?`, [acc, id]);
    } catch (err: any) {
      console.warn(`Could not save the GPS accuracy (${table}.${col}): ` + err.message);
    }
  };

  function parseAttendanceCoords(body: any): { project_id: number; lat: number; lng: number; remarks: string | null } | { error: string } {
    const project_id = Number(body.project_id);
    const lat = Number(body.latitude);
    const lng = Number(body.longitude);
    if (!project_id) return { error: "Project is required." };
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return { error: "Couldn't read your current location. Please allow location access and try again." };
    }
    // Optional free-text note — trimmed, capped, and blank-becomes-null so an
    // empty textarea never stores an empty string.
    const remarks = typeof body.remarks === "string" ? body.remarks.trim().slice(0, 1000) || null : null;
    return { project_id, lat, lng, remarks };
  }

  // Gate for POST /api/attendance/check-in and /check-out — an account needs
  // can_use_attendance (Superadmin implicit) before it can record its own
  // Attendance at all, same idea as requireLeaveManager above. Checked fresh
  // against the DB rather than trusting the token, since an Admin can flip
  // this at any time and the account might still be mid-session.
  const requireAttendanceAccess = async (req: any, res: any, next: any) => {
    if (!req.user) return res.status(401).json({ error: "Access token required" });
    if (req.user.role === "superadmin") return next();
    try {
      const rows: any = await queryDB("SELECT can_use_attendance FROM users WHERE id = ?", [req.user.id]);
      if (rows.length === 0 || !Number(rows[0].can_use_attendance)) {
        return res.status(403).json({ error: "You don't have access to Remote Attendance. Ask your Superadmin to grant it." });
      }
      next();
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  // Gate for Self Service -> Timesheet (GET /api/attendance/mine and
  // /api/attendance/corrections/mine below) — an account needs
  // can_view_timesheet (Superadmin implicit) before it can open Timesheet at
  // all, same on/off pattern as requireAttendanceAccess above but a separate
  // flag: can_use_attendance is about checking in/out, can_view_timesheet is
  // about browsing the resulting history. Both of these GET routes are used
  // ONLY by Timesheet.tsx / AttendanceCorrectionModal.tsx (opened from
  // there), so gating them here can't affect any other feature.
  const requireTimesheetAccess = async (req: any, res: any, next: any) => {
    if (!req.user) return res.status(401).json({ error: "Access token required" });
    if (req.user.role === "superadmin") return next();
    try {
      const rows: any = await queryDB("SELECT can_view_timesheet FROM users WHERE id = ?", [req.user.id]);
      if (rows.length > 0 && !!Number(rows[0].can_view_timesheet)) return next();
      return res.status(403).json({ error: "You don't have access to Timesheet. Ask your Superadmin to grant it." });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  // The Projects this account may check in at — the Dashboard's Remote
  // Attendance card. Same rule check-in itself enforces (getAllowedProjectIds):
  // the "Allowed project for check-in" an Admin pinned (or Their Branch's),
  // else every project ("Any project"). Separate from GET /api/projects
  // (Budget / Jobs / MPR), so it needs no Project access at all.
  app.get("/api/attendance/my-projects", authenticateToken, requireAttendanceAccess, async (req: any, res) => {
    try {
      const allowed = await getAllowedProjectIds(req.user.id, req.user.role);
      // A retired (archived) Project is not offered for check-in.
      const rows: any[] = (await queryDB("SELECT * FROM projects ORDER BY project_name ASC")).filter((p: any) => !Number(p.is_archived));
      res.json(allowed ? rows.filter((p: any) => allowed.has(Number(p.id))) : rows);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // One account's whole day, from every Project (Remote / GPS) and the office
  // device (ZKTeco) together:
  //   In  = the earliest In of the day, wherever it was given;
  //   Out = the LAST punch after that In — a Remote Check Out at any Project
  //         or any office-device punch, whichever came last.
  // Each side says where it came from (Project name / office device), so the
  // My Attendance card shows it without a Project having to be picked.
  // ---- Night shifts (Duty Roster) ---------------------------------------
  // A rostered shift that ends the next morning (21:00 -> 09:00) is ONE duty
  // day: the day it started on. Its In before midnight and its Out next
  // morning go on that date's row, and the office machine's punches are read
  // from 4 hours before its start to 4 hours after its end — not by calendar
  // date — so the morning Out punch is the night's, not the next day's In.
  const NIGHT_MARGIN_MS = NIGHT_SHIFT_EARLY_WINDOW_MIN * 60e3;
  const atDhaka = (date: string, time: string) => Date.parse(`${date}T${String(time).slice(0, 8)}+06:00`);
  const dhakaWall = (ms: number) => new Date(ms + 6 * 3600e3).toISOString().slice(0, 19).replace("T", " ");
  const plusDays = (date: string, n: number) => {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  async function rosterShiftsOf(userId: number, from: string, to: string): Promise<(date: string) => RosterShift | null> {
    const emp: any[] = (await queryDB("SELECT id FROM all_employees WHERE user_id = ?", [userId]).catch(() => [])) || [];
    if (!emp.length) return () => null;
    const ids = emp.map((e) => Number(e.id));
    const idx = await loadRoster(queryDB, from, to, ids);
    return (date) => {
      for (const id of ids) {
        const sh = idx.shiftOn(id, date);
        if (sh) return sh;
      }
      return null;
    };
  }
  // The span [from, to] (Dhaka wall clock) a day's office-machine punches are read from.
  async function punchWindow(userId: number, day: string): Promise<[string, string]> {
    const shiftOn = await rosterShiftsOf(userId, plusDays(day, -1), day);
    const cur = shiftOn(day);
    const prev = shiftOn(plusDays(day, -1));
    let from = cur?.crosses_midnight ? atDhaka(day, cur.start_time) - NIGHT_MARGIN_MS : atDhaka(day, "00:00:00");
    // The morning after a night shift: its Out punches are the night's.
    if (prev?.crosses_midnight) from = Math.max(from, atDhaka(day, prev.end_time) + NIGHT_MARGIN_MS);
    const to = cur?.crosses_midnight ? atDhaka(plusDays(day, 1), cur.end_time) + NIGHT_MARGIN_MS : atDhaka(plusDays(day, 1), "00:00:00") - 1000;
    return [dhakaWall(from), dhakaWall(to)];
  }
  // The day an In / Out given now belongs to. Normally today; after midnight
  // on a rostered night shift (until 4 h after it ends), the night's own date:
  //   - the night's In is there and no Out yet -> that night (no second In);
  //   - the night is done -> the card still shows it, a new In starts today;
  //   - no In yet but the shift is still running -> a late In for that night.
  // An In already given today (here) always means today.
  async function dutyDate(user: any, purpose: "in" | "out" | "view"): Promise<string> {
    const today = todayInDhaka();
    const yesterday = plusDays(today, -1);
    const shiftOn = await rosterShiftsOf(Number(user.id), yesterday, today);
    const night = shiftOn(yesterday);
    if (!night?.crosses_midnight) return today;
    const now = Date.now();
    const end = atDhaka(today, night.end_time);
    if (now > end + NIGHT_MARGIN_MS) return today;
    const own: any[] = await queryDB("SELECT id FROM attendance WHERE user_id = ? AND attendance_date = ? AND check_in_at IS NOT NULL LIMIT 1", [user.id, today]);
    if (own.length) return today;
    const y = await dayPicture(user, yesterday);
    if (y.inS && !y.outS) return yesterday;
    if (y.inS) return purpose === "in" ? today : yesterday;
    const cur = shiftOn(today);
    const curBegun = !!cur && !cur.crosses_midnight && now >= atDhaka(today, cur.start_time) - NIGHT_MARGIN_MS;
    return now <= end && !curBegun ? yesterday : today;
  }

  async function dayPicture(user: any, day: string) {
    const rows: any[] = await attachApprovalStatuses(
      "attendance",
      await queryDB(
        `SELECT a.*, p.project_name, op.project_name AS check_out_project_name
           FROM attendance a
           LEFT JOIN projects p ON p.id = a.project_id
           LEFT JOIN projects op ON op.id = a.check_out_project_id
          WHERE a.user_id = ? AND a.attendance_date = ?
          ORDER BY a.id`,
        [user.id, day]
      )
    );
    const emp: any[] = await queryDB("SELECT zk_device_pin FROM all_employees WHERE user_id = ? AND zk_device_pin IS NOT NULL LIMIT 1", [user.id]);
    const punches: any[] = emp.length
      ? await queryDB(
          `SELECT l.punch_time, d.name AS device_name FROM zk_attendance_logs l LEFT JOIN zk_devices d ON d.id = l.device_id
            WHERE l.device_user_pin = ? AND l.punch_time BETWEEN ? AND ? ORDER BY l.punch_time`,
          [emp[0].zk_device_pin, ...(await punchWindow(Number(user.id), day))]
        )
      : [];
    const t = (v: any) => (v ? new Date(v).getTime() : NaN);
    // "offsite": an approved off-site punch — `place` is where it was really given.
    type Side = { at: any; source: "remote" | "office" | "offsite"; place: string | null; project_id: number | null; row: any | null };
    let inS: Side | null = null;
    // A row's check_in_at copied from an office punch (Check Out with only an
    // office In) has no GPS fix — that In is the office punch itself, so it is
    // skipped when the machine has a punch at that same minute. Any other In
    // without a GPS fix is one set by hand — an approved Timesheet correction
    // or an Admin's edit — and counts (Timesheet already counted it; the
    // Dashboard used to say "Not checked in").
    const minuteOf = (v: any) => {
      const x = t(v);
      return Number.isFinite(x) ? Math.floor(x / 60000) : NaN;
    };
    const punchMinutes = new Set(punches.map((pu) => minuteOf(pu.punch_time)));
    for (const r of rows) {
      if (!r.check_in_at) continue;
      if (r.check_in_lat == null && punchMinutes.has(minuteOf(r.check_in_at))) continue;
      if (!inS || t(r.check_in_at) < t(inS.at))
        inS = r.check_in_place
          ? { at: r.check_in_at, source: "offsite", place: r.check_in_place, project_id: Number(r.project_id), row: r }
          : { at: r.check_in_at, source: "remote", place: r.project_name || null, project_id: Number(r.project_id), row: r };
    }
    if (punches[0] && (!inS || t(punches[0].punch_time) < t(inS.at))) {
      inS = { at: punches[0].punch_time, source: "office", place: punches[0].device_name || null, project_id: null, row: null };
    }
    let outS: Side | null = null;
    if (inS) {
      const inT = t(inS.at);
      for (const r of rows) {
        // A Remote Out is never before its own In (same second counts).
        if (!r.check_out_at || !(t(r.check_out_at) >= inT)) continue;
        if (!outS || t(r.check_out_at) > t(outS.at)) {
          const pid = r.check_out_project_id != null ? Number(r.check_out_project_id) : Number(r.project_id);
          outS = r.check_out_place
            ? { at: r.check_out_at, source: "offsite", place: r.check_out_place, project_id: pid, row: r }
            : { at: r.check_out_at, source: "remote", place: (r.check_out_project_id != null ? r.check_out_project_name : r.project_name) || null, project_id: pid, row: r };
        }
      }
      // A machine punch only a few minutes after the In is the same arrival
      // tapped twice, not the Out (zkPunchRule.ts).
      const gap = (await loadPunchGap(queryDB))(day);
      for (const pu of punches) {
        if (!(t(pu.punch_time) > inT) || !farEnoughFromIn(gap, inS.at, pu.punch_time)) continue;
        if (!outS || t(pu.punch_time) > t(outS.at)) outS = { at: pu.punch_time, source: "office", place: pu.device_name || null, project_id: null, row: null };
      }
    }
    return { rows, inS, outS, hasOfficePin: emp.length > 0 };
  }

  // ---- Off-site attendance ------------------------------------------------
  // Inside one of the account's own check-in Projects: an ordinary Check In /
  // Out (counted at once, as before). Anywhere else — at a Project that isn't
  // the account's, or outside every Project — it may still be given, with a
  // reason, but it is NOT written to `attendance`: it becomes an attendance
  // correction (offsite_in / offsite_out) that goes up the same Timesheet
  // approval chain as Timesheet -> Correct Attendance (the employee's
  // Approval Template, supervisor layers). Only when that is approved does
  // finalizeAttendanceCorrection write it, so it counts as attendance from
  // then on; a rejection leaves the day as it was.
  const OFFSITE_REASON = "Write why you're giving attendance from outside your project area.";
  // `joinPending`: an Out given inside the account's own Project while its
  // off-site In still waits for approval — it joins that request (no reason
  // needed), so the day is decided as one.
  async function offsitePunch(req: any, res: any, kind: "in" | "out", joinPending = false): Promise<boolean> {
    const lat = Number(req.body?.latitude);
    const lng = Number(req.body?.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      res.status(400).json({ error: "Couldn't read your current location. Please allow location access and try again." });
      return true;
    }
    const allowed = await getAllowedProjectIds(req.user.id, req.user.role);
    const all: any[] = (await queryDB("SELECT * FROM projects")) || [];
    const placed = all
      .filter((p) => p.location_lat != null && p.location_lng != null)
      .map((p) => ({ p, d: Math.round(haversineMeters(lat, lng, Number(p.location_lat), Number(p.location_lng))) }))
      .sort((a, b) => a.d - b.d);
    const mine = (p: any) => !allowed || allowed.has(Number(p.id));
    // Actually inside one of the account's own Projects: an ordinary punch.
    const insideMine = placed.find((x) => mine(x.p) && x.p.location_radius && x.d <= Number(x.p.location_radius));
    if (insideMine && !joinPending) {
      req.body.project_id = insideMine.p.id;
      return false;
    }
    const note = (typeof req.body?.remarks === "string" ? req.body.remarks.trim().slice(0, 900) : "") || (joinPending ? "Out given at my project" : "");
    if (!note) {
      res.status(400).json({ error: OFFSITE_REASON, needs_reason: true });
      return true;
    }
    const fmt = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${m} m`);
    const insideOther = placed.find((x) => x.p.location_radius && x.d <= Number(x.p.location_radius));
    const nearestMine = placed.find((x) => mine(x.p));
    const anyMine = all.find((p) => mine(p));
    const target = insideOther || nearestMine || (anyMine ? { p: anyMine, d: null as number | null } : placed[0]);
    if (!target) {
      res.status(400).json({ error: "There is no project to record this attendance against yet. Ask your Admin." });
      return true;
    }
    const place = joinPending && insideMine
      ? `At ${insideMine.p.project_name}`
      : insideOther
      ? `At ${insideOther.p.project_name} (not one of your check-in projects)`
      : nearestMine
      ? `Outside every project area · ${fmt(nearestMine.d)} from ${nearestMine.p.project_name}`
      : "Outside every project area";
    const today = await dutyDate(req.user, kind);
    const closedMonth = await closedPayMonthFor(Number(req.user.id), today);
    if (closedMonth) {
      res.status(400).json({ error: closedPayMonthMessage(closedMonth) });
      return true;
    }
    const label = kind === "in" ? "In" : "Out";
    const remarks = `[Off-site ${label}: ${place}] ${note}`;
    const dist = target.d ?? null;

    const pendingIn: any[] =
      (await queryDB(
        "SELECT * FROM attendance_corrections WHERE user_id = ? AND attendance_date = ? AND status = 'pending' AND offsite_in = 1 ORDER BY id DESC LIMIT 1",
        [req.user.id, today]
      )) || [];
    let correctionId: number;
    if (kind === "in") {
      if (pendingIn.length) {
        res.status(400).json({ error: "Your off-site In for today is already waiting for approval." });
        return true;
      }
      const remoteIn: any[] = await queryDB(
        `SELECT p.project_name FROM attendance a LEFT JOIN projects p ON p.id = a.project_id
          WHERE a.user_id = ? AND a.attendance_date = ? AND a.check_in_at IS NOT NULL LIMIT 1`,
        [req.user.id, today]
      );
      if (remoteIn.length) {
        res.status(400).json({ error: `You've already checked in today${remoteIn[0].project_name ? ` at ${remoteIn[0].project_name}` : ""}.` });
        return true;
      }
      const emp: any[] = await queryDB("SELECT zk_device_pin FROM all_employees WHERE user_id = ? AND zk_device_pin IS NOT NULL LIMIT 1", [req.user.id]);
      if (emp.length) {
        const office: any[] = await queryDB("SELECT MIN(punch_time) AS t FROM zk_attendance_logs WHERE device_user_pin = ? AND punch_time BETWEEN ? AND ?", [emp[0].zk_device_pin, ...(await punchWindow(Number(req.user.id), today))]);
        if (office[0]?.t) {
          res.status(400).json({ error: "You're already marked present today via Office Attendance." });
          return true;
        }
      }
      const clash: any[] = await queryDB(
        "SELECT id FROM attendance_corrections WHERE user_id = ? AND project_id = ? AND attendance_date = ? AND status = 'pending'",
        [req.user.id, target.p.id, today]
      );
      if (clash.length) {
        res.status(400).json({ error: "You already have a pending correction request for today. Wait for it to be decided first." });
        return true;
      }
      const r = await queryDB(
        `INSERT INTO attendance_corrections
           (user_id, project_id, attendance_date, requested_check_in_at, remarks, status, offsite_in, in_lat, in_lng, in_distance_m, in_place)
         VALUES (?, ?, ?, NOW(), ?, 'pending', 1, ?, ?, ?, ?)`,
        [req.user.id, target.p.id, today, remarks, lat, lng, dist, place.slice(0, 255)]
      );
      correctionId = r.insertId;
      await saveAccuracy("attendance_corrections", "in_accuracy_m", correctionId, accuracyOf(req.body));
    } else {
      if (pendingIn.length) {
        // The In is itself waiting for approval: the Out joins that request.
        if (pendingIn[0].requested_check_out_at) {
          res.status(400).json({ error: "Your off-site Out for today is already waiting for approval." });
          return true;
        }
        await queryDB(
          `UPDATE attendance_corrections SET requested_check_out_at = NOW(), offsite_out = 1, out_lat = ?, out_lng = ?, out_distance_m = ?, out_place = ?,
                  remarks = CONCAT(COALESCE(remarks, ''), ?) WHERE id = ? AND status = 'pending'`,
          [lat, lng, dist, place.slice(0, 255), `\n${remarks}`, pendingIn[0].id]
        );
        await saveAccuracy("attendance_corrections", "out_accuracy_m", Number(pendingIn[0].id), accuracyOf(req.body));
        res.json({ success: true, pending: true, place, project_name: target.p.project_name });
        return true;
      }
      // An ordinary In today (remote or the office device): the Out goes for approval on that day's row.
      const inRow: any[] = await queryDB(
        "SELECT * FROM attendance WHERE user_id = ? AND attendance_date = ? AND check_in_at IS NOT NULL ORDER BY check_in_at ASC, id ASC LIMIT 1",
        [req.user.id, today]
      );
      let projectForOut = inRow.length ? Number(inRow[0].project_id) : null;
      if (!projectForOut) {
        const emp: any[] = await queryDB("SELECT zk_device_pin FROM all_employees WHERE user_id = ? AND zk_device_pin IS NOT NULL LIMIT 1", [req.user.id]);
        const office: any[] = emp.length ? await queryDB("SELECT MIN(punch_time) AS t FROM zk_attendance_logs WHERE device_user_pin = ? AND punch_time BETWEEN ? AND ?", [emp[0].zk_device_pin, ...(await punchWindow(Number(req.user.id), today))]) : [];
        if (!office[0]?.t) {
          res.status(400).json({ error: "You need to Check In before you can Check Out." });
          return true;
        }
        projectForOut = Number(target.p.id);
      }
      if (inRow.length && inRow[0].check_out_at && !(await canUpdateCheckOut(req.user))) {
        res.status(400).json({ error: "You've already checked out today." });
        return true;
      }
      const clash: any[] = await queryDB(
        "SELECT id FROM attendance_corrections WHERE user_id = ? AND project_id = ? AND attendance_date = ? AND status = 'pending'",
        [req.user.id, projectForOut, today]
      );
      if (clash.length) {
        res.status(400).json({ error: "You already have a pending correction request for today. Wait for it to be decided first." });
        return true;
      }
      const r = await queryDB(
        `INSERT INTO attendance_corrections
           (user_id, project_id, attendance_date, requested_check_out_at, remarks, status, offsite_out, out_lat, out_lng, out_distance_m, out_place)
         VALUES (?, ?, ?, NOW(), ?, 'pending', 1, ?, ?, ?, ?)`,
        [req.user.id, projectForOut, today, remarks, lat, lng, dist, place.slice(0, 255)]
      );
      correctionId = r.insertId;
      await saveAccuracy("attendance_corrections", "out_accuracy_m", correctionId, accuracyOf(req.body));
    }
    // The same approval chain as Timesheet -> Correct Attendance (and a
    // Bill claim): the employee's Supervisor, then their Approval
    // Template's layers. With neither it waits as "no approver yet" — a
    // Superadmin may decide it, and it moves to a Supervisor / Template the
    // moment one is set. An off-site punch is NEVER approved on its own:
    // only finalizeAttendanceCorrection, run by the last approver, writes it.
    await createTemplateApprovalRequest("timesheet", "attendance_correction", correctionId, req.user.id);
    await notifyAttendanceCorrectionFirstApprovers(correctionId);
    res.json({ success: true, pending: true, place, project_name: target.p.project_name });
    return true;
  }

  // The Android app (LocationAccessPlugin.getCurrentFix) says whether the
  // position came from a mock-location ("fake GPS") app. Such a punch is
  // never recorded — not even for approval; the attempt is kept in
  // attendance_mock_attempts. (The web and older APKs can't tell: no flag.)
  async function refuseMockFix(req: any, res: any, kind: "in" | "out"): Promise<boolean> {
    if (req.body?.mock !== true) return false;
    const num = (v: any) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
    try {
      await queryDB(
        "INSERT INTO attendance_mock_attempts (user_id, kind, lat, lng, accuracy_m, project_id) VALUES (?, ?, ?, ?, ?, ?)",
        [req.user.id, kind, num(req.body.latitude), num(req.body.longitude), num(req.body.accuracy_m) == null ? null : Math.round(Number(req.body.accuracy_m)), num(req.body.project_id)]
      );
    } catch (err: any) {
      console.warn("Could not record a fake GPS attendance attempt: " + err.message);
    }
    res.status(400).json({
      mock: true,
      error: 'Fake GPS is on on this phone (a mock-location app). Turn it off — and in Developer options set "Select mock location app" to Nothing — then try again.'
    });
    return true;
  }

  app.post("/api/attendance/check-in", authenticateToken, requireAttendanceAccess, async (req: any, res) => {
    try {
      if (await refuseMockFix(req, res, "in")) return;
      if (req.body?.offsite === true && (await offsitePunch(req, res, "in"))) return;
      const parsed = parseAttendanceCoords(req.body);
      if ("error" in parsed) return res.status(400).json({ error: parsed.error });
      const { project_id, lat, lng, remarks } = parsed;

      const ctx = await resolveAttendanceLocation(req, res, project_id, lat, lng);
      if (!ctx) return;
      const { distance, project } = ctx;

      const today = await dutyDate(req.user, "in");
      const nightOf = today !== todayInDhaka() ? " for your night shift" : " today";
      const existing = await queryDB(
        "SELECT * FROM attendance WHERE user_id = ? AND project_id = ? AND attendance_date = ?",
        [req.user.id, project_id, today]
      );
      if (existing.length > 0 && existing[0].check_in_at) {
        return res.status(400).json({ error: `You've already checked in${nightOf === " today" ? " for this project today" : nightOf}.` });
      }
      // One In per day: an In already given at another Project is the day's In.
      const otherIn: any[] = await queryDB(
        `SELECT p.project_name FROM attendance a LEFT JOIN projects p ON p.id = a.project_id
          WHERE a.user_id = ? AND a.attendance_date = ? AND a.check_in_at IS NOT NULL AND a.check_in_lat IS NOT NULL LIMIT 1`,
        [req.user.id, today]
      );
      if (otherIn.length) {
        return res.status(400).json({ error: `You've already checked in${nightOf}${otherIn[0].project_name ? ` at ${otherIn[0].project_name}` : ""}.` });
      }
      // A waiting off-site In does not block an In given inside the circle: this In counts
      // at once, and the waiting request stays only if it is EARLIER (the approver decides;
      // approving never moves the day's In later — OffsiteReconcile.ts).

      // Office Attendance (ZKTeco) gate — if the linked Employee already has an
      // In Time today from the office biometric device, that's already this
      // User's effective In Time (see GET /api/attendance/status), so a fresh
      // GPS Check In for the day is blocked rather than creating a second,
      // conflicting In Time.
      const empForCheckIn = await queryDB(
        "SELECT zk_device_pin FROM all_employees WHERE user_id = ? AND zk_device_pin IS NOT NULL LIMIT 1",
        [req.user.id]
      );
      if (empForCheckIn.length > 0) {
        const officeInRows = await queryDB(
          "SELECT MIN(punch_time) AS check_in_at FROM zk_attendance_logs WHERE device_user_pin = ? AND punch_time BETWEEN ? AND ?",
          [empForCheckIn[0].zk_device_pin, ...(await punchWindow(Number(req.user.id), today))]
        );
        if (officeInRows.length > 0 && officeInRows[0].check_in_at) {
          return res.status(400).json({ error: `You're already marked present${nightOf} via Office Attendance.` });
        }
      }

      let attendanceId: number;
      if (existing.length > 0) {
        attendanceId = existing[0].id;
        await queryDB(
          "UPDATE attendance SET check_in_at = NOW(), check_in_lat = ?, check_in_lng = ?, check_in_distance_m = ?, check_in_remarks = ?, check_in_place = NULL WHERE id = ?",
          [lat, lng, distance, remarks, existing[0].id]
        );
      } else {
        const insertResult = await queryDB(
          "INSERT INTO attendance (user_id, project_id, attendance_date, check_in_at, check_in_lat, check_in_lng, check_in_distance_m, check_in_remarks) VALUES (?, ?, ?, NOW(), ?, ?, ?, ?)",
          [req.user.id, project_id, today, lat, lng, distance, remarks]
        );
        attendanceId = insertResult.insertId;
      }
      await saveAccuracy("attendance", "check_in_accuracy_m", attendanceId, accuracyOf(req.body));
      await createApprovalRequest("attendance", "check_in", attendanceId, req.user.id);
      res.json({ success: true, distance_m: distance, radius_m: Number(project.location_radius), project_name: project.project_name });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  const canUpdateCheckOut = async (user: any): Promise<boolean> => {
    if (user?.role === "superadmin") return true;
    const rows: any[] = (await queryDB("SELECT can_update_check_out FROM users WHERE id = ?", [user.id])) || [];
    return Number(rows[0]?.can_update_check_out) === 1;
  };

  app.post("/api/attendance/check-out", authenticateToken, requireAttendanceAccess, async (req: any, res) => {
    try {
      if (await refuseMockFix(req, res, "out")) return;
      if (req.body?.offsite === true && (await offsitePunch(req, res, "out"))) return;
      {
        // No In on record yet but an off-site In waiting for approval: this Out joins it.
        const today0 = await dutyDate(req.user, "out");
        const [hasIn, waiting] = await Promise.all([
          queryDB("SELECT id FROM attendance WHERE user_id = ? AND attendance_date = ? AND check_in_at IS NOT NULL LIMIT 1", [req.user.id, today0]),
          queryDB("SELECT id FROM attendance_corrections WHERE user_id = ? AND attendance_date = ? AND status = 'pending' AND offsite_in = 1 LIMIT 1", [req.user.id, today0])
        ]);
        if (!hasIn.length && waiting.length && (await offsitePunch(req, res, "out", true))) return;
      }
      const parsed = parseAttendanceCoords(req.body);
      if ("error" in parsed) return res.status(400).json({ error: parsed.error });
      const { project_id, lat, lng, remarks } = parsed;

      const ctx = await resolveAttendanceLocation(req, res, project_id, lat, lng);
      if (!ctx) return;
      const { distance, project } = ctx;

      const today = await dutyDate(req.user, "out");
      let existing: any[] = await queryDB(
        "SELECT * FROM attendance WHERE user_id = ? AND project_id = ? AND attendance_date = ?",
        [req.user.id, project_id, today]
      );
      // Several check-in Projects: the In may have been given at another
      // Project. The Out then goes on that day's In row, with the Project it
      // was given at kept in check_out_project_id.
      let outElsewhere = false;
      if (!(existing.length > 0 && existing[0].check_in_at)) {
        const inRow: any[] = await queryDB(
          `SELECT * FROM attendance WHERE user_id = ? AND attendance_date = ? AND check_in_at IS NOT NULL
            ORDER BY check_in_at ASC, id ASC LIMIT 1`,
          [req.user.id, today]
        );
        if (inRow.length) {
          existing = inRow;
          outElsewhere = Number(inRow[0].project_id) !== project_id;
        }
      }
      // A night relief duty: its morning Out goes on the In of the duty's own
      // day (the In was given before midnight at this Project).
      if (!(existing.length > 0 && existing[0].check_in_at)) {
        const duty = ((await activeReliefDuties(queryDB, Number(req.user.id)).catch(() => [])) as any[]).find(
          (d) => Number(d.project_id) === project_id && d.date !== today
        );
        if (duty) {
          const open: any[] = await queryDB(
            "SELECT * FROM attendance WHERE user_id = ? AND project_id = ? AND attendance_date = ? AND check_in_at IS NOT NULL AND check_out_at IS NULL",
            [req.user.id, project_id, duty.date]
          );
          if (open.length) {
            existing = open;
            outElsewhere = false;
          }
        }
      }
      const outProject = outElsewhere ? project_id : null;

      // Office Attendance (ZKTeco) fallback for the same In/Out gate this
      // endpoint already enforces — lets someone who only punched the office
      // biometric device (no Remote/GPS Check In row at all yet) still Check
      // Out over GPS, and blocks a second Check Out if the office device
      // already has an Out Time too. Never overrides a Remote value that
      // already exists (see hasRemoteCheckIn/hasRemoteCheckOut below).
      let officeCheckInAt: string | null = null;
      let officeCheckOutAt: string | null = null;
      const empForCheckOut = await queryDB(
        "SELECT zk_device_pin FROM all_employees WHERE user_id = ? AND zk_device_pin IS NOT NULL LIMIT 1",
        [req.user.id]
      );
      if (empForCheckOut.length > 0) {
        const officeRows = await queryDB(
          // COUNT(*) > 1 guard: with only one punch today (In Time only, no Out
          // yet), MIN and MAX both resolve to that same single row — without
          // the guard this would report an Out Time identical to the In Time,
          // wrongly telling this endpoint (and anyone reading it) that the
          // person had already checked out.
          `SELECT MIN(punch_time) AS check_in_at,
                  CASE WHEN COUNT(*) > 1 THEN MAX(punch_time) ELSE NULL END AS check_out_at
           FROM zk_attendance_logs WHERE device_user_pin = ? AND punch_time BETWEEN ? AND ?`,
          [empForCheckOut[0].zk_device_pin, ...(await punchWindow(Number(req.user.id), today))]
        );
        if (officeRows.length > 0) {
          officeCheckInAt = officeRows[0].check_in_at || null;
          officeCheckOutAt = officeRows[0].check_out_at || null;
        }
      }

      const hasRemoteCheckIn = existing.length > 0 && !!existing[0].check_in_at;
      const hasRemoteCheckOut = existing.length > 0 && !!existing[0].check_out_at;

      if (!hasRemoteCheckIn && !officeCheckInAt) {
        return res.status(400).json({ error: "You need to Check In for this project before you can Check Out." });
      }
      // An office-device Out earlier today doesn't block this one: the day's
      // Out is whichever punch comes last (dayPicture).
      void officeCheckOutAt;
      if (hasRemoteCheckOut) {
        // "Update Out Time" (users.can_update_check_out, off by default): the
        // same day, the Out Time can be given again — e.g. after tapping it
        // too early. The first one is kept (check_out_first_at), and the new
        // time goes for approval again: the old Out Time's request goes.
        if (!(await canUpdateCheckOut(req.user))) {
          return res.status(400).json({ error: "You've already checked out for this project today." });
        }
        await queryDB(
          `UPDATE attendance SET check_out_first_at = COALESCE(check_out_first_at, check_out_at), check_out_update_count = check_out_update_count + 1,
                  check_out_at = NOW(), check_out_lat = ?, check_out_lng = ?, check_out_distance_m = ?, check_out_remarks = ?, check_out_project_id = ?, check_out_place = NULL WHERE id = ?`,
          [lat, lng, distance, remarks, outProject, existing[0].id]
        );
        await saveAccuracy("attendance", "check_out_accuracy_m", Number(existing[0].id), accuracyOf(req.body));
        await queryDB("DELETE FROM approval_requests WHERE source_type = 'attendance' AND event_type = 'check_out' AND source_id = ?", [existing[0].id]);
        await createApprovalRequest("attendance", "check_out", existing[0].id, req.user.id);
        return res.json({ success: true, updated: true, distance_m: distance, radius_m: Number(project.location_radius), project_name: project.project_name });
      }

      if (existing.length > 0) {
        await queryDB(
          "UPDATE attendance SET check_out_at = NOW(), check_out_lat = ?, check_out_lng = ?, check_out_distance_m = ?, check_out_remarks = ?, check_out_project_id = ?, check_out_place = NULL WHERE id = ?",
          [lat, lng, distance, remarks, outProject, existing[0].id]
        );
        await saveAccuracy("attendance", "check_out_accuracy_m", Number(existing[0].id), accuracyOf(req.body));
        await createApprovalRequest("attendance", "check_out", existing[0].id, req.user.id);
      } else {
        // No Remote row yet — only reachable when Office Attendance already
        // covers the In Time (checked above). Create the row now so this
        // Check Out has somewhere to live, backfilling check_in_at from the
        // office punch so the row stays internally consistent.
        const insertResult = await queryDB(
          "INSERT INTO attendance (user_id, project_id, attendance_date, check_in_at, check_out_at, check_out_lat, check_out_lng, check_out_distance_m, check_out_remarks) VALUES (?, ?, ?, ?, NOW(), ?, ?, ?, ?)",
          [req.user.id, project_id, today, officeCheckInAt, lat, lng, distance, remarks]
        );
        await saveAccuracy("attendance", "check_out_accuracy_m", Number(insertResult.insertId), accuracyOf(req.body));
        await createApprovalRequest("attendance", "check_out", insertResult.insertId, req.user.id);
      }
      res.json({ success: true, distance_m: distance, radius_m: Number(project.location_radius), project_name: project.project_name });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Today's attendance row (if any) for the calling user + a given project — lets
  // the User Panel show the right Check In / Check Out button state on load/refresh.
  // Merges in Office Attendance (ZKTeco) as a fallback: whichever of
  // check_in_at/check_out_at the Remote (GPS) row doesn't already have gets
  // filled from the linked Employee's office biometric punch for today, if any
  // — so a User who already punched the office device shows up as checked in
  // here too (check_in_source/check_out_source say which one it came from).
  // A Remote value, once set, is never overridden by Office data.
  // GET /api/attendance/today-summary — this account's own first in / last
  // out today, from any project (remote) or the office device (Dashboard
  // greeting's "Checked in at …" chip). Only ever the caller's own times.
  app.get("/api/attendance/today-summary", authenticateToken, async (req: any, res) => {
    try {
      const today = await dutyDate(req.user, "view");
      const { inS, outS } = await dayPicture(req.user, today);
      res.json({ date: today, check_in_at: inS?.at ?? null, check_out_at: outS?.at ?? null });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/attendance/day-status — the My Attendance card: today's In and
  // Out from every Project and the office device (dayPicture), each with
  // where it was given. Only ever the caller's own day.
  app.get("/api/attendance/day-status", authenticateToken, async (req: any, res) => {
    try {
      // A night shift after midnight: still the night's day (dutyDate).
      const today = await dutyDate(req.user, "view");
      // A waiting off-site In that an earlier valid In (e.g. the office machine) made pointless closes itself.
      await reconcileOffsiteIn(queryDB, createAlert, { userId: Number(req.user.id), sinceDays: 1 }).catch(() => 0);
      const { inS, outS } = await dayPicture(req.user, today);
      // Off-site In / Out given today and still waiting for approval.
      const pend: any[] =
        (await queryDB(
          `SELECT id, requested_check_in_at, requested_check_out_at, in_place, out_place FROM attendance_corrections
            WHERE user_id = ? AND attendance_date = ? AND status = 'pending' AND (offsite_in = 1 OR offsite_out = 1) ORDER BY id`,
          [req.user.id, today]
        ).catch(() => [])) || [];
      const pendingOffsite = pend.length
        ? {
            in_at: pend.find((p) => p.requested_check_in_at)?.requested_check_in_at || null,
            in_place: pend.find((p) => p.requested_check_in_at)?.in_place || null,
            out_at: [...pend].reverse().find((p) => p.requested_check_out_at)?.requested_check_out_at || null,
            out_place: [...pend].reverse().find((p) => p.requested_check_out_at)?.out_place || null
          }
        : null;
      // The card says "Night shift of …" only when this is set — i.e. the day
      // given is last night's rostered shift (dutyDate), never by comparing
      // dates on the phone (a card left open past midnight used to say so).
      const nightShift = today < todayInDhaka();
      if (!inS) return res.json(pendingOffsite ? { attendance_date: today, night_shift: nightShift, check_in_at: null, check_out_at: null, pending_offsite: pendingOffsite } : null);
      const inRow = inS.row;
      const outRow = outS?.row || null;
      res.json({
        pending_offsite: pendingOffsite,
        attendance_date: today,
        night_shift: nightShift,
        check_in_at: inS.at,
        check_in_source: inS.source,
        check_in_place: inS.place,
        check_in_project_id: inS.project_id,
        check_in_distance_m: inRow?.check_in_distance_m ?? null,
        check_in_remarks: inRow?.check_in_remarks ?? null,
        check_in_approval: inRow?.check_in_approval ?? null,
        check_out_at: outS?.at ?? null,
        check_out_source: outS?.source ?? null,
        check_out_place: outS?.place ?? null,
        check_out_project_id: outS?.project_id ?? null,
        check_out_distance_m: outRow?.check_out_distance_m ?? null,
        check_out_remarks: outRow?.check_out_remarks ?? null,
        check_out_approval: outRow?.check_out_approval ?? null,
        check_out_first_at: outRow?.check_out_first_at ?? null,
        check_out_update_count: Number(outRow?.check_out_update_count || 0),
        // An Out Time — given here or taken from the office machine — can be
        // given again today by an account allowed to (users.can_update_check_out).
        // The machine's punch is never changed: the new Out comes later, so it
        // becomes the day's Out (the last punch after the In).
        can_update_check_out: !!outS && (await canUpdateCheckOut(req.user))
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/attendance/status", authenticateToken, async (req: any, res) => {
    try {
      const project_id = Number(req.query.project_id);
      if (!project_id) return res.status(400).json({ error: "project_id is required" });
      const today = await dutyDate(req.user, "view");
      const rows = await queryDB(
        "SELECT * FROM attendance WHERE user_id = ? AND project_id = ? AND attendance_date = ?",
        [req.user.id, project_id, today]
      );
      const withApprovals = await attachApprovalStatuses("attendance", rows);
      const remoteRow: any = withApprovals[0] || null;

      let office: any = null;
      if (!remoteRow || !remoteRow.check_in_at || !remoteRow.check_out_at) {
        const emp = await queryDB(
          "SELECT zk_device_pin FROM all_employees WHERE user_id = ? AND zk_device_pin IS NOT NULL LIMIT 1",
          [req.user.id]
        );
        if (emp.length > 0) {
          const officeRows = await queryDB(
            // Same single-punch guard as check-out above — no Out Time yet
            // today means COUNT(*) is 1, so check_out_at must stay NULL
            // instead of falling back to the same value as check_in_at.
            `SELECT MIN(punch_time) AS check_in_at,
                    CASE WHEN COUNT(*) > 1 THEN MAX(punch_time) ELSE NULL END AS check_out_at
             FROM zk_attendance_logs WHERE device_user_pin = ? AND punch_time BETWEEN ? AND ?`,
            [emp[0].zk_device_pin, ...(await punchWindow(Number(req.user.id), today))]
          );
          if (officeRows.length > 0 && officeRows[0].check_in_at) office = officeRows[0];
        }
      }

      if (!remoteRow && !office) return res.json(null);

      const check_in_at = remoteRow?.check_in_at || office?.check_in_at || null;
      // Office machine double punch: a punch within N minutes of the In isn't the Out.
      const officeOut = office?.check_out_at && farEnoughFromIn((await loadPunchGap(queryDB))(today), check_in_at, office.check_out_at) ? office.check_out_at : null;
      const check_out_at = remoteRow?.check_out_at || officeOut || null;

      res.json({
        id: remoteRow?.id ?? null,
        user_id: req.user.id,
        project_id,
        attendance_date: today,
        check_in_at,
        check_in_lat: remoteRow?.check_in_lat ?? null,
        check_in_lng: remoteRow?.check_in_lng ?? null,
        check_in_distance_m: remoteRow?.check_in_distance_m ?? null,
        check_in_remarks: remoteRow?.check_in_remarks ?? null,
        check_out_at,
        check_out_lat: remoteRow?.check_out_lat ?? null,
        check_out_lng: remoteRow?.check_out_lng ?? null,
        check_out_distance_m: remoteRow?.check_out_distance_m ?? null,
        check_out_remarks: remoteRow?.check_out_remarks ?? null,
        check_out_first_at: remoteRow?.check_out_first_at ?? null,
        check_out_update_count: Number(remoteRow?.check_out_update_count || 0),
        // An Out Time — given here or taken from the office machine — can be
        // given again today by an account allowed to (users.can_update_check_out).
        can_update_check_out: !!check_out_at && (await canUpdateCheckOut(req.user)),
        check_in_approval: remoteRow?.check_in_approval ?? null,
        check_out_approval: remoteRow?.check_out_approval ?? null,
        check_in_source: remoteRow?.check_in_at ? "remote" : office?.check_in_at ? "office" : null,
        check_out_source: remoteRow?.check_out_at ? "remote" : officeOut ? "office" : null
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The calling user's own attendance history (most recent first).
  app.get("/api/attendance/mine", authenticateToken, requireTimesheetAccess, async (req: any, res) => {
    try {
      // Timesheet shows the last three years (Month Wise can go back that far):
      // every day in that window, not just the newest 200 rows — a Head Office
      // person with a punch every working day had every month older than
      // about nine months show as Absent. ?from=YYYY-MM-DD goes further back.
      const asked = String(req.query.from || "");
      const since = /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : `${Number(todayInDhaka().slice(0, 4)) - 3}-01-01`;
      const rows = await queryDB("SELECT * FROM attendance WHERE user_id = ? AND attendance_date >= ? ORDER BY attendance_date DESC, id DESC", [req.user.id, since]);
      const projects = await queryDB("SELECT * FROM projects");
      const projectMap = new Map<number, any>(projects.map((p: any) => [p.id, p]));
      const withApprovals = await attachApprovalStatuses("attendance", rows);
      const mapped = withApprovals.map((r: any) => ({
        ...r,
        project_name: projectMap.get(r.project_id)?.project_name || null,
        // Out given at another Project than the In (several check-in Projects).
        check_out_project_name: r.check_out_project_id != null ? projectMap.get(r.check_out_project_id)?.project_name || null : null
      }));

      // Office Attendance (ZKTeco) fallback — Timesheet was showing a day as
      // Absent whenever there was no Remote (GPS) row for it, even when the
      // person had punched the office biometric device that day. Same
      // gap-filler pattern as /api/attendance/status and the admin reports:
      // only used to add a date that has NO Remote row at all, never to
      // override one that already exists.
      const datesWithRemote = new Set(mapped.map((r: any) => String(r.attendance_date).slice(0, 10)));
      const emp = await queryDB(
        "SELECT zk_device_pin FROM all_employees WHERE user_id = ? AND zk_device_pin IS NOT NULL LIMIT 1",
        [req.user.id]
      );
      if (emp.length > 0) {
        const officeRows = await queryDB(
          // Same single-punch guard as the other zk_attendance_logs queries —
          // a day with only one punch so far has no Out Time yet.
          `SELECT DATE(punch_time) AS attendance_date,
                  MIN(punch_time) AS check_in_at,
                  CASE WHEN COUNT(*) > 1 THEN MAX(punch_time) ELSE NULL END AS check_out_at,
                  MAX(punch_time) AS last_punch
           FROM zk_attendance_logs
           WHERE device_user_pin = ? AND punch_time >= ?
           GROUP BY DATE(punch_time)
           ORDER BY attendance_date DESC`,
          [emp[0].zk_device_pin, `${since} 00:00:00`]
        );
        const t = (v: any) => (v ? new Date(v).getTime() : NaN);
        // Office machine double punch: a punch within N minutes of the In isn't the Out.
        const punchGap = await loadPunchGap(queryDB);
        for (const o of officeRows) {
          const dateStr = String(o.attendance_date).slice(0, 10);
          if (datesWithRemote.has(dateStr)) {
            // GPS and office device the same day: the day is the earliest In
            // and the last punch after it (Timesheet takes the earliest In
            // and latest Out across a date's rows) — so the office row only
            // brings an earlier In and / or a later punch, nothing else.
            const ins = mapped.filter((r: any) => String(r.attendance_date).slice(0, 10) === dateStr && r.check_in_at).map((r: any) => t(r.check_in_at));
            const firstIn = ins.length ? Math.min(...ins) : NaN;
            const earlierIn = !(t(o.check_in_at) >= firstIn) ? o.check_in_at : null;
            const dayIn = earlierIn ? t(earlierIn) : firstIn;
            const laterPunch = [o.last_punch, o.check_in_at].find((p) => t(p) > dayIn && farEnoughFromIn(punchGap(dateStr), dayIn, p)) || null;
            if (!earlierIn && !laterPunch) continue;
            mapped.push({
              id: -Math.floor(new Date(`${dateStr}T00:00:00Z`).getTime() / 1000),
              user_id: req.user.id,
              project_id: 0,
              project_name: 'Office Attendance',
              attendance_date: dateStr,
              check_in_at: earlierIn,
              check_out_at: laterPunch
            });
            continue;
          }
          mapped.push({
            // Negative, date-derived id — keeps this synthetic row unique and
            // numeric like every real AttendanceRecord.id (real rows are
            // always positive auto-increment ids), and stable across
            // reloads (same date always yields the same id) so React's key
            // and the Correct Attendance modal keep working uneventfully.
            id: -Math.floor(new Date(`${dateStr}T00:00:00Z`).getTime() / 1000),
            user_id: req.user.id,
            project_id: 0,
            project_name: 'Office Attendance',
            attendance_date: dateStr,
            check_in_at: o.check_in_at,
            check_out_at: o.check_out_at && farEnoughFromIn(punchGap(dateStr), o.check_in_at, o.check_out_at) ? o.check_out_at : null
          });
        }
      }
      // Site Attendance (supervisor muster roll): a confirmed Present / Late
      // day with nothing else on it shows as present, like payroll counts it.
      const myEmp: any[] = (await queryDB("SELECT id FROM all_employees WHERE user_id = ? ORDER BY is_active DESC LIMIT 1", [req.user.id]).catch(() => [])) || [];
      if (myEmp.length) {
        const taken = new Set(mapped.map((r: any) => String(r.attendance_date).slice(0, 10)));
        for (const e of await loadSiteEntries(queryDB, "2000-01-01", "2999-12-31", Number(myEmp[0].id))) {
          const dateStr = String(e.attendance_date instanceof Date ? e.attendance_date.toLocaleDateString("en-CA") : e.attendance_date).slice(0, 10);
          if (taken.has(dateStr) || (e.status !== "present" && e.status !== "late")) continue;
          mapped.push({
            // Negative like the office rows, one less so the two never clash.
            id: -Math.floor(new Date(`${dateStr}T00:00:00Z`).getTime() / 1000) - 1,
            user_id: req.user.id,
            project_id: 0,
            project_name: 'Team Attendance',
            attendance_date: dateStr,
            check_in_at: e.in_time ? `${dateStr} ${String(e.in_time).slice(0, 5)}:00` : null,
            check_out_at: e.out_time ? `${dateStr} ${String(e.out_time).slice(0, 5)}:00` : null,
            check_in_remarks: e.remarks || null
          });
        }
      }
      mapped.sort((a: any, b: any) => String(b.attendance_date).localeCompare(String(a.attendance_date)));
      res.json(mapped);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Timesheet's calendar, worked out the way the Monthly Attendance Report
  // and payroll do it, so the three agree on every day:
  //   holidays   — this account's own Weekend / Holiday calendar (Head Office
  //                or Project site) with its Duty Roster laid over it (an
  //                Off day is a Weekend, a rostered shift on a holiday is a
  //                working day);
  //   joining_date — days before it are never Absent;
  //   site_leave_dates — Leave marked on a supervisor's team sheet.
  app.get("/api/attendance/my-calendar", authenticateToken, requireTimesheetAccess, async (req: any, res) => {
    try {
      const today = todayInDhaka();
      const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || "")) ? String(req.query.from) : `${Number(today.slice(0, 4)) - 3}-01-01`;
      const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || "")) ? String(req.query.to) : `${Number(today.slice(0, 4)) + 1}-12-31`;
      const emp: any = ((await queryDB("SELECT id, joining_date FROM all_employees WHERE user_id = ? ORDER BY is_active DESC LIMIT 1", [req.user.id]).catch(() => [])) || [])[0];
      const maps = await getHolidayMapsByGroup(queryDB, from, to);
      const group = (await getEmployeeBranchTypeMap(queryDB, Number(req.user.id))).get(Number(req.user.id)) || "head_office";
      let holidays: Map<string, any> = maps[group];
      const siteLeave: string[] = [];
      if (emp) {
        const roster = await loadRoster(queryDB, from, to, [Number(emp.id)]);
        holidays = roster.holidaysFor(Number(emp.id), holidays);
        for (const e of await loadSiteEntries(queryDB, from, to, Number(emp.id))) {
          if (e.status !== "leave") continue;
          const d = String(e.attendance_date instanceof Date ? e.attendance_date.toLocaleDateString("en-CA") : e.attendance_date).slice(0, 10);
          if (!holidays.get(d)) siteLeave.push(d);
        }
      }
      res.json({
        joining_date: emp?.joining_date ? (emp.joining_date instanceof Date ? emp.joining_date.toLocaleDateString("en-CA") : String(emp.joining_date).slice(0, 10)) : null,
        holidays: [...holidays.entries()].map(([d, h]: [string, any]) => ({ entry_date: d, day_type: h.day_type, title: h.title, roster_off: !!h.roster_off })),
        site_leave_dates: siteLeave
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  const MAX_ATTENDANCE_CORRECTION_FILE_BYTES = 5 * 1024 * 1024; // 5MB, matches bill_claims' cap

  // Timesheet -> click any date's row -> "Correct Attendance" modal. Submits a
  // request to manually set that day's In Time/Out Time (e.g. the day shows
  // Absent because the User forgot to Check In/Out) with an optional reason and
  // an optional attachment. Never writes to `attendance` directly — see
  // finalizeAttendanceCorrection. If no global Approval Chain is configured yet,
  // auto-processes immediately (same backward-compatible convention as
  // Bill Claims/POST /api/bill-claims); otherwise it stays 'pending'
  // until the LAST step of the chain approves it from the existing Admin Panel
  // -> Approvals queue — no separate review page needed.
  app.post("/api/attendance/corrections", authenticateToken, requireAttendanceAccess, async (req: any, res) => {
    try {
      const { project_id, attendance_date, check_in_at, check_out_at, remarks, file_base64, file_name, file_mimetype } = req.body || {};

      let projectId = Number(project_id);
      if (!attendance_date) return res.status(400).json({ error: "Date is required." });
      if (typeof remarks !== "string" || !remarks.trim()) return res.status(400).json({ error: "Write the reason." });
      // An account with its own check-in list (Module Access -> Remote
      // Attendance) can only correct a day at a Project on that list for that
      // date; with exactly one, that one is used whatever the client sent
      // (Timesheet's Correct Attendance drops its picker then). Never applies
      // to a Superadmin.
      const listed = await restrictedAttendanceProjects(queryDB, Number(req.user.id), req.user.role, String(attendance_date).slice(0, 10));
      if (listed) {
        if (listed.size === 1 && !listed.has(projectId)) projectId = [...listed][0];
        if (!listed.has(projectId)) {
          return res.status(403).json({ error: listed.size ? "You can only correct attendance at your own check-in projects for that day." : "You had no check-in project on that day." });
        }
      }
      if (!projectId) return res.status(400).json({ error: "Pick the Project for this day." });
      const today = todayInDhaka();
      if (String(attendance_date) > today) return res.status(400).json({ error: "Can't correct a future date." });
      // A day whose salary month is already processed / paid stays as it is.
      const closedMonth = await closedPayMonthFor(Number(req.user.id), String(attendance_date).slice(0, 10));
      if (closedMonth) return res.status(400).json({ error: closedPayMonthMessage(closedMonth), closed_month: closedMonth });
      if (!check_in_at && !check_out_at) return res.status(400).json({ error: "Enter an In Time or Out Time to correct." });
      // The In Time is on the day being corrected; the Out Time that day or,
      // for a night shift, the next morning — and never before the In Time
      // (the one sent, or the one already on record when only Out is sent).
      const DT = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;
      const ymd = String(attendance_date).slice(0, 10);
      const nextYmd = new Date(Date.parse(`${ymd}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
      for (const [v, label, days] of [[check_in_at, "In Time", [ymd]], [check_out_at, "Out Time", [ymd, nextYmd]]] as [any, string, string[]][]) {
        if (!v) continue;
        const m = DT.exec(String(v));
        if (!m || Number(m[2]) > 23 || Number(m[3]) > 59) return res.status(400).json({ error: `${label} is not a valid time.` });
        if (!days.includes(m[1])) return res.status(400).json({ error: `${label} must be on ${days.join(" or ")} (the day being corrected${days.length > 1 ? ", or the next morning for a night shift" : ""}).` });
      }
      const norm = (v: any) => (v ? String(v).replace("T", " ").padEnd(19, ":00").slice(0, 19) : "");
      let effIn = norm(check_in_at);
      let effOut = norm(check_out_at);
      if (!effIn || !effOut) {
        const rec = await queryDB(
          "SELECT DATE_FORMAT(check_in_at, '%Y-%m-%d %H:%i:%s') AS i, DATE_FORMAT(check_out_at, '%Y-%m-%d %H:%i:%s') AS o FROM attendance WHERE user_id = ? AND project_id = ? AND attendance_date = ? LIMIT 1",
          [req.user.id, projectId, ymd]
        );
        effIn = effIn || rec[0]?.i || "";
        effOut = effOut || rec[0]?.o || "";
      }
      if (effIn && effOut && effOut <= effIn) {
        return res.status(400).json({ error: "Out Time must be after In Time. For a night shift, the Out Time is on the next day." });
      }

      const projects = await queryDB("SELECT * FROM projects WHERE id = ?", [projectId]);
      if (projects.length === 0) return res.status(400).json({ error: "Project not found." });

      const pendingExisting = await queryDB(
        "SELECT id FROM attendance_corrections WHERE user_id = ? AND project_id = ? AND attendance_date = ? AND status = 'pending'",
        [req.user.id, projectId, attendance_date]
      );
      if (pendingExisting.length > 0) {
        return res.status(400).json({ error: "You already have a pending correction request for this date." });
      }

      const trimmedRemarks = typeof remarks === "string" ? remarks.trim().slice(0, 1000) || null : null;

      let fileBuffer: Buffer | null = null;
      if (file_base64 && typeof file_base64 === "string") {
        fileBuffer = Buffer.from(file_base64, "base64");
        if (fileBuffer.length > MAX_ATTENDANCE_CORRECTION_FILE_BYTES) {
          return res.status(400).json({ error: "Attachment must be 5MB or smaller." });
        }
      }

      const result = await queryDB(
        `INSERT INTO attendance_corrections
           (user_id, project_id, attendance_date, requested_check_in_at, requested_check_out_at, remarks, file_name, file_mimetype, file_data, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
        [
          req.user.id,
          projectId,
          attendance_date,
          check_in_at || null,
          check_out_at || null,
          trimmedRemarks,
          fileBuffer ? String(file_name || "attachment").slice(0, 255) : null,
          fileBuffer ? String(file_mimetype || "application/octet-stream") : null,
          fileBuffer
        ]
      );

      // Dynamic Approval Engine (Part 3) — Timesheet corrections are routed
      // through this Employee's assigned Template for request_type
      // 'timesheet' (falling back to that request_type's default, and to a
      // straight auto-approve if neither exists). This REPLACES the old
      // global-chain routing this endpoint used before — see the long
      // comment above createTemplateApprovalRequest().
      const { autoApproved } = await createTemplateApprovalRequest("timesheet", "attendance_correction", result.insertId, req.user.id);
      if (autoApproved) {
        try {
          await finalizeAttendanceCorrection(result.insertId, req.user.id, "Auto-approved (no Approval Template configured for Timesheet).");
        } catch (finalizeErr: any) {
          console.warn("⚠️ Could not auto-process attendance correction #" + result.insertId + ": " + finalizeErr.message);
        }
      } else {
        await notifyAttendanceCorrectionFirstApprovers(result.insertId);
      }

      res.status(201).json({ success: true, id: result.insertId });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to submit correction request" });
    }
  });

  // The calling user's own correction request history, most recent first —
  // lets Timesheet show a Pending/Rejected badge on the affected date's row
  // (an Approved one just shows up as that day's normal Present/In/Out Time,
  // since `attendance` itself was already updated).
  app.get("/api/attendance/corrections/mine", authenticateToken, requireTimesheetAccess, async (req: any, res) => {
    try {
      const rows = await queryDB(
        `SELECT id, user_id, project_id, attendance_date, requested_check_in_at, requested_check_out_at, remarks,
                file_name, file_mimetype, (file_data IS NOT NULL) AS has_file,
                status, admin_remarks, reviewed_by, reviewed_at, created_at
           FROM attendance_corrections WHERE user_id = ? ORDER BY id DESC`,
        [req.user.id]
      );
      const withApproval = await attachAttendanceCorrectionApproval(rows.map((r: any) => ({ ...r, has_file: !!r.has_file })));
      res.json(withApproval);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Download/preview the attachment on an Attendance Correction request — the
  // owner themself, or an Admin with the "attendance" or "approvals" module,
  // may fetch it.
  app.get("/api/attendance/corrections/:id/file", authenticateToken, async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM attendance_corrections WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Correction request not found" });
      const c = rows[0];
      const isOwner = Number(c.user_id) === Number(req.user.id);
      if (!isOwner) {
        if (req.user.role !== "superadmin") {
          if (req.user.role !== "admin") return res.status(403).json({ error: "Not authorized" });
          const modules = await getAdminModules(req.user.id);
          if (!modules.includes("attendance") && !modules.includes("timesheet_corrections") && !modules.includes("approvals")) return res.status(403).json({ error: "Not authorized" });
        }
      }
      if (!c.file_data) return res.status(404).json({ error: "No attachment on this request" });
      const buffer: Buffer = Buffer.isBuffer(c.file_data) ? c.file_data : Buffer.from(c.file_data);
      res.setHeader("Content-Type", c.file_mimetype || "application/octet-stream");
      res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(c.file_name || `attendance_correction_${c.id}`)}"`);
      res.send(buffer);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Legacy single-step Admin Approve/Reject on a Pending Attendance Correction —
  // only usable when NO Approval Chain is configured (in that case POST
  // /api/attendance/corrections already auto-processed the request immediately)
  // OR as a Superadmin override for a request that somehow has no Approval
  // Request tracking it. Once a chain exists, new requests route through POST
  // /api/approvals/:id/act instead — this route refuses to touch a request that
  // already has an Approval Request in flight, so the two paths can never
  // double-process the same request.
  app.post("/api/attendance/corrections/:id/decision", authenticateToken, requireAdmin, async (req: any, res: any, next: any) => {
    // Remote Attendance's module, or Timesheet Corrections' own (TimesheetCorrectionRoutes.ts).
    if (req.user.role === "superadmin") return next();
    const mods = await getAdminModules(req.user.id).catch(() => [] as string[]);
    if (mods.includes("attendance") || mods.includes("timesheet_corrections")) return next();
    return res.status(403).json({ error: "You don't have access to this section. Ask your Superadmin to grant it." });
  }, async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM attendance_corrections WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Correction request not found" });
      const c = rows[0];
      if (c.status !== "pending") return res.status(400).json({ error: "This request has already been reviewed." });
      // Nobody but a Superadmin decides their own correction.
      if (Number(c.user_id) === Number(req.user.id) && req.user.role !== "superadmin")
        return res.status(403).json({ error: "You can't approve or reject your own timesheet correction." });

      const existingRequest = await queryDB("SELECT id FROM approval_requests WHERE source_type = 'attendance_correction' AND source_id = ?", [
        c.id
      ]);
      if (existingRequest.length > 0) {
        return res.status(400).json({ error: "This request is going through the Approval Workflow — act on it from the Approvals tab instead." });
      }

      const { action, remarks } = req.body || {};
      const trimmedRemarks = typeof remarks === "string" ? remarks.trim().slice(0, 1000) : null;

      if (action === "reject") {
        if (!trimmedRemarks) return res.status(400).json({ error: "Please give a reason so the User understands why." });
        await rejectAttendanceCorrection(c.id, req.user.id, trimmedRemarks);
        return res.json({ success: true, status: "rejected" });
      }
      if (action !== "approve") return res.status(400).json({ error: "action must be 'approve' or 'reject'" });

      await finalizeAttendanceCorrection(c.id, req.user.id, trimmedRemarks);
      res.json({ success: true, status: "approved" });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to record the decision" });
    }
  });

  // System-wide attendance list for the Superadmin's (or a granted Admin's) Remote
  // Attendance tab — every User, every Project, filterable by project/user/date.
  app.get("/api/attendance", authenticateToken, requireAdmin, requireModule("attendance"), async (req: any, res) => {
    try {
      // ?page=&limit= : one page, filtered in SQL — { rows, total, page, limit }. (The unpaged
      // call below stops at the newest 1,000 records, so it can't show anything older.)
      const paged = req.query.limit !== undefined;
      let rows: any[];
      let pagedTotal = 0;
      let pageNo = 1;
      let pageLimit = 50;
      if (paged) {
        pageLimit = Math.min(200, Math.max(1, Math.floor(Number(req.query.limit)) || 50));
        pageNo = Math.max(1, Math.floor(Number(req.query.page)) || 1);
        const where: string[] = [];
        const params: any[] = [];
        if (req.query.project_id) {
          where.push("a.project_id = ?");
          params.push(Number(req.query.project_id));
        }
        if (req.query.user_id) {
          where.push("a.user_id = ?");
          params.push(Number(req.query.user_id));
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || ""))) {
          where.push("a.attendance_date >= ?");
          params.push(String(req.query.from));
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || ""))) {
          where.push("a.attendance_date <= ?");
          params.push(String(req.query.to));
        }
        const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
        const [totalRows, pageRows]: any[] = await Promise.all([
          queryDB(`SELECT COUNT(*) AS n FROM attendance a ${w}`, params),
          queryDB(`SELECT a.* FROM attendance a ${w} ORDER BY a.attendance_date DESC, a.id DESC LIMIT ? OFFSET ?`, [...params, pageLimit, (pageNo - 1) * pageLimit])
        ]);
        pagedTotal = Number(totalRows[0]?.n || 0);
        rows = pageRows;
      } else {
        rows = await queryDB("SELECT * FROM attendance");
      }
      const projects = await queryDB("SELECT * FROM projects");
      const users = await queryDB("SELECT id, name, email, role, created_at FROM users");
      const projectMap = new Map<number, any>(projects.map((p: any) => [p.id, p]));
      const userMap = new Map<number, any>(users.map((u: any) => [u.id, u]));

      const project_id = req.query.project_id ? Number(req.query.project_id) : null;
      const user_id = req.query.user_id ? Number(req.query.user_id) : null;
      const from = req.query.from ? String(req.query.from) : null;
      const to = req.query.to ? String(req.query.to) : null;

      const filtered = rows.filter((r: any) => {
        if (project_id && Number(r.project_id) !== project_id) return false;
        if (user_id && Number(r.user_id) !== user_id) return false;
        if (from && r.attendance_date < from) return false;
        if (to && r.attendance_date > to) return false;
        return true;
      });

      filtered.sort((a: any, b: any) => (a.attendance_date < b.attendance_date ? 1 : a.attendance_date > b.attendance_date ? -1 : b.id - a.id));

      const withApprovals = await attachApprovalStatuses("attendance", paged ? filtered : filtered.slice(0, 1000));
      // Head Office vs Project Side of the check-in site — the type of the
      // Branch linked to that Project (branches.project_id), if any.
      const branchTypeByProject = new Map<number, string>(
        (await queryDB("SELECT * FROM branches")).filter((b: any) => b.project_id).map((b: any) => [Number(b.project_id), b.branch_type])
      );
      const out = withApprovals.map((r: any) => {
        const proj = projectMap.get(r.project_id);
        const u = userMap.get(r.user_id);
        return {
          ...r,
          project_name: proj?.project_name || null,
          project_office_type: branchTypeByProject.get(Number(r.project_id)) || null,
          location_radius: proj?.location_radius ?? null,
          user_name: u?.name || null
        };
      });
      res.json(paged ? { rows: out, total: pagedTotal, page: pageNo, limit: pageLimit } : out);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Monthly Attendance Report — Month Wise (Admin Panel -> Monthly Attendance
  // Report). Gated by its own 'attendance_reports' module (separate from the
  // raw 'attendance' log module above) so a Superadmin can grant just this
  // summary report — to an Admin OR a plain User account — without exposing
  // the full check-in/out log. Reuses the same already-mocked SELECT * FROM
  // attendance / projects / users queries and does the day-by-day rollup in
  // JS, so no new mock-DB branches are needed.
  // Distinct Department list for the Monthly Attendance Report's Department
  // filter dropdown — gated by 'attendance_reports' (not 'employees' or the
  // newer 'departments' module), since this report module can be granted to
  // an account that has no access to the Employee Directory or Departments
  // tabs at all. Reads the plain-text `department` mirror column (kept in
  // sync with the structured Department by resolveEmployeeDepartment) rather
  // than the `departments` table itself, so this still works for any legacy
  // row that was never migrated onto a structured Department. Only
  // departments actually linked to a login account are useful here (a
  // Department with no linked User can never appear in the report anyway).
  app.get("/api/attendance/report/departments", authenticateToken, requireAdmin, requireModule("attendance_reports"), async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT DISTINCT department FROM all_employees WHERE user_id IS NOT NULL AND department IS NOT NULL AND department <> ''");
      let departments = rows.map((r: any) => r.department).sort((a: string, b: string) => a.localeCompare(b));

      // Department-wise scope (see the deps comment above) — a Superadmin, or
      // an Admin/User with no scope rows at all, keeps seeing every
      // Department exactly as before; a scoped account's filter dropdown
      // only ever offers the Department(s) they've actually been granted.
      if (req.user.role !== "superadmin") {
        const scope = await getAttendanceReportDeptScope(req.user.id);
        if (scope) {
          const allowed = new Set(scope);
          departments = departments.filter((d: string) => allowed.has(d));
        }
      }

      res.json(departments);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The Employee picker of the Monthly Attendance Report (Month Wise and Date
  // Wise): exactly the people the report itself counts — Users and Admins,
  // and a Superadmin whose login is linked to an Employee record — inside
  // the caller's Department scope. Its own list, not /api/users: that one
  // hides every Superadmin from a non-Superadmin (Users page rule) and needs
  // the Users module, so HR could not pick a Superadmin who is also an
  // employee, though their row was in the report. Same gate as the report.
  app.get("/api/attendance/report/people", authenticateToken, requireAdmin, requireModule("attendance_reports"), async (req: any, res) => {
    try {
      const users: any[] = await queryDB("SELECT id, name, email, role, COALESCE(is_blocked, 0) AS is_blocked FROM users");
      const emps: any[] = await queryDB("SELECT user_id, department, is_active, employee_id, designation FROM all_employees WHERE user_id IS NOT NULL");
      // One Employee record per login: the active one wins (as in the report).
      const byUser = new Map<number, any>();
      for (const e of emps) {
        const id = Number(e.user_id);
        const cur = byUser.get(id);
        if (!cur || (Number(cur.is_active) === 0 && Number(e.is_active) !== 0)) byUser.set(id, e);
      }
      const scope = req.user.role === "superadmin" ? null : await getAttendanceReportDeptScope(req.user.id);
      const out = users
        .filter((u) => u.role === "user" || u.role === "admin" || (u.role === "superadmin" && byUser.has(Number(u.id))))
        .map((u) => {
          const e = byUser.get(Number(u.id));
          return {
            id: Number(u.id),
            name: u.name,
            email: u.email,
            role: u.role,
            is_blocked: Number(u.is_blocked) ? 1 : 0,
            employee_active: !e || Number(e.is_active) !== 0,
            employee_code: e?.employee_id || null,
            designation: e?.designation || null,
            department: e?.department || null
          };
        })
        .filter((u) => !scope || scope.includes(u.department || ""))
        .sort((a, b) => String(a.name).localeCompare(String(b.name)));
      res.json(out);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The Monthly Attendance Report's numbers (one person per row, each day's
  // status) — shared by GET /api/attendance/report/monthly and the
  // Department Summary (PayrollRoutes.ts), so both count the same way.
  // `query`: year, month, project_id, user_id, department, status, limit,
  // page, slim. Throws an Error with statusCode 400/403 on bad input.
  // ---- Filters shared by the Monthly (Month Wise) and Date Wise reports ----
  // Several Departments / Projects / Branches can be picked at once (comma
  // separated: ?departments=A,B &project_ids=1,2 &branch_ids=3,4), and the
  // Branch type (Head Office / Project Side). The single ?department= and
  // ?project_id= still work. Empty = no filter on that.
  //   project_ids : attendance given at any of those Projects (as before for one);
  //   branch_ids  : people whose own Branch is one of those;
  //   branch_type : people whose Branch is of that type (no Branch = Head Office, so with
  //                 Head Office picked, people with no Branch stay in even when branch_ids lists the Branches).
  const listOf = (v: any) => String(v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  function reportFilters(query: any) {
    const departments = [...new Set([...listOf(query.departments), ...listOf(query.department)])];
    const projectIds = [...new Set([...listOf(query.project_ids), ...listOf(query.project_id)].map(Number).filter((n) => Number.isFinite(n) && n > 0))];
    const branchIds = [...new Set(listOf(query.branch_ids).map(Number).filter((n) => Number.isFinite(n) && n > 0))];
    const bt = String(query.branch_type || "");
    const branchType: "head_office" | "project_site" | null = bt === "head_office" || bt === "project_site" ? bt : null;
    return { departments, projectIds, branchIds, branchType };
  }
  // user id -> the Branch id and type of their Employee record (active one first).
  async function branchInfoByUser(): Promise<Map<number, { branchId: number | null; type: "head_office" | "project_site" }>> {
    const [emps, branches]: any[] = await Promise.all([
      queryDB("SELECT user_id, branch_id, is_active FROM all_employees WHERE user_id IS NOT NULL ORDER BY is_active ASC"),
      queryDB("SELECT id, branch_type FROM branches")
    ]);
    const typeOf = new Map<number, "head_office" | "project_site">((branches || []).map((b: any) => [Number(b.id), b.branch_type === "project_site" ? "project_site" : "head_office"]));
    const out = new Map<number, { branchId: number | null; type: "head_office" | "project_site" }>();
    // ORDER BY is_active ASC: a later (active) record overwrites an older inactive copy.
    for (const e of emps || []) {
      const bid = e.branch_id != null ? Number(e.branch_id) : null;
      out.set(Number(e.user_id), { branchId: bid, type: (bid != null && typeOf.get(bid)) || "head_office" });
    }
    return out;
  }

  const computeMonthlyReport = async (user: any, query: any): Promise<any> => {
    const year = Number(query.year);
    const month = Number(query.month); // 1-12
    if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
      throw Object.assign(new Error("A valid year and month (1-12) are required."), { statusCode: 400 });
    }
    const filt = reportFilters(query);
    const projectFilter = filt.projectIds.length > 0;
    const user_id = query.user_id ? Number(query.user_id) : null;
    // ?status=active|inactive : by the linked Employee record's status (no record counts as active); anything else = everyone.
    // Active employees unless "inactive" / "all" is asked for — someone who
    // has left no longer shows up in reports by default.
    const empStatus = String(query.status || "active");

    // Department-wise scope (see the deps comment above). null = unrestricted.
    // A department query param outside the caller's scope is rejected up
    // front (400) rather than silently returning an empty/wrong report —
    // this only ever fires for a scoped Admin/User deliberately typing
    // another Department into the request, since the UI's own dropdown
    // (GET /api/attendance/report/departments) already only offers
    // Departments they're allowed to see.
    const deptScope = user.role === "superadmin" ? null : await getAttendanceReportDeptScope(user.id);
    if (deptScope && filt.departments.some((d) => !deptScope.includes(d))) {
      throw Object.assign(new Error("You don't have access to this Department's Attendance Report."), { statusCode: 403 });
    }
    const branchInfo = filt.branchType || filt.branchIds.length ? await branchInfoByUser() : null;

    const monthStr = String(month).padStart(2, "0");
    const prefix = `${year}-${monthStr}`;
    const daysInMonth = new Date(year, month, 0).getDate();
    const monthStart = `${prefix}-01`;
    const todayStr = todayInDhaka();
    const monthEnd = `${prefix}-${String(daysInMonth).padStart(2, "0")}`;

    const [projects, users] = await Promise.all([
      queryDB("SELECT * FROM projects"),
      queryDB("SELECT id, name, email, role, created_at, COALESCE(is_blocked, 0) AS is_blocked FROM users")
    ]);
    const projectMap = new Map<number, any>(projects.map((p: any) => [p.id, p]));

    // Department comes from the Employee Directory row linked to this login
    // account (all_employees.user_id) — no department column of its own on
    // users, same lookup pattern GET /api/leave-balances uses. This is the
    // plain-text `department` mirror, kept in sync with the structured
    // Department (Admin Panel -> Departments) by resolveEmployeeDepartment,
    // so it stays correct whether that row was set via the Department
    // dropdown or (on an older row) never migrated off free text.
    const allEmployeesForDept = await queryDB("SELECT user_id, department, is_active, employee_id, designation FROM all_employees WHERE user_id IS NOT NULL");
    // Employee ID and Designation (the active record) for the grouped Month Wise view.
    const idByUserId = new Map<number, { code: string | null; designation: string | null }>();
    const departmentByUserId = new Map<number, string>();
    const inactiveUserIds = new Set<number>();
    // Logins that are a real employee (an Employee record is linked) — a
    // Superadmin who is one is in the report like everyone else; a
    // Superadmin login with no Employee record (a system account) isn't.
    const employeeUserIds = new Set<number>();
    // A login linked to more than one Employee record (an old copy left
    // inactive, e.g. after a merge) is active if any of them is — it used to
    // count as inactive and drop out, though Timesheet and leave showed it.
    // Its department is the active record's.
    const activeUserIds = new Set<number>();
    for (const e of allEmployeesForDept) if (e.user_id != null && Number(e.is_active) !== 0) activeUserIds.add(Number(e.user_id));
    for (const e of allEmployeesForDept) {
      if (e.user_id == null) continue;
      const id = Number(e.user_id);
      const live = Number(e.is_active) !== 0;
      employeeUserIds.add(id);
      if (e.department && (live || !activeUserIds.has(id))) departmentByUserId.set(id, e.department);
      if (live || !activeUserIds.has(id)) idByUserId.set(id, { code: e.employee_id || null, designation: e.designation || null });
      if (!live && !activeUserIds.has(id)) inactiveUserIds.add(id);
    }
    // A blocked login (Users -> Block) can't work: it counts like a left employee,
    // not under "Active" and not marked Absent.
    for (const u of users) if (Number(u.is_blocked)) inactiveUserIds.add(Number(u.id));
    const statusMatches = (id: number) =>
      empStatus === "active" ? !inactiveUserIds.has(Number(id)) : empStatus === "inactive" ? inactiveUserIds.has(Number(id)) : true;

    const filteredUsers = users.filter(
      (u: any) =>
        (u.role === "user" || u.role === "admin" || (u.role === "superadmin" && employeeUserIds.has(Number(u.id)))) &&
        (!user_id || u.id === user_id) &&
        (!filt.departments.length || filt.departments.includes(departmentByUserId.get(u.id) || "")) &&
        (!branchInfo || !filt.branchType || (branchInfo.get(Number(u.id))?.type || "head_office") === filt.branchType) &&
        (!branchInfo || !filt.branchIds.length || filt.branchIds.includes(Number(branchInfo.get(Number(u.id))?.branchId)) || (filt.branchType === "head_office" && branchInfo.get(Number(u.id))?.branchId == null)) &&
        statusMatches(u.id) &&
        // Department-wise scope, unfiltered-request case: `department` was
        // already validated to be within deptScope above when given, so
        // this only bites when the caller left the Department filter blank
        // (wants "all Departments") but is actually scoped to a subset —
        // narrow silently to their allowed Department(s) rather than
        // erroring, same as leaving any other filter blank means "don't
        // filter on this", not "you must pick one".
        (!deptScope || deptScope.includes(departmentByUserId.get(u.id) || ""))
    );
    // ?limit=&page= : one page of employees (by name), for the on-screen
    // grid — at ~1,500 staff the whole month was ~12 MB and every
    // person's 31 days were worked out on each open. Without limit (the
    // PDF export, the Admin Dashboard, the Assistant) it is everyone, as
    // before.
    // Department by department (no Department last), then by name — before the
    // page is cut, so a Department isn't spread over pages out of order.
    const deptKey = (u: any) => departmentByUserId.get(Number(u.id)) || "";
    filteredUsers.sort((a: any, b: any) => (!deptKey(a) !== !deptKey(b) ? (deptKey(a) ? -1 : 1) : deptKey(a).localeCompare(deptKey(b)) || String(a.name).localeCompare(String(b.name))));
    // How many people each Department has in the whole report (all pages).
    const deptCounts: Record<string, number> = {};
    for (const u of filteredUsers) {
      const k = deptKey(u) || "No department";
      deptCounts[k] = (deptCounts[k] || 0) + 1;
    }
    const limit = query.limit !== undefined ? Math.min(200, Math.max(1, Math.floor(Number(query.limit)) || 50)) : 0;
    const total = filteredUsers.length;
    const page = limit ? Math.min(Math.max(1, Math.floor(Number(query.page)) || 1), Math.max(1, Math.ceil(total / limit))) : 1;
    const relevantUsers = limit ? filteredUsers.slice((page - 1) * limit, page * limit) : filteredUsers;
    const pageUserIds = new Set<number>(relevantUsers.map((u: any) => Number(u.id)));

    // Only this month's rows (idx_attendance_date) — reading the whole
    // table every time made the report, and the Admin Dashboard that loads
    // it, slower every day. A page reads only its own people's rows.
    const pageIds = [...pageUserIds];
    const rows: any[] = limit
      ? pageIds.length
        ? ((await queryDB(
            `SELECT * FROM attendance WHERE attendance_date BETWEEN ? AND ? AND user_id IN (${pageIds.map(() => "?").join(",")})`,
            [monthStart, monthEnd, ...pageIds]
          )) || []).filter((r: any) => pageUserIds.has(Number(r.user_id)))
        : []
      : await queryDB("SELECT * FROM attendance WHERE attendance_date BETWEEN ? AND ?", [monthStart, monthEnd]);

    // Global Calendar (Admin Panel -> Holidays) — any date the Superadmin (or
    // whoever's been granted the "holidays" module) has marked Weekend or
    // Holiday here is excluded from absent_days below entirely, whether or
    // not the person actually checked in that day.
    // Head Office and Project-site Employees can each have their own
    // Weekend/Holiday calendar (Admin Panel -> Holidays) — both fetched
    // once up front, then picked per-user below via branchTypeByUserId
    // (all_employees.branch_id -> branches.branch_type), same "resolve
    // every user's own value once, look it up per-row" shape
    // departmentByUserId above already uses.
    const holidayMapsByGroup = await getHolidayMapsByGroup(queryDB, monthStart, monthEnd);
    const branchTypeByUserId = await getEmployeeBranchTypeMap(queryDB);

    const byUser = new Map<number, Map<string, any>>();
    for (const r of rows) {
      const dateStr = String(r.attendance_date).slice(0, 10);
      if (!dateStr.startsWith(prefix)) continue;
      if (projectFilter && !filt.projectIds.includes(Number(r.project_id))) continue;
      if (!byUser.has(r.user_id)) byUser.set(r.user_id, new Map());
      byUser.get(r.user_id)!.set(dateStr, r);
    }

    // Office Attendance (ZKTeco) fallback — used ONLY to fill in a day/user
    // that has NO Remote (GPS) attendance row at all. Remote Attendance above
    // is never touched or overridden by this; it's purely a gap-filler so a
    // user who skipped the GPS check-in but did punch the office biometric
    // device isn't wrongly counted Absent. Skipped entirely when filtering by
    // project_id, since Office Attendance has no project of its own.
    const officeByUserDate = new Map<string, any>();
    // Office machine double punch: a punch within N minutes of the In isn't the Out.
    const punchGap = await loadPunchGap(queryDB);
    if (!projectFilter) {
      const employees = await queryDB(
        "SELECT user_id, zk_device_pin FROM all_employees WHERE user_id IS NOT NULL AND zk_device_pin IS NOT NULL"
      );
      const pinByUserId = new Map<number, string>(
        employees.filter((e: any) => pageUserIds.has(Number(e.user_id))).map((e: any) => [e.user_id, e.zk_device_pin])
      );
      if (pinByUserId.size > 0) {
        const officeLogs = await queryDB(
          // Same single-punch guard — a day with exactly one punch (e.g.
          // today, before the person has punched Out) must report
          // check_out_at as NULL, not the same timestamp as check_in_at.
          `SELECT device_user_pin, DATE(punch_time) AS attendance_date,
                  MIN(punch_time) AS check_in_at,
                  CASE WHEN COUNT(*) > 1 THEN MAX(punch_time) ELSE NULL END AS check_out_at,
                  MAX(punch_time) AS last_punch
           FROM zk_attendance_logs
           WHERE punch_time >= ? AND punch_time < DATE_ADD(?, INTERVAL 1 DAY)
           GROUP BY device_user_pin, DATE(punch_time)`,
          [monthStart, monthEnd]
        );
        const officeByPinDate = new Map<string, any>();
        for (const o of officeLogs) {
          officeByPinDate.set(`${o.device_user_pin}|${String(o.attendance_date).slice(0, 10)}`, o);
        }
        for (const [userId, pin] of pinByUserId) {
          for (let d = 1; d <= daysInMonth; d++) {
            const dateStr = `${prefix}-${String(d).padStart(2, "0")}`;
            const o = officeByPinDate.get(`${pin}|${dateStr}`);
            if (o) officeByUserDate.set(`${userId}|${dateStr}`, o);
          }
        }
      }
    }

    // Joining Date per login — a day before someone joined is blank on the
    // report, never Absent (same as a day that hasn't happened yet).
    const joinRows = await queryDB("SELECT id, user_id, joining_date FROM all_employees WHERE user_id IS NOT NULL");
    const joiningDateByUserId = new Map<number, string>();
    const employeeIdByUserId = new Map<number, number>();
    for (const j of joinRows) {
      if (j.joining_date) joiningDateByUserId.set(Number(j.user_id), String(j.joining_date).slice(0, 10));
      employeeIdByUserId.set(Number(j.user_id), Number(j.id));
    }
    // Duty Roster: an Off day counts like a Weekend, a rostered shift on a
    // Weekend/Holiday is a working day.
    const roster = await loadRoster(queryDB, monthStart, monthEnd, [...employeeIdByUserId.values()]);

    // Site Attendance (supervisor muster roll, SiteAttendanceRoutes.ts) —
    // counted the way payroll counts it: a confirmed Present / Late entry is
    // a present day (its arrival time as the In) when nothing else shows the
    // person that day; a Leave entry is a leave day; never on a Weekend /
    // Holiday. Skipped when filtering by Project, like the office device.
    const siteByUserDate = new Map<string, any>();
    if (!projectFilter && pageUserIds.size) {
      const userIdByEmployeeId = new Map<number, number>();
      for (const [uid, eid] of employeeIdByUserId) if (pageUserIds.has(uid)) userIdByEmployeeId.set(eid, uid);
      if (userIdByEmployeeId.size) {
        for (const r of await loadSiteEntries(queryDB, monthStart, monthEnd)) {
          const uid = userIdByEmployeeId.get(Number(r.employee_id));
          if (!uid) continue;
          const dateStr = String(r.attendance_date instanceof Date ? r.attendance_date.toLocaleDateString("en-CA") : r.attendance_date).slice(0, 10);
          siteByUserDate.set(`${uid}|${dateStr}`, r);
        }
      }
    }

    // Leave: a working day on leave with no check-in is Leave, not Absent.
    // Approved leave is leave_type (what payroll and every other count use);
    // a Leave Application still waiting for approval (13 Dec 2026) is
    // leave_pending — shown as e.g. "C(P)", counted on its own
    // (leave_pending_days), never as Absent. An approved one wins a date
    // both cover. leave_half: the last day of a half-day application.
    const leaveByUserDate = new Map<string, string>();
    const pendingLeaveByUserDate = new Map<string, string>();
    const halfLeaveDates = new Set<string>();
    if (relevantUsers.length) {
      const leaveRows = await queryDB(
        `SELECT user_id, leave_type, start_date, end_date, status, is_half_day FROM leave_applications
          WHERE status IN ('approved', 'pending') AND start_date <= ? AND end_date >= ? AND user_id IN (${relevantUsers.map(() => "?").join(",")})`,
        [monthEnd, monthStart, ...relevantUsers.map((u: any) => u.id)]
      );
      for (const l of leaveRows) {
        const start = String(l.start_date instanceof Date ? l.start_date.toLocaleDateString("en-CA") : l.start_date).slice(0, 10);
        const end = String(l.end_date instanceof Date ? l.end_date.toLocaleDateString("en-CA") : l.end_date).slice(0, 10);
        const approved = l.status === "approved";
        for (let d = 1; d <= daysInMonth; d++) {
          const dateStr = `${prefix}-${String(d).padStart(2, "0")}`;
          if (dateStr < start || dateStr > end) continue;
          const k = `${l.user_id}|${dateStr}`;
          if (approved) leaveByUserDate.set(k, String(l.leave_type));
          else pendingLeaveByUserDate.set(k, String(l.leave_type));
          if (Number(l.is_half_day) && dateStr === end) halfLeaveDates.add(`${k}|${approved ? "a" : "p"}`);
        }
      }
    }

    const result = relevantUsers.map((u: any) => {
      const dayMap = byUser.get(u.id) || new Map<string, any>();
      const joiningDate = joiningDateByUserId.get(Number(u.id)) || null;
      const baseHolidays = holidayMapsByGroup[branchTypeByUserId.get(u.id) || "head_office"];
      const employeeId = employeeIdByUserId.get(Number(u.id));
      const holidayMap = employeeId ? roster.holidaysFor(employeeId, baseHolidays) : baseHolidays;
      let presentDays = 0;
      let completeDays = 0;
      let holidayDays = 0;
      let absentDays = 0;
      let leaveDays = 0;
      let leavePendingDays = 0;
      const days: any[] = [];
      for (let d = 1; d <= daysInMonth; d++) {
        const dateStr = `${prefix}-${String(d).padStart(2, "0")}`;
        // A day that hasn't happened yet, or came before this person
        // joined, is never Absent.
        const isFuture = dateStr > todayStr;
        const beforeJoining = !!joiningDate && dateStr < joiningDate;
        const rec: any = dayMap.get(dateStr);
        let hasIn = !!rec?.check_in_at;
        let hasOut = !!rec?.check_out_at;
        let checkInAt = rec?.check_in_at || null;
        let checkOutAt = rec?.check_out_at || null;
        let projectName = rec ? (projectMap.get(rec.project_id)?.project_name || null) : null;
        let source: "remote" | "office" | "site" | null = rec ? "remote" : null;
        // Remote (GPS) check-in/out remarks — Office (ZKTeco) punches carry
        // no remarks field at all, so this stays null on an office-sourced day.
        let checkInRemarks: string | null = rec?.check_in_remarks || null;
        let checkOutRemarks: string | null = rec?.check_out_remarks || null;

        // Office Attendance (ZKTeco) on the same day: the day's In is the
        // earliest of the GPS In and the first office punch, and its Out the
        // LAST punch after that In — a GPS Check Out or any office punch,
        // whichever came last. The same rule as the My Attendance card
        // (dayPicture). With no GPS row the office punches are the day.
        const office = officeByUserDate.get(`${u.id}|${dateStr}`);
        if (office) {
          const t = (v: any) => (v ? new Date(v).getTime() : NaN);
          if (!rec || !rec.check_in_at) {
            if (!hasIn) {
              const officeOut = office.check_out_at && farEnoughFromIn(punchGap(dateStr), office.check_in_at, office.check_out_at) ? office.check_out_at : null;
              hasIn = true;
              hasOut = !!officeOut;
              checkInAt = office.check_in_at;
              checkOutAt = officeOut;
              projectName = rec ? projectName : null;
              source = "office";
            }
          } else {
            if (t(office.check_in_at) < t(checkInAt)) {
              checkInAt = office.check_in_at;
              source = "office";
            }
            const inT = t(checkInAt);
            for (const p of [office.check_in_at, office.last_punch]) {
              if (t(p) > inT && farEnoughFromIn(punchGap(dateStr), checkInAt, p) && (!checkOutAt || t(p) > t(checkOutAt))) checkOutAt = p;
            }
            hasOut = !!checkOutAt;
          }
        }

        // Global Calendar (Weekend/Holiday) — a date set here counts toward
        // neither presentDays nor absent_days below, even when the person
        // didn't check in; it's not a normal working day at all.
        const holiday = holidayMap.get(dateStr);

        // Site Attendance (supervisor muster roll), as payroll counts it.
        const site = !holiday ? siteByUserDate.get(`${u.id}|${dateStr}`) : null;
        let siteLeave: string | null = null;
        if (site && !hasIn) {
          if ((site.status === "present" || site.status === "late") && site.in_time) {
            hasIn = true;
            checkInAt = `${dateStr} ${String(site.in_time).slice(0, 5)}:00`;
            checkOutAt = site.out_time ? `${dateStr} ${String(site.out_time).slice(0, 5)}:00` : null;
            hasOut = !!checkOutAt;
            projectName = null;
            source = "site";
            checkInRemarks = site.remarks || null;
          } else if (site.status === "present" || site.status === "late") {
            hasIn = true;
            projectName = null;
            source = "site";
          } else if (site.status === "leave") {
            siteLeave = "Leave (team sheet)";
          }
        }
        const leaveType = !holiday && !hasIn ? leaveByUserDate.get(`${u.id}|${dateStr}`) || siteLeave || null : null;
        const leavePending = !holiday && !hasIn && !leaveType ? pendingLeaveByUserDate.get(`${u.id}|${dateStr}`) || null : null;
        const leaveHalf = leaveType ? halfLeaveDates.has(`${u.id}|${dateStr}|a`) : leavePending ? halfLeaveDates.has(`${u.id}|${dateStr}|p`) : false;
        if (holiday) holidayDays++;
        else if (leaveType) leaveDays++;
        else if (leavePending) {
          if (!beforeJoining) leavePendingDays++;
        } else if (!hasIn && !isFuture && !beforeJoining) absentDays++;

        if (hasIn) presentDays++;
        if (hasIn && hasOut) completeDays++;
        days.push({
          date: dateStr,
          present: hasIn,
          check_in_at: checkInAt,
          check_out_at: checkOutAt,
          project_name: projectName,
          source,
          check_in_remarks: checkInRemarks,
          check_out_remarks: checkOutRemarks,
          day_type: holiday ? holiday.day_type : null,
          holiday_title: holiday ? holiday.title : null,
          future: isFuture,
          before_joining: beforeJoining,
          leave_type: leaveType,
          leave_pending: leavePending,
          leave_half: leaveHalf
        });
      }
      return {
        user_id: u.id,
        user_name: u.name,
        user_role: u.role,
        department: departmentByUserId.get(u.id) || null,
        employee_code: idByUserId.get(Number(u.id))?.code || null,
        designation: idByUserId.get(Number(u.id))?.designation || null,
        present_days: presentDays,
        complete_days: completeDays,
        holiday_days: holidayDays,
        absent_days: absentDays,
        leave_days: leaveDays,
        leave_pending_days: leavePendingDays,
        days
      };
    });

    // Department by department (people with no Department last), then by name.
    result.sort((a: any, b: any) => {
      if (!a.department !== !b.department) return a.department ? -1 : 1;
      return String(a.department || "").localeCompare(String(b.department || "")) || a.user_name.localeCompare(b.user_name);
    });
    // ?slim=dashboard : the Admin Dashboard only needs each day's Present / Absent totals
    // (worked out here, as day_counts) and today's + yesterday's full cell per person
    // (check-in / out times); every other day's cell is sent as null.
    if (String(query.slim || "") === "dashboard") {
      const todayStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
      const [ty, tm, td] = todayStr.split("-").map(Number);
      const keep = new Set<number>(ty === year && tm === month ? [td, td - 1] : []);
      const dayCounts = Array.from({ length: daysInMonth }, (_, i) => {
        let present = 0;
        let absent = 0;
        for (const u of result) {
          const d = u.days?.[i];
          if (!d) continue;
          if (d.present) present++;
          else if (!d.day_type && !d.leave_type && !d.leave_pending && !d.future && !d.before_joining) absent++;
        }
        return { day: i + 1, present, absent };
      });
      return {
        year,
        month,
        days_in_month: daysInMonth,
        day_counts: dayCounts,
        users: result.map((u: any) => ({ ...u, days: (u.days || []).map((d: any, i: number) => (keep.has(i + 1) ? d : null)) }))
      };
    }
    return { year, month, days_in_month: daysInMonth, users: result, dept_counts: deptCounts, ...(limit ? { total, page, limit } : {}) } as any;
  };

  app.get("/api/attendance/report/monthly", authenticateToken, requireAdmin, requireModule("attendance_reports"), async (req: any, res) => {
    try {
      const report: any = await computeMonthlyReport(req.user, req.query);
      // Each present day's Delay / Extreme delay ("late"), by payroll's late
      // rule (lateMarks.ts) — the In/Out Times grid and its PDF colour them.
      const users: any[] = report.users || [];
      if (users.length) {
        const prefix = `${report.year}-${String(report.month).padStart(2, "0")}`;
        const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
        const end = `${prefix}-${String(report.days_in_month).padStart(2, "0")}`;
        const marks = await lateMarksFor(users.map((u) => Number(u.user_id)), `${prefix}-01`, end < today ? end : today).catch(() => new Map());
        for (const u of users) {
          const m = marks.get(Number(u.user_id));
          let n = 0;
          for (const d of u.days || []) {
            const k = d.present ? m?.get(d.date) : undefined;
            if (k) {
              d.late = k;
              n++;
            }
          }
          u.delay_days = n;
        }
      }
      res.json(report);
    } catch (err: any) {
      res.status(Number.isInteger(err?.statusCode) ? err.statusCode : 500).json({ error: err.message });
    }
  });

  // Monthly Attendance Report — Date Wise (same 'attendance_reports' module):
  // one specific calendar day, split into who checked in/out that day vs. who
  // didn't (Present / Absent), across every User/Admin account.
  app.get("/api/attendance/report/daily", authenticateToken, requireAdmin, requireModule("attendance_reports"), async (req: any, res) => {
    try {
      const date = String(req.query.date || "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return res.status(400).json({ error: "A valid date (YYYY-MM-DD) is required." });
      }
      const filt = reportFilters(req.query);
      const projectFilter = filt.projectIds.length > 0;
      const user_id = req.query.user_id ? Number(req.query.user_id) : null;
      // ?status=active|inactive : by the linked Employee record's status (no record counts as active); anything else = everyone.
      const empStatus = String(req.query.status || "active");

      // Department-wise scope (see the deps comment above / the monthly
      // report route's own copy of this check). null = unrestricted.
      const deptScope = req.user.role === "superadmin" ? null : await getAttendanceReportDeptScope(req.user.id);
      if (deptScope && filt.departments.some((d) => !deptScope.includes(d))) {
        return res.status(403).json({ error: "You don't have access to this Department's Attendance Report." });
      }
      const branchInfo = filt.branchType || filt.branchIds.length ? await branchInfoByUser() : null;

      // Just this day's rows (idx_attendance_date), not the whole history;
      // still filtered by date below.
      const rows = await queryDB("SELECT * FROM attendance WHERE attendance_date = ?", [date]);
      const projects = await queryDB("SELECT * FROM projects");
      const users = await queryDB("SELECT id, name, email, role, created_at, COALESCE(is_blocked, 0) AS is_blocked FROM users");
      const projectMap = new Map<number, any>(projects.map((p: any) => [p.id, p]));

      // Same Employee Directory lookup GET /api/attendance/report/monthly and
      // GET /api/leave-balances use — department has no column of its own on users.
      const allEmployeesForDept = await queryDB("SELECT user_id, department, is_active FROM all_employees WHERE user_id IS NOT NULL");
      const departmentByUserId = new Map<number, string>();
      const inactiveUserIds = new Set<number>();
      // Superadmins who are employees count too (see the monthly report).
      const employeeUserIds = new Set<number>();
      // Two Employee records on one login: active if any is (monthly report).
      const activeUserIds = new Set<number>();
      for (const e of allEmployeesForDept) if (e.user_id != null && Number(e.is_active) !== 0) activeUserIds.add(Number(e.user_id));
      for (const e of allEmployeesForDept) {
        if (e.user_id == null) continue;
        const id = Number(e.user_id);
        const live = Number(e.is_active) !== 0;
        employeeUserIds.add(id);
        if (e.department && (live || !activeUserIds.has(id))) departmentByUserId.set(id, e.department);
        if (!live && !activeUserIds.has(id)) inactiveUserIds.add(id);
      }
      for (const u of users) if (Number(u.is_blocked)) inactiveUserIds.add(Number(u.id));
      const statusMatches = (id: number) =>
        empStatus === "active" ? !inactiveUserIds.has(Number(id)) : empStatus === "inactive" ? inactiveUserIds.has(Number(id)) : true;

      const dayRows = rows.filter(
        (r: any) => String(r.attendance_date).slice(0, 10) === date && (!projectFilter || filt.projectIds.includes(Number(r.project_id)))
      );
      const withApprovals = await attachApprovalStatuses("attendance", dayRows);
      const byUserId = new Map<number, any>(withApprovals.map((r: any) => [r.user_id, r]));

      const relevantUsers = users.filter(
        (u: any) =>
          (u.role === "user" || u.role === "admin" || (u.role === "superadmin" && employeeUserIds.has(Number(u.id)))) &&
          (!user_id || u.id === user_id) &&
          (!filt.departments.length || filt.departments.includes(departmentByUserId.get(u.id) || "")) &&
          (!branchInfo || !filt.branchType || (branchInfo.get(Number(u.id))?.type || "head_office") === filt.branchType) &&
          (!branchInfo || !filt.branchIds.length || filt.branchIds.includes(Number(branchInfo.get(Number(u.id))?.branchId)) || (filt.branchType === "head_office" && branchInfo.get(Number(u.id))?.branchId == null)) &&
          statusMatches(u.id) &&
          // Department-wise scope, unfiltered-request case — see the monthly
          // report route's identical comment above.
          (!deptScope || deptScope.includes(departmentByUserId.get(u.id) || ""))
      );

      // Office Attendance (ZKTeco) fallback — only for users with NO Remote (GPS)
      // row on this date. Remote Attendance rows above are never overridden.
      // Skipped when filtering by project_id, since Office Attendance has none.
      const officeByUserId = new Map<number, any>();
      // Office machine double punch: a punch within N minutes of the In isn't the Out.
      const dayGap = (await loadPunchGap(queryDB))(date);
      if (!projectFilter) {
        const officeRows = await queryDB(
          // Same single-punch guard — see the other zk_attendance_logs
          // queries above.
          `SELECT e.user_id, MIN(l.punch_time) AS check_in_at,
                  CASE WHEN COUNT(*) > 1 THEN MAX(l.punch_time) ELSE NULL END AS check_out_at,
                  MAX(l.punch_time) AS last_punch
           FROM zk_attendance_logs l
           JOIN all_employees e ON e.zk_device_pin = l.device_user_pin
           WHERE DATE(l.punch_time) = ? AND e.user_id IS NOT NULL
           GROUP BY e.user_id`,
          [date]
        );
        for (const o of officeRows) officeByUserId.set(o.user_id, o);
      }

      const present = relevantUsers
        .filter((u: any) => byUserId.has(u.id) || officeByUserId.has(u.id))
        .map((u: any) => {
          const r = byUserId.get(u.id);
          if (r) {
            const proj = projectMap.get(r.project_id);
            // Office punches the same day: earliest In, last punch after it
            // as the Out (same rule as the My Attendance card / monthly report).
            let inAt = r.check_in_at || null;
            let outAt = r.check_out_at || null;
            let src: "remote" | "office" = "remote";
            const o = officeByUserId.get(u.id);
            if (o && inAt) {
              const t = (v: any) => (v ? new Date(v).getTime() : NaN);
              if (t(o.check_in_at) < t(inAt)) {
                inAt = o.check_in_at;
                src = "office";
              }
              for (const p of [o.check_in_at, o.last_punch]) if (t(p) > t(inAt) && farEnoughFromIn(dayGap, inAt, p) && (!outAt || t(p) > t(outAt))) outAt = p;
            }
            return {
              user_id: u.id,
              user_name: u.name,
              department: departmentByUserId.get(u.id) || null,
              project_name: proj?.project_name || null,
              check_in_at: inAt,
              check_out_at: outAt,
              check_in_distance_m: r.check_in_distance_m ?? null,
              check_out_distance_m: r.check_out_distance_m ?? null,
              check_in_remarks: r.check_in_remarks || null,
              check_out_remarks: r.check_out_remarks || null,
              check_in_approval: r.check_in_approval || null,
              check_out_approval: r.check_out_approval || null,
              source: src
            };
          }
          const o = officeByUserId.get(u.id);
          return {
            user_id: u.id,
            user_name: u.name,
            department: departmentByUserId.get(u.id) || null,
            project_name: null,
            check_in_at: o.check_in_at || null,
            check_out_at: o.check_out_at && farEnoughFromIn(dayGap, o.check_in_at, o.check_out_at) ? o.check_out_at : null,
            check_in_distance_m: null,
            check_out_distance_m: null,
            check_in_remarks: null,
            check_out_remarks: null,
            check_in_approval: null,
            check_out_approval: null,
            source: "office"
          };
        });
      // Global Calendar (Admin Panel -> Holidays) — if this date is a
      // Weekend/Holiday for a given Employee's own group (Head Office vs
      // Project site — see branchTypeByUserId), they're not counted Absent
      // for it; they're just reported separately as on_holiday. Two
      // Employees can get a different answer for the exact same date.
      const holidayMapsByGroupToday = await getHolidayMapsByGroup(queryDB, date, date);
      const branchTypeByUserIdToday = await getEmployeeBranchTypeMap(queryDB);
      const empRowsToday: any[] = (await queryDB("SELECT id, user_id FROM all_employees WHERE user_id IS NOT NULL").catch(() => [])) || [];
      const employeeIdByUserIdToday = new Map<number, number>(empRowsToday.map((e: any) => [Number(e.user_id), Number(e.id)]));
      const rosterToday = await loadRoster(queryDB, date, date, [...employeeIdByUserIdToday.values()]);
      const isHolidayForUser = (userId: number) => {
        const base = holidayMapsByGroupToday[branchTypeByUserIdToday.get(userId) || "head_office"];
        const employeeId = employeeIdByUserIdToday.get(Number(userId));
        return !!(employeeId ? rosterToday.holidaysFor(employeeId, base) : base).get(date);
      };

      // Site Attendance (supervisor muster roll): a confirmed Present / Late
      // entry makes the day present for someone nothing else shows (as
      // payroll counts it); not on their Weekend / Holiday.
      if (!projectFilter) {
        const userIdByEmployeeId = new Map<number, number>([...employeeIdByUserIdToday].map(([uid, eid]) => [eid, uid]));
        const already = new Set(present.map((p: any) => p.user_id));
        const relevantIds = new Set(relevantUsers.map((u: any) => Number(u.id)));
        for (const e of await loadSiteEntries(queryDB, date, date)) {
          const uid = userIdByEmployeeId.get(Number(e.employee_id));
          if (!uid || already.has(uid) || !relevantIds.has(uid) || isHolidayForUser(uid)) continue;
          if (e.status !== "present" && e.status !== "late") continue;
          const u = relevantUsers.find((x: any) => Number(x.id) === uid);
          present.push({
            user_id: uid,
            user_name: u?.name || "",
            department: departmentByUserId.get(uid) || null,
            project_name: null,
            check_in_at: e.in_time ? `${date} ${String(e.in_time).slice(0, 5)}:00` : null,
            check_out_at: e.out_time ? `${date} ${String(e.out_time).slice(0, 5)}:00` : null,
            check_in_distance_m: null,
            check_out_distance_m: null,
            check_in_remarks: e.remarks || null,
            check_out_remarks: null,
            check_in_approval: null,
            check_out_approval: null,
            source: "site"
          } as any);
          already.add(uid);
        }
      }

      const presentIds = new Set(present.map((p: any) => p.user_id));
      // Who they are (Employee ID, Designation, Branch, Phone) and whether the
      // day is an approved leave, so the Absent list says more than a name.
      const detailByUser = new Map<number, any>();
      for (const e of ((await queryDB(
        `SELECT e.user_id, e.employee_id, e.designation, e.phone, COALESCE(NULLIF(TRIM(e.branch), ''), br.branch_name) AS branch
           FROM all_employees e LEFT JOIN branches br ON br.id = e.branch_id
          WHERE e.user_id IS NOT NULL ORDER BY e.is_active ASC`
      ).catch(() => [])) as any[])) detailByUser.set(Number(e.user_id), e);
      const leaveToday = new Map<number, string>();
      for (const l of ((await queryDB("SELECT user_id, leave_type FROM leave_applications WHERE status = 'approved' AND start_date <= ? AND end_date >= ?", [date, date]).catch(() => [])) as any[])) {
        leaveToday.set(Number(l.user_id), String(l.leave_type));
      }
      const absentOrHoliday = relevantUsers
        .filter((u: any) => !presentIds.has(u.id))
        .map((u: any) => {
          const d = detailByUser.get(Number(u.id));
          return {
            user_id: u.id,
            user_name: u.name,
            department: departmentByUserId.get(u.id) || null,
            employee_code: d?.employee_id || null,
            designation: d?.designation || null,
            branch: d?.branch || null,
            phone: d?.phone || null,
            leave_type: leaveToday.get(Number(u.id)) || null,
            on_holiday: isHolidayForUser(u.id)
          };
        });
      const absent = absentOrHoliday.filter((u: any) => !u.on_holiday).map(({ on_holiday, ...rest }: any) => rest);
      const onHoliday = absentOrHoliday.filter((u: any) => u.on_holiday).map(({ on_holiday, ...rest }: any) => rest);

      present.sort((a: any, b: any) => a.user_name.localeCompare(b.user_name));
      absent.sort((a: any, b: any) => a.user_name.localeCompare(b.user_name));
      onHoliday.sort((a: any, b: any) => a.user_name.localeCompare(b.user_name));

      // Top-level day_type/holiday_title — best-effort "is today special at
      // all" summary for the UI's tab label (see AdminPanel.tsx), not a
      // per-user truth (that's what the on_holiday array's own on_holiday
      // flag per row is for, now that Head Office and Project-site
      // Employees can each have a different answer for the same date).
      // Prefers whichever group actually has an entry for today.
      const holidayTodayEitherGroup =
        holidayMapsByGroupToday.head_office.get(date) || holidayMapsByGroupToday.project_site.get(date) || null;

      res.json({
        date,
        present,
        absent,
        on_holiday: onHoliday,
        day_type: holidayTodayEitherGroup?.day_type || null,
        holiday_title: holidayTodayEitherGroup?.title || null,
        total_users: relevantUsers.length
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/attendance/offsite/withdraw — the person takes back their own off-site In / Out
  // that still waits for approval (today's only), so what they give inside the circle counts.
  app.post("/api/attendance/offsite/withdraw", authenticateToken, requireAttendanceAccess, async (req: any, res) => {
    try {
      const day = await dutyDate(req.user, "view");
      const rows: any[] =
        (await queryDB(
          "SELECT id FROM attendance_corrections WHERE user_id = ? AND attendance_date = ? AND status = 'pending' AND (offsite_in = 1 OR offsite_out = 1)",
          [req.user.id, day]
        )) || [];
      if (!rows.length) return res.status(404).json({ error: "You have no off-site request waiting for today." });
      let n = 0;
      for (const r of rows) if (await closeOffsiteRequest(queryDB, createAlert, Number(r.id), "withdrawn")) n++;
      res.json({ success: true, withdrawn: n });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Every 10 minutes: waiting In-only off-site requests that an earlier valid In (office
  // machine punches arrive later than the phone) made pointless close themselves, so they
  // do not pile up with the approver. One process only under PM2 cluster mode (jobRunner.ts).
  async function sweepOffsite(): Promise<void> {
    try {
      const groups: any[] = await queryDB("SELECT g.id, (SELECT c.id FROM companies c WHERE c.group_id = g.id AND c.is_mother = 1 LIMIT 1) AS mother_id FROM company_groups g");
      if (!groups.length) {
        await reconcileOffsiteIn(queryDB, createAlert);
        return;
      }
      for (const g of groups) {
        await companyStore.run({ companyId: Number(g.mother_id || DEFAULT_COMPANY_ID), groupId: Number(g.id), wholeGroup: true }, () => reconcileOffsiteIn(queryDB, createAlert));
      }
    } catch (err: any) {
      console.warn("⚠️ Off-site In clean-up failed: " + err.message);
    }
  }
  if (runsBackgroundJobs()) {
    setTimeout(sweepOffsite, 60_000);
    setInterval(sweepOffsite, 10 * 60 * 1000);
  }

  return { computeMonthlyReport };
}
