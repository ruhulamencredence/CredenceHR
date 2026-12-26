/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat photo viewer -> ✎ Mark (7 Dec 2026): draw on a photo for quick,
// temporary work — Pen, Highlighter, Line, Arrow, Box, Text, colours, Undo,
// Rotate. 15 Dec 2026, like Lightshot: line sizes (the mouse wheel over the photo
// changes it too), Line, any colour (the colour
// picker), Redo, Ctrl+Z / Ctrl+Y, and Shift keeps a line / arrow straight
// (every 45°) and a box square. Text (15 Dec 2026): typed straight onto the
// photo where it is clicked (no popup); with Text chosen, drag a label to move
// it, click it to change the words (emptied = removed). Everything stays on the screen; the original photo never changes.
// 24 Dec 2026: 20 sizes on a slider; the mouse arrow has an empty ring round it, as wide as the line will be and in its
// colour (an A for Text), and says "Size 8" while the wheel turns. A phone shows a full dot in the middle of the photo
// while the slider moves. A caption can be written before sending.
// 24 Dec 2026, later: + / − at the side (Ctrl + wheel, two fingers) zoom the photo while marking, the hand (or Space held
// down) moves it; a label
// can be much smaller, and its size and colour can be changed while it is being typed.
// 24 Dec 2026, evening: the tools are one small bar of icons beside the photo (its right edge, as in Lightshot);
// on a phone one row under it. On a computer its last button moves it: at the side, under
// the photo or at the top (this device remembers it). Eraser: rubs out marks, never the photo; one click on a mark
// (or rubbing over a label) takes the whole mark away. Undo brings it back. The colours and the size open from its round colour button.
// 26 Dec 2026: with room, the zoom sits in that bar and Undo / Redo in the title's row; a phone keeps Undo / Redo in the
// bar and the zoom beside the photo.
// Full screen (as when attaching a photo): the photo takes the whole window; the buttons, the caption and Send float
// over it and step aside while a mark is being drawn. The shrink button, Back or Esc returns.
// At the end: send the marked copy into the same chat (as a reply to the
// photo), download it, or throw it away. Anyone who can see the photo can do
// this — no separate permission (owner's choice); sending follows the chat's
// normal send rules (ChatPanel passes onSend only when this account may send).
//
// Marks are kept in the photo's own pixel space, so rotating or resizing the
// screen never moves them; the export is drawn at the photo's size (longest
// side at most 2560 px), turned the way it is on screen.

import { CaptionMentionList, useCaptionMentions, type CaptionPerson } from './CaptionMentions';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, Copy, Download, Eraser, Hand, Highlighter, Maximize2, Minimize2, Minus, PanelBottom, PanelRight, PanelTop, Pencil, Plus, Redo2, RotateCw, Send, Slash, Smile, Square, Type, Undo2, X } from 'lucide-react';
import { STATUS_LAYER, StatusIconsFor } from '../../lib/statusBarIcons';
import { confirmDialog } from '../../lib/confirmDialog';
import { saveBlobCrossPlatform } from '../../lib/saveFile';
import { useBackButtonClose } from '../../lib/useBackButtonClose';
import { useKeyboardGap } from '../../lib/useKeyboardInset';
import { EmojiPicker } from './EmojiPicker';
import { usePhotoZoom } from './photoZoom';

type Tool = 'pen' | 'hl' | 'line' | 'arrow' | 'box' | 'text' | 'erase';
type Pt = { x: number; y: number };
// id: given when it goes onto the photo; gone: the marks (ids) an eraser took away whole.
// w: line size (lineOf); marks made before 15 Dec have none = the old size.
type Mark = { t: Tool; c: string; p: Pt[]; s?: string; w?: number; id?: number; gone?: number[] };

const COLORS = ['#ef4444', '#facc15', '#22c55e', '#3b82f6', '#ffffff', '#000000'];
// Line sizes 1-20, thin to thick (× the photo's unit): 0.6 to 4.5, as the five sizes before; 5 is the usual 1.4.
const SIZE_MAX = 20;
const lineOf = (n: number) => 0.6 + ((n - 1) * 3.9) / (SIZE_MAX - 1);
const sizeOf = (w: number) => Math.round(((w - 0.6) * (SIZE_MAX - 1)) / 3.9) + 1; // back from a line size
// A label's letters (× the unit) for the same 20 sizes: 1.6, about 1% of the photo's long side, to 15.
const textOf = (w: number) => 1.6 + ((w - 0.6) * 13.4) / 3.9;
const HL = 4.3; // a highlighter (and the eraser) is this much wider
const TOOLS: { k: Tool; label: string; Icon: React.FC<{ className?: string }> }[] = [
  { k: 'pen', label: 'Pen', Icon: Pencil },
  { k: 'hl', label: 'Highlighter', Icon: Highlighter },
  { k: 'line', label: 'Line', Icon: Slash },
  { k: 'arrow', label: 'Arrow', Icon: ArrowUpRight },
  { k: 'box', label: 'Box', Icon: Square },
  { k: 'text', label: 'Text', Icon: Type },
  { k: 'erase', label: 'Eraser', Icon: Eraser }
];
const MAX_SIDE = 2560;
// Room for the bar beside the photo; anything narrower or lower has it in a row under the photo.
const PLACE_KEY = 'credence_markup_bar'; // 'bottom' or 'top'; nothing: at the side
type Place = 'side' | 'bottom' | 'top';
const PLACES: { k: Place; label: string; Icon: React.FC<{ className?: string }> }[] = [
  { k: 'side', label: 'Side', Icon: PanelRight },
  { k: 'bottom', label: 'Bottom', Icon: PanelBottom },
  { k: 'top', label: 'Top', Icon: PanelTop }
];
const WIDE = '(min-width: 768px) and (min-height: 600px)';

const NOBODY: CaptionPerson[] = [];

