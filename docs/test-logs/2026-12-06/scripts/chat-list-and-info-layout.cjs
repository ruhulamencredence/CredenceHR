// Chat: the chat list column and the Contact / Group info made lighter, like WhatsApp's.
//   1 list header   Chats · (Approvals / Notices when switched on) · + · ⋮ — Starred messages, My chat profile and Join with a
//                   link moved into the ⋮
//   2 filters       Head Office / Project and Department fold behind one button in the search box; on: a badge and a
//                   "Showing: …  Clear" line; the chips (All, Unread, Favorites, lists…) are one row that scrolls sideways
//   3 info          × on a computer; order: photo + Audio / Video / Search → About and details → media (6 photos, "See
//                   all") → Mute… → Starred → … → Clear chat / Delete chat at the end of the scroll (not a bar stuck under
//                   it); Search closes the info and opens the search box; Delete chat removes it for me
//   4 group info    Search (and Add for an admin); Exit / Delete at the end
//   5 phone         ← on the info, no sideways scroll, no page errors
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Li#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method, body) => fetch(B + path, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
let seq = 0;
async function person(SA, tag, name) {
  const email = `li.${tag}.${++seq}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name, auth: await login(email, PASS) };
}
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const A = await person(SA.token, tag, `Li Alpha ${tag}`), Bm = await person(SA.token, tag, `Li Beta ${tag}`), C = await person(SA.token, tag, `Li Gamma ${tag}`);
  const D = (await api(A.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [Bm.uid] })).j.id;
  await api(A.auth.token, `/api/chat/rooms/${D}/messages`, 'POST', { content: `hi ${tag}`, messageType: 'text', clientId: `li${tag}0` });
  for (let i = 0; i < 8; i++) sql(`INSERT INTO chat_messages (room_id, sender_id, message_type, attachment_filename, attachment_mimetype, attachment_data) VALUES (${D}, ${Bm.uid}, 'image', 'p${i}.png', 'image/png', FROM_BASE64('${PNG}'))`);
  const D2 = (await api(A.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [C.uid] })).j.id;
  await api(A.auth.token, `/api/chat/rooms/${D2}/messages`, 'POST', { content: `yo ${tag}`, messageType: 'text', clientId: `li${tag}1` });
  const G = (await api(A.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: `Li Group ${tag}`, memberIds: [Bm.uid, C.uid] })).j.id;
  for (const n of ['Pending CredenceHR', 'Vendors', 'Site visits', 'Board']) await api(A.auth.token, '/api/chat/lists', 'POST', { name: `${n}` });

  const bro = await chromium.launch();
  const open = async (who, viewport) => {
    const ctx = await bro.newContext({ viewport, ...(viewport.width < 500 ? { isMobile: true, hasTouch: true } : {}) });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [who.auth.token, who.auth.user]);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(String(e)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + '/chat'); await p.waitForTimeout(3500);
    return p;
  };
  const W = await open(A, { width: 1280, height: 860 });

  console.log('--- 1 list header');
  ok(await W.getByRole('button', { name: 'Starred messages', exact: true }).count() === 0 && await W.getByLabel('My chat profile').count() === 0, 'Starred / My chat profile are not loose icons any more');
  await W.getByTestId('chat-list-menu').click(); await W.waitForTimeout(250);
  const lm = (await W.getByRole('menu', { name: 'Chat options' }).getByRole('button').allInnerTexts()).map((t) => t.trim());
  ok(lm.includes('Starred messages') && lm.includes('My chat profile') && lm.includes('Join with a link'), `⋮: ${JSON.stringify(lm)}`);
  await W.getByRole('menu', { name: 'Chat options' }).getByRole('button', { name: 'Starred messages' }).click(); await W.waitForTimeout(600);
  ok(await W.getByText('Starred messages').count() > 0, '⋮ -> Starred messages opens them');
  await W.keyboard.press('Escape'); await W.waitForTimeout(300);
  if (await W.getByRole('button', { name: /^Close/ }).count()) await W.getByRole('button', { name: /^Close/ }).first().click().catch(() => {});

  console.log('--- 2 filters and chips');
  ok(await W.getByText('Head Office / Project', { exact: true }).count() === 0, 'Head Office / Project is folded away at first');
  const fb = W.getByTestId('chat-list-filters');
  const hasFilter = await fb.count() === 1;
  ok(hasFilter, 'one Filters button in the search box');
  if (hasFilter) {
    await fb.click(); await W.waitForTimeout(250);
    ok(await W.getByTestId('chat-list-filter-panel').isVisible(), 'it opens the Head Office / Project and Department filters');
    const place = W.getByTestId('chat-list-filter-panel').getByRole('button', { name: /^All Head Office/ });
    if (await place.count()) {
      await place.click(); await W.getByRole('button', { name: 'Done' }).click(); await W.waitForTimeout(300);
      ok((await W.getByTestId('chat-list-filter-summary').innerText()).includes('All Head Office'), 'with a filter on and folded: "Showing: All Head Office  Clear"');
      ok((await fb.getAttribute('aria-label')) === 'Filters, 1 on', 'the button says 1 on');
      await W.getByTestId('chat-list-filter-summary').getByRole('button', { name: 'Clear' }).click(); await W.waitForTimeout(300);
      ok(await W.getByTestId('chat-list-filter-summary').count() === 0, 'Clear takes it off');
    } else {
      await fb.click();
      ok(true, '(no Branch types in this data — only Department)');
    }
  }
  const chips = W.getByTestId('chat-chips');
  const ch = await chips.evaluate((el) => ({ h: el.getBoundingClientRect().height, sw: el.scrollWidth, cw: el.clientWidth }));
  ok(ch.h <= 34, `the chips are one row (${ch.h}px high) — with 4 lists they scroll sideways (${ch.sw} > ${ch.cw})`);
  const firstRow = await W.locator('button.group\\/row').first().boundingBox();
  ok(firstRow && firstRow.y < 240, `the first chat starts higher up (${Math.round(firstRow?.y)}px from the top; it was ~320)`);
  await W.screenshot({ path: OUT + '/chat-list-light.png' });

  console.log('--- 3 contact info');
  await W.getByText(`Li Beta ${tag}`, { exact: true }).first().click(); await W.waitForTimeout(1500);
  await W.getByTestId('chat-header-info').first().click(); await W.waitForTimeout(1500);
  const panel = W.locator('.chat-info-sections');
  ok(await W.getByLabel('Close info').locator('svg:visible').count() === 1, 'computer: one close icon (×)');
  const order = await panel.evaluate((el) => {
    const pos = (t) => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) if (n.textContent.trim().startsWith(t)) return n.parentElement.getBoundingClientRect().top + el.scrollTop; return -1; };
    return ['Search', 'About', 'Media, files and voice', 'Mute notifications', 'Starred messages', 'Clear chat', 'Delete chat'].map(pos);
  });
  ok(order.every((y) => y >= 0) && order.every((y, i) => !i || y > order[i - 1]), `order: Search → About → Media → Mute → Starred → Clear → Delete ${JSON.stringify(order.map(Math.round))}`);
  ok(await panel.getByTestId('info-danger').count() === 1, 'Clear chat / Delete chat are inside the scroll, at its end');
  const thumbs = await panel.locator('.grid.grid-cols-3 > div').count();
  ok(thumbs === 6, `media: 6 photos at first (${thumbs})`);
  await panel.getByTestId('media-see-all').click(); await W.waitForTimeout(400);
  ok(await panel.locator('.grid.grid-cols-3 > div').count() === 8, 'See all 8 shows the rest');
  await W.screenshot({ path: OUT + '/chat-contact-info.png' });
  await panel.getByTestId('info-search').click(); await W.waitForTimeout(400);
  ok(await W.getByLabel('Search messages in this chat').isVisible() && await panel.count() === 0, 'Search closes the info and opens the search box');
  await W.getByLabel('Close search').click();
  await W.getByTestId('chat-header-info').first().click(); await W.waitForTimeout(1200);
  await panel.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await panel.getByRole('button', { name: 'Delete chat' }).click(); await W.waitForTimeout(400);
  await W.getByRole('button', { name: 'Delete chat' }).last().click(); await W.waitForTimeout(1200);
  ok(Number(sql(`SELECT IFNULL(hidden_after_id,0) FROM chat_room_settings WHERE user_id=${A.uid} AND room_id=${D}`)) > 0, 'Delete chat hides it for me');
  ok(await W.getByText('Select a chat to start messaging').isVisible(), 'and closes it');

  console.log('--- 4 group info');
  await W.getByText(`Li Group ${tag}`, { exact: true }).first().click(); await W.waitForTimeout(1500);
  await W.getByTestId('chat-header-info').first().click(); await W.waitForTimeout(1500);
  ok(await panel.getByTestId('info-search').count() === 1 && await panel.locator(':scope > div').first().getByRole('button', { name: 'Add', exact: true }).count() === 1, 'group: Search and (admin) Add under the photo');
  const gd = (await panel.getByTestId('info-danger').getByRole('button').allInnerTexts()).map((t) => t.trim());
  ok(gd.includes('Clear chat') && gd.some((t) => t.startsWith('Leave')) && gd.some((t) => t.startsWith('Delete Group')), `group: ${JSON.stringify(gd)} at the end`);
  await W.screenshot({ path: OUT + '/chat-group-info.png' });
  ok(W.errs.length === 0, 'no page errors ' + JSON.stringify(W.errs));

  console.log('--- 5 phone');
  const M = await open(A, { width: 375, height: 760 });
  await M.screenshot({ path: OUT + '/chat-list-light-phone.png' });
  await M.getByText(`Li Gamma ${tag}`, { exact: true }).first().click(); await M.waitForTimeout(1500);
  await M.getByTestId('chat-header-info').first().click(); await M.waitForTimeout(1200);
  ok(await M.getByLabel('Close info').locator('svg:visible').count() === 1, 'phone: one back icon (←)');
  const over = await M.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(over <= 0, `phone: no sideways scroll (${over}px)`);
  await M.screenshot({ path: OUT + '/chat-contact-info-phone.png' });
  ok(M.errs.length === 0, 'phone: no page errors ' + JSON.stringify(M.errs));
  await bro.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
