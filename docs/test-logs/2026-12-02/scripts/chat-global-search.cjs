// Chat 1.4: search across every chat from the list's search box.
//   1 API    messages / files / links each find their own; Bangla works; only chats the
//            account is in; "delete for me", unsent and system notes are left out; 1 letter finds nothing
//   2 UI     typing in "Search chats…" lists hits with the chat's name and the match marked;
//            the chips switch Messages / Files / Links; tapping a hit opens that chat and
//            brings the message into view (it flashes)
// Dev server on :3200.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Srch#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method = 'GET', body) => fetch(B + path, { method, headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json().catch(() => ({})));
async function person(SA, tag, kind) {
  const email = `srch.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await api(SA, '/api/employees', 'POST', { name: `Srch ${kind} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS });
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, name: `Srch ${kind} ${tag}`, auth: await login(email, PASS) };
}
(async () => {
  const SA = (await login('admin@credence.test', 'ProbePass123')).token;
  const tag = Date.now().toString(36).slice(-5);
  const word = 'zq' + tag; // a word nothing else contains
  const a = await person(SA, tag, 'a'); const bp = await person(SA, tag, 'b'); const cp = await person(SA, tag, 'c');
  const T = a.auth.token;
  const rb = (await api(T, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [bp.uid] })).id;
  const grp = (await api(T, '/api/chat/rooms', 'POST', { type: 'group', title: 'Site Team ' + tag, memberIds: [bp.uid] })).id;
  const other = (await api(bp.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [cp.uid] })).id; // A is not in it
  const send = (tok, room, content, extra = {}) => api(tok, `/api/chat/rooms/${room}/messages`, 'POST', { content, messageType: 'text', ...extra });
  const m1 = await send(T, rb, `the ${word} invoice is approved`);
  const m2 = await send(bp.auth.token, grp, `please check ${word} before Friday`);
  const link = await send(T, grp, `see https://example.com/${word}/report for details`);
  const bn = await send(T, rb, 'আজকের বিল জমা দিতে হবে ' + word);
  const file = await fetch(B + `/api/chat/rooms/${rb}/messages?${new URLSearchParams({ messageType: 'file', filename: `${word}_sheet.pdf`, mimetype: 'application/pdf' })}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', authorization: 'Bearer ' + T }, body: Buffer.from('%PDF-1.4') }).then((r) => r.json());
  await send(bp.auth.token, other, `secret ${word} between B and C`);
  const mine = await send(T, rb, `${word} deleted for me`);
  const unsent = await send(T, rb, `${word} will be unsent`);
  await api(T, '/api/chat/messages/hide', 'POST', { messageIds: [mine.id] });
  await api(T, `/api/chat/messages/${unsent.id}/unsend`, 'POST');
  const sys = sql(`SELECT COUNT(*) FROM chat_messages WHERE room_id=${grp} AND message_type='system'`);

  console.log('--- 1 API');
  const S = (q, kind) => api(T, `/api/chat/search?q=${encodeURIComponent(q)}${kind ? '&kind=' + kind : ''}`);
  let r = await S(word);
  const ids = r.map((x) => x.id);
  ok(ids.includes(m1.id) && ids.includes(m2.id) && ids.includes(link.id) && ids.includes(bn.id), 'messages: finds them in the one-to-one chat and in the group');
  ok(r.find((x) => x.id === m1.id)?.room_name === bp.name, "a one-to-one chat result carries the other person's name");
  ok(r.find((x) => x.id === m2.id)?.room_name === 'Site Team ' + tag, 'a group result carries the group name');
  ok(ids.includes(file.id), 'a file is found by its name in Messages too');
  ok(!r.some((x) => /secret/.test(x.content || '')), "a chat the account is not in is never searched");
  ok(!ids.includes(mine.id), '"Delete for me" messages are left out');
  ok(!ids.includes(unsent.id), 'unsent messages are left out');
  ok(!r.some((x) => x.message_type === 'system'), 'system notes are left out (' + sys + ' in the group)');
  r = await S(word, 'files');
  ok(r.length === 1 && r[0].id === file.id, 'Files: only the attachment');
  r = await S(word, 'links');
  ok(r.length === 1 && r[0].id === link.id, 'Links: only the message with a link');
  r = await S('বিল');
  ok(r.some((x) => x.id === bn.id), 'a Bangla word is found');
  r = await S('z');
  ok(Array.isArray(r) && r.length === 0, 'one letter finds nothing');
  r = await S('100%_');
  ok(Array.isArray(r), '% and _ are not wildcards (no error)');
  const outsider = await api(cp.auth.token, `/api/chat/search?q=${encodeURIComponent(word)}`);
  ok(outsider.length === 1 && /secret/.test(outsider[0].content), 'another account sees only its own chat (' + outsider.length + ' hit)');
  const noAuth = await fetch(B + `/api/chat/search?q=${word}`);
  ok(noAuth.status === 401, 'no sign-in: 401');

  console.log('--- 2 UI');
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(([t, u]) => {
    localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
    for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
    localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
    try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
  }, [T, a.auth.user]);
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (x) => errs.push(String(x)));
  await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
  await p.goto(B + '/chat'); await p.waitForTimeout(3000);
  const search = p.getByPlaceholder('Search chats...');
  await search.fill(word); await p.waitForTimeout(1500);
  const hits = p.getByTestId('chat-global-hit');
  ok(await hits.count() >= 4, `hits are listed under the chats (${await hits.count()})`);
  ok(await p.locator('mark', { hasText: word }).count() >= 4, 'the match is marked in each');
  ok(await p.getByTestId('chat-global-search').getByText('Site Team ' + tag).count() >= 1, "each hit names its chat");
  await p.screenshot({ path: `${OUT}/chat-global-search.png` });
  await p.getByRole('button', { name: 'Files', exact: true }).click(); await p.waitForTimeout(1200);
  ok(await hits.count() === 1 && /_sheet\.pdf/.test(await hits.first().innerText()), 'Files chip: the attachment only');
  await p.getByRole('button', { name: 'Links', exact: true }).click(); await p.waitForTimeout(1200);
  ok(await hits.count() === 1 && /example\.com/.test(await hits.first().innerText()), 'Links chip: the link only');
  await p.getByRole('button', { name: 'Messages', exact: true }).click(); await p.waitForTimeout(1200);
  await p.getByTestId('chat-global-hit').filter({ hasText: 'before Friday' }).click(); await p.waitForTimeout(2200);
  ok(await search.inputValue() === '', 'tapping a hit clears the search');
  const bubble = p.locator('[data-msg-id="' + m2.id + '"]');
  ok(await bubble.count() === 1, 'the group opened with that message in view');
  const header = await p.locator('body').innerText();
  ok(header.includes('Site Team ' + tag), 'the group is the open chat');
  await p.screenshot({ path: `${OUT}/chat-global-search-opened.png` });
  await search.fill('qq' + tag + 'nothing'); await p.waitForTimeout(1500);
  ok(await p.getByText('Nothing found.').count() === 1, 'no match anywhere: "Nothing found."');
  ok(errs.length === 0, 'no page errors ' + JSON.stringify(errs.slice(0, 2)));
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
