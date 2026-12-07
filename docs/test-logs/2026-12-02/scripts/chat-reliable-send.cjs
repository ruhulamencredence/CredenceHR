// Chat sending that never loses a message (lib/chatOutbox.ts + ChatRoutes.ts).
//   1 offline send   no connection: the message shows with a clock, the box is
//                    cleared; the connection is back: it goes, once, with a tick
//   2 same id twice  the server keeps one row, answers the second try with the
//                    stored message and announces nothing
//   3 server says no group where only admins send: "Not sent — …", Delete, no Retry
//   4 reconnect      the socket drops, a message arrives meanwhile, it shows up
//                    by itself when the socket is back (no reload)
// Dev server on :3200.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Chat#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method = 'GET', body) => fetch(B + path, { method, headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json().catch(() => ({})));

async function person(SA, tag, kind) {
  const email = `chat.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await api(SA, '/api/employees', 'POST', { name: `Chat ${kind} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS });
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, auth: await login(email, PASS), name: `Chat ${kind} ${tag}` };
}
const rowsOf = (room, text) => Number(sql(`SELECT COUNT(*) FROM chat_messages WHERE room_id=${room} AND content=${JSON.stringify(text).replace(/"/g, "'")}`));

(async () => {
  const SA = (await login('admin@credence.test', 'ProbePass123')).token;
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA, tag, 'a'); const bb = await person(SA, tag, 'b');
  const direct = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [bb.uid] })).id;
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(([t, u]) => {
    localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
    for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
    localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
    try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
  }, [a.auth.token, a.auth.user]);
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (x) => errs.push(String(x)));
  await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
  await p.goto(B + '/chat'); await p.waitForTimeout(3000);
  await p.getByText(bb.name).first().click(); await p.waitForTimeout(1500);
  const box = p.getByPlaceholder('Type a message');
  const sock = (fn) => p.evaluate(async (f) => { const m = await import('/src/lib/chatSocket.ts'); return eval(f)(m.getChatSocket()); }, fn);

  // ---- 1 offline send
  console.log('--- 1 offline send');
  await sock('(s) => s.disconnect()');
  await ctx.setOffline(true);
  await box.fill('sent while offline'); await p.getByRole('button', { name: 'Send', exact: true }).click(); await p.waitForTimeout(1500);
  ok(await box.inputValue() === '', 'the box is cleared at once');
  ok(await p.getByText('sent while offline').count() === 1, 'the message shows in the chat');
  ok(await p.getByLabel('Sending').count() + await p.getByText('Not sent').count() >= 1, 'it is marked as waiting (clock or Not sent)');
  ok(rowsOf(direct, 'sent while offline') === 0, 'the server does not have it yet');
  await p.screenshot({ path: `${OUT}/chat-outbox-offline.png` });
  await ctx.setOffline(false); await sock('(s) => s.connect()'); await p.waitForTimeout(6000);
  ok(rowsOf(direct, 'sent while offline') === 1, 'back online: it went, once');
  ok(await p.getByText('Not sent').count() === 0 && await p.getByLabel('Sending').count() === 0, 'no clock / Not sent left');
  ok(await p.getByText('sent while offline').count() === 1, 'still one bubble (no duplicate)');
  const cid = sql(`SELECT client_id FROM chat_messages WHERE room_id=${direct} AND content='sent while offline'`);
  ok(/^[A-Za-z0-9_-]{8,40}$/.test(cid), `the id made on the phone is stored (${cid})`);

  // ---- 2 same id twice
  console.log('--- 2 same id twice');
  const r1 = await api(a.auth.token, `/api/chat/rooms/${direct}/messages`, 'POST', { content: 'twice', messageType: 'text', clientId: 'dupe-test-' + tag });
  const r2 = await api(a.auth.token, `/api/chat/rooms/${direct}/messages`, 'POST', { content: 'twice', messageType: 'text', clientId: 'dupe-test-' + tag });
  ok(rowsOf(direct, 'twice') === 1, 'one row for two tries');
  ok(r1.id === r2.id && !r1.duplicate && r2.duplicate === true, 'the second try gets the stored message, flagged duplicate');
  const r3 = await api(a.auth.token, `/api/chat/rooms/${direct}/messages`, 'POST', { content: 'twice', messageType: 'text' });
  ok(rowsOf(direct, 'twice') === 2, 'without an id nothing changes (old apps still work)');

  // ---- 3 server says no
  console.log('--- 3 server says no');
  const grp = (await api(bb.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'OnlyAdmins ' + tag, memberIds: [a.uid] })).id;
  await api(bb.auth.token, `/api/chat/rooms/${grp}`, 'PATCH', { send_admins_only: true });
  await p.reload(); await p.waitForTimeout(3000);
  await p.getByText('OnlyAdmins ' + tag).first().click(); await p.waitForTimeout(1500);
  await p.screenshot({ path: `${OUT}/chat-adminsonly.png` });
  const noBox = !(await p.getByPlaceholder('Type a message').first().isVisible().catch(() => false)) && await p.getByText(/can send messages/).count() === 1;
  ok(noBox, 'a member of an admins-only group has no message box (UI side)');
  // the API still says no
  const rej = await fetch(B + `/api/chat/rooms/${grp}/messages`, { method: 'POST', headers: { ...J, authorization: 'Bearer ' + a.auth.token }, body: JSON.stringify({ content: 'nope', messageType: 'text', clientId: 'rej-' + tag }) });
  ok(rej.status === 403 && rowsOf(grp, 'nope') === 0, 'the API refuses it (403) and stores nothing');

  // ---- 3b the failed-bubble UI: a refused send shows Not sent + Delete (no Retry)
  await p.getByText(bb.name).first().click().catch(() => {}); await p.waitForTimeout(800);
  await p.getByText('Chat b ' + tag).first().click().catch(() => {});
  await p.waitForTimeout(800);
  // make the direct chat refuse: A is removed from nothing — use a left-over: block by deleting membership
  sql(`DELETE FROM chat_room_members WHERE room_id=${direct} AND user_id=${a.uid}`);
  await box.fill('refused one'); await p.getByRole('button', { name: 'Send', exact: true }).click(); await p.waitForTimeout(2500);
  ok(await p.getByText(/Not sent/).count() === 1, 'a refused message shows "Not sent — …"');
  ok(await p.getByRole('button', { name: 'Retry' }).count() === 0, 'no Retry when the server said no');
  await p.screenshot({ path: `${OUT}/chat-outbox-refused.png` });
  await p.getByRole('button', { name: 'Delete', exact: true }).first().click(); await p.waitForTimeout(500);
  ok(await p.getByText('refused one').count() === 0, 'Delete takes it away');
  sql(`INSERT INTO chat_room_members (room_id, user_id, role) VALUES (${direct}, ${a.uid}, 'member')`);

  // ---- 4 reconnect catch-up
  console.log('--- 4 reconnect catch-up');
  await p.reload(); await p.waitForTimeout(3000);
  await p.getByText(bb.name).first().click(); await p.waitForTimeout(1500);
  await sock('(s) => { s.io.reconnectionDelay = 6000; s.io.engine.close(); }');
  await p.waitForTimeout(500);
  await api(bb.auth.token, `/api/chat/rooms/${direct}/messages`, 'POST', { content: 'said while you were away', messageType: 'text' });
  ok(await p.getByText('said while you were away').count() === 0, 'while the socket is down it is not on screen');
  await p.waitForTimeout(12000);
  ok(await p.getByText('said while you were away').count() === 1, 'the socket is back: the message appears by itself, no reload');

  // ---- 5 a file with a caption goes through the outbox too
  console.log('--- 5 file with caption');
  await p.reload(); await p.waitForTimeout(3000);
  await p.getByText(bb.name).first().click(); await p.waitForTimeout(1500);
  await p.locator('input[type=file]').first().setInputFiles({ name: 'site-note.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') });
  const dlgF = p.getByRole('dialog', { name: 'Send files' }); await dlgF.waitFor({ timeout: 10000 });
  await dlgF.getByPlaceholder('Add a caption…').fill('see page 2');
  await dlgF.getByRole('button', { name: /Send 1 file/ }).click(); await p.waitForTimeout(3500);
  ok(Number(sql(`SELECT COUNT(*) FROM chat_messages WHERE room_id=${direct} AND content='see page 2' AND attachment_filename='site-note.pdf' AND client_id IS NOT NULL`)) === 1, 'the file and its caption were stored once, with an id');
  ok(await p.getByText('see page 2').count() === 1 && await p.getByText('site-note.pdf').count() === 1, 'one bubble with the file name and the caption');
  ok(await p.getByLabel('Sending').count() === 0, 'no clock left');

  ok(errs.length === 0, 'no page errors ' + JSON.stringify(errs.slice(0, 2)));
  console.log('index:', sql("SELECT GROUP_CONCAT(index_name) FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='chat_messages' AND index_name='uniq_chat_client'"));
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
