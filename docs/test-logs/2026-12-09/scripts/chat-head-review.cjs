const { chromium, devices } = require('playwright');
const jwt = require('/home/user/nf/node_modules/jsonwebtoken');
const { execSync } = require('child_process');
const lastRead = () => Number(execSync(`mysql -ucred -pcredpass admin_ui -N -e "select coalesce(last_read_message_id,0) from chat_room_reads where room_id=1179 and user_id=1" 2>/dev/null`).toString().trim() || 0);
(async () => {
  const hamid = (await (await fetch('http://localhost:3200/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'hamid.guard@credence.test',password:'ProbePass123'})})).json()).token;
  const send = async (t) => (await (await fetch('http://localhost:3200/api/chat/rooms/1179/messages', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + hamid }, body: JSON.stringify({ content: t }) })).json()).id;
  const b = await chromium.launch();
  const c = await b.newContext({ ...devices['Pixel 7'] });
  await c.addInitScript(() => { window.__calls = []; window.ChatHeadBridge = { roomOpened: (...a) => window.__calls.push(['open', ...a]), roomClosed: () => window.__calls.push(['closed']) }; });
  const p = await c.newPage();
  const r = await (await fetch('http://localhost:3200/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'admin@credence.test',password:'ProbePass123'})})).json();
  await p.goto('http://localhost:3200/');
  await p.evaluate(([t,u]) => { localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u)); }, [r.token, r.user]);
  await p.goto('http://localhost:3200/chat?bubble=1&room=1179');
  await p.waitForTimeout(5000);
  // 1. visible: read right away
  const m1 = await send('visible msg ' + Date.now()); await p.waitForTimeout(2000);
  console.log('1 visible: read up to', lastRead(), '>= msg', m1, lastRead() >= m1 ? 'PASS' : 'FAIL');
  // 2. folded (chat head hidden): not read
  await p.evaluate(() => { window.__chatHeadHidden = true; window.dispatchEvent(new Event('chathead-visibility')); });
  const m2 = await send('hidden msg ' + Date.now()); await p.waitForTimeout(2000);
  console.log('2 hidden: read up to', lastRead(), '< msg', m2, lastRead() < m2 ? 'PASS' : 'FAIL');
  // 3. shown again: now read
  await p.evaluate(() => { window.__chatHeadHidden = false; window.dispatchEvent(new Event('chathead-visibility')); });
  await p.waitForTimeout(2000);
  console.log('3 shown again: read up to', lastRead(), '>= msg', m2, lastRead() >= m2 ? 'PASS' : 'FAIL');
  // 4. ← back: roomClosed
  await p.evaluate(()=>{const b=[...document.querySelectorAll('button')].find(b=>{const r=b.getBoundingClientRect();return r.width>0&&r.top<80;});b.click();});
  await p.waitForTimeout(1200);
  const calls = await p.evaluate(() => window.__calls);
  console.log('4 back:', JSON.stringify(calls.slice(-1)), calls.some(x => x[0]==='closed') ? 'PASS' : 'FAIL');
  // 5. saveFile bridge used by Download
  await c.addInitScript(() => {});
  const saved = await p.evaluate(async () => {
    window.ChatHeadBridge.saveFile = (n, m, d) => { window.__saved = [n, m, d.length]; return true; };
    const mod = await import('/src/lib/saveFile.ts');
    await mod.saveBlobCrossPlatform(new Blob(['hello world'], { type: 'text/plain' }), 'note.txt');
    return window.__saved;
  });
  console.log('5 download → bridge:', JSON.stringify(saved), saved && saved[0]==='note.txt' && saved[2]>0 ? 'PASS' : 'FAIL');
  await b.close();
})();
