/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat -> Project Photos: one shared inbox for the photos every project site sends
// each day. A sender picks the project; the photo team (2-3 people) sees all of
// them from their own accounts, who sent and which project sent nothing, and
// says who is working on what. Counted per PROJECT, not per person, so a
// substitute's photos count.
//
// users.can_send_site_photos   = send photos; sees only their own and the
//                                team's replies to them.
// users.can_view_site_photos   = the photo team: everything in the inbox.
// users.can_manage_site_photos = also choose the team and which projects need
//                                photos every day, and read the delete log
//                                (seeing comes with it).
// All three are off until ticked in Module Access and need Chat itself; a
// Superadmin has all of them.
//
// Whoever sees a post may delete it, one of its photos or a text in it. Nothing
// is lost: what was deleted moves to site_photo_deletions (who, when, what; the
// photo files too), which only `manage` can open.
//
// One inbox per workspace (all its companies together), like the Calendar.

import express, { type Express } from "express";
import fs from "fs";
import path from "path";
import { createAlert } from "./Alerts";
import { forgetAppAccess } from "./AppAccess";
import { resolveChatPath, saveChatFile, streamToChatTemp, adoptChatTempFile, UploadTooBig } from "./chatFiles";
import { getHolidayMap } from "./holidayRoutes";
import { runsBackgroundJobs } from "./jobRunner";
import { sendPushToUserIds } from "./PushNotificationService";
import { ZipWriter, zipLength } from "./zipStore";

type Query = (sql: string, params?: any[]) => Promise<any>;

export const SITE_PHOTO_LIMITS = { photos: 30, replyPhotos: 10, bytes: 20 * 1024 * 1024, perMinute: 60, note: 2000, zipFiles: 1000, zipBytes: 1024 * 1024 * 1024, reportDays: 93 };
const REMIND_AGAIN_MIN = 30;

export async function ensureSitePhotoSchema(dbPool: any) {
  if (!dbPool) return;
  const run = async (sql: string) => {
    try {
      await dbPool.query(sql);
    } catch (err: any) {
      if (err.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Project photos: " + err.message);
    }
  };
  for (const c of ["can_send_site_photos", "can_view_site_photos", "can_manage_site_photos"]) await run(`ALTER TABLE users ADD COLUMN ${c} TINYINT(1) NOT NULL DEFAULT 0`);
  // Only projects that were changed have a row; the others need photos every working day.
  await run(`CREATE TABLE IF NOT EXISTS site_photo_projects (
    project_id INT NOT NULL PRIMARY KEY,
    daily TINYINT(1) NOT NULL DEFAULT 1,
    updated_by INT NULL,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
  )`);
  await run(`CREATE TABLE IF NOT EXISTS site_photo_posts (
    id INT AUTO_INCREMENT PRIMARY KEY,
    group_id INT NOT NULL,
    project_id INT NOT NULL,
    sender_id INT NULL,
    sent_on DATE NOT NULL,
    note TEXT NULL,
    status VARCHAR(10) NOT NULL DEFAULT 'new',
    handled_by INT NULL,
    handled_at DATETIME NULL,
    moved_from INT NULL,
    moved_by INT NULL,
    client_id VARCHAR(64) NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uniq_site_photo_client (sender_id, client_id),
    INDEX idx_site_photo_day (group_id, sent_on),
    INDEX idx_site_photo_project (project_id, sent_on),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (handled_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (moved_by) REFERENCES users(id) ON DELETE SET NULL
  )`);
  // post_id is empty while the photo is up but its post is not sent yet.
  await run(`CREATE TABLE IF NOT EXISTS site_photo_files (
    id INT AUTO_INCREMENT PRIMARY KEY,
    post_id INT NULL,
    uploaded_by INT NULL,
    position INT NOT NULL DEFAULT 0,
    file_path VARCHAR(255) NOT NULL,
    thumb_path VARCHAR(255) NULL,
    mimetype VARCHAR(60) NOT NULL,
    bytes INT NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_site_photo_file_post (post_id, position),
    FOREIGN KEY (post_id) REFERENCES site_photo_posts(id) ON DELETE CASCADE,
    FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL
  )`);
  await run(`CREATE TABLE IF NOT EXISTS site_photo_replies (
    id INT AUTO_INCREMENT PRIMARY KEY,
    post_id INT NOT NULL,
    user_id INT NULL,
    body TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_site_photo_reply_post (post_id),
    FOREIGN KEY (post_id) REFERENCES site_photo_posts(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
  )`);
  // A photo in the team's reply has reply_id and no post_id, so the day's photos (counts, report, zip) are without it.
  await run("ALTER TABLE site_photo_files ADD COLUMN reply_id INT NULL, ADD CONSTRAINT fk_site_photo_file_reply FOREIGN KEY (reply_id) REFERENCES site_photo_replies(id) ON DELETE CASCADE");
  await run("ALTER TABLE site_photo_replies ADD COLUMN client_id VARCHAR(64) NULL, ADD UNIQUE KEY uniq_site_reply_client (user_id, client_id)");
  await run(`CREATE TABLE IF NOT EXISTS site_photo_reminders (
    id INT AUTO_INCREMENT PRIMARY KEY,
    project_id INT NOT NULL,
    remind_on DATE NOT NULL,
    user_id INT NULL,
    sent_by INT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_site_photo_remind (project_id, remind_on),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (sent_by) REFERENCES users(id) ON DELETE SET NULL
  )`);
  // The delete log. Names are written out: the log stays readable when an account or project is gone.
  await run(`CREATE TABLE IF NOT EXISTS site_photo_deletions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    group_id INT NOT NULL,
    kind VARCHAR(12) NOT NULL,
    project_id INT NULL,
    project_name VARCHAR(255) NULL,
    owner_id INT NULL,
    owner_name VARCHAR(255) NULL,
    sent_at TIMESTAMP NULL,
    body TEXT NULL,
    replies MEDIUMTEXT NULL,
    deleted_by INT NULL,
    deleted_by_name VARCHAR(255) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_site_photo_deleted (group_id, id),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL,
    FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (deleted_by) REFERENCES users(id) ON DELETE SET NULL
  )`);
  // A deleted photo has deletion_id and no post_id / reply_id. picture_of = the workspace whose Project Photos picture it is.
  await run("ALTER TABLE site_photo_files ADD COLUMN deletion_id INT NULL, ADD CONSTRAINT fk_site_photo_file_deletion FOREIGN KEY (deletion_id) REFERENCES site_photo_deletions(id) ON DELETE CASCADE");
  await run("ALTER TABLE site_photo_files ADD COLUMN picture_of INT NULL, ADD UNIQUE KEY uniq_site_photo_picture (picture_of)");
  // How far each account has looked: the green count in the chat list.
  await run(`CREATE TABLE IF NOT EXISTS site_photo_seen (
    user_id INT NOT NULL PRIMARY KEY,
    post_id INT NOT NULL DEFAULT 0,
    reply_id INT NOT NULL DEFAULT 0,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`);
}

// ---- dates (plain "YYYY-MM-DD") ----
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: string, n: number) => iso(new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86400000));
const isDate = (d: any): d is string => typeof d === "string" && /^20\d\d-\d\d-\d\d$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && iso(new Date(`${d}T00:00:00Z`)) === d;
const todayDhaka = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date());
const datesBetween = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};
const marks = (n: number) => Array(n).fill("?").join(",");
const first = (name: any) => String(name || "").trim().split(/\s+/)[0] || "Someone";
// Names inside the ZIP: letters of any language, digits, - and _.
const slug = (s: any, max: number) => String(s || "").normalize("NFC").replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, max);

/** What the file really is, by its first bytes (never the name or header it came with). */
export function photoType(b: Buffer): string | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length > 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

