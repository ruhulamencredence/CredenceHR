// Load .env before any other module: imports run before this file's own
// code, so modules that read process.env when imported (WebSecurity,
// MailRoutes, AiAssistantRoutes, companyScope…) otherwise saw it empty.
import { validInFor } from "./OffsiteReconcile";
import "dotenv/config";
import express from "express";
import path from "path";
import fsSync from "fs";
import http from "http";
import compression from "compression";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mysql from "mysql2/promise";
import { createServer as createViteServer } from "vite";
import { syncAllZkDevices, syncZkDevice, startZkSyncSchedule, ensureZkSchema } from "./zkSync";
import { ensurePunchRuleSchema } from "./zkPunchRule";
import { ensureZkMachinesSchema, registerZkPushRoutes, checkZkMachinesOffline } from "./zkMachines";
import { autoLinkByEmployeeId, backfillEmployeeLoginIds } from "./EmployeeLoginId";
import { ensureRequisitionSchema, registerRequisitionRoutes } from "./RequisitionRoutes";
import { resolveMinLeadDays, addDaysToDateStr, DeliveryConditionType } from "./deliveryDateConditions";
import { registerProfileRoutes } from "./profileRoutes";
import { registerHolidayRoutes, ensureHolidayCalendarSchema } from "./holidayRoutes";
import { registerBootBatchRoutes } from "./BootBatchRoutes";
import { registerAlertRoutes, ensureAlertsSchema, createAlert, setAlertsIo, notifyRecordChanged, type AlertType } from "./Alerts";
import { registerUserManagementRoutes, ensureUserExtraColumns } from "./UserManagement";
import { ensureUserRecordsGuard } from "./UserRecordsGuard";
import { registerBillClaimRoutes, disburseConveyanceBill } from "./BillClaimRoutes";
import { registerLiveTrackingRoutes } from "./LiveTrackingRoutes";
import { registerDepartmentsAndBranchesRoutes } from "./DepartmentsAndBranches";
import { registerBranchToolsRoutes } from "./BranchTools";
import { registerAttendanceRoutes } from "./AttendanceRoutes";
import { registerApprovalRoutes } from "./ApprovalRoutes";
import { registerLeaveRoutes } from "./LeaveRoutes";
import { registerApkDownload } from "./AndroidApkRoute";
import { registerPayrollRoutes, ensurePayrollSchema, arrearForLateLeave, closedPayMonthFor, closedPayMonthMessage } from "./PayrollRoutes";
import { registerPayrollApprovalRoutes, ensurePayrollApprovalSchema, batchFor as payrollBatchFor } from "./PayrollApprovalRoutes";
import { registerPayrollItemsRoutes, ensurePayrollItemsSchema } from "./PayrollItemsRoutes";
import { registerTimesheetCorrectionRoutes } from "./TimesheetCorrectionRoutes";
import { registerBillClaimReportRoutes } from "./BillClaimReport";
import { registerPayrollRunDraftRoutes } from "./PayrollRunDrafts";
import { registerPayrollDaysReviewRoutes } from "./PayrollDaysReview";
import { registerAssetManagementRoutes, ensureAssetManagementSchema, logAssetRequisitionEvent } from "./AssetManagementRoutes";
import { registerVehicleManagementRoutes, ensureVehicleManagementSchema } from "./VehicleManagementRoutes";
import { registerEntriesRoutes } from "./EntriesRoutes";
import { registerMprEditLogRoutes, ensureMprEditLogSchema } from "./MprEditLogRoutes";
import { registerDebugRoutes } from "./DebugRoutes";
import { registerProjectRoutes } from "./ProjectRoutes";
import { registerAuthRoutes } from "./AuthRoutes";
import { ensureLoginGuardSchema } from "./LoginGuard";
import { maskDatabaseErrors, apiNotFoundAndErrors } from "./ApiErrors";
import { ensureFeedbackSchema, registerFeedbackRoutes } from "./FeedbackRoutes";
import { ensureChatReportSchema, registerChatReportRoutes } from "./ChatReportRoutes";
import { ensureChatStickerSchema, registerChatStickerRoutes } from "./ChatStickerRoutes";
import { ensureFingerprintSchema, registerFingerprintRoutes } from "./FingerprintRoutes";
import { ensureSchemaMigrations } from "./schemaMigrations";
import { renameConveyanceClaimToBillClaim } from "./billClaimRename";
import { registerBudgetImportRoutes } from "./BudgetImportRoutes";
import { registerMovementClaimRoutes } from "./MovementClaimRoutes";
import { registerOfficeAttendanceRoutes } from "./OfficeAttendanceRoutes";
import { registerEmployeeTrackingRoutes } from "./EmployeeTrackingRoutes";
import { registerNoticeRoutes } from "./NoticeRoutes";
import { registerEmployeeRoutes } from "./EmployeeRoutes";
import { registerEmployeeTransferRoutes, ensureEmployeeTransferSchema, applyDueEmployeeTransfers, recordEmployeeEditHistory } from "./EmployeeTransferRoutes";
import { registerAiAssistantRoutes } from "./AiAssistantRoutes";
import { registerAssistantSupportRoutes } from "./AssistantSupportRoutes";
import { registerAdminDashboardRoutes } from "./AdminDashboardRoutes";
import { registerSidebarCountRoutes } from "./SidebarCounts";
import { registerDeviceRoutes, ensureDeviceSchema, checkAppDevice, deviceStillAllowed } from "./DeviceRoutes";
import { startTrackingWakeJob } from "./TrackingWake";
import { appAccessFor, appMaskStore, maskRowsForApp, registerAppAccessRoutes } from "./AppAccess";
import { ensureAccountBlockSchema, accountState, registerAccountBlockRoutes, isSeparatedJobStatus, INACTIVE_MESSAGE } from "./AccountBlock";
import { registerProjectMergeRoutes } from "./ProjectMergeRoutes";
import { registerAccountMergeRoutes } from "./AccountMergeRoutes";
import { registerDesignationRoutes } from "./DesignationRoutes";
import { setApprovalReconcileHandler, requestApprovalReconcile } from "./approvalReconcile";
import { AsyncLocalStorage } from "async_hooks";
import { setSupervisorChangeEngine, type WaitingItem } from "./SupervisorChange";
import { registerOnboardingRoutes, onboardingPathAllowed, accountOnboarding } from "./OnboardingSelfServiceRoutes";
import { registerHrReminderRoutes } from "./HrRemindersRoutes";
import { registerActiveUsersRoutes, ensureActiveUsersSchema, touchSession } from "./ActiveUsersRoutes";
import { registerSessionSecurityRoutes, checkSession, sessionEndMessage } from "./SessionSecurity";
import { registerDataImportRoutes } from "./DataImportRoutes";
import { registerCallRoutes, setupCallSocket, callAccess } from "./CallRoutes";
import { setupGroupCallSocket } from "./GroupCallRoutes";
import { ensureMailSchema, registerMailRoutes } from "./MailRoutes";
import { ensureRosterSchema, registerRosterRoutes } from "./RosterRoutes";
import { ensureTrackingScheduleSchema, registerTrackingScheduleRoutes } from "./TrackingSchedule";
import { registerEmployeeHeadcountRoutes } from "./EmployeeHeadcount";
import { registerEmployeePhotoRoutes } from "./EmployeePhotos";
import { registerAppUpdatesRoutes } from "./AppUpdates";
import { registerMeetingCalendarRoutes } from "./MeetingCalendar";
import { registerSitePhotoRoutes } from "./SitePhotoRoutes";
import { registerSimInventoryRoutes } from "./SimInventory";
import { registerAttendanceAdminEditRoutes } from "./AttendanceAdminEdit";
import { ensureOvertimeSchema, registerOvertimeRoutes } from "./OvertimeRoutes";
import { ensureGuardSchema, registerGuardRoutes } from "./GuardRoutes";
import { ensureTeamTemplatesSchema, registerTeamTemplateRoutes, resolveTeamTemplate } from "./TeamApprovalTemplates";
import { ensureDepartmentTeamsSchema, registerDepartmentTeamsRoutes, resolveTeamSupervisor, resolveDepartmentHead, teamSkipsHead } from "./DepartmentTeams";
import { ensureTrackingScopeSchema } from "./TrackingScope";
import { ensureBreakSchema, registerBreakRoutes } from "./BreakRoutes";
import { ensureAttendanceProjectsSchema, registerAttendanceProjectRoutes } from "./AttendanceProjects";
import { ensurePasswordResetSchema, registerPasswordResetRoutes } from "./PasswordResetRoutes";
import { ensureBudgetNoticeSchema } from "./BudgetNoticeDraft";
import { ensureNoticeV2Schema } from "./NoticeRoutes";
import { ensureEmployeeRecordsGuard } from "./EmployeeRecordsGuard";
import { ensureMprDispatchSchema, registerMprDispatchRoutes } from "./MprDispatchRoutes";
import { ensurePepmTeamSchema } from "./PepmTeam";
import { registerApprovalDetailsRoutes } from "./ApprovalDetailsRoutes";
import { ensurePoImportSchema, registerPoImportRoutes } from "./PoImportRoutes";
import { ensureESignSchema, registerESignRoutes } from "./ESignRoutes";
import { ensurePayslipSchema, registerPayslipRoutes } from "./PayslipRoutes";
import { ensureReportEmailSchema, registerReportEmailRoutes } from "./ReportEmailRoutes";
import { registerWebPushRoutes, ensureWebPushSchema } from "./WebPushService";
import { sendPushToUserIds } from "./PushNotificationService";
import { clearEmployeeDirectoryCache, registerEmployeeDirectoryRoutes } from "./EmployeeDirectoryRoutes";
import { ensureExtensionSchema, registerExtensionRoutes } from "./ExtensionRoutes";
import { registerExitOffboardingRoutes, ensureExitOffboardingSchema } from "./ExitOffboardingRoutes";
import { registerPerformanceRoutes, ensurePerformanceSchema } from "./PerformanceRoutes";
import { registerRecruitmentRoutes, ensureRecruitmentSchema } from "./RecruitmentRoutes";
import { registerGrievanceRoutes, ensureGrievanceSchema } from "./GrievanceRoutes";
import { registerTaskRoutes, ensureTaskSchema } from "./TaskRoutes";
import { registerTargetRoutes } from "./TargetRoutes";
import { registerTrackingStayReportRoutes, wallMinutes } from "./TrackingStayReport";
import { registerMobileBillRoutes, ensureMobileBillSchema, finalizeMobileLimitRequest, rejectMobileLimitRequest } from "./MobileBillRoutes";
import { registerLoanPlanRoutes } from "./LoanPlan";
import { registerLoanRequestRoutes, ensureLoanRequestSchema, finalizeAdvanceRequest, rejectAdvanceRequest, recommendAdvanceRequest } from "./LoanRequestRoutes";
import { registerHROperationsRoutes, ensureHROperationsSchema, applyDueHrActions } from "./HROperationsRoutes";
import { registerEmployee360Routes, ensureEmployee360Schema } from "./HrOps360Routes";
import { registerEmployeeActivityRoutes } from "./EmployeeActivityRoutes";
import { registerMyTeamRoutes } from "./MyTeamRoutes";
import { registerChatDataRoutes } from "./ChatDataRoutes";
import { ensureUserAccessLogSchema, userAccessLogMiddleware } from "./UserAccessLog";
import { registerHrReportsRoutes, ensureHrReportsSchema } from "./HrOpsReportsRoutes";
import { registerHrQuickReportsRoutes, ensureHrQuickReportsSchema } from "./HrQuickReports";
import { payrollAmountGuard } from "./payrollAmountMask";
import { registerReportsInsightsRoutes } from "./ReportsInsightsRoutes";
import { registerInfoRequestRoutes, ensureInfoRequestsSchema } from "./HrOpsInfoRequestsRoutes";
import { registerSiteAttendanceRoutes, ensureSiteAttendanceSchema } from "./SiteAttendanceRoutes";
import { registerDataCleanupRoutes } from "./DataCleanupRoutes";
import { registerBillClaimPolicyRoutes, ensureBillClaimPolicySchema, loadPolicy as loadBillClaimPolicy } from "./BillClaimPolicy";
import { recordClaimHistory } from "./BillClaimHistory";
import { registerCompanyRoutes, ensureCompanySchema, resolveCompanyContext, checkWorkspaceLogin, workspaceStartCompany } from "./CompanyRoutes";
import { companyStore, activeCompanyId, activeGroupId, type CompanyContext } from "./companyContext";
import { scopeSql, scopeColumnsFor } from "./companyScope";
import { registerHRAnalyticsRoutes } from "./HRAnalyticsRoutes";
import { registerManagementDashboardRoutes } from "./ManagementDashboardRoutes";
import { registerDocumentVaultRoutes, ensureDocumentVaultSchema } from "./DocumentVaultRoutes";
import { registerErp360SsoRoutes } from "./Erp360SsoRoutes";
import { ensureErp360InboundSsoSchema, registerErp360InboundSsoRoutes } from "./Erp360InboundSsoRoutes";
import { ensureDeveloperOptionsSchema, registerDeveloperOptionsRoutes } from "./DeveloperOptionsRoutes";
import { registerServiceApiRoutes } from "./ServiceApiRoutes";
import { ensureWelcomeSlidesSchema, registerWelcomeSlidesRoutes } from "./WelcomeSlidesRoutes";
import { ensureMaterialConditionsSchema, registerMaterialConditionsRoutes } from "./MaterialConditionsRoutes";
import { Server as SocketIOServer } from "socket.io";
import { ensureChatSchema, registerChatRoutes, setupChatSocket } from "./ChatRoutes";
import { memoryDb, queryMemoryDb, EMPLOYEE_BOOL_FIELDS } from "./memoryDbFallback";
import { runsBackgroundJobs } from "./jobRunner";
import { resolveJwtSecret } from "./JwtSecret";
import { installWebSecurity, socketCorsOrigin } from "./WebSecurity";
import { getStartupMarker, setStartupMarker } from "./startupOnce";
import { createLeaveYearLedger } from "./leaveYearLedger";


// Never a key written in the code: a weak or missing JWT_SECRET is replaced
// by a random one kept in .jwt-secret (JwtSecret.ts).
const JWT_SECRET = resolveJwtSecret();
const PORT = Number(process.env.PORT) || 3000;

// Normalizes a MySQL DATE value (which mysql2 may return as a JS Date object or as a
// "YYYY-MM-DD" string depending on driver config) down to a plain "YYYY-MM-DD" string,
// so it always drops cleanly into an <input type="date"> value/min/max on the client.
// Today's calendar date in Asia/Dhaka, regardless of what timezone the server process
// itself is running in. `new Date().toISOString().split("T")[0]` would use the
// server's UTC date instead — since Bangladesh is UTC+6, that reads as YESTERDAY for
// the first 6 hours of every Bangladesh calendar day (00:00–05:59 BD = 18:00–23:59 UTC
// the previous day), which is exactly the kind of "date shown one day behind" bug this
// app has been chasing.
export function todayInDhaka(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === "year")!.value;
  const m = parts.find((p) => p.type === "month")!.value;
  const d = parts.find((p) => p.type === "day")!.value;
  return `${y}-${m}-${d}`;
}

function toDateOnlyString(value: any): string | null {
  if (value === null || value === undefined || value === "") return null;
  // Read local Y/M/D components rather than .toISOString() (which converts to UTC and
  // rolls a local-midnight Date back a calendar day for timezones ahead of UTC, e.g.
  // Bangladesh). With the pool's `dateStrings: true` this branch shouldn't normally be
  // hit for DB values, but it's kept safe as a fallback (e.g. in-memory DB fixtures).
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, "0");
    const d = String(value.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  const str = String(value);
  return str.length >= 10 ? str.slice(0, 10) : str;
}

// Great-circle distance in meters between two lat/lng points (Haversine formula).
// Used by Remote Attendance to check whether a User's check-in/out location falls
// inside a Project's location_radius circle around its location_lat/location_lng.
function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

// budget_items.req_qty (and the client's Requisitioned Qty input) are free-text
// strings imported straight from the Excel sheet — this pulls out just the leading
// numeric portion (e.g. "120.50 pcs" -> 120.5) so it can be compared/summed. Returns
// null if no usable number is found (an unbounded/unparseable Qty is never treated as
// "0 remaining" — it simply isn't capped).
function parseQtyNumber(value: any): number | null {
  if (value === null || value === undefined) return null;
  const match = String(value).replace(/,/g, "").match(/-?\d+(\.\d+)?/);
  if (!match) return null;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : null;
}

let dbPool: mysql.Pool | null = null;
// Socket.IO server, set once it starts (see httpServer below); used to tell
// open apps that a Notice was published.
let liveIo: SocketIOServer | null = null;
let isMySQLConnected = false;

// A brand-new, empty database (no `users` table): run schema.sql once, so a new
// installation only needs an empty database and the .env — every newer table
// and column is then added by ensureSchemaMigrations and the modules as usual.
async function bootstrapBaseSchema(pool: mysql.Pool) {
  const [rows]: any = await pool.query("SHOW TABLES LIKE 'users'");
  if (Array.isArray(rows) && rows.length) return;
  const candidates = [
    path.join(process.cwd(), "schema.sql"),
    path.join(path.dirname(process.argv[1] || ""), "schema.sql"),
    path.join(path.dirname(process.argv[1] || ""), "..", "schema.sql")
  ];
  const file = candidates.find((f) => fsSync.existsSync(f));
  if (!file) {
    console.warn("⚠️ The database is empty and schema.sql wasn't found next to the app — import it by hand (see schema.sql).");
    return;
  }
  const sql = fsSync
    .readFileSync(file, "utf8")
    .replace(/^\s*CREATE DATABASE[^;]*;/gim, "")
    .replace(/^\s*USE\s+[^;]*;/gim, "");
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "localhost",
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "mpr_tracker_db",
    port: Number(process.env.DB_PORT) || 3306,
    multipleStatements: true
  });
  try {
    await conn.query(`SET FOREIGN_KEY_CHECKS = 0;\n${sql}\nSET FOREIGN_KEY_CHECKS = 1;`);
    console.log(`✅ Empty database: created the base tables from ${path.basename(file)}.`);
  } finally {
    await conn.end().catch(() => undefined);
  }
}

