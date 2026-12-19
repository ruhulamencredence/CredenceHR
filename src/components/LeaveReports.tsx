/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Leave Manage -> Reports (19 Dec 2026): Employee Leave Balance, Employee
// Leave Analysis, Leave Summary and Approver History, each with PDF (the
// company's standard report layout) and Excel. Each report is its own
// explicit-only Leave Manage layer (report_balance, report_analysis,
// report_summary, report_approver — LEAVE_REPORT_LAYER_KEYS in types.ts);
// the API checks the same layer (LeaveReportRoutes.ts).

import React, { useEffect, useMemo, useState } from 'react';
import jsPDF from '../lib/jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import { FileDown, FileSpreadsheet, RotateCcw, SlidersHorizontal, Search } from 'lucide-react';
import { User, LeaveReportLayerKey } from '../types';
import { apiUrl } from '../lib/api';
import { finalizePdfPageNumbers } from '../lib/pdfLetterhead';
import { drawStandardHeader, loadPdfCompany, standardTable } from '../lib/pdfStandard';
import { openPdfTabNow, savePdfCrossPlatform, saveWorkbookCrossPlatform, showPdfInTab } from '../lib/saveFile';
import { personLabel } from '../lib/personLabel';
import { SearchSelect } from './Combobox';
import { LoadingBlock } from './LoadingBlock';

const TABS: { key: LeaveReportLayerKey; label: string }[] = [
  { key: 'report_balance', label: 'Employee Leave Balance' },
  { key: 'report_analysis', label: 'Leave Analysis' },
  { key: 'report_summary', label: 'Leave Summary' },
  { key: 'report_approver', label: 'Approver History' }
];

/** The report tabs this account may open (Superadmin: all). */
export function leaveReportTabs(user: User): LeaveReportLayerKey[] {
  if (user.role === 'superadmin') return TABS.map((t) => t.key);
  if (!user.can_manage_leave) return [];
  const layers = user.module_permission_layers?.leave_manage || [];
  return TABS.map((t) => t.key).filter((k) => layers.includes(k));
}

interface Person {
  user_id: number;
  name: string;
  employee_code: string;
  designation: string;
  department: string;
  division: string;
  branch: string;
  joining_date: string | null;
  job_status: string;
  active: boolean;
}
interface Options {
  people: Person[];
  types: { key: string; label: string }[];
  groups: string[];
  years: number[];
  current_year: { start: string; end: string; label: number };
  branches: string[];
  divisions: string[];
  departments: string[];
  designations: string[];
}

const dmy = (s: string | null | undefined) => (s ? `${s.slice(8, 10)}-${s.slice(5, 7)}-${s.slice(0, 4)}` : '');
const dt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Dhaka' }) : '—');
const n = (v: number | null | undefined) => (v === null || v === undefined ? '—' : String(Math.round(v * 100) / 100));
const signed = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v > 0 ? `+${n(v)}` : n(v));
const hrs = (h: number | null | undefined) => (h === null || h === undefined ? '—' : h >= 48 ? `${Math.round(h / 24)} days` : `${Math.round(h * 10) / 10} h`);

const fieldCls = 'w-full px-3 py-2.5 text-sm border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-violet-500';
const btn = 'inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 rounded-full text-sm font-semibold transition-colors disabled:opacity-50';

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <label className="flex flex-col gap-1.5 text-xs font-semibold text-slate-600 min-w-0">
    {label}
    {children}
  </label>
);

async function getJson(token: string, path: string, params: Record<string, string>) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v !== undefined)).toString();
  const r = await fetch(apiUrl(`${path}${qs ? `?${qs}` : ''}`), { headers: { Authorization: `Bearer ${token}` } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Could not load the report.');
  return d;
}

// PDF: in a new tab on the web (opened before the work, so pop-up blockers
// allow it), saved/shared on the phone app.
async function outputPdf(build: () => Promise<any>, fileName: string) {
  const w = openPdfTabNow();
  try {
    const doc = await build();
    finalizePdfPageNumbers(doc);
    if (w) showPdfInTab(w, doc, fileName);
    else await savePdfCrossPlatform(doc, fileName);
  } catch (e) {
    w?.close();
    throw e;
  }
}

// ---- shared filter block (Branch, Division, Department, Designation) ------
interface OrgFilter {
  branch: string;
  division: string;
  department: string;
  designation: string;
  inactive: boolean;
}
const NO_ORG: OrgFilter = { branch: '', division: '', department: '', designation: '', inactive: false };

const AdvancedFilter: React.FC<{ opt: Options; value: OrgFilter; onChange: (v: OrgFilter) => void; extra?: React.ReactNode }> = ({ opt, value, onChange, extra }) => {
  const pick = (k: keyof OrgFilter, list: string[], label: string) => (
    <Field label={label}>
      <SearchSelect value={value[k] as string} onChange={(e) => onChange({ ...value, [k]: e.target.value })} className={fieldCls} aria-label={label}>
        <option value="">All</option>
        {list.map((x) => (
          <option key={x} value={x}>
            {x}
          </option>
        ))}
      </SearchSelect>
    </Field>
  );
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 p-3 rounded-2xl border border-dashed border-violet-200 bg-violet-50/40">
      {pick('branch', opt.branches, 'Branch')}
      {pick('division', opt.divisions, 'Division')}
      {pick('department', opt.departments, 'Department')}
      {pick('designation', opt.designations, 'Designation')}
      {extra}
      <label className="flex items-center gap-2 text-sm text-slate-700 lg:col-span-5">
        <input type="checkbox" checked={value.inactive} onChange={(e) => onChange({ ...value, inactive: e.target.checked })} className="w-4 h-4 accent-violet-600" />
        Include people who have left
      </label>
    </div>
  );
};

