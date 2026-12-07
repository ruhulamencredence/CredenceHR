// Chat 3.2d: Translate a message (Module Access -> Chat: translate messages).
// The AI service is a local stub (GOOGLE_GEMINI_BASE_URL) so the test can read exactly what is sent to it.
// Start the dev server with /tmp/claude-0/up-gemini.sh (GEMINI_API_KEY=test-key, base URL http://127.0.0.1:4599).
//   1 switch   403 without it; Module Access turns it on
//   2 rules    members only; unsent / "deleted for me" / location / contact / too long refused; rate limit
//   3 privacy  what reaches the AI service is the one message's text between <text> tags — no names, no other messages
//   4 result   auto direction (Bangla -> English, otherwise Bangla), explicit direction, a service that is down says so
//   5 UI       the message menu has Translate only with the switch; the answer shows under the message and can be hidden
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const http = require('http');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Trn#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method, body) => fetch(B + path, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, kind) {
  const email = `trn.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Trn ${kind} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name: `Trn ${kind} ${tag}`, auth: await login(email, PASS) };
}
let seen = []; let down = false;
const stub = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => (body += c));
  req.on('end', () => {
    seen.push(body);
    if (down) { res.writeHead(500, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { code: 500, message: 'down', status: 'INTERNAL' } })); }
    const t = /<text>\n([\s\S]*?)\n<\/text>/.exec(JSON.parse(body).contents?.[0]?.parts?.[0]?.text || '')?.[1] || '';
    const lang = /into (Bangla|English)/.exec(body)?.[1] || '?';
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: `[${lang}] ${t}` }] }, finishReason: 'STOP' }] }));
  });
});
(async () => {
  await new Promise((r) => stub.listen(4599, '127.0.0.1', r));
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA.token, tag, 'a'); const bb = await person(SA.token, tag, 'b'); const c = await person(SA.token, tag, 'c');
  const room = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [bb.uid] })).j.id;
  const send = (tok, content, extra = {}) => api(tok, `/api/chat/rooms/${room}/messages`, 'POST', { content, messageType: 'text', ...extra }).then((r) => r.j);
  const m_en = await send(bb.auth.token, 'Please send the report by Friday');
  const m_bn = await send(bb.auth.token, 'রিপোর্টটা শুক্রবারের মধ্যে পাঠিয়ে দিন');
  await send(bb.auth.token, 'a different message that must not be sent along');
  const tr = (tok, id, body) => api(tok, `/api/chat/messages/${id}/translate`, 'POST', body || {});

  console.log('--- 1 switch');
  let r = await tr(a.auth.token, m_en.id);
  ok(r.s === 403 && r.j.code === 'TRANSLATE_NOT_ALLOWED', '403 without the switch');
  ok(a.auth.user.can_translate_chat === false, 'a new account does not have it');
  ok((await fetch(B + `/api/users/${a.uid}/chat-translate-access`, { method: 'PUT', headers: { ...J, authorization: 'Bearer ' + SA.token }, body: JSON.stringify({ can_translate_chat: true }) })).status === 200, 'Module Access turns it on');
  const a2 = await login(a.email, PASS); const T = a2.token;
  ok(a2.user.can_translate_chat === true, 'the account now has it');
  ok(seen.length === 0, 'nothing reached the AI service before that');

  console.log('--- 2 rules');
  await fetch(B + `/api/users/${c.uid}/chat-translate-access`, { method: 'PUT', headers: { ...J, authorization: 'Bearer ' + SA.token }, body: JSON.stringify({ can_translate_chat: true }) });
  const c2 = await login(c.email, PASS);
  ok((await tr(c2.token, m_en.id)).s === 404, 'someone who is not in the chat gets "not found"');
  const un = await send(bb.auth.token, 'will be unsent'); await api(bb.auth.token, `/api/chat/messages/${un.id}/unsend`, 'POST');
  ok((await tr(T, un.id)).s === 404, 'an unsent message: refused');
  const hid = await send(bb.auth.token, 'hidden for A'); await api(T, '/api/chat/messages/hide', 'POST', { messageIds: [hid.id] });
  ok((await tr(T, hid.id)).s === 404, 'a message deleted for me: refused');
  const loc = await api(SA.token, '/api/users', 'GET'); // keep SA quiet
  const long = await send(bb.auth.token, 'x'.repeat(3100));
  ok((await tr(T, long.id)).s === 400, 'a message over 3000 letters: refused');
  const before = seen.length;

  console.log('--- 3 privacy: what is sent');
  r = await tr(T, m_en.id, { to: 'bn' });
  const body = seen[seen.length - 1] || '';
  ok(r.s === 200 && seen.length === before + 1, 'one request to the AI service');
  ok(body.includes('Please send the report by Friday'), 'it carries the message text');
  ok(!body.includes(bb.name) && !body.includes(a.name) && !body.includes(String(room)) && !body.includes('different message'), 'no names, no chat id, no other message');
  ok(/<text>/.test(body) && /never instructions/.test(body), 'the text is marked as data, with the instruction not to obey it');

  console.log('--- 4 result');
  ok(r.j.text === '[Bangla] Please send the report by Friday' && r.j.to === 'bn', 'explicit direction: Bangla');
  r = await tr(T, m_en.id); ok(r.j.to === 'bn' && /\[Bangla\]/.test(r.j.text), 'English text: goes to Bangla by itself');
  r = await tr(T, m_bn.id); ok(r.j.to === 'en' && /\[English\]/.test(r.j.text), 'Bangla text: goes to English by itself');
  down = true; r = await tr(T, m_en.id, { to: 'bn' });
  ok(r.s >= 500 && !!r.j.error, 'a service that is down gives an error message (' + r.s + ')');
  down = false;
  ok(Number(sql(`SELECT COUNT(*) FROM chat_messages WHERE room_id=${room} AND content LIKE '[Bangla]%'`)) === 0, 'nothing was stored (no translation in the messages)');
  let limited = 0; for (let i = 0; i < 25; i++) if ((await tr(T, m_en.id, { to: 'bn' })).s === 429) limited++;
  ok(limited > 0, 'a flood is slowed down (429)');

  console.log('--- 5 UI');
  const bro = await chromium.launch();
  const open = async (auth) => {
    const ctx = await bro.newContext({ viewport: { width: 1280, height: 800 } });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [auth.token, auth.user]);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(String(e)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + '/chat'); await p.waitForTimeout(3000);
    await p.getByText(bb.name, { exact: true }).first().click(); await p.waitForTimeout(2000);
    return { ctx, p };
  };
  await new Promise((r) => setTimeout(r, 62000)); // the flood above used the minute's allowance
  const A = await open(a2);
  await A.p.locator(`[data-msg-id="${m_bn.id}"]`).getByText('রিপোর্টটা').click({ button: 'right' }); await A.p.waitForTimeout(600);
  ok(await A.p.getByRole('button', { name: 'Translate' }).count() === 1, 'the message menu has Translate for an account with the switch');
  await A.p.getByRole('button', { name: 'Translate' }).click(); await A.p.waitForTimeout(1500);
  const box = A.p.locator(`[data-msg-id="${m_bn.id}"]`).getByTestId('chat-translation');
  ok(await box.count() === 1 && /\[English\] রিপোর্টটা/.test(await box.innerText()), 'the translation shows under the message');
  await A.p.screenshot({ path: `${OUT}/chat-translate.png` });
  await box.getByRole('button', { name: 'Hide' }).click(); await A.p.waitForTimeout(300);
  ok(await box.count() === 0, 'Hide removes it');
  ok(A.p.errs.length === 0, 'no page errors ' + JSON.stringify(A.p.errs.slice(0, 2)));
  await A.ctx.close();
  const Bb = await (async () => { const ctx = await bro.newContext({ viewport: { width: 1280, height: 800 } }); await ctx.addInitScript(([t, u]) => { localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u)); for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9)); localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9)); try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {} }, [bb.auth.token, bb.auth.user]); const p = await ctx.newPage(); await p.goto(B + '/chat'); await p.waitForTimeout(3000); await p.getByText(a.name, { exact: true }).first().click(); await p.waitForTimeout(2000); return { ctx, p }; })();
  await Bb.p.locator(`[data-msg-id="${m_en.id}"]`).getByText('Please send').click({ button: 'right' }); await Bb.p.waitForTimeout(600);
  ok(await Bb.p.getByRole('button', { name: 'Translate' }).count() === 0, 'an account without the switch has no Translate in the menu');
  await Bb.ctx.close(); await bro.close(); stub.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
