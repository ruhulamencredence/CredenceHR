// Leave comes off the Leave Year it falls in (26 Dec 2026).
// Before, a leave came off the balance of the day it was SENT: after the
// rollover, a leave of 20 Dec took a day of the new year, and rejecting it gave
// nothing back. Now every application is split by Leave Year (Year Settings):
//   closed   a year that was rolled over: from the balance kept in that year's
//            rollover snapshot. The snapshot's own figures are not rewritten;
//            its rows carry `late_days` (taken since) and `booked_next` (days of
//            the following year that had come off it before the rollover), so
//            what is left = balance + booked_next - late_days.
//   current  leave_balances, as always.
//   next     a coming year, when "Start next year automatically" is on: nothing
//            comes off today's balance; it is checked against that year's days
//            (Balance Workflows + Joiner rules) and comes off at the rollover.
// leave_application_year_days keeps what each application took from where, so a
// Reject / Withdraw / cleanup gives it back to the same place. Applications
// from before this have no rows there: `returnMoves` works it out.
// Days carried into the current year follow the closed year: a late leave that
// lowers what was left there also lowers what was carried over (and back).
// Leave Without Pay has no balance and never comes here.
import { activeGroupId } from "./companyContext";
import { leaveDaysFrom } from "./leaveYearSplit";
import { JOINER_KEYS, joinerRulesOn, joinerValue, loadJoinerRules, type JoinerKey } from "./LeaveJoiner";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;
export interface YearWindow {
  start: string;
  end: string;
  label: number;
}
export interface YearPart extends YearWindow {
  days: number;
  source: "closed" | "current" | "next" | "none";
  snapshot_id: number | null;
  // How many days this year can still give for this Leave Type.
  left: number;
}
export interface BalanceMove {
  to: "current" | "closed";
  snapshot_id: number | null;
  days: number;
}
interface LeaveApp {
  id?: any;
  user_id: any;
  leave_type: string;
  start_date: any;
  end_date: any;
  day_count: any;
  is_half_day?: any;
  apply_date?: any;
  remarks?: any;
}

const ymd = (v: any) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v || "").slice(0, 10));
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const r1 = (n: number) => Math.round(n * 10) / 10;
const FIXED_KEY: Record<string, string> = { casual: "casual_leave", sick: "sick_leave", without_pay: "leave_without_pay" };
const keyOf = (leaveType: string) => FIXED_KEY[leaveType] || leaveType;
// Remark of an imported leave that never came off any balance (DataImportRoutes.ts).
const IMPORTED_NOT_DEDUCTED = "Imported from Excel";
const dayText = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
const carriedOf = (left: number, max: number | null) => (max === null ? 0 : Math.max(0, Math.min(left, max)));

export function yearWindow(md: string, day: string): YearWindow {
  const startOf = (y: number) => {
    // 29 Feb in a year without it starts on 1 Mar.
    const d = new Date(`${y}-${md}T00:00:00Z`);
    return isNaN(d.getTime()) ? `${y}-03-01` : d.toISOString().slice(0, 10);
  };
  const y = Number(day.slice(0, 4));
  const from = day < startOf(y) ? y - 1 : y;
  const end = plusDays(startOf(from + 1), -1);
  return { start: startOf(from), end, label: Number(end.slice(0, 4)) };
}

export interface LedgerDeps {
  queryDB: QueryDB;
  getLeaveTypeBalance: (userId: number, leaveType: string) => Promise<number>;
  adjustLeaveTypeBalance: (userId: number, leaveType: string, delta: number) => Promise<void>;
  deductLeaveTypeBalance: (userId: number, leaveType: string, days: number) => Promise<boolean>;
}

