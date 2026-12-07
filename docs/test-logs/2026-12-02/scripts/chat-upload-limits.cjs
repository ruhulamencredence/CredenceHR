// Chat R2-A1 / A4: uploads are streamed to disk (not held in server memory) and one account's sending is limited.
//   1 memory   3 uploads of 45 MB at once: the server process may not grow by their size (RSS peak, /proc)
//   2 intact   the file that comes back is byte-for-byte the one sent
//   3 refused  too big (declared and chunked), not a member, a video without the switch, a cut-off upload,
//              a repeated client id -> the right answer, no message, nothing left in the temp folder
//   4 limits   a typed message over 4000 letters (REST, socket, edit); the 16th file in a minute and the 41st
//              message in 10 s get 429 RATE_LIMITED, and sending works again after the wait
// Dev server on :3200 (cwd = the repo, so the temp folder is uploads/chat/tmp). BEFORE=1 only reports the memory
// numbers (to run it against the old code).
const { io } = require('/home/user/CredenceHR/node_modules/socket.io-client');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const TMP = process.env.CHAT_TMP || '/home/user/CredenceHR/uploads/chat/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Upl#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, p, method, body) => fetch(B + p, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function person(SA, tag, n, video) {
  const email = `upl.${n}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Upl ${n} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1, can_send_chat_video=${video ? 1 : 0} WHERE id=${uid}`);
  return { uid, auth: await login(email, PASS) };
}
const serverPid = () => Number(execSync(`ss -ltnp 'sport = :3200' | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2`).toString().trim());
const rss = (pid) => Number((fs.readFileSync(`/proc/${pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/) || [])[1] || 0) / 1024;
const tmpFiles = () => { try { return fs.readdirSync(TMP).length; } catch { return 0; } };
const upload = (tok, room, buf, extra = '', cid) => fetch(`${B}/api/chat/rooms/${room}/messages?messageType=file&filename=x.bin&mimetype=application%2Foctet-stream&clientId=${cid || 'u' + crypto.randomBytes(5).toString('hex')}${extra}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', authorization: 'Bearer ' + tok }, body: buf }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const sock = (tok) => new Promise((res) => { const s = io(B, { auth: { token: tok }, transports: ['websocket'] }); s.on('connect', () => res(s)); });
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA.token, tag, 'a', true), b = await person(SA.token, tag, 'b', true), out = await person(SA.token, tag, 'out', true), nov = await person(SA.token, tag, 'nov', false);
  const room = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [b.uid] })).j.id;
  const room2 = (await api(nov.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [b.uid] })).j.id;
  const pid = serverPid();

  console.log('--- 1 memory');
  const big = crypto.randomBytes(45 * 1024 * 1024);
  const a2 = await person(SA.token, tag, 'a2', true), a3 = await person(SA.token, tag, 'a3', true);
  const r2 = (await api(a2.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [b.uid] })).j.id;
  const r3 = (await api(a3.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [b.uid] })).j.id;
  await wait(1500);
  const base = rss(pid); let peak = base; const t = setInterval(() => { peak = Math.max(peak, rss(pid)); }, 25);
  const rs = await Promise.all([upload(a.auth.token, room, big), upload(a2.auth.token, r2, big), upload(a3.auth.token, r3, big)]);
  clearInterval(t); peak = Math.max(peak, rss(pid));
  console.log(`   server RSS before ${base.toFixed(0)} MB, peak ${peak.toFixed(0)} MB, growth ${(peak - base).toFixed(0)} MB for 3 x 45 MB`);
  ok(rs.every((x) => x.s === 200), 'all three uploads accepted');
  if (process.env.BEFORE) { console.log('(BEFORE mode: numbers only)'); process.exit(0); }
  ok(peak - base < 80, 'the server did not hold the files in memory (growth < 80 MB; buffered it was well over 135 MB)');

  console.log('--- 2 intact');
  const m = rs[0].j;
  const got = Buffer.from(await (await fetch(`${B}/api/chat/messages/${m.id}/attachment`, { headers: { authorization: 'Bearer ' + b.auth.token } })).arrayBuffer());
  ok(got.length === big.length && crypto.createHash('sha256').update(got).digest('hex') === crypto.createHash('sha256').update(big).digest('hex'), 'the file comes back byte for byte (45 MB)');
  ok(tmpFiles() === 0, 'nothing left in the temp folder after accepted uploads');

  console.log('--- 3 refused');
  const before = Number(sql(`SELECT COUNT(*) FROM chat_messages WHERE room_id=${room}`));
  const over = await upload(b.auth.token, room, Buffer.alloc(51 * 1024 * 1024));
  ok(over.s === 413 || over.s === 0, 'declared 51 MB: 413 (' + over.s + ')');
  // chunked, no length: the cap is enforced while it arrives
  const chunked = await new Promise((res) => {
    const u = new URL(B);
    const rq = http.request({ host: u.hostname, port: u.port, method: 'POST', path: `/api/chat/rooms/${room}/messages?messageType=file&filename=y.bin&mimetype=application%2Foctet-stream&clientId=ck${Date.now()}`, headers: { 'content-type': 'application/octet-stream', authorization: 'Bearer ' + b.auth.token, 'transfer-encoding': 'chunked' } }, (r) => { let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => res({ s: r.statusCode, d })); });
    rq.on('error', () => res({ s: 0 }));
    const chunk = Buffer.alloc(1024 * 1024); let n = 0;
    const pump = () => { while (n < 52) { n++; if (!rq.write(chunk)) return rq.once('drain', pump); } rq.end(); };
    pump();
  });
  ok(chunked.s === 413 || chunked.s === 0, 'chunked past 50 MB: 413 while it arrives (' + chunked.s + ')');
  const outsider = await upload(out.auth.token, room, Buffer.alloc(1024));
  ok(outsider.s === 403, 'not a member: 403 before the file is read');
  const vid = await fetch(`${B}/api/chat/rooms/${room2}/messages?messageType=video&filename=v.mp4&mimetype=video%2Fmp4&clientId=v${Date.now()}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', authorization: 'Bearer ' + nov.auth.token }, body: Buffer.alloc(2048) });
  ok(vid.status === 403, 'a video without the Send videos switch: 403');
  // cut off half way
  await new Promise((res) => {
    const u = new URL(B);
    const rq = http.request({ host: u.hostname, port: u.port, method: 'POST', path: `/api/chat/rooms/${room}/messages?messageType=file&filename=z.bin&mimetype=application%2Foctet-stream&clientId=cut${Date.now()}`, headers: { 'content-type': 'application/octet-stream', authorization: 'Bearer ' + b.auth.token, 'content-length': String(10 * 1024 * 1024) } });
    rq.on('error', () => {}); rq.write(Buffer.alloc(2 * 1024 * 1024)); setTimeout(() => { rq.destroy(); res(); }, 400);
  });
  await wait(1500);
  ok(tmpFiles() === 0, 'a cut-off upload leaves nothing in the temp folder');
  const dupId = 'dup' + Date.now();
  const d1 = await upload(b.auth.token, room, Buffer.from('hello'), '', dupId); const d2 = await upload(b.auth.token, room, Buffer.from('hello'), '', dupId);
  ok(d1.s === 200 && d2.s === 200 && d1.j.id === d2.j.id, 'the same client id twice: the same message');
  await wait(300);
  ok(tmpFiles() === 0, 'and no temp file stays after the duplicate');
  const after = Number(sql(`SELECT COUNT(*) FROM chat_messages WHERE room_id=${room}`));
  ok(after === before + 1, 'only the one message was added in this room by this part (' + (after - before) + ')');

  console.log('--- 4 limits');
  const lim = await person(SA.token, tag, 'lim', true);
  const rl = (await api(lim.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [b.uid] })).j.id;
  const ok4000 = await api(lim.auth.token, `/api/chat/rooms/${rl}/messages`, 'POST', { content: 'a'.repeat(4000), messageType: 'text', clientId: 'l1' + Date.now() });
  const bad = await api(lim.auth.token, `/api/chat/rooms/${rl}/messages`, 'POST', { content: 'a'.repeat(4001), messageType: 'text', clientId: 'l2' + Date.now() });
  ok(ok4000.s === 200 && bad.s === 400 && bad.j.code === 'TOO_LONG', '4000 letters go, 4001 are refused with TOO_LONG');
  const sk = await sock(lim.auth.token); await wait(300);
  const ack = await new Promise((res) => sk.emit('send_message', { roomId: rl, content: 'b'.repeat(4001), clientId: 'l3' + Date.now() }, res));
  ok(ack.ok === false && ack.code === 'TOO_LONG', 'over the socket too');
  const ed = await api(lim.auth.token, `/api/chat/messages/${ok4000.j.id}/edit`, 'POST', { content: 'c'.repeat(4001) });
  ok(ed.s === 400 && ed.j.code === 'TOO_LONG', 'an edit cannot go over it either');
  // rate: files — 15 a minute (1 used? no: the 4000-letter one was a message)
  const rates = []; for (let i = 0; i < 16; i++) rates.push((await upload(lim.auth.token, rl, Buffer.from('f' + i))).s);
  ok(rates.slice(0, 15).every((x) => x === 200) && rates[15] === 429, 'files: 15 go, the 16th gets 429 (' + rates.join(',') + ')');
  const f16 = await upload(lim.auth.token, rl, Buffer.from('again'));
  ok(f16.s === 429 && f16.j.code === 'RATE_LIMITED' && /wait \d+ second/.test(f16.j.error || ''), 'the answer says how long to wait: ' + f16.j.error);
  ok(tmpFiles() === 0, 'a rate-limited upload leaves nothing in the temp folder');
  // messages: 40 per 10 s (the 4000-letter message and the refused ones above already count: 2 + the ack/edit don't send)
  const lim2 = await person(SA.token, tag, 'lim2', true);
  const rl2 = (await api(lim2.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [b.uid] })).j.id;
  const mc = []; for (let i = 0; i < 42; i++) mc.push((await api(lim2.auth.token, `/api/chat/rooms/${rl2}/messages`, 'POST', { content: 'm' + i, messageType: 'text', clientId: 'mm' + i + Date.now() })).s);
  const nOk = mc.filter((x) => x === 200).length, n429 = mc.filter((x) => x === 429).length;
  ok(nOk === 40 && n429 === 2, 'messages: 40 in 10 s go, the rest get 429 (' + nOk + ' ok, ' + n429 + ' too fast)');
  const sk2 = await sock(lim2.auth.token); await wait(300);
  const ack2 = await new Promise((res) => sk2.emit('send_message', { roomId: rl2, content: 'x', clientId: 'so' + Date.now() }, res));
  ok(ack2.ok === false && ack2.code === 'RATE_LIMITED', 'the socket answer carries RATE_LIMITED');
  await wait(10500);
  const later = await api(lim2.auth.token, `/api/chat/rooms/${rl2}/messages`, 'POST', { content: 'later', messageType: 'text', clientId: 'later' + Date.now() });
  ok(later.s === 200, 'after the wait, sending works again');
  sk.disconnect(); sk2.disconnect();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
