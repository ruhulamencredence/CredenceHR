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
import React, { useEffect, useRef, useState } from 'react';
import { X, Plus, Send, FileText, FileSpreadsheet, FileArchive, File as FileIcon, Film, RotateCw } from 'lucide-react';

export interface AttachDraft {
  key: string;
  file: File;
  caption: string;
  /** Degrees clockwise (0 / 90 / 180 / 270), applied when it is sent. */
  rotation?: number;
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
export function toDrafts(files: FileList | File[]): AttachDraft[] {
  return Array.from(files).map((f) => {
    let file = f;
    if (!f.name || f.name === 'image.png') {
      const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
      const t = new Date();
      const stamp = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')} ${String(t.getHours()).padStart(2, '0')}.${String(t.getMinutes()).padStart(2, '0')}.${String(t.getSeconds()).padStart(2, '0')}`;
      file = new File([f], `Pasted image ${stamp}${seq ? ` (${seq})` : ''}.${ext}`, { type: f.type || 'image/png' });
    }
    seq += 1;
    return { key: `a${seq}-${Date.now()}`, file, caption: '' };
  });
}

const sizeText = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function KindIcon({ file, className }: { file: File; className?: string }) {
  const n = file.name.toLowerCase();
  if (file.type.startsWith('video/')) return <Film className={className} />;
  if (/\.(xlsx?|csv)$/.test(n)) return <FileSpreadsheet className={className} />;
  if (/\.(zip|rar|7z)$/.test(n)) return <FileArchive className={className} />;
  if (/\.(pdf|docx?|txt|pptx?)$/.test(n)) return <FileText className={className} />;
  return <FileIcon className={className} />;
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

export const ChatAttachPreview: React.FC<{
  drafts: AttachDraft[];
  roomName: string;
  accept: string;
  onChange: (drafts: AttachDraft[]) => void;
  onCancel: () => void;
  onSend: (drafts: AttachDraft[]) => void;
}> = ({ drafts, roomName, accept, onChange, onCancel, onSend }) => {
  const [activeKey, setActiveKey] = useState(drafts[0]?.key);
  const active = drafts.find((d) => d.key === activeKey) || drafts[0];
  const urls = useImageUrls(drafts);
  const addRef = useRef<HTMLInputElement>(null);
  const captionRef = useRef<HTMLTextAreaElement>(null);
  const tooBig = drafts.filter((d) => d.file.size > MAX_BYTES);

  useEffect(() => {
    captionRef.current?.focus();
  }, [active?.key]);

  // Esc closes. (Ctrl+V or a drop on this popup adds to the same batch — the
  // wrapper's onPaste / onDrop below.)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const add = (files: FileList | File[] | null | undefined) => {
    if (!files || !files.length) return;
    const more = toDrafts(files).slice(0, Math.max(0, MAX_ATTACH_FILES - drafts.length));
    if (!more.length) return;
    onChange([...drafts, ...more]);
    setActiveKey(more[0].key);
  };
  const remove = (key: string) => {
    const i = drafts.findIndex((d) => d.key === key);
    const next = drafts.filter((d) => d.key !== key);
    // The last one removed: nothing waits any more (not just closed).
    if (!next.length) {
      onChange([]);
      return onCancel();
    }
    onChange(next);
    if (key === active?.key) setActiveKey(next[Math.min(i, next.length - 1)].key);
  };
  const setCaption = (caption: string) => onChange(drafts.map((d) => (d.key === active?.key ? { ...d, caption } : d)));
  const rotate = () => onChange(drafts.map((d) => (d.key === active?.key ? { ...d, rotation: ((d.rotation || 0) + 90) % 360 } : d)));
  const [sending, setSending] = useState(false);
  const send = async () => {
    if (tooBig.length || sending) return;
    // Turned photos are turned for real now, then sent like any other file.
    if (!drafts.some((d) => d.rotation)) return onSend(drafts);
    setSending(true);
    try {
      const out = await Promise.all(
        drafts.map(async (d) => (d.rotation && canRotate(d.file) ? { ...d, file: await rotateImageFile(d.file, d.rotation).catch(() => d.file), rotation: 0 } : d))
      );
      onSend(out);
    } finally {
      setSending(false);
    }
  };
  // The well's size, so a photo turned sideways still fits inside it.
  const wellRef = useRef<HTMLDivElement>(null);
  const [well, setWell] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = wellRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWell({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (!active) return null;
  const url = urls.get(active.key);

  return (
    <div
      className="fixed inset-0 z-[80] liquid-glass-backdrop flex items-end sm:items-center justify-center p-2 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
      onPaste={(e) => {
        if (e.clipboardData?.files?.length) {
          e.preventDefault();
          add(e.clipboardData.files);
        }
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        add(e.dataTransfer?.files);
      }}
    >
      <div role="dialog" aria-label="Send files" className="liquid-glass liquid-glass-in rounded-[32px] w-full max-w-2xl max-h-full flex flex-col overflow-hidden">
        <div className="shrink-0 flex items-center gap-3 px-5 pt-4 pb-2">
          <div className="min-w-0 flex-1">
            <p className="text-[11px] text-slate-500">Send to</p>
            <p className="font-semibold text-slate-900 truncate">{roomName}</p>
          </div>
          <button type="button" onClick={onCancel} className="liquid-glass-chip p-1.5 text-slate-600 hover:text-slate-900 rounded-full" aria-label="Close — the files stay as a draft" title="Close — the files stay as a draft">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* The file being captioned. It gives up height first when the space is
            short (keyboard open, or the small chat window on the dashboard), so
            the caption, the files and Send always stay in view. */}
        <div className="px-4 min-h-0 flex flex-col">
          <div ref={wellRef} className="relative liquid-glass-inset rounded-[24px] h-[38vh] sm:h-[46vh] min-h-[72px] flex items-center justify-center overflow-hidden">
            {url ? (
              <img
                src={url}
                alt={active.file.name}
                data-testid="attach-preview-photo"
                className={`object-contain transition-transform duration-200 ${(active.rotation || 0) % 180 ? '' : 'max-w-full max-h-full'}`}
                style={{
                  transform: active.rotation ? `rotate(${active.rotation}deg)` : undefined,
                  ...((active.rotation || 0) % 180 && well.w ? { maxWidth: well.h, maxHeight: well.w } : {})
                }}
              />
            ) : (
              <div className="flex flex-col items-center text-center px-6">
                <KindIcon file={active.file} className="w-16 h-16 text-slate-400" />
                <p className="mt-3 font-medium text-slate-800 break-all line-clamp-2">{active.file.name}</p>
                <p className="mt-1 text-xs text-slate-500">
                  {sizeText(active.file.size)}
                  {active.file.name.includes('.') ? ` · ${active.file.name.split('.').pop()!.toUpperCase()}` : ''}
                </p>
              </div>
            )}
            {url && canRotate(active.file) && (
              <button
                type="button"
                onClick={rotate}
                className="liquid-glass-chip absolute top-3 right-3 w-10 h-10 rounded-full flex items-center justify-center text-slate-700 hover:text-slate-900"
                aria-label="Rotate photo"
                title="Rotate photo (90°)"
              >
                <RotateCw className="w-5 h-5" />
              </button>
            )}
          </div>
          <p className="shrink-0 mt-1.5 text-[11px] text-slate-500 truncate text-center">
            {url ? `${active.file.name} · ${sizeText(active.file.size)}` : ' '}
          </p>
          {active.file.size > MAX_BYTES && <p className="shrink-0 text-xs text-red-600 text-center">This file is over 50 MB — remove it to send the rest.</p>}
        </div>

        {/* Caption for this file */}
        <div className="shrink-0 px-4 pt-2">
          <textarea
            ref={captionRef}
            rows={1}
            value={active.caption}
            maxLength={4000}
            onChange={(e) => setCaption(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            placeholder={drafts.length > 1 ? 'Add a caption for this file…' : 'Add a caption…'}
            className="w-full resize-none rounded-2xl border border-slate-200 bg-white/80 px-4 py-2.5 text-sm outline-none focus:border-orange-400 max-h-28"
          />
        </div>

        {/* Every file in this batch, + to add more, Send */}
        <div className="shrink-0 flex items-center gap-3 px-4 pt-2 pb-4">
          <div className="flex-1 min-w-0 flex gap-2 overflow-x-auto py-1">
            {drafts.map((d) => {
              const u = urls.get(d.key);
              const on = d.key === active.key;
              return (
                <div key={d.key} className="relative group shrink-0">
                  <button
                    type="button"
                    onClick={() => setActiveKey(d.key)}
                    title={d.caption ? `${d.file.name} — ${d.caption}` : d.file.name}
                    className={`liquid-glass-inset w-14 h-14 rounded-xl overflow-hidden flex items-center justify-center ${on ? 'ring-2 ring-orange-500' : ''} ${d.file.size > MAX_BYTES ? 'ring-2 ring-red-500' : ''}`}
                  >
                    {u ? <img src={u} alt="" className="w-full h-full object-cover" style={d.rotation ? { transform: `rotate(${d.rotation}deg)` } : undefined} /> : <KindIcon file={d.file} className="w-6 h-6 text-slate-500" />}
                  </button>
                  {d.caption && <span className="absolute bottom-0.5 left-0.5 w-2 h-2 rounded-full bg-orange-500 ring-1 ring-white" aria-label="Has a caption" />}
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
            {drafts.length < MAX_ATTACH_FILES && (
              <button
                type="button"
                onClick={() => addRef.current?.click()}
                className="liquid-glass-inset shrink-0 w-14 h-14 rounded-xl flex items-center justify-center text-slate-500 hover:text-slate-800"
                aria-label="Add more files"
                title="Add more files"
              >
                <Plus className="w-6 h-6" />
              </button>
            )}
            <input
              ref={addRef}
              type="file"
              multiple
              accept={accept}
              className="hidden"
              onChange={(e) => {
                add(e.target.files);
                e.target.value = '';
              }}
            />
          </div>
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => void send()}
              disabled={tooBig.length > 0 || sending}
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
        </div>
      </div>
    </div>
  );
};
