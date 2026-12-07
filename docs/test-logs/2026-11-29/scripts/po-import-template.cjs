// P.O Import -> "Download template": the button gives an Excel with the ERP
// export's column titles, an example P.O and a "How to fill" sheet, and the
// import page reads that very file (the two example lines come back as lines
// to check, not as errors). Dev server on :3200, Superadmin.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const XLSX = require('/home/user/CredenceHR/node_modules/xlsx');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
(async () => {
  const a = await (await fetch(B + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: 'admin@credence.test', password: 'ProbePass123' }) })).json();
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5, acceptDownloads: true });
  await ctx.addInitScript(([t, u]) => { localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u)); for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9)); localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9)); try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {} }, [a.token, a.user]);
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (x) => errs.push(String(x)));
  await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
  await p.goto(B + '/admin/reports'); await p.getByRole('button', { name: 'P.O Import' }).waitFor({ timeout: 90000 });
  await p.getByRole('button', { name: 'P.O Import' }).click();
  const btn = p.getByRole('button', { name: 'Download template' }); await btn.waitFor({ timeout: 20000 });
  ok(await btn.isVisible(), 'P.O Import page has a "Download template" button');
  ok(/Download the template/.test(await p.locator('body').innerText()), 'the page text points to the template');
  await p.screenshot({ path: `${OUT}/po-import-page.png` });

  const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 20000 }), btn.click()]);
  ok(dl.suggestedFilename() === 'PO-Import-Template.xlsx', 'file name: ' + dl.suggestedFilename());
  const file = `${OUT}/PO-Import-Template.xlsx`; await dl.saveAs(file);
  const wb = XLSX.readFile(file);
  ok(JSON.stringify(wb.SheetNames) === JSON.stringify(['P.O', 'How to fill']), 'two sheets: ' + wb.SheetNames.join(' / '));
  const rows = XLSX.utils.sheet_to_json(wb.Sheets['P.O'], { header: 1, defval: '' });
  ok(rows[0].join('|') === 'Sl #|Project Name|Order No|Suppliers Name|Order Ref|Order Date|Req. No|MRF No|Appoved No|Description of Materials|Brand Name|Unit|Order Qty|Approve Qty|Rate|Total Amt|Re. Qty|Re. Amount|Bill. Qty|Bill. Amount|Order Process|Order Approved|Order Print', 'row 1 = the ERP export\'s own 23 column titles');
  ok(rows.length === 3 && rows[2][1] === '' && rows[2][2] === '', 'two example items; the second leaves Project and Order No empty (carried down)');
  const notes = XLSX.utils.sheet_to_json(wb.Sheets['How to fill'], { header: 1 }).map((r) => r[0]);
  ok(notes.length >= 8 && /MRF No/.test(notes.join(' ')) && /Brand Name/.test(notes.join(' ')), 'the "How to fill" sheet explains the columns (' + notes.length + ' lines)');

  // The page reads its own template.
  await p.locator('input[type="file"]').setInputFiles(file);
  await p.waitForTimeout(3500);
  const body = await p.locator('body').innerText();
  ok(!/no "Order No"/i.test(body), 'the page finds the header row of the template');
  ok(/MPR not in PEPM/.test(body), 'both example lines come back as lines to check ("MPR not in PEPM"), nothing breaks');
  ok(/2 lines|2 line/.test(body) || (body.match(/MPR-EXAMPLE-1/g) || []).length >= 2, 'two lines were read from the template');
  await p.screenshot({ path: `${OUT}/po-import-template-read.png` });
  ok(errs.length === 0, 'no page errors ' + JSON.stringify(errs));
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
