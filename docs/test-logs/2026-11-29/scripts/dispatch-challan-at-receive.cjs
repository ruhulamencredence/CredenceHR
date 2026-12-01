// Dispatch Material -> Dispatch popup and PEPM Operation -> Material Receive:
//   - the Dispatch popup no longer asks P.O-Number (all lines), Challan No,
//     Vehicle No or a shared Supplier; Dispatch date and Note are on one row;
//   - Qty sent starts from the imported P.O's Order Qty (less what was already
//     sent on that P.O, never more than what is left on the MPR row); no
//     imported P.O: what is left;
//   - the project writes Challan No and the vehicle (Truck + its number) when
//     it receives — one truck for two items of a P.O, or a single item — and
//     they are saved;
//   - the Excel sheet has no Challan No / Vehicle No columns, and its blank
//     Dispatch Qty follows the same rule for the P.O typed on the sheet.
// Dev server :3200, Superadmin. Test rows are made and removed.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const XLSX = require('/home/user/CredenceHR/node_modules/xlsx');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const ins = (q) => Number(sql(`${q}; SELECT LAST_INSERT_ID()`).split('\n').pop());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };

const ROWS = [
  // item, unit, requisitioned, delivery, P.O (no, order qty, rate, supplier)
  { key: 'A', item: 'Sylhet Sand', unit: 'CFT', qty: 600, due: '2026-10-01', po: ['POR-A', 200, 114, 'ABC Star International'] },
  { key: 'B', item: 'Cement Bag', unit: 'Bag', qty: 100, due: '2026-10-02', po: ['POR-A', 80, 520, 'Cement Co'] },
  { key: 'C', item: 'No-PO Item', unit: 'Pcs', qty: 50, due: '2026-10-03', po: null },
  { key: 'D', item: 'Capped Item', unit: 'Kg', qty: 300, due: '2026-10-04', po: ['POR-D', 500, 10, 'Capped Supplier'] },
  { key: 'E', item: 'Partly Sent Item', unit: 'Nos', qty: 400, due: '2026-10-05', po: ['POR-E', 200, 30, 'Partly Supplier'] },
  { key: 'F', item: 'Sheet Item', unit: 'Bag', qty: 400, due: '2026-10-06', po: ['POR-F', 120, 55, 'Sheet Supplier'] }
];
const made = { project: 0, job: 0, mpr: 0, bis: [], entries: [] };
const cleanup = () => {
  try {
    const ids = made.entries.join(',');
    if (ids) sql(`DELETE FROM mpr_fulfil_log WHERE entry_id IN (${ids}); DELETE FROM mpr_dispatches WHERE entry_id IN (${ids}); DELETE FROM mpr_po_lines WHERE entry_id IN (${ids}); DELETE FROM entries WHERE id IN (${ids})`);
    if (made.bis.length) sql(`DELETE FROM budget_items WHERE id IN (${made.bis.join(',')})`);
    if (made.mpr) sql(`DELETE FROM mpr_numbers WHERE id=${made.mpr}`);
    if (made.job) sql(`DELETE FROM jobs WHERE id=${made.job}`);
    if (made.project) sql(`DELETE FROM projects WHERE id=${made.project}`);
  } catch (e) { console.log('cleanup:', String(e).slice(0, 200)); }
};

