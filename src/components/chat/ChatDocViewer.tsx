/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat -> tap a PDF: the whole document full-screen, like WhatsApp's PDF
// viewer (20 Dec 2026), instead of the small popup every other page uses.
//   - top: the sender's picture, "Name · file.pdf" and when it was sent; on the
//     right Search, Show in chat, React, Star, Pin, Forward, Download, ⋮
//     (Reply, Share…, Report to HR, Delete…) and ✕ — the message actions are
//     the chat's own (ChatViewerActions, the same calls and permissions as the
//     message menu and the photo viewer); on a phone the less used ones go in ⋮;
//   - the pages one under the other on a grey page, as wide as fits (up to an
//     A4-ish 1100 px), drawn only when they come near the screen;
//   - a floating rail at the right: the page shown / page count, ↑ ↓ to the
//     previous / next page, Zoom in / Zoom out (Ctrl + / Ctrl −, Ctrl + wheel);
//   - Search (Ctrl F): every match yellow, the current one orange, "2 of 7"
//     and ↑ ↓ (Enter / Shift Enter) to move between them;
//   - the words can be selected and copied (a pdf.js text layer over each
//     page; scanned PDFs, pictures only, have no words to copy);
//   - ✕, Esc or the phone's Back button closes it.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ban, ChevronDown, ChevronUp, Download, Flag, Loader2, MessageSquareShare, MoreVertical, Pin, PinOff, Reply, Search, Share2, Smile, Star, Trash2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { UserAvatar } from '../UserAvatar';
import { loadPdfjs } from '../../lib/pdfjs';
import { canSaveToGallery, saveBlobCrossPlatform, shareBlobCrossPlatform } from '../../lib/saveFile';
import { useBackButtonClose } from '../../lib/useBackButtonClose';
import { chatAttachmentUrl, type ChatViewerActions } from './ChatImageViewer';
import { ForwardIcon } from './ForwardIcon';

export interface ChatDocItem {
  id: number;
  sender_id?: number | null;
  sender_name?: string | null;
  created_at?: string | null;
  filename?: string | null;
}

const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const ZOOMS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const MAX_W = 1100;

