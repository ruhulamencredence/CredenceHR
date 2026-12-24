/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// GET /api/sidebar/counts — what is waiting, per sidebar menu item
// (GlobalSidebar.tsx shows it as a red number; a group shows the sum of its
// items). Only items this account can open are counted, so no number ever
// tells anyone about a module they have no access to.
//
// Self Service items ask the page's own API (an internal request with the
// caller's own sign-in), so the count follows exactly the same rules as the
// page — a 403 there is simply no number here. Admin Panel queues are counted
// in SQL, each only with the module (and layer) that lists it, the same
// queues the Admin Dashboard's Task Status Overview counts.
//
// The answer is kept for 45 s per account (5 s with ?fresh=1, after a change),
// so pages that ask at once cost one count.

import type { Express } from "express";

interface Deps {
  authenticateToken: any;
  queryDB: (sql: string, params?: any[]) => Promise<any>;
  hasModuleLayer: (user: any, moduleKey: any, layer: string) => Promise<boolean>;
  getBillClaimDeptScope: (userId: number) => Promise<string[] | null>;
}

type Counts = Record<string, number>;

const CACHE_MS = 45_000;

export function registerSidebarCountRoutes(app: Express, deps: Deps) {
  const { authenticateToken, queryDB, hasModuleLayer, getBillClaimDeptScope } = deps;
  const cache = new Map<number, { at: number; counts: Counts }>();
  const num = async (sql: string, params: any[] = []) => {
    try {
      const r: any[] = await queryDB(sql, params);
      return Number(r?.[0]?.n || 0);
    } catch {
      return 0;
    }
  };

  app.get("/api/sidebar/counts", authenticateToken, async (req: any, res) => {
    try {
      const me = Number(req.user.id);
      const hit = cache.get(me);
      // ?fresh=1 (something just changed): a new count, unless one is seconds old.
      const maxAge = String(req.query.fresh || "") === "1" ? 5_000 : CACHE_MS;
      if (hit && Date.now() - hit.at < maxAge) return res.json(hit.counts);

      // The page's own API, as this same account. Anything but 200 = nothing.
      const base = `http://127.0.0.1:${req.socket.localPort}`;
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string" && !["host", "content-length", "connection", "accept-encoding"].includes(k)) headers[k] = v;
      }
      const ask = async (path: string): Promise<any> => {
        try {
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 15_000);
          const r = await fetch(base + path, { headers, signal: ctrl.signal }).finally(() => clearTimeout(t));
          return r.ok ? await r.json() : null;
        } catch {
          return null;
        }
      };
      const len = (v: any) => (Array.isArray(v) ? v.length : 0);
      const may = (mod: string, layer = "read") => hasModuleLayer(req.user, mod, layer).catch(() => false);
      const isSuper = req.user.role === "superadmin";

      const tasks: Record<string, Promise<number>> = {
        // ---- Self Service
        credenceMail: ask("/api/mail/counts").then((d) => Number(d?.inboxUnread || 0)),
        chat: ask("/api/chat/unread-count").then((d) => Number(d?.count || 0)),
        alerts: ask("/api/alerts/unread-count").then((d) => Number(d?.count || 0)),
        noticeBoard: ask("/api/notices/board").then((d) =>
          Array.isArray(d) ? d.filter((n: any) => !n.mine && !n.ended && (n.require_ack ? !n.acknowledged_at : !n.opened_at)).length : 0
        ),
        approveApplications: ask("/api/my-approvals").then(len),
        myTasks: ask("/api/tasks/mine").then((d) =>
          Array.isArray(d?.assigned) ? d.assigned.filter((t: any) => !["done", "cancelled"].includes(String(t.status))).length : 0
        ),
        mySignatures: ask("/api/esign/my").then((d) => (Array.isArray(d) ? d.filter((x: any) => x.my_turn).length : 0)),
        assetManagement: ask("/api/assets/my").then((d) => (Array.isArray(d) ? d.filter((a: any) => !a.acknowledged_at).length : 0)),
        teamOt: ask("/api/ot/approvals").then((d) => len(d?.entries)),
        // Someone asked you to be their reliever and you haven't answered.
        leaveApplication: num(
          "SELECT COUNT(*) AS n FROM leave_applications WHERE reliever_id = ? AND status = 'pending' AND reliever_status = 'pending'",
          [me]
        ),
        // Your claims sent back to you to correct and send again.
        userBillClaims: num("SELECT COUNT(*) AS n FROM bill_claims WHERE user_id = ? AND edit_state = 'returned'", [me])
      };

      // ---- Admin Panel queues (module / layer first)
      const admin: [string, string, string, () => Promise<number>][] = [
        ["leave_applications", "leave_applications", "read", () => num("SELECT COUNT(*) AS n FROM leave_applications WHERE status = 'pending'")],
        [
          "attendance",
          "attendance",
          "read",
          // Remote Attendance: remote check-in / out reviews only. Timesheet edits
          // are Timesheet Corrections' (below) — once each, not with their approval too.
          // An In / Out given outside the person's Project waits as a correction
          // (offsite_in / offsite_out) — it is remote attendance too.
          async () =>
            (await num("SELECT COUNT(*) AS n FROM approval_requests WHERE status = 'pending' AND source_type = 'attendance'")) +
            (await num("SELECT COUNT(*) AS n FROM attendance_corrections WHERE status = 'pending' AND (offsite_in = 1 OR offsite_out = 1)"))
        ],
        [
          "timesheet_corrections",
          "timesheet_corrections",
          "read",
          () => num("SELECT COUNT(*) AS n FROM attendance_corrections WHERE status = 'pending' AND offsite_in = 0 AND offsite_out = 0")
        ],
        ["claims", "claims", "read", () => num("SELECT COUNT(*) AS n FROM approval_requests WHERE status = 'pending' AND source_type = 'claim'")],
        [
          "bill_claim",
          "bill_claim",
          "read",
          async () => {
            // A Department-scoped Bill Claim admin counts only their Departments.
            const scope = isSuper ? null : await getBillClaimDeptScope(me);
            if (!scope) return num("SELECT COUNT(*) AS n FROM bill_claims WHERE status = 'pending'");
            if (scope.length === 0) return 0;
            return num(
              `SELECT COUNT(*) AS n FROM bill_claims bc JOIN all_employees e ON e.user_id = bc.user_id
               WHERE bc.status = 'pending' AND e.department IN (${scope.map(() => "?").join(",")})`,
              scope
            );
          }
        ],
        ["disbursement", "disbursement", "read", () => num("SELECT COUNT(*) AS n FROM conveyance_bills WHERE COALESCE(is_disbursed, 0) = 0")],

        ["asset_management", "asset_management", "read", () => num("SELECT COUNT(*) AS n FROM asset_requisitions WHERE status IN ('pending', 'manager_approved')")],
        ["vehicle_management", "vehicle_management", "read", () => num("SELECT COUNT(*) AS n FROM vehicle_requisitions WHERE status = 'pending'")],
        ["exit_offboarding", "exit_offboarding", "read", () => num("SELECT COUNT(*) AS n FROM exit_requests WHERE status IN ('pending', 'clearance')")],
        ["grievance_disciplinary", "grievance_disciplinary", "read", () => num("SELECT COUNT(*) AS n FROM grievances WHERE status IN ('open', 'investigating')")],
        ["hr_operations_actions", "hr_operations", "read", () => num("SELECT COUNT(*) AS n FROM hr_actions WHERE status = 'pending'")],
        [
          "hr_operations_letters",
          "hr_operations",
          "read",
          async () =>
            (await num("SELECT COUNT(*) AS n FROM hr_letter_requests WHERE status = 'pending'")) +
            (await num("SELECT COUNT(*) AS n FROM hr_info_requests WHERE status = 'submitted'"))
        ],
        [
          "hr_operations_onboarding",
          "hr_operations",
          "read",
          () =>
            num(
              `SELECT COUNT(DISTINCT i.employee_id) AS n FROM hr_onboarding_items i JOIN all_employees e ON e.id = i.employee_id
               WHERE i.status = 'pending' AND COALESCE(e.is_active, 1) = 1`
            )
        ],
        ["hr_operations_requisitions", "hr_operations", "requisitions", () => num("SELECT COUNT(*) AS n FROM employee_requisitions WHERE status = 'requested'")],
        ["mobile_bill", "mobile_bill", "read", () => num("SELECT COUNT(*) AS n FROM approval_requests WHERE status = 'pending' AND source_type = 'mobile_limit_request'")],
        ["user_feedback", "user_feedback", "read", () => num("SELECT COUNT(*) AS n FROM app_feedback WHERE status = 'pending'")],
        ["chat_reports", "chat_reports", "read", () => num("SELECT COUNT(*) AS n FROM chat_reports WHERE status = 'open'")]
      ];
      for (const [key, mod, layer, count] of admin) tasks[key] = may(mod, layer).then((ok) => (ok ? count() : 0));
      // Payroll: loan / advance requests (HR or Accounts' Loans layer), a
      // month HR submitted (Accounts' Run Payroll layer) and a month Accounts
      // returned (HR's "Payroll").
      tasks.payroll = (async () => {
        const [prep, loans, calc, hrd, md] = await Promise.all([
          may("payroll", "read"),
          may("payroll", "loans_manage"),
          may("payroll", "payroll_calculate"),
          may("payroll", "hrd_review"),
          may("payroll", "md_approve")
        ]);
        // Days-first order: days with the HR Director, salaries with the MD.
        const [adv, sub, ret, hrdDays, mdFinal] = await Promise.all([
          prep || loans ? num("SELECT COUNT(*) AS n FROM advance_requests WHERE status = 'pending'") : Promise.resolve(0),
          calc ? num("SELECT COUNT(*) AS n FROM payroll_run_drafts WHERE status = 'submitted'") : Promise.resolve(0),
          prep ? num("SELECT COUNT(*) AS n FROM payroll_run_drafts WHERE status = 'returned'") : Promise.resolve(0),
          hrd ? num("SELECT COUNT(*) AS n FROM payroll_batches WHERE status = 'days_hrd'") : Promise.resolve(0),
          md ? num("SELECT COUNT(*) AS n FROM payroll_batches WHERE status = 'md_final'") : Promise.resolve(0)
        ]);
        return adv + sub + ret + hrdDays + mdFinal;
      })();
      // Users: password requests (layer) + photo approvals (Superadmin only).
      tasks.users = (async () => {
        const [pw, photo] = await Promise.all([
          may("users", "password_requests").then((ok) => (ok ? ask("/api/password-requests").then(len) : 0)),
          isSuper ? num("SELECT COUNT(*) AS n FROM profile_photo_requests WHERE status = 'pending'") : Promise.resolve(0)
        ]);
        return pw + photo;
      })();

      const keys = Object.keys(tasks);
      const values = await Promise.all(keys.map((k) => tasks[k].catch(() => 0)));
      const counts: Counts = {};
      keys.forEach((k, i) => {
        if (values[i] > 0) counts[k] = values[i];
      });
      cache.set(me, { at: Date.now(), counts });
      res.json(counts);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}
