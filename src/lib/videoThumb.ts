// One frame of a video as a small JPEG (720 px at most, under 300 KB) and its length — drawn on the sender's
// device, like a PDF's first page (pdfThumb.ts), so a chat shows the video without downloading it (23 Dec 2026).
// null when this device can't play the file; the bubble then keeps its plain card.
import { useEffect, useState } from 'react';

export interface VideoThumb { jpeg: Blob; url: string; seconds: number | null }
const made = new WeakMap<Blob, Promise<VideoThumb | null>>();

// Drawn once per file: the preview, the bubble that is going up and the upload share it.
export function videoThumb(file: Blob): Promise<VideoThumb | null> {
  let p = made.get(file);
  if (!p) made.set(file, (p = draw(file).catch(() => null)));
  return p;
}

const on = (v: HTMLVideoElement, ev: string, ms: number) =>
  new Promise<boolean>((ok) => {
    const done = (r: boolean) => {
      clearTimeout(t);
      v.removeEventListener(ev, yes);
      v.removeEventListener('error', no);
      ok(r);
    };
    const yes = () => done(true);
    const no = () => done(false);
    const t = setTimeout(no, ms);
    v.addEventListener(ev, yes);
    v.addEventListener('error', no);
  });

async function draw(file: Blob): Promise<VideoThumb | null> {
  const src = URL.createObjectURL(file);
  const v = document.createElement('video');
  try {
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    const meta = on(v, 'loadedmetadata', 10000);
    v.src = src;
    if (!(await meta) || !v.videoWidth) return null;
    // A recording made in the browser doesn't say its length until it is asked for the end.
    if (!Number.isFinite(v.duration)) {
      const known = on(v, 'durationchange', 3000);
      v.currentTime = 1e7;
      await known;
    }
    const seconds = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : null;
    const k = Math.min(1, 720 / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(v.videoWidth * k));
    c.height = Math.max(1, Math.round(v.videoHeight * k));
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return null;
    // The very start is often black: later moments are tried until one has something in it.
    let drawn = false;
    for (const at of seconds ? [Math.min(0.5, seconds / 2), seconds * 0.2, seconds * 0.5] : [0.1]) {
      const there = on(v, 'seeked', 4000);
      v.currentTime = at;
      if (!(await there)) break;
      if (v.readyState < 2) {
        // Some phones decode nothing until it plays.
        const frame = on(v, 'timeupdate', 2000);
        await v.play().catch(() => {});
        await frame;
        v.pause();
        if (v.readyState < 2) break;
      }
      g.drawImage(v, 0, 0, c.width, c.height);
      drawn = true;
      if (!dark(g, c)) break;
    }
    if (!drawn) return null;
    for (const q of [0.75, 0.55, 0.35]) {
      const jpeg: Blob | null = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', q));
      if (jpeg && jpeg.size <= 290 * 1024) return { jpeg, url: URL.createObjectURL(jpeg), seconds };
    }
    return null;
  } finally {
    v.removeAttribute('src');
    v.load();
    URL.revokeObjectURL(src);
  }
}

function dark(g: CanvasRenderingContext2D, c: HTMLCanvasElement): boolean {
  const d = g.getImageData(0, 0, c.width, c.height).data;
  const step = 4 * Math.max(1, Math.floor(d.length / 4 / 2000));
  for (let i = 0; i < d.length; i += step) if (d[i] + d[i + 1] + d[i + 2] > 90) return false;
  return true;
}

export function useVideoThumb(file: Blob | null | undefined): VideoThumb | null {
  const [t, setT] = useState<VideoThumb | null>(null);
  useEffect(() => {
    let alive = true;
    setT(null);
    if (file) void videoThumb(file).then((r) => alive && setT(r));
    return () => {
      alive = false;
    };
  }, [file]);
  return t;
}
