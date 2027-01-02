/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat group calls (GroupCallRoutes.ts) — the call screen, mounted once next
// to CallLayer for accounts with Calls access.
//
//   start: dispatch `credence:start-group-call` { roomId, title, kind }
//   join:  dispatch `credence:join-group-call`  { callId, roomId, title, kind }
//          (ChatPanel's group header buttons and its "Join" bar do)
//
// Mesh WebRTC: one RTCPeerConnection per other participant. The one who joins
// sends the offers to everyone already in; the others answer. ICE candidates
// that arrive before the answer/offer is in place wait in a queue.

import { UserAvatar } from './UserAvatar';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Mic, MicOff, Phone, PhoneOff, Video, VideoOff, Volume2, Ear, SwitchCamera, Users, ScreenShare, ScreenShareOff } from 'lucide-react';
import { STATUS_LAYER, StatusIconsFor } from '../lib/statusBarIcons';
import { useMicWatch } from '../lib/useMicWatch';
import { SOUND_BLOCKED, useCallSound } from '../lib/useCallSound';
import { Capacitor } from '@capacitor/core';
import { keepSharp, takeTrack, voiceFirst } from '../lib/callMesh';
import { canCaptureScreen, captureScreen } from '../lib/phoneScreen';
import { useBackButtonClose } from '../lib/useBackButtonClose';
import { callAudioAvailable, onCallHangup, setCallSpeaker, startCallAudio, stopCallAudio, leaveAppInCall, onPictureInPicture, phoneRingFirst, takePendingGroupCall, onGroupCallAction, cancelIncomingCallScreen, onRingHandover, type PendingGroupCall } from '../lib/callAudio';
import { apiUrl } from '../lib/api';
import { connectChatSocket, getChatSocket } from '../lib/chatSocket';
import { setAppBusy } from '../lib/appShell';

type Kind = 'audio' | 'video';
export interface GroupCallDetail {
  roomId: number;
  title: string;
  kind: Kind;
  callId?: string;
}
interface Remote {
  socketId: string;
  userId: number;
  name: string;
  stream: MediaStream;
  hasVideo: boolean;
  // They are sharing their screen (their "screen" signal).
  sharing?: boolean;
  state: 'connecting' | 'connected' | 'lost';
}
interface Incoming {
  callId: string;
  roomId: number;
  title: string;
  kind: Kind;
  from: { id: number; name: string };
}

const RING_FOR_MS = 45 * 1000;
const clock = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

// Two soft beeps every 1.6 s while a group call rings here.
// Incoming group call: the phone's own ringtone on the Android app, these
// beeps on the website / an older APK (phoneRingFirst, lib/callAudio.ts).
function makeRinger() {
  return phoneRingFirst(makeWebRinger());
}

function makeWebRinger() {
  let ctx: AudioContext | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  const beep = (f: number, len: number) => {
    if (!ctx) return;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = f;
    g.gain.value = 0.0001;
    o.connect(g).connect(ctx.destination);
    const t = ctx.currentTime;
    g.gain.exponentialRampToValueAtTime(0.16, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    o.start(t);
    o.stop(t + len + 0.05);
  };
  return {
    start() {
      this.stop();
      try {
        ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      } catch {
        return;
      }
      const play = () => {
        beep(784, 0.22);
        setTimeout(() => beep(988, 0.3), 280);
      };
      play();
      timer = setInterval(play, 1600);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      if (ctx) ctx.close().catch(() => undefined);
      ctx = null;
    }
  };
}

// A participant's tile: their video, or their photo / initials.
const Tile: React.FC<{ token: string; name: string; userId: number; stream: MediaStream | null; video: boolean; mirror?: boolean; muted?: boolean; note?: string; you?: boolean; screen?: boolean }> = ({
  token,
  name,
  userId,
  stream,
  video,
  mirror,
  muted,
  note,
  you,
  screen
}) => {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    if (ref.current && stream && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream, video]);
  return (
    <div className={`relative rounded-2xl overflow-hidden bg-white/5 border border-white/10 flex items-center justify-center min-h-0 ${screen ? 'col-span-full bg-black' : ''}`} data-testid={screen ? 'gcall-screen-tile' : undefined}>
      {video && stream ? (
        <video ref={ref} data-call-sound={you ? undefined : ''} autoPlay playsInline muted={you} className={`absolute inset-0 w-full h-full ${screen ? 'object-contain' : 'object-cover'}`} style={mirror ? { transform: 'scaleX(-1)' } : undefined} />
      ) : (
        <UserAvatar userId={userId} name={name} token={token} className="w-16 h-16 sm:w-20 sm:h-20 text-xl border border-white/20" color="rgba(255,255,255,0.1)" />
      )}
      <div className="absolute left-2 bottom-2 right-2 flex items-center gap-1.5 text-[11px]">
        <span className="truncate bg-black/45 rounded-full px-2 py-0.5">
          {you ? 'You' : name}
          {note ? ` · ${note}` : ''}
        </span>
        {muted && (
          <span className="shrink-0 bg-black/45 rounded-full p-1" aria-label="Muted">
            <MicOff className="w-3 h-3" />
          </span>
        )}
      </div>
    </div>
  );
};

