/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Report a message to HR (Chat). Two permissions, both off until given in Module Access:
//   * Module Access -> General -> "Chat: report a message" (users.can_report_chat_messages): the "Report" item in a message's
//     menu. A Superadmin always has it.
//   * Admin Panel module "chat_reports" (read = see the queue, report_resolve = close / reopen — explicit only): who handles reports.
// A report keeps a SNAPSHOT of the message as it was (the sender may delete it afterwards), who reported, why. The handler sees
// the message and up to 5 messages on each side of it (so a reply is understood) — nothing else of the chat. Every open of a
// report and every status change is written to chat_audit. Handled reports (resolved / dismissed) are erased one year after
// they were handled; open ones stay.
import type { Express } from "express";
import { chatAudit } from "./ChatRoutes";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;
interface Deps {
  authenticateToken: any;
  requireAdmin: any;
  requireModule: (key: any) => any;
  requireModuleLayer: (moduleKey: any, layer: any) => any;
  hasModuleLayer: (user: any, moduleKey: any, layer: string) => Promise<boolean>;
  queryDB: QueryDB;
}

export const REPORT_CATEGORIES = ["harassment", "inappropriate", "confidential", "spam", "other"] as const;
export const REPORT_RETENTION_DAYS = 365;

export async function ensureChatReportSchema(dbPool: { query: (sql: string) => Promise<any> }) {
  const run = async (sql: string, ignore: string[] = []) => {
    try {
      await dbPool.query(sql);
    } catch (err: any) {
      if (!ignore.includes(err.code)) console.warn("⚠️ chat reports schema: " + err.message);
    }
  };
  await run(`
    CREATE TABLE IF NOT EXISTS chat_reports (
      id INT AUTO_INCREMENT PRIMARY KEY,
      message_id INT NULL,
      room_id INT NULL,
      reporter_id INT NULL,
      reported_user_id INT NULL,
      category VARCHAR(20) NOT NULL,
      note VARCHAR(1000) NULL,
      snap_type VARCHAR(20) NULL,
      snap_content TEXT NULL,
      snap_filename VARCHAR(255) NULL,
      snap_sent_at DATETIME NULL,
      status VARCHAR(12) NOT NULL DEFAULT 'open',
      handled_by INT NULL,
      handled_at DATETIME NULL,
      handle_note VARCHAR(1000) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_chat_reports_status (status, created_at),
      KEY idx_chat_reports_message (message_id, reporter_id)
    )
  `);
  await run("ALTER TABLE users ADD COLUMN can_report_chat_messages TINYINT(1) NOT NULL DEFAULT 0", ["ER_DUP_FIELDNAME"]);
}

// Erases handled reports older than a year. Returns how many. Exported for the test.
export async function sweepChatReports(queryDB: QueryDB, days = REPORT_RETENTION_DAYS): Promise<number> {
  const r: any = await queryDB("DELETE FROM chat_reports WHERE status <> 'open' AND handled_at IS NOT NULL AND handled_at < NOW() - INTERVAL ? DAY", [days]);
  return Number(r?.affectedRows || 0);
}

