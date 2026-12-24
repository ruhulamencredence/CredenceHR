// The photo on the full-screen send page (ChatAttachPreview.tsx) and in Mark on photo: two fingers
// or a double tap zoom it, one finger moves the zoomed photo; not zoomed, a
// tap shows / hides the buttons and a sideways swipe goes to the next photo.
// While a drawing tool is used (`draw`), one finger is the tool's and two
// fingers zoom and move the photo under it.
// Only what is seen changes — the photo that is sent is always whole.
import { useEffect, useRef, useState } from 'react';
import type React from 'react';

const MAX = 5;
const DOUBLE_MS = 260;

interface View {
  s: number;
  x: number;
  y: number;
}
const WHOLE: View = { s: 1, x: 0, y: 0 };

export function usePhotoZoom(o: { on: boolean; resetKey: string; photo: { w: number; h: number }; box: React.RefObject<HTMLElement | null>; draw: boolean; onMany: () => void; onTap: () => void; onSwipe: (step: 1 | -1) => void }) {
  const [view, setView] = useState<View>(WHOLE);
  const cur = useRef(view);
  const opts = useRef(o);
  opts.current = o;
  const points = useRef(new Map<number, { x: number; y: number }>());
  const start = useRef<{ view: View; x: number; y: number; dist: number; moved: boolean; many: boolean } | null>(null);
  const lastTap = useRef<{ t: number; timer: ReturnType<typeof setTimeout> } | null>(null);

  // The photo's edge never comes further in than the screen's.
  const set = (v: View, box: DOMRect) => {
    const s = Math.min(MAX, Math.max(1, v.s));
    const { w, h } = opts.current.photo;
    const mx = Math.max(0, ((w || box.width) * s - box.width) / 2);
    const my = Math.max(0, ((h || box.height) * s - box.height) / 2);
    cur.current = s <= 1.01 ? WHOLE : { s, x: Math.min(mx, Math.max(-mx, v.x)), y: Math.min(my, Math.max(-my, v.y)) };
    setView(cur.current);
  };
  // Zoomed to `s` with the point under the finger staying where it is.
  const around = (from: View, s: number, px: number, py: number, box: DOMRect, dx = 0, dy = 0) => {
    const cx = px - box.left - box.width / 2;
    const cy = py - box.top - box.height / 2;
    const k = Math.min(MAX, Math.max(1, s)) / from.s;
    set({ s: from.s * k, x: cx - (cx - from.x) * k + dx, y: cy - (cy - from.y) * k + dy }, box);
  };
  const mark = () => {
    const p = [...points.current.values()];
    const [a, b] = p;
    if (!a) {
      start.current = null;
      return;
    }
    start.current = {
      view: cur.current,
      x: b ? (a.x + b.x) / 2 : a.x,
      y: b ? (a.y + b.y) / 2 : a.y,
      dist: b ? Math.hypot(a.x - b.x, a.y - b.y) : 0,
      moved: start.current?.moved || false,
      many: !!b || start.current?.many || false
    };
  };

  useEffect(() => {
    cur.current = WHOLE;
    setView(WHOLE);
    points.current.clear();
    start.current = null;
  }, [o.on, o.resetKey]);
  useEffect(() => () => clearTimeout(lastTap.current?.timer), []);

  const end = (e: React.PointerEvent, cancelled: boolean) => {
    if (!points.current.delete(e.pointerId)) return;
    const st = start.current;
    if (points.current.size) return mark();
    start.current = null;
    if (!st || cancelled || st.many || opts.current.draw) return;
    const dx = e.clientX - st.x;
    const dy = e.clientY - st.y;
    if (st.moved) {
      if (st.view.s === 1 && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) opts.current.onSwipe(dx < 0 ? 1 : -1);
      return;
    }
    const box = e.currentTarget.getBoundingClientRect();
    if (lastTap.current && Date.now() - lastTap.current.t < DOUBLE_MS) {
      clearTimeout(lastTap.current.timer);
      lastTap.current = null;
      if (cur.current.s > 1) set(WHOLE, box);
      else around(cur.current, 2.5, e.clientX, e.clientY, box);
      return;
    }
    lastTap.current = {
      t: Date.now(),
      timer: setTimeout(() => {
        lastTap.current = null;
        opts.current.onTap();
      }, DOUBLE_MS)
    };
  };

  const bind = o.on
    ? {
        onPointerDown: (e: React.PointerEvent) => {
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          // The tool keeps its own hold on the finger that draws.
          if (!opts.current.draw) e.currentTarget.setPointerCapture(e.pointerId);
          points.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (points.current.size === 2) opts.current.onMany();
          mark();
        },
        onPointerMove: (e: React.PointerEvent) => {
          if (!points.current.has(e.pointerId) || !start.current) return;
          points.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          const st = start.current;
          const [a, b] = [...points.current.values()];
          const box = e.currentTarget.getBoundingClientRect();
          if (b) {
            const mx = (a.x + b.x) / 2;
            const my = (a.y + b.y) / 2;
            return around(st.view, (st.view.s * Math.hypot(a.x - b.x, a.y - b.y)) / (st.dist || 1), st.x, st.y, box, mx - st.x, my - st.y);
          }
          if (opts.current.draw) return;
          if (!st.moved && Math.hypot(a.x - st.x, a.y - st.y) < 8) return;
          st.moved = true;
          if (st.view.s > 1) set({ s: st.view.s, x: st.view.x + a.x - st.x, y: st.view.y + a.y - st.y }, box);
        },
        onPointerUp: (e: React.PointerEvent) => end(e, false),
        onPointerCancel: (e: React.PointerEvent) => end(e, true),
        onWheel: (e: React.WheelEvent) => around(cur.current, cur.current.s * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e.clientX, e.clientY, e.currentTarget.getBoundingClientRect())
      }
    : {};
  const zoomBy = (k: number) => {
    const box = opts.current.box.current?.getBoundingClientRect();
    if (box) around(cur.current, cur.current.s * k, box.left + box.width / 2, box.top + box.height / 2, box);
  };
  // Around a point of the screen (Ctrl + wheel).
  const zoomAt = (k: number, px: number, py: number) => {
    const box = opts.current.box.current?.getBoundingClientRect();
    if (box) around(cur.current, cur.current.s * k, px, py, box);
  };
  return { bind, view, scale: view.s, zoomBy, zoomAt, touching: () => points.current.size, transform: view.s > 1 ? `translate(${view.x}px, ${view.y}px) scale(${view.s})` : '' };
}
