// Chat 2.1a: the emoji picker.
//   1 box      the smile button opens the picker over the message box; a tap puts the emoji at the
//              cursor (middle of the text), keeps the picker open, Esc / outside tap closes it
//   2 search   "heart" finds hearts; a word nothing matches says so; Recent shows the last used
//   3 reaction the "+" after the six quick reactions opens the picker; any emoji becomes the reaction
//   4 draft    the emoji is part of the draft like typed text; sending it works
// Dev server on :3200.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Emo#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method = 'GET', body) => fetch(B + path, { method, headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json().catch(() => ({})));
async function person(SA, tag, kind) {
  const email = `emo.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await api(SA, '/api/employees', 'POST', { name: `Emo ${kind} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS });
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, name: `Emo ${kind} ${tag}`, auth: await login(email, PASS) };
}
(async () => {
  const SA = (await login('admin@credence.test', 'ProbePass123')).token;
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA, tag, 'a'); const bp = await person(SA, tag, 'b');
  const room = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [bp.uid] })).id;
  const theirs = await api(bp.auth.token, `/api/chat/rooms/${room}/messages`, 'POST', { content: 'react to me', messageType: 'text' });
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(([t, u]) => {
    localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
    for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
    localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
    try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
  }, [a.auth.token, a.auth.user]);
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (x) => errs.push(String(x)));
  await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
  await p.goto(B + '/chat'); await p.waitForTimeout(3000);
  await p.getByText(bp.name).first().click(); await p.waitForTimeout(1500);
  const box = p.getByPlaceholder('Type a message').first();
  const picker = p.getByTestId('emoji-picker');

  console.log('--- 1 message box');
  await box.fill('hello world');
  await box.evaluate((el) => { el.focus(); el.setSelectionRange(5, 5); });
  await p.getByRole('button', { name: 'Emoji', exact: true }).click(); await p.waitForTimeout(400);
  ok(await picker.count() === 1, 'the smile button opens the picker');
  await p.screenshot({ path: `${OUT}/chat-emoji-picker.png` });
  await picker.getByRole('button', { name: '🙏', exact: true }).first().click(); await p.waitForTimeout(300);
  ok((await box.inputValue()) === 'hello🙏 world', `the emoji goes in at the cursor (${await box.inputValue()})`);
  ok(await picker.count() === 1, 'the picker stays open for more');
  await picker.getByRole('button', { name: '😂', exact: true }).first().click(); await p.waitForTimeout(300);
  ok((await box.inputValue()) === 'hello🙏😂 world', 'a second emoji follows the first');
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  ok(await picker.count() === 0, 'Esc closes it');
  await p.getByRole('button', { name: 'Emoji', exact: true }).click(); await p.waitForTimeout(300);
  await p.locator('h1, [data-testid=chat-photo]').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => {});
  await p.mouse.click(900, 300); await p.waitForTimeout(300);
  ok(await picker.count() === 0, 'a tap outside closes it');

  console.log('--- 2 search + recent');
  await p.getByRole('button', { name: 'Emoji', exact: true }).click(); await p.waitForTimeout(300);
  ok(await picker.getByText('Recent').count() === 1, 'Recent is shown');
  const recentFirst = await picker.getByTestId('emoji-cell').first().innerText();
  ok(recentFirst === '😂', `the last used comes first (${recentFirst})`);
  await picker.getByLabel('Search emoji').fill('heart'); await p.waitForTimeout(300);
  const n = await picker.getByTestId('emoji-cell').count();
  ok(n >= 10 && (await picker.getByRole('button', { name: '❤️', exact: true }).count()) >= 1, `"heart" finds hearts (${n})`);
  await picker.getByLabel('Search emoji').fill('zzzzqq'); await p.waitForTimeout(300);
  ok(await picker.getByText(/No emoji for/).count() === 1, 'a word nothing matches says so');
  await picker.getByLabel('Search emoji').fill('invoice'); await p.waitForTimeout(300);
  ok(await picker.getByRole('button', { name: '🧾', exact: true }).count() === 1, '"invoice" finds the receipt');
  await p.keyboard.press('Escape');

  console.log('--- 3 more reactions');
  const bubble = p.locator(`[data-msg-id="${theirs.id}"]`).getByText('react to me');
  await bubble.click({ button: 'right' }); await p.waitForTimeout(600);
  await p.getByTestId('more-reactions').click(); await p.waitForTimeout(400);
  ok(await p.getByTestId('emoji-picker').count() === 1, 'the + opens the picker in the message menu');
  await p.screenshot({ path: `${OUT}/chat-emoji-more-reactions.png` });
  await p.getByTestId('emoji-picker').getByRole('button', { name: '🔥', exact: true }).first().click(); await p.waitForTimeout(1500);
  const stored = sql(`SELECT emoji FROM chat_message_reactions WHERE message_id=${theirs.id} AND user_id=${a.uid}`);
  ok(stored === '🔥', `the chosen emoji is the reaction (${stored})`);
  ok(await p.getByText('🔥').count() >= 1, 'it shows on the message');

  console.log('--- 4 sending');
  await box.fill(''); await p.getByRole('button', { name: 'Emoji', exact: true }).click(); await p.waitForTimeout(300);
  await p.getByTestId('emoji-picker').getByRole('button', { name: '🎉', exact: true }).first().click();
  await p.getByRole('button', { name: 'Send', exact: true }).click(); await p.waitForTimeout(1500);
  ok(Number(sql(`SELECT COUNT(*) FROM chat_messages WHERE room_id=${room} AND content='🎉'`)) === 1, 'a message of just an emoji is sent');
  ok(errs.length === 0, 'no page errors ' + JSON.stringify(errs.slice(0, 2)));
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
