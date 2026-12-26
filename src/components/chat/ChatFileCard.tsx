// A file message in a Chat bubble, like WhatsApp: a PDF shows its first page
// (drawn on the sender's device when it was sent — lib/pdfThumb.ts) above a
// card with the file's name, page count, kind and size; any other file shows
// the card alone. Tapping it opens the file as before (openChatAttachment).
import React, { useEffect, useState } from 'react';
import { FileText, FileSpreadsheet, FileArchive, Music, File as FileIcon } from 'lucide-react';
import { useChatThumbUrl } from './ChatImageViewer';
import { isAudioFile } from './ChatMessageParts';
import { onPdfThumb } from '../../lib/chatOutbox';

export const sizeText = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} kB`);
export const extOf = (name: string) => (name.includes('.') ? name.split('.').pop()!.toUpperCase() : 'FILE');

// The kind, the name and the size; `end` is what sits at the right (the ring while it goes up — ChatUploads.tsx).
export const FileRow: React.FC<{ name: string; pdf: boolean; meta: string; end?: React.ReactNode; photo?: string | null; note?: string }> = ({ name, pdf, meta, end, photo, note }) => {
  const ext = extOf(name);
  const Icon = isAudioFile({ name }) ? Music : /^(XLSX?|CSV)$/.test(ext) ? FileSpreadsheet : /^(ZIP|RAR|7Z)$/.test(ext) ? FileArchive : /^(PDF|DOCX?|TXT|PPTX?)$/.test(ext) ? FileText : FileIcon;
  return (
    <div className="flex items-center gap-2.5 px-3 py-2.5">
      {photo !== undefined ? (
        <span className="shrink-0 w-14 h-14 rounded-xl overflow-hidden bg-slate-200">{photo && <img src={photo} alt="" className="w-full h-full object-cover" />}</span>
      ) : (
      <span className={`shrink-0 w-9 h-10 rounded-md flex items-center justify-center text-[9px] font-extrabold text-white ${pdf ? 'bg-red-600' : 'bg-slate-500'}`}>
        {pdf ? 'PDF' : <Icon className="w-5 h-5" />}
      </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium text-slate-900 break-all line-clamp-2">{name}</span>
        <span className="block text-[11px] text-slate-500 tabular-nums">{meta}</span>
        {note && <span className="block text-[11px] font-semibold text-emerald-700">{note}</span>}
      </span>
      {end}
    </div>
  );
};

export const ChatFileCard: React.FC<{
  token: string;
  messageId: number;
  filename: string | null;
  mimetype: string | null;
  hasThumb?: boolean | number;
  pages?: number | null;
  bytes?: number | null;
  mine?: boolean;
  onOpen: () => void;
}> = ({ token, messageId, filename, mimetype, hasThumb, pages, bytes, mine, onOpen }) => {
  const name = filename || 'Attachment';
  const pdf = mimetype === 'application/pdf' || /\.pdf$/i.test(name);
  // The sender's own bubble: the first page arrives a moment after the message.
  const [late, setLate] = useState<{ pages: number; bytes: number } | null>(null);
  useEffect(() => (pdf && !hasThumb ? onPdfThumb((id, p, b) => id === messageId && setLate({ pages: p, bytes: b })) : undefined), [pdf, hasThumb, messageId]);
  // A photo sent as a document: its small copy at the left, once the sender's device has made it.
  const photo = /^image\/(jpeg|png|webp|gif)$/i.test(mimetype || '');
  const thumbOn = (pdf && (!!Number(hasThumb) || !!late)) || (photo && !!Number(hasThumb));
  const thumb = useChatThumbUrl(token, thumbOn ? messageId : null);
  const p = pages ?? late?.pages ?? null;
  const b = bytes ?? late?.bytes ?? null;
  const ext = extOf(name);
  const meta = [p ? `${p} page${p === 1 ? '' : 's'}` : '', ext, b ? sizeText(b) : ''].filter(Boolean).join(' · ');
  return (
    <button type="button" onClick={onOpen} title={`Open "${name}"`} data-testid="chat-file-card" className={`block w-[260px] max-w-full text-left rounded-xl overflow-hidden border ${mine ? 'border-black/5 bg-black/[0.04]' : 'border-slate-200 bg-slate-50'} hover:brightness-[0.98]`}>
      {thumbOn && !photo && (
        <div className="h-[130px] bg-white overflow-hidden border-b border-black/5">
          {thumb ? <img src={thumb} alt="" className="w-full object-cover object-top" /> : <div className="w-full h-full animate-pulse bg-slate-100" />}
        </div>
      )}
      <FileRow name={name} pdf={pdf} meta={meta} {...(photo ? { photo: thumb, note: 'Original quality' } : {})} />
    </button>
  );
};