async function initDB() {
  try {
    dbPool = mysql.createPool({
      host: process.env.DB_HOST || "localhost",
      user: process.env.DB_USER || "root",
      password: process.env.DB_PASSWORD || "",
      database: process.env.DB_NAME || "mpr_tracker_db",
      port: Number(process.env.DB_PORT) || 3306,
      waitForConnections: true,
      // The Dashboard alone fires off ~10 concurrent API calls on a single
      // app open (master data, entries, MPR usage, Attendance, Leave
      // Summary, Pending Approvals, Holiday Calendar, Notices, ...), each
      // needing its own connection for the length of its query. At the old
      // limit of 10, one person opening the app could already saturate the
      // whole pool; with queueLimit unbounded, every request after that
      // just waits its turn instead of failing outright — which is exactly
      // the "takes forever to reach the Dashboard" symptom. Raised well
      // above that single-user burst so concurrent opens don't queue behind
      // each other; MySQL's own default max_connections (151) has plenty of
      // headroom above this for the one app process using it. Each PM2
      // cluster worker (see ecosystem.config.cjs) gets its own pool of this
      // size, so once running with `instances` > 1 in production, raise
      // MySQL's max_connections to comfortably cover instances * 30, or
      // lower this per-worker limit to fit.
      connectionLimit: 30,
      queueLimit: 0,
      // Every distinct SQL run through execute() stays prepared on its
      // connection (mysql2's default keeps up to 16,000 per connection), and
      // MySQL allows only max_prepared_stmt_count (16,382 by default) across
      // ALL connections. With 4 PM2 workers x 30 connections that limit was
      // hit under load and queries failed ("Can't create more than
      // max_prepared_stmt_count statements"). 100 per connection keeps the
      // most-used statements fast (least-used ones are closed) and leaves
      // room for 5 workers: 5 x 30 x 100 = 15,000.
      maxPreparedStatements: 100,
      // Without this, mysql2 hands back DATE/DATETIME columns as JS Date objects built
      // from LOCAL midnight. Those then get flattened to a string either by our own
      // `.toISOString()` calls or implicitly by JSON.stringify (which also calls
      // toISOString() on any Date) — and toISOString() converts to UTC, which for a
      // timezone ahead of UTC (e.g. Bangladesh, UTC+6) rolls every DATE-only column
      // back by one calendar day. Returning them as plain "YYYY-MM-DD" strings instead
      // sidesteps timezone conversion entirely, which is what every date field in this
      // app (delivery_date_from/to, item_date, approved_date, site_sup_date, entry_date,
      // delivery_date, etc.) actually needs.
      dateStrings: true
    });

    const connection = await dbPool.getConnection();
    console.log(" Connected to MySQL Database successfully!");
    isMySQLConnected = true;
    connection.release();
    await bootstrapBaseSchema(dbPool);
    // Old "Conveyance claim" tables / keys -> Bill Claim, before anything
    // below creates the new names empty (billClaimRename.ts).
    await renameConveyanceClaimToBillClaim(dbPool);
    await ensureSchemaMigrations(dbPool, { EMPLOYEE_EXT_FIELD_DDL, getApprovalChain, queryDB });
    // Credence Mail tables (MailRoutes.ts).
    await ensureMailSchema(dbPool);
    await ensureMprEditLogSchema(dbPool);
    // Duty Roster tables (RosterRoutes.ts).
    await ensureRosterSchema(dbPool);
    await ensureTrackingScheduleSchema(dbPool);
    await ensureOvertimeSchema(dbPool);
    await ensureGuardSchema(dbPool);
    await ensureDepartmentTeamsSchema(dbPool);
    await ensureTeamTemplatesSchema(dbPool);
    // Employee Tracking: whom each account may see (TrackingScope.ts).
    await ensureTrackingScopeSchema(dbPool);
    // Break Time tables (BreakRoutes.ts).
    await ensureBreakSchema(dbPool);
    // Forgot password (PasswordResetRoutes.ts).
    await ensurePasswordResetSchema(dbPool);
    // Sign-in attempts, for stopping password guessing (LoginGuard.ts).
    await ensureLoginGuardSchema(dbPool);
    // User feedback about the app (FeedbackRoutes.ts).
    await ensureFeedbackSchema(dbPool);
    // Report a message to HR (ChatReportRoutes.ts).
    await ensureChatReportSchema(dbPool);
    await ensureChatStickerSchema(dbPool);
    // Settings & Administration -> Manage Extension change log (ExtensionRoutes.ts).
    await ensureExtensionSchema(dbPool);
    await ensureFingerprintSchema(dbPool);
    // 360 ERP -> CredenceHR sign-in: partner apps, one-time links, logs.
    await ensureErp360InboundSsoSchema(dbPool);
    await ensureDeveloperOptionsSchema(dbPool);
    // Welcome slides on an account's first sign-in (WelcomeSlidesRoutes.ts).
    await ensureWelcomeSlidesSchema(dbPool);
    await ensureMaterialConditionsSchema(dbPool);
    // Approval requests with no approver yet (rehomeAwaitingApprovals).
    await dbPool.query("ALTER TABLE approval_requests ADD COLUMN awaiting_approver TINYINT(1) NOT NULL DEFAULT 0").catch((err: any) => {
      if (err?.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ approval_requests.awaiting_approver: " + err.message);
    });
    // reconcilePendingApprovals: stuck_since — the request's current Layer has
    // nobody active on it (a Superadmin decides meanwhile); supervisor_pinned —
    // Layer 1 is an approver someone picked by hand (Emergency Requisition),
    // not "the employee's Supervisor", so a Supervisor change leaves it.
    for (const [col, def] of [["stuck_since", "DATETIME NULL"], ["supervisor_pinned", "TINYINT(1) NOT NULL DEFAULT 0"]]) {
      await dbPool.query(`ALTER TABLE approval_requests ADD COLUMN ${col} ${def}`).catch((err: any) => {
        if (err?.code !== "ER_DUP_FIELDNAME") console.warn(`⚠️ approval_requests.${col}: ` + err.message);
      });
    }
    // Budget import -> draft notice (BudgetNoticeDraft.ts).
    await ensureBudgetNoticeSchema(dbPool);
    // Notices: pictures / attachments, audience groups, schedule, reads.
    await ensureNoticeV2Schema(dbPool);
    // Measurement Sheet was taken out of the software: drop its table and the
    // module's saved permissions (no-ops once they are gone).
    for (const sql of [
      "DROP TABLE IF EXISTS measurement_sheets",
      "DELETE FROM admin_module_permission_layers WHERE module_key = 'measurement_sheet'",
      "DELETE FROM admin_module_permissions WHERE module_key = 'measurement_sheet'"
    ]) {
      await dbPool.query(sql).catch((err: any) => console.warn("⚠️ Measurement Sheet removal: " + err.message));
    }
    // PEPM -> Dispatch Material / Material Receive (MprDispatchRoutes.ts).
    await ensureMprDispatchSchema(dbPool);
    await ensurePoImportSchema(dbPool);
    // E-Signature on Document Vault documents (ESignRoutes.ts).
    await ensureESignSchema(dbPool);
    // Self Service -> My Payslip switch (PayslipRoutes.ts).
    await ensurePayslipSchema(dbPool);
    // "Email" next to every report's PDF button (ReportEmailRoutes.ts).
    await ensureReportEmailSchema(dbPool);
    await ensureZkSchema(dbPool);
    // Office machine double punch rule, from today on (zkPunchRule.ts).
    await ensurePunchRuleSchema(dbPool, todayInDhaka());
    // Several ZKTeco machines: office, LAN / internet push, own PIN numbers (zkMachines.ts).
    await ensureZkMachinesSchema(dbPool);
    // Remote Attendance: the Projects each account may check in at, with
    // From/To dates (AttendanceProjects.ts) — after users and projects.
    await ensureAttendanceProjectsSchema(dbPool);
    // Pay and service records keep their Employee from being deleted
    // (EmployeeRecordsGuard.ts) — after every table above exists.
    await ensureEmployeeRecordsGuard(dbPool);
    // …and a login's work (attendance, claims, leave…) outlives the login (UserRecordsGuard.ts).
    await ensureUserRecordsGuard(dbPool);
    // Service Book -> Login & Access log (UserAccessLog.ts).
    await ensureUserAccessLogSchema(queryDB);
    // Employee logins sign in with their Employee ID (EmployeeLoginId.ts).
    await backfillEmployeeLoginIds(queryDB);
    await autoLinkByEmployeeId(queryDB);
    // SIM & ID card requisitions (RequisitionRoutes.ts).
    await ensureRequisitionSchema(queryDB).catch((e: any) => console.warn("⚠️ Requisitions table: " + e.message));
    // PEPM Project teams: the per-Project Final Submit locks (PepmTeam.ts).
    await ensurePepmTeamSchema(queryDB).catch((e: any) => console.warn("⚠️ PEPM project locks: " + e.message));
    // Add New User: why a login isn't an Employee's (UserManagement.ts).
    await ensureUserExtraColumns(queryDB);
    // ZKTeco polling + daily pulls: one process only (jobRunner.ts).
    if (runsBackgroundJobs()) {
      startZkSyncSchedule(dbPool);
      // An attendance machine not heard from for an hour (07:00–21:00):
      // the Office Attendance people and the Superadmin hear it once.
      setInterval(() => {
        void checkZkMachinesOffline(dbPool, async (title, message) => {
          const to: any[] = await queryDB(
            "/*unscoped*/ SELECT id FROM users WHERE role = 'superadmin' OR id IN (SELECT user_id FROM admin_module_permissions WHERE module_key = 'office_attendance')"
          ).catch(() => []);
          for (const u of to) await createAlert(queryDB, { userId: Number(u.id), type: "zk_machine", title, message }).catch(() => {});
        }).catch(() => {});
      }, 10 * 60 * 1000);
    }
  } catch (err: any) {
    console.warn("⚠️ MySQL Connection failed (" + err.message + "). Falling back to in-memory storage for preview/testing. (To use MySQL, ensure XAMPP MySQL is running and .env is configured).");
    isMySQLConnected = false;
  }
}

// Every Admin Panel tab, gated per-Admin by the Superadmin. Kept as a single source
// of truth here and mirrored in src/types.ts (ADMIN_MODULES) for the UI.
const BILL_CLAIM_CATEGORIES = ["Transport", "Fuel", "Toll", "Parking", "Others"] as const;

// 'vehicle_maintainer' — deliberately separate from 'vehicle_management':
// grants ONLY the Vehicle Requisition bypass actions in
// VehicleManagementRoutes.ts (POST .../direct-book, PUT .../:id/direct-assign)
// so a Superadmin can hand this out to whoever actually keeps the vehicles
// running day-to-day without also giving them the full Admin Panel ->
// Vehicle Management tab (fleet CRUD, the Approval Workflow's own queue,
// etc.). See the two routes' own comments for what the bypass does.
const ADMIN_MODULE_KEYS = ["projects", "branches", "mprs", "imports", "reports", "users", "attendance", "timesheet_corrections", "attendance_reports", "leave_applications", "recycle", "editlog", "notices", "claims", "approvals", "bill_claim", "disbursement", "employees", "departments", "designations", "tracking", "office_attendance", "holidays", "payroll", "asset_management", "vehicle_management", "vehicle_maintainer", "exit_offboarding", "performance_management", "recruitment", "grievance_disciplinary", "hr_analytics", "management_dashboard", "data_import", "document_vault", "hr_operations", "admin_dashboard", "task_management", "mobile_bill", "target_reports", "mail_admin", "duty_roster", "break_time", "user_feedback", "chat_reports", "assistant_insights", "manage_extension", "developer_options"] as const;

// Granular per-module action layers — mirrors PermissionLayerKey/
// PERMISSION_LAYERS in src/types.ts (single source of truth is duplicated
// here, not imported, same convention as ADMIN_MODULE_KEYS/ADMIN_MODULES
// above — this file has no import of the frontend's types.ts).
const PERMISSION_LAYER_KEYS = ["read", "edit_add", "entry_upload", "delete_trash", "permanent_delete"] as const;
// Users: the generic layers plus "block_account" (Block / Unblock a login,
// AccountBlock.ts) and "password_requests" (Forgot password requests,
// PasswordResetRoutes.ts) — neither part of the no-saved-layers default.
// "merge_accounts" (explicit-only): Users -> Merge accounts (AccountMergeRoutes.ts).
// "app_updates" (explicit-only): Users -> App updates, with its reminder (AppUpdates.ts).
const USERS_LAYER_KEYS = [...PERMISSION_LAYER_KEYS, "block_account", "password_requests", "merge_accounts", "app_updates"] as const;
// Which modules currently enforce PERMISSION_LAYER_KEYS — mirrors
// PERMISSION_LAYER_MODULES in src/types.ts. Rolled out module by module.
const PERMISSION_LAYER_MODULES = ["editlog", "notices", "departments", "designations", "projects", "approvals", "users", "reports", "tracking", "payroll", "mobile_bill", "office_attendance", "bill_claim", "hr_operations", "exit_offboarding", "target_reports", "attendance_reports", "mail_admin", "duty_roster", "break_time", "user_feedback", "chat_reports", "document_vault", "employees", "recruitment", "data_import", "vehicle_management", "management_dashboard", "disbursement", "manage_extension", "developer_options"] as const;
// Employee Tracking's layers: "read" = the live map, history and status
// cards; "stay_report" = the Stay Report (TrackingStayReport.ts). Both are
// reading, so an account with Employee Tracking and no saved layers has both.
const TRACKING_LAYER_KEYS = ["read", "stay_report", "live", "tracking_schedule"] as const;
// What an account with the tracking module but no saved layers gets — Live
// Follow ("live") and Tracking Schedule are explicit-only, so they are left out.
const TRACKING_DEFAULT_LAYERS = ["read", "stay_report"] as const;
// Payroll's layers: "read" = the whole Payroll module as it was (runs,
// payslips, salary setup, late policy…); "salary_month" = changing the day
// a salary month starts (26 -> "26 to 25"). salary_month changes every
// payroll figure, so it is never part of the no-saved-layers default: only
// an account it is ticked for (and the Superadmin) can change it.
// "salary_hold" = holding / releasing one employee's salary for a month
// (kept out of disbursement until released) — also explicit-only.
// "hrd_review" = the HR Director checks a submitted month in the app (or HR
// records the signed paper copy) before it goes to the MD on paper;
// "audit_approve" = Audit checks a month after it is paid (optional, never
// blocks pay); "accounts_pay" = Accounts pays an approved month; "access_log" = Payroll ->
// Activity Log (who opened Payroll, what they looked at and did). All
// explicit-only (PayrollApprovalRoutes.ts).
// "salary_bulk_upload" (explicit-only): Payroll -> Salary Setup -> Bulk Upload
// and the Salary Structure kind of HR Data Import (DataImportRoutes.ts).
// "payroll_view" = View only: opens every Payroll page and report but can't
// change anything — for Audit and Accounts, so seeing the sheet they approve /
// pay doesn't also hand them HR's "read" (= run payroll, salaries, loans).
// "approval_sheet" = Payroll -> Approval -> Salary sheet: every employee's
// days, earnings, deductions and net for the month, on screen, for whoever
// checks it before approving / paying. Plain reading, so it is part of the
// no-saved-layers default ("read" + "approval_sheet").
// "month_compare" = Payroll -> Approval -> Month comparison: this month vs
// last month — totals, departments, who is new, who left and why each
// person's net changed. Plain reading too, so also in that default.
// "top_sheet" = Payroll -> Approval -> Top Sheet: the month's salary by
// Branch / site (Accounts' top sheet, with each site's own sheet), Excel /
// PDF. Plain reading too, so also in that default.
// "salary_amounts" = See salary amounts: without it every Payroll answer has
// its amounts shown as ***** and nothing in Payroll can be changed
// (payrollAmountMask.ts). Explicit-only — never part of the default below.
// "ot_rules" = Payroll -> OT Rules: how overtime is paid (rate, who approves,
// a designation's / person's own rate) and who gets OT (OvertimeRoutes.ts).
// Explicit-only.
// HR / Accounts split (explicit-only, never in the no-saved-layers default):
// "salary_adjust" = Salary Adjustment (Arrear / Recovery) add / change /
// cancel; "loans_manage" = Loans & Advances — new loan, plan, decide a
// request; "bonus_manage" = Bonus — stage one, or set it on a generated run;
// "payroll_calculate" = Run Payroll steps 3–5 (Adjustments, Preview &
// Calculate, Submit) on the month HR submitted (PayrollRunDrafts.ts). HR's
// "read" keeps steps 1–2 and only sees these.
const PAYROLL_LAYER_KEYS = ["read", "payroll_view", "salary_month", "salary_hold", "audit_approve", "accounts_pay", "access_log", "salary_bulk_upload", "approval_sheet", "month_compare", "top_sheet", "hrd_review", "salary_amounts", "ot_rules", "salary_adjust", "loans_manage", "bonus_manage", "payroll_calculate", "salary_setup", "md_approve"] as const;
// Mobile Bill's layers: "read" = the module as it was; "limit_history" =
// Reports -> Limit changes (who changed which SIM's limit, when). Both are
// reading, so an account with Mobile Bill and no saved layers has both.
// "sim_report" = SIM Inventory -> Employees (who holds which SIM, by
// department, as PDF / Excel): explicit-only.
const MOBILE_BILL_LAYER_KEYS = ["read", "limit_history", "sim_inventory", "sim_report"] as const;
const MOBILE_BILL_DEFAULT_LAYERS = ["read", "limit_history", "sim_inventory"] as const;
// Office Attendance: "read" = the module as it was; "link_pins" = Unlinked
// PINs — tie a device PIN that has punches to an Employee (edits the
// Employee record, so never part of the no-saved-layers default).
// "punch_rules" = change the office machine double punch rule (zkPunchRule.ts).
const OFFICE_ATTENDANCE_LAYER_KEYS = ["read", "link_pins", "punch_rules"] as const;
// Notices: who has read a notice (report, send again), sending it by
// email, and adding / removing animations in the shared Animation library
// (using one from it only needs the module) — all only when ticked
// (EXPLICIT_ONLY_LAYERS in src/types.ts).
// Notices: each operation its own layer (28 Nov 2026) — "read" is viewing;
// create / edit / publish / delete are explicit-only (no saved layers = view only).
const NOTICE_LAYER_KEYS = ["read", "notice_create", "notice_edit", "notice_publish", "notice_delete", "notice_read_report", "notice_email", "notice_animations"] as const;
// Bill Claim: "read" = the module as it was; "on_behalf" = file a
// Bill Claim for another employee (it goes through that
// employee's approval chain like their own would) — explicit-only.
// "rules_readers" = Bill Claim Policy -> Who has read the rules (and its
// reminder), a page of its own; reading, so on by default.
const BILL_CLAIM_LAYER_KEYS = ["read", "on_behalf", "rules_readers", "bill_edit", "bill_delete"] as const;
// Bill Disbursement: "read" = the Disbursement page (as before); "claim_report"
// = its Claim Report tab (BillClaimReport.ts), explicit-only.
const DISBURSEMENT_LAYER_KEYS = ["read", "claim_report"] as const;
// HR Operations: "read" = the module as it was; New Joiner Onboarding
// (OnboardingSelfServiceRoutes.ts) adds "onboarding_create" (open an
// application and its temporary login), "onboarding_review" (see, reject,
// cancel) and "onboarding_approve" (create the Employee). All three are
// explicit-only — the no-saved-layers default is "read" alone.
// "reminders_receive" (explicit-only too): HR reminders of probation,
// contract, document, retirement and increment dates (HrRemindersRoutes.ts).
const HR_OPS_LAYER_KEYS = ["read", "onboarding_create", "onboarding_review", "onboarding_approve", "reminders_receive", "requisitions", "quick_reports", "quick_ot", "hr_headcount", "hr_emp_export", "p360_access"] as const;
// Exit / Offboarding: "read" is the module as it always was; "exit_dues" is
// the dues an exiting Employee still has in other modules (assets, SIM,
// loans / advances, claims, rides) and adding them to the Full & Final
// Settlement. Explicit-only — the no-saved-layers default is "read" alone.
// "exit_clearance_setup" (explicit-only too): add / rename / reorder /
// remove the clearance departments every new exit is cleared by.
// "exit_sim_return" (explicit-only too): take the leaving person's SIM back
// into stock ("Not given") from the dues card, without the SIM module.
// "exit_asset_return" (explicit-only too): receive the leaving person's asset
// back from the same card, without the Asset Management module.
// "exit_report" = Exit / Offboarding -> Exit Report (every exit in a period, settled or not): plain reading, so the
// no-saved-layers default has it.
// "exit_last_day" (explicit-only too): change the last working day, and make
// people past it Inactive from Review (ExitLastDay.ts).
// "exit_job_base" (explicit-only too): the leaving person's Job Base on the
// Exit pages — filter, grouping before clearance, Exit Report column.
const EXIT_LAYER_KEYS = ["read", "exit_dues", "exit_sim_return", "exit_asset_return", "exit_job_base", "exit_pdf", "exit_clearance_setup", "exit_report", "exit_last_day"] as const;
// Target Reports (TargetRoutes.ts): "read" = the report; "target_export" =
// its Excel / PDF; "target_cancel" = cancel or close anyone's target. Both
// explicit-only — the no-saved-layers default is "read" alone.
const TARGET_LAYER_KEYS = ["read", "target_export", "target_cancel"] as const;
// Attendance Reports: "read" = the reports as they always were; "late_list"
// = who came late on a day, by name (the Assistant's "aj ke ke late").
// Explicit-only. "dept_summary" = Monthly Attendance Report -> Department
// Summary (present / absent / leave / delay / extreme delay per department,
// a day or a month): plain reading, so the no-saved-layers default is
// "read" + "dept_summary". "custom_report" = Monthly Attendance Report ->
// Custom Report (the Attendance Report Builder) — reading too, also default.
// "attendance_edit_log" = Attendance Reports -> Edit Log (every HR edit of
// someone's In / Out, and the switch that alerts the employee). Explicit-only.
const ATTENDANCE_REPORT_LAYER_KEYS = ["read", "late_list", "dept_summary", "custom_report", "attendance_edit", "attendance_edit_log"] as const;
// Mail Administration (MailRoutes.ts): "read" = the list of everyone's
// connected Credence Mail mailboxes; "mail_open" = open someone's mailbox
// (read only); "mail_password" = see a mailbox's saved password. Both
// explicit-only — the no-saved-layers default is "read" alone. Every open and
// every password shown is written to mail_admin_log.
// "mail_settings" = turn internal delivery (mail between our own mailboxes
// stays inside CredenceHR) on / off and set which domains are ours.
// "mail_groups" = add / change / remove central mail groups (everyone with
// "read" sees them). Explicit-only as well.
// "mail_signature" = set the Website / Facebook / LinkedIn links every Credence design signature carries. Explicit-only.
const MAIL_ADMIN_LAYER_KEYS = ["read", "mail_open", "mail_password", "mail_settings", "mail_groups", "mail_signature"] as const;
// Duty Roster (RosterRoutes.ts): "read" = see shifts and the roster;
// "roster_manage" = add / edit shifts and set who works which shift when.
// Explicit-only — the no-saved-layers default is "read" alone.
// "ot_approve" = OT Approval: approve / trim / reject overtime as the Roster
// manager (and as a Team Supervisor). "guard_posts" = guard posts, filling a
// month from a pattern, relief (GuardRoutes.ts). Both explicit-only.
const DUTY_ROSTER_LAYER_KEYS = ["read", "roster_manage", "ot_approve", "guard_posts"] as const;
// Break Time (BreakRoutes.ts): "read" = the report and who is on a break now;
// "break_manage" = change the break rules and end a forgotten break.
// Explicit-only — the no-saved-layers default is "read" alone.
const BREAK_LAYER_KEYS = ["read", "break_manage"] as const;
// User Feedback: "feedback_resolve" = mark a piece of feedback Done / Pending again.
const FEEDBACK_LAYER_KEYS = ["read", "feedback_resolve"] as const;
// Chat Reports: "report_resolve" = close / dismiss / reopen a reported message, "manage_stickers" = the Stickers tab
// (add a Chat sticker, turn one on / off). Both explicit only.
const CHAT_REPORT_LAYER_KEYS = ["read", "report_resolve", "manage_stickers"] as const;
// Management Dashboard: one layer per part of the page, so an account sees
// only the parts it is given (ManagementDashboardRoutes.ts leaves the rest
// out of the reply). "md_money" (Salary cost, Money out) is explicit-only;
// an account with the module and no saved layers gets every other part.
const MANAGEMENT_DASHBOARD_LAYER_KEYS = ["md_people", "md_attendance", "md_money", "md_approvals", "md_projects", "md_recruitment", "md_fleet", "md_calendar"] as const;
const MANAGEMENT_DASHBOARD_DEFAULT_LAYERS = MANAGEMENT_DASHBOARD_LAYER_KEYS.filter((k) => k !== "md_money");
// Recruitment (ATS, RecruitmentRoutes.ts): "read" = everything the module did
// before; "email_candidates" = email a candidate about their interview (set,
// moved, cancelled), an offer or a regret; "edit_candidates" = correct a
// candidate's name / email / phone / source (and an open onboarding's copy).
// Both explicit-only.
const RECRUITMENT_LAYER_KEYS = ["read", "email_candidates", "edit_candidates"] as const;
// Vehicle Management: "read" = the module as it was (requests, inventory,
// drivers list); "manage_drivers" = add / change / remove drivers;
// "manage_vehicles" = edit / delete a vehicle (VehicleManagementRoutes.ts).
// Explicit-only — the no-saved-layers default is "read" alone.
// "pickups" = Vehicle Management -> Pick-ups (see and give cars to drop & pick up rides);
// "trip_report" = the Drop & pick up report. Both explicit-only.
const VEHICLE_LAYER_KEYS = ["read", "manage_drivers", "manage_vehicles", "pickups", "trip_report"] as const;
// Employees: "read" = everything the module did before; "employee_delete" =
// delete an Employee record (only one with no pay / service records,
// EmployeeRecordsGuard.ts). Explicit-only.
// "emp_photos" = Photos (who has no profile photo), "emp_photo_remind" = ask
// them for one (EmployeePhotos.ts). Both explicit-only.
// "emp_sim_pick" = Contact No. offers the SIMs in stock. Explicit-only.
const EMPLOYEE_LAYER_KEYS = ["read", "employee_delete", "emp_headcount", "emp_export", "emp_photos", "emp_photo_remind", "emp_sim_pick"] as const;
// Document Vault: "read" = everything it did before (upload, view, send a
// document for its own employee's signature); "sign_request" = ask anyone
// else / several people in order to sign (ESignRoutes.ts). Explicit-only.
// "esign_settings" = turn OTP / read-to-the-end on or off (explicit-only too).
const DOCUMENT_VAULT_LAYER_KEYS = ["read", "sign_request", "esign_settings"] as const;
// PEPM Reports uses four of them: Read Only, Edit, Delete/Trash, Permanent Delete
// — plus its own "Budget Submission Status" (the second report on that page),
// which, like Permanent Delete, is never part of the no-saved-rows default:
// only an account it's explicitly ticked for can open it. "dispatch_material"
// (Purchase sending material against MPR rows, MprDispatchRoutes.ts) is the
// third report on that page — explicit-only as well. With it alone an account
// sees only the rows it sent there or dispatched; "dispatch_all" (also
// explicit-only) shows everyone's.
// "po_import" (explicit-only): Reports -> P.O Import (PoImportRoutes.ts).
const REPORT_LAYER_KEYS = ["read", "edit_add", "delete_trash", "permanent_delete", "submission_status", "dispatch_material", "dispatch_all", "po_import", "close_short"] as const;
// MPR Edit Log: read = edit history + Job Edit approvals (as before);
// mpr_followup = Needs update & People (explicit-only, left out of the default).
const EDITLOG_LAYER_KEYS = ["read", "mpr_followup"] as const;

// Leave Manage's own operation-specific layers — mirrors LeaveManageLayerKey/
// LEAVE_MANAGE_LAYERS in src/types.ts. Not part of PERMISSION_LAYER_MODULES/
// PERMISSION_LAYER_KEYS above since Leave Manage isn't an Admin Panel
// "module" (no admin_module_permissions grant) and its operations don't map
// onto the generic Read/Edit-Add/Entry-Upload/Delete-Trash/Permanent-Delete
// set — see requireLeaveManagerLayer() below.
// "leave_rules" (accrual, carry-forward, who may apply) changes balances by itself, so it is explicit-only:
// left out of the no-saved-layers default (LEAVE_MANAGE_DEFAULT_LAYERS).
// The four Reports layers (LeaveReportRoutes.ts, 19 Dec 2026) are explicit-only too.
const LEAVE_MANAGE_LAYER_KEYS = ["edit_balance", "bulk_set_balance", "add_category", "edit_policy", "year_settings", "workflow_manage", "leave_rules", "joiner_rules", "fix_leave_year", "report_balance", "report_analysis", "report_summary", "report_approver", "behalf_apply", "behalf_approve"] as const;
// HR Data Import's layers: one tick per kind of data that can be imported.
// Having a module (Employees, Leave, Payroll…) is NOT enough to import into
// it — the account also needs the HR Data Import module and that kind's tick
// here. All explicit-only: an account with no saved layers gets none.
// (Salary import keeps its own explicit Payroll layer "salary_bulk_upload".)
const DATA_IMPORT_LAYER_KEYS = ["import_employees", "import_leave", "import_movement_claims", "import_bill_claims", "import_attendance", "import_office_attendance", "import_payment_accounts"] as const;
// Settings & Administration -> Manage Extension (ExtensionRoutes.ts): View,
// Add, Edit / Update, Delete — four separate ticks. Only "read" is in the
// no-saved-layers default; the other three are explicit-only.
const EXTENSION_LAYER_KEYS = ["read", "ext_add", "ext_edit", "ext_delete", "office_view", "office_manage"] as const;
const LEAVE_MANAGE_DEFAULT_LAYERS = LEAVE_MANAGE_LAYER_KEYS.filter((k) => k !== "leave_rules" && k !== "joiner_rules" && k !== "fix_leave_year" && !k.startsWith("report_") && !k.startsWith("behalf_"));
// Developer Options (9 Dec 2026, DeveloperOptionsRoutes.ts): "api_service" =
// the partner apps WE serve (App IDs, secrets, route ticks, their access logs);
// "api_client" = the partner APIs WE call (their keys, services, test runs).
// Both hand out or hold secrets: explicit-only, the no-saved-layers default is none.
const DEVELOPER_LAYER_KEYS = ["api_service", "api_client"] as const;

// Every (module_key -> its allowed layer keys) the Module Access Layers PUT
// endpoint (UserManagement.ts) accepts — a single map instead of one flat
// key list, since Leave Manage uses its own distinct set instead of
// PERMISSION_LAYER_KEYS. Add an entry here (and to
// src/components/AdminPanel.tsx's rendering) whenever a new module/feature
// is rolled onto this system.
const MODULE_LAYER_KEY_SETS: Record<string, readonly string[]> = {
  departments: PERMISSION_LAYER_KEYS,
  // Admin Panel -> Designations (DesignationRoutes.ts): one list for all companies.
  designations: PERMISSION_LAYER_KEYS,
  // Projects -> Merge projects (ProjectMergeRoutes.ts), explicit-only.
  projects: [...PERMISSION_LAYER_KEYS, "merge_projects"],
  // Approvals -> Templates -> Assign to Teams (TeamApprovalTemplates.ts), explicit-only.
  approvals: [...PERMISSION_LAYER_KEYS, "team_templates"],
  users: USERS_LAYER_KEYS,
  reports: REPORT_LAYER_KEYS,
  editlog: EDITLOG_LAYER_KEYS,
  tracking: TRACKING_LAYER_KEYS,
  payroll: PAYROLL_LAYER_KEYS,
  mobile_bill: MOBILE_BILL_LAYER_KEYS,
  office_attendance: OFFICE_ATTENDANCE_LAYER_KEYS,
  notices: NOTICE_LAYER_KEYS,
  bill_claim: BILL_CLAIM_LAYER_KEYS,
  disbursement: DISBURSEMENT_LAYER_KEYS,
  hr_operations: HR_OPS_LAYER_KEYS,
  exit_offboarding: EXIT_LAYER_KEYS,
  target_reports: TARGET_LAYER_KEYS,
  attendance_reports: ATTENDANCE_REPORT_LAYER_KEYS,
  mail_admin: MAIL_ADMIN_LAYER_KEYS,
  duty_roster: DUTY_ROSTER_LAYER_KEYS,
  break_time: BREAK_LAYER_KEYS,
  user_feedback: FEEDBACK_LAYER_KEYS,
  chat_reports: CHAT_REPORT_LAYER_KEYS,
  management_dashboard: MANAGEMENT_DASHBOARD_LAYER_KEYS,
  recruitment: RECRUITMENT_LAYER_KEYS,
  vehicle_management: VEHICLE_LAYER_KEYS,
  employees: EMPLOYEE_LAYER_KEYS,
  document_vault: DOCUMENT_VAULT_LAYER_KEYS,
  leave_manage: LEAVE_MANAGE_LAYER_KEYS,
  data_import: DATA_IMPORT_LAYER_KEYS,
  manage_extension: EXTENSION_LAYER_KEYS,
  developer_options: DEVELOPER_LAYER_KEYS,
};

// Employee Directory extended profile fields (Admin Panel -> Employees ->
// Edit -> Employee Info / Status / Contact tabs). Single source of truth for
// column names — used to build the ALTER TABLE migration above and the
// dynamic INSERT/UPDATE in POST/PUT /api/employees below, so the three never
// drift out of sync. DATE fields are stored/sent as 'YYYY-MM-DD' strings (or
// null); everything else is a plain string column (or null) except
// is_foreigner, which is 0/1.
const EMPLOYEE_TEXT_FIELDS = [
  "middle_name", "gender", "nid_ssn", "nationality", "marital_status", "blood_group", "religion",
  // "branch" pulled out — like "department" before it, it's now a
  // structured column (branch/branch_id, resolved by resolveEmployeeBranch)
  // instead of a generic free-text ext field. See that function's comment.
  "division", "unit", "job_status", "job_base", "review_month", "employment_category",
  "mobile", "telephone", "personal_email",
  // Office desk phone extension(s), e.g. "105" or "105, 210" — shown in
  // the Employee Directory next to the office number.
  "extension_no",
  "present_address", "present_country", "present_state", "present_city", "present_zip",
  "permanent_address", "permanent_country", "permanent_state", "permanent_city", "permanent_zip"
] as const;
const EMPLOYEE_DATE_FIELDS = [
  // The day this person actually started — attendance summaries don't count
  // any day before it as Absent (see /api/my-attendance-summary and the
  // Monthly Attendance Report).
  "joining_date",
  "date_of_birth", "status_effective_date", "job_status_effective_date", "job_base_effective_date",
  "employment_category_effective_date", "designation_effective_date"
] as const;
// Full ordered list of extended columns, in the order they're written to
// all_employees by POST/PUT /api/employees.
const EMPLOYEE_EXT_FIELDS: string[] = [...EMPLOYEE_TEXT_FIELDS, ...EMPLOYEE_DATE_FIELDS, ...EMPLOYEE_BOOL_FIELDS];
const EMPLOYEE_EXT_FIELD_DDL: { name: string; ddl: string }[] = [
  ...EMPLOYEE_TEXT_FIELDS.map((name) => ({
    name,
    ddl: name.endsWith("_address") ? "TEXT NULL" : name === "gender" || name === "blood_group" ? "VARCHAR(20) NULL" : "VARCHAR(255) NULL"
  })),
  ...EMPLOYEE_DATE_FIELDS.map((name) => ({ name, ddl: "DATE NULL" })),
  ...EMPLOYEE_BOOL_FIELDS.map((name) => ({ name, ddl: "TINYINT(1) NOT NULL DEFAULT 0" }))
];

// Normalizes one extended-field value coming from the request body before it
// hits the DB: trims strings to null-if-empty, coerces booleans to 0/1,
// leaves dates as the 'YYYY-MM-DD' string (or null) the <input type="date">
// fields already send.
function normalizeEmployeeExtValue(field: string, value: any): any {
  if ((EMPLOYEE_BOOL_FIELDS as readonly string[]).includes(field)) return value ? 1 : 0;
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  return s ? s : null;
}
type AdminModuleKey = typeof ADMIN_MODULE_KEYS[number];

async function getAdminModules(userId: number): Promise<string[]> {
  try {
    // Module Access is per company — the one this request is working in.
    const rows: any = await queryDB("SELECT module_key FROM admin_module_permissions WHERE user_id = ? AND company_id = ?", [userId, activeCompanyId()]);
    return rows.map((r: any) => r.module_key);
  } catch {
    return [];
  }
}

// The layers explicitly granted for one (user, module) pair — NOT the
// effective set (see requireModuleLayer()'s fallback for that); an empty
// array here just means no rows exist yet, which the caller interprets.
async function getModulePermissionLayersForModule(userId: number, moduleKey: string): Promise<string[]> {
  try {
    const rows: any = await queryDB(
      "SELECT layer_key FROM admin_module_permission_layers WHERE user_id = ? AND module_key = ? AND company_id = ?",
      [userId, moduleKey, activeCompanyId()]
    );
    return rows.map((r: any) => r.layer_key);
  } catch {
    return [];
  }
}

// Every (module -> layers[]) row for this account in one query — used to
// serialize module_permission_layers on login/me/the Users list, same shape
// as getAdminModules()'s modulesByUser grouping in UserManagement.ts.
async function getAllModulePermissionLayers(userId: number): Promise<Record<string, string[]>> {
  try {
    const rows: any = await queryDB(
      "SELECT module_key, layer_key FROM admin_module_permission_layers WHERE user_id = ? AND company_id = ?",
      [userId, activeCompanyId()]
    );
    const byModule: Record<string, string[]> = {};
    for (const row of rows) {
      (byModule[row.module_key] ||= []).push(row.layer_key);
    }
    return byModule;
  } catch {
    return {};
  }
}

// Department-wise scope for the 'attendance_reports' module — see the
// attendance_report_department_access table comment in initDB() for the full
// design. Returns null for "unrestricted" (no rows for this user — every
// Department is visible, same as before this feature existed) or the exact
// list of Department names this account may see otherwise. A Superadmin is
// never restricted; callers should check req.user.role themselves the same
// way they already do for getAdminModules (this helper doesn't special-case
// it, matching that function's own convention).
async function getAttendanceReportDeptScope(userId: number): Promise<string[] | null> {
  try {
    const rows: any = await queryDB("SELECT department FROM attendance_report_department_access WHERE user_id = ?", [userId]);
    if (rows.length === 0) return null;
    return rows.map((r: any) => r.department);
  } catch {
    return null;
  }
}

// Department-wise scope for the 'leave_applications' module — same shape and
// same "no rows = unrestricted" convention as getAttendanceReportDeptScope
// above, backed by leave_application_department_access instead. See that
// table's comment in initDB() for the full design.
async function getLeaveApplicationDeptScope(userId: number): Promise<string[] | null> {
  try {
    const rows: any = await queryDB("SELECT department FROM leave_application_department_access WHERE user_id = ?", [userId]);
    if (rows.length === 0) return null;
    return rows.map((r: any) => r.department);
  } catch {
    return null;
  }
}

// Department-wise scope for the 'bill_claim' module — same shape and same
// "no rows = unrestricted" convention as getAttendanceReportDeptScope/
// getLeaveApplicationDeptScope above, backed by
// bill_claim_department_access instead. See that table's comment in
// initDB() for the full design.
async function getBillClaimDeptScope(userId: number): Promise<string[] | null> {
  try {
    const rows: any = await queryDB("SELECT department FROM bill_claim_department_access WHERE user_id = ?", [userId]);
    if (rows.length === 0) return null;
    return rows.map((r: any) => r.department);
  } catch {
    return null;
  }
}

// The current global Approval Chain, in order (step_order ASC) — empty if the
// Superadmin hasn't configured one yet (Admin Panel -> Approvals -> Manage Chain).
async function getApprovalChain(): Promise<any[]> {
  try {
    return await queryDB(
      "SELECT acs.*, u.name AS user_name, u.role AS user_role FROM approval_chain_steps acs LEFT JOIN users u ON u.id = acs.user_id ORDER BY acs.step_order ASC"
    );
  } catch {
    return [];
  }
}

// Fires an Approval Request through the configured global chain whenever a User
// Checks In / Checks Out (Remote Attendance OR Check In/Out). This is called
// AFTER the check-in/out itself is already recorded, and deliberately never throws
// — the workflow is non-blocking, so a failure here must never undo or block the
// User's actual check-in/out. If no chain is configured yet, this is a no-op.
async function createApprovalRequest(
  sourceType: "attendance" | "claim" | "bill_claim",
  eventType: "check_in" | "check_out" | "submit",
  sourceId: number,
  requestedBy: number
) {
  try {
    const chain = await getApprovalChain();
    if (chain.length === 0) return;
    await queryDB(
      "INSERT INTO approval_requests (source_type, event_type, source_id, requested_by, status, current_step, total_steps, actions_json) VALUES (?, ?, ?, ?, 'pending', 1, ?, '[]')",
      [sourceType, eventType, sourceId, requestedBy, chain.length]
    );
  } catch (err: any) {
    console.warn("⚠️ Could not create approval request: " + err.message);
  }
}

// ============================================================================
// Dynamic Approval Engine (Part 3 of 5) — reads the Templates built in Part 2
// to route a freshly-submitted Bill Claim / Timesheet (Attendance
// Correction) request. (Leave Application is intentionally NOT wired to this
// yet — see the Leave Balance + migration work grouped into Part 5.) Remote
// Attendance / Check In/Out ('attendance'/'claim' source types) are also
// untouched — they keep using the OLD global chain (createApprovalRequest
// above) exactly as before.
//
// This is a full cutover, not an additional fallback: from here on,
// Conveyance/Timesheet submissions no longer consult the old global chain at
// all — only Templates. A brand-new install with no Template created yet
// will auto-approve every Conveyance/Timesheet submission (the explicit
// edge-case the original spec asked for) until at least a default Template
// exists for that request_type, or Part 5's migration seeds one from the old
// chain.
// ============================================================================

// Employee-specific assignment first (must point at an ACTIVE template — a
// deactivated assignment is treated the same as no assignment at all, not an
// error), else their team's Template, else that request_type's active
// default, else null.
async function resolveApprovalTemplate(employeeUserId: number, requestType: "bill_claim" | "leave" | "timesheet" | "asset" | "vehicle" | "mobile" | "loan"): Promise<any | null> {
  try {
    const assigned = await queryDB(
      `SELECT t.* FROM employee_template_assignments eta
       JOIN approval_templates t ON t.id = eta.template_id
       WHERE eta.employee_user_id = ? AND eta.request_type = ? AND t.is_active = 1`,
      [employeeUserId, requestType]
    );
    if (assigned.length > 0) return assigned[0];
  } catch (err: any) {
    console.warn("⚠️ Could not resolve employee template assignment: " + err.message);
  }
  // Else their team's (Approvals -> Templates -> Assign to Teams).
  try {
    const team = await resolveTeamTemplate(queryDB, employeeUserId, requestType);
    if (team) return team;
  } catch (err: any) {
    console.warn("⚠️ Could not resolve the team's template: " + err.message);
  }
  try {
    const allTemplates = await queryDB("SELECT * FROM approval_templates");
    const def = allTemplates.find(
      (t: any) => t.request_type === requestType && Number(t.is_default) === 1 && Number(t.is_active) === 1
    );
    if (def) return def;
  } catch (err: any) {
    console.warn("⚠️ Could not resolve default template: " + err.message);
  }
  return null;
}

// Department Supervisor auto-layer — the submitting Employee's Department
// (all_employees.department_id -> departments), if it has a Supervisor set
// AND include_supervisor_approval is on, becomes this request's step 1
// (see createTemplateApprovalRequest/getCurrentStepApprovers). Returns null
// (no gate) for: no linked Department, no Supervisor set, the toggle turned
// off, or the Supervisor IS the requester (never make someone approve their
// own request — falls through to the Template as if no Supervisor existed).
// This is the FALLBACK layer — resolveSupervisorApprover below tries the
// Employee's own Direct Supervisor (employee_supervisors) first and only
// calls this when that isn't usable.
// Now the employee's own TEAM's Supervisor (DepartmentTeams.ts): their
// team in their Department, else the Department's "everyone else" team —
// never another team's Supervisor; nobody for someone in no team.
async function resolveDepartmentSupervisor(employeeUserId: number): Promise<number | null> {
  return resolveTeamSupervisor(queryDB, employeeUserId);
}

// The Head of Department step (DepartmentTeams.ts): after the Supervisor,
// always, when the employee's Department has a Head — skipped when the Head
// is the requester, is already the Supervisor step, or can't act any more.
// keepTeamRule: ignore the team's "skip the Head" switch (no caller needs it
// now — a request already waiting on the Head moves on when its team is later
// set to skip the Head, reconcileOneApproval).
async function resolveHeadApprover(employeeUserId: number, supervisorId: number | null, keepTeamRule = false): Promise<number | null> {
  const head = await resolveDepartmentHead(queryDB, employeeUserId);
  if (!head || head === supervisorId) return null;
  // Their team is set to "Skip the Head of Department" (Departments -> team).
  if (!keepTeamRule && (await teamSkipsHead(queryDB, employeeUserId))) return null;
  if ((await inactiveUserIds([head])).has(head)) return null;
  return head;
}
// Steps put in front of an Approval Template's own layers: the Supervisor
// (step 1) and / or the Head of Department (the step after it).
const autoStepCount = (r: any) => (r?.supervisor_step_user_id ? 1 : 0) + (r?.head_step_user_id ? 1 : 0);
const headStepNo = (r: any) => (r?.supervisor_step_user_id ? 2 : 1);
const onHeadStep = (r: any) => !!r?.head_step_user_id && Number(r.current_step) === headStepNo(r);

// Employee's own Direct Supervisor (Admin Panel -> Employees -> Edit ->
// Supervisor tab, employee_supervisors.is_direct = 1) — tried BEFORE the
// Department Supervisor. Returns null (falls through to
// resolveDepartmentSupervisor) when: the Employee has no linked login
// account, no Supervisor row at all, no row marked Direct, that Direct
// Supervisor's own Employee Directory row has no login account to actually
// act on approvals with, or the Supervisor IS the requester. When an
// Employee has more than one row marked Direct (shouldn't normally happen,
// but the tab doesn't enforce it), the most recently added one wins.
async function resolveEmployeeDirectSupervisor(employeeUserId: number): Promise<number | null> {
  try {
    const rows = await queryDB(
      `SELECT sup.user_id AS supervisor_user_id
       FROM all_employees e
       JOIN employee_supervisors es ON es.employee_id = e.id AND es.is_direct = 1
       JOIN all_employees sup ON sup.id = es.supervisor_id
       WHERE e.user_id = ? AND sup.user_id IS NOT NULL
       ORDER BY es.id DESC
       LIMIT 1`,
      [employeeUserId]
    );
    if (rows.length === 0) return null;
    const supervisorId = Number(rows[0].supervisor_user_id);
    if (!supervisorId || supervisorId === Number(employeeUserId)) return null;
    return supervisorId;
  } catch (err: any) {
    console.warn("⚠️ Could not resolve employee direct supervisor: " + err.message);
    return null;
  }
}

// The actual Supervisor gate used by createTemplateApprovalRequest — the
// Employee's own Direct Supervisor (resolveEmployeeDirectSupervisor) first;
// only when that resolves to null does the Department Supervisor
// (resolveDepartmentSupervisor) apply as the fallback.
// The employee's Supervisor for an approval: their own Direct Supervisor,
// else their Department's — skipping anyone blocked, set inactive or whose
// Job Status says they have left (a request never goes to someone who can't
// act on it).
async function resolveSupervisorApprover(employeeUserId: number): Promise<number | null> {
  const direct = await resolveEmployeeDirectSupervisor(employeeUserId);
  if (direct && !(await inactiveUserIds([direct])).has(direct)) return direct;
  const dept = await resolveDepartmentSupervisor(employeeUserId);
  if (dept && !(await inactiveUserIds([dept])).has(dept)) return dept;
  return null;
}

// Of these accounts, the ones that can't act any more: missing, blocked, or
// whose Employee record is inactive / has a Job Status meaning they left.
async function inactiveUserIds(ids: number[]): Promise<Set<number>> {
  const uniq = [...new Set(ids.map(Number).filter((x) => Number.isFinite(x) && x > 0))];
  const out = new Set<number>(uniq);
  if (!uniq.length) return out;
  const rows: any[] =
    (await queryDB(
      `/*unscoped*/ SELECT u.id, COALESCE(u.is_blocked, 0) AS blocked, e.id AS emp_id, e.is_active AS emp_active, e.job_status
         FROM users u LEFT JOIN all_employees e ON e.user_id = u.id
        WHERE u.id IN (${uniq.map(() => "?").join(",")})`,
      uniq
    ).catch(() => null)) || null;
  if (!rows) return new Set(); // can't tell — treat everyone as active
  const ok = new Set<number>();
  for (const r of rows) {
    if (Number(r.blocked)) continue;
    if (r.emp_id == null || (Number(r.emp_active) === 1 && !isSeparatedJobStatus(r.job_status))) ok.add(Number(r.id));
  }
  for (const id of ok) out.delete(id);
  return out;
}

// Creates a Template-driven approval_requests row for a just-submitted
// Conveyance/Timesheet request, OR reports back that no Template applies at
// all (autoApproved: true) so the caller finalizes the request immediately
// instead — see the two POST /api/bill-claims and POST
// /api/attendance/corrections call sites below for how that edge case is
// actually handled (each source type finalizes differently).
//
// Department Supervisor auto-layer: if resolveDepartmentSupervisor finds one,
// it's inserted as this request's step_order 1, and the Template's own steps
// (if any) shift down to step_order 2, 3, ... (approval_requests.
// supervisor_step_user_id records this so getCurrentStepApprovers knows to
// apply the shift). A Supervisor with NO Template beneath them still creates
// a real (Supervisor-only) request rather than auto-approving — only when
// there's neither a Supervisor gate NOR a Template does this auto-approve.
// "Supervisor" here means resolveSupervisorApprover's result — the
// Employee's own Direct Supervisor (employee_supervisors) when set and
// usable, otherwise the Department Supervisor as a fallback.
async function createTemplateApprovalRequest(
  requestType: "bill_claim" | "leave" | "timesheet" | "asset" | "vehicle" | "mobile" | "loan",
  sourceType: "bill_claim" | "attendance_correction" | "leave_application" | "asset_requisition" | "vehicle_requisition" | "mobile_limit_request" | "advance_request",
  sourceId: number,
  requestedBy: number,
  // Vehicle Requisition Flowchart v2.0's "জরুরি/HR Direct" initiator path —
  // HR/Admin manually files a requisition on someone else's behalf and may
  // not want (or trust) that person's auto-resolved employee_supervisors row
  // to be the Layer 1 approver (e.g. an emergency, or the requester has no
  // Direct Supervisor set). When provided (any value other than undefined,
  // including null to explicitly force NO Supervisor gate), this REPLACES
  // resolveSupervisorApprover's own lookup instead of running it. Every
  // existing caller omits this (stays undefined), so this is a zero-
  // behavior-change addition for Conveyance/Leave/Timesheet/Asset — see
  // VehicleManagementRoutes.ts's POST .../admin-create for the one caller
  // that passes it.
  overrideSupervisorId?: number | null
): Promise<{ autoApproved: boolean; template: any | null }> {
  let template = await resolveApprovalTemplate(requestedBy, requestType);
  let templateSteps = 0;
  if (template) {
    const allSteps = await queryDB("SELECT * FROM approval_template_steps");
    templateSteps = allSteps.filter((s: any) => Number(s.template_id) === Number(template.id)).length;
    // A Template somehow has zero steps (Part 2's editor always requires at
    // least one, but defend against a row created some other way) — treat
    // this exactly like "no template at all" (the Supervisor gate above, if
    // any, still applies on its own).
    if (templateSteps === 0) template = null;
  }

  // Approver Type override: a Template whose Layer 1 was explicitly set to
  // Employee/Admin (skip_auto_supervisor) skips the automatic Supervisor gate
  // below entirely — that Template's own step_order 1 becomes this request's
  // real first step instead. Every pre-existing template defaults to
  // skip_auto_supervisor = false, so this is a no-op for them.
  const supervisorId = template?.skip_auto_supervisor
    ? null
    : overrideSupervisorId !== undefined
    ? overrideSupervisorId
    : await resolveSupervisorApprover(requestedBy);
  // Head of Department next (not when HR files with "no Supervisor gate", or
  // a Template that sets its own first Layer).
  const headId = template?.skip_auto_supervisor || overrideSupervisorId === null ? null : await resolveHeadApprover(requestedBy, supervisorId || null);

  const totalSteps = (supervisorId ? 1 : 0) + (headId ? 1 : 0) + templateSteps;
  if (totalSteps === 0) {
    // HR filing a Vehicle Requisition directly and choosing no Supervisor
    // (overrideSupervisorId === null) with no Template still goes straight
    // through, as before.
    if (overrideSupervisorId === null) return { autoApproved: true, template: null };
    // Nobody to approve it yet (no Supervisor, no Template): it is NOT
    // approved on its own any more. It waits as "no approver yet"
    // (awaiting_approver) — a Superadmin may still decide it — and moves to
    // a Supervisor / Template the moment one is set (rehomeAwaitingApprovals).
    const r: any = await queryDB(
      `INSERT INTO approval_requests (source_type, event_type, source_id, requested_by, status, current_step, total_steps, actions_json, template_id, supervisor_step_user_id, awaiting_approver)
       VALUES (?, 'submit', ?, ?, 'pending', 1, 1, '[]', NULL, NULL, 1)`,
      [sourceType, sourceId, requestedBy]
    );
    await alertNoApprover(sourceType, Number(r?.insertId), requestedBy);
    return { autoApproved: false, template: null };
  }

  const ins: any = await queryDB(
    `INSERT INTO approval_requests (source_type, event_type, source_id, requested_by, status, current_step, total_steps, actions_json, template_id, supervisor_step_user_id, head_step_user_id)
     VALUES (?, 'submit', ?, ?, 'pending', 1, ?, '[]', ?, ?, ?)`,
    [sourceType, sourceId, requestedBy, totalSteps, template ? template.id : null, supervisorId || null, headId || null]
  );
  const newId = Number(ins?.insertId);
  if (newId) {
    if (supervisorId && overrideSupervisorId) await queryDB("UPDATE approval_requests SET supervisor_pinned = 1 WHERE id = ?", [newId]).catch(() => {});
    // A first Layer with nobody active on it goes to a Superadmin straight away.
    await reconcilePendingApprovals(newId).catch(() => 0);
  }
  return { autoApproved: false, template };
}

// ---- Requests with no approver yet --------------------------------------------
// A request whose employee has neither a Supervisor nor an Approval Template
// waits (approval_requests.awaiting_approver = 1) instead of approving
// itself. Superadmins (and Approvals-module accounts) are told once; when a
// Supervisor or Template exists for that employee later, the request moves
// to it (step 1) and that approver is alerted. Runs when an approvals list
// is opened, when the request's approver is looked up, and every 10 minutes.
const APPROVAL_REQUEST_TYPE: Record<string, "bill_claim" | "leave" | "timesheet" | "asset" | "vehicle" | "mobile" | "loan"> = {
  bill_claim: "bill_claim",
  attendance_correction: "timesheet",
  leave_application: "leave",
  asset_requisition: "asset",
  vehicle_requisition: "vehicle",
  mobile_limit_request: "mobile",
  advance_request: "loan"
};
const APPROVAL_ALERT: Record<string, { type: AlertType; label: string }> = {
  bill_claim: { type: "bill_claim_approval", label: "Bill Claim" },
  attendance_correction: { type: "hr_action", label: "Attendance Correction" },
  leave_application: { type: "leave_approval", label: "Leave Application" },
  asset_requisition: { type: "asset_approval", label: "Asset Requisition" },
  vehicle_requisition: { type: "vehicle_approval", label: "Vehicle Requisition" },
  mobile_limit_request: { type: "mobile_limit_approval", label: "Mobile Limit Request" },
  advance_request: { type: "loan_approval", label: "Loan / Advance Request" }
};
async function alertNoApprover(sourceType: string, requestId: number, requestedBy: number): Promise<void> {
  try {
    const who: any[] = (await queryDB("SELECT name FROM users WHERE id = ?", [requestedBy])) || [];
    const label = APPROVAL_ALERT[sourceType]?.label || "Request";
    const admins: any[] =
      (await queryDB(
        `SELECT DISTINCT u.id, u.role FROM users u
          WHERE COALESCE(u.is_blocked, 0) = 0 AND (u.role = 'superadmin'
             OR EXISTS (SELECT 1 FROM admin_module_permissions m WHERE m.user_id = u.id AND m.module_key = 'approvals'))`
      )) || [];
    // Only a Superadmin can decide such a request, so only a Superadmin is
    // told to; everyone else is told how to give it an approver.
    const name = who[0]?.name || "An employee";
    for (const a of admins) {
      if (Number(a.id) === Number(requestedBy)) continue;
      await createAlert(queryDB, {
        userId: Number(a.id),
        type: "hr_action",
        title: "No approver set",
        message:
          a.role === "superadmin"
            ? `${name}'s ${label} is waiting: they have no Supervisor and no Approval Template. Set one (Employees -> Supervisor, or Approval Templates) and it moves there by itself, or decide it yourself from My Approvals or Admin Panel -> Approvals.`
            : `${name}'s ${label} is waiting: they have no Supervisor and no Approval Template. Set one (Employees -> Supervisor, or Approval Templates) and it moves there by itself. Until then only a Superadmin can decide it.`,
        relatedType: "approval_request",
        relatedId: requestId
      }).catch(() => {});
    }
    // The employee hears it too, so they don't wait on nobody.
    await createAlert(queryDB, {
      userId: Number(requestedBy),
      type: APPROVAL_ALERT[sourceType]?.type || "hr_action",
      title: "No approver set yet",
      message: `Your ${label} has no approver yet: no Supervisor or Approval Template is set for you. HR has been told — it moves on by itself once one is set. You can remind HR.`,
      relatedType: "approval_request",
      relatedId: requestId
    }).catch(() => {});
  } catch (err: any) {
    console.warn("⚠️ Could not alert about a request with no approver: " + err.message);
  }
}
async function rehomeAwaitingApprovals(onlyId?: number): Promise<number> {
  let moved = 0;
  const rows: any[] =
    (await queryDB(
      `SELECT * FROM approval_requests WHERE status = 'pending' AND awaiting_approver = 1${onlyId ? " AND id = ?" : ""}`,
      onlyId ? [onlyId] : []
    ).catch(() => [])) || [];
  for (const r of rows) {
    try {
      const type = APPROVAL_REQUEST_TYPE[r.source_type];
      if (!type) continue;
      let template = await resolveApprovalTemplate(Number(r.requested_by), type);
      let steps = 0;
      if (template) {
        const all: any[] = (await queryDB("SELECT * FROM approval_template_steps")) || [];
        steps = all.filter((x: any) => Number(x.template_id) === Number(template.id)).length;
        if (!steps) template = null;
      }
      const sup = template?.skip_auto_supervisor ? null : await resolveSupervisorApprover(Number(r.requested_by));
      const head = template?.skip_auto_supervisor ? null : await resolveHeadApprover(Number(r.requested_by), sup || null);
      const total = (sup ? 1 : 0) + (head ? 1 : 0) + steps;
      if (!total) continue;
      const done: any = await queryDB(
        "UPDATE approval_requests SET awaiting_approver = 0, stuck_since = NULL, template_id = ?, supervisor_step_user_id = ?, head_step_user_id = ?, total_steps = ?, current_step = 1 WHERE id = ? AND awaiting_approver = 1",
        [template ? template.id : null, sup || null, head || null, total, r.id]
      );
      if (!Number(done?.affectedRows)) continue;
      moved++;
      Object.assign(r, { awaiting_approver: 0, template_id: template ? template.id : null, supervisor_step_user_id: sup || null, head_step_user_id: head || null, total_steps: total, current_step: 1 });
      const mapping = APPROVAL_ALERT[r.source_type];
      const who: any[] = (await queryDB("SELECT name FROM users WHERE id = ?", [r.requested_by])) || [];
      for (const a of await getCurrentStepApprovers(r)) {
        await createAlert(queryDB, {
          userId: a.user_id,
          type: mapping?.type || "hr_action",
          title: "Approval waiting on you",
          message: `${who[0]?.name || "An employee"}'s ${mapping?.label || "request"} was waiting for an approver — it is now waiting on you.`,
          relatedType: r.source_type,
          relatedId: Number(r.source_id)
        }).catch(() => {});
      }
    } catch (err: any) {
      console.warn(`⚠️ Could not move approval request #${r.id} to its new approver: ${err.message}`);
    }
  }
  return moved;
}

// Who's authorized to act on an approval_requests row's CURRENT step, whether
// it's riding the OLD global chain (template_id IS NULL — one approver) or a
// NEW Template (template_id set — one or more approvers, ANY ONE of whom
// clears the step). Used by POST /api/approvals/:id/act (who MAY act) and by
// the GET /api/approvals list / attach*Approval enrichers (who to display as
// "waiting on"). Department Supervisor auto-layer: when
// supervisor_step_user_id is set on the request, step_order 1 is that
// Supervisor and the Template's own steps are shifted down by one (its own
// step_order 1 is this request's step_order 2, and so on).
// Everyone on a request's current Template Layer (active or not).
async function templateLayerApprovers(request: any): Promise<{ user_id: number; user_name: string | null }[]> {
  if (!request?.template_id) return [];
  const templateStepOrder = Number(request.current_step) - autoStepCount(request);
  const rows: any[] =
    (await queryDB(
      `SELECT sa.user_id, u.name AS user_name
       FROM approval_template_step_approvers sa
       JOIN approval_template_steps s ON s.id = sa.step_id
       LEFT JOIN users u ON u.id = sa.user_id
       WHERE s.template_id = ? AND s.step_order = ?`,
      [request.template_id, templateStepOrder]
    )) || [];
  return rows.map((r: any) => ({ user_id: Number(r.user_id), user_name: r.user_name }));
}

// Moves every pending request (or just `onlyId`) to whoever should have it
// now, and tells them:
//  - an ad-hoc approver who is no longer active: back to the Layer;
//  - waiting on a Supervisor who can't act any more: the employee's CURRENT
//    active Supervisor. One who still can keeps it, also after the employee
//    got another Supervisor, unless HR moves it (SupervisorChange.ts);
//    with no Supervisor any more it goes to the Template's first Layer, or,
//    without one, to "no approver" (a Superadmin decides; it moves on once a
//    Supervisor / Template exists — rehomeAwaitingApprovals);
//  - a Template Layer with nobody active on it: a Superadmin is told and can
//    decide it (stuck_since); once someone active is on it again they are told.
// Template Layers are read live, so new people on a Layer see its waiting
// requests at once (PUT /api/approval-templates/:id alerts them).
let reconcileRunning: Promise<number> | null = null;
async function reconcilePendingApprovals(onlyId?: number): Promise<number> {
  if (!onlyId && reconcileRunning) return reconcileRunning;
  // Outside any request's company scope: a save in one company's Admin Panel
  // (strict scope) must not hide a Supervisor who sits in a sister company.
  const run = companyStore.exit(() => (async () => {
    const rows: any[] =
      (await queryDB(
        `SELECT * FROM approval_requests WHERE status = 'pending' AND COALESCE(awaiting_approver, 0) = 0${onlyId ? " AND id = ?" : ""}`,
        onlyId ? [onlyId] : []
      ).catch(() => [])) || [];
    let changed = 0;
    for (const r of rows) {
      try {
        changed += await reconcileOneApproval(r);
      } catch (err: any) {
        console.warn(`⚠️ Could not reconcile approval request #${r.id}: ` + err.message);
      }
    }
    return changed;
  })());
  if (!onlyId) {
    reconcileRunning = run;
    run.finally(() => (reconcileRunning = null)).catch(() => {});
  }
  return run;
}

const filedWithoutSupervisor = async (r: any): Promise<boolean> => {
  const untouched = !r.actions_json || String(r.actions_json).trim() === "[]";
  if (r.supervisor_step_user_id || Number(r.current_step) !== 1 || !untouched || r.source_type === "vehicle_requisition" || !(r.head_step_user_id || r.template_id)) return false;
  const tpl: any = r.template_id ? ((await queryDB("SELECT * FROM approval_templates WHERE id = ?", [r.template_id]).catch(() => [])) || [])[0] : null;
  return !(tpl && Number(tpl.skip_auto_supervisor));
};

// SupervisorChange.ts: the waiting requests of these employees that are not
// with their Supervisor — with `write`, the ones that change would leave so
// (tried in a transaction that is always rolled back).
async function waitingAfterSupervisorChange(employeeIds: number[], write: (() => Promise<unknown>) | null): Promise<WaitingItem[]> {
  const ids = [...new Set(employeeIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length || !isMySQLConnected || !dbPool) return [];
  const outside = <T>(fn: () => Promise<T>) => companyStore.exit(fn);
  const marks = (a: any[]) => a.map(() => "?").join(",");
  const emps: any[] = (await outside(() => queryDB(`SELECT id, user_id, name FROM all_employees WHERE user_id IS NOT NULL AND id IN (${marks(ids)})`, ids))) || [];
  if (!emps.length) return [];
  const users = emps.map((e) => Number(e.user_id));
  const rows: any[] =
    (await outside(() =>
      queryDB(
        `SELECT * FROM approval_requests WHERE status = 'pending' AND current_step = 1 AND COALESCE(awaiting_approver, 0) = 0
            AND COALESCE(supervisor_pinned, 0) = 0 AND adhoc_approver_id IS NULL AND requested_by IN (${marks(users)}) ORDER BY id`,
        users
      )
    )) || [];
  const requesters = [...new Set(rows.map((r) => Number(r.requested_by)))];
  if (!requesters.length) return [];
  const supervisors = async () => {
    const m = new Map<number, number | null>();
    for (const u of requesters) m.set(u, await resolveSupervisorApprover(u));
    return m;
  };
  let after = await outside(supervisors);
  if (write) {
    const before = after;
    const undo = new Error("rollback");
    await withDbTransaction((q) =>
      trialStore.run(q, async () => {
        await write();
        after = await outside(supervisors);
        throw undo;
      })
    ).catch((err) => {
      if (err !== undo) throw err;
    });
    for (const u of requesters) if (before.get(u) === after.get(u)) after.delete(u);
  }
  return outside(async () => {
    const nameOf = async (id: number) => (((await queryDB("SELECT name FROM users WHERE id = ?", [id])) || [])[0]?.name as string) || "someone";
    const items: WaitingItem[] = [];
    for (const r of rows) {
      const u = Number(r.requested_by);
      if (!after.has(u)) continue;
      const to = after.get(u) ?? null;
      const holder = Number(r.supervisor_step_user_id || 0);
      let from = "";
      if (holder) {
        if (holder === to || (await inactiveUserIds([holder])).has(holder)) continue;
        from = await nameOf(holder);
      } else {
        if (!to || to === Number(r.head_step_user_id || 0) || !(await filedWithoutSupervisor(r))) continue;
        from = (await getCurrentStepApprovers(r)).map((a) => a.user_name).filter(Boolean).join(", ");
        if (!from) continue;
      }
      const e = emps.find((x) => Number(x.user_id) === u);
      items.push({ id: Number(r.id), employee_id: Number(e.id), employee: e.name, ...(await waitingRequestText(r)), applied: toDateOnlyString(r.created_at) || "", from, to: to ? await nameOf(to) : null });
    }
    return items;
  });
}

// "Leave · Casual" + "28 Dec 2026 – 29 Dec 2026 · 2 days"; no amount for a loan.
async function waitingRequestText(r: any): Promise<{ type: string; detail: string }> {
  const one = async (sql: string) => ((await queryDB(sql, [r.source_id]).catch(() => [])) || [])[0];
  const day = (v: any) => {
    const t = toDateOnlyString(v);
    return t ? new Date(`${t}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "";
  };
  const span = (a: any, b: any) => (day(a) === day(b) || !day(b) ? day(a) : `${day(a)} – ${day(b)}`);
  const type = APPROVAL_ALERT[r.source_type]?.label || "Request";
  if (r.source_type === "leave_application") {
    const l = await one("SELECT l.leave_type, l.start_date, l.end_date, l.day_count, c.label FROM leave_applications l LEFT JOIN leave_categories c ON c.category_key = l.leave_type WHERE l.id = ?");
    if (!l) return { type: "Leave", detail: "" };
    const fixed: Record<string, string> = { casual: "Casual", sick: "Sick", without_pay: "Leave Without Pay" };
    return { type: `Leave · ${fixed[l.leave_type] || l.label || l.leave_type}`, detail: `${span(l.start_date, l.end_date)} · ${Number(l.day_count)} day${Number(l.day_count) === 1 ? "" : "s"}` };
  }
  if (r.source_type === "bill_claim") {
    const c = await one("SELECT from_date, to_date, amount FROM bill_claims WHERE id = ?");
    return { type, detail: c ? `${span(c.from_date, c.to_date)} · ৳ ${Number(c.amount).toLocaleString("en-IN")}` : "" };
  }
  if (r.source_type === "attendance_correction") return { type, detail: day((await one("SELECT attendance_date FROM attendance_corrections WHERE id = ?"))?.attendance_date) };
  if (r.source_type === "vehicle_requisition") return { type, detail: day((await one("SELECT ride_date FROM vehicle_requisitions WHERE id = ?"))?.ride_date) };
  return { type, detail: "" };
}

setSupervisorChangeEngine({
  queryDB: (sql, params) => queryDB(sql, params),
  preview: waitingAfterSupervisorChange,
  move: (id) =>
    companyStore.exit(async () => {
      const r = ((await queryDB("SELECT * FROM approval_requests WHERE id = ? AND status = 'pending'", [id])) || [])[0];
      return !!r && (await reconcileOneApproval(r, true)) > 0;
    })
});

// The Superadmins of the requester's own workspace (group), plus the system
// owner — never another workspace's (reconcile runs without a company scope).
async function superadminIds(requesterId: number): Promise<number[]> {
  const rows: any[] =
    (await queryDB(
      `/*unscoped*/ SELECT s.id FROM users s
        WHERE s.role = 'superadmin' AND COALESCE(s.is_blocked, 0) = 0 AND s.id <> ?
          AND (COALESCE(s.is_platform_admin, 0) = 1
               OR COALESCE(s.group_id, 1) = (SELECT COALESCE(u.group_id, 1) FROM users u WHERE u.id = ?))`,
      [requesterId, requesterId]
    ).catch(() => [])) || [];
  return rows.map((x) => Number(x.id));
}

// toSupervisor: HR chose to hand this request to the employee's current
// Supervisor (SupervisorChange.ts). Without it a request stays with the
// Supervisor it was filed to for as long as they can act.
async function reconcileOneApproval(r: any, toSupervisor = false): Promise<number> {
  const mapping = APPROVAL_ALERT[r.source_type];
  const label = mapping?.label || "request";
  const alertType = mapping?.type || "hr_action";
  const nameOf = async (id: number) => (((await queryDB("SELECT name FROM users WHERE id = ?", [id]).catch(() => [])) || [])[0]?.name as string) || "someone";
  const requester = Number(r.requested_by);
  let requesterName: string | null = null;
  const whoName = async () => (requesterName ??= await nameOf(requester));
  const tell = (userId: number, title: string, message: string) =>
    createAlert(queryDB, { userId, type: alertType, title, message, relatedType: r.source_type, relatedId: Number(r.source_id) }).catch(() => {});
  // The employee's own alert opens their own request, not Approve Application.
  const REQUESTER_TYPE: Record<string, AlertType> = {
    bill_claim: "bill_claim",
    attendance_correction: "hr_action",
    leave_application: "leave_application",
    asset_requisition: "asset_requisition",
    vehicle_requisition: "vehicle_requisition",
    mobile_limit_request: "mobile_bill",
    advance_request: "loan_request"
  };
  const tellRequester = (title: string, message: string) =>
    createAlert(queryDB, { userId: requester, type: REQUESTER_TYPE[r.source_type] || "hr_action", title, message, relatedType: r.source_type, relatedId: Number(r.source_id) }).catch(() => {});
  let changed = 0;

  // An ad-hoc approver who can't act any more: back to the Layer.
  if (r.adhoc_approver_id) {
    const adhoc = Number(r.adhoc_approver_id);
    if (!(await inactiveUserIds([adhoc])).has(adhoc)) return 0;
    const done: any = await queryDB(
      "UPDATE approval_requests SET adhoc_approver_id = NULL, adhoc_added_by = NULL, adhoc_note = NULL WHERE id = ? AND status = 'pending' AND adhoc_approver_id = ?",
      [r.id, adhoc]
    );
    if (!Number(done?.affectedRows)) return 0;
    r.adhoc_approver_id = null;
    changed++;
  }

  // Filed while the employee had no Supervisor (or the old one was removed
  // before the new one was set), so it went straight to the Head / the
  // Template's first Layer: nobody has acted yet and HR hands it to the
  // Supervisor set since — it goes to them first. Not rides: HR may file one with no
  // Supervisor step on purpose, and nothing on the request says so.
  if (toSupervisor && (await filedWithoutSupervisor(r))) {
    const sup = await resolveSupervisorApprover(requester);
    if (sup && sup !== Number(r.head_step_user_id || 0)) {
      const head = await resolveHeadApprover(requester, sup);
      const layers = Number(r.total_steps) - (r.head_step_user_id ? 1 : 0);
      const total = 1 + (head ? 1 : 0) + layers;
      const before = (await getCurrentStepApprovers(r)).map((a) => a.user_name).filter(Boolean).join(", ") || "the next approver";
      const done: any = await queryDB(
        "UPDATE approval_requests SET supervisor_step_user_id = ?, supervisor_pinned = 0, head_step_user_id = ?, total_steps = ?, stuck_since = NULL WHERE id = ? AND status = 'pending' AND current_step = 1 AND supervisor_step_user_id IS NULL AND adhoc_approver_id IS NULL AND actions_json = ?",
        [sup, head, total, r.id, r.actions_json ?? "[]"]
      );
      if (!Number(done?.affectedRows)) return changed;
      const who = await whoName();
      await tell(sup, "Approval waiting on you", `${who}'s ${label} was waiting on ${before}. You are ${who}'s supervisor now, so it waits on you first.`);
      await tellRequester("Your request moved", `Your ${label} was waiting on ${before}. It now waits on your supervisor, ${await nameOf(sup)}, first.`);
      return changed + 1;
    }
  }

  // Waiting on the Supervisor Layer.
  if (r.supervisor_step_user_id && Number(r.current_step) === 1) {
    const stored = Number(r.supervisor_step_user_id);
    const storedGone = (await inactiveUserIds([stored])).has(stored);
    if (!storedGone && (!toSupervisor || Number(r.supervisor_pinned))) return changed;
    const desired = await resolveSupervisorApprover(requester);
    if (desired === stored && !storedGone) return changed;
    const who = await whoName();
    const oldName = await nameOf(stored);
    const why = storedGone ? `${oldName} is no longer active` : `${oldName} is no longer ${who}'s supervisor`;
    if (desired && desired !== stored) {
      const done: any = await queryDB(
        // The new Supervisor is also the Head: they approve once, not twice.
        `UPDATE approval_requests SET supervisor_step_user_id = ?, supervisor_pinned = 0${Number(r.head_step_user_id || 0) === desired ? ", head_step_user_id = NULL, total_steps = total_steps - 1" : ""}
          WHERE id = ? AND status = 'pending' AND current_step = 1 AND supervisor_step_user_id = ?`,
        [desired, r.id, stored]
      );
      if (!Number(done?.affectedRows)) return changed;
      const newName = await nameOf(desired);
      await tell(desired, "Approval waiting on you", `${who}'s ${label} was waiting on ${oldName} — ${why}, so it now waits on you as their supervisor.`);
      await tellRequester("Your request moved", `Your ${label} was waiting on ${oldName} — ${why}. It now waits on ${newName}.`);
      return changed + 1;
    }
    // No (active) supervisor now: on to the Head of Department / the
    // Template's first Layer, or to "no approver".
    const steps: any[] = r.template_id ? (await queryDB("SELECT id FROM approval_template_steps WHERE template_id = ?", [r.template_id]).catch(() => [])) || [] : [];
    const headLeft = r.head_step_user_id ? 1 : 0;
    if (steps.length + headLeft) {
      const done: any = await queryDB(
        "UPDATE approval_requests SET supervisor_step_user_id = NULL, supervisor_pinned = 0, total_steps = ? WHERE id = ? AND status = 'pending' AND current_step = 1 AND supervisor_step_user_id = ?",
        [steps.length + headLeft, r.id, stored]
      );
      if (!Number(done?.affectedRows)) return changed;
      Object.assign(r, { supervisor_step_user_id: null, total_steps: steps.length + headLeft });
      const next = await getCurrentStepApprovers(r);
      for (const a of next) await tell(a.user_id, "Approval waiting on you", `${who}'s ${label} was waiting on ${oldName} — ${why} and no other supervisor is set, so it moved on to you.`);
      await tellRequester("Your request moved", `Your ${label} was waiting on ${oldName} — ${why}. It moved on to ${next.map((a) => a.user_name).filter(Boolean).join(", ") || "the next approver"}.`);
      return changed + 1 + (await reconcileOneApproval(r));
    }
    const done: any = await queryDB(
      "UPDATE approval_requests SET supervisor_step_user_id = NULL, supervisor_pinned = 0, awaiting_approver = 1 WHERE id = ? AND status = 'pending' AND current_step = 1 AND supervisor_step_user_id = ?",
      [r.id, stored]
    );
    if (!Number(done?.affectedRows)) return changed;
    for (const id of await superadminIds(requester)) {
      await tell(id, "No approver set", `${who}'s ${label} was waiting on ${oldName} — ${why} and nobody else is set. Set their Supervisor and it moves there by itself, or decide it yourself in Approve Application.`);
    }
    await tellRequester("Your request is waiting for an approver", `Your ${label} was waiting on ${oldName} — ${why}. HR has been asked to set your new approver.`);
    return changed + 1;
  }

  // Waiting on the Head of Department: the Department's CURRENT Head; with
  // none any more it moves on to the Template's Layer, or to "no approver".
  // A team set to "Skip the Head of Department" (or whose Supervisor skips
  // the Head, for the Supervisor's own requests) after the request was made:
  // it moves on too — the request no longer waits on the Head.
  if (onHeadStep(r)) {
    const stored = Number(r.head_step_user_id);
    const storedGone = (await inactiveUserIds([stored])).has(stored);
    const desired = await resolveHeadApprover(requester, r.supervisor_step_user_id ? Number(r.supervisor_step_user_id) : null);
    if (desired === stored && !storedGone) return changed;
    const who = await whoName();
    const oldName = await nameOf(stored);
    const skipped = !storedGone && !desired && (await teamSkipsHead(queryDB, requester));
    const why = storedGone
      ? `${oldName} is no longer active`
      : skipped
        ? `${who}'s team is now set to skip the Head of Department`
        : `${oldName} is no longer the Head of ${who}'s Department`;
    if (desired && desired !== stored) {
      const done: any = await queryDB("UPDATE approval_requests SET head_step_user_id = ? WHERE id = ? AND status = 'pending' AND current_step = ? AND head_step_user_id = ?", [
        desired,
        r.id,
        headStepNo(r),
        stored
      ]);
      if (!Number(done?.affectedRows)) return changed;
      await tell(desired, "Approval waiting on you", `${who}'s ${label} was waiting on ${oldName} — ${why}, so it now waits on you as Head of Department.`);
      await tellRequester("Your request moved", `Your ${label} was waiting on ${oldName} — ${why}. It now waits on ${await nameOf(desired)}.`);
      return changed + 1;
    }
    const total = Number(r.total_steps) - 1;
    if (total >= Number(r.current_step)) {
      const done: any = await queryDB("UPDATE approval_requests SET head_step_user_id = NULL, total_steps = ? WHERE id = ? AND status = 'pending' AND current_step = ? AND head_step_user_id = ?", [
        total,
        r.id,
        headStepNo(r),
        stored
      ]);
      if (!Number(done?.affectedRows)) return changed;
      Object.assign(r, { head_step_user_id: null, total_steps: total });
      const next = await getCurrentStepApprovers(r);
      for (const a of next) await tell(a.user_id, "Approval waiting on you", `${who}'s ${label} was waiting on ${oldName} — ${why}, so it moved on to you.`);
      await tellRequester("Your request moved", `Your ${label} was waiting on ${oldName} — ${why}. It moved on to ${next.map((a) => a.user_name).filter(Boolean).join(", ") || "the next approver"}.`);
      return changed + 1 + (await reconcileOneApproval(r));
    }
    const done: any = await queryDB(
      "UPDATE approval_requests SET head_step_user_id = NULL, supervisor_step_user_id = NULL, current_step = 1, total_steps = 1, awaiting_approver = 1 WHERE id = ? AND status = 'pending' AND current_step = ? AND head_step_user_id = ?",
      [r.id, headStepNo(r), stored]
    );
    if (!Number(done?.affectedRows)) return changed;
    for (const id of await superadminIds(requester)) {
      await tell(id, "No approver set", `${who}'s ${label} was waiting on ${oldName} — ${why} and nobody else is set. Set the Head of Department and it moves there by itself, or decide it yourself in Approve Application.`);
    }
    await tellRequester("Your request is waiting for an approver", `Your ${label} was waiting on ${oldName} — ${why}. HR has been asked to set your new approver.`);
    return changed + 1;
  }

  // Waiting on a Template Layer.
  if (r.template_id) {
    const layer = await templateLayerApprovers(r);
    const gone = await inactiveUserIds(layer.map((a) => a.user_id));
    const active = layer.filter((a) => !gone.has(a.user_id));
    const layerNo = Number(r.current_step);
    if (!active.length && !r.stuck_since) {
      // Only while it is still on this Layer.
      const done: any = await queryDB(
        "UPDATE approval_requests SET stuck_since = NOW() WHERE id = ? AND stuck_since IS NULL AND status = 'pending' AND current_step = ? AND adhoc_approver_id IS NULL",
        [r.id, Number(r.current_step)]
      );
      if (!Number(done?.affectedRows)) return changed;
      const who = await whoName();
      const names = layer.map((a) => a.user_name).filter(Boolean).join(", ");
      for (const id of await superadminIds(requester)) {
        await tell(
          id,
          "Approval stuck — nobody active on the Layer",
          `${who}'s ${label} is waiting on Layer ${layerNo}${names ? ` (${names})` : ""}, but nobody on that Layer is active any more. Add someone to the Layer in Approval Chain -> Templates and it goes to them, or decide it yourself in Approve Application.`
        );
      }
      return changed + 1;
    }
    if (active.length && r.stuck_since) {
      const done: any = await queryDB("UPDATE approval_requests SET stuck_since = NULL WHERE id = ? AND stuck_since IS NOT NULL AND status = 'pending' AND current_step = ?", [
        r.id,
        Number(r.current_step)
      ]);
      if (!Number(done?.affectedRows)) return changed;
      const who = await whoName();
      for (const a of active) if (a.user_id !== requester) await tell(a.user_id, "Approval waiting on you", `${who}'s ${label} is waiting on you (Layer ${layerNo}).`);
      return changed + 1;
    }
  }
  return changed;
}

async function getCurrentStepApprovers(request: any): Promise<{ user_id: number; user_name: string | null }[]> {
  // No approver yet: move it to a Supervisor / Template if one exists now,
  // else nobody (only a Superadmin's override can decide it).
  if (Number(request.awaiting_approver) === 1) {
    await rehomeAwaitingApprovals(Number(request.id));
    const fresh = ((await queryDB("SELECT * FROM approval_requests WHERE id = ?", [request.id])) || [])[0];
    if (!fresh || Number(fresh.awaiting_approver) === 1) return [];
    Object.assign(request, fresh);
  }
  // An ad-hoc approver added by this Layer's approver: only they can act
  // until they approve (it then comes back to this Layer).
  if (request.adhoc_approver_id) {
    const rows = await queryDB("SELECT id, name FROM users WHERE id = ?", [request.adhoc_approver_id]);
    return rows.length > 0 ? [{ user_id: Number(rows[0].id), user_name: rows[0].name }] : [];
  }
  const hasSupervisorStep = !!request.supervisor_step_user_id;
  // Nobody blocked / inactive / gone counts as an approver
  // (reconcilePendingApprovals moves the request on from them).
  if (hasSupervisorStep && Number(request.current_step) === 1) {
    const rows = await queryDB("SELECT id, name FROM users WHERE id = ?", [request.supervisor_step_user_id]);
    if (!rows.length || (await inactiveUserIds([Number(rows[0].id)])).size) return [];
    return [{ user_id: Number(rows[0].id), user_name: rows[0].name }];
  }
  if (onHeadStep(request)) {
    const rows = await queryDB("SELECT id, name FROM users WHERE id = ?", [request.head_step_user_id]);
    if (!rows.length || (await inactiveUserIds([Number(rows[0].id)])).size) return [];
    return [{ user_id: Number(rows[0].id), user_name: rows[0].name }];
  }
  if (request.template_id) {
    const rows = await templateLayerApprovers(request);
    const gone = await inactiveUserIds(rows.map((r) => r.user_id));
    return rows.filter((r) => !gone.has(r.user_id));
  }
  const chain = await getApprovalChain();
  const step = chain.find((s: any) => Number(s.step_order) === Number(request.current_step));
  return step ? [{ user_id: Number(step.user_id), user_name: step.user_name }] : [];
}

// True when a pending request's CURRENT step is a Template step whose
// approver_type is 'vehicle_maintainer' — used to word the "waiting on you"
// alert as an assign-a-vehicle task instead of an approval.
async function getCurrentTemplateStepType(request: any): Promise<string | null> {
  if (!request?.template_id) return null;
  const hasSupervisorStep = !!request.supervisor_step_user_id;
  if (hasSupervisorStep && Number(request.current_step) === 1) return null;
  if (onHeadStep(request)) return null;
  const templateStepOrder = Number(request.current_step) - autoStepCount(request);
  const steps = await queryDB("SELECT * FROM approval_template_steps");
  const step = steps.find((s: any) => Number(s.template_id) === Number(request.template_id) && Number(s.step_order) === templateStepOrder);
  return step ? step.approver_type || null : null;
}
async function isVehicleMaintainerStep(request: any): Promise<boolean> {
  return (await getCurrentTemplateStepType(request)) === "vehicle_maintainer";
}
// Same idea for an Asset Requisition whose current Layer is the Template's
// 'asset_fulfiller' Layer — that approver fulfills the items instead of
// approving them.
async function isAssetFulfillerStep(request: any): Promise<boolean> {
  return (await getCurrentTemplateStepType(request)) === "asset_fulfiller";
}
// Conveyance counterpart — a 'bill_claim' Template's last Layer set to
// 'conveyance_disburser': that approver pays the claim out (Bill + voucher)
// instead of only approving it. See performApprovalAction.
async function isConveyanceDisburserStep(request: any): Promise<boolean> {
  return (await getCurrentTemplateStepType(request)) === "conveyance_disburser";
}

// A small typed error so callers (both the Admin-queue route and the
// personal-queue route below) can map it to the right HTTP status without
// duplicating the status-picking logic.
class ApprovalActionError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

// Shared Approve/Reject logic (Part 4) — the actual step-advance/finalize
// work used by BOTH POST /api/approvals/:id/act (the Admin Panel's full
// queue, module-gated) and POST /api/my-approvals/:id/act (Part 4's personal
// "waiting on me" queue, open to ANY logged-in account regardless of Admin
// Panel access). Authorization is identical either way — a Superadmin may
// act at any step as an override; anyone else must be one of the CURRENT
// step's approvers (getCurrentStepApprovers), role='user' included — see the
// long design note on Part 4 above the personal-queue routes.
async function performApprovalAction(
  requestId: number,
  actorUser: { id: number; name: string; role: string },
  action: "approved" | "rejected" | "returned",
  remarks: string | null,
  billId: number | null,
  approvedAmount?: number | null,
  voucherNo?: string | null,
  // Bill Claims only: `claimVersion` = the claim version the
  // approver looked at (refused if the employee has edited it since);
  // `allowReclaim` = Reject, but let the employee edit and resubmit it.
  claimOpts: { claimVersion?: number | null; allowReclaim?: boolean } = {}
): Promise<{ status: string; current_step: number; billInfo: { bill_id: number; bill_item_id: number; voucher_no?: string } | null }> {
  const rows = await queryDB("SELECT * FROM approval_requests WHERE id = ?", [requestId]);
  if (rows.length === 0) throw new ApprovalActionError(404, "Approval request not found.");
  const request = rows[0];
  // A ride request whose start time (+ grace) has passed can't be approved.
  if (request.source_type === "vehicle_requisition") {
    await expireOverdueRides();
    const ride = await queryDB("SELECT status FROM vehicle_requisitions WHERE id = ?", [request.source_id]);
    if (ride.length > 0 && ride[0].status === "expired") {
      throw new ApprovalActionError(400, "This ride request has expired — its start time (plus the grace time) has passed.");
    }
  }
  if (request.status !== "pending") {
    throw new ApprovalActionError(400, `This request was already ${request.status}.`);
  }
  // A ride request is never turned down without saying why — the rider sees
  // the reason (Ride Status and the alert). Ride Requests already asked for
  // it; Approve Application and the API now must too.
  if (request.source_type === "vehicle_requisition" && action === "rejected" && !String(remarks || "").trim()) {
    throw new ApprovalActionError(400, "Write why this ride is rejected — the rider sees it.");
  }
  // An attendance correction for a day whose salary is already processed /
  // paid can't be approved (it would change a closed month) — checked before
  // anything is recorded, so the request is never left half-approved.
  if (request.source_type === "attendance_correction" && action === "approved") {
    const c: any = ((await queryDB("SELECT user_id, attendance_date FROM attendance_corrections WHERE id = ?", [request.source_id])) || [])[0];
    const closed = c ? await closedPayMonthFor(Number(c.user_id), String(c.attendance_date instanceof Date ? c.attendance_date.toLocaleDateString("en-CA") : c.attendance_date).slice(0, 10)) : null;
    if (closed) throw new ApprovalActionError(400, `${closedPayMonthMessage(closed)} Reject this request instead.`);
  }

  const currentApprovers = await getCurrentStepApprovers(request);
  const isAssignedApprover = currentApprovers.some((a) => Number(a.user_id) === Number(actorUser.id));
  if (actorUser.role !== "superadmin" && !isAssignedApprover) {
    throw new ApprovalActionError(403, "This request isn't waiting on you yet.");
  }

  // Ad-hoc approver (POST /api/my-approvals/:id/adhoc): their Approve only
  // hands the request back to the Layer that asked — it doesn't move on.
  // Reject / Return end the ad-hoc step and then work as usual.
  if (request.adhoc_approver_id) {
    const addedBy = Number(request.adhoc_added_by || 0);
    const cleared: any = await queryDB(
      "UPDATE approval_requests SET adhoc_approver_id = NULL, adhoc_added_by = NULL, adhoc_note = NULL WHERE id = ? AND status = 'pending' AND adhoc_approver_id = ?",
      [requestId, request.adhoc_approver_id]
    );
    if (cleared && cleared.affectedRows === 0) throw new ApprovalActionError(409, "Someone acted on this request a moment ago — reload it to see what happened.");
    request.adhoc_approver_id = null;
    request.adhoc_added_by = null;
    if (action === "approved") {
      let trail: any[] = [];
      try {
        trail = JSON.parse(request.actions_json || "[]");
      } catch {
        trail = [];
      }
      trail.push({
        step_order: Number(request.current_step),
        approver_id: actorUser.id,
        approver_name: actorUser.name,
        action: "approved",
        adhoc: true,
        remarks,
        acted_at: new Date().toISOString()
      });
      await queryDB("UPDATE approval_requests SET actions_json = ? WHERE id = ?", [JSON.stringify(trail), requestId]);
      if (addedBy > 0) notifyRecordChanged([addedBy], { relatedType: request.source_type, relatedId: Number(request.source_id) });
      return { status: "pending", current_step: Number(request.current_step), billInfo: null };
    }
  }

  // Bill Claim review rules (Bill Claim Policy -> Editing & review).
  let claimPolicy: any = null;
  if (request.source_type === "bill_claim") {
    claimPolicy = await loadBillClaimPolicy(queryDB);
    if (claimOpts.claimVersion != null) {
      const v = await queryDB("SELECT version FROM bill_claims WHERE id = ?", [request.source_id]);
      if (v.length > 0 && Number(v[0].version || 1) !== Number(claimOpts.claimVersion)) {
        throw new ApprovalActionError(409, "The employee changed this claim after you opened it — reload it and check the changes first.");
      }
    }
    if ((action === "returned" || action === "rejected") && claimPolicy.decision_reason_required && !remarks) {
      throw new ApprovalActionError(400, `Write a reason for the ${action === "returned" ? "Return" : "Rejection"} — the employee sees it.`);
    }
    if (action === "returned" && !claimPolicy.allow_return) {
      throw new ApprovalActionError(400, "Returning claims is turned off in the Bill Claim Policy.");
    }
  } else if (action === "returned") {
    throw new ApprovalActionError(400, "Only a Bill Claim can be returned for correction.");
  }

  // Return for correction: the claim goes back to the employee (out of every
  // queue) and, once they resubmit, starts again from Layer 1.
  if (action === "returned") {
    let trail: any[] = [];
    try {
      trail = JSON.parse(request.actions_json || "[]");
    } catch {
      trail = [];
    }
    trail.push({
      step_order: Number(request.current_step),
      approver_id: actorUser.id,
      approver_name: actorUser.name,
      action: "returned",
      remarks,
      acted_at: new Date().toISOString()
    });
    const back: any = await queryDB(
      "UPDATE approval_requests SET status = 'returned', current_step = 1, stuck_since = NULL, actions_json = ? WHERE id = ? AND status = 'pending' AND current_step = ?",
      [JSON.stringify(trail), requestId, Number(request.current_step)]
    );
    if (back && back.affectedRows === 0) throw new ApprovalActionError(409, "Someone acted on this request a moment ago — reload it to see what happened.");
    await queryDB("UPDATE bill_claims SET edit_state = 'returned', return_reason = ?, approved_amount = NULL WHERE id = ?", [remarks, request.source_id]);
    await recordClaimHistory(queryDB, Number(request.source_id), "returned", { id: actorUser.id, name: actorUser.name }, remarks);
    try {
      const ucRows = await queryDB("SELECT id, user_id, filed_by FROM bill_claims WHERE id = ?", [request.source_id]);
      const uc = ucRows[0];
      const notifyIds = [...new Set([Number(uc?.user_id), Number(uc?.filed_by || 0)].filter((x) => x > 0))];
      for (const uid of notifyIds) {
        await createAlert(queryDB, {
          userId: uid,
          type: "bill_claim",
          title: "Bill Claim Returned",
          message: `${actorUser.name} returned Bill Claim #${request.source_id} for correction${remarks ? `: ${remarks}` : "."} Edit it and submit it again.`,
          relatedType: "bill_claim",
          relatedId: Number(request.source_id)
        });
      }
    } catch (alertErr: any) {
      console.warn("⚠️ Could not notify about returned Bill Claim #" + request.source_id + ": " + alertErr.message);
    }
    return { status: "returned", current_step: 1, billInfo: null };
  }
  // The Conveyance Disburser Layer pays out as it approves: the claim gets its
  // own new Bill (never folded into an existing one) and that Bill is marked
  // disbursed in the same action.
  const disburseOnApprove =
    request.source_type === "bill_claim" &&
    action === "approved" &&
    Number(request.current_step) >= Number(request.total_steps) &&
    (await isConveyanceDisburserStep(request));

  let actions: any[] = [];
  try {
    actions = JSON.parse(request.actions_json || "[]");
  } catch {
    actions = [];
  }

  // Approved Amount history (for the Admin's Bill Claim "History" —
  // ConveyanceBillPanel.tsx's AdminBillClaimDetailModal): only meaningful for a
  // 'bill_claim' Approve. Records the amount THIS Layer actually decided
  // (whatever was submitted, or whatever was already on record if they left
  // it untouched) and whether that's a change from what was on record
  // immediately before this action — so "who approved" and "how many times
  // was the Approved Amount edited" can both be read straight off the
  // actions trail already stored per request, without a separate history
  // table.
  let actionApprovedAmount: number | null = null;
  let actionAmountEdited = false;
  if (request.source_type === "bill_claim" && action === "approved") {
    const ucRows = await queryDB("SELECT amount, approved_amount FROM bill_claims WHERE id = ?", [request.source_id]);
    if (ucRows.length > 0) {
      // Checked before anything is written, so a refused amount leaves the
      // request exactly where it was.
      if (approvedAmount != null) {
        if (!Number.isFinite(Number(approvedAmount)) || Number(approvedAmount) <= 0) {
          throw new ApprovalActionError(400, "Approved Amount must be a positive number.");
        }
        try {
          assertWithinApprovedCap(ucRows[0], Number(approvedAmount));
        } catch (capErr: any) {
          throw new ApprovalActionError(400, capErr.message);
        }
      }
      const priorAmount = ucRows[0].approved_amount != null ? Number(ucRows[0].approved_amount) : Number(ucRows[0].amount);
      actionApprovedAmount = approvedAmount != null ? Number(approvedAmount) : priorAmount;
      actionAmountEdited = actionApprovedAmount !== priorAmount;
    }
  }

  actions.push({
    step_order: Number(request.current_step),
    approver_id: actorUser.id,
    approver_name: actorUser.name,
    action,
    remarks,
    acted_at: new Date().toISOString(),
    ...(actionApprovedAmount != null ? { approved_amount: actionApprovedAmount, amount_edited: actionAmountEdited } : {})
  });

  let newStatus = request.status;
  let newStep = Number(request.current_step);
  if (action === "rejected") {
    newStatus = "rejected";
  } else if (Number(request.current_step) >= Number(request.total_steps)) {
    newStatus = "approved";
  } else {
    newStep = Number(request.current_step) + 1;
  }

  // Only if nobody acted on this step meanwhile (two approvers, a
  // double-click): the second one changes nothing and runs no side effects.
  // A new Layer (or the end): whether it is stuck is worked out afresh.
  const moved: any = await queryDB("UPDATE approval_requests SET status = ?, current_step = ?, stuck_since = NULL, actions_json = ? WHERE id = ? AND status = 'pending' AND current_step = ?", [
    newStatus,
    newStep,
    JSON.stringify(actions),
    requestId,
    Number(request.current_step)
  ]);
  if (moved && moved.affectedRows === 0) throw new ApprovalActionError(409, "Someone acted on this request a moment ago — reload it to see what happened.");
  // Bill Claim: keep this approver's signature with this approval
  // (Bill Claim Policy -> "Put each approver's signature…"); never blocks the approval.
  if (request.source_type === "bill_claim" && action === "approved" && claimPolicy?.approver_signature) {
    try {
      const sig: any[] = (await queryDB("SELECT image FROM user_signatures WHERE user_id = ?", [actorUser.id])) || [];
      if (sig[0]?.image) {
        await queryDB(
          "INSERT INTO claim_approval_signatures (approval_request_id, step_order, approver_user_id, image, signed_at) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE image = VALUES(image), signed_at = VALUES(signed_at)",
          [requestId, Number(request.current_step), actorUser.id, sig[0].image, new Date()]
        );
      }
    } catch (sigErr: any) {
      console.warn("⚠️ Could not keep the approver's signature for approval #" + requestId + ": " + sigErr.message);
    }
  }
  // Open pages of the requester (Ride Status, My Leave…) and the approver's
  // other tabs refresh at once, even when this layer sends no alert.
  notifyRecordChanged([Number(request.requested_by), Number(actorUser.id)], { type: "approval", relatedType: request.source_type, relatedId: Number(request.source_id) });

  // Only a 'bill_claim' request actually gates something further — a
  // Bill Claim only becomes a real Bill line item the moment its
  // request finishes 'approved' here (the LAST step), and is freed up again
  // the moment it's 'rejected' (at any step). Attendance/Check In/Out are
  // already recorded regardless — this Approval Workflow is purely their
  // review trail — so nothing further happens for those.
  let billInfo: { bill_id: number; bill_item_id: number; voucher_no?: string } | null = null;
  if (request.source_type === "bill_claim") {
    try {
      if (newStatus === "approved") {
        billInfo = await finalizeBillClaimApproval(Number(request.source_id), actorUser.id, disburseOnApprove ? null : billId, remarks, approvedAmount);
        if (disburseOnApprove) {
          billInfo.voucher_no = await disburseConveyanceBill(queryDB, createAlert, todayInDhaka, billInfo.bill_id, actorUser.id, voucherNo);
        }
      } else if (newStatus === "rejected") {
        await rejectBillClaimRecord(Number(request.source_id), actorUser.id, remarks, !!claimOpts.allowReclaim && !!claimPolicy?.allow_reclaim_on_reject, actorUser.name);
      } else if (action === "approved" && approvedAmount != null) {
        // Approved on a NON-final step (e.g. the Supervisor auto-layer at
        // step 1 of a multi-step chain) with an Approved Amount edit — same
        // capability the last step already had, just recorded as a running
        // draft instead of finalizing a Bill line item yet. See
        // updateBillClaimApprovedAmountDraft.
        await updateBillClaimApprovedAmountDraft(Number(request.source_id), approvedAmount);
      }
    } catch (finalizeErr: any) {
      // The Approval Request itself already recorded above — surface the
      // Bill-side problem (e.g. a stale bill_id) without pretending the
      // approval action never happened.
      throw new ApprovalActionError(400, finalizeErr.message || "Approved, but could not attach this claim to a Bill.");
    }
  } else if (request.source_type === "attendance_correction") {
    try {
      if (newStatus === "approved") {
        await finalizeAttendanceCorrection(Number(request.source_id), actorUser.id, remarks);
      } else if (newStatus === "rejected") {
        await rejectAttendanceCorrection(Number(request.source_id), actorUser.id, remarks);
      }
    } catch (finalizeErr: any) {
      throw new ApprovalActionError(400, finalizeErr.message || "Approved, but could not apply this Attendance Correction.");
    }
  } else if (request.source_type === "leave_application") {
    try {
      if (newStatus === "approved") {
        await finalizeLeaveApplicationApproval(Number(request.source_id), actorUser.id, remarks);
      } else if (newStatus === "rejected") {
        await rejectLeaveApplicationRecord(Number(request.source_id), actorUser.id, remarks);
      }
    } catch (finalizeErr: any) {
      throw new ApprovalActionError(400, finalizeErr.message || "Approved, but could not finalize this Leave Application.");
    }
  } else if (request.source_type === "asset_requisition") {
    try {
      if (newStatus === "approved") {
        await finalizeAssetRequisitionApproval(Number(request.source_id), actorUser.id, remarks);
      } else if (newStatus === "rejected") {
        await rejectAssetRequisitionRecord(Number(request.source_id), actorUser.id, remarks);
      }
    } catch (finalizeErr: any) {
      throw new ApprovalActionError(400, finalizeErr.message || "Approved, but could not finalize this Asset Requisition.");
    }
    // Requisition history — the final approve/reject already alert the
    // requester above, so only an intermediate Layer's approval notifies.
    const layerLabel = `Layer ${actions[actions.length - 1].step_order} of ${request.total_steps}`;
    await logAssetRequisitionEvent(queryDB, createAlert, {
      requisitionId: Number(request.source_id),
      actor: actorUser,
      action: action === "rejected" ? "rejected" : newStatus === "approved" ? "approved" : "approved_step",
      message:
        action === "rejected"
          ? `${actorUser.name} rejected the requisition (${layerLabel})${remarks ? `: ${remarks}` : "."}`
          : newStatus === "approved"
            ? `${actorUser.name} gave the final approval (${layerLabel})${remarks ? `: ${remarks}` : "."}`
            : `${actorUser.name} approved ${layerLabel}${remarks ? `: ${remarks}` : ""} — now with the next approver.`,
      details: remarks ? { remarks } : undefined,
      notify: newStatus === "pending"
    });
  } else if (request.source_type === "vehicle_requisition") {
    try {
      if (newStatus === "approved") {
        await finalizeVehicleRequisitionApproval(Number(request.source_id), actorUser.id, remarks);
      } else if (newStatus === "rejected") {
        await rejectVehicleRequisitionRecord(Number(request.source_id), actorUser.id, remarks);
      }
    } catch (finalizeErr: any) {
      throw new ApprovalActionError(400, finalizeErr.message || "Approved, but could not finalize this Vehicle Requisition.");
    }
  } else if (request.source_type === "mobile_limit_request") {
    try {
      if (newStatus === "approved") {
        await finalizeMobileLimitRequest(queryDB, createAlert, Number(request.source_id), actorUser.id, remarks);
      } else if (newStatus === "rejected") {
        await rejectMobileLimitRequest(queryDB, createAlert, Number(request.source_id), actorUser.id, remarks);
      }
    } catch (finalizeErr: any) {
      throw new ApprovalActionError(400, finalizeErr.message || "Approved, but could not change this SIM's limit.");
    }
  } else if (request.source_type === "advance_request") {
    // With a Template the chain's final Approve lends the money; with only a
    // Supervisor it's a recommendation and Payroll decides (LoanRequestRoutes.ts).
    try {
      if (newStatus === "approved") {
        if (request.template_id) await finalizeAdvanceRequest(queryDB, createAlert, Number(request.source_id), actorUser.id, remarks);
        else await recommendAdvanceRequest(queryDB, createAlert, getAdminModules, Number(request.source_id), actorUser.name || "The approver");
      } else if (newStatus === "rejected") {
        await rejectAdvanceRequest(queryDB, createAlert, Number(request.source_id), actorUser.id, remarks);
      }
    } catch (finalizeErr: any) {
      throw new ApprovalActionError(400, finalizeErr.message || "Approved, but could not create this loan.");
    }
  }

  return { status: newStatus, current_step: newStep, billInfo };
}

// Attaches { check_in_approval, check_out_approval } (each either null — no chain
// was configured for that event — or { status, current_step, total_steps }) onto a
// set of Attendance or Claims rows, so the User/Admin screens can show a
// Pending/Approved/Rejected badge next to a check-in/out without a separate call.
// Returns a NEW array; never mutates the rows passed in.
async function attachApprovalStatuses(sourceType: "attendance" | "claim", rows: any[]): Promise<any[]> {
  if (rows.length === 0) return rows;
  let requests: any[] = [];
  try {
    requests = await queryDB("SELECT * FROM approval_requests WHERE source_type = ?", [sourceType]);
  } catch {
    requests = [];
  }
  const byRow = new Map<number, { check_in?: any; check_out?: any }>();
  for (const r of requests) {
    const key = Number(r.source_id);
    const entry = byRow.get(key) || {};
    (entry as any)[r.event_type === "check_in" ? "check_in" : "check_out"] = r;
    byRow.set(key, entry);
  }
  const summarize = (r: any) => (r ? { status: r.status, current_step: r.current_step, total_steps: r.total_steps } : null);
  return rows.map((row: any) => {
    const entry = byRow.get(Number(row.id));
    return {
      ...row,
      check_in_approval: summarize(entry?.check_in),
      check_out_approval: summarize(entry?.check_out)
    };
  });
}

// Same idea as attachApprovalStatuses above, but for User Claims (Conveyance Bill
// Claim) — only ONE Approval Request per claim (event_type 'submit'), not a
// check-in/check-out pair, so this attaches a single `approval` field instead.
// Also resolves current_approver_name (who the request is sitting with right
// now, while still 'pending') and the request's actions trail — same
// enrichment attachAttendanceCorrectionApproval does for Timesheet — so a User
// can tell exactly which Layer their Bill Claim is waiting on.
async function attachBillClaimApproval(rows: any[]): Promise<any[]> {
  if (rows.length === 0) return rows;
  let requests: any[] = [];
  try {
    requests = await queryDB("SELECT * FROM approval_requests WHERE source_type = ?", ["bill_claim"]);
  } catch {
    requests = [];
  }
  const byId = new Map<number, any>(requests.map((r: any) => [Number(r.source_id), r]));
  return Promise.all(
    rows.map(async (row: any) => {
      const r = byId.get(Number(row.id));
      if (!r) return { ...row, approval: null };
      const currentApprovers = r.status === "pending" ? await getCurrentStepApprovers(r) : [];
      let actions: any[] = [];
      try {
        actions = JSON.parse(r.actions_json || "[]");
      } catch {
        actions = [];
      }
      return {
        ...row,
        approval: {
          status: r.status,
          current_step: r.current_step,
          total_steps: r.total_steps,
          current_approver_name: currentApprovers.length > 0 ? currentApprovers.map((a) => a.user_name || `User #${a.user_id}`).join(" or ") : null,
          // No Supervisor and no Template yet (getCurrentStepApprovers has
          // already moved it if one exists now).
          no_approver: r.status === "pending" && Number(r.awaiting_approver) === 1,
          actions
        }
      };
    })
  );
}

// Same idea as attachBillClaimApproval above, but for Attendance Correction
// requests (single Approval Request per request, event_type 'submit').
// Additionally resolves current_approver_name (who the request is sitting
// with right now, while still 'pending') and the request's actions trail —
// same enrichment GET /api/approvals does for the Admin queue — so Timesheet
// can tell the User exactly which link of the chain a correction is waiting
// on, or who approved/rejected it and any remarks they left, without a
// separate Admin-only call.
async function attachAttendanceCorrectionApproval(rows: any[]): Promise<any[]> {
  if (rows.length === 0) return rows;
  let requests: any[] = [];
  try {
    requests = await queryDB("SELECT * FROM approval_requests WHERE source_type = ?", ["attendance_correction"]);
  } catch {
    requests = [];
  }
  const byId = new Map<number, any>(requests.map((r: any) => [Number(r.source_id), r]));
  return Promise.all(
    rows.map(async (row: any) => {
      const r = byId.get(Number(row.id));
      if (!r) return { ...row, approval: null };
      // Dynamic Approval Engine (Part 3) — getCurrentStepApprovers resolves
      // this from the Template if r.template_id is set, else falls back to
      // the OLD single-approver global chain exactly as before.
      const currentApprovers = r.status === "pending" ? await getCurrentStepApprovers(r) : [];
      let actions: any[] = [];
      try {
        actions = JSON.parse(r.actions_json || "[]");
      } catch {
        actions = [];
      }
      return {
        ...row,
        approval: {
          status: r.status,
          current_step: r.current_step,
          total_steps: r.total_steps,
          current_approver_name: currentApprovers.length > 0 ? currentApprovers.map((a) => a.user_name || `User #${a.user_id}`).join(" or ") : null,
          no_approver: r.status === "pending" && Number(r.awaiting_approver) === 1,
          actions
        }
      };
    })
  );
}

// Actually applies an Approved Attendance Correction's requested In/Out Time
// onto the `attendance` table — updating that day's row if one already exists
// (e.g. only the Out Time was missing) or creating it fresh (the day was fully
// Absent). Shared by two callers: POST /api/attendance/corrections/:id/decision
// (the no-chain-configured / legacy single-step path) and
// POST /api/approvals/:id/act (the moment the LAST step of a configured chain
// approves an 'attendance_correction' request). Throws on any problem —
// callers decide how to surface that.
async function finalizeAttendanceCorrection(correctionId: number, approvedBy: number, remarks: string | null) {
  const rows = await queryDB("SELECT * FROM attendance_corrections WHERE id = ?", [correctionId]);
  if (rows.length === 0) throw new Error("Correction request not found");
  const c = rows[0];
  if (c.status !== "pending") throw new Error("This request has already been reviewed.");
  {
    const closed = await closedPayMonthFor(Number(c.user_id), toDateOnlyString(c.attendance_date) || "");
    if (closed) throw new Error(closedPayMonthMessage(closed));
  }

  const existing = await queryDB("SELECT * FROM attendance WHERE user_id = ? AND project_id = ? AND attendance_date = ?", [
    c.user_id,
    c.project_id,
    c.attendance_date
  ]);
  // An off-site In never moves the day's In later: if an In at the same time or
  // earlier already counts (a Project In or the office machine), that one stays
  // and only the Out (if any) is applied (OffsiteReconcile.ts).
  let keptEarlierIn: Date | null = null;
  if (Number(c.offsite_in) === 1 && c.requested_check_in_at) {
    const valid = await validInFor(queryDB, Number(c.user_id), toDateOnlyString(c.attendance_date) || "");
    if (valid && valid.at.getTime() <= new Date(c.requested_check_in_at).getTime()) {
      keptEarlierIn = valid.at;
      c.requested_check_in_at = null;
    }
  }
  // An off-site In / Out (AttendanceRoutes.ts offsitePunch) also brings the
  // place it was given; an ordinary correction has none and changes no place.
  const offIn = Number(c.offsite_in) === 1 && c.requested_check_in_at;
  const offOut = Number(c.offsite_out) === 1 && c.requested_check_out_at;
  const inGeo = offIn ? [c.in_lat, c.in_lng, c.in_distance_m] : [null, null, null];
  const outGeo = offOut ? [c.out_lat, c.out_lng, c.out_distance_m] : [null, null, null];
  const inNote = offIn ? `Off-site: ${c.in_place || "outside the project area"} (approved)` : null;
  const outNote = offOut ? `Off-site: ${c.out_place || "outside the project area"} (approved)` : null;
  const inPlace = offIn ? String(c.in_place || "Outside the project area").slice(0, 255) : null;
  const outPlace = offOut ? String(c.out_place || "Outside the project area").slice(0, 255) : null;
  if (existing.length > 0) {
    await queryDB(
      `UPDATE attendance SET check_in_at = COALESCE(?, check_in_at), check_out_at = COALESCE(?, check_out_at),
              check_in_lat = COALESCE(?, check_in_lat), check_in_lng = COALESCE(?, check_in_lng), check_in_distance_m = COALESCE(?, check_in_distance_m),
              check_in_remarks = COALESCE(?, check_in_remarks),
              check_out_lat = COALESCE(?, check_out_lat), check_out_lng = COALESCE(?, check_out_lng), check_out_distance_m = COALESCE(?, check_out_distance_m),
              check_out_remarks = COALESCE(?, check_out_remarks),
              check_in_place = CASE WHEN ? THEN ? WHEN ? IS NOT NULL THEN NULL ELSE check_in_place END,
              check_out_place = CASE WHEN ? THEN ? WHEN ? IS NOT NULL THEN NULL ELSE check_out_place END,
              check_out_project_id = CASE WHEN ? THEN NULL ELSE check_out_project_id END
        WHERE id = ?`,
      // Off-site: the real place (and no other Project's name for the Out);
      // an ordinary correction of that time drops an old off-site place.
      [c.requested_check_in_at, c.requested_check_out_at, ...inGeo, inNote, ...outGeo, outNote,
        offIn ? 1 : 0, inPlace, c.requested_check_in_at,
        offOut ? 1 : 0, outPlace, c.requested_check_out_at,
        offOut ? 1 : 0,
        existing[0].id]
    );
  } else if (c.requested_check_in_at || c.requested_check_out_at) {
    await queryDB(
      `INSERT INTO attendance (user_id, project_id, attendance_date, check_in_at, check_out_at,
                               check_in_lat, check_in_lng, check_in_distance_m, check_in_remarks, check_out_lat, check_out_lng, check_out_distance_m, check_out_remarks,
                               check_in_place, check_out_place)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [c.user_id, c.project_id, c.attendance_date, c.requested_check_in_at, c.requested_check_out_at, ...inGeo, inNote, ...outGeo, outNote, inPlace, outPlace]
    );
  }

  // Keep what the day had before (none when there was no row) for the
  // request's "was → asked for".
  await queryDB("UPDATE attendance_corrections SET prev_recorded = 1, prev_check_in_at = ?, prev_check_out_at = ? WHERE id = ?", [
    existing[0]?.check_in_at ?? null,
    existing[0]?.check_out_at ?? null,
    correctionId
  ]).catch(() => undefined);
  await queryDB("UPDATE attendance_corrections SET status = 'approved', admin_remarks = ?, reviewed_by = ?, reviewed_at = NOW() WHERE id = ?", [
    keptEarlierIn
      ? `${remarks ? remarks + " " : ""}[In kept at the earlier time already counted: ${keptEarlierIn.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Dhaka" })}]`
      : remarks,
    approvedBy,
    correctionId
  ]);
  await createAlert(queryDB, {
    userId: Number(c.user_id),
    type: "hr_action",
    title: offIn || offOut ? "Off-site Attendance Approved" : "Attendance Correction Approved",
    message:
      offIn || offOut
        ? `Your off-site attendance for ${toDateOnlyString(c.attendance_date)} was approved — it now counts as attendance.${remarks ? ` Note: ${remarks}` : ""}`
        : `Your attendance correction for ${toDateOnlyString(c.attendance_date)} was approved — the Timesheet now shows the corrected time.${remarks ? ` Note: ${remarks}` : ""}`,
    relatedType: "attendance_correction",
    relatedId: Number(correctionId)
  }).catch(() => {});
}

// Timesheet -> Correct Attendance: tells the first step's approver(s) a
// correction is waiting on them (Leave does the same with
// notifyLeaveFirstApprovers). Later steps are told by ApprovalRoutes.ts's
// notifyNextStepApprovers.
async function notifyAttendanceCorrectionFirstApprovers(correctionId: number) {
  try {
    const [rows, requests] = await Promise.all([
      queryDB("SELECT * FROM attendance_corrections WHERE id = ?", [correctionId]),
      queryDB("SELECT * FROM approval_requests WHERE source_type = 'attendance_correction' AND source_id = ? AND status = 'pending'", [correctionId])
    ]);
    const c = rows[0];
    const request = requests[0];
    if (!c || !request || Number(request.awaiting_approver)) return;
    const who: any[] = (await queryDB("SELECT name FROM users WHERE id = ?", [c.user_id])) || [];
    const hm = (v: any) => (v ? String(v).replace("T", " ").slice(11, 16) : "");
    const times = [c.requested_check_in_at ? `In ${hm(c.requested_check_in_at)}` : "", c.requested_check_out_at ? `Out ${hm(c.requested_check_out_at)}` : ""].filter(Boolean).join(", ");
    for (const a of await getCurrentStepApprovers(request)) {
      if (Number(a.user_id) === Number(c.user_id)) continue;
      await createAlert(queryDB, {
        userId: a.user_id,
        type: "hr_action",
        title: Number(c.offsite_in) || Number(c.offsite_out) ? "Off-site Attendance Awaiting Your Approval" : "Attendance Correction Awaiting Your Approval",
        message:
          Number(c.offsite_in) || Number(c.offsite_out)
            ? `${who[0]?.name || "An employee"} gave attendance from outside their project area on ${toDateOnlyString(c.attendance_date)}${times ? ` (${times})` : ""} — ${c.in_place || c.out_place || "off-site"}. It counts only once approved.`
            : `${who[0]?.name || "An employee"} asked to correct their attendance for ${toDateOnlyString(c.attendance_date)}${times ? ` (${times})` : ""}. Please review it.`,
        relatedType: "attendance_correction",
        relatedId: Number(correctionId)
      }).catch(() => {});
    }
  } catch (err: any) {
    console.warn("⚠️ Could not notify the approver(s) for Attendance Correction #" + correctionId + ": " + err.message);
  }
}

// Rejects an Attendance Correction request — never touches `attendance` at all.
// Shared by the same two callers as finalizeAttendanceCorrection above.
async function rejectAttendanceCorrection(correctionId: number, rejectedBy: number, remarks: string | null) {
  await queryDB("UPDATE attendance_corrections SET status = 'rejected', admin_remarks = ?, reviewed_by = ?, reviewed_at = NOW() WHERE id = ?", [
    remarks,
    rejectedBy,
    correctionId
  ]);
  const rows: any[] = (await queryDB("SELECT user_id, attendance_date FROM attendance_corrections WHERE id = ?", [correctionId])) || [];
  if (rows[0]) {
    await createAlert(queryDB, {
      userId: Number(rows[0].user_id),
      type: "hr_action",
      title: "Attendance Correction Rejected",
      message: `Your attendance correction for ${toDateOnlyString(rows[0].attendance_date)} was rejected.${remarks ? ` Reason: ${remarks}` : ""}`,
      relatedType: "attendance_correction",
      relatedId: Number(correctionId)
    }).catch(() => {});
  }
}

// Sets an Asset Requisition to 'approved' once every step of its Approval
// Workflow has signed off (Layer 1 defaults to the requester's own
// Supervisor per the Asset Management flowchart, Layer 2+ is whatever
// Template a Superadmin built for request_type 'asset' — see
// createTemplateApprovalRequest), or immediately on submit when neither a
// Supervisor nor a Template resolve (autoApproved). Approving here does NOT
// hand over an asset yet — IT/Admin still has to pick a specific inventory
// item via POST /api/assets/requisitions/:id/fulfill. Shared by
// performApprovalAction's 'asset_requisition' branch and the auto-approve
// path on POST /api/assets/requisitions.
async function finalizeAssetRequisitionApproval(requisitionId: number, approvedBy: number, remarks: string | null) {
  const rows = await queryDB("SELECT * FROM asset_requisitions WHERE id = ?", [requisitionId]);
  if (rows.length === 0) throw new Error("Requisition not found");
  const r = rows[0];
  if (r.status !== "pending") throw new Error("This requisition has already been reviewed.");
  await queryDB(
    "UPDATE asset_requisitions SET status = 'approved', admin_decided_by = ?, admin_decided_at = NOW() WHERE id = ?",
    [approvedBy, requisitionId]
  );
  await createAlert(queryDB, {
    userId: r.employee_user_id,
    type: "asset_requisition",
    title: "Requisition Approved",
    message: `Your ${r.asset_category} request was approved and will be dispatched shortly.`,
    relatedType: "asset_requisition",
    relatedId: requisitionId
  });
}

// Rejects an Asset Requisition at ANY step — never touches inventory.
// Shared by the same two callers as finalizeAssetRequisitionApproval above.
async function rejectAssetRequisitionRecord(requisitionId: number, rejectedBy: number, remarks: string | null) {
  const rows = await queryDB("SELECT * FROM asset_requisitions WHERE id = ?", [requisitionId]);
  if (rows.length === 0) throw new Error("Requisition not found");
  const r = rows[0];
  await queryDB(
    "UPDATE asset_requisitions SET status = 'rejected', admin_decided_by = ?, admin_decided_at = NOW(), rejection_reason = ? WHERE id = ?",
    [rejectedBy, remarks || "Rejected", requisitionId]
  );
  await createAlert(queryDB, {
    userId: r.employee_user_id,
    type: "asset_requisition",
    title: "Requisition Rejected",
    message: `Your ${r.asset_category} request was rejected.${remarks ? " Reason: " + remarks : ""}`,
    relatedType: "asset_requisition",
    relatedId: requisitionId
  });
}

// Sets a Vehicle Requisition to 'approved' once its Approval Workflow's
// single "HR/Admin Review" layer (the flowchart's only decision diamond —
// see LAYER_NAMES in ApprovalTemplateManager.tsx / request_type 'vehicle')
// signs off, or immediately on submit when no Template/Supervisor resolves
// at all (autoApproved). Approving here does NOT assign a vehicle+driver
// yet — IT/Admin still has to do that via PUT
// /api/vehicles/requisitions/:id/assign (VehicleManagementRoutes.ts), same
// two-step shape as finalizeAssetRequisitionApproval/POST .../fulfill above.
// Shared by performApprovalAction's 'vehicle_requisition' branch and the
// auto-approve path on POST /api/vehicles/requisitions.
// Expires waiting ride requests whose start time + grace has passed (see
// VehicleManagementRoutes.ts) — bound once the routes register; called
// before any approval action on a ride so an expired one can't be approved.
let expireOverdueRides: () => Promise<void> = async () => {};

async function finalizeVehicleRequisitionApproval(requisitionId: number, approvedBy: number, remarks: string | null) {
  const rows = await queryDB("SELECT * FROM vehicle_requisitions WHERE id = ?", [requisitionId]);
  if (rows.length === 0) throw new Error("Requisition not found");
  const r = rows[0];
  if (r.status !== "pending") throw new Error("This requisition has already been reviewed.");
  // Every SET value is its own `?` placeholder (no NOW()/literal mixed in) —
  // vehicle_requisitions is registered as a GENERIC_TABLES entry in
  // memoryDbFallback.ts (see VehicleManagementRoutes.ts's own top comment),
  // whose UPDATE simulator maps SET columns to params positionally; a
  // literal value in the SET clause desyncs that mapping for every column
  // after it (caught by the in-memory smoke test — see this function's
  // commit message).
  await queryDB("UPDATE vehicle_requisitions SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?", [
    "approved",
    approvedBy,
    new Date(),
    requisitionId
  ]);
  await createAlert(queryDB, {
    userId: r.employee_user_id,
    type: "vehicle_requisition",
    title: "Ride Request Approved",
    message: `Your ride request (${r.pickup_location} → ${r.destination}) was approved — a vehicle and driver will be assigned shortly.`,
    relatedType: "vehicle_requisition",
    relatedId: requisitionId
  });
}

// Rejects a Vehicle Requisition at ANY step (the flowchart's "গাড়ির
// অ্যাভেইলেবিলিটি চেক -> না -> ক্যানসেল" branch) — never touches vehicle
// inventory. Shared by the same two callers as
// finalizeVehicleRequisitionApproval above.
async function rejectVehicleRequisitionRecord(requisitionId: number, rejectedBy: number, remarks: string | null) {
  const rows = await queryDB("SELECT * FROM vehicle_requisitions WHERE id = ?", [requisitionId]);
  if (rows.length === 0) throw new Error("Requisition not found");
  const r = rows[0];
  await queryDB(
    "UPDATE vehicle_requisitions SET status = ?, decided_by = ?, decided_at = ?, rejection_reason = ? WHERE id = ?",
    ["rejected", rejectedBy, new Date(), remarks || "Rejected", requisitionId]
  );
  await createAlert(queryDB, {
    userId: r.employee_user_id,
    type: "vehicle_requisition",
    title: "Ride Request Rejected",
    message: `Your ride request (${r.pickup_location} → ${r.destination}) was rejected.${remarks ? " Reason: " + remarks : ""}`,
    relatedType: "vehicle_requisition",
    relatedId: requisitionId
  });
}

// Actually attaches an Approved User Claim onto a Conveyance Bill as a line item
// (creating a new Bill for that User if billId isn't given) and flips the claim to
// 'approved'. Shared by two callers: POST /api/bill-claims/:id/decision (the
// no-chain-configured / legacy single-step path) and POST /api/approvals/:id/act
// (the moment the LAST step of a configured chain approves a 'bill_claim'
// request). Throws on any problem — callers decide how to surface that.
async function finalizeBillClaimApproval(
  billClaimId: number,
  approvedBy: number,
  billId: number | null,
  remarks: string | null,
  approvedAmount?: number | null
) {
  const rows = await queryDB("SELECT * FROM bill_claims WHERE id = ?", [billClaimId]);
  if (rows.length === 0) throw new Error("Claim not found");
  const uc = rows[0];
  if (uc.status !== "pending") throw new Error("This claim has already been reviewed.");

  // Approver may partially approve — Approved Amount must be a positive number
  // no greater than what was actually claimed. Falls back to whatever an
  // EARLIER Layer already set as a running draft (see
  // updateBillClaimApprovedAmountDraft — e.g. the Supervisor auto-layer
  // editing it at step 1 of a multi-step chain), and only falls back further
  // to the full Claim Amount when nobody has touched it yet (also covers the
  // legacy /api/bill-claims/:id/decision path, which never supports partial
  // approval).
  let finalAmount = uc.approved_amount != null ? Number(uc.approved_amount) : Number(uc.amount);
  if (approvedAmount != null) {
    const amt = Number(approvedAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      throw new Error("Approved Amount must be a positive number.");
    }
    assertWithinApprovedCap(uc, amt);
    finalAmount = amt;
  }

  let targetBillId = billId;
  if (targetBillId) {
    const bills = await queryDB("SELECT * FROM conveyance_bills WHERE id = ?", [targetBillId]);
    if (bills.length === 0) throw new Error("Bill not found");
    if (Number(bills[0].user_id) !== Number(uc.user_id)) {
      throw new Error("That Bill belongs to a different User than this Claim.");
    }
  } else {
    const created = await queryDB(
      "INSERT INTO conveyance_bills (user_id, bill_date, remarks, created_by) VALUES (?, CURDATE(), ?, ?)",
      [uc.user_id, "Auto-created from an approved Bill Claim", approvedBy]
    );
    targetBillId = created.insertId;
  }

  const particulars = String(uc.description || `${uc.category} claim`).slice(0, 255);
  const dateRangeNote =
    String(uc.from_date) !== String(uc.to_date)
      ? `Covers ${toDateOnlyString(uc.from_date)} to ${toDateOnlyString(uc.to_date)}.`
      : null;
  const refRows = await queryDB("SELECT claim_id FROM bill_claim_references WHERE bill_claim_id = ?", [uc.id]);
  const refNote = refRows.length > 0 ? `Includes ${refRows.length} referenced check-in/out(s).` : null;
  const itemRemarks = [dateRangeNote, refNote, remarks].filter(Boolean).join(" ") || null;

  const item = await queryDB(
    `INSERT INTO conveyance_bill_items
       (bill_id, source, bill_claim_id, entry_date, particulars, amount, remarks)
     VALUES (?, 'bill_claim', ?, ?, ?, ?, ?)`,
    [targetBillId, uc.id, toDateOnlyString(uc.claim_date), particulars, finalAmount, itemRemarks]
  );

  await queryDB(
    "UPDATE bill_claims SET status = 'approved', approved_amount = ?, admin_remarks = ?, reviewed_by = ?, reviewed_at = NOW() WHERE id = ?",
    [finalAmount, remarks, approvedBy, billClaimId]
  );
  await notifyBillClaimDecision(uc, "approved", finalAmount, remarks);

  return { bill_id: Number(targetBillId), bill_item_id: Number(item.insertId) };
}

// Tells the claimant their Bill Claim was approved or rejected.
async function notifyBillClaimDecision(uc: any, decision: "approved" | "rejected", amount: number | null, remarks: string | null) {
  try {
    const amt = amount != null ? `\u09f3${Number(amount).toLocaleString("en-BD", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : null;
    await createAlert(queryDB, {
      userId: Number(uc.user_id),
      type: "bill_claim",
      title: decision === "approved" ? "Bill Claim Approved" : "Bill Claim Rejected",
      message:
        decision === "approved"
          ? `Your ${uc.category} claim (${toDateOnlyString(uc.claim_date)}) has been approved${amt ? ` for ${amt}` : ""}.${remarks ? ` Remarks: ${remarks}` : ""}`
          : `Your ${uc.category} claim (${toDateOnlyString(uc.claim_date)}) was rejected.${remarks ? ` Reason: ${remarks}` : ""}`,
      relatedType: "bill_claim",
      relatedId: Number(uc.id)
    });
  } catch (err: any) {
    console.warn("⚠️ Could not notify the claimant for Bill Claim #" + uc.id + ": " + err.message);
  }
}

// Records an Approved Amount edit made at a NON-final step of a still-pending
// 'bill_claim' chain (e.g. the Department/Direct Supervisor auto-layer at
// step 1 of a 2+ step chain, or any earlier Template Layer) — same Approved
// Amount capability the LAST step already had via finalizeBillClaimApproval,
// just without creating a Bill line item yet, since the claim isn't decided
// until the chain finishes. The value is stored as a running draft on
// bill_claims.approved_amount so it carries forward as the next Layer's
// pre-fill (GET /api/my-approvals' source_approved_amount) and as
// finalizeBillClaimApproval's own fallback if the LAST approver doesn't
// change it. Same validation as finalizeBillClaimApproval: positive, and
// never more than the Claim Amount. No-ops quietly if the claim was somehow
// already decided by the time this runs (status changed underneath it) or
// the row is gone — the Approval Request's own step still advanced either
// way, this only affects the pre-fill an approver later sees.
async function updateBillClaimApprovedAmountDraft(billClaimId: number, approvedAmount: number) {
  const rows = await queryDB("SELECT * FROM bill_claims WHERE id = ?", [billClaimId]);
  if (rows.length === 0) return;
  const uc = rows[0];
  if (uc.status !== "pending") return;

  const amt = Number(approvedAmount);
  if (!Number.isFinite(amt) || amt <= 0) {
    throw new Error("Approved Amount must be a positive number.");
  }
  assertWithinApprovedCap(uc, amt);

  await queryDB("UPDATE bill_claims SET approved_amount = ? WHERE id = ?", [amt, billClaimId]);
}

// A Layer may cut a claim's amount but never raise it: the ceiling is what the
// previous Layer approved (bill_claims.approved_amount, the running draft), or
// the Claim Amount when no Layer has set one yet.
function assertWithinApprovedCap(uc: any, amt: number) {
  const prior = uc.approved_amount != null ? Number(uc.approved_amount) : null;
  if (amt > Number(uc.amount)) {
    throw new Error("Approved Amount can't be more than the Claim Amount.");
  }
  if (prior != null && amt > prior + 0.0001) {
    throw new Error(
      `Approved Amount can't be more than the \u09f3${prior.toLocaleString("en-BD", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} the previous Layer approved.`
    );
  }
}

// Rejects a User Claim — frees up any referenced check-in/out(s) (a rejected claim
// never becomes a Bill line item, so there's no reason to keep them unavailable)
// and marks the claim 'rejected'. Shared by the same two callers as
// finalizeBillClaimApproval above.
// allowReclaim: the approver ticked "Allow re-claim" — the employee may edit
// and resubmit this same claim (its check-in/outs stay with it). Otherwise the
// rejection is final: its check-in/outs are freed, its dates stay closed.
async function rejectBillClaimRecord(billClaimId: number, rejectedBy: number, remarks: string | null, allowReclaim = false, rejectedByName = "") {
  if (!allowReclaim) await queryDB("DELETE FROM bill_claim_references WHERE bill_claim_id = ?", [billClaimId]);
  await queryDB(
    "UPDATE bill_claims SET status = 'rejected', admin_remarks = ?, reviewed_by = ?, reviewed_at = NOW(), edit_state = NULL, reclaim_allowed = ? WHERE id = ?",
    [remarks, rejectedBy, allowReclaim ? 1 : 0, billClaimId]
  );
  await recordClaimHistory(queryDB, billClaimId, "rejected", { id: rejectedBy, name: rejectedByName }, remarks);
  const rows = await queryDB("SELECT * FROM bill_claims WHERE id = ?", [billClaimId]);
  if (rows.length > 0) {
    await notifyBillClaimDecision(rows[0], "rejected", null, allowReclaim ? `${remarks || ""}${remarks ? " — " : ""}You may edit it and submit it again.` : remarks);
  }
}

// Approves a Leave Application (Part 5 of 5) — day_count was ALREADY deducted
// from leave_balances at submission time (see POST /api/leave-applications),
// so approving here only flips status + notifies the applicant; nothing else
// to move. Shared by the no-Template auto-approve edge case and
// performApprovalAction's LAST-step approval — same pattern as
// finalizeAttendanceCorrection/finalizeBillClaimApproval above.
// --- Leave Type helpers (fixed Casual/Sick/Leave-without-Pay + custom Leave
// Categories) ---
// leave_applications.leave_type (and, before it, POST /api/leave-applications'
// validation) used to only ever be one of the three fixed columns on
// leave_balances. Custom Leave Categories (leave_categories +
// leave_category_balances, added for Leave Manage -> Set Balance in Bulk ->
// Add Category) could hold a balance, but a Leave Application could never
// actually be submitted against one. These four helpers are the one place
// that now understands BOTH kinds of Leave Type, so every caller below
// (submit, reject/refund, approve, reliever, notifications) goes through
// them instead of re-deriving casual/sick/without_pay by hand.

const FIXED_LEAVE_TYPES = ["casual", "sick", "without_pay"] as const;

function isFixedLeaveType(leaveType: string): leaveType is (typeof FIXED_LEAVE_TYPES)[number] {
  return (FIXED_LEAVE_TYPES as readonly string[]).includes(leaveType);
}

// True for one of the 3 fixed types, or a category_key that actually exists
// in leave_categories — never trusts a client-supplied key without checking.
async function isValidLeaveType(leaveType: string): Promise<boolean> {
  if (isFixedLeaveType(leaveType)) return true;
  const rows = await queryDB("SELECT id, category_key, label FROM leave_categories WHERE category_key = ?", [leaveType]);
  return rows.length > 0;
}

// Human label for a Leave Type — fixed types use the same static labels
// every caller used to hardcode; a custom category looks up its stored
// label (falling back to the raw key itself if it's somehow gone missing,
// e.g. deleted after an application already referenced it).
async function getLeaveTypeLabel(leaveType: string): Promise<string> {
  if (leaveType === "casual") return "Casual";
  if (leaveType === "sick") return "Sick";
  if (leaveType === "without_pay") return "Leave Without Pay";
  const rows = await queryDB("SELECT id, category_key, label FROM leave_categories WHERE category_key = ?", [leaveType]);
  return rows[0]?.label || leaveType;
}

// This account's current balance for a Leave Type — fixed types read the
// matching leave_balances column; a custom category reads its
// leave_category_balances row (0 if that account has never had one set).
// Set once LeaveRoutes.ts is registered: gives an account that has never had
// a leave balance its default one (the active Balance Workflows) — see
// ensureDefaultLeaveBalances there. Called before any balance is read or moved.
let ensureDefaultLeaveBalances: (userIds: number[]) => Promise<Set<number>> = async () => new Set();

async function getLeaveTypeBalance(userId: number, leaveType: string): Promise<number> {
  await ensureDefaultLeaveBalances([userId]);
  if (isFixedLeaveType(leaveType)) {
    const balanceColumn = leaveType === "casual" ? "casual_leave" : leaveType === "sick" ? "sick_leave" : "leave_without_pay";
    const rows = await queryDB("SELECT * FROM leave_balances WHERE user_id = ?", [userId]);
    return rows.length > 0 ? Number(rows[0][balanceColumn]) : 0;
  }
  const catRows = await queryDB("SELECT id, category_key, label FROM leave_categories WHERE category_key = ?", [leaveType]);
  if (catRows.length === 0) return 0;
  const balRows = await queryDB("SELECT * FROM leave_category_balances WHERE user_id = ?", [userId]);
  const row = balRows.find((b: any) => Number(b.category_id) === Number(catRows[0].id));
  return row ? Number(row.balance) : 0;
}

// Adds `delta` days to an account's balance for a Leave Type (negative delta
// to deduct at submission time, positive to refund on reject) — fixed types
// update the leave_balances row (insert one if it's never had one), a
// custom category upserts its leave_category_balances row. Shared by submit,
// reject (both the Dynamic Approval Engine path and the legacy
// approver-picked decision route), so a day_count is always moved the exact
// same way regardless of which kind of Leave Type it's for.
async function adjustLeaveTypeBalance(userId: number, leaveType: string, delta: number): Promise<void> {
  await ensureDefaultLeaveBalances([userId]);
  // One UPDATE that adds to what is stored, so two moves at once (two
  // submissions, a refund during a submission) never overwrite each other.
  if (isFixedLeaveType(leaveType)) {
    const balanceColumn = leaveType === "casual" ? "casual_leave" : leaveType === "sick" ? "sick_leave" : "leave_without_pay";
    const r: any = await queryDB(`UPDATE leave_balances SET ${balanceColumn} = ${balanceColumn} + ? WHERE user_id = ?`, [delta, userId]);
    if (typeof r?.affectedRows === "number" && r.affectedRows > 0) return;
    const rows = await queryDB("SELECT * FROM leave_balances WHERE user_id = ?", [userId]);
    const casual = Number(rows[0]?.casual_leave || 0) + (balanceColumn === "casual_leave" ? delta : 0);
    const sick = Number(rows[0]?.sick_leave || 0) + (balanceColumn === "sick_leave" ? delta : 0);
    const lwp = Number(rows[0]?.leave_without_pay || 0) + (balanceColumn === "leave_without_pay" ? delta : 0);
    if (rows.length > 0) {
      // The in-memory preview database (no affectedRows).
      await queryDB("UPDATE leave_balances SET casual_leave = ?, sick_leave = ?, leave_without_pay = ? WHERE user_id = ?", [casual, sick, lwp, userId]);
    } else {
      await queryDB("INSERT INTO leave_balances (user_id, casual_leave, sick_leave, leave_without_pay) VALUES (?, ?, ?, ?)", [userId, casual, sick, lwp]);
    }
    return;
  }
  const catRows = await queryDB("SELECT id, category_key, label FROM leave_categories WHERE category_key = ?", [leaveType]);
  if (catRows.length === 0) return; // Shouldn't happen — isValidLeaveType already checked at submission time.
  const categoryId = Number(catRows[0].id);
  const r: any = await queryDB("UPDATE leave_category_balances SET balance = balance + ? WHERE user_id = ? AND category_id = ?", [delta, userId, categoryId]);
  if (typeof r?.affectedRows === "number" && r.affectedRows > 0) return;
  const balRows = await queryDB("SELECT * FROM leave_category_balances WHERE user_id = ?", [userId]);
  const existing = balRows.find((b: any) => Number(b.category_id) === categoryId);
  const next = Number(existing?.balance || 0) + delta;
  await queryDB(
    "INSERT INTO leave_category_balances (user_id, category_id, balance) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE balance = VALUES(balance)",
    [userId, categoryId, next]
  );
}

// Takes `days` off a Leave Type balance only if at least that much is left —
// checked and taken in one UPDATE, so several applications sent at once can
// never take the balance below zero. False when there isn't enough.
async function deductLeaveTypeBalance(userId: number, leaveType: string, days: number): Promise<boolean> {
  await ensureDefaultLeaveBalances([userId]);
  let r: any;
  if (isFixedLeaveType(leaveType)) {
    const balanceColumn = leaveType === "casual" ? "casual_leave" : leaveType === "sick" ? "sick_leave" : "leave_without_pay";
    r = await queryDB(`UPDATE leave_balances SET ${balanceColumn} = ${balanceColumn} - ? WHERE user_id = ? AND ${balanceColumn} >= ?`, [days, userId, days]);
  } else {
    const catRows = await queryDB("SELECT id FROM leave_categories WHERE category_key = ?", [leaveType]);
    if (catRows.length === 0) return false;
    r = await queryDB("UPDATE leave_category_balances SET balance = balance - ? WHERE user_id = ? AND category_id = ? AND balance >= ?", [
      days,
      userId,
      Number(catRows[0].id),
      days
    ]);
  }
  if (typeof r?.affectedRows === "number") return r.affectedRows > 0;
  // The in-memory preview database.
  if ((await getLeaveTypeBalance(userId, leaveType)) < days) return false;
  await adjustLeaveTypeBalance(userId, leaveType, -days);
  return true;
}

// Which Leave Year an application's days come off, and go back to.
const leaveYearLedger = createLeaveYearLedger({ queryDB, getLeaveTypeBalance, adjustLeaveTypeBalance, deductLeaveTypeBalance });

async function finalizeLeaveApplicationApproval(leaveId: number, approvedBy: number | null, remarks: string | null) {
  const rows = await queryDB("SELECT * FROM leave_applications WHERE id = ?", [leaveId]);
  if (rows.length === 0) throw new Error("Leave Application not found");
  const application = rows[0];
  if (application.status !== "pending") throw new Error("This Leave Application has already been reviewed.");

  await queryDB("UPDATE leave_applications SET status = 'approved', remarks = ?, decided_by = ?, decided_at = NOW() WHERE id = ?", [
    remarks,
    approvedBy,
    leaveId
  ]);

  const leaveTypeLabel = await getLeaveTypeLabel(application.leave_type);
  await createAlert(queryDB, {
    userId: application.user_id,
    type: "leave_application",
    title: "Leave Application Approved",
    message: `Your ${leaveTypeLabel} Leave (${toDateOnlyString(application.start_date)} to ${toDateOnlyString(application.end_date)}) has been approved.`,
    relatedType: "leave_application",
    relatedId: application.id
  });

  // Days whose salary already went out as Absent are paid back next month
  // (PayrollRoutes.ts arrearForLateLeave). Best-effort — never fails the approval.
  try {
    const arrears = await arrearForLateLeave(leaveId, approvedBy);
    const tk = (n: number) => `\u09f3${n.toLocaleString("en-BD", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const ml = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
    for (const a of arrears) {
      await createAlert(queryDB, {
        userId: application.user_id,
        type: "leave_application",
        title: "Salary Deduction Will Be Paid Back",
        message: `${a.days} day${a.days === 1 ? "" : "s"} cut as Absent from your ${ml(a.for_month)} salary (${tk(a.amount)}) will be paid back with your ${ml(a.start_month)} salary as an Arrear.`,
        relatedType: "leave_application",
        relatedId: application.id
      });
    }
  } catch (err: any) {
    console.warn("⚠️ Could not add the salary arrear for Leave #" + leaveId + ": " + err.message);
  }
}

// Rejects a Leave Application at ANY step (Part 5 of 5) — refunds day_count
// back to the applicant's leave_balances row for that Leave Type, since it
// was deducted up front at submission and was never actually taken. Shared
// by the same two callers as finalizeLeaveApplicationApproval above.
async function rejectLeaveApplicationRecord(leaveId: number, rejectedBy: number | null, remarks: string | null) {
  const rows = await queryDB("SELECT * FROM leave_applications WHERE id = ?", [leaveId]);
  if (rows.length === 0) throw new Error("Leave Application not found");
  const application = rows[0];
  if (application.status !== "pending") throw new Error("This Leave Application has already been reviewed.");

  // Leave Without Pay has no balance (nothing was taken off), so nothing goes back.
  // The days go back to the Leave Year(s) they came off (leaveYearLedger.ts).
  await leaveYearLedger.giveBack(application);

  await queryDB("UPDATE leave_applications SET status = 'rejected', remarks = ?, decided_by = ?, decided_at = NOW() WHERE id = ?", [
    remarks,
    rejectedBy,
    leaveId
  ]);

  const leaveTypeLabel = await getLeaveTypeLabel(application.leave_type);
  await createAlert(queryDB, {
    userId: application.user_id,
    type: "leave_application",
    title: "Leave Application Rejected",
    message: `Your ${leaveTypeLabel} Leave (${toDateOnlyString(application.start_date)} to ${toDateOnlyString(application.end_date)}) was rejected.${
      remarks ? ` Reason: ${remarks}` : ""
    }`,
    relatedType: "leave_application",
    relatedId: application.id
  });
}

// Reliever workflow — a just-submitted Leave Application with a reliever_id
// sits with reliever_status 'pending' and is NOT yet handed to the Dynamic
// Approval Engine (no approval_requests row exists for it yet). Called by
// POST /api/leave-applications/:id/reliever-decision once the picked
// Reliever Approves: flips reliever_status to 'approved', then hands off to
// createTemplateApprovalRequest exactly the way POST /api/leave-applications
// itself would have if there'd been no Reliever at all — auto-approving via
// finalizeLeaveApplicationApproval when the applicant has no Template
// assigned, otherwise leaving it 'pending' on the Template's first Layer.
// Tells whoever a just-routed Leave Application is now sitting with (the
// Supervisor, or the Template's first Layer) that it's waiting on them —
// same idea as the Bill Claim submit alert. Best-effort.
async function notifyLeaveFirstApprovers(leaveId: number) {
  try {
    const [appRows, requestRows] = await Promise.all([
      queryDB("SELECT * FROM leave_applications WHERE id = ?", [leaveId]),
      queryDB("SELECT * FROM approval_requests WHERE source_type = ?", ["leave_application"])
    ]);
    const application = appRows[0];
    const request = requestRows.find((r: any) => Number(r.source_id) === Number(leaveId) && r.status === "pending");
    if (!application || !request) return;
    const applicantRows = await queryDB("SELECT id, name FROM users WHERE id = ?", [application.user_id]);
    const applicantName = applicantRows[0]?.name || "An employee";
    const leaveTypeLabel = await getLeaveTypeLabel(application.leave_type);
    const approvers = await getCurrentStepApprovers(request);
    for (const approver of approvers) {
      await createAlert(queryDB, {
        userId: approver.user_id,
        type: "leave_approval",
        title: "Leave Application Awaiting Your Approval",
        message: `${applicantName} applied for ${leaveTypeLabel} Leave (${toDateOnlyString(application.start_date)} to ${toDateOnlyString(application.end_date)}). Please review it.`,
        relatedType: "leave_application",
        relatedId: Number(leaveId)
      });
    }
  } catch (err: any) {
    console.warn("⚠️ Could not notify the approver(s) for Leave Application #" + leaveId + ": " + err.message);
  }
}

async function approveLeaveApplicationReliever(leaveId: number, relieverUserId: number, remarks: string | null) {
  const rows = await queryDB("SELECT * FROM leave_applications WHERE id = ?", [leaveId]);
  if (rows.length === 0) throw new Error("Leave Application not found");
  const application = rows[0];
  if (application.status !== "pending") throw new Error("This Leave Application has already been reviewed.");
  if (application.reliever_status !== "pending") throw new Error("You've already reviewed this Leave Application.");

  await queryDB(
    "UPDATE leave_applications SET reliever_status = 'approved', reliever_remarks = ?, reliever_decided_by = ?, reliever_decided_at = NOW() WHERE id = ?",
    [remarks, relieverUserId, leaveId]
  );

  const { autoApproved } = await createTemplateApprovalRequest("leave", "leave_application", leaveId, application.user_id);
  if (autoApproved) {
    await finalizeLeaveApplicationApproval(leaveId, relieverUserId, "Auto-approved (no Approval Template configured for Leave) after Reliever approval.");
  } else {
    const leaveTypeLabel = await getLeaveTypeLabel(application.leave_type);
    await createAlert(queryDB, {
      userId: application.user_id,
      type: "leave_application",
      title: "Reliever Approved Your Leave Application",
      message: `Your Reliever approved your ${leaveTypeLabel} Leave (${toDateOnlyString(application.start_date)} to ${toDateOnlyString(application.end_date)}). It's now with the Approval Workflow.`,
      relatedType: "leave_application",
      relatedId: application.id
    });
    await notifyLeaveFirstApprovers(leaveId);
  }
}

// Reliever Rejects — ends the application immediately, same as a normal
// Template-step Reject (refunds day_count, notifies the applicant), reusing
// rejectLeaveApplicationRecord itself since the application is still fully
// 'pending' at this point (no approval_requests row was ever created). Also
// stamps the reliever_* columns so the applicant/admin views can show it was
// specifically the Reliever who declined.
async function rejectLeaveApplicationReliever(leaveId: number, relieverUserId: number, remarks: string | null) {
  const rows = await queryDB("SELECT * FROM leave_applications WHERE id = ?", [leaveId]);
  if (rows.length === 0) throw new Error("Leave Application not found");
  const application = rows[0];
  if (application.status !== "pending") throw new Error("This Leave Application has already been reviewed.");
  if (application.reliever_status !== "pending") throw new Error("You've already reviewed this Leave Application.");

  await rejectLeaveApplicationRecord(leaveId, relieverUserId, remarks);
  await queryDB(
    "UPDATE leave_applications SET reliever_status = 'rejected', reliever_remarks = ?, reliever_decided_by = ?, reliever_decided_at = NOW() WHERE id = ?",
    [remarks, relieverUserId, leaveId]
  );
}

// Seed the Superadmin account strictly from .env (ADMIN_NAME, ADMIN_EMAIL,
// ADMIN_PASSWORD). This is the ONLY way a 'superadmin' account is ever created —
// there is no API route that grants the superadmin role. From here, the
// Superadmin creates/promotes Admins and Users, and sets each Admin's module
// access, from the Admin Panel -> Users tab.
async function seedAdminFromEnv() {
  const adminName = process.env.ADMIN_NAME || "System Admin";
  const adminEmail = process.env.ADMIN_EMAIL;
  const adminPassword = process.env.ADMIN_PASSWORD;

  if (!adminEmail || !adminPassword) {
    console.warn("⚠️ ADMIN_EMAIL / ADMIN_PASSWORD not set in .env — no superadmin account will be created. Please set them and restart.");
    return;
  }

  const password_hash = await bcrypt.hash(adminPassword, 10);

  if (isMySQLConnected && dbPool) {
    const existing: any = await queryDB("SELECT id, role FROM users WHERE email = ?", [adminEmail]);
    if (existing.length === 0) {
      await queryDB(
        "INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'superadmin')",
        [adminName, adminEmail, password_hash]
      );
      await setStartupMarker(dbPool, "env_admin_password", password_hash).catch(() => {});
      await setStartupMarker(dbPool, "env_admin_name", adminName).catch(() => {});
      console.log(`✅ Superadmin account created from .env: ${adminEmail}`);
    } else {
      // Role is always put back to 'superadmin', so there is always one.
      // Name and password are applied from .env only when they CHANGED in
      // .env since the last start (startupOnce.ts remembers the last applied
      // ones) — editing .env and restarting still resets a forgotten
      // password, but a password or name the Superadmin set in the app is
      // no longer put back to the .env one on every restart.
      await queryDB("UPDATE users SET role = 'superadmin' WHERE email = ?", [adminEmail]);
      const lastPw = await getStartupMarker(dbPool, "env_admin_password").catch(() => null);
      const pwChanged = !lastPw?.value || !(await bcrypt.compare(adminPassword, lastPw.value).catch(() => false));
      if (pwChanged) {
        await queryDB("UPDATE users SET password_hash = ? WHERE email = ?", [password_hash, adminEmail]);
        await setStartupMarker(dbPool, "env_admin_password", password_hash);
        console.log(`✅ Superadmin password set from .env: ${adminEmail}`);
      }
      const lastName = await getStartupMarker(dbPool, "env_admin_name").catch(() => null);
      if (lastName?.value !== adminName) {
        await queryDB("UPDATE users SET name = ? WHERE email = ?", [adminName, adminEmail]);
        await setStartupMarker(dbPool, "env_admin_name", adminName);
      }
      console.log(`✅ Superadmin account checked against .env: ${adminEmail}`);
    }
    // Multi-company: the .env account is the system owner — in the original
    // (Credence) workspace and the one who manages every workspace.
    await queryDB("UPDATE users SET group_id = 1, is_platform_admin = 1 WHERE email = ?", [adminEmail]).catch((err: any) =>
      console.warn("⚠️ Could not mark the .env Superadmin as system owner: " + err.message)
    );
  } else {
    const existing = memoryDb.users.find(u => u.email === adminEmail);
    if (!existing) {
      memoryDb.users.push({
        id: memoryDb.users.length + 1,
        name: adminName,
        email: adminEmail,
        password_hash,
        role: "superadmin",
        created_at: new Date()
      });
      console.log(`✅ Superadmin account created from .env (in-memory): ${adminEmail}`);
    } else {
      existing.name = adminName;
      existing.password_hash = password_hash;
      existing.role = "superadmin";
    }
  }
}

// Database Helper wrapper
// Chunked multi-row INSERT for bulk-loading reference data (e.g. the Rate File import,
// which can be several thousand rows) — far fewer round-trips than one INSERT per row.
async function bulkInsert(table: string, columns: string[], rows: any[][], chunkSize = 500) {
  if (!dbPool || rows.length === 0) return;
  // Multi-company: the rows belong to the active group / company.
  const scope = scopeColumnsFor(table);
  if (scope && !columns.includes(scope.col)) {
    columns = [...columns, scope.col];
    rows = rows.map((r) => [...r, scope.val]);
  }
  const colList = columns.join(", ");
  const rowPlaceholder = `(${columns.map(() => "?").join(", ")})`;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => rowPlaceholder).join(", ");
    await dbPool.execute(`INSERT INTO ${table} (${colList}) VALUES ${placeholders}`, chunk.flat());
  }
}

