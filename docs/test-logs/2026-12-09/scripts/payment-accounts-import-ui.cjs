const { chromium } = require('playwright');
const XLSX = require('/home/user/nf/node_modules/xlsx');
const B='http://localhost:3200';
(async () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['Employee ID','Employee Name','Type','Bank Name','Branch','Routing Number','MFS Provider','Account Number','Account Name','Percentage'],
    ['SG-1104','x','Bank','BRAC Bank','Banani',60261234,'', '1501203344001','Test One',70],
    ['SG-1104','x','MFS','','','','bKash',1722333444,'',30],
    ['SG-1105','x','MFS','','','','Nagad','01811-22233','',100],
  ]), 'Data');
  XLSX.writeFile(wb, __dirname + '/accounts.xlsx');
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
  const r = await (await fetch(B+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'admin@credence.test',password:'ProbePass123'})})).json();
  await p.goto(B+'/'); await p.evaluate(([t,u]) => { localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u)); }, [r.token, r.user]);
  await p.goto(B+'/admin/data-import'); await p.waitForTimeout(3000);
  await p.getByRole('button', { name: /Payment Accounts/ }).first().click(); await p.waitForTimeout(500);
  await p.screenshot({ path: __dirname + '/ui-1.png' });
  await p.click('[data-testid="mode-replace"]');
  await p.setInputFiles('input[type=file]', __dirname + '/accounts.xlsx'); await p.waitForTimeout(1200);
  await p.getByRole('button', { name: /Check rows/ }).click(); await p.waitForTimeout(2500);
  await p.screenshot({ path: __dirname + '/ui-2.png', fullPage: true });
  await p.getByRole('button', { name: /^Import \d+ row/ }).click(); await p.waitForTimeout(800);
  await p.screenshot({ path: __dirname + '/ui-3.png' });
  await p.getByRole('button', { name: 'Confirm' }).click(); await p.waitForTimeout(3000);
  await p.screenshot({ path: __dirname + '/ui-4.png', fullPage: true });
  await b.close();
})();
