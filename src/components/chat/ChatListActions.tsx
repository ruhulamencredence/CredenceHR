/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// The chat list, each account's own (like WhatsApp): a chat's menu — the ⌄
// on a row (computer) or holding a row (phone) — with Archive, Pin, Mark as
// unread, Favorites, Add to list, Clear chat and Delete chat (Exit group for
// a group), and the filter chips above the list (All, Unread, Favorites and
// the account's own lists). Server: ChatRoutes.ts — PUT /api/chat/rooms/:id/prefs,
// POST /api/chat/rooms/:id/delete-for-me, /api/chat/lists…. Nothing here
// changes anything for the other people in a chat.

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Archive, ArchiveRestore, AtSign, Pin, PinOff, MailOpen, Mail, Heart, HeartOff, ListPlus, Eraser, Trash2, LogOut, ChevronRight, ChevronDown, Check, Plus, X, Info, Search, CheckSquare, Bell, BellOff, Timer, Palette, XCircle, Download } from 'lucide-react';
import { apiUrl } from '../../lib/api';
import { confirmDialog, promptDialog } from '../../lib/confirmDialog';
import { useBackButtonClose } from '../../lib/useBackButtonClose';
import type { ChatRoom } from '../../types';

export interface ChatList {
  id: number;
  name: string;
}

export type ChatChip = 'all' | 'unread' | 'favorites' | 'groups' | `list:${number}`;

export const MAX_PINS = 10;

// Each list has its own colour (.chat-tag-0 … 7 in index.css), given in the order the lists were made.
export const listColor = (lists: ChatList[], id: number) => `chat-tag-${lists.filter((l) => l.id < id).length % 8}`;

// The lists a chat is in, as small labels under its last message (like WhatsApp's): two, then "+N".
export const ListTags: React.FC<{ lists: ChatList[]; ids: number[] | undefined }> = ({ lists, ids }) => {
  const mine = ids?.length ? lists.filter((l) => ids.includes(l.id)) : [];
  if (!mine.length) return null;
  return (
    <div className="mt-1 flex items-center gap-1 min-w-0" data-testid="chat-row-lists" title={mine.map((l) => l.name).join(', ')}>
      {mine.slice(0, 2).map((l) => (
        <span key={l.id} className={`chat-tag ${listColor(lists, l.id)}`}>
          {l.name}
        </span>
      ))}
      {mine.length > 2 && <span className="text-[11px] leading-4 text-slate-500 shrink-0">+{mine.length - 2}</span>}
    </div>
  );
};

