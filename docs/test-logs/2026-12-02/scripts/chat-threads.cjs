// Chat R2-B7: reply threads (Module Access -> Chat: reply threads, off by default). Nothing new is stored: a thread is the
// existing replies (reply_to_id), rebuilt by the server.
//   1 switch  403 THREADS_NOT_ALLOWED without it / ordinary account cannot grant / Superadmin always / no reply_count without it
//   2 rules   members only (404); the root + replies + replies-to-replies, oldest first; not what the reader deleted for themselves,
//             not unsent; a message with no replies gives an empty thread
//   3 UI      "N replies" only with the switch; opens the thread; reply inside the thread -> shows there, in the chat, and the count grows
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Th#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method, body) => fetch(B + path, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, kind) {
  const email = `th.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Th ${kind} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name: `Th ${kind} ${tag}`, auth: await login(email, PASS) };
}
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA.token, tag, 'reader'), b = await person(SA.token, tag, 'writer'), out = await person(SA.token, tag, 'outsider');
  const room = (await api(b.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Th Room ' + tag, memberIds: [a.uid] })).j.id;
  const send = async (tok, content, replyToId) => (await api(tok, `/api/chat/rooms/${room}/messages`, 'POST', { content, messageType: 'text', replyToId })).j;
  const root = await send(b.auth.token, 'root question ' + tag);
  const r1 = await send(a.auth.token, 'first reply', root.id);
  const r2 = await send(b.auth.token, 'second reply', root.id);
  const r11 = await send(b.auth.token, 'reply to the first reply', r1.id);
  const rGone = await send(a.auth.token, 'will be unsent', root.id);
  const rHid = await send(b.auth.token, 'hidden for the reader', root.id);
  const lone = await send(b.auth.token, 'nobody answers this');
  await api(a.auth.token, `/api/chat/messages/${rGone.id}/unsend`, 'POST', {}).catch(() => {});
  sql(`UPDATE chat_messages SET unsent_at=NOW() WHERE id=${rGone.id} AND unsent_at IS NULL`);
  sql(`INSERT IGNORE INTO chat_message_hidden (message_id, user_id) VALUES (${rHid.id}, ${a.uid})`);
  const th = (tok, id) => api(tok, `/api/chat/messages/${id}/thread`);

  console.log('--- 1 switch');
  let r = await th(a.auth.token, root.id);
  ok(r.s === 403 && r.j.code === 'THREADS_NOT_ALLOWED', '403 THREADS_NOT_ALLOWED without the switch');
  ok(a.auth.user.can_use_chat_threads === false, 'a new account does not have it');
  ok((await api(b.auth.token, `/api/users/${a.uid}/chat-threads-access`, 'PUT', { can_use_chat_threads: true })).s === 403, 'an ordinary account cannot grant it');
  ok(SA.user.can_use_chat_threads === true, 'a Superadmin always has it');
  let hist = (await api(a.auth.token, `/api/chat/rooms/${room}/messages`)).j;
  ok(hist.every((m) => m.reply_count === undefined), 'without the switch the chat history carries no reply counts');
  ok((await api(SA.token, `/api/users/${a.uid}/chat-threads-access`, 'PUT', { can_use_chat_threads: true })).s === 200, 'Module Access turns it on');
  a.auth = await login(a.email, PASS);

  console.log('--- 2 rules');
  hist = (await api(a.auth.token, `/api/chat/rooms/${room}/messages`)).j;
  const byId = Object.fromEntries(hist.map((m) => [m.id, m]));
  ok(byId[root.id].reply_count === 2, 'root has 2 replies for the reader (the unsent and the hidden one are not counted): ' + byId[root.id].reply_count);
  ok(byId[r1.id].reply_count === 1, 'a reply can have replies too');
  ok(byId[lone.id].reply_count === undefined, 'no replies: no count');
  r = await th(a.auth.token, root.id);
  ok(r.s === 200 && r.j.message.id === root.id, 'the thread opens on its root');
  ok(JSON.stringify(r.j.replies.map((m) => m.id)) === JSON.stringify([r1.id, r2.id, r11.id]), 'replies and replies-to-replies, oldest first, without the unsent and the hidden one');
  ok((await th(a.auth.token, lone.id)).j.replies.length === 0, 'a message with no replies: empty thread');
  await api(SA.token, `/api/users/${out.uid}/chat-threads-access`, 'PUT', { can_use_chat_threads: true }); out.auth = await login(out.email, PASS);
  ok((await th(out.auth.token, root.id)).s === 404, 'a non-member gets 404');
  ok((await th(a.auth.token, 99999999)).s === 404, 'a message that does not exist: 404');

  console.log('--- 3 UI');
  const bro = await chromium.launch();
  const open = async (who) => {
    const ctx = await bro.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [who.auth.token, who.auth.user]);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (er) => p.errs.push(String(er)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + '/chat'); await p.waitForTimeout(3000);
    await p.getByText('Th Room ' + tag).first().click(); await p.waitForTimeout(2500);
    return p;
  };
  const A = await open(a);
  const badge = A.locator(`[data-msg-id="${root.id}"]`).getByTestId('chat-thread-open');
  ok((await badge.innerText()).trim() === '2 replies', 'with the switch: "2 replies" under the root');
  ok(await A.locator(`[data-msg-id="${lone.id}"]`).getByTestId('chat-thread-open').count() === 0, 'no badge on a message nobody answered');
  await badge.click(); await A.waitForTimeout(1200);
  ok((await A.getByTestId('thread-root').innerText()).includes('root question'), 'the thread sheet shows the root');
  ok(await A.getByTestId('thread-reply').count() === 3, 'and its 3 replies');
  await A.screenshot({ path: OUT + '/chat-thread.png' });
  await A.getByTestId('thread-input').fill('answered from inside the thread'); await A.getByTestId('thread-send').click(); await A.waitForTimeout(2500);
  ok(await A.getByTestId('thread-reply').count() === 4 && /answered from inside the thread/.test(await A.getByTestId('chat-thread').innerText()), 'a reply sent in the thread shows in it');
  const stored = sql(`SELECT reply_to_id FROM chat_messages WHERE room_id=${room} AND content='answered from inside the thread'`);
  ok(Number(stored) === root.id, 'it is an ordinary reply to the root in the chat');
  await A.mouse.click(4, 4); await A.waitForTimeout(500);
  ok((await badge.innerText()).trim() === '3 replies', 'the count grew to 3 replies');
  ok(A.errs.length === 0, 'no page errors');
  const W = await open(b); // the writer has no switch
  ok(await W.getByTestId('chat-thread-open').count() === 0, 'without the switch: no "N replies" anywhere');
  await bro.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
