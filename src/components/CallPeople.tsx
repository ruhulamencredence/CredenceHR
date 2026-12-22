/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// A call with more than two people (CallLayer.tsx): the tiles, and the
// "Add people" list (Module Access -> Calls: add people).

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, MicOff, Search, SwitchCamera, X } from 'lucide-react';
import { UserAvatar } from './UserAvatar';
import { apiUrl } from '../lib/api';

export interface PartyPerson {
  id: number;
  name: string;
  state: 'in' | 'ringing' | 'none';
  away: boolean;
  declined: boolean;
}
// What the server tells everyone in the call (CallRoutes.ts partyFor).
export interface Party {
  callId: string;
  you: number;
  // The two who started, while both are still in (they talk over their first connection).
  pair: [number, number] | null;
  max: number;
  people: PartyPerson[];
}
export interface CallTile extends PartyPerson {
  stream: MediaStream | null;
  video: boolean;
  sharing: boolean;
  link: 'connecting' | 'up' | 'lost';
}

export const firstName = (name: string) => name.trim().split(/\s+/)[0] || '';

const StreamVideo: React.FC<{ stream: MediaStream; className: string; style?: React.CSSProperties }> = ({ stream, className, style }) => {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  // Sound comes from CallAudio, which stays put while the tiles move around.
  return <video ref={ref} autoPlay playsInline muted className={className} style={style} />;
};
export const CallAudio: React.FC<{ stream: MediaStream }> = ({ stream }) => {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  return <audio ref={ref} autoPlay playsInline />;
};

const pill = 'absolute left-2 bottom-2 max-w-[calc(100%-16px)] truncate rounded-full bg-[#17120f]/80 px-2.5 py-0.5 text-[13px]';

