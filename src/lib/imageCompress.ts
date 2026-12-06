/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat photos are made smaller on the device before they go up (a phone photo is 3-8 MB; at 2048 px it is
// a few hundred KB). Only ordinary JPEG / PNG / WebP above CHAT_PHOTO_MIN_BYTES; GIFs (animation), SVG, HEIC
// and anything the browser cannot decode are sent as they are, and so is a result that is not clearly smaller.
// Re-encoding also drops the photo's hidden metadata (camera, GPS position).

export const CHAT_PHOTO_MAX_SIDE = 2048;
export const CHAT_PHOTO_QUALITY = 0.85;
export const CHAT_PHOTO_MIN_BYTES = 300 * 1024;

export async function compressChatPhoto(blob: Blob, filename: string): Promise<{ blob: Blob; filename: string; mimetype: string } | null> {
  try {
    const type = (blob.type || '').toLowerCase();
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(type) || blob.size < CHAT_PHOTO_MIN_BYTES) return null;
    if (typeof createImageBitmap !== 'function') return null;
    const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const scale = Math.min(1, CHAT_PHOTO_MAX_SIDE / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    // JPEG has no transparency: a PNG's clear parts become white, not black.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const out: Blob | null = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', CHAT_PHOTO_QUALITY));
    if (!out || out.size >= blob.size * 0.9) return null;
    return { blob: out, filename: (filename.replace(/\.[^./\\]+$/, '') || 'photo') + '.jpg', mimetype: 'image/jpeg' };
  } catch {
    return null;
  }
}
