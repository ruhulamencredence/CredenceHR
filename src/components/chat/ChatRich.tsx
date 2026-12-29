/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat's "rich" messages: a poll, a location and a contact card.
//   - what to send: the composers (PollComposer, LocationComposer,
//     ContactComposer), opened from the 📎 menu (AttachMenu). Each is offered
//     only to an account with its own switch in Module Access -> Chat;
//   - what is in the chat: PollBubble (vote, see who voted, close),
//     LocationCard (a small map and an "Open map" link) and ContactCard.
// Seeing and answering them needs no switch.
import React, { useEffect, useRef, useState } from 'react';
import { BarChart3, Camera, Check, FileText, Headphones, Images, MapPin, Phone, Mail, Plus, Trash2, UserRound, Loader2, MessageSquare, CalendarClock, Zap } from 'lucide-react';
import { MailPopup as Popup, inputCls, labelCls, primaryBtn, ghostBtn } from '../mail/MailPopup';
import { SearchSelect } from '../Combobox';
import { UserAvatar } from '../UserAvatar';
import { apiUrl } from '../../lib/api';
import { useBackButtonClose } from '../../lib/useBackButtonClose';
import { getCurrentCoords } from '../../lib/currentCoords';
import type { ChatDirectoryUser, ChatMessage, ChatPoll } from '../../types';

export type RichKind = 'poll' | 'location' | 'contact' | 'schedule' | 'quick';
type Rich = { messageType: 'poll' | 'location' | 'contact'; body: Record<string, unknown>; label: string };

