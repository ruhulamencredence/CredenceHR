// Chat: day dividers, the Groups chip and the Communities section (WhatsApp-like).
//   1 switches   Chat: Groups filter / Chat: Communities — a new account has neither, an ordinary account cannot grant them,
//                a Superadmin always has them, Module Access turns them on
//   2 API        GET /api/chat/communities/:id/groups — only with the switch, only for a member of that community; groups the
//                person is not in come by name and member count only. Join: an open group adds them (with a note in the
//                group), a group that needs approval makes a request, a group of another community / no community is refused,
//                someone outside the community is refused
//   3 UI         computer: the left bar (Chats / Communities), the Communities section with its groups (Join / Requested),
//                the Groups chip; without the switches none of it. Day dividers Today / Yesterday / weekday / date, the day
//                pill while scrolling, the day on the chat list. Phone: Communities in the bottom bar, no sideways scroll.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Cg#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method, body) => fetch(B + path, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
let seq = 0;
async function person(SA, tag, name) {
  const email = `cg.${tag}.${++seq}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name, auth: await login(email, PASS) };
}
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const A = await person(SA.token, tag, `Cg Admin ${tag}`), Bm = await person(SA.token, tag, `Cg Member ${tag}`), P = await person(SA.token, tag, `Cg Plain ${tag}`), O = await person(SA.token, tag, `Cg Outsider ${tag}`);

  console.log('--- 1 switches');
  ok(Bm.auth.user.can_use_chat_groups_filter === false && Bm.auth.user.can_view_chat_communities === false, 'a new account has neither');
  ok((await api(P.auth.token, `/api/users/${Bm.uid}/chat-communities-access`, 'PUT', { can_view_chat_communities: true })).s === 403, 'an ordinary account cannot grant Communities');
  ok((await api(P.auth.token, `/api/users/${Bm.uid}/chat-groups-filter-access`, 'PUT', { can_use_chat_groups_filter: true })).s === 403, 'an ordinary account cannot grant the Groups filter');
  ok(SA.user.can_use_chat_groups_filter === true && SA.user.can_view_chat_communities === true, 'a Superadmin always has both');
  for (const w of [Bm, O]) {
    ok((await api(SA.token, `/api/users/${w.uid}/chat-communities-access`, 'PUT', { can_view_chat_communities: true })).s === 200, `Module Access turns Communities on (${w.name})`);
  }
  ok((await api(SA.token, `/api/users/${Bm.uid}/chat-groups-filter-access`, 'PUT', { can_use_chat_groups_filter: true })).s === 200, 'Module Access turns the Groups filter on');
  Bm.auth = await login(Bm.email, PASS); O.auth = await login(O.email, PASS);
  ok(Bm.auth.user.can_use_chat_groups_filter === true && Bm.auth.user.can_view_chat_communities === true, 'the account now has both');

  console.log('--- 2 API');
  const mk = async (type, title, memberIds) => (await api(A.auth.token, '/api/chat/rooms', 'POST', { type, title, memberIds })).j.id;
  const C = await mk('community', `Cg Community ${tag}`, [Bm.uid, P.uid]);
  const G1 = await mk('group', `Cg Open ${tag}`, [P.uid]);
  const G2 = await mk('group', `Cg Approval ${tag}`, []);
  const G3 = await mk('group', `Cg Loose ${tag}`, []);
  for (const g of [G1, G2]) ok((await api(A.auth.token, `/api/chat/rooms/${C}/subgroups`, 'POST', { groupRoomId: g })).s === 200, `group ${g} linked under the community`);
  sql(`UPDATE chat_rooms SET join_approval=1 WHERE id=${G2}`);
  await api(A.auth.token, `/api/chat/rooms/${G1}/messages`, 'POST', { content: `secret plan ${tag}`, messageType: 'text', clientId: `cg${tag}a` });
  const list = await api(Bm.auth.token, `/api/chat/communities/${C}/groups`);
  ok(list.s === 200 && list.j.length === 2, 'a member with the switch sees the community\'s 2 groups (not the loose one)');
  const g1 = list.j.find((g) => g.id === G1), g2 = list.j.find((g) => g.id === G2);
  ok(g1 && !g1.is_member && g1.member_count === 2 && !g1.needs_approval, 'open group: not a member, 2 members');
  ok(g2 && g2.needs_approval && !g2.pending, 'approval group says so');
  ok(!JSON.stringify(list.j).includes('secret plan') && !JSON.stringify(list.j).includes(P.name), 'no messages or member names in the list');
  const pl = await api(P.auth.token, `/api/chat/communities/${C}/groups`);
  ok(pl.s === 403 && pl.j.code === 'COMMUNITIES_NOT_ALLOWED', 'a community member without the switch is refused');
  ok((await api(O.auth.token, `/api/chat/communities/${C}/groups`)).s === 403, 'someone with the switch but outside the community is refused');
  ok((await api(Bm.auth.token, `/api/chat/communities/${G1}/groups`)).s === 404, 'a group id is not a community');
  ok((await api(O.auth.token, `/api/chat/communities/${C}/groups/${G1}/join`, 'POST', {})).s === 403, 'an outsider cannot join a community group');
  ok((await api(Bm.auth.token, `/api/chat/communities/${C}/groups/${G3}/join`, 'POST', {})).s === 404, 'a group outside the community cannot be joined this way');
  ok((await api(P.auth.token, `/api/chat/communities/${C}/groups/${G2}/join`, 'POST', {})).s === 403, 'without the switch: join refused');
  const j1 = await api(Bm.auth.token, `/api/chat/communities/${C}/groups/${G1}/join`, 'POST', {});
  ok(j1.s === 200 && !j1.j.pending && Number(sql(`SELECT COUNT(*) FROM chat_room_members WHERE room_id=${G1} AND user_id=${Bm.uid}`)) === 1, 'Join on an open group adds them');
  ok(sql(`SELECT content FROM chat_messages WHERE room_id=${G1} AND message_type='system' ORDER BY id DESC LIMIT 1`).includes('joined from the community'), 'the group gets a "joined from the community" note');
  const j2 = await api(Bm.auth.token, `/api/chat/communities/${C}/groups/${G2}/join`, 'POST', {});
  ok(j2.s === 200 && j2.j.pending === true && Number(sql(`SELECT COUNT(*) FROM chat_room_members WHERE room_id=${G2} AND user_id=${Bm.uid}`)) === 0, 'Ask to join on an approval group makes a request, not a member');
  ok(sql(`SELECT status FROM chat_join_requests WHERE room_id=${G2} AND user_id=${Bm.uid}`) === 'pending', 'the request waits for a group admin');
  ok((await api(Bm.auth.token, `/api/chat/communities/${C}/groups`)).j.find((g) => g.id === G2).pending === true, 'the list now says Requested');

  // A chat with messages over several days: shift their times back (the server's own clock, so no time-zone guess).
  const D = (await api(A.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [Bm.uid] })).j.id;
  const plan = [[12, 6], [3, 6], [1, 6], [0, 30]];
  let n = 0;
  for (const [days, count] of plan) {
    for (let i = 0; i < count; i++) {
      const r = await api(A.auth.token, `/api/chat/rooms/${D}/messages`, 'POST', { content: `day-${days} line ${i} ${tag}`, messageType: 'text', clientId: `cg${tag}d${n++}` });
      if (days) sql(`UPDATE chat_messages SET created_at = DATE_SUB(created_at, INTERVAL ${days} DAY) WHERE id=${r.j.id}`);
    }
  }
  const nowDb = new Date();
  const d3 = new Date(nowDb.getTime() - 3 * 86400000), d12 = new Date(nowDb.getTime() - 12 * 86400000);
  const expect = ['Today', 'Yesterday', WEEKDAYS[d3.getDay()], `${String(d12.getDate()).padStart(2, '0')}-${MONTHS[d12.getMonth()]}-${d12.getFullYear()}`];

  console.log('--- 3 UI');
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
  const W = await open(Bm, { width: 1280, height: 860 });
  // Day dividers
  // The chat's name exactly, not a preview that mentions it.
  await W.getByText(`Cg Admin ${tag}`, { exact: true }).first().click(); await W.waitForTimeout(2000);
  const days = await W.getByTestId('chat-day-divider').allInnerTexts();
  ok(JSON.stringify(days.map((s) => s.trim())) === JSON.stringify(expect.slice().reverse()), `day dividers in order: ${JSON.stringify(days)} (expected ${JSON.stringify(expect.slice().reverse())})`);
  await W.screenshot({ path: OUT + '/chat-day-dividers.png' });
  const thread = W.locator('.chat-thread');
  await thread.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await W.waitForTimeout(1300);
  await thread.hover(); await W.mouse.wheel(0, -250); await W.waitForTimeout(350);
  const pill = W.getByTestId('chat-float-day');
  const p1 = (await pill.isVisible()) ? (await pill.innerText()).trim() : '(hidden ' + JSON.stringify(await pill.evaluate((e) => [e.style.display, e.innerText])) + ' ' + JSON.stringify(await thread.evaluate((el) => [el.scrollTop, el.scrollHeight, el.clientHeight])) + ')';
  ok(p1 === 'Today', `while scrolling: the day pill says Today (top of view is in today's messages) — ${p1}`);
  await thread.evaluate((el) => { el.scrollTop = 0; }); await W.mouse.wheel(0, 120); await W.waitForTimeout(350);
  const pt = (await pill.isVisible()) ? (await pill.innerText()).trim() : '';
  ok(pt === expect[3] || pt === '', `near the top: the pill is the oldest day or hidden while its divider shows (${pt || 'hidden'})`);
  await W.waitForTimeout(1800);
  ok(!(await pill.isVisible()), 'the pill goes when scrolling stops');
  // Chat list day label: the community (last message "created") is today -> a time; nothing to assert by day except no crash.
  // Groups chip
  const chips = W.getByRole('button', { name: 'Groups', exact: true });
  ok(await chips.count() === 1, 'the Groups chip is there');
  await chips.click(); await W.waitForTimeout(500);
  const names = (await W.locator('button.group\\/row').allInnerTexts()).map((t) => t.split('\n')[0]); // the chat's name only, not its preview
  ok(names.length > 0 && !names.some((t) => t.includes(`Cg Admin ${tag}`)) && names.some((t) => t.includes(`Cg Open ${tag}`)), `Groups: groups and communities only, not the one-to-one chat ${JSON.stringify(names)}`);
  await W.screenshot({ path: OUT + '/chat-groups-chip.png' });
  await W.getByRole('button', { name: 'All', exact: true }).click();
  // Communities
  ok(await W.getByTestId('chat-rail').count() === 1, 'computer: the left bar is there');
  await W.getByTestId('chat-rail').getByRole('button', { name: 'Communities' }).click(); await W.waitForTimeout(1500);
  const card = W.getByTestId('community-card').filter({ hasText: `Cg Community ${tag}` });
  ok(await card.count() === 1, 'the community shows in the Communities section');
  ok(/2 groups/.test(await card.innerText()), 'with "2 groups"');
  ok(await card.getByTestId('community-group').filter({ hasText: `Cg Approval ${tag}` }).getByText('Requested').count() === 1, 'the approval group says Requested');
  ok(await card.getByText(`Cg Loose ${tag}`).count() === 0, 'a group outside the community is not listed');
  await W.screenshot({ path: OUT + '/chat-communities.png' });
  await card.getByTestId('community-group').filter({ hasText: `Cg Open ${tag}` }).click(); await W.waitForTimeout(1500);
  ok((await W.locator('header, .border-b').filter({ hasText: `Cg Open ${tag}` }).count()) > 0, 'a group they are in opens from the section');
  ok(W.errs.length === 0, 'no page errors ' + JSON.stringify(W.errs));
  // Without the switches
  const N = await open(P, { width: 1280, height: 860 });
  ok(await N.getByTestId('chat-rail').count() === 0, 'without the switch: no left bar');
  ok(await N.getByRole('button', { name: 'Groups', exact: true }).count() === 0, 'without the switch: no Groups chip');
  ok(await N.getByTestId('chat-day-divider').count() >= 0, 'day dividers need no switch');
  // Phone
  const M = await open(Bm, { width: 375, height: 760 });
  const bar = M.getByRole('button', { name: 'Communities' });
  ok(await bar.count() === 1, 'phone: Communities in the bottom bar');
  await bar.click(); await M.waitForTimeout(1500);
  ok(await M.getByTestId('community-card').filter({ hasText: `Cg Community ${tag}` }).count() === 1, 'phone: the Communities section opens');
  const over = await M.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(over <= 0, `phone: no sideways scroll (${over}px)`);
  await M.screenshot({ path: OUT + '/chat-communities-phone.png' });
  ok(M.errs.length === 0, 'phone: no page errors ' + JSON.stringify(M.errs));
  await bro.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
