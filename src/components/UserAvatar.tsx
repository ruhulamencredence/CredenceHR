/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// One avatar for every place that shows a person: their uploaded profile photo
// (Self Service -> Personal Data; its small copy, GET /api/profile/photo/:userId?size=thumb), or the
// coloured initials circle while it loads / when they have none.
//
// Photos are fetched once per person and shared by every avatar on screen
// (cache + in-flight dedup), so a list of 50 rows costs 50 requests at most
// the first time, none afterwards. After someone uploads a new photo,
// App.tsx calls refreshAvatars() so every avatar updates at once.

import React, { useEffect, useState } from 'react';
import { apiUrl } from '../lib/api';

// --g-av-2…8 are set only by a theme that recolours avatars (Stone & Olive).
const AVATAR_PALETTE = ['var(--g-avatar-1, #7F00FF)', 'var(--g-av-2, #059669)', 'var(--g-av-3, #0891b2)', 'var(--g-av-4, #d97706)', 'var(--g-av-5, #dc2626)', 'var(--g-av-6, #4f46e5)', 'var(--g-av-7, #be185d)', 'var(--g-av-8, #0d9488)'];

export function avatarColorFor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

export function initialsFor(name: string): string {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return (parts[0][0] + (parts[1]?.[0] || '')).toUpperCase();
}

const urlCache = new Map<number, string | null>();
const inflight = new Map<number, Promise<string | null>>();
const listeners = new Set<() => void>();
// "No photo" is asked again after an hour, so a photo uploaded later shows without restarting the app.
const missingAt = new Map<number, number>();
const MISSING_MS = 60 * 60 * 1000;
const known = (userId: number) => {
  if (!urlCache.has(userId)) return false;
  return urlCache.get(userId) !== null || Date.now() - (missingAt.get(userId) || 0) < MISSING_MS;
};
// A download that failed (a call coming in while the phone's network wakes up) is tried again after these waits.
const RETRY_MS = [1500, 4000, 10000];

// The small avatar copy (GET /api/profile/photo/:id?size=thumb — 256 px WebP,
// a few KB, made on the server; was the full uploaded photo of up to 5 MB) is
// kept on the device in Cache Storage, so the app shows it at once on every
// start without downloading it again. Once per app start each kept photo is
// checked with its ETag in the background (a bodiless 304 when unchanged), so
// a new photo still shows up. Only these photos are kept, cleared on sign-out.
const STORE = 'avatar-thumbs-v1';
const keyOf = (userId: number) => `/__avatar/${userId}`;
const checked = new Set<number>();
const thumbUrl = (userId: number) => apiUrl(`/api/profile/photo/${userId}?size=thumb`);
const hasStore = () => typeof caches !== 'undefined';

async function keep(userId: number, blob: Blob, etag: string) {
  try {
    if (!hasStore() || !etag) return;
    await (await caches.open(STORE)).put(keyOf(userId), new Response(blob, { headers: { 'content-type': blob.type || 'image/webp', 'x-etag': etag } }));
  } catch {
    // storage full / unavailable — it is just downloaded again next time
  }
}
async function forget(userId: number) {
  try {
    if (hasStore()) await (await caches.open(STORE)).delete(keyOf(userId));
  } catch {
    // nothing kept
  }
}
function setPhoto(userId: number, blob: Blob | null) {
  const old = urlCache.get(userId);
  if (old) URL.revokeObjectURL(old);
  urlCache.set(userId, blob ? URL.createObjectURL(blob) : null);
  if (!blob) missingAt.set(userId, Date.now());
}

// Is the kept copy still the person's photo? Quietly, a moment after start.
function recheck(userId: number, token: string, etag: string) {
  if (checked.has(userId)) return;
  checked.add(userId);
  window.setTimeout(async () => {
    try {
      const res = await fetch(thumbUrl(userId), { headers: { Authorization: `Bearer ${token}`, 'If-None-Match': etag }, cache: 'no-store' });
      if (res.status === 304) return;
      if (res.status === 204 || res.status === 404) {
        await forget(userId);
        setPhoto(userId, null);
      } else if (res.ok) {
        const blob = await res.blob();
        await keep(userId, blob, res.headers.get('etag') || '');
        setPhoto(userId, blob);
      } else return;
      listeners.forEach((l) => l());
    } catch {
      // offline — the kept photo stays
    }
  }, 1500 + Math.random() * 1500);
}

