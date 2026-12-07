// Chat 3.2a: scheduled messages (Module Access -> Chat: schedule messages).
//   1 switch   403 without it; Module Access turns it on
//   2 rules    too soon / too far / empty refused; a chat you are not in refused; admins-only group refused;
//              at most 20 waiting; list and cancel are yours only
//   3 sending  "Send now" sends at once; the background job sends what is due (and only once, with an id);
//              if the sender may not write there any more it is marked failed with the reason
//   4 UI       text in the box -> 📎 -> Schedule message (prefilled) -> listed, box cleared; when due it
//              appears live in the other browser
// Dev server on :3200 (the job runs every 30 s).
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Sch#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method, body) => fetch(B + path, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, kind) {
  const email = `sch.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Sch ${kind} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name: `Sch ${kind} ${tag}`, auth: await login(email, PASS) };
}
const iso = (ms) => new Date(Date.now() + ms).toISOString();
const msgs = (room) => Number(sql(`SELECT COUNT(*) FROM chat_messages WHERE room_id=${room}`));
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA.token, tag, 'a'); const bb = await person(SA.token, tag, 'b'); const cc = await person(SA.token, tag, 'c');
  const room = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [bb.uid] })).j.id;
  const other = (await api(bb.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [cc.uid] })).j.id;
  const grp = (await api(bb.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Sch Group ' + tag, memberIds: [a.uid] })).j.id;
  const sched = (tok, rm, body) => api(tok, `/api/chat/rooms/${rm}/scheduled`, 'POST', body);

  console.log('--- 1 switch');
  let r = await sched(a.auth.token, room, { content: 'hi', sendAt: iso(3600e3) });
  ok(r.s === 403 && r.j.code === 'SCHEDULE_NOT_ALLOWED', '403 without the switch');
  ok(a.auth.user.can_schedule_chat_message === false, 'a new account does not have it');
  const put = await fetch(B + `/api/users/${a.uid}/chat-schedule-access`, { method: 'PUT', headers: { ...J, authorization: 'Bearer ' + SA.token }, body: JSON.stringify({ can_schedule_chat_message: true }) });
  ok(put.status === 200, 'Module Access turns it on');
  const a2 = await login(a.email, PASS); const T = a2.token;
  ok(a2.user.can_schedule_chat_message === true, 'the account now has it');

  console.log('--- 2 rules');
  ok((await sched(T, room, { content: 'hi', sendAt: iso(20e3) })).s === 400, 'too soon (20 s): 400');
  ok((await sched(T, room, { content: 'hi', sendAt: iso(-3600e3) })).s === 400, 'in the past: 400');
  ok((await sched(T, room, { content: 'hi', sendAt: iso(100 * 86400e3) })).s === 400, 'more than 90 days: 400');
  ok((await sched(T, room, { content: '   ', sendAt: iso(3600e3) })).s === 400, 'empty: 400');
  ok((await sched(T, room, { content: 'hi', sendAt: 'not a date' })).s === 400, 'not a date: 400');
  ok((await sched(T, other, { content: 'hi', sendAt: iso(3600e3) })).s === 403, 'a chat you are not in: 403');
  await api(bb.auth.token, `/api/chat/rooms/${grp}`, 'PATCH', { send_admins_only: true });
  ok((await sched(T, grp, { content: 'hi', sendAt: iso(3600e3) })).s === 403, 'a group where only admins write: 403');
  await api(bb.auth.token, `/api/chat/rooms/${grp}`, 'PATCH', { send_admins_only: false });
  const first = await sched(T, room, { content: 'later one', sendAt: iso(3600e3) });
  ok(first.s === 200 && first.j.status === 'pending' && first.j.room_name === bb.name, 'one is scheduled (shows the chat name)');
  const sendAtGot = new Date(first.j.send_at).getTime() - Date.now();
  ok(sendAtGot > 3500e3 && sendAtGot < 3700e3, 'the time is kept as the instant asked for');
  const mineList = await api(T, '/api/chat/scheduled');
  ok(mineList.j.length === 1 && mineList.j[0].content === 'later one', 'the list shows it');
  ok((await api(bb.auth.token, '/api/chat/scheduled')).j.length === 0, "someone else's list is empty");
  ok((await api(bb.auth.token, `/api/chat/scheduled/${first.j.id}`, 'DELETE')).s === 404, "someone else cannot cancel it");
  ok((await api(T, `/api/chat/scheduled/${first.j.id}`, 'DELETE')).s === 200 && (await api(T, '/api/chat/scheduled')).j.length === 0, 'the maker cancels it');
  ok(sql(`SELECT content FROM chat_scheduled WHERE id=${first.j.id}`) === '', '…and the text of a cancelled one is emptied');
  const before = msgs(room);
  let made = 0; for (let i = 0; i < 20; i++) if ((await sched(T, room, { content: 'bulk ' + i, sendAt: iso(3600e3 + i * 1000) })).s === 200) made++;
  ok(made === 20 && (await sched(T, room, { content: 'one too many', sendAt: iso(3600e3) })).s === 400, 'twenty waiting is the limit; the 21st is refused');
  for (const it of (await api(T, '/api/chat/scheduled')).j) await api(T, `/api/chat/scheduled/${it.id}`, 'DELETE');
  ok(msgs(room) === before, 'cancelled ones were never sent');

  console.log('--- 3 sending');
  const now1 = await sched(T, room, { content: 'send me now', sendAt: iso(3600e3) });
  const sn = await api(T, `/api/chat/scheduled/${now1.j.id}/send-now`, 'POST');
  ok(sn.s === 200 && Number(sql(`SELECT COUNT(*) FROM chat_messages WHERE room_id=${room} AND content='send me now' AND sender_id=${a.uid}`)) === 1, 'Send now sends it at once');
  ok((await api(T, '/api/chat/scheduled')).j.length === 0, '…and it leaves the waiting list');
  ok(sql(`SELECT content FROM chat_scheduled WHERE id=${now1.j.id}`) === '', 'the waiting copy of the text is emptied once sent (the message itself holds it)');
  const due = await sched(T, room, { content: 'the job sends me', sendAt: iso(3600e3) });
  sql(`UPDATE chat_scheduled SET send_at = NOW() - INTERVAL 5 SECOND WHERE id=${due.j.id}`);
  const failing = await sched(T, grp, { content: 'will fail', sendAt: iso(3600e3) });
  sql(`UPDATE chat_scheduled SET send_at = NOW() - INTERVAL 5 SECOND WHERE id=${failing.j.id}`);
  await api(bb.auth.token, `/api/chat/rooms/${grp}`, 'PATCH', { send_admins_only: true });
  console.log('  …waiting for the background job (up to ~50 s)');
  for (let i = 0; i < 12; i++) { await new Promise((r) => setTimeout(r, 5000)); if (sql(`SELECT status FROM chat_scheduled WHERE id=${due.j.id}`) !== 'pending') break; }
  ok(sql(`SELECT status FROM chat_scheduled WHERE id=${due.j.id}`) === 'sent', 'the job sent the one that was due');
  ok(Number(sql(`SELECT COUNT(*) FROM chat_messages WHERE room_id=${room} AND content='the job sends me' AND client_id='sched-${due.j.id}'`)) === 1, '…once, with its own id');
  ok(sql(`SELECT status FROM chat_scheduled WHERE id=${failing.j.id}`) === 'failed', 'one the sender may not send any more is marked failed');
  const fl = (await api(T, '/api/chat/scheduled')).j.find((x) => x.id === failing.j.id);
  ok(fl && /only group admins/i.test(fl.error || ''), 'its list entry says why (' + (fl && fl.error) + ')');
  ok((await api(T, `/api/chat/scheduled/${failing.j.id}`, 'DELETE')).s === 200, 'a failed one can be deleted');
  await api(bb.auth.token, `/api/chat/rooms/${grp}`, 'PATCH', { send_admins_only: false });

  console.log('--- 4 UI');
  const b = await chromium.launch();
  const open = async (auth, who) => {
    const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [auth.token, auth.user]);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(String(e)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + '/chat'); await p.waitForTimeout(3000);
    await p.getByText(who).first().click(); await p.waitForTimeout(1800);
    return { ctx, p };
  };
  const A = await open(a2, bb.name); const Bb = await open(bb.auth, a.name);
  const box = A.p.getByPlaceholder('Type a message').first();
  await box.fill('written now, sent later');
  await A.p.getByRole('button', { name: 'Attach' }).click(); await A.p.waitForTimeout(300);
  await A.p.getByTestId('attach-schedule').click(); await A.p.waitForTimeout(500);
  ok((await A.p.getByLabel('Message', { exact: true }).inputValue()) === 'written now, sent later', 'the popup starts with the text from the box');
  await A.p.screenshot({ path: `${OUT}/chat-schedule-composer.png` });
  await A.p.getByTestId('schedule-send').click(); await A.p.waitForTimeout(1500);
  ok(await A.p.getByTestId('scheduled-row').count() === 1 && /written now, sent later/.test(await A.p.getByTestId('scheduled-row').innerText()), 'it is listed as waiting');
  await A.p.screenshot({ path: `${OUT}/chat-schedule-list.png` });
  await A.p.keyboard.press('Escape'); await A.p.mouse.click(5, 5).catch(() => {});
  ok((await box.inputValue()) === '', 'the box was cleared');
  const sid = sql(`SELECT id FROM chat_scheduled WHERE sender_id=${a.uid} AND content='written now, sent later' AND status='pending'`);
  sql(`UPDATE chat_scheduled SET send_at = NOW() - INTERVAL 5 SECOND WHERE id=${sid}`);
  let seen = false;
  for (let i = 0; i < 12 && !seen; i++) { await Bb.p.waitForTimeout(5000); seen = (await Bb.p.getByText('written now, sent later').count()) > 0; }
  ok(seen, 'when it is due, it appears in the other browser live');
  ok(A.p.errs.length === 0 && Bb.p.errs.length === 0, 'no page errors ' + JSON.stringify([...A.p.errs, ...Bb.p.errs].slice(0, 2)));
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
