// Chat's attach preview (WhatsApp-style): files picked with the 📎 button,
// pasted with Ctrl+V (a screenshot, or files copied in Explorer / Finder) or
// dropped on the chat don't go straight out any more — they open here first.
// Each file gets its own preview and its own caption; more can be added (+)
// or removed (×), and Send sends them one by one, each with its caption
// (ChatPanel.tsx → POST /api/chat/rooms/:id/messages?caption=…).
// Closing it (×, Esc, a tap outside) keeps the files as the chat's draft
// (lib/chatAttachDrafts.ts); removing the last file ends it.
// ⟳ Rotate (14 Dec 2026): a photo can be turned 90° at a time before it goes;
// only the preview turns until Send, then the photo itself is turned on the
// device (rotateImageFile) and the turned copy is what is sent.
// WhatsApp-style editor (20 Dec 2026): it opens over the whole conversation
// side of Chat (full screen on a phone) instead of a small popup, shows the
// message being replied to above the caption, and — for an account with
// users.can_edit_chat_photos — draws on the photo before it goes: pen, text,
// box, arrow, blur (pixelate), emoji, crop and rotate, with undo / redo, copy
// and download (lib/chatPhotoEdit.ts). All on the device; the edited photo is
// what is sent. Without the switch only Rotate is there, as before.
// Full screen (24 Dec 2026, like WhatsApp): a tap on the photo gives it the
// whole screen, with the tools, caption and Send floating over it; another tap
// hides them; two fingers / a double tap zoom (photoZoom.ts); a sideways swipe
// goes to the next photo. The shrink button, Back or Esc returns here.
// Text (24 Dec 2026): typed on the photo exactly as it will look; the slider
// at the side makes it bigger / smaller, the handle under it moves it, and a
// tap on a text already there (Text tool on) opens it again. With any tool on,
// two fingers or the + / − at the side zoom the photo, and one finger draws.
// A phone (30 Dec 2026): WhatsApp's own way, as people know it — a photo opens
// on the whole screen at once and without the keyboard; the tools at the top
// (the rest, and the file's name, under ⋮), the other photos, the caption, then
// who it goes to and Send at the bottom. While typing the caption moves above
// the keyboard and the photo stays as it is. A computer keeps the layout above.
import { useKeyboardGap } from '../../lib/useKeyboardInset';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Plus, Send, FileText, FileSpreadsheet, FileArchive, File as FileIcon, Film, Music, RotateCw, Undo2, Redo2, Crop, Pencil, Type, Square, MoveUpRight, Grid3x3, Smile, Copy, Download, Check, Minimize2, EllipsisVertical, Minus, Move, CaseSensitive } from 'lucide-react';
import { MailPopup as Popup, inputCls, primaryBtn, ghostBtn } from '../mail/MailPopup';
import { EditOp, EDIT_COLORS, EDIT_WIDTHS, TEXT_FONT, TEXT_SIZE, applyOp, editedFile, loadBitmap, renderEdits, textEdge, textStepAt } from '../../lib/chatPhotoEdit';
import { openPdf } from '../../lib/pdfjs';
import { useFileDrop, DropHere } from './ChatDrop';
import type { Quote } from '../../lib/chatQuote';
import { QuoteThumb, QuoteWords } from './ChatQuote';
import { EmojiPicker } from './EmojiPicker';
import { isAudioFile } from './ChatMessageParts';
import { useVideoThumb } from '../../lib/videoThumb';
import { CaptionBox, useCaptionMentions, type CaptionPerson } from './CaptionMentions';
import { useBackButtonClose } from '../../lib/useBackButtonClose';
import { usePhotoZoom } from './photoZoom';

export interface AttachDraft {
  key: string;
  file: File;
  caption: string;
  /** Degrees clockwise (0 / 90 / 180 / 270), applied when it is sent. */
  rotation?: number;
  /** Edits on a photo (can_edit_chat_photos), drawn onto it when it is sent. */
  ops?: EditOp[];
  /** Members picked from the @ list in the caption (worked out at Send). */
  mentionIds?: number[];
  /** The caption was typed in the message box before the file was attached: it goes back there if the file is removed. */
  fromBox?: boolean;
  /** 📎 -> Document: a photo goes as the file it is, not made smaller, turned or drawn on. */
  asFile?: boolean;
}

/** A photo that can be turned here (not a GIF — it would lose its animation — or an SVG). */
export const canRotate = (f: File) => /^image\/(jpeg|png|webp|bmp|heic|heif)$/i.test(f.type);

/** The photo turned by `deg` clockwise, as a new file of the same kind (JPEG / PNG / WebP). */
export async function rotateImageFile(file: File, deg: number): Promise<File> {
  const d = ((deg % 360) + 360) % 360;
  if (!d) return file;
  // createImageBitmap honours the photo's own EXIF orientation, so the turn is
  // from what the preview shows.
  const bmp = await createImageBitmap(file);
  const side = d % 180 !== 0;
  const c = document.createElement('canvas');
  c.width = side ? bmp.height : bmp.width;
  c.height = side ? bmp.width : bmp.height;
  const g = c.getContext('2d')!;
  g.translate(c.width / 2, c.height / 2);
  g.rotate((d * Math.PI) / 180);
  g.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
  bmp.close?.();
  const type = /png|webp/i.test(file.type) ? file.type : 'image/jpeg';
  const blob: Blob | null = await new Promise((ok) => c.toBlob(ok, type, 0.92));
  if (!blob) return file;
  const name = type === 'image/jpeg' && !/\.jpe?g$/i.test(file.name) ? file.name.replace(/\.[^.]+$/, '') + '.jpg' : file.name;
  return new File([blob], name, { type, lastModified: Date.now() });
}

export const MAX_ATTACH_FILES = 30;
const MAX_BYTES = 50 * 1024 * 1024;

let seq = 0;
/** Turns picked / pasted / dropped files into drafts (a pasted screenshot has no real name). */
export function toDrafts(files: FileList | File[], asFile = false): AttachDraft[] {
  return Array.from(files).map((f) => {
    let file = f;
    if (!f.name || f.name === 'image.png') {
      const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
      const t = new Date();
      const stamp = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')} ${String(t.getHours()).padStart(2, '0')}.${String(t.getMinutes()).padStart(2, '0')}.${String(t.getSeconds()).padStart(2, '0')}`;
      file = new File([f], `Pasted image ${stamp}${seq ? ` (${seq})` : ''}.${ext}`, { type: f.type || 'image/png' });
    }
    seq += 1;
    return { key: `a${seq}-${Date.now()}`, file, caption: '', ...(asFile ? { asFile } : {}) };
  });
}

const sizeText = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function KindIcon({ file, className }: { file: File; className?: string }) {
  const n = file.name.toLowerCase();
  if (file.type.startsWith('video/')) return <Film className={className} />;
  if (isAudioFile(file)) return <Music className={className} />;
  if (/\.(xlsx?|csv)$/.test(n)) return <FileSpreadsheet className={className} />;
  if (/\.(zip|rar|7z)$/.test(n)) return <FileArchive className={className} />;
  if (/\.(pdf|docx?|txt|pptx?)$/.test(n)) return <FileText className={className} />;
  return <FileIcon className={className} />;
}

