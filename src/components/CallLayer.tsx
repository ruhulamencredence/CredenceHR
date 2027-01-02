/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat audio / video calls — the app-wide call screen (CallRoutes.ts on the
// server). Mounted once while signed in, for accounts with Calls access, so
// a call rings on whatever page is open. It keeps the chat socket connected
// for that (lib/chatSocket.ts).
//
// Starting a call: dispatch `credence:start-call` with { roomId, peer: {id,
// name}, kind: 'audio' | 'video' } (ChatPanel's call buttons do).
//
// Flow: the caller asks for mic/camera, sends call:invite and rings; when
// the callee accepts, the caller makes the WebRTC offer and both sides trade
// ICE candidates through call:signal until the media connects.
//
// A network drop (Wi-Fi <-> mobile data, a short gap) doesn't end the call:
// the screen shows "Reconnecting…", the socket comes back with call:rejoin
// (CallRoutes.ts keeps the call for RECONNECT_MS) and the caller restarts ICE
// so the media finds the new network. Only after RECONNECT_GIVE_UP_MS
// without media does it end as "Call dropped".
//
// Minimize (like WhatsApp): the call shrinks to a small floating window —
// the other person's video (or their picture and the timer for an audio
// call) — that can be dragged to either side while the rest of the app is
// used; tapping it opens the call full again. Leaving the Android app during
// a video call puts it in the phone's own picture-in-picture window
// (AppActivity), where only the video is shown.
//
// The buttons: one row at the bottom, with the rest behind "…". Once the other
// person's video is on they fade after HIDE_AFTER_MS, leaving the two pictures;
// a tap (or the mouse / a key) brings them back. The pieces are in
// CallScreenParts.tsx.
//
// More people (Module Access -> Calls: add people): the round button at the top
// right rings others into the call (call:add). The connection the two have stays
// as it is; everyone else is on their own connection (`mesh`, lib/callMesh.ts)
// and the server says who is in, ringing or didn't answer (`party`). Someone
// who was added has only `mesh` connections. The tiles are in CallPeople.tsx.

import { UserAvatar } from './UserAvatar';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Mic, MicOff, Phone, PhoneOff, Video, VideoOff, Volume2, Ear, SwitchCamera, Minimize2, ScreenShare, ScreenShareOff, Ellipsis, MessageSquareText, AudioLines, UserPlus } from 'lucide-react';
import { canCaptureScreen, captureScreen } from '../lib/phoneScreen';
import { useMicWatch } from '../lib/useMicWatch';
import { SOUND_BLOCKED, useCallSound } from '../lib/useCallSound';
import { useBackButtonClose } from '../lib/useBackButtonClose';
import { callAudioAvailable, callOverLockScreen, setCallSpeaker, startCallAudio, stopCallAudio, takePendingCall, onCallAction, onCallHangup, onPictureInPicture, cancelIncomingCallScreen, phoneRingFirst, onRingHandover } from '../lib/callAudio';
import { Capacitor } from '@capacitor/core';
import { apiUrl } from '../lib/api';
import { STATUS_LAYER, StatusIconsFor } from '../lib/statusBarIcons';
import { connectChatSocket, getChatSocket } from '../lib/chatSocket';
import { setAppBusy } from '../lib/appShell';
import { CALL_REACTIONS, CallBackdrop, CallMessageBox, FlyingReactions, NetworkBars, SelfView, useCallNetwork, type FlyingReaction } from './CallScreenParts';
import { AddPeopleSheet, CallAudio, CallTiles, firstName, type CallTile, type Party } from './CallPeople';
import { CallMesh, fitVideo, keepSharp, takeTrack, voiceFirst } from '../lib/callMesh';

type Kind = 'audio' | 'video';
type Phase = 'idle' | 'outgoing' | 'incoming' | 'connecting' | 'active';
interface Peer {
  id: number;
  name: string;
}
export interface StartCallDetail {
  roomId: number;
  peer: Peer;
  kind: Kind;
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('') || '?';
const clock = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};
const ENDED_TEXT: Record<string, string> = {
  declined: 'Call declined',
  'no-answer': 'No answer',
  cancelled: 'Call cancelled',
  ended: 'Call ended',
  disconnected: 'Call dropped',
  failed: "Couldn't connect — check the internet on both phones",
  // No TURN relay on the server: phones on mobile data / strict office
  // networks often can't reach each other directly (CallRoutes.ts).
  'failed-no-turn': "Couldn't connect — the phones can't reach each other directly. Ask IT to set up the call relay (TURN) on the server.",
};
// How long "Connecting…" may last before the call is given up.
const CONNECT_TIMEOUT_MS = 25 * 1000;
// An active call whose media dropped: how long to keep trying.
const RECONNECT_GIVE_UP_MS = 40 * 1000;
// The buttons of a video call fade after this long without a touch.
const HIDE_AFTER_MS = 4000;
// What this call screen can do, told to the server (2: more than two people).
const CALL_V = 2;
// ICE "disconnected" often heals by itself; restart only if it lasts.
const ICE_RESTART_AFTER_MS = 2500;

// A soft ring made with WebAudio (no sound file needed) — the caller's
// "ringing" tone, and an incoming call on the website / an older APK. The
// Android app rings an incoming call with the phone's own ringtone instead
// (phoneRingFirst, lib/callAudio.ts).
function makeRinger() {
  const web = makeWebRinger();
  const phone = phoneRingFirst({ start: () => web.start('incoming'), stop: () => web.stop() });
  return {
    start(kind: 'incoming' | 'outgoing') {
      this.stop();
      if (kind === 'incoming') phone.start();
      else web.start('outgoing');
    },
    stop() {
      phone.stop();
      web.stop();
    }
  };
}

function makeWebRinger() {
  let ctx: AudioContext | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  const beep = (freq: number, len: number) => {
    if (!ctx) return;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = freq;
    g.gain.value = 0.0001;
    o.connect(g).connect(ctx.destination);
    const t = ctx.currentTime;
    g.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    o.start(t);
    o.stop(t + len + 0.05);
  };
  return {
    start(kind: 'incoming' | 'outgoing') {
      this.stop();
      try {
        ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      } catch {
        return;
      }
      const play = () => {
        if (kind === 'incoming') {
          beep(880, 0.25);
          setTimeout(() => beep(660, 0.35), 300);
        } else beep(440, 0.9);
      };
      play();
      timer = setInterval(play, kind === 'incoming' ? 1600 : 3000);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      if (ctx) ctx.close().catch(() => undefined);
      ctx = null;
    },
  };
}

