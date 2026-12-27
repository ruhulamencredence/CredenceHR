// Shared from another app into Credence Chat (lib/shareIn.ts): "Send to…" —
// who it is for — and then the usual preview with captions
// (ChatAttachPreview.tsx). A text or a link has no preview: it goes into the
// message box of the chosen chat, and the person sends it themselves.
// Shown over Chat for as long as something shared is waiting.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Bookmark, Check, Loader2, Search, Shield, Users, X } from 'lucide-react';
import type { ChatDirectoryUser, ChatRoom, User } from '../../types';
import { apiUrl } from '../../lib/api';
import { newBatch, sendFile } from '../../lib/chatOutbox';
import { getDraft, setDraft } from '../../lib/chatDrafts';
import { compressChatPhoto } from '../../lib/imageCompress';
import { clearShareIn, type SharedIn, sharedProblem, sharedWhat, useShareIn } from '../../lib/shareIn';
import { useBackButtonClose } from '../../lib/useBackButtonClose';
import { UserAvatar } from '../UserAvatar';
import { AttachDraft, ChatAttachPreview, MAX_ATTACH_FILES, toDrafts } from './ChatAttachPreview';
import { GroupAvatar } from './GroupInfo';
import { avatarColor, isVideoFile, roomDisplayName } from './ChatMessageParts';

const MAX_CHATS = 5; // as Forward (ChatExtras.tsx)
const MAX_PEOPLE_SHOWN = 60;

interface Props {
  token: string;
  user: User;
  rooms: ChatRoom[];
  directory: ChatDirectoryUser[];
  accept: string;
  canSendVideo: boolean;
  /** Loads the directory (people without a chat yet). */
  onNeedPeople: () => void;
  /** A one-to-one chat was made for someone new. */
  onRoomsChanged: () => Promise<unknown>;
  /** Everything is on its way: the chats it went to. */
  onSent: (roomIds: number[]) => void;
  /** A text is waiting in this chat's message box. */
  onTextReady: (roomId: number) => void;
}

const personSub = (p: ChatDirectoryUser | null | undefined) => (p ? [p.employee_code, p.designation, p.department].filter(Boolean).join(' · ') : '');

export const ShareToChat: React.FC<Props> = (props) => {
  const shared = useShareIn();
  // A new share starts afresh.
  return shared ? <ShareSheet key={shared.id} {...props} shared={shared} onDone={clearShareIn} /> : null;
};

const MAX_FILE = 50 * 1024 * 1024;
/** Files picked on this computer before the chat (the welcome card's "Send document"): the same "Send to…" as a popup. */
export const SendFilesTo: React.FC<Props & { files: File[]; onClose: () => void }> = ({ files, onClose, ...props }) => {
  const [shared] = useState<SharedIn>(() => ({
    id: 'here',
    ready: true,
    text: '',
    total: files.length,
    files: files.filter((f) => f.size <= MAX_FILE).slice(0, MAX_ATTACH_FILES),
    tooBig: files.filter((f) => f.size > MAX_FILE).map((f) => ({ name: f.name, mime: f.type, size: f.size })),
    unreadable: 0
  }));
  return <ShareSheet {...props} shared={shared} onDone={onClose} popup />;
};

interface SheetProps extends Props {
  shared: SharedIn;
  /** Sent or cancelled. */
  onDone: () => void;
  /** On a computer: a card over the page, not the whole screen. */
  popup?: boolean;
}

