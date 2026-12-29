/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// WhatsApp-style pieces of Chat (ChatPanel.tsx), kept apart so ChatPanel
// doesn't grow further. Backend: ChatRoutes.ts ("WhatsApp-style message
// actions").
//   - Conversation wallpapers (per chat, or a default for every chat).
//   - The message menu (long-press on a phone, the ⌄ button on a computer):
//     quick reactions, Reply, Pin, Forward, Edit (own text, 15 minutes), Copy,
//     Delete for me, Delete for everyone.
//   - Reaction chips under a bubble, and who reacted.
//   - Chat profile sections: About, work details, shared media, common
//     groups, the wallpaper picker; and editing one's own About.

import { wordsOf } from '../../lib/chatFormat';
import { THEME_CHANGE_EVENT } from '../../lib/stoneTheme';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, FolderDown, Info, Flag, PhoneCall, CheckSquare, Languages, Reply, Forward, Pin, PinOff, Search, Check, Copy, Trash2, Ban, Pencil as EditIcon, Smile, Loader2, Image as ImageIcon, FileText, Mic, Users, Shield, Mail, Phone, Briefcase, Building2, IdCard, Pencil, Star, Bookmark, MessageSquareText, UserRound } from 'lucide-react';
import { GroupAvatar } from './GroupInfo';
import { canAskWhere } from '../../lib/saveAs';
import { choiceDialog } from '../../lib/confirmDialog';
import { MailPopup as Popup, inputCls, labelCls, primaryBtn, ghostBtn } from '../mail/MailPopup';
import { apiUrl } from '../../lib/api';
import { ForwardIcon } from './ForwardIcon';
import { formatDate } from '../../lib/formatDate';
import type { ChatMessage, ChatReaction, ChatRoom, ChatDirectoryUser } from '../../types';
import { UserAvatar, avatarColorFor } from '../UserAvatar';
import { EmojiPicker, readRecent, rememberEmoji } from './EmojiPicker';

// ---- Wallpapers ---------------------------------------------------------------
// A light doodle tile (chat bubbles, a pencil, a hard hat, stars) like
// WhatsApp's default pattern, in a soft grey on beige.
const DOODLE =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140' viewBox='0 0 140 140'%3E%3Cg fill='none' stroke='%23d6cfc4' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M14 18h28a6 6 0 0 1 6 6v12a6 6 0 0 1-6 6H26l-8 7v-7h-4a6 6 0 0 1-6-6V24a6 6 0 0 1 6-6z'/%3E%3Cpath d='M92 12l14 14-26 26H66V38z'/%3E%3Cpath d='M20 96a22 22 0 0 1 44 0z M16 96h52 M42 74v-6'/%3E%3Cpath d='M104 80l4 9 10 1-7 7 2 10-9-5-9 5 2-10-7-7 10-1z'/%3E%3Ccircle cx='112' cy='126' r='5'/%3E%3Ccircle cx='70' cy='126' r='2'/%3E%3Cpath d='M118 40c6 0 10 4 10 10'/%3E%3C/g%3E%3C/svg%3E\")";

// Arabic geometric outline tiles (seamless), as inline SVG.
const svgTile = (w: number, h: number, body: string, bg: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}' viewBox='0 0 ${w} ${h}'>${body}</svg>`)}") 0 0 / ${w}px ${h}px repeat, ${bg}`;
// Patterns at full strength (lines 1.2–1.5:1 against their page) fought the
// messages for attention. A flat veil of a slightly tinted base colour over
// the pattern brings the lines down to about 1.07–1.09:1 — still there, but
// quiet — and keeps a white bubble at 1.10:1 or more against the page, so it
// stands apart. (Measured, 9 Dec 2026; see docs/test-logs/2026-12-09.)
const veiled = (pattern: string, base: string, alpha: number) => {
  const n = parseInt(base.slice(1), 16);
  const rgba = `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${alpha})`;
  // Only the last background layer may carry a colour, so the tile's own page
  // colour is dropped from the pattern layer (the veil's base replaces it).
  return `linear-gradient(${rgba}, ${rgba}), ${pattern.replace(/,\s*#[0-9a-fA-F]{3,8}\s*$/, '')}, ${base}`;
};
const closed = (pts: number[][]) => pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join('') + 'Z';
const polygon = (cx: number, cy: number, r: number, n: number, rot = 0) =>
  closed([...Array(n)].map((_, i) => { const a = rot + (i * 2 * Math.PI) / n; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; }));
const starPath = (cx: number, cy: number, R: number, r: number, n: number, rot = -Math.PI / 2) =>
  closed([...Array(2 * n)].map((_, i) => { const a = rot + (i * Math.PI) / n, q = i % 2 ? r : R; return [cx + q * Math.cos(a), cy + q * Math.sin(a)]; }));
