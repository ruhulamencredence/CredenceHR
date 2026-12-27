/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// The phone's Chat head (Dashboard, BottomNav.tsx), like Messenger's:
//   - drag it anywhere; let go and it snaps to the nearer side edge, kept
//     between the header and the bottom bar; its place is remembered on this
//     phone (localStorage — a convenience only);
//   - tap it and Chat opens in a window over the page (liquid glass, the
//     house popup style) with the head parked at the top-right above it;
//     tap the head again, Chat's ←, or outside to close;
//   - steps aside to its edge while the page scrolls, like More did;
//   - a red number shows unread messages.
// It lives on the Dashboard (Home). On any other page it stays out of the
// way until a message arrives: then it pops out at its edge with a short
// preview of who wrote what, and a tap opens that chat in the window. Once
// done, drag it onto the ✕ that shows near the bottom to put it away until
// the next message. Not for a muted / mentions-only chat, the account's own
// messages, or while the full Chat page (or this window) is already open.
// Shown only for accounts that may use Chat (the caller checks chatAllowed);
// Chat's own API checks are unchanged.
import { wordsOf } from '../lib/chatFormat';
import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { User } from '../types';
import { useScrolling } from '../lib/useScrolling';
import { useKeyboardInset, KeyboardAvoided } from '../lib/useKeyboardInset';
import { useChatUnread } from '../lib/useChatUnread';
import { apiUrl, dedupedFetchJson } from '../lib/api';
import { getChatSocket } from '../lib/chatSocket';
import { isMuted } from '../lib/chatMute';
import { mentionsMe } from '../lib/chatMentions';
import type { ChatMessage, ChatRoom } from '../types';
import { retryImport } from '../lib/chunkReload';
import { ChatBubbleLogo } from './FloatingChatButton';
import { X } from 'lucide-react';

const ChatPanel = lazy(retryImport(() => import('./ChatPanel').then((m) => ({ default: m.ChatPanel }))));

const SIZE = 44;
const EDGE = 16; // gap to the side edge once it has snapped
const POS_KEY = 'chr_chat_head_pos';
// By default on the right, just above the Assistant's side tab (its
// default place: 132 px up, 48 px tall — AiAssistant.tsx), so they don't sit
// on each other. The lowest it can go: just above the bottom bar (80 px).
const DEFAULT_BOTTOM = 194;
const MIN_BOTTOM = 86;
const TOP_LIMIT = 84; // stays below the app header

type Side = 'left' | 'right';
interface Pos {
  side: Side;
  bottom: number;
}
const safeBottom = 'var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px))';

function readPos(): Pos {
  try {
    const p = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
    if (p && (p.side === 'left' || p.side === 'right') && Number.isFinite(p.bottom)) return { side: p.side, bottom: Number(p.bottom) };
  } catch {
    // storage unavailable — the default place
  }
  return { side: 'right', bottom: DEFAULT_BOTTOM };
}
// The ✕ a popped-out head is dropped on to put it away: centred, just above
// the bottom bar.
const BIN_SIZE = 64;
const BIN_BOTTOM = 112;
const PREVIEW_MS = 5000;
const overBin = (x: number, bottom: number) => {
  const cx = x + SIZE / 2;
  const cy = bottom + SIZE / 2;
  return Math.hypot(cx - window.innerWidth / 2, cy - (BIN_BOTTOM + BIN_SIZE / 2)) < BIN_SIZE;
};
const previewText = (m: ChatMessage) => {
  if (m.content && m.message_type === 'text') return wordsOf(m);
  const kind: Record<string, string> = { image: '📷 Photo', video: '🎬 Video', audio: '🎤 Voice message', file: '📎 File', poll: '📊 Poll', location: '📍 Location', contact: '👤 Contact' };
  return kind[m.message_type] || wordsOf(m) || 'New message';
};

const clampBottom = (b: number) => Math.max(MIN_BOTTOM, Math.min(window.innerHeight - TOP_LIMIT - SIZE, b));

