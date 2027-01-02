/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Photos are made smaller on the device before they go up (a phone photo is 3-8 MB). Only ordinary JPEG / PNG /
// WebP above CHAT_PHOTO_MIN_BYTES; GIFs (animation), SVG, HEIC and anything the browser cannot decode are sent as
// they are, and so is a photo without hidden metadata whose result is not clearly smaller.
// Re-encoding also drops the photo's hidden metadata (camera, GPS position).
//
// The size is a limit on all the pixels together, not on the longest side (30 Dec 2026): 2048 px on the longest
// side left a long phone screenshot (1080 x 8000) only 276 px wide, so nothing on it could be read.

export interface PhotoSize {
  // Width x height of the result, at most.
  pixels: number;
  // JPEG quality.
  quality: number;
  // A picture up to this many bytes (and about twice `pixels`) goes as it is, unless it carries hidden metadata.
  keepBytes: number;
}
// A photo sent in a chat (30 Dec 2026; was 2048 px and 85%, and people sent photos as documents to keep them
// readable): 8 megapixels is about 3264 x 2448.
export const CHAT_PHOTO: PhotoSize = { pixels: 8_000_000, quality: 0.9, keepBytes: 3 * 1024 * 1024 };
// Project Photos and a leave's medical papers: as before for an ordinary photo (2048 x 1536).
export const SMALL_PHOTO: PhotoSize = { pixels: 2048 * 1536, quality: 0.85, keepBytes: 0 };
export const CHAT_PHOTO_MIN_BYTES = 300 * 1024;
// Browsers draw nothing on a canvas with a longer side.
const CANVAS_MAX_SIDE = 16384;

/** The picture on a canvas of at most `pixels`, on white (JPEG has no transparency: clear parts would be black). */
async function drawWithin(blob: Blob, pixels: number): Promise<{ canvas: HTMLCanvasElement; scale: number } | null> {
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  const drawn = drawPicture(bmp, pixels);
  bmp.close?.();
  return drawn;
}
function drawPicture(bmp: ImageBitmap | HTMLCanvasElement, pixels: number): { canvas: HTMLCanvasElement; scale: number } | null {
  const scale = Math.min(1, Math.sqrt(pixels / (bmp.width * bmp.height)), CANVAS_MAX_SIDE / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // The browser's default ('low') leaves small letters jagged when a photo is made much smaller.
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return { canvas, scale };
}

const toJpeg = (canvas: HTMLCanvasElement, quality: number) => new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', quality));

/** A PNG / WebP picture as a JPEG of the same size, for saving (30 Dec 2026); a JPEG comes back untouched, null when it
 *  is not such a picture (a GIF would stop moving) or can't be drawn. */
export async function asJpeg(blob: Blob): Promise<Blob | null> {
  const type = (blob.type || '').toLowerCase();
  if (type === 'image/jpeg' || type === 'image/jpg') return blob;
  if (!['image/png', 'image/webp'].includes(type) || typeof createImageBitmap !== 'function') return null;
  try {
    // A phone's browser gives an empty canvas above some 16 megapixels.
    const drawn = await drawWithin(blob, 16_000_000);
    return drawn && (await toJpeg(drawn.canvas, 0.95));
  } catch {
    return null;
  }
}
export const jpgName = (name: string) => (name.replace(/\.(png|webp|jpe?g|jfif|gif|bmp|avif|heic)$/i, '') || 'photo') + '.jpg';

/** Does the file carry hidden metadata (EXIF / XMP — where a phone writes the GPS position)? */
async function hasMetadata(blob: Blob): Promise<boolean> {
  // latin1: one letter per byte.
  const text = new TextDecoder('latin1').decode(await blob.arrayBuffer());
  return /Exif\0\0|eXIf|EXIF|ns\.adobe\.com\/xap|<x:xmpmeta/.test(text);
}

export async function compressChatPhoto(blob: Blob, filename: string, size: PhotoSize = CHAT_PHOTO): Promise<{ blob: Blob; filename: string; mimetype: string } | null> {
  // Chat's own camera made it in this very size a moment ago: opening and measuring it again only took time.
  if (size === CHAT_PHOTO && fromCamera.has(blob)) return null;
  try {
    const type = (blob.type || '').toLowerCase();
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(type) || blob.size < CHAT_PHOTO_MIN_BYTES) return null;
    if (typeof createImageBitmap !== 'function') return null;
    const drawn = await drawWithin(blob, size.pixels);
    if (!drawn) return null;
    const hidden = await hasMetadata(blob);
    // Small enough already (a screenshot, a photo saved from another app): sent untouched, nothing is lost.
    if (!hidden && drawn.scale >= 0.7 && blob.size <= size.keepBytes) return null;
    const out = await toJpeg(drawn.canvas, size.quality);
    // Not clearly smaller: the original goes — but never one that would take its GPS position along.
    if (!out || (!hidden && out.size >= blob.size * 0.9)) return null;
    return { blob: out, filename: (filename.replace(/\.[^./\\]+$/, '') || 'photo') + '.jpg', mimetype: 'image/jpeg' };
  } catch {
    return null;
  }
}