export const ChatPhotoMarkup: React.FC<{
  src: string; // object URL of the full photo
  rotation: number; // 0 / 90 / 180 / 270 as it was in the viewer
  name: string; // base for the file name
  onClose: () => void;
  // Given only when this account may send in this chat.
  onSend?: (blob: Blob, filename: string, caption?: string, mentionIds?: number[]) => void;
  // @ in the caption: the group's members (none in a direct chat), and @all for whoever may.
  mentions?: { people: CaptionPerson[]; all: boolean };
  token?: string;
}> = ({ src, rotation, name, onClose, onSend, mentions, token = '' }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [rot, setRot] = useState(((rotation % 360) + 360) % 360);
  const [tool, setTool] = useState<Tool>('pen');
  const [inkColor, setColor] = useState(COLORS[0]);
  const [size, setSize] = useState(5); // 1-20 (lineOf)
  const [marks, setMarks] = useState<Mark[]>([]);
  const [undone, setUndone] = useState<Mark[]>([]); // for Redo; a new mark clears it
  // Typing a label on the photo: where (photo pixels), which mark is being changed (null = a new one), the words.
  const [typing, setTyping] = useState<{ idx: number | null; q: Pt; value: string; c: string; w: number } | null>(null);
  const hideIdx = typing?.idx ?? -1; // the label being changed is shown by the typing box, not the canvas
  // Dragging a label: which one, and where it was grabbed (photo pixels, from its start).
  const dragText = useRef<{ idx: number; off: Pt; moved: boolean } | null>(null);
  const cur = useRef<Mark | null>(null);
  const [busy, setBusy] = useState(false);
  const [caption, setCaption] = useState('');
  const captionRef = useRef<HTMLTextAreaElement>(null);
  const captionNames = useCaptionMentions(captionRef, mentions?.people || NOBODY, !!mentions?.all, '', (t) => setCaption(t.slice(0, 4000)));
  const [inCaption, setInCaption] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [room, setRoom] = useState(() => window.matchMedia(WIDE).matches);
  useEffect(() => {
    const q = window.matchMedia(WIDE);
    const on = () => setRoom(q.matches);
    q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, []);
  const [place, setPlace] = useState<Place>(() => {
    try {
      const v = localStorage.getItem(PLACE_KEY);
      return v === 'bottom' || v === 'top' ? v : 'side';
    } catch {
      return 'side';
    }
  });
  const wide = room && place === 'side'; // the bar stands at the side
  const onTop = room && place === 'top';
  const moveBar = (to: Place) => {
    setTip(null);
    setPanel(null);
    setPlace(to);
    try {
      if (to === 'side') localStorage.removeItem(PLACE_KEY);
      else localStorage.setItem(PLACE_KEY, to);
    } catch {
      /* private window: only for now */
    }
  };
  // The colours and the size, opened from the bar; and the name of the button under the mouse.
  const [full, setFull] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [panel, setPanel] = useState<'colour' | 'place' | null>(null);
  const colorOpen = panel === 'colour';
  const [tip, setTip] = useState<{ label: string; at: number } | null>(null);
  const [, setBoxSize] = useState(''); // the photo's room changed: the bar moves with the photo's edge
  const colorBtn = useRef<HTMLButtonElement>(null);
  const kb = useKeyboardGap(true);
  // A phone with the keyboard up for the caption: the tools give their room to the photo.
  const onlyCaption = inCaption && (kb.open || window.innerHeight < 520);
  // The size shown on the photo: at the mouse pointer, or in the middle while the slider moves.
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const dotRef = useRef<HTMLSpanElement>(null);
  const tagRef = useRef<HTMLSpanElement>(null);
  const [showSize, setShowSize] = useState<'pointer' | 'middle' | null>(null);
  const sizeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashSize = (where: 'pointer' | 'middle') => {
    setShowSize(where);
    if (sizeTimer.current) clearTimeout(sizeTimer.current);
    sizeTimer.current = setTimeout(() => setShowSize(null), 1200);
  };
  useEffect(() => () => void (sizeTimer.current && clearTimeout(sizeTimer.current)), []);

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

  // The label's size in photo pixels (the same in paint, the hit test and the typing box).
  const textPx = useCallback((w: number | undefined) => Math.max(6, Math.round(unit() * textOf(w ?? 1.4))), [unit]);
  const paint = useCallback(
    (g: CanvasRenderingContext2D, m: Mark) => {
      const u = unit();
      g.save();
      g.strokeStyle = m.c;
      g.fillStyle = m.c;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      const w = m.w ?? 1.4;
      if (m.t === 'erase') {
        g.globalCompositeOperation = 'destination-out';
        g.lineWidth = u * w * HL;
        if (!m.p.length) return g.restore();
      } else if (m.t === 'hl') {
        g.globalAlpha = 0.35;
        g.lineWidth = u * w * HL;
      } else g.lineWidth = u * w;
      const a = m.p[0];
      const b = m.p[m.p.length - 1];
      if (m.t === 'pen' || m.t === 'hl' || m.t === 'erase') {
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
        g.font = `700 ${textPx(m.w)}px system-ui, sans-serif`;
        g.textBaseline = 'middle';
        g.lineWidth = textPx(m.w) * 0.17;
        g.strokeStyle = 'rgba(0,0,0,.55)';
        g.strokeText(m.s, a.x, a.y);
        g.fillText(m.s, a.x, a.y);
      }
      g.restore();
    },
    [unit, textPx]
  );

  // All the marks. With an eraser among them they go on a layer of their own first, so it never rubs out the photo.
  const layer = useRef<HTMLCanvasElement | null>(null);
  const paintAll = useCallback(
    (g: CanvasRenderingContext2D, list: Mark[]) => {
      const gone = new Set(list.flatMap((m) => m.gone || []));
      const seen = list.filter((m) => !m.id || !gone.has(m.id));
      if (!seen.some((m) => m.t === 'erase' && m.p.length)) return seen.forEach((m) => paint(g, m));
      const l = (layer.current ??= document.createElement('canvas'));
      l.width = g.canvas.width; // (also empties it)
      l.height = g.canvas.height;
      const lg = l.getContext('2d')!;
      lg.setTransform(g.getTransform());
      seen.forEach((m) => paint(lg, m));
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.drawImage(l, 0, 0);
      g.restore();
    },
    [paint]
  );

  // Zoom: + / −, Ctrl + wheel, two fingers; the hand (or two fingers) moves the zoomed photo.
  const [handOn, setHandOn] = useState(false);
  const [space, setSpace] = useState(false); // held down: the hand for that long
  const hand = handOn || space;
  const fitted = () => {
    const box = boxRef.current;
    if (!box || !img) return { w: 0, h: 0 };
    const { iw, ih } = dims();
    const [sw, sh] = rot % 180 ? [ih, iw] : [iw, ih];
    const k = Math.min(box.clientWidth / sw, box.clientHeight / sh);
    return { w: sw * k, h: sh * k };
  };
  const zoom = usePhotoZoom({
    on: true,
    resetKey: String(rot),
    photo: fitted(),
    box: boxRef,
    draw: !hand,
    // A second finger: that is a zoom, not a mark; what the first one began is dropped.
    onMany: () => {
      cur.current = null;
      setDrawing(false);
      dragText.current = null;
      if (typingRef.current && typingRef.current.idx === null && !typingRef.current.value) {
        typingRef.current = null;
        setTyping(null);
      }
      draw();
    },
    onTap: () => {},
    onSwipe: () => {}
  });
  const zv = zoom.view;
  const zoomedRef = useRef(false);
  zoomedRef.current = zv.s > 1;
  useEffect(() => {
    if (zv.s === 1) {
      setHandOn(false);
      setSpace(false);
    }
  }, [zv.s]);

  // Screen transform: fit the turned photo in the canvas, then the zoom (ox, oy: its middle, in canvas pixels).
  const view = useCallback(() => {
    const cv = canvasRef.current!;
    const { iw, ih } = dims();
    const W = cv.width;
    const H = cv.height;
    const sw = rot % 180 ? ih : iw;
    const sh = rot % 180 ? iw : ih;
    const d = window.devicePixelRatio || 1;
    return { W, H, s: Math.min(W / sw, H / sh) * zv.s, iw, ih, ox: W / 2 + zv.x * d, oy: H / 2 + zv.y * d };
  }, [dims, rot, zv]);

  const draw = useCallback(() => {
    const cv = canvasRef.current;
    if (!cv || !img) return;
    const g = cv.getContext('2d')!;
    const { W, H, s, iw, ih, ox, oy } = view();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    g.translate(ox, oy);
    g.rotate((rot * Math.PI) / 180);
    g.scale(s, s);
    g.translate(-iw / 2, -ih / 2);
    g.drawImage(img, 0, 0, iw, ih);
    paintAll(g, [...marks.filter((_, i) => i !== hideIdx), ...(cur.current ? [cur.current] : [])]);
  }, [img, marks, paintAll, rot, view, hideIdx]);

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
      setBoxSize(`${cv.width}x${cv.height}`);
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
    const { s, iw, ih, ox, oy } = view();
    const x = ((e.clientX - r.left) * d - ox) / s;
    const y = ((e.clientY - r.top) * d - oy) / s;
    const a = (-rot * Math.PI) / 180;
    const c = Math.cos(a);
    const n = Math.sin(a);
    return { x: x * c - y * n + iw / 2, y: x * n + y * c + ih / 2 };
  };

  // Photo pixel -> CSS pixel inside the canvas box (for the typing box).
  const toScreen = (q: Pt): Pt => {
    const d = window.devicePixelRatio || 1;
    const { s, iw, ih, ox, oy } = view();
    const x = q.x - iw / 2;
    const y = q.y - ih / 2;
    const a = (rot * Math.PI) / 180;
    const c = Math.cos(a);
    const n = Math.sin(a);
    return { x: ((x * c - y * n) * s + ox) / d, y: ((x * n + y * c) * s + oy) / d };
  };
  // The label under a photo point, the top one first.
  const goneIds = () => new Set(marks.flatMap((m) => m.gone || []));
  const textAt = (q: Pt): number => {
    const g = canvasRef.current?.getContext('2d');
    if (!g) return -1;
    const gone = goneIds();
    for (let i = marks.length - 1; i >= 0; i--) {
      const m = marks[i];
      if (m.t !== 'text' || !m.s || i === hideIdx || gone.has(m.id!)) continue;
      const px = textPx(m.w);
      g.save();
      g.font = `700 ${px}px system-ui, sans-serif`;
      const w = g.measureText(m.s).width;
      g.restore();
      const a = m.p[0];
      if (q.x >= a.x - px * 0.2 && q.x <= a.x + w + px * 0.2 && q.y >= a.y - px * 0.7 && q.y <= a.y + px * 0.7) return i;
    }
    return -1;
  };
  // The mark under a photo point (the eraser's click), the top one first; `near`: how far beside a line still counts.
  const markAt = (q: Pt, near: number): number => {
    const gone = goneIds();
    const label = textAt(q);
    const far = (a: Pt, b: Pt) => {
      const len = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
      const t = len ? Math.max(0, Math.min(1, ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / len)) : 0;
      return Math.hypot(q.x - a.x - t * (b.x - a.x), q.y - a.y - t * (b.y - a.y));
    };
    for (let i = marks.length - 1; i >= 0; i--) {
      const m = marks[i];
      if (m.t === 'erase' || gone.has(m.id!)) continue;
      if (m.t === 'text') {
        if (i === label) return i;
        continue;
      }
      const a = m.p[0];
      const b = m.p[m.p.length - 1];
      const path = m.t === 'box' ? [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }, a] : m.p;
      const reach = near + (unit() * (m.w ?? 1.4) * (m.t === 'hl' ? HL : 1)) / 2;
      if (path.some((pt, k) => far(path[Math.max(0, k - 1)], pt) <= reach)) return i;
    }
    return -1;
  };
  // Labels go away whole when the eraser passes over them.
  const rubLabels = (m: Mark, from: Pt, to: Pt) => {
    const n = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / (unit() * 1.5)));
    for (let k = 0; k <= n; k++) {
      const i = textAt({ x: from.x + ((to.x - from.x) * k) / n, y: from.y + ((to.y - from.y) * k) / n });
      const id = i >= 0 ? marks[i].id! : 0;
      if (id && !m.gone?.includes(id)) m.gone = [...(m.gone || []), id];
    }
  };
  // The words typed go onto the photo (left empty: a new label is dropped, a changed one removed).
  // Read from a ref and cleared at once: the click that finishes a label also blurs its box, and that must
  // not add the same words twice.
  const typingRef = useRef(typing);
  typingRef.current = typing;
  const commitTyping = () => {
    const t = typingRef.current;
    if (!t) return;
    typingRef.current = null;
    setTyping(null);
    const words = t.value.trim().slice(0, 80);
    if (t.idx === null) {
      if (words) addMark({ t: 'text', c: t.c, p: [t.q], s: words, w: t.w });
      return;
    }
    const i = t.idx;
    setMarks((x) => (words ? x.map((m, k) => (k === i ? { ...m, s: words, w: t.w, c: t.c } : m)) : x.filter((_, k) => k !== i)));
  };
  const commitRef = useRef(commitTyping);
  commitRef.current = commitTyping;
  // The size slider, the colours and the zoom buttons work on the label being typed: going to them doesn't finish it.
  const typeRef = useRef<HTMLInputElement>(null);
  const stays = (to: EventTarget | null) => !!(to as HTMLElement | null)?.closest?.('[data-keeps-typing]') || (!!to && to === typeRef.current);
  const keepsTyping = {
    'data-keeps-typing': '1',
    onPointerUp: () => void setTimeout(() => typeRef.current?.focus(), 0),
    onBlur: (e: React.FocusEvent) => void (stays(e.relatedTarget) || commitRef.current())
  };
  const pickColor = (c: string) => {
    setColor(c);
    setTyping((t) => t && { ...t, c });
  };

  // Draws the ring (or the A) where the next mark would be, exactly as wide as it would be. Empty, so what is under
  // the arrow can still be read; its white and dark edges keep it visible on any photo.
  const placeDot = () => {
    const dot = dotRef.current;
    const tag = tagRef.current;
    const box = boxRef.current;
    if (!dot || !tag || !box) return;
    const at = showSize === 'middle' ? { x: box.clientWidth / 2, y: box.clientHeight / 2 } : pointer.current;
    const overLabel = tool === 'text' && !!pointer.current && showSize !== 'middle' && canvasRef.current?.style.cursor === 'move';
    if (!at || !img || typing || overLabel || hand) {
      dot.style.display = tag.style.display = 'none';
      return;
    }
    const scale = view().s / (window.devicePixelRatio || 1);
    const text = tool === 'text';
    const color = tool === 'erase' ? '#94a3b8' : inkColor;
    const px = text ? textPx(lineOf(size)) * scale : unit() * lineOf(size) * (tool === 'hl' || tool === 'erase' ? HL : 1) * scale;
    dot.textContent = text ? 'A' : '';
    dot.style.cssText = `display:block;left:${at.x}px;top:${at.y}px;` + (text
      ? `font:700 ${px}px/1 system-ui,sans-serif;color:${color};text-shadow:0 0 3px rgba(0,0,0,.7);transform-origin:0 50%;transform:translate(0,-50%) rotate(${rot}deg)`
      : `width:${px}px;height:${px}px;border-radius:50%;transform:translate(-50%,-50%);` + (showSize === 'middle'
        ? `background:${color};opacity:${tool === 'hl' ? 0.55 : 0.9};box-shadow:0 0 0 1.5px #fff,0 0 0 3px rgba(0,0,0,.5)`
        : `box-shadow:inset 0 0 0 ${px < 20 ? 1.5 : 2.5}px ${color},0 0 0 1.2px #fff,0 0 0 2.2px rgba(0,0,0,.45)`));
    // "Size 8" beside it; on its other side near the right edge.
    tag.textContent = `Size ${size}`;
    const side = (text ? px * 0.8 : px / 2) + (showSize === 'middle' ? 12 : 22); // clear of the arrow
    const left = at.x + side + 70 > box.clientWidth;
    tag.style.cssText = `display:${showSize ? 'block' : 'none'};top:${at.y}px;left:${left ? at.x - (text ? 12 : side) : at.x + side}px;transform:translate(${left ? '-100%' : '0'},-50%)`;
  };
  useEffect(placeDot);

  const insertEmoji = (e: string) => {
    const el = captionRef.current;
    const a = el?.selectionStart ?? caption.length;
    const b = el?.selectionEnd ?? a;
    setCaption((caption.slice(0, a) + e + caption.slice(b)).slice(0, 4000));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(a + e.length, a + e.length);
    });
  };

  const onDown = (e: React.PointerEvent) => {
    setMenu(null);
    setPanel(null);
    if (!img || e.button > 0) return; // the right button opens the menu, it draws nothing
    zoom.bind.onPointerDown?.(e);
    if (hand || zoom.touching() > 1) return;
    setEmojiOpen(false);
    const q = toPhoto(e);
    if (typing) {
      // A click elsewhere while typing finishes that label first.
      e.preventDefault();
      commitTyping();
      if (tool === 'text') return;
    }
    if (tool === 'text') {
      // Keeps the browser from moving focus off the typing box right after it opens (the click's mousedown).
      e.preventDefault();
      const i = textAt(q);
      if (i >= 0) {
        // On a label: drag to move it, or (no drag) change its words.
        (e.target as Element).setPointerCapture?.(e.pointerId);
        dragText.current = { idx: i, off: { x: q.x - marks[i].p[0].x, y: q.y - marks[i].p[0].y }, moved: false };
        return;
      }
      setTyping({ idx: null, q, value: '', c: inkColor, w: lineOf(size) });
      return;
    }
    // Nothing to rub out.
    if (tool === 'erase' && !marks.some((m) => m.t !== 'erase')) return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    setDrawing(true);
    cur.current = { t: tool, c: inkColor, p: [q, q], w: lineOf(size) };
    if (tool === 'pen' || tool === 'hl' || tool === 'erase') cur.current.p = [q];
    draw();
  };
  const onMove = (e: React.PointerEvent) => {
    zoom.bind.onPointerMove?.(e);
    if (hand || zoom.touching() > 1) return;
    // A finger has no pointer to follow.
    if (e.pointerType === 'mouse' && boxRef.current) {
      const b = boxRef.current.getBoundingClientRect();
      pointer.current = { x: e.clientX - b.left, y: e.clientY - b.top };
    } else pointer.current = null;
    const dt = dragText.current;
    if (dt) {
      const q = toPhoto(e);
      dt.moved = true;
      setMarks((x) => x.map((m, k) => (k === dt.idx ? { ...m, p: [{ x: q.x - dt.off.x, y: q.y - dt.off.y }] } : m)));
      return;
    }
    // Text chosen: the pointer shows where a label can be moved.
    if (tool === 'text' && !typing && canvasRef.current) canvasRef.current.style.cursor = textAt(toPhoto(e)) >= 0 ? 'move' : 'text';
    placeDot();
    const m = cur.current;
    if (!m) return;
    let q = toPhoto(e);
    if (m.t === 'erase') rubLabels(m, m.p[m.p.length - 1], q);
    if (m.t === 'pen' || m.t === 'hl' || m.t === 'erase') m.p.push(q);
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
  const onUp = (e: React.PointerEvent) => {
    (e.type === 'pointercancel' ? zoom.bind.onPointerCancel : zoom.bind.onPointerUp)?.(e);
    const dt = dragText.current;
    if (dt) {
      dragText.current = null;
      if (!dt.moved) {
        const m = marks[dt.idx];
        if (m) {
          setTyping({ idx: dt.idx, q: m.p[0], value: m.s || '', c: m.c, w: m.w ?? 1.4 });
          setSize(sizeOf(m.w ?? 1.4));
          setColor(m.c);
        }
      }
      return;
    }
    const m = cur.current;
    cur.current = null;
    setDrawing(false);
    if (m?.t === 'erase') {
      // A click, not a rub: the mark under it goes away whole; beside every mark it does nothing.
      const px = (window.devicePixelRatio || 1) / view().s; // one screen pixel, in photo pixels
      const a = m.p[0];
      if (m.p.every((q) => Math.hypot(q.x - a.x, q.y - a.y) < 5 * px)) {
        const i = e.type === 'pointercancel' ? -1 : markAt(a, 8 * px);
        if (i < 0) return draw();
        m.p = [];
        m.gone = [marks[i].id!];
      }
    }
    if (m) addMark(m);
  };
  const lastId = useRef(0);
  const addMark = (m: Mark) => {
    m.id = ++lastId.current;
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
  // The mouse wheel over the photo makes the line thinner / thicker; a label being typed too.
  const resize = (n: number, where: 'pointer' | 'middle') => {
    const v = Math.max(1, Math.min(SIZE_MAX, n));
    setSize(v);
    setTyping((t) => t && { ...t, w: lineOf(v) });
    flashSize(where);
  };
  const stepRef = useRef((_: number) => {});
  stepRef.current = (by) => resize(size + by, 'pointer');
  const zoomAtRef = useRef(zoom.zoomAt);
  zoomAtRef.current = zoom.zoomAt;
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    let turned = 0; // a touchpad sends many small turns: one step for each 40 px
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      // Ctrl + wheel (and two fingers on a touchpad) zooms at the pointer.
      if (e.ctrlKey || e.metaKey) return zoomAtRef.current(Math.exp(-Math.max(-60, Math.min(60, e.deltaY * (e.deltaMode ? 40 : 1))) / 250), e.clientX, e.clientY);
      turned += e.deltaY * (e.deltaMode ? 40 : 1);
      if (Math.abs(turned) < 40) return;
      stepRef.current(turned < 0 ? 1 : -1);
      turned = 0;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // The marked photo, turned as on screen.
  const exportBlob = (type = 'image/jpeg'): Promise<Blob | null> => {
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
    paintAll(g, marks);
    return new Promise((res) => out.toBlob((b) => res(b), type, 0.9));
  };
  const fileName = `${name.replace(/\.[a-z0-9]+$/i, '') || 'photo'}-marked.jpg`;

  const send = async () => {
    if (!onSend || busy || typing) return;
    setBusy(true);
    try {
      const b = await exportBlob();
      if (b) onSend(b, fileName, caption.trim() || undefined, captionNames.kept(caption));
    } finally {
      setBusy(false);
    }
  };
  const download = async () => {
    if (busy || typing) return;
    setBusy(true);
    try {
      const b = await exportBlob();
      if (b) await saveBlobCrossPlatform(b, fileName);
    } finally {
      setBusy(false);
    }
  };
  // Copy: the marked photo alone, to paste in a chat or anywhere. (The browser's own "Copy image" took the
  // whole drawing area, with the empty room beside the photo — white bars once pasted; so right-click has our menu.)
  const canCopy = typeof ClipboardItem !== 'undefined' && !!navigator.clipboard?.write;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [note, setNote] = useState('');
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(''), 2200);
    return () => clearTimeout(t);
  }, [note]);
  const copy = async () => {
    setMenu(null);
    if (!canCopy || !img || busy || typing) return;
    try {
      // Given as a promise, so the copy still counts as part of the click.
      const png = exportBlob('image/png').then((b) => b || Promise.reject(new Error('no picture')));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      setNote('Photo copied');
    } catch {
      setNote('Could not copy the photo');
    }
  };
  const menuRef = useRef(menu);
  menuRef.current = menu;
  const copyRef = useRef(copy);
  copyRef.current = copy;
  const close = async () => {
    const what = marks.length ? (caption.trim() ? 'marks and caption' : 'marks') : 'caption';
    if ((marks.length || caption.trim()) && !(await confirmDialog(`Discard your ${what}? The photo itself is not changed.`, { title: `Discard ${what}`, confirmLabel: 'Discard', tone: 'danger' }))) return;
    onClose();
  };
  // The phone's Back button and Esc ask the same (the latest marks, not the first render's).
  const closeRef = useRef(close);
  closeRef.current = close;
  const emojiRef = useRef(emojiOpen);
  emojiRef.current = emojiOpen;
  useBackButtonClose(true, () => void closeRef.current());
  useBackButtonClose(emojiOpen, () => setEmojiOpen(false));
  const fullRef = useRef(full);
  fullRef.current = full;
  useBackButtonClose(full, () => setFull(false));
  const panelRef = useRef(panel);
  panelRef.current = panel;
  useBackButtonClose(!!panel, () => setPanel(null));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('.liquid-glass-backdrop')) return;
      // Typing a label: its own box handles Enter / Esc / Ctrl+Z.
      if ((e.target as HTMLElement)?.dataset?.markupTyping) return;
      if (e.key === 'Escape' && menuRef.current) return setMenu(null);
      if (e.key === 'Escape' && emojiRef.current) return setEmojiOpen(false);
      if (e.key === 'Escape' && panelRef.current) return setPanel(null);
      // Writing the caption: its own Ctrl+Z; Esc leaves the box.
      if (e.target === captionRef.current) {
        if (e.key === 'Escape') captionRef.current?.blur();
        return;
      }
      // Space held: the hand, while the photo is zoomed. (A button clicked before must not be pressed by it.)
      if (e.key === ' ') {
        e.preventDefault();
        if (zoomedRef.current && !cur.current && !dragText.current) setSpace(true);
        return;
      }
      if (e.key === 'Escape' && fullRef.current) return setFull(false);
      if (e.key === 'Escape') void closeRef.current();
      // Ctrl+Z undo, Ctrl+Y / Ctrl+Shift+Z redo (⌘ on a Mac).
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        (e.shiftKey ? redoRef : undoRef).current();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redoRef.current();
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        void copyRef.current();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key !== ' ') return;
      setSpace(false);
      const el = e.target as HTMLElement;
      if (!el?.dataset?.markupTyping && el !== captionRef.current && !document.querySelector('.liquid-glass-backdrop')) e.preventDefault();
    };
    const letGo = () => setSpace(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', letGo);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', letGo);
    };
  }, []);

  // The bar of tools.
  const barBtn = (on: boolean) =>
    `${room ? 'w-[42px] h-[42px] rounded-[15px] shrink-0 [@media(max-height:759px)]:h-[34px] [@media(max-height:679px)]:!h-7' : 'flex-1 min-w-[27px] max-w-9 h-10 rounded-[13px]'} flex items-center justify-center disabled:opacity-40 ${on ? 'bg-[var(--g-accent,#f97316)] text-[#ffffff]' : 'text-[#ffffff] hover:bg-[#3a3e46]'}`;
  const named = (label: string) => ({
    onPointerEnter: (e: React.PointerEvent<HTMLElement>) => void (room && e.pointerType === 'mouse' && setTip({ label, at: wide ? e.currentTarget.offsetTop + e.currentTarget.offsetHeight / 2 : e.currentTarget.offsetLeft + e.currentTarget.offsetWidth / 2 })),
    onPointerLeave: () => setTip(null)
  });
  const rule = <span aria-hidden="true" className={`bg-[#4a4d55] shrink-0 ${wide ? 'h-px mx-2 my-1' : 'w-px my-2 mx-0.5'}`} />;
  const undoRedo = (cls: string) => (
    <>
      <button type="button" onClick={undo} disabled={!marks.length} aria-label="Undo" title="Undo (Ctrl+Z)" className={cls}>
        <Undo2 className="w-5 h-5" />
      </button>
      <button type="button" onClick={redo} disabled={!undone.length} aria-label="Redo" title="Redo (Ctrl+Y)" className={cls}>
        <Redo2 className="w-5 h-5" />
      </button>
    </>
  );
  const bar = (
    <div className={`relative max-w-full max-h-full flex ${room ? '' : 'w-full justify-center'}`} data-testid="markup-bar">
      <div role="toolbar" aria-label="Marking tools" aria-orientation={wide ? 'vertical' : 'horizontal'} className={`flex rounded-[22px] bg-[#24272d] border border-[#3d3f46] shadow-xl no-scrollbar ${wide ? 'flex-col gap-[3px] [@media(max-height:679px)]:gap-px p-1.5 overflow-y-auto' : `overflow-x-auto ${room ? 'gap-[3px] p-1.5' : 'flex-1 max-w-[400px] p-1'}`}`}>
        {TOOLS.map(({ k, label, Icon }) => (
          <button
            key={k}
            type="button"
            onClick={() => {
              setTool(k);
              setHandOn(false);
              setPanel(null);
            }}
            aria-pressed={tool === k && !hand}
            aria-label={label}
            {...named(label)}
            className={barBtn(tool === k && !hand)}
          >
            <Icon className="w-5 h-5" />
          </button>
        ))}
        {rule}
        <span {...keepsTyping} className={`flex ${room ? 'shrink-0' : 'flex-1 min-w-[27px] max-w-9'}`}>
          <button ref={colorBtn} type="button" onClick={() => setPanel(colorOpen ? null : 'colour')} aria-label="Colour and size" aria-expanded={colorOpen} data-testid="markup-color" {...named('Colour and size')} className={`${barBtn(false)} ${colorOpen ? 'bg-[#3a3e46]' : ''}`}>
            <span className="w-6 h-6 rounded-full border-2 border-[#ffffff]" style={{ background: inkColor }} />
          </button>
        </span>
        {rule}
        {room ? (
          // Always the same buttons, so + stays under the mouse while it is pressed.
          <span {...keepsTyping} data-testid="markup-zoom" className={`flex items-center gap-[3px] [@media(max-height:679px)]:gap-px shrink-0 ${wide ? 'flex-col' : 'flex-row-reverse'}`}>
            <button type="button" onClick={() => zoom.zoomBy(1.4)} disabled={!img || zoom.scale >= 5} aria-label="Zoom in" {...named('Zoom in (Ctrl + mouse wheel)')} className={barBtn(false)}>
              <Plus className="w-5 h-5" />
            </button>
            <button type="button" onClick={() => zoom.zoomBy(0.01)} disabled={!img} aria-label="Whole photo" {...named('Whole photo')} className="w-[42px] h-6 rounded-lg text-[11px] font-semibold tabular-nums text-[#ffffff] hover:bg-[#3a3e46]">
              {Math.round(zoom.scale * 100)}%
            </button>
            <button type="button" onClick={() => zoom.zoomBy(1 / 1.4)} disabled={zoom.scale <= 1} aria-label="Zoom out" {...named('Zoom out')} className={barBtn(false)}>
              <Minus className="w-5 h-5" />
            </button>
          </span>
        ) : (
          undoRedo(barBtn(false))
        )}
        {room && (
          <span {...keepsTyping} className="flex shrink-0">
            <button type="button" onClick={() => setHandOn((v) => !v)} disabled={zoom.scale <= 1} aria-pressed={hand} aria-label="Move the photo" {...named('Move the photo (hold Space and drag)')} className={barBtn(hand)}>
              <Hand className="w-5 h-5" />
            </button>
          </span>
        )}
        {room && (
          <>
            {rule}
            <button type="button" onClick={() => setPanel(panel === 'place' ? null : 'place')} aria-label="Move the tools" aria-expanded={panel === 'place'} data-testid="markup-move-bar" {...named('Move the tools')} className={`${barBtn(false)} ${panel === 'place' ? 'bg-[#3a3e46]' : ''}`}>
              {(() => {
                const At = PLACES.find((x) => x.k === place)!.Icon;
                return <At className="w-5 h-5" />;
              })()}
            </button>
          </>
        )}
      </div>
      {tip && room && !panel && (
        <span aria-hidden="true" className={`pointer-events-none absolute whitespace-nowrap rounded-[9px] bg-[#ffffff] text-[#0f172a] px-2.5 py-1 text-xs font-semibold shadow-lg ${wide ? 'right-full mr-2 -translate-y-1/2' : onTop ? 'top-full mt-2 -translate-x-1/2' : 'bottom-full mb-2 -translate-x-1/2'}`} style={wide ? { top: tip.at } : { left: tip.at }}>
          {tip.label}
        </span>
      )}
      {panel === 'place' && room && (
        <div role="menu" aria-label="Move the tools" data-testid="markup-places" className={`absolute z-20 flex gap-1 rounded-[20px] bg-[#24272d] border border-[#3d3f46] shadow-xl p-1.5 text-[#ffffff] ${wide ? 'right-full mr-3 bottom-0' : onTop ? 'right-0 top-full mt-2' : 'right-0 bottom-full mb-2'}`}>
          {PLACES.map(({ k, label, Icon }) => (
            <button key={k} type="button" role="menuitemradio" aria-checked={place === k} onClick={() => moveBar(k)} className={`w-[62px] py-2 rounded-[14px] flex flex-col items-center gap-1 text-[11px] font-semibold ${place === k ? 'bg-[var(--g-accent,#f97316)]' : 'hover:bg-[#3a3e46]'}`}>
              <Icon className="w-5 h-5" />
              {label}
            </button>
          ))}
        </div>
      )}
      {colorOpen && (
        <div
          {...keepsTyping}
          data-testid="markup-colors"
          className={`absolute z-20 w-[244px] rounded-[22px] bg-[#24272d] border border-[#3d3f46] shadow-xl p-3.5 text-[#ffffff] ${wide ? 'right-full mr-3' : onTop ? 'right-0 top-full mt-2' : 'right-0 bottom-full mb-2'}`}
          style={wide ? { top: Math.max(0, (colorBtn.current?.offsetTop ?? 0) - 52) } : undefined}
        >
          <p className="text-xs text-[#9aa3af] mb-2.5">Colour</p>
          <div className="flex items-center justify-between">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => pickColor(c)}
                aria-label={`Colour ${c}`}
                aria-pressed={inkColor === c}
                className={`w-[26px] h-[26px] rounded-full border-2 ${inkColor === c ? 'border-[#ffffff] ring-2 ring-[#ffffff] ring-offset-2 ring-offset-[#24272d]' : 'border-[#6b7280]'}`}
                style={{ background: c }}
              />
            ))}
            {/* Any other colour. */}
            <label
              title="Pick any colour"
              className={`relative w-[26px] h-[26px] rounded-full border-2 cursor-pointer overflow-hidden ${!COLORS.includes(inkColor) ? 'border-[#ffffff] ring-2 ring-[#ffffff] ring-offset-2 ring-offset-[#24272d]' : 'border-[#6b7280]'}`}
              style={{ background: COLORS.includes(inkColor) ? 'conic-gradient(#ef4444, #facc15, #22c55e, #3b82f6, #a855f7, #ef4444)' : inkColor }}
            >
              <input type="color" value={inkColor} onChange={(e) => pickColor(e.target.value)} aria-label="Pick any colour" data-testid="markup-color-picker" className="absolute inset-0 opacity-0 cursor-pointer" />
            </label>
          </div>
          {/* Line size, thin to thick (the mouse wheel over the photo too). */}
          <p className="text-xs text-[#9aa3af] mt-4 mb-1.5">{tool === 'text' ? 'Text size' : tool === 'erase' ? 'Eraser size' : 'Line size'}</p>
          <div className="flex items-center gap-2.5">
            <input type="range" min={1} max={SIZE_MAX} value={size} onChange={(e) => resize(Number(e.target.value), 'middle')} aria-label="Line size" data-testid="markup-size" className="flex-1 min-w-0 accent-[var(--g-accent,#f97316)]" />
            <span className="w-5 text-right text-sm font-semibold tabular-nums">{size}</span>
          </div>
        </div>
      )}
    </div>
  );
  // A phone: beside the photo (with room it is in the bar).
  const zoomCtl = img && !room && (
          <div data-testid="markup-zoom" {...keepsTyping} className={`z-10 flex items-center transition-opacity ${full && drawing ? 'opacity-0' : ''} rounded-full bg-[#1f2024]/90 border border-[#3d3f46] text-[#ffffff] absolute right-3 top-1/2 -translate-y-1/2 flex-col`}>
            <button type="button" onClick={() => zoom.zoomBy(1.4)} disabled={zoom.scale >= 5} aria-label="Zoom in" title="Zoom in (Ctrl + mouse wheel, or two fingers)" className="w-11 h-11 flex items-center justify-center disabled:opacity-40">
              <Plus className="w-5 h-5" />
            </button>
            <button type="button" onClick={() => zoom.zoomBy(0.01)} aria-label="Whole photo" title="Whole photo" className="w-11 h-7 text-[11px] font-semibold tabular-nums">
              {Math.round(zoom.scale * 100)}%
            </button>
            <button type="button" onClick={() => zoom.zoomBy(1 / 1.4)} disabled={zoom.scale <= 1} aria-label="Zoom out" title="Zoom out" className="w-11 h-11 flex items-center justify-center disabled:opacity-40">
              <Minus className="w-5 h-5" />
            </button>
            {zoom.scale > 1 && (
              <button type="button" onClick={() => setHandOn((v) => !v)} aria-pressed={hand} aria-label="Move the photo" title="Move the photo (hold Space and drag)" className={`w-9 h-9 mb-1 rounded-full flex items-center justify-center ${hand ? 'bg-[#ffffff] text-[#0f172a]' : ''}`}>
                <Hand className="w-5 h-5" />
              </button>
            )}
          </div>
        );
  // The bar stands at the photo's right edge, or at the side of the screen when the photo fills its room.
  const barLeft = (() => {
    const w = boxRef.current?.clientWidth ?? 0;
    return (zv.s > 1 ? w : (w + fitted().w) / 2) + 12;
  })();

  // Full screen: what floats over the photo steps aside while a mark is drawn.
  const aside = `transition-opacity duration-150 ${drawing ? 'opacity-0 [&_*]:pointer-events-none' : '[&_button]:pointer-events-auto [&_textarea]:pointer-events-auto [&_[role=toolbar]]:pointer-events-auto [&_[data-testid=markup-colors]]:pointer-events-auto [&_[data-testid=markup-emoji]]:pointer-events-auto'}`;
  const iconBtn = 'w-10 h-10 rounded-full bg-[#2a2d33] hover:bg-[#3a3e46] flex items-center justify-center shrink-0 disabled:opacity-40';
  return createPortal(
    <div className="fixed inset-0 z-[96] flex flex-col bg-black text-white select-none" role="dialog" aria-modal="true" aria-label="Mark on photo" data-testid="chat-photo-markup">
      <StatusIconsFor layer={STATUS_LAYER.overlay} icons="white" />
      <div className={full ? `absolute inset-x-0 top-0 z-20 pointer-events-none ${aside}` : 'contents'}>
      <div className="flex items-center gap-2 px-3 shrink-0" style={{ paddingTop: 'calc(var(--native-safe-area-inset-top, env(safe-area-inset-top, 0px)) + 0.6rem)', paddingBottom: '0.6rem' }}>
        {full ? (
          <button type="button" onClick={() => setFull(false)} aria-label="Leave full screen" title="Leave full screen (Esc)" className={iconBtn}>
            <Minimize2 className="w-5 h-5" />
          </button>
        ) : (
          <button type="button" onClick={() => void close()} aria-label="Close" className={iconBtn}>
            <X className="w-5 h-5" />
          </button>
        )}
        <p className="flex-1 min-w-0 text-sm font-semibold truncate px-1">{full ? '' : 'Mark on photo'}</p>
        {room && undoRedo(iconBtn)}
        {!full && (
          <button
            type="button"
            onClick={() => {
              setPanel(null);
              setMenu(null);
              setFull(true);
            }}
            disabled={!img}
            aria-label="Full screen"
            title="Full screen"
            className={iconBtn}
          >
            <Maximize2 className="w-5 h-5" />
          </button>
        )}
        <button type="button" onClick={() => setRot((r) => (r + 90) % 360)} aria-label="Rotate" title="Rotate" className={iconBtn}>
          <RotateCw className="w-5 h-5" />
        </button>
        {canCopy && (
          <button type="button" onClick={() => void copy()} disabled={!img || busy} aria-label="Copy" title="Copy the photo (Ctrl+C)" className={iconBtn}>
            <Copy className="w-5 h-5" />
          </button>
        )}
        <button type="button" onClick={() => void download()} disabled={!img || busy} aria-label="Download" title="Download" className={iconBtn}>
          <Download className="w-5 h-5" />
        </button>
      </div>

      {/* At the top: in the title's row when there is room for both, else a row under it. */}
      {onTop && (
        <div className="relative z-20 shrink-0 flex justify-center px-3 pb-2 min-[1240px]:h-0 min-[1240px]:p-0 min-[1240px]:pointer-events-none">
          <div className="pointer-events-auto min-w-0 flex min-[1240px]:absolute min-[1240px]:bottom-0.5">{bar}</div>
        </div>
      )}
      </div>
      <div className="relative flex-1 min-h-0">
      <div ref={boxRef} className={`absolute inset-y-0 left-0 overflow-hidden ${wide && !full ? 'right-[80px]' : 'right-0'}`} style={{ touchAction: 'none' }}>
        <canvas
          ref={canvasRef}
          className="absolute inset-0 w-full h-full"
          style={{ cursor: hand ? 'grab' : tool === 'text' ? 'text' : 'default', touchAction: 'none' }}
          onContextMenu={(e) => {
            e.preventDefault();
            // A long press on a phone is a mark being drawn, not a menu.
            if (!img || typing || (e.nativeEvent as PointerEvent).pointerType === 'touch') return;
            const b = boxRef.current!.getBoundingClientRect();
            setMenu({ x: Math.max(0, Math.min(e.clientX - b.left, b.width - 190)), y: Math.max(0, Math.min(e.clientY - b.top, b.height - 100)) });
          }}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onPointerLeave={() => {
            pointer.current = null;
            placeDot();
          }}
        />
        {menu && (
          <div role="menu" data-testid="markup-menu" className="absolute z-20 w-[182px] rounded-2xl p-1.5 bg-[#1f2024] border border-[#3d3f46] text-[#ffffff] text-sm shadow-xl" style={{ left: menu.x, top: menu.y }}>
            {canCopy && (
              <button type="button" role="menuitem" onClick={() => void copy()} className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-[#3a3e46]">
                <Copy className="w-4 h-4" /> Copy photo
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(null);
                void download();
              }}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-[#3a3e46]"
            >
              <Download className="w-4 h-4" /> Download
            </button>
          </div>
        )}
        {note && (
          <span role="status" className="pointer-events-none absolute z-20 top-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-[#ffffff] text-[#0f172a] px-4 py-1.5 text-xs font-semibold shadow-lg">
            {note}
          </span>
        )}
        <span ref={dotRef} data-testid="markup-dot" aria-hidden="true" className="pointer-events-none absolute" style={{ display: 'none' }} />
        <span ref={tagRef} data-testid="markup-size-tag" className="pointer-events-none absolute whitespace-nowrap rounded-full bg-[#0f1115]/90 text-[#ffffff] px-2.5 py-0.5 text-xs font-semibold" style={{ display: 'none' }} />
        {zoomCtl}
        {typing && img && (() => {
          const at = toScreen(typing.q);
          const d = window.devicePixelRatio || 1;
          const fs = Math.max(8, (textPx(typing.w) * view().s) / d);
          return (
            <input
              ref={typeRef}
              autoFocus
              data-markup-typing="1"
              data-testid="markup-text-input"
              value={typing.value}
              maxLength={80}
              placeholder="Type here"
              onChange={(e) => setTyping({ ...typing, value: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitRef.current();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  typingRef.current = null;
                  setTyping(null);
                }
              }}
              onBlur={(e) => stays(e.relatedTarget) || commitRef.current()}
              className="absolute bg-black/20 outline-none border border-dashed border-white/80 rounded px-1 placeholder:text-white/50"
              style={{
                left: at.x - 4,
                top: at.y - fs * 0.75,
                height: fs * 1.5,
                width: typing.value ? (typing.value.length + 1.5) * fs * 0.66 + 10 : fs * 5.2 + 10,
                fontSize: fs,
                fontWeight: 700,
                fontFamily: 'system-ui, sans-serif',
                color: typing.c,
                textShadow: '0 0 3px rgba(0,0,0,.55)',
                transform: rot ? `rotate(${rot}deg)` : undefined,
                transformOrigin: `4px ${fs * 0.75}px`
              }}
            />
          );
        })()}
        {!img && (
          <div className="absolute inset-0 flex items-center justify-center text-sm text-white/70">
            {failed ? 'The photo could not be opened.' : <div className="w-10 h-10 rounded-full border-2 border-white/30 border-t-white animate-spin" />}
          </div>
        )}
      </div>
      {wide && img && (
        <div className={`pointer-events-none absolute z-10 flex items-center py-1 ${full ? `right-3 top-14 bottom-[72px] ${aside}` : 'inset-y-0'}`} style={full ? undefined : { left: barLeft }}>
          <div className={`max-h-full flex ${full && drawing ? '' : 'pointer-events-auto'}`}>{bar}</div>
        </div>
      )}
      </div>

      <div className={full ? `absolute inset-x-0 bottom-0 z-20 px-3 pt-2 space-y-2 pointer-events-none ${aside}` : 'shrink-0 border-t border-[#2a2d33] px-3 pt-2 space-y-2'} style={{ paddingBottom: kb.gap ? kb.gap + 8 : 'calc(var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + 0.75rem)' }}>
        {!wide && !onTop && !onlyCaption && (
          <div className="relative flex items-center justify-center gap-2">
            {bar}
          </div>
        )}
        {onSend && (
          <div className={`relative flex items-end gap-2.5 ${full ? 'max-w-2xl mx-auto' : ''}`}>
            {emojiOpen && (
              <div className="absolute bottom-full left-0 mb-2 w-[340px] max-w-full z-10 text-slate-900" data-testid="markup-emoji">
                <div className="liquid-glass liquid-glass-in rounded-[32px] p-2">
                  <EmojiPicker className="rounded-[23px] bg-white/80 p-3" onPick={insertEmoji} />
                </div>
              </div>
            )}
            <CaptionMentionList m={captionNames} token={token} />
            <div className="flex-1 min-w-0 flex items-end rounded-[23px] border border-[#3d3f46] bg-[#1f2024] focus-within:border-orange-400">
              {/* A phone has emoji on its own keyboard. */}
              <button type="button" onClick={() => setEmojiOpen((v) => !v)} aria-label="Emoji" title="Emoji" aria-expanded={emojiOpen} className="hidden md:flex w-11 h-11 items-center justify-center shrink-0 text-[#9aa3af] hover:text-[#ffffff]">
                <Smile className="w-5 h-5" />
              </button>
              <textarea
                ref={captionRef}
                rows={1}
                value={caption}
                maxLength={4000}
                data-testid="markup-caption"
                aria-label="Caption"
                placeholder="Add a caption…"
                onFocus={() => setInCaption(true)}
                onBlur={() => {
                  setInCaption(false);
                  captionNames.close();
                }}
                onChange={(e) => {
                  setCaption(e.target.value);
                  captionNames.read(e.target);
                }}
                onClick={(e) => captionNames.read(e.currentTarget)}
                onKeyUp={(e) => /^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key) && captionNames.read(e.currentTarget)}
                onKeyDown={(e) => {
                  if (captionNames.onKey(e)) return;
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send();
                  }
                }}
                className="markup-caption flex-1 min-w-0 select-text resize-none px-4 md:pl-0 py-3 text-sm leading-5 outline-none max-h-28 text-[#ffffff] placeholder:text-[#9aa3af]"
                style={{ fieldSizing: 'content' } as React.CSSProperties}
              />
            </div>
            <button type="button" onClick={() => void send()} disabled={!img || busy} aria-label="Send in this chat" title="Send in this chat" className="w-12 h-12 rounded-full bg-[var(--g-accent,#f97316)] text-[#ffffff] flex items-center justify-center shrink-0 disabled:opacity-50">
              <Send className="w-5 h-5" />
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
};
