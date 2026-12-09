const { chromium, devices } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const c = await b.newContext({ ...devices['Pixel 7'] });
  await c.addInitScript(() => { window.__calls = []; window.ChatHeadBridge = { roomOpened: (id, n, f) => window.__calls.push([id, n, f]) }; });
  const p = await c.newPage();
  const r = await (await fetch('http://localhost:3200/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'admin@credence.test',password:'ProbePass123'})})).json();
  await p.goto('http://localhost:3200/');
  await p.evaluate(([t,u]) => { localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', JSON.stringify(u)); }, [r.token, r.user]);
  await p.goto('http://localhost:3200/chat?bubble=1&room=1179');
  await p.waitForTimeout(5000);
  console.log('after open', JSON.stringify(await p.evaluate(() => window.__calls)));
  await p.evaluate(()=>{const b=[...document.querySelectorAll('button')].find(b=>{const r=b.getBoundingClientRect();return r.width>0&&r.top<80;});b.click();});
  await p.waitForTimeout(1500);
  // open a different chat from the list
  const other = p.locator('button:visible, [role=button]:visible').filter({ hasText: /\S/ }).filter({ hasNotText: 'Abdul Hamid' });
  const names = await p.evaluate(() => [...document.querySelectorAll('button')].filter(b=>b.getBoundingClientRect().width>200).map(b=>b.innerText.split('\n').slice(0,2).join(' / ')).slice(0,8));
  console.log('list', names);
  const target = names.find(n => n && !n.includes('Abdul Hamid'));
  console.log('target', target); await p.screenshot({path:'afterback.png'});
  await p.locator('button:visible').filter({ hasText: target.split(' / ')[1] }).first().click();
  await p.waitForTimeout(2500);
  console.log('after switch', JSON.stringify(await p.evaluate(() => window.__calls)));
  await b.close();
})();
