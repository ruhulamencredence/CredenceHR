/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat's emoji picker: recently used first, a search box (type "heart",
// "thanks"…), and the groups of lib/emojiData.ts. Used in the message box (an
// emoji goes in at the cursor) and for "more" reactions in the message menu.
// Recent ones are remembered on this device (localStorage).
import React, { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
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

export const EmojiPicker: React.FC<{ onPick: (emoji: string) => void; className?: string }> = ({ onPick, className = '' }) => {
  const [q, setQ] = useState('');
  const [group, setGroup] = useState(EMOJI_GROUPS[0].id);
  const [recent, setRecent] = useState<string[]>(readRecent);
  const query = q.trim().toLowerCase();
  const found = useMemo(() => {
    if (!query) return null;
    const out: string[] = [];
    for (const g of EMOJI_GROUPS) for (const it of EMOJI_ENTRIES[g.id]) if (it.words.includes(query)) out.push(it.e);
    return out;
  }, [query]);
  const pick = (e: string) => {
    rememberEmoji(e);
    setRecent(readRecent());
    onPick(e);
  };
  const cell = (e: string) => (
    <button
      key={e}
      type="button"
      onClick={() => pick(e)}
      className="w-9 h-9 rounded-lg text-[22px] leading-none flex items-center justify-center hover:bg-black/10"
      aria-label={e}
      data-testid="emoji-cell"
    >
      {e}
    </button>
  );
  return (
    <div className={`flex flex-col ${className}`} data-testid="emoji-picker">
      <div className="relative mb-2">
        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search emoji"
          aria-label="Search emoji"
          className="w-full pl-8 pr-3 py-1.5 rounded-full bg-white/70 border border-white/80 text-sm focus:outline-none focus:ring-2 focus:ring-[rgba(var(--g-accent-rgb,127,0,255),0.4)]"
        />
      </div>
      {!found && (
        <div className="flex items-center gap-0.5 mb-1.5 overflow-x-auto">
          {EMOJI_GROUPS.map((g) => (
            <button
              key={g.id}
              type="button"
              onClick={() => {
                setGroup(g.id);
                document.getElementById(`emoji-grp-${g.id}`)?.scrollIntoView({ block: 'start' });
              }}
              className={`w-8 h-8 shrink-0 rounded-lg text-lg flex items-center justify-center ${group === g.id ? 'bg-black/10' : 'hover:bg-black/5'}`}
              title={g.label}
              aria-label={g.label}
            >
              {g.icon}
            </button>
          ))}
        </div>
      )}
      <div className="overflow-y-auto h-52 pr-1" data-testid="emoji-scroll">
        {found ? (
          found.length ? (
            <div className="flex flex-wrap">{found.map(cell)}</div>
          ) : (
            <div className="text-xs text-slate-500 py-6 text-center">No emoji for “{q.trim()}”.</div>
          )
        ) : (
          <>
            {recent.length > 0 && (
              <div className="mb-1">
                <div className="text-[11px] font-semibold uppercase text-slate-500 px-1 py-0.5">Recent</div>
                {/* One row, the most recent first (what doesn't fit is cut, not wrapped). */}
                <div className="flex flex-nowrap overflow-hidden" data-testid="emoji-recent-row">{recent.map(cell)}</div>
              </div>
            )}
            {EMOJI_GROUPS.map((g) => (
              <div key={g.id} id={`emoji-grp-${g.id}`} className="mb-1">
                <div className="text-[11px] font-semibold uppercase text-slate-500 px-1 py-0.5">{g.label}</div>
                <div className="flex flex-wrap">{EMOJI_ENTRIES[g.id].map((it) => cell(it.e))}</div>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
};