const when = (s?: string | null) => {
  if (!s) return '';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  const t = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const day = new Date(d);
  day.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((today.getTime() - day.getTime()) / 86400000);
  if (diff === 0) return `Today at ${t}`;
  if (diff === 1) return `Yesterday at ${t}`;
  return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} at ${t}`;
};

type Hit = { page: number; left: number; top: number; width: number; height: number };
type TextItem = { str: string; tx: number[]; w: number };

export const ChatDocViewer: React.FC<{
  token: string;
  item: ChatDocItem;
  actions?: ChatViewerActions;
  onClose: () => void;
}> = ({ token, item, actions, onClose }) => {
  useBackButtonClose(true, onClose);
  const id = item.id;
  const fileName = item.filename || `chat-file-${id}.pdf`;
  const [st, setSt] = useState(() => actions?.state(id) ?? null);
  const refreshState = () => setSt(actions?.state(id) ?? null);
  const [doc, setDoc] = useState<any>(null);
  const [error, setError] = useState('');
  // Each page's size at scale 1 (points), known before it is drawn.
  const [sizes, setSizes] = useState<{ w: number; h: number }[]>([]);
  const [boxW, setBoxW] = useState(800);
  const [zoom, setZoom] = useState(1);
  const [cur, setCur] = useState(1);
  const [menu, setMenu] = useState(false);
  const [reactOpen, setReactOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const [saving, setSaving] = useState(false);
  const [galleryOk, setGalleryOk] = useState(false);
  const [gone, setGone] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pageEls = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    void canSaveToGallery().then(setGalleryOk);
  }, []);

  // Load the PDF (the same object URL the bubble's card already fetched).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const url = await chatAttachmentUrl(token, id);
        if (!url) throw new Error('Could not open the file.');
        const data = new Uint8Array(await (await fetch(url)).arrayBuffer());
        const pdfjs = await loadPdfjs();
        const d = await pdfjs.getDocument({ data }).promise;
        if (cancelled) return;
        const s: { w: number; h: number }[] = [];
        for (let n = 1; n <= d.numPages; n++) {
          const vp = (await d.getPage(n)).getViewport({ scale: 1 });
          s.push({ w: vp.width, h: vp.height });
        }
        if (cancelled) return;
        setSizes(s);
        setDoc(d);
      } catch (e: any) {
        if (!cancelled) setError(e?.message || 'Could not open the file.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, id]);

  // The width the pages fit into.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setBoxW(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const phone = boxW < 640;
  const fitW = Math.min(MAX_W, boxW - (phone ? 16 : 120));
  const pageW = (n: number) => Math.round(fitW * zoom);
  const scaleOf = (n: number) => (sizes[n - 1] ? pageW(n) / sizes[n - 1].w : 1);

  // Which page is shown: the one covering the middle of the screen.
  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const mid = el.scrollTop + el.clientHeight / 3;
    let p = 1;
    pageEls.current.forEach((pe, i) => {
      if (pe && pe.offsetTop <= mid) p = i + 1;
    });
    setCur(p);
  }, []);

  const goPage = (n: number) => {
    const pe = pageEls.current[n - 1];
    const el = scrollRef.current;
    if (pe && el) el.scrollTo({ top: pe.offsetTop - 12, behavior: 'smooth' });
  };

  // Zoom keeping the same spot of the document at the top.
  const setZoomKeep = (z: number) => {
    const el = scrollRef.current;
    const ratio = el && el.scrollHeight ? el.scrollTop / el.scrollHeight : 0;
    setZoom(z);
    requestAnimationFrame(() => {
      if (el) el.scrollTop = ratio * el.scrollHeight;
    });
  };
  const zoomIn = () => setZoomKeep(ZOOMS.find((z) => z > zoom + 0.001) ?? zoom);
  const zoomOut = () => setZoomKeep([...ZOOMS].reverse().find((z) => z < zoom - 0.001) ?? zoom);

  // ── Search ──────────────────────────────────────────────────────────────
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hitIdx, setHitIdx] = useState(0);
  const texts = useRef<Map<number, TextItem[]>>(new Map());
  const [matches, setMatches] = useState<{ page: number; item: number; start: number; len: number }[]>([]);
  const searchInput = useRef<HTMLInputElement>(null);
  const textOf = async (n: number): Promise<TextItem[]> => {
    const have = texts.current.get(n);
    if (have) return have;
    const tc = await (await doc.getPage(n)).getTextContent();
    const items: TextItem[] = (tc.items as any[]).filter((i) => typeof i.str === 'string').map((i) => ({ str: i.str, tx: i.transform, w: i.width }));
    texts.current.set(n, items);
    return items;
  };
  useEffect(() => {
    if (!doc) return;
    const q = query.trim().toLowerCase();
    if (!q) {
      setMatches([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(async () => {
      const found: { page: number; item: number; start: number; len: number }[] = [];
      for (let n = 1; n <= doc.numPages; n++) {
        const items = await textOf(n);
        items.forEach((it, i) => {
          const s = it.str.toLowerCase();
          let k = s.indexOf(q);
          while (k >= 0) {
            found.push({ page: n, item: i, start: k, len: q.length });
            k = s.indexOf(q, k + q.length);
          }
        });
        if (cancelled) return;
      }
      setMatches(found);
      setHitIdx(0);
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, doc]);
  // A match as a box on its page, in CSS pixels at the current size.
  const hitBox = (m: { page: number; item: number; start: number; len: number }): Hit | null => {
    const it = texts.current.get(m.page)?.[m.item];
    const size = sizes[m.page - 1];
    if (!it || !size) return null;
    const sc = scaleOf(m.page);
    const [a, b, c, d, e, f] = it.tx;
    const fontH = Math.hypot(c, d) * sc;
    const x = e * sc;
    const y = (size.h - f) * sc;
    const w = it.w * sc;
    const per = it.str.length ? w / it.str.length : 0;
    void a;
    void b;
    return { page: m.page, left: x + per * m.start, top: y - fontH * 0.95, width: Math.max(per * m.len, 4), height: fontH * 1.2 };
  };
  const goHit = (i: number) => {
    if (!matches.length) return;
    const k = (i + matches.length) % matches.length;
    setHitIdx(k);
    const m = matches[k];
    const box = hitBox(m);
    const pe = pageEls.current[m.page - 1];
    const el = scrollRef.current;
    if (pe && el && box) el.scrollTo({ top: pe.offsetTop + box.top - el.clientHeight / 3, behavior: 'smooth' });
  };
  useEffect(() => {
    if (matches.length) goHit(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matches]);
  const openSearch = () => {
    setMenu(false);
    setSearchOpen(true);
    setTimeout(() => searchInput.current?.focus(), 30);
  };

  // Keys: Esc, Ctrl F, Ctrl + / −, Page Up / Down.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (searchOpen) {
          setSearchOpen(false);
          setQuery('');
        } else onClose();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        openSearch();
      } else if ((e.ctrlKey || e.metaKey) && (e.key === '+' || e.key === '=')) {
        e.preventDefault();
        zoomIn();
      } else if ((e.ctrlKey || e.metaKey) && e.key === '-') {
        e.preventDefault();
        zoomOut();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  // Ctrl + wheel zooms the document, not the browser.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (e.deltaY < 0) zoomIn();
      else zoomOut();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  const download = async (share = false) => {
    setSaving(true);
    try {
      const url = await chatAttachmentUrl(token, id);
      if (!url) return;
      const blob = await (await fetch(url)).blob();
      await (share ? shareBlobCrossPlatform : saveBlobCrossPlatform)(blob, fileName);
    } finally {
      setSaving(false);
    }
  };
  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
    } finally {
      setBusy('');
      refreshState();
    }
  };

  const btn = 'w-10 h-10 rounded-full text-slate-600 hover:bg-slate-100 hover:text-slate-900 flex items-center justify-center shrink-0 disabled:opacity-35 disabled:hover:bg-transparent';
  type Tool = { key: string; label: string; icon: React.ReactNode; onClick: () => void; phone: 'bar' | 'menu'; on?: boolean; disabled?: boolean };
  const s = gone ? null : st;
  const tools: Tool[] = [
    { key: 'search', label: 'Search', icon: <Search className="w-5 h-5" />, onClick: openSearch, phone: 'bar', on: searchOpen },
    ...(actions ? [{ key: 'show', label: 'Show in chat', icon: <MessageSquareShare className="w-5 h-5" />, onClick: () => actions.showInChat(id), phone: 'menu' as const }] : []),
    ...(actions && s
      ? [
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
            label: s.starred ? 'Unstar' : 'Star',
            icon: <Star className={`w-5 h-5 ${s.starred ? 'fill-amber-400 text-amber-500' : ''}`} />,
            onClick: () => void run('star', () => actions.star(id, !s.starred)),
            phone: 'menu' as const,
            on: s.starred,
            disabled: busy === 'star'
          },
          s.pinned
            ? { key: 'unpin', label: 'Unpin', icon: <PinOff className="w-5 h-5" />, onClick: () => void run('pin', () => actions.unpin(id)), phone: 'menu' as const, disabled: busy === 'pin' }
            : { key: 'pin', label: 'Pin', icon: <Pin className="w-5 h-5" />, onClick: () => actions.pin(id), phone: 'menu' as const },
          { key: 'forward', label: 'Forward', icon: <ForwardIcon className="w-5 h-5" />, onClick: () => actions.forward(id), phone: 'bar' as const }
        ]
      : []),
    { key: 'download', label: 'Download', icon: <Download className="w-5 h-5" />, onClick: () => void download(), phone: 'bar', disabled: saving }
  ];
  const extra: Tool[] = [
    ...(actions && s ? [{ key: 'reply', label: 'Reply', icon: <Reply className="w-4 h-4" />, onClick: () => actions.reply(id), phone: 'menu' as const }] : []),
    ...(galleryOk ? [{ key: 'share', label: 'Share…', icon: <Share2 className="w-4 h-4" />, onClick: () => void download(true), phone: 'menu' as const, disabled: saving }] : []),
    ...(actions && s?.canReport ? [{ key: 'report', label: 'Report to HR', icon: <Flag className="w-4 h-4" />, onClick: () => actions.report(id), phone: 'menu' as const }] : []),
    ...(actions && s
      ? [
          {
            key: 'hide',
            label: 'Delete for me',
            icon: <Trash2 className="w-4 h-4" />,
            onClick: () =>
              void run('hide', async () => {
                if (await actions.deleteForMe(id)) {
                  setGone(true);
                  onClose();
                }
              }),
            phone: 'menu' as const
          },
          ...(s.canUnsend
            ? [
                {
                  key: 'unsend',
                  label: s.unsendLabel,
                  icon: <Ban className="w-4 h-4" />,
                  onClick: () =>
                    void run('unsend', async () => {
                      if (await actions.deleteForEveryone(id)) {
                        setGone(true);
                        onClose();
                      }
                    }),
                  phone: 'menu' as const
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
  const count = sizes.length;
  const hitsOn = useMemo(() => {
    const by = new Map<number, { box: Hit; current: boolean }[]>();
    matches.forEach((m, i) => {
      const box = hitBox(m);
      if (!box) return;
      const list = by.get(m.page) || [];
      list.push({ box, current: i === hitIdx });
      by.set(m.page, list);
    });
    return by;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matches, hitIdx, zoom, fitW, sizes]);

  return createPortal(
    <div className="fixed inset-0 z-[95] flex flex-col bg-white text-slate-800" role="dialog" aria-modal="true" aria-label={fileName} data-testid="chat-doc-viewer">
      <div
        className="relative flex items-center gap-1 px-2 md:px-3 shrink-0 border-b border-slate-200 bg-white"
        style={{ paddingTop: 'calc(var(--native-safe-area-inset-top, env(safe-area-inset-top, 0px)) + 0.5rem)', paddingBottom: '0.5rem' }}
      >
        <div className="min-w-0 flex-1 flex items-center gap-2.5 px-1">
          {item.sender_id ? <UserAvatar userId={item.sender_id} name={item.sender_name || ''} token={token} className="w-9 h-9 text-xs" /> : null}
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-900 truncate" data-testid="chat-doc-title">
              {item.sender_name ? `${item.sender_name} · ` : ''}
              {fileName}
            </p>
            <p className="text-[11px] text-slate-500 truncate">
              {when(item.created_at)}
              {count > 0 && <span className="md:hidden"> · {count} page{count === 1 ? '' : 's'}</span>}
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
            aria-pressed={t.key === 'star' || t.key === 'react' || t.key === 'search' ? !!t.on : undefined}
            className={`${btn} ${t.phone === 'bar' ? '' : 'max-md:hidden'} ${t.on && t.key !== 'star' ? 'bg-slate-100 text-slate-900' : ''}`}
          >
            {t.icon}
          </button>
        ))}
        {(extra.length > 0 || phoneMenu.length > 0) && (
          <button
            type="button"
            onClick={() => {
              setReactOpen(false);
              refreshState();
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

        {reactOpen && s && actions && (
          <div className="absolute right-3 top-full mt-2 z-20">
            <div className="liquid-glass liquid-glass-in rounded-full px-2 py-1.5 flex items-center gap-1">
              {QUICK.map((e) => (
                <button
                  key={e}
                  type="button"
                  disabled={!!busy}
                  onClick={() =>
                    void run('react', async () => {
                      await actions.react(id, e);
                      setReactOpen(false);
                    })
                  }
                  aria-label={`React ${e}`}
                  className={`w-10 h-10 rounded-full text-2xl leading-none flex items-center justify-center hover:scale-110 transition-transform ${s.myReaction === e ? 'bg-emerald-100 ring-1 ring-emerald-400' : ''}`}
                >
                  {e}
                </button>
              ))}
            </div>
          </div>
        )}
        {menu && (
          <>
            <div className="fixed inset-0 z-10" onClick={() => setMenu(false)} />
            <div className="absolute right-2 top-full mt-1 z-20 w-60">
              <div className="liquid-glass liquid-glass-in rounded-2xl overflow-hidden py-1.5" role="menu" aria-label="File options">
                {phoneMenu.map((t) => menuItem(t, true))}
                {phoneMenu.length > 0 && extra.length > 0 && <div className="my-1 mx-3 border-t border-slate-200/70 md:hidden" />}
                {extra.map((t) => menuItem(t, false, t.key === 'hide' || t.key === 'unsend'))}
              </div>
            </div>
          </>
        )}
      </div>

      {searchOpen && (
        <div className="shrink-0 flex items-center gap-1.5 px-3 py-2 border-b border-slate-200 bg-white" data-testid="chat-doc-search">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            ref={searchInput}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                goHit(hitIdx + (e.shiftKey ? -1 : 1));
              }
            }}
            placeholder="Search in this document"
            aria-label="Search in this document"
            className="flex-1 min-w-0 bg-transparent text-sm outline-none py-1"
          />
          <span className="text-xs text-slate-500 tabular-nums shrink-0" data-testid="chat-doc-search-count">
            {query.trim() ? (matches.length ? `${hitIdx + 1} of ${matches.length}` : 'No results') : ''}
          </span>
          <button type="button" onClick={() => goHit(hitIdx - 1)} disabled={!matches.length} aria-label="Previous match" className="w-8 h-8 rounded-full hover:bg-slate-100 flex items-center justify-center disabled:opacity-35">
            <ChevronUp className="w-4 h-4" />
          </button>
          <button type="button" onClick={() => goHit(hitIdx + 1)} disabled={!matches.length} aria-label="Next match" className="w-8 h-8 rounded-full hover:bg-slate-100 flex items-center justify-center disabled:opacity-35">
            <ChevronDown className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setSearchOpen(false);
              setQuery('');
            }}
            aria-label="Close search"
            className="w-8 h-8 rounded-full hover:bg-slate-100 flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="relative flex-1 min-h-0">
        <div ref={scrollRef} onScroll={onScroll} className="absolute inset-0 overflow-auto bg-slate-100" data-testid="chat-doc-pages">
          {error ? (
            <div className="h-full flex items-center justify-center text-sm text-rose-600 p-6 text-center">{error}</div>
          ) : !doc ? (
            <div className="h-full flex items-center justify-center text-slate-500 text-sm gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Opening…
            </div>
          ) : (
            <div className="py-4 px-2 sm:px-6 flex flex-col items-center gap-3 w-max min-w-full">
              {sizes.map((sz, i) => (
                <PdfPage
                  key={i}
                  doc={doc}
                  n={i + 1}
                  width={pageW(i + 1)}
                  height={Math.round((pageW(i + 1) * sz.h) / sz.w)}
                  root={scrollRef}
                  hits={hitsOn.get(i + 1)}
                  setRef={(el) => (pageEls.current[i] = el)}
                />
              ))}
            </div>
          )}
        </div>

        {/* The page rail (like WhatsApp): page shown / count, previous / next, zoom. */}
        {doc && (
          <div
            className="absolute right-2 sm:right-4 sm:top-1/2 sm:-translate-y-1/2 max-sm:bottom-3 z-10 flex flex-col items-center gap-0.5 rounded-2xl bg-white border border-slate-200 shadow-lg p-1.5"
            data-testid="chat-doc-rail"
          >
            <span className="w-9 h-9 rounded-lg border border-slate-300 flex items-center justify-center text-sm font-semibold tabular-nums" aria-label="Page shown" data-testid="chat-doc-page">
              {cur}
            </span>
            <span className="w-9 h-7 flex items-center justify-center text-xs text-slate-500 tabular-nums" aria-label="Page count">
              {count}
            </span>
            <div className="w-7 border-t border-slate-200 my-0.5" />
            <button type="button" onClick={() => goPage(cur - 1)} disabled={cur <= 1} aria-label="Previous page" title="Previous page" className="w-9 h-9 rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-600 disabled:opacity-30">
              <ChevronUp className="w-5 h-5" />
            </button>
            <button type="button" onClick={() => goPage(cur + 1)} disabled={cur >= count} aria-label="Next page" title="Next page" className="w-9 h-9 rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-600 disabled:opacity-30">
              <ChevronDown className="w-5 h-5" />
            </button>
            <div className="w-7 border-t border-slate-200 my-0.5" />
            <button type="button" onClick={zoomIn} disabled={zoom >= ZOOMS[ZOOMS.length - 1]} aria-label="Zoom in" title="Zoom in" className="w-9 h-9 rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-600 disabled:opacity-30">
              <ZoomIn className="w-5 h-5" />
            </button>
            <button type="button" onClick={zoomOut} disabled={zoom <= ZOOMS[0]} aria-label="Zoom out" title="Zoom out" className="w-9 h-9 rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-600 disabled:opacity-30">
              <ZoomOut className="w-5 h-5" />
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
};

// One page: a white sheet of the right size at once, drawn when it comes near
// the screen (and again, sharper, after a zoom).
const PdfPage: React.FC<{
  doc: any;
  n: number;
  width: number;
  height: number;
  root: React.RefObject<HTMLDivElement | null>;
  hits?: { box: Hit; current: boolean }[];
  setRef: (el: HTMLDivElement | null) => void;
}> = ({ doc, n, width, height, root, hits, setRef }) => {
  const wrap = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const drawn = useRef(0);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => setNear(es[0].isIntersecting), { root: root.current, rootMargin: '800px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);
  useEffect(() => {
    if (!near || drawn.current === width) return;
    let task: any = null;
    let cancelled = false;
    const t = setTimeout(async () => {
      const page = await doc.getPage(n);
      if (cancelled || !canvas.current) return;
      const base = page.getViewport({ scale: 1 });
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const vp = page.getViewport({ scale: (width / base.width) * dpr });
      const off = document.createElement('canvas');
      off.width = Math.floor(vp.width);
      off.height = Math.floor(vp.height);
      task = page.render({ canvasContext: off.getContext('2d')!, viewport: vp, canvas: off } as any);
      try {
        await task.promise;
      } catch {
        return;
      }
      if (cancelled || !canvas.current) return;
      const c = canvas.current;
      c.width = off.width;
      c.height = off.height;
      c.getContext('2d')!.drawImage(off, 0, 0);
      drawn.current = width;
      // The words as invisible, selectable text over the picture, so they can be copied (pdf.js TextLayer).
      const tdiv = textRef.current;
      if (!tdiv) return;
      try {
        const pdfjs = await loadPdfjs();
        const cssVp = page.getViewport({ scale: width / base.width });
        const holder = document.createElement('div');
        holder.className = 'chat-doc-text';
        holder.style.setProperty('--total-scale-factor', String(cssVp.scale));
        const tl = new (pdfjs as any).TextLayer({ textContentSource: await page.getTextContent(), container: holder, viewport: cssVp });
        await tl.render();
        if (cancelled) return;
        const end = document.createElement('div');
        end.className = 'endOfContent';
        holder.append(end);
        // Dragging over empty space keeps selecting the words (as in pdf.js's own viewer).
        holder.addEventListener('mousedown', () => holder.classList.add('selecting'));
        window.addEventListener('mouseup', () => holder.classList.remove('selecting'));
        tdiv.replaceChildren(holder);
      } catch {
        /* the page still shows; only copying is unavailable */
      }
    }, drawn.current ? 120 : 0);
    return () => {
      cancelled = true;
      clearTimeout(t);
      task?.cancel?.();
    };
  }, [near, width, doc, n]);
  return (
    <div
      ref={(el) => {
        wrap.current = el;
        setRef(el);
      }}
      className="relative bg-white shadow-md shrink-0"
      style={{ width, height }}
      aria-label={`Page ${n}`}
      data-page={n}
    >
      <canvas ref={canvas} className="absolute inset-0 w-full h-full" />
      {hits?.map((h, i) => (
        <span
          key={i}
          className={`absolute rounded-sm pointer-events-none ${h.current ? 'bg-orange-400/45 ring-2 ring-orange-500' : 'bg-yellow-300/50'}`}
          style={{ left: h.box.left, top: h.box.top, width: h.box.width, height: h.box.height }}
        />
      ))}
      <div ref={textRef} className="absolute inset-0" />
    </div>
  );
};
