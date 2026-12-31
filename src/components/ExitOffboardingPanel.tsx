/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> HR Advanced -> "Exit / Offboarding" — everyone leaving, in
// one list, each with the one thing to do next (src/lib/exitSteps.ts):
// accept, take things back, department clearance, pay. The most urgent come
// first; before clearance ("To accept") they are grouped by Job Base (layer
// "exit_job_base"). A person opens as steps (ExitPersonView.tsx). New exit
// and Clearance Departments are popups, the Exit Report a page of its own.
// The employee's own side is MyResignation.tsx.

import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, BarChart3, ChevronLeft, Plus, SlidersHorizontal, X } from 'lucide-react';
import { activePeople } from '../lib/activePeople';
import { apiUrl } from '../lib/api';
import { personLabel } from '../lib/personLabel';
import { useBackButtonClose } from '../lib/useBackButtonClose';
import { JOB_BASES, STAGES, daysLeft, fmtDay, leftText, nextStep, personLine, sameBase, stageOf, toReview, type BlockingDue, type ExitRequest, type Stage } from '../lib/exitSteps';
import { ClearanceDepartments } from './ClearanceDepartments';
import { SearchSelect } from './Combobox';
import { ReviewPastLastDay } from './ExitLastDay';
import { ExitPersonView, btnLine, btnMain, btnSoft, type ExitAccess } from './ExitPersonView';
import { ExitReport } from './ExitReport';
import { LoadingBlock } from './LoadingBlock';
import { Spinner } from './Spinner';

type User = { id: number; name: string; role: string; job_base?: string | null };
type Filter = 'all' | Stage;
const FILTERS: [Filter, string][] = [
  ['all', 'In progress'],
  ['accept', 'To accept'],
  ['return', 'To return'],
  ['clear', 'To clear'],
  ['pay', 'To pay'],
  ['finished', 'Finished']
];
const card = 'bg-white border border-slate-200 rounded-2xl shadow-sm';
const pickBox = 'w-full h-11 px-3.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500';
const field = 'w-full h-11 px-3 text-sm text-slate-800 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500';
const fieldLabel = 'block text-xs font-semibold text-slate-600 mb-1';

// The house popup (CLAUDE.md -> Popup style).
const Popup: React.FC<{ title: string; wide?: boolean; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode }> = ({ title, wide, onClose, children, footer }) => {
  useBackButtonClose(true, onClose);
  return (
    <div className="liquid-glass-backdrop fixed inset-0 z-[80] flex items-end sm:items-center justify-center p-3 sm:p-4" onClick={onClose} role="presentation">
      <div className={`w-full ${wide ? 'max-w-3xl' : 'max-w-md'}`} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}>
        <div className="liquid-glass liquid-glass-in rounded-[32px] max-h-[90vh] flex flex-col overflow-hidden">
          <div className="flex items-center gap-3 px-5 pt-5 pb-3">
            <h2 className="flex-1 text-lg font-bold text-slate-900">{title}</h2>
            <button type="button" onClick={onClose} className="liquid-glass-chip p-2 rounded-full text-slate-600" aria-label="Close">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="px-5 pb-5 overflow-y-auto flex-1">{children}</div>
          {footer && <div className="px-5 pb-5 flex justify-end gap-2.5">{footer}</div>}
        </div>
      </div>
    </div>
  );
};

