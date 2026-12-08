// Night shift on the Duty Roster (ends the next morning) and My Attendance.
// The shift is built around the real clock so the test runs at any hour:
// it started 22 h ago (yesterday evening) and ends 1 h from now.
//   1 the In given at the start of the shift is still "today's" In on the My Attendance card after midnight
//   2 Check Out next morning closes that In (not "Check In first")
//   3 no second Check In is asked for / accepted while the night shift is open
//   4 a person NOT on a night shift: a new calendar day is a new day, as before
//   5 after the night's Out the card still shows that night (done) — no "Check In" asked again at once
//   6 office machine (ZKTeco): the night's evening punch is the In and the morning punch its Out;
//     once the night is over, that morning punch is NOT the next day's In
// Dev server on :3200 (BASE to change).
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Ns#2026pass';
const J = { 'content-type': 'application/json' };
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
const api = (tok, p, method, body) => fetch(B + p, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
const dhaka = (ms) => new Date(ms + 6 * 3600e3).toISOString(); // "YYYY-MM-DDTHH:MM:SS" Dhaka wall clock
const ymd = (ms) => dhaka(ms).slice(0, 10);
const hm = (ms) => dhaka(ms).slice(11, 16);
const wall = (ms) => dhaka(ms).slice(0, 19).replace('T', ' ');
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const now = Date.now();
  const start = now - 22 * 3600e3, end = now + 3600e3; // a 23 h "night" shift: start time of day > end time of day
  const dutyDate = ymd(start), today = ymd(now);
  // A Project with a location, and two accounts allowed there.
  const pid = Number(sql(`INSERT INTO projects (project_name, location_lat, location_lng, location_radius) VALUES ('Ns site ${tag}', 23.78, 90.40, 300); SELECT LAST_INSERT_ID();`));
  const shiftId = Number(sql(`INSERT INTO duty_shifts (company_id, name, code, start_time, end_time, color, is_active) VALUES (1, 'Night ${tag}', 'N${tag}', '${hm(start)}:00', '${hm(end)}:00', '#4338ca', 1); SELECT LAST_INSERT_ID();`));
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  async function person(n) {
    const email = `ns.${n}.${tag}@credence.test`;
    const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA.token }, body: JSON.stringify({ name: `Ns ${n} ${tag}`, designation: 'Guard', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
    const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
    sql(`UPDATE users SET must_change_password=0, can_use_attendance=1, attendance_project_id=${pid} WHERE id=${uid}`);
    return { eid: e.id, uid, tok: (await login(email, PASS)).token };
  }
  const night = await person('night'), day = await person('day');
  // The night person is rostered on the night shift on the duty date (and tonight too).
  for (const d of [...new Set([dutyDate, today])]) sql(`INSERT INTO duty_roster (employee_id, roster_date, shift_id, is_off) VALUES (${night.eid}, '${d}', ${shiftId}, 0)`);
  // Both gave their In an hour after the shift's start (yesterday evening), no Out yet.
  for (const p of [night, day]) sql(`INSERT INTO attendance (user_id, project_id, attendance_date, check_in_at, check_in_lat, check_in_lng, check_in_distance_m) VALUES (${p.uid}, ${pid}, '${dutyDate}', '${wall(start + 3600e3)}', 23.78, 90.40, 0)`);
  const at = { project_id: pid, latitude: 23.78, longitude: 90.40, accuracy_m: 10 };
  console.log(`shift ${hm(start)} -> ${hm(end)} (night), duty date ${dutyDate}, now ${wall(now)}`);

  console.log('--- 1 the card after midnight');
  const st = (await api(night.tok, '/api/attendance/day-status')).j;
  ok(!!(st && st.check_in_at), `My Attendance still shows the night's In (got ${st ? st.check_in_at : 'nothing'}, date ${st ? st.attendance_date : '-'})`);
  {
    const { chromium } = require('playwright');
    const br = await chromium.launch(); const pg = await br.newPage({ viewport: { width: 1400, height: 900 } });
    await pg.goto(B + '/privacy');
    await pg.evaluate(([t, u]) => { localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u)); }, [night.tok, (await (await fetch(B + '/api/auth/me', { headers: { authorization: 'Bearer ' + night.tok } })).json())]);
    await pg.goto(B + '/');
    const line = await pg.getByTestId('night-shift-day').first().textContent({ timeout: 20000 }).catch(() => null);
    ok(!!line && /Night shift/.test(line), `the card says it is the night shift's day ("${line}")`);
    await pg.screenshot({ path: require('path').join(__dirname, '..', 'night-shift-card.png') });
    await br.close();
  }
  console.log('--- 3 no second In');
  const inAgain = await api(night.tok, '/api/attendance/check-in', 'POST', at);
  ok(inAgain.s === 400, `a second Check In is refused while the night shift is open (got ${inAgain.s} ${inAgain.j.error || ''})`);
  console.log('--- 2 Check Out next morning');
  const out = await api(night.tok, '/api/attendance/check-out', 'POST', at);
  ok(out.s === 200, `Check Out works (got ${out.s} ${out.j.error || ''})`);
  const row = sql(`SELECT attendance_date, check_out_at IS NOT NULL FROM attendance WHERE user_id=${night.uid} ORDER BY id`);
  ok(row.split('\n').length === 1 && row.startsWith(dutyDate) && row.endsWith('1'), `the Out closed the duty date's row, no new row (rows: ${row.replace(/\n/g, ' | ')})`);

  console.log('--- 5 after the Out');
  const st5 = (await api(night.tok, '/api/attendance/day-status')).j;
  ok(st5 && st5.attendance_date === dutyDate && st5.check_in_at && st5.check_out_at, `the card shows the finished night (date ${st5 && st5.attendance_date}, In and Out)`);

  console.log('--- 6 office machine');
  const dev = Number(sql(`INSERT INTO zk_devices (name, ip_address, is_active) VALUES ('Ns gate ${tag}', '10.0.0.${Math.floor(Math.random() * 200) + 20}', 0); SELECT LAST_INSERT_ID();`));
  const pin = 'NS' + tag;
  const zk = await person('zk');
  sql(`UPDATE all_employees SET zk_device_pin='${pin}' WHERE id=${zk.eid}`);
  for (const d of [...new Set([dutyDate, today])]) sql(`INSERT INTO duty_roster (employee_id, roster_date, shift_id, is_off) VALUES (${zk.eid}, '${d}', ${shiftId}, 0)`);
  sql(`INSERT INTO zk_attendance_logs (device_id, device_user_pin, punch_time) VALUES (${dev}, '${pin}', '${wall(start + 600e3)}'), (${dev}, '${pin}', '${wall(now - 120e3)}')`);
  const z = (await api(zk.tok, '/api/attendance/day-status')).j;
  ok(z && z.attendance_date === dutyDate && String(z.check_in_source) === 'office' && z.check_out_at, `machine: evening punch is the night's In, morning punch its Out (date ${z && z.attendance_date}, in ${z && z.check_in_at}, out ${z && z.check_out_at})`);
  // A night that ended 5 h ago (started 20 h ago): its morning punch must not be today's In.
  const s2 = now - 20 * 3600e3, e2 = now - 5 * 3600e3;
  if (ymd(s2) !== today && ymd(e2) === today) {
    const shift2 = Number(sql(`INSERT INTO duty_shifts (company_id, name, code, start_time, end_time, color, is_active) VALUES (1, 'Night2 ${tag}', 'M${tag}', '${hm(s2)}:00', '${hm(e2)}:00', '#4338ca', 1); SELECT LAST_INSERT_ID();`));
    const zk2 = await person('zk2'); const pin2 = 'NT' + tag;
    sql(`UPDATE all_employees SET zk_device_pin='${pin2}' WHERE id=${zk2.eid}`);
    sql(`INSERT INTO duty_roster (employee_id, roster_date, shift_id, is_off) VALUES (${zk2.eid}, '${ymd(s2)}', ${shift2}, 0)`);
    sql(`INSERT INTO zk_attendance_logs (device_id, device_user_pin, punch_time) VALUES (${dev}, '${pin2}', '${wall(s2 + 300e3)}'), (${dev}, '${pin2}', '${wall(e2 + 300e3)}')`);
    const z2 = (await api(zk2.tok, '/api/attendance/day-status')).j;
    ok(!z2 || !z2.check_in_at, `the night over: today's card has no In from its morning punch (got ${z2 ? z2.check_in_at : 'nothing'})`);
    const in3 = await api(zk2.tok, '/api/attendance/check-in', 'POST', at);
    ok(in3.s === 200, `and today's Check In is not blocked by "present via Office Attendance" (got ${in3.s} ${in3.j.error || ''})`);
  } else console.log('(the "night over" part skipped at this hour)');

  console.log('--- 4 not on a night shift');
  if (dutyDate !== today) {
    const st2 = (await api(day.tok, '/api/attendance/day-status')).j;
    ok(!st2 || !st2.check_in_at, 'a new calendar day is a new day (no In carried over)');
    const in2 = await api(day.tok, '/api/attendance/check-in', 'POST', at);
    ok(in2.s === 200, `and today's Check In works as before (got ${in2.s} ${in2.j.error || ''})`);
  } else console.log('(skipped: the duty began today)');
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
