// Chat 2.2: voice messages — waveform player, speed, seeking, one at a time; and hold-to-record.
//   1 player  a waveform of the voice's own shape (quiet first half, loud second), its length,
//             play / pause, 1x -> 1.5x -> 2x (really changes the audio, remembered), jump by tapping
//             the waveform, only one voice plays at a time
//   2 record  quick tap keeps recording (Discard / Send bar, live level bars); hold >= 1 s and release
//             sends; slide left cancels; slide up locks; a hold under a second is dropped
// Browser with a fake microphone. Dev server on :3200; needs /tmp/claude-0/vid/voice.webm (4 s).
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const fs = require('fs');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const VOICE = process.env.VOICE || '/tmp/claude-0/vid/voice.webm';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Voice#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method = 'GET', body) => fetch(B + path, { method, headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json().catch(() => ({})));
async function person(SA, tag, kind) {
  const email = `voc.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await api(SA, '/api/employees', 'POST', { name: `Voc ${kind} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS });
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, name: `Voc ${kind} ${tag}`, auth: await login(email, PASS) };
}
(async () => {
  const SA = (await login('admin@credence.test', 'ProbePass123')).token;
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA, tag, 'a'); const bp = await person(SA, tag, 'b');
  const room = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [bp.uid] })).id;
  const voice = fs.readFileSync(VOICE);
  const sendVoice = (tok) => fetch(B + `/api/chat/rooms/${room}/messages?${new URLSearchParams({ messageType: 'audio', filename: 'voice-message.webm', mimetype: 'audio/webm' })}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', authorization: 'Bearer ' + tok }, body: voice }).then((r) => r.json());
  const v1 = await sendVoice(bp.auth.token); const v2 = await sendVoice(bp.auth.token);
  if (!v1.id || !v2.id) console.log('could not send the test voices', JSON.stringify(v1));
  const audios = () => Number(sql(`SELECT COUNT(*) FROM chat_messages WHERE room_id=${room} AND message_type='audio' AND sender_id=${a.uid}`));

  const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['microphone'] });
  await ctx.addInitScript(([t, u]) => {
    localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
    for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
    localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
    try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
  }, [a.auth.token, a.auth.user]);
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (x) => errs.push(String(x)));
  await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
  await p.goto(B + '/chat'); await p.waitForTimeout(3000);
  await p.getByText(bp.name).first().click(); await p.waitForTimeout(3000);

  console.log('--- 1 player');
  const notes = p.getByTestId('chat-voice');
  ok(await notes.count() === 2, 'two voice bubbles');
  const first = notes.nth(0);
  const bars = await first.getByTestId('chat-voice-bar').evaluateAll((els) => els.map((e) => parseFloat(e.style.height)));
  const avg = (x) => x.reduce((s, v) => s + v, 0) / x.length;
  ok(bars.length === 36, `36 bars (${bars.length})`);
  ok(avg(bars.slice(0, 14)) < avg(bars.slice(22)) * 0.6, `the waveform follows the voice: quiet start ${avg(bars.slice(0, 14)).toFixed(0)}% , loud end ${avg(bars.slice(22)).toFixed(0)}%`);
  ok(/^0:0[34]$/.test((await first.getByTestId('chat-voice-time').innerText()).trim()), 'the length shows (' + (await first.getByTestId('chat-voice-time').innerText()) + ')');
  await p.screenshot({ path: `${OUT}/chat-voice-note.png` });
  const state = (n) => notes.nth(n).locator('audio').evaluate((a) => ({ paused: a.paused, t: a.currentTime, rate: a.playbackRate }));
  await first.getByRole('button', { name: 'Play voice message' }).click(); await p.waitForTimeout(1500);
  let st = await state(0);
  ok(!st.paused && st.t > 0.8, `plays (t=${st.t.toFixed(2)})`);
  ok(await first.getByRole('button', { name: 'Pause voice message' }).count() === 1, 'the button turns into Pause');
  await first.getByTestId('chat-voice-speed').click();
  ok((await first.getByTestId('chat-voice-speed').innerText()) === '1.5x' && (await state(0)).rate === 1.5, 'speed 1.5x really applied');
  await first.getByTestId('chat-voice-speed').click();
  ok((await first.getByTestId('chat-voice-speed').innerText()) === '2x' && (await state(0)).rate === 2, 'speed 2x');
  const t1 = (await state(0)).t; await p.waitForTimeout(500); const t2 = (await state(0)).t;
  ok(t2 - t1 > 0.6, `at 2x it moves faster than real time (${(t2 - t1).toFixed(2)} s in 0.5 s)`);
  await first.getByRole('button', { name: 'Pause voice message' }).click(); await p.waitForTimeout(200);
  ok((await state(0)).paused, 'pause works');
  // jump
  const wave = first.getByTestId('chat-voice-wave'); const box = await wave.boundingBox();
  await p.mouse.click(box.x + box.width * 0.75, box.y + box.height / 2); await p.waitForTimeout(400);
  st = await state(0);
  ok(Math.abs(st.t - 3) < 0.6, `tapping 75% of the waveform jumps to ~3 s (${st.t.toFixed(2)})`);
  // only one at a time + speed remembered
  await first.getByRole('button', { name: 'Play voice message' }).click(); await p.waitForTimeout(400);
  const second = notes.nth(1);
  ok((await second.getByTestId('chat-voice-speed').innerText()) === '2x', 'the other voice starts at the chosen speed too');
  await second.getByRole('button', { name: 'Play voice message' }).click(); await p.waitForTimeout(600);
  ok((await state(0)).paused && !(await state(1)).paused, 'playing the second stops the first');
  await second.getByRole('button', { name: 'Pause voice message' }).click();
  await p.reload(); await p.waitForTimeout(3000);
  await p.getByText(bp.name).first().click(); await p.waitForTimeout(3000);
  ok((await p.getByTestId('chat-voice').first().getByTestId('chat-voice-speed').innerText()) === '2x', 'the speed is remembered after a reload');
  await p.getByTestId('chat-voice').first().getByTestId('chat-voice-speed').click(); // back to 1x

  console.log('--- 2 recording');
  const mic = p.getByTestId('chat-mic');
  const center = async () => { const m = await mic.boundingBox(); return { x: m.x + m.width / 2, y: m.y + m.height / 2 }; };
  // a) quick tap = stays recording
  let c = await center();
  await p.mouse.move(c.x, c.y); await p.mouse.down(); await p.waitForTimeout(120); await p.mouse.up(); await p.waitForTimeout(1500);
  ok(await p.getByTestId('chat-recording').count() === 1, 'a quick tap keeps recording (the Discard / Send bar)');
  ok(await p.getByTestId('chat-rec-level').count() === 1, 'live level bars show while recording');
  await p.screenshot({ path: `${OUT}/chat-voice-recording.png` });
  await p.getByTitle('Send voice message').click(); await p.waitForTimeout(2500);
  ok(audios() === 1, 'Send in the bar sends it (' + audios() + ')');
  // b) hold & release
  c = await center();
  await p.mouse.move(c.x, c.y); await p.mouse.down(); await p.waitForTimeout(1600);
  ok(await p.getByTestId('chat-hold-hint').count() === 1, 'while held, a hint explains slide / lock');
  await p.screenshot({ path: `${OUT}/chat-voice-hold.png` });
  await p.mouse.up(); await p.waitForTimeout(2500);
  ok(audios() === 2, 'holding >= 1 s and releasing sends it (' + audios() + ')');
  ok(await p.getByTestId('chat-recording').count() === 0, 'the recording bar is gone');
  // c) slide left = cancel
  c = await center();
  await p.mouse.move(c.x, c.y); await p.mouse.down(); await p.waitForTimeout(1300);
  await p.mouse.move(c.x - 130, c.y, { steps: 6 }); await p.waitForTimeout(300);
  ok(/Release to cancel/.test(await p.getByTestId('chat-hold-hint').innerText()), 'sliding left says "Release to cancel"');
  await p.mouse.up(); await p.waitForTimeout(1800);
  ok(audios() === 2 && await p.getByTestId('chat-recording').count() === 0, 'cancelled: nothing sent');
  // d) too short
  c = await center();
  await p.mouse.move(c.x, c.y); await p.mouse.down(); await p.waitForTimeout(600); await p.mouse.up(); await p.waitForTimeout(1800);
  ok(audios() === 2 && await p.getByText('Hold the mic to record, release to send.').count() === 1, 'a hold under a second is dropped, with a hint');
  // e) slide up = lock
  c = await center();
  await p.mouse.move(c.x, c.y); await p.mouse.down(); await p.waitForTimeout(1300);
  await p.mouse.move(c.x, c.y - 110, { steps: 6 }); await p.waitForTimeout(300);
  ok(/Release to lock/.test(await p.getByTestId('chat-hold-hint').innerText()), 'sliding up says "Release to lock"');
  await p.mouse.up(); await p.waitForTimeout(1200);
  ok(await p.getByTestId('chat-recording').count() === 1, 'locked: still recording after release');
  await p.getByTitle('Send voice message').click(); await p.waitForTimeout(2500);
  ok(audios() === 3, 'and Send sends it (' + audios() + ')');
  // the sent ones play
  const sent = p.getByTestId('chat-voice');
  ok(await sent.count() === 5, 'they show as voice bubbles (' + (await sent.count()) + ')');
  ok(errs.length === 0, 'no page errors ' + JSON.stringify(errs.slice(0, 2)));
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
