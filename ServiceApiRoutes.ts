/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Service API (8 Dec 2026): read-only lists a partner application's SERVER
// may fetch with its App ID / App Secret — the same credentials as partner
// SSO (Erp360InboundSsoRoutes.ts), the same gate (HTTPS, secret, IP
// allow-list, per-minute limit, and the route's permission name ticked for
// that app in Admin Panel -> Active Users -> "Partner apps & Service API").
//
//   GET /api/v1/service/users         service.users.list
//   GET /api/v1/service/departments   service.departments.list
//   GET /api/v1/service/designations  service.designations.list
//   GET /api/v1/service/branches      service.branches.list
//   GET /api/v1/service/projects      service.projects.list
//
// Only the app's own company (api_clients.company_id, NULL = 1). "Users" are
// Employee records (all_employees; id = the Employee record's id, as many
// people have no login). What leaves is exactly the guide's fields: name,
// Employee ID, office email, Contact No., status, joining date and the
// department / branch / designation — never salary, NID, address or the
// personal mobile / email. Projects carry their site address and map pin
// (a work site, not a person). Partner guide: docs/CredenceHR-SSO-API.md.

import type { Express } from "express";
import { clientIp } from "./ActiveUsersRoutes";
import { makeServiceGate, type ServiceRoute } from "./Erp360InboundSsoRoutes";

type Q = (sql: string, params?: any[]) => Promise<any>;
type Errors = Record<string, string[]>;

const intParam = (v: any) => (v == null || v === "" ? null : /^\d+$/.test(String(v)) ? Number(v) : NaN);
const text = (v: any) => (v == null ? "" : String(v).trim());
const dateOnly = (v: any) => {
  if (!v) return null;
  if (v instanceof Date) return v.toLocaleDateString("en-CA");
  return String(v).slice(0, 10);
};
const like = (s: string) => `%${s.replace(/[\\%_]/g, (m) => "\\" + m)}%`;

