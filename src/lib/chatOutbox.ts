/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat sending that does not lose a message. Everything a person sends goes
// in here first and shows in the chat at once with a clock; it then moves to
// the server and the clock becomes the usual tick.
//
//   - every message carries an id made on the phone (clientId); the server
//     keeps it, so a retry of a message that had really gone (the answer got
//     lost) is recognised and never posted twice;
//   - no connection / no answer in 10 s: the message stays "sending" and is
//     tried again when the connection is back. Everything waiting — text, a picked
//     file or photo (the file itself), a poll, a location, a contact — is kept on the
//     phone (IndexedDB) and goes when the app is opened again, even before Chat is
//     opened; because every message has its clientId, one that had really gone before
//     the app closed is never posted twice. Anything older than 7 days is dropped.
//   - the server says no (not a member, group only admins send, file too big):
//     the message shows "Not sent" with the reason and Retry / Delete.

import { useSyncExternalStore } from 'react';
import { apiUrl } from './api';
import { getChatSocket } from './chatSocket';
import type { ChatMessage } from '../types';
import { quoteOfMessage } from './chatQuote';
import type { VideoThumb } from './videoThumb';
import { smallPictureNow, smallPictureOf, type SmallPicture } from './imageCompress';

export interface OutboxItem {
  clientId: string;
  localId: number; // negative: never collides with a real message id
  roomId: number;
  kind: 'text' | 'file' | 'rich';
  content?: string;
  replyToId?: number | null;
  // Members picked from the @ list (ids) — the server keeps them so a shared name does not ping the wrong person.
  mentionIds?: number[];
  replyPreview?: { content: string | null; sender: string | null; senderId?: number; type?: string | null; thumb?: boolean; roomId?: number | null; roomTitle?: string | null };
  blob?: Blob;
  messageType?: 'image' | 'file' | 'audio' | 'video';
  filename?: string;
  mimetype?: string;
  // Files sent at once: one id for all of them (lib/chatPhotoBatch.ts).
  batch?: string;
  // Shared from another app on the phone (lib/shareIn.ts): the server checks that switch.
  shared?: boolean;
  state: 'sending' | 'failed';
  error?: string;
  retryable: boolean;
  createdAt: string;
  // A poll / location / contact card / sticker: what to send, and the line shown while it waits.
  rich?: { messageType: 'poll' | 'location' | 'contact' | 'sticker'; body: Record<string, unknown>; label: string };
  // A file going up: 0-100 (not set while it waits its turn), and how to stop it (not saved).
  progress?: number;
  abort?: () => void;
}

class ServerSaidNo extends Error {}
// "You are sending too fast": the file goes by itself when the wait is over.
class TooFast extends Error {
  constructor(message: string, readonly seconds: number) {
    super(message);
  }
}
class Cancelled extends Error {}

let items: OutboxItem[] = [];
let snapshot: OutboxItem[] = [];
let token = '';
let meId = 0;
let meName = '';
let counter = 0;
const watchers = new Set<() => void>();
const sentWatchers = new Set<(m: ChatMessage) => void>();
const busy = new Set<string>();

