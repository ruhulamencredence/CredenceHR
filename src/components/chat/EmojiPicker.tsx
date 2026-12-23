/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat's emoji picker: recently used first, a search box (type "heart",
// "thanks"…), and the groups of lib/emojiData.ts. Used in the message box (an
// emoji goes in at the cursor) and for "more" reactions in the message menu.
// Recent ones are remembered on this device (localStorage).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Clock, Coffee, Delete, Flag, Heart, Lightbulb, PawPrint, Search, Smile, ThumbsUp, Volleyball } from 'lucide-react';
import { EMOJI_ENTRIES, EMOJI_GROUPS } from '../../lib/emojiData';

const RECENT_KEY = 'chr_chat_emoji_recent';
const MAX_RECENT = 24;

export function readRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}
export function rememberEmoji(e: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([e, ...readRecent().filter((x) => x !== e)].slice(0, MAX_RECENT)));
  } catch {
    // storage blocked — recents just don't persist
  }
}

const ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  recent: Clock, smileys: Smile, gestures: ThumbsUp, hearts: Heart, nature: PawPrint, food: Coffee, activities: Volleyball, objects: Lightbulb, flags: Flag
};

// Laid out like WhatsApp's (23 Dec 2026): line icons with a bar under the group on screen, a search box, big emoji
// eight to a row. `label` is what is searched for ("emoji", or "reaction" from a message).
// `dock`: in the keyboard's place on a phone (lib/useEmojiDock.ts) — nine to a row, the groups at the bottom by the
// thumb, the search box only after 🔍, and ⌫.
interface Dock {
  searching: boolean;
  setSearching: (on: boolean) => void;
  onDelete: () => void;
}
export const EmojiPicker: React.FC<{ onPick: (emoji: string) => void; className?: string; label?: string; dock?: Dock }> = ({ onPick, className = '', label = 'emoji', dock }) => {
  const [q, setQ] = useState('');
  const [recent, setRecent] = useState<string[]>(readRecent);
  const [group, setGroup] = useState(recent.length ? 'recent' : EMOJI_GROUPS[0].id);
  const box = useRef<HTMLDivElement | null>(null);
  const query = q.trim().toLowerCase();
  const found = useMemo(() => {
    if (!query) return null;
    const out: string[] = [];
    for (const g of EMOJI_GROUPS) for (const it of EMOJI_ENTRIES[g.id]) if (it.words.includes(query)) out.push(it.e);
    return out;
  }, [query]);
  const searchOff = !!dock && !dock.searching;
  useEffect(() => {
    if (searchOff) setQ('');
  }, [searchOff]);
  const pick = (e: string) => {
    rememberEmoji(e);
    setRecent(readRecent());
    onPick(e);
  };
  // ⌫ held down keeps deleting. The newest onDelete each time: the text changes under it.
  const del = useRef(dock?.onDelete);
  del.current = dock?.onDelete;
  const held = useRef<ReturnType<typeof setTimeout> | null>(null);
  const release = () => {
    if (held.current) clearTimeout(held.current);
    held.current = null;
  };
  useEffect(() => release, []);
  const press = () => {
    release();
    const again = (wait: number) => {
      held.current = setTimeout(() => {
        del.current?.();
        again(80);
      }, wait);
    };
    del.current?.();
    again(450);
  };
  const cell = (e: string) => (
    <button
      key={e}
      type="button"
      // In the keyboard's place the cursor stays in the message box.
      onMouseDown={dock ? (ev) => ev.preventDefault() : undefined}
      onClick={() => pick(e)}
      className="aspect-square rounded-xl text-[26px] leading-none flex items-center justify-center hover:scale-125 active:scale-90 transition-transform"
      aria-label={e}
      data-testid="emoji-cell"
    >
      {e}
    </button>
  );
  const groups = [...(recent.length ? [{ id: 'recent', label: 'Recent' }] : []), ...EMOJI_GROUPS];
  const sections = () => Array.from(box.current?.querySelectorAll<HTMLElement>('[data-group]') || []);
  const goTo = (id: string) => {
    setGroup(id);
    const el = sections().find((x) => x.dataset.group === id);
    if (box.current && el) box.current.scrollTop = el.offsetTop - box.current.offsetTop;
  };
  // The bar follows the group being looked at.
  const onScroll = () => {
    const b = box.current;
    if (!b || found) return;
    const end = b.scrollTop + b.clientHeight >= b.scrollHeight - 4;
    const all = sections();
    const at = end ? all[all.length - 1] : all.filter((x) => x.offsetTop - b.offsetTop <= b.scrollTop + 24).pop();
    if (at?.dataset.group) setGroup(at.dataset.group);
  };
  const grid = dock ? 'grid grid-cols-9' : 'grid grid-cols-8';
  const tabs = (
    <div className={dock ? 'flex shrink-0 border-t border-slate-500/20 px-1' : 'flex border-b border-slate-500/20 mb-2.5'} role="tablist" aria-label="Emoji groups">
      {groups.map((g) => {
        const Icon = ICONS[g.id] || Smile;
        const on = group === g.id;
        return (
          <button
            key={g.id}
            type="button"
            role="tab"
            aria-selected={on}
            onMouseDown={dock ? (ev) => ev.preventDefault() : undefined}
            onClick={() => goTo(g.id)}
            className={`relative flex-1 h-10 flex items-center justify-center ${on ? 'text-slate-900' : 'text-slate-500 hover:text-slate-800'}`}
            title={g.label}
            aria-label={g.label}
          >
            <Icon className="w-5 h-5" />
            {on && <span className={`absolute inset-x-1.5 h-[3px] rounded-full bg-[rgb(var(--g-accent-rgb,127,0,255))] ${dock ? '-top-px' : '-bottom-px'}`} />}
          </button>
        );
      })}
    </div>
  );
  const searchBox = (
    <div className={`relative rounded-full outline outline-1 -outline-offset-1 outline-slate-500/40 ${dock ? 'flex-1 min-w-0' : 'mb-2'}`}>
      <Search className="z-10 pointer-events-none w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
      <input
        autoFocus={!!dock}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={`Search ${label}`}
        aria-label={`Search ${label}`}
        className={`w-full pl-10 pr-4 rounded-full bg-white/70 text-sm focus:outline-none focus:ring-2 focus:ring-[rgb(var(--g-accent-rgb,127,0,255))] ${dock ? 'h-9' : 'h-10'}`}
      />
    </div>
  );
  const dockButton = 'w-11 h-11 shrink-0 rounded-full flex items-center justify-center text-slate-600 active:bg-slate-100';
  return (
    <div className={`flex flex-col ${className}`} data-testid="emoji-picker">
      {dock ? (
        <div className="flex items-center px-1 shrink-0">
          {dock.searching ? (
            <>
              <button
                type="button"
                className={dockButton}
                aria-label="Close search"
                onClick={() => dock.setSearching(false)}
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              {searchBox}
            </>
          ) : (
            <>
              <button type="button" className={dockButton} aria-label={`Search ${label}`} onMouseDown={(ev) => ev.preventDefault()} onClick={() => dock.setSearching(true)}>
                <Search className="w-5 h-5" />
              </button>
              <span className="flex-1 text-center text-[13px] font-medium text-slate-500">Emoji</span>
            </>
          )}
          <button
            type="button"
            className={`${dockButton} touch-none select-none`}
            aria-label="Delete"
            onMouseDown={(ev) => ev.preventDefault()}
            onPointerDown={press}
            onPointerUp={release}
            onPointerCancel={release}
            onPointerLeave={release}
            onContextMenu={(ev) => ev.preventDefault()}
            onClick={(ev) => ev.detail === 0 && dock.onDelete()}
          >
            <Delete className="w-5 h-5" />
          </button>
        </div>
      ) : (
        <>
          {!found && tabs}
          {searchBox}
        </>
      )}
      <div ref={box} onScroll={onScroll} className={`overflow-y-auto [scrollbar-width:thin] ${dock ? 'flex-1 min-h-0 px-1.5 overscroll-contain' : 'h-64'}`} data-testid="emoji-scroll">
        {found ? (
          found.length ? (
            <div className={grid}>{found.map(cell)}</div>
          ) : (
            <div className="text-xs text-slate-500 py-6 text-center">No emoji for “{q.trim()}”.</div>
          )
        ) : (
          groups.map((g) => (
            <div key={g.id} data-group={g.id} className="mb-2">
              <div className="text-[13px] font-medium text-slate-500 px-1.5 py-1.5">{g.label}</div>
              {/* Recent: one row, the most recent first. */}
              <div className={grid} data-testid={g.id === 'recent' ? 'emoji-recent-row' : undefined}>
                {g.id === 'recent' ? recent.slice(0, 8).map(cell) : EMOJI_ENTRIES[g.id].map((it) => cell(it.e))}
              </div>
            </div>
          ))
        )}
      </div>
      {dock && !dock.searching && tabs}
      {/* Clear of the phone's own bar at the bottom of the screen. */}
      {dock && !dock.searching && <div className="shrink-0 h-[var(--native-safe-area-inset-bottom,env(safe-area-inset-bottom,0px))]" />}
    </div>
  );
};
