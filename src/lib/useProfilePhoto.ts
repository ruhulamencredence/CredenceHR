/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useRef, useState } from 'react';
import { apiUrl } from './api';

// Fetches this account's own Personal Data profile photo (see
// PersonalDataForm.tsx's own identical loadPhoto()) as an object URL, so
// every avatar spot in the app (Navbar's desktop header, GlobalSidebar's
// mobile drawer) can show the same uploaded photo instead of only initials,
// without each duplicating the fetch/blob/revoke dance.
//
// `version` is a bump-to-refetch signal: App.tsx increments it right after a
// photo upload succeeds in PersonalDataForm (see onPhotoUpdated), so the
// header/drawer avatar updates immediately instead of only after the next
// full page reload.
//
// Returns null (caller falls back to showing initials) when there's no photo
// yet, the account is logged out, offline, or the request fails.
// The header and both sidebars all use this hook as the app starts; one
// request serves them all. The photo (a Blob, or null for "none") is shared
// for a few seconds; each caller still makes and frees its own object URL.
let photoShared: { key: string; at: number; p: Promise<Blob | null | undefined> } | null = null;
function fetchOwnPhoto(token: string, version: number): Promise<Blob | null | undefined> {
  const key = `${token}|${version}`;
  if (photoShared && photoShared.key === key && Date.now() - photoShared.at < 5000) return photoShared.p;
  // Same URL for every account — never take it from the browser cache.
  // null = no photo; undefined = failed (the caller keeps what it shows).
  const p = fetch(apiUrl('/api/profile/photo'), { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' })
    .then((res) => (res.status === 204 || res.status === 404 ? null : res.ok ? res.blob() : undefined))
    .catch(() => undefined);
  photoShared = { key, at: Date.now(), p };
  return p;
}

export function useProfilePhoto(token: string, version: number = 0): string | null {
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const tokenRef = useRef(token);

  useEffect(() => {
    let cancelled = false;
    // Another account signed in on this device: drop the previous one's photo
    // at once, so it is never shown even for a moment (or at all, when the
    // new account has none).
    if (tokenRef.current !== token) {
      tokenRef.current = token;
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
      setPhotoUrl(null);
    }
    if (!token) {
      setPhotoUrl(null);
      return;
    }
    (async () => {
      try {
        const blob = await fetchOwnPhoto(token, version);
        if (cancelled) return;
        if (blob === null) {
          if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
          objectUrlRef.current = null;
          setPhotoUrl(null);
          return;
        }
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = url;
        if (!cancelled) setPhotoUrl(url);
      } catch {
        // No photo yet, or offline — caller's initials fallback stays up.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, version]);

  // Revoke the last object URL on unmount (not on every re-run above — a new
  // fetch already revokes the previous one itself before replacing it).
  useEffect(() => {
    return () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    };
  }, []);

  return photoUrl;
}