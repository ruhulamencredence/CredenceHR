/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat -> tap a photo: every photo of the conversation in one full-screen
// viewer, inside the app (window.open of a blob did nothing useful in the
// Android / iPhone app and couldn't go to the next picture).
//   - swipe left / right (phone), the arrows or ← → keys (computer), or a
//     thumbnail in the strip below to move between photos;
//   - double-tap / double-click or pinch to zoom, the mouse wheel zooms in / out
//     where the pointer is (8 Dec 2026), drag to look around while zoomed
//     (swiping to the next photo waits until it is back to normal size);
//   - a mouse click on the dark space around the photo closes it (like
//     WhatsApp; not a tap on a phone, where that space is for swiping);
//   - Download (the Share sheet on the apps, saveBlobCrossPlatform);
//   - ⟳ Rotate (90° a tap, only on screen; back to normal on the next photo)
//     and ✎ Mark (ChatPhotoMarkup.tsx: draw on it, then send the marked copy
//     to this chat, download it or throw it away) — 7 Dec 2026, for everyone
//     who can see the photo;
//   - the photo's caption (the words sent with it) under the photo, above the
//     strip, like WhatsApp (15 Dec 2026); long ones scroll;
//   - "2 of 3" under the photo counts the photos sent together (lib/chatPhotoBatch.ts); the others are faded in the
//     strip (27 Dec 2026);
//   - the thin line over the strip has a short green piece: where in the whole row
//     the strip stands (26 Dec 2026). It moves with the strip as that is scrolled
//     (27 Dec 2026), and can be pressed or dragged;
//   - ✕, Esc or the phone's Back button closes it.
// Like WhatsApp's viewer (15 Dec 2026): a light screen, the sender's picture
// and name at the top left, ✕ at the far right, Zoom out / Zoom in, Show in
// chat, Reply, React, Star, Pin, Forward, Download and a ⋮ menu (Copy caption,
// Report to HR, Delete for me / for everyone), and a full-width strip of larger
// thumbnails with a green frame round the one shown. Our own extras stay:
// Rotate, Mark on photo and the caption. The message
// actions come from the chat (`actions`) and appear only for a photo whose
// message is loaded there; each one is the same API call (and the same
// permission) as in the message menu. On a phone the less used ones sit in ⋮.
// Photos come through chatAttachmentUrl (one fetch per photo, shared with the
// bubbles, so opening the viewer doesn't download them again).

import type { CaptionPerson } from './CaptionMentions';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Copy, Download, Share2, Flag, Ban, Forward, MessageSquareShare, MoreVertical, Pencil, Pin, PinOff, Reply, RotateCw, Smile, Star, Trash2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { UserAvatar } from '../UserAvatar';
import { apiUrl } from '../../lib/api';
import { usePhotoRightClick } from '../PhotoRightClick';
import { asJpeg, jpgName } from '../../lib/imageCompress';
import { sentPhoto } from '../../lib/chatOutbox';
import { canSaveToGallery, saveBlobCrossPlatform, shareBlobCrossPlatform } from '../../lib/saveFile';
import { useBackButtonClose } from '../../lib/useBackButtonClose';
import { ChatPhotoMarkup } from './ChatPhotoMarkup';
import { KeyboardAvoided } from '../../lib/useKeyboardInset';
import { ForwardIcon } from './ForwardIcon';
import { ViewerReactions } from './ViewerReactions';
import { wordsOf } from '../../lib/chatFormat';
import { batchAround, batchOf, type BatchPhoto } from '../../lib/chatPhotoBatch';

export interface ChatImageItem extends BatchPhoto {
  id: number;
  sender_id?: number | null;
  sender_name?: string | null;
  created_at?: string | null;
  filename?: string | null;
}
// A photo message as the viewer takes it.
export const photoItem = (m: { id: number; sender_id?: number | null; sender_name?: string | null; created_at?: string | null; attachment_filename?: string | null; content?: string | null; is_forwarded?: unknown; payload?: string | null }): ChatImageItem => ({
  id: m.id, sender_id: m.sender_id, sender_name: m.sender_name, created_at: m.created_at, filename: m.attachment_filename,
  caption: wordsOf(m), is_forwarded: m.is_forwarded, batch: batchOf(m.payload)
});

// What the viewer may do with the photo's message (supplied by the chat).
export interface ChatViewerMsgState {
  starred: boolean;
  pinned: boolean;
  myReaction?: string;
  canUnsend: boolean;
  unsendLabel: string;
  canReport: boolean;
}
export interface ChatViewerActions {
  // null: this photo's message is not loaded in the chat — only Show in chat, Download and our tools then.
  state: (id: number) => ChatViewerMsgState | null;
  showInChat: (id: number) => void;
  reply: (id: number) => void;
  forward: (id: number) => void;
  pin: (id: number) => void; // opens the Pin popup (the viewer closes first)
  unpin: (id: number) => Promise<void>;
  star: (id: number, starred: boolean) => Promise<void>;
  react: (id: number, emoji: string) => Promise<void>;
  report: (id: number) => void;
  deleteForMe: (id: number) => Promise<boolean>;
  deleteForEveryone: (id: number) => Promise<boolean>;
}

