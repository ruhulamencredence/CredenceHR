/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Choosing the 1:1 part of a picture before it goes up (23 Dec 2026): a profile photo (PersonalDataForm.tsx) or a
// group's (chat/GroupInfo.tsx). Drag to move, pinch / wheel / slider to zoom, turn by 90°. Photos are shown round,
// so the circle shows what will be seen, with two real-size previews. What goes up is the square, as a small JPEG
// drawn on the device (which also drops the photo's hidden camera / GPS details).
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Minus, Plus, RotateCw, X } from 'lucide-react';
import { applyOp } from '../lib/chatPhotoEdit';
import { useBackButtonClose } from '../lib/useBackButtonClose';

// Big phone photos are worked on at this size: plenty for an 800 px result, and quick on a small phone.
const WORK_SIDE = 2400;
const MAX_ZOOM = 5;
// Below this many real pixels the result looks soft; the person is told.
const SOFT_BELOW = 300;

// The middle of the chosen square, in the picture's own pixels, and how far it is zoomed in (1 = as much as fits).
interface View {
  x: number;
  y: number;
  z: number;
}
const sideOf = (c: HTMLCanvasElement, z: number) => Math.min(c.width, c.height) / z;
function keepInside(c: HTMLCanvasElement, v: View): View {
  const z = Math.min(MAX_ZOOM, Math.max(1, v.z));
  const half = sideOf(c, z) / 2;
  return { z, x: Math.min(c.width - half, Math.max(half, v.x)), y: Math.min(c.height - half, Math.max(half, v.y)) };
}
function drawView(to: HTMLCanvasElement, size: number, c: HTMLCanvasElement, v: View) {
  if (to.width !== size) to.width = to.height = size;
  const g = to.getContext('2d');
  if (!g) return;
  const side = sideOf(c, v.z);
  g.imageSmoothingQuality = 'high';
  g.drawImage(c, v.x - side / 2, v.y - side / 2, side, side, 0, 0, size, size);
}
async function openPicture(file: File): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    // An <img> is upright already: the browser follows the photo's own orientation.
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('This picture could not be opened. Try a JPEG or PNG.'));
      i.src = url;
    });
    const k = Math.min(1, WORK_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = c.getContext('2d');
    if (!g) throw new Error('This picture could not be opened.');
    // JPEG has no transparency: clear parts become white, not black.
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const PhotoCropSheet: React.FC<{
  file: File;
  title?: string;
  // The longest side of the result.
  maxSide?: number;
  onCancel: () => void;
  onDone: (photo: Blob) => void;
}> = ({ file, title = 'Profile photo', maxSide = 800, onCancel, onDone }) => {
  const [pic, setPic] = useState<HTMLCanvasElement | null>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, z: 1 });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const stage = useRef<HTMLDivElement | null>(null);
  const big = useRef<HTMLCanvasElement | null>(null);
  const mid = useRef<HTMLCanvasElement | null>(null);
  const small = useRef<HTMLCanvasElement | null>(null);
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  useBackButtonClose(true, () => cancelRef.current());

  useEffect(() => {
    let off = false;
    setPic(null);
    setError('');
    openPicture(file)
      .then((c) => {
        if (off) return;
        // Faces are in the upper part of a tall photo, so it starts a little above the middle.
        const side = sideOf(c, 1);
        setView({ x: c.width / 2, y: side / 2 + (c.height - side) * 0.35, z: 1 });
        setPic(c);
      })
      .catch((e: any) => !off && setError(e?.message || 'This picture could not be opened.'));
    return () => {
      off = true;
    };
  }, [file]);

  useEffect(() => {
    if (!pic) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (big.current && stage.current) drawView(big.current, Math.round(stage.current.clientWidth * dpr), pic, view);
    if (mid.current) drawView(mid.current, 128, pic, view);
    if (small.current) drawView(small.current, 72, pic, view);
  }, [pic, view]);

  // Zooming keeps the point under the fingers / pointer where it is. `at` is measured from the stage's middle, in
  // screen pixels; `move` is how far the fingers went.
  const change = (factor: number, at = { x: 0, y: 0 }, move = { x: 0, y: 0 }) => {
    const w = stage.current?.clientWidth || 1;
    if (!pic) return;
    setView((v) => {
      const z = Math.min(MAX_ZOOM, Math.max(1, v.z * factor));
      const before = sideOf(pic, v.z) / w;
      const after = sideOf(pic, z) / w;
      return keepInside(pic, { z, x: v.x + (at.x - move.x) * before - at.x * after, y: v.y + (at.y - move.y) * before - at.y * after });
    });
  };
  const changeRef = useRef(change);
  changeRef.current = change;
  const fromMiddle = (x: number, y: number) => {
    const r = stage.current!.getBoundingClientRect();
    return { x: x - r.left - r.width / 2, y: y - r.top - r.height / 2 };
  };
  // React's own wheel handler can't stop the page from scrolling / zooming.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      changeRef.current(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.03 : 0.0015)), fromMiddle(e.clientX, e.clientY));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);
  const onMove = (e: React.PointerEvent) => {
    const all = fingers.current;
    const was = all.get(e.pointerId);
    if (!was) return;
    const now = { x: e.clientX, y: e.clientY };
    const other = [...all.entries()].find(([id]) => id !== e.pointerId)?.[1];
    all.set(e.pointerId, now);
    if (!other) return change(1, undefined, { x: now.x - was.x, y: now.y - was.y });
    const gap = (p: { x: number; y: number }) => Math.max(10, Math.hypot(p.x - other.x, p.y - other.y));
    // With two fingers the middle point between them moves half as far as the finger does.
    change(gap(now) / gap(was), fromMiddle((now.x + other.x) / 2, (now.y + other.y) / 2), { x: (now.x - was.x) / 2, y: (now.y - was.y) / 2 });
  };
  const lift = (e: React.PointerEvent) => void fingers.current.delete(e.pointerId);

  const turn = () => {
    if (!pic) return;
    const h = pic.height;
    const next = applyOp(pic, { t: 'rotate' });
    setPic(next);
    setView((v) => keepInside(next, { z: v.z, x: h - v.y, y: v.x }));
  };
  const done = async () => {
    if (!pic || busy) return;
    setBusy(true);
    const out = document.createElement('canvas');
    // Never drawn bigger than it is.
    drawView(out, Math.max(1, Math.min(maxSide, Math.round(sideOf(pic, view.z)))), pic, view);
    const blob = await new Promise<Blob | null>((res) => out.toBlob(res, 'image/jpeg', 0.88));
    setBusy(false);
    if (blob) onDone(blob);
    else setError('This picture could not be prepared. Try another one.');
  };

  // Esc closes this only, not the window it was opened from.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      cancelRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const onArrow = (e: React.KeyboardEvent) => {
    const step = { ArrowLeft: [12, 0], ArrowRight: [-12, 0], ArrowUp: [0, 12], ArrowDown: [0, -12] }[e.key];
    if (step) {
      e.preventDefault();
      change(1, undefined, { x: step[0], y: step[1] });
    } else if (e.key === '+' || e.key === '=') change(1.15);
    else if (e.key === '-') change(1 / 1.15);
  };

  const soft = !!pic && sideOf(pic, view.z) < SOFT_BELOW;
  const round = 'liquid-glass-chip w-10 h-10 rounded-full flex items-center justify-center text-slate-600 shrink-0 disabled:opacity-40';
  return createPortal(
    // Clicks stay here: React passes them on to the window this was opened from.
    <div onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} data-testid="photo-crop">
      <div className="fixed inset-0 z-[310] liquid-glass-backdrop" aria-hidden="true" />
      <div className="fixed inset-x-0 bottom-0 sm:inset-0 z-[311] flex items-end sm:items-center justify-center p-2 sm:p-4 pointer-events-none">
        <div role="dialog" aria-modal="true" aria-label={`Crop ${title.toLowerCase()}`} className="pointer-events-auto liquid-glass liquid-glass-in rounded-[32px] w-full max-w-[400px] max-h-[96dvh] overflow-y-auto p-4" style={{ paddingBottom: 'max(1rem, var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))' }}>
          <div className="flex items-center justify-between gap-3 mb-3">
            <div className="min-w-0">
              <h3 className="text-base font-bold text-slate-900 truncate">{title}</h3>
              <p className="text-xs text-slate-500">Drag to move, zoom to fit</p>
            </div>
            <button type="button" onClick={onCancel} aria-label="Close" className={round}>
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* A short window (a phone on its side) gets a smaller square, so the buttons stay in reach. */}
          <div
            ref={stage}
            tabIndex={0}
            role="group"
            aria-label="Move the picture with the arrow keys, zoom with + and -"
            data-testid="photo-crop-stage"
            onKeyDown={onArrow}
            onPointerDown={(e) => {
              if (!pic || fingers.current.size >= 2) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
            }}
            onPointerMove={onMove}
            onPointerUp={lift}
            onPointerCancel={lift}
            onLostPointerCapture={lift}
            className="relative mx-auto w-full max-w-[max(130px,calc(96dvh-290px))] [@media(max-height:480px)]:max-w-[max(120px,calc(96dvh-222px))] aspect-square rounded-[24px] overflow-hidden touch-none select-none cursor-grab active:cursor-grabbing focus:outline-none focus-visible:ring-2 focus-visible:ring-[rgb(var(--g-accent-rgb,127,0,255))]"
            style={{ background: '#1f2937' }}
          >
            {pic && <canvas ref={big} className="absolute inset-0 w-full h-full" />}
            {pic && <div className="absolute inset-0 rounded-full pointer-events-none" style={{ boxShadow: '0 0 0 400px rgba(15,23,42,0.55), inset 0 0 0 2px rgba(255,255,255,0.9)' }} />}
            {!pic && <div className="absolute inset-0 flex items-center justify-center text-center text-sm px-6" style={{ color: '#fff' }}>{error || 'Opening…'}</div>}
          </div>

          <div className="flex items-center gap-2 mt-3">
            <button type="button" disabled={!pic || view.z <= 1} onClick={() => change(1 / 1.25)} aria-label="Zoom out" className={round}>
              <Minus className="w-4 h-4" />
            </button>
            <input type="range" min={0} max={1} step={0.005} disabled={!pic} value={Math.log(view.z) / Math.log(MAX_ZOOM)} onChange={(e) => change(Math.pow(MAX_ZOOM, Number(e.target.value)) / view.z)} aria-label="Zoom" className="flex-1 min-w-0 h-1.5 rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-5 [&::-webkit-slider-thumb]:h-5 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[rgb(var(--g-accent-rgb,127,0,255))] [&::-webkit-slider-thumb]:shadow-md" style={{ background: 'rgba(100,116,139,0.35)', accentColor: 'rgb(var(--g-accent-rgb,127,0,255))' }} />
            <button type="button" disabled={!pic || view.z >= MAX_ZOOM} onClick={() => change(1.25)} aria-label="Zoom in" className={round}>
              <Plus className="w-4 h-4" />
            </button>
            <button type="button" disabled={!pic} onClick={turn} aria-label="Turn" title="Turn" className={round}>
              <RotateCw className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center gap-3 mt-3 [@media(max-height:480px)]:hidden">
            <canvas ref={mid} width={128} height={128} className="w-14 h-14 rounded-full shrink-0" data-testid="photo-crop-preview" />
            <canvas ref={small} width={72} height={72} className="w-9 h-9 rounded-full shrink-0" />
            <p className="text-xs text-slate-600 min-w-0">{soft ? 'This part is very small and may look blurry. Zoom out a little.' : 'This is how others will see it.'}</p>
          </div>

          {pic && error && <p role="alert" className="mt-2 text-xs text-rose-600">{error}</p>}
          <div className="grid grid-cols-2 gap-2 mt-4">
            <button type="button" onClick={onCancel} className="liquid-glass-chip rounded-full py-3 text-sm font-semibold text-slate-600">
              Cancel
            </button>
            <button type="button" disabled={!pic || busy} onClick={() => void done()} className="liquid-glass-button rounded-full py-3 text-sm font-semibold disabled:opacity-45">
              Use photo
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
