/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> Chat Data (Superadmin only). The company's powers over Chat records — see
// docs/plans/chat-data-policy.md. It finds a chat by name or member, never by reading it, and
// does five things, each with a written reason that is logged:
//   Policy   how long messages are kept (default: for ever). Choosing a period shows how many messages
//            it would erase and asks to confirm that number; "Run now" erases at once.
//   Holds    freeze a chat (nothing in it can be deleted or changed for everyone, nothing expires).
//   Export   one chat's messages, or one person's, for a date range, as CSV or JSON.
//   Deleted  copies of deleted / edited messages for one chat or person (ChatArchiveTab.tsx) — the only
//            place here that shows message text.
//   Log      who did what, when, why.
import React, { useCallback, useEffect, useState } from 'react';
import { Archive, ArchiveRestore, Download, Gavel, Loader2, ScrollText, Search, ShieldAlert } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { confirmDialog } from '../lib/confirmDialog';
import { formatDate } from '../lib/formatDate';
import { ChatArchiveTab } from './ChatArchiveTab';
import { SearchSelect } from './Combobox';

type Tab = 'policy' | 'holds' | 'export' | 'archive' | 'log';
interface Room { id: number; type: string; title: string | null; members: string; messages: number; held: boolean }
const inputCls = 'w-full text-sm px-3 py-2 bg-white border border-slate-200 rounded-[12px] focus:ring-2 focus:ring-sky-200 focus:outline-none';
const btn = 'px-4 py-2 rounded-[12px] text-sm font-semibold disabled:opacity-60';
const roomName = (r: Room) => (r.type === 'direct' ? r.members : r.title || 'Group');

