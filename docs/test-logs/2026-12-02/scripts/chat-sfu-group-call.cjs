// Chat 3.1b: bigger group calls through the LiveKit media server (SfuService.ts).
//   MODE=sfu  (server started with LIVEKIT_* and GCALL_SFU_MAX=10; a LiveKit server on ws://127.0.0.1:7880)
//     1 cap     10 people can join one call (mesh stops at 8), the 11th is refused; the join answer carries the media-server
//               address and a token for THIS call's room only; participants[] is empty (no peer-to-peer set-up)
//     2 token   screen-share permission is inside the token: only for an account with "Chat: screen sharing"
//     3 browser three browsers in a group video call: everyone sees everyone (real video frames), one shares the screen,
//               the others get a screen tile, Stop removes it, leaving drops the tile
//   MODE=mesh (server started WITHOUT LIVEKIT_*)
//     4 cap     the 9th person is refused, no `sfu` in the answer, participants[] is filled as before
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { io } = require('/home/user/CredenceHR/node_modules/socket.io-client');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const MODE = process.env.MODE || 'sfu';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Sfu#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, path, method, body) => fetch(B + path, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function person(SA, tag, n, share) {
  const email = `sfu.${n}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Sfu ${n} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1, can_use_calls=1, can_share_screen=${share ? 1 : 0} WHERE id=${uid}`);
  return { uid, email, name: `Sfu ${n} ${tag}`, auth: await login(email, PASS) };
}
const sock = (tok) => new Promise((res) => { const s = io(B, { auth: { token: tok }, transports: ['websocket'] }); s.on('connect', () => res(s)); });
const ask = (s, ev, data) => new Promise((res) => s.emit(ev, data, (r) => res(r)));
const claims = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const N = MODE === 'sfu' ? 11 : 9;
  const people = [];
  for (let i = 0; i < N; i++) people.push(await person(SA.token, tag, i, i === 0));
  const grp = (await api(people[0].auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Sfu Group ' + tag, memberIds: people.slice(1).map((p) => p.uid) })).j.id;
  ok(!!grp, 'a group of ' + N + ' people');

  console.log(`--- ${MODE === 'sfu' ? '1 cap + 2 token' : '4 mesh cap'}`);
  const socks = []; for (const p of people) socks.push(await sock(p.auth.token)); await wait(500);
  const started = await ask(socks[0], 'gcall:start', { roomId: grp, kind: 'audio' });
  const acks = [];
  for (let i = 0; i < N; i++) acks.push(await ask(socks[i], 'gcall:join', { callId: started.callId }));
  if (MODE === 'sfu') {
    ok(acks.slice(0, 10).every((a) => a.ok), 'the first 10 people all joined (mesh would have stopped at 8)');
    ok(!acks[10].ok && /full/i.test(acks[10].error || '') && /10/.test(acks[10].error || ''), 'the 11th is refused: ' + acks[10].error);
    const a0 = acks[0], a1 = acks[1];
    ok(a0.sfu && /^wss?:\/\//.test(a0.sfu.url) && a0.sfu.room === 'gcall-' + started.callId, 'the answer carries the media-server address and this call\'s room');
    ok(Array.isArray(a1.participants) && a1.participants.length === 0, 'no peer-to-peer participant list (the media server does the forwarding)');
    const c0 = claims(a0.sfu.token), c1 = claims(a1.sfu.token);
    ok(c0.video.room === 'gcall-' + started.callId && c1.video.room === c0.video.room && c0.video.roomJoin === true, 'the token is for this call\'s room only');
    ok(c0.sub !== c1.sub && String(c0.sub).startsWith(people[0].uid + ':'), 'one identity per connection (' + c0.sub.slice(0, 12) + '…)');
    ok(c0.video.canPublish === true && c0.video.canPublishData === false, 'may publish audio/video, may not publish data');
    ok((c0.video.canPublishSources || []).includes('screen_share') || (c0.video.canPublishSources || []).includes('SCREEN_SHARE'), 'the account WITH "Chat: screen sharing" may publish a screen');
    ok(!(c1.video.canPublishSources || []).some((x) => /screen/i.test(x)), 'the account WITHOUT it may not — enforced by the media server itself');
    ok(!(a1.sfu.token || '').includes('secret') && !JSON.stringify(a1).includes('"secret"'), 'the API secret is never sent to a phone');
    // someone leaves -> someone else can join (the cap counts people in the call)
    socks[3].emit('gcall:leave', { callId: started.callId }); await wait(500);
    const again = await ask(socks[10], 'gcall:join', { callId: started.callId });
    ok(again.ok, 'after one person leaves, the 11th can join');
  } else {
    ok(acks.slice(0, 8).every((a) => a.ok), 'the first 8 joined');
    ok(!acks[8].ok && /8/.test(acks[8].error || ''), 'the 9th is refused: ' + acks[8].error);
    ok(!acks[7].sfu && Array.isArray(acks[7].participants) && acks[7].participants.length === 7, 'no media server: participants[] lists the 7 others, no `sfu`');
  }
  for (const s of socks) { s.emit('gcall:leave', { callId: started.callId }); }
  await wait(500); for (const s of socks) s.disconnect();

  if (MODE === 'sfu') {
    console.log('--- 3 three browsers through the media server');
    const args = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--auto-select-desktop-capture-source=Entire screen', '--auto-accept-this-tab-capture', '--autoplay-policy=no-user-gesture-required'];
    const bro = await chromium.launch({ args });
    const open = async (auth) => {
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
      return { ctx, p };
    };
    // A fresh group: the socket test's call above is still in its 20 s grace period in the first one.
    const grp2 = (await api(people[0].auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Sfu Video ' + tag, memberIds: [people[1].uid, people[2].uid] })).j.id;
    ok(!!grp2, 'a second group for the browsers');
    const [pa] = people;
    const A = await open(pa.auth), Bb = await open(people[1].auth), C = await open(people[2].auth);
    await A.p.getByText('Sfu Video ' + tag).first().click(); await A.p.waitForTimeout(1500);
    await A.p.getByRole('button', { name: 'Group video call', exact: true }).click();
    const gdlg = (p) => p.getByRole('dialog', { name: 'Group call' });
    const joinIt = async (X) => { const d = X.p.getByRole('dialog', { name: 'Incoming group call' }); await d.waitFor({ timeout: 20000 }).catch(async (e) => { await A.p.screenshot({ path: `${OUT}/sfu-debug-A.png` }); await X.p.screenshot({ path: `${OUT}/sfu-debug-X.png` }); throw e; }); await d.getByRole('button').last().click(); };
    await joinIt(Bb); await joinIt(C);
    await A.p.waitForTimeout(7000);
    const liveVideos = (p) => p.evaluate(() => [...document.querySelectorAll('[role=dialog] video')].filter((v) => v.srcObject && v.srcObject.getVideoTracks().length && v.videoWidth > 0).length);
    for (const [nm, X] of [['A', A], ['B', Bb], ['C', C]]) {
      ok(/3 in the call/.test(await gdlg(X.p).innerText()), `${nm}: "3 in the call"`);
      ok((await liveVideos(X.p)) === 3, `${nm}: sees 3 live video pictures (own + 2 others) — got ${await liveVideos(X.p)}`);
    }
    ok(await gdlg(A.p).getByRole('button', { name: 'Share screen' }).count() === 1 && await gdlg(Bb.p).getByRole('button', { name: 'Share screen' }).count() === 0, 'Share screen only for the account with the switch');
    await gdlg(A.p).getByRole('button', { name: 'Share screen' }).click(); await A.p.waitForTimeout(5000);
    ok(await A.p.getByTestId('gcall-share-banner').count() === 1, 'the sharer sees the banner');
    ok(await Bb.p.getByTestId('gcall-screen-tile').count() === 1 && await C.p.getByTestId('gcall-screen-tile').count() === 1, 'the others get a screen tile');
    ok(/3 in the call/.test(await gdlg(Bb.p).innerText()), 'the screen tile is not counted as a person');
    await Bb.p.screenshot({ path: `${OUT}/chat-sfu-group.png` });
    await A.p.getByTestId('gcall-share-banner').getByRole('button', { name: 'Stop' }).click(); await A.p.waitForTimeout(3000);
    ok(await Bb.p.getByTestId('gcall-screen-tile').count() === 0 && await C.p.getByTestId('gcall-screen-tile').count() === 0, 'Stop removes the screen tile');
    // C leaves
    await gdlg(C.p).getByRole('button', { name: 'Leave' }).click(); await A.p.waitForTimeout(3000);
    ok(/2 in the call/.test(await gdlg(A.p).innerText()), 'C leaves: the others see "2 in the call"');
    // mute / camera off still work
    await gdlg(Bb.p).getByRole('button', { name: 'Mute' }).click(); await Bb.p.waitForTimeout(300);
    ok(await gdlg(Bb.p).getByRole('button', { name: 'Unmute' }).count() === 1, 'Mute works');
    await gdlg(Bb.p).getByRole('button', { name: 'Leave' }).click(); await gdlg(A.p).getByRole('button', { name: 'Leave' }).click(); await A.p.waitForTimeout(1000);
    ok(await gdlg(A.p).count() === 0, 'Leave closes the call screen');
    ok(A.p.errs.length + Bb.p.errs.length + C.p.errs.length === 0, 'no page errors ' + JSON.stringify([...A.p.errs, ...Bb.p.errs, ...C.p.errs].slice(0, 2)));
    await bro.close();
  }
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
