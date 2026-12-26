/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Leave Manage -> Leave on Behalf (19 Dec 2026): HR files a leave for an
// employee who doesn't use the app, from their letter. It becomes the
// employee's own application (their balance, their approval chain) marked
// "Filed by HR". Layers (explicit-only, types.ts LEAVE_MANAGE_EXPLICIT_ONLY):
// behalf_apply files and withdraws them; behalf_approve may also record one
// as approved at once from a signed letter. API: /api/leave-behalf*
// (LeaveRoutes.ts), which checks the same layers.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, Paperclip, Search, UserPlus, X } from 'lucide-react';
import { User } from '../types';
import { LeaveYearNote, type LeaveYearPart } from './LeaveYearNote';
import { apiUrl } from '../lib/api';
import { personLabel } from '../lib/personLabel';
import { confirmDialog } from '../lib/confirmDialog';
import { SearchSelect } from './Combobox';
import { LoadingBlock } from './LoadingBlock';

interface Person {
  user_id: number;
  name: string;
  employee_code: string;
  designation: string;
  department: string;
  active: boolean;
}
interface Options {
  people: Person[];
  types: { key: string; label: string }[];
  can_record_approved: boolean;
}
interface Filed {
  id: number;
  user_id: number;
  name: string;
  employee_code: string;
  designation: string;
  department: string;
  leave_label: string;
  start_date: string;
  end_date: string;
  day_count: number;
  purpose: string;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled' | 'withdrawn';
  created_at: string;
  filed_by: number;
  filed_by_name: string;
  decided_by_name: string;
  remarks: string;
  cancel_reason: string;
  has_letter: boolean;
  waiting_on: string[];
}

/** May this account open Leave on Behalf? (Superadmin: yes.) */
export function canLeaveOnBehalf(user: User): boolean {
  if (user.role === 'superadmin') return true;
  if (!user.can_manage_leave) return false;
  return (user.module_permission_layers?.leave_manage || []).includes('behalf_apply');
}

const fieldCls = 'w-full px-3 py-2.5 text-sm border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-violet-500';
const MAX_LETTER = 5 * 1024 * 1024;

const Field: React.FC<{ label: string; children: React.ReactNode; hint?: string }> = ({ label, children, hint }) => (
  <label className="flex flex-col gap-1.5 min-w-0">
    <span className="text-xs font-semibold text-slate-700">{label}</span>
    {children}
    {hint && <span className="text-[11px] text-slate-500">{hint}</span>}
  </label>
);

const fmtDate = (d: string) => {
  const [y, m, dd] = String(d).slice(0, 10).split('-');
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1] || m;
  return `${Number(dd)} ${mon} ${y}`;
};
const range = (a: string, b: string) => (a === b ? fmtDate(a) : `${fmtDate(a)} – ${fmtDate(b)}`);

const STATUS: Record<Filed['status'], { label: string; cls: string }> = {
  pending: { label: 'Waiting', cls: 'bg-amber-50 text-amber-800' },
  approved: { label: 'Approved', cls: 'bg-emerald-50 text-emerald-800' },
  rejected: { label: 'Rejected', cls: 'bg-rose-50 text-rose-800' },
  cancelled: { label: 'Cancelled', cls: 'bg-slate-100 text-slate-700' },
  withdrawn: { label: 'Withdrawn', cls: 'bg-slate-100 text-slate-700' }
};

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || '').replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(new Error('Could not read the file.'));
    r.readAsDataURL(file);
  });
}

