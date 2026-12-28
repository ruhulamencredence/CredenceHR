/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Bill Disbursement -> Claim Report: every Bill Claim in a date range, for
// everyone (by Branch / Department) or one employee, as a Summary (a row a
// claim), Details (each claim with its lines and approval history) or
// Department wise (totals a department, then its claims). The browser makes
// the PDF / Excel from this answer.
//
// Status follows the claim through Bill Claim and Disbursement:
//   Pending   waiting for approval        Returned  sent back to the employee
//   Approved  approved, not on a bill     InBill    on a bill, not paid yet
//   Disbursed the bill was paid           Rejected
// Employees who left (inactive) are only in the report when it is asked for
// them (?employee_status=inactive); otherwise it has the active ones.
// Access: Bill Disbursement's "Claim Report" layer (explicit-only), and the
// account's Bill Claim department scope like every other claim list.

import { billClaimNo } from "./billClaimRef";
import type { Express } from "express";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;

interface Deps {
  authenticateToken: any;
  requireAdmin: any;
  requireModuleLayer: (moduleKey: "disbursement", layer: "claim_report") => any;
  queryDB: QueryDB;
  getBillClaimDeptScope: (userId: number) => Promise<string[] | null>;
}

export const CLAIM_REPORT_STATUSES = ["Pending", "Returned", "Approved", "InBill", "Disbursed", "Rejected"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ymd = (v: any) => (v instanceof Date ? v.toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }) : String(v ?? "").slice(0, 10));
const money = (n: any) => Math.round((Number(n) || 0) * 100) / 100;
const list = (v: any) =>
  String(v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export function registerBillClaimReportRoutes(app: Express, deps: Deps) {
  const { authenticateToken, requireAdmin, requireModuleLayer, queryDB, getBillClaimDeptScope } = deps;
  const gate = [authenticateToken, requireAdmin, requireModuleLayer("disbursement", "claim_report")];

  // A person is inactive when no active Employee record is left for the account.
  const ACTIVE = "COALESCE(e.is_active, 1) = 1";
  const INACTIVE = "e.is_active = 0 AND NOT EXISTS (SELECT 1 FROM all_employees x WHERE x.user_id = uc.user_id AND COALESCE(x.is_active, 1) = 1)";

  // Filter choices: branches, departments, categories, and people with a claim.
  app.get("/api/claim-report/options", ...gate, async (req: any, res: any) => {
    try {
      const scope = req.user.role === "superadmin" ? null : await getBillClaimDeptScope(req.user.id);
      const scopeSql = scope ? (scope.length ? ` AND e.department IN (${scope.map(() => "?").join(",")})` : " AND 1 = 0") : "";
      const people: any[] =
        (await queryDB(
          `SELECT DISTINCT u.id AS user_id, COALESCE(e.name, u.name) AS name, e.employee_id AS code, e.designation, e.department, CASE WHEN ${ACTIVE} THEN 1 ELSE 0 END AS active
             FROM bill_claims uc JOIN users u ON u.id = uc.user_id LEFT JOIN all_employees e ON e.user_id = u.id
            WHERE ((${ACTIVE}) OR (${INACTIVE}))${scopeSql} ORDER BY name`,
          scope || []
        )) || [];
      const branches: any[] = (await queryDB("SELECT branch_name FROM branches WHERE COALESCE(is_archived, 0) = 0 ORDER BY branch_name").catch(() => [])) || [];
      const cats: any[] = (await queryDB("SELECT name FROM bill_claim_categories WHERE deleted_at IS NULL ORDER BY name").catch(() => [])) || [];
      res.json({
        people: people.map((p) => ({ user_id: Number(p.user_id), name: p.name || "", code: p.code || "", designation: p.designation || "", department: p.department || "", active: Number(p.active) === 1 })),
        branches: branches.map((b) => String(b.branch_name || "").trim()).filter(Boolean),
        departments: [...new Set(people.map((p) => String(p.department || "").trim()).filter(Boolean))].sort(),
        categories: cats.map((c) => String(c.name || "").trim()).filter(Boolean),
        statuses: CLAIM_REPORT_STATUSES
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get("/api/claim-report", ...gate, async (req: any, res: any) => {
    try {
      const from = String(req.query.from || "");
      const to = String(req.query.to || "");
      if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) return res.status(400).json({ error: "Pick a date range (From – To)." });
      const dateBy = req.query.date_by === "status" ? "status" : "claim";
      const statuses = new Set(list(req.query.statuses).filter((s) => (CLAIM_REPORT_STATUSES as readonly string[]).includes(s)));
      const cats = new Set(list(req.query.categories).map((s) => s.toLowerCase()));
      const userId = Number(req.query.user_id) || 0;
      const branch = String(req.query.branch || "").trim();
      const department = String(req.query.department || "").trim();
      const withDetails = req.query.details === "1";

      const where: string[] = [req.query.employee_status === "inactive" ? `(${INACTIVE})` : ACTIVE];
      const params: any[] = [];
      if (userId) {
        where.push("uc.user_id = ?");
        params.push(userId);
      }
      if (department) {
        where.push("e.department = ?");
        params.push(department);
      }
      if (branch) {
        where.push("b2.branch_name = ?");
        params.push(branch);
      }
      if (req.user.role !== "superadmin") {
        const scope = await getBillClaimDeptScope(req.user.id);
        if (scope) {
          if (!scope.length) return res.json({ rows: [] });
          where.push(`e.department IN (${scope.map(() => "?").join(",")})`);
          params.push(...scope);
        }
      }
      // A wide first cut by date (the status date is narrowed below).
      if (dateBy === "claim") {
        where.push("uc.claim_date BETWEEN ? AND ?");
        params.push(from, to);
      } else {
        where.push("GREATEST(COALESCE(uc.updated_at, uc.created_at), COALESCE(cb.disbursed_at, uc.created_at)) >= ?");
        params.push(from);
      }
      const rows: any[] =
        (await queryDB(
          `SELECT uc.id, uc.ref_no, uc.user_id, uc.claim_date, uc.category, uc.amount, uc.approved_amount, uc.description, uc.status, uc.edit_state,
                  uc.created_at, uc.updated_at, uc.reviewed_at,
                  COALESCE(e.name, u.name) AS name, e.employee_id AS code, e.designation, e.department, b2.branch_name AS branch,
                  cbi.amount AS bill_amount, cb.is_disbursed, cb.disbursed_at
             FROM bill_claims uc
             JOIN users u ON u.id = uc.user_id
             LEFT JOIN all_employees e ON e.user_id = uc.user_id
             LEFT JOIN branches b2 ON b2.id = e.branch_id
             LEFT JOIN conveyance_bill_items cbi ON cbi.bill_claim_id = uc.id
             LEFT JOIN conveyance_bills cb ON cb.id = cbi.bill_id
            WHERE ${where.join(" AND ")}
            ORDER BY e.department, COALESCE(e.name, u.name), uc.claim_date, uc.id`,
          params
        )) || [];

      const out = rows
        .map((r) => {
          const status =
            r.status === "rejected"
              ? "Rejected"
              : r.status === "pending"
                ? r.edit_state === "returned"
                  ? "Returned"
                  : "Pending"
                : r.bill_amount != null
                  ? Number(r.is_disbursed)
                    ? "Disbursed"
                    : "InBill"
                  : "Approved";
          const approved = r.status === "approved" ? money(r.bill_amount ?? r.approved_amount ?? r.amount) : 0;
          const disbursed = status === "Disbursed" ? approved : 0;
          const statusDate = status === "Disbursed" ? ymd(r.disbursed_at) : ymd(r.reviewed_at || r.updated_at || r.created_at);
          return {
            id: Number(r.id),
            claim_no: billClaimNo(r),
            user_id: Number(r.user_id),
            name: r.name || "",
            code: r.code || "",
            designation: r.designation || "",
            department: r.department || "",
            branch: r.branch || "",
            created: ymd(r.created_at),
            claim_date: ymd(r.claim_date),
            status_date: statusDate,
            category: r.category || "",
            description: r.description || "",
            status,
            claim_amount: money(r.amount),
            approved_amount: approved,
            disbursed_amount: disbursed,
            remaining_amount: status === "Approved" || status === "InBill" ? money(approved - disbursed) : 0
          };
        })
        .filter((r) => dateBy === "claim" || (r.status_date >= from && r.status_date <= to))
        .filter((r) => !statuses.size || statuses.has(r.status))
        .filter((r) => !cats.size || list(r.category).some((c) => cats.has(c.toLowerCase())));

      // &limit= &page=: one page of claims (the screen's Summary and Details);
      // totals always cover every claim that matches. Without a limit every
      // claim comes back (Employee / Department wise, PDF and Excel).
      const limit = Math.min(200, Math.max(0, Math.floor(Number(req.query.limit)) || 0));
      const page = limit ? Math.min(Math.max(1, Math.floor(Number(req.query.page)) || 1), Math.max(1, Math.ceil(out.length / limit))) : 1;
      const shown = limit ? out.slice((page - 1) * limit, page * limit) : out;
      const sum = (k: "claim_amount" | "approved_amount" | "disbursed_amount" | "remaining_amount") => money(out.reduce((a, r) => a + r[k], 0));
      const totals = {
        claims: out.length,
        employees: new Set(out.map((r) => r.user_id)).size,
        claim: sum("claim_amount"),
        approved: sum("approved_amount"),
        disbursed: sum("disbursed_amount"),
        remaining: sum("remaining_amount")
      };

      if (withDetails && shown.length) {
        // Details: each claim's bill lines and who approved it when.
        const ids = shown.map((r) => r.id);
        const ph = ids.map(() => "?").join(",");
        const items: any[] = (await queryDB(`SELECT bill_claim_id, category_name, bill_date, amount, description FROM bill_claim_items WHERE bill_claim_id IN (${ph}) ORDER BY bill_date, id`, ids).catch(() => [])) || [];
        const reqs: any[] =
          (await queryDB(`SELECT source_id, status, actions_json, created_at FROM approval_requests WHERE source_type = 'bill_claim' AND source_id IN (${ph}) ORDER BY id`, ids).catch(() => [])) || [];
        const byClaim = (list: any[], key: string) => {
          const m = new Map<number, any[]>();
          for (const x of list) m.set(Number(x[key]), [...(m.get(Number(x[key])) || []), x]);
          return m;
        };
        const itemsOf = byClaim(items, "bill_claim_id");
        const reqsOf = byClaim(reqs, "source_id");
        for (const r of shown as any[]) {
          r.items = (itemsOf.get(r.id) || []).map((i) => ({ category: i.category_name, date: ymd(i.bill_date), amount: money(i.amount), description: i.description || "" }));
          r.history = [];
          for (const q of reqsOf.get(r.id) || []) {
            let actions: any[] = [];
            try {
              actions = JSON.parse(q.actions_json || "[]");
            } catch {
              actions = [];
            }
            for (const a of actions)
              r.history.push({ step: Number(a.step_order) || null, approver: a.approver_name || "", action: a.action || "", date: ymd(a.acted_at), note: a.note || a.remarks || "" });
          }
        }
      }
      res.json({ rows: shown, totals, page });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });
}
