// AI Assistant — phase 1: question log + 👍/👎 + Assistant Insights, saving Gemini quota, flexible reports.
// Gemini is a local stub (GOOGLE_GEMINI_BASE_URL) so the test can see every call and choose the answer.
// Start the dev server with /tmp/claude-0/up-gemini2.sh (GEMINI_API_KEYS=test-key-1,test-key-2, base URL http://127.0.0.1:4599).
//   1 log        every question is logged (engine, tools, outcome), never the answer; 👍/👎 only on your own question
//   2 insights   Admin Panel module "assistant_insights": 403 without it, Superadmin always; keys shown by number only
//   3 quota      tool groups (fewer tools per call), one retry with every tool, local first, 5-minute cache, key 1 used up -> key 2
//   4 reports    employee_custom_report (filters, groups, salary hidden without Payroll), employee_360, compare_periods
//   5 local      every key used up -> the local engine answers the new tools too
//   6 UI         👍/👎 under an answer; the Insights page; its menu item only with the module
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const http = require('http');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Ast#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method, body) => fetch(B + path, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const ask = (tok, message, history) => api(tok, '/api/assistant/chat', 'POST', { message, history: history || [] });
async function person(SA, tag, kind, role) {
  const email = `ast.${kind}.${tag}@credence.test`;
  const dept = Number(sql("SELECT id FROM departments ORDER BY id LIMIT 1"));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Ast ${kind} ${kind}${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2020-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, role='${role || 'user'}', can_use_ai_assistant=1 WHERE id=${uid}`);
  return { uid, empId: e.id, email, name: `Ast ${kind} ${kind}${tag}`, auth: await login(email, PASS) };
}
const grant = (uid, mod) => sql(`INSERT INTO admin_module_permissions (user_id, module_key, company_id) VALUES (${uid}, '${mod}', 1)`);

// ---- the Gemini stub ----
let calls = []; // { key, tools: [names], question }
let quotaKeys = new Set();
const lastUserText = (contents) => {
  for (let i = contents.length - 1; i >= 0; i--) {
    const p = contents[i].parts || [];
    if (contents[i].role === 'user' && p[0] && typeof p[0].text === 'string') return p[0].text;
  }
  return '';
};
const plan = (q, names) => {
  if (/^custom:(.*)$/.test(q)) return { name: 'employee_custom_report', args: JSON.parse(q.slice(7)) };
  if (/^everything about (.+)$/.test(q)) return { name: 'employee_360', args: { employee: /^everything about (.+)$/.exec(q)[1] } };
  if (/^compare /.test(q)) return { name: 'compare_periods', args: { metric: q.split(' ')[1], period_a: '2026-11', period_b: '2026-12' } };
  if (/^widen-test/.test(q)) return names.includes('sim_list') ? { name: 'sim_list', args: {} } : null;
  if (/leave report/.test(q)) return { name: 'company_report', args: { report: 'leave_taken' } };
  return null;
};
const stub = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => (body += c));
  req.on('end', () => {
    const key = req.headers['x-goog-api-key'] || '';
    const j = JSON.parse(body || '{}');
    const names = (j.tools?.[0]?.functionDeclarations || []).map((d) => d.name);
    const q = lastUserText(j.contents || []);
    calls.push({ key, tools: names, question: q, size: body.length });
    if (quotaKeys.has(key) || quotaKeys.has('*')) {
      res.writeHead(429, J);
      return res.end(JSON.stringify({ error: { code: 429, message: 'Resource has been exhausted (e.g. check quota).', status: 'RESOURCE_EXHAUSTED' } }));
    }
    const last = (j.contents || []).slice(-1)[0];
    const fr = last?.parts?.find((p) => p.functionResponse);
    let part;
    if (fr) part = { text: `ANSWER ${fr.functionResponse.name}: ${String(fr.functionResponse.response?.summary || '').slice(0, 300)}` };
    else {
      const p = plan(q, names);
      part = p && names.includes(p.name) ? { functionCall: { name: p.name, args: p.args } } : { text: `plain answer to: ${q}` };
    }
    res.writeHead(200, J);
    res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP' }] }));
  });
});

(async () => {
  await new Promise((r) => stub.listen(4599, '127.0.0.1', r));
  const SA = await login('admin@credence.test', 'ProbePass123');
  const S = SA.token;
  const tag = Date.now().toString(36).slice(-5).replace(/[0-9]/g, (d) => 'abcdefghij'[d]);
  const emp = await person(S, tag, 'emp');            // plain employee: no modules
  const hr = await person(S, tag, 'hr', 'admin');      // HR: hr_operations + reports, no payroll
  grant(hr.uid, 'hr_operations'); grant(hr.uid, 'reports');
  const hrT = (await login(hr.email, PASS)).token;
  const E = emp.auth.token;

  console.log('--- 1 log');
  const before = calls.length;
  let r = await ask(S, 'leave report please ' + tag);
  ok(r.s === 200 && r.j.engine === 'gemini' && Number(r.j.log_id) > 0, 'a Gemini answer comes back with its log id');
  const row = sql(`SELECT engine, IFNULL(fallback,'-'), IFNULL(tools,'-'), outcome, gemini_calls FROM assistant_question_log WHERE id=${r.j.log_id}`).split('\t');
  ok(row[0] === 'gemini' && row[2] === 'company_report' && row[3] === 'answered' && Number(row[4]) === 2, `logged: engine gemini, tool company_report, answered, 2 Gemini calls (${row.join(' | ')})`);
  ok(calls.length - before === 2, 'Gemini was asked twice (pick the tool, write the answer)');
  const cols = sql("SELECT GROUP_CONCAT(COLUMN_NAME) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='admin_ui' AND TABLE_NAME='assistant_question_log'");
  ok(!/reply|answer/.test(cols), `the answer itself is not stored (${cols})`);
  r = await ask(E, 'qqq zzz blorp ' + tag);
  const nm = sql(`SELECT outcome FROM assistant_question_log WHERE id=${r.j.log_id}`);
  ok(nm === 'no_tool', `Gemini answering with no data is logged as "no_tool" (${nm})`);
  const fbOwn = await api(E, '/api/assistant/feedback', 'POST', { id: r.j.log_id, value: -1, note: 'wrong answer' });
  ok(fbOwn.s === 200 && sql(`SELECT CONCAT(feedback,'|',feedback_note) FROM assistant_question_log WHERE id=${r.j.log_id}`) === '-1|wrong answer', '👎 with a note on your own question is saved');
  ok((await api(hrT, '/api/assistant/feedback', 'POST', { id: r.j.log_id, value: 1 })).s === 404, "👍 on someone else's question: not found");
  ok((await api(E, '/api/assistant/feedback', 'POST', { id: r.j.log_id, value: 5 })).s === 400, 'a value other than 1 / -1 / 0 is refused');
  await api(E, '/api/assistant/feedback', 'POST', { id: r.j.log_id, value: 0 });
  ok(sql(`SELECT CONCAT(IFNULL(feedback,'null'),'|',IFNULL(feedback_note,'null')) FROM assistant_question_log WHERE id=${r.j.log_id}`) === 'null|null', '0 takes it back (and the note)');
  await api(E, '/api/assistant/feedback', 'POST', { id: r.j.log_id, value: -1, note: 'wrong answer' });

  console.log('--- 2 insights');
  ok((await api(E, '/api/assistant/insights')).s === 403, 'an employee without the module: 403');
  ok((await api(hrT, '/api/assistant/insights')).s === 403, 'HR with other modules but not this one: 403');
  let ins = await api(S, '/api/assistant/insights?days=1');
  ok(ins.s === 200 && ins.j.totals.total >= 2 && ins.j.totals.gemini >= 1, `Superadmin always sees it (${ins.j.totals?.total} questions today)`);
  ok(ins.j.unanswered.some((x) => x.question === 'qqq zzz blorp ' + tag && x.user_name === emp.name), "the question it couldn't answer is listed with who asked");
  ok(ins.j.disliked.some((x) => x.feedback_note === 'wrong answer'), 'the 👎 is listed with its note');
  ok(ins.j.keys.length === 2 && ins.j.keys.every((k) => /^Key \d$/.test(k.key)) && !JSON.stringify(ins.j.keys).includes('test-key'), 'the Gemini keys are shown by number only — no part of a key');
  grant(hr.uid, 'assistant_insights');
  ok((await api(hrT, '/api/assistant/insights')).s === 200, 'with the module ticked: 200');

  console.log('--- 3 quota');
  const ALL = calls.find((c) => c.tools.length > 40)?.tools.length || 0;
  let n0 = calls.length;
  r = await ask(S, 'leave report for december ' + tag);
  const leaveCall = calls[n0];
  ok(leaveCall && leaveCall.tools.length < 30 && leaveCall.tools.includes('my_leave_balance') && leaveCall.tools.includes('app_help') && !leaveCall.tools.includes('sim_list'),
    `a leave question sends only the leave tools (+ help): ${leaveCall?.tools.length} tools`);
  n0 = calls.length;
  r = await ask(S, 'hmm tell me something nice ' + tag);
  const allCall = calls[n0];
  ok(allCall && allCall.tools.length > 60, `a question of no known topic sends every tool (${allCall?.tools.length})`);
  ok(leaveCall.size < allCall.size / 2, `the leave call is less than half the size (${leaveCall.size} vs ${allCall.size} bytes)`);
  n0 = calls.length;
  r = await ask(S, 'widen-test leave ' + tag);
  const w = calls.slice(n0);
  ok(w.length === 3 && !w[0].tools.includes('sim_list') && w[1].tools.includes('sim_list'), 'nothing fitting in the smaller set: asked once more with every tool, which found it');
  ok(sql(`SELECT CONCAT(fallback,'|',tools) FROM assistant_question_log WHERE id=${r.j.log_id}`) === 'widened|sim_list', 'logged as "widened"');
  n0 = calls.length;
  r = await ask(E, 'amar koydin chuti ache');
  ok(r.j.engine === 'local' && calls.length === n0 && /ছুটি/.test(r.j.reply), 'a built-in question that needs no names or dates is answered locally — Gemini not asked');
  ok(sql(`SELECT fallback FROM assistant_question_log WHERE id=${r.j.log_id}`) === 'local_first', 'logged as "local_first"');
  r = await ask(E, 'amar gotomaser chuti koto chilo');
  ok(r.j.engine === 'gemini', 'a question with a period in it still goes to Gemini');
  n0 = calls.length;
  r = await ask(E, 'hi');
  ok(calls.length === n0 && /আসসালামু আলাইকুম/.test(r.j.reply), 'a greeting: no Gemini call');
  const q1 = 'leave report of this year ' + tag;
  await ask(S, q1);
  n0 = calls.length;
  r = await ask(S, q1);
  ok(r.j.engine === 'cache' && calls.length === n0, 'the same question again within 5 minutes: from the cache, no Gemini call');
  ok(sql(`SELECT CONCAT(engine,'|',tools,'|',outcome) FROM assistant_question_log WHERE id=${r.j.log_id}`) === 'cache|company_report|answered', 'logged as cache (with the tool it used)');
  r = await ask(hrT, q1);
  ok(r.j.engine !== 'cache', "another account's same question is not served from someone else's cache");
  r = await ask(S, q1, [{ role: 'user', text: 'something before' }, { role: 'assistant', text: 'x' }]);
  ok(r.j.engine !== 'cache', 'after a different previous question it is asked again');
  quotaKeys = new Set(['test-key-1']);
  n0 = calls.length;
  r = await ask(S, 'leave report key switch ' + tag);
  const ks = calls.slice(n0).map((c) => c.key);
  ok(r.j.engine === 'gemini' && ks.includes('test-key-1') && ks.includes('test-key-2'), 'key 1 used up -> key 2 answers the same question');
  ins = await api(S, '/api/assistant/insights?days=1');
  const k1 = ins.j.keys[0], k2 = ins.j.keys[1];
  ok(k1.quota_hits_today >= 1 && k1.resting_until && k2.calls_today >= 2 && k2.in_use, `Insights: Key 1 resting (${k1.quota_hits_today} quota hit), Key 2 in use (${k2.calls_today} calls)`);
  quotaKeys = new Set();

  console.log('--- 4 reports');
  const deptName = sql('SELECT name FROM departments ORDER BY id LIMIT 1');
  const cfg = { columns: ['name', 'department', 'gender'], filters: [{ key: 'department', op: 'eq', value: deptName }], group_by: 'gender' };
  const direct = await api(hrT, '/api/hr-ops/reports/run', 'POST', { ...cfg, match: 'all', month: 'current', year: 'current', include_inactive: false });
  const inDept = direct.j.total;
  r = await ask(hrT, 'custom:' + JSON.stringify({ columns: ['name', 'department', 'gender'], filters: [{ key: 'department', op: 'eq', value: deptName }], group_by: 'gender' }));
  ok(r.s === 200 && /ANSWER employee_custom_report/.test(r.j.reply), 'HR: Gemini runs employee_custom_report');
  const total = Number((/Employee report\*\* — ([০-৯]+)/.exec(r.j.reply)?.[1] || '').replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d)));
  ok(total > 0 && total === inDept, `the same count as the Report Builder page with that filter (${total} vs ${inDept})`);
  ok(!r.j.report, 'no PDF / Excel table without "Export Assistant reports"');
  sql(`UPDATE users SET can_export_assistant_reports=1 WHERE id=${hr.uid}`);
  r = await ask(hrT, 'custom:' + JSON.stringify({ ...cfg, limit: '400' }));
  ok(r.j.report && r.j.report.columns.includes('Gender') && r.j.report.rows.length === Math.min(400, inDept), 'with it, the full table comes along for PDF / Excel');
  r = await ask(hrT, 'custom:' + JSON.stringify({ columns: ['name', 'gross_salary'], filters: [{ key: 'service_years', op: 'gte', value: '1' }], limit: '5' }));
  ok(/বেতনের কলামগুলো দেখানো হয়নি/.test(r.j.reply) && !r.j.report.columns.includes('Gross Salary'), 'salary columns are left out for HR without Payroll');
  r = await ask(S, 'custom:' + JSON.stringify({ columns: ['name', 'gross_salary'], sort_by: 'gross_salary', limit: '3' }));
  ok(r.j.report && r.j.report.columns.includes('Gross Salary') && r.j.report.rows.length <= 3, 'Superadmin gets the salary column, top 3 by it');
  const nCall = calls.length;
  await ask(E, 'custom:' + JSON.stringify({ columns: ['name'] }));
  ok(!calls[nCall].tools.includes('employee_custom_report') && !calls[nCall].tools.includes('employee_360'), 'an employee without HR Operations is never offered these tools');
  r = await ask(hrT, `everything about ${emp.name}`);
  ok(/ANSWER employee_360/.test(r.j.reply) && r.j.reply.includes(emp.name) && /যোগদান/.test(r.j.reply), 'employee_360: one person in one answer');
  r = await ask(hrT, `everything about Ast`);
  ok(/জন আছেন — কার তথ্য চান/.test(r.j.reply), 'several people of that name: asks which one');
  r = await ask(S, 'compare attendance');
  ok(/ANSWER compare_periods/.test(r.j.reply) && /Present days/.test(r.j.reply) && /→/.test(r.j.reply), 'compare_periods: attendance, November vs December');
  r = await ask(S, 'compare joiners');
  ok(/New employees/.test(r.j.reply), 'compare_periods: new employees');

  console.log('--- 5 local');
  quotaKeys = new Set(['*']);
  await ask(S, 'leave report all keys gone ' + tag);
  quotaKeys = new Set();
  n0 = calls.length;
  r = await ask(hrT, `${emp.name.split(' ').slice(-1)[0]} er sob tottho dao`);
  ok(r.j.engine === 'local' && calls.length === n0, 'every key resting: the local engine answers');
  ok(r.j.reply.includes(emp.name) && /যোগদান/.test(r.j.reply), `"<name> er sob tottho dao" -> employee_360 locally`);
  r = await ask(E, `everything about ${hr.name.split(' ').slice(-1)[0]}`);
  ok(r.j.reply.includes(hr.name) && !/যোগদান|অনুমতি/.test(r.j.reply), 'an employee asking "everything about <name>" gets the Directory entry, not the HR profile'); if (!r.j.reply.includes(hr.name)) console.log(r.j);
  r = await ask(S, 'gotomaser sathe ei maser hajira tulona koro');
  ok(/বনাম/.test(r.j.reply) && /Present days/.test(r.j.reply), '"gotomaser sathe ei maser hajira tulona" -> compare_periods locally'); if (!/বনাম/.test(r.j.reply)) console.log(r.j);
  r = await ask(S, 'gotobochorer sathe ei bochorer notun join tulona');
  ok(/New employees/.test(r.j.reply) && /বনাম/.test(r.j.reply), '"... notun join tulona" -> joiners, last year vs this year'); if (!/New employees/.test(r.j.reply)) console.log(r.j);
  ins = await api(S, '/api/assistant/insights?days=1');
  ok(ins.j.fallbacks.some((f) => f.reason === 'keys_resting') && ins.j.fallbacks.some((f) => f.reason === 'quota'), 'Insights shows why Gemini did not answer (quota / keys resting)');

  console.log('--- 6 UI');
  const browser = await chromium.launch();
  const open = async (who, path) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [who.token, who.user]);
    const p = await ctx.newPage();
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + path);
    return p;
  };
  const page = await open(SA, '/admin/assistant-insights');
  await page.waitForSelector('[data-testid="insights-totals"]', { timeout: 40000 });
  ok(await page.locator('[data-testid="insights-keys"] li').count() === 2, 'the page lists both keys');
  await page.click('[data-testid="insights-days-1"]');
  await page.waitForTimeout(1000);
  ok(await page.locator('[data-testid="insights-unanswered"]').getByText('qqq zzz blorp ' + tag).count() === 1, "the question it couldn't answer is on the page");
  await page.screenshot({ path: `${OUT}/assistant-insights.png`, fullPage: true });
  await page.click('[data-testid="insights-tab-disliked"]');
  ok(await page.locator('[data-testid="insights-disliked"]').getByText('wrong answer').count() >= 1, 'the 👎 tab shows the note');
  const E2 = await login(emp.email, PASS);
  const p2 = await open(E2, '/');
  await p2.waitForTimeout(3000);
  ok(await p2.getByText('Assistant Insights').count() === 0, 'an employee sees no Assistant Insights anywhere');
  await p2.locator('[aria-label="Open CredenceHR AI Assistant"]').first().click();
  const box = p2.locator('textarea[placeholder^="প্রশ্ন লিখুন"]');
  await box.waitFor({ timeout: 15000 });
  await box.fill('amar koydin chuti ache');
  await box.press('Enter');
  await p2.waitForSelector('[data-testid="assistant-feedback"]', { timeout: 20000 });
  await p2.locator('[data-testid="assistant-feedback"] button[aria-label="Not helpful"]').last().click();
  await p2.locator('[data-testid="assistant-feedback"] input').last().fill('ui note');
  await p2.screenshot({ path: `${OUT}/assistant-feedback.png` });
  await p2.locator('[data-testid="assistant-feedback"] button[type="submit"]').last().click();
  await p2.waitForTimeout(1000);
  ok(sql(`SELECT feedback_note FROM assistant_question_log WHERE user_id=${emp.uid} ORDER BY id DESC LIMIT 1`) === 'ui note', '👎 + note from the chat is saved on that question');
  ok(await p2.getByText('ধন্যবাদ, জানানো হয়েছে।').count() === 1, 'the chat says thanks');
  await browser.close();

  stub.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