export const LeaveOnBehalf: React.FC<{ token: string; user: User }> = ({ token, user }) => {
  const auth = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
  const [tab, setTab] = useState<'new' | 'filed'>('new');
  const [opt, setOpt] = useState<Options | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [list, setList] = useState<Filed[] | null>(null);

  const loadList = useCallback(async () => {
    try {
      const r = await fetch(apiUrl('/api/leave-behalf'), { headers: auth });
      const d = await r.json().catch(() => []);
      setList(r.ok && Array.isArray(d) ? d : []);
    } catch {
      setList([]);
    }
  }, [auth]);

  useEffect(() => {
    let off = false;
    (async () => {
      try {
        const r = await fetch(apiUrl('/api/leave-behalf/options'), { headers: auth });
        const d = await r.json().catch(() => ({}));
        if (off) return;
        if (!r.ok) setErr(d.error || 'Could not load Leave on Behalf.');
        else setOpt(d);
      } catch {
        if (!off) setErr('Could not reach the server — try again.');
      }
    })();
    void loadList();
    return () => {
      off = true;
    };
  }, [auth, loadList]);

  if (err) return <div className="bg-white rounded-2xl border border-slate-200 p-6 text-sm text-rose-700">{err}</div>;
  if (!opt) return <LoadingBlock />;

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
      <div className="px-5 sm:px-6 pt-5 pb-4 border-b border-slate-200 flex flex-wrap items-start gap-3">
        <div className="w-11 h-11 rounded-2xl bg-violet-50 text-violet-700 grid place-items-center shrink-0" aria-hidden="true">
          <FileText className="w-5 h-5" />
        </div>
        <div className="flex-1 min-w-[220px]">
          <h2 className="text-lg font-bold text-slate-900">Leave on Behalf</h2>
          <p className="text-sm text-slate-600 mt-0.5">
            For employees who don't use the app: file their leave from their letter. It is their own application — their balance, their approvers — marked "Filed by HR".
          </p>
        </div>
        <div role="tablist" aria-label="Leave on Behalf" className="flex gap-1 bg-slate-100 rounded-full p-1">
          {(
            [
              ['new', 'New application'],
              ['filed', `Filed by HR${list ? ` (${list.length})` : ''}`]
            ] as const
          ).map(([k, l]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
              className={`min-h-[36px] px-4 rounded-full text-sm font-semibold ${tab === k ? 'bg-violet-600 text-white' : 'text-slate-600 hover:text-slate-900'}`}
            >
              {l}
            </button>
          ))}
        </div>
      </div>
      {tab === 'new' ? (
        <BehalfForm
          token={token}
          user={user}
          opt={opt}
          onFiled={() => {
            void loadList();
            setTab('filed');
          }}
        />
      ) : (
        <FiledList token={token} list={list} onChanged={() => void loadList()} />
      )}
    </div>
  );
};

