/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// A person's round photo that opens large when pressed (like WhatsApp): Chat -> Contact info and a group member's card.
// PhotoPopup is a large circle with a glass rim and the name under it; Group info shows the group's photo in it too (GroupInfo.tsx).

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { apiUrl } from '../../lib/api';
import { useBackButtonClose } from '../../lib/useBackButtonClose';
import { UserAvatar, useUserPhoto } from '../UserAvatar';

export const PHOTO_SIZE = 'w-[min(82vw,68vh,460px)] h-[min(82vw,68vh,460px)]';

export const PhotoPopup: React.FC<{ title: string; label: string; onClose: () => void; children: React.ReactNode }> = ({ title, label, onClose, children }) => {
  useBackButtonClose(true, onClose);
  useEffect(() => {
    // Before the page's own Esc: only this card closes, not the one it was opened from.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return createPortal(
    // Clicks inside a portal still reach the React parent (a card that closes on its backdrop), so they stop here.
    <div className="liquid-glass-backdrop fixed inset-0 z-[300] flex items-center justify-center p-4" onClick={(e) => { e.stopPropagation(); onClose(); }} role="presentation" data-testid="photo-popup">
      <div onClick={(e) => e.stopPropagation()} role="dialog" aria-label={label} className="relative flex flex-col items-center gap-4">
        <div className="liquid-glass liquid-glass-in rounded-full p-2.5">{children}</div>
        {/* On the circle's edge, top right. */}
        <div className="absolute right-[7%] top-[5%] z-10">
          <button type="button" onClick={onClose} aria-label="Close" className="liquid-glass-chip w-10 h-10 rounded-full flex items-center justify-center">
            <X className="w-5 h-5" />
          </button>
        </div>
        <span className="liquid-glass-chip rounded-full px-5 py-2 text-base font-semibold text-slate-900 max-w-[80vw] truncate">{title}</span>
      </div>
    </div>,
    document.body
  );
};

// The small copy at once, the full photo over it when it has come (offline: the small one stays).
const LargePhoto: React.FC<{ userId: number; name: string; small: string; token: string }> = ({ userId, name, small, token }) => {
  const [full, setFull] = useState<string | null>(null);
  useEffect(() => {
    let url: string | null = null;
    let off = false;
    void fetch(apiUrl(`/api/profile/photo/${userId}`), { headers: { Authorization: `Bearer ${token}` } })
      .then(async (res) => {
        if (!res.ok || res.status === 204) return;
        const blob = await res.blob();
        if (off) return;
        url = URL.createObjectURL(blob);
        setFull(url);
      })
      .catch(() => undefined);
    return () => {
      off = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [userId, token]);
  return <img src={full || small} alt={name} data-full={full ? 1 : undefined} className={`${PHOTO_SIZE} rounded-full object-cover`} />;
};

export const PersonPhoto: React.FC<{ userId?: number | null; name: string; token: string; className: string }> = ({ userId, name, token, className }) => {
  const photo = useUserPhoto(userId, token);
  const [open, setOpen] = useState(false);
  const avatar = <UserAvatar userId={userId} name={name} token={token} className={className} />;
  // Only initials: nothing to enlarge.
  if (!photo || !userId) return avatar;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={`View ${name}'s photo`} title="View photo" data-testid="person-photo" className="rounded-full cursor-pointer hover:opacity-90">
        {avatar}
      </button>
      {open && (
        <PhotoPopup title={name} label={`${name} — photo`} onClose={() => setOpen(false)}>
          <LargePhoto userId={userId} name={name} small={photo} token={token} />
        </PhotoPopup>
      )}
    </>
  );
};