const NewExit: React.FC<{ token: string; users: User[]; withBase: boolean; onClose: () => void; onCreated: (r: ExitRequest) => void }> = ({ token, users, withBase, onClose, onCreated }) => {
  const [who, setWho] = useState('');
  const [type, setType] = useState('resignation');
  const [notice, setNotice] = useState('');
  const [last, setLast] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const base = withBase && who ? users.find((u) => String(u.id) === who)?.job_base || 'Not set' : '';
  const create = async () => {
    if (!who) return setError('Pick an employee.');
    if (notice && last && last < notice) return setError('The last working day is before the notice.');
    setBusy(true);
    setError('');
    try {
      const res = await fetch(apiUrl('/api/exit-requests'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ user_id: Number(who), exit_type: type, reason, notice_date: notice || null, last_working_day: last || null })
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Could not create the exit.');
      onCreated(d);
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <Popup
      title="New exit"
      onClose={() => !busy && onClose()}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className="liquid-glass-chip rounded-full min-h-[44px] px-5 text-sm font-semibold text-slate-700">
            Back
          </button>
          <button type="button" onClick={() => void create()} disabled={busy} className="liquid-glass-button rounded-full min-h-[44px] px-6 text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-60">
            {busy && <Spinner size={14} className="text-white" />} Create
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <div>
          <span className={fieldLabel}>Employee</span>
          <SearchSelect value={who} onChange={(e) => setWho(e.target.value)} className={field} aria-label="Employee">
            <option value="">— Select employee —</option>
            {activePeople(users, who).map((u) => (
              <option key={u.id} value={u.id}>
                {personLabel(u)}
              </option>
            ))}
          </SearchSelect>
          {base && <p className="mt-1.5 text-sm text-slate-600">Job Base: <span className="font-semibold text-slate-800">{base}</span></p>}
        </div>
        <label className="block">
          <span className={fieldLabel}>Type</span>
          <select value={type} onChange={(e) => setType(e.target.value)} className={field}>
            <option value="resignation">Resignation</option>
            <option value="termination">Termination</option>
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block min-w-0">
            <span className={fieldLabel}>Notice given</span>
            <input type="date" value={notice} onChange={(e) => setNotice(e.target.value)} className={field} />
          </label>
          <label className="block min-w-0">
            <span className={fieldLabel}>Last working day</span>
            <input type="date" value={last} onChange={(e) => setLast(e.target.value)} className={field} />
          </label>
        </div>
        <label className="block">
          <span className={fieldLabel}>Reason (optional)</span>
          <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} className={field} />
        </label>
        {error && <p role="alert" className="text-sm font-medium text-rose-700">{error}</p>}
      </div>
    </Popup>
  );
};

