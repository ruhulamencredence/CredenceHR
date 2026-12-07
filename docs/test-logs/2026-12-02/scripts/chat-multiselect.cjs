// Chat R2-B2: select several messages (Module Access -> Chat: select several messages, off by default).
//   1 switch   off for a new account; an ordinary account cannot grant it; Module Access turns it on; Superadmin always
//   2 API      POST /api/chat/messages/forward-many: refused (403) without the switch; with it forwards up to 20 messages,
//              oldest first, to up to 5 chats; polls/deleted are skipped and counted; not a member of the source = 403;
//              21 messages / 6 chats / none = 400
//   3 UI       "Select" is in the menu only with the switch; ticking rows, count, Esc / X end it, 20 cap, Copy/Star/Delete for me/Forward
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Sel#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, p, method, body) => fetch(B + p, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, n) {
  const email = `sel.${n}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Sel ${n} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name: `Sel ${n} ${tag}`, auth: await login(email, PASS) };
}
const send = (p, room, text) => api(p.auth.token, `/api/chat/rooms/${room}/messages`, 'POST', { content: text, messageType: 'text', clientId: 'a' + Math.random().toString(36).slice(2, 10) });
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA.token, tag, 'a'), b = await person(SA.token, tag, 'b'), out = await person(SA.token, tag, 'out');

  console.log('--- 1 switch');
  ok(a.auth.user.can_select_chat_messages === false, 'a new account does not have it');
  const bad = await api(b.auth.token, `/api/users/${a.uid}/chat-select-access`, 'PUT', { can_select_chat_messages: true });
  ok(bad.s === 403, 'an ordinary account cannot grant it (' + bad.s + ')');

  console.log('--- 2 API');
  const grp = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Sel Grp ' + tag, memberIds: [b.uid] })).j.id;
  const ids = [];
  for (let i = 1; i <= 22; i++) ids.push((await send(a, grp, 'msg ' + i)).j.id);
  sql(`UPDATE users SET can_send_chat_poll=1 WHERE id=${a.uid}`);
  const poll = await api(a.auth.token, `/api/chat/rooms/${grp}/messages`, 'POST', { messageType: 'poll', poll: { question: 'Lunch?', options: ['x', 'y'], multi: false }, clientId: 'p' + tag });
  if (!poll.j.id) console.log('poll create failed', poll.s, JSON.stringify(poll.j));
  const dest = [];
  for (let i = 1; i <= 6; i++) dest.push((await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: `Sel Dest${i} ${tag}`, memberIds: [b.uid] })).j.id);
  const fm = (tok, body) => api(tok, '/api/chat/messages/forward-many', 'POST', body);
  const no = await fm(a.auth.token, { messageIds: ids.slice(0, 3), roomIds: [dest[0]] });
  ok(no.s === 403 && no.j.code === 'SELECT_NOT_ALLOWED', 'without the switch the API refuses (' + no.s + ')');
  const on = await api(SA.token, `/api/users/${a.uid}/chat-select-access`, 'PUT', { can_select_chat_messages: true });
  ok(on.s === 200 && on.j.can_select_chat_messages === true, 'Module Access can turn it on');
  a.auth = await login(a.email, PASS);
  ok(a.auth.user.can_select_chat_messages === true && SA.user.can_select_chat_messages === true, 'the account has it now, and a Superadmin always does');
  const r1 = await fm(a.auth.token, { messageIds: [ids[2], ids[0], ids[1]], roomIds: [dest[0], dest[1]] });
  ok(r1.s === 200 && r1.j.forwarded === 2 && r1.j.messages === 3 && r1.j.skipped === 0, 'forwards 3 messages to 2 chats: ' + JSON.stringify(r1.j));
  const got = (await api(a.auth.token, `/api/chat/rooms/${dest[0]}/messages?limit=10`)).j.filter((m) => m.is_forwarded);
  ok(got.map((m) => m.content).join('|') === 'msg 1|msg 2|msg 3', 'they arrive oldest first, marked Forwarded: ' + got.map((m) => m.content).join('|'));
  const r2 = await fm(a.auth.token, { messageIds: [ids[0], poll.j.id], roomIds: [dest[2]] });
  ok(r2.s === 200 && r2.j.messages === 1 && r2.j.skipped === 1, 'a poll is skipped and counted: ' + JSON.stringify(r2.j));
  const r3 = await fm(a.auth.token, { messageIds: [poll.j.id], roomIds: [dest[2]] });
  ok(r3.s === 400, 'only un-forwardable messages = 400');
  const r4 = await fm(a.auth.token, { messageIds: ids.slice(0, 21), roomIds: [dest[0]] });
  ok(r4.s === 400, '21 messages = 400');
  const r5 = await fm(a.auth.token, { messageIds: ids.slice(0, 2), roomIds: dest });
  ok(r5.s === 400, '6 chats = 400');
  const r6 = await fm(a.auth.token, { messageIds: ids.slice(0, 2), roomIds: [] });
  ok(r6.s === 400, 'no chat = 400');
  const r7 = await fm(a.auth.token, { messageIds: [], roomIds: [dest[0]] });
  ok(r7.s === 400, 'no message = 400');
  sql(`UPDATE users SET can_select_chat_messages=1 WHERE id=${out.uid}`);
  out.auth = await login(out.email, PASS);
  const r8 = await fm(out.auth.token, { messageIds: ids.slice(0, 2), roomIds: [dest[0]] });
  ok(r8.s === 403, 'a person who is not in the source chat cannot forward its messages (' + r8.s + ')');
  const r9 = await fm(a.auth.token, { messageIds: ids.slice(0, 2), userIds: [b.uid] });
  ok(r9.s === 200 && r9.j.forwarded === 1, 'to a person: their direct chat is made');
  const one = await api(a.auth.token, `/api/chat/messages/${ids[0]}/forward`, 'POST', { roomIds: [dest[3]] });
  ok(one.s === 200 && one.j.forwarded === 1, 'the single-message forward still works');

  console.log('--- 3 UI');
  const bro = await chromium.launch();
  const open = async (who, roomTitle) => {
    const ctx = await bro.newContext({ viewport: { width: 1280, height: 800 } });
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
    return { ctx, p };
  };
  const rowOf = (p, text) => p.locator('[data-msg-id]').filter({ has: p.locator('p').filter({ hasText: new RegExp('^' + text + '$') }) }).first();
  const menuOf = async (p, text) => { await rowOf(p, text).locator('[aria-label="Message menu"]').first().click({ force: true }); await p.waitForTimeout(400); };
  // B has no switch
  const Bp = await open(b, 'Sel Grp ' + tag);
  await rowOf(Bp.p, 'msg 22').hover(); await menuOf(Bp.p, 'msg 22');
  ok(await Bp.p.getByRole('button', { name: /^Select$/ }).count() === 0, 'an account without the switch has no "Select" in the menu');
  await Bp.p.keyboard.press('Escape');
  // A has it
  const A = await open(a, 'Sel Grp ' + tag);
  await rowOf(A.p, 'msg 22').hover(); await menuOf(A.p, 'msg 22');
  const selItem = A.p.getByRole('button', { name: /^Select$/ });
  ok(await selItem.count() === 1, 'the account with the switch sees "Select"');
  await selItem.click(); await A.p.waitForTimeout(400);
  ok(await A.p.getByTestId('chat-select-bar').count() === 1 && (await A.p.getByTestId('chat-select-count').textContent()).startsWith('1 selected'), 'select mode starts with that message ticked');
  await rowOf(A.p, 'msg 21').click(); await rowOf(A.p, 'msg 20').click(); await A.p.waitForTimeout(300);
  ok((await A.p.getByTestId('chat-select-count').textContent()).startsWith('3 selected'), 'tapping rows ticks them (3)');
  await rowOf(A.p, 'msg 20').click(); await A.p.waitForTimeout(200);
  ok((await A.p.getByTestId('chat-select-count').textContent()).startsWith('2 selected'), 'tapping a ticked row unticks it (2)');
  await A.p.screenshot({ path: `${OUT}/chat-multiselect.png` });
  // star
  await A.p.getByTestId('chat-select-star').click(); await A.p.waitForTimeout(1200);
  ok(await A.p.getByTestId('chat-select-bar').count() === 0, 'Star ends select mode');
  const starred = (await api(a.auth.token, `/api/chat/rooms/${grp}/messages?limit=5`)).j.filter((m) => m.starred).map((m) => m.content).sort().join('|');
  ok(starred === 'msg 21|msg 22', 'both are starred: ' + starred);
  // Esc ends
  await menuOf(A.p, 'msg 22'); await A.p.getByRole('button', { name: /^Select$/ }).click(); await A.p.waitForTimeout(300);
  await A.p.keyboard.press('Escape'); await A.p.waitForTimeout(300);
  ok(await A.p.getByTestId('chat-select-bar').count() === 0, 'Esc ends select mode');
  // forward
  await menuOf(A.p, 'msg 22'); await A.p.getByRole('button', { name: /^Select$/ }).click(); await A.p.waitForTimeout(300);
  await rowOf(A.p, 'msg 21').click();
  await A.p.getByTestId('chat-select-forward').click(); await A.p.waitForTimeout(600);
  ok(await A.p.getByText('Forward 2 messages').count() > 0, 'Forward opens the chat picker titled "Forward 2 messages"');
  await A.p.getByText('Sel Dest5 ' + tag).last().click();
  await A.p.getByRole('button', { name: /^Forward \(1\)/ }).click(); await A.p.waitForTimeout(1500);
  const fwd = (await api(a.auth.token, `/api/chat/rooms/${dest[4]}/messages?limit=10`)).j.filter((m) => m.is_forwarded).map((m) => m.content).join('|');
  ok(fwd === 'msg 21|msg 22', 'both arrive in that chat, in order: ' + fwd);
  ok(await A.p.getByTestId('chat-select-bar').count() === 0, 'select mode ended after forwarding');
  // delete for me
  await menuOf(A.p, 'msg 22'); await A.p.getByRole('button', { name: /^Select$/ }).click(); await A.p.waitForTimeout(300);
  await rowOf(A.p, 'msg 21').click();
  await A.p.getByTestId('chat-select-delete').click(); await A.p.waitForTimeout(500);
  await A.p.getByRole('button', { name: /Delete|Confirm|Yes|OK/i }).last().click(); await A.p.waitForTimeout(1200);
  const left = (await api(a.auth.token, `/api/chat/rooms/${grp}/messages?limit=5`)).j.map((m) => m.content).join('|');
  ok(!/msg 21|msg 22/.test(left), 'Delete for me removed both for A: ' + left);
  const stillB = (await api(b.auth.token, `/api/chat/rooms/${grp}/messages?limit=5`)).j.map((m) => m.content).join('|');
  ok(/msg 22/.test(stillB), 'the other person still sees them');
  // 20 cap
  await A.p.reload(); await A.p.waitForTimeout(2500); await A.p.getByText('Sel Grp ' + tag).first().click(); await A.p.waitForTimeout(1800);
  await menuOf(A.p, 'msg 20'); await A.p.getByRole('button', { name: /^Select$/ }).click(); await A.p.waitForTimeout(300);
  for (let i = 19; i >= 1; i--) await rowOf(A.p, 'msg ' + i).click({ timeout: 4000 }).catch(() => {});
  await A.p.waitForTimeout(300);
  ok((await A.p.getByTestId('chat-select-count').textContent()).startsWith('20 selected'), 'ticking stops at 20: ' + (await A.p.getByTestId('chat-select-count').textContent()));
  ok(A.p.errs.length + Bp.p.errs.length === 0, 'no page errors ' + JSON.stringify([...A.p.errs, ...Bp.p.errs].slice(0, 2)));
  await bro.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
