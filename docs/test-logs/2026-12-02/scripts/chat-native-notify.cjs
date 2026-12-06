// Chat B5b: Android chat notifications with Reply / Mark read, one per chat, a sound per chat.
//   1 register  POST /api/chat/push-token {native:true} marks the phone (chat_push_tokens.native_chat); an older app's
//               registration (no native) marks it 0 again; needs sign-in
//   2 split     (tsx part, chat-native-notify.ts) new app + switch -> app-drawn; no switch / older app -> plain
//   3 buttons   exactly the requests ChatActionReceiver.java makes: Reply = POST messages {content, messageType, clientId}
//               (a repeat with the same clientId is one message), then POST read {messageId}; Mark read = POST read;
//               a non-member / "only admins can send" group is refused as for any message; no sign-in -> 401
//   4 UI        the page loads without the native plugin (web): no "Notification sound" row, nothing breaks
// Dev server on :3200. The phone part (the notification itself, the buttons, the sound page) needs a real phone:
// docs/plans/chat-real-phone-checklist.md.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const path = require('path');
const B = process.env.BASE || 'http://localhost:3200';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Nn#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, p, method, body) => fetch(B + p, { method: method || 'GET', headers: { ...J, ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, n) {
  const email = `nn.${n}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Nn ${n} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, auth: await login(email, PASS) };
}
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const rich = await person(SA.token, tag, 'rich'), plain = await person(SA.token, tag, 'plain'), old = await person(SA.token, tag, 'old'), snd = await person(SA.token, tag, 'snd'), out = await person(SA.token, tag, 'out');
  sql(`UPDATE users SET can_use_chat_notify_options=1 WHERE id=${rich.uid}`);
  console.log('--- 1 register');
  const tokRich = 'nn-rich-' + tag, tokPlain = 'nn-plain-' + tag, tokOld = 'nn-old-' + tag, tokSnd = 'nn-sender-' + tag;
  ok((await api(rich.auth.token, '/api/chat/push-token', 'POST', { token: tokRich, platform: 'android', native: true })).s === 200, 'a new app registers with native:true');
  await api(plain.auth.token, '/api/chat/push-token', 'POST', { token: tokPlain, platform: 'android', native: true });
  await api(old.auth.token, '/api/chat/push-token', 'POST', { token: tokOld, platform: 'android' });
  await api(snd.auth.token, '/api/chat/push-token', 'POST', { token: tokSnd, platform: 'android', native: true });
  ok(sql(`SELECT native_chat FROM chat_push_tokens WHERE token='${tokRich}'`) === '1', 'native_chat = 1 for the new app');
  ok(sql(`SELECT native_chat FROM chat_push_tokens WHERE token='${tokOld}'`) === '0', 'native_chat = 0 for an older app');
  const tmp = 'nn-flip-' + tag;
  await api(old.auth.token, '/api/chat/push-token', 'POST', { token: tmp, native: true });
  await api(old.auth.token, '/api/chat/push-token', 'POST', { token: tmp });
  ok(sql(`SELECT native_chat FROM chat_push_tokens WHERE token='${tmp}'`) === '0', 'an older app registering the same token again turns it back to plain');
  ok((await api(null, '/api/chat/push-token', 'POST', { token: 'x' + tag, native: true })).s === 401, 'no sign-in: 401');
  ok((await api(old.auth.token, '/api/chat/push-token', 'POST', { token: 'y' + tag, native: 'yes' })).s === 200 && sql(`SELECT native_chat FROM chat_push_tokens WHERE token='y${tag}'`) === '0', 'only a real true counts (native:"yes" -> 0)');
  console.log('--- 2 split (tsx)');
  const grp = (await api(snd.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Nn Grp ' + tag, memberIds: [rich.uid, plain.uid, old.uid] })).j.id;
  try {
    const outp = execSync(`npx tsx ${path.join(__dirname, 'chat-native-notify.ts')} ${grp} ${snd.uid} ${tokRich} ${tokPlain} ${tokOld}`, { cwd: path.join(__dirname, '../../../..'), stdio: ['ignore', 'pipe', 'pipe'] }).toString();
    process.stdout.write(outp.split('\n').map((l) => (l ? '   ' + l : l)).join('\n'));
    ok(/ALL PASS/.test(outp), 'tsx part passed');
  } catch (e) {
    console.log(String(e.stdout || e.message));
    ok(false, 'tsx part passed');
  }
  console.log('--- 3 buttons (the requests ChatActionReceiver sends)');
  const m1 = (await api(snd.auth.token, `/api/chat/rooms/${grp}/messages`, 'POST', { content: 'Delivery at 3?', messageType: 'text', clientId: 'c1' + tag })).j.id;
  const cid = 'n' + tag + 'abcdefghij';
  const r1 = await api(rich.auth.token, `/api/chat/rooms/${grp}/messages`, 'POST', { content: 'Yes, 3 pm', messageType: 'text', clientId: cid });
  const r2 = await api(rich.auth.token, `/api/chat/rooms/${grp}/messages`, 'POST', { content: 'Yes, 3 pm', messageType: 'text', clientId: cid });
  ok(r1.s >= 200 && r1.s < 300 && r1.j.id, 'Reply: sent as a normal message (' + r1.s + ')');
  ok(r2.j.id === r1.j.id && sql(`SELECT COUNT(*) FROM chat_messages WHERE room_id=${grp} AND client_id='${cid}'`) === '1', 'the same reply sent twice (a retry) is one message');
  ok((await api(rich.auth.token, `/api/chat/rooms/${grp}/read`, 'POST', { messageId: m1 })).s === 200, 'Reply then Mark read up to the message replied to');
  ok(Number(sql(`SELECT last_read_message_id FROM chat_room_reads WHERE room_id=${grp} AND user_id=${rich.uid}`) || 0) >= m1, 'read position stored up to that message');
  ok((await api(plain.auth.token, `/api/chat/rooms/${grp}/read`, 'POST', { messageId: m1 })).s === 200, 'Mark read: 200');
  ok((await api(out.auth.token, `/api/chat/rooms/${grp}/messages`, 'POST', { content: 'hi', messageType: 'text', clientId: 'o' + tag })).s === 403, 'a non-member cannot reply into the chat (403)');
  ok((await api(out.auth.token, `/api/chat/rooms/${grp}/read`, 'POST', { messageId: m1 })).s === 403, 'a non-member cannot mark it read (403)');
  ok((await api(null, `/api/chat/rooms/${grp}/messages`, 'POST', { content: 'hi', messageType: 'text' })).s === 401, 'a signed-out phone cannot reply (401)');
  sql(`UPDATE chat_rooms SET send_admins_only=1 WHERE id=${grp}`);
  ok((await api(rich.auth.token, `/api/chat/rooms/${grp}/messages`, 'POST', { content: 'x', messageType: 'text', clientId: 'z' + tag })).s === 403, '"only admins can send": Reply refused as for any message (403)');
  sql(`UPDATE chat_rooms SET send_admins_only=0 WHERE id=${grp}`);
  console.log('--- 4 UI on the web (no native plugin)');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(B + '/');
  await page.evaluate(([t, u]) => { localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u)); localStorage.setItem('chr_boot_intro_played', '1'); }, [rich.auth.token, rich.auth.user]);
  await page.goto(B + '/');
  await page.waitForTimeout(2500);
  const hasRow = await page.evaluate(async (g) => {
    // open chat via the app state is long; check the module directly
    const m = await import('/src/lib/chatNotify.ts');
    return { native: m.hasNativeChatNotify(), info: await m.chatSoundInfo(g), opened: await m.openChatSoundSettings(g, 'x') };
  }, grp).catch((e) => ({ err: String(e) }));
  ok(hasRow.native === false && hasRow.info && hasRow.info.supported === false && hasRow.opened === false, 'on the web the helpers say "not here" and do nothing (' + JSON.stringify(hasRow) + ')');
  ok(errs.length === 0, 'no page errors (' + errs.join(' | ') + ')');
  ok((await page.locator('[data-testid="chat-sound"]').count()) === 0, 'no "Notification sound" row on the web');
  await browser.close();
  sql(`DELETE FROM chat_push_tokens WHERE token LIKE 'nn-%${tag}' OR token IN ('y${tag}')`);
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
