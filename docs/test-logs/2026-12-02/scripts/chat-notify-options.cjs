// Chat R2-B5: notification options (Module Access -> Chat: notification options, off by default).
//   1 switch   off for a new account; an ordinary account cannot grant it; Module Access turns it on; Superadmin always
//   2 API      PUT /api/chat/rooms/:id/notify-mode: "mentions" refused (403 NOTIFY_OPTIONS_NOT_ALLOWED) without the switch, "all" always
//              allowed; groups only; non-member 403; bad value 400; the room list carries notify_mode
//   3 UI       the "Mentions only" row in group info appears only with the switch (or when already on), toggles and shows On/Off
//   4 who      (tsx part, chat-notify-options.ts) reaction push decision + Mentions-only filter on message pushes
// Chromium; dev server on :3200.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Not#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, p, method, body) => fetch(B + p, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, n) {
  const email = `not.${n}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Not ${n} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name: `Not ${n} ${tag}`, auth: await login(email, PASS) };
}
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA.token, tag, 'a'), b = await person(SA.token, tag, 'b'), c = await person(SA.token, tag, 'c'), out = await person(SA.token, tag, 'out');
  console.log('--- 1 switch');
  ok(a.auth.user.can_use_chat_notify_options === false, 'a new account does not have it');
  const bad = await api(b.auth.token, `/api/users/${a.uid}/chat-notify-options-access`, 'PUT', { can_use_chat_notify_options: true });
  ok(bad.s === 403, 'an ordinary account cannot grant it (' + bad.s + ')');
  ok(SA.user.can_use_chat_notify_options === true, 'a Superadmin always has it');
  console.log('--- 2 API');
  const grp = (await api(b.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Not Grp ' + tag, memberIds: [a.uid, c.uid] })).j.id;
  const dm = (await api(b.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [a.uid] })).j.id;
  const m1 = (await api(a.auth.token, `/api/chat/rooms/${grp}/messages`, 'POST', { content: 'Site plan v2', messageType: 'text', clientId: 'n' + tag })).j.id;
  const nm = (tok, room, mode) => api(tok, `/api/chat/rooms/${room}/notify-mode`, 'PUT', { mode });
  const r1 = await nm(a.auth.token, grp, 'mentions');
  ok(r1.s === 403 && r1.j.code === 'NOTIFY_OPTIONS_NOT_ALLOWED', 'without the switch "mentions" is refused (' + r1.s + ')');
  ok((await nm(a.auth.token, grp, 'all')).s === 200, '"all" is always allowed');
  ok((await nm(a.auth.token, grp, 'loud')).s === 400, 'a bad value is 400');
  ok((await nm(out.auth.token, grp, 'all')).s === 403, 'a non-member is 403');
  const on = await api(SA.token, `/api/users/${a.uid}/chat-notify-options-access`, 'PUT', { can_use_chat_notify_options: true });
  ok(on.s === 200 && on.j.can_use_chat_notify_options === true, 'Module Access turns it on');
  a.auth = await login(a.email, PASS);
  ok(a.auth.user.can_use_chat_notify_options === true, 'the account has it now');
  ok((await nm(a.auth.token, dm, 'mentions')).s === 400, 'a one-to-one chat cannot be Mentions only (400)');
  const r2 = await nm(a.auth.token, grp, 'mentions');
  ok(r2.s === 200 && r2.j.notify_mode === 'mentions', 'with the switch: Mentions only is set');
  const list = (await api(a.auth.token, '/api/chat/rooms')).j;
  ok(list.find((r) => r.id === grp)?.notify_mode === 'mentions', 'the room list carries notify_mode');
  ok((await api(b.auth.token, '/api/chat/rooms')).j.find((r) => r.id === grp)?.notify_mode === 'all', 'it is per account (another member still has "all")');
  await nm(a.auth.token, grp, 'all');
  const rx = await api(b.auth.token, `/api/chat/messages/${m1}/react`, 'POST', { emoji: '👍' });
  ok(rx.s === 200 && rx.j.reactions.length === 1, 'reacting through the real route still answers normally (the push is sent after the answer)');
  await api(b.auth.token, `/api/chat/messages/${m1}/react`, 'POST', { emoji: '' });

  console.log('--- 3 UI');
  const bro = await chromium.launch();
  const open = async (who, roomTitle) => {
    const ctx = await bro.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [who.auth.token, who.auth.user]);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(String(e)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + '/chat'); await p.waitForTimeout(2500);
    await p.getByText(roomTitle, { exact: false }).first().click(); await p.waitForTimeout(1800);
    await p.getByTestId('chat-header-info').first().click(); await p.waitForTimeout(1200);
    return { ctx, p };
  };
  const Cp = await open(c, 'Not Grp ' + tag);
  ok(await Cp.p.getByTestId('chat-mentions-only').count() === 0, 'an account without the switch has no "Mentions only" row');
  const Ap = await open(a, 'Not Grp ' + tag);
  ok(await Ap.p.getByTestId('chat-mentions-only').count() === 1, 'the account with the switch sees it');
  await Ap.p.getByTestId('chat-mentions-only').click(); await Ap.p.waitForTimeout(1200);
  ok((await Ap.p.getByTestId('chat-mentions-only').textContent()).includes('On'), 'turning it on shows "On"');
  ok((await api(a.auth.token, '/api/chat/rooms')).j.find((r) => r.id === grp)?.notify_mode === 'mentions', 'and it is saved');
  await Ap.p.screenshot({ path: `${OUT}/chat-notify-options.png` });
  await Ap.p.getByTestId('chat-mentions-only').click(); await Ap.p.waitForTimeout(1000);
  ok((await Ap.p.getByTestId('chat-mentions-only').textContent()).includes('Off'), 'turning it off shows "Off"');
  // a revoked switch must never trap: set mentions, revoke, the row is still there to turn it off
  await nm(a.auth.token, grp, 'mentions'); sql(`UPDATE users SET can_use_chat_notify_options=0 WHERE id=${a.uid}`);
  ok((await nm(a.auth.token, grp, 'all')).s === 200, 'after the switch is taken away, "all" still works (never trapped)');
  ok(Ap.p.errs.length + Cp.p.errs.length === 0, 'no page errors ' + JSON.stringify([...Ap.p.errs, ...Cp.p.errs].slice(0, 2)));
  await bro.close();
  console.log('--- 4 who (tsx)');
  let tsxOut = '', tsxFail = false;
  try { tsxOut = execSync(`cd /home/user/CredenceHR && npx tsx docs/test-logs/2026-12-02/scripts/chat-notify-options.ts ${grp} ${a.uid} ${b.uid} ${c.uid} ${m1}`, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 90000 }).toString(); } catch (e) { tsxOut = (e.stdout || '').toString() + (e.stderr || '').toString(); tsxFail = true; }
  console.log(tsxOut.trim());
  ok(!tsxFail && /ALL PASS/.test(tsxOut), 'the push-decision checks pass');
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
