// Chat 3.1: screen sharing in calls (Module Access -> Chat: screen sharing).
//   1 gate     the server drops the "I am sharing" signal of an account without the switch (one-to-one and group)
//   2 buttons  the Share screen button shows only with the switch
//   3 one-to-one audio call: share, the other side sees the banner and receives a video track, stop clears it
//   4 one-to-one video call: the screen takes the camera's place and the camera comes back
//   5 group call: share, the other sees the screen tile, a third person joining mid-share gets it too, stop clears it
// Chromium with fake camera / microphone / screen. Dev server on :3200.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { io } = require('/home/user/CredenceHR/node_modules/socket.io-client');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Shr#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method, body) => fetch(B + path, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function person(SA, tag, kind, share) {
  const email = `shr.${kind}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Shr ${kind} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1, can_use_calls=1, can_share_screen=${share ? 1 : 0} WHERE id=${uid}`);
  return { uid, email, name: `Shr ${kind} ${tag}`, auth: await login(email, PASS) };
}
const sock = (tok) => new Promise((res) => { const s = io(B, { auth: { token: tok }, transports: ['websocket'] }); s.on('connect', () => res(s)); });
const ask = (s, ev, data) => new Promise((res) => s.emit(ev, data, (r) => res(r)));
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA.token, tag, 'a', true); const bb = await person(SA.token, tag, 'b', false); const c = await person(SA.token, tag, 'c', false); const n = await person(SA.token, tag, 'n', false);
  const ab = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [bb.uid] })).j.id;
  const nb = (await api(n.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [bb.uid] })).j.id;
  const grp = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Shr Group ' + tag, memberIds: [bb.uid, c.uid] })).j.id;
  ok(a.auth.user.can_share_screen === true && bb.auth.user.can_share_screen === false, 'the switch shows in the login answer');

  console.log('--- 1 the server drops the signal without the switch');
  if (!process.env.SKIP_GATE) {
    const sn = await sock(n.auth.token); const sb = await sock(bb.auth.token); await wait(400);
    const got = []; sb.on('call:signal', (d) => got.push(d.data));
    sb.on('call:incoming', async (d) => { await ask(sb, 'call:accept', { callId: d.callId }); });
    const inv = await ask(sn, 'call:invite', { roomId: nb, kind: 'audio' }); await wait(1500);
    sn.emit('call:signal', { callId: inv.callId, data: { screen: true } }); sn.emit('call:signal', { callId: inv.callId, data: { candidate: { candidate: 'x' } } }); await wait(800);
    ok(!got.some((d) => d && d.screen === true), 'one-to-one: "screen" from an account without the switch never arrives');
    ok(got.some((d) => d && d.candidate), '…while an ordinary signal still does (the call itself works)');
    sn.emit('call:end', { callId: inv.callId }); sn.disconnect(); sb.disconnect(); await wait(500);
    const sa = await sock(a.auth.token); const sb2 = await sock(bb.auth.token); await wait(400);
    const got2 = []; sb2.on('call:signal', (d) => got2.push(d.data));
    sb2.on('call:incoming', async (d) => { await ask(sb2, 'call:accept', { callId: d.callId }); });
    const inv2 = await ask(sa, 'call:invite', { roomId: ab, kind: 'audio' }); await wait(1500);
    sa.emit('call:signal', { callId: inv2.callId, data: { screen: true } }); await wait(800);
    ok(got2.some((d) => d && d.screen === true), 'one-to-one: "screen" from an account WITH the switch arrives');
    sa.emit('call:end', { callId: inv2.callId }); sa.disconnect(); sb2.disconnect(); await wait(500);
    // group
    const ga = await sock(a.auth.token); const gb = await sock(bb.auth.token); const gc = await sock(c.auth.token); await wait(400);
    const started = await ask(ga, 'gcall:start', { roomId: grp, kind: 'audio' });
    await ask(ga, 'gcall:join', { callId: started.callId });
    const gseen = []; gb.on('gcall:signal', (d) => gseen.push(d.data));
    await ask(gb, 'gcall:join', { callId: started.callId }); await wait(800);
    // B (no switch) sends "screen" to A; A would receive it — it must not
    const aSeen = []; ga.on('gcall:signal', (d) => aSeen.push(d.data));
    gb.emit('gcall:signal', { callId: started.callId, to: ga.id, data: { screen: true } }); gb.emit('gcall:signal', { callId: started.callId, to: ga.id, data: { candidate: { candidate: 'y' } } }); await wait(800);
    ok(!aSeen.some((d) => d && d.screen === true) && aSeen.some((d) => d && d.candidate), 'group: "screen" from an account without the switch is dropped, an ordinary signal still goes');
    ga.emit('gcall:signal', { callId: started.callId, to: gb.id, data: { screen: true } }); await wait(800);
    ok(gseen.some((d) => d && d.screen === true), 'group: "screen" from an account with the switch arrives');
    ga.emit('gcall:leave', { callId: started.callId }); gb.emit('gcall:leave', { callId: started.callId }); ga.disconnect(); gb.disconnect(); gc.disconnect(); await wait(800);
  }

  const args = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--auto-select-desktop-capture-source=Entire screen', '--auto-accept-this-tab-capture', '--autoplay-policy=no-user-gesture-required'];
  const bro = await chromium.launch({ args });
  const open = async (auth, who) => {
    const ctx = await bro.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['microphone', 'camera'] });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
      for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
      localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
      try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
    }, [auth.token, auth.user]);
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(String(e)));
    await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
    await p.goto(B + '/chat'); await p.waitForTimeout(3000);
    if (who) { await p.getByText(who, { exact: true }).first().click(); await p.waitForTimeout(1500); }
    return { ctx, p };
  };
  const callDlg = (p) => p.getByRole('dialog', { name: 'Call' });
  const remoteHasVideoTrack = (p) => p.evaluate(() => { const v = [...document.querySelectorAll('[role=dialog] video')].find((x) => x.srcObject && x.srcObject.getVideoTracks().length); return !!v; });

  for (const kind of process.env.SKIP_ONE2ONE ? [] : ['audio', 'video']) {
    console.log(`--- ${kind === 'audio' ? '3 one-to-one audio call' : '4 one-to-one video call'}`);
    const A = await open(a.auth, bb.name); const Bb = await open(bb.auth, a.name);
    await A.p.getByRole('button', { name: kind === 'audio' ? 'Audio call' : 'Video call', exact: true }).first().click({ timeout: 8000 }).catch(async (e) => { await A.p.screenshot({ path: `${OUT}/chat-screenshare-debug.png` }); throw e; });
    await Bb.p.getByRole('button', { name: 'Accept' }).waitFor({ timeout: 20000 }).catch(async (e) => { await A.p.screenshot({ path: `${OUT}/chat-screenshare-debugA.png` }); await Bb.p.screenshot({ path: `${OUT}/chat-screenshare-debugB.png` }); throw e; }); await Bb.p.getByRole('button', { name: 'Accept' }).click();
    await A.p.waitForTimeout(5000);
    ok(await A.p.getByRole('button', { name: 'Share screen' }).count() === 1, 'the call has a Share screen button for an account with the switch');
    ok(await Bb.p.getByRole('button', { name: 'Share screen' }).count() === 0, '…and none for one without');
    await A.p.getByRole('button', { name: 'Share screen' }).click(); await A.p.waitForTimeout(3500);
    ok(await A.p.getByTestId('call-share-banner').count() === 1 && /You're sharing/.test(await A.p.getByTestId('call-share-banner').innerText()), 'the sharer sees "You\'re sharing your screen"');
    ok(await Bb.p.getByTestId('call-share-banner').count() === 1 && /is sharing their screen/.test(await Bb.p.getByTestId('call-share-banner').innerText()), 'the other sees "<name> is sharing their screen"');
    ok(await remoteHasVideoTrack(Bb.p), 'the other side now has a video track from the call');
    await Bb.p.screenshot({ path: `${OUT}/chat-screenshare-${kind}.png` });
    await A.p.getByTestId('call-share-banner').getByRole('button', { name: 'Stop' }).click(); await A.p.waitForTimeout(2500);
    ok(await A.p.getByTestId('call-share-banner').count() === 0 && await Bb.p.getByTestId('call-share-banner').count() === 0, 'Stop clears the banner on both sides');
    if (kind === 'video') ok(await remoteHasVideoTrack(Bb.p), 'in a video call the camera picture is still there after the share');
    await A.p.getByRole('button', { name: 'End', exact: true }).first().click(); await A.p.waitForTimeout(1500);
    ok(await Bb.p.getByRole('dialog', { name: 'Call' }).count() === 0, 'ending the call closes it for the other person too');
    ok(A.p.errs.length === 0 && Bb.p.errs.length === 0, 'no page errors ' + JSON.stringify([...A.p.errs, ...Bb.p.errs].slice(0, 2)));
    await A.ctx.close(); await Bb.ctx.close(); await wait(1500);
  }

  console.log('--- 5 group call');
  {
    const A = await open(a.auth, null); const Bb = await open(bb.auth, null); const C = await open(c.auth, null);
    await A.p.getByText('Shr Group ' + tag).first().click(); await A.p.waitForTimeout(1500);
    await A.p.getByRole('button', { name: 'Group audio call', exact: true }).click();
    for (const X of [Bb, C]) {
      if (X === C) await wait(0);
    }
    const joinIt = async (X) => { const d = X.p.getByRole('dialog', { name: 'Incoming group call' }); await d.waitFor({ timeout: 20000 }); await d.getByRole('button').last().click(); };
    await joinIt(Bb); await A.p.waitForTimeout(5000);
    const gdlg = (p) => p.getByRole('dialog', { name: 'Group call' });
    ok(await gdlg(A.p).getByRole('button', { name: 'Share screen' }).count() === 1 && await gdlg(Bb.p).getByRole('button', { name: 'Share screen' }).count() === 0, 'Share screen only for the account with the switch');
    await gdlg(A.p).getByRole('button', { name: 'Share screen' }).click(); await A.p.waitForTimeout(3500);
    ok(await A.p.getByTestId('gcall-share-banner').count() === 1, 'the sharer sees the banner');
    ok(await Bb.p.getByTestId('gcall-screen-tile').count() === 1, 'the other participant gets a screen tile');
    await joinIt(C).catch(async () => { /* C may have missed the ring: join from the chat bar */ });
    await C.p.waitForTimeout(6000);
    ok(await C.p.getByTestId('gcall-screen-tile').count() === 1, 'a third person who joins while it is shared gets it too');
    await Bb.p.screenshot({ path: `${OUT}/chat-screenshare-group.png` });
    await A.p.getByTestId('gcall-share-banner').getByRole('button', { name: 'Stop' }).click(); await A.p.waitForTimeout(2500);
    ok(await Bb.p.getByTestId('gcall-screen-tile').count() === 0 && await C.p.getByTestId('gcall-screen-tile').count() === 0, 'Stop removes the screen tile for everyone');
    ok(A.p.errs.length === 0 && Bb.p.errs.length === 0 && C.p.errs.length === 0, 'no page errors ' + JSON.stringify([...A.p.errs, ...Bb.p.errs, ...C.p.errs].slice(0, 2)));
    await A.ctx.close(); await Bb.ctx.close(); await C.ctx.close();
  }
  await bro.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
