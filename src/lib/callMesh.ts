/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// The extra connections of a call people were added to (CallLayer.tsx,
// CallRoutes.ts call:add): one RTCPeerConnection to each person who isn't on
// the first connection of the two who started. That first one is CallLayer's
// own and is never touched here, so adding someone can't cut the talk.
//
// The one who joins calls everyone already in. After that either side may make
// an offer (a screen shared in an audio call, new network paths); when both do
// at once the one with the higher id gives way ("perfect negotiation").

export interface MeshPeer {
  id: number;
  stream: MediaStream;
  hasVideo: boolean;
  sharing: boolean;
  // connecting: never connected yet · lost: it dropped, being brought back
  state: 'connecting' | 'up' | 'lost';
}
interface Conn extends MeshPeer {
  pc: RTCPeerConnection | null;
  // Everything for one person runs in order, starting with making the connection.
  chain: Promise<unknown>;
  making: boolean;
  ignore: boolean;
  ice: RTCIceCandidateInit[];
  closed: boolean;
  retry: ReturnType<typeof setTimeout> | null;
  // The sender that carries my screen, and the camera picture it replaced (null: added for the screen).
  share: { sender: RTCRtpSender; camera: MediaStreamTrack | null; added: boolean } | null;
}
interface Options {
  iceServers: () => Promise<RTCIceServer[]>;
  local: () => MediaStream | null;
  send: (to: number, data: any) => void;
  onChange: () => void;
}

const RESTART_AFTER_MS = 2500;
const RESTART_EVERY_MS = 5000;

export class CallMesh {
  me = 0;
  private conns = new Map<number, Conn>();
  private screen: MediaStreamTrack | null = null;
  constructor(private o: Options) {}

  peers(): MeshPeer[] {
    return Array.from(this.conns.values());
  }
  get(id: number): MeshPeer | undefined {
    return this.conns.get(id);
  }
  pcs(): RTCPeerConnection[] {
    return Array.from(this.conns.values()).flatMap((c) => (c.pc && !c.closed ? [c.pc] : []));
  }

  // I just joined: call everyone who is in.
  join(ids: number[]) {
    for (const id of ids) {
      const c = this.open(id);
      this.run(c, () => {
        this.addTracks(c);
        return this.offer(c);
      });
    }
  }
  // Who is in now (without the person on CallLayer's own connection): the others' connections go.
  keepOnly(ids: number[]) {
    for (const id of Array.from(this.conns.keys())) if (!ids.includes(id)) this.drop(id);
  }
  // Back online: whoever isn't connected is tried again at once.
  poke() {
    for (const c of this.conns.values()) if (c.state !== 'up') void this.restart(c);
  }
  close() {
    for (const id of Array.from(this.conns.keys())) this.drop(id);
    this.screen = null;
  }

  signal(from: number, data: any) {
    if (!data) return;
    if (typeof data.screen === 'boolean') {
      const c = this.conns.get(from);
      if (!c) return;
      c.sharing = data.screen;
      // In an audio call their picture was only the screen.
      if (!data.screen && !this.o.local()?.getVideoTracks().length) c.hasVideo = c.stream.getVideoTracks().some((t) => t.readyState === 'live' && !t.muted);
      return this.o.onChange();
    }
    const c = this.conns.get(from) || (data.sdp?.type === 'offer' ? this.open(from) : null);
    if (!c) return;
    if (data.restart) return void this.restart(c);
    this.run(c, () => this.take(c, data));
  }

  // The microphone or camera was changed for another one.
  async replace(old: MediaStreamTrack, fresh: MediaStreamTrack) {
    await Promise.all(
      Array.from(this.conns.values()).map(async (c) => {
        if (c.share?.camera === old) c.share.camera = fresh;
        await c.pc?.getSenders().find((s) => s.track === old)?.replaceTrack(fresh).catch(() => undefined);
      })
    );
  }

