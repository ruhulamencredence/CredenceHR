/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Link previews for Notices: a YouTube link becomes a card with the video's
// thumbnail and title, any other web page a card with its own picture, title
// and description (its og: / twitter: tags) — like WhatsApp / Facebook.
//
// The composer asks GET /api/notices/link-preview (NoticeRoutes.ts) while
// writing; the cards picked are saved with the notice (notices.link_previews)
// so readers never wait on, or reach out to, the other site.
//
// Fetching a page someone typed is a server-side request to an address the
// user chose, so it is fenced in (see 04-security.md):
//   - http / https only, ports 80 / 443, no user:password@ in the address;
//   - every address the name resolves to must be public — loopback, private,
//     link-local, CGNAT, multicast and reserved ranges (v4 and v6) are refused,
//     and the check runs inside the socket's own lookup, so the address that
//     was checked is the one connected to (no DNS-rebinding gap);
//   - at most 3 redirects, each checked again; 6 s per request; 512 KB read;
//     only text/html is parsed; nothing from the page is run or stored as HTML.

import http from "http";
import https from "https";
import dns from "dns";
import net from "net";

export interface LinkPreview {
  kind: "youtube" | "web";
  url: string;
  title: string | null;
  description: string | null;
  image: string | null;
  site: string | null;
  video_id?: string;
}

export const MAX_LINK_PREVIEWS = 2;
const TIMEOUT_MS = 6000;
const MAX_BYTES = 512 * 1024;
const UA = "Mozilla/5.0 (compatible; CredenceHR-LinkPreview/1.0)";

// ---- addresses -------------------------------------------------------------

function ipv4Blocked(ip: string): boolean {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return true;
  const [a, b] = p;
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 || // this-net, private, loopback, multicast / reserved
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local (cloud metadata)
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (p[2] === 0 || p[2] === 2)) ||
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && p[2] === 100) ||
    (a === 203 && b === 0 && p[2] === 113)
  );
}
export function addressBlocked(ip: string): boolean {
  const v = net.isIP(ip);
  if (v === 4) return ipv4Blocked(ip);
  if (v !== 6) return true;
  const s = ip.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (mapped) return ipv4Blocked(mapped[1]);
  return (
    s === "::" || s === "::1" ||
    /^fe[89ab]/.test(s) || // link-local
    /^f[cd]/.test(s) || // unique local
    /^ff/.test(s) || // multicast
    s.startsWith("64:ff9b:") || s.startsWith("2001:db8") || s.startsWith("100:")
  );
}

// The socket's own DNS lookup: refuses the connection if any answer is not public.
const guardedLookup: any = (hostname: string, options: any, cb: any) => {
  dns.lookup(hostname, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    const list = (addrs || []) as dns.LookupAddress[];
    if (!list.length || list.some((a) => addressBlocked(a.address))) {
      return cb(Object.assign(new Error("That address is not a public website."), { code: "EBLOCKED" }));
    }
    if (options && options.all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
};

function checkUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(String(raw || "").trim());
  } catch {
    throw new Error("That isn't a web address.");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("Only http(s) links get a preview.");
  if (u.username || u.password) throw new Error("Links with a user name or password don't get a preview.");
  if (u.port && !["80", "443"].includes(u.port)) throw new Error("Only links on the normal web ports get a preview.");
  if (net.isIP(u.hostname.replace(/^\[|\]$/g, "")) && addressBlocked(u.hostname.replace(/^\[|\]$/g, ""))) {
    throw new Error("That address is not a public website.");
  }
  if (raw.length > 2000) throw new Error("That link is too long.");
  return u;
}

// One GET, following up to 3 redirects (each checked again). Returns the body
// (up to MAX_BYTES), its content type and the final address.
function getPage(start: URL, accept: string): Promise<{ body: string; type: string; finalUrl: URL }> {
  return new Promise((resolve, reject) => {
    let hops = 0;
    const go = (u: URL) => {
      const lib = u.protocol === "https:" ? https : http;
      const req = lib.request(
        u,
        { method: "GET", lookup: guardedLookup, timeout: TIMEOUT_MS, headers: { "User-Agent": UA, Accept: accept, "Accept-Language": "bn,en;q=0.8" } },
        (res) => {
          const code = res.statusCode || 0;
          if (code >= 300 && code < 400 && res.headers.location) {
            res.resume();
            if (++hops > 3) return reject(new Error("Too many redirects."));
            try {
              return go(checkUrl(new URL(res.headers.location, u).toString()));
            } catch (e) {
              return reject(e);
            }
          }
          if (code < 200 || code >= 300) {
            res.resume();
            return reject(new Error(`The site answered ${code}.`));
          }
          const type = String(res.headers["content-type"] || "").toLowerCase();
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size <= MAX_BYTES) chunks.push(c);
            else res.destroy();
          });
          const done = () => resolve({ body: Buffer.concat(chunks).toString("utf8"), type, finalUrl: u });
          res.on("end", done);
          res.on("close", done);
          res.on("error", reject);
        }
      );
      req.on("timeout", () => req.destroy(new Error("The site took too long to answer.")));
      req.on("error", reject);
      req.end();
    };
    go(start);
  });
}

