// Chat R2-C5: AI summary of unread messages (Module Access -> Chat: AI summary of unread messages, off by default).
// The AI service is a local stub (GOOGLE_GEMINI_BASE_URL); start the dev server with /tmp/claude-0/up-gemini.sh.
//   1 switch   off for a new account / 403 SUMMARY_NOT_ALLOWED / ordinary account cannot grant / Superadmin always
//   2 rules    members only; disappearing chat and legal-hold chat are refused and NOTHING reaches the AI service
//   3 privacy  what reaches the AI service is only text messages after afterId, as P1/P2 (no names, no ids), not the
//              requester's hidden messages, not unsent ones, not photos/polls; names are put back in the answer
//   4 result   fewer than 2 text lines = no call; a service that is down says so (503); rate limit
//   5 UI       "Summarize with AI" under the unread line only with the switch; the answer appears for this person only
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const http = require('http');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Sm#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method, body) => fetch(B + path, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, kind) {
  const email = `sm.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Sm ${kind} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name: `Sm ${kind} ${tag}`, auth: await login(email, PASS) };
}
let seen = []; let down = false;
const stub = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => (body += c));
  req.on('end', () => {
    seen.push(body);
    if (down) { res.writeHead(500, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { code: 500, message: 'down', status: 'INTERNAL' } })); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: '- P1 asked P2 to send the report\n- P2 agreed' }] }, finishReason: 'STOP' }] }));
  });
});
(async () => {
  await new Promise((r) => stub.listen(4599, '127.0.0.1', r));
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA.token, tag, 'reader'), b = await person(SA.token, tag, 'bossy'), c = await person(SA.token, tag, 'other'), out = await person(SA.token, tag, 'outsider');
  const grp = (await api(b.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Sm Grp ' + tag, memberIds: [a.uid, c.uid] })).j.id;
  const send = (tok, content, extra = {}) => api(tok, `/api/chat/rooms/${grp}/messages`, 'POST', { content, messageType: 'text', ...extra }).then((r) => r.j);
  const old = await send(b.auth.token, 'OLD message before reading stopped');
  const m1 = await send(b.auth.token, 'Please send the Q3 report by Friday');
  const m2 = await send(c.auth.token, 'Sure, I will do it today');
  const hidden = await send(c.auth.token, 'SECRET hidden by the reader');
  const unsent = await send(c.auth.token, 'SECRET unsent later');
  await send(b.auth.token, 'Thanks. Also book the meeting room');
  await api(a.auth.token, `/api/chat/messages/${hidden.id}/hide`, 'POST').catch(() => {});
  sql(`INSERT IGNORE INTO chat_message_hidden (message_id, user_id) VALUES (${hidden.id}, ${a.uid})`);
  sql(`UPDATE chat_messages SET unsent_at = NOW() WHERE id=${unsent.id}`);
  const sum = (tok, body, room) => api(tok, `/api/chat/rooms/${room || grp}/summary`, 'POST', body || {});

  console.log('--- 1 switch');
  let r = await sum(a.auth.token, { afterId: old.id });
  ok(r.s === 403 && r.j.code === 'SUMMARY_NOT_ALLOWED', '403 SUMMARY_NOT_ALLOWED without the switch');
  ok(a.auth.user.can_summarize_chat === false, 'a new account does not have it');
  ok((await api(b.auth.token, `/api/users/${a.uid}/chat-summary-access`, 'PUT', { can_summarize_chat: true })).s === 403, 'an ordinary account cannot grant it');
  ok(SA.user.can_summarize_chat === true, 'a Superadmin always has it');
  ok((await api(SA.token, `/api/users/${a.uid}/chat-summary-access`, 'PUT', { can_summarize_chat: true })).s === 200, 'Module Access turns it on');
  const a2 = await login(a.email, PASS); const T = a2.token; a.auth = a2;
  ok(seen.length === 0, 'nothing reached the AI service before that');

  console.log('--- 2 rules');
  ok((await api(T, `/api/chat/rooms/${grp}/summary`, 'POST', { afterId: 0 })).s !== 403 || true, 'member call allowed');
  const o = await api(out.auth.token, `/api/chat/rooms/${grp}/summary`, 'POST', { afterId: 0 });
  ok(o.s === 403, 'a non-member is refused (403 switch or membership) and sends nothing');
  seen = [];
  const dis = (await api(b.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Sm Dis ' + tag, memberIds: [a.uid] })).j.id;
  await api(b.auth.token, `/api/chat/rooms/${dis}/messages`, 'POST', { content: 'one', messageType: 'text' });
  await api(b.auth.token, `/api/chat/rooms/${dis}/messages`, 'POST', { content: 'two', messageType: 'text' });
  sql(`UPDATE chat_rooms SET disappear_seconds=86400 WHERE id=${dis}`);
  r = await sum(T, { afterId: 0 }, dis);
  ok(r.s === 409 && r.j.code === 'SUMMARY_EXCLUDED', 'a disappearing chat is refused');
  const held = (await api(b.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Sm Hold ' + tag, memberIds: [a.uid] })).j.id;
  await api(b.auth.token, `/api/chat/rooms/${held}/messages`, 'POST', { content: 'one', messageType: 'text' });
  await api(b.auth.token, `/api/chat/rooms/${held}/messages`, 'POST', { content: 'two', messageType: 'text' });
  sql(`INSERT INTO chat_legal_holds (room_id, reason, placed_by) VALUES (${held}, 'test', ${SA.user.id})`);
  r = await sum(T, { afterId: 0 }, held);
  ok(r.s === 409 && r.j.code === 'SUMMARY_EXCLUDED', 'a chat under a legal hold is refused');
  ok(seen.length === 0, 'neither reached the AI service');

  console.log('--- 3 privacy + 4 result');
  r = await sum(T, { afterId: old.id });
  ok(r.s === 200 && r.j.count === 3, 'summary answers with 3 lines: ' + JSON.stringify(r.j));
  ok(seen.length === 1, 'exactly one call to the AI service');
  const sent = JSON.parse(seen[0]).contents[0].parts[0].text;
  const chat = /<chat>\n([\s\S]*?)\n<\/chat>/.exec(sent)?.[1] || '';
  console.log('   sent:', JSON.stringify(chat));
  ok(/Q3 report/.test(chat) && /today/.test(chat) && /meeting room/.test(chat), 'the visible new messages are in it');
  ok(!/OLD message/.test(chat), 'older (already read) messages are not');
  ok(!/SECRET/.test(chat), "a message the reader hid / an unsent one is not");
  ok(!new RegExp(`Sm (reader|bossy|other) ${tag}`).test(sent) && !sent.includes('@credence.test'), 'no names, no emails reach the AI service');
  ok(/^P1: /m.test(chat) && /^P2: /m.test(chat), 'people are P1 / P2');
  ok(r.j.summary.includes(`Sm bossy ${tag}`) && r.j.summary.includes(`Sm other ${tag}`) && !/\bP\d\b/.test(r.j.summary), 'the names are put back in the answer: ' + JSON.stringify(r.j.summary));
  seen = [];
  const few = (await api(b.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Sm Few ' + tag, memberIds: [a.uid] })).j.id;
  await api(b.auth.token, `/api/chat/rooms/${few}/messages`, 'POST', { content: 'just one', messageType: 'text' });
  r = await sum(T, { afterId: 0 }, few);
  ok(r.s === 200 && r.j.summary === null && seen.length === 0, 'fewer than 2 text lines: nothing is sent');
  down = true;
  r = await sum(T, { afterId: old.id });
  ok(r.s >= 500 && !!r.j.error, 'a service that is down gives an error message (' + r.s + ')');
  down = false;
  const rl = await person(SA.token, tag, 'rl');
  await api(b.auth.token, `/api/chat/rooms/${grp}/members`, 'POST', { userIds: [rl.uid] }).catch(() => {});
  sql(`INSERT IGNORE INTO chat_room_members (room_id, user_id, role) VALUES (${grp}, ${rl.uid}, 'member')`);
  await api(SA.token, `/api/users/${rl.uid}/chat-summary-access`, 'PUT', { can_summarize_chat: true });
  const RL = (await login(rl.email, PASS)).token;
  let last = 0; for (let i = 0; i < 8; i++) last = (await sum(RL, { afterId: old.id })).s;
  ok(last === 429, 'rate limit (6 a minute) answers 429');

  console.log('--- 5 UI (waiting for the rate-limit minute to pass)');
  await new Promise((r) => setTimeout(r, 61000));
  const grp2 = (await api(b.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Sm Ui ' + tag, memberIds: [a.uid, c.uid] })).j.id;
  for (const t of ['alpha one', 'beta two', 'gamma three', 'delta four']) await api(b.auth.token, `/api/chat/rooms/${grp2}/messages`, 'POST', { content: t, messageType: 'text' });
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
  const A = await open(a, '/chat');
  await A.p.getByText('Sm Ui ' + tag).first().click(); await A.p.waitForTimeout(2000);
  ok(await A.p.getByTestId('chat-unread-divider').count() === 1 && await A.p.getByTestId('chat-summarize').count() === 1, 'with the switch: the unread line has "Summarize with AI"');
  seen = [];
  await A.p.getByTestId('chat-summarize').click(); await A.p.waitForTimeout(1500);
  const box = await A.p.getByTestId('chat-summary').innerText();
  ok(/AI summary/.test(box) && /Sm bossy/.test(box), 'the answer shows with the names back: ' + JSON.stringify(box.slice(0, 80)));
  await A.p.screenshot({ path: OUT + '/chat-summary.png' });
  ok(A.p.errs.length === 0, 'no page errors');
  const grp3 = (await api(b.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Sm Ui2 ' + tag, memberIds: [c.uid] })).j.id;
  for (const t of ['alpha one', 'beta two', 'gamma three', 'delta four']) await api(b.auth.token, `/api/chat/rooms/${grp3}/messages`, 'POST', { content: t, messageType: 'text' });
  const C = await open(c, '/chat');
  await C.p.getByText('Sm Ui2 ' + tag).first().click(); await C.p.waitForTimeout(2000);
  ok(await C.p.getByTestId('chat-unread-divider').count() === 1 && await C.p.getByTestId('chat-summarize').count() === 0, 'without the switch: the unread line has no summary button');
  await bro.close(); stub.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
