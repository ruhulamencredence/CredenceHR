// Chat fix: group Members search + @mention by member id.   (companion: chat-mentions-who.ts, who a name names)
//   1 API   members come with Employee ID / designation / department; picked @mentions are kept by id (only members of this group, not the sender,
//           only if "@name" is still in the text); a hand-typed name that two people share is stored as nothing
//   2 UI    Group Info -> Members: a search box once there are more than 8, finds by name / Employee ID / designation / department, "none" line,
//           50 at a time with "Show more", shows the second line; the @ list shows the same second line, finds by designation, and picking one of
//           two people with the same name sends that person's id; a Bangla name can be picked too
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Mm#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method, body) => fetch(B + path, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
let seq = 0;
async function person(SA, tag, name, designation) {
  const email = `mm.${tag}.${++seq}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name, designation, department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name, designation, empId: Number(e.id), auth: await login(email, PASS) };
}
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const me = await person(SA.token, tag, `Mm Owner ${tag}`, 'Manager');
  const twinA = await person(SA.token, tag, `Mm Twin ${tag}`, 'Storekeeper');
  const twinB = await person(SA.token, tag, `Mm Twin ${tag}`, 'Accountant');
  const bn = await person(SA.token, tag, `রহিম উদ্দিন ${tag}`, 'Driver');
  const filler = []; for (let i = 0; i < 60; i++) filler.push(await person(SA.token, tag, `Mm Filler ${String(i).padStart(2, '0')} ${tag}`, i % 2 ? 'Clerk' : 'Peon'));
  sql(`UPDATE all_employees SET employee_id='MM-${tag.toUpperCase()}' WHERE id=${twinB.empId}`);
  const ids = [twinA.uid, twinB.uid, bn.uid, ...filler.map((f) => f.uid)];
  const room = (await api(me.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Mm Grp ' + tag, memberIds: ids })).j.id;

  console.log('--- 1 API');
  const mem = (await api(me.auth.token, `/api/chat/rooms/${room}/members`)).j;
  const tA = mem.find((m) => m.user_id === twinA.uid);
  ok(mem.length === 64 && tA.designation === 'Storekeeper' && 'employee_code' in tA && 'department' in tA, 'members carry Employee ID / designation / department (' + mem.length + ' members)');
  const send = (content, mentionIds) => api(me.auth.token, `/api/chat/rooms/${room}/messages`, 'POST', { content, messageType: 'text', mentionIds }).then((r) => r.j);
  const stored = (id) => { const p = sql(`SELECT IFNULL(payload,'') FROM chat_messages WHERE id=${id}`); return p ? JSON.parse(p) : null; };
  const nm = `Mm Twin ${tag}`;
  let m1 = await send(`look @${nm} please`, [twinB.uid]);
  ok(JSON.stringify(stored(m1.id)) === JSON.stringify({ mentions: [twinB.uid] }), 'a picked @mention is stored by id: ' + JSON.stringify(stored(m1.id)));
  m1 = await send(`look @${nm}`, [twinA.uid, 999999999, me.uid, filler[0].uid]);
  ok(JSON.stringify(stored(m1.id)) === JSON.stringify({ mentions: [twinA.uid] }), 'not-a-member, the sender and a name that is not in the text are dropped');
  m1 = await send(`look @${nm}`);
  ok(stored(m1.id) === null, 'a hand-typed name two people share stores no one (the server will not guess)');
  m1 = await send('no at sign here', [twinA.uid]);
  ok(stored(m1.id) === null, 'ids without "@name" in the text are dropped');

  console.log('--- 2 UI');
  const bro = await chromium.launch();
  const ctx = await bro.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(([t, u]) => {
    localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
    for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
    localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
    try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
  }, [me.auth.token, me.auth.user]);
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
  await p.goto(B + '/chat'); await p.waitForTimeout(3000);
  await p.getByText('Mm Grp ' + tag).first().click(); await p.waitForTimeout(2200);
  const box = p.getByPlaceholder(/Type a message/);
  // the @ list
  await box.fill('@Stor'); await p.waitForTimeout(500);
  const opt = p.getByTestId('mention-option');
  ok(await opt.count() === 1 && /Mm Twin/.test(await opt.first().innerText()) && /Storekeeper/.test(await opt.first().innerText()), 'typing "@Stor" finds the Storekeeper by designation, and the list shows the designation under the name');
  await box.fill('@' + nm); await p.waitForTimeout(500);
  ok(await opt.count() === 2, 'two people with the same name are both listed — told apart by the second line');
  await opt.filter({ hasText: 'Accountant' }).click(); await p.waitForTimeout(300);
  await box.type('ready?'); await p.keyboard.press('Enter'); await p.waitForTimeout(1500);
  const last = sql(`SELECT id FROM chat_messages WHERE room_id=${room} AND content LIKE 'ready%' OR (room_id=${room} AND content LIKE '@${nm} ready?') ORDER BY id DESC LIMIT 1`);
  ok(JSON.stringify(stored(Number(last))) === JSON.stringify({ mentions: [twinB.uid] }), 'choosing the Accountant in the list stored his id, not his namesake\'s');
  await box.fill('@রহিম'); await p.waitForTimeout(500);
  ok(await opt.count() === 1, 'a Bangla name can be searched in the @ list (it was typed-ASCII only before)');
  await opt.first().click(); await p.waitForTimeout(300);
  ok((await box.inputValue()).startsWith('@রহিম উদ্দিন'), 'and is put into the message');
  await box.fill('');
  // Members
  await p.getByTestId('chat-header-info').first().click(); await p.waitForTimeout(1500);
  const rows = p.getByTestId('member-row');
  ok(await rows.count() === 50, 'Members shows 50 of 64 at first (' + await rows.count() + ')');
  await p.getByTestId('member-more').click(); await p.waitForTimeout(300);
  ok(await rows.count() === 64, '"Show more" shows the rest');
  const search = p.getByTestId('member-search');
  await search.fill('storekeeper'); await p.waitForTimeout(300);
  ok(await rows.count() === 1 && /Mm Twin/.test(await rows.first().innerText()), 'search by designation finds one person');
  await search.fill('mm-' + tag); await p.waitForTimeout(300);
  ok(await rows.count() === 1 && /MM-/.test(await rows.first().innerText()) && /Accountant/.test(await rows.first().innerText()), 'search by Employee ID finds that person (second line shows ID · designation · department)');
  await search.fill('filler 07'); await p.waitForTimeout(300);
  ok(await rows.count() === 1, 'search by name');
  await search.fill('zzzzqq'); await p.waitForTimeout(300);
  ok(await rows.count() === 0 && await p.getByTestId('member-none').count() === 1, 'no match: a clear "No member matches" line');
  await search.fill('clerk'); await p.waitForTimeout(300);
  ok(await rows.count() === 30, 'search by designation: all 30 clerks');
  await p.screenshot({ path: OUT + '/chat-members-search.png' });
  ok(errs.length === 0, 'no page errors ' + JSON.stringify(errs));
  await bro.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
