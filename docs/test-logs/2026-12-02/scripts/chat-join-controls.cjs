// Chat R2-C3: group invite-link expiry + join approval (Module Access -> Chat: group join controls, off by default).
//   1 switch   off for a new account; an ordinary account cannot grant it; Superadmin always
//   2 API      a group admin WITHOUT the switch cannot set an expiry or turn approval on (403 JOIN_CONTROLS_NOT_ALLOWED) but can
//              turn both off; with it: expiry set / an expired link is dead for everyone (preview and join 404); reset clears it;
//              approval on -> a joiner is "pending" (not a member), asks again = still one request, only admins list / decide,
//              approve admits, a second decision 409, decline blocks for 24 h (403 JOIN_DECLINED), turning approval off admits the
//              waiting; a revoked switch never traps (off still works)
//   3 UI       the invite popup shows the expiry and the approval toggle only with the switch; the joiner sees "Ask to join" ->
//              "Request sent"; the admin sees "Join requests" with the person and approves
// Chromium; dev server on :3200.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Jn#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, p, method, body) => fetch(B + p, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, n) {
  const email = `jn.${n}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Jn ${n} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name: `Jn ${n} ${tag}`, auth: await login(email, PASS) };
}
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA.token, tag, 'admin'), b = await person(SA.token, tag, 'member'), c = await person(SA.token, tag, 'c'), d = await person(SA.token, tag, 'd'), e = await person(SA.token, tag, 'e');
  console.log('--- 1 switch');
  ok(a.auth.user.can_use_chat_join_controls === false, 'a new account does not have it');
  ok((await api(b.auth.token, `/api/users/${a.uid}/chat-join-controls-access`, 'PUT', { can_use_chat_join_controls: true })).s === 403, 'an ordinary account cannot grant it');
  ok(SA.user.can_use_chat_join_controls === true, 'a Superadmin always has it');

  console.log('--- 2 API');
  const grp = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Jn Grp ' + tag, memberIds: [b.uid] })).j.id;
  const inv = (tok, body) => api(tok, `/api/chat/rooms/${grp}/invite`, 'POST', body || {});
  const code = (await inv(a.auth.token)).j.code;
  ok(!!code, 'the admin makes an invite link');
  ok((await inv(a.auth.token, { expires: '7d' })).s === 403, 'without the switch: setting an expiry = 403');
  const r403 = await api(a.auth.token, `/api/chat/rooms/${grp}/join-approval`, 'PUT', { enabled: true });
  ok(r403.s === 403 && r403.j.code === 'JOIN_CONTROLS_NOT_ALLOWED', 'without the switch: approval on = 403 JOIN_CONTROLS_NOT_ALLOWED');
  ok((await inv(a.auth.token, { expires: 'never' })).s === 200 && (await api(a.auth.token, `/api/chat/rooms/${grp}/join-approval`, 'PUT', { enabled: false })).s === 200, '"never" and approval OFF are always allowed');
  ok((await inv(b.auth.token, { expires: 'never' })).s === 403, 'a plain member cannot touch the link');
  ok((await inv(a.auth.token, { expires: 'soon' })).s === 400, 'a bad expiry = 400');
  ok((await api(SA.token, `/api/users/${a.uid}/chat-join-controls-access`, 'PUT', { can_use_chat_join_controls: true })).s === 200, 'Module Access turns it on');
  a.auth = await login(a.email, PASS);
  const ex = await inv(a.auth.token, { expires: '1d' });
  ok(ex.s === 200 && ex.j.invite_expires_at, 'with the switch: expires in a day: ' + ex.j.invite_expires_at);
  ok((await api(c.auth.token, `/api/chat/invite/${code}`)).s === 200, 'the link works before it expires');
  sql(`UPDATE chat_rooms SET invite_expires_at = NOW() - INTERVAL 1 MINUTE WHERE id=${grp}`);
  ok((await api(c.auth.token, `/api/chat/invite/${code}`)).s === 404 && (await api(c.auth.token, `/api/chat/invite/${code}/join`, 'POST')).s === 404, 'an expired link is dead for everyone (preview and join = 404)');
  const reset = await inv(a.auth.token, { reset: true });
  ok(reset.s === 200 && reset.j.code !== code && reset.j.invite_expires_at === null, 'a reset makes a new link with no expiry');
  const code2 = reset.j.code;
  const on = await api(a.auth.token, `/api/chat/rooms/${grp}/join-approval`, 'PUT', { enabled: true });
  ok(on.s === 200 && on.j.join_approval === true, 'approval on');
  const pv = (await api(c.auth.token, `/api/chat/invite/${code2}`)).j;
  ok(pv.needs_approval === true && pv.request_status === null, 'the preview says it needs approval');
  const j1 = await api(c.auth.token, `/api/chat/invite/${code2}/join`, 'POST');
  ok(j1.s === 200 && j1.j.pending === true, 'the joiner is pending');
  ok(Number(sql(`SELECT COUNT(*) FROM chat_room_members WHERE room_id=${grp} AND user_id=${c.uid}`)) === 0, 'and is NOT a member yet');
  await api(c.auth.token, `/api/chat/invite/${code2}/join`, 'POST');
  ok(Number(sql(`SELECT COUNT(*) FROM chat_join_requests WHERE room_id=${grp} AND user_id=${c.uid}`)) === 1, 'asking again is still one request');
  await api(d.auth.token, `/api/chat/invite/${code2}/join`, 'POST'); await api(e.auth.token, `/api/chat/invite/${code2}/join`, 'POST');
  ok((await api(b.auth.token, `/api/chat/rooms/${grp}/join-requests`)).s === 403, 'a plain member cannot list requests');
  const list = await api(a.auth.token, `/api/chat/rooms/${grp}/join-requests`);
  ok(list.s === 200 && list.j.rows.length === 3, 'the admin lists 3 waiting');
  const prof = (await api(a.auth.token, `/api/chat/rooms/${grp}/profile`)).j.room;
  ok(prof.pending_join_requests === 3 && prof.join_approval === true && prof.invite_expires_at === null, 'the room profile carries the count and settings for the admin');
  const idOf = (u) => list.j.rows.find((r) => r.user_id === u).id;
  const ap = await api(a.auth.token, `/api/chat/rooms/${grp}/join-requests/${idOf(c.uid)}/approve`, 'POST');
  ok(ap.s === 200 && Number(sql(`SELECT COUNT(*) FROM chat_room_members WHERE room_id=${grp} AND user_id=${c.uid}`)) === 1, 'approve admits the person');
  ok((await api(a.auth.token, `/api/chat/rooms/${grp}/join-requests/${idOf(c.uid)}/deny`, 'POST')).s === 409, 'a second decision on it = 409');
  ok((await api(a.auth.token, `/api/chat/rooms/${grp}/join-requests/${idOf(d.uid)}/deny`, 'POST')).s === 200, 'decline works');
  const again = await api(d.auth.token, `/api/chat/invite/${code2}/join`, 'POST');
  ok(again.s === 403 && again.j.code === 'JOIN_DECLINED', 'a declined person cannot ask again for 24 h (403 JOIN_DECLINED)');
  sql(`UPDATE users SET can_use_chat_join_controls=0 WHERE id=${a.uid}`); a.auth = await login(a.email, PASS);
  const off = await api(a.auth.token, `/api/chat/rooms/${grp}/join-approval`, 'PUT', { enabled: false });
  ok(off.s === 200, 'with the switch taken away, turning approval OFF still works (never trapped)');
  ok(Number(sql(`SELECT COUNT(*) FROM chat_room_members WHERE room_id=${grp} AND user_id=${e.uid}`)) === 1, 'turning approval off let the waiting person (e) in');
  sql(`UPDATE users SET can_use_chat_join_controls=1 WHERE id=${a.uid}`); a.auth = await login(a.email, PASS);

  console.log('--- 3 UI');
  const grp2 = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Jn Grp2 ' + tag, memberIds: [b.uid] })).j.id;
  const code3 = (await api(a.auth.token, `/api/chat/rooms/${grp2}/invite`, 'POST', {})).j.code;
  const bro = await chromium.launch();
  const open = async (who, url) => {
    const ctx = await bro.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [who.auth.token, who.auth.user]);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (er) => p.errs.push(String(er)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + url); await p.waitForTimeout(2800);
    return { ctx, p };
  };
  const A = await open(a, '/chat'); await A.p.getByText('Jn Grp2 ' + tag).first().click(); await A.p.waitForTimeout(1800);
  await A.p.getByTestId('chat-header-info').first().click(); await A.p.waitForTimeout(1200);
  await A.p.getByText('Invite via link').click(); await A.p.waitForTimeout(1200);
  ok(await A.p.getByTestId('join-controls').count() === 1 && await A.p.getByTestId('join-expiry').count() === 1, 'the admin with the switch sees the expiry and approval controls');
  ok((await A.p.getByTestId('join-expiry-label').textContent()).includes('Never'), 'the expiry reads "Never" for a new link');
  await A.p.getByTestId('join-expiry').selectOption('7d'); await A.p.waitForTimeout(1200);
  ok(!(await A.p.getByTestId('join-expiry-label').textContent()).includes('Never'), 'choosing 7 days shows a date');
  await A.p.getByTestId('join-approval').click(); await A.p.waitForTimeout(1200);
  ok((await A.p.getByTestId('join-approval').textContent()).includes('On'), 'the approval toggle turns On');
  await A.p.screenshot({ path: `${OUT}/chat-join-controls.png` });
  const D = await open(d, '/chat?invite=' + code3);
  ok(await D.p.getByTestId('join-needs-approval').count() === 1, 'the joiner sees that an admin has to approve');
  ok((await D.p.getByTestId('join-group-btn').textContent()).includes('Ask to join'), 'the button says "Ask to join"');
  await D.p.getByTestId('join-group-btn').click(); await D.p.waitForTimeout(1500);
  ok((await D.p.getByTestId('join-group-btn').textContent()).includes('Request sent'), 'after asking it says "Request sent"');
  ok(Number(sql(`SELECT COUNT(*) FROM chat_room_members WHERE room_id=${grp2} AND user_id=${d.uid}`)) === 0, 'and the joiner is not in the group');
  await A.p.keyboard.press('Escape'); await A.p.reload(); await A.p.waitForTimeout(2800);
  await A.p.getByText('Jn Grp2 ' + tag).first().click(); await A.p.waitForTimeout(1800);
  await A.p.getByTestId('chat-header-info').first().click(); await A.p.waitForTimeout(1500);
  ok(await A.p.getByTestId('join-requests-row').count() === 1, 'the admin sees a "Join requests" row');
  await A.p.getByTestId('join-requests-row').click(); await A.p.waitForTimeout(1200);
  ok((await A.p.getByTestId('join-requests-list').textContent()).includes(d.name), 'it lists the person waiting');
  await A.p.getByTestId('join-approve').click(); await A.p.waitForTimeout(1500);
  ok(Number(sql(`SELECT COUNT(*) FROM chat_room_members WHERE room_id=${grp2} AND user_id=${d.uid}`)) === 1, 'Approve in the UI admits them');
  const Bp = await open(b, '/chat'); await Bp.p.getByText('Jn Grp2 ' + tag).first().click(); await Bp.p.waitForTimeout(1500);
  ok(await Bp.p.getByText('Invite via link').count() === 0, 'a plain member sees no invite or join controls');
  ok([A, D, Bp].every((x) => x.p.errs.length === 0), 'no page errors ' + JSON.stringify([A, D, Bp].flatMap((x) => x.p.errs).slice(0, 2)));
  await bro.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
