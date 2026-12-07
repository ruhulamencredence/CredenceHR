// P.O Import with the ERP's real export (23 columns: Sl #, Project Name, Order
// No, Suppliers Name, Order Ref, Order Date, Req. No, MRF No, Appoved No,
// Description of Materials, Brand Name, Unit, Order Qty, Approve Qty, Rate,
// Total Amt, Re. Qty, Re. Amount, Bill. Qty, Bill. Amount, Order Process,
// Order Approved, Order Print): every column is read, shown in the check
// table and saved on the MPR row it matches.
//
//   node po-import-real-sheet.cjs [outDir]             a sample with the real export's
//                                                      titles and shape (made-up values)
//   PO_FILE=/path/to/export.xlsx node po-import-real-sheet.cjs [outDir]
//                                                      a real export, as it is
//
// MPR rows matching a few of the sheet's lines are made first (and removed at
// the end) — the sheet's own project / MRF No / material — then the file goes
// through the page (Admin Panel -> PEPM Management -> Reports -> P.O Import):
// check, then Save; and each saved column is compared with the sheet.
// Dev server :3200, Superadmin.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const XLSX = require('/home/user/CredenceHR/node_modules/xlsx');
const { execSync } = require('child_process');
const fs = require('fs');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
// An INSERT and its new id in one mysql session (each call is its own session).
const ins = (q) => Number(sql(`${q}; SELECT LAST_INSERT_ID()`).split('\n').pop());
const esc = (v) => String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

const HEAD = ['Sl #', 'Project Name', 'Order No', 'Suppliers Name', 'Order Ref', 'Order Date', 'Req. No', 'MRF No', 'Appoved No', 'Description of Materials', 'Brand Name', 'Unit', 'Order Qty', 'Approve Qty', 'Rate', 'Total Amt', 'Re. Qty', 'Re. Amount', 'Bill. Qty', 'Bill. Amount', 'Order Process', 'Order Approved', 'Order Print'];
// Same shape as the real export: a P.O's project and Order No only on its first
// line; a CARRING line with no MRF No; "dd-Mon-yy" dates; numbers as text with
// thousand separators; some Re. / Bill. columns filled.
const SAMPLE = [
  [1, 'WIP-Sample Store', 'POR-0001', 'Sample Supplier A', 'REF-77', '29-Nov-26', 'REQ-1', '900001', 'PAP-1', 'Wall Fan 16 inch', 'NONE', 'Nos', '4', '4', '4,750.00', '19,000.00', '', '', '', '', 'User A', '', 'User A'],
  [2, 'WIP-CHL-50_Sample Tower (House-1, Road-2, Dhaka)', 'POR-0002', 'Sample Supplier B', '', '29-Nov-26', 'REQ-2', '900002', 'PAP-2', 'Weather Coat', 'Color : Gray', 'Ltr', '18', '18', '406', '7,308.00', '', '', '', '', 'User B', 'User C', 'User B'],
  [3, '', '', 'Sample Supplier B', '', '29-Nov-26', 'REQ-2', '900002', 'PAP-2', 'Plastic Paint', 'Soft Green', 'LTR', '18', '18', '300.11', '5,401.98', '', '', '', '', 'User B', '', 'User B'],
  [4, 'WIP-CHL-70_Sample Park (Road-5, Dhaka)', 'POR-0003', 'Petty Cash Purchase', '', '29-Nov-26', 'REQ-3', '900003', 'PAP-3', 'Screw Star 1 inch', 'NONE', 'NOS', '300', '300', '0.67', '201', '300', '201', '', '', 'User D', '', 'User D'],
  [5, '', '', 'Petty Cash Purchase', '', '29-Nov-26', '-', '', '', 'CARRING', 'NONE', 'LS', '', '', '', '200', '', '', '', '', 'User D', '', ''],
  [6, 'WIP-CHL-122_Sample Hill (P-9, Dhaka)', 'POR-0004', 'Sample Sand Ltd', 'REF-99', '29-Nov-26', 'REQ-4', '900004', 'PAP-4', 'Sylhet Sand', 'NONE', 'CFT', '200', '200', '116', '23,200.00', '192.19', '22,294.04', '50.5', '5,858', 'User E', 'User F', 'User E'],
  [7, 'WIP-CHL-80_Sample Heights', 'POR-0005', 'Sample Board Co', '', '29-Nov-26', 'REQ-5', '900005', 'PAP-5', 'Not In PEPM Item', 'NONE', 'Nos', '2', '2', '100', '200', '', '', '', '', 'User G', '', 'User G']
];