// PEPM (budgets, MPR entries, jobs, rate file…) is used only by the original
// group (Credence); other workspaces never see it.
const PEPM_GROUP_ID = 1;
function pepmEnabled(groupId: number) {
  return Number(groupId) === PEPM_GROUP_ID;
}
// Admin Dashboard (Quick View, attendance and leave figures) in the mother
// company covers every company of its group: the dashboard asks for these
// reads with "X-Company-Scope: group", honoured only while working in the
// mother company, and only for a Superadmin or an account given "See all
// companies (group view)" (users.can_view_group_dashboard, Module Access ->
// under Admin Dashboard) that may open the Admin Dashboard. Each route still
// applies its own module checks.
const DASHBOARD_GROUP_SCOPE_PATHS = new Set(["/api/employee-directory", "/api/attendance/report/monthly", "/api/leave-applications/report", "/api/leave-applications/pending"]);
async function canViewGroupDashboard(userId: number, role: string): Promise<boolean> {
  try {
    const rows: any[] = (await queryDB("SELECT can_view_group_dashboard FROM users WHERE id = ?", [userId])) || [];
    if (!Number(rows[0]?.can_view_group_dashboard || 0)) return false;
    if (role === "admin") return true;
    return role === "user" && (await getAdminModules(userId)).includes("admin_dashboard");
  } catch {
    return false;
  }
}

