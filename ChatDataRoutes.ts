/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> Chat Data (Superadmin only): the company's powers over Chat records, as laid out in
// docs/plans/chat-data-policy.md — and only through here, never as a browse-everything screen.
//   policy    how long messages are kept (empty = for ever, the default). A period is a promise to erase:
//             setting one shows how many messages it would erase now, and the number must be confirmed.
//   holds     a chat frozen for a legal reason: nothing in it can be unsent, edited for everyone, deleted
//             with its group, expired or erased by the retention period (enforced in ChatRoutes.ts).
//   export    the messages of one chat, or sent by one person, for a date range, as CSV or JSON — needs a
//             written reason and is logged.
//   archive   copies of deleted, edited and disappeared messages (ChatArchive.ts), for one chat or one person at a
//             time, only with a written reason; every look and every opened file is logged.
//   audit     who did what, when, why.
// Every route is Superadmin-only (requireSuperAdmin); nothing here is reachable by an Admin without it.

import type { Express } from "express";
import fs from "fs";
import { resolveChatPath } from "./chatFiles";
import { ARCHIVE_KINDS, archivePreview, sweepChatArchive } from "./ChatArchive";
import { chatAudit, retentionPreview, runChatRetention, HOLD_MESSAGE as _HOLD } from "./ChatRoutes";

interface Deps {
  authenticateToken: any;
  requireSuperAdmin: any;
  queryDB: (sql: string, params?: any[]) => Promise<any>;
}

const MAX_EXPORT_ROWS = 50000;
const csvCell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  // A cell that starts like a formula would run in Excel: defuse it.
  const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
};
const isDate = (s: any) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