const BehalfForm: React.FC<{ token: string; user: User; opt: Options; onFiled: () => void }> = ({ token, user, opt, onFiled }) => {
  const auth = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
  const [userId, setUserId] = useState('');
  const [emp, setEmp] = useState<{ balances: { key: string; label: string; balance: number | null }[]; waiting: number } | null>(null);
  const [leaveType, setLeaveType] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [halfDay, setHalfDay] = useState(false);
  const [days, setDays] = useState<number | null>(null);
  const [daysErr, setDaysErr] = useState<string | null>(null);
  const [yearInfo, setYearInfo] = useState<{ years: LeaveYearPart[]; problem: string | null } | null>(null);
  const [purpose, setPurpose] = useState('');
  const [letter, setLetter] = useState<File | null>(null);
  const [mode, setMode] = useState<'route' | 'approved'>('route');
  const [signer, setSigner] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [fileKey, setFileKey] = useState(0);

  const people = useMemo(() => opt.people.filter((p) => p.user_id !== Number(user.id)), [opt.people, user.id]);

  useEffect(() => {
    setEmp(null);
    if (!userId) return;
    let off = false;
    fetch(apiUrl(`/api/leave-behalf/employee/${userId}`), { headers: auth })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!off && d) setEmp(d);
      })
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [userId, auth]);

  useEffect(() => {
    setDays(null);
    setDaysErr(null);
    setYearInfo(null);
    if (!userId || !leaveType || !start || !end) return;
    if (end < start) {
      setDaysErr("End Date can't be before Start Date.");
      return;
    }
    let off = false;
    const q = new URLSearchParams({ user_id: userId, leave_type: leaveType, start_date: start, end_date: end, is_half_day: halfDay ? '1' : '' });
    fetch(apiUrl(`/api/leave-behalf/day-count?${q}`), { headers: auth })
      .then(async (r) => ({ ok: r.ok, d: await r.json().catch(() => ({})) }))
      .then(({ ok, d }) => {
        if (off) return;
        if (ok) {
          setDays(Number(d.day_count));
          setYearInfo({ years: Array.isArray(d.years) ? d.years : [], problem: d.problem || null });
        } else setDaysErr(d.error || null);
      })
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [userId, leaveType, start, end, halfDay, auth]);

  const reset = () => {
    setUserId('');
    setLeaveType('');
    setStart('');
    setEnd('');
    setHalfDay(false);
    setPurpose('');
    setLetter(null);
    setFileKey((k) => k + 1);
    setMode('route');
    setSigner('');
  };

  const pickFile = (f: File | null) => {
    setMsg(null);
    if (!f) return setLetter(null);
    if (!(f.type.startsWith('image/') || f.type === 'application/pdf')) {
      setMsg({ ok: false, text: 'The letter must be a photo or a PDF.' });
      setFileKey((k) => k + 1);
      return;
    }
    if (f.size > MAX_LETTER) {
      setMsg({ ok: false, text: 'The letter must be 5MB or smaller.' });
      setFileKey((k) => k + 1);
      return;
    }
    setLetter(f);
  };

  const missing = !userId ? 'Select the employee.' : !leaveType ? 'Select the Leave Type.' : !start || !end ? 'Pick the dates.' : !purpose.trim() ? 'Write the reason from the letter.' : mode === 'approved' && !letter ? 'Attach the signed letter.' : mode === 'approved' && !signer ? 'Select who signed the letter.' : null;

  const submit = async () => {
    if (missing) return setMsg({ ok: false, text: missing });
    const person = people.find((p) => String(p.user_id) === userId);
    const typeLabel = opt.types.find((t) => t.key === leaveType)?.label || leaveType;
    if (mode === 'approved') {
      const ok = await confirmDialog(`Record ${person?.name || 'this employee'}'s ${typeLabel} (${range(start, end)}) as approved now? It is taken off their balance at once.`, {
        title: 'Record as approved',
        confirmLabel: 'Record as approved',
        tone: 'default'
      });
      if (!ok) return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const letterBody = letter ? { file_base64: await readAsBase64(letter), file_name: letter.name, file_mimetype: letter.type } : null;
      const r = await fetch(apiUrl('/api/leave-behalf'), {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: Number(userId), leave_type: leaveType, start_date: start, end_date: end, is_half_day: halfDay, purpose: purpose.trim(), letter: letterBody, mode, approved_by: mode === 'approved' ? Number(signer) : null })
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setMsg({ ok: false, text: d.error || 'Could not file this leave.' });
      } else {
        setMsg({ ok: true, text: mode === 'approved' ? `Recorded as approved for ${person?.name || 'the employee'}.` : `Filed for ${person?.name || 'the employee'} and sent for approval.` });
        reset();
        onFiled();
      }
    } catch {
      setMsg({ ok: false, text: 'Could not reach the server — try again.' });
    } finally {
      setBusy(false);
    }
  };

  const modeCls = (on: boolean) => `flex gap-3 items-start p-3 rounded-2xl border-2 cursor-pointer ${on ? 'border-violet-500 bg-violet-50/60' : 'border-slate-200 bg-white'}`;

  return (
    <div className="p-5 sm:p-6 grid gap-6 lg:grid-cols-2">
      <div className="flex flex-col gap-4 min-w-0">
        <Field label="Employee">
          <SearchSelect value={userId} onChange={(e) => setUserId(e.target.value)} className={fieldCls} aria-label="Employee">
            <option value="">— Select employee —</option>
            {people.map((p) => (
              <option key={p.user_id} value={String(p.user_id)}>
                {personLabel(p)}
                {p.active ? '' : ' (left)'}
              </option>
            ))}
          </SearchSelect>
        </Field>
        {userId && (
          <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3">
            <p className="text-xs font-semibold text-slate-600 mb-2">Balance now</p>
            {!emp ? (
              <p className="text-xs text-slate-500">Loading…</p>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {emp.balances
                  .filter((b) => b.balance !== null)
                  .map((b) => (
                    <div key={b.key} className="bg-white rounded-xl px-3 py-2">
                      <p className="text-[11px] text-slate-500 truncate">{b.label}</p>
                      <p className="text-lg font-bold text-slate-900">{Number(b.balance)}</p>
                    </div>
                  ))}
                <div className="bg-white rounded-xl px-3 py-2">
                  <p className="text-[11px] text-slate-500">Waiting</p>
                  <p className={`text-lg font-bold ${emp.waiting ? 'text-amber-700' : 'text-slate-900'}`}>{emp.waiting}</p>
                </div>
              </div>
            )}
          </div>
        )}
        <LeaveYearNote years={yearInfo?.years} problem={yearInfo?.problem} />
        <div className="grid grid-cols-2 gap-3">
          <Field label="Leave type">
            <SearchSelect value={leaveType} onChange={(e) => setLeaveType(e.target.value)} className={fieldCls} aria-label="Leave type">
              <option value="">— Select leave type —</option>
              {opt.types.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </SearchSelect>
          </Field>
          <Field label="Days">
            <input readOnly value={days === null ? '' : String(days)} placeholder="—" className={`${fieldCls} bg-slate-50`} aria-label="Days" />
          </Field>
          <Field label="From">
            <input type="date" value={start} onChange={(e) => setStart(e.target.value)} className={fieldCls} />
          </Field>
          <Field label="To">
            <input type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} className={fieldCls} />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={halfDay} onChange={(e) => setHalfDay(e.target.checked)} className="w-4 h-4 accent-violet-600" />
          Half day
        </label>
        {daysErr && <p className="text-xs text-rose-700 -mt-2">{daysErr}</p>}
        <Field label="Reason (from the letter)">
          <textarea rows={3} value={purpose} onChange={(e) => setPurpose(e.target.value)} className={`${fieldCls} resize-y`} />
        </Field>
      </div>

      <div className="flex flex-col gap-4 min-w-0">
        <Field label="Employee's letter (photo or PDF)" hint={mode === 'approved' ? 'Required to record it as approved.' : 'Approvers can open it with the application.'}>
          <div className="rounded-2xl border-2 border-dashed border-violet-200 bg-violet-50/30 p-3 flex flex-wrap items-center gap-3">
            <Paperclip className="w-5 h-5 text-violet-700 shrink-0" aria-hidden="true" />
            <span className="flex-1 min-w-[140px] text-sm text-slate-700 truncate">{letter ? `${letter.name} · ${(letter.size / 1024 / 1024).toFixed(1)} MB` : 'No file chosen'}</span>
            <input key={fileKey} type="file" accept="image/*,application/pdf" onChange={(e) => pickFile(e.target.files?.[0] || null)} className="text-xs max-w-full" aria-label="Employee's letter" />
          </div>
        </Field>

        <fieldset className="rounded-2xl border border-slate-200 p-3 flex flex-col gap-2.5">
          <legend className="px-1.5 text-xs font-bold text-slate-700">After filing</legend>
          <label className={modeCls(mode === 'route')}>
            <input type="radio" name="behalf-mode" checked={mode === 'route'} onChange={() => setMode('route')} className="w-4 h-4 mt-0.5 accent-violet-600" />
            <span className="flex flex-col gap-0.5">
              <span className="text-sm font-semibold text-slate-900">Send for approval</span>
              <span className="text-xs text-slate-600">Goes through the employee's usual approvers. No Reliever step.</span>
            </span>
          </label>
          {opt.can_record_approved && (
            <label className={modeCls(mode === 'approved')}>
              <input type="radio" name="behalf-mode" checked={mode === 'approved'} onChange={() => setMode('approved')} className="w-4 h-4 mt-0.5 accent-violet-600" />
              <span className="flex flex-col gap-0.5">
                <span className="text-sm font-semibold text-slate-900">Record as approved</span>
                <span className="text-xs text-slate-600">The letter is already signed by the approver: approved at once and taken off the balance.</span>
              </span>
            </label>
          )}
          {mode === 'approved' && (
            <Field label="Who signed the letter">
              <SearchSelect value={signer} onChange={(e) => setSigner(e.target.value)} className={fieldCls} aria-label="Who signed the letter">
                <option value="">— Select approver —</option>
                {people
                  .filter((p) => String(p.user_id) !== userId)
                  .map((p) => (
                    <option key={p.user_id} value={String(p.user_id)}>
                      {personLabel(p)}
                    </option>
                  ))}
              </SearchSelect>
            </Field>
          )}
        </fieldset>

        <p className="text-xs text-slate-500">The employee's usual leave rules still apply: balance, notice period, most days at a time, overlapping dates.</p>
        {msg && <p className={`text-sm rounded-xl px-3 py-2 ${msg.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800'}`}>{msg.text}</p>}
        <div className="flex flex-wrap justify-end gap-2 mt-auto">
          <button type="button" onClick={reset} disabled={busy} className="min-h-[44px] px-5 rounded-full border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            Clear
          </button>
          <button type="button" onClick={() => void submit()} disabled={busy} className="min-h-[44px] px-6 rounded-full bg-violet-600 hover:bg-violet-700 text-white text-sm font-bold disabled:opacity-60 inline-flex items-center gap-2">
            <UserPlus className="w-4 h-4" aria-hidden="true" />
            {busy ? 'Saving…' : mode === 'approved' ? 'Record as approved' : 'Submit for approval'}
          </button>
        </div>
      </div>
    </div>
  );
};

