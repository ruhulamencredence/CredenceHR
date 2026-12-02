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
//     tried again when the connection is back; text also survives closing
//     the app (localStorage); a picked file only survives while the app stays open;
//   - the server says no (not a member, group only admins send, file too big):
//     the message shows "Not sent" with the reason and Retry / Delete.

import { useSyncExternalStore } from 'react';
import { apiUrl } from './api';
import { getChatSocket } from './chatSocket';
import type { ChatMessage } from '../types';

export interface OutboxItem {
  clientId: string;
  localId: number; // negative: never collides with a real message id
  roomId: number;
  kind: 'text' | 'file' | 'rich';
  content?: string;
  replyToId?: number | null;
  replyPreview?: { content: string | null; sender: string | null };
  blob?: Blob;
  messageType?: 'image' | 'file' | 'audio' | 'video';
  filename?: string;
  mimetype?: string;
  state: 'sending' | 'failed';
  error?: string;
  retryable: boolean;
  createdAt: string;
  // A poll / location / contact card: what to send, and the line shown while it waits.
  rich?: { messageType: 'poll' | 'location' | 'contact'; body: Record<string, unknown>; label: string };
  // A file going up: 0-100, and how to stop it (not saved).
  progress?: number;
  abort?: () => void;
}

class ServerSaidNo extends Error {}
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

const storeKey = () => `chr_chat_outbox_v1_${meId}`;
function save() {
  try {
    const texts = items.filter((i) => i.kind === 'text').map(({ clientId, roomId, content, replyToId, replyPreview, createdAt }) => ({ clientId, roomId, content, replyToId, replyPreview, createdAt }));
    if (texts.length) localStorage.setItem(storeKey(), JSON.stringify(texts));
    else localStorage.removeItem(storeKey());
  } catch {
    // private window / storage blocked — the message still sends, it just won't survive a restart
  }
}
function changed() {
  snapshot = [...items];
  save();
  watchers.forEach((w) => w());
}

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().replace(/-/g, '') : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`).slice(0, 36);

// Call when the chat opens: who is sending, and the sign-in to send with.
export function configureOutbox(t: string, userId: number, userName: string) {
  token = t;
  if (meId !== userId) {
    items = [];
    meId = userId;
    try {
      const saved = JSON.parse(localStorage.getItem(storeKey()) || '[]');
      for (const s of Array.isArray(saved) ? saved : []) {
        if (s?.clientId && s?.roomId && s?.content) items.push({ ...s, kind: 'text', localId: -(++counter), state: 'sending', retryable: true });
      }
    } catch {
      // unreadable — start empty
    }
  }
  meName = userName;
  changed();
  void flushOutbox();
}

// The file goes as the request body; XMLHttpRequest (not fetch) because it
// reports how much has gone up, and can be stopped.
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
      if (xhr.status >= 500 || xhr.status === 0 || xhr.status === 429) return reject(new Error(d.error || 'The server did not answer'));
      reject(new ServerSaidNo(d.error || (xhr.status === 413 ? 'Attachment must be 50 MB or less.' : xhr.status === 401 ? 'Sign in again to send.' : 'Could not send.')));
    };
    xhr.send(it.blob);
  });
}

async function viaRest(it: OutboxItem): Promise<ChatMessage> {
  let res: Response;
  if (it.kind !== 'text' && it.kind !== 'rich') {
    // A file: its own errors (refused, too big, too fast, cancelled) reach the caller as they are — before, every
    // failure here was reported as "No connection".
    const qs = new URLSearchParams({ messageType: it.messageType || 'file', filename: it.filename || 'file', mimetype: it.mimetype || 'application/octet-stream', clientId: it.clientId });
    if (it.content) qs.set('caption', it.content);
    if (it.replyToId) qs.set('replyToId', String(it.replyToId));
    return await uploadFile(it, apiUrl(`/api/chat/rooms/${it.roomId}/messages?${qs}`));
  }
  try {
    res = await fetch(apiUrl(`/api/chat/rooms/${it.roomId}/messages`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(
        it.kind === 'rich'
          ? { ...it.rich!.body, messageType: it.rich!.messageType, replyToId: it.replyToId || null, clientId: it.clientId }
          : { content: it.content, messageType: 'text', replyToId: it.replyToId || null, clientId: it.clientId }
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
    sock.emit('send_message', { roomId: it.roomId, content: it.content, replyToId: it.replyToId || null, clientId: it.clientId }, (ack: { ok: boolean; message?: ChatMessage; error?: string; code?: string }) => {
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
  it.progress = it.kind === 'file' ? 0 : undefined;
  changed();
  try {
    const message = it.kind === 'text' ? await viaSocket(it) : await viaRest(it);
    items = items.filter((x) => x.clientId !== it.clientId);
    it.abort = undefined;
    changed();
    sentWatchers.forEach((w) => w(message));
  } catch (e: any) {
    if (e instanceof Cancelled) return; // the person stopped it; it is already gone
    it.state = 'failed';
    it.retryable = !(e instanceof ServerSaidNo);
    it.error = e instanceof ServerSaidNo ? e.message : e?.message || 'No connection';
    changed();
  } finally {
    busy.delete(it.clientId);
  }
}

export function sendText(roomId: number, content: string, replyTo?: ChatMessage | null) {
  const it: OutboxItem = {
    clientId: newId(), localId: -(++counter), roomId, kind: 'text', content, replyToId: replyTo?.id || null,
    replyPreview: replyTo ? { content: replyTo.content, sender: replyTo.sender_name } : undefined,
    state: 'sending', retryable: true, createdAt: new Date().toISOString()
  };
  items = [...items, it];
  void transmit(it);
}

// A poll, a location or a contact card (each has its own switch, checked by the server).
export function sendRich(roomId: number, rich: NonNullable<OutboxItem['rich']>, replyTo?: ChatMessage | null) {
  const it: OutboxItem = {
    clientId: newId(), localId: -(++counter), roomId, kind: 'rich', rich, content: rich.label, replyToId: replyTo?.id || null,
    state: 'sending', retryable: true, createdAt: new Date().toISOString()
  };
  items = [...items, it];
  void transmit(it);
}

export function sendFile(roomId: number, f: { blob: Blob; messageType: 'image' | 'file' | 'audio' | 'video'; filename: string; mimetype: string; caption?: string; replyToId?: number | null }) {
  const { caption, ...rest } = f;
  const it: OutboxItem = {
    clientId: newId(), localId: -(++counter), roomId, kind: 'file', ...rest, content: caption?.trim() || undefined,
    state: 'sending', retryable: true, createdAt: new Date().toISOString()
  };
  items = [...items, it];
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
  changed();
  it?.abort?.();
}
export function discardSend(clientId: string) {
  items = items.filter((x) => x.clientId !== clientId);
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
export function settleByClientId(clientId?: string | null) {
  if (!clientId || !items.some((x) => x.clientId === clientId)) return;
  items = items.filter((x) => x.clientId !== clientId);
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
    message_type: it.kind === 'file' ? 'file' : 'text',
    content: it.content ?? null, attachment_filename: it.filename ?? null, attachment_mimetype: it.mimetype ?? null,
    has_attachment: false, reply_to_id: it.replyToId ?? null,
    reply_to_content: it.replyPreview?.content ?? null, reply_to_sender_name: it.replyPreview?.sender ?? null,
    created_at: it.createdAt, client_id: it.clientId,
    _pending: it.state, _error: it.error, _retryable: it.retryable, _progress: it.progress
  } as any;
}

if (typeof window !== 'undefined') window.addEventListener('online', () => void flushOutbox());