// ---- Kept on the phone ----------------------------------------------------
// IndexedDB holds the whole item (a picked file as the Blob itself). Where IndexedDB is not there (a private window),
// text and rich items fall back to localStorage — a file then lives only while the app stays open, as before.
const DB_NAME = 'chr_chat_outbox_v2';
const STORE = 'items';
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const legacyKey = () => `chr_chat_outbox_v1_${meId}`;
const fallbackKey = () => `chr_chat_outbox_v2_${meId}`;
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
const keyOf = (clientId: string) => `${meId}:${clientId}`;
// What is written: everything that is needed to send it again, nothing that only lives while it is going.
const plain = (it: OutboxItem) => ({
  clientId: it.clientId, roomId: it.roomId, kind: it.kind, content: it.content, replyToId: it.replyToId, mentionIds: it.mentionIds, replyPreview: it.replyPreview,
  blob: it.blob, messageType: it.messageType, filename: it.filename, mimetype: it.mimetype, shared: it.shared, batch: it.batch, rich: it.rich, createdAt: it.createdAt
});
async function persist(it: OutboxItem) {
  const db = await openDb();
  if (db) {
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put({ key: keyOf(it.clientId), userId: meId, ...plain(it) });
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve(); // storage full / blocked — it still sends, it just won't survive a restart
        tx.onabort = () => resolve();
      });
    } catch {
      // ignore
    }
    return;
  }
  saveFallback();
}
async function unpersist(clientId: string) {
  const db = await openDb();
  if (db) {
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).delete(keyOf(clientId));
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      });
    } catch {
      // ignore
    }
    return;
  }
  saveFallback();
}
function saveFallback() {
  try {
    const keep = items.filter((i) => i.kind !== 'file').map(plain);
    if (keep.length) localStorage.setItem(fallbackKey(), JSON.stringify(keep));
    else localStorage.removeItem(fallbackKey());
  } catch {
    // private window / storage blocked — the message still sends, it just won't survive a restart
  }
}
async function loadSaved(): Promise<any[]> {
  const out: any[] = [];
  const db = await openDb();
  if (db) {
    try {
      const rows: any[] = await new Promise((resolve) => {
        const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => resolve([]);
      });
      out.push(...rows.filter((r) => r.userId === meId));
    } catch {
      // unreadable
    }
  }
  for (const k of [legacyKey(), fallbackKey()]) {
    try {
      const saved = JSON.parse(localStorage.getItem(k) || '[]');
      if (Array.isArray(saved)) out.push(...saved.map((x) => ({ kind: 'text', ...x })));
    } catch {
      // unreadable
    }
  }
  return out;
}
let restoredFor = 0;
async function restore() {
  const forUser = meId;
  const saved = await loadSaved();
  if (forUser !== meId) return; // another account signed in meanwhile
  const now = Date.now();
  for (const s of saved) {
    if (!s?.clientId || !s?.roomId || items.some((x) => x.clientId === s.clientId)) continue;
    const age = now - new Date(s.createdAt || 0).getTime();
    if (!(age < MAX_AGE_MS)) {
      void unpersist(s.clientId);
      continue;
    }
    const usable = s.kind === 'file' ? s.blob instanceof Blob : s.kind === 'rich' ? !!s.rich : !!s.content;
    if (!usable) continue;
    items.push({ ...s, localId: -(++counter), state: 'sending', retryable: true, progress: undefined } as OutboxItem);
    void persist(items[items.length - 1]); // moves an old localStorage entry into IndexedDB
  }
  // The old localStorage copies are in IndexedDB now.
  try {
    localStorage.removeItem(legacyKey());
    if (await openDb()) localStorage.removeItem(fallbackKey());
  } catch {
    // ignore
  }
  restoredFor = forUser;
  changed();
  void flushOutbox();
}
// The line above the message box: how many of the files sent to a chat together have gone. "done" and "preparing"
// (photos still being made smaller) are counted per chat until nothing is left to send there.
const doneIn = new Map<number, number>();
const preparingIn = new Map<number, number>();
const goingUp = (roomId: number) => items.filter((i) => i.roomId === roomId && i.kind === 'file' && i.state === 'sending');
export function addPreparing(roomId: number, n: number) {
  const left = Math.max(0, (preparingIn.get(roomId) || 0) + n);
  if (left) preparingIn.set(roomId, left);
  else preparingIn.delete(roomId);
  changed();
}
export interface UploadSummary {
  done: number;
  total: number;
  percent: number;
  // When the next file may go (the server's files-a-minute limit), 0 = one is going now.
  waitUntil: number;
}
export function uploadSummary(roomId: number): UploadSummary | null {
  const left = goingUp(roomId);
  const preparing = preparingIn.get(roomId) || 0;
  if (!left.length && !preparing) return null;
  const done = doneIn.get(roomId) || 0;
  const total = done + left.length + preparing;
  const part = left.reduce((sum, i) => sum + (i.progress || 0) / 100, 0);
  return { done, total, percent: Math.min(99, Math.floor(((done + part) / total) * 100)), waitUntil: left.some((i) => uploading.has(i)) ? 0 : uploadWaitUntil };
}
const countDone = (it: OutboxItem) => {
  if (it.kind === 'file') doneIn.set(it.roomId, (doneIn.get(it.roomId) || 0) + 1);
};
function changed() {
  for (const roomId of [...doneIn.keys()]) if (!preparingIn.has(roomId) && !goingUp(roomId).length) doneIn.delete(roomId);
  snapshot = [...items];
  watchers.forEach((w) => w());
}

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().replace(/-/g, '') : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`).slice(0, 36);

// Call when the chat opens: who is sending, and the sign-in to send with.
export function configureOutbox(t: string, userId: number, userName: string) {
  token = t;
  if (meId !== userId) {
    items = [];
    doneIn.clear();
    preparingIn.clear();
    meId = userId;
    restoredFor = 0;
  }
  meName = userName;
  changed();
  if (restoredFor !== userId) void restore();
  else void flushOutbox();
}

// The file goes as the request body; XMLHttpRequest (not fetch) because it
// reports how much has gone up, and can be stopped.
// The server takes 15 files a minute from one account (CHAT_UPLOAD_PER_MIN in
// ChatRoutes.ts). Many files at once (30 photos, or a few shared to 5 chats)
// wait their turn here, a few at a time, instead of being refused.
const UPLOADS_AT_ONCE = 3;
const UPLOADS_PER_MIN = 14;
// Files sent to a chat together arrive in the order they were picked: the next
// one starts when the one before it is there. Something sent later (a voice
// message after a long video) does not wait for it.
const SENT_TOGETHER_MS = 10_000;
const uploading = new Set<OutboxItem>();
let uploadStarts: number[] = [];
let uploadHoldUntil = 0;
let uploadWaitUntil = 0;
interface UploadTurn {
  it: OutboxItem;
  go: () => void;
  drop: () => void;
}
let uploadQueue: UploadTurn[] = [];
let uploadTimer: ReturnType<typeof setTimeout> | null = null;
const together = (a: OutboxItem, b: OutboxItem) => a.roomId === b.roomId && Math.abs(Date.parse(a.createdAt) - Date.parse(b.createdAt)) < SENT_TOGETHER_MS;
function nextUploads() {
  if (uploadTimer) clearTimeout(uploadTimer);
  uploadTimer = null;
  uploadWaitUntil = 0;
  // Taken away meanwhile (another account signed in).
  uploadQueue.filter((t) => !items.includes(t.it)).forEach((t) => t.drop());
  uploadQueue = uploadQueue.filter((t) => items.includes(t.it));
  while (uploading.size < UPLOADS_AT_ONCE) {
    const turn = uploadQueue.find((t) => ![...uploading].some((u) => together(u, t.it)));
    if (!turn) return;
    const now = Date.now();
    uploadStarts = uploadStarts.filter((t) => now - t < 60_000);
    const wait = Math.max(uploadHoldUntil - now, uploadStarts.length >= UPLOADS_PER_MIN ? uploadStarts[0] + 60_000 - now : 0);
    if (wait > 0) {
      uploadTimer = setTimeout(nextUploads, wait + 50);
      uploadWaitUntil = now + wait;
      changed();
      return;
    }
    uploading.add(turn.it);
    uploadStarts.push(now);
    uploadQueue = uploadQueue.filter((t) => t !== turn);
    turn.go();
  }
}
async function uploadInTurn(it: OutboxItem, url: string): Promise<ChatMessage> {
  await new Promise<void>((go, no) => {
    const mine: UploadTurn = { it, go, drop: () => no(new Cancelled()) };
    uploadQueue.push(mine);
    it.abort = () => {
      uploadQueue = uploadQueue.filter((t) => t !== mine);
      no(new Cancelled());
    };
    nextUploads();
  });
  it.progress = 0;
  changed();
  try {
    return await uploadFile(it, url);
  } catch (e) {
    if (e instanceof TooFast) uploadHoldUntil = Date.now() + e.seconds * 1000;
    throw e;
  } finally {
    uploading.delete(it);
    nextUploads();
  }
}
function uploadFile(it: OutboxItem, url: string): Promise<ChatMessage> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    it.abort = () => xhr.abort();
    xhr.open('POST', url);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      const pct = Math.min(99, Math.floor((e.loaded / e.total) * 100));
      if (pct !== it.progress) {
        it.progress = pct;
        changed();
      }
    };
    xhr.onerror = () => reject(new Error('No connection'));
    xhr.ontimeout = () => reject(new Error('No connection'));
    xhr.onabort = () => reject(new Cancelled());
    xhr.onload = () => {
      let d: any = {};
      try {
        d = JSON.parse(xhr.responseText || '{}');
      } catch {
        // not JSON
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(d);
      if (xhr.status === 429) return reject(new TooFast(d.error || 'Sending too fast.', Math.min(60, Math.max(1, Number(/(\d+) second/.exec(d.error || '')?.[1]) || 10))));
      if (xhr.status >= 500 || xhr.status === 0) return reject(new Error(d.error || 'The server did not answer'));
      reject(new ServerSaidNo(d.error || (xhr.status === 413 ? 'Attachment must be 50 MB or less.' : xhr.status === 401 ? 'Sign in again to send.' : 'Could not send.')));
    };
    xhr.send(it.blob);
  });
}

async function sendPdfThumb(messageId: number, pdf: Blob) {
  try {
    const { makePdfThumb } = await import('./pdfThumb');
    const t = await makePdfThumb(pdf);
    if (!t) return;
    const r = await fetch(apiUrl(`/api/chat/messages/${messageId}/thumb?pages=${t.pages}&bytes=${pdf.size}`), { method: 'POST', headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${token}` }, body: t.jpeg });
    if (r.ok) pdfThumbWatchers.forEach((w) => w(messageId, t.pages, pdf.size));
  } catch {
    // no first page — the bubble shows the file card without it
  }
}
// Told when a PDF's first page has been stored, so the sender's own bubble can show it at once.
const pdfThumbWatchers = new Set<(messageId: number, pages: number, bytes: number) => void>();
export function onPdfThumb(w: (messageId: number, pages: number, bytes: number) => void): () => void {
  pdfThumbWatchers.add(w);
  return () => pdfThumbWatchers.delete(w);
}

