// A leave that crosses the Leave Year boundary (e.g. 24–27 Dec with the year
// starting 26 Dec) is one application, but its days belong to two years:
// 24–25 to the old year, 26–27 to the new one. These helpers give how many of
// an application's days fall on or after a date, counted the same way the
// application itself was (leaveDayCount: every day, or working days only,
// per the Leave Type's policy), never more than its day_count.
import { leaveDayCount } from "./leaveDayCount";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;

const ymd = (v: any) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v || "").slice(0, 10));

async function countsOffDays(queryDB: QueryDB, leaveType: string): Promise<boolean> {
  const rows: any[] = (await queryDB("SELECT count_off_days FROM leave_category_policies WHERE category_key = ?", [leaveType]).catch(() => [])) || [];
  const v = rows[0]?.count_off_days;
  return v === undefined || v === null ? true : !!Number(v);
}

// How many of this application's days fall on or after `from`.
export async function leaveDaysFrom(
  queryDB: QueryDB,
  a: { user_id: any; leave_type: string; start_date: any; end_date: any; day_count: any; is_half_day?: any },
  from: string
): Promise<number> {
  const start = ymd(a.start_date);
  const end = ymd(a.end_date);
  const total = Number(a.day_count) || 0;
  if (start >= from) return total;
  if (end < from) return 0;
  const { dayCount } = await leaveDayCount(queryDB, Number(a.user_id), from, end, false, await countsOffDays(queryDB, String(a.leave_type)));
  return Math.min(total, dayCount);
}
