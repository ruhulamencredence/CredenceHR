import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { UserAvatar } from '../UserAvatar';
import { ChatRoomMember } from '../../types';

/** A tapped "@Name" that two or more members share, when the message does not say which: whose profile to open. */
export const MentionChooser: React.FC<{ token: string; people: ChatRoomMember[]; onPick: (m: ChatRoomMember) => void; onClose: () => void }> = ({ token, people, onPick, onClose }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[90] liquid-glass-backdrop flex items-end sm:items-center justify-center p-3" onClick={onClose} role="dialog" aria-label="Which person" data-testid="mention-chooser">
      <div className="w-full max-w-sm" onClick={(e) => e.stopPropagation()}>
        <div className="liquid-glass liquid-glass-in rounded-[32px] p-5 text-slate-900 max-h-[85vh] overflow-y-auto">
          <button type="button" onClick={onClose} aria-label="Close" className="liquid-glass-chip absolute right-4 top-4 w-9 h-9 rounded-full flex items-center justify-center">
            <X className="w-4 h-4" />
          </button>
          <h3 className="text-base font-bold pr-10 break-words">{people.length} members have this name</h3>
          <p className="mt-1 text-sm text-slate-500">Whose profile do you want to open?</p>
          <div className="liquid-glass-inset rounded-[20px] mt-3 divide-y divide-black/5 overflow-hidden">
            {people.map((m) => (
              <button key={m.user_id} type="button" data-testid="mention-choice" onClick={() => onPick(m)} className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-black/5">
                <UserAvatar userId={m.user_id} name={m.name} token={token} className="w-9 h-9 text-xs" />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold break-words">{m.name}</span>
                  <span className="block text-xs text-slate-500 break-words">{[m.employee_code, m.designation, m.department].filter(Boolean).join(' · ') || m.username || ''}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
