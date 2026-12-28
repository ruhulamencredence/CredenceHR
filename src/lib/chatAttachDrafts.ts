/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Files waiting to be sent in a chat are a draft too (9 Dec 2026), like the
// half-written text (chatDrafts.ts): pick files with 📎 / paste / drop, close
// the preview, go back, open another chat or another page, even close the app
// — the files and their captions are still there when you come back to that
// chat ("2 files waiting to send — Open"), and the chat list shows
// "Draft: 📎 2 files". Sending them or Discard clears it.
//
// Kept on this device only, per account and chat: in memory, and in
// IndexedDB (the File itself) so it survives a restart. Nothing goes to the
// server until Send. Drafts older than 7 days are dropped. Where IndexedDB is
// not there (a private window) they last while the app stays open.

import { useSyncExternalStore } from 'react';
import type { AttachDraft } from '../components/chat/ChatAttachPreview';

const DB_NAME = 'chr_chat_attach_drafts_v1';
const STORE = 'drafts';
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;

const mem = new Map<string, AttachDraft[]>();
const counts = new Map<string, number>(); // what the chat list shows, for every chat
const loadedUsers = new Set<number>();
const watchers = new Set<() => void>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
let version = 0;
const bump = () => {
  version += 1;
  watchers.forEach((w) => w());
};
const keyOf = (userId: number, roomId: number) => `${userId}:${roomId}`;

let dbPromise: Promise<IDBDatabase | null> | null = null;
const openDb = (): Promise<IDBDatabase | null> => {
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        if (typeof indexedDB === 'undefined') return resolve(null);
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'key' });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
};
const run = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | null> => {
  const db = await openDb();
  if (!db) return null;
  try {
    return await new Promise<T | null>((resolve) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req ? (req.result as T) : null);
      tx.onerror = () => resolve(null); // storage full / blocked — the in-memory copy still serves this session
      tx.onabort = () => resolve(null);
    });
  } catch {
    return null;
  }
};

type Row = { key: string; userId: number; roomId: number; at: number; items: { key: string; file: File; caption: string; rotation?: number; ops?: any[]; asFile?: boolean; fromBox?: boolean; mentionIds?: number[] }[] };

/** Reads which of this account's chats have files waiting (once per account), for the chat list. */
export async function loadAttachDraftIndex(userId: number) {
  if (loadedUsers.has(userId)) return;
  loadedUsers.add(userId);
  const rows = ((await run<Row[]>('readonly', (s) => s.getAll())) || []).filter((r) => r.userId === userId);
  for (const r of rows) {
    if (Date.now() - Number(r.at || 0) > MAX_AGE_MS || !r.items?.length) {
      void run('readwrite', (s) => void s.delete(r.key));
      continue;
    }
    if (!counts.has(r.key)) counts.set(r.key, r.items.length);
  }
  bump();
}

/** How many files wait in this chat (0 = none). */
export const attachDraftCount = (userId: number, roomId: number): number => counts.get(keyOf(userId, roomId)) || 0;

/** The files waiting in this chat, with their captions (null = none). */
export async function getAttachDrafts(userId: number, roomId: number): Promise<AttachDraft[] | null> {
  const k = keyOf(userId, roomId);
  if (mem.has(k)) return mem.get(k) || null;
  const row = await run<Row | undefined>('readonly', (s) => s.get(k) as IDBRequest<Row | undefined>);
  if (!row || !row.items?.length || Date.now() - Number(row.at || 0) > MAX_AGE_MS) return null;
  const items = row.items.filter((x) => x.file instanceof Blob).map((x) => ({ key: x.key, file: x.file, caption: x.caption || '', rotation: Number(x.rotation) || 0, ops: Array.isArray(x.ops) ? x.ops : [], ...(x.asFile ? { asFile: true } : {}), ...(x.fromBox ? { fromBox: true } : {}), ...(x.mentionIds?.length ? { mentionIds: x.mentionIds } : {}) }));
  if (!mem.has(k)) mem.set(k, items); // a pick made meanwhile wins
  return mem.get(k) || null;
}

/** Keeps (or with null / [] clears) the files waiting in this chat. */
export function saveAttachDrafts(userId: number, roomId: number, drafts: AttachDraft[] | null) {
  const k = keyOf(userId, roomId);
  const list = drafts && drafts.length ? drafts : null;
  const before = counts.get(k) || 0;
  if (list) {
    mem.set(k, list);
    counts.set(k, list.length);
  } else {
    mem.set(k, []);
    counts.delete(k);
  }
  if (before !== (list?.length || 0)) bump();
  // Written a moment later: typing a caption doesn't rewrite the files on every key.
  clearTimeout(timers.get(k));
  timers.set(
    k,
    setTimeout(() => {
      timers.delete(k);
      const cur = mem.get(k);
      if (cur && cur.length) {
        const row: Row = { key: k, userId, roomId, at: Date.now(), items: cur.map((d) => ({ key: d.key, file: d.file, caption: d.caption, rotation: d.rotation || 0, ops: d.ops || [], ...(d.asFile ? { asFile: true } : {}), ...(d.fromBox ? { fromBox: true } : {}), ...(d.mentionIds?.length ? { mentionIds: d.mentionIds } : {}) })) };
        void run('readwrite', (s) => void s.put(row));
      } else void run('readwrite', (s) => void s.delete(k));
    }, list ? 600 : 0)
  );
}

/** Re-renders the caller when a chat's waiting files change (for the chat list). */
export const useAttachDraftsVersion = (): number =>
  useSyncExternalStore(
    (cb) => {
      watchers.add(cb);
      return () => void watchers.delete(cb);
    },
    () => version
  );