const strokePath = (color: string, d: string, w = 1.2) => `<path d='${d}' fill='none' stroke='${color}' stroke-width='${w}' stroke-linejoin='round'/>`;
const atPoints = (pts: number[][], f: (x: number, y: number) => string) => pts.map(([x, y]) => f(x, y)).join('');
// 8-point stars (two squares) on a grid, joined into a lattice.
function geoKhatam(c: string, bg: string) {
  const W = 64, h = 16 * Math.SQRT2;
  const one = (x: number, y: number) => polygon(x, y, h, 4, Math.PI / 4) + polygon(x, y, h, 4, 0) + polygon(x, y, 5, 8, Math.PI / 8);
  const d = atPoints([[0, 0], [W, 0], [0, W], [W, W], [W / 2, W / 2]], one) + `M${W / 2} 0V${W / 2 - h}M${W / 2} ${W / 2 + h}V${W}M0 ${W / 2}H${W / 2 - h}M${W / 2 + h} ${W / 2}H${W}`;
  return svgTile(W, W, strokePath(c, d), bg);
}
// Octagons with an 8-point star in each.
function geoGirih(c: string, bg: string) {
  const W = 72, R = W / 2 / Math.cos(Math.PI / 8);
  const one = (x: number, y: number) => polygon(x, y, R, 8, Math.PI / 8) + starPath(x, y, R * 0.78, R * 0.42, 8, Math.PI / 8);
  return svgTile(W, W, strokePath(c, atPoints([[W / 2, W / 2], [0, 0], [W, 0], [0, W], [W, W]], one)), bg);
}
// 6-point stars on a hexagon grid.
function geoHexagram(c: string, bg: string) {
  const r = 22, W = +(r * Math.sqrt(3)).toFixed(2), H = r * 3;
  const one = (x: number, y: number) => polygon(x, y, r, 6, Math.PI / 6) + starPath(x, y, r * 0.8, r * 0.46, 6);
  return svgTile(W, H, strokePath(c, atPoints([[W / 2, H / 2], [0, 0], [W, 0], [0, H], [W, H]], one)), bg);
}
// Overlapping circles (petals).
function geoPetals(c: string, bg: string) {
  const W = 48, r = W / 2;
  const d = atPoints([[0, 0], [W, 0], [0, W], [W, W], [W / 2, W / 2], [W / 2, 0], [0, W / 2], [W, W / 2], [W / 2, W]], (x, y) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`);
  return svgTile(W, W, strokePath(c, d, 1), bg);
}

// thumb: what the picker's small square shows, when the full-size tile
// would only show a blurry corner there.
export const CHAT_WALLPAPERS: { id: string; label: string; css: string; swatch: string; thumb?: string }[] = [
  // Flat colours (9 Dec 2026): one solid shade each — no glow, no gradient —
  // so the thread is light to draw and the bubbles stand out. A chat saved as
  // "frosted" or an unknown id shows "soft".
  { id: 'soft', label: 'Soft', swatch: '#f5f2fb', css: '#f5f2fb' },
  { id: 'doodle', label: 'Doodle', swatch: '#ece6dc', css: veiled(`${DOODLE} 0 0 / 140px 140px repeat, #efeae2`, '#ece6dc', 0.65) },
  { id: 'plain', label: 'Plain', swatch: '#f4f4f5', css: '#f4f4f5' },
  { id: 'mint', label: 'Mint', swatch: '#e6f4ec', css: '#e6f4ec' },
  { id: 'sky', label: 'Sky', swatch: '#e6eff9', css: '#e6eff9' },
  { id: 'blush', label: 'Blush', swatch: '#faeaee', css: '#faeaee' },
  { id: 'lavender', label: 'Lavender', swatch: '#ece7fa', css: '#ece7fa' },
  { id: 'sand', label: 'Sand', swatch: '#f5eee0', css: '#f5eee0' },
  { id: 'slate', label: 'Slate', swatch: '#e8ecf1', css: '#e8ecf1' },
  // Patterns (29 Nov 2026), in the style the user sent: a maze outline and
  // organic "Turing" lines (seamless tiles in public/chat-wallpapers, drawn
  // from a reaction-diffusion run, not stock images), and Arabic geometric
  // outlines drawn as SVG here.
  ...([
    // id, label, the tile's own page colour, tile size, the veil's base, its strength
    ['maze-green', 'Maze Green', '#ffffff', 420, '#e6f4ec', 0.75],
    ['maze-grey', 'Maze Grey', '#f8f9fb', 420, '#eceef2', 0.7],
    ['maze-orange', 'Maze Orange', '#fffaf5', 420, '#fbeee2', 0.75],
    ['maze-night', 'Maze Night', '#172238', 420, '#172238', 0.75],
    ['organic-beige', 'Organic Beige', '#fbfaf8', 300, '#f3eee6', 0.65],
    ['organic-grey', 'Organic Grey', '#f7f8fa', 300, '#eceef2', 0.55],
    ['organic-mint', 'Organic Mint', '#f3faf6', 300, '#e6f4ec', 0.55],
    ['organic-lavender', 'Organic Lavender', '#f8f5ff', 300, '#efeafb', 0.6]
  ] as const).map(([id, label, bg, size, base, alpha]) => ({
    id,
    label,
    swatch: base,
    css: veiled(`url("/chat-wallpapers/${id}.png") 0 0 / ${size}px ${size}px repeat, ${bg}`, base, alpha),
    thumb: veiled(`url("/chat-wallpapers/${id}.png") 0 0 / ${size / 3}px ${size / 3}px repeat, ${bg}`, base, alpha)
  })),
  { id: 'khatam', label: 'Khatam', swatch: '#f5eee0', css: veiled(geoKhatam('#e2d6c3', '#faf6ef'), '#f5eee0', 0.7) },
  { id: 'girih', label: 'Girih', swatch: '#e8ecf1', css: veiled(geoGirih('#dde2e9', '#f7f9fb'), '#e8ecf1', 0.6) },
  { id: 'hexagram', label: 'Hexagram', swatch: '#e6f4ec', css: veiled(geoHexagram('#cbe5d6', '#f2faf5'), '#e6f4ec', 0.65) },
  { id: 'petals', label: 'Petals', swatch: '#faeaee', css: veiled(geoPetals('#f1d2d8', '#fdf5f6'), '#faeaee', 0.7) }
];
export const wallpaperCss = (id?: string | null) => (CHAT_WALLPAPERS.find((w) => w.id === id) || CHAT_WALLPAPERS[0]).css;

/**
 * The wallpaper of a chat that has none picked: Hexagram, in every Appearance theme but
 * Stone & Olive, which has its own doodle ("soft" there, stoneOlive.css).
 */
const defaultWallpaper = () => (document.documentElement.dataset.bg === 'stone' ? 'soft' : 'hexagram');
export function useDefaultWallpaper(): string {
  const [id, setId] = useState(defaultWallpaper);
  useEffect(() => {
    const read = () => setId(defaultWallpaper());
    window.addEventListener(THEME_CHANGE_EVENT, read);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, read);
  }, []);
  return id;
}

export const WallpaperPicker: React.FC<{ token: string; roomId: number; current?: string | null; onChanged: () => void }> = ({ token, roomId, current, onChanged }) => {
  const [forAll, setForAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const pick = async (id: string) => {
    setBusy(true);
    try {
      await fetch(apiUrl(`/api/chat/rooms/${roomId}/wallpaper`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ wallpaper: id, forAll })
      });
      onChanged();
    } finally {
      setBusy(false);
    }
  };
  const usual = useDefaultWallpaper();
  const shown = current || usual;
  const on = CHAT_WALLPAPERS.some((w) => w.id === shown) ? shown : CHAT_WALLPAPERS[0].id;
  return (
    <div className="px-4 py-3">
      <div className="text-xs font-semibold uppercase text-slate-400 mb-2 flex items-center gap-2">
        Chat wallpaper {busy && <Loader2 className="w-3 h-3 animate-spin" />}
      </div>
      <div className="grid grid-cols-5 gap-2">
        {CHAT_WALLPAPERS.map((w) => (
          <button
            key={w.id}
            type="button"
            disabled={busy}
            onClick={() => void pick(w.id)}
            title={w.label}
            className={`h-14 rounded-xl border ${on === w.id ? 'ring-2 ring-offset-1 ring-violet-500 border-transparent' : 'border-slate-200'}`}
            style={{ background: w.thumb || w.css }}
            aria-label={`${w.label} wallpaper`}
          />
        ))}
      </div>
      <label className="mt-2 flex items-center gap-2 text-xs text-slate-600">
        <input type="checkbox" checked={forAll} onChange={(e) => setForAll(e.target.checked)} /> Use for all my chats
      </label>
    </div>
  );
};

// ---- Message menu ---------------------------------------------------------------
export const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
// The six in the reaction row: the ones this device used last first, then the usual ones.
const quickReactions = () => [...new Set([...readRecent(), ...QUICK_REACTIONS])].slice(0, QUICK_REACTIONS.length);
const UNSEND_WINDOW_MS = 48 * 60 * 60 * 1000;
const EDIT_WINDOW_MS = 15 * 60 * 1000;

