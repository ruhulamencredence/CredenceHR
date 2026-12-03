// Chat R2-C4: department / project groups (Module Access -> Chat: department / project groups, off by default).
//   1 switch   off for a new account; an ordinary account cannot grant it; Superadmin always
//   2 API      linking needs the switch (403 LINKED_GROUPS_NOT_ALLOWED) but unlinking never does; only a group admin; link-options needs the
//              switch; linking adds every active department person who has Chat; someone who moves department is taken out on sync;
//              a hand-added member stays; a person who left on purpose is not put back; an inactive employee is taken out; a
//              person without Chat is not added; a project link follows Project Access; unlinking keeps everyone
//   3 UI       the group info shows "Link to a department / project" only with the switch; pick a department by typing; "Follows
//              department: X" appears; Sync now; Unlink asks first
// Chromium; dev server on :3200.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Lk#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, p, method, body) => fetch(B + p, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, n, dept) {
  const email = `lk.${n}.${tag}@credence.test`;
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Lk ${n} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, eid: e.id, email, name: `Lk ${n} ${tag}`, auth: await login(email, PASS) };
}
const members = (grp) => sql(`SELECT user_id FROM chat_room_members WHERE room_id=${grp}`).split('\n').filter(Boolean).map(Number);
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  sql(`INSERT INTO departments (name) VALUES ('Lk Dept ${tag}'), ('Lk Other ${tag}')`);
  const D1 = Number(sql(`SELECT id FROM departments WHERE name='Lk Dept ${tag}'`)), D2 = Number(sql(`SELECT id FROM departments WHERE name='Lk Other ${tag}'`));
  const a = await person(SA.token, tag, 'admin', D1), b = await person(SA.token, tag, 'b', D1), c = await person(SA.token, tag, 'c', D1), d = await person(SA.token, tag, 'd', D1), nochat = await person(SA.token, tag, 'nochat', D1), hand = await person(SA.token, tag, 'hand', D2);
  sql(`UPDATE users SET can_use_chat=0 WHERE id=${nochat.uid}`);
  console.log('--- 1 switch');
  ok(a.auth.user.can_use_chat_linked_groups === false, 'a new account does not have it');
  ok((await api(b.auth.token, `/api/users/${a.uid}/chat-linked-groups-access`, 'PUT', { can_use_chat_linked_groups: true })).s === 403, 'an ordinary account cannot grant it');
  ok(SA.user.can_use_chat_linked_groups === true, 'a Superadmin always has it');

  console.log('--- 2 API');
  const grp = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Lk Grp ' + tag, memberIds: [hand.uid] })).j.id;
  const link = (tok, body) => api(tok, `/api/chat/rooms/${grp}/link`, 'PUT', body);
  const r403 = await link(a.auth.token, { type: 'department', id: D1 });
  ok(r403.s === 403 && r403.j.code === 'LINKED_GROUPS_NOT_ALLOWED', 'without the switch: link = 403 LINKED_GROUPS_NOT_ALLOWED');
  ok((await api(a.auth.token, '/api/chat/link-options')).s === 403, 'without the switch: link-options = 403');
  ok((await link(a.auth.token, { type: null })).s === 200, 'without the switch: unlinking is allowed');
  ok((await api(SA.token, `/api/users/${a.uid}/chat-linked-groups-access`, 'PUT', { can_use_chat_linked_groups: true })).s === 200, 'Module Access turns it on');
  a.auth = await login(a.email, PASS);
  const opts = await api(a.auth.token, '/api/chat/link-options');
  ok(opts.s === 200 && opts.j.departments.some((x) => x.id === D1 && x.people === 5) && Array.isArray(opts.j.projects), 'link-options lists departments with head-count: ' + JSON.stringify(opts.j.departments.find((x) => x.id === D1)));
  ok((await link(b.auth.token, { type: 'department', id: D1 })).s === 403, 'a plain member (no switch, not admin) cannot link');
  ok((await link(a.auth.token, { type: 'team', id: 1 })).s === 400, 'a bad type = 400');
  ok((await link(a.auth.token, { type: 'department', id: 99999999 })).s === 404, 'a department that does not exist = 404');
  const ln = await link(a.auth.token, { type: 'department', id: D1 });
  ok(ln.s === 200 && ln.j.link_name === 'Lk Dept ' + tag, 'linked: ' + JSON.stringify(ln.j));
  let m = members(grp);
  ok([a.uid, b.uid, c.uid, d.uid, hand.uid].every((u) => m.includes(u)), 'department people (with Chat) are in, the hand-added stays');
  ok(!m.includes(nochat.uid), 'a person without Chat is not added');
  console.log('--- membership follows');
  sql(`UPDATE all_employees SET department_id=${D2} WHERE id=${b.eid}`);
  sql(`UPDATE all_employees SET is_active=0 WHERE id=${c.eid}`);
  const lv = await api(d.auth.token, `/api/chat/rooms/${grp}/members/${d.uid}`, 'DELETE');
  ok(lv.s === 200, 'd leaves on purpose');
  const sy = await api(a.auth.token, `/api/chat/rooms/${grp}/link-sync`, 'POST');
  ok(sy.s === 200 && sy.j.removed === 2 && sy.j.added === 0, 'sync: ' + JSON.stringify(sy.j));
  m = members(grp);
  ok(!m.includes(b.uid) && !m.includes(c.uid), 'someone who moved department / went inactive is taken out');
  ok(m.includes(hand.uid) && m.includes(a.uid), 'the hand-added member and the admin stay');
  ok(!m.includes(d.uid), 'a person who left on purpose is not put back');
  sql(`UPDATE all_employees SET department_id=${D1} WHERE id=${b.eid}`);
  const sy2 = await api(a.auth.token, `/api/chat/rooms/${grp}/link-sync`, 'POST');
  ok(sy2.s === 200 && sy2.j.added === 1 && members(grp).includes(b.uid), 'a person who moves INTO the department is added on sync');
  ok((await api(b.auth.token, `/api/chat/rooms/${grp}/link-sync`, 'POST')).s === 403, 'a plain member cannot sync');
  const prof = await api(b.auth.token, `/api/chat/rooms/${grp}/profile`);
  ok(prof.j?.room?.link_type === 'department' && prof.j.room.link_name === 'Lk Dept ' + tag && prof.j.room.link_id === undefined, 'everyone sees where the people come from; the id only for admins');
  console.log('--- project link');
  const grp2 = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Lk Prj ' + tag, memberIds: [] })).j.id;
  const P = Number(sql('SELECT MIN(id) FROM projects'));
  sql(`INSERT INTO user_project_permissions (user_id, project_id) VALUES (${c.uid}, ${P}), (${d.uid}, ${P})`);
  const pl = await api(a.auth.token, `/api/chat/rooms/${grp2}/link`, 'PUT', { type: 'project', id: P });
  ok(pl.s === 200 && members(grp2).includes(d.uid), 'project link adds the people with Project Access: ' + JSON.stringify(pl.j));
  ok(!members(grp2).includes(c.uid), '...but not an inactive employee');
  sql(`DELETE FROM user_project_permissions WHERE user_id=${d.uid} AND project_id=${P}`);
  await api(a.auth.token, `/api/chat/rooms/${grp2}/link-sync`, 'POST');
  ok(!members(grp2).includes(d.uid), 'losing Project Access takes the person out');
  sql(`DELETE FROM user_project_permissions WHERE project_id=${P} AND user_id IN (${c.uid}, ${d.uid})`);
  console.log('--- unlink');
  const before = members(grp).length;
  ok((await link(a.auth.token, { type: null })).s === 200 && members(grp).length === before, 'unlinking keeps everyone');
  sql(`UPDATE all_employees SET department_id=${D2} WHERE id=${a.eid}`);
  ok((await api(a.auth.token, `/api/chat/rooms/${grp}/link-sync`, 'POST')).s === 400, 'an unlinked group cannot be synced');

  console.log('--- 3 UI');
  const grp3 = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'group', title: 'Lk Ui ' + tag, memberIds: [] })).j.id;
  const br = await chromium.launch();
  const ctx = await br.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(([t, u]) => {
    localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
    for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
    localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
    try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
  }, [a.auth.token, a.auth.user]);
  const page = await ctx.newPage();
  await page.addLocatorHandler(page.getByText('How do you like the app?'), async () => { await page.getByRole('button', { name: 'Later' }).click(); });
  await page.goto(B + '/chat'); await page.waitForTimeout(2800);
  await page.getByText('Lk Ui ' + tag).first().click(); await page.waitForTimeout(1800);
  await page.getByText('Tap for group info').first().click(); await page.waitForTimeout(1200);
  const row = page.getByTestId('linked-group-row');
  await row.waitFor({ timeout: 8000 });
  ok(/Link to a department/.test(await row.innerText()), 'UI: the row offers linking');
  await row.click();
  await page.getByTestId('link-type-department').waitFor();
  await page.locator('#link-pick').click().catch(() => {});
  await page.keyboard.type('Lk Dept ' + tag);
  await page.waitForTimeout(400);
  await page.getByText(new RegExp('Lk Dept ' + tag + ' · ')).last().click();
  await page.getByTestId('link-save').click();
  await page.waitForTimeout(1200);
  ok(members(grp3).includes(b.uid), 'UI: linking added the department');
  await page.screenshot({ path: OUT + '/linked-groups.png' });
  await page.getByTestId('link-sync').click();
  await page.waitForTimeout(800);
  ok(/Synced/.test(await page.locator('body').innerText()), 'UI: Sync now reports');
  await page.getByTestId('link-remove').click();
  await page.getByRole('alertdialog').getByRole('button').last().click();
  await page.waitForTimeout(1000);
  const lt = sql(`SELECT IFNULL(link_type,'none') FROM chat_rooms WHERE id=${grp3}`);
  ok(lt === 'none', 'UI: Unlink (after the confirm) unlinks');
  await br.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