export function fetchPhoto(userId: number, token: string): Promise<string | null> {
  if (known(userId)) return Promise.resolve(urlCache.get(userId)!);
  const running = inflight.get(userId);
  if (running) return running;
  const p = (async () => {
    try {
      if (hasStore()) {
        try {
          const kept = await (await caches.open(STORE)).match(keyOf(userId));
          if (kept) {
            const etag = kept.headers.get('x-etag') || '';
            setPhoto(userId, await kept.blob());
            recheck(userId, token, etag);
            return urlCache.get(userId) ?? null;
          }
        } catch {
          // fall back to the network
        }
      }
      const res = await fetch(thumbUrl(userId), { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
      if (!res.ok || res.status === 204) {
        // 204 (404 on older servers) = no photo yet. Other errors (offline, 5xx) aren't cached: useUserPhoto tries again.
        if (res.status === 204 || res.status === 404) setPhoto(userId, null);
        return null;
      }
      const blob = await res.blob();
      checked.add(userId);
      void keep(userId, blob, res.headers.get('etag') || '');
      setPhoto(userId, blob);
      return urlCache.get(userId) ?? null;
    } catch {
      return null;
    } finally {
      inflight.delete(userId);
    }
  })();
  inflight.set(userId, p);
  return p;
}

/** This person is known to have no photo (not just a failed request). */
export function photoKnownMissing(userId: number): boolean {
  return urlCache.has(userId) && urlCache.get(userId) === null;
}

/** Forget every cached photo and tell mounted avatars to load again (after an upload, sign-out or account switch). */
export function refreshAvatars(): void {
  for (const u of urlCache.values()) if (u) URL.revokeObjectURL(u);
  urlCache.clear();
  checked.clear();
  const notify = () => listeners.forEach((l) => l());
  // The kept copies go first, so the avatars that load again don't read them back.
  try {
    if (hasStore()) return void caches.delete(STORE).catch(() => undefined).finally(notify);
  } catch {
    // nothing kept
  }
  notify();
}

export function useUserPhoto(userId: number | null | undefined, token: string | null | undefined): string | null {
  const [version, bump] = useState(0);
  useEffect(() => {
    const l = () => bump((n) => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  useEffect(() => {
    if (!userId || !token || known(userId)) return;
    let cancelled = false;
    let timer = 0;
    const load = (attempt: number) => {
      fetchPhoto(userId, token).then(() => {
        if (cancelled) return;
        // Only re-render when something was cached (a failed fetch must not loop).
        if (known(userId)) bump((n) => n + 1);
        else if (attempt < RETRY_MS.length) timer = window.setTimeout(() => load(attempt + 1), RETRY_MS[attempt]);
      });
    };
    load(0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [userId, token, version]);
  return userId ? urlCache.get(userId) ?? null : null;
}

function readToken(): string | null {
  try {
    return localStorage.getItem('mpr_token');
  } catch {
    return null;
  }
}

interface UserAvatarProps {
  userId?: number | null;
  name: string;
  /** Size + text size, e.g. "w-8 h-8 text-[11px]". */
  className?: string;
  /** Background of the initials circle; default is a colour picked from the name. */
  color?: string;
  style?: React.CSSProperties;
  /** Shown instead of the initials when there is no photo (e.g. a group icon). */
  fallback?: React.ReactNode;
  token?: string | null;
}

export const UserAvatar: React.FC<UserAvatarProps> = ({ userId, name, className = 'w-8 h-8 text-[11px]', color, style, fallback, token }) => {
  const photo = useUserPhoto(userId, token ?? readToken());
  if (photo) {
    return <img src={photo} alt={name} decoding="async" className={`${className} rounded-full object-cover shrink-0`} style={style} />;
  }
  return (
    <span
      className={`${className} rounded-full flex items-center justify-center font-bold text-white shrink-0`}
      style={{ background: color || avatarColorFor(name || ''), ...style }}
    >
      {fallback ?? initialsFor(name)}
    </span>
  );
};

export default UserAvatar;
