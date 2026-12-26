/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Leave Manage -> Reports (19 Dec 2026): four read-only reports, each behind
// its own explicit-only Leave Manage layer (LEAVE_MANAGE_LAYER_KEYS in
// server.ts): report_balance, report_analysis, report_summary,
// report_approver. Nobody gets them until the layer is ticked; a Superadmin
// always does. Registered from registerLeaveRoutes(), which hands in its own
// Leave Year and approver helpers so these reports count leave exactly the
// way the balances do.
//
//   GET /api/leave-reports/options    people, Leave Types, groups, years, filter lists
//   GET /api/leave-reports/balance    Employee Leave Balance (a year: live or a snapshot)
//   GET /api/leave-reports/analysis   Employee Leave Analysis (each person's applications)
//   GET /api/leave-reports/summary    Leave Summary (per person, a date range)
//   GET /api/leave-reports/approvers  Approver History (each approval step)

import type { Express } from "express";
import { activeGroupId } from "./companyContext";
import { leaveDaysFrom } from "./leaveYearSplit";

export const LEAVE_REPORT_LAYERS = ["report_balance", "report_analysis", "report_summary", "report_approver"] as const;
type ReportLayer = (typeof LEAVE_REPORT_LAYERS)[number];

interface Deps {
  authenticateToken: any;
  queryDB: (sql: string, params?: any[]) => Promise<any>;
  requireLeaveManager: any;
  // One layer, or any one of several.
  requireLeaveManagerLayer: (layer: any) => any;
  getCurrentStepApprovers: (request: any) => Promise<{ user_id: number; user_name: string | null }[]>;
  currentLeaveYear: () => Promise<{ start: string; end: string; label: number }>;
  leaveYearStartMd: () => Promise<string>;
  leaveYearWindow: (md: string, today: string) => { start: string; end: string; label: number };
}

const FIXED: { key: string; type: string; label: string }[] = [
  { key: "casual_leave", type: "casual", label: "Casual Leave" },
  { key: "sick_leave", type: "sick", label: "Sick Leave" },
  { key: "leave_without_pay", type: "without_pay", label: "Leave Without Pay" }
];
const TYPE_TO_KEY: Record<string, string> = { casual: "casual_leave", sick: "sick_leave", without_pay: "leave_without_pay" };
const keyOfType = (t: string) => TYPE_TO_KEY[t] || t;
const ymd = (v: any): string | null => {
  if (!v) return null;
  if (v instanceof Date) return new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  return String(v).slice(0, 10);
};
const isYmd = (s: any) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const num = (v: any) => Number(v) || 0;
const round2 = (n: number) => Math.round(n * 100) / 100;
const STATUS_LABEL: Record<string, string> = { pending: "Pending", approved: "Finally Approved", rejected: "Rejected", cancelled: "Cancelled" };

