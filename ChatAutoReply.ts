/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat -> Auto reply: an away message sent for you in one-to-one chats.
//
//   chat_auto_reply       one row per account: on / off, when, the text.
//     mode 'leave'  while an approved leave (whole days) is on, by itself;
//          'dates'  from start_date to end_date;
//          'hours'  outside duty: the Duty Roster shift of the day, or
//                   hours_start–hours_end when no shift is rostered; weekly /
//                   office holidays and leave count as outside;
//          'now'    until it is turned off.
//   chat_auto_reply_sent  the last time each person was answered.
//
// Who has it: users.can_use_chat_auto_reply (Module Access -> Chat: auto reply;
// off until given, a Superadmin always). Checked again at every answer.
//
// One person is answered at most once in 20 hours, never in a group, never
// when the owner wrote in that chat in the last half hour, and an auto reply
// is never answered by another one: only what a person sends comes here.
// The message is marked by the server (payload {"auto":1}); the other side is
// told the last day away, never the kind of leave or its reason.
// Times are Bangladesh time (UTC+6).

import type { Express } from "express";
import type { Server as SocketIOServer } from "socket.io";
import { loadRoster } from "./RosterRoutes";
import { getHolidayMap } from "./holidayRoutes";
import { contextForCompany } from "./CompanyRoutes";
import { companyStore } from "./companyContext";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;
export type AutoReplyMode = "leave" | "dates" | "hours" | "now";
const MODES: AutoReplyMode[] = ["leave", "dates", "hours", "now"];
const MAX_TEXT = 500;
const AGAIN_HOURS = 20;
const LIVE_MINUTES = 30;
// Stands for the last day away in the text; filled in when it is sent.
export const LAST_DAY = "{last day}";

export async function ensureAutoReplySchema(dbPool: any): Promise<void> {
  for (const sql of [
    `CREATE TABLE IF NOT EXISTS chat_auto_reply (
      user_id INT NOT NULL PRIMARY KEY,
      enabled TINYINT(1) NOT NULL DEFAULT 0,
      mode VARCHAR(8) NOT NULL DEFAULT 'leave',
      message VARCHAR(${MAX_TEXT}) NOT NULL DEFAULT '',
      start_date DATE NULL,
      end_date DATE NULL,
      hours_start TIME NULL,
      hours_end TIME NULL,
      changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS chat_auto_reply_sent (
      user_id INT NOT NULL,
      to_user_id INT NOT NULL,
      sent_at DATETIME NOT NULL,
      PRIMARY KEY (user_id, to_user_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (to_user_id) REFERENCES users(id) ON DELETE CASCADE
    )`
  ])
    await dbPool.query(sql).catch((err: any) => console.warn("⚠️ Chat auto reply: " + err.message));
}

// ---- when ------------------------------------------------------------------
const DAY = 86400e3;
const dhaka = (ms: number) => new Date(ms + 6 * 3600e3).toISOString();
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const at = (d: string, t: string) => Date.parse(`${d}T${t.slice(0, 5)}:00+06:00`);
const ymd = (v: any) => (v ? String(v).slice(0, 10) : "");
const hm = (v: any) => (/^([01]\d|2[0-3]):[0-5]\d/.test(String(v ?? "")) ? String(v).slice(0, 5) : "");

/** The approved whole-day leave on `today` (one after another counts as one), or null. */
async function leaveOn(queryDB: QueryDB, userId: number, today: string): Promise<{ from: string; until: string } | null> {
  const rows: any[] =
    (await queryDB(
      "/*unscoped*/ SELECT start_date, end_date FROM leave_applications WHERE user_id = ? AND status = 'approved' AND COALESCE(is_half_day, 0) = 0 AND end_date >= ? AND start_date <= ? ORDER BY start_date",
      [userId, today, plusDays(today, 120)]
    )) || [];
  let from = "";
  let until = "";
  for (const r of rows) {
    const s = ymd(r.start_date);
    const e = ymd(r.end_date);
    if (!until) {
      if (s <= today) [from, until] = [s, e];
    } else if (s <= plusDays(until, 1) && e > until) until = e;
  }
  return until ? { from, until } : null;
}

