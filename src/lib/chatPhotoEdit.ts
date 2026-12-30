// Chat -> edit photos before sending (users.can_edit_chat_photos): the edits
// on one photo, kept as a list of steps so they can be undone / redone, and
// drawn onto the photo on the device. Each step's positions are fractions
// (0..1) of the picture as it was at that step, so a rotate or crop earlier
// in the list never moves a later drawing. The edited photo replaces the
// original only when it is sent (chat/ChatAttachPreview.tsx).

export type EditOp =
  | { t: 'rotate' }
  | { t: 'crop'; r: [number, number, number, number] }
  | { t: 'pen'; c: string; w: number; pts: number[] }
  | { t: 'box'; c: string; w: number; r: [number, number, number, number] }
  | { t: 'arrow'; c: string; w: number; a: [number, number, number, number] }
  | { t: 'blur'; r: [number, number, number, number] }
  | { t: 'text'; c: string; s: number; x: number; y: number; text: string; emoji?: boolean };

export const EDIT_COLORS = ['#ef4444', '#f97316', '#facc15', '#22c55e', '#3b82f6', '#111827', '#ffffff'];
// Stroke widths as a fraction of the picture's width: thin / medium / thick.
// Letter height as a fraction of the picture's width: smallest, largest, at first.
export const TEXT_SIZE = { min: 0.015, max: 0.25, start: 0.05 };
export const TEXT_FONT = 'Inter, "Noto Sans Bengali", "Hind Siliguri", system-ui, sans-serif';
/** The outline that keeps a colour readable on any photo. */
export const textEdge = (c: string) => (c === '#ffffff' || c === '#facc15' ? 'rgba(0,0,0,0.75)' : 'rgba(255,255,255,0.9)');
export const EDIT_WIDTHS = [0.004, 0.008, 0.014];
// The edited photo is drawn at up to this many pixels in all (keeps big phone photos quick). Not a limit on the longest
// side: that made a long screenshot too narrow to read (30 Dec 2026).
const MAX_PIXELS = 2560 * 1920;

const norm = (r: [number, number, number, number]): [number, number, number, number] => {
  const [x, y, w, h] = r;
  return [w < 0 ? x + w : x, h < 0 ? y + h : y, Math.abs(w), Math.abs(h)];
};

export async function loadBitmap(file: File): Promise<ImageBitmap> {
  // Honours the photo's own EXIF orientation, like the preview.
  return createImageBitmap(file);
}

function baseCanvas(bmp: ImageBitmap): HTMLCanvasElement {
  const k = Math.min(1, Math.sqrt(MAX_PIXELS / (bmp.width * bmp.height)), 16384 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k));
  c.height = Math.max(1, Math.round(bmp.height * k));
  const g = c.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, c.width, c.height);
  return c;
}

