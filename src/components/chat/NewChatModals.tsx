/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat — the pickers that start a chat: pick people (MemberPickerModal), make a group / community (NewRoomModal), link a
// group under a community (LinkGroupModal). Moved out of ChatPanel.tsx unchanged (R2-A6).

import { UserAvatar } from '../UserAvatar';
import { MultiSelectFilter } from '../MultiSelectFilter';
import React, { useState, useEffect, useMemo } from 'react';
import { Search, X, Check, Users, Phone, MapPin, Bookmark, ChevronRight } from 'lucide-react';
import { ChatRoom, ChatDirectoryUser } from '../../types';
import { useBackButtonClose } from '../../lib/useBackButtonClose';
import { useKeyboardInset } from '../../lib/useKeyboardInset';

// Head Office / Project — the same choice a Notice's audience has: each
// person by the type of their Branch (Admin Panel -> Branches; server:
// /api/chat/directory's place). Shown before the Department filter, which
// then lists only the departments of the place(s) picked.
export type ChatPlace = 'head_office' | 'project';
export const PLACE_NAME: Record<ChatPlace, string> = { head_office: 'All Head Office', project: 'All Projects' };
export const inPlaces = (d: ChatDirectoryUser, places: ChatPlace[]) => !places.length || (!!d.place && places.includes(d.place));
export const PlaceChips: React.FC<{ people: ChatDirectoryUser[]; selected: ChatPlace[]; onChange: (v: ChatPlace[]) => void }> = ({ people, selected, onChange }) => {
  if (!people.some((d) => d.place)) return null;
  return (
    <div className="mt-2 first:mt-0">
      <p className="text-[10px] font-semibold tracking-wider text-slate-500 uppercase mb-1">Head Office / Project</p>
      <div className="flex flex-wrap gap-1.5">
        {(['head_office', 'project'] as const).map((k) => {
          const on = selected.includes(k);
          return (
            <button
              key={k}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? selected.filter((x) => x !== k) : [...selected, k])}
              className={`shrink-0 px-3 py-1 rounded-full text-xs font-semibold border transition-colors ${on ? 'border-transparent text-white' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
              style={on ? { background: 'var(--g-accent, #7f00ff)' } : undefined}
            >
              {PLACE_NAME[k]} · {people.filter((d) => d.place === k).length}
            </button>
          );
        })}
      </div>
    </div>
  );
};

// Departments in the chat directory, with how many people each — the options
// of the Department filters below.
export const deptOptionsOf = (people: ChatDirectoryUser[]) => {
  const n = new Map<string, number>();
  for (const d of people) {
    const k = (d.department || '').trim();
    if (k) n.set(k, (n.get(k) || 0) + 1);
  }
  return [...n.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([value, count]) => ({ value, label: value, count }));
};

// The picker's own filters. "Site Engineer", "site engineer" and one with a
// double space are the same choice.
const FACETS = [
  { key: 'department', label: 'Department' },
  { key: 'designation', label: 'Designation' },
  { key: 'branch', label: 'Project / Branch' }
] as const;
type FacetKey = (typeof FACETS)[number]['key'];
type FacetPick = Record<FacetKey, string[]>;
const NO_FACETS: FacetPick = { department: [], designation: [], branch: [] };
const facetText = (d: ChatDirectoryUser, k: FacetKey) => (d[k] || '').trim().replace(/\s+/g, ' ');
const inFacets = (d: ChatDirectoryUser, picked: FacetPick, except?: FacetKey) =>
  FACETS.every(({ key }) => key === except || !picked[key].length || picked[key].includes(facetText(d, key).toLowerCase()));

// Shared "pick people from the directory" list used by both the New Chat/
// Group/Community modal and the Add Members modal below.
export const PICKER_BATCH = 40;
export const MemberPickerModal: React.FC<{
  directory: ChatDirectoryUser[];
  title: string;
  confirmLabel?: string;
  // New Chat picks one person; groups / communities / Add Members pick many.
  single?: boolean;
  onClose: () => void;
  onConfirm: (ids: number[]) => void;
  loaded?: boolean;
  // New Chat only, with Chat -> message yourself: the "Message yourself" row on top.
  onSelf?: () => void;
}> = ({ directory, title, confirmLabel = 'Add', single = false, loaded = true, onClose, onConfirm, onSelf }) => {
  const [search, setSearch] = useState('');
  const [facets, setFacets] = useState<FacetPick>(NO_FACETS);
  const [places, setPlaces] = useState<ChatPlace[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  useBackButtonClose(true, onClose);
  // Phone keyboard: lift the sheet above it (the fixed backdrop doesn't
  // shrink when the keyboard opens, so the list ended up underneath it).
  const keyboardInset = useKeyboardInset();

  const q = search.trim().toLowerCase();
  // Each filter lists only what the other filters leave, with how many people;
  // one already ticked stays in its list (0) so it can be unticked.
  const facetOptions = useMemo(
    () =>
      FACETS.map(({ key, label }) => {
        const all = new Map<string, { label: string; count: number }>();
        for (const d of directory) {
          const text = facetText(d, key);
          if (!text) continue;
          const o = all.get(text.toLowerCase()) || { label: text, count: 0 };
          if (inPlaces(d, places) && inFacets(d, facets, key)) o.count++;
          all.set(text.toLowerCase(), o);
        }
        const options = [...all.entries()]
          .filter(([value, o]) => o.count > 0 || facets[key].includes(value))
          .map(([value, o]) => ({ value, ...o }))
          .sort((a, b) => a.label.localeCompare(b.label));
        return { key, label, options };
      }),
    [directory, places, facets]
  );
  const anyFilter = places.length > 0 || FACETS.some(({ key }) => facets[key].length > 0);
  const filtered = directory.filter(
    (d) =>
      inPlaces(d, places) &&
      inFacets(d, facets) &&
      `${d.name} ${d.employee_code || ''} ${d.department || ''} ${d.designation || ''} ${d.location || ''}`.toLowerCase().includes(q)
  );
  // Only the first batch is drawn: a company-wide list is hundreds of rows,
  // and each row asks the server for that person's photo — drawing them all
  // at once made "New chat" hang. Typing narrows the list; "Show more" adds.
  const [shown, setShown] = useState(PICKER_BATCH);
  useEffect(() => setShown(PICKER_BATCH), [search, facets, places]);
  const visible = filtered.slice(0, shown);
  const allShownOn = filtered.length > 0 && filtered.every((d) => selected.has(d.id));
  const toggleAllShown = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const d of filtered) {
        if (allShownOn) next.delete(d.id);
        else next.add(d.id);
      }
      return next;
    });

  return (
    <div
      data-kb-self=""
      className="fixed inset-0 liquid-glass-backdrop z-30 flex items-end md:items-center justify-center p-2 md:p-4"
      style={keyboardInset ? { paddingBottom: keyboardInset + 8 } : undefined}
      onClick={onClose}
    >
      <div
        className="liquid-glass liquid-glass-in rounded-[32px] w-full md:w-[30rem] flex flex-col overflow-hidden"
        // Fixed height (not max-height): the popup used to grow and shrink
        // with every letter typed in the search box, so it jumped around.
        // 100% = the box this popup covers: the screen, or — opened from the
        // dashboard's chat head — the chat window, which shrinks to the part
        // above the keyboard; a fixed 600px sheet stood taller than that
        // window and its title and search box were cut off at the top.
        style={{ height: keyboardInset ? `calc(100dvh - ${keyboardInset + 24}px)` : 'min(100%, 84dvh, 720px)', maxHeight: '100%' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 pt-4 pb-3 flex items-center justify-between shrink-0">
          <h3 className="font-bold text-slate-900">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="liquid-glass-chip w-8 h-8 rounded-full flex items-center justify-center text-slate-600">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="px-3 pb-3 shrink-0">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, ID, project, designation or department..."
              className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
            />
          </div>
          <PlaceChips people={directory} selected={places} onChange={setPlaces} />
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {facetOptions.map(
              (f) =>
                f.options.length > 0 && (
                  <MultiSelectFilter key={f.key} label={f.label} options={f.options} selected={facets[f.key]} onChange={(v) => setFacets((p) => ({ ...p, [f.key]: v }))} width={300} />
                )
            )}
          </div>
          <div className="mt-2 flex items-center gap-2 empty:hidden">
            {anyFilter && (
              <button
                type="button"
                onClick={() => {
                  setPlaces([]);
                  setFacets(NO_FACETS);
                }}
                className="text-xs font-semibold text-slate-600 hover:underline"
              >
                Clear filters
              </button>
            )}
            {!single && filtered.length > 0 && (
              <button type="button" onClick={toggleAllShown} className="ml-auto text-xs font-semibold text-emerald-700 hover:underline">
                {allShownOn ? 'Unselect all shown' : `Select all shown (${filtered.length})`}
              </button>
            )}
          </div>
        </div>
        {onSelf && (!q || 'my notes message yourself আমার নোট'.includes(q)) && (
          <button
            type="button"
            onClick={onSelf}
            data-testid="chat-message-yourself"
            className="liquid-glass-inset mx-3 mb-2 rounded-2xl flex items-center gap-3 px-4 py-2.5 text-left shrink-0 hover:bg-white/50"
          >
            <span className="w-9 h-9 rounded-full flex items-center justify-center text-white shrink-0" style={{ background: 'var(--g-accent, #7f00ff)' }}>
              <Bookmark className="w-4 h-4" />
            </span>
            <span className="flex-1 min-w-0">
              <span className="block text-sm font-semibold text-slate-900">Message yourself</span>
              <span className="block text-xs text-slate-500 truncate">আমার নোট — নিজের জন্য লিখে রাখুন, ফাইল রাখুন</span>
            </span>
            <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
          </button>
        )}
        <div className="liquid-glass-inset mx-3 rounded-2xl flex-1 min-h-0 overflow-y-auto">
          {!loaded && directory.length === 0 && <div className="p-6 text-center text-sm text-slate-400">Loading people…</div>}
          {loaded && filtered.length === 0 && <div className="p-6 text-center text-sm text-slate-400">No one matches.</div>}
          {visible.map((d) => {
            const isSelected = selected.has(d.id);
            return (
              <button
                key={d.id}
                type="button"
                onClick={() =>
                  setSelected((prev) => {
                    const next = new Set(single ? [] : prev);
                    if (prev.has(d.id)) next.delete(d.id);
                    else next.add(d.id);
                    return next;
                  })
                }
                className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-white/50"
              >
                <UserAvatar userId={d.id} name={d.name} className="w-9 h-9 text-xs" />
                <span className="flex-1 min-w-0 text-left">
                  <span className="block text-sm text-slate-900 truncate">{d.name}</span>
                  {(d.employee_code || d.designation || d.department) && (
                    <span className="block text-[11px] text-slate-500 truncate">{[d.employee_code, d.designation, d.department].filter(Boolean).join(' · ')}</span>
                  )}
                  {/* Found by where they work: show it, so it's clear why they're listed. */}
                  {q && d.location && d.location.toLowerCase().includes(q) && (
                    <span className="flex items-center gap-1 text-[11px] text-slate-500 truncate">
                      <MapPin className="w-3 h-3 shrink-0" />
                      <span className="truncate">{d.location}</span>
                    </span>
                  )}
                </span>
                <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${isSelected ? 'bg-emerald-500 border-emerald-500' : 'border-slate-300'}`}>
                  {isSelected && <Check className="w-3.5 h-3.5 text-white" />}
                </div>
              </button>
            );
          })}
          {filtered.length > visible.length && (
            <button type="button" onClick={() => setShown((n) => n + PICKER_BATCH)} className="w-full py-2.5 text-xs font-semibold text-emerald-700 hover:underline">
              Showing {visible.length} of {filtered.length} — type to search, or show more
            </button>
          )}
        </div>
        <div className="p-3 shrink-0">
          <button
            type="button"
            disabled={selected.size === 0}
            onClick={() => onConfirm([...selected])}
            className="liquid-glass-button rounded-full w-full py-2.5 bg-emerald-600 text-white font-semibold disabled:opacity-40"
          >
            {confirmLabel} ({selected.size})
          </button>
        </div>
      </div>
    </div>
  );
};