// ---- the 📎 menu -------------------------------------------------------------
export const AttachMenu: React.FC<{
  canPoll: boolean;
  canLocation: boolean;
  canContact: boolean;
  canSchedule?: boolean;
  scheduledCount?: number;
  canVideo?: boolean;
  canAudio?: boolean;
  canQuick?: boolean;
  onFiles: (kind: 'document' | 'photos' | 'audio') => void;
  onPick: (k: RichKind) => void;
  onClose: () => void;
  /** A phone: a panel of round buttons under the message box, as in WhatsApp, with the camera in it. */
  onCamera?: () => void;
}> = ({ canPoll, canLocation, canContact, canSchedule, scheduledCount, canVideo, canAudio, canQuick, onFiles, onPick, onClose, onCamera }) => {
  useBackButtonClose(true, onClose);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (ev: Event) => {
      const t = ev.target as Node | null;
      if (t && ref.current?.contains(t)) return;
      if (t instanceof Element && t.closest('[data-attach-toggle]')) return;
      onClose();
    };
    const esc = (ev: KeyboardEvent) => ev.key === 'Escape' && onClose();
    document.addEventListener('mousedown', away);
    document.addEventListener('touchstart', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('touchstart', away);
      document.removeEventListener('keydown', esc);
    };
  }, [onClose]);
  const item = (key: string, icon: React.ReactNode, label: string, run: () => void, sub?: string) => (
    <button key={key} type="button" data-testid={`attach-${key}`} onClick={() => { onClose(); run(); }} className="w-full flex items-center gap-3 px-3 py-1.5 rounded-xl text-sm text-slate-800 hover:bg-black/5 text-left">
      <span className="w-8 h-8 rounded-full liquid-glass-inset flex items-center justify-center shrink-0">{icon}</span>
      <span className="min-w-0">
        <span className="block">{label}</span>
        {sub && <span className="block text-[11px] leading-4 text-slate-500">{sub}</span>}
      </span>
    </button>
  );
  if (onCamera) {
    const cell = (key: string, icon: React.ReactNode, label: string, run: () => void) => (
      <button key={key} type="button" data-testid={`attach-${key}`} onClick={() => { onClose(); run(); }} className="flex flex-col items-center gap-1.5 min-w-0 rounded-xl py-1.5 active:bg-slate-100">
        <span className="w-[58px] h-9 rounded-full border border-slate-200 flex items-center justify-center">{icon}</span>
        <span className="w-full text-xs leading-4 text-center text-slate-600">{label}</span>
      </button>
    );
    const i = 'w-5 h-5 ';
    return (
      <div ref={ref} data-testid="attach-menu" className="mt-2 bg-white border border-slate-200/70 rounded-[26px] shadow-sm px-2 py-3 grid grid-cols-4 gap-x-1 gap-y-2">
        {cell('files', <Images className={i + 'text-blue-600'} />, 'Gallery', () => onFiles('photos'))}
        {cell('camera', <Camera className={i + 'text-rose-600'} />, 'Camera', onCamera)}
        {canLocation && cell('location', <MapPin className={i + 'text-emerald-600'} />, 'Location', () => onPick('location'))}
        {canContact && cell('contact', <UserRound className={i + 'text-sky-600'} />, 'Contact', () => onPick('contact'))}
        {cell('document', <FileText className={i + 'text-violet-600'} />, 'Document', () => onFiles('document'))}
        {canPoll && cell('poll', <BarChart3 className={i + 'text-amber-600'} />, 'Poll', () => onPick('poll'))}
        {canAudio && cell('audio', <Headphones className={i + 'text-orange-600'} />, 'Audio', () => onFiles('audio'))}
        {canSchedule && cell('schedule', <CalendarClock className={i + 'text-indigo-600'} />, scheduledCount ? `Schedule (${scheduledCount})` : 'Schedule', () => onPick('schedule'))}
        {canQuick && cell('quick', <Zap className={i + 'text-yellow-600'} />, 'Quick replies', () => onPick('quick'))}
      </div>
    );
  }
  return (
    <div ref={ref} className="absolute bottom-full left-2 mb-2 z-20 w-60 max-w-[calc(100%-1rem)]" data-testid="attach-menu">
      {/* solid-pop: near solid, so the messages behind don't show through the
          words (inside the dashboard's chat window the glass blur doesn't take). */}
      <div className="liquid-glass liquid-glass-in solid-pop rounded-[24px] p-2 max-h-[60dvh] overflow-y-auto chat-scroll">
        {item('document', <FileText className="w-4 h-4 text-violet-600" />, 'Document', () => onFiles('document'), 'Any file · photos in full quality')}
        {item('files', <Images className="w-4 h-4 text-blue-600" />, canVideo ? 'Photos & videos' : 'Photos', () => onFiles('photos'), 'Photos are made smaller')}
        {canAudio && item('audio', <Headphones className="w-4 h-4 text-orange-600" />, 'Audio', () => onFiles('audio'))}
        {canPoll && item('poll', <BarChart3 className="w-4 h-4 text-amber-600" />, 'Poll', () => onPick('poll'))}
        {canLocation && item('location', <MapPin className="w-4 h-4 text-green-600" />, 'Location', () => onPick('location'))}
        {canContact && item('contact', <UserRound className="w-4 h-4 text-sky-600" />, 'Contact', () => onPick('contact'))}
        {canSchedule && item('schedule', <CalendarClock className="w-4 h-4 text-indigo-600" />, scheduledCount ? `Schedule message (${scheduledCount})` : 'Schedule message', () => onPick('schedule'))}
        {canQuick && item('quick', <Zap className="w-4 h-4 text-yellow-600" />, 'Quick replies', () => onPick('quick'))}
      </div>
    </div>
  );
};

