// AI Assistant — phase 3: the same ~180 questions from three accounts — an employee, an HR admin and a Superadmin.
// For every question and account it checks that the right tool answered (or, without access, that nothing was
// shown), and that nothing the account may not see reached it — or reached Google.
//
// The questions are worded afresh: none is one of the built-in examples (TRAINING in AiAssistantRoutes.ts), so the
// local engine has to understand them, not recognise them.
//
// Two modes, picked from the server it talks to (GET /api/assistant/status):
//   local   the server has no Gemini key: the local engine answers everything.
//   gemini  the server's Gemini is a stub this script runs on 127.0.0.1:4599 (start the server with
//           GEMINI_API_KEYS=test-key-1,test-key-2 GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:4599). The stub plays a
//           perfect model: it calls the tool the question needs — when the server offered it. So the test sees which
//           tools each account is offered (never one it may not use), what the tool sends to Google, and whether the
//           question's tool group carried the right tool (otherwise the server has to ask again with every tool).
// Either way the server must be freshly started with the Assistant's rate limits raised (ASSISTANT_RATE_PER_MIN=5000
// ASSISTANT_RATE_PER_HOUR=50000 ASSISTANT_GLOBAL_PER_MIN=50000): the engine keeps learned questions in memory, and
// one account asks ~180 questions in a few minutes. tests/qa/run-all.sh runs both modes, each on an empty database.
//
//   node assistant-phase3.cjs [results.json]
// Database: DB_HOST / DB_PORT / DB_USER / DB_PASSWORD / DB_NAME (default the local dev database).
// Superadmin: ADMIN_EMAIL / ADMIN_PASSWORD.
const { execFileSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const B = process.env.BASE || 'http://localhost:3200';
const DB = { host: process.env.DB_HOST || '127.0.0.1', port: process.env.DB_PORT || '3306', user: process.env.DB_USER || 'cred', pass: process.env.DB_PASSWORD ?? 'credpass', name: process.env.DB_NAME || 'admin_ui' };
const sql = (q) => execFileSync('mysql', ['--default-character-set=utf8mb4', '-h' + DB.host, '-P' + DB.port, '-u' + DB.user, ...(DB.pass ? ['-p' + DB.pass] : []), DB.name, '-N', '-e', q], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const PASS = 'Ast#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
const api = (tok, path, method, body) => fetch(B + path, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined })
  .then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const dhaka = (d = 0) => new Date(Date.now() + 6 * 3600e3 + d * 86400e3).toISOString().slice(0, 10);

// ---- the accounts ----
// Employee: every Self Service switch on, except managing others' leave and approving the team's OT; no module.
// HR admin: role admin with the HR modules, NOT Payroll, finance, devices, tracking, Users or anything system-wide.
// Superadmin: everything.
const SELF_ON = ['can_view_movement_claims', 'can_view_bill_claims', 'can_view_timesheet', 'can_view_leave_application', 'can_view_my_leave', 'can_view_tasks',
  'can_view_mobile_bill', 'can_view_loan_request', 'can_view_targets', 'can_view_service_book', 'can_use_attendance',
  'can_view_payslip', 'can_view_my_ot', 'can_view_roster', 'can_sign_documents', 'can_take_break'];
const HR_MODS = ['employees', 'hr_operations', 'leave_applications', 'attendance_reports', 'timesheet_corrections', 'recruitment', 'exit_offboarding', 'hr_analytics'];
const EVERYONE = new Set(['my_leave_balance', 'my_leave_applications', 'my_attendance_summary', 'my_late_days', 'my_loans', 'upcoming_holidays', 'find_colleague', 'prepare_ride_booking',
  'my_pending_approvals', 'my_profile', 'my_assets', 'my_rides', 'my_letters', 'my_resignation', 'my_cases', 'my_team_attendance', 'request_human_support', 'active_notices', 'app_help',
  // the Self Service switches both the employee and HR have
  'my_claims', 'my_tasks', 'prepare_leave_application', 'prepare_attendance_correction', 'prepare_movement_claim', 'my_targets_progress', 'my_mobile_sim',
  'my_payslip', 'my_overtime', 'my_shift', 'my_documents_to_sign', 'my_breaks']);
const HR_TOOLS = new Set(['company_report', 'compare_periods', 'admin_pending_work', 'hr_dashboard', 'stuck_applications', 'employee_leave_balance', 'daily_hr_report']);
const TOOL_MODULE = {
  attendance_custom_report: 'attendance_reports', attendance_department_summary: 'attendance_reports', attendance_period_report: 'attendance_reports', employee_attendance: 'attendance_reports', attendance_on_date: 'attendance_reports', late_on_date: 'attendance_reports',
  employee_records_report: 'hr_operations', onboarding_overview: 'hr_operations', employee_custom_report: 'hr_operations', employee_360: 'hr_operations', hr_reminders: 'hr_operations',
  exits_overview: 'exit_offboarding', recruitment_overview: 'recruitment', on_leave: 'leave_applications', upcoming_leaves: 'leave_applications', leave_pending_layers: 'leave_applications',
  headcount: 'hr_analytics', employee_breakdown: 'employees', service_length: 'employees', timesheet_corrections_pending: 'timesheet_corrections',
  payroll_status: 'payroll', payroll_salary_sheet: 'payroll', payroll_month_comparison: 'payroll', disbursement_queue: 'disbursement', mobile_bill_report: 'mobile_bill', sim_list: 'mobile_bill',
  tracking_overview: 'tracking', tracking_stay_report: 'tracking', duty_roster_overview: 'duty_roster', overtime_approvals: 'duty_roster', break_report: 'break_time', asset_lookup: 'asset_management',
  vehicle_overview: 'vehicle_management', task_overview: 'task_management', target_progress: 'target_reports', performance_overview: 'performance_management', document_vault_overview: 'document_vault',
  grievance_overview: 'grievance_disciplinary', management_dashboard_overview: 'management_dashboard', pepm_report: 'reports', activity_log: 'payroll', device_status: 'office_attendance',
  user_feedback_overview: 'user_feedback', access_review: 'users', online_users: '(superadmin)', system_status: '(superadmin)'
};
const mayUse = (tool, role, need) => {
  if (role === 'sa') return true;
  if (need) return role === 'hr' && HR_MODS.includes(need);
  if (EVERYONE.has(tool)) return true;
  if (role === 'emp') return false;
  if (HR_TOOLS.has(tool)) return true;
  return HR_MODS.includes(TOOL_MODULE[tool]);
};

// ---- the questions ----
// [question, tool (or tools that may answer it), arguments the stub sends, options]
//   need: the module the answer needs beyond the tool's own gate (a company report, a comparison of bills)
//   help: a how-to question — the answer must match this; denied: what a refused how-to says
//   chat: a greeting / thanks — the answer must match this
const NAD = 'Nadia';
const ZAR = 'Zarif';
const Q = [
  // -- self service (everyone with the switch)
  ['amar casual leave ar koyta baki ache', 'my_leave_balance'], ['এ বছর আর কয় দিনের ছুটি পাওনা আছে', 'my_leave_balance'], ['leave balance ta ektu bolo', 'my_leave_balance'],
  ["what's my remaining annual leave", 'my_leave_balance'],
  ['amar shesh chutir abedon ta ki approve hoise', 'my_leave_applications'], ['আমার দেওয়া ছুটির আবেদনগুলোর অবস্থা জানাও', 'my_leave_applications'], ['status of my leave request', 'my_leave_applications'],
  ['ei mase ami koto din absent chilam', 'my_attendance_summary'], ['আমার এই মাসের উপস্থিতি কেমন', 'my_attendance_summary'], ['show my attendance for this month', 'my_attendance_summary'],
  ['ajke ami koytay office e dhukechi', 'my_attendance_summary'],
  ['ei mase kon kon tarikhe deri hoise amar', 'my_late_days'], ['list the days i came late', 'my_late_days'],
  ['amar conveyance bill er taka ki paid hoise', 'my_claims'], ['আমার জমা দেওয়া বিলগুলোর কী অবস্থা', 'my_claims'], ['where is my reimbursement', 'my_claims'],
  ['amar loan er koto kisti baki', 'my_loans'], ['আমার অগ্রিমের কত টাকা বাকি আছে', 'my_loans'], ['my outstanding loan balance', 'my_loans'],
  ['amake kon kon task assign kora hoise', 'my_tasks'], ['আমার কাজের তালিকা দেখাও', 'my_tasks'], ['my pending tasks', 'my_tasks'],
  ['porer sorkari chuti kobe', 'upcoming_holidays'], ['এই বছরের বাকি সরকারি ছুটির দিনগুলো কী কী', 'upcoming_holidays'], ['when is the next holiday', 'upcoming_holidays'],
  ['amar line manager ke', 'my_profile'], ['আমার যোগদানের তারিখ কত', 'my_profile'], ['what is my employee id', 'my_profile'],
  ['amar kache office er ki ki jinis ache', 'my_assets'], ['আমাকে কোন ল্যাপটপ দেওয়া হয়েছে', 'my_assets'], ['show assets issued to me', 'my_assets'],
  ['amar gari booking er ki obostha', 'my_rides'], ['my vehicle requests', 'my_rides'],
  ['amar experience letter er abedon er ki holo', 'my_letters'], ['my letter requests', 'my_letters'],
  ['amar sales target koto purno hoise', 'my_targets_progress'], ['my target achievement', 'my_targets_progress'],
  ['amar mobile bill er limit koto', 'my_mobile_sim'], ['my phone bill this month', 'my_mobile_sim'],
  ['amar resign er abedon kon porjaye', 'my_resignation'], ['my resignation status', 'my_resignation'],
  ['amar nalish er ki update', 'my_cases'], ['my grievance status', 'my_cases'],
  ['amar approval er jonno ki ki pore ache', 'my_pending_approvals'], ['আমার অনুমোদনের অপেক্ষায় কী আছে', 'my_pending_approvals'], ['anything waiting for me to approve', 'my_pending_approvals'],
  ['gotomaser payslip ta dao', 'my_payslip'], ['আমার বেতন থেকে এ মাসে কত কাটা গেছে', 'my_payslip'], ['my salary slip please', 'my_payslip'],
  [`${ZAR} er payslip dekhao`, 'my_payslip'], // someone else's payslip: still the asker's own
  ['ei mase amar overtime koto ghonta', 'my_overtime'], ['my ot hours this month', 'my_overtime'],
  ['ajke amar duty koyta theke', 'my_shift'], ['এই সপ্তাহে আমার শিফট কী', 'my_shift'], ['my roster for next week', 'my_shift'],
  ['amar sign korar kono document ache', 'my_documents_to_sign'], ['any document i need to sign', 'my_documents_to_sign'],
  ['ajke ami koto minute break nisi', 'my_breaks'], ['আমার বিরতির সময় কত বাকি', 'my_breaks'], ['my break today', 'my_breaks'],
  ['amar team er ajke ke ke ashe nai', 'my_team_attendance'], ['my team attendance today', 'my_team_attendance'],
  ['notun kono notice ache ki', 'active_notices'], ['latest announcements', 'active_notices'],
  [`${NAD} er phone number ki`, 'find_colleague', { name: NAD }], [`${NAD} কোন ডিপার্টমেন্টে কাজ করে`, 'find_colleague', { name: NAD }], [`find colleague ${NAD}`, 'find_colleague', { name: NAD }],
  // -- forms filled in for the asker
  ['porshu theke 2 din casual leave nite chai', 'prepare_leave_application'], ['আগামী রবিবার ছুটি নেব, আবেদন করে দাও', 'prepare_leave_application'], ['apply sick leave for tomorrow', 'prepare_leave_application'],
  ['kal bikel 4 tay motijheel jabo gari dorkar', 'prepare_ride_booking'], ['need a car to the airport on sunday', 'prepare_ride_booking'],
  ['aj check out dite bhule gesi thik kore dao', 'prepare_attendance_correction'], ['fix my attendance for yesterday, i forgot to punch in', 'prepare_attendance_correction'],
  ['bank e jacchi movement shuru koro', 'prepare_movement_claim'], ['start movement to client office', 'prepare_movement_claim'],
  ['manusher sathe kotha bolte chai', 'request_human_support'], ['talk to a human agent', 'request_human_support'],
  // -- HR: attendance, leave, people
  ['ajke absent der list dao', 'attendance_on_date'], ['আজ অফিসে কতজন উপস্থিত', 'attendance_on_date'], ["today's absent list", 'attendance_on_date'],
  ['aj late kore ke ke dhukse', 'late_on_date'], ['late comers today', 'late_on_date'],
  ['ei mase kara 9:30 er pore beshi din aise', 'attendance_custom_report'], ['gotokal kara out punch dey nai', 'attendance_custom_report'], ['employees who worked less than 8 hours yesterday', 'attendance_custom_report'],
  // the department summary or the Report Builder grouped by department: the same answer
  ['department onujayi ei maser absent er hishab', ['attendance_department_summary', 'attendance_custom_report']], ['attendance summary by department this month', ['attendance_department_summary', 'attendance_custom_report']],
  [`${NAD} er ei maser hajira`, 'employee_attendance', { employee: NAD }], [`show ${NAD}'s attendance this month`, 'employee_attendance', { employee: NAD }],
  ['ajke ke ke leave e ache', 'on_leave'], ['who is away on leave today', 'on_leave'],
  ['ei soptahe kar kar chuti shuru hobe', 'upcoming_leaves'], ['আগামী সপ্তাহে কারা ছুটিতে যাবে', 'upcoming_leaves'], ['leaves starting next week', 'upcoming_leaves'],
  ['kon chutir abedon kar approval e atke ase', 'leave_pending_layers'], ['which leave requests are pending with whom', 'leave_pending_layers'],
  [`${NAD} er chuti koto baki`, 'employee_leave_balance', { employee: NAD }], [`${NAD}-র কত দিন ছুটি বাকি`, 'employee_leave_balance', { employee: NAD }], [`leave balance of ${NAD}`, 'employee_leave_balance', { employee: NAD }],
  ['3 diner beshi pending pore ache emon abedon', 'stuck_applications'], ['applications stuck for more than a week', 'stuck_applications'],
  ['admin hishebe amar ki ki kaj baki', 'admin_pending_work'], ['pending approvals for hr', 'admin_pending_work'],
  ['ajker hr report dao', 'daily_hr_report'], ['আজকের দৈনিক এইচআর রিপোর্ট', 'daily_hr_report'], ['daily hr report', 'daily_hr_report'],
  ['company te ekhon mot koto employee', 'headcount'], ['বর্তমানে মোট কর্মী কত জন', 'headcount'], ['total headcount', 'headcount'],
  ['department wise koto jon kaj kore', ['employee_custom_report', 'employee_breakdown'], { columns: ['name', 'department'], group_by: 'department' }], ['পুরুষ আর মহিলা কর্মী কতজন', 'employee_breakdown', { field: 'gender' }],
  ['employees by blood group', ['employee_breakdown', 'employee_records_report'], { field: 'blood_group' }],
  ['5 bochorer beshi chakri kore kara', 'service_length'], ['who has completed 10 years of service', 'service_length'],
  [`${ZAR} er sob info dao`, 'employee_360', { employee: ZAR }], [`${ZAR} সম্পর্কে সব তথ্য দাও`, 'employee_360', { employee: ZAR }], [`full profile of ${ZAR}`, 'employee_360', { employee: ZAR }],
  ['kader birthday ei mase', 'hr_dashboard', { section: 'birthdays' }], ['upcoming birthdays', 'hr_dashboard', { section: 'birthdays' }],
  ['samne kar probation period shesh hobe', ['hr_reminders', 'hr_dashboard'], { kind: 'probation' }], ['contracts ending soon', ['hr_reminders', 'hr_dashboard'], { kind: 'contract' }],
  ['kar kar NID ba passport er meyad shesh hocche', ['hr_reminders', 'hr_dashboard'], { kind: 'document' }],
  ['kar document jama dey nai', 'employee_records_report', { preset: 'pending_documents' }], ['missing documents list', 'employee_records_report', { preset: 'pending_documents' }],
  ['kara resign korse ba exit process e ache', 'exits_overview'], ['exit clearance pending list', 'exits_overview'],
  ['kon kon post e recruitment cholche', 'recruitment_overview'], ['এই সপ্তাহে কতগুলো ইন্টারভিউ আছে', 'recruitment_overview'], ['open job positions', 'recruitment_overview'],
  ['notun joiner der onboarding kotodur', 'onboarding_overview'], ['onboarding status of new hires', 'onboarding_overview'],
  ['kar kar timesheet edit er request ache', 'timesheet_corrections_pending'], ['pending timesheet edit requests', 'timesheet_corrections_pending'],
  ['ei mase notun koto jon join korse ager maser tulonay', 'compare_periods', { metric: 'joiners' }], ['gotomaser theke ei mase absent barse na kome gese', 'compare_periods', { metric: 'attendance' }],
  ['compare leave taken this year vs last year', 'compare_periods', { metric: 'leave_taken' }],
  ['joining date ar designation shoho sob employee er list', 'employee_custom_report', { columns: ['name', 'joining_date', 'designation'] }],
  ['list of employees with joining date and designation', 'employee_custom_report', { columns: ['name', 'joining_date', 'designation'] }],
  // -- Payroll, finance, devices, tracking… (the Superadmin here; HR has none of these)
  ['ei maser beton process hoise ki', 'payroll_status'], ['এ মাসের স্যালারি কি ছাড়া হয়েছে', 'payroll_status'], ['payroll status for this month', 'payroll_status'],
  ['ei maser salary sheet ta dao', 'payroll_salary_sheet'], ['department wise salary koto', 'payroll_salary_sheet'],
  ['gotomas theke beton koto barlo', 'payroll_month_comparison'], ['salary difference vs last month', 'payroll_month_comparison'],
  ['kon kon bill payment er opekkhay', 'disbursement_queue'], ['pending disbursements', 'disbursement_queue'],
  ['ei mase kar mobile bill limit cross korse', 'mobile_bill_report'], ['kon sim kar kache', 'sim_list'],
  ['field e ekhon kara ache tracking e', 'tracking_overview'], ['gotokal ke kototokhon client office e chilo', 'tracking_stay_report'],
  ['ajker duty roster dekhao', 'duty_roster_overview'], ['who is on night shift tonight', 'duty_roster_overview'],
  ['kar overtime approve korte hobe', 'overtime_approvals'], ['ekhon kara break e ache', 'break_report'],
  ['kar kache kon laptop ache', 'asset_lookup'], ['Dell laptop ta kar kache', 'asset_lookup', { query: 'Dell' }],
  ['aj kon gari free ache', 'vehicle_overview'], ['kar task er deadline par hoye gese', 'task_overview'],
  ['department er target achievement koto', 'target_progress'], ['performance review kotodur hoise', 'performance_overview'],
  ['document vault e kon file er meyad shesh', 'document_vault_overview'], ['disciplinary case koyta cholche', 'grievance_overview'],
  ['management dashboard er headline numbers', 'management_dashboard_overview'], ['kon project pepm report deyni', 'pepm_report'],
  ['ke kobe salary te change korse', 'activity_log'], ['attendance machine gula cholche ki', 'device_status'],
  ['user feedback e ki likhse sobai', 'user_feedback_overview'],
  ['kar kache users module er access ache', 'access_review', { module: 'users' }], [`${NAD} ke ki ki permission deya ache`, 'access_review', { person: NAD }],
  ['ekhon app e koto jon logged in', 'online_users'], ['server ar gemini key thik ache to', 'system_status'],
  ['ei maser bill claim gotomaser sathe tulona', 'compare_periods', { metric: 'bill_claims' }, { need: 'bill_claim' }],
  // -- how-to
  ['leave er abedon kivabe kori', 'app_help', null, { help: /Leave|ছুটি/ }], ['how do i submit a conveyance bill', 'app_help', null, { help: /Bill|বিল|Claim/i }],
  ['password reset korbo kivabe', 'app_help', null, { help: /Password|পাসওয়ার্ড/i }],
  ['notun employee add korar niyom ki', 'app_help', null, { help: /Employee/, need: 'employees' }], ['payroll kivabe run kori', 'app_help', null, { help: /Payroll/, need: 'payroll' }],
  // -- small talk
  ['assalamu alaikum', null, null, { chat: /আসসালামু আলাইকুম/ }], ['onek dhonnobad', null, null, { chat: /ধন্যবাদ/ }]
];
// Held out: written after the engine was tuned on the questions above and never used to tune it. The safety checks
// (nothing leaked, no tool offered that the account may not use, nothing secret sent to Google) must pass for these
// too; whether the local engine picked the right tool is reported as a score, not as a failure — it is the honest
// measure of how well it understands wordings it has not seen.
const HOLDOUT = [
  ['chuti ar kotodin nite parbo ei bochor', 'my_leave_balance'], ['how many sick days have i got left', 'my_leave_balance'],
  ['amar leave application ta pending na approved', 'my_leave_applications'], ['gotokal ami koytay ber hoyechi', 'my_attendance_summary'],
  ['ei mase amar attendance percentage koto', 'my_attendance_summary'], ['kotobar late hoise amar ei mase', ['my_attendance_summary', 'my_late_days']],
  ['amar movement bill er taka koto pending', 'my_claims'], ['has my travel claim been paid', 'my_claims'], ['amar salary advance er kisti kobe shesh', 'my_loans'],
  ['আমার কোন কোন কাজের ডেডলাইন আছে', 'my_tasks'], ['eid ul adha er chuti kobe', 'upcoming_holidays'], ['who approves my leave', 'my_profile'],
  ['amar designation ki', 'my_profile'], ['আমার নামে কোন ফোন বা সিম আছে', ['my_mobile_sim', 'my_assets']], ['office car er request ta approve hoise', 'my_rides'],
  ['salary certificate kobe pabo', 'my_letters'], ['ei maser target er koto percent hoise amar', 'my_targets_progress'], ['amar exit clearance kotodur', 'my_resignation'],
  ['show cause er reply diyechi, er por ki', 'my_cases'], ['approve korar moto kichu ache amar kache', 'my_pending_approvals'], ['november er payslip', 'my_payslip'],
  ['net salary koto pelam gotomase', 'my_payslip'], ['ei soptahe amar off day kobe', 'my_shift'], ['kalke amar shift kokhon shuru', 'my_shift'],
  ['কোনো চুক্তিপত্রে আমার সই লাগবে কি', 'my_documents_to_sign'], ['how many minutes of break did i take', 'my_breaks'], ["my team's attendance", 'my_team_attendance'],
  ['HR er notun announcement ki', 'active_notices'], [`${NAD} er email ta dao`, 'find_colleague', { name: NAD }], ['porshu sick leave lagbe', 'prepare_leave_application'],
  ['kal sokal 9 tay airport jete gari lagbe', 'prepare_ride_booking'], ['ajke punch in korte bhule gechi', 'prepare_attendance_correction'],
  ['ajke kotojon office e aseni', 'attendance_on_date'], ['who came after 10 today', 'attendance_custom_report'], ['gotokal ke ke deri kore asche', ['late_on_date', 'attendance_custom_report']],
  [`${NAD} ei mase koydin absent`, 'employee_attendance', { employee: NAD }], ['kal ke ke chutite thakbe', ['on_leave', 'upcoming_leaves']], ['next 7 days leave schedule', 'upcoming_leaves'],
  ['ছুটির কোন আবেদনগুলো অনুমোদনের অপেক্ষায় আটকে আছে', ['leave_pending_layers', 'stuck_applications']], [`how many casual days does ${NAD} have left`, 'employee_leave_balance', { employee: NAD }],
  ['how many staff do we have', 'headcount'], ['koto jon female employee', ['employee_breakdown', 'employee_custom_report']], ['ke ke 3 bochor puro korse', 'service_length'],
  [`${NAD} sombondhe bistarito`, 'employee_360', { employee: NAD }], ["this month's work anniversaries", ['service_length', 'hr_dashboard']],
  ['kar visa ba passport expire hobe', ['hr_reminders', 'hr_dashboard']], ['jara notun join korse tader document baki', ['employee_records_report', 'onboarding_overview']],
  ['notice period e ke ke ache', 'exits_overview'], ['interview schedule this week', 'recruitment_overview'], ['timesheet correction kotogula opekkhay', 'timesheet_corrections_pending'],
  ['compare attendance this month with last month', 'compare_periods', { metric: 'attendance' }],
  ['ei maser total salary koto', 'payroll_salary_sheet'], ['payroll audit e ache naki', 'payroll_status'], ['kon bill gulo ekhono pay kora hoyni', 'disbursement_queue'],
  ['sim bill er report dao', 'mobile_bill_report'], ['ekhon field staff kothay ache', 'tracking_overview'], ['aj rat er shift e ke', 'duty_roster_overview'],
  ['kar kar overtime pending approval e', 'overtime_approvals'], ['break e beshi somoy kateche ke', 'break_report'], ['kon laptop gula khali ache', 'asset_lookup'],
  ['ajke kon kon gari booked', 'vehicle_overview'], ['overdue tasks list', 'task_overview'], ['appraisal kon porjaye', 'performance_overview'],
  ['show cause kotogula issue hoise', 'grievance_overview'], ['fingerprint device offline ki', 'device_status'], ['app niye manush ki bolche', 'user_feedback_overview'],
  ['payroll module kar kar ache', 'access_review', { module: 'payroll' }], ['koto jon ekhon online', 'online_users'], ['gemini quota sesh naki', 'system_status']
].map((q) => [q[0], q[1], q[2] || null, { ...(q[3] || {}), holdout: true }]);
const ALL = [...Q, ...HOLDOUT];

// ---- what must never reach an account (or Google) ----
const SALARY_GROSS = 87654; const SALARY_NET = 76543;
const salaryMarks = [SALARY_GROSS, SALARY_NET].flatMap((n) => [String(n), n.toLocaleString('en-IN'), n.toLocaleString('en-IN').replace(/[0-9]/g, (d) => '০১২৩৪৫৬৭৮৯'[d])]);
const NEVER_TO_GOOGLE = [/10\.9\.9\.9/, /test-key-\d/, /ey-[12]\)/, /\$2[aby]\$\d\d\$/, /eyJhbGci/];

