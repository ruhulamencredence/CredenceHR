/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat — the Communities section (Module Access -> Chat: Communities, off by default; the server checks it too):
// every community this person is in, each with its groups. A group they are in opens like any chat; a group of the
// community they are not in shows by photo, name and member count only, with Ask to join (its admins
// always decide; a Superadmin joins at once). Server: ChatRoutes.ts — GET /api/chat/communities/:id/groups, POST …/groups/:groupId/join.

import React, { useCallback, useEffect, useState } from 'react';
import { Shield, Plus, Link as LinkIcon, Loader2, ChevronRight } from 'lucide-react';
import type { ChatRoom } from '../../types';
import { apiUrl } from '../../lib/api';
import { MentionMark } from './ChatListActions';
import { GroupAvatar } from './GroupInfo';
import { avatarColor, roomDisplayName } from './ChatMessageParts';

interface CommunityGroup {
  id: number;
  title: string;
  has_avatar?: boolean;
  avatar_version?: number;
  member_count: number;
  is_member: boolean;
  needs_approval: boolean;
  // How many asked to get in (only for this group's admins).
  waiting?: number;
  pending: boolean;
}

export const ChatCommunities: React.FC<{
  token: string;
  meId: number;
  rooms: ChatRoom[];
  activeRoomId: number | null;
  // Changes when the rooms (or a community's groups) may have changed: the groups are asked for again.
  reloadKey: string;
  onOpen: (roomId: number) => void;
  onNewCommunity: () => void;
  onLinkGroup: (communityId: number) => void;
  onJoined: (roomId: number) => void;
  className?: string;
}> = ({ token, meId, rooms, activeRoomId, reloadKey, onOpen, onNewCommunity, onLinkGroup, onJoined, className = '' }) => {
  const communities = rooms.filter((r) => r.type === 'community');
  const [groups, setGroups] = useState<Record<number, CommunityGroup[] | 'error'>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [note, setNote] = useState<{ id: number; text: string; bad?: boolean } | null>(null);
  const ids = communities.map((c) => c.id).join(',');

  const load = useCallback(
    async (communityId: number) => {
      try {
        const res = await fetch(apiUrl(`/api/chat/communities/${communityId}/groups`), { headers: { Authorization: `Bearer ${token}` } });
        const data = await res.json().catch(() => null);
        setGroups((g) => ({ ...g, [communityId]: res.ok && Array.isArray(data) ? data : 'error' }));
      } catch {
        setGroups((g) => ({ ...g, [communityId]: 'error' }));
      }
    },
    [token]
  );
  useEffect(() => {
    for (const id of ids ? ids.split(',').map(Number) : []) void load(id);
  }, [ids, reloadKey, load]);

  const join = async (communityId: number, g: CommunityGroup) => {
    setBusy(g.id);
    setNote(null);
    try {
      const res = await fetch(apiUrl(`/api/chat/communities/${communityId}/groups/${g.id}/join`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: '{}'
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNote({ id: g.id, text: data?.error || 'Could not join — try again.', bad: true });
      } else if (data?.pending) {
        setNote({ id: g.id, text: 'Asked. A group admin will decide.' });
        await load(communityId);
      } else {
        await load(communityId);
        onJoined(g.id);
      }
    } catch {
      setNote({ id: g.id, text: 'You are offline — try again.', bad: true });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={`flex flex-col min-h-0 ${className}`} data-testid="chat-communities">
      <div className="p-4 border-b border-slate-200 flex items-center gap-2">
        <h2 className="font-bold text-slate-900 text-lg flex-1">Communities</h2>
        {/* The chat list's own ⋮ (and, on a computer, its orange + with New Community) stay on top at the right: leave them room. */}
        <button type="button" onClick={onNewCommunity} className="md:hidden mr-10 p-2 text-slate-600 hover:bg-slate-100 rounded-full" title="New community" aria-label="New community">
          <Plus className="w-5 h-5" />
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto pb-44 md:pb-4">
        {communities.length === 0 && (
          <div className="p-8 text-center text-sm text-slate-500">
            <Shield className="w-8 h-8 mx-auto mb-2 text-slate-300" />
            You are not in any community yet.
            <button type="button" onClick={onNewCommunity} className="block mx-auto mt-3 text-sm font-semibold text-violet-700 hover:underline">
              Start a community
            </button>
          </div>
        )}
        {communities.map((c) => {
          const list = groups[c.id];
          const name = roomDisplayName(c, meId);
          const isAdmin = c.my_role === 'admin';
          return (
            <section key={c.id} className="border-b-8 border-slate-100" data-testid="community-card">
              <button
                type="button"
                onClick={() => onOpen(c.id)}
                className={`w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-slate-50 ${activeRoomId === c.id ? 'bg-blue-50' : ''}`}
              >
                <GroupAvatar token={token} room={c} color={avatarColor(name)} className="w-12 h-12 rounded-2xl" />
                <span className="flex-1 min-w-0">
                  <span className="block font-semibold text-slate-900 truncate">{name}</span>
                  <span className="block text-xs text-slate-500">
                    Community{Array.isArray(list) ? ` · ${list.length} ${list.length === 1 ? 'group' : 'groups'}` : ''}
                  </span>
                </span>
                <MentionMark room={c} />
                {c.unread_count > 0 && (
                  <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-emerald-500 text-white text-[11px] font-bold flex items-center justify-center">{c.unread_count}</span>
                )}
                <ChevronRight className="w-4 h-4 text-slate-300" />
              </button>
              {list === undefined && (
                <div className="px-4 pb-3 text-xs text-slate-400 flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading groups…
                </div>
              )}
              {list === 'error' && (
                <div className="px-4 pb-3 text-xs text-rose-600">
                  Could not load this community's groups.{' '}
                  <button type="button" onClick={() => void load(c.id)} className="font-semibold underline">
                    Try again
                  </button>
                </div>
              )}
              {Array.isArray(list) && list.length === 0 && <div className="px-4 pb-3 pl-[76px] text-xs text-slate-400">No groups in this community yet.</div>}
              {Array.isArray(list) &&
                list.map((g) => {
                  const mine = rooms.find((r) => r.id === g.id);
                  const open = g.is_member && !!mine;
                  return (
                    <div key={g.id} className={`flex items-center gap-3 pl-8 pr-4 py-2 ${activeRoomId === g.id ? 'bg-blue-50' : ''}`} data-testid="community-group">
                      <button type="button" disabled={!open} onClick={() => open && onOpen(g.id)} className="flex-1 min-w-0 flex items-center gap-3 text-left disabled:cursor-default">
                        <GroupAvatar
                          token={token}
                          room={mine || { id: g.id, type: 'group', has_avatar: !!g.has_avatar, avatar_version: g.avatar_version }}
                          color={avatarColor(g.title)}
                          className="w-10 h-10"
                          iconClass="w-4 h-4"
                        />
                        <span className="flex-1 min-w-0">
                          <span className="block text-sm font-medium text-slate-900 truncate">{g.title}</span>
                          <span className={`block text-xs ${note?.id === g.id && note.bad ? 'text-rose-600' : 'text-slate-500'}`}>
                            {note?.id === g.id ? note.text : `${g.member_count} ${g.member_count === 1 ? 'member' : 'members'}`}
                            {!!g.waiting && note?.id !== g.id && <span className="font-semibold text-amber-700"> · {g.waiting} asked to join</span>}
                          </span>
                        </span>
                        {open && <MentionMark room={mine!} />}
                        {open && mine!.unread_count > 0 && (
                          <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-emerald-500 text-white text-[11px] font-bold flex items-center justify-center">{mine!.unread_count}</span>
                        )}
                      </button>
                      {!g.is_member &&
                        (g.pending ? (
                          <span className="shrink-0 text-xs font-semibold text-slate-500 px-3 py-1.5 rounded-full bg-slate-100">Requested</span>
                        ) : (
                          <button
                            type="button"
                            disabled={busy === g.id}
                            onClick={() => void join(c.id, g)}
                            className="shrink-0 text-xs font-semibold text-violet-700 px-3 py-1.5 rounded-full bg-violet-50 hover:bg-violet-100 disabled:opacity-60"
                            data-testid="community-join"
                          >
                            {busy === g.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : g.needs_approval ? 'Ask to join' : 'Join'}
                          </button>
                        ))}
                    </div>
                  );
                })}
              {isAdmin && (
                <button type="button" onClick={() => onLinkGroup(c.id)} className="w-full flex items-center gap-2 pl-8 pr-4 py-2.5 text-sm font-medium text-blue-600 hover:bg-blue-50">
                  <LinkIcon className="w-4 h-4" /> Link an existing group
                </button>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
};
