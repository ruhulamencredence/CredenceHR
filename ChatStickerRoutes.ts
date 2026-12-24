/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat stickers: the office's own ("Well done", "Eid Mubarak"…).
//   * Everyone with Chat sees the list and can send one (message_type 'sticker', ChatRoutes.ts).
//   * Adding one or turning one on / off: Admin Panel -> Chat Reports -> Stickers, the explicit-only layer
//     "manage_stickers" (nobody has it until it is ticked; a Superadmin always does).
// A sticker is never deleted: turned off it can't be sent any more, and stays in the chats it was sent in.
// The picture lives in the database (at most 384 x 384 WebP, a few KB), made again from what was uploaded.
import type { Express } from "express";
import { canUseChat, chatAudit } from "./ChatRoutes";
import { STICKER_SEEDS } from "./ChatStickerSeeds";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;
interface Deps {
  authenticateToken: any;
  requireAdmin: any;
  requireModule: (key: any) => any;
  requireModuleLayer: (moduleKey: any, layer: any) => any;
  hasModuleLayer: (user: any, moduleKey: any, layer: string) => Promise<boolean>;
  queryDB: QueryDB;
}
const MAX_BYTES = 1024 * 1024;
const SIDE = 384;

export async function ensureChatStickerSchema(dbPool: { query: (sql: string, params?: any[]) => Promise<any> }) {
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_stickers (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(60) NOT NULL,
        words VARCHAR(300) NOT NULL DEFAULT '',
        image MEDIUMBLOB NOT NULL,
        enabled TINYINT(1) NOT NULL DEFAULT 1,
        sent_count INT NOT NULL DEFAULT 0,
        created_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT fk_chat_stickers_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
    const [rows]: any = await dbPool.query("SELECT COUNT(*) AS n FROM chat_stickers");
    if (Number(rows?.[0]?.n) === 0) {
      for (const s of STICKER_SEEDS) await dbPool.query("INSERT INTO chat_stickers (name, words, image) VALUES (?, ?, ?)", [s.name, s.words, Buffer.from(s.webp, "base64")]);
    }
  } catch (err: any) {
    console.warn("⚠️ chat stickers schema: " + err.message);
  }
}

const clean = (v: any, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export function registerChatStickerRoutes(app: Express, { authenticateToken, requireAdmin, requireModule, requireModuleLayer, hasModuleLayer, queryDB }: Deps) {
  const manage = [authenticateToken, requireAdmin, requireModule("chat_reports"), requireModuleLayer("chat_reports", "manage_stickers")];

  // What the picker shows.
  app.get("/api/chat/stickers", authenticateToken, async (req: any, res) => {
    try {
      if (!(await canUseChat(queryDB, Number(req.user?.id)))) return res.status(403).json({ error: "Chat is not turned on for your account." });
      res.json({ stickers: (await queryDB("SELECT id, name, words FROM chat_stickers WHERE enabled = 1 ORDER BY id")) || [] });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The picture, also of one that was turned off (it is still in the chats). It never changes, so a device keeps it.
  app.get("/api/chat/stickers/:id(\\d+)/image", authenticateToken, async (req: any, res) => {
    try {
      if (!(await canUseChat(queryDB, Number(req.user?.id))) && !(await hasModuleLayer(req.user, "chat_reports", "manage_stickers"))) return res.status(403).json({ error: "Chat is not turned on for your account." });
      const r: any = ((await queryDB("SELECT image FROM chat_stickers WHERE id = ?", [Number(req.params.id)])) || [])[0];
      if (!r) return res.status(404).json({ error: "Sticker not found." });
      res.setHeader("Content-Type", "image/webp");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
      res.end(r.image);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Admin Panel -> Chat Reports: which of its two tabs this account may open.
  app.get("/api/chat-reports/access", authenticateToken, requireAdmin, requireModule("chat_reports"), async (req: any, res) => {
    try {
      const has = (layer: string) => hasModuleLayer(req.user, "chat_reports", layer);
      res.json({ reports: (await has("read")) || (await has("report_resolve")), stickers: await has("manage_stickers") });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/chat-reports/stickers", ...manage, async (_req: any, res) => {
    try {
      const rows = (await queryDB("SELECT s.id, s.name, s.words, s.enabled, s.sent_count, s.created_at, u.name AS by_name FROM chat_stickers s LEFT JOIN users u ON u.id = s.created_by ORDER BY s.id")) || [];
      res.json({ stickers: rows.map((r: any) => ({ ...r, enabled: !!Number(r.enabled), sent_count: Number(r.sent_count) })) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // { name, words?, image_base64 }
  app.post("/api/chat-reports/stickers", ...manage, async (req: any, res) => {
    try {
      const name = clean(req.body?.name, 60);
      if (!name) return res.status(400).json({ error: "Give the sticker a name." });
      const had: any[] = (await queryDB("SELECT id FROM chat_stickers WHERE name = ?", [name])) || [];
      if (had.length) return res.status(409).json({ error: "There is already a sticker with this name." });
      const raw = Buffer.from(String(req.body?.image_base64 || ""), "base64");
      if (!raw.length) return res.status(400).json({ error: "Choose a picture." });
      if (raw.length > MAX_BYTES) return res.status(413).json({ error: "The picture must be 1 MB or less." });
      let image: Buffer;
      try {
        const sharp = (await import("sharp")).default;
        const pic = sharp(raw, { limitInputPixels: 40_000_000 });
        if (!["png", "webp"].includes(String((await pic.metadata()).format))) return res.status(400).json({ error: "Use a PNG or WebP picture." });
        // Drawn again as a small WebP: nothing else that was in the file is kept.
        image = await pic.resize(SIDE, SIDE, { fit: "inside", withoutEnlargement: true }).webp({ quality: 88, alphaQuality: 95 }).toBuffer();
      } catch {
        return res.status(400).json({ error: "This picture could not be read. Use a PNG or WebP picture." });
      }
      const r: any = await queryDB("INSERT INTO chat_stickers (name, words, image, created_by) VALUES (?, ?, ?, ?)", [name, clean(req.body?.words, 300), image, req.user.id]);
      await chatAudit(queryDB, req.user.id, "sticker_added", null, { id: Number(r?.insertId), name });
      res.json({ success: true, id: Number(r?.insertId) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // { enabled }
  app.put("/api/chat-reports/stickers/:id(\\d+)", ...manage, async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      if (typeof req.body?.enabled !== "boolean") return res.status(400).json({ error: "Say if the sticker is on or off." });
      const r: any = ((await queryDB("SELECT id, name FROM chat_stickers WHERE id = ?", [id])) || [])[0];
      if (!r) return res.status(404).json({ error: "Sticker not found." });
      await queryDB("UPDATE chat_stickers SET enabled = ? WHERE id = ?", [req.body.enabled ? 1 : 0, id]);
      await chatAudit(queryDB, req.user.id, req.body.enabled ? "sticker_on" : "sticker_off", null, { id, name: r.name });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}
