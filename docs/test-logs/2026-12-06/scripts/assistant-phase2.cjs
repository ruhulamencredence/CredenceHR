// AI Assistant — phase 2: new tools for employees (Self Service), HR / Admin and the Superadmin.
// Gemini is a local stub (GOOGLE_GEMINI_BASE_URL) that calls whatever tool the question names ("call <tool> <json>"),
// so the test sees which tools each account is offered and what the server sends back.
// Start the dev server with /tmp/claude-0/up-gemini2.sh (GEMINI_API_KEYS=test-key-1,test-key-2, base URL http://127.0.0.1:4599,
// ASSISTANT_RATE_PER_MIN raised: one account asks ~30 questions a minute here). Run it on a freshly started server:
// the server keeps learned questions in memory, and this test's "call …" questions must not be known yet (it deletes
// them from assistant_learned at the start and the end).
//   1 self       My Payslip / My OT / My Duty Roster / Documents to Sign / Break Time: off -> the feature is named and nothing is
//                read; Gemini is not even offered the tool; on -> the person's own payslip, tomorrow's shift, today's break
//   2 admin      Timesheet Corrections, HR reminders (layer), Disbursement, Office Attendance devices, User Feedback:
//                no module -> no access; with it -> the waiting items
//   3 access     Users module: who has a module, one account's access, the summary — never the Superadmin's row for an Admin;
//                "online now" and "system status" are Superadmin only (refused for an Admin with Users)
//   4 superadmin online now (no IP or login sent to Gemini), system status (keys by number, never the key)
//   5 local      every key used up -> the local engine answers the same questions ("kal amar kon shift" = tomorrow)
const { execSync } = require('child_process');
const http = require('http');
const B = process.env.BASE || 'http://localhost:3200';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Ast#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; let last = null; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; console.log('     last answer:', JSON.stringify(last).slice(0, 400)); } };
const api = (tok, path, method, body) => fetch(B + path, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const ask = (tok, message) => api(tok, '/api/assistant/chat', 'POST', { message, history: [] }).then((r) => (last = { ...r, reply: String(r.j.reply || '') }));
async function person(SA, tag, kind, role) {
  const email = `ast2.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT id FROM departments ORDER BY id LIMIT 1'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Phase ${kind} ${kind}${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2021-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, role='${role || 'user'}', can_use_ai_assistant=1 WHERE id=${uid}`);
  return { uid, empId: e.id, email, name: `Phase ${kind} ${kind}${tag}`, auth: await login(email, PASS) };
}
const grant = (uid, mod) => sql(`INSERT IGNORE INTO admin_module_permissions (user_id, module_key, company_id) VALUES (${uid}, '${mod}', 1)`);
const layer = (uid, mod, l) => sql(`INSERT IGNORE INTO admin_module_permission_layers (user_id, module_key, layer_key, company_id) VALUES (${uid}, '${mod}', '${l}', 1)`);
const dhaka = (d = 0) => new Date(Date.now() + 6 * 3600e3 + d * 86400e3).toISOString().slice(0, 10);

// ---- the Gemini stub ----
let calls = []; // { key, tools, question, body }
let quotaAll = false;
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
    const q = lastUserText(j.contents || []);
    calls.push({ key: req.headers['x-goog-api-key'] || '', tools: names, question: q, body });
    if (quotaAll) { res.writeHead(429, J); return res.end(JSON.stringify({ error: { code: 429, message: 'Resource has been exhausted (e.g. check quota).', status: 'RESOURCE_EXHAUSTED' } })); }
    const fr = (j.contents || []).slice(-1)[0]?.parts?.find((p) => p.functionResponse);
    let part;
    if (fr) part = { text: `ANSWER ${fr.functionResponse.name}: ${String(fr.functionResponse.response?.summary || '').slice(0, 600)}` };
    else {
      const m = /^call (\w+)(?: (.*))?$/.exec(q.trim());
      part = m && names.includes(m[1]) ? { functionCall: { name: m[1], args: m[2] ? JSON.parse(m[2]) : {} } } : { text: `NOT OFFERED: ${q}` };
    }
    res.writeHead(200, J);
    res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP' }] }));
  });
});