// messageId -> object URL of the photo, for the whole session (the bubbles and
// the viewer use the same one; nothing is downloaded twice).
// A negative number is a photo of Project Photos (SitePhotos.tsx), from its own route.
const fileUrl = (id: number, thumb = false) => apiUrl((id < 0 ? `/api/site-photos/files/${-id}` : `/api/chat/messages/${id}/attachment`) + (thumb ? '?thumb=1' : ''));
const urlCache = new Map<number, Promise<string | null>>();
export function chatAttachmentUrl(token: string, messageId: number): Promise<string | null> {
  let p = urlCache.get(messageId);
  if (!p) {
    p = fetch(fileUrl(messageId), {
      headers: { Authorization: `Bearer ${token}` }
    })
      .then(async (res) => (res.ok ? URL.createObjectURL(await res.blob()) : null))
      .catch(() => null);
    // A failed fetch may be tried again next time.
    p.then((u) => {
      if (!u) urlCache.delete(messageId);
    });
    urlCache.set(messageId, p);
  }
  return p;
}

// The small copy (?thumb=1 — the photo itself when it has none), for bubbles and the strip below the viewer.
// At most 4 download at once, the rest wait their turn, so opening a chat full of photos doesn't start dozens
// of downloads together (7 Dec 2026).
const thumbCache = new Map<number, Promise<string | null>>();
let thumbRunning = 0;
const thumbQueue: (() => void)[] = [];
const thumbSlot = () =>
  new Promise<void>((go) => {
    if (thumbRunning < 4) {
      thumbRunning++;
      go();
    } else
      thumbQueue.push(() => {
        thumbRunning++;
        go();
      });
  });
const thumbDone = () => {
  thumbRunning--;
  thumbQueue.shift()?.();
};
export function chatThumbUrl(token: string, messageId: number): Promise<string | null> {
  let p = thumbCache.get(messageId);
  if (!p) {
    const mine = sentPhoto(messageId);
    const load = () => thumbSlot().then(() =>
      fetch(fileUrl(messageId, true), {
        headers: { Authorization: `Bearer ${token}` }
      })
        .then(async (res) => (res.ok ? URL.createObjectURL(await res.blob()) : null))
        .catch(() => null)
        .finally(thumbDone)
    );
    p = mine ? mine.later.then((pic) => pic?.url || load()) : load();
    p.then((u) => {
      if (!u) thumbCache.delete(messageId);
    });
    thumbCache.set(messageId, p);
  }
  return p;
}
// Loads only once `visible` is true (the bubble has come near the screen).
export function useChatThumbUrl(token: string, messageId: number | null, visible = true): string | null {
  const now = () => (messageId != null && sentPhoto(messageId)?.now?.url) || null;
  const [url, setUrl] = useState<string | null>(now);
  useEffect(() => {
    let alive = true;
    setUrl(now());
    if (messageId == null || !visible) return;
    void chatThumbUrl(token, messageId).then((u) => alive && setUrl(u));
    return () => {
      alive = false;
    };
  }, [token, messageId, visible]);
  return url;
}

export function useChatImageUrl(token: string, messageId: number | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setUrl(null);
    if (messageId == null) return;
    void chatAttachmentUrl(token, messageId).then((u) => alive && setUrl(u));
    return () => {
      alive = false;
    };
  }, [token, messageId]);
  return url;
}

const when = (s?: string | null) => {
  if (!s) return '';
  const d = new Date(s);
  return Number.isNaN(d.getTime())
    ? ''
    : `${d.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric'
      })}, ${d.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit'
      })}`;
};

const Thumb: React.FC<{
  token: string;
  id: number;
  on: boolean;
  // Not sent together with the photo on screen: faded.
  other: boolean;
  onClick: () => void;
}> = ({ token, id, on, other, onClick }) => {
  const url = useChatThumbUrl(token, id);
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Show this photo"
      aria-current={on}
      className={`shrink-0 w-14 h-14 md:w-[72px] md:h-[72px] rounded-lg overflow-hidden bg-slate-100 transition-all ${on ? 'ring-[3px] ring-emerald-500 ring-offset-2 ring-offset-white' : other ? 'opacity-25 hover:opacity-80' : 'hover:opacity-80'}`}
      data-other={other || undefined}
    >
      {url && <img src={url} alt="" className="w-full h-full object-cover" draggable={false} />}
    </button>
  );
};

// One photo. Its zoom / pan transform is written straight onto the <img> by
// the viewer (applyView) while a finger or the mouse moves — not through
// React state, which re-rendered every photo and thumbnail on each move and
// made zooming lag behind the finger (14 Dec 2026).
const Slide: React.FC<{
  token: string;
  id: number;
  active: boolean;
  rot: number;
  // Zoomed: the photo may run on below its box, where the thumbnails were.
  loose: boolean;
}> = React.memo(({ token, id, active, rot, loose }) => {
  const url = useChatImageUrl(token, id);
  // Turned sideways, the photo fits the box with width and height swapped.
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = boxRef.current;
    if (!el || !rot) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth - 16, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [rot]);
  const side = rot % 180 !== 0 && box.w > 0;
  return (
    <div ref={boxRef} className={`w-full h-full shrink-0 flex items-center justify-center px-2 ${loose ? '' : 'overflow-hidden'}`}>
      {url ? (
        <img
          src={url}
          alt=""
          draggable={false}
          data-viewer-photo
          data-active-photo={active ? '1' : undefined}
          className={`object-contain select-none ${side ? '' : 'max-w-full max-h-full'}`}
          style={{
            ...(side ? { maxWidth: box.h, maxHeight: box.w } : {}),
            transform: active ? undefined : 'none',
            willChange: active ? 'transform' : undefined,
            touchAction: 'none'
          }}
        />
      ) : (
        <div className="w-10 h-10 rounded-full border-2 border-slate-200 border-t-emerald-500 animate-spin" />
      )}
    </div>
  );
});

