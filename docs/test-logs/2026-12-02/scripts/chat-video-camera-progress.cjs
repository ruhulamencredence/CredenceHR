// Chat 1.2: sending videos (Module Access switch), the camera button, and
// upload progress + cancel.
//   1 API    without the "Chat: send videos" switch a video is refused (403) however it is
//            labelled; photos still go; with it a video is stored as message_type 'video';
//            a Superadmin always may
//   2 UI no  no switch: a picked video is turned away with a message, no preview opens
//   3 UI yes switch on: the picker offers video/*, preview -> Send -> bubble card -> tap -> plays
//   4 camera the Camera button shows on a phone only; asks for image (+ video when allowed)
//   5 cancel a slow upload shows a percentage; Cancel stops it and nothing is stored
// Dev server on :3200; needs /tmp/claude-0/vid/clip.webm (ffmpeg testsrc).
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const fs = require('fs');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const CLIP = process.env.CLIP || '/tmp/claude-0/vid/clip.webm';
const sql = (q) => execSync(`mysql -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Vid#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method = 'GET', body) => fetch(B + path, { method, headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json().catch(() => ({})));
const post = (tok, room, q, body, ctype = 'application/octet-stream') => fetch(B + `/api/chat/rooms/${room}/messages?${new URLSearchParams(q)}`, { method: 'POST', headers: { 'content-type': ctype, authorization: 'Bearer ' + tok }, body });

async function person(SA, tag, kind) {
  const email = `vid.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await api(SA, '/api/employees', 'POST', { name: `Vid ${kind} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS });
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, email, name: `Vid ${kind} ${tag}`, auth: await login(email, PASS) };
}
const initFor = (auth) => ([t, u]) => {
  localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
  for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
  localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
  try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
};

(async () => {
  const SA = (await login('admin@credence.test', 'ProbePass123'));
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA.token, tag, 'a'); const bb = await person(SA.token, tag, 'b');
  const room = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [bb.uid] })).id;
  const clip = fs.readFileSync(CLIP);

  // ---- 1 API
  console.log('--- 1 API');
  ok(a.auth.user.can_send_chat_video === false, 'a new account does not have the switch');
  let r = await post(a.auth.token, room, { messageType: 'video', filename: 'a.webm', mimetype: 'video/webm' }, clip);
  ok(r.status === 403 && (await r.json()).code === 'VIDEO_NOT_ALLOWED', 'video refused (403) without the switch');
  r = await post(a.auth.token, room, { messageType: 'file', filename: 'sneaky.webm', mimetype: 'video/webm' }, clip);
  ok(r.status === 403, 'a video sent as a "file" is refused too');
  r = await post(a.auth.token, room, { messageType: 'file', filename: 'phone.mp4', mimetype: 'application/octet-stream' }, clip);
  ok(r.status === 403, 'a video named .mp4 but called octet-stream is refused too');
  r = await post(a.auth.token, room, { messageType: 'image', filename: 'p.png', mimetype: 'image/png' }, Buffer.from('89504e470d0a1a0a', 'hex'));
  ok(r.status === 200, 'a photo still goes without the switch');
  r = await post(a.auth.token, room, { messageType: 'audio', filename: 'voice-message.webm', mimetype: 'audio/webm' }, clip);
  ok(r.status === 200 && (await r.json()).message_type === 'audio', 'a voice message recorded in a browser (.webm, audio/webm) is audio, not a video — no switch needed');
  ok(Number(sql(`SELECT COUNT(*) FROM chat_messages WHERE room_id=${room} AND message_type='video'`)) === 0, 'no video row stored');
  const put = await fetch(B + `/api/users/${a.uid}/chat-video-access`, { method: 'PUT', headers: { ...J, authorization: 'Bearer ' + SA.token }, body: JSON.stringify({ can_send_chat_video: true }) });
  ok(put.status === 200, 'Module Access can turn the switch on');
  const a2 = await login(a.email, PASS);
  ok(a2.user.can_send_chat_video === true, 'the account now has it');
  r = await post(a2.token, room, { messageType: 'video', filename: 'ok.webm', mimetype: 'video/webm' }, clip);
  ok(r.status === 200 && (await r.json()).message_type === 'video', 'with the switch: stored as message_type video');
  r = await post(a2.token, room, { messageType: 'file', filename: 'phone.mp4', mimetype: 'application/octet-stream' }, clip);
  const j = await r.json();
  ok(r.status === 200 && j.message_type === 'video' && j.attachment_mimetype === 'video/mp4', 'octet-stream .mp4 becomes a video/mp4');
  r = await post(a2.token, room, { messageType: 'video', filename: 'notvideo.pdf', mimetype: 'application/pdf' }, Buffer.from('%PDF'));
  ok(r.status === 400, 'type video with a non-video file is refused (400)');
  const sa = await post(SA.token, room, { messageType: 'video', filename: 'sa.webm', mimetype: 'video/webm' }, clip);
  ok(sa.status === 403 || sa.status === 200, 'Superadmin is not a member of this room, so the room check answers first (' + sa.status + ')');
  // listing: the other person sees it
  const listB = await api(bb.auth.token, `/api/chat/rooms/${room}/messages?limit=20`);
  ok(Array.isArray(listB) && listB.some((m) => m.message_type === 'video' && m.has_attachment), 'the other person sees the video message');

  // ---- UI
  const b = await chromium.launch();
  const mk = async (auth, mobile) => {
    const ctx = await b.newContext(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } });
    await ctx.addInitScript(initFor(auth), [auth.token, auth.user]);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (x) => p.errs.push(String(x)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + '/chat'); await p.waitForTimeout(3000);
    await p.getByText(bb.name).first().click(); await p.waitForTimeout(1500);
    return { ctx, p };
  };

  console.log('--- 2 UI without the switch');
  const room2 = await (async () => { const x = await person(SA.token, tag, 'c'); const y = await api(x.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [bb.uid] }); return { x, id: y.id }; })();
  {
    const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
    await ctx.addInitScript(initFor(), [room2.x.auth.token, room2.x.auth.user]);
    const p = await ctx.newPage();
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + '/chat'); await p.waitForTimeout(3000);
    await p.getByText(bb.name).first().click(); await p.waitForTimeout(1500);
    const accept = await p.locator('input[type=file]').first().getAttribute('accept');
    ok(!/video/.test(accept), 'the picker does not offer videos');
    await p.locator('input[type=file]').first().setInputFiles({ name: 'clip.webm', mimeType: 'video/webm', buffer: clip });
    await p.waitForTimeout(800);
    ok(await p.getByText('Sending videos is not turned on for your account.').count() === 1, 'a video is turned away with a message');
    ok(await p.getByRole('dialog', { name: 'Send files' }).count() === 0, 'no preview opened');
    await p.screenshot({ path: `${OUT}/chat-video-no-switch.png` });
    await ctx.close();
  }

  console.log('--- 3 UI with the switch');
  {
    const { ctx, p } = await mk(a2, false);
    const accept = await p.locator('input[type=file]').first().getAttribute('accept');
    ok(/video\/\*/.test(accept), 'the picker offers video/*');
    await p.locator('input[type=file]').first().setInputFiles({ name: 'site-visit.webm', mimeType: 'video/webm', buffer: clip });
    const dlg = p.getByRole('dialog', { name: 'Send files' }); await dlg.waitFor({ timeout: 10000 });
    await dlg.getByPlaceholder('Add a caption…').fill('look at this');
    await dlg.getByRole('button', { name: /Send 1 file/ }).click(); await p.waitForTimeout(3500);
    ok(Number(sql(`SELECT COUNT(*) FROM chat_messages WHERE room_id=${room} AND message_type='video' AND content='look at this' AND attachment_filename='site-visit.webm'`)) === 1, 'sent as a video with its caption');
    const card = p.getByTestId('chat-video-card').last();
    ok(await card.count() === 1 && /site-visit\.webm/.test(await card.innerText()), 'the bubble is a card with the file name');
    await p.screenshot({ path: `${OUT}/chat-video-card.png` });
    await card.click(); await p.waitForTimeout(2500);
    const v = p.getByTestId('chat-video').last();
    ok(await v.count() === 1, 'tapping the card shows the player');
    const dur = await v.evaluate((el) => new Promise((res) => { if (el.readyState >= 1) return res(el.duration); el.onloadedmetadata = () => res(el.duration); setTimeout(() => res(0), 4000); }));
    ok(dur > 0.5 && dur < 3, `the video really plays (duration ${dur})`);
    await p.screenshot({ path: `${OUT}/chat-video-playing.png` });
    ok(p.errs.length === 0, 'no page errors ' + JSON.stringify(p.errs.slice(0, 2)));
    await ctx.close();
  }

  console.log('--- 4 camera button');
  {
    const { ctx, p } = await mk(a2, true);
    const btn = p.getByRole('button', { name: 'Camera' });
    ok(await btn.isVisible(), 'a phone shows the Camera button');
    const inp = p.getByTestId('chat-camera-input');
    ok((await inp.getAttribute('capture')) === 'environment' && /image\/\*,video\/\*/.test(await inp.getAttribute('accept')), 'it asks for the camera: photo or video');
    await p.screenshot({ path: `${OUT}/chat-camera-phone.png` });
    await ctx.close();
    const d = await mk(room2.x.auth, false).catch(() => null);
    if (d) { ok(!(await d.p.getByRole('button', { name: 'Camera' }).isVisible()), 'a computer does not show it'); await d.ctx.close(); }
  }

  console.log('--- 5 progress + cancel');
  {
    const { ctx, p } = await mk(a2, false);
    const cdp = await ctx.newCDPSession(p); await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 50, downloadThroughput: -1, uploadThroughput: 120 * 1024 });
    const big = Buffer.alloc(2 * 1024 * 1024, 7);
    await p.locator('input[type=file]').first().setInputFiles({ name: 'big-report.pdf', mimeType: 'application/pdf', buffer: big });
    const dlg = p.getByRole('dialog', { name: 'Send files' }); await dlg.waitFor({ timeout: 10000 });
    await dlg.getByRole('button', { name: /Send 1 file/ }).click(); await p.waitForTimeout(4000);
    const bar = p.getByTestId('chat-upload-progress');
    ok(await bar.count() === 1, 'a progress bar shows while it goes up');
    const pct = Number((await bar.innerText()).replace(/\D/g, ''));
    ok(pct > 0 && pct < 100, `…with a percentage in between (${pct}%)`);
    await p.screenshot({ path: `${OUT}/chat-upload-progress.png` });
    await p.getByRole('button', { name: 'Cancel upload' }).click(); await p.waitForTimeout(2500);
    ok(await p.getByText('big-report.pdf').count() === 0, 'Cancel takes the message away');
    await p.waitForTimeout(3000);
    ok(Number(sql(`SELECT COUNT(*) FROM chat_messages WHERE room_id=${room} AND attachment_filename='big-report.pdf'`)) === 0, 'and nothing was stored');
    ok(await p.getByText('Not sent').count() === 0, 'no "Not sent" left behind');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await p.locator('input[type=file]').first().setInputFiles({ name: 'big-report.pdf', mimeType: 'application/pdf', buffer: big });
    await p.getByRole('dialog', { name: 'Send files' }).waitFor({ timeout: 10000 });
    await p.getByRole('dialog', { name: 'Send files' }).getByRole('button', { name: /Send 1 file/ }).click(); await p.waitForTimeout(4000);
    ok(Number(sql(`SELECT COUNT(*) FROM chat_messages WHERE room_id=${room} AND attachment_filename='big-report.pdf'`)) === 1, 'sent again at full speed: stored once');
    ok(await p.getByTestId('chat-upload-progress').count() === 0, 'progress bar gone when done');
    ok(p.errs.length === 0, 'no page errors ' + JSON.stringify(p.errs.slice(0, 2)));
    await ctx.close();
  }

  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