async function onDuty(queryDB: QueryDB, userId: number, nowMs: number, cfg: any): Promise<boolean> {
  const today = dhaka(nowMs).slice(0, 10);
  const yesterday = plusDays(today, -1);
  const emps: any[] =
    (await queryDB(
      "/*unscoped*/ SELECT e.id, e.company_id, b.branch_type FROM all_employees e LEFT JOIN branches b ON b.id = e.branch_id WHERE e.user_id = ? ORDER BY e.is_active DESC, e.id LIMIT 1",
      [userId]
    )) || [];
  const emp = emps[0];
  // The shifts and holidays of their own company, whoever wrote to them and from wherever.
  const ctx = await contextForCompany(queryDB, Number(emp?.company_id) || 1);
  const [roster, calendar] = await companyStore.run(ctx, async () => [
    await loadRoster(queryDB, yesterday, today, emp ? [Number(emp.id)] : []),
    await getHolidayMap(queryDB, yesterday, today, emp?.branch_type === "project_site" ? "project_site" : "head_office")
  ] as const);
  const off = emp ? roster.holidaysFor(Number(emp.id), calendar) : calendar;
  // Yesterday too: a night shift ends after midnight.
  for (const d of [yesterday, today]) {
    if (off.has(d)) continue;
    const shift = emp ? roster.shiftOn(Number(emp.id), d) : null;
    const start = hm(shift?.start_time) || hm(cfg.hours_start);
    const end = hm(shift?.end_time) || hm(cfg.hours_end);
    if (!start || !end) continue;
    const s = at(d, start);
    const e = at(d, end) + (end <= start ? DAY : 0);
    if (nowMs >= s && nowMs < e) return true;
  }
  return false;
}

export interface AwayState {
  until: string | null; // the last day away, when there is one
  since: string; // answers counted from here (Bangladesh date)
}

/** Is this account's auto reply answering right now? (Its switch is checked by the caller.) */
export async function awayState(queryDB: QueryDB, cfg: any, nowMs = Date.now()): Promise<AwayState | null> {
  if (!cfg || !Number(cfg.enabled) || !String(cfg.message || "").trim()) return null;
  const userId = Number(cfg.user_id);
  const today = dhaka(nowMs).slice(0, 10);
  if (cfg.mode === "now") return { until: null, since: "" };
  if (cfg.mode === "dates") {
    const s = ymd(cfg.start_date);
    const e = ymd(cfg.end_date);
    return s && e && s <= today && today <= e ? { until: e, since: s } : null;
  }
  const leave = await leaveOn(queryDB, userId, today);
  if (cfg.mode === "leave") return leave ? { until: leave.until, since: leave.from } : null;
  if (cfg.mode === "hours") return leave || !(await onDuty(queryDB, userId, nowMs, cfg)) ? { until: null, since: today } : null;
  return null;
}

const BN_MONTHS = ["জানুয়ারি", "ফেব্রুয়ারি", "মার্চ", "এপ্রিল", "মে", "জুন", "জুলাই", "আগস্ট", "সেপ্টেম্বর", "অক্টোবর", "নভেম্বর", "ডিসেম্বর"];
const EN_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** The text as it is sent: the last day in the language it is written in. */
export function fillText(text: string, until: string | null): string {
  if (!text.includes(LAST_DAY)) return text;
  let day = "";
  if (until) {
    const [, m, d] = until.split("-").map(Number);
    day = /[\u0980-\u09FF]/.test(text) ? `${String(d).replace(/\d/g, (x) => "০১২৩৪৫৬৭৮৯"[Number(x)])} ${BN_MONTHS[m - 1]}` : `${d} ${EN_MONTHS[m - 1]}`;
  }
  return text.split(LAST_DAY).join(day).replace(/ {2,}/g, " ").trim();
}

