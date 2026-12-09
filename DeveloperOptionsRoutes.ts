/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> Developer Options (9 Dec 2026). Module "developer_options",
// each half its own explicit-only layer (server.ts DEVELOPER_LAYER_KEYS):
//
//   API Service ("api_service") — the partner apps WE serve. Their App IDs,
//     secrets and route ticks live in Erp360InboundSsoRoutes.ts
//     (/api/system/sso-clients, guarded by the same layer); here: the Access
//     Logs (every call to /api/v1/service/*, refused ones too, and every SSO
//     sign-in attempt) and the partner guide to download.
//
//   API Client ("api_client") — the partner APIs WE call (360 ERP's HRM API
//     first). Per application: company, name, code (how our code names it),
//     base URL, its App ID and App Secret (AES-256-GCM, never sent back to a
//     page unless asked for with 👁, never written to a log) and its
//     services (name, method, path, cache). A service is run only against
//     that application's own base URL, never following a redirect, with a
//     15-second limit and a 1 MB answer cap. Test runs and every call made
//     through callClientApi() are logged in api_client_calls.
//
// Server code calls a partner with callClientApi("HRM", "users.list", {...}).

import crypto from "crypto";
import fs from "fs";
import path from "path";
import type { Express } from "express";

type Q = (sql: string, params?: any[]) => Promise<any>;

export async function ensureDeveloperOptionsSchema(dbPool: any): Promise<void> {
  const run = async (sql: string) => {
    try {
      await dbPool.query(sql);
    } catch (err: any) {
      if (!/Duplicate|already exists/i.test(err.message)) console.warn("⚠️ developer options schema: " + err.message);
    }
  };
  await run(`
    CREATE TABLE IF NOT EXISTS api_client_apps (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NULL,
      name VARCHAR(100) NOT NULL,
      code VARCHAR(40) NOT NULL UNIQUE,
      base_url VARCHAR(255) NOT NULL,
      app_id VARCHAR(128) NOT NULL,
      secret_enc TEXT NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_by INT NULL,
      updated_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP
    )`);
  await run(`
    CREATE TABLE IF NOT EXISTS api_client_services (
      id INT AUTO_INCREMENT PRIMARY KEY,
      app_ref INT NOT NULL,
      name VARCHAR(80) NOT NULL,
      label VARCHAR(120) NULL,
      method VARCHAR(6) NOT NULL DEFAULT 'GET',
      path VARCHAR(255) NOT NULL,
      cache_seconds INT NOT NULL DEFAULT 0,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_api_client_service (app_ref, name)
    )`);
  await run(`
    CREATE TABLE IF NOT EXISTS api_client_calls (
      id INT AUTO_INCREMENT PRIMARY KEY,
      app_ref INT NULL,
      service VARCHAR(80) NULL,
      method VARCHAR(6) NULL,
      path VARCHAR(500) NULL,
      status INT NULL,
      ms INT NULL,
      error VARCHAR(255) NULL,
      is_test TINYINT(1) NOT NULL DEFAULT 0,
      user_id INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_api_client_calls_created (created_at)
    )`);
}

// ---- The partner's secret, kept encrypted ------------------------------------
// Key: API_CLIENT_ENCRYPTION_KEY, or else the server's MAIL_ENCRYPTION_KEY —
// mixed with a fixed label so the two uses never share the same AES key.
function clientKey(): Buffer | null {
  const raw = String(process.env.API_CLIENT_ENCRYPTION_KEY || process.env.MAIL_ENCRYPTION_KEY || "").trim();
  if (raw.length < 16) return null;
  return crypto.createHash("sha256").update(`credencehr-api-client:${raw}`).digest();
}
const keyMissing = () => Object.assign(new Error("The server has no encryption key for partner secrets (API_CLIENT_ENCRYPTION_KEY or MAIL_ENCRYPTION_KEY in .env)."), { status: 503 });
function seal(plain: string): string {
  const key = clientKey();
  if (!key) throw keyMissing();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `v1:${iv.toString("hex")}:${c.getAuthTag().toString("hex")}:${enc.toString("hex")}`;
}
function unseal(stored: string | null): string {
  if (!stored) return "";
  const key = clientKey();
  if (!key) throw keyMissing();
  const [v, iv, tag, enc] = String(stored).split(":");
  if (v !== "v1") throw Object.assign(new Error("This secret can't be read — enter it again."), { status: 409 });
  try {
    const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "hex"));
    d.setAuthTag(Buffer.from(tag, "hex"));
    return Buffer.concat([d.update(Buffer.from(enc, "hex")), d.final()]).toString("utf8");
  } catch {
    throw Object.assign(new Error("The encryption key changed since this secret was saved — enter the secret again."), { status: 409 });
  }
}

