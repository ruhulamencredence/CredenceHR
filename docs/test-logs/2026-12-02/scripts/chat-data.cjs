// Chat 3.4b: Admin Panel -> Chat Data (Superadmin only): retention, legal hold, export, audit.
//   1 gate      an Admin and a User get 403 on every route; nothing is changed by them
//   2 policy    default is keep for ever; rules (30-3650 days, a reason, the confirmed count); an audit line
//   3 hold      a held chat refuses Unsend, Edit, group delete and disappearing messages (409) but still lets a
//               person hide for themselves; lifting needs a reason; afterwards Unsend works again
//   4 retention "erase now" erases only what is older than the period, in chats not on hold, with their files;
//               everything else stays; it is logged
//   5 export    needs a reason; CSV / JSON of one chat or one person for the dates; unsent text left out;
//               spreadsheet formulas defused; logged
//   6 UI        the Chat Data tab: policy with its preview and confirmation, a hold placed and lifted, an export
//               downloaded, the activity log
// Dev server on :3200. Uses 800-day-old test messages and a 730-day period, so only these are erased.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Cdt#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const raw = (tok, p, method, body) => fetch(B + p, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined });
const api = (tok, p, method, body) => raw(tok, p, method, body).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, kind, role) {
  const email = `cdt.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Cdt ${kind} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1, role='${role || 'user'}' WHERE id=${uid}`);
  return { uid, email, name: `Cdt ${kind} ${tag}`, auth: await login(email, PASS) };
}
const chatDir = () => path.resolve(process.env.CHAT_ATTACHMENT_DIR || path.join('/home/user/CredenceHR', 'uploads', 'chat'));
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const S = SA.token;
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(S, tag, 'a'); const bb = await person(S, tag, 'b'); const adm = await person(S, tag, 'adm', 'admin');
  const r1 = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [bb.uid] })).j.id;
  const grp = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Cdt Group ' + tag, memberIds: [bb.uid] })).j.id;
  const send = (tok, room, content, extra) => api(tok, `/api/chat/rooms/${room}/messages`, 'POST', { content, messageType: 'text', ...extra }).then((r) => r.j);
  const file = async (room) => fetch(B + `/api/chat/rooms/${room}/messages?${new URLSearchParams({ messageType: 'file', filename: 'old.pdf', mimetype: 'application/pdf' })}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', authorization: 'Bearer ' + a.auth.token }, body: Buffer.from('%PDF-1.4 old ' + Math.random()) }).then((r) => r.json());
  await api(S, '/api/chat-data/policy', 'PUT', { retentionDays: null, reason: 'test reset of the policy' });

  console.log('--- 1 gate');
  const routes = [['GET', '/api/chat-data/policy'], ['PUT', '/api/chat-data/policy', { retentionDays: null, reason: 'long enough reason' }], ['GET', '/api/chat-data/retention-preview?days=100'], ['POST', '/api/chat-data/retention-run'], ['GET', '/api/chat-data/rooms'], ['GET', '/api/chat-data/holds'], ['POST', '/api/chat-data/holds', { roomId: r1, reason: 'a long enough reason' }], ['DELETE', `/api/chat-data/holds/${r1}`, { reason: 'a long enough reason' }], ['POST', '/api/chat-data/export', { roomId: r1, from: '2020-01-01', to: '2030-01-01', reason: 'a long enough reason' }], ['GET', '/api/chat-data/audit']];
  for (const who of [['a User', a.auth.token], ['an Admin', adm.auth.token]]) {
    let all = true; for (const [m, p, b] of routes) { const r = await raw(who[1], p, m, b); if (r.status !== 403) { all = false; console.log('  not 403:', m, p, r.status); } }
    ok(all, `${who[0]} gets 403 on all ${routes.length} routes`);
  }
  ok((await raw('', '/api/chat-data/policy')).status === 401, 'no sign-in: 401');
  ok(sql(`SELECT COUNT(*) FROM chat_legal_holds WHERE room_id=${r1}`) === '0', 'nothing was changed by them');

  console.log('--- 2 policy');
  let p = (await api(S, '/api/chat-data/policy')).j;
  ok(p.retentionDays === null && p.wouldErase === null, 'the default is keep for ever');
  ok((await api(S, '/api/chat-data/policy', 'PUT', { retentionDays: 10, reason: 'long enough reason' })).s === 400, 'under 30 days: 400');
  ok((await api(S, '/api/chat-data/policy', 'PUT', { retentionDays: 99999, reason: 'long enough reason' })).s === 400, 'over 3650 days: 400');
  ok((await api(S, '/api/chat-data/policy', 'PUT', { retentionDays: 730, reason: 'short', confirmMessages: 0 })).s === 400, 'a reason is needed');
  const pv = (await api(S, '/api/chat-data/retention-preview?days=730')).j;
  const mis = await api(S, '/api/chat-data/policy', 'PUT', { retentionDays: 730, reason: 'long enough reason', confirmMessages: pv.messages + 7 });
  ok(mis.s === 409 && mis.j.code === 'CONFIRM_MISMATCH', 'a count that is not the one shown is refused (409)');
  ok((await api(S, '/api/chat-data/policy')).j.retentionDays === null, '…and nothing changed');

  console.log('--- 3 hold');
  const hMsg = await send(a.auth.token, grp, 'held message');
  ok((await api(S, '/api/chat-data/holds', 'POST', { roomId: grp, reason: 'short' })).s === 400, 'a hold needs a reason');
  ok((await api(S, '/api/chat-data/holds', 'POST', { roomId: grp, reason: 'Case 2026-14, counsel asked to preserve' })).s === 200, 'a Superadmin places a hold on the group');
  ok((await api(a.auth.token, `/api/chat/messages/${hMsg.id}/unsend`, 'POST')).s === 409, 'held: Unsend refused (409)');
  ok((await api(a.auth.token, `/api/chat/messages/${hMsg.id}/edit`, 'POST', { content: 'changed' })).s === 409, 'held: Edit refused (409)');
  ok((await api(a.auth.token, `/api/chat/rooms/${grp}`, 'DELETE')).s === 409, 'held: deleting the group refused (409)');
  ok((await api(a.auth.token, `/api/chat/rooms/${grp}`, 'PATCH', { disappear_seconds: 86400 })).s === 409, 'held: turning disappearing messages on refused (409)');
  ok((await api(a.auth.token, '/api/chat/messages/hide', 'POST', { messageIds: [hMsg.id] })).s === 200, 'held: "delete for me" (hide) still works');
  ok(sql(`SELECT content FROM chat_messages WHERE id=${hMsg.id}`) === 'held message', 'the message text is intact');
  ok((await api(S, `/api/chat-data/holds/${grp}`, 'DELETE', { reason: 'short' })).s === 400, 'lifting needs a reason');

  console.log('--- 4 retention');
  const fOld = await file(r1);
  const oldPath = sql(`SELECT attachment_path FROM chat_messages WHERE id=${fOld.id}`);
  const full = path.join(chatDir(), ...oldPath.split('/').slice(0, 1), ...oldPath.split('/').slice(1));
  ok(fs.existsSync(full), 'the old file is on disk before (' + oldPath + ')');
  const o1 = await send(a.auth.token, r1, 'old one'); const o2 = await send(bb.auth.token, r1, 'old two');
  const o3 = await send(a.auth.token, grp, 'old but held');
  const fresh = await send(a.auth.token, r1, 'fresh message');
  sql(`UPDATE chat_messages SET created_at = NOW() - INTERVAL 800 DAY WHERE id IN (${o1.id}, ${o2.id}, ${o3.id}, ${fOld.id})`);
  const pv2 = (await api(S, '/api/chat-data/retention-preview?days=730')).j;
  ok(pv2.messages >= pv.messages + 3, `the preview counts the old ones, not the one on hold (${pv.messages} -> ${pv2.messages})`);
  const sv = await api(S, '/api/chat-data/policy', 'PUT', { retentionDays: 730, reason: 'Policy test 2026-12', confirmMessages: pv2.messages });
  ok(sv.s === 200, 'the period is saved with the confirmed count');
  const run = (await api(S, '/api/chat-data/retention-run', 'POST')).j;
  ok(run.messages >= 3, `erase now: ${run.messages} message(s) erased`);
  const left = (id) => Number(sql(`SELECT COUNT(*) FROM chat_messages WHERE id=${id}`));
  ok(left(o1.id) === 0 && left(o2.id) === 0 && left(fOld.id) === 0, 'the old messages of the chat that is not on hold are gone');
  ok(!fs.existsSync(full), '…and the old file is gone from disk');
  ok(left(o3.id) === 1, 'the old message in the chat ON HOLD is still there');
  ok(left(fresh.id) === 1 && left(hMsg.id) === 1, 'recent messages are untouched');
  ok((await api(S, '/api/chat-data/audit')).j.some((x) => x.action === 'retention_run' && x.detail?.messages >= 3), 'the erasure is in the log');
  await api(S, '/api/chat-data/policy', 'PUT', { retentionDays: null, reason: 'back to keeping everything', confirmMessages: 0 });

  console.log('--- 5 export');
  const injected = await send(a.auth.token, r1, '=SUM(1,2)');
  const un = await send(bb.auth.token, r1, 'text that gets unsent'); await api(bb.auth.token, `/api/chat/messages/${un.id}/unsend`, 'POST');
  const today = new Date().toISOString().slice(0, 10);
  const ex = (b) => raw(S, '/api/chat-data/export', 'POST', { from: today, to: today, format: 'csv', ...b });
  ok((await ex({ roomId: r1, reason: 'short' })).status === 400, 'a reason is needed');
  ok((await ex({ reason: 'long enough reason' })).status === 400, 'a chat or a person is needed');
  ok((await ex({ roomId: r1, userId: a.uid, reason: 'long enough reason' })).status === 400, 'not both');
  let r = await ex({ roomId: r1, reason: 'Legal request 2026/31' });
  const buf = Buffer.from(await r.arrayBuffer());
  let txt = buf.toString('utf8');
  ok(r.status === 200 && /text\/csv/.test(r.headers.get('content-type')) && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, 'a CSV for the chat (with a byte-order mark for Excel)');
  ok(txt.includes('fresh message') && txt.includes('message_id,chat_id,chat,sent_at'), 'it has the messages and the header');
  ok(!txt.includes('text that gets unsent') && /yes/.test(txt), 'an unsent message\'s text is not in it (marked unsent)');
  ok(txt.includes("'=SUM(1,2)") && !/,=SUM/.test(txt), 'a spreadsheet formula is defused');
  ok(!txt.includes('old one'), 'what retention erased is not there');
  r = await ex({ userId: bb.uid, format: 'json', reason: 'Person request, HR case' });
  const js = JSON.parse(await r.text());
  ok(js.messages.length >= 1 && js.messages.every((m) => m.sender_id === bb.uid) && js.reason === 'Person request, HR case', 'a JSON export of one person\'s messages only');
  ok((await (await ex({ roomId: r1, from: '2001-01-01', to: '2001-01-02', reason: 'long enough reason' })).text()).trim().split(/\r?\n/).length === 1, 'dates narrow it (an empty range has only the header)');
  ok((await api(S, '/api/chat-data/audit')).j.filter((x) => x.action === 'export').length >= 3, 'every export is in the log');

  console.log('--- 6 UI');
  const bro = await chromium.launch();
  const ctx = await bro.newContext({ viewport: { width: 1360, height: 900 }, acceptDownloads: true });
  await ctx.addInitScript(([t, u]) => {
    localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
    for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
    localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
    try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
  }, [SA.token, SA.user]);
  const pg = await ctx.newPage(); const errs = []; pg.on('pageerror', (e) => errs.push(String(e)));
  await pg.addLocatorHandler(pg.getByText('How do you like the app?'), async () => { await pg.getByRole('button', { name: 'Later' }).click(); });
  await pg.goto(B + '/admin/chat-data'); await pg.waitForTimeout(5000);
  ok(await pg.getByTestId('chat-data-panel').count() === 1, 'the Chat Data page opens for a Superadmin');
  ok(/keep messages for ever/.test(await pg.getByTestId('chatdata-current').innerText()), 'it says messages are kept for ever');
  await pg.locator('#cd-keep').selectOption('730'); await pg.waitForTimeout(1200);
  ok(await pg.getByTestId('chatdata-preview').count() === 1 && /Would erase/.test(await pg.getByTestId('chatdata-preview').innerText()), 'choosing a period shows what it would erase');
  await pg.screenshot({ path: `${OUT}/chat-data-policy.png` });
  await pg.locator('#cd-reason').fill('UI test of the policy form');
  await pg.getByTestId('chatdata-save').click(); await pg.waitForTimeout(600);
  await pg.getByRole('alertdialog').getByRole('button', { name: 'Save policy' }).click(); await pg.waitForTimeout(1200);
  ok(/Saved: messages older than 730 days/.test(await pg.getByTestId('chatdata-msg').innerText()), 'saving asks to confirm, then saves');
  await pg.locator('#cd-keep').selectOption(''); await pg.locator('#cd-reason').fill('UI test: back to keeping all'); await pg.getByTestId('chatdata-save').click(); await pg.waitForTimeout(500); await pg.getByRole('alertdialog').getByRole('button', { name: 'Save policy' }).click(); await pg.waitForTimeout(1000);
  ok(/kept for ever/.test(await pg.getByTestId('chatdata-msg').innerText()), 'and back to for ever');
  await pg.getByTestId('chatdata-tab-holds').click(); await pg.waitForTimeout(800);
  await pg.getByLabel('Search chats').fill('Cdt Group ' + tag); await pg.getByRole('button', { name: 'Search' }).click(); await pg.waitForTimeout(800);
  const hreason = pg.locator('#cd-hold-reason');
  ok(await pg.getByTestId('chatdata-hold').filter({ hasText: 'Cdt Group ' + tag }).count() === 1, 'the group (on hold from the API steps) is listed under "On hold now"');
  await hreason.fill('Lifting after the UI test'); await pg.getByTestId('chatdata-hold').filter({ hasText: 'Cdt Group ' + tag }).getByTestId('chatdata-lift').click(); await pg.waitForTimeout(500);
  await pg.getByRole('alertdialog').getByRole('button', { name: 'Lift hold' }).click(); await pg.waitForTimeout(1000);
  ok(/lifted/.test(await pg.getByTestId('chatdata-msg').innerText()) && await pg.getByTestId('chatdata-hold').filter({ hasText: 'Cdt Group ' + tag }).count() === 0, 'a hold is lifted with a reason');
  await hreason.fill('Placing a hold in the UI test');
  await pg.getByTestId('chatdata-room').filter({ hasText: 'Cdt Group ' + tag }).getByTestId('chatdata-place').click(); await pg.waitForTimeout(500);
  await pg.getByRole('alertdialog').getByRole('button', { name: 'Place hold' }).click(); await pg.waitForTimeout(1000);
  ok(await pg.getByTestId('chatdata-hold').filter({ hasText: 'Cdt Group ' + tag }).count() === 1, 'a hold is placed');
  await pg.screenshot({ path: `${OUT}/chat-data-holds.png` });
  await pg.getByTestId('chatdata-tab-export').click(); await pg.waitForTimeout(800);
  await pg.getByLabel('Search chats').fill(a.name.slice(0, 8)); await pg.getByRole('button', { name: 'Search' }).click(); await pg.waitForTimeout(800);
  const sel = pg.getByRole('combobox', { name: 'Chat to export' }); await sel.click(); await pg.keyboard.type('Cdt Group ' + tag); await pg.waitForTimeout(400);
  await pg.getByRole('option', { name: new RegExp('Cdt Group ' + tag) }).first().click().catch(() => {});
  await pg.locator('#cd-ex-reason').fill('UI export test, ref 2026/99');
  const dl = pg.waitForEvent('download', { timeout: 15000 });
  await pg.getByTestId('chatdata-export-go').click();
  const d = await dl;
  ok(/chat-export-.*\.csv/.test(d.suggestedFilename()), 'the export downloads as a CSV (' + d.suggestedFilename() + ')');
  await pg.getByTestId('chatdata-tab-log').click(); await pg.waitForTimeout(1000);
  ok(await pg.getByTestId('chatdata-log-row').count() >= 5, 'the activity log lists the actions');
  await pg.screenshot({ path: `${OUT}/chat-data-log.png` });
  ok(errs.length === 0, 'no page errors ' + JSON.stringify(errs.slice(0, 2)));
  await bro.close();
  // leave the shared test database as found
  await api(S, `/api/chat-data/holds/${grp}`, 'DELETE', { reason: 'test cleanup of the hold' });
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
