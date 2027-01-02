export type UserRole = 'superadmin' | 'admin' | 'user';

// Every Admin Panel tab. A Superadmin implicitly has all of these; a plain Admin
// only sees/uses the ones the Superadmin has explicitly granted via
// PUT /api/users/:id/module-permissions. Mirrors ADMIN_MODULE_KEYS in server.ts.
export type AdminModuleKey = 'projects' | 'branches' | 'mprs' | 'imports' | 'reports' | 'users' | 'recycle' | 'editlog' | 'attendance' | 'timesheet_corrections' | 'attendance_reports' | 'leave_applications' | 'notices' | 'claims' | 'approvals' | 'bill_claim' | 'disbursement' | 'employees' | 'departments' | 'designations' | 'tracking' | 'office_attendance' | 'holidays' | 'payroll' | 'asset_management' | 'vehicle_management' | 'vehicle_maintainer' | 'exit_offboarding' | 'performance_management' | 'recruitment' | 'grievance_disciplinary' | 'hr_analytics' | 'management_dashboard' | 'data_import' | 'document_vault' | 'hr_operations' | 'admin_dashboard' | 'task_management' | 'mobile_bill' | 'target_reports' | 'mail_admin' | 'duty_roster' | 'break_time' | 'user_feedback' | 'chat_reports' | 'assistant_insights' | 'developer_options' | 'manage_extension';

// Admin Panel -> Reports & Insights is not its own module grant: it shows for
// anyone holding at least one of the modules its reports come from (each
// report inside is gated by its own module — see ReportsInsightsRoutes.ts).
export const REPORTS_INSIGHTS_MODULES: AdminModuleKey[] = [
  'attendance_reports', 'attendance', 'office_attendance', 'claims', 'bill_claim',
  'disbursement', 'leave_applications', 'asset_management', 'vehicle_management'
];

// Modules HR Data Import can write into. Holding one of them is not enough
// to import: the page needs the 'data_import' module and each kind its own
// data_import layer tick (see DataImportRoutes.ts).
export const DATA_IMPORT_MODULES: AdminModuleKey[] = ['employees', 'leave_applications', 'claims', 'bill_claim', 'attendance', 'office_attendance'];

export const ADMIN_MODULES: { key: AdminModuleKey; label: string }[] = [
  // Every role==='admin'|'superadmin' account already gets this as their own
  // home screen (see GlobalSidebar.tsx's isAdminRole) — listed here so a
  // plain 'user' role account can also be granted it, same as any other
  // module below.
  { key: 'admin_dashboard', label: 'Admin Dashboard' },
  { key: 'reports', label: 'Reports' },
  { key: 'projects', label: 'Projects' },
  { key: 'branches', label: 'Branches' },
  { key: 'mprs', label: 'MPR Numbers' },
  { key: 'imports', label: 'Data Import' },
  { key: 'users', label: 'Users' },
  { key: 'employees', label: 'Employees' },
  { key: 'departments', label: 'Departments' },
  { key: 'designations', label: 'Designations' },
  { key: 'attendance', label: 'Remote Attendance' },
  { key: 'timesheet_corrections', label: 'Timesheet Corrections' },
  { key: 'attendance_reports', label: 'Monthly Attendance Report' },
  // Read-only "who applied for Leave" report — separate from the
  // can_manage_leave (Leave Manage/Leave Balances) toggle and from the old
  // approver-based "Leave Approvals" page. Grantable to an Admin OR a plain
  // User account, with the same optional per-account Department scope as
  // 'attendance_reports' — see leave_application_department_access /
  // getLeaveApplicationDeptScope() in server.ts and
  // GET /api/leave-applications/report* in LeaveRoutes.ts.
  { key: 'leave_applications', label: 'Monthly Leave Application' },
  { key: 'office_attendance', label: 'Office Attendance' },
  { key: 'tracking', label: 'Employee Tracking' },
  { key: 'claims', label: 'Check In/Out' },
  { key: 'bill_claim', label: 'Bill Claim' },
  { key: 'disbursement', label: 'Bill Disbursement' },
  { key: 'approvals', label: 'Approvals' },
  { key: 'notices', label: 'Notices' },
  { key: 'holidays', label: 'Holidays (Global Calendar)' },
  { key: 'payroll', label: 'Payroll' },
  { key: 'asset_management', label: 'Asset Management' },
  { key: 'vehicle_management', label: 'Vehicle Management' },
  // Separate from 'vehicle_management' above — only unlocks Book a Ride's
  // "Direct Book" bypass tab (VehicleManagement.tsx): book+confirm a ride for
  // any employee, or push an existing request straight to Assigned, without
  // going through the Approval Workflow. Meant for whoever actually keeps
  // the vehicles running day to day, even if they don't hold full Vehicle
  // Management Admin Panel access. See VehicleManagementRoutes.ts's
  // POST .../direct-book / PUT .../:id/direct-assign.
  { key: 'vehicle_maintainer', label: 'Vehicle Maintainer (Ride Bypass)' },
  { key: 'recycle', label: 'Job Recycle' },
  { key: 'editlog', label: 'MPR Edit Log' },
  { key: 'exit_offboarding', label: 'Exit / Offboarding' },
  { key: 'performance_management', label: 'Performance Management' },
  { key: 'recruitment', label: 'Recruitment (ATS)' },
  { key: 'grievance_disciplinary', label: 'Grievance & Disciplinary' },
  { key: 'hr_analytics', label: 'HR Analytics' },
  { key: 'management_dashboard', label: 'Management Dashboard' },
  { key: 'data_import', label: 'HR Data Import' },
  { key: 'document_vault', label: 'Document Vault' },
  { key: 'hr_operations', label: 'HR Operations' },
  // Tasks (TaskManagement.tsx): give tasks to anyone, employees' requests to
  // HR, repeating tasks, monthly report.
  { key: 'task_management', label: 'Task Management' },
  // Mobile Bill (MobileBillAdmin.tsx): company SIMs, limits by employee type,
  // the operators' monthly bills, payment sheet and reports.
  { key: 'mobile_bill', label: 'SIM & Mobile Bill' },
  // Target Reports (TargetReports.tsx): every Employee's monthly / yearly
  // targets and how far each task got, by department / employee.
  { key: 'target_reports', label: 'Target Reports' },
  // Mail Administration (mail/MailAdministration.tsx): everyone's connected
  // Credence Mail mailboxes; opening one and seeing its password are their
  // own explicit-only layers, and both are logged.
  { key: 'mail_admin', label: 'Mail Administration' },
  // Duty Roster (DutyRoster.tsx): shifts and who works which shift on which
  // day — read by every attendance and payroll figure.
  { key: 'duty_roster', label: 'Duty Roster' },
  { key: 'break_time', label: 'Break Time' },
  { key: 'user_feedback', label: 'User Feedback' },
  { key: 'chat_reports', label: 'Chat Reports' },
  // Assistant Insights (AssistantInsightsAdmin.tsx): what the AI Assistant
  // was asked, what it couldn't answer, 👎, and the Gemini keys' state.
  { key: 'assistant_insights', label: 'Assistant Insights' },
  // Developer Options (DeveloperOptions.tsx): API Service (partner apps we
  // serve) and API Client (partner APIs we call) — each its own tick.
  { key: 'developer_options', label: 'Developer Options' },
  // Settings & Administration -> Manage Extension (ManageExtensionPanel.tsx):
  // office desk phone extensions shown in the Employee Directory.
  { key: 'manage_extension', label: 'Manage Extension' }
];

// Granular per-module action layers, layered on top of the coarse module
// grant above (ADMIN_MODULES/module_permissions) — a Superadmin picks any
// combination of these per (Admin/User account, module) via Admin Panel ->
// Users -> Module Access. Independent checkboxes, not hierarchical: having
// 'delete_trash' does NOT imply 'edit_add' is also granted.
export type PermissionLayerKey = 'read' | 'edit_add' | 'entry_upload' | 'delete_trash' | 'permanent_delete' | 'submission_status' | 'dispatch_material' | 'dispatch_all' | 'po_import' | 'stay_report' | 'salary_month' | 'salary_hold' | 'block_account' | 'merge_accounts' | 'merge_projects' | 'limit_history' | 'link_pins' | 'audit_approve' | 'accounts_pay' | 'access_log' | 'payroll_view' | 'live' | 'on_behalf' | 'rules_readers' | 'onboarding_create' | 'onboarding_review' | 'onboarding_approve' | 'exit_dues' | 'exit_pdf' | 'reminders_receive' | 'salary_bulk_upload' | 'target_export' | 'target_cancel' | 'exit_clearance_setup' | 'exit_sim_return' | 'exit_asset_return' | 'exit_job_base' | 'late_list' | 'mail_open' | 'mail_password' | 'mail_settings' | 'mail_groups' | 'mail_signature' | 'roster_manage' | 'break_manage' | 'feedback_resolve' | 'report_resolve' | 'punch_rules' | 'password_requests' | 'app_updates' | 'sign_request' | 'esign_settings' | 'employee_delete' | 'requisitions' | 'email_candidates' | 'edit_candidates' | 'import_employees' | 'import_leave' | 'import_movement_claims' | 'import_bill_claims' | 'import_attendance' | 'import_office_attendance' | 'import_payment_accounts' | 'manage_drivers' | 'manage_vehicles' | 'dept_summary' | 'approval_sheet' | 'month_compare' | 'top_sheet' | 'custom_report' | 'notice_read_report' | 'notice_create' | 'notice_edit' | 'notice_publish' | 'notice_delete' | 'notice_email' | 'hrd_review' | 'notice_animations' | 'md_people' | 'md_attendance' | 'md_money' | 'md_approvals' | 'md_projects' | 'md_recruitment' | 'md_fleet' | 'md_calendar' | 'salary_amounts' | 'ot_rules' | 'ot_approve' | 'guard_posts' | 'quick_reports' | 'quick_ot' | 'tracking_schedule' | 'emp_headcount' | 'emp_export' | 'emp_photos' | 'emp_photo_remind' | 'emp_sim_pick' | 'hr_headcount' | 'hr_emp_export' | 'sim_inventory' | 'attendance_edit' | 'close_short' | 'mpr_followup' | 'pickups' | 'trip_report' | 'p360_access' | 'salary_adjust' | 'loans_manage' | 'bonus_manage' | 'payroll_calculate' | 'salary_setup' | 'claim_report' | 'attendance_edit_log' | 'exit_report' | 'exit_last_day' | 'bill_edit' | 'bill_delete' | 'md_approve' | 'api_service' | 'api_client' | 'ext_add' | 'ext_edit' | 'ext_delete' | 'office_view' | 'office_manage' | 'manage_stickers' | 'team_templates' | 'sim_report';

export const PERMISSION_LAYERS: { key: PermissionLayerKey; label: string }[] = [
  { key: 'read', label: 'Read Only' },
  { key: 'edit_add', label: 'Edit/Add' },
  { key: 'entry_upload', label: 'Entry/Upload' },
  { key: 'delete_trash', label: 'Delete/Trash' },
  { key: 'permanent_delete', label: 'Permanent Delete' },
];

// Which Admin Panel modules currently enforce the PERMISSION_LAYERS above —
// being rolled out one module at a time. A module not listed here still only
// has the old coarse on/off grant (module_permissions), unaffected by any of
// this. Start: 'departments', then 'projects', then 'approvals', then 'users'.
export const PERMISSION_LAYER_MODULES: AdminModuleKey[] = ['editlog', 'notices', 'departments', 'designations', 'projects', 'approvals', 'users', 'reports', 'tracking', 'payroll', 'mobile_bill', 'office_attendance', 'bill_claim', 'hr_operations', 'exit_offboarding', 'target_reports', 'attendance_reports', 'mail_admin', 'duty_roster', 'break_time', 'user_feedback', 'chat_reports', 'document_vault', 'employees', 'recruitment', 'data_import', 'vehicle_management', 'management_dashboard', 'disbursement', 'developer_options', 'manage_extension'];

