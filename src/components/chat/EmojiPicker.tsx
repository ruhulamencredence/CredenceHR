/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat's emoji picker: recently used first, a search box (type "heart", "গাড়ি"…), and every emoji by group
// (lib/emoji.ts). Held down, one with skin tones shows them. Used in the message box (an emoji goes in at the cursor),
// for "more" reactions in the message menu and on a photo before it is sent. In the message box it also has the office's
// stickers (`stickers`), which go at once. Recent ones are remembered on this device (localStorage).
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Car, Clock, Coffee, Delete, Flag, Hash, Lightbulb, Loader2, PawPrint, Search, Smile, ThumbsUp, Volleyball } from 'lucide-react';
import { emojiRow, hasWords, readTones, rememberTone, searchEmoji, searchWords, useEmojiGroups } from '../../lib/emoji';
import { useStickers, type Sticker } from '../../lib/chatStickers';
import { StickerImage } from './StickerImage';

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
export const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
// The six in the reaction row: the ones this device used last first, then the usual ones.
export const quickReactions = () => [...new Set([...readRecent(), ...QUICK_REACTIONS])].slice(0, QUICK_REACTIONS.length);
export function rememberEmoji(e: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([e, ...readRecent().filter((x) => x !== e)].slice(0, MAX_RECENT)));
  } catch {
    // storage blocked — recents just don't persist
  }
}

const ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  recent: Clock, smileys: Smile, gestures: ThumbsUp, nature: PawPrint, food: Coffee, travel: Car, activities: Volleyball, objects: Lightbulb, symbols: Hash, flags: Flag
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
const HOLD_MS = 420;
const NO_TONES: Record<string, string> = {};
const NO_SELECT = 'select-none [-webkit-touch-callout:none]';

// One group's emoji. Its own component, so that scrolling and picking don't draw 1,900 buttons again; the taps are
// handled once, on the box around them. A group off the screen is not drawn, only its height is kept.
const Cells: React.FC<{ list: string[]; tones: Record<string, string>; cols: number; width: number; testId?: string }> = React.memo(({ list, tones, cols, width, testId }) => (
  <div
    className={`grid ${cols === 9 ? 'grid-cols-9' : 'grid-cols-8'}`}
    style={width && list.length > cols * 4 ? { contentVisibility: 'auto', containIntrinsicSize: `${width}px ${(Math.ceil(list.length / cols) * width) / cols}px` } : undefined}
    data-testid={testId}
  >
    {list.map((e) => {
      const shown = tones[e] || e;
      return (
        <button
          key={e}
          type="button"
          data-e={shown}
          className={`aspect-square min-w-0 rounded-xl text-[26px] leading-none flex items-center justify-center hover:scale-125 active:scale-90 transition-transform ${NO_SELECT}`}
          aria-label={shown}
          data-testid="emoji-cell"
        >
          {shown}
        </button>
      );
    })}
  </div>
));

