import { useEffect, useMemo, useState } from 'react';
import { X, Bell, Pin, CheckCircle2, AlertTriangle } from 'lucide-react';
import { apiUrl } from '../../lib/api';
import { ActiveNotice } from '../../types';
import { noticeText, noticeWhen } from '../notice/NoticeParts';
import { NoticeDetail } from '../notice/NoticeDetail';

// Chat -> Notices (Module Access -> Chat: Notices). The company notices meant for this person, listed where they already are.
// Nothing is copied into a chat and no extra notification is sent: this reads the Notice Board's own list (GET /api/notices/board),
// and opening / "I have read this" are the Notice Board's own calls, so the read counts stay in the Notices module.
export const unreadNotices = (list: ActiveNotice[]) => list.filter((n) => !n.opened_at && !n.ended).length;

export function useChatNotices(token: string, enabled: boolean) {
  const [notices, setNotices] = useState<ActiveNotice[]>([]);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const reload = () => {
    if (!enabled) return;
    fetch(apiUrl('/api/notices/board'), { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => {
        const d = await r.json().catch(() => null);
        if (!r.ok) throw new Error(d?.error || 'Could not load notices');
        setNotices(Array.isArray(d) ? d : []);
        setError('');
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoaded(true));
  };
  useEffect(reload, [token, enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  return { notices, setNotices, error, loaded, reload };
}

export function NoticesPopup({ token, notices, setNotices, error, loaded, onClose }: { token: string; notices: ActiveNotice[]; setNotices: React.Dispatch<React.SetStateAction<ActiveNotice[]>>; error: string; loaded: boolean; onClose: () => void }) {
  const [openId, setOpenId] = useState<number | null>(null);
  const [acking, setAcking] = useState<number | null>(null);
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const current = notices.find((n) => n.id === openId) || null;
  const shown = useMemo(() => (filter === 'unread' ? notices.filter((n) => !n.opened_at && !n.ended) : notices), [notices, filter]);
  const open = (n: ActiveNotice) => {
    setOpenId(n.id);
    if (!n.opened_at) {
      setNotices((prev) => prev.map((x) => (x.id === n.id ? { ...x, opened_at: new Date().toISOString() } : x)));
      fetch(apiUrl(`/api/notices/${n.id}/seen`), { method: 'POST', headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
    }
  };
  const acknowledge = async (id: number) => {
    setAcking(id);
    try {
      const r = await fetch(apiUrl(`/api/notices/${id}/ack`), { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      if (r.ok) {
        const now = new Date().toISOString();
        setNotices((prev) => prev.map((n) => (n.id === id ? { ...n, acknowledged_at: now, opened_at: n.opened_at || now } : n)));
      }
    } finally {
      setAcking(null);
    }
  };
  const unread = unreadNotices(notices);
  return (
    <div data-kb-self="" className="fixed inset-0 z-[90] liquid-glass-backdrop flex items-end md:items-center justify-center p-2 md:p-4" onClick={onClose}>
      <div data-testid="chat-notices" className="liquid-glass liquid-glass-in rounded-[32px] w-full md:w-[26rem] flex flex-col overflow-hidden" style={{ height: 'min(100%, 80dvh, 620px)', maxHeight: '100%' }} onClick={(e) => e.stopPropagation()}>
        <div className="px-5 pt-4 pb-2 flex items-center justify-between shrink-0">
          <h3 className="font-bold text-slate-900 flex items-center gap-2"><Bell className="w-4 h-4" /> Notices</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="liquid-glass-chip w-8 h-8 rounded-full flex items-center justify-center text-slate-600"><X className="w-4 h-4" /></button>
        </div>
        <div className="px-4 pb-2 flex gap-2 shrink-0">
          {(['all', 'unread'] as const).map((f) => (
            <button key={f} type="button" data-testid={`notices-filter-${f}`} onClick={() => setFilter(f)} className={`px-3 py-1 rounded-full text-xs font-semibold ${filter === f ? 'liquid-glass-button' : 'liquid-glass-chip text-slate-600'}`}>
              {f === 'all' ? `All (${notices.length})` : `Unread (${unread})`}
            </button>
          ))}
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-3 space-y-1.5">
          {error && <div className="text-sm text-rose-600 px-2">{error}</div>}
          {!loaded && !error && <div className="text-sm text-slate-500 px-2">Loading…</div>}
          {loaded && !error && shown.length === 0 && (
            <div className="py-10 text-center text-sm text-slate-500"><Bell className="w-8 h-8 mx-auto mb-2 text-slate-300" />{filter === 'unread' ? 'No unread notices.' : 'No notices for you right now.'}</div>
          )}
          {shown.map((n) => (
            <button key={n.id} type="button" data-testid="notice-row" onClick={() => open(n)} className="liquid-glass-inset w-full text-left rounded-2xl px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                {!n.opened_at && !n.ended && <span className="w-1.5 h-1.5 rounded-full bg-[color:var(--g-accent,#7F00FF)] shrink-0" data-testid="notice-new" />}
                {n.pinned && <Pin className="w-3 h-3 shrink-0" />}
                {n.priority === 'urgent' && <AlertTriangle className="w-3 h-3 text-rose-500 shrink-0" />}
                <span className="truncate">{n.from_name || 'HR'}</span>
                <span className="shrink-0">· {noticeWhen(n.created_at)}</span>
                {n.require_ack && (n.acknowledged_at ? <span className="ml-auto flex items-center gap-0.5 text-emerald-600 shrink-0"><CheckCircle2 className="w-3 h-3" /> Read</span> : <span className="ml-auto text-amber-600 font-semibold shrink-0">Needs your OK</span>)}
              </div>
              <div className={`text-sm mt-0.5 ${n.opened_at || n.ended ? 'text-slate-700' : 'font-semibold text-slate-900'}`}>{n.title}</div>
              <div className="text-xs text-slate-500 line-clamp-2">{noticeText(n.content_html)}</div>
            </button>
          ))}
        </div>
      </div>
      {current && (
        <NoticeDetail
          notice={current}
          token={token}
          busy={acking === current.id}
          onClose={() => setOpenId(null)}
          onAcknowledge={async () => {
            await acknowledge(current.id);
            setOpenId(null);
          }}
        />
      )}
    </div>
  );
}
