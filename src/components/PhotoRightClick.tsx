/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Right-click on an opened photo (computer): Save photo as… and Copy photo. The browser's own "Save image as" stood
// here, and on Windows it saves a JPEG as "a9129094-….jfif" (31 Dec 2026): neither the photo's name nor a kind every
// program opens. A phone's long press is left to the phone.

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Copy, Download } from 'lucide-react';
import { canAskWhere, saveItems } from '../lib/saveAs';

export interface RightClickPhoto {
  name: string;
  mime?: string | null;
  load: () => Promise<Blob>;
}

async function asPng(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext('2d')!.drawImage(bmp, 0, 0);
  bmp.close?.();
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('no picture'))), 'image/png'));
}

/** `open` goes on the photo's onContextMenu; `node` anywhere outside it. */
export function usePhotoRightClick(photo: RightClickPhoto | null): { open: (e: React.MouseEvent) => void; node: React.ReactNode } {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const [note, setNote] = useState('');
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(''), 2200);
    return () => clearTimeout(t);
  }, [note]);
  // Esc closes this menu, not the photo under it.
  useEffect(() => {
    if (!at) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setAt(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [at]);

  const open = (e: React.MouseEvent) => {
    if (!photo || (e.nativeEvent as PointerEvent).pointerType === 'touch') return;
    e.preventDefault();
    e.stopPropagation();
    setAt({ x: Math.max(8, Math.min(e.clientX, window.innerWidth - 208)), y: Math.max(8, Math.min(e.clientY, window.innerHeight - 112)) });
  };
  const save = async () => {
    setAt(null);
    if (!photo) return;
    const n = await saveItems([{ ...photo, photo: true }]);
    if (n !== null) setNote(n ? 'Saved' : 'Could not save. Try again.');
  };
  const canCopy = typeof ClipboardItem !== 'undefined' && !!navigator.clipboard?.write;
  const copy = async () => {
    setAt(null);
    if (!photo) return;
    try {
      // Given as a promise, so the copy still counts as part of the click.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': photo.load().then(asPng) })]);
      setNote('Photo copied');
    } catch {
      setNote('Could not copy the photo');
    }
  };
  const row = 'w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-left text-sm text-slate-800 hover:bg-black/5';
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  const node =
    at || note
      ? createPortal(
          <div onClick={stop} onMouseDown={stop} onPointerDown={stop}>
            {at && (
              <>
                <div
                  className="fixed inset-0 z-[1500]"
                  onClick={() => setAt(null)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setAt(null);
                  }}
                />
                <div className="fixed z-[1501] w-[200px]" style={{ left: at.x, top: at.y }}>
                  <div role="menu" aria-label="Photo" data-testid="photo-right-click" className="liquid-glass solid-pop liquid-glass-in rounded-2xl p-1.5">
                    <button type="button" role="menuitem" onClick={() => void save()} className={row}>
                      <Download className="w-4 h-4" /> {canAskWhere() ? 'Save photo as…' : 'Save photo'}
                    </button>
                    {canCopy && (
                      <button type="button" role="menuitem" onClick={() => void copy()} className={row}>
                        <Copy className="w-4 h-4" /> Copy photo
                      </button>
                    )}
                  </div>
                </div>
              </>
            )}
            {note && (
              <span role="status" className="pointer-events-none fixed z-[1501] top-20 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-[#1f2024] text-[#ffffff] px-4 py-1.5 text-xs font-semibold shadow-lg">
                {note}
              </span>
            )}
          </div>,
          document.body
        )
      : null;
  return { open, node };
}
