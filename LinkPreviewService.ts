/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Link previews for Chat (ChatRoutes.ts GET /api/chat/link-preview): the server
// opens a link someone pasted and reads its title, description and picture.
//
// A server that opens addresses people give it can be turned against its own
// network (SSRF), so every request here is guarded:
//   - only http / https, only ports 80 and 443, no user:password in the address;
//   - the address is resolved by OUR lookup, which refuses loopback, private,
//     link-local (cloud metadata 169.254.x), shared, multicast and reserved
//     ranges — checked at connect time, so a name that changes its answer
//     between the check and the connection (DNS rebinding) is still refused;
//   - an address written as an IP is checked the same way;
//   - redirects are followed by hand (at most 3) and every hop is checked again;
//   - 4 seconds, 512 KB of page / 250 KB of picture, and only HTML / images.
// The result is kept in chat_link_previews (a week; a miss a day).

import dns from "dns";
import net from "net";
import http from "http";
import https from "https";
import crypto from "crypto";

export interface LinkPreview {
  url: string;
  title: string | null;
  description: string | null;
  siteName: string | null;
  image: string | null; // a data: URI, so the viewer's browser never calls the other site
}

const MAX_PAGE = 512 * 1024;
const MAX_IMAGE = 250 * 1024;
const TIMEOUT_MS = 4000;
const MAX_REDIRECTS = 3;

// ---- the guard --------------------------------------------------------------
function v4Blocked(a: number, b: number, c: number): boolean {
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}
export function isBlockedAddress(ip: string): boolean {
  const v = net.isIP(ip);
  if (v === 4) {
    const [a, b, c] = ip.split(".").map(Number);
    return v4Blocked(a, b, c);
  }
  if (v === 6) {
    const s = ip.toLowerCase();
    if (s === "::" || s === "::1") return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (mapped) return isBlockedAddress(mapped[1]);
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(s);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16), lo = parseInt(mappedHex[2], 16);
      return v4Blocked(hi >> 8, hi & 255, lo >> 8);
    }
    if (/^f[cd]/.test(s) || /^fe[89ab]/.test(s) || s.startsWith("ff") || s.startsWith("2001:db8") || s.startsWith("64:ff9b")) return true;
    return false;
  }
  return true; // not an address at all
}

// dns.lookup that only ever answers with public addresses.
export function guardedLookup(hostname: string, options: any, callback: any) {
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
    if (err) return callback(err);
    const list = (addrs || []) as dns.LookupAddress[];
    if (!list.length || list.some((a) => isBlockedAddress(a.address))) return callback(new Error("Blocked address"));
    if (options && options.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}

export function checkUrl(u: URL): string | null {
  if (u.protocol !== "http:" && u.protocol !== "https:") return "Only http and https links.";
  if (u.username || u.password) return "Links with a user name are not previewed.";
  if (u.port && u.port !== "80" && u.port !== "443") return "Only the standard web ports.";
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return "Not a public address.";
  if (net.isIP(host) && isBlockedAddress(host)) return "Not a public address.";
  return null;
}

interface Got {
  status: number;
  type: string;
  body: Buffer;
  finalUrl: URL;
}
// `open` switches the guard off — for the unit test against a local server only;
// the route never passes it.
function getGuarded(url: URL, maxBytes: number, accept: string, hops = 0, open = false): Promise<Got> {
  return new Promise((resolve, reject) => {
    const bad = open ? (url.protocol === "http:" || url.protocol === "https:" ? null : "Only http and https links.") : checkUrl(url);
    if (bad) return reject(new Error(bad));
    const lib = url.protocol === "https:" ? https : http;
    const req = lib.get(
      url,
      {
        ...(open ? {} : { lookup: guardedLookup as any }),
        agent: false,
        headers: { "user-agent": "Mozilla/5.0 (compatible; CredenceHR-LinkPreview/1.0)", accept, "accept-language": "en" }
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (hops >= MAX_REDIRECTS) return reject(new Error("Too many redirects"));
          let next: URL;
          try {
            next = new URL(res.headers.location, url);
          } catch {
            return reject(new Error("Bad redirect"));
          }
          return getGuarded(next, maxBytes, accept, hops + 1, open).then(resolve, reject);
        }
        const type = String(res.headers["content-type"] || "").toLowerCase();
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          chunks.push(c);
          if (size > maxBytes) {
            req.destroy();
            resolve({ status, type, body: Buffer.concat(chunks).subarray(0, maxBytes), finalUrl: url });
          }
        });
        res.on("end", () => resolve({ status, type, body: Buffer.concat(chunks), finalUrl: url }));
        res.on("error", reject);
      }
    );
    req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error("Timed out")));
    req.on("error", reject);
    setTimeout(() => req.destroy(new Error("Timed out")), TIMEOUT_MS * 2).unref();
  });
}

// ---- reading the page ---------------------------------------------------------
const decode = (s: string) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Math.min(Number(d), 0x10ffff)))
    .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
const clean = (s: string | undefined, max: number): string | null => {
  const t = decode(String(s || "")).replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};

export function readMeta(html: string): { title: string | null; description: string | null; siteName: string | null; image: string | null } {
  const head = html.slice(0, MAX_PAGE);
  const meta: Record<string, string> = {};
  for (const tag of head.match(/<meta\b[^>]*>/gi) || []) {
    const attrs: Record<string, string> = {};
    for (const m of tag.matchAll(/([a-zA-Z:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
    const key = (attrs.property || attrs.name || "").toLowerCase();
    if (key && attrs.content !== undefined && !(key in meta)) meta[key] = attrs.content;
  }
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1];
  return {
    title: clean(meta["og:title"] || meta["twitter:title"] || titleTag, 200),
    description: clean(meta["og:description"] || meta["twitter:description"] || meta["description"], 300),
    siteName: clean(meta["og:site_name"], 100),
    image: meta["og:image"] || meta["og:image:url"] || meta["twitter:image"] || null
  };
}

const IMAGE_TYPES = /^(image\/(jpeg|png|webp|gif))\b/;

export async function fetchLinkPreview(rawUrl: string, opts: { openForTests?: boolean } = {}): Promise<LinkPreview | null> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const open = !!opts.openForTests;
  const got = await getGuarded(url, MAX_PAGE, "text/html,application/xhtml+xml", 0, open);
  if (got.status < 200 || got.status >= 300 || !/^(text\/html|application\/xhtml)/.test(got.type)) return null;
  const m = readMeta(got.body.toString("utf8"));
  if (!m.title && !m.description) return null;
  let image: string | null = null;
  if (m.image) {
    try {
      const img = await getGuarded(new URL(m.image, got.finalUrl), MAX_IMAGE, "image/*", 0, open);
      const type = IMAGE_TYPES.exec(img.type)?.[1];
      if (img.status === 200 && type && img.body.length > 0 && img.body.length < MAX_IMAGE) image = `data:${type};base64,${img.body.toString("base64")}`;
    } catch {
      // no picture is fine — the card shows the text
    }
  }
  return { url: got.finalUrl.toString(), title: m.title, description: m.description, siteName: m.siteName || got.finalUrl.hostname.replace(/^www\./, ""), image };
}

export const linkHash = (url: string) => crypto.createHash("sha1").update(url).digest("hex");