const num = (v) => { const s = String(v ?? '').replace(/,/g, '').trim(); return s === '' ? null : Number(s); };
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const day = (s) => { const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{2}|\d{4})$/.exec(String(s).trim()); if (!m) return null; return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${String(MON.indexOf(m[2].toLowerCase()) + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`; };
// The project as PEPM would name it: no "WIP-CHL-50_" prefix, no "(address)".
const projectName = (p) => String(p).replace(/^\s*wip[-\s]*[a-z]*[-\s]*\d*\s*[_:-]\s*/i, '').replace(/^\s*wip[-\s]+/i, '').replace(/\(.*$/, '').trim();

(async () => {
  let file = process.env.PO_FILE;
  if (!file) {
    file = `${OUT}/PO-sample.xlsx`;
    const wbS = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wbS, XLSX.utils.aoa_to_sheet([HEAD, ...SAMPLE]), 'Sheet1');
    fs.writeFileSync(file, XLSX.write(wbS, { type: 'buffer', bookType: 'xlsx' }));
  }
  const wb = XLSX.read(fs.readFileSync(file), { type: 'buffer' });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' });
  const col = Object.fromEntries(rows[0].map((h, i) => [String(h).trim(), i]));
  ok(HEAD.every((h) => h in col), `the file has all ${HEAD.length} titles of the ERP export`);

  // The sheet's item lines (project and Order No carried down); carrying lines have no MRF No.
  const lines = []; let project = '', po = '';
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i]; if (!r.some((c) => String(c).trim())) continue;
    if (String(r[col['Project Name']]).trim()) project = String(r[col['Project Name']]).trim();
    if (String(r[col['Order No']]).trim()) po = String(r[col['Order No']]).trim();
    const mrf = String(r[col['MRF No']]).trim(); const mat = String(r[col['Description of Materials']]).trim();
    if (!mrf || mrf === '-' || !mat) continue;
    lines.push({ i, project, po, r, mrf, mat });
  }
  // MPR rows for some of them: distinct MRF + material, those with Re. / Bill. figures first.
  const seen = new Set(); const seeded = [];
  const withFigures = lines.filter((l) => ['Re. Qty', 'Re. Amount', 'Bill. Qty', 'Bill. Amount'].some((c) => String(l.r[col[c]]).trim()));
  for (const l of [...withFigures, ...lines]) {
    const k = l.mrf + '|' + l.mat.toLowerCase();
    if (seen.has(k) || seeded.length >= 5) continue;
    seen.add(k); seeded.push(l);
  }
  const expectMatched = lines.filter((l) => seen.has(l.mrf + '|' + l.mat.toLowerCase())).length;

  const made = { projects: [], jobs: [], mprs: [], entries: [], imports: [] };
  const cleanup = () => {
    try {
      if (made.entries.length) sql(`DELETE FROM mpr_po_lines WHERE entry_id IN (${made.entries.join(',')}); DELETE FROM entries WHERE id IN (${made.entries.join(',')})`);
      if (made.imports.length) sql(`DELETE FROM mpr_po_imports WHERE id IN (${made.imports.join(',')})`);
      if (made.mprs.length) sql(`DELETE FROM mpr_numbers WHERE id IN (${made.mprs.join(',')})`);
      if (made.jobs.length) sql(`DELETE FROM jobs WHERE id IN (${made.jobs.join(',')})`);
      if (made.projects.length) sql(`DELETE FROM projects WHERE id IN (${made.projects.join(',')})`);
    } catch (e) { console.log('cleanup:', String(e).slice(0, 200)); }
  };
  const tag = Date.now().toString(36).slice(-4);
  try {
    const jobId = ins(`INSERT INTO jobs (job_no, job_duration) VALUES ('POT-${tag}', '1 month')`); made.jobs.push(jobId);
    for (const l of seeded) {
      const pn = projectName(l.project);
      let pid = Number(sql(`SELECT IFNULL(MAX(id),0) FROM projects WHERE project_name='${esc(pn)}'`));
      if (!pid) { pid = ins(`INSERT INTO projects (project_name) VALUES ('${esc(pn)}')`); made.projects.push(pid); }
      let mid = Number(sql(`SELECT IFNULL(MAX(id),0) FROM mpr_numbers WHERE mpr_no='${esc(l.mrf)}'`));
      if (!mid) { mid = ins(`INSERT INTO mpr_numbers (mpr_no) VALUES ('${esc(l.mrf)}')`); made.mprs.push(mid); }
      l.entryId = ins(`INSERT INTO entries (entry_date, job_name, project_id, job_id, mpr_id, item_name, requisitioned_qty, delivery_date) VALUES (CURDATE(), 'POT-${tag}', ${pid}, ${jobId}, ${mid}, '${esc(l.mat)}', 1000, CURDATE())`);
      made.entries.push(l.entryId);
    }
    console.log(`sheet: ${rows.length - 1} rows, ${lines.length} item lines, ${seeded.length} MPR rows made for them`);

    const a = await (await fetch(B + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: 'admin@credence.test', password: 'ProbePass123' }) })).json();
    const b = await chromium.launch();
    try {
      const ctx = await b.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1.25 });
      await ctx.addInitScript(([t, u]) => { localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u)); for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9)); localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9)); try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {} }, [a.token, a.user]);
      const p = await ctx.newPage(); const errs = []; p.on('pageerror', (x) => errs.push(String(x)));
      await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
      await p.goto(B + '/admin/reports'); await p.getByRole('button', { name: 'P.O Import' }).waitFor({ timeout: 90000 });
      await p.getByRole('button', { name: 'P.O Import' }).click();
      await p.locator('input[type="file"]').setInputFiles(file); await p.waitForTimeout(4500);

      const head = await p.locator('thead').first().innerText();
      const wanted = ['Supplier', 'Req. No', 'Order Ref', 'Approved No', 'Order Qty', 'Approve Qty', 'Rate', 'Total Amt', 'Re. Qty', 'Re. Amount', 'Bill. Qty', 'Bill. Amount', 'Order Process', 'Order Approved', 'Order Print'];
      ok(wanted.every((w) => head.includes(w)), 'the check table shows every column of the sheet');
      ok(!/no "Order No"/i.test(await p.locator('body').innerText()), 'the header row is found');
      const saveBtn = p.getByRole('button', { name: `Save ${expectMatched} matched` });
      ok(await saveBtn.isVisible(), `${expectMatched} lines matched the MPR rows made for them`);
      await p.screenshot({ path: `${OUT}/po-import-real-preview.png` });
      const s0 = seeded[0]; const body = await p.locator('tbody').first().innerText();
      ok(body.includes(String(s0.r[col['Suppliers Name']]).trim()) && body.includes(String(s0.r[col['Appoved No']]).trim()), 'Suppliers Name and Appoved No are on the table rows (they were empty before)');
      await saveBtn.click(); await p.waitForTimeout(3500);
      const after = await p.locator('body').innerText();
      ok(/Saved: \d+ new P\.O/.test(after), 'Save: ' + (after.match(/Saved:[^\n]*/) || [''])[0]);
      made.imports.push(Number(sql('SELECT MAX(id) FROM mpr_po_imports')));

      // Every column, saved on the right MPR row.
      let same = 0; const diff = [];
      for (const l of seeded) {
        const g = (c) => String(l.r[col[c]]).trim();
        const row = sql(`SELECT JSON_OBJECT('po_no',po_no,'po_date',DATE_FORMAT(po_date,'%Y-%m-%d'),'supplier',supplier,'req_no',req_no,'app_no',app_no,'order_ref',order_ref,'brand',brand,'unit',unit,'order_qty',order_qty,'app_qty',app_qty,'rate',rate,'amount',amount,'received_qty',received_qty,'received_amount',received_amount,'bill_qty',bill_qty,'bill_amount',bill_amount,'order_process',order_process,'order_approved',order_approved,'order_print',order_print) FROM mpr_po_lines WHERE entry_id=${l.entryId}`);
        if (!row) { diff.push(`${l.mrf}: not saved`); continue; }
        const d = JSON.parse(row);
        const want = { po_no: l.po, po_date: day(g('Order Date')), supplier: g('Suppliers Name') || null, req_no: g('Req. No') || null, app_no: g('Appoved No') || null, order_ref: g('Order Ref') || null, brand: g('Brand Name') || null, unit: g('Unit') || null, order_qty: num(g('Order Qty')), app_qty: num(g('Approve Qty')), rate: num(g('Rate')), amount: num(g('Total Amt')), received_qty: num(g('Re. Qty')), received_amount: num(g('Re. Amount')), bill_qty: num(g('Bill. Qty')), bill_amount: num(g('Bill. Amount')), order_process: g('Order Process') || null, order_approved: g('Order Approved') || null, order_print: g('Order Print') || null };
        const bad = Object.keys(want).filter((k) => (typeof want[k] === 'number' ? d[k] === null || Math.abs(Number(d[k]) - want[k]) > 0.005 : (d[k] ?? null) !== want[k]));
        if (bad.length) diff.push(`${l.mrf} ${l.mat}: ${bad.map((k) => `${k} saved=${JSON.stringify(d[k])} sheet=${JSON.stringify(want[k])}`).join('; ')}`); else same++;
      }
      ok(!diff.length && same === seeded.length, `every column of ${seeded.length} lines is saved as the sheet has it (${same} identical)${diff.length ? ' — ' + diff.join(' | ') : ''}`);
      const dated = Number(sql(`SELECT COUNT(*) FROM mpr_po_lines WHERE entry_id IN (${made.entries.join(',')}) AND po_date IS NOT NULL`));
      ok(dated === seeded.length, 'the Order Date "29-Nov-26" (two-digit year) is saved on every line');
      ok(errs.length === 0, 'no page errors ' + JSON.stringify(errs));
    } finally {
      await b.close();
    }
  } finally {
    cleanup();
  }
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('ERROR', String(e).slice(0, 400)); process.exit(1); });
