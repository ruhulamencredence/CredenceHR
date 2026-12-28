/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Bill Disbursement -> Claim Report (BillClaimReport.ts): every Bill Claim in
// a date range — for everyone (Branch / Department) or one employee — shown
// on screen first, then as PDF or Excel. Summary (a row a claim), Details
// (each claim with its lines and approvals), Employee wise (a row a person,
// their claims added up) or Department wise (a total a department, then its
// people one row each). Only with Bill Disbursement's "Claim Report"
// layer; the API refuses anyone else.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileText, RotateCcw } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { loadPdfCompany } from '../lib/pdfStandard';
import { openPdfTabNow } from '../lib/saveFile';
import { SearchSelect } from './Combobox';
import { LoadingBlock } from './LoadingBlock';
import { PagerBar, useClientPage } from './PagerBar';
import {
  amt,
  byDepartment,
  byEmployee,
  type ClaimRow,
  dateSpan,
  dmy,
  downloadClaimExcel,
  downloadClaimPdf,
  type ReportMode,
  type Totals,
  statusLabel,
  totalsOf
} from '../lib/claimReportExport';

interface Options {
  people: { user_id: number; name: string; code: string; designation: string; department: string; active: boolean }[];
  branches: string[];
  departments: string[];
  categories: string[];
  statuses: string[];
}

const STATUS_TONE: Record<string, string> = {
  Disbursed: 'bg-emerald-50 text-emerald-700',
  Approved: 'bg-blue-50 text-blue-700',
  InBill: 'bg-violet-50 text-violet-700',
  Pending: 'bg-amber-50 text-amber-800',
  Returned: 'bg-orange-50 text-orange-700',
  Rejected: 'bg-rose-50 text-rose-700'
};
const MODE_LABEL: Record<ReportMode, string> = { summary: 'Summary', details: 'Details', employee: 'Employee wise', department: 'Department wise' };
const STATUS_HINT: Record<string, string> = {
  Pending: 'Waiting for approval',
  Returned: 'Sent back to the employee',
  Approved: 'Approved, not on a bill yet',
  InBill: 'On a bill, not paid yet',
  Disbursed: 'Paid',
  Rejected: 'Rejected'
};

const monthStart = () => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1).toLocaleDateString('en-CA');
};
const today = () => new Date().toLocaleDateString('en-CA');

