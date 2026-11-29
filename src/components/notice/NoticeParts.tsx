/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// The pieces every notice is drawn with — the login popup, the Notice Board,
// and the composer's preview: the formatted text (with its pictures fetched
// behind the sign-in), the cover picture, the attachments.

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, Download, Pin, AlertTriangle, Megaphone, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useBackButtonClose } from '../../lib/useBackButtonClose';
import { sanitizeNoticeHtml, withLineBreaks, deferNoticeImages } from '../../lib/noticeHtml';
import { noticeFileObjectUrl, downloadNoticeFile, fileSize } from '../../lib/noticeFilesClient';
import type { NoticeFile, NoticePriority } from '../../types';

export const NOTICE_CONTENT_CLASS = 'notice-content';

export const NoticeContent: React.FC<{ html: string; token: string; className?: string }> = ({ html, token, className = '' }) => {
  const ref = useRef<HTMLDivElement>(null);
  const clean = deferNoticeImages(withLineBreaks(sanitizeNoticeHtml(html)));
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.querySelectorAll<HTMLImageElement>('img[data-nsrc]').forEach((img) => {
      const u = img.getAttribute('data-nsrc')!;
      noticeFileObjectUrl(token, u)
        .then((src) => {
          img.src = src;
        })
        .catch(() => {
          img.alt = img.alt || 'Picture unavailable';
        });
    });
  }, [clean, token]);
  // A picture in the text opens full screen with zoom (29 Nov 2026: a
  // scanned schedule was too small to read in the reader).
  const [zoomed, setZoomed] = useState<{ src: string; alt: string } | null>(null);
  const onClick = (e: React.MouseEvent) => {
    const img = (e.target as HTMLElement).closest('img') as HTMLImageElement | null;
    if (!img || !img.src || img.closest('a')) return;
    e.preventDefault();
    setZoomed({ src: img.src, alt: img.alt || '' });
  };
  return (
    <>
      <div ref={ref} onClick={onClick} className={`${NOTICE_CONTENT_CLASS} [&_img]:cursor-zoom-in ${className}`} dangerouslySetInnerHTML={{ __html: clean }} />
      {zoomed && <NoticeImageZoom src={zoomed.src} alt={zoomed.alt} onClose={() => setZoomed(null)} />}
    </>
  );
};

// Full-screen picture: fits the screen first; + / − (or a click / double-tap)
// to enlarge and scroll around; pinch-zoom works on phones. Liquid-glass chips.
export const NoticeImageZoom: React.FC<{ src: string; alt?: string; onClose: () => void }> = ({ src, alt, onClose }) => {
  const [scale, setScale] = useState(1);
  useBackButtonClose(true, onClose);
  const step = (d: number) => setScale((v) => Math.min(4, Math.max(1, Math.round((v + d) * 4) / 4)));
  return createPortal(
    <div className="fixed inset-0 z-[140] liquid-glass-backdrop flex flex-col" role="dialog" aria-modal="true" aria-label="Picture" data-testid="notice-image-zoom">
      <div className="flex items-center justify-end gap-2 p-3 shrink-0" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <button type="button" onClick={() => step(-0.5)} disabled={scale <= 1} aria-label="Zoom out" className="liquid-glass-chip w-10 h-10 rounded-full flex items-center justify-center text-slate-700 disabled:opacity-40">
          <ZoomOut className="w-5 h-5" />
        </button>
        <span className="liquid-glass-chip rounded-full px-3 h-10 flex items-center text-xs font-bold text-slate-700 tabular-nums">{Math.round(scale * 100)}%</span>
        <button type="button" onClick={() => step(0.5)} disabled={scale >= 4} aria-label="Zoom in" className="liquid-glass-chip w-10 h-10 rounded-full flex items-center justify-center text-slate-700 disabled:opacity-40">
          <ZoomIn className="w-5 h-5" />
        </button>
        <button type="button" onClick={onClose} aria-label="Close" className="liquid-glass-chip w-10 h-10 rounded-full flex items-center justify-center text-slate-700 ml-2">
          <X className="w-5 h-5" />
        </button>
      </div>
      <div className="flex-1 overflow-auto overscroll-contain px-3 pb-3" onClick={(e) => e.target === e.currentTarget && onClose()}>
        <img
          src={src}
          alt={alt}
          onClick={() => setScale((v) => (v > 1 ? 1 : 2))}
          className={`block mx-auto rounded-2xl bg-white shadow-xl select-none ${scale > 1 ? 'cursor-zoom-out max-w-none' : 'cursor-zoom-in max-w-full max-h-full object-contain'}`}
          style={scale > 1 ? { width: `${scale * 100}%` } : undefined}
          draggable={false}
        />
      </div>
    </div>,
    document.body
  );
};

