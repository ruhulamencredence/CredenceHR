/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat -> Calls (only accounts with Calls; the server checks it too): the recent calls — who, when, how long,
// missed ones in red — with All / Missed on top, and "New call", the people who can be called.
// Server: CallRoutes.ts GET /api/calls/history and /api/calls/contacts; the rows are built in lib/callHistory.ts.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownLeft, ArrowLeft, ArrowUpRight, Loader2, Phone, Plus, Search, Users, Video } from 'lucide-react';
import type { ChatRoom } from '../../types';
import { apiUrl } from '../../lib/api';
import { isOnline } from '../../lib/chatLive';
import { buildCallRows, type CallHistoryLine, type CallKind } from '../../lib/callHistory';
import { useBackButtonClose } from '../../lib/useBackButtonClose';
import { UserAvatar } from '../UserAvatar';
import { GroupAvatar } from './GroupInfo';
import { OnlineDot } from './LiveBits';
import { avatarColor, dayKey, dayLabel, timeOnly } from './ChatMessageParts';

/** The "new call" sign: a phone with a small plus. */
export const PhonePlus: React.FC<{ className?: string }> = ({ className = 'w-6 h-6' }) => (
  <span className={`relative inline-block ${className}`}>
    <Phone className="absolute left-0 bottom-0 w-[88%] h-[88%]" />
    <Plus className="absolute -right-[12%] -top-[12%] w-[58%] h-[58%]" strokeWidth={3} />
  </span>
);

interface CallRoom {
  id: number;
  type: ChatRoom['type'];
  title: string | null;
  has_avatar: boolean;
  avatar_version: number;
  other_id: number | null;
  other_name: string | null;
}
interface History {
  lines: CallHistoryLine[];
  rooms: Record<number, CallRoom>;
  next: number | null;
}
// Kept while the page is open, so coming back to Calls shows the list at once.
let kept: { meId: number; data: History } | null = null;

const byId = (rooms: CallRoom[]) => Object.fromEntries(rooms.map((r) => [r.id, { ...r, has_avatar: !!Number(r.has_avatar) }]));

const CallButtons: React.FC<{ name: string; disabled?: boolean; onCall: (kind: CallKind) => void }> = ({ name, disabled, onCall }) => (
  <>
    {(['audio', 'video'] as const).map((k) => (
      <button
        key={k}
        type="button"
        disabled={disabled}
        onClick={() => onCall(k)}
        className="p-2.5 rounded-full text-violet-600 bg-violet-50 active:bg-violet-100 disabled:opacity-40 shrink-0"
        aria-label={k === 'audio' ? `Audio call ${name}` : `Video call ${name}`}
      >
        {k === 'audio' ? <Phone className="w-4 h-4" /> : <Video className="w-4 h-4" />}
      </button>
    ))}
  </>
);

