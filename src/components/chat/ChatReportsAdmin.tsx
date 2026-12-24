/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> MIS -> Chat Reports (module "chat_reports"): messages people reported to HR from Chat. The queue (Open /
// Resolved / Dismissed), and one report opened shows the message as it was reported plus up to 5 messages on each side.
// Closing, dismissing or reopening needs the explicit layer "report_resolve". Every open is written to the chat audit log.
// Handled reports are erased a year after they were handled. A second tab, Stickers, is ChatStickersAdmin.tsx (its own layer).

import React, { useCallback, useEffect, useState } from 'react';
import { Flag, Loader2, RefreshCw, CheckCircle2, XCircle, RotateCcw } from 'lucide-react';
import { apiUrl } from '../../lib/api';
import { formatDate } from '../../lib/formatDate';
import { ChatStickersAdmin } from './ChatStickersAdmin';
import { MailPopup as Popup, inputCls, primaryBtn, ghostBtn } from '../mail/MailPopup';

type Row = {
  id: number;
  category: string;
  note: string | null;
  status: 'open' | 'resolved' | 'dismissed';
  created_at: string;
  handled_at: string | null;
  handle_note: string | null;
  snap_type: string | null;
  snap_content: string | null;
  snap_filename: string | null;
  room_title: string | null;
  room_type: string | null;
  reporter_name: string | null;
  reported_name: string | null;
  handled_by_name: string | null;
};
type Ctx = { id: number; sender_id: number; sender_name: string | null; message_type: string; content: string | null; attachment_filename: string | null; created_at: string; deleted?: boolean; side: 'before' | 'after' };
const CATEGORY: Record<string, string> = { harassment: 'Harassment or abuse', inappropriate: 'Inappropriate content', confidential: 'Confidential information', spam: 'Spam', other: 'Something else' };
const STATUS_CLS = { open: 'bg-amber-50 text-amber-700', resolved: 'bg-emerald-50 text-emerald-700', dismissed: 'bg-slate-100 text-slate-600' } as const;
const when = (s: string) => `${formatDate(s)} ${new Date(s.replace(' ', 'T')).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
const shown = (m: { snap_type?: string | null; message_type?: string; snap_content?: string | null; content?: string | null; snap_filename?: string | null; attachment_filename?: string | null }) => {
  const type = m.snap_type || m.message_type;
  const text = m.snap_content ?? m.content;
  const file = m.snap_filename ?? m.attachment_filename;
  return text || (type === 'image' ? '📷 Photo' : type === 'video' ? '🎥 Video' : type === 'audio' ? '🎤 Voice message' : file ? `📎 ${file}` : `[${type || 'message'}]`);
};

// The page's two tabs, each only for an account that has its permission.
export const ChatReportsAdmin: React.FC<{ token: string }> = ({ token }) => {
  const [may, setMay] = useState<{ reports: boolean; stickers: boolean } | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'reports' | 'stickers'>('reports');
  useEffect(() => {
    fetch(apiUrl('/api/chat-reports/access'), { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => ({ ok: r.ok, d: await r.json().catch(() => ({})) }))
      .then(({ ok, d }) => (ok ? setMay(d) : setError(d.error || 'Could not open this page.')))
      .catch(() => setError('Could not open this page. Check the connection.'));
  }, [token]);
  if (error) return <div className="text-sm px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>;
  if (!may) return <div className="py-10 text-center text-slate-400"><Loader2 className="w-5 h-5 animate-spin inline" /></div>;
  const shown = may.reports && may.stickers ? tab : may.stickers ? 'stickers' : 'reports';
  return (
    <div className="space-y-4">
      {may.reports && may.stickers && (
        <div className="flex gap-1.5" role="tablist" aria-label="Chat Reports">
          {(['reports', 'stickers'] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={shown === k} data-testid={`chat-admin-${k}`} onClick={() => setTab(k)} className={`px-3.5 py-1.5 rounded-full text-sm border ${shown === k ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-200'}`}>
              {k === 'reports' ? 'Reports' : 'Stickers'}
            </button>
          ))}
        </div>
      )}
      {shown === 'stickers' ? <ChatStickersAdmin token={token} /> : <ReportQueue token={token} />}
    </div>
  );
};

