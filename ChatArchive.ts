/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// The deleted message archive (Admin Panel -> Chat Data -> Deleted messages, Superadmin only).
// When a message is deleted for everyone, edited, disappears, or goes with its deleted group, everyone in
// the chat sees exactly what they saw before — but a copy (text, details, file) is put here first, so a
// later audit can still find it. Copies are erased after chat_policy.archive_days (1 year unless changed;
// 0 = keep none), and never outlive the retention period of messages. "My notes" chats are never copied.
// Reading them: ChatDataRoutes.ts (one chat or one person, with a written reason, logged).

import { removeChatFileIfUnused, saveChatFile } from "./chatFiles";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;
export type ArchiveKind = "deleted" | "edited" | "disappeared" | "group_deleted";
export const ARCHIVE_KINDS: ArchiveKind[] = ["deleted", "edited", "disappeared", "group_deleted"];
export const ARCHIVE_DEFAULT_DAYS = 365;

// Chats frozen by a legal hold: nothing of theirs is erased.
export const HELD_SQL = "SELECT room_id FROM chat_legal_holds WHERE released_at IS NULL";

export async function ensureChatArchiveSchema(dbPool: any): Promise<void> {
  await dbPool.query(`ALTER TABLE chat_policy ADD COLUMN archive_days INT NOT NULL DEFAULT ${ARCHIVE_DEFAULT_DAYS}`).catch((e: any) => {
    if (e?.code !== "ER_DUP_FIELDNAME") throw e;
  });
  // No foreign keys: a copy outlives the message, the group and even the account.
  await dbPool.query(`
    CREATE TABLE IF NOT EXISTS chat_deleted_archive (
      id INT AUTO_INCREMENT PRIMARY KEY,
      group_id INT NOT NULL DEFAULT 1,
      kind VARCHAR(20) NOT NULL,
      message_id INT NOT NULL,
      room_id INT NOT NULL,
      room_type VARCHAR(20) NULL,
      room_title VARCHAR(255) NULL,
      room_members TEXT NULL,
      sender_id INT NOT NULL,
      sender_name VARCHAR(255) NULL,
      sender_code VARCHAR(60) NULL,
      message_type VARCHAR(20) NOT NULL,
      content TEXT NULL,
      payload MEDIUMTEXT NULL,
      attachment_filename VARCHAR(255) NULL,
      attachment_mimetype VARCHAR(150) NULL,
      attachment_path VARCHAR(500) NULL,
      sent_at DATETIME NULL,
      removed_by INT NULL,
      removed_by_name VARCHAR(255) NULL,
      removed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_chat_archive_room (room_id, removed_at),
      KEY idx_chat_archive_sender (sender_id, removed_at),
      KEY idx_chat_archive_time (removed_at),
      KEY idx_chat_archive_path (attachment_path(191))
    ) DEFAULT CHARSET=utf8mb4
  `);
}

async function archiveDays(queryDB: QueryDB): Promise<number> {
  const row: any = ((await queryDB("SELECT archive_days FROM chat_policy WHERE id = 1")) || [])[0];
  return row?.archive_days == null ? ARCHIVE_DEFAULT_DAYS : Number(row.archive_days);
}

