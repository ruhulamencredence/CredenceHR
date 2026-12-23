/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat ⋮ -> "Auto reply" (server: ChatAutoReply.ts; the switch "Chat: auto reply" in Module Access): the settings sheet, the
// line above the chat list while it answers, and "Away till …" under the other person's name.

import React, { useCallback, useEffect, useState } from 'react';
import { CornerUpLeft, X } from 'lucide-react';
import { apiUrl } from '../../lib/api';
import { getChatSocket } from '../../lib/chatSocket';
import { formatDate } from '../../lib/formatDate';
import { useVisibleInterval } from '../../lib/useVisibleInterval';
import { DateInput } from '../DateInput';

type Mode = 'leave' | 'dates' | 'hours' | 'now';
export interface AutoReplyInfo {
  allowed: boolean;
  enabled: boolean;
  mode: Mode;
  message: string;
  start_date: string;
  end_date: string;
  hours_start: string;
  hours_end: string;
  active: boolean;
  until: string | null;
  sent: number;
  next_leave: { from: string; until: string } | null;
}

const LAST_DAY = '{last day}';
const MAX = 500;
const DEFAULTS: Record<Mode, string> = {
  leave: `আমি ${LAST_DAY} পর্যন্ত ছুটিতে আছি, ফিরে এসে উত্তর দেব।`,
  dates: `আমি ${LAST_DAY} পর্যন্ত অফিসের বাইরে আছি, ফিরে এসে উত্তর দেব।`,
  hours: 'এখন অফিস সময়ের বাইরে, অফিস খুললে উত্তর দেব।',
  now: 'আমি এখন ব্যস্ত, পরে উত্তর দিচ্ছি।'
};
const dayMonth = (d: string) => formatDate(d).split('-').slice(0, 2).join(' ');
const BN = ['জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর'];
// As the server fills it in (fillText).
const filled = (text: string, until: string) => {
  if (!text.includes(LAST_DAY)) return text;
  const d = new Date(`${until}T00:00:00Z`);
  const day = /[\u0980-\u09FF]/.test(text)
    ? `${String(d.getUTCDate()).replace(/\d/g, (x) => '০১২৩৪৫৬৭৮৯'[Number(x)])} ${BN[d.getUTCMonth()]}`
    : `${d.getUTCDate()} ${d.toLocaleString('en', { month: 'long', timeZone: 'UTC' })}`;
  return text.split(LAST_DAY).join(day);
};
const today = () => new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 10);

export function isAutoReply(msg: { payload?: string | null }): boolean {
  return !!msg.payload && msg.payload.startsWith('{"auto":');
}

