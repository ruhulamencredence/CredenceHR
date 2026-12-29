// "@" in a photo's caption: the list of the group's members while a name is
// being typed, and who was picked. Used by the attach preview and by Mark on
// photo; the message box has its own (ChatPanel.tsx). CaptionBox (27 Dec 2026)
// is the caption's box itself, for both: it grows with the text up to four
// lines, shows picked names bold and coloured, and has an emoji list.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ImagePlus, Keyboard, Smile, Users } from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { UserAvatar } from '../UserAvatar';
import { EmojiPicker } from './EmojiPicker';
import { IOS, boxMentions } from './MentionOverlay';
import { mentionTone } from './ChatMessageParts';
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
  // The picked people still named in the caption (`before` = picked in the message box, before the file was attached).
  const kept = (text: string, key = of, before: number[] = []) => {
    const here = picks.current.get(key) || [];
    return keepMentions(text, people, [...before.filter((x) => !here.includes(x)), ...here]);
  };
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

const LINES = 4;
// On the dark screens the usual blue can't be read.
const darkTone = (name: string, all: boolean) => (all && /^(all|everyone)$/.test(name) ? 'text-[#fcd34d]' : 'text-[#7db4ff]');

export const CaptionBox: React.FC<{
  box: React.RefObject<HTMLTextAreaElement | null>;
  m: ReturnType<typeof useCaptionMentions>;
  people: CaptionPerson[];
  all: boolean;
  token: string;
  value: string;
  onChange: (text: string) => void;
  onSend: () => void;
  onFocused: (on: boolean) => void;
  dark: boolean;
  placeholder?: string;
  /** A phone's attach preview: a button at the left that adds more photos; while typing it is the emoji list's (WhatsApp's way). */
  addMore?: () => void;
  testId: string;
}> = ({ box, m, people, all, token, value, onChange, onSend, onFocused, dark, placeholder = 'Add a caption…', addMore, testId }) => {
  const names = useMemo(() => boxMentions(value, people.map((p) => p.name), all, false, dark ? darkTone : mentionTone), [value, people, all, dark]);
  const over = useRef<HTMLDivElement>(null);
  // As tall as its text, up to four lines; then it scrolls. The names drawn over it keep to its letters.
  const fit = () => {
    const el = box.current;
    if (!el) return;
    const css = getComputedStyle(el);
    const most = Math.ceil(parseFloat(css.lineHeight) * LINES + parseFloat(css.paddingTop) + parseFloat(css.paddingBottom));
    const top = el.scrollTop;
    el.style.height = 'auto';
    const tall = el.scrollHeight;
    el.style.height = `${Math.min(tall, most)}px`;
    el.style.overflowY = tall > most ? 'auto' : 'hidden';
    el.scrollTop = top;
    const o = over.current;
    if (!o) return;
    o.style.font = css.font;
    o.style.letterSpacing = css.letterSpacing;
    o.style.padding = css.padding;
    if (IOS) o.style.paddingLeft = o.style.paddingRight = `${parseFloat(css.paddingLeft) + 3}px`;
    o.style.width = `${el.clientWidth}px`;
    o.scrollTop = el.scrollTop;
  };
  const fitRef = useRef(fit);
  fitRef.current = fit;
  useLayoutEffect(() => fitRef.current(), [value, names]);
  // A narrower / wider box breaks its lines elsewhere.
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let w = el.offsetWidth;
    const ro = new ResizeObserver(() => {
      if (el.offsetWidth === w) return;
      w = el.offsetWidth;
      fitRef.current();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [box]);

  const [emoji, setEmoji] = useState(false);
  const [typing, setTyping] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useBackButtonClose(emoji, () => setEmoji(false));
  useEffect(() => {
    if (!emoji) return;
    // Esc closes the list only, not the photo behind it; so does a click beside it.
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      setEmoji(false);
    };
    const down = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setEmoji(false);
    window.addEventListener('keydown', key, true);
    window.addEventListener('pointerdown', down, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('pointerdown', down, true);
    };
  }, [emoji]);
  const insertEmoji = (e: string) => {
    const el = box.current;
    const a = el?.selectionStart ?? value.length;
    const b = el?.selectionEnd ?? a;
    if (value.length - (b - a) + e.length > 4000) return;
    onChange(value.slice(0, a) + e + value.slice(b));
    requestAnimationFrame(() => {
      if (!addMore) el?.focus();
      el?.setSelectionRange(a + e.length, a + e.length);
    });
  };

  return (
    <div ref={wrap} className="relative flex-1 min-w-0">
      {emoji && (
        <div className="absolute bottom-full right-0 mb-2 w-[340px] max-w-full z-20 text-slate-900 pointer-events-auto" data-testid="caption-emoji">
          <div className="liquid-glass liquid-glass-in rounded-[32px] p-2">
            <EmojiPicker className="rounded-[23px] bg-white/80 p-3" onPick={insertEmoji} />
          </div>
        </div>
      )}
      <CaptionMentionList m={m} token={token} />
      <div className={`chat-caption-frame flex items-end rounded-[22px] border ${dark ? 'border-[#3d3f46] bg-[#1f2024] text-[#ffffff]' : 'border-slate-200 bg-white text-slate-900'}`}>
        {addMore && (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (!typing && !emoji) return addMore();
              // The list takes the keyboard's place, and the keyboard the list's.
              if (emoji) box.current?.focus();
              else box.current?.blur();
              setEmoji(!emoji);
            }}
            aria-label={emoji ? 'Keyboard' : typing ? 'Emoji' : 'Add more files'}
            data-testid="caption-lead"
            className="w-11 h-10 flex items-center justify-center shrink-0 text-[#ffffff]"
          >
            {emoji ? <Keyboard className="w-5 h-5" /> : typing ? <Smile className="w-5 h-5" /> : <ImagePlus className="w-5 h-5" />}
          </button>
        )}
        <div className="relative flex-1 min-w-0 flex">
          <textarea
            ref={box}
            rows={1}
            value={value}
            maxLength={4000}
            data-testid={testId}
            aria-label="Caption"
            placeholder={placeholder}
            onFocus={() => (setTyping(true), onFocused(true))}
            onBlur={() => {
              setTyping(false);
              onFocused(false);
              m.close();
            }}
            onChange={(e) => {
              onChange(e.target.value);
              m.read(e.target);
            }}
            onScroll={(e) => over.current && (over.current.scrollTop = e.currentTarget.scrollTop)}
            onClick={(e) => m.read(e.currentTarget)}
            onKeyUp={(e) => /^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key) && m.read(e.currentTarget)}
            onKeyDown={(e) => {
              if (m.onKey(e)) return;
              // A phone's return key starts a new line, as in the message box; its Send button sends.
              const touch = Capacitor.isNativePlatform() || !!window.matchMedia?.('(pointer: coarse)').matches;
              if (e.key === 'Enter' && !e.shiftKey && !touch && !e.nativeEvent.isComposing) {
                e.preventDefault();
                onSend();
              }
            }}
            className={`chat-caption chat-scroll w-full min-w-0 select-text resize-none ${addMore ? 'pl-0.5 pr-4' : 'px-4'} md:pr-1 py-2.5 text-sm leading-5 outline-none ${dark ? 'markup-caption placeholder:text-[#9aa3af]' : ''}`}
            style={names ? { WebkitTextFillColor: 'transparent' } : undefined}
          />
          {names && (
            <div ref={over} aria-hidden data-testid="caption-box-mentions" className="absolute inset-y-0 left-0 whitespace-pre-wrap break-words overflow-hidden pointer-events-none">
              {names}
            </div>
          )}
        </div>
        {/* A phone has emoji on its own keyboard. */}
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setEmoji((v) => !v)}
          aria-label="Emoji"
          title="Emoji"
          aria-expanded={emoji}
          data-testid="caption-emoji-button"
          className={`hidden md:flex w-11 h-10 items-center justify-center shrink-0 ${dark ? 'text-[#9aa3af] hover:text-[#ffffff]' : 'text-slate-500 hover:text-slate-800'}`}
        >
          <Smile className="w-5 h-5" />
        </button>
      </div>
    </div>
  );
};