export function createLeaveYearLedger(d: LedgerDeps) {
  const { queryDB } = d;
  const rowsOf = async (sql: string, params: any[] = []): Promise<any[]> => ((await queryDB(sql, params)) as any[]) || [];
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });

  // Fills booked_next and carry_max of a rollover snapshot, once.
  async function prepareClosed(snapshotId: number): Promise<void> {
    const s = (await rowsOf("SELECT * FROM leave_balance_snapshots WHERE id = ?", [snapshotId]))[0];
    if (!s || Number(s.late_ready)) return;
    const nextStart = plusDays(ymd(s.year_end), 1);
    // Leave of the following year(s) that was waiting or approved when the
    // snapshot was taken, and had come off this balance.
    const apps = await rowsOf(
      `SELECT a.id, a.user_id, a.leave_type, a.start_date, a.end_date, a.day_count
         FROM leave_applications a JOIN leave_balance_snapshots s ON s.id = ?
        WHERE a.end_date >= ? AND a.leave_type <> 'without_pay' AND a.created_at <= s.created_at
          AND (a.status IN ('pending', 'approved')
               OR (a.status = 'rejected' AND a.decided_at >= s.created_at)
               OR (a.status IN ('withdrawn', 'cancelled') AND a.cancelled_at >= s.created_at))
          AND NOT EXISTS (SELECT 1 FROM leave_application_year_days y WHERE y.leave_application_id = a.id AND y.leave_year > s.leave_year AND y.source = 'next')`,
      [snapshotId, nextStart]
    );
    const booked = new Map<string, number>();
    for (const a of apps) {
      const k = `${Number(a.user_id)}|${keyOf(String(a.leave_type))}`;
      booked.set(k, (booked.get(k) || 0) + (await leaveDaysFrom(queryDB, a, nextStart)));
    }
    for (const [k, n] of booked) {
      const [uid, key] = k.split("|");
      if (n > 0) await queryDB("UPDATE leave_balance_snapshot_rows SET booked_next = ? WHERE snapshot_id = ? AND user_id = ? AND balance_key = ?", [n, snapshotId, Number(uid), key]);
    }
    for (const p of await rowsOf("SELECT category_key, carry_forward_max FROM leave_category_policies WHERE carry_forward_max IS NOT NULL")) {
      await queryDB("UPDATE leave_balance_snapshot_rows SET carry_max = ? WHERE snapshot_id = ? AND balance_key = ?", [Math.max(0, Number(p.carry_forward_max) || 0), snapshotId, keyOf(String(p.category_key))]);
    }
    await queryDB("UPDATE leave_balance_snapshots SET late_ready = 1 WHERE id = ?", [snapshotId]);
  }

  async function context() {
    const s = (await rowsOf("SELECT * FROM leave_year_settings WHERE id = ?", [activeGroupId()]).catch(() => []))[0];
    const m = /^(\d{1,2})-(\d{1,2})$/.exec(String(s?.start_month_day || "01-01").trim());
    const md = m ? `${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : "01-01";
    const cur = yearWindow(md, today());
    const auto = !!Number(s?.auto_rollover || 0);
    const rolled = Number(s?.last_rollover_year || 0) === cur.label;
    const closed = new Map<number, number>();
    for (const c of await rowsOf("SELECT id, leave_year, late_ready FROM leave_balance_snapshots WHERE group_id = ? AND kind = 'rollover' ORDER BY id DESC", [activeGroupId()]).catch(() => [])) {
      if (closed.has(Number(c.leave_year)) || Number(c.leave_year) >= cur.label) continue;
      // While the rollover itself is still running, leave_balances is the old year's.
      if (Number(c.leave_year) === cur.label - 1 && !rolled) continue;
      if (!Number(c.late_ready)) await prepareClosed(Number(c.id));
      closed.set(Number(c.leave_year), Number(c.id));
    }
    // The first days of a year, until the rollover has run: leave_balances is still last year's.
    const waiting = auto && !rolled;
    return { md, cur, auto, rolled, closed, waiting, liveLabel: waiting ? cur.label - 1 : cur.label };
  }
  type Ctx = Awaited<ReturnType<typeof context>>;

  // The days a person is given of a Leave Type in a coming year; null when no
  // active Balance Workflow sets it (its balance then simply runs on).
  async function allotment(userId: number, key: string, win: YearWindow): Promise<number | null> {
    const items = await rowsOf(
      `SELECT w.scope_type, w.designation, i.balance_days FROM leave_balance_workflow_items i
         JOIN leave_balance_workflows w ON w.id = i.workflow_id WHERE w.is_active = 1 AND i.category_key = ?`,
      [key]
    ).catch(() => []);
    if (!items.length) return null;
    const emp = (await rowsOf("SELECT user_id, designation, joining_date, job_base FROM all_employees WHERE user_id = ? LIMIT 1", [userId]))[0];
    const own = String(emp?.designation || "").trim().toLowerCase();
    const hit = items.filter((i) => i.scope_type !== "general" && own && String(i.designation || "").trim().toLowerCase() === own).pop() || items.filter((i) => i.scope_type === "general").pop();
    if (!hit) return null;
    const full = Number(hit.balance_days) || 0;
    if (!(JOINER_KEYS as readonly string[]).includes(key)) return full;
    const rules = await loadJoinerRules(queryDB);
    return joinerRulesOn(rules) ? joinerValue(full, rules[key as JoinerKey], emp, win) : full;
  }

  const daysIn = async (a: LeaveApp, w: YearWindow) => r1((await leaveDaysFrom(queryDB, a, w.start)) - (await leaveDaysFrom(queryDB, a, plusDays(w.end, 1))));

  // Days already booked in a coming year (waiting or approved).
  async function bookedIn(userId: number, leaveType: string, w: YearWindow, upToId?: number): Promise<number> {
    let n = 0;
    for (const a of await rowsOf(
      `SELECT id, user_id, leave_type, start_date, end_date, day_count FROM leave_applications
        WHERE user_id = ? AND leave_type = ? AND status IN ('pending', 'approved') AND end_date >= ? AND start_date <= ?${upToId ? " AND id <= ?" : ""}`,
      upToId ? [userId, leaveType, w.start, w.end, upToId] : [userId, leaveType, w.start, w.end]
    )) n += await daysIn(a, w);
    return r1(n);
  }

  async function closedRow(snapshotId: number, userId: number, key: string) {
    const r = (await rowsOf("SELECT balance, booked_next, late_days, carry_max FROM leave_balance_snapshot_rows WHERE snapshot_id = ? AND user_id = ? AND balance_key = ?", [snapshotId, userId, key]))[0];
    if (!r) return null;
    const late = Number(r.late_days) || 0;
    return { late, left: r1(Number(r.balance) + (Number(r.booked_next) || 0) - late), max: r.carry_max === null || r.carry_max === undefined ? null : Number(r.carry_max) };
  }

  // The application's days per Leave Year, where each comes from and what is left there.
  async function split(a: LeaveApp, given?: Ctx): Promise<YearPart[]> {
    const c = given || (await context());
    const uid = Number(a.user_id);
    const type = String(a.leave_type);
    const key = keyOf(type);
    const parts: YearPart[] = [];
    let w = yearWindow(c.md, ymd(a.start_date));
    for (let i = 0; i < 5 && w.start <= ymd(a.end_date); i++, w = yearWindow(c.md, plusDays(w.end, 1))) {
      const days = await daysIn(a, w);
      if (days <= 0) continue;
      let source: YearPart["source"] = "current";
      let allot: number | null = null;
      if (c.closed.has(w.label)) source = "closed";
      else if (w.label > c.liveLabel && c.auto) {
        allot = await allotment(uid, key, w);
        if (allot !== null) source = "next";
      } else if (w.label < c.liveLabel && c.rolled) source = "none";
      parts.push({ ...w, days, source, snapshot_id: c.closed.get(w.label) ?? null, left: allot === null ? 0 : Math.max(0, r1(allot - (await bookedIn(uid, type, w)))) });
    }
    const live = parts.some((p) => p.source === "current" || p.source === "closed") ? await d.getLeaveTypeBalance(uid, type) : 0;
    const needLive = parts.filter((p) => p.source === "current").reduce((s, p) => s + p.days, 0);
    for (const p of parts) {
      if (p.source === "current") p.left = live;
      if (p.source === "closed") {
        const r = await closedRow(p.snapshot_id!, uid, key);
        // Days of it that were carried over can only come back while this year still has them.
        const spare = c.closed.get(c.cur.label - 1) === p.snapshot_id && r?.max !== null ? Math.max(0, live - needLive) : Infinity;
        p.left = r ? Math.max(0, r1(Math.min(r.left, r.left - carriedOf(r.left, r.max) + spare))) : 0;
      }
    }
    return parts;
  }

  // Why these parts can't be taken, or null.
  function shortage(parts: YearPart[]): string | null {
    const live = parts.filter((p) => p.source === "current");
    const need = r1(live.reduce((s, p) => s + p.days, 0));
    if (parts.length === 1 && live.length === 1) {
      return need > live[0].left ? `Day Count (${need}) exceeds your remaining balance (${live[0].left}) for this Leave Type.` : null;
    }
    for (const p of parts) {
      if (p.source === "none") return `No balance is kept for Leave Year ${p.label} (${p.start} to ${p.end}), so leave on those dates can't come off it. Use Leave Without Pay, or ask HR.`;
      if (p.source === "current" ? need > p.left : p.days > p.left) {
        return `${dayText(p.source === "current" ? need : p.days)} of this leave ${p.days === 1 ? "falls" : "fall"} in Leave Year ${p.label} (${p.start} to ${p.end}), where ${p.left} ${p.left === 1 ? "is" : "are"} left for this Leave Type.${p.source === "closed" ? " Use Leave Without Pay for the rest." : ""}`;
      }
    }
    return null;
  }

  // Moves `days` (minus = give back) on a closed year; returns how the days carried into this year change (0 or less when taking).
  async function moveClosed(snapshotId: number, userId: number, key: string, days: number, c: Ctx): Promise<number | null> {
    for (let i = 0; i < 6; i++) {
      const r = await closedRow(snapshotId, userId, key);
      if (!r) return days < 0 ? 0 : null;
      if (days > 0 && r.left < days) return null;
      const u: any = await queryDB("UPDATE leave_balance_snapshot_rows SET late_days = ? WHERE snapshot_id = ? AND user_id = ? AND balance_key = ? AND late_days = ?", [r1(r.late + days), snapshotId, userId, key, r.late]);
      if (typeof u?.affectedRows === "number" && u.affectedRows === 0) continue; // someone moved it meanwhile
      // Only the year just before this one was carried into this year's balance.
      if (c.closed.get(c.cur.label - 1) !== snapshotId) return 0;
      return r1(carriedOf(r1(r.left - days), r.max) - carriedOf(r.left, r.max));
    }
    return null;
  }

  async function giveMoves(userId: number, leaveType: string, moves: BalanceMove[], c?: Ctx): Promise<void> {
    const ctx = c || (await context());
    for (const m of moves) {
      if (!m.days) continue;
      if (m.to === "current") await d.adjustLeaveTypeBalance(userId, leaveType, m.days);
      else {
        const carry = await moveClosed(Number(m.snapshot_id), userId, keyOf(leaveType), -m.days, ctx);
        if (carry) await d.adjustLeaveTypeBalance(userId, leaveType, carry);
      }
    }
  }

  // Takes the application's days, each from its own year. Nothing is kept when any year is short.
  async function take(a: LeaveApp): Promise<{ parts: YearPart[]; error: string | null }> {
    const c = await context();
    const parts = await split(a, c);
    const error = shortage(parts);
    if (error) return { parts, error };
    const uid = Number(a.user_id);
    const type = String(a.leave_type);
    const done: BalanceMove[] = [];
    let live = parts.filter((p) => p.source === "current").reduce((s, p) => s + p.days, 0);
    let ok = true;
    for (const p of parts) {
      if (p.source !== "closed") continue;
      const carry = await moveClosed(p.snapshot_id!, uid, keyOf(type), p.days, c);
      if (carry === null) {
        ok = false;
        break;
      }
      done.push({ to: "closed", snapshot_id: p.snapshot_id, days: p.days });
      live -= carry;
    }
    if (ok && live > 0) ok = await d.deductLeaveTypeBalance(uid, type, r1(live));
    if (ok) return { parts, error: null };
    // Back to how it was; the carried days were never taken off, so only the closed rows.
    for (const m of done) await moveClosed(Number(m.snapshot_id), uid, keyOf(type), -m.days, c);
    return { parts, error: shortage(await split(a, c)) || "The balance changed a moment ago — try again." };
  }

  const undo = (a: LeaveApp, parts: YearPart[]) =>
    giveMoves(
      Number(a.user_id),
      String(a.leave_type),
      parts.filter((p) => p.source === "current" || p.source === "closed").map((p) => ({ to: p.source as "current" | "closed", snapshot_id: p.snapshot_id, days: p.days }))
    );

  async function record(applicationId: number, parts: { label: number; source: string; snapshot_id: number | null; days: number }[], returned = false): Promise<void> {
    for (const p of parts) {
      await queryDB(
        `INSERT IGNORE INTO leave_application_year_days (leave_application_id, leave_year, source, snapshot_id, days, returned_at) VALUES (?, ?, ?, ?, ?, ${returned ? "NOW()" : "NULL"})`,
        [applicationId, p.label, p.source, p.snapshot_id, p.days]
      );
    }
  }

  // Two applications for a coming year sent at the same moment: true when this one doesn't fit any more.
  async function overbooked(a: LeaveApp, applicationId: number, parts: YearPart[]): Promise<boolean> {
    for (const p of parts) {
      if (p.source !== "next") continue;
      const allot = await allotment(Number(a.user_id), keyOf(String(a.leave_type)), p);
      if (allot !== null && (await bookedIn(Number(a.user_id), String(a.leave_type), p, applicationId)) > allot) return true;
    }
    return false;
  }

  // Where this application's days go back to when it is rejected, withdrawn or removed.
  async function returnMoves(a: LeaveApp, given?: Ctx): Promise<BalanceMove[]> {
    if (a.leave_type === "without_pay") return [];
    const c = given || (await context());
    const out: BalanceMove[] = [];
    const give = (label: number, days: number, tookFromLive: boolean) => {
      if (days <= 0) return;
      const snap = c.closed.get(label);
      if (snap && !tookFromLive) out.push({ to: "closed", snapshot_id: snap, days });
      else if (tookFromLive || label >= c.liveLabel) out.push({ to: "current", snapshot_id: null, days });
      // An earlier year whose balance is gone and not kept: nothing to give it to.
    };
    const kept = await rowsOf("SELECT * FROM leave_application_year_days WHERE leave_application_id = ?", [Number(a.id)]).catch(() => []);
    // Sent after this year's balance was in place, so it came off this year's.
    const sentThisYear = ymd(a.apply_date) >= c.cur.start;
    if (kept.length) {
      for (const k of kept) {
        if (k.returned_at || k.source === "next" || k.source === "none") continue;
        if (k.source === "closed") out.push({ to: "closed", snapshot_id: Number(k.snapshot_id), days: Number(k.days) });
        else give(Number(k.leave_year), Number(k.days), !c.closed.has(Number(k.leave_year)) && sentThisYear);
      }
      return out;
    }
    let w = yearWindow(c.md, ymd(a.start_date));
    for (let i = 0; i < 5 && w.start <= ymd(a.end_date); i++, w = yearWindow(c.md, plusDays(w.end, 1))) {
      const days = await daysIn(a, w);
      if (w.label < c.cur.label && String(a.remarks || "") === IMPORTED_NOT_DEDUCTED) continue;
      const snap = c.closed.get(w.label);
      const afterClose = snap ? await sentAfter(Number(a.id), snap) : sentThisYear;
      give(w.label, days, w.label < c.cur.label && afterClose);
    }
    return out;
  }
  const sentAfter = async (applicationId: number, snapshotId: number) =>
    (await rowsOf("SELECT a.id FROM leave_applications a JOIN leave_balance_snapshots s ON s.id = ? WHERE a.id = ? AND a.created_at > s.created_at", [snapshotId, applicationId])).length > 0;

  // Reject / Withdraw: the days back to the year(s) they came from. Never twice for one application.
  async function giveBack(a: LeaveApp): Promise<void> {
    if (a.leave_type === "without_pay") return;
    const c = await context();
    const moves = await returnMoves(a, c);
    const had = await rowsOf("SELECT id FROM leave_application_year_days WHERE leave_application_id = ?", [Number(a.id)]).catch(() => []);
    if (had.length) await queryDB("UPDATE leave_application_year_days SET returned_at = NOW() WHERE leave_application_id = ? AND returned_at IS NULL", [Number(a.id)]);
    else await record(Number(a.id), await split(a, c), true);
    await giveMoves(Number(a.user_id), String(a.leave_type), moves, c);
  }

  // Days booked in a year after `label` that did not come off today's balance.
  async function notTakenYet(applicationId: number, afterLabel: number): Promise<number> {
    const r = (await rowsOf("SELECT COALESCE(SUM(days), 0) AS n FROM leave_application_year_days WHERE leave_application_id = ? AND source = 'next' AND returned_at IS NULL AND leave_year > ?", [applicationId, afterLabel]).catch(() => []))[0];
    return Number(r?.n || 0);
  }

  // The year has started and its balances are written with its booked days off (or `deduct`: take them off now).
  async function settleNext(label: number, deduct = false): Promise<void> {
    const rows = await rowsOf(
      `SELECT y.id, y.days, a.user_id, a.leave_type FROM leave_application_year_days y JOIN leave_applications a ON a.id = y.leave_application_id
        WHERE y.source = 'next' AND y.leave_year = ? AND y.returned_at IS NULL`,
      [label]
    ).catch(() => []);
    for (const r of rows) {
      const u: any = await queryDB("UPDATE leave_application_year_days SET source = 'current' WHERE id = ? AND source = 'next'", [Number(r.id)]);
      if (deduct && u?.affectedRows) await d.adjustLeaveTypeBalance(Number(r.user_id), String(r.leave_type), -Number(r.days));
    }
  }

  // ---- Leave taken off the wrong year before this was fixed ------------------
  // Sent after a year was closed, for dates of that year: those days came off
  // the new year. Waiting / approved: they move to the closed year. Rejected /
  // withdrawn: they were never given back, so they go back now.
  async function wrongYear() {
    const c = await context();
    const out: any[] = [];
    for (const [label, snapId] of c.closed) {
      const s = (await rowsOf("SELECT * FROM leave_balance_snapshots WHERE id = ?", [snapId]))[0];
      const w: YearWindow = { start: ymd(s.year_start), end: ymd(s.year_end), label };
      const apps = await rowsOf(
        `SELECT a.*, u.name, e.employee_id AS employee_code, e.designation, e.department
           FROM leave_applications a JOIN leave_balance_snapshots s ON s.id = ?
           JOIN users u ON u.id = a.user_id LEFT JOIN all_employees e ON e.user_id = a.user_id
          WHERE a.created_at > s.created_at AND a.start_date <= ? AND a.end_date >= ? AND a.leave_type <> 'without_pay'
            AND COALESCE(a.remarks, '') NOT LIKE 'Imported from Excel%'
            AND NOT EXISTS (SELECT 1 FROM leave_application_year_days y WHERE y.leave_application_id = a.id)
          ORDER BY a.id`,
        [snapId, w.end, w.start]
      );
      for (const a of apps) {
        const days = await daysIn(a, w);
        if (days <= 0) continue;
        const live = a.status === "pending" || a.status === "approved";
        const r = live ? await closedRow(snapId, Number(a.user_id), keyOf(a.leave_type)) : null;
        const spare = c.closed.get(c.cur.label - 1) === snapId && r?.max !== null ? (await d.getLeaveTypeBalance(Number(a.user_id), a.leave_type)) + days : Infinity;
        const left = r ? Math.max(0, r1(Math.min(r.left, r.left - carriedOf(r.left, r.max) + spare))) : 0;
        // Everyone's balance was written again after it was sent, so the wrong day may already be gone.
        const rewritten = (await rowsOf("SELECT id FROM leave_balance_snapshots WHERE group_id = ? AND kind IN ('apply_now', 'bulk_set') AND created_at >= ? LIMIT 1", [activeGroupId(), a.created_at])).length > 0;
        out.push({ app: a, days, year: w, snapshot_id: snapId, returns_only: !live, left, can: !live || left >= days, rewritten, balance: await d.getLeaveTypeBalance(Number(a.user_id), a.leave_type) });
      }
    }
    return out;
  }

  async function fixWrongYear(ids: number[]): Promise<{ fixed: number; skipped: number }> {
    const want = new Set(ids.map(Number));
    let fixed = 0;
    let skipped = 0;
    for (const { app: a, year } of await wrongYear()) {
      if (!want.has(Number(a.id))) continue;
      // Asked again for each one: an earlier fix of the same person changes what is left.
      const now = (await wrongYear()).find((x) => Number(x.app.id) === Number(a.id) && x.year.label === year.label);
      if (!now?.can) {
        skipped++;
        continue;
      }
      const c = await context();
      const uid = Number(a.user_id);
      const parts = await split(a, c);
      // The unique key makes a second click (or a second server) stop here.
      const first: any = await queryDB(
        `INSERT IGNORE INTO leave_application_year_days (leave_application_id, leave_year, source, snapshot_id, days, returned_at) VALUES (?, ?, ?, ?, ?, ${now.returns_only ? "NOW()" : "NULL"})`,
        [Number(a.id), year.label, "closed", now.snapshot_id, now.days]
      );
      if (first?.affectedRows === 0) {
        skipped++;
        continue;
      }
      let back = now.days;
      if (!now.returns_only) {
        const carry = await moveClosed(now.snapshot_id, uid, keyOf(a.leave_type), now.days, c);
        if (carry === null) {
          await queryDB("DELETE FROM leave_application_year_days WHERE leave_application_id = ?", [Number(a.id)]);
          skipped++;
          continue;
        }
        back += carry;
      }
      await record(Number(a.id), parts.filter((p) => p.label !== year.label).map((p) => ({ ...p, source: "current", snapshot_id: null })), now.returns_only);
      if (back) await d.adjustLeaveTypeBalance(uid, a.leave_type, back);
      fixed++;
    }
    return { fixed, skipped };
  }

  // What a person has left of a Leave Type in the year(s) these dates are in (the largest).
  async function leftOn(userId: number, leaveType: string, start: string, end: string): Promise<number> {
    const c = await context();
    let most = 0;
    for (const day of new Set([start, end])) {
      for (const p of await split({ user_id: userId, leave_type: leaveType, start_date: day, end_date: day, day_count: 1 }, c)) most = Math.max(most, p.left);
    }
    return most;
  }

  return { context, prepareClosed, split, shortage, take, undo, record, overbooked, returnMoves, giveMoves, giveBack, notTakenYet, settleNext, wrongYear, fixWrongYear, leftOn };
}
export type LeaveYearLedger = ReturnType<typeof createLeaveYearLedger>;
