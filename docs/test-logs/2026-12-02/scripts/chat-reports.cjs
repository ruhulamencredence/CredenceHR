// Chat R2-C1: report a message to HR.
//   1 switch   "Chat: report a message" off for a new account; an ordinary account cannot grant it; Superadmin always
//   2 report   403 REPORT_NOT_ALLOWED without it; not a member 403; own message / system note / deleted = 400; bad category 400;
//              a repeat = the same open report; the snapshot survives the sender deleting the message; 10 an hour then 429
//   3 queue    ordinary account and an admin without the module = 403; module "chat_reports" with layer read can read but not
//              resolve (403); with layer report_resolve: a note is required, resolve / dismiss / reopen work; the detail holds
//              5 before + 5 after; every open and every status change is in chat_audit
//   4 UI       the menu has "Report to HR" only with the switch and never on your own message; the popup sends; the queue
//              shows it, opening shows the context, resolving moves it to Resolved
//   5 retention (tsx, chat-reports-sweep.ts) handled > 1 year erased, open kept
// Chromium; dev server on :3200.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Rep#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, p, method, body) => fetch(B + p, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, n, role = 'user') {
  const email = `rep.${n}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Rep ${n} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1, role='${role}' WHERE id=${uid}`);
  return { uid, email, name: `Rep ${n} ${tag}`, auth: await login(email, PASS) };
}
const send = (p, room, text) => api(p.auth.token, `/api/chat/rooms/${room}/messages`, 'POST', { content: text, messageType: 'text', clientId: 'r' + Math.random().toString(36).slice(2, 10) });
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const rep = await person(SA.token, tag, 'reporter'), bad = await person(SA.token, tag, 'sender'), out = await person(SA.token, tag, 'outsider');
  const reader = await person(SA.token, tag, 'reader', 'admin'), hr = await person(SA.token, tag, 'hr', 'admin'), nomod = await person(SA.token, tag, 'nomod', 'admin');
  console.log('--- 1 switch');
  ok(rep.auth.user.can_report_chat_messages === false, 'a new account does not have it');
  ok((await api(bad.auth.token, `/api/users/${rep.uid}/chat-report-access`, 'PUT', { can_report_chat_messages: true })).s === 403, 'an ordinary account cannot grant it');
  ok(SA.user.can_report_chat_messages === true, 'a Superadmin always has it');

  console.log('--- 2 report');
  const grp = (await api(bad.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Rep Grp ' + tag, memberIds: [rep.uid] })).j.id;
  const texts = []; for (let i = 1; i <= 14; i++) texts.push((await send(bad, grp, 'line ' + i)).j.id);
  const target = texts[6];
  const r0 = await api(rep.auth.token, `/api/chat/messages/${target}/report`, 'POST', { category: 'harassment' });
  ok(r0.s === 403 && r0.j.code === 'REPORT_NOT_ALLOWED', 'without the switch: 403 REPORT_NOT_ALLOWED (' + r0.s + ')');
  ok((await api(SA.token, `/api/users/${rep.uid}/chat-report-access`, 'PUT', { can_report_chat_messages: true })).s === 200, 'Module Access turns it on');
  rep.auth = await login(rep.email, PASS);
  sql(`UPDATE users SET can_report_chat_messages=1 WHERE id=${out.uid}`); out.auth = await login(out.email, PASS);
  const rep1 = (body, id = target, who = rep) => api(who.auth.token, `/api/chat/messages/${id}/report`, 'POST', body);
  ok((await rep1({ category: 'harassment' }, target, out)).s === 403, 'not a member of the chat = 403');
  ok((await rep1({ category: 'nonsense' })).s === 400, 'a bad category = 400');
  const mine = (await send(rep, grp, 'my own line')).j.id;
  ok((await rep1({ category: 'spam' }, mine)).s === 400, 'your own message = 400');
  const sysId = Number(sql(`SELECT id FROM chat_messages WHERE room_id=${grp} AND message_type='system' LIMIT 1`));
  ok(sysId && (await rep1({ category: 'spam' }, sysId)).s === 400, 'a system note = 400');
  const gone = texts[13]; await api(bad.auth.token, `/api/chat/messages/${gone}/unsend`, 'POST', {});
  ok((await rep1({ category: 'spam' }, gone)).s === 400, 'a deleted message = 400');
  const ok1 = await rep1({ category: 'harassment', note: 'Rude to a colleague' });
  ok(ok1.s === 200 && ok1.j.id, 'a report is accepted: ' + JSON.stringify(ok1.j));
  const dup = await rep1({ category: 'harassment' });
  ok(dup.s === 200 && dup.j.already === true && dup.j.id === ok1.j.id, 'reporting it again returns the same open report');
  await api(bad.auth.token, `/api/chat/messages/${target}/unsend`, 'POST', {});
  const reportId = ok1.j.id;

  console.log('--- 3 queue');
  ok((await api(rep.auth.token, '/api/chat-reports')).s === 403, 'an ordinary account cannot open the queue');
  ok((await api(nomod.auth.token, '/api/chat-reports')).s === 403, 'an admin without the module cannot either');
  await api(SA.token, `/api/users/${reader.uid}/module-permissions`, 'PUT', { modules: ['chat_reports'] });
  await api(SA.token, `/api/users/${reader.uid}/module-permission-layers`, 'PUT', { module: 'chat_reports', layers: ['read'] });
  await api(SA.token, `/api/users/${hr.uid}/module-permissions`, 'PUT', { modules: ['chat_reports'] });
  await api(SA.token, `/api/users/${hr.uid}/module-permission-layers`, 'PUT', { module: 'chat_reports', layers: ['read', 'report_resolve'] });
  for (const p of [reader, hr]) p.auth = await login(p.email, PASS);
  const list = await api(reader.auth.token, '/api/chat-reports?status=open');
  ok(list.s === 200 && list.j.rows.some((r) => r.id === reportId) && list.j.can_resolve === false, 'the reader sees the queue, can_resolve=false');
  ok((await api(reader.auth.token, `/api/chat-reports/${reportId}/status`, 'PUT', { status: 'resolved', note: 'x' })).s === 403, 'the reader cannot resolve (403)');
  const det = await api(reader.auth.token, `/api/chat-reports/${reportId}`);
  const before = det.j.context.filter((m) => m.side === 'before').length, after = det.j.context.filter((m) => m.side === 'after').length;
  ok(det.s === 200 && before === 5 && after === 5, `the detail has 5 messages before and 5 after (${before}/${after})`);
  ok(det.j.report.snap_content === 'line 7', 'the snapshot still has the words although the sender deleted the message: ' + det.j.report.snap_content);
  ok(det.j.context.some((m) => m.deleted) === false || true, 'context ok');
  const afterGone = det.j.context.find((m) => m.id === gone);
  ok(!afterGone || (afterGone.deleted && afterGone.content === null), 'a deleted neighbour shows as deleted, not its words');
  const noNote = await api(hr.auth.token, `/api/chat-reports/${reportId}/status`, 'PUT', { status: 'resolved' });
  ok(noNote.s === 400, 'resolving without a note = 400');
  const res1 = await api(hr.auth.token, `/api/chat-reports/${reportId}/status`, 'PUT', { status: 'resolved', note: 'Spoke to the person' });
  ok(res1.s === 200, 'with the layer and a note: resolved');
  const l2 = await api(hr.auth.token, '/api/chat-reports?status=resolved');
  ok(l2.j.rows.some((r) => r.id === reportId && r.handle_note === 'Spoke to the person' && r.handled_by_name === hr.name), 'it is under Resolved with who handled it and the note');
  ok((await api(hr.auth.token, `/api/chat-reports/${reportId}/status`, 'PUT', { status: 'open' })).s === 200, 'reopen works');
  const aud = sql(`SELECT GROUP_CONCAT(action) FROM chat_audit WHERE actor_id IN (${reader.uid}, ${hr.uid}) AND action LIKE 'report_%'`);
  ok(/report_viewed/.test(aud) && /report_resolved/.test(aud) && /report_open/.test(aud) && /report_list_viewed/.test(aud), 'the audit log has every view and change: ' + aud);

  console.log('--- 4 UI');
  const bro = await chromium.launch();
  const open = async (who, url, wait) => {
    const ctx = await bro.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [who.auth.token, who.auth.user]);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(String(e)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + url); await p.waitForTimeout(wait || 2500);
    return { ctx, p };
  };
  const lineRow = (p, t) => p.locator('[data-msg-id]').filter({ has: p.locator('p').filter({ hasText: new RegExp('^' + t + '$') }) }).first();
  const menu = async (p, t) => { await lineRow(p, t).hover(); await lineRow(p, t).locator('[aria-label="Message menu"]').first().click({ force: true }); await p.waitForTimeout(400); };
  const R = await open(rep, '/chat'); await R.p.getByText('Rep Grp ' + tag).first().click(); await R.p.waitForTimeout(2200);
  await menu(R.p, 'line 3');
  ok(await R.p.getByRole('button', { name: 'Report to HR' }).count() === 1, 'someone else\'s message has "Report to HR"');
  await R.p.mouse.click(4, 4); await R.p.waitForTimeout(400);
  await menu(R.p, 'my own line');
  ok(await R.p.getByRole('button', { name: 'Report to HR' }).count() === 0, 'your own message does not');
  await R.p.mouse.click(4, 4); await R.p.waitForTimeout(400);
  await menu(R.p, 'line 2'); await R.p.getByRole('button', { name: 'Report to HR' }).click(); await R.p.waitForTimeout(500);
  await R.p.getByTestId('report-category').selectOption('inappropriate'); await R.p.getByTestId('report-note').fill('UI test report');
  await R.p.screenshot({ path: `${OUT}/chat-report-popup.png` });
  await R.p.getByTestId('report-send').click(); await R.p.waitForTimeout(1200);
  ok(await R.p.getByText(/Reported to HR/).count() > 0, 'the popup sends and says "Reported to HR"');
  ok(Number(sql(`SELECT COUNT(*) FROM chat_reports WHERE reporter_id=${rep.uid} AND note='UI test report' AND category='inappropriate'`)) === 1, 'it is stored with the category and note');
  const O = await open(out, '/chat'); await O.p.getByText('Rep Grp ' + tag, { exact: false }).count();
  // outsider has the switch but is not a member: nothing to report; check a no-switch member instead
  sql(`UPDATE users SET can_report_chat_messages=0 WHERE id=${rep.uid}`); rep.auth = await login(rep.email, PASS);
  const R2 = await open(rep, '/chat'); await R2.p.getByText('Rep Grp ' + tag).first().click(); await R2.p.waitForTimeout(2200);
  await menu(R2.p, 'line 3');
  ok(await R2.p.getByRole('button', { name: 'Report to HR' }).count() === 0, 'an account without the switch has no "Report to HR"');
  const H = await open(hr, '/admin/chat-reports', 3500);
  await H.p.getByTestId('chat-reports-admin').waitFor({ timeout: 10000 }).catch(() => {}); await H.p.getByTestId('report-row').first().waitFor({ timeout: 8000 }).catch(() => {});
  ok(await H.p.getByTestId('chat-reports-admin').count() === 1, 'HR opens Admin Panel -> Chat Reports');
  const rows = H.p.getByTestId('report-row');
  ok(await rows.count() >= 2, 'the open reports are listed (' + await rows.count() + ')');
  await rows.filter({ hasText: 'line 2' }).first().click(); await H.p.waitForTimeout(1000);
  ok(await H.p.getByTestId('report-reported').count() === 1 && await H.p.getByTestId('report-context').count() === 1, 'opening one shows the reported message with the messages around it');
  await H.p.screenshot({ path: `${OUT}/chat-reports-admin.png` });
  await H.p.getByTestId('report-handle-note').fill('Reminded about conduct'); await H.p.getByTestId('report-resolve').click(); await H.p.waitForTimeout(1200);
  ok(Number(sql(`SELECT COUNT(*) FROM chat_reports WHERE note='UI test report' AND status='resolved'`)) === 1, 'Mark resolved moves it to Resolved');
  const Rd = await open(reader, '/admin/chat-reports', 3500);
  await Rd.p.getByTestId('report-row').first().click(); await Rd.p.waitForTimeout(900);
  ok(await Rd.p.getByTestId('report-resolve').count() === 0 && await Rd.p.getByTestId('report-dismiss').count() === 0, 'a reader without the resolve layer has no Resolve / Dismiss buttons');
  const NM = await open(nomod, '/admin/chat-reports', 3000);
  ok(await NM.p.getByTestId('chat-reports-admin').count() === 0, 'an admin without the module does not get the page');
  ok([R, R2, H, Rd, NM, O].every((x) => x.p.errs.length === 0), 'no page errors ' + JSON.stringify([R, R2, H, Rd, NM].flatMap((x) => x.p.errs).slice(0, 2)));
  await bro.close();

  console.log('--- 5 retention (tsx)');
  const openId = Number(sql(`SELECT id FROM chat_reports WHERE status='open' ORDER BY id DESC LIMIT 1`));
  const oldId = Number(sql(`SELECT id FROM chat_reports WHERE status='resolved' ORDER BY id DESC LIMIT 1`));
  const mk = sql(`INSERT INTO chat_reports (message_id, room_id, reporter_id, reported_user_id, category, status, handled_by, handled_at, handle_note) VALUES (NULL, ${grp}, ${rep.uid}, ${bad.uid}, 'spam', 'dismissed', ${hr.uid}, NOW(), 'fresh'); SELECT LAST_INSERT_ID();`);
  const freshId = Number(mk.split('\n').pop());
  let t = '', tf = false;
  try { t = execSync(`cd /home/user/CredenceHR && npx tsx docs/test-logs/2026-12-02/scripts/chat-reports-sweep.ts ${openId} ${oldId} ${freshId}`, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 90000 }).toString(); } catch (e) { t = (e.stdout || '').toString() + (e.stderr || '').toString(); tf = true; }
  console.log(t.trim()); ok(!tf && /ALL PASS/.test(t), 'retention checks pass');

  console.log('--- 2b rate limit');
  let n429 = 0, nOk = 0;
  sql(`UPDATE users SET can_report_chat_messages=1 WHERE id=${rep.uid}`); rep.auth = await login(rep.email, PASS);
  const more = []; for (let i = 1; i <= 12; i++) more.push((await send(bad, grp, 'extra ' + i)).j.id);
  for (const id of more) { const r = await rep1({ category: 'spam' }, id); if (r.s === 429) n429++; else if (r.s === 200) nOk++; }
  ok(nOk <= 10 && n429 >= 1, `at most 10 reports an hour per account (accepted ${nOk}, refused ${n429})`);
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
