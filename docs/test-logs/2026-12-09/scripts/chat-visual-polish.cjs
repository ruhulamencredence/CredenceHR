// Checks the chat visual polish: jumbo emoji without a bubble, tight runs (2px) for
// same-sender messages within 3 minutes. Usage: BASE=http://localhost:3200 ROOM=1180 node chat-visual-polish.cjs
const { chromium, devices } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:3200', ROOM = process.env.ROOM || '1180';
(async () => {
  const b = await chromium.launch(); const c = await b.newContext({ ...devices['Pixel 7'] }); const p = await c.newPage();
  const r = await (await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identifier: process.env.USER_ID || 'admin@credence.test', password: process.env.PASS || 'ProbePass123' }) })).json();
  await p.goto(BASE + '/'); await p.evaluate(([t, u]) => { localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u)); }, [r.token, r.user]);
  await p.goto(`${BASE}/chat?bubble=1&room=${ROOM}`); await p.waitForTimeout(5000);
  const rows = await p.evaluate(() => [...document.querySelectorAll('[data-msg-id]')].map(e => getComputedStyle(e).marginBottom));
  const jumbo = await p.locator('[data-testid="chat-jumbo-emoji"]').count();
  console.log({ rows, jumbo, tightRuns: rows.filter(m => m === '2px').length });
  await p.screenshot({ path: 'chat-visual-polish.png' }); await b.close();
})();