export const ChatImageViewer: React.FC<{
  token: string;
  images: ChatImageItem[];
  startId: number;
  onClose: () => void;
  // Marked copy -> this chat as a reply to the photo. Left out when this
  // account can't send here; then Mark offers only Download.
  onSendMarked?: (blob: Blob, filename: string, replyToId: number, caption?: string, mentionIds?: number[]) => void;
  // @ in the marked copy's caption (ChatPhotoMarkup).
  mentions?: { people: CaptionPerson[]; all: boolean };
  // Reply / React / Star / Pin / Forward / Show in chat / Delete… (left out: only our own tools).
  actions?: ChatViewerActions;
  // Delete for everyone where there is no message behind the photo (Project Photos). Asks first; false = kept.
  onDelete?: (id: number) => Promise<boolean>;
}> = ({ token, images: given, startId, onClose, onSendMarked, mentions, actions, onDelete }) => {
  // A photo deleted from here leaves the viewer at once.
  const [gone, setGone] = useState<number[]>([]);
  const images = useMemo(() => given.filter((i) => !gone.includes(i.id)), [given, gone]);
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      given.findIndex((i) => i.id === startId)
    )
  );
  const [menu, setMenu] = useState(false); // ⋮
  const [reactOpen, setReactOpen] = useState(false);
  const [busy, setBusy] = useState('');
  // Zoom / pan of the current photo: kept in a ref and written onto the <img>
  // directly (applyView); React only hears whether it is zoomed (icons, cursor).
  const view = useRef({ scale: 1, x: 0, y: 0 });
  const [zoomed, setZoomed] = useState(false);
  const [drag, setDrag] = useState(0); // swipe offset in px while a finger moves
  const [saving, setSaving] = useState(false);
  const [rot, setRot] = useState(0);
  const [marking, setMarking] = useState<string | null>(null); // object URL of the photo being marked
  useBackButtonClose(true, onClose);
  const cur = images[Math.min(index, images.length - 1)];
  const many = images.length > 1;
  const st = cur && actions ? actions.state(cur.id) : null;
  useEffect(() => {
    if (!images.length) onClose();
    else if (index > images.length - 1) setIndex(images.length - 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [images.length]);
  useEffect(() => {
    setMenu(false);
    setReactOpen(false);
  }, [index]);
  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
    } finally {
      setBusy('');
    }
  };
  const remove = (id: number) => setGone((g) => [...g, id]);

  const stageRef = useRef<HTMLDivElement>(null);
  const footRef = useRef<HTMLDivElement>(null); // caption + thumbnails
  const rotRef = useRef(0);
  rotRef.current = rot;
  const photoEl = () => stageRef.current?.querySelector('img[data-active-photo]') as HTMLImageElement | null;
  // How far the zoomed photo may move: up to its own edges, never off the
  // screen (before, a drag could take it right out of view).
  const clampPan = (s: number, x: number, y: number) => {
    const el = photoEl();
    const stage = stageRef.current;
    if (!el || !stage || s <= 1) return { x: 0, y: 0 };
    const side = rotRef.current % 180 !== 0;
    const w = (side ? el.offsetHeight : el.offsetWidth) * s;
    const h = (side ? el.offsetWidth : el.offsetHeight) * s;
    const mx = Math.max(0, (w - stage.clientWidth) / 2);
    const my = Math.max(0, (h - stage.clientHeight) / 2);
    // Zoomed, the caption and thumbnails are hidden and the photo has their room too: its lower edge stops at the screen's.
    const up = Math.max(0, my - (footRef.current?.offsetHeight || 0));
    return {
      x: Math.min(mx, Math.max(-mx, x)),
      y: Math.min(my, Math.max(-up, y))
    };
  };
  // Write the zoom onto the photo. animate: a short ease (double-tap, buttons);
  // without it the photo follows the finger / mouse / wheel with no delay.
  const applyView = (s: number, x: number, y: number, animate = false) => {
    s = Math.min(4, Math.max(1, s));
    const p = clampPan(s, x, y);
    view.current = { scale: s, x: p.x, y: p.y };
    const el = photoEl();
    if (el) {
      el.style.transition = animate ? 'transform .2s ease-out' : 'none';
      el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) scale(${s}) rotate(${rotRef.current}deg)`;
    }
    const z = s > 1.01;
    setZoomed((cur) => (cur === z ? cur : z));
  };
  const resetView = (animate = false) => applyView(1, 0, 0, animate);
  // The − / + buttons: a step out / in around the middle of the screen.
  const zoomStep = (f: number) => {
    const { scale: s1, x, y } = view.current;
    const s2 = Math.min(4, Math.max(1, s1 * f));
    if (s2 <= 1.01) return resetView(true);
    applyView(s2, (x * s2) / s1, (y * s2) / s1, true);
  };

  const go = useCallback(
    (to: number) => {
      if (to < 0 || to >= images.length) return;
      setIndex(to);
      view.current = { scale: 1, x: 0, y: 0 };
      setZoomed(false);
      setRot(0);
    },
    [images.length]
  );
  // A new photo (or a turn): its transform is written once it is the active one.
  useEffect(() => {
    const t = requestAnimationFrame(() => applyView(view.current.scale, view.current.x, view.current.y, true));
    return () => cancelAnimationFrame(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, rot]);
  // The photo arrives after the viewer opens: write the transform once it has a size.
  useEffect(() => {
    const st = stageRef.current;
    if (!st) return;
    const onLoad = (e: Event) => {
      if ((e.target as HTMLElement).dataset?.activePhoto) applyView(view.current.scale, view.current.x, view.current.y);
    };
    st.addEventListener('load', onLoad, true);
    return () => st.removeEventListener('load', onLoad, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (marking) return; // the markup screen has its own keys
      if (document.querySelector('.liquid-glass-backdrop')) return; // a confirm on top
      if (e.key !== 'Escape' && (e.target as HTMLElement | null)?.closest?.('input, textarea')) return; // the emoji search
      if (e.key === 'Escape') {
        if (menu || reactOpen) {
          setMenu(false);
          setReactOpen(false);
        } else onClose();
      } else if (e.key === 'ArrowLeft') go(index - 1);
      else if (e.key === 'ArrowRight') go(index + 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, index, onClose, marking, menu, reactOpen]);

  // The neighbours load before they are needed.
  useEffect(() => {
    for (const k of [index - 1, index + 1]) if (images[k]) void chatAttachmentUrl(token, images[k].id);
  }, [index, images, token]);

  // The line over the strip, being dragged: the thumbnail it points at. The photo itself follows when the pointer rests
  // or lets go, so the big photos don't fly past while running along the row.
  const [scrub, setScrub] = useState<number | null>(null);
  const scrubRest = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(scrubRest.current), []);
  const shown = Math.min(scrub ?? index, images.length - 1);
  const [from, to] = useMemo(() => (images.length ? batchAround(images, shown) : [0, 0]), [images, shown]);
  const onScrub = (e: React.PointerEvent<HTMLDivElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    const to = Math.round(Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)) * (images.length - 1));
    if (to === scrub) return;
    setScrub(to);
    window.clearTimeout(scrubRest.current);
    scrubRest.current = window.setTimeout(() => go(to), 140);
  };
  const endScrub = () => {
    if (scrub === null) return;
    window.clearTimeout(scrubRest.current);
    if (scrub !== index) go(scrub);
    setScrub(null);
  };

  // The active thumbnail stays in the middle of the strip.
  const stripRef = useRef<HTMLDivElement>(null);
  const scrubbing = scrub !== null;
  useEffect(() => {
    const el = stripRef.current?.children[shown] as HTMLElement | undefined;
    el?.scrollIntoView({
      block: 'nearest',
      inline: 'center',
      behavior: scrubbing ? 'auto' : 'smooth'
    });
    // `scrubbing` too: the line pressed at the photo already shown brings a strip scrolled away back to it.
  }, [shown, scrubbing]);

  // The green piece of the line goes with the strip, however that moves (wheel, finger, drag, another photo). The strip
  // has half a screen of room at each end, so its scroll runs from the first photo in the middle to the last.
  const markRef = useRef<HTMLSpanElement>(null);
  const placeMark = () => {
    const el = stripRef.current;
    const mark = markRef.current;
    if (!el || !mark) return;
    const most = el.scrollWidth - el.clientWidth;
    const at = most > 0 ? Math.min(1, Math.max(0, el.scrollLeft / most)) * 100 : 0;
    mark.style.left = `${at}%`;
    mark.style.transform = `translateX(-${at}%)`;
  };
  useLayoutEffect(placeMark);

  // The strip with a mouse (24 Dec 2026): the wheel turns it sideways, and it can be dragged; a drag doesn't pick a photo.
  const stripDrag = useRef<{ x: number; left: number; moved: boolean } | null>(null);
  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      // Sideways already (a touchpad, Shift + wheel): the browser does it.
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      e.preventDefault();
      const px = e.deltaY * (e.deltaMode ? 40 : 1);
      el.scrollLeft += Math.abs(px) >= 80 ? px * 2.5 : px; // a mouse notch: about three photos
    };
    const onMove = (e: MouseEvent) => {
      const d = stripDrag.current;
      if (!d) return;
      if (Math.abs(e.clientX - d.x) > 5) d.moved = true;
      if (d.moved) el.scrollLeft = d.left - (e.clientX - d.x);
    };
    // The click that ends a drag comes after mouseup, so it is forgotten a moment later.
    const onUp = () => void setTimeout(() => (stripDrag.current = null), 0);
    el.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      el.removeEventListener('wheel', onWheel);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [many]);

  // Touch: one finger swipes (or pans when zoomed), two fingers pinch.
  // dx: the swipe so far, kept here (not only in state) so a quick flick that
  // ends before React has re-rendered still counts.
  // Pinch zooms around the point between the two fingers.
  const touch = useRef<{
    x: number;
    y: number;
    dist: number;
    mx: number;
    my: number;
    scale: number;
    pan: { x: number; y: number };
    moved: boolean;
    dx: number;
  } | null>(null);
  const lastTap = useRef(0);
  const dist = (t: React.TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  // A point on the screen, measured from the middle of the photo area.
  const fromCentre = (cx: number, cy: number) => {
    const r = stageRef.current!.getBoundingClientRect();
    return { x: cx - (r.left + r.width / 2), y: cy - (r.top + r.height / 2) };
  };
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches;
    const v = view.current;
    const two = t.length > 1;
    const m = two ? fromCentre((t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2) : { x: 0, y: 0 };
    touch.current = {
      x: t[0].clientX,
      y: t[0].clientY,
      dist: two ? dist(t) : 0,
      mx: m.x,
      my: m.y,
      scale: v.scale,
      pan: { x: v.x, y: v.y },
      moved: !!touch.current?.moved,
      dx: 0
    };
  };
  const onTouchMove = (e: React.TouchEvent) => {
    const s = touch.current;
    if (!s) return;
    const t = e.touches;
    if (t.length > 1 && s.dist) {
      s.moved = true;
      const s2 = Math.min(4, Math.max(1, (s.scale * dist(t)) / s.dist));
      // Keep the spot that was under the fingers under them.
      const m = fromCentre((t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2);
      const k = s2 / s.scale;
      applyView(s2, m.x - (s.mx - s.pan.x) * k, m.y - (s.my - s.pan.y) * k);
      return;
    }
    const dx = t[0].clientX - s.x;
    const dy = t[0].clientY - s.y;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) s.moved = true;
    if (view.current.scale > 1) applyView(view.current.scale, s.pan.x + dx, s.pan.y + dy);
    else if (many) {
      s.dx = dx;
      setDrag(dx);
    }
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const s = touch.current;
    // One finger lifted from a pinch: carry on with the other from here.
    if (e.touches.length > 0) {
      onTouchStart(e);
      return;
    }
    touch.current = null;
    if (view.current.scale <= 1.05 && view.current.scale !== 1) resetView(true);
    const dx = s?.dx || 0;
    if (dx) {
      const w = window.innerWidth;
      if (dx < -Math.min(80, w * 0.18)) go(index + 1);
      else if (dx > Math.min(80, w * 0.18)) go(index - 1);
      setDrag(0);
      return;
    }
    // Double tap: zoom in / back.
    if (s && !s.moved && e.touches.length === 0) {
      const now = Date.now();
      if (now - lastTap.current < 300) {
        const ct = e.changedTouches[0];
        toggleZoom(ct?.clientX, ct?.clientY);
        lastTap.current = 0;
      } else lastTap.current = now;
    }
  };
  // Double tap / double click: zoom in at that spot, or back to normal.
  const toggleZoom = (cx?: number, cy?: number) => {
    if (view.current.scale > 1) return resetView(true);
    const s2 = 2.5;
    if (cx == null || cy == null || !stageRef.current) return applyView(s2, 0, 0, true);
    const m = fromCentre(cx, cy);
    applyView(s2, -m.x * (s2 - 1), -m.y * (s2 - 1), true);
  };

  // Mouse drag to look around while zoomed (computer). `moved`: it was a drag, not a click.
  const mouse = useRef<{
    x: number;
    y: number;
    pan: { x: number; y: number };
    moved?: boolean;
  } | null>(null);
  const dragged = useRef(false);
  const pointerKind = useRef('');

  // Mouse wheel: zoom in / out around the pointer (a native listener, so the page behind doesn't scroll).
  useEffect(() => {
    const el = stageRef.current;
    if (!el || marking) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const { scale: s1, x: px, y: py } = view.current;
      const s2 = Math.min(4, Math.max(1, s1 * Math.exp(-e.deltaY * 0.0015)));
      if (s2 === s1) return;
      if (s2 <= 1.01) return resetView();
      // Keep the point under the pointer where it is.
      const r = el.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2) - px;
      const dy = e.clientY - (r.top + r.height / 2) - py;
      const k = 1 - s2 / s1;
      applyView(s2, px + dx * k, py + dy * k);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [marking]);

  // Download: in the Android app straight into the Gallery; Share…: the
  // phone's Share sheet (only shown where Download no longer opens it).
  const [galleryOk, setGalleryOk] = useState(false);
  useEffect(() => {
    void canSaveToGallery().then(setGalleryOk);
  }, []);
  const download = async (share = false) => {
    if (!cur) return;
    setSaving(true);
    try {
      const url = await chatAttachmentUrl(token, cur.id);
      if (!url) return;
      let blob = await (await fetch(url)).blob();
      const ext = (blob.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg');
      let name = cur.filename || `chat-photo-${cur.id}.${ext}`;
      // Saved as a JPEG, whatever it was sent as (lib/saveAs.ts does the same).
      const jpeg = share || blob.type === 'image/jpeg' ? null : await asJpeg(blob);
      if (jpeg) {
        blob = jpeg;
        name = jpgName(name);
      }
      await (share ? shareBlobCrossPlatform : saveBlobCrossPlatform)(blob, name);
    } finally {
      setSaving(false);
    }
  };

  // Right-click on the photo: our own Save as… / Copy (PhotoRightClick.tsx).
  const rightClick = usePhotoRightClick(
    cur
      ? {
          name: cur.filename || `chat-photo-${cur.id}.jpg`,
          load: async () => {
            const url = await chatAttachmentUrl(token, cur.id);
            if (!url) throw new Error('not loaded');
            return (await fetch(url)).blob();
          }
        }
      : null
  );

  const openMarkup = async () => {
    if (!cur) return;
    const url = await chatAttachmentUrl(token, cur.id);
    if (url) setMarking(url);
  };

  const trackStyle = useMemo(
    () => ({
      transform: `translate3d(calc(${-index * 100}% + ${drag}px), 0, 0)`,
      transition: drag ? 'none' : 'transform .28s cubic-bezier(.22,1,.36,1)'
    }),
    [index, drag]
  );

  if (!cur) return null;
  const id = cur.id;
  const btn = 'w-10 h-10 rounded-full text-slate-600 hover:bg-slate-100 hover:text-slate-900 flex items-center justify-center shrink-0 disabled:opacity-35 disabled:hover:bg-transparent';
  // Every tool once: shown as a button on a computer; on a phone either in the bar ('bar'),
  // in ⋮ ('menu') or not at all ('none' — a phone pinches to zoom).
  type Tool = {
    key: string;
    label: string;
    icon: React.ReactNode;
    onClick: () => void;
    phone: 'bar' | 'menu' | 'none';
    on?: boolean;
    disabled?: boolean;
  };
  const tools: Tool[] = [
    {
      key: 'zoom-out',
      label: 'Zoom out',
      icon: <ZoomOut className="w-5 h-5" />,
      onClick: () => zoomStep(1 / 1.6),
      phone: 'none',
      disabled: !zoomed
    },
    {
      key: 'zoom-in',
      label: 'Zoom in',
      icon: <ZoomIn className="w-5 h-5" />,
      onClick: () => zoomStep(1.6),
      phone: 'none'
    },
    {
      key: 'rotate',
      label: 'Rotate',
      icon: <RotateCw className="w-5 h-5" />,
      onClick: () => setRot((r) => (r + 90) % 360),
      phone: 'bar'
    },
    {
      key: 'mark',
      label: 'Mark on photo',
      icon: <Pencil className="w-5 h-5" />,
      onClick: () => void openMarkup(),
      phone: 'menu'
    },
    ...(actions
      ? [
          {
            key: 'show',
            label: 'Show in chat',
            icon: <MessageSquareShare className="w-5 h-5" />,
            onClick: () => actions.showInChat(id),
            phone: 'menu' as const
          }
        ]
      : []),
    ...(actions && st
      ? [
          {
            key: 'reply',
            label: 'Reply',
            icon: <Reply className="w-5 h-5" />,
            onClick: () => actions.reply(id),
            phone: 'menu' as const
          },
          {
            key: 'react',
            label: 'React',
            icon: <Smile className="w-5 h-5" />,
            onClick: () => {
              setMenu(false);
              setReactOpen((v) => !v);
            },
            phone: 'menu' as const,
            on: reactOpen
          },
          {
            key: 'star',
            label: st.starred ? 'Unstar' : 'Star',
            icon: <Star className={`w-5 h-5 ${st.starred ? 'fill-amber-400 text-amber-500' : ''}`} />,
            onClick: () => void run('star', () => actions.star(id, !st.starred)),
            phone: 'bar' as const,
            on: st.starred,
            disabled: busy === 'star'
          },
          st.pinned
            ? {
                key: 'unpin',
                label: 'Unpin',
                icon: <PinOff className="w-5 h-5" />,
                onClick: () => void run('pin', () => actions.unpin(id)),
                phone: 'menu' as const,
                disabled: busy === 'pin'
              }
            : {
                key: 'pin',
                label: 'Pin',
                icon: <Pin className="w-5 h-5" />,
                onClick: () => actions.pin(id),
                phone: 'menu' as const
              },
          {
            key: 'forward',
            label: 'Forward',
            icon: <ForwardIcon className="w-5 h-5" />,
            onClick: () => actions.forward(id),
            phone: 'bar' as const
          }
        ]
      : []),
    {
      key: 'download',
      label: 'Download',
      icon: <Download className="w-5 h-5" />,
      onClick: () => void download(),
      phone: 'menu',
      disabled: saving
    },
    ...(onDelete
      ? [
          {
            key: 'delete',
            label: 'Delete photo',
            icon: <Trash2 className="w-5 h-5" />,
            onClick: () => void run('delete', async () => (await onDelete(id)) && remove(id)),
            phone: 'bar' as const,
            disabled: busy === 'delete'
          }
        ]
      : [])
  ];
  // ⋮ on every screen: Copy caption, Report to HR, Delete…
  const extra: Tool[] = [
    ...(cur.caption?.trim()
      ? [
          {
            key: 'copy',
            label: 'Copy caption',
            icon: <Copy className="w-4 h-4" />,
            onClick: () => void navigator.clipboard?.writeText(cur.caption || '').catch(() => {}),
            phone: 'menu' as const
          }
        ]
      : []),
    ...(galleryOk
      ? [
          {
            key: 'share',
            label: 'Share…',
            icon: <Share2 className="w-4 h-4" />,
            onClick: () => void download(true),
            phone: 'menu' as const,
            disabled: saving
          }
        ]
      : []),
    ...(actions && st?.canReport
      ? [
          {
            key: 'report',
            label: 'Report to HR',
            icon: <Flag className="w-4 h-4" />,
            onClick: () => actions.report(id),
            phone: 'menu' as const
          }
        ]
      : []),
    ...(actions && st
      ? [
          {
            key: 'hide',
            label: 'Delete for me',
            icon: <Trash2 className="w-4 h-4" />,
            onClick: () => void run('hide', async () => (await actions.deleteForMe(id)) && remove(id)),
            phone: 'menu' as const,
            on: true
          },
          ...(st.canUnsend
            ? [
                {
                  key: 'unsend',
                  label: st.unsendLabel,
                  icon: <Ban className="w-4 h-4" />,
                  onClick: () => void run('unsend', async () => (await actions.deleteForEveryone(id)) && remove(id)),
                  phone: 'menu' as const,
                  on: true
                }
              ]
            : [])
        ]
      : [])
  ];
  const phoneMenu = tools.filter((t) => t.phone === 'menu');
  const menuItem = (t: Tool, phoneOnly: boolean, danger = false) => (
    <button
      key={t.key}
      type="button"
      role="menuitem"
      disabled={t.disabled || !!busy}
      onClick={() => {
        setMenu(false);
        t.onClick();
      }}
      className={`w-full items-center gap-3 px-4 py-2.5 text-sm text-left hover:bg-black/5 disabled:opacity-50 ${phoneOnly ? 'flex md:hidden' : 'flex'} ${danger ? 'text-rose-600' : 'text-slate-800'}`}
    >
      <span className="w-4 h-4 flex items-center justify-center [&>svg]:w-4 [&>svg]:h-4">{t.icon}</span>
      {t.label}
    </button>
  );
  return createPortal(
    <div className="fixed inset-0 z-[95] flex flex-col bg-white text-slate-800 select-none" role="dialog" aria-modal="true" aria-label="Photo viewer" data-testid="chat-photo-viewer">
      {/* Top: who / when on the left; the tools, ⋮ and ✕ on the right (like WhatsApp). */}
      <div
        className="relative flex items-center gap-1 px-2 md:px-3 shrink-0 border-b border-slate-200 bg-white"
        style={{
          paddingTop: 'calc(var(--native-safe-area-inset-top, env(safe-area-inset-top, 0px)) + 0.5rem)',
          paddingBottom: '0.5rem'
        }}
      >
        <div className="min-w-0 flex-1 flex items-center gap-2.5 px-1" data-testid="chat-viewer-sender">
          {cur.sender_id ? <UserAvatar userId={cur.sender_id} name={cur.sender_name || ''} token={token} className="w-9 h-9 text-xs" /> : null}
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-900 truncate">{cur.sender_name || 'Photo'}</p>
            <p className="text-[11px] text-slate-500 flex items-center gap-2 min-w-0">
              <span className="truncate">{when(cur.created_at)}</span>
            </p>
          </div>
        </div>
        {tools.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={t.onClick}
            disabled={t.disabled}
            aria-label={t.label}
            title={t.label}
            aria-pressed={t.key === 'star' || t.key === 'react' ? !!t.on : undefined}
            className={`${btn} ${t.phone === 'bar' ? '' : 'max-md:hidden'} ${t.on && t.key === 'react' ? 'bg-slate-100 text-slate-900' : ''}`}
          >
            {t.icon}
          </button>
        ))}
        {(extra.length > 0 || phoneMenu.length > 0) && (
          <button
            type="button"
            onClick={() => {
              setReactOpen(false);
              setMenu((v) => !v);
            }}
            aria-label="More options"
            title="More options"
            aria-expanded={menu}
            className={`${btn} ${menu ? 'bg-slate-100 text-slate-900' : ''} ${extra.length ? '' : 'md:hidden'}`}
          >
            <MoreVertical className="w-5 h-5" />
          </button>
        )}
        <button type="button" onClick={onClose} aria-label="Close" title="Close" className={btn}>
          <X className="w-5 h-5" />
        </button>

        {/* React: the row under the bar, and every emoji. */}
        {reactOpen && st && actions && (
          <ViewerReactions
            testId="chat-viewer-reactions"
            mine={st.myReaction}
            busy={!!busy}
            onClose={() => setReactOpen(false)}
            onReact={(e) =>
              void run('react', async () => {
                await actions.react(cur.id, e);
                setReactOpen(false);
              })
            }
          />
        )}
        {/* ⋮ */}
        {menu && (
          <>
            <div className="fixed inset-0 z-10" onClick={() => setMenu(false)} />
            <div className="absolute right-2 top-full mt-1 z-20 w-60">
              <div className="liquid-glass liquid-glass-in rounded-2xl overflow-hidden py-1.5" role="menu" aria-label="Photo options">
                {phoneMenu.map((t) => menuItem(t, true))}
                {phoneMenu.length > 0 && extra.length > 0 && <div className="my-1 mx-3 border-t border-slate-200/70 md:hidden" />}
                {extra.map((t) => menuItem(t, false, t.key === 'hide' || t.key === 'unsend'))}
              </div>
            </div>
          </>
        )}
      </div>

      {/* The photos side by side; the track slides to the current one. */}
      <div
        className={`relative flex-1 min-h-0 ${zoomed ? '' : 'overflow-hidden'}`}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        ref={stageRef}
        onPointerDown={(e) => (pointerKind.current = e.pointerType)}
        onDoubleClick={(e) => {
          if (pointerKind.current === 'touch') return; // onTouchEnd has already done this double tap
          if ((e.target as HTMLElement).closest('[data-viewer-photo]')) toggleZoom(e.clientX, e.clientY);
        }}
        onContextMenu={(e) => (e.target as HTMLElement).closest('[data-viewer-photo]') && rightClick.open(e)}
        onMouseDown={(e) => {
          if (e.button) return; // the right button opens the menu, it does not drag
          dragged.current = false;
          mouse.current = {
            x: e.clientX,
            y: e.clientY,
            pan: { x: view.current.x, y: view.current.y }
          };
        }}
        onMouseMove={(e) => {
          const m = mouse.current;
          if (!m) return;
          if (Math.abs(e.clientX - m.x) + Math.abs(e.clientY - m.y) > 4) m.moved = dragged.current = true;
          if (view.current.scale > 1) applyView(view.current.scale, m.pan.x + e.clientX - m.x, m.pan.y + e.clientY - m.y);
        }}
        onMouseUp={() => (mouse.current = null)}
        onMouseLeave={() => (mouse.current = null)}
        // A mouse click on the dark space (not the photo, a button, or the end of a drag) closes the viewer.
        onClick={(e) => {
          if (dragged.current) return;
          if (pointerKind.current !== 'mouse') return;
          if ((e.target as HTMLElement).closest('[data-viewer-photo], button')) return;
          if (e.detail > 1) return;
          onClose();
        }}
        style={{ touchAction: 'none', cursor: zoomed ? 'grab' : 'zoom-in', clipPath: zoomed ? 'inset(0 0 -100vh 0)' : undefined }}
      >
        <div className="flex h-full" style={trackStyle} data-testid="chat-viewer-track">
          {images.map((im, i) => (
            <Slide key={im.id} token={token} id={im.id} active={i === index} rot={i === index ? rot : 0} loose={i === index && zoomed} />
          ))}
        </div>
        {/* ‹ › also leave while zoomed: they covered what is being read. The ← → keys still work. */}
        {many && index > 0 && (
          <button
            type="button"
            onClick={() => go(index - 1)}
            aria-label="Previous photo"
            className={`hidden md:flex absolute left-3 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-white text-slate-700 border border-slate-200 shadow-md hover:bg-slate-50 items-center justify-center transition-[opacity,visibility] duration-200 ${zoomed ? 'opacity-0 invisible' : ''}`}
          >
            <ChevronLeft className="w-6 h-6" />
          </button>
        )}
        {many && index < images.length - 1 && (
          <button
            type="button"
            onClick={() => go(index + 1)}
            aria-label="Next photo"
            className={`hidden md:flex absolute right-3 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-white text-slate-700 border border-slate-200 shadow-md hover:bg-slate-50 items-center justify-center transition-[opacity,visibility] duration-200 ${zoomed ? 'opacity-0 invisible' : ''}`}
          >
            <ChevronRight className="w-6 h-6" />
          </button>
        )}
      </div>

      {/* Caption and thumbnails: out of the way while zoomed (24 Dec 2026). They keep their place, so the spot zoomed at doesn't jump. */}
      <div ref={footRef} data-testid="chat-viewer-foot" className={`relative shrink-0 min-w-0 transition-[opacity,visibility] duration-200 ${zoomed ? 'opacity-0 invisible' : ''}`}>
        {/* Which one of the photos sent together this is ("2 of 3", like WhatsApp). The line keeps its height for a single photo, so the picture doesn't jump. */}
        {many && (
          <p data-testid="chat-viewer-count" aria-live="polite" className="h-7 flex items-center justify-center text-sm tabular-nums text-slate-500">
            {to > from ? `${(images[from].id < images[to].id ? shown - from : to - shown) + 1} of ${to - from + 1}` : ''}
          </p>
        )}
        {/* The words sent with this photo. */}
        {!!cur.caption?.trim() && (
          <div
            data-testid="chat-viewer-caption"
            className="shrink-0 max-h-[22vh] overflow-y-auto px-4 pt-1 pb-2 text-center text-[15px] leading-snug text-slate-800 whitespace-pre-wrap break-words select-text"
            style={
              many
                ? undefined
                : {
                    paddingBottom: 'calc(var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + 0.75rem)'
                  }
            }
          >
            {cur.caption}
          </div>
        )}

        {/* Every photo of the conversation: a full-width strip, the one shown framed in green and always in the middle (WhatsApp's way, 26 Dec 2026). */}
        {many && (
          <div className="relative z-[2] h-px shrink-0 bg-slate-200">
            {/* The line is 1 px; this takes the finger, 25 px high. A phone's browser moves a press to the nearest thing that
                takes clicks — the thumbnail under it — so this has a click handler too, though it does nothing (27 Dec 2026). */}
            <div
              data-testid="chat-viewer-line"
              role="slider"
              aria-label="Photo"
              aria-valuemin={1}
              aria-valuemax={images.length}
              aria-valuenow={shown + 1}
              onPointerDown={(e) => {
                if (e.button) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                onScrub(e);
              }}
              onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && onScrub(e)}
              onPointerUp={endScrub}
              onPointerCancel={endScrub}
              onClick={() => undefined}
              className="absolute inset-x-0 -inset-y-3 cursor-pointer touch-none"
            >
              <span ref={markRef} aria-hidden data-testid="chat-viewer-mark" className="pointer-events-none absolute top-[11px] h-[3px] w-[34px] md:w-[54px] rounded-full bg-emerald-500" />
            </div>
          </div>
        )}
        {many && (
          <div
            ref={stripRef}
            data-testid="chat-viewer-strip"
            onScroll={placeMark}
            onMouseDown={(e) => {
              if (e.button) return;
              e.preventDefault(); // no dragging of the picture itself
              stripDrag.current = { x: e.clientX, left: e.currentTarget.scrollLeft, moved: false };
            }}
            onClickCapture={(e) => stripDrag.current?.moved && e.stopPropagation()}
            // Half a screen of empty space at each end (half a thumbnail and the gap less), so the first and the last can stand in the middle too.
            className="flex gap-2.5 overflow-x-auto no-scrollbar pt-3 shrink-0 justify-start bg-white before:content-[''] before:shrink-0 before:w-[calc(50%-38px)] md:before:w-[calc(50%-46px)] after:content-[''] after:shrink-0 after:w-[calc(50%-38px)] md:after:w-[calc(50%-46px)]"
            style={{
              paddingBottom: 'calc(var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + 0.75rem)'
            }}
          >
            {images.map((im, i) => (
              <Thumb key={im.id} token={token} id={im.id} on={i === shown} other={i < from || i > to} onClick={() => go(i)} />
            ))}
          </div>
        )}
      </div>
      {rightClick.node}
      {marking && (
        // It is drawn on document.body, not in the dashboard's chat window: it must clear the keyboard itself.
        <KeyboardAvoided value={false}>
          <ChatPhotoMarkup
            src={marking}
            rotation={rot}
            name={cur.filename || `chat-photo-${cur.id}`}
            onClose={() => setMarking(null)}
            mentions={mentions}
            token={token}
            onSend={
              onSendMarked
                ? (blob, filename, caption, mentionIds) => {
                    onSendMarked(blob, filename, cur.id, caption, mentionIds);
                    setMarking(null);
                    onClose();
                  }
                : undefined
            }
          />
        </KeyboardAvoided>
      )}
    </div>,
    document.body
  );
};
