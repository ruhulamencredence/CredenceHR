/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Words marked in the message box: a small bar over the box makes them bold, italic, struck through or code, or their
// lines a list or a quote (WhatsApp's way). It writes the signs (*bold*) into the text; lib/chatFormat.ts reads them.
// For everyone who has Chat (no switch of its own, as the office asked).
import React, { useEffect, useState } from 'react';
import { Bold, Code, Italic, List, ListOrdered, Strikethrough, Quote } from 'lucide-react';
import { applyFormat, isOn, newLineEdit, type FormatEdit, type FormatKind } from '../../lib/chatFormat';

const MAC = typeof navigator !== 'undefined' && /Mac|iP(hone|ad|od)/.test(navigator.platform || '');
const ITEMS: [FormatKind, string, React.ComponentType<{ className?: string }>, string?][] = [
  ['b', 'Bold', Bold, 'B'],
  ['i', 'Italic', Italic, 'I'],
  ['s', 'Strikethrough', Strikethrough, 'Shift+X'],
  ['c', 'Code', Code, 'Shift+M'],
  ['ol', 'Numbered list', ListOrdered],
  ['ul', 'Bulleted list', List],
  ['quote', 'Quote', Quote]
];

/** Ctrl/Cmd + B, I, Shift+X, Shift+M. By the key's place too, for a Bangla keyboard layout. */
export function formatKey(e: React.KeyboardEvent): FormatKind | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const is = (c: string) => e.key.toLowerCase() === c || (!/^[a-z]$/i.test(e.key) && e.code === `Key${c.toUpperCase()}`);
  return e.shiftKey ? (is('x') ? 's' : is('m') ? 'c' : null) : is('b') ? 'b' : is('i') ? 'i' : null;
}

/** Puts the sign on the marked words, or takes it off. Written as typing, so Ctrl+Z takes it back. */
export function formatBox(el: HTMLTextAreaElement, kind: FormatKind, onText: (text: string, caret: number) => void) {
  const edit = applyFormat(el.value, el.selectionStart, el.selectionEnd, kind);
  if (edit) write(el, edit, onText);
}

/** Shift+Enter / Ctrl+Enter on a computer: a new line, with the next number or bullet when the line is in a list. */
export function newLineBox(el: HTMLTextAreaElement, onText: (text: string, caret: number) => void) {
  const [a, b] = [el.selectionStart, el.selectionEnd];
  write(el, newLineEdit(el.value, a, b) || { from: a, to: b, insert: '\n', a: a + 1, b: a + 1 }, onText);
}

/** The same for a phone's return key, which only tells of the new line once it is in the text. null = nothing to add. */
export function newLineTyped(was: string, now: string, caret: number, inputType: string): { text: string; caret: number } | null {
  if (now[caret - 1] !== '\n' || !/^insert(LineBreak|Paragraph|Text|CompositionText)$/.test(inputType) || now.slice(0, caret - 1) + now.slice(caret) !== was) return null;
  const edit = newLineEdit(was, caret - 1, caret - 1);
  return edit && { text: was.slice(0, edit.from) + edit.insert + was.slice(edit.to), caret: edit.a };
}

function write(el: HTMLTextAreaElement, edit: FormatEdit, onText: (text: string, caret: number) => void) {
  const t = el.value;
  el.focus({ preventScroll: true });
  el.setSelectionRange(edit.from, edit.to);
  const next = t.slice(0, edit.from) + edit.insert + t.slice(edit.to);
  let typed = false;
  try {
    typed = (edit.insert ? document.execCommand('insertText', false, edit.insert) : document.execCommand('delete')) && el.value === next;
  } catch {
    typed = false;
  }
  if (!typed) onText(next, edit.b);
  requestAnimationFrame(() => el.setSelectionRange(edit.a, edit.b));
}

export const FormatBar: React.FC<{ box: React.RefObject<HTMLTextAreaElement | null>; text: string; onPick: (kind: FormatKind) => void }> = ({ box, text, onPick }) => {
  const [sel, setSel] = useState<[number, number] | null>(null);
  useEffect(() => {
    const look = () => {
      const el = box.current;
      const on = !!el && document.activeElement === el && el.selectionEnd > el.selectionStart && !!el.value.slice(el.selectionStart, el.selectionEnd).trim();
      setSel((was) => (!on ? null : was && was[0] === el!.selectionStart && was[1] === el!.selectionEnd ? was : [el!.selectionStart, el!.selectionEnd]));
    };
    const el = box.current;
    // Firefox and older browsers don't tell the document about a text box's own selection.
    const events = ['select', 'keyup', 'mouseup', 'blur', 'focus', 'input'];
    document.addEventListener('selectionchange', look);
    events.forEach((n) => el?.addEventListener(n, look));
    return () => {
      document.removeEventListener('selectionchange', look);
      events.forEach((n) => el?.removeEventListener(n, look));
    };
  }, [box]);
  if (!sel || sel[1] > text.length) return null;
  return (
    // A phone shows its own Cut / Copy menu right over the marked words, so the bar stands higher there.
    <div className="absolute left-0 max-sm:-left-28 bottom-full mb-2.5 pointer-coarse:mb-16 z-20">
      <div role="toolbar" aria-label="Text formatting" data-testid="chat-format-bar" className="liquid-glass liquid-glass-in solid-pop flex items-center gap-0.5 p-1 rounded-full" onMouseDown={(e) => e.preventDefault()}>
        {ITEMS.map(([kind, label, Icon, key]) => {
          const on = isOn(text, sel[0], sel[1], kind);
          return (
            <button
              key={kind}
              type="button"
              aria-label={label}
              aria-pressed={on}
              title={key ? `${label} (${MAC ? '⌘' : 'Ctrl'}+${key})` : label}
              onClick={() => onPick(kind)}
              className={`p-2 rounded-full ${on ? 'text-white' : 'text-slate-700 hover:bg-slate-200/70'}`}
              style={on ? { background: 'var(--g-accent, #7f00ff)' } : undefined}
            >
              <Icon className="w-[17px] h-[17px]" />
            </button>
          );
        })}
      </div>
    </div>
  );
};
