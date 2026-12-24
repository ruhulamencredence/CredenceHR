/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Dashboard -> Pending Leave Application: every leave application still
// waiting, one page at a time, with all a row shows already in the answer (the
// popup used to ask /api/approval-details once per row — hundreds at a time).
// Same access as GET /api/leave-applications/report: the 'leave_applications'
// module and its Department scope. Deciding goes through the usual routes,
// which check the person again; `mine` only says whose turn it is.

import type { Express } from "express";
import { isMyTurn, loadTurnContext, turnUserIds } from "./approvalTurn";

interface Deps {
  authenticateToken: any;
  requireAdmin: any;
  requireModule: (key: any) => any;
  queryDB: (sql: string, params?: any[]) => Promise<any>;
  getLeaveApplicationDeptScope: (userId: number) => Promise<string[] | null>;
  getApprovalChain: () => Promise<any[]>;
  buildLeaveTypeLabelResolver: () => Promise<(leaveType: string) => string>;
}

const day = (v: any) => (v ? String(v).slice(0, 10) : null);
const ageOf = (days: number) => (days >= 3 ? "old" : days >= 1 ? "mid" : "today");

export function registerPendingLeaveRoutes(app: Express, deps: Deps) {
  const { authenticateToken, requireAdmin, requireModule, queryDB, getLeaveApplicationDeptScope, getApprovalChain, buildLeaveTypeLabelResolver } = deps;

  app.get("/api/leave-applications/pending", authenticateToken, requireAdmin, requireModule("leave_applications"), async (req: any, res) => {
    try {
      const me = { id: Number(req.user.id), role: String(req.user.role) };
      const text = (k: string) => String(req.query[k] || "").trim();
      const limit = Math.min(200, Math.max(1, Math.floor(Number(req.query.limit)) || 20));
      const offset = Math.max(0, Math.floor(Number(req.query.offset)) || 0);

      const [apps, users, employees, requests, ctx, labelOf, deptScope] = await Promise.all([
        queryDB("SELECT *, DATEDIFF(NOW(), created_at) AS waiting_days FROM leave_applications WHERE status = 'pending' ORDER BY created_at DESC, id DESC"),
        queryDB("SELECT id, name FROM users"),
        queryDB("SELECT user_id, company_id, employee_id, designation, department FROM all_employees WHERE user_id IS NOT NULL ORDER BY id"),
        queryDB("SELECT * FROM approval_requests WHERE source_type = 'leave_application' AND status = 'pending' ORDER BY id"),
        loadTurnContext(queryDB, getApprovalChain),
        buildLeaveTypeLabelResolver(),
        me.role === "superadmin" ? null : getLeaveApplicationDeptScope(me.id)
      ]);
      const names = new Map<number, string>(users.map((u: any) => [Number(u.id), u.name]));
      const empOf = new Map<number, any>();
      for (const e of employees) if (!empOf.has(Number(e.user_id))) empOf.set(Number(e.user_id), e);
      const requestOf = new Map<number, any>(requests.map((r: any) => [Number(r.source_id), r]));

      // Where each one stands: with its Reliever, with the Approver the
      // employee picked (old applications), or on a Layer of its approval.
      const all = (apps as any[])
        .filter((a) => !deptScope || deptScope.includes(empOf.get(Number(a.user_id))?.department))
        .map((a) => {
          const emp = empOf.get(Number(a.user_id));
          const ar = requestOf.get(Number(a.id)) || null;
          let stage: "reliever" | "direct" | "layer" | "none" = "none";
          let waitingIds: number[] = [];
          let mine = false;
          if (a.reliever_id && a.reliever_status === "pending") {
            stage = "reliever";
            waitingIds = [Number(a.reliever_id)];
            mine = Number(a.reliever_id) === me.id;
          } else if (a.approver_id) {
            stage = "direct";
            waitingIds = [Number(a.approver_id)];
            mine = Number(a.approver_id) === me.id;
          } else if (ar) {
            stage = "layer";
            waitingIds = turnUserIds(ar, ctx);
            mine = isMyTurn(ar, me, ctx);
          }
          return {
            a,
            ar,
            stage,
            waitingIds,
            mine,
            days: Math.max(0, Number(a.waiting_days) || 0),
            name: names.get(Number(a.user_id)) || "(account removed)",
            code: emp?.employee_id || null,
            designation: emp?.designation || null,
            department: emp?.department || null,
            companyId: emp?.company_id != null ? Number(emp.company_id) : null,
            typeLabel: labelOf(a.leave_type)
          };
        });

      const q = text("q").toLowerCase();
      const department = text("department");
      const type = text("type");
      const who = text("who");
      const age = text("age");
      const matches = all.filter(
        (x) =>
          (!department || (department === "-" ? !x.department : x.department === department)) &&
          (!type || x.a.leave_type === type) &&
          (!q || [x.name, x.code, x.designation, x.department].some((v) => String(v || "").toLowerCase().includes(q)))
      );
      const whoOk = (x: (typeof all)[number]) => !who || who === "all" || (who === "me") === x.mine;
      const ageOk = (x: (typeof all)[number]) => !age || age === "all" || ageOf(x.days) === age;
      // Each chip counts what picking it would show, the other chip row kept.
      const byWho = matches.filter(ageOk);
      const byAge = matches.filter(whoOk);
      const countAge = (k: string) => byAge.filter((x) => ageOf(x.days) === k).length;

      const list = byAge.filter(ageOk);
      const sort = text("sort");
      if (sort === "oldest") list.reverse();
      else if (sort === "start") list.sort((x, y) => String(x.a.start_date).localeCompare(String(y.a.start_date)));
      else if (sort === "name") list.sort((x, y) => x.name.localeCompare(y.name));

      const page = list.slice(offset, offset + limit);
      const idsOf = (v: any[]) => [...new Set(v.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
      const ph = (v: any[]) => v.map(() => "?").join(",");
      // An approver may belong to another company of the group.
      const people = idsOf(page.flatMap((x) => [...x.waitingIds, x.a.reliever_id])).filter((id) => !names.has(id));
      const applicants = idsOf(page.map((x) => x.a.user_id));
      const [otherNames, taken] = await Promise.all([
        people.length ? queryDB(`/*unscoped*/ SELECT id, name FROM users WHERE id IN (${ph(people)})`, people) : [],
        applicants.length
          ? queryDB(
              `SELECT user_id, leave_type, YEAR(start_date) AS y, SUM(day_count) AS n FROM leave_applications
                WHERE status = 'approved' AND user_id IN (${ph(applicants)}) GROUP BY user_id, leave_type, YEAR(start_date)`,
              applicants
            )
          : []
      ]);
      for (const u of otherNames || []) names.set(Number(u.id), u.name);
      const takenOf = new Map<string, number>((taken || []).map((t: any) => [`${t.user_id}:${t.leave_type}:${t.y}`, Number(t.n)]));

      const labels = new Map<string, string>(all.map((x) => [x.a.leave_type, x.typeLabel]));
      res.setHeader("Cache-Control", "no-store");
      res.json({
        total: list.length,
        all_total: all.length,
        all_mine: all.filter((x) => x.mine).length,
        counts: {
          all: byWho.length,
          me: byWho.filter((x) => x.mine).length,
          others: byWho.filter((x) => !x.mine).length,
          today: countAge("today"),
          mid: countAge("mid"),
          old: countAge("old")
        },
        departments: [...new Set(all.map((x) => x.department).filter(Boolean))].sort(),
        no_department: all.some((x) => !x.department),
        types: [...labels].map(([key, label]) => ({ key, label })).sort((x, y) => x.label.localeCompare(y.label)),
        rows: page.map((x) => {
          const year = String(x.a.start_date || "").slice(0, 4);
          return {
            id: Number(x.a.id),
            // The applicant's company: a group view decides each one there.
            company_id: x.companyId,
            user_id: Number(x.a.user_id),
            name: x.name,
            code: x.code,
            designation: x.designation,
            department: x.department,
            type_label: x.typeLabel,
            start_date: day(x.a.start_date),
            end_date: day(x.a.end_date),
            days: Number(x.a.day_count),
            half_day: !!Number(x.a.is_half_day),
            abroad: !!Number(x.a.is_foreign_leave),
            purpose: x.a.purpose || null,
            applied_on: day(x.a.apply_date || x.a.created_at),
            year,
            taken_this_year: takenOf.get(`${x.a.user_id}:${x.a.leave_type}:${year}`) || 0,
            reliever: x.a.reliever_id ? names.get(Number(x.a.reliever_id)) || null : null,
            reliever_status: x.a.reliever_status || null,
            reliever_remarks: x.a.reliever_remarks || null,
            remarks: x.a.remarks || null,
            waiting_days: x.days,
            stage: x.stage,
            step: x.ar ? Number(x.ar.current_step) : null,
            steps: x.ar ? Number(x.ar.total_steps) : null,
            request_id: x.ar ? Number(x.ar.id) : null,
            // Nobody to decide it: no approver set, or nobody active on its Layer.
            no_approver: x.stage === "none" || (!!x.ar && (Number(x.ar.awaiting_approver) === 1 || (!!x.ar.stuck_since && !x.ar.adhoc_approver_id))),
            mine: x.mine,
            waiting_on: x.waitingIds.map((id) => names.get(id)).filter(Boolean)
          };
        })
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}