// A module that uses only some of the layers, with its own labels. PEPM
// Reports: Read Only, Edit, Delete/Trash, Permanent Delete, and Budget
// Submission Status (the second report there — only for accounts it's ticked
// for, see EXPLICIT_ONLY_LAYERS).
export const MODULE_LAYER_OPTIONS: Partial<Record<AdminModuleKey, { key: PermissionLayerKey; label: string }[]>> = {
  // Approvals -> Templates: a Template for a whole team (explicit-only).
  approvals: [...PERMISSION_LAYERS, { key: 'team_templates', label: 'Assign Templates to Teams (and filter by team)' }],
  reports: [
    { key: 'read', label: 'Read Only' },
    { key: 'edit_add', label: 'Edit' },
    { key: 'delete_trash', label: 'Delete/Trash' },
    { key: 'permanent_delete', label: 'Permanent Delete' },
    { key: 'submission_status', label: 'Budget Submission Status' },
    { key: 'dispatch_material', label: 'Dispatch Material (own)' },
    { key: 'dispatch_all', label: 'Dispatch Material: see all' },
    { key: 'po_import', label: 'P.O Import' },
    // Undelivered MPR: rows whose material won't (all) arrive inside the
    // Budget — set the rest aside (Close short). Explicit-only.
    { key: 'close_short', label: 'Undelivered MPR & Close short' }
  ],
  // MPR Edit Log: the edit history and Job Edit approvals (read, as before),
  // and the follow-up views — Needs update (due date passed, material not
  // in) and People (per person) — only for accounts it is ticked for.
  editlog: [
    { key: 'read', label: 'Edit history & Job Edit approvals' },
    { key: 'mpr_followup', label: 'Needs update & People' }
  ],
  // Employee Tracking -> Stay Report (how long at each place, day by day).
  tracking: [
    { key: 'read', label: 'Live Map & History' },
    { key: 'stay_report', label: 'Stay Report' },
    // Follow one person on the map in real time (phone pings every few seconds).
    { key: 'live', label: 'Live Follow' },
    // Set WHEN each person is tracked (always / fixed hours / Duty Roster).
    { key: 'tracking_schedule', label: 'Tracking Schedule' }
  ],
  // Payroll -> the day a salary month starts (26 = "26 to 25"); only for
  // accounts it is ticked for (EXPLICIT_ONLY_LAYERS).
  payroll: [
    { key: 'read', label: 'Payroll' },
    // Sees every Payroll page and report, changes nothing — give it to Audit
    // and Accounts with their Audit Approve / Accounts Pay layer.
    { key: 'payroll_view', label: 'View only (Audit / Accounts)' },
    // Without it every amount in Payroll shows as ***** (also in its Excel /
    // PDF and the Assistant) and nothing in Payroll can be changed.
    { key: 'salary_amounts', label: 'See salary amounts' },
    // Payroll -> OT Rules: rate, who approves OT, own rates, who gets OT.
    { key: 'ot_rules', label: 'OT Rules (overtime pay)' },
    // Payroll -> Approval -> Salary sheet: the month's salaries on screen.
    { key: 'approval_sheet', label: 'Approval — Salary sheet (view)' },
    // Payroll -> Approval -> Month comparison (this month vs last, and why).
    { key: 'month_compare', label: 'Approval — Month comparison (view)' },
    // Payroll -> Approval -> Top Sheet: the month's salary by Branch / site.
    { key: 'top_sheet', label: 'Approval — Top Sheet (view)' },
    { key: 'salary_month', label: 'Salary Month Setting' },
    { key: 'salary_hold', label: 'Salary Hold / Release' },
    // Payroll -> Approval: the HR Director checks the sheet; Accounts pays it;
    // Audit checks a paid month afterwards (optional, never blocks pay).
    { key: 'hrd_review', label: 'HR Director review' },
    // MD's approval of the calculated salaries (with amounts) before Accounts pays — explicit only (8 Dec 2026).
    { key: 'md_approve', label: 'MD approval (with amounts)' },
    { key: 'audit_approve', label: 'Audit (after payment)' },
    { key: 'accounts_pay', label: 'Accounts Pay' },
    // HR / Accounts split: given to Accounts; HR's "Payroll" only sees these.
    { key: 'salary_adjust', label: 'Salary Adjustment — add / change' },
    { key: 'loans_manage', label: 'Loans & Advances — add / change' },
    { key: 'bonus_manage', label: 'Bonus — add / change' },
    // Run Payroll steps 3–5 on the month HR submitted (steps 1–2 stay with "Payroll").
    { key: 'payroll_calculate', label: 'Run Payroll — Adjustments, Calculate & Submit' },
    // Payroll -> Salary Setup (structures, components, pay grades) — Accounts'.
    { key: 'salary_setup', label: 'Salary Setup — add / change' },
    // Payroll -> Activity Log: who opened Payroll and what they did.
    { key: 'access_log', label: 'Activity Log' },
    // Salary Setup -> Bulk Upload (and HR Data Import -> Salary Structure).
    { key: 'salary_bulk_upload', label: 'Salary Bulk Upload' }
  ],
  // Mobile Bill -> Reports -> Limit changes (a second report, plain reading).
  mobile_bill: [
    { key: 'read', label: 'SIM & Mobile Bill' },
    { key: 'limit_history', label: 'Limit Change History' },
    // Every SIM: where it is now, who had it before and for how long, limits, monthly bills.
    { key: 'sim_inventory', label: 'SIM Inventory (history)' },
    { key: 'sim_report', label: 'SIM Inventory: Employee SIM report (PDF, Excel)' }
  ],
  // Office Attendance -> Unlinked PINs (edits Employees: explicit only).
  // Notices: each operation its own tick (28 Nov 2026) — view, new, edit,
  // publish, delete; who has read it and email as before. All but View are
  // explicit-only (see EXPLICIT_ONLY_LAYERS).
  notices: [
    { key: 'read', label: 'View notices' },
    { key: 'notice_create', label: 'New notice & Duplicate' },
    { key: 'notice_edit', label: 'Edit' },
    { key: 'notice_publish', label: 'Publish / Pause / Take down / Pin' },
    { key: 'notice_delete', label: 'Delete' },
    { key: 'notice_read_report', label: 'Who has read it (report & send again)' },
    { key: 'notice_email', label: 'Send notices by email' },
    { key: 'notice_animations', label: 'Animation library (add / remove)' }
  ],
  office_attendance: [
    { key: 'read', label: 'Office Attendance' },
    { key: 'link_pins', label: 'Link Device PINs' },
    // The double punch rule: how many minutes after the In a machine punch
    // still counts as the same arrival (explicit only).
    { key: 'punch_rules', label: 'Double punch rule' }
  ],
  // Conveyance -> Claim on Behalf: file a claim for another employee (it goes
  // through that employee's approval chain). Explicit only.
  // Bill Disbursement -> Claim Report tab (BillClaimReport.ts), explicit-only.
  disbursement: [
    // 'read' is the Disbursement tab itself: paying out / undoing a bill.
    // Untick it and leave Claim Report for an auditor who only reads.
    { key: 'read', label: 'Disbursement — pay / undo' },
    { key: 'claim_report', label: 'Claim Report (PDF / Excel)' }
  ],
  bill_claim: [
    { key: 'read', label: 'Bill Claim' },
    { key: 'on_behalf', label: 'Claim on Behalf' },
    // Bill Claim Policy -> Who has read the rules (its own page). Reading — on by default.
    { key: 'rules_readers', label: 'Who has read the rules' },
    // Changing and deleting bills, bill items and claims (Admin side) —
    // explicit only; plain Bill Claim is look + PDF.
    { key: 'bill_edit', label: 'Edit bills / items / claims' },
    { key: 'bill_delete', label: 'Delete bills / items / claims' }
  ],
  // HR Operations -> Onboarding -> New Joiners (self-service onboarding).
  // All three are explicit only: opening an application creates a login,
  // reviewing can reject / cancel it, approving creates the Employee.
  hr_operations: [
    { key: 'read', label: 'HR Operations' },
    { key: 'onboarding_create', label: 'Onboarding — Create login' },
    { key: 'onboarding_review', label: 'Onboarding — Review / Reject' },
    { key: 'onboarding_approve', label: 'Onboarding — Approve' },
    { key: 'reminders_receive', label: 'Reminders — receive & view' },
    { key: 'requisitions', label: 'SIM & ID card requisitions — issue / reject' },
    // Reports -> Quick reports (probation, joiners, transfers, religion,
    // resignations) and the Admin Dashboard's "HR reports" card. Reading
    // only, so not explicit-only: on by default for HR Operations.
    { key: 'quick_reports', label: 'Quick reports (probation, joiners, transfers, resignations, attendance, leave, headcount…)' },
    // Quick reports -> Overtime (OT): who did OT, hours, days, months. Its
    // own layer on top of "Quick reports" (both needed). Reading only, so on
    // by default; accounts with saved layers that have Quick reports got it
    // once (startup marker hr_quick_ot_grant).
    { key: 'quick_ot', label: 'Quick report: Overtime (OT) — who, how many hours, which days' },
    { key: 'hr_headcount', label: 'Office / Project & Branch headcount' },
    { key: 'hr_emp_export', label: 'Export employees (Excel)' },
    // Service Book -> Login & Access: who changed what on the login, and when. Explicit only.
    { key: 'p360_access', label: 'Service Book — Login & Access log' }
  ],
  // Exit / Offboarding -> the exiting Employee's dues from other modules
  // (assets, SIM, loans / advances, claims) and adding them to the
  // settlement. Explicit only.
  exit_offboarding: [
    { key: 'read', label: 'Exit / Offboarding' },
    { key: 'exit_dues', label: 'Exit — Dues from other modules' },
    // Take the leaving person's SIM back into stock from the dues card.
    { key: 'exit_sim_return', label: 'Exit — Take the SIM back (Not given); needs Dues' },
    // Receive the leaving person's asset back from the dues card.
    { key: 'exit_asset_return', label: 'Exit — Receive assets back; needs Dues' },
    // The leaving person's Job Base: filter, grouping before clearance, report column.
    { key: 'exit_job_base', label: 'Exit — Job Base of the person leaving' },
    // Change the last working day; Review people past it who are still Active.
    { key: 'exit_last_day', label: 'Exit — Change last day, make past ones Inactive' },
    { key: 'exit_pdf', label: 'Exit — Clearance & Settlement PDF' },
    // Add / rename / reorder / remove the clearance departments.
    { key: 'exit_clearance_setup', label: 'Exit — Clearance Departments setup' },
    // Every exit in a period (settled or not), with Excel / PDF. Plain reading: in the default.
    { key: 'exit_report', label: 'Exit — Exit Report (settled / all exits)' }
  ],
  // Target Reports -> Excel / PDF, and cancelling / closing anyone's target.
  // Both explicit only.
  target_reports: [
    { key: 'read', label: 'Target Reports' },
    { key: 'target_export', label: 'Targets — Excel / PDF' },
    { key: 'target_cancel', label: 'Targets — Cancel / Close' }
  ],
  // Attendance Reports -> who came late on a day, by name. Explicit only.
  attendance_reports: [
    { key: 'read', label: 'Attendance Reports' },
    { key: 'late_list', label: 'Late list (who came late)' },
    { key: 'dept_summary', label: 'Department Summary (present / absent / leave / delay by department)' },
    { key: 'custom_report', label: 'Custom Report (Attendance Report Builder)' },
    // Give / correct someone's In / Out from the Monthly report (reason required).
    { key: 'attendance_edit', label: 'Edit attendance (give In / Out, with remarks)' },
    // Every HR edit in one list (who changed whose attendance) + the employee alert switch.
    { key: 'attendance_edit_log', label: 'Edit Log (see who changed attendance)' }
  ],
  // Mail Administration -> open someone's mailbox (read only) and see a
  // mailbox's saved password. Both explicit only, both logged.
  mail_admin: [
    { key: 'read', label: 'Mailbox list' },
    { key: 'mail_open', label: 'Open mailboxes (read only)' },
    { key: 'mail_password', label: 'See mailbox passwords' },
    { key: 'mail_settings', label: 'Internal delivery settings' },
    { key: 'mail_groups', label: 'Set up mail groups' },
    { key: 'mail_signature', label: 'Signature links (Website / Facebook / LinkedIn)' }
  ],
  // Duty Roster -> see shifts and the roster; add / edit shifts and set the
  // roster (explicit only).
  duty_roster: [
    { key: 'read', label: 'See shifts and roster' },
    { key: 'roster_manage', label: 'Set shifts and roster' },
    // Approve / trim / reject overtime (as Roster manager or Team Supervisor).
    { key: 'ot_approve', label: 'OT Approval' },
    // Guard posts, filling a month from a pattern, relief guards.
    { key: 'guard_posts', label: 'Guard posts & relief' }
  ],
  // Break Time: the report and who is on a break now; changing the rules and
  // ending a break someone forgot (explicit only).
  break_time: [
    { key: 'read', label: 'See break report' },
    { key: 'break_manage', label: 'Break rules, end forgotten breaks' }
  ],
  // User Feedback: reading the list; marking a piece of feedback Done or back
  // to Pending (explicit only).
  user_feedback: [
    { key: 'read', label: 'See feedback' },
    { key: 'feedback_resolve', label: 'Mark feedback Done / Pending' }
  ],
  // Chat Reports: reading the queue and the messages around a reported one;
  // closing / dismissing / reopening a report, and Chat's stickers (explicit only).
  chat_reports: [
    { key: 'read', label: 'See reported messages' },
    { key: 'report_resolve', label: 'Resolve / dismiss / reopen reports' },
    { key: 'manage_stickers', label: 'Manage stickers (add, turn on / off)' }
  ],
  // Management Dashboard: each part of the page is its own tick; a part not
  // ticked is not sent by the server. Money is explicit only.
  management_dashboard: [
    { key: 'md_people', label: 'People (headcount, joined / left, workforce)' },
    { key: 'md_attendance', label: 'Attendance & on leave today' },
    { key: 'md_money', label: 'Money (salary cost, money out)' },
    { key: 'md_approvals', label: 'Approvals' },
    { key: 'md_projects', label: 'Projects (PEPM) & Targets' },
    { key: 'md_recruitment', label: 'Recruitment pipeline' },
    { key: 'md_fleet', label: 'Fleet & assets' },
    { key: 'md_calendar', label: 'Calendar (holidays + attendance, by the person\'s own role)' }
  ],
  // Employees: deleting an Employee record (only one with no pay or service
  // records — EmployeeRecordsGuard.ts) is its own explicit tick.
  employees: [
    { key: 'read', label: 'Employees (view, add, edit)' },
    { key: 'employee_delete', label: 'Delete employee records' },
    // How many work at each Head Office / Project and Branch, with the list.
    { key: 'emp_headcount', label: 'Office / Project & Branch headcount' },
    // Every employee's details as an Excel file (import layout). Explicit only.
    { key: 'emp_export', label: 'Export employees (Excel)' },
    // Who has no profile photo, and asking them for one (EmployeePhotos.ts).
    { key: 'emp_photos', label: 'Photos — who has no profile photo (with Excel)' },
    { key: 'emp_photo_remind', label: 'Photos — send reminders; needs the list' },
    // The numbers of SIMs given to nobody, offered under Contact No. (SimContactLink.ts).
    { key: 'emp_sim_pick', label: 'Pick Contact No. from SIM stock' }
  ],
  // Document Vault -> E-Signature: asking anyone other than the document's
  // own employee (or several people in order) to sign. Explicit only.
  document_vault: [
    { key: 'read', label: 'Documents (upload, view, own signature)' },
    { key: 'sign_request', label: 'Request signatures from others' },
    { key: 'esign_settings', label: 'E-Signature settings (OTP, read to the end)' }
  ],
  // Recruitment (ATS): emailing a candidate (interview set / moved /
  // cancelled, offer, regret) is its own explicit tick.
  recruitment: [
    { key: 'read', label: 'Recruitment (postings, candidates, interviews)' },
    { key: 'email_candidates', label: 'Email candidates' },
    { key: 'edit_candidates', label: 'Edit candidate details' }
  ],
  // Vehicle Management -> Inventory: adding / changing / removing a driver,
  // and editing / deleting a vehicle, are each their own explicit tick.
  vehicle_management: [
    { key: 'read', label: 'Vehicle Management' },
    { key: 'manage_drivers', label: 'Manage drivers' },
    { key: 'manage_vehicles', label: 'Edit / delete vehicles' },
    { key: 'pickups', label: 'Pick-ups (drop & pick up rides)' },
    { key: 'trip_report', label: 'Drop & pick up report' }
  ],
  // HR Data Import: one tick per kind of data. Having Employees / Leave /
  // Attendance… does not let anyone import into it — only these ticks do.
  // All explicit-only. (Salary import is Payroll -> Salary Bulk Upload.)
  // Developer Options: both hold secrets — explicit-only (EXPLICIT_ONLY_LAYERS).
  // Manage Extension: separate ticks; Add / Edit / Delete and Office numbers —
  // Add / Edit / Delete are explicit-only. Office numbers — View is on by
  // default for accounts with no saved ticks (it only reads).
  manage_extension: [
    { key: 'read', label: 'View' },
    { key: 'ext_add', label: 'Add' },
    { key: 'ext_edit', label: 'Edit / Update' },
    { key: 'ext_delete', label: 'Delete' },
    { key: 'office_view', label: 'Office numbers — View (Reception, Kitchen… not a person)' },
    { key: 'office_manage', label: 'Office numbers — Add / Edit / Delete' }
  ],
  developer_options: [
    { key: 'api_service', label: 'API Service (partner apps we serve, their keys and logs)' },
    { key: 'api_client', label: 'API Client (partner APIs we call, their keys)' }
  ],
  data_import: [
    { key: 'import_employees', label: 'Import Employee Details' },
    { key: 'import_leave', label: 'Import Leave' },
    { key: 'import_movement_claims', label: 'Import Check In/Out' },
    { key: 'import_bill_claims', label: 'Import Bill Claims' },
    { key: 'import_attendance', label: 'Import Remote Attendance' },
    { key: 'import_office_attendance', label: 'Import Office Attendance' },
    { key: 'import_payment_accounts', label: 'Import Payment Accounts (salary Bank / MFS)' }
  ],
  // Projects -> Merge projects: move a duplicate Project's attendance, check-in
  // lists, access and budgets onto the real one (only for accounts it is ticked for).
  projects: [...PERMISSION_LAYERS, { key: 'merge_projects', label: 'Merge projects' }],
  // Users -> Block / Unblock a login (only for accounts it is ticked for).
  // No Entry/Upload: nothing in Users is imported any more.
  users: [...PERMISSION_LAYERS.filter((l) => l.key !== 'entry_upload'), { key: 'block_account', label: 'Block Account' }, { key: 'password_requests', label: 'Password requests (Forgot password)' }, { key: 'app_updates', label: 'App updates (who has the newest app, and reminders)' }, { key: 'merge_accounts', label: 'Merge accounts' }]
};
// Layers an account has only when explicitly ticked — never part of the
// "module granted, no layers saved yet" default (requireModuleLayer).
export const EXPLICIT_ONLY_LAYERS: PermissionLayerKey[] = ['notice_create', 'notice_edit', 'notice_publish', 'notice_delete', 'permanent_delete', 'submission_status', 'dispatch_material', 'dispatch_all', 'po_import', 'salary_month', 'salary_hold', 'block_account', 'merge_accounts', 'merge_projects', 'link_pins', 'audit_approve', 'accounts_pay', 'access_log', 'live', 'on_behalf', 'onboarding_create', 'onboarding_review', 'onboarding_approve', 'exit_dues', 'exit_pdf', 'reminders_receive', 'salary_bulk_upload', 'target_export', 'target_cancel', 'exit_clearance_setup', 'exit_sim_return', 'exit_asset_return', 'exit_job_base', 'exit_last_day', 'late_list', 'mail_open', 'mail_password', 'mail_settings', 'mail_groups', 'mail_signature', 'roster_manage', 'break_manage', 'feedback_resolve', 'report_resolve', 'punch_rules', 'password_requests', 'app_updates', 'sign_request', 'esign_settings', 'employee_delete', 'requisitions', 'email_candidates', 'edit_candidates', 'import_employees', 'import_leave', 'import_movement_claims', 'import_bill_claims', 'import_attendance', 'import_office_attendance', 'import_payment_accounts', 'manage_drivers', 'manage_vehicles', 'notice_read_report', 'notice_email', 'hrd_review', 'notice_animations', 'md_money', 'salary_amounts', 'ot_rules', 'ot_approve', 'guard_posts', 'tracking_schedule', 'emp_export', 'emp_photos', 'emp_photo_remind', 'emp_sim_pick', 'hr_emp_export', 'attendance_edit', 'close_short', 'mpr_followup', 'pickups', 'trip_report', 'p360_access', 'salary_adjust', 'loans_manage', 'bonus_manage', 'payroll_calculate', 'salary_setup', 'claim_report', 'attendance_edit_log', 'bill_edit', 'bill_delete', 'md_approve', 'api_service', 'api_client', 'ext_add', 'ext_edit', 'ext_delete', 'office_manage', 'manage_stickers', 'team_templates', 'sim_report'];
export const layersFor = (moduleKey: AdminModuleKey) => MODULE_LAYER_OPTIONS[moduleKey] || PERMISSION_LAYERS;

