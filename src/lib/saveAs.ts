/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// "Save as…" for chat photos and files. In Chrome / Edge on a computer (and the installed app) the system's own
// window asks where: one file by name and place, several into one folder. Elsewhere (Firefox, Safari, a phone, the
// Android app) they are saved the usual way (saveBlobCrossPlatform: Downloads / Gallery).

import { saveBlobCrossPlatform } from './saveFile';

export interface SaveItem {
  name: string;
  load: () => Promise<Blob>;
}

const phone = () => !window.matchMedia?.('(pointer: fine)').matches || !!(window as any).Capacitor?.isNativePlatform?.() || !!(window as any).ChatHeadBridge;
/** The system's Save as window can be opened here. */
export const canAskWhere = () => !phone() && typeof (window as any).showSaveFilePicker === 'function' && typeof (window as any).showDirectoryPicker === 'function';

const clean = (name: string) => name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^\.+|[. ]+$/g, '').slice(0, 150) || 'file';
const numbered = (name: string, n: number) => (n < 2 ? name : name.replace(/(\.[^.]*)?$/, (ext) => ` (${n})${ext}`));

/** How many were saved; null when the window was closed without choosing. */
export async function saveItems(items: SaveItem[]): Promise<number | null> {
  // The window is opened first: a browser allows it only straight after the click, not after a download.
  let write: ((name: string, blob: Blob) => Promise<void>) | null = null;
  if (canAskWhere()) {
    try {
      if (items.length === 1) {
        const file = await (window as any).showSaveFilePicker({ suggestedName: clean(items[0].name) });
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
      const blob = await it.load();
      const name = clean(it.name);
      if (write) await write(name, blob);
      else await saveBlobCrossPlatform(blob, name);
      saved++;
    } catch {
      /* counted as not saved */
    }
  }
  return saved;
}