const FiledList: React.FC<{ token: string; list: Filed[] | null; onChanged: () => void }> = ({ token, list, onChanged }) => {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [withdrawing, setWithdrawing] = useState<Filed | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (list || []).filter((r) => (!status || r.status === status) && (!s || `${r.name} ${r.employee_code} ${r.designation} ${r.department} ${r.filed_by_name}`.toLowerCase().includes(s)));
  }, [list, q, status]);

  const openLetter = async (r: Filed) => {
    setErr(null);
    const w = window.open('', '_blank');
    try {
      const res = await fetch(apiUrl(`/api/leave-behalf/${r.id}/letter`), { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error();
      const url = URL.createObjectURL(await res.blob());
      if (w) w.location.href = url;
      else window.location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      w?.close();
      setErr('Could not open the letter.');
    }
  };

  if (!list) return <LoadingBlock />;
  return (
    <div className="p-5 sm:p-6 flex flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, Employee ID, department…" aria-label="Search" className={`${fieldCls} pl-9`} />
        </div>
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status" className={fieldCls.replace('w-full', 'w-full sm:w-48')}>
          <option value="">All status</option>
          <option value="pending">Waiting</option>
          <option value="approved">Approved</option>
          <option value="rejected">Rejected</option>
          <option value="withdrawn">Withdrawn</option>
        </select>
      </div>
      {err && <p className="text-sm text-rose-700">{err}</p>}
      {rows.length === 0 ? (
        <p className="text-sm text-slate-500 py-8 text-center">{list.length ? 'Nothing matches.' : 'Nothing filed on anyone’s behalf yet.'}</p>
      ) : (
        <div className="overflow-x-auto border border-slate-200 rounded-2xl">
          <table className="w-full text-sm min-w-[860px]">
            <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Employee</th>
                <th className="px-4 py-3">Leave</th>
                <th className="px-4 py-3">Dates</th>
                <th className="px-4 py-3">Filed by</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-slate-100 align-top">
                  <td className="px-4 py-3">
                    <p className="font-semibold text-slate-900">{r.name}</p>
                    <p className="text-xs text-slate-500">{[r.employee_code, r.designation, r.department].filter(Boolean).join(' · ')}</p>
                  </td>
                  <td className="px-4 py-3">
                    {r.leave_label}
                    <p className="text-xs text-slate-500">
                      {r.day_count} day{r.day_count === 1 ? '' : 's'}
                    </p>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">{range(r.start_date, r.end_date)}</td>
                  <td className="px-4 py-3">
                    {r.filed_by_name}
                    <p className="text-xs text-slate-500">{String(r.created_at || '').slice(0, 16).replace('T', ' ')}</p>
                  </td>
                  <td className="px-4 py-3">
                    <span className={`inline-block text-xs font-semibold px-2.5 py-1 rounded-full ${STATUS[r.status]?.cls || ''}`}>{STATUS[r.status]?.label || r.status}</span>
                    <p className="text-xs text-slate-500 mt-1">
                      {r.status === 'pending' ? (r.waiting_on.length ? `Waiting on ${r.waiting_on.join(', ')}` : '') : r.status === 'approved' || r.status === 'rejected' ? (r.decided_by_name ? `by ${r.decided_by_name}` : '') : r.cancel_reason}
                    </p>
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    {r.has_letter && (
                      <button type="button" onClick={() => void openLetter(r)} className="text-xs font-semibold text-violet-700 hover:underline px-2 py-1.5">
                        View letter
                      </button>
                    )}
                    {r.status === 'pending' && (
                      <button type="button" onClick={() => setWithdrawing(r)} className="text-xs font-semibold text-rose-700 hover:underline px-2 py-1.5">
                        Withdraw
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-slate-500">These also show in the employee's own leave list, the Applications list, Leave Reports and balances, like any other application.</p>
      {withdrawing && (
        <WithdrawSheet
          token={token}
          row={withdrawing}
          onClose={() => setWithdrawing(null)}
          onDone={() => {
            setWithdrawing(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
};

const WithdrawSheet: React.FC<{ token: string; row: Filed; onClose: () => void; onDone: () => void }> = ({ token, row, onClose, onDone }) => {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    if (reason.trim().length < 3) return setErr('Write why it is being withdrawn.');
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch(apiUrl(`/api/leave-behalf/${row.id}/withdraw`), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: reason.trim() })
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setErr(d.error || 'Could not withdraw it.');
      else onDone();
    } catch {
      setErr('Could not reach the server — try again.');
    } finally {
      setBusy(false);
    }
  };
  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center p-3 sm:p-4">
      <div className="liquid-glass-backdrop absolute inset-0" onClick={onClose} />
      <div className="relative w-full max-w-md">
        <div role="dialog" aria-modal="true" aria-label="Withdraw leave" className="liquid-glass liquid-glass-in rounded-[32px] p-5">
          <div className="flex items-start justify-between gap-3 mb-3">
            <div className="min-w-0">
              <h3 className="text-base font-bold text-slate-900">Withdraw this leave?</h3>
              <p className="text-xs text-slate-600 mt-1">
                {row.name} · {row.leave_label} · {range(row.start_date, row.end_date)}. The days go back to their balance and the approvers are told.
              </p>
            </div>
            <button type="button" onClick={onClose} className="liquid-glass-chip w-9 h-9 rounded-full flex items-center justify-center shrink-0" aria-label="Close">
              <X className="w-4 h-4" />
            </button>
          </div>
          <label className="block">
            <span className="text-xs font-semibold text-slate-700">Reason</span>
            <textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} className={`${fieldCls} mt-1.5 liquid-glass-inset`} autoFocus />
          </label>
          {err && <p className="text-xs text-rose-700 mt-2">{err}</p>}
          <button
            type="button"
            onClick={() => void go()}
            disabled={busy}
            className="liquid-glass-button rounded-full w-full mt-4 py-2.5 text-sm font-semibold"
            style={{ '--g-accent': '#e11d48' } as React.CSSProperties}
          >
            {busy ? 'Withdrawing…' : 'Withdraw'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