export function registerChatDataRoutes(app: Express, { authenticateToken, requireSuperAdmin, queryDB }: Deps) {
  void _HOLD;
  const gate = [authenticateToken, requireSuperAdmin];

  // ---- policy -------------------------------------------------------------
  app.get("/api/chat-data/policy", ...gate, async (_req: any, res: any) => {
    try {
      const pol: any = ((await queryDB("SELECT retention_days, updated_at, updated_by FROM chat_policy WHERE id = 1")) || [])[0] || {};
      const days = pol.retention_days ? Number(pol.retention_days) : null;
      const totals: any = ((await queryDB("SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM chat_messages")) || [])[0] || {};
      const who: any = pol.updated_by ? ((await queryDB("SELECT name FROM users WHERE id = ?", [pol.updated_by])) || [])[0] : null;
      res.json({
        retentionDays: days,
        updatedAt: pol.updated_at || null,
        updatedBy: who?.name || null,
        totalMessages: Number(totals.n || 0),
        oldest: totals.oldest || null,
        wouldErase: days ? await retentionPreview(queryDB, days) : null
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  // What a period would erase right now (the Superadmin looks before choosing).
  app.get("/api/chat-data/retention-preview", ...gate, async (req: any, res: any) => {
    try {
      const days = Number(req.query.days);
      if (!Number.isInteger(days) || days < 30 || days > 3650) return res.status(400).json({ error: "Choose between 30 and 3650 days." });
      res.json(await retentionPreview(queryDB, days));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  // retentionDays: null = keep for ever. A period needs the preview's message count back (confirmMessages),
  // so a number that changed since it was looked at is not confirmed by mistake.
  app.put("/api/chat-data/policy", ...gate, async (req: any, res: any) => {
    try {
      const raw = req.body?.retentionDays;
      const days = raw === null || raw === "" || raw === undefined ? null : Number(raw);
      if (days !== null && (!Number.isInteger(days) || days < 30 || days > 3650)) return res.status(400).json({ error: "Choose between 30 and 3650 days, or keep for ever." });
      const reason = String(req.body?.reason || "").trim();
      if (reason.length < 10) return res.status(400).json({ error: "Write the reason for this decision (at least 10 letters) — it is logged." });
      if (days !== null) {
        const prev = await retentionPreview(queryDB, days);
        if (Number(req.body?.confirmMessages) !== prev.messages) {
          return res.status(409).json({ error: "The number of messages this would erase has changed — look at it again.", wouldErase: prev, code: "CONFIRM_MISMATCH" });
        }
      }
      const before: any = ((await queryDB("SELECT retention_days FROM chat_policy WHERE id = 1")) || [])[0];
      await queryDB("UPDATE chat_policy SET retention_days = ?, updated_by = ? WHERE id = 1", [days, req.user.id]);
      await chatAudit(queryDB, req.user.id, "policy_changed", null, { from: before?.retention_days ?? null, to: days, reason });
      res.json({ success: true, retentionDays: days });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post("/api/chat-data/retention-run", ...gate, async (req: any, res: any) => {
    try {
      res.json(await runChatRetention(queryDB, req.user.id));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- finding a chat (names and members only — never content) ------------
  app.get("/api/chat-data/rooms", ...gate, async (req: any, res: any) => {
    try {
      const q = String(req.query.q || "").trim().slice(0, 60);
      const like = `%${q.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
      const rows: any[] =
        (await queryDB(
          `SELECT r.id, r.type, r.title,
                  (SELECT GROUP_CONCAT(u.name ORDER BY m.id SEPARATOR ', ') FROM chat_room_members m JOIN users u ON u.id = m.user_id WHERE m.room_id = r.id) AS members,
                  (SELECT COUNT(*) FROM chat_messages cm WHERE cm.room_id = r.id) AS messages,
                  EXISTS(SELECT 1 FROM chat_legal_holds h WHERE h.room_id = r.id AND h.released_at IS NULL) AS held
             FROM chat_rooms r
            WHERE ? = '' OR r.title LIKE ? OR EXISTS (SELECT 1 FROM chat_room_members m JOIN users u ON u.id = m.user_id WHERE m.room_id = r.id AND u.name LIKE ?)
            ORDER BY r.id DESC LIMIT 40`,
          [q, like, like]
        )) || [];
      res.json(rows.map((r) => ({ id: Number(r.id), type: r.type, title: r.title, members: String(r.members || "").slice(0, 200), messages: Number(r.messages), held: !!Number(r.held) })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- legal holds ----------------------------------------------------------
  app.get("/api/chat-data/holds", ...gate, async (_req: any, res: any) => {
    try {
      const rows: any[] =
        (await queryDB(
          `SELECT h.room_id, h.reason, h.placed_at, pu.name AS placed_by, r.type, r.title,
                  (SELECT GROUP_CONCAT(u.name ORDER BY m.id SEPARATOR ', ') FROM chat_room_members m JOIN users u ON u.id = m.user_id WHERE m.room_id = r.id) AS members
             FROM chat_legal_holds h JOIN chat_rooms r ON r.id = h.room_id LEFT JOIN users pu ON pu.id = h.placed_by
            WHERE h.released_at IS NULL ORDER BY h.placed_at DESC`
        )) || [];
      res.json(rows.map((r) => ({ roomId: Number(r.room_id), reason: r.reason, placedAt: r.placed_at, placedBy: r.placed_by, type: r.type, title: r.title, members: String(r.members || "").slice(0, 200) })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post("/api/chat-data/holds", ...gate, async (req: any, res: any) => {
    try {
      const roomId = Number(req.body?.roomId);
      const reason = String(req.body?.reason || "").trim();
      if (reason.length < 10 || reason.length > 500) return res.status(400).json({ error: "Write the reason for the hold (10 to 500 letters) — it is logged." });
      const room: any = ((await queryDB("SELECT id FROM chat_rooms WHERE id = ?", [roomId])) || [])[0];
      if (!room) return res.status(404).json({ error: "Chat not found." });
      await queryDB(
        "INSERT INTO chat_legal_holds (room_id, reason, placed_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE reason = VALUES(reason), placed_by = VALUES(placed_by), placed_at = NOW(), released_at = NULL, released_by = NULL",
        [roomId, reason, req.user.id]
      );
      await chatAudit(queryDB, req.user.id, "hold_placed", roomId, { reason });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.delete("/api/chat-data/holds/:roomId", ...gate, async (req: any, res: any) => {
    try {
      const roomId = Number(req.params.roomId);
      const reason = String(req.body?.reason || "").trim();
      if (reason.length < 10) return res.status(400).json({ error: "Write the reason for lifting the hold (at least 10 letters) — it is logged." });
      const r: any = await queryDB("UPDATE chat_legal_holds SET released_at = NOW(), released_by = ? WHERE room_id = ? AND released_at IS NULL", [req.user.id, roomId]);
      if (!Number(r?.affectedRows)) return res.status(404).json({ error: "That chat is not on hold." });
      await chatAudit(queryDB, req.user.id, "hold_released", roomId, { reason });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- export ---------------------------------------------------------------
  // { roomId | userId, from, to (YYYY-MM-DD), reason, format: "csv" | "json" }
  app.post("/api/chat-data/export", ...gate, async (req: any, res: any) => {
    try {
      const b = req.body || {};
      const roomId = b.roomId ? Number(b.roomId) : null;
      const userId = b.userId ? Number(b.userId) : null;
      if ((!roomId && !userId) || (roomId && userId)) return res.status(400).json({ error: "Pick one chat, or one person." });
      if (!isDate(b.from) || !isDate(b.to) || b.from > b.to) return res.status(400).json({ error: "Give the dates (from – to)." });
      if (Date.parse(b.to) - Date.parse(b.from) > 3 * 366 * 86400000) return res.status(400).json({ error: "The range can be up to 3 years." });
      const reason = String(b.reason || "").trim();
      if (reason.length < 10 || reason.length > 500) return res.status(400).json({ error: "Write why this is needed (10 to 500 letters) — it is logged with the export." });
      const format = b.format === "json" ? "json" : "csv";
      const rows: any[] =
        (await queryDB(
          `SELECT cm.id, cm.room_id, r.type AS room_type, r.title AS room_title, cm.created_at, cm.message_type, cm.content, cm.payload,
                  cm.attachment_filename, cm.edited_at, cm.unsent_at, cm.is_forwarded, u.id AS sender_id, u.name AS sender,
                  (SELECT e.employee_id FROM all_employees e WHERE e.user_id = u.id ORDER BY e.id LIMIT 1) AS employee_code,
                  (SELECT GROUP_CONCAT(u2.name ORDER BY m.id SEPARATOR ', ') FROM chat_room_members m JOIN users u2 ON u2.id = m.user_id WHERE m.room_id = r.id) AS members
             FROM chat_messages cm JOIN users u ON u.id = cm.sender_id JOIN chat_rooms r ON r.id = cm.room_id
            WHERE ${roomId ? "cm.room_id = ?" : "cm.sender_id = ?"} AND cm.created_at >= ? AND cm.created_at < DATE_ADD(?, INTERVAL 1 DAY)
            ORDER BY cm.id LIMIT ${MAX_EXPORT_ROWS + 1}`,
          [roomId || userId, b.from, b.to]
        )) || [];
      if (rows.length > MAX_EXPORT_ROWS) return res.status(413).json({ error: `More than ${MAX_EXPORT_ROWS} messages — narrow the dates.` });
      await chatAudit(queryDB, req.user.id, "export", roomId, { roomId, userId, from: b.from, to: b.to, rows: rows.length, format, reason });
      const out = rows.map((r) => ({
        message_id: Number(r.id),
        chat_id: Number(r.room_id),
        chat: r.room_type === "direct" ? String(r.members || "") : r.room_title || "Group",
        sent_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
        sender_id: Number(r.sender_id),
        sender: r.sender,
        employee_id: r.employee_code || "",
        type: r.message_type,
        text: r.unsent_at ? "" : r.content || "",
        details: r.unsent_at ? "" : r.payload || "",
        attachment: r.unsent_at ? "" : r.attachment_filename || "",
        edited_at: r.edited_at ? String(r.edited_at) : "",
        unsent: r.unsent_at ? "yes" : "",
        forwarded: Number(r.is_forwarded) ? "yes" : ""
      }));
      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader("Cache-Control", "no-store");
      if (format === "json") {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="chat-export-${stamp}.json"`);
        return res.send(JSON.stringify({ exported_at: new Date().toISOString(), exported_by: req.user.name, reason, from: b.from, to: b.to, messages: out }, null, 1));
      }
      const head = Object.keys(out[0] || { message_id: 0, chat_id: 0, chat: 0, sent_at: 0, sender_id: 0, sender: 0, employee_id: 0, type: 0, text: 0, details: 0, attachment: 0, edited_at: 0, unsent: 0, forwarded: 0 });
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="chat-export-${stamp}.csv"`);
      res.send("﻿" + [head.join(","), ...out.map((o: any) => head.map((h) => csvCell(o[h])).join(","))].join("\r\n"));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- deleted message archive ----------------------------------------------
  const archiveDaysOf = (v: any) => {
    const n = Number(v);
    return v !== "" && v != null && Number.isInteger(n) && (n === 0 || (n >= 30 && n <= 3650)) ? n : null;
  };
  const DAYS_ERROR = "Choose between 30 and 3650 days, or keep no copies.";
  app.get("/api/chat-data/archive", ...gate, async (_req: any, res: any) => {
    try {
      const pol: any = ((await queryDB("SELECT archive_days FROM chat_policy WHERE id = 1")) || [])[0] || {};
      const t: any = ((await queryDB("SELECT COUNT(*) AS n, MIN(removed_at) AS oldest FROM chat_deleted_archive")) || [])[0] || {};
      // What to look in: chats and people that have copies (names and counts only, never content).
      const [chats, people]: any[][] = await Promise.all([
        queryDB(
          `SELECT room_id, MAX(room_type) AS type, MAX(room_title) AS title, MAX(room_members) AS members, COUNT(*) AS n, MAX(kind = 'group_deleted') AS gone
             FROM chat_deleted_archive GROUP BY room_id ORDER BY MAX(removed_at) DESC LIMIT 1000`
        ),
        queryDB("SELECT sender_id, MAX(sender_name) AS name, MAX(sender_code) AS code, COUNT(*) AS n FROM chat_deleted_archive GROUP BY sender_id ORDER BY name LIMIT 5000")
      ]);
      res.json({
        days: Number(pol.archive_days ?? 365),
        total: Number(t.n || 0),
        oldest: t.oldest || null,
        chats: (chats || []).map((c) => ({ id: Number(c.room_id), type: c.type, name: c.type === "direct" ? String(c.members || "").slice(0, 200) : c.title || "Group", copies: Number(c.n), group_deleted: !!Number(c.gone) })),
        people: (people || []).map((p) => ({ id: Number(p.sender_id), name: p.name || "(account removed)", code: p.code || null, copies: Number(p.n) }))
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.get("/api/chat-data/archive/preview", ...gate, async (req: any, res: any) => {
    try {
      const days = archiveDaysOf(req.query.days);
      if (days === null) return res.status(400).json({ error: DAYS_ERROR });
      res.json(await archivePreview(queryDB, days));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  // { days, reason, confirmCopies }: how long copies stay (0 = none, and the ones there are erased).
  app.put("/api/chat-data/archive/policy", ...gate, async (req: any, res: any) => {
    try {
      const days = archiveDaysOf(req.body?.days);
      if (days === null) return res.status(400).json({ error: DAYS_ERROR });
      const reason = String(req.body?.reason || "").trim();
      if (reason.length < 10 || reason.length > 500) return res.status(400).json({ error: "Write the reason for this decision (10 to 500 letters) — it is logged." });
      const prev = await archivePreview(queryDB, days);
      if (Number(req.body?.confirmCopies) !== prev.copies) return res.status(409).json({ error: "The number of copies this would erase has changed — look at it again.", wouldErase: prev, code: "CONFIRM_MISMATCH" });
      const before: any = ((await queryDB("SELECT archive_days FROM chat_policy WHERE id = 1")) || [])[0];
      await queryDB("UPDATE chat_policy SET archive_days = ? WHERE id = 1", [days]);
      const erased = await sweepChatArchive(queryDB);
      await chatAudit(queryDB, req.user.id, "archive_policy_changed", null, { from: before?.archive_days ?? null, to: days, erased, reason });
      res.json({ success: true, days, erased });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  const whyOf = (v: any) => {
    const reason = String(v || "").trim();
    return reason.length >= 10 && reason.length <= 500 ? reason : null;
  };
  const WHY_ERROR = "Write why you need to see this (10 to 500 letters) — it is logged.";
  // { roomId | userId, from, to (days it was deleted / edited), kind?, reason, offset }. POST: the reason never
  // sits in a URL. Logged before anything is shown.
  const ARCHIVE_PAGE = 50;
  app.post("/api/chat-data/archive/search", ...gate, async (req: any, res: any) => {
    try {
      const b = req.body || {};
      const roomId = b.roomId ? Number(b.roomId) : null;
      const userId = b.userId ? Number(b.userId) : null;
      if ((!roomId && !userId) || (roomId && userId)) return res.status(400).json({ error: "Pick one chat, or one person." });
      if (!isDate(b.from) || !isDate(b.to) || b.from > b.to) return res.status(400).json({ error: "Give the dates (from – to)." });
      const reason = whyOf(b.reason);
      if (!reason) return res.status(400).json({ error: WHY_ERROR });
      const kind = ARCHIVE_KINDS.includes(b.kind) ? b.kind : null;
      const offset = Math.max(0, Math.floor(Number(b.offset)) || 0);
      const where = `${roomId ? "a.room_id" : "a.sender_id"} = ? AND a.removed_at >= ? AND a.removed_at < DATE_ADD(?, INTERVAL 1 DAY)${kind ? " AND a.kind = ?" : ""}`;
      const params = [roomId || userId, b.from, b.to, ...(kind ? [kind] : [])];
      const total = Number((((await queryDB(`SELECT COUNT(*) AS n FROM chat_deleted_archive a WHERE ${where}`, params)) || [])[0] || {}).n || 0);
      await queryDB("INSERT INTO chat_audit (actor_id, action, room_id, detail) VALUES (?, 'archive_viewed', ?, ?)", [
        req.user.id,
        roomId,
        JSON.stringify({ roomId, userId, from: b.from, to: b.to, kind, found: total, offset, reason })
      ]);
      const rows: any[] = (await queryDB(`SELECT a.* FROM chat_deleted_archive a WHERE ${where} ORDER BY a.removed_at DESC, a.id DESC LIMIT ${ARCHIVE_PAGE} OFFSET ${offset}`, params)) || [];
      res.setHeader("Cache-Control", "no-store");
      res.json({
        total,
        rows: rows.map((r) => ({
          id: Number(r.id),
          kind: r.kind,
          chat: r.room_type === "direct" ? String(r.room_members || "").slice(0, 200) : r.room_title || "Group",
          sender: r.sender_name || "(account removed)",
          sender_code: r.sender_code || null,
          type: r.message_type,
          text: r.content || "",
          details: r.payload || "",
          file: r.attachment_filename || null,
          mimetype: r.attachment_mimetype || null,
          has_file: !!r.attachment_path,
          sent_at: r.sent_at,
          removed_at: r.removed_at,
          removed_by: r.removed_by_name || null
        }))
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post("/api/chat-data/archive/:id/file", ...gate, async (req: any, res: any) => {
    try {
      const reason = whyOf(req.body?.reason);
      if (!reason) return res.status(400).json({ error: WHY_ERROR });
      const r: any = ((await queryDB("SELECT id, room_id, message_id, sender_id, attachment_path, attachment_filename, attachment_mimetype FROM chat_deleted_archive WHERE id = ?", [Number(req.params.id)])) || [])[0];
      const full = r?.attachment_path ? resolveChatPath(r.attachment_path) : null;
      if (!full || !fs.existsSync(full)) return res.status(404).json({ error: "The file is not on the server any more." });
      await queryDB("INSERT INTO chat_audit (actor_id, action, room_id, detail) VALUES (?, 'archive_file_opened', ?, ?)", [
        req.user.id,
        r.room_id,
        JSON.stringify({ messageId: Number(r.message_id), userId: Number(r.sender_id), file: r.attachment_filename, reason })
      ]);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", r.attachment_mimetype || "application/octet-stream");
      res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(r.attachment_filename || "file")}"`);
      res.sendFile(full, { dotfiles: "deny", cacheControl: false, lastModified: false });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- audit ----------------------------------------------------------------
  app.get("/api/chat-data/audit", ...gate, async (req: any, res: any) => {
    try {
      const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
      const rows: any[] =
        (await queryDB(
          `SELECT a.id, a.action, a.room_id, a.detail, a.created_at, u.name AS actor FROM chat_audit a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT ${limit}`
        )) || [];
      res.json(rows.map((r) => ({ id: Number(r.id), action: r.action, roomId: r.room_id ? Number(r.room_id) : null, actor: r.actor || "system", at: r.created_at, detail: (() => { try { return JSON.parse(r.detail || "null"); } catch { return null; } })() })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}
