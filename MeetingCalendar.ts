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
    const rows: any[] = (await queryDB(`/*unscoped*/ SELECT m.* FROM meeting_calendar m WHERE ${where} ORDER BY m.meeting_date, m.start_time, m.id`, params)) || [];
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
      cancel_reason: r.cancel_reason || null
    }));
  };
  const one = async (group: number, id: any) => (await load("m.group_id = ? AND m.id = ?", [group, Number(id) || 0]))[0] || null;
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
    const [shared, mine, branchType] = await Promise.all([isShared(group, month), myDepartments(userId), getEmployeeBranchTypeMap(queryDB, userId)]);
    const seen = shared || canManage;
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
      next: next[0] || null
    });
  }));

  // Which day a notification is about (its meeting may have moved since).
  app.get("/api/calendar/meetings/:id", ...view, wrap(async (req, res) => {
    const m = await one(req.cal.group, req.params.id);
    if (!m || !(req.cal.manage || (await isShared(req.cal.group, m.date.slice(0, 7))))) return res.status(404).json({ error: "That meeting is not on the calendar any more." });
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

  app.post("/api/calendar/meetings/:id/cancel", ...manage, wrap(async (req, res) => {
    const { userId, group } = req.cal;
    const reason = String(req.body?.reason ?? "").replace(/\s+/g, " ").trim();
    if (!reason) return res.status(400).json({ error: "Write why it is cancelled." });
    if (reason.length > 300) return res.status(400).json({ error: "The reason is too long (300 letters at most)." });
    const m = await one(group, req.params.id);
    if (!m) return res.status(404).json({ error: "That meeting is not on the calendar any more." });
    if (!(await isShared(group, m.date.slice(0, 7)))) return res.status(409).json({ error: "This month is not shared yet. Remove the meeting instead." });
    const r: any = await queryDB("/*unscoped*/ UPDATE meeting_calendar SET cancelled_at = NOW(), cancel_reason = ?, updated_by = ?, updated_at = NOW() WHERE id = ? AND cancelled_at IS NULL", [reason, userId, m.id]);
    if (!Number(r?.affectedRows)) return res.status(409).json({ error: "This meeting is already cancelled." });
    const told = m.date >= todayDhaka();
    res.json({ success: true, told });
    if (told) later(async () => tell(await peopleOf(group, m), userId, "Meeting cancelled", `${m.title}, ${whereWhen(m)}. Reason: ${reason}`, "calendar_meeting", m.id));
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

  app.post("/api/calendar/months/:month/share", ...manage, wrap(async (req, res) => {
    const { userId, group } = req.cal;
    const month = req.params.month;
    if (!isMonth(month)) return res.status(400).json({ error: "Unknown month." });
    const n = Number(((await queryDB("/*unscoped*/ SELECT COUNT(*) AS n FROM meeting_calendar WHERE group_id = ? AND DATE_FORMAT(meeting_date, '%Y-%m') = ?", [group, month])) || [])[0]?.n || 0);
    if (!n) return res.status(409).json({ error: "There is no meeting in this month yet." });
    await queryDB("/*unscoped*/ INSERT IGNORE INTO meeting_calendar_months (group_id, month) VALUES (?, ?)", [group, month]);
    // Claimed first, so two people pressing Share together tell everyone once.
    const r: any = await queryDB("/*unscoped*/ UPDATE meeting_calendar_months SET shared_at = NOW(), shared_by = ? WHERE group_id = ? AND month = ? AND shared_at IS NULL", [userId, group, month]);
    const first = !!Number(r?.affectedRows);
    const told = first && month >= todayDhaka().slice(0, 7);
    res.json({ success: true, told });
    if (told) later(async () => tell(await everyone(group), userId, "Meeting schedule", `The meeting schedule for ${monthName(month)} is out.`, "calendar_month", Number(month.replace("-", ""))));
  }));

  // Last month's meetings on the same weekday of the same week (2nd Monday -> 2nd Monday).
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
    const [there, source, hol] = await Promise.all([load(inMonth, [group, month]), load(`${inMonth} AND m.cancelled_at IS NULL`, [group, from]), getHolidayMap(queryDB, `${month}-01`, `${month}-${pad(lastDay(month))}`, "head_office")]);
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
