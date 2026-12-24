/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat attachments live in a folder on the server, not in the database.
// The database keeps only `chat_messages.attachment_path`, e.g.
// "image/2026/11/9f2c…e1.jpg": the first part says which folder (voice,
// image, video, document) and the rest is relative to that folder, so the
// folders can be moved by changing .env alone.
//
//   CHAT_ATTACHMENT_DIR   the main folder (default: ./uploads/chat). Inside
//                         it: voice/, image/, video/, document/.
//   CHAT_VOICE_DIR, CHAT_IMAGE_DIR, CHAT_VIDEO_DIR, CHAT_DOCUMENT_DIR
//                         optional: put one kind somewhere else.
//
// File names on disk are random (never the name the sender gave), and every
// path is checked to stay inside its folder. The folders are not served by
// the web server: a file is only sent by GET /api/chat/messages/:id/attachment
// to a member of that chat.

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { Transform } from "stream";
import { pipeline } from "stream/promises";

export type ChatFileKind = "voice" | "image" | "video" | "document";
const KINDS: ChatFileKind[] = ["voice", "image", "video", "document"];
const ENV_OF: Record<ChatFileKind, string> = {
  voice: "CHAT_VOICE_DIR",
  image: "CHAT_IMAGE_DIR",
  video: "CHAT_VIDEO_DIR",
  document: "CHAT_DOCUMENT_DIR"
};

export function chatRootDir(): string {
  return path.resolve(process.env.CHAT_ATTACHMENT_DIR?.trim() || path.join(process.cwd(), "uploads", "chat"));
}

export function chatKindDir(kind: ChatFileKind): string {
  const own = process.env[ENV_OF[kind]]?.trim();
  return path.resolve(own || path.join(chatRootDir(), kind));
}

export function chatFileKind(mimetype: string | null | undefined, messageType?: string | null): ChatFileKind {
  const m = String(mimetype || "").toLowerCase();
  if (m.startsWith("audio/") || messageType === "audio") return "voice";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("image/") || messageType === "image") return "image";
  return "document";
}

// A short, safe extension: from the sender's file name if it is plain
// letters/digits, else from the type; never anything with a slash or dot.
function extensionFor(filename: string | null | undefined, mimetype: string | null | undefined): string {
  const fromName = path.extname(String(filename || "")).slice(1).toLowerCase();
  if (/^[a-z0-9]{1,8}$/.test(fromName)) return fromName;
  const sub = String(mimetype || "").toLowerCase().split("/")[1]?.split(";")[0] || "";
  const clean = sub.replace(/^x-/, "").replace(/[^a-z0-9]/g, "");
  return clean.slice(0, 8) || "bin";
}

// The file on disk for a stored path, or null when the path is not one we
// wrote (unknown folder, "..", absolute…).
export function resolveChatPath(stored: string | null | undefined): string | null {
  if (!stored) return null;
  const parts = String(stored).split("/");
  const kind = parts.shift() as ChatFileKind;
  if (!KINDS.includes(kind) || !parts.length || parts.some((p) => !p || p === "." || p === "..")) return null;
  const base = chatKindDir(kind);
  const full = path.resolve(base, ...parts);
  return full.startsWith(base + path.sep) ? full : null;
}

// Writes the file and returns the path to keep in the database.
export async function saveChatFile(buffer: Buffer, mimetype: string | null | undefined, filename: string | null | undefined, messageType?: string | null): Promise<string> {
  const kind = chatFileKind(mimetype, messageType);
  const now = new Date();
  const rel = [String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, "0"), `${crypto.randomBytes(16).toString("hex")}.${extensionFor(filename, mimetype)}`];
  const dir = path.join(chatKindDir(kind), rel[0], rel[1]);
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(path.join(dir, rel[2]), buffer, { flag: "wx" });
  return [kind, ...rel].join("/");
}

// ---- uploads are streamed, never held whole in memory ----------------------------------------------
// The body of an upload goes straight to a temp file (CHAT_ATTACHMENT_DIR/tmp) while it arrives, with the size cap
// enforced on the way in; once the message is accepted the file is moved into its folder under a random name.
export function chatTempDir(): string {
  return path.join(chatRootDir(), "tmp");
}

export class UploadTooBig extends Error {
  code = "TOO_BIG";
  constructor() {
    super("Attachment is too big.");
  }
}

export async function streamToChatTemp(source: NodeJS.ReadableStream, maxBytes: number): Promise<{ path: string; size: number }> {
  await fs.promises.mkdir(chatTempDir(), { recursive: true });
  const file = path.join(chatTempDir(), `${Date.now()}-${crypto.randomBytes(12).toString("hex")}.part`);
  let size = 0;
  const counter = new Transform({
    transform(chunk, _enc, cb) {
      size += chunk.length;
      if (size > maxBytes) return cb(new UploadTooBig());
      cb(null, chunk);
    }
  });
  try {
    await pipeline(source, counter, fs.createWriteStream(file, { flags: "wx" }));
  } catch (err) {
    await fs.promises.unlink(file).catch(() => {});
    throw err;
  }
  return { path: file, size };
}

