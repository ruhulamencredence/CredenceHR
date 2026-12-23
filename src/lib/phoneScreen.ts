/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// The screen to share in a call (CallLayer.tsx, GroupCallLayer.tsx). On a computer the browser gives it
// (getDisplayMedia). The Android app's WebView has no such thing: ScreenShareService.java captures the phone's
// screen and sends it to this page over a connection inside the phone, and that track goes into the call.
// An app built before that service has neither, so the button isn't shown there.

import { Capacitor, registerPlugin } from '@capacitor/core';

interface ScreenSharePlugin {
  start(o: { with: string }): Promise<{ sdp: string }>;
  answer(o: { sdp: string }): Promise<void>;
  stop(): Promise<void>;
  addListener(event: 'stopped', cb: () => void): Promise<{ remove: () => void }>;
}
const ScreenShare = registerPlugin<ScreenSharePlugin>('ScreenShare');

const onPhone = () => Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('ScreenShare');
export const canCaptureScreen = (): boolean => onPhone() || (typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia);

/** Asks for the screen; null when the person said no or it could not start. `who` sees it (for the phone's notification). */
export async function captureScreen(who: string): Promise<MediaStreamTrack | null> {
  try {
    if (onPhone()) return await phoneScreen(who);
    const display = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15 } }, audio: false });
    return display.getVideoTracks()[0] || null;
  } catch {
    return null;
  }
}

async function phoneScreen(who: string): Promise<MediaStreamTrack> {
  const { sdp } = await ScreenShare.start({ with: who });
  const pc = new RTCPeerConnection();
  try {
    const arrived = new Promise<MediaStreamTrack>((ok) => (pc.ontrack = (e) => ok(e.track)));
    const up = new Promise<void>((ok, no) => {
      const t = setTimeout(() => no(new Error('no picture')), 10000);
      pc.onconnectionstatechange = pc.oniceconnectionstatechange = () => {
        if (pc.connectionState !== 'connected' && pc.iceConnectionState !== 'connected' && pc.iceConnectionState !== 'completed') return;
        clearTimeout(t);
        ok();
      };
    });
    await pc.setRemoteDescription({ type: 'offer', sdp });
    const gathered = new Promise<void>((ok) => {
      pc.onicegatheringstatechange = () => pc.iceGatheringState === 'complete' && ok();
      setTimeout(ok, 1500);
    });
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered;
    await ScreenShare.answer({ sdp: pc.localDescription!.sdp });
    const track = await arrived;
    await up;
    // Text on a screen: keep it sharp rather than smooth.
    track.contentHint = 'detail';

    // From here it behaves like a track from getDisplayMedia: stop() ends the capture, and "ended" is heard when
    // the phone stops it (notification, floating Stop, screen locked).
    let over = false;
    let listener: { remove: () => void } | null = null;
    const end = () => {
      over = true;
      listener?.remove();
      pc.close();
    };
    const stop = track.stop.bind(track);
    track.stop = () => {
      stop();
      if (over) return;
      end();
      void ScreenShare.stop().catch(() => undefined);
    };
    listener = await ScreenShare.addListener('stopped', () => {
      if (over) return;
      end();
      stop();
      track.dispatchEvent(new Event('ended'));
    });
    return track;
  } catch (e) {
    pc.close();
    void ScreenShare.stop().catch(() => undefined);
    throw e;
  }
}
