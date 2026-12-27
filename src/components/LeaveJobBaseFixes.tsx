// Leave Manage -> "Casual that doesn't match Job Base": people on Probation who
// still have a Leave Type that isn't given on Probation, and people confirmed
// this Leave Year who never got their share (from before the balance moved with
// the Job Base by itself). HR ticks who to put right. Shown only while there are
// any, to accounts with the layer joiner_rules.
// API: GET / POST /api/leave-job-base-fixes (LeaveRoutes.ts, LeaveJobBase.ts).
import React, { useEffect, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { confirmDialog } from '../lib/confirmDialog';
import { Spinner } from './Spinner';

interface Row {
  employee_id: number;
  name: string;
  employee_code: string;
  designation: string;
  department: string;
  job_base: string;
  since: string | null;
  leave_key: string;
  leave_label: string;
  now: number;
  should: number;
  months: number;
  used: number;
  by_hand: string | null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dm = (v: string) => `${Number(v.slice(8, 10))} ${MONTHS[Number(v.slice(5, 7)) - 1]} ${v.slice(0, 4)}`;
const keyOf = (x: Row) => `${x.employee_id}|${x.leave_key}`;
const why = (x: Row) =>
  x.months ? `Confirmed ${x.since ? dm(x.since) : 'this year'}: ${x.months} months of 12${x.used ? `, less ${x.used} taken` : ''}` : `On Probation: ${x.leave_label} is not given`;

export const LeaveJobBaseFixes: React.FC<{ token: string; onFixed: () => void }> = ({ token, onFixed }) => {
  const [rows, setRows] = useState<Row[]>([]);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = async () => {
    try {
      const r = await fetch(apiUrl('/api/leave-job-base-fixes'), { headers: { Authorization: `Bearer ${token}` } });
      const d = await r.json().catch(() => null);
      if (!r.ok || !Array.isArray(d)) return;
      setRows(d);
      setPicked(new Set(d.filter((x: Row) => !x.by_hand).map(keyOf)));
    } catch {
      // Offline: the list just doesn't show.
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const toggle = (k: string, on: boolean) =>
    setPicked((prev) => {
      const s = new Set(prev);
      if (on) s.add(k);
      else s.delete(k);
      return s;
    });

  const fix = async () => {
    const picks = rows.filter((x) => picked.has(keyOf(x)));
    if (!picks.length) return;
    if (!(await confirmDialog(`Set ${picks.length} balance${picks.length === 1 ? '' : 's'} to what the "Should be" column shows? Each change is kept in the person's change history.`, { title: 'Fix leave balances', confirmLabel: 'Fix balances', tone: 'default' }))) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(apiUrl('/api/leave-job-base-fixes'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ picks: picks.map((x) => ({ employee_id: x.employee_id, leave_key: x.leave_key })) })
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Could not fix them.');
      setMsg({ ok: true, text: `${d.fixed} fixed${d.skipped ? `, ${d.skipped} no longer needed it` : ''}.` });
      await load();
      onFixed();
    } catch (e: any) {
      setMsg({ ok: false, text: e.message });
    } finally {
      setBusy(false);
    }
  };

  if (!rows.length && !msg) return null;
  const types = [...new Set(rows.map((x) => x.leave_label))];
  const typeName = types.length === 1 ? types[0] : 'Leave';
  return (
    <div data-testid="leave-job-base-fixes" className="border-b border-slate-200 bg-amber-50/50">
      <button type="button" onClick={() => setOpen((v) => !v)} className="w-full flex items-center justify-between gap-3 px-6 py-3 text-left hover:bg-amber-100/50 transition-colors">
        <span className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" /> {typeName} that doesn't match Job Base ({rows.length})
        </span>
        {open ? <ChevronUp className="w-3.5 h-3.5 text-slate-400" /> : <ChevronDown className="w-3.5 h-3.5 text-slate-400" />}
      </button>
      {open && (
        <div className="px-6 pb-5">
          <p className="text-[11px] text-slate-600 max-w-3xl mb-3">
            People on Probation who still have {typeName === 'Leave' ? 'leave that is not given on Probation' : typeName}, and people confirmed this Leave Year who never got theirs. Nothing changes until you press Fix. Untick anyone whose balance you set by hand on purpose.
          </p>
          {rows.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white max-h-[420px] overflow-y-auto">
              <table className="min-w-full text-xs">
                <thead className="bg-slate-50 text-[11px] text-slate-500 text-left sticky top-0">
                  <tr>
                    <th className="px-3 py-2">
                      <input
                        type="checkbox"
                        aria-label="Tick everyone"
                        disabled={busy}
                        checked={picked.size === rows.length}
                        onChange={(e) => setPicked(e.target.checked ? new Set(rows.map(keyOf)) : new Set())}
                        className="w-3.5 h-3.5 accent-blue-600"
                      />
                    </th>
                    <th className="px-3 py-2">Employee</th>
                    <th className="px-3 py-2 whitespace-nowrap">Job Base</th>
                    <th className="px-3 py-2 whitespace-nowrap">{typeName} now</th>
                    <th className="px-3 py-2 whitespace-nowrap">Should be</th>
                    <th className="px-3 py-2">Why</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((x) => (
                    <tr key={keyOf(x)} className="border-t border-slate-100">
                      <td className="px-3 py-2">
                        <input type="checkbox" aria-label={`Fix ${x.leave_label} of ${x.name}`} disabled={busy} checked={picked.has(keyOf(x))} onChange={(e) => toggle(keyOf(x), e.target.checked)} className="w-3.5 h-3.5 accent-blue-600" />
                      </td>
                      <td className="px-3 py-2">
                        <span className="font-semibold text-slate-800">{x.name}</span>
                        <span className="block text-[11px] text-slate-500">{[x.employee_code, x.designation, x.department].filter(Boolean).join(' · ')}</span>
                      </td>
                      <td className="px-3 py-2">
                        <span className="font-semibold text-slate-700">{x.job_base}</span>
                        {x.since && <span className="block text-[11px] text-slate-500 whitespace-nowrap">since {dm(x.since)}</span>}
                      </td>
                      <td className="px-3 py-2 text-slate-600 whitespace-nowrap">
                        {types.length > 1 ? `${x.leave_label} ` : ''}
                        {x.now}
                      </td>
                      <td className={`px-3 py-2 font-bold ${x.should < x.now ? 'text-rose-600' : 'text-emerald-700'}`}>{x.should}</td>
                      <td className="px-3 py-2 text-slate-600">
                        {why(x)}
                        {x.by_hand && <span className="block text-amber-700">Set by hand on {dm(x.by_hand)}: check first</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex items-center gap-3 mt-3">
            {rows.length > 0 && (
              <button type="button" onClick={() => void fix()} disabled={busy || !picked.size} className="flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl disabled:opacity-50">
                {busy && <Spinner size={13} />} Fix {picked.size} selected
              </button>
            )}
            {msg && <p className={`text-xs ${msg.ok ? 'text-emerald-700' : 'text-rose-600'}`}>{msg.text}</p>}
          </div>
        </div>
      )}
    </div>
  );
};
