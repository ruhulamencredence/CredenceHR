// Chat R2-A3: what is still waiting when the app is closed (a text, a picked photo/file, a poll, a location) is kept on the
// phone (IndexedDB) and goes when the app is opened again — even before Chat is opened — and never twice.
//   1 offline   four things sent with no connection: they wait (clock), the server has none, IndexedDB holds all four incl. the file
//   2 closed    the page is closed; one of them (the poll) had really reached the server before (same clientId)
//   3 reopened  the app opens on the home page (NOT Chat) with the connection back: the other three arrive, the poll is not doubled,
//               the file is byte-identical, IndexedDB is empty afterwards
//   4 old copy  a text kept by the previous version (localStorage) is sent too
//   5 too old   an item older than 7 days is dropped, not sent
// Chromium; dev server on :3200.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Ob#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method = 'GET', body) => fetch(B + path, { method, headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, kind) {
  const email = `ob.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Ob ${kind} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1, can_send_chat_poll=1, can_send_chat_location=1 WHERE id=${uid}`);
  return { uid, email, name: `Ob ${kind} ${tag}`, auth: await login(email, PASS) };
}
const count = (room, where) => Number(sql(`SELECT COUNT(*) FROM chat_messages WHERE room_id=${room} AND ${where}`));
(async () => {
  const SA = (await login('admin@credence.test', 'ProbePass123')).token;
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA, tag, 'a'), bb = await person(SA, tag, 'b');
  const room = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [bb.uid] })).j.id;
  const bro = await chromium.launch();
  const ctx = await bro.newContext({ viewport: { width: 1280, height: 900 }, geolocation: { latitude: 23.7806, longitude: 90.4193, accuracy: 15 }, permissions: ['geolocation'] });
  await ctx.addInitScript(([t, u]) => {
    localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
    for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
    localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
    try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
  }, [a.auth.token, a.auth.user]);
  const newPage = async () => { const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (x) => p.errs.push(String(x))); await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); }); return p; };
  const idbRows = (p) => p.evaluate(() => new Promise((res) => { const rq = indexedDB.open('chr_chat_outbox_v2'); rq.onerror = () => res(null); rq.onsuccess = () => { const db = rq.result; if (!db.objectStoreNames.contains('items')) return res([]); const g = db.transaction('items').objectStore('items').getAll(); g.onsuccess = () => res(g.result.map((r) => ({ clientId: r.clientId, kind: r.kind, messageType: r.messageType, rt: r.rich && r.rich.messageType, size: r.blob ? r.blob.size : 0, content: r.content }))); }; }));

  console.log('--- 1 offline');
  let p = await newPage();
  await p.goto(B + '/chat'); await p.waitForTimeout(3000);
  await p.getByText(bb.name).first().click(); await p.waitForTimeout(1500);
  await ctx.setOffline(true);
  await p.getByPlaceholder('Type a message').fill('text while offline'); await p.getByRole('button', { name: 'Send', exact: true }).click(); await p.waitForTimeout(600);
  // a photo
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const big = Buffer.concat([png, crypto.randomBytes(200000)]); // not a clean PNG tail, but it is only a "file" to carry: send as a document
  fs.writeFileSync('/tmp/ob-doc.bin', big);
  await p.locator('input[type=file]').first().setInputFiles({ name: 'ob-doc.pdf', mimeType: 'application/pdf', buffer: big });
  const dlg = p.getByRole('dialog', { name: 'Send files' }); await dlg.waitFor({ timeout: 8000 });
  await dlg.getByRole('button', { name: /^Send/ }).last().click(); await p.waitForTimeout(800);
  // a poll
  await p.getByRole('button', { name: 'Attach' }).click(); await p.getByTestId('attach-poll').click(); await p.waitForTimeout(300);
  await p.getByLabel('Question').fill('Offline poll?'); await p.getByLabel('Option 1').fill('yes'); await p.getByLabel('Option 2').fill('no');
  await p.getByTestId('poll-send').click(); await p.waitForTimeout(800);
  // a location
  await p.getByRole('button', { name: 'Attach' }).click(); await p.getByTestId('attach-location').click(); await p.waitForTimeout(2500);
  await p.getByTestId('location-send').click(); await p.waitForTimeout(1200);
  ok(count(room, '1=1') === 0, 'the server has none of the four');
  const rows = await idbRows(p);
  console.log('   IndexedDB:', JSON.stringify(rows));
  ok(rows && rows.length === 4, 'IndexedDB holds all four');
  ok(rows.some((r) => r.kind === 'file' && r.size === big.length), 'the file itself (' + big.length + ' bytes) is in IndexedDB');
  ok(rows.some((r) => r.rt === 'poll') && rows.some((r) => r.rt === 'location') && rows.some((r) => r.kind === 'text'), 'a poll, a location and a text are there too');
  await p.screenshot({ path: OUT + '/chat-outbox-persist-offline.png' });

  console.log('--- 2 closed (the poll had really reached the server before the app closed)');
  const pollItem = rows.find((r) => r.rt === 'poll');
  const pollSent = await api(a.auth.token, `/api/chat/rooms/${room}/messages`, 'POST', { messageType: 'poll', poll: { question: 'Offline poll?', options: ['yes', 'no'], multi: false }, clientId: pollItem.clientId });
  ok(pollSent.s === 200 || pollSent.s === 201, 'the same clientId reached the server once (' + pollSent.s + ')');
  await p.close();

  console.log('--- 3 reopened on the home page (Chat is NOT opened)');
  await ctx.setOffline(false);
  p = await newPage();
  await p.goto(B + '/'); await p.waitForTimeout(9000);
  ok(!/\/chat/.test(p.url()), 'the app is on ' + new URL(p.url()).pathname + ', not in Chat');
  ok(count(room, "message_type='text' AND content='text while offline'") === 1, 'the text arrived, once');
  ok(count(room, "message_type='poll'") === 1, 'the poll is there once (not doubled)');
  ok(count(room, "message_type='location'") === 1, 'the location arrived, once');
  const fileRow = sql(`SELECT attachment_path, attachment_filename FROM chat_messages WHERE room_id=${room} AND message_type='file'`).split('\t');
  ok(fileRow.length === 2 && fileRow[1] === 'ob-doc.pdf', 'the file arrived with its name');
  const full = '/home/user/CredenceHR/uploads/chat/' + (fileRow[0] || '').replace(/^([a-z]+)\//, '$1/');
  ok(fs.existsSync(full) && crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex') === crypto.createHash('sha256').update(big).digest('hex'), 'and it is byte-identical');
  ok((await idbRows(p)).length === 0, 'IndexedDB is empty afterwards');
  ok(p.errs.length === 0, 'no page errors ' + JSON.stringify(p.errs));

  console.log('--- 4 old copy (localStorage of the previous version)');
  await p.evaluate(([uid, room]) => localStorage.setItem(`chr_chat_outbox_v1_${uid}`, JSON.stringify([{ clientId: 'legacy' + Date.now(), roomId: room, content: 'from the old version', createdAt: new Date().toISOString() }])), [a.uid, room]);
  await p.reload(); await p.waitForTimeout(6000);
  ok(count(room, "content='from the old version'") === 1, 'it was sent');
  ok(await p.evaluate((uid) => localStorage.getItem(`chr_chat_outbox_v1_${uid}`), a.uid) === null, 'and the old copy is gone');

  console.log('--- 5 too old');
  await ctx.setOffline(true);
  await p.evaluate(([uid, room]) => new Promise((res) => { const rq = indexedDB.open('chr_chat_outbox_v2'); rq.onsuccess = () => { const tx = rq.result.transaction('items', 'readwrite'); tx.objectStore('items').put({ key: `${uid}:oldone`, userId: uid, clientId: 'oldone', roomId: room, kind: 'text', content: 'ten days old', createdAt: new Date(Date.now() - 10 * 86400000).toISOString() }); tx.oncomplete = () => res(); }; }), [a.uid, room]);
  await ctx.setOffline(false);
  await p.reload(); await p.waitForTimeout(6000);
  ok(count(room, "content='ten days old'") === 0, 'an item older than 7 days is not sent');
  ok((await idbRows(p)).length === 0, 'and it is removed');

  await p.close(); await bro.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