// ---- parsing ---------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
/** Plain text only: no tags, no control characters, trimmed to `max`. */
export const plainText = (v: any, max: number): string | null => {
  const s = decode(String(v ?? ""))
    .replace(/<[^>]*>/g, " ")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s ? (s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s) : null;
};
function metaTags(html: string): Map<string, string> {
  const head = html.slice(0, 200000);
  const out = new Map<string, string>();
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const key = /\b(?:property|name|itemprop)\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1]?.toLowerCase();
    const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const val = content ? content[1] ?? content[2] ?? content[3] ?? "" : "";
    if (key && val && !out.has(key)) out.set(key, val);
  }
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1];
  if (title && !out.has("<title>")) out.set("<title>", title);
  return out;
}
/** An https picture address (http pictures are blocked on an https page). */
const httpsImage = (v: any, base?: URL): string | null => {
  try {
    const u = base ? new URL(String(v || ""), base) : new URL(String(v || ""));
    if (u.protocol !== "https:" || u.username || u.password || u.toString().length > 1000) return null;
    return u.toString();
  } catch {
    return null;
  }
};

// ---- YouTube ---------------------------------------------------------------

export function youtubeId(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\.|^m\.|^music\./, "");
  let id: string | null = null;
  if (host === "youtu.be") id = u.pathname.split("/")[1] || null;
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (u.pathname === "/watch") id = u.searchParams.get("v");
    else {
      const m = /^\/(?:shorts|embed|live|v)\/([^/?#]+)/.exec(u.pathname);
      id = m ? m[1] : null;
    }
  }
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}

async function youtubePreview(url: string, id: string): Promise<LinkPreview> {
  let title: string | null = null;
  let site: string | null = "YouTube";
  try {
    const o = await getPage(new URL(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`), "application/json");
    const j = JSON.parse(o.body);
    title = plainText(j.title, 200);
    if (j.author_name) site = plainText(`YouTube · ${j.author_name}`, 80);
  } catch {
    // No title (private video, or YouTube not reachable) — the thumbnail still shows.
  }
  return { kind: "youtube", url, video_id: id, title, description: null, image: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, site };
}

/** A web page's card from its HTML (its og: / twitter: tags, else <title>). */
export function webPreviewFromHtml(html: string, url: string, finalUrl: URL): LinkPreview {
  const m = metaTags(html);
  const pick = (...keys: string[]) => keys.map((k) => m.get(k)).find((x) => x && x.trim()) || null;
  const v: LinkPreview = {
    kind: "web",
    url,
    title: plainText(pick("og:title", "twitter:title", "<title>"), 200),
    description: plainText(pick("og:description", "twitter:description", "description"), 300),
    image: httpsImage(pick("og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"), finalUrl),
    site: plainText(pick("og:site_name", "application-name") || finalUrl.hostname.replace(/^www\./, ""), 80)
  };
  if (!v.title && !v.image) throw new Error("That page has no title or picture to show.");
  return v;
}

// ---- entry points ----------------------------------------------------------

const cache = new Map<string, { at: number; v: LinkPreview }>();

/** The card for one link (cached for an hour). Throws a readable message when there is none. */
export async function fetchLinkPreview(raw: string): Promise<LinkPreview> {
  const u = checkUrl(raw);
  const url = u.toString();
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < 3600_000) return hit.v;
  let v: LinkPreview;
  const yt = youtubeId(url);
  if (yt) v = await youtubePreview(url, yt);
  else {
    const page = await getPage(u, "text/html,application/xhtml+xml");
    if (!/text\/html|application\/xhtml/.test(page.type)) throw new Error("That link isn't a web page.");
    v = webPreviewFromHtml(page.body, url, page.finalUrl);
  }
  if (cache.size > 300) cache.delete(cache.keys().next().value as string);
  cache.set(url, { at: Date.now(), v });
  return v;
}

/**
 * The cards sent with a notice, made safe to keep: at most two, plain text
 * only, http(s) links, https pictures; a YouTube card's picture is always
 * YouTube's own thumbnail for its video id. Returns JSON or null.
 */
export function cleanLinkPreviews(input: any): string | null {
  let list: any[] = input;
  if (typeof input === "string") {
    try {
      list = JSON.parse(input);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(list)) return null;
  const out: LinkPreview[] = [];
  for (const x of list) {
    if (out.length >= MAX_LINK_PREVIEWS || !x || typeof x !== "object") continue;
    let url: string;
    try {
      const u = new URL(String(x.url || ""));
      if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || u.toString().length > 2000) continue;
      url = u.toString();
    } catch {
      continue;
    }
    if (out.some((o) => o.url === url)) continue;
    const yt = youtubeId(url);
    if (x.kind === "youtube" || yt) {
      if (!yt) continue;
      out.push({ kind: "youtube", url, video_id: yt, title: plainText(x.title, 200), description: null, image: `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`, site: plainText(x.site, 80) || "YouTube" });
    } else {
      const title = plainText(x.title, 200), image = httpsImage(x.image);
      if (!title && !image) continue;
      out.push({ kind: "web", url, title, description: plainText(x.description, 300), image, site: plainText(x.site, 80) });
    }
  }
  return out.length ? JSON.stringify(out) : null;
}

/** notices.link_previews -> the cards (re-cleaned on the way out too). */
export function parseLinkPreviews(stored: any): LinkPreview[] {
  const s = stored ? cleanLinkPreviews(stored) : null;
  return s ? JSON.parse(s) : [];
}
