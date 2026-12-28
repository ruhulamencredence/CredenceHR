/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Exit / Offboarding -> Exit Report (layer "exit_report"): every exit in a
// period and how far it got — settled (Full & Final paid) or not, net paid,
// when and by whom, clearance, service length. Filters, totals, Excel / PDF,
// "By department" / "By month". A row opens that exit in the list above.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FileSpreadsheet, FileText } from 'lucide-react';
import jsPDF from '../lib/jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import { apiUrl } from '../lib/api';
import { SearchSelect } from './Combobox';
import { JOB_BASES, sameBase } from '../lib/exitSteps';
import { finalizePdfPageNumbers } from '../lib/pdfLetterhead';
import { savePdfCrossPlatform } from '../lib/saveFile';
import { drawStandardHeader, loadPdfCompany, standardTable } from '../lib/pdfStandard';

export interface ExitReportRow {
  id: number;
  user_id: number;
  name: string;
  employee_code: string;
  designation: string;
  department: string;
  branch: string;
  // Only with the layer "exit_job_base".
  job_base?: string;
  joining_date: string | null;
  exit_type: 'resignation' | 'termination';
  reason: string;
  notice_date: string | null;
  last_working_day: string | null;
  requested_on: string | null;
  requested_by_name: string | null;
  status: 'pending' | 'clearance' | 'settled' | 'cancelled';
  clearance_total: number;
  clearance_done: number;
  clearance_open: string;
  net_payable: number | null;
  settlement_status: string | null;
  settled_on: string | null;
  settled_by_name: string | null;
}

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dmy = (s: string | null) => (s ? `${s.slice(8, 10)}-${MON[Number(s.slice(5, 7)) - 1]}-${s.slice(0, 4)}` : '—');
const money = (n: number | null) => (n == null ? '—' : `৳${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
// "4 y 8 m" from the joining date to the last working day.
export const serviceLength = (from: string | null, to: string | null) => {
  if (!from || !to) return '—';
  let m = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));
  if (Number(to.slice(8, 10)) < Number(from.slice(8, 10))) m--;
  return m < 0 ? '—' : `${Math.floor(m / 12)} y ${m % 12} m`;
};
const daysBetween = (a: string | null, b: string | null) => (a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 86400000) : null);
const STATUS_PILL: Record<string, string> = {
  settled: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  clearance: 'bg-amber-50 text-amber-700 border-amber-200',
  pending: 'bg-blue-50 text-blue-700 border-blue-200',
  cancelled: 'bg-slate-100 text-slate-600 border-slate-200'
};
const label = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const ExitReport: React.FC<{ token: string; onOpen?: (exitId: number) => void; initialMonth?: string | null }> = ({ token, onOpen, initialMonth }) => {
  const auth = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
  const today = new Date();
  // Opened from a dashboard for one month ("2026-11"): that month, by last working day.
  const first = initialMonth && /^\d{4}-\d{2}$/.test(initialMonth) ? `${initialMonth}-01` : ymd(new Date(today.getFullYear(), today.getMonth(), 1));
  const last = initialMonth && /^\d{4}-\d{2}$/.test(initialMonth) ? ymd(new Date(Number(initialMonth.slice(0, 4)), Number(initialMonth.slice(5, 7)), 0)) : ymd(today);
  const [from, setFrom] = useState(first);
  const [to, setTo] = useState(last);
  const [dateBy, setDateBy] = useState<'last_day' | 'settled' | 'requested'>('last_day');
  const [statuses, setStatuses] = useState<Set<string>>(new Set(initialMonth ? ['settled', 'clearance'] : []));
  const [type, setType] = useState('');
  const [department, setDepartment] = useState('');
  const [branch, setBranch] = useState('');
  const [person, setPerson] = useState('');
  const [jobBase, setJobBase] = useState('');
  const [rows, setRows] = useState<ExitReportRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [view, setView] = useState<'list' | 'department' | 'month'>('list');

  const load = useCallback(() => {
    if (!from || !to || from > to) return setError('Pick a date range (From – To).');
    const q = new URLSearchParams({ from, to, date_by: dateBy });
    if (statuses.size) q.set('status', [...statuses].join(','));
    if (type) q.set('type', type);
    setLoading(true);
    setError('');
    fetch(apiUrl(`/api/exit-requests/report?${q}`), { headers: auth })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || 'Could not load the Exit Report.');
        setRows(Array.isArray(d.rows) ? d.rows : []);
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [auth, from, to, dateBy, statuses, type]);
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  const departments = useMemo(() => [...new Set((rows || []).map((r) => r.department).filter(Boolean))].sort(), [rows]);
  const branches = useMemo(() => [...new Set((rows || []).map((r) => r.branch).filter(Boolean))].sort(), [rows]);
  const people = useMemo(() => {
    const m = new Map<number, ExitReportRow>();
    for (const r of rows || []) if (!m.has(r.user_id)) m.set(r.user_id, r);
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [rows]);
  // The API sends Job Base only to accounts that may see it.
  const hasBase = !!rows?.some((r) => r.job_base !== undefined);
  const shown = useMemo(
    () => (rows || []).filter((r) => (!jobBase || sameBase(r.job_base, jobBase)) && (!department || r.department === department) && (!branch || r.branch === branch) && (!person || String(r.user_id) === person)),
    [rows, department, branch, person, jobBase]
  );
  const totals = useMemo(() => {
    const settled = shown.filter((r) => r.status === 'settled');
    const gaps = settled.map((r) => daysBetween(r.last_working_day, r.settled_on)).filter((n): n is number => n != null);
    return {
      exits: shown.length,
      settled: settled.length,
      paid: settled.reduce((s, r) => s + (r.net_payable || 0), 0),
      avg: gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : null,
      waiting: shown.filter((r) => r.status === 'clearance' || r.status === 'pending').length
    };
  }, [shown]);
  const groups = useMemo(() => {
    if (view === 'list') return [];
    const key = (r: ExitReportRow) => (view === 'department' ? r.department || 'No department' : (r.last_working_day || r.requested_on || '').slice(0, 7) || '—');
    const m = new Map<string, ExitReportRow[]>();
    for (const r of shown) m.set(key(r), [...(m.get(key(r)) || []), r]);
    return [...m.entries()]
      .sort((a, b) => (view === 'month' ? b[0].localeCompare(a[0]) : a[0].localeCompare(b[0])))
      .map(([g, list]) => ({
        g: view === 'month' && /^\d{4}-\d{2}$/.test(g) ? `${MON[Number(g.slice(5, 7)) - 1]} ${g.slice(0, 4)}` : g,
        exits: list.length,
        resign: list.filter((r) => r.exit_type === 'resignation').length,
        term: list.filter((r) => r.exit_type === 'termination').length,
        settled: list.filter((r) => r.status === 'settled').length,
        waiting: list.filter((r) => r.status === 'clearance' || r.status === 'pending').length,
        paid: list.filter((r) => r.status === 'settled').reduce((s, r) => s + (r.net_payable || 0), 0)
      }));
  }, [shown, view]);

  const toggle = (v: string) =>
    setStatuses((p) => {
      const n = new Set(p);
      if (n.has(v)) n.delete(v);
      else n.add(v);
      return n;
    });
  const meta = (): [string, string][] => [
    ['Period', `${dmy(from)} to ${dmy(to)} (${dateBy === 'settled' ? 'settled on' : dateBy === 'requested' ? 'requested on' : 'last working day'})`],
    ['Status', statuses.size ? [...statuses].map(label).join(', ') : 'All'],
    ['Type', type ? label(type) : 'All'],
    ['Department', department || 'All'],
    ['Branch / Project', branch || 'All'],
    ...(hasBase ? ([['Job Base', jobBase || 'All']] as [string, string][]) : [])
  ];
  const head = ['Sl', 'Employee', 'Employee ID', 'Designation', 'Department', 'Branch / Project', 'Type', 'Joined', 'Last working day', 'Service', 'Clearance', 'Net payable', 'Status', 'Settled on', 'Settled by', ...(hasBase ? ['Job Base'] : []), 'Reason'];
  const line = (r: ExitReportRow, i: number, num = false) => [
    i + 1,
    r.name,
    r.employee_code,
    r.designation,
    r.department,
    r.branch,
    label(r.exit_type),
    dmy(r.joining_date),
    dmy(r.last_working_day),
    serviceLength(r.joining_date, r.last_working_day),
    r.clearance_total ? `${r.clearance_done} / ${r.clearance_total}` : '—',
    num ? r.net_payable ?? '' : money(r.net_payable),
    label(r.status),
    dmy(r.settled_on),
    r.settled_by_name || '',
    ...(hasBase ? [r.job_base || ''] : []),
    r.reason
  ];
  const gHead = [view === 'month' ? 'Month' : 'Department', 'Exits', 'Resignation', 'Termination', 'Settled', 'Still open', 'Net paid'];
  const gLine = (g: (typeof groups)[number], num = false) => [g.g, g.exits, g.resign, g.term, g.settled, g.waiting, num ? g.paid : money(g.paid)];
  const fileName = `Exit-Report-${from}-to-${to}`;
  const excel = async () => {
    const co = await loadPdfCompany(token).catch(() => ({ name: '' }) as any);
    const top = [[co.name || ''], ['Exit Report'], ...meta().map(([k, v]) => [`${k}: ${v}`]), []];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...top, head, ...shown.map((r, i) => line(r, i, true))]), 'Exits');
    if (view !== 'list') XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...top, gHead, ...groups.map((g) => gLine(g, true))]), view === 'month' ? 'By month' : 'By department');
    XLSX.writeFile(wb, `${fileName}.xlsx`);
  };
  const pdf = async () => {
    const co = await loadPdfCompany(token);
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const y = drawStandardHeader(doc, co, view === 'list' ? 'Exit Report' : `Exit Report — ${view === 'month' ? 'By month' : 'By department'}`, meta());
    if (view === 'list') autoTable(doc, { ...standardTable(y), head: [head.slice(0, -1)], body: shown.map((r, i) => line(r, i).slice(0, -1)), styles: { fontSize: 6.5 } } as any);
    else autoTable(doc, { ...standardTable(y), head: [gHead], body: groups.map((g) => gLine(g)) } as any);
    finalizePdfPageNumbers(doc);
    await savePdfCrossPlatform(doc, `${fileName}.pdf`);
  };

  const inp = 'w-full text-xs px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none';
  const lbl = 'block text-[10px] font-semibold text-slate-500 mb-1';
  return (
    <div className="p-4 space-y-3" data-testid="exit-report">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        <div>
          <label className={lbl}>From</label>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={inp} />
        </div>
        <div>
          <label className={lbl}>To</label>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={inp} />
        </div>
        <div>
          <label className={lbl}>Date is</label>
          <select value={dateBy} onChange={(e) => setDateBy(e.target.value as any)} className={inp}>
            <option value="last_day">Last working day</option>
            <option value="settled">Settled (paid) on</option>
            <option value="requested">Requested on</option>
          </select>
        </div>
        <div>
          <label className={lbl}>Type</label>
          <select value={type} onChange={(e) => setType(e.target.value)} className={inp}>
            <option value="">All</option>
            <option value="resignation">Resignation</option>
            <option value="termination">Termination</option>
          </select>
        </div>
        <div>
          <label className={lbl}>Department</label>
          <SearchSelect value={department} onChange={(e) => setDepartment(e.target.value)} className={inp}>
            <option value="">— All departments —</option>
            {departments.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </SearchSelect>
        </div>
        <div>
          <label className={lbl}>Branch / Project</label>
          <SearchSelect value={branch} onChange={(e) => setBranch(e.target.value)} className={inp}>
            <option value="">— All —</option>
            {branches.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </SearchSelect>
        </div>
        {hasBase && (
          <div>
            <label className={lbl}>Job Base</label>
            <select value={jobBase} onChange={(e) => setJobBase(e.target.value)} className={inp} aria-label="Job Base">
              <option value="">All</option>
              {JOB_BASES.map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>
          </div>
        )}
        <div className={hasBase ? '' : 'col-span-2'}>
          <label className={lbl}>Employee</label>
          <SearchSelect value={person} onChange={(e) => setPerson(e.target.value)} className={inp}>
            <option value="">— All employees —</option>
            {people.map((p) => (
              <option key={p.user_id} value={String(p.user_id)}>
                {[p.name, p.employee_code, p.designation, p.department].filter(Boolean).join(' · ')}
              </option>
            ))}
          </SearchSelect>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[10px] font-semibold text-slate-500 mr-1">Status (none = all)</span>
        {['settled', 'clearance', 'pending', 'cancelled'].map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => toggle(s)}
            className={`text-[11px] font-semibold px-2.5 py-1 rounded-full border ${statuses.has(s) ? STATUS_PILL[s] : 'bg-white text-slate-500 border-slate-200'}`}
          >
            {label(s)}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        {(
          [
            ['Exits', String(totals.exits)],
            ['Settled (paid)', `${totals.settled}${totals.waiting ? ` · ${totals.waiting} still open` : ''}`],
            ['Net paid', money(totals.paid)],
            ['Avg. days: last day → paid', totals.avg == null ? '—' : String(totals.avg)]
          ] as const
        ).map(([k, v]) => (
          <div key={k} className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
            <p className="text-[11px] text-slate-500">{k}</p>
            <p className="text-lg font-bold text-slate-800 tabular-nums">{v}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={excel} disabled={!shown.length} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-emerald-200 text-emerald-700 bg-emerald-50 disabled:opacity-50">
          <FileSpreadsheet className="w-3.5 h-3.5" /> Excel
        </button>
        <button type="button" onClick={pdf} disabled={!shown.length} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-700 bg-white disabled:opacity-50">
          <FileText className="w-3.5 h-3.5" /> PDF
        </button>
        {(['list', 'department', 'month'] as const).map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => setView(v)}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg border ${view === v ? 'bg-blue-600 text-white border-blue-600' : 'border-slate-200 text-slate-700 bg-white'}`}
          >
            {v === 'list' ? 'List' : v === 'department' ? 'By department' : 'By month'}
          </button>
        ))}
      </div>

      {error ? (
        <p className="text-sm text-rose-600">{error}</p>
      ) : loading && !rows ? (
        <p className="text-xs text-slate-400 text-center py-12">Loading…</p>
      ) : !shown.length ? (
        <p className="text-sm text-slate-400 text-center py-12">No exit in this period.</p>
      ) : view !== 'list' ? (
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="min-w-full text-xs">
            <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider">
              <tr>
                {gHead.map((h, i) => (
                  <th key={h} className={`px-3 py-2 ${i ? 'text-right' : 'text-left'}`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {groups.map((g) => (
                <tr key={g.g}>
                  {gLine(g).map((c, i) => (
                    <td key={i} className={`px-3 py-2 ${i ? 'text-right tabular-nums' : 'font-medium text-slate-800'}`}>
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="min-w-full text-xs">
            <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider">
              <tr>
                <th className="px-3 py-2 text-left">Employee</th>
                {hasBase && <th className="px-3 py-2 text-left">Job Base</th>}
                <th className="px-3 py-2 text-left">Type</th>
                <th className="px-3 py-2 text-left">Joined → Last day</th>
                <th className="px-3 py-2 text-left">Service</th>
                <th className="px-3 py-2 text-left">Clearance</th>
                <th className="px-3 py-2 text-right">Net payable</th>
                <th className="px-3 py-2 text-left">Status</th>
                <th className="px-3 py-2 text-left">Settled on · by</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shown.map((r) => (
                <tr key={r.id} onClick={() => onOpen?.(r.id)} className={`align-top ${onOpen ? 'cursor-pointer hover:bg-slate-50' : ''}`}>
                  <td className="px-3 py-2">
                    <span className="font-semibold text-slate-800">{r.name}</span>
                    <span className="block text-[11px] text-slate-500">{[r.employee_code, r.designation, r.department].filter(Boolean).join(' · ')}</span>
                  </td>
                  {hasBase && <td className="px-3 py-2">{r.job_base || '—'}</td>}
                  <td className="px-3 py-2">
                    <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${r.exit_type === 'termination' ? 'bg-rose-50 text-rose-700 border-rose-200' : 'bg-slate-100 text-slate-600 border-slate-200'}`}>{label(r.exit_type)}</span>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {dmy(r.joining_date)} → {dmy(r.last_working_day)}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{serviceLength(r.joining_date, r.last_working_day)}</td>
                  <td className="px-3 py-2">
                    {r.clearance_total ? `${r.clearance_done} / ${r.clearance_total}` : '—'}
                    {r.clearance_open && <span className="block text-[11px] text-amber-700">Open: {r.clearance_open}</span>}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{money(r.net_payable)}</td>
                  <td className="px-3 py-2">
                    <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${STATUS_PILL[r.status]}`}>{label(r.status)}</span>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {dmy(r.settled_on)}
                    {r.settled_by_name && <span className="block text-[11px] text-slate-500">{r.settled_by_name}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