export function registerChatReportRoutes(app: Express, deps: Deps) {
  const { authenticateToken, requireAdmin, requireModule, requireModuleLayer, hasModuleLayer, queryDB } = deps;
  const str = (v: any, max: number) => (v === null || v === undefined ? "" : String(v).trim().slice(0, max));

  // The Module Access switch, checked here and not only by hiding the menu item.
  const requireReporter = async (req: any, res: any, next: any) => {
    try {
      if (req.user?.role === "superadmin") return next();
      const rows: any[] = (await queryDB("SELECT can_report_chat_messages AS ok, COALESCE(can_use_chat, 1) AS chat FROM users WHERE id = ?", [req.user.id])) || [];
      if (Number(rows[0]?.ok) === 1 && Number(rows[0]?.chat) !== 0) return next();
      res.status(403).json({ error: "Reporting a message isn't turned on for your account.", code: "REPORT_NOT_ALLOWED" });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  // At most 10 reports an hour per account (per process), so the queue cannot be flooded.
  const recent = new Map<number, number[]>();
  const tooMany = (uid: number) => {
    const now = Date.now();
    const list = (recent.get(uid) || []).filter((t) => t > now - 3600_000);
    if (list.length >= 10) {
      recent.set(uid, list);
      return true;
    }
    list.push(now);
    recent.set(uid, list);
    return false;
  };

  // POST /api/chat/messages/:id/report — { category, note? }
  app.post("/api/chat/messages/:id/report", authenticateToken, requireReporter, async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const category = String(req.body?.category || "");
      if (!(REPORT_CATEGORIES as readonly string[]).includes(category)) return res.status(400).json({ error: "Pick what is wrong with this message." });
      const note = str(req.body?.note, 1000);
      const msg: any = ((await queryDB("SELECT id, room_id, sender_id, message_type, content, attachment_filename, created_at, unsent_at FROM chat_messages WHERE id = ? AND deleted_at IS NULL", [id])) || [])[0];
      if (!msg) return res.status(404).json({ error: "Message not found." });
      const member: any[] = (await queryDB("SELECT 1 FROM chat_room_members WHERE room_id = ? AND user_id = ?", [msg.room_id, req.user.id])) || [];
      if (!member.length) return res.status(403).json({ error: "Not a member of this room." });
      if (msg.message_type === "system") return res.status(400).json({ error: "A system note can't be reported." });
      if (msg.unsent_at) return res.status(400).json({ error: "This message was deleted." });
      if (Number(msg.sender_id) === Number(req.user.id)) return res.status(400).json({ error: "You can't report your own message." });
      const dup: any[] = (await queryDB("SELECT id FROM chat_reports WHERE message_id = ? AND reporter_id = ? AND status = 'open'", [id, req.user.id])) || [];
      if (dup.length) return res.json({ success: true, id: dup[0].id, already: true });
      if (tooMany(Number(req.user.id))) return res.status(429).json({ error: "You've sent a lot of reports in the last hour. Please try again later.", code: "RATE_LIMITED" });
      const r: any = await queryDB(
        `INSERT INTO chat_reports (message_id, room_id, reporter_id, reported_user_id, category, note, snap_type, snap_content, snap_filename, snap_sent_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, msg.room_id, req.user.id, msg.sender_id, category, note || null, msg.message_type, msg.content ? String(msg.content).slice(0, 4000) : null, msg.attachment_filename || null, msg.created_at]
      );
      res.json({ success: true, id: Number(r?.insertId) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Admin Panel -> Chat Reports ----
  // An account that only manages stickers (ChatStickerRoutes.ts) does not see what people reported.
  const requireReports = async (req: any, res: any, next: any) => {
    if ((await hasModuleLayer(req.user, "chat_reports", "read")) || (await hasModuleLayer(req.user, "chat_reports", "report_resolve"))) return next();
    res.status(403).json({ error: "You don't have permission to see reports. Ask your Superadmin to grant it." });
  };
  const adminGate = [authenticateToken, requireAdmin, requireModule("chat_reports"), requireReports];

  // ?status=open|resolved|dismissed|all (default open) — newest first (300 at most) and the counts.
  app.get("/api/chat-reports", ...adminGate, async (req: any, res) => {
    try {
      const status = ["open", "resolved", "dismissed"].includes(String(req.query.status)) ? String(req.query.status) : req.query.status === "all" ? "all" : "open";
      const rows: any[] =
        (await queryDB(
          `SELECT r.id, r.category, r.note, r.status, r.created_at, r.handled_at, r.handle_note, r.snap_type, r.snap_content, r.snap_filename,
                  r.room_id, rm.title AS room_title, rm.type AS room_type,
                  rp.name AS reporter_name, ru.name AS reported_name, hb.name AS handled_by_name
             FROM chat_reports r
             LEFT JOIN chat_rooms rm ON rm.id = r.room_id
             LEFT JOIN users rp ON rp.id = r.reporter_id
             LEFT JOIN users ru ON ru.id = r.reported_user_id
             LEFT JOIN users hb ON hb.id = r.handled_by
            ${status === "all" ? "" : "WHERE r.status = ?"}
            ORDER BY r.id DESC LIMIT 300`,
          status === "all" ? [] : [status]
        )) || [];
      const counts: any = ((await queryDB("SELECT SUM(status='open') AS open_n, SUM(status='resolved') AS resolved_n, SUM(status='dismissed') AS dismissed_n FROM chat_reports")) || [])[0] || {};
      await chatAudit(queryDB, req.user.id, "report_list_viewed", null, { status, rows: rows.length });
      res.json({
        rows,
        counts: { open: Number(counts.open_n || 0), resolved: Number(counts.resolved_n || 0), dismissed: Number(counts.dismissed_n || 0) },
        can_resolve: await hasModuleLayer(req.user, "chat_reports", "report_resolve"),
        retention_days: REPORT_RETENTION_DAYS
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // One report with the messages around it (5 before, 5 after) — logged every time.
  app.get("/api/chat-reports/:id", ...adminGate, async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const r: any = ((await queryDB("SELECT * FROM chat_reports WHERE id = ?", [id])) || [])[0];
      if (!r) return res.status(404).json({ error: "Report not found." });
      let context: any[] = [];
      if (r.message_id && r.room_id) {
        const sel = `SELECT cm.id, cm.sender_id, u.name AS sender_name, cm.message_type, cm.content, cm.attachment_filename, cm.created_at, cm.unsent_at
                       FROM chat_messages cm LEFT JOIN users u ON u.id = cm.sender_id`;
        const before: any[] = (await queryDB(`${sel} WHERE cm.room_id = ? AND cm.id < ? AND cm.deleted_at IS NULL AND cm.message_type <> 'system' ORDER BY cm.id DESC LIMIT 5`, [r.room_id, r.message_id])) || [];
        const after: any[] = (await queryDB(`${sel} WHERE cm.room_id = ? AND cm.id > ? AND cm.deleted_at IS NULL AND cm.message_type <> 'system' ORDER BY cm.id ASC LIMIT 5`, [r.room_id, r.message_id])) || [];
        const wipe = (m: any) => (m.unsent_at ? { ...m, content: null, attachment_filename: null, deleted: true } : m);
        context = [...before.reverse().map(wipe), ...after.map(wipe)].map((m) => ({ ...m, side: m.id < r.message_id ? "before" : "after" }));
      }
      const info: any = ((await queryDB(
        `SELECT rp.name AS reporter_name, ru.name AS reported_name, hb.name AS handled_by_name, rm.title AS room_title, rm.type AS room_type
           FROM chat_reports r LEFT JOIN users rp ON rp.id = r.reporter_id LEFT JOIN users ru ON ru.id = r.reported_user_id
           LEFT JOIN users hb ON hb.id = r.handled_by LEFT JOIN chat_rooms rm ON rm.id = r.room_id WHERE r.id = ?`, [id])) || [])[0] || {};
      await chatAudit(queryDB, req.user.id, "report_viewed", r.room_id, { reportId: id });
      res.json({ report: { ...r, ...info }, context, can_resolve: await hasModuleLayer(req.user, "chat_reports", "report_resolve") });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // { status: resolved | dismissed | open, note? } — explicit layer "report_resolve".
  app.put("/api/chat-reports/:id/status", authenticateToken, requireAdmin, requireModule("chat_reports"), requireModuleLayer("chat_reports", "report_resolve"), async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const status = String(req.body?.status || "");
      if (!["resolved", "dismissed", "open"].includes(status)) return res.status(400).json({ error: "status must be resolved, dismissed or open." });
      const note = str(req.body?.note, 1000);
      if (status !== "open" && !note) return res.status(400).json({ error: "Write a short note on what was done (kept with the report)." });
      const cur: any = ((await queryDB("SELECT id, status FROM chat_reports WHERE id = ?", [id])) || [])[0];
      if (!cur) return res.status(404).json({ error: "Report not found." });
      if (status === "open") await queryDB("UPDATE chat_reports SET status = 'open', handled_by = NULL, handled_at = NULL, handle_note = NULL WHERE id = ?", [id]);
      else await queryDB("UPDATE chat_reports SET status = ?, handled_by = ?, handled_at = NOW(), handle_note = ? WHERE id = ?", [status, req.user.id, note, id]);
      await chatAudit(queryDB, req.user.id, "report_" + status, null, { reportId: id, from: cur.status, note: note ? note.slice(0, 200) : undefined });
      res.json({ success: true, status });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Handled reports go a year after they were handled.
  const sweep = () => void sweepChatReports(queryDB).catch(() => {});
  setTimeout(sweep, 60_000).unref?.();
  setInterval(sweep, 24 * 3600_000).unref?.();
}