// Moves a finished temp file into its folder; returns the path to keep in the database (like saveChatFile).
export async function adoptChatTempFile(tmp: string, mimetype: string | null | undefined, filename: string | null | undefined, messageType?: string | null): Promise<string> {
  const kind = chatFileKind(mimetype, messageType);
  const now = new Date();
  const rel = [String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, "0"), `${crypto.randomBytes(16).toString("hex")}.${extensionFor(filename, mimetype)}`];
  const dir = path.join(chatKindDir(kind), rel[0], rel[1]);
  await fs.promises.mkdir(dir, { recursive: true });
  const dest = path.join(dir, rel[2]);
  try {
    await fs.promises.rename(tmp, dest);
  } catch (err: any) {
    if (err?.code !== "EXDEV") throw err;
    // The kind's folder is on another disk: copy, then remove the temp file.
    await fs.promises.copyFile(tmp, dest, fs.constants.COPYFILE_EXCL);
    await fs.promises.unlink(tmp).catch(() => {});
  }
  return [kind, ...rel].join("/");
}

// A temp file whose upload was cut off (or whose message was refused) is removed by its request; this catches
// the ones left by a crash.
export async function sweepChatTemp(olderThanMs = 60 * 60 * 1000): Promise<number> {
  let n = 0;
  try {
    for (const f of await fs.promises.readdir(chatTempDir())) {
      const full = path.join(chatTempDir(), f);
      const st = await fs.promises.stat(full).catch(() => null);
      if (st?.isFile() && Date.now() - st.mtimeMs > olderThanMs) {
        await fs.promises.unlink(full).catch(() => {});
        n++;
      }
    }
  } catch {
    // no temp folder yet
  }
  return n;
}

// Removes a file once no message points at it any more (a forwarded copy
// shares the same file), nor a copy in the deleted message archive (ChatArchive.ts).
export async function removeChatFileIfUnused(queryDB: (sql: string, params?: any[]) => Promise<any>, stored: string | null | undefined): Promise<void> {
  const full = resolveChatPath(stored);
  if (!full) return;
  const still: any[] = (await queryDB("SELECT 1 FROM chat_messages WHERE attachment_path = ? LIMIT 1", [stored])) || [];
  if (still.length) return;
  // Cannot tell: keep the file.
  const kept: any[] = (await queryDB("/*unscoped*/ SELECT 1 FROM chat_deleted_archive WHERE attachment_path = ? LIMIT 1", [stored]).catch(() => [{}])) || [];
  if (kept.length) return;
  await fs.promises.unlink(full).catch(() => {});
  // Its small copy (chat_attachment_thumbs) goes with it.
  const t: any[] = (await queryDB("SELECT thumb_path FROM chat_attachment_thumbs WHERE attachment_path = ?", [stored]).catch(() => [])) || [];
  for (const r of t) {
    const tf = resolveChatPath(r.thumb_path);
    if (tf) await fs.promises.unlink(tf).catch(() => {});
  }
  if (t.length) await queryDB("DELETE FROM chat_attachment_thumbs WHERE attachment_path = ?", [stored]).catch(() => {});
}

// One-time move of attachments saved in the database before this change:
// each is written to its folder, the row gets the path and its blob is
// cleared. Runs in the background a few at a time; with several server
// processes only the one holding the MySQL lock does it. A row whose file
// cannot be written keeps its blob and is still served from the database.
export async function moveOldChatAttachments(dbPool: any): Promise<void> {
  if (!dbPool) return;
  let conn: any;
  try {
    conn = await dbPool.getConnection();
    const [[lock]]: any = await conn.query("SELECT GET_LOCK('credence_chat_files_move', 0) AS got");
    if (!lock?.got) return;
    let moved = 0;
    let failed = 0;
    let lastId = 0;
    for (;;) {
      const [rows]: any = await conn.query(
        "SELECT id, message_type, attachment_filename, attachment_mimetype, attachment_data FROM chat_messages WHERE attachment_data IS NOT NULL AND attachment_path IS NULL AND id > ? ORDER BY id LIMIT 20",
        [lastId]
      );
      if (!rows.length) break;
      for (const r of rows) {
        lastId = r.id;
        try {
          const buf: Buffer = Buffer.isBuffer(r.attachment_data) ? r.attachment_data : Buffer.from(r.attachment_data);
          const stored = await saveChatFile(buf, r.attachment_mimetype, r.attachment_filename, r.message_type);
          const [res]: any = await conn.query("UPDATE chat_messages SET attachment_path = ?, attachment_data = NULL WHERE id = ? AND attachment_path IS NULL", [stored, r.id]);
          if (!res?.affectedRows) await fs.promises.unlink(resolveChatPath(stored)!).catch(() => {});
          else moved++;
        } catch {
          failed++;
        }
      }
    }
    if (moved || failed) console.log(`📁 Chat attachments moved to ${chatRootDir()}: ${moved}${failed ? `, ${failed} left in the database (folder not writable?)` : ""}`);
    await conn.query("SELECT RELEASE_LOCK('credence_chat_files_move')");
  } catch (err: any) {
    console.warn("⚠️ Could not move chat attachments to the folder: " + err.message);
  } finally {
    conn?.release?.();
  }
}
