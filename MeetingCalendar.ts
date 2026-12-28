/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat -> Calendar: the month's meeting schedule (which department meets when
// and where), the one HR used to print and hang up. One calendar per workspace
// (all its companies together).
//
// users.can_view_chat_calendar   = see the months that have been shared.
// users.can_manage_chat_calendar = also set, change and cancel meetings and
//                                  share a month (seeing comes with it).
// Both are off until ticked in Module Access and need Chat itself; a
// Superadmin has both.
//
// A new month is worked on unseen: only those who can set meetings see it
// until "Share". After that every change tells the departments concerned, and
// a meeting is cancelled (struck through, with the reason), never removed.
// The evening before a meeting its departments get a reminder. Only people
// who can open the calendar are told anything.
//
// Notes and signatures (29 Dec 2026), as on the paper notice: the notes, who
// prepares and who approves are set once and used every month. With somebody to
// approve, a month is sent to them and their approval is what shares it. Then
// each department's head acknowledges it (or signs the paper copy). A saved
// signature is only ever put under what that person did themselves.

import type { Express } from "express";
import { createAlert } from "./Alerts";
import { getEmployeeBranchTypeMap, getHolidayMap } from "./holidayRoutes";
import { runsBackgroundJobs } from "./jobRunner";

type Query = (sql: string, params?: any[]) => Promise<any>;

const REMIND_FROM_HOUR = 17; // Dhaka, the day before
const DEFAULT_MINUTES = 60; // a meeting with no end time holds its room this long

