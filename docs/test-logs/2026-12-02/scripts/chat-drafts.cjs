// Chat 1.3: each chat keeps its own unsent text.
//   1 switch  text typed in chat B is gone from chat C's box, the list shows "Draft: …" on B,
//             and B's box has it again when you come back
//   2 reload  the draft is still there after a page reload
//   3 send    sending clears it (no "Draft:" left, box empty on return)
//   4 edit    editing a sent message puts the draft back when the edit is cancelled
//   5 empty   deleting the text removes the draft
//   6 account the stored draft is per account (key carries the user id)
// Dev server on :3200.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Draft#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method = 'GET', body) => fetch(B + path, { method, headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json().catch(() => ({})));
async function person(SA, tag, kind) {
  const email = `draft.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await api(SA, '/api/employees', 'POST', { name: `Draft ${kind} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS });
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, name: `Draft ${kind} ${tag}`, auth: await login(email, PASS) };
}
(async () => {
  const SA = (await login('admin@credence.test', 'ProbePass123')).token;
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA, tag, 'a'); const bp = await person(SA, tag, 'b'); const cp = await person(SA, tag, 'c');
  const rb = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [bp.uid] })).id;
  const rc = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [cp.uid] })).id;
  await api(a.auth.token, `/api/chat/rooms/${rb}/messages`, 'POST', { content: 'old message to edit', messageType: 'text' });
  await api(a.auth.token, `/api/chat/rooms/${rc}/messages`, 'POST', { content: 'hello C', messageType: 'text' });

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
  const openChat = async () => { await p.goto(B + '/chat'); await p.waitForTimeout(3000); };
  const room = async (name) => { await p.getByText(name).first().click(); await p.waitForTimeout(900); };
  const box = () => p.getByPlaceholder('Type a message').first();
  await openChat();

  console.log('--- 1 switch');
  await room(bp.name);
  await box().fill('half written for B');
  await room(cp.name);
  ok((await box().inputValue()) === '', "chat C's box is empty (B's text did not follow)");
  await box().fill('another one for C');
  await room(bp.name);
  ok((await box().inputValue()) === 'half written for B', "back in B: the text is in the box");
  const rowB = p.locator('div,button,li').filter({ hasText: cp.name }).filter({ has: p.getByTestId('chat-draft-label') }).last();
  ok(await p.getByTestId('chat-draft-label').count() === 1, 'the list shows "Draft:" on the other chat (C) only');
  ok(/another one for C/.test(await p.getByTestId('chat-draft-label').first().locator('xpath=..').innerText()), '…with its text');
  await p.screenshot({ path: `${OUT}/chat-draft-list.png` });

  console.log('--- 2 reload');
  await p.reload(); await p.waitForTimeout(3000);
  ok(await p.getByTestId('chat-draft-label').count() === 2, 'after a reload both chats show a Draft');
  await room(bp.name);
  ok((await box().inputValue()) === 'half written for B', 'B opens with its draft');

  console.log('--- 3 send');
  await box().fill('final text for B'); await p.getByRole('button', { name: 'Send', exact: true }).click(); await p.waitForTimeout(1500);
  ok((await box().inputValue()) === '', 'sending clears the box');
  await room(cp.name); await room(bp.name);
  ok((await box().inputValue()) === '', 'and B has no draft when you return');
  ok(await p.getByTestId('chat-draft-label').count() === 1, 'only C still shows a Draft');

  console.log('--- 4 edit keeps the draft');
  await box().fill('typing something new');
  const bubble = p.getByText('old message to edit').first();
  await bubble.hover(); await bubble.click({ button: 'right' }); await p.waitForTimeout(500);
  await p.getByRole('button', { name: /^Edit/ }).first().click(); await p.waitForTimeout(500);
  ok((await box().inputValue()) === 'old message to edit', 'the box shows the message being edited');
  await p.getByRole('button', { name: 'Cancel editing' }).click(); await p.waitForTimeout(400);
  ok((await box().inputValue()) === 'typing something new', 'cancel brings the draft back');

  console.log('--- 5 empty removes it');
  await box().fill(''); await p.waitForTimeout(300);
  await room(cp.name);
  ok(await p.getByTestId('chat-draft-label').count() === 0, 'an emptied box leaves no Draft on B (C is open, so its own draft is not listed)');
  ok((await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('chr_chat_draft_')).length)) === 1, 'only C’s draft is stored');

  console.log('--- 6 per account');
  const keys = await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('chr_chat_draft_')));
  ok(keys.length >= 1 && keys.every((k) => k.startsWith(`chr_chat_draft_${a.uid}_`)), 'stored under this account id ' + JSON.stringify(keys));

  ok(errs.length === 0, 'no page errors ' + JSON.stringify(errs.slice(0, 2)));
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
