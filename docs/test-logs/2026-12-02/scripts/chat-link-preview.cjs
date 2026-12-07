// Chat 2.1b: links in messages and link preview cards.
//   1 switch  without "Chat: link previews" the endpoint says 403; Module Access turns it on
//   2 guard   local / private / metadata / file / odd-port addresses are refused (404) and never opened
//   3 cache   a link whose preview is cached shows a card (title, text, picture, site) for an account
//             with the switch, and no card for one without; the link itself is clickable for both
//   4 miss    a link with nothing to show leaves no card and is remembered as a miss
// (Reading real pages, redirects and size limits: tests/link_preview.test.ts.) Dev server on :3200.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const http = require('http');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Link#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method = 'GET', body) => fetch(B + path, { method, headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json().catch(() => ({})));
async function person(SA, tag, kind) {
  const email = `lnk.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await api(SA, '/api/employees', 'POST', { name: `Lnk ${kind} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS });
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name: `Lnk ${kind} ${tag}`, auth: await login(email, PASS) };
}
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA.token, tag, 'a'); const bp = await person(SA.token, tag, 'b');
  const room = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [bp.uid] })).id;
  const get = (tok, url) => fetch(B + `/api/chat/link-preview?url=${encodeURIComponent(url)}`, { headers: { authorization: 'Bearer ' + tok } });

  console.log('--- 1 switch');
  let r = await get(a.auth.token, 'https://example.com/');
  ok(r.status === 403 && (await r.json()).code === 'LINK_PREVIEW_NOT_ALLOWED', 'without the switch: 403');
  ok(a.auth.user.can_use_link_preview === false, 'a new account does not have it');
  const put = await fetch(B + `/api/users/${a.uid}/chat-link-preview-access`, { method: 'PUT', headers: { ...J, authorization: 'Bearer ' + SA.token }, body: JSON.stringify({ can_use_link_preview: true }) });
  ok(put.status === 200, 'Module Access can turn it on');
  const a2 = await login(a.email, PASS);
  ok(a2.user.can_use_link_preview === true, 'the account now has it');
  ok((await get(SA.token, 'https://example.com/').then((x) => x.status)) !== 403, 'a Superadmin always may');

  console.log('--- 2 guard');
  const hits = [];
  const local = http.createServer((q, s) => { hits.push(q.url); s.writeHead(200, { 'content-type': 'text/html' }); s.end('<title>secret</title>'); });
  await new Promise((res) => local.listen(0, '127.0.0.1', res));
  const lport = local.address().port;
  let local80 = null;
  await new Promise((res) => { const s80 = http.createServer((q, s) => { hits.push('80' + q.url); s.end('<title>secret80</title>'); }); s80.once('error', () => res()); s80.listen(80, '127.0.0.1', () => { local80 = s80; res(); }); });
  const bad = [`http://127.0.0.1:${lport}/`, 'http://127.0.0.1/', 'http://localhost/', 'http://[::1]/', 'http://169.254.169.254/latest/meta-data/', 'http://10.0.0.1/', 'http://192.168.0.1/', 'http://2130706433/', 'file:///etc/passwd', 'ftp://example.com/', 'http://user:pw@example.com/', 'https://example.com:8443/'];
  for (const u of bad) {
    const x = await get(a2.token, u);
    ok(x.status === 404, `refused: ${u} (${x.status})`);
  }
  ok((await get(a2.token, 'not a link')).status === 400, 'not a link: 400');
  ok((await get(a2.token, B + '/chat?invite=abc')).status === 404, 'our own site: no card');
  ok(hits.length === 0, `nothing local was opened (${JSON.stringify(hits)})`);
  ok(Number(sql("SELECT COUNT(*) FROM chat_link_previews WHERE url LIKE '%127.0.0.1%' OR url LIKE '%169.254%'")) === 0, 'refused addresses are not even cached');
  local.close(); local80?.close();

  console.log('--- 3 cache -> card');
  const URLX = `https://news.example.org/story-${tag}`;
  const sqlq = (s) => s.replace(/'/g, "\\'");
  sql(`INSERT INTO chat_link_previews (url_hash, url, found, title, description, site_name, image_data, fetched_at) VALUES (SHA1('${URLX}'), '${URLX}', 1, 'Q4 plan ফাইনাল', 'Targets and budget for the quarter', 'Example News', '${PNG}', NOW())`);
  await api(a2.token, `/api/chat/rooms/${room}/messages`, 'POST', { content: `read this ${URLX}.`, messageType: 'text' });
  const b = await chromium.launch();
  const open = async (auth, who) => {
    const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [auth.token, auth.user]);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (x) => p.errs.push(String(x)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + '/chat'); await p.waitForTimeout(3000);
    await p.getByText(who).first().click(); await p.waitForTimeout(2500);
    return { ctx, p };
  };
  {
    const { ctx, p } = await open(a2, bp.name);
    const link = p.locator('[data-msg-id] a', { hasText: 'news.example.org' });
    ok(await link.count() === 1 && (await link.getAttribute('href')) === URLX, 'the address is a link, without the full stop after it');
    ok((await link.getAttribute('target')) === '_blank' && /noopener/.test(await link.getAttribute('rel')), '…opening in a new tab, safely');
    const card = p.getByTestId('chat-link-card');
    ok(await card.count() === 1, 'a card shows for an account with the switch');
    const txt = await card.innerText();
    ok(/Q4 plan ফাইনাল/.test(txt) && /Targets and budget/.test(txt) && /Example News/.test(txt), 'with its title, text and site');
    ok(await card.locator('img').count() === 1, '…and its picture');
    await p.screenshot({ path: `${OUT}/chat-link-card.png` });
    ok(p.errs.length === 0, 'no page errors ' + JSON.stringify(p.errs.slice(0, 2)));
    await ctx.close();
  }
  {
    const { ctx, p } = await open(bp.auth, a.name);
    ok(await p.locator('[data-msg-id] a', { hasText: 'news.example.org' }).count() === 1, 'an account without the switch still gets the link');
    ok(await p.getByTestId('chat-link-card').count() === 0, '…but no card');
    await ctx.close();
  }

  console.log('--- 4 miss');
  const dead = `https://no-such-site-${tag}.invalid/page`;
  await api(a2.token, `/api/chat/rooms/${room}/messages`, 'POST', { content: `dead link ${dead}`, messageType: 'text' });
  ok((await get(a2.token, dead)).status === 404, 'a site that does not exist: 404');
  ok(Number(sql(`SELECT COUNT(*) FROM chat_link_previews WHERE url='${dead}' AND found=0`)) === 1, 'remembered as a miss');
  {
    const { ctx, p } = await open(a2, bp.name);
    ok(await p.getByTestId('chat-link-card').count() === 1, 'only the first link has a card (the dead one has none)');
    await ctx.close();
  }
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
