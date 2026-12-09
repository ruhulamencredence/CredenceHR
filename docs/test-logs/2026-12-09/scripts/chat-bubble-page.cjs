// The page a chat bubble shows (/chat?room=<id>&bubble=1, ChatStandalone.tsx): opens that chat, no ← to an
// app page behind it, stays in bubble mode after ?room is dropped, and no second call layer. Plain /chat keeps its ←.
// Needs the app on :3200 (BASE to change) and the local test accounts (admin + hamid's direct chat).
const { chromium, devices } = require('playwright');
const B = process.env.BASE || 'http://localhost:3200';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
(async () => {
  const a = await (await fetch(B + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: 'admin@credence.test', password: 'ProbePass123' }) })).json();
  const rooms = await (await fetch(B + '/api/chat/rooms', { headers: { authorization: 'Bearer ' + a.token } })).json();
  const room = rooms.find((r) => r.type === 'direct');
  const br = await chromium.launch();
  const ctx = await br.newContext({ ...devices['Pixel 7'], viewport: { width: 380, height: 640 } }); const pg = await ctx.newPage();
  await pg.goto(B + '/privacy'); await pg.evaluate((x) => { localStorage.setItem('mpr_token', x.token); localStorage.setItem('mpr_user', JSON.stringify(x.user)); }, a);
  await pg.goto(B + `/chat?room=${room.id}&bubble=1`); await pg.waitForTimeout(4000);
  ok(new URL(pg.url()).search === '?bubble=1', `?room dropped, bubble kept (${new URL(pg.url()).search})`);
  const msgBox = pg.locator('textarea, [contenteditable="true"]').first();
  ok(await msgBox.count() > 0, 'opened on the chat (message box shown)');
  ok(await pg.getByRole('button', { name: /^(Audio|Video) call/ }).count() === 0, 'no call buttons in a bubble (the app holds calls)');
  await pg.screenshot({ path: `${__dirname}/../chat-bubble-page.png` });
  await pg.getByRole('button', { name: 'Back' }).first().click().catch(() => {}); await pg.waitForTimeout(1500);
  ok(await pg.getByText('Chats', { exact: true }).count() > 0, 'chat → list');
  ok(await pg.locator('h2:has-text("Chats")').locator('xpath=..').getByRole('button', { name: 'Back' }).count() === 0, 'list: no ← (nothing behind it in a bubble)');
  ok(pg.url().startsWith(B + '/chat'), 'still on the chat page');
  await pg.screenshot({ path: `${__dirname}/../chat-bubble-list.png` });
  const pg2 = await (await br.newContext({ ...devices['Pixel 7'] })).newPage();
  await pg2.goto(B + '/privacy'); await pg2.evaluate((x) => { localStorage.setItem('mpr_token', x.token); localStorage.setItem('mpr_user', JSON.stringify(x.user)); }, a);
  await pg2.goto(B + '/chat'); await pg2.waitForTimeout(4000);
  await pg2.locator('[aria-label^="Options for"]').count();
  ok(await pg2.locator('h2:has-text("Chats")').locator('xpath=..').getByRole('button', { name: 'Back' }).count() === 1, 'plain /chat (not a bubble): ← still there');
  await br.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED'); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
