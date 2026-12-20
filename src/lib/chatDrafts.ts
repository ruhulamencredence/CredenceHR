/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// A half-written message is kept per chat (like WhatsApp): leave the chat, open
// another, close the app — the text is still in that chat's box when you come
// back, and the chat list shows "Draft: …" on it. It is cleared when sent or
// emptied. Kept on this device only (localStorage, per account); nothing goes
// to the server until it is sent.

import { useEffect, useReducer } from 'react';

const MAX = 4000;
const cache = new Map<string, string>();
const watchers = new Set<(k: string) => void>();

const key = (userId: number, roomId: number) => `chr_chat_draft_${userId}_${roomId}`;

export function getDraft(userId: number, roomId: number): string {
  const k = key(userId, roomId);
  if (cache.has(k)) return cache.get(k) || '';
  let v = '';
  try {
    v = localStorage.getItem(k) || '';
  } catch {
    // storage blocked — drafts live only until the page closes
  }
  cache.set(k, v);
  return v;
}

export function setDraft(userId: number, roomId: number, text: string) {
  const k = key(userId, roomId);
  const v = text.trim() ? text.slice(0, MAX) : '';
  if ((cache.get(k) ?? getDraft(userId, roomId)) === v) return;
  cache.set(k, v);
  try {
    if (v) localStorage.setItem(k, v);
    else localStorage.removeItem(k);
  } catch {
    // storage full / blocked — the in-memory copy still serves this session
  }
  watchers.forEach((w) => w(k));
}

/**
 * Re-renders the caller when a draft changes (for the chat list's "Draft: …"),
 * except the open chat's own draft: the list does not show that one, and it
 * changes on every key you type.
 */
export function useDraftsChanged(userId: number, openRoomId: number | null) {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    const skip = openRoomId != null ? key(userId, openRoomId) : null;
    const w = (k: string) => {
      if (k !== skip) bump();
    };
    watchers.add(w);
    return () => void watchers.delete(w);
  }, [userId, openRoomId]);
}
