// Signs the app's WebView in with a token from the test server (raw CDP).
const [, , port, token, userJson] = process.argv;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 30 && !target; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  } catch {}
  if (!target) await sleep(1000);
}
if (!target) { console.log('no page target'); process.exit(1); }
console.log('page', target.url);
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0;
const call = (method, params) => new Promise((r) => {
  const my = ++id;
  ws.addEventListener('message', function h(ev) { const m = JSON.parse(ev.data); if (m.id === my) { ws.removeEventListener('message', h); r(m); } });
  ws.send(JSON.stringify({ id: my, method, params }));
});
const expr = `localStorage.setItem('mpr_token', ${JSON.stringify(token)}); localStorage.setItem('mpr_user', ${JSON.stringify(userJson)}); localStorage.setItem('credence_bg_location_consent','declined'); localStorage.setItem('credence_battery_exemption_asked','1'); localStorage.setItem('credence_call_setup_prompt', String(Date.now())); setTimeout(() => location.reload(), 100); 'ok'`;
console.log(JSON.stringify(await call('Runtime.evaluate', { expression: expr })).slice(0, 200));
await sleep(9000);
const closer = `(() => { let n = 0; for (const b of document.querySelectorAll('button,[role=button]')) { const t = (b.textContent || '').trim(); const a = b.getAttribute('aria-label') || ''; if (/^(Not now|Skip|Later|Maybe later|Go to Dashboard|Skip tour|Got it)$/i.test(t) || /^close$/i.test(a)) { b.click(); n++; } } return n; })()`;
for (let i = 0; i < 6; i++) { const r = await call('Runtime.evaluate', { expression: closer, returnByValue: true }); console.log('closed', r.result && r.result.result && r.result.result.value); await sleep(1500); }
ws.close();
