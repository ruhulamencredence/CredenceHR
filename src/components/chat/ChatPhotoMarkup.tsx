/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat photo viewer -> ✎ Mark (7 Dec 2026): draw on a photo for quick,
// temporary work — Pen, Highlighter, Line, Arrow, Box, Text, colours, Undo,
// Rotate. 15 Dec 2026, like Lightshot: five line sizes (thin to thick — the
// mouse wheel over the photo changes it too), Line, any colour (the colour
// picker), Redo, Ctrl+Z / Ctrl+Y, and Shift keeps a line / arrow straight
// (every 45°) and a box square. Everything stays on the screen; the original photo never changes.
// At the end: send the marked copy into the same chat (as a reply to the
// photo), download it, or throw it away. Anyone who can see the photo can do
// this — no separate permission (owner's choice); sending follows the chat's
// normal send rules (ChatPanel passes onSend only when this account may send).
//
// Marks are kept in the photo's own pixel space, so rotating or resizing the
// screen never moves them; the export is drawn at the photo's size (longest
// side at most 2560 px), turned the way it is on screen.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, Download, Highlighter, Minus, Pencil, Redo2, RotateCw, Send, Square, Type, Undo2, X } from 'lucide-react';
import { confirmDialog, promptDialog } from '../../lib/confirmDialog';
import { saveBlobCrossPlatform } from '../../lib/saveFile';
import { useBackButtonClose } from '../../lib/useBackButtonClose';

type Tool = 'pen' | 'hl' | 'line' | 'arrow' | 'box' | 'text';
type Pt = { x: number; y: number };
// w: line size (SIZES); marks made before 15 Dec have none = the old size.
type Mark = { t: Tool; c: string; p: Pt[]; s?: string; w?: number };

const COLORS = ['#ef4444', '#facc15', '#22c55e', '#3b82f6', '#ffffff', '#000000'];
// Line sizes, thin to thick (× the photo's unit); 1.4 was the only size before.
const SIZES = [0.6, 1.4, 2.2, 3.2, 4.5];
const TOOLS: { k: Tool; label: string; Icon: React.FC<{ className?: string }> }[] = [
  { k: 'pen', label: 'Pen', Icon: Pencil },
  { k: 'hl', label: 'Highlighter', Icon: Highlighter },
  { k: 'line', label: 'Line', Icon: Minus },
  { k: 'arrow', label: 'Arrow', Icon: ArrowUpRight },
  { k: 'box', label: 'Box', Icon: Square },
  { k: 'text', label: 'Text', Icon: Type }
];
const MAX_SIDE = 2560;

