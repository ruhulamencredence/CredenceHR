/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// "Save as…" for chat photos and files. In Chrome / Edge on a computer (and the installed app) the system's own
// window asks where: one file by name and place, several into one folder. Elsewhere (Firefox, Safari, a phone, the
// Android app) they are saved the usual way (saveBlobCrossPlatform: Downloads / Gallery).
// A photo is saved as a JPEG, whatever it was sent as (a pasted screenshot is a PNG); the window also offers it as it
// was sent. Files are always saved as they are.

import { asJpeg, jpgName } from './imageCompress';
import { saveBlobCrossPlatform } from './saveFile';

export interface SaveItem {
  name: string;
  load: () => Promise<Blob>;
  /** Its kind (image/png, application/pdf…). */
  mime?: string | null;
  /** A photo (not a picture sent as a document). */
  photo?: boolean;
}

const phone = () => !window.matchMedia?.('(pointer: fine)').matches || !!(window as any).Capacitor?.isNativePlatform?.() || !!(window as any).ChatHeadBridge;
/** The system's Save as window can be opened here. */
export const canAskWhere = () => !phone() && typeof (window as any).showSaveFilePicker === 'function' && typeof (window as any).showDirectoryPicker === 'function';

const clean = (name: string) => name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^\.+|[. ]+$/g, '').slice(0, 150) || 'file';
const numbered = (name: string, n: number) => (n < 2 ? name : name.replace(/(\.[^.]*)?$/, (ext) => ` (${n})${ext}`));

const isJpg = (name: string) => /\.(jpe?g|jfif)$/i.test(name);
const toBeJpeg = (it: SaveItem) => !!it.photo && !/gif|svg/i.test(it.mime || '') && !/\.(gif|svg)$/i.test(it.name);
// "Save as type" in the window. Without it the window says "All files", and a name typed without its ending is saved
// without one: such a file does not open.
const typesOf = (it: SaveItem) => {
  const ext = (clean(it.name).match(/\.[a-z0-9]{1,10}$/i)?.[0] || '').toLowerCase();
  const mime = /^[a-z]+\/[a-z0-9.+-]+$/i.test(it.mime || '') ? it.mime!.toLowerCase() : 'application/octet-stream';
  const own = ext ? [{ description: `${ext.slice(1).toUpperCase()} ${it.photo ? 'picture (as it was sent)' : 'file'}`, accept: { [mime]: [ext] } }] : [];
  if (!toBeJpeg(it)) return own;
  return [{ description: 'JPEG picture', accept: { 'image/jpeg': ['.jpg', '.jpeg'] } }, ...(/^\.(png|webp)$/.test(ext) ? own : [])];
};

/** How many were saved; null when the window was closed without choosing. */
export async function saveItems(items: SaveItem[]): Promise<number | null> {
  // The window is opened first: a browser allows it only straight after the click, not after a download.
  let write: ((name: string, blob: Blob) => Promise<void>) | null = null;
  let asked: string | null = null; // the name chosen for one
  if (canAskWhere()) {
    try {
      if (items.length === 1) {
        const it = items[0];
        const suggestedName = clean(toBeJpeg(it) && !isJpg(clean(it.name)) ? jpgName(clean(it.name)) : it.name);
        const ask = (types: unknown[]) => (window as any).showSaveFilePicker(types.length ? { suggestedName, types } : { suggestedName });
        const file = await ask(typesOf(it)).catch((e: any) => {
          if (e instanceof TypeError) return ask([]); // an ending this browser does not take there
          throw e;
        });
        asked = String(file.name || suggestedName);
        write = async (_n, blob) => {
          const w = await file.createWritable();
          await w.write(blob);
          await w.close();
        };
      } else {
        const dir = await (window as any).showDirectoryPicker({ mode: 'readwrite', startIn: 'pictures' });
        const taken = async (name: string) => dir.getFileHandle(name).then(() => true, (e: any) => e?.name !== 'NotFoundError');
        write = async (name, blob) => {
          let n = 1;
          while (await taken(numbered(name, n))) n++; // never over a file that is there
          const w = await (await dir.getFileHandle(numbered(name, n), { create: true })).createWritable();
          await w.write(blob);
          await w.close();
        };
      }
    } catch (e: any) {
      if (e?.name === 'AbortError') return null;
      write = null; // refused here: the usual way
    }
  }
  let saved = 0;
  for (const it of items) {
    try {
      let blob = await it.load();
      let name = clean(it.name);
      if (toBeJpeg(it) && (asked === null || isJpg(asked))) {
        const jpeg = await asJpeg(blob);
        if (jpeg && !isJpg(name)) name = jpgName(name);
        blob = jpeg || blob;
      }
      if (write) await write(name, blob);
      else await saveBlobCrossPlatform(blob, name);
      saved++;
    } catch {
      /* counted as not saved */
    }
  }
  return saved;
}
