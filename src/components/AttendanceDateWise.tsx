/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Monthly Attendance Report -> Date Wise: everyone's day — one date or a range
// (up to 92 days) — in one table grouped by Department (a header row per
// Department with how many people and Present / Absent / Leave / Delay), the
// way the owner asked on 29 Nov 2026. "Date › Department" puts each date
// first; "Department › Date" each Department first. PDF and Excel keep the
// same groups. Rows come from GET /api/attendance/report/date-wise — the same
// day rows as the Report Builder, so the numbers agree — with the report's
// filters (Office / Project, Branch, Project, Employee, Department, Status)
// from the bar above. Access: the attendance_reports module, as before.

import React, { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, FileDown, FileSpreadsheet, Filter, Calendar, ChevronDown, LayoutGrid, List } from 'lucide-react';
import credenceLogo from '../assets/credence-logo.png';
import { apiUrl } from '../lib/api';
import { leaveCode, leaveTypeLabel } from '../lib/leaveCode';
import { drawPdfLetterhead, finalizePdfPageNumbers, loadImageElement } from '../lib/pdfLetterhead';
import { savePdfCrossPlatform, saveWorkbookCrossPlatform } from '../lib/saveFile';
import { EmailReportButton, emailReport } from '../lib/reportEmail';
import { STD_STYLES, STD_HEAD } from '../lib/pdfStandard';

interface Row {
  date: string;
  weekday: string;
  user_id: number;
  employee_name: string;
  employee_code: string;
  designation: string;
  department: string;
  status: 'present' | 'absent' | 'leave' | 'leave_pending' | 'holiday' | 'weekend' | 'off';
  in_time: string | null;
  out_time: string | null;
  work_hours: number | null;
  late: 'none' | 'delay' | 'extreme';
  late_minutes: number;
  source: string;
  project: string;
  leave_type: string;
  leave_half?: boolean;
  holiday: string;
  remarks?: string;
  shift_start?: string | null;
  shift_end?: string | null;
}
type Arrange = 'date_dept' | 'dept_date' | 'employee';
interface Report {
  from: string;
  to: string;
  rows: Row[];
  // For "Employee wise": Join Date / Branch per login, and each day's break
  // minutes ("uid|date") — null when this account may not see Break Time.
  employees?: Record<number, { joining_date: string | null; branch: string }>;
  breaks?: Record<string, number> | null;
}

