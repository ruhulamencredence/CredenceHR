/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// The open chat's ⋮ -> Export chat: its messages as an Excel sheet, alone or in a ZIP with the photos and files.
//
//   GET /api/chat/rooms/:id/export/summary ?from&to          -> { messages, files, bytes, limits }
//   GET /api/chat/rooms/:id/export         ?from&to&files=1  -> the .xlsx, or the .zip (files=1)
//
// from / to are YYYY-MM-DD, both or neither (neither = all messages).
// Who has it: users.can_export_chat (Module Access -> Chat: export chat; off until given; a Superadmin always), and
// only for a chat the account is in. What goes in is what that account can see in the chat: nothing deleted, expired or
// removed for them. Every export is written in the Chat Data log (chat_audit, "chat_export").

import type { Express } from "express";
import fs from "fs";
import path from "path";
import { resolveChatPath } from "./chatFiles";
import { ZipWriter, zipLength } from "./zipStore";
import { wordsOf } from "./src/lib/chatFormat";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;

export const EXPORT_LIMITS = { messages: 50000, files: 5000, bytes: 1024 * 1024 * 1024 };
// One export per person at a time, and this many on the whole server.
const AT_ONCE = 2;
const running = new Set<number>();

const isDate = (s: any) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const breathe = () => new Promise<void>((r) => setImmediate(r));
// Letters (Bangla too) and digits; everything else becomes a dash.
const slug = (s: unknown, max: number) =>
  Array.from(String(s || "").normalize("NFC").replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "")).slice(0, max).join("");

// ---- the Excel sheet --------------------------------------------------------
// Written by hand (not with SheetJS): links, a heading row that stays, wrapped text, and in small steps so a long chat
// never holds the server up. Text cells are plain text, so a message starting with "=" is never a formula.
export interface SheetRow { at: string; sender: string; code: string; text: string; file: string; link: boolean }
const xml = (s: string) =>
  Array.from(s)
    .slice(0, 32000)
    .join("")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = "http://schemas.openxmlformats.org";

