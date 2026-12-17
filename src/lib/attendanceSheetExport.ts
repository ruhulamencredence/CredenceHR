/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Run Payroll -> Attendance Sheet (HR, step 2): the month's days as the
// company's paper "Employee Attendance Sheet" — Excel laid out like HR's own
// files (company and month on top, a two-row header, the Department / site
// cell merged down its people, the Note and sign-off lines underneath; one
// tab per sheet), and a PDF in the app's standard report look. Days only —
// never an amount.

import jsPDF from './jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import { finalizePdfPageNumbers } from './pdfLetterhead';
import { savePdfCrossPlatform } from './saveFile';
import { drawStandardHeader, loadPdfCompany, standardTable } from './pdfStandard';

export type SheetKey = 'head_office' | 'project' | 'security';
export const SHEETS: { key: SheetKey; label: string; by: string }[] = [
  { key: 'head_office', label: 'Head Office', by: 'Department' },
  { key: 'project', label: 'Project', by: 'Project / site' },
  { key: 'security', label: 'Security', by: 'Project / site' }
];

// Days a month is paid on, as on the paper sheet.
export const PAY_BASIS = 30;

export interface SheetRow {
  employee_code: string | null;
  employee_name: string;
  designation: string | null;
  group: string;
  present_days: number;
  weekly_holidays: number;
  govt_holidays: number;
  cl_days: number;
  sl_days: number;
  other_leave_days: number;
  absent_days: number;
  lwp_days: number;
  late_count: number;
  late_days: number;
  payable: number;
  remarks: string;
  fixed_salary: boolean;
  no_late_cut: boolean;
}

const blank = (n: number) => (n ? n : '');
const SIGN_OFF = 'Prepared by: Executive, HR & Admin      Checked by: Deputy Manager, HR & Admin      Authorized by: Director      Forwarded by: Director, Finance      Approved by: Managing Director';

function noteLines(rows: SheetRow[]): string[] {
  const fixed = rows.filter((r) => r.fixed_salary);
  const noLate = rows.filter((r) => r.no_late_cut);
  const out = ['Note:', '1. 3 late attendance = 1 day deduction.'];
  if (fixed.length) {
    out.push('Salary is not attendance-based:');
    fixed.forEach((r, i) => out.push(`   ${i + 1}. ${r.employee_name}${r.designation ? `, ${r.designation}` : ''}`));
  }
  if (noLate.length) {
    out.push('Salary is not late attendance-based:');
    noLate.forEach((r, i) => out.push(`   ${i + 1}. ${r.employee_name}${r.designation ? `, ${r.designation}` : ''}`));
  }
  return out;
}

const byGroup = (rows: SheetRow[]) => {
  const m = new Map<string, SheetRow[]>();
  for (const r of rows) m.set(r.group, [...(m.get(r.group) || []), r]);
  return [...m.entries()];
};

function sheetAoa(sheet: SheetKey, rows: SheetRow[], company: string, address: string | null, monthText: string) {
  const ho = sheet === 'head_office';
  const head1 = ho
    ? ['SL', 'Department', 'Sl. No', 'ID No.', 'Name of Employee', 'Designation', 'No of Days', '', '', 'Leave', '', 'Absent', 'Late Attendance', 'Total Deduction Day', 'Total Payable Days', 'Remarks']
    : ['SL', 'Project', 'SL', 'CHL ID', 'Name', 'Designation', 'Working Day', 'Casual Leave (CL)', 'Sick Leave (SL)', 'Govt./ Eid Holiday', 'Leave without Pay', 'Late Attendance', 'Late Deduction', 'Payable Working Days', 'Remarks'];
  const head2 = ho ? ['', '', '', '', '', '', 'Working Days', 'Weekly Holiday', 'Govt. Holiday/ SPL', 'CL', 'SL', '', '', '', '', ''] : null;
  const width = head1.length;
  const aoa: any[][] = [[company], [address || ''], [`Employee Attendance Sheet — ${SHEETS.find((s) => s.key === sheet)!.label} · Month of ${monthText}`], head1];
  if (head2) aoa.push(head2);
  const merges: XLSX.Range[] = [0, 1, 2].map((r) => ({ s: { r, c: 0 }, e: { r, c: width - 1 } }));
  if (ho) {
    // Two-row header: single columns span both rows, the groups span across.
    for (const c of [0, 1, 2, 3, 4, 5, 11, 12, 13, 14, 15]) merges.push({ s: { r: 3, c }, e: { r: 4, c } });
    merges.push({ s: { r: 3, c: 6 }, e: { r: 3, c: 8 } }, { s: { r: 3, c: 9 }, e: { r: 3, c: 10 } });
  }
  let sl = 0;
  byGroup(rows).forEach(([group, list], gi) => {
    const start = aoa.length;
    list.forEach((r, i) => {
      sl++;
      const lead = [i === 0 ? gi + 1 : '', i === 0 ? group : '', sl, r.employee_code || '', r.employee_name, r.designation || ''];
      aoa.push(
        ho
          ? [...lead, r.present_days, blank(r.weekly_holidays), blank(r.govt_holidays), blank(r.cl_days), blank(r.sl_days + r.other_leave_days), blank(r.absent_days + r.lwp_days), blank(r.late_count), blank(r.late_days), r.payable, r.remarks]
          : [...lead, PAY_BASIS, blank(r.cl_days), blank(r.sl_days + r.other_leave_days), blank(r.govt_holidays), blank(r.absent_days + r.lwp_days), blank(r.late_count), blank(r.late_days), r.payable, r.remarks]
      );
    });
    if (list.length > 1) for (const c of [0, 1]) merges.push({ s: { r: start, c }, e: { r: start + list.length - 1, c } });
  });
  aoa.push([]);
  aoa.push([SIGN_OFF]);
  merges.push({ s: { r: aoa.length - 1, c: 0 }, e: { r: aoa.length - 1, c: width - 1 } });
  aoa.push([]);
  for (const line of noteLines(rows)) aoa.push(['', '', line]);
  return { aoa, merges, width, ho };
}

