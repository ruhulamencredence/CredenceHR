// Chat: the open chat's ⋮ menu in its header (like WhatsApp's) and the Communities section covering the chat list.
//   1 menu (direct chat)  Contact info, Search, Select messages, Mute (8 hours / 1 week / Always) and Unmute, Disappearing
//                         messages and Chat wallpaper (open the info panel at that row), Add to Favorites, Add to list,
//                         Close chat, Clear chat, Delete chat — no Archive / Pin / Mark unread (those stay on the row's menu)
//   2 menu (group)        Group info and Exit group
//   3 Communities         in Light glass and Dark glass the section is solid: the chat list underneath does not show through
//   4 phone               the ⋮ is there and its menu stays on screen
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Hm#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method, body) => fetch(B + path, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
let seq = 0;
async function person(SA, tag, name) {
  const email = `hm.${tag}.${++seq}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name, auth: await login(email, PASS) };
}

(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const A = await person(SA.token, tag, `Hm Alpha ${tag}`), Bm = await person(SA.token, tag, `Hm Beta ${tag}`);
  await api(SA.token, `/api/users/${A.uid}/chat-communities-access`, 'PUT', { can_view_chat_communities: true });
  A.auth = await login(A.email, PASS);
  const D = (await api(A.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [Bm.uid] })).j.id;
  for (let i = 0; i < 4; i++) await api(A.auth.token, `/api/chat/rooms/${D}/messages`, 'POST', { content: `hello ${i} ${tag}`, messageType: 'text', clientId: `hm${tag}${i}` });
  const G = (await api(A.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: `Hm Group ${tag}`, memberIds: [Bm.uid] })).j.id;
  // Enough chats in the list that something would show through a see-through Communities section.
  for (let i = 0; i < 3; i++) await api(A.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: `Hm Filler ${i} ${tag}`, memberIds: [Bm.uid] });

  const bro = await chromium.launch();
  const open = async (who, viewport, mode) => {
    const ctx = await bro.newContext({ viewport, ...(viewport.width < 500 ? { isMobile: true, hasTouch: true } : {}) });
    await ctx.addInitScript(([t, u, m]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
      if (m) document.addEventListener('DOMContentLoaded', () => {
        const set = () => { const r = document.documentElement; for (const [k, v] of Object.entries(m)) r.setAttribute(k, v); };
        set(); new MutationObserver(set).observe(document.documentElement, { attributes: true, attributeFilter: ['data-lglass', 'data-dark', 'data-glass'] });
      });
    }, [who.auth.token, who.auth.user, mode || null]);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(String(e)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + '/chat'); await p.waitForTimeout(3500);
    return p;
  };
  const W = await open(A, { width: 1280, height: 860 });
  const openChat = async (p, name) => { await p.getByText(name, { exact: true }).first().click(); await p.waitForTimeout(1500); };
  const menu = (p) => p.getByRole('menu');
  const openMenu = async (p) => { await p.getByTestId('chat-head-menu').click(); await p.waitForTimeout(300); };

  console.log('--- 1 menu (direct chat)');
  await openChat(W, `Hm Beta ${tag}`);
  ok(await W.getByTestId('chat-head-menu').count() === 1, 'the ⋮ is in the chat header');
  await openMenu(W);
  const items = (await menu(W).getByRole('button').allInnerTexts()).map((t) => t.trim());
  const want = ['Contact info', 'Search', 'Select messages', 'Mute notifications', 'Disappearing messages', 'Chat wallpaper', 'Add to Favorites', 'Add to list', 'Close chat', 'Clear chat', 'Delete chat'];
  ok(JSON.stringify(items) === JSON.stringify(want), `the items, in order: ${JSON.stringify(items)}`);
  ok(!items.some((t) => /Archive|Pin chat|Mark as/.test(t)), 'no Archive / Pin / Mark unread here');
  await W.screenshot({ path: OUT + '/chat-header-menu.png' });
  await menu(W).getByRole('button', { name: 'Contact info' }).click(); await W.waitForTimeout(800);
  ok(await W.getByRole('heading', { name: 'Contact info' }).count() === 1, 'Contact info opens the info panel');
  await W.getByRole('heading', { name: 'Contact info' }).locator('..').getByRole('button').first().click(); await W.waitForTimeout(300);
  await openMenu(W); await menu(W).getByRole('button', { name: 'Search' }).click(); await W.waitForTimeout(300);
  ok(await W.getByLabel('Search messages in this chat').isVisible(), 'Search opens the search box');
  await W.getByLabel('Close search').click();
  await openMenu(W); await menu(W).getByRole('button', { name: 'Select messages' }).click(); await W.waitForTimeout(300);
  ok(await W.getByTestId('chat-select-bar').isVisible(), 'Select messages starts selecting');
  await W.getByLabel('Stop selecting').click();
  await openMenu(W); await menu(W).getByRole('button', { name: 'Mute notifications' }).click(); await W.waitForTimeout(200);
  await W.getByTestId('chat-mute-8h').click(); await W.waitForTimeout(800);
  const mu = sql(`SELECT TIMESTAMPDIFF(MINUTE, NOW(), muted_until) FROM chat_room_settings WHERE user_id=${A.uid} AND room_id=${D}`);
  ok(Number(mu) > 470 && Number(mu) <= 480, `Mute for 8 hours saved (${mu} min left)`);
  await openMenu(W);
  ok(await menu(W).getByRole('button', { name: 'Unmute notifications' }).count() === 1, 'the menu now says Unmute');
  await menu(W).getByRole('button', { name: 'Unmute notifications' }).click(); await W.waitForTimeout(800);
  ok(sql(`SELECT IFNULL(muted_until,'none') FROM chat_room_settings WHERE user_id=${A.uid} AND room_id=${D}`) === 'none' || Number(sql(`SELECT muted_until > NOW() FROM chat_room_settings WHERE user_id=${A.uid} AND room_id=${D}`)) === 0, 'Unmute clears it');
  await openMenu(W); await menu(W).getByRole('button', { name: 'Add to Favorites' }).click(); await W.waitForTimeout(800);
  ok(sql(`SELECT favorite FROM chat_room_settings WHERE user_id=${A.uid} AND room_id=${D}`) === '1', 'Add to Favorites saved');
  await openMenu(W);
  ok(await menu(W).getByRole('button', { name: 'Remove from Favorites' }).count() === 1, 'the menu now says Remove from Favorites');
  await W.keyboard.press('Escape');
  await openMenu(W); await menu(W).getByRole('button', { name: 'Disappearing messages' }).click(); await W.waitForTimeout(1200);
  const row = W.locator('[data-info-row="disappear"]');
  ok(await row.isVisible() && await row.evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), 'Disappearing messages opens the info panel with that row in view');
  await openMenu(W); await menu(W).getByRole('button', { name: 'Chat wallpaper' }).click(); await W.waitForTimeout(1200);
  ok(await W.locator('[data-info-row="wallpaper"]').evaluate((el) => { const r = el.getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; }), 'Chat wallpaper brings the wallpaper row into view');
  await openMenu(W); await menu(W).getByRole('button', { name: 'Close chat' }).click(); await W.waitForTimeout(600);
  ok(await W.getByText('Select a chat to start messaging').isVisible(), 'Close chat closes it');
  ok(W.errs.length === 0, 'no page errors ' + JSON.stringify(W.errs));

  console.log('--- 2 menu (group)');
  await openChat(W, `Hm Group ${tag}`);
  await openMenu(W);
  const gi = (await menu(W).getByRole('button').allInnerTexts()).map((t) => t.trim());
  ok(gi[0] === 'Group info' && gi.includes('Exit group') && !gi.includes('Delete chat'), `group: Group info … Exit group ${JSON.stringify(gi)}`);
  await W.keyboard.press('Escape');

  console.log('--- 2b the row\'s ⌄ menu is unchanged');
  await W.getByRole('button', { name: `Hm Filler 0 ${tag}` }).first().hover().catch(() => {});
  await W.getByLabel(`Options for Hm Filler 0 ${tag}`).click({ force: true }); await W.waitForTimeout(300);
  const ri = (await menu(W).getByRole('button').allInnerTexts()).map((t) => t.trim());
  ok(ri[0] === 'Archive chat' && ri.includes('Pin chat') && ri.some((t) => t.startsWith('Mark as')) && !ri.includes('Contact info') && !ri.includes('Group info') && !ri.includes('Close chat'), `row menu as before ${JSON.stringify(ri)}`);
  await W.keyboard.press('Escape');

  console.log('--- 3 Communities covers the list');
  const solid = async (p, label) => {
    await p.getByTestId('chat-rail').getByRole('button', { name: 'Communities' }).click(); await p.waitForTimeout(1200);
    const sec = p.getByTestId('chat-communities');
    const bg = await sec.evaluate((el) => getComputedStyle(el).backgroundColor);
    const a = /rgba\([^)]*,\s*([\d.]+)\)/.exec(bg); const alpha = a ? Number(a[1]) : 1;
    ok(alpha === 1, `${label}: the section is solid (${bg})`);
    // What is at the spot where the chat list's first rows are: the section, not the list.
    const box = await sec.boundingBox();
    const hit = await p.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-testid="chat-communities"]'), [box.x + 60, box.y + 230]);
    ok(hit, `${label}: the section is on top of the list`);
    await p.screenshot({ path: OUT + `/chat-communities-${label.replace(/\s+/g, '-').toLowerCase()}.png` });
  };
  await solid(W, 'Default');
  const L = await open(A, { width: 1280, height: 860 }, { 'data-lglass': '' });
  await solid(L, 'Light glass');
  const Dk = await open(A, { width: 1280, height: 860 }, { 'data-dark': '', 'data-glass': '' });
  await solid(Dk, 'Dark glass');

  console.log('--- 4 phone');
  const M = await open(A, { width: 375, height: 760 });
  await openChat(M, `Hm Beta ${tag}`);
  ok(await M.getByTestId('chat-head-menu').isVisible(), 'phone: the ⋮ is there');
  await openMenu(M);
  const mb = await menu(M).boundingBox();
  ok(mb && mb.x >= 0 && mb.x + mb.width <= 375 && mb.y >= 0 && mb.y + mb.height <= 760, `phone: the menu stays on screen ${JSON.stringify(mb)}`);
  const over = await M.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(over <= 0, `phone: no sideways scroll (${over}px)`);
  await M.screenshot({ path: OUT + '/chat-header-menu-phone.png' });
  ok(M.errs.length === 0, 'phone: no page errors ' + JSON.stringify(M.errs));
  await bro.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
