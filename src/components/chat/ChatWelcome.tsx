// The right side of Chat on a computer while no conversation is open: a small
// card (how much is unread) and the things people come here to do. A button
// is shown only to someone who may use it (ChatPanel.tsx decides).
import React, { useRef } from 'react';
import { FileText, MessageSquarePlus, Phone, UserPlus } from 'lucide-react';

/** The name people are called by: "Md. Rakibul Islam" -> "Rakibul". */
const callName = (name: string) => {
  const parts = name.trim().split(/\s+/);
  return parts.find((p) => !/^(md|mohd|mohammad|muhammad|mst|mrs?|ms|dr|engr|eng|kazi|syed)\.?$/i.test(p)) || parts[0] || '';
};

export const ChatWelcome: React.FC<{
  name: string;
  unreadChats: number;
  unreadMessages: number;
  accept: string;
  onShowUnread: () => void;
  onNewChat: () => void;
  onNewGroup: () => void;
  onFiles: (files: File[]) => void;
  /** Left out for an account without Calls. */
  onNewCall?: () => void;
}> = ({ name, unreadChats, unreadMessages, accept, onShowUnread, onNewChat, onNewGroup, onFiles, onNewCall }) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const action = (Icon: React.ComponentType<{ className?: string }>, label: string, onClick: () => void) => (
    <button type="button" onClick={onClick} className="group w-24 flex flex-col items-center gap-2.5 outline-none">
      <span className="w-[60px] h-[52px] rounded-full bg-white border border-slate-200/70 flex items-center justify-center text-violet-600 group-hover:bg-violet-50 group-focus-visible:ring-2 ring-violet-400 transition-colors">
        <Icon className="w-[21px] h-[21px]" />
      </span>
      <span className="text-[13px] font-medium text-slate-700 whitespace-nowrap">{label}</span>
    </button>
  );
  const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  return (
    <div data-testid="chat-welcome" className="flex-1 min-h-0 overflow-y-auto flex flex-col p-6">
      <div className="m-auto flex flex-col items-center">
        <div className="w-full max-w-[380px] bg-white rounded-[28px] px-8 pt-9 pb-8 text-center shadow-sm">
          <svg width="150" height="96" viewBox="0 0 150 96" className="mx-auto mb-5" aria-hidden="true" strokeWidth="1.6" strokeLinejoin="round" stroke="#334155">
            <path d="M24 62v16l16-14" fill="var(--g-accent-soft, #f3e8ff)" />
            <rect x="8" y="8" width="88" height="56" rx="14" fill="var(--g-accent-soft, #f3e8ff)" />
            <path d="M24 28h54M24 40h36" strokeLinecap="round" />
            <path d="M124 78v13l-14-12" fill="var(--g-accent, #7f00ff)" />
            <rect x="66" y="34" width="76" height="46" rx="14" fill="var(--g-accent, #7f00ff)" />
            <g fill="#fff" stroke="none">
              <circle cx="88" cy="57" r="3.6" />
              <circle cx="104" cy="57" r="3.6" />
              <circle cx="120" cy="57" r="3.6" />
            </g>
          </svg>
          <h2 className="text-[22px] leading-[30px] font-medium text-slate-900 break-words">Assalamu alaikum, {callName(name)}</h2>
          <p className="mt-2 text-sm text-slate-500">
            {unreadMessages > 0
              ? `You have ${many(unreadMessages, 'unread message')} in ${many(unreadChats, 'chat')}.`
              : unreadChats > 0
                ? `${many(unreadChats, 'chat')} marked as unread.`
                : 'You have read everything. Pick a chat to start messaging.'}
          </p>
          {unreadChats > 0 && (
            <button type="button" onClick={onShowUnread} className="mt-5 px-5 py-2.5 rounded-full text-sm font-medium text-white" style={{ background: 'var(--g-accent, #7f00ff)' }}>
              Show unread chats
            </button>
          )}
        </div>
        <div className="mt-8 flex flex-wrap justify-center gap-x-6 gap-y-5 max-lg:max-w-[240px]">
          {action(MessageSquarePlus, 'New chat', onNewChat)}
          {action(UserPlus, 'New group', onNewGroup)}
          {action(FileText, 'Send document', () => fileRef.current?.click())}
          {onNewCall && action(Phone, 'New call', onNewCall)}
        </div>
        <input
          ref={fileRef}
          type="file"
          multiple
          accept={accept}
          className="hidden"
          data-testid="chat-welcome-files"
          onChange={(e) => {
            const files = Array.from(e.target.files || []);
            e.target.value = '';
            if (files.length) onFiles(files);
          }}
        />
      </div>
    </div>
  );
};
