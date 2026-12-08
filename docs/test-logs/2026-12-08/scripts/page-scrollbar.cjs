// The page's own scroll bar is hidden (index.css html { scrollbar-width: none }),
// with real (non-overlay) scroll bars as on Windows:
//   1 the page is taller than the window, yet the bar takes no width
//   2 the wheel still scrolls the page
//   3 a box inside the page (a scrolling div) still has its own bar
// Needs the BUILT app on :3200 (BASE to change).
const { chromium } = require('playwright');
const B = process.env.BASE || 'http://localhost:3200';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
(async () => {
  const br = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
  const pg = await br.newPage({ viewport: { width: 1900, height: 1000 } });
  const r = await (await fetch(B + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: 'admin@credence.test', password: 'ProbePass123' }) })).json();
  await pg.goto(B + '/privacy');
  await pg.evaluate((a) => { localStorage.setItem('mpr_token', a.token); localStorage.setItem('mpr_user', JSON.stringify(a.user)); }, r);
  await pg.goto(B + '/'); await pg.waitForTimeout(5000);
  const m = await pg.evaluate(() => ({ tall: document.scrollingElement.scrollHeight > innerHeight, bar: innerWidth - document.documentElement.clientWidth }));
  ok(m.tall && m.bar === 0, `page taller than the window, page bar width ${m.bar}px`);
  await pg.mouse.move(900, 600); await pg.mouse.wheel(0, 600); await pg.waitForTimeout(600);
  const y = await pg.evaluate(() => scrollY);
  ok(y > 100, `wheel still scrolls the page (scrollY ${y})`);
  const inner = await pg.evaluate(() => { const d = document.createElement('div'); d.style.cssText = 'position:fixed;top:0;left:0;width:200px;height:100px;overflow-y:auto'; d.innerHTML = '<div style="height:500px"></div>'; document.body.appendChild(d); const w = d.offsetWidth - d.clientWidth; d.remove(); return w; });
  ok(inner > 0, `a scrolling box inside the page keeps its own bar (${inner}px)`);
  await br.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED'); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
