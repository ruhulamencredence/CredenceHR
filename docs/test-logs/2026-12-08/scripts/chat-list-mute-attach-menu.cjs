// 1 Chat list: a chat's row menu (⌄ on the computer, long-press on the phone)
//   has Mute notifications — muted from the list without opening the chat,
//   then Unmute from the same menu.
// 2 The attach menu (📎 in a chat, here in the phone's dashboard chat window)
//   is near solid, so the messages behind don't show through it.
// Needs the app on :3200 (BASE to change); uses admin's direct chat with the
// message "keyboard test" (chat-head-keyboard.cjs makes it).
const { chromium, devices } = require('playwright');
const B = process.env.BASE || 'http://localhost:3200';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
(async () => {
  const r = await (await fetch(B + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: 'admin@credence.test', password: 'ProbePass123' }) })).json();
  const H = { authorization: 'Bearer ' + r.token };
  const rooms = async () => { const j = await (await fetch(B + '/api/chat/rooms', { headers: H })).json(); return Array.isArray(j) ? j : j.rooms || []; };
  const room = (await rooms()).find((x) => /keyboard test/.test(x.last_message || x.last_message_content || '')) || (await rooms())[0];
  const login = async (pg) => { await pg.goto(B + '/privacy'); await pg.evaluate((a) => { localStorage.setItem('mpr_token', a.token); localStorage.setItem('mpr_user', JSON.stringify(a.user)); }, r); };
  const br = await chromium.launch();
  // 1 — computer, Chat page, the row's menu
  let pg = await br.newPage({ viewport: { width: 1400, height: 900 } });
  await login(pg); await pg.goto(B + '/chat'); await pg.waitForTimeout(4000);
  const opts = pg.locator('[aria-label^="Options for"]').first();
  await opts.hover().catch(() => {}); await opts.click({ force: true }); await pg.waitForTimeout(500);
  const menu = pg.getByRole('menu').last();
  ok(await menu.getByText('Mute notifications').count() > 0, 'row menu has Mute notifications');
  await menu.getByText('Mute notifications').click(); await pg.getByTestId('chat-mute-8h').click(); await pg.waitForTimeout(1200);
  const muted = (await rooms()).find((x) => x.id === room.id);
  ok(!!muted.muted_until && new Date(String(muted.muted_until).replace(' ', 'T')).getTime() > Date.now(), `chat muted without opening it (until ${muted.muted_until})`);
  await opts.hover().catch(() => {}); await opts.click({ force: true }); await pg.waitForTimeout(500);
  await pg.getByRole('menu').last().getByText('Unmute notifications').click(); await pg.waitForTimeout(1200);
  const un = (await rooms()).find((x) => x.id === room.id);
  ok(!un.muted_until || new Date(String(un.muted_until).replace(' ', 'T')).getTime() <= Date.now(), 'Unmute from the same menu');
  await pg.close();
  // 2 — phone, dashboard chat window, attach menu
  const ctx = await br.newContext({ ...devices['Pixel 7'] }); pg = await ctx.newPage();
  await login(pg); await pg.goto(B + '/'); await pg.waitForTimeout(5000);
  await pg.locator('button[aria-label^="Chat"][aria-label*="drag"]').click(); await pg.waitForTimeout(2500);
  await pg.locator('[role="dialog"][aria-label="Chat"]').getByText('keyboard test').first().click(); await pg.waitForTimeout(2000);
  await pg.getByRole('button', { name: 'Attach' }).click(); await pg.waitForTimeout(700);
  const bg = await pg.evaluate(() => getComputedStyle(document.querySelector('[data-testid="attach-menu"] > .liquid-glass')).backgroundColor + ' | ' + getComputedStyle(document.querySelector('[data-testid="attach-menu"] > .liquid-glass')).backgroundImage.slice(0, 40));
  const a = (/rgba?\(([^)]+)\)/.exec(bg) || [, '0,0,0,0'])[1].split(',');
  const alpha = a.length > 3 ? parseFloat(a[3]) : 1;
  ok(alpha >= 0.95 && /none/.test(bg), `attach menu near solid (${bg})`);
  await pg.screenshot({ path: `${__dirname}/../chat-attach-menu.png` });
  await br.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED'); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
