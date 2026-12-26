/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat list -> ⋮ -> Select chats: tick several chats, then one action for all of them. A computer has the actions
// beside "N selected" at the top of the list, a phone in a bar at the bottom. Server: ChatSelectChats.ts.
// Exit group and Delete chat stay in a chat's own menu, one at a time.

import React, { useEffect, useRef, useState } from 'react';
import { Archive, ArchiveRestore, Bell, BellOff, Check, ChevronRight, Eraser, Heart, HeartOff, ListPlus, Mail, MailOpen, MoreVertical, Pin, PinOff, Plus, X } from 'lucide-react';
import { apiUrl } from '../../lib/api';
import { confirmDialog, promptDialog } from '../../lib/confirmDialog';
import { useBackButtonClose } from '../../lib/useBackButtonClose';
import type { ChatRoom } from '../../types';
import { MAX_PINS, isUnread, mutedNow, type ChatList } from './ChatListActions';

const chats = (n: number) => `${n} chat${n === 1 ? '' : 's'}`;

export async function selectAction(token: string, body: any): Promise<{ count: number }> {
  const res = await fetch(apiUrl('/api/chat/select'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || 'Something went wrong — try again.');
  return data;
}

// The box in front of a chat while selecting.
export const SelectBox: React.FC<{ on: boolean }> = ({ on }) => (
  <span
    aria-hidden="true"
    data-testid="chat-select-box"
    className={`shrink-0 w-5 h-5 rounded-md border-2 flex items-center justify-center ${on ? 'border-transparent text-white' : 'border-slate-400'}`}
    style={on ? { background: 'var(--g-accent, #7f00ff)' } : undefined}
  >
    {on && <Check className="w-3.5 h-3.5" strokeWidth={3} />}
  </span>
);

// ✕ · N selected · Select all, and on a computer the actions.
export const SelectBar: React.FC<{ count: number; allOn: boolean; onAll: () => void; onClose: () => void; children?: React.ReactNode }> = ({ count, allOn, onAll, onClose, children }) => {
  useBackButtonClose(true, onClose);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    // Esc leaves selecting — unless a menu or a question on top of it took the key.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('[data-testid="chat-select-menu"], .liquid-glass-backdrop')) closeRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="flex items-center gap-0.5 px-2 pt-2 pb-2.5" data-testid="chat-select-bar">
      <button type="button" onClick={onClose} aria-label="Stop selecting" title="Stop selecting" className="p-2 rounded-full text-slate-700 hover:bg-slate-100 shrink-0">
        <X className="w-5 h-5" />
      </button>
      <span className="flex-1 min-w-0 truncate text-base font-semibold text-slate-900" aria-live="polite">
        {count} selected
      </span>
      <button type="button" onClick={onAll} className="shrink-0 px-2 py-2 text-[13px] font-semibold whitespace-nowrap hover:underline" style={{ color: 'var(--g-accent, #7f00ff)' }}>
        {allOn ? 'Clear all' : 'Select all'}
      </button>
      {children}
    </div>
  );
};