// Leave Manage's own operation-specific layers — same independent-checkbox
// mechanism as PERMISSION_LAYERS above, but named after this module's real
// operations instead of the generic Read/Edit-Add/Entry-Upload/Delete-Trash/
// Permanent-Delete set, since Leave Manage's 4 writes don't map cleanly onto
// that set (there's no "delete" or "read only" concept here — see
// LeaveManage.tsx). Also unlike every module in PERMISSION_LAYER_MODULES,
// Leave Manage isn't an Admin Panel "module" at all — access is the flat
// can_manage_leave boolean (User.can_manage_leave, granted via the "Also
// allow editing Leave balances" toggle), which these layers narrow further,
// same "no saved rows -> full access" default as everywhere else on this
// system (see requireLeaveManagerLayer() in server.ts).
export type LeaveManageLayerKey = 'edit_balance' | 'bulk_set_balance' | 'add_category' | 'edit_policy' | 'year_settings' | 'workflow_manage' | 'leave_rules' | 'joiner_rules' | 'fix_leave_year' | 'behalf_apply' | 'behalf_approve' | LeaveReportLayerKey;
// Leave Manage -> Reports: one tick per report, all explicit-only.
export type LeaveReportLayerKey = 'report_balance' | 'report_analysis' | 'report_summary' | 'report_approver';
export const LEAVE_REPORT_LAYER_KEYS: LeaveReportLayerKey[] = ['report_balance', 'report_analysis', 'report_summary', 'report_approver'];

export const LEAVE_MANAGE_LAYERS: { key: LeaveManageLayerKey; label: string }[] = [
  { key: 'edit_balance', label: 'Edit Balance' },
  { key: 'bulk_set_balance', label: 'Set Balance in Bulk' },
  { key: 'add_category', label: 'Add Category' },
  { key: 'edit_policy', label: 'Leave Policy' },
  { key: 'year_settings', label: 'Year Settings' },
  { key: 'workflow_manage', label: 'Balance Workflows' },
  { key: 'leave_rules', label: 'Leave Rules (accrual, carry-forward, eligibility)' },
  { key: 'joiner_rules', label: 'Joiner & Probation Rules (new joiner, Probation, Confirmation balance)' },
  { key: 'fix_leave_year', label: 'Fix leave taken off the wrong Leave Year' },
  { key: 'report_balance', label: 'Reports: Employee Leave Balance' },
  { key: 'report_analysis', label: 'Reports: Employee Leave Analysis' },
  { key: 'report_summary', label: 'Reports: Leave Summary' },
  { key: 'report_approver', label: 'Reports: Approver History' },
  { key: 'behalf_apply', label: 'Leave on Behalf: Apply' },
  { key: 'behalf_approve', label: 'Leave on Behalf: Record approved' },
];
// Not part of the no-saved-layers default: it changes balances by itself, so it is ticked on purpose.
export const LEAVE_MANAGE_EXPLICIT_ONLY: LeaveManageLayerKey[] = ['leave_rules', 'joiner_rules', 'fix_leave_year', ...LEAVE_REPORT_LAYER_KEYS, 'behalf_apply', 'behalf_approve'];

// Global Calendar (Admin Panel -> Holidays) — one row per Weekend/Holiday
// date. Read by every account (Timesheet needs this so a Weekend/Holiday date
// never shows as "Absent"); only accounts granted the 'holidays' module may
// add/edit/delete entries (POST/PUT/DELETE /api/holidays).
export type HolidayDayType = 'holiday' | 'weekend';
// Which Employee group this calendar entry applies to — Head Office and
// Project-site Employees can have fully independent Weekend/Holiday
// calendars (Admin Panel -> Holidays). Driven by branches.branch_type via
// each Employee's all_employees.branch_id.
export type HolidayAppliesTo = 'head_office' | 'project_site';

export interface HolidayEntry {
  id: number;
  entry_date: string;
  day_type: HolidayDayType;
  title: string;
  applies_to: HolidayAppliesTo;
  created_by: number | null;
  created_at: string;
}

// "Employee Tracking" — one background location ping the APK's tracking service
// sent while the account had can_use_tracking on, roughly every 5-10 minutes,
// whether the app was in the foreground, minimized, or fully backgrounded. GET
// /api/tracking/live returns the single latest row per user (the "where is
// everyone right now" board); GET /api/tracking/history?user_id=... returns
// the full history for ONE user (for "view path today" playback).
export interface LocationPing {
  id: number;
  user_id: number;
  user_name?: string | null;
  user_email?: string | null;
  lat: number;
  lng: number;
  accuracy_m?: number | null;
  battery_pct?: number | null;
  recorded_at: string;
  created_at?: string;
  // 1 = the phone said it came from a mock-location ("fake GPS") app.
  is_mock?: number | boolean | null;
  // GET /api/tracking/live: who they are on the Employee record, the
  // nearest company project to this location, and their own branch.
  employee_code?: string | null;
  designation?: string | null;
  department?: string | null;
  nearest_project?: { id: number; name: string; distance_m: number; radius_m: number; status: 'at_site' | 'near' | 'away' } | null;
  own_branch?: { id: number | null; name: string; distance_m: number | null; radius_m: number | null; status: 'at_branch' | 'away' | 'no_location' } | null;
  // Why the viewer sees this person (TrackingScope.ts); null = sees everyone.
  seen_via?: TrackingVia[] | null;
}

export interface TrackingVia {
  kind: 'team' | 'direct' | 'head' | 'department' | 'picked';
  label: string;
}

// One row of the company-wide Employee Directory (Admin Panel -> Employees, an
// AdminModuleKey like every other tab — a Superadmin always has it, a plain
// Admin/User only once the Superadmin grants it via module_permissions). Plain
// reference data entered by hand — not tied to a login account (a User row),
// since most listed employees never get one. Field names/shapes mirror the
// `all_employees` table this was modeled after 1:1 so an existing export of
// that table can be imported straight in later.
export interface Employee {
  id: number;
  employee_id: string | null;
  name: string;
  designation: string | null;
  department: string | null;
  // The structured Department (Admin Panel -> Departments) this row is linked
  // to, if any — `department` above stays a plain-text mirror of that
  // Department's name for every existing reader that never learned about
  // department_id (Notices targeting, Attendance Reports, this panel's own
  // search/filter). null = no structured Department linked yet (a legacy row,
  // or `department` was hand-typed and never matched/created one).
  department_id?: number | null;
  // Same structured-link/free-text-mirror shape as department_id, for Branch
  // (Admin Panel -> Branches). Which Holiday Calendar (Head Office vs
  // Project site) applies to this Employee is driven entirely by whichever
  // Branch this points to — see branches.branch_type.
  branch_id?: number | null;
  email: string | null;
  phone: string | null;
  is_active: boolean;
  created_at?: string;
  // Set once this Employee has a linked login account (see POST /api/employees
  // create_login) — null for the (still-normal) case of a directory entry with
  // no account. Lets the Employees list show a "Has Login" badge and stops the
  // Add/Edit form from offering to create a second account for the same row.
  user_id?: number | null;
  // Office Attendance (ZKTeco) device PIN — matches zk_attendance_logs punches to this Employee.
  zk_device_pin?: string | null;
  // Who their requests go to first (GET /api/employees): Direct Supervisor, else team Supervisor, else Head (not when the team skips the Head).
  reports_to_name?: string | null;
  // Where reports_to_name comes from: Direct Supervisor, team Supervisor or the Head; why = team name / "<Department> Head".
  reports_to_source?: 'direct' | 'team' | 'head' | null;
  reports_to_why?: string | null;
  // Where their login may check in (Users -> Module Access -> Remote Attendance); null without a login.
  checkin?: { mode: 'any' | 'list' | 'branch'; projects: { name: string; valid_from: string | null; valid_to: string | null; active: boolean }[]; branch_name: string | null; cannot: boolean } | null;

  // --- Employee Info tab ---
  middle_name?: string | null;
  gender?: string | null;
  date_of_birth?: string | null;
  joining_date?: string | null;
  nid_ssn?: string | null;
  nationality?: string | null;
  marital_status?: string | null;
  blood_group?: string | null;
  religion?: string | null;
  is_foreigner?: boolean;

  // --- Status tab ---
  division?: string | null;
  branch?: string | null;
  unit?: string | null;
  status_effective_date?: string | null;
  job_status?: string | null;
  job_status_effective_date?: string | null;
  job_base?: string | null;
  job_base_effective_date?: string | null;
  review_month?: string | null;
  employment_category?: string | null;
  employment_category_effective_date?: string | null;
  designation_effective_date?: string | null;

  // Office desk phone extension(s) — Employee Info, shown in the Directory.
  extension_no?: string | null;

  // --- Contact tab ---
  mobile?: string | null;
  telephone?: string | null;
  personal_email?: string | null;
  present_address?: string | null;
  present_country?: string | null;
  present_state?: string | null;
  present_city?: string | null;
  present_zip?: string | null;
  permanent_address?: string | null;
  permanent_country?: string | null;
  permanent_state?: string | null;
  permanent_city?: string | null;
  permanent_zip?: string | null;
}

// One row of Self Service -> Employee Directory (GET /api/employee-directory)
// — the read-only, company-wide roster every signed-in account can browse.
// Deliberately a narrower shape than Employee above: only directory-safe
// fields (see EmployeeDirectoryRoutes.ts's own comment for why).
export interface EmployeeDirectoryEntry {
  id: number;
  employee_id: string | null;
  name: string;
  designation: string | null;
  // Designations -> level (1 = most senior); null when the designation has none.
  designation_level?: number | null;
  department: string | null;
  department_id: number | null;
  email: string | null;
  phone: string | null;
  // Office extension(s). The personal Telephone (Contact tab) is not here.
  extension_no: string | null;
  branch: string | null;
  division: string | null;
  unit: string | null;
  is_active: boolean;
  user_id: number | null;
  supervisor_name: string | null;
  // Multi-company: which company of the group this person belongs to.
  company_id?: number | null;
  company_name?: string | null;
  company_code?: string | null;
}

// One row of Admin Panel -> Employees -> Edit -> Supervisor tab. The
// Supervisor is always another Employee picked from the same directory
// (never typed free-hand) — supervisor_id points at that Employee's id;
// supervisor_name/supervisor_employee_code are joined in server-side for
// display only. An Employee can have their Supervisor changed, or a row
// added/removed, at any time from this tab.
export interface EmployeeSupervisor {
  id: number;
  employee_id: number;
  supervisor_id: number;
  supervisor_name: string;
  supervisor_employee_code?: string | null;
  effective_date: string | null;
  is_direct: boolean;
}

// One Bank or MFS (bKash/Nagad/Rocket) disbursement account on Admin Panel ->
// Employees -> Edit -> Payment tab (GET/POST/PUT/DELETE
// /api/employees/:id/payment-accounts). percentage is this account's share
// of the employee's Net Salary each payroll run — see Run Payroll's Preview &
// Calculate step for how several of these combine into one employee's split.
export interface EmployeePaymentAccount {
  id: number;
  employee_id: number;
  account_type: 'bank' | 'mfs' | 'cash';
  account_label: string;
  bank_name: string | null;
  branch_name: string | null;
  provider: string | null;
  account_number: string;
  routing_number?: string | null;
  account_name?: string | null;
  percentage: number;
  is_active: boolean;
  sort_order: number;
}

// One row of Admin Panel -> Employees -> "Transfer / Change Role" history
// (GET /api/employees/:id/transfers). Keeps the FROM and TO value of
// Department/Designation/Supervisor for a given change, so an Employee's job
// history stays auditable — see EmployeeTransferRoutes.ts.
export interface EmployeeTransfer {
  id: number;
  employee_id: number;
  from_department_id: number | null;
  from_department_name: string | null;
  to_department_id: number | null;
  to_department_name: string | null;
  from_designation: string | null;
  to_designation: string | null;
  from_supervisor_id: number | null;
  to_supervisor_id: number | null;
  from_supervisor_name?: string | null;
  to_supervisor_name?: string | null;
  effective_date: string | null;
  reason: string | null;
  action_by: number | null;
  action_by_name?: string | null;
  // Whether this row's TO values have already been written to the Employee's
  // live record. False means the Effective Date is still in the future — the
  // employee's CURRENT Department/Designation/Supervisor is unchanged until
  // that date arrives (see EmployeeTransferRoutes.ts).
  applied?: boolean;
  created_at?: string;
  // Only set by the all-employees Change History list
  // (GET /api/employee-change-history), which joins the employee in.
  employee_name?: string | null;
  employee_code?: string | null;
}

// One field-level change made by a plain "Edit Employee" save
// (GET /api/employees/:id/change-log) — everything except Department/
// Designation, which are recorded as EmployeeTransfer rows instead. Values
// are stored as text: dates as 'YYYY-MM-DD', booleans as "0"/"1". Rows from
// the same save share created_at and action_by.
export interface EmployeeChangeLogEntry {
  id: number;
  employee_id: number;
  field_name: string;
  old_value: string | null;
  new_value: string | null;
  action_by: number | null;
  action_by_name?: string | null;
  created_at: string;
  // Only set by the all-employees Change History list.
  employee_name?: string | null;
  employee_code?: string | null;
}

// Admin Panel -> Departments (its own 'departments' AdminModuleKey) — real
// org-structure master data, distinct from EmployeeSupervisor above (which is
// a purely informational reporting line between two Employee Directory rows
// and was never wired into approvals). A Department optionally has a
// Supervisor — a login account (users.id), not an Employee Directory row,
// since the Supervisor needs to actually act on Approval Workflow requests.
// Unless include_supervisor_approval is turned off, that Supervisor is
// automatically inserted as the first layer of the Approval Workflow for
// every request submitted by an Employee in this Department, ahead of
// whatever Approval Template applies — defaults ON, so simply setting a
// Supervisor is enough; no separate Template step needs to be built for "my
// manager approves first".
export interface Department {
  id: number;
  name: string;
  supervisor_user_id: number | null;
  supervisor_name?: string | null;
  include_supervisor_approval: boolean;
  is_active: boolean;
  created_at?: string;
  // Head of Department and teams, each with its own Supervisor
  // (DepartmentTeams.ts). A request goes to the person's own team
  // Supervisor, then the Head, then the workflow.
  head_user_id?: number | null;
  head_name?: string | null;
  teams?: { id: number; name: string; supervisor_user_id: number | null; supervisor_name: string | null; everyone_else: boolean; skip_head?: boolean; supervisor_skip_head?: boolean; members: number }[];
}


// One layer of the global Approval Chain (Admin Panel -> Approvals -> Manage
// Chain, Superadmin-only to edit). step_order is 1-indexed — step 1 is the FIRST
// approver every Check In/Out goes to, the last step_order is the FINAL layer.
export interface ApprovalChainStep {
  id: number;
  step_order: number;
  user_id: number;
  user_name?: string | null;
  user_role?: UserRole | null;
  created_at?: string;
}

// One Check In / Check Out event routed through the Approval Chain. Created the
// moment the underlying Attendance/Claim check-in/out is recorded (non-blocking —
// the check-in/out itself already succeeded before this exists). total_steps is a
// snapshot of the chain's length at creation time; current_step (1-indexed) is
// which layer it's waiting on right now while status is 'pending'.
// Approval Templates (Admin Panel -> Approvals -> Templates,
// ApprovalTemplateManager.tsx; GET /api/approval-templates).
export type ApprovalRequestType = 'bill_claim' | 'leave' | 'timesheet' | 'asset' | 'vehicle' | 'mobile' | 'loan';
export interface ApprovalTemplateStep {
  id?: number;
  step_order: number;
  label?: string | null;
  approver_type?: string | null;
  approvers: { user_id: number; name?: string | null }[];
}
export interface ApprovalTemplate {
  id: number;
  name: string;
  request_type: ApprovalRequestType;
  is_default: boolean | number;
  is_active: boolean | number;
  step_count?: number;
  skip_auto_supervisor?: boolean | number;
  steps?: ApprovalTemplateStep[];
  // GET /api/approval-templates?with=chain (the Templates list).
  uses_supervisor?: boolean;
  chain?: { step_order: number; label: string | null; approver_type: string; approvers: string[] }[];
  employee_count?: number;
  // Teams it is set for (Assign to Teams).
  team_count?: number;
  updated_at?: string;
}

