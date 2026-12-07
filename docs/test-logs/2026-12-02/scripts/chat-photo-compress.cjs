// Chat R2-A2: a big photo is made smaller on the device before it goes up (src/lib/imageCompress.ts).
//   1 big JPEG (4000x3000, several MB)   stored as a JPEG no wider than 2048 px and much smaller
//   2 big PNG (2600x1800 noise)           stored as a .jpg (white where it was clear), much smaller
//   3 small image (< 300 KB)              stored untouched, byte for byte
//   4 GIF above the size limit            stored untouched (animation kept)
//   5 a file that is not an image (pdf)   stored untouched
// Chromium; dev server on :3200.
const { chromium } = require('/opt/node-tools/node_modules/playwright/index.js');
const { execSync } = require('child_process');
const fs = require('fs');
const crypto = require('crypto');
const B = process.env.BASE || 'http://localhost:3200';
const OUT = process.argv[2] || '/tmp';
const sql = (q) => execSync(`mysql --default-character-set=utf8mb4 -h127.0.0.1 -ucred -pcredpass admin_ui -N -e ${JSON.stringify(q)}`, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const PASS = 'Cmp#2026pass';
const J = { 'content-type': 'application/json' };
const login = async (i, p) => (await (await fetch(B + '/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ identifier: i, password: p }) })).json());
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const api = (tok, p, method, body) => fetch(B + p, { method: method || 'GET', headers: { ...J, authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }));
async function person(SA, tag, n) {
  const email = `cmp.${n}.${tag}@credence.test`;
  const dept = Number(sql('SELECT MIN(id) FROM departments'));
  const e = await (await fetch(B + '/api/employees', { method: 'POST', headers: { ...J, authorization: 'Bearer ' + SA }, body: JSON.stringify({ name: `Cmp ${n} ${tag}`, designation: 'Engineer', department_id: dept, joining_date: '2024-01-01', email, create_login: true, login_email: email, login_password: PASS }) })).json();
  const uid = Number(sql(`SELECT user_id FROM all_employees WHERE id=${e.id}`));
  sql(`UPDATE users SET must_change_password=0, can_use_chat=1 WHERE id=${uid}`);
  return { uid, name: `Cmp ${n} ${tag}`, auth: await login(email, PASS) };
}
const dims = (file) => execSync(`ffprobe -v error -select_streams v:0 -show_entries stream=width,height,codec_name -of csv=p=0 ${file}`).toString().trim().split(',');
(async () => {
  const SA = await login('admin@credence.test', 'ProbePass123');
  const tag = Date.now().toString(36).slice(-5);
  const a = await person(SA.token, tag, 'a'), bb = await person(SA.token, tag, 'b');
  const room = (await api(a.auth.token, '/api/chat/rooms', 'POST', { type: 'direct', memberIds: [bb.uid] })).j.id;
  const bro = await chromium.launch();
  const ctx = await bro.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(([t, u]) => {
    localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u));
    for (let i = 0; i < 900; i++) localStorage.setItem(`credence_webpush_snooze_${i}`, String(Date.now() + 9e9));
    localStorage.setItem('chr_feedback_snooze', String(Date.now() + 9e9));
    try { sessionStorage.setItem('chr_boot_intro_played', '1'); } catch {}
  }, [a.auth.token, a.auth.user]);
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.addLocatorHandler(p.getByText('How do you like the app?'), async () => { await p.getByRole('button', { name: 'Later' }).click(); });
  await p.goto(B + '/chat'); await p.waitForTimeout(3000);
  await p.getByText(bb.name).first().click(); await p.waitForTimeout(1500);

  // Make the test pictures inside the browser (noise = does not compress by itself).
  const make = (w, h, type, q) => p.evaluate(async ([w, h, type, q]) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
    const img = g.createImageData(w, h);
    for (let i = 0; i < img.data.length; i += 4) { const n = (Math.random() * 255) | 0; img.data[i] = n; img.data[i + 1] = (n * 7) & 255; img.data[i + 2] = 255 - n; img.data[i + 3] = 255; }
    g.putImageData(img, 0, 0);
    const blob = await new Promise((r) => c.toBlob(r, type, q));
    const buf = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return btoa(s);
  }, [w, h, type, q]);
  const sendFile = async (file) => {
    const before = Number(sql(`SELECT COALESCE(MAX(id),0) FROM chat_messages WHERE room_id=${room}`));
    await p.locator('input[type=file]').first().setInputFiles(file);
    const dlg = p.getByRole('dialog', { name: 'Send files' }); await dlg.waitFor({ timeout: 8000 });
    await dlg.getByRole('button', { name: /^Send/ }).last().click();
    for (let i = 0; i < 60; i++) { await p.waitForTimeout(500); const id = Number(sql(`SELECT COALESCE(MAX(id),0) FROM chat_messages WHERE room_id=${room}`)); if (id > before) break; }
    const row = sql(`SELECT attachment_path, attachment_filename, attachment_mimetype FROM chat_messages WHERE room_id=${room} AND id>${before} ORDER BY id DESC LIMIT 1`).split('\t');
    const full = '/home/user/CredenceHR/uploads/chat/' + row[0].replace(/^([a-z]+)\//, '$1/');
    return { path: row[0], name: row[1], mime: row[2], file: full, size: fs.statSync(full).size, sha: crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex') };
  };
  const keep = (name, mimeType, buffer) => ({ name, mimeType, buffer });

  console.log('--- 1 big JPEG');
  const jb = Buffer.from(await make(4000, 3000, 'image/jpeg', 0.95), 'base64');
  const r1 = await sendFile(keep('holiday.jpg', 'image/jpeg', jb));
  const d1 = dims(r1.file);
  console.log(`   original ${(jb.length / 1048576).toFixed(1)} MB -> stored ${(r1.size / 1048576).toFixed(2)} MB, ${d1[1]}x${d1[2]}`);
  ok(r1.mime === 'image/jpeg' && Number(d1[1]) <= 2048 && Number(d1[2]) <= 2048 && Number(d1[1]) >= 2000, 'stored as a JPEG, longest side 2048 px (' + d1[1] + 'x' + d1[2] + ')');
  ok(r1.size < jb.length * 0.9, 'and smaller than what was picked');
  console.log('--- 2 big PNG');
  const pb = Buffer.from(await make(2600, 1800, 'image/png'), 'base64');
  const r2 = await sendFile(keep('screenshot.png', 'image/png', pb));
  const d2 = dims(r2.file);
  console.log(`   original ${(pb.length / 1048576).toFixed(1)} MB -> stored ${(r2.size / 1048576).toFixed(2)} MB, ${d2[1]}x${d2[2]}`);
  ok(r2.mime === 'image/jpeg' && /\.jpg$/.test(r2.name) && d2[0] === 'mjpeg' && Number(d2[1]) <= 2048, 'a PNG goes up as screenshot.jpg (' + r2.name + ')');
  ok(r2.size < pb.length * 0.5, 'and much smaller');
  console.log('--- 3 small image');
  const sb = Buffer.from(await make(300, 200, 'image/jpeg', 0.7), 'base64');
  const r3 = await sendFile(keep('small.jpg', 'image/jpeg', sb));
  ok(sb.length < 300 * 1024 && r3.sha === crypto.createHash('sha256').update(sb).digest('hex') && r3.name === 'small.jpg', 'a small picture is stored untouched (' + sb.length + ' bytes)');
  console.log('--- 4 GIF');
  const gif = Buffer.concat([Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;', 'binary'), crypto.randomBytes(400 * 1024)]);
  const r4 = await sendFile(keep('anim.gif', 'image/gif', gif));
  ok(r4.mime === 'image/gif' && r4.sha === crypto.createHash('sha256').update(gif).digest('hex'), 'a GIF is stored untouched');
  console.log('--- 5 not an image');
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), crypto.randomBytes(500 * 1024)]);
  const r5 = await sendFile(keep('report.pdf', 'application/pdf', pdf));
  ok(r5.sha === crypto.createHash('sha256').update(pdf).digest('hex') && r5.name === 'report.pdf', 'a PDF is stored untouched');
  ok(errs.length === 0, 'no page errors ' + JSON.stringify(errs.slice(0, 2)));
  await bro.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})();