export const MessageMenu: React.FC<{
  token: string;
  msg: ChatMessage;
  meId: number;
  // Group / community admin: may delete anyone's message for everyone.
  isRoomAdmin: boolean;
  onReply: () => void;
  // Own text messages, within 15 minutes of sending.
  onEdit: () => void;
  onForward: () => void;
  // Message info (Module Access -> Chat: message info): an own message, who has seen it.
  onInfo?: () => void;
  // Pinned for everyone in the chat (up to 3) — or taken off.
  isPinned: boolean;
  onPin: () => void;
  onUnpin: () => void;
  // Starred: this account's own bookmark of the message.
  onStarred: (starred: boolean) => void;
  // Translate (Module Access -> Chat: translate messages): shown only when allowed.
  onTranslate?: () => void;
  onTranscribe?: () => void;
  // Save this photo / file; and, in a set of photos sent together, save / forward / delete all of them (their ids).
  onSave?: () => void;
  onSaveAll?: () => void;
  onForwardAll?: () => void;
  setIds?: number[];
  // Select several messages (Module Access -> Chat: select several messages): shown only when allowed.
  onSelect?: () => void;
  // Report to HR (Module Access -> Chat: report a message): shown only when allowed, never on your own message.
  onReport?: () => void;
  // "Message <name>" (Module Access -> Chat: message a group member): someone else's message in a group.
  onMessageSender?: () => void;
  // "Reply privately": the sender's one-to-one chat with this message quoted (same switch).
  onReplyPrivately?: () => void;
  // The ☺ beside a message (computer): only the reactions (and + for every emoji), no actions.
  reactOnly?: boolean;
  // Computer: where to open it beside the message (right-click point / the ⌄ button). Absent = the popup.
  at?: { x: number; y: number } | null;
  onClose: () => void;
  onReacted: (reactions: ChatReaction[]) => void;
  onHidden: (ids: number[]) => void;
  onUnsent: (ids: number[]) => void;
  confirm: (message: string) => Promise<boolean>;
}> = ({ token, msg, meId, isRoomAdmin, onReply, onEdit, onForward, onInfo, isPinned, onPin, onUnpin, onStarred, onTranslate, onTranscribe, onSave, onSaveAll, onForwardAll, setIds = [], onSelect, onReport, onMessageSender, onReplyPrivately, reactOnly, at, onClose, onReacted, onHidden, onUnsent, confirm }) => {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  // The "+" after the six quick reactions: any emoji.
  const [moreReactions, setMoreReactions] = useState(false);
  const [quick] = useState(quickReactions);
  const mine = msg.sender_id === meId;
  const unsent = !!msg.unsent_at;
  const canUnsend = !unsent && ((mine && Date.now() - new Date(msg.created_at).getTime() < UNSEND_WINDOW_MS) || isRoomAdmin);
  const canEdit = mine && !unsent && (msg.message_type === 'text' || ((msg.message_type === 'image' || msg.message_type === 'file') && !!String(msg.content || '').trim())) && Date.now() - new Date(msg.created_at).getTime() < EDIT_WINDOW_MS;
  const myReaction = (msg.reactions || []).find((r) => r.user_id === meId)?.emoji;
  const call = async (key: string, path: string, body?: any) => {
    setBusy(key);
    setError('');
    try {
      const res = await fetch(apiUrl(path), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body || {})
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Something went wrong');
      return data;
    } catch (e: any) {
      setError(e.message);
      return null;
    } finally {
      setBusy('');
    }
  };
  // A photo of a set: all of them, or only this one? Null = changed their mind.
  const whichToDelete = async (one: string, several: string): Promise<number[] | null> => {
    if (setIds.length < 2) return (await confirm(one)) ? [msg.id] : null;
    const pick = await choiceDialog(several, [{ key: 'all', label: `All ${setIds.length} photos` }, { key: 'one', label: 'Only this photo' }], { title: 'Delete photos', tone: 'danger' });
    return pick === 'all' ? [...setIds] : pick === 'one' ? [msg.id] : null;
  };
  const reactWith = async (e: string) => {
    rememberEmoji(e);
    const data = await call(`react${e}`, `/api/chat/messages/${msg.id}/react`, { emoji: e });
    if (data) {
      onReacted(data.reactions || []);
      onClose();
    }
  };
  // On a computer the menu opens beside the message (right-click point or the ⌄ button), like WhatsApp:
  // the reactions on top, the actions under them, the chat still visible behind (15 Dec 2026). On a phone
  // (long-press) it stays the popup.
  const anchored = !!at && typeof window !== 'undefined' && window.innerWidth >= 768 && !!window.matchMedia?.('(pointer: fine)').matches;
  const item = (key: string, icon: React.ReactNode, label: string, onClick: () => void, danger = false) => (
    <button
      key={key}
      type="button"
      role={anchored ? 'menuitem' : undefined}
      disabled={!!busy}
      onClick={onClick}
      className={`w-full flex items-center gap-3 text-sm text-left hover:bg-black/5 disabled:opacity-50 ${anchored ? 'px-4 py-2' : 'px-4 py-3'} ${danger ? 'text-rose-600' : 'text-slate-800'}`}
    >
      {busy === key ? <Loader2 className="w-4 h-4 animate-spin" /> : icon} {label}
    </button>
  );
  const preview = unsent ? 'This message was deleted' : wordsOf(msg) || (msg.message_type === 'image' ? '📷 Photo' : msg.message_type === 'video' ? '🎥 Video' : msg.message_type === 'audio' ? '🎤 Voice message' : `📎 ${msg.attachment_filename || 'File'}`);
  const reactionBar = !unsent && (
    <div className={`flex items-center justify-between gap-1 rounded-full px-2 py-1.5 ${anchored ? 'liquid-glass liquid-glass-in' : 'liquid-glass-inset'}`} data-testid="message-reactions">
      {quick.map((e) => (
        <button
          key={e}
          type="button"
          disabled={!!busy}
          onClick={() => void reactWith(e)}
          className={`${anchored ? 'w-9 h-9 text-[22px]' : 'w-10 h-10 text-2xl'} rounded-full leading-none flex items-center justify-center transition-transform hover:scale-110 ${myReaction === e ? 'bg-violet-100 ring-1 ring-violet-300' : ''}`}
          aria-label={`React ${e}`}
        >
          {e}
        </button>
      ))}
      <button
        type="button"
        disabled={!!busy}
        onClick={() => setMoreReactions((v) => !v)}
        className={`${anchored ? 'w-9 h-9' : 'w-10 h-10'} rounded-full text-xl leading-none flex items-center justify-center hover:bg-black/10 ${moreReactions ? 'bg-black/10' : ''}`}
        aria-label="More reactions"
        aria-expanded={moreReactions}
        title="More reactions"
        data-testid="more-reactions"
      >
        +
      </button>
    </div>
  );
  const moreBox = !unsent && moreReactions && (
    <div className={anchored ? 'liquid-glass liquid-glass-in rounded-[24px]' : ''}>
      {/* Whiter than the glass alone, so the emoji stand out from the chat behind. */}
      <EmojiPicker label="reaction" className={anchored ? 'rounded-[23px] bg-white/80 p-3' : ''} onPick={(e) => void reactWith(e)} />
    </div>
  );
  // WhatsApp's order: everyday actions first, Report and Delete last, under a line.
  const main = [
    !unsent &&
      !!onInfo &&
      item('info', <Info className="w-4 h-4" />, 'Info', () => {
        onInfo();
        onClose();
      }),
    !unsent &&
      item('reply', <Reply className="w-4 h-4" />, 'Reply', () => {
        onReply();
        onClose();
      }),
    !mine &&
      !unsent &&
      onReplyPrivately &&
      item('reply-private', <UserRound className="w-4 h-4" />, 'Reply privately', () => {
        onReplyPrivately();
        onClose();
      }),
    !mine &&
      onMessageSender &&
      item('message-sender', <MessageSquareText className="w-4 h-4" />, `Message ${msg.sender_name || 'them'}`, () => {
        onMessageSender();
        onClose();
      }),
    !unsent &&
      !!msg.content &&
      msg.message_type !== 'sticker' &&
      item('copy', <Copy className="w-4 h-4" />, 'Copy', () => {
        void navigator.clipboard?.writeText(msg.content || '').catch(() => {});
        onClose();
      }),
    !unsent &&
      !!onSave &&
      item('save', <Download className="w-4 h-4" />, `Save ${msg.message_type === 'image' ? 'photo' : msg.message_type === 'video' ? 'video' : 'file'}${canAskWhere() ? ' as…' : ''}`, () => {
        onSave();
        onClose();
      }),
    !unsent &&
      !!onSaveAll &&
      item('save-all', <FolderDown className="w-4 h-4" />, `Save all ${setIds.length} photos${canAskWhere() ? '…' : ''}`, () => {
        onSaveAll();
        onClose();
      }),
    !unsent &&
      !!onForwardAll &&
      item('forward-all', <ForwardIcon className="w-4 h-4" />, `Forward all ${setIds.length} photos`, () => {
        onForwardAll();
        onClose();
      }),
    !unsent &&
      item('forward', <ForwardIcon className="w-4 h-4" />, onForwardAll ? 'Forward this photo' : 'Forward', () => {
        onForward();
        onClose();
      }),
    !unsent &&
      (isPinned
        ? item('unpin', <PinOff className="w-4 h-4" />, 'Unpin', async () => {
            setBusy('unpin');
            try {
              const res = await fetch(apiUrl(`/api/chat/messages/${msg.id}/pin`), { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
              if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not unpin');
              onUnpin();
              onClose();
            } catch (e: any) {
              setError(e.message);
            } finally {
              setBusy('');
            }
          })
        : item('pin', <Pin className="w-4 h-4" />, 'Pin', () => {
            onPin();
            onClose();
          })),
    !unsent &&
      item('star', <Star className={`w-4 h-4 ${msg.starred ? 'fill-amber-400 text-amber-500' : ''}`} />, msg.starred ? 'Unstar' : 'Star', async () => {
        const data = await call('star', `/api/chat/messages/${msg.id}/star`, { starred: !msg.starred });
        if (data) {
          onStarred(!!data.starred);
          onClose();
        }
      }),
    canEdit &&
      item('edit', <EditIcon className="w-4 h-4" />, 'Edit', () => {
        onEdit();
        onClose();
      }),
    !!onSelect &&
      item('select', <CheckSquare className="w-4 h-4" />, 'Select', () => {
        onSelect();
        onClose();
      }),
    !unsent &&
      !!onTranslate &&
      !!msg.content &&
      !['location', 'contact', 'sticker'].includes(msg.message_type) &&
      item('translate', <Languages className="w-4 h-4" />, 'Translate', () => {
        onTranslate();
        onClose();
      }),
    !unsent &&
      !!onTranscribe &&
      msg.message_type === 'audio' &&
      !!msg.has_attachment &&
      item('transcribe', <Languages className="w-4 h-4" />, 'Transcribe', () => {
        onTranscribe();
        onClose();
      })
  ].filter(Boolean);
  const last = [
    !!onReport &&
      !mine &&
      !unsent &&
      msg.message_type !== 'system' &&
      item('report', <Flag className="w-4 h-4" />, 'Report to HR', () => {
        onReport();
        onClose();
      }),
    item('hide', <Trash2 className="w-4 h-4" />, 'Delete for me', async () => {
      const ids = await whichToDelete('Delete this message for you? Others still see it.', 'Delete for you? Others still see them.');
      if (!ids) return;
      if (await call('hide', '/api/chat/messages/hide', { messageIds: ids })) {
        onHidden(ids);
        onClose();
      }
    }, true),
    canUnsend &&
      item('unsend', <Ban className="w-4 h-4" />, mine ? 'Delete for everyone (unsend)' : 'Delete for everyone (as admin)', async () => {
        const ids = await whichToDelete(
          'Delete this message for everyone? It is replaced by "This message was deleted".',
          'Delete for everyone? They are replaced by "This message was deleted".'
        );
        if (!ids) return;
        const gone: number[] = [];
        for (const id of ids) {
          if (!(await call('unsend', `/api/chat/messages/${id}/unsend`))) break; // the reason is shown in the menu
          gone.push(id);
        }
        if (gone.length) onUnsent(gone);
        if (gone.length === ids.length) onClose();
      }, true)
  ].filter(Boolean);
  const note = mine && !unsent && (!canEdit || !canUnsend) && (
    <p className={`text-[11px] text-slate-500 ${anchored ? 'px-4 pt-1 pb-2' : ''}`}>
      {(msg.message_type === 'text' || !!String(msg.content || '').trim()) && mine && !canEdit ? 'A message can be edited within 15 minutes of sending. ' : ''}
      {!canUnsend ? 'Delete for everyone is only possible within 48 hours.' : ''}
    </p>
  );
  const errorBox = error && <div className={`text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700 ${anchored ? 'mx-2 mb-2' : ''}`}>{error}</div>;

  // Placed beside the pointer, kept inside the window: with no room below it opens upwards (so the message
  // box stays free); with no room either way it is moved up just enough, and scrolls if the window is shorter.
  const boxRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!anchored || !at || !boxRef.current) return;
    const W = boxRef.current.offsetWidth;
    const H = boxRef.current.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = at.x + W + 8 > vw ? Math.max(8, at.x - W) : at.x;
    const typing = document.querySelector('[data-chat-pane] textarea')?.getBoundingClientRect();
    const floor = typing && typing.top > at.y ? typing.top : vh;
    const top = at.y + H + 8 <= floor ? at.y : at.y - H >= 8 ? at.y - H : Math.max(8, vh - H - 8);
    setPos({ left, top });
  }, [anchored, at, moreReactions, error]);
  // Esc, or the window being resized / the chat scrolled, closes it (like WhatsApp).
  useEffect(() => {
    if (!anchored) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy && !document.querySelector('.liquid-glass-backdrop')) onClose();
    };
    const onResize = () => !busy && onClose();
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [anchored, busy, onClose]);

  if (anchored) {
    return createPortal(
      <div
        className="fixed inset-0 z-[85]"
        data-testid="message-menu-anchored"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && !busy) onClose();
        }}
        // A wheel outside the menu (the chat behind) closes it; inside — the emoji list — it just scrolls.
        onWheel={(e) => {
          if (!busy && !boxRef.current?.contains(e.target as Node)) onClose();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          if (e.target === e.currentTarget && !busy) onClose();
        }}
      >
        <div ref={boxRef} className={`fixed ${moreReactions ? 'w-[352px]' : 'w-[268px]'} max-h-[calc(100dvh-16px)] flex flex-col gap-2`} style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: 0 }}>
          <div className="w-[268px] self-center">{reactionBar}</div>
          {moreBox}
          {reactOnly || moreReactions ? (
            errorBox
          ) : (
            <div className="liquid-glass liquid-glass-in rounded-2xl min-h-0 overflow-x-hidden overflow-y-auto py-1.5" role="menu" aria-label="Message actions">
              {main}
              {main.length > 0 && <div className="my-1 mx-3 border-t border-slate-200/70" />}
              {last}
              {note}
              {errorBox}
            </div>
          )}
        </div>
      </div>,
      document.body
    );
  }

  return (
    <Popup title="Message" icon={<Smile className="w-4 h-4" />} size="md" onClose={busy ? () => {} : onClose}>
      <div className="space-y-3 text-left">
        {/* line-clamp on an inner box: with padding on the same box, the next line showed through the bottom padding. */}
        <div className="liquid-glass-inset rounded-[20px] px-3 py-2 text-xs text-slate-600">
          <div className="line-clamp-2">
            <span className="font-semibold text-slate-800">{mine ? 'You' : msg.sender_name}: </span>
            {preview}
          </div>
        </div>
        {reactionBar}
        {moreBox}
        <div className="liquid-glass-inset rounded-[20px] overflow-hidden divide-y divide-slate-200/60">
          {main}
          {last}
        </div>
        {note}
        {errorBox}
      </div>
    </Popup>
  );
};