export const ChatDataPanel: React.FC<{ token: string }> = ({ token }) => {
  const [tab, setTab] = useState<Tab>('policy');
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  const api = useCallback(async (path: string, method = 'GET', body?: unknown) => {
    const res = await fetch(apiUrl(path), { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(d.error || 'Something went wrong'), { data: d });
    return d;
  }, [token]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const say = (ok: boolean, text: string) => setMsg({ ok, text });

  // ---- policy ----
  const [policy, setPolicy] = useState<any>(null);
  const [choice, setChoice] = useState('');
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<{ messages: number; rooms: number; files: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const loadPolicy = useCallback(() => api('/api/chat-data/policy').then((p) => { setPolicy(p); setChoice(p.retentionDays ? String(p.retentionDays) : ''); }).catch((e) => say(false, e.message)), [api]);
  useEffect(() => void loadPolicy(), [loadPolicy]);
  useEffect(() => {
    setPreview(null);
    const d = Number(choice);
    if (!choice || !Number.isInteger(d) || d < 30 || d > 3650) return;
    let off = false;
    api(`/api/chat-data/retention-preview?days=${d}`).then((p) => !off && setPreview(p)).catch(() => {});
    return () => { off = true; };
  }, [choice, api]);
  const savePolicy = async () => {
    const days = choice ? Number(choice) : null;
    const text = days === null
      ? 'Keep chat messages for ever (no automatic erasing)?'
      : `Erase every chat message older than ${days} days, now and every day from now on? ${preview ? `${preview.messages} message(s) in ${preview.rooms} chat(s) (${preview.files} file(s)) would be erased` : ''}. Chats under a legal hold are never touched. This cannot be undone.`;
    if (!(await confirmDialog(text, { tone: days === null ? undefined : 'danger', confirmLabel: 'Save policy' }))) return;
    setBusy(true);
    try {
      await api('/api/chat-data/policy', 'PUT', { retentionDays: days, reason, confirmMessages: preview?.messages ?? 0 });
      say(true, days === null ? 'Messages are kept for ever.' : `Saved: messages older than ${days} days are erased by the daily job.`);
      setReason('');
      await loadPolicy();
    } catch (e: any) {
      say(false, e.message);
      if (e.data?.wouldErase) setPreview(e.data.wouldErase);
    } finally { setBusy(false); }
  };
  const runNow = async () => {
    if (!(await confirmDialog(`Erase the messages older than ${policy?.retentionDays} days right now? ${policy?.wouldErase?.messages ?? 0} message(s). This cannot be undone.`, { tone: 'danger', confirmLabel: 'Erase now' }))) return;
    setBusy(true);
    try { const r = await api('/api/chat-data/retention-run', 'POST'); say(true, `Erased ${r.messages} message(s) in ${r.rooms} chat(s).`); await loadPolicy(); } catch (e: any) { say(false, e.message); } finally { setBusy(false); }
  };

  // ---- finding a chat ----
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Room[]>([]);
  const search = useCallback(async () => { try { setFound(await api(`/api/chat-data/rooms?q=${encodeURIComponent(q.trim())}`)); } catch (e: any) { say(false, e.message); } }, [api, q]);
  useEffect(() => { if (tab === 'holds' || tab === 'export') void search(); /* eslint-disable-next-line */ }, [tab]);

  // ---- holds ----
  const [holds, setHolds] = useState<any[]>([]);
  const [holdReason, setHoldReason] = useState('');
  const loadHolds = useCallback(() => api('/api/chat-data/holds').then(setHolds).catch((e) => say(false, e.message)), [api]);
  useEffect(() => { if (tab === 'holds') void loadHolds(); }, [tab, loadHolds]);
  const place = async (r: Room) => {
    if (!(await confirmDialog(`Freeze "${roomName(r)}"? Nothing in it can be deleted, changed for everyone or expire until the hold is lifted.`, { confirmLabel: 'Place hold' }))) return;
    try { await api('/api/chat-data/holds', 'POST', { roomId: r.id, reason: holdReason }); say(true, 'The chat is on hold.'); setHoldReason(''); await loadHolds(); await search(); } catch (e: any) { say(false, e.message); }
  };
  const lift = async (roomId: number, title: string) => {
    if (holdReason.trim().length < 10) return say(false, 'Write the reason for lifting the hold in the box above first (at least 10 letters).');
    if (!(await confirmDialog(`Lift the hold on "${title}"? It then follows the normal rules again (and the retention period, if one is set).`, { tone: 'danger', confirmLabel: 'Lift hold' }))) return;
    try { await api(`/api/chat-data/holds/${roomId}`, 'DELETE', { reason: holdReason }); say(true, 'The hold is lifted.'); setHoldReason(''); await loadHolds(); await search(); } catch (e: any) { say(false, e.message); }
  };

  // ---- export ----
  const [by, setBy] = useState<'room' | 'person'>('room');
  const [exRoom, setExRoom] = useState('');
  const [exUser, setExUser] = useState('');
  const [people, setPeople] = useState<{ id: number; name: string; employee_code?: string | null; designation?: string | null; department?: string | null }[]>([]);
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [exReason, setExReason] = useState('');
  const [format, setFormat] = useState<'csv' | 'json'>('csv');
  useEffect(() => { if (tab === 'export' && !people.length) api('/api/chat/directory').then(setPeople).catch(() => {}); }, [tab, people.length, api]);
  const doExport = async () => {
    setBusy(true);
    try {
      const res = await fetch(apiUrl('/api/chat-data/export'), { method: 'POST', headers: H, body: JSON.stringify({ roomId: by === 'room' ? Number(exRoom) : undefined, userId: by === 'person' ? Number(exUser) : undefined, from, to, reason: exReason, format }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not export');
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `chat-export-${today}.${format}`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      say(true, 'Exported. This export is in the activity log.');
      setExReason('');
    } catch (e: any) { say(false, e.message); } finally { setBusy(false); }
  };

  // ---- log ----
  const [log, setLog] = useState<any[]>([]);
  useEffect(() => { if (tab === 'log') api('/api/chat-data/audit').then(setLog).catch((e) => say(false, e.message)); }, [tab, api]);

  const tabBtn = (k: Tab, label: string, icon: React.ReactNode) => (
    <button type="button" onClick={() => { setTab(k); setMsg(null); }} data-testid={`chatdata-tab-${k}`} className={`px-3 py-2 rounded-xl text-sm font-semibold inline-flex items-center gap-1.5 ${tab === k ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-700'}`}>{icon} {label}</button>
  );
  const roomPick = (
    <div className="space-y-2">
      <div className="flex gap-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void search()} placeholder="Chat or member name" aria-label="Search chats" className={inputCls} />
        <button type="button" onClick={() => void search()} className={`${btn} bg-white border border-slate-200 inline-flex items-center gap-1`}><Search className="w-4 h-4" /> Search</button>
      </div>
    </div>
  );

  return (
    <div className="space-y-4" data-testid="chat-data-panel">
      <div>
        <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2"><ShieldAlert className="w-5 h-5" /> Chat Data</h2>
        <p className="text-xs text-slate-500">Retention, legal holds, exports and deleted messages for Chat records. Message text is shown only under Deleted messages; every action needs a reason and is logged. Background: docs/plans/chat-data-policy.md.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {tabBtn('policy', 'Retention', <Archive className="w-4 h-4" />)}
        {tabBtn('holds', 'Legal holds', <Gavel className="w-4 h-4" />)}
        {tabBtn('export', 'Export', <Download className="w-4 h-4" />)}
        {tabBtn('archive', 'Deleted messages', <ArchiveRestore className="w-4 h-4" />)}
        {tabBtn('log', 'Activity log', <ScrollText className="w-4 h-4" />)}
      </div>
      {msg && <div className={`text-sm px-3 py-2 rounded-xl ${msg.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-700'}`} role={msg.ok ? 'status' : 'alert'} data-testid="chatdata-msg">{msg.text}</div>}

      {tab === 'policy' && policy && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3" data-testid="chatdata-policy">
          <div className="text-sm text-slate-700">
            Now: <b data-testid="chatdata-current">{policy.retentionDays ? `erase messages older than ${policy.retentionDays} days` : 'keep messages for ever'}</b>
            {policy.updatedBy ? <span className="text-slate-500"> · set by {policy.updatedBy}, {formatDate(policy.updatedAt)}</span> : null}
            <div className="text-xs text-slate-500">{policy.totalMessages} messages stored{policy.oldest ? `, the oldest from ${formatDate(policy.oldest)}` : ''}.</div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1" htmlFor="cd-keep">Keep messages for</label>
            <select id="cd-keep" value={['', '365', '730', '1095', '1825', '2555'].includes(choice) ? choice : 'custom'} onChange={(e) => setChoice(e.target.value === 'custom' ? '100' : e.target.value)} className={inputCls}>
              <option value="">For ever (no automatic erasing)</option>
              <option value="365">1 year</option><option value="730">2 years</option><option value="1095">3 years</option><option value="1825">5 years</option><option value="2555">7 years</option>
              <option value="custom">A number of days…</option>
            </select>
            {!['', '365', '730', '1095', '1825', '2555'].includes(choice) && <input type="number" min={30} max={3650} value={choice} onChange={(e) => setChoice(e.target.value)} className={`${inputCls} mt-2`} aria-label="Days" />}
          </div>
          {choice && preview && (
            <div className="text-sm px-3 py-2 rounded-xl bg-amber-50 text-amber-900" data-testid="chatdata-preview">
              Would erase <b>{preview.messages}</b> message(s) in {preview.rooms} chat(s) ({preview.files} file(s)) as soon as it is saved. Chats on hold are not touched. This cannot be undone.
            </div>
          )}
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1" htmlFor="cd-reason">Reason for this decision (logged)</label>
            <textarea id="cd-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls} placeholder="e.g. HR policy 2026-12, approved by management" />
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void savePolicy()} disabled={busy || reason.trim().length < 10 || (!!choice && !preview)} className={`${btn} bg-slate-900 text-white`} data-testid="chatdata-save">{busy && <Loader2 className="inline w-4 h-4 animate-spin mr-1" />}Save</button>
            {policy.retentionDays && <button type="button" onClick={() => void runNow()} disabled={busy} className={`${btn} bg-white border border-rose-200 text-rose-700`} data-testid="chatdata-run">Erase now…</button>}
          </div>
        </div>
      )}

      {tab === 'holds' && (
        <div className="space-y-4" data-testid="chatdata-holds">
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
            <div className="text-sm font-semibold text-slate-800">Place a hold</div>
            {roomPick}
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1" htmlFor="cd-hold-reason">Reason (logged — also needed to lift a hold)</label>
              <input id="cd-hold-reason" value={holdReason} onChange={(e) => setHoldReason(e.target.value)} className={inputCls} placeholder="e.g. Disciplinary case 2026-14, counsel asked to preserve" />
            </div>
            <div className="divide-y divide-slate-100 border border-slate-100 rounded-xl">
              {found.map((r) => (
                <div key={r.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm" data-testid="chatdata-room">
                  <div className="min-w-0"><div className="font-medium text-slate-800 truncate">{roomName(r)}</div><div className="text-xs text-slate-500 truncate">{r.type} · {r.messages} messages · {r.members}</div></div>
                  {r.held ? <span className="text-xs font-semibold text-rose-700">On hold</span> : <button type="button" disabled={holdReason.trim().length < 10} onClick={() => void place(r)} className={`${btn} bg-slate-900 text-white !py-1`} data-testid="chatdata-place">Place hold</button>}
                </div>
              ))}
              {!found.length && <div className="px-3 py-2 text-sm text-slate-400">No chats found.</div>}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-2xl p-4">
            <div className="text-sm font-semibold text-slate-800 mb-2">On hold now ({holds.length})</div>
            {!holds.length && <div className="text-sm text-slate-400">No chat is on hold.</div>}
            {holds.map((h) => (
              <div key={h.roomId} className="flex items-start justify-between gap-2 py-2 border-t border-slate-100 first:border-0 text-sm" data-testid="chatdata-hold">
                <div className="min-w-0"><div className="font-medium text-slate-800 truncate">{h.type === 'direct' ? h.members : h.title}</div><div className="text-xs text-slate-500">{h.reason} · by {h.placedBy || '—'}, {formatDate(h.placedAt)}</div></div>
                <button type="button" onClick={() => void lift(h.roomId, h.type === 'direct' ? h.members : h.title)} className={`${btn} bg-white border border-slate-200 !py-1`} data-testid="chatdata-lift">Lift hold</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'export' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3" data-testid="chatdata-export">
          <div className="flex gap-2">
            <button type="button" onClick={() => setBy('room')} className={`${btn} ${by === 'room' ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200'}`}>One chat</button>
            <button type="button" onClick={() => setBy('person')} className={`${btn} ${by === 'person' ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200'}`}>One person's messages</button>
          </div>
          {by === 'room' ? (
            <>
              {roomPick}
              <SearchSelect value={exRoom} onChange={(e) => setExRoom(e.target.value)} className={inputCls} aria-label="Chat to export">
                <option value="">— Select chat —</option>
                {found.map((r) => <option key={r.id} value={String(r.id)}>{`${roomName(r)} · ${r.type} · ${r.messages} messages`}</option>)}
              </SearchSelect>
            </>
          ) : (
            <SearchSelect value={exUser} onChange={(e) => setExUser(e.target.value)} className={inputCls} aria-label="Person">
              <option value="">— Select person —</option>
              {people.map((p) => <option key={p.id} value={String(p.id)}>{[p.name, p.employee_code, p.designation, p.department].filter(Boolean).join(' · ')}</option>)}
            </SearchSelect>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div><label className="block text-xs font-medium text-slate-600 mb-1" htmlFor="cd-from">From</label><input id="cd-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={inputCls} /></div>
            <div><label className="block text-xs font-medium text-slate-600 mb-1" htmlFor="cd-to">To</label><input id="cd-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} className={inputCls} /></div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1" htmlFor="cd-ex-reason">Why is this needed? (logged with the export)</label>
            <textarea id="cd-ex-reason" rows={2} value={exReason} onChange={(e) => setExReason(e.target.value)} className={inputCls} placeholder="e.g. Legal request ref. 2026/31 from counsel" />
          </div>
          <div className="flex items-center gap-3">
            <select value={format} onChange={(e) => setFormat(e.target.value as 'csv' | 'json')} className={`${inputCls} !w-auto`} aria-label="Format"><option value="csv">CSV (Excel)</option><option value="json">JSON</option></select>
            <button type="button" onClick={() => void doExport()} disabled={busy || exReason.trim().length < 10 || (by === 'room' ? !exRoom : !exUser)} className={`${btn} bg-slate-900 text-white`} data-testid="chatdata-export-go">{busy && <Loader2 className="inline w-4 h-4 animate-spin mr-1" />}Export</button>
          </div>
          <p className="text-xs text-slate-500">Attachments are listed by name, not included. Handle the file as confidential; the export is recorded in the activity log.</p>
        </div>
      )}

      {tab === 'archive' && <ChatArchiveTab token={token} api={api} say={say} inputCls={inputCls} btn={btn} />}

      {tab === 'log' && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-x-auto" data-testid="chatdata-log">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-slate-500 border-b"><th className="px-3 py-2">When</th><th className="px-3 py-2">Who</th><th className="px-3 py-2">What</th><th className="px-3 py-2">Details</th></tr></thead>
            <tbody>
              {log.map((a) => (
                <tr key={a.id} className="border-b border-slate-100 align-top" data-testid="chatdata-log-row">
                  <td className="px-3 py-2 whitespace-nowrap text-slate-600">{formatDate(a.at)}</td>
                  <td className="px-3 py-2">{a.actor}</td>
                  <td className="px-3 py-2 font-medium">{a.action.replace(/_/g, ' ')}</td>
                  <td className="px-3 py-2 text-xs text-slate-600 break-words">{a.detail ? Object.entries(a.detail).map(([k, v]) => `${k}: ${String(v)}`).join(' · ') : ''}</td>
                </tr>
              ))}
              {!log.length && <tr><td colSpan={4} className="px-3 py-6 text-center text-slate-400">Nothing yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
