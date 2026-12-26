/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat list -> Select chats: one action on several chats at once, and "Mark all as read". Everything here is the
// account's own view of its chats, as in the menu of a single chat (ChatRoutes.ts /prefs, /mute, /clear); nothing is
// removed for anyone else. Leaving groups and deleting chats are left out on purpose: those stay one at a time.
//
//   POST /api/chat/select   { action, roomIds, for?, listId? }   -> { success, count }
//
// Who has it: users.can_select_chats (Module Access -> Chat: select several chats; off until given; a Superadmin always).

import type { Express } from "express";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;

const MAX_ROOMS = 2000;
const marks = (list: any[]) => list.map(() => "?").join(",");
// What each simple action writes in the account's own row for the chat (chat_room_settings).
const SETS: Record<string, string> = {
  unread: "marked_unread = 1",
  archive: "archived = 1, pinned_at = NULL", // an archived chat isn't pinned …
  unarchive: "archived = 0",
  favorite: "favorite = 1",
  unfavorite: "favorite = 0",
  pin: "pinned_at = COALESCE(pinned_at, NOW()), archived = 0", // … and a pinned one isn't archived
  unpin: "pinned_at = NULL",
};
const ACTIONS = [...Object.keys(SETS), "read", "read_all", "mute", "list_add", "clear"];

export function registerSelectChatsRoutes(
  app: Express,
  deps: {
    authenticateToken: any;
    requireChat: any;
    queryDB: QueryDB;
    muteFor: Record<string, string | null>;
    maxPins: number;
    markRead: (userId: number, roomIds: number[]) => Promise<void>;
    changed: (userId: number) => void;
  }
) {
  const { queryDB, muteFor, maxPins } = deps;
  const allowed = async (req: any, res: any, next: any) => {
    try {
      const r: any = ((await queryDB("SELECT role, can_select_chats FROM users WHERE id = ?", [req.user.id])) || [])[0];
      if (r?.role === "superadmin" || Number(r?.can_select_chats)) return next();
      res.status(403).json({ error: "Selecting several chats is not turned on for your account.", code: "SELECT_CHATS_NOT_ALLOWED" });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  app.post("/api/chat/select", deps.authenticateToken, deps.requireChat, allowed, async (req: any, res) => {
    try {
      const userId = Number(req.user.id);
      const b = req.body || {};
      const action = String(b.action || "");
      if (!ACTIONS.includes(action)) return res.status(400).json({ error: "Unknown action." });
      const asked: number[] = [...new Set<number>((Array.isArray(b.roomIds) ? b.roomIds : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0))];
      if (action !== "read_all" && !asked.length) return res.status(400).json({ error: "Select a chat first." });
      if (asked.length > MAX_ROOMS) return res.status(400).json({ error: `Select up to ${MAX_ROOMS} chats at a time.` });
      // Only chats this account is in; anything else in the request is left out.
      const mine: any[] =
        (await queryDB(
          `SELECT m.room_id, r.is_self FROM chat_room_members m JOIN chat_rooms r ON r.id = m.room_id
            WHERE m.user_id = ?${action === "read_all" ? "" : ` AND m.room_id IN (${marks(asked)})`}`,
          action === "read_all" ? [userId] : [userId, ...asked]
        )) || [];
      // "My notes" has no notifications to mute.
      const ids = mine.filter((r) => action !== "mute" || !Number(r.is_self)).map((r) => Number(r.room_id));
      if (!ids.length) return action === "read_all" || mine.length ? res.json({ success: true, count: 0 }) : res.status(403).json({ error: "You are not in these chats." });

      const set = async (sql: string) => {
        await queryDB(`INSERT IGNORE INTO chat_room_settings (user_id, room_id) VALUES ${ids.map(() => "(?, ?)").join(",")}`, ids.flatMap((id) => [userId, id]));
        await queryDB(`UPDATE chat_room_settings SET ${sql} WHERE user_id = ? AND room_id IN (${marks(ids)})`, [userId, ...ids]);
      };

      if (action === "read" || action === "read_all") {
        await deps.markRead(userId, ids);
        await queryDB(`UPDATE chat_room_settings SET marked_unread = 0 WHERE user_id = ? AND room_id IN (${marks(ids)})`, [userId, ...ids]);
      } else if (action === "mute") {
        const key = String(b.for || "");
        if (!Object.prototype.hasOwnProperty.call(muteFor, key)) return res.status(400).json({ error: "for must be 8h, 1w, always or off." });
        await set(`muted_until = ${muteFor[key] || "NULL"}`);
      } else if (action === "list_add") {
        const listId = Number(b.listId);
        const own: any[] = Number.isInteger(listId) ? await queryDB("SELECT id FROM chat_lists WHERE id = ? AND user_id = ?", [listId, userId]) : [];
        if (!own.length) return res.status(404).json({ error: "List not found." });
        await queryDB(`INSERT IGNORE INTO chat_list_rooms (list_id, room_id) VALUES ${ids.map(() => "(?, ?)").join(",")}`, ids.flatMap((id) => [listId, id]));
      } else if (action === "clear") {
        // For this account only; starred messages are kept. One chat at a time: a chat can hold very many messages.
        for (const id of ids)
          await queryDB(
            `INSERT IGNORE INTO chat_message_hidden (message_id, user_id)
             SELECT cm.id, ? FROM chat_messages cm
              WHERE cm.room_id = ? AND NOT EXISTS (SELECT 1 FROM chat_starred_messages s WHERE s.message_id = cm.id AND s.user_id = ?)`,
            [userId, id, userId]
          );
      } else {
        if (action === "pin") {
          const n: any[] = await queryDB(
            `SELECT COUNT(*) AS n FROM chat_room_settings st JOIN chat_room_members m ON m.room_id = st.room_id AND m.user_id = st.user_id
              WHERE st.user_id = ? AND st.pinned_at IS NOT NULL AND st.room_id NOT IN (${marks(ids)})`,
            [userId, ...ids]
          );
          if (Number(n[0]?.n || 0) + ids.length > maxPins) return res.status(400).json({ error: `You can pin up to ${maxPins} chats.` });
        }
        await set(SETS[action]);
      }
      deps.changed(userId);
      res.json({ success: true, count: ids.length });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}