// fit 'contain': the whole picture, never cropped (a designed cover often has
// its own words on it); 'cover' (default) fills a fixed-size box, for list cards.
export const NoticeCover: React.FC<{ file: NoticeFile | null | undefined; token: string; className?: string; localUrl?: string | null; fit?: 'cover' | 'contain' }> = ({
  file,
  token,
  className = '',
  localUrl,
  fit = 'cover'
}) => {
  const [src, setSrc] = useState<string | null>(localUrl || null);
  useEffect(() => {
    if (localUrl) return setSrc(localUrl);
    if (!file) return setSrc(null);
    let alive = true;
    noticeFileObjectUrl(token, file.url)
      .then((s) => alive && setSrc(s))
      .catch(() => alive && setSrc(null));
    return () => {
      alive = false;
    };
  }, [file?.url, token, localUrl]);
  if (!file && !localUrl) return null;
  return src ? <img src={src} alt="" className={`w-full ${fit === 'contain' ? 'object-contain' : 'object-cover'} ${className}`} /> : <div className={`w-full bg-gradient-to-br from-violet-200 to-pink-200 ${className}`} />;
};

export const NoticeAttachments: React.FC<{ files: NoticeFile[]; token: string; compact?: boolean }> = ({ files, token, compact }) => {
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!files.length) return null;
  return (
    <div className="mt-3 space-y-1.5">
      {files.map((f) => (
        <button
          key={f.id}
          type="button"
          onClick={async () => {
            setBusy(f.id);
            setErr(null);
            try {
              await downloadNoticeFile(token, f);
            } catch (e: any) {
              setErr(e.message);
            } finally {
              setBusy(null);
            }
          }}
          className={`w-full flex items-center gap-2.5 rounded-xl bg-slate-100/80 hover:bg-slate-200/70 text-left ${compact ? 'px-2.5 py-2' : 'px-3 py-2.5'}`}
        >
          <FileText className="w-4 h-4 text-violet-600 shrink-0" />
          <span className="text-xs font-semibold text-slate-800 truncate flex-1">{f.name}</span>
          <span className="text-[10.5px] text-slate-500 shrink-0">{fileSize(f.size)}</span>
          <Download className={`w-3.5 h-3.5 text-slate-500 shrink-0 ${busy === f.id ? 'animate-bounce' : ''}`} />
        </button>
      ))}
      {err && <p className="text-[11px] text-rose-600">{err}</p>}
    </div>
  );
};

export const PRIORITY_STYLE: Record<NoticePriority, { label: string; cls: string }> = {
  normal: { label: 'Notice', cls: 'bg-slate-100 text-slate-700' },
  important: { label: 'Important', cls: 'bg-violet-100 text-violet-700' },
  urgent: { label: 'Urgent', cls: 'bg-rose-600 text-white' }
};