const ALLOWED = "(u.role = 'superadmin' OR u.can_use_chat_auto_reply = 1)";
async function allowed(queryDB: QueryDB, userId: number): Promise<boolean> {
  const r: any = ((await queryDB("SELECT id, role, can_use_chat_auto_reply FROM users WHERE id = ?", [userId])) || [])[0];
  return !!r && (r.role === "superadmin" || !!Number(r.can_use_chat_auto_reply));
}
// The settings of someone who still has the switch and Chat, and works here.
async function configOf(queryDB: QueryDB, userId: number, personSql: string): Promise<any | null> {
  return ((await queryDB(`SELECT c.* FROM chat_auto_reply c JOIN users u ON u.id = c.user_id WHERE c.user_id = ? AND c.enabled = 1 AND ${ALLOWED} AND ${personSql}`, [userId])) || [])[0] || null;
}

// ---- answering ---------------------------------------------------------------
/** After a person's message: the other one's auto reply, if it is their time away. Returns the text to send and who sends it. */
export async function autoReplyFor(queryDB: QueryDB, message: any, personSql: string): Promise<{ roomId: number; fromId: number; text: string } | null> {
  if (!message || message.message_type === "system") return null;
  const roomId = Number(message.room_id);
  const senderId = Number(message.sender_id);
  const others: any[] =
    (await queryDB(
      "SELECT m.user_id FROM chat_rooms r JOIN chat_room_members m ON m.room_id = r.id WHERE r.id = ? AND r.type = 'direct' AND COALESCE(r.is_self, 0) = 0 AND m.user_id <> ? LIMIT 2",
      [roomId, senderId]
    )) || [];
  if (others.length !== 1) return null;
  const fromId = Number(others[0].user_id);
  const cfg = await configOf(queryDB, fromId, personSql);
  if (!cfg) return null;
  const state = await awayState(queryDB, cfg);
  if (!state) return null;
  // They are writing in this chat themselves: no machine in between.
  const live: any[] =
    (await queryDB(
      `SELECT 1 FROM chat_messages WHERE room_id = ? AND sender_id = ? AND message_type <> 'system' AND created_at > NOW() - INTERVAL ${LIVE_MINUTES} MINUTE AND (payload IS NULL OR payload NOT LIKE '{"auto":%') LIMIT 1`,
      [roomId, fromId]
    )) || [];
  if (live.length) return null;
  // Each step is one statement that only one caller can win, so two messages at once get one answer. A new text (settings saved
  // since the last answer) may go again.
  let claim: any = await queryDB("INSERT IGNORE INTO chat_auto_reply_sent (user_id, to_user_id, sent_at) VALUES (?, ?, NOW())", [fromId, senderId]);
  if (!Number(claim?.affectedRows))
    claim = await queryDB(
      `UPDATE chat_auto_reply_sent SET sent_at = NOW() WHERE user_id = ? AND to_user_id = ? AND (sent_at < NOW() - INTERVAL ${AGAIN_HOURS} HOUR OR sent_at < ?)`,
      [fromId, senderId, cfg.changed_at]
    );
  if (!Number(claim?.affectedRows)) return null;
  const text = fillText(String(cfg.message), state.until);
  return text ? { roomId, fromId, text } : null;
}

// ---- routes ------------------------------------------------------------------
interface Deps {
  authenticateToken: any;
  requireChat: any;
  queryDB: QueryDB;
  personSql: string;
}