// A video: one frame of it, its length and size, for the bubble. The sender's own bubble shows the frame at once
// (sentVideos), the others when the server has it ('message_thumb').
const sentVideos = new Map<number, VideoThumb>();
export const sentVideoThumb = (messageId: number): VideoThumb | null => sentVideos.get(messageId) || null;
export async function sendVideoThumb(messageId: number, video: Blob) {
  try {
    const { videoThumb } = await import('./videoThumb');
    const t = await videoThumb(video);
    if (!t) return;
    sentVideos.set(messageId, t);
    await fetch(apiUrl(`/api/chat/messages/${messageId}/thumb?seconds=${Math.round(t.seconds || 0)}&bytes=${video.size}`), { method: 'POST', headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${token}` }, body: t.jpeg });
  } catch {
    // no frame — the bubble shows its plain card
  }
}

// A photo just sent from here: its bubble shows the picture this phone has, and does not ask the server for it back
// (it was a grey box for a moment after every photo, until 31 Dec 2026).
const sentPhotos = new Map<number, { now?: SmallPicture; later: Promise<SmallPicture | null> }>();
export const sentPhoto = (messageId: number) => sentPhotos.get(messageId);
function keepPhoto(it: OutboxItem, messageId?: number) {
  if (!messageId || it.kind !== 'file' || it.messageType !== 'image' || !it.blob || sentPhotos.has(messageId)) return;
  const mine: { now?: SmallPicture; later: Promise<SmallPicture | null> } = { now: smallPictureNow(it.blob), later: smallPictureOf(it.blob).catch(() => null) };
  sentPhotos.set(messageId, mine);
  void mine.later.then((p) => (mine.now = p || undefined));
}

async function sendThumb(messageId: number, photo: Blob, asFile = false) {
  try {
    const { chatThumbOf } = await import('./imageCompress');
    const t = await chatThumbOf(photo);
    if (!t) return;
    await fetch(apiUrl(`/api/chat/messages/${messageId}/thumb${asFile ? `?bytes=${photo.size}` : ''}`), { method: 'POST', headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${token}` }, body: t });
  } catch {
    // no small copy — the bubble shows the full photo
  }
}