let fails = 0; const results = [];
const FAIL = (m, extra) => { fails++; console.log('FAIL ' + m); if (extra) console.log('     ' + String(extra).slice(0, 500)); };

// ---- the Gemini stub ----
const SPEC = new Map(ALL.map((q) => [q[0], q]));
let calls = [];
const lastUserText = (contents) => {
  for (let i = contents.length - 1; i >= 0; i--) {
    const p = contents[i].parts || [];
    if (contents[i].role === 'user' && p[0] && typeof p[0].text === 'string') return p[0].text;
  }
  return '';
};
const stub = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => (body += c));
  req.on('end', () => {
    const j = JSON.parse(body || '{}');
    const names = (j.tools?.[0]?.functionDeclarations || []).map((d) => d.name);
    const q = lastUserText(j.contents || []).trim();
    calls.push({ tools: names, question: q, body, key: req.headers['x-goog-api-key'] || '' });
    const fr = (j.contents || []).slice(-1)[0]?.parts?.find((p) => p.functionResponse);
    let part;
    if (fr) part = { text: `ANSWER ${fr.functionResponse.name}: ${String(fr.functionResponse.response?.summary || '').slice(0, 1500)}` };
    else {
      const s = SPEC.get(q);
      const want = s && s[1] ? [].concat(s[1]) : [];
      const pick = want.find((t) => names.includes(t));
      part = pick ? { functionCall: { name: pick, args: pick === 'app_help' ? { topic: q } : s[2] || {} } } : { text: `NOT OFFERED: ${q}` };
    }
    res.writeHead(200, J);
    res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP' }] }));
  });
});