export const CallsList: React.FC<{
  token: string;
  meId: number;
  search: string;
  activeRoomId: number | null;
  // Missed calls not seen yet (the same number as on the Calls button).
  unseenMissed: number;
  // Changes when a call has just left its line in a chat: the list is asked for again.
  reloadKey: string;
  onOpen: (roomId: number) => void;
  onCall: (room: CallRoom, kind: CallKind) => void;
}> = ({ token, meId, search, activeRoomId, unseenMissed, reloadKey, onOpen, onCall }) => {
  const [data, setData] = useState<History | null>(kept?.meId === meId ? kept.data : null);
  const [error, setError] = useState('');
  const [missedOnly, setMissedOnly] = useState(false);
  const [more, setMore] = useState(false);
  const asked = useRef(0);

  const get = useCallback(
    async (before?: number) => {
      const res = await fetch(apiUrl(`/api/calls/history${before ? `?before=${before}` : ''}`), { headers: { Authorization: `Bearer ${token}` } });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || 'Could not load the calls.');
      return body as { lines: CallHistoryLine[]; rooms: CallRoom[]; next: number | null };
    },
    [token]
  );
  const load = useCallback(async () => {
    const n = ++asked.current;
    try {
      const b = await get();
      if (n !== asked.current) return;
      const next: History = { lines: b.lines, rooms: byId(b.rooms), next: b.next };
      kept = { meId, data: next };
      setData(next);
      setError('');
    } catch (e: any) {
      if (n === asked.current) setError(e?.message || 'Could not load the calls.');
    }
  }, [get, meId]);
  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const older = async () => {
    if (!data?.next || more) return;
    setMore(true);
    const n = asked.current;
    try {
      const b = await get(data.next);
      // The list was asked for afresh meanwhile: these no longer follow it.
      if (n === asked.current) setData({ lines: [...data.lines, ...b.lines], rooms: { ...data.rooms, ...byId(b.rooms) }, next: b.next });
      setError('');
    } catch (e: any) {
      setError(e?.message || 'Could not load the calls.');
    }
    setMore(false);
  };

  const nameOf = (r: CallRoom | undefined) => (!r ? 'Unknown' : r.type === 'direct' ? r.other_name || 'Unknown' : r.title || 'Group');
  const q = search.trim().toLowerCase();
  const rows = useMemo(() => {
    if (!data) return [];
    const lines = q ? data.lines.filter((l) => nameOf(data.rooms[l.room_id]).toLowerCase().includes(q)) : data.lines;
    return buildCallRows(lines, meId, dayKey, missedOnly);
  }, [data, q, meId, missedOnly]);

  let day = '';
  return (
    <div data-testid="calls-list">
      <div className="flex gap-2 px-4 pb-2" data-testid="calls-chips">
        {([false, true] as const).map((m) => (
          <button
            key={String(m)}
            type="button"
            aria-pressed={missedOnly === m}
            onClick={() => setMissedOnly(m)}
            className={`px-4 py-1.5 rounded-full text-sm border inline-flex items-center gap-1.5 ${missedOnly === m ? 'chat-chip-on font-medium' : 'border-slate-200 text-slate-600'}`}
          >
            {m ? 'Missed' : 'All'}
            {m && unseenMissed > 0 && <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold leading-[18px] text-center">{unseenMissed > 99 ? '99+' : unseenMissed}</span>}
          </button>
        ))}
      </div>
      {error && (
        <div className="px-4 py-3 text-sm text-rose-600 flex items-center gap-3">
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => void load()} className="font-semibold underline shrink-0">
            Try again
          </button>
        </div>
      )}
      {!data && !error && (
        <div className="p-8 flex justify-center text-slate-400" role="status" aria-label="Loading calls">
          <Loader2 className="w-5 h-5 animate-spin" />
        </div>
      )}
      {data && rows.length === 0 && (
        <div className="p-8 text-center text-sm text-slate-500">{q ? 'No calls with that name.' : missedOnly ? 'No missed calls.' : 'No calls yet. Tap New call to start one.'}</div>
      )}
      {rows.map((r) => {
        const room = data!.rooms[r.roomId];
        const name = nameOf(room);
        const direct = room?.type === 'direct';
        const Way = r.out ? ArrowUpRight : ArrowDownLeft;
        const Kind = r.kind === 'video' ? Video : Phone;
        const newDay = dayKey(r.at) !== day;
        day = dayKey(r.at);
        return (
          <React.Fragment key={r.id}>
            {newDay && <div className="px-4 pt-3 pb-1 text-[13px] font-semibold text-slate-500">{dayLabel(r.at)}</div>}
            <div data-testid="call-row" className={`flex items-center gap-2 px-4 hover:bg-slate-50 ${activeRoomId === r.roomId ? 'bg-blue-50' : ''}`}>
              <button type="button" onClick={() => onOpen(r.roomId)} className="flex-1 min-w-0 flex items-center gap-3 py-2.5 text-left">
                <span className="relative shrink-0">
                  {room && !direct && room.has_avatar ? (
                    <GroupAvatar token={token} room={room} color={avatarColor(name)} className="w-12 h-12" />
                  ) : (
                    <UserAvatar userId={direct ? room?.other_id : null} name={name} token={token} color={avatarColor(name)} className="w-12 h-12 text-base" fallback={direct ? undefined : <Users className="w-5 h-5" />} />
                  )}
                  {direct && <OnlineDot userId={room?.other_id} />}
                </span>
                <span className="flex-1 min-w-0">
                  <span className={`flex text-base leading-[22px] ${r.missed ? 'call-missed' : 'text-slate-900'}`}>
                    <span className="truncate">{name}</span>
                    {r.count > 1 && <span className="shrink-0">&nbsp;({r.count})</span>}
                  </span>
                  <span className="flex items-center gap-1.5 text-sm text-slate-500 whitespace-nowrap">
                    <Way className={`w-4 h-4 shrink-0 ${r.missed ? 'call-missed' : ''}`} role="img" aria-label={r.missed ? 'Missed' : r.out ? 'Outgoing' : 'Incoming'} />
                    <Kind className="w-3.5 h-3.5 shrink-0" role="img" aria-label={r.kind === 'video' ? 'Video call' : 'Audio call'} />
                    <span className="truncate">
                      {timeOnly(r.at)}
                      {(r.missed || r.note) && ` · ${r.missed ? 'Missed' : r.note}`}
                    </span>
                  </span>
                </span>
              </button>
              {room && (!direct || room.other_id) && <CallButtons name={name} onCall={(k) => onCall(room, k)} />}
            </div>
          </React.Fragment>
        );
      })}
      {data?.next && (
        <div className="p-3 flex justify-center">
          <button type="button" onClick={() => void older()} disabled={more} className="px-4 py-2 rounded-full text-sm font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50">
            {more ? 'Loading…' : 'Older calls'}
          </button>
        </div>
      )}
    </div>
  );
};

