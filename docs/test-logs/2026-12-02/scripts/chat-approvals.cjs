// Chat 3.3: the Approvals sheet in Chat (Module Access -> Chat: approvals).
//   1 switch   no button without the switch; Module Access turns it on; a Superadmin always has it
//   2 approve  a reliever approves a leave request from Chat — the request really moves on to the next
//              approver (the normal flow), the badge and the row go away
//   3 reject   rejecting needs a reason; with one it is saved (the leave is rejected, the employee sees it)
//   4 empty    nothing waiting -> says so
//   5 closer   a request that needs more than yes/no (a bill claim) has no Approve/Reject here, only a way
//              to the full Approve Application page
// Dev server on :3200.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Appr#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method, body) => fetch(B + path, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, kind) {
  const email = `apr.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Apr ${kind} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2023-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1, can_view_leave_application=1, can_view_my_leave=1 WHERE id=${uid}`);
  sql(`INSERT INTO leave_balances (user_id, casual_leave, sick_leave) VALUES (${uid}, 10, 10) ON DUPLICATE KEY UPDATE casual_leave=10`);
  return { uid, email, name: `Apr ${kind} ${tag}`, auth: await login(email, PASS) };
}
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const x = await person(SA.token, tag, 'x'); const y = await person(SA.token, tag, 'y');
  const apply = (n, purpose) => api(x.auth.token, '/api/leave-applications', 'POST', { leave_type: 'casual', start_date: day(n), end_date: day(n), purpose, reliever_id: y.uid });
  const a1 = await apply(150, 'approve me'); const a2 = await apply(160, 'reject me');
  ok(a1.s === 200 && a2.s === 200, 'two leave applications wait for the reliever (' + a1.s + ', ' + a2.s + ')');

  const b = await chromium.launch();
  const open = async (auth, route) => {
    const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [auth.token, auth.user]);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(String(e)));
    if (route) await p.route('**/api/my-approvals', route);
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + '/chat'); await p.waitForTimeout(3000);
    return { ctx, p };
  };

  console.log('--- 1 switch');
  ok(y.auth.user.can_use_chat_approvals === false, 'a new account does not have the switch');
  { const { ctx, p } = await open(y.auth); ok(await p.getByTestId('chat-approvals-button').count() === 0, 'no Approvals button without it'); await ctx.close(); }
  const put = await fetch(B + `/api/users/${y.uid}/chat-approvals-access`, { method: 'PUT', headers: { ...J, authorization: 'Bearer ' + SA.token }, body: JSON.stringify({ can_use_chat_approvals: true }) });
  ok(put.status === 200, 'Module Access turns it on');
  const y2 = await login(y.email, PASS);
  ok(y2.user.can_use_chat_approvals === true, 'the account now has it');
  { const { ctx, p } = await open(SA); ok(await p.getByTestId('chat-approvals-button').count() === 1, 'a Superadmin has the button without any switch'); await ctx.close(); }

  console.log('--- 2 approve');
  const Y = await open(y2);
  ok((await Y.p.getByTestId('chat-approvals-badge').innerText()) === '2', 'the badge counts the 2 waiting requests');
  await Y.p.getByTestId('chat-approvals-button').click(); await Y.p.waitForTimeout(1200);
  const rows = Y.p.getByTestId('chat-approval-row');
  ok(await rows.count() === 2, 'two rows');
  const first = rows.filter({ hasText: x.name }).first();
  const txt = await rows.first().innerText();
  ok(/leave — reliever/i.test(txt) && new RegExp(x.name).test(txt) && /Casual/.test(txt), 'a row says what it is, who asked and the leave');
  await Y.p.screenshot({ path: `${OUT}/chat-approvals-sheet.png` });
  await rows.filter({ hasText: day(150) }).getByTestId('chat-approval-approve').click(); await Y.p.waitForTimeout(1800);
  ok(await rows.count() === 1, 'the approved row goes away');
  ok(await Y.p.getByText('Approved.').count() === 1, '"Approved." is shown');
  const next = await api(SA.token, '/api/my-approvals');
  ok((next.j || []).some((i) => /Casual/.test(i.source_label || '') && i.requested_by_name === x.name && i.source_label.includes(day(150))), 'the request really moved on to the next approver (in their list)');

  console.log('--- 3 reject');
  const row2 = rows.first();
  await row2.getByTestId('chat-approval-reject').click(); await Y.p.waitForTimeout(300);
  await row2.getByTestId('chat-approval-confirm-reject').click(); await Y.p.waitForTimeout(500);
  ok(await Y.p.getByText(/Write why you are rejecting/).count() === 1, 'without a reason: refused with a hint');
  ok(await rows.count() === 1, '…and nothing was decided');
  await row2.getByTestId('chat-approval-reason').fill('Team is short that week');
  await row2.getByTestId('chat-approval-confirm-reject').click(); await Y.p.waitForTimeout(1800);
  ok(await Y.p.getByText('Rejected.').count() === 1, 'with a reason: Rejected.');
  const mine = await api(x.auth.token, '/api/leave-applications/mine');
  const list = mine.j.items || mine.j;
  const rej = list.find((l) => String(l.start_date || '').startsWith(day(160)));
  ok(rej && /reject/i.test(JSON.stringify(rej)), 'the employee sees the leave as rejected (' + (rej ? rej.status : 'not found') + ')');

  console.log('--- 4 empty');
  ok(await Y.p.getByTestId('chat-approvals-empty').count() === 1, 'nothing waiting: it says so');
  await Y.p.keyboard.press('Escape'); await Y.p.waitForTimeout(500);
  ok(await Y.p.getByTestId('chat-approvals-badge').count() === 0, 'the badge is gone');
  ok(Y.p.errs.length === 0, 'no page errors ' + JSON.stringify(Y.p.errs.slice(0, 2)));
  await Y.ctx.close();

  console.log('--- 5 needs a closer look');
  const fake = { id: 987001, source_type: 'bill_claim', source_id: 5, source_label: 'Conveyance — 5 bills', source_amount: 1850, requested_by: 1, requested_by_name: 'Fake Claimant', requested_by_info: { designation: 'Engineer', department: 'HR', employee_code: null }, current_step: 1, total_steps: 2, created_at: new Date().toISOString() };
  const Z = await open(y2, (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify([fake]) }));
  await Z.p.evaluate(() => { window.__opened = []; window.addEventListener('credence:open-self-service', (e) => window.__opened.push(e.detail)); });
  await Z.p.getByTestId('chat-approvals-button').click(); await Z.p.waitForTimeout(1000);
  const zr = Z.p.getByTestId('chat-approval-row');
  ok(await zr.count() === 1 && /bill claim/i.test(await zr.innerText()) && /1,850/.test(await zr.innerText()), 'the bill claim is listed with its amount');
  ok(await zr.getByTestId('chat-approval-approve').count() === 0 && await zr.getByTestId('chat-approval-reject').count() === 0, 'no Approve / Reject here for it');
  await Z.p.screenshot({ path: `${OUT}/chat-approvals-closer-look.png` });
  await zr.getByTestId('chat-approval-open-full').click(); await Z.p.waitForTimeout(500);
  ok(JSON.stringify(await Z.p.evaluate(() => window.__opened)) === '["approveApplications"]', 'it opens the full Approve Application page');
  await Z.ctx.close();
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
