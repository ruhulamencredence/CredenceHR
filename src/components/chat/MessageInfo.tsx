/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Message info on an own message (server: ChatRoutes.ts /api/chat/messages/:id/info; switch users.can_view_message_info):
// how many have seen it, who and when, who has only received it, who has not. Opened by the (i) beside the message, the
// "Seen by" line or Info in the message menu; read again whenever someone in the chat reads further.

import React, { useEffect, useState } from 'react';
import { CheckCheck, Clock, Info, Loader2, Search } from 'lucide-react';
import { apiUrl } from '../../lib/api';
import { formatDate } from '../../lib/formatDate';
import { MailPopup as Popup, inputCls } from '../mail/MailPopup';
import { UserAvatar } from '../UserAvatar';
import { timeOnly } from './ChatMessageParts';

interface Person {
  id: number;
  name: string;
  at?: string | null;
}
interface InfoData {
  sentAt: string;
  // I turned read receipts off: who has seen it is not shown.
  receiptsOff: boolean;
  seen: Person[];
  delivered: Person[];
  waiting: Person[];
}

const when = (iso: string) => `${formatDate(iso)}, ${timeOnly(iso)}`;

export const MessageInfoPopup: React.FC<{ token: string; messageId: number; preview: string; refreshKey: string; onClose: () => void }> = ({ token, messageId, preview, refreshKey, onClose }) => {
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

  const total = data ? data.seen.length + data.delivered.length + data.waiting.length : 0;
  const words = q.trim().toLowerCase();
  const section = (key: string, label: string, icon: React.ReactNode, all: Person[]) => {
    const people = words ? all.filter((p) => p.name.toLowerCase().includes(words)) : all;
    if (!people.length) return null;
    return (
      <div data-testid={`message-info-${key}`}>
        <div className="flex items-center gap-1.5 px-3 pt-2.5 pb-1 text-xs font-semibold text-slate-500">
          {icon} {label} · {all.length}
        </div>
        {people.map((p) => (
          <div key={p.id} className="flex items-center gap-3 px-3 py-1.5">
            <UserAvatar userId={p.id} name={p.name} token={token} className="w-9 h-9 text-xs" />
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-800">{p.name}</span>
            {p.at && <span className="shrink-0 text-xs text-slate-500">{when(p.at)}</span>}
          </div>
        ))}
      </div>
    );
  };

  return (
    <Popup title="Message info" icon={<Info className="w-4 h-4" />} size="md" onClose={onClose}>
      <div className="space-y-3 text-left">
        <div className="liquid-glass-inset rounded-[20px] px-3 py-2 text-xs text-slate-600">
          <div className="line-clamp-2">{preview}</div>
          {data && <div className="mt-0.5 text-slate-500">Sent {when(data.sentAt)}</div>}
        </div>
        {error && <div className="text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
        {!data && !error && <Loader2 className="w-5 h-5 mx-auto my-6 animate-spin text-slate-400" />}
        {data && (
          <>
            {!data.receiptsOff && total > 1 && (
              <p className="px-1 text-sm font-semibold text-slate-800" data-testid="message-info-count">
                Seen by {data.seen.length} of {total}
              </p>
            )}
            {data.receiptsOff && <p className="px-1 text-xs text-slate-600">Your read receipts are off, so who has seen it is not shown.</p>}
            {total > 15 && (
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input className={`${inputCls.replace('text-sm', 'text-base sm:text-sm')} pl-9`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a name" />
              </div>
            )}
            <div className="liquid-glass-inset rounded-[20px] max-h-[50vh] overflow-y-auto pb-2">
              {section('seen', 'Seen', <CheckCheck className="w-4 h-4 text-sky-500" />, data.seen)}
              {section('delivered', 'Delivered, not seen', <CheckCheck className="w-4 h-4" />, data.delivered)}
              {section('waiting', 'Not delivered yet', <Clock className="w-4 h-4" />, data.waiting)}
              {!total && <p className="px-3 pt-4 pb-2 text-center text-xs text-slate-500">Nobody else is in this chat.</p>}
            </div>
          </>
        )}
      </div>
    </Popup>
  );
};