export const SelectActions: React.FC<{
  token: string;
  phone: boolean;
  picked: ChatRoom[];
  pinnedCount: number;
  lists: ChatList[];
  onCreateList: (name: string) => Promise<ChatList>;
  // Done: what to tell the person.
  onDone: (message: string) => void;
  onCleared: (roomIds: number[]) => void;
}> = ({ token, phone, picked, pinnedCount, lists, onCreateList, onDone, onCleared }) => {
  const [menu, setMenu] = useState<'more' | 'mute' | 'lists' | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useBackButtonClose(!!menu, () => setMenu(null));
  useEffect(() => {
    if (!menu) return;
    const out = (e: Event) => !box.current?.contains(e.target as Node) && setMenu(null);
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setMenu(null);
    };
    document.addEventListener('pointerdown', out);
    window.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', out);
      window.removeEventListener('keydown', key, true);
    };
  }, [menu]);
  const n = picked.length;
  useEffect(() => {
    if (!n) setMenu(null);
    setErr('');
  }, [n]);

  // Everything ticked is already so: the button undoes it.
  const all = (f: (r: ChatRoom) => unknown) => n > 0 && picked.every((r) => !!f(r));
  const archived = all((r) => r.archived);
  const muted = all((r) => r.is_self || mutedNow(r)) && picked.some((r) => !r.is_self);
  const favorite = all((r) => r.favorite);
  const pinned = all((r) => r.pinned);
  const pinFull = !pinned && pinnedCount + picked.filter((r) => !r.pinned).length > MAX_PINS;

  const run = async (body: any, message: string) => {
    if (busy || !n) return false;
    setBusy(true);
    setErr('');
    try {
      await selectAction(token, { ...body, roomIds: picked.map((r) => r.id) });
      setMenu(null);
      onDone(message);
      return true;
    } catch (e: any) {
      setErr(e.message);
      if (!menu) setMenu('more'); // that is where the reason is shown
      return false;
    } finally {
      setBusy(false);
    }
  };
  const clear = async () => {
    setMenu(null);
    const ids = picked.map((r) => r.id);
    if (!(await confirmDialog(`Clear ${chats(n)}? Their messages are removed for you only (starred ones are kept). Others still see them.`, { confirmLabel: n === 1 ? 'Clear chat' : `Clear ${chats(n)}`, tone: 'danger' }))) return;
    if (await run({ action: 'clear' }, `${chats(n)} cleared.`)) onCleared(ids);
  };
  const addTo = (l: ChatList) => run({ action: 'list_add', listId: l.id }, `${chats(n)} added to "${l.name}".`);
  const newList = async () => {
    setMenu(null);
    const name = (await promptDialog('Name the new list (for example "Site team").', { title: 'New list', placeholder: 'List name', confirmLabel: 'Create' }))?.trim();
    if (!name) return;
    try {
      await addTo(await onCreateList(name.slice(0, 40)));
    } catch (e: any) {
      setErr(e.message);
      setMenu('lists');
    }
  };

  type Act = [string, string, React.ComponentType<{ className?: string }>, () => void];
  const read: Act = ['Read', 'Mark as read', MailOpen, () => void run({ action: 'read' }, `${chats(n)} marked as read.`)];
  const arch: Act = archived
    ? ['Unarchive', 'Unarchive', ArchiveRestore, () => void run({ action: 'unarchive' }, `${chats(n)} back in the list.`)]
    : ['Archive', 'Archive', Archive, () => void run({ action: 'archive' }, `${chats(n)} archived. Notifications from ${n === 1 ? 'it' : 'them'} are off now.`)];
  const mute: Act = muted
    ? ['Unmute', 'Unmute', Bell, () => void run({ action: 'mute', for: 'off' }, `${chats(n)} unmuted.`)]
    : ['Mute', 'Mute notifications', BellOff, () => setMenu((m) => (m === 'mute' ? null : 'mute'))];
  const fav: Act = favorite
    ? ['Unfavorite', 'Remove from Favorites', HeartOff, () => void run({ action: 'unfavorite' }, `${chats(n)} removed from Favorites.`)]
    : ['Favorite', 'Add to Favorites', Heart, () => void run({ action: 'favorite' }, `${chats(n)} added to Favorites.`)];
  const more: Act = ['More', 'More actions', MoreVertical, () => setMenu((m) => (m ? null : 'more'))];

  const item = 'w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-left text-slate-800 hover:bg-white/60 disabled:opacity-40';
  const ic = 'w-4 h-4 text-slate-500 shrink-0';
  const FavIcon = fav[2];
  return (
    <div ref={box} className={phone ? 'pointer-events-auto relative w-full' : 'relative shrink-0 flex items-center'}>
      <div className={phone ? 'chat-nav solid-pop w-full flex items-center px-1.5 h-16 rounded-full bg-white' : 'flex items-center'} role="toolbar" aria-label="For the selected chats" data-testid="chat-select-actions">
        {(phone ? [read, arch, mute, fav, more] : [read, arch, mute, more]).map(([short, label, Icon, go]) => (
          <button
            key={short}
            type="button"
            disabled={!n || busy}
            onClick={go}
            aria-label={label}
            title={phone ? undefined : label}
            className={phone ? 'chat-nav-item text-slate-700 disabled:opacity-40' : 'p-2 rounded-full text-slate-700 hover:bg-slate-100 disabled:opacity-30 disabled:hover:bg-transparent'}
          >
            {phone ? (
              <>
                <span className="chat-nav-icon">
                  <Icon className="w-5 h-5" />
                </span>
                {short}
              </>
            ) : (
              <Icon className="w-[18px] h-[18px]" />
            )}
          </button>
        ))}
      </div>
      {menu && (
        // .liquid-glass sets position: relative, so a wrapper places it.
        <div className={`absolute right-0 w-60 z-30 ${phone ? 'bottom-full mb-3' : 'top-full mt-1'}`} data-testid="chat-select-menu">
          <div role="menu" className="liquid-glass liquid-glass-in solid-pop rounded-[22px] p-1.5 max-h-[60dvh] overflow-y-auto">
            {err && <p className="px-3 py-2 text-xs text-rose-600">{err}</p>}
            {menu === 'more' && (
              <>
                <button type="button" className={item} disabled={busy || all(isUnread)} onClick={() => void run({ action: 'unread' }, `${chats(n)} marked as unread.`)}>
                  <Mail className={ic} /> Mark as unread
                </button>
                {!phone && (
                  <button type="button" className={item} disabled={busy} onClick={fav[3]}>
                    <FavIcon className={ic} /> {fav[1]}
                  </button>
                )}
                <button type="button" className={item} onClick={() => setMenu('lists')}>
                  <ListPlus className={ic} /> <span className="flex-1">Add to list</span> <ChevronRight className="w-4 h-4 text-slate-400" />
                </button>
                <button type="button" className={item} disabled={busy || pinFull} onClick={() => void run({ action: pinned ? 'unpin' : 'pin' }, `${chats(n)} ${pinned ? 'unpinned' : 'pinned'}.`)}>
                  {pinned ? <PinOff className={ic} /> : <Pin className={ic} />} {pinned ? 'Unpin' : pinFull ? `Pin (up to ${MAX_PINS} chats)` : 'Pin'}
                </button>
                <div className="my-1 h-px bg-slate-200/70" />
                <button type="button" className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-left text-rose-600 hover:bg-rose-50/70" disabled={busy} onClick={() => void clear()}>
                  <Eraser className="w-4 h-4 shrink-0" /> {n === 1 ? 'Clear chat' : 'Clear chats'}
                </button>
              </>
            )}
            {menu === 'mute' && (
              <>
                <p className="px-3 py-1.5 text-xs text-slate-500">Messages still arrive; you just aren't notified.</p>
                {([['8h', 'For 8 hours'], ['1w', 'For 1 week'], ['always', 'Always']] as const).map(([k, label]) => (
                  <button key={k} type="button" className={item} disabled={busy} onClick={() => void run({ action: 'mute', for: k }, `${chats(n)} muted.`)}>
                    <BellOff className={ic} /> {label}
                  </button>
                ))}
              </>
            )}
            {menu === 'lists' && (
              <>
                <button type="button" className={`${item} font-semibold`} onClick={() => setMenu('more')}>
                  <ChevronRight className="w-4 h-4 text-slate-400 rotate-180" /> Add to list
                </button>
                {lists.length === 0 && <p className="px-3 py-1.5 text-xs text-slate-500">No lists yet — make one below.</p>}
                {lists.map((l) => (
                  <button key={l.id} type="button" className={item} disabled={busy} onClick={() => void addTo(l)}>
                    <span className="flex-1 truncate">{l.name}</span>
                    {all((r) => (r.list_ids || []).includes(l.id)) && <Check className="w-4 h-4 shrink-0 text-slate-500" />}
                  </button>
                ))}
                <div className="my-1 h-px bg-slate-200/70" />
                <button type="button" className={`${item} font-semibold`} onClick={() => void newList()}>
                  <Plus className={ic} /> New list
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