export function registerAutoReplyRoutes(app: Express, io: SocketIOServer, { authenticateToken, requireChat, queryDB, personSql }: Deps) {
  const NOT_ON = { error: "Auto reply is not turned on for your account.", code: "AUTO_REPLY_NOT_ALLOWED" };
  const mine = async (userId: number) => {
    const c: any = ((await queryDB("SELECT * FROM chat_auto_reply WHERE user_id = ?", [userId])) || [])[0];
    const state = await awayState(queryDB, c);
    const today = dhaka(Date.now()).slice(0, 10);
    const sent = state
      ? Number((((await queryDB("SELECT COUNT(*) AS n FROM chat_auto_reply_sent WHERE user_id = ? AND sent_at >= GREATEST(?, ?)", [userId, c.changed_at, state.since || "2000-01-01"])) || [])[0] || {}).n || 0)
      : 0;
    // The leave it will answer in, for the "When I'm on leave" line.
    const now = await leaveOn(queryDB, userId, today);
    const next: any = now ? null : ((await queryDB(
      "/*unscoped*/ SELECT start_date, end_date FROM leave_applications WHERE user_id = ? AND status = 'approved' AND COALESCE(is_half_day, 0) = 0 AND end_date >= ? ORDER BY start_date LIMIT 1",
      [userId, today]
    )) || [])[0];
    return {
      allowed: true,
      enabled: !!Number(c?.enabled) && !(c?.mode === "dates" && ymd(c.end_date) < today),
      mode: (MODES as string[]).includes(c?.mode) ? c.mode : "leave",
      message: String(c?.message || ""),
      start_date: ymd(c?.start_date),
      end_date: ymd(c?.end_date),
      hours_start: hm(c?.hours_start),
      hours_end: hm(c?.hours_end),
      active: !!state,
      until: state?.until || null,
      sent,
      next_leave: now || (next ? { from: ymd(next.start_date), until: ymd(next.end_date) } : null)
    };
  };

  app.get("/api/chat/me/auto-reply", authenticateToken, requireChat, async (req: any, res) => {
    try {
      if (!(await allowed(queryDB, Number(req.user.id)))) return res.json({ allowed: false, enabled: false, active: false });
      res.json(await mine(Number(req.user.id)));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/chat/me/auto-reply", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const me = Number(req.user.id);
      if (!(await allowed(queryDB, me))) return res.status(403).json(NOT_ON);
      const b = req.body || {};
      const bad = (error: string) => res.status(400).json({ error });
      if (b.enabled === false) {
        // Turning off keeps the text and the choices for the next time.
        await queryDB("UPDATE chat_auto_reply SET enabled = 0 WHERE user_id = ?", [me]);
      } else {
        const mode = String(b.mode || "") as AutoReplyMode;
        if (!MODES.includes(mode)) return bad("Choose when to reply.");
        const message = String(b.message ?? "").trim();
        if (!message || message.length > MAX_TEXT) return bad(`Write the message (up to ${MAX_TEXT} letters).`);
        if (message.includes(LAST_DAY) && mode !== "leave" && mode !== "dates") return bad(`${LAST_DAY} works only with leave or dates. Take it out of the message.`);
        let start: string | null = null;
        let end: string | null = null;
        if (mode === "dates") {
          start = String(b.start_date || "");
          end = String(b.end_date || "");
          const real = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && plusDays(d, 0) === d;
          if (!real(start) || !real(end)) return bad("Pick both dates.");
          if (end < start) return bad("The last day is before the first.");
          if (end < dhaka(Date.now()).slice(0, 10)) return bad("Those dates are over.");
        }
        let hs: string | null = null;
        let he: string | null = null;
        if (mode === "hours") {
          hs = hm(b.hours_start);
          he = hm(b.hours_end);
          if (!hs || !he || hs === he) return bad("Give the office start and end time.");
        }
        await queryDB(
          `INSERT INTO chat_auto_reply (user_id, enabled, mode, message, start_date, end_date, hours_start, hours_end, changed_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?, NOW())
           ON DUPLICATE KEY UPDATE enabled = 1, mode = VALUES(mode), message = VALUES(message), start_date = VALUES(start_date), end_date = VALUES(end_date),
             hours_start = VALUES(hours_start), hours_end = VALUES(hours_end), changed_at = NOW()`,
          [me, mode, message, start, end, hs, he]
        );
      }
      io.to(`user:${me}`).emit("auto_reply_changed");
      // Open chats ask again (/api/chat/away); the event itself says nothing about when or why.
      io.emit("away_changed", { userId: me });
      res.json(await mine(me));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // "Away till 26 Dec" under the name: only to someone who has a one-to-one chat with them, only while their auto reply answers.
  app.get("/api/chat/away/:userId", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const them = Number(req.params.userId);
      const shared: any[] =
        (await queryDB(
          "SELECT 1 FROM chat_rooms r JOIN chat_room_members a ON a.room_id = r.id AND a.user_id = ? JOIN chat_room_members b ON b.room_id = r.id AND b.user_id = ? WHERE r.type = 'direct' LIMIT 1",
          [req.user.id, them]
        )) || [];
      const cfg = shared.length && them !== Number(req.user.id) ? await configOf(queryDB, them, personSql) : null;
      const state = cfg ? await awayState(queryDB, cfg) : null;
      res.json({ away: !!state, until: state?.until || null });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}