/** Whose photos these usually are: the one who sent on the most days, the latest one when it is a tie. */
export function usualSender(rows: { sender_id: any; days: any; last: any }[]): number | null {
  const best = [...rows].filter((r) => r.sender_id).sort((a, b) => Number(b.days) - Number(a.days) || String(b.last).localeCompare(String(a.last)))[0];
  return best ? Number(best.sender_id) : null;
}

export function registerSitePhotoRoutes(app: Express, io: any, deps: { authenticateToken: any; queryDB: Query; withTransaction: (fn: (q: Query) => Promise<void>) => Promise<void> }) {
  const { authenticateToken, queryDB: raw, withTransaction } = deps;
  // The workspace is always written in the query (group_id), so the company scope is not added on top.
  const q: Query = (sql, params) => raw("/*unscoped*/ " + sql, params).then((r: any) => r || []);
  const one = async (sql: string, params: any[]) => (await q(sql, params))[0];

  // Who is asking, fresh from the database each time: a tick taken away works at once.
  type Need = "any" | "send" | "team" | "manage";
  const allow = (need: Need) => async (req: any, res: any, next: any) => {
    try {
      const u = await one("SELECT id, name, role, group_id, can_use_chat, can_send_site_photos, can_view_site_photos, can_manage_site_photos FROM users WHERE id = ?", [req.user.id]);
      const sup = u?.role === "superadmin";
      const chat = !!u && (sup || Number(u.can_use_chat ?? 1) !== 0);
      const manage = chat && (sup || !!Number(u.can_manage_site_photos));
      const team = manage || (chat && !!Number(u.can_view_site_photos));
      const send = chat && (sup || !!Number(u.can_send_site_photos));
      if (!{ any: team || send, send, team, manage }[need]) return res.status(403).json({ error: "Project Photos is not turned on for your account.", code: "SITE_PHOTOS_NOT_ALLOWED" });
      req.sp = { me: Number(u.id), name: u.name, group: Number(u.group_id) || 1, send, team, manage };
      next();
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };
  const may = (need: Need) => [authenticateToken, allow(need)];
  const wrap = (fn: (req: any, res: any) => Promise<any>) => async (req: any, res: any) => {
    try {
      await fn(req, res);
    } catch (err: any) {
      if (res.headersSent) res.destroy();
      else res.status(err.statusCode || 500).json({ error: err.message });
    }
  };

  // ---- people and projects ----
  const TEAM = "(u.role = 'superadmin' OR u.can_view_site_photos = 1 OR u.can_manage_site_photos = 1)";
  const LIVE = "u.group_id = ? AND COALESCE(u.is_blocked, 0) = 0 AND COALESCE(u.is_onboarding, 0) = 0 AND (u.role = 'superadmin' OR COALESCE(u.can_use_chat, 1) <> 0)";
  // Told about new photos: the ticked people. A Superadmin sees the inbox too, but is only told when ticked.
  const teamIds = async (group: number, all = false): Promise<number[]> =>
    (await q(`SELECT u.id FROM users u WHERE ${LIVE} AND ${all ? TEAM : "(u.can_view_site_photos = 1 OR u.can_manage_site_photos = 1)"}`, [group])).map((r: any) => Number(r.id));
  const PROJECTS = `SELECT p.id, p.project_name AS name, COALESCE(NULLIF(p.address, ''), p.location_label, '') AS place, COALESCE(sp.daily, 1) AS daily, p.is_archived, DATE(p.created_at) AS since
      FROM projects p LEFT JOIN companies c ON c.id = p.company_id LEFT JOIN site_photo_projects sp ON sp.project_id = p.id
     WHERE COALESCE(c.group_id, 1) = ?`;
  const projectOf = (group: number, id: any) => one(`${PROJECTS} AND p.id = ?`, [group, Number(id) || 0]);
  const projectOut = (p: any) => ({ id: Number(p.id), name: p.name, place: p.place || "", daily: !!Number(p.daily) });
  const people = async (ids: any[]) => {
    const list = [...new Set(ids.map(Number).filter(Boolean))];
    const m = new Map<number, string>();
    if (list.length) for (const r of await q(`SELECT id, name FROM users WHERE id IN (${marks(list.length)})`, list)) m.set(Number(r.id), r.name);
    return m;
  };

  // Days nobody has to send on: the Project-site calendar (Holidays); Friday while that calendar is empty.
  const offDays = async (from: string, to: string): Promise<Map<string, string>> => {
    const map = await getHolidayMap(raw, addDays(from, -14), addDays(to, 14), "project_site");
    const out = new Map<string, string>();
    for (const d of datesBetween(from, to)) {
      const h = map.get(d);
      if (h) out.set(d, h.title || (h.day_type === "weekend" ? "Weekend" : "Holiday"));
      else if (!map.size && new Date(`${d}T00:00:00Z`).getUTCDay() === 5) out.set(d, "Friday");
    }
    return out;
  };

  // Nothing is "missing" from before the workspace began to use this.
  const startOf = async (group: number) => String((await one("SELECT MIN(sent_on) AS d FROM site_photo_posts WHERE group_id = ?", [group]))?.d || todayDhaka()).slice(0, 10);

  // ---- a post as the screens show it ----
  const POST = "SELECT o.id, o.project_id, o.sender_id, o.sent_on, o.note, o.status, o.handled_by, o.created_at, p.project_name FROM site_photo_posts o JOIN projects p ON p.id = o.project_id";
  const full = async (rows: any[]) => {
    if (!rows.length) return [];
    const ids = rows.map((r) => Number(r.id));
    const files = await q(`SELECT id, post_id FROM site_photo_files WHERE post_id IN (${marks(ids.length)}) ORDER BY post_id, position, id`, ids);
    const replies = await q(`SELECT id, post_id, user_id, body, created_at FROM site_photo_replies WHERE post_id IN (${marks(ids.length)}) ORDER BY id`, ids);
    const inReplies = replies.length ? await q(`SELECT id, reply_id FROM site_photo_files WHERE reply_id IN (${marks(replies.length)}) ORDER BY reply_id, position, id`, replies.map((r: any) => r.id)) : [];
    const who = await people([...rows.flatMap((r) => [r.sender_id, r.handled_by]), ...replies.map((r: any) => r.user_id)]);
    const nameOf = (id: any) => (id ? who.get(Number(id)) || "" : "") || "Former account";
    return rows.map((r) => ({
      id: Number(r.id),
      project_id: Number(r.project_id),
      project_name: r.project_name,
      date: String(r.sent_on).slice(0, 10),
      sender_id: r.sender_id ? Number(r.sender_id) : null,
      sender_name: nameOf(r.sender_id),
      note: r.note || "",
      status: r.status,
      handled_by: r.handled_by ? Number(r.handled_by) : null,
      handler: r.handled_by ? first(nameOf(r.handled_by)) : "",
      created_at: r.created_at,
      photos: files.filter((f: any) => Number(f.post_id) === Number(r.id)).map((f: any) => Number(f.id)),
      replies: replies.filter((x: any) => Number(x.post_id) === Number(r.id)).map((x: any) => ({ id: Number(x.id), user_id: x.user_id ? Number(x.user_id) : null, name: nameOf(x.user_id), body: x.body, created_at: x.created_at, photos: inReplies.filter((f: any) => Number(f.reply_id) === Number(x.id)).map((f: any) => Number(f.id)) }))
    }));
  };
  // The post, if this account may see it.
  const postFor = async (sp: any, id: any) => {
    const r = await one(`${POST} WHERE o.id = ? AND o.group_id = ?`, [Number(id) || 0, sp.group]);
    return r && (sp.team || Number(r.sender_id) === sp.me) ? r : null;
  };

  const changed = (ids: number[], info: any = {}) => {
    for (const id of new Set(ids)) io?.to(`user:${id}`).emit("site_photos_changed", info);
  };
  const push = (ids: number[], title: string, body: string, projectId: number) => {
    if (ids.length) void sendPushToUserIds(raw, ids, title, body, { type: "site_photos", relatedType: "site_photos", relatedId: String(projectId) }).catch(() => {});
  };

  const replyWords = (body: any, n: any) => String(body || "").replace(/\s+/g, " ").trim() || `${Number(n)} photo${Number(n) === 1 ? "" : "s"}`;

  // ---- the row in the chat list ----
  const mark = async (sp: any) => {
    const m = await one("SELECT (SELECT COALESCE(MAX(id), 0) FROM site_photo_posts) AS p, (SELECT COALESCE(MAX(id), 0) FROM site_photo_replies) AS r", []);
    await q("INSERT INTO site_photo_seen (user_id, post_id, reply_id) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE post_id = VALUES(post_id), reply_id = VALUES(reply_id)", [sp.me, Number(m.p), Number(m.r)]);
  };
  app.get("/api/site-photos/me", ...may("any"), wrap(async (req, res) => {
    const sp = req.sp;
    let seen = await one("SELECT post_id, reply_id FROM site_photo_seen WHERE user_id = ?", [sp.me]);
    // Somebody new starts with nothing unread, not with everything ever sent.
    if (!seen) {
      await mark(sp);
      seen = await one("SELECT post_id, reply_id FROM site_photo_seen WHERE user_id = ?", [sp.me]);
    }
    const own = sp.team ? "" : " AND o.sender_id = ?";
    const mine = sp.team ? [] : [sp.me];
    const posts = sp.team ? Number((await one("SELECT COUNT(*) AS n FROM site_photo_posts WHERE group_id = ? AND id > ? AND NOT (sender_id <=> ?)", [sp.group, seen.post_id, sp.me])).n) : 0;
    const replies = Number((await one(`SELECT COUNT(*) AS n FROM site_photo_replies r JOIN site_photo_posts o ON o.id = r.post_id WHERE o.group_id = ? AND r.id > ? AND NOT (r.user_id <=> ?)${own}`, [sp.group, seen.reply_id, sp.me, ...mine])).n);
    const post = await one(
      `SELECT o.sender_id, o.created_at, p.project_name, (SELECT COUNT(*) FROM site_photo_files f WHERE f.post_id = o.id) AS n FROM site_photo_posts o JOIN projects p ON p.id = o.project_id WHERE o.group_id = ?${own} ORDER BY o.id DESC LIMIT 1`,
      [sp.group, ...mine]
    );
    const reply = await one(`SELECT r.user_id, r.created_at, r.body, (SELECT COUNT(*) FROM site_photo_files f WHERE f.reply_id = r.id) AS n FROM site_photo_replies r JOIN site_photo_posts o ON o.id = r.post_id WHERE o.group_id = ?${own} ORDER BY r.id DESC LIMIT 1`, [sp.group, ...mine]);
    const who = await people([post?.sender_id, reply?.user_id]);
    const by = (id: any) => (Number(id) === sp.me ? "You" : first(who.get(Number(id))));
    const useReply = reply && (!post || String(reply.created_at) >= String(post.created_at));
    const last = useReply
      ? { text: `${by(reply.user_id)}: ${replyWords(reply.body, reply.n).slice(0, 120)}`, at: reply.created_at }
      : post ? { text: `${by(post.sender_id)}: ${post.project_name} · ${Number(post.n)} photo${Number(post.n) === 1 ? "" : "s"}`, at: post.created_at } : null;
    const pic = await one("SELECT id FROM site_photo_files WHERE picture_of = ?", [sp.group]);
    res.json({ send: sp.send, team: sp.team, manage: sp.manage, unread: posts + replies, last, picture: pic ? Number(pic.id) : null });
  }));
  app.post("/api/site-photos/seen", ...may("any"), wrap(async (req, res) => {
    await mark(req.sp);
    changed([req.sp.me], { seen: true });
    res.json({ success: true });
  }));

  // The picker: their own project first (the last one they sent for, then their check-in projects), then all.
  app.get("/api/site-photos/projects", ...may("any"), wrap(async (req, res) => {
    const sp = req.sp;
    const rows = (await q(`${PROJECTS} ORDER BY p.project_name`, [sp.group])).filter((p: any) => !Number(p.is_archived));
    const last = await q("SELECT project_id, MAX(sent_on) AS at, MAX(id) AS i FROM site_photo_posts WHERE sender_id = ? GROUP BY project_id ORDER BY i DESC LIMIT 5", [sp.me]);
    const today = todayDhaka();
    const checkIn = await q("SELECT project_id FROM user_attendance_projects WHERE user_id = ? AND (valid_from IS NULL OR valid_from <= ?) AND (valid_to IS NULL OR valid_to >= ?)", [sp.me, today, today]).catch(() => []);
    const mine = [...new Set<number>([...last.map((r: any) => Number(r.project_id)), ...checkIn.map((r: any) => Number(r.project_id))])].filter((id) => rows.some((p: any) => Number(p.id) === id)).slice(0, 6);
    res.json({ projects: rows.map(projectOut), mine, last: Object.fromEntries(last.map((r: any) => [Number(r.project_id), String(r.at).slice(0, 10)])) });
  }));

  // ---- sending ----
  // Each photo goes up on its own first (a dropped connection loses one photo, not all); the post then names them.
  const recent = new Map<number, number[]>();
  const tooFast = (id: number) => {
    const now = Date.now();
    const l = (recent.get(id) || []).filter((t) => now - t < 60_000);
    l.push(now);
    recent.set(id, l);
    return l.length > SITE_PHOTO_LIMITS.perMinute;
  };
  app.post("/api/site-photos/files", ...may("any"), wrap(async (req, res) => {
    const refuse = (status: number, error: string) => {
      res.setHeader("Connection", "close");
      res.status(status).json({ error });
      req.resume();
    };
    if (Number(req.headers["content-length"] || 0) > SITE_PHOTO_LIMITS.bytes) return refuse(413, "A photo can be up to 20 MB.");
    if (tooFast(req.sp.me)) return refuse(429, "That is a lot of photos at once. Wait a minute, then send the rest.");
    let up: { path: string; size: number } | null = null;
    try {
      up = await streamToChatTemp(req, SITE_PHOTO_LIMITS.bytes);
      const fd = await fs.promises.open(up.path, "r");
      const head = Buffer.alloc(16);
      try {
        await fd.read(head, 0, 16, 0);
      } finally {
        await fd.close();
      }
      const type = photoType(head);
      if (!type) return res.status(400).json({ error: "Only photos (JPEG, PNG, WebP) can be sent here." });
      const file = await adoptChatTempFile(up.path, type, `photo.${type.split("/")[1].replace("jpeg", "jpg")}`, "image");
      const r: any = await q("INSERT INTO site_photo_files (uploaded_by, file_path, mimetype, bytes) VALUES (?, ?, ?, ?)", [req.sp.me, file, type, up.size]);
      res.json({ id: Number(r.insertId) });
    } catch (err: any) {
      if (res.headersSent) return;
      if (err instanceof UploadTooBig) return refuse(413, "A photo can be up to 20 MB.");
      res.status(400).json({ error: "The upload was cut off. Try again." });
    } finally {
      if (up) fs.promises.unlink(up.path).catch(() => {});
    }
  }));
  app.post("/api/site-photos/files/:id/thumb", ...may("any"), express.raw({ type: ["image/jpeg"], limit: "300kb" }), wrap(async (req, res) => {
    const buf: Buffer | null = Buffer.isBuffer(req.body) ? req.body : null;
    if (!buf || photoType(buf) !== "image/jpeg") return res.status(400).json({ error: "Send a JPEG." });
    const f = await one("SELECT thumb_path FROM site_photo_files WHERE id = ? AND uploaded_by = ?", [Number(req.params.id), req.sp.me]);
    if (!f) return res.status(404).json({ error: "Photo not found." });
    if (!f.thumb_path) await q("UPDATE site_photo_files SET thumb_path = ? WHERE id = ?", [await saveChatFile(buf, "image/jpeg", "thumb.jpg", "image"), Number(req.params.id)]);
    res.json({ success: true });
  }));
  app.get("/api/site-photos/files/:id", ...may("any"), wrap(async (req, res) => {
    const f = await one("SELECT f.*, COALESCE(o.group_id, d.group_id, f.picture_of) AS group_id, o.id AS in_post, o.sender_id FROM site_photo_files f LEFT JOIN site_photo_replies r ON r.id = f.reply_id LEFT JOIN site_photo_posts o ON o.id = COALESCE(f.post_id, r.post_id) LEFT JOIN site_photo_deletions d ON d.id = f.deletion_id WHERE f.id = ?", [Number(req.params.id) || 0]);
    // A deleted photo: from the delete log only. The inbox's own picture: everybody here.
    const mayOpen = f && (f.deletion_id ? req.sp.manage : f.in_post ? req.sp.team || Number(f.sender_id) === req.sp.me : !!f.picture_of);
    if (!mayOpen || Number(f.group_id) !== req.sp.group) return res.status(404).json({ error: "Photo not found." });
    const small = req.query?.thumb === "1" ? resolveChatPath(f.thumb_path) : null;
    const file = small && fs.existsSync(small) ? small : resolveChatPath(f.file_path);
    if (!file || !fs.existsSync(file)) return res.status(404).json({ error: "The file is missing on the server." });
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", file === small ? "image/jpeg" : f.mimetype);
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.sendFile(file, { dotfiles: "deny", cacheControl: false, lastModified: false });
  }));

  app.post("/api/site-photos/posts", ...may("send"), wrap(async (req, res) => {
    const sp = req.sp;
    const clientId = String(req.body?.client_id || "").slice(0, 64) || null;
    // Sent again after a lost answer: the same post, not a second one.
    const had = clientId && (await one(`${POST} WHERE o.sender_id = ? AND o.client_id = ?`, [sp.me, clientId]));
    if (had) return res.json((await full([had]))[0]);
    const note = String(req.body?.note || "").trim();
    if (note.length > SITE_PHOTO_LIMITS.note) return res.status(400).json({ error: "The caption is too long." });
    const project = await projectOf(sp.group, req.body?.project_id);
    if (!project || Number(project.is_archived)) return res.status(400).json({ error: "Choose the project." });
    const ids: number[] = [...new Set<number>((Array.isArray(req.body?.file_ids) ? req.body.file_ids : []).map(Number).filter((n: number) => n > 0))];
    if (!ids.length) return res.status(400).json({ error: "Add at least one photo." });
    if (ids.length > SITE_PHOTO_LIMITS.photos) return res.status(400).json({ error: `Up to ${SITE_PHOTO_LIMITS.photos} photos at a time.` });
    const mine = await q(`SELECT id FROM site_photo_files WHERE uploaded_by = ? AND post_id IS NULL AND reply_id IS NULL AND deletion_id IS NULL AND picture_of IS NULL AND id IN (${marks(ids.length)})`, [sp.me, ...ids]);
    if (mine.length !== ids.length) return res.status(400).json({ error: "Some photos did not go up. Send them again." });
    const day = todayDhaka();
    let r: any;
    try {
      r = await q("INSERT INTO site_photo_posts (group_id, project_id, sender_id, sent_on, note, client_id) VALUES (?, ?, ?, ?, ?, ?)", [sp.group, project.id, sp.me, day, note || null, clientId]);
    } catch (err: any) {
      const twin = clientId && (await one(`${POST} WHERE o.sender_id = ? AND o.client_id = ?`, [sp.me, clientId]));
      if (!twin) throw err;
      return res.json((await full([twin]))[0]);
    }
    const id = Number(r.insertId);
    for (let i = 0; i < ids.length; i++) await q("UPDATE site_photo_files SET post_id = ?, position = ? WHERE id = ? AND post_id IS NULL AND reply_id IS NULL AND deletion_id IS NULL AND picture_of IS NULL", [id, i, ids[i]]);
    const told = (await teamIds(sp.group)).filter((x) => x !== sp.me);
    changed([...(await teamIds(sp.group, true)), sp.me], { project_id: Number(project.id), date: day });
    push(told, `Project Photos · ${project.name}`, `${sp.name}: ${ids.length} photo${ids.length === 1 ? "" : "s"}${note ? ` · ${note.slice(0, 120)}` : ""}`, Number(project.id));
    res.json((await full([await one(`${POST} WHERE o.id = ?`, [id])]))[0]);
  }));

  // What I sent, newest first.
  app.get("/api/site-photos/mine", ...may("send"), wrap(async (req, res) => {
    const before = Number(req.query.before) || 0;
    const rows = await q(`${POST} WHERE o.sender_id = ? AND o.group_id = ?${before ? " AND o.id < ?" : ""} ORDER BY o.id DESC LIMIT 21`, [req.sp.me, req.sp.group, ...(before ? [before] : [])]);
    res.json({ posts: await full(rows.slice(0, 20)), more: rows.length > 20 });
  }));

  // ---- deleting: whoever sees it may, and the delete log keeps it ----
  const nope = (statusCode: number, error: string) => Object.assign(new Error(error), { statusCode });
  type Gone = { kind: "post" | "photo" | "text" | "reply" | "reply_text" | "picture"; owner?: any; sent_at?: any; body?: string | null; replies?: any[] };
  const log = async (t: Query, sp: any, o: any, g: Gone): Promise<number> => {
    const owner = g.owner ? (await t("SELECT name FROM users WHERE id = ?", [g.owner]))[0]?.name || null : null;
    const r: any = await t("INSERT INTO site_photo_deletions (group_id, kind, project_id, project_name, owner_id, owner_name, sent_at, body, replies, deleted_by, deleted_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
      sp.group, g.kind, o?.project_id || null, o?.project_name || null, g.owner || null, owner, g.sent_at || null, g.body || null, g.replies?.length ? JSON.stringify(g.replies) : null, sp.me, sp.name
    ]);
    return Number(r.insertId);
  };
  // `work` runs with the post locked: two people deleting at once leave one line each for what each really removed.
  const deleting = async (sp: any, postId: any, work: (t: Query, o: any) => Promise<void>) => {
    let post: any = null;
    await withTransaction(async (t) => {
      const [locked] = await t("SELECT id FROM site_photo_posts WHERE id = ? AND group_id = ? FOR UPDATE", [Number(postId) || 0, sp.group]);
      const [o] = locked ? await t(`${POST} WHERE o.id = ?`, [locked.id]) : [];
      if (!o || !(sp.team || Number(o.sender_id) === sp.me)) throw nope(404, "This is no longer there.");
      await work(t, o);
      post = o;
    });
    changed([...(await teamIds(sp.group, true)), ...(post.sender_id ? [Number(post.sender_id)] : [])], { project_id: Number(post.project_id) });
  };
  const intoLog = (t: Query, deletion: number, where: string, id: any) => t(`UPDATE site_photo_files SET deletion_id = ?, post_id = NULL, reply_id = NULL WHERE ${where}`, [deletion, id]);
  const dropReply = async (t: Query, sp: any, o: any, r: any) => {
    await intoLog(t, await log(t, sp, o, { kind: "reply", owner: r.user_id, sent_at: r.created_at, body: r.body }), "reply_id = ?", r.id);
    await t("DELETE FROM site_photo_replies WHERE id = ?", [r.id]);
  };

  // The whole post: its photos, caption and replies.
  app.delete("/api/site-photos/posts/:id", ...may("any"), wrap(async (req, res) => {
    await deleting(req.sp, req.params.id, async (t, o) => {
      const replies = await t("SELECT r.id, r.body, r.created_at, u.name, (SELECT COUNT(*) FROM site_photo_files f WHERE f.reply_id = r.id) AS photos FROM site_photo_replies r LEFT JOIN users u ON u.id = r.user_id WHERE r.post_id = ? ORDER BY r.id", [o.id]);
      const d = await log(t, req.sp, o, { kind: "post", owner: o.sender_id, sent_at: o.created_at, body: o.note, replies: replies.map((r: any) => ({ name: r.name || "Former account", body: r.body, at: r.created_at, photos: Number(r.photos) })) });
      await intoLog(t, d, "post_id = ?", o.id);
      await intoLog(t, d, "reply_id IN (SELECT id FROM site_photo_replies WHERE post_id = ?)", o.id);
      await t("DELETE FROM site_photo_posts WHERE id = ?", [o.id]);
    });
    res.json({ success: true });
  }));
  // Only the caption.
  app.delete("/api/site-photos/posts/:id/note", ...may("any"), wrap(async (req, res) => {
    await deleting(req.sp, req.params.id, async (t, o) => {
      if (!o.note) throw nope(404, "This is no longer there.");
      await log(t, req.sp, o, { kind: "text", owner: o.sender_id, sent_at: o.created_at, body: o.note });
      await t("UPDATE site_photo_posts SET note = NULL WHERE id = ?", [o.id]);
    });
    res.json({ success: true });
  }));
  // One photo, of the post or of a reply.
  app.delete("/api/site-photos/files/:id", ...may("any"), wrap(async (req, res) => {
    const id = Number(req.params.id) || 0;
    const at = await one("SELECT COALESCE(f.post_id, r.post_id) AS post_id FROM site_photo_files f LEFT JOIN site_photo_replies r ON r.id = f.reply_id WHERE f.id = ?", [id]);
    await deleting(req.sp, at?.post_id, async (t, o) => {
      const [f] = await t("SELECT post_id, reply_id FROM site_photo_files WHERE id = ?", [id]);
      if (f?.post_id) {
        if (Number((await t("SELECT COUNT(*) AS n FROM site_photo_files WHERE post_id = ?", [o.id]))[0].n) < 2) throw nope(409, "This is the only photo left here. Delete the whole post instead.");
        await intoLog(t, await log(t, req.sp, o, { kind: "photo", owner: o.sender_id, sent_at: o.created_at }), "id = ?", id);
      } else if (f?.reply_id) {
        const [r] = await t("SELECT * FROM site_photo_replies WHERE id = ?", [f.reply_id]);
        const n = Number((await t("SELECT COUNT(*) AS n FROM site_photo_files WHERE reply_id = ?", [r.id]))[0].n);
        if (n < 2 && !r.body) await dropReply(t, req.sp, o, r);
        else await intoLog(t, await log(t, req.sp, o, { kind: "photo", owner: r.user_id, sent_at: r.created_at }), "id = ?", id);
      } else throw nope(404, "This is no longer there.");
    });
    res.json({ success: true });
  }));
  // A reply; with ?text=1 only its words, when it has photos too.
  app.delete("/api/site-photos/replies/:id", ...may("any"), wrap(async (req, res) => {
    const at = await one("SELECT post_id FROM site_photo_replies WHERE id = ?", [Number(req.params.id) || 0]);
    await deleting(req.sp, at?.post_id, async (t, o) => {
      const [r] = await t("SELECT r.*, (SELECT COUNT(*) FROM site_photo_files f WHERE f.reply_id = r.id) AS photos FROM site_photo_replies r WHERE r.id = ?", [Number(req.params.id)]);
      if (!r || (req.query.text === "1" && !r.body)) throw nope(404, "This is no longer there.");
      if (req.query.text !== "1" || !Number(r.photos)) return dropReply(t, req.sp, o, r);
      await log(t, req.sp, o, { kind: "reply_text", owner: r.user_id, sent_at: r.created_at, body: r.body });
      await t("UPDATE site_photo_replies SET body = '' WHERE id = ?", [r.id]);
    });
    res.json({ success: true });
  }));
  app.get("/api/site-photos/deletions", ...may("manage"), wrap(async (req, res) => {
    const before = Number(req.query.before) || 0;
    const rows = await q(`SELECT * FROM site_photo_deletions WHERE group_id = ?${before ? " AND id < ?" : ""} ORDER BY id DESC LIMIT 31`, [req.sp.group, ...(before ? [before] : [])]);
    const list = rows.slice(0, 30);
    const files = list.length ? await q(`SELECT id, deletion_id FROM site_photo_files WHERE deletion_id IN (${marks(list.length)}) ORDER BY reply_id, position, id`, list.map((d: any) => d.id)) : [];
    const replies = (s: any) => {
      try {
        return s ? JSON.parse(s) : [];
      } catch {
        return [];
      }
    };
    res.json({
      more: rows.length > 30,
      rows: list.map((d: any) => ({ id: Number(d.id), kind: d.kind, project: d.project_name || "", owner: d.owner_name || "", sent_at: d.sent_at, body: d.body || "", replies: replies(d.replies), by: d.deleted_by_name, at: d.created_at, photos: files.filter((f: any) => Number(f.deletion_id) === Number(d.id)).map((f: any) => Number(f.id)) }))
    });
  }));

  // ---- the round picture of the inbox: one per workspace, anybody here may change it ----
  const everybody = async (group: number): Promise<number[]> => (await q(`SELECT u.id FROM users u WHERE ${LIVE} AND (${TEAM} OR u.can_send_site_photos = 1)`, [group])).map((r: any) => Number(r.id));
  const setPicture = async (sp: any, fileId: number | null) => {
    await withTransaction(async (t) => {
      const [old] = await t("SELECT id, uploaded_by, created_at FROM site_photo_files WHERE picture_of = ? FOR UPDATE", [sp.group]);
      if (!old && !fileId) throw nope(404, "This is no longer there.");
      if (old) await t("UPDATE site_photo_files SET picture_of = NULL, deletion_id = ? WHERE id = ?", [await log(t, sp, null, { kind: "picture", owner: old.uploaded_by, sent_at: old.created_at }), old.id]);
      if (fileId) {
        const r: any = await t("UPDATE site_photo_files SET picture_of = ? WHERE id = ? AND uploaded_by = ? AND post_id IS NULL AND reply_id IS NULL AND deletion_id IS NULL AND picture_of IS NULL", [sp.group, fileId, sp.me]);
        if (!r.affectedRows) throw nope(400, "The picture did not go up. Try again.");
      }
    });
    changed(await everybody(sp.group), { picture: true });
  };
  app.put("/api/site-photos/picture", ...may("any"), wrap(async (req, res) => {
    const id = Number(req.body?.file_id) || 0;
    if (!id) return res.status(400).json({ error: "Choose a picture." });
    await setPicture(req.sp, id);
    res.json({ success: true });
  }));
  app.delete("/api/site-photos/picture", ...may("any"), wrap(async (req, res) => {
    await setPicture(req.sp, null);
    res.json({ success: true });
  }));

  app.post("/api/site-photos/posts/:id/replies", ...may("any"), wrap(async (req, res) => {
    const sp = req.sp;
    const text = String(req.body?.text || "").trim();
    const ids: number[] = [...new Set<number>((Array.isArray(req.body?.file_ids) ? req.body.file_ids : []).map(Number).filter((n: number) => n > 0))];
    if (!text && !ids.length) return res.status(400).json({ error: "Write something first." });
    if (text.length > SITE_PHOTO_LIMITS.note) return res.status(400).json({ error: "The message is too long." });
    const o = await postFor(sp, req.params.id);
    if (!o) return res.status(404).json({ error: "These photos were not found." });
    // Photos in a reply are the team's; a sender's own photos are a post (the day's photos).
    if (ids.length && !sp.team) return res.status(403).json({ error: "Send photos as a new post." });
    if (ids.length > SITE_PHOTO_LIMITS.replyPhotos) return res.status(400).json({ error: `Up to ${SITE_PHOTO_LIMITS.replyPhotos} photos in a reply.` });
    const clientId = String(req.body?.client_id || "").slice(0, 64) || null;
    // Sent again after a lost answer: the reply is there already.
    const had = () => (clientId ? one("SELECT id FROM site_photo_replies WHERE user_id = ? AND client_id = ? AND post_id = ?", [sp.me, clientId, o.id]) : null);
    if (await had()) return res.json((await full([o]))[0]);
    if (ids.length && (await q(`SELECT id FROM site_photo_files WHERE uploaded_by = ? AND post_id IS NULL AND reply_id IS NULL AND deletion_id IS NULL AND picture_of IS NULL AND id IN (${marks(ids.length)})`, [sp.me, ...ids])).length !== ids.length)
      return res.status(400).json({ error: "Some photos did not go up. Send them again." });
    let r: any;
    try {
      r = await q("INSERT INTO site_photo_replies (post_id, user_id, body, client_id) VALUES (?, ?, ?, ?)", [o.id, sp.me, text, clientId]);
    } catch (err: any) {
      if (!(await had())) throw err;
      return res.json((await full([o]))[0]);
    }
    for (let i = 0; i < ids.length; i++) await q("UPDATE site_photo_files SET reply_id = ?, position = ? WHERE id = ? AND post_id IS NULL AND reply_id IS NULL AND deletion_id IS NULL AND picture_of IS NULL", [Number(r.insertId), i, ids[i]]);
    const bySender = Number(o.sender_id) === sp.me;
    const all = await teamIds(sp.group, true);
    changed([...all, ...(o.sender_id ? [Number(o.sender_id)] : [])], { project_id: Number(o.project_id) });
    // The sender's words go to whoever is on it (nobody yet: the whole team); the team's words go to the sender.
    const to = bySender ? (all.includes(Number(o.handled_by)) ? [Number(o.handled_by)] : await teamIds(sp.group)) : [Number(o.sender_id)];
    push(to.filter((x) => x && x !== sp.me), `Project Photos · ${o.project_name}`, `${sp.name}: ${replyWords(text, ids.length).slice(0, 160)}`, Number(o.project_id));
    res.json((await full([o]))[0]);
  }));

  // ---- the team ----
  app.get("/api/site-photos/day", ...may("team"), wrap(async (req, res) => {
    const sp = req.sp;
    const today = todayDhaka();
    const date = isDate(req.query.date) && req.query.date <= today ? req.query.date : today;
    const off = (await offDays(date, date)).get(date) || null;
    const begun = date === today || date >= (await startOf(sp.group));
    const projects = await q(`${PROJECTS} ORDER BY p.project_name`, [sp.group]);
    const posts = await q(`${POST} WHERE o.group_id = ? AND o.sent_on = ? ORDER BY o.id`, [sp.group, date]);
    const photos = posts.length ? await q(`SELECT id, post_id FROM site_photo_files WHERE post_id IN (${marks(posts.length)}) ORDER BY post_id, position, id`, posts.map((p: any) => p.id)) : [];
    const before = await q(
      "SELECT project_id, sender_id, COUNT(DISTINCT sent_on) AS days, MAX(sent_on) AS last FROM site_photo_posts WHERE group_id = ? AND sent_on < ? AND sent_on >= ? GROUP BY project_id, sender_id",
      [sp.group, date, addDays(date, -45)]
    );
    const lastPost = await q("SELECT o.project_id, o.sender_id, o.created_at FROM site_photo_posts o JOIN (SELECT MAX(id) AS id FROM site_photo_posts WHERE group_id = ? AND sent_on < ? GROUP BY project_id) x ON x.id = o.id", [sp.group, date]);
    const reminded = await q("SELECT project_id, user_id, MAX(created_at) AS at FROM site_photo_reminders WHERE remind_on = ? GROUP BY project_id, user_id", [date]);
    const who = await people([...posts.flatMap((p: any) => [p.sender_id, p.handled_by]), ...before.map((b: any) => b.sender_id), ...lastPost.map((l: any) => l.sender_id), ...reminded.map((r: any) => r.user_id)]);
    const nameOf = (id: any) => (id ? who.get(Number(id)) || "" : "");
    const rows = projects
      .map((p: any) => {
        const own = posts.filter((o: any) => Number(o.project_id) === Number(p.id));
        const usual = usualSender(before.filter((b: any) => Number(b.project_id) === Number(p.id)));
        const last = lastPost.find((l: any) => Number(l.project_id) === Number(p.id));
        const senders = [...new Set<number>(own.map((o: any) => Number(o.sender_id) || 0))];
        const open = own.filter((o: any) => o.status !== "done");
        const lead = open.find((o: any) => o.status === "new") || open[0] || own[own.length - 1];
        const rem = reminded.filter((r: any) => Number(r.project_id) === Number(p.id)).sort((a: any, b: any) => String(b.at).localeCompare(String(a.at)))[0];
        const ids = own.map((o: any) => Number(o.id));
        const pics = photos.filter((f: any) => ids.includes(Number(f.post_id)));
        return {
          ...projectOut(p),
          archived: !!Number(p.is_archived),
          // Not expected before the project was there.
          expected: begun && !off && !Number(p.is_archived) && !!Number(p.daily) && String(p.since || "").slice(0, 10) <= date,
          count: pics.length,
          photos: pics.slice(0, 3).map((f: any) => Number(f.id)),
          senders: senders.map((id) => nameOf(id) || "Former account"),
          at: own.length ? own[own.length - 1].created_at : null,
          instead_of: own.length && usual && !senders.includes(usual) ? nameOf(usual) : "",
          usual: nameOf(usual),
          last: last ? { at: last.created_at, name: nameOf(last.sender_id) } : null,
          status: lead ? lead.status : null,
          handler: lead?.handled_by ? first(nameOf(lead.handled_by)) : "",
          reminded: rem ? { at: rem.at, name: nameOf(rem.user_id) } : null
        };
      })
      .filter((r: any) => r.count || r.expected);
    const got = rows.filter((r: any) => r.count);
    const waiting = rows.filter((r: any) => !r.count);
    // What came first, newest at the top; then the ones still missing.
    got.sort((a: any, b: any) => String(b.at).localeCompare(String(a.at)));
    res.json({ date, today, off, manage: sp.manage, rows: [...got, ...waiting], totals: { projects: rows.length, received: got.length, missing: waiting.length, done: got.filter((r: any) => r.status === "done").length } });
  }));

  // One project, day by day (two weeks at a time).
  app.get("/api/site-photos/project/:id", ...may("team"), wrap(async (req, res) => {
    const sp = req.sp;
    const p = await projectOf(sp.group, req.params.id);
    if (!p) return res.status(404).json({ error: "Project not found." });
    const today = todayDhaka();
    const to = isDate(req.query.to) && req.query.to <= today ? req.query.to : today;
    const from = addDays(to, -13);
    const off = await offDays(from, to);
    const posts = await full(await q(`${POST} WHERE o.project_id = ? AND o.sent_on BETWEEN ? AND ? ORDER BY o.id DESC`, [p.id, from, to]));
    const usualId = usualSender(await q("SELECT sender_id, COUNT(DISTINCT sent_on) AS days, MAX(sent_on) AS last FROM site_photo_posts WHERE project_id = ? AND sent_on >= ? AND sent_on < ? GROUP BY sender_id", [p.id, addDays(to, -45), to]));
    const usual = usualId ? (await people([usualId])).get(usualId) || "" : "";
    const start = await one("SELECT MIN(sent_on) AS d FROM site_photo_posts WHERE project_id = ?", [p.id]);
    const firstDay = start?.d ? String(start.d).slice(0, 10) : null;
    const days = datesBetween(from, to).reverse().map((d) => {
      const own = posts.filter((o) => o.date === d).map((o) => ({ ...o, instead_of: usualId && o.sender_id !== usualId && !posts.some((x) => x.date === d && x.sender_id === usualId) ? usual : "" }));
      return { date: d, off: off.get(d) || null, posts: own, missing: !own.length && !off.has(d) && !!Number(p.daily) && !Number(p.is_archived) && (d === today || (!!firstDay && d >= firstDay)) };
    });
    res.json({ project: projectOut(p), usual, today, from, to, older: !!firstDay && firstDay < from, days: days.filter((d) => d.posts.length || d.missing) });
  }));

  app.put("/api/site-photos/posts/:id/status", ...may("team"), wrap(async (req, res) => {
    const sp = req.sp;
    const status = String(req.body?.status || "");
    if (!["new", "working", "done"].includes(status)) return res.status(400).json({ error: "Unknown status." });
    const o = await postFor(sp, req.params.id);
    if (!o) return res.status(404).json({ error: "These photos were not found." });
    // Two people press "I'll handle it" together: the first one has it.
    const r: any = await q(
      `UPDATE site_photo_posts SET status = ?, handled_by = ?, handled_at = NOW() WHERE id = ?${status === "working" && !req.body?.take_over ? " AND (status <> 'working' OR handled_by <=> ?)" : ""}`,
      [status, status === "new" ? null : sp.me, o.id, ...(status === "working" && !req.body?.take_over ? [sp.me] : [])]
    );
    const now = (await full([await one(`${POST} WHERE o.id = ?`, [o.id])]))[0];
    if (!r.affectedRows) return res.status(409).json({ error: `${now.handler} is already on it.`, post: now });
    changed([...(await teamIds(sp.group, true)), ...(o.sender_id ? [Number(o.sender_id)] : [])], { project_id: Number(o.project_id) });
    res.json(now);
  }));

  // Filed under the wrong project.
  app.put("/api/site-photos/posts/:id/project", ...may("team"), wrap(async (req, res) => {
    const sp = req.sp;
    const o = await postFor(sp, req.params.id);
    const to = await projectOf(sp.group, req.body?.project_id);
    if (!o || !to || Number(to.is_archived)) return res.status(404).json({ error: "Choose the project." });
    if (Number(to.id) !== Number(o.project_id)) {
      await q("UPDATE site_photo_posts SET moved_from = project_id, project_id = ?, moved_by = ? WHERE id = ?", [to.id, sp.me, o.id]);
      changed([...(await teamIds(sp.group, true)), ...(o.sender_id ? [Number(o.sender_id)] : [])], { project_id: Number(to.id) });
    }
    res.json({ success: true, project: projectOut(to) });
  }));

  // Whom to remind: the one who sent last, if they still can; otherwise someone who checks in there and can send.
  const remindWho = async (sp: any, projectId: number) => {
    const CAN = `SELECT u.id, u.name FROM users u WHERE ${LIVE} AND (u.role = 'superadmin' OR u.can_send_site_photos = 1)`;
    const last = await one("SELECT sender_id FROM site_photo_posts WHERE project_id = ? AND sender_id IS NOT NULL ORDER BY id DESC LIMIT 1", [projectId]);
    const u = last && (await one(`${CAN} AND u.id = ?`, [sp.group, last.sender_id]));
    if (u) return u;
    const today = todayDhaka();
    return one(`${CAN} AND u.id IN (SELECT user_id FROM user_attendance_projects WHERE project_id = ? AND (valid_from IS NULL OR valid_from <= ?) AND (valid_to IS NULL OR valid_to >= ?)) ORDER BY u.name LIMIT 1`, [sp.group, projectId, today, today]).catch(() => null);
  };
  app.get("/api/site-photos/remind/:id", ...may("team"), wrap(async (req, res) => {
    const p = await projectOf(req.sp.group, req.params.id);
    if (!p) return res.status(404).json({ error: "Project not found." });
    const u = await remindWho(req.sp, Number(p.id));
    res.json({ person: u ? { id: Number(u.id), name: u.name } : null });
  }));
  app.post("/api/site-photos/remind/:id", ...may("team"), wrap(async (req, res) => {
    const sp = req.sp;
    const p = await projectOf(sp.group, req.params.id);
    if (!p) return res.status(404).json({ error: "Project not found." });
    const today = todayDhaka();
    if (await one("SELECT 1 AS x FROM site_photo_posts WHERE project_id = ? AND sent_on = ? LIMIT 1", [p.id, today])) return res.status(409).json({ error: "Today's photos have just come." });
    const just = await one(`SELECT 1 AS x FROM site_photo_reminders WHERE project_id = ? AND remind_on = ? AND created_at > NOW() - INTERVAL ${REMIND_AGAIN_MIN} MINUTE LIMIT 1`, [p.id, today]);
    if (just) return res.status(429).json({ error: `A reminder has just gone. Try again after ${REMIND_AGAIN_MIN} minutes.` });
    const u = await remindWho(sp, Number(p.id));
    if (!u) return res.status(404).json({ error: "Nobody who can send photos is known for this project yet." });
    await q("INSERT INTO site_photo_reminders (project_id, remind_on, user_id, sent_by) VALUES (?, ?, ?, ?)", [p.id, today, u.id, sp.me]);
    await createAlert(raw, { userId: Number(u.id), type: "site_photos", title: `Project photos needed: ${p.name}`, message: `Today's photos of ${p.name} have not come yet. Please send them in Chat → Project Photos.`, relatedType: "site_photos_remind", relatedId: Number(p.id) });
    changed(await teamIds(sp.group, true), { project_id: Number(p.id) });
    res.json({ success: true, person: { id: Number(u.id), name: u.name } });
  }));

  // All photos of one project between two dates, in a ZIP.
  const zipping = new Set<number>();
  app.get("/api/site-photos/project/:id/zip", ...may("team"), wrap(async (req, res) => {
    const sp = req.sp;
    const { from, to } = req.query;
    if (!isDate(from) || !isDate(to) || from > to) return res.status(400).json({ error: "Choose both dates." });
    const p = await projectOf(sp.group, req.params.id);
    if (!p) return res.status(404).json({ error: "Project not found." });
    if (zipping.has(sp.me)) return res.status(429).json({ error: "Your last download is still being made. Try again when it is done." });
    if (zipping.size >= 3) return res.status(429).json({ error: "Other downloads are being made now. Try again in a minute." });
    zipping.add(sp.me);
    try {
      const rows = await q(
        `SELECT f.file_path, o.sent_on, o.created_at, u.name FROM site_photo_files f JOIN site_photo_posts o ON o.id = f.post_id LEFT JOIN users u ON u.id = o.sender_id WHERE o.project_id = ? AND o.sent_on BETWEEN ? AND ? ORDER BY o.id, f.position, f.id LIMIT ${SITE_PHOTO_LIMITS.zipFiles + 1}`,
        [p.id, from, to]
      );
      if (!rows.length) return res.status(404).json({ error: "There are no photos in these dates." });
      const list: { name: string; full: string; size: number }[] = [];
      for (let i = 0; i < rows.length; i++) {
        const at = resolveChatPath(rows[i].file_path);
        const size = at ? (await fs.promises.stat(at).catch(() => null))?.size : null;
        if (at && size) list.push({ full: at, size, name: `${String(rows[i].sent_on).slice(0, 10)}/${slug(p.name, 40) || "Project"}_${slug(rows[i].name, 30) || "sender"}_${String(i + 1).padStart(3, "0")}${path.extname(at)}` });
      }
      if (!list.length) return res.status(404).json({ error: "These photos are no longer on the server." });
      if (rows.length > SITE_PHOTO_LIMITS.zipFiles || list.reduce((a, f) => a + f.size, 0) > SITE_PHOTO_LIMITS.zipBytes) return res.status(413).json({ error: `Up to ${SITE_PHOTO_LIMITS.zipFiles} photos (1 GB) at a time: choose fewer days.` });
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(`${slug(p.name, 60) || "Project"}_${from}_to_${to}.zip`)}`);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Length", String(zipLength(list)));
      const zip = new ZipWriter(async (b) => {
        if (res.destroyed || !res.writable) throw new Error("gone");
        if (!res.write(b))
          await new Promise<void>((ok) => {
            const go = () => (res.off("drain", go), res.off("close", go), ok());
            res.on("drain", go);
            res.on("close", go);
          });
      });
      for (const f of list) {
        const data = await fs.promises.readFile(f.full);
        if (data.length !== f.size) throw new Error("A photo changed while it was being read.");
        await zip.add(f.name, data);
      }
      await zip.end();
      res.end();
    } finally {
      zipping.delete(sp.me);
    }
  }));

  // How each project did between two dates.
  app.get("/api/site-photos/report", ...may("team"), wrap(async (req, res) => {
    const sp = req.sp;
    const today = todayDhaka();
    const from = req.query.from;
    const to = isDate(req.query.to) && req.query.to > today ? today : req.query.to;
    if (!isDate(from) || !isDate(to) || from > to) return res.status(400).json({ error: "Choose both dates." });
    if (datesBetween(from, to).length > SITE_PHOTO_LIMITS.reportDays) return res.status(400).json({ error: "Up to three months at a time." });
    const off = await offDays(from, to);
    const projects = await q(`${PROJECTS} ORDER BY p.project_name`, [sp.group]);
    const posts = await q("SELECT o.project_id, o.sender_id, o.sent_on, COUNT(f.id) AS n FROM site_photo_posts o LEFT JOIN site_photo_files f ON f.post_id = o.id WHERE o.group_id = ? AND o.sent_on BETWEEN ? AND ? GROUP BY o.project_id, o.sender_id, o.sent_on", [sp.group, from, to]);
    const who = await people(posts.map((p: any) => p.sender_id));
    const days = datesBetween(from, to);
    const start = await startOf(sp.group);
    const rows = projects
      .map((p: any) => {
        const own = posts.filter((o: any) => Number(o.project_id) === Number(p.id));
        const got = new Set(own.map((o: any) => String(o.sent_on).slice(0, 10)));
        const need = Number(p.daily) && !Number(p.is_archived) ? days.filter((d) => !off.has(d) && d >= start && d >= String(p.since || "").slice(0, 10)) : [];
        const by = new Map<number, number>();
        for (const o of own) by.set(Number(o.sender_id), (by.get(Number(o.sender_id)) || 0) + 1);
        return {
          id: Number(p.id),
          name: p.name,
          place: p.place || "",
          needed: need.length,
          received: got.size,
          photos: own.reduce((a: number, o: any) => a + Number(o.n), 0),
          missed: need.filter((d) => !got.has(d)),
          senders: [...by].sort((a, b) => b[1] - a[1]).map(([id, n]) => ({ name: who.get(id) || "Former account", days: n }))
        };
      })
      .filter((r: any) => r.needed || r.received);
    res.json({ from, to, days: days.length, off: off.size, rows });
  }));

  // ---- who is in the team, and which projects need photos every day ----
  const EMP = "(SELECT e.id FROM all_employees e WHERE e.user_id = u.id ORDER BY e.is_active DESC, e.id DESC LIMIT 1)";
  const person = (r: any) => ({ id: Number(r.id), name: r.name, code: r.code || "", designation: r.designation || "", department: r.department || "" });
  app.get("/api/site-photos/settings", ...may("team"), wrap(async (req, res) => {
    const sp = req.sp;
    const sel = `SELECT u.id, u.name, u.can_view_site_photos AS v, u.can_manage_site_photos AS m, a.employee_id AS code, a.designation, a.department FROM users u LEFT JOIN all_employees a ON a.id = ${EMP} WHERE ${LIVE}`;
    const team = await q(`${sel} AND (u.can_view_site_photos = 1 OR u.can_manage_site_photos = 1) ORDER BY u.name`, [sp.group]);
    const out: any = { manage: sp.manage, team: team.map((r: any) => ({ ...person(r), manager: !!Number(r.m) })) };
    if (sp.manage) {
      out.people = (await q(`${sel} AND u.role IN ('user', 'admin') AND u.can_view_site_photos = 0 AND u.can_manage_site_photos = 0 ORDER BY u.name`, [sp.group])).map(person);
      out.projects = (await q(`${PROJECTS} ORDER BY p.project_name`, [sp.group])).filter((p: any) => !Number(p.is_archived)).map(projectOut);
      out.senders = Number((await one(`SELECT COUNT(*) AS n FROM users u WHERE ${LIVE} AND u.can_send_site_photos = 1`, [sp.group])).n);
    }
    res.json(out);
  }));
  app.put("/api/site-photos/team/:id", ...may("manage"), wrap(async (req, res) => {
    const sp = req.sp;
    const on = !!req.body?.on;
    const u = await one(`SELECT u.id, u.role, u.can_manage_site_photos AS m, u.app_access_custom AS c FROM users u WHERE ${LIVE} AND u.id = ?`, [sp.group, Number(req.params.id) || 0]);
    if (!u || (u.role !== "user" && u.role !== "admin")) return res.status(404).json({ error: "User not found" });
    if (!on && Number(u.m)) return res.status(400).json({ error: "This person also manages Project Photos. That is taken away in Admin Panel → Users → Module Access." });
    await q("UPDATE users SET can_view_site_photos = ? WHERE id = ?", [on ? 1 : 0, u.id]);
    // An account whose app has its own ticks gets this one too, or the inbox would be missing on the phone.
    if (Number(u.c)) await q(on ? "INSERT IGNORE INTO user_app_access (user_id, company_id, item_key) VALUES (?, 0, 'can_view_site_photos')" : "DELETE FROM user_app_access WHERE user_id = ? AND company_id = 0 AND item_key = 'can_view_site_photos'", [u.id]);
    forgetAppAccess(Number(u.id));
    await q("INSERT INTO user_access_audit (target_user_id, actor_user_id, action, detail) VALUES (?, ?, ?, ?)", [u.id, sp.me, "site-photos-team", JSON.stringify({ can_view_site_photos: on })]).catch(() => {});
    changed([Number(u.id), ...(await teamIds(sp.group, true))], { team: true });
    res.json({ success: true });
  }));
  app.put("/api/site-photos/daily", ...may("manage"), wrap(async (req, res) => {
    const sp = req.sp;
    const on = !!req.body?.daily;
    const want = new Set<number>((Array.isArray(req.body?.project_ids) ? req.body.project_ids : []).map(Number));
    const ids = (await q(PROJECTS, [sp.group])).map((p: any) => Number(p.id)).filter((id: number) => want.has(id));
    if (!ids.length) return res.status(400).json({ error: "Choose the project." });
    await q(`INSERT INTO site_photo_projects (project_id, daily, updated_by) VALUES ${ids.map(() => "(?, ?, ?)").join(",")} ON DUPLICATE KEY UPDATE daily = VALUES(daily), updated_by = VALUES(updated_by)`, ids.flatMap((id: number) => [id, on ? 1 : 0, sp.me]));
    changed(await teamIds(sp.group, true), {});
    res.json({ success: true });
  }));

  // Photos that went up but were never sent (the app was closed in between): gone after a day.
  if (runsBackgroundJobs()) {
    const sweep = async () => {
      try {
        const old = await q("SELECT id, file_path, thumb_path FROM site_photo_files WHERE post_id IS NULL AND reply_id IS NULL AND deletion_id IS NULL AND picture_of IS NULL AND created_at < NOW() - INTERVAL 1 DAY LIMIT 500");
        for (const f of old) {
          const r: any = await q("DELETE FROM site_photo_files WHERE id = ? AND post_id IS NULL AND reply_id IS NULL AND deletion_id IS NULL AND picture_of IS NULL", [f.id]);
          if (r.affectedRows) for (const p of [f.file_path, f.thumb_path]) {
            const at = resolveChatPath(p);
            if (at) await fs.promises.unlink(at).catch(() => {});
          }
        }
      } catch {
        // tried again next time
      }
    };
    setInterval(sweep, 6 * 60 * 60 * 1000).unref?.();
  }
}