/** Draws one step onto `c` and returns the canvas to go on with (rotate / crop make a new one). */
export function applyOp(c: HTMLCanvasElement, op: EditOp): HTMLCanvasElement {
  const W = c.width;
  const H = c.height;
  if (op.t === 'rotate') {
    const n = document.createElement('canvas');
    n.width = H;
    n.height = W;
    const g = n.getContext('2d')!;
    g.translate(H / 2, W / 2);
    g.rotate(Math.PI / 2);
    g.drawImage(c, -W / 2, -H / 2);
    return n;
  }
  if (op.t === 'crop') {
    const [x, y, w, h] = norm(op.r);
    const n = document.createElement('canvas');
    n.width = Math.max(1, Math.round(w * W));
    n.height = Math.max(1, Math.round(h * H));
    n.getContext('2d')!.drawImage(c, x * W, y * H, w * W, h * H, 0, 0, n.width, n.height);
    return n;
  }
  const g = c.getContext('2d')!;
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  if (op.t === 'pen') {
    g.strokeStyle = op.c;
    g.lineWidth = Math.max(1, op.w * W);
    g.beginPath();
    for (let i = 0; i < op.pts.length; i += 2) {
      const px = op.pts[i] * W;
      const py = op.pts[i + 1] * H;
      if (i === 0) g.moveTo(px, py);
      else g.lineTo(px, py);
    }
    if (op.pts.length === 2) g.lineTo(op.pts[0] * W + 0.1, op.pts[1] * H);
    g.stroke();
  } else if (op.t === 'box') {
    const [x, y, w, h] = norm(op.r);
    g.strokeStyle = op.c;
    g.lineWidth = Math.max(1, op.w * W);
    g.strokeRect(x * W, y * H, w * W, h * H);
  } else if (op.t === 'arrow') {
    const [x1, y1, x2, y2] = [op.a[0] * W, op.a[1] * H, op.a[2] * W, op.a[3] * H];
    const lw = Math.max(1, op.w * W);
    g.strokeStyle = op.c;
    g.fillStyle = op.c;
    g.lineWidth = lw;
    g.beginPath();
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    g.stroke();
    const ang = Math.atan2(y2 - y1, x2 - x1);
    const head = Math.max(lw * 4, W * 0.02);
    g.beginPath();
    g.moveTo(x2, y2);
    g.lineTo(x2 - head * Math.cos(ang - Math.PI / 7), y2 - head * Math.sin(ang - Math.PI / 7));
    g.lineTo(x2 - head * Math.cos(ang + Math.PI / 7), y2 - head * Math.sin(ang + Math.PI / 7));
    g.closePath();
    g.fill();
  } else if (op.t === 'blur') {
    // Pixelated: the part is drawn tiny and back up, so it can't be read.
    const [x, y, w, h] = norm(op.r);
    const rx = Math.round(x * W);
    const ry = Math.round(y * H);
    const rw = Math.max(1, Math.round(w * W));
    const rh = Math.max(1, Math.round(h * H));
    const block = Math.max(6, Math.round(W / 70));
    const t = document.createElement('canvas');
    t.width = Math.max(1, Math.round(rw / block));
    t.height = Math.max(1, Math.round(rh / block));
    const tg = t.getContext('2d')!;
    tg.imageSmoothingEnabled = true;
    tg.drawImage(c, rx, ry, rw, rh, 0, 0, t.width, t.height);
    g.imageSmoothingEnabled = false;
    g.drawImage(t, 0, 0, t.width, t.height, rx, ry, rw, rh);
  } else if (op.t === 'text') {
    const size = Math.max(10, op.s * W);
    g.font = `${op.emoji ? '' : 'bold '}${size}px ${TEXT_FONT}`;
    g.textBaseline = 'middle';
    g.textAlign = 'center';
    if (!op.emoji) {
      g.lineWidth = Math.max(2, size / 7);
      g.strokeStyle = textEdge(op.c);
      g.strokeText(op.text, op.x * W, op.y * H);
      g.fillStyle = op.c;
    }
    g.fillText(op.text, op.x * W, op.y * H);
  }
  g.restore();
  return c;
}

/** The text step under a point of the picture as it is now (its place in the list), or -1.
 *  Texts from before a later rotate / crop are part of the picture by then. */
export function textStepAt(ops: EditOp[], c: HTMLCanvasElement, x: number, y: number): number {
  const g = c.getContext('2d')!;
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i];
    if (op.t === 'rotate' || op.t === 'crop') return -1;
    if (op.t !== 'text' || op.emoji) continue;
    const size = Math.max(10, op.s * c.width);
    g.save();
    g.font = `bold ${size}px ${TEXT_FONT}`;
    const w = g.measureText(op.text).width;
    g.restore();
    // A small text still gets a finger's room.
    const room = c.width * 0.02;
    if (Math.abs(x - op.x) * c.width <= w / 2 + room && Math.abs(y - op.y) * c.height <= size * 0.6 + room) return i;
  }
  return -1;
}

/** The photo with every step drawn on it. */
export function renderEdits(bmp: ImageBitmap, ops: EditOp[]): HTMLCanvasElement {
  let c = baseCanvas(bmp);
  for (const op of ops) c = applyOp(c, op);
  return c;
}

/** The edited photo as a file to send (JPEG, or PNG for a PNG). */
export async function editedFile(file: File, ops: EditOp[]): Promise<File> {
  if (!ops.length) return file;
  const bmp = await loadBitmap(file);
  const c = renderEdits(bmp, ops);
  bmp.close?.();
  const type = /png/i.test(file.type) ? 'image/png' : 'image/jpeg';
  const blob: Blob | null = await new Promise((ok) => c.toBlob(ok, type, 0.92));
  if (!blob) return file;
  const base = file.name.replace(/\.[^.]+$/, '') || 'photo';
  return new File([blob], `${base}${type === 'image/png' ? '.png' : '.jpg'}`, { type, lastModified: Date.now() });
}