export function registerLeaveReportRoutes(app: Express, d: Deps) {
  const { authenticateToken, queryDB, requireLeaveManager, requireLeaveManagerLayer, getCurrentStepApprovers, currentLeaveYear } = d;
  const gate = (layer: ReportLayer | readonly ReportLayer[]) => [authenticateToken, requireLeaveManager, requireLeaveManagerLayer(layer)];

  // Who appears in the reports: the same people who hold leave balances
  // (LEAVE_PEOPLE in LeaveRoutes.ts), with their Employee record.
  async function loadPeople(): Promise<any[]> {
    const rows: any[] =
      (await queryDB(
        `SELECT u.id AS user_id, u.name, COALESCE(u.is_blocked, 0) AS is_blocked,
                e.employee_id AS employee_code, e.designation, e.department, e.division,
                COALESCE(b.branch_name, e.branch) AS branch, e.joining_date, e.job_status, e.is_active
           FROM users u
           LEFT JOIN all_employees e ON e.user_id = u.id
           LEFT JOIN branches b ON b.id = e.branch_id
          WHERE (u.role IN ('admin', 'user') OR (u.role = 'superadmin' AND e.id IS NOT NULL))`
      )) || [];
    const seen = new Set<number>();
    return rows
      .filter((r) => (seen.has(Number(r.user_id)) ? false : (seen.add(Number(r.user_id)), true)))
      .map((r) => ({
        user_id: Number(r.user_id),
        name: r.name || "",
        employee_code: r.employee_code || "",
        designation: r.designation || "",
        department: r.department || "",
        division: r.division || "",
        branch: r.branch || "",
        joining_date: ymd(r.joining_date),
        job_status: r.job_status || "",
        active: Number(r.is_blocked) !== 1 && (r.is_active === null || r.is_active === undefined || Number(r.is_active) === 1)
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async function leaveTypes(): Promise<{ key: string; type: string; label: string }[]> {
    const cats: any[] = (await queryDB("SELECT category_key, label FROM leave_categories ORDER BY id")) || [];
    return [...FIXED, ...cats.map((c) => ({ key: String(c.category_key), type: String(c.category_key), label: String(c.label) }))];
  }

  // The filters every report shares: one person, Branch, Division,
  // Department, Designation; inactive people only when asked.
  function filterPeople(people: any[], q: any): any[] {
    const uid = Number(q.user_id) || 0;
    const eq = (a: string, b: any) => !b || String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
    return people.filter(
      (p) =>
        (!uid || p.user_id === uid) &&
        (uid || q.inactive === "1" || p.active) &&
        eq(p.branch, q.branch) &&
        eq(p.division, q.division) &&
        eq(p.department, q.department) &&
        eq(p.designation, q.designation)
    );
  }

  // Each person's Leave Group (their Balance Workflow) and the days it gives
  // per Leave Type: General first, then a Designation workflow's own values
  // win — the order applyAllActiveWorkflows applies them in.
  async function groupsFor(people: any[]) {
    const wfs: any[] = (await queryDB("SELECT id, name, scope_type, designation FROM leave_balance_workflows WHERE is_active = 1")) || [];
    const items: any[] = (await queryDB("SELECT workflow_id, category_key, balance_days FROM leave_balance_workflow_items")) || [];
    const itemsBy = new Map<number, any[]>();
    for (const it of items) itemsBy.set(Number(it.workflow_id), [...(itemsBy.get(Number(it.workflow_id)) || []), it]);
    const general = wfs.filter((w) => w.scope_type === "general");
    const byDesig = new Map<string, any[]>();
    for (const w of wfs.filter((w) => w.scope_type !== "general")) {
      const k = String(w.designation || "").trim().toLowerCase();
      byDesig.set(k, [...(byDesig.get(k) || []), w]);
    }
    const out = new Map<number, { group: string | null; allowed: Record<string, number> }>();
    for (const p of people) {
      const mine = [...general, ...(byDesig.get(String(p.designation).trim().toLowerCase()) || [])];
      const allowed: Record<string, number> = {};
      for (const w of mine) for (const it of itemsBy.get(Number(w.id)) || []) allowed[String(it.category_key)] = num(it.balance_days);
      const named = mine.filter((w) => w.scope_type !== "general").pop() || mine[0];
      out.set(p.user_id, { group: named ? String(named.name) : null, allowed });
    }
    return { out, names: wfs.map((w) => String(w.name)) };
  }

  // Days of pending/approved leave from `start` on (and, with `end`, up to
  // it), per person and Leave Type — counted like getUsedThisYear does.
  async function usedDays(start: string, end: string | null) {
    const apps: any[] =
      (await queryDB(
        `SELECT user_id, leave_type, start_date, end_date, day_count, status FROM leave_applications
          WHERE status IN ('pending', 'approved') AND end_date >= ?${end ? " AND start_date <= ?" : ""}`,
        end ? [start, end] : [start]
      )) || [];
    const after = end ? new Date(Date.parse(`${end}T00:00:00Z`) + 86400000).toISOString().slice(0, 10) : null;
    const used = new Map<string, { approved: number; pending: number }>();
    for (const a of apps) {
      let days = await leaveDaysFrom(queryDB, a, start);
      if (after) days -= await leaveDaysFrom(queryDB, a, after);
      if (days <= 0) continue;
      const k = `${Number(a.user_id)}|${keyOfType(String(a.leave_type))}`;
      const u = used.get(k) || { approved: 0, pending: 0 };
      if (a.status === "approved") u.approved += days;
      else u.pending += days;
      used.set(k, u);
    }
    return used;
  }

  async function currentBalances(): Promise<Map<string, number>> {
    const m = new Map<string, number>();
    for (const b of ((await queryDB("SELECT user_id, casual_leave, sick_leave, leave_without_pay FROM leave_balances")) as any[]) || []) {
      for (const f of FIXED) m.set(`${Number(b.user_id)}|${f.key}`, num(b[f.key]));
    }
    for (const b of ((await queryDB("SELECT b.user_id, c.category_key, b.balance FROM leave_category_balances b JOIN leave_categories c ON c.id = b.category_id")) as any[]) || []) {
      m.set(`${Number(b.user_id)}|${b.category_key}`, num(b.balance));
    }
    return m;
  }

  // The newest snapshot of a Leave Year: the rollover's copy (the closed
  // year's last balance) first, else the newest of any kind.
  async function snapshotOf(year: number): Promise<any | null> {
    const rows: any[] =
      (await queryDB(
        "SELECT * FROM leave_balance_snapshots WHERE group_id = ? AND leave_year = ? ORDER BY (kind = 'rollover') DESC, id DESC LIMIT 1",
        [activeGroupId(), year]
      ).catch(() => [])) || [];
    return rows[0] || null;
  }

  app.get("/api/leave-reports/options", ...gate(LEAVE_REPORT_LAYERS), async (_req: any, res) => {
    try {
      const [people, types, cur] = await Promise.all([loadPeople(), leaveTypes(), currentLeaveYear()]);
      const { names } = await groupsFor([]);
      // (A server without Balance Snapshots yet just offers the current year.)
      const snapYears: any[] = (await queryDB("SELECT DISTINCT leave_year FROM leave_balance_snapshots WHERE group_id = ? ORDER BY leave_year DESC", [activeGroupId()]).catch(() => [])) || [];
      const years = [cur.label, ...snapYears.map((r) => Number(r.leave_year)).filter((y) => y !== cur.label)].sort((a, b) => b - a);
      const distinct = (k: string) => [...new Set(people.map((p) => p[k]).filter(Boolean))].sort();
      res.json({
        people,
        types,
        groups: names,
        years,
        current_year: cur,
        branches: distinct("branch"),
        divisions: distinct("division"),
        departments: distinct("department"),
        designations: distinct("designation")
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Employee Leave Balance. The current Leave Year is live: Allowed (from the
  // person's Leave Group), Carried (from the rollover snapshot, up to the
  // carry-forward limit), Taken (approved), Pending, Balance (now), and
  // Adjustment = what the balance has that those don't explain (changed by
  // hand, the Joiner & Probation rules, accrual). A past year comes from its
  // snapshot: Taken and the closing Balance only.
  app.get("/api/leave-reports/balance", ...gate("report_balance"), async (req: any, res) => {
    try {
      const q = req.query || {};
      const cur = await currentLeaveYear();
      const year = Number(q.year) || cur.label;
      const types = await leaveTypes();
      const wantType = q.type ? String(q.type) : "";
      const shownTypes = types.filter((t) => !wantType || t.key === wantType);
      const people = filterPeople(await loadPeople(), q);
      const { out: groups } = await groupsFor(people);
      const wantGroup = q.group ? String(q.group) : "";
      const withNoGroup = q.no_group === "1";
      const rows: any[] = [];

      if (year === cur.label) {
        const [bal, used] = await Promise.all([currentBalances(), usedDays(cur.start, null)]);
        const prevSnap = await snapshotOf(cur.label - 1);
        const prevBal = new Map<string, number>();
        if (prevSnap && prevSnap.kind === "rollover") {
          for (const r of ((await queryDB("SELECT user_id, balance_key, balance + booked_next - late_days AS balance FROM leave_balance_snapshot_rows WHERE snapshot_id = ?", [prevSnap.id])) as any[]) || []) {
            prevBal.set(`${Number(r.user_id)}|${r.balance_key}`, num(r.balance));
          }
        }
        const carryMax = new Map<string, number>();
        for (const r of ((await queryDB("SELECT category_key, carry_forward_max FROM leave_category_policies WHERE carry_forward_max IS NOT NULL")) as any[]) || []) {
          carryMax.set(keyOfType(String(r.category_key)), Math.max(0, num(r.carry_forward_max)));
        }
        for (const p of people) {
          const g = groups.get(p.user_id) || { group: null, allowed: {} };
          if (wantGroup && g.group !== wantGroup) continue;
          if (!g.group && !withNoGroup && !wantGroup) continue;
          for (const t of shownTypes) {
            const k = `${p.user_id}|${t.key}`;
            const allowed = g.allowed[t.key];
            const has = bal.has(k) || used.has(k) || allowed !== undefined;
            if (!has) continue;
            const u = used.get(k) || { approved: 0, pending: 0 };
            const balance = bal.get(k) || 0;
            const carried = carryMax.has(t.key) && prevBal.has(k) ? Math.min(prevBal.get(k) || 0, carryMax.get(t.key) || 0) : 0;
            const adjustment = allowed === undefined ? null : round2(balance - (allowed + carried - u.approved - u.pending));
            rows.push({
              ...p,
              group: g.group,
              type_key: t.key,
              type_label: t.label,
              allowed: allowed === undefined ? null : allowed,
              carried,
              adjustment,
              taken: round2(u.approved),
              pending: round2(u.pending),
              balance: round2(balance)
            });
          }
        }
        return res.json({ year, live: true, window: cur, rows });
      }

      const snap = await snapshotOf(year);
      if (!snap) return res.json({ year, live: false, snapshot: null, rows: [] });
      const sRows: any[] = (await queryDB("SELECT user_id, balance_key, label, balance + booked_next - late_days AS balance, taken_days + late_days AS taken_days FROM leave_balance_snapshot_rows WHERE snapshot_id = ?", [snap.id])) || [];
      const byKey = new Map<string, any>(sRows.map((r) => [`${Number(r.user_id)}|${r.balance_key}`, r]));
      const labelOf = new Map<string, string>(types.map((t) => [t.key, t.label]));
      for (const r of sRows) if (!labelOf.has(r.balance_key)) labelOf.set(r.balance_key, r.label || r.balance_key);
      const keys = [...labelOf.keys()].filter((k) => !wantType || k === wantType);
      for (const p of people) {
        const g = groups.get(p.user_id) || { group: null, allowed: {} };
        if (wantGroup && g.group !== wantGroup) continue;
        for (const key of keys) {
          const r = byKey.get(`${p.user_id}|${key}`);
          if (!r) continue;
          rows.push({ ...p, group: g.group, type_key: key, type_label: labelOf.get(key), allowed: null, carried: null, adjustment: null, taken: round2(num(r.taken_days)), pending: null, balance: round2(num(r.balance)) });
        }
      }
      res.json({ year, live: false, snapshot: { id: snap.id, kind: snap.kind, created_at: snap.created_at, year_start: ymd(snap.year_start), year_end: ymd(snap.year_end) }, rows });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Applications whose days touch [from, to], with the Leave Type label and
  // who approved each step.
  async function applicationsIn(from: string, to: string, userIds: number[], q: any) {
    if (!userIds.length) return [];
    const ph = userIds.map(() => "?").join(",");
    const params: any[] = [to, from, ...userIds];
    let extra = "";
    if (q.type) {
      extra += " AND la.leave_type = ?";
      const t = String(q.type);
      params.push(Object.keys(TYPE_TO_KEY).find((k) => TYPE_TO_KEY[k] === t) || t);
    }
    const st = String(q.status || "");
    if (["pending", "approved", "rejected", "cancelled"].includes(st)) {
      extra += " AND la.status = ?";
      params.push(st);
    }
    const apps: any[] =
      (await queryDB(
        `SELECT la.id, la.user_id, la.leave_type, la.start_date, la.end_date, la.day_count, la.is_half_day, la.purpose, la.remarks, la.status, la.apply_date, la.created_at
           FROM leave_applications la
          WHERE la.start_date <= ? AND la.end_date >= ? AND la.user_id IN (${ph})${extra}
          ORDER BY la.leave_type, la.start_date`,
        params
      )) || [];
    const ids = apps.map((a) => Number(a.id));
    const approvedBy = new Map<number, string[]>();
    if (ids.length) {
      const ars: any[] = (await queryDB(`SELECT source_id, actions_json FROM approval_requests WHERE source_type = 'leave_application' AND source_id IN (${ids.map(() => "?").join(",")})`, ids)) || [];
      for (const ar of ars) {
        let acts: any[] = [];
        try {
          acts = JSON.parse(ar.actions_json || "[]");
        } catch {
          acts = [];
        }
        approvedBy.set(Number(ar.source_id), acts.filter((a) => a && a.approver_name).map((a) => String(a.approver_name)));
      }
    }
    return apps.map((a) => ({
      id: Number(a.id),
      user_id: Number(a.user_id),
      leave_type: String(a.leave_type),
      type_key: keyOfType(String(a.leave_type)),
      apply_date: ymd(a.apply_date) || ymd(a.created_at),
      from: ymd(a.start_date),
      to: ymd(a.end_date),
      days: num(a.day_count),
      half_day: !!Number(a.is_half_day),
      remarks: a.purpose || a.remarks || "",
      status: String(a.status),
      status_label: STATUS_LABEL[String(a.status)] || String(a.status),
      approved_by: approvedBy.get(Number(a.id)) || []
    }));
  }

  function rangeOf(q: any, cur: { start: string; end: string }): { from: string; to: string } | null {
    const from = isYmd(q.from) ? String(q.from) : cur.start;
    const to = isYmd(q.to) ? String(q.to) : cur.end;
    if (from > to) return null;
    return { from, to };
  }

  // Employee Leave Analysis: each person's details and their applications in
  // the date range (approved only unless another status is asked for).
  app.get("/api/leave-reports/analysis", ...gate("report_analysis"), async (req: any, res) => {
    try {
      const q = { ...(req.query || {}) };
      if (q.status === undefined) q.status = "approved";
      if (q.status === "all") q.status = "";
      const cur = await currentLeaveYear();
      const r = rangeOf(q, cur);
      if (!r) return res.status(400).json({ error: "The From date is after the To date." });
      const types = await leaveTypes();
      const labelOf = new Map(types.map((t) => [t.key, t.label]));
      const people = filterPeople(await loadPeople(), q);
      const apps = await applicationsIn(r.from, r.to, people.map((p) => p.user_id), q);
      const byUser = new Map<number, any[]>();
      for (const a of apps) byUser.set(a.user_id, [...(byUser.get(a.user_id) || []), { ...a, type_label: labelOf.get(a.type_key) || a.leave_type }]);
      const out = people
        .filter((p) => byUser.has(p.user_id) || Number(q.user_id) === p.user_id)
        .map((p) => {
          const list = byUser.get(p.user_id) || [];
          const totals: Record<string, number> = {};
          for (const a of list) if (a.status === "approved" || a.status === "pending") totals[a.type_label] = round2((totals[a.type_label] || 0) + a.days);
          return { ...p, applications: list, totals };
        });
      res.json({ from: r.from, to: r.to, people: out });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Leave Summary: per person, days taken by Leave Type in the range, what
  // is waiting, the Leave Year's opening (balance now + used this year) and
  // remaining balance, and the reasons of the latest applications.
  app.get("/api/leave-reports/summary", ...gate("report_summary"), async (req: any, res) => {
    try {
      const q = req.query || {};
      const cur = await currentLeaveYear();
      const r = rangeOf(q, cur);
      if (!r) return res.status(400).json({ error: "The From date is after the To date." });
      const types = await leaveTypes();
      const shown = types.filter((t) => !q.type || t.key === String(q.type));
      const people = filterPeople(await loadPeople(), q);
      const [bal, usedYear, usedRange] = await Promise.all([currentBalances(), usedDays(cur.start, null), usedDays(r.from, r.to)]);
      const apps = await applicationsIn(r.from, r.to, people.map((p) => p.user_id), { ...q, status: "" });
      const appsBy = new Map<number, any[]>();
      for (const a of apps) appsBy.set(a.user_id, [...(appsBy.get(a.user_id) || []), a]);
      let pendingCount = 0;
      let rejectedCount = 0;
      const typeTotals: Record<string, number> = {};
      const rows = people.map((p) => {
        const taken: Record<string, number> = {};
        let pending = 0;
        let opening = 0;
        let remaining = 0;
        for (const t of shown) {
          const k = `${p.user_id}|${t.key}`;
          const ur = usedRange.get(k);
          taken[t.key] = round2(ur?.approved || 0);
          pending += ur?.pending || 0;
          typeTotals[t.key] = (typeTotals[t.key] || 0) + (ur?.approved || 0);
          const uy = usedYear.get(k);
          // Without Pay is not an entitlement: left out of Opening / Remaining.
          if (t.key !== "leave_without_pay") remaining += bal.get(k) || 0;
          if (t.key !== "leave_without_pay") opening += (bal.get(k) || 0) + (uy?.approved || 0) + (uy?.pending || 0);
        }
        const mine = appsBy.get(p.user_id) || [];
        pendingCount += mine.filter((a) => a.status === "pending").length;
        rejectedCount += mine.filter((a) => a.status === "rejected").length;
        const latest = [...mine]
          .sort((a, b) => String(b.from).localeCompare(String(a.from)))
          .slice(0, 2)
          .map((a) => ({ date: a.from, remarks: a.remarks, status: a.status }));
        return { ...p, taken, pending: round2(pending), opening: round2(opening), remaining: round2(remaining), latest, applications: mine.length };
      });
      const top = Object.entries(typeTotals).sort((a, b) => b[1] - a[1])[0];
      const totalTaken = Object.values(typeTotals).reduce((s, v) => s + v, 0);
      res.json({
        from: r.from,
        to: r.to,
        year: cur,
        types: shown.map((t) => ({ key: t.key, label: t.label })),
        kpis: {
          days_taken: round2(totalTaken),
          pending: pendingCount,
          rejected: rejectedCount,
          top_type: top && top[1] > 0 ? { key: top[0], label: shown.find((t) => t.key === top[0])?.label || top[0], share: totalTaken ? Math.round((top[1] / totalTaken) * 100) : 0 } : null
        },
        rows: q.only_with === "0" ? rows : rows.filter((x) => x.applications > 0 || Number(q.user_id) === x.user_id)
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Approver History: every step an approver decided in the range (received
  // = when the step before was done, or when the request was made), and what
  // is waiting on each approver now.
  app.get("/api/leave-reports/approvers", ...gate("report_approver"), async (req: any, res) => {
    try {
      const q = req.query || {};
      const cur = await currentLeaveYear();
      const r = rangeOf(q, cur);
      if (!r) return res.status(400).json({ error: "The From date is after the To date." });
      const wantApprover = Number(q.approver_id) || 0;
      const ars: any[] =
        (await queryDB(
          `SELECT ar.*, la.user_id AS applicant_id, la.leave_type, la.day_count, la.start_date, la.end_date
             FROM approval_requests ar JOIN leave_applications la ON la.id = ar.source_id
            WHERE ar.source_type = 'leave_application' AND (ar.status = 'pending' OR ar.updated_at >= ?)`,
          [`${r.from} 00:00:00`]
        )) || [];
      const people = await loadPeople();
      const personBy = new Map<number, any>(people.map((p) => [p.user_id, p]));
      const types = await leaveTypes();
      const labelOf = new Map(types.map((t) => [t.key, t.label]));
      const now = Date.now();
      const steps: any[] = [];
      const toMs = (v: any) => (v instanceof Date ? v.getTime() : Date.parse(String(v)));
      const fromMs = Date.parse(`${r.from}T00:00:00+06:00`);
      const toEndMs = Date.parse(`${r.to}T23:59:59+06:00`);
      for (const ar of ars) {
        let acts: any[] = [];
        try {
          acts = JSON.parse(ar.actions_json || "[]");
        } catch {
          acts = [];
        }
        const applicant = personBy.get(Number(ar.applicant_id));
        const leave = {
          request_id: Number(ar.id),
          applicant: applicant ? { name: applicant.name, employee_code: applicant.employee_code, designation: applicant.designation, department: applicant.department } : { name: `User #${ar.applicant_id}` },
          leave_label: labelOf.get(keyOfType(String(ar.leave_type))) || String(ar.leave_type),
          days: num(ar.day_count),
          from: ymd(ar.start_date),
          to: ymd(ar.end_date),
          total_steps: num(ar.total_steps)
        };
        let receivedAt = toMs(ar.created_at);
        for (const a of acts) {
          const acted = Date.parse(String(a?.acted_at || ""));
          if (!a || !a.approver_id || isNaN(acted)) continue;
          if (acted >= fromMs && acted <= toEndMs && (a.action === "approved" || a.action === "rejected")) {
            steps.push({ ...leave, approver_id: Number(a.approver_id), approver_name: a.approver_name || `User #${a.approver_id}`, step: num(a.step_order), received_at: new Date(receivedAt).toISOString(), decided_at: new Date(acted).toISOString(), result: a.action, hours: round2(Math.max(0, acted - receivedAt) / 3600000), remarks: a.remarks || "" });
          }
          receivedAt = acted;
        }
        if (ar.status === "pending") {
          const approvers = await getCurrentStepApprovers(ar).catch(() => []);
          for (const ap of approvers) {
            steps.push({ ...leave, approver_id: Number(ap.user_id), approver_name: ap.user_name || `User #${ap.user_id}`, step: num(ar.current_step), received_at: new Date(receivedAt).toISOString(), decided_at: null, result: "waiting", hours: round2(Math.max(0, now - receivedAt) / 3600000), remarks: "" });
          }
        }
      }
      const shown = wantApprover ? steps.filter((s) => s.approver_id === wantApprover) : steps;
      const agg = new Map<number, any>();
      for (const s of shown) {
        const p = personBy.get(s.approver_id);
        const a = agg.get(s.approver_id) || { approver_id: s.approver_id, name: s.approver_name, employee_code: p?.employee_code || "", designation: p?.designation || "", department: p?.department || "", received: 0, approved: 0, rejected: 0, waiting: 0, decided_hours: 0, oldest_waiting_hours: 0 };
        a.received += 1;
        if (s.result === "approved") a.approved += 1;
        if (s.result === "rejected") a.rejected += 1;
        if (s.result === "waiting") {
          a.waiting += 1;
          a.oldest_waiting_hours = Math.max(a.oldest_waiting_hours, s.hours);
        } else a.decided_hours += s.hours;
        agg.set(s.approver_id, a);
      }
      const approvers = [...agg.values()]
        .map((a) => ({ ...a, avg_hours: a.approved + a.rejected ? round2(a.decided_hours / (a.approved + a.rejected)) : null, oldest_waiting_hours: round2(a.oldest_waiting_hours) }))
        .sort((x, y) => y.waiting - x.waiting || y.received - x.received);
      shown.sort((x, y) => String(y.received_at).localeCompare(String(x.received_at)));
      res.json({ from: r.from, to: r.to, approvers, steps: shown.slice(0, 3000) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}