const ReportQueue: React.FC<{ token: string }> = ({ token }) => {
  const [status, setStatus] = useState<'open' | 'resolved' | 'dismissed'>('open');
  const [rows, setRows] = useState<Row[]>([]);
  const [counts, setCounts] = useState({ open: 0, resolved: 0, dismissed: 0 });
  const [canResolve, setCanResolve] = useState(false);
  const [retention, setRetention] = useState(365);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(apiUrl(`/api/chat-reports?status=${status}`), { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not load reports');
      setRows(data.rows || []);
      setCounts(data.counts || { open: 0, resolved: 0, dismissed: 0 });
      setCanResolve(!!data.can_resolve);
      setRetention(Number(data.retention_days) || 365);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [status, token]);
  useEffect(() => void load(), [load]);

  return (
    <div className="space-y-4" data-testid="chat-reports-admin">
      <div className="flex items-center gap-3 flex-wrap">
        <h2 className="text-lg font-semibold text-slate-900 flex items-center gap-2"><Flag className="w-5 h-5 text-rose-600" /> Chat Reports</h2>
        <div className="flex gap-1 ml-auto">
          {(['open', 'resolved', 'dismissed'] as const).map((s) => (
            <button key={s} type="button" data-testid={`reports-tab-${s}`} onClick={() => setStatus(s)} className={`px-3 py-1.5 rounded-full text-sm border ${status === s ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-200'}`}>
              {s[0].toUpperCase() + s.slice(1)} · {counts[s]}
            </button>
          ))}
          <button type="button" onClick={() => void load()} className="p-2 rounded-full border border-slate-200 bg-white" aria-label="Refresh"><RefreshCw className="w-4 h-4" /></button>
        </div>
      </div>
      <p className="text-xs text-slate-500">Opening a report is written to the chat audit log. Handled reports are erased {retention} days after they were handled.</p>
      {error && <div className="text-sm px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
      {loading ? (
        <div className="py-10 text-center text-slate-400"><Loader2 className="w-5 h-5 animate-spin inline" /></div>
      ) : rows.length === 0 ? (
        <div className="py-10 text-center text-sm text-slate-400" data-testid="reports-empty">No {status} reports.</div>
      ) : (
        <div className="space-y-2">
          {rows.map((r) => (
            <button key={r.id} type="button" data-testid="report-row" onClick={() => setOpenId(r.id)} className="w-full text-left bg-white border border-slate-200 rounded-2xl px-4 py-3 hover:bg-slate-50">
              <div className="flex items-center gap-2 text-xs text-slate-500 flex-wrap">
                <span className={`px-2 py-0.5 rounded-full font-semibold ${STATUS_CLS[r.status]}`}>{r.status}</span>
                <span className="font-semibold text-slate-700">{CATEGORY[r.category] || r.category}</span>
                <span>· {r.room_title || 'chat'}</span>
                <span className="ml-auto">{when(r.created_at)}</span>
              </div>
              <div className="mt-1 text-sm text-slate-900 line-clamp-2"><span className="font-semibold">{r.reported_name || 'Unknown'}:</span> {shown(r)}</div>
              <div className="text-[11px] text-slate-500 mt-0.5">Reported by {r.reporter_name || 'Unknown'}</div>
            </button>
          ))}
        </div>
      )}
      {openId !== null && <ReportDetail token={token} id={openId} onClose={() => setOpenId(null)} onChanged={() => void load()} />}
    </div>
  );
};

const ReportDetail: React.FC<{ token: string; id: number; onClose: () => void; onChanged: () => void }> = ({ token, id, onClose, onChanged }) => {
  const [data, setData] = useState<{ report: Row & { message_id: number | null; snap_sent_at: string | null }; context: Ctx[]; can_resolve: boolean } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    fetch(apiUrl(`/api/chat-reports/${id}`), { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => ({ ok: r.ok, j: await r.json().catch(() => ({})) }))
      .then(({ ok, j }) => (ok ? setData(j) : setError(j.error || 'Could not open the report')))
      .catch(() => setError('Could not open the report'));
  }, [id, token]);
  const set = async (status: 'resolved' | 'dismissed' | 'open') => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(apiUrl(`/api/chat-reports/${id}/status`), { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ status, note }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'Could not save');
      onChanged();
      onClose();
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };
  const r = data?.report;
  return (
    <Popup
      title="Reported message"
      icon={<Flag className="w-4 h-4" />}
      size="lg"
      onClose={busy ? () => {} : onClose}
      footer={
        data?.can_resolve && r ? (
          r.status === 'open' ? (
            <>
              <button type="button" className={ghostBtn} onClick={() => void set('dismissed')} disabled={busy} data-testid="report-dismiss"><XCircle className="w-4 h-4" /> Dismiss</button>
              <button type="button" className={primaryBtn} onClick={() => void set('resolved')} disabled={busy} data-testid="report-resolve"><CheckCircle2 className="w-4 h-4" /> Mark resolved</button>
            </>
          ) : (
            <button type="button" className={ghostBtn} onClick={() => void set('open')} disabled={busy} data-testid="report-reopen"><RotateCcw className="w-4 h-4" /> Reopen</button>
          )
        ) : (
          <button type="button" className={ghostBtn} onClick={onClose}>Close</button>
        )
      }
    >
      {!r ? (
        <div className="py-8 text-center">{error ? <span className="text-sm text-rose-700">{error}</span> : <Loader2 className="w-5 h-5 animate-spin inline text-slate-400" />}</div>
      ) : (
        <div className="space-y-3 text-left">
          <div className="flex items-center gap-2 text-xs flex-wrap">
            <span className={`px-2 py-0.5 rounded-full font-semibold ${STATUS_CLS[r.status]}`}>{r.status}</span>
            <span className="font-semibold text-slate-700">{CATEGORY[r.category] || r.category}</span>
            <span className="text-slate-500">in {r.room_title || 'a chat'} · reported by {r.reporter_name || 'Unknown'} · {when(r.created_at)}</span>
          </div>
          {r.note && <div className="text-sm bg-amber-50 text-amber-900 rounded-xl px-3 py-2"><span className="font-semibold">Reporter's note:</span> {r.note}</div>}
          <div className="liquid-glass-inset rounded-[20px] p-3 space-y-1.5 max-h-[50vh] overflow-y-auto" data-testid="report-context">
            {data!.context.filter((m) => m.side === 'before').map((m) => (
              <div key={m.id} className="text-xs text-slate-600"><span className="font-semibold">{m.sender_name || 'Unknown'}:</span> {m.deleted ? <i>deleted</i> : shown(m)}</div>
            ))}
            <div className="text-sm bg-rose-50 border border-rose-200 rounded-xl px-3 py-2" data-testid="report-reported">
              <div className="text-[11px] text-rose-700 font-semibold">{r.reported_name || 'Unknown'} · {r.snap_sent_at ? when(r.snap_sent_at) : ''}</div>
              <div className="text-slate-900 whitespace-pre-wrap break-words">{shown(r)}</div>
            </div>
            {data!.context.filter((m) => m.side === 'after').map((m) => (
              <div key={m.id} className="text-xs text-slate-600"><span className="font-semibold">{m.sender_name || 'Unknown'}:</span> {m.deleted ? <i>deleted</i> : shown(m)}</div>
            ))}
          </div>
          {r.status !== 'open' && (
            <div className="text-xs text-slate-600">Handled by <b>{r.handled_by_name || 'Unknown'}</b>{r.handled_at ? ` · ${when(r.handled_at)}` : ''}{r.handle_note ? ` — ${r.handle_note}` : ''}</div>
          )}
          {data!.can_resolve && r.status === 'open' && (
            <label className="block text-xs font-semibold text-slate-600">
              What was done? (required to resolve or dismiss; kept with the report)
              <textarea data-testid="report-handle-note" className={`${inputCls} mt-1 min-h-[64px]`} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
          )}
          {!data!.can_resolve && <p className="text-[11px] text-slate-500">You can read reports; resolving needs the "Resolve / dismiss / reopen reports" permission.</p>}
          {error && <div className="text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
        </div>
      )}
    </Popup>
  );
};