export const EmojiPicker: React.FC<{
  onPick: (emoji: string) => void;
  className?: string;
  label?: string;
  dock?: Dock;
  stickers?: { token: string; onSend: (s: Sticker) => void };
}> = ({ onPick, className = '', label = 'emoji', dock, stickers }) => {
  const [q, setQ] = useState('');
  const [recent, setRecent] = useState<string[]>(readRecent);
  const { groups: all, failed, retry } = useEmojiGroups();
  const [tones, setTones] = useState(readTones);
  const [group, setGroup] = useState(recent.length ? 'recent' : 'smileys');
  const [page, setPage] = useState<'emoji' | 'stickers'>('emoji');
  const onStickers = !!stickers && page === 'stickers';
  const office = useStickers(stickers?.token, onStickers);
  const box = useRef<HTMLDivElement | null>(null);
  const root = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  // The room the cells have: an off-screen group's height is worked out from it.
  useLayoutEffect(() => {
    const b = box.current;
    if (!b) return;
    const measure = () => setWidth(b.clientWidth - (dock ? 12 : 0));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const o = new ResizeObserver(measure);
    o.observe(b);
    return () => o.disconnect();
  }, [!!dock]);
  const cols = dock ? 9 : 8;
  const query = q.trim();
  const found = useMemo(() => (query && all ? searchEmoji(all, query).map((x) => x.e) : null), [query, all]);
  const lists = useMemo(() => new Map((all || []).map((g) => [g.id, g.items.map((x) => x.e)])), [all]);
  const recentRow = useMemo(() => recent.slice(0, 8), [recent]);
  const searchOff = !!dock && !dock.searching;
  useEffect(() => {
    if (searchOff) setQ('');
  }, [searchOff]);
  const pick = (e: string) => {
    rememberEmoji(e);
    setRecent(readRecent());
    onPick(e);
  };
  // Held down: the skin tones of that emoji, above it (below when there is no room), inside the picker.
  const [skins, setSkins] = useState<{ base: string; all: string[]; now: string; left: number; top: number } | null>(null);
  const holding = useRef<{ t: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const wasHold = useRef(false);
  const endHold = useCallback(() => {
    if (holding.current) clearTimeout(holding.current.t);
    holding.current = null;
  }, []);
  useEffect(() => endHold, [endHold]);
  const cellOf = (t: EventTarget | null) => (t instanceof Element ? t.closest<HTMLElement>('[data-e]') : null);
  const openSkins = (cell: HTMLElement) => {
    const row = emojiRow(cell.dataset.e!);
    const r = root.current;
    if (!row?.skins || !r) return false;
    const c = cell.getBoundingClientRect();
    const b = r.getBoundingClientRect();
    const W = 6 * 42 + 12;
    const above = c.top - b.top - 58;
    setSkins({
      base: row.e, all: [row.e, ...row.skins], now: tones[row.e] || row.e,
      left: Math.max(4, Math.min(b.width - W - 4, c.left - b.left + c.width / 2 - W / 2)),
      top: above >= 4 ? above : c.bottom - b.top + 6
    });
    return true;
  };
  const cellHandlers = {
    // In the keyboard's place the cursor stays in the message box.
    onMouseDown: dock ? (ev: React.MouseEvent) => ev.preventDefault() : undefined,
    onPointerDown: (ev: React.PointerEvent) => {
      endHold();
      wasHold.current = false;
      const cell = cellOf(ev.target);
      if (!cell || ev.button > 0) return;
      holding.current = {
        x: ev.clientX, y: ev.clientY,
        t: setTimeout(() => {
          holding.current = null;
          if (openSkins(cell)) {
            wasHold.current = true;
            navigator.vibrate?.(15);
          }
        }, HOLD_MS)
      };
    },
    onPointerMove: (ev: React.PointerEvent) => {
      const h = holding.current;
      if (h && Math.hypot(ev.clientX - h.x, ev.clientY - h.y) > 8) endHold();
    },
    onPointerUp: endHold,
    onPointerCancel: endHold,
    onContextMenu: (ev: React.MouseEvent) => {
      const cell = cellOf(ev.target);
      if (!cell) return;
      ev.preventDefault();
      if (!skins) openSkins(cell); // right-click on a computer
    },
    onClick: (ev: React.MouseEvent) => {
      // The end of a long press is not a tap.
      if (wasHold.current) return void (wasHold.current = false);
      const cell = cellOf(ev.target);
      if (cell) pick(cell.dataset.e!);
    }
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
  const groups = [...(recent.length ? [{ id: 'recent', label: 'Recent' }] : []), ...(all || [])];
  const sections = () => Array.from(box.current?.querySelectorAll<HTMLElement>('[data-group]') || []);
  // The first groups at once, the others one after another right after: the picker opens without a wait on a slow phone.
  const [drawn, setDrawn] = useState<string[]>([]);
  useEffect(() => {
    const next = !onStickers && !query && (all || []).slice(1).find((g) => !drawn.includes(g.id));
    if (!next) return;
    const t = setTimeout(() => setDrawn((d) => [...d, next.id]), drawn.length ? 40 : 250);
    return () => clearTimeout(t);
  }, [all, drawn, onStickers, !!query]);
  const goTo = (id: string) => {
    if (!drawn.includes(id)) setDrawn((d) => [...d, id]);
    setGroup(id);
    const el = sections().find((x) => x.dataset.group === id);
    if (box.current && el) box.current.scrollTop = el.offsetTop - box.current.offsetTop;
  };
  // The bar follows the group being looked at.
  const onScroll = () => {
    if (skins) setSkins(null);
    const b = box.current;
    if (!b || found || onStickers) return;
    const end = b.scrollTop + b.clientHeight >= b.scrollHeight - 4;
    const all = sections();
    const at = end ? all[all.length - 1] : all.filter((x) => x.offsetTop - b.offsetTop <= b.scrollTop + 24).pop();
    if (at?.dataset.group) setGroup(at.dataset.group);
  };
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
        placeholder={`Search ${onStickers ? 'stickers' : label}`}
        aria-label={`Search ${onStickers ? 'stickers' : label}`}
        className={`w-full pl-10 pr-4 rounded-full bg-white/70 text-sm focus:outline-none focus:ring-2 focus:ring-[rgb(var(--g-accent-rgb,127,0,255))] ${dock ? 'h-9' : 'h-10'}`}
      />
    </div>
  );
  const segment = stickers && (
    <div className="flex rounded-full bg-slate-500/15 p-[3px]" role="tablist" aria-label="Emoji or stickers">
      {(['emoji', 'stickers'] as const).map((k) => (
        <button
          key={k}
          type="button"
          role="tab"
          aria-selected={page === k}
          data-testid={`picker-page-${k}`}
          onMouseDown={dock ? (ev) => ev.preventDefault() : undefined}
          onClick={() => {
            setSkins(null);
            setQ('');
            setPage(k);
            if (box.current) box.current.scrollTop = 0;
          }}
          className={`px-3.5 h-7 rounded-full text-[13px] font-semibold ${page === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}
        >
          {k === 'emoji' ? 'Emoji' : 'Stickers'}
        </button>
      ))}
    </div>
  );
  const words = searchWords(q);
  const shownStickers = (office.list || []).filter((s) => hasWords(`${s.name} ${s.words}`, words));
  const note = (t: React.ReactNode) => <div className="text-xs text-slate-500 py-6 text-center">{t}</div>;
  const stickerPage = !office.list ? (
    office.failed ? note('Stickers could not be loaded. Check the connection.') : note(<Loader2 className="w-5 h-5 animate-spin inline" />)
  ) : !shownStickers.length ? (
    note(query ? `No sticker for “${query}”.` : 'No stickers yet.')
  ) : (
    <>
      <div className="text-[13px] font-medium text-slate-500 px-1.5 py-1.5">Office stickers</div>
      <div className="grid grid-cols-4 gap-1">
        {shownStickers.map((s) => (
          <button
            key={s.id}
            type="button"
            data-testid="sticker-cell"
            onMouseDown={dock ? (ev) => ev.preventDefault() : undefined}
            onClick={() => stickers!.onSend(s)}
            className={`aspect-square min-w-0 p-1.5 rounded-2xl hover:bg-slate-500/10 active:scale-95 transition-transform ${NO_SELECT}`}
            aria-label={`Send sticker ${s.name}`}
          >
            <StickerImage token={stickers!.token} id={s.id} name={s.name} className="w-full h-full" />
          </button>
        ))}
      </div>
    </>
  );
  const dockButton = 'w-11 h-11 shrink-0 rounded-full flex items-center justify-center text-slate-600 active:bg-slate-100';
  return (
    <div ref={root} className={`relative flex flex-col ${className}`} data-testid="emoji-picker">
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
              <button type="button" className={dockButton} aria-label={`Search ${onStickers ? 'stickers' : label}`} onMouseDown={(ev) => ev.preventDefault()} onClick={() => dock.setSearching(true)}>
                <Search className="w-5 h-5" />
              </button>
              <span className="flex-1 flex justify-center text-[13px] font-medium text-slate-500">{segment || 'Emoji'}</span>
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
          {!found && !onStickers && tabs}
          {searchBox}
        </>
      )}
      <div
        ref={box}
        onScroll={onScroll}
        {...(onStickers ? {} : cellHandlers)}
        className={`overflow-y-auto [scrollbar-width:thin] ${dock ? 'flex-1 min-h-0 px-1.5 overscroll-contain' : 'h-64'}`}
        data-testid="emoji-scroll"
      >
        {onStickers ? (
          stickerPage
        ) : !all ? (
          failed ? (
            note(
              <>
                Emoji could not be loaded.{' '}
                <button type="button" className="font-semibold underline" onClick={retry}>
                  Try again
                </button>
              </>
            )
          ) : (
            note(<Loader2 className="w-5 h-5 animate-spin inline" />)
          )
        ) : found ? (
          found.length ? (
            <Cells list={found} tones={tones} cols={cols} width={width} />
          ) : (
            note(`No emoji for “${query}”.`)
          )
        ) : (
          groups.map((g) => (
            <div key={g.id} data-group={g.id} className="mb-2">
              <div className="text-[13px] font-medium text-slate-500 px-1.5 py-1.5">{g.label}</div>
              {/* Recent: one row, the most recent first, exactly as it was picked. */}
              {g.id === 'recent' ? <Cells list={recentRow} tones={NO_TONES} cols={cols} width={width} testId="emoji-recent-row" /> : g.id === all[0].id || drawn.includes(g.id) ? (
                <Cells list={lists.get(g.id)!} tones={tones} cols={cols} width={width} />
              ) : (
                <div style={{ height: (Math.ceil(lists.get(g.id)!.length / cols) * width) / cols }} />
              )}
            </div>
          ))
        )}
      </div>
      {!dock && segment && <div className="flex justify-center pt-2">{segment}</div>}
      {skins && (
        <>
          <div className="absolute inset-0 z-20" onMouseDown={(ev) => ev.preventDefault()} onClick={() => setSkins(null)} />
          <div className="chat-emoji-skins absolute z-30 flex rounded-full shadow-[0_6px_24px_rgba(15,23,42,0.28)] p-1.5" style={{ left: skins.left, top: skins.top }} role="menu" aria-label="Skin tone" data-testid="emoji-skins">
            {skins.all.map((e) => (
              <button
                key={e}
                type="button"
                role="menuitem"
                aria-label={e}
                onMouseDown={dock ? (ev) => ev.preventDefault() : undefined}
                onClick={() => {
                  setTones(rememberTone(skins.base, e));
                  setSkins(null);
                  wasHold.current = false;
                  pick(e);
                }}
                className={`w-[42px] h-10 rounded-2xl text-[26px] leading-none flex items-center justify-center ${NO_SELECT} ${skins.now === e ? 'bg-[rgba(var(--g-accent-rgb,127,0,255),0.16)] ring-2 ring-[rgb(var(--g-accent-rgb,127,0,255))]' : 'hover:bg-slate-500/10'}`}
              >
                {e}
              </button>
            ))}
          </div>
        </>
      )}
      {dock && !dock.searching && !onStickers && tabs}
      {/* Clear of the phone's own bar at the bottom of the screen. */}
      {dock && !dock.searching && <div className="shrink-0 h-[var(--native-safe-area-inset-bottom,env(safe-area-inset-bottom,0px))]" />}
    </div>
  );
};