export interface ApprovalRequest {
  id: number;
  // 1 while it waits for an approver (no Supervisor and no Approval Template
  // for the employee); it moves to one as soon as one is set.
  awaiting_approver?: number | null;
  source_type: 'attendance' | 'claim' | 'bill_claim' | 'attendance_correction' | 'leave_application' | 'asset_requisition' | 'vehicle_requisition' | 'mobile_limit_request' | 'advance_request';
  event_type: 'check_in' | 'check_out' | 'submit';
  // GET /api/approvals: who asked, on the Employee record.
  requested_by_code?: string | null;
  requested_by_designation?: string | null;
  requested_by_department?: string | null;
  source_id: number;
  requested_by: number;
  requested_by_name?: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'returned';
  current_step: number;
  total_steps: number;
  actions: ApprovalAction[];
  // Bill Claims only (see ClaimReviewBits.tsx): the claim version
  // to send back with a decision, what the employee changed since the last
  // Return/Reject, and whether Return / "Allow re-claim" are offered.
  claim_version?: number;
  claim_change_note?: string | null;
  claim_changes?: string[];
  claim_allow_return?: boolean;
  claim_allow_reclaim?: boolean;
  created_at?: string;
  updated_at?: string;
  // Only present on rows from GET /api/approvals (joined server-side) — a short
  // human-readable label for what was checked in/out of (Project name for
  // Attendance, Purpose for a Check In/Out, Description/Category for a
  // Bill Claim, "Date — Project" for an Attendance Correction), and
  // who's up next while still pending.
  source_label?: string;
  // GET /api/approvals: who can act on the current Layer now.
  current_approver_ids?: number[];
  // Only present when source_type is 'bill_claim' — the Bill Claim's
  // Amount/Category, so the Approvals queue can show them without a second call.
  source_amount?: number | null;
  source_category?: string | null;
  // Only present when source_type is 'bill_claim' AND the request has already
  // been approved — the Approved Amount the approver recorded at decision time
  // (may be less than source_amount, a partial approval). NULL while still
  // pending, rejected, or for anything approved before this feature existed.
  // Pending bill_claim on its template's Conveyance Disburser Layer —
  // Approve there also pays it out (own Bill + voucher no).
  conveyance_disburser_step?: boolean;
  source_approved_amount?: number | null;
  current_approver_id?: number | null;
  current_approver_name?: string | null;
}

// One entry in an ApprovalRequest's approve/reject trail.
export interface ApprovalAction {
  step_order: number;
  approver_id: number;
  approver_name: string;
  // 'returned' / 'resubmitted': Bill Claims sent back for
  // correction, and the employee's resubmission.
  action: 'approved' | 'rejected' | 'returned' | 'resubmitted';
  remarks: string | null;
  acted_at: string;
  // Only present on a 'bill_claim' Approve — the Approved Amount this Layer
  // decided (whatever they submitted, or the running/original amount
  // carried forward if they left it untouched). amount_edited is true only
  // when this differs from whatever was on record just before this action,
  // so the Admin's Bill Claim history can tell "approved as-is"
  // apart from "partially approved here" and count real edits across the
  // whole chain. See performApprovalAction server-side.
  approved_amount?: number | null;
  amount_edited?: boolean;
}

// Lightweight summary embedded onto an AttendanceRecord/ClaimRecord (from
// attachApprovalStatuses server-side) — null means no chain was configured yet
// when that check-in/out happened, so there's nothing to show.
export interface ApprovalStatusSummary {
  status: 'pending' | 'approved' | 'rejected';
  current_step: number;
  total_steps: number;
  // Pending with nobody: no Supervisor and no Approval Template set yet.
  no_approver?: boolean;
}

// Same idea as ApprovalStatusSummary, but for an Attendance Correction request
// (see attachAttendanceCorrectionApproval server-side) — adds who the request
// is currently sitting with (null once it's no longer 'pending') and the full
// approve/reject trail so far, so Timesheet can show exactly which link of the
// chain a correction is waiting on, or who acted (and why) once it's decided.
export interface AttendanceCorrectionApproval extends ApprovalStatusSummary {
  current_approver_name?: string | null;
  actions?: ApprovalAction[];
}

export interface User {
  id: number;
  name: string;
  // New joiner's temporary login (HR Operations -> Onboarding -> New Joiners):
  // the app shows only My Onboarding until HR approves.
  is_onboarding?: boolean;
  must_change_password?: boolean;
  onboarding_expires_at?: string | null;
  // Null for bulk-created (Project Name + Password) users.
  email: string | null;
  // The linked employee profile's email (Users list, for Change Login ID).
  profile_email?: string | null;
  // Login ID for bulk-created users — the Project Name with spaces stripped +
  // lowercased. Null for regular email-based accounts.
  username?: string | null;
  role: UserRole;
  created_at?: string;
  // Coordinates captured at the user's most recent login (location permission is
  // mandatory — see AuthScreen.tsx). Only the latest login is kept, not a history.
  last_login_lat?: number | null;
  last_login_lng?: number | null;
  last_login_at?: string | null;
  // Feature permissions the Admin toggles per user (Admin Panel -> Users).
  // can_edit_delivery_date: edit Delivery Date after Submit, and even after Final
  // Submit — every other field stays locked either way. ON by default.
  // can_job_edit: unlocks the "Job Edit" section on the User Page (add/edit/delete
  // MPR inside an already Final-Submitted Job). OFF by default.
  can_edit_delivery_date?: boolean;
  can_job_edit?: boolean;
  // Admin/Superadmin-granted: shows the Remote Attendance Check In/Out card on
  // THIS account's own Dashboard (User Panel) at all. Always true for role ===
  // 'superadmin'. OFF by default for 'admin'/'user', switched on per account via
  // PUT /api/users/:id/feature-permissions. Separate from the "attendance" Admin
  // Panel module (AdminModuleKey), which is about reviewing everyone ELSE's
  // records, not this account's own ability to check in/out.
  can_use_attendance?: boolean;
  // Admin/Superadmin-granted: pins this account (role 'user' OR 'admin') to
  // exactly one Project for Remote Attendance — set via the "Attend. Project"
  // column next to can_use_attendance above (Admin Panel -> Users). Null/
  // undefined means unrestricted (falls back to whatever Projects the account
  // can otherwise see). When set, the account's own Attendance card only
  // offers this one Project and the server rejects check-in/check-out against
  // any other — even for role 'admin', which is otherwise unrestricted on
  // Projects. Never applies to 'superadmin'. Completely separate from
  // user_project_permissions (the "Projects" column/Manage Projects modal),
  // which is only ever about the Budget/Jobs/MPR workflow.
  attendance_project_id?: number | null;
  // Admin/Superadmin-granted: lets THIS account's APK send background location
  // pings for Employee Tracking (see LocationPing below). Always true for role
  // === 'superadmin'. OFF by default for 'admin'/'user', switched on per account
  // via PUT /api/users/:id/feature-permissions. Separate from the "tracking"
  // Admin Panel module (AdminModuleKey), which is about VIEWING everyone else's
  // live location, not this account's own device reporting its position.
  can_use_tracking?: boolean;
  // Which Admin Panel modules this account can open. Only meaningful when
  // role === 'admin' (set by the Superadmin) — empty/absent for 'user' rows, and
  // irrelevant for 'superadmin' (which always has every module).
  module_permissions?: AdminModuleKey[];
  // Per-module granular permission layers, keyed by module_key. Server-side
  // this is one map covering every module on the layer system — most keys
  // are AdminModuleKeys from PERMISSION_LAYER_MODULES (values are
  // PermissionLayerKey[], layered ON TOP of module_permissions above: the
  // account still needs the module itself granted there for any of this to
  // matter), but a key can also be a non-module feature like 'leave_manage'
  // (values are that feature's own layer key set — see LEAVE_MANAGE_LAYERS)
  // whose base grant lives elsewhere (can_manage_leave for 'leave_manage').
  // Kept as a loose Record<string, string[]> rather than
  // Partial<Record<AdminModuleKey, PermissionLayerKey[]>> so it can hold
  // both shapes. Absent/empty for a granted module/feature means "full
  // access" (preserves the pre-existing behavior for anyone already granted
  // it before this feature existed) — see requireModuleLayer()/
  // requireLeaveManagerLayer() in server.ts.
  module_permission_layers?: Record<string, string[]>;
  // Superadmin-only grant: can this account see OTHER users' Last Login Location
  // (Admin Panel -> Users)? Always true for role === 'superadmin'. For role ===
  // 'admin' it's OFF by default and must be explicitly switched on by the
  // Superadmin (PUT /api/users/:id/login-location-access). Irrelevant for 'user'.
  can_view_login_location?: boolean;
  // Departments this account heads / supervises a team in (Users list filters; only sent to an account that may read Departments).
  dept_head_of?: string[];
  dept_supervisor_of?: string[];
  // Superadmin-only grant: can this Admin ALSO set OTHER accounts' Module Access
  // (the module_permissions grant above) themselves, via PUT
  // /api/users/:id/module-permissions? Always false for role !== 'admin'. OFF by
  // default, switched on by the Superadmin (PUT /api/users/:id/feature-permissions
  // with this field — Superadmin-only there too). Deliberately narrower than the
  // Superadmin's own version of this power: a delegated Admin using it can only
  // grant/revoke Module Access for a role === 'user' target, never another
  // 'admin' — enforced server-side, not just hidden in the UI.
  can_grant_module_access?: boolean;
  // Superadmin-only grant: can this Admin ALSO use the User Panel (mark Remote
  // Attendance, submit Claims/Conveyance Bills, enter Job/MPR data) alongside
  // their Admin Panel? OFF by default for role === 'admin', switched on by the
  // Superadmin (PUT /api/users/:id/user-panel-access). Irrelevant for 'user'
  // (already has it by definition) and 'superadmin' (Admin Panel only).
  can_access_user_panel?: boolean;
  // Superadmin-only grant: can this Admin or User account edit OTHER accounts'
  // Leave balances on Self Service -> Leave Management (see LeaveBalance below)?
  // Always true for role === 'superadmin'. OFF by default for 'admin'/'user',
  // switched on by the Superadmin (PUT /api/users/:id/leave-management-access).
  can_manage_leave?: boolean;
  // Superadmin-only grants: can this Admin or User account see/use the Movement
  // Claim (GPS Check In/Out) and Bill Claim sections on ITS OWN User
  // Panel at all? Always true for role === 'superadmin'. OFF by default for
  // 'admin'/'user', switched on by the Superadmin (PUT
  // /api/users/:id/movement-claim-access and .../bill-claim-access) — the
  // same gate every other module already has, applied here too.
  can_view_movement_claims?: boolean;
  can_view_bill_claims?: boolean;
  // Superadmin-only grant: can this Admin or User account see/use the core
  // Budget/Jobs/Job Entry Details workflow ("Select a Budget", "Jobs", "Job
  // Entry Details" — the mobile tile menu, BottomNav tabs, and the
  // Navbar/GlobalSidebar "Jobs" menu's Entry/Jobs/Entry Details items) on ITS
  // OWN User Panel at all? Always true for role === 'superadmin'. Unlike
  // can_view_movement_claims/can_view_bill_claims above, this is ON by
  // default for 'admin'/'user' too, so nothing changes until the Superadmin
  // explicitly switches it off (PUT /api/users/:id/budget-module-access).
  can_view_budget_module?: boolean;
  // false outside the original (Credence) workspace — PEPM is Credence-only.
  pepm_enabled?: boolean;
  // Admin/Superadmin-granted: shows the Leave Summary card on THIS account's
  // own Dashboard (User Panel) at all. Always true for role === 'superadmin'.
  // OFF by default for 'admin'/'user', switched on per account via PUT
  // /api/users/:id/feature-permissions — same toggle pattern as
  // can_use_attendance above.
  can_view_leave_summary?: boolean;
  // Superadmin-only grants: can this Admin or User account see/use Self
  // Service -> Timesheet / Leave Application / My Leave at all? Always true
  // for role === 'superadmin'. OFF by default for 'admin'/'user', switched on
  // by the Superadmin (PUT /api/users/:id/timesheet-access,
  // .../leave-application-access, .../my-leave-access) — same on/off pattern
  // as can_view_movement_claims/can_view_bill_claims above. Self
  // Service -> Employee Directory deliberately has NO such flag — every
  // account keeps seeing it regardless (see GlobalSidebar.tsx).
  can_view_timesheet?: boolean;
  // Chat audio/video calls (CallLayer.tsx) — Self Service switch, off by default.
  can_use_calls?: boolean;
  // Chat: may turn ON disappearing messages (off by default).
  can_use_disappearing?: boolean;
  // Chat: may send videos (Module Access -> Chat -> Send videos; off until given).
  can_send_chat_video?: boolean;
  // Chat: link preview cards under messages with a link (off until given).
  can_use_link_preview?: boolean;
  // Chat: Translate on a message (Module Access -> Chat; off until given).
  can_translate_chat?: boolean;
  can_mention_all_chat?: boolean;
  can_use_chat_bubbles?: boolean;
  can_select_chat_messages?: boolean;
  can_view_chat_albums?: boolean;
  can_use_chat_notify_options?: boolean;
  can_report_chat_messages?: boolean;
  can_use_chat_join_controls?: boolean;
  can_use_chat_linked_groups?: boolean;
  can_summarize_chat?: boolean;
  can_transcribe_chat?: boolean;
  can_use_chat_threads?: boolean;
  can_view_chat_notices?: boolean;
  can_use_chat_groups_filter?: boolean;
  can_view_chat_communities?: boolean;
  // Calls: may share the screen (Module Access -> Chat; off until given).
  can_share_screen?: boolean;
  // Calls: reactions and a message from inside a one-to-one call.
  can_use_call_extras?: boolean;
  // Calls: ring more people into a one-to-one call.
  can_add_call_people?: boolean;
  // Chat -> share photos / files / links into Credence Chat from the phone's Share list (lib/shareIn.ts).
  can_share_to_chat?: boolean;
  // Chat: last seen and privacy (Module Access -> Chat; off until given).
  can_use_chat_privacy?: boolean;
  // Chat -> message yourself ("My notes", ChatRoutes.ts /api/chat/self).
  can_use_chat_notes?: boolean;
  // Chat -> auto reply (ChatAutoReply.ts; off until given).
  can_use_chat_auto_reply?: boolean;
  // Chat -> audio files played in the chat, and quick replies (ChatQuickReplies.ts); both off until given.
  can_send_chat_audio?: boolean;
  can_use_chat_quick_replies?: boolean;
  // Chat list -> Select chats and Mark all as read (ChatSelectChats.ts); off until given.
  can_select_chats?: boolean;
  // An open chat's ⋮ -> Export chat (ChatExport.ts); off until given.
  can_export_chat?: boolean;
  // Info on an own chat message: who has seen it, and when (chat/MessageInfo.tsx); off until given.
  can_view_message_info?: boolean;
  can_view_chat_calendar?: boolean;
  can_manage_chat_calendar?: boolean;
  // Chat -> Project Photos: send, the photo team, manage.
  can_send_site_photos?: boolean;
  can_view_site_photos?: boolean;
  can_manage_site_photos?: boolean;
  // My Asset -> Empties due (AssetEmpties.ts); both off until given.
  can_view_asset_empties?: boolean;
  can_manage_asset_empties?: boolean;
  // Chat -> edit photos before sending (draw, text, box, blur, crop).
  can_edit_chat_photos?: boolean;
  // Chat -> camera: choose the photo ratio (4:3, 16:9, 1:1).
  can_set_chat_camera_ratio?: boolean;
  can_message_group_members?: boolean;
  // Chat: scheduled messages (Module Access -> Chat; off until given).
  can_schedule_chat_message?: boolean;
  // Chat: the Approvals button (Module Access -> Chat; off until given).
  can_use_chat_approvals?: boolean;
  // Chat: may send a contact (Module Access -> Chat; off until given).
  can_send_chat_contact?: boolean;
  // Chat: may send a location (Module Access -> Chat; off until given).
  can_send_chat_location?: boolean;
  // Chat: may send a poll (Module Access -> Chat; off until given).
  can_send_chat_poll?: boolean;
  // Chat (ChatPanel.tsx) — Module Access switch, on unless turned off.
  can_use_chat?: boolean;
  can_use_mail?: boolean;
  can_view_mail_directory?: boolean;
  can_use_mail_groups?: boolean;
  can_receive_material?: boolean;
  // Material Receive -> take an MPR row back out of Dispatch Material — off by default.
  can_return_dispatch?: boolean;
  // Self Service -> Give feedback (FeedbackRoutes.ts) — off by default.
  can_give_feedback?: boolean;
  can_use_fingerprint?: boolean;
  // Self Service -> My Duty Roster (RosterRoutes.ts) — off by default.
  can_view_roster?: boolean;
  can_view_my_ot?: boolean;
  // Mobile App (APK) on for this account (its own switch, or the workspace's
  // "New accounts get the Mobile App" — AppAccess.ts). Users list only.
  app_on?: boolean;
  can_approve_team_ot?: boolean;
  can_view_team_checkinout?: boolean;
  // Self Service -> Break Time (BreakRoutes.ts) — off by default.
  can_take_break?: boolean;
  // Book a Ride -> save places (Home / Work…) with a note for the driver — off by default.
  can_save_ride_places?: boolean;
  // Remote Attendance -> give the Out Time again the same day — off by default.
  can_update_check_out?: boolean;
  // Approve Application -> "Add approver": ask one more person to approve a
  // request waiting on them first (ApprovalRoutes.ts) — off by default.
  can_add_adhoc_approver?: boolean;
  // Self Service -> approval history of their own Bill Claim / Leave: each
  // layer's name, action, time and remarks (off by default).
  can_view_approval_history?: boolean;
  // Employee Directory -> Extension numbers button (off until given).
  can_view_extension_list?: boolean;
  // AI Assistant -> speak a question / hear the answer (off by default).
  can_use_assistant_voice?: boolean;
  // Self Service -> Documents to Sign (ESignRoutes.ts) — off by default.
  can_sign_documents?: boolean;
  can_view_payslip?: boolean;
  // Self Service -> SIM & ID Card requests (RequisitionRoutes.ts), off by default.
  can_request_items?: boolean;
  can_email_reports?: boolean;
  // Admin Panel -> Users -> Block: this login can't sign in (AccountBlock.ts).
  is_blocked?: boolean | number;
  // The linked Employee record is active (false once Resigned / Terminated / blocked).
  employee_active?: boolean;
  // Department of the linked Employee record (Users page filter).
  department?: string | null;
  // Employee ID and designation of the linked Employee record (every picker
  // shows "Name · Employee ID · Designation · Department" — personLabel()).
  employee_code?: string | null;
  designation?: string | null;
  blocked_reason?: string | null;
  blocked_at?: string | null;
  // Admin Dashboard in the mother company shows every company of the group.
  can_view_group_dashboard?: boolean;
  // Self Service -> My Tasks (MyTasks.tsx) — off until turned on in Module Access.
  can_view_tasks?: boolean;
  // Self Service -> My SIM & Bill (MyMobileSim.tsx) — off until turned on in Module Access.
  can_view_mobile_bill?: boolean;
  // Profile -> My Service Book (own Employee 360).
  can_view_service_book?: boolean;
  // Whether this login has its own Employee record (GET /api/auth/me).
  has_employee?: boolean;
  // Self Service -> My Loan / Advance (LoanRequestRoutes.ts).
  can_view_loan_request?: boolean;
  // Self Service -> My Targets (MyTargets.tsx, TargetRoutes.ts). Off by default.
  can_view_targets?: boolean;
  // AI Assistant floating helper — ON unless HR switched it off (Module Access).
  can_use_ai_assistant?: boolean;
  // Answers Assistant live-support chats (AssistantSupportRoutes.ts). OFF by default.
  can_handle_assistant_support?: boolean;
  can_export_assistant_reports?: boolean;
  can_view_leave_application?: boolean;
  can_view_my_leave?: boolean;
}

