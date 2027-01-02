/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat (Direct messages / Group chat / Community — WhatsApp-style) — split
// into its own file from day one, same reasoning as BillClaimRoutes.ts
// / AssetManagementRoutes.ts: server.ts is already huge, so this stays out as
// its own module, registered from inside startServer() via
// registerChatRoutes(), reusing that request's authenticateToken/queryDB
// rather than a second Express app or DB connection. The real-time half
// (Socket.IO) is wired separately via setupChatSocket() on the same
// http.Server instance server.ts already creates for Vite's HMR — see the
// call site there for why sharing one server/port matters on the APK.
//
// Data model:
//   chat_rooms         — one row per conversation. type='direct' is always
//                        exactly 2 members (see findOrCreateDirectRoom);
//                        'group' and 'community' can have any number.
//                        parent_room_id links a 'group' under a 'community'
//                        (WhatsApp Community's sub-groups) — null for a
//                        standalone group or a community itself.
//   chat_room_members  — membership + role ('admin' can add/remove members,
//                        promote/demote, and attach sub-groups; 'member'
//                        just participates). A room's creator is auto-added
//                        as 'admin'.
//   chat_messages      — text/image/file. Attachments use the same
//                        base64 -> LONGBLOB pattern as every other upload in
//                        this app (see profileRoutes.ts's /api/profile/photo)
//                        — no multipart/multer anywhere else, so this
//                        doesn't introduce a second upload mechanism.
//   chat_room_reads    — ONE row per (room, user) holding the highest
//                        message id that account has read, not one row per
//                        message per recipient (which would explode row
//                        count in a busy group). A message is "read" by
//                        someone once their row's last_read_message_id is
//                        >= that message's id — same double-tick UX as
//                        WhatsApp, much cheaper to store.
//
// Real-time vs REST split: text messages go over the socket 'send_message'
// event for lowest latency. Image/file messages always go through the REST
// POST (which already accepts up to 25mb JSON bodies — see server.ts's
// express.json({limit:"25mb"})) rather than over the socket, so Socket.IO's
// default per-message buffer size never needs raising. Either path ends up
// broadcasting the same 'receive_message' event to every socket in
// `room:<id>`, via the one shared insertChatMessage() helper below.

import express, { type Express } from "express";
import { checkSession } from "./SessionSecurity";
import type { Server as SocketIOServer } from "socket.io";
import jwt from "jsonwebtoken";
import { sendPushToRoomMembers, sendPushToUserIds } from "./PushNotificationService";
import { accountOnboarding } from "./OnboardingSelfServiceRoutes";
import { fetchLinkPreview, checkUrl, linkHash, type LinkPreview } from "./LinkPreviewService";
import { HELD_SQL, archiveChatMessages, ensureChatArchiveSchema, sweepChatArchive } from "./ChatArchive";
import { saveChatFile, resolveChatPath, removeChatFileIfUnused, moveOldChatAttachments, streamToChatTemp, adoptChatTempFile, sweepChatTemp, UploadTooBig } from "./chatFiles";
import fs from "fs";
import crypto from "crypto";
import { runsBackgroundJobs } from "./jobRunner";
import { currentAppMask } from "./AppAccess";
import { loadBranchIndex, placeOf } from "./EmployeeFilters";
import { registerSelectChatsRoutes } from "./ChatSelectChats";
import { ensureQuickRepliesSchema, registerQuickReplyRoutes } from "./ChatQuickReplies";
import { autoReplyFor, ensureAutoReplySchema, registerAutoReplyRoutes } from "./ChatAutoReply";
import { keepMentions } from "./src/lib/chatMentions";
import { BATCH_ID, batchOf, sentTogether } from "./src/lib/chatPhotoBatch";
import { registerChatExportRoutes } from "./ChatExport";
import { hasFormat, isFormatted, stripFormat, wordsOf } from "./src/lib/chatFormat";

interface ChatRouteDeps {
  authenticateToken: any;
  queryDB: (sql: string, params?: any[]) => Promise<any>;
}

// Push notifications (Android, via Firebase Cloud Messaging) — see
// PushNotificationService.ts (getFirebaseApp/sendPushToRoomMembers, shared
// with Alerts.ts) for the setup steps and the "entirely optional" no-op
// behavior when FIREBASE_SERVICE_ACCOUNT_JSON isn't set.

// Fire-and-forget from both the REST POST /messages route and the socket
// 'send_message' handler right after a message is persisted+broadcast —
// never awaited there, so a slow/failed push never delays message delivery
// to the people actually online.
/**
 * Who a group message names: "@Full Name" of a member, and — only when the message was stored as an accepted
 * "@all" (payload {"all":1}, decided in insertChatMessage) — every member except the sender. Exported for the test.
 */
export async function mentionedIdsFor(queryDB: ChatRouteDeps["queryDB"], message: any): Promise<number[]> {
  if (!message?.content || !String(message.content).includes("@")) return [];
  const members: any[] = (await queryDB("SELECT u.id, u.name FROM chat_room_members m JOIN users u ON u.id = m.user_id WHERE m.room_id = ?", [message.room_id]).catch(() => [])) || [];
  return namedAmong(message, members);
}
// The same, for members already read (the chat list asks for many messages of one chat).
function namedAmong(message: any, members: { id: any; name: string }[]): number[] {
  let payload: any = null;
  try {
    payload = JSON.parse(message.payload || "null");
  } catch {
    payload = null;
  }
  if (payload?.all) return members.map((n) => Number(n.id)).filter((id) => id !== Number(message.sender_id));
  const ids = new Set<number>();
  // People the sender picked from the list: by id, checked when the message was stored (members of this room, named in the text).
  if (Array.isArray(payload?.mentions)) for (const id of payload.mentions) if (members.some((m) => Number(m.id) === Number(id))) ids.add(Number(id));
  // A name typed by hand ("@Rahim Uddin"): matched by the longest name first, so "@Rahim Uddin" is not also "@Rahim"; a name shared
  // by two members is never guessed (the picker is how to name one of them); the name must end there (not "@Rahimul" for "Rahim").
  for (const id of namesInText(String(message.content), members)) ids.add(id);
  return [...ids];
}
// The members of a chat, for the names in a message (src/lib/chatMentions.ts).
const roomPeople = async (queryDB: ChatRouteDeps["queryDB"], roomId: number): Promise<{ id: number; name: string }[]> =>
  (((await queryDB("SELECT u.id, u.name FROM chat_room_members m JOIN users u ON u.id = m.user_id WHERE m.room_id = ?", [roomId])) as any[]) || []).map((r) => ({ id: Number(r.id), name: String(r.name || "") }));
const tidyName = (s: any) => String(s ?? "").replace(/\s+/g, " ").trim();
// Members whose "@Full Name" is written in the text, each name matching only if it is unique among the members.
export function namesInText(content: string, members: { id: any; name: string }[]): number[] {
  const byName = new Map<string, number[]>();
  // A record's double or trailing space is not in the text (ChatMessageParts.tsx mentionName).
  for (const m of members) if (tidyName(m.name)) byName.set(tidyName(m.name), [...(byName.get(tidyName(m.name)) || []), Number(m.id)]);
  const out: number[] = [];
  let text = content.replace(/\s+/g, " ");
  for (const name of [...byName.keys()].sort((a, b) => b.length - a.length)) {
    const token = `@${name}`;
    let at = 0;
    let found = false;
    for (;;) {
      const k = text.indexOf(token, at);
      if (k < 0) break;
      const next = text.slice(k + token.length, k + token.length + 1);
      if (next && /[\p{L}\p{N}]/u.test(next)) {
        at = k + 1;
        continue;
      }
      found = true;
      text = text.slice(0, k) + " ".repeat(token.length) + text.slice(k + token.length);
      at = k + token.length;
    }
    const ids = byName.get(name)!;
    if (found && ids.length === 1) out.push(ids[0]);
  }
  return out;
}

// `missedCall`: a missed call's line — told also in an archived chat.
export async function notifyNewMessage(queryDB: ChatRouteDeps["queryDB"], message: any, missedCall = false): Promise<void> {
  try {
    if (message.message_type === "system") return;
    const roomRows = await queryDB("SELECT type, title FROM chat_rooms WHERE id = ?", [message.room_id]);
    const room = roomRows[0];
    if (!room) return;
    const isGroup = room.type !== "direct";
    // "@Name" / "@all" in a group: those members hear about it even if they muted the group.
    const mentioned = isGroup ? await mentionedIdsFor(queryDB, message) : [];
    const bodyText =
      message.message_type === "image"
        ? "📷 Photo"
        : message.message_type === "poll"
        ? `📊 Poll: ${message.content || ""}`
        : message.message_type === "location"
        ? "📍 Location"
        : message.message_type === "contact"
        ? `👤 ${message.content || "Contact"}`
        : message.message_type === "video"
        ? "🎥 Video"
        : message.message_type === "audio"
        ? "🎤 Voice message"
        : message.message_type === "file"
        ? `📎 ${message.attachment_filename || "File"}`
        : wordsOf(message);
    const title = isGroup ? room.title || "Group" : message.sender_name;
    const body = isGroup ? `${message.sender_name}: ${bodyText}` : bodyText;
    await sendPushToRoomMembers(
      queryDB,
      message.room_id,
      message.sender_id,
      title,
      body,
      {
        roomId: String(message.room_id),
        messageId: String(message.id)
      },
      mentioned,
      // For phones that draw the notification themselves (ChatNotify.java): the chat's name, who wrote, and the line
      // without the "Sender: " prefix — the app lays a group chat out as a conversation.
      {
        roomTitle: String(title || ""),
        isGroup: isGroup ? "1" : "0",
        sender: String(message.sender_name || ""),
        senderId: String(message.sender_id || ""),
        text: String(bodyText || "")
      },
      // An archived chat is quiet, except for a missed call and a reply to this member's own message.
      missedCall ? "all" : message.reply_to_sender_id ? [Number(message.reply_to_sender_id)] : []
    );
  } catch {
    // Best-effort — see sendPushToRoomMembers; a push failure never affects
    // the message itself, which is already delivered via Socket.IO/REST.
  }
}

/**
 * A push to the AUTHOR of a message when someone reacts to it (Module Access -> Chat: notification options, off by
 * default). Skips: own message, a muted, archived or "Mentions only" chat, an author without the switch or without Chat, and
 * the same person reacting to the same message again within 10 minutes (taking it off and putting it back is not news).
 * Best-effort — never affects the reaction itself. Exported for the test.
 */
const reactionPushSeen = new Map<string, number>();
export async function notifyReaction(queryDB: (sql: string, params?: any[]) => Promise<any>, msg: any, reactorId: number, emoji: string): Promise<boolean> {
  try {
    const authorId = Number(msg.sender_id);
    if (!authorId || authorId === reactorId || msg.message_type === "system") return false;
    const key = `${msg.id}:${reactorId}`;
    const now = Date.now();
    if ((reactionPushSeen.get(key) || 0) > now - 10 * 60 * 1000) return false;
    const rows: any[] = (await queryDB(
      `SELECT u.id FROM users u
        JOIN chat_room_members m ON m.user_id = u.id AND m.room_id = ?
        LEFT JOIN chat_room_settings st ON st.user_id = u.id AND st.room_id = m.room_id
       WHERE u.id = ? AND (u.role = 'superadmin' OR (COALESCE(u.can_use_chat, 1) <> 0 AND u.can_use_chat_notify_options = 1))
         AND COALESCE(st.muted_until, '1970-01-01') <= NOW() AND COALESCE(st.notify_mode, 'all') = 'all' AND COALESCE(st.archived, 0) = 0`,
      [msg.room_id, authorId]
    )) || [];
    if (!rows.length) return false;
    if (reactionPushSeen.size > 5000) for (const [k, t] of reactionPushSeen) if (t < now - 10 * 60 * 1000) reactionPushSeen.delete(k);
    reactionPushSeen.set(key, now);
    const preview = msg.message_type === "image" ? "📷 Photo" : msg.message_type === "video" ? "🎥 Video" : msg.message_type === "audio" ? "🎤 Voice message" : msg.message_type === "file" ? `📎 ${msg.attachment_filename || "File"}` : wordsOf(msg).slice(0, 80);
    const reactorName = (((await queryDB("SELECT name FROM users WHERE id = ?", [reactorId])) || [])[0] || {}).name;
    await sendPushToUserIds(queryDB, [authorId], `${reactorName || "Someone"} reacted ${emoji}`, `to: ${preview}`.trim(), { roomId: String(msg.room_id), messageId: String(msg.id) }, reactorId);
    return true;
  } catch {
    return false;
  }
}

interface ChatSocketDeps {
  queryDB: (sql: string, params?: any[]) => Promise<any>;
  jwtSecret: string;
}

// One chat attachment (voice, image, video, document) can be up to 50 MB.
// The app sends the file itself as the request body (not base64 JSON, which
// would make it a third bigger and hold it in memory twice); Nginx's
// client_max_body_size has to allow it too (deploy/nginx.conf.example).
const MAX_CHAT_ATTACHMENT_BYTES = 50 * 1024 * 1024;
// An upload is NOT read into memory: streamChatBody (in registerChatRoutes) writes it to a temp file as it arrives.