export const GroupCallLayer: React.FC<{ token: string; userId: number; userName: string; canShare?: boolean }> = ({ token, userId, userName, canShare }) => {
  const [incoming, setIncoming] = useState<Incoming | null>(null);
  const [call, setCall] = useState<{ callId: string; roomId: number; title: string; kind: Kind; startedAt: number } | null>(null);
  const [joining, setJoining] = useState(false);
  // A group call is on: no switching to a new version under it (lib/appShell.ts).
  useEffect(() => {
    setAppBusy('group-call', !!call || joining);
    return () => setAppBusy('group-call', false);
  }, [call, joining]);
  const [remotes, setRemotes] = useState<Remote[]>([]);
  const [notice, setNotice] = useState('');
  const [muted, setMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [speaker, setSpeaker] = useState(true);
  const [facing, setFacing] = useState<'user' | 'environment'>('user');
  const [seconds, setSeconds] = useState(0);
  // Screen sharing (Module Access -> Chat: screen sharing). Per connection: the camera picture the screen
  // replaced, or the sender added for it (an audio call has no video sender yet).
  const [sharing, setSharing] = useState(false);
  // In the phone's small window (Android, a video call left): the faces only.
  const [pip, setPip] = useState(false);
  useEffect(() => onPictureInPicture(setPip), []);
  // Back puts the app away; the call goes on.
  useBackButtonClose(!!call || joining, () => void leaveAppInCall());
  const screenTrackRef = useRef<MediaStreamTrack | null>(null);
  const shareSaved = useRef(new Map<string, { camera: MediaStreamTrack | null; added: RTCRtpSender | null }>());

  const localRef = useRef<MediaStream | null>(null);
  const pcs = useRef(new Map<string, RTCPeerConnection>());
  const pending = useRef(new Map<string, RTCIceCandidateInit[]>());
  const callRef = useRef<typeof call>(null);
  callRef.current = call;
  const ringer = useRef(makeRinger());
  const ringTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const iceRef = useRef<RTCIceServer[] | null>(null);
  // socket id -> name, from gcall:joined (their offer comes right after).
  const names = useRef(new Map<string, string>());
  // Bigger calls run through the media server (SfuService.ts): then there are no peer connections, `roomRef`
  // is the LiveKit room, and the mesh events (gcall:joined / left / signal) are ignored.
  const roomRef = useRef<any>(null);
  const sfuMode = useRef(false);
  const sfuStreams = useRef(new Map<string, MediaStream>());
  const sfuCamPub = useRef<any>(null);

  const iceServers = useCallback(async () => {
    if (iceRef.current) return iceRef.current;
    try {
      const r = await fetch(apiUrl('/api/calls/ice-servers'), { headers: { Authorization: `Bearer ${token}` } });
      const d = await r.json();
      if (r.ok && Array.isArray(d.iceServers)) iceRef.current = d.iceServers;
    } catch {
      /* STUN below */
    }
    return iceRef.current || [{ urls: 'stun:stun.l.google.com:19302' }];
  }, [token]);

  const flash = (text: string) => {
    setNotice(text);
    setTimeout(() => setNotice((n) => (n === text ? '' : n)), 4000);
  };

  const stopRinging = useCallback(() => {
    ringer.current.stop();
    if (ringTimer.current) clearTimeout(ringTimer.current);
    ringTimer.current = null;
    setIncoming(null);
  }, []);

  const patchRemote = (socketId: string, patch: Partial<Remote>) => setRemotes((prev) => prev.map((r) => (r.socketId === socketId ? { ...r, ...patch } : r)));
  const dropPeer = (socketId: string) => {
    pcs.current.get(socketId)?.close();
    pcs.current.delete(socketId);
    pending.current.delete(socketId);
    shareSaved.current.delete(socketId);
    setRemotes((prev) => prev.filter((r) => r.socketId !== socketId));
  };

  const cleanup = useCallback((text?: string) => {
    screenTrackRef.current?.stop();
    screenTrackRef.current = null;
    shareSaved.current.clear();
    setSharing(false);
    for (const pc of pcs.current.values()) pc.close();
    pcs.current.clear();
    pending.current.clear();
    const room = roomRef.current;
    roomRef.current = null;
    sfuMode.current = false;
    sfuStreams.current.clear();
    sfuCamPub.current = null;
    if (room) void Promise.resolve(room.disconnect()).catch(() => undefined);
    localRef.current?.getTracks().forEach((t) => t.stop());
    localRef.current = null;
    void stopCallAudio();
    setRemotes([]);
    setCall(null);
    setJoining(false);
    setMuted(false);
    setCameraOff(false);
    setFacing('user');
    if (text) flash(text);
  }, []);

  const restartPeer = async (callId: string, id: string, pc: RTCPeerConnection) => {
    if (pc.signalingState !== 'stable') return;
    try {
      await pc.setLocalDescription(await pc.createOffer({ iceRestart: true }));
      getChatSocket()?.emit('gcall:signal', { callId, to: id, data: { sdp: pc.localDescription } });
    } catch {
      // closed meanwhile
    }
  };

  // A connection to one participant. `offer`: we are the newcomer, we call them.
  const makePeer = useCallback(
    async (callId: string, other: { socketId: string; userId: number; name: string }, offer: boolean) => {
      const existing = pcs.current.get(other.socketId);
      if (existing) return existing;
      const pc = new RTCPeerConnection({ iceServers: await iceServers() });
      pcs.current.set(other.socketId, pc);
      const stream = new MediaStream();
      setRemotes((prev) => [...prev.filter((r) => r.socketId !== other.socketId), { ...other, stream, hasVideo: false, state: 'connecting' }]);
      localRef.current?.getTracks().forEach((t) => pc.addTrack(t, localRef.current!));
      pc.onicecandidate = (e) => {
        if (e.candidate) getChatSocket()?.emit('gcall:signal', { callId, to: other.socketId, data: { candidate: e.candidate.toJSON() } });
      };
      pc.ontrack = (e) => {
        takeTrack(stream, e.track);
        if (e.track.kind === 'video') patchRemote(other.socketId, { hasVideo: true });
      };
      // The line to them dropped: new network paths, again and again until it is back. The one who made the offer makes
      // the new one, the other asks for it.
      let retry: ReturnType<typeof setTimeout> | null = null;
      const again = (ms: number) => {
        if (retry) clearTimeout(retry);
        retry = setTimeout(() => {
          retry = null;
          if (pcs.current.get(other.socketId) !== pc || pc.connectionState === 'connected') return;
          if (offer) void restartPeer(callId, other.socketId, pc);
          else getChatSocket()?.emit('gcall:signal', { callId, to: other.socketId, data: { restart: true } });
          again(5000);
        }, ms);
      };
      pc.onconnectionstatechange = () => {
        const s = pc.connectionState;
        if (s === 'connected') {
          if (retry) clearTimeout(retry);
          retry = null;
          void voiceFirst(pc);
          patchRemote(other.socketId, { state: 'connected' });
          // Someone joined while I am sharing: they get it too.
          if (screenTrackRef.current && !shareSaved.current.has(other.socketId)) void applyShareRef.current(other.socketId, pc);
        }
        else if (s === 'failed' || s === 'disconnected') {
          patchRemote(other.socketId, { state: 'lost' });
          again(s === 'failed' ? 0 : 2500);
        }
      };
      if (offer) {
        const o = await pc.createOffer();
        await pc.setLocalDescription(o);
        getChatSocket()?.emit('gcall:signal', { callId, to: other.socketId, data: { sdp: pc.localDescription } });
      }
      return pc;
    },
    [iceServers]
  );

  const getMedia = async (k: Kind) => {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error(window.isSecureContext ? "This device or browser doesn't support calls." : 'Calls need the secure (https://) address.');
    const audio = { echoCancellation: true, noiseSuppression: true };
    // Smaller video than a one-to-one call: everyone sends to everyone.
    const video = k === 'video' ? { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 360 }, frameRate: { ideal: 15 } } : false;
    try {
      return await navigator.mediaDevices.getUserMedia({ audio, video });
    } catch (e: any) {
      if (k === 'video') {
        try {
          return await navigator.mediaDevices.getUserMedia({ audio, video: false });
        } catch {
          /* message below */
        }
      }
      const name = String(e?.name || '');
      if (name === 'NotFoundError') throw new Error('No microphone found on this device.');
      if (name === 'NotReadableError' || name === 'AbortError') throw new Error('The microphone is in use by another app — close it and try again.');
      throw new Error(
        Capacitor.isNativePlatform()
          ? 'Microphone permission is off for CredenceHR. Turn it on in phone Settings → Apps → CredenceHR → Permissions, then try again.'
          : 'Allow the microphone (and camera for video) for this site in the browser, then try again.'
      );
    }
  };

  // Join through the media server: publish my microphone / camera, show what the others publish. A person's
  // screen share comes as its own tile (`<identity>#screen`).
  const connectSfu = async (sfu: { url: string; token: string }) => {
    const lk = await import('livekit-client');
    const { Room, RoomEvent, Track } = lk;
    const room: any = new Room({ adaptiveStream: true, dynacast: true });
    roomRef.current = room;
    const who = (p: any) => ({ userId: Number(String(p.identity).split(':')[0]) || 0, name: String(p.name || 'Participant') });
    const streamOf = (id: string) => {
      let st = sfuStreams.current.get(id);
      if (!st) {
        st = new MediaStream();
        sfuStreams.current.set(id, st);
      }
      return st;
    };
    const ensure = (id: string, p: any, extra: Partial<Remote> = {}) =>
      setRemotes((prev) => (prev.some((r) => r.socketId === id) ? prev.map((r) => (r.socketId === id ? { ...r, ...extra } : r)) : [...prev, { socketId: id, ...who(p), stream: streamOf(id), hasVideo: false, state: 'connected', ...extra }]));
    const drop = (id: string) => {
      sfuStreams.current.delete(id);
      setRemotes((prev) => prev.filter((r) => r.socketId !== id));
    };
    room.on(RoomEvent.ParticipantConnected, (p: any) => {
      ensure(p.identity, p);
      flash(`${who(p).name} joined`);
    });
    room.on(RoomEvent.ParticipantDisconnected, (p: any) => {
      drop(p.identity);
      drop(`${p.identity}#screen`);
    });
    room.on(RoomEvent.TrackSubscribed, (track: any, pub: any, p: any) => {
      const screen = pub.source === Track.Source.ScreenShare || pub.source === Track.Source.ScreenShareAudio;
      const id = screen ? `${p.identity}#screen` : p.identity;
      streamOf(id).addTrack(track.mediaStreamTrack);
      if (screen) ensure(id, p, { sharing: true, hasVideo: true });
      else if (track.kind === 'video') ensure(id, p, { hasVideo: true });
      else ensure(id, p);
    });
    room.on(RoomEvent.TrackUnsubscribed, (track: any, pub: any, p: any) => {
      const screen = pub.source === Track.Source.ScreenShare || pub.source === Track.Source.ScreenShareAudio;
      const id = screen ? `${p.identity}#screen` : p.identity;
      try {
        streamOf(id).removeTrack(track.mediaStreamTrack);
      } catch {
        // already gone
      }
      if (screen) drop(id);
      else if (track.kind === 'video') setRemotes((prev) => prev.map((r) => (r.socketId === id ? { ...r, hasVideo: false } : r)));
    });
    room.on(RoomEvent.Disconnected, () => {
      // Only when it was not me leaving (cleanup clears roomRef first).
      if (roomRef.current === room) cleanup('Lost the connection to the call server.');
    });
    await room.connect(sfu.url, sfu.token);
    for (const p of room.remoteParticipants.values()) ensure(p.identity, p);
    const local = localRef.current;
    for (const t of local?.getAudioTracks() || []) await room.localParticipant.publishTrack(t, { source: Track.Source.Microphone });
    for (const t of local?.getVideoTracks() || []) sfuCamPub.current = await room.localParticipant.publishTrack(t, { source: Track.Source.Camera });
  };

  const attempt = useRef(0);
  // The starter's microphone, opened before anybody is rung.
  const ready = useRef<{ kind: Kind; media: MediaStream } | null>(null);
  const starting = useRef(false);
  const join = useCallback(
    async (d: { callId: string; roomId: number; title: string; kind: Kind }) => {
      const got = ready.current;
      ready.current = null;
      if (callRef.current || joining) return got?.media.getTracks().forEach((t) => t.stop());
      stopRinging();
      setNotice('');
      setJoining(true);
      const mine = ++attempt.current;
      try {
        if (got && got.kind !== d.kind) got.media.getTracks().forEach((t) => t.stop());
        const media = got?.kind === d.kind ? got.media : await getMedia(d.kind);
        if (mine !== attempt.current) {
          // Left while the phone was still opening the camera / microphone.
          media.getTracks().forEach((t) => t.stop());
          (getChatSocket() || connectChatSocket(token)).emit('gcall:leave', { callId: d.callId });
          return;
        }
        localRef.current = media;
        if (d.kind === 'video' && !localRef.current.getVideoTracks().length) setCameraOff(true);
        if (await startCallAudio(true, d.kind === 'video')) setSpeaker(true);
      } catch (e: any) {
        if (mine !== attempt.current) return;
        setJoining(false);
        return flash(e.message);
      }
      const socket = getChatSocket() || connectChatSocket(token);
      socket.emit('gcall:join', { callId: d.callId }, async (r: any) => {
        // Left while joining: not back into the call when the answer comes.
        if (mine !== attempt.current) {
          if (r?.ok) socket.emit('gcall:leave', { callId: d.callId });
          return;
        }
        if (!r?.ok) return cleanup(r?.error || 'This call has ended.');
        setCall({ callId: d.callId, roomId: r.roomId ?? d.roomId, title: r.title || d.title, kind: r.kind || d.kind, startedAt: r.startedAt || Date.now() });
        setJoining(false);
        if (r.sfu) {
          sfuMode.current = true;
          try {
            await connectSfu(r.sfu);
          } catch {
            socket.emit('gcall:leave', { callId: d.callId });
            cleanup("Couldn't connect to the call server — try again.");
          }
          return;
        }
        for (const p of r.participants || []) await makePeer(d.callId, p, true);
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [joining, token, cleanup, makePeer, stopRinging]
  );
  const joinRef = useRef(join);
  joinRef.current = join;

  const leave = useCallback(() => {
    attempt.current++;
    const c = callRef.current;
    if (c) getChatSocket()?.emit('gcall:leave', { callId: c.callId });
    cleanup('You left the call');
  }, [cleanup]);

  // ---- socket events --------------------------------------------------------
  useEffect(() => {
    const socket = getChatSocket() || connectChatSocket(token);
    const onIncoming = (d: Incoming) => {
      if (callRef.current || d.from?.id === userId) return;
      setIncoming(d);
      // Rings here: the phone's call screen goes (not while the app is in the background).
      cancelIncomingCallScreen(d.callId, true);
      ringer.current.start();
      if (ringTimer.current) clearTimeout(ringTimer.current);
      ringTimer.current = setTimeout(stopRinging, RING_FOR_MS);
    };
    const onStopRing = ({ callId }: { callId: string }) => {
      cancelIncomingCallScreen(callId);
      setIncoming((cur) => (cur && cur.callId === callId ? (ringer.current.stop(), null) : cur));
    };
    const onEnded = ({ callId }: { callId: string }) => {
      onStopRing({ callId });
      if (callRef.current?.callId === callId) cleanup('The call ended');
    };
    const onJoined = (d: { callId: string; socketId: string; userId: number; name: string }) => {
      if (callRef.current?.callId !== d.callId || sfuMode.current) return;
      names.current.set(d.socketId, d.name);
      // They will send us an offer; show their tile already.
      setRemotes((prev) => (prev.some((r) => r.socketId === d.socketId) ? prev : [...prev, { socketId: d.socketId, userId: d.userId, name: d.name, stream: new MediaStream(), hasVideo: false, state: 'connecting' }]));
      flash(`${d.name} joined`);
    };
    const onLeft = (d: { callId: string; socketId: string; userId: number }) => {
      if (callRef.current?.callId !== d.callId || sfuMode.current) return;
      dropPeer(d.socketId);
    };
    const onSignal = async (d: { callId: string; from: string; fromUser: number; data: any }) => {
      const c = callRef.current;
      if (!c || c.callId !== d.callId || sfuMode.current) return;
      try {
        if (typeof d.data?.screen === 'boolean') {
          patchRemote(d.from, d.data.screen ? { sharing: true } : { sharing: false, ...(c.kind === 'video' ? {} : { hasVideo: false }) });
          return;
        }
        if (d.data?.restart) {
          const pc = pcs.current.get(d.from);
          if (pc) await restartPeer(c.callId, d.from, pc);
          return;
        }
        if (d.data?.sdp) {
          const desc = d.data.sdp as RTCSessionDescriptionInit;
          let pc = pcs.current.get(d.from);
          if (!pc) {
            // A newcomer's offer: answer it. Their name comes with gcall:joined.
            pc = await makePeer(c.callId, { socketId: d.from, userId: d.fromUser, name: names.current.get(d.from) || 'Participant' }, false);
          }
          await pc.setRemoteDescription(desc);
          for (const cand of pending.current.get(d.from) || []) await pc.addIceCandidate(cand).catch(() => undefined);
          pending.current.delete(d.from);
          if (desc.type === 'offer') {
            const a = await pc.createAnswer();
            await pc.setLocalDescription(a);
            getChatSocket()?.emit('gcall:signal', { callId: c.callId, to: d.from, data: { sdp: pc.localDescription } });
          }
        } else if (d.data?.candidate) {
          const pc = pcs.current.get(d.from);
          if (pc?.remoteDescription) await pc.addIceCandidate(d.data.candidate).catch(() => undefined);
          else pending.current.set(d.from, [...(pending.current.get(d.from) || []), d.data.candidate]);
        }
      } catch {
        // one participant's hiccup doesn't end the call for the rest
      }
    };
    // Our own connection dropped for a moment: the server took us out and the others closed their lines to us, so the
    // call went on here in silence. Back in as a newcomer, with the same microphone.
    const onConnect = () => {
      const c = callRef.current;
      if (!c) return;
      socket.emit('gcall:join', { callId: c.callId }, async (r: any) => {
        if (callRef.current?.callId !== c.callId) {
          if (r?.ok) socket.emit('gcall:leave', { callId: c.callId });
          return;
        }
        if (!r?.ok) return cleanup(r?.error || 'This call has ended.');
        if (sfuMode.current) return; // the media server brings its own line back
        for (const id of Array.from(pcs.current.keys())) dropPeer(id);
        setRemotes([]);
        for (const p of r.participants || []) await makePeer(c.callId, p, true);
      });
    };
    socket.on('connect', onConnect);
    socket.on('gcall:incoming', onIncoming);
    socket.on('gcall:stop-ring', onStopRing);
    socket.on('gcall:ended', onEnded);
    socket.on('gcall:joined', onJoined);
    socket.on('gcall:left', onLeft);
    socket.on('gcall:signal', onSignal);
    return () => {
      socket.off('connect', onConnect);
      socket.off('gcall:incoming', onIncoming);
      socket.off('gcall:stop-ring', onStopRing);
      socket.off('gcall:ended', onEnded);
      socket.off('gcall:joined', onJoined);
      socket.off('gcall:left', onLeft);
      socket.off('gcall:signal', onSignal);
    };
  }, [token, userId, cleanup, makePeer, stopRinging]);

  // Start / join from Chat.
  useEffect(() => {
    const onStart = async (e: Event) => {
      const d = (e as CustomEvent<GroupCallDetail>).detail;
      if (!d || callRef.current || starting.current) return;
      // The microphone first: without one, nobody's phone may ring.
      starting.current = true;
      let media: MediaStream;
      try {
        media = await getMedia(d.kind);
      } catch (err: any) {
        return flash(err.message);
      } finally {
        starting.current = false;
      }
      if (callRef.current) return media.getTracks().forEach((t) => t.stop());
      (getChatSocket() || connectChatSocket(token)).emit('gcall:start', { roomId: d.roomId, kind: d.kind }, (r: any) => {
        if (!r?.ok) {
          media.getTracks().forEach((t) => t.stop());
          return flash(r?.error || "Couldn't start the call.");
        }
        ready.current = { kind: d.kind, media };
        void joinRef.current({ callId: r.callId, roomId: d.roomId, title: d.title, kind: r.kind || d.kind });
      });
    };
    const onJoin = (e: Event) => {
      const d = (e as CustomEvent<GroupCallDetail>).detail;
      if (d?.callId) void joinRef.current({ callId: d.callId, roomId: d.roomId, title: d.title, kind: d.kind });
    };
    window.addEventListener('credence:start-group-call', onStart);
    window.addEventListener('credence:join-group-call', onJoin);
    return () => {
      window.removeEventListener('credence:start-group-call', onStart);
      window.removeEventListener('credence:join-group-call', onJoin);
    };
  }, [token]);

  // Call timer.
  useEffect(() => {
    if (!call) return;
    const tick = () => setSeconds(Math.max(0, Math.round((Date.now() - call.startedAt) / 1000)));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [call]);

  // Hang up on the "Call in progress" notification (app left mid-call).
  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  useEffect(
    () =>
      onCallHangup(() => {
        if (callRef.current) leaveRef.current();
      }),
    []
  );

  // Answered (or opened) from the phone's call screen with the app closed:
  // join that call, or show it ringing here.
  const incomingRef = useRef(incoming);
  incomingRef.current = incoming;
  useEffect(() => {
    const take = (d: PendingGroupCall | null) => {
      if (!d || callRef.current) return;
      const target = { callId: d.callId, roomId: d.roomId, title: d.title, kind: d.kind };
      if (d.action === 'accept') return void joinRef.current(target);
      setIncoming({ ...target, from: { id: 0, name: d.fromName || d.title } });
      ringer.current.start();
      if (ringTimer.current) clearTimeout(ringTimer.current);
      ringTimer.current = setTimeout(stopRinging, RING_FOR_MS);
    };
    void takePendingGroupCall().then(take);
    const offAction = onGroupCallAction(take);
    // The app came on screen while the phone's call screen rang: ring here.
    const offHandover = onRingHandover(() => {
      if (incomingRef.current && !callRef.current) ringer.current.start();
    });
    return () => {
      offAction();
      offHandover();
    };
  }, [stopRinging]);

  // Leaving the page mid-call: tell the others.
  useEffect(() => {
    const bye = () => {
      const c = callRef.current;
      if (c) getChatSocket()?.emit('gcall:leave', { callId: c.callId });
    };
    window.addEventListener('pagehide', bye);
    return () => window.removeEventListener('pagehide', bye);
  }, []);

  // ---- screen sharing -------------------------------------------------------------
  // In a video call the screen takes the camera's place on each connection's video sender (replaceTrack);
  // in an audio call it is added as a video track and that connection renegotiated. Stopping reverses it.
  const shareSupported = canCaptureScreen();
  const askingRef = useRef(false);
  const renegotiatePeer = async (id: string, pc: RTCPeerConnection) => {
    const c = callRef.current;
    if (!c || pc.signalingState !== 'stable') return;
    const o = await pc.createOffer();
    await pc.setLocalDescription(o);
    getChatSocket()?.emit('gcall:signal', { callId: c.callId, to: id, data: { sdp: pc.localDescription } });
  };
  const applyShare = async (id: string, pc: RTCPeerConnection) => {
    const track = screenTrackRef.current;
    const c = callRef.current;
    if (!track || !c) return;
    const sender = pc.getSenders().find((x) => x.track?.kind === 'video');
    if (sender) {
      shareSaved.current.set(id, { camera: sender.track, added: null });
      await sender.replaceTrack(track);
      void keepSharp(sender, true);
    } else {
      shareSaved.current.set(id, { camera: null, added: pc.addTrack(track, localRef.current || new MediaStream([track])) });
      await renegotiatePeer(id, pc).catch(() => undefined);
      void keepSharp(shareSaved.current.get(id)?.added || undefined, true);
    }
    getChatSocket()?.emit('gcall:signal', { callId: c.callId, to: id, data: { screen: true } });
  };
  const applyShareRef = useRef(applyShare);
  applyShareRef.current = applyShare;
  const stopShare = async () => {
    const track = screenTrackRef.current;
    const c = callRef.current;
    screenTrackRef.current = null;
    if (track && roomRef.current) await Promise.resolve(roomRef.current.localParticipant.unpublishTrack(track)).catch(() => undefined);
    track?.stop();
    setSharing(false);
    for (const [id, pc] of pcs.current) {
      const saved = shareSaved.current.get(id);
      if (!saved) continue;
      if (saved.added) {
        try {
          pc.removeTrack(saved.added);
        } catch {
          // already gone
        }
        await renegotiatePeer(id, pc).catch(() => undefined);
      } else {
        const sender = pc.getSenders().find((x) => x.track === track || x.track?.kind === 'video');
        await sender?.replaceTrack(saved.camera).catch(() => undefined);
        void keepSharp(sender, false);
      }
      if (c) getChatSocket()?.emit('gcall:signal', { callId: c.callId, to: id, data: { screen: false } });
    }
    shareSaved.current.clear();
  };
  const startShare = async () => {
    if (screenTrackRef.current || !callRef.current) return;
    if (askingRef.current) return;
    askingRef.current = true;
    const track = await captureScreen('').finally(() => (askingRef.current = false));
    if (!track) return; // the person closed the picker
    // The call ended while the phone was asking.
    if (!callRef.current) return track.stop();
    screenTrackRef.current = track;
    track.onended = () => void stopShare();
    setSharing(true);
    if (roomRef.current) {
      // Through the media server: its token only allows this to an account with the screen-share switch.
      try {
        const { Track } = await import('livekit-client');
        await roomRef.current.localParticipant.publishTrack(track, { source: Track.Source.ScreenShare });
      } catch {
        flash("Screen sharing isn't allowed for this account.");
        void stopShare();
      }
      return;
    }
    for (const [id, pc] of pcs.current) await applyShare(id, pc);
  };

  const putMic = async (old: MediaStreamTrack, fresh: MediaStreamTrack) => {
    fresh.enabled = old.enabled;
    if (roomRef.current) await [...roomRef.current.localParticipant.audioTrackPublications.values()].find((x: any) => x.source === 'microphone')?.track?.replaceTrack(fresh, true);
    for (const pc of pcs.current.values()) await pc.getSenders().find((x) => x.track === old)?.replaceTrack(fresh);
    fresh.enabled = old.enabled;
    localRef.current?.removeTrack(old);
    localRef.current?.addTrack(fresh);
    old.stop();
  };
  const micProblem = useMicWatch(!!call, localRef, putMic);

  const soundBlocked = useCallSound(!!call);

  // ---- controls -------------------------------------------------------------------
  const toggleMute = () => {
    const next = !muted;
    localRef.current?.getAudioTracks().forEach((t) => (t.enabled = !next));
    setMuted(next);
  };
  const toggleCamera = () => {
    const next = !cameraOff;
    localRef.current?.getVideoTracks().forEach((t) => (t.enabled = !next));
    setCameraOff(next);
  };
  const toggleSpeaker = async () => {
    if (await setCallSpeaker(!speaker)) setSpeaker(!speaker);
  };
  const switchCamera = async () => {
    const stream = localRef.current;
    const old = stream?.getVideoTracks()[0];
    if (!stream || !old) return;
    const next = facing === 'user' ? 'environment' : 'user';
    try {
      old.stop();
      const fresh = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: next, width: { ideal: 480 }, height: { ideal: 360 }, frameRate: { ideal: 15 } } });
      const track = fresh.getVideoTracks()[0];
      stream.removeTrack(old);
      stream.addTrack(track);
      for (const pc of pcs.current.values()) await pc.getSenders().find((s) => s.track?.kind === 'video' || s.track === old)?.replaceTrack(track);
      if (sfuCamPub.current?.track) await sfuCamPub.current.track.replaceTrack(track, true);
      setFacing(next);
    } catch {
      flash("Couldn't switch the camera.");
    }
  };

  // ---- UI ---------------------------------------------------------------------------
  if (!call && !incoming && !joining) {
    return notice
      ? createPortal(
          <div className="fixed left-1/2 -translate-x-1/2 bottom-24 z-[9999] max-w-[90vw] text-sm text-white bg-slate-900/90 rounded-full px-4 py-2 shadow-lg" role="status">
            {notice}
          </div>,
          document.body
        )
      : null;
  }

  if (incoming && !call && !joining) {
    // Ringing: the liquid-glass card (house style), with Join / Decline.
    return createPortal(
      <div className="liquid-glass-backdrop fixed inset-0 z-[9999] flex items-end sm:items-center justify-center p-4" role="dialog" aria-label="Incoming group call">
        <div className="w-full max-w-sm">
          <div className="liquid-glass liquid-glass-in rounded-[32px] p-6 text-center">
            <div className="liquid-glass-inset w-16 h-16 rounded-full mx-auto mb-3 flex items-center justify-center animate-pulse">
              <Users className="w-7 h-7 text-violet-600" />
            </div>
            <div className="text-lg font-semibold text-slate-900">{incoming.title}</div>
            <div className="text-sm text-slate-600 mt-0.5">
              {incoming.from.name} started a group {incoming.kind === 'video' ? 'video' : 'audio'} call
            </div>
            <div className="mt-5 flex justify-center gap-6">
              <button
                type="button"
                onClick={() => {
                  getChatSocket()?.emit('gcall:decline', { callId: incoming.callId });
                  stopRinging();
                }}
                className="w-14 h-14 rounded-full bg-rose-600 text-white flex items-center justify-center shadow-lg active:scale-95"
                aria-label="Decline"
              >
                <PhoneOff className="w-6 h-6" />
              </button>
              <button
                type="button"
                onClick={() => void join(incoming)}
                className="w-14 h-14 rounded-full bg-emerald-500 text-white flex items-center justify-center shadow-lg active:scale-95"
                aria-label="Join"
              >
                {incoming.kind === 'video' ? <Video className="w-6 h-6" /> : <Phone className="w-6 h-6" />}
              </button>
            </div>
          </div>
        </div>
      </div>,
      document.body
    );
  }

  const video = call?.kind === 'video';
  const people = remotes.filter((r) => !r.socketId.endsWith('#screen')).length + 1;
  const cols = people <= 1 ? 'grid-cols-1' : people <= 4 ? 'grid-cols-2' : people <= 6 ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-3 sm:grid-cols-4 auto-rows-[minmax(110px,1fr)] overflow-y-auto';
  const control = (label: string, on: boolean, onClick: () => void, icon: React.ReactNode, cls?: string) => (
    <div className="flex flex-col items-center gap-1.5 w-[64px]">
      <button
        type="button"
        onClick={onClick}
        aria-pressed={on}
        aria-label={label}
        className={`w-14 h-14 rounded-full flex items-center justify-center shadow-lg active:scale-95 ${cls || (on ? 'bg-white text-slate-900' : 'bg-white/15 hover:bg-white/25')}`}
      >
        {icon}
      </button>
      <span className="text-[11.5px] text-white/80">{label}</span>
    </div>
  );

  return createPortal(
    <div className="fixed inset-0 z-[9999] call-bg text-white flex flex-col" role="dialog" aria-label="Group call" data-call-ui="">
      <StatusIconsFor layer={STATUS_LAYER.overlay} icons="white" />
      {!pip && <div className="px-4 pb-2 flex items-center justify-between gap-3" style={{ paddingTop: 'max(1rem, calc(var(--native-safe-area-inset-top, env(safe-area-inset-top, 0px)) + 0.5rem))' }}>
        <div className="min-w-0">
          <div className="font-semibold truncate">{call?.title || 'Group call'}</div>
          <div className="text-xs text-white/70">{joining ? 'Joining…' : `${clock(seconds)} · ${people} in the call`}</div>
        </div>
        <Users className="w-5 h-5 text-white/60 shrink-0" />
      </div>}

      <div className={`flex-1 min-h-0 grid ${cols} ${people <= 6 ? 'auto-rows-fr' : ''} ${pip ? 'gap-1 p-1' : 'gap-2 px-3'}`}>
        {!(pip && remotes.length) && <Tile token={token} name={userName} userId={userId} stream={localRef.current} video={!!video && !cameraOff} mirror={facing === 'user'} muted={muted} you />}
        {remotes.map((r) => (
          <React.Fragment key={r.socketId}>
            <Tile token={token} name={r.name} userId={r.userId} stream={r.stream} video={(!!video || !!r.sharing) && r.hasVideo} screen={!!r.sharing} note={r.state === 'connecting' ? 'connecting…' : r.state === 'lost' ? 'reconnecting…' : undefined} />
            {/* Audio of everyone (a video element carries it in a video call). */}
            {!((video || r.sharing) && r.hasVideo) && <RemoteAudio stream={r.stream} />}
          </React.Fragment>
        ))}
      </div>
      {!pip && people === 1 && !joining && <div className="text-center text-sm text-white/70 py-2">Waiting for others to join…</div>}
      {!pip && sharing && (
        <div className="mx-auto mt-2 flex items-center gap-2 text-xs text-white bg-black/50 rounded-full px-3 py-1" data-testid="gcall-share-banner">
          <ScreenShare className="w-3.5 h-3.5" /> You're sharing your screen
          <button type="button" onClick={() => void stopShare()} className="underline font-semibold">Stop</button>
        </div>
      )}
      {!pip && soundBlocked && <div role="alert" data-testid="call-sound-blocked" className="mx-auto mt-2 text-xs text-amber-300 bg-black/60 rounded-full px-3 py-1 text-center">{SOUND_BLOCKED}</div>}
      {!pip && micProblem && !muted && <div role="alert" data-testid="call-mic-problem" className="mx-auto mt-2 max-w-[90vw] text-xs text-amber-300 bg-black/60 rounded-2xl px-3 py-1.5 text-center">{micProblem}</div>}
      {!pip && notice && <div className="mx-auto mt-2 text-xs text-white/85 bg-black/40 rounded-full px-3 py-1">{notice}</div>}

      {!pip && <div className="pt-4 px-2 flex flex-wrap items-start justify-center gap-x-1 gap-y-3 sm:gap-6" style={{ paddingBottom: 'max(2.5rem, calc(var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + 1.5rem))' }}>
        {control(muted ? 'Unmute' : 'Mute', muted, toggleMute, muted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />)}
        {callAudioAvailable() && control(speaker ? 'Speaker' : 'Earpiece', speaker, () => void toggleSpeaker(), speaker ? <Volume2 className="w-6 h-6" /> : <Ear className="w-6 h-6" />)}
        {video && control(cameraOff ? 'Camera on' : 'Camera off', cameraOff, toggleCamera, cameraOff ? <VideoOff className="w-6 h-6" /> : <Video className="w-6 h-6" />)}
        {canShare && shareSupported && control(sharing ? 'Stop sharing' : 'Share screen', sharing, () => void (sharing ? stopShare() : startShare()), sharing ? <ScreenShareOff className="w-6 h-6" /> : <ScreenShare className="w-6 h-6" />)}
        {video && !cameraOff && control('Flip', false, () => void switchCamera(), <SwitchCamera className="w-6 h-6" />)}
        {/* Alone in it, leaving ends the call for the group. */}
        {control(people === 1 ? 'End call' : 'Leave', false, leave, <PhoneOff className="w-6 h-6" />, 'bg-rose-600 hover:bg-rose-500')}
      </div>}
    </div>,
    document.body
  );
};

const RemoteAudio: React.FC<{ stream: MediaStream }> = ({ stream }) => {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  return <audio ref={ref} data-call-sound autoPlay playsInline />;
};
