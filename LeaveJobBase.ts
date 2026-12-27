/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Job Base moves between Probation and anything else -> the Leave balance moves
// with it, by the Joiner & Probation rules (LeaveJoiner.ts). Called after the
// new Job Base and its history row are saved, from every place that can change
// it: Edit Employee (EmployeeRoutes.ts), HR Operations' Confirmation / Transfer
// (HROperationsRoutes.ts) and Data Import (DataImportRoutes.ts).
//
//   to Probation    a Leave Type "Not given" on Probation goes to 0 (one given
//                   pro-rata is brought down to its share).
//   to confirmed    a "Not given" Leave Type gets its share of the months left
//                   from the confirmation month, less what was taken this year.
//   undone          Probation taken back in the same Leave Year gives back the
//                   days that were taken off, not a share.
//
// What happened this Leave Year is read from employee_change_log (no table of
// its own); Apply Now and the "doesn't match Job Base" list use the same reading.
import { JOINER_KEYS, isProbation, joinerRulesOn, joinerValue, loadJoinerRules, monthsLeftFrom, prorata, type JoinerKey, type JoinerRule } from "./LeaveJoiner";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;
type Year = { start: string; end: string; label: number };

export const LEAVE_NOTE_FIELD = "leave_balance_note";
export const SET_BY_HAND = "Set by hand in Leave Manage";
const POLICY: Record<JoinerKey, string> = { casual_leave: "casual", sick_leave: "sick", leave_without_pay: "without_pay" };
const LABEL: Record<JoinerKey, string> = { casual_leave: "Casual", sick_leave: "Sick", leave_without_pay: "Leave Without Pay" };
export const leaveBalanceField = (policyKey: string) => `leave_${policyKey}_balance`;

const day = (v: any) => String(v ?? "").slice(0, 10);
const isYmd = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
const r1 = (n: number) => Math.round(n * 100) / 100;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const nice = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
const onProbation = (v: any) => isProbation({ job_base: v });

// Where someone stands this Leave Year. confirmedFrom: the date they were
// confirmed on, null when they weren't (or it was undone). lastId: the newest
// Job Base history row; undid: that row took back this year's Probation, which
// had started with history row `undid`.
interface Standing {
  confirmedFrom: string | null;
  lastId: number;
  lastAt: string | null;
  undid: number | null;
}

export interface LeaveMove {
  key: string;
  label: string;
  before: number;
  after: number;
}
export interface JobBaseLeaveChange {
  to: "probation" | "confirmed";
  undone: boolean;
  from: string;
  months: number;
  items: LeaveMove[];
}

export interface JobBaseChange {
  employeeId: number;
  before: any;
  after: any;
  // First day of the new Job Base; today when none was given.
  effectiveDate?: string | null;
  actorId: number | null;
}

// Set by LeaveRoutes.ts; the other route files call jobBaseLeaveChanged().
let handler: ((c: JobBaseChange) => Promise<JobBaseLeaveChange | null>) | null = null;
export const setJobBaseLeaveHandler = (h: typeof handler) => {
  handler = h;
};

// Never throws: the Job Base is saved either way (Leave Manage lists whoever was missed).
export async function jobBaseLeaveChanged(c: JobBaseChange): Promise<JobBaseLeaveChange | null> {
  if (!handler || onProbation(c.before) === onProbation(c.after)) return null;
  try {
    return await handler(c);
  } catch (err: any) {
    console.warn(`⚠️ Employee ${c.employeeId}: could not move the leave balance with the Job Base: ` + err.message);
    return null;
  }
}

export function leaveChangeText(c: JobBaseLeaveChange | null): string {
  if (!c || !c.items.length) return "";
  const moves = c.items.map((i) => `${i.label} ${i.before} → ${i.after}`).join(", ");
  if (c.to === "probation") return `On Probation now: ${moves}.`;
  if (c.undone) return `Probation taken back: ${moves}.`;
  return `Confirmed from ${nice(c.from)}: ${moves} (${c.months} months of 12).`;
}

