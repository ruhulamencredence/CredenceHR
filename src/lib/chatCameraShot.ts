/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat's camera (chat/ChatCamera.tsx): taking the photo. Until 30 Dec 2026 it was one frame of the 1920 x 1080 preview
// (2 megapixels, without the phone's own work on a still photo), and the preview filled the screen by cutting the sides
// off, so the photo was not what had been seen. Now the camera takes a real photo where the browser can (Android:
// ImageCapture), cut to the shape shown on the screen. A phone that can't (iPhone), or whose camera gave no photo here, gets
// the phone's own camera instead (wantsPhoneCamera). Only a computer without it is left with a frame.

import { CHAT_PHOTO } from './imageCompress';

// Long side : short side; the photo stands or lies as the phone is held.
export const RATIOS = { '4:3': 4 / 3, '16:9': 16 / 9, '1:1': 1 } as const;
export type Ratio = keyof typeof RATIOS;

const KEY = 'chr_camera_ratio';
export function savedRatio(): Ratio {
  try {
    const r = localStorage.getItem(KEY);
    return r && r in RATIOS ? (r as Ratio) : '4:3';
  } catch {
    return '4:3';
  }
}
export function saveRatio(r: Ratio) {
  try {
    localStorage.setItem(KEY, r);
  } catch {
    /* private window: only for this time */
  }
}

const canShoot = () => typeof (window as any).ImageCapture === 'function';

// The camera gave no real photo here: until the app is opened again the phone's own camera is used.
let gaveNone = false;
/** Open the phone's own camera, not the one inside Chat: only that one takes a real photo on this phone. */
export const wantsPhoneCamera = () => (!canShoot() || gaveNone) && !!window.matchMedia?.('(pointer: coarse)').matches;

/** The preview's size. 4:3 is the whole sensor; other shapes are cut from it. Larger where the photo is a frame of it. */
export const streamSize = () => (canShoot() ? { width: { ideal: 1920 }, height: { ideal: 1440 } } : { width: { ideal: 2560 }, height: { ideal: 1920 } });

// The longest side asked of the camera: 12 megapixels is plenty, 50 or 108 would only be slow.
const SHOT_MAX_SIDE = 4096;
const SHOT_MAX_MS = 5000;

const within = <T,>(p: Promise<T>, ms: number) =>
  new Promise<T>((ok, no) => {
    const t = setTimeout(() => no(new Error('too slow')), ms);
    p.then(ok, no).finally(() => clearTimeout(t));
  });

/** The middle of the picture in the wanted shape, at most as large as a chat photo is sent. */
function cut(from: CanvasImageSource, w: number, h: number, ratio: Ratio, mirror: boolean): HTMLCanvasElement {
  const shape = w > h ? RATIOS[ratio] : 1 / RATIOS[ratio];
  const cw = Math.min(w, h * shape);
  const ch = Math.min(h, w / shape);
  const k = Math.min(1, Math.sqrt(CHAT_PHOTO.pixels / (cw * ch)));
  const c = document.createElement('canvas');
  c.width = Math.round(cw * k);
  c.height = Math.round(ch * k);
  const g = c.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  if (mirror) {
    g.translate(c.width, 0);
    g.scale(-1, 1);
  }
  g.drawImage(from, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, c.width, c.height);
  return c;
}

// What the camera can do is asked when it opens, not after the button is pressed.
const known = new WeakMap<MediaStreamTrack, Promise<any>>();
const abilities = (track: MediaStreamTrack): Promise<any> => {
  let p = known.get(track);
  if (!p) {
    p = new (window as any).ImageCapture(track).getPhotoCapabilities();
    known.set(track, p!);
    p!.catch(() => known.delete(track));
  }
  return p!;
};
export function readyToShoot(track: MediaStreamTrack | undefined) {
  if (track && canShoot()) void Promise.resolve().then(() => abilities(track)).catch(() => {});
}

/** Takes the photo; the preview stands still from the press on. `real` is false when it is only a frame of the preview. */
export async function shootPhoto(video: HTMLVideoElement, track: MediaStreamTrack | undefined, ratio: Ratio, mirror: boolean): Promise<{ canvas: HTMLCanvasElement; real: boolean }> {
  const [w, h] = [video.videoWidth, video.videoHeight];
  // Kept in case the camera gives no photo.
  const frame = cut(video, w, h, ratio, mirror);
  if (!track || !canShoot()) return { canvas: frame, real: false };
  video.pause();
  try {
    const cam = new (window as any).ImageCapture(track);
    const photo: Blob = await within(
      (async () => {
        const caps = await abilities(track);
        const [mw, mh] = [Number(caps?.imageWidth?.max) || 0, Number(caps?.imageHeight?.max) || 0];
        const k = Math.min(1, SHOT_MAX_SIDE / Math.max(mw, mh, 1));
        // Without a size Android gives one as small as the preview.
        return cam.takePhoto(mw && mh ? { imageWidth: Math.round(mw * k), imageHeight: Math.round(mh * k) } : undefined);
      })(),
      SHOT_MAX_MS
    );
    const bmp = await createImageBitmap(photo, { imageOrientation: 'from-image' });
    // Some phones give the photo lying on its side, or no larger than the preview: the frame is better then.
    const good = bmp.width > bmp.height === w > h && bmp.width * bmp.height >= w * h;
    const out = good ? cut(bmp, bmp.width, bmp.height, ratio, mirror) : frame;
    bmp.close?.();
    if (!good) gaveNone = true;
    return { canvas: out, real: good };
  } catch {
    gaveNone = true;
    return { canvas: frame, real: false };
  }
}