export const NewRoomModal: React.FC<{
  type: 'direct' | 'group' | 'community';
  directory: ChatDirectoryUser[];
  loaded?: boolean;
  onClose: () => void;
  onCreate: (type: 'direct' | 'group' | 'community', title: string, memberIds: number[]) => void;
  onSelf?: () => void;
}> = ({ type, directory, loaded = true, onClose, onCreate, onSelf }) => {
  const [title, setTitle] = useState('');
  const [step, setStep] = useState<'members' | 'details'>('members');
  const [pendingIds, setPendingIds] = useState<number[]>([]);

  if (type === 'direct') {
    return (
      <MemberPickerModal
        directory={directory}
        loaded={loaded}
        title="New Chat"
        confirmLabel="Start Chat"
        single
        onSelf={onSelf}
        onClose={onClose}
        onConfirm={(ids) => ids[0] && onCreate('direct', '', [ids[0]])}
      />
    );
  }

  if (step === 'members') {
    return (
      <MemberPickerModal
        directory={directory}
        loaded={loaded}
        title={type === 'group' ? 'New Group: Add Members' : 'New Community: Add Members'}
        confirmLabel="Next"
        onClose={onClose}
        onConfirm={(ids) => {
          setPendingIds(ids);
          setStep('details');
        }}
      />
    );
  }

  return (
    <div className="fixed inset-0 bg-black/40 z-30 flex items-end md:items-center justify-center" onClick={onClose}>
      <div className="bg-white w-full md:w-96 md:rounded-2xl rounded-t-2xl p-5" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-bold text-slate-900 mb-3">{type === 'group' ? 'Name your Group' : 'Name your Community'}</h3>
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={type === 'group' ? 'e.g. Finance Team' : 'e.g. Head Office'}
          autoFocus
          className="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none mb-4"
        />
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className="flex-1 py-2.5 bg-slate-100 text-slate-700 font-semibold rounded-xl">
            Cancel
          </button>
          <button
            type="button"
            disabled={!title.trim()}
            onClick={() => onCreate(type, title.trim(), pendingIds)}
            className="flex-1 py-2.5 bg-emerald-600 text-white font-semibold rounded-xl disabled:opacity-40"
          >
            Create
          </button>
        </div>
      </div>
    </div>
  );
};