async function viaRest(it: OutboxItem): Promise<ChatMessage> {
  let res: Response;
  if (it.kind !== 'text' && it.kind !== 'rich') {
    // A file: its own errors (refused, too big, too fast, cancelled) reach the caller as they are — before, every
    // failure here was reported as "No connection".
    const qs = new URLSearchParams({ messageType: it.messageType || 'file', filename: it.filename || 'file', mimetype: it.mimetype || 'application/octet-stream', clientId: it.clientId });
    if (it.content) qs.set('caption', it.content);
    if (it.replyToId) qs.set('replyToId', String(it.replyToId));
    if (it.batch) qs.set('batch', it.batch);
    if (it.shared) qs.set('via', 'share');
    if (it.content && it.mentionIds?.length) qs.set('mentionIds', it.mentionIds.join(','));
    return await uploadInTurn(it, apiUrl(`/api/chat/rooms/${it.roomId}/messages?${qs}`));
  }
  try {
    res = await fetch(apiUrl(`/api/chat/rooms/${it.roomId}/messages`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(
        it.kind === 'rich'
          ? { ...it.rich!.body, messageType: it.rich!.messageType, replyToId: it.replyToId || null, clientId: it.clientId }
          : { content: it.content, messageType: 'text', replyToId: it.replyToId || null, clientId: it.clientId, ...(it.mentionIds?.length ? { mentionIds: it.mentionIds } : {}) }
      )
    });
  } catch {
    throw new Error('No connection');
  }
  if (res.ok) return res.json();
  const d = await res.json().catch(() => ({}));
  // Too fast (429) is not a refusal of the message: it can be sent again in a few seconds (tap to retry).
  if (res.status >= 500 || res.status === 0 || res.status === 429) throw new Error(d.error || 'The server did not answer');
  throw new ServerSaidNo(d.error || (res.status === 413 ? 'Attachment must be 50 MB or less.' : res.status === 401 ? 'Sign in again to send.' : 'Could not send.'));
}