// How much one account may send. A message is at most MAX_CHAT_TEXT letters; at most CHAT_SEND_PER_10S messages
// in 10 seconds and CHAT_UPLOAD_PER_MIN files in a minute (per server process). Generous for a person, a wall
// for a stuck loop or a script. Scheduled messages, system lines and call logs do not count.
export const MAX_CHAT_TEXT = 4000;
const SEND_PER_10S = Math.max(5, Number(process.env.CHAT_SEND_PER_10S) || 40);
const UPLOAD_PER_MIN = Math.max(3, Number(process.env.CHAT_UPLOAD_PER_MIN) || 15);
// "@all" pings per account per hour (the message still goes; only the group-wide notification is skipped).
const ALL_PINGS_PER_HOUR = Math.max(1, Number(process.env.CHAT_ALL_PINGS_PER_HOUR) || 10);
const ALL_TOKEN = /(^|[\s(*_~])@(all|everyone)(?![A-Za-z0-9_])/i;
const sendHits = new Map<string, number[]>();
/** 0 = fine (and counted); otherwise the seconds to wait. */
export function chatRateCheck(kind: "msg" | "file" | "ping", userId: number): number {
  const windowMs = kind === "msg" ? 10_000 : kind === "file" ? 60_000 : 3600_000;
  const max = kind === "msg" ? SEND_PER_10S : kind === "file" ? UPLOAD_PER_MIN : ALL_PINGS_PER_HOUR;
  const key = `${kind}:${userId}`;
  const now = Date.now();
  const hits = (sendHits.get(key) || []).filter((t) => now - t < windowMs);
  if (hits.length >= max) {
    sendHits.set(key, hits);
    return Math.max(1, Math.ceil((windowMs - (now - hits[0])) / 1000));
  }
  hits.push(now);
  sendHits.set(key, hits);
  if (sendHits.size > 5000) for (const [k, v] of sendHits) if (!v.some((t) => now - t < 3600_000)) sendHits.delete(k);
  return 0;
}
const TOO_FAST = (secs: number) => `You are sending too fast — wait ${secs} second${secs === 1 ? "" : "s"} and try again.`;
const TOO_LONG = `A message can be up to ${MAX_CHAT_TEXT.toLocaleString("en-US")} letters — split it into two.`;


// Self-healing migration — same pattern as ensureAssetManagementSchema in
// AssetManagementRoutes.ts: CREATE TABLE IF NOT EXISTS means a normal server
// restart is enough to pick this up on an already-running database, no
// manual SQL required. Called from server.ts's ensureSchemaMigrations()
// alongside every other table.
export async function ensureChatSchema(dbPool: any): Promise<void> {
  if (!dbPool) return;
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_rooms (
        id INT AUTO_INCREMENT PRIMARY KEY,
        type ENUM('direct','group','community') NOT NULL,
        title VARCHAR(150) NULL,
        parent_room_id INT NULL,
        avatar_mimetype VARCHAR(150) NULL,
        avatar_data LONGBLOB NULL,
        created_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (parent_room_id) REFERENCES chat_rooms(id) ON DELETE SET NULL,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_room_members (
        id INT AUTO_INCREMENT PRIMARY KEY,
        room_id INT NOT NULL,
        user_id INT NOT NULL,
        role ENUM('admin','member') NOT NULL DEFAULT 'member',
        joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uniq_chat_room_member (room_id, user_id),
        FOREIGN KEY (room_id) REFERENCES chat_rooms(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_messages (
        id INT AUTO_INCREMENT PRIMARY KEY,
        room_id INT NOT NULL,
        sender_id INT NOT NULL,
        message_type ENUM('text','image','file','audio') NOT NULL DEFAULT 'text',
        content TEXT NULL,
        attachment_filename VARCHAR(255) NULL,
        attachment_mimetype VARCHAR(150) NULL,
        attachment_data LONGBLOB NULL,
        reply_to_id INT NULL,
        deleted_at TIMESTAMP NULL DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (room_id) REFERENCES chat_rooms(id) ON DELETE CASCADE,
        FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (reply_to_id) REFERENCES chat_messages(id) ON DELETE SET NULL
      )
    `);
    // Adds 'audio' (voice messages) to an already-existing install's enum —
    // the CREATE TABLE above only takes effect on a fresh database.
    // Idempotent (MODIFY to the same definition is a no-op), same pattern
    // as every other enum widening in server.ts's ensureSchemaMigrations.
    try {
      // 'system': "X changed the group name", "Y added Z" … (centred notes).
      await dbPool.query(`ALTER TABLE chat_messages MODIFY COLUMN message_type ENUM('text','image','file','audio','video','poll','location','contact','sticker','system') NOT NULL DEFAULT 'text'`);
    } catch (err: any) {
      console.warn("⚠️ Could not add 'audio' to chat_messages.message_type: " + err.message);
    }
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_room_reads (
        room_id INT NOT NULL,
        user_id INT NOT NULL,
        last_read_message_id INT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (room_id, user_id),
        FOREIGN KEY (room_id) REFERENCES chat_rooms(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    // When a chat's messages reached each person and when they read them (Message info: "Read, today at 5:20 PM").
    // chat_room_reads keeps only the latest point; here is one row per step, for 90 days (runChatRetention). What was
    // delivered or read before this table existed: a row with no time, made once.
    const [hadTimes]: any = await dbPool.query("SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'chat_receipt_times'");
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_receipt_times (
        room_id INT NOT NULL,
        user_id INT NOT NULL,
        kind ENUM('delivered','read') NOT NULL,
        up_to INT NOT NULL,
        reached_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (room_id, user_id, kind, up_to),
        KEY idx_chat_receipt_times_at (reached_at),
        FOREIGN KEY (room_id) REFERENCES chat_rooms(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    // One row per (account, device) — a phone reinstalling the app or an
    // account signed in on two devices both get their own row. Push
    // delivery (notifyNewMessage below) is entirely best-effort: this table
    // existing doesn't mean push actually works, only that Firebase is wired
    // up — see FIREBASE_SERVICE_ACCOUNT_JSON in the module comment near
    // sendPushToRoomMembers.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_push_tokens (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        token VARCHAR(255) NOT NULL UNIQUE,
        platform VARCHAR(20) NOT NULL DEFAULT 'android',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    // Helpful for the message-history pagination query (WHERE room_id = ?
    // ORDER BY id DESC) and the unread-count aggregate (WHERE room_id = ?
    // AND sender_id != ?) below — both are hit on every room open.
    await dbPool.query(`CREATE INDEX idx_chat_messages_room ON chat_messages (room_id, id)`).catch(() => {});
    // WhatsApp-style message actions (see the routes further down):
    //   unsent_at            "Delete for everyone": the content and
    //                        attachment are wiped, everyone sees
    //                        "This message was deleted".
    //   chat_message_hidden  "Delete for me": only this account stops
    //                        seeing the message.
    //   chat_message_reactions  one emoji per (message, account).
    //   chat_wallpapers      each account's conversation background, per
    //                        room (room_id 0 = the default for every chat).
    //   users.chat_about     the "About" line on a chat profile.
    for (const [sql, ignore] of [
      ["ALTER TABLE chat_messages ADD COLUMN unsent_at TIMESTAMP NULL DEFAULT NULL", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE chat_messages ADD COLUMN unsent_by INT NULL", "ER_DUP_FIELDNAME"],
      // "Edit": the sender changes a text message within 15 minutes; it then shows "Edited".
      ["ALTER TABLE chat_messages ADD COLUMN edited_at TIMESTAMP NULL DEFAULT NULL", "ER_DUP_FIELDNAME"],
      // "Forward": a copy sent on to other chats shows "Forwarded".
      ["ALTER TABLE chat_messages ADD COLUMN is_forwarded TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      // "Delivered" (the second grey tick): the newest message of the room that reached this account's device.
      ["ALTER TABLE chat_room_reads ADD COLUMN delivered_up_to INT NULL", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE users ADD COLUMN chat_about VARCHAR(140) NULL", "ER_DUP_FIELDNAME"],
      // Attachments are files in the chat folder (chatFiles.ts, .env
      // CHAT_ATTACHMENT_DIR); this is where the file is. attachment_data is
      // only read for a file saved before that and not yet moved.
      ["ALTER TABLE chat_messages ADD COLUMN attachment_path VARCHAR(500) NULL", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE chat_messages ADD INDEX idx_chat_messages_attachment_path (attachment_path(191))", "ER_DUP_KEYNAME"],
      // Group info (like WhatsApp): a description, the group photo's
      // version (so a changed photo is fetched again), and two group
      // settings: only admins edit the group info / only admins send.
      ["ALTER TABLE chat_rooms ADD COLUMN description VARCHAR(1000) NULL", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE chat_rooms ADD COLUMN avatar_version INT NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE chat_rooms ADD COLUMN info_admins_only TINYINT(1) NOT NULL DEFAULT 1", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE chat_rooms ADD COLUMN send_admins_only TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      // Disappearing messages: new messages in the chat are removed this many
      // seconds after they're sent (0 = off); expires_at is set on each one.
      ["ALTER TABLE chat_rooms ADD COLUMN disappear_seconds INT NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE chat_messages ADD COLUMN expires_at TIMESTAMP NULL DEFAULT NULL", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE chat_messages ADD INDEX idx_chat_messages_expires (expires_at)", "ER_DUP_KEYNAME"],
      // Group invite link: anyone with Chat who has the code can join.
      ["ALTER TABLE chat_rooms ADD COLUMN invite_code VARCHAR(40) NULL", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE chat_rooms ADD UNIQUE INDEX uniq_chat_rooms_invite (invite_code)", "ER_DUP_KEYNAME"],
      // Group join controls (Module Access -> Chat: group join controls): the link can expire, and joining through it can
      // need a group admin's approval.
      ["ALTER TABLE chat_rooms ADD COLUMN invite_expires_at DATETIME NULL", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE chat_rooms ADD COLUMN join_approval TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE users ADD COLUMN can_use_chat_join_controls TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      // Department / project groups (Module Access -> Chat: department / project groups): a group linked to a department or a
      // project keeps its people in step with it; members it added itself are marked auto_linked, so people an admin added by hand stay.
      ["ALTER TABLE chat_rooms ADD COLUMN link_type VARCHAR(12) NULL", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE chat_rooms ADD COLUMN link_id INT NULL", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE chat_room_members ADD COLUMN auto_linked TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      // "My notes" (message yourself): a direct chat whose only member is its owner (/api/chat/self).
      ["ALTER TABLE chat_rooms ADD COLUMN is_self TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE users ADD COLUMN can_use_chat_linked_groups TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE users ADD COLUMN can_summarize_chat TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE users ADD COLUMN can_transcribe_chat TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE users ADD COLUMN can_use_chat_threads TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE users ADD COLUMN can_view_chat_notices TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      // The "Groups" chip above the chat list, and the Communities section (Module Access, off by default).
      ["ALTER TABLE users ADD COLUMN can_use_chat_groups_filter TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE users ADD COLUMN can_view_chat_communities TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      // The chat list, each account's own (like WhatsApp): Archive, Pin (at
      // most 3, on top), Mark as unread, Favorites, and "Delete chat" — the
      // chat leaves this account's list until a message newer than
      // hidden_after_id arrives.
      ["ALTER TABLE chat_room_settings ADD COLUMN archived TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE chat_room_settings ADD COLUMN pinned_at DATETIME NULL", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE chat_room_settings ADD COLUMN marked_unread TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE chat_room_settings ADD COLUMN favorite TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE chat_room_settings ADD COLUMN hidden_after_id INT NULL", "ER_DUP_FIELDNAME"],
      // "Mentions only" (Module Access -> Chat: notification options): this chat alerts only for @you / @all.
      ["ALTER TABLE chat_room_settings ADD COLUMN notify_mode VARCHAR(10) NOT NULL DEFAULT 'all'", "ER_DUP_FIELDNAME"],
      // The sending device's own id for a message: a retry of the same one
      // (lost connection, ack never arrived) is recognised, never posted twice.
      // Chat -> last seen & privacy (users.can_use_chat_privacy): when the account was last online, and its two choices.
      ["ALTER TABLE users ADD COLUMN chat_last_seen DATETIME NULL", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE users ADD COLUMN chat_hide_last_seen TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE users ADD COLUMN chat_receipts_off TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      // The person's own Off for chat heads over other apps (needs "Chat: bubbles"); 0 = on, as before the switch (23 Dec 2026).
      ["ALTER TABLE users ADD COLUMN chat_heads_off TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      // A phone whose app draws chat notifications itself (Reply / Mark read, one per chat) — PushNotificationService.ts.
      ["ALTER TABLE chat_push_tokens ADD COLUMN native_chat TINYINT(1) NOT NULL DEFAULT 0", "ER_DUP_FIELDNAME"],
      // A location / contact card keeps its details here as JSON (content holds the readable label).
      ["ALTER TABLE chat_messages ADD COLUMN payload MEDIUMTEXT NULL", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE chat_messages ADD COLUMN client_id VARCHAR(40) NULL", "ER_DUP_FIELDNAME"],
      ["ALTER TABLE chat_messages ADD UNIQUE KEY uniq_chat_client (sender_id, client_id)", "ER_DUP_KEYNAME"],
      // "Reply privately": a one-to-one message quoting a group's message keeps that group's id here (insertChatMessage).
      ["ALTER TABLE chat_messages ADD COLUMN reply_room_id INT NULL", "ER_DUP_FIELDNAME"],
      // Chat -> Calls finds the lines calls leave ("📞 …") by how they start (GET /api/calls/history).
      ["ALTER TABLE chat_messages ADD INDEX idx_chat_messages_start (content(8))", "ER_DUP_KEYNAME"]
    ] as [string, string][]) {
      await dbPool.query(sql).catch((err: any) => {
        if (err?.code !== ignore) console.warn("⚠️ Chat: " + err.message);
      });
    }
    // Only now: on a new database delivered_up_to has just been added above.
    if (!hadTimes.length) {
      await dbPool.query("INSERT IGNORE INTO chat_receipt_times (room_id, user_id, kind, up_to, reached_at) SELECT room_id, user_id, 'read', last_read_message_id, NULL FROM chat_room_reads WHERE last_read_message_id > 0");
      await dbPool.query(
        `INSERT IGNORE INTO chat_receipt_times (room_id, user_id, kind, up_to, reached_at)
         SELECT room_id, user_id, 'delivered', GREATEST(COALESCE(delivered_up_to, 0), COALESCE(last_read_message_id, 0)), NULL
         FROM chat_room_reads WHERE delivered_up_to > 0 OR last_read_message_id > 0`
      );
    }
    // Old attachments still in the database go to the folder, in the background.
    void moveOldChatAttachments(dbPool);
    // Polls (message_type 'poll'): the question is the message's content.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_polls (
        message_id INT NOT NULL PRIMARY KEY,
        multi TINYINT(1) NOT NULL DEFAULT 0,
        closed_at DATETIME NULL,
        closed_by INT NULL,
        FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE
      ) DEFAULT CHARSET=utf8mb4
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_poll_options (
        id INT AUTO_INCREMENT PRIMARY KEY,
        message_id INT NOT NULL,
        position INT NOT NULL DEFAULT 0,
        text VARCHAR(200) NOT NULL,
        KEY idx_poll_options_msg (message_id),
        FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE
      ) DEFAULT CHARSET=utf8mb4
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_poll_votes (
        option_id INT NOT NULL,
        user_id INT NOT NULL,
        message_id INT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (option_id, user_id),
        KEY idx_poll_votes_msg (message_id, user_id),
        FOREIGN KEY (option_id) REFERENCES chat_poll_options(id) ON DELETE CASCADE,
        FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE
      ) DEFAULT CHARSET=utf8mb4
    `);
    // Chat data policy (docs/plans/chat-data-policy.md; Admin Panel -> Chat Data, Superadmin only):
    // how long messages are kept (NULL = for ever, the default), chats frozen by a legal hold, and a
    // log of every use of these powers. None of it changes anything until a Superadmin sets it.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_policy (
        id TINYINT NOT NULL PRIMARY KEY,
        retention_days INT NULL,
        updated_by INT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) DEFAULT CHARSET=utf8mb4
    `);
    await dbPool.query("INSERT IGNORE INTO chat_policy (id, retention_days) VALUES (1, NULL)");
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_legal_holds (
        room_id INT NOT NULL PRIMARY KEY,
        reason VARCHAR(500) NOT NULL,
        placed_by INT NULL,
        placed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        released_at DATETIME NULL,
        released_by INT NULL,
        FOREIGN KEY (room_id) REFERENCES chat_rooms(id) ON DELETE CASCADE
      ) DEFAULT CHARSET=utf8mb4
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_audit (
        id INT AUTO_INCREMENT PRIMARY KEY,
        actor_id INT NULL,
        action VARCHAR(40) NOT NULL,
        room_id INT NULL,
        detail TEXT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        KEY idx_chat_audit_time (created_at)
      ) DEFAULT CHARSET=utf8mb4
    `);
    // Copies of deleted / edited messages, for an audit (ChatArchive.ts).
    await ensureChatArchiveSchema(dbPool);
    // Messages written now to be sent later (message_type 'text' when sent).
    // status: pending -> sending -> sent | failed | cancelled.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_scheduled (
        id INT AUTO_INCREMENT PRIMARY KEY,
        room_id INT NOT NULL,
        sender_id INT NOT NULL,
        content TEXT NOT NULL,
        send_at DATETIME NOT NULL,
        status ENUM('pending','sending','sent','failed','cancelled') NOT NULL DEFAULT 'pending',
        error VARCHAR(255) NULL,
        message_id INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_chat_sched_due (status, send_at),
        KEY idx_chat_sched_sender (sender_id, status),
        FOREIGN KEY (room_id) REFERENCES chat_rooms(id) ON DELETE CASCADE,
        FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE
      ) DEFAULT CHARSET=utf8mb4
    `);
    await ensureAutoReplySchema(dbPool);
    await ensureQuickRepliesSchema(dbPool);
    // What a pasted link looked like when last read (LinkPreviewService.ts): kept
    // a week (a link with nothing to show, a day) so a link is opened once, not
    // once per person who sees it.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_link_previews (
        url_hash CHAR(40) NOT NULL PRIMARY KEY,
        url VARCHAR(2048) NOT NULL,
        found TINYINT(1) NOT NULL DEFAULT 0,
        title VARCHAR(300) NULL,
        description VARCHAR(600) NULL,
        site_name VARCHAR(150) NULL,
        image_data MEDIUMTEXT NULL,
        fetched_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) DEFAULT CHARSET=utf8mb4
    `);
    // A small copy of a photo (about 480 px, JPEG) made by the sender's browser when the photo is sent, so a chat
    // shows photos without downloading each full one (7 Dec 2026). Keyed by the photo's file, so a forwarded copy
    // (same file) has it too; removed with the file (chatFiles.ts removeChatFileIfUnused).
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_attachment_thumbs (
        attachment_path VARCHAR(255) NOT NULL PRIMARY KEY,
        thumb_path VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      ) DEFAULT CHARSET=utf8mb4
    `);
    // A PDF's first page as its small copy (20 Dec 2026), with its page count and size for the bubble's card.
    // A video's frame with its length (23 Dec 2026).
    for (const col of ["pages INT NULL", "bytes INT NULL", "seconds INT NULL"]) {
      await dbPool.query(`ALTER TABLE chat_attachment_thumbs ADD COLUMN ${col}`).catch((e: any) => {
        if (e?.code !== "ER_DUP_FIELDNAME") throw e;
      });
    }
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_message_hidden (
        message_id INT NOT NULL,
        user_id INT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (message_id, user_id),
        FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    // Someone who used an invite link of a group that needs approval waits here until a group admin decides.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_join_requests (
        id INT AUTO_INCREMENT PRIMARY KEY,
        room_id INT NOT NULL,
        user_id INT NOT NULL,
        status VARCHAR(10) NOT NULL DEFAULT 'pending',
        decided_by INT NULL,
        decided_at DATETIME NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uniq_chat_join_request (room_id, user_id),
        FOREIGN KEY (room_id) REFERENCES chat_rooms(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    // Someone who left (or was taken out of) a linked group on purpose is not put back by the next sync.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_link_optout (
        room_id INT NOT NULL,
        user_id INT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (room_id, user_id),
        FOREIGN KEY (room_id) REFERENCES chat_rooms(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_message_reactions (
        message_id INT NOT NULL,
        user_id INT NOT NULL,
        emoji VARCHAR(16) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (message_id, user_id),
        FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) DEFAULT CHARSET=utf8mb4
    `);
    // The chat list asks for the newest reaction of each room: the room beside it, filled in once for older ones.
    try {
      await dbPool.query("ALTER TABLE chat_message_reactions ADD COLUMN room_id INT NULL, ADD INDEX idx_cmr_room (room_id, created_at)");
    } catch (err: any) {
      if (err.code !== "ER_DUP_FIELDNAME") console.warn("⚠️ Could not add chat_message_reactions.room_id: " + err.message);
    }
    // created_at is set to itself, so it stays the time of the reaction.
    await dbPool
      .query("UPDATE chat_message_reactions r JOIN chat_messages cm ON cm.id = r.message_id SET r.room_id = cm.room_id, r.created_at = r.created_at WHERE r.room_id IS NULL")
      .catch((err: any) => console.warn("⚠️ Could not fill chat_message_reactions.room_id: " + err.message));
    // Pinned messages: up to 3 per chat, each for 24 hours / 7 / 30 days.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_pinned_messages (
        message_id INT NOT NULL PRIMARY KEY,
        room_id INT NOT NULL,
        pinned_by INT NULL,
        pinned_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMP NULL DEFAULT NULL,
        KEY idx_chat_pins_room (room_id),
        FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE,
        FOREIGN KEY (room_id) REFERENCES chat_rooms(id) ON DELETE CASCADE
      )
    `);
    // Starred messages: each account's own bookmarks, per message.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_starred_messages (
        user_id INT NOT NULL,
        message_id INT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, message_id),
        KEY idx_chat_starred_message (message_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (message_id) REFERENCES chat_messages(id) ON DELETE CASCADE
      )
    `);
    // Each account's own settings for one chat — for now "Mute
    // notifications" until a time ('9999-12-31' = always).
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_room_settings (
        user_id INT NOT NULL,
        room_id INT NOT NULL,
        muted_until DATETIME NULL,
        PRIMARY KEY (user_id, room_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (room_id) REFERENCES chat_rooms(id) ON DELETE CASCADE
      )
    `);
    // Each account's own chat lists ("Site team", …) and the chats in them.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_lists (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        name VARCHAR(40) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_chat_lists_user (user_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_list_rooms (
        list_id INT NOT NULL,
        room_id INT NOT NULL,
        PRIMARY KEY (list_id, room_id),
        FOREIGN KEY (list_id) REFERENCES chat_lists(id) ON DELETE CASCADE,
        FOREIGN KEY (room_id) REFERENCES chat_rooms(id) ON DELETE CASCADE
      )
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS chat_wallpapers (
        user_id INT NOT NULL,
        room_id INT NOT NULL,
        wallpaper VARCHAR(32) NOT NULL,
        PRIMARY KEY (user_id, room_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure Chat tables exist: " + err.message);
  }
}

// A person's card in Chat: name, About, office phone / email, designation…
// (from the Employee record) and the groups they share with `viewerId`.
// Shown in a one-to-one chat's Contact info and, from a group's member list,
// to its members ("Chat: message a group member").
async function personCard(queryDB: ChatRouteDeps["queryDB"], userId: number, viewerId: number): Promise<{ person: any; commonGroups: any[] }> {
  const other = ((await queryDB("SELECT id, name, email, username, chat_about FROM users WHERE id = ?", [userId])) || [])[0];
  if (!other) return { person: null, commonGroups: [] };
  const emp = ((await queryDB(
    "/*unscoped*/ SELECT designation, department, email, phone, extension_no, branch, employee_id FROM all_employees WHERE user_id = ? ORDER BY is_active DESC LIMIT 1",
    [other.id]
  ).catch(() => [])) || [])[0];
  const person = {
    id: Number(other.id),
    name: other.name,
    username: other.username || "",
    about: other.chat_about || "",
    email: emp?.email || other.email || "",
    // Office Contact No. only; the personal mobile stays in Employees.
    phone: emp?.phone || "",
    // Office desk extension(s), as in the Employee Directory.
    extension_no: String(emp?.extension_no || "").split(",").map((x) => x.trim()).filter(Boolean).join(", "),
    designation: emp?.designation || "",
    department: emp?.department || "",
    branch: emp?.branch || "",
    employee_id: emp?.employee_id || ""
  };
  const commonGroups =
    (await queryDB(
      `SELECT r.id, r.type, r.title, (r.avatar_data IS NOT NULL) AS has_avatar, r.avatar_version FROM chat_rooms r
        JOIN chat_room_members a ON a.room_id = r.id AND a.user_id = ?
        JOIN chat_room_members b ON b.room_id = r.id AND b.user_id = ?
       WHERE r.type <> 'direct' ORDER BY r.title`,
      [viewerId, other.id]
    )) || [];
  return { person, commonGroups };
}

async function isMember(queryDB: ChatRouteDeps["queryDB"], roomId: number, userId: number): Promise<{ role: "admin" | "member" } | null> {
  const rows = await queryDB("SELECT role FROM chat_room_members WHERE room_id = ? AND user_id = ?", [roomId, userId]);
  return rows.length > 0 ? { role: rows[0].role } : null;
}

async function isRoomAdmin(queryDB: ChatRouteDeps["queryDB"], roomId: number, requester: { id: number; role: string }): Promise<boolean> {
  if (requester.role === "superadmin") return true;
  const membership = await isMember(queryDB, roomId, requester.id);
  return membership?.role === "admin";
}

// Existing direct room between exactly these two accounts, if any — used so
// "message this person" from a directory never creates a duplicate direct
// room every time it's opened.
export async function findOrCreateDirectRoom(queryDB: ChatRouteDeps["queryDB"], userAId: number, userBId: number): Promise<number> {
  const existing = await queryDB(
    `SELECT r.id FROM chat_rooms r
     JOIN chat_room_members m1 ON m1.room_id = r.id AND m1.user_id = ?
     JOIN chat_room_members m2 ON m2.room_id = r.id AND m2.user_id = ?
     WHERE r.type = 'direct'
     LIMIT 1`,
    [userAId, userBId]
  );
  if (existing.length > 0) return existing[0].id;

  const result = await queryDB("INSERT INTO chat_rooms (type, created_by) VALUES ('direct', ?)", [userAId]);
  const roomId = result.insertId;
  await queryDB("INSERT INTO chat_room_members (room_id, user_id, role) VALUES (?, ?, 'member'), (?, ?, 'member')", [
    roomId,
    userAId,
    roomId,
    userBId
  ]);
  return roomId;
}

// Shared by the REST POST /messages route and the socket 'send_message'
// handler — see the module comment above for why text vs attachment
// messages take different transports to get here.
// "Reply privately": the group / community a one-to-one message may quote
// replyToId from, or null. The quoted message must still be there (not
// unsent, deleted or expired); the sender needs "Chat: message a group member"
// (a Superadmin always); the target is a one-to-one chat; and both of its
// members are members of the group the message is in.
async function privateReplyRoom(queryDB: ChatRouteDeps["queryDB"], replyToId: number, roomId: number, senderId: number): Promise<number | null> {
  try {
    const q: any = ((await queryDB(
      `SELECT m.room_id, r.type FROM chat_messages m JOIN chat_rooms r ON r.id = m.room_id
        WHERE m.id = ? AND m.deleted_at IS NULL AND m.unsent_at IS NULL AND (m.expires_at IS NULL OR m.expires_at > NOW())`,
      [replyToId]
    )) || [])[0];
    if (!q || q.type === "direct") return null;
    const target: any = ((await queryDB("SELECT type FROM chat_rooms WHERE id = ?", [roomId])) || [])[0];
    if (!target || target.type !== "direct") return null;
    const me: any = ((await queryDB("SELECT role, can_message_group_members AS ok FROM users WHERE id = ?", [senderId])) || [])[0];
    if (!me || !(me.role === "superadmin" || Number(me.ok))) return null;
    const people: any[] = (await queryDB("SELECT user_id FROM chat_room_members WHERE room_id = ?", [roomId])) || [];
    if (people.length !== 2 || !people.some((p) => Number(p.user_id) === senderId)) return null;
    const inGroup: any[] =
      (await queryDB(
        `SELECT COUNT(*) AS n FROM chat_room_members WHERE room_id = ? AND user_id IN (${people.map(() => "?").join(",")})`,
        [q.room_id, ...people.map((p) => Number(p.user_id))]
      )) || [];
    return Number(inGroup[0]?.n) === 2 ? Number(q.room_id) : null;
  } catch {
    return null;
  }
}

export async function insertChatMessage(
  queryDB: ChatRouteDeps["queryDB"],
  params: {
    roomId: number;
    senderId: number;
    messageType: "text" | "image" | "file" | "audio" | "video" | "poll" | "location" | "contact" | "sticker" | "system";
    content: string | null;
    attachmentBuffer?: Buffer | null;
    // An upload already streamed to a temp file (chatFiles.ts streamToChatTemp): moved into place, not copied through memory.
    attachmentTmp?: { path: string } | null;
    attachmentMimetype?: string | null;
    attachmentFilename?: string | null;
    // An already-saved file (a forwarded copy points at the same file).
    attachmentPath?: string | null;
    replyToId?: number | null;
    forwarded?: boolean;
    // The sender's own id for this message (see chat_messages.client_id).
    clientId?: string | null;
    // A location / contact card's details (JSON text).
    payload?: string | null;
    // Members the sender picked from the @ list (ids). Kept on the message only for members of this group named in the text.
    mentionIds?: unknown;
    // A forwarded copy is formatted only if the message was.
    formatted?: boolean;
    // Files sent at once: the sender's app gives them one id (src/lib/chatPhotoBatch.ts).
    batch?: unknown;
  }
): Promise<any> {
  // The same message sent again (the first try's answer was lost): hand back
  // the one already stored, flagged so the caller does not announce it twice.
  const clientId = params.clientId ? String(params.clientId).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || null : null;
  if (clientId) {
    const had = (await loadMessages(queryDB, "cm.sender_id = ? AND cm.client_id = ?", [params.senderId, clientId]))[0];
    if (had) return { ...had, duplicate: true };
  }
  // A reply may only quote a message of the same chat. The quote's text and
  // sender's name come back with the message (MESSAGE_SELECT), so an id from
  // another chat would let anyone read that chat's messages one by one
  // (found 20 Dec 2026). Anything else is sent as a plain message.
  let replyToId: number | null = Number(params.replyToId) > 0 ? Number(params.replyToId) : null;
  let replyRoomId: number | null = null;
  if (replyToId) {
    const same: any[] = (await queryDB("SELECT id FROM chat_messages WHERE id = ? AND room_id = ?", [replyToId, params.roomId])) || [];
    if (!same.length) {
      // "Reply privately" (20 Dec 2026): a one-to-one chat may quote a group /
      // community message when the sender has "Chat: message a group member"
      // and BOTH people in the one-to-one chat are members of that group — so
      // the quote shows nothing either of them could not already read there.
      replyRoomId = await privateReplyRoom(queryDB, replyToId, Number(params.roomId), Number(params.senderId));
      if (!replyRoomId) replyToId = null;
    }
  }
  // "@all" / "@everyone" in a group: allowed to an account with the Module Access switch (a Superadmin always),
  // a few times an hour. The permission is decided HERE, once, and kept on the message (payload {"all":1}) —
  // a message without it is just text, whatever it says.
  let payload = params.payload ?? null;
  // A text, or a file's caption (20 Dec 2026): the same @all / picked-@name rules.
  // A forwarded copy keeps only the picked people who are in this group too (whose profile the name opens); it is never an @all.
  if (!payload && ["text", "image", "video", "file", "audio"].includes(String(params.messageType)) && params.content) {
    const extra: { all?: number; mentions?: number[]; fmt?: number } = {};
    if (!params.forwarded && ALL_TOKEN.test(params.content)) {
      try {
        const room: any = ((await queryDB("SELECT type FROM chat_rooms WHERE id = ?", [params.roomId])) || [])[0];
        const me: any = ((await queryDB("SELECT role, can_mention_all_chat AS ok FROM users WHERE id = ?", [params.senderId])) || [])[0];
        if (room && room.type !== "direct" && me && (me.role === "superadmin" || Number(me.ok)) && chatRateCheck("ping", Number(params.senderId)) === 0) extra.all = 1;
      } catch {
        /* plain text */
      }
    }
    // "@Name" picked from the list: kept by member id, so two people with one name are told apart. Only members of this group other
    // than the sender, and only if "@their name" is still in the text (so nobody is pinged by a name that was deleted).
    const picked = Array.isArray(params.mentionIds) ? [...new Set((params.mentionIds as unknown[]).map(Number).filter((n) => Number.isInteger(n) && n > 0 && n !== Number(params.senderId)))].slice(0, 50) : [];
    if (picked.length && params.content.includes("@")) {
      try {
        const kept = keepMentions(params.content, await roomPeople(queryDB, params.roomId), picked);
        if (kept.length) extra.mentions = kept;
      } catch {
        /* no picked mentions */
      }
    }
    // *bold*, lists … (src/lib/chatFormat.ts): drawn only on a message marked here, so older ones stay as they were typed.
    if (params.forwarded ? params.formatted : hasFormat(params.content)) extra.fmt = 1;
    if (extra.all || extra.mentions || extra.fmt) payload = JSON.stringify(extra);
  }
  if (typeof params.batch === "string" && BATCH_ID.test(params.batch) && ["image", "video", "file"].includes(String(params.messageType)) && !params.payload) {
    payload = JSON.stringify({ ...(payload ? JSON.parse(payload) : {}), batch: params.batch });
  }
  // The file goes to the chat folder; the row keeps only where it is.
  const attachmentPath =
    params.attachmentPath ||
    (params.attachmentBuffer
      ? await saveChatFile(params.attachmentBuffer, params.attachmentMimetype, params.attachmentFilename, params.messageType)
      : params.attachmentTmp
        ? await adoptChatTempFile(params.attachmentTmp.path, params.attachmentMimetype, params.attachmentFilename, params.messageType)
        : null);
  // Disappearing messages on in this chat: the message gets its end time.
  const ttl =
    params.messageType === "system"
      ? 0
      : Number((((await queryDB("SELECT disappear_seconds FROM chat_rooms WHERE id = ?", [params.roomId]).catch(() => [])) || [])[0] || {}).disappear_seconds || 0);
  let result: any;
  try {
    result = await queryDB(
    `INSERT INTO chat_messages
      (room_id, sender_id, message_type, content, attachment_filename, attachment_mimetype, attachment_path, reply_to_id, reply_room_id, is_forwarded, client_id, payload, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${ttl > 0 ? `DATE_ADD(NOW(), INTERVAL ${Math.floor(ttl)} SECOND)` : "NULL"})`,
    [
      params.roomId,
      params.senderId,
      params.messageType,
      params.content ?? null,
      params.attachmentFilename ?? null,
      params.attachmentMimetype ?? null,
      attachmentPath,
      replyToId,
      replyRoomId,
      params.forwarded ? 1 : 0,
      clientId,
      payload
    ]
    );
  } catch (err: any) {
    // Two tries of the same message at the same moment: the other one won.
    if (clientId && err?.code === "ER_DUP_ENTRY") {
      const had = (await loadMessages(queryDB, "cm.sender_id = ? AND cm.client_id = ?", [params.senderId, clientId]))[0];
      if (had) {
        if (!params.attachmentPath) await removeChatFileIfUnused(queryDB, attachmentPath);
        return { ...had, duplicate: true };
      }
    }
    throw err;
  }
  return (await loadMessages(queryDB, "cm.id = ?", [result.insertId]))[0];
}

// One shape for a message everywhere (history, send, live updates). A reply
// shows what it quotes ("This message was deleted" once that was unsent), and
// every message carries its reactions: [{ emoji, user_id, name }].
const MESSAGE_SELECT = `
  SELECT cm.id, cm.room_id, cm.sender_id, u.name AS sender_name, cm.message_type, cm.content,
         cm.attachment_filename, cm.attachment_mimetype, (cm.attachment_path IS NOT NULL OR cm.attachment_data IS NOT NULL) AS has_attachment,
         cm.reply_to_id, cm.created_at, cm.unsent_at, cm.edited_at, cm.is_forwarded, cm.expires_at, cm.client_id, cm.payload,
         CASE WHEN rt.unsent_at IS NOT NULL THEN 'This message was deleted'
              WHEN rt.content IS NOT NULL AND rt.content <> '' THEN rt.content
              WHEN rt.message_type = 'image' THEN '📷 Photo'
              WHEN rt.message_type = 'audio' THEN '🎤 Voice message'
              WHEN rt.message_type = 'video' THEN '🎥 Video'
              WHEN rt.message_type = 'file' THEN CONCAT('📎 ', COALESCE(rt.attachment_filename, 'File'))
              ELSE rt.content END AS reply_to_content,
         rtu.name AS reply_to_sender_name, rt.sender_id AS reply_to_sender_id,
         -- What it quotes and its picture: not once that message is deleted or has expired.
         IF(rt.unsent_at IS NULL AND rt.deleted_at IS NULL AND (rt.expires_at IS NULL OR rt.expires_at > NOW()), rt.message_type, NULL) AS reply_to_type,
         (rt.attachment_path IS NOT NULL OR rt.attachment_data IS NOT NULL) AS _reply_file, rt.attachment_path AS _reply_path, IF(rt.unsent_at IS NULL, rt.payload, NULL) AS _reply_payload,
         cm.reply_room_id, rr.title AS reply_room_title, cm.attachment_path AS _attachment_path
  FROM chat_messages cm
  JOIN users u ON u.id = cm.sender_id
  LEFT JOIN chat_messages rt ON rt.id = cm.reply_to_id AND rt.room_id = COALESCE(cm.reply_room_id, cm.room_id)
  LEFT JOIN chat_rooms rr ON rr.id = cm.reply_room_id
  LEFT JOIN users rtu ON rtu.id = rt.sender_id`;
// A poll's state for the viewer: its options with the number of votes, which
// ones the viewer picked, and how many people voted in all.
async function pollsFor(queryDB: ChatRouteDeps["queryDB"], ids: number[], viewerId?: number): Promise<Map<number, any>> {
  const out = new Map<number, any>();
  if (!ids.length) return out;
  const ph = ids.map(() => "?").join(",");
  const head: any[] = (await queryDB(`SELECT message_id, multi, closed_at FROM chat_polls WHERE message_id IN (${ph})`, ids).catch(() => [])) || [];
  const opts: any[] =
    (await queryDB(
      `SELECT o.id, o.message_id, o.text, (SELECT COUNT(*) FROM chat_poll_votes v WHERE v.option_id = o.id) AS votes,
              ${viewerId ? "(SELECT COUNT(*) FROM chat_poll_votes v WHERE v.option_id = o.id AND v.user_id = ?)" : "0"} AS mine
         FROM chat_poll_options o WHERE o.message_id IN (${ph}) ORDER BY o.message_id, o.position, o.id`,
      viewerId ? [viewerId, ...ids] : ids
    ).catch(() => [])) || [];
  const voters: any[] = (await queryDB(`SELECT message_id, COUNT(DISTINCT user_id) AS n FROM chat_poll_votes WHERE message_id IN (${ph}) GROUP BY message_id`, ids).catch(() => [])) || [];
  const nBy = new Map(voters.map((v) => [Number(v.message_id), Number(v.n)]));
  for (const h of head) {
    const id = Number(h.message_id);
    out.set(id, {
      multi: !!Number(h.multi),
      closed: !!h.closed_at,
      voters: nBy.get(id) || 0,
      options: opts.filter((o) => Number(o.message_id) === id).map((o) => ({ id: Number(o.id), text: o.text, votes: Number(o.votes), mine: !!Number(o.mine) }))
    });
  }
  return out;
}
// Search is a plain LIKE on purpose: a FULLTEXT index was tried and rejected — it finds nothing in Bangla text, only
// whole words / word starts (no "port" inside "report") and nothing shorter than 3 letters. Instead a search that
// takes longer than SEARCH_SECONDS is stopped by the database itself (MariaDB max_statement_time) so one heavy search
// can never hold the server; the person is told to search more exactly or inside one chat.
export const SEARCH_SECONDS = Number(process.env.CHAT_SEARCH_SECONDS || 5);
export const SEARCH_TOO_SLOW = { error: "This search took too long. Try a more exact word, or search inside one chat.", code: "SEARCH_TOO_SLOW" };
// MariaDB stops it with max_statement_time (1969); MySQL with the MAX_EXECUTION_TIME hint (3024).
const isStatementTimeout = (err: any) =>
  err?.errno === 1969 || err?.errno === 3024 || err?.code === "ER_STATEMENT_TIMEOUT" || err?.code === "ER_QUERY_TIMEOUT" || /max_statement_time|maximum statement execution time/i.test(String(err?.message || ""));
// "SET STATEMENT … FOR" is MariaDB-only. On a database that refuses it (MySQL, an old MariaDB) every search failed
// and the chat showed "No messages found" (7 Dec 2026). The first refusal switches to the MySQL hint instead, which
// MariaDB would simply read as a comment.
let statementLimitStyle: "mariadb" | "hint" = "mariadb";
const unsupportedSyntax = (err: any) => err?.errno === 1064 || err?.errno === 1295 || err?.code === "ER_PARSE_ERROR" || err?.code === "ER_UNSUPPORTED_PS";
// How large a photo (or a video's frame) is, so its bubble has the right size before the picture is there: the messages
// moved by themselves when photos arrived while someone read older ones (2 Jan 2027). Read from the first bytes of the
// file — the small copy when there is one — and remembered; a file never changes.
const pictureSizes = new Map<string, [number, number] | null>();
async function pictureSize(rel: string): Promise<[number, number] | null> {
  const had = pictureSizes.get(rel);
  if (had !== undefined) return had;
  let size: [number, number] | null = null;
  try {
    const full = resolveChatPath(rel);
    if (full) {
      const m = await (await import("sharp")).default(full).metadata();
      // A photo lying on its side (EXIF) is shown upright.
      if (m.width && m.height) size = (m.orientation || 1) >= 5 ? [m.height, m.width] : [m.width, m.height];
    }
  } catch {
    /* not a picture that can be read: the bubble keeps its usual size */
  }
  if (pictureSizes.size > 50_000) pictureSizes.clear();
  pictureSizes.set(rel, size);
  return size;
}
export async function loadMessages(queryDB: ChatRouteDeps["queryDB"], where: string, params: any[], tail = "", viewerId?: number, maxSeconds?: number): Promise<any[]> {
  // A disappearing message is gone once its time is up (the clean-up job
  // then removes it for good).
  const body = `${MESSAGE_SELECT} WHERE (${where}) AND (cm.expires_at IS NULL OR cm.expires_at > NOW()) ${tail}`;
  const limited = (style: "mariadb" | "hint") =>
    !maxSeconds
      ? body
      : style === "mariadb"
      ? `SET STATEMENT max_statement_time=${Number(maxSeconds)} FOR ${body}`
      : body.replace(/^\s*SELECT/i, `SELECT /*+ MAX_EXECUTION_TIME(${Math.round(Number(maxSeconds) * 1000)}) */`);
  let rows: any[];
  try {
    rows = (await queryDB(limited(statementLimitStyle), params)) || [];
  } catch (err: any) {
    if (!maxSeconds || statementLimitStyle !== "mariadb" || !unsupportedSyntax(err)) throw err;
    statementLimitStyle = "hint";
    console.warn("⚠️ Chat search: this database does not take SET STATEMENT — using the MAX_EXECUTION_TIME hint instead.");
    rows = (await queryDB(limited("hint"), params)) || [];
  }
  if (!rows.length) return rows;
  // The small copy (a photo's, or a PDF's first page) and a PDF's page count / size — looked up by the file's path
  // as a value, not joined (the two tables' text collation can differ). The path itself never leaves the server.
  {
    const paths = [...new Set(rows.flatMap((r) => [r._attachment_path, r._reply_path]).filter(Boolean))];
    const th: any[] = paths.length ? (await queryDB(`SELECT attachment_path, thumb_path, pages, bytes, seconds FROM chat_attachment_thumbs WHERE attachment_path IN (${paths.map(() => "?").join(",")})`, paths).catch(() => [])) || [] : [];
    const byPath = new Map<string, any>(th.map((t) => [String(t.attachment_path), t]));
    for (const r of rows) {
      const t = r._attachment_path ? byPath.get(String(r._attachment_path)) : undefined;
      r.has_thumb = t ? 1 : 0;
      r.file_pages = t?.pages ?? null;
      r.file_bytes = t?.bytes ?? null;
      r.file_seconds = t?.seconds ?? null;
      // A quoted photo always has a picture (its own when there is no small copy); a PDF or a video only with its small copy.
      r.reply_to_thumb = r._reply_file && (r.reply_to_type === "image" || (["file", "video"].includes(r.reply_to_type) && byPath.has(String(r._reply_path)))) ? 1 : 0;
    }
    await Promise.all(
      rows.map(async (r) => {
        if (!r._attachment_path || r.unsent_at || !["image", "video"].includes(r.message_type)) return;
        const file = byPath.get(String(r._attachment_path))?.thumb_path || (r.message_type === "image" ? r._attachment_path : null);
        const size = file ? await pictureSize(String(file)) : null;
        if (size) [r.photo_w, r.photo_h] = size;
      })
    );
    // Any other file's size, for its card: read from the disk.
    await Promise.all(
      rows.map(async (r) => {
        const f = r.message_type === "file" && !r.file_bytes && r._attachment_path ? resolveChatPath(r._attachment_path) : null;
        if (f) r.file_bytes = (await fs.promises.stat(f).catch(() => null))?.size ?? null;
      })
    );
    for (const r of rows) {
      // A quote is one line of plain words.
      if (isFormatted(r._reply_payload)) r.reply_to_content = stripFormat(String(r.reply_to_content || ""));
      delete r._reply_payload;
      delete r._attachment_path;
      delete r._reply_path;
      delete r._reply_file;
    }
  }
  const ids = rows.map((r) => Number(r.id));
  // Which of these the viewer starred (their own bookmarks only).
  const starred = new Set<number>();
  if (viewerId) {
    const st: any[] =
      (await queryDB(`SELECT message_id FROM chat_starred_messages WHERE user_id = ? AND message_id IN (${ids.map(() => "?").join(",")})`, [viewerId, ...ids]).catch(() => [])) || [];
    st.forEach((x) => starred.add(Number(x.message_id)));
  }
  const reacts: any[] =
    (await queryDB(
      `SELECT r.message_id, r.user_id, r.emoji, u.name FROM chat_message_reactions r JOIN users u ON u.id = r.user_id
        WHERE r.message_id IN (${ids.map(() => "?").join(",")}) ORDER BY r.created_at ASC`,
      ids
    ).catch(() => [])) || [];
  const byMsg = new Map<number, any[]>();
  for (const r of reacts) {
    const list = byMsg.get(Number(r.message_id)) || [];
    list.push({ emoji: r.emoji, user_id: Number(r.user_id), name: r.name });
    byMsg.set(Number(r.message_id), list);
  }
  const polls = await pollsFor(queryDB, rows.filter((r) => r.message_type === "poll" && !r.unsent_at).map((r) => Number(r.id)), viewerId);
  return rows.map((r) => ({ ...r, reactions: byMsg.get(Number(r.id)) || [], starred: starred.has(Number(r.id)), ...(polls.has(Number(r.id)) ? { poll: polls.get(Number(r.id)) } : {}) }));
}

// Reply threads (Module Access -> Chat: reply threads, off by default). A "thread" is only the replies that already exist
// (chat_messages.reply_to_id), so nothing new is stored; the switch decides whether the server counts / returns them.
async function threadsOn(queryDB: ChatRouteDeps["queryDB"], userId: number): Promise<boolean> {
  const me: any[] = (await queryDB("SELECT role, can_use_chat_threads AS ok FROM users WHERE id = ?", [userId]).catch(() => [])) || [];
  return me[0]?.role === "superadmin" || !!Number(me[0]?.ok);
}
// How many replies each message has, as the viewer would see them (not deleted, unsent, expired or "deleted for me").
async function replyCounts(queryDB: ChatRouteDeps["queryDB"], ids: number[], viewerId: number): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (!ids.length) return out;
  const rows: any[] =
    (await queryDB(
      `SELECT cm.reply_to_id AS id, COUNT(*) AS n FROM chat_messages cm
        WHERE cm.reply_to_id IN (${ids.map(() => "?").join(",")}) AND cm.reply_room_id IS NULL AND cm.deleted_at IS NULL AND cm.unsent_at IS NULL
          AND (cm.expires_at IS NULL OR cm.expires_at > NOW())
          AND NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = ?)
        GROUP BY cm.reply_to_id`,
      [...ids, viewerId]
    ).catch(() => [])) || [];
  for (const r of rows) out.set(Number(r.id), Number(r.n));
  return out;
}

// Group settings: may this account change the group's name / photo /
// description (an admin, or anyone when the group allows it), and may it
// send messages (everyone, unless "only admins can send" is on).
const MY_NOTES = "আমার নোট (You)";
// Chat -> message yourself (users.can_use_chat_notes): a "My notes" chat whose only member is its owner.
async function notesAllowed(queryDB: ChatRouteDeps["queryDB"], user: { id: number; role: string }): Promise<boolean> {
  if (user.role === "superadmin") return true;
  const r: any = ((await queryDB("SELECT can_use_chat_notes FROM users WHERE id = ?", [user.id]).catch(() => [])) || [])[0];
  return !!Number(r?.can_use_chat_notes || 0);
}
// True for a "My notes" chat the account may no longer open (its switch was turned off).
async function selfRoomLocked(queryDB: ChatRouteDeps["queryDB"], roomId: number, user: { id: number; role: string }): Promise<boolean> {
  const r: any = ((await queryDB("SELECT is_self FROM chat_rooms WHERE id = ?", [roomId]).catch(() => [])) || [])[0];
  return !!Number(r?.is_self || 0) && !(await notesAllowed(queryDB, user));
}

async function roomRules(queryDB: ChatRouteDeps["queryDB"], roomId: number, user: { id: number; role: string }) {
  const room = ((await queryDB("SELECT id, type, info_admins_only, send_admins_only, is_self FROM chat_rooms WHERE id = ?", [roomId])) || [])[0];
  if (!room) return null;
  // "My notes" with the switch taken away: kept, but nothing more goes in.
  if (Number(room.is_self) && !(await notesAllowed(queryDB, user))) return { room, member: false, admin: false, canEditInfo: false, canSend: false };
  const membership = await isMember(queryDB, roomId, user.id);
  const admin = user.role === "superadmin" || membership?.role === "admin";
  return {
    room,
    member: !!membership,
    admin,
    canEditInfo: room.type !== "direct" && !!membership && (admin || !Number(room.info_admins_only)),
    canSend: !!membership && (room.type === "direct" || admin || !Number(room.send_admins_only))
  };
}
// Share from the phone into Chat (Module Access -> Chat: share from phone; Superadmin always).
async function canShareIn(queryDB: ChatRouteDeps["queryDB"], userId: number): Promise<boolean> {
  const rows: any[] = (await queryDB("SELECT role, can_share_to_chat FROM users WHERE id = ?", [userId]).catch(() => [])) || [];
  return rows[0]?.role === "superadmin" || !!Number(rows[0]?.can_share_to_chat);
}
const SEND_ADMINS_ONLY = "Only group admins can send messages in this group.";

// Chat -> last seen & privacy. An account with the "Chat: last seen & privacy"
// switch (or a Superadmin) may hide its last seen / online dot and turn read
// receipts off. The two choices only count for such accounts, so without the
// switch nothing changes from before. Both are reciprocal, like WhatsApp: hide
// yours and you do not see others' either.
type Privacy = { on: boolean; hideSeen: boolean; receiptsOff: boolean };
async function privacyOf(queryDB: ChatRouteDeps["queryDB"], ids: number[]): Promise<Map<number, Privacy>> {
  const out = new Map<number, Privacy>();
  const uniq = [...new Set(ids.filter((n) => Number.isFinite(n) && n > 0))];
  if (!uniq.length) return out;
  const rows: any[] = (await queryDB(`SELECT id, role, can_use_chat_privacy, chat_hide_last_seen, chat_receipts_off FROM users WHERE id IN (${uniq.map(() => "?").join(",")})`, uniq).catch(() => [])) || [];
  for (const r of rows) {
    const on = r.role === "superadmin" || !!Number(r.can_use_chat_privacy);
    out.set(Number(r.id), { on, hideSeen: on && !!Number(r.chat_hide_last_seen), receiptsOff: on && !!Number(r.chat_receipts_off) });
  }
  return out;
}

  // A chat under a legal hold cannot lose messages: no Unsend / Edit for everyone, no group delete, no
// disappearing sweep, no retention clean-up. ("Delete for me" only hides, so it stays allowed.)
export async function roomOnHold(queryDB: ChatRouteDeps["queryDB"], roomId: number): Promise<boolean> {
  const rows: any[] = (await queryDB("SELECT 1 FROM chat_legal_holds WHERE room_id = ? AND released_at IS NULL LIMIT 1", [roomId]).catch(() => [])) || [];
  return rows.length > 0;
}
export const HOLD_MESSAGE = "This chat is under a legal hold — messages in it cannot be deleted or changed for everyone.";

// The linked-group sync, set once the routes are registered (so a test or another module can run it).
export const linkedGroupSync: { run: ((roomId: number) => Promise<{ added: number; removed: number } | null>) | null } = { run: null };

export async function chatAudit(queryDB: ChatRouteDeps["queryDB"], actorId: number | null, action: string, roomId: number | null, detail: unknown) {
  await queryDB("INSERT INTO chat_audit (actor_id, action, room_id, detail) VALUES (?, ?, ?, ?)", [actorId, action, roomId, detail == null ? null : JSON.stringify(detail).slice(0, 4000)]).catch(() => {});
}

// How many messages the retention period would erase now (rooms under a hold excluded).
export async function retentionPreview(queryDB: ChatRouteDeps["queryDB"], days: number): Promise<{ messages: number; rooms: number; files: number }> {
  const row: any = ((await queryDB(
    `SELECT COUNT(*) AS n, COUNT(DISTINCT room_id) AS r, SUM(attachment_path IS NOT NULL) AS f FROM chat_messages
      WHERE created_at < NOW() - INTERVAL ? DAY AND room_id NOT IN (${HELD_SQL})`, [days])) || [])[0] || {};
  return { messages: Number(row.n || 0), rooms: Number(row.r || 0), files: Number(row.f || 0) };
}

// Erases messages (and their files) older than the retention period; returns how many. Does nothing
// when no period is set. Called by the daily job and by "Run now" (Admin Panel -> Chat Data).
export async function runChatRetention(queryDB: ChatRouteDeps["queryDB"], actorId: number | null): Promise<{ messages: number; rooms: number }> {
  await queryDB("DELETE FROM chat_receipt_times WHERE reached_at < NOW() - INTERVAL ? DAY", [RECEIPT_TIMES_DAYS + 1]).catch(() => {});
  const pol: any = ((await queryDB("SELECT retention_days FROM chat_policy WHERE id = 1").catch(() => [])) || [])[0];
  const days = Number(pol?.retention_days || 0);
  if (!days) {
    await sweepChatArchive(queryDB);
    return { messages: 0, rooms: 0 };
  }
  let total = 0;
  const rooms = new Set<number>();
  for (let round = 0; round < 40; round++) {
    const batch: any[] = (await queryDB(
      `SELECT id, room_id, attachment_path FROM chat_messages WHERE created_at < NOW() - INTERVAL ? DAY AND room_id NOT IN (${HELD_SQL}) ORDER BY id LIMIT 500`, [days])) || [];
    if (!batch.length) break;
    await queryDB(`DELETE FROM chat_messages WHERE id IN (${batch.map(() => "?").join(",")})`, batch.map((b) => Number(b.id)));
    for (const b of batch) {
      rooms.add(Number(b.room_id));
      if (b.attachment_path) await removeChatFileIfUnused(queryDB, b.attachment_path);
    }
    total += batch.length;
  }
  // Copies of deleted messages follow the same period.
  await sweepChatArchive(queryDB);
  if (total) await chatAudit(queryDB, actorId, "retention_run", null, { days, messages: total, rooms: rooms.size, by: actorId ? "superadmin" : "daily job" });
  return { messages: total, rooms: rooms.size };
}

// "X has read it" goes to the room — except that someone who turned read
// receipts off neither sends nor gets it (their own read is still recorded,
// for their unread count).
async function emitRead(io: SocketIOServer, queryDB: ChatRouteDeps["queryDB"], roomId: number, readerId: number, messageId: number) {
    const members: any[] = (await queryDB("SELECT user_id FROM chat_room_members WHERE room_id = ?", [roomId]).catch(() => [])) || [];
    const priv = await privacyOf(queryDB, members.map((m) => Number(m.user_id)));
    if (priv.get(readerId)?.receiptsOff) return;
    const hiding = members.map((m) => Number(m.user_id)).filter((id) => priv.get(id)?.receiptsOff);
    let target = io.to(`room:${roomId}`);
    if (hiding.length) target = target.except(hiding.map((id) => `user:${id}`));
    target.emit("message_read", { roomId, userId: readerId, messageId });
  }

async function upsertRead(queryDB: ChatRouteDeps["queryDB"], roomId: number, userId: number, messageId: number): Promise<void> {
  await queryDB(
    `INSERT INTO chat_room_reads (room_id, user_id, last_read_message_id, delivered_up_to)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       last_read_message_id = GREATEST(COALESCE(last_read_message_id, 0), VALUES(last_read_message_id)),
       delivered_up_to = GREATEST(COALESCE(delivered_up_to, 0), VALUES(delivered_up_to))`,
    [roomId, userId, messageId, messageId]
  );
  await keepReceiptTime(queryDB, roomId, userId, "read", messageId);
}
const RECEIPT_TIMES_DAYS = 90;
// The time of one step (Message info). Never holds up the step itself.
const keepReceiptTime = (queryDB: ChatRouteDeps["queryDB"], roomId: number, userId: number, kind: "delivered" | "read", messageId: number) =>
  queryDB("INSERT IGNORE INTO chat_receipt_times (room_id, user_id, kind, up_to) VALUES (?, ?, ?, ?)", [roomId, userId, kind, messageId]).catch(() => {});

// "Delivered" = the message reached the person's device. A person with a live
// connection in the room gets it the moment it is sent; someone who was away
// gets it when they connect again (markAllDelivered). Read implies delivered.
async function markDelivered(io: SocketIOServer, queryDB: ChatRouteDeps["queryDB"], roomId: number, userId: number, messageId: number): Promise<void> {
  await queryDB(
    `INSERT INTO chat_room_reads (room_id, user_id, delivered_up_to) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE delivered_up_to = GREATEST(COALESCE(delivered_up_to, 0), VALUES(delivered_up_to))`,
    [roomId, userId, messageId]
  );
  await keepReceiptTime(queryDB, roomId, userId, "delivered", messageId);
  io.to(`room:${roomId}`).emit("message_delivered", { roomId, userId, messageId });
}
export async function deliverToOnline(io: SocketIOServer, queryDB: ChatRouteDeps["queryDB"], message: any): Promise<void> {
  try {
    if (!message || message.message_type === "system") return;
    const sockets = await io.in(`room:${message.room_id}`).fetchSockets();
    const ids = new Set<number>(sockets.map((s) => Number((s.data as any)?.user?.id)).filter((id) => id > 0 && id !== Number(message.sender_id)));
    for (const id of ids) await markDelivered(io, queryDB, Number(message.room_id), id, Number(message.id));
  } catch {
    // a missed delivery tick is corrected by the next one
  }
}
// An account that just connected has "received" everything sent while it was away.
async function markAllDelivered(io: SocketIOServer, queryDB: ChatRouteDeps["queryDB"], userId: number): Promise<void> {
  try {
    const rows: any[] =
      (await queryDB(
        `SELECT m.room_id, MAX(cm.id) AS last_id, MAX(rr.delivered_up_to) AS have
         FROM chat_room_members m
         JOIN chat_messages cm ON cm.room_id = m.room_id AND cm.sender_id <> ? AND cm.message_type <> 'system'
         LEFT JOIN chat_room_reads rr ON rr.room_id = m.room_id AND rr.user_id = m.user_id
         WHERE m.user_id = ? GROUP BY m.room_id`,
        [userId, userId]
      )) || [];
    for (const r of rows) if (Number(r.last_id) > Number(r.have || 0)) await markDelivered(io, queryDB, Number(r.room_id), userId, Number(r.last_id));
  } catch {
    // best effort
  }
}

// Chat access per account (users.can_use_chat, Module Access -> Chat; on
// unless turned off), cached briefly. A Superadmin always has it.
const chatAccessCache = new Map<number, { ok: boolean; at: number }>();
export async function canUseChat(queryDB: (sql: string, params?: any[]) => Promise<any>, userId: number): Promise<boolean> {
  // A mobile-app request with its own narrower access skips the shared cache (AppAccess.ts).
  const app = !!currentAppMask();
  const hit = app ? undefined : chatAccessCache.get(userId);
  if (hit && Date.now() - hit.at < 30 * 1000) return hit.ok;
  const rows: any[] | null = await queryDB("SELECT role, can_use_chat FROM users WHERE id = ?", [userId]).catch(() => null);
  if (!rows) return hit?.ok ?? false;
  const u = rows[0];
  const ok = !!u && (u.role === "superadmin" || Number(u.can_use_chat ?? 1) !== 0);
  if (!app) chatAccessCache.set(userId, { ok, at: Date.now() });
  return ok;
}
// SQL condition: the account in `alias` has Chat.
export const CHAT_ON_SQL = (alias: string) => `(${alias}.role = 'superadmin' OR COALESCE(${alias}.can_use_chat, 1) <> 0)`;

// SQL condition: the person in `alias` is still with the company — their login
// isn't blocked, and if they are an Employee, at least one of their Employee
// records is Active (a Superadmin always counts). Inactive people are left out
// of every Chat list: the directory, who can be added or forwarded to, a
// group's member list, and one-to-one chats in the list. What they wrote stays.
export const CHAT_PERSON_SQL = (alias: string) =>
  `(${alias}.role = 'superadmin' OR (COALESCE(${alias}.is_blocked, 0) = 0 AND (NOT EXISTS (SELECT 1 FROM all_employees ce WHERE ce.user_id = ${alias}.id) OR EXISTS (SELECT 1 FROM all_employees ce WHERE ce.user_id = ${alias}.id AND ce.is_active = 1))))`;

// Chat -> Auto reply (ChatAutoReply.ts): called after a message a person sent, never after an auto reply itself, so two away
// messages can't answer each other.
async function answerIfAway(io: SocketIOServer, queryDB: ChatRouteDeps["queryDB"], sent: any): Promise<void> {
  try {
    const r = await autoReplyFor(queryDB, sent, `${CHAT_ON_SQL("u")} AND ${CHAT_PERSON_SQL("u")}`);
    if (!r) return;
    // A breath, so it lands after the message it answers on every screen.
    await new Promise((done) => setTimeout(done, 600));
    const message = await insertChatMessage(queryDB, { roomId: r.roomId, senderId: r.fromId, messageType: "text", content: r.text, payload: '{"auto":1}' });
    io.to(`room:${r.roomId}`).emit("receive_message", message);
    io.to(`user:${r.fromId}`).emit("auto_reply_changed");
    void notifyNewMessage(queryDB, message);
    void deliverToOnline(io, queryDB, message);
  } catch (err: any) {
    console.warn("⚠️ Chat auto reply: " + err?.message);
  }
}

export function registerChatRoutes(app: Express, io: SocketIOServer, deps: ChatRouteDeps) {
  const { authenticateToken, queryDB } = deps;

  // Every Chat route below needs Chat access (the push-token routes don't:
  // the app's push registration carries every other notification too).
  const requireChat = async (req: any, res: any, next: any) => {
    if (await canUseChat(queryDB, Number(req.user?.id))) return next();
    res.status(403).json({ error: "Chatbox is not turned on for your account. Ask your Superadmin.", code: "CHAT_OFF" });
  };
  registerQuickReplyRoutes(app, { authenticateToken, requireChat, queryDB });
  registerAutoReplyRoutes(app, io, { authenticateToken, requireChat, queryDB, personSql: `${CHAT_ON_SQL("u")} AND ${CHAT_PERSON_SQL("u")}` });
  // Of these accounts, the ones that have Chat.
  const withChat = async (ids: number[]): Promise<number[]> => {
    if (ids.length === 0) return [];
    const rows: any[] = await queryDB(`SELECT id FROM users u WHERE id IN (${ids.map(() => "?").join(",")}) AND ${CHAT_ON_SQL("u")} AND ${CHAT_PERSON_SQL("u")}`, ids);
    return rows.map((r: any) => Number(r.id));
  };
  // A centred note in the chat ("Rahim changed the group name to …"), seen by
  // everyone in it; never a push, never counted as unread.
  const nameOf = async (id: number): Promise<string> =>
    String((((await queryDB("SELECT name FROM users WHERE id = ?", [id]).catch(() => [])) || [])[0] || {}).name || "Someone");
  const namesOf = async (ids: number[]): Promise<string> => {
    if (!ids.length) return "";
    const rows: any[] = (await queryDB(`SELECT name FROM users WHERE id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => [])) || [];
    const n = rows.map((r) => r.name);
    return n.length <= 1 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
  };
  const postSystem = async (roomId: number, actorId: number, text: string) => {
    try {
      const message = await insertChatMessage(queryDB, { roomId, senderId: actorId, messageType: "system", content: text });
      io.to(`room:${roomId}`).emit("receive_message", message);
    } catch {
      // a note is a nicety — the change itself is already saved
    }
  };
  // ---- A community's people come from its groups (WhatsApp Community) ----------
  // Everyone in a community's groups is in the community too (marked auto_linked). It only adds: taken out of a group,
  // even the last one, they stay in the community until they leave it or an admin takes them out of it. Someone who did
  // leave it (or was taken out) is not put back (chat_link_optout). Runs after every change to a group's members, and
  // with the 10-minute job for anything missed.
  const syncCommunity = async (communityId: number, actorId?: number): Promise<{ added: number }> => {
    const room = ((await queryDB("SELECT id, type, created_by FROM chat_rooms WHERE id = ?", [communityId])) || [])[0];
    if (!room || room.type !== "community") return { added: 0 };
    const inGroups = "SELECT gm.user_id FROM chat_room_members gm JOIN chat_rooms g ON g.id = gm.room_id WHERE g.parent_room_id = ? AND g.type = 'group'";
    const missing: any[] =
      (await queryDB(
        `SELECT u.id FROM users u WHERE u.id IN (${inGroups}) AND ${CHAT_ON_SQL("u")} AND ${CHAT_PERSON_SQL("u")}
            AND NOT EXISTS (SELECT 1 FROM chat_room_members m WHERE m.room_id = ? AND m.user_id = u.id)
            AND NOT EXISTS (SELECT 1 FROM chat_link_optout o WHERE o.room_id = ? AND o.user_id = u.id)`,
        [communityId, communityId, communityId]
      )) || [];
    const added: number[] = [];
    for (const m of missing) {
      const r = await queryDB("INSERT IGNORE INTO chat_room_members (room_id, user_id, role, auto_linked) VALUES (?, ?, 'member', 1)", [communityId, m.id]);
      if (!r?.affectedRows) continue;
      added.push(Number(m.id));
      io.in(`user:${m.id}`).socketsJoin(`room:${communityId}`);
    }
    if (added.length) {
      const who = added.length <= 3 ? await namesOf(added) : `${added.length} people`;
      await postSystem(communityId, actorId || Number(room.created_by), `${who} joined from this community's groups`);
      io.to(`room:${communityId}`).emit("members_changed", { roomId: communityId });
    }
    return { added: added.length };
  };
  // After a group's members changed: bring its community (if it is in one) in step. Never fails the change itself.
  const groupMembersChanged = async (groupId: number, actorId?: number) => {
    try {
      const parent = Number(((await queryDB("SELECT parent_room_id FROM chat_rooms WHERE id = ?", [groupId])) || [])[0]?.parent_room_id || 0);
      if (parent) await syncCommunity(parent, actorId);
    } catch (err: any) {
      console.warn("⚠️ Could not bring the community's members in step: " + err.message);
    }
  };
  // A join request still to be decided: not from someone who got in another way meanwhile (added by hand, by a link).
  const WAITING_SQL = "q.status = 'pending' AND NOT EXISTS (SELECT 1 FROM chat_room_members jm WHERE jm.room_id = q.room_id AND jm.user_id = q.user_id)";
  const DISAPPEAR_LABEL: Record<number, string> = { 86400: "24 hours", 604800: "7 days", 7776000: "90 days" };


  // GET /api/chat/directory — every other account, for "start a new chat" /
  // "add members" pickers. Same company-wide visibility EmployeeDirectoryRoutes.ts
  // already grants every signed-in account (chat is internal, org-wide).
  app.get("/api/chat/directory", authenticateToken, requireChat, async (req: any, res) => {
    try {
      // Department / designation / Employee ID come from the one read of the employees below (7 Dec 2026 — before,
      // three sub-queries per person, each over the company-scoped employee list, slowed every Chat open).
      const [rows, emps, branchIdx] = await Promise.all([
        queryDB(
          `SELECT u.id, u.name, u.email, u.username, u.role
           FROM users u WHERE u.id != ? AND ${CHAT_ON_SQL("u")} AND ${CHAT_PERSON_SQL("u")} ORDER BY u.name ASC`,
          [req.user.id]
        ),
        // Head Office / Project, by the type of each person's Branch (Admin Panel -> Branches) — the same rule as a
        // Notice's audience — for the Head Office / Project filter in Chat.
        queryDB("SELECT user_id, department, designation, employee_id, branch_id, branch, division, unit FROM all_employees WHERE user_id IS NOT NULL ORDER BY id").catch(() => []),
        loadBranchIndex(queryDB)
      ]);
      const workOfUser = new Map<number, { department: any; designation: any; employee_code: any; branch: any }>();
      const placeOfUser = new Map<number, "head_office" | "project" | null>();
      // Where they work (Branch / Project · Division · Unit), as the Employee
      // Directory shows it, so typing a project's name in New Chat finds its people.
      const locationOfUser = new Map<number, string>();
      for (const e of (emps as any[]) || []) {
        const uid = Number(e.user_id);
        if (placeOfUser.has(uid)) continue;
        workOfUser.set(uid, { department: e.department ?? null, designation: e.designation ?? null, employee_code: e.employee_id ?? null, branch: e.branch ?? null });
        const kind = placeOf(e, branchIdx).kind;
        placeOfUser.set(uid, kind === "Project" ? "project" : kind === "Head Office" ? "head_office" : null);
        const parts = [e.branch, e.division, e.unit].map((v) => String(v || "").trim()).filter(Boolean);
        locationOfUser.set(uid, [...new Set(parts)].join(" · "));
      }
      res.json(
        ((rows as any[]) || []).map((r) => ({
          ...r,
          department: workOfUser.get(Number(r.id))?.department ?? null,
          designation: workOfUser.get(Number(r.id))?.designation ?? null,
          employee_code: workOfUser.get(Number(r.id))?.employee_code ?? null,
          branch: workOfUser.get(Number(r.id))?.branch ?? null,
          place: placeOfUser.get(Number(r.id)) ?? null,
          location: locationOfUser.get(Number(r.id)) || null
        }))
      );
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/chat/rooms — every room this account belongs to, with a last-message
  // preview and unread count, newest activity first.
  app.get("/api/chat/rooms", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const userId = req.user.id;
      const rooms = await queryDB(
        `SELECT r.id, r.type, r.title, r.parent_room_id, r.created_by, r.is_self,
                (r.avatar_data IS NOT NULL) AS has_avatar, r.avatar_version, r.description,
                r.info_admins_only, r.send_admins_only, r.disappear_seconds,
                IF(st.muted_until > NOW(), st.muted_until, NULL) AS muted_until,
                COALESCE(st.archived, 0) AS archived, st.pinned_at, COALESCE(st.marked_unread, 0) AS marked_unread,
                COALESCE(st.favorite, 0) AS favorite, st.hidden_after_id, COALESCE(st.notify_mode, 'all') AS notify_mode,
                m.role AS my_role,
                lm.id AS last_message_id, IF(lm.unsent_at IS NULL, lm.content, 'This message was deleted') AS last_message_content,
                IF(lm.unsent_at IS NULL, lm.message_type, 'text') AS last_message_type, lm.sender_id AS last_message_sender_id,
                lm.created_at AS last_message_at, (lm.unsent_at IS NOT NULL) AS last_message_unsent,
                IF(lm.unsent_at IS NULL, lm.attachment_filename, NULL) AS last_message_filename,
                IF(lm.unsent_at IS NULL AND lm.message_type = 'video', lm.attachment_path, NULL) AS _last_path,
                IF(lm.unsent_at IS NULL, lm.payload, NULL) AS _last_payload
         FROM chat_room_members m
         JOIN chat_rooms r ON r.id = m.room_id
         LEFT JOIN chat_room_settings st ON st.user_id = m.user_id AND st.room_id = r.id
         LEFT JOIN chat_messages lm ON lm.id = (
           SELECT id FROM chat_messages WHERE room_id = r.id AND deleted_at IS NULL AND (expires_at IS NULL OR expires_at > NOW()) ORDER BY id DESC LIMIT 1
         )
         WHERE m.user_id = ?
           -- "Delete chat": gone from this list until a newer message comes.
           AND (st.hidden_after_id IS NULL OR COALESCE(lm.id, 0) > st.hidden_after_id)
           -- "My notes" only while the account has Chat -> message yourself.
           AND (r.is_self = 0 OR ? = 1)
           -- A one-to-one chat with someone who has left (inactive / blocked) is not listed.
           AND (r.type <> 'direct' OR NOT EXISTS (
             SELECT 1 FROM chat_room_members om JOIN users ou ON ou.id = om.user_id
             WHERE om.room_id = r.id AND om.user_id <> m.user_id AND NOT ${CHAT_PERSON_SQL("ou")}
           ))
         ORDER BY COALESCE(lm.created_at, r.created_at) DESC`,
        [userId, (await notesAllowed(queryDB, req.user)) ? 1 : 0]
      );
      // This account's own chat lists, per room.
      const listRows: any[] =
        (await queryDB("SELECT lr.room_id, lr.list_id FROM chat_list_rooms lr JOIN chat_lists l ON l.id = lr.list_id WHERE l.user_id = ?", [userId]).catch(() => [])) || [];
      const listsOf = new Map<number, number[]>();
      for (const x of listRows) listsOf.set(Number(x.room_id), [...(listsOf.get(Number(x.room_id)) || []), Number(x.list_id)]);

      const unreadRows = await queryDB(
        `SELECT rm.room_id, COUNT(*) AS unread
         -- Start from this account's rooms and read each one only after where it stopped reading (the
         -- (room_id, id) index): reading every message and dropping the read ones afterwards took ~0.5 s
         -- at 400 rooms / 400k messages, this ~25 ms.
         FROM chat_room_members rm
         LEFT JOIN chat_room_reads rr ON rr.room_id = rm.room_id AND rr.user_id = ?
         STRAIGHT_JOIN chat_messages cm ON cm.room_id = rm.room_id AND cm.id > COALESCE(rr.last_read_message_id, 0)
         WHERE rm.user_id = ? AND cm.sender_id != ? AND cm.deleted_at IS NULL AND cm.message_type <> 'system'
           AND (cm.expires_at IS NULL OR cm.expires_at > NOW())
           -- Not ones this account cleared or deleted the chat for.
           AND NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = rm.user_id)
         GROUP BY rm.room_id`,
        [userId, userId, userId]
      );
      const unreadByRoom = new Map<number, number>(unreadRows.map((r: any) => [r.room_id, Number(r.unread)]));

      // How many of a group's unread messages name this account (@you / @all): the "@" beside the count (2 Jan 2027).
      // Only messages with an "@" in chats that have something unread are looked at, the newest 500.
      const namedByRoom = new Map<number, number>();
      const groupIds = rooms.filter((r: any) => r.type !== "direct" && unreadByRoom.get(r.id)).map((r: any) => r.id);
      if (groupIds.length) {
        const marks = groupIds.map(() => "?").join(",");
        const withAt: any[] =
          (await queryDB(
            `SELECT cm.room_id, cm.sender_id, cm.content, cm.payload
             FROM chat_room_members rm
             LEFT JOIN chat_room_reads rr ON rr.room_id = rm.room_id AND rr.user_id = rm.user_id
             STRAIGHT_JOIN chat_messages cm ON cm.room_id = rm.room_id AND cm.id > COALESCE(rr.last_read_message_id, 0)
             WHERE rm.user_id = ? AND rm.room_id IN (${marks}) AND cm.sender_id <> ? AND INSTR(cm.content, '@') > 0
               AND cm.deleted_at IS NULL AND cm.unsent_at IS NULL AND cm.message_type <> 'system'
               AND (cm.expires_at IS NULL OR cm.expires_at > NOW())
               AND NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = rm.user_id)
             ORDER BY cm.id DESC LIMIT 500`,
            [userId, ...groupIds, userId]
          ).catch(() => [])) || [];
        const inRooms = [...new Set(withAt.map((m) => m.room_id))];
        const people: any[] = inRooms.length
          ? (await queryDB(`SELECT m.room_id, u.id, u.name FROM chat_room_members m JOIN users u ON u.id = m.user_id WHERE m.room_id IN (${inRooms.map(() => "?").join(",")})`, inRooms).catch(() => [])) || []
          : [];
        const peopleOf = new Map<number, any[]>();
        for (const p of people) peopleOf.has(p.room_id) ? peopleOf.get(p.room_id)!.push(p) : peopleOf.set(p.room_id, [p]);
        for (const m of withAt) if (namedAmong(m, peopleOf.get(m.room_id) || []).includes(Number(userId))) namedByRoom.set(m.room_id, (namedByRoom.get(m.room_id) || 0) + 1);
      }

      const directRoomIds = rooms.filter((r: any) => r.type === "direct").map((r: any) => r.id);
      const otherParticipantByRoom = new Map<number, any>();
      if (directRoomIds.length > 0) {
        const placeholders = directRoomIds.map(() => "?").join(",");
        const others = await queryDB(
          `SELECT m.room_id, u.id, u.name, u.email, u.username
           FROM chat_room_members m
           JOIN users u ON u.id = m.user_id
           WHERE m.room_id IN (${placeholders}) AND m.user_id != ?`,
          [...directRoomIds, userId]
        );
        for (const o of others) otherParticipantByRoom.set(o.room_id, o);
      }

      // Ticks on the chats whose last message is this account's own — the same rule as inside the chat (receiptsData):
      // read / reached by everyone who is still here; read receipts off (theirs or yours) = never "read".
      const mine = rooms.filter((r: any) => Number(r.last_message_sender_id) === Number(userId) && !Number(r.is_self) && r.last_message_type !== "system" && !Number(r.last_message_unsent));
      const stateOf = new Map<number, string>(mine.map((r: any) => [Number(r.id), "sent"]));
      if (mine.length) {
        const iHide = !!(await privacyOf(queryDB, [Number(userId)])).get(Number(userId))?.receiptsOff;
        const far: any[] =
          (await queryDB(
            `SELECT m.room_id,
                    MIN(IF((pu.role = 'superadmin' OR pu.can_use_chat_privacy = 1) AND pu.chat_receipts_off = 1, 0, COALESCE(rr.last_read_message_id, 0))) AS seen,
                    MIN(GREATEST(COALESCE(rr.delivered_up_to, 0), COALESCE(rr.last_read_message_id, 0))) AS reached
             FROM chat_room_members m JOIN users pu ON pu.id = m.user_id LEFT JOIN chat_room_reads rr ON rr.room_id = m.room_id AND rr.user_id = m.user_id
             WHERE m.room_id IN (${mine.map(() => "?").join(",")}) AND m.user_id <> ? AND ${CHAT_PERSON_SQL("pu")}
             GROUP BY m.room_id`,
            [...mine.map((r: any) => r.id), userId]
          ).catch(() => [])) || [];
        const farOf = new Map<number, any>(far.map((f) => [Number(f.room_id), f]));
        for (const r of mine) {
          const f = farOf.get(Number(r.id));
          if (f && !iHide && Number(f.seen) >= Number(r.last_message_id)) stateOf.set(Number(r.id), "read");
          else if (f && Number(f.reached) >= Number(r.last_message_id)) stateOf.set(Number(r.id), "delivered");
        }
      }
      // A video's length (by the file's path as a value, not joined: the two tables' text collation can differ).
      const paths = rooms.map((r: any) => r._last_path).filter(Boolean);
      const lengths: any[] = paths.length ? (await queryDB(`SELECT attachment_path, seconds FROM chat_attachment_thumbs WHERE attachment_path IN (${paths.map(() => "?").join(",")})`, paths).catch(() => [])) || [] : [];
      const lengthOf = new Map<string, number | null>(lengths.map((t) => [String(t.attachment_path), t.seconds ?? null]));

      // A reaction put on after the last message is what the list shows, like WhatsApp: 'You reacted ✅ to: "Photo"'. Your
      // own, one on your message, or any in a one-to-one chat; never on a message you no longer see. It doesn't move the
      // chat up or count as unread.
      const reactionOf = new Map<number, any>();
      const lastIds = rooms.map((r: any) => Number(r.last_message_id)).filter(Boolean);
      if (lastIds.length) {
        const reacted: any[] =
          (await queryDB(
            `SELECT r.room_id, r.message_id, r.user_id, r.emoji, u.name, cm.content, cm.message_type, cm.attachment_filename, cm.payload
             FROM chat_messages lm
             STRAIGHT_JOIN chat_message_reactions r ON r.room_id = lm.room_id AND (r.created_at > lm.created_at OR (r.created_at = lm.created_at AND r.message_id = lm.id))
             JOIN chat_rooms rm ON rm.id = r.room_id
             JOIN chat_messages cm ON cm.id = r.message_id
             JOIN users u ON u.id = r.user_id
             WHERE lm.id IN (${lastIds.map(() => "?").join(",")})
               AND (r.user_id = ? OR cm.sender_id = ? OR rm.type = 'direct')
               AND cm.deleted_at IS NULL AND cm.unsent_at IS NULL AND (cm.expires_at IS NULL OR cm.expires_at > NOW())
               AND NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = ?)
             ORDER BY r.created_at, r.message_id`,
            [...lastIds, userId, userId, userId]
          ).catch(() => [])) || [];
        for (const x of reacted) {
          reactionOf.set(Number(x.room_id), {
            message_id: Number(x.message_id),
            user_id: Number(x.user_id),
            name: x.name,
            emoji: x.emoji,
            content: wordsOf({ content: x.content, payload: x.payload }) || x.content,
            message_type: x.message_type,
            filename: x.attachment_filename || null
          });
        }
      }

      // This account's conversation backgrounds (room 0 = its default).
      const wp: any[] = (await queryDB("SELECT room_id, wallpaper FROM chat_wallpapers WHERE user_id = ?", [userId]).catch(() => [])) || [];
      const wallpaperOf = new Map<number, string>(wp.map((w: any) => [Number(w.room_id), String(w.wallpaper)]));
      res.json(
        rooms.map(({ _last_path, _last_payload, ...r }: any) => ({
          ...r,
          last_message_content: wordsOf({ content: r.last_message_content, payload: _last_payload }) || r.last_message_content,
          last_message_unsent: !!Number(r.last_message_unsent),
          last_message_seconds: _last_path ? lengthOf.get(String(_last_path)) ?? null : null,
          last_message_state: stateOf.get(Number(r.id)) || null,
          last_reaction: reactionOf.get(Number(r.id)) || null,
          wallpaper: wallpaperOf.get(Number(r.id)) || wallpaperOf.get(0) || null,
          unread_count: unreadByRoom.get(r.id) || 0,
          unread_mentions: namedByRoom.get(r.id) || 0,
          archived: !!Number(r.archived),
          pinned: !!r.pinned_at,
          marked_unread: !!Number(r.marked_unread),
          favorite: !!Number(r.favorite),
          list_ids: listsOf.get(Number(r.id)) || [],
          is_self: !!Number(r.is_self),
          other_participant: r.type === "direct" ? otherParticipantByRoom.get(r.id) || null : null
        }))
      );
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/chat/unread-count — total unread across every room, for the
  // Navbar chat bell badge (same idea as AlertsBell's /api/alerts/unread-count).
  app.get("/api/chat/unread-count", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const userId = req.user.id;
      const rows = await queryDB(
        `SELECT COUNT(*) AS count
         -- Start from this account's rooms and read each one only after where it stopped reading (the
         -- (room_id, id) index): reading every message and dropping the read ones afterwards took ~0.5 s
         -- at 400 rooms / 400k messages, this ~25 ms.
         FROM chat_room_members rm
         LEFT JOIN chat_room_reads rr ON rr.room_id = rm.room_id AND rr.user_id = ?
         STRAIGHT_JOIN chat_messages cm ON cm.room_id = rm.room_id AND cm.id > COALESCE(rr.last_read_message_id, 0)
         WHERE rm.user_id = ? AND cm.sender_id != ? AND cm.deleted_at IS NULL AND cm.message_type <> 'system'
           AND (cm.expires_at IS NULL OR cm.expires_at > NOW())
           AND NOT EXISTS (SELECT 1 FROM chat_room_settings st WHERE st.user_id = rm.user_id AND st.room_id = cm.room_id AND (st.muted_until > NOW() OR st.archived = 1))
           AND NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = rm.user_id)`,
        [userId, userId, userId]
      );
      // Muted and archived chats keep their own unread number in the list but don't add to the bell.
      res.json({ count: Number(rows[0]?.count || 0) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/chat/self — "My notes" (Chat -> message yourself): this account's own chat, made the first time and
  // reused after. Only its owner is a member, so nobody else can read it; there is no one to notify, call or see it.
  app.post("/api/chat/self", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const userId = Number(req.user.id);
      if (!(await notesAllowed(queryDB, req.user))) return res.status(403).json({ error: "Message yourself is not turned on for your account." });
      const found: any[] = await queryDB(
        `SELECT r.id FROM chat_rooms r JOIN chat_room_members m ON m.room_id = r.id AND m.user_id = ?
         WHERE r.type = 'direct' AND r.is_self = 1 ORDER BY r.id LIMIT 1`,
        [userId]
      );
      let roomId = found[0]?.id ? Number(found[0].id) : 0;
      if (!roomId) {
        const result = await queryDB("INSERT INTO chat_rooms (type, created_by, is_self) VALUES ('direct', ?, 1)", [userId]);
        roomId = Number(result.insertId);
        await queryDB("INSERT INTO chat_room_members (room_id, user_id, role) VALUES (?, ?, 'member')", [roomId, userId]);
      }
      await queryDB("UPDATE chat_room_settings SET hidden_after_id = NULL WHERE user_id = ? AND room_id = ?", [userId, roomId]).catch(() => {});
      io.in(`user:${userId}`).socketsJoin(`room:${roomId}`);
      res.json({ id: roomId, type: "direct", is_self: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/chat/rooms — create (or, for 'direct', reuse) a room.
  // Body: { type: 'direct'|'group'|'community', title?, memberIds: number[] }
  app.post("/api/chat/rooms", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const userId = req.user.id;
      const { type, title, memberIds } = req.body || {};
      if (!["direct", "group", "community"].includes(type)) {
        return res.status(400).json({ error: "type must be 'direct', 'group', or 'community'." });
      }
      const asked: number[] = Array.isArray(memberIds) ? memberIds.map(Number).filter((n) => Number.isFinite(n) && n !== userId) : [];
      // Only accounts that have Chat can be chatted with or added.
      const ids = await withChat(asked);
      if (ids.length < asked.length && type === "direct") return res.status(400).json({ error: "Chatbox is not turned on for that account." });

      if (type === "direct") {
        if (ids.length !== 1) return res.status(400).json({ error: "Direct chat needs exactly one other member." });
        const roomId = await findOrCreateDirectRoom(queryDB, userId, ids[0]);
        // Starting the chat again after "Delete chat" brings it back to the list.
        await queryDB("UPDATE chat_room_settings SET hidden_after_id = NULL WHERE user_id = ? AND room_id = ?", [userId, roomId]).catch(() => {});
        // Both people's open sockets join it now, so the first message reaches the other one live.
        for (const id of [userId, ids[0]]) io.in(`user:${id}`).socketsJoin(`room:${roomId}`);
        return res.json({ id: roomId, type: "direct" });
      }

      if (!title || !String(title).trim()) {
        return res.status(400).json({ error: `${type === "group" ? "Group" : "Community"} name is required.` });
      }
      const result = await queryDB("INSERT INTO chat_rooms (type, title, created_by) VALUES (?, ?, ?)", [
        type,
        String(title).trim(),
        userId
      ]);
      const roomId = result.insertId;
      await queryDB("INSERT INTO chat_room_members (room_id, user_id, role) VALUES (?, ?, 'admin')", [roomId, userId]);
      for (const memberId of ids) {
        await queryDB("INSERT IGNORE INTO chat_room_members (room_id, user_id, role) VALUES (?, ?, 'member')", [
          roomId,
          memberId
        ]);
      }
      // Every member's open sockets join it before the first note, so it all arrives live.
      for (const id of [userId, ...ids]) io.in(`user:${id}`).socketsJoin(`room:${roomId}`);
      await postSystem(roomId, userId, `${await nameOf(userId)} created ${type === "community" ? "the community" : "the group"} "${String(title).trim()}"`);
      if (ids.length) await postSystem(roomId, userId, `${await nameOf(userId)} added ${await namesOf(ids)}`);
      res.json({ id: roomId, type, title: String(title).trim() });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/chat/rooms/:id/subgroups — attach an existing 'group' room as
  // a sub-group of this 'community' room (WhatsApp Community). Community
  // admin only. Body: { groupRoomId }
  app.post("/api/chat/rooms/:id/subgroups", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const communityId = Number(req.params.id);
      const groupRoomId = Number(req.body?.groupRoomId);
      if (!Number.isFinite(groupRoomId)) return res.status(400).json({ error: "groupRoomId is required." });

      const community = await queryDB("SELECT id, type FROM chat_rooms WHERE id = ?", [communityId]);
      if (community.length === 0 || community[0].type !== "community") {
        return res.status(404).json({ error: "Community not found." });
      }
      if (!(await isRoomAdmin(queryDB, communityId, req.user))) {
        return res.status(403).json({ error: "Only a Community admin can attach a group." });
      }
      const group = await queryDB("SELECT id, type, parent_room_id FROM chat_rooms WHERE id = ?", [groupRoomId]);
      if (group.length === 0 || group[0].type !== "group") {
        return res.status(404).json({ error: "Group not found." });
      }
      if (!(await isRoomAdmin(queryDB, groupRoomId, req.user))) {
        return res.status(403).json({ error: "You must be an admin of that group too." });
      }
      await queryDB("UPDATE chat_rooms SET parent_room_id = ? WHERE id = ?", [communityId, groupRoomId]);
      // Its people join the community now; they stay in a community it was in before.
      const { added } = await syncCommunity(communityId, req.user.id);
      res.json({ success: true, added });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The Communities section (Module Access -> Chat: Communities, off by default): a community's groups, for a member
  // of that community. Groups they are not in show by name and member count only (never messages or members), with
  // Join — or Ask to join when the group needs an admin's approval (same rules as joining by invite link).
  const hasCommunities = async (user: any): Promise<boolean> => {
    if (user?.role === "superadmin") return true;
    const me: any[] = (await queryDB("SELECT can_view_chat_communities AS ok FROM users WHERE id = ?", [user.id])) || [];
    return Number(me[0]?.ok) === 1;
  };
  const COMMUNITIES_DENIED = { error: "Communities are not turned on for your account.", code: "COMMUNITIES_NOT_ALLOWED" };
  // The community (when this person may see its groups) or an error to send.
  const communityFor = async (req: any): Promise<{ id: number; title: string } | { status: number; body: any }> => {
    if (!(await hasCommunities(req.user))) return { status: 403, body: COMMUNITIES_DENIED };
    const communityId = Number(req.params.id);
    const rows: any[] = (await queryDB("SELECT id, type, title FROM chat_rooms WHERE id = ?", [communityId])) || [];
    if (!rows.length || rows[0].type !== "community") return { status: 404, body: { error: "Community not found." } };
    if (!(await isMember(queryDB, communityId, req.user.id))) return { status: 403, body: { error: "Not a member of this community." } };
    return { id: communityId, title: String(rows[0].title || "Community") };
  };
  app.get("/api/chat/communities/:id/groups", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const c = await communityFor(req);
      if ("status" in c) return res.status(c.status).json(c.body);
      const rows: any[] =
        (await queryDB(
          `SELECT r.id, r.title, (r.avatar_data IS NOT NULL) AS has_avatar, r.avatar_version,
                  (SELECT COUNT(*) FROM chat_room_members m WHERE m.room_id = r.id) AS member_count,
                  EXISTS(SELECT 1 FROM chat_room_members m WHERE m.room_id = r.id AND m.user_id = ?) AS is_member,
                  (SELECT q.status FROM chat_join_requests q WHERE q.room_id = r.id AND q.user_id = ?) AS my_request,
                  (SELECT COUNT(*) FROM chat_join_requests q WHERE q.room_id = r.id AND ${WAITING_SQL}
                     AND EXISTS (SELECT 1 FROM chat_room_members a WHERE a.room_id = r.id AND a.user_id = ? AND a.role = 'admin')) AS waiting
           FROM chat_rooms r WHERE r.parent_room_id = ? AND r.type = 'group' ORDER BY r.title`,
          [req.user.id, req.user.id, req.user.id, c.id]
        )) || [];
      res.json(
        rows.map((r) => ({
          id: Number(r.id),
          title: r.title || "Group",
          has_avatar: !!Number(r.has_avatar),
          avatar_version: Number(r.avatar_version || 0),
          member_count: Number(r.member_count || 0),
          is_member: !!Number(r.is_member),
          needs_approval: req.user.role !== "superadmin",
          pending: r.my_request === "pending",
          // People asking to get in: only told to this group's own admins.
          waiting: Number(r.waiting || 0)
        }))
      );
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post("/api/chat/communities/:id/groups/:groupId/join", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const c = await communityFor(req);
      if ("status" in c) return res.status(c.status).json(c.body);
      const groupId = Number(req.params.groupId);
      const g: any = ((await queryDB("SELECT id, title FROM chat_rooms WHERE id = ? AND parent_room_id = ? AND type = 'group'", [groupId, c.id])) || [])[0];
      if (!g) return res.status(404).json({ error: "This group is not in the community." });
      if (await isMember(queryDB, groupId, req.user.id)) return res.json({ id: groupId });
      // Always a request, whatever the group's own "Approve new members" says (that is about its invite link): everyone
      // in any of the groups is in the community, so a straight Join would open every group to all of them.
      if (req.user.role !== "superadmin") {
        const mine = ((await queryDB("SELECT id, status, decided_at FROM chat_join_requests WHERE room_id = ? AND user_id = ?", [groupId, req.user.id])) || [])[0];
        if (mine?.status === "pending") return res.json({ id: groupId, pending: true });
        if (mine?.status === "denied" && Date.now() - new Date(mine.decided_at).getTime() < 24 * 3600_000) return res.status(403).json({ error: "A group admin declined your request. You can ask again tomorrow.", code: "JOIN_DECLINED" });
        const admins: any[] =
          (await queryDB(`SELECT m.user_id FROM chat_room_members m JOIN users u ON u.id = m.user_id WHERE m.room_id = ? AND m.role = 'admin' AND ${CHAT_ON_SQL("u")} AND ${CHAT_PERSON_SQL("u")}`, [groupId])) || [];
        if (!admins.length) return res.status(409).json({ error: "This group has no admin to ask. Ask your Superadmin to add you." });
        await queryDB(
          "INSERT INTO chat_join_requests (room_id, user_id, status) VALUES (?, ?, 'pending') ON DUPLICATE KEY UPDATE status = 'pending', decided_by = NULL, decided_at = NULL, created_at = NOW()",
          [groupId, req.user.id]
        );
        for (const a of admins) io.in(`user:${a.user_id}`).emit("join_requests_changed", { roomId: groupId });
        void sendPushToUserIds(queryDB, admins.map((a) => Number(a.user_id)), g.title || "Group", `${await nameOf(req.user.id)} asked to join`, { roomId: String(groupId) }, req.user.id);
        return res.json({ id: groupId, pending: true });
      }
      const r = await queryDB("INSERT IGNORE INTO chat_room_members (room_id, user_id, role) VALUES (?, ?, 'member')", [groupId, req.user.id]);
      if (r?.affectedRows) {
        io.in(`user:${req.user.id}`).socketsJoin(`room:${groupId}`);
        await postSystem(groupId, req.user.id, `${await nameOf(req.user.id)} joined from the community "${c.title}"`);
        io.to(`room:${groupId}`).emit("members_changed", { roomId: groupId });
        await groupMembersChanged(groupId, req.user.id);
      }
      res.json({ id: groupId });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/chat/rooms/:id/members
  // What the GET routes below answer, also put together by GET /open (one request to open a chat).
  const membersData = (roomId: number) =>
    queryDB(
      `SELECT m.user_id, u.name, u.email, u.username, m.role, m.joined_at,
              (SELECT e.employee_id FROM all_employees e WHERE e.user_id = u.id ORDER BY e.id LIMIT 1) AS employee_code,
              (SELECT e.designation FROM all_employees e WHERE e.user_id = u.id ORDER BY e.id LIMIT 1) AS designation,
              (SELECT e.department FROM all_employees e WHERE e.user_id = u.id ORDER BY e.id LIMIT 1) AS department
       FROM chat_room_members m JOIN users u ON u.id = m.user_id
       WHERE m.room_id = ? AND ${CHAT_PERSON_SQL("u")} ORDER BY (m.role = 'admin') DESC, u.name ASC`,
      [roomId]
    );
  app.get("/api/chat/rooms/:id/members", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      if (!(await isMember(queryDB, roomId, req.user.id))) {
        return res.status(403).json({ error: "Not a member of this room." });
      }
      res.json(await membersData(roomId));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/chat/rooms/:id/members — add members (group/community admin only).
  // Body: { userIds: number[] }
  app.post("/api/chat/rooms/:id/members", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const room = await queryDB("SELECT type FROM chat_rooms WHERE id = ?", [roomId]);
      if (room.length === 0) return res.status(404).json({ error: "Room not found." });
      if (room[0].type === "direct") return res.status(400).json({ error: "Cannot add members to a direct chat." });
      if (!(await isRoomAdmin(queryDB, roomId, req.user))) {
        return res.status(403).json({ error: "Only an admin of this room can add members." });
      }
      // Only accounts that have Chat can be added.
      const ids = await withChat(Array.isArray(req.body?.userIds) ? req.body.userIds.map(Number).filter(Number.isFinite) : []);
      const added: number[] = [];
      for (const memberId of ids) {
        const r = await queryDB("INSERT IGNORE INTO chat_room_members (room_id, user_id, role) VALUES (?, ?, 'member')", [
          roomId,
          memberId
        ]);
        if (r?.affectedRows) added.push(memberId);
      }
      for (const memberId of added) io.in(`user:${memberId}`).socketsJoin(`room:${roomId}`);
      if (added.length) await postSystem(roomId, req.user.id, `${await nameOf(req.user.id)} added ${await namesOf(added)}`);
      if (room[0].type === "community" && ids.length) {
        // Picked by hand, even someone who had left before.
        const marks = ids.map(() => "?").join(",");
        await queryDB(`UPDATE chat_room_members SET auto_linked = 0 WHERE room_id = ? AND user_id IN (${marks})`, [roomId, ...ids]);
        await queryDB(`DELETE FROM chat_link_optout WHERE room_id = ? AND user_id IN (${marks})`, [roomId, ...ids]);
      }
      io.to(`room:${roomId}`).emit("members_changed", { roomId });
      if (added.length) await groupMembersChanged(roomId, req.user.id);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // DELETE /api/chat/rooms/:id/members/:userId — remove a member (room admin),
  // or leave the room yourself (target === requester).
  app.delete("/api/chat/rooms/:id/members/:userId", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const targetUserId = Number(req.params.userId);
      const isSelf = targetUserId === req.user.id;
      if (!isSelf && !(await isRoomAdmin(queryDB, roomId, req.user))) {
        return res.status(403).json({ error: "Only an admin of this room can remove other members." });
      }
      const r = await queryDB("DELETE FROM chat_room_members WHERE room_id = ? AND user_id = ?", [roomId, targetUserId]);
      if (r?.affectedRows) {
        // A linked group, or a community filled from its groups, does not put someone back who left / was taken out on purpose.
        await queryDB("INSERT IGNORE INTO chat_link_optout (room_id, user_id) SELECT id, ? FROM chat_rooms WHERE id = ? AND (link_type IS NOT NULL OR type = 'community')", [targetUserId, roomId]).catch(() => {});
        io.in(`user:${targetUserId}`).socketsLeave(`room:${roomId}`);
        await postSystem(roomId, req.user.id, isSelf ? `${await nameOf(req.user.id)} left` : `${await nameOf(req.user.id)} removed ${await nameOf(targetUserId)}`);
      }
      io.to(`room:${roomId}`).emit("members_changed", { roomId });
      if (r?.affectedRows) await groupMembersChanged(roomId, req.user.id);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // PATCH /api/chat/rooms/:id/members/:userId — promote/demote. Body: { role: 'admin'|'member' }
  app.patch("/api/chat/rooms/:id/members/:userId", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const targetUserId = Number(req.params.userId);
      const role = req.body?.role;
      if (!["admin", "member"].includes(role)) return res.status(400).json({ error: "role must be 'admin' or 'member'." });
      if (!(await isRoomAdmin(queryDB, roomId, req.user))) {
        return res.status(403).json({ error: "Only an admin of this room can change roles." });
      }
      const r = await queryDB("UPDATE chat_room_members SET role = ? WHERE room_id = ? AND user_id = ? AND role <> ?", [role, roomId, targetUserId, role]);
      if (r?.affectedRows)
        await postSystem(
          roomId,
          req.user.id,
          role === "admin" ? `${await nameOf(req.user.id)} made ${await nameOf(targetUserId)} a group admin` : `${await nameOf(req.user.id)} dismissed ${await nameOf(targetUserId)} as admin`
        );
      io.to(`room:${roomId}`).emit("members_changed", { roomId });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/chat/rooms/:id/messages?beforeId=&limit= — newest-first page;
  // pass the oldest id already loaded as beforeId to load the next page back.
  app.get("/api/chat/rooms/:id/messages", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      if (!(await isMember(queryDB, roomId, req.user.id)) || (await selfRoomLocked(queryDB, roomId, req.user))) {
        return res.status(403).json({ error: "Not a member of this room." });
      }
      // Up to 300 in one go: opening a chat with many unread messages gets them in one request (7 Dec 2026).
      const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 300);
      const beforeId = req.query.beforeId ? Number(req.query.beforeId) : null;
      res.json(await messagesData(req, roomId, limit, beforeId));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  // The newest `limit` messages (before beforeId), oldest first.
  const messagesData = async (req: any, roomId: number, limit: number, beforeId: number | null) => {
      // Leaves out what this account deleted for itself ("Delete for me").
      const rows = await loadMessages(
        queryDB,
        `cm.room_id = ? AND cm.deleted_at IS NULL ${beforeId ? "AND cm.id < ?" : ""}
         AND NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = ?)`,
        // LIMIT is written in (an integer clamped above) rather than bound:
        // MySQL 8.0.22+ refuses a bound LIMIT that the driver sends as a
        // double ("Incorrect arguments to mysqld_stmt_execute").
        beforeId ? [roomId, beforeId, req.user.id] : [roomId, req.user.id],
        `ORDER BY cm.id DESC LIMIT ${limit}`,
        req.user.id
      );
      if (rows.length && (await threadsOn(queryDB, req.user.id))) {
        const counts = await replyCounts(queryDB, rows.map((r: any) => Number(r.id)), req.user.id);
        for (const r of rows) if (counts.has(Number(r.id))) r.reply_count = counts.get(Number(r.id));
      }
      return rows.reverse(); // oldest-first, ready to append/prepend in the UI
  };

  // GET /api/chat/rooms/:id/unread-marker — where this account stopped reading and how many messages from
  // others are waiting after that point (same rules as the chat list's badge). Asked for when a chat opens,
  // BEFORE it is marked read, so the thread can show "N unread messages" and start there.
  app.get("/api/chat/rooms/:id/unread-marker", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      if (!(await isMember(queryDB, roomId, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      res.json(await unreadMarkerData(roomId, Number(req.user.id)));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  const unreadMarkerData = async (roomId: number, userId: number) => {
    const rr: any[] = (await queryDB("SELECT last_read_message_id FROM chat_room_reads WHERE room_id = ? AND user_id = ?", [roomId, userId])) || [];
    const lastReadId = Number(rr[0]?.last_read_message_id || 0);
    const rows: any[] = await queryDB(
      `SELECT COUNT(*) AS unread, MIN(cm.id) AS first_id
         FROM chat_messages cm
        WHERE cm.room_id = ? AND cm.sender_id != ? AND cm.deleted_at IS NULL AND cm.message_type <> 'system'
          AND (cm.expires_at IS NULL OR cm.expires_at > NOW()) AND cm.id > ?
          AND NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = ?)`,
      [roomId, userId, lastReadId, userId]
    );
    return { lastReadId, unread: Number(rows[0]?.unread || 0), firstUnreadId: rows[0]?.first_id ? Number(rows[0].first_id) : null };
  };

  // POST /api/chat/rooms/:id/messages — REST send path, used for image/file
  // messages (base64 body) and as a fallback when the socket isn't connected.
  // Body: { content?, messageType, attachment_base64?, attachment_mimetype?,
  //          attachment_filename?, replyToId?, clientId? }
  // or the file itself as the body (any non-JSON Content-Type), with
  // ?messageType=&filename=&mimetype=&replyToId= in the query string.
  // The file arrives as the request body (any non-JSON Content-Type). It is checked BEFORE it is read — a member
  // who may send, within the rate limit and size cap — and then streamed to a temp file, so a 50 MB video never
  // sits in server memory (20 people sending at once did before). req.uploadTmp = { path, size }.
  const streamChatBody = async (req: any, res: any, next: any) => {
    const ct = String(req.headers["content-type"] || "");
    const hasBody = !!req.headers["transfer-encoding"] || Number(req.headers["content-length"] || 0) > 0;
    if (ct.includes("json") || !hasBody) return next();
    // The client may still be sending: answer, then close the connection so the rest is not read.
    const refuse = (status: number, body: any) => {
      res.setHeader("Connection", "close");
      res.status(status).json(body);
      req.resume();
    };
    try {
      const roomId = Number(req.params.id);
      if (!(await isMember(queryDB, roomId, req.user.id))) return refuse(403, { error: "Not a member of this room." });
      if (!(await roomRules(queryDB, roomId, req.user))?.canSend) return refuse(403, { error: SEND_ADMINS_ONLY });
      if (Number(req.headers["content-length"] || 0) > MAX_CHAT_ATTACHMENT_BYTES) return refuse(413, { error: "Attachment must be 50 MB or less." });
      const wait = chatRateCheck("file", Number(req.user.id));
      if (wait) return refuse(429, { error: TOO_FAST(wait), code: "RATE_LIMITED" });
      req.uploadTmp = await streamToChatTemp(req, MAX_CHAT_ATTACHMENT_BYTES);
      req.body = {};
      next();
    } catch (err: any) {
      if (res.headersSent) return;
      if (err instanceof UploadTooBig) return refuse(413, { error: "Attachment must be 50 MB or less." });
      // The phone dropped the connection part-way: nothing to answer, the temp file is already removed.
      res.status(400).json({ error: "The upload was cut off. Try again." });
    }
  };

  app.post("/api/chat/rooms/:id/messages", authenticateToken, requireChat, streamChatBody, async (req: any, res) => {
    const up: { path: string; size: number } | undefined = req.uploadTmp;
    try {
      const roomId = Number(req.params.id);
      if (!(await isMember(queryDB, roomId, req.user.id))) {
        return res.status(403).json({ error: "Not a member of this room." });
      }
      if (!(await roomRules(queryDB, roomId, req.user))?.canSend) return res.status(403).json({ error: SEND_ADMINS_ONLY });
      const raw = !!up;
      if (!raw) {
        // A typed message / poll / location / contact: the per-account rate and the length cap.
        const wait = chatRateCheck("msg", Number(req.user.id));
        if (wait) return res.status(429).json({ error: TOO_FAST(wait), code: "RATE_LIMITED" });
        if (String(req.body?.content || "").length > MAX_CHAT_TEXT) return res.status(400).json({ error: TOO_LONG, code: "TOO_LONG" });
      }
      // A file sent as the raw body may carry its caption in ?caption= (the
      // attach preview, ChatAttachPreview.tsx) — shown under the photo / file.
      const q = req.query || {};
      // Shared from another app on the phone (src/lib/shareIn.ts): its own switch.
      if (raw && q.via === "share" && !(await canShareIn(queryDB, req.user.id))) {
        return res.status(403).json({ error: "Sharing from the phone into Chat is not turned on for your account.", code: "SHARE_NOT_ALLOWED" });
      }
      const { content, messageType, attachment_base64, attachment_mimetype, attachment_filename, replyToId } = raw
        ? { content: typeof q.caption === "string" && q.caption.trim() ? q.caption.slice(0, 4000) : null, messageType: q.messageType, attachment_base64: null, attachment_mimetype: q.mimetype || req.headers["content-type"], attachment_filename: q.filename, replyToId: q.replyToId }
        : req.body || {};
      // A poll, a location or a contact card: its own switch (Module Access ->
      // Chat), checked here; seeing and answering one needs nothing.
      // A sticker (ChatStickerRoutes.ts): one that is on, for everyone with Chat. Its words "Sticker: Well done" stand for
      // it wherever there is only text (notification, reply, report, archive).
      if (messageType === "sticker") {
        if (raw) return res.status(400).json({ error: "Send this as JSON." });
        const st: any = ((await queryDB("SELECT id, name FROM chat_stickers WHERE id = ? AND enabled = 1", [Number(req.body?.stickerId) || 0])) || [])[0];
        if (!st) return res.status(404).json({ error: "This sticker is no longer available." });
        const message = await insertChatMessage(queryDB, {
          roomId, senderId: req.user.id, messageType: "sticker", content: `Sticker: ${st.name}`, payload: JSON.stringify({ stickerId: Number(st.id), name: st.name }),
          replyToId: req.body?.replyToId ? Number(req.body.replyToId) : null, clientId: req.body?.clientId
        });
        if (!message.duplicate) {
          await queryDB("UPDATE chat_stickers SET sent_count = sent_count + 1 WHERE id = ?", [st.id]);
          io.to(`room:${roomId}`).emit("receive_message", message);
          void notifyNewMessage(queryDB, message);
          void deliverToOnline(io, queryDB, message);
          void answerIfAway(io, queryDB, message);
        }
        return res.json(message);
      }
      if (["poll", "location", "contact"].includes(messageType)) {
        if (raw) return res.status(400).json({ error: "Send this as JSON." });
        const kind: "poll" | "location" | "contact" = messageType;
        const flag = { poll: "can_send_chat_poll", location: "can_send_chat_location", contact: "can_send_chat_contact" }[kind];
        const me: any[] = (await queryDB(`SELECT role, ${flag} AS ok FROM users WHERE id = ?`, [req.user.id])) || [];
        if (me[0]?.role !== "superadmin" && !Number(me[0]?.ok)) {
          return res.status(403).json({ error: `Sending a ${kind} is not turned on for your account.`, code: `${kind.toUpperCase()}_NOT_ALLOWED` });
        }
        const b = req.body || {};
        let richContent = "";
        let richPayload: string | null = null;
        let pollDef: { options: string[]; multi: boolean } | null = null;
        if (kind === "poll") {
          const question = String(b.poll?.question || "").replace(/\s+/g, " ").trim();
          const seen = new Set<string>();
          const options = (Array.isArray(b.poll?.options) ? b.poll.options : [])
            .map((o: any) => String(o ?? "").replace(/\s+/g, " ").trim())
            .filter((o: string) => o && !seen.has(o.toLowerCase()) && !!seen.add(o.toLowerCase()));
          if (!question || question.length > 300) return res.status(400).json({ error: "A poll needs a question (up to 300 letters)." });
          if (options.length < 2 || options.length > 10) return res.status(400).json({ error: "A poll needs 2 to 10 different options." });
          if (options.some((o: string) => o.length > 100)) return res.status(400).json({ error: "An option can be up to 100 letters." });
          richContent = question;
          pollDef = { options, multi: !!b.poll?.multi };
        } else if (kind === "location") {
          const lat = Number(b.location?.lat);
          const lng = Number(b.location?.lng);
          const acc = b.location?.accuracy == null ? null : Number(b.location.accuracy);
          if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return res.status(400).json({ error: "That is not a valid location." });
          richContent = "📍 Location";
          richPayload = JSON.stringify({ lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, accuracy: acc != null && Number.isFinite(acc) && acc >= 0 && acc < 1e6 ? Math.round(acc) : null });
        } else {
          const uid = Number(b.contactUserId);
          const who = ((await queryDB("SELECT id, name, email FROM users WHERE id = ?", [uid]).catch(() => [])) || [])[0];
          if (!who) return res.status(404).json({ error: "That person was not found." });
          const emp = ((await queryDB("/*unscoped*/ SELECT designation, department, email, phone, branch FROM all_employees WHERE user_id = ? ORDER BY is_active DESC LIMIT 1", [uid]).catch(() => [])) || [])[0];
          richContent = `👤 ${who.name}`;
          richPayload = JSON.stringify({ userId: Number(who.id), name: who.name, designation: emp?.designation || "", department: emp?.department || "", branch: emp?.branch || "", phone: emp?.phone || "", email: emp?.email || who.email || "" });
        }
        const message = await insertChatMessage(queryDB, {
          roomId, senderId: req.user.id, messageType: kind, content: richContent, payload: richPayload,
          replyToId: b.replyToId ? Number(b.replyToId) : null, clientId: b.clientId
        });
        let out = message;
        if (!message.duplicate && pollDef) {
          await queryDB("INSERT INTO chat_polls (message_id, multi) VALUES (?, ?)", [message.id, pollDef.multi ? 1 : 0]);
          for (let i = 0; i < pollDef.options.length; i++) await queryDB("INSERT INTO chat_poll_options (message_id, position, text) VALUES (?, ?, ?)", [message.id, i, pollDef.options[i]]);
          out = (await loadMessages(queryDB, "cm.id = ?", [message.id], "", req.user.id))[0];
        }
        if (!message.duplicate) {
          io.to(`room:${roomId}`).emit("receive_message", out);
          void notifyNewMessage(queryDB, out);
          void deliverToOnline(io, queryDB, out);
          void answerIfAway(io, queryDB, out);
        }
        return res.json(out);
      }
      let type = ["text", "image", "file", "audio", "video"].includes(messageType) ? messageType : "text";
      // A video — by its type or by what the file is — needs the Send videos
      // switch (Module Access -> Chat); the file would otherwise take server
      // disk with nothing to ask for it. Everyone can watch one.
      // "audio" is a voice message made with the microphone; any other sound is a file (its own switch, below).
      if (type === "audio" && attachment_filename && !/^voice-message/i.test(String(attachment_filename))) type = "file";
      let mime = String(attachment_mimetype || "").toLowerCase();
      const videoExt = /\.(mp4|m4v|mov|webm|mkv|avi|3gp)$/i.exec(String(attachment_filename || ""))?.[1]?.toLowerCase();
      // A voice message recorded in a browser is a .webm too — audio stays audio.
      const isAudio = type === "audio" || mime.startsWith("audio/");
      if (type !== "text" && !isAudio && !mime.startsWith("video/") && videoExt) {
        // A phone that names a video but calls it "octet-stream": still a video.
        mime = ({ mov: "video/quicktime", webm: "video/webm", "3gp": "video/3gpp", mkv: "video/x-matroska", avi: "video/x-msvideo" } as Record<string, string>)[videoExt] || "video/mp4";
      }
      if (type === "video" || (type !== "text" && !isAudio && mime.startsWith("video/"))) {
        if (!mime.startsWith("video/")) return res.status(400).json({ error: "That file is not a video." });
        type = "video";
        const me: any[] = (await queryDB("SELECT role, can_send_chat_video FROM users WHERE id = ?", [req.user.id])) || [];
        if (me[0]?.role !== "superadmin" && !Number(me[0]?.can_send_chat_video)) {
          return res.status(403).json({ error: "Sending videos is not turned on for your account.", code: "VIDEO_NOT_ALLOWED" });
        }
      }
      // An audio file (not a voice message) plays in the chat only when its sender has the "Chat: audio files" switch;
      // from anyone else it stays what it always was, an ordinary file to download.
      let fileMime: string | null = attachment_mimetype || null;
      if (type === "file") {
        const ext = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac)$/i.exec(String(attachment_filename || ""))?.[1]?.toLowerCase();
        if (mime.startsWith("audio/") || ext) {
          const me: any[] = (await queryDB("SELECT role, can_send_chat_audio FROM users WHERE id = ?", [req.user.id])) || [];
          const plays = me[0]?.role === "superadmin" || !!Number(me[0]?.can_send_chat_audio);
          if (!plays) fileMime = "application/octet-stream";
          else if (!mime.startsWith("audio/")) fileMime = { mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", flac: "audio/flac" }[ext!] || "audio/mpeg";
        }
      }
      let attachmentBuffer: Buffer | null = null;
      // (the older JSON + base64 form still works; it is small enough to be read as JSON)
      if (attachment_base64) attachmentBuffer = Buffer.from(attachment_base64, "base64");
      if (attachmentBuffer && attachmentBuffer.length > MAX_CHAT_ATTACHMENT_BYTES) {
        return res.status(413).json({ error: "Attachment must be 50 MB or less." });
      }
      const attachmentTmp = up && up.size > 0 ? up : null;
      if (!content && !attachmentBuffer && !attachmentTmp) return res.status(400).json({ error: "Empty message." });

      const message = await insertChatMessage(queryDB, {
        roomId,
        senderId: req.user.id,
        messageType: type,
        content: content ? String(content) : null,
        attachmentBuffer,
        attachmentTmp,
        attachmentMimetype: (type === "video" ? mime : fileMime) || null,
        attachmentFilename: attachment_filename || null,
        replyToId: replyToId ? Number(replyToId) : null,
        clientId: raw ? q.clientId : req.body?.clientId,
        batch: raw ? q.batch : undefined,
        // A file's caption may name people picked from the @ list (?mentionIds=1,2).
        mentionIds: raw ? (typeof q.mentionIds === "string" ? q.mentionIds.split(",").slice(0, 50) : undefined) : req.body?.mentionIds
      });
      // A retry of a message that already went: answer with it, announce nothing.
      if (!message.duplicate) {
        io.to(`room:${roomId}`).emit("receive_message", message);
        void notifyNewMessage(queryDB, message);
        void deliverToOnline(io, queryDB, message);
        void answerIfAway(io, queryDB, message);
      }
      res.json(message);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    } finally {
      // Moved into place if the message was accepted; otherwise (refused, duplicate, error) it is removed.
      if (up) fs.promises.unlink(up.path).catch(() => {});
    }
  });

  // GET /api/chat/messages/:id/attachment — stream the blob, same
  // Content-Type/Cache-Control convention as profileRoutes.ts's photo GET.
  app.get("/api/chat/messages/:id/attachment", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const messageId = Number(req.params.id);
      const rows = await queryDB(
        "SELECT room_id, attachment_mimetype, attachment_path, attachment_data, attachment_filename FROM chat_messages WHERE id = ? AND unsent_at IS NULL",
        [messageId]
      );
      const row = rows[0];
      if (!row || (!row.attachment_path && !row.attachment_data)) return res.status(404).json({ error: "No attachment on this message." });
      if (!(await isMember(queryDB, row.room_id, req.user.id))) {
        return res.status(403).json({ error: "Not a member of this room." });
      }
      // ?thumb=1: the photo's small copy when there is one (else the photo itself, below).
      if (req.query?.thumb === "1" && row.attachment_path) {
        const t: any = (((await queryDB("SELECT thumb_path FROM chat_attachment_thumbs WHERE attachment_path = ?", [row.attachment_path]).catch(() => [])) as any[]) || [])[0];
        const tf = t ? resolveChatPath(t.thumb_path) : null;
        if (tf && fs.existsSync(tf)) {
          res.setHeader("X-Content-Type-Options", "nosniff");
          res.setHeader("Content-Type", "image/jpeg");
          res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
          return res.sendFile(tf, { dotfiles: "deny", cacheControl: false, lastModified: false });
        }
      }
      // From the chat folder (streamed, with Range for video); a file saved
      // before that is still in the row.
      const full = row.attachment_path ? resolveChatPath(row.attachment_path) : null;
      if (row.attachment_path && (!full || !fs.existsSync(full))) return res.status(404).json({ error: "The file is missing on the server." });
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Type", row.attachment_mimetype || "application/octet-stream");
      res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
      if (row.attachment_filename) {
        res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(row.attachment_filename)}"`);
      }
      if (full) return res.sendFile(full, { dotfiles: "deny", cacheControl: false, lastModified: false });
      res.send(Buffer.isBuffer(row.attachment_data) ? row.attachment_data : Buffer.from(row.attachment_data));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/chat/messages/:id/thumb — the sender's browser sends the small copy of a photo it just sent
  // (JPEG, at most 300 KB — 200 KB until 15 Dec 2026, when the copy grew to 720 px). Only the sender, only a photo kept as a file, once per file.
  // A video (23 Dec 2026): one frame of it, with ?seconds= and ?bytes=.
  // A photo sent as a document (26 Dec 2026): its small copy, for the card.
  // A PDF (20 Dec 2026): its first page drawn on the sender's device, with ?pages= and ?bytes= for the bubble's card.
  app.post(
    "/api/chat/messages/:id/thumb",
    authenticateToken,
    requireChat,
    express.raw({ type: ["image/jpeg"], limit: "300kb" }),
    async (req: any, res) => {
      try {
        const buf: Buffer | null = Buffer.isBuffer(req.body) ? req.body : null;
        // A real JPEG (starts FF D8 FF), whatever the header says.
        if (!buf || buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return res.status(400).json({ error: "Send a JPEG." });
        const row: any = (((await queryDB("SELECT room_id, sender_id, message_type, attachment_path, attachment_filename, attachment_mimetype FROM chat_messages WHERE id = ? AND unsent_at IS NULL AND deleted_at IS NULL", [Number(req.params.id)])) as any[]) || [])[0];
        if (!row || Number(row.sender_id) !== Number(req.user.id)) return res.status(404).json({ error: "Message not found." });
        const pdf = row.message_type === "file" && (/\.pdf$/i.test(String(row.attachment_filename || "")) || row.attachment_mimetype === "application/pdf");
        const video = row.message_type === "video";
        const photoFile = row.message_type === "file" && /^image\/(jpeg|png|webp|gif)$/i.test(String(row.attachment_mimetype || ""));
        if ((row.message_type !== "image" && !pdf && !video && !photoFile) || !row.attachment_path) return res.status(400).json({ error: "Not a photo, video or PDF." });
        const int = (v: any, max: number) => {
          const n = Math.floor(Number(v));
          return Number.isFinite(n) && n > 0 && n <= max ? n : null;
        };
        const pages = pdf ? int(req.query?.pages, 100000) : null;
        const seconds = video ? int(req.query?.seconds, 24 * 60 * 60) : null;
        const bytes = pdf || video || photoFile ? int(req.query?.bytes, 60 * 1024 * 1024) : null;
        const have: any[] = (await queryDB("SELECT 1 FROM chat_attachment_thumbs WHERE attachment_path = ?", [row.attachment_path])) || [];
        if (have.length) return res.json({ success: true, existed: true });
        const thumb = await saveChatFile(buf, "image/jpeg", "thumb.jpg", "image");
        try {
          await queryDB("INSERT INTO chat_attachment_thumbs (attachment_path, thumb_path, pages, bytes, seconds) VALUES (?, ?, ?, ?, ?)", [row.attachment_path, thumb, pages, bytes, seconds]);
        } catch {
          // Two at once: the other one won; drop this copy.
          const f = resolveChatPath(thumb);
          if (f) await fs.promises.unlink(f).catch(() => {});
        }
        // The others already have the message (it went out before its small copy
        // was drawn): tell the room, so their bubble shows the first page / photo now.
        io.to(`room:${row.room_id}`).emit("message_thumb", { roomId: Number(row.room_id), messageId: Number(req.params.id), pages, bytes, seconds });
        res.json({ success: true });
      } catch (err: any) {
        res.status(500).json({ error: err.message });
      }
    }
  );

  // POST /api/chat/rooms/:id/read — mark everything up to messageId read.
  app.post("/api/chat/rooms/:id/read", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const messageId = Number(req.body?.messageId);
      if (!Number.isFinite(messageId)) return res.status(400).json({ error: "messageId is required." });
      if (!(await isMember(queryDB, roomId, req.user.id))) {
        return res.status(403).json({ error: "Not a member of this room." });
      }
      await upsertRead(queryDB, roomId, req.user.id, messageId);
      // Opening a chat marked as unread reads it.
      const unmarked: any = await queryDB("UPDATE chat_room_settings SET marked_unread = 0 WHERE user_id = ? AND room_id = ? AND marked_unread = 1", [req.user.id, roomId]).catch(() => null);
      // This account's other windows and devices take the dot away too.
      if (unmarked?.affectedRows) io.to(`user:${Number(req.user.id)}`).emit("my_rooms_changed");
      await emitRead(io, queryDB, roomId, Number(req.user.id), messageId);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/chat/rooms/:id/receipts — for the ticks on your own messages: for
  // every other member, how far they have read and how far it has reached them.
  // One tick = sent, two grey = reached everyone, two blue = everyone has read.
  app.get("/api/chat/rooms/:id/receipts", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      if (!(await isMember(queryDB, roomId, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      res.json(await receiptsData(roomId, Number(req.user.id)));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  const receiptsData = async (roomId: number, userId: number) => {
    const rows: any[] =
      (await queryDB(
        `SELECT m.user_id AS id, COALESCE(rr.last_read_message_id, 0) AS \`read\`, GREATEST(COALESCE(rr.delivered_up_to, 0), COALESCE(rr.last_read_message_id, 0)) AS delivered
         FROM chat_room_members m JOIN users pu ON pu.id = m.user_id LEFT JOIN chat_room_reads rr ON rr.room_id = m.room_id AND rr.user_id = m.user_id
         -- Someone who has left (inactive / blocked) never receives, so they don't hold the ticks back.
         WHERE m.room_id = ? AND m.user_id <> ? AND ${CHAT_PERSON_SQL("pu")}`,
        [roomId, userId]
      )) || [];
    // Read receipts turned off (theirs or yours): no blue — only delivered.
    const priv = await privacyOf(queryDB, [userId, ...rows.map((r) => Number(r.id))]);
    const iHide = !!priv.get(userId)?.receiptsOff;
    return { others: rows.map((r) => ({ id: Number(r.id), read: iHide || priv.get(Number(r.id))?.receiptsOff ? 0 : Number(r.read), delivered: Number(r.delivered) })) };
  };

  // DELETE /api/chat/rooms/:id — an admin of a group / community (or a
  // Superadmin) deletes it for everyone: its messages, files, pins and members
  // go. A one-to-one chat is never deleted this way. A group under a community
  // only leaves the community's list (it is deleted itself, not the community).
  app.delete("/api/chat/rooms/:id", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const room = ((await queryDB("SELECT id, type, title, parent_room_id FROM chat_rooms WHERE id = ?", [roomId])) || [])[0];
      if (!room) return res.status(404).json({ error: "Chat not found." });
      if (room.type === "direct") return res.status(400).json({ error: "A one-to-one chat can't be deleted for everyone." });
      if (!(await isRoomAdmin(queryDB, roomId, req.user))) return res.status(403).json({ error: "Only an admin of this group can delete it." });
      if (await roomOnHold(queryDB, roomId)) return res.status(409).json({ error: HOLD_MESSAGE, code: "LEGAL_HOLD" });
      await archiveChatMessages(queryDB, { roomId }, "group_deleted", req.user);
      const files: any[] = (await queryDB("SELECT DISTINCT attachment_path FROM chat_messages WHERE room_id = ? AND attachment_path IS NOT NULL", [roomId])) || [];
      // Tell everyone in it first (their sockets leave right after).
      io.to(`room:${roomId}`).emit("room_deleted", { roomId });
      io.in(`room:${roomId}`).socketsLeave(`room:${roomId}`);
      // Every table that points at the room goes with it (ON DELETE CASCADE).
      await queryDB("DELETE FROM chat_rooms WHERE id = ?", [roomId]);
      // A file a forwarded copy in another chat still uses stays.
      for (const f of files) await removeChatFileIfUnused(queryDB, f.attachment_path);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/chat/messages/:id/reads — who has read at least up through this
  // message (chat_room_reads.last_read_message_id >= this id), excluding the
  // sender. Used for the group "Seen by ..." line under your own latest
  // message — WhatsApp shows this per-message via long-press; this app shows
  // it inline for just the sender's own most recent message, which is what
  // the ChatPanel UI actually renders (see the module comment there).
  app.get("/api/chat/messages/:id/reads", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const messageId = Number(req.params.id);
      const msgRows = await queryDB("SELECT room_id, sender_id FROM chat_messages WHERE id = ?", [messageId]);
      const msg = msgRows[0];
      if (!msg) return res.status(404).json({ error: "Message not found." });
      if (!(await isMember(queryDB, msg.room_id, req.user.id))) {
        return res.status(403).json({ error: "Not a member of this room." });
      }
      const rows = await queryDB(
        `SELECT u.id, u.name, rr.updated_at AS read_at
         FROM chat_room_reads rr JOIN users u ON u.id = rr.user_id
         WHERE rr.room_id = ? AND rr.user_id != ? AND rr.last_read_message_id >= ? AND ${CHAT_PERSON_SQL("u")}
         ORDER BY rr.updated_at ASC`,
        [msg.room_id, msg.sender_id, messageId]
      );
      const priv = await privacyOf(queryDB, [req.user.id, ...rows.map((r: any) => Number(r.id))]);
      if (priv.get(Number(req.user.id))?.receiptsOff) return res.json([]);
      res.json(rows.filter((r: any) => !priv.get(Number(r.id))?.receiptsOff));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/chat/messages/:id/info — Message info on an own message (Module Access -> Chat: message info): who has seen
  // it and when, who has only received it, who has not. Read receipts off, theirs or yours: shown as received only.
  app.get("/api/chat/messages/:id/info", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const me = Number(req.user.id);
      const acc: any = ((await queryDB("SELECT role, can_view_message_info AS ok FROM users WHERE id = ?", [me])) || [])[0];
      if (acc?.role !== "superadmin" && !Number(acc?.ok)) return res.status(403).json({ error: "Message info is not turned on for your account.", code: "MESSAGE_INFO_NOT_ALLOWED" });
      const msg: any = ((await queryDB(
        `SELECT id, room_id, sender_id, message_type, unsent_at, created_at, created_at < NOW() - INTERVAL ? DAY AS old
         FROM chat_messages WHERE id = ? AND deleted_at IS NULL`, [RECEIPT_TIMES_DAYS, Number(req.params.id)])) || [])[0];
      if (!msg || msg.message_type === "system" || msg.unsent_at) return res.status(404).json({ error: "Message not found." });
      if (!(await isMember(queryDB, msg.room_id, me))) return res.status(403).json({ error: "Not a member of this room." });
      if (Number(msg.sender_id) !== me) return res.status(403).json({ error: "Only the person who sent a message can see its info." });
      const rows: any[] =
        (await queryDB(
          `SELECT u.id, u.name, m.joined_at > (SELECT created_at FROM chat_messages WHERE id = ?) AS later,
                  COALESCE(rr.last_read_message_id, 0) >= ? AS seen, COALESCE(rr.delivered_up_to, 0) >= ? AS got
           FROM chat_room_members m JOIN users u ON u.id = m.user_id
           LEFT JOIN chat_room_reads rr ON rr.room_id = m.room_id AND rr.user_id = m.user_id
           WHERE m.room_id = ? AND m.user_id <> ? AND ${CHAT_PERSON_SQL("u")}
           ORDER BY u.name`,
          [msg.id, msg.id, msg.id, msg.room_id, me]
        )) || [];
      // The first step that covered this message. One without a time = before times were kept.
      const steps: any[] = Number(msg.old)
        ? []
        : (await queryDB(
            `SELECT user_id, kind, MIN(reached_at) AS at, SUM(reached_at IS NULL) AS untimed FROM chat_receipt_times
             WHERE room_id = ? AND up_to >= ? GROUP BY user_id, kind`,
            [msg.room_id, msg.id]
          )) || [];
      const times = new Map<string, any>(steps.filter((t) => !Number(t.untimed)).map((t) => [`${t.user_id}:${t.kind}`, t.at]));
      const priv = await privacyOf(queryDB, [me, ...rows.map((r) => Number(r.id))]);
      const iHide = !!priv.get(me)?.receiptsOff;
      const seen: any[] = [], delivered: any[] = [], waiting: any[] = [];
      for (const r of rows) {
        const read = !!Number(r.seen);
        const readAt = times.get(`${r.id}:read`) || null;
        let gotAt = times.get(`${r.id}:delivered`) || null;
        const who = { id: Number(r.id), name: r.name };
        if (read && !iHide && !priv.get(who.id)?.receiptsOff) {
          // Read is delivered too, at the latest then.
          if (readAt && (!gotAt || new Date(gotAt) > new Date(readAt))) gotAt = readAt;
          seen.push({ ...who, at: readAt, deliveredAt: gotAt });
        } else if (read || Number(r.got)) delivered.push({ ...who, at: gotAt });
        else if (!Number(r.later)) waiting.push(who); // someone added afterwards was never sent it
      }
      // The latest first; without a known time last.
      const byTime = (a: any, b: any) => (b.at ? new Date(b.at).getTime() : 0) - (a.at ? new Date(a.at).getTime() : 0);
      seen.sort(byTime);
      delivered.sort(byTime);
      res.json({ sentAt: msg.created_at, receiptsOff: iHide, seen, delivered, waiting });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- WhatsApp-style message actions -------------------------------------
  const UNSEND_WINDOW_MS = 48 * 60 * 60 * 1000;
  const messageRow = async (id: number) => ((await queryDB("SELECT id, room_id, sender_id, message_type, content, attachment_filename, created_at, unsent_at, payload FROM chat_messages WHERE id = ?", [id])) || [])[0];
  const EDIT_WINDOW_MS = 15 * 60 * 1000;

  // POST /api/chat/messages/:id/edit — { content }: the sender changes a text
  // message, or the words with a photo / file, within 15 minutes of sending
  // (like WhatsApp); it shows "Edited".
  app.post("/api/chat/messages/:id/edit", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const msg = await messageRow(Number(req.params.id));
      if (!msg) return res.status(404).json({ error: "Message not found." });
      if (!(await isMember(queryDB, msg.room_id, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      if (Number(msg.sender_id) !== Number(req.user.id)) return res.status(403).json({ error: "You can only edit your own messages." });
      if (msg.unsent_at) return res.status(400).json({ error: "This message was deleted." });
      if (await roomOnHold(queryDB, msg.room_id)) return res.status(409).json({ error: HOLD_MESSAGE, code: "LEGAL_HOLD" });
      // A text, or the words with a photo / file (its caption) — not a voice message.
      if (!["text", "image", "file"].includes(String(msg.message_type))) return res.status(400).json({ error: "Only a text or the words with a photo or file can be edited." });
      if (Date.now() - new Date(msg.created_at).getTime() > EDIT_WINDOW_MS) return res.status(400).json({ error: "Too late to edit — a message can be edited within 15 minutes of sending." });
      const content = String(req.body?.content ?? "").trim();
      if (!content) return res.status(400).json({ error: "The message can't be empty." });
      if (content.length > MAX_CHAT_TEXT) return res.status(400).json({ error: TOO_LONG, code: "TOO_LONG" });
      if (content === String(msg.content || "")) return res.json({ unchanged: true });
      await archiveChatMessages(queryDB, { ids: [Number(msg.id)] }, "edited", req.user);
      // The people named, by id: those already on the message and those picked while editing, as long as the name is still there.
      const had = String(((await queryDB("SELECT payload FROM chat_messages WHERE id = ?", [msg.id])) || [])[0]?.payload || "");
      let extra: any = {};
      try {
        extra = JSON.parse(had || "{}") || {};
      } catch {
        extra = {};
      }
      const added = (Array.isArray(req.body?.mentionIds) ? req.body.mentionIds : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0 && n !== Number(msg.sender_id)).slice(0, 50);
      const before = (Array.isArray(extra.mentions) ? extra.mentions : []).map(Number).filter((n: number) => !added.includes(n));
      const named = before.length || added.length ? keepMentions(content, await roomPeople(queryDB, Number(msg.room_id)), [...before, ...added]) : [];
      delete extra.mentions;
      if (named.length) extra.mentions = named;
      delete extra.fmt;
      if (hasFormat(content)) extra.fmt = 1;
      await queryDB("UPDATE chat_messages SET content = ?, edited_at = NOW(), payload = ? WHERE id = ?", [content, Object.keys(extra).length ? JSON.stringify(extra) : null, msg.id]);
      const [updated] = await loadMessages(queryDB, "cm.id = ?", [msg.id]);
      io.to(`room:${msg.room_id}`).emit("message_edited", { roomId: msg.room_id, messageId: msg.id, content: updated.content, edited_at: updated.edited_at, payload: updated.payload ?? null });
      res.json(updated);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/chat/messages/:id/forward — { roomIds, userIds }: a copy of
  // the message (text and / or attachment) goes to up to 5 chats this
  // account is in, or to people (their direct chat, made if needed). The
  // copies show "Forwarded" and carry no reply quote.
  // Forwarding, shared by one message and by "select several": where it may go (up to 5 chats, people become
  // their direct chat) and the copy in each chat the sender may write in.
  const forwardable = (src: any): string | null =>
    src.unsent_at
      ? "This message was deleted."
      : src.message_type === "system"
      ? "This note can't be forwarded."
      : ["poll", "location", "contact"].includes(src.message_type)
      ? `A ${src.message_type} can't be forwarded.`
      : null;
  const forwardTargets = async (req: any): Promise<{ roomIds: Set<number> } | { error: string }> => {
    const toNum = (v: any) => (Array.isArray(v) ? v : []).map(Number).filter((n: number) => Number.isFinite(n) && n > 0);
    const roomIds = new Set<number>(toNum(req.body?.roomIds));
    const people = await withChat(toNum(req.body?.userIds).filter((n: number) => n !== Number(req.user.id)));
    for (const uid of people) roomIds.add(await findOrCreateDirectRoom(queryDB, Number(req.user.id), uid));
    if (!roomIds.size) return { error: "Pick at least one chat." };
    if (roomIds.size > 5) return { error: "You can forward to up to 5 chats at a time." };
    return { roomIds };
  };
  const pickedOf = (payload: any): number[] => {
    try {
      const p = JSON.parse(String(payload || "null"));
      return Array.isArray(p?.mentions) ? p.mentions : [];
    } catch {
      return [];
    }
  };
  // batch: photos forwarded together stay one set (src/lib/chatPhotoBatch.ts).
  const forwardInto = async (req: any, src: any, roomId: number, batch: string | null = null): Promise<boolean> => {
    if (!(await roomRules(queryDB, roomId, req.user))?.canSend) return false;
    const message = await insertChatMessage(queryDB, {
      roomId,
      senderId: req.user.id,
      messageType: src.message_type,
      content: src.content,
      attachmentPath: src.attachment_path || null,
      attachmentBuffer: !src.attachment_path && src.attachment_data ? (Buffer.isBuffer(src.attachment_data) ? src.attachment_data : Buffer.from(src.attachment_data)) : null,
      attachmentMimetype: src.attachment_mimetype,
      attachmentFilename: src.attachment_filename,
      // Which sticker it is.
      payload: src.message_type === "sticker" ? (typeof src.payload === "string" ? src.payload : JSON.stringify(src.payload)) : null,
      batch,
      forwarded: true,
      mentionIds: pickedOf(src.payload),
      formatted: isFormatted(src.payload)
    });
    // A direct chat just made for this: its sockets join the room now.
    io.in(`user:${req.user.id}`).socketsJoin(`room:${roomId}`);
    const others: any[] = (await queryDB("SELECT user_id FROM chat_room_members WHERE room_id = ?", [roomId])) || [];
    for (const o of others) io.in(`user:${o.user_id}`).socketsJoin(`room:${roomId}`);
    io.to(`room:${roomId}`).emit("receive_message", message);
    void notifyNewMessage(queryDB, message);
    void deliverToOnline(io, queryDB, message);
    void answerIfAway(io, queryDB, message);
    return true;
  };
  const FORWARD_COLUMNS = "id, room_id, sender_id, created_at, is_forwarded, message_type, content, attachment_filename, attachment_mimetype, attachment_path, attachment_data, unsent_at, payload";

  // Several at once (Chat: select several messages): up to 20 messages, oldest first, into up to 5 chats. Needs the
  // Module Access switch — checked here, not only by hiding the button. Messages that cannot be forwarded (a
  // poll, a location, a deleted one) are skipped and counted. Declared before the one-message route so that
  // "forward-many" is not read as a message id.
  app.post("/api/chat/messages/forward-many", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const me: any[] = (await queryDB("SELECT role, can_select_chat_messages AS ok FROM users WHERE id = ?", [req.user.id])) || [];
      const mayPick = me[0]?.role === "superadmin" || !!Number(me[0]?.ok);
      const ids = [...new Set<number>((Array.isArray(req.body?.messageIds) ? req.body.messageIds : []).map(Number).filter((n: number) => n > 0))];
      if (!ids.length) return res.status(400).json({ error: "Pick at least one message." });
      if (ids.length > 20) return res.status(400).json({ error: "You can forward up to 20 messages at a time." });
      const srcs: any[] = (await queryDB(`SELECT ${FORWARD_COLUMNS} FROM chat_messages WHERE id IN (${ids.map(() => "?").join(",")}) AND deleted_at IS NULL ORDER BY id`, ids)) || [];
      if (srcs.length !== ids.length) return res.status(404).json({ error: "A message was not found." });
      for (const src of srcs) if (!(await isMember(queryDB, src.room_id, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      // One set of photos (sent together, at most 10) is one bubble: anyone in the chat may forward it whole.
      const together = (a: any) => ({ ...a, caption: a.content, batch: batchOf(typeof a.payload === "string" ? a.payload : a.payload && JSON.stringify(a.payload)) });
      const oneSet =
        srcs.length <= 10 &&
        srcs.every((m, i) => m.message_type === "image" && m.room_id === srcs[0].room_id && (!i || sentTogether(together(srcs[i - 1]), together(m))));
      if (!mayPick && !oneSet) return res.status(403).json({ error: "Forwarding several messages is not turned on for your account.", code: "SELECT_NOT_ALLOWED" });
      const ok = srcs.filter((m) => !forwardable(m));
      if (!ok.length) return res.status(400).json({ error: "None of these messages can be forwarded." });
      const t = await forwardTargets(req);
      if ("error" in t) return res.status(400).json({ error: t.error });
      const sent: number[] = [];
      for (const roomId of t.roomIds) {
        let any = false;
        // A new id for each set, so its copies are shown together too.
        const sets = new Map<string, string>();
        for (const src of ok) {
          const from = src.message_type === "image" ? together(src).batch || (oneSet ? "set" : null) : null;
          if (from && !sets.has(from)) sets.set(from, crypto.randomUUID());
          any = (await forwardInto(req, src, roomId, from ? sets.get(from)! : null)) || any;
        }
        if (any) sent.push(roomId);
      }
      res.json({ forwarded: sent.length, roomIds: sent, messages: ok.length, skipped: srcs.length - ok.length });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/chat/messages/:id/forward", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const src: any = ((await queryDB(`SELECT ${FORWARD_COLUMNS} FROM chat_messages WHERE id = ? AND deleted_at IS NULL`, [Number(req.params.id)])) || [])[0];
      if (!src) return res.status(404).json({ error: "Message not found." });
      if (!(await isMember(queryDB, src.room_id, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      const why = forwardable(src);
      if (why) return res.status(400).json({ error: why });
      const t = await forwardTargets(req);
      if ("error" in t) return res.status(400).json({ error: t.error });
      const sent: number[] = [];
      for (const roomId of t.roomIds) if (await forwardInto(req, src, roomId)) sent.push(roomId);
      res.json({ forwarded: sent.length, roomIds: sent });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Pinned messages (like WhatsApp): any member pins a message for everyone
  // in the chat for 24 hours, 7 days or 30 days; at most 3 per chat — a
  // 4th replaces the oldest. GET lists the live ones, newest first.
  const PIN_MAX = 3;
  const PIN_DAYS: Record<string, number> = { "24h": 1, "7d": 7, "30d": 30 };
  const livePins = (roomId: number) =>
    queryDB(
      `SELECT p.message_id, p.pinned_at, p.expires_at, pu.name AS pinned_by_name
         FROM chat_pinned_messages p LEFT JOIN users pu ON pu.id = p.pinned_by
        WHERE p.room_id = ? AND (p.expires_at IS NULL OR p.expires_at > NOW())
        ORDER BY p.pinned_at DESC`,
      [roomId]
    );
  app.get("/api/chat/rooms/:id/pins", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      if (!(await isMember(queryDB, roomId, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      res.json(await pinsData(roomId));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  async function pinsData(roomId: number) {
    const pins: any[] = (await livePins(roomId)) || [];
    const msgs = pins.length ? await loadMessages(queryDB, `cm.id IN (${pins.map(() => "?").join(",")}) AND cm.unsent_at IS NULL`, pins.map((p) => p.message_id)) : [];
    const byId = new Map(msgs.map((m: any) => [Number(m.id), m]));
    return pins
      .filter((p) => byId.has(Number(p.message_id)))
      .map((p) => ({ message: byId.get(Number(p.message_id)), pinned_at: p.pinned_at, expires_at: p.expires_at, pinned_by_name: p.pinned_by_name || "" }));
  }

  // GET /api/chat/rooms/:id/open — everything opening a chat needs, in one
  // request instead of five (19 Dec 2026): the unread marker, enough
  // messages to reach the first unread one (50, up to 300), the pins, the
  // ticks and, for a group, its members. Same checks and answers as the
  // separate routes, which stay for refreshing one part.
  app.get("/api/chat/rooms/:id/open", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const userId = Number(req.user.id);
      if (!(await isMember(queryDB, roomId, userId)) || (await selfRoomLocked(queryDB, roomId, req.user))) return res.status(403).json({ error: "Not a member of this room." });
      const room: any = ((await queryDB("SELECT type FROM chat_rooms WHERE id = ?", [roomId])) || [])[0];
      const [marker, pins, receipts, members] = await Promise.all([
        unreadMarkerData(roomId, userId),
        pinsData(roomId),
        receiptsData(roomId, userId),
        room && room.type !== "direct" ? membersData(roomId) : Promise.resolve(null)
      ]);
      const want = marker.unread > 40 ? Math.min(300, marker.unread + 10) : 50;
      const messages = await messagesData(req, roomId, want, null);
      res.json({ marker, messages, pins, receipts, members });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post("/api/chat/messages/:id/pin", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const msg = await messageRow(Number(req.params.id));
      if (!msg) return res.status(404).json({ error: "Message not found." });
      if (!(await isMember(queryDB, msg.room_id, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      if (msg.unsent_at) return res.status(400).json({ error: "This message was deleted." });
      const days = PIN_DAYS[String(req.body?.duration || "7d")];
      if (!days) return res.status(400).json({ error: "Pick how long: 24 hours, 7 days or 30 days." });
      await queryDB("DELETE FROM chat_pinned_messages WHERE room_id = ? AND expires_at IS NOT NULL AND expires_at <= NOW()", [msg.room_id]);
      await queryDB(
        `INSERT INTO chat_pinned_messages (message_id, room_id, pinned_by, pinned_at, expires_at) VALUES (?, ?, ?, NOW(), NOW() + INTERVAL ${days} DAY)
         ON DUPLICATE KEY UPDATE pinned_by = VALUES(pinned_by), pinned_at = NOW(), expires_at = VALUES(expires_at)`,
        [msg.id, msg.room_id, req.user.id]
      );
      // Keep the newest 3.
      const all: any[] = (await queryDB("SELECT message_id FROM chat_pinned_messages WHERE room_id = ? ORDER BY pinned_at DESC, message_id DESC", [msg.room_id])) || [];
      for (const old of all.slice(PIN_MAX)) await queryDB("DELETE FROM chat_pinned_messages WHERE message_id = ?", [old.message_id]);
      io.to(`room:${msg.room_id}`).emit("pins_changed", { roomId: msg.room_id });
      res.json({ success: true, replaced: Math.max(0, all.length - PIN_MAX) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.delete("/api/chat/messages/:id/pin", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const msg = await messageRow(Number(req.params.id));
      if (!msg) return res.status(404).json({ error: "Message not found." });
      if (!(await isMember(queryDB, msg.room_id, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      await queryDB("DELETE FROM chat_pinned_messages WHERE message_id = ?", [msg.id]);
      io.to(`room:${msg.room_id}`).emit("pins_changed", { roomId: msg.room_id });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/chat/messages/:id/react — { emoji } sets this account's one
  // reaction (the same emoji again, or emoji null, takes it off).
  app.post("/api/chat/messages/:id/react", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const msg = await messageRow(Number(req.params.id));
      if (!msg) return res.status(404).json({ error: "Message not found." });
      if (!(await isMember(queryDB, msg.room_id, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      if (msg.unsent_at) return res.status(400).json({ error: "This message was deleted." });
      const emoji = req.body?.emoji ? String(req.body.emoji).trim().slice(0, 16) : "";
      const mine: any[] = await queryDB("SELECT emoji FROM chat_message_reactions WHERE message_id = ? AND user_id = ?", [msg.id, req.user.id]);
      if (!emoji || mine[0]?.emoji === emoji) {
        await queryDB("DELETE FROM chat_message_reactions WHERE message_id = ? AND user_id = ?", [msg.id, req.user.id]);
      } else {
        await queryDB(
          "INSERT INTO chat_message_reactions (message_id, user_id, emoji, room_id) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE emoji = VALUES(emoji), room_id = VALUES(room_id), created_at = CURRENT_TIMESTAMP",
          [msg.id, req.user.id, emoji, msg.room_id]
        );
      }
      const [updated] = await loadMessages(queryDB, "cm.id = ?", [msg.id]);
      io.to(`room:${msg.room_id}`).emit("message_reactions", { roomId: msg.room_id, messageId: msg.id, reactions: updated?.reactions || [], by: Number(req.user.id), senderId: Number(msg.sender_id) });
      res.json({ reactions: updated?.reactions || [] });
      // "Rahim reacted 👍 to your message" — only for a reaction put on (not taken off), only to the author, never for
      // your own message, and only when the author has Module Access -> Chat: notification options.
      if (emoji && mine[0]?.emoji !== emoji) void notifyReaction(queryDB, msg, Number(req.user.id), emoji);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/chat/messages/:id/unsend — "Delete for everyone": the sender
  // within 48 hours, or an admin of the group / community at any time.
  // The text and attachment are wiped; everyone sees "This message was deleted".
  app.post("/api/chat/messages/:id/unsend", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const msg = await messageRow(Number(req.params.id));
      if (!msg) return res.status(404).json({ error: "Message not found." });
      if (!(await isMember(queryDB, msg.room_id, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      if (msg.unsent_at) return res.json({ success: true });
      if (await roomOnHold(queryDB, msg.room_id)) return res.status(409).json({ error: HOLD_MESSAGE, code: "LEGAL_HOLD" });
      const own = Number(msg.sender_id) === Number(req.user.id);
      const room = ((await queryDB("SELECT type FROM chat_rooms WHERE id = ?", [msg.room_id])) || [])[0];
      const asAdmin = room && room.type !== "direct" && (await isRoomAdmin(queryDB, msg.room_id, req.user));
      if (!own && !asAdmin) return res.status(403).json({ error: "You can only delete your own messages for everyone." });
      if (own && !asAdmin && Date.now() - new Date(msg.created_at).getTime() > UNSEND_WINDOW_MS) {
        return res.status(400).json({ error: "Too late to delete for everyone (48 hours) — you can still delete it for yourself." });
      }
      await archiveChatMessages(queryDB, { ids: [Number(msg.id)] }, "deleted", req.user);
      const filePath: any = ((await queryDB("SELECT attachment_path FROM chat_messages WHERE id = ?", [msg.id])) || [])[0]?.attachment_path;
      await queryDB(
        "UPDATE chat_messages SET unsent_at = NOW(), unsent_by = ?, content = NULL, attachment_data = NULL, attachment_path = NULL, attachment_filename = NULL, attachment_mimetype = NULL WHERE id = ?",
        [req.user.id, msg.id]
      );
      // The file goes too, unless a forwarded copy or the deleted message archive still has it.
      await removeChatFileIfUnused(queryDB, filePath);
      await queryDB("DELETE FROM chat_message_reactions WHERE message_id = ?", [msg.id]);
      const unpinned: any = await queryDB("DELETE FROM chat_pinned_messages WHERE message_id = ?", [msg.id]);
      io.to(`room:${msg.room_id}`).emit("message_unsent", { roomId: msg.room_id, messageId: msg.id });
      if (Number(unpinned?.affectedRows)) io.to(`room:${msg.room_id}`).emit("pins_changed", { roomId: msg.room_id });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/chat/messages/hide — "Delete for me": { messageIds } leave this
  // account's view only.
  app.post("/api/chat/messages/hide", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const ids = [...new Set<number>((Array.isArray(req.body?.messageIds) ? req.body.messageIds : []).map(Number).filter((n: number) => n > 0))].slice(0, 200);
      let hidden = 0;
      for (const id of ids) {
        const msg = await messageRow(id);
        if (!msg || !(await isMember(queryDB, msg.room_id, req.user.id))) continue;
        await queryDB("INSERT IGNORE INTO chat_message_hidden (message_id, user_id) VALUES (?, ?)", [id, req.user.id]);
        hidden++;
      }
      res.json({ hidden });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // PUT /api/chat/rooms/:id/wallpaper — { wallpaper, forAll } this
  // account's background for one conversation, or (forAll) its default for
  // every chat (clears the per-chat ones). wallpaper null = back to default.
  const WALLPAPERS = new Set(["soft", "doodle", "plain", "mint", "sky", "blush", "lavender", "sand", "slate",
    "maze-green", "maze-grey", "maze-orange", "maze-night", "organic-beige", "organic-grey", "organic-mint", "organic-lavender",
    "khatam", "girih", "hexagram", "petals"]);
  app.put("/api/chat/rooms/:id/wallpaper", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const forAll = !!req.body?.forAll;
      const wallpaper = req.body?.wallpaper ? String(req.body.wallpaper) : null;
      if (wallpaper && !WALLPAPERS.has(wallpaper)) return res.status(400).json({ error: "Unknown wallpaper." });
      if (!forAll && !(await isMember(queryDB, roomId, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      const target = forAll ? 0 : roomId;
      if (forAll) await queryDB("DELETE FROM chat_wallpapers WHERE user_id = ?", [req.user.id]);
      if (wallpaper) {
        await queryDB("INSERT INTO chat_wallpapers (user_id, room_id, wallpaper) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE wallpaper = VALUES(wallpaper)", [req.user.id, target, wallpaper]);
      } else {
        await queryDB("DELETE FROM chat_wallpapers WHERE user_id = ? AND room_id = ?", [req.user.id, target]);
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET/PUT /api/chat/me/about — this account's "About" line.
  // ---- Group info (WhatsApp-style) -------------------------------------
  // Name, description, photo and the two group settings. Changing the info
  // needs a group admin (or any member when "Edit group info" is open to
  // everyone); the settings themselves are admins only.
  app.patch("/api/chat/rooms/:id", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const rules = await roomRules(queryDB, roomId, req.user);
      if (!rules || !rules.member) return res.status(403).json({ error: "Not a member of this room." });
      const b = req.body || {};
      const direct = rules.room.type === "direct";
      if (direct && Object.keys(b).some((k) => k !== "disappear_seconds")) return res.status(400).json({ error: "A direct chat has no group info." });
      const sets: string[] = [];
      const vals: any[] = [];
      const notes: string[] = [];
      const actor = await nameOf(req.user.id);
      // Disappearing messages: either person in a direct chat; in a group,
      // whoever may edit the group info.
      if (b.disappear_seconds !== undefined) {
        const secs = Number(b.disappear_seconds);
        if (secs !== 0 && !DISAPPEAR_LABEL[secs]) return res.status(400).json({ error: "Choose off, 24 hours, 7 days or 90 days." });
        if (!direct && !rules.canEditInfo) return res.status(403).json({ error: "Only group admins can change disappearing messages." });
        if (secs !== 0 && (await roomOnHold(queryDB, roomId))) return res.status(409).json({ error: HOLD_MESSAGE, code: "LEGAL_HOLD" });
        // Turning them ON needs its own switch (users.can_use_disappearing,
        // Module Access; off by default) — those messages are deleted for
        // good. Turning them off is always allowed.
        if (secs !== 0 && req.user.role !== "superadmin") {
          const me: any[] = (await queryDB("SELECT can_use_disappearing FROM users WHERE id = ?", [req.user.id])) || [];
          if (!Number(me[0]?.can_use_disappearing)) {
            return res.status(403).json({ error: "Disappearing messages aren't turned on for your account. Ask your Superadmin." });
          }
        }
        sets.push("disappear_seconds = ?");
        vals.push(secs);
        notes.push(
          secs
            ? `${actor} turned on disappearing messages. New messages will disappear ${DISAPPEAR_LABEL[secs]} after they're sent.`
            : `${actor} turned off disappearing messages.`
        );
      }
      if (b.title !== undefined || b.description !== undefined) {
        if (!rules.canEditInfo) return res.status(403).json({ error: "Only group admins can edit the group info." });
        if (b.title !== undefined) {
          const t = String(b.title || "").trim();
          if (!t) return res.status(400).json({ error: "Group name is required." });
          sets.push("title = ?");
          vals.push(t.slice(0, 150));
          notes.push(`${actor} changed the group name to "${t.slice(0, 150)}"`);
        }
        if (b.description !== undefined) {
          const d = String(b.description || "").trim().slice(0, 1000);
          sets.push("description = ?");
          vals.push(d || null);
          notes.push(d ? `${actor} changed the group description` : `${actor} removed the group description`);
        }
      }
      for (const k of ["info_admins_only", "send_admins_only"]) {
        if (b[k] === undefined) continue;
        if (!rules.admin) return res.status(403).json({ error: "Only group admins can change the group settings." });
        sets.push(`${k} = ?`);
        vals.push(b[k] ? 1 : 0);
        notes.push(
          k === "send_admins_only"
            ? `${actor} changed this group's settings to allow ${b[k] ? "only admins" : "all members"} to send messages`
            : `${actor} changed this group's settings to allow ${b[k] ? "only admins" : "all members"} to edit this group's info`
        );
      }
      if (!sets.length) return res.status(400).json({ error: "Nothing to change." });
      await queryDB(`UPDATE chat_rooms SET ${sets.join(", ")} WHERE id = ?`, [...vals, roomId]);
      for (const n of notes) await postSystem(roomId, req.user.id, n);
      io.to(`room:${roomId}`).emit("room_updated", { roomId });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Group photo: members see it; changing it follows "Edit group info".
  const MAX_GROUP_PHOTO = 5 * 1024 * 1024;
  const rawPhoto = express.raw({ type: (r: any) => /^image\//.test(String(r.headers["content-type"] || "")), limit: MAX_GROUP_PHOTO });
  app.get("/api/chat/rooms/:id/avatar", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      // Its members; and, for a group in a community, that community's people too (their Communities list names the group).
      const inItsCommunity = async () =>
        !!((await queryDB("SELECT g.id FROM chat_rooms g JOIN chat_room_members m ON m.room_id = g.parent_room_id AND m.user_id = ? WHERE g.id = ? AND g.type = 'group'", [req.user.id, roomId])) || []).length && (await hasCommunities(req.user));
      if (!(await isMember(queryDB, roomId, req.user.id)) && !(await inItsCommunity())) return res.status(403).json({ error: "Not a member of this room." });
      const row = ((await queryDB("SELECT avatar_mimetype, avatar_data FROM chat_rooms WHERE id = ?", [roomId])) || [])[0];
      if (!row?.avatar_data) return res.status(404).json({ error: "No group photo." });
      res.setHeader("Content-Type", row.avatar_mimetype || "image/jpeg");
      res.setHeader("Cache-Control", "private, max-age=86400");
      res.send(Buffer.isBuffer(row.avatar_data) ? row.avatar_data : Buffer.from(row.avatar_data));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.put("/api/chat/rooms/:id/avatar", authenticateToken, requireChat, rawPhoto, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const rules = await roomRules(queryDB, roomId, req.user);
      if (!rules?.canEditInfo) return res.status(403).json({ error: "Only group admins can change the group photo." });
      const type = String(req.headers["content-type"] || "");
      if (!/^image\/(jpeg|png|webp)$/.test(type)) return res.status(400).json({ error: "Use a JPG, PNG or WebP picture." });
      if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: "No picture." });
      await queryDB("UPDATE chat_rooms SET avatar_mimetype = ?, avatar_data = ?, avatar_version = avatar_version + 1 WHERE id = ?", [type, req.body, roomId]);
      await postSystem(roomId, req.user.id, `${await nameOf(req.user.id)} changed this group's photo`);
      io.to(`room:${roomId}`).emit("room_updated", { roomId });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.delete("/api/chat/rooms/:id/avatar", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const rules = await roomRules(queryDB, roomId, req.user);
      if (!rules?.canEditInfo) return res.status(403).json({ error: "Only group admins can change the group photo." });
      await queryDB("UPDATE chat_rooms SET avatar_mimetype = NULL, avatar_data = NULL, avatar_version = avatar_version + 1 WHERE id = ?", [roomId]);
      await postSystem(roomId, req.user.id, `${await nameOf(req.user.id)} removed this group's photo`);
      io.to(`room:${roomId}`).emit("room_updated", { roomId });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Starred messages: each account's own bookmarks ------------------
  app.post("/api/chat/messages/:id/star", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const msg = ((await queryDB("SELECT id, room_id FROM chat_messages WHERE id = ? AND deleted_at IS NULL AND unsent_at IS NULL AND message_type <> 'system'", [Number(req.params.id)])) || [])[0];
      if (!msg) return res.status(404).json({ error: "Message not found." });
      if (!(await isMember(queryDB, msg.room_id, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      if (req.body?.starred === false) await queryDB("DELETE FROM chat_starred_messages WHERE user_id = ? AND message_id = ?", [req.user.id, msg.id]);
      else await queryDB("INSERT IGNORE INTO chat_starred_messages (user_id, message_id) VALUES (?, ?)", [req.user.id, msg.id]);
      res.json({ starred: req.body?.starred !== false });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  // ?roomId= for one chat, or every chat this account is still in.
  app.get("/api/chat/starred", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = req.query.roomId ? Number(req.query.roomId) : null;
      const rows = await loadMessages(
        queryDB,
        `cm.deleted_at IS NULL AND cm.unsent_at IS NULL ${roomId ? "AND cm.room_id = ?" : ""}
         AND EXISTS (SELECT 1 FROM chat_starred_messages s WHERE s.message_id = cm.id AND s.user_id = ?)
         AND EXISTS (SELECT 1 FROM chat_room_members m WHERE m.room_id = cm.room_id AND m.user_id = ?)
         AND NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = ?)`,
        roomId ? [roomId, req.user.id, req.user.id, req.user.id] : [req.user.id, req.user.id, req.user.id],
        "ORDER BY cm.id DESC LIMIT 200",
        req.user.id
      );
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Mute notifications (this account only) --------------------------
  const MUTE_FOR: Record<string, string | null> = {
    "8h": "DATE_ADD(NOW(), INTERVAL 8 HOUR)",
    "1w": "DATE_ADD(NOW(), INTERVAL 7 DAY)",
    always: "'9999-12-31 00:00:00'",
    off: null
  };
  app.put("/api/chat/rooms/:id/mute", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      if (!(await isMember(queryDB, roomId, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      const key = String(req.body?.for || "");
      if (!(key in MUTE_FOR)) return res.status(400).json({ error: "for must be 8h, 1w, always or off." });
      const expr = MUTE_FOR[key];
      await queryDB(
        `INSERT INTO chat_room_settings (user_id, room_id, muted_until) VALUES (?, ?, ${expr || "NULL"})
         ON DUPLICATE KEY UPDATE muted_until = VALUES(muted_until)`,
        [req.user.id, roomId]
      );
      const row = ((await queryDB("SELECT muted_until FROM chat_room_settings WHERE user_id = ? AND room_id = ?", [req.user.id, roomId])) || [])[0];
      io.to(`user:${Number(req.user.id)}`).emit("my_rooms_changed");
      res.json({ muted_until: row?.muted_until || null });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Per-chat "Mentions only" (group / community): this chat alerts only when you are @mentioned or @all'd.
  // "all" can always be set (so a revoked switch never traps anyone); "mentions" needs Module Access ->
  // Chat: notification options, checked here and not only by hiding the option.
  app.put("/api/chat/rooms/:id/notify-mode", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      if (!(await isMember(queryDB, roomId, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      const mode = String(req.body?.mode || "");
      if (mode !== "all" && mode !== "mentions") return res.status(400).json({ error: "mode must be all or mentions." });
      if (mode === "mentions") {
        const me: any[] = (await queryDB("SELECT role, can_use_chat_notify_options AS ok FROM users WHERE id = ?", [req.user.id])) || [];
        if (me[0]?.role !== "superadmin" && !Number(me[0]?.ok)) return res.status(403).json({ error: "Notification options are not turned on for your account.", code: "NOTIFY_OPTIONS_NOT_ALLOWED" });
        const room = ((await queryDB("SELECT type FROM chat_rooms WHERE id = ?", [roomId])) || [])[0];
        if (!room || room.type === "direct") return res.status(400).json({ error: "Mentions only is for groups and communities." });
      }
      await queryDB(
        "INSERT INTO chat_room_settings (user_id, room_id, notify_mode) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE notify_mode = VALUES(notify_mode)",
        [req.user.id, roomId, mode]
      );
      res.json({ notify_mode: mode });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Clear chat (for me) and search inside a chat ---------------------
  app.post("/api/chat/rooms/:id/clear", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      if (!(await isMember(queryDB, roomId, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      const keepStarred = req.body?.keepStarred !== false;
      await queryDB(
        `INSERT IGNORE INTO chat_message_hidden (message_id, user_id)
         SELECT cm.id, ? FROM chat_messages cm
          WHERE cm.room_id = ? ${keepStarred ? "AND NOT EXISTS (SELECT 1 FROM chat_starred_messages s WHERE s.message_id = cm.id AND s.user_id = ?)" : ""}`,
        keepStarred ? [req.user.id, roomId, req.user.id] : [req.user.id, roomId]
      );
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  // ---- The chat list, each account's own: Archive, Pin, Mark as unread,
  // Favorites, Delete chat and the account's own lists. Nothing here
  // changes anything for the other people in the chat.
  const MAX_PINS = 10;
  // These chats are read up to their newest message (the others get their ticks). Only those with something new.
  const markRoomsRead = async (userId: number, roomIds: number[]) => {
    if (!roomIds.length) return;
    const q = roomIds.map(() => "?").join(",");
    const newest: any[] = (await queryDB(`SELECT room_id, MAX(id) AS last_id FROM chat_messages WHERE room_id IN (${q}) GROUP BY room_id`, roomIds)) || [];
    const reads: any[] = (await queryDB(`SELECT room_id, last_read_message_id FROM chat_room_reads WHERE user_id = ? AND room_id IN (${q})`, [userId, ...roomIds])) || [];
    const readTo = new Map(reads.map((r) => [Number(r.room_id), Number(r.last_read_message_id || 0)]));
    for (const r of newest) {
      if (Number(r.last_id) <= (readTo.get(Number(r.room_id)) || 0)) continue;
      await upsertRead(queryDB, Number(r.room_id), userId, Number(r.last_id));
      await emitRead(io, queryDB, Number(r.room_id), userId, Number(r.last_id));
    }
  };
  registerSelectChatsRoutes(app, {
    authenticateToken, requireChat, queryDB, muteFor: MUTE_FOR, maxPins: MAX_PINS, markRead: markRoomsRead,
    changed: (userId) => io.to(`user:${userId}`).emit("my_rooms_changed"),
  });
  registerChatExportRoutes(app, {
    authenticateToken, requireChat, queryDB,
    canOpen: async (roomId, user) => (await isMember(queryDB, roomId, user.id)) && !(await selfRoomLocked(queryDB, roomId, user)),
    audit: (actorId, action, roomId, detail) => chatAudit(queryDB, actorId, action, roomId, detail),
  });
  const ensureSettings = (userId: number, roomId: number) =>
    queryDB("INSERT IGNORE INTO chat_room_settings (user_id, room_id) VALUES (?, ?)", [userId, roomId]);
  // Body: any of { archived, pinned, marked_unread, favorite } (true / false).
  app.put("/api/chat/rooms/:id/prefs", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const userId = Number(req.user.id);
      if (!(await isMember(queryDB, roomId, userId))) return res.status(403).json({ error: "Not a member of this room." });
      const b = req.body || {};
      await ensureSettings(userId, roomId);
      if (typeof b.pinned === "boolean") {
        if (b.pinned) {
          const n: any[] = await queryDB(
            "SELECT COUNT(*) AS n FROM chat_room_settings st JOIN chat_room_members m ON m.room_id = st.room_id AND m.user_id = st.user_id WHERE st.user_id = ? AND st.pinned_at IS NOT NULL AND st.room_id <> ?",
            [userId, roomId]
          );
          if (Number(n[0]?.n || 0) >= MAX_PINS) return res.status(400).json({ error: `You can pin up to ${MAX_PINS} chats. Unpin one first.` });
          // A pinned chat isn't archived.
          await queryDB("UPDATE chat_room_settings SET pinned_at = COALESCE(pinned_at, NOW()), archived = 0 WHERE user_id = ? AND room_id = ?", [userId, roomId]);
        } else await queryDB("UPDATE chat_room_settings SET pinned_at = NULL WHERE user_id = ? AND room_id = ?", [userId, roomId]);
      }
      if (typeof b.archived === "boolean")
        // An archived chat isn't pinned.
        await queryDB(`UPDATE chat_room_settings SET archived = ?${b.archived ? ", pinned_at = NULL" : ""} WHERE user_id = ? AND room_id = ?`, [b.archived ? 1 : 0, userId, roomId]);
      if (typeof b.marked_unread === "boolean")
        await queryDB("UPDATE chat_room_settings SET marked_unread = ? WHERE user_id = ? AND room_id = ?", [b.marked_unread ? 1 : 0, userId, roomId]);
      // "Mark as read" also for messages really not read yet (before, only the "Mark as unread" dot went away).
      if (b.marked_unread === false) await markRoomsRead(userId, [roomId]);
      if (typeof b.favorite === "boolean")
        await queryDB("UPDATE chat_room_settings SET favorite = ? WHERE user_id = ? AND room_id = ?", [b.favorite ? 1 : 0, userId, roomId]);
      // This account's other windows and devices show it too.
      io.to(`user:${Number(req.user.id)}`).emit("my_rooms_changed");
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  // "Delete chat" (one-to-one): its messages are hidden for this account and
  // the chat leaves the list; a new message from the other person brings it
  // back. A group is left first (Exit group), which removes it from the list.
  app.post("/api/chat/rooms/:id/delete-for-me", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const userId = Number(req.user.id);
      if (!(await isMember(queryDB, roomId, userId))) return res.status(403).json({ error: "Not a member of this room." });
      const room = ((await queryDB("SELECT type FROM chat_rooms WHERE id = ?", [roomId])) || [])[0];
      if (!room) return res.status(404).json({ error: "Chat not found." });
      if (room.type !== "direct") return res.status(400).json({ error: "Exit the group first, then delete it." });
      await queryDB("INSERT IGNORE INTO chat_message_hidden (message_id, user_id) SELECT id, ? FROM chat_messages WHERE room_id = ?", [userId, roomId]);
      const last: any[] = await queryDB("SELECT COALESCE(MAX(id), 0) AS id FROM chat_messages WHERE room_id = ?", [roomId]);
      await ensureSettings(userId, roomId);
      await queryDB(
        "UPDATE chat_room_settings SET hidden_after_id = ?, pinned_at = NULL, archived = 0, marked_unread = 0, favorite = 0 WHERE user_id = ? AND room_id = ?",
        [Number(last[0]?.id || 0), userId, roomId]
      );
      await queryDB("DELETE lr FROM chat_list_rooms lr JOIN chat_lists l ON l.id = lr.list_id WHERE l.user_id = ? AND lr.room_id = ?", [userId, roomId]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  // This account's own chat lists.
  app.get("/api/chat/lists", authenticateToken, requireChat, async (req: any, res) => {
    try {
      res.json((await queryDB("SELECT id, name FROM chat_lists WHERE user_id = ? ORDER BY name", [req.user.id])) || []);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  const listName = (v: any) => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
  app.post("/api/chat/lists", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const name = listName(req.body?.name);
      if (!name) return res.status(400).json({ error: "Give the list a name." });
      const n: any[] = await queryDB("SELECT COUNT(*) AS n FROM chat_lists WHERE user_id = ?", [req.user.id]);
      if (Number(n[0]?.n || 0) >= 20) return res.status(400).json({ error: "You can have up to 20 lists." });
      const dup: any[] = await queryDB("SELECT id FROM chat_lists WHERE user_id = ? AND LOWER(name) = LOWER(?)", [req.user.id, name]);
      if (dup.length) return res.status(400).json({ error: `You already have a list called "${name}".` });
      const r: any = await queryDB("INSERT INTO chat_lists (user_id, name) VALUES (?, ?)", [req.user.id, name]);
      res.json({ id: Number(r.insertId), name });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  const ownList = async (listId: number, userId: number) =>
    !!((await queryDB("SELECT id FROM chat_lists WHERE id = ? AND user_id = ?", [listId, userId])) || [])[0];
  app.patch("/api/chat/lists/:listId", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const listId = Number(req.params.listId);
      if (!(await ownList(listId, req.user.id))) return res.status(404).json({ error: "List not found." });
      const name = listName(req.body?.name);
      if (!name) return res.status(400).json({ error: "Give the list a name." });
      await queryDB("UPDATE chat_lists SET name = ? WHERE id = ?", [name, listId]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.delete("/api/chat/lists/:listId", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const listId = Number(req.params.listId);
      if (!(await ownList(listId, req.user.id))) return res.status(404).json({ error: "List not found." });
      await queryDB("DELETE FROM chat_lists WHERE id = ?", [listId]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  // Put a chat in a list (PUT) or take it out (DELETE).
  app.put("/api/chat/lists/:listId/rooms/:id", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const listId = Number(req.params.listId);
      const roomId = Number(req.params.id);
      if (!(await ownList(listId, req.user.id))) return res.status(404).json({ error: "List not found." });
      if (!(await isMember(queryDB, roomId, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      await queryDB("INSERT IGNORE INTO chat_list_rooms (list_id, room_id) VALUES (?, ?)", [listId, roomId]);
      io.to(`user:${Number(req.user.id)}`).emit("my_rooms_changed");
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.delete("/api/chat/lists/:listId/rooms/:id", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const listId = Number(req.params.listId);
      if (!(await ownList(listId, req.user.id))) return res.status(404).json({ error: "List not found." });
      await queryDB("DELETE FROM chat_list_rooms WHERE list_id = ? AND room_id = ?", [listId, Number(req.params.id)]);
      io.to(`user:${Number(req.user.id)}`).emit("my_rooms_changed");
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/chat/rooms/:id/search", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      if (!(await isMember(queryDB, roomId, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      const q = String(req.query.q || "").trim();
      if (q.length < 2) return res.json([]);
      const like = `%${q.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
      const rows = await loadMessages(
        queryDB,
        `cm.room_id = ? AND cm.deleted_at IS NULL AND cm.unsent_at IS NULL AND cm.message_type <> 'system'
         AND (cm.content LIKE ? OR cm.attachment_filename LIKE ?)
         AND NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = ?)`,
        [roomId, like, like, req.user.id],
        "ORDER BY cm.id DESC LIMIT 50",
        req.user.id,
        SEARCH_SECONDS
      );
      res.json(rows);
    } catch (err: any) {
      if (isStatementTimeout(err)) return res.status(503).json(SEARCH_TOO_SLOW);
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/chat/rooms/:id/on-date?from=<ISO> — "Search by date" (the calendar in
  // the chat's Search messages panel): the first message sent at or after the
  // start of the chosen day (the browser sends its own midnight), so the chat can
  // jump there. Same rows the chat itself shows (deleted and "Delete for me" left
  // out); { id: null } when nothing was sent on or after that day.
  app.get("/api/chat/rooms/:id/on-date", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      if (!(await isMember(queryDB, roomId, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      const from = new Date(String(req.query.from || ""));
      if (Number.isNaN(from.getTime())) return res.status(400).json({ error: "Pick a date." });
      const rows = await queryDB(
        `SELECT cm.id, cm.created_at FROM chat_messages cm
          WHERE cm.room_id = ? AND cm.deleted_at IS NULL AND cm.created_at >= ?
            AND (cm.expires_at IS NULL OR cm.expires_at > NOW())
            AND NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = ?)
          ORDER BY cm.created_at ASC, cm.id ASC LIMIT 1`,
        [roomId, from, req.user.id]
      );
      const row = Array.isArray(rows) ? rows[0] : null;
      res.json(row ? { id: Number(row.id), created_at: row.created_at } : { id: null });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/chat/search?q=&kind=messages|files|links — search across every
  // chat this account is in (the list's search box). Only chats the account is a
  // member of; what it deleted for itself, unsent and expired messages are left
  // out, exactly as in the chat itself. Each result carries its chat's name.
  app.get("/api/chat/search", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const q = String(req.query.q || "").trim().slice(0, 100);
      if (q.length < 2) return res.json([]);
      const kind = ["messages", "files", "links"].includes(String(req.query.kind)) ? String(req.query.kind) : "messages";
      const like = `%${q.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
      const match =
        kind === "files"
          ? "(cm.attachment_path IS NOT NULL OR cm.attachment_data IS NOT NULL) AND (cm.attachment_filename LIKE ? OR cm.content LIKE ?)"
          : kind === "links"
          ? "cm.content REGEXP 'https?://' AND cm.content LIKE ?"
          : "(cm.content LIKE ? OR cm.attachment_filename LIKE ?)";
      const mParams = kind === "links" ? [like] : [like, like];
      const rows = await loadMessages(
        queryDB,
        `cm.room_id IN (SELECT room_id FROM chat_room_members WHERE user_id = ?)
         AND cm.deleted_at IS NULL AND cm.unsent_at IS NULL AND cm.message_type <> 'system'
         AND ${match}
         AND NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = ?)`,
        [req.user.id, ...mParams, req.user.id],
        "ORDER BY cm.id DESC LIMIT 40",
        req.user.id,
        SEARCH_SECONDS
      );
      if (!rows.length) return res.json([]);
      const ids = [...new Set(rows.map((r: any) => Number(r.room_id)))];
      const rooms: any[] =
        (await queryDB(
          `SELECT r.id, r.type, r.title, r.is_self,
                  (SELECT u.name FROM chat_room_members m JOIN users u ON u.id = m.user_id WHERE m.room_id = r.id AND m.user_id <> ? ORDER BY m.id LIMIT 1) AS other_name
             FROM chat_rooms r WHERE r.id IN (${ids.map(() => "?").join(",")})`,
          [req.user.id, ...ids]
        )) || [];
      const byId = new Map(rooms.map((r) => [Number(r.id), r]));
      res.json(
        rows.map((r: any) => {
          const room = byId.get(Number(r.room_id));
          return { ...r, room_type: room?.type || "group", room_name: room?.type === "direct" ? room?.other_name || (Number(room?.is_self) ? MY_NOTES : "Chat") : room?.title || "Group" };
        })
      );
    } catch (err: any) {
      if (isStatementTimeout(err)) return res.status(503).json(SEARCH_TOO_SLOW);
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/chat/messages/:id/translate { to?: "en" | "bn" } — the tapped message's text, translated
  // (English <-> Bangla). Needs "Chat: translate messages". Only that one message's text is sent to the AI
  // service (AiAssistantRoutes.ts geminiTranslate): no names, no chat, nothing stored — the answer goes
  // back to the person who asked and nowhere else. Unsent, expired and "deleted for me" messages are refused.
  const translateRate = new Map<number, { n: number; reset: number }>();
  app.post("/api/chat/messages/:id/translate", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const me: any[] = (await queryDB("SELECT role, can_translate_chat AS ok FROM users WHERE id = ?", [req.user.id])) || [];
      if (me[0]?.role !== "superadmin" && !Number(me[0]?.ok)) return res.status(403).json({ error: "Translate is not turned on for your account.", code: "TRANSLATE_NOT_ALLOWED" });
      const now = Date.now();
      const r = translateRate.get(req.user.id);
      if (!r || r.reset < now) translateRate.set(req.user.id, { n: 1, reset: now + 60000 });
      else if (++r.n > 20) return res.status(429).json({ error: "Too many translations — try again in a minute." });
      const id = Number(req.params.id);
      const msg: any = ((await queryDB(
        `SELECT cm.room_id, cm.content, cm.message_type FROM chat_messages cm
          WHERE cm.id = ? AND cm.deleted_at IS NULL AND cm.unsent_at IS NULL AND (cm.expires_at IS NULL OR cm.expires_at > NOW())
            AND NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = ?)`,
        [id, req.user.id]
      )) || [])[0];
      if (!msg || !(await isMember(queryDB, msg.room_id, req.user.id))) return res.status(404).json({ error: "Message not found." });
      const text = String(msg.content || "").trim();
      if (!text || ["system", "location", "contact", "sticker"].includes(msg.message_type)) return res.status(400).json({ error: "There is no text to translate." });
      if (text.length > 3000) return res.status(400).json({ error: "This message is too long to translate (3000 letters at most)." });
      const to: "en" | "bn" = req.body?.to === "en" || req.body?.to === "bn" ? req.body.to : /[\u0980-\u09FF]/.test(text) ? "en" : "bn";
      const { geminiTranslate } = await import("./AiAssistantRoutes");
      try {
        res.json({ text: await geminiTranslate(text, to), to });
      } catch (err: any) {
        if (err?.unavailable || err?.quotaExhausted) return res.status(503).json({ error: "Translation is not available right now. Try again later.", code: "TRANSLATE_UNAVAILABLE" });
        return res.status(502).json({ error: "Could not translate this message." });
      }
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/chat/messages/:id/thread — the message and every reply to it (and replies to those), oldest first (Module Access ->
  // Chat: reply threads, off by default). Same visibility as the chat itself: members only, nothing the viewer deleted for
  // themselves, unsent or expired; at most 200 replies, 10 levels deep. Nothing is stored.
  app.get("/api/chat/messages/:id/thread", authenticateToken, requireChat, async (req: any, res) => {
    try {
      if (!(await threadsOn(queryDB, req.user.id))) return res.status(403).json({ error: "Reply threads are not turned on for your account.", code: "THREADS_NOT_ALLOWED" });
      const id = Number(req.params.id);
      const root: any = ((await queryDB("SELECT room_id FROM chat_messages WHERE id = ? AND deleted_at IS NULL", [id])) || [])[0];
      if (!root || !(await isMember(queryDB, root.room_id, req.user.id))) return res.status(404).json({ error: "Message not found." });
      const ids: any[] =
        (await queryDB(
          `WITH RECURSIVE t(id, depth) AS (
             SELECT id, 0 FROM chat_messages WHERE id = ?
             UNION ALL
             SELECT c.id, t.depth + 1 FROM chat_messages c JOIN t ON c.reply_to_id = t.id WHERE t.depth < 10 AND c.room_id = ?
           ) SELECT id FROM t WHERE depth > 0 LIMIT 200`,
          [id, root.room_id]
        )) || [];
      const list = ids.map((r) => Number(r.id));
      const hidden = `NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = ?)`;
      const [message] = await loadMessages(queryDB, `cm.id = ? AND ${hidden}`, [id, req.user.id], "", req.user.id);
      const replies = list.length
        ? await loadMessages(queryDB, `cm.id IN (${list.map(() => "?").join(",")}) AND cm.deleted_at IS NULL AND cm.unsent_at IS NULL AND ${hidden}`, [...list, req.user.id], "ORDER BY cm.id ASC", req.user.id)
        : [];
      if (!message) return res.status(404).json({ error: "Message not found." });
      res.json({ message, replies });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/chat/messages/:id/transcribe — the tapped voice message written out as text (Module Access -> Chat: transcribe
  // voice messages, off by default). The audio of THAT message goes to the AI service (Gemini) for the moment it takes; nothing is
  // stored, and the text goes back only to the person who asked. Unsent / expired / "deleted for me" messages, chats under a legal
  // hold and disappearing chats are never sent. A recording over 4 MB is refused (about 4 minutes).
  const transcribeRate = new Map<number, { n: number; reset: number }>();
  const TRANSCRIBE_MAX_BYTES = 4 * 1024 * 1024;
  app.post("/api/chat/messages/:id/transcribe", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const me: any[] = (await queryDB("SELECT role, can_transcribe_chat AS ok FROM users WHERE id = ?", [req.user.id])) || [];
      if (me[0]?.role !== "superadmin" && !Number(me[0]?.ok)) return res.status(403).json({ error: "Transcribe is not turned on for your account.", code: "TRANSCRIBE_NOT_ALLOWED" });
      const now = Date.now();
      const rt = transcribeRate.get(req.user.id);
      if (!rt || rt.reset < now) transcribeRate.set(req.user.id, { n: 1, reset: now + 60000 });
      else if (++rt.n > 8) return res.status(429).json({ error: "Too many transcriptions — try again in a minute." });
      const id = Number(req.params.id);
      const msg: any = ((await queryDB(
        `SELECT cm.room_id, cm.message_type, cm.attachment_mimetype, cm.attachment_path, cm.attachment_data FROM chat_messages cm
          WHERE cm.id = ? AND cm.deleted_at IS NULL AND cm.unsent_at IS NULL AND (cm.expires_at IS NULL OR cm.expires_at > NOW())
            AND NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = ?)`,
        [id, req.user.id]
      )) || [])[0];
      if (!msg || !(await isMember(queryDB, msg.room_id, req.user.id))) return res.status(404).json({ error: "Message not found." });
      if (msg.message_type !== "audio" || (!msg.attachment_path && !msg.attachment_data)) return res.status(400).json({ error: "This is not a voice message." });
      const room: any = ((await queryDB("SELECT disappear_seconds FROM chat_rooms WHERE id = ?", [msg.room_id])) || [])[0];
      if (Number(room?.disappear_seconds) > 0 || (await roomOnHold(queryDB, msg.room_id))) {
        return res.status(409).json({ error: "Voice messages in disappearing chats and chats under a legal hold are never sent to the AI service.", code: "TRANSCRIBE_EXCLUDED" });
      }
      let audio: Buffer | null = null;
      if (msg.attachment_path) {
        const full = resolveChatPath(msg.attachment_path);
        if (!full || !fs.existsSync(full)) return res.status(404).json({ error: "The voice message is missing on the server." });
        if (fs.statSync(full).size > TRANSCRIBE_MAX_BYTES) return res.status(413).json({ error: "This voice message is too long to transcribe (about 4 minutes at most)." });
        audio = fs.readFileSync(full);
      } else {
        audio = Buffer.isBuffer(msg.attachment_data) ? msg.attachment_data : Buffer.from(msg.attachment_data);
        if (audio.length > TRANSCRIBE_MAX_BYTES) return res.status(413).json({ error: "This voice message is too long to transcribe (about 4 minutes at most)." });
      }
      const { geminiTranscribe } = await import("./AiAssistantRoutes");
      try {
        res.json({ text: await geminiTranscribe(audio, msg.attachment_mimetype || "audio/webm") });
      } catch (err: any) {
        if (err?.unavailable || err?.quotaExhausted) return res.status(503).json({ error: "Transcription is not available right now. Try again later.", code: "TRANSCRIBE_UNAVAILABLE" });
        return res.status(502).json({ error: "Could not transcribe this voice message." });
      }
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/chat/rooms/:id/summary { afterId } — "Summarize what I missed" (Module Access -> Chat: AI summary of unread
  // messages, off by default). Only the TEXT of messages this person could see themselves (member, not hidden by them,
  // not unsent / expired) after `afterId`, newest 200 at most, goes to the AI service (Gemini) for the moment it takes.
  // People are sent as P1, P2 … (never names or ids) and the names are put back here. Nothing is stored. Chats under a
  // legal hold and disappearing chats are never sent to the AI service.
  const summaryRate = new Map<number, { n: number; reset: number }>();
  app.post("/api/chat/rooms/:id/summary", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const me: any[] = (await queryDB("SELECT role, can_summarize_chat AS ok FROM users WHERE id = ?", [req.user.id])) || [];
      if (me[0]?.role !== "superadmin" && !Number(me[0]?.ok)) return res.status(403).json({ error: "AI summary is not turned on for your account.", code: "SUMMARY_NOT_ALLOWED" });
      const roomId = Number(req.params.id);
      if (!(await isMember(queryDB, roomId, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      const now = Date.now();
      const rt = summaryRate.get(req.user.id);
      if (!rt || rt.reset < now) summaryRate.set(req.user.id, { n: 1, reset: now + 60000 });
      else if (++rt.n > 6) return res.status(429).json({ error: "Too many summaries — try again in a minute." });
      const room: any = ((await queryDB("SELECT disappear_seconds FROM chat_rooms WHERE id = ?", [roomId])) || [])[0];
      if (!room) return res.status(404).json({ error: "Chat not found." });
      if (Number(room.disappear_seconds) > 0) return res.status(409).json({ error: "Disappearing chats are never sent to the AI service.", code: "SUMMARY_EXCLUDED" });
      if (await roomOnHold(queryDB, roomId)) return res.status(409).json({ error: "A chat under a legal hold is never sent to the AI service.", code: "SUMMARY_EXCLUDED" });
      const afterId = Math.max(0, Number(req.body?.afterId) || 0);
      const rows: any[] = (await queryDB(
        `SELECT * FROM (
           SELECT cm.id, cm.sender_id, cm.content, cm.message_type, u.name AS sender_name FROM chat_messages cm
             LEFT JOIN users u ON u.id = cm.sender_id
            WHERE cm.room_id = ? AND cm.id > ? AND cm.deleted_at IS NULL AND cm.unsent_at IS NULL
              AND (cm.expires_at IS NULL OR cm.expires_at > NOW())
              AND cm.message_type = 'text'
              AND NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = ?)
            ORDER BY cm.id DESC LIMIT 200) t ORDER BY id`,
        [roomId, afterId, req.user.id]
      )) || [];
      const lines: string[] = [];
      const who = new Map<number, string>();
      for (const r of rows) {
        const text = String(r.content || "").replace(/\s+/g, " ").trim();
        if (!text || r.message_type !== "text") continue; // photos, files, voice and polls have no text to summarise
        if (!who.has(r.sender_id)) who.set(r.sender_id, "P" + (who.size + 1));
        lines.push(`${who.get(r.sender_id)}: ${text.slice(0, 600)}`);
      }
      if (lines.length < 2) return res.json({ summary: null, count: lines.length, message: "There is not enough to summarise." });
      const { geminiSummarize } = await import("./AiAssistantRoutes");
      try {
        let summary = await geminiSummarize(lines.join("\n"));
        const names = new Map<string, string>();
        for (const r of rows) if (who.has(r.sender_id)) names.set(who.get(r.sender_id)!, String(r.sender_name || "Someone"));
        summary = summary.replace(/\bP(\d{1,3})\b/g, (m) => names.get(m) || m);
        res.json({ summary, count: lines.length });
      } catch (err: any) {
        if (err?.unavailable || err?.quotaExhausted) return res.status(503).json({ error: "AI summary is not available right now. Try again later.", code: "SUMMARY_UNAVAILABLE" });
        return res.status(502).json({ error: "Could not summarise these messages." });
      }
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Polls --------------------------------------------------------------
  // Anyone in the chat may vote (no switch); creating one needs "Chat: create
  // polls". One vote per option per person; a single-answer poll keeps only the
  // latest pick. Votes can be changed until the poll is closed (by whoever
  // made it, or a group admin). Who voted what is visible to the chat.
  const pollMessage = async (id: number, userId: number) => {
    const m: any = ((await queryDB("SELECT id, room_id, sender_id, unsent_at FROM chat_messages WHERE id = ? AND message_type = 'poll'", [id])) || [])[0];
    if (!m || m.unsent_at || !(await isMember(queryDB, m.room_id, userId))) return null;
    return m;
  };
  app.get("/api/chat/polls/:id", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const m = await pollMessage(Number(req.params.id), req.user.id);
      if (!m) return res.status(404).json({ error: "Poll not found." });
      res.json((await pollsFor(queryDB, [m.id], req.user.id)).get(m.id));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post("/api/chat/polls/:id/vote", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const m = await pollMessage(Number(req.params.id), req.user.id);
      if (!m) return res.status(404).json({ error: "Poll not found." });
      const head: any = ((await queryDB("SELECT multi, closed_at FROM chat_polls WHERE message_id = ?", [m.id])) || [])[0];
      if (!head) return res.status(404).json({ error: "Poll not found." });
      if (head.closed_at) return res.status(400).json({ error: "This poll is closed." });
      const asked = [...new Set<number>((Array.isArray(req.body?.optionIds) ? req.body.optionIds : []).map(Number).filter((n: number) => Number.isFinite(n)))];
      if (!Number(head.multi) && asked.length > 1) return res.status(400).json({ error: "Pick one option." });
      const valid: any[] = asked.length ? (await queryDB(`SELECT id FROM chat_poll_options WHERE message_id = ? AND id IN (${asked.map(() => "?").join(",")})`, [m.id, ...asked])) || [] : [];
      if (valid.length !== asked.length) return res.status(400).json({ error: "That option is not in this poll." });
      await queryDB("DELETE FROM chat_poll_votes WHERE message_id = ? AND user_id = ?", [m.id, req.user.id]);
      for (const o of valid) await queryDB("INSERT INTO chat_poll_votes (option_id, user_id, message_id) VALUES (?, ?, ?)", [o.id, req.user.id, m.id]);
      io.to(`room:${m.room_id}`).emit("poll_updated", { roomId: m.room_id, messageId: m.id });
      res.json((await pollsFor(queryDB, [m.id], req.user.id)).get(m.id));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.get("/api/chat/polls/:id/voters", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const m = await pollMessage(Number(req.params.id), req.user.id);
      if (!m) return res.status(404).json({ error: "Poll not found." });
      const rows: any[] = (await queryDB("SELECT v.option_id, u.id AS user_id, u.name FROM chat_poll_votes v JOIN users u ON u.id = v.user_id WHERE v.message_id = ? ORDER BY v.created_at", [m.id])) || [];
      res.json(rows.map((r) => ({ option_id: Number(r.option_id), user_id: Number(r.user_id), name: r.name })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post("/api/chat/polls/:id/close", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const m = await pollMessage(Number(req.params.id), req.user.id);
      if (!m) return res.status(404).json({ error: "Poll not found." });
      const rules = await roomRules(queryDB, m.room_id, req.user);
      if (Number(m.sender_id) !== Number(req.user.id) && !rules?.admin) return res.status(403).json({ error: "Only who made the poll, or a group admin, can close it." });
      await queryDB("UPDATE chat_polls SET closed_at = NOW(), closed_by = ? WHERE message_id = ? AND closed_at IS NULL", [req.user.id, m.id]);
      io.to(`room:${m.room_id}`).emit("poll_updated", { roomId: m.room_id, messageId: m.id });
      res.json((await pollsFor(queryDB, [m.id], req.user.id)).get(m.id));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/chat/link-preview?url= — the card under a message with a link:
  // title, description, site and a small picture. Needs the "Chat: link
  // previews" switch (Module Access; Superadmin always) because the server
  // opens the address (LinkPreviewService.ts guards that against SSRF).
  const linkRate = new Map<number, { n: number; reset: number }>();
  const linkInflight = new Map<string, Promise<LinkPreview | null>>();
  app.get("/api/chat/link-preview", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const me: any[] = (await queryDB("SELECT role, can_use_link_preview FROM users WHERE id = ?", [req.user.id])) || [];
      if (me[0]?.role !== "superadmin" && !Number(me[0]?.can_use_link_preview)) {
        return res.status(403).json({ error: "Link previews are not turned on for your account.", code: "LINK_PREVIEW_NOT_ALLOWED" });
      }
      const now = Date.now();
      const r = linkRate.get(req.user.id);
      if (!r || r.reset < now) linkRate.set(req.user.id, { n: 1, reset: now + 60000 });
      else if (++r.n > 40) return res.status(429).json({ error: "Too many link previews — try again in a minute." });
      let u: URL;
      try {
        u = new URL(String(req.query.url || "").slice(0, 2048));
      } catch {
        return res.status(400).json({ error: "Not a link." });
      }
      const bad = checkUrl(u);
      if (bad || u.host === req.headers.host) return res.status(404).json({ error: bad || "No preview for this site." });
      const key = linkHash(u.toString());
      const cached: any[] =
        (await queryDB(
          `SELECT found, url, title, description, site_name, image_data FROM chat_link_previews
            WHERE url_hash = ? AND ((found = 1 AND fetched_at > NOW() - INTERVAL 7 DAY) OR (found = 0 AND fetched_at > NOW() - INTERVAL 1 DAY))`,
          [key]
        )) || [];
      if (cached[0]) {
        return Number(cached[0].found)
          ? res.json({ url: cached[0].url, title: cached[0].title, description: cached[0].description, siteName: cached[0].site_name, image: cached[0].image_data })
          : res.status(404).json({ error: "No preview." });
      }
      let work = linkInflight.get(key);
      if (!work) {
        work = fetchLinkPreview(u.toString()).catch(() => null);
        linkInflight.set(key, work);
        void work.finally(() => linkInflight.delete(key));
      }
      const got = await work;
      await queryDB(
        `REPLACE INTO chat_link_previews (url_hash, url, found, title, description, site_name, image_data, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
        [key, u.toString().slice(0, 2048), got ? 1 : 0, got?.title ?? null, got?.description ?? null, got?.siteName ?? null, got?.image ?? null]
      ).catch(() => {});
      return got ? res.json(got) : res.status(404).json({ error: "No preview." });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Last seen & privacy -------------------------------------------------
  app.get("/api/chat/me/privacy", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const row: any = ((await queryDB("SELECT role, can_use_chat_privacy, chat_hide_last_seen, chat_receipts_off FROM users WHERE id = ?", [req.user.id])) || [])[0];
      const enabled = row?.role === "superadmin" || !!Number(row?.can_use_chat_privacy);
      res.json({ enabled, hideLastSeen: enabled && !!Number(row?.chat_hide_last_seen), receiptsOff: enabled && !!Number(row?.chat_receipts_off) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.put("/api/chat/me/privacy", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const p = (await privacyOf(queryDB, [req.user.id])).get(Number(req.user.id));
      if (!p?.on) return res.status(403).json({ error: "Privacy settings are not turned on for your account.", code: "PRIVACY_NOT_ALLOWED" });
      const sets: string[] = [];
      const vals: any[] = [];
      if (typeof req.body?.hideLastSeen === "boolean") { sets.push("chat_hide_last_seen = ?"); vals.push(req.body.hideLastSeen ? 1 : 0); }
      if (typeof req.body?.receiptsOff === "boolean") { sets.push("chat_receipts_off = ?"); vals.push(req.body.receiptsOff ? 1 : 0); }
      if (sets.length) await queryDB(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`, [...vals, req.user.id]);
      // Hiding now: everyone's online dot for this account goes at once.
      if (req.body?.hideLastSeen === true) io.emit("presence_change", { userId: Number(req.user.id), online: false });
      else if (req.body?.hideLastSeen === false && (await io.in(`user:${req.user.id}`).fetchSockets()).length > 0) io.emit("presence_change", { userId: Number(req.user.id), online: true });
      const row: any = ((await queryDB("SELECT chat_hide_last_seen, chat_receipts_off FROM users WHERE id = ?", [req.user.id])) || [])[0];
      res.json({ enabled: true, hideLastSeen: !!Number(row?.chat_hide_last_seen), receiptsOff: !!Number(row?.chat_receipts_off) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  // Chat heads over other apps, the person's own On / Off (Chat -> ⋮, Android app) — only with "Chat: bubbles".
  const chatHeadsOf = async (userId: number) => {
    const row: any = ((await queryDB("SELECT role, can_use_chat_bubbles, chat_heads_off FROM users WHERE id = ?", [userId])) || [])[0];
    const allowed = !!row && (row.role === "superadmin" || !!Number(row.can_use_chat_bubbles));
    return { allowed, on: allowed && !Number(row.chat_heads_off) };
  };
  app.get("/api/chat/me/chat-heads", authenticateToken, requireChat, async (req: any, res) => {
    try {
      res.json(await chatHeadsOf(Number(req.user.id)));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.put("/api/chat/me/chat-heads", authenticateToken, requireChat, async (req: any, res) => {
    try {
      if (!(await chatHeadsOf(Number(req.user.id))).allowed) return res.status(403).json({ error: "Chat bubbles are not turned on for your account.", code: "CHAT_HEADS_NOT_ALLOWED" });
      if (typeof req.body?.on !== "boolean") return res.status(400).json({ error: "on must be true or false." });
      await queryDB("UPDATE users SET chat_heads_off = ? WHERE id = ?", [req.body.on ? 0 : 1, req.user.id]);
      res.json(await chatHeadsOf(Number(req.user.id)));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  // When someone was last online — only between two accounts that both have the
  // switch, neither hiding it, who share a chat.
  app.get("/api/chat/last-seen/:userId", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const target = Number(req.params.userId);
      const priv = await privacyOf(queryDB, [req.user.id, target]);
      const me = priv.get(Number(req.user.id));
      const them = priv.get(target);
      const shared: any[] = (await queryDB("SELECT 1 FROM chat_room_members a JOIN chat_room_members b ON b.room_id = a.room_id AND b.user_id = ? WHERE a.user_id = ? LIMIT 1", [target, req.user.id])) || [];
      if (!me?.on || !them?.on || me.hideSeen || them.hideSeen || !shared.length) return res.json({ visible: false, lastSeen: null });
      const row: any = ((await queryDB("SELECT UNIX_TIMESTAMP(chat_last_seen) AS ts FROM users WHERE id = ?", [target])) || [])[0];
      res.json({ visible: true, lastSeen: row?.ts ? new Date(Number(row.ts) * 1000).toISOString() : null });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Scheduled messages --------------------------------------------------
  // Write now, send later (text only). Needs "Chat: schedule messages" to make
  // one; seeing and cancelling your own needs nothing. The message is sent by
  // the background job (one process) as the sender, after checking again that
  // Chat is still on for them and they may still write in that chat.
  const SCHEDULE_MIN_MS = 55 * 1000;
  const SCHEDULE_MAX_MS = 90 * 24 * 3600 * 1000;
  const MAX_PENDING_SCHEDULED = 20;
  const scheduledOf = async (userId: number, id?: number) => {
    const rows: any[] =
      (await queryDB(
        `SELECT s.id, s.room_id, s.content, UNIX_TIMESTAMP(s.send_at) AS ts, s.status, s.error, r.type AS room_type, r.title AS room_title, r.is_self,
                (SELECT u.name FROM chat_room_members m JOIN users u ON u.id = m.user_id WHERE m.room_id = r.id AND m.user_id <> ? ORDER BY m.id LIMIT 1) AS other_name
           FROM chat_scheduled s JOIN chat_rooms r ON r.id = s.room_id
          WHERE s.sender_id = ? AND ${id ? "s.id = ?" : "s.status IN ('pending','sending','failed')"} ORDER BY s.send_at, s.id`,
        id ? [userId, userId, id] : [userId, userId]
      )) || [];
    return rows.map((x) => ({
      id: Number(x.id), room_id: Number(x.room_id), content: x.content, send_at: new Date(Number(x.ts) * 1000).toISOString(), status: x.status, error: x.error || null,
      room_name: x.room_type === "direct" ? x.other_name || (Number(x.is_self) ? MY_NOTES : "Chat") : x.room_title || "Group"
    }));
  };
  const dispatchScheduled = async (id: number) => {
    const claim: any = await queryDB("UPDATE chat_scheduled SET status = 'sending' WHERE id = ? AND status = 'pending'", [id]);
    if (!Number(claim?.affectedRows)) return;
    const row: any = ((await queryDB("SELECT * FROM chat_scheduled WHERE id = ?", [id])) || [])[0];
    if (!row) return;
    try {
      const who: any = ((await queryDB("SELECT role FROM users WHERE id = ?", [row.sender_id])) || [])[0];
      if (!(await canUseChat(queryDB, Number(row.sender_id)))) throw new Error("Chatbox is not turned on for this account any more.");
      const rules = await roomRules(queryDB, Number(row.room_id), { id: Number(row.sender_id), role: String(who?.role || "") });
      if (!rules?.member) throw new Error("No longer in this chat.");
      if (!rules.canSend) throw new Error(SEND_ADMINS_ONLY);
      const message = await insertChatMessage(queryDB, { roomId: Number(row.room_id), senderId: Number(row.sender_id), messageType: "text", content: row.content, clientId: `sched-${id}` });
      if (!message.duplicate) {
        io.to(`room:${row.room_id}`).emit("receive_message", message);
        void notifyNewMessage(queryDB, message);
        void deliverToOnline(io, queryDB, message);
        void answerIfAway(io, queryDB, message);
      }
      // The text now lives in the message itself (where Unsend can wipe it); the waiting copy is emptied.
      await queryDB("UPDATE chat_scheduled SET status = 'sent', message_id = ?, error = NULL, content = '' WHERE id = ?", [message.id, id]);
    } catch (err: any) {
      await queryDB("UPDATE chat_scheduled SET status = 'failed', error = ? WHERE id = ?", [String(err?.message || "Could not send").slice(0, 250), id]).catch(() => {});
    }
    io.to(`user:${row.sender_id}`).emit("scheduled_changed");
  };
  app.post("/api/chat/rooms/:id/scheduled", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const me: any[] = (await queryDB("SELECT role, can_schedule_chat_message AS ok FROM users WHERE id = ?", [req.user.id])) || [];
      if (me[0]?.role !== "superadmin" && !Number(me[0]?.ok)) return res.status(403).json({ error: "Scheduling messages is not turned on for your account.", code: "SCHEDULE_NOT_ALLOWED" });
      if (!(await isMember(queryDB, roomId, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      if (!(await roomRules(queryDB, roomId, req.user))?.canSend) return res.status(403).json({ error: SEND_ADMINS_ONLY });
      const content = String(req.body?.content ?? "").trim();
      if (!content || content.length > 4000) return res.status(400).json({ error: "Write the message (up to 4000 letters)." });
      const at = new Date(String(req.body?.sendAt || ""));
      const ms = at.getTime() - Date.now();
      if (!Number.isFinite(ms) || ms < SCHEDULE_MIN_MS) return res.status(400).json({ error: "Pick a time at least a minute from now." });
      if (ms > SCHEDULE_MAX_MS) return res.status(400).json({ error: "You can schedule up to 90 days ahead." });
      const n: any = ((await queryDB("SELECT COUNT(*) AS n FROM chat_scheduled WHERE sender_id = ? AND status IN ('pending','sending')", [req.user.id])) || [])[0];
      if (Number(n?.n) >= MAX_PENDING_SCHEDULED) return res.status(400).json({ error: `You can have ${MAX_PENDING_SCHEDULED} scheduled messages waiting. Cancel one first.` });
      const r: any = await queryDB("INSERT INTO chat_scheduled (room_id, sender_id, content, send_at) VALUES (?, ?, ?, FROM_UNIXTIME(?))", [roomId, req.user.id, content, Math.floor(at.getTime() / 1000)]);
      res.json((await scheduledOf(req.user.id, Number(r.insertId)))[0]);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.get("/api/chat/scheduled", authenticateToken, requireChat, async (req: any, res) => {
    try {
      res.json(await scheduledOf(req.user.id));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.delete("/api/chat/scheduled/:id", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const r: any = await queryDB("UPDATE chat_scheduled SET status = 'cancelled', content = '' WHERE id = ? AND sender_id = ? AND status IN ('pending','failed')", [Number(req.params.id), req.user.id]);
      if (!Number(r?.affectedRows)) return res.status(404).json({ error: "That message is not waiting any more." });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post("/api/chat/scheduled/:id/send-now", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const mine: any = ((await queryDB("SELECT id FROM chat_scheduled WHERE id = ? AND sender_id = ? AND status = 'pending'", [Number(req.params.id), req.user.id])) || [])[0];
      if (!mine) return res.status(404).json({ error: "That message is not waiting any more." });
      await dispatchScheduled(Number(mine.id));
      res.json((await scheduledOf(req.user.id, Number(mine.id)))[0]);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  if (runsBackgroundJobs()) {
    const tick = async () => {
      try {
        // A send that was interrupted (the server restarted mid-way): tried again — the same id stops a double post.
        await queryDB("UPDATE chat_scheduled SET status = 'pending' WHERE status = 'sending' AND updated_at < NOW() - INTERVAL 5 MINUTE");
        const due: any[] = (await queryDB("SELECT id FROM chat_scheduled WHERE status = 'pending' AND send_at <= NOW() ORDER BY send_at LIMIT 50")) || [];
        for (const d of due) await dispatchScheduled(Number(d.id));
      } catch {
        // tried again next round
      }
    };
    setInterval(() => void tick(), 30 * 1000).unref?.();
    setTimeout(() => void tick(), 20 * 1000).unref?.();
  }

  // ---- Group invite link ---------------------------------------------------
  // A group admin makes (or resets / turns off) a link; anyone who has Chat
  // and the link can see the group's name and size and join it — or, when the
  // group needs approval, ask to join. Group join controls (Module Access ->
  // Chat: group join controls): the link can expire and joining can need an
  // admin's OK; setting either is checked on the server for the account, the
  // rules themselves (an expired link, "needs approval") apply to everyone.
  const newInviteCode = () => crypto.randomBytes(16).toString("base64url");
  const EXPIRY_SQL: Record<string, string | null> = { "1d": "DATE_ADD(NOW(), INTERVAL 1 DAY)", "7d": "DATE_ADD(NOW(), INTERVAL 7 DAY)", "30d": "DATE_ADD(NOW(), INTERVAL 30 DAY)", never: null };
  const hasJoinControls = async (user: any): Promise<boolean> => {
    if (user?.role === "superadmin") return true;
    const me: any[] = (await queryDB("SELECT can_use_chat_join_controls AS ok FROM users WHERE id = ?", [user.id])) || [];
    return Number(me[0]?.ok) === 1;
  };
  const JOIN_CONTROLS_DENIED = { error: "Group join controls are not turned on for your account.", code: "JOIN_CONTROLS_NOT_ALLOWED" };
  app.post("/api/chat/rooms/:id/invite", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const rules = await roomRules(queryDB, roomId, req.user);
      if (!rules?.member || rules.room.type === "direct") return res.status(404).json({ error: "Group not found." });
      if (!rules.admin) return res.status(403).json({ error: "Only group admins can share the invite link." });
      const expires = req.body?.expires === undefined ? undefined : String(req.body.expires);
      if (expires !== undefined && !(expires in EXPIRY_SQL)) return res.status(400).json({ error: "expires must be 1d, 7d, 30d or never." });
      if (expires !== undefined && expires !== "never" && !(await hasJoinControls(req.user))) return res.status(403).json(JOIN_CONTROLS_DENIED);
      const cur = ((await queryDB("SELECT invite_code FROM chat_rooms WHERE id = ?", [roomId])) || [])[0];
      let code = cur?.invite_code;
      if (!code || req.body?.reset) {
        code = newInviteCode();
        await queryDB("UPDATE chat_rooms SET invite_code = ?, invite_expires_at = NULL WHERE id = ?", [code, roomId]);
        if (cur?.invite_code) await postSystem(roomId, req.user.id, `${await nameOf(req.user.id)} reset this group's invite link`);
      }
      if (expires !== undefined) await queryDB(`UPDATE chat_rooms SET invite_expires_at = ${EXPIRY_SQL[expires] || "NULL"} WHERE id = ?`, [roomId]);
      const row = ((await queryDB("SELECT invite_expires_at, join_approval FROM chat_rooms WHERE id = ?", [roomId])) || [])[0] || {};
      res.json({ code, invite_expires_at: row.invite_expires_at || null, join_approval: !!Number(row.join_approval) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.delete("/api/chat/rooms/:id/invite", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const rules = await roomRules(queryDB, roomId, req.user);
      if (!rules?.admin || rules.room.type === "direct") return res.status(403).json({ error: "Only group admins can turn off the invite link." });
      await queryDB("UPDATE chat_rooms SET invite_code = NULL, invite_expires_at = NULL WHERE id = ?", [roomId]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  // "People who use the link need an admin's OK" — on or off. "Off" always works (a revoked switch never traps a group).
  app.put("/api/chat/rooms/:id/join-approval", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const rules = await roomRules(queryDB, roomId, req.user);
      if (!rules?.admin || rules.room.type === "direct") return res.status(403).json({ error: "Only group admins can change this." });
      const on = !!req.body?.enabled;
      if (on && !(await hasJoinControls(req.user))) return res.status(403).json(JOIN_CONTROLS_DENIED);
      await queryDB("UPDATE chat_rooms SET join_approval = ? WHERE id = ?", [on ? 1 : 0, roomId]);
      // Turning it off lets the people who are waiting in — but not in a community's group, where asking is always needed.
      if (!on && !Number(((await queryDB("SELECT parent_room_id FROM chat_rooms WHERE id = ?", [roomId])) || [])[0]?.parent_room_id)) {
        const waiting: any[] = (await queryDB("SELECT id, user_id FROM chat_join_requests WHERE room_id = ? AND status = 'pending'", [roomId])) || [];
        for (const w of waiting) await admitRequest(roomId, w, req.user.id, "approved");
      }
      res.json({ join_approval: on });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  const roomByInvite = async (code: string) =>
    code && /^[A-Za-z0-9_-]{10,40}$/.test(code)
      ? ((await queryDB(
          "SELECT r.id, r.type, r.title, r.description, r.join_approval, r.invite_expires_at, (r.avatar_data IS NOT NULL) AS has_avatar, (SELECT COUNT(*) FROM chat_room_members m WHERE m.room_id = r.id) AS member_count FROM chat_rooms r WHERE r.invite_code = ? AND r.type <> 'direct' AND (r.invite_expires_at IS NULL OR r.invite_expires_at > NOW())",
          [code]
        )) || [])[0]
      : null;
  const INVITE_GONE = "This invite link isn't valid any more (it may have expired). Ask a group admin for a new one.";
  app.get("/api/chat/invite/:code", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const room = await roomByInvite(String(req.params.code));
      if (!room) return res.status(404).json({ error: INVITE_GONE });
      const mine = ((await queryDB("SELECT status FROM chat_join_requests WHERE room_id = ? AND user_id = ?", [room.id, req.user.id])) || [])[0];
      res.json({
        id: room.id,
        type: room.type,
        title: room.title,
        description: room.description || "",
        member_count: Number(room.member_count),
        already_member: !!(await isMember(queryDB, room.id, req.user.id)),
        needs_approval: !!Number(room.join_approval),
        request_status: mine?.status || null
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  // Puts a person into the group (used for an approval and for "approval turned off").
  const admitRequest = async (roomId: number, reqRow: { id: number; user_id: number }, deciderId: number, status: "approved" | "denied") => {
    await queryDB("UPDATE chat_join_requests SET status = ?, decided_by = ?, decided_at = NOW() WHERE id = ?", [status, deciderId, reqRow.id]);
    if (status !== "approved") return;
    const r = await queryDB("INSERT IGNORE INTO chat_room_members (room_id, user_id, role) VALUES (?, ?, 'member')", [roomId, reqRow.user_id]);
    if (r?.affectedRows) {
      io.in(`user:${reqRow.user_id}`).socketsJoin(`room:${roomId}`);
      await postSystem(roomId, reqRow.user_id, `${await nameOf(reqRow.user_id)} joined (approved by ${await nameOf(deciderId)})`);
      io.to(`room:${roomId}`).emit("members_changed", { roomId });
      await groupMembersChanged(roomId, deciderId);
    }
  };
  app.post("/api/chat/invite/:code/join", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const room = await roomByInvite(String(req.params.code));
      if (!room) return res.status(404).json({ error: INVITE_GONE });
      if (await isMember(queryDB, room.id, req.user.id)) return res.json({ id: room.id });
      if (Number(room.join_approval)) {
        const mine = ((await queryDB("SELECT id, status, decided_at FROM chat_join_requests WHERE room_id = ? AND user_id = ?", [room.id, req.user.id])) || [])[0];
        if (mine?.status === "pending") return res.json({ id: room.id, pending: true });
        // Declined: not again for 24 hours.
        if (mine?.status === "denied" && Date.now() - new Date(mine.decided_at).getTime() < 24 * 3600_000) return res.status(403).json({ error: "A group admin declined your request. You can ask again tomorrow.", code: "JOIN_DECLINED" });
        await queryDB(
          "INSERT INTO chat_join_requests (room_id, user_id, status) VALUES (?, ?, 'pending') ON DUPLICATE KEY UPDATE status = 'pending', decided_by = NULL, decided_at = NULL, created_at = NOW()",
          [room.id, req.user.id]
        );
        const admins: any[] = (await queryDB("SELECT user_id FROM chat_room_members WHERE room_id = ? AND role = 'admin'", [room.id])) || [];
        for (const a of admins) io.in(`user:${a.user_id}`).emit("join_requests_changed", { roomId: room.id });
        void sendPushToUserIds(queryDB, admins.map((a) => Number(a.user_id)), room.title || "Group", `${await nameOf(req.user.id)} asked to join`, { roomId: String(room.id) }, req.user.id);
        return res.json({ id: room.id, pending: true });
      }
      const r = await queryDB("INSERT IGNORE INTO chat_room_members (room_id, user_id, role) VALUES (?, ?, 'member')", [room.id, req.user.id]);
      if (r?.affectedRows) {
        io.in(`user:${req.user.id}`).socketsJoin(`room:${room.id}`);
        await postSystem(room.id, req.user.id, `${await nameOf(req.user.id)} joined using this group's invite link`);
        io.to(`room:${room.id}`).emit("members_changed", { roomId: room.id });
        await groupMembersChanged(Number(room.id), req.user.id);
      }
      res.json({ id: room.id });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  // The people waiting to join (group admins only), and the decision.
  app.get("/api/chat/rooms/:id/join-requests", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const rules = await roomRules(queryDB, roomId, req.user);
      if (!rules?.admin || rules.room.type === "direct") return res.status(403).json({ error: "Only group admins can see join requests." });
      const rows: any[] =
        (await queryDB(
          `SELECT q.id, q.user_id, q.created_at, u.name, ae.employee_id AS employee_code, ae.designation, d.name AS department
             FROM chat_join_requests q JOIN users u ON u.id = q.user_id
             LEFT JOIN all_employees ae ON ae.user_id = u.id LEFT JOIN departments d ON d.id = ae.department_id
            WHERE q.room_id = ? AND ${WAITING_SQL} ORDER BY q.id`, [roomId]
        ).catch(() => queryDB(`SELECT q.id, q.user_id, q.created_at, u.name FROM chat_join_requests q JOIN users u ON u.id = q.user_id WHERE q.room_id = ? AND ${WAITING_SQL} ORDER BY q.id`, [roomId])) ) || [];
      res.json({ rows });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post("/api/chat/rooms/:id/join-requests/:reqId/:decision", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const rules = await roomRules(queryDB, roomId, req.user);
      if (!rules?.admin || rules.room.type === "direct") return res.status(403).json({ error: "Only group admins can decide join requests." });
      const decision = String(req.params.decision);
      if (decision !== "approve" && decision !== "deny") return res.status(400).json({ error: "decision must be approve or deny." });
      const row = ((await queryDB("SELECT id, user_id, status FROM chat_join_requests WHERE id = ? AND room_id = ?", [Number(req.params.reqId), roomId])) || [])[0];
      if (!row) return res.status(404).json({ error: "Request not found." });
      if (row.status !== "pending") return res.status(409).json({ error: "Someone already decided this request." });
      await admitRequest(roomId, row, Number(req.user.id), decision === "approve" ? "approved" : "denied");
      io.in(`user:${row.user_id}`).emit("join_requests_changed", { roomId });
      res.json({ success: true, status: decision === "approve" ? "approved" : "denied" });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Department / project groups -------------------------------------------
  // A group admin (with Module Access -> Chat: department / project groups) links a group to a department or a project.
  // From then on the group's people follow it: everyone active in the department (or on the project's Project Access list)
  // who has Chat is added; someone who moves away or leaves the company is taken out. Only members THIS sync added
  // (auto_linked) are ever removed — people an admin added by hand stay — and someone who left on purpose is not put back.
  // The sync runs when the link is set, when an admin asks, and every 10 minutes.
  const hasLinkSwitch = async (user: any): Promise<boolean> => {
    if (user?.role === "superadmin") return true;
    const me: any[] = (await queryDB("SELECT can_use_chat_linked_groups AS ok FROM users WHERE id = ?", [user.id])) || [];
    return Number(me[0]?.ok) === 1;
  };
  const LINK_DENIED = { error: "Department / project groups are not turned on for your account.", code: "LINKED_GROUPS_NOT_ALLOWED" };
  const linkSource = async (type: string, id: number): Promise<{ name: string; people: number[] } | null> => {
    if (type === "department") {
      const d = ((await queryDB("SELECT name FROM departments WHERE id = ?", [id])) || [])[0];
      if (!d) return null;
      const rows: any[] = (await queryDB(
        `SELECT DISTINCT u.id FROM all_employees e JOIN users u ON u.id = e.user_id
          WHERE e.department_id = ? AND e.is_active = 1 AND (u.role = 'superadmin' OR COALESCE(u.can_use_chat, 1) <> 0)`, [id])) || [];
      return { name: String(d.name), people: rows.map((r) => Number(r.id)) };
    }
    if (type === "project") {
      const p = ((await queryDB("SELECT project_name AS name FROM projects WHERE id = ?", [id])) || [])[0];
      if (!p) return null;
      const rows: any[] = (await queryDB(
        `SELECT DISTINCT u.id FROM user_project_permissions pp JOIN users u ON u.id = pp.user_id
           LEFT JOIN all_employees e ON e.user_id = u.id
          WHERE pp.project_id = ? AND (e.id IS NULL OR e.is_active = 1) AND (u.role = 'superadmin' OR COALESCE(u.can_use_chat, 1) <> 0)`, [id])) || [];
      return { name: String(p.name), people: rows.map((r) => Number(r.id)) };
    }
    return null;
  };
  // Brings one linked group in step. Returns what changed. Exported (below) for the test and the 10-minute job.
  const reconcileLinkedRoom = async (roomId: number): Promise<{ added: number; removed: number } | null> => {
    const room = ((await queryDB("SELECT id, type, title, link_type, link_id FROM chat_rooms WHERE id = ?", [roomId])) || [])[0];
    if (!room || !room.link_type || !room.link_id || room.type === "direct") return null;
    const src = await linkSource(String(room.link_type), Number(room.link_id));
    if (!src) return null; // the department / project is gone: leave the group as it is
    const want = new Set(src.people);
    const have: any[] = (await queryDB("SELECT user_id, role, auto_linked FROM chat_room_members WHERE room_id = ?", [roomId])) || [];
    const haveIds = new Set(have.map((h) => Number(h.user_id)));
    const out: any[] = (await queryDB("SELECT user_id FROM chat_link_optout WHERE room_id = ?", [roomId])) || [];
    const optedOut = new Set(out.map((o) => Number(o.user_id)));
    const toAdd = [...want].filter((id) => !haveIds.has(id) && !optedOut.has(id));
    const toRemove = have.filter((h) => Number(h.auto_linked) === 1 && h.role !== "admin" && !want.has(Number(h.user_id))).map((h) => Number(h.user_id));
    for (const id of toAdd) {
      await queryDB("INSERT IGNORE INTO chat_room_members (room_id, user_id, role, auto_linked) VALUES (?, ?, 'member', 1)", [roomId, id]);
      io.in(`user:${id}`).socketsJoin(`room:${roomId}`);
    }
    for (const id of toRemove) {
      await queryDB("DELETE FROM chat_room_members WHERE room_id = ? AND user_id = ?", [roomId, id]);
      io.in(`user:${id}`).socketsLeave(`room:${roomId}`);
    }
    if (toAdd.length || toRemove.length) {
      const actor = Number(((await queryDB("SELECT user_id FROM chat_room_members WHERE room_id = ? AND role = 'admin' ORDER BY joined_at LIMIT 1", [roomId]).catch(() => [])) || [])[0]?.user_id || 0) || Number(((await queryDB("SELECT created_by FROM chat_rooms WHERE id = ?", [roomId])) || [])[0]?.created_by || 0);
      if (actor) await postSystem(roomId, actor, `Updated from the ${room.link_type} "${src.name}": ${toAdd.length} added, ${toRemove.length} removed`);
      io.to(`room:${roomId}`).emit("members_changed", { roomId });
      await groupMembersChanged(roomId, actor || undefined);
    }
    return { added: toAdd.length, removed: toRemove.length };
  };
  linkedGroupSync.run = reconcileLinkedRoom;
  // The pickers: departments and projects (names and head-count), for an account that has the switch.
  app.get("/api/chat/link-options", authenticateToken, requireChat, async (req: any, res) => {
    try {
      if (!(await hasLinkSwitch(req.user))) return res.status(403).json(LINK_DENIED);
      const departments: any[] = (await queryDB("SELECT d.id, d.name, (SELECT COUNT(*) FROM all_employees e WHERE e.department_id = d.id AND e.is_active = 1) AS people FROM departments d WHERE d.is_active = 1 ORDER BY d.name")) || [];
      const projects: any[] = (await queryDB("SELECT p.id, p.project_name AS name, (SELECT COUNT(*) FROM user_project_permissions pp WHERE pp.project_id = p.id) AS people FROM projects p WHERE COALESCE(p.is_archived, 0) = 0 ORDER BY p.project_name")) || [];
      res.json({ departments, projects });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  // Link (or, with type null, unlink). Linking needs the switch; unlinking never does.
  app.put("/api/chat/rooms/:id/link", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const rules = await roomRules(queryDB, roomId, req.user);
      if (!rules?.admin || rules.room.type !== "group") return res.status(403).json({ error: "Only an admin of a group can link it." });
      const type = req.body?.type ? String(req.body.type) : null;
      if (type === null) {
        await queryDB("UPDATE chat_rooms SET link_type = NULL, link_id = NULL WHERE id = ?", [roomId]);
        await queryDB("UPDATE chat_room_members SET auto_linked = 0 WHERE room_id = ?", [roomId]);
        await queryDB("DELETE FROM chat_link_optout WHERE room_id = ?", [roomId]);
        return res.json({ link_type: null });
      }
      if (type !== "department" && type !== "project") return res.status(400).json({ error: "type must be department or project." });
      if (!(await hasLinkSwitch(req.user))) return res.status(403).json(LINK_DENIED);
      const id = Number(req.body?.id);
      const src = Number.isFinite(id) && id > 0 ? await linkSource(type, id) : null;
      if (!src) return res.status(404).json({ error: `That ${type} was not found.` });
      await queryDB("UPDATE chat_rooms SET link_type = ?, link_id = ? WHERE id = ?", [type, id, roomId]);
      await queryDB("DELETE FROM chat_link_optout WHERE room_id = ?", [roomId]);
      const r = await reconcileLinkedRoom(roomId);
      res.json({ link_type: type, link_id: id, link_name: src.name, ...(r || { added: 0, removed: 0 }) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post("/api/chat/rooms/:id/link-sync", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const rules = await roomRules(queryDB, roomId, req.user);
      if (!rules?.admin || rules.room.type !== "group") return res.status(403).json({ error: "Only an admin of a group can sync it." });
      const r = await reconcileLinkedRoom(roomId);
      if (!r) return res.status(400).json({ error: "This group is not linked to a department or project." });
      res.json(r);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  if (runsBackgroundJobs()) {
    const syncAll = async () => {
      try {
        const rooms: any[] = (await queryDB("SELECT id FROM chat_rooms WHERE link_type IS NOT NULL")) || [];
        for (const r of rooms) await reconcileLinkedRoom(Number(r.id)).catch(() => {});
        // Communities made before their groups' people joined by themselves (29 Dec 2026), and anything missed.
        const communities: any[] = (await queryDB("SELECT id FROM chat_rooms WHERE type = 'community'")) || [];
        for (const c of communities) await syncCommunity(Number(c.id)).catch(() => {});
      } catch {
        // next round
      }
    };
    setTimeout(() => void syncAll(), 90_000).unref?.();
    setInterval(() => void syncAll(), 10 * 60_000).unref?.();
  }

  // Disappearing messages: once their time is up they are removed for good
  // (with the file, when nothing else uses it). One worker does this.
  if (runsBackgroundJobs()) {
    const sweep = async () => {
      try {
        const gone: any[] = (await queryDB(`SELECT id, attachment_path FROM chat_messages WHERE expires_at IS NOT NULL AND expires_at <= NOW() AND deleted_at IS NULL AND room_id NOT IN (${HELD_SQL}) LIMIT 500`)) || [];
        if (!gone.length) return;
        const ids = gone.map((g) => Number(g.id));
        await archiveChatMessages(queryDB, { ids }, "disappeared", null);
        await queryDB(
          `UPDATE chat_messages SET deleted_at = NOW(), content = NULL, attachment_path = NULL, attachment_data = NULL WHERE id IN (${ids.map(() => "?").join(",")})`,
          ids
        );
        for (const g of gone) if (g.attachment_path) await removeChatFileIfUnused(queryDB, g.attachment_path);
      } catch {
        // tried again next round
      }
    };
    // The retention period (Admin Panel -> Chat Data): checked every 6 hours, with the deleted message archive's own period; no message is erased unless a period is set.
    setInterval(() => void runChatRetention(queryDB, null).catch(() => {}), 6 * 3600 * 1000).unref?.();
    setTimeout(() => void runChatRetention(queryDB, null).catch(() => {}), 90 * 1000).unref?.();
    setInterval(() => void sweep(), 5 * 60 * 1000).unref?.();
    // Temp files left by a crash mid-upload.
    setInterval(() => void sweepChatTemp().catch(() => 0), 3600 * 1000).unref?.();
    setTimeout(() => void sweepChatTemp().catch(() => 0), 60 * 1000).unref?.();
    setTimeout(() => void sweep(), 30 * 1000).unref?.();
  }

  app.get("/api/chat/me/about", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const rows: any[] = await queryDB("SELECT chat_about FROM users WHERE id = ?", [req.user.id]);
      res.json({ about: rows[0]?.chat_about || "" });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
  app.put("/api/chat/me/about", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const about = String(req.body?.about ?? "").trim().slice(0, 140);
      await queryDB("UPDATE users SET chat_about = ? WHERE id = ?", [about || null, req.user.id]);
      res.json({ about });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/chat/rooms/:id/profile — what the conversation's info page
  // shows. A direct chat: the other person (name, About, and the same
  // directory-safe work details Employee Directory shows everyone —
  // designation, department, work email / phone, branch), common groups.
  // Any room: its shared photos, files and voice messages (newest 60).
  // A group member's card, from the group's member list (Group info -> tap a
  // member): only to another member of the same group or community, and only
  // with "Chat: message a group member" (a Superadmin always).
  app.get("/api/chat/rooms/:id/members/:userId/profile", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      const userId = Number(req.params.userId);
      const me: any = ((await queryDB("SELECT role, can_message_group_members AS ok FROM users WHERE id = ?", [req.user.id])) || [])[0];
      if (!me || !(me.role === "superadmin" || Number(me.ok))) return res.status(403).json({ error: "You do not have access to this." });
      const room: any = ((await queryDB("SELECT type FROM chat_rooms WHERE id = ?", [roomId])) || [])[0];
      if (!room || room.type === "direct") return res.status(404).json({ error: "Group not found." });
      if (!(await isMember(queryDB, roomId, req.user.id)) || !(await isMember(queryDB, roomId, userId))) return res.status(403).json({ error: "Not a member of this group." });
      res.json(await personCard(queryDB, userId, req.user.id));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/chat/rooms/:id/profile", authenticateToken, requireChat, async (req: any, res) => {
    try {
      const roomId = Number(req.params.id);
      if (!(await isMember(queryDB, roomId, req.user.id))) return res.status(403).json({ error: "Not a member of this room." });
      const room = ((await queryDB(
        "SELECT r.id, r.type, r.title, r.created_at, r.description, r.info_admins_only, r.send_admins_only, r.disappear_seconds, r.invite_code, r.invite_expires_at, r.join_approval, r.link_type, r.link_id, u.name AS created_by_name FROM chat_rooms r LEFT JOIN users u ON u.id = r.created_by WHERE r.id = ?",
        [roomId]
      )) || [])[0];
      if (!room) return res.status(404).json({ error: "Room not found." });
      let person: any = null;
      let commonGroups: any[] = [];
      if (room.type === "direct") {
        const other = ((await queryDB(
          "SELECT u.id FROM chat_room_members m JOIN users u ON u.id = m.user_id WHERE m.room_id = ? AND m.user_id <> ? LIMIT 1",
          [roomId, req.user.id]
        )) || [])[0];
        if (other) ({ person, commonGroups } = await personCard(queryDB, Number(other.id), req.user.id));
      }
      const media: any[] =
        (await queryDB(
          `SELECT cm.id, cm.message_type, cm.attachment_filename, cm.content, cm.created_at, cm.sender_id, u.name AS sender_name, cm.is_forwarded, cm.payload
             FROM chat_messages cm JOIN users u ON u.id = cm.sender_id
            WHERE cm.room_id = ? AND cm.deleted_at IS NULL AND cm.unsent_at IS NULL AND (cm.attachment_path IS NOT NULL OR cm.attachment_data IS NOT NULL)
              AND (cm.expires_at IS NULL OR cm.expires_at > NOW())
              AND NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = ?)
            ORDER BY cm.id DESC LIMIT 60`,
          [roomId, req.user.id]
        )) || [];
      const starredCount = Number(
        (((await queryDB(
          "SELECT COUNT(*) AS n FROM chat_starred_messages s JOIN chat_messages cm ON cm.id = s.message_id WHERE s.user_id = ? AND cm.room_id = ? AND cm.deleted_at IS NULL AND cm.unsent_at IS NULL",
          [req.user.id, roomId]
        ).catch(() => [])) || [])[0] || {}).n || 0
      );
      // Links shared in the chat (the "Links" tab).
      const linkRows: any[] =
        (await queryDB(
          `SELECT cm.id, cm.content, cm.created_at, u.name AS sender_name
             FROM chat_messages cm JOIN users u ON u.id = cm.sender_id
            WHERE cm.room_id = ? AND cm.deleted_at IS NULL AND cm.unsent_at IS NULL AND cm.message_type = 'text'
              AND (cm.expires_at IS NULL OR cm.expires_at > NOW())
              AND (cm.content LIKE '%http://%' OR cm.content LIKE '%https://%' OR cm.content LIKE '%www.%')
              AND NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = ?)
            ORDER BY cm.id DESC LIMIT 60`,
          [roomId, req.user.id]
        ).catch(() => [])) || [];
      const links: any[] = [];
      for (const l of linkRows) {
        for (const url of String(l.content).match(/\b(?:https?:\/\/|www\.)[^\s<>"']+/gi) || []) {
          links.push({ message_id: l.id, url: url.replace(/[).,;!?]+$/, ""), created_at: l.created_at, sender_name: l.sender_name });
        }
      }
      const iAmAdmin = room.type !== "direct" && (req.user.role === "superadmin" || (await isMember(queryDB, roomId, req.user.id))?.role === "admin");
      res.json({
        links,
        room: {
          disappear_seconds: Number(room.disappear_seconds || 0),
          // Only an admin sees (and shares) the invite link.
          invite_code: iAmAdmin ? room.invite_code || null : undefined,
          invite_expires_at: iAmAdmin ? room.invite_expires_at || null : undefined,
          join_approval: iAmAdmin ? !!Number(room.join_approval) : undefined,
          // A linked group shows to everyone where its people come from.
          link_type: room.link_type || null,
          link_name: room.link_type && room.link_id ? (((await queryDB(room.link_type === "department" ? "SELECT name FROM departments WHERE id = ?" : "SELECT project_name AS name FROM projects WHERE id = ?", [room.link_id])) || [])[0] || {}).name || null : null,
          link_id: iAmAdmin ? room.link_id || null : undefined,
          pending_join_requests: iAmAdmin ? Number((((await queryDB(`SELECT COUNT(*) AS n FROM chat_join_requests q WHERE q.room_id = ? AND ${WAITING_SQL}`, [roomId])) || [])[0] || {}).n || 0) : undefined,
          id: room.id,
          type: room.type,
          title: room.title,
          created_at: room.created_at,
          description: room.description || "",
          created_by_name: room.created_by_name || null,
          info_admins_only: !!Number(room.info_admins_only),
          send_admins_only: !!Number(room.send_admins_only)
        },
        person,
        commonGroups,
        media,
        starredCount
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/chat/push-token — register/refresh this device's FCM token
  // (see src/lib/pushNotifications.ts). No-ops usefully even without
  // Firebase configured — the token just sits unused in chat_push_tokens
  // until FIREBASE_SERVICE_ACCOUNT_JSON is set, see notifyNewMessage above.
  app.post("/api/chat/push-token", authenticateToken, async (req: any, res) => {
    try {
      const { token, platform } = req.body || {};
      if (!token || typeof token !== "string") return res.status(400).json({ error: "token is required." });
      // native: the app can draw chat notifications itself (Reply / Mark read). An older app never says so and keeps
      // getting the plain notification. Whether this account gets the rich ones is still its switch, checked per push.
      const native = req.body?.native === true ? 1 : 0;
      await queryDB(
        `INSERT INTO chat_push_tokens (user_id, token, platform, native_chat) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), platform = VALUES(platform), native_chat = VALUES(native_chat)`,
        [req.user.id, token, platform || "android", native]
      );
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // DELETE /api/chat/push-token — called on logout so a shared/reused device
  // stops receiving this account's pushes once signed out.
  app.delete("/api/chat/push-token", authenticateToken, async (req: any, res) => {
    try {
      const { token } = req.body || {};
      if (!token) return res.status(400).json({ error: "token is required." });
      await queryDB("DELETE FROM chat_push_tokens WHERE token = ? AND user_id = ?", [token, req.user.id]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}

// Socket.IO wiring — see the module comment above for the text-over-socket /
// attachment-over-REST split. Called once from server.ts right after the
// shared httpServer is created.
export function setupChatSocket(io: SocketIOServer, deps: ChatSocketDeps) {
  const { queryDB, jwtSecret } = deps;
  // Presence is read from Socket.IO itself (fetchSockets), not a list kept
  // in this process: with several PM2 workers + the Redis adapter it asks
  // every worker, so someone connected to another worker still shows as
  // online; with one process it is the same local answer as before.
  // "online"/"offline" only flips on a user's first connect / last
  // disconnect (several tabs/devices can be connected at once).
  const socketsOfUser = async (userId: number) => {
    try {
      return (await io.in(`user:${userId}`).fetchSockets()).length;
    } catch {
      return 0;
    }
  };

  io.use(async (socket, next) => {
    try {
      const token = (socket.handshake.auth as any)?.token as string | undefined;
      if (!token) return next(new Error("Authentication required"));
      const payload: any = jwt.verify(token, jwtSecret);
      // Same rule as every request (logged out, ended, unused too long).
      if (await checkSession(queryDB, token, payload)) return next(new Error("Session ended"));
      // A new joiner's temporary login has no chat or calls (OnboardingSelfServiceRoutes.ts).
      if (payload?.onb || (await accountOnboarding(queryDB, Number(payload?.id)))) return next(new Error("Not available during onboarding"));
      (socket.data as any).user = payload;
      next();
    } catch {
      next(new Error("Invalid or expired token"));
    }
  });

  io.on("connection", async (socket) => {
    const user = (socket.data as any).user;
    const userId = Number(user.id);
    socket.join(`user:${userId}`);

    if ((await socketsOfUser(userId)) === 1 && !(await privacyOf(queryDB, [userId])).get(userId)?.hideSeen) io.emit("presence_change", { userId, online: true });

    // Auto-join every room this account belongs to so 'receive_message' /
    // 'user_typing' / 'message_read' reach it without a 'join_room' round
    // trip per room on every reconnect.
    // An account without Chat joins no room (this socket still carries its
    // alerts, mail and notices).
    const chatOn = () => canUseChat(queryDB, userId);
    try {
      const rooms = (await chatOn()) ? await queryDB("SELECT room_id FROM chat_room_members WHERE user_id = ?", [userId]) : [];
      for (const r of rooms) socket.join(`room:${r.room_id}`);
    } catch {
      // Best-effort — a room missed here still gets joined the next time
      // GET /api/chat/rooms is called and the UI opens it (join_room below).
    }

    // Whatever was sent while this account was away has now reached it.
    void chatOn().then((on) => (on ? markAllDelivered(io, queryDB, userId) : undefined));

    // Everyone online right now (ChatPanel asks when it opens, since
    // presence_change only reports changes).
    socket.on("presence_list", async (ack?: (ids: number[]) => void) => {
      if (typeof ack !== "function") return;
      if (!(await chatOn())) return ack([]);
      io.fetchSockets()
        .then(async (all) => {
          const ids = Array.from(new Set(all.map((x) => Number((x.data as any)?.user?.id)).filter((id) => id > 0)));
          // Hidden accounts are not listed, and an account that hides its own sees nobody's.
          const priv = await privacyOf(queryDB, [userId, ...ids]);
          if (priv.get(userId)?.hideSeen) return ack([]);
          ack(ids.filter((id) => id === userId || !priv.get(id)?.hideSeen));
        })
        .catch(() => ack([]));
    });

    socket.on("join_room", async (roomId: number) => {
      try {
        if (!(await chatOn())) return;
        const member = await queryDB("SELECT id FROM chat_room_members WHERE room_id = ? AND user_id = ?", [roomId, userId]);
        if (member.length > 0) socket.join(`room:${roomId}`);
      } catch {
        // Ignore — the room simply won't receive this socket's live updates.
      }
    });

    socket.on("typing", async (data: { roomId: number; isTyping: boolean }) => {
      const roomId = Number(data?.roomId);
      // Only into a room this socket joined as a member.
      if (!Number.isFinite(roomId) || !socket.rooms.has(`room:${roomId}`) || !(await chatOn())) return;
      socket.to(`room:${roomId}`).emit("user_typing", { roomId, userId, isTyping: !!data.isTyping });
    });

    // Text-only — see module comment for why image/file always goes via REST.
    socket.on(
      "send_message",
      async (data: { roomId: number; content: string; replyToId?: number | null; clientId?: string; mentionIds?: number[] }, ack?: (res: any) => void) => {
        try {
          const roomId = Number(data?.roomId);
          if (!(await chatOn())) throw new Error("Chatbox is not turned on for your account.");
          const member = await queryDB("SELECT id FROM chat_room_members WHERE room_id = ? AND user_id = ?", [roomId, userId]);
          if (member.length === 0) throw new Error("Not a member of this room.");
          if (!(await roomRules(queryDB, roomId, { id: userId, role: String(user.role || "") }))?.canSend) throw new Error(SEND_ADMINS_ONLY);
          const content = String(data?.content || "").trim();
          if (!content) throw new Error("Empty message.");
          if (content.length > MAX_CHAT_TEXT) throw Object.assign(new Error(TOO_LONG), { code: "TOO_LONG" });
          const wait = chatRateCheck("msg", userId);
          if (wait) throw Object.assign(new Error(TOO_FAST(wait)), { code: "RATE_LIMITED" });
          const message = await insertChatMessage(queryDB, {
            roomId,
            senderId: userId,
            messageType: "text",
            content,
            replyToId: data.replyToId ? Number(data.replyToId) : null,
            clientId: data.clientId,
            mentionIds: data.mentionIds
          });
          if (!message.duplicate) {
            io.to(`room:${roomId}`).emit("receive_message", message);
            void notifyNewMessage(queryDB, message);
            void deliverToOnline(io, queryDB, message);
            void answerIfAway(io, queryDB, message);
          }
          if (ack) ack({ ok: true, message });
        } catch (err: any) {
          if (ack) ack({ ok: false, error: err.message, ...(err.code ? { code: err.code } : {}) });
        }
      }
    );

    socket.on("mark_read", async (data: { roomId: number; messageId: number }) => {
      try {
        const roomId = Number(data?.roomId);
        const messageId = Number(data?.messageId);
        if (!Number.isFinite(roomId) || !Number.isFinite(messageId)) return;
        if (!socket.rooms.has(`room:${roomId}`) || !(await chatOn())) return;
        await upsertRead(queryDB, roomId, userId, messageId);
        await emitRead(io, queryDB, roomId, userId, messageId);
      } catch {
        // Best-effort — a missed read receipt is corrected by the next one.
      }
    });

    socket.on("disconnect", async () => {
      // This socket has already left its rooms here.
      if ((await socketsOfUser(userId)) === 0) {
        await queryDB("UPDATE users SET chat_last_seen = NOW() WHERE id = ?", [userId]).catch(() => {});
        if (!(await privacyOf(queryDB, [userId])).get(userId)?.hideSeen) io.emit("presence_change", { userId, online: false });
      }
    });
  });
}
