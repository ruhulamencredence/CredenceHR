// Chat R2-B6a: Transcribe a voice message (Module Access -> Chat: transcribe voice messages, off by default).
// The AI service is a local stub (GOOGLE_GEMINI_BASE_URL); start the dev server with /tmp/claude-0/up-gemini.sh.
//   1 switch   403 TRANSCRIBE_NOT_ALLOWED without it / ordinary account cannot grant / Superadmin always / nothing reached the AI service
//   2 rules    members only; text messages refused; unsent / "deleted for me" refused; disappearing and legal-hold chats 409 and nothing sent;
//              over 4 MB refused; rate limit
//   3 privacy  what reaches the AI service is that one audio file (byte-identical) + the fixed instruction: no names, no other messages
//   4 result   the text comes back; a service that is down says so
//   5 UI       Transcribe is in a voice message's menu only with the switch (and not on text); the text shows under the voice note and can be hidden
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const VOICE = process.env.VOICE || '/tmp/claude-0/vid/voice.webm';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Tc#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method, body) => fetch(B + path, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, kind) {
  const email = `tc.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Tc ${kind} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name: `Tc ${kind} ${tag}`, auth: await login(email, PASS) };
}
let seen = []; let down = false;
const stub = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => (body += c));
  req.on('end', () => {
    seen.push(body);
    if (down) { res.writeHead(500, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { code: 500, message: 'down', status: 'INTERNAL' } })); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'আমি আজ রিপোর্ট পাঠিয়ে দেব' }] }, finishReason: 'STOP' }] }));
  });
});
(async () => {
  await new Promise((r) => stub.listen(4599, '127.0.0.1', r));
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA.token, tag, 'reader'), bp = await person(SA.token, tag, 'speaker'), out = await person(SA.token, tag, 'outsider'), rl = await person(SA.token, tag, 'rl');
  const room = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [bp.uid] })).j.id;
  const voice = fs.readFileSync(VOICE);
  const sendVoice = (tok, rm) => fetch(B + `/api/chat/rooms/${rm || room}/messages?${new URLSearchParams({ messageType: 'audio', filename: 'voice-message.webm', mimetype: 'audio/webm;codecs=opus' })}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', authorization: 'Bearer ' + tok }, body: voice }).then((r) => r.json());
  const v1 = await sendVoice(bp.auth.token), v2 = await sendVoice(bp.auth.token), v3 = await sendVoice(bp.auth.token);
  const txt = (await api(bp.auth.token, `/api/chat/rooms/${room}/messages`, 'POST', { content: 'a text message with a secret', messageType: 'text' })).j;
  const tr = (tok, id) => api(tok, `/api/chat/messages/${id}/transcribe`, 'POST', {});

  console.log('--- 1 switch');
  let r = await tr(a.auth.token, v1.id);
  ok(r.s === 403 && r.j.code === 'TRANSCRIBE_NOT_ALLOWED', '403 TRANSCRIBE_NOT_ALLOWED without the switch');
  ok(a.auth.user.can_transcribe_chat === false, 'a new account does not have it');
  ok((await api(bp.auth.token, `/api/users/${a.uid}/chat-transcribe-access`, 'PUT', { can_transcribe_chat: true })).s === 403, 'an ordinary account cannot grant it');
  ok(SA.user.can_transcribe_chat === true, 'a Superadmin always has it');
  ok((await api(SA.token, `/api/users/${a.uid}/chat-transcribe-access`, 'PUT', { can_transcribe_chat: true })).s === 200, 'Module Access turns it on');
  a.auth = await login(a.email, PASS); const T = a.auth.token;
  ok(seen.length === 0, 'nothing reached the AI service before that');

  console.log('--- 2 rules');
  await api(SA.token, `/api/users/${out.uid}/chat-transcribe-access`, 'PUT', { can_transcribe_chat: true }); out.auth = await login(out.email, PASS);
  ok((await tr(out.auth.token, v1.id)).s === 404, 'a non-member gets 404');
  ok((await tr(T, txt.id)).s === 400, 'a text message is refused (400)');
  sql(`INSERT IGNORE INTO chat_message_hidden (message_id, user_id) VALUES (${v2.id}, ${a.uid})`);
  ok((await tr(T, v2.id)).s === 404, 'one the reader deleted for themselves is refused');
  sql(`UPDATE chat_messages SET unsent_at=NOW() WHERE id=${v3.id}`);
  ok((await tr(T, v3.id)).s === 404, 'an unsent one is refused');
  const dis = (await api(bp.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Tc Dis ' + tag, memberIds: [a.uid] })).j.id;
  const vd = await sendVoice(bp.auth.token, dis); sql(`UPDATE chat_rooms SET disappear_seconds=86400 WHERE id=${dis}`);
  r = await tr(T, vd.id); ok(r.s === 409 && r.j.code === 'TRANSCRIBE_EXCLUDED', 'a disappearing chat is refused');
  const held = (await api(bp.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Tc Hold ' + tag, memberIds: [a.uid] })).j.id;
  const vh = await sendVoice(bp.auth.token, held); sql(`INSERT INTO chat_legal_holds (room_id, reason, placed_by) VALUES (${held}, 'test', ${SA.user.id})`);
  r = await tr(T, vh.id); ok(r.s === 409 && r.j.code === 'TRANSCRIBE_EXCLUDED', 'a chat under a legal hold is refused');
  ok(seen.length === 0, 'none of these reached the AI service');
  const big = (await api(bp.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Tc Big ' + tag, memberIds: [a.uid] })).j.id;
  const vb = await sendVoice(bp.auth.token, big);
  const bigPath = sql(`SELECT attachment_path FROM chat_messages WHERE id=${vb.id}`);
  const full = '/home/user/CredenceHR/uploads/chat/' + bigPath.replace(/^([a-z]+)\//, '$1/');
  fs.appendFileSync(full, Buffer.alloc(4 * 1024 * 1024 + 10));
  ok((await tr(T, vb.id)).s === 413, 'a recording over 4 MB is refused (413)');
  ok(seen.length === 0, 'and not sent');

  console.log('--- 3 privacy + 4 result');
  r = await tr(T, v1.id);
  ok(r.s === 200 && /রিপোর্ট/.test(r.j.text), 'the text comes back: ' + JSON.stringify(r.j.text));
  ok(seen.length === 1, 'exactly one call to the AI service');
  const body = JSON.parse(seen[0]);
  const parts = body.contents[0].parts;
  const inline = parts.find((p) => p.inlineData || p.inline_data);
  const data = (inline.inlineData || inline.inline_data).data;
  ok(Buffer.from(data, 'base64').equals(voice), 'what was sent is that one audio file, byte-identical');
  ok(((inline.inlineData || inline.inline_data).mimeType || (inline.inline_data || {}).mime_type) === 'audio/webm', 'mime type without the codecs part: audio/webm');
  const sent = JSON.stringify(parts.filter((p) => p.text));
  ok(!/secret/.test(sent) && !new RegExp(`Tc (reader|speaker) ${tag}`).test(sent) && !sent.includes('@credence.test'), 'no names, emails or other messages with it');
  down = true; r = await tr(T, v1.id); ok(r.s >= 500 && !!r.j.error, 'a service that is down gives an error (' + r.s + ')'); down = false;
  await api(SA.token, `/api/users/${rl.uid}/chat-transcribe-access`, 'PUT', { can_transcribe_chat: true }); rl.auth = await login(rl.email, PASS);
  const rlRoom = (await api(bp.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Tc Rl ' + tag, memberIds: [rl.uid] })).j.id;
  const vr = await sendVoice(bp.auth.token, rlRoom);
  let last = 0; for (let i = 0; i < 11; i++) last = (await tr(rl.auth.token, vr.id)).s;
  ok(last === 429, 'rate limit (8 a minute) answers 429');

  console.log('--- 5 UI (waiting for the rate-limit minute to pass)');
  await new Promise((r) => setTimeout(r, 61000));
  const room2 = (await api(bp.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Tc Ui ' + tag, memberIds: [a.uid, out.uid] })).j.id;
  const vu = await sendVoice(bp.auth.token, room2);
  await api(bp.auth.token, `/api/chat/rooms/${room2}/messages`, 'POST', { content: 'plain words', messageType: 'text' });
  const bro = await chromium.launch();
  const open = async (who) => {
    const ctx = await bro.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [who.auth.token, who.auth.user]);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (er) => p.errs.push(String(er)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + '/chat'); await p.waitForTimeout(3000);
    await p.getByText('Tc Ui ' + tag).first().click(); await p.waitForTimeout(2500);
    return p;
  };
  const A = await open(a);
  const voiceRow = A.locator(`[data-msg-id="${vu.id}"]`);
  await voiceRow.getByTestId('chat-voice').click({ button: 'right' }); await A.waitForTimeout(600);
  ok(await A.getByRole('button', { name: 'Transcribe' }).count() === 1, 'with the switch: the voice message menu has Transcribe');
  await A.mouse.click(4, 4); await A.waitForTimeout(300);
  await A.getByText('plain words').first().click({ button: 'right' }); await A.waitForTimeout(600);
  ok(await A.getByRole('button', { name: 'Transcribe' }).count() === 0, 'a text message has no Transcribe');
  await A.mouse.click(4, 4); await A.waitForTimeout(300);
  await voiceRow.getByTestId('chat-voice').click({ button: 'right' }); await A.waitForTimeout(500);
  seen = []; await A.getByRole('button', { name: 'Transcribe' }).click(); await A.waitForTimeout(2000);
  ok(/রিপোর্ট/.test(await A.getByTestId('chat-transcript').innerText()), 'the text shows under the voice note');
  await A.screenshot({ path: OUT + '/chat-transcribe.png' });
  await A.getByTestId('chat-transcript').getByRole('button', { name: 'Hide' }).click(); await A.waitForTimeout(300);
  ok(await A.getByTestId('chat-transcript').count() === 0, 'Hide removes it');
  ok(A.errs.length === 0, 'no page errors');
  const O = await bro.newContext({ viewport: { width: 1280, height: 900 } });
  const o2 = await login(bp.email, PASS); // the speaker has no switch
  const Pn = await (async () => { const ctx = O; await ctx.addInitScript(([t, u]) => { localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u)); for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9)); localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9)); try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {} }, [o2.token, o2.user]); const p = await ctx.newPage(); await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); }); await p.goto(B + '/chat'); await p.waitForTimeout(3000); await p.getByText('Tc Ui ' + tag).first().click(); await p.waitForTimeout(2500); return p; })();
  await Pn.locator(`[data-msg-id="${vu.id}"]`).getByTestId('chat-voice').click({ button: 'right' }); await Pn.waitForTimeout(600);
  ok(await Pn.getByRole('button', { name: 'Transcribe' }).count() === 0, 'without the switch: no Transcribe in the menu');
  await bro.close(); stub.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
