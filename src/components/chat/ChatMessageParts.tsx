/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat — small pure helpers and the pieces a message bubble is made of (text with links and @mentions, link card, video,
// photo, photo albums). Moved out of ChatPanel.tsx unchanged (R2-A6); behaviour is exactly as before.

import { ChatImageViewer, useChatThumbUrl } from './ChatImageViewer';
import React, { useState, useEffect, useRef } from 'react';
import { Video, Play } from 'lucide-react';
import { ChatRoom, ChatMessage, ChatRoomMember } from '../../types';
import { apiUrl } from '../../lib/api';
import { formatDate } from '../../lib/formatDate';
import { mentionPattern } from '../../lib/chatMentions';
import { parseChat, type Inline } from '../../lib/chatFormat';
import { batchOf, sentTogether } from '../../lib/chatPhotoBatch';
import { useVideoThumb } from '../../lib/videoThumb';
import { sendVideoThumb, sentPhoto, sentVideoThumb } from '../../lib/chatOutbox';
import { bubbleSize } from '../../lib/imageCompress';

export function timeOnly(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  return `${hours}:${minutes} ${ampm}`;
}

// Days, the way WhatsApp says them: the dividers between days in a chat ("Today", "Yesterday", "Wednesday",
// "03-Dec-2026") and the time on a row of the chat list (the time today, then "Yesterday", a weekday, a date).
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
// The same text for two messages of the same (local) day.
export function dayKey(iso: string): string {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}
// Whole days between that day and today (0 = today; a clock a little ahead counts as today).
function daysAgo(d: Date, now: Date): number {
  return Math.max(0, Math.round((startOfDay(now) - startOfDay(d)) / 86400000));
}
export function dayLabel(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const n = daysAgo(d, now);
  if (n === 0) return 'Today';
  if (n === 1) return 'Yesterday';
  if (n < 7) return WEEKDAYS[d.getDay()];
  return formatDate(d);
}
export function listTimeLabel(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return daysAgo(d, now) === 0 ? timeOnly(iso) : dayLabel(iso, now);
}

export function formatRecordingTime(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export const MY_NOTES_NAME = 'আমার নোট (You)';

export function roomDisplayName(room: ChatRoom, meId: number): string {
  if (room.type === 'direct') return room.is_self ? MY_NOTES_NAME : room.other_participant?.name || 'Unknown';
  return room.title || (room.type === 'community' ? 'Community' : 'Group');
}

export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return (parts[0][0] + (parts[1]?.[0] || '')).toUpperCase();
}

// What the 📎 picker offers (a paste or a drop can bring any file).
export const CHAT_ATTACH_ACCEPT = 'image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.ppt,.pptx,.txt,.zip';
// What the 📎 picker offers to someone who may send videos (Module Access -> Chat: send videos).
export const CHAT_ATTACH_ACCEPT_VIDEO = CHAT_ATTACH_ACCEPT + ',video/*';
// 📎 -> Photos & videos, and 📎 -> Audio. (📎 -> Document takes any file.)
export const CHAT_PHOTO_ACCEPT = 'image/*';
export const CHAT_AUDIO_ACCEPT = 'audio/*,.mp3,.m4a,.aac,.wav,.ogg,.oga,.opus,.flac';
export const isAudioFile = (f: { type?: string; name: string }) => !!f.type?.startsWith('audio/') || /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac)$/i.test(f.name);
export const isVideoFile = (f: File) => f.type.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv|avi|3gp)$/i.test(f.name);

// --g-av-2…8 are set only by a theme that recolours avatars (Stone & Olive).
export const AVATAR_PALETTE = ['var(--g-avatar-1, #7F00FF)', 'var(--g-av-2, #059669)', 'var(--g-av-3, #0891b2)', 'var(--g-av-4, #d97706)', 'var(--g-av-5, #dc2626)', 'var(--g-av-6, #4f46e5)', 'var(--g-av-7, #be185d)', 'var(--g-av-8, #0d9488)'];
export function avatarColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

