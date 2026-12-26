/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat -> Quick replies: lines a person sends often, kept under a short name ("/budget") and put into the message box
// with "/" or from the 📎 menu. Nothing is sent by itself: the line lands in the box, where it can still be changed.
//
//   chat_quick_replies  one row per line, each account's own. Nobody else can read or change them.
//
// Who has it: users.can_use_chat_quick_replies (Module Access -> Chat: quick replies; off until given; a Superadmin
// always). Taken away, the lines are kept but can't be read or used until it is given again.

import type { Express } from "express";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;
const MAX_NAME = 30;
const MAX_TEXT = 1000;
const MAX_ROWS = 100;

export async function ensureQuickRepliesSchema(dbPool: any): Promise<void> {
  await dbPool
    .query(
      `CREATE TABLE IF NOT EXISTS chat_quick_replies (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        shortcut VARCHAR(${MAX_NAME}) NOT NULL,
        message VARCHAR(${MAX_TEXT}) NOT NULL,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_quick_reply (user_id, shortcut),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) DEFAULT CHARSET=utf8mb4`
    )
    .catch((err: any) => console.warn("⚠️ Chat quick replies: " + err.message));
}

export function registerQuickReplyRoutes(app: Express, { authenticateToken, requireChat, queryDB }: { authenticateToken: any; requireChat: any; queryDB: QueryDB }) {
  const allowed = async (req: any, res: any, next: any) => {
    try {
      const r: any = ((await queryDB("SELECT role, can_use_chat_quick_replies FROM users WHERE id = ?", [req.user.id])) || [])[0];
      if (r?.role === "superadmin" || Number(r?.can_use_chat_quick_replies)) return next();
      res.status(403).json({ error: "Quick replies are not turned on for your account.", code: "QUICK_REPLIES_NOT_ALLOWED" });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };
  const guard = [authenticateToken, requireChat, allowed];
  const list = (userId: number) => queryDB("SELECT id, shortcut, message FROM chat_quick_replies WHERE user_id = ? ORDER BY shortcut, id", [userId]);

  // What was typed, cleaned — or why it can't be saved.
  const read = (body: any): { shortcut: string; message: string } | string => {
    const shortcut = String(body?.shortcut ?? "").trim().replace(/^\/+/, "");
    const message = String(body?.message ?? "").trim();
    if (!shortcut || [...shortcut].length > MAX_NAME || /[\s/]/.test(shortcut)) return `Give it a short name without spaces (up to ${MAX_NAME} letters).`;
    if (!message || message.length > MAX_TEXT) return `Write the message (up to ${MAX_TEXT} letters).`;
    return { shortcut, message };
  };
  const failed = (res: any, err: any) =>
    err?.code === "ER_DUP_ENTRY" ? res.status(409).json({ error: "You already have a quick reply with this name." }) : res.status(500).json({ error: err.message });

  app.get("/api/chat/me/quick-replies", ...guard, async (req: any, res) => {
    try {
      res.json(await list(req.user.id));
    } catch (err: any) {
      failed(res, err);
    }
  });

  app.post("/api/chat/me/quick-replies", ...guard, async (req: any, res) => {
    try {
      const v = read(req.body);
      if (typeof v === "string") return res.status(400).json({ error: v });
      const n: any = ((await queryDB("SELECT COUNT(*) AS n FROM chat_quick_replies WHERE user_id = ?", [req.user.id])) || [])[0];
      if (Number(n?.n) >= MAX_ROWS) return res.status(400).json({ error: `You can keep up to ${MAX_ROWS} quick replies. Delete one first.` });
      await queryDB("INSERT INTO chat_quick_replies (user_id, shortcut, message) VALUES (?, ?, ?)", [req.user.id, v.shortcut, v.message]);
      res.json(await list(req.user.id));
    } catch (err: any) {
      failed(res, err);
    }
  });

  app.put("/api/chat/me/quick-replies/:id", ...guard, async (req: any, res) => {
    try {
      const v = read(req.body);
      if (typeof v === "string") return res.status(400).json({ error: v });
      const mine: any[] = (await queryDB("SELECT id FROM chat_quick_replies WHERE id = ? AND user_id = ?", [Number(req.params.id) || 0, req.user.id])) || [];
      if (!mine.length) return res.status(404).json({ error: "This quick reply is no longer there." });
      await queryDB("UPDATE chat_quick_replies SET shortcut = ?, message = ? WHERE id = ? AND user_id = ?", [v.shortcut, v.message, mine[0].id, req.user.id]);
      res.json(await list(req.user.id));
    } catch (err: any) {
      failed(res, err);
    }
  });

  app.delete("/api/chat/me/quick-replies/:id", ...guard, async (req: any, res) => {
    try {
      await queryDB("DELETE FROM chat_quick_replies WHERE id = ? AND user_id = ?", [Number(req.params.id) || 0, req.user.id]);
      res.json(await list(req.user.id));
    } catch (err: any) {
      failed(res, err);
    }
  });
}