const call = async (token: string, path: string, method: string, body?: any) => {
  const res = await fetch(apiUrl(path), {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || 'Something went wrong — try again.');
  return data;
};

// The account's own lists.
export function useChatLists(token: string) {
  const [lists, setLists] = useState<ChatList[]>([]);
  const load = async () => {
    try {
      const d = await call(token, '/api/chat/lists', 'GET');
      setLists(Array.isArray(d) ? d : []);
    } catch {
      // Chat off or offline: no lists
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  const create = async (name: string): Promise<ChatList> => {
    const l = await call(token, '/api/chat/lists', 'POST', { name });
    setLists((x) => [...x, l].sort((a, b) => a.name.localeCompare(b.name)));
    return l;
  };
  const remove = async (id: number) => {
    await call(token, `/api/chat/lists/${id}`, 'DELETE');
    setLists((x) => x.filter((l) => l.id !== id));
  };
  return { lists, create, remove, reload: load };
}

// Unread here means real unread messages or "Mark as unread".
// "@" beside the unread count: someone named you (or @all) in a message you have not read, like WhatsApp. Green in a
// muted chat too, as its notification comes there as well.
export const MentionMark: React.FC<{ room: ChatRoom }> = ({ room }) =>
  room.unread_count > 0 && !!room.unread_mentions ? <AtSign className="w-[18px] h-[18px] shrink-0 text-emerald-600" strokeWidth={2.4} role="img" aria-label="You were mentioned" data-testid="chat-row-mention" /> : null;
export const isUnread = (r: ChatRoom) => r.unread_count > 0 || !!r.marked_unread;

export const chipMatches = (r: ChatRoom, chip: ChatChip) =>
  chip === 'all'
    ? true
    : chip === 'unread'
      ? isUnread(r)
      : chip === 'favorites'
        ? !!r.favorite
        : chip === 'groups'
          ? r.type !== 'direct'
          : (r.list_ids || []).includes(Number(chip.slice(5)));

// Filter chips above the list (like WhatsApp, 8 Dec 2026): All · Unread N · Favorites · Groups N (Module Access ->
// Chat: Groups filter: groups and communities only), then ▾ — own lists and "+ New list" in a small menu, so the row
// never runs off the edge. N = chats with unread messages. A list that is chosen shows as a chip before the ▾.
export const ChatListChips: React.FC<{
  chip: ChatChip;
  setChip: (c: ChatChip) => void;
  rooms: ChatRoom[];
  lists: ChatList[];
  onCreate: (name: string) => Promise<ChatList>;
  onRemove: (id: number) => Promise<void>;
  showGroups?: boolean;
}> = ({ chip, setChip, rooms, lists, onCreate, onRemove, showGroups }) => {
  const [err, setErr] = useState('');
  const [menuAt, setMenuAt] = useState<{ top: number; right: number } | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const unread = rooms.filter((r) => !r.archived && isUnread(r)).length;
  const unreadGroups = rooms.filter((r) => !r.archived && r.type !== 'direct' && isUnread(r)).length;
  const base = 'shrink-0 px-3 h-8 rounded-full text-sm font-medium border transition-colors';
  const on = (x: boolean) => (x ? 'chat-chip-on' : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50');
  const count = (n: number) => (n ? <span className="ml-1.5 text-[13px] opacity-80">{n > 99 ? '99+' : n}</span> : null);
  useBackButtonClose(!!menuAt, () => setMenuAt(null));
  useEffect(() => {
    if (!menuAt) return;
    const close = () => setMenuAt(null);
    window.addEventListener('resize', close);
    return () => window.removeEventListener('resize', close);
  }, [menuAt]);
  const openMenu = () => {
    const r = moreRef.current?.getBoundingClientRect();
    if (r) setMenuAt({ top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right) });
  };
  const newList = async () => {
    setMenuAt(null);
    const name = (await promptDialog('Name the new list (for example "Site team").', { title: 'New list', placeholder: 'List name', confirmLabel: 'Create' }))?.trim();
    if (!name) return;
    try {
      const l = await onCreate(name.slice(0, 40));
      setErr('');
      setChip(`list:${l.id}`);
    } catch (e: any) {
      setErr(e.message);
    }
  };
  const chosenList = chip.startsWith('list:') ? lists.find((l) => `list:${l.id}` === chip) : undefined;
  return (
    <div className="mt-3">
      <div className="flex flex-nowrap items-center gap-2 overflow-x-auto no-scrollbar -mx-3 px-3" data-testid="chat-chips">
        {([['all', 'All', 0], ['unread', 'Unread', unread], ['favorites', 'Favorites', 0], ...(showGroups ? [['groups', 'Groups', unreadGroups]] : [])] as [ChatChip, string, number][]).map(([k, label, n]) => (
          <button key={k} type="button" onClick={() => setChip(k)} aria-pressed={chip === k} className={`${base} ${on(chip === k)}`}>
            {label}
            {count(n)}
          </button>
        ))}
        {chosenList && (
          <span className={`${base} ${on(true)} inline-flex items-center gap-1`}>
            <span>{chosenList.name}</span>
            <button
              type="button"
              aria-label={`Delete the list ${chosenList.name}`}
              onClick={async () => {
                if (!(await confirmDialog(`Delete the list "${chosenList.name}"? The chats stay; only the list goes.`, { confirmLabel: 'Delete', tone: 'danger' }))) return;
                await onRemove(chosenList.id).catch(() => {});
                setChip('all');
              }}
              className="-mr-1 p-0.5 rounded-full hover:opacity-70"
            >
              <X className="w-3 h-3" />
            </button>
          </span>
        )}
        <button
          ref={moreRef}
          type="button"
          onClick={() => (menuAt ? setMenuAt(null) : openMenu())}
          aria-haspopup="menu"
          aria-expanded={!!menuAt}
          aria-label="Your lists"
          title="Your lists"
          data-testid="chat-chips-more"
          className={`${base} bg-white border-slate-200 text-slate-600 hover:bg-slate-50 inline-flex items-center px-2`}
        >
          <ChevronDown className="w-3.5 h-3.5" />
        </button>
      </div>
      {err && <p className="mt-1 text-[11px] text-rose-600">{err}</p>}
      {menuAt &&
        createPortal(
          <div className="fixed inset-0 z-[200]" onClick={() => setMenuAt(null)}>
            <div className="fixed" style={{ top: menuAt.top, right: menuAt.right }} onClick={(e) => e.stopPropagation()}>
              <div role="menu" aria-label="Your lists" className="liquid-glass liquid-glass-in rounded-[22px] p-1.5 min-w-[200px] max-h-[60dvh] overflow-y-auto">
                {lists.length === 0 && <p className="px-3 py-2 text-xs text-slate-500">No lists yet.</p>}
                {lists.map((l) => {
                  const k = `list:${l.id}` as ChatChip;
                  return (
                    <button
                      key={l.id}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setChip(k);
                        setMenuAt(null);
                      }}
                      className="w-full flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-sm text-slate-800 hover:bg-white/60 text-left"
                    >
                      <span aria-hidden="true" className={`chat-tag-dot ${listColor(lists, l.id)}`} />
                      <span className="flex-1 truncate">{l.name}</span>
                      {chip === k && <Check className="w-4 h-4 text-violet-600 shrink-0" />}
                    </button>
                  );
                })}
                <div className="my-1 border-t border-slate-200/70" />
                <button type="button" role="menuitem" onClick={() => void newList()} className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-semibold text-violet-700 hover:bg-white/60 text-left">
                  <Plus className="w-4 h-4" /> New list
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};

export const mutedNow = (r: ChatRoom) => !!r.muted_until && new Date(String(r.muted_until).replace(' ', 'T')).getTime() > Date.now();

// The open chat's ⋮ in its header (like WhatsApp's): these open things that
// already live in the chat screen — the info panel, search, selecting.
export interface ChatHeaderActions {
  onInfo: () => void;
  onSearch: () => void;
  onSelect: () => void;
  onDisappearing: () => void;
  onWallpaper: () => void;
  onCloseChat: () => void;
  // Export chat (ChatExport.tsx): only for an account that has it.
  onExport?: () => void;
}

// The menu for one chat: a small glass card next to the ⌄ (computer), or a
// glass sheet from the bottom (phone, `anchor` null). With `header` it is the
// open chat's ⋮ menu instead: Contact / Group info, Search, Select messages,
// Mute, Disappearing messages, Chat wallpaper, Favorites, lists, Export chat, Close chat,
// Clear and Delete / Exit — no Archive / Pin / Mark unread (those stay on the row).
export const ChatRoomMenu: React.FC<{
  token: string;
  room: ChatRoom;
  roomName: string;
  anchor: DOMRect | null;
  pinnedCount: number;
  lists: ChatList[];
  onCreateList: (name: string) => Promise<ChatList>;
  onClose: () => void;
  // After any change: reload the rooms.
  onChanged: () => void;
  // The chat was just archived: say that its notifications stop.
  onArchived?: () => void;
  // Delete / Exit took the chat away from the screen.
  onGone: (roomId: number) => void;
  // Clear chat emptied it (starred messages stay).
  onCleared: (roomId: number) => void;
  userId: number;
  header?: ChatHeaderActions;
}> = ({ token, room, roomName, anchor, pinnedCount, lists, onCreateList, onClose, onChanged, onArchived, onGone, onCleared, userId, header }) => {
  const [showLists, setShowLists] = useState(false);
  const [showMute, setShowMute] = useState(false);
  const [newList, setNewList] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [inLists, setInLists] = useState<number[]>(room.list_ids || []);
  const cardRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useBackButtonClose(true, onClose);
  // Lifting the finger after the hold sends a tap that lands on the sheet's
  // backdrop — that one mustn't close it.
  const openedAt = useRef(Date.now());
  const outside = (e: React.MouseEvent) => e.target === e.currentTarget && Date.now() - openedAt.current > 450 && onClose();

  // Computer: keep the card on screen next to the ⌄.
  useLayoutEffect(() => {
    if (!anchor || !cardRef.current) return;
    const w = cardRef.current.offsetWidth;
    const h = cardRef.current.offsetHeight;
    const left = Math.max(8, Math.min(anchor.right - w, window.innerWidth - w - 8));
    const below = anchor.bottom + 6;
    const top = below + h > window.innerHeight - 8 ? Math.max(8, anchor.top - h - 6) : below;
    setPos({ left, top });
  }, [anchor, showLists, showMute, newList]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const prefs = async (body: any, then?: () => void) => {
    try {
      await call(token, `/api/chat/rooms/${room.id}/prefs`, 'PUT', body);
      onChanged();
      onClose();
      then?.();
    } catch (e: any) {
      setErr(e.message);
    }
  };
  const mute = async (key: '8h' | '1w' | 'always' | 'off') => {
    try {
      await call(token, `/api/chat/rooms/${room.id}/mute`, 'PUT', { for: key });
      onChanged();
      onClose();
    } catch (e: any) {
      setErr(e.message);
    }
  };
  // A header action: close the menu, then do it.
  const go = (fn: () => void) => () => {
    onClose();
    fn();
  };
  const toggleList = async (id: number) => {
    const isIn = inLists.includes(id);
    try {
      await call(token, `/api/chat/lists/${id}/rooms/${room.id}`, isIn ? 'DELETE' : 'PUT');
      setInLists((x) => (isIn ? x.filter((y) => y !== id) : [...x, id]));
      onChanged();
    } catch (e: any) {
      setErr(e.message);
    }
  };
  const addNewList = async () => {
    const name = (newList || '').trim();
    if (!name) return setNewList(null);
    try {
      const l = await onCreateList(name);
      await call(token, `/api/chat/lists/${l.id}/rooms/${room.id}`, 'PUT');
      setInLists((x) => [...x, l.id]);
      setNewList(null);
      onChanged();
    } catch (e: any) {
      setErr(e.message);
    }
  };
  const clear = async () => {
    onClose();
    if (!(await confirmDialog(`Clear "${roomName}"? Its messages are removed for you only (starred ones are kept). Others still see them.`, { confirmLabel: 'Clear chat', tone: 'danger' }))) return;
    await call(token, `/api/chat/rooms/${room.id}/clear`, 'POST', { keepStarred: true }).catch(() => {});
    onCleared(room.id);
    onChanged();
  };
  const remove = async () => {
    onClose();
    if (!(await confirmDialog(`Delete the chat with ${roomName}? Its messages are removed for you only; ${roomName} still sees them. A new message brings the chat back.`, { confirmLabel: 'Delete chat', tone: 'danger' }))) return;
    await call(token, `/api/chat/rooms/${room.id}/delete-for-me`, 'POST').catch(() => {});
    onGone(room.id);
    onChanged();
  };
  const exit = async () => {
    onClose();
    if (!(await confirmDialog(`Exit "${roomName}"? You stop getting its messages and it leaves your list.`, { confirmLabel: 'Exit group', tone: 'danger' }))) return;
    await call(token, `/api/chat/rooms/${room.id}/members/${userId}`, 'DELETE').catch(() => {});
    onGone(room.id);
    onChanged();
  };

  const pinFull = !room.pinned && pinnedCount >= MAX_PINS;
  const item = 'w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-left text-slate-800 hover:bg-white/60 disabled:opacity-40';
  const red = 'w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm text-left text-rose-600 hover:bg-rose-50/70';
  const ic = 'w-4 h-4 text-slate-500 shrink-0';

  const body = (
    <>
      {showMute ? (
        <>
          <button type="button" className={`${item} font-semibold`} onClick={() => setShowMute(false)}>
            <ChevronRight className="w-4 h-4 text-slate-400 rotate-180" /> Mute notifications
          </button>
          <p className="px-3 pb-1 text-xs text-slate-500">Messages still arrive; you just aren't notified.</p>
          {(
            [
              ['8h', 'For 8 hours'],
              ['1w', 'For 1 week'],
              ['always', 'Always']
            ] as const
          ).map(([k, label]) => (
            <button key={k} type="button" className={item} onClick={() => void mute(k)} data-testid={`chat-mute-${k}`}>
              <BellOff className={ic} /> {label}
            </button>
          ))}
        </>
      ) : !showLists ? (
        <>
          {header && (
            <>
              {/* "My notes" has no one else in it: no contact info, disappearing messages or mute. */}
              {!room.is_self && (
              <button type="button" className={item} onClick={go(header.onInfo)} data-testid="chat-head-info">
                <Info className={ic} /> {room.type === 'direct' ? 'Contact info' : room.type === 'community' ? 'Community info' : 'Group info'}
              </button>
              )}
              <button type="button" className={item} onClick={go(header.onSearch)} data-testid="chat-head-search">
                <Search className={ic} /> Search
              </button>
              <button type="button" className={item} onClick={go(header.onSelect)} data-testid="chat-head-select">
                <CheckSquare className={ic} /> Select messages
              </button>
              {!room.is_self && (
              <button type="button" className={item} onClick={go(header.onDisappearing)} data-testid="chat-head-disappear">
                <Timer className={ic} /> Disappearing messages
              </button>
              )}
              <button type="button" className={item} onClick={go(header.onWallpaper)} data-testid="chat-head-wallpaper">
                <Palette className={ic} /> Chat wallpaper
              </button>
            </>
          )}
          {!header && (
          <>
          <button type="button" className={item} onClick={() => prefs({ archived: !room.archived }, room.archived ? undefined : onArchived)}>
            {room.archived ? <ArchiveRestore className={ic} /> : <Archive className={ic} />} {room.archived ? 'Unarchive chat' : 'Archive chat'}
          </button>
          {!room.archived && (
            <button type="button" className={item} disabled={pinFull} title={pinFull ? `You can pin up to ${MAX_PINS} chats` : undefined} onClick={() => prefs({ pinned: !room.pinned })}>
              {room.pinned ? <PinOff className={ic} /> : <Pin className={ic} />} {room.pinned ? 'Unpin chat' : pinFull ? `Pin chat (${MAX_PINS} pinned)` : 'Pin chat'}
            </button>
          )}
          <button type="button" className={item} onClick={() => prefs({ marked_unread: !isUnread(room) })}>
            {isUnread(room) ? <MailOpen className={ic} /> : <Mail className={ic} />} {isUnread(room) ? 'Mark as read' : 'Mark as unread'}
          </button>
          </>
          )}
          {/* Mute / Unmute: in the open chat's ⋮ and on the chat list's row
              menu alike, so a chat can be muted without opening it. */}
          {room.is_self ? null : mutedNow(room) ? (
            <button type="button" className={item} onClick={() => void mute('off')} data-testid="chat-head-mute">
              <Bell className={ic} /> Unmute notifications
            </button>
          ) : (
            <button type="button" className={item} onClick={() => setShowMute(true)} data-testid="chat-head-mute">
              <BellOff className={ic} /> <span className="flex-1">Mute notifications</span> <ChevronRight className="w-4 h-4 text-slate-400" />
            </button>
          )}
          <button type="button" className={item} onClick={() => prefs({ favorite: !room.favorite })}>
            {room.favorite ? <HeartOff className={ic} /> : <Heart className={ic} />} {room.favorite ? 'Remove from Favorites' : 'Add to Favorites'}
          </button>
          <button type="button" className={item} onClick={() => setShowLists(true)}>
            <ListPlus className={ic} /> <span className="flex-1">Add to list</span> <ChevronRight className="w-4 h-4 text-slate-400" />
          </button>
          {header?.onExport && (
            <button type="button" className={item} onClick={go(header.onExport)} data-testid="chat-head-export">
              <Download className={ic} /> Export chat
            </button>
          )}
          {header && (
            <button type="button" className={item} onClick={go(header.onCloseChat)} data-testid="chat-head-close">
              <XCircle className={ic} /> Close chat
            </button>
          )}
          <div className="my-1 h-px bg-slate-200/70" />
          <button type="button" className={red} onClick={clear}>
            <Eraser className="w-4 h-4 shrink-0" /> Clear chat
          </button>
          {room.type === 'direct' ? (
            <button type="button" className={red} onClick={remove}>
              <Trash2 className="w-4 h-4 shrink-0" /> Delete chat
            </button>
          ) : (
            <button type="button" className={red} onClick={exit}>
              <LogOut className="w-4 h-4 shrink-0" /> Exit {room.type === 'community' ? 'community' : 'group'}
            </button>
          )}
        </>
      ) : (
        <>
          <button type="button" className={`${item} font-semibold`} onClick={() => setShowLists(false)}>
            <ChevronRight className="w-4 h-4 text-slate-400 rotate-180" /> Add to list
          </button>
          {lists.length === 0 && newList === null && <p className="px-3 py-1.5 text-xs text-slate-500">No lists yet — make one below.</p>}
          {lists.map((l) => {
            const x = inLists.includes(l.id);
            return (
              <button key={l.id} type="button" className={item} onClick={() => toggleList(l.id)} aria-pressed={x}>
                <span className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${x ? 'border-transparent text-white' : 'border-slate-400'}`} style={x ? { background: 'var(--g-accent, #7f00ff)' } : undefined}>
                  {x && <Check className="w-3 h-3" />}
                </span>
                <span className="flex-1 truncate">{l.name}</span>
                <span aria-hidden="true" className={`chat-tag-dot ${listColor(lists, l.id)}`} />
              </button>
            );
          })}
          <div className="my-1 h-px bg-slate-200/70" />
          {newList === null ? (
            <button type="button" className={`${item} font-semibold`} style={{ color: 'var(--g-accent, #7f00ff)' }} onClick={() => setNewList('')}>
              <Plus className="w-4 h-4 shrink-0" /> New list
            </button>
          ) : (
            <div className="px-2 py-1.5 flex gap-2">
              <input
                autoFocus
                value={newList}
                maxLength={40}
                onChange={(e) => setNewList(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void addNewList()}
                placeholder="List name"
                aria-label="New list name"
                className="flex-1 min-w-0 px-3 py-1.5 rounded-full text-sm border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <button type="button" onClick={() => void addNewList()} className="liquid-glass-button rounded-full px-3 text-xs font-semibold">
                Add
              </button>
            </div>
          )}
        </>
      )}
      {err && <p className="px-3 pt-1 text-xs text-rose-600">{err}</p>}
    </>
  );

  return createPortal(
    anchor ? (
      // Computer: a small card next to the ⌄; a click outside closes it.
      <div className="fixed inset-0 z-[200]" onMouseDown={outside}>
        <div ref={cardRef} className="fixed w-60" style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}>
          <div role="menu" aria-label={`${roomName} — chat options`} className="liquid-glass liquid-glass-in rounded-[22px] p-1.5">
            {body}
          </div>
        </div>
      </div>
    ) : (
      // Phone: the same choices as a sheet from the bottom.
      <div className="fixed inset-0 z-[200] liquid-glass-backdrop flex items-end justify-center p-2" onClick={outside}>
        <div className="w-full max-w-md" style={{ paddingBottom: 'var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px))' }}>
          <div role="menu" aria-label={`${roomName} — chat options`} className="liquid-glass liquid-glass-in rounded-[28px] p-2 max-h-[80dvh] overflow-y-auto">
            <div className="w-9 h-1 rounded-full bg-slate-300 mx-auto mt-1 mb-2" />
            <p className="px-3 pb-2 text-sm font-bold text-slate-900 truncate">{roomName}</p>
            {body}
          </div>
        </div>
      </div>
    ),
    document.body
  );
};