// Highlights "@FullName" occurrences that match a CURRENT room member's name
// (inserted via the @mention picker — see insertMention in ChatPanel).
// Longest names first so "@John" doesn't shadow a match for "@John Doe".
// A web address in a message is a link (http / https only); a full stop or
// bracket right after it is not part of it.
export const URL_RE = /https?:\/\/[^\s<>"']+/gi;
export function trimUrl(raw: string): string {
  return raw.replace(/[.,;:!?)\]}]+$/, '');
}
// Longest typed message (same as the server's MAX_CHAT_TEXT).
export const CHAT_TEXT_MAX = 4000;

export function firstLink(text: string | null | undefined): string | null {
  if (!text) return null;
  const m = new RegExp(URL_RE.source, 'i').exec(text);
  return m ? trimUrl(m[0]) : null;
}
export function linkify(text: string, keyBase: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(new RegExp(URL_RE.source, 'gi'))) {
    const url = trimUrl(m[0]);
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    out.push(
      <a key={`${keyBase}-${i++}`} href={url} target="_blank" rel="noopener noreferrer" className="text-blue-700 underline break-all" onClick={(e) => e.stopPropagation()}>
        {url}
      </a>
    );
    last = at + url.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function messageMentionsAll(msg: { payload?: string | null }): boolean {
  if (!msg.payload) return false;
  try {
    return !!JSON.parse(msg.payload)?.all;
  } catch {
    return false;
  }
}

export const mentionTone = (name: string, all: boolean) => (all && /^(all|everyone)$/.test(name) ? 'text-amber-700 bg-amber-100/70 rounded' : 'text-blue-700');
// `onMention`: what a tap on "@Name" does (its profile), or null for a name that opens nothing.
// `formatted`: *bold*, lists … are drawn (lib/chatFormat.ts); otherwise the text shows as it was typed.
export function renderMessageContent(content: string, members: ChatRoomMember[], mentionsAll = false, onMention?: (name: string) => (() => void) | null, formatted = false): React.ReactNode {
  const leaf = (t: string) => renderWords(t, members, mentionsAll, onMention);
  return formatted ? <FormattedText text={content} leaf={leaf} /> : leaf(content);
}
const CODE = 'font-mono text-[0.9em] bg-black/[0.07] rounded-md';
const FormattedText: React.FC<{ text: string; leaf: (t: string) => React.ReactNode }> = ({ text, leaf }) => {
  const draw = (kids: Inline[]): React.ReactNode =>
    kids.map((k, i) => {
      if (!('mark' in k)) return <React.Fragment key={i}>{leaf(k.text)}</React.Fragment>;
      if (k.mark === 'c') return <code key={i} className={`${CODE} px-1 py-0.5`}>{k.kids.map((t) => ('text' in t ? t.text : ''))}</code>;
      const Tag = k.mark === 'b' ? 'strong' : k.mark === 'i' ? 'em' : 's';
      return <Tag key={i} className={k.mark === 'b' ? 'font-bold' : undefined}>{draw(k.kids)}</Tag>;
    });
  // Spans, not <ul> or <pre>: a message's words sit in a <p>.
  return (
    <>
      {parseChat(text).map((b, i) =>
        b.type === 'text' ? (
          <React.Fragment key={i}>{draw(b.kids)}</React.Fragment>
        ) : b.type === 'mono' ? (
          <code key={i} className={`${CODE} block px-2.5 py-1.5 my-1`}>{b.text}</code>
        ) : b.type === 'quote' ? (
          <span key={i} data-testid="chat-fmt-quote" className="block border-l-[3px] border-slate-400/70 pl-2 my-0.5 opacity-80">{draw(b.kids)}</span>
        ) : (
          <span key={i} role="list" className="block my-0.5">
            {b.items.map((it, j) => (
              <span key={j} role="listitem" className="flex gap-1.5 pl-1">
                <span className="shrink-0 min-w-[1em] text-right tabular-nums">{it.n ? `${it.n}.` : '•'}</span>
                <span className="min-w-0 break-words">{draw(it.kids)}</span>
              </span>
            ))}
          </span>
        )
      )}
    </>
  );
};
function renderWords(content: string, members: ChatRoomMember[], mentionsAll: boolean, onMention?: (name: string) => (() => void) | null): React.ReactNode {
  // "@all" / "@everyone" is marked only when the server accepted it as a group-wide mention (message payload {"all":1}).
  const pattern = content.includes('@') ? mentionPattern([...members.map((m) => m.name || ''), ...(mentionsAll ? ['all', 'everyone'] : [])]) : null;
  if (!pattern) return linkify(content, 'l');
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(content)) !== null) {
    if (match.index > lastIndex) parts.push(...linkify(content.slice(lastIndex, match.index), `t${key++}`));
    const open = mentionsAll && /^(all|everyone)$/.test(match[1]) ? null : onMention?.(match[1]) || null;
    parts.push(
      <span
        key={key++}
        data-mention
        className={`font-bold ${mentionTone(match[1], mentionsAll)} ${open ? 'cursor-pointer hover:underline focus-visible:underline outline-none' : ''}`}
        {...(open
          ? {
              role: 'button',
              tabIndex: 0,
              title: 'Open profile',
              onClick: (e: React.MouseEvent) => {
                // Marking words that end on the name is not a tap on it.
                const sel = window.getSelection();
                if (sel && !sel.isCollapsed && sel.toString().trim()) return;
                e.stopPropagation();
                open();
              },
              onKeyDown: (e: React.KeyboardEvent) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                e.stopPropagation();
                open();
              }
            }
          : {})}
      >
        @{match[1]}
      </span>
    );
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < content.length) parts.push(...linkify(content.slice(lastIndex), `t${key++}`));
  return parts;
}