const Tile: React.FC<{ t: CallTile; token: string; cls: string; clearOfSelf: boolean; canAdd: boolean; raised: boolean; small?: boolean; onRing: (id: number) => void; onDrop: (id: number) => void }> = ({ t, token, cls, clearOfSelf, canAdd, raised, small, onRing, onDrop }) => {
  const showing = t.state === 'in' && t.video && !!t.stream;
  return (
    <div data-testid="call-tile" data-user={t.id} data-state={t.state} className={`relative overflow-hidden min-h-0 min-w-0 ${cls} ${t.state === 'in' ? 'bg-[#2b211b]' : 'bg-gradient-to-b from-violet-950 to-slate-900'}`}>
      {showing ? (
        <StreamVideo stream={t.stream!} className={`absolute inset-0 w-full h-full ${t.sharing ? 'object-contain bg-black' : 'object-cover'}`} />
      ) : (
        <div className={`absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-center px-2 ${clearOfSelf ? 'pr-[104px] pb-[92px] sm:pr-[140px]' : ''}`}>
          {/* A small tile has no room for the picture and the two buttons. */}
          {!(small && t.state === 'none') && <UserAvatar userId={t.id} name={t.name} token={token} className={`w-[72px] h-[72px] text-2xl border border-white/20 shrink-0 ${t.state === 'ringing' ? 'animate-pulse motion-reduce:animate-none' : ''}`} color="rgba(255,255,255,0.1)" />}
          {t.state !== 'in' && <div className="text-base font-semibold truncate max-w-full">{firstName(t.name)}</div>}
          {t.state === 'ringing' && <div className="text-sm text-white/85">Ringing…</div>}
          {t.state === 'none' && (
            <>
              <div className="text-sm text-white/85">{t.declined ? 'Declined' : 'No answer'}</div>
              {canAdd && (
                <div className={`flex justify-center pointer-events-auto ${small ? 'gap-1.5' : 'flex-wrap gap-2'}`}>
                  <button type="button" onClick={() => onRing(t.id)} className={`${small ? 'h-8 px-2.5 text-xs' : 'h-9 px-3.5 text-[13px]'} whitespace-nowrap rounded-full bg-white text-[#17120f] font-semibold active:scale-95`}>
                    Ring again
                  </button>
                  <button type="button" onClick={() => onDrop(t.id)} aria-label={`Remove ${t.name}`} className={`${small ? 'h-8 px-2.5 text-xs' : 'h-9 px-3.5 text-[13px]'} rounded-full bg-white/20 font-semibold active:scale-95`}>
                    Remove
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
      {t.state === 'in' && (
        <span className={pill} style={raised ? { bottom: 108 } : undefined}>
          {firstName(t.name)}
          {t.away || t.link === 'lost' ? ' · reconnecting…' : t.link === 'connecting' ? ' · connecting…' : ''}
        </span>
      )}
    </div>
  );
};

// Two others: one above the other (beside each other on a wide screen), your own
// picture floating. Three or more: equal tiles, yours among them.
export const CallTiles: React.FC<{
  token: string;
  tiles: CallTile[];
  me: { id: number; name: string; stream: MediaStream | null; video: boolean; mirror: boolean; muted: boolean; canFlip: boolean; switching: boolean };
  // The camera picture in use (a new one needs a fresh <video>).
  meKey: string;
  controls: boolean;
  selfFloats: boolean;
  canAdd: boolean;
  onRing: (id: number) => void;
  onDrop: (id: number) => void;
  onFlip: () => void;
}> = ({ token, tiles, me, meKey, controls, selfFloats, canAdd, onRing, onDrop, onFlip }) => {
  const act = { token, canAdd, onRing, onDrop };
  if (tiles.length <= 2) {
    return (
      <div className={`absolute inset-0 grid gap-[3px] pointer-events-none ${tiles.length === 2 ? 'grid-rows-2 sm:grid-rows-1 sm:grid-cols-2' : ''}`} data-testid="call-tiles">
        {tiles.map((t, i) => (
          <Tile key={t.id} t={t} cls="" clearOfSelf={selfFloats && i === tiles.length - 1} raised={controls && i === tiles.length - 1} {...act} />
        ))}
      </div>
    );
  }
  const all = tiles.length + 1;
  // A shared screen goes first, over the whole width; the rest fill the rows below it.
  const inOrder = [...tiles.filter((t) => t.sharing), ...tiles.filter((t) => !t.sharing)];
  const shares = tiles.filter((t) => t.sharing).length;
  const odd = (all - shares) % 2 === 1;
  return (
    <div
      className={`absolute inset-x-0 grid gap-[7px] px-2 auto-rows-fr pointer-events-none grid-cols-2 ${all > 4 ? 'sm:grid-cols-3' : ''} ${all > 6 ? 'lg:grid-cols-4' : ''}`}
      style={{ top: 'calc(var(--native-safe-area-inset-top, env(safe-area-inset-top, 0px)) + 76px)', bottom: 'calc(var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + 102px)' }}
      data-testid="call-tiles"
    >
      {inOrder.map((t, i) => (
        <Tile key={t.id} t={t} cls={`rounded-[18px] ${t.sharing ? 'col-span-full row-span-2' : odd && i === shares ? `col-span-2 ${all > 4 ? 'sm:col-span-1' : ''}` : ''}`} clearOfSelf={false} raised={false} small={all > 4} {...act} />
      ))}
      <div className="relative overflow-hidden rounded-[18px] bg-[#2b211b] min-h-0 min-w-0 flex items-center justify-center" data-testid="call-tile-you">
        {me.video && me.stream ? (
          <StreamVideo key={meKey} stream={me.stream} className="absolute inset-0 w-full h-full object-cover" style={me.mirror ? { transform: 'scaleX(-1)' } : undefined} />
        ) : (
          <UserAvatar userId={me.id} name={me.name} token={token} className="w-[72px] h-[72px] text-2xl border border-white/20" color="rgba(255,255,255,0.1)" />
        )}
        <span className={`${pill} flex items-center gap-1`}>
          You {me.muted && <MicOff className="w-3 h-3" aria-label="Muted" />}
        </span>
        {me.canFlip && (
          <button type="button" onClick={onFlip} disabled={me.switching} aria-label="Flip camera" title="Flip camera" className="absolute top-2 right-2 w-11 h-11 rounded-full bg-[#17120f]/80 flex items-center justify-center pointer-events-auto">
            <SwitchCamera className={`w-5 h-5 ${me.switching ? 'animate-spin' : ''}`} />
          </button>
        )}
      </div>
    </div>
  );
};

// ---- Add people -------------------------------------------------------------------
interface Choice {
  id: number;
  name: string;
  info: string;
  unavailable: string | null;
}
const SHOWN = 60;

export const AddPeopleSheet: React.FC<{ token: string; inCall: number[]; room: number; max: number; onAdd: (ids: number[]) => Promise<string>; onClose: () => void }> = ({ token, inCall, room, max, onAdd, onClose }) => {
  const [list, setList] = useState<Choice[] | null>(null);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const load = async () => {
    setError('');
    try {
      const r = await fetch(apiUrl('/api/calls/people'), { headers: { Authorization: `Bearer ${token}` } });
      const d = await r.json().catch(() => null);
      if (!r.ok || !Array.isArray(d)) throw new Error(d?.error || "Couldn't load the list.");
      setList(d);
    } catch (e: any) {
      setError(e instanceof TypeError ? "Couldn't load the list — check the internet." : e.message);
    }
  };
  useEffect(() => {
    void load();
    // On a computer you can type at once; on a phone the keyboard would cover the list.
    if (window.matchMedia?.('(hover: hover)').matches) input.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const found = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const all = (list || []).filter((p) => !inCall.includes(p.id) && words.every((w) => `${p.name} ${p.info}`.toLowerCase().includes(w)));
    // Those who can be added first (the sort keeps the names in order).
    return all.sort((a, b) => Number(!!a.unavailable) - Number(!!b.unavailable));
  }, [list, q, inCall]);
  const full = picked.length >= room;
  const add = async () => {
    setBusy(true);
    setError('');
    const problem = await onAdd(picked);
    if (!problem) return onClose();
    setError(problem);
    setBusy(false);
    void load();
  };
  return (
    <div className="absolute inset-0 z-40 flex items-end sm:items-center justify-center p-2 sm:p-4 liquid-glass-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()} style={{ paddingTop: 'calc(var(--native-safe-area-inset-top, env(safe-area-inset-top, 0px)) + 12px)', paddingBottom: 'calc(var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + 10px)' }}>
      <div className="w-full max-w-md h-[640px] max-h-full" role="dialog" aria-label="Add people">
        {/* More solid than the usual glass: a moving, often dark video is behind it. */}
        <div className="liquid-glass liquid-glass-in rounded-[32px] h-full p-4 flex flex-col gap-2.5 text-slate-900" style={{ background: 'linear-gradient(160deg, rgba(255,255,255,0.95), rgba(255,255,255,0.88) 55%, rgba(255,255,255,0.93))' }}>
          <div className="flex items-center justify-between pl-1.5">
            <h2 className="text-xl font-bold">Add people</h2>
            <button type="button" onClick={onClose} aria-label="Close" className="liquid-glass-chip w-11 h-11 rounded-full flex items-center justify-center">
              <X className="w-5 h-5" />
            </button>
          </div>
          <label className="liquid-glass-inset rounded-full h-12 px-4 flex items-center gap-2.5 text-slate-600">
            <Search className="w-5 h-5 shrink-0" />
            <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" aria-label="Search people" placeholder="Name, ID, department" className="flex-1 min-w-0 bg-transparent outline-none text-base text-slate-900 placeholder:text-slate-500" />
          </label>
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain -mx-1 px-1">
            {found.slice(0, SHOWN).map((p) => {
              const on = picked.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={on}
                  disabled={!!p.unavailable || (!on && full)}
                  onClick={() => setPicked(on ? picked.filter((x) => x !== p.id) : [...picked, p.id])}
                  className="w-full min-h-[60px] px-1.5 py-1.5 flex items-center gap-3 rounded-2xl text-left hover:bg-white/50 disabled:hover:bg-transparent"
                >
                  <UserAvatar userId={p.id} name={p.name} token={token} className={`w-11 h-11 text-sm shrink-0 ${p.unavailable ? 'opacity-50' : ''}`} />
                  <span className="flex-1 min-w-0">
                    <span className={`block text-[15px] font-semibold leading-tight truncate ${p.unavailable ? 'text-slate-500' : ''}`}>{p.name}</span>
                    {p.info && <span className="block text-xs text-slate-600 truncate">{p.info}</span>}
                    {p.unavailable && <span className="block text-xs text-rose-700">{p.unavailable}</span>}
                  </span>
                  {!p.unavailable && (
                    <span className={`w-6 h-6 rounded-full border-2 flex items-center justify-center shrink-0 ${on ? 'bg-[var(--g-accent,#7f00ff)] border-transparent text-white' : `border-slate-400 ${full ? 'opacity-40' : ''}`}`}>{on && <Check className="w-4 h-4" strokeWidth={3} />}</span>
                  )}
                </button>
              );
            })}
            {found.length > SHOWN && <div className="py-3 text-center text-sm text-slate-600">Type a name to find more people</div>}
            {list && !found.length && <div className="py-10 text-center text-slate-600">No one found</div>}
            {!list && !error && <div className="py-10 text-center text-slate-600">Loading…</div>}
            {!list && error && (
              <button type="button" onClick={() => void load()} className="w-full py-6 text-center font-semibold underline">
                Try again
              </button>
            )}
          </div>
          {error && (
            <div role="alert" className="text-sm text-rose-700 text-center">
              {error}
            </div>
          )}
          {!error && full && <div className="text-sm text-slate-600 text-center">Up to {max} people can be in a call.</div>}
          <button type="button" disabled={!picked.length || busy} onClick={() => void add()} className="liquid-glass-button rounded-full h-12 font-bold text-base disabled:opacity-50 shrink-0">
            {busy ? 'Adding…' : picked.length ? `Add ${picked.length} ${picked.length > 1 ? 'people' : 'person'}` : 'Add'}
          </button>
        </div>
      </div>
    </div>
  );
};