  async shareScreen(track: MediaStreamTrack) {
    this.screen = track;
    await Promise.all(Array.from(this.conns.values()).filter((c) => c.state === 'up').map((c) => this.applyShare(c)));
  }
  async stopScreen() {
    this.screen = null;
    for (const c of this.conns.values()) {
      const s = c.share;
      c.share = null;
      if (!s || !c.pc) continue;
      if (s.added) {
        try {
          c.pc.removeTrack(s.sender);
        } catch {
          // already gone
        }
        this.run(c, () => this.offer(c));
      } else {
        await s.sender.replaceTrack(s.camera).catch(() => undefined);
        void keepSharp(s.sender, false);
      }
      this.o.send(c.id, { screen: false });
    }
  }

  // ---- inside -------------------------------------------------------------------
  private run(c: Conn, step: () => unknown) {
    c.chain = c.chain.then(() => (c.closed || !c.pc ? undefined : step())).catch(() => undefined); // one person's hiccup doesn't touch the rest
  }
  private drop(id: number) {
    const c = this.conns.get(id);
    if (!c) return;
    c.closed = true;
    if (c.retry) clearTimeout(c.retry);
    c.pc?.close();
    this.conns.delete(id);
  }
  private open(id: number): Conn {
    this.drop(id);
    const c: Conn = { id, stream: new MediaStream(), hasVideo: false, sharing: false, state: 'connecting', pc: null, chain: Promise.resolve(), making: false, ignore: false, ice: [], closed: false, retry: null, share: null };
    this.conns.set(id, c);
    c.chain = this.o.iceServers().then((iceServers) => {
      if (c.closed) return;
      const pc = (c.pc = new RTCPeerConnection({ iceServers }));
      pc.onicecandidate = (e) => e.candidate && this.o.send(id, { candidate: e.candidate.toJSON() });
      pc.ontrack = (e) => {
        takeTrack(c.stream, e.track);
        if (e.track.kind === 'video') c.hasVideo = true;
        this.o.onChange();
      };
      // Some WebViews only report the ICE state.
      pc.onconnectionstatechange = pc.oniceconnectionstatechange = () => this.stateOf(c);
    });
    this.o.onChange();
    return c;
  }
  private stateOf(c: Conn) {
    const pc = c.pc;
    if (!pc || c.closed) return;
    const up = pc.connectionState === 'connected' || pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed';
    const hard = pc.connectionState === 'failed' || pc.iceConnectionState === 'failed';
    if (hard || pc.iceConnectionState === 'disconnected') {
      if (c.state === 'up') c.state = 'lost';
      if (!c.retry) this.retryLater(c, hard ? 0 : RESTART_AFTER_MS);
    } else if (up && c.state !== 'up') {
      c.state = 'up';
      if (c.retry) clearTimeout(c.retry);
      c.retry = null;
      void voiceFirst(pc);
      // Someone came while I am sharing my screen: they get it too.
      if (this.screen && !c.share) void this.applyShare(c);
    } else return;
    this.o.onChange();
  }
  private retryLater(c: Conn, ms: number) {
    c.retry = setTimeout(() => {
      c.retry = null;
      if (c.closed || c.state === 'up') return;
      void this.restart(c);
      this.retryLater(c, RESTART_EVERY_MS);
    }, ms);
  }
  // New network paths: one side makes the offer, the other asks for it.
  private restart(c: Conn) {
    if (this.me > c.id) return this.o.send(c.id, { restart: true });
    this.run(c, () => this.offer(c, true));
  }
  private addTracks(c: Conn) {
    const local = this.o.local();
    const pc = c.pc!;
    for (const t of local?.getTracks() || []) if (!pc.getSenders().some((s) => s.track === t)) pc.addTrack(t, local!);
  }
  private async offer(c: Conn, iceRestart = false) {
    const pc = c.pc!;
    if (pc.signalingState !== 'stable') return;
    c.making = true;
    try {
      await pc.setLocalDescription(await pc.createOffer({ iceRestart }));
      this.o.send(c.id, { sdp: pc.localDescription });
    } finally {
      c.making = false;
    }
  }
  private async take(c: Conn, data: any) {
    const pc = c.pc!;
    if (data.sdp) {
      const clash = data.sdp.type === 'offer' && (c.making || pc.signalingState !== 'stable');
      c.ignore = clash && this.me < c.id;
      if (c.ignore) return;
      await pc.setRemoteDescription(data.sdp); // rolls my own offer back when we clashed
      if (data.sdp.type === 'offer') {
        this.addTracks(c);
        await pc.setLocalDescription(await pc.createAnswer());
        this.o.send(c.id, { sdp: pc.localDescription });
      }
      for (const i of c.ice.splice(0)) await pc.addIceCandidate(i).catch(() => undefined);
      // My camera when they have none (it had no place in their offer), or an offer of mine that gave way.
      if (data.sdp.type === 'offer' && pc.getTransceivers().some((t) => t.mid === null && t.sender.track)) await this.offer(c);
    } else if (data.candidate) {
      if (pc.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => undefined);
      else c.ice.push(data.candidate);
    }
  }
  // As in the two-person call: the screen takes the camera's place, or (audio call) is added.
  private async applyShare(c: Conn) {
    const track = this.screen;
    const pc = c.pc;
    if (!track || !pc || c.share) return;
    const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
    if (sender) {
      c.share = { sender, camera: sender.track, added: false };
      await sender.replaceTrack(track).catch(() => undefined);
      void keepSharp(sender, true);
    } else {
      c.share = { sender: pc.addTrack(track, this.o.local() || new MediaStream([track])), camera: null, added: true };
      this.run(c, () => this.offer(c));
      this.run(c, () => keepSharp(c.share?.sender, true));
    }
    this.o.send(c.id, { screen: true });
  }
}

