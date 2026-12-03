// Chat R2-B3: photo albums (Module Access -> Chat: photo albums, off by default; display only).
//   1 switch   off for a new account; an ordinary account cannot grant it; Module Access turns it on; Superadmin always
//   2 off      without the switch every photo is its own bubble, exactly as before
//   3 on       3 photos sent together = ONE grid bubble (3 tiles), the caption of the last one under it; a photo from someone
//              else, one 3 minutes later, a reply and a caption in the middle each end an album; 6 photos show 4 tiles with "+3";
//              tapping a tile opens the viewer on that photo; the menu of a tile is for THAT photo (star only it)
// Chromium; dev server on :3200.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Alb#2026pass';
const J = { 'content-type': 'application/json' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, p, method, body) => fetch(B + p, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, n) {
  const email = `alb.${n}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Alb ${n} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name: `Alb ${n} ${tag}`, auth: await login(email, PASS) };
}
let seq = 0;
const photo = (p, room, extra = '') => fetch(`${B}/api/chat/rooms/${room}/messages?messageType=image&filename=p${++seq}.png&mimetype=image%2Fpng&clientId=ph${Date.now()}${seq}${extra}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', authorization: 'Bearer ' + p.auth.token }, body: PNG }).then((r) => r.json());
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA.token, tag, 'a'), b = await person(SA.token, tag, 'b');
  console.log('--- 1 switch');
  ok(b.auth.user.can_view_chat_albums === false, 'a new account does not have it');
  const bad = await api(a.auth.token, `/api/users/${b.uid}/chat-albums-access`, 'PUT', { can_view_chat_albums: true });
  ok(bad.s === 403, 'an ordinary account cannot grant it (' + bad.s + ')');
  ok(SA.user.can_view_chat_albums === true, 'a Superadmin always has it');

  // chat 1: three photos (caption on the last) + a photo from B + a lone later photo
  const g1 = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Alb One ' + tag, memberIds: [b.uid] })).j.id;
  const p1 = await photo(a, g1), p2 = await photo(a, g1), p3 = await photo(a, g1, '&caption=Site%20visit');
  ok(p1.id && p2.id && p3.id, 'three photos sent: ' + [p1.id, p2.id, p3.id]);
  const pb = await photo(b, g1);
  const p5 = await photo(a, g1); sql(`UPDATE chat_messages SET created_at = DATE_ADD(created_at, INTERVAL 5 MINUTE) WHERE id=${p5.id}`);
  const g2 = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Alb Six ' + tag, memberIds: [b.uid] })).j.id;
  const six = []; for (let i = 0; i < 6; i++) six.push((await photo(a, g2)).id);

  const bro = await chromium.launch();
  const open = async (who, roomTitle) => {
    const ctx = await bro.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [who.auth.token, who.auth.user]);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(String(e)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + '/chat'); await p.waitForTimeout(2500);
    await p.getByText(roomTitle, { exact: false }).first().click(); await p.waitForTimeout(2200);
    return { ctx, p };
  };
  console.log('--- 2 off');
  let Bp = await open(b, 'Alb One ' + tag);
  ok(await Bp.p.getByTestId('chat-album').count() === 0 && await Bp.p.getByTestId('chat-photo').count() === 5, 'without the switch: 5 separate photos, no album (' + await Bp.p.getByTestId('chat-photo').count() + ')');
  await Bp.ctx.close();

  console.log('--- 3 on');
  const on = await api(SA.token, `/api/users/${b.uid}/chat-albums-access`, 'PUT', { can_view_chat_albums: true });
  ok(on.s === 200 && on.j.can_view_chat_albums === true, 'Module Access turns it on');
  b.auth = await login(b.email, PASS);
  Bp = await open(b, 'Alb One ' + tag);
  const albums = Bp.p.getByTestId('chat-album');
  ok(await albums.count() === 1, 'exactly one album among the 5 photos (' + await albums.count() + ')');
  ok(await albums.first().locator('[data-album-member]').count() === 3, 'it has 3 tiles');
  ok(await Bp.p.getByTestId('chat-photo').count() === 3 + 1 + 1, 'plus B\'s photo and the later lone photo stay separate (5 images in all)');
  ok(await Bp.p.getByText('Site visit').count() === 1, 'the caption of the last photo is under the album');
  await Bp.p.screenshot({ path: `${OUT}/chat-albums.png` });
  // tap -> viewer on that photo
  await albums.first().locator('[data-album-member]').nth(1).locator('img').click(); await Bp.p.waitForTimeout(700);
  ok(await Bp.p.getByRole('dialog', { name: 'Photo viewer' }).count() === 1, 'tapping a tile opens the photo viewer');
  await Bp.p.getByRole('button', { name: 'Close' }).click(); await Bp.p.waitForTimeout(300);
  // menu on tile 2 is for that photo only
  await albums.first().locator('[data-album-member]').nth(1).locator('img').click({ button: 'right' }); await Bp.p.waitForTimeout(500);
  await Bp.p.getByRole('button', { name: /^Star$/ }).click(); await Bp.p.waitForTimeout(900);
  const st = (await api(b.auth.token, `/api/chat/rooms/${g1}/messages?limit=10`)).j.filter((x) => x.starred).map((x) => x.id);
  ok(st.length === 1 && st[0] === p2.id, 'right-click on the 2nd tile starred only that photo: ' + st + ' (wanted ' + p2.id + ')');
  // six photos: 4 tiles, +3
  await Bp.p.getByText('Alb Six ' + tag).first().click(); await Bp.p.waitForTimeout(2200);
  ok(await Bp.p.getByTestId('chat-album').count() === 1 && await Bp.p.getByTestId('chat-album').locator('[data-album-member]').count() === 4, '6 photos: one album showing 4 tiles');
  ok((await Bp.p.getByTestId('chat-album-more').textContent()).trim() === '+3', 'the 4th tile says +3');
  await Bp.p.getByTestId('chat-album-more').click(); await Bp.p.waitForTimeout(700);
  ok(await Bp.p.getByTestId('chat-viewer-count').textContent().then((t) => /4\s*\/\s*6|4 of 6/.test(t)), 'the +3 tile opens the viewer on photo 4 of 6');
  ok(Bp.p.errs.length === 0, 'no page errors ' + JSON.stringify(Bp.p.errs.slice(0, 2)));
  await bro.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
