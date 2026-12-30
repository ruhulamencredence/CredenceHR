/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat -> Project Photos (server: SitePhotoRoutes.ts): the types, the calls, and the photos on their way up. The queue
// is kept here and not in the screen, so leaving Project Photos (or Chat) does not stop what is being sent.

import { apiUrl } from './api';
import { chatThumbOf, compressChatPhoto, SMALL_PHOTO } from './imageCompress';

export interface SiteProject { id: number; name: string; place: string; daily: boolean }
export interface SiteReply { id: number; user_id: number | null; name: string; body: string; created_at: string; photos: number[] }
export interface SitePost {
  id: number;
  project_id: number;
  project_name: string;
  date: string;
  sender_id: number | null;
  sender_name: string;
  note: string;
  status: 'new' | 'working' | 'done';
  handled_by: number | null;
  handler: string;
  created_at: string;
  photos: number[];
  replies: SiteReply[];
  instead_of?: string;
}
export interface SiteMe { send: boolean; team: boolean; manage: boolean; unread: number; last: { text: string; at: string } | null; picture: number | null }
/** A line of the delete log. */
export interface SiteDeletion { id: number; kind: 'post' | 'photo' | 'text' | 'reply' | 'reply_text' | 'picture'; project: string; owner: string; sent_at: string | null; body: string; replies: { name: string; body: string; at: string; photos: number }[]; by: string; at: string; photos: number[] }

/** Something changed (SitePhotoRoutes.ts `changed`, passed on by ChatPanel's socket) or was sent from here. */
export const SITE_PHOTOS_CHANGED = 'credence:site-photos-changed';
export const siteChanged = () => window.dispatchEvent(new CustomEvent(SITE_PHOTOS_CHANGED));

export async function siteCall<T = any>(token: string, path: string, method = 'GET', body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(apiUrl(`/api/site-photos${path}`), {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new Error('No connection. Try again when you are online.');
  }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || 'Something went wrong. Try again.'), { status: r.status });
  return d;
}

export interface SendingPost {
  key: string;
  userId: number;
  project: SiteProject | null; // null: photos in the team's reply to the post `replyTo`
  replyTo?: number;
  note: string;
  files: { file: File; url: string; id?: number }[];
  done: number;
  error: string;
}
let queue: SendingPost[] = [];
const listeners = new Set<() => void>();
const tell = () => {
  queue = [...queue];
  listeners.forEach((f) => f());
};
export const sendingPosts = () => queue;
export const watchSending = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};

async function putFile(token: string, file: File): Promise<number> {
  const small = await compressChatPhoto(file, file.name, SMALL_PHOTO);
  const blob: Blob = small?.blob || file;
  let r: Response;
  try {
    r = await fetch(apiUrl('/api/site-photos/files'), { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' }, body: blob });
  } catch {
    throw new Error('No connection.');
  }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'A photo did not go up.');
  // The small copy for the lists; without it they show the photo itself.
  const thumb = await chatThumbOf(blob);
  if (thumb) await fetch(apiUrl(`/api/site-photos/files/${d.id}/thumb`), { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/jpeg' }, body: thumb }).catch(() => null);
  return Number(d.id);
}

/** The round picture of Project Photos, for everybody who has it. */
export async function setSitePicture(token: string, photo: Blob) {
  const id = await putFile(token, new File([photo], 'picture.jpg', { type: 'image/jpeg' }));
  await siteCall(token, '/picture', 'PUT', { file_id: id });
  siteChanged();
}

async function run(token: string, p: SendingPost) {
  p.error = '';
  tell();
  try {
    const rest = p.files.filter((f) => !f.id);
    let bad: any = null;
    // Three at a time.
    await Promise.all(
      [0, 1, 2].map(async () => {
        for (let f = rest.shift(); f && !bad; f = rest.shift()) {
          try {
            f.id = await putFile(token, f.file);
            p.done = p.files.filter((x) => x.id).length;
            tell();
          } catch (e) {
            bad = e;
          }
        }
      })
    );
    if (bad) throw bad;
    const sent = { file_ids: p.files.map((f) => f.id), client_id: p.key };
    if (p.replyTo) await siteCall(token, `/posts/${p.replyTo}/replies`, 'POST', { ...sent, text: p.note });
    else await siteCall(token, '/posts', 'POST', { ...sent, project_id: p.project?.id, note: p.note });
    drop(p.key);
    siteChanged();
  } catch (e: any) {
    p.error = e.message || 'Not sent.';
    tell();
  }
}
const drop = (key: string) => {
  queue.find((x) => x.key === key)?.files.forEach((f) => setTimeout(() => URL.revokeObjectURL(f.url), 5000));
  queue = queue.filter((x) => x.key !== key);
  tell();
};
export const cancelSending = drop;
export const sendSitePhotos = (token: string, userId: number, project: SiteProject, note: string, files: File[]) => enqueue(token, { userId, project, note }, files);
export const sendReplyPhotos = (token: string, userId: number, replyTo: number, note: string, files: File[]) => enqueue(token, { userId, project: null, replyTo, note }, files);
function enqueue(token: string, what: Pick<SendingPost, 'userId' | 'project' | 'replyTo' | 'note'>, files: File[]) {
  const p: SendingPost = { ...what, key: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`, files: files.map((file) => ({ file, url: URL.createObjectURL(file) })), done: 0, error: '' };
  queue = [...queue, p];
  void run(token, p);
}
export const sendAgain = (token: string, key: string) => {
  const p = queue.find((x) => x.key === key);
  if (p?.error) void run(token, p);
};