// One custom Leave Category a Leave Manager has defined from Leave Manage ->
// Set Balance in Bulk -> Add Category (GET/POST /api/leave-categories) —
// beyond the fixed Casual/Sick/Leave-without-Pay columns on LeaveBalance
// below. `key` is the stable slug balances are keyed by (both in
// LeaveBalance.custom_leaves and in the bulk PUT's custom_categories body);
// `label` is what's shown on screen.
export interface LeaveCategory {
  id: number;
  key: string;
  label: string;
}

// Per-Leave-Category Policy — Self Service -> Leave Manage -> "Leave
// Policies" (GET/PUT /api/leave-policies). One per Leave Type: the 3 fixed
// LeaveType values ('casual'/'sick'/'without_pay') plus any custom Leave
// Category's key. Enforced server-side in POST /api/leave-applications —
// this is also fetched by NewLeaveApplicationModal so the form itself can
// hide the Reliever picker / show the advance-notice minimum up front,
// matching what the server will actually accept.
export interface LeaveCategoryPolicy {
  category_key: string;
  // Must apply at least this many days before the Leave's Start Date. 0 = no
  // restriction (same-day/retrospective apply allowed).
  min_advance_notice_days: number;
  // Whether a Reliever must be picked for this Leave Type.
  reliever_required: boolean;
  // Longest single application allowed for this Leave Type, in days. null =
  // no cap.
  max_consecutive_days: number | null;
  // Leave Without Pay style rule: this Leave Type may only be applied for
  // once Casual Leave AND Sick Leave balances are both exhausted (0).
  require_paid_leave_exhausted: boolean;
  // true = weekends and holidays inside a leave come off the balance too
  // (every calendar day); false = only the applicant's working days do.
  count_off_days?: boolean;
  // Medical certificate / prescription: not asked, optional, or needed when
  // the leave is medical_file_min_days days or more ("I'll add it later"
  // allowed or not).
  medical_file_mode?: 'off' | 'optional' | 'required';
  medical_file_min_days?: number;
  medical_file_allow_later?: boolean;
  // Joiner & Probation rules (Leave Manage layer "joiner_rules"); off by default.
  probation_mode?: 'full' | 'prorata' | 'none';
  joiner_prorata?: boolean;
  // Leave Rules (Leave Manage layer "leave_rules"); all off by default.
  // Who may apply: 'any' | 'female' | 'male', and months of service needed.
  gender?: 'any' | 'female' | 'male';
  min_service_months?: number;
  // Days earned each completed month (1 decimal), and the most the balance may reach.
  accrual_per_month?: number;
  balance_cap?: number | null;
  // Most days carried into the next Leave Year (null = no carry-forward rule).
  carry_forward_max?: number | null;
  // First month accrual runs for (YYYY-MM).
  accrual_from?: string | null;
}

// One row of Self Service -> Leave Management (GET/PUT /api/leave-balances). A
// Superadmin or any account with can_manage_leave sees/edits every Admin/User's
// balances; everyone else only ever gets back their own single row.
export interface LeaveBalance {
  user_id: number;
  user_name?: string;
  user_role?: UserRole;
  // From the Employee Directory row linked to this login account
  // (all_employees.user_id) — null if this account has no linked Employee row
  // or that row has no Department set. Lets Leave Management's "Set Balance in
  // Bulk" panel group/filter accounts by Department without its own column.
  department?: string | null;
  employee_code?: string | null;
  designation?: string | null;
  // Why Casual + Sick read 0 (Leave Manage list only), null otherwise.
  zero_reason?: string | null;
  // The Leave Year now (Leave Manage -> Year Settings) — what "this year" means.
  leave_year?: { start: string; end: string; label: number };
  casual_leave: number;
  sick_leave: number;
  leave_without_pay: number;
  updated_at?: string | null;
  // This account's balance for each custom Leave Category (see LeaveCategory
  // above) that has ever been set via Set Balance in Bulk. Omitted/empty for
  // accounts with no custom-category balance set yet.
  custom_leaves?: { key: string; label: string; balance: number }[];
}

// Self Service -> Leave Manage -> "Year Settings" (GET/PUT
// /api/leave-year-settings). close/start_month_day are 'MM-DD' with no year
// component — the same dates recur every year. start_month_day is normally
// just the day after close_month_day (suggested client-side, recomputed
// server-side too if omitted on save) but can be overridden. auto_rollover:
// when on, the server applies every active Leave Balance Workflow to every
// account on its own once start_month_day arrives each year (see
// LeaveBalanceWorkflow below) — last_rollover_year tracks which calendar
// year that last actually ran for, so it only ever fires once per year.
export interface LeaveYearSettings {
  close_month_day: string;
  start_month_day: string;
  auto_rollover: boolean;
  last_rollover_year: number | null;
}

// Self Service -> Leave Manage -> "Leave Balance Workflows"
// (GET/POST/PUT/DELETE /api/leave-balance-workflows). A named set of
// per-category annual balances, applied either Globally ("General" —
// scope_type 'general', exactly one such row, id 1, can't be renamed/deleted)
// or to every account whose Employee Directory Designation matches
// (scope_type 'designation', e.g. "Manager", "GM"). Applying (POST
// .../apply, or the year-end auto-rollover above) runs General first, then
// each active Designation workflow — a Designation workflow's own value for
// a category overrides General's for just that category, for just accounts
// with that Designation.
export interface LeaveBalanceWorkflowItem {
  category_key: string;
  // Present on GET, omitted when just saving via PUT's `items` array.
  label?: string;
  balance_days: number;
}

export interface LeaveBalanceWorkflow {
  id: number;
  name: string;
  scope_type: 'general' | 'designation';
  designation: string | null;
  is_active: boolean;
  items: LeaveBalanceWorkflowItem[];
}

// Self Service -> Leave Application. The three built-in Leave types —
// same three columns as LeaveBalance above (casual_leave/sick_leave/
// leave_without_pay), just written without the "_leave"/"leave_" padding
// since this is a value, not a balance column name. LeaveApplication.leave_type
// itself is typed as `string` (not LeaveType) below since it can ALSO be a
// custom Leave Category's key (LeaveCategory.key, e.g. "custom_maternity_leave")
// — LeaveType alone still covers the built-in three, e.g. for LEAVE_TYPE_OPTIONS'
// fixed part in NewLeaveApplicationModal.
export type LeaveType = 'casual' | 'sick' | 'without_pay';

// One selectable entry in the New Leave Application's Approver picker — every
// Admin/Superadmin account (see GET /api/leave-applications/approvers).
export interface LeaveApprover {
  id: number;
  name: string;
}

// One row of Self Service -> Leave Application (GET /api/leave-applications/mine,
// POST /api/leave-applications). Submitting one immediately deducts day_count
// from the matching LeaveBalance column server-side — status here is only the
// review label shown on this page, it doesn't gate the deduction.
export interface LeaveApplication {
  id: number;
  user_id: number;
  user_name?: string;
  // Either one of the 3 fixed LeaveType values, or a custom Leave Category's
  // key (LeaveCategory.key) — see the LeaveType comment above. Always use
  // leave_type_label below for display; never assume leave_type itself is a
  // fixed LeaveType when rendering.
  leave_type: string;
  // Server-resolved display label for leave_type — "Casual"/"Sick"/"Leave
  // Without Pay" for the 3 fixed types, or the matching LeaveCategory's label
  // for a custom category (falling back to the raw key if that category was
  // since deleted). Always present on every GET route that returns a
  // LeaveApplication; optional here only so a freshly-POSTed local object
  // (before the list is refetched) doesn't need to fake one.
  leave_type_label?: string;
  start_date: string;
  end_date: string;
  day_count: number;
  is_continuous: boolean;
  is_prefix: boolean;
  is_suffix: boolean;
  is_half_day: boolean;
  include_extra_work_dates: boolean;
  is_foreign_leave: boolean;
  purpose: string;
  approver_id: number;
  approver_name?: string;
  // From the Employee Directory row linked to the applicant's login account
  // (all_employees.user_id) — only ever populated by GET
  // /api/leave-applications/report (the 'leave_applications' module's
  // Department-scoped report); null/absent everywhere else. Same lookup
  // LeaveBalance.department already uses.
  department?: string | null;
  // 'cancelled': taken back earlier (6 Dec 2026, Cancel since removed).
  // 'withdrawn': the applicant took it back before the last approval and its
  // first day (POST /api/leave-applications/:id/withdraw) — who / when / why
  // in cancelled_by_name / cancelled_at / cancel_reason.
  status: 'pending' | 'approved' | 'rejected' | 'cancelled' | 'withdrawn';
  // "Apply again" after a Withdraw: the withdrawn application it replaces.
  replaces_id?: number | null;
  // The applicant's medical certificate / prescription (own list only).
  medical_files?: { id: number; name: string }[];
  medical_file_later?: boolean;
  medical_file_can_add?: boolean;
  cancelled_by_name?: string | null;
  cancelled_at?: string | null;
  cancel_reason?: string | null;
  apply_date: string;
  remarks?: string | null;
  decided_by?: number | null;
  decided_by_name?: string | null;
  decided_at?: string | null;
  created_at?: string;
  current_step?: number | null;
  total_steps?: number | null;
  // Pending with nobody: no Supervisor and no Approval Template set yet.
  no_approver?: boolean;
  // On an Approval Layer with nobody active on it (HR must add someone).
  stuck?: boolean;
  // Reliever workflow — picked by the applicant at submission (ANY account,
  // required); the request sits waiting on the Reliever's own Approve/Reject
  // BEFORE it ever reaches the Dynamic Approval Engine. See POST
  // /api/leave-applications/:id/reliever-decision.
  reliever_id?: number | null;
  reliever_name?: string | null;
  // Leave on Behalf: the HR account that filed it for this employee.
  filed_by?: number | null;
  filed_by_name?: string | null;
  reliever_status?: 'pending' | 'approved' | 'rejected' | null;
  reliever_remarks?: string | null;
  reliever_decided_at?: string | null;
}

export interface Project {
  id: number;
  project_name: string;
  created_by?: number;
  created_at?: string;
  // Site location pin set from Admin Panel -> Projects -> "Set Location on Map"
  // (free OpenStreetMap/Leaflet picker). All three null until someone marks a spot.
  location_lat?: number | null;
  location_lng?: number | null;
  location_label?: string | null;
  location_radius?: number | null; // meters — optional site-radius circle around the pin
  // Street address, typed or filled once from the map pin; independent of the pin.
  address?: string | null;
  // PEPM Entry sharing (PepmTeam.ts): who sees this Project's entries —
  // the whole team, each person their own, or by home project.
  entry_scope?: 'team' | 'own' | 'home';
  // The Branch this Project is kept in step with (branches.project_id) and
  // its type — null when no Branch is linked.
  linked_branch_id?: number | null;
  linked_branch_name?: string | null;
  linked_branch_type?: 'head_office' | 'project_site' | null;
  // Retired: hidden from lists and pickers, nothing deleted (BranchTools.ts).
  is_archived?: number | boolean;
}

// A company Branch (Admin Panel -> Branches, a separate AdminModuleKey from
// Projects). Same shape/purpose as Project — a GPS-pinned site an account can
// be tied to for Remote Attendance — but kept in its own table so Branch rows
// never leak into Project pickers used elsewhere (MPR Entries, Bulk Add Users
// logins, Budget/Job reports), which all read from `projects` specifically.
// Phase 1: Branch management only (this CRUD + the Admin Panel tab). Assigning
// an account to a Branch instead of a Project, and having Remote Attendance /
// Timesheet honor that, is a follow-up phase.
export interface Branch {
  id: number;
  branch_name: string;
  // Which Holiday Calendar (Admin Panel -> Holidays) applies to every
  // Employee assigned to this Branch — see all_employees.branch_id /
  // getEmployeeBranchTypeMap in holidayRoutes.ts.
  branch_type: 'head_office' | 'project_site';
  is_archived?: number | boolean;
  created_by?: number;
  created_at?: string;
  // Site location pin set from Admin Panel -> Branches -> "Set Location on Map"
  // (same free OpenStreetMap/Leaflet picker Projects uses). All three null
  // until someone marks a spot.
  location_lat?: number | null;
  location_lng?: number | null;
  location_label?: string | null;
  location_radius?: number | null; // meters — optional site-radius circle around the pin
  // The Project (attendance check-in site, also PEPM) kept in step with this
  // Branch — same name and map pin. Null when not linked.
  project_id?: number | null;
  linked_project_name?: string | null;
}

export interface UserProjectPermission {
  id: number;
  user_id: number;
  project_id: number;
  created_at?: string;
}

export interface MprNumber {
  id: number;
  mpr_no: string;
  created_by?: number;
  created_at?: string;
}

export interface Job {
  id: number;
  job_no: string;
  job_duration: string;
  created_at?: string;
}

