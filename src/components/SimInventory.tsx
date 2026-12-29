/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// SIM & Mobile Bill -> SIM Inventory (layer "sim_inventory", SimInventory.ts):
// every company SIM — who has it now and where, since when, how many people
// have had it, its limit and its bills. Tap one for its whole story: every
// holder with dates and days, every limit change, every month's bill (with
// who held it that month), as one Excel too.
// Employees (layer "sim_report"): one row per person with the SIMs they hold,
// under their department; what the filters leave is what the PDF / Excel has.

import React, { useEffect, useMemo, useState } from 'react';
import { useElementHeight } from '../lib/useElementHeight';
import * as XLSX from 'xlsx';
import jsPDF from '../lib/jspdf';
import autoTable from 'jspdf-autotable';
import { FileDown, FileSpreadsheet, History, Loader2, Search, X } from 'lucide-react';
import { mbApi, monthLabel, fmtDate, OperatorBadge, tk } from './MobileBillParts';
import { useBackButtonClose } from '../lib/useBackButtonClose';
import { useIsPhone } from '../lib/useScrolling';
import { savePdfCrossPlatform, saveWorkbookCrossPlatform } from '../lib/saveFile';
import { finalizePdfPageNumbers } from '../lib/pdfLetterhead';
import { drawStandardHeader, loadPdfCompany, pdfMoney, standardTable } from '../lib/pdfStandard';
import { SearchSelect } from './Combobox';
import { DeptHeaderRow, NO_DEPARTMENT, useDeptGrouping } from './DeptGroupRows';

interface Holder {
  id: number | null;
  name: string;
  employee_code: string | null;
  designation: string | null;
  department: string | null;
}
interface InvSim {
  id: number;
  phone_number: string;
  operator: string;
  package_name: string | null;
  status: string;
  holder: Holder | null;
  duty_location: string | null;
  since: string | null;
  days: number | null;
  holders: number;
  limit_amount: number;
  bills: number;
  total_billed: number;
  average_bill: number;
  over_limit_months: number;
  last_bill: { month: string; amount: number; limit_amount: number } | null;
}
interface SimStory {
  id: number;
  phone_number: string;
  operator: string;
  package_name: string | null;
  status: string;
  issued_on: string | null;
  holder: Holder | null;
  duty_location: string | null;
  limit_amount: number;
  holders: { holder: Holder | null; duty_location: string | null; from: string; to: string | null; current: boolean; days: number; from_log: boolean }[];
  limits: { date: string | null; old_limit: number | null; new_limit: number | null; kind: string | null; for_month: string | null; note: string; by: string | null }[];
  bills: { month: string; amount: number; limit_amount: number; over: number; holder: Holder | null; paid_at: string | null }[];
}

// A SIM someone holds, as the Employees view gets it.
type HeldSim = Pick<InvSim, 'id' | 'phone_number' | 'operator' | 'status' | 'limit_amount'> & { holder: Holder };
interface Person extends Holder {
  department: string;
  sims: HeldSim[];
}
const days = (n: number | null) => (n == null ? '' : n === 0 ? 'today' : n === 1 ? '1 day' : n < 60 ? `${n} days` : `${n} days (~${Math.round(n / 30)} mo)`);
const KIND: Record<string, string> = { added: 'First limit', manual: 'Changed by HR', type: 'Employee type limit', permanent: 'Approved request (from then on)', month: 'Approved request (one month)' };
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());

