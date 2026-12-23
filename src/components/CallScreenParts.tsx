/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Pieces of the one-to-one call screen (CallLayer.tsx): the network bars, the
// draggable self view, the floating reactions and the in-call message box.

import React, { useEffect, useRef, useState } from 'react';
import { Send, SwitchCamera } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { useUserPhoto } from './UserAvatar';

// The same six the server passes on (CALL_REACTIONS, CallRoutes.ts).
export const CALL_REACTIONS = ['👍', '❤️', '😂', '😮', '👏', '🙏'];

const SAFE_TOP = 'var(--native-safe-area-inset-top, env(safe-area-inset-top, 0px))';
const SAFE_BOTTOM = 'var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px))';

// ---- the network --------------------------------------------------------------
export type NetLevel = 0 | 1 | 2 | 3; // 0 not measured yet, 1 weak … 3 good
const MEASURE_MS = 2500;

// How well the call's media gets through: round-trip time, and the share of
// packets lost on the way in and (as the other side reports) on the way out.
// "Weak" only after two bad readings in a row, so one hiccup doesn't flash it.
// With several people it is the best of the connections: one person's bad
// network is theirs (their tile says so), all of them bad is ours.
export function useCallNetwork(pcs: () => RTCPeerConnection[], on: boolean): NetLevel {
  const list = useRef(pcs);
  list.current = pcs;
  const [level, setLevel] = useState<NetLevel>(0);
  useEffect(() => {
    if (!on) return setLevel(0);
    let live = true;
    const before = new WeakMap<RTCPeerConnection, { lost: number; got: number }>();
    let bad = 0;
    const read = async (pc: RTCPeerConnection): Promise<NetLevel> => {
      try {
        let rtt = 0;
        let l = 0;
        let g = 0;
        let out = 0;
        (await pc.getStats()).forEach((s: any) => {
          if (s.type === 'candidate-pair' && s.state === 'succeeded' && s.nominated) rtt = Math.max(rtt, Number(s.currentRoundTripTime) || 0);
          if (s.type === 'inbound-rtp') {
            l += Number(s.packetsLost) || 0;
            g += Number(s.packetsReceived) || 0;
          }
          if (s.type === 'remote-inbound-rtp') out = Math.max(out, Number(s.fractionLost) || 0);
        });
        const was = before.get(pc) || { lost: 0, got: 0 };
        const dl = Math.max(0, l - was.lost);
        const dg = Math.max(0, g - was.got);
        before.set(pc, { lost: l, got: g });
        // Too few packets (both muted) say nothing about loss.
        const loss = Math.max(dl + dg >= 20 ? dl / (dl + dg) : 0, out);
        return rtt > 0.6 || loss > 0.08 ? 1 : rtt > 0.3 || loss > 0.03 ? 2 : 3;
      } catch {
        return 0; // an old browser without these numbers: the bars stay grey
      }
    };
    const measure = async () => {
      const now = Math.max(0, ...(await Promise.all(list.current().map(read)))) as NetLevel;
      if (!live || !now) return;
      bad = now === 1 ? bad + 1 : 0;
      setLevel(now === 1 && bad < 2 ? 2 : now);
    };
    const t = setInterval(() => void measure(), MEASURE_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [on]);
  return level;
}

const NET_TEXT = ['Checking the network', 'Weak network', 'Fair network', 'Good network'];
// small: beside the call's time, when the Add people button has the corner.
export const NetworkBars: React.FC<{ level: NetLevel; small?: boolean }> = ({ level, small }) => (
  <div role="img" aria-label={NET_TEXT[level]} title={NET_TEXT[level]} data-testid="call-network" data-level={level} className={small ? 'shrink-0' : 'w-11 h-11 rounded-full bg-[#17120f]/85 flex items-center justify-center shrink-0'}>
    <div className={`flex items-end ${small ? 'gap-[2px] h-3' : 'gap-[3px] h-4'}`}>
      {[40, 70, 100].map((h, i) => (
        <i key={h} className={`w-1 rounded-sm ${i < level ? (level === 1 ? 'bg-amber-400' : 'bg-green-400') : 'bg-white/30'}`} style={{ height: `${h}%` }} />
      ))}
    </div>
  </div>
);

// ---- self view ------------------------------------------------------------------
// Your own picture: a tap makes it bigger (with the camera switch in it),
// dragging puts it in any corner. The <video> stays mounted while the call is
// minimized (hidden), so the picture is there at once when it opens again.
export const SelfView: React.FC<{
  videoRef: React.RefObject<HTMLVideoElement | null>;
  hidden: boolean;
  mirror: boolean;
  cameraOff: boolean;
  big: boolean;
  controls: boolean;
  switching: boolean;
  onTap: () => void;
  onFlip: () => void;
}> = ({ videoRef, hidden, mirror, cameraOff, big, controls, switching, onTap, onFlip }) => {
  const [corner, setCorner] = useState({ left: false, top: false });
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const wide = typeof window !== 'undefined' && window.innerWidth >= 640;
  const w = big ? (wide ? 230 : 156) : wide ? 124 : 88;
  const h = Math.round(w * (wide ? 1.25 : 1.46));
  const settle = () => {
    drag.current = null;
    if (box.current) {
      box.current.style.transform = '';
      box.current.style.transition = '';
    }
  };
  return (
    <div
      ref={box}
      role="button"
      tabIndex={0}
      aria-label={big ? 'Make your picture smaller' : 'Make your picture bigger'}
      aria-pressed={big}
      data-testid="call-self"
      className={`absolute z-20 rounded-2xl overflow-hidden bg-[#2b211b] ring-1 ring-white/30 shadow-xl cursor-pointer touch-none select-none transition-all duration-200 motion-reduce:transition-none ${hidden ? 'hidden' : ''}`}
      style={{
        width: w,
        height: h,
        left: corner.left ? 14 : `calc(100% - ${w + 14}px)`,
        top: corner.top ? `calc(${SAFE_TOP} + ${controls ? 88 : 24}px)` : `calc(100% - ${SAFE_BOTTOM} - ${h + (controls ? 108 : 24)}px)`,
      }}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onTap();
        }
      }}
      onPointerDown={(e) => {
        if ((e.target as Element).closest('button')) return;
        drag.current = { x: e.clientX, y: e.clientY, moved: false };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        if (!d.moved && Math.abs(dx) + Math.abs(dy) < 8) return;
        d.moved = true;
        e.currentTarget.style.transition = 'none';
        e.currentTarget.style.transform = `translate(${dx}px, ${dy}px)`;
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (!d) return;
        // The nearest corner to where its middle was let go.
        const r = e.currentTarget.getBoundingClientRect();
        settle();
        if (!d.moved) return onTap();
        setCorner({ left: r.left + r.width / 2 < window.innerWidth / 2, top: r.top + r.height / 2 < window.innerHeight / 2 });
      }}
      onPointerCancel={settle}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className={`w-full h-full object-cover pointer-events-none ${cameraOff ? 'opacity-0' : ''}`}
        // Mirror only the front camera, like the phone's own camera app.
        style={mirror ? { transform: 'scaleX(-1)' } : undefined}
      />
      {cameraOff && <div className="absolute inset-0 flex items-center justify-center text-xs text-white/85 text-center px-1 pointer-events-none">Camera off</div>}
      {big && !cameraOff && (
        <button type="button" onClick={onFlip} disabled={switching} aria-label="Flip camera" title="Flip camera" className="absolute top-2 right-2 w-11 h-11 rounded-full bg-[#17120f]/80 flex items-center justify-center">
          <SwitchCamera className={`w-5 h-5 ${switching ? 'animate-spin' : ''}`} />
        </button>
      )}
    </div>
  );
};