export interface Entry {
  id: number;
  entry_date: string;
  job_name: string;
  budget_id?: number | null;
  project_id: number;
  job_id: number;
  mpr_id: number;
  // Exact imported Budget Excel row (budget_items.id) this entry's Item Name was
  // picked from. Null for older entries created before this column existed.
  budget_item_id?: number | null;
  item_name: string;
  // How much of this Item's imported Qty (req_qty below) THIS entry is for — editable
  // by the user, capped server-side against the item's remaining balance for them.
  // Null for older entries created before this column existed.
  requisitioned_qty?: number | string | null;
  delivery_date: string;
  // Dispatch / receive (Dispatch Material, MprDispatchRoutes.ts): pending,
  // partly_dispatched, dispatched, partly_received, received.
  md_status?: string | null;
  md_dispatched_qty?: number | string | null;
  md_received_qty?: number | string | null;
  md_received_date?: string | null;
  // Sent to Dispatch Material by Purchase (null = not in it).
  md_queued_at?: string | null;
  created_by?: number;
  project_name: string;
  job_no: string;
  job_duration: string;
  mpr_no: string;
  user_name?: string;
  // Who entered the row — a Project team has several members (PepmTeam.ts).
  entered_by_name?: string | null;
  // "By home project" Projects (PepmTeam.ts): the project the entry is For.
  for_project_id?: number | null;
  for_project_name?: string | null;
  budget_name?: string | null;
  created_at?: string;
  // Pulled from the matching imported Budget Excel row (budget_id + MRF No + Description)
  specification?: string | null;
  req_qty?: string | null;
  unit?: string | null;
  bi_sl_no?: string | null;
  bi_req_no?: string | null;
  bi_item_date?: string | null;
  po_qty?: string | null;
  received_qty?: string | null;
  balance_qty?: string | null;
  bi_entry_user?: string | null;
  bi_approved_date?: string | null;
  bi_app_user?: string | null;
  site_sup_date?: string | null;
  // Whether the owning user has already submitted (locked) this entry's Budget
  budget_locked?: boolean;
  // This entry's own Job was Final Submitted on its own (Jobs list -> Submit),
  // not the whole Budget. budget_locked is true in either case.
  job_locked?: boolean;
  // Admin-set allowed Delivery Date window for this entry's Budget (both null = no
  // restriction). Pulled straight off GET /api/entries (joined from budgets) instead
  // of GET /api/budgets, because that second endpoint only returns Budgets an admin
  // has marked is_published for non-admin callers — a locked Job's Budget can be
  // unpublished (or was never published to this user in the first place) and would
  // then silently vanish from that list, leaving Job Edit's date picker unrestricted.
  delivery_date_from?: string | null;
  delivery_date_to?: string | null;
  // "Job Recycle" soft delete — only present on rows returned from the Admin's
  // Recycle bin endpoint (GET /api/entries/recycle); active entries never carry these.
  deleted_at?: string | null;
  deleted_by?: number | null;
  deleted_by_name?: string | null;
  // Set by POST /api/budgets/:id/approve ("Approve & Calculate"), matched from the Rate
  // File. matched_rate/computed_amount null with rate_calculated_at set means it WAS
  // attempted but genuinely found no match (vs. null rate_calculated_at = never run yet).
  matched_rate?: number | null;
  // P.O numbers put on the row by Reports -> P.O Import (comma-separated).
  po_numbers?: string | null;
  computed_amount?: number | null;
  category_head?: string | null;
  category_sub1?: string | null;
  category_sub2?: string | null;
  category_sub3?: string | null;
  category_sector?: string | null;
  rate_calculated_at?: string | null;
}

export interface EntryEditHistory {
  id: number;
  entry_id: number;
  edited_by?: number | null;
  editor_name?: string | null;
  field_name: string;
  old_value: string | null;
  new_value: string | null;
  edited_at: string;
  // Only present on rows returned from the system-wide GET /api/entries/edit-history
  // (the Admin Panel's "MPR Edit Log" tab) — absent from the per-entry history popup.
  job_no?: string | null;
  job_name?: string | null;
  mpr_id?: number | null;
  mpr_no?: string | null;
  item_name?: string | null;
  entry_owner_id?: number | null;
  entry_owner_name?: string | null;
}

// GET /api/entries/permanent-delete-log — Superadmin-only (see AdminPanel.tsx's
// isSuperAdmin-only gating). One row per entry ever erased via DELETE
// /api/entries/:id/permanent; every field here is a snapshot taken right before
// that entry row was hard-deleted, not a live join, since the entry itself is
// gone by the time this log is read.
export interface EntryPermanentDeleteLog {
  id: number;
  entry_id: number;
  entry_date: string | null;
  job_name: string | null;
  job_no: string | null;
  project_name: string | null;
  mpr_no: string | null;
  item_name: string | null;
  requisitioned_qty: number | null;
  entry_created_by_name: string | null;
  entry_deleted_by_name: string | null;
  entry_deleted_at: string | null;
  permanently_deleted_by: number | null;
  permanently_deleted_by_name: string;
  permanently_deleted_at: string;
}

// Delivery Date "minimum lead time" condition — Admin Panel -> PEPM Manage ->
// Data Import -> Condition Set (GET/PUT/POST/DELETE /api/delivery-date-conditions...,
// resolver in deliveryDateConditions.ts). One row per (condition_type, scope,
// scope_id): the single Global row (scope 'global', scope_id 0) plus any
// number of Project/Budget override rows. scope_name is only populated for
// override rows (joined project_name/budget_name), so the admin UI can show
// "Project: X" / "Budget: Y" without a second lookup.
export type DeliveryConditionType = 'entry' | 'job_edit';
export type DeliveryConditionScope = 'global' | 'project' | 'budget';
export interface DeliveryDateCondition {
  id: number;
  condition_type: DeliveryConditionType;
  scope: DeliveryConditionScope;
  scope_id: number;
  min_lead_days: number;
  apply_to_admins: number;
  enabled: number;
  scope_name?: string | null;
}

// One row of the Job Edit Approval queue — a "Job Edit" (Add MPR to a Final-
// Submitted Job / Delete an MPR from one) made by a User who only has the
// can_job_edit permission, sitting pending Admin review instead of being applied
// immediately. Returned by GET /api/job-edits/mine (this user's own, scoped to a
// Job) and GET /api/job-edits (Admin Panel -> PEPM Manage -> Edit Log, every
// User's, for the "editlog" module to review/act on via POST /api/job-edits/:id/act).
export interface PendingJobEdit {
  id: number;
  // Null for a still-pending 'add_job' request — there's no real Job yet, only
  // what's proposed in payload below. Set (and joined via job_no) for add_item /
  // delete_entry, and backfilled onto add_job once an Admin approves it.
  job_id: number | null;
  job_no?: string | null;
  job_name?: string | null;
  // The Job's Project (GET /api/job-edits); a New Job has it in payload.project_name.
  project_name?: string | null;
  // Which existing MPR row this request is against — set for 'delete_entry', null
  // for a still-pending 'add_item'/'add_job' (there's no real entries row yet).
  entry_id: number | null;
  action: 'add_item' | 'delete_entry' | 'add_job';
  status: 'pending' | 'approved' | 'rejected';
  // add_item: { mpr_no, mpr_id, budget_item_id, item_name, requisitioned_qty,
  // delivery_date, reason } — the proposed new MPR row, plus the Edit Reason the
  // user gave for adding it.
  // add_job: { budget_id, budget_name, project_id, project_name, job_name,
  // job_duration, reason, items: [{ mpr_no, mpr_id, budget_item_id, item_name,
  // requisitioned_qty, delivery_date }] } — the proposed brand-new Job, with every
  // MPR row it would be created with, plus the Edit Reason.
  // GET /api/job-edits adds specification / unit / budget_qty (from the Budget
  // row) to each add_item / add_job row for the Details view.
  // delete_entry: { reason } — the row to delete is entry_id above; entry/mpr_no/
  // item_name/requisitioned_qty/delivery_date below carry its current values for
  // display, joined server-side.
  payload: any;
  entry_mpr_no?: string | null;
  entry_item_name?: string | null;
  entry_requisitioned_qty?: number | null;
  entry_delivery_date?: string | null;
  requested_by?: number;
  requested_by_name?: string | null;
  reviewed_by?: number | null;
  reviewed_by_name?: string | null;
  reviewed_at?: string | null;
  review_note?: string | null;
  created_at: string;
}

export interface Budget {
  id: number;
  budget_name: string;
  created_by?: number;
  created_at?: string;
  item_count?: number;
  original_filename?: string | null;
  has_file?: boolean;
  // Admin-set allowed Delivery Date window for entries created under this Budget
  // (both null/empty = no restriction).
  delivery_date_from?: string | null;
  delivery_date_to?: string | null;
  // Whether the CURRENT logged-in user has already submitted (finished/locked) this
  // Budget — set per-user by the server, not a global flag on the Budget itself.
  submitted?: boolean;
  // Admin's "Submit" gate on the Data Import page: a Budget stays hidden from Users
  // (is_published = false) until the Admin reviews the imported Excel data and submits
  // it. GET /api/budgets already filters unpublished Budgets out for non-admin users,
  // so a User-facing screen will simply never receive one with is_published: false.
  is_published?: boolean;
  published_at?: string | null;
  // Set by POST /api/budgets/:id/approve ("Approve & Calculate") — when an Admin last
  // matched Rate/Category onto every entry under this Budget, and who ran it.
  rate_approved_at?: string | null;
  rate_approved_by?: number | null;
}

// One row of GET /api/budgets/:id/submissions (Admin-only) — a user who has
// Final Submitted this Budget. active_entry_count is how many of their entries
// under it are still active (not soft-deleted); the Admin's "Unlock" button
// (DELETE /api/budgets/:id/submissions/:userId) works whether this is 0 or not.
export interface BudgetSubmission {
  user_id: number;
  user_name: string | null;
  submitted_at: string;
  active_entry_count: number;
  // 'budget' = the whole Budget was Final Submitted; 'job' = just this one Job.
  kind?: 'budget' | 'job';
  job_id?: number | null;
  job_no?: string | null;
}

export interface BudgetItem {
  id: number;
  budget_id: number;
  sl_no?: string;
  project_name?: string;
  req_no?: string;
  mrf_no?: string;
  item_date?: string;
  description?: string;
  unit?: string;
  specification?: string;
  req_qty?: string;
  po_qty?: string;
  received_qty?: string;
  balance_qty?: string;
  entry_user?: string;
  approved_date?: string;
  app_user?: string;
  site_sup_date?: string;
  created_at?: string;
  // How much of this item's req_qty the CALLING user has already put into their own
  // active entries — from GET /api/budgets/:id/items, used to show/cap the remaining
  // Requisitioned Qty available to them for this item.
  requisitioned_by_me?: number | null;
}

// A minimal, system-wide "is this MPR No already used, and under which Job" record —
// from GET /api/entries/mpr-usage. Deliberately has no created_by / user_name so a
// User can see an MPR No is taken (and where) without browsing other users' entries.
export interface MprUsage {
  mpr_id: number;
  mpr_no: string;
  job_no: string;
  job_name: string;
  project_name: string;
  entry_date: string;
  // Whether this usage row belongs to a DIFFERENT user than the caller (never who,
  // just whether). Usage by the calling user themself doesn't block reselecting the
  // MPR No — they may still requisition an Item's remaining Qty balance under it.
  used_by_other?: boolean;
}

// "Remote Attendance" — a User checks in/out for a Project from the User Panel; the
// server only accepts it if the device's GPS coordinates fall inside that Project's
// location_radius circle (see projects.location_lat/lng/radius). One row per
// (user_id, project_id, attendance_date) — check-in and check-out share the same row.
// GET /api/attendance/report/monthly?year=&month=&project_ids=&branch_ids=&branch_type=&user_id=&departments=
// (Admin Panel -> Monthly Attendance Report -> Month Wise, gated by the
// 'attendance_reports' module — separate from the raw 'attendance' log
// module so a Superadmin can grant just the summary report to a role
// without exposing the full log). user_id narrows the `users` array below
// to a single Employee; department narrows it to everyone in that
// Employee Directory department. Both omitted, every User/Admin is returned.
// One row per User covering every calendar day of the requested month.
export interface MonthlyAttendanceReportDay {
  date: string;
  present: boolean;
  check_in_at?: string | null;
  check_out_at?: string | null;
  project_name?: string | null;
  // 'remote' = a real GPS/project check-in row. 'office' = no Remote row existed
  // for this date, so the linked Employee's ZKTeco office punch was used as a
  // fallback instead. null only when present is false (Absent, neither exists).
  source?: 'remote' | 'office' | null;
  // Remote (GPS) Check In/Out remarks — always null on an 'office' (ZKTeco)
  // sourced day, since office punches carry no remarks of their own.
  check_in_remarks?: string | null;
  check_out_remarks?: string | null;
  // Set when this date is on the Global Calendar (Admin Panel -> Holidays) —
  // null on a normal working day. When set, this date never counts toward
  // absent_days below, whether or not the person checked in.
  day_type?: HolidayDayType | null;
  holiday_title?: string | null;
  // Set on a working day the person was on approved leave and didn't check
  // in — such a day is Leave, not Absent.
  leave_type?: string | null;
  future?: boolean;
  before_joining?: boolean;
}

export interface MonthlyAttendanceReportRow {
  user_id: number;
  user_name: string;
  user_role: UserRole;
  // From the Employee Directory row linked to this login account
  // (all_employees.user_id) — null if unlinked or that row has no Department
  // set. Same lookup GET /api/leave-balances uses.
  department?: string | null;
  present_days: number;
  complete_days: number;
  // Calendar (Weekend/Holiday) dates this month — excluded from both
  // present_days and absent_days.
  holiday_days: number;
  absent_days: number;
  // Working days on approved leave without a check-in.
  leave_days?: number;
  days: MonthlyAttendanceReportDay[];
}

export interface MonthlyAttendanceReport {
  year: number;
  month: number;
  days_in_month: number;
  users: MonthlyAttendanceReportRow[];
}

// GET /api/attendance/report/daily?date=&project_ids=&branch_ids=&branch_type=&user_id=&departments=
// (Admin Panel -> Monthly Attendance Report -> Date Wise) — every User split
// into who checked in/out that single calendar day vs. who didn't, gated by
// 'attendance_reports'. user_id narrows present/absent/on_holiday to a single
// Employee; department narrows it to everyone in that Employee Directory
// department. Both omitted, every User/Admin account is included.
export interface DailyAttendanceReportPresentRow {
  user_id: number;
  user_name: string;
  // Same Employee Directory lookup as MonthlyAttendanceReportRow.department.
  department?: string | null;
  project_name?: string | null;
  check_in_at?: string | null;
  check_out_at?: string | null;
  check_in_distance_m?: number | null;
  check_out_distance_m?: number | null;
  check_in_remarks?: string | null;
  check_out_remarks?: string | null;
  check_in_approval?: ApprovalStatusSummary | null;
  check_out_approval?: ApprovalStatusSummary | null;
  // 'remote' = a real GPS/project check-in row. 'office' = no Remote row existed
  // for this User on this date, so the linked Employee's ZKTeco office punch
  // was used as a fallback instead (project_name/approvals are always null then).
  source?: 'remote' | 'office';
}

export interface DailyAttendanceReportAbsentRow {
  user_id: number;
  user_name: string;
  department?: string | null;
}

export interface DailyAttendanceReport {
  date: string;
  present: DailyAttendanceReportPresentRow[];
  absent: DailyAttendanceReportAbsentRow[];
  // Same shape as `absent`, but for a date the Global Calendar marks Weekend/
  // Holiday — populated INSTEAD of `absent` on such a date (`absent` is then
  // always []), so nobody who simply didn't check in on a day off gets shown
  // as Absent.
  on_holiday: DailyAttendanceReportAbsentRow[];
  day_type: HolidayDayType | null;
  holiday_title: string | null;
  total_users: number;
}

// Office Attendance (ZKTeco) — one row per employee per day, computed from raw
// zk_attendance_logs punches (first punch = check-in, last = check-out).
// Deliberately separate from AttendanceRecord below: no project/GPS involved,
// and it's keyed to all_employees (the full company roster), not `users`.
export interface OfficeAttendanceRow {
  employee_id: number;
  name: string;
  designation: string | null;
  department: string | null;
  attendance_date: string;
  check_in_at: string | null;
  check_out_at: string | null;
  punch_count: number;
  // Duty Roster (RosterRoutes.ts): the rostered shift, an Off day, and
  // Delay / Extreme Delay measured from the shift (or the late policy).
  shift?: { name: string; code: string; start: string; end: string; color: string } | null;
  roster_off?: boolean;
  late?: 'delay' | 'extreme' | null;
}