// The picked video, playable before it is sent; its icon and name when this device can't play it.
function VideoPreview({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  const frame = useVideoThumb(file);
  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  if (failed)
    return (
      <div className="flex flex-col items-center text-center px-6">
        <Film className="w-16 h-16 opacity-50" />
        <p className="mt-3 font-medium break-all line-clamp-2">{file.name}</p>
      </div>
    );
  return url ? <video src={url} poster={frame?.url} controls playsInline preload="metadata" onError={() => setFailed(true)} data-testid="attach-preview-video" className="max-w-full max-h-full bg-black" /> : null;
}
// The picked audio file, to hear before it is sent.
function AudioPreview({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return (
    <div className="w-full max-w-md flex flex-col items-center px-4">
      <Music className="w-16 h-16 opacity-50 mb-5" />
      {url && <audio src={url} controls preload="metadata" data-testid="attach-preview-audio" className="w-full" />}
    </div>
  );
}
// The small square in the strip.
function VideoTile({ file }: { file: File }) {
  const frame = useVideoThumb(file.type.startsWith('video/') ? file : null);
  return frame ? <img src={frame.url} alt="" className="w-full h-full object-cover" /> : <KindIcon file={file} className="w-6 h-6 text-slate-500" />;
}

/** "report.final.pdf" -> base "report.final", ext ".pdf" (no extension -> ""). */
export function splitName(name: string) {
  const i = name.lastIndexOf('.');
  return i > 0 && i < name.length - 1 ? { base: name.slice(0, i), ext: name.slice(i) } : { base: name, ext: '' };
}

const EXT_TILE: [RegExp, string][] = [
  [/^pdf$/, 'bg-red-500'],
  [/^(jpe?g|png|webp|gif|bmp|heic|heif|svg)$/, 'bg-emerald-500'],
  [/^(mp4|mov|webm|mkv|avi|3gp)$/, 'bg-violet-500'],
  [/^(mp3|m4a|aac|wav|ogg|oga|opus|flac)$/, 'bg-orange-600'],
  [/^(xlsx?|csv)$/, 'bg-green-600'],
  [/^(docx?|txt|rtf)$/, 'bg-blue-500'],
  [/^(pptx?)$/, 'bg-orange-500'],
  [/^(zip|rar|7z)$/, 'bg-amber-500']
];

/** Under the preview: the file's type, its name in large type (rename it here)
 *  and a button that puts the name into the caption. */
function FileCard({ file, dark, index, total, pages, original, onRename, onAddToCaption }: {
  file: File;
  dark: boolean;
  index: number;
  total: number;
  pages?: number;
  original?: boolean;
  onRename: (base: string) => void;
  onAddToCaption: () => void;
}) {
  const { base, ext } = splitName(file.name);
  const e = ext.slice(1).toLowerCase();
  const tile = EXT_TILE.find(([re]) => re.test(e))?.[1] || 'bg-slate-500';
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(base);
  useEffect(() => {
    setEditing(false);
    setVal(base);
  }, [file, base]);
  const done = () => {
    onRename(val);
    setEditing(false);
  };
  const chip = `inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors ${dark ? 'bg-[#33353b] text-white/90 hover:bg-[#43464d]' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`;
  return (
    <div data-testid="attach-file-card" className={`shrink-0 mt-2 mx-auto w-full max-w-md flex items-center gap-3 rounded-2xl px-3 py-2 ${dark ? 'bg-[#1f2024] border border-[#34363c]' : 'bg-white border border-slate-200'}`}>
      <div className={`shrink-0 w-10 h-10 rounded-xl ${tile} text-white flex items-center justify-center text-[10px] font-extrabold tracking-wide`}>
        {(e || 'FILE').slice(0, 4).toUpperCase()}
      </div>
      <div className="min-w-0 flex-1">
        {editing ? (
          <div className="flex items-center gap-1">
            <input
              autoFocus
              value={val}
              maxLength={180}
              data-testid="attach-rename-input"
              aria-label="File name"
              onChange={(ev) => setVal(ev.target.value)}
              onFocus={(ev) => ev.currentTarget.select()}
              onKeyDown={(ev) => {
                if (ev.key === 'Enter') {
                  ev.preventDefault();
                  done();
                } else if (ev.key === 'Escape') {
                  ev.preventDefault();
                  ev.stopPropagation();
                  setVal(base);
                  setEditing(false);
                }
              }}
              onBlur={done}
              className={`min-w-0 flex-1 select-text rounded-lg border px-2 py-1 text-[15px] font-bold outline-none ${dark ? 'bg-[#111215] !border-orange-500 ring-1 ring-orange-500 text-white' : 'bg-white border-slate-300 text-slate-900 focus:border-orange-400'}`}
            />
            <span className={`shrink-0 text-sm font-semibold ${dark ? 'text-white/60' : 'text-slate-500'}`}>{ext}</span>
          </div>
        ) : (
          <p data-testid="attach-file-name" title={file.name} className={`text-[15px] font-bold leading-snug break-all line-clamp-2 ${dark ? 'text-white' : 'text-slate-900'}`}>
            {base}
          </p>
        )}
        <p className={`mt-0.5 text-[11px] truncate ${dark ? 'text-white/55' : 'text-slate-500'}`}>
          {index ? <b className={dark ? 'text-white/85' : 'text-slate-700'}>{index} of {total} · </b> : null}
          {ext ? `${ext} · ` : ''}
          {sizeText(file.size)}
          {pages ? ` · ${pages} page${pages === 1 ? '' : 's'}` : ''}
          {original ? <b className={dark ? 'text-emerald-400' : 'text-emerald-700'} data-testid="attach-original"> · Original quality</b> : null}
        </p>
        {!editing && (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <button type="button" data-testid="attach-rename" onClick={() => setEditing(true)} className={chip}>
              <Pencil className="w-3 h-3" /> নাম বদলান
            </button>
            <button type="button" data-testid="attach-name-to-caption" onMouseDown={(ev) => ev.preventDefault()} onClick={onAddToCaption} className={chip}>
              <Plus className="w-3 h-3" /> Caption-এ দিন
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Object URLs for the image drafts, revoked when they go (and on close). */
function useImageUrls(drafts: AttachDraft[]) {
  const cache = useRef(new Map<string, string>());
  const [urls, setUrls] = useState(() => new Map<string, string>());
  useEffect(() => {
    const out = new Map<string, string>();
    for (const d of drafts) {
      if (d.file.type.startsWith('image/')) out.set(d.key, cache.current.get(d.key) || URL.createObjectURL(d.file));
    }
    for (const [k, u] of cache.current) if (!out.has(k)) URL.revokeObjectURL(u);
    cache.current = out;
    setUrls(out);
  }, [drafts]);
  useEffect(
    () => () => {
      cache.current.forEach((u) => URL.revokeObjectURL(u));
      cache.current = new Map();
    },
    []
  );
  return urls;
}

type Tool = 'pen' | 'text' | 'box' | 'arrow' | 'blur' | 'crop' | 'emoji' | null;
const EMOJIS = ['😀', '😂', '😍', '👍', '👏', '🙏', '🔥', '❤️', '✅', '❌', '⚠️', '⭐', '📌', '👉', '❓', '💯'];
const MoreEmoji: React.FC<{ at: DOMRect; onPick: (e: string) => void; onClose: () => void }> = ({ at, onPick, onClose }) => {
  useBackButtonClose(true, onClose);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    // Esc closes the list only, not the photo behind it.
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      closeRef.current();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);
  const width = Math.min(368, window.innerWidth - 24);
  return createPortal(
    <div className="fixed inset-0 z-[95]" onClick={onClose}>
      <div className="fixed" style={{ width, top: at.bottom + 8, left: Math.max(12, Math.min(at.right - width + 40, window.innerWidth - width - 12)) }} onClick={(e) => e.stopPropagation()}>
        <div className="liquid-glass liquid-glass-in rounded-[24px]">
          <EmojiPicker className="rounded-[23px] bg-white/80 p-3" onPick={onPick} />
        </div>
      </div>
    </div>,
    document.body
  );
};
const rotOps = (deg?: number): EditOp[] => Array.from({ length: (((deg || 0) % 360) + 360) % 360 / 90 }, () => ({ t: 'rotate' as const }));

/**
 * The part of the page the editor covers: Chat's conversation side on a computer, the whole screen on a phone.
 * `fixed` is measured from the window — except inside HR's chat popup in the glass themes, whose blur makes the
 * popup itself the starting point. There the editor stuck out at the right and the browser scrolled the whole
 * popup sideways to show the caption (23 Dec 2026). So where `fixed` really starts is measured, and taken off.
 */
function usePaneRect(self: React.RefObject<HTMLDivElement | null>) {
  const [rect, setRect] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const zero = () => {
      const parent = self.current?.parentElement;
      if (!parent) return { top: 0, left: 0 };
      const dot = document.createElement('div');
      dot.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden';
      parent.appendChild(dot);
      const { top, left } = dot.getBoundingClientRect();
      dot.remove();
      return { top, left };
    };
    const read = () => {
      const el = document.querySelector('[data-chat-pane]') as HTMLElement | null;
      if (!el || window.innerWidth < 768 || el.offsetWidth <= 360) return setRect(null);
      const r = el.getBoundingClientRect();
      const z = zero();
      setRect({ top: r.top - z.top, left: r.left - z.left, width: r.width, height: r.height });
    };
    read();
    window.addEventListener('resize', read);
    const el = document.querySelector('[data-chat-pane]') as HTMLElement | null;
    const ro = el ? new ResizeObserver(read) : null;
    if (el && ro) ro.observe(el);
    return () => {
      window.removeEventListener('resize', read);
      ro?.disconnect();
    };
  }, [self]);
  return rect;
}

const isPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
/** The first page of each PDF as a picture, with its page count (made on the device, like WhatsApp's preview). */
function usePdfPreviews(drafts: AttachDraft[]) {
  const made = useRef(new Map<string, { url: string; pages: number } | null>());
  const [, bump] = useState(0);
  useEffect(() => {
    let alive = true;
    for (const d of drafts) {
      if (!isPdf(d.file) || made.current.has(d.key)) continue;
      made.current.set(d.key, null);
      (async () => {
        try {
          const doc = await openPdf(new Uint8Array(await d.file.arrayBuffer()));
          const page = await doc.getPage(1);
          const v1 = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: Math.min(2, 1100 / v1.width) });
          const c = document.createElement('canvas');
          c.width = Math.round(viewport.width);
          c.height = Math.round(viewport.height);
          const g = c.getContext('2d')!;
          g.fillStyle = '#fff';
          g.fillRect(0, 0, c.width, c.height);
          await page.render({ canvasContext: g, viewport, canvas: c } as any).promise;
          const blob: Blob | null = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
          const pages = doc.numPages;
          void (doc as any).cleanup?.();
          if (blob) made.current.set(d.key, { url: URL.createObjectURL(blob), pages });
        } catch {
          // a locked or broken PDF keeps its icon
        }
        if (alive) bump((n) => n + 1);
      })();
    }
    return () => {
      alive = false;
    };
  }, [drafts]);
  useEffect(
    () => () => {
      made.current.forEach((v) => v && URL.revokeObjectURL(v.url));
    },
    []
  );
  return (key: string) => made.current.get(key) || null;
}

// The letters' size, at the side of the photo while the Text tool is on. Its
// own slider: a range input would take the focus from the text being typed.
const TextSizeSlider: React.FC<{ value: number; onChange: (v: number) => void; height: number; style?: React.CSSProperties }> = ({ value, onChange, height, style }) => {
  const track = useRef<HTMLDivElement>(null);
  const span = Math.log(TEXT_SIZE.max / TEXT_SIZE.min);
  const t = Math.log(value / TEXT_SIZE.min) / span;
  const to = (v: number) => onChange(TEXT_SIZE.min * Math.exp(span * Math.min(1, Math.max(0, v))));
  const from = (e: React.PointerEvent) => {
    const r = track.current!.getBoundingClientRect();
    to((r.bottom - e.clientY) / r.height);
  };
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label="Text size"
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(t * 100)}
      data-testid="attach-text-size"
      className="absolute left-2 z-10 w-10 flex flex-col items-center gap-1.5 py-2.5 rounded-full bg-[#15171b]/85 text-white cursor-ns-resize"
      style={{ touchAction: 'none', height, ...style }}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        from(e);
      }}
      onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && from(e)}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 0.05 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -0.05 : 0;
        if (!step) return;
        e.preventDefault();
        to(t + step);
      }}
    >
      <span className="text-[19px] font-bold leading-none pointer-events-none">A</span>
      <div ref={track} className="relative flex-1 w-1.5 rounded-full bg-[#5b5f68] pointer-events-none">
        <div className="absolute inset-x-0 bottom-0 rounded-full bg-orange-500" style={{ height: `${t * 100}%` }} />
        <div className="absolute left-1/2 w-5 h-5 -ml-2.5 -mb-2.5 rounded-full bg-[#ffffff] shadow" style={{ bottom: `${t * 100}%` }} />
      </div>
      <span className="text-[11px] font-bold leading-none pointer-events-none">A</span>
    </div>
  );
};

