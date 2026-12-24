/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// What a person sees while files go up in Chat: the photo itself with a turning ring and its percentage (a clock
// while it waits its turn), and one line above the message box for all of them together.

import React, { useEffect, useState } from 'react';
import { Clock, Loader2, Paperclip, X } from 'lucide-react';
import { chatThumbOf } from '../../lib/imageCompress';
import { uploadSummary, useOutbox } from '../../lib/chatOutbox';
import { PendingVideo } from './ChatMessageParts';
import type { ChatMessage } from '../../types';

function useSmallCopy(photo: Blob | undefined) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!photo) return;
    let made: string | null = null;
    let gone = false;
    void chatThumbOf(photo).then((t) => {
      if (gone || !t) return;
      made = URL.createObjectURL(t);
      setUrl(made);
    });
    return () => {
      gone = true;
      setUrl(null);
      if (made) URL.revokeObjectURL(made);
    };
  }, [photo]);
  return url;
}

export const PendingFile: React.FC<{ msg: ChatMessage; onCancel: () => void }> = ({ msg, onCancel }) => {
  const photo = useSmallCopy(msg._photo);
  const sending = msg._pending === 'sending';
  const going = sending && msg._progress !== undefined;
  const cancel = (cls: string) => (
    <button type="button" onClick={onCancel} className={cls} aria-label="Cancel upload" title="Cancel upload">
      <X className="w-3.5 h-3.5" />
    </button>
  );
  if (photo) {
    return (
      <div className="relative w-[200px] h-[150px] rounded-[13px] overflow-hidden bg-slate-300" data-testid="chat-pending-photo">
        <img src={photo} alt={msg.attachment_filename || 'Photo'} className="w-full h-full object-cover" />
        {sending && (
          <>
            <span className="absolute inset-0 bg-[#0f1115]/35" />
            <span className="absolute inset-0 flex items-center justify-center" data-testid={going ? 'chat-upload-progress' : 'chat-upload-waiting'}>
              {going ? (
                <span className="relative w-14 h-14 rounded-full bg-[#0f1115]/65 text-[#ffffff] flex items-center justify-center text-[12px] font-semibold tabular-nums">
                  <Loader2 className="absolute inset-0 w-14 h-14 animate-spin" strokeWidth={1.2} />
                  {msg._progress}%
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#0f1115]/65 text-[#ffffff] px-3 py-1.5 text-[12px] font-medium">
                  <Clock className="w-3.5 h-3.5" /> Waiting
                </span>
              )}
            </span>
            {cancel('absolute top-1.5 right-1.5 w-7 h-7 rounded-full bg-[#0f1115]/65 text-[#ffffff] flex items-center justify-center')}
          </>
        )}
      </div>
    );
  }
  return (
    <div className="min-w-[10rem]">
      {msg._video ? (
        <PendingVideo file={msg._video} filename={msg.attachment_filename} />
      ) : (
        <div className="flex items-center gap-2 text-slate-600">
          <Paperclip className="w-4 h-4 shrink-0" /> <span className="truncate">{msg.attachment_filename}</span>
        </div>
      )}
      {sending && (
        <div className="mt-1.5 flex items-center gap-2 text-slate-500" data-testid={going ? 'chat-upload-progress' : 'chat-upload-waiting'}>
          {going ? (
            <>
              <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
              <div className="h-1.5 flex-1 rounded-full bg-black/10 overflow-hidden">
                <div className="h-full bg-[rgb(var(--g-accent-rgb,127,0,255))] transition-[width]" style={{ width: `${msg._progress}%` }} />
              </div>
              <span className="text-[10px] tabular-nums w-8 text-right">{msg._progress}%</span>
            </>
          ) : (
            <span className="flex-1 text-[11px]">Waiting</span>
          )}
          {cancel('p-0.5 rounded-full hover:text-slate-800 hover:bg-black/10')}
        </div>
      )}
    </div>
  );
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