function viaSocket(it: OutboxItem): Promise<ChatMessage> {
  return new Promise((resolve, reject) => {
    const sock = getChatSocket();
    if (!sock?.connected) return viaRest(it).then(resolve, reject);
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error('No answer'));
    }, 10000);
    sock.emit('send_message', { roomId: it.roomId, content: it.content, replyToId: it.replyToId || null, clientId: it.clientId, ...(it.mentionIds?.length ? { mentionIds: it.mentionIds } : {}) }, (ack: { ok: boolean; message?: ChatMessage; error?: string; code?: string }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (ack?.ok && ack.message) resolve(ack.message);
      else if (ack?.code === 'RATE_LIMITED') reject(new Error(ack.error || 'Sending too fast.'));
      else reject(new ServerSaidNo(ack?.error || 'Could not send.'));
    });
  });
}

async function transmit(it: OutboxItem) {
  if (busy.has(it.clientId)) return;
  busy.add(it.clientId);
  it.state = 'sending';
  it.error = undefined;
  it.progress = undefined; // a file gets its 0% when its turn comes (uploadInTurn)
  changed();
  try {
    const message = it.kind === 'text' ? await viaSocket(it) : await viaRest(it);
    keepPhoto(it, message?.id);
    if (items.includes(it)) countDone(it);
    items = items.filter((x) => x.clientId !== it.clientId);
    it.abort = undefined;
    void unpersist(it.clientId);
    changed();
    sentWatchers.forEach((w) => w(message));
    // A photo: send its small copy for the bubbles (best effort — without it the full photo is shown).
    if (it.kind === 'file' && it.messageType === 'image' && it.blob && message?.id) void sendThumb(message.id, it.blob);
    // A photo sent as a document: the original goes as it is, with a small copy for its card.
    if (it.kind === 'file' && it.messageType === 'file' && it.blob && message?.id && it.blob.type.startsWith('image/')) void sendThumb(message.id, it.blob, true);
    if (it.kind === 'file' && it.messageType === 'video' && it.blob && message?.id) void sendVideoThumb(message.id, it.blob);
    // A PDF: its first page and page count, for the bubble's card (best effort).
    if (it.kind === 'file' && it.messageType === 'file' && it.blob && message?.id && (it.mimetype === 'application/pdf' || /\.pdf$/i.test(it.filename || ''))) void sendPdfThumb(message.id, it.blob);
  } catch (e: any) {
    if (e instanceof Cancelled) return; // the person stopped it; it is already gone
    if (e instanceof TooFast) {
      // Still "sending": back in the queue, which holds until the wait is over.
      setTimeout(() => {
        if (items.includes(it)) void transmit(it);
      }, 0);
      return;
    }
    it.retryable = !(e instanceof ServerSaidNo);
    if (it.retryable && typeof navigator !== 'undefined' && navigator.onLine === false) {
      // The phone is offline: it keeps its clock and goes when the connection is back (flushOutbox).
      it.progress = undefined;
      changed();
      return;
    }
    it.state = 'failed';
    it.error = e instanceof ServerSaidNo ? e.message : e?.message || 'No connection';
    changed();
  } finally {
    busy.delete(it.clientId);
  }
}