export async function ensureMeetingCalendarSchema(dbPool: any) {
  if (!dbPool) return;
  const run = async (sql: string) => {
    try {
      await dbPool.query(sql);
    } catch (err: any) {
      if (err.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Meeting calendar: " + err.message);
    }
  };
  await run("ALTER TABLE users ADD COLUMN can_view_chat_calendar TINYINT(1) NOT NULL DEFAULT 0");
  await run("ALTER TABLE users ADD COLUMN can_manage_chat_calendar TINYINT(1) NOT NULL DEFAULT 0");
  await run(`CREATE TABLE IF NOT EXISTS meeting_calendar (
    id INT AUTO_INCREMENT PRIMARY KEY,
    group_id INT NOT NULL DEFAULT 1,
    title VARCHAR(150) NOT NULL,
    meeting_date DATE NOT NULL,
    start_time TIME NOT NULL,
    end_time TIME NULL,
    place VARCHAR(150) NULL,
    note VARCHAR(1000) NULL,
    all_departments TINYINT(1) NOT NULL DEFAULT 0,
    cancelled_at DATETIME NULL,
    cancel_reason VARCHAR(300) NULL,
    reminded_for DATE NULL,
    created_by INT NULL,
    updated_by INT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_meeting_calendar_date (group_id, meeting_date),
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
  )`);
  await run(`CREATE TABLE IF NOT EXISTS meeting_calendar_departments (
    meeting_id INT NOT NULL,
    department_id INT NOT NULL,
    PRIMARY KEY (meeting_id, department_id),
    FOREIGN KEY (meeting_id) REFERENCES meeting_calendar(id) ON DELETE CASCADE,
    FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE CASCADE
  )`);
  // A row = something was done with that month; shared_at = everyone may see it.
  await run(`CREATE TABLE IF NOT EXISTS meeting_calendar_months (
    group_id INT NOT NULL,
    month CHAR(7) NOT NULL,
    shared_at DATETIME NULL,
    shared_by INT NULL,
    copied_at DATETIME NULL,
    PRIMARY KEY (group_id, month),
    FOREIGN KEY (shared_by) REFERENCES users(id) ON DELETE SET NULL
  )`);
  // Used by every month from now on; a shared month keeps the notes and names it went out with.
  await run(`CREATE TABLE IF NOT EXISTS meeting_calendar_settings (
    group_id INT NOT NULL PRIMARY KEY,
    notes TEXT NULL,
    prepared_by INT NULL,
    approved_by INT NULL,
    updated_by INT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (prepared_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL
  )`);
  await run(`CREATE TABLE IF NOT EXISTS meeting_calendar_acks (
    group_id INT NOT NULL,
    month CHAR(7) NOT NULL,
    department_id INT NOT NULL,
    on_paper TINYINT(1) NOT NULL DEFAULT 0,
    user_id INT NULL,
    name VARCHAR(150) NULL,
    acknowledged_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (group_id, month, department_id),
    FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
  )`);
  // Cancelled with a new date: the meeting that takes its place.
  await run("ALTER TABLE meeting_calendar ADD COLUMN moved_to_id INT NULL");
  for (const col of [
    "sent_at DATETIME NULL",
    "sent_by INT NULL",
    "approver_id INT NULL",
    "sent_back_reason VARCHAR(300) NULL",
    "notes TEXT NULL",
    "prepared_name VARCHAR(150) NULL",
    "prepared_title VARCHAR(300) NULL",
    "prepared_on DATE NULL",
    "prepared_signature MEDIUMBLOB NULL",
    "approved_name VARCHAR(150) NULL",
    "approved_title VARCHAR(300) NULL",
    "approved_on DATE NULL",
    "approved_signature MEDIUMBLOB NULL",
    "ack_reminded_on DATE NULL"
  ])
    await run(`ALTER TABLE meeting_calendar_months ADD COLUMN ${col}`);
}

// ---- dates (plain "YYYY-MM-DD", never a Date in the server's time zone) ----
const pad = (n: number) => String(n).padStart(2, "0");
const utc = (d: string) => new Date(`${d}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: string, n: number) => iso(new Date(utc(d).getTime() + n * 86400000));
const lastDay = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
const prevMonth = (m: string) => iso(new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 2, 1))).slice(0, 7);
const isMonth = (m: any): m is string => typeof m === "string" && /^20\d\d-(0[1-9]|1[0-2])$/.test(m);
const isDate = (d: any): d is string => typeof d === "string" && /^20\d\d-\d\d-\d\d$/.test(d) && !Number.isNaN(utc(d).getTime()) && iso(utc(d)) === d;
const isTime = (t: any): t is string => typeof t === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const mins = (t: string) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
const todayDhaka = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date());
const hourDhaka = () => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Dhaka", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
const monthName = (m: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long", year: "numeric" }).format(utc(`${m}-01`));
const dayName = (d: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(utc(d));
const weekday = (d: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long" }).format(utc(d));
const time12 = (t: string) => `${+t.slice(0, 2) % 12 || 12}:${t.slice(3, 5)} ${+t.slice(0, 2) < 12 ? "AM" : "PM"}`;

interface Meeting {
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
  moved_to: { date: string; start: string } | null;
}
const whereWhen = (m: { date: string; start: string; place: string }) => `${dayName(m.date)}, ${time12(m.start)}${m.place ? `, ${m.place}` : ""}`;

export function registerMeetingCalendarRoutes(app: Express, deps: { authenticateToken: any; queryDB: Query }) {
  const { authenticateToken, queryDB } = deps;

  // Who is asking, fresh from the database each time: a tick taken away works at once.
  const allow = (manage: boolean) => async (req: any, res: any, next: any) => {
    try {
      const u: any = ((await queryDB("SELECT id, role, group_id, can_use_chat, can_view_chat_calendar, can_manage_chat_calendar FROM users WHERE id = ?", [req.user.id])) || [])[0];
      const sup = u?.role === "superadmin";
      const chat = !!u && (sup || Number(u.can_use_chat ?? 1) !== 0);
      const canManage = chat && (sup || !!Number(u.can_manage_chat_calendar));
      const canView = canManage || (chat && !!Number(u.can_view_chat_calendar));
      if (manage ? !canManage : !canView) {
        return res.status(403).json({ error: manage ? "Setting meetings is not turned on for your account." : "The calendar is not turned on for your account.", code: "CALENDAR_NOT_ALLOWED" });
      }
      req.cal = { userId: Number(u.id), group: Number(u.group_id) || 1, manage: canManage };
      next();
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };
  const view = [authenticateToken, allow(false)];
  const manage = [authenticateToken, allow(true)];
  const wrap = (fn: (req: any, res: any) => Promise<any>) => async (req: any, res: any) => {
    try {
      await fn(req, res);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  const load = async (where: string, params: any[]): Promise<Meeting[]> => {
    const rows: any[] = (await queryDB(`/*unscoped*/ SELECT m.*, t.meeting_date AS moved_date, t.start_time AS moved_start FROM meeting_calendar m LEFT JOIN meeting_calendar t ON t.id = m.moved_to_id WHERE ${where} ORDER BY m.meeting_date, m.start_time, m.id`, params)) || [];
    const byId = new Map<number, { id: number; name: string }[]>();
    if (rows.length) {
      const ids = rows.map((r) => Number(r.id));
      const deps: any[] =
        (await queryDB(
          `/*unscoped*/ SELECT md.meeting_id, d.id, d.name FROM meeting_calendar_departments md JOIN departments d ON d.id = md.department_id WHERE md.meeting_id IN (${ids.map(() => "?").join(",")}) ORDER BY d.name`,
          ids
        )) || [];
      for (const d of deps) byId.set(Number(d.meeting_id), [...(byId.get(Number(d.meeting_id)) || []), { id: Number(d.id), name: d.name }]);
    }
    return rows.map((r) => ({
      id: Number(r.id),
      title: r.title,
      date: String(r.meeting_date).slice(0, 10),
      start: String(r.start_time).slice(0, 5),
      end: r.end_time ? String(r.end_time).slice(0, 5) : null,
      place: r.place || "",
      note: r.note || "",
      all: !!Number(r.all_departments),
      departments: byId.get(Number(r.id)) || [],
      cancelled: !!r.cancelled_at,
      cancel_reason: r.cancel_reason || null,
      moved_to: r.moved_date ? { date: String(r.moved_date).slice(0, 10), start: String(r.moved_start).slice(0, 5) } : null
    }));
  };
  // Took the place of a cancelled meeting: not part of the month's regular plan.
  const REPLACEMENT = "EXISTS (SELECT 1 FROM meeting_calendar o WHERE o.moved_to_id = m.id)";
  const one = async (group: number, id: any) => (await load("m.group_id = ? AND m.id = ?", [group, Number(id) || 0]))[0] || null;
  // The month's own row, without the signature images.
  const monthRow = async (group: number, month: string): Promise<any> =>
    ((await queryDB(
      `/*unscoped*/ SELECT shared_at, sent_at, sent_by, approver_id, sent_back_reason, notes, prepared_name, prepared_title, prepared_on, approved_name, approved_title, approved_on,
        shared_by FROM meeting_calendar_months WHERE group_id = ? AND month = ?`,
      [group, month]
    )) || [])[0] || {};
  // Who may see a month before it is shared: those who set meetings, and the person it was sent to for approval.
  const maySee = (cal: any, row: any) => !!row.shared_at || cal.manage || (!!row.sent_at && Number(row.approver_id) === cal.userId);
  // What the month looks like now: an approval counts only for what the approver had on screen.
  const stampOf = async (group: number, month: string): Promise<{ n: number; stamp: string }> => {
    const r = ((await queryDB("/*unscoped*/ SELECT COUNT(*) AS n, MAX(id) AS i, MAX(updated_at) AS u FROM meeting_calendar WHERE group_id = ? AND DATE_FORMAT(meeting_date, '%Y-%m') = ?", [group, month])) || [])[0] || {};
    return { n: Number(r.n) || 0, stamp: `${Number(r.n) || 0}|${r.i || 0}|${r.u || ""}` };
  };
  const readNotes = (v: any): string[] => {
    try {
      const a = JSON.parse(v || "[]");
      return Array.isArray(a) ? a.map(String) : [];
    } catch {
      return [];
    }
  };
  const settingsOf = async (group: number) => {
    const r = ((await queryDB("/*unscoped*/ SELECT notes, prepared_by, approved_by FROM meeting_calendar_settings WHERE group_id = ?", [group])) || [])[0] || {};
    return { notes: readNotes(r.notes), prepared_by: Number(r.prepared_by) || null, approved_by: Number(r.approved_by) || null };
  };
  // Name and "Designation, Department" as printed under a signature.
  const person = async (userId: number | null): Promise<{ id: number; name: string; title: string } | null> => {
    if (!userId) return null;
    const r = ((await queryDB("/*unscoped*/ SELECT u.id, COALESCE(e.name, u.name) AS name, e.designation, e.department FROM users u LEFT JOIN all_employees e ON e.user_id = u.id AND e.is_active = 1 WHERE u.id = ? LIMIT 1", [userId])) || [])[0];
    return r ? { id: Number(r.id), name: String(r.name || ""), title: [r.designation, r.department].filter(Boolean).join(", ") } : null;
  };
  const signatureOf = async (userId: number) => ((await queryDB("/*unscoped*/ SELECT image FROM user_signatures WHERE user_id = ?", [userId]).catch(() => [])) || [])[0]?.image || null;
  const isShared = async (group: number, month: string) =>
    !!((await queryDB("/*unscoped*/ SELECT shared_at FROM meeting_calendar_months WHERE group_id = ? AND month = ?", [group, month])) || [])[0]?.shared_at;

  // The departments of a workspace. Two companies can each have an "Accounts": then the company is named too.
  const departmentsOf = async (group: number) => {
    const rows: any[] =
      (await queryDB("/*unscoped*/ SELECT d.id, d.name, c.name AS company FROM departments d JOIN companies c ON c.id = d.company_id WHERE d.is_active = 1 AND c.group_id = ? ORDER BY d.name, c.name", [group])) || [];
    const n = new Map<string, number>();
    const key = (r: any) => String(r.name).trim().toLowerCase();
    for (const r of rows) n.set(key(r), (n.get(key(r)) || 0) + 1);
    return rows.map((r) => ({ id: Number(r.id), name: r.name as string, label: n.get(key(r))! > 1 ? `${r.name} · ${r.company}` : (r.name as string) }));
  };
  // An Employee saved with only the department's name counts too, within their own company.
  const DEPT_JOIN = "JOIN departments d ON d.id = e.department_id OR (e.department_id IS NULL AND d.company_id = e.company_id AND LOWER(TRIM(d.name)) = LOWER(TRIM(e.department)))";
  const myDepartments = async (userId: number): Promise<number[]> =>
    ((await queryDB(`/*unscoped*/ SELECT d.id FROM all_employees e ${DEPT_JOIN} WHERE e.user_id = ? AND e.is_active = 1`, [userId])) || []).map((r: any) => Number(r.id));

  // Everyone a message about these meetings goes to: their departments' people who can open the calendar.
  const CAN_OPEN =
    "u.group_id = ? AND COALESCE(u.is_blocked, 0) = 0 AND COALESCE(u.is_onboarding, 0) = 0 AND (u.role = 'superadmin' OR (COALESCE(u.can_use_chat, 1) <> 0 AND (u.can_view_chat_calendar = 1 OR u.can_manage_chat_calendar = 1)))";
  const everyone = async (group: number): Promise<number[]> => ((await queryDB(`/*unscoped*/ SELECT u.id FROM users u WHERE ${CAN_OPEN}`, [group])) || []).map((r: any) => Number(r.id));
  const peopleOf = async (group: number, m: { all: boolean; departments: { id: number }[] }): Promise<number[]> => {
    if (m.all) return everyone(group);
    if (!m.departments.length) return [];
    const ids = m.departments.map((d) => d.id);
    const rows: any[] =
      (await queryDB(`/*unscoped*/ SELECT DISTINCT u.id FROM users u JOIN all_employees e ON e.user_id = u.id AND e.is_active = 1 ${DEPT_JOIN} WHERE ${CAN_OPEN} AND d.id IN (${ids.map(() => "?").join(",")})`, [group, ...ids])) || [];
    return rows.map((r) => Number(r.id));
  };
  // The month's departments (their own meetings, not "All departments"), each with its head and whether it is acknowledged.
  const acksOf = async (group: number, month: string) => {
    const rows: any[] =
      (await queryDB(
        `/*unscoped*/ SELECT d.id, d.name, c.name AS company, u.id AS head_id, COALESCE(he.name, u.name) AS head, (u.id IS NOT NULL AND ${CAN_OPEN}) AS can_open, a.acknowledged_at, a.on_paper, a.name AS ack_name
          FROM departments d JOIN companies c ON c.id = d.company_id
          LEFT JOIN users u ON u.id = COALESCE(d.head_user_id, d.supervisor_user_id)
          LEFT JOIN all_employees he ON he.user_id = u.id AND he.is_active = 1
          LEFT JOIN meeting_calendar_acks a ON a.group_id = ? AND a.month = ? AND a.department_id = d.id
         WHERE EXISTS (SELECT 1 FROM meeting_calendar_departments md JOIN meeting_calendar m ON m.id = md.meeting_id
            WHERE md.department_id = d.id AND m.group_id = ? AND m.cancelled_at IS NULL AND DATE_FORMAT(m.meeting_date, '%Y-%m') = ?)
         ORDER BY d.name, c.name`,
        [group, group, month, group, month]
      )) || [];
    const n = new Map<string, number>();
    const seen = new Set<number>();
    const list = rows.filter((r) => !seen.has(Number(r.id)) && seen.add(Number(r.id)));
    for (const r of list) n.set(String(r.name).toLowerCase(), (n.get(String(r.name).toLowerCase()) || 0) + 1);
    return list.map((r) => ({
      id: Number(r.id),
      name: n.get(String(r.name).toLowerCase())! > 1 ? `${r.name} · ${r.company}` : (r.name as string),
      head_id: Number(r.head_id) || null,
      head: (r.head as string) || null,
      can_open: !!Number(r.can_open),
      acknowledged_on: r.acknowledged_at ? String(r.acknowledged_at).slice(0, 10) : null,
      on_paper: !!Number(r.on_paper),
      by: (r.ack_name as string) || null
    }));
  };
  const tell = async (people: number[], except: number | null, title: string, message: string, relatedType: string, relatedId: number) => {
    for (const userId of new Set(people)) {
      if (userId !== except) await createAlert(queryDB, { userId, type: "meeting_calendar", title, message, relatedType, relatedId });
    }
  };
  // Told after the answer has gone back: a long list never keeps the person waiting.
  const later = (fn: () => Promise<void>) => void fn().catch((err) => console.warn("⚠️ Meeting calendar notification: " + err.message));
  // Told this evening about tomorrow's meeting: the reminder has nothing to add.
  const noReminder = (m: { id: number; date: string }) =>
    hourDhaka() >= REMIND_FROM_HOUR && m.date === addDays(todayDhaka(), 1)
      ? queryDB("/*unscoped*/ UPDATE meeting_calendar SET reminded_for = meeting_date WHERE id = ?", [m.id])
      : Promise.resolve();

  app.get("/api/calendar", ...view, wrap(async (req, res) => {
    const { userId, group, manage: canManage } = req.cal;
    const today = todayDhaka();
    const month = isMonth(req.query.month) ? req.query.month : today.slice(0, 7);
    const from = `${month}-01`;
    const to = `${month}-${pad(lastDay(month))}`;
    const [row, mine, branchType, settings] = await Promise.all([monthRow(group, month), myDepartments(userId), getEmployeeBranchTypeMap(queryDB, userId), settingsOf(group)]);
    const shared = !!row.shared_at;
    const seen = maySee(req.cal, row);
    const pending = !shared && !!row.sent_at;
    const [approver, sender, acks, now, planned] = await Promise.all([
      seen ? person(pending ? Number(row.approver_id) : settings.approved_by) : null,
      pending || row.sent_back_reason ? person(Number(row.sent_by) || null) : null,
      shared ? acksOf(group, month) : [],
      seen && !shared ? stampOf(group, month) : null,
      canManage && !shared ? load(`m.group_id = ? AND m.meeting_date BETWEEN ? AND ? AND NOT ${REPLACEMENT}`, [group, from, to]) : null
    ]);
    const [meetings, holidays, next] = await Promise.all([
      seen ? load("m.group_id = ? AND m.meeting_date BETWEEN ? AND ?", [group, from, to]) : [],
      getHolidayMap(queryDB, from, to, branchType.get(userId) || "head_office"),
      // The next one of my departments, in a month that has been shared.
      load(
        `m.id = (SELECT x.id FROM meeting_calendar x JOIN meeting_calendar_months s ON s.group_id = x.group_id AND s.month = DATE_FORMAT(x.meeting_date, '%Y-%m') AND s.shared_at IS NOT NULL
          WHERE x.group_id = ? AND x.cancelled_at IS NULL AND x.meeting_date > ? AND (x.all_departments = 1 OR EXISTS (SELECT 1 FROM meeting_calendar_departments md WHERE md.meeting_id = x.id AND md.department_id IN (${[0, ...mine].map(() => "?").join(",")})))
          ORDER BY x.meeting_date, x.start_time, x.id LIMIT 1)`,
        [group, today, 0, ...mine]
      )
    ]);
    res.json({
      month,
      today,
      shared,
      can_manage: canManage,
      my_departments: mine,
      meetings,
      holidays: Object.fromEntries([...holidays].map(([d, h]) => [d, h.title || (h.day_type === "weekend" ? "Weekend" : "Holiday")])),
      next: next[0] || null,
      // Approval and acknowledgement.
      approver: approver?.name || null,
      i_am_approver: !!approver && approver.id === userId,
      waiting: seen && pending,
      sent_by: seen ? sender?.name || null : null,
      sent_back: seen && !pending && !shared ? row.sent_back_reason || null : null,
      stamp: now?.stamp || null,
      can_copy: !!planned && !planned.length,
      to_acknowledge: acks.filter((a) => a.head_id === userId && !a.acknowledged_on).map((a) => a.name),
      acknowledged: canManage && shared ? { done: acks.filter((a) => a.acknowledged_on).length, of: acks.length } : null
    });
  }));

  // Which day a notification is about (its meeting may have moved since).
  app.get("/api/calendar/meetings/:id", ...view, wrap(async (req, res) => {
    const m = await one(req.cal.group, req.params.id);
    if (!m || !maySee(req.cal, await monthRow(req.cal.group, m.date.slice(0, 7)))) return res.status(404).json({ error: "That meeting is not on the calendar any more." });
    res.json(m);
  }));

  app.get("/api/calendar/departments", ...manage, wrap(async (req, res) => {
    res.json(await departmentsOf(req.cal.group));
  }));

  // What was typed, checked. Returns the values, or the sentence to show.
  const read = async (group: number, b: any): Promise<string | { title: string; date: string; start: string; end: string | null; place: string; note: string; all: boolean; departments: { id: number; name: string }[] }> => {
    const text = (v: any) => String(v ?? "").replace(/[\u0000-\u0009\u000b-\u001f]/g, " ").trim();
    const title = text(b?.title).replace(/\s+/g, " ");
    const place = text(b?.place).replace(/\s+/g, " ");
    const note = text(b?.note);
    if (!title) return "Give the meeting a title.";
    if (title.length > 150) return "The title is too long (150 letters at most).";
    if (place.length > 150) return "The place is too long (150 letters at most).";
    if (note.length > 1000) return "The note is too long (1,000 letters at most).";
    if (!isDate(b?.date)) return "Pick a date.";
    if (!isTime(b?.start)) return "Pick a start time.";
    if (b?.end && !isTime(b.end)) return "Pick an end time, or leave it empty.";
    if (b?.end && b.end <= b.start) return "The end time must be after the start time.";
    const all = b?.all === true;
    const ids = [...new Set((Array.isArray(b?.departments) ? b.departments : []).map(Number))];
    const known = all ? [] : (await departmentsOf(group)).filter((d) => ids.includes(d.id));
    if (!all && !known.length) return "Pick at least one department.";
    if (!all && known.length !== ids.length) return "One of the departments is no longer active. Pick again.";
    return { title, date: b.date, start: b.start, end: b.end || null, place, note, all, departments: known };
  };

  // Reasons to look twice: the room is taken, or it is a holiday. Saved anyway when the person says so.
  const warnings = async (group: number, dates: string[], v: { start: string; end: string | null; place: string }, self = 0, look = { holiday: true, room: true }): Promise<string[]> => {
    const out: string[] = [];
    const hol = look.holiday ? await getHolidayMap(queryDB, dates[0], dates[dates.length - 1], "head_office") : new Map<string, { title: string }>();
    for (const d of dates) if (hol.has(d)) out.push(`${dayName(d)} is ${hol.get(d)!.title || "a holiday"}.`);
    if (v.place && look.room) {
      const others = await load(`m.group_id = ? AND m.cancelled_at IS NULL AND m.id <> ? AND LOWER(m.place) = LOWER(?) AND m.meeting_date IN (${dates.map(() => "?").join(",")})`, [group, self, v.place, ...dates]);
      const till = (s: string, e: string | null) => (e ? mins(e) : mins(s) + DEFAULT_MINUTES);
      for (const o of others) if (mins(o.start) < till(v.start, v.end) && mins(v.start) < till(o.start, o.end)) out.push(`${o.place} is taken by ${o.title} on ${dayName(o.date)} at ${time12(o.start)}.`);
    }
    return out;
  };
  const askFirst = (res: any, list: string[]) =>
    res.status(409).json({ code: "CHECK_FIRST", error: `${list.slice(0, 3).join(" ")}${list.length > 3 ? ` And ${list.length - 3} more.` : ""}` });

  const setDepartments = async (id: number, departments: { id: number }[]) => {
    await queryDB("/*unscoped*/ DELETE FROM meeting_calendar_departments WHERE meeting_id = ?", [id]);
    if (departments.length) await queryDB(`/*unscoped*/ INSERT INTO meeting_calendar_departments (meeting_id, department_id) VALUES ${departments.map(() => "(?, ?)").join(", ")}`, departments.flatMap((d) => [id, d.id]));
  };
  const insert = async (group: number, by: number, v: any, date: string): Promise<number> => {
    const r: any = await queryDB(
      "/*unscoped*/ INSERT INTO meeting_calendar (group_id, title, meeting_date, start_time, end_time, place, note, all_departments, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [group, v.title, date, v.start, v.end, v.place || null, v.note || null, v.all ? 1 : 0, by, by]
    );
    const id = Number(r.insertId);
    await setDepartments(id, v.departments);
    return id;
  };

  // Body: { title, departments: [id] | all: true, date, start, end?, place?, note?, weekly?, anyway? }
  // weekly = also every same weekday left in that month, except holidays.
  app.post("/api/calendar/meetings", ...manage, wrap(async (req, res) => {
    const { userId, group } = req.cal;
    const v = await read(group, req.body);
    if (typeof v === "string") return res.status(400).json({ error: v });
    const month = v.date.slice(0, 7);
    const dates = [v.date];
    if (req.body.weekly === true) {
      const hol = await getHolidayMap(queryDB, v.date, `${month}-${pad(lastDay(month))}`, "head_office");
      for (let d = addDays(v.date, 7); d.startsWith(month); d = addDays(d, 7)) if (!hol.has(d)) dates.push(d);
    }
    if (req.body.anyway !== true) {
      const w = await warnings(group, dates, v);
      if (w.length) return askFirst(res, w);
    }
    const ids: number[] = [];
    for (const d of dates) ids.push(await insert(group, userId, v, d));
    const shared = await isShared(group, month);
    const today = todayDhaka();
    const ahead = dates.map((date, i) => ({ id: ids[i], date })).filter((x) => x.date >= today);
    const told = shared && ahead.length > 0;
    res.json({ success: true, ids, told });
    if (told) {
      later(async () => {
        await noReminder(ahead[0]);
        const when = whereWhen({ ...v, date: ahead[0].date });
        await tell(await peopleOf(group, v), userId, "New meeting", `${v.title}: ${ahead.length > 1 ? `every ${weekday(v.date)} this month, from ${when}` : when}.`, "calendar_meeting", ahead[0].id);
      });
    }
  }));

  app.put("/api/calendar/meetings/:id", ...manage, wrap(async (req, res) => {
    const { userId, group } = req.cal;
    const old = await one(group, req.params.id);
    if (!old) return res.status(404).json({ error: "That meeting is not on the calendar any more." });
    if (old.cancelled) return res.status(409).json({ error: "This meeting was cancelled. Add a new one instead." });
    const v = await read(group, req.body);
    if (typeof v === "string") return res.status(400).json({ error: v });
    const [was, is] = await Promise.all([isShared(group, old.date.slice(0, 7)), isShared(group, v.date.slice(0, 7))]);
    // It would vanish for everyone who already knows about it.
    if (was && !is) return res.status(409).json({ error: `${monthName(v.date.slice(0, 7))} is not shared yet. Share that month first, or pick a date in a shared month.` });
    if (req.body.anyway !== true) {
      // Only about what this change brings: a new note on an old clash asks nothing.
      const newDay = v.date !== old.date;
      const w = await warnings(group, [v.date], v, old.id, { holiday: newDay, room: newDay || v.start !== old.start || v.end !== old.end || v.place.toLowerCase() !== old.place.toLowerCase() });
      if (w.length) return askFirst(res, w);
    }
    // Not cancelled by someone else in the meantime.
    const r: any = await queryDB(
      "/*unscoped*/ UPDATE meeting_calendar SET title = ?, meeting_date = ?, start_time = ?, end_time = ?, place = ?, note = ?, all_departments = ?, updated_by = ?, updated_at = NOW() WHERE id = ? AND cancelled_at IS NULL",
      [v.title, v.date, v.start, v.end, v.place || null, v.note || null, v.all ? 1 : 0, userId, old.id]
    );
    if (!Number(r?.affectedRows)) return res.status(409).json({ error: "This meeting was cancelled in the meantime." });
    await setDepartments(old.id, v.departments);
    const key = (m: { all: boolean; departments: { id: number }[] }) => (m.all ? "all" : m.departments.map((d) => d.id).sort((a, b) => a - b).join(","));
    const moved = v.date !== old.date || v.start !== old.start || v.end !== old.end || v.place !== old.place;
    const changed = moved || v.title !== old.title || v.note !== old.note || key(v) !== key(old);
    const told = is && changed && (v.date >= todayDhaka() || (was && old.date >= todayDhaka()));
    res.json({ success: true, told });
    if (told) {
      later(async () => {
        await noReminder({ id: old.id, date: v.date });
        const now = await peopleOf(group, v);
        if (!was) return tell(now, userId, "New meeting", `${v.title}: ${whereWhen(v)}.`, "calendar_meeting", old.id);
        const before = await peopleOf(group, old);
        const both = new Set(before);
        await tell(now.filter((p) => !both.has(p)), userId, "New meeting", `${v.title}: ${whereWhen(v)}.`, "calendar_meeting", old.id);
        await tell(now.filter((p) => both.has(p)), userId, moved ? "Meeting moved" : "Meeting changed", moved ? `${v.title}: now ${whereWhen(v)}. It was ${whereWhen(old)}.` : `${v.title}: ${whereWhen(v)}.`, "calendar_meeting", old.id);
        const left = new Set(now);
        await tell(before.filter((p) => !left.has(p)), userId, "Meeting changed", `${old.title} on ${dayName(old.date)} is no longer for your department.`, "calendar_meeting", old.id);
      });
    }
  }));

  // Body: { reason, move_to?: { date, start, end? }, anyway? }. With move_to the same meeting is set on
  // the new day, in a month not shared yet too: its department is told the new day either way.
  app.post("/api/calendar/meetings/:id/cancel", ...manage, wrap(async (req, res) => {
    const { userId, group } = req.cal;
    const reason = String(req.body?.reason ?? "").replace(/\s+/g, " ").trim();
    if (!reason) return res.status(400).json({ error: "Write why it is cancelled." });
    if (reason.length > 300) return res.status(400).json({ error: "The reason is too long (300 letters at most)." });
    const m = await one(group, req.params.id);
    if (!m) return res.status(404).json({ error: "That meeting is not on the calendar any more." });
    if (!(await isShared(group, m.date.slice(0, 7)))) return res.status(409).json({ error: "This month is not shared yet. Remove the meeting instead." });
    if (m.cancelled) return res.status(409).json({ error: "This meeting is already cancelled." });
    let to: { id: number; date: string; start: string; end: string | null; place: string } | null = null;
    if (req.body?.move_to) {
      const v = await read(group, { ...m, departments: m.departments.map((d) => d.id), date: req.body.move_to.date, start: req.body.move_to.start, end: req.body.move_to.end });
      if (typeof v === "string") return res.status(400).json({ error: v });
      if (v.date < todayDhaka()) return res.status(400).json({ error: "The new date has already passed." });
      if (v.date === m.date && v.start === m.start) return res.status(400).json({ error: "Pick another date or time." });
      if (req.body.anyway !== true) {
        const w = await warnings(group, [v.date], v, m.id);
        if (w.length) return askFirst(res, w);
      }
      to = { ...v, id: await insert(group, userId, v, v.date) };
    }
    const r: any = await queryDB("/*unscoped*/ UPDATE meeting_calendar SET cancelled_at = NOW(), cancel_reason = ?, moved_to_id = ?, updated_by = ?, updated_at = NOW() WHERE id = ? AND cancelled_at IS NULL", [reason, to?.id || null, userId, m.id]);
    if (!Number(r?.affectedRows)) {
      // Someone else cancelled it a moment ago: theirs stands.
      if (to) await queryDB("/*unscoped*/ DELETE FROM meeting_calendar WHERE id = ?", [to.id]);
      return res.status(409).json({ error: "This meeting is already cancelled." });
    }
    const told = !!to || m.date >= todayDhaka();
    res.json({ success: true, told });
    if (to) {
      const moved = to;
      later(async () => {
        const out = await isShared(group, moved.date.slice(0, 7));
        if (out) await noReminder(moved);
        await tell(await peopleOf(group, m), userId, "Meeting moved", `${m.title}: now ${whereWhen(moved)}. It was ${whereWhen(m)}. Reason: ${reason}`, "calendar_meeting", out ? moved.id : m.id);
      });
    } else if (told) later(async () => tell(await peopleOf(group, m), userId, "Meeting cancelled", `${m.title}, ${whereWhen(m)}. Reason: ${reason}`, "calendar_meeting", m.id));
  }));

  // Only while nobody else has seen it. After Share a meeting is cancelled instead.
  app.delete("/api/calendar/meetings/:id", ...manage, wrap(async (req, res) => {
    const r: any = await queryDB(
      `/*unscoped*/ DELETE m FROM meeting_calendar m LEFT JOIN meeting_calendar_months s ON s.group_id = m.group_id AND s.month = DATE_FORMAT(m.meeting_date, '%Y-%m')
        WHERE m.id = ? AND m.group_id = ? AND s.shared_at IS NULL`,
      [Number(req.params.id) || 0, req.cal.group]
    );
    if (!Number(r?.affectedRows)) return res.status(409).json({ error: "This month is already shared, or the meeting is gone. Cancel it instead." });
    res.json({ success: true });
  }));

  // ---- notes and signatures, approval, acknowledgement ----

  app.get("/api/calendar/settings", ...manage, wrap(async (req, res) => {
    res.json(await settingsOf(req.cal.group));
  }));
  // Everyone who could prepare or approve; can_open = the calendar is on for them (an approver needs it).
  app.get("/api/calendar/people", ...manage, wrap(async (req, res) => {
    const rows: any[] =
      (await queryDB(
        `/*unscoped*/ SELECT u.id, COALESCE(e.name, u.name) AS name, e.employee_id, e.designation, e.department, (${CAN_OPEN}) AS can_open
          FROM users u LEFT JOIN all_employees e ON e.user_id = u.id AND e.is_active = 1
         WHERE u.group_id = ? AND COALESCE(u.is_blocked, 0) = 0 AND COALESCE(u.is_onboarding, 0) = 0 ORDER BY name`,
        [req.cal.group, req.cal.group]
      )) || [];
    res.json(rows.map((r) => ({ id: Number(r.id), label: [r.name, r.employee_id, r.designation, r.department].filter(Boolean).join(" · "), can_open: !!Number(r.can_open) })));
  }));
  const canOpen = async (group: number, userId: number) => ((await queryDB(`/*unscoped*/ SELECT u.id FROM users u WHERE u.id = ? AND ${CAN_OPEN}`, [userId, group])) || []).length > 0;

  app.put("/api/calendar/settings", ...manage, wrap(async (req, res) => {
    const { userId, group } = req.cal;
    const notes = (Array.isArray(req.body?.notes) ? req.body.notes : []).map((t: any) => String(t ?? "").replace(/\s+/g, " ").trim()).filter(Boolean);
    if (notes.length > 10) return res.status(400).json({ error: "At most 10 notes." });
    if (notes.some((t: string) => t.length > 500)) return res.status(400).json({ error: "A note is too long (500 letters at most)." });
    const prepared = Number(req.body?.prepared_by) || null;
    const approver = Number(req.body?.approved_by) || null;
    for (const id of [prepared, approver]) {
      if (id && !((await queryDB("/*unscoped*/ SELECT id FROM users WHERE id = ? AND group_id = ? AND COALESCE(is_blocked, 0) = 0", [id, group])) || []).length) return res.status(400).json({ error: "That account is not active. Pick someone else." });
    }
    if (approver && !(await canOpen(group, approver))) return res.status(400).json({ error: `${(await person(approver))?.name} cannot open the calendar. Turn on "Chat: Calendar" in Module Access first.` });
    await queryDB(
      `/*unscoped*/ INSERT INTO meeting_calendar_settings (group_id, notes, prepared_by, approved_by, updated_by) VALUES (?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE notes = VALUES(notes), prepared_by = VALUES(prepared_by), approved_by = VALUES(approved_by), updated_by = VALUES(updated_by)`,
      [group, JSON.stringify(notes), prepared, approver, userId]
    );
    // A month already waiting goes to the new approver; with nobody to approve it is a draft again.
    const waiting: any[] = (await queryDB("/*unscoped*/ SELECT month FROM meeting_calendar_months WHERE group_id = ? AND sent_at IS NOT NULL AND shared_at IS NULL AND approver_id <> COALESCE(?, 0)", [group, approver])) || [];
    if (waiting.length) await queryDB(`/*unscoped*/ UPDATE meeting_calendar_months SET approver_id = ?${approver ? "" : ", sent_at = NULL"} WHERE group_id = ? AND sent_at IS NOT NULL AND shared_at IS NULL`, [approver, group]);
    res.json({ success: true });
    if (approver && approver !== userId) later(async () => {
      for (const w of waiting) await tell([approver], null, "Schedule to approve", `The meeting schedule for ${monthName(w.month)} is waiting for your approval.`, "calendar_month", monthId(w.month));
    });
  }));

  const monthId = (m: string) => Number(m.replace("-", ""));
  const claimRow = (group: number, month: string) => queryDB("/*unscoped*/ INSERT IGNORE INTO meeting_calendar_months (group_id, month) VALUES (?, ?)", [group, month]);
  // Who prepared it, as printed. Their saved signature only when they sent or shared it themselves.
  const preparedBy = async (group: number, actor: number) => {
    const who = (await person((await settingsOf(group)).prepared_by || actor))!;
    return [who.name, who.title, todayDhaka(), who.id === actor ? await signatureOf(actor) : null];
  };
  const PREPARED = "prepared_name = ?, prepared_title = ?, prepared_on = ?, prepared_signature = ?";
  // It is out: everyone once, a department head also what is asked of them.
  const announce = async (group: number, month: string, except: number) => {
    const heads = new Map<number, string[]>();
    for (const a of await acksOf(group, month)) if (a.head_id && !a.acknowledged_on) heads.set(a.head_id, [...(heads.get(a.head_id) || []), a.name]);
    const out = `The meeting schedule for ${monthName(month)} is out.`;
    for (const id of await everyone(group)) await tell([id], except, "Meeting schedule", heads.has(id) ? `${out} Please acknowledge it for ${heads.get(id)!.join(", ")}.` : out, "calendar_month", monthId(month));
  };

  // Shared straight away: only when nobody is set to approve.
  app.post("/api/calendar/months/:month/share", ...manage, wrap(async (req, res) => {
    const { userId, group } = req.cal;
    const month = req.params.month;
    if (!isMonth(month)) return res.status(400).json({ error: "Unknown month." });
    const settings = await settingsOf(group);
    if (settings.approved_by) return res.status(409).json({ error: `Send it to ${(await person(settings.approved_by))?.name} for approval.` });
    if (!(await stampOf(group, month)).n) return res.status(409).json({ error: "There is no meeting in this month yet." });
    await claimRow(group, month);
    // Claimed first, so two people pressing Share together tell everyone once.
    const r: any = await queryDB(`/*unscoped*/ UPDATE meeting_calendar_months SET shared_at = NOW(), shared_by = ?, notes = ?, ${PREPARED} WHERE group_id = ? AND month = ? AND shared_at IS NULL`, [
      userId,
      JSON.stringify(settings.notes),
      ...(await preparedBy(group, userId)),
      group,
      month
    ]);
    const told = !!Number(r?.affectedRows) && month >= todayDhaka().slice(0, 7);
    res.json({ success: true, told });
    if (told) later(() => announce(group, month, userId));
  }));

  app.post("/api/calendar/months/:month/send", ...manage, wrap(async (req, res) => {
    const { userId, group } = req.cal;
    const month = req.params.month;
    if (!isMonth(month)) return res.status(400).json({ error: "Unknown month." });
    const approver = (await settingsOf(group)).approved_by;
    if (!approver) return res.status(409).json({ error: "Nobody is set to approve. Pick someone in Notes and signatures, or share it." });
    const who = await person(approver);
    if (!(await canOpen(group, approver))) return res.status(409).json({ error: `${who?.name} cannot open the calendar. Turn on "Chat: Calendar" in Module Access, or pick someone else.` });
    if (!(await stampOf(group, month)).n) return res.status(409).json({ error: "There is no meeting in this month yet." });
    await claimRow(group, month);
    const r: any = await queryDB(`/*unscoped*/ UPDATE meeting_calendar_months SET sent_at = NOW(), sent_by = ?, approver_id = ?, sent_back_reason = NULL, ${PREPARED} WHERE group_id = ? AND month = ? AND shared_at IS NULL AND sent_at IS NULL`, [
      userId,
      approver,
      ...(await preparedBy(group, userId)),
      group,
      month
    ]);
    if (!Number(r?.affectedRows)) return res.status(409).json({ error: "It is already sent, or shared." });
    res.json({ success: true, approver: who?.name });
    if (approver !== userId) later(() => tell([approver], null, "Schedule to approve", `The meeting schedule for ${monthName(month)} is waiting for your approval.`, "calendar_month", monthId(month)));
  }));

  // Only the person it was sent to, a Superadmin included. Body: { stamp } = what they had on screen.
  app.post("/api/calendar/months/:month/approve", ...view, wrap(async (req, res) => {
    const { userId, group } = req.cal;
    const month = req.params.month;
    if (!isMonth(month)) return res.status(400).json({ error: "Unknown month." });
    const row = await monthRow(group, month);
    if (!row.sent_at || row.shared_at || Number(row.approver_id) !== userId) return res.status(409).json({ error: "This month is not waiting for your approval." });
    const now = await stampOf(group, month);
    if (!now.n) return res.status(409).json({ error: "There is no meeting in this month any more." });
    if (now.stamp !== req.body?.stamp) return res.status(409).json({ code: "CHANGED", error: "The schedule was changed after you opened it. Look at it once more, then approve." });
    const me = (await person(userId))!;
    const r: any = await queryDB(
      `/*unscoped*/ UPDATE meeting_calendar_months SET shared_at = NOW(), shared_by = ?, notes = ?, approved_name = ?, approved_title = ?, approved_on = ?, approved_signature = ?
        WHERE group_id = ? AND month = ? AND shared_at IS NULL AND sent_at IS NOT NULL AND approver_id = ?`,
      [userId, JSON.stringify((await settingsOf(group)).notes), me.name, me.title, todayDhaka(), await signatureOf(userId), group, month, userId]
    );
    if (!Number(r?.affectedRows)) return res.status(409).json({ error: "This month is not waiting for your approval." });
    const told = month >= todayDhaka().slice(0, 7);
    res.json({ success: true, told });
    if (told) later(() => announce(group, month, userId));
  }));

  app.post("/api/calendar/months/:month/send-back", ...view, wrap(async (req, res) => {
    const { userId, group } = req.cal;
    const month = req.params.month;
    const reason = String(req.body?.reason ?? "").replace(/\s+/g, " ").trim();
    if (!isMonth(month)) return res.status(400).json({ error: "Unknown month." });
    if (!reason) return res.status(400).json({ error: "Write what should change." });
    if (reason.length > 300) return res.status(400).json({ error: "That is too long (300 letters at most)." });
    const row = await monthRow(group, month);
    const r: any = await queryDB(
      "/*unscoped*/ UPDATE meeting_calendar_months SET sent_at = NULL, sent_back_reason = ?, prepared_name = NULL, prepared_title = NULL, prepared_on = NULL, prepared_signature = NULL WHERE group_id = ? AND month = ? AND shared_at IS NULL AND sent_at IS NOT NULL AND approver_id = ?",
      [reason, group, month, userId]
    );
    if (!Number(r?.affectedRows)) return res.status(409).json({ error: "This month is not waiting for your approval." });
    res.json({ success: true });
    if (row.sent_by) later(async () => tell([Number(row.sent_by)], userId, "Schedule sent back", `${monthName(month)}: ${reason}`, "calendar_month", monthId(month)));
  }));

  // A department's head: every department of theirs in that month at once.
  app.post("/api/calendar/months/:month/acknowledge", ...view, wrap(async (req, res) => {
    const { userId, group } = req.cal;
    const month = req.params.month;
    if (!isMonth(month) || !(await isShared(group, month))) return res.status(409).json({ error: "This month is not shared." });
    const mine = (await acksOf(group, month)).filter((a) => a.head_id === userId);
    if (!mine.length) return res.status(403).json({ error: "Only the head of a department with a meeting this month can acknowledge it." });
    const name = (await person(userId))!.name;
    for (const a of mine) await queryDB("/*unscoped*/ INSERT IGNORE INTO meeting_calendar_acks (group_id, month, department_id, user_id, name, acknowledged_at) VALUES (?, ?, ?, ?, ?, ?)", [group, month, a.id, userId, name, `${todayDhaka()} 00:00:00`]);
    res.json({ success: true });
  }));

  app.get("/api/calendar/months/:month/acks", ...manage, wrap(async (req, res) => {
    if (!isMonth(req.params.month)) return res.status(400).json({ error: "Unknown month." });
    res.json(await acksOf(req.cal.group, req.params.month));
  }));
  // Signed by hand on the printed copy; can be taken back, unlike a head's own acknowledgement.
  app.put("/api/calendar/months/:month/acks/:department", ...manage, wrap(async (req, res) => {
    const { userId, group } = req.cal;
    const month = req.params.month;
    const id = Number(req.params.department) || 0;
    if (!isMonth(month) || !(await isShared(group, month))) return res.status(409).json({ error: "This month is not shared." });
    if (req.body?.on_paper === false) await queryDB("/*unscoped*/ DELETE FROM meeting_calendar_acks WHERE group_id = ? AND month = ? AND department_id = ? AND on_paper = 1", [group, month, id]);
    else {
      if (!(await acksOf(group, month)).some((a) => a.id === id)) return res.status(404).json({ error: "That department has no meeting this month." });
      await queryDB("/*unscoped*/ INSERT IGNORE INTO meeting_calendar_acks (group_id, month, department_id, on_paper, user_id, acknowledged_at) VALUES (?, ?, ?, 1, ?, ?)", [group, month, id, userId, `${todayDhaka()} 00:00:00`]);
    }
    res.json({ success: true });
  }));
  app.post("/api/calendar/months/:month/remind", ...manage, wrap(async (req, res) => {
    const { group } = req.cal;
    const month = req.params.month;
    if (!isMonth(month) || !(await isShared(group, month))) return res.status(409).json({ error: "This month is not shared." });
    const heads = new Map<number, string[]>();
    for (const a of await acksOf(group, month)) if (a.head_id && a.can_open && !a.acknowledged_on) heads.set(a.head_id, [...(heads.get(a.head_id) || []), a.name]);
    if (!heads.size) return res.status(409).json({ error: "Nobody to remind." });
    const r: any = await queryDB("/*unscoped*/ UPDATE meeting_calendar_months SET ack_reminded_on = ? WHERE group_id = ? AND month = ? AND (ack_reminded_on IS NULL OR ack_reminded_on <> ?)", [todayDhaka(), group, month, todayDhaka()]);
    if (!Number(r?.affectedRows)) return res.status(409).json({ error: "They were reminded today. Try again tomorrow." });
    res.json({ success: true, sent: heads.size });
    later(async () => {
      for (const [id, names] of heads) await tell([id], null, "Please acknowledge", `The meeting schedule for ${monthName(month)}, for ${names.join(", ")}.`, "calendar_month", monthId(month));
    });
  }));

  // What goes under the printed table. Signature images only for those who prepare or approve it.
  app.get("/api/calendar/months/:month/sheet", ...view, wrap(async (req, res) => {
    const { userId, group, manage: canManage } = req.cal;
    const month = req.params.month;
    if (!isMonth(month)) return res.status(400).json({ error: "Unknown month." });
    const row = await monthRow(group, month);
    if (!maySee(req.cal, row)) return res.status(404).json({ error: "This month is not shared yet." });
    const settings = await settingsOf(group);
    const [defPrepared, defApproved, acks] = await Promise.all([person(settings.prepared_by), person(settings.approved_by), acksOf(group, month)]);
    const images = canManage || Number(row.approver_id) === userId ? ((await queryDB("/*unscoped*/ SELECT prepared_signature, approved_signature FROM meeting_calendar_months WHERE group_id = ? AND month = ?", [group, month])) || [])[0] || {} : {};
    const png = (b: any) => (b ? `data:image/png;base64,${Buffer.from(b).toString("base64")}` : null);
    const block = (name: any, title: any, on: any, image: any, def: any) => (name ? { name, title: title || "", on, signature: png(image) } : def ? { name: def.name, title: def.title, on: null, signature: null } : null);
    // A month shared before this existed has no notes of its own yet: it shows today's.
    const own = !!row.shared_at && row.notes != null;
    res.json({
      notes: own ? readNotes(row.notes) : settings.notes,
      prepared: block(row.prepared_name, row.prepared_title, row.prepared_on, images.prepared_signature, own ? null : defPrepared),
      approved: block(row.approved_name, row.approved_title, row.approved_on, images.approved_signature, own ? null : defApproved),
      approval: own ? !!row.approved_name : !!defApproved,
      departments: acks.map((a) => ({ name: a.name, by: a.on_paper ? null : a.by, on: a.on_paper ? null : a.acknowledged_on }))
    });
  }));

  // Last month's meetings on the same weekday of the same week (2nd Monday -> 2nd Monday). One that was
  // moved goes by its regular day, and meetings moved into this month do not stand in the way.
  app.post("/api/calendar/months/:month/copy", ...manage, wrap(async (req, res) => {
    const { userId, group } = req.cal;
    const month = req.params.month;
    if (!isMonth(month)) return res.status(400).json({ error: "Unknown month." });
    if (await isShared(group, month)) return res.status(409).json({ error: "This month is already shared. Add the meetings one by one." });
    await queryDB("/*unscoped*/ INSERT IGNORE INTO meeting_calendar_months (group_id, month) VALUES (?, ?)", [group, month]);
    // Two presses together copy once.
    const claim: any = await queryDB("/*unscoped*/ UPDATE meeting_calendar_months SET copied_at = NOW() WHERE group_id = ? AND month = ? AND (copied_at IS NULL OR copied_at < NOW() - INTERVAL 5 SECOND)", [group, month]);
    if (!Number(claim?.affectedRows)) return res.status(409).json({ error: "It is being copied already." });
    const from = prevMonth(month);
    const inMonth = "m.group_id = ? AND DATE_FORMAT(m.meeting_date, '%Y-%m') = ?";
    const [there, source, hol] = await Promise.all([load(`${inMonth} AND NOT ${REPLACEMENT}`, [group, month]), load(`${inMonth} AND (m.cancelled_at IS NULL OR m.moved_to_id IS NOT NULL) AND NOT ${REPLACEMENT}`, [group, from]), getHolidayMap(queryDB, `${month}-01`, `${month}-${pad(lastDay(month))}`, "head_office")]);
    if (there.length) return res.status(409).json({ error: "This month already has meetings." });
    if (!source.length) return res.status(409).json({ error: `${monthName(from)} has no meetings to copy.` });
    const active = new Set((await departmentsOf(group)).map((d) => d.id));
    const first = utc(`${month}-01`).getUTCDay();
    const skipped: string[] = [];
    let copied = 0;
    for (const m of source) {
      const day = +m.date.slice(8, 10);
      const to = 1 + ((utc(m.date).getUTCDay() - first + 7) % 7) + Math.floor((day - 1) / 7) * 7;
      const date = `${month}-${pad(to)}`;
      const departments = m.departments.filter((d) => active.has(d.id));
      if (to > lastDay(month) || hol.has(date) || (!m.all && !departments.length)) {
        skipped.push(`${m.title} (${dayName(m.date)})`);
        continue;
      }
      await insert(group, userId, { ...m, departments, note: "" }, date);
      copied++;
    }
    res.json({ success: true, copied, skipped });
  }));

  // The evening before: tomorrow's meetings, once each (claimed before it is sent).
  if (runsBackgroundJobs()) {
    const tick = async () => {
      try {
        if (hourDhaka() < REMIND_FROM_HOUR) return;
        const tomorrow = addDays(todayDhaka(), 1);
        const due: any[] =
          (await queryDB(
            `/*unscoped*/ SELECT m.id, m.group_id FROM meeting_calendar m JOIN meeting_calendar_months s ON s.group_id = m.group_id AND s.month = ? AND s.shared_at IS NOT NULL
              WHERE m.meeting_date = ? AND m.cancelled_at IS NULL AND (m.reminded_for IS NULL OR m.reminded_for <> m.meeting_date)`,
            [tomorrow.slice(0, 7), tomorrow]
          )) || [];
        for (const d of due) {
          const r: any = await queryDB("/*unscoped*/ UPDATE meeting_calendar SET reminded_for = meeting_date WHERE id = ? AND meeting_date = ? AND cancelled_at IS NULL AND (reminded_for IS NULL OR reminded_for <> meeting_date)", [d.id, tomorrow]);
          if (!Number(r?.affectedRows)) continue;
          const m = await one(Number(d.group_id), d.id);
          if (m) await tell(await peopleOf(Number(d.group_id), m), null, "Meeting tomorrow", `${m.title}: ${whereWhen(m)}.`, "calendar_meeting", m.id);
        }
      } catch {
        // tried again next round
      }
    };
    setInterval(() => void tick(), 10 * 60 * 1000).unref?.();
    setTimeout(() => void tick(), 30 * 1000).unref?.();
  }
}
