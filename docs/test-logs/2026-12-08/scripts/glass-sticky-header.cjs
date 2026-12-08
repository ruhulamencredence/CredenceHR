// Light Glass / Dark Glass: a sticky bar inside a card (Module Access header,
// its Save bar) is frosted almost solid, so rows scrolling under it don't show
// through (index.css "A sticky bar inside a card").
// Opens Employees -> key -> account page -> Module Access, scrolls 600px and
// reads the sticky header's background alpha. Needs the app on :3200.
const { chromium } = require('playwright');
const B = process.env.BASE || 'http://localhost:3200';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
(async () => {
  const r = await (await fetch(B + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: 'admin@credence.test', password: 'ProbePass123' }) })).json();
  const br = await chromium.launch();
  for (const mode of ['lightglass', 'glass', 'light']) {
    const pg = await br.newPage({ viewport: { width: 1900, height: 1000 } });
    await pg.goto(B + '/privacy');
    await pg.evaluate(([a, m]) => { localStorage.setItem('mpr_token', a.token); localStorage.setItem('mpr_user', JSON.stringify(a.user)); localStorage.setItem('mpr_color_mode', m); }, [r, mode]);
    await pg.goto(B + '/'); await pg.waitForTimeout(5000);
    await pg.evaluate(() => { const s = [...document.querySelectorAll('aside span')].find((e) => e.textContent === 'Employees' && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().left >= 0); s.closest('a,button').click(); });
    await pg.waitForTimeout(3000);
    await pg.getByRole('button', { name: 'Open login account' }).first().click(); await pg.waitForTimeout(2000);
    await pg.getByRole('button', { name: /Module Access/ }).first().click(); await pg.waitForTimeout(2500);
    await pg.evaluate(() => window.scrollTo(0, 600)); await pg.waitForTimeout(700);
    const bg = await pg.evaluate(() => { let el = [...document.querySelectorAll('h2')].find((e) => e.textContent === 'Module Access'); while (el && getComputedStyle(el).position !== 'sticky') el = el.parentElement; return el && getComputedStyle(el).backgroundColor; });
    const m = /rgba?\(([^)]+)\)/.exec(bg || ''); const a = m ? (m[1].split(',')[3] === undefined ? 1 : parseFloat(m[1].split(',')[3])) : 0;
    ok(a >= 0.9, `${mode}: sticky header background ${bg} (alpha ${a})`);
    await pg.screenshot({ path: `${__dirname}/../glass-sticky-${mode}.png`, clip: { x: 0, y: 0, width: 1900, height: 500 } });
    await pg.close();
  }
  await br.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED'); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
