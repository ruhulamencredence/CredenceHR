/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Message info on an own message, WhatsApp's way: a panel on the right (the whole screen on a phone) with the message on
// top, then when it was read and delivered — in a group, by whom. Server: ChatRoutes.ts /api/chat/messages/:id/info;
// switch users.can_view_message_info. Opened by the (i) beside the message, the "Seen by" line or Info in the message
// menu; read again whenever someone in the chat gets or reads it.

import React, { useEffect, useState } from 'react';
import { ArrowLeft, CheckCheck, Clock, Loader2, Search, X } from 'lucide-react';
import { apiUrl } from '../../lib/api';
import { inputCls } from '../mail/MailPopup';
import { UserAvatar } from '../UserAvatar';
import { dayLabel, timeOnly } from './ChatMessageParts';

interface Person {
  id: number;
  name: string;
  // When they read it (in "seen") or got it (in "delivered"); null = before times were kept.
  at?: string | null;
  deliveredAt?: string | null;
}
interface InfoData {
  // I turned read receipts off: who has seen it is not shown.
  receiptsOff: boolean;
  seen: Person[];
  delivered: Person[];
  waiting: Person[];
}

const when = (iso: string | null | undefined) => (iso ? `${dayLabel(iso)} at ${timeOnly(iso)}` : '');

export const MessageInfoPanel: React.FC<{
  token: string;
  messageId: number;
  direct: boolean;
  // The chat's wallpaper, behind the message.
  background: string;
  refreshKey: string;
  onClose: () => void;
  // The message itself.
  children: React.ReactNode;
}> = ({ token, messageId, direct, background, refreshKey, onClose, children }) => {
  const [data, setData] = useState<InfoData | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    let off = false;
    fetch(apiUrl(`/api/chat/messages/${messageId}/info`), { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || 'Could not load.');
        if (!off) {
          setData(d);
          setError('');
        }
      })
      .catch((e) => !off && setError(e.message || 'Could not load.'));
    return () => {
      off = true;
    };
  }, [token, messageId, refreshKey]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.liquid-glass-backdrop, [data-testid="message-menu-anchored"]')) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const total = data ? data.seen.length + data.delivered.length + data.waiting.length : 0;
  const words = q.trim().toLowerCase();
  const blue = <CheckCheck className="w-4 h-4 text-sky-500 shrink-0" />;
  const grey = <CheckCheck className="w-4 h-4 text-slate-500 shrink-0" />;
  const line = (key: string, icon: React.ReactNode, label: string, text: string) => (
    <div className="px-6 py-3" data-testid={`message-info-${key}`}>
      <div className="flex items-center gap-2 text-[15px] text-slate-900">
        {icon} {label}
      </div>
      <div className="mt-0.5 text-sm text-slate-500">{text}</div>
    </div>
  );
  const section = (key: string, icon: React.ReactNode, label: string, all: Person[]) => {
    const people = words ? all.filter((p) => p.name.toLowerCase().includes(words)) : all;
    if (!people.length) return null;
    return (
      <div className="py-2" data-testid={`message-info-${key}`}>
        <div className="flex items-center gap-2 px-6 py-2 text-[15px] text-slate-900">
          {icon} {label}
        </div>
        {people.map((p) => (
          <div key={p.id} className="flex items-center gap-3 px-6 py-2">
            <UserAvatar userId={p.id} name={p.name} token={token} className="w-10 h-10 text-sm" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] text-slate-900">{p.name}</div>
              {p.at && <div className="text-[13px] text-slate-500">{when(p.at)}</div>}
            </div>
          </div>
        ))}
      </div>
    );
  };
  const one = data && (data.seen[0] || data.delivered[0] || null);
  const read = data?.seen[0];

  return (
    <div
      data-testid="message-info-panel"
      className="w-full md:w-[340px] lg:w-[30%] lg:min-w-[340px] lg:max-w-[540px] shrink-0 border-l border-slate-200 bg-white solid-pop flex flex-col absolute md:relative inset-x-0 top-[var(--native-safe-area-inset-top,env(safe-area-inset-top,0px))] bottom-[var(--native-safe-area-inset-bottom,env(safe-area-inset-bottom,0px))] md:inset-auto z-10"
    >
      <div className="p-4 flex items-center gap-2">
        <button type="button" onClick={onClose} aria-label="Close message info" title="Close" className="p-1.5 -ml-1.5 text-slate-500 hover:bg-slate-100 rounded-lg">
          <ArrowLeft className="w-5 h-5 md:hidden" />
          <X className="w-5 h-5 max-md:hidden" />
        </button>
        <h3 className="font-bold text-slate-900">Message info</h3>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto pb-6">
        <div className="mx-4 mb-3 px-4 py-5 rounded-2xl flex justify-end max-h-[40vh] overflow-y-auto" style={{ background }}>
          {children}
        </div>
        {error && <div className="mx-4 text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
        {!data && !error && <Loader2 className="w-5 h-5 mx-auto my-6 animate-spin text-slate-400" />}
        {data?.receiptsOff && <p className="px-6 py-2 text-xs text-slate-500">Your read receipts are off, so who has read it is not shown.</p>}
        {data && direct && (
          <>
            {!data.receiptsOff && line('seen', blue, 'Read', read ? when(read.at) || 'Yes' : '—')}
            {line('delivered', grey, 'Delivered', read ? when(read.deliveredAt) || 'Yes' : one ? when(one.at) || 'Yes' : '—')}
          </>
        )}
        {data && !direct && (
          <>
            {total > 15 && (
              <div className="relative mx-4 mb-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input className={`${inputCls.replace('text-sm', 'text-base sm:text-sm')} pl-9`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a name" />
              </div>
            )}
            {section('seen', blue, `Read by ${data.seen.length} of ${total}`, data.seen)}
            {section('delivered', grey, `Delivered to ${data.delivered.length}`, data.delivered)}
            {section('waiting', <Clock className="w-4 h-4 text-slate-400 shrink-0" />, `Not delivered yet · ${data.waiting.length}`, data.waiting)}
            {!total && <p className="px-6 py-4 text-sm text-slate-500">Nobody else is in this chat.</p>}
          </>
        )}
      </div>
    </div>
  );
};