// ---- reactions --------------------------------------------------------------------
export interface FlyingReaction {
  id: number;
  emoji: string;
  from: string;
}
export const FlyingReactions: React.FC<{ items: FlyingReaction[]; onDone: (id: number) => void }> = ({ items, onDone }) => (
  <div className="absolute inset-0 z-20 pointer-events-none overflow-hidden" aria-live="polite">
    {items.map((r) => (
      <div key={r.id} data-testid="call-reaction" className="call-reaction absolute text-center" style={{ left: `${10 + ((r.id * 17) % 34)}%`, bottom: '26%' }} onAnimationEnd={() => onDone(r.id)}>
        <div className="text-5xl leading-none">{r.emoji}</div>
        <div className="mt-1 inline-block rounded-full bg-[#17120f]/80 px-2 py-0.5 text-[11px] max-w-[120px] truncate">{r.from}</div>
      </div>
    ))}
  </div>
);

// ---- a message from inside the call -------------------------------------------------
// An ordinary chat message to the person on the call (the same route Chat uses).
// The text stays in the box until the server has it.
export const CallMessageBox: React.FC<{ token: string; roomId: number; name: string; onSent: () => void }> = ({ token, roomId, name, onSent }) => {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const content = text.trim();
    if (!content || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch(apiUrl(`/api/chat/rooms/${roomId}/messages`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ content, messageType: 'text' }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || "Couldn't send the message.");
      onSent();
    } catch (err: any) {
      setError(err instanceof TypeError ? "Couldn't send — check the internet." : err.message);
      setBusy(false);
    }
  };
  return (
    <form onSubmit={send} className="rounded-[26px] bg-[#17120f]/95 p-2">
      <div className="flex items-center gap-2">
        <input
          ref={input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={2000}
          autoComplete="off"
          aria-label="Message"
          placeholder={`Message ${name.split(/\s+/)[0] || ''}`}
          className="flex-1 min-w-0 h-11 rounded-full bg-white/10 px-4 text-base text-white placeholder:text-white/65 outline-none focus-visible:ring-2 focus-visible:ring-white/60"
        />
        <button type="submit" disabled={busy || !text.trim()} aria-label="Send" className="w-11 h-11 rounded-full bg-[#F47920] disabled:opacity-50 flex items-center justify-center shrink-0">
          <Send className="w-5 h-5" />
        </button>
      </div>
      {error && <div role="alert" className="px-3 pt-1.5 pb-0.5 text-xs text-amber-300">{error}</div>}
    </form>
  );
};

// Behind an audio call / a ringing call: the other person's photo, blurred and
// darkened so the white text stays readable. No photo: the plain .call-bg.
export const CallBackdrop: React.FC<{ userId?: number | null; token?: string | null }> = ({ userId, token }) => {
  const photo = useUserPhoto(userId, token);
  if (!photo) return null;
  return (
    <div className="absolute inset-0 -z-10 overflow-hidden pointer-events-none" aria-hidden="true" data-testid="call-backdrop">
      <img src={photo} alt="" className="absolute inset-0 w-full h-full object-cover scale-150 blur-[40px] saturate-125" />
      <div className="absolute inset-0 bg-gradient-to-b from-[#17120f]/55 via-[#17120f]/60 to-[#17120f]/85" />
    </div>
  );
};
