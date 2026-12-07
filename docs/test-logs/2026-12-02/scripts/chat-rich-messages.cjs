// Chat 2.3: polls, location and contact cards — each behind its own Module Access switch.
//   1 switches  without a switch the server says 403 (poll / location / contact); Module Access turns each on
//   2 poll      rules (2-10 different options, a question), voting by anyone in the chat (no switch), single vs
//               multiple answer, who voted, close (maker or admin only), a retry with the same id makes one poll
//   3 location  bad coordinates refused; stored as a card with the label as its content
//   4 contact   read from the employee record by the server (the phone really is the record's), unknown person 404
//   5 forward   a poll / location / contact can't be forwarded
//   6 UI        the 📎 menu lists only what the account may; a poll made in the browser is voted from another
//               browser and the count changes live; a location card; a contact card picked by typing a name
// Dev server on :3200.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Rich#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const req = (tok, path, method = 'GET', body) => fetch(B + path, { method, headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined });
const api = (tok, path, method, body) => req(tok, path, method, body).then((r) => r.json().catch(() => ({})));
async function person(SA, tag, kind) {
  const email = `rch.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await api(SA, '/api/employees', 'POST', { name: `Rch ${kind} ${tag}`, designation: 'Site Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS });
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, empId: e.id, email, name: `Rch ${kind} ${tag}`, auth: await login(email, PASS) };
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
(async () => {
  const SA = (await login('admin@credence.test', 'ProbePass123'));
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA.token, tag, 'a'); const bb = await person(SA.token, tag, 'b'); const cc = await person(SA.token, tag, 'c');
  const room = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [bb.uid] })).id;
  const other = (await api(bb.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [cc.uid] })).id;
  const send = (tok, body, rm = room) => req(tok, `/api/chat/rooms/${rm}/messages`, 'POST', body);
  const poll = (q, options, multi = false, extra = {}) => ({ messageType: 'poll', poll: { question: q, options, multi }, ...extra });

  console.log('--- 1 switches');
  for (const [kind, body] of [['poll', poll('Lunch?', ['Rice', 'Roti'])], ['location', { messageType: 'location', location: { lat: 23.8, lng: 90.4 } }], ['contact', { messageType: 'contact', contactUserId: cc.uid }]]) {
    const r = await send(a.auth.token, body);
    const j = await r.json();
    ok(r.status === 403 && j.code === `${kind.toUpperCase()}_NOT_ALLOWED`, `${kind}: 403 without the switch`);
  }
  ok(a.auth.user.can_send_chat_poll === false && a.auth.user.can_send_chat_location === false && a.auth.user.can_send_chat_contact === false, 'a new account has none of the three');
  for (const ep of ['chat-poll-access:can_send_chat_poll', 'chat-location-access:can_send_chat_location', 'chat-contact-access:can_send_chat_contact']) {
    const [path, key] = ep.split(':');
    const r = await fetch(B + `/api/users/${a.uid}/${path}`, { method: 'PUT', headers: { ...J, authorization: 'Bearer ' + SA.token }, body: JSON.stringify({ [key]: true }) });
    ok(r.status === 200, `Module Access turns on ${key}`);
  }
  const a2 = await login(a.email, PASS);
  ok(a2.user.can_send_chat_poll && a2.user.can_send_chat_location && a2.user.can_send_chat_contact, 'the account now has all three');
  const T = a2.token;

  console.log('--- 2 poll');
  ok((await send(T, poll('', ['A', 'B']))).status === 400, 'no question: 400');
  ok((await send(T, poll('Q', ['Only one']))).status === 400, 'one option: 400');
  ok((await send(T, poll('Q', ['Same', 'same']))).status === 400, 'two options that are the same: 400');
  ok((await send(T, poll('Q', Array.from({ length: 11 }, (_, i) => 'o' + i)))).status === 400, 'eleven options: 400');
  const cid = 'poll-' + tag;
  const p1 = await (await send(T, poll('Where to eat?', ['Rice', 'Roti', 'Noodles'], false, { clientId: cid }))).json();
  const p1b = await (await send(T, poll('Where to eat?', ['Rice', 'Roti', 'Noodles'], false, { clientId: cid }))).json();
  ok(p1.message_type === 'poll' && p1.content === 'Where to eat?' && p1.poll.options.length === 3 && p1.poll.voters === 0, 'a poll is stored with its options, no votes');
  ok(p1b.id === p1.id && Number(sql(`SELECT COUNT(*) FROM chat_poll_options WHERE message_id=${p1.id}`)) === 3, 'the same id again: one poll, options not doubled');
  const [o1, o2] = p1.poll.options.map((o) => o.id);
  let v = await api(bb.auth.token, `/api/chat/polls/${p1.id}/vote`, 'POST', { optionIds: [o1] });
  ok(v.options.find((o) => o.id === o1).votes === 1 && v.options.find((o) => o.id === o1).mine === true && v.voters === 1, 'B (no switch) can vote');
  ok((await req(bb.auth.token, `/api/chat/polls/${p1.id}/vote`, 'POST', { optionIds: [o1, o2] })).status === 400, 'single answer: two picks refused');
  v = await api(bb.auth.token, `/api/chat/polls/${p1.id}/vote`, 'POST', { optionIds: [o2] });
  ok(v.options.find((o) => o.id === o1).votes === 0 && v.options.find((o) => o.id === o2).votes === 1, 'a changed vote moves, it does not add');
  ok((await req(cc.auth.token, `/api/chat/polls/${p1.id}/vote`, 'POST', { optionIds: [o1] })).status === 404, 'someone outside the chat cannot vote');
  ok((await req(bb.auth.token, `/api/chat/polls/${p1.id}/vote`, 'POST', { optionIds: [999999] })).status === 400, 'an option from nowhere: 400');
  const voters = await api(T, `/api/chat/polls/${p1.id}/voters`);
  ok(voters.length === 1 && voters[0].name === bb.name && voters[0].option_id === o2, 'who voted what is listed');
  const mp = await (await send(T, poll('Pick days', ['Sun', 'Mon', 'Tue'], true))).json();
  v = await api(bb.auth.token, `/api/chat/polls/${mp.id}/vote`, 'POST', { optionIds: mp.poll.options.slice(0, 2).map((o) => o.id) });
  ok(v.multi && v.options.filter((o) => o.mine).length === 2, 'multiple answers: two picks kept');
  ok((await req(bb.auth.token, `/api/chat/polls/${p1.id}/close`, 'POST')).status === 403, 'a member who did not make it cannot close it');
  v = await api(T, `/api/chat/polls/${p1.id}/close`, 'POST');
  ok(v.closed === true, 'the maker closes it');
  ok((await req(bb.auth.token, `/api/chat/polls/${p1.id}/vote`, 'POST', { optionIds: [o1] })).status === 400, 'a closed poll takes no votes');
  const list = await api(bb.auth.token, `/api/chat/rooms/${room}/messages?limit=50`);
  const inList = list.find((m) => m.id === p1.id);
  ok(inList?.poll?.closed && inList.poll.options.find((o) => o.id === o2).mine === true, 'the message list carries the poll, with B\'s own pick');

  console.log('--- 3 location');
  ok((await send(T, { messageType: 'location', location: { lat: 91, lng: 0 } })).status === 400, 'latitude 91: 400');
  ok((await send(T, { messageType: 'location', location: { lat: 'x', lng: 0 } })).status === 400, 'not a number: 400');
  const loc = await (await send(T, { messageType: 'location', location: { lat: 23.8103456789, lng: 90.4125, accuracy: 12.4 } })).json();
  const lp = JSON.parse(loc.payload);
  ok(loc.message_type === 'location' && loc.content === '📍 Location' && lp.lat === 23.810346 && lp.accuracy === 12, 'a location is stored (rounded) with a readable label');

  console.log('--- 4 contact');
  sql(`UPDATE all_employees SET phone='01711-223344' WHERE id=${cc.empId}`);
  ok((await send(T, { messageType: 'contact', contactUserId: 99999999 })).status === 404, 'unknown person: 404');
  const ct = await (await send(T, { messageType: 'contact', contactUserId: cc.uid, phone: '000', name: 'forged' })).json();
  const cp = JSON.parse(ct.payload);
  ok(cp.name === cc.name && cp.phone === '01711-223344' && cp.designation === 'Site Engineer' && cp.userId === cc.uid, 'the details come from the employee record, not from the request');
  ok(ct.content === `👤 ${cc.name}`, 'the content is a readable label (search finds it)');

  console.log('--- 5 forward');
  for (const m of [p1, loc, ct]) {
    const r = await req(T, `/api/chat/messages/${m.id}/forward`, 'POST', { roomIds: [room] });
    ok(r.status === 400, `a ${m.message_type} can't be forwarded`);
  }

  console.log('--- 6 UI');
  const b = await chromium.launch();
  const mk = async (auth, opts = {}) => {
    const ctx = await b.newContext({ viewport: { width: 1280, height: 800 }, ...opts });
    await ctx.route('https://tile.openstreetmap.org/**', (r) => r.fulfill({ contentType: 'image/png', body: PNG }));
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [auth.token, auth.user]);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (x) => p.errs.push(String(x)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + '/chat'); await p.waitForTimeout(3000);
    return { ctx, p };
  };
  const A = await mk(a2, { geolocation: { latitude: 23.7806, longitude: 90.4193, accuracy: 15 }, permissions: ['geolocation'] });
  await A.p.getByText(bb.name).first().click(); await A.p.waitForTimeout(2000);
  const Bb = await mk(bb.auth);
  await Bb.p.getByText(a.name).first().click(); await Bb.p.waitForTimeout(2000);
  // B has none of the switches: the paperclip opens the file picker straight away
  const chooser = Bb.p.waitForEvent('filechooser', { timeout: 5000 }).then(() => true).catch(() => false);
  await Bb.p.getByRole('button', { name: 'Attach' }).click();
  ok(await chooser, 'an account without the switches: the paperclip goes straight to the file picker');
  ok(await Bb.p.getByTestId('attach-menu').count() === 0, '…no menu');
  // A has all three
  await A.p.getByRole('button', { name: 'Attach' }).click(); await A.p.waitForTimeout(300);
  ok(await A.p.getByTestId('attach-files').count() === 1 && await A.p.getByTestId('attach-poll').count() === 1 && await A.p.getByTestId('attach-location').count() === 1 && await A.p.getByTestId('attach-contact').count() === 1, 'the 📎 menu lists Photos & files, Poll, Location, Contact');
  await A.p.screenshot({ path: `${OUT}/chat-attach-menu.png` });
  // poll
  await A.p.getByTestId('attach-poll').click(); await A.p.waitForTimeout(400);
  await A.p.getByLabel('Question').fill('Friday meeting time?');
  await A.p.getByLabel('Option 1').fill('10 am'); await A.p.getByLabel('Option 2').fill('3 pm');
  await A.p.getByRole('button', { name: 'Add option' }).click(); await A.p.getByRole('textbox', { name: 'Option 3' }).fill('Cancel it');
  await A.p.screenshot({ path: `${OUT}/chat-poll-composer.png` });
  await A.p.getByTestId('poll-send').click(); await A.p.waitForTimeout(2500);
  const pollA = A.p.getByTestId('chat-poll').last();
  ok(await pollA.getByTestId('poll-option').count() === 3, 'the poll shows with 3 options');
  await Bb.p.waitForTimeout(1500);
  const pollB = Bb.p.getByTestId('chat-poll').last();
  ok(await pollB.count() === 1, 'it arrives in the other browser live');
  await pollB.getByTestId('poll-option').nth(1).click(); await Bb.p.waitForTimeout(1500);
  ok((await pollB.getByTestId('poll-count').nth(1).innerText()) === '1', 'B votes: B sees its vote counted');
  await A.p.waitForTimeout(1500);
  ok((await pollA.getByTestId('poll-count').nth(1).innerText()) === '1', 'A sees the count change without reloading');
  await A.p.screenshot({ path: `${OUT}/chat-poll-bubble.png` });
  await pollA.getByRole('button', { name: 'View votes' }).click(); await A.p.waitForTimeout(600);
  ok(/3 pm/.test(await A.p.getByTestId('poll-voters').innerText()) && new RegExp(bb.name).test(await A.p.getByTestId('poll-voters').innerText()), 'View votes lists who picked what');
  await A.p.keyboard.press('Escape'); await A.p.mouse.click(5, 5).catch(() => {}); await A.p.waitForTimeout(300);
  if (await A.p.getByTestId('poll-voters').count()) await A.p.getByRole('button', { name: /close|×/i }).first().click().catch(() => {});
  await A.p.waitForTimeout(300);
  await pollA.getByRole('button', { name: 'Close poll' }).click({ force: true }); await A.p.waitForTimeout(1500);
  await Bb.p.waitForTimeout(1500);
  ok(/Poll closed/.test(await pollB.innerText()), 'closing shows "Poll closed" for B too, live');
  ok(await pollB.getByRole('button', { name: 'Close poll' }).count() === 0, 'B has no Close poll button');
  // location
  await A.p.getByRole('button', { name: 'Attach' }).click(); await A.p.getByTestId('attach-location').click(); await A.p.waitForTimeout(2500);
  ok(/23\.7806/.test(await A.p.getByTestId('location-fix').innerText()), 'the location popup shows where the browser says it is');
  await A.p.screenshot({ path: `${OUT}/chat-location-composer.png` });
  await A.p.getByTestId('location-send').click(); await A.p.waitForTimeout(2500);
  const card = A.p.getByTestId('chat-location').last();
  ok(await card.count() === 1 && /openstreetmap\.org\/\?mlat=23\.7806/.test(await card.getAttribute('href')), 'a location card with an Open map link');
  ok(await card.locator('img').count() >= 1, '…and a small map made of tiles');
  await Bb.p.waitForTimeout(1500);
  ok(await Bb.p.getByTestId('chat-location').count() === 2, 'it reaches B live (next to the one sent through the API earlier)');
  // contact
  await A.p.getByRole('button', { name: 'Attach' }).click(); await A.p.getByTestId('attach-contact').click(); await A.p.waitForTimeout(500);
  await A.p.getByLabel('Colleague').first().click(); await A.p.keyboard.type(cc.name.slice(0, 9)); await A.p.waitForTimeout(500);
  await A.p.getByRole('option', { name: new RegExp(cc.name) }).first().click().catch(async () => { await A.p.getByText(cc.name, { exact: false }).last().click(); });
  await A.p.waitForTimeout(300);
  await A.p.screenshot({ path: `${OUT}/chat-contact-composer.png` });
  await A.p.getByTestId('contact-send').click(); await A.p.waitForTimeout(2500);
  const cardC = A.p.getByTestId('chat-contact').last();
  ok(await cardC.count() === 1 && (await cardC.innerText()).includes(cc.name) && (await cardC.innerText()).includes('01711-223344') && (await cardC.innerText()).includes('Site Engineer'), 'a contact card with name, designation, phone');
  await A.p.screenshot({ path: `${OUT}/chat-contact-card.png` });
  ok(await Bb.p.getByTestId('chat-contact').count() === 2, 'it reaches B live (next to the one sent through the API earlier)');
  ok(A.p.errs.length === 0 && Bb.p.errs.length === 0, 'no page errors ' + JSON.stringify([...A.p.errs, ...Bb.p.errs].slice(0, 2)));
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