interface Deps {
  queryDB: QueryDB;
  today: () => string;
  currentLeaveYear: () => Promise<Year>;
  // The first days of a Leave Year, until the rollover has run: the balance is still last year's.
  rolloverWaiting: () => Promise<boolean>;
  getUsedThisYear: (userId: number) => Promise<{ casual: number; sick: number; without_pay: number }>;
  workflowFullValues: (userId: number) => Promise<Partial<Record<JoinerKey, number>>>;
  getLeaveTypeBalance: (userId: number, leaveType: string) => Promise<number>;
  adjustLeaveTypeBalance: (userId: number, leaveType: string, delta: number) => Promise<void>;
  // The accounts that got their first balance just now.
  ensureDefaultLeaveBalances: (userIds: number[]) => Promise<Set<number>>;
}

export function createLeaveJobBase(d: Deps) {
  const { queryDB } = d;

  async function standings(year: Year, employeeId?: number): Promise<Map<number, Standing>> {
    const one = employeeId ? " AND employee_id = ?" : "";
    const args = employeeId ? [year.start, employeeId] : [year.start];
    const rows: any[] =
      (await queryDB(
        `SELECT id, employee_id, field_name, old_value, new_value, created_at FROM employee_change_log
          WHERE field_name IN ('job_base', 'job_base_effective_date') AND created_at >= ?${one} ORDER BY id`,
        args
      )) || [];
    type Ev = { emp: number; id: number; at: string; toP: boolean; eff: string };
    const evs: Ev[] = [];
    const dates = new Map<string, string>();
    for (const r of rows) if (r.field_name === "job_base_effective_date" && isYmd(day(r.new_value))) dates.set(`${r.employee_id}|${r.created_at}`, day(r.new_value));
    for (const r of rows) {
      if (r.field_name !== "job_base" || onProbation(r.old_value) === onProbation(r.new_value)) continue;
      evs.push({ emp: Number(r.employee_id), id: Number(r.id), at: String(r.created_at), toP: onProbation(r.new_value), eff: dates.get(`${r.employee_id}|${r.created_at}`) || day(r.created_at) });
    }
    // Confirmations made in HR Operations before they were written to the history.
    const acts: any[] =
      (await queryDB(`SELECT id, employee_id, effective_date, from_json FROM hr_actions WHERE action_type = 'confirmation' AND applied = 1 AND effective_date >= ?${one}`, args).catch(() => [])) || [];
    for (const a of acts) {
      const eff = day(a.effective_date);
      if (evs.some((e) => e.emp === Number(a.employee_id) && !e.toP && e.eff === eff)) continue;
      let was: any = null;
      try {
        was = JSON.parse(a.from_json || "{}").job_base;
      } catch {
        // unreadable: not counted
      }
      if (onProbation(was)) evs.push({ emp: Number(a.employee_id), id: 0, at: eff, toP: false, eff });
    }
    evs.sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id);

    const out = new Map<number, Standing>();
    const open = new Map<number, Ev[]>();
    for (const e of evs) {
      const stack = open.get(e.emp) || [];
      const top = stack[stack.length - 1];
      let undid: number | null = null;
      if (top && top.toP !== e.toP) {
        stack.pop();
        if (!e.toP) undid = top.id;
      } else if (!top) stack.push(e);
      open.set(e.emp, stack);
      const now = stack[stack.length - 1];
      out.set(e.emp, { confirmedFrom: now && !now.toP ? now.eff : null, lastId: e.id, lastAt: e.id ? e.at : null, undid });
    }
    return out;
  }

  // A person's days of a Leave Type for this Leave Year, from the Workflow's
  // full days: the Joiner & Probation rules, and the share of someone confirmed
  // during the year.
  function daysOf(key: JoinerKey, full: number, rule: JoinerRule, emp: any, st: Standing | undefined, year: Year): number {
    if (!emp || isProbation(emp) || !st?.confirmedFrom) return joinerValue(full, rule, emp, year);
    if (rule.probation_mode === "none") return prorata(full, monthsLeftFrom(st.confirmedFrom, year));
    // Given pro-rata on Probation: they keep that share after Confirmation.
    if (rule.probation_mode === "prorata") return joinerValue(full, { ...rule, joiner_prorata: true }, emp, year);
    return joinerValue(full, rule, emp, year);
  }

  const usedOf = async (userId: number, key: JoinerKey) => Number((await d.getUsedThisYear(userId))[POLICY[key] as "casual" | "sick" | "without_pay"]) || 0;

  async function log(employeeId: number, items: LeaveMove[], note: string, actorId: number | null, at: string | null) {
    const rows: any[][] = items.map((i) => [employeeId, leaveBalanceField(i.key), String(i.before), String(i.after), actorId]);
    if (note) rows.push([employeeId, LEAVE_NOTE_FIELD, null, note, actorId]);
    if (!rows.length) return;
    // The same moment as the Job Base row, so the history shows them as one change.
    await queryDB(
      `INSERT INTO employee_change_log (employee_id, field_name, old_value, new_value, action_by${at ? ", created_at" : ""}) VALUES ${rows.map(() => (at ? "(?, ?, ?, ?, ?, ?)" : "(?, ?, ?, ?, ?)")).join(", ")}`,
      rows.flatMap((r) => (at ? [...r, at] : r))
    );
  }

  async function move(userId: number, key: JoinerKey, before: number, after: number): Promise<LeaveMove | null> {
    const delta = r1(after - before);
    if (!delta) return null;
    await d.adjustLeaveTypeBalance(userId, POLICY[key], delta);
    return { key: POLICY[key], label: LABEL[key], before: r1(before), after: r1(after) };
  }

  async function changed(c: JobBaseChange): Promise<JobBaseLeaveChange | null> {
    const rules = await loadJoinerRules(queryDB);
    if (!JOINER_KEYS.some((k) => rules[k].probation_mode !== "full")) return null;
    const emp: any = ((await queryDB("SELECT id, user_id, joining_date, job_base FROM all_employees WHERE id = ?", [c.employeeId])) || [])[0];
    if (!emp?.user_id) return null;
    const userId = Number(emp.user_id);
    const year = await d.currentLeaveYear();
    const toP = onProbation(c.after);
    // The rollover is about to hand out the new year by the same rules.
    if (!toP && (await d.rolloverWaiting())) return null;
    const isNew = (await d.ensureDefaultLeaveBalances([userId])).has(userId);
    const st = (await standings(year, c.employeeId)).get(c.employeeId);
    const from = c.effectiveDate && isYmd(day(c.effectiveDate)) ? day(c.effectiveDate) : st?.confirmedFrom || d.today();
    const months = monthsLeftFrom(from, year);
    const undone = !toP && !!st?.undid;
    const full = await d.workflowFullValues(userId);
    const items: LeaveMove[] = [];
    for (const k of JOINER_KEYS) {
      const rule = rules[k];
      if (rule.probation_mode === "full") continue;
      const now = await d.getLeaveTypeBalance(userId, POLICY[k]);
      let next = now;
      if (toP) {
        if (rule.probation_mode === "none") next = 0;
        else if (full[k] !== undefined) next = Math.min(now, Math.max(0, joinerValue(full[k] as number, rule, emp, year) - (await usedOf(userId, k))));
      } else if (undone) {
        const off: any = ((await queryDB("SELECT old_value, new_value FROM employee_change_log WHERE employee_id = ? AND field_name = ? AND id > ? ORDER BY id LIMIT 1", [c.employeeId, leaveBalanceField(POLICY[k]), st!.undid])) || [])[0];
        const took = off ? Number(off.old_value) - Number(off.new_value) : 0;
        // Days set meanwhile (Set Balance in Bulk, by hand) aren't added on top: never more than what was taken off or the year's own days.
        if (Number.isFinite(took) && took > 0) next = Math.min(now + took, Math.max(now, took, (full[k] ?? 0) - (await usedOf(userId, k))));
      } else if (rule.probation_mode === "none" && full[k] !== undefined) {
        const share = Math.max(0, prorata(full[k] as number, months) - (await usedOf(userId, k)));
        next = isNew ? share : Math.max(now, share);
      }
      const m = await move(userId, k, now, next);
      if (m) items.push(m);
    }
    const note = toP ? "Taken off for Probation; given back if this is undone in the same Leave Year" : undone ? "Given back: Probation was undone in the same Leave Year" : `${months} months of 12, from ${nice(from)}`;
    if (items.length) await log(c.employeeId, items, note, c.actorId, st?.lastAt || null);
    return { to: toP ? "probation" : "confirmed", undone, from, months, items };
  }

  // Balances that don't match the Job Base (changed before this was automatic,
  // or by something that couldn't move the balance).
  async function mismatches() {
    const rules = await loadJoinerRules(queryDB);
    const keys = JOINER_KEYS.filter((k) => rules[k].probation_mode === "none");
    if (!keys.length || (await d.rolloverWaiting())) return [];
    const year = await d.currentLeaveYear();
    const [emps, bals, st, hand]: any[] = await Promise.all([
      queryDB(
        `SELECT e.id, e.user_id, e.name, e.employee_id, e.designation, e.department, e.joining_date, e.job_base, e.job_base_effective_date
           FROM all_employees e JOIN users u ON u.id = e.user_id WHERE e.is_active = 1 AND COALESCE(u.is_blocked, 0) = 0`
      ),
      queryDB("SELECT * FROM leave_balances"),
      standings(year),
      queryDB("SELECT employee_id, MAX(id) AS id, MAX(created_at) AS at FROM employee_change_log WHERE field_name = ? AND new_value = ? AND created_at >= ? GROUP BY employee_id", [LEAVE_NOTE_FIELD, SET_BY_HAND, year.start])
    ]);
    const balOf = new Map<number, any>((bals || []).map((b: any) => [Number(b.user_id), b]));
    const handOf = new Map<number, any>((hand || []).map((h: any) => [Number(h.employee_id), h]));
    const out: any[] = [];
    for (const e of emps || []) {
      const b = balOf.get(Number(e.user_id));
      if (!b) continue;
      const s: Standing | undefined = st.get(Number(e.id));
      const probation = isProbation(e);
      if (!probation && !s?.confirmedFrom) continue;
      const months = probation ? 0 : monthsLeftFrom(s!.confirmedFrom, year);
      let full: Partial<Record<JoinerKey, number>> | null = null;
      for (const k of keys) {
        const now = Number(b[k]) || 0;
        let should = 0;
        let used = 0;
        if (!probation) {
          full = full || (await d.workflowFullValues(Number(e.user_id)));
          if (full[k] === undefined) continue;
          used = await usedOf(Number(e.user_id), k);
          should = Math.max(0, r1(prorata(full[k] as number, months) - used));
          if (now >= should) continue;
        } else if (now <= 0) continue;
        const h = handOf.get(Number(e.id));
        const byHand = h && Number(h.id) > (s?.lastId || 0) ? day(h.at) : null;
        out.push({
          employee_id: Number(e.id),
          user_id: Number(e.user_id),
          name: e.name,
          employee_code: e.employee_id || "",
          designation: e.designation || "",
          department: e.department || "",
          job_base: e.job_base,
          since: probation ? (e.job_base_effective_date ? day(e.job_base_effective_date) : null) : s!.confirmedFrom,
          leave_key: POLICY[k],
          leave_label: LABEL[k],
          now: r1(now),
          should,
          months,
          used,
          by_hand: byHand
        });
      }
    }
    return out.sort((a, b) => a.should - b.should || String(a.name).localeCompare(String(b.name)));
  }

  // Puts the picked ones right, each worked out again first.
  async function fix(picks: { employee_id: number; leave_key: string }[], actorId: number | null) {
    const want = new Set(picks.map((p) => `${Number(p.employee_id)}|${p.leave_key}`));
    let fixed = 0;
    for (const m of await mismatches()) {
      if (!want.has(`${m.employee_id}|${m.leave_key}`)) continue;
      const key = JOINER_KEYS.find((k) => POLICY[k] === m.leave_key)!;
      const it = await move(m.user_id, key, m.now, m.should);
      if (!it) continue;
      await log(m.employee_id, [it], m.months ? `Put right in Leave Manage: ${m.months} months of 12, from ${nice(m.since)}` : "Put right in Leave Manage: on Probation", actorId, null);
      fixed++;
    }
    return { fixed, skipped: want.size - fixed };
  }

  return { standings, daysOf, changed, mismatches, fix, rulesOn: joinerRulesOn };
}