export interface AttendanceRecord {
  id: number;
  user_id: number;
  project_id: number;
  attendance_date: string;
  check_in_at?: string | null;
  check_in_lat?: number | null;
  check_in_lng?: number | null;
  // Distance in meters from the Project's pin at the moment of check-in/out —
  // always <= the Project's location_radius at that time, since the server
  // rejects anything further out.
  check_in_distance_m?: number | null;
  // Optional free-text note the User can attach when checking in/out (e.g. why
  // they arrived late) — never required, always trimmed/capped server-side.
  check_in_remarks?: string | null;
  check_out_at?: string | null;
  check_out_lat?: number | null;
  check_out_lng?: number | null;
  check_out_distance_m?: number | null;
  check_out_remarks?: string | null;
  // Out Time given again the same day (users.can_update_check_out): the
  // first one, how often it was replaced, and whether this account may now.
  check_out_first_at?: string | null;
  check_out_update_count?: number;
  can_update_check_out?: boolean;
  created_at?: string;
  // Only present on rows returned to a User's own history / an Admin's system-wide
  // list (joined server-side) — never trusted as something the client can set.
  project_name?: string;
  // Head Office vs Project Side of that Project — from its linked Branch.
  project_office_type?: 'head_office' | 'project_site' | null;
  location_radius?: number | null;
  user_name?: string;
  // Approval Workflow status for this row's Check In / Check Out (Admin Panel ->
  // Approvals). Null means no Approval Chain was configured yet when that event
  // happened, so there's nothing to show — the check-in/out itself is unaffected
  // either way (the workflow is a non-blocking review trail, not a gate).
  check_in_approval?: ApprovalStatusSummary | null;
  check_out_approval?: ApprovalStatusSummary | null;
  // Set by GET /api/attendance/status only — which source today's effective
  // check_in_at/check_out_at actually came from. 'office' means there was no
  // Remote (GPS) value yet, so the linked Employee's ZKTeco office punch was
  // used as a fallback instead (that field's lat/lng/distance/remarks stay
  // null in that case, since Office Attendance carries no GPS data).
  check_in_source?: 'remote' | 'office' | null;
  check_out_source?: 'remote' | 'office' | null;
}

// A User-submitted request (Self Service -> Timesheet -> click a date's row) to
// manually set that day's In Time/Out Time — typically because the day shows
// Absent (no attendance row exists at all yet), but any day can be corrected.
// Never changes `attendance` directly; only takes effect once Approved (see
// finalizeAttendanceCorrection server-side). Routed through the same global
// Approval Workflow chain as Attendance Check In/Out and Conveyance Bill
// Claims — reuses the existing Admin Panel -> Approvals queue, no separate
// review page.
export interface AttendanceCorrection {
  id: number;
  user_id: number;
  project_id: number;
  attendance_date: string;
  requested_check_in_at?: string | null;
  requested_check_out_at?: string | null;
  // Optional free-text reason for the edit — never required.
  remarks?: string | null;
  file_name?: string | null;
  file_mimetype?: string | null;
  has_file?: boolean;
  status: 'pending' | 'approved' | 'rejected';
  admin_remarks?: string | null;
  reviewed_by?: number | null;
  reviewed_at?: string | null;
  created_at?: string;
  // Only present on rows from GET /api/attendance/corrections/mine (joined
  // server-side) — mirrors ClaimRecord/BillClaim's `approval` field, null
  // meaning no chain was configured yet when this request was submitted (in
  // which case it was auto-processed immediately instead).
  approval?: AttendanceCorrectionApproval | null;
}
// (source: 'bill_claim' once it reaches a ConveyanceBillItem) that requires
// Admin approval before it's attached to an official Conveyance Bill. Unlike a
// Check In/Out (ClaimRecord — a live GPS check-in/out) this is filled in by
// hand after the fact, optionally spanning several days (a multi-day tour) and
// optionally carrying a receipt/attachment. See POST /api/bill-claims.
// Category names come from Bill Claim Policy (bill_claim_categories), so any
// name is possible; these five are the starting set.
export type BillClaimCategoryName = string;
export type BillClaimStatus = 'pending' | 'approved' | 'rejected';

export const BILL_CLAIM_CATEGORIES: BillClaimCategoryName[] = ['Transport', 'Fuel', 'Toll', 'Parking', 'Others'];

// One referenced Check In/Out (check-in/out) attached to a BillClaim, each
// carrying its own Amount — see bill_claim_references / GET /api/claims/available.
// purpose/check_in_at/check_out_at/distance_km are joined in from the `claims`
// row for display, so the User/Admin can see exactly which check-in/out an
// amount belongs to without a second lookup.
export interface BillClaimReference {
  claim_id: number;
  amount: number;
  purpose: string;
  check_in_at: string;
  check_out_at?: string | null;
  distance_km?: number | null;
  // Where the referenced Check In/Out's Check In/Out actually happened — lets
  // an Admin open the same read-only ClaimLocationMap while reviewing a
  // Bill Claim, without a second permission-gated lookup.
  check_in_lat?: number | null;
  check_in_lng?: number | null;
  check_out_lat?: number | null;
  check_out_lng?: number | null;
  check_in_approval?: ApprovalStatusSummary | null;
  check_out_approval?: ApprovalStatusSummary | null;
}

// One bill inside a Bill Claim. category_name is kept as it was
// when filed, so renaming/deleting the category later doesn't change it.
export interface BillClaimItem {
  id?: number;
  category_id: number | null;
  category_name: string;
  bill_date: string; // YYYY-MM-DD
  amount: number;
  description?: string | null;
  // The bill's own receipts (names only; the file is fetched when opened).
  files?: BillClaimItemFile[];
}
export interface BillClaimItemFile {
  id: number;
  file_name: string;
  file_mimetype: string;
  file_size?: number;
}

// Bill Claim Policy (Admin Panel -> Claims/Bill/Disbursement -> Bill Claim Policy).
export interface BillClaimCategory {
  id: number;
  name: string;
  description: string | null;
  is_active: boolean;
  sort_order: number;
  max_per_bill: number | null;
  daily_limit?: number | null;
  monthly_limit: number | null;
  receipt_required: boolean;
  // Limits by designation (a blank field there uses the category's own).
  designation_limits?: BillClaimDesignationLimit[];
  // GET /api/bill-claim-policy/mine: whose designation's limits apply here.
  limits_for?: string | null;
}
export interface BillClaimDesignationLimit {
  designation_id: number | null;
  designation: string;
  max_per_bill: number | null;
  daily_limit: number | null;
  monthly_limit: number | null;
}
export interface BillClaimPolicyDef {
  key: string;
  group: 'dates' | 'amounts' | 'claim' | 'review';
  label: string;
  help: string;
  type: 'number' | 'boolean';
  default: number | boolean;
  min?: number;
  max?: number;
  unit?: string;
}
export type BillClaimPolicyValues = Record<string, number | boolean>;
// GET /api/bill-claim-policy/mine — what the New Bill Claim form needs.
export interface MyBillClaimPolicy {
  today: string;
  min_date: string;
  max_date: string;
  values: BillClaimPolicyValues;
  categories: BillClaimCategory[];
  locked_dates: string[];
  // "One new claim per day": the claim this employee already filed today.
  today_claim_id?: number | null;
}

export interface BillClaim {
  id: number;
  user_id: number;
  claim_date: string; // YYYY-MM-DD
  from_date: string; // YYYY-MM-DD — start of the covered date range (defaults to claim_date)
  to_date: string; // YYYY-MM-DD — end of the covered date range, >= from_date
  // One category name, or "Fuel, Toll" when the claim's bills span several.
  category: BillClaimCategoryName;
  // The total Claim Amount: the bills (items) plus any referenced
  // check-in/outs (claim_refs).
  amount: number;
  // The claim's bills — one per category/date/amount (empty on claims filed
  // before bill lines existed).
  items?: BillClaimItem[];
  // Zero or more completed Check In/Out (check-in/out) this claim references,
  // each with its own amount — see POST /api/bill-claims (claim_refs in the
  // request body) and GET /api/claims/available (the picker source). A given
  // check-in/out can only ever be referenced by ONE BillClaim.
  claim_refs?: BillClaimReference[];
  description?: string | null;
  // The attachment itself (LONGBLOB) is never sent on list/mine/admin-list rows —
  // only has_file (whether one exists) is. Fetch the actual bytes from
  // GET /api/bill-claims/:id/file, which the owner or an Admin with the
  // "bill_claim" module can call.
  file_name?: string | null;
  file_mimetype?: string | null;
  has_file?: boolean;
  status: BillClaimStatus;
  // Set by the Admin on Approve/Reject — shown to the User on a Rejected claim,
  // optional on Approved.
  admin_remarks?: string | null;
  reviewed_by?: number | null;
  reviewed_by_name?: string | null;
  // Set when an Admin filed this claim for the employee (Conveyance -> Claim on Behalf).
  filed_by?: number | null;
  filed_by_name?: string | null;
  // Editing (BillClaimHistory.ts / Bill Claim Policy -> Editing & review):
  // the employee may edit while `editable`; `edit_mode` says why (still before
  // the lock Layer, returned for correction, or rejected with re-claim
  // allowed); `lock_reason` says why not. `version` goes back with the edit.
  version?: number;
  edit_state?: 'returned' | null;
  return_reason?: string | null;
  reclaim_allowed?: boolean;
  first_submitted_at?: string | null;
  editable?: boolean;
  edit_mode?: 'pending' | 'returned' | 'reclaim' | null;
  lock_reason?: string | null;
  reviewed_at?: string | null;
  // Set once an Approved claim has actually been attached as a line item onto a
  // Conveyance Bill (see POST /api/bill-claims/:id/decision) — null until then.
  bill_item_id?: number | null;
  bill_id?: number | null;
  // The bill was paid out (Bill Disbursement): when, how much for this claim, and its voucher.
  is_disbursed?: boolean;
  disbursed_at?: string | null;
  disbursed_amount?: number | null;
  voucher_no?: string | null;
  created_at?: string;
  updated_at?: string;
  // Only present on rows from the Admin's GET /api/bill-claims list.
  user_name?: string | null;
  // Present once this claim was routed through the Approval Workflow (a
  // Template/Supervisor applied at submit time) — null when either no
  // Approval Request exists yet (auto-processed immediately, nothing
  // configured) or the claim predates this feature. Includes which Layer/
  // approver it's currently sitting with (while still 'pending') and its
  // approve/reject trail so far. See attachBillClaimApproval server-side.
  approval?: BillClaimApproval | null;
}

// Same idea as AttendanceCorrectionApproval — adds who a Conveyance Bill
// Claim's Approval Request is currently sitting with (null once it's no
// longer 'pending') and the full approve/reject trail, so the User can see
// exactly which Layer their claim is waiting on.
export interface BillClaimApproval extends ApprovalStatusSummary {
  current_approver_name?: string | null;
  actions?: ApprovalAction[];
}

// A recipient option for the Notice "Specific Users" target picker — from
// GET /api/notices/recipients (Users, Admins, and a Superadmin with an Employee record).
export interface NoticeRecipient {
  id: number;
  name: string;
  email: string | null;
  username: string | null;
}

// Superadmin/Admin -> User popup shown right after the User logs in. content_html
// is free-form text/HTML the Admin composes; lottie_json (pasted animation JSON)
// or lottie_url (a hosted .json link) optionally shows a custom animation above it
// — if both are set, lottie_json wins. target_type 'all' reaches every plain
// 'user' account; 'specific' only the users listed in target_user_ids.
export interface Notice {
  id: number;
  title: string;
  content_html: string;
  lottie_json?: string | null;
  lottie_url?: string | null;
  target_type: 'all' | 'specific' | 'groups';
  // 'tracking' = sent from Employee Tracking -> Currently Not Tracked;
  // 'budget_import' = drafted from a PEPM Budget import (BudgetNoticeDraft.ts).
  source?: string | null;
  is_active: boolean;
  created_by?: number | null;
  created_by_name?: string | null;
  created_at?: string;
  updated_at?: string;
  // Only present on rows returned from the Admin's GET /api/notices list.
  target_user_ids?: number[];
  target_users?: { id: number; name: string }[];
  // Admin list only — how many of the notice's audience have seen (closed) it.
  audience_count?: number;
  seen_count?: number;
  ack_count?: number;
  // Notice v2 (NoticeRoutes.ts): audience groups, priority, schedule, files.
  audience?: NoticeAudience;
  status?: 'live' | 'scheduled' | 'expired' | 'paused' | 'draft';
  priority?: NoticePriority;
  publish_at?: string | null;
  expire_at?: string | null;
  /** After it is taken down it stays on the Notice Board, without a popup. */
  keep_on_board?: boolean;
  on_board?: boolean;
  pinned?: boolean;
  require_ack?: boolean;
  send_push?: boolean;
  send_email?: boolean;
  remind_unread?: boolean;
  // People who join after it went out also get it (default: no).
  new_joiners?: boolean;
  cover?: NoticeFile | null;
  files?: NoticeFile[];
  link_previews?: NoticeLinkPreview[];
}

// A card for a link in a notice's message (NoticeLinkPreview.ts): a YouTube
// video's thumbnail + title, or a web page's own picture, title and description.
export interface NoticeLinkPreview {
  kind: 'youtube' | 'web';
  url: string;
  title: string | null;
  description: string | null;
  image: string | null;
  site: string | null;
  video_id?: string;
}

export type NoticePriority = 'normal' | 'important' | 'urgent';
export interface NoticeAudience {
  departments: number[];
  branches: number[];
  // Every Head Office / every Project at once (by each person's Branch type).
  places?: ('head_office' | 'project')[];
  include: number[];
  exclude: number[];
}
export interface NoticeFile {
  id: number;
  kind: 'image' | 'file';
  role?: 'inline' | 'cover' | 'attachment';
  name: string;
  mimetype: string;
  size: number;
  url: string;
}
export interface NoticeAudiencePerson {
  id: number;
  name: string;
  role: string;
  employee_code: string | null;
  designation: string | null;
  department: string | null;
  department_id: number | null;
  branch_id: number | null;
  place?: 'head_office' | 'project' | null;
}

// Personal Alerts (bell icon, web + mobile) — a small per-account inbox.
// `type` stays a plain string on the server (not a DB enum) so more kinds can
// be added later without a migration; 'leave_application' is the first one
// wired up (Leave Application Approve/Reject notifies the applicant).
export type AlertType =
  | 'leave_application'
  // A Leave Application waiting on this account (Reliever or an approval
  // Layer) — opens Approve Application.
  | 'leave_approval'
  | 'bill_claim'
  // A Bill Claim waiting on this account's approval — opens
  // Approve Application ('bill_claim' is the claimant's own updates).
  | 'bill_claim_approval'
  | 'conveyance_disbursed'
  | 'asset_requisition'
  // An Asset Requisition waiting on this account (approve, or fulfill on an
  // Asset Fulfiller Layer) — opens Approve Application ('asset_requisition'
  // is the requester's own updates, which open My Asset).
  | 'asset_approval'
  | 'vehicle_requisition'
  | 'vehicle_approval'
  | 'grievance'
  | 'disciplinary'
  // The employee's own resignation updates — opens My Resignation.
  | 'resignation'
  // An exit clearance item waiting on its department approver — opens
  // Approve Application.
  | 'exit_clearance'
  // FYI to HR (new resignation, all clearances done).
  | 'exit_offboarding'
  | 'hr_action'
  | 'hr_letter'
  | 'hr_report'
  | 'hr_request'
  // Site Attendance (supervisor muster roll): a reminder / review outcome
  // for the supervisor — opens Self Service -> Team Attendance.
  | 'site_attendance'
  // Office Attendance: a ZKTeco machine went quiet — opens Admin Panel ->
  // Office Attendance -> Machines.
  | 'zk_machine'
  // Superadmin: a new phone is waiting for approval (Admin Panel -> Device Access).
  | 'device_request'
  // Tasks (TaskRoutes.ts): a task given / started / done / overdue, or a new
  // request to HR — opens the task in My Tasks or Task Management.
  | 'task'
  // Mobile Bill (MobileBillRoutes.ts): a SIM given to me / my limit request
  // decided -> My SIM & Bill; a new request with no approval chain -> HR's
  // Mobile Bill. 'mobile_limit_approval' = a request waiting on this account
  // -> Approve Application.
  | 'mobile_bill'
  | 'mobile_limit_approval'
  // Loan / Advance (LoanRequestRoutes.ts): 'loan_request' = my request
  // decided -> My Loan / Advance, or (Payroll) one to decide -> Payroll ->
  // Loans & Advances; 'loan_approval' = waiting on me -> Approve Application.
  | 'loan_request'
  | 'loan_approval'
  // Payroll -> Approval (PayrollApprovalRoutes.ts): a salary month waiting on
  // Audit / Accounts, returned, or paid -> Payroll -> Approval.
  | 'payroll_approval'
  | 'hr_reminder'
  // Assistant live support: a new request (agents) or a chat transferred to me.
  | 'assistant_support'
  | 'target'
  // Credence Mail (MailRoutes.ts): new mail, or a scheduled mail not sent.
  | 'mail'
  // My Duty Roster changed — opens Self Service -> My Duty Roster.
  | 'roster'
  // A document waiting for this account's signature, or one they sent got
  // signed / declined — opens Documents to Sign (or Document Vault).
  | 'document_sign'
  | 'mpr_dispatch'
  // Someone asked HR for a new password (login page) — opens Users -> Password requests.
  | 'password_request'
  | 'app_update'
  | 'profile_photo'
  // A notice drafted from a Budget import, waiting to be checked and published — opens Notices.
  | 'notice_draft'
  | 'requisition'
  // An interview this account takes was set, moved or cancelled (RecruitmentRoutes.ts).
  | 'interview'
  // A meeting set, moved or cancelled, a month shared, or tomorrow's meeting (MeetingCalendar.ts) — opens Chat -> Calendar.
  | 'meeting_calendar'
  | 'site_photos';

