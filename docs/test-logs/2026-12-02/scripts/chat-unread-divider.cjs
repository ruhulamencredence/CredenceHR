// Chat R2-B1: "N unread messages" line, the thread starting there, and the ↓ button.
//   1 API    unread-marker: where reading stopped, how many are waiting (own and system lines do not count), 403 for a stranger
//   2 small  5 unread: the line says "5 unread messages", sits above the first of them and is on screen; the chat list badge clears
//   3 again  leaving and coming back: no line (everything was read)
//   4 many   130 unread (more than a page): the line says 130, is on screen, and the earlier messages are still above it
//   5 button the ↓ button shows only when scrolled away from the newest message and takes you back to it
// Chromium; dev server on :3200.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Unr#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, p, method, body) => fetch(B + p, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function person(SA, tag, n) {
  const email = `unr.${n}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Unr ${n} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, name: `Unr ${n} ${tag}`, auth: await login(email, PASS) };
}
const send = (p, room, text) => api(p.auth.token, `/api/chat/rooms/${room}/messages`, 'POST', { content: text, messageType: 'text', clientId: 'u' + Math.random().toString(36).slice(2, 10) });
const bulk = (room, sender, n, prefix) => { const vals = []; for (let i = 1; i <= n; i++) vals.push(`(${room}, ${sender}, 'text', '${prefix} ${i}')`); sql(`INSERT INTO chat_messages (room_id, sender_id, message_type, content) VALUES ${vals.join(',')}`); };
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA.token, tag, 'a'), bb = await person(SA.token, tag, 'b'), st = await person(SA.token, tag, 'stranger');
  const room = (await api(bb.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [a.uid] })).j.id;

  const bro = await chromium.launch();
  const ctx = await bro.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(([t, u]) => {
    localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
    for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
    localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
    try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
  }, [a.auth.token, a.auth.user]);
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
  await p.goto(B + '/chat'); await p.waitForTimeout(3000);
  // Older messages that A reads first.
  for (let i = 1; i <= 3; i++) await send(bb, room, `old ${i}`);
  await p.reload(); await p.waitForTimeout(2500);
  await p.getByText(bb.name).first().click(); await p.waitForTimeout(1500);
  await p.getByText('old 3').first().waitFor();
  ok(await p.getByTestId('chat-unread-divider').count() === 1 && /3 unread messages/.test(await p.getByTestId('chat-unread-divider').innerText()), 'the first time, the 3 older messages are unread: "3 unread messages"');
  await p.goto(B + '/chat'); await p.waitForTimeout(2500);

  console.log('--- 1 API');
  await send(bb, room, 'new 1'); await send(bb, room, 'new 2');
  await send(a, room, 'my own reply');  // own messages do not count
  await send(bb, room, 'new 3'); await send(bb, room, 'new 4'); await send(bb, room, 'new 5');
  sql(`INSERT INTO chat_messages (room_id, sender_id, message_type, content) VALUES (${room}, ${bb.uid}, 'system', 'a system line')`);
  const mk = await api(a.auth.token, `/api/chat/rooms/${room}/unread-marker`);
  const first = Number(sql(`SELECT MIN(id) FROM chat_messages WHERE room_id=${room} AND content='new 1'`));
  ok(mk.s === 200 && mk.j.unread === 5 && mk.j.firstUnreadId === first && mk.j.lastReadId > 0, 'unread-marker: 5 waiting (own and system lines not counted), first = new 1 (' + JSON.stringify(mk.j) + ')');
  ok((await api(st.auth.token, `/api/chat/rooms/${room}/unread-marker`)).s === 403, 'a stranger gets 403');
  ok((await api(bb.auth.token, `/api/chat/rooms/${room}/unread-marker`)).j.unread === 1, 'the other person has only A\'s one reply waiting (their own messages never count)');

  console.log('--- 2 small');
  await p.reload(); await p.waitForTimeout(2500);
  await p.getByText(bb.name).first().click(); await p.waitForTimeout(2500);
  const div = p.getByTestId('chat-unread-divider');
  ok(await div.count() === 1 && /5 unread messages/.test(await div.innerText()), 'the line says "5 unread messages"');
  const geo = await p.evaluate(() => {
    const c = document.querySelector('.chat-thread'); const d = document.querySelector('[data-testid="chat-unread-divider"]');
    const next = d.nextElementSibling; const prev = d.previousElementSibling;
    const cr = c.getBoundingClientRect(), dr = d.getBoundingClientRect();
    return { visible: dr.top >= cr.top - 2 && dr.bottom <= cr.bottom, nextText: next?.innerText || '', prevText: prev?.innerText || '' };
  });
  ok(geo.visible, 'the line is on screen when the chat opens');
  ok(/new 1/.test(geo.nextText) && /old 3/.test(geo.prevText), 'it sits between "old 3" and "new 1"');
  await p.screenshot({ path: `${OUT}/chat-unread-divider.png` });
  await wait(500);
  const mk2 = await api(a.auth.token, `/api/chat/rooms/${room}/unread-marker`);
  ok(mk2.j.unread === 0, 'opening the chat marked it read');

  console.log('--- 3 again');
  await p.goto(B + '/chat'); await p.waitForTimeout(2500);
  await p.getByText(bb.name).first().click(); await p.waitForTimeout(2000);
  ok(await p.getByTestId('chat-unread-divider').count() === 0, 'coming back later: no line');

  console.log('--- 4 many');
  bulk(room, bb.uid, 130, 'bulk');
  await p.goto(B + '/chat'); await p.waitForTimeout(3000);
  await p.getByText(bb.name).first().click(); await p.waitForTimeout(3500);
  const d4 = p.getByTestId('chat-unread-divider');
  ok(await d4.count() === 1 && /130 unread messages/.test(await d4.innerText()), 'the line says "130 unread messages" (more than one page)');
  const g4 = await p.evaluate(() => {
    const c = document.querySelector('.chat-thread'); const d = document.querySelector('[data-testid="chat-unread-divider"]');
    const cr = c.getBoundingClientRect(), dr = d.getBoundingClientRect();
    return { visible: dr.top >= cr.top - 2 && dr.bottom <= cr.bottom, next: d.nextElementSibling?.innerText || '', prev: d.previousElementSibling?.innerText || '', n: c.querySelectorAll('[data-msg-id]').length };
  });
  ok(g4.visible && /bulk 1\b/.test(g4.next), 'the line is on screen, above "bulk 1" (' + g4.next.slice(0, 20).replace(/\n/g, ' ') + ')');
  ok(g4.n > 130 && g4.prev.length > 0, 'the earlier messages were loaded above it (' + g4.n + ' on the page)');

  console.log('--- 5 button');
  ok(await p.getByTestId('chat-scroll-bottom').count() === 1, 'standing at the line with 130 messages below, the ↓ button is already offered');
  await p.evaluate(() => { const c = document.querySelector('.chat-thread'); c.scrollTop = 0; });
  await p.waitForTimeout(600);
  ok(await p.getByTestId('chat-scroll-bottom').count() === 1, 'scrolled to the top: the ↓ button shows');
  await p.getByTestId('chat-scroll-bottom').click(); await p.waitForTimeout(1500);
  const atBottom = await p.evaluate(() => { const c = document.querySelector('.chat-thread'); return c.scrollHeight - c.scrollTop - c.clientHeight < 40; });
  ok(atBottom, 'it takes you to the newest message');
  ok(await p.getByTestId('chat-scroll-bottom').count() === 0, 'and goes away');
  ok(errs.length === 0, 'no page errors ' + JSON.stringify(errs.slice(0, 2)));
  await bro.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