export function registerServiceApiRoutes(app: Express, deps: { queryDB: Q }) {
  const { queryDB } = deps;
  const { gate, log } = makeServiceGate(queryDB);

  // Runs one list: the gate, input checks, the answer, one log line.
  const serve = (route: ServiceRoute, run: (req: any, companyId: number, errors: Errors) => Promise<any | null>) => async (req: any, res: any) => {
    const ip = clientIp(req) || "";
    let client: Awaited<ReturnType<typeof gate>> = null;
    try {
      client = await gate(req, res, route);
      if (!client) return;
      const errors: Errors = {};
      const body = await run(req, client.company_id, errors);
      if (Object.keys(errors).length || !body) {
        void log(client.id, client.app_id, route, ip, 422, "Validation failed.", req);
        return res.status(422).json({ status: "error", message: "Validation failed.", errors });
      }
      void log(client.id, client.app_id, route, ip, 200, `${body.meta?.total ?? 0} rows`, req);
      res.json({ status: "success", ...body });
    } catch (err: any) {
      console.error(`Service API ${route} failed:`, err?.message);
      void log(client?.id ?? null, client?.app_id ?? null, route, ip, 500, "unexpected error", req);
      if (!res.headersSent) res.status(500).json({ status: "error", message: "Server error." });
    }
  };

  // The lookups' shared ?status=1|0|all (default 1) and ?name=.
  const lookupFilters = (req: any, errors: Errors) => {
    const status = text(req.query.status ?? "1").toLowerCase();
    if (!["1", "0", "all"].includes(status)) errors.status = ["The selected status is invalid. Use 1, 0 or all."];
    const name = text(req.query.name);
    if (name.length > 255) errors.name = ["The name field must not be greater than 255 characters."];
    return { status, name };
  };

  app.get(
    "/api/v1/service/users",
    serve("service.users.list", async (req, companyId, errors) => {
      const q = req.query || {};
      const perPage = intParam(q.per_page) ?? 25;
      const page = intParam(q.page) ?? 1;
      if (Number.isNaN(perPage) || perPage < 1) errors.per_page = ["The per page field must be at least 1."];
      else if (perPage > 100) errors.per_page = ["The per page field must not be greater than 100."];
      if (Number.isNaN(page) || page < 1) errors.page = ["The page field must be at least 1."];
      const status = q.status == null || q.status === "" ? null : String(q.status);
      if (status != null && status !== "0" && status !== "1") errors.status = ["The selected status is invalid. Use 1 or 0."];
      const ids: Record<string, number | null> = {};
      for (const k of ["dept_id", "branch_id", "designation_id"]) {
        const v = intParam(q[k]);
        if (Number.isNaN(v)) errors[k] = [`The ${k.replace("_", " ")} field must be a number.`];
        ids[k] = v;
      }
      const texts: Record<string, string> = {};
      for (const k of ["name", "employee_id", "email", "phone"]) {
        texts[k] = text(q[k]);
        if (texts[k].length > 255) errors[k] = [`The ${k.replace("_", " ")} field must not be greater than 255 characters.`];
      }
      if (Object.keys(errors).length) return null;

      const where = ["COALESCE(e.company_id, 1) = ?"];
      const params: any[] = [companyId];
      if (status != null) {
        where.push(status === "1" ? "COALESCE(e.is_active, 1) = 1" : "COALESCE(e.is_active, 1) = 0");
      }
      if (texts.name) (where.push("e.name LIKE ?"), params.push(like(texts.name)));
      if (texts.employee_id) (where.push("e.employee_id LIKE ?"), params.push(like(texts.employee_id)));
      if (texts.email) (where.push("e.email LIKE ?"), params.push(like(texts.email)));
      if (texts.phone) (where.push("e.phone LIKE ?"), params.push(like(texts.phone)));
      if (ids.dept_id != null) (where.push("e.department_id = ?"), params.push(ids.dept_id));
      if (ids.branch_id != null) (where.push("e.branch_id = ?"), params.push(ids.branch_id));
      if (ids.designation_id != null) (where.push("e.designation_id = ?"), params.push(ids.designation_id));
      const w = where.join(" AND ");

      const [{ total }] = ((await queryDB(`/*unscoped*/ SELECT COUNT(*) AS total FROM all_employees e WHERE ${w}`, params)) || [{ total: 0 }]) as any[];
      const rows: any[] =
        (await queryDB(
          `/*unscoped*/ SELECT e.id, e.employee_id, e.name, e.email, e.phone, COALESCE(e.is_active, 1) AS is_active, e.joining_date,
                  e.department_id, COALESCE(d.name, NULLIF(TRIM(e.department), '')) AS department_name,
                  e.branch_id, COALESCE(b.branch_name, NULLIF(TRIM(e.branch), '')) AS branch_name,
                  e.designation_id, COALESCE(g.name, NULLIF(TRIM(e.designation), '')) AS designation_name
             FROM all_employees e
             LEFT JOIN departments d ON d.id = e.department_id
             LEFT JOIN branches b ON b.id = e.branch_id
             LEFT JOIN designations g ON g.id = e.designation_id
            WHERE ${w}
            ORDER BY e.name ASC, e.id ASC
            LIMIT ? OFFSET ?`,
          [...params, perPage, (page - 1) * perPage]
        )) || [];
      const n = Number(total) || 0;
      return {
        data: rows.map((r) => ({
          id: Number(r.id),
          employee_id: r.employee_id ?? null,
          name: r.name,
          email: r.email || null,
          phone: r.phone || null,
          status: Number(r.is_active) === 1 ? 1 : 0,
          joining_date: dateOnly(r.joining_date),
          department: { id: r.department_id != null ? Number(r.department_id) : null, name: r.department_name ?? null },
          branch: { id: r.branch_id != null ? Number(r.branch_id) : null, name: r.branch_name ?? null },
          designation: { id: r.designation_id != null ? Number(r.designation_id) : null, name: r.designation_name ?? null }
        })),
        meta: { current_page: page, last_page: Math.max(1, Math.ceil(n / perPage)), per_page: perPage, total: n }
      };
    })
  );

  app.get(
    "/api/v1/service/departments",
    serve("service.departments.list", async (req, companyId, errors) => {
      const f = lookupFilters(req, errors);
      if (Object.keys(errors).length) return null;
      const where = ["COALESCE(company_id, 1) = ?"];
      const params: any[] = [companyId];
      if (f.status !== "all") (where.push("COALESCE(is_active, 1) = ?"), params.push(Number(f.status)));
      if (f.name) (where.push("name LIKE ?"), params.push(like(f.name)));
      const rows: any[] = (await queryDB(`/*unscoped*/ SELECT id, name, is_active FROM departments WHERE ${where.join(" AND ")} ORDER BY name ASC`, params)) || [];
      // No department codes are kept in CredenceHR: always null.
      return { data: rows.map((r) => ({ id: Number(r.id), name: r.name, code: null, status: Number(r.is_active ?? 1) === 1 ? 1 : 0 })), meta: { total: rows.length } };
    })
  );

  app.get(
    "/api/v1/service/designations",
    serve("service.designations.list", async (req, _companyId, errors) => {
      // Designations are one list for the whole group (Admin Panel -> Designations).
      const f = lookupFilters(req, errors);
      if (Object.keys(errors).length) return null;
      const where = ["COALESCE(is_deleted, 0) = 0", "merged_into IS NULL"];
      const params: any[] = [];
      if (f.status !== "all") (where.push("COALESCE(is_active, 1) = ?"), params.push(Number(f.status)));
      if (f.name) (where.push("name LIKE ?"), params.push(like(f.name)));
      const rows: any[] = (await queryDB(`/*unscoped*/ SELECT id, name, is_active FROM designations WHERE ${where.join(" AND ")} ORDER BY name ASC`, params)) || [];
      return { data: rows.map((r) => ({ id: Number(r.id), name: r.name, status: Number(r.is_active ?? 1) === 1 ? 1 : 0 })), meta: { total: rows.length } };
    })
  );

  app.get(
    "/api/v1/service/branches",
    serve("service.branches.list", async (req, companyId, errors) => {
      // A branch is active unless archived.
      const f = lookupFilters(req, errors);
      if (Object.keys(errors).length) return null;
      const where = ["COALESCE(company_id, 1) = ?"];
      const params: any[] = [companyId];
      if (f.status !== "all") where.push(f.status === "1" ? "COALESCE(is_archived, 0) = 0" : "COALESCE(is_archived, 0) = 1");
      if (f.name) (where.push("branch_name LIKE ?"), params.push(like(f.name)));
      const rows: any[] = (await queryDB(`/*unscoped*/ SELECT id, branch_name, is_archived FROM branches WHERE ${where.join(" AND ")} ORDER BY branch_name ASC`, params)) || [];
      return { data: rows.map((r) => ({ id: Number(r.id), name: r.branch_name, status: Number(r.is_archived || 0) === 1 ? 0 : 1 })), meta: { total: rows.length } };
    })
  );

  app.get(
    "/api/v1/service/projects",
    serve("service.projects.list", async (req, companyId, errors) => {
      // A project is active unless archived. Address and map pin are the site's.
      const f = lookupFilters(req, errors);
      if (Object.keys(errors).length) return null;
      const where = ["COALESCE(company_id, 1) = ?"];
      const params: any[] = [companyId];
      if (f.status !== "all") where.push(f.status === "1" ? "COALESCE(is_archived, 0) = 0" : "COALESCE(is_archived, 0) = 1");
      if (f.name) (where.push("project_name LIKE ?"), params.push(like(f.name)));
      const rows: any[] =
        (await queryDB(
          `/*unscoped*/ SELECT id, project_name, is_archived, address, location_lat, location_lng, location_radius FROM projects WHERE ${where.join(" AND ")} ORDER BY project_name ASC`,
          params
        )) || [];
      const num = (v: any) => (v == null || v === "" ? null : Number(v));
      return {
        data: rows.map((r) => ({
          id: Number(r.id),
          name: r.project_name,
          status: Number(r.is_archived || 0) === 1 ? 0 : 1,
          address: r.address || null,
          location: num(r.location_lat) != null && num(r.location_lng) != null ? { lat: num(r.location_lat), lng: num(r.location_lng), radius_m: num(r.location_radius) } : null
        })),
        meta: { total: rows.length }
      };
    })
  );
}