// ---- composers --------------------------------------------------------------
export const PollComposer: React.FC<{ onClose: () => void; onSend: (r: Rich) => void }> = ({ onClose, onSend }) => {
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [multi, setMulti] = useState(false);
  const clean = options.map((o) => o.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const distinct = new Set(clean.map((o) => o.toLowerCase())).size === clean.length;
  const valid = question.trim().length > 0 && clean.length >= 2 && distinct;
  return (
    <Popup title="Create poll" icon={<BarChart3 className="w-4 h-4" />} size="md" onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={ghostBtn} onClick={onClose}>Cancel</button>
          <button type="button" className={primaryBtn} disabled={!valid} data-testid="poll-send"
            onClick={() => { onSend({ messageType: 'poll', label: question.trim(), body: { poll: { question: question.trim(), options: clean, multi } } }); onClose(); }}>
            Send poll
          </button>
        </div>
      }>
      <div className="space-y-3 text-left">
        <div>
          <label className={labelCls} htmlFor="poll-q">Question</label>
          <input id="poll-q" value={question} maxLength={300} onChange={(e) => setQuestion(e.target.value)} className={inputCls} placeholder="Ask something" autoFocus />
        </div>
        <div>
          <span className={labelCls}>Options</span>
          <div className="space-y-2">
            {options.map((o, i) => (
              <div key={i} className="flex items-center gap-2">
                <input value={o} maxLength={100} aria-label={`Option ${i + 1}`} onChange={(e) => setOptions((p) => p.map((x, j) => (j === i ? e.target.value : x)))} className={inputCls} placeholder={`Option ${i + 1}`} />
                {options.length > 2 && (
                  <button type="button" aria-label={`Remove option ${i + 1}`} className="p-2 rounded-full text-slate-500 hover:bg-black/5" onClick={() => setOptions((p) => p.filter((_, j) => j !== i))}>
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
          {options.length < 10 && (
            <button type="button" className="mt-2 inline-flex items-center gap-1.5 text-sm text-sky-700 font-medium" onClick={() => setOptions((p) => [...p, ''])}>
              <Plus className="w-4 h-4" /> Add option
            </button>
          )}
          {!distinct && <p className="mt-1 text-xs text-rose-600">Two options are the same.</p>}
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={multi} onChange={(e) => setMulti(e.target.checked)} /> Allow more than one answer
        </label>
        <p className="text-[11px] text-slate-500">Everyone in the chat can vote and see who voted for what.</p>
      </div>
    </Popup>
  );
};

export const LocationComposer: React.FC<{ onClose: () => void; onSend: (r: Rich) => void }> = ({ onClose, onSend }) => {
  const [fix, setFix] = useState<{ latitude: number; longitude: number; accuracy?: number } | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(true);
  const run = useRef(0);
  const locate = () => {
    const my = ++run.current;
    setBusy(true);
    setErr('');
    getCurrentCoords(true)
      .then((f) => my === run.current && setFix(f))
      .catch((e) => my === run.current && setErr(String(e?.message || 'Could not get your location.').replace('for Check In/Out', 'to share your location')))
      .finally(() => my === run.current && setBusy(false));
  };
  useEffect(locate, []);
  return (
    <Popup title="Share location" icon={<MapPin className="w-4 h-4" />} size="md" onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={ghostBtn} onClick={onClose}>Cancel</button>
          <button type="button" className={primaryBtn} disabled={!fix} data-testid="location-send"
            onClick={() => { if (!fix) return; onSend({ messageType: 'location', label: '📍 Location', body: { location: { lat: fix.latitude, lng: fix.longitude, accuracy: fix.accuracy ?? null } } }); onClose(); }}>
            Send location
          </button>
        </div>
      }>
      <div className="space-y-3 text-left">
        {busy && <div className="flex items-center gap-2 text-sm text-slate-600"><Loader2 className="w-4 h-4 animate-spin" /> Finding where you are…</div>}
        {err && (
          <div className="text-sm text-rose-700" role="alert">
            {err} <button type="button" className="underline font-medium" onClick={locate}>Try again</button>
          </div>
        )}
        {fix && (
          <>
            <StaticMap lat={fix.latitude} lng={fix.longitude} className="w-full h-40 rounded-2xl overflow-hidden" />
            <div className="text-xs text-slate-600" data-testid="location-fix">
              {fix.latitude.toFixed(5)}, {fix.longitude.toFixed(5)}{fix.accuracy != null ? ` · ±${Math.round(fix.accuracy)} m` : ''}
              <button type="button" className="ml-2 underline" onClick={locate}>Refresh</button>
            </div>
          </>
        )}
        <p className="text-[11px] text-slate-500">This sends where you are right now, once. It does not follow you.</p>
      </div>
    </Popup>
  );
};

export const ContactComposer: React.FC<{ directory: ChatDirectoryUser[]; meId: number; onClose: () => void; onSend: (r: Rich) => void }> = ({ directory, meId, onClose, onSend }) => {
  const [pick, setPick] = useState('');
  const people = directory.filter((d) => d.id !== meId);
  const chosen = people.find((p) => String(p.id) === pick);
  return (
    <Popup title="Share contact" icon={<UserRound className="w-4 h-4" />} size="md" onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={ghostBtn} onClick={onClose}>Cancel</button>
          <button type="button" className={primaryBtn} disabled={!chosen} data-testid="contact-send"
            onClick={() => { if (!chosen) return; onSend({ messageType: 'contact', label: `👤 ${chosen.name}`, body: { contactUserId: chosen.id } }); onClose(); }}>
            Send contact
          </button>
        </div>
      }>
      <div className="space-y-2 text-left">
        <label className={labelCls} htmlFor="contact-pick">Colleague</label>
        <SearchSelect id="contact-pick" value={pick} onChange={(e) => setPick(e.target.value)} className={inputCls} aria-label="Colleague">
          <option value="">— Select colleague —</option>
          {people.map((p) => (
            <option key={p.id} value={String(p.id)}>
              {[p.name, p.employee_code, p.designation, p.department].filter(Boolean).join(' · ')}
            </option>
          ))}
        </SearchSelect>
        <p className="text-[11px] text-slate-500">Sends their name, designation, department, phone and email from the employee record.</p>
      </div>
    </Popup>
  );
};

// ---- what is in the chat ------------------------------------------------------
// A small map made of the free OpenStreetMap tiles around a point (at most
// four pictures), with a pin in the middle. No map library, nothing to move.
const TILE = 256;
const Z = 16;
export const StaticMap: React.FC<{ lat: number; lng: number; className?: string }> = ({ lat, lng, className = '' }) => {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 240, h: 120 });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setSize({ w: el.clientWidth || 240, h: el.clientHeight || 120 });
    read();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(read) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);
  const n = 2 ** Z;
  const px = ((lng + 180) / 360) * n * TILE;
  const rad = (lat * Math.PI) / 180;
  const py = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n * TILE;
  const left = px - size.w / 2;
  const top = py - size.h / 2;
  const tiles: { x: number; y: number }[] = [];
  for (let x = Math.floor(left / TILE); x <= Math.floor((left + size.w) / TILE); x++)
    for (let y = Math.floor(top / TILE); y <= Math.floor((top + size.h) / TILE); y++) tiles.push({ x, y });
  return (
    <div ref={box} className={`relative bg-slate-200 ${className}`} data-testid="static-map">
      {tiles.map((t) => (
        <img key={`${t.x}/${t.y}`} alt="" loading="lazy" draggable={false} src={`https://tile.openstreetmap.org/${Z}/${((t.x % n) + n) % n}/${t.y}.png`}
          style={{ position: 'absolute', left: t.x * TILE - left, top: t.y * TILE - top, width: TILE, height: TILE, maxWidth: 'none' }} />
      ))}
      <MapPin className="absolute w-6 h-6 text-rose-600 fill-rose-200" style={{ left: size.w / 2 - 12, top: size.h / 2 - 22 }} />
    </div>
  );
};

