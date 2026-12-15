// A leave that crosses the Leave Year boundary (e.g. 24–27 Dec with the year
// starting 26 Dec) is one application, but its days belong to two years:
// 24–25 to the old year, 26–27 to the new one. These helpers give how many of
// an application's days fall on or after a date, counted the same way the
// application itself was (leaveDayCount: every day, or working days only,
// per the Leave Type's policy), never more than its day_count.
import { leaveDayCount } from "./leaveDayCount";
import { activeGroupId } from "./companyContext";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;

const ymd = (v: any) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v || "").slice(0, 10));

// The first day of the Leave Year `today` is in (Leave Manage -> Year
// Settings, default 1 Jan).
export async function currentLeaveYearStart(queryDB: QueryDB, today: string): Promise<string> {
  const rows: any[] = (await queryDB("SELECT start_month_day FROM leave_year_settings WHERE id = ?", [activeGroupId()]).catch(() => [])) || [];
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(String(rows[0]?.start_month_day || "01-01").trim());
  const md = m ? `${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : "01-01";
  const startOf = (y: number) => {
    const d = new Date(`${y}-${md}T00:00:00Z`);
    return isNaN(d.getTime()) ? `${y}-03-01` : d.toISOString().slice(0, 10);
  };
  const y = Number(today.slice(0, 4));
  const s = startOf(y);
  return today < s ? startOf(y - 1) : s;
}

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

// The days to give back when a waiting application is rejected or withdrawn:
// only what falls in the current Leave Year. Days of an earlier year came off
// that year's balance, which the rollover has already replaced (giving them
// back would add them to this year's).
export async function refundableLeaveDays(
  queryDB: QueryDB,
  a: { user_id: any; leave_type: string; start_date: any; end_date: any; day_count: any; is_half_day?: any },
  today: string
): Promise<number> {
  return leaveDaysFrom(queryDB, a, await currentLeaveYearStart(queryDB, today));
}
