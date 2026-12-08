// Phone chat head pops out on a new message on any page (like Messenger):
// 1 Off the Dashboard there is no chat head (as before).
// 2 A message arrives (Abdul Hamid -> admin) while admin is on Timesheet:
//   the head pops out with a preview of who wrote what.
// 3 Tapping the preview opens the window on that very chat.
// 4 Closing the window keeps the head; dragging it onto the ✕ puts it away.
// 5 A message in a muted chat doesn't pop it out.
// 6 Dashboard: the head is always there, no ✕ while dragging it.
// Needs the app on :3200 (BASE to change) and the local test account
// hamid.guard@credence.test / HamidPass123 (a direct chat with admin).
const { chromium, devices } = require('playwright');
const B = process.env.BASE || 'http://localhost:3200';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const login = async (identifier, password) => (await fetch(B + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier, password }) })).json();
(async () => {
  const admin = await login('admin@credence.test', 'ProbePass123');
  const hamid = await login('hamid.guard@credence.test', 'HamidPass123');
  const AH = { authorization: 'Bearer ' + admin.token, 'content-type': 'application/json' };
  const HH = { authorization: 'Bearer ' + hamid.token, 'content-type': 'application/json' };
  const room = await (await fetch(B + '/api/chat/rooms', { method: 'POST', headers: HH, body: JSON.stringify({ type: 'direct', memberIds: [admin.user.id] }) })).json();
  const roomId = room.id || room.roomId;
  await fetch(B + `/api/chat/rooms/${roomId}/mute`, { method: 'PUT', headers: AH, body: JSON.stringify({ for: 'off' }) }).catch(() => {});
  const send = (content) => fetch(B + `/api/chat/rooms/${roomId}/messages`, { method: 'POST', headers: HH, body: JSON.stringify({ content, messageType: 'text' }) }).then((r) => r.status);

  const br = await chromium.launch();
  const ctx = await br.newContext({ ...devices['Pixel 7'] }); const pg = await ctx.newPage();
  await pg.goto(B + '/privacy');
  await pg.evaluate((a) => { localStorage.setItem('mpr_token', a.token); localStorage.setItem('mpr_user', JSON.stringify(a.user)); localStorage.removeItem('chr_chat_head_pos'); }, admin);
  await pg.goto(B + '/'); await pg.waitForTimeout(5000);
  await pg.addStyleTag({ content: '[data-location-disclosure]{display:none!important}' });
  const head = pg.locator('button[aria-label^="Chat"][aria-label*="drag"], button[aria-label="Close chat"]');
  const nav = pg.locator('nav.fixed.bottom-0');
  const dragTo = async (x, y) => {
    const b = await head.boundingBox();
    await pg.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await pg.mouse.down();
    await pg.mouse.move(b.x + 10, b.y - 10, { steps: 4 });
    await pg.mouse.move(x, y, { steps: 10 }); await pg.waitForTimeout(200);
  };

  // 6 — Dashboard: always there, no ✕ while dragging
  ok(await head.count() === 1, 'Dashboard: chat head shown');
  await dragTo(150, 500);
  ok(await pg.getByTestId('chat-head-bin').count() === 0, 'Dashboard: no ✕ while dragging');
  await pg.mouse.up(); await pg.waitForTimeout(400);
  await pg.evaluate(() => localStorage.removeItem('chr_chat_head_pos'));

  // 1 — Timesheet: none
  await nav.getByText('Timesheet', { exact: true }).click(); await pg.waitForTimeout(2500);
  ok(await head.count() === 0, 'Timesheet: no chat head before a message');

  // 2 — a message arrives
  const text = 'Pop test ' + Date.now();
  ok((await send(text)) < 300, 'Hamid sends a message');
  await pg.waitForTimeout(2500);
  ok(await head.count() === 1, 'Timesheet: chat head popped out');
  const pv = pg.getByTestId('chat-head-preview');
  ok(await pv.count() === 1 && (await pv.innerText()).includes('Abdul Hamid') && (await pv.innerText()).includes(text), `preview shows sender + text (${(await pv.innerText().catch(() => '')).replace(/\n/g, ' / ')})`);
  await pg.screenshot({ path: `${__dirname}/../chat-head-pop-preview.png` });

  // 3 — tap the preview: window opens on that chat
  await pv.click(); await pg.waitForTimeout(3000);
  const win = pg.locator('[role="dialog"][aria-label="Chat"]');
  ok(await win.count() === 1, 'window opened');
  ok(await win.getByText(text).count() > 0, 'window opened on Hamid\'s chat (message visible)');
  await pg.screenshot({ path: `${__dirname}/../chat-head-pop-open.png` });
  await head.click(); await pg.waitForTimeout(800);
  ok(await win.count() === 0 && await head.count() === 1, 'window closed, head stays on Timesheet');
  await pg.waitForTimeout(5500);
  ok(await pv.count() === 0, 'preview gone after a few seconds');

  // 4 — drag onto the ✕
  const vw = 412, vh = (await pg.evaluate(() => innerHeight));
  await dragTo(vw / 2, vh - 112 - 32);
  ok(await pg.getByTestId('chat-head-bin').count() === 1, '✕ shows while dragging off the Dashboard');
  await pg.screenshot({ path: `${__dirname}/../chat-head-pop-bin.png` });
  await pg.mouse.up(); await pg.waitForTimeout(600);
  ok(await head.count() === 0, 'dropped on ✕: head removed');
  await nav.getByText('Leave', { exact: true }).click(); await pg.waitForTimeout(1500);
  ok(await head.count() === 0, 'stays away on another page');

  // 4b — dragged elsewhere (not on ✕) keeps it
  await send('second ' + Date.now()); await pg.waitForTimeout(2500);
  ok(await head.count() === 1, 'next message: pops out again (Leave page)');
  await dragTo(40, 400); await pg.mouse.up(); await pg.waitForTimeout(600);
  ok(await head.count() === 1, 'dropped away from ✕: stays');
  await dragTo(vw / 2, vh - 112 - 32); await pg.mouse.up(); await pg.waitForTimeout(600);

  // 5 — muted chat: no pop
  const mr = await fetch(B + `/api/chat/rooms/${roomId}/mute`, { method: 'PUT', headers: AH, body: JSON.stringify({ for: '8h' }) });
  const muted = (await (await fetch(B + '/api/chat/rooms', { headers: AH })).json()).find((r) => r.id === roomId);
  ok(!!muted?.muted_until, `chat muted for the test (${mr.status} ${muted?.muted_until})`);
  await send('muted ' + Date.now()); await pg.waitForTimeout(2500);
  ok(await head.count() === 0, 'muted chat: no pop');
  await fetch(B + `/api/chat/rooms/${roomId}/mute`, { method: 'PUT', headers: AH, body: JSON.stringify({ for: 'off' }) });

  // read everything so the test leaves no unread badge behind
  await fetch(B + `/api/chat/rooms/${roomId}/messages`, { headers: AH });
  await br.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED'); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