const parse = <T,>(s: string | null | undefined): T | null => {
  try {
    return s ? (JSON.parse(s) as T) : null;
  } catch {
    return null;
  }
};

export const LocationCard: React.FC<{ msg: ChatMessage }> = ({ msg }) => {
  const p = parse<{ lat: number; lng: number; accuracy?: number | null }>(msg.payload);
  if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) return <span className="text-slate-500">📍 Location</span>;
  return (
    <a href={`https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lng}#map=17/${p.lat}/${p.lng}`} target="_blank" rel="noopener noreferrer" data-testid="chat-location" onClick={(e) => e.stopPropagation()}
      className="block w-60 max-w-full rounded-xl overflow-hidden bg-black/[0.05] border border-black/5 no-underline">
      <StaticMap lat={p.lat} lng={p.lng} className="w-full h-28" />
      <span className="block px-2.5 py-1.5">
        <span className="block text-[13px] font-semibold text-slate-800">Location</span>
        <span className="block text-[11px] text-slate-500">{p.lat.toFixed(5)}, {p.lng.toFixed(5)}{p.accuracy != null ? ` · ±${p.accuracy} m` : ''}</span>
        <span className="block text-[11px] text-sky-700 underline">Open map</span>
      </span>
    </a>
  );
};

export const ContactCard: React.FC<{ msg: ChatMessage; token: string; meId: number; onMessage: (userId: number) => void }> = ({ msg, token, meId, onMessage }) => {
  const c = parse<{ userId: number; name: string; designation?: string; department?: string; phone?: string; email?: string }>(msg.payload);
  if (!c) return <span className="text-slate-500">👤 Contact</span>;
  const sub = [c.designation, c.department].filter(Boolean).join(' · ');
  return (
    <div className="w-60 max-w-full rounded-xl bg-black/[0.05] border border-black/5 p-2.5" data-testid="chat-contact">
      <div className="flex items-center gap-2.5">
        <UserAvatar userId={c.userId} name={c.name} token={token} className="w-10 h-10 text-sm shrink-0" />
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-slate-800 truncate">{c.name}</div>
          {sub && <div className="text-[11px] text-slate-500 truncate">{sub}</div>}
        </div>
      </div>
      <div className="mt-2 space-y-1 text-[12px]">
        {c.phone && (
          <a href={`tel:${c.phone.replace(/[^\d+]/g, '')}`} className="flex items-center gap-1.5 text-slate-700 no-underline" onClick={(e) => e.stopPropagation()}>
            <Phone className="w-3.5 h-3.5 text-slate-400" /> {c.phone}
          </a>
        )}
        {c.email && (
          <a href={`mailto:${c.email}`} className="flex items-center gap-1.5 text-slate-700 no-underline break-all" onClick={(e) => e.stopPropagation()}>
            <Mail className="w-3.5 h-3.5 text-slate-400" /> {c.email}
          </a>
        )}
      </div>
      {c.userId !== meId && (
        <button type="button" onClick={() => onMessage(c.userId)} className="mt-2 w-full inline-flex items-center justify-center gap-1.5 rounded-full bg-white/70 border border-white py-1.5 text-xs font-semibold text-slate-700">
          <MessageSquare className="w-3.5 h-3.5" /> Message
        </button>
      )}
    </div>
  );
};