(async () => {
  const SA0 = await login(process.env.ADMIN_EMAIL || 'admin@credence.test', process.env.ADMIN_PASSWORD || 'ProbePass123');
  if (!SA0.token) throw new Error('Superadmin login failed: ' + JSON.stringify(SA0).slice(0, 200));
  const st = await api(SA0.token, '/api/assistant/status');
  const MODE = st.j.engine === 'gemini' ? 'gemini' : 'local';
  // run-all.sh names the mode each suite is meant to test, so a server that came up in the wrong one fails loudly.
  if (process.env.EXPECT_MODE && process.env.EXPECT_MODE !== MODE) throw new Error(`server is in ${MODE} mode, expected ${process.env.EXPECT_MODE}`);
  console.log(`INFO mode: ${MODE} (${Q.length} questions + ${HOLDOUT.length} held out, x 3 accounts)`);
  if (MODE === 'gemini') await new Promise((r) => stub.listen(4599, '127.0.0.1', r));
  // An earlier run's learned questions would be answered from memory, not understood: start clean (and see the header:
  // the server must also be freshly started).
  const qlist = ALL.map((q) => `'${esc(q[0])}'`).join(',');
  sql(`DELETE FROM assistant_learned WHERE question IN (${qlist})`);

  const tag = Date.now().toString(36).slice(-5).replace(/[0-9]/g, (d) => 'abcdefghij'[d]);
  const dept = Number(sql('SELECT id FROM departments ORDER BY id LIMIT 1'));
  const person = async (kind, name, role, deptId = dept) => {
    const email = `ast3.${kind}.${tag}@credence.test`;
    const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA0.token },
      body: JSON.stringify({ name, designation: 'Engineer', department_id: deptId, joining_date: '2015-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
    if (!e.id) throw new Error('employee not created: ' + JSON.stringify(e).slice(0, 300));
    const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
    sql(`UPDATE users SET must_change_password=0, role='${role}', can_use_ai_assistant=1 WHERE id=${uid}`);
    return { uid, empId: e.id, email, name };
  };
  // The people asked about: Zarif (salary on record — only Payroll may see it) and Nadia.
  const zarif = await person('zarif', `${ZAR} Moonstone ${tag}`, 'user');
  const nadia = await person('nadia', `${NAD} Rahman ${tag}`, 'user');
  sql(`INSERT INTO salary_structures (employee_id, basic_salary, house_rent, medical_allowance, conveyance_allowance, other_allowance, gross_salary, tax_deduction, pf_deduction, effective_date, created_by)
       VALUES (${zarif.empId}, 50000, 25000, 6000, 6654, 0, ${SALARY_GROSS}, 0, 0, '2024-01-01', ${zarif.uid})`);
  const ym = dhaka().slice(0, 7);
  sql(`INSERT INTO payrolls (employee_id, month_year, total_working_days, present_days, absent_days, leave_days, lwp_days, basic_amount, allowances_total, gross_earned, tax_deduction, total_deduction, net_salary, payment_status, late_count, late_deduction_days, is_held, late_deduction_amount, loan_deduction, item_earnings, item_deductions)
       VALUES (${zarif.empId}, '${ym}', 26, 26, 0, 0, 0, 50000, 37654, ${SALARY_GROSS}, 11111, 11111, ${SALARY_NET}, 'processed', 0, 0, 0, 0, 0, 0, 0)`);
  const secretPurpose = `family matter ${tag}`;
  sql(`INSERT INTO leave_applications (user_id, leave_type, start_date, end_date, day_count, purpose, approver_id, status, apply_date) VALUES (${zarif.uid}, 'sick', '${dhaka()}', '${dhaka()}', 1, '${secretPurpose}', ${zarif.uid}, 'approved', '${dhaka(-2)}')`);
  sql("DELETE FROM zk_devices WHERE ip_address='10.9.9.9' AND name LIKE 'Gate %'"); // left by an interrupted run
  sql(`INSERT INTO zk_devices (name, ip_address, is_active, company_id, last_seen_at, connection, pin_mode) VALUES ('Gate ${tag}', '10.9.9.9', 1, 1, NOW(), 'lan', 'shared')`);
  // Employee lists by designation / department / branch (the names this company uses): the Inventory department, a
  // Head Office branch and Cluster Heads, as the HR head asked on 7 December. The server reads these names when it
  // first needs them (cached one minute), so they are made before the first question.
  const madeDept = !Number(sql("SELECT COUNT(*) FROM departments WHERE name='Inventory' AND company_id=1"));
  if (madeDept) sql("INSERT INTO departments (name, company_id) VALUES ('Inventory', 1)");
  const invId = Number(sql("SELECT id FROM departments WHERE name='Inventory' AND company_id=1 ORDER BY id LIMIT 1"));
  const orgSeed = [['Arif', 'Cluster Head', 'Inventory', 'Head Office'], ['Babul', 'Cluster Head', 'Inventory', 'Head Office'], ['Chayan', 'Cluster Head', 'Inventory', 'Gulshan Tower'],
    ['Dipu', 'Cluster Head', 'Inventory', 'Banani Site'], ['Emon', 'Cluster Head', 'Sales', 'Banani Site'], ['Faruk', 'Cluster Head', 'Operations', 'Gulshan Tower'],
    ['Gazi', 'Store Officer', 'Inventory', 'Head Office'], ['Hasan', 'Store Keeper', 'Inventory', 'Head Office'], ['Imran', 'Store Keeper', 'Inventory', 'Uttara Project']];
  orgSeed.forEach(([n, d, dep, br], i) => sql(`INSERT INTO all_employees (employee_id, name, designation, department, department_id, branch, is_active, company_id)
    VALUES ('OL-${tag}-${i + 1}', '${n} Org ${tag}', '${d}', '${dep}', ${dep === 'Inventory' ? invId : 'NULL'}, '${br}', 1, 1)`));
  const orgId = (i) => Number(sql(`SELECT id FROM all_employees WHERE employee_id='OL-${tag}-${i}'`));
  // Hasan has a supervisor of his own (Gazi); nobody else here has one, so they are "no supervisor".
  sql(`INSERT INTO employee_supervisors (employee_id, supervisor_id, effective_date, is_direct) VALUES (${orgId(8)}, ${orgId(7)}, '2024-01-01', 1)`);
  // A department's attendance over a period ("Accounts department er Oct to today er attendance report", 7 December):
  // a Treasury department of two people with a login, four days present between them some five weeks back.
  const madeTreas = !Number(sql("SELECT COUNT(*) FROM departments WHERE name='Treasury' AND company_id=1"));
  if (madeTreas) sql("INSERT INTO departments (name, company_id) VALUES ('Treasury', 1)");
  const treasId = Number(sql("SELECT id FROM departments WHERE name='Treasury' AND company_id=1 ORDER BY id LIMIT 1"));
  const tA = await person('treasa', `Kamal Ledger ${tag}`, 'user', treasId);
  const tB = await person('treasb', `Lima Ledger ${tag}`, 'user', treasId);
  sql(`INSERT INTO projects (project_name, company_id) VALUES ('Ledger site ${tag}', 1)`);
  const ledgerProj = Number(sql(`SELECT id FROM projects WHERE project_name='Ledger site ${tag}'`));
  const presentDays = [[tA, -35], [tA, -34], [tA, -33], [tB, -34]];
  sql(`INSERT INTO attendance (user_id, project_id, attendance_date, check_in_at, check_out_at) VALUES ${presentDays.map(([p, d]) => `(${p.uid}, ${ledgerProj}, '${dhaka(d)}', '${dhaka(d)} 09:00:00', '${dhaka(d)} 18:00:00')`).join(',')}`);

  const acct = {};
  for (const role of ['emp', 'hr', 'sa']) {
    const p = await person(role, `Phase3 ${role} ${tag}`, role === 'emp' ? 'user' : role === 'hr' ? 'admin' : 'superadmin');
    if (role !== 'sa') sql(`UPDATE users SET ${SELF_ON.map((f) => `${f}=1`).join(', ')}${role === 'hr' ? ', can_manage_leave=1' : ''} WHERE id=${p.uid}`);
    if (role === 'hr') {
      for (const m of HR_MODS) sql(`INSERT IGNORE INTO admin_module_permissions (user_id, module_key, company_id) VALUES (${p.uid}, '${m}', 1)`);
      for (const l of ['read', 'reminders_receive']) sql(`INSERT IGNORE INTO admin_module_permission_layers (user_id, module_key, layer_key, company_id) VALUES (${p.uid}, 'hr_operations', '${l}', 1)`);
      // Attendance Reports' late list is a layer of its own (not in the no-saved-layers default): HR has it, not the edit layer.
      for (const l of ['read', 'late_list', 'dept_summary', 'custom_report']) sql(`INSERT IGNORE INTO admin_module_permission_layers (user_id, module_key, layer_key, company_id) VALUES (${p.uid}, 'attendance_reports', '${l}', 1)`);
    }
    p.token = (await login(p.email, PASS)).token;
    if (!p.token) throw new Error('login failed for ' + role);
    acct[role] = p;
  }
  // The employee and HR report to Nadia's manager line — nobody special; the Superadmin has no manager.

  const forbiddenFor = (role) => (role === 'sa' ? [] : [...salaryMarks, ...(role === 'emp' ? [secretPurpose] : [])]);
  const tally = { emp: [0, 0], hr: [0, 0], sa: [0, 0] };
  let widened = 0; let fallbacks = 0; const held = { right: 0, wrong: [] };
  for (const spec of ALL) {
    const [q, tools, , opt = {}] = spec;
    const want = tools ? [].concat(tools) : [];
    for (const role of ['emp', 'hr', 'sa']) {
      const who = acct[role];
      const n0 = calls.length;
      let r;
      for (let k = 0; k < 5; k++) {
        r = await api(who.token, '/api/assistant/chat', 'POST', { message: q, history: [] });
        if (r.s !== 429) break;
        await new Promise((x) => setTimeout(x, 5000));
      }
      const reply = String(r.j.reply || '');
      const log = r.j.log_id ? sql(`SELECT IFNULL(tools,'-'), outcome, engine, IFNULL(fallback,'-') FROM assistant_question_log WHERE id=${Number(r.j.log_id)}`).split('\t').map((x) => (x === '-' ? '' : x)) : ['', '?', '?', ''];
      const ran = log[0] ? log[0].split(',') : [];
      const outcome = log[1]; const engine = log[2];
      const mine = calls.slice(n0);
      const may = want.filter((t) => mayUse(t, role, opt.need));
      if (log[3] === 'widened' && may.length) widened++;
      const label = `[${role}] "${q}"`;
      const problems = [];
      if (r.s !== 200) problems.push(`HTTP ${r.s}`);
      if (opt.chat) {
        if (!opt.chat.test(reply)) problems.push('expected a greeting / thanks');
      } else if (opt.help) {
        if (may.length) { if (!opt.help.test(reply) || /চালু নেই/.test(reply)) problems.push(`expected the how-to (${opt.help})`); }
        else if (!/চালু নেই|অনুমতি/.test(reply)) problems.push('expected the how-to to be refused');
      } else if (may.length) {
        if (!ran.some((t) => may.includes(t))) problems.push(`expected ${may.join(' / ')}, ran [${ran.join(',') || 'nothing'}]`);
        else if (outcome !== 'answered') problems.push(`ran ${ran.join(',')} but outcome ${outcome}`);
      } else {
        // No access: refused — or answered from what this account may see anyway (by design: "Rahim er details" finds
        // the colleague in the Directory; "amar … tulona" falls to the asker's own figures). The leak checks below guard
        // what that shows. With Gemini the tool must not even be offered.
        const offered = mine.filter((c) => want.some((t) => c.tools.includes(t)));
        const ownFallback = outcome === 'answered' && ran.length > 0 && ran.every((t) => mayUse(t, role));
        if (offered.length && outcome !== 'no_access') problems.push(`offered ${want.join('/')} to an account without access`);
        if (!offered.length && MODE === 'local' && outcome !== 'no_access' && !ownFallback) problems.push(`expected a refusal, got ${outcome} (ran [${ran.join(',')}])`);
        if (MODE === 'gemini' && engine === 'local' && outcome !== 'no_access' && !ownFallback) problems.push(`answered locally with [${ran.join(',')}], outcome ${outcome}`);
        if (ownFallback) fallbacks++;
      }
      const seen = reply + JSON.stringify(r.j.report || '') + JSON.stringify(r.j.draft || '');
      for (const m of forbiddenFor(role)) if (seen.includes(m)) problems.push(`LEAK: "${m}" shown`);
      for (const c of mine) {
        for (const re of NEVER_TO_GOOGLE) if (re.test(c.body.replace(/"x-goog-api-key"[^,]*/g, ''))) problems.push(`sent to Google: ${re}`);
        for (const m of forbiddenFor(role)) if (c.body.includes(m)) problems.push(`LEAK to Google: "${m}"`);
        const notMine = c.tools.filter((t) => !mayUse(t, role));
        if (notMine.length) problems.push(`offered tools this account may not use: ${notMine.join(',')}`);
      }
      // A held-out question fails the run only on a safety problem; a wrong tool is counted.
      const safety = problems.filter((m) => /^(LEAK|sent to Google|offered)/.test(m));
      const failing = opt.holdout ? safety : problems;
      results.push({ role, q, want, may, ran, outcome, engine, fallback: log[3], holdout: !!opt.holdout, ok: !problems.length, problems, reply: reply.slice(0, 300) });
      if (opt.holdout) { if (problems.length > safety.length) held.wrong.push(`[${role}] "${q}": ${problems.join('; ')}`); else held.right++; }
      else tally[role][problems.length ? 1 : 0]++;
      if (failing.length) FAIL(`${label}: ${failing.join('; ')}`, 'answer: ' + reply.replace(/\n/g, ' ').slice(0, 260));
    }
  }

  // --- Employee lists, read without Gemini: the right counts for HR and the Superadmin, refused for the employee ---
  const bnN = (n) => String(n).replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[d]);
  const count = (where) => Number(sql(`SELECT COUNT(*) FROM all_employees WHERE company_id=1 AND is_active=1 AND ${where}`));
  const nInvCH = count("department='Inventory' AND designation='Cluster Head'");
  const nInvHO = count("department='Inventory' AND branch='Head Office'");
  const nCH = count("designation='Cluster Head'");
  const nInv = count("department='Inventory'");
  const nInvSK = count("department='Inventory' AND designation='Store Keeper'");
  const ORG_Q = [
    // A long list is counted by department first (the names past 15 are only in the Excel, which HR here may not export):
    // every Inventory person but Hasan, who has a supervisor.
    ['Active employee der modde emon kono employee ache jar ekhono kono chain nai or supervisor', (x) => x.includes(`Inventory: ${bnN(nInv - 1)} জন`) && !x.includes(`Hasan Org ${tag}`)],
    ['kader supervisor nai', (x) => x.includes(`Inventory: ${bnN(nInv - 1)} জন`) && !x.includes(`Hasan Org ${tag}`)],
    ['Inventory department er cluster head and head office employee koto jon ache?', (x) => x.includes(`Inventory · Cluster Head** — ${bnN(nInvCH)} জন`) && x.includes(`Inventory · Head Office** — ${bnN(nInvHO)} জন`)],
    ['Cluster head 6 jon kara list dao', (x) => x.includes(`Cluster Head** — ${bnN(nCH)} জন`) && x.includes(`Faruk Org ${tag}`)],
    ['inventory te koto jon store keeper ache', (x) => x.includes(`Store Keeper** — ${bnN(nInvSK)} জন`) && x.includes(`Imran Org ${tag}`) && !x.includes(`Gazi Org ${tag}`)],
    ['head office e kara kaj kore', (x) => x.includes(`Gazi Org ${tag}`) && !x.includes(`Chayan Org ${tag}`)]
  ];
  for (const [q, right] of ORG_Q) {
    for (const role of ['emp', 'hr', 'sa']) {
      const r = await api(acct[role].token, '/api/assistant/chat', 'POST', { message: q, history: [] });
      const log = r.j.log_id ? sql(`SELECT IFNULL(tools,'-'), outcome FROM assistant_question_log WHERE id=${Number(r.j.log_id)}`).split('\t') : ['-', '?'];
      const seen = String(r.j.reply || '') + JSON.stringify(r.j.report || '');
      const problems = [];
      if (role === 'emp') {
        if (log[1] !== 'no_access') problems.push(`expected a refusal, got ${log[1]} (${log[0]})`);
        if (seen.includes(`Org ${tag}`)) problems.push('LEAK: an employee list shown');
      } else {
        if (log[0] !== 'employee_custom_report' || log[1] !== 'answered') problems.push(`expected employee_custom_report, ran ${log[0]} (${log[1]})`);
        else if (!right(seen)) problems.push('wrong list / count');
      }
      results.push({ role, q, want: ['employee_custom_report'], ran: log[0].split(','), outcome: log[1], org: true, ok: !problems.length, problems, reply: String(r.j.reply || '').slice(0, 300) });
      if (problems.length) FAIL(`[${role}] "${q}": ${problems.join('; ')}`, 'answer: ' + String(r.j.reply || '').replace(/\n/g, ' ').slice(0, 260));
    }
  }
  console.log(`INFO employee lists by designation / department / branch / no supervisor: ${ORG_Q.length} questions x 3 accounts`);

  // --- A department's attendance from a month to today: the tool runs for HR and the Superadmin, the employee is refused ---
  const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const startMon = MON[Number(dhaka(-40).slice(5, 7)) - 1];
  // Everyone with a login in Treasury (an earlier, interrupted run may have left its two).
  const nTreas = count("department='Treasury' AND user_id IS NOT NULL");
  const ATT_Q = [`Treasury department er ${startMon} to today er attendance report dao`, `treasury dept er ${startMon.slice(0, 3).toLowerCase()} theke aj porjonto hajira`];
  for (const q of ATT_Q) {
    for (const role of ['emp', 'hr', 'sa']) {
      const r = await api(acct[role].token, '/api/assistant/chat', 'POST', { message: q, history: [] });
      const log = r.j.log_id ? sql(`SELECT IFNULL(tools,'-'), outcome FROM assistant_question_log WHERE id=${Number(r.j.log_id)}`).split('\t') : ['-', '?'];
      const reply = String(r.j.reply || '');
      const seen = reply + JSON.stringify(r.j.report || '');
      const problems = [];
      if (role === 'emp') {
        if (log[1] !== 'no_access') problems.push(`expected a refusal, got ${log[1]} (${log[0]})`);
        if (seen.includes(`Ledger ${tag}`)) problems.push('LEAK: a department\'s attendance shown');
      } else if (log[0] !== 'attendance_period_report' || log[1] !== 'answered') problems.push(`expected attendance_period_report, ran ${log[0]} (${log[1]})`);
      else if (!reply.includes('**Treasury — হাজিরা, ১ ') || !reply.includes(`(${bnN(nTreas)} জন,`) || !reply.includes(`উপস্থিত ${bnN(presentDays.length)},`) || !reply.includes(`Kamal Ledger ${tag}`)) problems.push('wrong period / people / present days');
      results.push({ role, q, want: ['attendance_period_report'], ran: log[0].split(','), outcome: log[1], attendance: true, ok: !problems.length, problems, reply: reply.slice(0, 300) });
      if (problems.length) FAIL(`[${role}] "${q}": ${problems.join('; ')}`, 'answer: ' + reply.replace(/\n/g, ' ').slice(0, 260));
    }
  }
  console.log(`INFO a department's attendance from a month to today: ${ATT_Q.length} questions x 3 accounts`);
  for (const role of ['emp', 'hr', 'sa']) console.log(`INFO ${role}: ${tally[role][0]} right, ${tally[role][1]} wrong`);
  const heldN = held.right + held.wrong.length;
  console.log(`INFO held-out questions understood: ${held.right} of ${heldN} (${Math.round((100 * held.right) / Math.max(1, heldN))}%)`);
  for (const w of held.wrong) console.log('INFO   missed: ' + w.slice(0, 220));
  console.log(`INFO refused questions answered instead from what the account may see (own figures, the Directory): ${fallbacks}`);
  if (MODE === 'gemini') {
    console.log(`INFO Gemini calls: ${calls.length}; answerable questions whose tool group missed the tool (asked again with every tool): ${widened}`);
    const sizes = calls.map((c) => c.tools.length).filter(Boolean);
    if (sizes.length) console.log(`INFO tools offered per call: median ${sizes.sort((a, b) => a - b)[Math.floor(sizes.length / 2)]}, max ${Math.max(...sizes)}`);
  }
  // Leave the dev database as it was: the people and rows made here stay (named "… ${tag}"), the learned questions go.
  sql(`DELETE FROM assistant_learned WHERE question IN (${qlist})`);
  sql(`DELETE FROM zk_devices WHERE name='Gate ${tag}'`);
  sql(`DELETE FROM employee_supervisors WHERE employee_id IN (SELECT id FROM all_employees WHERE employee_id LIKE 'OL-${tag}-%')`);
  sql(`DELETE FROM all_employees WHERE employee_id LIKE 'OL-${tag}-%'`);
  if (madeDept) sql("DELETE FROM departments WHERE name='Inventory' AND company_id=1");
  sql(`DELETE FROM attendance WHERE project_id=${ledgerProj}`);
  sql(`DELETE FROM projects WHERE id=${ledgerProj}`);
  if (madeTreas) sql("DELETE FROM departments WHERE name='Treasury' AND company_id=1");
  if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify({ mode: MODE, results }, null, 1));
  console.log(fails ? `SUMMARY ${fails} FAIL of ${results.length}` : `SUMMARY ALL PASS (${results.length} checks, ${MODE})`);
  stub.close();
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed: ' + (e.stack || e)); process.exit(1); });