interface Contact {
  id: number;
  name: string;
  employee_id: string;
  designation: string;
  department: string;
}

export const NewCall: React.FC<{
  token: string;
  onClose: () => void;
  // The call starts (their chat is made first if there is none); an error text when it can't.
  onCall: (person: { id: number; name: string }, kind: CallKind) => Promise<string>;
}> = ({ token, onClose, onCall }) => {
  const [people, setPeople] = useState<Contact[] | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  // The first rows are enough until someone searches; a few hundred photos at once are slow on a phone.
  const [limit, setLimit] = useState(60);
  useBackButtonClose(true, onClose);

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await fetch(apiUrl('/api/calls/contacts'), { headers: { Authorization: `Bearer ${token}` } });
      const body = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(body)) throw new Error(body?.error || 'Could not load the people.');
      setPeople(body);
    } catch (e: any) {
      setError(e?.message || 'Could not load the people.');
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);

  const found = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = (people || []).filter((p) => {
      const hay = `${p.name} ${p.employee_id} ${p.designation} ${p.department}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    return [...list.filter((p) => isOnline(p.id)).map((p) => ({ ...p, on: true })), ...list.filter((p) => !isOnline(p.id)).map((p) => ({ ...p, on: false }))];
  }, [people, q]);
  const call = async (p: Contact, kind: CallKind) => {
    if (busy) return;
    setBusy(true);
    setError('');
    const problem = await onCall({ id: p.id, name: p.name }, kind);
    setBusy(false);
    if (problem) setError(problem);
  };

  return (
    <div className="absolute inset-0 z-30 bg-white solid-pop chat-cover flex flex-col" data-testid="new-call">
      <div className="px-3 pt-4 pb-1 flex items-center gap-2">
        <button type="button" onClick={onClose} aria-label="Back to calls" className="p-2 text-slate-600 hover:bg-slate-100 rounded-full">
          <ArrowLeft className="w-5 h-5" />
        </button>
        <h2 className="font-bold text-slate-900 text-[20px] leading-8">New call</h2>
      </div>
      <div className="px-3 pt-1 pb-2 relative">
        <Search className="w-[18px] h-[18px] text-slate-500 absolute left-7 top-[calc(50%-2px)] -translate-y-1/2 z-[1]" />
        <input
          type="text"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setLimit(60);
          }}
          placeholder="Name, ID, designation, department"
          aria-label="Search people to call"
          className="chat-list-search w-full h-10 pl-11 pr-4 rounded-full text-[15px] focus:outline-none"
        />
      </div>
      {error && (
        <div className="px-4 py-2 text-sm text-rose-600 flex items-center gap-3" role="alert">
          <span className="flex-1">{error}</span>
          {!people && (
            <button type="button" onClick={() => void load()} className="font-semibold underline shrink-0">
              Try again
            </button>
          )}
        </div>
      )}
      <div className="chat-scroll flex-1 overflow-y-auto pb-[calc(1rem+var(--native-safe-area-inset-bottom,env(safe-area-inset-bottom,0px)))]">
        {!people && !error && (
          <div className="p-8 flex justify-center text-slate-400" role="status" aria-label="Loading people">
            <Loader2 className="w-5 h-5 animate-spin" />
          </div>
        )}
        {people && found.length === 0 && <div className="p-8 text-center text-sm text-slate-500">{q ? 'Nobody found.' : 'Nobody else has Calls turned on yet.'}</div>}
        {found.slice(0, limit).map((p, i) => (
          <React.Fragment key={p.id}>
            {(i === 0 || found[i - 1].on !== p.on) && <div className="px-4 pt-3 pb-1 text-[13px] font-semibold text-slate-500">{p.on ? 'Online' : 'Everyone'}</div>}
            <div className="flex items-center gap-2 px-4 py-2.5" data-testid="new-call-person">
              <span className="relative shrink-0 mr-1">
                <UserAvatar userId={p.id} name={p.name} token={token} color={avatarColor(p.name)} className="w-12 h-12 text-base" />
                <OnlineDot userId={p.id} />
              </span>
              <span className="flex-1 min-w-0">
                <span className="block text-base leading-[22px] text-slate-900 truncate">{p.name}</span>
                <span className="block text-sm text-slate-500 truncate">{[p.designation, p.department].filter(Boolean).join(' · ') || p.employee_id}</span>
              </span>
              <CallButtons name={p.name} disabled={busy} onCall={(k) => void call(p, k)} />
            </div>
          </React.Fragment>
        ))}
        {found.length > limit && (
          <div className="p-3 flex justify-center">
            <button type="button" onClick={() => setLimit((n) => n + 100)} className="px-4 py-2 rounded-full text-sm font-medium text-slate-600 hover:bg-slate-100">
              Show more ({found.length - limit})
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