export const CallLayer: React.FC<{ token: string; canShare?: boolean; canExtras?: boolean; canAdd?: boolean }> = ({ token, canShare, canExtras, canAdd }) => {
  const [phase, setPhase] = useState<Phase>('idle');
  // A call is on: the app must not switch to a new version under it (lib/appShell.ts).
  useEffect(() => {
    setAppBusy('call', phase !== 'idle');
    return () => setAppBusy('call', false);
  }, [phase]);
  const [peer, setPeer] = useState<Peer | null>(null);
  const [kind, setKind] = useState<Kind>('audio');
  const [muted, setMuted] = useState(false);
  // Android app: sound on the loudspeaker (true) or the ear speaker (false).
  const [speaker, setSpeaker] = useState(false);
  const speakerChoice = callAudioAvailable();
  const [cameraOff, setCameraOff] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [notice, setNotice] = useState('');
  const [remoteHasVideo, setRemoteHasVideo] = useState(false);
  // Screen sharing (Module Access -> Chat: screen sharing): mine, and the other person's.
  const [sharing, setSharing] = useState(false);
  const [remoteSharing, setRemoteSharing] = useState(false);
  const screenTrackRef = useRef<MediaStreamTrack | null>(null);
  // Video call: the camera picture the screen replaced (put back when sharing stops); audio call: the sender we added.
  const shareSavedRef = useRef<{ camera: MediaStreamTrack | null; added: RTCRtpSender | null } | null>(null);
  const kindRef = useRef<Kind>('audio');
  // Video call: front ('user') or back ('environment') camera.
  const [facing, setFacing] = useState<'user' | 'environment'>('user');
  const [switching, setSwitching] = useState(false);
  // Network dropped mid-call and it is coming back.
  const [reconnecting, setReconnecting] = useState(false);
  // Minimized to the floating window; where it sits (null: top right).
  const [mini, setMini] = useState(false);
  // Answered over the lock screen (Android): no Minimize — the rest of the app stays behind the lock.
  const [overLock, setOverLock] = useState(false);
  const [miniPos, setMiniPos] = useState<{ x: number; y: number } | null>(null);
  const openedAt = useRef(0);
  const miniDrag = useRef<{ sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null);
  // Android picture-in-picture (app left during a video call).
  const [pip, setPip] = useState(false);
  // The buttons are showing (always, unless the other person's video is on); touched counts anything done with them.
  const [controls, setControls] = useState(true);
  const [touched, setTouched] = useState(0);
  // What is open above the button row.
  const [panel, setPanel] = useState<'' | 'menu' | 'message'>('');
  const [selfBig, setSelfBig] = useState(false);
  const [noise, setNoise] = useState(true);
  const [noiseBusy, setNoiseBusy] = useState(false);
  // The chat this call belongs to (the in-call message goes there).
  const [roomId, setRoomId] = useState<number | null>(null);
  // Module Access -> Calls: reactions & message.
  const [flying, setFlying] = useState<FlyingReaction[]>([]);
  const flyId = useRef(0);
  const fly = (emoji: string, from: string) => setFlying((f) => [...f.slice(-9), { id: ++flyId.current, emoji, from }]);

  // More people in the call (null: still just the two).
  const [party, setParty] = useState<Party | null>(null);
  const partyRef = useRef<Party | null>(null);
  // Ringing here because someone in a call added us: who is in it.
  const [askedBy, setAskedBy] = useState<Peer[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [, redraw] = useState(0);
  // The camera picture in use (after Flip a tile needs a fresh <video>).
  const [cameraNo, setCameraNo] = useState(0);

  const callIdRef = useRef<string | null>(null);
  // added: rung into a call that was already on — no first connection of our own.
  const roleRef = useRef<'caller' | 'callee' | 'added' | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localRef = useRef<MediaStream | null>(null);
  const remoteRef = useRef<MediaStream | null>(null);
  const pendingIce = useRef<RTCIceCandidateInit[]>([]);
  const iceServersRef = useRef<RTCIceServer[] | null>(null);
  // Whether the server gave a TURN relay (for the message when it fails).
  const hasTurnRef = useRef(false);
  const connectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ringer = useRef(makeRinger());
  const startedAt = useRef<number | null>(null);
  const localVideo = useRef<HTMLVideoElement>(null);
  const remoteVideo = useRef<HTMLVideoElement>(null);
  const remoteAudio = useRef<HTMLAudioElement>(null);
  const phaseRef = useRef<Phase>('idle');
  phaseRef.current = phase;
  kindRef.current = kind;
  const mutedRef = useRef(false);
  mutedRef.current = muted;
  const peerNameRef = useRef('');
  peerNameRef.current = peer?.name || '';
  const facingRef = useRef<'user' | 'environment'>('user');
  facingRef.current = facing;
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const iceRestartTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const makingOffer = useRef(false);
  // Accept tapped on the phone's call screen (app closed / in background):
  // answer that call as soon as it rings here.
  const pendingAnswer = useRef<{ callId: string; at: number } | null>(null);
  const acceptRef = useRef<(k?: Kind) => void>(() => undefined);
  // Answered from the call notification of a web app (iPhone / iPad Home Screen app):
  // the microphone (and camera) are asked for while the connection comes up, not
  // after it, and "Connecting…" shows at once. Given up if the call never arrives.
  const warmMedia = useRef<{ callId: string; kind: Kind; media: Promise<MediaStream | null> } | null>(null);
  const warmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dropWarm = () => {
    if (warmTimer.current) clearTimeout(warmTimer.current);
    warmTimer.current = null;
    const w = warmMedia.current;
    warmMedia.current = null;
    if (w) void w.media.then((s) => s?.getTracks().forEach((t) => t.stop()));
  };

  const iceServers = useCallback(async () => {
    if (iceServersRef.current) return iceServersRef.current;
    try {
      const r = await fetch(apiUrl('/api/calls/ice-servers'), { headers: { Authorization: `Bearer ${token}` } });
      const d = await r.json();
      if (r.ok && Array.isArray(d.iceServers)) {
        iceServersRef.current = d.iceServers;
        hasTurnRef.current = !!d.turn;
      }
    } catch {
      // fall back to public STUN below
    }
    return iceServersRef.current || [{ urls: 'stun:stun.l.google.com:19302' }];
  }, [token]);
  const iceRef = useRef(iceServers);
  iceRef.current = iceServers;
  const meshChanged = useRef<() => void>(() => undefined);
  const mesh = useRef<CallMesh>(null as unknown as CallMesh);
  if (!mesh.current)
    mesh.current = new CallMesh({
      iceServers: () => iceRef.current(),
      local: () => localRef.current,
      send: (to, data) => void (callIdRef.current && getChatSocket()?.emit('call:signal', { callId: callIdRef.current, to, data })),
      onChange: () => meshChanged.current(),
    });

  const cleanup = useCallback((text?: string) => {
    dropWarm();
    ringer.current.stop();
    cancelIncomingCallScreen(callIdRef.current);
    mesh.current.close();
    partyRef.current = null;
    setParty(null);
    setAskedBy(null);
    setAdding(false);
    if (connectTimer.current) clearTimeout(connectTimer.current);
    connectTimer.current = null;
    if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
    reconnectTimer.current = null;
    if (iceRestartTimer.current) clearTimeout(iceRestartTimer.current);
    iceRestartTimer.current = null;
    makingOffer.current = false;
    screenTrackRef.current?.stop();
    screenTrackRef.current = null;
    shareSavedRef.current = null;
    setSharing(false);
    setRemoteSharing(false);
    pcRef.current?.close();
    pcRef.current = null;
    localRef.current?.getTracks().forEach((t) => t.stop());
    localRef.current = null;
    remoteRef.current = null;
    pendingIce.current = [];
    callIdRef.current = null;
    roleRef.current = null;
    startedAt.current = null;
    setMuted(false);
    setSpeaker(false);
    void stopCallAudio();
    setCameraOff(false);
    setSeconds(0);
    setRemoteHasVideo(false);
    setFacing('user');
    setSwitching(false);
    setReconnecting(false);
    setMini(false);
    setControls(true);
    setPanel('');
    setSelfBig(false);
    setNoise(true);
    setRoomId(null);
    setFlying([]);
    if (text) {
      setNotice(text);
      setPhase('idle');
      setTimeout(() => setNotice((n) => (n === text ? '' : n)), 3500);
    } else setPhase('idle');
  }, []);

  const getMedia = async (k: Kind) => {
    // Browsers only offer the microphone on https:// pages (or localhost).
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        window.isSecureContext
          ? "This device or browser doesn't support calls."
          : `Calls need the secure (https://) address — this page is open on ${window.location.host}.`
      );
    }
    const audio = { echoCancellation: true, noiseSuppression: true };
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio,
        video: k === 'video' ? { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } } : false,
      });
    } catch (e: any) {
      // A video call still goes ahead on the microphone alone when the camera
      // is refused, missing or busy.
      if (k === 'video') {
        try {
          return await navigator.mediaDevices.getUserMedia({ audio, video: false });
        } catch {
          /* fall through to the message below */
        }
      }
      const name = String(e?.name || '');
      if (name === 'NotFoundError' || name === 'OverconstrainedError') throw new Error('No microphone found on this device.');
      if (name === 'NotReadableError' || name === 'AbortError') throw new Error('The microphone is in use by another app — close it and try again.');
      throw new Error(
        Capacitor.isNativePlatform()
          ? 'Microphone permission is off for CredenceHR. Turn it on in phone Settings → Apps → CredenceHR → Permissions (Microphone, Camera), then try again.'
          : 'Allow the microphone (and camera for video) for this site in the browser, then try again.'
      );
    }
  };

  const makePc = async (callId: string) => {
    const pc = new RTCPeerConnection({ iceServers: await iceServers() });
    pcRef.current = pc;
    remoteRef.current = new MediaStream();
    localRef.current?.getTracks().forEach((t) => pc.addTrack(t, localRef.current!));
    pc.onicecandidate = (e) => {
      if (e.candidate) getChatSocket()?.emit('call:signal', { callId, data: { candidate: e.candidate.toJSON() } });
    };
    pc.ontrack = (e) => {
      const stream = remoteRef.current!;
      takeTrack(stream, e.track);
      if (e.track.kind === 'video') setRemoteHasVideo(true);
      if (remoteVideo.current && remoteVideo.current.srcObject !== stream) remoteVideo.current.srcObject = stream;
      if (remoteAudio.current && remoteAudio.current.srcObject !== stream) remoteAudio.current.srcObject = stream;
    };
    const giveUp = () => {
      if (pc !== pcRef.current || !callIdRef.current || phaseRef.current === 'active') return;
      getChatSocket()?.emit('call:end', { callId: callIdRef.current });
      cleanup(hasTurnRef.current ? ENDED_TEXT.failed : ENDED_TEXT['failed-no-turn']);
    };
    const connected = () => {
      if (pc !== pcRef.current) return;
      // Back after a drop.
      if (iceRestartTimer.current) clearTimeout(iceRestartTimer.current);
      iceRestartTimer.current = null;
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      reconnectTimer.current = null;
      setReconnecting(false);
      void voiceFirst(pc);
      if (phaseRef.current === 'active') return;
      if (connectTimer.current) clearTimeout(connectTimer.current);
      connectTimer.current = null;
      startedAt.current = Date.now();
      setPhase('active');
    };
    // The media dropped during the call: keep the call, try to get it back.
    const lost = (hard: boolean) => {
      if (pc !== pcRef.current) return;
      if (phaseRef.current !== 'active') {
        if (hard) giveUp();
        return;
      }
      setReconnecting(true);
      // With more people the call goes on without this one (see "nobody reachable" below).
      if (!reconnectTimer.current && !partyRef.current) {
        reconnectTimer.current = setTimeout(() => {
          reconnectTimer.current = null;
          if (pc !== pcRef.current || !callIdRef.current || partyRef.current) return;
          getChatSocket()?.emit('call:end', { callId: callIdRef.current });
          cleanup(ENDED_TEXT.disconnected);
        }, RECONNECT_GIVE_UP_MS);
      }
      if (iceRestartTimer.current) clearTimeout(iceRestartTimer.current);
      // Keep trying every few seconds (the network may take a while to come
      // back) until the media reconnects or RECONNECT_GIVE_UP_MS runs out.
      const tryAgain = (ms: number) => {
        iceRestartTimer.current = setTimeout(() => {
          iceRestartTimer.current = null;
          if (pc !== pcRef.current || pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') return;
          void restartIce();
          tryAgain(5000);
        }, ms);
      };
      tryAgain(hard ? 0 : ICE_RESTART_AFTER_MS);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') connected();
      if (pc.connectionState === 'disconnected') lost(false);
      if (pc.connectionState === 'failed') lost(true);
    };
    // Some WebViews only report the ICE state.
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') connected();
      if (pc.iceConnectionState === 'disconnected') lost(false);
      if (pc.iceConnectionState === 'failed') lost(true);
    };
    // Never stuck on "Connecting…": give up after a while.
    if (connectTimer.current) clearTimeout(connectTimer.current);
    connectTimer.current = setTimeout(giveUp, CONNECT_TIMEOUT_MS);
    return pc;
  };

  // New network paths for the media. Only the caller makes offers (no
  // collisions); the callee asks the caller to.
  const restartIce = async () => {
    const pc = pcRef.current;
    const callId = callIdRef.current;
    const socket = getChatSocket();
    if (!pc || !callId || !socket?.connected) return; // the socket's reconnect retries
    if (roleRef.current !== 'caller') {
      socket.emit('call:signal', { callId, data: { restart: true } });
      return;
    }
    if (makingOffer.current || pc.signalingState !== 'stable') return;
    makingOffer.current = true;
    try {
      const offer = await pc.createOffer({ iceRestart: true });
      await pc.setLocalDescription(offer);
      socket.emit('call:signal', { callId, data: { sdp: pc.localDescription } });
    } catch {
      // tried again on the next state change / reconnect
    } finally {
      makingOffer.current = false;
    }
  };

  const flushIce = async () => {
    const pc = pcRef.current;
    if (!pc || !pc.remoteDescription) return;
    for (const c of pendingIce.current.splice(0)) await pc.addIceCandidate(c).catch(() => undefined);
  };

  // ---- more people -------------------------------------------------------
  const say = (text: string, ms = 2500) => {
    setNotice(text);
    setTimeout(() => setNotice((n) => (n === text ? '' : n)), ms);
  };
  // Who is in the call, from the server. joining: we just got in, so we call the others.
  const takeParty = (d: Party, joining = false) => {
    if (d.callId !== callIdRef.current) return;
    const was = partyRef.current;
    partyRef.current = d;
    setParty(d);
    mesh.current.me = d.you;
    const others = d.people.filter((p) => p.id !== d.you && p.state === 'in');
    const partner = d.pair?.includes(d.you) ? d.pair.find((id) => id !== d.you) : undefined;
    // The other one of the two who started has left: their connection is done, the rest go on.
    if (!partner && pcRef.current) {
      pcRef.current.onconnectionstatechange = pcRef.current.oniceconnectionstatechange = null;
      pcRef.current.close();
      pcRef.current = null;
      remoteRef.current = null;
      pendingIce.current = [];
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      reconnectTimer.current = null;
      if (iceRestartTimer.current) clearTimeout(iceRestartTimer.current);
      iceRestartTimer.current = null;
      setReconnecting(false);
      setRemoteHasVideo(false);
      setRemoteSharing(false);
      setRoomId(null);
    }
    const ids = others.map((p) => p.id).filter((id) => id !== partner);
    mesh.current.keepOnly(ids);
    if (joining) mesh.current.join(ids);
    if (was || !joining) {
      const before = (was?.people || []).filter((p) => p.state === 'in');
      const came = was ? others.filter((p) => !before.some((x) => x.id === p.id)) : [];
      const left = before.filter((p) => p.id !== d.you && !others.some((x) => x.id === p.id));
      if (came.length) say(`${came.map((p) => firstName(p.name)).join(', ')} joined`);
      else if (left.length) say(`${left.map((p) => firstName(p.name)).join(', ')} left`);
    }
  };
  const takePartyRef = useRef(takeParty);
  takePartyRef.current = takeParty;
  meshChanged.current = () => {
    redraw((n) => n + 1);
    // An added person's call begins with the first person they reach.
    if (roleRef.current === 'added' && phaseRef.current === 'connecting' && mesh.current.peers().some((p) => p.state === 'up')) {
      if (connectTimer.current) clearTimeout(connectTimer.current);
      connectTimer.current = null;
      startedAt.current = Date.now();
      setPhase('active');
    }
  };
  const addPeople = (ids: number[]) =>
    new Promise<string>((resolve) => {
      const socket = getChatSocket();
      if (!callIdRef.current || !socket?.connected) return resolve("Couldn't add them — check the internet.");
      const t = setTimeout(() => resolve("Couldn't add them — try again."), 12000);
      socket.emit('call:add', { callId: callIdRef.current, userIds: ids }, (r: any) => {
        clearTimeout(t);
        if (r?.ok && r.busy?.length) say(`${r.busy.join(', ')} — on another call`, 3500);
        resolve(r?.ok ? '' : r?.error || "Couldn't add them.");
      });
    });

  // ---- starting a call -------------------------------------------------
  const startCall = useCallback(
    async (d: StartCallDetail) => {
      if (phaseRef.current !== 'idle') return;
      const socket = connectChatSocket(token);
      setPeer(d.peer);
      setRoomId(d.roomId);
      setKind(d.kind);
      setNotice('');
      setPhase('outgoing');
      try {
        localRef.current = await getMedia(d.kind);
        if (d.kind === 'video' && !localRef.current.getVideoTracks().length) setCameraOff(true);
        if (localVideo.current) localVideo.current.srcObject = localRef.current;
        // Like a phone call: ear speaker for audio, loudspeaker for video.
        if (await startCallAudio(d.kind === 'video')) setSpeaker(d.kind === 'video');
      } catch (e: any) {
        return cleanup(e.message);
      }
      socket.emit('call:invite', { roomId: d.roomId, kind: d.kind, v: CALL_V }, (r: any) => {
        if (!r?.ok) return cleanup(r?.error || "Couldn't start the call.");
        callIdRef.current = r.callId;
        roleRef.current = 'caller';
        ringer.current.start('outgoing');
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [token]
  );

  useEffect(() => {
    const on = (e: Event) => startCall((e as CustomEvent<StartCallDetail>).detail);
    window.addEventListener('credence:start-call', on);
    return () => window.removeEventListener('credence:start-call', on);
  }, [startCall]);

  // ---- socket events ---------------------------------------------------
  useEffect(() => {
    const socket = connectChatSocket(token);
    const onIncoming = (d: { callId: string; roomId?: number; kind: Kind; from: Peer; people?: Peer[] }) => {
      // Already showing "Connecting…" for this call (answered from its notification): go on with it.
      const warm = !!warmMedia.current && warmMedia.current.callId === d.callId && callIdRef.current === d.callId && !pcRef.current;
      if (phaseRef.current !== 'idle' && !warm) return; // already in a call — server marks us busy anyway
      if (warmTimer.current) clearTimeout(warmTimer.current);
      warmTimer.current = null;
      callIdRef.current = d.callId;
      roleRef.current = d.people ? 'added' : 'callee';
      setAskedBy(d.people || null);
      setPeer(d.from);
      setRoomId(Number(d.roomId) || null);
      setKind(d.kind);
      setNotice('');
      if (!warm) setPhase('incoming');
      // Rings here now: the phone's own call screen isn't needed — unless
      // the app is in the background (then that screen keeps ringing).
      cancelIncomingCallScreen(d.callId, true);
      const p = pendingAnswer.current;
      if (p && p.callId === d.callId && Date.now() - p.at < 60_000) {
        pendingAnswer.current = null;
        setTimeout(() => acceptRef.current(d.kind), 0);
        return;
      }
      ringer.current.start('incoming');
    };
    const onAccepted = async (d: { callId: string }) => {
      if (d.callId !== callIdRef.current || roleRef.current !== 'caller' || pcRef.current) return;
      ringer.current.stop();
      setPhase('connecting');
      const pc = await makePc(d.callId);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit('call:signal', { callId: d.callId, data: { sdp: pc.localDescription } });
    };
    const onParty = (d: Party) => {
      // Not before our own answer is through (its reply brings the first list).
      if (roleRef.current === 'added' && !partyRef.current) return;
      takePartyRef.current(d);
    };
    const onSignal = async (d: { callId: string; from?: number; data: any }) => {
      if (d.callId !== callIdRef.current) return;
      if (d.from) {
        if (typeof d.data?.react !== 'string') return mesh.current.signal(d.from, d.data);
        const who = partyRef.current?.people.find((p) => p.id === d.from);
        if (who && CALL_REACTIONS.includes(d.data.react)) fly(d.data.react, firstName(who.name));
        return;
      }
      const pc = pcRef.current;
      if (!pc) return;
      if (d.data?.restart) {
        if (roleRef.current === 'caller') void restartIce();
        return;
      }
      if (typeof d.data?.react === 'string') {
        if (CALL_REACTIONS.includes(d.data.react)) fly(d.data.react, peerNameRef.current.split(/\s+/)[0]);
        return;
      }
      if (typeof d.data?.screen === 'boolean') {
        // The other person started / stopped sharing their screen.
        setRemoteSharing(d.data.screen);
        if (!d.data.screen && kindRef.current !== 'video') setRemoteHasVideo(false);
        return;
      }
      if (d.data?.sdp) {
        // Both of us changing the call at once: the caller's offer wins.
        if (d.data.sdp.type === 'offer' && (makingOffer.current || pc.signalingState !== 'stable') && roleRef.current === 'caller') return;
        await pc.setRemoteDescription(d.data.sdp);
        if (d.data.sdp.type === 'offer') {
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socket.emit('call:signal', { callId: d.callId, data: { sdp: pc.localDescription } });
        }
        await flushIce();
      } else if (d.data?.candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(d.data.candidate).catch(() => undefined);
        else pendingIce.current.push(d.data.candidate);
      }
    };
    const onEnded = (d: { callId: string; reason: string }) => {
      if (d.callId !== callIdRef.current) return;
      cleanup(ENDED_TEXT[d.reason] || 'Call ended');
    };
    const onTaken = (d: { callId: string }) => {
      if (d.callId !== callIdRef.current) return;
      cleanup('Answered on another device');
    };
    // The other side's connection dropped / is back (CallRoutes.ts).
    const onPeerAway = (d: { callId: string }) => {
      if (d.callId === callIdRef.current && phaseRef.current === 'active') setReconnecting(true);
    };
    // Media still flowing (only the signalling dropped): nothing to redo.
    const mediaUp = () => {
      const pc = pcRef.current;
      return !!pc && (pc.connectionState === 'connected' || pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed');
    };
    const onPeerBack = (d: { callId: string }) => {
      if (d.callId !== callIdRef.current) return;
      if (mediaUp()) return setReconnecting(false);
      if (roleRef.current === 'caller' && pcRef.current) void restartIce();
    };
    // Our own socket came back after a drop: tell the server we're still in
    // the call, then get the media going again.
    const onReconnect = () => {
      const callId = callIdRef.current;
      if (!callId || phaseRef.current === 'idle' || phaseRef.current === 'incoming') return;
      // Answered from the notification, not accepted yet: the first connect announces it instead.
      if (warmMedia.current && !pcRef.current) return void socket.emit('call:announce');
      socket.emit('call:rejoin', { callId }, (r: any) => {
        if (callId !== callIdRef.current) return;
        if (!r?.ok) return cleanup(ENDED_TEXT.disconnected);
        if (r.party) {
          takePartyRef.current(r.party);
          mesh.current.poke();
          if (!pcRef.current) return;
        }
        // Accepted while we were offline: start the media now.
        if (roleRef.current === 'caller' && r.state === 'active' && !pcRef.current) return void onAccepted({ callId });
        if (mediaUp()) setReconnecting(false);
        else if (pcRef.current) void restartIce();
      });
    };
    socket.on('connect', onReconnect);
    socket.on('call:peer-away', onPeerAway);
    socket.on('call:peer-back', onPeerBack);
    socket.on('call:incoming', onIncoming);
    socket.on('call:accepted', onAccepted);
    socket.on('call:signal', onSignal);
    socket.on('call:party', onParty);
    socket.on('call:ended', onEnded);
    socket.on('call:taken', onTaken);
    return () => {
      socket.off('connect', onReconnect);
      socket.off('call:peer-away', onPeerAway);
      socket.off('call:peer-back', onPeerBack);
      socket.off('call:incoming', onIncoming);
      socket.off('call:accepted', onAccepted);
      socket.off('call:signal', onSignal);
      socket.off('call:party', onParty);
      socket.off('call:ended', onEnded);
      socket.off('call:taken', onTaken);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    if (phase === 'idle') return setOverLock(false);
    let on = true;
    void callOverLockScreen().then((l) => {
      if (!on) return;
      setOverLock(l);
      if (l) setMini(false);
    });
    return () => {
      on = false;
    };
  }, [phase]);

  // Call timer.
  useEffect(() => {
    if (phase !== 'active') return;
    const t = setInterval(() => startedAt.current && setSeconds(Math.floor((Date.now() - startedAt.current) / 1000)), 1000);
    return () => clearInterval(t);
  }, [phase]);

  // ---- who is on the screen ----------------------------------------------
  const partnerId = party ? (party.pair?.includes(party.you) ? party.pair.find((id) => id !== party.you) : undefined) : peer?.id;
  const tiles: CallTile[] = (party?.people || [])
    .filter((p) => p.id !== party!.you)
    .map((p) => {
      if (p.id === partnerId) return { ...p, stream: remoteRef.current, video: (kind === 'video' || remoteSharing) && remoteHasVideo, sharing: remoteSharing, link: reconnecting ? 'lost' : 'up' };
      const m = mesh.current.get(p.id);
      return { ...p, stream: m?.stream || null, video: !!m && (kind === 'video' || m.sharing) && m.hasVideo, sharing: !!m?.sharing, link: m?.state || 'connecting' };
    });
  // One other person, really in: the plain two-person screen, whichever connection they are on.
  const only = tiles.length === 1 && tiles[0].state === 'in' ? tiles[0] : null;
  const many = !!party && !only;
  // Who the minimized window shows (and the plain screen, when it isn't the first partner).
  const lead = tiles.find((t) => t.id === partnerId) || tiles.find((t) => t.state === 'in' && t.video) || tiles.find((t) => t.state === 'in') || null;
  const shownPeer: Peer | null = lead || peer;
  const leadStream = party && lead && lead.id !== partnerId ? lead.stream : remoteRef.current;
  const leadHasVideo = party && lead ? lead.video : remoteHasVideo;
  const leadSharing = party && lead ? lead.sharing : remoteSharing;
  const inCall = party ? tiles.filter((t) => t.state === 'in').length + 1 : 2;
  const connectedPcs = () => [...(pcRef.current ? [pcRef.current] : []), ...mesh.current.pcs()];

  // Nobody reachable for a while: our own network is gone, the call is over.
  const alone = !!party && phase === 'active' && tiles.some((t) => t.state === 'in') && !tiles.some((t) => t.state === 'in' && t.link === 'up');
  useEffect(() => {
    if (!alone) return;
    const t = setTimeout(() => {
      if (callIdRef.current) getChatSocket()?.emit('call:end', { callId: callIdRef.current });
      cleanup(ENDED_TEXT.disconnected);
    }, RECONNECT_GIVE_UP_MS);
    return () => clearTimeout(t);
  }, [alone, cleanup]);
  // The more people, the smaller the picture each of them is sent.
  const upCount = tiles.filter((t) => t.link === 'up' && t.state === 'in').length;
  useEffect(() => {
    if (party) void fitVideo(connectedPcs(), screenTrackRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!party, upCount, sharing, cameraNo]);

  // Keep the local preview attached as the screen changes.
  useEffect(() => {
    if (localVideo.current && localRef.current && localVideo.current.srcObject !== localRef.current) localVideo.current.srcObject = localRef.current;
    if (remoteVideo.current && leadStream && remoteVideo.current.srcObject !== leadStream) remoteVideo.current.srcObject = leadStream;
    if (remoteAudio.current && remoteRef.current && remoteAudio.current.srcObject !== remoteRef.current) remoteAudio.current.srcObject = remoteRef.current;
  });

  // Opened from the phone's call screen: Accept answers that call when it
  // rings here (the server announces it again once the socket is up).
  useEffect(() => {
    const take = (d: { callId: string; action: 'accept' | 'open'; kind?: Kind } | null) => {
      if (!d) return;
      if (d.action === 'accept') {
        // Already ringing here (app was in the background): answer now.
        if (phaseRef.current === 'incoming' && callIdRef.current === d.callId) return void acceptRef.current();
        pendingAnswer.current = { callId: d.callId, at: Date.now() };
        // Web app opened by the notification tap: "Connecting…" now, the microphone
        // and the connection's servers asked for at the same time as the socket connects.
        if (d.kind && phaseRef.current === 'idle') {
          callIdRef.current = d.callId;
          roleRef.current = 'callee';
          setPeer(null);
          setKind(d.kind);
          setNotice('');
          setPhase('connecting');
          void iceServers();
          warmMedia.current = { callId: d.callId, kind: d.kind, media: getMedia(d.kind).catch(() => null) };
          warmTimer.current = setTimeout(() => {
            if (callIdRef.current === d.callId && !pcRef.current) cleanup('This call has ended.');
          }, 15000);
        }
      }
      getChatSocket()?.emit('call:announce');
    };
    void takePendingCall().then(take);
    return onCallAction(take);
  }, []);

  // ---- actions ---------------------------------------------------------
  const accept = async (k: Kind = kind) => {
    const callId = callIdRef.current;
    if (!callId) return;
    ringer.current.stop();
    setPhase('connecting');
    try {
      const w = warmMedia.current;
      warmMedia.current = null;
      const warm = w && w.callId === callId && w.kind === k ? await w.media : null;
      if (w && !warm) void w.media.then((s) => s?.getTracks().forEach((t) => t.stop()));
      localRef.current = warm || (await getMedia(k));
      if (k === 'video' && !localRef.current.getVideoTracks().length) setCameraOff(true);
      if (await startCallAudio(k === 'video')) setSpeaker(k === 'video');
    } catch (e: any) {
      getChatSocket()?.emit('call:decline', { callId });
      return cleanup(e.message);
    }
    const added = roleRef.current === 'added';
    if (added) {
      if (connectTimer.current) clearTimeout(connectTimer.current);
      connectTimer.current = setTimeout(() => {
        if (callIdRef.current !== callId || phaseRef.current === 'active') return;
        getChatSocket()?.emit('call:end', { callId });
        cleanup(hasTurnRef.current ? ENDED_TEXT.failed : ENDED_TEXT['failed-no-turn']);
      }, CONNECT_TIMEOUT_MS);
    } else await makePc(callId);
    getChatSocket()?.emit('call:accept', { callId, v: CALL_V }, (r: any) => {
      if (!r?.ok) return callIdRef.current === callId ? cleanup(r?.error || 'This call has ended.') : undefined;
      if (r.party) takePartyRef.current(r.party, true);
    });
  };
  acceptRef.current = (k?: Kind) => void accept(k);
  const decline = () => {
    if (callIdRef.current) getChatSocket()?.emit('call:decline', { callId: callIdRef.current });
    cleanup();
  };
  const hangUp = () => {
    // Still waiting for the call to arrive after the notification tap: that is a decline.
    if (callIdRef.current && warmMedia.current && !pcRef.current) {
      getChatSocket()?.emit('call:decline', { callId: callIdRef.current });
      return cleanup();
    }
    if (callIdRef.current) getChatSocket()?.emit('call:end', { callId: callIdRef.current });
    cleanup(phase === 'outgoing' ? 'Call cancelled' : 'Call ended');
  };
  const hangUpRef = useRef(hangUp);
  hangUpRef.current = hangUp;
  // Hang up on the "Call in progress" notification (app left mid-call).
  useEffect(
    () =>
      onCallHangup(() => {
        if (callIdRef.current) hangUpRef.current();
      }),
    []
  );
  // Back on screen (e.g. an iPhone Home Screen app opened from its call
  // notification — iOS keeps the old connection looking alive while the app
  // sleeps): ask whether a call is ringing for us, so it rings here.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible' && phaseRef.current === 'idle') getChatSocket()?.emit('call:announce');
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // The app came on screen while the phone's call screen rang: ring here.
  useEffect(
    () =>
      onRingHandover(() => {
        if (phaseRef.current === 'incoming') ringer.current.start('incoming');
      }),
    []
  );
  const toggleMute = () => {
    const next = !muted;
    localRef.current?.getAudioTracks().forEach((t) => (t.enabled = !next));
    setMuted(next);
  };
  const toggleSpeaker = async () => {
    const next = !speaker;
    if (await setCallSpeaker(next)) setSpeaker(next);
  };
  const toggleCamera = () => {
    const next = !cameraOff;
    localRef.current?.getVideoTracks().forEach((t) => (t.enabled = !next));
    setCameraOff(next);
  };

  const react = (emoji: string) => {
    if (!callIdRef.current) return;
    getChatSocket()?.emit('call:signal', { callId: callIdRef.current, data: { react: emoji } });
    fly(emoji, 'You');
    setPanel('');
  };
  // Another microphone in the place of the one in use, for everyone in the call.
  const putMic = async (old: MediaStreamTrack, fresh: MediaStreamTrack) => {
    const stream = localRef.current;
    fresh.enabled = !mutedRef.current;
    try {
      await pcRef.current?.getSenders().find((x) => x.track === old)?.replaceTrack(fresh);
    } catch (e) {
      fresh.stop();
      throw e;
    }
    await mesh.current.replace(old, fresh);
    fresh.enabled = !mutedRef.current;
    stream?.removeTrack(old);
    stream?.addTrack(fresh);
    old.stop();
  };
  const micProblem = useMicWatch(phase === 'outgoing' || phase === 'connecting' || phase === 'active', localRef, putMic);
  const soundBlocked = useCallSound(phase === 'active');
  // Noise cancellation on / off: browsers can't change it on an open
  // microphone, so a second one is opened and takes the first one's place in
  // the call (replaceTrack). "exact": without it the new one just shares the
  // open microphone's settings and nothing changes. If it can't be opened the first one stays as it is.
  const toggleNoise = async () => {
    const stream = localRef.current;
    const old = stream?.getAudioTracks()[0];
    if (!stream || !old || noiseBusy) return;
    const next = !noise;
    setNoiseBusy(true);
    try {
      const fresh = (await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: { exact: next } }, video: false })).getAudioTracks()[0];
      if (localRef.current !== stream) return fresh.stop(); // the call ended meanwhile
      await putMic(old, fresh);
      setNoise(next);
    } catch {
      setNotice("Couldn't change noise cancellation.");
      setTimeout(() => setNotice(''), 2500);
    } finally {
      setNoiseBusy(false);
    }
  };

  // ---- screen sharing -----------------------------------------------------------
  // The screen goes out like the camera does: in a video call it takes the
  // camera's place on the same sender (replaceTrack, nothing renegotiated);
  // in an audio call it is added as a video track and the call is renegotiated.
  // Stopping puts the camera back / removes the track. The picture goes
  // straight to the other person, as the rest of the call does.
  const shareSupported = canCaptureScreen();
  const askingRef = useRef(false);
  const renegotiate = async () => {
    const pc = pcRef.current;
    const callId = callIdRef.current;
    if (!pc || !callId || makingOffer.current) return;
    makingOffer.current = true;
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      getChatSocket()?.emit('call:signal', { callId, data: { sdp: pc.localDescription } });
    } finally {
      makingOffer.current = false;
    }
  };
  const stopShare = async () => {
    const pc = pcRef.current;
    const track = screenTrackRef.current;
    const saved = shareSavedRef.current;
    screenTrackRef.current = null;
    shareSavedRef.current = null;
    track?.stop();
    setSharing(false);
    await mesh.current.stopScreen();
    if (pc && saved) {
      if (saved.added) {
        try {
          pc.removeTrack(saved.added);
        } catch {
          // already gone
        }
        await renegotiate().catch(() => undefined);
      } else {
        const sender = pc.getSenders().find((x) => x.track === track || x.track?.kind === 'video');
        await sender?.replaceTrack(saved.camera).catch(() => undefined);
        void keepSharp(sender, false);
      }
    }
    if (pc && callIdRef.current) getChatSocket()?.emit('call:signal', { callId: callIdRef.current, data: { screen: false } });
  };
  const startShare = async () => {
    const pc = pcRef.current;
    if ((!pc && !partyRef.current) || !callIdRef.current || screenTrackRef.current) return;
    if (askingRef.current) return;
    askingRef.current = true;
    const track = await captureScreen(many ? '' : shownPeer?.name || '').finally(() => (askingRef.current = false));
    if (!track) return; // the person closed the picker
    // The call ended while the phone was asking.
    if (!callIdRef.current) return track.stop();
    screenTrackRef.current = track;
    track.onended = () => void stopShare();
    setSharing(true);
    await mesh.current.shareScreen(track);
    if (!pc || pc !== pcRef.current) return;
    const sender = pc.getSenders().find((x) => x.track?.kind === 'video');
    if (sender) {
      shareSavedRef.current = { camera: sender.track, added: null };
      await sender.replaceTrack(track);
      void keepSharp(sender, true);
    } else {
      shareSavedRef.current = { camera: null, added: pc.addTrack(track, localRef.current || new MediaStream([track])) };
      await renegotiate();
      void keepSharp(shareSavedRef.current?.added || undefined, true);
    }
    getChatSocket()?.emit('call:signal', { callId: callIdRef.current, data: { screen: true } });
  };

  // Front <-> back camera. Many phones can't open both at once, so the old
  // camera is let go first; the new picture replaces the old one in the call
  // without renegotiating (RTCRtpSender.replaceTrack).
  const switchCamera = async () => {
    const stream = localRef.current;
    if (!stream || switching) return;
    const old = stream.getVideoTracks()[0];
    const next = facingRef.current === 'user' ? 'environment' : 'user';
    const sender = pcRef.current?.getSenders().find((x) => x.track === old || x.track?.kind === 'video');
    const open = (f: 'user' | 'environment', exact: boolean) =>
      navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: exact ? { exact: f } : f, width: { ideal: 640 }, height: { ideal: 480 } },
      });
    setSwitching(true);
    try {
      old?.stop();
      let fresh: MediaStream;
      let got: 'user' | 'environment' = next;
      try {
        fresh = await open(next, true);
      } catch {
        try {
          fresh = await open(next, false);
        } catch {
          // No other camera: put the one we had back.
          fresh = await open(facingRef.current, false);
          got = facingRef.current;
          setNotice('This phone has only one camera.');
          setTimeout(() => setNotice(''), 2500);
        }
      }
      const track = fresh.getVideoTracks()[0];
      if (!track) return;
      track.enabled = !cameraOff;
      if (old) stream.removeTrack(old);
      stream.addTrack(track);
      if (sender) await sender.replaceTrack(track);
      else pcRef.current?.addTrack(track, stream);
      if (old) await mesh.current.replace(old, track);
      setCameraNo((n) => n + 1);
      if (localVideo.current) {
        localVideo.current.srcObject = null;
        localVideo.current.srcObject = stream;
      }
      setFacing(got);
    } catch {
      setNotice("Couldn't switch the camera.");
      setTimeout(() => setNotice(''), 2500);
    } finally {
      setSwitching(false);
    }
  };

  // Android picture-in-picture on / off (AppActivity via CallAudioPlugin).
  useEffect(() => onPictureInPicture(setPip), []);
  // Back on the full call screen makes it the small window, as its Minimize
  // button does (over the lock screen AppActivity takes Back itself).
  useBackButtonClose(!!phase && phase !== 'idle' && phase !== 'incoming' && !mini && !pip && !overLock, () => {
    setPanel('');
    setMini(true);
  });
  // A call that starts ringing here is always shown full.
  useEffect(() => {
    if (phase === 'incoming') setMini(false);
  }, [phase]);

  // Leaving the page mid-call ends it cleanly.
  useEffect(() => {
    const bye = () => {
      if (callIdRef.current) getChatSocket()?.emit('call:end', { callId: callIdRef.current });
    };
    window.addEventListener('beforeunload', bye);
    return () => window.removeEventListener('beforeunload', bye);
  }, []);

  const net = useCallNetwork(connectedPcs, phase === 'active');
  // Only a call whose video fills the screen hides its buttons, and not under an open menu.
  // Tiles of three or more others leave the buttons their own room, and one still to answer needs them.
  const canHide = phase === 'active' && (many ? tiles.length === 2 && tiles.every((t) => t.state === 'in' && t.video) : leadHasVideo && (kind === 'video' || leadSharing)) && !panel && !mini && !pip && !adding;
  const shown = !canHide || controls;
  useEffect(() => {
    if (!canHide) return setControls(true);
    if (!controls) return;
    const t = setTimeout(() => {
      // Someone moving through the buttons with the keyboard keeps them.
      if (document.activeElement?.matches('[data-call-ui] :focus-visible')) return;
      setControls(false);
      setSelfBig(false);
    }, HIDE_AFTER_MS);
    return () => clearTimeout(t);
  }, [canHide, controls, touched]);
  const wake = () => {
    setControls(true);
    setTouched((n) => n + 1);
  };
  const lastMove = useRef(0);
  useEffect(() => {
    if (phase === 'idle') return;
    const onKey = (e: KeyboardEvent) => {
      wake();
      if (e.key === 'Escape') {
        setPanel('');
        setAdding(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase]);

  if (phase === 'idle') {
    return notice ? (
      <div className="fixed left-1/2 -translate-x-1/2 bottom-24 z-[9999] px-4 py-2.5 rounded-full bg-slate-900/90 text-white text-sm shadow-lg max-w-[90vw] text-center">
        {notice}
      </div>
    ) : null;
  }

  const showVideo = kind === 'video' || leadSharing;
  // One person's drop is said on their own tile when there are more.
  const trouble = party ? alone || (!!only && (only.link === 'lost' || only.away)) : reconnecting;
  const title = !many || !tiles.length ? shownPeer?.name || '' : tiles.length === 2 ? tiles.map((t) => firstName(t.name)).join(', ') : `${firstName(tiles[0].name)} +${tiles.length - 1}`;
  const addButton = canAdd && phase === 'active' && !overLock;
  const status =
    phase === 'outgoing'
      ? 'Ringing…'
      : phase === 'incoming'
      ? askedBy
        ? `added you to ${kind === 'video' ? 'a video' : 'an audio'} call`
        : `Incoming ${kind === 'video' ? 'video' : 'audio'} call`
      : phase === 'connecting'
      ? 'Connecting…'
      : trouble
      ? 'Reconnecting…'
      : clock(seconds);

  const roundBtn = 'w-14 h-14 rounded-full flex items-center justify-center shadow-lg transition-transform active:scale-95';

  const shareButton = canShare && shareSupported && phase === 'active' && !overLock;
  // Six in the row (a video call on a phone): a little smaller, so they fit a narrow one.
  const six = kind === 'video' && speakerChoice && shareButton;

  // A round button of the bottom row.
  const control = (label: string, on: boolean, onClick: () => void, icon: React.ReactNode, cls?: string) => (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      aria-label={label}
      title={label}
      className={`${six ? 'w-[46px] h-[46px]' : 'w-[50px] h-[50px]'} rounded-full flex items-center justify-center transition-transform active:scale-95 ${cls || (on ? 'bg-white text-[#17120f]' : 'bg-white/[0.12] hover:bg-white/20')}`}
    >
      {icon}
    </button>
  );
  const menuRow = 'w-full min-h-[52px] px-3 flex items-center gap-3.5 rounded-2xl text-left text-[15px] hover:bg-white/10 disabled:opacity-60';

  // ---- minimized: the floating window ------------------------------------
  const videoShown = showVideo && phase === 'active' && leadHasVideo;
  // Seeing the other one's screen on a wide window: the name and notes go to the left, off a phone's tall picture.
  const aside = leadSharing && !many && videoShown;
  const miniW = showVideo ? 120 : 216;
  const miniH = showVideo ? 172 : 64;
  const clampMini = (x: number, y: number) => {
    const m = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    return { x: Math.min(Math.max(m, x), vw - miniW - m), y: Math.min(Math.max(m + 48, y), vh - miniH - 88) };
  };
  const pos = clampMini(miniPos?.x ?? window.innerWidth, miniPos?.y ?? 72);
  const miniHandlers = mini
    ? {
        onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
          if ((e.target as Element).closest('button')) return;
          miniDrag.current = { sx: e.clientX, sy: e.clientY, ox: pos.x, oy: pos.y, moved: false };
          e.currentTarget.setPointerCapture(e.pointerId);
        },
        onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
          const d = miniDrag.current;
          if (!d) return;
          const dx = e.clientX - d.sx;
          const dy = e.clientY - d.sy;
          if (!d.moved && Math.abs(dx) + Math.abs(dy) < 8) return;
          d.moved = true;
          setMiniPos(clampMini(d.ox + dx, d.oy + dy));
        },
        onPointerUp: () => {
          const d = miniDrag.current;
          miniDrag.current = null;
          if (!d) return;
          // A tap opens the call again; a drag settles on the nearer side.
          if (!d.moved) {
            openedAt.current = Date.now();
            return setMini(false);
          }
          setMiniPos((p) => {
            const cur = p || pos;
            return clampMini(cur.x + miniW / 2 < window.innerWidth / 2 ? 0 : window.innerWidth, cur.y);
          });
        },
        onPointerCancel: () => {
          miniDrag.current = null;
        }
      }
    : {};

  const rootClass = pip
    ? 'fixed inset-0 z-[9999] bg-black text-white overflow-hidden'
    : mini
    ? 'fixed z-[9999] rounded-2xl overflow-hidden shadow-2xl ring-1 ring-white/25 call-bg text-white touch-none select-none cursor-pointer'
    : 'fixed inset-0 z-[9999] call-bg text-white flex flex-col';
  const rootStyle: React.CSSProperties | undefined = mini && !pip ? { left: pos.x, top: pos.y, width: miniW, height: miniH } : undefined;
  const compact = pip || mini;
  const wakeIfShown = () => {
    if (shown) setTouched((n) => n + 1);
  };

  return createPortal(
    <div className={rootClass} style={rootStyle} role="dialog" aria-label={mini ? 'Call (minimized) — tap to open' : 'Call'}
      data-call-ui=""
      onPointerDownCapture={wakeIfShown}
      onPointerMoveCapture={(e) => {
        if (e.pointerType !== 'mouse' || !canHide || Date.now() - lastMove.current < 500) return;
        lastMove.current = Date.now();
        wake();
      }}
      {...miniHandlers}>
      {!pip && !videoShown && !many && <CallBackdrop userId={shownPeer?.id} token={token} />}
      {!compact && <StatusIconsFor layer={STATUS_LAYER.overlay} icons="white" />}
      <audio ref={remoteAudio} data-call-sound autoPlay playsInline />
      {party && mesh.current.peers().map((p) => <CallAudio key={p.id} stream={p.stream} />)}
      {showVideo && (!many || compact) && (
        <>
          <video
            ref={remoteVideo}
            autoPlay
            playsInline
            // The voice comes from <audio> above, always: with both on, it was heard twice in a video call.
            muted
            className={`absolute inset-0 w-full h-full pointer-events-none ${leadSharing ? 'object-contain bg-black' : 'object-cover'} ${videoShown ? 'opacity-100' : 'opacity-0'}`}
          />
        </>
      )}

      {/* The bare picture: a tap shows / hides the buttons, or closes what is open above them. */}
      {!compact && phase !== 'incoming' && (
        <div
          className="absolute inset-0"
          data-testid="call-tap"
          onClick={() => {
            // The click of the tap that opened the small window lands here too.
            if (Date.now() - openedAt.current < 500) return;
            if (panel) return setPanel('');
            if (!canHide) return;
            if (shown) setSelfBig(false);
            setControls(!shown);
          }}
        />
      )}
      {/* Above the tap layer: the tiles let taps through, their own buttons don't. */}
      {many && !compact && phase === 'active' && (
        <CallTiles
          token={token}
          tiles={tiles}
          me={{ id: party!.you, name: party!.people.find((p) => p.id === party!.you)?.name || 'You', stream: localRef.current, video: kind === 'video' && !cameraOff, mirror: facing === 'user', muted, canFlip: kind === 'video' && !cameraOff, switching }}
          meKey={`me-${cameraNo}`}
          controls={shown}
          selfFloats={kind === 'video'}
          canAdd={!!addButton}
          onRing={(id) => void addPeople([id]).then((e) => e && say(e, 3500))}
          onDrop={(id) => callIdRef.current && getChatSocket()?.emit('call:drop', { callId: callIdRef.current, userId: id })}
          onFlip={() => void switchCamera()}
        />
      )}
      {!compact && (many ? tiles.length <= 2 : videoShown) && <div className={`absolute inset-x-0 top-0 h-36 ${aside ? 'md:hidden' : ''} bg-gradient-to-b from-black/60 to-transparent pointer-events-none transition-opacity ${shown ? '' : 'opacity-0'}`} />}
      {kind === 'video' && phase !== 'incoming' && (
        <SelfView
          videoRef={localVideo}
          hidden={compact || (many && tiles.length > 2)}
          mirror={facing === 'user'}
          cameraOff={cameraOff}
          big={selfBig}
          controls={shown}
          switching={switching}
          onTap={() => {
            setPanel('');
            setSelfBig(!selfBig);
            wake();
          }}
          onFlip={() => void switchCamera()}
        />
      )}
      {!compact && <FlyingReactions items={flying} onDone={(id) => setFlying((f) => f.filter((x) => x.id !== id))} />}

      {compact ? (
        showVideo ? (
          <>
            {!videoShown && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-2 pointer-events-none">
                <UserAvatar
                  userId={shownPeer?.id}
                  name={shownPeer?.name || ''}
                  fallback={initials(shownPeer?.name || '')}
                  className={`${pip ? 'w-16 h-16 text-xl' : 'w-12 h-12 text-base'} border border-white/20`}
                  color="rgba(255,255,255,0.1)"
                />
                <div className="text-[11px] font-semibold text-center leading-tight line-clamp-2">{title}</div>
              </div>
            )}
            <div className="absolute top-0 inset-x-0 pt-1.5 pb-3 text-center text-[10.5px] font-semibold bg-gradient-to-b from-black/60 to-transparent pointer-events-none">
              <span className={trouble ? 'text-amber-300' : ''}>{status}</span>
            </div>
            {mini && !pip && (
              <button
                type="button"
                onClick={hangUp}
                aria-label="End call"
                className="absolute bottom-2 left-1/2 -translate-x-1/2 w-9 h-9 rounded-full bg-rose-600 hover:bg-rose-500 flex items-center justify-center shadow-lg"
              >
                <PhoneOff className="w-4 h-4" />
              </button>
            )}
          </>
        ) : (
          <div className="h-full flex items-center gap-2.5 pl-2.5 pr-2">
            <UserAvatar
              userId={shownPeer?.id}
              name={shownPeer?.name || ''}
              fallback={initials(shownPeer?.name || '')}
              className="w-10 h-10 text-sm border border-white/20 shrink-0"
              color="rgba(255,255,255,0.1)"
            />
            <div className="flex-1 min-w-0 pointer-events-none">
              <div className="text-[13px] font-semibold truncate">{title}</div>
              <div className={`text-[11px] ${trouble ? 'text-amber-300' : 'text-white/70'}`}>{status}</div>
            </div>
            {!pip && (
              <button
                type="button"
                onClick={hangUp}
                aria-label="End call"
                className="w-9 h-9 rounded-full bg-rose-600 hover:bg-rose-500 flex items-center justify-center shrink-0"
              >
                <PhoneOff className="w-4 h-4" />
              </button>
            )}
          </div>
        )
      ) : (
        <>
          {phase !== 'incoming' && (
            <div
              className={`absolute inset-x-0 z-10 px-3.5 flex items-center justify-between gap-3 pointer-events-none transition-all duration-200 ${shown ? '' : 'opacity-0 invisible -translate-y-4'}`}
              style={{ top: 'calc(var(--native-safe-area-inset-top, env(safe-area-inset-top, 0px)) + 14px)' }}
            >
              {overLock ? (
                <span className="w-11 h-11 shrink-0" />
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setPanel('');
                    setMini(true);
                  }}
                  aria-label="Minimize call"
                  title="Minimize"
                  className="w-11 h-11 shrink-0 rounded-full bg-[#17120f]/85 hover:bg-[#17120f] flex items-center justify-center pointer-events-auto"
                >
                  <Minimize2 className="w-5 h-5" />
                </button>
              )}
              <div className={`min-w-0 text-center drop-shadow ${aside ? 'md:text-left md:mr-auto' : ''}`}>
                <div className="text-lg font-semibold leading-tight truncate" data-testid="call-title">{title}</div>
                <div className={`text-sm flex items-center justify-center gap-1.5 ${aside ? 'md:justify-start' : ''} ${trouble ? 'text-amber-300 animate-pulse' : 'text-white/85'}`}>
                  {addButton && <NetworkBars small level={trouble ? 1 : net} />}
                  {status}
                  {many && <span>· {inCall} people</span>}
                </div>
              </div>
              {addButton ? (
                <button
                  type="button"
                  onClick={() => {
                    setPanel('');
                    setSelfBig(false);
                    setAdding(true);
                  }}
                  aria-label="Add people"
                  title="Add people"
                  className="w-11 h-11 shrink-0 rounded-full bg-[#F47920] hover:bg-[#ff8a33] flex items-center justify-center pointer-events-auto"
                >
                  <UserPlus className="w-5 h-5" />
                </button>
              ) : phase === 'active' ? (
                <NetworkBars level={trouble ? 1 : net} />
              ) : (
                <span className="w-11 h-11 shrink-0" />
              )}
            </div>
          )}
          <div className={`absolute inset-x-0 z-10 flex flex-col items-center gap-2 px-4 pointer-events-none ${aside ? 'md:items-start md:pl-[70px]' : ''}`} style={{ top: 'calc(var(--native-safe-area-inset-top, env(safe-area-inset-top, 0px)) + 78px)' }}>
            {(sharing || (many ? tiles.some((t) => t.sharing) : leadSharing)) && (
              <div className="flex items-center gap-2 rounded-full bg-black/60 text-white text-xs px-3 py-1.5 pointer-events-auto" data-testid="call-share-banner">
                <ScreenShare className="w-3.5 h-3.5" />
                {sharing ? "You're sharing your screen" : `${(many ? tiles.find((t) => t.sharing)?.name : shownPeer?.name) || 'They'} is sharing their screen`}
                {sharing && (
                  <button type="button" onClick={() => void stopShare()} className="underline font-semibold">
                    Stop
                  </button>
                )}
              </div>
            )}
            {phase === 'active' && net === 1 && !trouble && <div className="text-[13px] text-amber-300 bg-[#17120f]/85 rounded-full px-3.5 py-1">Weak network</div>}
            {soundBlocked && <div role="alert" data-testid="call-sound-blocked" className="text-[13px] text-amber-300 bg-[#17120f]/85 rounded-full px-3.5 py-1 text-center">{SOUND_BLOCKED}</div>}
            {micProblem && !muted && phase !== 'incoming' && <div role="alert" data-testid="call-mic-problem" className="max-w-md text-[13px] text-amber-300 bg-[#17120f]/85 rounded-2xl px-3.5 py-1.5 text-center">{micProblem}</div>}
            {notice && <div role="status" className="text-[13px] text-white bg-[#17120f]/85 rounded-full px-3.5 py-1 text-center">{notice}</div>}
          </div>

          <div className="relative flex-1 flex flex-col items-center justify-center gap-3 px-6 pointer-events-none">
            {!videoShown && !(many && phase === 'active') && (
              <UserAvatar
                userId={shownPeer?.id}
                name={shownPeer?.name || ''}
                fallback={initials(shownPeer?.name || '')}
                className={`w-32 h-32 text-4xl border border-white/20 ${phase === 'incoming' || phase === 'outgoing' ? 'animate-pulse' : ''}`}
                color="rgba(255,255,255,0.1)"
              />
            )}
            {phase === 'incoming' && (
              <>
                <div className="text-2xl font-semibold text-center drop-shadow">{shownPeer?.name}</div>
                <div className="text-sm drop-shadow text-white/70">{status}</div>
                {askedBy && (
                  <div className="flex flex-col items-center gap-1.5 text-sm text-white/85">
                    <div className="flex -space-x-2">
                      {askedBy.slice(0, 7).map((p) => (
                        <UserAvatar key={p.id} userId={p.id} name={p.name} token={token} className="w-10 h-10 text-xs ring-2 ring-slate-900 rounded-full" />
                      ))}
                    </div>
                    {askedBy.length} people in the call
                  </div>
                )}
              </>
            )}
          </div>

          {phase === 'incoming' ? (
            <div className="relative pt-4 px-2 flex items-start justify-center gap-10" style={{ paddingBottom: 'max(3rem, calc(var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + 2rem))' }}>
              <button type="button" onClick={decline} className={`${roundBtn} bg-rose-600 hover:bg-rose-500`} aria-label="Decline">
                <PhoneOff className="w-6 h-6" />
              </button>
              <button type="button" onClick={() => void accept()} className={`${roundBtn} bg-emerald-500 hover:bg-emerald-400`} aria-label="Accept">
                {kind === 'video' ? <Video className="w-6 h-6" /> : <Phone className="w-6 h-6" />}
              </button>
            </div>
          ) : (
            <div
              className={`absolute z-30 left-1/2 -translate-x-1/2 w-[318px] max-w-[calc(100vw-16px)] flex flex-col items-center gap-2.5 pointer-events-none transition-all duration-200 ${shown ? '' : 'opacity-0 invisible translate-y-6'}`}
              style={{ bottom: 'calc(var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + 22px)' }}
            >
              {panel === 'menu' && (
                <div className="w-full pointer-events-auto" role="group" aria-label="More">
                  {canExtras && phase === 'active' && (
                    <div className="mb-2 rounded-full bg-[#17120f]/95 px-2.5 py-1 flex justify-between">
                      {CALL_REACTIONS.map((e) => (
                        <button key={e} type="button" onClick={() => react(e)} aria-label={`React ${e}`} className="w-11 h-11 text-[26px] leading-none rounded-full hover:bg-white/10 active:scale-90 transition-transform">
                          {e}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="rounded-[26px] bg-[#17120f]/95 p-2">
                    {canExtras && roomId && !many && !overLock && (
                      <button type="button" onClick={() => setPanel('message')} className={menuRow}>
                        <MessageSquareText className="w-[22px] h-[22px]" />
                        Send message
                      </button>
                    )}
                    <button type="button" role="switch" aria-checked={noise} disabled={noiseBusy} onClick={() => void toggleNoise()} className={menuRow}>
                      <AudioLines className="w-[22px] h-[22px]" />
                      Noise cancellation
                      <span className={`ml-auto relative w-[46px] h-[27px] rounded-full transition-colors ${noise ? 'bg-[#F47920]' : 'bg-white/25'}`}>
                        <i className={`absolute top-[3px] w-[21px] h-[21px] rounded-full bg-white transition-all ${noise ? 'left-[22px]' : 'left-[3px]'}`} />
                      </span>
                    </button>
                  </div>
                </div>
              )}
              {panel === 'message' && roomId && !many && (
                <div className="w-full pointer-events-auto">
                  <CallMessageBox
                    token={token}
                    roomId={roomId}
                    name={shownPeer?.name || ''}
                    onSent={() => {
                      setPanel('');
                      setNotice('Sent to chat');
                      setTimeout(() => setNotice((n) => (n === 'Sent to chat' ? '' : n)), 2000);
                    }}
                  />
                </div>
              )}
              <div className={`pointer-events-auto rounded-full bg-[#17120f]/90 py-[9px] flex items-center ${six ? 'px-[11px] gap-2 max-[355px]:gap-1' : 'px-3 gap-2.5'}`}>
                {control('More', !!panel, () => setPanel(panel ? '' : 'menu'), <Ellipsis className="w-6 h-6" />)}
                {speakerChoice && control(speaker ? 'Speaker' : 'Earpiece', speaker, toggleSpeaker, speaker ? <Volume2 className="w-6 h-6" /> : <Ear className="w-6 h-6" />)}
                {kind === 'video' && control(cameraOff ? 'Camera on' : 'Camera off', cameraOff, toggleCamera, cameraOff ? <VideoOff className="w-6 h-6" /> : <Video className="w-6 h-6" />)}
                {shareButton && control(sharing ? 'Stop sharing' : 'Share screen', sharing, () => void (sharing ? stopShare() : startShare()), sharing ? <ScreenShareOff className="w-6 h-6" /> : <ScreenShare className="w-6 h-6" />, sharing ? 'bg-[#F47920] text-white' : undefined)}
                {control(muted ? 'Unmute' : 'Mute', muted, toggleMute, muted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />)}
                {control('End', false, hangUp, <PhoneOff className="w-6 h-6" />, 'bg-rose-600 hover:bg-rose-500')}
              </div>
            </div>
          )}
          {adding && addButton && (
            <AddPeopleSheet
              token={token}
              inCall={party ? party.people.map((p) => p.id) : peer ? [peer.id] : []}
              room={(party?.max ?? 8) - (party?.people.length ?? 2)}
              max={party?.max ?? 8}
              onAdd={addPeople}
              onClose={() => setAdding(false)}
            />
          )}
        </>
      )}
    </div>,
    document.body
  );
};
