// Files dragged over the conversation (from the computer, or the browser's download list): the pane says
// "Drop files here", as WhatsApp Web does, and takes them. ChatPanel.tsx and ChatAttachPreview.tsx.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Upload } from 'lucide-react';

// Something dragged out of this page (a photo in the chat, a link) is not a file from outside.
let fromPage = false;
if (typeof window !== 'undefined') {
  window.addEventListener('dragstart', () => (fromPage = true), true);
  window.addEventListener('dragend', () => (fromPage = false), true);
}
const hasFiles = (t: DataTransfer | null) => !fromPage && !!t && Array.from(t.types || []).includes('Files');

// `bind` goes on the element that takes the files, `over` is true while they are above it.
export function useFileDrop(onFiles: ((files: File[]) => void) | null) {
  const [over, setOver] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const off = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setOver(false);
  }, []);
  useEffect(() => off, [off]);
  return {
    over: over && !!onFiles,
    bind: {
      onDragOver: (e: React.DragEvent) => {
        if (!onFiles || !hasFiles(e.dataTransfer)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setOver(true);
        // dragover repeats while the files are held there; when it stops (Esc, out of the window) the sign goes.
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(off, 700);
      },
      onDragLeave: (e: React.DragEvent) => {
        const r = e.currentTarget.getBoundingClientRect();
        if (e.clientX <= r.left || e.clientX >= r.right || e.clientY <= r.top || e.clientY >= r.bottom) off();
      },
      onDrop: (e: React.DragEvent) => {
        off();
        if (!onFiles || !hasFiles(e.dataTransfer)) return;
        e.preventDefault();
        // A dropped folder has no contents to send: left out.
        const items = Array.from(e.dataTransfer.items || []).filter((i) => i.kind === 'file');
        const files = Array.from(e.dataTransfer.files).filter((_, i) => !items[i]?.webkitGetAsEntry?.()?.isDirectory);
        if (files.length) onFiles(files);
      }
    }
  };
}

// While Chat is open, files let go beside the conversation do nothing: the browser would open them in place of the page.
export function useNoStrayDrop() {
  useEffect(() => {
    const stop = (e: DragEvent) => {
      if (e.defaultPrevented || !hasFiles(e.dataTransfer) || (e.target as HTMLElement)?.closest?.('input[type="file"]')) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
    };
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
    };
  }, []);
}

export const DropHere: React.FC<{ note?: string }> = ({ note }) => (
  <div className="chat-drop absolute inset-0 z-30 p-4 md:p-8 pointer-events-none" data-testid="chat-drop-here">
    <div className="chat-drop-box w-full h-full rounded-[28px] flex flex-col items-center justify-center gap-3 text-center px-4">
      <Upload className="w-9 h-9 opacity-70" />
      <p className="text-2xl md:text-[28px]">Drop files here</p>
      {note && <p className="text-sm opacity-70">{note}</p>}
    </div>
  </div>
);
