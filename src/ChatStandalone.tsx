/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { Suspense, lazy, useState } from 'react';
import { User, chatAllowed } from './types';
import { CallLayer } from './components/CallLayer';
import { GroupCallLayer } from './components/GroupCallLayer';
import { CallSetupPrompt } from './components/CallSetupCard';

// Lazy-loaded the same way App.tsx loads it, so Chat's own Socket.IO client
// stays out of the main app's entry bundle here too — this file is a
// separate Vite entry root (see main.tsx), not something App.tsx imports.
const ChatPanel = lazy(() => import('./components/ChatPanel').then(m => ({ default: m.ChatPanel })));

// Rendered at /chat instead of the full App shell (see main.tsx) — this is
// what opens in the new browser tab the "Chat" nav item launches on the web
// (App.tsx's openChat/window.open). It reads the same session this browser
// already has signed in via localStorage (same origin, so it's shared with
// whichever tab the user actually logged in from) rather than going through
// its own login screen; ChatPanel itself opens its own Socket.IO connection
// (see chatSocket.ts), so this tab works fully independently once mounted.
// ?bubble=1: shown inside the Android app's chat bubble (ChatBubbleActivity.java,
// "Chat: bubbles"). Remembered for this page, because ?room is dropped from the
// address once that chat is open.
const IN_BUBBLE = (() => {
  try {
    if (new URLSearchParams(window.location.search).get('bubble') === '1') sessionStorage.setItem('chr_chat_bubble', '1');
    return sessionStorage.getItem('chr_chat_bubble') === '1';
  } catch {
    return new URLSearchParams(window.location.search).get('bubble') === '1';
  }
})();

// In the bubble / chat head the page should feel like part of the app: no
// grey box flashing on every tap, no rubber-band pull of the whole page, no
// text selection popping up on a long press outside a message (index.css,
// html.in-bubble).
if (IN_BUBBLE) document.documentElement.classList.add('in-bubble');

export default function ChatStandalone() {
  const [roomFromUrl, setRoomFromUrl] = useState<number | null>(() => Number(new URLSearchParams(window.location.search).get('room')) || null);
  const token = localStorage.getItem('mpr_token');
  const savedUser = localStorage.getItem('mpr_user');
  let user: User | null = null;
  try {
    user = savedUser ? JSON.parse(savedUser) : null;
  } catch {
    user = null;
  }

  if (!token || !user) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 12,
          fontFamily: 'system-ui, sans-serif',
          padding: 24,
          textAlign: 'center',
        }}
      >
        <p style={{ color: '#5f6368', fontSize: 14 }}>
          You need to sign in to CredenceHR first before opening Chatbox.
        </p>
        <a href="/" style={{ color: 'var(--g-accent, #7F00FF)', fontWeight: 600, fontSize: 14 }}>
          Go to CredenceHR
        </a>
      </div>
    );
  }

  // Module Access -> Chat turned off for this account.
  if (!chatAllowed(user)) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, fontFamily: 'system-ui, sans-serif', padding: 24, textAlign: 'center' }}>
        <p style={{ color: '#5f6368', fontSize: 14 }}>Chatbox is not turned on for your account. Ask your Superadmin.</p>
        <a href="/" style={{ color: 'var(--g-accent, #7F00FF)', fontWeight: 600, fontSize: 14 }}>
          Go to CredenceHR
        </a>
      </div>
    );
  }

  return (
    <div style={{ minHeight: '100vh' }}>
      {/* Calls started from this tab's chat (and calls coming in while it's
          open) are handled here too — App.tsx's CallLayer lives in the
          other tab. */}
      {/* Not in a bubble: the app itself (or the phone's call screen) rings
          and holds calls — a second ringing copy in the bubble would clash. */}
      {!IN_BUBBLE && (user.role === 'superadmin' || user.can_use_calls) && <CallLayer token={token} canShare={user.role === 'superadmin' || !!user.can_share_screen} canExtras={user.role === 'superadmin' || !!user.can_use_call_extras} canAdd={user.role === 'superadmin' || !!user.can_add_call_people} />}
      {!IN_BUBBLE && (user.role === 'superadmin' || user.can_use_calls) && <GroupCallLayer token={token} userId={user.id} userName={user.name} canShare={user.role === 'superadmin' || !!user.can_share_screen} />}
      {!IN_BUBBLE && (user.role === 'superadmin' || user.can_use_calls) && <CallSetupPrompt />}
      <Suspense fallback={null}>
        <ChatPanel
          user={user}
          token={token}
          // ?room=<id>: moved here from the Chat popup's "Open in a new tab"
          // (ChatPanel.tsx) — opens that conversation (only if it is one of
          // this user's rooms), then drops it from the address.
          initialRoomId={roomFromUrl}
          inBubble={IN_BUBBLE}
          onInitialRoomHandled={() => {
            setRoomFromUrl(null);
            window.history.replaceState(null, '', IN_BUBBLE ? '/chat?bubble=1' : '/chat');
          }}
          onBack={() => {
            // In a bubble there is no app page behind: ← is the chat list's own, nothing more.
            if (IN_BUBBLE) return;
            // This tab only ever exists because the main app opened it via
            // window.open (see App.tsx's openChat) — closing itself is the
            // right "back" action. Browsers refuse to close a tab a script
            // didn't open, so this quietly no-ops there instead of erroring;
            // falling back to the main app is still one click away via the
            // link a failed close would leave on screen.
            window.close();
            // An installed app's window (PC taskbar) ended up on /chat and
            // can't close itself: go back to the app instead.
            window.setTimeout(() => {
              if (!window.closed) window.location.assign('/');
            }, 150);
          }}
        />
      </Suspense>
    </div>
  );
}
