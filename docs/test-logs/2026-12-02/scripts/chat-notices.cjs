// Chat R2-C2 (path 3): Notices in Chat (Module Access -> Chat: Notices, off by default). No message is copied into a chat and no extra
// notification is sent; the button reads the Notice Board's own list and uses its own seen / ack calls.
//   1 switch  a new account does not have it / ordinary account cannot grant / Superadmin always
//   2 UI      no bell button without it; with it: the bell shows the unread count, the popup lists only the notices for this person (not one
//             for someone else), opening one shows it in full and counts it as read (the Notice Board's read report), "I have read this"
//             is recorded in the Notices module, the count drops; Unread filter
//   3 nothing copied: no new chat message and no chat room was created for the notice
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Nt#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method, body) => fetch(B + path, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
let seq = 0;
async function person(SA, tag, name) {
  const email = `nt.${tag}.${++seq}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name, auth: await login(email, PASS) };
}
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA.token, tag, `Nt Reader ${tag}`), other = await person(SA.token, tag, `Nt Other ${tag}`), plain = await person(SA.token, tag, `Nt Plain ${tag}`);
  const mk = async (title, ids, extra) => (await api(SA.token, '/api/notices', 'POST', { title, content_html: `<p>Body of ${title}</p>`, target_type: 'specific', target_user_ids: ids, priority: 'important', is_active: true, ...extra })).j.id;
  const n1 = await mk(`Nt Holiday ${tag}`, [a.uid, plain.uid]);
  const n2 = await mk(`Nt Policy ${tag}`, [a.uid, plain.uid], { require_ack: true });
  const n3 = await mk(`Nt Secret ${tag}`, [other.uid]);
  const roomsBefore = Number(sql('SELECT COUNT(*) FROM chat_rooms')), msgsBefore = Number(sql('SELECT COUNT(*) FROM chat_messages'));

  console.log('--- 1 switch');
  ok(a.auth.user.can_view_chat_notices === false, 'a new account does not have it');
  ok((await api(other.auth.token, `/api/users/${a.uid}/chat-notices-access`, 'PUT', { can_view_chat_notices: true })).s === 403, 'an ordinary account cannot grant it');
  ok(SA.user.can_view_chat_notices === true, 'a Superadmin always has it');
  ok((await api(SA.token, `/api/users/${a.uid}/chat-notices-access`, 'PUT', { can_view_chat_notices: true })).s === 200, 'Module Access turns it on');
  a.auth = await login(a.email, PASS);
  ok(a.auth.user.can_view_chat_notices === true, 'the account now has it');

  console.log('--- 2 UI');
  const bro = await chromium.launch();
  const open = async (who) => {
    const ctx = await bro.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [who.auth.token, who.auth.user]);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(String(e)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    // the login pop-up for important notices would sit on top: close whatever dialog shows
    await p.goto(B + '/chat'); await p.waitForTimeout(3500);
    return p;
  };
  const P = await open(a);
  const bell = P.getByTestId('chat-notices-button');
  ok(await bell.count() === 1, 'with the switch: the Notices bell is in the chat list header');
  ok((await P.getByTestId('chat-notices-badge').innerText()).trim() === '2', 'it shows 2 unread');
  await bell.click(); await P.waitForTimeout(1200);
  const rows = P.getByTestId('notice-row');
  ok(await rows.count() === 2, 'the popup lists the 2 notices meant for this person');
  ok(await P.getByTestId('chat-notices').getByText('Nt Secret ' + tag).count() === 0, 'not the one meant for someone else');
  ok(/Needs your OK/.test(await P.getByTestId('chat-notices').innerText()), 'the one that asks for acknowledgement says so');
  await P.screenshot({ path: OUT + '/chat-notices.png' });
  await rows.filter({ hasText: 'Nt Holiday ' + tag }).click(); await P.waitForTimeout(1200);
  ok(await P.getByRole('dialog', { name: 'Nt Holiday ' + tag }).count() === 1, 'tapping one opens it in full');
  await P.getByRole('button', { name: /Got it|Back/ }).first().click(); await P.waitForTimeout(500);
  ok(Number(sql(`SELECT COUNT(*) FROM notice_reads WHERE notice_id=${n1} AND user_id=${a.uid} AND opened_at IS NOT NULL`)) === 1, 'opening counted as read in the Notices module (notice_reads)');
  await P.getByTestId('notices-filter-unread').click(); await P.waitForTimeout(300);
  ok(await rows.count() === 1 && /Nt Policy/.test(await rows.first().innerText()), 'Unread filter: only the one not opened');
  await rows.first().click(); await P.waitForTimeout(1000);
  await P.getByRole('button', { name: /read this|acknowledge|I have read/i }).first().click(); await P.waitForTimeout(1200);
  ok(Number(sql(`SELECT COUNT(*) FROM notice_reads WHERE notice_id=${n2} AND user_id=${a.uid} AND acknowledged_at IS NOT NULL`)) === 1, '"I have read this" is recorded in the Notices module');
  await P.getByRole('button', { name: 'Close' }).click(); await P.waitForTimeout(1500);
  ok(await P.getByTestId('chat-notices-badge').count() === 0, 'the badge is gone once both are read');
  ok(P.errs.length === 0, 'no page errors ' + JSON.stringify(P.errs));
  const N = await open(plain);
  ok(await N.getByTestId('chat-notices-button').count() === 0, 'without the switch: no Notices button');

  console.log('--- 3 nothing copied');
  ok(Number(sql('SELECT COUNT(*) FROM chat_rooms')) === roomsBefore && Number(sql('SELECT COUNT(*) FROM chat_messages')) === msgsBefore, 'no chat room or message was created for the notices');
  await bro.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
