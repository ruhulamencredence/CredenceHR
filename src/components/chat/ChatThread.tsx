import React, { useEffect, useRef, useState } from 'react';
import { wordsOf } from '../../lib/chatFormat';
import { X, Send } from 'lucide-react';
import { apiUrl } from '../../lib/api';
import { ChatMessage } from '../../types';
import { timeOnly } from './ChatMessageParts';

// A message's reply thread (Module Access -> Chat: reply threads). The message and everything that replies to it, in one place,
// with a box to answer there. Replies are ordinary chat messages (they also stay in the chat); the server rebuilds the thread
// from reply_to_id each time, so nothing is stored for it. `refreshKey` changes when the chat gets a new stored message.
const label = (m: ChatMessage) =>
  m.unsent_at ? 'This message was deleted' : wordsOf(m) || (m.message_type === 'image' ? '📷 Photo' : m.message_type === 'video' ? '🎥 Video' : m.message_type === 'audio' ? '🎤 Voice message' : m.message_type === 'file' ? `📎 ${m.attachment_filename || 'File'}` : m.message_type === 'poll' ? '📊 Poll' : m.message_type === 'location' ? '📍 Location' : m.message_type === 'contact' ? '👤 Contact' : '');

export function ThreadSheet({ token, rootId, meId, refreshKey, onClose, onSend, words }: { token: string; rootId: number; meId: number; refreshKey: number; onClose: () => void; words: (m: ChatMessage) => React.ReactNode; onSend: (text: string, root: ChatMessage) => void }) {
  const [data, setData] = useState<{ message: ChatMessage; replies: ChatMessage[] } | null>(null);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    fetch(apiUrl(`/api/chat/messages/${rootId}/thread`), { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'Could not open the thread');
        if (live) { setData(j); setError(''); }
      })
      .catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [rootId, token, refreshKey]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [data?.replies.length]);
  const send = () => {
    const t = text.trim();
    if (!t || !data) return;
    onSend(t, data.message);
    setText('');
  };
  const row = (m: ChatMessage, root?: boolean) => (
    <div key={m.id} data-testid={root ? 'thread-root' : 'thread-reply'} className={`rounded-2xl px-3 py-2 text-sm ${root ? 'liquid-glass-inset' : m.sender_id === meId ? 'bg-[rgba(var(--g-accent-rgb,127,0,255),0.10)] ml-6' : 'bg-white/80 mr-6'}`}>
      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
        <span className="font-semibold text-slate-700">{m.sender_id === meId ? 'You' : m.sender_name}</span>
        <span>{timeOnly(m.created_at)}</span>
      </div>
      {!root && m.reply_to_id && m.reply_to_id !== rootId && (
        <div className="mt-1 pl-2 border-l-[3px] border-[rgba(var(--g-accent-rgb,127,0,255),0.55)] text-[11px] text-slate-500 line-clamp-2">
          {m.reply_to_sender_name}: {m.reply_to_content}
        </div>
      )}
      <div className="mt-0.5 whitespace-pre-wrap break-words text-slate-800">{!m.unsent_at && m.content ? words(m) : label(m)}</div>
    </div>
  );
  return (
    <div data-kb-self="" className="fixed inset-0 z-[90] liquid-glass-backdrop flex items-end md:items-center justify-center p-2 md:p-4" onClick={onClose}>
      <div data-testid="chat-thread" className="liquid-glass liquid-glass-in rounded-[32px] w-full md:w-[26rem] flex flex-col overflow-hidden" style={{ height: 'min(100%, 80dvh, 640px)', maxHeight: '100%' }} onClick={(e) => e.stopPropagation()}>
        <div className="px-5 pt-4 pb-3 flex items-center justify-between shrink-0">
          <h3 className="font-bold text-slate-900">Thread{data ? ` · ${data.replies.length} ${data.replies.length === 1 ? 'reply' : 'replies'}` : ''}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="liquid-glass-chip w-8 h-8 rounded-full flex items-center justify-center text-slate-600"><X className="w-4 h-4" /></button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-2 space-y-1.5">
          {error && <div className="text-sm text-rose-600 px-2">{error}</div>}
          {!data && !error && <div className="text-sm text-slate-500 px-2">Loading…</div>}
          {data && row(data.message, true)}
          {data?.replies.map((m) => row(m))}
          <div ref={endRef} />
        </div>
        <div className="px-3 pb-3 pt-1 shrink-0 flex items-center gap-2">
          <input
            data-testid="thread-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
            placeholder="Reply in this thread…"
            maxLength={4000}
            className="flex-1 min-w-0 px-3 py-2 bg-slate-50 border border-slate-200 rounded-full text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
          />
          <button type="button" data-testid="thread-send" onClick={send} disabled={!text.trim() || !data} aria-label="Send reply" className="liquid-glass-button rounded-full w-9 h-9 flex items-center justify-center disabled:opacity-50"><Send className="w-4 h-4" /></button>
        </div>
      </div>
    </div>
  );
}