/** My own settings; asked again when they change on another device, after an answer goes out, and every five minutes (a leave starts by itself). */
export function useAutoReply(token: string, on: boolean) {
  const [info, setInfo] = useState<AutoReplyInfo | null>(null);
  const load = useCallback(() => {
    if (!on) return setInfo(null);
    fetch(apiUrl('/api/chat/me/auto-reply'), { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setInfo(d.allowed ? d : null))
      .catch(() => {});
  }, [token, on]);
  useEffect(() => {
    load();
    const socket = getChatSocket();
    socket?.on('auto_reply_changed', load);
    return () => {
      socket?.off('auto_reply_changed', load);
    };
  }, [load]);
  useVisibleInterval(load, 5 * 60 * 1000);
  const save = useCallback(
    async (body: Record<string, unknown>) => {
      const r = await fetch(apiUrl('/api/chat/me/auto-reply'), { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Could not save.');
      setInfo(d);
    },
    [token]
  );
  return { info, save };
}

/** Whether the person of the open one-to-one chat is away, by their own auto reply. */
export function useAway(token: string, otherId: number | null): { until: string | null } | null {
  const [away, setAway] = useState<{ id: number; until: string | null } | null>(null);
  const load = useCallback(() => {
    if (otherId == null) return;
    fetch(apiUrl(`/api/chat/away/${otherId}`), { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setAway(d.away ? { id: otherId, until: d.until } : null))
      .catch(() => {});
  }, [token, otherId]);
  useEffect(() => {
    load();
    const socket = getChatSocket();
    const changed = ({ userId }: { userId: number }) => userId === otherId && load();
    socket?.on('away_changed', changed);
    return () => {
      socket?.off('away_changed', changed);
    };
  }, [load, otherId]);
  useVisibleInterval(load, 5 * 60 * 1000);
  return away && away.id === otherId ? { until: away.until } : null;
}

export const AwayPill: React.FC<{ until: string | null }> = ({ until }) => (
  <span className="chat-away inline-block rounded-full px-2 text-[12px] leading-[18px] font-semibold" data-testid="chat-away">
    {until ? `Away till ${dayMonth(until)}` : 'Away'}
  </span>
);

export const AutoReplyTag: React.FC = () => (
  <div className="flex items-center gap-1 text-[12px] font-semibold mb-0.5" style={{ color: 'var(--g-accent, #7f00ff)' }} data-testid="chat-auto-tag">
    <CornerUpLeft className="w-3.5 h-3.5" /> Auto reply
  </div>
);

export const AutoReplyBar: React.FC<{ info: AutoReplyInfo; onEdit: () => void; onOff: () => Promise<void> }> = ({ info, onEdit, onOff }) => {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const when = info.mode === 'hours' ? 'Outside office hours' : info.until ? `${info.mode === 'leave' ? 'On leave till' : 'Till'} ${dayMonth(info.until)}` : 'Until you turn it off';
  return (
    <div className="chat-away-bar mx-3 mb-2 rounded-2xl px-3 py-2 flex items-center gap-2.5" data-testid="chat-auto-bar">
      <CornerUpLeft className="w-[18px] h-[18px] shrink-0" style={{ color: 'var(--g-accent, #7f00ff)' }} />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-slate-900">Auto reply is on</p>
        <p className="text-xs text-slate-600">{err || `${when}${info.sent ? ` · sent to ${info.sent} ${info.sent === 1 ? 'person' : 'people'}` : ''}`}</p>
      </div>
      <button type="button" onClick={onEdit} className="text-[13px] font-semibold px-1 hover:underline" style={{ color: 'var(--g-accent, #7f00ff)' }}>
        Edit
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          onOff()
            .catch((e) => setErr(e.message))
            .finally(() => setBusy(false));
        }}
        className="text-[13px] font-semibold px-1 hover:underline disabled:opacity-50"
        style={{ color: 'var(--g-accent, #7f00ff)' }}
      >
        Turn off
      </button>
    </div>
  );
};

export const AutoReplySheet: React.FC<{ info: AutoReplyInfo; onSave: (body: Record<string, unknown>) => Promise<void>; onClose: () => void }> = ({ info, onSave, onClose }) => {
  const [on, setOn] = useState(info.enabled || !info.message);
  const [mode, setMode] = useState<Mode>(info.mode);
  const [text, setText] = useState(info.message || DEFAULTS[info.mode]);
  const [from, setFrom] = useState(info.start_date || today());
  const [to, setTo] = useState(info.end_date >= today() ? info.end_date : '');
  const [hs, setHs] = useState(info.hours_start || '09:00');
  const [he, setHe] = useState(info.hours_end || '18:00');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const box = React.useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);

  const pick = (m: Mode) => {
    // A text of their own stays; one of ours follows the choice.
    if (!text.trim() || Object.values(DEFAULTS).includes(text)) setText(DEFAULTS[m]);
    setMode(m);
    setErr('');
  };
  const hasDay = mode === 'leave' || mode === 'dates';
  const until = mode === 'dates' ? to || today() : info.next_leave?.until || today();
  const addDay = () => {
    const el = box.current;
    const i = el?.selectionStart ?? text.length;
    setText((text.slice(0, i) + LAST_DAY + text.slice(el?.selectionEnd ?? i)).slice(0, MAX));
    el?.focus();
  };
  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      await onSave(on ? { enabled: true, mode, message: text, start_date: from, end_date: to, hours_start: hs, hours_end: he } : { enabled: false });
      onClose();
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };
  const leaveNote = !info.next_leave
    ? 'By itself, from your approved leave'
    : info.next_leave.from <= today()
      ? `You are on leave till ${dayMonth(info.next_leave.until)}`
      : `Next: ${dayMonth(info.next_leave.from)}${info.next_leave.until !== info.next_leave.from ? ` to ${dayMonth(info.next_leave.until)}` : ''}`;
  const OPTIONS: [Mode, string, string][] = [
    ['leave', "When I'm on leave", leaveNote],
    ['dates', 'Between dates', ''],
    ['hours', 'Outside office hours', 'Holidays and your duty shift count'],
    ['now', 'Now, until I turn it off', '']
  ];
  const field = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900';
  const label = 'mt-3 mb-1.5 mx-1 text-xs font-semibold text-slate-600';
  return (
    <div className="fixed inset-0 z-[95] liquid-glass-backdrop flex items-end sm:items-center justify-center p-3 sm:p-4" onClick={onClose}>
      <div role="dialog" aria-label="Auto reply" data-testid="chat-auto-sheet" onClick={(e) => e.stopPropagation()} className="liquid-glass liquid-glass-in rounded-[32px] max-w-sm w-full max-h-[calc(100dvh-1.5rem)] flex flex-col">
        <div className="flex items-center gap-3 px-5 pt-5 pb-1">
          <span className="liquid-glass-inset shrink-0 w-10 h-10 rounded-full flex items-center justify-center" style={{ color: 'var(--g-accent, #7f00ff)' }}>
            <CornerUpLeft className="w-5 h-5" />
          </span>
          <div className="flex-1 min-w-0">
            <h2 className="text-lg font-bold leading-6 text-slate-900">Auto reply</h2>
            <p className="text-xs text-slate-600">Direct chats, once a day each</p>
          </div>
          <button type="button" role="switch" aria-checked={on} aria-label="Auto reply on" onClick={() => setOn(!on)} className={`shrink-0 relative w-11 h-6 rounded-full transition-colors ${on ? '' : 'bg-slate-300'}`} style={on ? { background: 'var(--g-accent, #7f00ff)' } : undefined}>
            <span className={`chat-auto-knob absolute top-0.5 left-0.5 w-5 h-5 rounded-full transition-transform ${on ? 'translate-x-5' : ''}`} />
          </button>
          <button type="button" onClick={onClose} aria-label="Close" className="liquid-glass-chip p-1.5 rounded-full text-slate-600">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="chat-scroll flex-1 min-h-0 overflow-y-auto px-5 pb-1">
          {on ? (
            <>
              <p className={label}>When</p>
              <div className="liquid-glass-inset rounded-2xl overflow-hidden divide-y divide-slate-200/70" role="radiogroup" aria-label="When">
                {OPTIONS.map(([m, name, note]) => (
                  <button key={m} type="button" role="radio" aria-checked={mode === m} data-testid={`auto-${m}`} onClick={() => pick(m)} className="w-full flex items-center gap-3 px-3.5 py-2.5 text-left">
                    <span className={`w-5 h-5 rounded-full shrink-0 ${mode === m ? 'border-[6px]' : 'border-2 border-slate-400'}`} style={mode === m ? { borderColor: 'var(--g-accent, #7f00ff)' } : undefined} />
                    <span className="min-w-0">
                      <span className="block text-[15px] text-slate-900">{name}</span>
                      {note && <span className="block text-xs text-slate-600">{note}</span>}
                    </span>
                  </button>
                ))}
              </div>
              {mode === 'dates' && (
                <div className="mt-2.5 grid grid-cols-2 gap-2">
                  <DateInput value={from} onChange={setFrom} className={field} aria-label="From" />
                  <DateInput value={to} onChange={setTo} min={from > today() ? from : today()} className={field} aria-label="Last day" placeholder="Last day" />
                </div>
              )}
              {mode === 'hours' && (
                <div className="mt-2.5">
                  <div className="flex items-center gap-2 text-sm text-slate-600">
                    <input type="time" value={hs} onChange={(e) => setHs(e.target.value)} aria-label="Office starts" className={field} />
                    to
                    <input type="time" value={he} onChange={(e) => setHe(e.target.value)} aria-label="Office ends" className={field} />
                  </div>
                  <p className="mt-1 mx-1 text-xs text-slate-600">Your office time. On a day with a duty shift, the shift is used.</p>
                </div>
              )}
              <div className="flex items-end justify-between">
                <p className={label}>Message</p>
                {hasDay && !text.includes(LAST_DAY) && (
                  <button type="button" onClick={addDay} className="mb-1.5 text-xs font-semibold hover:underline" style={{ color: 'var(--g-accent, #7f00ff)' }}>
                    + Last day
                  </button>
                )}
              </div>
              <textarea ref={box} value={text} maxLength={MAX} rows={3} onChange={(e) => setText(e.target.value)} aria-label="Message" className={`${field} resize-none`} />
              {hasDay && text.includes(LAST_DAY) && <p className="mx-1 text-xs text-slate-600">{LAST_DAY} becomes the date by itself.</p>}
              <p className={label}>They will see</p>
              <div className="rounded-[18px] rounded-bl-[4px] bg-white border border-slate-100 px-3 py-2 text-sm text-slate-900 whitespace-pre-wrap break-words" data-testid="auto-preview">
                <AutoReplyTag />
                {filled(text, until) || '…'}
              </div>
            </>
          ) : (
            <p className="liquid-glass-inset mt-3 rounded-2xl px-4 py-3 text-sm text-slate-700">No reply goes out by itself. Your message is kept for next time.</p>
          )}
        </div>
        <div className="px-5 pt-3 pb-5">
          {err && <p role="alert" className="mb-2 text-sm text-rose-600">{err}</p>}
          <button type="button" onClick={() => void save()} disabled={busy || (on && (!text.trim() || (mode === 'dates' && !to)))} className="liquid-glass-button w-full py-3 rounded-full font-semibold disabled:opacity-50" data-testid="auto-save">
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
};