export const ExitOffboardingPanel: React.FC<{ token: string }> = ({ token }) => {
  const headers = { Authorization: `Bearer ${token}` };
  const [requests, setRequests] = useState<ExitRequest[]>([]);
  // What still blocks each exit in other modules (empty without "exit_dues").
  const [blocking, setBlocking] = useState<Map<number, BlockingDue[]>>(new Map());
  const [users, setUsers] = useState<User[]>([]);
  const [access, setAccess] = useState<ExitAccess>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [jobBase, setJobBase] = useState('');
  const [department, setDepartment] = useState('');
  const [waitingOn, setWaitingOn] = useState(''); // a clearance department, under "To clear"
  const [popup, setPopup] = useState<'new' | 'departments' | 'review' | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  // A dashboard opens the Exit Report on a month through localStorage "exit_report_month", kept a minute
  // (a new tab shares localStorage, not sessionStorage).
  const [reportMonth] = useState<string | null>(() => {
    try {
      const raw = localStorage.getItem('exit_report_month');
      if (!raw) return null;
      localStorage.removeItem('exit_report_month');
      const v = JSON.parse(raw);
      return v && /^\d{4}-\d{2}$/.test(v.m) && Date.now() - Number(v.t) < 60000 ? v.m : null;
    } catch {
      return null;
    }
  });
  const [report, setReport] = useState(reportMonth !== null);
  const showReport = report && !!access.exit_report;
  useBackButtonClose(showReport, () => setReport(false));

  const loadBlocking = async () => {
    const r = await fetch(apiUrl('/api/exit-requests/pending'), { headers }).catch(() => null);
    const d = r?.ok ? await r.json().catch(() => null) : null;
    if (d) setBlocking(new Map((d.exits || []).map((e: any) => [Number(e.id), e.blocking_dues || []])));
  };
  useEffect(() => {
    const json = async (path: string) => {
      const r = await fetch(apiUrl(path), { headers });
      const d = await r.json().catch(() => null);
      if (!r.ok) throw new Error(d?.error || 'Could not load the exits.');
      return d;
    };
    void Promise.all([
      json('/api/exit-requests').then((d) => setRequests(Array.isArray(d) ? d : [])),
      json('/api/exit-dues/access').then((a) => setAccess(a || {})).catch(() => {}),
      json('/api/exit-people').then((u) => setUsers(Array.isArray(u) ? u : [])).catch(() => {}),
      loadBlocking()
    ])
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rows = useMemo(
    () =>
      requests
        .map((r) => {
          const dues = blocking.get(r.id) || [];
          return { r, dues, stage: stageOf(r, dues), left: daysLeft(r) };
        })
        // Soonest last day first; no date last.
        .sort((a, b) => (a.left ?? 1e9) - (b.left ?? 1e9) || a.r.id - b.r.id),
    [requests, blocking]
  );
  type Row = (typeof rows)[number];
  const is = (x: Row, f: Filter) => (f === 'all' ? STAGES.includes(x.stage) : f === 'finished' ? x.stage === 'finished' || x.stage === 'cancelled' : x.stage === f);
  const pool = rows.filter((x) => (!jobBase || (jobBase === 'none' ? !x.r.job_base : sameBase(x.r.job_base, jobBase))) && (!department || x.r.department === department));
  const departments = useMemo(() => [...new Set(requests.map((r) => r.department).filter(Boolean) as string[])].sort(), [requests]);
  const clearing = pool.filter((x) => x.stage === 'clear');
  const waits = (() => {
    const m = new Map<string, { n: number; approvers: Set<string> }>();
    for (const x of clearing)
      for (const c of x.r.clearance_items)
        if (!c.is_cleared) {
          const d = m.get(c.department) || { n: 0, approvers: new Set<string>() };
          d.n++;
          d.approvers.add(c.approver_name || 'No approver yet');
          m.set(c.department, d);
        }
    return [...m.entries()].sort((a, b) => b[1].n - a[1].n);
  })();
  // The department picked may be done by now: then it filters nothing.
  const waiting = filter === 'clear' && waits.some(([d]) => d === waitingOn) ? waitingOn : '';
  const shown = pool.filter((x) => is(x, filter) && (!waiting || x.r.clearance_items.some((c) => !c.is_cleared && c.department === waiting)));

  // Past the last day but still Active: HR says who has left (layer "exit_last_day").
  const pastActive = access.exit_last_day ? rows.map((x) => x.r).filter(toReview) : [];

  const byBase = filter === 'accept' && !!access.exit_job_base;
  const urgency = (x: Row) => (x.stage === 'finished' ? 3 : x.stage === 'cancelled' ? 4 : x.left === null ? 2 : x.left < 0 ? 0 : x.left <= 7 ? 1 : 2);
  const baseIndex = (x: Row) => {
    const i = JOB_BASES.findIndex((b) => sameBase(x.r.job_base, b));
    return i < 0 ? JOB_BASES.length : i;
  };
  const groups = (byBase ? [...JOB_BASES, 'Job Base not set'] : ['Past the last day', 'Leaving within 7 days', 'Later', 'Finished', 'Cancelled'])
    .map((title, i) => ({
      title,
      red: !byBase && i === 0,
      // Finished ones: the latest first.
      rows: shown.filter((x) => (byBase ? baseIndex(x) : urgency(x)) === i).sort((a, b) => (!byBase && i > 2 ? b.r.id - a.r.id : 0))
    }))
    .filter((g) => g.rows.length);

  const person = openId === null ? null : requests.find((r) => r.id === openId) || null;
  const backToList = () => {
    setOpenId(null);
    window.scrollTo({ top: 0 });
  };

  const personView = person && (
      <ExitPersonView
        key={person.id}
        token={token}
        exit={person}
        access={access}
        onBack={backToList}
        onChanged={(patch) => setRequests((p) => p.map((r) => (r.id === person.id ? { ...r, ...patch } : r)))}
        onDues={() => void loadBlocking()}
      />
  );
  // The report stays behind a person opened from it, so Back finds it as it was left.
  if (showReport)
    return (
      <>
      {personView}
      <div className={person ? 'hidden' : 'space-y-4'}>
        <div className="flex items-center gap-3.5">
          <button type="button" onClick={() => setReport(false)} aria-label="Back to the list" className="hidden md:grid place-items-center w-11 h-11 shrink-0 rounded-xl bg-white border border-slate-300 text-slate-600 hover:bg-slate-50">
            <ChevronLeft className="w-5 h-5" />
          </button>
          <h1 className="text-2xl font-bold tracking-tight text-slate-800">Exit Report</h1>
        </div>
        <div className={`${card} overflow-hidden`}>
          <ExitReport token={token} initialMonth={reportMonth} onOpen={(id) => requests.some((r) => r.id === id) && setOpenId(id)} />
        </div>
      </div>
      </>
    );
  if (personView) return personView;

  return (
    <div className="space-y-4" data-testid="exit-list">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="hidden md:block flex-1 text-2xl font-bold tracking-tight text-slate-800">Exit / Offboarding</h1>
        {access.exit_report && (
          <button type="button" className={`${btnLine} flex-1 md:flex-none`} title="Exit Report" onClick={() => setReport(true)}>
            <BarChart3 className="w-[18px] h-[18px]" /> Report
          </button>
        )}
        <button type="button" className={`${btnLine} flex-1 md:flex-none`} title="Clearance Departments" onClick={() => setPopup('departments')}>
          <SlidersHorizontal className="w-[18px] h-[18px]" /> Departments
        </button>
        <button type="button" className={`${btnMain} flex-1 md:flex-none whitespace-nowrap`} onClick={() => setPopup('new')}>
          <Plus className="w-[18px] h-[18px]" /> New exit
        </button>
      </div>

      {error && (
        <div role="alert" className="px-4 py-3 bg-rose-50 border border-rose-200 text-rose-700 text-sm rounded-xl flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" /> {error}
        </div>
      )}

      {loading ? (
        <div className={card}>
          <LoadingBlock />
        </div>
      ) : (
        <>
          <div className="space-y-2">
            <div className="flex md:flex-wrap gap-2 overflow-x-auto md:overflow-visible -mx-4 px-4 md:mx-0 md:px-0 py-0.5 [scrollbar-width:none]">
              {FILTERS.filter(([k]) => k !== 'return' || access.exit_dues).map(([k, l]) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={filter === k}
                  onClick={() => setFilter(k)}
                  className={`h-11 px-4 shrink-0 rounded-full border text-sm font-semibold whitespace-nowrap transition-colors ${filter === k ? 'bg-slate-800 border-slate-800 text-white' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                >
                  {l} <span className="ml-1 opacity-75">{pool.filter((x) => is(x, k)).length}</span>
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              {access.exit_job_base && (
                <div className="flex-1 md:flex-none md:w-44 min-w-0">
                  <select value={jobBase} onChange={(e) => setJobBase(e.target.value)} aria-label="Job Base" className={pickBox}>
                    <option value="">All Job Bases</option>
                    {JOB_BASES.map((b) => (
                      <option key={b}>{b}</option>
                    ))}
                    <option value="none">Not set</option>
                  </select>
                </div>
              )}
              <div className="flex-1 md:flex-none md:w-56 min-w-0">
                <SearchSelect value={department} onChange={(e) => setDepartment(e.target.value)} aria-label="Department" className={pickBox}>
                  <option value="">All departments</option>
                  {departments.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </SearchSelect>
              </div>
            </div>
            {filter === 'clear' && waits.length > 1 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-slate-600">Waiting on</span>
                {waits.map(([d, w]) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={waiting === d}
                    title={[...w.approvers].join(', ')}
                    onClick={() => setWaitingOn(waiting === d ? '' : d)}
                    className={`h-9 px-3 rounded-full border text-sm font-medium ${waiting === d ? 'bg-slate-800 border-slate-800 text-white' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
                  >
                    {d} <span className="opacity-75">{w.n}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {pastActive.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 px-4 py-3 rounded-2xl bg-amber-50 border border-amber-300 text-sm text-amber-900">
              <p className="flex-[1_1_200px]">
                <b>{pastActive.length === 1 ? '1 person' : `${pastActive.length} people`}</b> {pastActive.length === 1 ? 'is' : 'are'} past their last day but still Active.
              </p>
              <button type="button" className={btnMain} onClick={() => setPopup('review')}>
                Review
              </button>
            </div>
          )}

          {groups.map((g) => (
            <section key={g.title}>
              <h2 className={`px-1 mb-2 text-sm font-semibold ${g.red ? 'text-rose-700' : 'text-slate-800'}`}>{g.title}</h2>
              <ul className={`${card} overflow-hidden divide-y divide-slate-100`}>
                {g.rows.map(({ r, dues, stage, left }) => {
                  const step = nextStep(r, dues);
                  const at = STAGES.indexOf(stage);
                  const done = stage === 'finished' ? 4 : at;
                  const late = at >= 0 && left !== null && left < 0;
                  const name = r.user_name || `User #${r.user_id}`;
                  return (
                    <li key={r.id} id={`exit-request-${r.id}`} className="flex flex-wrap items-center gap-x-5 gap-y-2.5 px-4 py-3.5">
                      <button type="button" onClick={() => setOpenId(r.id)} className="group flex-[1_1_150px] md:flex-[3_1_190px] min-w-0 text-left">
                        <span className="text-base font-semibold text-slate-800 group-hover:text-blue-700 break-words">{name}</span>
                        {r.job_base && <span className="ml-2 inline-block px-2 py-0.5 rounded-lg bg-slate-100 text-slate-600 text-xs font-semibold align-[1px]">{r.job_base}</span>}
                        {r.employee_active === false && at >= 0 && <span className="ml-2 inline-block px-2 py-0.5 rounded-lg bg-rose-50 text-rose-700 text-xs font-semibold align-[1px]">Inactive</span>}
                        <span className="block text-sm text-slate-500">{personLine(r)}</span>
                      </button>
                      <div className="w-24 md:w-28 shrink-0 text-right md:text-left">
                        <p className={`text-sm font-semibold ${late ? 'text-rose-700' : 'text-slate-800'}`}>{leftText(r, stage)}</p>
                        <p className="text-sm text-slate-500">{stage === 'finished' && r.settlement?.paid_at ? `Paid ${fmtDay(r.settlement.paid_at, false)}` : fmtDay(r.last_working_day, left !== null && Math.abs(left) > 300)}</p>
                      </div>
                      <div className="flex-[1_1_140px] md:flex-[2_1_160px] min-w-0">
                        <div className="flex gap-1 max-w-[230px] mb-1.5" aria-hidden="true">
                          {STAGES.map((s, i) => (
                            <span key={s} className={`flex-1 h-1.5 rounded-full ${i < done ? 'bg-emerald-600' : i === at ? 'bg-blue-600' : 'bg-slate-200'}`} />
                          ))}
                        </div>
                        <p className="text-sm font-medium text-slate-700">{step.text}</p>
                      </div>
                      <button type="button" onClick={() => setOpenId(r.id)} aria-label={`${step.button} — ${name}`} className={`${at >= 0 ? btnSoft : btnLine} w-32 md:w-[138px] shrink-0`}>
                        {step.button}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {!groups.length && !error && (
            <p className={`${card} px-4 py-10 text-center text-sm text-slate-500`}>
              {!requests.length ? 'No one is leaving. A resignation, or one you add with New exit, shows here.' : jobBase || department || filter !== 'all' ? 'Nobody here with these filters.' : 'Nobody is leaving right now. Past exits are under Finished.'}
            </p>
          )}
        </>
      )}

      {popup === 'new' && (
        <NewExit
          token={token}
          users={users}
          withBase={!!access.exit_job_base}
          onClose={() => setPopup(null)}
          onCreated={async () => {
            setPopup(null);
            setFilter('all');
            const r = await fetch(apiUrl('/api/exit-requests'), { headers }).catch(() => null);
            const d = r?.ok ? await r.json() : null;
            if (Array.isArray(d)) setRequests(d);
            void loadBlocking();
          }}
        />
      )}
      {popup === 'review' && (
        <ReviewPastLastDay
          token={token}
          people={pastActive}
          onClose={() => setPopup(null)}
          onDone={(ids) => {
            setPopup(null);
            setRequests((p) => p.map((r) => (ids.includes(r.id) ? { ...r, employee_active: false, needs_review: false, separated_at: new Date().toISOString() } : r)));
          }}
        />
      )}
      {popup === 'departments' && (
        <Popup title="Clearance Departments" wide onClose={() => setPopup(null)}>
          <ClearanceDepartments token={token} users={users} canSetup={!!access.exit_clearance_setup} />
        </Popup>
      )}
    </div>
  );
};