// Names in order, "No department" last.
const byDeptName = (a: string, b: string) => (a === 'No department' ? 1 : b === 'No department' ? -1 : a.localeCompare(b));
const dhakaToday = () => new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const dmy = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
const t12 = (t: string | null) => {
  if (!t) return '—';
  const [h, m] = t.split(':').map(Number);
  return `${String(((h + 11) % 12) + 1).padStart(2, '0')}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
const hours = (h: number | null) => (h == null ? '—' : `${Math.floor(h)}h ${String(Math.round((h % 1) * 60)).padStart(2, '0')}m`);
const sourceLabel = (r: Row) => {
  const s = r.source === 'office' ? 'ZKT' : r.source === 'site' ? 'Team' : r.source ? 'GPS' : '';
  return [s, r.source !== 'office' && r.source !== 'site' ? r.project : ''].filter(Boolean).join(' · ') || '—';
};
// What a row is, for the chip, the PDF and Excel.
const statusOf = (r: Row): { label: string; cls: string } => {
  if (r.status === 'present') {
    if (r.late === 'extreme') return { label: 'Extreme Delay', cls: 'bg-rose-50 text-rose-700' };
    if (r.late === 'delay') return { label: 'Delay', cls: 'bg-amber-50 text-amber-700' };
    return { label: 'Present', cls: 'bg-emerald-50 text-emerald-700' };
  }
  if (r.status === 'absent') return { label: 'Absent', cls: 'bg-rose-50 text-rose-700' };
  if (r.status === 'leave') return { label: `Leave · ${leaveTypeLabel(r.leave_type)}${r.leave_half ? ' (half day)' : ''}`, cls: 'bg-cyan-50 text-cyan-700' };
  // A leave application still waiting for approval — not Absent, not yet Leave.
  if (r.status === 'leave_pending') return { label: `Leave · ${leaveTypeLabel(r.leave_type)}${r.leave_half ? ' (half day)' : ''} — pending`, cls: 'bg-amber-50 text-amber-800 border border-dashed border-amber-400' };
  if (r.status === 'weekend') return { label: 'Weekend', cls: 'bg-violet-50 text-violet-700' };
  if (r.status === 'off') return { label: 'Off (roster)', cls: 'bg-slate-100 text-slate-600' };
  return { label: r.holiday ? `Holiday · ${r.holiday}` : 'Holiday', cls: 'bg-orange-50 text-orange-700' };
};
const delayOf = (r: Row) => (r.status === 'present' && r.late !== 'none' && r.late_minutes > 0 ? String(r.late_minutes) : '—');

interface Counts { people: number; present: number; absent: number; leave: number; leavePending: number; delay: number }
const countsOf = (rows: Row[]): Counts => ({
  people: new Set(rows.map((r) => r.user_id)).size,
  present: rows.filter((r) => r.status === 'present').length,
  absent: rows.filter((r) => r.status === 'absent').length,
  leave: rows.filter((r) => r.status === 'leave').length,
  leavePending: rows.filter((r) => r.status === 'leave_pending').length,
  delay: rows.filter((r) => r.status === 'present' && r.late !== 'none').length
});
const countsText = (c: Counts) => `${c.people} ${c.people === 1 ? 'person' : 'people'} · Present ${c.present} · Absent ${c.absent} · Leave ${c.leave}${c.leavePending ? ` · Leave pending ${c.leavePending}` : ''} · Delay ${c.delay}`;

// The groups to draw: outer header, inner header (range only), rows.
type Block = { outer: string; outerCounts: Counts; inner: { title: string | null; counts: Counts | null; rows: Row[] }[] };
const groupRows = (rows: Row[], arrange: Arrange, range: boolean): Block[] => {
  const by = (xs: Row[], key: (r: Row) => string) => {
    const m = new Map<string, Row[]>();
    for (const r of xs) {
      const k = key(r);
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(r);
    }
    return m;
  };
  const byName = (a: Row, b: Row) => a.employee_name.localeCompare(b.employee_name);
  const outerKey = (r: Row) => (range && arrange === 'date_dept' ? r.date : r.department);
  const innerKey = (r: Row) => (arrange === 'date_dept' ? r.department : r.date);
  const outers = [...by(rows, outerKey).entries()].sort((a, b) => byDeptName(a[0], b[0]));
  return outers.map(([k, rs]) => ({
    outer: range && arrange === 'date_dept' ? `${dmy(k)} (${rs[0].weekday})` : k,
    outerCounts: countsOf(rs),
    inner: range
      ? [...by(rs, innerKey).entries()]
          .sort((a, b) => byDeptName(a[0], b[0]))
          .map(([ik, irs]) => ({ title: arrange === 'date_dept' ? ik : `${dmy(ik)} (${irs[0].weekday})`, counts: countsOf(irs), rows: irs.sort(byName) }))
      : [{ title: null, counts: null, rows: rs.sort(byName) }]
  }));
};

// ---- Employee wise (one section per person, as the old PiHR report) -------
// Status as a short code: P Present, D Delay, ED Extreme delay, A Absent,
// L:CL / L:SL / L:LWP Leave (½ half day, (P) waiting for approval),
// W Weekend, H Holiday, OFF Roster off.
const empCode = (r: Row): string => {
  if (r.status === 'present') return r.late === 'extreme' ? 'ED' : r.late === 'delay' ? 'D' : 'P';
  if (r.status === 'absent') return 'A';
  if (r.status === 'leave' || r.status === 'leave_pending') {
    const t = String(r.leave_type || '').toLowerCase();
    const base = t === 'casual' ? 'CL' : t === 'sick' ? 'SL' : t === 'without_pay' ? 'LWP' : leaveCode(t);
    return `L:${base}${r.leave_half ? '½' : ''}${r.status === 'leave_pending' ? ' (P)' : ''}`;
  }
  if (r.status === 'weekend') return 'W';
  if (r.status === 'off') return 'OFF';
  return 'H';
};
const EMP_CODE_CLS: Record<string, string> = {
  P: 'bg-emerald-50 text-emerald-700',
  D: 'bg-amber-50 text-amber-700',
  ED: 'bg-rose-50 text-rose-700',
  A: 'bg-rose-50 text-rose-700',
  W: 'bg-violet-50 text-violet-700',
  H: 'bg-orange-50 text-orange-700',
  OFF: 'bg-slate-100 text-slate-600'
};
const empCodeCls = (c: string) => (c.endsWith('(P)') ? 'bg-amber-50 text-amber-800 border border-dashed border-amber-400' : c.startsWith('L:') ? 'bg-cyan-50 text-cyan-700' : EMP_CODE_CLS[c] || 'bg-slate-100 text-slate-600');
const EMP_LEGEND = 'P = Present · D = Delay · ED = Extreme delay · A = Absent · L:CL / L:SL / L:LWP = Leave (½ = half day) · (P) = leave waiting for approval · W = Weekend · H = Holiday · OFF = Roster off';
const breakText = (m: number | undefined) => (m == null ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')} hr ${String(m % 60).padStart(2, '0')} min`);
const empRemarks = (r: Row) =>
  [
    r.status === 'holiday' && r.holiday ? `Holiday · ${r.holiday}` : '',
    r.status === 'leave' ? `${leaveTypeLabel(r.leave_type)} leave${r.leave_half ? ' (half day)' : ''}` : '',
    r.status === 'leave_pending' ? `${leaveTypeLabel(r.leave_type)} leave — waiting for approval` : '',
    r.remarks || ''
  ]
    .filter(Boolean)
    .join(' · ');
interface Person {
  r: Row;
  joining: string;
  branch: string;
  shift: string;
  rows: Row[];
  summary: string;
}
const personsOf = (data: Report): Person[] => {
  const m = new Map<number, Row[]>();
  for (const r of data.rows) {
    if (!m.has(r.user_id)) m.set(r.user_id, []);
    m.get(r.user_id)!.push(r);
  }
  const out: Person[] = [];
  for (const [uid, rs] of m) {
    rs.sort((a, b) => a.date.localeCompare(b.date));
    const r = rs[0];
    const e = data.employees?.[uid];
    // The shift most of the days had.
    const tally = new Map<string, number>();
    for (const x of rs) if (x.shift_start && x.shift_end && x.status !== 'off') tally.set(`${t12(x.shift_start)} – ${t12(x.shift_end)}`, (tally.get(`${t12(x.shift_start)} – ${t12(x.shift_end)}`) || 0) + 1);
    const shift = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '—';
    const pres = rs.filter((x) => x.status === 'present');
    const worked = pres.map((x) => x.work_hours).filter((h): h is number => h != null && h > 0);
    const n = (s: Row['status']) => rs.filter((x) => x.status === s).length;
    const parts = [
      `Present ${pres.length}`,
      `Delay ${pres.filter((x) => x.late !== 'none').length}`,
      `Absent ${n('absent')}`,
      `Leave ${n('leave')}`,
      n('leave_pending') ? `Leave pending ${n('leave_pending')}` : '',
      `Weekend ${n('weekend')}`,
      `Holiday ${n('holiday')}`,
      n('off') ? `Off ${n('off')}` : '',
      `Avg. work ${worked.length ? hours(worked.reduce((a, b) => a + b, 0) / worked.length) : '—'}`,
      `Total delay ${pres.reduce((a, x) => a + (x.late !== 'none' ? x.late_minutes : 0), 0)} min`
    ].filter(Boolean);
    out.push({ r, joining: e?.joining_date ? dmy(e.joining_date) : '—', branch: e?.branch || '—', shift, rows: rs, summary: parts.join(' · ') });
  }
  return out.sort((a, b) => byDeptName(a.r.department, b.r.department) || a.r.employee_name.localeCompare(b.r.employee_name));
};

