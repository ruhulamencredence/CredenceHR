// Chat: a chat made while the other person is online reaches them live.
//   1 direct   A starts a NEW one-to-one chat with B (B already connected) and sends -> B's socket gets receive_message
//   2 group    A makes a NEW group with B and C (both connected) and sends -> both get it; also the "created" note
//   3 forward  A forwards to D (no chat before) -> D gets it live (this path already joined; kept as a guard)
//   4 safety   E, not in the group, gets nothing; an account with Chat off joins no room
// Dev server on :3200 (BASE to change).
const { io } = require('/home/user/nf/node_modules/socket.io-client');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Lv#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, p, method, body) => fetch(B + p, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, n) {
  const email = `lv.${n}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Lv ${n} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, auth: await login(email, PASS) };
}
const connect = (tok) => new Promise((res, rej) => {
  const s = io(B, { auth: { token: tok }, transports: ['websocket'], reconnection: false });
  s.got = [];
  s.on('receive_message', (m) => s.got.push(m));
  s.on('connect', () => setTimeout(() => res(s), 300));
  s.on('connect_error', rej);
});
const sendSock = (s, roomId, content) => new Promise((res) => s.emit('send_message', { roomId, content, clientId: 'lv-' + Math.random().toString(36).slice(2) }, res));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const gotIn = (s, roomId, text) => s.got.some((m) => Number(m.room_id) === Number(roomId) && (!text || m.content === text));
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const [a, b, c, d, e] = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((n) => person(SA.token, tag, n)));
  const [sa, sb, sc, sd, se] = await Promise.all([a, b, c, d, e].map((p) => connect(p.auth.token)));

  console.log('--- 1 direct');
  const dm = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [b.uid] })).j.id;
  ok(!!dm, 'A starts a new one-to-one chat with B');
  sa.emit('join_room', dm); await wait(200); // what ChatPanel does when A opens it
  const r1 = await sendSock(sa, dm, 'hello B ' + tag);
  ok(r1.ok, 'A sends the first message');
  await wait(600);
  ok(gotIn(sb, dm, 'hello B ' + tag), 'B (already online) gets it live');

  console.log('--- 2 group');
  const g = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Lv ' + tag, memberIds: [b.uid, c.uid] })).j.id;
  await wait(600);
  ok(gotIn(sb, g) && gotIn(sc, g), 'B and C see the "created the group" note live');
  sa.emit('join_room', g); await wait(200);
  await sendSock(sa, g, 'hi team ' + tag);
  await wait(600);
  ok(gotIn(sb, g, 'hi team ' + tag) && gotIn(sc, g, 'hi team ' + tag), 'B and C get the first group message live');

  console.log('--- 3 forward');
  const mid = Number(sql(`SELECT id FROM chat_messages WHERE room_id=${g} AND content='hi team ${tag}'`));
  const fw = await api(a.auth.token, `/api/chat/messages/${mid}/forward`, 'POST', { userIds: [d.uid] });
  await wait(600);
  ok(fw.s === 200 && sd.got.some((m) => m.content === 'hi team ' + tag), 'D gets a forward into a new chat live');

  console.log('--- 4 safety');
  ok(!se.got.length, 'E, in none of these chats, got nothing');
  sql(`UPDATE users SET can_use_chat=0 WHERE id=${e.uid}`);
  await wait(31000); // canUseChat keeps its answer 30 s
  const g2 = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Lv2 ' + tag, memberIds: [b.uid, e.uid] })).j.id;
  await wait(600);
  ok(Number(sql(`SELECT COUNT(*) FROM chat_room_members WHERE room_id=${g2} AND user_id=${e.uid}`)) === 0, 'an account with Chat off is not added');
  ok(!se.got.length, 'and its socket got nothing');

  [sa, sb, sc, sd, se].forEach((s) => s.close());
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
