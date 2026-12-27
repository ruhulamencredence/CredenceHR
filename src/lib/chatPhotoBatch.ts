/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Which photos were sent together. Several files sent at once carry one id, kept on each message (payload {"batch":"…"},
// ChatRoutes.ts). Older photos have none: there it is worked out — one person, within 2 minutes, no caption between.
// Used by the album bubble (ChatMessageParts.tsx buildAlbums) and the photo viewer (ChatImageViewer.tsx).

export const BATCH_ID = /^[A-Za-z0-9-]{6,40}$/;
export const TOGETHER_MS = 2 * 60 * 1000;

export interface BatchPhoto {
  sender_id?: number | null;
  created_at?: string | null;
  // The words sent with it.
  caption?: string | null;
  is_forwarded?: unknown;
  batch?: string | null;
  // Another message (a text, a file…) stands between this photo and the one before it.
  apart?: boolean;
}

export function batchOf(payload: unknown): string | null {
  if (!payload || !String(payload).includes('"batch"')) return null;
  try {
    const b = JSON.parse(String(payload))?.batch;
    return typeof b === 'string' && BATCH_ID.test(b) ? b : null;
  } catch {
    return null;
  }
}

/** Is `m` from the same sending as `prev`, the photo before it (older first)? */
export function sentTogether(prev: BatchPhoto, m: BatchPhoto): boolean {
  if (prev.sender_id !== m.sender_id) return false;
  if (prev.batch || m.batch) return prev.batch === m.batch;
  return (
    !m.apart &&
    !prev.caption &&
    !!prev.is_forwarded === !!m.is_forwarded &&
    new Date(m.created_at || 0).getTime() - new Date(prev.created_at || 0).getTime() <= TOGETHER_MS
  );
}

/** The run of photos around `at` that were sent together: [first, last]. The list may be newest first (`id` tells). */
export function batchAround(list: (BatchPhoto & { id: number })[], at: number): [number, number] {
  const joined = (i: number) => {
    const [a, b] = [list[i], list[i + 1]];
    return !!a && !!b && (a.id < b.id ? sentTogether(a, b) : sentTogether(b, a));
  };
  let from = at;
  let to = at;
  while (from > 0 && joined(from - 1)) from--;
  while (to < list.length - 1 && joined(to)) to++;
  return [from, to];
}