export const ChatPhotoMarkup: React.FC<{
  src: string; // object URL of the full photo
  rotation: number; // 0 / 90 / 180 / 270 as it was in the viewer
  name: string; // base for the file name
  onClose: () => void;
  // Given only when this account may send in this chat.
  onSend?: (blob: Blob, filename: string) => void;
}> = ({ src, rotation, name, onClose, onSend }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [rot, setRot] = useState(((rotation % 360) + 360) % 360);
  const [tool, setTool] = useState<Tool>('pen');
  const [color, setColor] = useState(COLORS[0]);
  const [size, setSize] = useState(1); // index in SIZES
  const [marks, setMarks] = useState<Mark[]>([]);
  const [undone, setUndone] = useState<Mark[]>([]); // for Redo; a new mark clears it
  const cur = useRef<Mark | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const im = new Image();
    im.onload = () => setImg(im);
    im.onerror = () => setFailed(true);
    im.src = src;
  }, [src]);

  // The photo's own size, at most MAX_SIDE on its longest side.
  const dims = useCallback(() => {
    if (!img) return { iw: 1, ih: 1 };
    const k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    return { iw: Math.round(img.naturalWidth * k), ih: Math.round(img.naturalHeight * k) };
  }, [img]);

  // Line sizes follow the photo's size, so a mark looks the same on any photo.
  const unit = useCallback(() => {
    const { iw, ih } = dims();
    return Math.max(iw, ih) / 200;
  }, [dims]);

  const paint = useCallback(
    (g: CanvasRenderingContext2D, m: Mark) => {
      const u = unit();
      g.save();
      g.strokeStyle = m.c;
      g.fillStyle = m.c;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      const w = m.w ?? 1.4;
      if (m.t === 'hl') {
        g.globalAlpha = 0.35;
        g.lineWidth = u * w * 4.3;
      } else g.lineWidth = u * w;
      const a = m.p[0];
      const b = m.p[m.p.length - 1];
      if (m.t === 'pen' || m.t === 'hl') {
        g.beginPath();
        m.p.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y)));
        if (m.p.length === 1) g.lineTo(a.x + 0.1, a.y);
        g.stroke();
      } else if (m.t === 'box') {
        g.lineJoin = 'miter';
        g.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
      } else if (m.t === 'line') {
        g.beginPath();
        g.moveTo(a.x, a.y);
        g.lineTo(b.x, b.y);
        g.stroke();
      } else if (m.t === 'arrow') {
        const an = Math.atan2(b.y - a.y, b.x - a.x);
        const h = u * Math.max(6, w * 3.2);
        g.beginPath();
        g.moveTo(a.x, a.y);
        g.lineTo(b.x, b.y);
        g.lineTo(b.x - h * Math.cos(an - 0.45), b.y - h * Math.sin(an - 0.45));
        g.moveTo(b.x, b.y);
        g.lineTo(b.x - h * Math.cos(an + 0.45), b.y - h * Math.sin(an + 0.45));
        g.stroke();
      } else if (m.t === 'text' && m.s) {
        g.font = `700 ${Math.round(u * (5 + w * 2.2))}px system-ui, sans-serif`;
        g.textBaseline = 'middle';
        g.lineWidth = u * (0.8 + w * 0.5);
        g.strokeStyle = 'rgba(0,0,0,.55)';
        g.strokeText(m.s, a.x, a.y);
        g.fillText(m.s, a.x, a.y);
      }
      g.restore();
    },
    [unit]
  );

  // Screen transform: fit the turned photo in the canvas.
  const view = useCallback(() => {
    const cv = canvasRef.current!;
    const { iw, ih } = dims();
    const W = cv.width;
    const H = cv.height;
    const sw = rot % 180 ? ih : iw;
    const sh = rot % 180 ? iw : ih;
    return { W, H, s: Math.min(W / sw, H / sh), iw, ih };
  }, [dims, rot]);

  const draw = useCallback(() => {
    const cv = canvasRef.current;
    if (!cv || !img) return;
    const g = cv.getContext('2d')!;
    const { W, H, s, iw, ih } = view();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    g.translate(W / 2, H / 2);
    g.rotate((rot * Math.PI) / 180);
    g.scale(s, s);
    g.translate(-iw / 2, -ih / 2);
    g.drawImage(img, 0, 0, iw, ih);
    for (const m of marks) paint(g, m);
    if (cur.current) paint(g, cur.current);
  }, [img, marks, paint, rot, view]);

  // Keep the canvas at the box's real pixel size.
  useEffect(() => {
    const box = boxRef.current;
    const cv = canvasRef.current;
    if (!box || !cv) return;
    const fit = () => {
      const r = box.getBoundingClientRect();
      const d = window.devicePixelRatio || 1;
      cv.width = Math.max(1, Math.round(r.width * d));
      cv.height = Math.max(1, Math.round(r.height * d));
      draw();
    };
    const ro = new ResizeObserver(fit);
    ro.observe(box);
    fit();
    return () => ro.disconnect();
  }, [draw]);

  // Screen point -> photo pixel.
  const toPhoto = (e: React.PointerEvent): Pt => {
    const cv = canvasRef.current!;
    const r = cv.getBoundingClientRect();
    const d = window.devicePixelRatio || 1;
    const { W, H, s, iw, ih } = view();
    const x = ((e.clientX - r.left) * d - W / 2) / s;
    const y = ((e.clientY - r.top) * d - H / 2) / s;
    const a = (-rot * Math.PI) / 180;
    const c = Math.cos(a);
    const n = Math.sin(a);
    return { x: x * c - y * n + iw / 2, y: x * n + y * c + ih / 2 };
  };

  const onDown = async (e: React.PointerEvent) => {
    if (!img) return;
    const q = toPhoto(e);
    if (tool === 'text') {
      const s = await promptDialog('What should the label say?', { title: 'Text on photo', placeholder: 'e.g. Crack here', confirmLabel: 'Add' });
      if (s && s.trim()) addMark({ t: 'text', c: color, p: [q], s: s.trim().slice(0, 80), w: SIZES[size] });
      return;
    }
    (e.target as Element).setPointerCapture?.(e.pointerId);
    cur.current = { t: tool, c: color, p: [q, q], w: SIZES[size] };
    if (tool === 'pen' || tool === 'hl') cur.current.p = [q];
    draw();
  };
  const onMove = (e: React.PointerEvent) => {
    const m = cur.current;
    if (!m) return;
    let q = toPhoto(e);
    if (m.t === 'pen' || m.t === 'hl') m.p.push(q);
    else {
      // Shift: a line / arrow snaps to every 45°, a box stays square.
      if (e.shiftKey) {
        const a = m.p[0];
        const dx = q.x - a.x;
        const dy = q.y - a.y;
        if (m.t === 'box') {
          const d = Math.max(Math.abs(dx), Math.abs(dy));
          q = { x: a.x + Math.sign(dx || 1) * d, y: a.y + Math.sign(dy || 1) * d };
        } else {
          const an = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
          const r = Math.hypot(dx, dy);
          q = { x: a.x + r * Math.cos(an), y: a.y + r * Math.sin(an) };
        }
      }
      m.p[1] = q;
    }
    draw();
  };
  const onUp = () => {
    const m = cur.current;
    cur.current = null;
    if (m) addMark(m);
  };
  const addMark = (m: Mark) => {
    setMarks((x) => [...x, m]);
    setUndone([]);
  };
  const undo = () => {
    if (!marks.length) return;
    setUndone([...undone, marks[marks.length - 1]]);
    setMarks(marks.slice(0, -1));
  };
  const redo = () => {
    if (!undone.length) return;
    setMarks([...marks, undone[undone.length - 1]]);
    setUndone(undone.slice(0, -1));
  };
  const undoRef = useRef(undo);
  undoRef.current = undo;
  const redoRef = useRef(redo);
  redoRef.current = redo;
  // Like Lightshot: the mouse wheel over the photo makes the line thinner / thicker.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setSize((v) => Math.max(0, Math.min(SIZES.length - 1, v + (e.deltaY < 0 ? 1 : -1))));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // The marked photo, turned as on screen.
  const exportBlob = (): Promise<Blob | null> => {
    if (!img) return Promise.resolve(null);
    const { iw, ih } = dims();
    const out = document.createElement('canvas');
    out.width = rot % 180 ? ih : iw;
    out.height = rot % 180 ? iw : ih;
    const g = out.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, out.width, out.height);
    g.translate(out.width / 2, out.height / 2);
    g.rotate((rot * Math.PI) / 180);
    g.translate(-iw / 2, -ih / 2);
    g.drawImage(img, 0, 0, iw, ih);
    for (const m of marks) paint(g, m);
    return new Promise((res) => out.toBlob((b) => res(b), 'image/jpeg', 0.9));
  };
  const fileName = `${name.replace(/\.[a-z0-9]+$/i, '') || 'photo'}-marked.jpg`;

  const send = async () => {
    if (!onSend || busy) return;
    setBusy(true);
    try {
      const b = await exportBlob();
      if (b) onSend(b, fileName);
    } finally {
      setBusy(false);
    }
  };
  const download = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const b = await exportBlob();
      if (b) await saveBlobCrossPlatform(b, fileName);
    } finally {
      setBusy(false);
    }
  };
  const close = async () => {
    if (marks.length && !(await confirmDialog('Discard your marks? The photo itself is not changed.', { title: 'Discard marks', confirmLabel: 'Discard', tone: 'danger' }))) return;
    onClose();
  };
  // The phone's Back button and Esc ask the same (the latest marks, not the first render's).
  const closeRef = useRef(close);
  closeRef.current = close;
  useBackButtonClose(true, () => void closeRef.current());
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('.liquid-glass-backdrop')) return;
      if (e.key === 'Escape') void closeRef.current();
      // Ctrl+Z undo, Ctrl+Y / Ctrl+Shift+Z redo (⌘ on a Mac).
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        (e.shiftKey ? redoRef : undoRef).current();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redoRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const iconBtn = 'w-10 h-10 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center shrink-0 disabled:opacity-40';
  return createPortal(
    <div className="fixed inset-0 z-[96] flex flex-col bg-black text-white select-none" role="dialog" aria-modal="true" aria-label="Mark on photo" data-testid="chat-photo-markup">
      <div className="flex items-center gap-2 px-3 shrink-0" style={{ paddingTop: 'calc(var(--native-safe-area-inset-top, env(safe-area-inset-top, 0px)) + 0.6rem)', paddingBottom: '0.6rem' }}>
        <button type="button" onClick={() => void close()} aria-label="Close" className={iconBtn}>
          <X className="w-5 h-5" />
        </button>
        <p className="flex-1 min-w-0 text-sm font-semibold truncate px-1">Mark on photo</p>
        <button type="button" onClick={() => setRot((r) => (r + 90) % 360)} aria-label="Rotate" className={iconBtn}>
          <RotateCw className="w-5 h-5" />
        </button>
        <button type="button" onClick={undo} disabled={!marks.length} aria-label="Undo" title="Undo (Ctrl+Z)" className={iconBtn}>
          <Undo2 className="w-5 h-5" />
        </button>
        <button type="button" onClick={redo} disabled={!undone.length} aria-label="Redo" title="Redo (Ctrl+Y)" className={iconBtn}>
          <Redo2 className="w-5 h-5" />
        </button>
      </div>

      <div ref={boxRef} className="relative flex-1 min-h-0" style={{ touchAction: 'none' }}>
        <canvas
          ref={canvasRef}
          className="absolute inset-0 w-full h-full"
          style={{ cursor: tool === 'text' ? 'text' : 'crosshair', touchAction: 'none' }}
          onPointerDown={(e) => void onDown(e)}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
        />
        {!img && (
          <div className="absolute inset-0 flex items-center justify-center text-sm text-white/70">
            {failed ? 'The photo could not be opened.' : <div className="w-10 h-10 rounded-full border-2 border-white/30 border-t-white animate-spin" />}
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-white/10 px-3 pt-2 space-y-2" style={{ paddingBottom: 'calc(var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + 0.75rem)' }}>
        <div className="flex flex-wrap items-center gap-2">
          {TOOLS.map(({ k, label, Icon }) => (
            <button
              key={k}
              type="button"
              onClick={() => setTool(k)}
              aria-pressed={tool === k}
              className={`h-9 px-3 rounded-full text-xs font-semibold flex items-center gap-1.5 ${tool === k ? 'bg-white text-slate-900' : 'bg-white/10 text-white'}`}
            >
              <Icon className="w-4 h-4" />
              {label}
            </button>
          ))}
          <span className="flex-1" />
          {/* Line size, thin to thick (the mouse wheel over the photo too). */}
          <div className="flex items-center gap-0.5 h-9 px-1.5 rounded-full bg-white/10" role="group" aria-label="Line size">
            {SIZES.map((w, i) => (
              <button
                key={w}
                type="button"
                onClick={() => setSize(i)}
                aria-label={`Line size ${i + 1} of ${SIZES.length}`}
                aria-pressed={size === i}
                title={`Line size ${i + 1}`}
                data-testid={`markup-size-${i}`}
                className={`w-7 h-7 rounded-full flex items-center justify-center ${size === i ? 'bg-white' : 'hover:bg-white/15'}`}
              >
                <span className="rounded-full" style={{ width: 4 + i * 3, height: 4 + i * 3, background: size === i ? '#0f172a' : color }} />
              </button>
            ))}
          </div>
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setColor(c)}
              aria-label={`Colour ${c}`}
              aria-pressed={color === c}
              className={`w-7 h-7 rounded-full border-2 ${color === c ? 'border-white ring-2 ring-white ring-offset-2 ring-offset-black' : 'border-white/30'}`}
              style={{ background: c }}
            />
          ))}
          {/* Any other colour. */}
          <label
            title="Pick any colour"
            className={`relative w-7 h-7 rounded-full border-2 cursor-pointer overflow-hidden ${!COLORS.includes(color) ? 'border-white ring-2 ring-white ring-offset-2 ring-offset-black' : 'border-white/30'}`}
            style={{ background: COLORS.includes(color) ? 'conic-gradient(#ef4444, #facc15, #22c55e, #3b82f6, #a855f7, #ef4444)' : color }}
          >
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Pick any colour" data-testid="markup-color-picker" className="absolute inset-0 opacity-0 cursor-pointer" />
          </label>
        </div>
        <div className="flex gap-2">
          {onSend && (
            <button type="button" onClick={() => void send()} disabled={!img || busy} className="flex-1 h-11 rounded-full bg-violet-600 hover:bg-violet-700 text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50">
              <Send className="w-4 h-4" /> Send in this chat
            </button>
          )}
          <button type="button" onClick={() => void download()} disabled={!img || busy} className="flex-1 h-11 rounded-full bg-white/15 hover:bg-white/25 text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50">
            <Download className="w-4 h-4" /> Download
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
