// Employees table -> a row's key button opens that account's own page
// (Account / Access / Features / Activity) first, not Module Access:
//   1 the account page shows, its Back says "Back to Employees"
//   2 its Module Access button still opens Module Access
//   3 Back from Module Access returns to the account page
//   4 Back from the account page returns to the Employees list
// Needs the app on :3200 (BASE to change).
const { chromium } = require('playwright');
const B = process.env.BASE || 'http://localhost:3200';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
(async () => {
  const br = await chromium.launch();
  const pg = await br.newPage({ viewport: { width: 1600, height: 1000 } });
  const r = await (await fetch(B + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: 'admin@credence.test', password: 'ProbePass123' }) })).json();
  await pg.goto(B + '/privacy');
  await pg.evaluate((a) => { localStorage.setItem('mpr_token', a.token); localStorage.setItem('mpr_user', JSON.stringify(a.user)); }, r);
  await pg.evaluate((a) => localStorage.setItem('mpr_admin_tab_' + a.user.id, 'employees'), r);
  await pg.goto(B + '/'); await pg.waitForTimeout(5000);
  await pg.evaluate(() => { const s = [...document.querySelectorAll('aside span')].find((e) => e.textContent === 'Employees' && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().left >= 0); s.closest('a,button').click(); }); // sidebar favourite
  await pg.waitForTimeout(3000);
  const key = pg.getByRole('button', { name: 'Open login account' }).first();
  ok(await key.count() > 0, 'Employees row has the key button');
  await key.click(); await pg.waitForTimeout(2000);
  const back = pg.getByRole('button', { name: 'Back to Employees' });
  ok(await back.count() > 0, 'account page opened, Back says "Back to Employees"');
  ok(await pg.getByRole('button', { name: /^Features/ }).count() > 0 || await pg.getByText('Activity').count() > 0, 'account page shows its sections');
  await pg.screenshot({ path: __dirname + '/../employees-key-account-page.png' });
  const mods = pg.getByRole('button', { name: /Module Access/ }).first();
  await mods.click(); await pg.waitForTimeout(1500);
  const modBack = pg.getByRole('button', { name: 'Back to Users' });
  ok(await modBack.count() > 0, 'Module Access opened from the account page');
  await modBack.first().click(); await pg.waitForTimeout(1200);
  ok(await pg.getByRole('button', { name: 'Back to Employees' }).count() > 0, 'Back from Module Access returns to the account page');
  await pg.getByRole('button', { name: 'Back to Employees' }).click(); await pg.waitForTimeout(2000);
  ok(await pg.getByRole('button', { name: 'Open login account' }).count() > 0, 'Back from the account page returns to the Employees list');
  await br.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED'); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