// ---- Reactions under a bubble ---------------------------------------------------
export const ReactionChips: React.FC<{ reactions?: ChatReaction[]; meId: number; mine: boolean; onOpen: () => void }> = ({ reactions, meId, mine, onOpen }) => {
  if (!reactions || !reactions.length) return null;
  const counts = new Map<string, number>();
  for (const r of reactions) counts.set(r.emoji, (counts.get(r.emoji) || 0) + 1);
  const iReacted = reactions.some((r) => r.user_id === meId);
  return (
    <button
      type="button"
      onClick={onOpen}
      className={`-mt-1.5 relative z-[1] inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-white border text-xs shadow-sm ${iReacted ? 'border-violet-200' : 'border-slate-200'} ${mine ? 'mr-2' : 'ml-2'}`}
      aria-label="Reactions"
    >
      {[...counts.keys()].slice(0, 3).map((e) => (
        <span key={e} className="leading-none">{e}</span>
      ))}
      {reactions.length > 1 && <span className="ml-0.5 text-[10px] text-slate-500">{reactions.length}</span>}
    </button>
  );
};

export const ReactionsWho: React.FC<{ token: string; msg: ChatMessage; meId: number; onClose: () => void; onReacted: (r: ChatReaction[]) => void }> = ({ token, msg, meId, onClose, onReacted }) => {
  const [busy, setBusy] = useState(false);
  const removeMine = async () => {
    setBusy(true);
    try {
      const res = await fetch(apiUrl(`/api/chat/messages/${msg.id}/react`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ emoji: null })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        onReacted(data.reactions || []);
        onClose();
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <Popup title={`${(msg.reactions || []).length} reaction${(msg.reactions || []).length === 1 ? '' : 's'}`} icon={<Smile className="w-4 h-4" />} size="md" onClose={onClose}>
      <div className="liquid-glass-inset rounded-[20px] divide-y divide-slate-200/60 text-left">
        {(msg.reactions || []).map((r) => (
          <div key={r.user_id} className="flex items-center justify-between px-4 py-2.5 text-sm">
            <div>
              <div className="font-medium text-slate-800">{r.user_id === meId ? 'You' : r.name}</div>
              {r.user_id === meId && (
                <button type="button" disabled={busy} onClick={() => void removeMine()} className="text-[11px] text-slate-500 underline">
                  Tap to remove
                </button>
              )}
            </div>
            <span className="text-2xl leading-none">{r.emoji}</span>
          </div>
        ))}
      </div>
    </Popup>
  );
};

// ---- Chat profile ---------------------------------------------------------------
export interface ChatProfile {
  room: {
    id: number;
    type: string;
    title: string | null;
    created_at: string;
    description?: string;
    created_by_name?: string | null;
    info_admins_only?: boolean;
    send_admins_only?: boolean;
    disappear_seconds?: number;
    // Only for group admins.
    invite_code?: string | null;
    // Group join controls (admins only): when the link stops working, whether joining needs approval, how many wait.
    invite_expires_at?: string | null;
    join_approval?: boolean;
    pending_join_requests?: number;
    // Department / project group: where its people come from (everyone sees the name; admins also get the id).
    link_type?: 'department' | 'project' | null;
    link_name?: string | null;
    link_id?: number | null;
  };
  links?: { message_id: number; url: string; created_at: string; sender_name: string }[];
  person: null | { id: number; name: string; username: string; about: string; email: string; phone: string; extension_no?: string; designation: string; department: string; branch: string; employee_id: string };
  commonGroups: (Pick<ChatRoom, 'id' | 'type' | 'has_avatar' | 'avatar_version'> & { title: string | null })[];
  media: { id: number; message_type: 'image' | 'file' | 'audio' | 'video'; attachment_filename: string | null; content?: string | null; created_at: string; sender_id?: number; sender_name: string; payload?: string | null; is_forwarded?: unknown }[];
  starredCount?: number;
}

export function useChatProfile(token: string, roomId: number | null, tick: number): ChatProfile | null {
  const [data, setData] = useState<ChatProfile | null>(null);
  useEffect(() => {
    if (!roomId) return;
    let off = false;
    setData(null);
    fetch(apiUrl(`/api/chat/rooms/${roomId}/profile`), { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => !off && setData(d))
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [token, roomId, tick]);
  return data;
}

// Name, About and the directory-safe work details (Employee Directory shows
// the same to everyone).
export const PersonDetails: React.FC<{ person: NonNullable<ChatProfile['person']> }> = ({ person }) => {
  const rows: [React.ReactNode, string, string | null][] = [
    [<Briefcase className="w-4 h-4" />, [person.designation, person.department].filter(Boolean).join(' · '), null],
    [<Building2 className="w-4 h-4" />, person.branch, null],
    [<IdCard className="w-4 h-4" />, person.employee_id ? `ID ${person.employee_id}` : '', null],
    [<Mail className="w-4 h-4" />, person.email, person.email ? `mailto:${person.email}` : null],
    [<Phone className="w-4 h-4" />, person.phone, person.phone ? `tel:${person.phone}` : null],
    [<PhoneCall className="w-4 h-4" />, person.extension_no ? `Ext. ${person.extension_no}` : '', null]
  ];
  return (
    <div className="px-4 py-3 space-y-2">
      <div>
        <div className="text-xs font-semibold uppercase text-slate-400">About</div>
        <div className="text-sm text-slate-800 mt-0.5">{person.about || <span className="text-slate-400">Hey there! I am using Credence Chat.</span>}</div>
      </div>
      {rows
        .filter(([, v]) => !!v)
        .map(([icon, v, href], i) => (
          <div key={i} className="flex items-center gap-3 text-sm text-slate-700">
            <span className="text-slate-400">{icon}</span>
            {href ? (
              <a href={href} className="text-blue-700 hover:underline break-all">{v}</a>
            ) : (
              <span className="break-words">{v}</span>
            )}
          </div>
        ))}
    </div>
  );
};

export const SharedMedia: React.FC<{
  media: ChatProfile['media'];
  links?: ChatProfile['links'];
  renderImage: (id: number) => React.ReactNode;
  onOpenFile: (id: number) => void;
}> = ({ media, links = [], renderImage, onOpenFile }) => {
  const [tab, setTab] = useState<'media' | 'docs' | 'links'>('media');
  // A short preview (two rows of photos, a few files / links) with "See all", so the info isn't one long scroll of photos.
  const [all, setAll] = useState(false);
  const images = media.filter((m) => m.message_type === 'image');
  const docs = media.filter((m) => m.message_type !== 'image');
  const cap = (n: number) => (all ? Infinity : n);
  const total = tab === 'media' ? images.length : tab === 'docs' ? docs.length : links.length;
  const shownCap = tab === 'media' ? 6 : 4;
  return (
    <div className="px-4 py-3">
      <div className="flex items-center justify-between mb-2">
        <div className="text-xs font-semibold uppercase text-slate-400">Media, files and voice</div>
        <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-[11px] font-semibold">
          {(['media', 'docs', 'links'] as const).map((k) => (
            <button key={k} type="button" onClick={() => { setTab(k); setAll(false); }} className={`px-2 py-0.5 rounded-md ${tab === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>
              {k === 'media' ? `Photos ${images.length}` : k === 'docs' ? `Files ${docs.length}` : `Links ${links.length}`}
            </button>
          ))}
        </div>
      </div>
      {tab === 'links' ? (
        links.length ? (
          <div className="space-y-1">
            {links.slice(0, cap(4)).map((l, i) => (
              <a
                key={`${l.message_id}-${i}`}
                href={/^https?:\/\//i.test(l.url) ? l.url : `https://${l.url}`}
                target="_blank"
                rel="noopener noreferrer"
                className="block px-2 py-1.5 rounded-lg hover:bg-slate-50"
              >
                <div className="text-sm text-blue-600 truncate">{l.url}</div>
                <div className="text-[11px] text-slate-400">{l.sender_name} · {formatDate(l.created_at)}</div>
              </a>
            ))}
          </div>
        ) : (
          <p className="text-xs text-slate-400 py-2">No links yet.</p>
        )
      ) : tab === 'media' ? (
        images.length ? (
          <div className="grid grid-cols-3 gap-1.5">
            {images.slice(0, cap(6)).map((m) => (
              <div key={m.id} className="aspect-square overflow-hidden rounded-lg bg-slate-100 [&_img]:w-full [&_img]:h-full [&_img]:max-w-none [&_img]:max-h-none [&_img]:object-cover">
                {renderImage(m.id)}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-slate-400 py-2 flex items-center gap-1.5"><ImageIcon className="w-3.5 h-3.5" /> No photos yet.</p>
        )
      ) : docs.length ? (
        <div className="space-y-1">
          {docs.slice(0, cap(4)).map((m) => (
            <button key={m.id} type="button" onClick={() => onOpenFile(m.id)} className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-slate-50 text-left">
              {m.message_type === 'audio' ? <Mic className="w-4 h-4 text-slate-400 shrink-0" /> : <FileText className="w-4 h-4 text-slate-400 shrink-0" />}
              <div className="min-w-0">
                <div className="text-sm text-slate-800 truncate">{m.message_type === 'audio' ? 'Voice message' : m.attachment_filename || (m.message_type === 'video' ? 'Video' : 'File')}</div>
                <div className="text-[11px] text-slate-400">{m.sender_name} · {formatDate(m.created_at)}</div>
              </div>
            </button>
          ))}
        </div>
      ) : (
        <p className="text-xs text-slate-400 py-2">No files yet.</p>
      )}
      {total > shownCap && (
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-2 text-xs font-semibold hover:underline" style={{ color: 'var(--g-accent, #7f00ff)' }} data-testid="media-see-all">
          {all ? 'Show less' : `See all ${total}`}
        </button>
      )}
    </div>
  );
};

export const CommonGroups: React.FC<{ token: string; groups: ChatProfile['commonGroups']; onOpen: (id: number) => void }> = ({ token, groups, onOpen }) =>
  groups.length ? (
    <div className="px-4 py-3">
      <div className="text-xs font-semibold uppercase text-slate-400 mb-1">{groups.length} group{groups.length === 1 ? '' : 's'} in common</div>
      {groups.map((g) => (
        <button key={g.id} type="button" onClick={() => onOpen(g.id)} className="w-full flex items-center gap-3 py-2 text-left hover:bg-slate-50 rounded-lg px-1">
          <GroupAvatar token={token} room={g} color={avatarColorFor(g.title || 'Group')} className="w-8 h-8" iconClass="w-4 h-4" />
          <span className="text-sm text-slate-800 truncate">{g.title || 'Group'}</span>
        </button>
      ))}
    </div>
  ) : null;

// One's own "About" line (shown on one's chat profile to others).
export const MyAboutPopup: React.FC<{ token: string; onClose: () => void; privacyEnabled?: boolean; onPrivacyChanged?: () => void }> = ({ token, onClose, privacyEnabled, onPrivacyChanged }) => {
  // Last seen & privacy (Module Access -> Chat: last seen & privacy): each choice saves as it is flipped.
  const [priv, setPriv] = useState<{ hideLastSeen: boolean; receiptsOff: boolean } | null>(null);
  useEffect(() => {
    if (!privacyEnabled) return;
    fetch(apiUrl('/api/chat/me/privacy'), { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setPriv({ hideLastSeen: !!d.hideLastSeen, receiptsOff: !!d.receiptsOff }))
      .catch(() => {});
  }, [token, privacyEnabled]);
  const setPrivacy = async (patch: Partial<{ hideLastSeen: boolean; receiptsOff: boolean }>) => {
    const before = priv;
    setPriv((p) => (p ? { ...p, ...patch } : p)); // the tick moves at once; put back if the server says no
    try {
      const res = await fetch(apiUrl('/api/chat/me/privacy'), { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(patch) });
      if (!res.ok) throw new Error('no');
      const d = await res.json();
      setPriv({ hideLastSeen: !!d.hideLastSeen, receiptsOff: !!d.receiptsOff });
      onPrivacyChanged?.();
    } catch {
      setPriv(before);
    }
  };
  const [about, setAbout] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    fetch(apiUrl('/api/chat/me/about'), { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : { about: '' }))
      .then((d) => {
        setAbout(d.about || '');
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, [token]);
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(apiUrl('/api/chat/me/about'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ about })
      });
      if (!res.ok) throw new Error('Could not save');
      onClose();
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <Popup
      title="My chat profile"
      icon={<Pencil className="w-4 h-4" />}
      size="md"
      onClose={busy ? () => {} : onClose}
      footer={
        <>
          <button type="button" className={ghostBtn} onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className={primaryBtn} onClick={() => void save()} disabled={busy || !loaded}>
            {busy && <Loader2 className="w-4 h-4 animate-spin" />} Save
          </button>
        </>
      }
    >
      <div className="space-y-2 text-left">
        <label className={labelCls}>About</label>
        <input className={inputCls.replace('text-sm', 'text-base sm:text-sm')} value={about} maxLength={140} onChange={(e) => setAbout(e.target.value)} placeholder="e.g. Site engineer, Park Riveria · Available" />
        <div className="flex flex-wrap gap-1.5">
          {['Available', 'Busy', 'At site', 'In a meeting', 'On leave'].map((s) => (
            <button key={s} type="button" onClick={() => setAbout(s)} className="px-2.5 py-1 rounded-full text-xs border border-slate-200 bg-white/70 hover:bg-white">
              {s}
            </button>
          ))}
        </div>
        <p className="text-[11px] text-slate-500">Shown to the people you chat with, on your chat profile.</p>
        {privacyEnabled && priv && (
          <div className="pt-2 mt-2 border-t border-slate-200/70 space-y-2" data-testid="chat-privacy">
            <div className="text-xs font-semibold uppercase text-slate-500">Privacy</div>
            <label className="flex items-start gap-2 text-sm text-slate-700">
              <input type="checkbox" className="mt-1" checked={priv.hideLastSeen} onChange={(e) => void setPrivacy({ hideLastSeen: e.target.checked })} data-testid="privacy-hide-seen" />
              <span>Hide my last seen and online<span className="block text-[11px] text-slate-500">Others will not see when you were online — and you will not see theirs.</span></span>
            </label>
            <label className="flex items-start gap-2 text-sm text-slate-700">
              <input type="checkbox" className="mt-1" checked={priv.receiptsOff} onChange={(e) => void setPrivacy({ receiptsOff: e.target.checked })} data-testid="privacy-receipts-off" />
              <span>Turn read receipts off<span className="block text-[11px] text-slate-500">People will not see when you have read their messages (no blue ticks) — and you will not see when they read yours. Delivered ticks stay.</span></span>
            </label>
          </div>
        )}
        {error && <div className="text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
      </div>
    </Popup>
  );
};

// ---- Forward ----------------------------------------------------------------------
// Pick up to 5 chats (or people — their direct chat is made if needed) to
// send a copy of the message to; the copies show "Forwarded".
const FORWARD_MAX = 5;
export const ForwardPopup: React.FC<{
  token: string;
  msg: ChatMessage;
  // Several selected messages (Chat: select several messages): sent together, in order, by forward-many.
  msgs?: ChatMessage[];
  meId: number;
  rooms: ChatRoom[];
  directory: ChatDirectoryUser[];
  roomName: (r: ChatRoom) => string;
  onClose: () => void;
  onDone: (text: string, roomIds: number[]) => void;
}> = ({ token, msg, msgs, meId, rooms, directory, roomName, onClose, onDone }) => {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]); // "r:<roomId>" / "u:<userId>"
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const many = !!msgs && msgs.length > 1;
  const what = many && msgs!.every((m) => m.message_type === 'image') ? 'photos' : 'messages';
  const words = q.trim().toLowerCase();
  // People already in a direct chat show as that chat, not twice.
  const withDirect = new Set(rooms.filter((r) => r.type === 'direct' && r.other_participant).map((r) => r.other_participant!.id));
  // "My notes" (message yourself) first, so keeping something for yourself is one tap.
  const roomRows = rooms.filter((r) => !words || roomName(r).toLowerCase().includes(words)).sort((a, b) => Number(!!b.is_self) - Number(!!a.is_self));
  const people = directory.filter((d) => d.id !== meId && !withDirect.has(d.id) && (!words || [d.name, d.employee_code, d.designation, d.department].some((v) => String(v || '').toLowerCase().includes(words))));
  const toggle = (key: string) =>
    setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : p.length >= FORWARD_MAX ? p : [...p, key]));
  const send = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(apiUrl(many ? '/api/chat/messages/forward-many' : `/api/chat/messages/${msg.id}/forward`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          ...(many ? { messageIds: msgs!.map((m) => m.id) } : {}),
          roomIds: picked.filter((k) => k.startsWith('r:')).map((k) => Number(k.slice(2))),
          userIds: picked.filter((k) => k.startsWith('u:')).map((k) => Number(k.slice(2)))
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not forward');
      const skipped = Number(data.skipped || 0);
      onDone(
        `Forwarded${many ? ` ${data.messages} ${what}` : ''} to ${data.forwarded} chat${data.forwarded === 1 ? '' : 's'}.${skipped ? ` ${skipped} could not be forwarded (poll, location or deleted).` : ''}`,
        data.roomIds || []
      );
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };
  const row = (key: string, avatar: React.ReactNode, title: string, sub: string) => {
    const on = picked.includes(key);
    const full = !on && picked.length >= FORWARD_MAX;
    return (
      <button key={key} type="button" onClick={() => toggle(key)} disabled={full} className={`w-full flex items-center gap-3 px-3 py-2 text-left hover:bg-black/5 ${full ? 'opacity-40' : ''}`}>
        {avatar}
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium text-slate-800 truncate">{title}</div>
          {sub && <div className="text-[11px] text-slate-500 truncate">{sub}</div>}
        </div>
        <span className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 ${on ? 'bg-violet-600 border-violet-600 text-white' : 'border-slate-300'}`}>
          {on && <Check className="w-3.5 h-3.5" />}
        </span>
      </button>
    );
  };
  const preview = wordsOf(msg) || (msg.message_type === 'image' ? '📷 Photo' : msg.message_type === 'video' ? '🎥 Video' : msg.message_type === 'audio' ? '🎤 Voice message' : `📎 ${msg.attachment_filename || 'File'}`);
  return (
    <Popup
      title={many ? `Forward ${msgs!.length} ${what}` : 'Forward message'}
      icon={<ForwardIcon className="w-4 h-4" />}
      size="md"
      onClose={busy ? () => {} : onClose}
      footer={
        <>
          <button type="button" className={ghostBtn} onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className={primaryBtn} onClick={() => void send()} disabled={busy || !picked.length}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ForwardIcon className="w-4 h-4" />} Forward{picked.length ? ` (${picked.length})` : ''}
          </button>
        </>
      }
    >
      <div className="space-y-3 text-left">
        <div className="liquid-glass-inset rounded-[20px] px-3 py-2 text-xs text-slate-600"><div className="line-clamp-2">{many ? `${msgs!.length} ${what} · ${preview}` : preview}</div></div>
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input className={`${inputCls.replace('text-sm', 'text-base sm:text-sm')} pl-9`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chats, people, ID or department" />
        </div>
        <p className="text-[11px] text-slate-500">Pick up to {FORWARD_MAX} chats · {picked.length} picked</p>
        <div className="liquid-glass-inset rounded-[20px] max-h-[45vh] overflow-y-auto py-1">
          {roomRows.length > 0 && <div className="px-3 pt-1 pb-0.5 text-[10px] font-semibold uppercase text-slate-400">Chats</div>}
          {roomRows.map((r) =>
            row(
              `r:${r.id}`,
              // A group with its own photo, as in the chat list.
              r.type !== 'direct' && r.has_avatar ? (
                <GroupAvatar token={token} room={r} color={avatarColorFor(roomName(r))} className="w-9 h-9" iconClass="w-4 h-4" />
              ) : (
                <UserAvatar
                  userId={r.type === 'direct' ? r.other_participant?.id : null}
                  name={roomName(r)}
                  token={token}
                  className="w-9 h-9 text-xs"
                  fallback={r.is_self ? <Bookmark className="w-4 h-4" /> : r.type === 'community' ? <Shield className="w-4 h-4" /> : r.type === 'group' ? <Users className="w-4 h-4" /> : undefined}
                />
              ),
              roomName(r),
              r.is_self ? 'নিজের কাছে রেখে দিন' : r.type === 'direct' ? '' : r.type === 'community' ? 'Community' : 'Group'
            )
          )}
          {people.length > 0 && <div className="px-3 pt-2 pb-0.5 text-[10px] font-semibold uppercase text-slate-400">Other people</div>}
          {people.slice(0, 60).map((d) => row(`u:${d.id}`, <UserAvatar userId={d.id} name={d.name} token={token} className="w-9 h-9 text-xs" />, d.name, [d.employee_code, d.designation, d.department].filter(Boolean).join(' · ') || d.email || ''))}
          {!roomRows.length && !people.length && <p className="px-3 py-4 text-xs text-slate-400 text-center">No match.</p>}
        </div>
        {error && <div className="text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
      </div>
    </Popup>
  );
};

// "Report to HR": pick what is wrong and add a note. HR sees the message and a few around it; the person is not told.
const REPORT_CATEGORIES: [string, string][] = [
  ['harassment', 'Harassment or abuse'],
  ['inappropriate', 'Inappropriate content'],
  ['confidential', 'Confidential information shared'],
  ['spam', 'Spam'],
  ['other', 'Something else']
];
export const ReportPopup: React.FC<{ token: string; msg: ChatMessage; onClose: () => void; onDone: (text: string) => void }> = ({ token, msg, onClose, onDone }) => {
  const [category, setCategory] = useState('harassment');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(apiUrl(`/api/chat/messages/${msg.id}/report`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ category, note })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not send the report');
      onDone(data.already ? 'You already reported this message — HR has it.' : 'Reported to HR. Thank you.');
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <Popup
      title="Report to HR"
      icon={<Flag className="w-4 h-4" />}
      size="md"
      onClose={busy ? () => {} : onClose}
      footer={
        <>
          <button type="button" className={ghostBtn} onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" data-testid="report-send" className={primaryBtn} onClick={() => void go()} disabled={busy}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Flag className="w-4 h-4" />} Send report
          </button>
        </>
      }
    >
      <div className="space-y-3 text-left">
        <div className="liquid-glass-inset rounded-[20px] px-3 py-2 text-xs text-slate-600"><div className="line-clamp-3">{msg.sender_name}: {pinPreview(msg)}</div></div>
        <label className="block text-xs font-semibold text-slate-600">
          What is wrong?
          <select data-testid="report-category" className={`${inputCls} mt-1`} value={category} onChange={(e) => setCategory(e.target.value)}>
            {REPORT_CATEGORIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        <label className="block text-xs font-semibold text-slate-600">
          Anything HR should know? (optional)
          <textarea data-testid="report-note" className={`${inputCls} mt-1 min-h-[72px]`} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <p className="text-[11px] text-slate-500">HR will see this message and up to 5 messages on each side of it, so it can be understood. The person is not told who reported.</p>
        {error && <div className="text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
      </div>
    </Popup>
  );
};

// ---- Pinned messages ------------------------------------------------------------
export interface ChatPin {
  message: ChatMessage;
  pinned_at: string;
  expires_at: string | null;
  pinned_by_name: string;
}
export const pinPreview = (m: ChatMessage) =>
  wordsOf(m) || (m.message_type === 'image' ? '📷 Photo' : m.message_type === 'video' ? '🎥 Video' : m.message_type === 'audio' ? '🎤 Voice message' : `📎 ${m.attachment_filename || 'File'}`);

// "Choose how long your pin lasts" — like WhatsApp; at most 3 per chat.
export const PinPopup: React.FC<{ token: string; msg: ChatMessage; pinnedCount: number; onClose: () => void; onDone: (text: string) => void }> = ({ token, msg, pinnedCount, onClose, onDone }) => {
  const [duration, setDuration] = useState<'24h' | '7d' | '30d'>('7d');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(apiUrl(`/api/chat/messages/${msg.id}/pin`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ duration })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not pin');
      onDone(data.replaced ? 'Pinned — the oldest pin was replaced (3 at most).' : 'Message pinned.');
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <Popup
      title="Pin message"
      icon={<Pin className="w-4 h-4" />}
      size="md"
      onClose={busy ? () => {} : onClose}
      footer={
        <>
          <button type="button" className={ghostBtn} onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className={primaryBtn} onClick={() => void go()} disabled={busy}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Pin className="w-4 h-4" />} Pin
          </button>
        </>
      }
    >
      <div className="space-y-3 text-left">
        <div className="liquid-glass-inset rounded-[20px] px-3 py-2 text-xs text-slate-600"><div className="line-clamp-2">{pinPreview(msg)}</div></div>
        <p className="text-xs text-slate-600">Choose how long the pin lasts. Everyone in the chat sees it at the top; you can unpin it any time.</p>
        <div className="liquid-glass-inset rounded-[20px] divide-y divide-slate-200/60">
          {([['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days']] as const).map(([k, label]) => (
            <label key={k} className="flex items-center justify-between px-4 py-3 text-sm text-slate-800 cursor-pointer">
              {label}
              <input type="radio" name="pin-duration" checked={duration === k} onChange={() => setDuration(k)} className="accent-violet-600 w-4 h-4" />
            </label>
          ))}
        </div>
        {pinnedCount >= 3 && <p className="text-[11px] text-amber-700">This chat already has 3 pins — the oldest one will be replaced.</p>}
        {error && <div className="text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
      </div>
    </Popup>
  );
};

// The bar under the chat header: the pinned message on show (tap to jump to
// it; each tap moves on to the next pin), with a little 1-of-3 marker.
export const PinnedBar: React.FC<{ pins: ChatPin[]; index: number; meId: number; onTap: () => void }> = ({ pins, index, meId, onTap }) => {
  if (!pins.length) return null;
  const p = pins[index % pins.length];
  return (
    <button type="button" onClick={onTap} className="w-full flex items-center gap-2.5 px-3 py-2 bg-white/90 border-b border-violet-100/70 text-left hover:bg-white">
      {pins.length > 1 && (
        <span className="flex flex-col gap-0.5 self-stretch py-0.5" aria-hidden>
          {pins.map((_, i) => (
            <span key={i} className={`w-[3px] flex-1 rounded-full ${i === index % pins.length ? 'bg-violet-600' : 'bg-slate-300'}`} />
          ))}
        </span>
      )}
      <Pin className="w-4 h-4 text-violet-600 shrink-0 -rotate-45" />
      <span className="min-w-0 flex-1">
        <span className="block text-[11px] font-semibold text-violet-700">
          Pinned message{pins.length > 1 ? ` ${(index % pins.length) + 1} of ${pins.length}` : ''}
        </span>
        <span className="block text-xs text-slate-600 truncate">
          {p.message.sender_id === meId ? 'You' : p.message.sender_name}: {pinPreview(p.message)}
        </span>
      </span>
    </button>
  );
};
