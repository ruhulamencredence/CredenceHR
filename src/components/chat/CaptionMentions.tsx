// "@" in a photo's caption: the list of the group's members while a name is
// being typed, and who was picked. Used by the attach preview and by Mark on
// photo; the message box has its own (ChatPanel.tsx).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Users } from 'lucide-react';
import { UserAvatar } from '../UserAvatar';
import { keepMentions, mentionName } from '../../lib/chatMentions';
import { useBackButtonClose } from '../../lib/useBackButtonClose';

export interface CaptionPerson {
  id: number;
  name: string;
  sub: string;
}
const TYPED = /(^|\s)@([^\s@]{0,30})$/;

/** `of` = which caption is being written (the attach preview has one per file). */
export function useCaptionMentions(box: React.RefObject<HTMLTextAreaElement | null>, people: CaptionPerson[], all: boolean, of: string, setText: (text: string) => void) {
  const [q, setQ] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const picks = useRef(new Map<string, number[]>());
  const list = useMemo(() => {
    if (q === null) return [];
    const s = q.toLowerCase();
    return people.filter((m) => !s || `${m.name} ${m.sub}`.toLowerCase().includes(s)).slice(0, 8);
  }, [q, people]);
  const offerAll = q !== null && all && ('all'.startsWith(q.toLowerCase()) || 'everyone'.startsWith(q.toLowerCase()));
  const count = list.length + (offerAll ? 1 : 0);
  const open = q !== null && count > 0;
  const close = () => setQ(null);
  useBackButtonClose(open, close);
  useEffect(() => setAt(0), [q]);
  useEffect(() => setQ(null), [of]);

  const read = (el: HTMLTextAreaElement) => {
    const m = TYPED.exec(el.value.slice(0, el.selectionStart ?? el.value.length));
    setQ(m && people.length ? m[2] : null);
  };
  const insert = (rawName: string, id?: number) => {
    const el = box.current;
    if (!el) return;
    const caret = el.selectionStart ?? el.value.length;
    const before = el.value.slice(0, caret).replace(/@([^\s@]{0,30})$/, () => `@${mentionName(rawName)} `);
    // In the order picked; picked again = last (keepMentions, lib/chatMentions.ts).
    if (id) picks.current.set(of, [...(picks.current.get(of) || []).filter((x) => x !== id), id]);
    setText(before + el.value.slice(caret));
    setQ(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(before.length, before.length);
    });
  };
  // Up / Down move, Enter / Tab pick, Esc closes. True = the key was for the list.
  const onKey = (e: React.KeyboardEvent): boolean => {
    if (!open || e.nativeEvent.isComposing || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setAt((n) => (n + (e.key === 'ArrowDown' ? 1 : count - 1)) % count);
    else if (e.key === 'Escape') close();
    else if (e.key === 'Enter' || e.key === 'Tab') {
      const m = list[Math.min(at, count - 1) - (offerAll ? 1 : 0)];
      if (m) insert(m.name, m.id);
      else insert('all');
    } else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  };
  // The picked people still named in the caption.
  const kept = (text: string, key = of) => keepMentions(text, people, picks.current.get(key) || []);
  return { open, list, offerAll, at, read, insert, onKey, close, kept };
}

export const CaptionMentionList: React.FC<{ m: ReturnType<typeof useCaptionMentions>; token: string }> = ({ m, token }) => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector('[data-at]')?.scrollIntoView({ block: 'nearest' });
  }, [m.at]);
  if (!m.open) return null;
  const row = (on: boolean) => `w-full flex items-center gap-3 px-3 py-2 rounded-xl text-left text-[15px] hover:bg-slate-100 ${on ? 'md:bg-slate-100' : ''}`;
  const first = m.offerAll ? 1 : 0;
  return (
    // The box keeps its focus (and the phone its keyboard) while the list is used.
    <div ref={ref} onMouseDown={(e) => e.preventDefault()} data-testid="caption-mention-list" className="chat-mention-list chat-scroll pointer-events-auto absolute bottom-full left-0 mb-2 bg-white solid-pop z-20 text-slate-900">
      {m.offerAll && (
        <button type="button" onClick={() => m.insert('all')} data-at={m.at === 0 ? '1' : undefined} className={row(m.at === 0)}>
          <span className="w-10 h-10 rounded-full bg-amber-100 text-amber-700 flex items-center justify-center shrink-0"><Users className="w-5 h-5" /></span>
          <span><b>@all</b> <span className="text-slate-500">— notify everyone</span></span>
        </button>
      )}
      {m.list.map((p, i) => (
        <button key={p.id} type="button" data-testid="caption-mention-option" onClick={() => m.insert(p.name, p.id)} data-at={m.at === i + first ? '1' : undefined} className={row(m.at === i + first)}>
          <UserAvatar userId={p.id} name={p.name} token={token} className="w-10 h-10 text-sm shrink-0" />
          <span className="min-w-0">
            <span className="block truncate">{p.name}</span>
            {p.sub && <span className="block text-xs text-slate-500 truncate">{p.sub}</span>}
          </span>
        </button>
      ))}
    </div>
  );
};