export const LinkGroupModal: React.FC<{
  candidateGroups: ChatRoom[];
  onClose: () => void;
  onConfirm: (groupRoomId: number) => void;
}> = ({ candidateGroups, onClose, onConfirm }) => {
  useBackButtonClose(true, onClose);
  return (
    <div className="fixed inset-0 liquid-glass-backdrop z-30 flex items-end md:items-center justify-center p-2 md:p-4" onClick={onClose}>
      <div className="liquid-glass liquid-glass-in rounded-[32px] w-full md:w-96 max-h-[70vh] flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="px-5 pt-4 pb-1 flex items-center justify-between shrink-0">
          <h3 className="font-bold text-slate-900">Link an existing group</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="liquid-glass-chip w-8 h-8 rounded-full flex items-center justify-center text-slate-600">
            <X className="w-4 h-4" />
          </button>
        </div>
        <p className="px-5 pb-3 text-xs text-slate-600 shrink-0">Everyone in the group joins the community too.</p>
        <div className="liquid-glass-inset mx-3 mb-3 rounded-2xl flex-1 min-h-0 overflow-y-auto">
          {candidateGroups.length === 0 && (
            <div className="p-6 text-center text-sm text-slate-500">
              You need to be an admin of a standalone group (not already linked to a community) to attach it here.
            </div>
          )}
          {candidateGroups.map((g) => (
            <button key={g.id} type="button" onClick={() => onConfirm(g.id)} className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-white/50 text-left">
              <Users className="w-5 h-5 text-slate-500 shrink-0" />
              <span className="text-sm text-slate-900 truncate">{g.title}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
