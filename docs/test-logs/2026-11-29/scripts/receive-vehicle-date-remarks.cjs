// Material Receive (the "Material received" and "Receive the whole delivery"
// forms):
//   - P.O No: a read-only field filled from the dispatch;
//   - Vehicle: Van (no number) or Truck (Truck No needed);
//   - Receiving Date / Time may be changed, but then a Remark is needed:
//     a date other than today, or an edited time more than 10 minutes before
//     now — in the form, and on the server.
// Dev server :3200, Superadmin. Test rows are made and removed. The time checks
// are skipped in the first 20 minutes after midnight (Dhaka).
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const ins = (q) => Number(sql(`${q}; SELECT LAST_INSERT_ID()`).split('\n').pop());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const dayOf = (d) => new Date(Date.now() + d * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
const clock = (minAgo) => new Date(Date.now() - minAgo * 60000).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dhaka', hour: '2-digit', minute: '2-digit', hour12: false });
const nowMin = () => { const [h, m] = clock(0).split(':').map(Number); return h * 60 + m; };
const REMARK_PH = 'e.g. truck came last night, entered the next morning';

const ITEMS = [
  { k: 'X', item: 'Sand X', po: 'POR-X', due: -3 },
  { k: 'Y', item: 'Brick Y', po: 'POR-Y', due: -3 },
  { k: 'V1', item: 'Rod V1', po: 'POR-G', due: -2 },
  { k: 'V2', item: 'Cement V2', po: 'POR-G', due: -2 },
  { k: 'Z', item: 'Tile Z', po: 'POR-Z', due: -3 }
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
  const canTime = nowMin() >= 20;
  const dispatch = async (it, qty = 100) => {
    const r = await api('/api/mpr-dispatch/dispatch', { items: [{ entryId: it.id, qty, supplier: 'Test Supplier', rate: 10, poNo: it.po, dispatchDate: dayOf(it.due) }] });
    if (r.status !== 201) throw new Error('dispatch ' + it.k + ' ' + r.status + ' ' + JSON.stringify(r.body));
    return Number(sql(`SELECT id FROM mpr_dispatches WHERE entry_id=${it.id} ORDER BY id DESC LIMIT 1`));
  };
  try {
    made.project = ins("INSERT INTO projects (project_name) VALUES ('Receive Rules Site')");
    made.job = ins("INSERT INTO jobs (job_no, job_duration) VALUES ('RR-JOB', '1 month')");
    made.mpr = ins("INSERT INTO mpr_numbers (mpr_no) VALUES ('RR-100')");
    for (const it of ITEMS) {
      const bi = ins(`INSERT INTO budget_items (budget_id, description, unit, specification, req_qty) VALUES (${budget}, '${it.item}', 'Nos', 'NONE', '100')`); made.bis.push(bi);
      it.id = ins(`INSERT INTO entries (entry_date, job_name, project_id, job_id, mpr_id, budget_item_id, item_name, requisitioned_qty, delivery_date, md_queued_at, md_queued_by) VALUES (CURDATE(), 'RR-JOB', ${made.project}, ${made.job}, ${made.mpr}, ${bi}, '${it.item}', 100, CURDATE(), NOW(), ${sa})`); made.entries.push(it.id);
      sql(`INSERT INTO mpr_po_lines (entry_id, po_no, po_date, supplier, order_qty, rate) VALUES (${it.id}, '${it.po}', CURDATE(), 'Test Supplier', 100, 10)`);
    }
    const [X, Y, V1, V2, Z] = ITEMS;

    const b = await chromium.launch();
    try {
      const ctx = await b.newContext({ viewport: { width: 1400, height: 1100 }, deviceScaleFactor: 1.25 });
      await ctx.addInitScript(([t, u]) => { localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u)); for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9)); localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9)); try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {} }, [a.token, a.user]);
      const p = await ctx.newPage(); const errs = []; p.on('pageerror', (x) => errs.push(String(x)));
      await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
      const popup = (title) => p.locator('.liquid-glass', { hasText: title }).last();
      const gotoReceive = async () => { await p.goto(B + '/self/material-receive'); await p.getByRole('button', { name: /On the way/ }).waitFor({ timeout: 60000 }); await p.getByRole('button', { name: /On the way/ }).click(); await p.waitForTimeout(1500); };
      const fillBasics = async (card) => {
        await card.getByPlaceholder('e.g. 4821').fill('CH-7');
        await card.getByRole('button', { name: 'PO Received' }).click();
        await card.getByPlaceholder('Name of the person who took the material').fill('Karim');
      };

      // ---- X: Truck, and a changed date ----
      const xd = await dispatch(X);
      await gotoReceive(); await p.getByRole('button', { name: 'Receive', exact: true }).first().click(); await p.waitForTimeout(900);
      let card = popup('Material received'); await card.waitFor();
      const po = card.getByLabel('P.O No');
      ok((await po.inputValue()) === 'POR-X' && !(await po.isEditable()), 'P.O No is there, filled from the dispatch (POR-X), and read only');
      ok(/automatic/.test(await card.innerText()), 'it is marked "automatic · from the dispatch"');
      let go = card.getByRole('button', { name: 'Confirm received' });
      await fillBasics(card);
      ok(await go.isDisabled(), 'Van or Truck not chosen: Confirm stays off');
      await card.getByRole('button', { name: 'Truck', exact: true }).click();
      ok(await card.getByText('Truck No *').isVisible(), 'Truck chosen: "Truck No *" appears');
      ok(await go.isDisabled(), '…and Confirm stays off until the number is typed');
      await card.getByPlaceholder('e.g. 11-2345').fill('11-2345');
      ok(await go.isEnabled(), 'with the truck number Confirm turns on (date and time untouched: no remark needed)');
      await card.locator('input[type="date"]').fill(dayOf(-1));
      ok(await card.getByText('Changed from today — a remark is needed').isVisible(), 'a receiving date other than today: "Changed from today — a remark is needed"');
      ok((await go.isDisabled()) && /needed/.test(await card.innerText()), '…Remarks becomes (needed) and Confirm stays off');
      await p.screenshot({ path: `${OUT}/receive-date-changed.png` });
      await card.getByPlaceholder(REMARK_PH).fill('Truck came last night');
      ok(await go.isEnabled(), 'with a remark Confirm turns on');
      await go.click(); await p.waitForTimeout(2500);
      const x = sql(`SELECT CONCAT(status,'|',received_date,'|',vehicle_type,'|',IFNULL(truck_no,'-'),'|',IFNULL(received_note,'-')) FROM mpr_dispatches WHERE id=${xd}`);
      ok(x === `received|${dayOf(-1)}|truck|11-2345|Truck came last night`, 'X is saved: ' + x);

      // ---- Y: Van, and an edited time ----
      const yd = await dispatch(Y);
      await gotoReceive(); await p.getByRole('button', { name: 'Receive', exact: true }).first().click(); await p.waitForTimeout(900);
      card = popup('Material received'); await card.waitFor(); go = card.getByRole('button', { name: 'Confirm received' });
      await fillBasics(card);
      await card.getByRole('button', { name: 'Van', exact: true }).click();
      ok(!(await card.locator('label').allInnerTexts()).some((l) => l.includes('Truck No')) && (await card.getByText('A van needs no number').isVisible()), 'Van chosen: no Truck No field ("A van needs no number")');
      ok(await go.isEnabled(), '…and Confirm is on without a number');
      if (canTime) {
        await card.locator('input[type="time"]').fill(clock(20));
        ok((await card.getByText('Changed from now — a remark is needed').isVisible()) && (await go.isDisabled()), 'a time edited to 20 minutes ago: remark needed, Confirm off');
        await card.locator('input[type="time"]').fill(clock(4));
        ok(!(await card.getByText('Changed from now — a remark is needed').isVisible()) && (await go.isEnabled()), 'a time within 10 minutes of now: no remark needed');
        await card.locator('input[type="time"]').fill(clock(20));
        await card.getByPlaceholder(REMARK_PH).fill('Entered later');
      } else console.log('SKIP time checks (just after midnight)');
      await p.screenshot({ path: `${OUT}/receive-van.png` });
      await go.click(); await p.waitForTimeout(2500);
      const y = sql(`SELECT CONCAT(status,'|',vehicle_type,'|',IFNULL(truck_no,'-'),'|',IFNULL(received_note,'-')) FROM mpr_dispatches WHERE id=${yd}`);
      ok(y === `received|van|-|${canTime ? 'Entered later' : '-'}`, 'Y is saved as a Van with no truck number: ' + y);

      // ---- two items of one P.O: the whole delivery ----
      const v1 = await dispatch(V1), v2 = await dispatch(V2);
      await gotoReceive(); await p.getByRole('button', { name: /Receive 2 items/ }).first().click(); await p.waitForTimeout(900);
      card = popup('Receive the whole delivery'); await card.waitFor(); go = card.getByRole('button', { name: /Receive 2 items/ });
      ok((await card.getByLabel('P.O No').inputValue()) === 'POR-G', 'the whole-delivery form has the P.O No too (POR-G)');
      await fillBasics(card);
      await card.getByRole('button', { name: 'Van', exact: true }).click();
      ok(await go.isEnabled(), 'Van, nothing changed: Receive is on');
      await card.locator('input[type="date"]').fill(dayOf(-1));
      ok((await go.isDisabled()) && /Remarks \*/.test(await card.innerText()), 'a changed date: a shared Remarks is needed, Receive is off');
      await card.getByPlaceholder(REMARK_PH).fill('Came last night');
      ok(await go.isEnabled(), 'with the remark Receive turns on');
      await go.click(); await p.waitForTimeout(2800);
      const bulk = sql(`SELECT GROUP_CONCAT(CONCAT(status,'|',received_date,'|',vehicle_type,'|',IFNULL(received_note,'-')) SEPARATOR ' ; ') FROM mpr_dispatches WHERE id IN (${v1},${v2})`);
      ok(bulk === `received|${dayOf(-1)}|van|Came last night ; received|${dayOf(-1)}|van|Came last night`, 'both items are saved with the date, the Van and the remark: ' + bulk);

      // ---- the server ----
      const zd = await dispatch(Z);
      const base = { receivedQty: 100, receivedDate: dayOf(0), receivedTime: clock(0), challanNo: 'CH-9', poStatus: 'PO Received', receivedBy: 'X' };
      const send = (extra) => api(`/api/material-receive/${zd}`, { ...base, ...extra });
      let r = await send({});
      ok(r.status === 400 && /Van or Truck/.test(r.body.error || ''), 'no Van / Truck: refused — ' + r.body.error);
      r = await send({ vehicleType: 'truck' });
      ok(r.status === 400 && /truck number/i.test(r.body.error || ''), 'Truck without a number: refused — ' + r.body.error);
      r = await send({ vehicleType: 'van', receivedDate: dayOf(-1) });
      ok(r.status === 400 && /say why in Remarks/.test(r.body.error || ''), 'a date other than today without a remark: refused — ' + r.body.error);
      if (canTime) {
        r = await send({ vehicleType: 'van', receivedTime: clock(30), timeEdited: true });
        ok(r.status === 400 && /say why in Remarks/.test(r.body.error || ''), 'an edited time 30 minutes ago without a remark: refused — ' + r.body.error);
      }
      r = await send({ vehicleType: 'van', truckNo: '99-99' });
      ok(r.status === 200, 'a Van with nothing changed is accepted (' + r.status + ')');
      ok(sql(`SELECT CONCAT(vehicle_type,'|',IFNULL(truck_no,'-'))  FROM mpr_dispatches WHERE id=${zd}`) === 'van|-', 'a number sent with a Van is not kept');

      // ---- what Purchase reads ----
      const tlX = await (await fetch(B + `/api/mpr-dispatch/entries/${X.id}/timeline`, { headers: H })).text();
      const tlY = await (await fetch(B + `/api/mpr-dispatch/entries/${Y.id}/timeline`, { headers: H })).text();
      ok(/Truck 11-2345/.test(tlX) && /Date \/ time changed/.test(tlX), 'X\'s history: Truck 11-2345 and "Date / time changed"');
      ok(/Van/.test(tlY), 'Y\'s history: Van');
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