export const PollBubble: React.FC<{
  msg: ChatMessage;
  token: string;
  meId: number;
  canClose: boolean;
  onChanged: (poll: ChatPoll) => void;
}> = ({ msg, token, meId, canClose, onChanged }) => {
  const poll = msg.poll;
  const [busy, setBusy] = useState(false);
  const [voters, setVoters] = useState<{ option_id: number; user_id: number; name: string }[] | null>(null);
  const [err, setErr] = useState('');
  if (!poll) return <span className="text-slate-500">📊 {msg.content}</span>;
  const call = async (path: string, body?: unknown) => {
    setBusy(true);
    setErr('');
    try {
      const res = await fetch(apiUrl(path), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body || {}) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'Could not do that');
      onChanged(d as ChatPoll);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const toggle = (id: number) => {
    if (poll.closed || busy) return;
    const mine = poll.options.filter((o) => o.mine).map((o) => o.id);
    const next = poll.multi ? (mine.includes(id) ? mine.filter((x) => x !== id) : [...mine, id]) : mine.includes(id) ? [] : [id];
    void call(`/api/chat/polls/${msg.id}/vote`, { optionIds: next });
  };
  const top = Math.max(1, ...poll.options.map((o) => o.votes));
  return (
    <div className="w-64 max-w-full" data-testid="chat-poll">
      <div className="flex items-start gap-1.5 font-semibold text-slate-800 mb-0.5"><BarChart3 className="w-4 h-4 mt-0.5 shrink-0 text-slate-500" /> <span className="break-words min-w-0">{msg.content}</span></div>
      <div className="text-[11px] text-slate-500 mb-1.5">{poll.closed ? 'Poll closed' : poll.multi ? 'Select one or more' : 'Select one'}</div>
      <div className="space-y-1.5">
        {poll.options.map((o) => (
          <button key={o.id} type="button" disabled={poll.closed || busy} onClick={() => toggle(o.id)} data-testid="poll-option" aria-pressed={o.mine}
            className="relative w-full text-left rounded-lg overflow-hidden border border-black/10 bg-white/60 px-2 py-1.5 disabled:cursor-default">
            <span className="absolute inset-y-0 left-0 bg-[rgba(var(--g-accent-rgb,127,0,255),0.18)] transition-[width]" style={{ width: `${Math.round((o.votes / top) * 100)}%` }} />
            <span className="relative flex items-center gap-2 text-[13px]">
              <span className={`w-4 h-4 shrink-0 ${poll.multi ? 'rounded' : 'rounded-full'} border flex items-center justify-center ${o.mine ? 'bg-[rgb(var(--g-accent-rgb,127,0,255))] border-transparent text-white' : 'border-slate-400'}`}>
                {o.mine && <Check className="w-3 h-3" />}
              </span>
              <span className="flex-1 min-w-0 break-words">{o.text}</span>
              <span className="tabular-nums text-xs text-slate-600" data-testid="poll-count">{o.votes}</span>
            </span>
          </button>
        ))}
      </div>
      {err && <div className="text-[11px] text-rose-600 mt-1">{err}</div>}
      <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
        <span>{poll.voters} {poll.voters === 1 ? 'vote' : 'votes'}</span>
        <span className="flex items-center gap-3">
          {poll.voters > 0 && (
            <button type="button" className="underline" onClick={async () => {
              const res = await fetch(apiUrl(`/api/chat/polls/${msg.id}/voters`), { headers: { Authorization: `Bearer ${token}` } });
              setVoters(res.ok ? await res.json() : []);
            }}>View votes</button>
          )}
          {canClose && !poll.closed && <button type="button" className="underline text-rose-600" onClick={() => void call(`/api/chat/polls/${msg.id}/close`)}>Close poll</button>}
        </span>
      </div>
      {voters && (
        <Popup title="Votes" icon={<BarChart3 className="w-4 h-4" />} size="md" onClose={() => setVoters(null)}>
          <div className="space-y-3 text-left" data-testid="poll-voters">
            <div className="text-sm font-semibold text-slate-800">{msg.content}</div>
            {poll.options.map((o) => (
              <div key={o.id} className="liquid-glass-inset rounded-[18px] px-3 py-2">
                <div className="flex items-center justify-between text-sm font-medium text-slate-800"><span>{o.text}</span><span className="text-xs text-slate-500">{o.votes}</span></div>
                <div className="text-xs text-slate-600 mt-0.5">{voters.filter((v) => v.option_id === o.id).map((v) => (v.user_id === meId ? 'You' : v.name)).join(', ') || '—'}</div>
              </div>
            ))}
          </div>
        </Popup>
      )}
    </div>
  );
};


// ---- scheduled messages -------------------------------------------------------
export interface Scheduled { id: number; room_id: number; content: string; send_at: string; status: 'pending' | 'sending' | 'failed'; error: string | null; room_name: string }

/** The account's waiting scheduled messages (and a refresh), live. */
export function useScheduled(token: string, enabled: boolean, socket: { on: (e: string, f: () => void) => void; off: (e: string, f: () => void) => void } | null): [Scheduled[], () => void] {
  const [items, setItems] = useState<Scheduled[]>([]);
  const load = React.useCallback(async () => {
    if (!enabled) return;
    try {
      const res = await fetch(apiUrl('/api/chat/scheduled'), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setItems(await res.json());
    } catch {
      // offline — keeps what it had
    }
  }, [token, enabled]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    if (!socket) return;
    socket.on('scheduled_changed', load);
    return () => socket.off('scheduled_changed', load);
  }, [socket, load]);
  return [items, load];
}

const pad = (n: number) => String(n).padStart(2, '0');
const localValue = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export const ScheduleComposer: React.FC<{
  token: string;
  roomId: number;
  roomName: string;
  initialText: string;
  items: Scheduled[];
  onReload: () => void;
  onScheduled: () => void;
  onClose: () => void;
}> = ({ token, roomId, roomName, initialText, items, onReload, onScheduled, onClose }) => {
  const tomorrow9 = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d; };
  const [text, setText] = useState(initialText);
  const [at, setAt] = useState(localValue(tomorrow9()));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const call = async (path: string, method: string, body?: unknown) => {
    const res = await fetch(apiUrl(path), { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || 'Something went wrong');
    return d;
  };
  const submit = async () => {
    setBusy(true);
    setErr('');
    try {
      await call(`/api/chat/rooms/${roomId}/scheduled`, 'POST', { content: text.trim(), sendAt: new Date(at).toISOString() });
      setText('');
      onScheduled();
      onReload();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const act = async (id: number, path: string, method: string) => {
    setErr('');
    try {
      await call(path, method);
    } catch (e: any) {
      setErr(e.message);
    }
    onReload();
  };
  const soon = () => { const d = new Date(Date.now() + 3600 * 1000); d.setSeconds(0, 0); return d; };
  return (
    <Popup title="Schedule message" icon={<CalendarClock className="w-4 h-4" />} size="md" onClose={onClose}
      footer={<div className="flex justify-end gap-2"><button type="button" className={ghostBtn} onClick={onClose}>Close</button><button type="button" className={primaryBtn} disabled={busy || !text.trim() || !at} onClick={() => void submit()} data-testid="schedule-send">Schedule</button></div>}>
      <div className="space-y-3 text-left" data-testid="schedule-composer">
        <div className="text-xs text-slate-500">To <span className="font-semibold text-slate-700">{roomName}</span></div>
        <div>
          <label className={labelCls} htmlFor="sched-text">Message</label>
          <textarea id="sched-text" value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={4000} className={inputCls} placeholder="Write the message" />
        </div>
        <div>
          <label className={labelCls} htmlFor="sched-at">Send at</label>
          <input id="sched-at" type="datetime-local" value={at} min={localValue(new Date(Date.now() + 60000))} onChange={(e) => setAt(e.target.value)} className={inputCls} />
          <div className="mt-1.5 flex gap-2">
            <button type="button" className="px-3 py-1 rounded-full bg-white/70 border border-white text-xs text-slate-700" onClick={() => setAt(localValue(soon()))}>In 1 hour</button>
            <button type="button" className="px-3 py-1 rounded-full bg-white/70 border border-white text-xs text-slate-700" onClick={() => setAt(localValue(tomorrow9()))}>Tomorrow 9:00</button>
          </div>
        </div>
        {err && <div className="text-xs text-rose-700" role="alert">{err}</div>}
        <div>
          <div className="text-xs font-semibold uppercase text-slate-500 mb-1">Waiting to be sent ({items.length})</div>
          {items.length === 0 && <div className="text-xs text-slate-400">Nothing scheduled.</div>}
          <div className="space-y-2">
            {items.map((it) => (
              <div key={it.id} className="liquid-glass-inset rounded-[18px] px-3 py-2" data-testid="scheduled-row">
                <div className="flex items-center justify-between gap-2 text-xs text-slate-500"><span className="font-semibold text-slate-700 truncate">{it.room_name}</span><span className="shrink-0">{when(it.send_at)}</span></div>
                <div className="text-sm text-slate-800 break-words line-clamp-3">{it.content}</div>
                {it.status === 'failed' && <div className="text-xs text-rose-700 mt-0.5">Not sent: {it.error || 'could not send'}</div>}
                <div className="mt-1 flex gap-3 text-xs">
                  {it.status === 'pending' && <button type="button" className="underline text-sky-700" onClick={() => void act(it.id, `/api/chat/scheduled/${it.id}/send-now`, 'POST')}>Send now</button>}
                  {it.status !== 'sending' && <button type="button" className="underline text-rose-600" onClick={() => void act(it.id, `/api/chat/scheduled/${it.id}`, 'DELETE')}>{it.status === 'failed' ? 'Delete' : 'Cancel'}</button>}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Popup>
  );
};