// Copies messages before they are wiped. Call it BEFORE the change, and let it throw: a message whose copy
// could not be written is not deleted either. `which`: the messages, or everything still in one group.
export async function archiveChatMessages(
  queryDB: QueryDB,
  which: { ids: number[] } | { roomId: number },
  kind: ArchiveKind,
  actor: { id: number; name: string } | null
): Promise<void> {
  if ("ids" in which && !which.ids.length) return;
  if (!(await archiveDays(queryDB))) return;
  const where = "ids" in which ? `cm.id IN (${which.ids.map(() => "?").join(",")})` : "cm.room_id = ?";
  const params = "ids" in which ? which.ids : [which.roomId];
  const live = `${where} AND cm.unsent_at IS NULL AND cm.deleted_at IS NULL AND cm.message_type <> 'system'`;
  // The ids were checked by the caller; the copy itself must not depend on the company being worked in.
  const rooms: any[] =
    (await queryDB(`/*unscoped*/ SELECT DISTINCT r.id, r.group_id, r.type, r.title FROM chat_messages cm JOIN chat_rooms r ON r.id = cm.room_id WHERE ${live} AND COALESCE(r.is_self, 0) = 0`, params)) || [];
  if (!rooms.length) return;
  // An edit keeps its file on the message; only the old words need a copy. A file still inside the row
  // (from before files had a folder) is written out first, so the copy can point at it.
  if (kind !== "edited") {
    const inRow: any[] =
      (await queryDB(`/*unscoped*/ SELECT cm.id, cm.message_type, cm.attachment_filename, cm.attachment_mimetype, cm.attachment_data FROM chat_messages cm WHERE ${live} AND cm.attachment_path IS NULL AND cm.attachment_data IS NOT NULL`, params)) || [];
    for (const f of inRow) {
      const buf = Buffer.isBuffer(f.attachment_data) ? f.attachment_data : Buffer.from(f.attachment_data);
      const stored = await saveChatFile(buf, f.attachment_mimetype, f.attachment_filename, f.message_type);
      await queryDB("/*unscoped*/ UPDATE chat_messages SET attachment_path = ?, attachment_data = NULL WHERE id = ?", [stored, f.id]);
    }
  }
  for (const r of rooms) {
    const people: any[] = (await queryDB("/*unscoped*/ SELECT u.name FROM chat_room_members m JOIN users u ON u.id = m.user_id WHERE m.room_id = ? ORDER BY m.id LIMIT 200", [r.id])) || [];
    await queryDB(
      `/*unscoped*/ INSERT INTO chat_deleted_archive
         (group_id, kind, message_id, room_id, room_type, room_title, room_members, sender_id, sender_name, sender_code, message_type, content, payload,
          attachment_filename, attachment_mimetype, attachment_path, sent_at, removed_by, removed_by_name, removed_at)
       SELECT ?, ?, cm.id, cm.room_id, ?, ?, ?, cm.sender_id, u.name,
              (SELECT e.employee_id FROM all_employees e WHERE e.user_id = cm.sender_id ORDER BY e.id LIMIT 1),
              cm.message_type, cm.content,
              COALESCE(cm.payload, (SELECT GROUP_CONCAT(o.text ORDER BY o.position SEPARATOR ' / ') FROM chat_poll_options o WHERE o.message_id = cm.id)),
              cm.attachment_filename, cm.attachment_mimetype, ${kind === "edited" ? "NULL" : "cm.attachment_path"}, cm.created_at, ?, ?, NOW()
         FROM chat_messages cm LEFT JOIN users u ON u.id = cm.sender_id
        WHERE ${live} AND cm.room_id = ?`,
      [Number(r.group_id) || 1, kind, r.type, r.title, people.map((p) => p.name).join(", ").slice(0, 4000), actor?.id ?? null, actor?.name ?? null, ...params, r.id]
    );
  }
}

// Which copies are due: older than the archive period, or of a message older than the retention period.
const dueSql = (days: number, retention: number) =>
  `(removed_at <= NOW() - INTERVAL ${Math.trunc(days)} DAY${retention ? ` OR sent_at < NOW() - INTERVAL ${Math.trunc(retention)} DAY` : ""}) AND room_id NOT IN (${HELD_SQL})`;
async function retentionDays(queryDB: QueryDB): Promise<number> {
  return Number((((await queryDB("SELECT retention_days FROM chat_policy WHERE id = 1")) || [])[0] || {}).retention_days || 0);
}

// How many copies a period of `days` would erase now.
export async function archivePreview(queryDB: QueryDB, days: number): Promise<{ copies: number }> {
  const row: any = ((await queryDB(`SELECT COUNT(*) AS n FROM chat_deleted_archive WHERE ${dueSql(days, await retentionDays(queryDB))}`)) || [])[0];
  return { copies: Number(row?.n || 0) };
}

// Erases the copies that are due, with their files (unless a message or another copy still uses one).
export async function sweepChatArchive(queryDB: QueryDB): Promise<number> {
  const due = dueSql(await archiveDays(queryDB), await retentionDays(queryDB));
  let total = 0;
  for (let round = 0; round < 100; round++) {
    const batch: any[] = (await queryDB(`SELECT id, attachment_path FROM chat_deleted_archive WHERE ${due} ORDER BY id LIMIT 500`)) || [];
    if (!batch.length) break;
    await queryDB(`DELETE FROM chat_deleted_archive WHERE id IN (${batch.map(() => "?").join(",")})`, batch.map((b) => Number(b.id)));
    for (const p of new Set(batch.map((b) => b.attachment_path).filter(Boolean))) await removeChatFileIfUnused(queryDB, p);
    total += batch.length;
  }
  return total;
}
