/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// POST /api/boot-batch — the app's opening reads in one request (Speed step
// ka). The app sends the list of read-only addresses Home is about to ask for
// (src/lib/bootBatchPaths.ts); this server asks itself for each one over
// 127.0.0.1, with the caller's own token, company and device headers, and
// returns all the answers together. Every address still goes through its own
// route and its own permission checks, exactly as if the app had asked for it
// directly — this only saves the phone ~20 round trips on a slow connection.

import http from "http";
import { BOOT_BATCH_MAX, bootBatchPath } from "./src/lib/bootBatchPaths";

const PASS_HEADERS = ["authorization", "x-company-id", "x-company-scope", "user-agent", "accept-language"];
const KEEP_HEADERS = ["content-type", "x-session-ended", "x-account-blocked", "x-device-revoked"];
const MAX_BODY = 2 * 1024 * 1024;

interface Item {
  url: string;
  status: number;
  headers: Record<string, string>;
  body: string;
}

function askSelf(port: number, url: string, headers: Record<string, string>): Promise<Item | null> {
  return new Promise((resolve) => {
    const r = http.request({ host: "127.0.0.1", port, path: url, method: "GET", headers, timeout: 15000 }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY) {
          // Too big to carry here: the app asks for it on its own.
          res.destroy();
          resolve(null);
          return;
        }
        chunks.push(c);
      });
      res.on("end", () => {
        const keep: Record<string, string> = {};
        for (const h of KEEP_HEADERS) if (res.headers[h]) keep[h] = String(res.headers[h]);
        resolve({ url, status: res.statusCode || 500, headers: keep, body: Buffer.concat(chunks).toString("utf8") });
      });
      res.on("error", () => resolve(null));
    });
    r.on("timeout", () => r.destroy());
    r.on("error", () => resolve(null));
    r.end();
  });
}

export function registerBootBatchRoutes(app: any, deps: { authenticateToken: any; port: () => number }) {
  app.post("/api/boot-batch", deps.authenticateToken, async (req: any, res: any) => {
    const port = deps.port();
    const raw: unknown[] = Array.isArray(req.body?.urls) ? req.body.urls : [];
    const urls = [...new Set(raw.filter((u): u is string => typeof u === "string" && !!bootBatchPath(u)))].slice(0, BOOT_BATCH_MAX);
    if (!port || !urls.length) return res.json({ items: [] });
    const headers: Record<string, string> = { accept: "application/json", "x-boot-batch": "1" };
    for (const h of PASS_HEADERS) if (req.headers[h]) headers[h] = String(req.headers[h]);
    // The answers see the phone's own address, not 127.0.0.1 (Active Users,
    // "trust proxy" in server.ts takes the last X-Forwarded-For entry).
    if (req.ip) headers["x-forwarded-for"] = String(req.ip);
    const items = (await Promise.all(urls.map((u) => askSelf(port, u, headers)))).filter(Boolean);
    res.setHeader("Cache-Control", "no-store");
    res.json({ items });
  });
}