const Chip: React.FC<{ on: boolean; onClick: () => void; title?: string; children: React.ReactNode }> = ({ on, onClick, title, children }) => (
  <button
    type="button"
    aria-pressed={on}
    title={title}
    onClick={onClick}
    className={`px-2.5 py-1 rounded-full text-[11.5px] font-semibold border transition-colors ${on ? 'bg-violet-50 border-violet-300 text-violet-700' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
  >
    {children}
  </button>
);

const StatusPill: React.FC<{ s: string }> = ({ s }) => <span className={`text-[10.5px] font-bold px-1.5 py-0.5 rounded whitespace-nowrap ${STATUS_TONE[s] || 'bg-slate-100 text-slate-600'}`}>{statusLabel(s)}</span>;

export const ClaimReportPanel: React.FC<{ token: string }> = ({ token }) => {
  const auth = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
  const [opts, setOpts] = useState<Options | null>(null);
  const [optError, setOptError] = useState('');
  const [tab, setTab] = useState<'all' | 'one'>('all');
  const [userId, setUserId] = useState('');
  // Employees who left are only in the report when picked here.
  const [empStatus, setEmpStatus] = useState<'active' | 'inactive'>('active');
  const [branch, setBranch] = useState('');
  const [department, setDepartment] = useState('');
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [dateBy, setDateBy] = useState<'claim' | 'status'>('claim');
  const [statuses, setStatuses] = useState<Set<string>>(new Set());
  const [cats, setCats] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<ReportMode>('summary');
  const [sign, setSign] = useState(false);
  // What the server sent, and for which report: Summary and Details come one
  // page at a time (totals still cover every claim); Employee / Department
  // wise need every claim to add up, and draw a page of people.
  const [data, setData] = useState<{ mode: ReportMode; rows: ClaimRow[]; totals: Totals | null } | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [exporting, setExporting] = useState<'' | 'pdf' | 'excel'>('');

  useEffect(() => {
    fetch(apiUrl('/api/claim-report/options'), { headers: auth })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || 'Could not load the report options.');
        setOpts(d);
      })
      .catch((e) => setOptError(e.message));
  }, [auth]);

  const one = tab === 'one';
  // Employee wise / Department wise make no sense for one person.
  const effMode: ReportMode = one && (mode === 'department' || mode === 'employee') ? 'summary' : mode;

  const paged = effMode === 'summary' || effMode === 'details';
  const rows = data?.mode === effMode ? data.rows : null;

  const query = useMemo(() => {
    const q = new URLSearchParams({ from, to, date_by: dateBy, employee_status: empStatus });
    if (one) q.set('user_id', userId);
    else {
      if (branch) q.set('branch', branch);
      if (department) q.set('department', department);
    }
    if (statuses.size) q.set('statuses', [...statuses].join(','));
    if (cats.size) q.set('categories', [...cats].join(','));
    if (effMode === 'details') q.set('details', '1');
    return q.toString();
  }, [one, userId, empStatus, branch, department, from, to, dateBy, statuses, cats, effMode]);
  useEffect(() => setPage(1), [query]);
  const get = useCallback(
    async (q: string) => {
      const r = await fetch(apiUrl(`/api/claim-report?${q}`), { headers: auth });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Could not load the report.');
      return { rows: (Array.isArray(d.rows) ? d.rows : []) as ClaimRow[], totals: (d.totals || null) as Totals | null, page: Number(d.page) || 1 };
    },
    [auth]
  );
  // Only the newest request counts: a slower, older one must not put back the
  // previous filters or page.
  const asked = useRef(0);
  const load = useCallback(() => {
    const mine = ++asked.current;
    if (one && !userId) {
      setData(null);
      return;
    }
    if (!from || !to || from > to) {
      setError('Pick a date range (From – To).');
      return;
    }
    setLoading(true);
    setError('');
    get(paged ? `${query}&limit=${pageSize}&page=${page}` : query)
      .then((d) => {
        if (mine !== asked.current) return;
        setData({ mode: effMode, rows: d.rows, totals: d.totals });
        if (paged) setPage(d.page);
      })
      .catch((e) => mine === asked.current && setError(e.message))
      .finally(() => mine === asked.current && setLoading(false));
  }, [get, query, paged, page, pageSize, effMode, one, userId, from, to]);
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  const toggle = (set: Set<string>, v: string, fn: (s: Set<string>) => void) => {
    const n = new Set(set);
    if (n.has(v)) n.delete(v);
    else n.add(v);
    fn(n);
  };
  const pickEmpStatus = (v: 'active' | 'inactive') => {
    setEmpStatus(v);
    setUserId('');
    setDepartment('');
  };
  const reset = () => {
    if (empStatus !== 'active') pickEmpStatus('active');
    setBranch('');
    setDepartment('');
    setStatuses(new Set());
    setCats(new Set());
    setMode('summary');
    setSign(false);
    setDateBy('claim');
    setFrom(monthStart());
    setTo(today());
  };

  const people = (opts?.people || []).filter((p) => p.active === (empStatus === 'active'));
  const departments = [...new Set(people.map((p) => p.department.trim()).filter(Boolean))].sort();
  const person = opts?.people.find((p) => String(p.user_id) === userId);
  const meta: [string, string][] = [
    ...((one && person
      ? [
          ['Employee Name', person.name],
          ['Employee Code', person.code || '—'],
          ['Designation', person.designation || '—'],
          ['Department', person.department || '—']
        ]
      : [
          ['Branch', branch || 'All'],
          ['Department', department || 'All']
        ]) as [string, string][]),
    ['Employee Status', empStatus === 'active' ? 'Active' : 'Inactive'],
    ['Date range', `${dmy(from)} To ${dmy(to)} (${dateBy === 'claim' ? 'Claim Date' : 'Status change date'})`],
    ['Claim Category', cats.size ? [...cats].join(', ') : 'All Categories'],
    ['Claim Status', statuses.size ? [...statuses].map(statusLabel).join(', ') : 'All']
  ];
  const exportAs = async (kind: 'pdf' | 'excel') => {
    if (!rows?.length) return;
    // The PDF tab is opened now, at the click — one opened after an await is
    // blocked as a pop-up. The report is shown in it once built.
    const tab = kind === 'pdf' ? openPdfTabNow('Preparing the Claim Report…') : null;
    setExporting(kind);
    try {
      const spec = { mode: effMode, one, sign: sign && !one, meta, fileName: `Claim Report ${dmy(from)} to ${dmy(to)}${one && person ? ` — ${person.name}` : ''}` };
      // The screen may hold one page only: the file always has every claim.
      const all = paged && t.claims > rows.length ? (await get(query)).rows : rows;
      if (kind === 'pdf') await downloadClaimPdf(token, all, spec, tab);
      else downloadClaimExcel(all, spec, (await loadPdfCompany(token)).name);
    } catch (e) {
      tab?.close();
      setError((e as Error).message || 'Could not make the file.');
    } finally {
      setExporting('');
    }
  };

  const t = (rows && data?.totals) || totalsOf(rows || []);
  const top = useRef<HTMLElement>(null);
  const goTo = (n: number) => {
    setPage(n);
    top.current?.scrollIntoView({ block: 'start' });
  };
  const first = (page - 1) * pageSize;
  const bar = paged && t.claims > 25 && (
    <PagerBar
      page={page}
      pageSize={pageSize}
      total={t.claims}
      onPage={goTo}
      onPageSize={(n) => {
        setPageSize(n);
        goTo(1);
      }}
    />
  );
  const sel = 'w-full mt-1 px-2.5 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-400';
  const num = 'px-2 py-1.5 text-right tabular-nums whitespace-nowrap';
  const th = 'px-2 py-2 text-left whitespace-nowrap';
  const thn = 'px-2 py-2 text-right whitespace-nowrap';

  if (optError) return <p className="text-sm text-rose-600 p-6">{optError}</p>;
  if (!opts) return <LoadingBlock />;

  return (
    <div className="grid gap-4 xl:grid-cols-[340px_minmax(0,1fr)]">
      <section className="bg-white border border-slate-200 rounded-2xl p-4 h-fit" aria-label="Report filters">
        <div className="flex bg-slate-100 rounded-lg p-0.5 mb-3" role="group" aria-label="Who">
          {(
            [
              ['all', 'All Employees'],
              ['one', 'Specific Employee']
            ] as const
          ).map(([k, l]) => (
            <button
              key={k}
              type="button"
              aria-pressed={tab === k}
              onClick={() => setTab(k)}
              className={`flex-1 px-3 py-1.5 rounded-md text-xs font-semibold ${tab === k ? 'bg-white text-orange-600 shadow-sm' : 'text-slate-500'}`}
            >
              {l}
            </button>
          ))}
        </div>
        <label className="block text-xs font-semibold text-slate-700 mb-3">
          Employee status
          <select value={empStatus} onChange={(e) => pickEmpStatus(e.target.value as 'active' | 'inactive')} className={sel}>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
        </label>
        {one ? (
          <label className="block text-xs font-semibold text-slate-700">
            Employee <span className="text-rose-600">*</span>
            <SearchSelect value={userId} onChange={(e) => setUserId(e.target.value)} aria-label="Employee" className={sel}>
              <option value="">— Select employee —</option>
              {people.map((p) => (
                <option key={p.user_id} value={p.user_id}>
                  {[p.name, p.code, p.designation, p.department].filter(Boolean).join(' · ')}
                </option>
              ))}
            </SearchSelect>
          </label>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-xs font-semibold text-slate-700">
              Branch / Project
              <SearchSelect value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Branch" className={sel}>
                <option value="">All branches</option>
                {opts.branches.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </SearchSelect>
            </label>
            <label className="block text-xs font-semibold text-slate-700">
              Department
              <SearchSelect value={department} onChange={(e) => setDepartment(e.target.value)} aria-label="Department" className={sel}>
                <option value="">All departments</option>
                {departments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </SearchSelect>
            </label>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2 mt-3">
          <label className="block text-xs font-semibold text-slate-700">
            From <span className="text-rose-600">*</span>
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={sel} />
          </label>
          <label className="block text-xs font-semibold text-slate-700">
            To <span className="text-rose-600">*</span>
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={sel} />
          </label>
        </div>
        <label className="block text-xs font-semibold text-slate-700 mt-3">
          Date is <span className="text-rose-600">*</span>
          <select value={dateBy} onChange={(e) => setDateBy(e.target.value as any)} className={sel}>
            <option value="claim">Claim Date</option>
            <option value="status">Status change date</option>
          </select>
        </label>
        <p className="text-xs font-semibold text-slate-700 mt-3">
          Status <span className="font-normal text-slate-400">(none = all)</span>
        </p>
        <div className="flex flex-wrap gap-1.5 mt-1.5">
          {opts.statuses.map((s) => (
            <Chip key={s} on={statuses.has(s)} title={STATUS_HINT[s]} onClick={() => toggle(statuses, s, setStatuses)}>
              {statusLabel(s)}
            </Chip>
          ))}
        </div>
        <p className="text-xs font-semibold text-slate-700 mt-3">
          Category <span className="font-normal text-slate-400">(none = all)</span>
        </p>
        <div className="flex flex-wrap gap-1.5 mt-1.5 max-h-40 overflow-y-auto">
          {opts.categories.map((c) => (
            <Chip key={c} on={cats.has(c)} onClick={() => toggle(cats, c, setCats)}>
              {c}
            </Chip>
          ))}
        </div>
        <p className="text-xs font-semibold text-slate-700 mt-3">Report</p>
        <div className="grid grid-cols-2 gap-1.5 mt-1.5">
          {(
            [
              ['summary', 'Summary'],
              ['details', 'Details'],
              ...(one
                ? []
                : ([
                    ['employee', 'Employee wise'],
                    ['department', 'Department wise']
                  ] as const))
            ] as [ReportMode, string][]
          ).map(([k, l]) => (
            <button
              key={k}
              type="button"
              aria-pressed={effMode === k}
              onClick={() => setMode(k)}
              className={`flex-1 px-2 py-2 rounded-lg border text-xs font-semibold ${effMode === k ? 'border-violet-500 bg-violet-50 text-violet-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
            >
              {l}
            </button>
          ))}
        </div>
        {!one && effMode !== 'details' && (
          <label className="flex items-center gap-2 mt-3 text-sm text-slate-700">
            <input type="checkbox" checked={sign} onChange={(e) => setSign(e.target.checked)} /> Signature column
          </label>
        )}
        <div className="flex flex-wrap gap-2 mt-4">
          <button type="button" onClick={reset} className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border border-slate-200 rounded-lg text-slate-600 hover:bg-slate-50">
            <RotateCcw className="w-3.5 h-3.5" /> Reset
          </button>
          <button
            type="button"
            onClick={() => exportAs('pdf')}
            disabled={!rows?.length || exporting !== ''}
            className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-40"
          >
            <FileText className="w-3.5 h-3.5" /> {exporting === 'pdf' ? 'Preparing…' : 'PDF Report'}
          </button>
          <button
            type="button"
            onClick={() => exportAs('excel')}
            disabled={!rows?.length || exporting !== ''}
            className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" /> {exporting === 'excel' ? 'Preparing…' : 'Export to Excel'}
          </button>
        </div>
      </section>

      <section className="bg-white border border-slate-200 rounded-2xl p-4 min-w-0 h-fit scroll-mt-20 xl:sticky xl:top-20" aria-label="Claim Report" ref={top}>
        <div className="mb-3">
          <h3 className="text-sm font-bold text-slate-800">Claim Report — {MODE_LABEL[effMode]}</h3>
          <p className="text-[11.5px] text-slate-500">{meta.map(([k, v]) => `${k}: ${v}`).join(' · ')}</p>
        </div>
        <div className={`grid grid-cols-2 gap-2 mb-3 ${one ? 'sm:grid-cols-4' : 'sm:grid-cols-5'}`}>
          {(
            [
              ...(one ? [] : ([['Employees', String(t.employees)]] as const)),
              ['Claims', String(t.claims)],
              ['Claimed', `৳${amt(t.claim)}`],
              ['Approved', `৳${amt(t.approved)}`],
              ['Disbursed', `৳${amt(t.disbursed)}`]
            ] as const
          ).map(([k, v]) => (
            <div key={k} className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
              <p className="text-[11px] text-slate-500">{k}</p>
              <p className="text-base font-bold text-slate-800 tabular-nums">{v}</p>
            </div>
          ))}
        </div>
        {error ? (
          <p className="text-sm text-rose-600">{error}</p>
        ) : one && !userId ? (
          <p className="text-sm text-slate-400 text-center py-12">Pick an employee.</p>
        ) : !rows ? (
          <LoadingBlock />
        ) : !rows.length ? (
          <p className="text-sm text-slate-400 text-center py-12">No claim matches.</p>
        ) : effMode === 'details' ? (
          <>
          <div key={first} className={`space-y-3 ${BOX}`}>
            {rows.map((r) => (
              <div key={r.id} className="border border-slate-200 rounded-xl p-3">
                <p className="text-sm font-semibold text-slate-800 flex flex-wrap items-center gap-2">
                  Claim {r.claim_no} · {r.name} {r.code && <span className="text-xs font-normal text-slate-400">{r.code}</span>} <StatusPill s={r.status} />
                </p>
                <p className="text-xs text-slate-600 mt-1">
                  {[r.designation, r.department, `Created ${dmy(r.created)}`, `Claim date ${dmy(r.claim_date)}`, `Claim ৳${amt(r.claim_amount)}`, `Approved ৳${amt(r.approved_amount)}`, `Disbursed ৳${amt(r.disbursed_amount)}`]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                {r.description && <p className="text-xs text-slate-500 mt-0.5">{r.description}</p>}
                <div className="overflow-x-auto border border-slate-200 rounded-lg mt-2">
                  <table className="min-w-full text-xs">
                    <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider">
                      <tr>
                        <th className={th}>Category</th>
                        <th className={th}>Date</th>
                        <th className={thn}>Amount</th>
                        <th className={th}>Remarks</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(r.items?.length ? r.items : [{ category: r.category, date: r.claim_date, amount: r.claim_amount, description: '' }]).map((i, k) => (
                        <tr key={k}>
                          <td className="px-2 py-1.5">{i.category}</td>
                          <td className="px-2 py-1.5">{dmy(i.date)}</td>
                          <td className={num}>{amt(i.amount)}</td>
                          <td className="px-2 py-1.5 text-slate-500">{i.description || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {!!r.history?.length && (
                  <div className="overflow-x-auto border border-slate-200 rounded-lg mt-2">
                    <table className="min-w-full text-xs">
                      <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider">
                        <tr>
                          <th className={th}>#</th>
                          <th className={th}>Approver</th>
                          <th className={th}>Status</th>
                          <th className={th}>Date</th>
                          <th className={th}>Note</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {r.history.map((h, k) => (
                          <tr key={k}>
                            <td className="px-2 py-1.5">{k + 1}</td>
                            <td className="px-2 py-1.5">{h.approver}</td>
                            <td className="px-2 py-1.5 capitalize">{h.action}</td>
                            <td className="px-2 py-1.5">{dmy(h.date)}</td>
                            <td className="px-2 py-1.5 text-slate-500">{h.note || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className={BAR}>{bar}</div>
          </>
        ) : effMode === 'department' ? (
          <>
            <div className={`scroll-table overflow-x-auto border border-slate-200 rounded-xl mb-3 ${BOX}`}>
              <table className="min-w-full text-xs">
                <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider">
                  <tr>
                    <th className={th}>Sl</th>
                    <th className={th}>Department</th>
                    <th className={thn}>Employees</th>
                    <th className={thn}>Claims</th>
                    <th className={thn}>Claim Amount</th>
                    <th className={thn}>Approved Amount</th>
                    <th className={thn}>Disbursed Amount</th>
                    <th className={thn}>Remaining Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {byDepartment(rows).map(([g, list], i) => {
                    const d = totalsOf(list);
                    // Department wise shows the totals only; a click opens
                    // that department's people (a row each) right below it.
                    const open = folded.has(g);
                    return (
                      <React.Fragment key={g}>
                      <tr className="cursor-pointer hover:bg-orange-50/60" onClick={() => toggle(folded, g, setFolded)} aria-expanded={open} title={open ? 'Hide its employees' : 'Show its employees'}>
                        <td className="px-2 py-1.5">{i + 1}</td>
                        <td className="px-2 py-1.5 font-medium text-slate-800">
                          <span className="inline-block w-3 text-orange-600">{open ? '▾' : '▸'}</span> {g}
                        </td>
                        <td className={num}>{d.employees}</td>
                        <td className={num}>{d.claims}</td>
                        <td className={num}>{amt(d.claim)}</td>
                        <td className={num}>{amt(d.approved)}</td>
                        <td className={num}>{amt(d.disbursed)}</td>
                        <td className={num}>{amt(d.remaining)}</td>
                      </tr>
                      {open && (
                        <tr>
                          <td colSpan={8} className="bg-slate-50/70 px-3 py-2">
                            <EmployeeTable rows={list} sign={sign} />
                          </td>
                        </tr>
                      )}
                      </React.Fragment>
                    );
                  })}
                  <tr className="grand-total bg-slate-50 font-bold">
                    <td className="px-2 py-1.5" colSpan={2}>
                      Total
                    </td>
                    <td className={num}>{t.employees}</td>
                    <td className={num}>{t.claims}</td>
                    <td className={num}>{amt(t.claim)}</td>
                    <td className={num}>{amt(t.approved)}</td>
                    <td className={num}>{amt(t.disbursed)}</td>
                    <td className={num}>{amt(t.remaining)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-slate-400">Click a department to see its employees, one row each; click an employee to see their claims.</p>
          </>
        ) : effMode === 'employee' ? (
          <>
            <EmployeeTable tall rows={rows} sign={sign} grouped={new Set(rows.map((r) => r.department || 'No department')).size > 1} />
            <p className="text-[11px] text-slate-400 mt-2">Click an employee to see their claims.</p>
          </>
        ) : (
          <>
            <ClaimTable key={first} rows={rows} one={one} sign={sign && !one} first={first} totals={t} tall />
            <div className={BAR}>{bar}</div>
          </>
        )}
      </section>
    </div>
  );
};

// On a computer a long table scrolls inside its own box, so its column names, its
// Total and the sideways scrollbar are always on the screen (.scroll-table), clear of
// the round assistant / chat buttons in the corner; so is the pager (BAR).
const BOX = 'md:max-h-[max(20rem,calc(100dvh-27.5rem))] md:overflow-auto';
const BAR = 'md:pr-14';

// The claims as a table; `grouped` puts them under their department with a
// subtotal. One page of a longer list: `first` claims come before it and
// `totals` are the whole list's.
const ClaimTable: React.FC<{ rows: ClaimRow[]; one: boolean; sign: boolean; grouped?: boolean; folded?: Set<string>; onFold?: (g: string) => void; first?: number; totals?: Totals; tall?: boolean }> = ({ rows, one, sign, grouped, folded, onFold, first = 0, totals, tall }) => {
  const num = 'px-2 py-1.5 text-right tabular-nums whitespace-nowrap';
  const th = 'px-2 py-2 text-left whitespace-nowrap';
  const thn = 'px-2 py-2 text-right whitespace-nowrap';
  const lead = one ? 7 : grouped ? 7 : 8;
  const cols = lead + 4 + (sign ? 1 : 0);
  const line = (r: ClaimRow, i: number) => (
    <tr key={r.id}>
      <td className="px-2 py-1.5">{first + i + 1}</td>
      {!one && (
        <td className="px-2 py-1.5 whitespace-nowrap">
          {r.name}
          {r.code && <span className="block text-[10px] text-slate-400">{r.code}</span>}
        </td>
      )}
      {!one && (
        <td className="px-2 py-1.5">
          {r.designation}
          {!grouped && r.department && <span className="block text-[10px] text-slate-500">{r.department}</span>}
        </td>
      )}
      <td className="px-2 py-1.5 whitespace-nowrap">
        {r.claim_no}
        {!one && !grouped && <span className="block text-[10px] text-slate-500">{dmy(r.created)}</span>}
      </td>
      {one && <td className="px-2 py-1.5 whitespace-nowrap">{dmy(r.created)}</td>}
      <td className="px-2 py-1.5">{r.category}</td>
      {!grouped && <td className="px-2 py-1.5 text-slate-600 min-w-[140px]">{r.description || '—'}</td>}
      <td className="px-2 py-1.5 whitespace-nowrap">{dmy(r.claim_date)}</td>
      <td className="px-2 py-1.5">
        <StatusPill s={r.status} />
      </td>
      <td className={num}>{amt(r.claim_amount)}</td>
      <td className={num}>{amt(r.approved_amount)}</td>
      <td className={num}>{amt(r.disbursed_amount)}</td>
      <td className={num}>{r.remaining_amount ? amt(r.remaining_amount) : '—'}</td>
      {sign && <td className="px-2 py-1.5 min-w-[90px]" />}
    </tr>
  );
  const totalRow = (label: string, list: ClaimRow[], key: string, strong = false) => {
    const t = (strong && totals) || totalsOf(list);
    return (
      <tr key={key} className={`bg-slate-50 ${strong ? 'grand-total font-extrabold' : 'font-bold'}`}>
        <td className="px-2 py-1.5" colSpan={lead}>
          {label}
        </td>
        <td className={num}>{amt(t.claim)}</td>
        <td className={num}>{amt(t.approved)}</td>
        <td className={num}>{amt(t.disbursed)}</td>
        <td className={num}>{amt(t.remaining)}</td>
        {sign && <td />}
      </tr>
    );
  };
  return (
    <div className={`overflow-x-auto border border-slate-200 rounded-xl ${tall ? `scroll-table ${BOX}` : ''}`}>
      <table className="min-w-full text-xs">
        <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider">
          <tr>
            <th className={th}>Sl</th>
            {!one && <th className={th}>Employee</th>}
            {!one && <th className={th}>{grouped ? 'Designation' : <>Designation<span className="block font-medium normal-case tracking-normal">Department</span></>}</th>}
            <th className={th}>{one || grouped ? 'Claim No.' : <>Claim No.<span className="block font-medium normal-case tracking-normal">Created</span></>}</th>
            {one && <th className={th}>Created</th>}
            <th className={th}>Category</th>
            {!grouped && <th className={th}>Description</th>}
            <th className={th}>Claim Date</th>
            <th className={th}>Status</th>
            <th className={thn}>Claim</th>
            <th className={thn}>Approved</th>
            <th className={thn}>Disbursed</th>
            <th className={thn}>Remaining</th>
            {sign && <th className={th}>Signature</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {grouped
            ? byDepartment(rows).flatMap(([g, list]) => {
                const t = totalsOf(list);
                const isFolded = !!folded?.has(g);
                return [
                  <tr key={`h-${g}`} className="bg-orange-50 cursor-pointer" onClick={() => onFold?.(g)} aria-expanded={!isFolded}>
                    <td colSpan={cols} className="px-3 py-2 border-l-4 border-orange-500">
                      <span className="font-bold text-orange-700 text-[13px]">
                        {isFolded ? '▸' : '▾'} {g}
                      </span>
                      <span className="float-right text-[11.5px] text-slate-700">
                        {t.employees} employee{t.employees === 1 ? '' : 's'} · {t.claims} claim{t.claims === 1 ? '' : 's'} · Disbursed ৳{amt(t.disbursed)}
                      </span>
                    </td>
                  </tr>,
                  ...(isFolded ? [] : list.map(line)),
                  totalRow(`${g} total`, list, `t-${g}`)
                ];
              })
            : rows.map(line)}
          {totalRow(grouped ? 'Grand total' : totals && totals.claims > rows.length ? `Total (all ${totals.claims.toLocaleString()} claims)` : 'Total', rows, 'grand', true)}
        </tbody>
      </table>
    </div>
  );
};

// People one row each (their claims added up); a click opens that person's
// claims below the row. `grouped` puts them under their department with a
// subtotal.
const EmployeeTable: React.FC<{ rows: ClaimRow[]; sign: boolean; grouped?: boolean; tall?: boolean }> = ({ rows, sign, grouped, tall }) => {
  const [open, setOpen] = useState<Set<number>>(new Set());
  const num = 'px-2 py-1.5 text-right tabular-nums whitespace-nowrap';
  const th = 'px-2 py-2 text-left whitespace-nowrap';
  const thn = 'px-2 py-2 text-right whitespace-nowrap';
  const cols = 11 + (sign ? 1 : 0);
  const flip = (id: number) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const people = (n: number) => `${n} employee${n === 1 ? '' : 's'}`;
  const totalRow = (label: string, list: ClaimRow[], key: string, strong = false) => {
    const t = totalsOf(list);
    return (
      <tr key={key} className={`bg-slate-50 ${strong ? 'grand-total font-extrabold' : 'font-bold'}`}>
        <td className="px-2 py-1.5" colSpan={3}>
          {label} ({people(t.employees)})
        </td>
        <td className={num}>{t.claims}</td>
        <td colSpan={3} />
        <td className={num}>{amt(t.claim)}</td>
        <td className={num}>{amt(t.approved)}</td>
        <td className={num}>{amt(t.disbursed)}</td>
        <td className={num}>{amt(t.remaining)}</td>
        {sign && <td />}
      </tr>
    );
  };
  // Everyone in order, then one page of them. A department that runs over two
  // pages has its name on both and its subtotal after its last person.
  const everyone = useMemo(
    () =>
      (grouped ? byDepartment(rows) : ([['', rows]] as [string, ClaimRow[]][])).flatMap(([g, list]) => {
        const all = byEmployee(list);
        return all.map((e, i) => ({ g, list, e, i, last: i === all.length - 1 }));
      }),
    [rows, grouped]
  );
  const { rows: shown, bar } = useClientPage(everyone, rows);
  const line = (e: ReturnType<typeof byEmployee>[number], i: number) => {
      const isOpen = open.has(e.user_id);
      return [
        <tr key={`e-${e.user_id}`} className="cursor-pointer hover:bg-orange-50/60" onClick={() => flip(e.user_id)} aria-expanded={isOpen} title={isOpen ? 'Hide the claims' : 'Show the claims'}>
          <td className="px-2 py-1.5">{i + 1}</td>
          <td className="px-2 py-1.5 whitespace-nowrap">
            <span className="inline-block w-3 text-orange-600">{isOpen ? '▾' : '▸'}</span> <span className="font-medium text-slate-800">{e.name}</span>
            {e.code && <span className="block pl-4 text-[10px] text-slate-400">{e.code}</span>}
          </td>
          <td className="px-2 py-1.5">{e.designation}</td>
          <td className={num}>{e.claims}</td>
          <td className="px-2 py-1.5 whitespace-nowrap">{dateSpan(e)}</td>
          <td className="px-2 py-1.5 text-slate-600 min-w-[120px]">{e.categories}</td>
          <td className="px-2 py-1.5">
            <div className="flex flex-wrap gap-1">
              {e.statuses.map(([s, n]) => (
                <span key={s} className={`text-[10.5px] font-bold px-1.5 py-0.5 rounded whitespace-nowrap ${STATUS_TONE[s] || 'bg-slate-100 text-slate-600'}`}>
                  {n} {statusLabel(s)}
                </span>
              ))}
            </div>
          </td>
          <td className={num}>{amt(e.claim)}</td>
          <td className={num}>{amt(e.approved)}</td>
          <td className={num}>{amt(e.disbursed)}</td>
          <td className={num}>{e.remaining ? amt(e.remaining) : '—'}</td>
          {sign && <td className="px-2 py-1.5 min-w-[90px]" />}
        </tr>,
        ...(isOpen
          ? [
              <tr key={`c-${e.user_id}`}>
                <td colSpan={cols} className="bg-slate-50/70 px-3 py-2">
                  <ClaimTable rows={e.rows} one sign={false} />
                </td>
              </tr>
            ]
          : [])
      ];
    };
  return (
    <>
    <div key={shown[0] ? `${shown[0].g}-${shown[0].e.user_id}` : ''} className={`overflow-x-auto border border-slate-200 rounded-xl ${tall ? `scroll-table ${BOX}` : ''}`}>
      <table className="min-w-full text-xs">
        <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider">
          <tr>
            <th className={th}>Sl</th>
            <th className={th}>Employee</th>
            <th className={th}>Designation</th>
            <th className={thn}>Claims</th>
            <th className={th}>Claim dates</th>
            <th className={th}>Categories</th>
            <th className={th}>Status</th>
            <th className={thn}>Claim</th>
            <th className={thn}>Approved</th>
            <th className={thn}>Disbursed</th>
            <th className={thn}>Remaining</th>
            {sign && <th className={th}>Signature</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {shown.flatMap(({ g, list, e, i, last }, k) => [
            ...(grouped && (k === 0 || shown[k - 1].g !== g)
              ? [
                  <tr key={`h-${g}`} className="bg-orange-50">
                    <td colSpan={cols} className="px-3 py-2 border-l-4 border-orange-500 font-bold text-orange-700 text-[13px]">
                      {g}
                    </td>
                  </tr>
                ]
              : []),
            ...line(e, i),
            ...(grouped && last ? [totalRow(`Subtotal — ${g}`, list, `t-${g}`)] : [])
          ])}
          {totalRow(grouped ? 'Grand Total' : 'Total', rows, 'grand', true)}
        </tbody>
      </table>
    </div>
    <div className={BAR}>{bar}</div>
    </>
  );
};
