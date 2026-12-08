/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Payroll -> Approval, days-first order (8 Dec 2026): the days HR sent, as the
// HR Director and the MD see them before Accounts calculates — never an
// amount. Grouped by Department, searchable, and the company's Attendance
// Sheet as PDF / Excel (the copy HR prints for the MD to sign).
// GET /api/payroll/days-review/:month/sheet (PayrollDaysReview.ts).

import React, { useEffect, useMemo, useState } from 'react';
import { FileSpreadsheet, FileText, Search } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { Spinner } from './Spinner';
import { useClientPage } from './PagerBar';
import { downloadAttendanceExcel, downloadAttendancePdf, PAY_BASIS, SHEETS, type SheetKey, type SheetRow } from '../lib/attendanceSheetExport';

interface DayRow {
  employee_id: number;
  employee_name: string;
  employee_code: string | null;
  designation: string | null;
  department: string | null;
  site: string | null;
  sheet: SheetKey;
  total_working_days: number;
  present_days: number;
  absent_days: number;
  leave_days: number;
  lwp_days: number;
  late_count: number;
  late_deduction_days: number;
  extreme_late_count: number;
  extreme_late_deduction_days: number;
  weekly_holidays: number;
  govt_holidays: number;
  cl_days: number;
  sl_days: number;
  other_leave_days: number;
  remarks: string;
  fixed_salary: boolean;
  no_late_cut: boolean;
}

const NO_DEPT = 'No department';
const lateDays = (r: DayRow) => (r.fixed_salary || r.no_late_cut ? 0 : r.late_deduction_days + r.extreme_late_deduction_days);
const payable = (r: DayRow) => (r.fixed_salary ? PAY_BASIS : Math.max(0, PAY_BASIS - r.absent_days - r.lwp_days - lateDays(r)));
const groupOf = (r: DayRow) => ((r.sheet === 'head_office' ? r.department : r.site || r.department) || '').trim() || NO_DEPT;