export const ChatAttachPreview: React.FC<{
  drafts: AttachDraft[];
  roomName: string;
  accept: string;
  onChange: (drafts: AttachDraft[]) => void;
  onCancel: () => void;
  onSend: (drafts: AttachDraft[]) => void;
  /** users.can_edit_chat_photos — the drawing tools (Rotate is always there). */
  canEdit?: boolean;
  /** The message being replied to (the first file goes as the reply). */
  replyTo?: { name: string; quote: Quote } | null;
  /** A group's other members, for @ in a caption (empty in a one-to-one chat). */
  token?: string;
  mentionMembers?: CaptionPerson[];
  /** Say who it goes to under the tools too — on a phone they take that line's room (shared from another app). */
  sayTo?: boolean;
  /** "@all" may be offered (Chat: @all in groups). */
  canMentionAll?: boolean;
  /** The file to show first (the one just added); otherwise the first. */
  startKey?: string;
  /** A line of its own under the caption (Project Photos: the project the photos are for). */
  aboveSend?: (dark: boolean) => React.ReactNode;
}> = ({ drafts, roomName, accept, onChange, onCancel, onSend, canEdit = false, replyTo = null, token = '', mentionMembers = [], canMentionAll = false, sayTo = false, startKey, aboveSend }) => {
  const [activeKey, setActiveKey] = useState(startKey || drafts[0]?.key);
  const active = drafts.find((d) => d.key === activeKey) || drafts[0];
  const urls = useImageUrls(drafts);
  const pdfOf = usePdfPreviews(drafts);
  const addRef = useRef<HTMLInputElement>(null);
  const captionRef = useRef<HTMLTextAreaElement>(null);
  const tooBig = drafts.filter((d) => d.file.size > MAX_BYTES);
  const selfRef = useRef<HTMLDivElement | null>(null);
  const chatBox = usePaneRect(selfRef);
  const [fullOn, setFullOn] = useState(false);
  // A phone (see the top): a photo is on the whole screen from the start.
  const phone = !chatBox && window.innerWidth < 768;
  const wa = phone && !!active && !active.asFile && active.file.type.startsWith('image/');
  const full = wa || (fullOn && !!active && !!urls.get(active.key));
  // Full screen: only the photo is left (the buttons hidden by a tap).
  const [bare, setBare] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // ⋮ -> rename, on a phone (elsewhere the file's card has it).
  const [newName, setNewName] = useState<string | null>(null);
  const pane = full ? null : chatBox;
  // Its colours are plain hex, never bg-white/10: the glass themes (index.css) turn every bg-white/… into white
  // frosted glass, which put white letters on white here (Light Glass, 23 Dec 2026).
  const dark = !pane;
  // A phone: this covers the whole screen, so it keeps clear of the status bar and the keyboard itself
  // (beside the chat list it follows the chat's own box, which already does).
  const kb = useKeyboardGap(true);
  const [inCaption, setInCaption] = useState(false);
  // While the caption is typed on a small phone, the file's card gives its room to the photo.
  const tight = !pane && kb.open && inCaption && window.innerHeight - kb.gap < 430;

  // ---- editor state ----
  const [tool, setTool] = useState<Tool>(null);
  const [color, setColor] = useState(EDIT_COLORS[0]);
  const [width, setWidth] = useState(EDIT_WIDTHS[1]);
  const [emoji, setEmoji] = useState(EMOJIS[3]);
  // The full emoji list, under its + button.
  const [moreEmoji, setMoreEmoji] = useState<DOMRect | null>(null);
  const [redo, setRedo] = useState<Record<string, EditOp[]>>({});
  const [busy, setBusy] = useState(false);
  const editable = !!active && canEdit && !active.asFile && canRotate(active.file);
  const ops = useMemo(() => (active ? [...rotOps(active.rotation), ...(active.ops || [])] : []), [active]);
  const bitmaps = useRef(new Map<string, ImageBitmap>());
  const baseRef = useRef<HTMLCanvasElement | null>(null);
  const viewRef = useRef<HTMLCanvasElement>(null);
  const [baseVer, setBaseVer] = useState(0);
  const [baseSize, setBaseSize] = useState({ w: 0, h: 0 });
  const drag = useRef<{ x: number; y: number; pts: number[]; id: number; px: number; py: number } | null>(null);
  const [cropRect, setCropRect] = useState<[number, number, number, number] | null>(null);
  // The text being typed on the photo; `step`: one already there, opened again.
  const [textAt, setTextAt] = useState<{ x: number; y: number; step?: number } | null>(null);
  const [textSize, setTextSize] = useState(TEXT_SIZE.start);
  const textBox = useRef<HTMLDivElement>(null);
  // The photo moved up so the text being typed stays above the keyboard.
  const [lift, setLift] = useState(0);
  // Typed text goes onto the photo once (Enter, leaving the box and a tap beside it can come together).
  const typing = useRef(false);
  const [textVal, setTextVal] = useState('');
  // @ in the caption (CaptionMentions.tsx).
  const captionNames = useCaptionMentions(captionRef, mentionMembers, canMentionAll, active?.key || '', (caption) => active && onChange(drafts.map((d) => (d.key === active.key ? { ...d, caption } : d))));

  useEffect(() => {
    // Full screen, a phone: the photo first, the keyboard only when the caption is tapped.
    if (!textAt && !full && window.innerWidth >= 768) {
      const el = captionRef.current;
      el?.focus();
      // Words already there (typed before the file was attached): go on typing after them.
      el?.setSelectionRange(el.value.length, el.value.length);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.key]);
  useEffect(() => {
    setTool(null);
    setCropRect(null);
    setTextAt(null);
  }, [active?.key]);

  const editStep = textAt?.step;
  // The photo with its edits so far (the canvas everything else draws over).
  useEffect(() => {
    if (!editable || !active) return;
    let alive = true;
    (async () => {
      let bmp = bitmaps.current.get(active.key);
      if (!bmp) {
        bmp = await loadBitmap(active.file).catch(() => undefined);
        if (!bmp) return;
        bitmaps.current.set(active.key, bmp);
      }
      if (!alive) return;
      // A text opened again is shown by its box, not on the photo.
      baseRef.current = renderEdits(bmp, editStep === undefined ? ops : [...rotOps(active.rotation), ...(active.ops || []).filter((_, i) => i !== editStep)]);
      setBaseSize({ w: baseRef.current.width, h: baseRef.current.height });
      setBaseVer((v) => v + 1);
    })();
    return () => {
      alive = false;
    };
  }, [editable, active, ops, editStep]);
  useEffect(
    () => () => {
      bitmaps.current.forEach((b) => b.close?.());
      bitmaps.current.clear();
    },
    []
  );
  // Draws the base, plus the step being drawn right now.
  const paint = (temp?: EditOp | null, crop?: [number, number, number, number] | null) => {
    const v = viewRef.current;
    const b = baseRef.current;
    if (!v || !b) return;
    if (v.width !== b.width || v.height !== b.height) {
      v.width = b.width;
      v.height = b.height;
    }
    const g = v.getContext('2d')!;
    g.clearRect(0, 0, v.width, v.height);
    g.drawImage(b, 0, 0);
    if (temp) applyOp(v, temp);
    if (crop) {
      const [x, y, w, h] = crop;
      const rx = Math.min(x, x + w) * v.width;
      const ry = Math.min(y, y + h) * v.height;
      const rw = Math.abs(w) * v.width;
      const rh = Math.abs(h) * v.height;
      g.save();
      g.fillStyle = 'rgba(0,0,0,0.55)';
      g.fillRect(0, 0, v.width, ry);
      g.fillRect(0, ry + rh, v.width, v.height - ry - rh);
      g.fillRect(0, ry, rx, rh);
      g.fillRect(rx + rw, ry, v.width - rx - rw, rh);
      g.strokeStyle = '#ffffff';
      g.lineWidth = Math.max(2, v.width / 400);
      g.setLineDash([v.width / 80, v.width / 120]);
      g.strokeRect(rx, ry, rw, rh);
      g.restore();
    }
  };
  useEffect(() => {
    paint(null, cropRect);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseVer, cropRect]);

  const setOps = (key: string, next: EditOp[], clearRedo = true) => {
    onChange(drafts.map((d) => (d.key === key ? { ...d, ops: next } : d)));
    if (clearRedo) setRedo((r) => ({ ...r, [key]: [] }));
  };
  const push = (op: EditOp) => active && setOps(active.key, [...(active.ops || []), op]);
  const undo = () => {
    if (!active) return;
    const list = active.ops || [];
    if (!list.length) {
      // The last step is a Rotate kept from before the editor (rotation field).
      if (active.rotation) onChange(drafts.map((d) => (d.key === active.key ? { ...d, rotation: ((d.rotation || 0) + 270) % 360 } : d)));
      return;
    }
    setRedo((r) => ({ ...r, [active.key]: [...(r[active.key] || []), list[list.length - 1]] }));
    setOps(active.key, list.slice(0, -1), false);
  };
  const redoOne = () => {
    if (!active) return;
    const stack = redo[active.key] || [];
    if (!stack.length) return;
    setRedo((r) => ({ ...r, [active.key]: stack.slice(0, -1) }));
    setOps(active.key, [...(active.ops || []), stack[stack.length - 1]], false);
  };
  const canUndo = !!active && ((active.ops || []).length > 0 || !!active.rotation);
  const canRedo = !!active && (redo[active.key] || []).length > 0;

  const at = (e: React.PointerEvent) => {
    const r = viewRef.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const tempOp = (p: { x: number; y: number }): EditOp | null => {
    const d = drag.current;
    if (!d) return null;
    if (tool === 'pen') return { t: 'pen', c: color, w: width, pts: d.pts };
    if (tool === 'box') return { t: 'box', c: color, w: width, r: [d.x, d.y, p.x - d.x, p.y - d.y] };
    if (tool === 'arrow') return { t: 'arrow', c: color, w: width, a: [d.x, d.y, p.x, p.y] };
    if (tool === 'blur') return { t: 'blur', r: [d.x, d.y, p.x - d.x, p.y - d.y] };
    return null;
  };
  const onDown = (e: React.PointerEvent) => {
    if (!editable || !tool) return;
    // Keeps the focus where it is (the text box just placed would lose it).
    e.preventDefault();
    // A second finger: that is a zoom (photoZoom.ts), not the tool.
    if (drag.current || zoom.touching()) return;
    const p = at(e);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { x: p.x, y: p.y, pts: [p.x, p.y], id: e.pointerId, px: e.clientX, py: e.clientY };
    if (tool === 'crop') setCropRect([p.x, p.y, 0, 0]);
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const p = at(e);
    if (tool === 'crop') return setCropRect([d.x, d.y, p.x - d.x, p.y - d.y]);
    if (tool === 'pen') d.pts.push(p.x, p.y);
    paint(tempOp(p));
  };
  const onUp = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const p = at(e);
    if (tool === 'text' || tool === 'emoji') {
      drag.current = null;
      // Placed when the finger lifts: until then it can still become a zoom.
      if (e.type === 'pointercancel' || Math.hypot(e.clientX - d.px, e.clientY - d.py) > 12) return;
      if (tool === 'emoji') return push({ t: 'text', c: '#000', s: 0.09, x: p.x, y: p.y, text: emoji, emoji: true });
      // A tap beside the text being typed finishes it.
      if (textAt) return commitText();
      const list = active?.ops || [];
      const i = baseRef.current ? textStepAt(list, baseRef.current, p.x, p.y) : -1;
      const old = list[i];
      typing.current = true;
      if (old?.t === 'text') {
        setColor(old.c);
        setTextSize(old.s);
        setTextVal(old.text);
        setTextAt({ x: old.x, y: old.y, step: i });
      } else {
        setTextVal('');
        setTextAt({ x: p.x, y: p.y });
      }
      return;
    }
    const op = tool === 'crop' ? null : tempOp(p);
    drag.current = null;
    if (op && (op.t === 'pen' || Math.abs(p.x - d.x) + Math.abs(p.y - d.y) > 0.01)) push(op);
    else paint(null, cropRect);
  };
  const applyCrop = () => {
    if (cropRect && Math.abs(cropRect[2]) > 0.02 && Math.abs(cropRect[3]) > 0.02) push({ t: 'crop', r: cropRect });
    setCropRect(null);
    setTool(null);
  };
  const commitText = () => {
    if (!typing.current) return;
    typing.current = false;
    if (textAt && active) {
      const text = textVal.trim();
      const op: EditOp = { t: 'text', c: color, s: textSize, x: textAt.x, y: textAt.y, text };
      if (textAt.step === undefined) {
        if (text) push(op);
      } else setOps(active.key, (active.ops || []).flatMap((o, i) => (i !== textAt.step ? [o] : text ? [op] : [])));
    }
    setTextAt(null);
    setTextVal('');
  };

  const editedBlob = async (): Promise<Blob | null> => {
    if (!active) return null;
    const f = ops.length ? await editedFile(active.file, ops) : active.file;
    return f;
  };
  const copy = async () => {
    try {
      const c = baseRef.current;
      if (!c) return;
      const blob: Blob | null = await new Promise((ok) => c.toBlob(ok, 'image/png'));
      if (blob && (window as any).ClipboardItem) await navigator.clipboard.write([new (window as any).ClipboardItem({ 'image/png': blob })]);
    } catch {
      // the browser refused the clipboard — nothing to do
    }
  };
  const download = async () => {
    const b = await editedBlob();
    if (!b || !active) return;
    const u = URL.createObjectURL(b);
    const a = document.createElement('a');
    a.href = u;
    a.download = (b as File).name || active.file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(u), 4000);
  };

  const openFull = () => {
    if (tool || textAt) return;
    captionRef.current?.blur();
    setBare(false);
    setMoreOpen(false);
    setFullOn(true);
  };
  const closeFull = () => {
    setFullOn(false);
    setMoreOpen(false);
  };
  // Back on a phone: out of the tool, then out of the preview (the files stay as a draft), not out of the chat.
  useBackButtonClose(phone, onCancel);
  useBackButtonClose(full && !wa, closeFull);
  useBackButtonClose(wa && !!tool, () => {
    (document.activeElement as HTMLElement | null)?.blur(); // a text being typed goes onto the photo
    setCropRect(null);
    setTool(null);
  });
  // Esc: leaves a tool / crop first, then full screen, then closes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Esc in the rename box only leaves renaming.
      if ((e.target as HTMLElement | null)?.dataset?.testid === 'attach-rename-input') return;
      if (textAt) {
        typing.current = false;
        return setTextAt(null);
      }
      if (cropRect || tool) {
        setCropRect(null);
        setTool(null);
        return;
      }
      if (full && !wa) return closeFull();
      onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onCancel, tool, cropRect, textAt, full, wa]);

  const add = (files: FileList | File[] | null | undefined) => {
    if (!files || !files.length) return;
    const more = toDrafts(files, !!active?.asFile).slice(0, Math.max(0, MAX_ATTACH_FILES - drafts.length));
    if (!more.length) return;
    onChange([...drafts, ...more]);
    setActiveKey(more[0].key);
  };
  const drop = useFileDrop(add);
  const remove = (key: string) => {
    const i = drafts.findIndex((d) => d.key === key);
    const next = drafts.filter((d) => d.key !== key);
    if (!next.length) {
      onChange([]);
      return onCancel();
    }
    onChange(next);
    if (key === active?.key) setActiveKey(next[Math.min(i, next.length - 1)].key);
  };
  const setCaption = (caption: string) => onChange(drafts.map((d) => (d.key === active?.key ? { ...d, caption } : d)));
  /** Rename the file being shown: the extension stays, the new name is what is sent. */
  const renameActive = (base: string) => {
    if (!active) return;
    const { ext } = splitName(active.file.name);
    const clean = base.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().slice(0, 180);
    if (!clean || clean + ext === active.file.name) return;
    const f = new File([active.file], clean + ext, { type: active.file.type, lastModified: active.file.lastModified });
    onChange(drafts.map((d) => (d.key === active.key ? { ...d, file: f } : d)));
  };
  /** Put the file name (without its extension) into the caption, at the cursor. */
  const addNameToCaption = () => {
    if (!active) return;
    const name = splitName(active.file.name).base;
    const el = captionRef.current;
    const cap = active.caption;
    const at = el && document.activeElement === el ? el.selectionStart : cap.length;
    const end = el && document.activeElement === el ? el.selectionEnd : cap.length;
    const before = cap.slice(0, at);
    const after = cap.slice(end);
    const pre = before && !/\s$/.test(before) ? ' ' : '';
    const post = after && !/^\s/.test(after) ? ' ' : '';
    const next = (before + pre + name + post + after).slice(0, 4000);
    setCaption(next);
    const pos = (before + pre + name).length;
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(pos, pos);
    });
  };
  const rotate = () => {
    if (!active) return;
    if (editable) push({ t: 'rotate' });
    else onChange(drafts.map((d) => (d.key === active.key ? { ...d, rotation: ((d.rotation || 0) + 90) % 360 } : d)));
  };
  const [sending, setSending] = useState(false);
  const send = async () => {
    if (tooBig.length || sending) return;
    // Picked @names still in each caption, as member ids.
    const withMentions = drafts.map((d) => {
      const ids = captionNames.kept(d.caption, d.key, d.mentionIds);
      return ids.length || d.mentionIds ? { ...d, mentionIds: ids.length ? ids : undefined } : d;
    });
    drafts = withMentions;
    if (!drafts.some((d) => d.rotation || (d.ops && d.ops.length))) return onSend(drafts);
    setSending(true);
    try {
      const out = await Promise.all(
        drafts.map(async (d) => {
          if (!canRotate(d.file)) return d;
          if (d.ops && d.ops.length) return { ...d, file: await editedFile(d.file, [...rotOps(d.rotation), ...d.ops]).catch(() => d.file), rotation: 0, ops: [] };
          if (d.rotation) return { ...d, file: await rotateImageFile(d.file, d.rotation).catch(() => d.file), rotation: 0 };
          return d;
        })
      );
      onSend(out);
    } finally {
      setSending(false);
    }
  };
  const wellRef = useRef<HTMLDivElement>(null);
  const [well, setWell] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = wellRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWell({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const url = active ? urls.get(active.key) : undefined;
  // The photo fitted inside the space, whatever its shape.
  const fit = baseSize.w && well.w ? Math.min(well.w / baseSize.w, well.h / baseSize.h, full ? 4 : 1.5) : 0;
  const photos = drafts.filter((d) => urls.get(d.key));
  const photoAt = photos.findIndex((d) => d.key === active?.key);
  const wasTyping = useRef(false);
  const zoom = usePhotoZoom({
    on: full || (editable && !!tool),
    draw: !!tool,
    box: wellRef,
    onMany: () => {
      // The stroke the first finger began is dropped.
      if (!drag.current) return;
      drag.current = null;
      if (tool === 'crop') setCropRect(null);
      else paint(null, cropRect);
    },
    resetKey: `${active?.key}|${full}|${baseSize.w}x${baseSize.h}`,
    photo: editable ? { w: baseSize.w * fit, h: baseSize.h * fit } : { w: 0, h: 0 },
    onTap: () => {
      if (moreOpen) return setMoreOpen(false);
      // A tap beside the caption being typed only closes the keyboard.
      if (wasTyping.current) return captionRef.current?.blur();
      // A phone: the buttons stay (WhatsApp's way); only over a zoomed photo a tap hides them.
      setBare((b) => (wa && zoom.scale <= 1 ? false : !b));
    },
    onSwipe: (step) => {
      const to = photos[photoAt + step];
      if (to) setActiveKey(to.key);
    }
  });

  useLayoutEffect(() => {
    const el = textBox.current;
    const w = wellRef.current;
    if (!textAt || !el || !w) return setLift(0);
    const end = Math.min(w.getBoundingClientRect().bottom, window.innerHeight - kb.gap) - 46;
    setLift((was) => Math.max(0, Math.round(el.getBoundingClientRect().bottom + was - end)));
  }, [textAt, textSize, kb.gap, well.h, zoom.transform]);
  // Drags the text being typed (the handle under it).
  const moveText = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

  if (!active) return null;
  // The room beside the photo that the keyboard leaves, for what stands at its sides.
  const sideRoom = full ? well.h - kb.gap : well.h;
  const sideTop = full ? 108 : 8;
  // What floats over the full-screen photo, out of the way when hidden.
  const floats = (hide = bare) => `absolute inset-x-0 z-10 transition-opacity duration-200 ${hide ? 'opacity-0 pointer-events-none invisible' : ''}`;
  const round = (on = false) =>
    `shrink-0 w-10 h-10 rounded-full flex items-center justify-center disabled:opacity-40 ${on ? 'bg-orange-500 text-white' : 'bg-[#15171b]/85 text-white'}`;
  const safeTop = 'var(--native-safe-area-inset-top, env(safe-area-inset-top, 0px))';
  const safeBottom = 'var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px))';
  const moreItem = (label: string, icon: React.ReactNode, onClick: () => void) => (
    <button
      type="button"
      onClick={() => {
        setMoreOpen(false);
        onClick();
      }}
      className="w-full flex items-center gap-3 px-4 py-2.5 text-[15px] text-white text-left hover:bg-[#33353b]"
    >
      {icon} {label}
    </button>
  );
  const toolButton = (t: Exclude<Tool, null>, label: string, Icon: React.ComponentType<{ className?: string }>) => (
    <button type="button" onClick={() => pick(t)} className={round(tool === t)} aria-label={label} title={label}>
      <Icon className={Icon === CaseSensitive ? 'w-6 h-6' : 'w-[18px] h-[18px]'} />
    </button>
  );
  const btn = (on = false) =>
    `shrink-0 w-9 h-9 rounded-xl flex items-center justify-center transition-colors disabled:opacity-30 ${on ? (dark ? 'bg-[#4b4e56] text-white' : 'bg-orange-100 text-orange-700') : dark ? 'text-white/90 hover:bg-[#2b2d33]' : 'text-slate-600 hover:bg-slate-100'}`;
  const moreButton = (
    <button type="button" onClick={(e) => setMoreEmoji(e.currentTarget.getBoundingClientRect())} className={btn(!!moreEmoji)} aria-label="All emoji" title="All emoji" data-testid="photo-more-emoji">
      <Plus className="w-[18px] h-[18px]" />
    </button>
  );
  const pick = (t: Tool) => {
    setCropRect(null);
    commitText();
    setTool((cur) => (cur === t ? null : t));
  };
  // ---- the bottom's parts (a phone and a computer put them in another order) ----
  const captionPart = (
    <>
      {replyTo && (
        <div className={`flex items-center rounded-xl overflow-hidden border-l-4 border-orange-500 text-xs ${dark ? 'bg-[#1f2024] text-white/80' : 'bg-white text-slate-600'}`}>
          <div className="flex-1 min-w-0 px-3 py-1.5">
            <div className="truncate">
              Replying to <b>{replyTo.name}</b>
            </div>
            <QuoteWords quote={replyTo.quote} lines="line-clamp-1" />
          </div>
          <QuoteThumb token={token} quote={replyTo.quote} className="self-stretch !min-h-[44px]" />
        </div>
      )}
      <div className="flex">
        <CaptionBox
          box={captionRef}
          m={captionNames}
          people={mentionMembers}
          all={canMentionAll}
          token={token}
          value={active.caption}
          onChange={setCaption}
          onSend={() => void send()}
          onFocused={setInCaption}
          dark={dark}
          addMore={phone && drafts.length < MAX_ATTACH_FILES ? () => addRef.current?.click() : undefined}
          placeholder={drafts.length > 1 ? 'Add a caption for this file…' : undefined}
          testId="attach-caption"
        />
      </div>
    </>
  );
  const tiles = (
    <>
      {drafts.map((d) => {
        const u = urls.get(d.key);
        const on = d.key === active.key;
        return (
          <div key={d.key} className="relative group shrink-0">
            <button
              type="button"
              onClick={() => setActiveKey(d.key)}
              title={d.caption ? `${d.file.name} — ${d.caption}` : d.file.name}
              aria-current={on ? 'true' : undefined}
              // The file being shown: lifted, with a thick ring in the app's
              // colour; the others are dimmed.
              className={`w-14 h-14 rounded-xl overflow-hidden flex items-center justify-center border-2 transition-all ${dark ? 'bg-[#1f2024]' : 'bg-white'} ${
                on ? '-translate-y-1 scale-105 border-transparent ring-[3px] ring-[var(--g-accent,#f97316)] ring-offset-2 shadow-lg' : `opacity-60 hover:opacity-100 ${dark ? 'border-white/15 ring-offset-black' : 'border-slate-200'}`
              } ${on && dark ? 'ring-offset-black' : ''} ${d.file.size > MAX_BYTES ? '!border-red-500' : ''}`}
            >
              {u ? (
                <img src={u} alt="" className="w-full h-full object-cover" style={d.rotation ? { transform: `rotate(${d.rotation}deg)` } : undefined} />
              ) : pdfOf(d.key) ? (
                <img src={pdfOf(d.key)!.url} alt="" className="w-full h-full object-cover object-top bg-white" />
              ) : (
                <VideoTile file={d.file} />
              )}
            </button>
            {d.caption && <span className="absolute bottom-0.5 left-0.5 w-2 h-2 rounded-full bg-orange-500 ring-1 ring-white" aria-label="Has a caption" />}
            {d.ops && d.ops.length > 0 && <span className="absolute bottom-0.5 right-0.5 text-[9px] font-bold px-1 rounded bg-orange-500 text-white" aria-label="Edited">✎</span>}
            <button
              type="button"
              onClick={() => remove(d.key)}
              aria-label={`Remove ${d.file.name}`}
              className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-slate-800 text-white flex items-center justify-center sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        );
      })}
    </>
  );
  const addInput = (
    <input
      ref={addRef}
      type="file"
      multiple
      accept={active.asFile ? undefined : accept}
      className="hidden"
      onChange={(e) => {
        add(e.target.files);
        e.target.value = '';
      }}
    />
  );
  const sendButton = (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={() => void send()}
        disabled={tooBig.length > 0 || sending || busy}
        className="liquid-glass-button w-14 h-14 rounded-full flex items-center justify-center disabled:opacity-50"
        aria-label={`Send ${drafts.length} ${drafts.length === 1 ? 'file' : 'files'}`}
        title="Send"
      >
        <Send className="w-5 h-5" />
      </button>
      {drafts.length > 1 && (
        <span className="pointer-events-none absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full bg-slate-900 text-white text-[11px] font-semibold flex items-center justify-center ring-2 ring-white">{drafts.length}</span>
      )}
    </div>
  );

  const showStyle = tool === 'pen' || tool === 'box' || tool === 'arrow' || tool === 'text';

  return (
    <div
      ref={selfRef}
      role="dialog"
      aria-label={`Send files to ${roomName}`}
      data-full={full ? '' : undefined}
      className={`fixed z-[80] flex flex-col select-none ${dark ? 'bg-black text-white' : 'bg-[#F4F5F8] text-slate-900 border-l border-slate-200'}`}
      style={pane ? { top: pane.top, left: pane.left, width: pane.width, height: pane.height } : {
              inset: 0,
              // Full screen: the photo goes under the status bar; what floats keeps clear itself.
              paddingTop: full ? 0 : safeTop,
              paddingBottom: full ? 0 : kb.open ? kb.gap : safeBottom
            }}
      onPaste={(e) => {
        if (e.clipboardData?.files?.length) {
          e.preventDefault();
          add(e.clipboardData.files);
        }
      }}
      {...drop.bind}
    >
      {drop.over && <DropHere note="Added to what you are sending" />}
      {/* Top: close, undo / redo, the tools, copy / download */}
      {full && (
        <div className={`${floats()} flex items-center gap-1.5 px-2.5`} style={{ top: `calc(${safeTop} + 10px)` }} data-testid="attach-full-bar">
          {!wa ? (
            <button type="button" onClick={closeFull} className={round()} aria-label="Leave full screen" title="Leave full screen">
              <Minimize2 className="w-[18px] h-[18px]" />
            </button>
          ) : tool && tool !== 'crop' ? (
            <button type="button" onClick={() => pick(null)} className={`${round()} !w-auto px-4 text-sm font-semibold`}>
              Done
            </button>
          ) : (
            <button type="button" onClick={tool ? () => pick(null) : onCancel} className={round()} aria-label={tool ? 'Cancel crop' : 'Close — the files stay as a draft'}>
              <X className="w-5 h-5" />
            </button>
          )}
          <span className="flex-1" />
          {wa && editable && toolButton('crop', 'Crop', Crop)}
          {!active.asFile && canRotate(active.file) && (
            <button type="button" onClick={rotate} className={round()} aria-label="Rotate photo" title="Rotate photo (90°)">
              <RotateCw className="w-[18px] h-[18px]" />
            </button>
          )}
          {editable && (
            <>
              {wa ? (
                <>
                  {toolButton('emoji', 'Emoji', Smile)}
                  {toolButton('text', 'Text', CaseSensitive)}
                  {toolButton('pen', 'Draw', Pencil)}
                </>
              ) : (
                <>
                  {toolButton('crop', 'Crop', Crop)}
                  {toolButton('pen', 'Draw', Pencil)}
                  {toolButton('text', 'Text', Type)}
                  {toolButton('emoji', 'Emoji', Smile)}
                </>
              )}
            </>
          )}
          {(editable || wa) && (
            <>
              <button type="button" onClick={() => setMoreOpen(!moreOpen)} className={round(tool === 'box' || tool === 'arrow' || tool === 'blur')} aria-label="More tools" aria-expanded={moreOpen} title="More tools">
                <EllipsisVertical className="w-[18px] h-[18px]" />
              </button>
              {moreOpen && (
                <div className="absolute right-2.5 top-12 w-48 py-1.5 rounded-2xl overflow-hidden bg-[#1f2024] border border-[#3d3f46] shadow-xl" data-testid="attach-full-more">
                  {editable && (
                    <>
                      {moreItem('Box', <Square className="w-[18px] h-[18px]" />, () => pick('box'))}
                      {moreItem('Arrow', <MoveUpRight className="w-[18px] h-[18px]" />, () => pick('arrow'))}
                      {moreItem('Blur', <Grid3x3 className="w-[18px] h-[18px]" />, () => pick('blur'))}
                      {moreItem('Copy', <Copy className="w-[18px] h-[18px]" />, () => void copy())}
                      {moreItem('Download', <Download className="w-[18px] h-[18px]" />, () => void download())}
                    </>
                  )}
                  {wa && moreItem('নাম বদলান', <FileText className="w-[18px] h-[18px]" />, () => setNewName(splitName(active.file.name).base))}
                  {wa && moreItem('নাম Caption-এ দিন', <Plus className="w-[18px] h-[18px]" />, addNameToCaption)}
                </div>
              )}
            </>
          )}
        </div>
      )}
      <div className={full ? 'hidden' : `shrink-0 flex items-center gap-1 px-3 py-2 ${dark ? '' : 'bg-white/80 border-b border-slate-200'}`}>
        <button type="button" onClick={onCancel} className={btn()} aria-label="Close — the files stay as a draft" title="Close — the files stay as a draft">
          <X className="w-5 h-5" />
        </button>
        {editable && (
          <>
            <button type="button" onClick={undo} disabled={!canUndo} className={btn()} aria-label="Undo" title="Undo">
              <Undo2 className="w-[18px] h-[18px]" />
            </button>
            <button type="button" onClick={redoOne} disabled={!canRedo} className={btn()} aria-label="Redo" title="Redo">
              <Redo2 className="w-[18px] h-[18px]" />
            </button>
          </>
        )}
        {/* On a phone with the tools there, the tools get the room. */}
        <div className={`min-w-0 flex-1 px-2 ${phone || (editable && url) ? 'max-sm:hidden' : ''}`}>
          <p className={`text-[11px] ${dark ? 'text-white/60' : 'text-slate-500'}`}>Send to</p>
          <p className="text-sm font-semibold truncate">{roomName}</p>
        </div>
        {url && !active.asFile && canRotate(active.file) && (
          <div className="flex items-center gap-0.5 overflow-x-auto [scrollbar-width:none] max-sm:flex-1">
            <button type="button" onClick={rotate} className={`${btn()} max-sm:ml-auto`} aria-label="Rotate photo" title="Rotate photo (90°)">
              <RotateCw className="w-[18px] h-[18px]" />
            </button>
            {editable && (
              <>
                <button type="button" onClick={() => pick('crop')} className={btn(tool === 'crop')} aria-label="Crop" title="Crop">
                  <Crop className="w-[18px] h-[18px]" />
                </button>
                <button type="button" onClick={() => pick('pen')} className={btn(tool === 'pen')} aria-label="Draw" title="Draw">
                  <Pencil className="w-[18px] h-[18px]" />
                </button>
                <button type="button" onClick={() => pick('text')} className={btn(tool === 'text')} aria-label="Text" title="Text">
                  <Type className="w-[18px] h-[18px]" />
                </button>
                <button type="button" onClick={() => pick('box')} className={btn(tool === 'box')} aria-label="Box" title="Box">
                  <Square className="w-[18px] h-[18px]" />
                </button>
                <button type="button" onClick={() => pick('arrow')} className={btn(tool === 'arrow')} aria-label="Arrow" title="Arrow">
                  <MoveUpRight className="w-[18px] h-[18px]" />
                </button>
                <button type="button" onClick={() => pick('blur')} className={btn(tool === 'blur')} aria-label="Blur" title="Blur a part (a phone number, an amount…)">
                  <Grid3x3 className="w-[18px] h-[18px]" />
                </button>
                <button type="button" onClick={() => pick('emoji')} className={btn(tool === 'emoji')} aria-label="Emoji" title="Emoji">
                  <Smile className="w-[18px] h-[18px]" />
                </button>
                <span className={`mx-1 w-px h-6 ${dark ? 'bg-[#43464d]' : 'bg-slate-200'}`} />
                <button type="button" onClick={() => void copy()} className={btn()} aria-label="Copy" title="Copy the photo">
                  <Copy className="w-[18px] h-[18px]" />
                </button>
                <button type="button" onClick={() => void download()} className={btn()} aria-label="Download" title="Download the photo">
                  <Download className="w-[18px] h-[18px]" />
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* The tool's options: colours and widths, emoji, crop */}
      {/* Always the same height, so picking a tool never moves the photo. "safe": when it is wider than the phone it starts at the left. */}
      {editable && (full ? !!tool || canUndo || canRedo : !(!pane && kb.open && !tool && !sayTo)) && (
        <div
          className={full ? `${floats()} h-12 flex items-center gap-2 px-2.5 overflow-x-auto [scrollbar-width:none]` : `shrink-0 h-11 flex items-center [justify-content:safe_center] gap-2 px-3 overflow-x-auto ${dark ? '' : 'bg-white/60'}`}
          // Only as wide as what is in it: the photo beside it still takes a tap.
          style={full ? { top: `calc(${safeTop} + 56px)`, zIndex: 9, right: 'auto', maxWidth: '100%' } : undefined}
          // The text being typed keeps the keyboard while its colour is picked.
          onMouseDown={(e) => textAt && e.preventDefault()}
        >
          {full && (canUndo || canRedo) && (
            <>
              <button type="button" onClick={undo} disabled={!canUndo} className={round()} aria-label="Undo" title="Undo">
                <Undo2 className="w-[18px] h-[18px]" />
              </button>
              <button type="button" onClick={redoOne} disabled={!canRedo} className={round()} aria-label="Redo" title="Redo">
                <Redo2 className="w-[18px] h-[18px]" />
              </button>
            </>
          )}
          {/* On their own plate over the photo; the plate isn't there in the small view. */}
          <div className={full ? (tool && tool !== 'blur' ? 'shrink-0 flex items-center gap-2 px-3 h-11 rounded-full bg-[#15171b]/85' : 'hidden') : 'contents'}>
          {!tool && sayTo && <span className={`text-sm truncate ${dark ? 'text-white/80' : 'text-slate-600'}`}>Send to <b className="font-semibold">{roomName}</b></span>}
          {!tool && !sayTo && <span className={`text-xs ${dark ? 'text-white/60' : 'text-slate-400'}`}>Pick a tool above to draw, write, box, blur or crop</span>}
          {showStyle &&
            EDIT_COLORS.map((c) => (
              <button key={c} type="button" onClick={() => setColor(c)} aria-label={`Colour ${c}`} className={`w-6 h-6 rounded-full border ${color === c ? 'ring-2 ring-offset-1 ring-orange-500' : ''} ${c === '#ffffff' ? 'border-slate-300' : 'border-transparent'}`} style={{ background: c }} />
            ))}
          {showStyle && tool !== 'text' && (
            <span className="flex items-center gap-1 ml-2">
              {EDIT_WIDTHS.map((w, i) => (
                <button key={w} type="button" onClick={() => setWidth(w)} aria-label={['Thin', 'Medium', 'Thick'][i]} className={btn(width === w)}>
                  <span className="rounded-full bg-current" style={{ width: 4 + i * 4, height: 4 + i * 4 }} />
                </button>
              ))}
            </span>
          )}
          {/* On a phone the row runs off the screen: the full list's button comes first there. */}
          {tool === 'emoji' && !pane && moreButton}
          {tool === 'emoji' &&
            // One picked from the full list stands first, in the last one's place.
            (EMOJIS.includes(emoji) ? EMOJIS : [emoji, ...EMOJIS.slice(0, -1)]).map((em) => (
              <button key={em} type="button" onClick={() => setEmoji(em)} className={`shrink-0 text-xl w-9 h-9 rounded-xl ${emoji === em ? (dark ? 'bg-[#43464d]' : 'bg-orange-100') : ''}`}>
                {em}
              </button>
            ))}
          {tool === 'emoji' && pane && moreButton}
          {tool === 'crop' && (
            <>
              <span className={`text-xs ${dark ? 'text-white/70' : 'text-slate-500'}`}>Drag over the part to keep</span>
              <button type="button" onClick={applyCrop} disabled={!cropRect} className="flex items-center gap-1 text-xs font-semibold px-3 py-1.5 rounded-lg bg-orange-500 text-white disabled:opacity-40">
                <Check className="w-3.5 h-3.5" /> Crop
              </button>
              <button type="button" onClick={() => pick(null)} className={`text-xs font-semibold px-3 py-1.5 rounded-lg ${dark ? 'bg-[#33353b]' : 'bg-slate-100'}`}>
                Cancel
              </button>
            </>
          )}
          {(tool === 'text' || tool === 'emoji') && <span className={`text-xs ${tool === 'emoji' ? 'whitespace-nowrap' : ''} ${dark ? 'text-white/70' : 'text-slate-500'}`}>{tool === 'text' ? 'Tap where it goes, or a text to change it' : 'Tap the photo'}</span>}
          </div>
        </div>
      )}

      {moreEmoji && <MoreEmoji at={moreEmoji} onClose={() => setMoreEmoji(null)} onPick={(e) => (setEmoji(e), setMoreEmoji(null))} />}

      {/* The file */}
      <div className={full ? 'absolute inset-0 flex flex-col' : 'flex-1 min-h-0 flex flex-col px-3 sm:px-6 pt-2'}>
        <div
          ref={wellRef}
          data-testid="attach-photo-well"
          className={`relative flex-1 min-h-[48px] flex items-center justify-center overflow-hidden ${url && !full && !tool ? 'cursor-zoom-in' : ''}`}
          style={full || tool ? { touchAction: 'none' } : undefined}
          onClick={url && !full ? openFull : undefined}
          onPointerDownCapture={() => {
            wasTyping.current = document.activeElement === captionRef.current;
          }}
          {...zoom.bind}
        >
          {url && editable ? (
            <div
              className="relative flex"
              style={fit ? { width: Math.floor(baseSize.w * fit), height: Math.floor(baseSize.h * fit), transform: `${lift ? `translateY(${-lift}px)` : ''} ${zoom.transform}`.trim() || undefined } : { width: 1, height: 1 }}
            >
              <canvas
                ref={viewRef}
                data-testid="attach-edit-canvas"
                className={`w-full h-full select-none shadow-[0_6px_24px_rgba(0,0,0,0.18)] ${tool ? (tool === 'text' ? 'cursor-text' : 'cursor-crosshair') : ''}`}
                style={{ touchAction: tool ? 'none' : undefined }}
                onPointerDown={onDown}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onUp}
              />
              {textAt && (
                <div ref={textBox} className="absolute -translate-x-1/2 -translate-y-1/2" style={{ left: `${textAt.x * 100}%`, top: `${textAt.y * 100}%` }} onPointerDown={(e) => e.stopPropagation()}>
                  {/* As it will be on the photo: the same letters, size and outline. The hidden copy gives the box its width. */}
                  <div className="relative whitespace-pre font-bold leading-[1.25] outline outline-dashed outline-orange-500 rounded-sm" style={{ fontSize: Math.max(4, textSize * baseSize.w * fit), fontFamily: TEXT_FONT, padding: '0 0.15em', outlineWidth: 1.5 / zoom.scale }}>
                    <span className="invisible" aria-hidden="true">
                      {textVal || 'Type…'}
                    </span>
                    <input
                      autoFocus
                      value={textVal}
                      aria-label="Text on the photo"
                      data-testid="attach-text-input"
                      onChange={(e) => setTextVal(e.target.value)}
                      onBlur={commitText}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) commitText();
                      }}
                      placeholder="Type…"
                      className="attach-photo-text absolute inset-0 w-full p-0 text-center font-bold outline-none border-0 select-text"
                      style={{ color, fontSize: 'inherit', fontFamily: 'inherit', lineHeight: 'inherit', WebkitTextStroke: `${1 / 7}em ${textEdge(color)}` }}
                    />
                  </div>
                  <button
                    type="button"
                    aria-label="Move the text"
                    title="Drag to move the text"
                    data-testid="attach-text-move"
                    className="absolute left-1/2 top-full w-9 h-9 rounded-full flex items-center justify-center bg-[#15171b] text-white shadow cursor-move"
                    style={{ touchAction: 'none', transform: `translate(-50%, 6px) scale(${1 / zoom.scale})`, transformOrigin: 'top' }}
                    onMouseDown={(e) => e.preventDefault()}
                    onPointerDown={(e) => {
                      e.preventDefault();
                      e.currentTarget.setPointerCapture(e.pointerId);
                      moveText.current = { x: textAt.x, y: textAt.y, px: e.clientX, py: e.clientY };
                    }}
                    onPointerMove={(e) => {
                      const m = moveText.current;
                      if (!m) return;
                      const r = viewRef.current!.getBoundingClientRect();
                      const keep = (v: number) => Math.min(1, Math.max(0, v));
                      setTextAt({ ...textAt, x: keep(m.x + (e.clientX - m.px) / r.width), y: keep(m.y + (e.clientY - m.py) / r.height) });
                    }}
                    onPointerUp={() => {
                      moveText.current = null;
                    }}
                    onPointerCancel={() => {
                      moveText.current = null;
                    }}
                  >
                    <Move className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>
          ) : url ? (
            <img
              src={url}
              alt={active.file.name}
              data-testid="attach-preview-photo"
              draggable={false}
              className={`object-contain ${full ? 'shrink-0 max-w-none' : `transition-transform duration-200 shadow-[0_6px_24px_rgba(0,0,0,0.18)] ${(active.rotation || 0) % 180 ? '' : 'max-w-full max-h-full'}`}`}
              style={{
                transform: `${zoom.transform} ${active.rotation ? `rotate(${active.rotation}deg)` : ''}`.trim() || undefined,
                ...(full
                  ? (active.rotation || 0) % 180
                    ? { width: well.h, height: well.w }
                    : { width: well.w, height: well.h }
                  : (active.rotation || 0) % 180 && well.w
                    ? { maxWidth: well.h, maxHeight: well.w }
                    : {})
              }}
            />
          ) : wa ? null : pdfOf(active.key) ? (
            <img src={pdfOf(active.key)!.url} alt={active.file.name} data-testid="attach-pdf-page" className="max-w-full max-h-full object-contain bg-white shadow-[0_6px_24px_rgba(0,0,0,0.18)]" />
          ) : active.file.type.startsWith('video/') ? (
            <VideoPreview key={active.key} file={active.file} />
          ) : isAudioFile(active.file) ? (
            <AudioPreview key={active.key} file={active.file} />
          ) : (
            <div className="flex flex-col items-center text-center px-6">
              <KindIcon file={active.file} className={`w-16 h-16 ${dark ? 'text-white/60' : 'text-slate-400'}`} />
              <p className="mt-3 font-medium break-all line-clamp-2">{active.file.name}</p>
              <p className={`mt-1 text-xs ${dark ? 'text-white/60' : 'text-slate-500'}`}>
                {sizeText(active.file.size)}
                {active.file.name.includes('.') ? ` · ${active.file.name.split('.').pop()!.toUpperCase()}` : ''}
              </p>
            </div>
          )}
          {editable && tool === 'text' && (
            <TextSizeSlider value={textSize} onChange={setTextSize} height={Math.max(110, Math.min(210, sideRoom - sideTop - 12))} style={{ top: `calc(${full ? safeTop : '0px'} + ${sideTop}px)` }} />
          )}
          {editable && (tool || (full && !bare && zoom.scale > 1)) && (
            <div
              className="absolute right-2 z-10 w-10 flex flex-col items-center rounded-full bg-[#15171b]/85 text-white"
              style={{ top: `calc(${full ? safeTop : '0px'} + ${sideTop}px)` }}
              data-testid="attach-zoom"
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <button type="button" onClick={() => zoom.zoomBy(1.5)} disabled={zoom.scale >= 5} className="w-10 h-10 flex items-center justify-center disabled:opacity-40" aria-label="Zoom in" title="Zoom in (two fingers, or the mouse wheel)">
                <Plus className="w-[18px] h-[18px]" />
              </button>
              <button type="button" onClick={() => zoom.zoomBy(0.01)} className="w-10 h-6 text-[11px] font-semibold tabular-nums" aria-label="Whole photo" title="Whole photo">
                {zoom.scale.toFixed(1)}×
              </button>
              <button type="button" onClick={() => zoom.zoomBy(1 / 1.5)} disabled={zoom.scale <= 1} className="w-10 h-10 flex items-center justify-center disabled:opacity-40" aria-label="Zoom out" title="Zoom out">
                <Minus className="w-[18px] h-[18px]" />
              </button>
            </div>
          )}
        </div>
        {!tight && !full && <FileCard
          file={active.file}
          dark={dark}
          index={drafts.length > 1 ? drafts.findIndex((d) => d.key === active.key) + 1 : 0}
          total={drafts.length}
          pages={pdfOf(active.key)?.pages}
          original={!!active.asFile && !!urls.get(active.key)}
          onRename={renameActive}
          onAddToCaption={addNameToCaption}
        />}
        {active.file.size > MAX_BYTES && !full && <p className="shrink-0 text-xs text-red-500 text-center">This file is over 50 MB — remove it to send the rest.</p>}
      </div>

      {addInput}
      {phone ? (
        // WhatsApp's order: the other files, the caption, then who it goes to and Send.
        <div
          className={`${full ? floats(bare || !!tool) : 'shrink-0'} px-2.5 pt-3 space-y-2`}
          style={full ? { bottom: kb.open ? kb.gap : 0, paddingBottom: kb.open ? 8 : `calc(${safeBottom} + 12px)`, background: 'linear-gradient(to top, rgba(0,0,0,.8), rgba(0,0,0,.45) 70%, transparent)' } : { paddingBottom: kb.open ? 8 : 12 }}
          data-testid="attach-bottom"
        >
          {active.file.size > MAX_BYTES && full && <p className="text-xs text-red-400 text-center">This file is over 50 MB — remove it to send the rest.</p>}
          {drafts.length > 1 && !kb.open && (
            <div className="flex gap-2 overflow-x-auto [scrollbar-width:none] px-1.5 py-2 [justify-content:safe_center]" data-testid="attach-strip">
              {tiles}
            </div>
          )}
          {captionPart}
          {aboveSend?.(dark)}
          <div className="flex items-center justify-between gap-3">
            <span data-testid="attach-to" className="min-w-0 truncate rounded-full bg-[#1f2024] text-[#ffffff] text-[13px] px-3.5 py-1.5">{roomName}</span>
            {sendButton}
          </div>
        </div>
      ) : (
      <div
        className={full ? `${floats(bare || !!tool)} flex items-end gap-2 px-2.5 max-w-2xl mx-auto` : 'contents'}
        style={full ? { bottom: kb.open ? kb.gap + 10 : `calc(${safeBottom} + 46px)` } : undefined}
        data-testid="attach-bottom"
      >
        {/* The message being replied to, then the caption. Full screen: caption and Send side by side over the photo (not while a tool is used). */}
        <div className={full ? 'flex-1 min-w-0 space-y-1.5' : 'shrink-0 w-full max-w-2xl mx-auto px-3 pt-2 space-y-1.5'}>{captionPart}{aboveSend?.(dark)}</div>
        {/* Every file in this batch, + to add more, Send */}
        <div className={full ? 'shrink-0' : 'shrink-0 flex items-center gap-3 px-3 sm:px-6 pt-2 pb-4'}>
          <div className={full ? 'hidden' : 'flex-1 min-w-0 flex gap-2 overflow-x-auto px-1.5 py-2 -my-1 sm:justify-center'}>
            {tiles}
            {drafts.length < MAX_ATTACH_FILES && (
              <button
                type="button"
                onClick={() => addRef.current?.click()}
                className={`shrink-0 w-14 h-14 rounded-xl flex items-center justify-center border-2 ${dark ? 'border-white/15 text-white/70' : 'border-slate-200 bg-white text-slate-500 hover:text-slate-800'}`}
                aria-label="Add more files"
                title="Add more files"
              >
                <Plus className="w-6 h-6" />
              </button>
            )}
          </div>
          {sendButton}
        </div>
      </div>
      )}
      {newName !== null && (
        <Popup
          title="নাম বদলান"
          icon={<Pencil className="w-4 h-4" />}
          size="md"
          onClose={() => setNewName(null)}
          footer={
            <div className="flex justify-end gap-2">
              <button type="button" className={ghostBtn} onClick={() => setNewName(null)}>Cancel</button>
              <button type="button" className={primaryBtn} disabled={!newName.trim()} onClick={() => (renameActive(newName), setNewName(null))}>Save</button>
            </div>
          }
        >
          <input autoFocus value={newName} maxLength={180} aria-label="File name" data-testid="attach-rename-input" onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && (renameActive(newName), setNewName(null))} className={inputCls} />
        </Popup>
      )}
      {full && !phone && !kb.open && (
        <div className={`${floats(bare || !!tool)} flex justify-between px-3 max-w-2xl mx-auto pointer-events-none`} style={{ bottom: `calc(${safeBottom} + 12px)` }}>
          <span className="min-w-0 truncate rounded-full bg-[#15171b]/85 text-white text-[13px] px-3 py-1">{roomName}</span>
          {photos.length > 1 && <span className="shrink-0 rounded-full bg-[#15171b]/85 text-white text-[13px] px-3 py-1">{photoAt + 1} / {photos.length}</span>}
        </div>
      )}
    </div>
  );
};