const orgParams = (o: OrgFilter) => ({ branch: o.branch, division: o.division, department: o.department, designation: o.designation, inactive: o.inactive ? '1' : '' });
const orgLines = (o: OrgFilter): [string, string][] =>
  ([['Branch', o.branch], ['Division', o.division], ['Department', o.department], ['Designation', o.designation]] as [string, string][]).filter(([, v]) => v);

const PersonPicker: React.FC<{ opt: Options; value: string; onChange: (v: string) => void; label?: string; placeholder?: string }> = ({ opt, value, onChange, label = 'Select Employee', placeholder = '— Everyone —' }) => (
  <Field label={label}>
    <SearchSelect value={value} onChange={(e) => onChange(e.target.value)} className={fieldCls} aria-label={label}>
      <option value="">{placeholder}</option>
      {opt.people.map((p) => (
        <option key={p.user_id} value={String(p.user_id)}>
          {personLabel(p)}
          {p.active ? '' : ' (left)'}
        </option>
      ))}
    </SearchSelect>
  </Field>
);

const Actions: React.FC<{ busy: boolean; onShow: () => void; onReset: () => void; onPdf: () => void; onExcel: () => void; canExport: boolean; advOpen?: boolean; onAdv?: () => void }> = ({ busy, onShow, onReset, onPdf, onExcel, canExport, advOpen, onAdv }) => (
  <div className="flex flex-wrap items-center gap-2">
    {onAdv && (
      <button type="button" onClick={onAdv} className={`${btn} bg-slate-700 text-white hover:bg-slate-800`} aria-expanded={advOpen}>
        <SlidersHorizontal className="w-4 h-4" /> Advanced Filter
      </button>
    )}
    <div className="flex-1" />
    <button type="button" onClick={onReset} className={`${btn} text-violet-700 bg-violet-50 hover:bg-violet-100`}>
      <RotateCcw className="w-4 h-4" /> Reset
    </button>
    <button type="button" onClick={onShow} disabled={busy} className={`${btn} border border-slate-200 bg-white text-slate-800 hover:bg-slate-50`}>
      <Search className="w-4 h-4" /> Show
    </button>
    <button type="button" onClick={onPdf} disabled={busy || !canExport} className={`${btn} bg-violet-600 text-white hover:bg-violet-700`}>
      <FileDown className="w-4 h-4" /> PDF Report
    </button>
    <button type="button" onClick={onExcel} disabled={busy || !canExport} className={`${btn} bg-emerald-700 text-white hover:bg-emerald-800`}>
      <FileSpreadsheet className="w-4 h-4" /> Export to Excel
    </button>
  </div>
);

const Card: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className = '' }) => (
  <section className={`bg-white rounded-3xl border border-slate-200 shadow-sm ${className}`}>{children}</section>
);
const Empty: React.FC<{ text: string }> = ({ text }) => <p className="p-8 text-center text-sm text-slate-500">{text}</p>;
const ErrorLine: React.FC<{ text: string }> = ({ text }) => (text ? <p className="text-sm text-rose-700 bg-rose-50 rounded-xl px-3 py-2">{text}</p> : null);
const th = 'px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500 whitespace-nowrap';
const thr = `${th} text-right`;
const td = 'px-3 py-2.5 align-top';
const tdr = `${td} text-right tabular-nums`;

// ---------------------------------------------------------------------------
// 1. Employee Leave Balance
// ---------------------------------------------------------------------------
type GroupBy = 'branch' | 'division' | 'department' | 'designation' | '';
const GROUP_LABEL: Record<string, string> = { branch: 'Branch', division: 'Division', department: 'Department', designation: 'Designation' };

