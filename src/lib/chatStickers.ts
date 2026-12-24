/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// The office's stickers (ChatStickerRoutes.ts): the list for the picker, and the pictures — each fetched once.
import { useEffect, useState } from 'react';
import { apiUrl } from './api';

export interface Sticker {
  id: number;
  name: string;
  words: string;
}

const pictures = new Map<number, Promise<string>>();
const ready = new Map<number, string>();
function picture(token: string, id: number): Promise<string> {
  let p = pictures.get(id);
  if (!p) {
    p = fetch(apiUrl(`/api/chat/stickers/${id}/image`), { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error('No picture'))))
      .then((b) => {
        const url = URL.createObjectURL(b);
        ready.set(id, url);
        return url;
      });
    p.catch(() => pictures.delete(id));
    pictures.set(id, p);
  }
  return p;
}
export function useStickerUrl(token: string, id: number | null): string | null {
  const [url, setUrl] = useState<string | null>(id ? ready.get(id) || null : null);
  useEffect(() => {
    if (!id) return;
    let on = true;
    setUrl(ready.get(id) || null);
    picture(token, id).then((u) => on && setUrl(u), () => {});
    return () => {
      on = false;
    };
  }, [token, id]);
  return url;
}

let last: Sticker[] | null = null;
// Asked for again each time the sticker page is opened, so a new one shows without reloading the app.
export function useStickers(token: string | undefined, wanted: boolean): { list: Sticker[] | null; failed: boolean } {
  const [list, setList] = useState(last);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!token || !wanted) return;
    let on = true;
    setFailed(false);
    fetch(apiUrl('/api/chat/stickers'), { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('No list'))))
      .then((d) => {
        last = d.stickers || [];
        if (on) setList(last);
      })
      .catch(() => on && setFailed(true));
    return () => {
      on = false;
    };
  }, [token, wanted]);
  return { list, failed };
}

export const stickerIdOf = (payload: unknown): number | null => {
  try {
    const p: any = typeof payload === 'string' ? JSON.parse(payload) : payload;
    return Number(p?.stickerId) || null;
  } catch {
    return null;
  }
};
// "Sticker: Well done" -> "Well done".
export const stickerName = (content: string | null | undefined) => (content || '').replace(/^Sticker: /, '') || 'Sticker';
