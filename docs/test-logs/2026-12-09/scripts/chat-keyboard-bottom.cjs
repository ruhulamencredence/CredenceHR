const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 380, height: 760 } });
  const r = await (await fetch('http://localhost:3200/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'admin@credence.test',password:'ProbePass123'})})).json();
  await p.goto('http://localhost:3200/');
  await p.evaluate(([t,u]) => { localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u)); }, [r.token, r.user]);
  await p.goto('http://localhost:3200/chat?bubble=1&room=1179');
  await p.waitForTimeout(6000);
  const gap = () => p.evaluate(() => { const els=[...document.querySelectorAll('*')].filter(e=>e.scrollHeight>e.clientHeight+50 && getComputedStyle(e).overflowY.match(/auto|scroll/)); const e=els.sort((a,b)=>b.scrollHeight-a.scrollHeight)[0]; return e? Math.round(e.scrollHeight-e.scrollTop-e.clientHeight)+' h='+e.clientHeight : 'none'; });
  console.log('before', await gap());
  await p.setViewportSize({ width: 380, height: 420 });
  await p.waitForTimeout(800);
  console.log('after shrink', await gap());
  await p.screenshot({ path: 'after.png' });
  await b.close();
})();
