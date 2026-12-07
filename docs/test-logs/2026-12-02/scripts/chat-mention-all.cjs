// Chat R2-B4: @all / @everyone in a group (Module Access -> Chat: @all in groups, off by default).
//   1 switch   the switch is off for a new account, Module Access can turn it on, a Superadmin always may
//   2 API      only an account with it gets an accepted "@all" (payload {"all":1}); the same words from anyone else are plain
//              text; never in a one-to-one chat; a forwarded "@all" does not ping again; at most 10 pings an hour
//   3 who      (run separately with tsx: chat-mention-all-who.ts) the accepted @all names every member but the sender, muted ones too
//   4 UI       the message box offers "@all — notify everyone" only to the account with the switch, only in a group of 3+;
//              an accepted @all is highlighted for everyone, a plain one is not
// Chromium; dev server on :3200.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'All#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, p, method, body) => fetch(B + p, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, n) {
  const email = `all.${n}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `All ${n} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name: `All ${n} ${tag}`, auth: await login(email, PASS) };
}
const send = (p, room, text) => api(p.auth.token, `/api/chat/rooms/${room}/messages`, 'POST', { content: text, messageType: 'text', clientId: 'a' + Math.random().toString(36).slice(2, 10) });
const hasAll = (m) => { try { return !!JSON.parse(m.payload || 'null')?.all; } catch { return false; } };
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const s = await person(SA.token, tag, 'sender'), pl = await person(SA.token, tag, 'plain'), m2 = await person(SA.token, tag, 'muted');

  console.log('--- 1 switch');
  ok(s.auth.user.can_mention_all_chat === false, 'a new account does not have it');
  const bad = await api(pl.auth.token, `/api/users/${s.uid}/chat-mention-all-access`, 'PUT', { can_mention_all_chat: true });
  ok(bad.s === 403, 'an ordinary account cannot grant it (' + bad.s + ')');
  const on = await api(SA.token, `/api/users/${s.uid}/chat-mention-all-access`, 'PUT', { can_mention_all_chat: true });
  ok(on.s === 200 && on.j.can_mention_all_chat === true, 'Module Access can turn it on');
  s.auth = await login(s.email, PASS);
  ok(s.auth.user.can_mention_all_chat === true, 'the account now has it');
  ok(SA.user.can_mention_all_chat === true, 'a Superadmin always may');

  console.log('--- 2 API');
  const grp = (await api(s.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'All Grp ' + tag, memberIds: [pl.uid, m2.uid] })).j.id;
  await api(pl.auth.token, `/api/chat/rooms/${grp}/mute`, 'PUT', { for: 'always' }).catch(() => {});
  const r1 = await send(s, grp, '@all meeting at 3');
  ok(r1.s === 200 && hasAll(r1.j), 'with the switch, "@all" is accepted as a group-wide mention');
  const r2 = await send(s, grp, 'hello @everyone');
  ok(hasAll(r2.j), '"@everyone" too');
  const r3 = await send(pl, grp, '@all urgent!');
  ok(r3.s === 200 && !hasAll(r3.j), 'the same words from an account without the switch are plain text (the message still goes)');
  const r4 = await send(s, grp, 'email me@allbaba.com or #all');
  ok(!hasAll(r4.j), 'a word that merely contains "@all" is not a mention');
  const dm = (await api(s.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [pl.uid] })).j.id;
  const r5 = await send(s, dm, '@all hi');
  ok(!hasAll(r5.j), 'never in a one-to-one chat');
  const fw = await api(s.auth.token, `/api/chat/messages/${r1.j.id}/forward`, 'POST', { roomIds: [dm] });
  const fwd = (await api(s.auth.token, `/api/chat/rooms/${dm}/messages?limit=5`)).j.find((m) => m.is_forwarded);
  ok(fw.s === 200 && fwd && !hasAll(fwd), 'a forwarded "@all" does not ping again');
  let pings = 2; for (let i = 0; i < 10; i++) { const r = await send(s, grp, '@all again ' + i); if (hasAll(r.j)) pings++; }
  ok(pings === 10, 'at most 10 accepted pings an hour (' + pings + ' of 12)');
  console.log('--- 4 UI');
  sql(`UPDATE users SET role='user' WHERE id=${s.uid}`);
  const bro = await chromium.launch();
  const open = async (who, roomTitle) => {
    const ctx = await bro.newContext({ viewport: { width: 1280, height: 800 } });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [who.auth.token, who.auth.user]);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(String(e)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + '/chat'); await p.waitForTimeout(2500);
    await p.getByText(roomTitle, { exact: false }).first().click(); await p.waitForTimeout(1800);
    return { ctx, p };
  };
  const S = await open(s, 'All Grp ' + tag), P = await open(pl, 'All Grp ' + tag);
  await S.p.getByPlaceholder(/Type a message/).fill('@'); await S.p.waitForTimeout(500);
  ok(await S.p.getByTestId('mention-all-option').count() === 1, 'the switch account is offered "@all — notify everyone" after typing @');
  await S.p.getByTestId('mention-all-option').click();
  ok((await S.p.getByPlaceholder(/Type a message/).inputValue()).startsWith('@all '), 'choosing it writes "@all "');
  await S.p.getByPlaceholder(/Type a message/).fill('@zz'); await S.p.waitForTimeout(400);
  ok(await S.p.getByTestId('mention-all-option').count() === 0, 'not offered when what is typed does not start like "all" / "everyone"');
  await P.p.getByPlaceholder(/Type a message/).fill('@'); await P.p.waitForTimeout(500);
  ok(await P.p.getByTestId('mention-all-option').count() === 0, 'an account without the switch is not offered it');
  const spanColour = async (p, text) => p.evaluate((t) => { const el = [...document.querySelectorAll('.chat-thread span')].find((e) => e.textContent.trim() === t); return el ? el.className : ''; }, '@all');
  await P.p.reload(); await P.p.waitForTimeout(2500); await P.p.getByText('All Grp ' + tag).first().click(); await P.p.waitForTimeout(1800);
  const cls = await P.p.evaluate(() => [...document.querySelectorAll('.chat-thread p')].map((e) => ({ t: e.textContent, spans: [...e.querySelectorAll('span')].map((x) => x.className) })));
  const accepted = cls.find((x) => /meeting at 3/.test(x.t)); const plain = cls.find((x) => /urgent!/.test(x.t));
  ok(accepted && accepted.spans.some((c) => /amber/.test(c)), 'an accepted @all is highlighted for the readers');
  ok(plain && !plain.spans.some((c) => /amber/.test(c)), 'a plain "@all" typed by someone without the switch is not highlighted');
  await P.p.screenshot({ path: `${OUT}/chat-mention-all.png` });
  ok(S.p.errs.length + P.p.errs.length === 0, 'no page errors ' + JSON.stringify([...S.p.errs, ...P.p.errs].slice(0, 2)));
  await bro.close();
  console.log(JSON.stringify({ grp, sender: s.uid, plain: pl.uid, muted: m2.uid }));
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
