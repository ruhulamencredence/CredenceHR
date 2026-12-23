/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat heads over other apps (Android app, Module Access -> "Chat: bubbles"): the person's own On / Off, in Chat's ⋮ menu and in a
// chat's info. The choice is kept with the account (users.chat_heads_off) and the server then stops asking the phone for a head
// (PushNotificationService.ts), so no new APK is needed. On also needs the phone's "Display over other apps".

import React, { useCallback, useEffect, useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { apiUrl } from '../../lib/api';
import { chatHeadsInfo, hasNativeChatNotify, openChatHeadsSettings } from '../../lib/chatNotify';

const CHANGED = 'chat-heads-changed';

export interface ChatHeadsState {
  /** Both the choice and the phone's permission. */
  on: boolean;
  /** "Display over other apps" is allowed on this phone. */
  phoneAllows: boolean;
  error: string;
  toggle: () => Promise<void>;
}

/** null = nothing to switch: not the Android app, an old APK, or the account hasn't "Chat: bubbles". */
export function useChatHeads(token: string, allowed: boolean): ChatHeadsState | null {
  const active = allowed && hasNativeChatNotify();
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [phone, setPhone] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!active) return;
    let gone = false;
    const readPhone = () => void chatHeadsInfo().then((h) => !gone && setPhone(h));
    const readChoice = () =>
      void fetch(apiUrl('/api/chat/me/chat-heads'), { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => !gone && d && setChosen(d.allowed ? !!d.on : null))
        .catch(() => {});
    readPhone();
    readChoice();
    // Back from the phone's settings page.
    const seen = () => {
      if (document.visibilityState === 'visible') readPhone();
    };
    const other = (e: Event) => setChosen(!!(e as CustomEvent).detail);
    document.addEventListener('visibilitychange', seen);
    window.addEventListener(CHANGED, other);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', seen);
      window.removeEventListener(CHANGED, other);
    };
  }, [active, token]);
  const on = !!chosen && !!phone;
  const toggle = useCallback(async () => {
    const want = !on;
    setError('');
    try {
      const r = await fetch(apiUrl('/api/chat/me/chat-heads'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ on: want })
      });
      if (!r.ok) throw new Error();
      window.dispatchEvent(new CustomEvent(CHANGED, { detail: want }));
      // Allowed there, it is on when they come back.
      if (want && !phone) await openChatHeadsSettings();
    } catch {
      setError('Could not save. Try again.');
    }
  }, [on, phone, token]);
  return active && chosen !== null && phone !== null ? { on, phoneAllows: phone, error, toggle } : null;
}

/** The row itself: `menu` in the ⋮ menu, `info` in a chat's info. */
export const ChatHeadsRow: React.FC<{ heads: ChatHeadsState; look: 'menu' | 'info' }> = ({ heads, look }) => {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={heads.on}
      aria-label="Chat heads over other apps"
      data-testid={look === 'menu' ? 'chat-heads-menu' : 'chat-heads'}
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void heads.toggle().finally(() => setBusy(false));
      }}
      className={`w-full flex items-center gap-3 text-sm text-left text-slate-800 disabled:opacity-60 ${look === 'menu' ? 'px-3 py-2 rounded-xl hover:bg-white/60' : 'px-4 py-3'}`}
    >
      <MessageCircle className="w-4 h-4 text-slate-500 shrink-0" />
      <span className="flex-1 min-w-0">
        Chat heads
        <span className={`block text-xs ${heads.error ? 'text-rose-600' : 'text-slate-500'}`}>{heads.error || (heads.phoneAllows ? 'Over other apps' : 'Tap to allow')}</span>
      </span>
      <span className={`shrink-0 relative w-11 h-6 rounded-full transition-colors ${heads.on ? '' : 'bg-slate-300'}`} style={heads.on ? { background: 'var(--g-accent, #7f00ff)' } : undefined}>
        <span className={`chat-auto-knob absolute top-0.5 left-0.5 w-5 h-5 rounded-full transition-transform ${heads.on ? 'translate-x-5' : ''}`} />
      </span>
    </button>
  );
};