const PEPM_API_RE = /^\/api\/(budgets|budget-items|entries|jobs|job-edits|mpr-numbers|rate-file|rate-list|delivery-date-conditions|reports\/budget-submission-status|mpr-dispatch|material-receive)(\/|$)/;

// dbPool.execute with the same multi-company separation as queryDB.
function scopedExecute(sql: string, params?: any[]) {
  if (!dbPool) throw new Error("Database is not connected.");
  return dbPool.execute(scopeSql(sql), params);
}

// One MySQL transaction on its own connection (unscoped — the caller picks
// the rows).
const withDbTransaction = async (fn: (q: (sql: string, params?: any[]) => Promise<any>) => Promise<void>) => {
  if (!isMySQLConnected || !dbPool) throw Object.assign(new Error("Deleting needs the MySQL database."), { statusCode: 503 });
  const conn = await dbPool.getConnection();
  try {
    await conn.beginTransaction();
    await fn(async (sql, params = []) => (await conn.query(sql, params))[0]);
    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
};

// Inside waitingAfterSupervisorChange's trial run every query goes to its
// transaction, which is rolled back.
const trialStore = new AsyncLocalStorage<(sql: string, params?: any[]) => Promise<any>>();

async function queryDB(sql: string, params: any[] = []): Promise<any> {
  const trial = trialStore.getStore();
  if (trial) return trial(scopeSql(sql), params);
  if (isMySQLConnected && dbPool) {
    // Multi-company: keep each company's rows apart (companyScope.ts).
    const original = sql;
    sql = scopeSql(sql);
    try {
      const [rows] = await dbPool.execute(sql, params);
      // Mobile app with narrower access than the website (AppAccess.ts).
      return maskRowsForApp(original, params, rows);
    } catch (err) {
      console.error("MySQL query error:", err);
      throw err;
    }
  } else {
    return queryMemoryDb(sql, params);
  }
}

// Find-or-create a Project by name (case-insensitive). Used by Budget Excel import.
async function findOrCreateProject(projectName: string, userId: number): Promise<{ id: number | null; created: boolean }> {
  const trimmed = projectName.trim();
  if (!trimmed) return { id: null, created: false };
  const existing = await queryDB("SELECT id FROM projects WHERE LOWER(project_name) = LOWER(?)", [trimmed]);
  if (existing.length > 0) return { id: existing[0].id, created: false };
  try {
    const result = await queryDB("INSERT INTO projects (project_name, created_by) VALUES (?, ?)", [trimmed, userId]);
    return { id: result.insertId, created: true };
  } catch {
    // Race condition (duplicate key) — someone else inserted it first, fetch and use that.
    const retry = await queryDB("SELECT id FROM projects WHERE LOWER(project_name) = LOWER(?)", [trimmed]);
    if (retry.length > 0) return { id: retry[0].id, created: false };
    return { id: null, created: false };
  }
}

// Find-or-create an MPR No (case-insensitive). Used by Budget Excel import.
async function findOrCreateMpr(mprNo: string, userId: number): Promise<{ id: number | null; created: boolean }> {
  const trimmed = mprNo.trim();
  if (!trimmed) return { id: null, created: false };
  const existing = await queryDB("SELECT id FROM mpr_numbers WHERE LOWER(mpr_no) = LOWER(?)", [trimmed]);
  if (existing.length > 0) return { id: existing[0].id, created: false };
  try {
    const result = await queryDB("INSERT INTO mpr_numbers (mpr_no, created_by) VALUES (?, ?)", [trimmed, userId]);
    return { id: result.insertId, created: true };
  } catch {
    // Race condition (duplicate key) — someone else inserted it first, fetch and use that.
    const retry = await queryDB("SELECT id FROM mpr_numbers WHERE LOWER(mpr_no) = LOWER(?)", [trimmed]);
    if (retry.length > 0) return { id: retry[0].id, created: false };
    return { id: null, created: false };
  }
}

// MySQL going away (Laragon/MySQL stopped or restarted, "Server shutdown in
// progress", connection refused/reset). A request whose query failed this
// way must not end the whole server — it comes back once MySQL is up again.
const DB_DOWN_ERR = /ER_SERVER_SHUTDOWN|ECONNREFUSED|ECONNRESET|PROTOCOL_CONNECTION_LOST|ETIMEDOUT|EPIPE|ER_CON_COUNT_ERROR|Server shutdown in progress|Connection lost|connection is in closed state/i;
const isDbDownError = (reason: any) => {
  const inner = Array.isArray(reason?.errors) ? reason.errors.map((e: any) => `${e?.code || ""} ${e?.message || ""}`).join(" ") : "";
  return !!reason?.fatal || DB_DOWN_ERR.test(`${reason?.name || ""} ${reason?.code || ""} ${reason?.message || reason} ${inner}`);
};
let dbDownLoggedAt = 0;
const logDbDown = (reason: any) => {
  if (Date.now() - dbDownLoggedAt < 60_000) return;
  dbDownLoggedAt = Date.now();
  console.error(`⚠️ MySQL is not answering (${reason?.code || reason?.message || reason}) — requests fail until it is back; the server keeps running.`);
};

// Wait for MySQL at start-up instead of dropping straight to the in-memory
// preview store (which on a live server means an empty app and lost data).
// DB_REQUIRED=true (live servers): wait for ever and never use the
// in-memory store. Otherwise: try for about 30 s, then fall back as before.
const DB_REQUIRED = /^(1|true|yes)$/i.test(String(process.env.DB_REQUIRED || ""));
async function waitForMySQL() {
  for (let attempt = 1; ; attempt++) {
    try {
      const c = await mysql.createConnection({
        host: process.env.DB_HOST || "localhost",
        user: process.env.DB_USER || "root",
        password: process.env.DB_PASSWORD || "",
        port: Number(process.env.DB_PORT) || 3306,
        connectTimeout: 5000
      });
      await c.end().catch(() => undefined);
      return;
    } catch (err: any) {
      if (!DB_REQUIRED && attempt >= 6) return;
      if (attempt === 1 || attempt % 12 === 0) {
        console.warn(`⏳ Waiting for MySQL at ${process.env.DB_HOST || "localhost"}:${Number(process.env.DB_PORT) || 3306} (${err?.code || err?.message})${DB_REQUIRED ? " — DB_REQUIRED is on, the server starts once it answers" : ""}…`);
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

async function startServer() {
  if (!process.env.REDIS_URL) {
    process.on("unhandledRejection", (reason: any) => {
      if (isDbDownError(reason)) return logDbDown(reason);
      throw reason;
    });
  }
  await waitForMySQL();
  await initDB();
  if (DB_REQUIRED && !isMySQLConnected) {
    console.error("❌ DB_REQUIRED is on and MySQL setup failed — not starting on the in-memory store. Fix MySQL and start again.");
    process.exit(1);
  }
  await seedAdminFromEnv();

  const app = express();
  // Sitting behind Nginx (see deploy/nginx.conf.example) once deployed that
  // way — without this, req.ip/req.secure would reflect the proxy's own
  // connection to this app rather than the real client, for anything that
  // ever comes to depend on it (rate limiting, audit logging, etc.). A
  // no-op when there's no reverse proxy in front (e.g. local `npm run dev`).
  app.set("trust proxy", 1);
  // CORS (CORS_ORIGINS) and security headers (WebSecurity.ts).
  installWebSecurity(app);
  // Gzips every response this server sends — HTML, JSON API responses, and
  // (most importantly for how long the APK/browser takes to first load) the
  // built JS/CSS bundle. Without this, the ~3MB main JS chunk was being sent
  // to the phone completely uncompressed; gzip shrinks that to roughly a
  // quarter on the wire, which is the single biggest lever available for
  // "the login page takes a long time to load" on a mobile connection.
  app.use(compression());
  // Opened in a browser by the server's IP (http://203.95.222.58:3000/…):
  // send it to the domain (IP_REDIRECT_TO in .env, e.g.
  // https://hr.credencegroupbd.com). Only browser pages — the API, the
  // ZKTeco push (/iclock), Socket.IO, APK downloads and the Android app's
  // own WebView (older APKs still load the IP) are left as they are.
  const ipRedirectTo = String(process.env.IP_REDIRECT_TO || "").trim().replace(/\/+$/, "");
  if (ipRedirectTo) {
    app.use((req: any, res: any, next: any) => {
      const host = String(req.headers.host || "").split(":")[0];
      if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("127.")) return next();
      if (req.method !== "GET" && req.method !== "HEAD") return next();
      if (/^\/(api|iclock|socket\.io|downloads)(\/|$)/.test(String(req.path || ""))) return next();
      if (/; wv\)/.test(String(req.headers["user-agent"] || ""))) return next();
      if (!String(req.headers.accept || "").includes("text/html")) return next();
      res.redirect(302, ipRedirectTo + req.originalUrl);
    });
  }
  // Raised from Express's 100kb default so a Budget Excel file (sent as base64 in the
  // import request) doesn't get rejected before it reaches the route handler.
  app.use(express.json({ limit: "25mb" }));
  // No database error text in API answers (ApiErrors.ts).
  maskDatabaseErrors(app);
  // Service Book -> Login & Access: what each change to a login changed (UserAccessLog.ts).
  app.use(userAccessLogMiddleware(queryDB));
  // ZKTeco machines on the internet send their punches here (ADMS "Cloud
  // server", /iclock/...) — only registered push machines are answered
  // (zkMachines.ts).
  registerZkPushRoutes(app, () => dbPool);

  // --- Auth Middleware ---
  const authenticateToken = (req: any, res: any, next: any) => {
    const authHeader = req.headers["authorization"];
    const token = authHeader && authHeader.split(" ")[1];
    if (!token) return res.status(401).json({ error: "Access token required" });

    jwt.verify(token, JWT_SECRET, async (err: any, user: any) => {
      // Out of date or not ours: the page signs out and says so (App.tsx).
      if (err) {
        res.setHeader("X-Session-Ended", "expired");
        return res.status(401).json({ error: sessionEndMessage("expired"), code: "SESSION_ENDED" });
      }
      // A phone the Superadmin removed from this account is signed out.
      if (user?.dev && !(await deviceStillAllowed(queryDB, Number(user.dev)))) {
        res.setHeader("X-Device-Revoked", "1");
        return res.status(401).json({ error: "This phone was removed from your account. Sign in again.", code: "DEVICE_REVOKED" });
      }
      // A blocked account (Admin Panel -> Users -> Block, or an approved
      // Termination) is signed out of every session it still has — and so is
      // a token whose account no longer exists (deleted, or a reset database).
      const state = user?.id ? await accountState(queryDB, Number(user.id)) : "ok";
      if (state === "blocked") {
        res.setHeader("X-Account-Blocked", "1");
        return res.status(401).json({ error: "This account has been blocked. Contact HR.", code: "ACCOUNT_BLOCKED" });
      }
      if (state === "inactive") {
        res.setHeader("X-Account-Blocked", "1");
        return res.status(401).json({ error: INACTIVE_MESSAGE, code: "ACCOUNT_BLOCKED" });
      }
      if (state === "removed") {
        res.setHeader("X-Account-Blocked", "removed");
        return res.status(401).json({ error: "This account no longer exists. Sign in again.", code: "ACCOUNT_REMOVED" });
      }
      // A new joiner's temporary login (OnboardingSelfServiceRoutes.ts) may
      // only reach its own onboarding page, its password/photo and sign-out.
      // The token's claim or the account row — either one is enough.
      const onboarding = !!user?.onb || (user?.id ? await accountOnboarding(queryDB, Number(user.id)) : false);
      if (onboarding) {
        user.onb = 1;
        if (!onboardingPathAllowed(req.method, String(req.originalUrl || req.url || ""), Number(user.id))) {
          return res.status(403).json({ error: "Finish your onboarding first — this account can only open My Onboarding.", code: "ONBOARDING_ONLY" });
        }
      }
      // Logged out, signed out by a Superadmin, unused for too long, older
      // than the lifetime now set, or the password changed since (SessionSecurity.ts).
      const ended = await checkSession(queryDB, token, user, req);
      if (ended) {
        res.setHeader("X-Session-Ended", ended);
        return res.status(401).json({ error: sessionEndMessage(ended), code: "SESSION_ENDED" });
      }
      req.user = user;
      // Admin Panel -> Active Users: this sign-in's IP, device and last use.
      touchSession(queryDB, req, token, user);
      // Multi-company: the rest of this request runs in the company the app
      // asked for (X-Company-Id), if this account may enter it — see
      // companyContext.ts / CompanyRoutes.ts.
      let ctx: CompanyContext = { companyId: 1, groupId: 1 };
      try {
        ctx = await resolveCompanyContext(queryDB, user, req.headers["x-company-id"], req.headers["x-company-scope"]);
      } catch {
        // falls back to company 1, same as before multi-company
      }
      req.companyId = ctx.companyId;
      req.groupId = ctx.groupId;
      if (!pepmEnabled(ctx.groupId) && PEPM_API_RE.test(String(req.originalUrl || req.url || "").split("?")[0])) {
        return res.status(403).json({ error: "PEPM is not available in this workspace." });
      }
      if (
        req.method === "GET" &&
        req.headers["x-company-scope"] === "group" &&
        ctx.motherId &&
        ctx.companyId === ctx.motherId &&
        DASHBOARD_GROUP_SCOPE_PATHS.has(String(req.originalUrl || req.url || "").split("?")[0]) &&
        (user.role === "superadmin" || (await canViewGroupDashboard(Number(user.id), user.role)))
      ) {
        ctx = { ...ctx, wholeGroup: true };
      }
      // The mobile app may have less than the website (AppAccess.ts):
      // switched off entirely, or only the modules / switches ticked for it.
      let appMask = null;
      if (user?.cl === "app") {
        const access = await appAccessFor(queryDB, Number(user.id), ctx.companyId).catch(() => ({ canUse: true, mask: null }));
        if (!access.canUse) {
          res.setHeader("X-Session-Ended", "app_off");
          return res.status(401).json({ error: "The mobile app isn't turned on for your account.", code: "APP_ACCESS_OFF" });
        }
        appMask = access.mask;
      }
      companyStore.run(ctx, () => appMaskStore.run(appMask, () => next()));
    });
  };

  // A Superadmin can do everything an Admin can (plus Superadmin-only actions
  // gated separately by requireSuperAdmin below), so it always passes here too.
  // A plain User also passes IF the Superadmin has granted them at least one
  // Admin Panel module (admin_module_permissions) via the same "Module Access"
  // control used for Admins — requireModule below then checks the SPECIFIC
  // module for the route being called. A User with no grants at all is still
  // blocked here, same as before this feature existed.
  const requireAdmin = async (req: any, res: any, next: any) => {
    if (!req.user || req.user.onb) return res.status(403).json({ error: "Admin access required" });
    if (req.user.role === "admin" || req.user.role === "superadmin") return next();
    if (req.user.role === "user") {
      try {
        const modules = await getAdminModules(req.user.id);
        if (modules.length > 0) return next();
      } catch (err: any) {
        return res.status(500).json({ error: err.message });
      }
    }
    return res.status(403).json({ error: "Admin access required" });
  };

  // Superadmin-only actions: promoting/demoting a User <-> Admin, and every
  // per-feature access toggle in Admin Panel -> Users (Attend./Tracking/Leave
  // Summary/etc., and Module Access UNLESS delegated — see
  // requireModuleGrantAccess just below for that one exception). Never granted
  // through the API — only the .env-seeded account (see seedAdminFromEnv) is
  // ever a superadmin.
  const requireSuperAdmin = (req: any, res: any, next: any) => {
    if (!req.user || req.user.role !== "superadmin" || req.user.onb) {
      return res.status(403).json({ error: "Superadmin access required" });
    }
    next();
  };

  // Gate for GET/PUT /api/users/:id/module-permissions ("Module Access" — which
  // Admin Panel tabs a given Admin/User may reach): a Superadmin always passes;
  // a plain Admin passes only once the Superadmin has explicitly switched on
  // can_grant_module_access for THEIR account (see the ALTER TABLE in
  // ensureDatabaseSchema for the full explanation). Passing this gate is not the
  // whole story — the handler itself still blocks a delegated (non-superadmin)
  // Admin from touching a role='admin' or 'superadmin' target, so a delegated
  // Admin can only ever grant/revoke Module Access for a plain 'user' account.
  const requireModuleGrantAccess = async (req: any, res: any, next: any) => {
    if (!req.user) return res.status(401).json({ error: "Access token required" });
    if (req.user.onb) return res.status(403).json({ error: "Admin access required" });
    if (req.user.role === "superadmin") return next();
    try {
      // The JWT payload only ever carries id/email/username/role/name (see
      // authenticateToken above) — this flag isn't in it, so it's read fresh
      // here rather than trusted off req.user.
      const rows: any = await queryDB("SELECT can_grant_module_access FROM users WHERE id = ?", [req.user.id]);
      if (rows.length > 0 && !!Number(rows[0].can_grant_module_access)) return next();
      return res.status(403).json({ error: "You don't have access to set Module Access. Ask your Superadmin to grant it." });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  // Per-module gate for an Admin or a module-granted User (a Superadmin always
  // passes, since they implicitly have every module). Use AFTER requireAdmin on
  // any admin route that belongs to one of the Admin Panel tabs, so the
  // Superadmin's per-account module grants (admin_module_permissions) are
  // actually enforced server-side, not just hidden in the UI.
  // An Admin Panel module request works only on the active company's
  // employees and their records (companyScope.ts "strict"): an HR Admin of one
  // company can't open or change a sister company's employee, salary or
  // request by its id. Self Service keeps finding one's own records anywhere
  // in the group.
  const adminScopeNext = (next: any) => {
    const st = companyStore.getStore();
    if (st) st.strict = true;
    next();
  };

  const requireModule = (moduleKey: AdminModuleKey) => async (req: any, res: any, next: any) => {
    if (!req.user) return res.status(401).json({ error: "Access token required" });
    if (req.user.onb) return res.status(403).json({ error: "Admin access required" });
    if (req.user.role === "superadmin") return adminScopeNext(next);
    if (req.user.role !== "admin" && req.user.role !== "user") return res.status(403).json({ error: "Admin access required" });
    try {
      const modules = await getAdminModules(req.user.id);
      if (!modules.includes(moduleKey)) {
        return res.status(403).json({ error: "You don't have access to this section. Ask your Superadmin to grant it." });
      }
      adminScopeNext(next);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  // Same as requireModule, but passes if the account has ANY of the given
  // modules — used where two separate Admin Panel tabs legitimately need to
  // read the same underlying data (e.g. Bill Claim and Conveyance
  // Disbursement both list conveyance_bills), without forcing an Admin who
  // only has one of the two to also be granted the other.
  const requireAnyModule = (moduleKeys: AdminModuleKey[]) => async (req: any, res: any, next: any) => {
    if (!req.user) return res.status(401).json({ error: "Access token required" });
    if (req.user.onb) return res.status(403).json({ error: "Admin access required" });
    if (req.user.role === "superadmin") return adminScopeNext(next);
    if (req.user.role !== "admin" && req.user.role !== "user") return res.status(403).json({ error: "Admin access required" });
    try {
      const modules = await getAdminModules(req.user.id);
      if (!moduleKeys.some((k) => modules.includes(k))) {
        return res.status(403).json({ error: "You don't have access to this section. Ask your Superadmin to grant it." });
      }
      adminScopeNext(next);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  // Per-module ACTION gate (Read Only/Edit-Add/Entry-Upload/Delete-Trash/
  // Permanent Delete — see PERMISSION_LAYER_KEYS above), layered on top of
  // requireModule(moduleKey): a Superadmin always passes; an Admin/User must
  // already have moduleKey itself granted (same check requireModule does)
  // AND, if that module is one of PERMISSION_LAYER_MODULES, have `layer`
  // explicitly granted too. A module NOT in PERMISSION_LAYER_MODULES yet
  // ignores `layer` entirely (unaffected, old coarse on/off behavior). For a
  // module that IS in PERMISSION_LAYER_MODULES but has NO layer rows at all
  // recorded for this account, falls back to "every layer except
  // permanent_delete" — preserves full access for every account already
  // granted that module before this feature existed, so turning this system
  // on for a module is never a silent regression; a Superadmin only actually
  // restricts anything once they explicitly save a narrower set in the
  // Module Access modal.
  const requireModuleLayer = (moduleKey: AdminModuleKey, layer: typeof PERMISSION_LAYER_KEYS[number] | "submission_status" | "dispatch_material" | "dispatch_all" | "po_import" | "stay_report" | "live" | "salary_month" | "salary_hold" | "audit_approve" | "accounts_pay" | "access_log" | "payroll_view" | "block_account" | "merge_accounts" | "app_updates" | "merge_projects" | "limit_history" | "link_pins" | "on_behalf" | "onboarding_create" | "onboarding_review" | "onboarding_approve" | "exit_dues" | "exit_pdf" | "reminders_receive" | "salary_bulk_upload" | "approval_sheet" | "month_compare" | "top_sheet" | "target_export" | "target_cancel" | "exit_clearance_setup" | "exit_sim_return" | "exit_asset_return" | "exit_job_base" | "late_list" | "mail_open" | "mail_password" | "mail_settings" | "mail_groups" | "mail_signature" | "roster_manage" | "break_manage" | "feedback_resolve" | "report_resolve" | "manage_stickers" | "punch_rules" | "password_requests" | "sign_request" | "esign_settings" | "employee_delete" | "requisitions" | "email_candidates" | "edit_candidates" | "manage_drivers" | "manage_vehicles" | "notice_read_report" | "notice_create" | "notice_edit" | "notice_publish" | "notice_delete" | "notice_email" | "hrd_review" | "notice_animations" | "salary_amounts" | "ot_rules" | "ot_approve" | "guard_posts" | "quick_reports" | "quick_ot" | "p360_access" | "salary_adjust" | "loans_manage" | "bonus_manage" | "payroll_calculate" | "salary_setup" | "claim_report" | "attendance_edit_log" | "exit_report" | "exit_last_day" | "bill_edit" | "bill_delete" | "md_approve" | "ext_add" | "ext_edit" | "ext_delete" | "api_service" | "api_client" | "sim_report") =>
    async (req: any, res: any, next: any) => {
      if (!req.user) return res.status(401).json({ error: "Access token required" });
      if (req.user.onb) return res.status(403).json({ error: "Admin access required" });
      if (req.user.role === "superadmin") return adminScopeNext(next);
      if (req.user.role !== "admin" && req.user.role !== "user") return res.status(403).json({ error: "Admin access required" });
      try {
        const modules = await getAdminModules(req.user.id);
        if (!modules.includes(moduleKey)) {
          return res.status(403).json({ error: "You don't have access to this section. Ask your Superadmin to grant it." });
        }
        if (!(PERMISSION_LAYER_MODULES as readonly string[]).includes(moduleKey)) return adminScopeNext(next);
        const grantedLayers = await getModulePermissionLayersForModule(req.user.id, moduleKey);
        const effectiveLayers: string[] = grantedLayers.length > 0
          ? grantedLayers
          : moduleKey === "data_import" || moduleKey === "developer_options"
            ? []
          : moduleKey === "attendance_reports"
            ? ["read", "dept_summary", "custom_report"]
          : moduleKey === "payroll"
            ? ["read", "approval_sheet", "month_compare", "top_sheet"]
          : moduleKey === "management_dashboard"
            ? [...MANAGEMENT_DASHBOARD_DEFAULT_LAYERS]
          : moduleKey === "tracking"
            ? [...TRACKING_DEFAULT_LAYERS]
          : moduleKey === "hr_operations"
            ? ["read", "quick_reports", "quick_ot", "hr_headcount"]
          : moduleKey === "employees"
            ? [...PERMISSION_LAYER_KEYS.filter((k) => k !== "permanent_delete"), "emp_headcount"]
            : moduleKey === "bill_claim"
              ? ["read", "rules_readers"]
            : moduleKey === "disbursement"
              ? ["read"]
            : moduleKey === "notices"
              ? ["read"]
            : moduleKey === "exit_offboarding"
              ? ["read", "exit_report"]
            : moduleKey === "manage_extension"
              ? ["read", "office_view"]
            : moduleKey === "editlog" || moduleKey === "office_attendance" || moduleKey === "target_reports" || moduleKey === "mail_admin" || moduleKey === "duty_roster" || moduleKey === "break_time" || moduleKey === "user_feedback" || moduleKey === "chat_reports" || moduleKey === "document_vault" || moduleKey === "recruitment" || moduleKey === "vehicle_management"
              ? ["read"]
              : moduleKey === "mobile_bill"
                ? [...MOBILE_BILL_DEFAULT_LAYERS]
                : PERMISSION_LAYER_KEYS.filter((k) => k !== "permanent_delete");
        if (!effectiveLayers.includes(layer)) {
          return res.status(403).json({ error: "You don't have permission to do this. Ask your Superadmin to grant it." });
        }
        adminScopeNext(next);
      } catch (err: any) {
        res.status(500).json({ error: err.message });
      }
    };

  // Same rule as requireModuleLayer, as a yes/no for a page that shows or
  // hides a control (e.g. Payroll's salary month setting).
  const hasModuleLayer = async (user: any, moduleKey: AdminModuleKey, layer: string): Promise<boolean> => {
    if (!user || user.onb) return false;
    if (user.role === "superadmin") return true;
    if (user.role !== "admin" && user.role !== "user") return false;
    const modules = await getAdminModules(user.id);
    if (!modules.includes(moduleKey)) return false;
    if (!(PERMISSION_LAYER_MODULES as readonly string[]).includes(moduleKey)) return true;
    const granted = await getModulePermissionLayersForModule(user.id, moduleKey);
    if (granted.length > 0) return granted.includes(layer);
    const defaults: readonly string[] =
      moduleKey === "data_import" || moduleKey === "developer_options"
        ? []
      : moduleKey === "attendance_reports"
        ? ["read", "dept_summary", "custom_report"]
      : moduleKey === "payroll"
        ? ["read", "approval_sheet", "month_compare", "top_sheet"]
      : moduleKey === "management_dashboard"
        ? MANAGEMENT_DASHBOARD_DEFAULT_LAYERS
      : moduleKey === "tracking"
        ? TRACKING_DEFAULT_LAYERS
      : moduleKey === "hr_operations"
        ? ["read", "quick_reports", "quick_ot", "hr_headcount"]
      : moduleKey === "employees"
        ? [...PERMISSION_LAYER_KEYS.filter((k) => k !== "permanent_delete"), "emp_headcount"]
        : moduleKey === "bill_claim"
          ? ["read", "rules_readers"]
        : moduleKey === "disbursement"
          ? ["read"]
        : moduleKey === "notices"
          ? ["read"]
        : moduleKey === "exit_offboarding"
          ? ["read", "exit_report"]
        : moduleKey === "manage_extension"
          ? ["read", "office_view"]
        : moduleKey === "editlog" || moduleKey === "office_attendance" || moduleKey === "target_reports" || moduleKey === "mail_admin" || moduleKey === "duty_roster" || moduleKey === "break_time" || moduleKey === "user_feedback" || moduleKey === "chat_reports" || moduleKey === "document_vault" || moduleKey === "recruitment" || moduleKey === "vehicle_management"
          ? ["read"]
          : moduleKey === "mobile_bill"
            ? MOBILE_BILL_DEFAULT_LAYERS
            : PERMISSION_LAYER_KEYS.filter((k) => k !== "permanent_delete");
    return defaults.includes(layer);
  };

  // Personal Data / profile-photo routes — kept in their own file
  // (profileRoutes.ts) instead of growing this already-huge file further.
  registerProfileRoutes(app, { authenticateToken, queryDB });

  // Global Calendar (Weekend/Holiday) routes — kept in their own file
  // (holidayRoutes.ts), same reasoning as profileRoutes.ts above.
  registerHolidayRoutes(app, { authenticateToken, requireAdmin, requireModule, queryDB });

  // Personal Alerts (bell icon) — kept in their own file (Alerts.ts), same
  // reasoning as profileRoutes.ts/holidayRoutes.ts above. No requireModule
  // gate: on by default for every account, not a Superadmin-granted module.
  registerAlertRoutes(app, { authenticateToken, queryDB });

  // User Management (Admin Panel -> Users) — kept in their own file
  // (UserManagement.ts), same reasoning as profileRoutes.ts/holidayRoutes.ts/
  // Alerts.ts above.
  // Module Access -> Remote Attendance: the check-in Projects of an account,
  // one or many with From/To dates (AttendanceProjects.ts). Registered
  // before the Users routes so /api/users/attendance-projects/bulk is
  // never read as a user id.
  const { replaceAttendanceProjects } = registerAttendanceProjectRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB, todayInDhaka });
  registerUserManagementRoutes(app, { hasModuleLayer, authenticateToken, requireAdmin, requireSuperAdmin, requireModuleGrantAccess, requireModule, requireModuleLayer, queryDB, adminModuleKeys: ADMIN_MODULE_KEYS, moduleLayerKeySets: MODULE_LAYER_KEY_SETS, replaceAttendanceProjects });
  // Admin Panel -> Users -> Module Access: Mobile App switch and App ticks
  // (after the Users routes, so the access audit log records changes).
  registerAppAccessRoutes(app, { authenticateToken, requireModuleGrantAccess, queryDB, adminModuleKeys: ADMIN_MODULE_KEYS, activeCompanyId, activeGroupId });

  // Departments (Admin Panel -> Departments) + Branches (Admin Panel ->
  // Branches) — kept in their own file (DepartmentsAndBranches.ts), same
  // reasoning as profileRoutes.ts/holidayRoutes.ts/Alerts.ts/UserManagement.ts
  // above.
  registerDepartmentsAndBranchesRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, hasModuleLayer, queryDB });
  registerBranchToolsRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, hasModuleLayer, queryDB, todayInDhaka });
  // Head of Department + teams with their own Supervisor (DepartmentTeams.ts).
  registerDepartmentTeamsRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, hasModuleLayer, queryDB, onChange: () => requestApprovalReconcile() });

  // Admin Panel -> Users -> Block / Unblock a login (AccountBlock.ts).
  registerAccountBlockRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB });
  // Admin Panel -> Designations (module "designations"): one list for all companies, permanent codes.
  registerDesignationRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB });
  // Admin Panel -> Users -> Merge accounts (layer "merge_accounts").
  registerAccountMergeRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB, withTransaction: isMySQLConnected && dbPool ? withDbTransaction : undefined });

  // Admin Panel -> Projects -> Merge projects (layer "merge_projects").
  registerProjectMergeRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB, withTransaction: isMySQLConnected && dbPool ? withDbTransaction : undefined });

  // Self Service -> Leave Management: true for a Superadmin (implicit, every
  // account), or for an Admin/User the Superadmin has explicitly granted
  // can_manage_leave to (PUT /api/users/:id/leave-management-access). Not
  // encoded in the JWT (see jwt.sign in POST /api/auth/login), so this always
  // does one small DB lookup rather than trusting a stale token claim.
  const hasLeaveManageAccess = async (userId: number, role: string): Promise<boolean> => {
    if (role === "superadmin") return true;
    try {
      const rows: any = await queryDB("SELECT can_manage_leave FROM users WHERE id = ?", [userId]);
      return rows.length > 0 && !!Number(rows[0].can_manage_leave);
    } catch {
      return false;
    }
  };

  // Check In/Out (GPS Check In/Out) self-service routes: a Superadmin always
  // passes; an Admin/User passes only once granted can_view_movement_claims (PUT
  // /api/users/:id/movement-claim-access). Enforced here so the routes are
  // actually blocked server-side, not just hidden on the User Panel — same
  // pattern as requireModule above, applied to a per-account toggle instead of
  // admin_module_permissions.
  const requireMovementClaimAccess = async (req: any, res: any, next: any) => {
    if (!req.user) return res.status(401).json({ error: "Access token required" });
    if (req.user.onb) return res.status(403).json({ error: "Admin access required" });
    if (req.user.role === "superadmin") return next();
    try {
      const rows: any = await queryDB("SELECT can_view_movement_claims FROM users WHERE id = ?", [req.user.id]);
      if (rows.length > 0 && !!Number(rows[0].can_view_movement_claims)) return next();
      return res.status(403).json({ error: "You don't have access to Check In/Out. Ask your Superadmin to grant it." });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  // Bill Claim self-service routes — same pattern as
  // requireMovementClaimAccess above, gated by can_view_bill_claims.
  // Anyone holding the Bill Claim ("bill_claim") Admin module also passes, so
  // they file / see their own claims from Self Service like everyone else.
  const requireBillClaimAccess = async (req: any, res: any, next: any) => {
    if (!req.user) return res.status(401).json({ error: "Access token required" });
    if (req.user.onb) return res.status(403).json({ error: "Admin access required" });
    if (req.user.role === "superadmin") return next();
    try {
      const rows: any = await queryDB("SELECT can_view_bill_claims FROM users WHERE id = ?", [req.user.id]);
      if (rows.length > 0 && !!Number(rows[0].can_view_bill_claims)) return next();
      if ((await getAdminModules(req.user.id)).includes("bill_claim")) return next();
      return res.status(403).json({ error: "You don't have access to Bill Claim. Ask your Superadmin to grant it." });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  // Budget/Jobs/Job Entry Details self-service routes: same pattern as
  // requireMovementClaimAccess above, gated by can_view_budget_module (ON by
  // default — see the ALTER TABLE above — so this only actually blocks
  // accounts a Superadmin has explicitly turned it off for). Applied only to
  // the unambiguous "User creating their own MPR data" write routes below
  // (new Job/MPR entry, Budget submission) — the GET list routes and the
  // existing-Job "/items" route stay ungated since Admin Panel reporting and
  // the separately-gated Job Edit feature (can_job_edit) also depend on them.
  const requireBudgetModuleAccess = async (req: any, res: any, next: any) => {
    if (!req.user) return res.status(401).json({ error: "Access token required" });
    if (req.user.onb) return res.status(403).json({ error: "Admin access required" });
    if (req.user.role === "superadmin") return next();
    try {
      const rows: any = await queryDB("SELECT can_view_budget_module FROM users WHERE id = ?", [req.user.id]);
      if (rows.length > 0 && !!Number(rows[0].can_view_budget_module)) return next();
      return res.status(403).json({ error: "You don't have access to Budget/Jobs. Ask your Superadmin to grant it." });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  // Reading PEPM data (Budgets, their items, MPR Nos, Jobs): the same people
  // the menu shows it to — the account's Budget switch, Job Edit, or an Admin
  // holding a PEPM module that lists Budgets / MPR Nos (Imports, MPR Nos,
  // Reports, Projects). Before this, any signed-in account could list them
  // even with the Budget switch off.
  const PEPM_READ_MODULES = ["imports", "mprs", "reports", "projects"];
  const requireBudgetRead = async (req: any, res: any, next: any) => {
    if (!req.user) return res.status(401).json({ error: "Access token required" });
    if (req.user.onb) return res.status(403).json({ error: "Admin access required" });
    if (req.user.role === "superadmin") return next();
    try {
      const rows: any = await queryDB("SELECT can_view_budget_module, can_job_edit FROM users WHERE id = ?", [req.user.id]);
      if (rows.length > 0 && (!!Number(rows[0].can_view_budget_module) || !!Number(rows[0].can_job_edit))) return next();
      if (req.user.role === "admin" && (await getAdminModules(req.user.id)).some((m) => PEPM_READ_MODULES.includes(m))) return next();
      return res.status(403).json({ error: "You don't have access to Budget/Jobs. Ask your Superadmin to grant it." });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  // Gate for PUT /api/leave-balances/:userId — editing ANOTHER account's Leave
  // balances (a plain account with no grant can only ever read its own, via the
  // GET route's own-branch below, never write).
  const requireLeaveManager = async (req: any, res: any, next: any) => {
    if (!req.user) return res.status(401).json({ error: "Access token required" });
    try {
      const ok = await hasLeaveManageAccess(req.user.id, req.user.role);
      if (!ok) {
        return res.status(403).json({ error: "You don't have access to manage Leave balances. Ask your Superadmin to grant it." });
      }
      next();
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  // Finer-grained gate layered on TOP of requireLeaveManager above — Leave
  // Manage isn't an Admin Panel "module" (no admin_module_permissions row;
  // access is the flat can_manage_leave boolean requireLeaveManager already
  // checks), so it can't reuse requireModuleLayer()'s getAdminModules()
  // check. Instead this reuses the SAME admin_module_permission_layers
  // storage/helpers (getModulePermissionLayersForModule) with the synthetic
  // module_key "leave_manage" — that table's module_key column is a free
  // string, not FK'd to AdminModuleKey, so this just works. Layer keys here
  // are operation-specific (see LEAVE_MANAGE_LAYER_KEYS), not the generic
  // Read/Edit-Add/Entry-Upload/Delete-Trash/Permanent-Delete set every other
  // module uses — Leave Manage's 4 writes don't map cleanly onto those.
  // Same "no saved rows -> full access" fallback as requireModuleLayer, so
  // granting can_manage_leave alone (today's only lever) keeps working
  // exactly as before until a Superadmin explicitly narrows it.
  // A list = any one of those layers (Leave Manage -> Reports' shared lists).
  const requireLeaveManagerLayer = (layer: typeof LEAVE_MANAGE_LAYER_KEYS[number] | readonly (typeof LEAVE_MANAGE_LAYER_KEYS[number])[]) => async (req: any, res: any, next: any) => {
    if (!req.user) return res.status(401).json({ error: "Access token required" });
    if (req.user.onb) return res.status(403).json({ error: "Admin access required" });
    if (req.user.role === "superadmin") return next();
    try {
      const ok = await hasLeaveManageAccess(req.user.id, req.user.role);
      if (!ok) {
        return res.status(403).json({ error: "You don't have access to manage Leave balances. Ask your Superadmin to grant it." });
      }
      const grantedLayers = await getModulePermissionLayersForModule(req.user.id, "leave_manage");
      const effectiveLayers: readonly string[] = grantedLayers.length > 0 ? grantedLayers : LEAVE_MANAGE_DEFAULT_LAYERS;
      const wanted: readonly string[] = Array.isArray(layer) ? layer : [layer as string];
      if (!wanted.some((l) => effectiveLayers.includes(l))) {
        return res.status(403).json({ error: "You don't have permission to do this. Ask your Superadmin to grant it." });
      }
      next();
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  // --- API Routes ---

  // Sign-in routes (/api/auth/*) live in AuthRoutes.ts.
  registerAuthRoutes(app, { JWT_SECRET, authenticateToken, getAdminModules, getAllModulePermissionLayers, pepmEnabled, queryDB });
  registerFingerprintRoutes(app, { JWT_SECRET, authenticateToken, getAdminModules, getAllModulePermissionLayers, pepmEnabled, queryDB });

  // Projects routes live in ProjectRoutes.ts.
  registerProjectRoutes(app, { authenticateToken, queryDB, requireAdmin, requireModule, requireModuleLayer, hasModuleLayer });

  // Remote Attendance (check-in/check-out, status, mine, corrections,
  // Admin list, and reports) now lives in AttendanceRoutes.ts — registered
  // below via registerAttendanceRoutes(), right after the other split-out
  // modules. ZK biometric device routes (office_attendance) are unaffected
  // and still live further down in this file.
  const { computeMonthlyReport } = registerAttendanceRoutes(app, {
    authenticateToken,
    requireAdmin,
    requireModule,
    queryDB,
    haversineMeters,
    todayInDhaka,
    createApprovalRequest,
    createTemplateApprovalRequest,
    finalizeAttendanceCorrection,
    rejectAttendanceCorrection,
    notifyAttendanceCorrectionFirstApprovers,
    attachApprovalStatuses,
    attachAttendanceCorrectionApproval,
    getAdminModules,
    getAttendanceReportDeptScope
  });

  // Employee Tracking — the APK's background service calls this roughly every
  // 5-10 minutes (foreground, minimized, or fully backgrounded) while the
  // account has can_use_tracking. Gate mirrors requireAttendanceAccess: a
  // Superadmin is implicit, everyone else needs the flag checked fresh against
  // the DB (an Admin can revoke mid-session).
  const requireTrackingAccess = async (req: any, res: any, next: any) => {
    if (!req.user) return res.status(401).json({ error: "Access token required" });
    if (req.user.onb) return res.status(403).json({ error: "Admin access required" });
    if (req.user.role === "superadmin") return next();
    try {
      const rows: any = await queryDB("SELECT can_use_tracking FROM users WHERE id = ?", [req.user.id]);
      if (rows.length === 0 || !Number(rows[0].can_use_tracking)) {
        return res.status(403).json({ error: "You don't have access to Employee Tracking. Ask your Superadmin to grant it." });
      }
      next();
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  // Live Follow (LiveTrackingRoutes.ts) — pushes each ping to whoever is
  // watching and tells the phone how long to keep pinging every few seconds.
  const liveTracking = registerLiveTrackingRoutes(app, {
    authenticateToken,
    requireAdmin,
    requireModule,
    requireModuleLayer,
    queryDB,
    getIo: () => liveIo
  });

  // A Notice was published (or brought back): open apps of its audience fetch
  // /api/notices/active again and show the popup at once (Socket.IO), and a
  // push notification reaches phones/browsers where the app isn't open —
  // tapping it opens the app on the popup. "all" pings every open app (the
  // fetch decides who actually sees it) and pushes to this company's users.
  async function announceNotice(noticeId: number, title: string, audience: number[] | "all", senderId: number, opts: { push?: boolean } = {}) {
    try {
      if (liveIo) {
        if (audience === "all") liveIo.emit("notices:changed");
        else for (const uid of audience) liveIo.to(`user:${uid}`).emit("notices:changed");
      }
      const ids =
        audience === "all" ? ((await queryDB("SELECT id FROM users", [])) || []).map((u: any) => Number(u.id)) : audience.map(Number);
      if (ids.length === 0 || opts.push === false) return;
      await sendPushToUserIds(
        queryDB,
        ids,
        "New notice",
        String(title || "").slice(0, 120),
        { type: "notice", relatedType: "notice", relatedId: String(noticeId) },
        senderId
      );
    } catch (err: any) {
      console.warn("⚠️ Notice announce failed: " + err.message);
    }
  }

  // Employee Tracking routes live in EmployeeTrackingRoutes.ts.
  registerEmployeeTrackingRoutes(app, { announceNotice, authenticateToken, getAdminModules, liveTracking, queryDB, requireAdmin, requireModule, requireModuleLayer, requireTrackingAccess });
  registerTrackingScheduleRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB });

  // Office Attendance (ZKTeco) routes live in OfficeAttendanceRoutes.ts.
  registerOfficeAttendanceRoutes(app, { authenticateToken, dbPool, queryDB, requireAdmin, requireModule, requireModuleLayer, hasModuleLayer, todayInDhaka });
  // Check In/Out routes live in MovementClaimRoutes.ts.
  registerMovementClaimRoutes(app, { authenticateToken, haversineMeters, queryDB, requireAdmin, requireModule, requireMovementClaimAccess, toDateOnlyString });

  // Payroll Module (Self Service -> Payroll / Admin Panel -> Payroll) — full
  // Salary Structure / Employee Advances / Payroll run workflow, kept in its
  // own file (PayrollRoutes.ts) from the start. Permission-gated like every
  // other module: requireModule('payroll') lets a Superadmin through
  // unconditionally and otherwise requires the 'payroll' grant in
  // admin_module_permissions (Admin Panel -> Users -> Module Access);
  // requireAdmin is layered in front of it the same way every other
  // Admin-Panel-gated module route in this file does.
  // Payroll -> Approval (HR -> Audit -> Accounts) and Activity Log. Registered
  // before every other payroll route: its logger has to see each /api/payroll
  // request, and its GET routes would otherwise be caught by GET /api/payroll/:id.
  // Payroll's own gate: reading (GET, and the page's own visit log) is open to
  // the "payroll_view" layer too; every change still needs "read".
  const SALARY_SETUP_PATH = /^\/api\/payroll\/(salary-structures|salary-components|pay-grades)(\/|$)/;
  const requirePayroll = (k: "payroll") => async (req: any, res: any, next: any) => {
    const reading = req.method === "GET" || (req.method === "POST" && String(req.originalUrl || "").split("?")[0] === "/api/payroll/access-log");
    if (reading && (await hasModuleLayer(req.user, k, "payroll_view").catch(() => false))) return next();
    // Accounts' Run Payroll layer reads what its steps 3–5 show.
    if (reading && (await hasModuleLayer(req.user, k, "payroll_calculate").catch(() => false))) return next();
    // The HR Director and the MD read what they review (days-first order, 8 Dec 2026).
    if (reading && ((await hasModuleLayer(req.user, k, "hrd_review").catch(() => false)) || (await hasModuleLayer(req.user, k, "md_approve").catch(() => false)))) return next();
    // Accounts' "Salary Setup — add / change": salary structures, components
    // and pay grades (the amounts still need "See salary amounts").
    if (SALARY_SETUP_PATH.test(String(req.originalUrl || "").split("?")[0]) && (await hasModuleLayer(req.user, k, "salary_setup").catch(() => false))) return next();
    return requireModuleLayer(k, "read")(req, res, next);
  };
  // "See salary amounts": without it every Payroll answer is masked and no
  // change is allowed (payrollAmountMask.ts) — before every Payroll route.
  app.use(
    "/api/payroll",
    payrollAmountGuard({
      authenticateToken,
      canSeeAmounts: (u) => hasModuleLayer(u, "payroll", "salary_amounts"),
      // HR printing the MD's copy: the salary sheet with its amounts, only
      // while the month is with the MD, only to HR ("Payroll"), only for the
      // print (?print=md) — HR's screens never show amounts.
      unmaskRead: async (req: any) => {
        // Days-first order: the HR Director's / MD's signed copies of the days carry no amounts.
        const fm = /^\/api\/payroll\/approval\/files\/(\d+)$/.exec(String(req.originalUrl || "").split("?")[0]);
        if (fm) {
          const f: any = ((await queryDB("SELECT f.stage, b.flow FROM payroll_review_files f JOIN payroll_batches b ON b.id = f.batch_id WHERE f.id = ?", [Number(fm[1])]).catch(() => [])) || [])[0];
          return !!f && f.flow === "days" && (f.stage === "hrd" || f.stage === "md");
        }
        const m = /^\/api\/payroll\/approval\/(\d{4}-\d{2})\/salary-sheet$/.exec(String(req.originalUrl || "").split("?")[0]);
        if (!m || String(req.query?.print || "") !== "md") return false;
        if (!(await hasModuleLayer(req.user, "payroll", "read").catch(() => false))) return false;
        const b = await payrollBatchFor(queryDB, m[1]);
        return b?.status === "md_review";
      }
    })
  );
  registerPayrollApprovalRoutes(app, {
    authenticateToken,
    requireAdmin,
    requireModule: requirePayroll,
    requireModuleLayer,
    hasModuleLayer,
    queryDB,
    createAlert
  });
  // Registered first: its /api/payroll/pay-items and /api/payroll/adjustments
  // would otherwise be caught by PayrollRoutes' GET /api/payroll/:id.
  registerPayrollItemsRoutes(app, { authenticateToken, requireAdmin, requireModule: requirePayroll, requireModuleLayer, queryDB });
  // Run Payroll split: HR submits the month's days, Accounts calculates
  // (PayrollRunDrafts.ts). Before PayrollRoutes' GET /api/payroll/:id.
  registerPayrollRunDraftRoutes(app, { authenticateToken, requireAdmin, requireModule: requirePayroll, requireModuleLayer, hasModuleLayer, queryDB, createAlert });
  // Days-first order: the days with the HR Director and the MD before Accounts (PayrollDaysReview.ts).
  registerPayrollDaysReviewRoutes(app, { authenticateToken, requireAdmin, requireModule: requirePayroll, hasModuleLayer, queryDB, createAlert });
  // Every existing payroll route needs the module's "read" layer (on by
  // default; "payroll_view" is enough to read); the salary month setting
  // needs "salary_month" (ticked only).
  registerPayrollRoutes(app, {
    authenticateToken,
    requireAdmin,
    requireModule: requirePayroll,
    requireModuleLayer,
    hasModuleLayer,
    getAdminModules,
    queryDB,
    getAttendanceReportDeptScope,
    computeMonthlyReport
  });

  // Asset Management (Employee Profile -> My Assets / New Requisition /
  // Requisition Status, plus Admin Panel -> Asset Management) — kept in its
  // own file (AssetManagementRoutes.ts), same reasoning as
  // profileRoutes.ts/holidayRoutes.ts/Alerts.ts/PayrollRoutes.ts above. The
  // Line Manager approval step inside it is deliberately NOT gated by
  // requireModule — only the IT/Admin inventory + final-approval routes are,
  // via the new 'asset_management' AdminModuleKey (Admin Panel -> Users ->
  // Module Access).
  registerAssetManagementRoutes(app, {
    authenticateToken,
    requireAdmin,
    requireModule,
    queryDB,
    getAdminModules,
    createAlert,
    createTemplateApprovalRequest,
    getCurrentStepApprovers,
    isAssetFulfillerStep,
    finalizeAssetRequisitionApproval
  });

  // Vehicle Requisition & Management (Self Service -> Book a Ride / Ride
  // Status, plus Admin Panel -> Vehicle Management) — kept in its own file,
  // same reasoning as AssetManagementRoutes.ts above. Routed through the
  // same Dynamic Approval Engine as Asset Requisition (request_type
  // 'vehicle', a single "HR/Admin Review" Layer per the flowchart — see
  // LAYER_NAMES in ApprovalTemplateManager.tsx); approve/reject happens from
  // Admin Panel -> Approvals / "My Approvals" like every other module, and
  // this file's own PUT .../assign is only the post-approval "assign a
  // vehicle + driver" step (mirrors POST /api/assets/requisitions/:id/fulfill).
  ({ expireOverdueRides } = registerVehicleManagementRoutes(app, {
    authenticateToken,
    requireAdmin,
    requireModule,
    queryDB,
    getAdminModules,
    createAlert,
    createTemplateApprovalRequest,
    getCurrentStepApprovers,
    isVehicleMaintainerStep,
    finalizeVehicleRequisitionApproval,
    requireModuleLayer,
    hasModuleLayer,
    rideChanged: (userIds: number[]) => liveTracking.rideChanged(userIds)
  }));

  // 360 ERP SSO (Sidebar -> "360 ERP") — kept in its own file, same reasoning
  // as AssetManagementRoutes.ts/PayrollRoutes.ts above.
  registerErp360SsoRoutes(app, {
    authenticateToken,
    queryDB
  });
  // ...and the other way: 360 ERP -> CredenceHR (Erp360InboundSsoRoutes.ts).
  registerErp360InboundSsoRoutes(app, { JWT_SECRET, authenticateToken, requireApiService: requireModuleLayer("developer_options", "api_service"), getAdminModules, getAllModulePermissionLayers, pepmEnabled, queryDB });
  // Partner apps' read-only lists (same App ID / Secret and gate as partner SSO).
  registerServiceApiRoutes(app, { queryDB });
  // Admin Panel -> Developer Options: Access Logs and API Client (DeveloperOptionsRoutes.ts).
  registerDeveloperOptionsRoutes(app, {
    authenticateToken,
    requireApiService: requireModuleLayer("developer_options", "api_service"),
    requireApiClient: requireModuleLayer("developer_options", "api_client"),
    queryDB
  });
  // Welcome slides shown once per account (WelcomeSlidesRoutes.ts).
  registerWelcomeSlidesRoutes(app, { authenticateToken, requireSuperAdmin, queryDB });

  // Employee Transfer (Admin Panel -> Employees -> "Transfer / Change Role")
  // — kept in its own file (EmployeeTransferRoutes.ts), same reasoning as
  // AssetManagementRoutes.ts/PayrollRoutes.ts above. Lives under the existing
  // 'employees' module rather than a new AdminModuleKey.
  registerEmployeeTransferRoutes(app, {
    authenticateToken,
    requireAdmin,
    requireModule,
    queryDB,
    todayInDhaka
  });

  // World-class HRM extension modules (Exit/Offboarding, Performance
  // Management, Recruitment/ATS, Grievance & Disciplinary, HR Analytics,
  // Document Vault) — each its own AdminModuleKey, each in its own file,
  // same reasoning as every registerXRoutes call above.
  registerExitOffboardingRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, hasModuleLayer, queryDB, getAdminModules, createAlert, schedule: !!(isMySQLConnected && dbPool) });
  registerPerformanceRoutes(app, { authenticateToken, requireAdmin, requireModule, queryDB, getAdminModules });
  registerRecruitmentRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, hasModuleLayer, queryDB });
  registerGrievanceRoutes(app, { authenticateToken, requireAdmin, requireModule, queryDB, getAdminModules, createAlert });
  registerTaskRoutes(app, { authenticateToken, queryDB, getAdminModules, createAlert });
  // Targets: Self Service -> My Targets and Admin Panel -> Target Reports.
  registerTargetRoutes(app, { authenticateToken, queryDB, hasModuleLayer, createAlert });
  // Mobile Bill (company SIMs, limits, bills, reports) — limit raise requests
  // ride the Dynamic Approval Engine (request_type 'mobile').
  // Employee Tracking -> Stay Report (time at each place, day by day).
  registerTrackingStayReportRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB });
  registerMobileBillRoutes(app, { authenticateToken, queryDB, getAdminModules, createAlert, createTemplateApprovalRequest, getCurrentStepApprovers, hasModuleLayer });
  registerSimInventoryRoutes(app, { authenticateToken, queryDB, hasModuleLayer });
  registerAttendanceAdminEditRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB, todayInDhaka, getAttendanceReportDeptScope, createAlert });
  // Self Service loan / salary advance requests — ride the Dynamic Approval
  // Engine (request_type 'loan'); Payroll creates the loan.
  registerLoanRequestRoutes(app, { authenticateToken, queryDB, getAdminModules, createAlert, createTemplateApprovalRequest, getCurrentStepApprovers });
  // Loans: Accounts pays them out; each loan's own repayment plan (LoanPlan.ts).
  registerLoanPlanRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB, createAlert });
  registerHRAnalyticsRoutes(app, { authenticateToken, requireAdmin, requireModule, queryDB });
  // Management Dashboard: the whole company for one month vs the month before.
  registerManagementDashboardRoutes(app, { authenticateToken, requireModule, hasModuleLayer, queryDB, todayInDhaka });
  registerDocumentVaultRoutes(app, { authenticateToken, requireAdmin, requireModule, queryDB, getAdminModules });
  // E-Signature: signers in order, signature images, signed PDF, public /verify (ESignRoutes.ts).
  registerESignRoutes(app, { authenticateToken, requireAdmin, requireModule, hasModuleLayer, getAdminModules, queryDB, createAlert });
  // Self Service -> My Payslip (PayslipRoutes.ts, users.can_view_payslip).
  registerPayslipRoutes(app, { authenticateToken, queryDB });
  // Email a report PDF / Excel (ReportEmailRoutes.ts, users.can_email_reports).
  registerReportEmailRoutes(app, { authenticateToken, queryDB });
  registerHROperationsRoutes(app, { authenticateToken, requireAdmin, requireModule, requireAnyModule, queryDB, getAdminModules, todayInDhaka, createAlert });
  registerOnboardingRoutes(app, { authenticateToken, requireModule, hasModuleLayer, queryDB, withTransaction: isMySQLConnected && dbPool ? withDbTransaction : undefined });
  // HR reminders (probation / contract / document / retirement / increment
  // dates) — alerts + push, hourly; HR Operations -> Dashboard lists them.
  registerHrReminderRoutes(app, { authenticateToken, requireModule, requireModuleLayer, hasModuleLayer, queryDB, createAlert, todayInDhaka, schedule: !!(isMySQLConnected && dbPool) });
  // Employee 360 (HR Operations -> Service Book): experience / education /
  // family / training records + every other module's data for one Employee.
  registerEmployee360Routes(app, { authenticateToken, requireModule, queryDB, getAdminModules, todayInDhaka });
  registerEmployeeActivityRoutes(app, { authenticateToken, requireModule, requireModuleLayer, hasModuleLayer, getAdminModules, queryDB });
  // Self Service -> My Team: a Head / Supervisor's own people, read-only (no module — see the file).
  registerMyTeamRoutes(app, { authenticateToken, queryDB });
  // Admin Panel -> Chat Data (Superadmin only): retention period, legal holds, export, audit log.
  registerChatDataRoutes(app, { authenticateToken, requireSuperAdmin, queryDB });
  // Employee Reports: every Employee's 360 facts in one table, saved and
  // scheduled reports, previous-company name matching.
  registerHrReportsRoutes(app, { authenticateToken, requireModule, queryDB, getAdminModules, todayInDhaka, createAlert, hasModuleLayer });
  registerHrQuickReportsRoutes(app, { authenticateToken, requireModuleLayer, hasModuleLayer, queryDB, todayInDhaka });
  // Reports & Insights: Attendance / Leave / Claim / Bill / Asset / Vehicle
  // reports in one place (ReportsInsightsRoutes.ts).
  // Admin Panel -> Data Import (DataImportRoutes.ts): employees, leave,
  // claims and attendance history from an Excel/CSV sheet; each kind needs
  // its own module (a Superadmin has them all).
  registerDataImportRoutes(app, { authenticateToken, requireAdmin, queryDB, getAdminModules, hasModuleLayer, today: todayInDhaka, adjustLeaveTypeBalance, ensureDefaultLeaveBalances: (ids: number[]) => ensureDefaultLeaveBalances(ids) });

  registerReportsInsightsRoutes(app, {
    authenticateToken,
    requireAdmin,
    queryDB,
    getAdminModules,
    todayInDhaka,
    getDeptScope: (kind, userId) =>
      kind === "attendance"
        ? getAttendanceReportDeptScope(userId)
        : kind === "leave"
          ? getLeaveApplicationDeptScope(userId)
          : getBillClaimDeptScope(userId)
  });
  // Information requests: ask employees for missing documents / nominee /
  // emergency contact; HR approves each submission before it is recorded.
  registerInfoRequestRoutes(app, { authenticateToken, requireModule, queryDB, getAdminModules, todayInDhaka, createAlert });
  // Site Attendance — supervisor muster roll for people who never use the app
  // (SiteAttendanceRoutes.ts).
  // Multi-company: companies, who may enter which (CompanyRoutes.ts).
  registerCompanyRoutes(app, { authenticateToken, requireSuperAdmin, queryDB, getAdminModules, withTransaction: withDbTransaction });
  registerSiteAttendanceRoutes(app, { authenticateToken, requireModule, queryDB, getAdminModules, todayInDhaka, haversineMeters, createAlert });

  // Employee Directory (Self Service -> "Employee Directory") — kept in its
  // own file (EmployeeDirectoryRoutes.ts), same reasoning as
  // EmployeeTransferRoutes.ts above. Deliberately NOT requireAdmin/
  // requireModule-gated — every signed-in account can browse the roster; see
  // that file's own comment for why the SELECT stays limited to
  // directory-safe columns.
  // Admin Dashboard figures with no screen of their own (AdminDashboardRoutes.ts).
  // Admin Panel -> Timesheet Corrections (TimesheetCorrectionRoutes.ts), apart from Remote Attendance.
  registerTimesheetCorrectionRoutes(app, { authenticateToken, requireAdmin, queryDB, getAdminModules, getCurrentStepApprovers });
  registerAdminDashboardRoutes(app, { authenticateToken, queryDB, getAdminModules, todayInDhaka, getCurrentStepApprovers, hasModuleLayer });
  // Sidebar: what is waiting per menu item, only items this account can open (SidebarCounts.ts).
  registerSidebarCountRoutes(app, { authenticateToken, queryDB, hasModuleLayer, getBillClaimDeptScope });
  // AI Assistant — floating chat helper for every account (AiAssistantRoutes.ts).
  registerAiAssistantRoutes(app, { authenticateToken, queryDB, getAdminModules, todayInDhaka, hasModuleLayer, requireModule });
  registerDeviceRoutes(app, { authenticateToken, requireSuperAdmin, queryDB });
  registerActiveUsersRoutes(app, { authenticateToken, requireSuperAdmin, queryDB });
  registerSessionSecurityRoutes(app, { authenticateToken, requireSuperAdmin, queryDB });
  // Forgot password: email code / ask HR (Users layer "password_requests").
  registerPasswordResetRoutes(app, { authenticateToken, requireAdmin, requireSuperAdmin, requireModuleLayer, queryDB, secret: JWT_SECRET, createAlert });
  // Users -> App updates: whose phone has the newest Android app (layer "app_updates").
  registerAppUpdatesRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB });
  registerWebPushRoutes(app, { authenticateToken, queryDB });
  registerEmployeeDirectoryRoutes(app, {
    authenticateToken,
    queryDB
  });

  // Bill Claim (Admin Panel -> Conveyance, Conveyance
  // Disbursement, and the User Panel's own self-service card) — kept in its
  // own file (BillClaimRoutes.ts), same reasoning as
  // profileRoutes.ts/holidayRoutes.ts/Alerts.ts/UserManagement.ts above.
  // Bill Disbursement -> Claim Report (BillClaimReport.ts).
  registerBillClaimReportRoutes(app, { authenticateToken, requireAdmin, requireModuleLayer, queryDB, getBillClaimDeptScope });
  registerBillClaimRoutes(app, {
    authenticateToken,
    requireAdmin,
    requireModule,
    requireAnyModule,
    requireBillClaimAccess,
    requireModuleLayer,
    hasModuleLayer,
    queryDB,
    createAlert,
    getAdminModules,
    createTemplateApprovalRequest,
    getCurrentStepApprovers,
    attachApprovalStatuses,
    attachBillClaimApproval,
    finalizeBillClaimApproval,
    rejectBillClaimRecord,
    toDateOnlyString,
    todayInDhaka,
    getBillClaimDeptScope
  });

  // Bill Claim Policy — rules + categories the Superadmin edits (BillClaimPolicy.ts).
  registerBillClaimPolicyRoutes(app, { authenticateToken, requireBillClaimAccess, queryDB, getAdminModules, hasModuleLayer, todayInDhaka });
  registerDataCleanupRoutes(app, { authenticateToken, queryDB, withTransaction: isMySQLConnected && dbPool ? withDbTransaction : undefined, leaveYearLedger, closedPayMonthFor });

  // Approve Applications / generic Approval workflow (chain config, Admin
  // approvals list+act, My Approvals list+act, Approval Templates, Template
  // Assignments) now lives in ApprovalRoutes.ts — registered below via
  // registerApprovalRoutes(). Leave's own reliever-decision route is
  // unaffected and still lives further down in this file.
  // Requests that had no approver move on once one is set (every 10 minutes
  // too, besides whenever an approvals list is opened).
  setInterval(() => void rehomeAwaitingApprovals().catch(() => {}), 10 * 60 * 1000);
  // Pending requests follow Supervisor changes, blocked / inactive approvers
  // and Template Layer changes (reconcilePendingApprovals): right after such
  // a save (requestApprovalReconcile) and every 2 minutes.
  setApprovalReconcileHandler(async () => {
    await reconcilePendingApprovals();
    await companyStore.exit(() => rehomeAwaitingApprovals());
  });
  // Tracked phones that went quiet get a silent wake-up push (TrackingWake.ts).
  if (runsBackgroundJobs()) startTrackingWakeJob(queryDB);
  if (runsBackgroundJobs()) {
    setInterval(() => requestApprovalReconcile(0), 2 * 60 * 1000);
    setTimeout(() => requestApprovalReconcile(0), 20 * 1000);
  }
  // "Details" of any request, for whoever approves it (ApprovalDetailsRoutes.ts).
  registerApprovalDetailsRoutes(app, { authenticateToken, queryDB, getAdminModules, getApprovalChain, getCurrentStepApprovers, toDateOnlyString, hasModuleLayer });
  registerTeamTemplateRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB, onChange: () => requestApprovalReconcile() });
  registerApprovalRoutes(app, {
    hasModuleLayer,
    rehomeAwaitingApprovals,
    reconcilePendingApprovals,
    authenticateToken,
    requireAdmin,
    requireSuperAdmin,
    requireModule,
    requireModuleLayer,
    queryDB,
    getApprovalChain,
    performApprovalAction,
    toDateOnlyString,
    attachApprovalStatuses,
    getCurrentStepApprovers,
    isVehicleMaintainerStep,
    isAssetFulfillerStep,
    isConveyanceDisburserStep,
    createAlert
  });

  // Superadmin diagnostic routes live in DebugRoutes.ts.
  registerDebugRoutes(app, { authenticateToken, queryDB, requireSuperAdmin, resolveSupervisorApprover });

  // Employee Directory routes (Admin Panel -> Employees) live in EmployeeRoutes.ts.
  registerEmployeeHeadcountRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB });
  // Employees -> Photos: who has no profile photo, and the reminder.
  // Chat -> Calendar (MeetingCalendar.ts).
  registerMeetingCalendarRoutes(app, { authenticateToken, queryDB });
  registerEmployeePhotoRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB });
  registerEmployeeRoutes(app, { ADMIN_MODULE_KEYS, EMPLOYEE_EXT_FIELDS, authenticateToken, getModulePermissionLayersForModule, hasModuleLayer, normalizeEmployeeExtValue, queryDB, requireAdmin, requireModule, requireModuleLayer, todayInDhaka });

  // Notices routes live in NoticeRoutes.ts.
  registerNoticeRoutes(app, { announceNotice, authenticateToken, queryDB, requireAdmin, requireModule, requireModuleLayer, hasModuleLayer, getAdminModules, runJobs: runsBackgroundJobs() });

  // MPR Numbers, Budgets, Rate File, Delivery Date conditions and Jobs routes live in BudgetImportRoutes.ts.
  registerBudgetImportRoutes(app, { authenticateToken, bulkInsert, dbPool, findOrCreateMpr, findOrCreateProject, isMySQLConnected, queryDB, requireAdmin, requireBudgetModuleAccess, requireBudgetRead, requireModule, scopedExecute, toDateOnlyString, todayInDhaka, createAlert });
  // Condition Set -> Material conditions (MaterialConditionsRoutes.ts).
  registerMaterialConditionsRoutes(app, { authenticateToken, requireAdmin, requireModule, queryDB });

  // MPR Entries — kept in its own file (EntriesRoutes.ts), same reasoning as
  // profileRoutes.ts/holidayRoutes.ts/Alerts.ts/UserManagement.ts/
  // BillClaimRoutes.ts/AttendanceRoutes.ts/LeaveRoutes.ts above.
  registerEntriesRoutes(app, {
    authenticateToken,
    requireAdmin,
    requireSuperAdmin,
    requireModule,
    getAdminModules,
    requireModuleLayer,
    hasModuleLayer,
    requireBudgetModuleAccess,
    requireBudgetRead,
    queryDB,
    todayInDhaka,
    parseQtyNumber,
    toDateOnlyString
  });
  // Admin Panel -> MPR Edit Log: history, refused tries, Needs update, People.
  registerMprEditLogRoutes(app, { authenticateToken, requireModule, requireModuleLayer, queryDB, todayInDhaka });


  // Self Service -> Leave Balances & Leave Applications — kept in its own
  // file (LeaveRoutes.ts), same reasoning as profileRoutes.ts/holidayRoutes.ts/
  // Alerts.ts/UserManagement.ts/BillClaimRoutes.ts/AttendanceRoutes.ts
  // above.
  ({ ensureDefaultLeaveBalances } = registerLeaveRoutes(app, {
    authenticateToken,
    queryDB,
    requireAdmin,
    requireModule,
    getLeaveApplicationDeptScope,
    requireLeaveManager,
    requireLeaveManagerLayer,
    hasLeaveManageAccess,
    getApprovalChain,
    getCurrentStepApprovers,
    createAlert,
    approveLeaveApplicationReliever,
    rejectLeaveApplicationReliever,
    isValidLeaveType,
    getLeaveTypeLabel,
    getLeaveTypeBalance,
    adjustLeaveTypeBalance,
    leaveYearLedger,
    createTemplateApprovalRequest,
    finalizeLeaveApplicationApproval,
    notifyLeaveFirstApprovers
  }));

  // --- Vite Middleware / Static Serving ---
  // Node http.Server created up front (not app.listen yet) so Vite's HMR
  // WebSocket can attach to THIS exact server below. Without this, Vite in
  // middlewareMode spins up its own separate standalone WS server on a fixed
  // port (24678) that isn't reachable from another device on the network
  // (e.g. opening the app via a LAN IP like 192.168.x.x) — that's what was
  // causing the "WebSocket handshake ... 400" / "WebSocket closed without
  // opened" errors in the browser console. Sharing this server means HMR
  // rides over the same host:port the app is already being loaded from,
  // whatever port that ends up being (see the port-fallback logic below).
  const httpServer = http.createServer(app);

  // Real-time messaging (Chat -> Direct/Group/Community) — Socket.IO shares
  // this same httpServer (same reasoning as Vite's HMR WebSocket just above:
  // one process, one port, works identically through the APK's WebView and
  // over a LAN IP). REST endpoints (room/message history, attachments,
  // member management) come from registerChatRoutes; setupChatSocket wires
  // the live 'send_message'/'typing'/'presence_change' events on top of it.
  const io = new SocketIOServer(httpServer, { cors: { origin: socketCorsOrigin() } });
  liveIo = io;
  setAlertsIo(io);

  // Step 1 of making this app safe to run as more than one server process
  // behind a load balancer (needed once usage grows past what a single
  // process can handle, e.g. ~1000 concurrent employees): Socket.IO's
  // default adapter only broadcasts io.to(...)/io.emit(...) to sockets
  // connected to THIS process. With two+ processes behind a load balancer,
  // a chat message sent by a user on instance A would never reach a
  // recipient whose socket landed on instance B. The Redis adapter fixes
  // that by publishing every broadcast through Redis pub/sub so all
  // instances see it, regardless of which one a given socket is on.
  // Opt-in via REDIS_URL — with it unset (today's single-process
  // deployment), Socket.IO keeps using its default in-memory adapter
  // exactly as before, so this is a no-op until REDIS_URL is actually
  // configured on a multi-instance deployment.
  // With it on, presence (ChatRoutes.ts) and calls (CallRoutes.ts) work
  // across workers too, and background jobs run in one worker only
  // (jobRunner.ts).
  if (process.env.REDIS_URL) {
    // Redis must answer within a few seconds at startup; if it doesn't (not
    // installed / not running / wrong REDIS_URL) the app starts WITHOUT it,
    // with one clear warning, instead of retrying for ever — which used to
    // keep the server from starting at all and fill the log with
    // ECONNREFUSED. Once connected, a Redis restart is retried with a
    // back-off, and its errors are logged at most once a minute.
    let adapterReady = false;
    const lastLogged: Record<string, number> = {};
    const logRedisError = (which: string, err: any) => {
      if (!adapterReady) return; // startup failure is reported once below
      const now = Date.now();
      if (now - (lastLogged[which] || 0) < 60_000) return;
      lastLogged[which] = now;
      console.error(`Socket.IO Redis ${which} client error (retrying): ${err?.code || err?.message || err}`);
    };
    let pubClient: any = null;
    let subClient: any = null;
    // While Redis is down (restart, network blip) the adapter's own pending
    // publishes fail with nobody awaiting them; Node would end the whole
    // server on that unhandled rejection. Only those Redis connection
    // errors are caught here — anything else still ends the process as
    // before (PM2 restarts it).
    let redisDown = false;
    const REDIS_CONN_ERR = /EPIPE|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ClientClosed|SocketClosed|Connection ?Timeout|The client is closed|Socket closed/i;
    process.on("unhandledRejection", (reason: any) => {
      const text = `${reason?.name || ""} ${reason?.code || ""} ${reason?.message || reason}`;
      if (adapterReady && REDIS_CONN_ERR.test(text)) {
        logRedisError("connection", reason);
        return;
      }
      if (isDbDownError(reason)) return logDbDown(reason);
      throw reason;
    });
    try {
      const { createAdapter } = await import("@socket.io/redis-adapter");
      const { createClient } = await import("redis");
      pubClient = createClient({
        url: process.env.REDIS_URL,
        socket: {
          connectTimeout: 5000,
          // false = give up (only before the first successful connect).
          reconnectStrategy: (retries: number) => (adapterReady ? Math.min(500 * (retries + 1), 10_000) : false)
        }
      });
      subClient = pubClient.duplicate();
      for (const [c, which] of [[pubClient, "pub"], [subClient, "sub"]] as const) {
        c.on("error", (err: any) => {
          redisDown = true;
          logRedisError(which, err);
        });
        c.on("ready", () => {
          if (redisDown && adapterReady) console.log(` Socket.IO Redis ${which} client reconnected.`);
          redisDown = false;
        });
      }
      await Promise.race([
        Promise.all([pubClient.connect(), subClient.connect()]),
        new Promise((_, reject) => setTimeout(() => reject(new Error("no answer within 6 seconds")), 6000))
      ]);
      io.adapter(createAdapter(pubClient, subClient));
      adapterReady = true;
      console.log(" Socket.IO Redis adapter connected — ready for multi-instance deployment.");
    } catch (err: any) {
      for (const c of [pubClient, subClient]) {
        try {
          await c?.disconnect();
        } catch {
          // already closed
        }
      }
      console.warn(
        `⚠️ Redis not reachable at ${process.env.REDIS_URL} (${err?.code || err?.message || err}) — running WITHOUT it. ` +
          "Fine for a single process; with several PM2 workers chat, notifications, presence and calls between workers will not work until Redis is running and the app is restarted."
      );
    }
  }

  registerChatRoutes(app, io, { authenticateToken, queryDB });
  // Chat -> Project Photos: the shared inbox of the project sites' daily photos.
  registerSitePhotoRoutes(app, io, { authenticateToken, queryDB, withTransaction: withDbTransaction });
  // Assistant live support — a human answers inside the Assistant (AssistantSupportRoutes.ts).
  registerAssistantSupportRoutes(app, { authenticateToken, queryDB, io });
  setupChatSocket(io, { queryDB, jwtSecret: JWT_SECRET });
  // Chat audio/video calls — WebRTC signaling on the same socket (CallRoutes.ts).
  registerCallRoutes(app, { authenticateToken, queryDB });
  setupCallSocket(io, { queryDB });
  // Group audio / video calls from a Group / Community chat (same Calls access).
  setupGroupCallSocket(io, { queryDB, callAccess: (userId: number) => callAccess(queryDB, userId) });
  // Credence Mail — users' own mailboxes over IMAP/SMTP (MailRoutes.ts).
  registerMailRoutes(app, io, { authenticateToken, queryDB, isMySQL: () => !!(isMySQLConnected && dbPool), requireModuleLayer, hasModuleLayer });
  // Duty Roster — shifts and who works which shift when (RosterRoutes.ts).
  registerMprDispatchRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, hasModuleLayer, queryDB, parseQtyNumber, toDateOnlyString, todayInDhaka, createAlert });
  registerPoImportRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, queryDB });
  registerRosterRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, hasModuleLayer, queryDB, todayInDhaka, createAlert });
  // Overtime: rules, daily calculation, approval, My OT (OvertimeRoutes.ts)
  // and guard posts (GuardRoutes.ts).
  registerOvertimeRoutes(app, { authenticateToken, requireAdmin, requireModuleLayer, hasModuleLayer, queryDB, todayInDhaka });
  registerGuardRoutes(app, { authenticateToken, requireAdmin, requireModuleLayer, hasModuleLayer, queryDB });
  // Break Time (Self Service + Admin Panel module "break_time").
  registerBreakRoutes(app, { authenticateToken, requireAdmin, requireModuleLayer, hasModuleLayer, queryDB, todayInDhaka });
  // SIM & ID card requisitions: Self Service, My Onboarding, HR Operations.
  registerRequisitionRoutes(app, { authenticateToken, requireModuleLayer, hasModuleLayer, queryDB });

  // Self Service -> Give feedback; Admin Panel -> User Feedback (FeedbackRoutes.ts).
  registerFeedbackRoutes(app, { authenticateToken, requireAdmin, requireSuperAdmin, requireModule, requireModuleLayer, hasModuleLayer, queryDB });
  // Chat -> report a message; Admin Panel -> Chat Reports (ChatReportRoutes.ts).
  registerChatStickerRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, hasModuleLayer, queryDB });
  registerChatReportRoutes(app, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, hasModuleLayer, queryDB });
  // Settings & Administration -> Manage Extension (module "manage_extension").
  registerExtensionRoutes(app, { authenticateToken, requireAdmin, requireModuleLayer, hasModuleLayer, queryDB, onChanged: clearEmployeeDirectoryCache });
  // The app's opening reads in one request (BootBatchRoutes.ts): each one
  // still answered by its own route above, asked over 127.0.0.1.
  registerBootBatchRoutes(app, { authenticateToken, port: () => Number((httpServer.address() as any)?.port) || 0 });

  // An /api address no route answered: 404 JSON; bad JSON / thrown errors:
  // JSON too (ApiErrors.ts). After every route, before the web app.
  // The Android app on the login page and its version for the app's update
  // popup (AndroidApkRoute.ts) — ahead of the API's 404 and of the web
  // app, whose catch-all would otherwise answer a missing APK with
  // index.html.
  registerApkDownload(app);

  apiNotFoundAndErrors(app);

  // The Vite dev server (no bundling, nothing cached, hundreds of small
  // requests per open, a full reload whenever the network comes back) is
  // for working on the code only. The built server (npm start / pm2 ->
  // dist/server.cjs) always serves the built app with its year-long asset
  // cache — even if NODE_ENV was left unset — unless NODE_ENV=development is
  // asked for explicitly. A phone app pointed at a dev server re-downloads the
  // whole program on every open (the Dashboard skeleton every time).
  const builtServer = /server\.cjs$/i.test(String(process.argv[1] || "")) || (typeof __filename !== "undefined" && /server\.cjs$/i.test(__filename));
  const devServer = process.env.NODE_ENV === "development" || (process.env.NODE_ENV !== "production" && !builtServer);
  if (devServer) {
    console.warn(
      "\n*** DEV MODE: the Vite dev server is answering the web app — slow, nothing is cached. On a live server run `npm run build` then `npm start` (or `npm run pm2:start`). ***\n"
    );
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: { server: httpServer } },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    // Vite fingerprints every file under dist/assets with a content hash in its
    // filename (e.g. index-CjhHvc1R.js) — a file at that exact URL can never
    // change, only get replaced by a differently-named one on the next build.
    // That makes it safe to tell the phone/browser to cache those far into the
    // future and skip the network entirely on repeat app opens (this is what
    // actually fixes the "reload shows a long white screen" symptom — the
    // static assets: true first attempt above still refetches everything
    // every single time otherwise, even when nothing changed). index.html
    // itself is deliberately excluded — it's what references those hashed
    // filenames, so it must always be revalidated or the app could get stuck
    // loading an old build's index.html pointing at assets from an even
    // older build.
    app.use(
      express.static(distPath, {
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          }
        }
      })
    );
    // Every other address is the app itself (index.html). A regular
    // expression, because the Express 4 this app runs on reads "*all" as
    // "any path ending in all" — / and /admin/... got "Cannot GET".
    app.get(/^(?!\/api\/|\/assets\/).*/, (req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  // Port fallback helper
  const startListening = (currentPort: number) => {
    const server = httpServer.listen(currentPort, "0.0.0.0", () => {
      console.log(` Server running on http://localhost:${currentPort}`);
    });
    server.on("error", (err: any) => {
      if (err.code === "EADDRINUSE") {
        console.warn(`Port ${currentPort} is busy, trying port ${currentPort + 1}...`);
        startListening(currentPort + 1);
      } else {
        console.error("Server error:", err);
      }
    });
  };

  startListening(PORT);
}

startServer();