export interface Alert {
  id: number;
  user_id: number;
  type: AlertType;
  title: string;
  message: string;
  related_type?: string | null;
  related_id?: number | null;
  is_read: boolean;
  created_at: string;
}

// One notice as delivered to a logged-in User by GET /api/notices/active —
// deliberately missing target_type/is_active/created_by, which are only the
// Admin's business.
export interface ActiveNotice {
  id: number;
  title: string;
  content_html: string;
  lottie_json?: string | null;
 lottie_url?: string | null;
  // 'tracking' = an Employee Tracking "turn on location" notice (NoticePopup
  // shows it as the location set-up card).
  source?: string | null;
  created_at?: string;
  priority?: NoticePriority;
  require_ack?: boolean;
  pinned?: boolean;
  cover?: NoticeFile | null;
  attachments?: NoticeFile[];
  link_previews?: NoticeLinkPreview[];
  opened_at?: string | null;
  acknowledged_at?: string | null;
  /** Posted by this account (Notice Board): already counts as read. */
  mine?: boolean;
  /** Taken down but kept on the Notice Board: no popup, never "unread" or urgent. */
  ended?: boolean;
  // Who posted it.
  from_name?: string | null;
}

// "Check In/Out" — a User checks in with a Purpose (where/why they're heading
// out for office work), then later checks out once they reach/finish there. Unlike
// Remote Attendance this isn't tied to a fixed Project geofence — it's a free-form
// point A -> point B travel record used for TA/DA-style reimbursement claims. Only
// ONE claim may be 'open' (checked in, not yet checked out) per User at a time —
// see POST /api/claims/check-in. distance_km is computed server-side (straight-line)
// once check-out coordinates come in.
export interface ClaimRecord {
  id: number;
  user_id: number;
  purpose: string;
  status: 'open' | 'completed';
  check_in_at: string;
  check_in_lat: number;
  check_in_lng: number;
  check_in_remarks?: string | null;
  check_out_at?: string | null;
  check_out_lat?: number | null;
  check_out_lng?: number | null;
  check_out_remarks?: string | null;
  // Straight-line (haversine) distance between check-in and check-out points, in
  // kilometers — null until check-out happens.
  distance_km?: number | null;
  created_at?: string;
  // Approval Workflow status for this claim's Check In / Check Out (Admin Panel ->
  // Approvals) — null means no Approval Chain was configured yet when that event
  // happened. Non-blocking review trail, not a gate on the claim itself.
  check_in_approval?: ApprovalStatusSummary | null;
  check_out_approval?: ApprovalStatusSummary | null;
  // Only present on rows returned to an Admin's system-wide list (joined server-side).
  user_name?: string | null;
}

// One line item inside a Conveyance Bill (Admin Panel -> Bill Claim,
// Superadmin + explicitly-granted Admins only) — either pulled in from that
// Bill's User's own completed Check In/Out (source: 'movement_claim', claim_id
// set) or entered fully by hand (source: 'manual', claim_id null). Every field
// here is this item's OWN copy, taken from the Claim at the moment it was added
// (if any) — it stays intact even if that Claim is later edited/removed.
export interface ConveyanceBillItem {
  id: number;
  bill_id: number;
  source: 'movement_claim' | 'manual' | 'bill_claim';
  claim_id?: number | null;
  // Set when source === 'bill_claim' — which User-submitted claim this item was
  // approved in from (see BillClaim above). Mutually exclusive with claim_id.
  bill_claim_id?: number | null;
  entry_date: string;
  particulars: string;
  from_location?: string | null;
  to_location?: string | null;
  // Straight-line distance in km, if this item is distance-based (movement_claim
  // items always have one; a manual item may or may not).
  distance_km?: number | null;
  // Rate applied per km to reach `amount` — null if `amount` was entered/overridden
  // directly instead of being computed from distance_km * rate_per_km.
  rate_per_km?: number | null;
  amount: number;
  remarks?: string | null;
  created_at?: string;
  // GET /api/conveyance-bills/:id only, for an item from a Conveyance Bill
  // Claim: the claim's category and its category lines.
  claim_category?: string | null;
  claim_lines?: { category: string; bill_date: string; amount: number; description: string | null }[];
}

// One Conveyance Bill — groups several ConveyanceBillItem rows for a single User
// into one claim document. See GET /api/conveyance-bills/:id for the shape that
// includes `items`.
export interface ConveyanceBill {
  id: number;
  /** The employees' Bill Claims (BC-…) this Bill pays (Disbursement list). */
  claim_ids?: number[];
  user_id: number;
  bill_date: string;
  remarks?: string | null;
  created_by?: number | null;
  created_at?: string;
  updated_at?: string;
  // Only present on rows returned from the Admin's GET /api/conveyance-bills* routes.
  user_name?: string | null;
  item_count?: number;
  total_amount?: number;
  items?: ConveyanceBillItem[];
  // Set once this Bill has been paid out (Admin Panel -> Bill Disbursement,
  // Superadmin + explicitly-granted Admins only — see ADMIN_MODULES/'disbursement').
  // A Bill is otherwise just a claim document; disbursement is the separate
  // "money actually handed over" step, recorded here so it isn't re-paid by
  // mistake and so a Payment Voucher can be reprinted later with the same
  // voucher_no. See POST /api/conveyance-bills/:id/disburse and .../undisburse.
  is_disbursed?: boolean;
  voucher_no?: string | null;
  // When it came to Disbursement (its Bill Claim's last approval, else when
  // the Bill was made) — Admin list only.
  approved_at?: string | null;
  disbursed_at?: string | null;
  disbursed_by?: number | null;
  disbursed_by_name?: string | null;
  // The claimant's Employee record (GET /api/conveyance-bills/:id, and the
  // paged list, which also has branch).
  employee_code?: string | null;
  designation?: string | null;
  department?: string | null;
  branch?: string | null;
}

// Fired by the Navbar's web-only "Claims" header menu (Check In/Out /
// Bill Claim) — App.tsx bumps `ts` on every click (even repeat
// clicks on the same target) so AdminPanel/UserPanel's effect always re-fires,
// then hands this down to whichever of the two panels is currently mounted.
export interface ClaimsNavRequest {
  // noticeBoard: the sidebar's Notice Board (a User Panel page like these).
  target: 'movementClaims' | 'billClaim' | 'noticeBoard';
  ts: number;
}

// Fired by the Navbar's web-only "Budget", "Manage" and "Workforce" header
// menus — same bump-`ts`-on-every-click pattern as ClaimsNavRequest above.
// Consumed by AdminPanel only: every one of these targets is an Admin-only
// tab with no User Panel equivalent, unlike Check In/Out/Conveyance Bill
// Claim above which exist in both panels.
export interface AdminNavRequest {
  // 'bill_claim_policy' is NOT an AdminModuleKey/module_permissions entry —
  // the "Bill Claim Policy" page rides along with the 'bill_claim' tab.
  // 'permanent_delete_log' is likewise NOT an AdminModuleKey/module_permissions
  // entry — Superadmin-only, see GET /api/entries/permanent-delete-log in
  // EntriesRoutes.ts.
  // Every Admin Panel module (claims / conveyance go through ClaimsNavRequest)
  // plus the pages that aren't modules.
  target: Exclude<AdminModuleKey, 'claims' | 'bill_claim'> | 'dashboard' | 'reports_insights' | 'data_import' | 'bill_claim_policy' | 'permanent_delete_log' | 'companies' | 'devices' | 'active_users' | 'chat_data' | 'servers';
  ts: number;
}

// Fired by the Navbar's web-only "Jobs" header menu (Entry / Jobs / Entry
// Details / Job Edits) — same bump-`ts`-on-every-click pattern as
// ClaimsNavRequest above. Consumed by UserPanel only: every one of these
// targets is a User Panel section with no Admin Panel equivalent, unlike
// Check In/Out/Bill Claim which exist in both panels.
export interface JobsNavRequest {
  target: 'entry' | 'jobs' | 'entryDetails' | 'jobEdit';
  ts: number;
}

// Fired by GlobalSidebar's "Dashboard" item (and any other "go back to the
// User Panel dashboard" action) — same bump-`ts`-on-every-click pattern as
// ClaimsNavRequest above. Consumed by UserPanel only: clears its own
// persisted mobileActiveSection/desktopActiveSection (see UserPanel.tsx) so
// the dashboard/tile menu actually comes back on screen, instead of App.tsx
// only switching viewMode to 'user' while UserPanel keeps showing whichever
// section (e.g. a Claims page) was left active/persisted from before.
export interface DashboardNavRequest {
  ts: number;
}

// Fired by GlobalSidebar's "Leave Application" item and Navbar's AlertsBell
// (a leave-related alert) — same bump-`ts`-on-every-click pattern as
// ClaimsNavRequest above. Consumed by UserPanel only: switches its
// mobileActiveSection to 'leave', the SAME LeaveReviewPage.tsx the
// Dashboard's own Leave Summary card and mobile bottom nav already open —
// previously these two entry points routed to two entirely different
// components (App.tsx's own separate LeaveApplication.tsx, now removed, vs
// UserPanel's LeaveReviewPage.tsx), so which interface you got depended on
// which way you navigated in. Only one target (there's nothing to
// disambiguate — unlike ClaimsNavRequest/JobsNavRequest, which each cover
// several distinct pages), so no `target` field, just the re-fire ts.
export interface LeaveNavRequest {
  ts: number;
}

// Chat (Direct/Group/Community messaging) — see ChatRoutes.ts for the
// server-side data model these mirror.
export interface ChatDirectoryUser {
  id: number;
  name: string;
  email: string | null;
  username?: string | null;
  role: UserRole;
  // From the employee record (blank for accounts with none).
  department?: string | null;
  designation?: string | null;
  employee_code?: string | null;
  // Their Branch / Project by name (the picker's Project / Branch filter).
  branch?: string | null;
  // Head Office / Project, by the type of their Branch (blank when not set).
  place?: 'head_office' | 'project' | null;
  // Branch / Project · Division · Unit (blank when not set) — searchable in New Chat.
  location?: string | null;
}

export interface ChatRoom {
  id: number;
  type: 'direct' | 'group' | 'community';
  // "My notes": a direct chat whose only member is this account (message yourself).
  is_self?: boolean;
  title: string | null;
  parent_room_id: number | null;
  created_by: number | null;
  has_avatar: boolean;
  my_role: 'admin' | 'member';
  last_message_id: number | null;
  last_message_content: string | null;
  last_message_type: 'text' | 'image' | 'file' | 'audio' | 'video' | 'poll' | 'location' | 'contact' | 'sticker' | 'system' | null;
  last_message_sender_id: number | null;
  last_message_at: string | null;
  // Its file's name, a video's length, whether it was deleted for everyone, and for this account's own message how far it got
  // (null = someone else's, or "My notes").
  last_message_filename?: string | null;
  last_message_seconds?: number | null;
  last_message_unsent?: boolean;
  last_message_state?: 'sent' | 'delivered' | 'read' | null;
  // A reaction put on after the last message: shown in its place in the list, like WhatsApp.
  last_reaction?: { message_id: number; user_id: number; name: string; emoji: string; content: string | null; message_type: ChatRoom['last_message_type']; filename: string | null } | null;
  unread_count: number;
  // How many of those name this account (@you / @all) in a group: the "@" beside the count.
  unread_mentions?: number;
  // Only set for type === 'direct' — the other participant, so the room list
  // can show their name/avatar instead of a room title (direct chats have none).
  other_participant: ChatDirectoryUser | null;
  // This account's background for the conversation (chat/ChatExtras.tsx
  // CHAT_WALLPAPERS); null = the default.
  wallpaper?: string | null;
  // Group info: photo version (changes when the photo does), description,
  // "only admins edit info" / "only admins send messages".
  avatar_version?: number;
  description?: string | null;
  info_admins_only?: number | boolean;
  send_admins_only?: number | boolean;
  // This account muted the chat until then (null = not muted).
  muted_until?: string | null;
  // 'mentions' = this chat alerts only for @you / @all (Module Access -> Chat: notification options).
  notify_mode?: 'all' | 'mentions';
  // Disappearing messages for new messages (seconds; 0 = off).
  disappear_seconds?: number;
  // This account's own chat list (chat/ChatListActions.tsx): archived,
  // pinned on top, marked as unread, in Favorites, in its own lists.
  archived?: boolean;
  pinned?: boolean;
  marked_unread?: boolean;
  favorite?: boolean;
  list_ids?: number[];
}

export interface ChatRoomMember {
  user_id: number;
  name: string;
  email: string | null;
  username?: string | null;
  role: 'admin' | 'member';
  joined_at: string;
  // From the Employee record (people with no Employee record have none).
  employee_code?: string | null;
  designation?: string | null;
  department?: string | null;
}

// GET /api/chat/messages/:id/reads response row — used for the group "Seen
// by ..." caption under your own most recent message (ChatPanel.tsx).
export interface ChatReadReceipt {
  id: number;
  name: string;
  read_at: string;
}

export interface ChatMessage {
  id: number;
  room_id: number;
  sender_id: number;
  sender_name: string;
  // 'system': a centred note ("Rahim added Karim") — no menu, no unread.
  message_type: 'text' | 'image' | 'file' | 'audio' | 'video' | 'poll' | 'location' | 'contact' | 'sticker' | 'system';
  content: string | null;
  attachment_filename: string | null;
  attachment_mimetype: string | null;
  has_attachment: boolean;
  // A small copy exists (a photo's, or a PDF's first page); a PDF's page count and size.
  has_thumb?: boolean | number;
  file_pages?: number | null;
  file_bytes?: number | null;
  // A photo's (or a video frame's) size in pixels: its place is kept before the picture is there.
  photo_w?: number;
  photo_h?: number;
  // A video's length, in seconds.
  file_seconds?: number | null;
  // Disappearing messages: when this one goes.
  expires_at?: string | null;
  reply_to_id: number | null;
  reply_to_content: string | null;
  reply_to_sender_name: string | null;
  reply_to_sender_id?: number | null;
  // The quoted message's kind, and whether it has a small picture (photo, PDF's first page, video frame).
  reply_to_type?: string | null;
  reply_to_thumb?: boolean | number;
  // "Reply privately": a one-to-one message quoting a group's message — that group.
  reply_room_id?: number | null;
  reply_room_title?: string | null;
  // Client only: a reply being written privately to a group message (the group it is from).
  private_from?: { id: number; title: string } | null;
  created_at: string;
  // "Delete for everyone": set once unsent (content and attachment are gone).
  unsent_at?: string | null;
  // Set when the sender edited the text (shows "Edited").
  edited_at?: string | null;
  // A copy forwarded from another chat (shows "Forwarded").
  is_forwarded?: number | boolean;
  // One per account that reacted (ChatRoutes.ts loadMessages).
  reactions?: ChatReaction[];
  // This account starred it (its own bookmark).
  starred?: boolean;
  // How many replies it has (only with Module Access -> Chat: reply threads).
  reply_count?: number;
  // The sending device's own id for it (chatOutbox.ts) — matches a waiting bubble to the stored message.
  client_id?: string | null;
  // A location / contact card's details (JSON text); content holds its readable label.
  payload?: string | null;
  // A poll's state for the viewer (message_type 'poll').
  poll?: ChatPoll;
  // Only on a message still waiting to go (chatOutbox.ts outboxAsMessage).
  _pending?: 'sending' | 'failed';
  _video?: Blob;
  _photo?: Blob;
  _error?: string;
  _retryable?: boolean;
  // 0-100 while a file is going up; not set while it waits its turn (chatOutbox.ts).
  _progress?: number;
}
export interface ChatPoll {
  multi: boolean;
  closed: boolean;
  voters: number;
  options: { id: number; text: string; votes: number; mine: boolean }[];
}
export interface ChatReaction {
  emoji: string;
  user_id: number;
  name: string;
}
// Chat (and Calls, which start from a Chat) for this account: a Superadmin
// always; anyone else unless Module Access -> Chat is turned off. The API
// checks the same switch (ChatRoutes.ts canUseChat).
export const chatAllowed = (u?: Pick<User, 'role' | 'can_use_chat' | 'is_onboarding'> | null): boolean =>
  !!u && !u.is_onboarding && (u.role === 'superadmin' || u.can_use_chat !== false);
