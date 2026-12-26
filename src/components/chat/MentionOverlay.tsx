// Bold "@Name" inside the message box while it is being written (WhatsApp's
// way). A <textarea> can't style part of its text, so the same text is drawn
// over it, letter on letter, and the box's own letters are made transparent.
// The bold is a stroke, not a heavier font: that keeps every letter's width,
// so the caret stays exactly where it belongs.
import React from 'react';
import { mentionTone } from './ChatMessageParts';
import { mentionPattern } from '../../lib/chatMentions';

// iPhone / iPad draw a textarea's text 3px further in than its padding says.
const IOS = typeof navigator !== 'undefined' && (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

/** The box's text in pieces, or null when nobody is named in it. */
export function boxMentions(text: string, names: string[], all: boolean): React.ReactNode[] | null {
  if (!text.includes('@')) return null;
  const pattern = mentionPattern([...names, ...(all ? ['all', 'everyone'] : [])]);
  if (!pattern) return null;
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    parts.push(text.slice(last, m.index));
    parts.push(
      <span key={m.index} data-mention className={mentionTone(m[1], all)} style={{ WebkitTextStroke: '0.55px currentColor' }}>
        {m[0]}
      </span>
    );
    last = m.index! + m[0].length;
  }
  if (!parts.length) return null;
  parts.push(text.slice(last), '\u200b'); // the last: an empty last line keeps its height
  return parts;
}

// Same size, padding and line height as the message box (ChatPanel.tsx).
export const MentionOverlay = React.forwardRef<HTMLDivElement, { children: React.ReactNode }>(({ children }, ref) => (
  <div ref={ref} aria-hidden data-testid="chat-box-mentions" className="absolute inset-0 py-2.5 px-2 leading-5 text-[15px] whitespace-pre-wrap break-words overflow-hidden pointer-events-none" style={IOS ? { paddingLeft: 11, paddingRight: 11 } : undefined}>
    {children}
  </div>
));
MentionOverlay.displayName = 'MentionOverlay';