// A picture that comes instead of an earlier one (a screen shared a second time in an audio call comes as a new
// track): the old, ended one must go, as a <video> keeps showing the first picture of its stream.
export function takeTrack(stream: MediaStream, track: MediaStreamTrack) {
  if (stream.getTracks().includes(track)) return;
  if (track.kind === 'video') for (const old of stream.getVideoTracks()) stream.removeTrack(old);
  stream.addTrack(track);
}

// A shared screen: sharp letters matter more than smooth movement, so when the network is slow it sends fewer
// pictures instead of smaller ones.
export async function keepSharp(sender: RTCRtpSender | undefined, on: boolean) {
  try {
    const p = sender?.getParameters() as (RTCRtpSendParameters & { degradationPreference?: string }) | undefined;
    if (!sender || !p?.encodings?.length) return;
    p.degradationPreference = on ? 'maintain-resolution' : 'balanced';
    await sender.setParameters(p);
  } catch {
    // an older browser decides by itself
  }
}

// On a slow line the voice goes first, the picture after it.
export async function voiceFirst(pc: RTCPeerConnection) {
  for (const s of pc.getSenders()) {
    if (s.track?.kind !== 'audio') continue;
    try {
      const p = s.getParameters();
      if (!p.encodings?.length) continue;
      p.encodings[0].priority = 'high';
      p.encodings[0].networkPriority = 'high';
      await s.setParameters(p);
    } catch {
      // an older browser: as it is
    }
  }
}

// Everyone sends to everyone, so the more people, the smaller each picture goes
// out. A shared screen keeps its size (text must stay readable).
export async function fitVideo(pcs: RTCPeerConnection[], screen: MediaStreamTrack | null) {
  const n = pcs.length;
  const [bits, scale] = n <= 1 ? [0, 1] : n === 2 ? [500_000, 1] : n <= 4 ? [300_000, 1.5] : [170_000, 2];
  for (const pc of pcs) {
    for (const s of pc.getSenders()) {
      if (s.track?.kind !== 'video') continue;
      try {
        const p = s.getParameters();
        if (!p.encodings?.length) continue;
        const mine = s.track === screen;
        if (bits) p.encodings[0].maxBitrate = mine ? 800_000 : bits;
        else delete p.encodings[0].maxBitrate;
        p.encodings[0].scaleResolutionDownBy = mine ? 1 : scale;
        await s.setParameters(p);
      } catch {
        // an older browser: the picture goes out as it is
      }
    }
  }
}
