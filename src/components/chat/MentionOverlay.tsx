// Bold "@Name" inside the message box while it is being written (WhatsApp's
// way). A <textarea> can't style part of its text, so the same text is drawn
// over it, letter on letter, and the box's own letters are made transparent.
// The bold is a stroke, not a heavier font: that keeps every letter's width,
// so the caret stays exactly where it belongs.
import React from 'react';
import { mentionTone } from './ChatMessageParts';
import { mentionPattern } from '../../lib/chatMentions';
import { hasFormat, parseChat, type Inline } from '../../lib/chatFormat';

// iPhone / iPad draw a textarea's text 3px further in than its padding says.
export const IOS = typeof navigator !== 'undefined' && (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

/** The box's text in pieces — names, and with `format` the words between *signs* — or null when there is nothing to show. */
export function boxMentions(text: string, names: string[], all: boolean, format = false, tone: (name: string, all: boolean) => string = mentionTone): React.ReactNode[] | null {
  const pattern = text.includes('@') ? mentionPattern([...names, ...(all ? ['all', 'everyone'] : [])]) : null;
  const named = pattern ? [...text.matchAll(pattern)].map((m) => ({ at: m.index!, end: m.index! + m[0].length, tone: tone(m[1], all) })) : [];
  const styled = format && hasFormat(text);
  if (!named.length && !styled) return null;
  // What each letter is; letters that are alike in a row make one piece.
  const look = new Uint8Array(text.length);
  const put = (from: number, to: number, bit: number) => {
    for (let i = from; i < to; i++) look[i] |= bit;
  };
  const walk = (kids: Inline[]) => {
    for (const k of kids) {
      if (!('mark' in k)) continue;
      put(k.at + 1, k.end - 1, BIT[k.mark]);
      put(k.at, k.at + 1, SIGNS);
      put(k.end - 1, k.end, SIGNS);
      walk(k.kids);
    }
  };
  if (styled)
    for (const b of parseChat(text)) {
      if (b.type === 'mono') put(b.at, b.end, BIT.c);
      else if ('items' in b) b.items.forEach((it) => walk(it.kids));
      else walk(b.kids);
    }
  const parts: React.ReactNode[] = [];
  const styledPiece = (from: number, to: number) => {
    for (let i = from; i < to; ) {
      let j = i + 1;
      while (j < to && look[j] === look[i]) j++;
      const l = look[i];
      const words = text.slice(i, j);
      parts.push(
        l ? (
          <span
            key={i}
            data-fmt
            className={`${l & SIGNS ? 'opacity-40' : ''} ${l & BIT.i ? 'italic' : ''} ${l & BIT.s ? 'line-through' : ''} ${l & BIT.c ? 'bg-black/[0.07] rounded' : ''}`}
            style={l & BIT.b ? { WebkitTextStroke: '0.55px currentColor' } : undefined}
          >
            {words}
          </span>
        ) : (
          words
        )
      );
      i = j;
    }
  };
  let last = 0;
  for (const n of named) {
    styledPiece(last, n.at);
    parts.push(
      <span key={`n${n.at}`} data-mention className={n.tone} style={{ WebkitTextStroke: '0.55px currentColor' }}>
        {text.slice(n.at, n.end)}
      </span>
    );
    last = n.end;
  }
  styledPiece(last, text.length);
  parts.push('\u200b'); // an empty last line keeps its height
  return parts;
}
const BIT = { b: 1, i: 2, s: 4, c: 8 };
const SIGNS = 16;

// Same size, padding and line height as the message box (ChatPanel.tsx).
export const MentionOverlay = React.forwardRef<HTMLDivElement, { children: React.ReactNode }>(({ children }, ref) => (
  <div ref={ref} aria-hidden data-testid="chat-box-mentions" className="absolute inset-0 py-2.5 px-2 leading-5 text-[15px] whitespace-pre-wrap break-words overflow-hidden pointer-events-none" style={IOS ? { paddingLeft: 11, paddingRight: 11 } : undefined}>
    {children}
  </div>
));
MentionOverlay.displayName = 'MentionOverlay';