const ShareSheet: React.FC<SheetProps> = ({ shared, onDone, popup, token, user, rooms, directory, accept, canSendVideo, onNeedPeople, onRoomsChanged, onSent, onTextReady }) => {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]); // "r:<roomId>" / "u:<userId>"
  const [drafts, setDrafts] = useState<AttachDraft[] | null>(null);
  const [step, setStep] = useState<'pick' | 'caption'>('pick');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [viewport, setViewport] = useState<{ top: number; height: number } | null>(null);

  useEffect(() => {
    onNeedPeople();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The keyboard takes the lower part of the screen: the → button stays above it.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const read = () => setViewport({ top: vv.offsetTop, height: vv.height });
    read();
    vv.addEventListener('resize', read);
    vv.addEventListener('scroll', read);
    return () => {
      vv.removeEventListener('resize', read);
      vv.removeEventListener('scroll', read);
    };
  }, []);

  const files = useMemo(() => (canSendVideo ? shared.files : shared.files.filter((f) => !isVideoFile(f))), [shared.files, canSendVideo]);
  const videosOff = shared.files.length - files.length;
  // Only a text or a link (a file may bring a text too: that is its caption).
  const textOnly = shared.ready && !shared.total && !!shared.text;
  const nothing = shared.ready && !files.length && !textOnly;
  const problem = [sharedProblem(shared, MAX_ATTACH_FILES), videosOff ? 'Sending videos is not turned on for your account.' : ''].filter(Boolean).join(' ');

  const close = () => {
    if (busy) return;
    if (step === 'caption') return setStep('pick');
    onDone();
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  useBackButtonClose(true, () => closeRef.current());
  useEffect(() => {
    if (!popup || step !== 'pick') return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && closeRef.current();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [popup, step]);

  // A chat's other person comes without their work details: those are in the directory.
  const work = useMemo(() => new Map(directory.map((d) => [d.id, d])), [directory]);
  const subOf = (r: ChatRoom) => (r.type === 'direct' && r.other_participant ? personSub(work.get(r.other_participant.id) || r.other_participant) : '');
  const words = q.trim().toLowerCase();
  const chats = useMemo(() => {
    const hay = (r: ChatRoom) => `${roomDisplayName(r, user.id)} ${subOf(r)}`.toLowerCase();
    return rooms
      .filter((r) => !words || hay(r).includes(words))
      .sort((a, b) => String(b.last_message_at || '').localeCompare(String(a.last_message_at || '')));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rooms, words, user.id, work]);
  const people = useMemo(() => {
    const has = new Set(rooms.filter((r) => r.type === 'direct' && r.other_participant).map((r) => r.other_participant!.id));
    return directory
      .filter((d) => d.id !== user.id && !has.has(d.id) && (!words || [d.name, d.employee_code, d.designation, d.department].some((v) => String(v || '').toLowerCase().includes(words))))
      .slice(0, MAX_PEOPLE_SHOWN);
  }, [rooms, directory, words, user.id]);

  // "Only admins can send messages" (the server refuses it too).
  const locked = (r: ChatRoom) => r.type !== 'direct' && !!Number(r.send_admins_only) && r.my_role !== 'admin' && user.role !== 'superadmin';
  const max = textOnly ? 1 : MAX_CHATS;
  const toggle = (key: string) => {
    setError('');
    setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : max === 1 ? [key] : p.length >= max ? p : [...p, key]));
  };
  const nameOf = (key: string) => {
    const id = Number(key.slice(2));
    if (key[0] === 'u') return directory.find((d) => d.id === id)?.name || '';
    const r = rooms.find((x) => x.id === id);
    return r ? roomDisplayName(r, user.id) : '';
  };
  const names = picked.map(nameOf).join(', ');

  // The chats picked, as room ids. Someone without a chat yet gets one now.
  const roomIds = async (): Promise<number[]> => {
    const ids: number[] = [];
    let made = false;
    for (const key of picked) {
      const id = Number(key.slice(2));
      if (key[0] === 'r') {
        ids.push(id);
        continue;
      }
      let res: Response;
      try {
        res = await fetch(apiUrl('/api/chat/rooms'), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ type: 'direct', memberIds: [id] }) });
      } catch {
        throw new Error(`No connection. A first message to ${nameOf(key)} needs the internet.`);
      }
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.id) throw new Error(d.error || `Could not open a chat with ${nameOf(key)}`);
      ids.push(d.id);
      made = true;
    }
    if (made) await onRoomsChanged();
    return [...new Set(ids)];
  };
  const run = async (go: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await go();
    } catch (e: any) {
      setError(e?.message || 'Something went wrong. Try again.');
      setBusy(false);
    }
  };

  const next = () => {
    if (!picked.length || !shared.ready || nothing) return;
    if (textOnly) {
      return void run(async () => {
        const [id] = await roomIds();
        // Something half-written there stays; the shared text goes under it.
        const had = getDraft(user.id, id);
        setDraft(user.id, id, had ? `${had}\n${shared.text}` : shared.text);
        onDone();
        onTextReady(id);
      });
    }
    setDrafts((d) => {
      if (d) return d;
      const list = toDrafts(files).slice(0, MAX_ATTACH_FILES);
      if (list.length && shared.text) list[0] = { ...list[0], caption: shared.text };
      return list;
    });
    setStep('caption');
  };

  const send = (list: AttachDraft[]) =>
    void run(async () => {
      const ids = await roomIds();
      const batch = newBatch(list.length);
      for (const { file, caption } of list) {
        const messageType = file.type.startsWith('image/') ? 'image' : isVideoFile(file) ? 'video' : 'file';
        // A big photo is made smaller once, for all of them.
        const small = messageType === 'image' ? await compressChatPhoto(file, file.name).catch(() => null) : null;
        for (const id of ids) {
          // Into the outbox (lib/chatOutbox.ts): shown at once with a clock, sent when there is a connection.
          sendFile(id, { blob: small?.blob || file, messageType, filename: small?.filename || file.name, mimetype: small?.mimetype || file.type || 'application/octet-stream', caption, shared: !popup, batch });
        }
      }
      onDone();
      onSent(ids);
    });

  const row = (key: string, avatar: React.ReactNode, title: string, sub: string, off = false) => {
    const on = picked.includes(key);
    const full = !on && max > 1 && picked.length >= max;
    return (
      <button
        key={key}
        type="button"
        data-testid="share-row"
        aria-pressed={on}
        disabled={off || full || nothing}
        onClick={() => toggle(key)}
        className={`w-full flex items-center gap-3 px-4 py-2 text-left ${on ? 'bg-orange-50' : popup ? 'hover:bg-slate-500/10' : 'active:bg-slate-50'} disabled:opacity-40`}
      >
        {avatar}
        <span className="flex-1 min-w-0">
          <span className="block text-base leading-[22px] text-slate-900 truncate">{title}</span>
          {sub && <span className="block text-[13px] text-slate-500 truncate">{sub}</span>}
        </span>
        <span className={`w-6 h-6 rounded-full border-2 flex items-center justify-center shrink-0 ${on ? 'bg-orange-500 border-orange-500 text-white' : popup ? 'border-slate-400' : 'border-slate-300'}`}>
          {on && <Check className="w-3.5 h-3.5" strokeWidth={3.5} />}
        </span>
      </button>
    );
  };

  const frame = (inside: React.ReactNode) =>
    popup ? (
      // The captions open beside the chat list; the card steps aside for them.
      <div className={`fixed inset-0 z-[79] liquid-glass-backdrop items-center justify-center p-4 ${step === 'pick' ? 'flex' : 'hidden'}`} onMouseDown={(e) => e.target === e.currentTarget && close()}>
        <div role="dialog" aria-label="Send to" data-testid="share-sheet" className="chat-font liquid-glass liquid-glass-in rounded-[32px] w-full max-w-[460px] h-[min(680px,88vh)] flex flex-col overflow-hidden pt-3 text-slate-900">
          {inside}
        </div>
      </div>
    ) : (
      <div
        role="dialog"
        aria-label="Send to"
        data-testid="share-sheet"
        className="chat-font fixed inset-x-0 z-[79] flex flex-col bg-white text-slate-900"
        style={{ ...(viewport ? { top: viewport.top, height: viewport.height } : { top: 0, bottom: 0 }), paddingTop: 'var(--native-safe-area-inset-top, env(safe-area-inset-top, 0px))' }}
      >
        {inside}
      </div>
    );

  return (
    <>
      {frame(<>
        <div className="shrink-0 flex items-center gap-3 px-3 py-2 min-h-[56px]">
          <button type="button" onClick={close} aria-label="Cancel" className="w-10 h-10 rounded-full flex items-center justify-center text-slate-700 active:bg-slate-100">
            <X className="w-6 h-6" />
          </button>
          <div className="flex-1 min-w-0">
            <p className="text-[19px] leading-6 font-medium">Send to…</p>
            <p data-testid="share-what" className="text-[13px] text-slate-500 truncate">{textOnly ? shared.text : sharedWhat(shared)}</p>
          </div>
        </div>
        <label className="shrink-0 mx-4 mb-2 h-11 px-4 flex items-center gap-2 rounded-full bg-slate-100 text-slate-500">
          <Search className="w-5 h-5 shrink-0" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, ID, department" aria-label="Search chats and people" className="flex-1 min-w-0 bg-transparent outline-none border-0 text-base text-slate-900 placeholder:text-slate-500" />
        </label>
        {(problem || (step === 'pick' && error)) && (
          <p role="alert" data-testid="share-problem" className="shrink-0 mx-4 mb-2 px-4 py-2.5 rounded-2xl bg-slate-900 text-white text-sm">
            {error || problem}
          </p>
        )}
        <div className="flex-1 min-h-0 overflow-y-auto pb-4">
          {chats.length > 0 && <p className="px-4 pt-2 pb-1 text-[13px] font-medium text-slate-500">{words ? 'Chats' : 'Recent chats'}</p>}
          {chats.map((r) => {
            const name = roomDisplayName(r, user.id);
            const off = locked(r);
            return row(
              `r:${r.id}`,
              r.type !== 'direct' && !!Number(r.has_avatar) ? (
                <GroupAvatar token={token} room={r} color={avatarColor(name)} className="w-12 h-12" />
              ) : (
                <UserAvatar
                  userId={r.type === 'direct' ? r.other_participant?.id : null}
                  name={name}
                  token={token}
                  className="w-12 h-12 text-base"
                  fallback={r.is_self ? <Bookmark className="w-5 h-5" /> : r.type === 'community' ? <Shield className="w-5 h-5" /> : r.type === 'group' ? <Users className="w-5 h-5" /> : undefined}
                />
              ),
              name,
              off ? 'Only admins can send here' : r.is_self ? 'Only you can see it' : r.type === 'direct' ? subOf(r) : r.type === 'community' ? 'Community' : 'Group',
              off
            );
          })}
          {people.length > 0 && <p className="px-4 pt-3 pb-1 text-[13px] font-medium text-slate-500">Other people</p>}
          {people.map((d) => row(`u:${d.id}`, <UserAvatar userId={d.id} name={d.name} token={token} className="w-12 h-12 text-base" />, d.name, personSub(d)))}
          {!chats.length && !people.length && <p className="px-4 py-6 text-sm text-slate-500">No one found</p>}
        </div>
        {picked.length > 0 && (
          <div className="shrink-0 flex items-center gap-3 border-t border-slate-200 bg-white pl-5 pr-4 pt-2.5" style={{ paddingBottom: 'calc(var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + 12px)' }}>
            <p data-testid="share-names" className="flex-1 min-w-0 truncate text-[15px]">{names}</p>
            <button type="button" onClick={next} disabled={!shared.ready || busy} aria-label={shared.ready ? 'Next' : 'Getting the files'} className="w-[52px] h-[52px] rounded-full bg-orange-500 text-white flex items-center justify-center shrink-0 disabled:opacity-70">
              {!shared.ready || busy ? <Loader2 className="w-6 h-6 animate-spin" /> : <ArrowRight className="w-6 h-6" />}
            </button>
          </div>
        )}
      </>)}
      {step === 'caption' && drafts && drafts.length > 0 && (
        <>
          <ChatAttachPreview
            drafts={drafts}
            roomName={names}
            accept={accept}
            onChange={(d) => {
              const ok = canSendVideo ? d : d.filter((x) => !isVideoFile(x.file));
              setDrafts(ok.length ? ok : null);
            }}
            // Back to "Send to…" (also when the last file was taken out).
            onCancel={() => setStep('pick')}
            onSend={send}
            sayTo
            canEdit={user.role === 'superadmin' || !!user.can_edit_chat_photos}
          />
          {error && (
            <p role="alert" className="fixed left-4 right-4 bottom-28 z-[90] px-4 py-2.5 rounded-2xl bg-slate-900 text-white text-sm text-center">{error}</p>
          )}
        </>
      )}
    </>
  );
};
