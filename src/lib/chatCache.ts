/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat opens at once from what was last seen (19 Dec 2026), then refreshes
// from the server behind it:
// - the chat list: kept on this device per account (localStorage) so the list
//   shows straight away on the next start, even before the network answers;
// - an open chat's messages: kept in memory for this session only (the last
//   30 chats, the newest 150 messages each), so going back to a chat shows it
//   without a blank "Loading…". Never written to disk.
// Both are dropped at logout (clearChatCache).
import type { ChatMessage, ChatRoom } from '../types';

const roomsKey = (userId: number) => `credence_chat_rooms_${userId}`;
const MAX_ROOMS_CHATS = 30;
const MAX_MESSAGES = 150;

export function loadCachedRooms(userId: number): ChatRoom[] {
  try {
    const list = JSON.parse(localStorage.getItem(roomsKey(userId)) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
export function saveCachedRooms(userId: number, rooms: ChatRoom[]) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      // A long custom wallpaper value is left out (it comes with the next refresh).
      const slim = rooms.map((r) => (r.wallpaper && String(r.wallpaper).length > 200 ? { ...r, wallpaper: null } : r));
      localStorage.setItem(roomsKey(userId), JSON.stringify(slim));
    } catch {
      // Storage full or blocked — the list simply loads from the server next time.
    }
  }, 400);
}

const messages = new Map<string, ChatMessage[]>();
const msgKey = (userId: number, roomId: number) => `${userId}:${roomId}`;

export function cachedMessages(userId: number, roomId: number): ChatMessage[] | null {
  const k = msgKey(userId, roomId);
  const list = messages.get(k);
  if (!list) return null;
  // Most recently used last (oldest is dropped first).
  messages.delete(k);
  messages.set(k, list);
  return list;
}

export function cacheMessages(userId: number, roomId: number, list: ChatMessage[]) {
  const k = msgKey(userId, roomId);
  messages.delete(k);
  // Messages still waiting to be sent are not kept (the outbox draws them).
  messages.set(k, list.filter((m) => !m._pending).slice(-MAX_MESSAGES));
  while (messages.size > MAX_ROOMS_CHATS) messages.delete(messages.keys().next().value as string);
}

export function forgetCachedMessages(userId: number, roomId: number) {
  messages.delete(msgKey(userId, roomId));
}

export function clearChatCache(userId: number) {
  try {
    localStorage.removeItem(roomsKey(userId));
  } catch {
    // nothing kept
  }
  for (const k of [...messages.keys()]) if (k.startsWith(`${userId}:`)) messages.delete(k);
}
