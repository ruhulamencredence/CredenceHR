/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Sign-in routes (/api/auth/register, /api/auth/login, /api/auth/me), moved out of server.ts unchanged.
// The shared helpers they use are passed in by startServer().

import { isAppleMobile } from "./clientDevice";
import { checkInProjectsFor } from "./AttendanceProjects";
import { checkWorkspaceLogin } from "./CompanyRoutes";
import { sessionLifetimeSeconds } from "./SessionSecurity";
import { resolveCompanyContext } from "./CompanyRoutes";
import { workspaceStartCompany } from "./CompanyRoutes";
import { checkAppDevice } from "./DeviceRoutes";
import { APP_FLAG_KEYS, APP_OFF_MESSAGE, appAccessFor, appMaskStore } from "./AppAccess";
import { loginBlocked, recordLogin, trustedDeviceFor, trustedDeviceToken } from "./LoginGuard";
import { clientIp } from "./ActiveUsersRoutes";
import { freshAccountState, INACTIVE_MESSAGE } from "./AccountBlock";
import { activeCompanyId } from "./companyContext";
import { activeGroupId } from "./companyContext";
import { companyStore } from "./companyContext";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import { loginForEmployeeId } from "./EmployeeLoginId";

export interface RegisterAuthRoutesDeps {
  JWT_SECRET: any;
  authenticateToken: any;
  getAdminModules: any;
  getAllModulePermissionLayers: any;
  pepmEnabled: any;
  queryDB: any;
}

