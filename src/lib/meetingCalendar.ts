/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat -> Calendar: shapes and dates shared by the screen (ChatCalendar.tsx) and the printed sheet (printCalendar.ts).
// Dates are plain "YYYY-MM-DD" and months "YYYY-MM", never moved by the device's time zone.

export interface Meeting {
  id: number;
  title: string;
  date: string;
  start: string;
  end: string | null;
  place: string;
  note: string;
  all: boolean;
  departments: { id: number; name: string }[];
  cancelled: boolean;
  cancel_reason: string | null;
  /** Cancelled with a new date: where it went. */
  moved_to: { date: string; start: string } | null;
}
export interface CalendarMonth {
  month: string;
  today: string;
  shared: boolean;
  can_manage: boolean;
  my_departments: number[];
  meetings: Meeting[];
  holidays: Record<string, string>;
  next: Meeting | null;
  /** Who approves a month (set in Notes and signatures); null = shared without approval. */
  approver: string | null;
  i_am_approver: boolean;
  waiting: boolean;
  sent_by: string | null;
  sent_back: string | null;
  stamp: string | null;
  /** Nothing planned in this month yet (meetings moved into it do not count). */
  can_copy: boolean;
  /** My departments that have not acknowledged this month yet. */
  to_acknowledge: string[];
  acknowledged: { done: number; of: number } | null;
}
/** One department's line in "Acknowledged". */
export interface DepartmentAck {
  id: number;
  name: string;
  head_id: number | null;
  head: string | null;
  can_open: boolean;
  acknowledged_on: string | null;
  on_paper: boolean;
  by: string | null;
}
/** What is printed under the table. */
export interface CalendarSheet {
  notes: string[];
  prepared: Signed | null;
  approved: Signed | null;
  approval: boolean;
  departments: { name: string; by: string | null; on: string | null }[];
}
export interface Signed {
  name: string;
  title: string;
  on: string | null;
  signature: string | null;
}

// The week as on the printed notice.
export const WEEK = ['Friday', 'Saturday', 'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday'];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const utc = (d: string) => new Date(`${d}T00:00:00Z`);
export const dayOf = (d: string) => ({ month: d.slice(0, 7), day: +d.slice(8, 10) });
/** 0 = Friday … 6 = Thursday. */
export const column = (d: string) => (utc(d).getUTCDay() + 2) % 7;
export const addMonths = (m: string, n: number) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1 + n, 1)).toISOString().slice(0, 7);
export const monthTitle = (m: string) => `${MONTHS[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;
export const longDate = (d: string, weekday = true) => `${weekday ? `${WEEK[column(d)]}, ` : ''}${+d.slice(8, 10)} ${MONTHS[+d.slice(5, 7) - 1]}`;
export const shortDate = (d: string, year = false) => `${+d.slice(8, 10)} ${MONTHS[+d.slice(5, 7) - 1].slice(0, 3)}${year ? ` ${d.slice(0, 4)}` : ''}`;
export const time12 = (t: string) => `${+t.slice(0, 2) % 12 || 12}:${t.slice(3, 5)} ${+t.slice(0, 2) < 12 ? 'AM' : 'PM'}`;
export function weeksOf(m: string): (string | null)[][] {
  const last = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
  const days: (string | null)[] = Array(column(`${m}-01`)).fill(null);
  for (let i = 1; i <= last; i++) days.push(`${m}-${String(i).padStart(2, '0')}`);
  while (days.length % 7) days.push(null);
  return Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7));
}
