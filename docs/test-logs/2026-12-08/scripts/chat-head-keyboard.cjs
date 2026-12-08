// Dashboard chat head (phone) with the keyboard open. Run twice:
//   browser — the window shrinks (visualViewport), as a phone browser does;
//   app     — a stand-in for the Android app: Capacitor reports the keyboard
//             (keyboardWillShow, 330px); the page keeps its size (Keyboard.resize
//             'body'), html.kb-open lifts fixed popups — the case where the gap
//             and the squashed New Chat / caption sheets came from.
// In each:
//   1 the chat window reaches down to the keyboard (no empty band)
//   2 New Chat fills the window: title, search box and the list all in view
//   3 the attach (caption) sheet fits the window: its title, picture,
//     caption box and Send all inside the window, none cut off
// Needs the app on :3200 (BASE to change). Creates a direct chat for admin.
const { chromium, devices } = require('playwright');
const path = require('path'); const fs = require('fs'); const os = require('os');
const B = process.env.BASE || 'http://localhost:3200';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const KB = 330;
(async () => {
  const r = await (await fetch(B + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: 'admin@credence.test', password: 'ProbePass123' }) })).json();
  const H = { 'content-type': 'application/json', authorization: 'Bearer ' + r.token };
  const dir = await (await fetch(B + '/api/chat/directory', { headers: H })).json();
  const other = (Array.isArray(dir) ? dir : dir.users || []).find((u) => u.id !== r.user.id);
  const room = await (await fetch(B + '/api/chat/rooms', { method: 'POST', headers: H, body: JSON.stringify({ type: 'direct', memberIds: [other.id] }) })).json();
  await fetch(B + `/api/chat/rooms/${room.id || room.roomId}/messages`, { method: 'POST', headers: H, body: JSON.stringify({ content: 'keyboard test', clientId: 'kb-' + Date.now() }) });
  const img = path.join(os.tmpdir(), 'chat-kb-doc.png');
  fs.writeFileSync(img, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  const br = await chromium.launch();
  for (const mode of ['browser', 'app']) {
  console.log('-- ' + mode);
  const ctx = await br.newContext({ ...devices['Pixel 7'] }); const pg = await ctx.newPage();
  if (mode === 'app') await pg.addInitScript(() => {
    window.CapacitorCustomPlatform = { name: 'android' };
    window.__kbL = {};
    window.Capacitor = {
      PluginHeaders: [{ name: 'Keyboard', methods: [{ name: 'addListener', rtype: 'callback' }, { name: 'removeListener', rtype: 'callback' }] }],
      nativeCallback(plugin, method, options, cb) {
        if (plugin === 'Keyboard' && method === 'addListener') (window.__kbL[options.eventName] ||= []).push(cb);
        return 'cb';
      },
      nativePromise() { return Promise.reject(new Error('not in this test')); }
    };
  });
  await pg.goto(B + '/privacy');
  await pg.evaluate((a) => { localStorage.setItem('mpr_token', a.token); localStorage.setItem('mpr_user', JSON.stringify(a.user)); }, r);
  await pg.goto(B + '/'); await pg.waitForTimeout(5000);
  const vp = pg.viewportSize();
  const kb = async (on) => {
    if (mode === 'app') await pg.evaluate(([on, h]) => (window.__kbL[on ? 'keyboardWillShow' : 'keyboardWillHide'] || []).forEach((f) => f(on ? { keyboardHeight: h } : {})), [on, KB]);
    else await pg.setViewportSize({ width: vp.width, height: on ? vp.height - KB : vp.height });
    await pg.waitForTimeout(900);
  };
  // Where the keyboard begins.
  const kbTop = () => vp.height - KB;
  // The app's location notice (not part of this test) covers the screen.
  if (mode === 'app') await pg.evaluate(() => document.querySelectorAll('[data-location-disclosure]').forEach((e) => { e.style.display = 'none'; }));
  await pg.locator('button[aria-label^="Chat"][aria-label*="drag"]').click(); await pg.waitForTimeout(2500);
  const win = async () => ({ ...(await pg.evaluate(() => { const d = document.querySelector('[role="dialog"][aria-label="Chat"] > div:nth-child(2)'); const b = d.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; })), h: kbTop() });
  // 1 + 2: New Chat with the keyboard up
  await pg.locator('[role="dialog"][aria-label="Chat"] button').filter({ has: pg.locator('svg.lucide-plus') }).first().click(); await pg.waitForTimeout(500);
  await pg.getByText('New Chat', { exact: true }).first().click(); await pg.waitForTimeout(1200);
  await kb(true);
  const w = await win();
  // App: flush on the keyboard. Browser here: the whole page shrinks, which
  // looks like a smaller screen, so the window keeps its usual 12px edge.
  if (mode === 'app') ok(Math.abs(w.h - w.bottom) <= 1, `window sits on the keyboard (gap ${Math.round(w.h - w.bottom)}px)`);
  else ok(w.h - w.bottom <= 16, `window reaches the keyboard (gap ${Math.round(w.h - w.bottom)}px)`);
  const nc = await pg.evaluate(() => { const s = [...document.querySelectorAll('input')].find((i) => /Search name, ID/.test(i.placeholder)); const sheet = s.closest('.liquid-glass'); const b = sheet.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, h: b.height, s: s.getBoundingClientRect().top }; });
  ok(nc.h >= (w.bottom - w.top) * 0.8, `New Chat fills the window (${Math.round(nc.h)} of ${Math.round(w.bottom - w.top)}px)`);
  ok(nc.s >= w.top && nc.bottom <= w.bottom + 1, 'New Chat search box and sheet inside the window');
  await pg.screenshot({ path: `${__dirname}/../chat-head-kb-newchat-${mode}.png` });
  await kb(false); await pg.getByRole('button', { name: 'Close', exact: true }).last().click(); await pg.waitForTimeout(800);
  // 3: open the chat, attach a picture, keyboard up on the caption
  await pg.locator('[role="dialog"][aria-label="Chat"]').getByText('keyboard test').first().click(); await pg.waitForTimeout(2000);
  await pg.locator('[role="dialog"][aria-label="Chat"] input[type=file]').first().setInputFiles(img); await pg.waitForTimeout(1500);
  await pg.getByPlaceholder(/Add a caption/).focus(); await kb(true);
  const w2 = await win();
  const sh = await pg.evaluate(() => { const s = document.querySelector('[role="dialog"][aria-label="Send files"]'); const b = s.getBoundingClientRect(); const c = document.querySelector('textarea[placeholder^="Add a caption"]').getBoundingClientRect(); return { top: b.top, bottom: b.bottom, cap: c.bottom }; });
  ok(sh.top >= w2.top - 1 && sh.bottom <= w2.bottom + 1, `attach sheet inside the window (${Math.round(sh.top)}–${Math.round(sh.bottom)} in ${Math.round(w2.top)}–${Math.round(w2.bottom)})`);
  ok(sh.cap <= w2.bottom, 'caption box in view');
  ok(await pg.getByRole('dialog', { name: 'Send files' }).getByRole('button', { name: 'Cancel' }).isVisible(), 'sheet title row (Cancel) in view');
  await pg.screenshot({ path: `${__dirname}/../chat-head-kb-attach-${mode}.png` });
  await ctx.close();
  }
  await br.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED'); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
