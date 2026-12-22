// The line between the chat list and the open chat, on a computer: drag it to
// make the list wider or narrower (WhatsApp Web's way). The width is kept on
// this computer; a double click goes back to the usual one. It is written
// straight to the list as a CSS variable, so dragging doesn't redraw the chat.
import React, { useRef, useState } from 'react';

const KEY = 'chat_list_width';
export const LIST_MIN = 280;

/** The list's saved width, for its `--chat-list-w`; nothing saved -> the usual width. */
export function savedListWidth(): React.CSSProperties | undefined {
  try {
    const w = Number(localStorage.getItem(KEY));
    return w >= LIST_MIN ? ({ '--chat-list-w': `${w}px` } as React.CSSProperties) : undefined;
  } catch {
    return undefined;
  }
}

export const ChatListResizer: React.FC = () => {
  const drag = useRef<{ x: number; w: number } | null>(null);
  const [on, setOn] = useState(false);

  const listOf = (el: HTMLElement) => el.parentElement as HTMLElement;
  // The list's own min / max width (its classes) decide how far it really goes.
  const set = (list: HTMLElement, w: number) => list.style.setProperty('--chat-list-w', `${Math.max(LIST_MIN, Math.round(w))}px`);
  const save = (list: HTMLElement) => {
    const w = Math.round(list.getBoundingClientRect().width);
    set(list, w);
    try { localStorage.setItem(KEY, String(w)); } catch { /* private window: this visit only */ }
  };
  const stop = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const moved = e.clientX !== drag.current.x;
    drag.current = null;
    setOn(false);
    if (moved) save(listOf(e.currentTarget));
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize chat list"
      title="Drag to resize · double-click to reset"
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault(); // the message box keeps the cursor, and no text gets selected
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, w: listOf(e.currentTarget).getBoundingClientRect().width };
        setOn(true);
      }}
      onPointerMove={(e) => {
        if (drag.current) set(listOf(e.currentTarget), drag.current.w + e.clientX - drag.current.x);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onDoubleClick={(e) => {
        listOf(e.currentTarget).style.removeProperty('--chat-list-w');
        try { localStorage.removeItem(KEY); } catch { /* nothing saved */ }
      }}
      onKeyDown={(e) => {
        const by = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
        if (!by) return;
        e.preventDefault();
        const list = listOf(e.currentTarget);
        set(list, list.getBoundingClientRect().width + by);
        save(list);
      }}
      className="group/resize hidden md:block absolute inset-y-0 -right-[7px] w-2 z-20 cursor-col-resize touch-none select-none outline-none"
    >
      <span className={`absolute inset-y-0 left-0 w-[3px] transition-colors ${on ? 'bg-violet-500' : 'group-hover/resize:bg-violet-300 group-focus-visible/resize:bg-violet-500'}`} />
    </div>
  );
};