export async function chatSheet(rows: SheetRow[]): Promise<Buffer> {
  const cell = (c: string, n: number, s: string, style: number) => (s ? `<c r="${c}${n}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(s)}</t></is></c>` : "");
  const parts: string[] = [
    `${HEAD}<worksheet xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${[12, 9, 24, 14, 70, 52].map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData><row r="1">${["Date", "Time", "Sender", "Employee ID", "Message", "File"].map((h, i) => cell("ABCDEF"[i], 1, h, 1)).join("")}</row>`,
  ];
  const links: string[] = [];
  const rels: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const n = i + 2;
    // "2026-12-28 20:51:07" -> Excel's day number and part of a day: real dates, so they sort and filter.
    const day = Date.parse(`${r.at.slice(0, 10)}T00:00:00Z`) / 86400000 + 25569;
    const [h, m, sec] = r.at.slice(11, 19).split(":").map(Number);
    parts.push(
      `<row r="${n}"><c r="A${n}" s="2"><v>${day}</v></c><c r="B${n}" s="3"><v>${(h * 3600 + m * 60 + (sec || 0)) / 86400}</v></c>${cell("C", n, r.sender, 4)}${cell("D", n, r.code, 4)}${cell("E", n, r.text, 4)}${cell("F", n, r.file, r.link ? 5 : 4)}</row>`
    );
    if (r.link) {
      links.push(`<hyperlink ref="F${n}" r:id="f${n}"/>`);
      rels.push(`<Relationship Id="f${n}" Type="${NS}/officeDocument/2006/relationships/hyperlink" Target="Files/${encodeURIComponent(r.file)}" TargetMode="External"/>`);
    }
    if (i % 1000 === 999) await breathe();
  }
  parts.push(`</sheetData><autoFilter ref="A1:F${rows.length + 1}"/>${links.length ? `<hyperlinks>${links.join("")}</hyperlinks>` : ""}</worksheet>`);
  const font = (extra: string) => `<font>${extra}<sz val="11"/>`;
  const styles = `${HEAD}<styleSheet xmlns="${NS}/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="dd\\-mm\\-yyyy"/><numFmt numFmtId="165" formatCode="hh:mm"/></numFmts><fonts count="3">${font("")}<name val="Calibri"/></font>${font("<b/>")}<color rgb="FFFFFFFF"/><name val="Calibri"/></font>${font("<u/>")}<color rgb="FF1D4ED8"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F6F43"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6">${[
    [0, 0, 0], [0, 1, 2], [164, 0, 0], [165, 0, 0], [0, 0, 0], [0, 2, 0],
  ].map(([f, t, l]) => `<xf numFmtId="${f}" fontId="${t}" fillId="${l}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>`).join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const out: Buffer[] = [];
  const z = new ZipWriter((b) => void out.push(b));
  const ct = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const text = async (name: string, s: string) => z.add(name, Buffer.from(s), true);
  await text("[Content_Types].xml", `${HEAD}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${ct}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${ct}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${ct}.styles+xml"/></Types>`);
  await text("_rels/.rels", `${HEAD}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  await text("xl/workbook.xml", `${HEAD}<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets><sheet name="Messages" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">Messages!$A$1:$F$${rows.length + 1}</definedName></definedNames></workbook>`);
  await text("xl/_rels/workbook.xml.rels", `${HEAD}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${NS}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  await text("xl/styles.xml", styles);
  await text("xl/worksheets/sheet1.xml", parts.join(""));
  if (rels.length) await text("xl/worksheets/_rels/sheet1.xml.rels", `${HEAD}<Relationships xmlns="${NS}/package/2006/relationships">${rels.join("")}</Relationships>`);
  await z.end();
  return Buffer.concat(out);
}

// ---- routes -------------------------------------------------------------------
export function registerChatExportRoutes(
  app: Express,
  deps: {
    authenticateToken: any;
    requireChat: any;
    queryDB: QueryDB;
    canOpen: (roomId: number, user: any) => Promise<boolean>;
    audit: (actorId: number, action: string, roomId: number, detail: unknown) => Promise<void>;
  }
) {
  const { queryDB } = deps;
  // The switch, the chat and the dates: the same for both routes.
  const gate = async (req: any, res: any, next: any) => {
    try {
      const r: any = ((await queryDB("SELECT role, can_export_chat FROM users WHERE id = ?", [req.user.id])) || [])[0];
      if (r?.role !== "superadmin" && !Number(r?.can_export_chat)) return res.status(403).json({ error: "Export chat is not turned on for your account.", code: "CHAT_EXPORT_NOT_ALLOWED" });
      const roomId = Number(req.params.id);
      if (!(await deps.canOpen(roomId, req.user))) return res.status(403).json({ error: "You are not in this chat." });
      const { from, to } = req.query || {};
      if (from || to) {
        if (!isDate(from) || !isDate(to)) return res.status(400).json({ error: "Choose both dates." });
        if (from > to) return res.status(400).json({ error: "The From date is after the To date." });
      }
      // As in the chat itself: what this account can see there. "X added Y" lines are left out.
      req.exp = {
        roomId,
        from: from || null,
        to: to || null,
        where: `cm.room_id = ? AND cm.deleted_at IS NULL AND cm.unsent_at IS NULL AND cm.message_type <> 'system' AND (cm.expires_at IS NULL OR cm.expires_at > NOW())
          AND NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = ?)${from ? " AND cm.created_at >= ? AND cm.created_at < DATE_ADD(?, INTERVAL 1 DAY)" : ""}`,
        params: [roomId, req.user.id, ...(from ? [from, to] : [])],
      };
      next();
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };
  const count = async (x: any) => {
    const n: any = ((await queryDB(`SELECT COUNT(*) AS n, SUM(cm.attachment_path IS NOT NULL OR cm.attachment_data IS NOT NULL) AS f FROM chat_messages cm WHERE ${x.where}`, x.params)) || [])[0] || {};
    return { messages: Number(n.n || 0), files: Number(n.f || 0) };
  };
  // Sizes come from the disk: null when a file is no longer there.
  const sizes = async (list: { attachment_path: string | null; old_bytes: any }[]) => {
    const out: (number | null)[] = [];
    for (let i = 0; i < list.length; i += 50) {
      out.push(
        ...(await Promise.all(
          list.slice(i, i + 50).map(async (r) => {
            if (!r.attachment_path) return Number(r.old_bytes || 0) || null;
            const f = resolveChatPath(r.attachment_path);
            return f ? ((await fs.promises.stat(f).catch(() => null))?.size ?? null) : null;
          })
        ))
      );
    }
    return out;
  };
  const tooMany = (c: { messages: number; files: number }, withFiles: boolean) =>
    c.messages > EXPORT_LIMITS.messages
      ? `This is ${c.messages.toLocaleString("en-US")} messages. Up to ${EXPORT_LIMITS.messages.toLocaleString("en-US")} can be exported at a time: choose fewer days.`
      : withFiles && c.files > EXPORT_LIMITS.files
        ? `This is ${c.files.toLocaleString("en-US")} files. Up to ${EXPORT_LIMITS.files.toLocaleString("en-US")} can be exported at a time: choose fewer days, or Messages only.`
        : "";
  const TOO_BIG = "This is more than 1 GB of files. Choose fewer days, or Messages only.";

  app.get("/api/chat/rooms/:id/export/summary", deps.authenticateToken, deps.requireChat, gate, async (req: any, res) => {
    try {
      const x = req.exp;
      const c = await count(x);
      let bytes: number | null = null;
      if (c.files <= EXPORT_LIMITS.files) {
        const rows: any[] = (await queryDB(`SELECT cm.attachment_path, LENGTH(cm.attachment_data) AS old_bytes FROM chat_messages cm WHERE ${x.where} AND (cm.attachment_path IS NOT NULL OR cm.attachment_data IS NOT NULL)`, x.params)) || [];
        bytes = (await sizes(rows)).reduce<number>((a, b) => a + (b || 0), 0);
      }
      res.json({ ...c, bytes, blockedMessages: tooMany(c, false), blockedFiles: tooMany(c, true) || (bytes !== null && bytes > EXPORT_LIMITS.bytes ? TOO_BIG : "") });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/chat/rooms/:id/export", deps.authenticateToken, deps.requireChat, gate, async (req: any, res) => {
    const me = Number(req.user.id);
    if (running.has(me)) return res.status(429).json({ error: "Your last export is still being made. Try again when it is done." });
    if (running.size >= AT_ONCE) return res.status(429).json({ error: "Other exports are being made now. Try again in a minute." });
    running.add(me);
    try {
      const x = req.exp;
      const withFiles = req.query.files === "1";
      const c = await count(x);
      if (!c.messages) return res.status(404).json({ error: "There are no messages in these dates." });
      const no = tooMany(c, withFiles);
      if (no) return res.status(413).json({ error: no });

      // The messages, in batches.
      const rows: any[] = [];
      for (let last = 0; ; ) {
        const part: any[] =
          (await queryDB(
            `SELECT cm.id, cm.sender_id, u.name AS sender, cm.created_at, cm.message_type, cm.content, cm.payload, cm.attachment_filename, cm.attachment_mimetype, cm.attachment_path, LENGTH(cm.attachment_data) AS old_bytes
               FROM chat_messages cm JOIN users u ON u.id = cm.sender_id WHERE ${x.where} AND cm.id > ? ORDER BY cm.id LIMIT 2000`,
            [...x.params, last]
          )) || [];
        rows.push(...part);
        if (part.length < 2000) break;
        last = Number(part[part.length - 1].id);
      }
      const chunks = <T,>(list: T[]) => Array.from({ length: Math.ceil(list.length / 500) }, (_, i) => list.slice(i * 500, i * 500 + 500));
      const codes = new Map<number, string>();
      for (const ids of chunks([...new Set(rows.map((r) => Number(r.sender_id)))]))
        for (const e of (await queryDB(`/*unscoped*/ SELECT user_id, employee_id FROM all_employees WHERE user_id IN (${ids.map(() => "?").join(",")}) ORDER BY id DESC`, ids).catch(() => [])) || [])
          codes.set(Number(e.user_id), String(e.employee_id || ""));
      const polls = new Map<number, string[]>();
      for (const ids of chunks(rows.filter((r) => r.message_type === "poll").map((r) => Number(r.id))))
        for (const o of (await queryDB(`SELECT o.message_id, o.text, (SELECT COUNT(*) FROM chat_poll_votes v WHERE v.option_id = o.id) AS votes FROM chat_poll_options o WHERE o.message_id IN (${ids.map(() => "?").join(",")}) ORDER BY o.message_id, o.position, o.id`, ids).catch(() => [])) || [])
          polls.set(Number(o.message_id), [...(polls.get(Number(o.message_id)) || []), `${o.text}: ${Number(o.votes)}`]);

      const words = (r: any): string => {
        if (r.message_type === "poll") return [`Poll: ${r.content || ""}`, ...(polls.get(Number(r.id)) || [])].join("\n");
        if (r.message_type === "location") {
          try {
            const p = JSON.parse(r.payload);
            return `Location: https://maps.google.com/?q=${Number(p.lat)},${Number(p.lng)}`;
          } catch {
            return "Location";
          }
        }
        return wordsOf(r);
      };
      const attached = rows.filter((r) => r.attachment_path || r.old_bytes);
      const found = await sizes(attached);
      const nameOf = new Map<any, string>();
      const send: { row: any; name: string; size: number }[] = [];
      const pad = String(attached.length).length;
      attached.forEach((r, i) => {
        const at = String(r.created_at);
        const own = String(r.attachment_filename || "");
        const ext = (path.extname(String(r.attachment_path || "")) || path.extname(own) || `.${String(r.attachment_mimetype || "").split("/")[1] || "bin"}`).toLowerCase().replace(/[^.a-z0-9]/g, "").slice(0, 9);
        // A document keeps its own name too; a photo's is only a camera number.
        const title = r.message_type === "file" ? slug(path.basename(own, path.extname(own)), 40) : "";
        const name = `${at.slice(0, 10)}_${at.slice(11, 16).replace(":", "")}_${slug(r.sender, 30) || "sender"}_${String(i + 1).padStart(pad, "0")}${title ? `_${title}` : ""}${ext}`;
        const size = found[i];
        nameOf.set(r, !withFiles ? own || name : size == null ? `${own || name} (no longer on the server)` : name);
        if (withFiles && size != null) send.push({ row: r, name, size });
      });
      const total = send.reduce((a, f) => a + f.size, 0);
      if (total > EXPORT_LIMITS.bytes) return res.status(413).json({ error: TOO_BIG });
      const linked = new Set(send.map((f) => f.row));
      const sheet = await chatSheet(
        rows.map((r) => ({ at: String(r.created_at), sender: String(r.sender || ""), code: codes.get(Number(r.sender_id)) || "", text: words(r), file: nameOf.get(r) || "", link: linked.has(r) }))
      );

      const room: any = ((await queryDB("SELECT type, title FROM chat_rooms WHERE id = ?", [x.roomId])) || [])[0] || {};
      const title =
        room.type === "direct"
          ? String(((await queryDB("SELECT u.name FROM chat_room_members m JOIN users u ON u.id = m.user_id WHERE m.room_id = ? AND m.user_id <> ? LIMIT 1", [x.roomId, me])) || [])[0]?.name || "Chat")
          : String(room.title || "Chat");
      await deps.audit(me, "chat_export", x.roomId, { chat: title, from: x.from || "start", to: x.to || "now", messages: rows.length, files: withFiles ? send.length : 0 });

      const file = `${slug(title, 60) || "Chat"}_${x.from ? `${x.from}_to_${x.to}` : "all"}.${withFiles ? "zip" : "xlsx"}`;
      res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(file)}`);
      res.setHeader("Cache-Control", "no-store");
      if (!withFiles) {
        res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        return res.send(sheet);
      }
      const inZip = [{ name: "Messages.xlsx", size: sheet.length }, ...send.map((f) => ({ name: `Files/${f.name}`, size: f.size }))];
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Length", String(zipLength(inZip)));
      // The person closed the page or lost the connection: stop reading files.
      const gone = () => res.destroyed || !res.writable;
      const zip = new ZipWriter(async (b) => {
        if (gone()) throw new Error("gone");
        if (!res.write(b))
          await new Promise<void>((ok) => {
            const go = () => {
              res.off("drain", go);
              res.off("close", go);
              ok();
            };
            res.on("drain", go);
            res.on("close", go);
          });
      });
      await zip.add("Messages.xlsx", sheet);
      for (const f of send) {
        if (gone()) return;
        const full = f.row.attachment_path ? resolveChatPath(f.row.attachment_path) : null;
        const data: Buffer = full ? await fs.promises.readFile(full) : Buffer.from((((await queryDB("SELECT attachment_data FROM chat_messages WHERE id = ?", [f.row.id])) || [])[0] || {}).attachment_data || "");
        // Not the size promised in Content-Length (deleted or changed this second): break off rather than send a bad ZIP.
        if (data.length !== f.size) throw new Error("A file changed while it was being exported.");
        await zip.add(`Files/${f.name}`, data);
      }
      await zip.end();
      res.end();
    } catch (err: any) {
      if (res.headersSent) res.destroy();
      else res.status(500).json({ error: err.message });
    } finally {
      running.delete(me);
    }
  });
}
