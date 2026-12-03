// Chat R2-A5: search stays a plain LIKE (FULLTEXT rejected: no Bangla, no mid-word, nothing under 3 letters), and a search
// that runs longer than CHAT_SEARCH_SECONDS is stopped by the database and answered 503 SEARCH_TOO_SLOW.
// Run twice by the caller: the dev server started with CHAT_SEARCH_SECONDS=0.000001 (mode "slow") and normally (mode "normal").
//   normal  Bangla, mid-word ("port" in "report") and 2-letter searches all find their messages across chats and inside a chat
//   slow    cross-chat and in-chat search answer 503 SEARCH_TOO_SLOW with a message; the list's search box shows it (not "nothing found")
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const MODE = process.argv[2] || 'normal';
const OUT = process.argv[3] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Sg#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method = 'GET', body) => fetch(B + path, { method, headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, kind) {
  const email = `sg.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Sg ${kind} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name: `Sg ${kind} ${tag}`, auth: await login(email, PASS) };
}
(async () => {
  const SA = (await login('admin@credence.test', 'ProbePass123')).token;
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA, tag, 'a'), b = await person(SA, tag, 'b');
  const room = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [b.uid] })).j.id;
  for (const t of ['Please send the report ' + tag, 'রিপোর্টটা শুক্রবারের মধ্যে পাঠিয়ে দিন ' + tag, 'ok ' + tag]) await api(b.auth.token, `/api/chat/rooms/${room}/messages`, 'POST', { content: t, messageType: 'text' });
  const all = (q) => api(a.auth.token, `/api/chat/search?q=${encodeURIComponent(q)}`);
  const one = (q) => api(a.auth.token, `/api/chat/rooms/${room}/search?q=${encodeURIComponent(q)}`);
  if (MODE === 'normal') {
    console.log('--- normal');
    let r = await all('রিপোর্টটা'); ok(r.s === 200 && r.j.length === 1, 'Bangla word found across chats');
    r = await all('শুক্রবার'); ok(r.s === 200 && r.j.length === 1, 'a Bangla word inside a longer word found');
    r = await all('xport ' + tag); ok(r.s === 200 && r.j.length === 0, 'a word that is not there finds nothing');
    r = await all('port'); ok(r.s === 200 && r.j.some((m) => /report/.test(m.content || '')), 'a part of a word ("port" in "report") is found');
    r = await all('ok'); ok(r.s === 200 && r.j.some((m) => m.content === 'ok ' + tag), 'a 2-letter search works');
    r = await one('রিপোর্ট'); ok(r.s === 200 && r.j.length === 1, 'inside one chat: Bangla part-word found');
  } else {
    console.log('--- slow (CHAT_SEARCH_SECONDS=0.000001)');
    let r = await all('report'); ok(r.s === 503 && r.j.code === 'SEARCH_TOO_SLOW' && /too long/.test(r.j.error), 'cross-chat: 503 SEARCH_TOO_SLOW');
    r = await one('report'); ok(r.s === 503 && r.j.code === 'SEARCH_TOO_SLOW', 'in-chat: 503 SEARCH_TOO_SLOW');
    r = await api(a.auth.token, `/api/chat/rooms/${room}/messages`, 'GET'); ok(r.s === 200, 'reading a chat is not affected');
    const bro = await chromium.launch();
    const ctx = await bro.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [a.auth.token, a.auth.user]);
    const p = await ctx.newPage(); const errs = []; p.on('pageerror', (x) => errs.push(String(x)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + '/chat'); await p.waitForTimeout(3000);
    await p.getByPlaceholder(/Search/i).first().fill('report'); await p.waitForTimeout(2000);
    ok(await p.getByTestId('chat-search-slow').count() === 1, 'UI: the list says the search took too long (not "nothing found")');
    await p.screenshot({ path: OUT + '/chat-search-slow.png' });
    ok(errs.length === 0, 'no page errors');
    await bro.close();
  }
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