export function registerAuthRoutes(app: Express, deps: RegisterAuthRoutesDeps) {
  const { JWT_SECRET, authenticateToken, getAdminModules, getAllModulePermissionLayers, pepmEnabled, queryDB } = deps;
  // 1. Auth Routes
  // Public self-registration is disabled — only the Admin can create user accounts
  // (see POST /api/users below, Admin-only).
  app.post("/api/auth/register", async (req, res) => {
    res.status(403).json({ error: "Public registration is disabled. Please contact your Admin to get an account created." });
  });

  app.post("/api/auth/login", async (req, res) => {
    try {
      // "identifier" is either the Admin/Email-based login (email + password) or the
      // Project Name based login used by bulk-created users (Project Name, spaces
      // ignored, + password) — accept either in the same field. "email" is still
      // accepted for older frontend builds.
      const identifierRaw = req.body.identifier ?? req.body.email;
      const { password, latitude, longitude } = req.body;
      if (!identifierRaw || !password) {
        return res.status(400).json({ error: "Login ID and password are required" });
      }
      // Location is only required from the ANDROID APP build, not the web build —
      // AuthScreen.tsx only requests location and sets this flag when running as
      // a native Capacitor app (Capacitor.isNativePlatform()). A plain browser
      // login never sends it and is never asked to.
      const isAppClient = req.body.platform === "app";
      const hasValidCoords =
        typeof latitude === "number" && typeof longitude === "number" &&
        Number.isFinite(latitude) && Number.isFinite(longitude);
      if (isAppClient && !hasValidCoords) {
        return res.status(400).json({ error: "Location permission is required to sign in. Please allow location access and try again." });
      }
      const identifier = String(identifierRaw).trim();
      // Project Name login ignores spaces and case (matches how the username was
      // derived from the Project Name at bulk-creation time).
      const usernameCandidate = identifier.replace(/\s+/g, "").toLowerCase();

      let users = await queryDB(
        // username is also an employee's Login ID — their Employee ID (EmployeeLoginId.ts).
        "SELECT * FROM users WHERE email = ? OR username = ? OR username = ?",
        [identifier, usernameCandidate, identifier]
      );
      // A login whose username isn't the Employee ID: the Employee ID still signs in.
      if (!users.length) {
        const linked = await loginForEmployeeId(queryDB, identifier);
        if (linked) users = await queryDB("SELECT * FROM users WHERE id = ?", [linked]);
      }
      // Password guessing is stopped (LoginGuard.ts): 5 wrong tries lock the
      // account for 15 minutes, 30 from one address make it wait. Unknown
      // login IDs are counted the same way, so nothing tells them apart.
      const ip = clientIp(req);
      const knownId = users.length ? Number(users[0].id) : null;
      // A phone / browser this account signed in on before (LoginGuard.ts
      // trusted devices): only that device's own limit applies to it.
      const deviceId = users.length ? trustedDeviceFor(JWT_SECRET, req.body?.trusted_devices, users[0]) : null;
      const blocked = await loginBlocked(queryDB, ip, identifier, knownId, deviceId);
      if (blocked) return res.status(429).json({ error: blocked, code: "LOGIN_LOCKED" });
      if (users.length === 0) {
        await recordLogin(queryDB, ip, identifier, null, false);
        return res.status(400).json({ error: "Invalid login ID or password" });
      }

      const user = users[0];
      const validPassword = await bcrypt.compare(password, user.password_hash);
      if (!validPassword) {
        await recordLogin(queryDB, ip, identifier, knownId, false, deviceId);
        return res.status(400).json({ error: "Invalid login ID or password" });
      }
      await recordLogin(queryDB, ip, identifier, knownId, true, deviceId);
      // Refreshed on every sign-in (same device id), so a device in use stays trusted.
      await finishLogin(deps, req, res, user, { trusted_device: trustedDeviceToken(JWT_SECRET, Number(user.id), deviceId) });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Login failed" });
    }
  });

  app.get("/api/auth/me", authenticateToken, async (req: any, res) => {
    try {
      const users = await queryDB(
        "SELECT id, name, email, role, created_at, can_edit_delivery_date, can_job_edit, can_use_attendance, can_view_login_location, can_access_user_panel, can_manage_leave, can_view_movement_claims, can_view_bill_claims, can_use_tracking, can_view_budget_module, can_view_leave_summary, can_view_timesheet, can_view_leave_application, can_view_my_leave, can_use_calls, can_use_disappearing, can_send_chat_video, can_use_link_preview, can_translate_chat, can_mention_all_chat, can_use_chat_bubbles, can_select_chat_messages, can_view_chat_albums, can_use_chat_notify_options, can_report_chat_messages, can_use_chat_join_controls, can_use_chat_linked_groups, can_summarize_chat, can_transcribe_chat, can_use_chat_threads, can_view_chat_notices, can_use_chat_groups_filter, can_view_chat_communities, can_share_screen, can_use_call_extras, can_add_call_people, can_share_to_chat, can_use_chat_privacy, can_use_chat_notes, can_use_chat_auto_reply, can_send_chat_audio, can_use_chat_quick_replies, can_select_chats, can_export_chat, can_view_message_info, can_view_chat_calendar, can_manage_chat_calendar, can_send_site_photos, can_view_site_photos, can_manage_site_photos, can_view_asset_empties, can_manage_asset_empties, can_edit_chat_photos, can_set_chat_camera_ratio, can_message_group_members, can_schedule_chat_message, can_use_chat_approvals, can_send_chat_contact, can_send_chat_location, can_send_chat_poll, can_use_chat, can_use_mail, can_receive_material, can_return_dispatch, can_give_feedback, can_use_fingerprint, can_view_roster, can_view_my_ot, can_approve_team_ot, can_view_team_checkinout, can_take_break, can_save_ride_places, can_update_check_out, can_add_adhoc_approver, can_view_approval_history, can_view_extension_list, can_use_assistant_voice, can_sign_documents, can_view_payslip, can_request_items, can_email_reports, can_view_tasks, can_view_mobile_bill, can_view_service_book, can_view_loan_request, can_view_targets, can_use_ai_assistant, can_grant_module_access, attendance_project_id, is_onboarding, must_change_password, onboarding_expires_at FROM users WHERE id = ?",
        [req.user.id]
      );
      if (users.length === 0) return res.status(404).json({ error: "User not found" });
      const u = users[0];
      // Whether this login has its own Employee record — the Profile page
      // hides My Service Book for a Superadmin without one (nothing to show,
      // and "contact HR" makes no sense to them).
      const ownEmployee: any[] = await queryDB("SELECT id FROM all_employees WHERE user_id = ? LIMIT 1", [req.user.id]).catch(() => []);
      // Remote Attendance: the Projects this account may check in at today
      // (AttendanceProjects.ts). attendance_project_id stays the one Project
      // when there's exactly one, so screens that drop their picker for a
      // single Project keep working.
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date());
      const rule = await checkInProjectsFor(queryDB, Number(req.user.id), u.role, today).catch(() => ({ limited: false, byBranch: false, rows: [] as any[] }));
      const checkIn = rule.rows;
      const activeCheckIn = checkIn.filter((r: any) => r.active);
      res.json({
        ...u,
        has_employee: ownEmployee.length > 0,
        attendance_projects: activeCheckIn.map((r) => ({ id: r.project_id, name: r.project_name, valid_to: r.valid_to })),
        attendance_projects_limited: rule.limited,
        active_company_id: activeCompanyId(),
        pepm_enabled: pepmEnabled(activeGroupId()),
        is_onboarding: !!Number(u.is_onboarding || 0),
        must_change_password: !!Number(u.must_change_password || 0),
        onboarding_expires_at: Number(u.is_onboarding || 0) ? u.onboarding_expires_at ?? null : null,
        can_edit_delivery_date: u.can_edit_delivery_date === undefined ? true : !!Number(u.can_edit_delivery_date),
        can_job_edit: !!Number(u.can_job_edit) && pepmEnabled(activeGroupId()),
        can_use_attendance: u.role === "superadmin" ? true : !!Number(u.can_use_attendance),
        attendance_project_id: rule.limited && activeCheckIn.length === 1 ? activeCheckIn[0].project_id : null,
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
        can_view_tasks: u.role === "superadmin" ? true : !!Number(u.can_view_tasks),
        can_view_mobile_bill: u.role === "superadmin" ? true : !!Number(u.can_view_mobile_bill),
        can_view_service_book: u.role === "superadmin" ? true : !!Number(u.can_view_service_book),
        can_view_loan_request: u.role === "superadmin" ? true : !!Number(u.can_view_loan_request),
        can_view_targets: u.role === "superadmin" ? true : !!Number(u.can_view_targets),
        can_use_ai_assistant: u.role === "superadmin" ? true : Number(u.can_use_ai_assistant ?? 1) !== 0,
        can_view_leave_application: u.role === "superadmin" ? true : !!Number(u.can_view_leave_application),
        can_view_my_leave: u.role === "superadmin" ? true : !!Number(u.can_view_my_leave),
        can_grant_module_access: u.role === "admin" ? !!Number(u.can_grant_module_access) : false,
        module_permissions: (u.role === "admin" || u.role === "user") ? await getAdminModules(u.id) : [],
        module_permission_layers: (u.role === "admin" || u.role === "user") ? await getAllModulePermissionLayers(u.id) : {}
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}

// Everything after the password (or fingerprint) was accepted: workspace,
// block, onboarding expiry, the app's one-phone rule, the login location,
// the token and the account's permissions. Shared by /api/auth/login and the
// fingerprint sign-ins (FingerprintRoutes.ts) so both follow the same rules.
export async function finishLogin(deps: RegisterAuthRoutesDeps, req: any, res: any, user: any, extra: Record<string, any> = {}): Promise<void> {
  const { JWT_SECRET, getAdminModules, getAllModulePermissionLayers, pepmEnabled, queryDB } = deps;
  const { latitude, longitude } = req.body || {};
  const isAppClient = req.body?.platform === "app";
  const hasValidCoords = typeof latitude === "number" && typeof longitude === "number" && Number.isFinite(latitude) && Number.isFinite(longitude);
  if (isAppClient && !hasValidCoords) {
    return void res.status(400).json({ error: "Location permission is required to sign in. Please allow location access and try again." });
  }
  // Multi-company: the workspace typed before the login form must be this
  // account's own group (CompanyRoutes.ts). Older app builds send none.
  // The <address>/system sign-in page is for the system owner only.
  if (req.body.system && Number(user.is_platform_admin || 0) !== 1) {
    return void res.status(400).json({ error: "Invalid login ID or password" });
  }
  const workspaceProblem = await checkWorkspaceLogin(queryDB, req.body.system ? undefined : req.body.workspace, user);
  if (workspaceProblem) return void res.status(workspaceProblem.status).json({ error: workspaceProblem.error });
  // Admin Panel -> Users -> Block, or an approved Termination / Resignation.
  if (Number(user.is_blocked || 0) === 1 && user.role !== "superadmin") {
    return void res.status(403).json({ error: "This account has been blocked. Contact HR.", code: "ACCOUNT_BLOCKED" });
  }
  // The Employee record is inactive / separated: the login can't sign in
  // either, however the record was made inactive (AccountBlock.ts).
  if ((await freshAccountState(queryDB, Number(user.id))) === "inactive") {
    return void res.status(403).json({ error: INACTIVE_MESSAGE, code: "ACCOUNT_BLOCKED" });
  }
  // A new joiner's temporary login (OnboardingSelfServiceRoutes.ts) is open
  // until its expiry while the joiner hasn't submitted yet.
  const isOnboarding = Number(user.is_onboarding || 0) === 1;
  const onbExpired = isOnboarding
    ? Number((await queryDB("/*unscoped*/ SELECT (onboarding_expires_at IS NOT NULL AND onboarding_expires_at < NOW()) AS expired FROM users WHERE id = ?", [user.id]))[0]?.expired || 0) === 1
    : false;
  if (onbExpired) {
    return void res.status(403).json({ error: "Your onboarding login has expired. Contact HR.", code: "ONBOARDING_EXPIRED" });
  }

  // The app signs in on one phone per account unless a Superadmin allows
  // more (DeviceRoutes.ts). The website isn't limited.
  let deviceRowId: number | null = null;
  // Mobile App switched off for this account (Module Access, AppAccess.ts).
  if (isAppClient && !(await appAccessFor(queryDB, Number(user.id), 0)).canUse) {
    return void res.status(403).json({ error: APP_OFF_MESSAGE, code: "APP_ACCESS_OFF" });
  }
  if (isAppClient) {
    const device = await checkAppDevice(queryDB, user, req.body);
    if (!device.ok) {
      const refused = device as Extract<typeof device, { ok: false }>;
      return void res.status(refused.status).json({ error: refused.error, code: refused.code });
    }
    deviceRowId = (device as Extract<typeof device, { ok: true }>).deviceRowId || null;
  }

  // Store only the latest login's coordinates (overwrites any previous value).
  // Web logins don't send coordinates at all, so this is skipped for them —
  // a web login never clears out the last known app-login location.
  if (hasValidCoords) {
    try {
      await queryDB(
        "UPDATE users SET last_login_lat = ?, last_login_lng = ?, last_login_at = NOW() WHERE id = ?",
        [latitude, longitude, user.id]
      );
    } catch (locErr: any) {
      // Never fail the login itself over a location-save error.
      console.warn("⚠️ Could not save login location for user " + user.id + ": " + locErr.message);
    }
  }

  // The iPhone / iPad "Add to Home Screen" app says so at sign-in; it gets its
  // own, longer sign-in (Session security -> Home Screen). Only believed from
  // an iPhone / iPad browser (clientDevice.ts), never from a computer.
  const isPwaClient = !isAppClient && req.body?.platform === "pwa" && isAppleMobile(req);
  const token = jwt.sign(
    { id: user.id, email: user.email, username: user.username, role: user.role, name: user.name, cl: isAppClient ? "app" : isPwaClient ? "pwa" : "web", iat_ms: Date.now(), ...(deviceRowId ? { dev: deviceRowId } : {}), ...(isOnboarding ? { onb: 1 } : {}) },
    JWT_SECRET,
    // Admin Panel -> Active Users -> Session security (SessionSecurity.ts).
    { expiresIn: await sessionLifetimeSeconds(queryDB, isAppClient ? "app" : isPwaClient ? "pwa" : "web") }
  );
  // The account's default company — its Module Access below is that company's.
  // (The system owner signing in through another group's workspace starts inside it.)
  const startCompany = await workspaceStartCompany(queryDB, req.body.workspace, user).catch(() => undefined);
  const companyCtx = await resolveCompanyContext(queryDB, user, startCompany).catch(() => ({ companyId: 1, groupId: 1 }));

  // The app's narrower access, if any (AppAccess.ts): the switches and
  // modules below are the app's, not the website's.
  const appMask = isAppClient ? (await appAccessFor(queryDB, Number(user.id), companyCtx.companyId)).mask : null;
  if (appMask) {
    for (const k of APP_FLAG_KEYS) if (!appMask.flags.has(k === "can_view_my_leave" ? "can_view_leave_application" : k)) user[k] = 0;
  }

  res.json(await companyStore.run(companyCtx, () => appMaskStore.run(appMask, async () => ({
    token,
    ...extra,
    active_company_id: companyCtx.companyId,
    user: {
      id: user.id,
      pepm_enabled: pepmEnabled(companyCtx.groupId),
      name: user.name,
      email: user.email,
      username: user.username,
      role: user.role,
      // New joiner (temporary login): the app shows only My Onboarding.
      is_onboarding: isOnboarding,
      must_change_password: !!Number(user.must_change_password || 0),
      onboarding_expires_at: isOnboarding ? user.onboarding_expires_at ?? null : null,
      can_edit_delivery_date: user.can_edit_delivery_date === undefined ? true : !!Number(user.can_edit_delivery_date),
      can_job_edit: !!Number(user.can_job_edit) && pepmEnabled(companyCtx.groupId),
      // Superadmin-granted (or implicit for the Superadmin itself): shows the
      // Remote Attendance Check In/Out card on THIS account's own Dashboard.
      // OFF by default — separate from the "attendance" Admin Panel module,
      // which is about reviewing everyone else's records, not this account's
      // own check-in ability.
      can_use_attendance: user.role === "superadmin" ? true : !!Number(user.can_use_attendance),
      // Superadmin/Admin-granted (Admin Panel -> Users -> "Attend. Project"):
      // pins this account to exactly one Project for Remote Attendance.
      // Null/undefined for everyone unrestricted, and always null for
      // 'superadmin' (never assigned one).
      attendance_project_id: user.role === "superadmin" ? null : (user.attendance_project_id ?? null),
      // Superadmin-granted (or implicit for the Superadmin itself): lets THIS
      // account's APK send background location pings for Employee Tracking.
      // OFF by default — separate from the "tracking" Admin Panel module,
      // which is about VIEWING everyone's live location.
      can_use_tracking: user.role === "superadmin" ? true : !!Number(user.can_use_tracking),
      // A Superadmin always sees the "Last Login Location" column; a plain Admin
      // only if the Superadmin has explicitly granted it (can_view_login_location).
      can_view_login_location: user.role === "superadmin" ? true : !!Number(user.can_view_login_location),
      // Superadmin-granted: lets this Admin ALSO use the User Panel (mark
      // Attendance, submit Claims, enter Job/MPR data) alongside their Admin
      // Panel. Always false for a plain User (irrelevant — they only ever see
      // the User Panel) and for a Superadmin (routes to Admin Panel only).
      can_access_user_panel: user.role === "admin" ? !!Number(user.can_access_user_panel) : false,
      // Superadmin-granted (or implicit for the Superadmin itself): can this
      // account edit OTHER accounts' Leave balances on Self Service -> Leave
      // Management? Applies to both 'admin' and 'user' roles, unlike the
      // Admin-only grant above.
      can_manage_leave: user.role === "superadmin" ? true : !!Number(user.can_manage_leave),
      // Superadmin-granted (or implicit for the Superadmin itself): can this
      // account see/use the Check In/Out (GPS Check In/Out) and Conveyance
      // Bill Claim sections on its own User Panel at all? Applies to both
      // 'admin' and 'user' roles, same pattern as can_manage_leave above —
      // OFF (hidden) until the Superadmin explicitly grants it.
      can_view_movement_claims: user.role === "superadmin" ? true : !!Number(user.can_view_movement_claims),
      can_view_bill_claims: user.role === "superadmin" ? true : !!Number(user.can_view_bill_claims),
      // Superadmin-granted (or implicit for the Superadmin itself, and ON
      // by default for everyone else — see the ALTER TABLE): can this
      // account see/use "Select a Budget", "Jobs" and "Job Entry Details"
      // on its own User Panel at all? Applies to both 'admin' and 'user'
      // roles, same pattern as can_view_movement_claims above but ON
      // unless a Superadmin has explicitly turned it off.
      can_view_budget_module: user.role === "superadmin" ? true : user.can_view_budget_module === undefined ? true : !!Number(user.can_view_budget_module),
      // Admin/Superadmin-granted (or implicit for the Superadmin itself):
      // shows the Leave Summary card on THIS account's own Dashboard. OFF
      // by default — same toggle pattern as can_use_attendance above.
      can_view_leave_summary: user.role === "superadmin" ? true : !!Number(user.can_view_leave_summary),
      // Superadmin-granted (or implicit for the Superadmin itself): can this
      // account see/use Self Service -> Timesheet / Leave Application / My
      // Leave at all? Applies to both 'admin' and 'user' roles, OFF by
      // default — same pattern as can_view_movement_claims above.
      can_view_timesheet: user.role === "superadmin" ? true : !!Number(user.can_view_timesheet),
      can_use_calls: user.role === "superadmin" ? true : !!Number(user.can_use_calls),
      can_use_disappearing: user.role === "superadmin" ? true : !!Number(user.can_use_disappearing || 0),
      can_send_chat_video: user.role === "superadmin" ? true : !!Number(user.can_send_chat_video || 0),
      can_use_link_preview: user.role === "superadmin" ? true : !!Number(user.can_use_link_preview || 0),
      can_translate_chat: user.role === "superadmin" ? true : !!Number(user.can_translate_chat || 0),
      can_mention_all_chat: user.role === "superadmin" ? true : !!Number(user.can_mention_all_chat || 0),
      can_use_chat_bubbles: user.role === "superadmin" ? true : !!Number(user.can_use_chat_bubbles || 0),
      can_select_chat_messages: user.role === "superadmin" ? true : !!Number(user.can_select_chat_messages || 0),
      can_view_chat_albums: user.role === "superadmin" ? true : !!Number(user.can_view_chat_albums || 0),
      can_use_chat_notify_options: user.role === "superadmin" ? true : !!Number(user.can_use_chat_notify_options || 0),
      can_report_chat_messages: user.role === "superadmin" ? true : !!Number(user.can_report_chat_messages || 0),
      can_use_chat_join_controls: user.role === "superadmin" ? true : !!Number(user.can_use_chat_join_controls || 0),
      can_use_chat_linked_groups: user.role === "superadmin" ? true : !!Number(user.can_use_chat_linked_groups || 0),
      can_summarize_chat: user.role === "superadmin" ? true : !!Number(user.can_summarize_chat || 0),
      can_transcribe_chat: user.role === "superadmin" ? true : !!Number(user.can_transcribe_chat || 0),
      can_use_chat_threads: user.role === "superadmin" ? true : !!Number(user.can_use_chat_threads || 0),
      can_view_chat_notices: user.role === "superadmin" ? true : !!Number(user.can_view_chat_notices || 0),
      can_use_chat_groups_filter: user.role === "superadmin" ? true : !!Number(user.can_use_chat_groups_filter || 0),
      can_view_chat_communities: user.role === "superadmin" ? true : !!Number(user.can_view_chat_communities || 0),
      can_share_screen: user.role === "superadmin" ? true : !!Number(user.can_share_screen || 0),
      can_use_call_extras: user.role === "superadmin" ? true : !!Number(user.can_use_call_extras || 0),
      can_add_call_people: user.role === "superadmin" ? true : !!Number(user.can_add_call_people || 0),
      can_share_to_chat: user.role === "superadmin" ? true : !!Number(user.can_share_to_chat || 0),
      can_use_chat_privacy: user.role === "superadmin" ? true : !!Number(user.can_use_chat_privacy || 0),
      can_use_chat_notes: user.role === "superadmin" ? true : !!Number(user.can_use_chat_notes || 0),
      can_use_chat_auto_reply: user.role === "superadmin" ? true : !!Number(user.can_use_chat_auto_reply || 0),
      can_send_chat_audio: user.role === "superadmin" ? true : !!Number(user.can_send_chat_audio || 0),
      can_use_chat_quick_replies: user.role === "superadmin" ? true : !!Number(user.can_use_chat_quick_replies || 0),
      can_select_chats: user.role === "superadmin" ? true : !!Number(user.can_select_chats || 0),
      can_export_chat: user.role === "superadmin" ? true : !!Number(user.can_export_chat || 0),
      can_view_message_info: user.role === "superadmin" ? true : !!Number(user.can_view_message_info || 0),
      can_view_chat_calendar: user.role === "superadmin" ? true : !!Number(user.can_view_chat_calendar || 0),
      can_manage_chat_calendar: user.role === "superadmin" ? true : !!Number(user.can_manage_chat_calendar || 0),
      can_send_site_photos: user.role === "superadmin" ? true : !!Number(user.can_send_site_photos || 0),
      can_view_site_photos: user.role === "superadmin" ? true : !!Number(user.can_view_site_photos || 0),
      can_manage_site_photos: user.role === "superadmin" ? true : !!Number(user.can_manage_site_photos || 0),
      can_view_asset_empties: user.role === "superadmin" ? true : !!Number(user.can_view_asset_empties || 0),
      can_manage_asset_empties: user.role === "superadmin" ? true : !!Number(user.can_manage_asset_empties || 0),
      can_edit_chat_photos: user.role === "superadmin" ? true : !!Number(user.can_edit_chat_photos || 0),
      can_set_chat_camera_ratio: user.role === "superadmin" ? true : !!Number(user.can_set_chat_camera_ratio || 0),
      can_message_group_members: user.role === "superadmin" ? true : !!Number(user.can_message_group_members || 0),
      can_schedule_chat_message: user.role === "superadmin" ? true : !!Number(user.can_schedule_chat_message || 0),
      can_use_chat_approvals: user.role === "superadmin" ? true : !!Number(user.can_use_chat_approvals || 0),
      can_send_chat_contact: user.role === "superadmin" ? true : !!Number(user.can_send_chat_contact || 0),
      can_send_chat_location: user.role === "superadmin" ? true : !!Number(user.can_send_chat_location || 0),
      can_send_chat_poll: user.role === "superadmin" ? true : !!Number(user.can_send_chat_poll || 0),
      can_use_chat: user.role === "superadmin" ? true : Number(user.can_use_chat ?? 1) !== 0,
      can_use_mail: user.role === "superadmin" ? true : !!Number(user.can_use_mail),
      can_receive_material: user.role === "superadmin" ? true : !!Number(user.can_receive_material || 0),
      can_return_dispatch: user.role === "superadmin" ? true : !!Number(user.can_return_dispatch || 0),
      can_give_feedback: user.role === "superadmin" ? true : !!Number(user.can_give_feedback || 0),
      can_use_fingerprint: user.role === "superadmin" ? true : !!Number(user.can_use_fingerprint || 0),
      can_view_roster: user.role === "superadmin" ? true : !!Number(user.can_view_roster),
      can_view_my_ot: user.role === "superadmin" ? true : !!Number(user.can_view_my_ot || 0),
      can_approve_team_ot: user.role === "superadmin" ? true : !!Number(user.can_approve_team_ot || 0),
      can_view_team_checkinout: user.role === "superadmin" ? true : !!Number(user.can_view_team_checkinout || 0),
      can_take_break: user.role === "superadmin" ? true : !!Number(user.can_take_break),
      can_save_ride_places: user.role === "superadmin" ? true : !!Number(user.can_save_ride_places),
      can_update_check_out: user.role === "superadmin" ? true : !!Number(user.can_update_check_out),
      can_add_adhoc_approver: user.role === "superadmin" ? true : !!Number(user.can_add_adhoc_approver || 0),
      can_view_approval_history: user.role === "superadmin" ? true : !!Number(user.can_view_approval_history || 0),
      can_view_extension_list: user.role === "superadmin" ? true : !!Number(user.can_view_extension_list || 0),
      can_use_assistant_voice: user.role === "superadmin" ? true : !!Number(user.can_use_assistant_voice || 0),
      can_sign_documents: user.role === "superadmin" ? true : !!Number(user.can_sign_documents),
      can_view_payslip: user.role === "superadmin" ? true : !!Number(user.can_view_payslip),
      can_request_items: user.role === "superadmin" ? true : !!Number(user.can_request_items),
      can_email_reports: user.role === "superadmin" ? true : !!Number(user.can_email_reports),
      can_view_tasks: user.role === "superadmin" ? true : !!Number(user.can_view_tasks),
      can_view_mobile_bill: user.role === "superadmin" ? true : !!Number(user.can_view_mobile_bill),
      can_view_service_book: user.role === "superadmin" ? true : !!Number(user.can_view_service_book),
      can_view_loan_request: user.role === "superadmin" ? true : !!Number(user.can_view_loan_request),
      can_view_targets: user.role === "superadmin" ? true : !!Number(user.can_view_targets),
      can_use_ai_assistant: user.role === "superadmin" ? true : Number(user.can_use_ai_assistant ?? 1) !== 0,
      can_view_leave_application: user.role === "superadmin" ? true : !!Number(user.can_view_leave_application),
      can_view_my_leave: user.role === "superadmin" ? true : !!Number(user.can_view_my_leave),
      // Superadmin-granted, only ever meaningful for role='admin': can this
      // Admin ALSO set OTHER accounts' Module Access themselves (see the
      // ALTER TABLE above for the full explanation and its 'user'-target-only
      // restriction).
      can_grant_module_access: user.role === "admin" ? !!Number(user.can_grant_module_access) : false,
      // So the Admin Panel can show/hide tabs right after login, before any
      // other fetch. Empty for Users and for Superadmin (who has every module
      // implicitly, not through explicit grants).
      module_permissions: (user.role === "admin" || user.role === "user") ? await getAdminModules(user.id) : [],
      // Same reasoning, one level more granular — see PERMISSION_LAYER_MODULES.
      module_permission_layers: (user.role === "admin" || user.role === "user") ? await getAllModulePermissionLayers(user.id) : {}
    }
  }))));
}
