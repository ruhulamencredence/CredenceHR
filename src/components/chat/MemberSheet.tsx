import React, { useEffect, useState } from 'react';
import { avatarColorFor } from '../UserAvatar';
import { GroupAvatar } from './GroupInfo';
import type { ChatProfile } from './ChatExtras';
import { X, MessageSquareText, Phone, PhoneCall, Mail, Briefcase, Building2, IdCard, Shield, Trash2, Loader2, MapPin } from 'lucide-react';
import { apiUrl } from '../../lib/api';
import { PersonPhoto } from './PersonPhoto';

interface Person {
  id: number;
  name: string;
  about: string;
  email: string;
  phone: string;
  extension_no?: string;
  designation: string;
  department: string;
  branch: string;
  employee_id: string;
}

/**
 * Group info -> tap a member, or an "@Name" in a message (WhatsApp-style): their card — photo, name,
 * About, Employee ID, designation, department, office phone / email, groups in
 * common — with Message (their one-to-one chat) and Call, and for a group admin, Make /
 * Dismiss admin and Remove. GET /api/chat/rooms/:id/members/:userId/profile
 * (Module Access -> Chat: message a group member; checked on the server).
 */
export const MemberSheet: React.FC<{
  token: string;
  roomId: number;
  member: { user_id: number; name: string; role: 'admin' | 'member' };
  isRoomAdmin: boolean;
  // Your own card (your name @mentioned): no Message button, no list of your groups.
  isMe?: boolean;
  onClose: () => void;
  onMessage: () => void;
  // An audio call to them; given only to an account with Calls (the server checks it, for both people).
  onCall?: () => void;
  onOpenGroup: (roomId: number) => void;
  onToggleAdmin: () => void;
  onRemove: () => void;
}> = ({ token, roomId, member, isRoomAdmin, isMe = false, onClose, onMessage, onCall, onOpenGroup, onToggleAdmin, onRemove }) => {
  const [person, setPerson] = useState<Person | null>(null);
  const [groups, setGroups] = useState<ChatProfile['commonGroups']>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await fetch(apiUrl(`/api/chat/rooms/${roomId}/members/${member.user_id}/profile`), { headers: { Authorization: `Bearer ${token}` } });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error || 'Could not load this profile.');
        if (!live) return;
        setPerson(d.person);
        setGroups(d.commonGroups || []);
      } catch (e: any) {
        if (live) setError(e.message || 'Could not load this profile.');
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [token, roomId, member.user_id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const rows: [React.ReactNode, string, string?][] = person
    ? ([
        [<IdCard className="w-4 h-4" />, person.employee_id, 'Employee ID'],
        [<Briefcase className="w-4 h-4" />, person.designation, 'Designation'],
        [<Building2 className="w-4 h-4" />, person.department, 'Department'],
        [<MapPin className="w-4 h-4" />, person.branch, 'Branch'],
        [<Phone className="w-4 h-4" />, person.phone, 'Office phone'],
        [<PhoneCall className="w-4 h-4" />, person.extension_no || '', 'Office extension'],
        [<Mail className="w-4 h-4" />, person.email, 'Email']
      ].filter((r) => r[1]) as [React.ReactNode, string, string?][])
    : [];

  return (
    <div className="fixed inset-0 z-[90] liquid-glass-backdrop flex items-end sm:items-center justify-center p-3" onClick={onClose} role="dialog" aria-label={`${member.name} — profile`} data-testid="member-sheet">
      <div className="w-full max-w-sm" onClick={(e) => e.stopPropagation()}>
        <div className="liquid-glass liquid-glass-in rounded-[32px] p-5 text-slate-900 max-h-[85vh] overflow-y-auto">
          <button type="button" onClick={onClose} aria-label="Close" className="liquid-glass-chip absolute right-4 top-4 w-9 h-9 rounded-full flex items-center justify-center">
            <X className="w-4 h-4" />
          </button>
          <div className="flex flex-col items-center text-center pt-2">
            <PersonPhoto userId={member.user_id} name={member.name} token={token} className="w-20 h-20 text-2xl" />
            <h3 className="mt-3 text-lg font-bold leading-tight break-words">{member.name}</h3>
            {member.role === 'admin' && <span className="mt-1 text-[11px] font-semibold text-emerald-700">Group admin</span>}
            {person?.about && <p className="mt-1 text-sm text-slate-500 break-words">{person.about}</p>}
          </div>

          {!isMe && (
            <div className="mt-4 flex gap-2">
              <button type="button" data-testid="member-sheet-message" onClick={onMessage} className="liquid-glass-button rounded-full flex-1 py-2.5 flex items-center justify-center gap-2 text-sm font-semibold">
                <MessageSquareText className="w-4 h-4" /> Message
              </button>
              {onCall && (
                <button type="button" data-testid="member-sheet-call" onClick={onCall} className="liquid-glass-button rounded-full flex-1 py-2.5 flex items-center justify-center gap-2 text-sm font-semibold">
                  <Phone className="w-4 h-4" /> Call
                </button>
              )}
            </div>
          )}

          {loading && (
            <div className="mt-4 flex justify-center text-slate-400">
              <Loader2 className="w-5 h-5 animate-spin" />
            </div>
          )}
          {error && <p className="mt-4 text-sm text-rose-600 text-center">{error}</p>}
          {rows.length > 0 && (
            <div className="liquid-glass-inset rounded-[20px] mt-4 divide-y divide-black/5">
              {rows.map(([icon, value, label]) => (
                <div key={label} className="flex items-center gap-3 px-4 py-2.5">
                  <span className="text-slate-400 shrink-0">{icon}</span>
                  <div className="min-w-0">
                    <div className="text-[11px] text-slate-500">{label}</div>
                    <div className="text-sm break-words select-text">{value}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
          {!isMe && groups.length > 0 && (
            <div className="mt-4">
              <div className="text-xs font-semibold text-slate-500 px-1 mb-1.5">
                {groups.length} group{groups.length === 1 ? '' : 's'} in common
              </div>
              <div className="liquid-glass-inset rounded-[20px] divide-y divide-black/5">
                {groups.slice(0, 8).map((g) => (
                  <button key={g.id} type="button" onClick={() => onOpenGroup(g.id)} className="w-full flex items-center gap-3 px-4 py-2 text-left text-sm hover:bg-black/5">
                    <GroupAvatar token={token} room={g} color={avatarColorFor(g.title || 'Group')} className="w-7 h-7" iconClass="w-3.5 h-3.5" />
                    <span className="truncate">{g.title}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {isRoomAdmin && (
            <div className="mt-4 flex gap-2">
              <button type="button" onClick={onToggleAdmin} className="liquid-glass-chip flex-1 rounded-full py-2 text-xs font-semibold flex items-center justify-center gap-1.5">
                <Shield className="w-3.5 h-3.5" /> {member.role === 'admin' ? 'Dismiss as admin' : 'Make admin'}
              </button>
              <button type="button" onClick={onRemove} className="liquid-glass-chip flex-1 rounded-full py-2 text-xs font-semibold text-rose-600 flex items-center justify-center gap-1.5">
                <Trash2 className="w-3.5 h-3.5" /> Remove
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
