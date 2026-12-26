// Leave Manage -> "Leave taken off the wrong Leave Year": applications sent
// after a Leave Year was closed, for dates of that year, whose days came off
// the new year (before leaveYearLedger.ts split them). HR sees each one with
// the balance before and after, ticks, and puts them right. Shown only while
// there are any, to accounts with the layer fix_leave_year.
// API: GET / POST /api/leave-year-fixes (LeaveRoutes.ts).
import React, { useEffect, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { confirmDialog } from '../lib/confirmDialog';
import { Spinner } from './Spinner';

interface Fix {
  id: number;
  name: string;
  employee_code: string;
  designation: string;
  department: string;
  leave_label: string;
  start_date: string;
  end_date: string;
  status: string;
  days: number;
  leave_year: number;
  left: number;
  can: boolean;
  returns_only: boolean;
  rewritten: boolean;
  balance: number;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dm = (v: string) => `${Number(v.slice(8, 10))} ${MONTHS[Number(v.slice(5, 7)) - 1]} ${v.slice(0, 4)}`;
const r1 = (v: number) => Math.round(v * 10) / 10;

export const LeaveYearFixes: React.FC<{ token: string; onFixed: () => void }> = ({ token, onFixed }) => {
  const [rows, setRows] = useState<Fix[]>([]);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = async () => {
    try {
      const r = await fetch(apiUrl('/api/leave-year-fixes'), { headers: { Authorization: `Bearer ${token}` } });
      const d = await r.json().catch(() => null);
      if (!r.ok || !Array.isArray(d)) return;
      setRows(d);
      setPicked(new Set(d.filter((x: Fix) => x.can && !x.rewritten).map((x: Fix) => x.id)));
    } catch {
      // Offline: the list just doesn't show.
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const fix = async () => {
    const ids = [...picked];
    if (!ids.length) return;
    if (!(await confirmDialog(`Put ${ids.length} application${ids.length === 1 ? '' : 's'} right? The days go back to the new year's balance; waiting and approved leave comes off its own Leave Year instead.`, { title: 'Fix leave balances', confirmLabel: 'Fix balances', tone: 'default' }))) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(apiUrl('/api/leave-year-fixes'), { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Could not fix them.');
      setMsg({ ok: true, text: `${d.fixed} fixed${d.skipped ? `, ${d.skipped} skipped (not enough left in that year)` : ''}.` });
      await load();
      onFixed();
    } catch (e: any) {
      setMsg({ ok: false, text: e.message });
    } finally {
      setBusy(false);
    }
  };

  if (!rows.length && !msg) return null;
  return (
    <div data-testid="leave-year-fixes" className="border-b border-slate-200 bg-amber-50/50">
      <button type="button" onClick={() => setOpen((v) => !v)} className="w-full flex items-center justify-between gap-3 px-6 py-3 text-left hover:bg-amber-100/50 transition-colors">
        <span className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" /> Leave taken off the wrong Leave Year ({rows.length})
        </span>
        {open ? <ChevronUp className="w-3.5 h-3.5 text-slate-400" /> : <ChevronDown className="w-3.5 h-3.5 text-slate-400" />}
      </button>
      {open && (
        <div className="px-6 pb-5">
          <p className="text-[11px] text-slate-600 max-w-3xl mb-3">
            These were sent after the Leave Year closed, for dates of that year, and came off the new year's balance. If someone's balance was already corrected by hand after they applied, untick them, or they get the day twice.
          </p>
          {rows.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white max-h-[420px] overflow-y-auto">
              <table className="min-w-full text-xs">
                <thead className="bg-slate-50 text-[11px] text-slate-500 text-left sticky top-0">
                  <tr>
                    <th className="px-3 py-2" />
                    <th className="px-3 py-2">Employee</th>
                    <th className="px-3 py-2">Leave</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">New year's balance</th>
                    <th className="px-3 py-2">What happens</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((x) => (
                    <tr key={`${x.id}-${x.leave_year}`} className="border-t border-slate-100">
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          aria-label={`Fix application #${x.id}`}
                          disabled={!x.can || busy}
                          checked={picked.has(x.id)}
                          onChange={(e) => {
                            const s = new Set(picked);
                            if (e.target.checked) s.add(x.id);
                            else s.delete(x.id);
                            setPicked(s);
                          }}
                          className="w-3.5 h-3.5 accent-blue-600"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <span className="font-semibold text-slate-800">{x.name}</span>
                        <span className="block text-[11px] text-slate-500">{[x.employee_code, x.designation, x.department].filter(Boolean).join(' · ')}</span>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {x.leave_label} · {x.start_date === x.end_date ? dm(x.start_date) : `${dm(x.start_date)} to ${dm(x.end_date)}`}
                      </td>
                      <td className="px-3 py-2 capitalize">{x.status}</td>
                      <td className="px-3 py-2 whitespace-nowrap">{x.can ? `${x.balance} → ${r1(x.balance + x.days)}` : x.balance}</td>
                      <td className="px-3 py-2 text-slate-600">
                        {x.returns_only ? `${x.days} day(s) given back` : x.can ? `${x.days} day(s) move to Leave Year ${x.leave_year} (${x.left} left there)` : `Only ${x.left} left in Leave Year ${x.leave_year}: decide by hand`}
                        {x.rewritten && <span className="block text-amber-700">Everyone's balance was set again since: check first</span>}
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