// The card under a message with a web link (needs "Chat: link previews").
// Asked once per address for the whole session; nothing shows while it loads
// or when the address has nothing to show.
export interface LinkCard { url: string; title: string | null; description: string | null; siteName: string | null; image: string | null }
export const linkCards = new Map<string, Promise<LinkCard | null>>();
// Those already answered: drawn at once when the message is shown again.
const linkCardsNow = new Map<string, LinkCard | null>();
export const LinkPreviewCard: React.FC<{ token: string; url: string }> = ({ token, url }) => {
  const [card, setCard] = useState<LinkCard | null>(() => linkCardsNow.get(url) || null);
  useEffect(() => {
    let off = false;
    try {
      if (new URL(url).host === window.location.host) return; // our own pages have no card
    } catch {
      return;
    }
    let p = linkCards.get(url);
    if (!p) {
      p = fetch(apiUrl(`/api/chat/link-preview?url=${encodeURIComponent(url)}`), { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => (r.ok ? (r.json() as Promise<LinkCard>) : null))
        .catch(() => null);
      linkCards.set(url, p);
    }
    void p.then((c) => {
      linkCardsNow.set(url, c);
      if (!off) setCard(c);
    });
    return () => {
      off = true;
    };
  }, [url, token]);
  if (!card || (!card.title && !card.description)) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="chat-link-card"
      onClick={(e) => e.stopPropagation()}
      className="mt-1.5 flex w-60 max-w-full overflow-hidden rounded-xl bg-black/[0.05] border border-black/5 text-left no-underline"
    >
      {card.image && <img src={card.image} alt="" className="w-16 h-16 object-cover shrink-0" />}
      <span className="min-w-0 px-2.5 py-1.5">
        {card.title && <span className="block text-[13px] font-semibold text-slate-800 line-clamp-2">{card.title}</span>}
        {card.description && <span className="block text-[11px] text-slate-500 line-clamp-2">{card.description}</span>}
        {card.siteName && <span className="block text-[10px] text-slate-400 truncate mt-0.5">{card.siteName}</span>}
      </span>
    </a>
  );
};