export const ChatHead: React.FC<{ token: string; user: User; hidden?: boolean; onHome?: boolean }> = ({ token, user, hidden, onHome = true }) => {
  const unread = useChatUnread(token);
  // Popped out by a new message (off the Dashboard), until dropped on the ✕.
  const [popped, setPopped] = useState(false);
  const [preview, setPreview] = useState<{ roomId: number; name: string; text: string } | null>(null);
  // The chat the window opens on: the one the last popped-out message came from.
  const [roomToOpen, setRoomToOpen] = useState<number | null>(null);
  const openRef = useRef(false);
  const scrolling = useScrolling();
  const [pos, setPos] = useState<Pos>(readPos);
  const [open, setOpen] = useState(false);
  // While a finger drags it: free x / y (px from the left / bottom).
  const [dragAt, setDragAt] = useState<{ x: number; bottom: number } | null>(null);
  const drag = useRef<{ startX: number; startY: number; x0: number; b0: number; moved: boolean } | null>(null);
  const justDragged = useRef(false);

  useEffect(() => {
    const onResize = () => setPos((p) => ({ ...p, bottom: clampBottom(p.bottom) }));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  useEffect(() => {
    if (hidden) setOpen(false);
  }, [hidden]);
  useEffect(() => {
    openRef.current = open;
    if (open) setPreview(null);
  }, [open]);
  useEffect(() => {
    if (!preview) return;
    const t = window.setTimeout(() => setPreview(null), PREVIEW_MS);
    return () => window.clearTimeout(t);
  }, [preview]);
  // A message for this account: pop out (with a preview) unless its chat is
  // muted / mentions-only or Chat is already on screen.
  const [socketTry, setSocketTry] = useState(0);
  useEffect(() => {
    const socket = getChatSocket();
    if (!socket) {
      // Not connected yet (just signed in) — look again shortly.
      const t = window.setTimeout(() => setSocketTry((n) => n + 1), 2000);
      return () => window.clearTimeout(t);
    }
    const onReceive = async (m: ChatMessage) => {
      if (!m || m.sender_id === user.id || m.message_type === 'system') return;
      if (openRef.current || document.querySelector('.chat-shell')) return;
      const rooms: ChatRoom[] | null = await dedupedFetchJson(apiUrl('/api/chat/rooms'), token);
      const room = Array.isArray(rooms) ? rooms.find((r) => r.id === m.room_id) : undefined;
      if (!room) return;
      // Named here (@me by id, or @all): told even in a muted / Mentions only chat, as for the push.
      const named = room.type !== 'direct' && mentionsMe(m, user);
      if (!named && (isMuted(room) || room.notify_mode === 'mentions')) return;
      // An archived chat is quiet, as for the push (PushNotificationService.ts): only a mention, a reply to me, a missed call.
      const text = String(m.content || '');
      const forMe = m.reply_to_sender_id === user.id || named || text.startsWith('📞 Missed ');
      if (room.archived && !forMe) return;
      if (openRef.current || document.querySelector('.chat-shell')) return;
      const who = m.sender_name || 'New message';
      setPopped(true);
      setRoomToOpen(m.room_id);
      setPreview({ roomId: m.room_id, name: room.type !== 'direct' && room.title ? `${who} · ${room.title}` : who, text: previewText(m) });
    };
    socket.on('receive_message', onReceive);
    return () => {
      socket.off('receive_message', onReceive);
    };
  }, [token, user.id, socketTry]);
  // While the window is open and the on-screen keyboard is up (searching,
  // typing a message), fit the window into what is still visible above the
  // keyboard. A phone browser / Home Screen app doesn't shrink fixed boxes
  // for the keyboard, so the window used to run under it and the browser
  // scrolled its insides out of view to show the field.
  const [kbView, setKbView] = useState<{ top: number; height: number } | null>(null);
  // The app: the WebView shrinks by itself above the keyboard, so the window
  // only has to drop the gap it keeps for the phone's own bottom bar (hidden
  // under the keyboard) — that gap stood empty between the window and the keyboard.
  const nativeKb = useKeyboardInset() > 0;
  // Keyboard up: the window sits right on it, flat at the bottom, like the
  // full Chat page — no strip of the page between the window and the keyboard.
  const kbUp = nativeKb || !!kbView;
  useEffect(() => {
    const v = window.visualViewport;
    if (!open || !v) {
      setKbView(null);
      return;
    }
    const on = () => setKbView(window.innerHeight - v.height > 120 ? { top: v.offsetTop, height: v.height } : null);
    on();
    v.addEventListener('resize', on);
    v.addEventListener('scroll', on);
    return () => {
      v.removeEventListener('resize', on);
      v.removeEventListener('scroll', on);
    };
  }, [open]);

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (open) return;
    const r = e.currentTarget.getBoundingClientRect();
    drag.current = { startX: e.clientX, startY: e.clientY, x0: r.left, b0: window.innerHeight - r.bottom, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) > 6) d.moved = true;
    if (!d.moved) return;
    const x = Math.max(4, Math.min(window.innerWidth - SIZE - 4, d.x0 + dx));
    setDragAt({ x, bottom: clampBottom(d.b0 - dy) });
  };
  const endDrag = useCallback(() => {
    const d = drag.current;
    drag.current = null;
    justDragged.current = !!d?.moved;
    if (!d?.moved || !dragAt) {
      setDragAt(null);
      return;
    }
    // Off the Dashboard: dropped on the ✕ — put away until the next message.
    if (!onHome && overBin(dragAt.x, dragAt.bottom)) {
      setDragAt(null);
      setPopped(false);
      setPreview(null);
      setRoomToOpen(null);
      return;
    }
    // Snap to the nearer side edge.
    const next: Pos = { side: dragAt.x + SIZE / 2 < window.innerWidth / 2 ? 'left' : 'right', bottom: Math.round(dragAt.bottom) };
    setPos(next);
    setDragAt(null);
    try {
      localStorage.setItem(POS_KEY, JSON.stringify(next));
    } catch {
      // storage unavailable — the place just isn't remembered
    }
  }, [dragAt, onHome]);

  if (hidden || (!onHome && !popped && !open)) return null;
  const binShown = !onHome && !!dragAt;
  const binHot = binShown && overBin(dragAt!.x, dragAt!.bottom);

  // Where the head sits: following the finger, parked top-right over the
  // open window, or snapped to its edge (slid off it while the page scrolls).
  const style: React.CSSProperties = dragAt
    ? { left: dragAt.x, bottom: `calc(${dragAt.bottom}px + ${safeBottom})`, transition: 'none' }
    : open
      ? { right: EDGE, top: kbView ? kbView.top + 8 : 'calc(var(--native-safe-area-inset-top, env(safe-area-inset-top, 0px)) + 14px)' }
      : {
          [pos.side]: EDGE,
          bottom: `calc(${pos.bottom}px + ${safeBottom})`,
          transform: scrolling ? `translateX(${pos.side === 'right' ? 'calc(100% + 1.5rem)' : 'calc(-100% - 1.5rem)'})` : undefined
        };

  return createPortal(
    <>
      {open && (
        <div className="md:hidden fixed inset-0 z-[62]" role="dialog" aria-modal="true" aria-label="Chatbox">
          <div className="absolute inset-0 liquid-glass-backdrop" onClick={() => setOpen(false)} />
          <div
            className="absolute left-2 right-2"
            style={
              kbView
                ? { top: kbView.top + 60, height: Math.max(160, kbView.height - 60) }
                : {
                    top: 'calc(var(--native-safe-area-inset-top, env(safe-area-inset-top, 0px)) + 66px)',
                    bottom: nativeKb ? 0 : `calc(12px + ${safeBottom})`
                  }
            }
          >
            {/* No ✕ of its own: it would cover Chat's "+" (new chat). Chat's
                ← , the head above, or a tap outside closes it.
                The glass is a layer BEHIND Chat, not Chat's parent: a parent
                with backdrop-filter traps Chat's own full-screen popups (New
                Chat, New Group…) inside this window, where they were cut off.
                The browser may also scroll a clipped box to show a focused
                field; that is undone at once (onScroll). */}
            <div
              className={`relative h-full rounded-t-[28px] ${kbUp ? 'rounded-b-none' : 'rounded-b-[28px]'} overflow-hidden flex flex-col liquid-glass-in`}
              onScroll={(e) => {
                if (e.currentTarget.scrollTop) e.currentTarget.scrollTop = 0;
              }}
            >
              <div className={`liquid-glass rounded-t-[28px] ${kbUp ? 'rounded-b-none' : 'rounded-b-[28px]'} pointer-events-none`} style={{ position: 'absolute', inset: 0 }} aria-hidden="true" />
              {/* This window already ends above the keyboard, so Chat's own popups
                  (New Chat, the attach / caption sheet…) must not lift themselves
                  again: data-kb-window turns off the app-wide lift (index.css,
                  html.kb-open) and <KeyboardAvoided> the popups' own. */}
              <div className="relative flex-1 min-h-0 flex" data-kb-window="">
                <KeyboardAvoided value={true}>
                  <Suspense fallback={<div className="m-auto text-xs text-slate-500">Loading…</div>}>
                    <ChatPanel user={user} token={token} onBack={() => setOpen(false)} variant="modal" initialRoomId={roomToOpen} onInitialRoomHandled={() => setRoomToOpen(null)} />
                  </Suspense>
                </KeyboardAvoided>
              </div>
            </div>
          </div>
        </div>
      )}
      {binShown && (
        <div className="md:hidden fixed inset-x-0 bottom-0 z-[62] pointer-events-none" style={{ height: 300, background: 'linear-gradient(to top, rgba(0,0,0,.45), transparent)' }} data-testid="chat-head-bin">
          <div
            className={`absolute rounded-full flex items-center justify-center text-white border-2 transition-transform duration-150 ${binHot ? 'scale-125 bg-red-500/80 border-red-200' : 'bg-white/25 border-white/90 backdrop-blur-md'}`}
            style={{ width: BIN_SIZE, height: BIN_SIZE, left: `calc(50% - ${BIN_SIZE / 2}px)`, bottom: `calc(${BIN_BOTTOM}px + ${safeBottom})` }}
          >
            <X className="w-7 h-7" strokeWidth={2.25} />
          </div>
          <div className="absolute inset-x-0 text-center text-white text-xs font-semibold" style={{ bottom: `calc(${BIN_BOTTOM - 24}px + ${safeBottom})`, textShadow: '0 1px 3px rgba(0,0,0,.5)' }}>
            Drop on ✕ to remove
          </div>
        </div>
      )}
      {preview && !open && !dragAt && (
        <div
          className="md:hidden fixed z-[63] chat-head-pop"
          style={{
            [pos.side === 'right' ? 'right' : 'left']: EDGE + SIZE + 10,
            bottom: `calc(${pos.bottom - 6}px + ${safeBottom})`,
            maxWidth: 'min(250px, calc(100vw - 96px))'
          }}
        >
          <button
            type="button"
            data-testid="chat-head-preview"
            onClick={() => {
              setRoomToOpen(preview.roomId);
              setOpen(true);
            }}
            className={`liquid-glass solid-pop text-left px-3.5 py-2.5 shadow-lg ${pos.side === 'right' ? 'rounded-[20px] rounded-br-md' : 'rounded-[20px] rounded-bl-md'}`}
          >
            <span className="block text-[12px] font-bold text-violet-700 truncate">{preview.name}</span>
            <span className="block text-[13px] text-slate-700 line-clamp-2 break-words">{preview.text}</span>
          </button>
        </div>
      )}
      <button
        type="button"
        data-tour="nav-chat"
        aria-label={open ? 'Close chat' : unread > 0 ? `Chatbox, ${unread} unread — drag to move` : 'Chatbox — drag to move'}
        aria-expanded={open}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={() => {
          drag.current = null;
          setDragAt(null);
        }}
        onClick={() => {
          if (justDragged.current) {
            justDragged.current = false;
            return;
          }
          setOpen((v) => !v);
        }}
        style={{ width: SIZE, height: SIZE, transition: 'left 0.25s ease-out, right 0.25s ease-out, bottom 0.25s ease-out, top 0.25s ease-out, transform 0.3s ease-out', ...style }}
        className={`md:hidden fixed z-[64] ${!onHome && !open && !dragAt ? 'chat-head-pop' : ''} flex items-center justify-center rounded-full bg-white/45 backdrop-blur-xl border border-white/70 shadow-[0_8px_20px_-6px_rgba(42,0,85,0.45),inset_0_1px_0_rgba(255,255,255,0.7)] touch-none select-none ${dragAt ? 'scale-110' : 'active:scale-95'}`}
      >
        <ChatBubbleLogo className="w-[26px] h-[26px] pointer-events-none" style={{ color: 'var(--g-accent)' }} />
        {unread > 0 && !open && (
          <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-bold leading-none flex items-center justify-center border-2 border-white pointer-events-none">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
    </>,
    document.body
  );
};
