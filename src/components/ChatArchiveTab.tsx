/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> Chat Data -> Deleted messages (Superadmin only): copies of messages that were deleted for
// everyone, edited, disappeared or went with a deleted group (ChatArchive.ts). One chat or one person at a
// time, only with a written reason; every look and every opened file is in the activity log.

import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, Paperclip } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { confirmDialog } from '../lib/confirmDialog';
import { formatDate } from '../lib/formatDate';
import { openAttachment } from '../lib/openAttachment';
import { SearchSelect } from './Combobox';

interface Info {
  days: number;
  total: number;
  oldest: string | null;
  chats: { id: number; type: string; name: string; copies: number; group_deleted: boolean }[];
  people: { id: number; name: string; code: string | null; copies: number }[];
}
interface Copy {
  id: number;
  kind: string;
  chat: string;
  sender: string;
  sender_code: string | null;
  type: string;
  text: string;
  details: string;
  file: string | null;
  mimetype: string | null;
  has_file: boolean;
  sent_at: string;
  removed_at: string;
  removed_by: string | null;
}

const KIND: Record<string, { label: string; look: string }> = {
  deleted: { label: 'Deleted for everyone', look: 'bg-rose-50 text-rose-700' },
  edited: { label: 'Before an edit', look: 'bg-amber-50 text-amber-800' },
  disappeared: { label: 'Disappeared', look: 'bg-indigo-50 text-indigo-700' },
  group_deleted: { label: 'Group deleted', look: 'bg-slate-100 text-slate-700' }
};
const KEEP = ['0', '90', '180', '365', '730', '1095'];
const when = (v: string) => {
  const d = new Date(String(v).replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? String(v) : `${formatDate(v)}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
};
const daysAgo = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// What a poll or a location card held besides its words.
const extra = (c: Copy) => {
  if (c.type === 'poll') return c.details && `Options: ${c.details}`;
  if (c.type !== 'location') return '';
  try {
    const d = JSON.parse(c.details);
    return `${d.lat}, ${d.lng}`;
  } catch {
    return '';
  }
};
const copies = (n: number) => `${n} ${n === 1 ? 'copy' : 'copies'}`;

export const ChatArchiveTab: React.FC<{
  token: string;
  api: (path: string, method?: string, body?: unknown) => Promise<any>;
  say: (ok: boolean, text: string) => void;
  inputCls: string;
  btn: string;
}> = ({ token, api, say, inputCls, btn }) => {
  const [info, setInfo] = useState<Info | null>(null);
  const [by, setBy] = useState<'room' | 'person'>('room');
  const [room, setRoom] = useState('');
  const [person, setPerson] = useState('');
  const [from, setFrom] = useState(() => daysAgo(30));
  const [to, setTo] = useState(() => daysAgo(0));
  const [kind, setKind] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  // The search the list below answers: "Show more" and files use its reason.
  const [asked, setAsked] = useState<any>(null);
  const [rows, setRows] = useState<Copy[]>([]);
  const [total, setTotal] = useState(0);
  const [media, setMedia] = useState<{ id: number; url: string } | null>(null);

  const [keep, setKeep] = useState('365');
  const [keepReason, setKeepReason] = useState('');

  const load = useCallback(
    () =>
      api('/api/chat-data/archive')
        .then((d: Info) => {
          setInfo(d);
          setKeep(String(d.days));
        })
        .catch((e) => say(false, e.message)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [api]
  );
  useEffect(() => void load(), [load]);
  useEffect(() => () => { if (media) URL.revokeObjectURL(media.url); }, [media]);

  const show = async (more: boolean) => {
    const search = more ? asked : { roomId: by === 'room' ? Number(room) : undefined, userId: by === 'person' ? Number(person) : undefined, from, to, kind: kind || undefined, reason: reason.trim() };
    setBusy(true);
    try {
      const d = await api('/api/chat-data/archive/search', 'POST', { ...search, offset: more ? rows.length : 0 });
      setAsked(search);
      setRows((cur) => (more ? [...cur, ...d.rows] : d.rows));
      setTotal(d.total);
      if (!more) setMedia(null);
    } catch (e: any) {
      say(false, e.message);
    } finally {
      setBusy(false);
    }
  };

  const getFile = async (c: Copy) => {
    const res = await fetch(apiUrl(`/api/chat-data/archive/${c.id}/file`), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ reason: asked?.reason }) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not open the file.');
    return res.blob();
  };
  const openFile = async (c: Copy) => {
    if (!/^(audio|video)\//.test(c.mimetype || '')) return openAttachment(token, `archive-${c.id}`, c.file, { load: () => getFile(c), type: c.mimetype });
    try {
      setMedia({ id: c.id, url: URL.createObjectURL(await getFile(c)) });
    } catch (e: any) {
      say(false, e.message);
    }
  };

  const saveKeep = async () => {
    const days = Number(keep);
    setBusy(true);
    try {
      const { copies: n } = await api(`/api/chat-data/archive/preview?days=${days}`);
      const text = `${days ? `Keep copies of deleted messages for ${days} days?` : 'Stop keeping copies of deleted messages?'} ${n ? `${copies(n)} kept now would be erased. This cannot be undone.` : 'No copy is erased now.'}`;
      if (!(await confirmDialog(text, { tone: n ? 'danger' : undefined, confirmLabel: 'Save' }))) return;
      const r = await api('/api/chat-data/archive/policy', 'PUT', { days, reason: keepReason, confirmCopies: n });
      say(true, `Saved.${r.erased ? ` ${copies(r.erased)} erased.` : ''}`);
      setKeepReason('');
      await load();
    } catch (e: any) {
      say(false, e.message);
    } finally {
      setBusy(false);
    }
  };

  if (!info) return <div className="py-10 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-slate-400" /></div>;
  const label = 'block text-xs font-medium text-slate-600 mb-1';
  const oddKeep = !KEEP.includes(String(info.days));
  return (
    <div className="space-y-4" data-testid="chatdata-archive">
      <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
        <div className="text-sm text-slate-700">
          <b>{copies(info.total)}</b> kept{info.oldest ? `, the oldest from ${formatDate(info.oldest)}` : ''}.{' '}
          {info.days ? `Each is erased ${info.days} days after the message was deleted.` : 'New copies are not kept.'}
          <div className="text-xs text-slate-500 mt-0.5">People in the chat still see &quot;This message was deleted&quot;. &quot;My notes&quot; chats are never copied.</div>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => setBy('room')} aria-pressed={by === 'room'} className={`${btn} ${by === 'room' ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200'}`}>One chat</button>
          <button type="button" onClick={() => setBy('person')} aria-pressed={by === 'person'} className={`${btn} ${by === 'person' ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200'}`}>One person&apos;s messages</button>
        </div>
        {by === 'room' ? (
          <SearchSelect value={room} onChange={(e) => setRoom(e.target.value)} className={inputCls} aria-label="Chat">
            <option value="">— Select chat —</option>
            {info.chats.map((c) => <option key={c.id} value={String(c.id)}>{`${c.name} · ${c.type}${c.group_deleted ? ' (deleted)' : ''} · ${copies(c.copies)}`}</option>)}
          </SearchSelect>
        ) : (
          <SearchSelect value={person} onChange={(e) => setPerson(e.target.value)} className={inputCls} aria-label="Person">
            <option value="">— Select person —</option>
            {info.people.map((p) => <option key={p.id} value={String(p.id)}>{[p.name, p.code, copies(p.copies)].filter(Boolean).join(' · ')}</option>)}
          </SearchSelect>
        )}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          <div><label className={label} htmlFor="ca-from">Deleted from</label><input id="ca-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={inputCls} /></div>
          <div><label className={label} htmlFor="ca-to">To</label><input id="ca-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} className={inputCls} /></div>
          <div className="col-span-2 sm:col-span-1">
            <label className={label} htmlFor="ca-kind">What happened</label>
            <select id="ca-kind" value={kind} onChange={(e) => setKind(e.target.value)} className={inputCls}>
              <option value="">Everything</option>
              {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          </div>
        </div>
        <div>
          <label className={label} htmlFor="ca-reason">Why do you need to see this? (logged)</label>
          <textarea id="ca-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} className={inputCls} placeholder="e.g. Complaint 2026/14 from HR" />
        </div>
        <button type="button" onClick={() => void show(false)} disabled={busy || reason.trim().length < 10 || (by === 'room' ? !room : !person)} className={`${btn} bg-slate-900 text-white`} data-testid="archive-show">
          {busy && <Loader2 className="inline w-4 h-4 animate-spin mr-1" />}Show copies
        </button>
      </div>

      {asked && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4" data-testid="archive-list">
          <div className="text-sm font-semibold text-slate-800 mb-2">{total ? `${copies(total)} · this look is in the activity log` : 'No copies in these dates.'}</div>
          {rows.map((c) => (
            <div key={c.id} className="py-3 border-t border-slate-100 text-sm" data-testid="archive-row">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-semibold text-slate-900">{c.sender}</span>
                {c.sender_code && <span className="text-xs text-slate-500">{c.sender_code}</span>}
                <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${KIND[c.kind]?.look || ''}`}>{KIND[c.kind]?.label || c.kind}</span>
              </div>
              {c.text && <p className="mt-1 text-slate-800 whitespace-pre-wrap break-words">{c.text}</p>}
              {extra(c) && <p className="mt-1 text-xs text-slate-600 break-words">{extra(c)}</p>}
              {c.has_file ? (
                <button type="button" onClick={() => void openFile(c)} className="mt-1.5 inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 hover:underline max-w-full">
                  <Paperclip className="w-3.5 h-3.5 shrink-0" /> <span className="truncate">{c.file || (c.type === 'audio' ? 'Voice message' : 'File')}</span>
                </button>
              ) : c.file ? (
                <p className="mt-1 text-xs text-slate-500">With the file {c.file} (still on the message unless it was deleted later).</p>
              ) : null}
              {media?.id === c.id && (/^video\//.test(c.mimetype || '') ? <video src={media.url} controls autoPlay className="mt-2 max-h-80 max-w-full rounded-xl" /> : <audio src={media.url} controls autoPlay className="mt-2 w-full max-w-md" />)}
              <p className="mt-1 text-xs text-slate-500">
                {c.chat} · sent {when(c.sent_at)} · {c.kind === 'edited' ? 'edited' : 'removed'} {when(c.removed_at)}{c.removed_by ? ` by ${c.removed_by}` : ' by the timer'}
              </p>
            </div>
          ))}
          {rows.length < total && <button type="button" disabled={busy} onClick={() => void show(true)} className={`${btn} bg-white border border-slate-200 mt-2`}>Show more ({total - rows.length})</button>}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
        <div className="text-sm font-semibold text-slate-800">How long copies are kept</div>
        <select value={keep} onChange={(e) => setKeep(e.target.value)} className={inputCls} aria-label="Keep copies for">
          <option value="90">90 days</option><option value="180">180 days</option><option value="365">1 year</option><option value="730">2 years</option><option value="1095">3 years</option>
          {oddKeep && <option value={String(info.days)}>{info.days} days</option>}
          <option value="0">Keep no copies</option>
        </select>
        <p className="text-xs text-slate-500">A copy never outlives the Retention period of messages, if one is set. Chats on a legal hold keep theirs.</p>
        <input value={keepReason} onChange={(e) => setKeepReason(e.target.value)} maxLength={500} className={inputCls} aria-label="Reason for this decision" placeholder="Reason for this decision (logged)" />
        <button type="button" onClick={() => void saveKeep()} disabled={busy || keep === String(info.days) || keepReason.trim().length < 10} className={`${btn} bg-slate-900 text-white`} data-testid="archive-keep-save">Save</button>
      </div>
    </div>
  );
};

export default ChatArchiveTab;
