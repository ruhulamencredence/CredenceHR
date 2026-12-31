/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// What a person sees while files go up in Chat: the photo or the file's card with WhatsApp's ring (✕ inside, it
// fills as the file goes) and its size and percentage, and one line above the message box for all of them together.

import React, { useEffect, useState } from 'react';
import { Clock, Loader2, X } from 'lucide-react';
import { bubbleSize, smallPictureNow, smallPictureOf, type SmallPicture } from '../../lib/imageCompress';
import { uploadSummary, useOutbox } from '../../lib/chatOutbox';
import { PendingVideo } from './ChatMessageParts';
import { FileRow, extOf, sizeText } from './ChatFileCard';
import type { ChatMessage } from '../../types';

// undefined = still being made, null = this photo can't be drawn here (its file card is shown instead).
function useSmallCopy(photo: Blob | undefined) {
  const [pic, setPic] = useState<SmallPicture | null | undefined>(() => smallPictureNow(photo));
  useEffect(() => {
    if (!photo) return;
    let gone = false;
    void smallPictureOf(photo).then((p) => !gone && setPic(p));
    return () => {
      gone = true;
    };
  }, [photo]);
  return pic;
}

// WhatsApp's ring: ✕ in the middle stops the file, the arc around it turns and fills as it goes up. A file that
// waits its turn has the empty ring.
const Ring: React.FC<{ progress?: number; onCancel: () => void; size: number }> = ({ progress, onCancel, size }) => {
  const going = progress !== undefined;
  const r = 16;
  const round = 2 * Math.PI * r;
  return (
    <button type="button" onClick={onCancel} className="relative shrink-0 rounded-full flex items-center justify-center" style={{ width: size, height: size }} aria-label="Cancel upload" title="Cancel upload" data-testid={going ? 'chat-upload-progress' : 'chat-upload-waiting'}>
      <svg viewBox="0 0 36 36" className={`absolute inset-0 w-full h-full ${going ? 'animate-spin' : ''}`} style={going ? { animationDuration: '1.6s' } : undefined} fill="none" stroke="currentColor" strokeWidth={2.4} aria-hidden="true">
        <circle cx={18} cy={18} r={r} opacity={0.28} />
        {going && <circle cx={18} cy={18} r={r} strokeLinecap="round" strokeDasharray={`${Math.max(0.1, progress! / 100) * round} ${round}`} />}
      </svg>
      <X style={{ width: size * 0.42, height: size * 0.42 }} />
    </button>
  );
};

export const PendingFile: React.FC<{ msg: ChatMessage; onCancel: () => void }> = ({ msg, onCancel }) => {
  const photo = useSmallCopy(msg._photo);
  const sending = msg._pending === 'sending';
  const name = msg.attachment_filename || 'Attachment';
  const size = msg.file_bytes ? sizeText(msg.file_bytes) : '';
  const how = !sending ? '' : msg._progress !== undefined ? `${msg._progress}%` : 'Waiting';
  const ring = (px: number) => (sending ? <Ring progress={msg._progress} onCancel={onCancel} size={px} /> : undefined);
  if (msg._photo && photo !== null) {
    return (
      // The size it keeps once it is sent, so the chat does not move.
      <div className={`relative rounded-[13px] overflow-hidden bg-slate-300 ${photo ? 'min-w-[88px] min-h-[64px]' : 'w-64 h-44 max-w-full'}`} style={photo && bubbleSize(photo)} data-testid="chat-pending-photo">
        {photo && <img src={photo.url} alt={name} className="w-full h-full object-cover" />}
        {sending && (
          <>
            <span className="absolute inset-0 flex items-center justify-center">
              <span className="rounded-full bg-[#0f1115]/60 text-[#ffffff] p-1">{ring(44)}</span>
            </span>
            <span className="absolute left-1.5 bottom-1.5 rounded-full bg-[#0f1115]/60 text-[#ffffff] px-2 py-0.5 text-[11px] tabular-nums">{[size, how].filter(Boolean).join(' · ')}</span>
          </>
        )}
      </div>
    );
  }
  // The same card the file has once it is sent (ChatFileCard.tsx), so the bubble does not change shape.
  const card = (
    <div className="w-[260px] max-w-full rounded-xl overflow-hidden border border-black/5 bg-black/[0.04] text-slate-700" data-testid="chat-pending-file">
      <FileRow name={name} pdf={msg.attachment_mimetype === 'application/pdf' || /\.pdf$/i.test(name)} meta={[extOf(name), size, how].filter(Boolean).join(' · ')} end={ring(36)} />
    </div>
  );
  return msg._video ? <PendingVideo file={msg._video} center={ring(44)} fallback={card} /> : card;
};

// "Sending 8 of 22": only when more than one file is on its way; a single one says it in its own bubble.
export const UploadLine: React.FC<{ roomId: number }> = ({ roomId }) => {
  useOutbox();
  const s = uploadSummary(roomId);
  const [, tick] = useState(0);
  const paused = !!s && s.waitUntil > Date.now();
  useEffect(() => {
    if (!paused) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [paused]);
  if (!s || s.total < 2) return null;
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const note = offline ? 'No connection. They go when it is back.' : paused ? `Next one in ${Math.max(1, Math.ceil((s.waitUntil - Date.now()) / 1000))} s` : `${s.percent}%`;
  return (
    <div className="mx-1.5 mt-1.5 rounded-[20px] px-4 py-2 bg-slate-100 text-slate-700" data-testid="chat-upload-line" role="status">
      <div className="flex items-center gap-2 text-xs min-w-0">
        {offline || paused ? <Clock className="w-4 h-4 shrink-0" /> : <Loader2 className="w-4 h-4 shrink-0 animate-spin" />}
        <span className="font-semibold shrink-0">
          Sending {Math.min(s.done + 1, s.total)} of {s.total}
        </span>
        <span className="ml-auto truncate tabular-nums">{note}</span>
      </div>
      <div className="mt-1.5 h-1.5 rounded-full bg-black/10 overflow-hidden">
        <div className="h-full rounded-full bg-[rgb(var(--g-accent-rgb,127,0,255))] transition-[width] duration-300" style={{ width: `${Math.max(2, s.percent)}%` }} />
      </div>
    </div>
  );
};