(async () => {
  const a = await (await fetch(B + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: 'admin@credence.test', password: 'ProbePass123' }) })).json();
  const H = { Authorization: 'Bearer ' + a.token, 'content-type': 'application/json' };
  const api = async (path, body) => { const r = await fetch(B + path, { method: 'POST', headers: H, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
  const sa = Number(sql("SELECT id FROM users WHERE email='admin@credence.test'"));
  const budget = Number(sql('SELECT MIN(id) FROM budgets'));
  try {
    made.project = ins("INSERT INTO projects (project_name) VALUES ('Dispatch Test Site')");
    made.job = ins("INSERT INTO jobs (job_no, job_duration) VALUES ('DT-JOB', '1 month')");
    made.mpr = ins("INSERT INTO mpr_numbers (mpr_no) VALUES ('DT-100')");
    for (const r of ROWS) {
      const bi = ins(`INSERT INTO budget_items (budget_id, description, unit, specification, req_qty) VALUES (${budget}, '${r.item}', '${r.unit}', 'NONE', '${r.qty}')`); made.bis.push(bi);
      r.id = ins(`INSERT INTO entries (entry_date, job_name, project_id, job_id, mpr_id, budget_item_id, item_name, requisitioned_qty, delivery_date, md_queued_at, md_queued_by) VALUES (CURDATE(), 'DT-JOB', ${made.project}, ${made.job}, ${made.mpr}, ${bi}, '${r.item}', ${r.qty}, '${r.due}', NOW(), ${sa})`); made.entries.push(r.id);
      if (r.po) sql(`INSERT INTO mpr_po_lines (entry_id, po_no, po_date, supplier, brand, unit, order_qty, rate, amount) VALUES (${r.id}, '${r.po[0]}', '2026-09-30', '${r.po[3]}', 'NONE', '${r.unit}', ${r.po[1]}, ${r.po[2]}, ${r.po[1] * r.po[2]})`);
    }
    const E = ROWS.find((r) => r.key === 'E');
    // E: 150 of its P.O's 200 are already out.
    const pre = await api('/api/mpr-dispatch/dispatch', { items: [{ entryId: E.id, qty: 150, supplier: 'Partly Supplier', rate: 30, poNo: 'POR-E' }] });
    ok(pre.status === 201, 'E: 150 sent on its P.O earlier (' + pre.status + ')');
    const preDispatchId = Number(sql(`SELECT id FROM mpr_dispatches WHERE entry_id=${E.id} ORDER BY id DESC LIMIT 1`));

    const b = await chromium.launch();
    try {
      const ctx = await b.newContext({ viewport: { width: 1500, height: 950 }, deviceScaleFactor: 1.25, acceptDownloads: true });
      await ctx.addInitScript(([t, u]) => { localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u)); for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9)); localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9)); try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {} }, [a.token, a.user]);
      const p = await ctx.newPage(); const errs = []; p.on('pageerror', (x) => errs.push(String(x)));
      await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
      const popup = (title) => p.locator('.liquid-glass', { hasText: title }).last();

      // ---- Dispatch popup ----
      await p.goto(B + '/admin/reports'); await p.getByRole('button', { name: 'Dispatch Material' }).waitFor({ timeout: 90000 });
      await p.getByRole('button', { name: 'Dispatch Material' }).click(); await p.waitForTimeout(1800);
      const rowOf = (item) => p.locator('tbody tr', { hasText: item }).first();
      const want = { A: '200', B: '80', C: '50', D: '300', E: '50', F: '400' };
      const names = { A: 'P.O Order Qty (200), not what is left (600)', B: 'a second item: its own P.O Order Qty (80)', C: 'no imported P.O: what is left (50)', D: 'P.O Order Qty 500 is more than what is left: capped at 300', E: 'P.O Order Qty 200 less 150 already sent on it: 50', F: 'P.O Order Qty 120 is not used until its P.O is on the line (the sheet case): what is left' };
      for (const r of ROWS) {
        if (r.key === 'F') continue;
        await rowOf(r.item).getByRole('button', { name: 'Dispatch', exact: true }).click(); await p.waitForTimeout(900);
        const d = popup('Dispatch 1 MPR row'); await d.waitFor();
        if (r.key === 'A') {
          const labels = await d.locator('label').allInnerTexts();
          ok(!labels.some((l) => /P\.O-Number \(all lines\)|Challan No|Vehicle No|Supplier \(for lines left blank\)/.test(l)), 'the popup has no P.O-Number (all lines), Challan No, Vehicle No or shared Supplier');
          ok(labels.some((l) => l.includes('Dispatch date')) && labels.some((l) => l.includes('Note (optional)')), 'Dispatch date and Note (optional) are there');
          const [db, nb] = [await d.getByText('Dispatch date').boundingBox(), await d.getByText('Note (optional)').boundingBox()];
          ok(db && nb && Math.abs(db.y - nb.y) < 4, 'Dispatch date and Note sit on one row');
          ok(/Challan No and Vehicle No are filled in by the project/.test(await d.innerText()), 'the popup says the project fills Challan No and Vehicle No');
          ok((await d.locator('input[aria-label="Supplier"]').inputValue()) === 'ABC Star International' && (await d.locator('input[aria-label="Rate"]').inputValue()) === '114' && (await d.locator('input[aria-label="P.O-Number"]').inputValue()) === 'POR-A', 'Supplier, Rate and P.O-Number of the line still come from the imported P.O');
          await p.screenshot({ path: `${OUT}/dispatch-popup-new.png` });
        }
        const q = await d.locator('input[aria-label="Qty sent"]').inputValue();
        ok(q === want[r.key], `${r.item}: Qty sent ${q} — ${names[r.key]}`);
        if (r.key === 'A') {
          await d.getByRole('button', { name: 'Dispatch 1 line' }).click(); await p.waitForTimeout(2500);
          const sent = sql(`SELECT CONCAT(qty,'|',IFNULL(supplier,''),'|',IFNULL(po_no,''),'|',IFNULL(challan_no,'-'),'|',IFNULL(vehicle_no,'-')) FROM mpr_dispatches WHERE entry_id=${r.id}`);
          ok(sent === '200.00|ABC Star International|POR-A|-|-', 'A is dispatched from the popup: ' + sent + ' (no challan / vehicle)');
        } else {
          await d.getByRole('button', { name: 'Cancel' }).click(); await p.waitForTimeout(400);
        }
      }
      // the server ignores a challan / vehicle sent with a dispatch
      const B1 = ROWS.find((r) => r.key === 'B'), C1 = ROWS.find((r) => r.key === 'C');
      const r1 = await api('/api/mpr-dispatch/dispatch', { items: [{ entryId: B1.id, qty: 80, supplier: 'Cement Co', rate: 520, poNo: 'POR-A', challanNo: 'X-1', vehicleNo: 'Y-1' }, { entryId: C1.id, qty: 50, supplier: 'Some Supplier', rate: 5 }] });
      ok(r1.status === 201, 'B and C are dispatched (' + r1.status + ')');
      ok(sql(`SELECT COUNT(*) FROM mpr_dispatches WHERE entry_id IN (${B1.id},${C1.id}) AND challan_no IS NULL AND vehicle_no IS NULL`) === '2', 'a challan / vehicle sent along with a dispatch is not saved');

      // ---- Excel sheet ----
      await p.goto(B + '/admin/reports'); await p.getByRole('button', { name: 'Dispatch Material' }).click(); await p.waitForTimeout(1800);
      const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 20000 }), p.getByRole('button', { name: /Download sheet/ }).click()]);
      const file = `${OUT}/Daily_Site_Requirement.xlsx`; await dl.saveAs(file);
      const wb = XLSX.read(require('fs').readFileSync(file), { type: 'buffer' });
      const grid = XLSX.utils.sheet_to_json(wb.Sheets['Delivery Status'], { header: 1, defval: '' });
      const headAt = grid.findIndex((r) => r.includes('Row ID'));
      ok(!grid[headAt].includes('Challan No') && !grid[headAt].includes('Vehicle No') && grid[headAt].includes('Dispatch Qty') && grid[headAt].includes('P.O-Number'), 'the sheet has no Challan No / Vehicle No columns: ' + grid[headAt].join(' | '));
      const F = ROWS.find((r) => r.key === 'F');
      const fRow = grid.findIndex((r, i) => i > headAt && r[grid[headAt].indexOf('Row ID')] === F.id);
      grid[fRow][grid[headAt].indexOf('Suppliers Name')] = 'Sheet Supplier';
      grid[fRow][grid[headAt].indexOf('P.O-Number')] = 'POR-F'; // Dispatch Qty left blank
      const wb2 = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb2, XLSX.utils.aoa_to_sheet(grid), 'Delivery Status');
      const file2 = `${OUT}/Daily_Site_Requirement_filled.xlsx`; require('fs').writeFileSync(file2, XLSX.write(wb2, { type: 'buffer', bookType: 'xlsx' }));
      await p.locator('input[type="file"][accept=".xlsx,.xls"]').setInputFiles(file2); await p.waitForTimeout(3000);
      const sd = popup('Dispatch from the sheet'); await sd.waitFor({ timeout: 15000 });
      ok((await sd.locator('input[aria-label="Qty sent"]').first().inputValue()) === '120', 'the sheet: Dispatch Qty left blank with P.O POR-F typed gives that P.O\'s Order Qty (120), not what is left (400)');
      await sd.getByRole('button', { name: 'Cancel' }).click(); await p.waitForTimeout(400);

      // ---- Material Receive: one truck, two items of P.O POR-A ----
      await p.goto(B + '/self/material-receive'); await p.getByRole('button', { name: /On the way/ }).waitFor({ timeout: 60000 });
      await p.getByRole('button', { name: /On the way/ }).click(); await p.waitForTimeout(1800);
      const t0 = await p.locator('body').innerText();
      ok(/Receive a whole P\.O\./.test(t0) && !/Receive a whole P\.O\. \/ Challan/.test(t0), 'On the way: "Receive a whole P.O." (grouped by P.O only, no challan yet)');
      await p.getByRole('button', { name: /Receive 2 items/ }).first().click(); await p.waitForTimeout(1000);
      const bp = popup('Receive the whole delivery'); await bp.waitFor();
      ok((await bp.locator('label').allInnerTexts()).some((l) => l.includes('Challan No')) && (await bp.locator('label').allInnerTexts()).some((l) => l.includes('Vehicle')) && !(await bp.locator('label').allInnerTexts()).some((l) => l.includes('Truck No')), 'the delivery form has Challan No * and Vehicle * (Van / Truck); Truck No only once Truck is chosen');
      const go = bp.getByRole('button', { name: /Receive 2 items/ });
      await bp.getByRole('button', { name: 'PO Received' }).click();
      await bp.getByPlaceholder('Name of the person who took the material').fill('Karim');
      await bp.getByRole('button', { name: 'Truck', exact: true }).click();
      await bp.getByPlaceholder('e.g. 11-2345').fill('11-2345');
      ok(await go.isDisabled(), 'without a Challan No the button stays off');
      await bp.getByPlaceholder('e.g. 4821').fill('CH-4821');
      ok(await go.isEnabled(), 'with Challan No and Vehicle No it turns on');
      await p.screenshot({ path: `${OUT}/receive-popup-new.png` });
      await go.click(); await p.waitForTimeout(2500);
      const A1 = ROWS.find((r) => r.key === 'A');
      const got = sql(`SELECT GROUP_CONCAT(CONCAT(entry_id,':',status,':',IFNULL(challan_no,'-'),':',IFNULL(truck_no,'-'),':',IFNULL(vehicle_type,'-')) ORDER BY entry_id SEPARATOR ' ') FROM mpr_dispatches WHERE entry_id IN (${A1.id},${B1.id})`);
      ok(got === `${A1.id}:received:CH-4821:11-2345:truck ${B1.id}:received:CH-4821:11-2345:truck`, 'both items of the truck are received with the same Challan No and Vehicle No: ' + got);

      // ---- a single item ----
      await p.getByRole('button', { name: 'Receive', exact: true }).first().click(); await p.waitForTimeout(1000);
      const sp = popup('Material received'); await sp.waitFor();
      const sgo = sp.getByRole('button', { name: 'Confirm received' });
      await sp.getByRole('button', { name: 'PO Received' }).click().catch(() => {});
      await sp.getByRole('button', { name: 'Without PO' }).click().catch(() => {});
      await sp.getByPlaceholder('Name of the person who took the material').fill('Rahim');
      await sp.getByRole('button', { name: 'Truck', exact: true }).click();
      await sp.getByPlaceholder('e.g. 11-2345').fill('22-3456');
      ok(await sgo.isDisabled(), 'single item: without a Challan No Confirm stays off');
      await sp.getByPlaceholder('e.g. 4821').fill('CH-9001');
      await sgo.click(); await p.waitForTimeout(2200);
      ok(sql(`SELECT CONCAT(status,':',challan_no,':',truck_no,':',po_status) FROM mpr_dispatches WHERE entry_id=${C1.id}`) === 'received:CH-9001:22-3456:Without PO', 'the single item is received with its Challan No and Vehicle No');
      // the server insists on a Challan No, and on a numeric Vehicle No
      const noCh = await api(`/api/material-receive/${preDispatchId}`, { receivedQty: 150, receivedDate: new Date().toISOString().slice(0, 10), receivedTime: '00:00', vehicleType: 'truck', truckNo: '11-22', poStatus: 'PO Received', receivedBy: 'X' });
      ok(noCh.status === 400 && /challan/i.test(noCh.body.error || ''), 'the server refuses a receipt without a Challan No: ' + (noCh.body.error || noCh.status));
      const badVeh = await api(`/api/material-receive/${preDispatchId}`, { receivedQty: 150, receivedDate: new Date().toISOString().slice(0, 10), receivedTime: '00:00', challanNo: 'CH-1', vehicleType: 'truck', truckNo: 'DHA-11', poStatus: 'PO Received', receivedBy: 'X' });
      ok(badVeh.status === 400 && /Truck No/.test(badVeh.body.error || ''), 'and a Truck No with letters: ' + (badVeh.body.error || badVeh.status));
      // Purchase sees them in the row's history
      const tl = await (await fetch(B + `/api/mpr-dispatch/entries/${A1.id}/timeline`, { headers: H })).text();
      ok(/Challan CH-4821/.test(tl) && /Truck 11-2345/.test(tl), 'the row\'s history (Purchase) shows Challan CH-4821 and Truck 11-2345');
      ok(errs.length === 0, 'no page errors ' + JSON.stringify(errs));
    } finally {
      await b.close();
    }
  } finally {
    cleanup();
  }
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('ERROR', String(e).slice(0, 500)); cleanup(); process.exit(1); });
