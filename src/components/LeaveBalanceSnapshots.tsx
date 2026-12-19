// Leave Manage -> Balance Snapshots: copies of every account's leave balance
// from a past moment — taken on their own before the Leave Year rollover,
// Apply Now and Set Balance in Bulk rewrite everyone's balance, or by hand
// ("Take snapshot now", for whoever may Apply Now). A closed year's last
// balances stay visible here after the new year starts.
// API: GET /api/leave-balance-snapshots, GET /api/leave-balance-snapshots/:id,
// POST /api/leave-balance-snapshots (LeaveRoutes.ts).
import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Archive, ChevronDown, ChevronUp, Camera, X, Search, FileSpreadsheet } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { Spinner } from './Spinner';
import { confirmDialog } from '../lib/confirmDialog';
import { saveWorkbookCrossPlatform } from '../lib/saveFile';
import { SearchSelect } from './Combobox';

interface SnapshotHead {
  id: number;
  leave_year: number;
  year_start: string | null;
  year_end: string | null;
  kind: 'rollover' | 'apply_now' | 'bulk_set' | 'manual';
  note: string | null;
  account_count: number;
  created_at: string;
  taken_by_name: string | null;
}
interface SnapshotPerson {
  user_id: number;
  name: string;
  employee_code: string;
  designation: string;
  department: string;
  is_active: boolean;
  balances: Record<string, number>;
  taken: Record<string, number>;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dmy = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? `${v.slice(8, 10)}-${MONTHS[Number(v.slice(5, 7)) - 1]}-${v.slice(0, 4)}` : '—');