// The five services every partner app with the standard Service API offers
// (the same API this server gives — docs/CredenceHR-SSO-API.md).
export const STANDARD_SERVICES = [
  { name: "sso.initiate", label: "SSO login – initiate", method: "POST", path: "/v1/service/sso/initiate", cache_seconds: 0 },
  { name: "users.list", label: "User list", method: "GET", path: "/v1/service/users", cache_seconds: 0 },
  { name: "departments.list", label: "Department list", method: "GET", path: "/v1/service/departments", cache_seconds: 600 },
  { name: "designations.list", label: "Designation list", method: "GET", path: "/v1/service/designations", cache_seconds: 600 },
  { name: "branches.list", label: "Branch list", method: "GET", path: "/v1/service/branches", cache_seconds: 600 }
] as const;

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const CODE_RE = /^[A-Za-z0-9_-]{2,40}$/;
const NAME_RE = /^[A-Za-z0-9_.-]{2,80}$/;
const MAX_BODY = 1024 * 1024;
const TIMEOUT_MS = 15000;

const bad = (message: string, status = 400) => Object.assign(new Error(message), { status });
function cleanBaseUrl(v: any): string {
  const s = String(v || "").trim().replace(/\/+$/, "");
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw bad("Base URL: a full address like https://erp.example.com/api.");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw bad("Base URL must start with https:// (or http:// on the office network).");
  if (u.username || u.password || u.search || u.hash) throw bad("Base URL: no user name, password, ? or # in it.");
  return s;
}
function cleanPath(v: any): string {
  const s = String(v || "").trim();
  if (!s.startsWith("/") || s.startsWith("//") || s.includes("\\") || s.includes("://") || /(^|\/)\.\.(\/|$)/.test(s) || /[?#\s]/.test(s) || s.length > 255) {
    throw bad("Path: starts with / and stays under the base URL, e.g. /v1/service/users.");
  }
  return s;
}

// The answer cache (per process): service results with cache_seconds > 0.
const cache = new Map<string, { until: number; status: number; body: any }>();

export interface ClientCallResult {
  ok: boolean;
  status: number;
  ms: number;
  body: any;
  error?: string;
  cached?: boolean;
}

// One call to a partner's service: only its own base URL, no redirects, 15 s, 1 MB.
async function doCall(queryDB: Q, appRow: any, svc: any, data: Record<string, any>, opts: { test?: boolean; userId?: number | null } = {}): Promise<ClientCallResult> {
  const method = String(svc.method || "GET").toUpperCase();
  const url = new URL(cleanBaseUrl(appRow.base_url) + cleanPath(svc.path));
  if (method === "GET" || method === "DELETE") {
    for (const [k, v] of Object.entries(data || {})) if (v != null && v !== "") url.searchParams.set(k, String(v));
  }
  const cacheKey = `${appRow.id}|${svc.name}|${url.search}`;
  const ttl = Number(svc.cache_seconds) || 0;
  if (!opts.test && ttl > 0 && method === "GET") {
    const hit = cache.get(cacheKey);
    if (hit && hit.until > Date.now()) return { ok: hit.status < 400, status: hit.status, ms: 0, body: hit.body, cached: true };
  }
  const t0 = Date.now();
  let status = 0;
  let body: any = null;
  let error: string | undefined;
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method,
        redirect: "manual",
        signal: ctl.signal,
        headers: {
          "X-App-Id": String(appRow.app_id || ""),
          "X-App-Secret": unseal(appRow.secret_enc),
          Accept: "application/json",
          ...(method === "GET" || method === "DELETE" ? {} : { "Content-Type": "application/json" })
        },
        body: method === "GET" || method === "DELETE" ? undefined : JSON.stringify(data || {})
      });
      status = res.status;
      if (status >= 300 && status < 400) {
        error = "The partner answered with a redirect — not followed. Check the base URL (https / the right path).";
      } else {
        const reader = res.body?.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        if (reader) {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > MAX_BODY) {
              void reader.cancel();
              error = "The answer is over 1 MB — cut off.";
              break;
            }
            chunks.push(value);
          }
        }
        const text = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
        try {
          body = text ? JSON.parse(text) : null;
        } catch {
          body = text.slice(0, 4000);
          if (!error) error = "The answer is not JSON.";
        }
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (e: any) {
    error = e?.name === "AbortError" ? "No answer within 15 seconds." : e?.status ? e.message : `Could not reach the partner: ${e?.cause?.code || e?.cause?.errors?.[0]?.code || e?.cause?.message || e?.message || e}`;
  }
  const ms = Date.now() - t0;
  void queryDB("INSERT INTO api_client_calls (app_ref, service, method, path, status, ms, error, is_test, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [
    Number(appRow.id),
    String(svc.name).slice(0, 80),
    method,
    (url.pathname + url.search).slice(0, 500),
    status || null,
    ms,
    error ? error.slice(0, 255) : null,
    opts.test ? 1 : 0,
    opts.userId ?? null
  ]).catch(() => undefined);
  if (!opts.test && ttl > 0 && method === "GET" && status >= 200 && status < 300 && !error) {
    cache.set(cacheKey, { until: Date.now() + ttl * 1000, status, body });
    if (cache.size > 500) cache.clear();
  }
  return { ok: !error && status >= 200 && status < 300, status, ms, body, ...(error ? { error } : {}) };
}