(async () => {
  await new Promise((r) => stub.listen(4599, '127.0.0.1', r));
  // The Assistant learns every question Gemini answered with a tool; an earlier run's "call …" questions would
  // then be answered locally (no Gemini call to look at). Start clean.
  sql("DELETE FROM assistant_learned WHERE question LIKE 'call %'");
  const SA = await login('admin@credence.test', 'ProbePass123');
  const S = SA.token;
  const tag = Date.now().toString(36).slice(-5).replace(/[0-9]/g, (d) => 'abcdefghij'[d]);
  const emp = await person(S, tag, 'emp');
  const hr = await person(S, tag, 'hr', 'admin');
  const E = emp.auth.token;
  let H = hr.auth.token;
  const relogin = async (p) => (await login(p.email, PASS)).token;

  console.log('--- 1 self service');
  const SELF = [
    ['my_payslip', 'My Payslip', 'amar ei maser payslip dekhao'], ['my_overtime', 'My OT', 'amar ot koto hoise'], ['my_shift', 'My Duty Roster', 'kal amar kon shift'],
    ['my_documents_to_sign', 'Documents to Sign', 'amar kon kagoj e sign korte hobe'], ['my_breaks', 'Break Time', 'ajke amar break koto baki']
  ];
  for (const [tool, label, q] of SELF) {
    const n0 = calls.length;
    const r = await ask(E, `call ${tool}`);
    ok(calls[n0] && !calls[n0].tools.includes(tool) && /NOT OFFERED/.test(r.reply), `${label} off: Gemini is not offered ${tool}`);
  }
  // Seed: a published payslip, tomorrow's shift, a break running now.
  const ym = dhaka().slice(0, 7);
  sql(`INSERT INTO payrolls (employee_id, month_year, total_working_days, present_days, absent_days, leave_days, lwp_days, basic_amount, allowances_total, gross_earned, tax_deduction, total_deduction, net_salary, payment_status, late_count, late_deduction_days, is_held, late_deduction_amount, loan_deduction, item_earnings, item_deductions)
       VALUES (${emp.empId}, '${ym}', 26, 24, 1, 1, 0, 30000, 12000, 42000, 1500, 1500, 40500, 'processed', 0, 0, 0, 0, 0, 0, 0)`);
  sql(`INSERT INTO payrolls (employee_id, month_year, total_working_days, present_days, absent_days, leave_days, lwp_days, basic_amount, gross_earned, total_deduction, net_salary, payment_status, late_count, late_deduction_days, is_held, late_deduction_amount, loan_deduction, item_earnings, item_deductions)
       VALUES (${emp.empId}, '2025-01', 26, 26, 0, 0, 0, 1, 1, 0, 1, 'unpaid', 0, 0, 0, 0, 0, 0, 0)`); // not processed yet: must not show
  const shift = sql('SELECT id, name FROM duty_shifts ORDER BY id LIMIT 1').split('\t');
  sql(`INSERT INTO duty_roster (employee_id, roster_date, shift_id, is_off) VALUES (${emp.empId}, '${dhaka(1)}', ${shift[0]}, 0)`);
  sql(`UPDATE users SET can_view_payslip=1, can_view_my_ot=1, can_view_roster=1, can_sign_documents=1, can_take_break=1 WHERE id=${emp.uid}`);
  ok((await api(E, '/api/breaks/start', 'POST', { note: 'tea' })).s === 200, 'break started (seed)');
  let r = await ask(E, 'call my_payslip');
  ok(/ANSWER my_payslip/.test(r.reply) && /৪০,৫০০/.test(r.reply), 'My Payslip on: the net pay of the latest published month');
  const frBody = calls[calls.length - 1].body;
  ok(!/2025-01/.test(frBody), 'a month not yet processed (unpaid) is not sent');
  r = await ask(E, `call my_shift {"date":"${dhaka(1)}","days":1}`);
  ok(r.reply.includes(shift[1]), `My Duty Roster on: tomorrow's shift (${shift[1]})`);
  r = await ask(E, 'call my_breaks');
  ok(/ANSWER my_breaks/.test(r.reply) && /চলছে/.test(r.reply), 'Break Time on: today, with the break running now');
  r = await ask(E, 'call my_overtime');
  ok(/ANSWER my_overtime/.test(r.reply), 'My OT on: answered');
  r = await ask(E, 'call my_documents_to_sign');
  ok(/সই করার মতো কোনো কাগজ অপেক্ষায় নেই/.test(r.reply), 'Documents to Sign on: nothing waiting');
  const OTHER = sql("SELECT user_id FROM all_employees WHERE user_id IS NOT NULL AND user_id<>" + emp.uid + " LIMIT 1");
  r = await ask(E, `call my_payslip {"employee_id":${OTHER}}`);
  ok(/৪০,৫০০/.test(r.reply), 'asked for someone else\'s payslip: still the asker\'s own (the API reads the login, not an argument)');

  console.log('--- 2 admin');
  const ADMIN = [
    ['timesheet_corrections_pending', 'timesheet_corrections'], ['hr_reminders', 'hr_operations'], ['disbursement_queue', 'disbursement'],
    ['device_status', 'office_attendance'], ['user_feedback_overview', 'user_feedback'], ['access_review', 'users']
  ];
  for (const [tool] of ADMIN) {
    const n0 = calls.length;
    r = await ask(H, `call ${tool}`);
    ok(calls[n0] && !calls[n0].tools.includes(tool), `no module: ${tool} not offered`);
  }
  // Seed: a correction waiting, probation ending in 10 days, a device seen now, a feedback.
  const proj = sql('SELECT id FROM projects ORDER BY id LIMIT 1');
  sql(`INSERT INTO attendance_corrections (user_id, project_id, attendance_date, requested_check_in_at, remarks, status) VALUES (${emp.uid}, ${proj}, '${dhaka(-1)}', '${dhaka(-1)} 09:05:00', 'forgot to punch ${tag}', 'pending')`);
  sql(`INSERT INTO hr_employee_service (employee_id, probation_end_date) VALUES (${emp.empId}, '${dhaka(10)}') ON DUPLICATE KEY UPDATE probation_end_date='${dhaka(10)}', confirmation_date=NULL`);
  sql(`INSERT INTO zk_devices (name, ip_address, is_active, company_id, last_seen_at, connection, pin_mode) VALUES ('Gate ${tag}', '10.9.9.9', 1, 1, NOW(), 'lan', 'shared')`);
  sql(`UPDATE users SET can_give_feedback=1 WHERE id=${emp.uid}`);
  ok((await api(E, '/api/feedback', 'POST', { rating: 2, kind: 'general', message: `slow on phone ${tag}` })).s < 300, 'feedback sent (seed)');
  for (const [, mod] of ADMIN) grant(hr.uid, mod);
  layer(hr.uid, 'hr_operations', 'reminders_receive');
  H = await relogin(hr);
  r = await ask(H, 'call timesheet_corrections_pending');
  ok(r.reply.includes(emp.name), 'Timesheet Corrections: the waiting request, with the name');
  r = await ask(H, 'call hr_reminders {"kind":"probation"}');
  ok(r.reply.includes(emp.name), 'HR reminders: probation ending in 10 days');
  r = await ask(H, 'call disbursement_queue');
  ok(/ANSWER disbursement_queue/.test(r.reply) && /bill claim|অপেক্ষায় কোনো/.test(r.reply), 'Disbursement: the queue');
  r = await ask(H, 'call device_status');
  ok(r.reply.includes(`Gate ${tag}`) && /online/.test(r.reply), 'Office Attendance: the device, online');
  ok(!calls[calls.length - 1].body.includes('10.9.9.9'), "the device's IP address is not sent to Gemini");
  r = await ask(H, 'call user_feedback_overview');
  ok(r.reply.includes(`slow on phone ${tag}`), 'User Feedback: the waiting comment');

  console.log('--- 3 access review');
  r = await ask(H, 'call access_review {"module":"hr_operations"}');
  ok(r.reply.includes(hr.name) && r.reply.includes('reminders_receive'), 'who has hr_operations: this HR account and its layer');
  r = await ask(H, `call access_review {"person":"${emp.name}"}`);
  ok(r.reply.includes(emp.name) && /কোনো Admin Panel module নেই/.test(r.reply), "one account's access: the employee has no Admin module");
  r = await ask(H, 'call access_review');
  ok(/Account/.test(r.reply), 'summary by role');
  ok(!calls.slice(-2).some((c) => c.body.includes('System Admin')), "an Admin never gets the Superadmin's account (name not sent)");
  r = await ask(H, 'call access_review {"person":"System Admin"}');
  ok(/পাওয়া যায়নি/.test(r.reply), 'asking an Admin about the Superadmin: not found');
  for (const tool of ['online_users', 'system_status']) {
    const n0 = calls.length;
    r = await ask(H, `call ${tool}`);
    ok(calls[n0] && !calls[n0].tools.includes(tool), `${tool}: not offered to an Admin, even with Users`);
  }
  const hp = await ask(H, 'ekhon ke ke online');
  ok(/অনুমতি/.test(hp.reply) || /NOT OFFERED/.test(hp.reply), 'an Admin asking "ke online" in words: refused');

  console.log('--- 4 superadmin');
  r = await ask(S, 'call online_users');
  const onBody = calls[calls.length - 1].body;
  ok(/ANSWER online_users/.test(r.reply) && /online/.test(r.reply), 'online now');
  ok(!/"ip"/.test(onBody) && !onBody.includes('admin@credence.test'), 'no IP address or login sent to Gemini');
  r = await ask(S, 'call system_status');
  const stBody = calls[calls.length - 1].body;
  ok(/Key 1/.test(r.reply), 'system status: Gemini keys by number');
  ok(!stBody.includes('test-key-1') && !stBody.includes('test-key-2'), 'no part of a key is sent anywhere in the call');
  ok(stBody.includes(`Gate ${tag}`) || /device/i.test(r.reply), 'system status: the devices');

  console.log('--- 5 local engine (every key used up)');
  quotaAll = true;
  await ask(S, 'call online_users quota ' + tag);
  quotaAll = false;
  const loc = async (tok, q) => { const x = await ask(tok, q); return x; };
  r = await loc(E, 'kal amar kon shift');
  ok(r.j.engine === 'local' && r.reply.includes(shift[1]), '"kal amar kon shift" -> tomorrow\'s shift (local)');
  r = await loc(E, 'amar ei maser payslip dekhao');
  ok(/৪০,৫০০/.test(r.reply), '"amar ei maser payslip" -> the payslip (local)');
  r = await loc(E, 'ajke amar break koto baki');
  ok(/চলছে/.test(r.reply), '"ajke amar break koto baki" -> today\'s break (local)');
  r = await loc(H, 'kar probation shesh hocche');
  ok(r.reply.includes(emp.name), '"kar probation shesh hocche" -> HR reminders (local)');
  r = await loc(H, 'kar kache hr operations er access ache');
  ok(r.reply.includes(hr.name), '"kar kache hr operations er access" -> access review (local)');
  r = await loc(H, 'ekhon ke ke online');
  ok(/অনুমতি/.test(r.reply), '"ekhon ke ke online" for an Admin -> no access (local)');
  r = await loc(S, 'ekhon ke ke online');
  ok(/online/.test(r.reply) && !/অনুমতি/.test(r.reply), '"ekhon ke ke online" for the Superadmin -> who is online (local)');
  const off = await person(S, tag + 'x', 'off');
  r = await loc(off.auth.token, 'amar ei maser payslip dekhao');
  ok(/\*\*My Payslip\*\* আপনার account-এ চালু নেই/.test(r.reply), 'switch off: the answer names the feature (local)');
  r = await loc(off.auth.token, 'kal amar kon shift');
  ok(/My Duty Roster/.test(r.reply) && !/আসসালামু/.test(r.reply), '"…shift" is not read as a greeting ("hi" inside "shift")');

  // cleanup of seeded rows that other tests count
  sql(`DELETE FROM zk_devices WHERE name='Gate ${tag}'`);
  sql("DELETE FROM assistant_learned WHERE question LIKE 'call %'");
  stub.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();