// The quote a waiting reply shows: the same words and picture as once it is sent.
const previewOf = (m?: ChatMessage | null): OutboxItem['replyPreview'] => {
  if (!m) return undefined;
  const q = quoteOfMessage(m);
  return { content: q.text, type: q.type, thumb: q.thumb, sender: m.sender_name, senderId: m.sender_id, roomId: m.private_from?.id ?? null, roomTitle: m.private_from?.title ?? null };
};

export function sendText(roomId: number, content: string, replyTo?: ChatMessage | null, mentionIds?: number[]) {
  const it: OutboxItem = {
    clientId: newId(), localId: -(++counter), roomId, kind: 'text', content, replyToId: replyTo?.id || null, ...(mentionIds?.length ? { mentionIds } : {}),
    replyPreview: previewOf(replyTo),
    state: 'sending', retryable: true, createdAt: new Date().toISOString()
  };
  items = [...items, it];
  void persist(it);
  void transmit(it);
}

// A poll, a location or a contact card (each has its own switch, checked by the server).
export function sendRich(roomId: number, rich: NonNullable<OutboxItem['rich']>, replyTo?: ChatMessage | null) {
  const it: OutboxItem = {
    clientId: newId(), localId: -(++counter), roomId, kind: 'rich', rich, content: rich.label, replyToId: replyTo?.id || null, replyPreview: previewOf(replyTo),
    state: 'sending', retryable: true, createdAt: new Date().toISOString()
  };
  items = [...items, it];
  void persist(it);
  void transmit(it);
}

