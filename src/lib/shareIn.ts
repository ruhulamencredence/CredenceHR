/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Share from the phone into Credence Chat: "Credence Chat" in Android's own
// Share list (ShareToChat.java -> ShareInbox.java -> ShareInPlugin.java). What
// was shared waits here until it is sent or cancelled — also through a sign-in
// — and components/chat/ShareToChat.tsx asks who it is for.
//
// Module Access -> "Chat: share from phone" (users.can_share_to_chat): off =
// the entry is not in the Share list at all, and the server refuses such files
// (ChatRoutes.ts, ?via=share). Nothing here runs on the web, on iPhone, or in
// an APK without the plugin.

import { useSyncExternalStore } from 'react';
import { Capacitor, registerPlugin } from '@capacitor/core';

interface NativeFile {
  name: string;
  mime: string;
  size: number;
  problem?: 'big' | 'unreadable';
}
interface NativeShare {
  id: string;
  ready: boolean;
  text: string;
  total: number;
  files: NativeFile[];
}
interface ShareInNative {
  setEnabled(o: { enabled: boolean }): Promise<void>;
  get(): Promise<{ share?: NativeShare }>;
  read(o: { id: string; index: number; offset: number }): Promise<{ data: string; bytes: number }>;
  clear(o: { id: string }): Promise<void>;
  addListener(event: 'share', fn: () => void): Promise<{ remove: () => Promise<void> }>;
}

export interface SharedIn {
  id: string;
  /** false while the files are still being fetched from the other app. */
  ready: boolean;
  text: string;
  /** How many files were shared (more than 30 are not all taken). */
  total: number;
  files: File[];
  /** Files over 50 MB, left out. */
  tooBig: { name: string; mime: string; size: number }[];
  /** Files the other app would not let us read, left out. */
  unreadable: number;
}

const ShareIn = registerPlugin<ShareInNative>('ShareIn');
const available = (): boolean => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('ShareIn');

let current: SharedIn | null = null;
const watchers = new Set<() => void>();
const set = (s: SharedIn | null) => {
  current = s;
  watchers.forEach((w) => w());
};

const PIECE_WAIT_MS = 30000;
async function readFile(id: string, index: number, f: NativeFile): Promise<File> {
  const parts: Blob[] = [];
  let at = 0;
  while (at < f.size) {
    const p = await Promise.race([
      ShareIn.read({ id, index, offset: at }),
      new Promise<never>((_, no) => setTimeout(() => no(new Error('No answer')), PIECE_WAIT_MS))
    ]);
    if (!p.bytes) break;
    const bin = atob(p.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    parts.push(new Blob([bytes]));
    at += p.bytes;
  }
  if (at !== f.size) throw new Error('The file is not complete');
  return new File(parts, f.name, { type: f.mime, lastModified: Date.now() });
}

// Shares whose files are already being read (the event comes more than once).
let reading = '';
// Sent or cancelled already: a late answer about it brings nothing back.
let finished = '';
async function refresh() {
  const n = (await ShareIn.get().catch((): { share?: NativeShare } => ({}))).share;
  if (!n || n.id === finished) return;
  if (current?.id === n.id && current.ready) return;
  const files = n.files || [];
  const next: SharedIn = {
    id: n.id,
    ready: false,
    text: n.text || '',
    total: n.total || files.length,
    files: [],
    tooBig: files.filter((f) => f.problem === 'big').map(({ name, mime, size }) => ({ name, mime, size })),
    unreadable: files.filter((f) => f.problem === 'unreadable').length
  };
  if (!n.ready || reading === n.id) {
    if (current?.id !== n.id) set(next);
    return;
  }
  reading = n.id;
  set(next);
  const got: File[] = [];
  let unreadable = next.unreadable;
  for (let i = 0; i < files.length; i++) {
    if (current?.id !== n.id) return; // cancelled, or a newer share came
    if (files[i].problem) continue;
    try {
      got.push(await readFile(n.id, i, files[i]));
    } catch {
      unreadable += 1;
    }
  }
  if (current?.id === n.id) set({ ...next, ready: true, files: got, unreadable });
}

let started = false;
/** Starts listening, once (App.tsx) — also on the sign-in page. */
export function startShareIn(): void {
  if (started || !available()) return;
  started = true;
  void ShareIn.addListener('share', () => void refresh()).catch(() => {});
  void refresh();
}

/** "Credence Chat" in the phone's Share list, on or off. */
export function setShareInEnabled(enabled: boolean): void {
  if (!available()) return;
  void ShareIn.setEnabled({ enabled }).catch(() => {});
}

/** Sent or cancelled: the phone's copies go too. */
export function clearShareIn(): void {
  const id = current?.id;
  if (id) finished = id;
  if (current) set(null);
  if (id && available()) void ShareIn.clear({ id }).catch(() => {});
}

const subscribe = (cb: () => void) => {
  watchers.add(cb);
  return () => void watchers.delete(cb);
};
/** What was shared and is still waiting, or null. */
export const useShareIn = (): SharedIn | null => useSyncExternalStore(subscribe, () => current, () => null);

const isVideo = (mime: string) => mime.startsWith('video/');
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** "2 photos", "1 video", "2 photos, 1 file", "1 link"… */
export function sharedWhat(s: SharedIn): string {
  if (!s.ready) return s.total ? plural(s.total, 'file') : 'Text';
  const all = [...s.files.map((f) => f.type), ...s.tooBig.map((f) => f.mime)];
  if (!all.length) return s.total ? plural(s.total, 'file') : /^https?:\/\/\S+$/i.test(s.text) ? '1 link' : 'Text';
  const photos = all.filter((m) => m.startsWith('image/')).length;
  const videos = all.filter(isVideo).length;
  const rest = all.length - photos - videos;
  return [photos && plural(photos, 'photo'), videos && plural(videos, 'video'), rest && plural(rest, 'file')].filter(Boolean).join(', ');
}

/** Why some of it is not here, in one line ('' when all of it is). */
export function sharedProblem(s: SharedIn, maxFiles: number): string {
  const out: string[] = [];
  if (s.tooBig.length === 1) {
    const f = s.tooBig[0];
    const what = isVideo(f.mime) ? 'This video' : f.mime.startsWith('image/') ? 'This photo' : `"${f.name}"`;
    // Rounded up, so 50.2 MB does not read as "50 MB".
    out.push(`${what} is ${Math.ceil(f.size / 1024 / 1024)} MB. Files up to 50 MB can be sent.`);
  } else if (s.tooBig.length) {
    out.push(`${s.tooBig.length} files are over 50 MB and are left out.`);
  }
  if (s.total > maxFiles) out.push(`Only the first ${maxFiles} files are taken.`);
  if (s.unreadable) out.push(`${plural(s.unreadable, 'file')} could not be read.`);
  return out.join(' ');
}
