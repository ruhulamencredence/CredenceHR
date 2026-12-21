// Signs the app's WebView in with a token from the test server (CDP).
import { chromium } from 'playwright-core';
const [, , wsPort, token, userJson] = process.argv;
const b = await chromium.connectOverCDP(`http://127.0.0.1:${wsPort}`);
const ctx = b.contexts()[0];
let page = ctx.pages()[0];
for (let i = 0; !page && i < 20; i++) { await new Promise((r) => setTimeout(r, 500)); page = ctx.pages()[0]; }
await page.evaluate(([t, u]) => { localStorage.setItem('mpr_token', t); localStorage.setItem('mpr_user', u); }, [token, userJson]);
await page.reload();
await new Promise((r) => setTimeout(r, 12000));
console.log('url', page.url());
await b.close().catch(() => {});