export const AttendanceDateWise: React.FC<{
  token: string;
  // Adds the report's filters (Office / Project, Branch, Project, Employee,
  // Department, Status) to a request.
  applyFilters: (params: URLSearchParams) => void;
  // The same filters as words, for the PDF letterhead.
  filterLabels: () => [string, string][];
  canEmail: boolean;
}> = ({ token, applyFilters, filterLabels, canEmail }) => {
  const [range, setRange] = useState(false);
  const [from, setFrom] = useState(dhakaToday());
  const [to, setTo] = useState(dhakaToday());
  const [arrange, setArrange] = useState<Arrange>('date_dept');
  const [data, setData] = useState<Report | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [pdfMenu, setPdfMenu] = useState(false);

  const load = async (f = from, t = range ? to : from) => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      applyFilters(params);
      params.set('from', f);
      params.set('to', t);
      const res = await fetch(apiUrl(`/api/attendance/report/date-wise?${params.toString()}`), { headers: { Authorization: `Bearer ${token}` } });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'Could not load the report.');
      setData(d);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };
  const step = (n: number) => {
    const d = addDays(from, n);
    if (d > dhakaToday()) return;
    setFrom(d);
    void load(d, d);
  };

  const isRange = !!data && data.from !== data.to;
  const blocks = useMemo(() => (data ? groupRows(data.rows, arrange, isRange) : []), [data, arrange, isRange]);
  const totals = useMemo(() => countsOf(data?.rows || []), [data]);
  const title = data ? (isRange ? `${dmy(data.from)} to ${dmy(data.to)}` : dmy(data.from)) : '';
  const byEmployee = isRange && arrange === 'employee';
  const persons = useMemo(() => (data && byEmployee ? personsOf(data) : []), [data, byEmployee]);
  const showBreak = !!data?.breaks;
  const EMP_HEAD = ['Date', 'Status', 'In Time', 'Out Time', 'Work hours', ...(showBreak ? ['Break Time'] : []), 'Delay (min)', 'Source / Project', 'Remarks'];
  const empCells = (r: Row) => {
    const none = r.status !== 'present';
    const br = data?.breaks ? data.breaks[`${r.user_id}|${r.date}`] ?? (r.status === 'present' ? 0 : undefined) : undefined;
    return [
      `${dmy(r.date)} (${r.weekday.slice(0, 3)})`,
      empCode(r),
      none ? '-' : t12(r.in_time),
      none ? '-' : t12(r.out_time),
      none ? '-' : hours(r.work_hours),
      ...(showBreak ? [none && br == null ? '-' : breakText(br)] : []),
      delayOf(r) === '—' ? '' : delayOf(r),
      none ? '' : sourceLabel(r),
      empRemarks(r)
    ];
  };

  const HEAD = ['Emp. ID', 'Employee', 'Designation', 'In', 'Out', 'Work hours', 'Delay (min)', 'Status', 'Source / Project', 'Remarks'];
  const cells = (r: Row) => [r.employee_code || '—', r.employee_name, r.designation || '—', t12(r.in_time), t12(r.out_time), hours(r.work_hours), delayOf(r), statusOf(r).label, sourceLabel(r), r.remarks || ''];

  const exportPdf = async (mode: 'save' | 'email' = 'save'): Promise<any> => {
    if (!data) return;
    if (byEmployee) return exportEmployeePdf(mode);
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import('../lib/jspdf'), import('jspdf-autotable')]);
    const logoImg = await loadImageElement(credenceLogo);
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const letterheadOptions = {
      reportTitle: 'Monthly Attendance Report — Date Wise',
      filters: [['Date', title], ...filterLabels()] as [string, string][]
    };
    const startY = drawPdfLetterhead(doc, logoImg, letterheadOptions);
    const body: any[] = [];
    for (const b of blocks) {
      body.push([{ content: `${b.outer}    —    ${countsText(b.outerCounts)}`, colSpan: HEAD.length, styles: { fillColor: [255, 233, 214], textColor: [154, 52, 18], fontStyle: 'bold' } }]);
      for (const g of b.inner) {
        if (g.title) body.push([{ content: `${g.title}    —    ${countsText(g.counts!)}`, colSpan: HEAD.length, styles: { fillColor: [248, 245, 241], textColor: [60, 40, 20], fontStyle: 'bold' } }]);
        for (const r of g.rows) body.push(cells(r));
      }
    }
    autoTable(doc, {
      theme: 'grid',
      startY,
      margin: { top: startY, left: 8, right: 8 },
      head: [HEAD],
      body,
      showHead: 'everyPage',
      styles: { ...STD_STYLES, fontSize: 7.2, cellPadding: 1.3, overflow: 'linebreak' },
      headStyles: { ...STD_HEAD, fontSize: 7.2 },
      columnStyles: { 9: { cellWidth: 46 } },
      didParseCell: (d: any) => {
        if (d.section !== 'body' || d.column.index !== 7) return;
        const v = String(d.cell.raw || '');
        if (v.startsWith('Present')) d.cell.styles.textColor = [5, 150, 105];
        else if (v.startsWith('Absent') || v.startsWith('Extreme')) d.cell.styles.textColor = [225, 29, 72];
        else if (v.startsWith('Delay')) d.cell.styles.textColor = [180, 110, 0];
        else if (v.startsWith('Leave') && v.endsWith('pending')) { d.cell.styles.textColor = [180, 83, 9]; d.cell.styles.fillColor = [254, 243, 199]; }
        else if (v.startsWith('Leave')) d.cell.styles.textColor = [14, 116, 144];
      },
      didDrawPage: () => {
        drawPdfLetterhead(doc, logoImg, letterheadOptions);
      }
    });
    const y = (doc as any).lastAutoTable.finalY + 7;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    doc.text(`Total — ${countsText(totals)}`, 8, y);
    finalizePdfPageNumbers(doc);
    const fileName = `Date_Wise_Attendance_${data.from}${isRange ? `_to_${data.to}` : ''}.pdf`;
    if (mode === 'email') return emailReport(doc, { fileName, title: letterheadOptions.reportTitle });
    await savePdfCrossPlatform(doc, fileName);
  };

  // Export PDF — "Day by day (In / Out)": the monthly sheet's layout for any
  // range. One column per date, two lines per person (In, Out) — W / H / L /
  // A / O for a day without punches — and a Total column (Present, Absent,
  // Leave, Delay, Avg. working hours over the whole range). Department by
  // Department; a long range is cut into blocks of 16 dates, each block
  // listing everyone again.
  const exportGridPdf = async (mode: 'save' | 'email' = 'save') => {
    if (!data || !data.rows.length) return;
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import('../lib/jspdf'), import('jspdf-autotable')]);
    const logoImg = await loadImageElement(credenceLogo);
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const dates: string[] = [];
    for (let d = data.from; d <= data.to; d = addDays(d, 1)) dates.push(d);
    const reportTitle = `Attendance Report (${dmy(data.from)} To ${dmy(data.to)})`;
    const letterheadOptions = { reportTitle, filters: filterLabels() };
    // People, Department by Department, each with their day rows.
    const people = new Map<number, { r: Row; days: Map<string, Row> }>();
    for (const r of data.rows) {
      if (!people.has(r.user_id)) people.set(r.user_id, { r, days: new Map() });
      people.get(r.user_id)!.days.set(r.date, r);
    }
    const depts = new Map<string, { r: Row; days: Map<string, Row> }[]>();
    for (const p of people.values()) {
      const k = p.r.department || 'No department';
      if (!depts.has(k)) depts.set(k, []);
      depts.get(k)!.push(p);
    }
    const deptList = [...depts.entries()].sort((a, b) => byDeptName(a[0], b[0]));
    for (const [, list] of deptList) list.sort((a, b) => a.r.employee_name.localeCompare(b.r.employee_name));
    const total = (days: Map<string, Row>) => {
      const rs = [...days.values()];
      const pres = rs.filter((x) => x.status === 'present');
      const worked = pres.map((x) => x.work_hours).filter((h): h is number => h != null && h > 0);
      const lines = [`Present : ${pres.length}`, `Absent : ${rs.filter((x) => x.status === 'absent').length}`];
      const lv = rs.filter((x) => x.status === 'leave').length;
      if (lv) lines.push(`Leave : ${lv}`);
      const lp = rs.filter((x) => x.status === 'leave_pending').length;
      if (lp) lines.push(`Leave pending : ${lp}`);
      const dl = pres.filter((x) => x.late !== 'none').length;
      if (dl) lines.push(`Delay : ${dl}`);
      lines.push(`Avg. Working Hours: ${worked.length ? (worked.reduce((a, b) => a + b, 0) / worked.length).toFixed(2) : '0'} (H)`);
      return lines.join('\n');
    };
    const symbol = (x: Row | undefined) =>
      !x ? '' : x.status === 'weekend' ? 'W' : x.status === 'holiday' ? 'H' : x.status === 'leave' ? leaveCode(x.leave_type, false, x.leave_half) : x.status === 'leave_pending' ? leaveCode(x.leave_type, true, x.leave_half) : x.status === 'off' ? 'O' : x.status === 'absent' ? 'A' : '';
    // Every date of a month fits across one landscape page; a longer range
    // (up to 92 days) is cut into blocks of 31.
    const CHUNK = 31;
    let startY = drawPdfLetterhead(doc, logoImg, letterheadOptions);
    for (let c = 0; c < dates.length; c += CHUNK) {
      const part = dates.slice(c, c + CHUNK);
      const pageW = doc.internal.pageSize.getWidth();
      const NAME_W = part.length > 20 ? 30 : 34;
      const TOTAL_W = part.length > 20 ? 27 : 34;
      const colW = Math.min(16, (pageW - 12 - NAME_W - 8 - TOTAL_W) / part.length);
      // Narrow day columns: the time on two lines ("08:57" / "AM").
      const tm = (t: string | null) => {
        const v = t12(t).replace('—', '-');
        return colW < 11.5 ? v.replace(' ', '\n') : v;
      };
      const fs = colW < 8 ? 5 : colW < 11.5 ? 5.4 : 5.8;
      const head = [[
        'Employee',
        'In/Out',
        ...part.map((d) => `${Number(d.slice(8, 10))}\n${new Date(`${d}T00:00:00Z`).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })}`),
        dates.length > CHUNK ? 'Total (whole range)' : 'Total'
      ]];
      const body: any[] = [];
      const dateCol = new Map<number, string>();
      for (const [dept, list] of deptList) {
        body.push([{ content: `${dept} — ${list.length} ${list.length === 1 ? 'person' : 'people'}`, colSpan: part.length + 3, styles: { fillColor: [255, 233, 214], textColor: [154, 52, 18], fontStyle: 'bold', halign: 'left' } }]);
        for (const p of list) {
          const name = [p.r.employee_code, p.r.employee_name, p.r.designation].filter(Boolean).join('\n');
          const inRow: any[] = [
            { content: name, rowSpan: 2, styles: { halign: 'left', valign: 'middle' } },
            'In'
          ];
          const outRow: any[] = ['Out'];
          part.forEach((d) => {
            const x = p.days.get(d);
            if (x && x.status === 'present') {
              const late = x.late !== 'none';
              inRow.push({ content: tm(x.in_time), styles: late ? { textColor: x.late === 'extreme' ? [225, 29, 72] : [180, 110, 0] } : {} });
              outRow.push(tm(x.out_time));
            } else {
              inRow.push({ content: symbol(x), rowSpan: 2, styles: { valign: 'middle', fontStyle: 'bold' } });
            }
          });
          inRow.push({ content: total(p.days), rowSpan: 2, styles: { halign: 'right', valign: 'middle', fontStyle: 'bold' } });
          body.push(inRow, outRow);
        }
      }
      part.forEach((d, i) => dateCol.set(i + 2, d));
      if (c > 0) {
        doc.addPage();
        startY = drawPdfLetterhead(doc, logoImg, letterheadOptions);
      }
      autoTable(doc, {
        theme: 'grid',
        startY,
        margin: { top: startY, left: 6, right: 6, bottom: 12 },
        head,
        body,
        showHead: 'everyPage',
        rowPageBreak: 'avoid',
        styles: { ...STD_STYLES, fontSize: fs, cellPadding: colW < 11.5 ? 0.5 : 0.9, halign: 'center', overflow: 'linebreak' },
        headStyles: { ...STD_HEAD, fontSize: fs, halign: 'center', cellPadding: 0.6 },
        columnStyles: {
          0: { cellWidth: NAME_W, halign: 'left' },
          1: { cellWidth: 8 },
          ...Object.fromEntries(part.map((_, i) => [i + 2, { cellWidth: colW }])),
          [part.length + 2]: { cellWidth: TOTAL_W, halign: 'right' }
        },
        didParseCell: (d: any) => {
          if (d.section !== 'body' || !dateCol.has(d.column.index)) return;
          const v = String(d.cell.raw?.content ?? d.cell.raw ?? '');
          if (v === 'A') d.cell.styles.textColor = [225, 29, 72];
          else if (v === 'W') d.cell.styles.textColor = [2, 132, 199];
          else if (v === 'H') d.cell.styles.textColor = [217, 119, 6];
          else if (v.endsWith('(P)')) { d.cell.styles.textColor = [180, 83, 9]; d.cell.styles.fillColor = [254, 243, 199]; d.cell.styles.fontSize = 4.4; }
          else if (/^(C|S|LWP|[A-Z])½?$/.test(v) && v !== 'O') d.cell.styles.textColor = [13, 148, 136];
        },
        didDrawPage: () => {
          drawPdfLetterhead(doc, logoImg, letterheadOptions);
        }
      });
    }
    const y = (doc as any).lastAutoTable.finalY + 6;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text('W = Weekend   H = Holiday   C / S / LWP = Casual / Sick / Without pay leave   ½ = Half day   (P) = Leave pending approval   A = Absent   O = Off (roster)   Orange / red In time = Delay / Extreme delay', 6, Math.min(y, doc.internal.pageSize.getHeight() - 14));
    finalizePdfPageNumbers(doc);
    const fileName = `Attendance_In_Out_${data.from}_to_${data.to}.pdf`;
    if (mode === 'email') return emailReport(doc, { fileName, title: reportTitle });
    await savePdfCrossPlatform(doc, fileName);
  };

  // Export PDF — Employee wise: A4 portrait, each person from a new page —
  // the info box (Code, Name, Join Date, Designation, Branch, Department),
  // one line per date, then the person's summary and the code legend.
  const exportEmployeePdf = async (mode: 'save' | 'email' = 'save') => {
    if (!data || !persons.length) return;
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import('../lib/jspdf'), import('jspdf-autotable')]);
    const logoImg = await loadImageElement(credenceLogo);
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const reportTitle = `Attendance Report (${dmy(data.from)} To ${dmy(data.to)})`;
    const letterheadOptions = { reportTitle, filters: [] as [string, string][] };
    const statusCol = 1;
    persons.forEach((p, i) => {
      if (i > 0) doc.addPage();
      const startY = drawPdfLetterhead(doc, logoImg, letterheadOptions);
      autoTable(doc, {
        theme: 'grid',
        startY,
        margin: { top: startY, left: 10, right: 10 },
        body: [
          ['Employee Code', p.r.employee_code || '—', 'Designation', p.r.designation || '—'],
          ['Employee Name', p.r.employee_name, 'Branch', p.branch],
          ['Join Date', p.joining, 'Department', p.r.department || '—'],
          ['Shift', p.shift, 'Period', `${dmy(data.from)} to ${dmy(data.to)}`]
        ],
        styles: { ...STD_STYLES, fontSize: 8, cellPadding: 1.6 },
        columnStyles: { 0: { fontStyle: 'bold', cellWidth: 32 }, 2: { fontStyle: 'bold', cellWidth: 30 } }
      });
      autoTable(doc, {
        theme: 'grid',
        startY: (doc as any).lastAutoTable.finalY + 4,
        margin: { top: startY, left: 10, right: 10, bottom: 14 },
        head: [EMP_HEAD],
        body: p.rows.map(empCells),
        showHead: 'everyPage',
        styles: { ...STD_STYLES, fontSize: 7, cellPadding: 1.2, overflow: 'linebreak' },
        headStyles: { ...STD_HEAD, fontSize: 7 },
        columnStyles: { 0: { cellWidth: 23 }, [statusCol]: { halign: 'center', fontStyle: 'bold' }, [EMP_HEAD.length - 1]: { cellWidth: 46 } },
        didParseCell: (d: any) => {
          if (d.section !== 'body' || d.column.index !== statusCol) return;
          const v = String(d.cell.raw || '');
          if (v === 'P') d.cell.styles.textColor = [5, 150, 105];
          else if (v === 'A' || v === 'ED') d.cell.styles.textColor = [225, 29, 72];
          else if (v === 'D') d.cell.styles.textColor = [180, 110, 0];
          else if (v.endsWith('(P)')) { d.cell.styles.textColor = [180, 83, 9]; d.cell.styles.fillColor = [254, 243, 199]; }
          else if (v.startsWith('L:')) d.cell.styles.textColor = [14, 116, 144];
          else if (v === 'W') d.cell.styles.textColor = [109, 40, 217];
          else if (v === 'H') d.cell.styles.textColor = [194, 65, 12];
        },
        didDrawPage: () => {
          drawPdfLetterhead(doc, logoImg, letterheadOptions);
        }
      });
      let y = (doc as any).lastAutoTable.finalY + 5;
      if (y > doc.internal.pageSize.getHeight() - 22) {
        doc.addPage();
        y = drawPdfLetterhead(doc, logoImg, letterheadOptions) + 2;
      }
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(15, 23, 42);
      doc.text(doc.splitTextToSize(p.summary, doc.internal.pageSize.getWidth() - 20), 10, y);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.5);
      doc.setTextColor(100, 116, 139);
      doc.text(doc.splitTextToSize(EMP_LEGEND, doc.internal.pageSize.getWidth() - 20), 10, y + 8);
    });
    finalizePdfPageNumbers(doc);
    const fileName = `Attendance_Employee_Wise_${data.from}_to_${data.to}.pdf`;
    if (mode === 'email') return emailReport(doc, { fileName, title: reportTitle });
    await savePdfCrossPlatform(doc, fileName);
  };

  const exportEmployeeExcel = async () => {
    if (!data) return;
    const XLSX = await import('xlsx');
    const aoa: any[][] = [[`Attendance Report (${dmy(data.from)} To ${dmy(data.to)}) — Employee wise`], ...filterLabels().map(([k, v]) => [k, v]), []];
    const merges: any[] = [];
    for (const p of persons) {
      merges.push({ s: { r: aoa.length, c: 0 }, e: { r: aoa.length, c: EMP_HEAD.length - 1 } });
      aoa.push([`${p.r.employee_name} — ${p.r.employee_code || ''}`]);
      aoa.push(['Employee Code', p.r.employee_code || '—', 'Designation', p.r.designation || '—']);
      aoa.push(['Employee Name', p.r.employee_name, 'Branch', p.branch]);
      aoa.push(['Join Date', p.joining, 'Department', p.r.department || '—']);
      aoa.push(['Shift', p.shift]);
      aoa.push(EMP_HEAD);
      for (const r of p.rows) aoa.push(empCells(r));
      aoa.push([p.summary], []);
    }
    aoa.push([EMP_LEGEND]);
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!merges'] = merges;
    ws['!cols'] = [18, 12, 12, 12, 11, ...(showBreak ? [14] : []), 11, 26, 40].map((w) => ({ wch: w }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Employee wise');
    await saveWorkbookCrossPlatform(wb, `Attendance_Employee_Wise_${data.from}_to_${data.to}.xlsx`);
  };

  const exportExcel = async () => {
    if (!data) return;
    if (byEmployee) return exportEmployeeExcel();
    const XLSX = await import('xlsx');
    const aoa: any[][] = [[`Date Wise Attendance — ${title}`], ...filterLabels().map(([k, v]) => [k, v]), [], HEAD];
    const merges: any[] = [];
    const header = (text: string) => {
      merges.push({ s: { r: aoa.length, c: 0 }, e: { r: aoa.length, c: HEAD.length - 1 } });
      aoa.push([text]);
    };
    for (const b of blocks) {
      header(`${b.outer} — ${countsText(b.outerCounts)}`);
      for (const g of b.inner) {
        if (g.title) header(`   ${g.title} — ${countsText(g.counts!)}`);
        for (const r of g.rows) aoa.push(cells(r));
      }
    }
    aoa.push([], [`Total — ${countsText(totals)}`]);
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!merges'] = merges;
    ws['!cols'] = [12, 26, 24, 10, 10, 11, 11, 18, 26, 36].map((w) => ({ wch: w }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Date Wise');
    await saveWorkbookCrossPlatform(wb, `Date_Wise_Attendance_${data.from}${isRange ? `_to_${data.to}` : ''}.xlsx`);
  };

  const seg = (on: boolean) => `px-3 py-1.5 text-xs font-semibold transition-colors ${on ? 'bg-blue-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`;
  const field = 'text-xs px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none';

  return (
    <div className="p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-end gap-2.5">
        <div>
          <label className="block text-[10px] font-semibold text-slate-500 mb-1">Range</label>
          <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden">
            <button type="button" className={seg(!range)} onClick={() => setRange(false)}>Single date</button>
            <button type="button" className={seg(range)} onClick={() => setRange(true)}>Date range</button>
          </div>
        </div>
        {range ? (
          <>
            <div>
              <label className="block text-[10px] font-semibold text-slate-500 mb-1">From</label>
              <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={field} />
            </div>
            <div>
              <label className="block text-[10px] font-semibold text-slate-500 mb-1">To</label>
              <input type="date" value={to} min={from} max={dhakaToday()} onChange={(e) => setTo(e.target.value)} className={field} />
            </div>
          </>
        ) : (
          <div>
            <label className="block text-[10px] font-semibold text-slate-500 mb-1">Date</label>
            <div className="flex items-center gap-1">
              <button type="button" aria-label="Previous day" onClick={() => step(-1)} className="p-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50"><ChevronLeft className="w-3.5 h-3.5" /></button>
              <input type="date" value={from} max={dhakaToday()} onChange={(e) => setFrom(e.target.value)} className={field} />
              <button type="button" aria-label="Next day" onClick={() => step(1)} disabled={from >= dhakaToday()} className="p-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40"><ChevronRight className="w-3.5 h-3.5" /></button>
            </div>
          </div>
        )}
        {range && (
          <div>
            <label className="block text-[10px] font-semibold text-slate-500 mb-1">Arrange</label>
            <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden">
              <button type="button" className={seg(arrange === 'date_dept')} onClick={() => setArrange('date_dept')}>Date › Department</button>
              <button type="button" className={seg(arrange === 'dept_date')} onClick={() => setArrange('dept_date')}>Department › Date</button>
              <button type="button" className={seg(arrange === 'employee')} onClick={() => setArrange('employee')}>Employee wise</button>
            </div>
          </div>
        )}
        <button type="button" onClick={() => void load()} className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium whitespace-nowrap">
          <Filter className="w-3.5 h-3.5" /> Apply
        </button>
        <span className="flex-1" />
        {isRange && !byEmployee ? (
          // A range: the day-by-day In / Out sheet (like the monthly one) or the list.
          <div className="relative">
            <button type="button" onClick={() => setPdfMenu((o) => !o)} disabled={!data || !data.rows.length} aria-haspopup="menu" aria-expanded={pdfMenu} className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-medium whitespace-nowrap disabled:opacity-50">
              <FileDown className="w-3.5 h-3.5" /> Export PDF <ChevronDown className="w-3 h-3" />
            </button>
            {pdfMenu && (
              <>
                <div className="fixed inset-0 z-30" aria-hidden="true" onClick={() => setPdfMenu(false)} />
                <div role="menu" className="absolute right-0 mt-1 z-40 w-72 bg-white border border-slate-200 rounded-xl shadow-lg p-1">
                  <button type="button" role="menuitem" onClick={() => { setPdfMenu(false); void exportGridPdf(); }} className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 flex gap-2">
                    <LayoutGrid className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    <span><span className="block text-xs font-semibold text-slate-800">Day by day — In / Out</span><span className="block text-[11px] text-slate-500">A column per date, In and Out times, Present / Absent / Avg. hours</span></span>
                  </button>
                  <button type="button" role="menuitem" onClick={() => { setPdfMenu(false); void exportPdf(); }} className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 flex gap-2">
                    <List className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
                    <span><span className="block text-xs font-semibold text-slate-800">List</span><span className="block text-[11px] text-slate-500">One line per person per day (as on screen)</span></span>
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <button type="button" onClick={() => void exportPdf()} disabled={!data || !data.rows.length} className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-medium whitespace-nowrap disabled:opacity-50">
            <FileDown className="w-3.5 h-3.5" /> Export PDF
          </button>
        )}
        <button type="button" onClick={() => void exportExcel()} disabled={!data || !data.rows.length} className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg border border-emerald-600 bg-white hover:bg-emerald-50 text-emerald-700 font-medium whitespace-nowrap disabled:opacity-50">
          <FileSpreadsheet className="w-3.5 h-3.5" /> Excel
        </button>
        {canEmail && <EmailReportButton onClick={() => void exportPdf('email')} disabled={!data || !data.rows.length} className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg border border-emerald-600 bg-white hover:bg-emerald-50 text-emerald-700 font-medium whitespace-nowrap disabled:opacity-50" />}
      </div>

      {error && <p className="text-xs text-rose-600">{error}</p>}
      {loading ? (
        <p className="text-xs text-slate-400 text-center py-12">Loading report...</p>
      ) : !data ? (
        <div className="text-center text-xs text-slate-400 py-12 flex flex-col items-center gap-2">
          <Calendar className="w-6 h-6 text-slate-300" />
          Pick a date (or a range) and click Apply.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5">
            {([
              ['Employees', totals.people, 'bg-white'],
              ['Present', totals.present, 'bg-emerald-50 text-emerald-800'],
              ['Absent', totals.absent, 'bg-rose-50 text-rose-800'],
              ['On leave', totals.leave, 'bg-cyan-50 text-cyan-800'],
              ['Leave pending', totals.leavePending, 'bg-amber-50 text-amber-800 border-dashed border-amber-300'],
              ['Delay', totals.delay, 'bg-amber-50 text-amber-800']
            ] as [string, number, string][]).map(([l, v, c]) => (
              <div key={l} className={`rounded-xl border ${c.includes("border-") ? "" : "border-slate-200"} px-3.5 py-2.5 ${c}`}>
                <p className="text-[11px] font-medium opacity-80">{l}</p>
                <p className="text-xl font-bold">{v}</p>
              </div>
            ))}
          </div>
          <h4 className="text-sm font-bold text-slate-900">Attendance · {title}</h4>
          {data.rows.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-8">Nobody matches these filters.</p>
          ) : byEmployee ? (
            <div className="space-y-4">
              {persons.map((p) => (
                <div key={p.r.user_id} className="border border-slate-200 rounded-xl overflow-hidden">
                  <div className="grid grid-cols-2 lg:grid-cols-4 bg-slate-50 border-b border-slate-200 text-xs">
                    {([
                      ['Employee Code', p.r.employee_code || '—'],
                      ['Employee Name', p.r.employee_name],
                      ['Designation', p.r.designation || '—'],
                      ['Department', p.r.department || '—'],
                      ['Join Date', p.joining],
                      ['Branch', p.branch],
                      ['Shift', p.shift],
                      ['Period', title]
                    ] as [string, string][]).map(([k, v]) => (
                      <div key={k} className="px-3 py-2 border-r border-b border-slate-200/70">
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{k}</p>
                        <p className="font-semibold text-slate-900">{v}</p>
                      </div>
                    ))}
                  </div>
                  <div className="overflow-x-auto">
                    <table className="min-w-full text-xs">
                      <thead className="bg-white text-slate-500 text-[11px] uppercase tracking-wider">
                        <tr>{EMP_HEAD.map((h) => <th key={h} className={`px-3 py-2.5 whitespace-nowrap ${h === 'Status' ? 'text-center' : 'text-left'}`}>{h}</th>)}</tr>
                      </thead>
                      <tbody>
                        {p.rows.map((r) => {
                          const c = empCells(r);
                          const code = c[1];
                          const quiet = r.status === 'weekend' || r.status === 'holiday' || r.status === 'off';
                          return (
                            <tr key={r.date} className={`border-t border-slate-100 ${quiet ? 'bg-slate-50/60 text-slate-400' : 'hover:bg-slate-50/70'}`}>
                              {c.map((v, i) =>
                                i === 1 ? (
                                  <td key={i} className="px-3 py-2 text-center whitespace-nowrap"><span className={`inline-block min-w-[34px] rounded-md px-1.5 py-0.5 text-[11px] font-bold ${empCodeCls(code)}`}>{code}</span></td>
                                ) : (
                                  <td key={i} className={`px-3 py-2 ${i === c.length - 1 ? 'text-slate-500 max-w-[280px]' : 'whitespace-nowrap'}`}>{v}</td>
                                )
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div className="px-3 py-2 bg-slate-50 border-t border-slate-200 text-[11.5px] text-slate-700"><span className="font-semibold">Summary · </span>{p.summary}</div>
                </div>
              ))}
              <p className="text-[11px] text-slate-500"><span className="font-semibold">Status codes:</span> {EMP_LEGEND}</p>
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="min-w-full text-xs">
                <thead className="bg-slate-50 text-slate-500 text-[11px] uppercase tracking-wider">
                  <tr>{HEAD.map((h) => <th key={h} className="px-3 py-2.5 text-left whitespace-nowrap">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {blocks.map((b) => (
                    <React.Fragment key={b.outer}>
                      <tr className="bg-orange-50">
                        <td colSpan={HEAD.length} className="px-3 py-2 border-l-4 border-orange-500">
                          <span className="font-bold text-orange-700 text-[13px]">{b.outer}</span>
                          <span className="float-right text-[11.5px] text-slate-700">{countsText(b.outerCounts)}</span>
                        </td>
                      </tr>
                      {b.inner.map((g, gi) => (
                        <React.Fragment key={`${b.outer}-${gi}`}>
                          {g.title && (
                            <tr className="bg-slate-50">
                              <td colSpan={HEAD.length} className="px-3 py-1.5 pl-6">
                                <span className="font-semibold text-slate-800">{g.title}</span>
                                <span className="float-right text-[11px] text-slate-500">{countsText(g.counts!)}</span>
                              </td>
                            </tr>
                          )}
                          {g.rows.map((r) => {
                            const st = statusOf(r);
                            return (
                              <tr key={`${r.user_id}-${r.date}`} className="border-t border-slate-100 hover:bg-slate-50/70">
                                <td className="px-3 py-2 whitespace-nowrap text-slate-600">{r.employee_code || '—'}</td>
                                <td className="px-3 py-2 whitespace-nowrap font-semibold text-slate-900">{r.employee_name}</td>
                                <td className="px-3 py-2 text-slate-600">{r.designation || '—'}</td>
                                <td className="px-3 py-2 whitespace-nowrap">{t12(r.in_time)}</td>
                                <td className="px-3 py-2 whitespace-nowrap">{t12(r.out_time)}</td>
                                <td className="px-3 py-2 whitespace-nowrap">{hours(r.work_hours)}</td>
                                <td className="px-3 py-2 whitespace-nowrap">{delayOf(r)}</td>
                                <td className="px-3 py-2 whitespace-nowrap"><span className={`inline-block rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${st.cls}`}>{st.label}</span></td>
                                <td className="px-3 py-2 whitespace-nowrap text-slate-600">{sourceLabel(r)}</td>
                                <td className="px-3 py-2 text-slate-500 max-w-[260px] truncate" title={r.remarks || ''}>{r.remarks || ''}</td>
                              </tr>
                            );
                          })}
                        </React.Fragment>
                      ))}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
};