export const NoticeBadges: React.FC<{ priority?: NoticePriority; pinned?: boolean }> = ({ priority = 'important', pinned }) => (
  <span className="inline-flex items-center gap-1.5">
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide ${PRIORITY_STYLE[priority].cls}`}>
      {priority === 'urgent' ? <AlertTriangle className="w-3 h-3" /> : <Megaphone className="w-3 h-3" />}
      {PRIORITY_STYLE[priority].label}
    </span>
    {pinned && (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">
        <Pin className="w-3 h-3" /> Pinned
      </span>
    )}
  </span>
);

// One notice as people read it — used by the popup, the Notice Board and the
// composer's preview, so all three look the same.
export const NoticeView: React.FC<{
  token: string;
  title: string;
  html: string;
  priority?: NoticePriority;
  pinned?: boolean;
  cover?: NoticeFile | null;
  coverLocalUrl?: string | null;
  attachments?: NoticeFile[];
  meta?: string | null;
  coverClass?: string;
}> = ({ token, title, html, priority, pinned, cover, coverLocalUrl, attachments = [], meta, coverClass = 'h-36' }) => (
  <div>
    {(cover || coverLocalUrl) && <NoticeCover file={cover} localUrl={coverLocalUrl} token={token} className={`${coverClass} rounded-2xl mb-3`} />}
    <div className="mb-1.5">
      <NoticeBadges priority={priority} pinned={pinned} />
    </div>
    <h3 className="text-base font-bold text-slate-900 leading-snug">{title || 'Untitled notice'}</h3>
    {meta && <p className="text-[11px] text-slate-500 mt-0.5">{meta}</p>}
    <NoticeContent html={html} token={token} className="mt-2" />
    <NoticeAttachments files={attachments} token={token} />
  </div>
);

// ---- helpers for the reading side (board / popup / detail) -----------------

/** Plain text of a notice (for the short excerpt, search and read time). */
export function noticeText(html: string): string {
  if (typeof document === 'undefined') return String(html || '').replace(/<[^>]*>/g, ' ');
  // DOMParser: an inert document, so pictures in it aren't fetched.
  const d = new DOMParser().parseFromString(sanitizeNoticeHtml(html || '').replace(/<\/(p|li|h\d|div)>/gi, ' </$1>').replace(/<br\s*\/?>/gi, ' '), 'text/html');
  return (d.body.textContent || '').replace(/\s+/g, ' ').trim();
}
export const readMinutes = (html: string) => Math.max(1, Math.round(noticeText(html).split(' ').filter(Boolean).length / 200));

const parseWhen = (v?: string | null) => {
  if (!v) return null;
  const d = new Date(String(v).replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? null : d;
};
/** "2 h ago" / "Today" / "Yesterday" / "04 Nov". */
export function noticeWhen(v?: string | null): string {
  const d = parseWhen(v);
  if (!d) return '';
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins >= 0 && mins < 60) return mins <= 1 ? 'Just now' : `${mins} min ago`;
  if (mins >= 0 && mins < 6 * 60) return `${Math.round(mins / 60)} h ago`;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(new Date()) - day(d)) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
}
export function noticeWhenFull(v?: string | null): string {
  const d = parseWhen(v);
  return d ? d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }) : '';
}

/** The coloured icon tile for a notice, by priority. */
export const PRIORITY_TILE: Record<NoticePriority, { cls: string; Icon: React.FC<{ className?: string }> }> = {
  urgent: { cls: 'from-rose-400 to-rose-600 shadow-[0_8px_16px_-8px_rgba(225,29,72,0.8)]', Icon: AlertTriangle },
  important: { cls: 'from-violet-400 to-violet-700 shadow-[0_8px_16px_-8px_rgba(124,0,255,0.7)]', Icon: Megaphone },
  normal: { cls: 'from-sky-400 to-blue-600 shadow-[0_8px_16px_-8px_rgba(37,99,235,0.7)]', Icon: FileText }
};

/** A small frosted chip, for use on top of a cover picture. */
export const GlassChip: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-bold uppercase tracking-wide text-white bg-white/25 border border-white/50 backdrop-blur-md">{children}</span>
);
export const CoverChips: React.FC<{ priority?: NoticePriority; pinned?: boolean }> = ({ priority = 'important', pinned }) => (
  <span className="inline-flex gap-1.5">
    {priority !== 'normal' && (
      <GlassChip>
        {priority === 'urgent' ? <AlertTriangle className="w-3 h-3" /> : <Megaphone className="w-3 h-3" />} {PRIORITY_STYLE[priority].label}
      </GlassChip>
    )}
    {pinned && (
      <GlassChip>
        <Pin className="w-3 h-3" /> Pinned
      </GlassChip>
    )}
  </span>
);