// A frame of the video with a play sign, its length and size: in a bubble, and while the video is going up.
const videoTime = (s: number) => `${s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}` : Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const VideoFrame: React.FC<{ src: string | null; w?: number; h?: number; seconds?: number | null; bytes?: number | null; children: React.ReactNode }> = ({ src, w, h, seconds, bytes, children }) => {
  const size = w && h ? bubbleSize({ w, h }) : undefined;
  const info = [seconds ? videoTime(seconds) : '', bytes ? (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} kB`) : ''].filter(Boolean).join(' · ');
  return (
    <span className="relative block w-fit max-w-full rounded-[13px] overflow-hidden bg-slate-800">
      {src ? <img src={src} alt="" data-testid="chat-video-frame" style={size} className="block min-w-[150px] min-h-[96px] max-w-[min(340px,70vw)] max-h-[380px] object-cover" /> : <span style={size} className={`block ${size ? 'min-w-[150px] min-h-[96px]' : 'w-[340px] max-w-full h-[191px]'} animate-pulse bg-slate-300`} />}
      <span className="absolute inset-0 flex items-center justify-center">
        <span className="w-12 h-12 rounded-full bg-black/55 text-white flex items-center justify-center">{children}</span>
      </span>
      {info && (
        <span className="absolute inset-x-0 bottom-0 flex items-center gap-1 px-2 pt-5 pb-1 text-[11px] text-white bg-gradient-to-t from-black/60 to-transparent">
          <Video className="w-3.5 h-3.5" /> {info}
        </span>
      )}
    </span>
  );
};
// Going up: the frame straight from the file, the ring (chat/ChatUploads.tsx) in its middle; the file card when this device can't draw it.
export const PendingVideo: React.FC<{ file: Blob; center?: React.ReactNode; fallback: React.ReactNode }> = ({ file, center, fallback }) => {
  const t = useVideoThumb(file);
  return t ? <VideoFrame src={t.url} seconds={t.seconds} bytes={file.size}>{center || <Play className="w-6 h-6 ml-0.5" />}</VideoFrame> : <>{fallback}</>;
};

// A video in a bubble: its frame first, or a plain card when it has none (it can be up to 50 MB, so it is not
// fetched until asked); tapping it downloads with a percentage and then plays
// right there. Same auth'd-fetch-to-object-URL idea as the photo and voice bubbles.
export const VideoAttachment: React.FC<{ token: string; messageId: number; filename: string | null; hasThumb?: boolean | number; seconds?: number | null; bytes?: number | null; mine?: boolean; w?: number; h?: number }> = ({ token, messageId, filename, hasThumb, seconds, bytes, mine, w, h }) => {
  // The sender's own bubble has the frame at once; asked from the server only when it has one (it would answer with the whole video).
  const own = sentVideoThumb(messageId);
  const saved = useChatThumbUrl(token, !own && Number(hasThumb) ? messageId : null);
  const framed = !!own || !!Number(hasThumb);
  const frame = own?.url || saved;
  const [state, setState] = useState<{ phase: 'idle' | 'loading' | 'ready' | 'failed'; pct: number; url: string | null }>({ phase: 'idle', pct: 0, url: null });
  const urlRef = useRef<string | null>(null);
  useEffect(() => () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current); }, []);
  const load = async () => {
    setState({ phase: 'loading', pct: 0, url: null });
    try {
      const res = await fetch(apiUrl(`/api/chat/messages/${messageId}/attachment`), { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error('gone');
      const total = Number(res.headers.get('content-length')) || 0;
      const type = res.headers.get('content-type') || 'video/mp4';
      const chunks: BlobPart[] = [];
      if (res.body && total) {
        const reader = res.body.getReader();
        let got = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          got += value.length;
          setState((s) => ({ ...s, pct: Math.min(99, Math.floor((got / total) * 100)) }));
        }
      } else chunks.push(await res.blob());
      const video = new Blob(chunks, { type });
      const url = URL.createObjectURL(video);
      // A video sent before frames were made: the sender playing it once gives it one, for everybody.
      if (mine && !framed) void sendVideoThumb(messageId, video);
      urlRef.current = url;
      setState({ phase: 'ready', pct: 100, url });
    } catch {
      setState({ phase: 'failed', pct: 0, url: null });
    }
  };
  if (state.phase === 'ready' && state.url) {
    return <video src={state.url} poster={frame || undefined} controls autoPlay playsInline data-testid="chat-video" className="max-w-[min(340px,70vw)] max-h-[380px] rounded-[13px] bg-black" />;
  }
  if (framed)
    return (
      <button type="button" onClick={load} disabled={state.phase === 'loading'} data-testid="chat-video-card" title={filename || 'Video'} aria-label={`Play video ${filename || ''}`.trim()} className="block max-w-full text-left">
        <VideoFrame src={frame} w={w} h={h} seconds={own?.seconds ?? seconds} bytes={bytes}>
          {state.phase === 'loading' ? <span className="text-xs font-semibold">{state.pct}%</span> : <Play className="w-6 h-6 ml-0.5" />}
        </VideoFrame>
        {state.phase === 'failed' && <span className="block mt-1 text-[11px] text-red-600">Could not load — tap to try again</span>}
      </button>
    );
  return (
    <button type="button" onClick={load} disabled={state.phase === 'loading'} data-testid="chat-video-card" className="w-56 max-w-full rounded-xl bg-slate-800/90 text-white text-left p-3 flex items-center gap-3">
      <span className="w-10 h-10 rounded-full bg-white/15 flex items-center justify-center shrink-0">
        {state.phase === 'loading' ? <span className="text-xs font-semibold">{state.pct}%</span> : <Play className="w-5 h-5" />}
      </span>
      <span className="min-w-0">
        <span className="block text-sm truncate">{filename || 'Video'}</span>
        <span className="block text-[11px] text-white/70">{state.phase === 'loading' ? 'Loading…' : state.phase === 'failed' ? 'Could not load — tap to try again' : 'Tap to play'}</span>
      </span>
    </button>
  );
};

// A photo in a bubble (or the Photos grid); tapping it opens the in-app
// viewer with every photo of the conversation (chat/ChatImageViewer.tsx).
// Up to 340 px wide / 380 px tall (15 Dec 2026, was 240 × 240 — a screenshot was too small to read).
// Shown from its small copy, and only once the bubble comes near the screen (7 Dec 2026): opening a chat no
// longer downloads every full photo in it.
export const AttachmentImage: React.FC<{ token: string; messageId: number; onOpen?: () => void; tile?: boolean; w?: number; h?: number }> = ({ token, messageId, onOpen, tile, w, h }) => {
  const holder = useRef<HTMLDivElement | null>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = holder.current;
    if (!el || near) return;
    if (typeof IntersectionObserver !== 'function') return setNear(true);
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setNear(true), { rootMargin: '400px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  const url = useChatThumbUrl(token, messageId, near);
  // tile: one square of a photo album (the grid sets the size).
  // The same size before and after the picture is there, so the messages around it do not move.
  const size = tile ? undefined : sentPhoto(messageId)?.now || (w && h ? { w, h } : undefined);
  if (!url) return <div ref={holder} data-testid="chat-photo-wait" style={size && bubbleSize(size)} className={tile ? 'w-full h-full bg-slate-200 animate-pulse' : `${size ? '' : 'w-64 h-44 max-w-full'} bg-slate-200 rounded-[13px] animate-pulse`} />;
  return (
    <img
      src={url}
      alt="attachment"
      data-testid="chat-photo"
      style={size && bubbleSize(size)}
      className={tile ? 'w-full h-full object-cover cursor-pointer' : 'max-w-[min(340px,70vw)] max-h-[380px] rounded-[13px] object-cover cursor-pointer'}
      onClick={onOpen}
    />
  );
};

// Photos sent together: 2 or more photos from one person, one after another (sent at once, or for older
// photos within 2 minutes: lib/chatPhotoBatch.ts), no reply and no caption except on the last, at most 10 → one grid bubble (Module Access -> Chat: photo
// albums). Returns head message id -> its members; every other member id -> the head's id.
export const ALBUM_MAX = 10;
export function buildAlbums(list: ChatMessage[]): { heads: Map<number, ChatMessage[]>; memberOf: Map<number, number> } {
  const heads = new Map<number, ChatMessage[]>();
  const memberOf = new Map<number, number>();
  const ok = (m: ChatMessage) => m.message_type === 'image' && !!m.has_attachment && !m.unsent_at && !m._pending && !m.reply_to_id;
  let run: ChatMessage[] = [];
  const flush = () => {
    if (run.length >= 2) {
      heads.set(run[0].id, run);
      for (const m of run) memberOf.set(m.id, run[0].id);
    }
    run = [];
  };
  for (const m of list) {
    if (!ok(m)) {
      flush();
      continue;
    }
    const prev = run[run.length - 1];
    const joins =
      prev &&
      !prev.content && // a caption closes the album (it belongs on the last photo)
      run.length < ALBUM_MAX &&
      sentTogether({ ...prev, batch: batchOf(prev.payload) }, { ...m, batch: batchOf(m.payload) });
    if (!joins) flush();
    run.push(m);
  }
  flush();
  return { heads, memberOf };
}