export const SimInventoryTab: React.FC<{ token: string; canReport?: boolean }> = ({ token, canReport = false }) => {
  // Desktop: the sticky filter bar's height, so the column titles stick
  // right under it (lib/useElementHeight.ts).
  const [barRef, barH] = useElementHeight(110);
  const [sims, setSims] = useState<InvSim[] | null>(null);
  const [heldSims, setHeldSims] = useState<HeldSim[] | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [op, setOp] = useState('');
  const [where, setWhere] = useState<'' | 'person' | 'stock'>('');
  const [status, setStatus] = useState<'' | 'active' | 'inactive'>('');
  const [dept, setDept] = useState('');
  const [view, setView] = useState<'sims' | 'people'>('sims');
  const fold = useDeptGrouping('sim-people');
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => {
    mbApi<InvSim[]>(token, '/api/mobile-bill/inventory')
      .then(setSims)
      .catch((e) => {
        setError(e.message);
        setSims([]);
      });
  }, [token]);

  // The Employees view asks for its own list, the first time it is opened.
  useEffect(() => {
    if (view !== 'people' || !canReport || heldSims) return;
    setError('');
    mbApi<HeldSim[]>(token, '/api/mobile-bill/inventory/employees')
      .then(setHeldSims)
      .catch((e) => {
        setError(e.message);
        setHeldSims([]);
      });
  }, [token, view, canReport, heldSims]);

  const operators = useMemo(() => Array.from(new Set((sims || []).map((s) => s.operator))).sort(), [sims]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (sims || []).filter(
      (s) =>
        (!dept || (s.holder && (s.holder.department || NO_DEPARTMENT) === dept)) &&
        (!op || s.operator === op) &&
        (!status || s.status === status) &&
        (!where || (where === 'person' ? !!s.holder : !s.holder)) &&
        (!t || [s.phone_number, s.holder?.name, s.holder?.employee_code, s.holder?.designation, s.holder?.department, s.duty_location, s.package_name].some((v) => String(v || '').toLowerCase().includes(t)))
    );
  }, [sims, q, op, where, status, dept]);
  const departments = useMemo(() => Array.from(new Set((sims || []).filter((s) => s.holder).map((s) => s.holder!.department || NO_DEPARTMENT))).sort(), [sims]);
  // Employees: one row per person, by department then name, with every SIM they hold.
  const groups = useMemo(() => {
    const people = new Map<string, Person>();
    const t = q.trim().toLowerCase();
    for (const s of heldSims || []) {
      if ((dept && (s.holder.department || NO_DEPARTMENT) !== dept) || (op && s.operator !== op) || (status && s.status !== status)) continue;
      if (t && ![s.phone_number, s.holder.name, s.holder.employee_code, s.holder.designation, s.holder.department].some((v) => String(v || '').toLowerCase().includes(t))) continue;
      const k = s.holder.id ? `e${s.holder.id}` : `n${s.holder.name}`;
      if (!people.has(k)) people.set(k, { ...s.holder, department: s.holder.department || NO_DEPARTMENT, sims: [] });
      people.get(k)!.sims.push(s);
    }
    const m = new Map<string, Person[]>();
    for (const p of [...people.values()].sort((a, b) => a.department.localeCompare(b.department) || a.name.localeCompare(b.name))) {
      if (!m.has(p.department)) m.set(p.department, []);
      m.get(p.department)!.push(p);
    }
    return [...m.entries()];
  }, [heldSims, q, op, status, dept]);
  const people = groups.flatMap(([, l]) => l);
  const slOf = new Map<Person, number>(people.map((p, i) => [p, i + 1]));
  const loaded = view === 'people' ? heldSims : sims;
  const held = people.reduce((n, p) => n + p.sims.length, 0);
  const limitOf = (l: Person[]) => l.reduce((t, p) => t + p.sims.reduce((x, s) => x + s.limit_amount, 0), 0);
  const fileName = (ext: string) => `Employee_SIM_Report_${dept ? dept.replace(/[^\w]+/g, '-') + '_' : ''}${today()}.${ext}`;
  const inStock = (sims || []).filter((s) => !s.holder).length;

  const peopleExcel = () => {
    const rows: (string | number)[][] = [['SL', 'Employee ID', 'Name', 'Designation', 'Department', 'SIM Number', 'Operator', 'Limit']];
    people.forEach((p, i) => p.sims.forEach((s) => rows.push([i + 1, p.employee_code || '', p.name, p.designation || '', p.department, s.phone_number, s.operator, s.limit_amount])));
    rows.push(['', '', 'Total', '', '', `${held} SIMs`, '', limitOf(people)]);
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [6, 14, 28, 28, 28, 16, 14, 12].map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, ws, 'Employee SIMs');
    void saveWorkbookCrossPlatform(wb, fileName('xlsx'));
  };
  const peoplePdf = async () => {
    const co = await loadPdfCompany(token);
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const startY = drawStandardHeader(doc, co, 'Employee SIM Report', [
      ['Department', dept || 'All'],
      ['Employees', `${people.length}, with ${held} SIMs`],
      ['Date', fmtDate(today())]
    ]);
    const body: any[] = [];
    let sl = 0;
    for (const [d, list] of groups) {
      body.push([{ content: `${d}  (${list.length} ${list.length === 1 ? 'employee' : 'employees'}, ${list.reduce((n, p) => n + p.sims.length, 0)} SIMs)`, colSpan: 7, styles: { fontStyle: 'bold', fillColor: [255, 244, 232] } }]);
      for (const p of list) {
        sl++;
        const n = p.sims.length;
        const cell = (content: any, styles = {}) => ({ content: String(content ?? ''), rowSpan: n, styles });
        p.sims.forEach((s, i) =>
          body.push([...(i ? [] : [cell(sl, { halign: 'center' }), cell(p.employee_code), cell(p.name), cell(p.designation)]), s.phone_number, s.operator, { content: pdfMoney(s.limit_amount), styles: { halign: 'right' } }])
        );
      }
    }
    const std = standardTable(startY);
    autoTable(doc, {
      ...std,
      head: [['SL', 'Employee ID', 'Name', 'Designation', 'SIM Number', 'Operator', 'Limit']],
      body,
      foot: [[{ content: 'Total', colSpan: 4, styles: { halign: 'left' } }, { content: `${held} SIMs`, colSpan: 2, styles: { halign: 'left' } }, pdfMoney(limitOf(people))]],
      rowPageBreak: 'avoid', // or a department's name was cut in two at the foot of a page
      styles: { ...std.styles, fontSize: 8 },
      columnStyles: { 0: { cellWidth: 10 }, 1: { cellWidth: 23 }, 4: { cellWidth: 26 }, 5: { cellWidth: 24 }, 6: { cellWidth: 20 } }
    });
    finalizePdfPageNumbers(doc);
    await savePdfCrossPlatform(doc, fileName('pdf'));
  };

  const excel = () => {
    const rows: (string | number)[][] = [
      ['Number', 'Operator', 'Package', 'Status', 'With', 'Employee ID', 'Department', 'Duty location', 'Since', 'Days', 'People had it', 'Limit', 'Bills', 'Total billed', 'Average bill', 'Months over limit', 'Last bill month', 'Last bill']
    ];
    for (const s of shown)
      rows.push([
        s.phone_number,
        s.operator,
        s.package_name || '',
        s.status,
        s.holder?.name || 'In stock',
        s.holder?.employee_code || '',
        s.holder?.department || '',
        s.duty_location || '',
        s.since || '',
        s.days ?? '',
        s.holders,
        s.limit_amount,
        s.bills,
        s.total_billed,
        s.average_bill,
        s.over_limit_months,
        s.last_bill ? s.last_bill.month : '',
        s.last_bill ? s.last_bill.amount : ''
      ]);
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = rows[0].map(() => ({ wch: 15 }));
    XLSX.utils.book_append_sheet(wb, ws, 'SIM Inventory');
    void saveWorkbookCrossPlatform(wb, `SIM_Inventory_${today()}.xlsx`);
  };

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {(view === 'people'
          ? [
              ['Departments', groups.length],
              ['Employees', people.length],
              ['SIMs', held],
              ['Total limit', tk(limitOf(people))]
            ]
          : [
              ['SIMs', (sims || []).length],
              ['With a person', (sims || []).length - inStock],
              ['In stock', inStock],
              ['Inactive', (sims || []).filter((s) => s.status !== 'active').length]
            ]
        ).map(([l, v]) => (
          <div key={String(l)} className="rounded-xl border border-slate-200 bg-white px-3 py-2.5">
            <div className="text-[11px] font-semibold text-slate-500">{l}</div>
            <div className="text-xl font-bold text-slate-900">{loaded ? v : '—'}</div>
          </div>
        ))}
      </div>
      {/* Desktop: search and filters stay under the header while the list scrolls. */}
      <div ref={barRef} className="flex flex-wrap items-center gap-2 md:sticky md:top-16 md:z-20 md:bg-white/95 md:backdrop-blur-sm md:rounded-2xl md:border md:border-slate-200 md:p-3">
        <label className="flex items-center gap-2 bg-white border border-slate-200 rounded-full px-3 py-1.5 flex-1 min-w-[200px] max-w-sm">
          <Search className="w-3.5 h-3.5 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Number, name, ID, department, location…" className="bg-transparent text-xs outline-none flex-1 min-w-0" />
        </label>
        {canReport && (
          <div className="inline-flex p-0.5 rounded-full bg-slate-100 border border-slate-200 order-first" role="group" aria-label="View">
            {([['sims', 'SIMs'], ['people', 'Employees']] as const).map(([k, l]) => (
              <button key={k} type="button" onClick={() => setView(k)} aria-pressed={view === k} className={`px-3 py-1.5 rounded-full text-xs font-semibold ${view === k ? 'bg-teal-600 text-white' : 'text-slate-600'}`}>
                {l}
              </button>
            ))}
          </div>
        )}
        <div className="w-full sm:w-52">
          <SearchSelect value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Department" className="w-full text-xs px-3 py-1.5 rounded-full bg-white border border-slate-200">
            <option value="">All departments</option>
            {departments.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </SearchSelect>
        </div>
        <select value={op} onChange={(e) => setOp(e.target.value)} className="text-xs px-3 py-1.5 rounded-full bg-white border border-slate-200">
          <option value="">All operators</option>
          {operators.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
        {view === 'sims' && (
          <select value={where} onChange={(e) => setWhere(e.target.value as any)} className="text-xs px-3 py-1.5 rounded-full bg-white border border-slate-200">
            <option value="">With anyone / in stock</option>
            <option value="person">With a person</option>
            <option value="stock">In stock</option>
          </select>
        )}
        <select value={status} onChange={(e) => setStatus(e.target.value as any)} className="text-xs px-3 py-1.5 rounded-full bg-white border border-slate-200">
          <option value="">Active & inactive</option>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
        </select>
        {view === 'people' && (
          <button type="button" onClick={() => void peoplePdf()} disabled={!people.length} className="ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-white border border-slate-200 text-slate-700 disabled:opacity-50">
            <FileDown className="w-3.5 h-3.5" /> PDF
          </button>
        )}
        <button type="button" onClick={view === 'people' ? peopleExcel : excel} disabled={view === 'people' ? !people.length : !sims} className={`${view === 'people' ? '' : 'ml-auto'} inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-white border border-slate-200 text-slate-700 disabled:opacity-50`}>
          <FileSpreadsheet className="w-3.5 h-3.5" /> Excel
        </button>
      </div>
      {error && <p className="text-xs text-rose-600">{error}</p>}
      {view === 'people' && (
        <div className="rounded-2xl border border-slate-200 bg-white overflow-x-auto xl:overflow-clip">
          <table className="w-full text-xs" data-phone-card>
            <thead className="bg-slate-50 text-slate-500 sticky z-10 shadow-[0_1px_0_rgb(226,232,240)]" style={{ top: 64 + barH }}>
              <tr className="text-left">
                <th className="px-3 py-2.5 font-semibold w-12">SL</th>
                <th className="px-3 py-2.5 font-semibold">Name</th>
                <th className="px-3 py-2.5 font-semibold">Employee ID</th>
                <th className="px-3 py-2.5 font-semibold">Designation</th>
                <th className="px-3 py-2.5 font-semibold">SIM</th>
                <th className="px-3 py-2.5 font-semibold text-right">Limit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {people.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-500">{heldSims ? 'Nobody with a SIM here.' : <Loader2 className="w-5 h-5 animate-spin text-slate-400 inline" />}</td>
                </tr>
              )}
              {groups.map(([d, list]) => (
                <React.Fragment key={d}>
                  <DeptHeaderRow colSpan={6} department={d} stats={`${list.length} employee${list.length === 1 ? '' : 's'} · ${list.reduce((n, p) => n + p.sims.length, 0)} SIMs · ${tk(limitOf(list))}`} folded={fold.folded.has(d)} onToggle={() => fold.toggle(d)} />
                  {!fold.folded.has(d) && list.map((p) => (
                    <tr key={p.id || p.name} className="align-top">
                      <td className="px-3 py-2.5 leading-[22px] text-slate-500" data-label="">
                        <span className="max-md:hidden">{slOf.get(p)}</span>
                        <span className="md:hidden text-slate-900">{p.name}</span>
                      </td>
                      <td className="px-3 py-2.5 leading-[22px] font-semibold text-slate-900 max-md:hidden!" data-label="Name">{p.name}</td>
                      <td className="px-3 py-2.5 leading-[22px] text-slate-600" data-label="Employee ID">{p.employee_code || '—'}</td>
                      <td className="px-3 py-2.5 leading-[22px] text-slate-600" data-label="Designation">{p.designation || '—'}</td>
                      <td className="px-3 py-2.5" data-label="SIM">
                        <span className="block space-y-1">
                          {p.sims.map((s) => (
                            <button key={s.id} type="button" onClick={() => setOpen(s.id)} className="flex items-center gap-2 h-[22px] font-semibold text-slate-900 hover:underline">
                              {s.phone_number} <OperatorBadge op={s.operator} />
                              {s.status !== 'active' && <span className="text-[10px] font-semibold text-slate-400">Inactive</span>}
                            </button>
                          ))}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold text-slate-800" data-label="Limit">
                        <span className="block space-y-1">{p.sims.map((s) => <span key={s.id} className="block h-[22px] leading-[22px]">{tk(s.limit_amount)}</span>)}</span>
                      </td>
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className={`rounded-2xl border border-slate-200 bg-white overflow-x-auto xl:overflow-clip ${view === 'people' ? 'hidden' : ''}`}>
        <table className="w-full text-xs" data-phone-card>
          <thead className="bg-slate-50 text-slate-500 sticky z-10 shadow-[0_1px_0_rgb(226,232,240)]" style={{ top: 64 + barH }}>
            <tr className="text-left">
              <th className="px-3 py-2.5 font-semibold">SIM</th>
              <th className="px-3 py-2.5 font-semibold">Now with</th>
              <th className="px-3 py-2.5 font-semibold">Duty location</th>
              <th className="px-3 py-2.5 font-semibold">Since</th>
              <th className="px-3 py-2.5 font-semibold text-right">People had it</th>
              <th className="px-3 py-2.5 font-semibold text-right">Limit</th>
              <th className="px-3 py-2.5 font-semibold text-right">Last bill</th>
              <th className="px-3 py-2.5 font-semibold text-right">Average</th>
              <th className="px-3 py-2.5 font-semibold text-right">Over limit</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {!sims ? (
              <tr>
                <td colSpan={9} className="py-10 text-center">
                  <Loader2 className="w-5 h-5 animate-spin text-slate-400 inline" />
                </td>
              </tr>
            ) : shown.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-10 text-center text-slate-500">
                  No SIM.
                </td>
              </tr>
            ) : (
              shown.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50 cursor-pointer" onClick={() => setOpen(s.id)}>
                  <td className="px-3 py-2.5">
                    <span className="block font-semibold text-slate-900">{s.phone_number}</span>
                    <span className="inline-flex items-center gap-1 mt-0.5">
                      <OperatorBadge op={s.operator} />
                      {s.status !== 'active' && <span className="text-[10px] font-semibold text-slate-400">Inactive</span>}
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    {s.holder ? (
                      <>
                        <span className="block font-semibold text-slate-800">{s.holder.name}</span>
                        <span className="block text-[11px] text-slate-500">{[s.holder.employee_code, s.holder.designation, s.holder.department].filter(Boolean).join(' · ')}</span>
                      </>
                    ) : (
                      <span className="text-amber-700 font-semibold">In stock</span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-slate-600">{s.duty_location || '—'}</td>
                  <td className="px-3 py-2.5 text-slate-600 whitespace-nowrap">
                    {s.since ? fmtDate(s.since) : '—'}
                    {s.days != null && <span className="block text-[11px] text-slate-400">{days(s.days)}</span>}
                  </td>
                  <td className="px-3 py-2.5 text-right text-slate-700">{s.holders}</td>
                  <td className="px-3 py-2.5 text-right font-semibold text-slate-800">{tk(s.limit_amount)}</td>
                  <td className="px-3 py-2.5 text-right text-slate-700 whitespace-nowrap">
                    {s.last_bill ? (
                      <>
                        <span className={s.last_bill.amount > s.last_bill.limit_amount ? 'text-rose-600 font-semibold' : ''}>{tk(s.last_bill.amount)}</span>
                        <span className="block text-[11px] text-slate-400">{monthLabel(s.last_bill.month, true)}</span>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right text-slate-700">{s.bills ? tk(s.average_bill) : '—'}</td>
                  <td className="px-3 py-2.5 text-right">{s.over_limit_months ? <span className="text-rose-600 font-semibold">{s.over_limit_months} mo</span> : <span className="text-slate-400">—</span>}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {open != null && <SimStorySheet token={token} id={open} onClose={() => setOpen(null)} />}
    </div>
  );
};

const SimStorySheet: React.FC<{ token: string; id: number; onClose: () => void }> = ({ token, id, onClose }) => {
  const [s, setS] = useState<SimStory | null>(null);
  const [error, setError] = useState('');
  const phone = useIsPhone();
  useBackButtonClose(true, onClose);
  useEffect(() => {
    mbApi<SimStory>(token, `/api/mobile-bill/inventory/${id}`)
      .then(setS)
      .catch((e) => setError(e.message));
  }, [token, id]);

  const total = s ? s.bills.reduce((t, b) => t + b.amount, 0) : 0;
  const excel = () => {
    if (!s) return;
    const wb = XLSX.utils.book_new();
    const h = XLSX.utils.aoa_to_sheet([
      ['With', 'Employee ID', 'Department', 'Duty location', 'From', 'To', 'Days'],
      ...s.holders.map((x) => [x.holder?.name || 'In stock', x.holder?.employee_code || '', x.holder?.department || '', x.duty_location || '', x.from, x.to || 'now', x.days])
    ]);
    XLSX.utils.book_append_sheet(wb, h, 'Holders');
    const l = XLSX.utils.aoa_to_sheet([['Date', 'From', 'To', 'Kind', 'For month', 'By', 'Note'], ...s.limits.map((x) => [x.date || '', x.old_limit ?? '', x.new_limit ?? '', KIND[x.kind || ''] || x.kind || '', x.for_month || '', x.by || '', x.note])]);
    XLSX.utils.book_append_sheet(wb, l, 'Limits');
    const b = XLSX.utils.aoa_to_sheet([['Month', 'Bill', 'Limit', 'Over limit', 'With', 'Paid'], ...s.bills.map((x) => [x.month, x.amount, x.limit_amount, x.over, x.holder?.name || '', x.paid_at ? 'Yes' : 'No'])]);
    XLSX.utils.book_append_sheet(wb, b, 'Bills');
    void saveWorkbookCrossPlatform(wb, `SIM_${s.phone_number}_history_${today()}.xlsx`);
  };

  const section = (title: string, n: number, body: React.ReactNode) => (
    <div className="liquid-glass-inset rounded-2xl p-3">
      <h4 className="text-xs font-bold text-slate-800 mb-2">
        {title} <span className="text-slate-400 font-semibold">({n})</span>
      </h4>
      {n === 0 ? <p className="text-xs text-slate-500 py-2">Nothing yet.</p> : <div className="overflow-x-auto">{body}</div>}
    </div>
  );

  return (
    <div className="fixed inset-0 z-[90]" role="dialog" aria-modal="true" aria-label="SIM history">
      <div className="absolute inset-0 liquid-glass-backdrop" onClick={onClose} />
      <div className="absolute inset-0 sm:inset-4 lg:inset-6 flex">
        <div className="liquid-glass liquid-glass-in rounded-none sm:rounded-[32px] w-full h-full flex flex-col overflow-hidden">
          <div className="flex items-start gap-3 px-4 sm:px-6 pt-[max(1rem,env(safe-area-inset-top))] sm:pt-5 pb-3 shrink-0">
            <div className="liquid-glass-inset w-10 h-10 rounded-2xl flex items-center justify-center shrink-0">
              <History className="w-5 h-5 text-slate-700" />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2 flex-wrap">
                {s?.phone_number || 'SIM'} {s && <OperatorBadge op={s.operator} />}
                {s && s.status !== 'active' && <span className="text-[11px] font-semibold text-slate-400">Inactive</span>}
              </h3>
              {s && (
                <p className="text-xs text-slate-500 mt-0.5">
                  Now {s.holder ? `with ${s.holder.name}${s.holder.employee_code ? ` (${s.holder.employee_code})` : ''}` : 'in stock'}
                  {s.duty_location ? ` · ${s.duty_location}` : ''} · limit {tk(s.limit_amount)}
                  {s.package_name ? ` · ${s.package_name}` : ''}
                  {s.issued_on ? ` · issued ${fmtDate(s.issued_on)}` : ''}
                </p>
              )}
            </div>
            <button type="button" onClick={excel} disabled={!s} className="liquid-glass-chip rounded-full px-3 h-9 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50">
              <FileSpreadsheet className="w-3.5 h-3.5" /> Excel
            </button>
            <button type="button" onClick={onClose} className="liquid-glass-chip w-9 h-9 shrink-0 rounded-full flex items-center justify-center text-slate-600" aria-label="Close">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-6 pb-5">
            {error && <p className="text-xs text-rose-600">{error}</p>}
            {!s ? (
              !error && (
                <div className="flex justify-center py-16">
                  <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
                </div>
              )
            ) : (
              <div className={phone ? 'space-y-3' : 'grid grid-cols-2 gap-3 items-start'}>
                <div className={phone ? '' : 'col-span-2'}>
                  {section(
                    'Who had it, where, how long',
                    s.holders.length,
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-left text-slate-500">
                          <th className="px-2 py-1.5 font-semibold">With</th>
                          <th className="px-2 py-1.5 font-semibold">Duty location</th>
                          <th className="px-2 py-1.5 font-semibold">From</th>
                          <th className="px-2 py-1.5 font-semibold">To</th>
                          <th className="px-2 py-1.5 font-semibold text-right">Days</th>
                        </tr>
                      </thead>
                      <tbody>
                        {s.holders.map((h, i) => (
                          <tr key={i} className={`border-t border-slate-200/60 ${h.current ? 'font-semibold' : ''}`}>
                            <td className="px-2 py-1.5">
                              {h.holder ? (
                                <>
                                  <span className="text-slate-800">{h.holder.name}</span>
                                  <span className="block text-[11px] font-normal text-slate-500">{[h.holder.employee_code, h.holder.department].filter(Boolean).join(' · ')}</span>
                                </>
                              ) : (
                                <span className="text-amber-700">In stock</span>
                              )}
                            </td>
                            <td className="px-2 py-1.5 text-slate-600">{h.duty_location || '—'}</td>
                            <td className="px-2 py-1.5 text-slate-600 whitespace-nowrap">{fmtDate(h.from)}</td>
                            <td className="px-2 py-1.5 text-slate-600 whitespace-nowrap">{h.current ? <span className="text-emerald-700">Now</span> : fmtDate(h.to)}</td>
                            <td className="px-2 py-1.5 text-right text-slate-700 whitespace-nowrap">{days(h.days)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  {s.holders.some((h) => h.from_log) && (
                    <p className="text-[11px] text-slate-400 mt-1 px-1">Older rows were rebuilt from the SIM’s activity log; their duty location wasn’t recorded then.</p>
                  )}
                </div>
                {section(
                  'Limit changes',
                  s.limits.length,
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left text-slate-500">
                        <th className="px-2 py-1.5 font-semibold">Date</th>
                        <th className="px-2 py-1.5 font-semibold">Limit</th>
                        <th className="px-2 py-1.5 font-semibold">Why</th>
                      </tr>
                    </thead>
                    <tbody>
                      {s.limits.map((l, i) => (
                        <tr key={i} className="border-t border-slate-200/60 align-top">
                          <td className="px-2 py-1.5 text-slate-600 whitespace-nowrap">{fmtDate(l.date)}</td>
                          <td className="px-2 py-1.5 font-semibold text-slate-800 whitespace-nowrap">
                            {l.old_limit != null ? `${tk(l.old_limit)} → ` : ''}
                            {tk(l.new_limit)}
                          </td>
                          <td className="px-2 py-1.5 text-slate-600">
                            {KIND[l.kind || ''] || l.note}
                            {l.for_month && <span className="text-slate-400"> · {monthLabel(l.for_month, true)}</span>}
                            {l.by && <span className="block text-[11px] text-slate-400">by {l.by}</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {section(
                  `Monthly bills · total ${tk(total)}`,
                  s.bills.length,
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-left text-slate-500">
                        <th className="px-2 py-1.5 font-semibold">Month</th>
                        <th className="px-2 py-1.5 font-semibold text-right">Bill</th>
                        <th className="px-2 py-1.5 font-semibold text-right">Limit</th>
                        <th className="px-2 py-1.5 font-semibold text-right">Over</th>
                        <th className="px-2 py-1.5 font-semibold">With</th>
                      </tr>
                    </thead>
                    <tbody>
                      {s.bills.map((b) => (
                        <tr key={b.month} className="border-t border-slate-200/60">
                          <td className="px-2 py-1.5 text-slate-700 whitespace-nowrap">
                            {monthLabel(b.month, true)}
                            {b.paid_at && <span className="ml-1 text-[10px] text-emerald-700">paid</span>}
                          </td>
                          <td className="px-2 py-1.5 text-right font-semibold text-slate-800">{tk(b.amount)}</td>
                          <td className="px-2 py-1.5 text-right text-slate-600">{tk(b.limit_amount)}</td>
                          <td className="px-2 py-1.5 text-right">{b.over > 0 ? <span className="text-rose-600 font-semibold">{tk(b.over)}</span> : <span className="text-slate-400">—</span>}</td>
                          <td className="px-2 py-1.5 text-slate-600">{b.holder?.name || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default SimInventoryTab;