/** One workbook, one tab per sheet that has people; the active company's name and address on top. */
export async function downloadAttendanceExcel(token: string, bySheet: Record<SheetKey, SheetRow[]>, monthText: string, fileMonth: string) {
  const co = await loadPdfCompany(token);
  const wb = XLSX.utils.book_new();
  for (const s of SHEETS) {
    const rows = bySheet[s.key] || [];
    if (!rows.length) continue;
    const { aoa, merges, ho } = sheetAoa(s.key, rows, co.name, co.address, monthText);
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!merges'] = merges;
    ws['!cols'] = (ho ? [5, 18, 6, 11, 26, 20, 9, 9, 10, 5, 5, 8, 9, 10, 10, 24] : [5, 22, 5, 11, 26, 18, 9, 9, 9, 10, 10, 9, 9, 11, 24]).map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, ws, s.label);
  }
  XLSX.writeFile(wb, `Attendance Sheet — ${fileMonth}.xlsx`);
}

/** The app's standard report PDF, one section per sheet. */
export async function downloadAttendancePdf(token: string, bySheet: Record<SheetKey, SheetRow[]>, monthText: string, fileMonth: string) {
  const co = await loadPdfCompany(token);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  let first = true;
  for (const s of SHEETS) {
    const rows = bySheet[s.key] || [];
    if (!rows.length) continue;
    if (!first) doc.addPage();
    first = false;
    const y = drawStandardHeader(doc, co, `Employee Attendance Sheet — ${s.label}`, [
      ['Month', monthText],
      ['Grouped by', s.by],
      ['Employees', String(rows.length)]
    ]);
    const ho = s.key === 'head_office';
    const head = ho
      ? [['Sl', 'ID No.', 'Name of Employee', 'Designation', 'Working', 'Weekly Hol.', 'Govt. Hol.', 'CL', 'SL', 'Absent', 'Late', 'Deduction', 'Payable', 'Remarks']]
      : [['Sl', 'CHL ID', 'Name', 'Designation', 'Working Day', 'CL', 'SL', 'Govt./Eid Hol.', 'LWP', 'Late', 'Late Ded.', 'Payable', 'Remarks']];
    const width = head[0].length;
    const body: any[] = [];
    let sl = 0;
    for (const [group, list] of byGroup(rows)) {
      body.push([{ content: group, colSpan: width, styles: { fillColor: [255, 243, 230], textColor: [154, 52, 18], fontStyle: 'bold' } }]);
      for (const r of list) {
        sl++;
        const lead = [sl, r.employee_code || '', r.employee_name + (r.fixed_salary ? ' (Fixed)' : r.no_late_cut ? ' (No late cut)' : ''), r.designation || ''];
        body.push(
          ho
            ? [...lead, r.present_days, blank(r.weekly_holidays), blank(r.govt_holidays), blank(r.cl_days), blank(r.sl_days + r.other_leave_days), blank(r.absent_days + r.lwp_days), blank(r.late_count), blank(r.late_days), r.payable, r.remarks]
            : [...lead, PAY_BASIS, blank(r.cl_days), blank(r.sl_days + r.other_leave_days), blank(r.govt_holidays), blank(r.absent_days + r.lwp_days), blank(r.late_count), blank(r.late_days), r.payable, r.remarks]
        );
      }
    }
    autoTable(doc, {
      ...standardTable(y),
      head,
      body,
      foot: [[{ content: `Total payable days: ${rows.reduce((a, r) => a + r.payable, 0)}`, colSpan: width, styles: { halign: 'right' } }]]
    } as any);
    let ny = ((doc as any).lastAutoTable?.finalY || y) + 6;
    doc.setFontSize(7);
    for (const line of [SIGN_OFF, '', ...noteLines(rows)]) {
      if (ny > doc.internal.pageSize.getHeight() - 12) {
        doc.addPage();
        ny = 16;
      }
      doc.text(line, 14, ny);
      ny += 3.6;
    }
  }
  finalizePdfPageNumbers(doc);
  await savePdfCrossPlatform(doc, `Attendance Sheet — ${fileMonth}.pdf`);
}