let sharedQuery: Q | null = null;
/** Calls a partner's service from our own server code, e.g. callClientApi("HRM", "users.list", { per_page: 100 }). */
export async function callClientApi(code: string, serviceName: string, data: Record<string, any> = {}): Promise<ClientCallResult> {
  if (!sharedQuery) throw new Error("Developer Options are not set up yet.");
  const apps: any[] = (await sharedQuery("/*unscoped*/ SELECT * FROM api_client_apps WHERE code = ? AND is_active = 1", [code])) || [];
  if (!apps[0]) throw new Error(`No active API Client with the code ${code}.`);
  const svcs: any[] = (await sharedQuery("/*unscoped*/ SELECT * FROM api_client_services WHERE app_ref = ? AND name = ? AND is_active = 1", [apps[0].id, serviceName])) || [];
  if (!svcs[0]) throw new Error(`${code} has no active service ${serviceName}.`);
  return doCall(sharedQuery, apps[0], svcs[0], data);
}

export function registerDeveloperOptionsRoutes(app: Express, deps: { authenticateToken: any; requireApiService: any; requireApiClient: any; queryDB: Q }) {
  const { authenticateToken, requireApiService, requireApiClient, queryDB } = deps;
  sharedQuery = queryDB;
  const fail = (res: any, e: any) => res.status(Number(e?.status) || 500).json({ error: e?.status ? e.message : "Something went wrong." });
  const dateOnly = (v: any) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : null);

  // ---- API Service: Access Logs ---------------------------------------------------
  // ?tab=calls|sso &client=<id|unknown> &route= &result=ok|fail &ip= &from= &to= (default the last 7 days)
  app.get("/api/developer/api-logs", authenticateToken, requireApiService, async (req: any, res) => {
    try {
      const q = req.query || {};
      const from = dateOnly(q.from);
      const to = dateOnly(q.to);
      const where: string[] = [];
      const params: any[] = [];
      if (from) (where.push("l.created_at >= ?"), params.push(from));
      else where.push("l.created_at >= DATE_SUB(CURDATE(), INTERVAL 7 DAY)");
      if (to) (where.push("l.created_at < DATE_ADD(?, INTERVAL 1 DAY)"), params.push(to));
      if (q.client === "unknown") where.push("l.client_id IS NULL");
      else if (/^\d+$/.test(String(q.client || ""))) (where.push("l.client_id = ?"), params.push(Number(q.client)));
      if (q.ip) (where.push("l.ip LIKE ?"), params.push(`%${String(q.ip).slice(0, 64)}%`));
      const tab = q.tab === "sso" ? "sso" : "calls";
      if (tab === "calls") {
        if (q.route) (where.push("l.route = ?"), params.push(String(q.route).slice(0, 100)));
        if (q.result === "ok") where.push("l.status < 400");
        else if (q.result === "fail") where.push("l.status >= 400");
        const w = where.join(" AND ");
        const summary: any[] =
          (await queryDB(
            `/*unscoped*/ SELECT l.client_id, MAX(c.name) AS client_name, MAX(l.app_id) AS app_id, l.route, COUNT(*) AS calls, SUM(l.status >= 400) AS failed, MAX(l.created_at) AS last_call
               FROM api_access_logs l LEFT JOIN api_clients c ON c.id = l.client_id WHERE ${w}
              GROUP BY l.client_id, l.route ORDER BY last_call DESC LIMIT 200`,
            params
          )) || [];
        const rows: any[] =
          (await queryDB(
            `/*unscoped*/ SELECT l.id, l.created_at, l.client_id, c.name AS client_name, l.app_id, l.route, l.method, l.path, l.ip, l.status, l.ms, l.message
               FROM api_access_logs l LEFT JOIN api_clients c ON c.id = l.client_id WHERE ${w} ORDER BY l.id DESC LIMIT 500`,
            params
          )) || [];
        return res.json({ tab, summary, rows });
      }
      if (q.result === "ok") where.push("l.success = 1");
      else if (q.result === "fail") where.push("l.success = 0");
      const w = where.join(" AND ");
      const summary: any[] =
        (await queryDB(
          `/*unscoped*/ SELECT l.client_id, MAX(c.name) AS client_name, l.success, l.reason, COUNT(*) AS n, MAX(l.created_at) AS last_at
             FROM sso_login_logs l LEFT JOIN api_clients c ON c.id = l.client_id WHERE ${w}
            GROUP BY l.client_id, l.success, l.reason ORDER BY last_at DESC LIMIT 200`,
          params
        )) || [];
      const rows: any[] =
        (await queryDB(
          `/*unscoped*/ SELECT l.id, l.created_at, l.client_id, c.name AS client_name, r.sent_email, r.sent_employee_id, r.partner_ip, l.ip AS browser_ip,
                  l.platform, l.success, l.reason, u.name AS user_name, u.email AS user_email
             FROM sso_login_logs l
             LEFT JOIN api_clients c ON c.id = l.client_id
             LEFT JOIN sso_login_requests r ON r.id = l.request_id
             LEFT JOIN users u ON u.id = l.user_id
            WHERE ${w} ORDER BY l.id DESC LIMIT 500`,
          params
        )) || [];
      res.json({ tab, summary, rows });
    } catch (e) {
      fail(res, e);
    }
  });

  // The partner guide, to hand to a partner's developers.
  app.get("/api/developer/partner-guide", authenticateToken, requireApiService, (_req: any, res) => {
    try {
      const text = fs.readFileSync(path.join(process.cwd(), "docs", "CredenceHR-SSO-API.md"), "utf8");
      res.setHeader("Content-Type", "text/markdown; charset=utf-8");
      res.setHeader("Content-Disposition", 'attachment; filename="CredenceHR-API-Guide.md"');
      res.send(text);
    } catch {
      res.status(404).json({ error: "The guide file is not on this server." });
    }
  });

  // ---- API Client: the partner APIs we call ---------------------------------------------
  const appView = (a: any, services: any[]) => ({
    id: Number(a.id),
    company_id: a.company_id != null ? Number(a.company_id) : null,
    name: a.name,
    code: a.code,
    base_url: a.base_url,
    app_id: a.app_id,
    has_secret: !!a.secret_enc,
    is_active: Number(a.is_active) === 1,
    created_at: a.created_at,
    updated_at: a.updated_at,
    created_by_name: a.created_by_name || null,
    updated_by_name: a.updated_by_name || null,
    services: services
      .filter((s) => Number(s.app_ref) === Number(a.id))
      .map((s) => ({ id: Number(s.id), name: s.name, label: s.label || "", method: s.method, path: s.path, cache_seconds: Number(s.cache_seconds) || 0, is_active: Number(s.is_active) === 1 }))
  });
  const loadApps = async () => {
    const apps: any[] =
      (await queryDB(
        `/*unscoped*/ SELECT a.*, cu.name AS created_by_name, uu.name AS updated_by_name
           FROM api_client_apps a LEFT JOIN users cu ON cu.id = a.created_by LEFT JOIN users uu ON uu.id = a.updated_by ORDER BY a.id`
      )) || [];
    const services: any[] = (await queryDB("/*unscoped*/ SELECT * FROM api_client_services ORDER BY name")) || [];
    return apps.map((a) => appView(a, services));
  };
  const appInput = async (b: any, isNew: boolean) => {
    const name = String(b.name || "").trim().slice(0, 100);
    if (!name) throw bad("Give the application a name, e.g. HRM.");
    const code = String(b.code || "").trim();
    if (!CODE_RE.test(code)) throw bad("App Code: 2–40 letters, digits, _ or - (our code calls it by this name).");
    const base = cleanBaseUrl(b.base_url);
    const appId = String(b.app_id || "").trim().slice(0, 128);
    if (!appId) throw bad("Enter the App ID the partner gave.");
    const secret = String(b.app_secret ?? "");
    if (isNew && !secret.trim()) throw bad("Enter the App Secret the partner gave.");
    let companyId: number | null = null;
    if (b.company_id != null && b.company_id !== "") {
      companyId = Math.round(Number(b.company_id));
      const co: any[] = (await queryDB("/*unscoped*/ SELECT id FROM companies WHERE id = ?", [companyId]).catch(() => [])) || [];
      if (!co[0]) throw bad("Pick a company.");
    }
    return { name, code, base, appId, secret: secret.trim(), companyId, active: b.is_active === false || b.is_active === 0 ? 0 : 1 };
  };

  app.get("/api/developer/client-apps", authenticateToken, requireApiClient, async (_req: any, res) => {
    try {
      const companies: any[] = (await queryDB("/*unscoped*/ SELECT id, name FROM companies ORDER BY id").catch(() => [])) || [];
      res.json({ apps: await loadApps(), companies: companies.map((c) => ({ id: Number(c.id), name: c.name })), standard: STANDARD_SERVICES, encryption_ready: !!clientKey() });
    } catch (e) {
      fail(res, e);
    }
  });

  app.post("/api/developer/client-apps", authenticateToken, requireApiClient, async (req: any, res) => {
    try {
      const v = await appInput(req.body || {}, true);
      const dup: any[] = (await queryDB("/*unscoped*/ SELECT id FROM api_client_apps WHERE code = ?", [v.code])) || [];
      if (dup[0]) throw bad(`App Code ${v.code} is already used.`);
      await queryDB("INSERT INTO api_client_apps (company_id, name, code, base_url, app_id, secret_enc, is_active, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [
        v.companyId, v.name, v.code, v.base, v.appId, seal(v.secret), v.active, req.user.id, req.user.id
      ]);
      res.json({ apps: await loadApps() });
    } catch (e) {
      fail(res, e);
    }
  });

  app.put("/api/developer/client-apps/:id", authenticateToken, requireApiClient, async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const v = await appInput(req.body || {}, false);
      const dup: any[] = (await queryDB("/*unscoped*/ SELECT id FROM api_client_apps WHERE code = ? AND id <> ?", [v.code, id])) || [];
      if (dup[0]) throw bad(`App Code ${v.code} is already used.`);
      // An empty secret keeps the saved one.
      const r: any = await queryDB(
        `UPDATE api_client_apps SET company_id = ?, name = ?, code = ?, base_url = ?, app_id = ?, is_active = ?, updated_by = ?${v.secret ? ", secret_enc = ?" : ""} WHERE id = ?`,
        [v.companyId, v.name, v.code, v.base, v.appId, v.active, req.user.id, ...(v.secret ? [seal(v.secret)] : []), id]
      );
      if (!Number(r?.affectedRows)) throw bad("Not found.", 404);
      for (const k of [...cache.keys()]) if (k.startsWith(`${id}|`)) cache.delete(k);
      res.json({ apps: await loadApps() });
    } catch (e) {
      fail(res, e);
    }
  });

  // 👁 on the page: the saved secret, on request only.
  app.get("/api/developer/client-apps/:id/secret", authenticateToken, requireApiClient, async (req: any, res) => {
    try {
      const rows: any[] = (await queryDB("/*unscoped*/ SELECT secret_enc FROM api_client_apps WHERE id = ?", [Number(req.params.id)])) || [];
      if (!rows[0]) throw bad("Not found.", 404);
      res.setHeader("Cache-Control", "no-store");
      res.json({ secret: unseal(rows[0].secret_enc) });
    } catch (e) {
      fail(res, e);
    }
  });

  app.delete("/api/developer/client-apps/:id", authenticateToken, requireApiClient, async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const r: any = await queryDB("DELETE FROM api_client_apps WHERE id = ?", [id]);
      if (!Number(r?.affectedRows)) throw bad("Not found.", 404);
      await queryDB("DELETE FROM api_client_services WHERE app_ref = ?", [id]);
      for (const k of [...cache.keys()]) if (k.startsWith(`${id}|`)) cache.delete(k);
      res.json({ apps: await loadApps() });
    } catch (e) {
      fail(res, e);
    }
  });

  // Services of one application.
  const svcInput = (b: any) => {
    const name = String(b.name || "").trim();
    if (!NAME_RE.test(name)) throw bad("Service name: 2–80 letters, digits, . _ or -, e.g. users.list.");
    const method = String(b.method || "GET").toUpperCase();
    if (!METHODS.includes(method)) throw bad("Method: GET, POST, PUT, PATCH or DELETE.");
    const cacheSeconds = Math.min(86400, Math.max(0, Math.round(Number(b.cache_seconds) || 0)));
    return { name, label: String(b.label || "").trim().slice(0, 120) || null, method, path: cleanPath(b.path), cacheSeconds, active: b.is_active === false || b.is_active === 0 ? 0 : 1 };
  };
  const appExists = async (id: number) => {
    const rows: any[] = (await queryDB("/*unscoped*/ SELECT id FROM api_client_apps WHERE id = ?", [id])) || [];
    if (!rows[0]) throw bad("Not found.", 404);
  };

  app.post("/api/developer/client-apps/:id/services", authenticateToken, requireApiClient, async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      await appExists(id);
      if (req.body?.standard) {
        // "Load standard 5 services": the ones not there yet.
        for (const s of STANDARD_SERVICES) {
          await queryDB("INSERT IGNORE INTO api_client_services (app_ref, name, label, method, path, cache_seconds) VALUES (?, ?, ?, ?, ?, ?)", [id, s.name, s.label, s.method, s.path, s.cache_seconds]);
        }
      } else {
        const v = svcInput(req.body || {});
        const dup: any[] = (await queryDB("/*unscoped*/ SELECT id FROM api_client_services WHERE app_ref = ? AND name = ?", [id, v.name])) || [];
        if (dup[0]) throw bad(`${v.name} is already there.`);
        await queryDB("INSERT INTO api_client_services (app_ref, name, label, method, path, cache_seconds, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)", [id, v.name, v.label, v.method, v.path, v.cacheSeconds, v.active]);
      }
      res.json({ apps: await loadApps() });
    } catch (e) {
      fail(res, e);
    }
  });

  app.put("/api/developer/client-apps/:id/services/:sid", authenticateToken, requireApiClient, async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const v = svcInput(req.body || {});
      const dup: any[] = (await queryDB("/*unscoped*/ SELECT id FROM api_client_services WHERE app_ref = ? AND name = ? AND id <> ?", [id, v.name, Number(req.params.sid)])) || [];
      if (dup[0]) throw bad(`${v.name} is already there.`);
      const r: any = await queryDB("UPDATE api_client_services SET name = ?, label = ?, method = ?, path = ?, cache_seconds = ?, is_active = ? WHERE id = ? AND app_ref = ?", [
        v.name, v.label, v.method, v.path, v.cacheSeconds, v.active, Number(req.params.sid), id
      ]);
      if (!Number(r?.affectedRows)) throw bad("Not found.", 404);
      for (const k of [...cache.keys()]) if (k.startsWith(`${id}|`)) cache.delete(k);
      res.json({ apps: await loadApps() });
    } catch (e) {
      fail(res, e);
    }
  });

  app.delete("/api/developer/client-apps/:id/services/:sid", authenticateToken, requireApiClient, async (req: any, res) => {
    try {
      const r: any = await queryDB("DELETE FROM api_client_services WHERE id = ? AND app_ref = ?", [Number(req.params.sid), Number(req.params.id)]);
      if (!Number(r?.affectedRows)) throw bad("Not found.", 404);
      res.json({ apps: await loadApps() });
    } catch (e) {
      fail(res, e);
    }
  });

  // ▶ Run Test: the service with the JSON data given, from this server; the answer comes back here.
  app.post("/api/developer/client-apps/:id/services/:sid/test", authenticateToken, requireApiClient, async (req: any, res) => {
    try {
      const apps: any[] = (await queryDB("/*unscoped*/ SELECT * FROM api_client_apps WHERE id = ?", [Number(req.params.id)])) || [];
      const svcs: any[] = (await queryDB("/*unscoped*/ SELECT * FROM api_client_services WHERE id = ? AND app_ref = ?", [Number(req.params.sid), Number(req.params.id)])) || [];
      if (!apps[0] || !svcs[0]) throw bad("Not found.", 404);
      const data = req.body?.data;
      if (data != null && (typeof data !== "object" || Array.isArray(data))) throw bad("Data: a JSON object, e.g. { \"status\": \"all\" }.");
      if (JSON.stringify(data || {}).length > 20000) throw bad("Data is too long.");
      res.json(await doCall(queryDB, apps[0], svcs[0], data || {}, { test: true, userId: req.user.id }));
    } catch (e) {
      fail(res, e);
    }
  });

  // Our calls to partners (tests included), newest first.
  app.get("/api/developer/client-calls", authenticateToken, requireApiClient, async (req: any, res) => {
    try {
      const where = ["c.created_at >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)"];
      const params: any[] = [];
      if (/^\d+$/.test(String(req.query?.app || ""))) (where.push("c.app_ref = ?"), params.push(Number(req.query.app)));
      const rows: any[] =
        (await queryDB(
          `/*unscoped*/ SELECT c.id, c.created_at, c.app_ref, a.name AS app_name, a.code AS app_code, c.service, c.method, c.path, c.status, c.ms, c.error, c.is_test, u.name AS user_name
             FROM api_client_calls c LEFT JOIN api_client_apps a ON a.id = c.app_ref LEFT JOIN users u ON u.id = c.user_id
            WHERE ${where.join(" AND ")} ORDER BY c.id DESC LIMIT 300`,
          params
        )) || [];
      res.json({ rows });
    } catch (e) {
      fail(res, e);
    }
  });
}