// The small copy shown in a chat bubble (7 Dec 2026), about 60-200 KB. Sent by the
// sender's browser right after the photo (POST /api/chat/messages/:id/thumb); the full photo is only downloaded
// when it is opened. null when the browser can't draw it (the bubble then shows the full photo, as before).
// 1080 x 810 px from 30 Dec 2026 (was 720 px on the longest side, 480 before 15 Dec): a phone draws the 340 px
// bubble with 3 dots per px, so the smaller copy looked blurred. Older photos keep the copy they have.
export const CHAT_THUMB_PIXELS = 1080 * 810;
// The server takes up to 300 KB.
const CHAT_THUMB_MAX_BYTES = 200 * 1024;
// The small copy of a photo that is going up: shown in its waiting bubble, then sent with it. Made one at a time
// (30 photos at once would fill a phone's memory) and only once per photo.
const smallCopies = new WeakMap<Blob, Promise<Blob | null>>();
let lastCopy: Promise<unknown> = Promise.resolve();
export function chatThumbOf(photo: Blob): Promise<Blob | null> {
  const had = smallCopies.get(photo);
  if (had) return had;
  const p = lastCopy.then(() => makeChatThumb(photo));
  lastCopy = p;
  smallCopies.set(photo, p);
  return p;
}
export async function makeChatThumb(blob: Blob): Promise<Blob | null> {
  try {
    const type = (blob.type || '').toLowerCase();
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(type)) return null;
    if (typeof createImageBitmap !== 'function') return null;
    return await thumbFrom(await drawWithin(blob, CHAT_THUMB_PIXELS));
  } catch {
    return null;
  }
}
const thumbSizes = new WeakMap<Blob, { w: number; h: number }>();
async function thumbFrom(drawn: { canvas: HTMLCanvasElement } | null): Promise<Blob | null> {
  if (!drawn) return null;
  // A very detailed photo: a little less quality rather than no small copy.
  for (const quality of [0.8, 0.7, 0.55, 0.4]) {
    const out = await toJpeg(drawn.canvas, quality);
    if (out && out.size <= CHAT_THUMB_MAX_BYTES) {
      thumbSizes.set(out, { w: drawn.canvas.width, h: drawn.canvas.height });
      return out;
    }
  }
  return null;
}

// Photos made by Chat's own camera (31 Dec 2026): already the size a chat photo is sent in, without hidden metadata.
const fromCamera = new WeakSet<Blob>();
/** The camera's picture as the file to send, with its small copy made beside it, so both are there when Send is tapped. */
export async function cameraPhoto(canvas: HTMLCanvasElement, filename: string): Promise<File | null> {
  const thumb = thumbFrom(drawPicture(canvas, CHAT_THUMB_PIXELS)).catch(() => null);
  const b = await toJpeg(canvas, CHAT_PHOTO.quality);
  if (!b) return null;
  const file = new File([b], filename, { type: 'image/jpeg' });
  fromCamera.add(file);
  smallCopies.set(file, thumb);
  return file;
}

/** The small copy ready for an <img>, with its size (so its place is right before it is drawn). Kept for the session:
 *  the waiting bubble and then the sent one show the same picture. */
export interface SmallPicture {
  url: string;
  w: number;
  h: number;
}
const smallPictures = new WeakMap<Blob, SmallPicture>();
export const smallPictureNow = (photo: Blob | undefined): SmallPicture | undefined => photo && smallPictures.get(photo);
export async function smallPictureOf(photo: Blob): Promise<SmallPicture | null> {
  const t = await chatThumbOf(photo);
  if (!t) return null;
  let pic = smallPictures.get(photo);
  if (!pic) smallPictures.set(photo, (pic = { url: URL.createObjectURL(t), ...(thumbSizes.get(t) || { w: 4, h: 3 }) }));
  return pic;
}
/** How large a photo stands in a bubble: at most 340 px (70% of the screen) wide and 380 px tall, in its own shape. */
export const bubbleSize = (p: { w: number; h: number }) => ({ width: `min(${Math.round(Math.min(340, (380 * p.w) / p.h, p.w))}px, 70vw)`, maxWidth: '100%', aspectRatio: `${p.w} / ${p.h}` });
