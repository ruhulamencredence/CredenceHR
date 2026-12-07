// Chat 3.2b: last seen + read-receipt privacy (Module Access -> Chat: last seen & privacy).
//   1 switch    without it the privacy settings are refused (403) and nothing changes from before
//   2 last seen shown only between two accounts that both have the switch, neither hiding it, sharing a chat;
//               hiding is reciprocal; the online list leaves hidden people out
//   3 receipts  read receipts off: others do not get your "read" (no live event, no blue in their ticks, not in
//               "Seen by"), you do not get theirs; your own unread count still works; an account without the
//               switch is unaffected
//   4 UI        the header says "last seen today at …"; the profile popup has the Privacy toggles only with the switch
// Dev server on :3200.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { io } = require('/home/user/CredenceHR/node_modules/socket.io-client');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Prv#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method, body) => fetch(B + path, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function person(SA, tag, kind, privacy) {
  const email = `prv.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Prv ${kind} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1, can_use_chat_privacy=${privacy ? 1 : 0} WHERE id=${uid}`);
  return { uid, email, name: `Prv ${kind} ${tag}`, auth: await login(email, PASS) };
}
const sock = (tok) => new Promise((res) => { const s = io(B, { auth: { token: tok }, transports: ['websocket'] }); s.reads = []; s.on('message_read', (d) => s.reads.push(d)); s.on('connect', () => res(s)); });
const presence = (s) => new Promise((res) => s.emit('presence_list', (ids) => res(ids)));
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA.token, tag, 'a', true); const bb = await person(SA.token, tag, 'b', true); const c = await person(SA.token, tag, 'c', false); const d = await person(SA.token, tag, 'd', true);
  const ab = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [bb.uid] })).j.id;
  const ac = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [c.uid] })).j.id;
  const A = a.auth.token, Bt = bb.auth.token, C = c.auth.token;
  // the account answers must say what it has
  ok(a.auth.user.can_use_chat_privacy === true && c.auth.user.can_use_chat_privacy === false, 'the switch shows in the login answer');

  console.log('--- 1 switch');
  let r = await api(C, '/api/chat/me/privacy', 'PUT', { hideLastSeen: true });
  ok(r.s === 403 && r.j.code === 'PRIVACY_NOT_ALLOWED', 'without the switch: 403');
  ok((await api(C, '/api/chat/me/privacy')).j.enabled === false, 'GET says it is not enabled');
  ok(sql(`SELECT chat_hide_last_seen FROM users WHERE id=${c.uid}`) === '0', 'nothing was changed');
  ok((await api(A, '/api/chat/me/privacy')).j.enabled === true, 'with the switch: enabled');

  console.log('--- 2 last seen');
  const sb = await wait(300) || await sock(Bt); await wait(400); sb.disconnect(); await wait(1200);
  r = await api(A, `/api/chat/last-seen/${bb.uid}`);
  ok(r.j.visible === true && Math.abs(Date.now() - new Date(r.j.lastSeen).getTime()) < 20000, 'A sees B was last online just now');
  ok((await api(A, `/api/chat/last-seen/${c.uid}`)).j.visible === false, 'C has no switch: not shown');
  ok((await api(C, `/api/chat/last-seen/${a.uid}`)).j.visible === false, '…and C sees nobody\'s');
  ok((await api(A, `/api/chat/last-seen/${d.uid}`)).j.visible === false, 'someone you share no chat with: not shown');
  await api(Bt, '/api/chat/me/privacy', 'PUT', { hideLastSeen: true });
  ok((await api(A, `/api/chat/last-seen/${bb.uid}`)).j.visible === false, 'B hides it: A no longer sees');
  ok((await api(Bt, `/api/chat/last-seen/${a.uid}`)).j.visible === false, '…and B does not see A\'s either (both ways)');
  await api(Bt, '/api/chat/me/privacy', 'PUT', { hideLastSeen: false });
  ok((await api(A, `/api/chat/last-seen/${bb.uid}`)).j.visible === true, 'B shows it again: visible again');
  // online list
  const sA = await sock(A); const sB = await sock(Bt); await wait(500);
  ok((await presence(sA)).includes(bb.uid), 'the online list has B');
  await api(Bt, '/api/chat/me/privacy', 'PUT', { hideLastSeen: true }); await wait(300);
  ok(!(await presence(sA)).includes(bb.uid), 'B hides: the online list leaves B out');
  ok((await presence(sB)).length === 0, '…and B\'s own list is empty');
  await api(Bt, '/api/chat/me/privacy', 'PUT', { hideLastSeen: false });

  console.log('--- 3 receipts');
  const m1 = (await api(A, `/api/chat/rooms/${ab}/messages`, 'POST', { content: 'read me 1', messageType: 'text' })).j;
  sA.reads.length = 0;
  await api(Bt, `/api/chat/rooms/${ab}/read`, 'POST', { messageId: m1.id }); await wait(500);
  ok(sA.reads.some((x) => x.userId === bb.uid && x.messageId === m1.id), 'receipts on: A gets B\'s read live');
  ok((await api(A, `/api/chat/rooms/${ab}/receipts`)).j.others[0].read === m1.id, '…and the ticks show it');
  await api(Bt, '/api/chat/me/privacy', 'PUT', { receiptsOff: true });
  const m2 = (await api(A, `/api/chat/rooms/${ab}/messages`, 'POST', { content: 'read me 2', messageType: 'text' })).j;
  sA.reads.length = 0;
  await api(Bt, `/api/chat/rooms/${ab}/read`, 'POST', { messageId: m2.id }); await wait(500);
  ok(sA.reads.length === 0, 'B receipts off: A gets no live "read"');
  const rc = (await api(A, `/api/chat/rooms/${ab}/receipts`)).j.others[0];
  ok(rc.read === 0 && rc.delivered >= m2.id, 'A\'s ticks: not read, but delivered');
  ok((await api(A, `/api/chat/messages/${m2.id}/reads`)).j.length === 0, '"who read it" does not list B');
  ok(Number(sql(`SELECT last_read_message_id FROM chat_room_reads WHERE room_id=${ab} AND user_id=${bb.uid}`)) === m2.id, 'B\'s own read is still recorded (unread count works)');
  // reciprocal: A reads B's message, B (off) sees nothing
  const m3 = (await api(Bt, `/api/chat/rooms/${ab}/messages`, 'POST', { content: 'from B', messageType: 'text' })).j;
  sB.reads = []; await api(A, `/api/chat/rooms/${ab}/read`, 'POST', { messageId: m3.id }); await wait(500);
  ok(sB.reads.length === 0 && (await api(Bt, `/api/chat/rooms/${ab}/receipts`)).j.others[0].read === 0, 'B (off) does not get A\'s read either');
  await api(Bt, '/api/chat/me/privacy', 'PUT', { receiptsOff: false });
  // an account without the switch is unaffected
  const m4 = (await api(A, `/api/chat/rooms/${ac}/messages`, 'POST', { content: 'to C', messageType: 'text' })).j;
  sA.reads.length = 0;
  await api(C, `/api/chat/rooms/${ac}/read`, 'POST', { messageId: m4.id }); await wait(500);
  ok(sA.reads.some((x) => x.userId === c.uid) && (await api(A, `/api/chat/rooms/${ac}/receipts`)).j.others[0].read === m4.id, 'C (no switch): receipts work as before');
  // A turns off too: A's view of C's reads goes
  await api(A, '/api/chat/me/privacy', 'PUT', { receiptsOff: true });
  ok((await api(A, `/api/chat/rooms/${ac}/receipts`)).j.others[0].read === 0, 'A turns receipts off: A no longer sees C\'s blue ticks');
  await api(A, '/api/chat/me/privacy', 'PUT', { receiptsOff: false });
  sA.disconnect(); sB.disconnect();

  console.log('--- 4 UI');
  const bro = await chromium.launch();
  const open = async (auth, who) => {
    const ctx = await bro.newContext({ viewport: { width: 1280, height: 800 } });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [auth.token, auth.user]);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(String(e)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + '/chat'); await p.waitForTimeout(3000);
    if (who) { await p.getByText(who).first().click(); await p.waitForTimeout(2000); }
    return { ctx, p };
  };
  const UA = await open((await login(a.email, PASS)), bb.name);
  ok(/last seen today at/i.test(await UA.p.locator('header, body').first().innerText()), 'the header says "last seen today at …"');
  await UA.p.screenshot({ path: `${OUT}/chat-last-seen.png` });
  await UA.p.getByTestId('chat-list-menu').click(); await UA.p.getByLabel('My chat profile').click(); await UA.p.waitForTimeout(700);
  ok(await UA.p.getByTestId('chat-privacy').count() === 1, 'the profile popup has the Privacy section with the switch');
  await UA.p.getByTestId('privacy-hide-seen').check(); await UA.p.waitForTimeout(800);
  ok(sql(`SELECT chat_hide_last_seen FROM users WHERE id=${a.uid}`) === '1', 'ticking Hide saves at once');
  await UA.p.screenshot({ path: `${OUT}/chat-privacy-popup.png` });
  await UA.p.getByTestId('privacy-hide-seen').uncheck(); await UA.p.waitForTimeout(600);
  ok(sql(`SELECT chat_hide_last_seen FROM users WHERE id=${a.uid}`) === '0', 'unticking saves too');
  ok(UA.p.errs.length === 0, 'no page errors ' + JSON.stringify(UA.p.errs.slice(0, 2)));
  await UA.ctx.close();
  const UC = await open((await login(c.email, PASS)), a.name);
  await UC.p.getByTestId('chat-list-menu').click(); await UC.p.getByLabel('My chat profile').click(); await UC.p.waitForTimeout(700);
  ok(await UC.p.getByTestId('chat-privacy').count() === 0, 'without the switch there is no Privacy section');
  ok(!/last seen/i.test(await UC.p.locator('body').innerText()), 'and no "last seen" anywhere');
  await UC.ctx.close();
  await bro.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