const when = (v: string) => {
  const d = new Date(String(v).replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? String(v) : `${d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
};
const KIND_LABEL: Record<SnapshotHead['kind'], string> = {
  rollover: 'Year end (auto, before rollover)',
  apply_now: 'Before Apply Now',
  bulk_set: 'Before Set Balance in Bulk',
  manual: 'Taken by hand'
};
const KIND_CLS: Record<SnapshotHead['kind'], string> = {
  rollover: 'bg-violet-50 text-violet-700 border-violet-200',
  apply_now: 'bg-sky-50 text-sky-700 border-sky-200',
  bulk_set: 'bg-amber-50 text-amber-700 border-amber-200',
  manual: 'bg-emerald-50 text-emerald-700 border-emerald-200'
};
const days = (n: number | undefined) => (n == null ? '—' : String(Math.round(n * 10) / 10));

export const LeaveBalanceSnapshots: React.FC<{ token: string; canTake: boolean }> = ({ token, canTake }) => {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<SnapshotHead[] | null>(null);
  const [error, setError] = useState('');
  const [taking, setTaking] = useState(false);
  const [viewing, setViewing] = useState<number | null>(null);
  const headers = { Authorization: `Bearer ${token}` };

  const load = async () => {
    setError('');
    try {
      const r = await fetch(apiUrl('/api/leave-balance-snapshots'), { headers });
      const d = await r.json().catch(() => []);
      if (!r.ok) throw new Error(d.error || 'Could not load the snapshots.');
      setList(d);
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => {
    if (open && list === null) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const take = async () => {
    if (!(await confirmDialog("Save a copy of every account's leave balance as it is right now?", { title: 'Take snapshot', confirmLabel: 'Take snapshot', tone: 'default' }))) return;
    setTaking(true);
    setError('');
    try {
      const r = await fetch(apiUrl('/api/leave-balance-snapshots'), { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Could not take the snapshot.');
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setTaking(false);
    }
  };

  return (
    <div className="border-b border-slate-200 bg-slate-50/60">
      <button type="button" onClick={() => setOpen((v) => !v)} className="w-full flex items-center justify-between gap-3 px-6 py-3 text-left hover:bg-slate-100/70 transition-colors">
        <span className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          <Archive className="w-3.5 h-3.5 text-blue-600" /> Balance Snapshots
          <span className="font-normal text-slate-400">— past balances, kept before the year rollover and every bulk change</span>
        </span>
        {open ? <ChevronUp className="w-3.5 h-3.5 text-slate-400" /> : <ChevronDown className="w-3.5 h-3.5 text-slate-400" />}
      </button>
      {open && (
        <div className="px-6 pb-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <p className="text-[11px] text-slate-500 max-w-2xl">
              A copy of every account's balance is saved on its own before the Leave Year rollover (the closed year's last balance), before Apply Now and before Set Balance in Bulk. Open one to see — or download — the balances as they were.
            </p>
            {canTake && (
              <button type="button" onClick={() => void take()} disabled={taking} className="flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl disabled:opacity-50">
                {taking ? <Spinner size={13} /> : <Camera className="w-3.5 h-3.5" />} Take snapshot now
              </button>
            )}
          </div>
          {error && <p className="text-xs text-rose-600 mb-2">{error}</p>}
          {list === null ? (
            <p className="text-xs text-slate-400 py-3">Loading…</p>
          ) : list.length === 0 ? (
            <p className="text-xs text-slate-400 py-3">No snapshot yet. The first one is taken on its own before the next rollover, Apply Now or Set Balance in Bulk{canTake ? ' — or take one now.' : '.'}</p>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
              <table className="min-w-full text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500 text-left">
                  <tr>
                    <th className="px-3 py-2">Taken</th>
                    <th className="px-3 py-2">Why</th>
                    <th className="px-3 py-2">Leave Year</th>
                    <th className="px-3 py-2">Accounts</th>
                    <th className="px-3 py-2">By</th>
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {list.map((s) => (
                    <tr key={s.id} className="border-t border-slate-100 hover:bg-slate-50/70 cursor-pointer" onClick={() => setViewing(s.id)}>
                      <td className="px-3 py-2 whitespace-nowrap font-semibold text-slate-800">{when(s.created_at)}</td>
                      <td className="px-3 py-2">
                        <span className={`inline-block px-2 py-0.5 rounded-full border text-[10.5px] font-semibold ${KIND_CLS[s.kind] || KIND_CLS.manual}`}>{KIND_LABEL[s.kind] || s.kind}</span>
                        {s.note && <span className="block text-[11px] text-slate-500 mt-0.5">{s.note}</span>}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {s.leave_year} <span className="text-slate-400">({dmy(s.year_start)} – {dmy(s.year_end)})</span>
                      </td>
                      <td className="px-3 py-2">{s.account_count}</td>
                      <td className="px-3 py-2 text-slate-600">{s.taken_by_name || (s.kind === 'rollover' ? 'System' : '—')}</td>
                      <td className="px-3 py-2 text-right">
                        <button type="button" className="text-[11px] font-semibold text-blue-600 hover:underline">Open</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {viewing !== null && <SnapshotView token={token} id={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
};

// One snapshot: every account's balance per Leave Type at that moment
// (and the days taken in that Leave Year), searchable, with Excel.
const SnapshotView: React.FC<{ token: string; id: number; onClose: () => void }> = ({ token, id, onClose }) => {
  const [data, setData] = useState<{ snapshot: SnapshotHead; types: { key: string; label: string }[]; people: SnapshotPerson[] } | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('');
  const [status, setStatus] = useState<'active' | 'inactive' | 'all'>('active');
  useEffect(() => {
    let alive = true;
    fetch(apiUrl(`/api/leave-balance-snapshots/${id}`), { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || 'Could not open the snapshot.');
        if (alive) setData(d);
      })
      .catch((e) => alive && setError(e.message));
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      alive = false;
      window.removeEventListener('keydown', onKey);
    };
  }, [token, id, onClose]);

  const departments = useMemo(() => [...new Set((data?.people || []).map((p) => p.department).filter(Boolean))].sort(), [data]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (data?.people || []).filter(
      (p) =>
        (status === 'all' || (status === 'active' ? p.is_active : !p.is_active)) &&
        (!dept || (dept === '-' ? !p.department : p.department === dept)) &&
        (!t || [p.name, p.employee_code, p.designation].some((v) => String(v || '').toLowerCase().includes(t)))
    );
  }, [data, q, dept, status]);

  const exportExcel = async () => {
    if (!data) return;
    const XLSX = await import('xlsx');
    const s = data.snapshot;
    const head = ['Employee ID', 'Name', 'Designation', 'Department', 'Active', ...data.types.flatMap((t) => [`${t.label} — balance`, `${t.label} — taken in ${s.leave_year}`])];
    const aoa: any[][] = [
      [`Leave balance snapshot — ${when(s.created_at)} — ${KIND_LABEL[s.kind] || s.kind}`],
      [`Leave Year ${s.leave_year} (${dmy(s.year_start)} – ${dmy(s.year_end)})`],
      [],
      head,
      ...shown.map((p) => [p.employee_code, p.name, p.designation, p.department, p.is_active ? 'Yes' : 'No', ...data.types.flatMap((t) => [p.balances[t.key] ?? '', p.taken[t.key] ?? ''])])
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [12, 28, 24, 24, 7, ...data.types.flatMap(() => [14, 14])].map((w) => ({ wch: w }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Snapshot');
    await saveWorkbookCrossPlatform(wb, `Leave_Balance_Snapshot_${s.leave_year}_${String(s.created_at).slice(0, 10)}.xlsx`);
  };

  return createPortal(
    <div className="fixed inset-0 z-50 liquid-glass-backdrop flex items-stretch sm:items-center justify-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Leave balance snapshot" className="liquid-glass liquid-glass-in w-full max-w-6xl h-full sm:h-auto sm:max-h-[92vh] overflow-y-auto rounded-none sm:rounded-[32px]">
        <div className="sticky top-0 z-10 bg-white/75 backdrop-blur-md border-b border-slate-900/5 px-5 sm:px-7 py-4">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <h3 className="text-base sm:text-lg font-bold text-slate-900 flex items-center gap-2">
                <Archive className="w-4 h-4 text-blue-600" /> Leave balance snapshot
              </h3>
              {data && (
                <p className="text-xs text-slate-500 mt-0.5">
                  {when(data.snapshot.created_at)} · {KIND_LABEL[data.snapshot.kind] || data.snapshot.kind} · Leave Year {data.snapshot.leave_year} ({dmy(data.snapshot.year_start)} – {dmy(data.snapshot.year_end)})
                  {data.snapshot.note ? ` · ${data.snapshot.note}` : ''}
                </p>
              )}
            </div>
            <button type="button" onClick={() => void exportExcel()} disabled={!data} className="liquid-glass-button rounded-full px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 disabled:opacity-50">
              <FileSpreadsheet className="w-3.5 h-3.5" /> Excel
            </button>
            <button type="button" onClick={onClose} aria-label="Close" className="liquid-glass-chip w-9 h-9 rounded-full grid place-items-center text-slate-600 shrink-0">
              <X className="w-4 h-4" />
            </button>
          </div>
          {data && (
            <div className="flex flex-wrap items-center gap-2 mt-3">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, Employee ID or designation…" aria-label="Search" className="pl-8 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-white w-64 focus:outline-none focus:ring-2 focus:ring-blue-500" />
              </div>
              <SearchSelect value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Department" className="px-2.5 py-2 text-xs border border-slate-200 rounded-xl bg-white max-w-[200px]">
                <option value="">All departments</option>
                {departments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
                <option value="-">No department</option>
              </SearchSelect>
              <select value={status} onChange={(e) => setStatus(e.target.value as any)} aria-label="Status" className="px-2.5 py-2 text-xs border border-slate-200 rounded-xl bg-white">
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
                <option value="all">All</option>
              </select>
              <span className="text-[11px] text-slate-500">{shown.length} account{shown.length === 1 ? '' : 's'}</span>
            </div>
          )}
        </div>
        <div className="p-4 sm:p-6">
          {error ? (
            <p className="text-xs text-rose-600">{error}</p>
          ) : !data ? (
            <p className="text-xs text-slate-400 py-8 text-center">Loading…</p>
          ) : (
            <div className="liquid-glass-inset rounded-[20px] overflow-x-auto">
              <table className="min-w-full text-xs">
                <thead className="text-[10px] uppercase tracking-wider text-slate-500 text-left">
                  <tr>
                    <th className="px-3 py-2.5">Employee</th>
                    {data.types.map((t) => (
                      <th key={t.key} className="px-3 py-2.5 text-right whitespace-nowrap">
                        {t.label}
                        <span className="block normal-case tracking-normal font-normal text-slate-400">left · taken</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((p) => (
                    <tr key={p.user_id} className="border-t border-slate-900/5">
                      <td className="px-3 py-2">
                        <div className="font-semibold text-slate-900">{p.name}</div>
                        <div className="text-[11px] text-slate-500">{[p.employee_code, p.designation, p.department].filter(Boolean).join(' · ')}</div>
                      </td>
                      {data.types.map((t) => (
                        <td key={t.key} className="px-3 py-2 text-right whitespace-nowrap">
                          <b className="text-slate-900">{days(p.balances[t.key])}</b>
                          <span className="text-slate-400"> · {days(p.taken[t.key] ?? 0)}</span>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
