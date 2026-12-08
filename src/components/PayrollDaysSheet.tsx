/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Payroll -> Approval for HR without "See salary amounts" (HR / Accounts
// split): the month's generated salaries as days only — Working, Present,
// Absent, Leave, LWP, Late and the days they cost — never an amount. While the
// month is HR's (draft, or returned by the HR Director) each row has "Edit
// days": a reason is required and is kept in the month's history; Accounts
// then checks the recalculated salaries (PUT /api/payroll/:id refuses any
// amount from an account without the layer).

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pencil, Search, X } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { LoadingBlock } from './LoadingBlock';
import { useClientPage } from './PagerBar';

interface Run {
  id: number;
  employee_name: string;
  employee_code: string | null;
  designation: string | null;
  department: string | null;
  total_working_days: number;
  present_days: number;
  absent_days: number;
  leave_days: number;
  lwp_days: number;
  late_count: number;
  late_deduction_days: number;
  is_held?: number | boolean;
}

const n = (v: any) => (typeof v === 'number' ? v : Number(v) || 0);
// Days the salary pays nothing for: Absent + LWP + days for lates.
const lostDays = (r: Run) => n(r.absent_days) + n(r.lwp_days) + n(r.late_deduction_days);

export const PayrollDaysSheet: React.FC<{ token: string; month: string; canEdit: boolean; returnNote: string | null; onSaved: () => void }> = ({
  token,
  month,
  canEdit,
  returnNote,
  onSaved
}) => {
  const auth = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
  const [rows, setRows] = useState<Run[] | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Run | null>(null);

  const load = useCallback(() => {
    setError('');
    fetch(apiUrl(`/api/payroll?month_year=${month}`), { headers: auth })
      .then(async (r) => {
        const d = await r.json().catch(() => []);
        if (!r.ok) throw new Error(d.error || 'Could not load the days.');
        setRows(Array.isArray(d) ? d : []);
      })
      .catch((e) => setError(e.message));
  }, [auth, month]);
  useEffect(() => {
    setRows(null);
    load();
  }, [load]);

  const shown = (rows || []).filter((r) => {
    const t = q.trim().toLowerCase();
    return !t || [r.employee_name, r.employee_code, r.designation, r.department].some((x) => String(x || '').toLowerCase().includes(t));
  });
  const paged = useClientPage(shown, `${month}|${q}`);

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-800">Attendance sheet — {month}</h3>
          <p className="text-[11px] text-slate-500">Days only. Amounts are Accounts'. Deduction days = Absent + LWP + days for lates.</p>
        </div>
        <label className="relative sm:w-72">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search name, ID, designation, department…"
            aria-label="Search employees"
            className="w-full pl-8 pr-2.5 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400"
          />
        </label>
      </div>
      {returnNote && (
        <div className="mb-3 text-xs px-3 py-2 rounded-xl bg-amber-50 text-amber-900 border border-amber-200">
          <b>Returned:</b> {returnNote} — fix the days below, then send it to Accounts to recalculate.
        </div>
      )}
      {error ? (
        <p className="text-xs text-rose-600">{error}</p>
      ) : !rows ? (
        <LoadingBlock />
      ) : (
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider">
              <tr>
                <th className="px-3 py-2 text-left">Employee</th>
                <th className="px-3 py-2 text-right">Working</th>
                <th className="px-3 py-2 text-right">Present</th>
                <th className="px-3 py-2 text-right">Absent</th>
                <th className="px-3 py-2 text-right">Leave</th>
                <th className="px-3 py-2 text-right">LWP</th>
                <th className="px-3 py-2 text-right">Late</th>
                <th className="px-3 py-2 text-right">Deduction days</th>
                {canEdit && <th className="px-3 py-2 text-right">Edit</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shown.length === 0 && (
                <tr>
                  <td colSpan={canEdit ? 9 : 8} className="px-3 py-6 text-center text-slate-400">
                    No employee matches.
                  </td>
                </tr>
              )}
              {paged.rows.map((r) => (
                <tr key={r.id}>
                  <td className="px-3 py-2">
                    <p className="font-medium text-slate-800">{r.employee_name}</p>
                    <p className="text-[10px] text-slate-400">{[r.employee_code, r.designation, r.department].filter(Boolean).join(' · ')}</p>
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{n(r.total_working_days)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{n(r.present_days)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{n(r.absent_days)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{n(r.leave_days)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{n(r.lwp_days)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{n(r.late_count)}</td>
                  <td className="px-3 py-2 text-right tabular-nums font-semibold text-rose-700">{lostDays(r)}</td>
                  {canEdit && (
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => setEditing(r)}
                        aria-label={`Edit ${r.employee_name}'s days`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-violet-200 bg-violet-50 text-violet-700 font-semibold hover:bg-violet-100"
                      >
                        <Pencil className="w-3 h-3" /> Edit
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {paged.bar}
        </div>
      )}
      {editing && (
        <EditDays
          auth={auth}
          run={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
            onSaved();
          }}
        />
      )}
    </div>
  );
};

const FIELDS: [keyof Run, string][] = [
  ['total_working_days', 'Working'],
  ['present_days', 'Present'],
  ['absent_days', 'Absent'],
  ['leave_days', 'Leave'],
  ['lwp_days', 'LWP']
];

const EditDays: React.FC<{ auth: Record<string, string>; run: Run; onClose: () => void; onSaved: () => void }> = ({ auth, run, onClose, onSaved }) => {
  const [v, setV] = useState<Record<string, number>>(() => Object.fromEntries(FIELDS.map(([k]) => [k, n(run[k])])));
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const before = lostDays(run);
  const after = n(v.absent_days) + n(v.lwp_days) + n(run.late_deduction_days);

  const save = async () => {
    setError('');
    if (v.total_working_days < 1) return setError('Working days must be at least 1.');
    if (v.present_days + v.absent_days + v.leave_days + v.lwp_days > v.total_working_days) return setError('Present + Absent + Leave + LWP is more than the working days.');
    if (why.trim().length < 3) return setError('Write why the days change (kept with the month).');
    setBusy(true);
    try {
      const res = await fetch(apiUrl(`/api/payroll/${run.id}`), {
        method: 'PUT',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...v, change_reason: why.trim() })
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'Could not save the days.');
      onSaved();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] liquid-glass-backdrop flex items-center justify-center p-4" onClick={() => !busy && onClose()}>
      <div className="liquid-glass liquid-glass-in rounded-[32px] w-full max-w-lg p-5" role="dialog" aria-label={`Edit ${run.employee_name}'s days`} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Edit days · {run.employee_name}</h3>
            <p className="text-xs text-slate-600 mt-0.5">{[run.employee_code, run.designation, run.department].filter(Boolean).join(' · ')}</p>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="liquid-glass-chip w-8 h-8 rounded-full flex items-center justify-center text-slate-600 shrink-0">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="grid grid-cols-3 sm:grid-cols-5 gap-2 mt-4">
          {FIELDS.map(([k, label]) => (
            <label key={k} className="text-xs font-semibold text-slate-700">
              {label}
              <input
                type="number"
                min={0}
                step={k === 'total_working_days' ? 1 : 0.5}
                value={v[k]}
                onChange={(e) => {
                  // Half-day leave: present / absent / leave / LWP move in 0.5 steps.
                  const x = Number(e.target.value) || 0;
                  setV((p) => ({ ...p, [k]: Math.max(0, k === 'total_working_days' ? Math.round(x) : Math.round(x * 2) / 2) }));
                }}
                className="liquid-glass-inset mt-1 w-full rounded-xl px-2 py-2 text-sm font-normal text-center focus:outline-none focus:ring-2 focus:ring-blue-400"
              />
            </label>
          ))}
        </div>
        <div className="liquid-glass-inset rounded-2xl mt-3 px-3 py-2 text-xs text-slate-700 flex justify-between gap-2">
          <span>Late {n(run.late_count)} · Deduction days</span>
          <span>
            {before !== after && <span className="line-through text-slate-400 mr-1">{before}</span>}
            <b>{after}</b>
          </span>
        </div>
        <label className="block mt-3 text-xs font-semibold text-slate-700">
          Why (kept with the change)
          <input
            value={why}
            onChange={(e) => setWhy(e.target.value)}
            maxLength={500}
            placeholder="e.g. HR Director: approved leave on 12 Dec"
            className="liquid-glass-inset mt-1 w-full rounded-xl px-3 py-2 text-sm font-normal focus:outline-none focus:ring-2 focus:ring-blue-400"
          />
        </label>
        <p className="text-[11px] text-slate-500 mt-2">Accounts recalculates the salary from these days — you won't see the amount.</p>
        {error && <p className="text-xs text-rose-600 mt-2">{error}</p>}
        <button type="button" onClick={save} disabled={busy} className="liquid-glass-button rounded-full w-full mt-4 py-2.5 bg-blue-600 text-white text-sm font-semibold disabled:opacity-40">
          {busy ? 'Saving…' : 'Save days'}
        </button>
      </div>
    </div>
  );
};