/** One id for several files sent at once; nothing for a single file. */
export const newBatch = (files: number): string | undefined => (files > 1 ? newId() : undefined);
export function sendFile(roomId: number, f: { blob: Blob; messageType: 'image' | 'file' | 'audio' | 'video'; filename: string; mimetype: string; caption?: string; replyToId?: number | null; replyTo?: ChatMessage | null; mentionIds?: number[]; shared?: boolean; batch?: string }) {
  const { caption, mentionIds, replyTo, ...rest } = f;
  const it: OutboxItem = {
    clientId: newId(), localId: -(++counter), roomId, kind: 'file', ...rest, replyPreview: previewOf(replyTo), content: caption?.trim() || undefined,
    ...(caption?.trim() && mentionIds?.length ? { mentionIds } : {}),
    state: 'sending', retryable: true, createdAt: new Date().toISOString()
  };
  items = [...items, it];
  void persist(it);
  void transmit(it);
}

export function retrySend(clientId: string) {
  const it = items.find((x) => x.clientId === clientId);
  if (it) void transmit(it);
}
// Stops a file that is still going up and takes it away.
export function cancelSend(clientId: string) {
  const it = items.find((x) => x.clientId === clientId);
  items = items.filter((x) => x.clientId !== clientId);
  void unpersist(clientId);
  changed();
  it?.abort?.();
}
export function discardSend(clientId: string) {
  items = items.filter((x) => x.clientId !== clientId);
  void unpersist(clientId);
  changed();
}
// The connection is back: everything that was waiting goes, oldest first.
export async function flushOutbox() {
  if (!token) return;
  for (const it of [...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (it.retryable && !busy.has(it.clientId)) await transmit(it);
  }
}
export function onSent(fn: (m: ChatMessage) => void) {
  sentWatchers.add(fn);
  return () => void sentWatchers.delete(fn);
}
// The message came back over the socket before the answer did.
export function settleByClientId(clientId?: string | null, messageId?: number) {
  const it = clientId ? items.find((x) => x.clientId === clientId) : undefined;
  if (!clientId || !it) return;
  keepPhoto(it, messageId);
  countDone(it);
  items = items.filter((x) => x.clientId !== clientId);
  void unpersist(clientId);
  changed();
}

const subscribe = (cb: () => void) => {
  watchers.add(cb);
  return () => void watchers.delete(cb);
};
export const useOutbox = (): OutboxItem[] => useSyncExternalStore(subscribe, () => snapshot);

// What the chat draws for a waiting message.
export function outboxAsMessage(it: OutboxItem): ChatMessage & { _pending: 'sending' | 'failed'; _error?: string; _retryable: boolean } {
  return {
    id: it.localId, room_id: it.roomId, sender_id: meId, sender_name: meName,
    // A sticker shows as itself while it goes; a poll, location or contact as its line of words.
    message_type: it.kind === 'file' ? 'file' : it.rich?.messageType === 'sticker' ? 'sticker' : 'text',
    payload: it.rich?.messageType === 'sticker' ? JSON.stringify(it.rich.body) : null,
    content: it.content ?? null, attachment_filename: it.filename ?? null, attachment_mimetype: it.mimetype ?? null,
    file_bytes: it.blob?.size ?? null, has_attachment: false, reply_to_id: it.replyToId ?? null,
    reply_to_content: it.replyPreview?.content ?? null, reply_to_sender_name: it.replyPreview?.sender ?? null,
    reply_to_sender_id: it.replyPreview?.senderId ?? null, reply_to_type: it.replyPreview?.type ?? null, reply_to_thumb: !!it.replyPreview?.thumb,
    reply_room_id: it.replyPreview?.roomId ?? null, reply_room_title: it.replyPreview?.roomTitle ?? null,
    created_at: it.createdAt, client_id: it.clientId,
    _pending: it.state, _error: it.error, _retryable: it.retryable, _progress: it.progress,
    _video: it.messageType === 'video' ? it.blob : undefined, _photo: it.messageType === 'image' ? it.blob : undefined
  } as any;
}

if (typeof window !== 'undefined') window.addEventListener('online', () => void flushOutbox());
