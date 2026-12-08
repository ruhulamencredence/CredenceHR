// Reload loader: one Infinity loader (index.html #mpr-boot-loader, outside
// #root) from the first byte until the app's first screen, then a 200 ms fade.
//   1 fast reload  : no restart / jump of the animation; gone within ~0.6 s of the app being drawn (no forced wait)
//   2 slow phone, empty cache (slow 4G, 4x CPU): same — one loader, no restart, removed after the app draws
//   3 every way in : signed out (light / dark), signed in (dark / mono), /privacy, /verify, /chat — never left on top
// Needs the BUILT app (npm run build, NODE_ENV=production) on :3200 (BASE to change).
const { chromium } = require('playwright');
const B = process.env.BASE || 'http://localhost:3200';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const login = async () => (await fetch(B + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: 'admin@credence.test', password: 'ProbePass123' }) })).json();
async function trace(br, auth, slow) {
  const ctx = await br.newContext({ viewport: { width: 390, height: 800 } }); const pg = await ctx.newPage();
  await pg.goto(B + '/');
  await pg.evaluate((a) => { localStorage.setItem('mpr_token', a.token); localStorage.setItem('mpr_user', JSON.stringify(a.user)); }, auth);
  await pg.goto(B + '/'); await pg.waitForTimeout(4000);
  if (slow) { const c = await ctx.newCDPSession(pg); await c.send('Network.enable'); await c.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 200e3, uploadThroughput: 90e3 }); await c.send('Network.setCacheDisabled', { cacheDisabled: true }); await c.send('Emulation.setCPUThrottlingRate', { rate: 4 }); }
  await pg.addInitScript(() => {
    window.__s = [];
    const tick = () => {
      const bars = [...document.querySelectorAll('svg.chr-il')].filter((e) => e.getBoundingClientRect().width > 0).map((e) => e.closest('[id]') || e);
      const svg = document.querySelector('#mpr-boot-loader svg');
      window.__s.push({ t: performance.now(), bars: bars.map((b) => b.id || 'other').join(','), st: svg && svg.getCurrentTime ? svg.getCurrentTime() : null, app: (document.body.innerText || '').includes('SUPERADMIN') });
      if (performance.now() < 14000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await pg.reload({ waitUntil: 'commit' }); await pg.waitForTimeout(slow ? 14500 : 5000);
  const s = await pg.evaluate(() => window.__s); await ctx.close();
  const shown = s.filter((x) => x.st != null);
  const back = shown.some((x, i) => i && x.st < shown[i - 1].st - 0.01);
  const firstApp = s.find((x) => x.app); const gone = s.find((x) => x.t > (shown[0] ? shown[0].t : 0) && x.st == null);
  return { only: s.every((x) => !x.bars || x.bars === 'mpr-boot-loader'), back, firstApp: firstApp && firstApp.t, gone: gone && gone.t, first: shown[0] && shown[0].t };
}
(async () => {
  const br = await chromium.launch(); const auth = await login();
  console.log('--- 1 fast reload');
  let r = await trace(br, auth, false);
  ok(r.first != null && r.only, `only the one loader is shown (from ${Math.round(r.first)} ms)`);
  ok(!r.back, 'its animation never restarts or jumps back');
  ok(r.gone && r.firstApp && r.gone - r.firstApp < 700, `gone ${Math.round(r.gone - r.firstApp)} ms after the app is drawn (app at ${Math.round(r.firstApp)} ms) — no forced wait`);
  console.log('--- 2 slow phone, empty cache');
  r = await trace(br, auth, true);
  ok(r.first != null && r.only && !r.back, 'one loader, no restart');
  ok(r.gone && r.firstApp && r.gone >= r.firstApp, `removed after the app is drawn (app ${Math.round(r.firstApp)} ms, loader gone ${Math.round(r.gone)} ms)`);
  console.log('--- 3 every way in');
  const cases = [['signed out', '/', null, null], ['signed out, dark', '/', null, 'dark'], ['signed in, dark', '/', auth, 'dark'], ['signed in, mono theme', '/', auth, null, 'mono'], ['/privacy', '/privacy'], ['/verify', '/verify'], ['/chat', '/chat', auth]];
  for (const [name, path, a, mode, theme] of cases) {
    const ctx = await br.newContext({ viewport: { width: 390, height: 800 } }); const pg = await ctx.newPage();
    const errs = []; pg.on('pageerror', (e) => errs.push(e.message));
    await pg.goto(B + '/privacy');
    await pg.evaluate(([a, m, t]) => { localStorage.clear(); if (a) { localStorage.setItem('mpr_token', a.token); localStorage.setItem('mpr_user', JSON.stringify(a.user)); } if (m) localStorage.setItem('mpr_color_mode', m); if (t) localStorage.setItem('mpr_bg_theme_v2', t); }, [a, mode, theme]);
    await pg.goto(B + path); await pg.waitForTimeout(5000);
    const left = await pg.evaluate(() => !!document.getElementById('mpr-boot-loader'));
    const text = (await pg.evaluate(() => document.body.innerText)).trim();
    ok(!left && text.length > 5 && !errs.length, `${name}: loader gone, page shows`);
    await ctx.close();
  }
  await br.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED'); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
