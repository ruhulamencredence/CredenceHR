// Chat R2-D (what can be done without a phone): a phone-SIZED, touch-emulated smoke pass in Chromium (Pixel 7 and iPhone 14 profiles).
// This is NOT a real-phone test — no real keyboard, camera, microphone, GPS, push, WebView or Android notification. It catches layout
// breaks: sideways scrolling, popups that spill off the screen, buttons too small to tap, page errors.
const pw = require('/opt/node-tools/node_modules/playwright/index.js');
const { chromium, devices } = pw;
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Ms#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method, body) => fetch(B + path, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
let seq = 0;
async function person(SA, tag, name) {
  const email = `ms.${tag}.${++seq}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name };
}
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const me = await person(SA.token, tag, `Ms Me ${tag}`);
  for (const [k, ep] of [['can_use_chat_threads', 'chat-threads-access'], ['can_view_chat_notices', 'chat-notices-access']]) await api(SA.token, `/api/users/${me.uid}/${ep}`, 'PUT', { [k]: true });
  me.auth = await login(me.email, PASS);
  const others = []; for (let i = 0; i < 11; i++) others.push(await person(SA.token, tag, `Ms Peer ${String(i).padStart(2, '0')} ${tag}`));
  const peerAuth = await login(others[0].email, PASS);
  const room = (await api(me.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Ms Grp ' + tag, memberIds: others.map((o) => o.uid) })).j.id;
  const root = (await api(me.auth.token, `/api/chat/rooms/${room}/messages`, 'POST', { content: 'root for the thread', messageType: 'text' })).j;
  await api(peerAuth.token, `/api/chat/rooms/${room}/messages`, 'POST', { content: 'a reply from a peer', messageType: 'text', replyToId: root.id });
  await api(SA.token, '/api/notices', 'POST', { title: `Ms Notice ${tag}`, content_html: '<p>For the phone check</p>', target_type: 'specific', target_user_ids: [me.uid], priority: 'important', is_active: true });
  const bro = await chromium.launch();
  for (const name of ['Pixel 7', 'iPhone 14']) {
    console.log(`--- ${name}`);
    const d = devices[name];
    const ctx = await bro.newContext({ viewport: d.viewport, userAgent: d.userAgent, deviceScaleFactor: d.deviceScaleFactor, isMobile: true, hasTouch: true });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [me.auth.token, me.auth.user]);
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    const W = d.viewport.width, tag2 = name.replace(/\W/g, '');
    const noSideScroll = async (what) => ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1 && document.body.scrollWidth <= window.innerWidth + 1), `${what}: no sideways scrolling`);
    const inside = async (sel, what) => { const b = await p.locator(sel).first().boundingBox(); ok(!!b && b.x >= -1 && b.x + b.width <= W + 1, `${what}: fits the ${W}px screen`); };
    const tappable = async (loc, what) => { const b = await loc.first().boundingBox(); ok(!!b && b.width >= 32 && b.height >= 32, `${what}: at least 32 px to tap (${b ? Math.round(b.width) + 'x' + Math.round(b.height) : 'missing'})`); };
    await p.goto(B + '/chat'); await p.waitForTimeout(3500);
    await noSideScroll('chat list');
    await tappable(p.getByTestId('chat-notices-button'), 'Notices bell');
    ok((await p.getByTestId('chat-notices-badge').innerText()).trim() === '1', 'Notices badge shows 1');
    await p.getByTestId('chat-notices-button').tap(); await p.waitForTimeout(1000);
    await inside('[data-testid="chat-notices"]', 'Notices popup'); await noSideScroll('Notices popup');
    await p.screenshot({ path: `${OUT}/mobile-${tag2}-notices.png` });
    await p.getByRole('button', { name: 'Close' }).tap(); await p.waitForTimeout(500);
    await p.getByText('Ms Grp ' + tag).first().tap(); await p.waitForTimeout(2500);
    await noSideScroll('a group chat');
    const box = p.getByPlaceholder(/Type a message/);
    await box.tap(); await box.fill('@Ms Peer 0'); await p.waitForTimeout(500);
    ok(await p.getByTestId('mention-option').count() >= 1, '@ list opens');
    await inside('[data-testid="mention-option"]', '@ list');
    await p.getByTestId('mention-option').first().tap(); await p.waitForTimeout(300);
    await box.type('hello from the phone'); await p.keyboard.press('Enter'); await p.waitForTimeout(1500);
    ok(await p.getByText('hello from the phone').count() >= 1, 'a message sent from the touch composer shows');
    const badge = p.getByTestId('chat-thread-open').first();
    await tappable(badge, '"N replies" link');
    await badge.tap(); await p.waitForTimeout(1000);
    await inside('[data-testid="chat-thread"]', 'thread sheet'); await noSideScroll('thread sheet');
    await tappable(p.getByTestId('thread-send'), 'thread send button');
    await p.screenshot({ path: `${OUT}/mobile-${tag2}-thread.png` });
    await p.getByRole('button', { name: 'Close' }).tap(); await p.waitForTimeout(500);
    await p.getByText('Tap for group info').first().tap(); await p.waitForTimeout(1500);
    await noSideScroll('group info');
    const search = p.getByTestId('member-search');
    ok(await search.count() === 1, 'Members search box is there (12 members)');
    await search.tap(); await search.fill('peer 07'); await p.waitForTimeout(400);
    ok(await p.getByTestId('member-row').count() === 1, 'Members search finds one person');
    await p.screenshot({ path: `${OUT}/mobile-${tag2}-members.png` });
    ok(errs.length === 0, 'no page errors ' + JSON.stringify(errs));
    await ctx.close();
  }
  await bro.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