const BalanceReport: React.FC<{ token: string; opt: Options }> = ({ token, opt }) => {
  const blank = { user: '', group: '', type: '', year: String(opt.current_year.label), noGroup: false, groupBy: 'branch' as GroupBy };
  const [f, setF] = useState(blank);
  const [org, setOrg] = useState<OrgFilter>(NO_ORG);
  const [adv, setAdv] = useState(false);
  const [data, setData] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    setBusy(true);
    setError('');
    try {
      setData(await getJson(token, '/api/leave-reports/balance', { user_id: f.user, group: f.group, type: f.type, year: f.year, no_group: f.noGroup ? '1' : '', ...orgParams(org) }));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Rows grouped (Branch…) then by person.
  const groups = useMemo(() => {
    const rows: any[] = data?.rows || [];
    const by = new Map<string, Map<number, any[]>>();
    for (const r of rows) {
      const g = f.groupBy ? r[f.groupBy] || `No ${GROUP_LABEL[f.groupBy]}` : '';
      if (!by.has(g)) by.set(g, new Map());
      const m = by.get(g)!;
      m.set(r.user_id, [...(m.get(r.user_id) || []), r]);
    }
    return [...by.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [data, f.groupBy]);
  const live = !!data?.live;
  const sum = (rows: any[], k: string) => rows.reduce((s, r) => s + (Number(r[k]) || 0), 0);
  const title = `Employee Leave Balance Report (For The Year Of : ${data?.year || f.year})`;
  const lines = (): [string, string][] => {
    const p = opt.people.find((x) => String(x.user_id) === f.user);
    return [
      ...(p ? ([['Employee', personLabel(p)]] as [string, string][]) : []),
      ...(f.group ? ([['Leave Group', f.group]] as [string, string][]) : []),
      ...(f.type ? ([['Leave Type', opt.types.find((t) => t.key === f.type)?.label || f.type]] as [string, string][]) : []),
      ...orgLines(org),
      ...(!live && data?.snapshot ? ([['Source', `Snapshot taken ${dmy(String(data.snapshot.created_at).slice(0, 10))}`]] as [string, string][]) : [])
    ];
  };
  const head = live
    ? ['Employee Code', 'Employee Name', 'Designation', 'Leave Group', 'Leave Type', 'Allowed', 'Carried', 'Adjustment', 'Taken', 'Pending', 'Balance']
    : ['Employee Code', 'Employee Name', 'Designation', 'Leave Group', 'Leave Type', 'Taken', 'Closing Balance'];
  const cells = (r: any, first: boolean) => {
    const who = first ? [r.employee_code, r.name, r.designation, r.group || '—'] : ['', '', '', ''];
    return live ? [...who, r.type_label, n(r.allowed), n(r.carried), signed(r.adjustment), n(r.taken), n(r.pending), n(r.balance)] : [...who, r.type_label, n(r.taken), n(r.balance)];
  };

  const pdf = () =>
    outputPdf(async () => {
      const co = await loadPdfCompany(token);
      const doc = new jsPDF({ orientation: live ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' });
      const y = drawStandardHeader(doc, co, title, lines());
      const body: any[] = [];
      for (const [g, people] of groups) {
        if (f.groupBy) body.push([{ content: `${GROUP_LABEL[f.groupBy]}: ${g}`, colSpan: head.length, styles: { fontStyle: 'bold', fillColor: [255, 241, 230] } }]);
        for (const rows of people.values()) rows.forEach((r, i) => body.push(cells(r, i === 0)));
      }
      autoTable(doc, { ...standardTable(y), head: [head], body, columnStyles: Object.fromEntries(head.map((_, i) => [i, i >= 5 ? { halign: 'right' } : {}])) });
      return doc;
    }, `leave-balance-${data?.year || f.year}.pdf`).catch((e) => setError(e.message || 'Could not make the PDF.'));

  const excel = () => {
    const aoa: any[][] = [[title], ...lines().map(([k, v]) => [`${k}: ${v}`]), [], f.groupBy ? [GROUP_LABEL[f.groupBy], ...head] : head];
    for (const [g, people] of groups) for (const rows of people.values()) rows.forEach((r) => aoa.push([...(f.groupBy ? [g] : []), ...cells(r, true).map((c) => (c === '—' ? '' : c))]));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Leave Balance');
    void saveWorkbookCrossPlatform(wb, `leave-balance-${data?.year || f.year}.xlsx`);
  };

  return (
    <div className="flex flex-col gap-4">
      <Card className="p-5 flex flex-col gap-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <PersonPicker opt={opt} value={f.user} onChange={(v) => setF({ ...f, user: v })} />
          <Field label="Leave Group">
            <SearchSelect value={f.group} onChange={(e) => setF({ ...f, group: e.target.value })} className={fieldCls} aria-label="Leave Group">
              <option value="">All groups</option>
              {opt.groups.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </SearchSelect>
          </Field>
          <Field label="Leave Type">
            <SearchSelect value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} className={fieldCls} aria-label="Leave Type">
              <option value="">All types</option>
              {opt.types.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </SearchSelect>
          </Field>
          <Field label="Year *">
            <SearchSelect value={f.year} onChange={(e) => setF({ ...f, year: e.target.value })} className={fieldCls} aria-label="Year">
              {opt.years.map((y) => (
                <option key={y} value={String(y)}>
                  {y}
                  {y === opt.current_year.label ? ' (live)' : ' (snapshot)'}
                </option>
              ))}
            </SearchSelect>
          </Field>
        </div>
        {adv && (
          <AdvancedFilter
            opt={opt}
            value={org}
            onChange={setOrg}
            extra={
              <Field label="Group by">
                <select value={f.groupBy} onChange={(e) => setF({ ...f, groupBy: e.target.value as GroupBy })} className={fieldCls}>
                  <option value="branch">Branch</option>
                  <option value="division">Division</option>
                  <option value="department">Department</option>
                  <option value="designation">Designation</option>
                  <option value="">No grouping</option>
                </select>
              </Field>
            }
          />
        )}
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={f.noGroup} onChange={(e) => setF({ ...f, noGroup: e.target.checked })} className="w-4 h-4 accent-violet-600" />
          Show employees with no leave group
        </label>
        <Actions busy={busy} advOpen={adv} onAdv={() => setAdv((v) => !v)} onShow={load} onReset={() => { setF(blank); setOrg(NO_ORG); }} onPdf={pdf} onExcel={excel} canExport={!!data?.rows?.length} />
        <ErrorLine text={error} />
      </Card>
      <Card className="overflow-x-auto">
        {busy && !data ? (
          <LoadingBlock />
        ) : !data?.rows?.length ? (
          <Empty text={data && !data.live && !data.snapshot ? `No snapshot was kept for ${data.year}, so its balances can't be shown.` : 'Nothing to show for these filters.'} />
        ) : (
          <table className="w-full text-sm min-w-[900px]">
            <thead className="border-b border-slate-200">
              <tr>
                <th className={th}>Employee</th>
                <th className={th}>Leave Group</th>
                <th className={th}>Leave Type</th>
                {live && <th className={thr}>Allowed</th>}
                {live && <th className={thr}>Carried</th>}
                {live && <th className={thr}>Adjustment</th>}
                <th className={thr}>Taken</th>
                {live && <th className={thr}>Pending</th>}
                <th className={thr}>{live ? 'Balance' : 'Closing Balance'}</th>
              </tr>
            </thead>
            <tbody>
              {groups.map(([g, people]) => {
                const all = [...people.values()].flat();
                return (
                  <React.Fragment key={g || 'all'}>
                    {f.groupBy && (
                      <tr>
                        <td colSpan={live ? 9 : 5} className="px-3 py-2 bg-violet-50 text-violet-900 font-semibold">
                          {GROUP_LABEL[f.groupBy]}: {g} · {people.size} {people.size === 1 ? 'employee' : 'employees'}
                        </td>
                      </tr>
                    )}
                    {[...people.values()].map((rows) =>
                      rows.map((r, i) => (
                        <tr key={`${r.user_id}-${r.type_key}`} className={i === 0 ? 'border-t border-slate-100' : ''}>
                          {i === 0 && (
                            <td className={td} rowSpan={rows.length}>
                              <div className="font-semibold">{r.name}</div>
                              <div className="text-xs text-slate-500">{[r.employee_code, r.designation].filter(Boolean).join(' · ')}</div>
                            </td>
                          )}
                          {i === 0 && (
                            <td className={td} rowSpan={rows.length}>
                              {r.group || <span className="text-slate-400">—</span>}
                            </td>
                          )}
                          <td className={td}>{r.type_label}</td>
                          {live && <td className={tdr}>{n(r.allowed)}</td>}
                          {live && <td className={tdr}>{n(r.carried)}</td>}
                          {live && <td className={`${tdr} ${r.adjustment ? 'text-violet-700 font-semibold' : ''}`}>{signed(r.adjustment)}</td>}
                          <td className={tdr}>{n(r.taken)}</td>
                          {live && <td className={`${tdr} ${r.pending ? 'text-amber-700' : ''}`}>{n(r.pending)}</td>}
                          <td className={`${tdr} font-semibold ${r.balance <= 1 && r.type_key !== 'leave_without_pay' ? 'text-rose-700' : ''}`}>{n(r.balance)}</td>
                        </tr>
                      ))
                    )}
                    {f.groupBy && (
                      <tr className="border-t-2 border-violet-100 bg-slate-50 font-semibold">
                        <td className={td} colSpan={3}>
                          {g} total
                        </td>
                        {live && <td className={tdr}>{n(sum(all, 'allowed'))}</td>}
                        {live && <td className={tdr}>{n(sum(all, 'carried'))}</td>}
                        {live && <td className={tdr}>{signed(sum(all, 'adjustment'))}</td>}
                        <td className={tdr}>{n(sum(all, 'taken'))}</td>
                        {live && <td className={tdr}>{n(sum(all, 'pending'))}</td>}
                        <td className={tdr}>{n(sum(all, 'balance'))}</td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
      <p className="text-xs text-slate-500 px-1">
        {live
          ? 'Balance = Allowed + Carried + Adjustment − Taken − Pending. Allowed comes from the Leave Group (Balance Workflow); Adjustment is what changed outside it (by hand, Joiner & Probation rules, monthly accrual).'
          : 'A past year comes from the snapshot kept at its end: what was taken and the balance left. Years before snapshots began cannot be shown.'}
      </p>
    </div>
  );
};

// ---------------------------------------------------------------------------
// 2. Employee Leave Analysis
// ---------------------------------------------------------------------------
const AnalysisReport: React.FC<{ token: string; opt: Options; initialUser?: string }> = ({ token, opt, initialUser = '' }) => {
  const blank = { user: initialUser, from: opt.current_year.start, to: opt.current_year.end, type: '', status: 'approved' };
  const [f, setF] = useState(blank);
  const [org, setOrg] = useState<OrgFilter>(NO_ORG);
  const [adv, setAdv] = useState(false);
  const [data, setData] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = async () => {
    setBusy(true);
    setError('');
    try {
      setData(await getJson(token, '/api/leave-reports/analysis', { user_id: f.user, from: f.from, to: f.to, type: f.type, status: f.status || 'all', ...orgParams(org) }));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const title = `Leave Analysis Report (${dmy(data?.from || f.from)} To ${dmy(data?.to || f.to)})`;
  const people: any[] = data?.people || [];
  const appHead = ['Leave Type', 'Apply Date', 'From Date', 'To Date', 'Duration', 'Remarks', 'Approved by', 'Status'];
  // (The PDF's font has no arrow, so exports list the approvers with commas.)
  const appRow = (a: any) => [a.type_label, dmy(a.apply_date), dmy(a.from), dmy(a.to), n(a.days), a.remarks, a.approved_by.join(', ') || '-', a.status_label];

  const pdf = () =>
    outputPdf(async () => {
      const co = await loadPdfCompany(token);
      const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      let y = drawStandardHeader(doc, co, title, orgLines(org));
      people.forEach((p, i) => {
        if (i > 0) {
          doc.addPage();
          y = 16;
        }
        doc.setFontSize(9);
        doc.setFont('helvetica', 'bold');
        doc.text(`Branch: ${p.branch || '—'}`, 10, y);
        autoTable(doc, {
          ...standardTable(y + 2),
          body: [
            ['Employee Id', p.employee_code || '—', 'Designation', p.designation || '—'],
            ['Employee Name', p.name, 'Branch', p.branch || '—'],
            ['Join Date', dmy(p.joining_date) || '—', 'Division', p.division || '—'],
            ['Job Status', p.active ? p.job_status || 'Active' : 'Left', 'Department', p.department || '—']
          ],
          columnStyles: { 0: { fontStyle: 'bold' }, 2: { fontStyle: 'bold' } }
        });
        y = (doc as any).lastAutoTable.finalY + 4;
        autoTable(doc, {
          ...standardTable(y),
          head: [appHead],
          body: p.applications.length ? p.applications.map(appRow) : [[{ content: 'No leave in this period.', colSpan: appHead.length }]],
          columnStyles: { 4: { halign: 'right' }, 5: { cellWidth: 60 } }
        });
        y = (doc as any).lastAutoTable.finalY + 8;
      });
      return doc;
    }, `leave-analysis-${f.from}-${f.to}.pdf`).catch((e) => setError(e.message || 'Could not make the PDF.'));

  const excel = () => {
    const aoa: any[][] = [[title], [], ['Employee Id', 'Employee Name', 'Designation', 'Branch', 'Division', 'Department', 'Join Date', ...appHead]];
    for (const p of people) for (const a of p.applications) aoa.push([p.employee_code, p.name, p.designation, p.branch, p.division, p.department, dmy(p.joining_date), ...appRow(a)]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Leave Analysis');
    void saveWorkbookCrossPlatform(wb, `leave-analysis-${f.from}-${f.to}.xlsx`);
  };

  return (
    <div className="flex flex-col gap-4">
      <Card className="p-5 flex flex-col gap-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="lg:col-span-2">
            <PersonPicker opt={opt} value={f.user} onChange={(v) => setF({ ...f, user: v })} />
          </div>
          <Field label="From *">
            <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} className={fieldCls} />
          </Field>
          <Field label="To *">
            <input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} className={fieldCls} />
          </Field>
          <Field label="Leave Type">
            <SearchSelect value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} className={fieldCls} aria-label="Leave Type">
              <option value="">All types</option>
              {opt.types.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </SearchSelect>
          </Field>
        </div>
        {adv && (
          <AdvancedFilter
            opt={opt}
            value={org}
            onChange={setOrg}
            extra={
              <Field label="Status">
                <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} className={fieldCls}>
                  <option value="approved">Approved</option>
                  <option value="pending">Pending</option>
                  <option value="rejected">Rejected</option>
                  <option value="cancelled">Cancelled</option>
                  <option value="">All</option>
                </select>
              </Field>
            }
          />
        )}
        <Actions busy={busy} advOpen={adv} onAdv={() => setAdv((v) => !v)} onShow={load} onReset={() => { setF(blank); setOrg(NO_ORG); }} onPdf={pdf} onExcel={excel} canExport={people.length > 0} />
        <ErrorLine text={error} />
      </Card>
      {busy && !data ? (
        <LoadingBlock />
      ) : !people.length ? (
        <Card>
          <Empty text="No leave in this period for these filters." />
        </Card>
      ) : (
        people.slice(0, 200).map((p) => (
          <Card key={p.user_id} className="p-5 flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <div aria-hidden="true" className="w-12 h-12 rounded-full bg-violet-100 text-violet-800 font-bold flex items-center justify-center">
                {p.name.split(' ').filter(Boolean).slice(0, 2).map((w: string) => w[0]).join('').toUpperCase()}
              </div>
              <div className="min-w-0">
                <div className="text-base font-bold">{p.name}</div>
                <div className="text-sm text-slate-500">{[p.employee_code, p.designation, p.branch && `Branch: ${p.branch}`].filter(Boolean).join(' · ')}</div>
              </div>
              <div className="flex-1" />
              <span className={`text-xs font-semibold rounded-full px-3 py-1 ${p.active ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{p.active ? p.job_status || 'Active' : 'Left'}</span>
            </div>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
              {[
                ['Join Date', dmy(p.joining_date) || '—'],
                ['Division', p.division || '—'],
                ['Department', p.department || '—'],
                ['Branch', p.branch || '—']
              ].map(([k, v]) => (
                <div key={k} className="rounded-2xl border border-slate-100 bg-slate-50 px-3 py-2">
                  <div className="text-xs text-slate-500">{k}</div>
                  <div className="text-sm font-semibold truncate">{v}</div>
                </div>
              ))}
            </div>
            {Object.keys(p.totals).length > 0 && (
              <div className="flex flex-wrap gap-2">
                {Object.entries(p.totals).map(([k, v]) => (
                  <span key={k} className="text-sm rounded-full bg-violet-50 text-violet-900 px-3 py-1">
                    <b>{n(v as number)}</b> {k}
                  </span>
                ))}
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[860px]">
                <thead className="border-b border-slate-200">
                  <tr>
                    {appHead.map((h) => (
                      <th key={h} className={h === 'Duration' ? thr : th}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {p.applications.length === 0 && (
                    <tr>
                      <td colSpan={appHead.length} className="px-3 py-4 text-center text-slate-500">
                        No leave in this period.
                      </td>
                    </tr>
                  )}
                  {p.applications.map((a: any) => (
                    <tr key={a.id} className="border-t border-slate-100">
                      <td className={`${td} font-medium`}>{a.type_label}</td>
                      <td className={td}>{dmy(a.apply_date)}</td>
                      <td className={td}>{dmy(a.from)}</td>
                      <td className={td}>{dmy(a.to)}</td>
                      <td className={tdr}>{n(a.days)}</td>
                      <td className={`${td} max-w-xs`}>{a.remarks || '—'}</td>
                      <td className={`${td} text-slate-600`}>{a.approved_by.join(' → ') || '—'}</td>
                      <td className={td}>
                        <span className={`text-xs font-semibold rounded-full px-2.5 py-1 whitespace-nowrap ${a.status === 'approved' ? 'bg-emerald-50 text-emerald-700' : a.status === 'pending' ? 'bg-amber-50 text-amber-800' : 'bg-rose-50 text-rose-700'}`}>{a.status_label}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        ))
      )}
      {people.length > 200 && <p className="text-xs text-slate-500 px-1">Showing the first 200 people here; the PDF and Excel have all {people.length}.</p>}
    </div>
  );
};

// ---------------------------------------------------------------------------
// 3. Leave Summary
// ---------------------------------------------------------------------------
const SummaryReport: React.FC<{ token: string; opt: Options; onOpenPerson?: (userId: number) => void }> = ({ token, opt, onOpenPerson }) => {
  const blank = { user: '', from: opt.current_year.start, to: opt.current_year.end, type: '' };
  const [f, setF] = useState(blank);
  const [org, setOrg] = useState<OrgFilter>(NO_ORG);
  const [adv, setAdv] = useState(false);
  const [data, setData] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = async () => {
    setBusy(true);
    setError('');
    try {
      setData(await getJson(token, '/api/leave-reports/summary', { user_id: f.user, from: f.from, to: f.to, type: f.type, ...orgParams(org) }));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const types: { key: string; label: string }[] = data?.types || [];
  const rows: any[] = data?.rows || [];
  const title = `Leave Summary Report (${dmy(data?.from || f.from)} To ${dmy(data?.to || f.to)})`;
  const head = ['Employee Code', 'Employee Name', 'Department', 'Opening', ...types.map((t) => t.label), 'Pending', 'Remaining', 'Remarks (latest)'];
  const row = (r: any) => [r.employee_code, r.name, r.department, n(r.opening), ...types.map((t) => n(r.taken[t.key])), n(r.pending), n(r.remaining), r.latest.map((l: any) => `${dmy(l.date)}: ${l.remarks}`).join(' · ')];
  const pdf = () =>
    outputPdf(async () => {
      const co = await loadPdfCompany(token);
      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      const k = data?.kpis;
      const y = drawStandardHeader(doc, co, title, [...orgLines(org), ['Days taken', n(k?.days_taken)], ['Pending applications', String(k?.pending ?? 0)], ['Rejected', String(k?.rejected ?? 0)]]);
      autoTable(doc, { ...standardTable(y), head: [head], body: rows.map(row), columnStyles: Object.fromEntries(head.map((_, i) => [i, i >= 3 && i < head.length - 1 ? { halign: 'right' } : {}])) });
      return doc;
    }, `leave-summary-${f.from}-${f.to}.pdf`).catch((e) => setError(e.message || 'Could not make the PDF.'));
  const excel = () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[title], [], head, ...rows.map(row)]), 'Leave Summary');
    void saveWorkbookCrossPlatform(wb, `leave-summary-${f.from}-${f.to}.xlsx`);
  };
  const k = data?.kpis;
  return (
    <div className="flex flex-col gap-4">
      <Card className="p-5 flex flex-col gap-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="lg:col-span-2">
            <PersonPicker opt={opt} value={f.user} onChange={(v) => setF({ ...f, user: v })} />
          </div>
          <Field label="From *">
            <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} className={fieldCls} />
          </Field>
          <Field label="To *">
            <input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} className={fieldCls} />
          </Field>
          <Field label="Leave Type">
            <SearchSelect value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} className={fieldCls} aria-label="Leave Type">
              <option value="">All types</option>
              {opt.types.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </SearchSelect>
          </Field>
        </div>
        {adv && <AdvancedFilter opt={opt} value={org} onChange={setOrg} />}
        <Actions busy={busy} advOpen={adv} onAdv={() => setAdv((v) => !v)} onShow={load} onReset={() => { setF(blank); setOrg(NO_ORG); }} onPdf={pdf} onExcel={excel} canExport={rows.length > 0} />
        <ErrorLine text={error} />
      </Card>
      {k && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            [n(k.days_taken), 'Days taken (approved)', ''],
            [String(k.pending), 'Applications pending', 'text-amber-700'],
            [String(k.rejected), 'Rejected', 'text-rose-700'],
            [k.top_type ? k.top_type.label : '—', k.top_type ? `Most used type · ${k.top_type.share}%` : 'Most used type', '']
          ].map(([v, l, c]) => (
            <Card key={l} className="p-4">
              <div className={`text-2xl font-extrabold truncate ${c}`}>{v}</div>
              <div className="text-xs text-slate-500">{l}</div>
            </Card>
          ))}
        </div>
      )}
      <Card className="overflow-x-auto">
        {busy && !data ? (
          <LoadingBlock />
        ) : !rows.length ? (
          <Empty text="No leave in this period for these filters." />
        ) : (
          <table className="w-full text-sm min-w-[900px]">
            <thead className="border-b border-slate-200">
              <tr>
                <th className={th}>Employee</th>
                <th className={thr}>Opening</th>
                {types.map((t) => (
                  <th key={t.key} className={thr}>
                    {t.label.replace(/ Leave$/, '')}
                  </th>
                ))}
                <th className={thr}>Pending</th>
                <th className={thr}>Remaining</th>
                <th className={th}>Remarks (latest)</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.user_id} className="border-t border-slate-100 hover:bg-violet-50/40 cursor-pointer" onClick={() => onOpenPerson?.(r.user_id)}>
                  <td className={td}>
                    <button type="button" className="text-left" onClick={() => onOpenPerson?.(r.user_id)}>
                      <div className="font-semibold">{r.name}</div>
                      <div className="text-xs text-slate-500">{[r.employee_code, r.department].filter(Boolean).join(' · ')}</div>
                    </button>
                  </td>
                  <td className={tdr}>{n(r.opening)}</td>
                  {types.map((t) => (
                    <td key={t.key} className={tdr}>
                      {n(r.taken[t.key])}
                    </td>
                  ))}
                  <td className={`${tdr} ${r.pending ? 'text-amber-700 font-semibold' : ''}`}>{n(r.pending)}</td>
                  <td className={`${tdr} font-semibold`}>{n(r.remaining)}</td>
                  <td className={`${td} text-slate-600 max-w-xs`}>{r.latest.map((l: any) => `${dmy(l.date)}: ${l.remarks || '—'}`).join(' · ') || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <p className="text-xs text-slate-500 px-1">Opening and Remaining are this Leave Year's ({dmy(opt.current_year.start)} – {dmy(opt.current_year.end)}), Leave Without Pay left out. Tap a row for that person's Leave Analysis.</p>
    </div>
  );
};

// ---------------------------------------------------------------------------
// 4. Approver History
// ---------------------------------------------------------------------------
const ApproverReport: React.FC<{ token: string; opt: Options }> = ({ token, opt }) => {
  const blank = { approver: '', from: opt.current_year.start, to: opt.current_year.end };
  const [f, setF] = useState(blank);
  const [data, setData] = useState<any>(null);
  const [pick, setPick] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = async () => {
    setBusy(true);
    setError('');
    try {
      const d = await getJson(token, '/api/leave-reports/approvers', { approver_id: f.approver, from: f.from, to: f.to });
      setData(d);
      setPick(d.approvers?.[0]?.approver_id ?? null);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const approvers: any[] = data?.approvers || [];
  const steps: any[] = (data?.steps || []).filter((s: any) => s.approver_id === pick);
  const picked = approvers.find((a) => a.approver_id === pick);
  const title = `Leave Approver History (${dmy(data?.from || f.from)} To ${dmy(data?.to || f.to)})`;
  const head = ['Approver', 'Employee Code', 'Designation', 'Received', 'Approved', 'Rejected', 'Waiting now', 'Avg. time to decide', 'Oldest waiting'];
  const row = (a: any) => [a.name, a.employee_code, a.designation, a.received, a.approved, a.rejected, a.waiting, hrs(a.avg_hours), a.waiting ? hrs(a.oldest_waiting_hours) : '—'];
  const stepHead = ['Approver', 'Applicant', 'Leave', 'Step', 'Received', 'Decided', 'Result', 'Time'];
  const stepRow = (s: any) => [s.approver_name, s.applicant.name, `${s.leave_label} · ${n(s.days)} day${s.days === 1 ? '' : 's'} (${dmy(s.from)})`, `${s.step} of ${s.total_steps}`, dt(s.received_at), dt(s.decided_at), s.result === 'waiting' ? 'Waiting' : s.result === 'approved' ? 'Approved' : 'Rejected', hrs(s.hours)];
  const pdf = () =>
    outputPdf(async () => {
      const co = await loadPdfCompany(token);
      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      const y = drawStandardHeader(doc, co, title, []);
      autoTable(doc, { ...standardTable(y), head: [head], body: approvers.map(row) });
      autoTable(doc, { ...standardTable((doc as any).lastAutoTable.finalY + 6), head: [stepHead], body: (data?.steps || []).map(stepRow) });
      return doc;
    }, `leave-approver-history-${f.from}-${f.to}.pdf`).catch((e) => setError(e.message || 'Could not make the PDF.'));
  const excel = () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[title], [], head, ...approvers.map(row)]), 'Approvers');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([stepHead, ...(data?.steps || []).map(stepRow)]), 'Steps');
    void saveWorkbookCrossPlatform(wb, `leave-approver-history-${f.from}-${f.to}.xlsx`);
  };
  const tone = (h: number) => (h >= 72 ? 'bg-rose-50 text-rose-700' : h >= 24 ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-700');
  return (
    <div className="flex flex-col gap-4">
      <Card className="p-5 flex flex-col gap-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="lg:col-span-2">
            <PersonPicker opt={opt} value={f.approver} onChange={(v) => setF({ ...f, approver: v })} label="Approver" placeholder="— Every approver —" />
          </div>
          <Field label="From *">
            <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} className={fieldCls} />
          </Field>
          <Field label="To *">
            <input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} className={fieldCls} />
          </Field>
        </div>
        <Actions busy={busy} onShow={load} onReset={() => setF(blank)} onPdf={pdf} onExcel={excel} canExport={approvers.length > 0} />
        <ErrorLine text={error} />
      </Card>
      <Card className="overflow-x-auto">
        {busy && !data ? (
          <LoadingBlock />
        ) : !approvers.length ? (
          <Empty text="No approval steps in this period." />
        ) : (
          <table className="w-full text-sm min-w-[820px]">
            <thead className="border-b border-slate-200">
              <tr>
                <th className={th}>Approver</th>
                <th className={thr}>Received</th>
                <th className={thr}>Approved</th>
                <th className={thr}>Rejected</th>
                <th className={thr}>Waiting now</th>
                <th className={thr}>Avg. time to decide</th>
                <th className={thr}>Oldest waiting</th>
              </tr>
            </thead>
            <tbody>
              {approvers.map((a) => (
                <tr key={a.approver_id} onClick={() => setPick(a.approver_id)} className={`border-t border-slate-100 cursor-pointer ${pick === a.approver_id ? 'bg-violet-50' : 'hover:bg-slate-50'}`}>
                  <td className={td}>
                    <button type="button" className="text-left" onClick={() => setPick(a.approver_id)} aria-pressed={pick === a.approver_id}>
                      <div className="font-semibold">{a.name}</div>
                      <div className="text-xs text-slate-500">{[a.employee_code, a.designation].filter(Boolean).join(' · ')}</div>
                    </button>
                  </td>
                  <td className={tdr}>{a.received}</td>
                  <td className={tdr}>{a.approved}</td>
                  <td className={tdr}>{a.rejected}</td>
                  <td className={`${tdr} ${a.waiting ? 'font-semibold' : ''}`}>{a.waiting}</td>
                  <td className={tdr}>{hrs(a.avg_hours)}</td>
                  <td className={tdr}>{a.waiting ? <span className={`text-xs font-semibold rounded-full px-2.5 py-1 ${tone(a.oldest_waiting_hours)}`}>{hrs(a.oldest_waiting_hours)}</span> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {picked && (
        <Card className="overflow-x-auto">
          <h2 className="px-4 pt-4 text-sm font-bold">{picked.name} — each step</h2>
          <table className="w-full text-sm min-w-[820px] mt-2">
            <thead className="border-b border-slate-200">
              <tr>
                <th className={th}>Applicant</th>
                <th className={th}>Leave</th>
                <th className={th}>Step</th>
                <th className={th}>Received</th>
                <th className={th}>Decided</th>
                <th className={th}>Result</th>
              </tr>
            </thead>
            <tbody>
              {steps.map((s, i) => (
                <tr key={`${s.request_id}-${s.step}-${i}`} className="border-t border-slate-100">
                  <td className={td}>
                    <div className="font-semibold">{s.applicant.name}</div>
                    <div className="text-xs text-slate-500">{[s.applicant.employee_code, s.applicant.designation].filter(Boolean).join(' · ')}</div>
                  </td>
                  <td className={td}>
                    {s.leave_label} · {n(s.days)} day{s.days === 1 ? '' : 's'}
                    <div className="text-xs text-slate-500">
                      {dmy(s.from)}
                      {s.to !== s.from ? ` – ${dmy(s.to)}` : ''}
                    </div>
                  </td>
                  <td className={td}>
                    {s.step} of {s.total_steps}
                  </td>
                  <td className={td}>{dt(s.received_at)}</td>
                  <td className={td}>{dt(s.decided_at)}</td>
                  <td className={td}>
                    <span className={`text-xs font-semibold rounded-full px-2.5 py-1 whitespace-nowrap ${s.result === 'approved' ? 'bg-emerald-50 text-emerald-700' : s.result === 'rejected' ? 'bg-rose-50 text-rose-700' : tone(s.hours)}`}>
                      {s.result === 'waiting' ? `Waiting ${hrs(s.hours)}` : `${s.result === 'approved' ? 'Approved' : 'Rejected'} · ${hrs(s.hours)}`}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
export const LeaveReports: React.FC<{ token: string; user: User }> = ({ token, user }) => {
  const allowed = leaveReportTabs(user);
  const [tab, setTab] = useState<LeaveReportLayerKey>(allowed[0]);
  const [opt, setOpt] = useState<Options | null>(null);
  const [error, setError] = useState('');
  const [analysisUser, setAnalysisUser] = useState('');
  useEffect(() => {
    getJson(token, '/api/leave-reports/options', {})
      .then(setOpt)
      .catch((e) => setError(e.message));
  }, [token]);
  if (!allowed.length) return null;
  return (
    <div className="flex flex-col gap-4">
      <div role="tablist" aria-label="Leave reports" className="flex flex-wrap gap-2">
        {TABS.filter((t) => allowed.includes(t.key)).map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`min-h-[40px] px-4 rounded-full text-sm font-semibold transition-colors ${tab === t.key ? 'bg-violet-600 text-white' : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {error && <ErrorLine text={error} />}
      {!opt ? (
        !error && <LoadingBlock />
      ) : tab === 'report_balance' ? (
        <BalanceReport token={token} opt={opt} />
      ) : tab === 'report_analysis' ? (
        <AnalysisReport key={analysisUser} token={token} opt={opt} initialUser={analysisUser} />
      ) : tab === 'report_summary' ? (
        <SummaryReport
          token={token}
          opt={opt}
          onOpenPerson={
            allowed.includes('report_analysis')
              ? (id) => {
                  setAnalysisUser(String(id));
                  setTab('report_analysis');
                }
              : undefined
          }
        />
      ) : (
        <ApproverReport token={token} opt={opt} />
      )}
    </div>
  );
};
