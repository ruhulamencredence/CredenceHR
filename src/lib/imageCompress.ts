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

// The small copy shown in a chat bubble (7 Dec 2026): at most 480 px, JPEG 70% — about 20–60 KB. Sent by the
// sender's browser right after the photo (POST /api/chat/messages/:id/thumb); the full photo is only downloaded
// when it is opened. null when the browser can't draw it (the bubble then shows the full photo, as before).
// 720 px from 15 Dec 2026 (was 480), so the bigger bubble stays sharp; older photos keep their 480 px copy.
export const CHAT_THUMB_MAX_SIDE = 720;
export async function makeChatThumb(blob: Blob): Promise<Blob | null> {
  try {
    const type = (blob.type || '').toLowerCase();
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(type)) return null;
    if (typeof createImageBitmap !== 'function') return null;
    const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    const scale = Math.min(1, CHAT_THUMB_MAX_SIDE / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const out: Blob | null = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.7));
    return out && out.size <= 200 * 1024 ? out : null;
  } catch {
    return null;
  }
}


// A new profile photo is made smaller on the device before it goes up (19 Dec 2026): at most 800 px on its
// longer side, JPEG 88% — about 80–150 KB instead of a 2–5 MB phone photo; still sharp on the profile page.
// The server makes the tiny avatar copy from it (profileRoutes.ts photoThumb). null when the browser can't
// draw it or the result isn't smaller (the photo then goes as it is, as before).
export const PROFILE_PHOTO_MAX_SIDE = 800;
export async function compressProfilePhoto(file: Blob): Promise<{ blob: Blob; mimetype: string } | null> {
  try {
    const type = (file.type || '').toLowerCase();
    if (!['image/jpeg', 'image/jpg', 'image/png'].includes(type)) return null;
    if (typeof createImageBitmap !== 'function') return null;
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, PROFILE_PHOTO_MAX_SIDE / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const out: Blob | null = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.88));
    if (!out || out.size >= file.size) return null;
    return { blob: out, mimetype: 'image/jpeg' };
  } catch {
    return null;
  }
}
