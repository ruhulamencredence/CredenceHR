/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Calls on a computer: is there really a microphone? A PC without one often still lists an input (an empty jack,
// "Stereo Mix", a virtual device): the browser opens it, the call goes ahead, and nobody hears anything. A real
// microphone always has some noise, so nothing but exact zeros means no microphone (or one switched off on the
// headset). That is only said, never stops the call: they may still want to listen.
// - unplugged during a call: another microphone takes over, or it is said;
// - one plugged in after the warning is taken at once.
// Phones always have a microphone and are left alone.

import { Capacitor } from '@capacitor/core';
import { useEffect, useRef, useState, type RefObject } from 'react';

const SILENT_MS = 4000;
const TICK_MS = 400;
export const MIC_SILENT = 'No sound from your microphone. Check that it is connected and not switched off.';
export const MIC_GONE = 'Your microphone is disconnected. The others can’t hear you.';

const onComputer = () => !Capacitor.isNativePlatform() && !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) && !(navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));

/** What is wrong with the microphone of the call ('' = nothing). `put` places a newly opened one in the call. */
export function useMicWatch(on: boolean, stream: RefObject<MediaStream | null>, put: (old: MediaStreamTrack, fresh: MediaStreamTrack) => Promise<void>): string {
  const [problem, setProblem] = useState('');
  const putRef = useRef(put);
  putRef.current = put;
  useEffect(() => {
    if (!on || !onComputer()) return;
    let live = true;
    let cur: MediaStreamTrack | null = null;
    let bad = '';
    let heard = false;
    let quietSince = 0;
    let probe: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let meter: AnalyserNode | null = null;
    let opening = false;
    const say = (t: string) => {
      bad = t;
      if (live) setProblem(t);
    };
    const stopProbe = () => {
      probe?.getTracks().forEach((t) => t.stop());
      probe = null;
      meter = null;
      void ctx?.close().catch(() => undefined);
      ctx = null;
    };
    // The call's own track goes through noise suppression, which can make a quiet room silent: listen beside it,
    // unprocessed. Only Chrome / Edge keep the two apart; elsewhere just the unplugging is noticed.
    const listen = async (track: MediaStreamTrack) => {
      stopProbe();
      quietSince = 0;
      if (!('userAgentData' in navigator)) return;
      try {
        const id = track.getSettings().deviceId;
        const s = await navigator.mediaDevices.getUserMedia({ audio: { ...(id ? { deviceId: { exact: id } } : {}), echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
        if (!live || cur !== track || heard) return s.getTracks().forEach((t) => t.stop());
        probe = s;
        ctx = new AudioContext();
        meter = ctx.createAnalyser();
        ctx.createMediaStreamSource(s).connect(meter);
      } catch {
        stopProbe();
      }
    };
    // Another microphone instead of the lost or silent one.
    const reopen = async () => {
      const old = cur;
      if (!old || opening) return;
      opening = true;
      try {
        const fresh = (await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })).getAudioTracks()[0];
        if (!live || cur !== old || stream.current?.getAudioTracks()[0] !== old) return fresh.stop();
        await putRef.current(old, fresh);
      } catch {
        if (old.readyState === 'ended') say(MIC_GONE);
      } finally {
        opening = false;
      }
    };
    const buf = new Float32Array(2048);
    const tick = () => {
      const track = stream.current?.getAudioTracks()[0] || null;
      if (track !== cur) {
        cur = track;
        heard = false;
        say('');
        if (track) void listen(track);
        else stopProbe();
        return;
      }
      if (!track) return;
      if (track.readyState === 'ended') {
        if (bad !== MIC_GONE) void reopen();
        return;
      }
      if (heard || !meter || !ctx) return;
      if (ctx.state !== 'running') return void ctx.resume().catch(() => undefined);
      meter.getFloatTimeDomainData(buf);
      if (buf.some((v) => v !== 0)) {
        heard = true;
        stopProbe();
        if (bad) say('');
      } else if (!quietSince) quietSince = Date.now();
      else if (!bad && Date.now() - quietSince >= SILENT_MS) say(MIC_SILENT);
    };
    const onDevices = () => bad && void reopen();
    const timer = setInterval(tick, TICK_MS);
    navigator.mediaDevices?.addEventListener?.('devicechange', onDevices);
    return () => {
      live = false;
      clearInterval(timer);
      navigator.mediaDevices?.removeEventListener?.('devicechange', onDevices);
      stopProbe();
      setProblem('');
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on]);
  return problem;
}