export const PayrollDraftDays: React.FC<{ token: string; month: string }> = ({ token, month }) => {
  const [rows, setRows] = useState<DayRow[] | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [exporting, setExporting] = useState<'' | 'pdf' | 'excel'>('');

  useEffect(() => {
    let alive = true;
    setRows(null);
    setError('');
    fetch(apiUrl(`/api/payroll/days-review/${month}/sheet`), { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || 'Could not load the days.');
        if (alive) setRows(Array.isArray(d.rows) ? d.rows : []);
      })
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [token, month]);

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (rows || []).filter((r) => !t || [r.employee_name, r.employee_code, r.designation, r.department, r.site].some((x) => (x || '').toLowerCase().includes(t)));
  }, [rows, q]);
  // Department order, then one page of people at a time; a Department that
  // runs over two pages gets its header again on the next one.
  const sorted = useMemo(() => {
    const rank = (g: string) => (g === NO_DEPT ? 1 : 0);
    return [...shown].sort((a, b) => rank(groupOf(a)) - rank(groupOf(b)) || groupOf(a).localeCompare(groupOf(b)));
  }, [shown]);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of shown) m.set(groupOf(r), (m.get(groupOf(r)) || 0) + 1);
    return m;
  }, [shown]);
  const paged = useClientPage(sorted, `${month}|${q}`);
  const groups = useMemo(() => {
    const m = new Map<string, DayRow[]>();
    for (const r of paged.rows) m.set(groupOf(r), [...(m.get(groupOf(r)) || []), r]);
    return [...m.entries()];
  }, [paged.rows]);

  const monthText = (() => {
    const [y, m] = month.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
  })();
  const exportSheet = async (kind: 'pdf' | 'excel') => {
    if (!rows?.length) return;
    setExporting(kind);
    try {
      const bySheet = SHEETS.reduce((acc, s) => ({ ...acc, [s.key]: [] as SheetRow[] }), {} as Record<SheetKey, SheetRow[]>);
      for (const r of [...rows].sort((a, b) => groupOf(a).localeCompare(groupOf(b)) || a.employee_name.localeCompare(b.employee_name))) {
        bySheet[r.sheet || 'head_office'].push({
          employee_code: r.employee_code,
          employee_name: r.employee_name,
          designation: r.designation,
          group: groupOf(r),
          present_days: r.present_days,
          weekly_holidays: r.weekly_holidays,
          govt_holidays: r.govt_holidays,
          cl_days: r.cl_days,
          sl_days: r.sl_days,
          other_leave_days: r.other_leave_days,
          absent_days: r.absent_days,
          lwp_days: r.lwp_days,
          late_count: r.late_count + r.extreme_late_count,
          late_days: lateDays(r),
          payable: payable(r),
          remarks: r.remarks,
          fixed_salary: r.fixed_salary,
          no_late_cut: r.no_late_cut
        });
      }
      if (kind === 'pdf') await downloadAttendancePdf(token, bySheet, monthText, month);
      else await downloadAttendanceExcel(token, bySheet, monthText, month);
    } catch (e: any) {
      setError(e.message || 'Could not make the file.');
    } finally {
      setExporting('');
    }
  };

  const th = 'px-2.5 py-2 text-right font-semibold whitespace-nowrap';
  const td = 'px-2.5 py-1.5 text-right tabular-nums';
  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-4" data-testid="payroll-draft-days">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <div className="text-xs font-bold text-slate-700">Attendance Sheet — days only</div>
          <p className="text-[11px] text-slate-500">What HR sent for {monthText}: no amounts. Print it for the MD to sign.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, ID, designation, department" className="text-xs pl-8 pr-3 py-2 w-56 bg-white border border-slate-200 rounded-xl" aria-label="Search the days" />
          </div>
          <button type="button" disabled={!rows?.length || !!exporting} onClick={() => void exportSheet('pdf')} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            {exporting === 'pdf' ? <Spinner size={12} /> : <FileText className="w-3.5 h-3.5" />} Attendance Sheet (PDF)
          </button>
          <button type="button" disabled={!rows?.length || !!exporting} onClick={() => void exportSheet('excel')} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            {exporting === 'excel' ? <Spinner size={12} /> : <FileSpreadsheet className="w-3.5 h-3.5" />} Excel
          </button>
        </div>
      </div>
      {error && <div className="text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700 mb-2">{error}</div>}
      {!rows ? (
        !error && <div className="py-6 flex justify-center"><Spinner size={18} /></div>
      ) : rows.length === 0 ? (
        <p className="text-xs text-slate-400">HR hasn't sent the days yet.</p>
      ) : (
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="min-w-full text-xs">
            <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wide">
              <tr>
                <th className="px-2.5 py-2 text-left font-semibold">Employee</th>
                <th className="px-2.5 py-2 text-left font-semibold">Designation</th>
                <th className={th}>Working</th>
                <th className={th}>Present</th>
                <th className={th}>Leave</th>
                <th className={th}>Absent</th>
                <th className={th}>LWP</th>
                <th className={th}>Late</th>
                <th className={th}>Late cut</th>
                <th className={th}>Payable</th>
                <th className="px-2.5 py-2 text-left font-semibold">Remarks</th>
              </tr>
            </thead>
            <tbody>
              {groups.map(([g, list]) => (
                <React.Fragment key={g}>
                  <tr className="bg-orange-50 text-orange-800 font-semibold">
                    <td colSpan={11} className="px-2.5 py-1.5">
                      {g} · {counts.get(g) || list.length}
                    </td>
                  </tr>
                  {list.map((r) => (
                    <tr key={r.employee_id} className="border-t border-slate-100">
                      <td className="px-2.5 py-1.5">
                        <div className="font-semibold text-slate-800">
                          {r.employee_name}
                          {r.fixed_salary ? <span className="ml-1 text-[10px] text-slate-400">(Fixed)</span> : r.no_late_cut ? <span className="ml-1 text-[10px] text-slate-400">(No late cut)</span> : null}
                        </div>
                        <div className="text-[10px] text-slate-400">{r.employee_code || ''}</div>
                      </td>
                      <td className="px-2.5 py-1.5 text-slate-600">{r.designation || ''}</td>
                      <td className={td}>{r.total_working_days}</td>
                      <td className={td}>{r.present_days}</td>
                      <td className={td}>{r.leave_days || ''}</td>
                      <td className={td}>{r.absent_days || ''}</td>
                      <td className={td}>{r.lwp_days || ''}</td>
                      <td className={td}>{r.late_count + r.extreme_late_count || ''}</td>
                      <td className={td}>{lateDays(r) || ''}</td>
                      <td className={`${td} font-semibold`}>{payable(r)}</td>
                      <td className="px-2.5 py-1.5 text-slate-500">{r.remarks}</td>
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
          {paged.bar}
        </div>
      )}
    </div>
  );
};
