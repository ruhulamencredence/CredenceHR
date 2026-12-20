/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Who is typing in which chat, and who is online. These change many times a
// second in a busy office, so they live outside the chat screen's own state:
// a change wakes only the small parts that show it (the "typing..." line, a
// green dot), never the whole chat screen. A repeat of what is already known
// wakes nothing.

import { useSyncExternalStore } from 'react';

type Watch = () => void;

const typing = new Map<number, Set<number>>();
const typingWatch = new Map<number, Set<Watch>>();
const online = new Set<number>();
const onlineWatch = new Map<number, Set<Watch>>();

const wake = (m: Map<number, Set<Watch>>, k: number) => m.get(k)?.forEach((w) => w());
const sub = (m: Map<number, Set<Watch>>, k: number, w: Watch) => {
  let s = m.get(k);
  if (!s) m.set(k, (s = new Set()));
  s.add(w);
  return () => {
    s!.delete(w);
    if (!s!.size) m.delete(k);
  };
};

export function setTyping(roomId: number, userId: number, on: boolean) {
  const s = typing.get(roomId) || new Set<number>();
  if (s.has(userId) === on) return;
  if (on) s.add(userId);
  else s.delete(userId);
  if (s.size) typing.set(roomId, s);
  else typing.delete(roomId);
  wake(typingWatch, roomId);
}

/** True while anyone (other than you) is typing in this chat. */
export const useRoomTyping = (roomId: number | null | undefined): boolean =>
  useSyncExternalStore(
    (cb) => (roomId == null ? () => {} : sub(typingWatch, roomId, cb)),
    () => roomId != null && (typing.get(roomId)?.size || 0) > 0
  );

export function setOnline(userId: number, on: boolean) {
  if (online.has(userId) === on) return;
  if (on) online.add(userId);
  else online.delete(userId);
  wake(onlineWatch, userId);
}

/** Replace the whole list (the server's answer to "who is online?"). */
export function setOnlineList(ids: number[]) {
  const next = new Set(ids.map(Number));
  for (const id of [...online]) if (!next.has(id)) setOnline(id, false);
  for (const id of next) setOnline(id, true);
}

export const isOnline = (userId: number) => online.has(userId);

export const useIsOnline = (userId: number | null | undefined): boolean =>
  useSyncExternalStore(
    (cb) => (userId == null ? () => {} : sub(onlineWatch, userId, cb)),
    () => userId != null && online.has(userId)
  );
