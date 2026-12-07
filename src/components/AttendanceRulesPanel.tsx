/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Payroll -> "Fixed / No late cut": how attendance counts for a person, set
// once for every month after (payroll_attendance_rules, PayrollRunDrafts.ts).
//   Fixed       — the salary is not attendance-based: every day payable.
//   No late cut — lates are counted and shown, but no day is cut for them.
// The Attendance Sheet (Run Payroll step 2) shows the label, its Excel / PDF
// list the people in the Note, and the calculation applies it on the server.
// Changing it needs Payroll's "Payroll" layer (HR); the API refuses others.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pencil, Plus, Search, X } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { personLabel } from '../lib/personLabel';
import { SearchSelect } from './Combobox';
import { confirmDialog } from '../lib/confirmDialog';
import { LoadingBlock } from './LoadingBlock';

interface Rule {
  employee_id: number;
  name: string;
  employee_code: string;
  designation: string;
  department: string;
  fixed_salary: boolean;
  no_late_cut: boolean;
  reason: string | null;
  updated_by_name: string | null;
  updated_at: string | null;
}

export const AttendanceRulesPanel: React.FC<{ token: string; canEdit: boolean }> = ({ token, canEdit }) => {
  const auth = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Partial<Rule> | null>(null);

  const load = useCallback(() => {
    setError('');
    fetch(apiUrl('/api/payroll/attendance-rules'), { headers: auth })
      .then(async (r) => {
        const d = await r.json().catch(() => []);
        if (!r.ok) throw new Error(d.error || 'Could not load the list.');
        setRules(Array.isArray(d) ? d : []);
      })
      .catch((e) => setError(e.message));
  }, [auth]);
  useEffect(() => load(), [load]);

  const shown = (rules || []).filter((r) => {
    const t = q.trim().toLowerCase();
    return !t || [r.name, r.employee_code, r.designation, r.department].some((x) => String(x || '').toLowerCase().includes(t));
  });

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-800">Fixed / No late cut</h3>
          <p className="text-[11px] text-slate-500">
            <b className="text-emerald-700">Fixed</b> — salary is not attendance-based (every day payable). <b className="text-slate-700">No late cut</b> — lates are shown, no day is cut. Applies
            to every month from now; shown on the Attendance Sheet and in its Excel note.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="relative sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search name, ID, designation, department…"
              aria-label="Search"
              className="w-full pl-8 pr-2.5 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400"
            />
          </label>
          {canEdit && (
            <button
              type="button"
              onClick={() => setEditing({ fixed_salary: true, no_late_cut: false, reason: '' })}
              className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" /> Add person
            </button>
          )}
        </div>
      </div>
      {error ? (
        <p className="text-xs text-rose-600">{error}</p>
      ) : !rules ? (
        <LoadingBlock />
      ) : (
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider">
              <tr>
                <th className="px-3 py-2 text-left">Employee</th>
                <th className="px-3 py-2 text-left">Rule</th>
                <th className="px-3 py-2 text-left">Why</th>
                <th className="px-3 py-2 text-left">Set by</th>
                {canEdit && <th className="px-3 py-2 text-right">Edit</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shown.length === 0 && (
                <tr>
                  <td colSpan={canEdit ? 5 : 4} className="px-3 py-6 text-center text-slate-400">
                    {rules.length ? 'No one matches the search.' : 'Nobody yet — everyone is paid on attendance and lates.'}
                  </td>
                </tr>
              )}
              {shown.map((r) => (
                <tr key={r.employee_id}>
                  <td className="px-3 py-2">
                    <p className="font-medium text-slate-800">{r.name}</p>
                    <p className="text-[10px] text-slate-400">{[r.employee_code, r.designation, r.department].filter(Boolean).join(' · ')}</p>
                  </td>
                  <td className="px-3 py-2">
                    {r.fixed_salary ? (
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700">Fixed</span>
                    ) : (
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">No late cut</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-slate-600">{r.reason || '—'}</td>
                  <td className="px-3 py-2 text-slate-500">
                    {r.updated_by_name || '—'}
                    {r.updated_at && <span className="block text-[10px] text-slate-400">{new Date(r.updated_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</span>}
                  </td>
                  {canEdit && (
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => setEditing(r)}
                        aria-label={`Edit ${r.name}`}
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
        </div>
      )}
      {editing && canEdit && (
        <RulePopup
          auth={auth}
          initial={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </div>
  );
};

const Switch: React.FC<{ on: boolean; onChange: (v: boolean) => void; label: string }> = ({ on, onChange, label }) => (
  <button
    type="button"
    role="switch"
    aria-checked={on}
    aria-label={label}
    onClick={() => onChange(!on)}
    className={`relative shrink-0 w-11 h-6 rounded-full transition-colors ${on ? 'bg-emerald-500' : 'bg-slate-300'}`}
  >
    <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${on ? 'left-[22px]' : 'left-0.5'}`} />
  </button>
);

const RulePopup: React.FC<{ auth: Record<string, string>; initial: Partial<Rule>; onClose: () => void; onSaved: () => void }> = ({ auth, initial, onClose, onSaved }) => {
  const isNew = !initial.employee_id;
  const [employeeId, setEmployeeId] = useState(initial.employee_id ? String(initial.employee_id) : '');
  const [people, setPeople] = useState<any[]>([]);
  const [fixed, setFixed] = useState(!!initial.fixed_salary);
  const [noLate, setNoLate] = useState(!!initial.no_late_cut);
  const [why, setWhy] = useState(initial.reason || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isNew) return;
    fetch(apiUrl('/api/payroll/employees'), { headers: auth })
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => setPeople(Array.isArray(d) ? d : []))
      .catch(() => setPeople([]));
  }, [auth, isNew]);

  const save = async (remove = false) => {
    setError('');
    if (!employeeId) return setError('Pick an employee.');
    if (remove && !(await confirmDialog(`Remove ${initial.name}'s rule? From the next Run Payroll their pay follows attendance and lates again.`, { tone: 'danger' }))) return;
    if (!remove && !fixed && !noLate) return setError('Turn one of them on — or Remove.');
    if (!remove && why.trim().length < 3) return setError('Write why (kept with the setting).');
    setBusy(true);
    try {
      const res = await fetch(apiUrl(`/api/payroll/attendance-rules/${employeeId}`), {
        method: 'PUT',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify(remove ? { fixed_salary: false, no_late_cut: false } : { fixed_salary: fixed, no_late_cut: noLate, reason: why.trim() })
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'Could not save.');
      onSaved();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] liquid-glass-backdrop flex items-center justify-center p-4" onClick={() => !busy && onClose()}>
      <div className="liquid-glass liquid-glass-in rounded-[32px] w-full max-w-lg p-5" role="dialog" aria-label="Payroll settings" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">{isNew ? 'Add a person' : `Payroll settings · ${initial.name}`}</h3>
            {!isNew && <p className="text-xs text-slate-600 mt-0.5">{[initial.employee_code, initial.designation, initial.department].filter(Boolean).join(' · ')}</p>}
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="liquid-glass-chip w-8 h-8 rounded-full flex items-center justify-center text-slate-600 shrink-0">
            <X className="w-4 h-4" />
          </button>
        </div>
        {isNew && (
          <label className="block mt-4 text-xs font-semibold text-slate-700">
            Employee
            <SearchSelect
              value={employeeId}
              onChange={(e) => setEmployeeId(e.target.value)}
              aria-label="Employee"
              className="liquid-glass-inset mt-1 w-full rounded-xl px-3 py-2 text-sm font-normal"
            >
              <option value="">— Select employee —</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {personLabel(p)}
                </option>
              ))}
            </SearchSelect>
          </label>
        )}
        <div className="liquid-glass-inset rounded-2xl mt-4 p-3 flex gap-3 items-start">
          <Switch
            on={fixed}
            label="Salary is not attendance-based"
            onChange={(v) => {
              setFixed(v);
              if (v) setNoLate(false);
            }}
          />
          <div>
            <p className="text-sm font-semibold text-slate-800">Salary is not attendance-based (Fixed)</p>
            <p className="text-xs text-slate-600">Every day of the month is payable whatever the attendance.</p>
          </div>
        </div>
        <div className="liquid-glass-inset rounded-2xl mt-2 p-3 flex gap-3 items-start">
          <Switch
            on={noLate}
            label="Not cut for late attendance"
            onChange={(v) => {
              setNoLate(v);
              if (v) setFixed(false);
            }}
          />
          <div>
            <p className="text-sm font-semibold text-slate-800">Not cut for late attendance</p>
            <p className="text-xs text-slate-600">Lates are counted and shown, but no day is taken off.</p>
          </div>
        </div>
        <label className="block mt-3 text-xs font-semibold text-slate-700">
          Why (kept with who changed it and when)
          <input
            value={why}
            onChange={(e) => setWhy(e.target.value)}
            maxLength={500}
            placeholder="e.g. Works at a site with no punch machine"
            className="liquid-glass-inset mt-1 w-full rounded-xl px-3 py-2 text-sm font-normal focus:outline-none focus:ring-2 focus:ring-blue-400"
          />
        </label>
        {error && <p className="text-xs text-rose-600 mt-2">{error}</p>}
        <button type="button" onClick={() => save()} disabled={busy} className="liquid-glass-button rounded-full w-full mt-4 py-2.5 bg-blue-600 text-white text-sm font-semibold disabled:opacity-40">
          {busy ? 'Saving…' : 'Save'}
        </button>
        {!isNew && (
          <button type="button" onClick={() => save(true)} disabled={busy} className="w-full mt-2 py-2 text-xs font-semibold text-rose-600 hover:underline disabled:opacity-40">
            Remove — pay on attendance and lates again
          </button>
        )}
      </div>
    </div>
  );
};
