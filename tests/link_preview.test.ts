// Chat link previews (LinkPreviewService.ts): the address guard (SSRF), reading a page, redirects and limits.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { isBlockedAddress, checkUrl, readMeta, fetchLinkPreview, guardedLookup } from "../LinkPreviewService";

test("private, loopback, link-local and reserved addresses are blocked; public ones are not", () => {
  for (const ip of ["127.0.0.1", "127.9.9.9", "10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1", "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:10.1.2.3", "::ffff:7f00:1", "not-an-ip"]) {
    assert.equal(isBlockedAddress(ip), true, ip);
  }
  for (const ip of ["8.8.8.8", "93.184.216.34", "172.32.0.1", "172.15.0.1", "100.63.0.1", "1.1.1.1", "2606:4700:4700::1111"]) {
    assert.equal(isBlockedAddress(ip), false, ip);
  }
});

test("only plain public http(s) addresses pass checkUrl", () => {
  const bad = ["file:///etc/passwd", "ftp://example.com/", "gopher://example.com", "http://localhost/", "http://foo.localhost/", "http://printer.local/", "http://db.internal/", "http://127.0.0.1/", "http://[::1]/", "http://10.0.0.1/", "http://169.254.169.254/latest/meta-data", "http://2130706433/", "http://0x7f.1/", "http://017700000001/", "http://user:pw@example.com/", "http://example.com:8080/", "http://example.com:22/", "javascript:alert(1)", "data:text/html,hi"];
  for (const u of bad) assert.notEqual(checkUrl(new URL(u)), null, u);
  for (const u of ["https://example.com/a?b=1", "http://example.com/", "https://example.com:443/x", "http://example.com:80/"]) assert.equal(checkUrl(new URL(u)), null, u);
});

test("readMeta: Open Graph first, then Twitter, description and <title>; entities decoded; spaces collapsed", () => {
  const og = readMeta(`<html><head><title>Fallback</title><meta property="og:title" content="Q3 &amp; Q4   plan"><meta property="og:description" content='It&#39;s &quot;big&quot; &#x1F600;'><meta property="og:image" content="/img/a.png"><meta property="og:site_name" content="Credence"></head></html>`);
  assert.deepEqual(og, { title: "Q3 & Q4 plan", description: 'It\'s "big" 😀', siteName: "Credence", image: "/img/a.png" });
  const tw = readMeta(`<meta name="twitter:title" content="T"><meta name="twitter:description" content="D"><meta name="twitter:image" content="https://x/y.jpg">`);
  assert.equal(tw.title, "T"); assert.equal(tw.description, "D"); assert.equal(tw.image, "https://x/y.jpg");
  const plain = readMeta(`<title> Just a title </title><meta name="description" content="Plain">`);
  assert.equal(plain.title, "Just a title"); assert.equal(plain.description, "Plain");
  const none = readMeta("<html><body>hi</body></html>");
  assert.equal(none.title, null); assert.equal(none.description, null);
  assert.equal(readMeta(`<meta property="og:title" content="${"x".repeat(500)}">`).title!.length, 200);
});

function serve(handler: http.RequestListener): Promise<{ base: string; close: () => void; hits: string[] }> {
  const hits: string[] = [];
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      hits.push(req.url || "");
      handler(req, res);
    });
    srv.listen(0, "127.0.0.1", () => resolve({ base: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => srv.close(), hits }));
  });
}
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("fetchLinkPreview (guard off, local server): title, text, a picture as a data URI, relative image, redirect", async () => {
  const s = await serve((req, res) => {
    if (req.url === "/img.png") { res.writeHead(200, { "content-type": "image/png" }); return res.end(PNG); }
    if (req.url === "/old") { res.writeHead(301, { location: "/page" }); return res.end(); }
    if (req.url === "/text") { res.writeHead(200, { "content-type": "text/plain" }); return res.end("plain"); }
    if (req.url === "/big") { res.writeHead(200, { "content-type": "text/html" }); res.write("<title>Big</title>"); return res.end("x".repeat(2 * 1024 * 1024)); }
    if (req.url === "/loop") { res.writeHead(302, { location: "/loop" }); return res.end(); }
    if (req.url === "/bigimg") { res.writeHead(200, { "content-type": "image/png" }); return res.end(Buffer.alloc(400 * 1024)); }
    if (req.url === "/withbigimg") { res.writeHead(200, { "content-type": "text/html" }); return res.end(`<meta property="og:title" content="Has big picture"><meta property="og:image" content="/bigimg">`); }
    if (req.url === "/none") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<html><body>nothing</body></html>"); }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<html><head><meta property="og:title" content="Hello"><meta property="og:description" content="World"><meta property="og:image" content="/img.png"></head></html>`);
  });
  try {
    const ok = await fetchLinkPreview(s.base + "/page", { openForTests: true });
    assert.equal(ok?.title, "Hello"); assert.equal(ok?.description, "World"); assert.match(ok?.image || "", /^data:image\/png;base64,/); assert.equal(ok?.siteName, "127.0.0.1");
    assert.equal((await fetchLinkPreview(s.base + "/old", { openForTests: true }))?.title, "Hello", "follows a redirect");
    assert.equal(await fetchLinkPreview(s.base + "/text", { openForTests: true }), null, "not HTML");
    assert.equal(await fetchLinkPreview(s.base + "/none", { openForTests: true }), null, "nothing to show");
    assert.equal((await fetchLinkPreview(s.base + "/big", { openForTests: true }))?.title, "Big", "a huge page is cut, the head still read");
    const big = await fetchLinkPreview(s.base + "/withbigimg", { openForTests: true });
    assert.equal(big?.title, "Has big picture"); assert.equal(big?.image, null, "a picture over 250 KB is left out");
    await assert.rejects(fetchLinkPreview(s.base + "/loop", { openForTests: true }), /redirects/);
  } finally { s.close(); }
});

test("with the guard on, local and private addresses are never opened", async () => {
  const s = await serve((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(`<title>secret</title>`); });
  try {
    for (const u of [s.base + "/", "http://127.0.0.1/", "http://localhost/", "http://[::1]/", "http://169.254.169.254/latest/meta-data/", "http://10.0.0.1/", "http://2130706433/"]) {
      await assert.rejects(fetchLinkPreview(u), undefined, u);
    }
    assert.deepEqual(s.hits, [], "the local server was never reached");
  } finally { s.close(); }
});

test("the connect-time lookup refuses a name that resolves to a private address (DNS rebinding), and passes a public one through", async () => {
  const ask = (host: string, all: boolean) => new Promise<any>((resolve) => guardedLookup(host, { all }, (err: any, a: any, f: any) => resolve({ err, a, f })));
  for (const all of [false, true]) {
    const r = await ask("localhost", all); // /etc/hosts: 127.0.0.1 and/or ::1
    assert.match(String(r.err?.message), /Blocked address/, `localhost all=${all}`);
  }
  const r2 = await ask("127.0.0.1", true);
  assert.match(String(r2.err?.message), /Blocked address/);
  const ok = await ask("8.8.8.8", false); // an address literal resolves to itself
  assert.equal(ok.err, null); assert.equal(ok.a, "8.8.8.8");
});
