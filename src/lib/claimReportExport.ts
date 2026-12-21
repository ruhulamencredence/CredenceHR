/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Bill Disbursement -> Claim Report: the PDF (the app's standard report look,
// like the Claim Report HR used to print) and the Excel of the rows on screen.

import jsPDF from './jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import { finalizePdfPageNumbers } from './pdfLetterhead';
import { drawStandardHeader, loadPdfCompany, standardTable } from './pdfStandard';
import { savePdfCrossPlatform, showPdfInTab } from './saveFile';

export interface ClaimRow {
  id: number;
  claim_no: string;
  user_id: number;
  name: string;
  code: string;
  designation: string;
  department: string;
  branch: string;
  created: string;
  claim_date: string;
  status_date: string;
  category: string;
  description: string;
  status: string;
  claim_amount: number;
  approved_amount: number;
  disbursed_amount: number;
  remaining_amount: number;
  items?: { category: string; date: string; amount: number; description: string }[];
  history?: { step: number | null; approver: string; action: string; date: string; note: string }[];
}

// Employee wise = one row a person (their claims added up); Department wise =
// a total a department, then its people one row each.
export type ReportMode = 'summary' | 'details' | 'employee' | 'department';

export const REPORT_TITLE: Record<ReportMode, string> = {
  summary: 'Claim Report',
  details: 'Claim Report — Details',
  employee: 'Claim Report — Employee wise',
  department: 'Claim Report — Department wise'
};

export const STATUS_LABEL: Record<string, string> = { InBill: 'On a bill' };
export const statusLabel = (s: string) => STATUS_LABEL[s] || s;
export const dmy = (s: string) => (s ? s.split('-').reverse().join('-') : '');
export const amt = (n: number) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export interface Totals {
  claims: number;
  employees: number;
  claim: number;
  approved: number;
  disbursed: number;
  remaining: number;
}
export const totalsOf = (rows: ClaimRow[]): Totals => ({
  claims: rows.length,
  employees: new Set(rows.map((r) => r.user_id)).size,
  claim: rows.reduce((a, r) => a + r.claim_amount, 0),
  approved: rows.reduce((a, r) => a + r.approved_amount, 0),
  disbursed: rows.reduce((a, r) => a + r.disbursed_amount, 0),
  remaining: rows.reduce((a, r) => a + r.remaining_amount, 0)
});
export const byDepartment = (rows: ClaimRow[]): [string, ClaimRow[]][] => {
  const m = new Map<string, ClaimRow[]>();
  for (const r of rows) m.set(r.department || 'No department', [...(m.get(r.department || 'No department') || []), r]);
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
};

// One person's claims added up: how many, first – last claim date, the
// categories used and how many claims stand at each status.
export interface EmployeeSum extends Totals {
  user_id: number;
  name: string;
  code: string;
  designation: string;
  department: string;
  first: string;
  last: string;
  categories: string;
  statuses: [string, number][];
  rows: ClaimRow[];
}
const STATUS_ORDER = ['Pending', 'Returned', 'Approved', 'InBill', 'Disbursed', 'Rejected'];
export const byEmployee = (rows: ClaimRow[]): EmployeeSum[] => {
  const m = new Map<number, ClaimRow[]>();
  for (const r of rows) m.set(r.user_id, [...(m.get(r.user_id) || []), r]);
  return [...m.values()]
    .map((list) => {
      const r0 = list[0];
      const dates = list.map((r) => r.claim_date).filter(Boolean).sort();
      const cats = new Set(list.flatMap((r) => (r.category || '').split(',').map((c) => c.trim()).filter(Boolean)));
      const count = new Map<string, number>();
      for (const r of list) count.set(r.status, (count.get(r.status) || 0) + 1);
      const statuses = [...count.entries()].sort((a, b) => (STATUS_ORDER.indexOf(a[0]) + 99) % 99 - (STATUS_ORDER.indexOf(b[0]) + 99) % 99);
      return {
        ...totalsOf(list),
        user_id: r0.user_id,
        name: r0.name,
        code: r0.code,
        designation: r0.designation,
        department: r0.department,
        first: dates[0] || '',
        last: dates[dates.length - 1] || '',
        categories: [...cats].sort().join(', '),
        statuses,
        rows: list
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
};
export const statusCounts = (s: [string, number][]) => s.map(([k, n]) => `${n} ${statusLabel(k)}`).join(', ');
export const dateSpan = (e: { first: string; last: string }) => (e.first === e.last ? dmy(e.first) : `${dmy(e.first)} – ${dmy(e.last)}`);

export interface ReportSpec {
  mode: ReportMode;
  one: boolean; // Specific Employee
  sign: boolean; // Signature column
  meta: [string, string][];
  fileName: string;
}

// PDF shows formatted amounts; Excel keeps numbers so they can be summed.
type Fmt = (n: number) => string | number;
const asNumber: Fmt = (n) => Math.round((Number(n) || 0) * 100) / 100;
const money4 = (t: { claim: number; approved: number; disbursed: number; remaining: number }, f: Fmt) => [f(t.claim), f(t.approved), f(t.disbursed), f(t.remaining)];
const remain = (r: ClaimRow, f: Fmt) => (r.remaining_amount ? f(r.remaining_amount) : '-');

function summaryTable(rows: ClaimRow[], spec: ReportSpec, f: Fmt = amt) {
  const head = [
    'Serial',
    ...(spec.one ? [] : ['Employee', 'Designation', 'Department']),
    'Claim No.',
    'Created Date',
    'Categories',
    'Description',
    'Claim Date',
    'Status',
    'Claim Amount',
    'Approved Amount',
    'Sanctioned / Disbursed Amount',
    'Remaining Amount',
    ...(spec.sign && !spec.one ? ['Signature'] : [])
  ];
  const body = rows.map((r, i) => [
    i + 1,
    ...(spec.one ? [] : [`${r.name}${r.code ? ` (${r.code})` : ''}`, r.designation, r.department]),
    r.claim_no,
    dmy(r.created),
    r.category,
    r.description,
    dmy(r.claim_date),
    statusLabel(r.status),
    f(r.claim_amount),
    f(r.approved_amount),
    f(r.disbursed_amount),
    remain(r, f),
    ...(spec.sign && !spec.one ? [''] : [])
  ]);
  const t = totalsOf(rows);
  const total = ['Total', ...Array(head.length - 5 - (spec.sign && !spec.one ? 1 : 0)).fill(''), ...money4(t, f), ...(spec.sign && !spec.one ? [''] : [])];
  return { head, body, total };
}

function departmentTables(rows: ClaimRow[], spec: ReportSpec, f: Fmt = amt) {
  const groups = byDepartment(rows);
  const deptHead = ['Sl', 'Department', 'Employees', 'Claims', 'Claim Amount', 'Approved Amount', 'Disbursed Amount', 'Remaining Amount'];
  const deptBody = groups.map(([g, list], i) => {
    const t = totalsOf(list);
    return [i + 1, g, t.employees, t.claims, ...money4(t, f)];
  });
  const all = totalsOf(rows);
  const deptTotal = ['Total', '', all.employees, all.claims, ...money4(all, f)];
  return { deptHead, deptBody, deptTotal };
}

// People one row each. `grouped`: under a heading for each department, with
// a subtotal under it and a grand total at the end.
const people = (n: number) => `${n} employee${n === 1 ? '' : 's'}`;
function employeeTable(rows: ClaimRow[], spec: ReportSpec, grouped: boolean, f: Fmt = amt) {
  const head = ['Serial', 'Employee', 'Designation', 'Claims', 'First – Last Claim Date', 'Categories', 'Status', 'Claim Amount', 'Approved Amount', 'Sanctioned / Disbursed Amount', 'Remaining Amount', ...(spec.sign ? ['Signature'] : [])];
  const line = (e: EmployeeSum, i: number) => [i + 1, `${e.name}${e.code ? ` (${e.code})` : ''}`, e.designation, e.claims, dateSpan(e), e.categories, statusCounts(e.statuses), ...money4(e, f), ...(spec.sign ? [''] : [])];
  const total = (label: string, list: ClaimRow[]) => {
    const t = totalsOf(list);
    return [`${label} (${people(t.employees)})`, '', '', t.claims, '', '', '', ...money4(t, f), ...(spec.sign ? [''] : [])];
  };
  // kind: 'group' = a department heading, 'total' = a subtotal / total row.
  const body: { kind: 'row' | 'group' | 'total'; cells: (string | number)[] }[] = [];
  if (grouped) {
    for (const [g, list] of byDepartment(rows)) {
      body.push({ kind: 'group', cells: [g] });
      byEmployee(list).forEach((e, i) => body.push({ kind: 'row', cells: line(e, i) }));
      body.push({ kind: 'total', cells: total(`Subtotal — ${g}`, list) });
    }
  } else byEmployee(rows).forEach((e, i) => body.push({ kind: 'row', cells: line(e, i) }));
  body.push({ kind: 'total', cells: total(grouped ? 'Grand Total' : 'Total', rows) });
  return { head, body };
}
const manyDepartments = (rows: ClaimRow[]) => new Set(rows.map((r) => r.department || 'No department')).size > 1;

// `tab`: a tab opened at the click (openPdfTabNow) — the PDF opens there with
// its own Download button, like the Payment Voucher. Without one (phone app,
// blocked pop-up) it is saved / shared as before.
export async function downloadClaimPdf(token: string, rows: ClaimRow[], spec: ReportSpec, tab: Window | null = null) {
  const co = await loadPdfCompany(token);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  let y = drawStandardHeader(doc, co, REPORT_TITLE[spec.mode], spec.meta);
  const bold = { fontStyle: 'bold' as const };
  // Amount (and count) columns line up on the right.
  const right = (cols: number[]) => Object.fromEntries(cols.map((c) => [c, { halign: 'right' }]));
  const peopleTable = (grouped: boolean, startY: number) => {
    const { head, body } = employeeTable(rows, spec, grouped);
    const pdfBody = body.map((b) =>
      b.kind === 'group'
        ? [{ content: b.cells[0], colSpan: head.length, styles: { fillColor: [255, 243, 230], textColor: [154, 52, 18], fontStyle: 'bold' } }]
        : b.kind === 'total'
          ? [{ content: b.cells[0], colSpan: 3, styles: bold }, ...b.cells.slice(3).map((c) => ({ content: c, styles: bold }))]
          : b.cells
    );
    autoTable(doc, { ...standardTable(startY), head: [head], body: pdfBody, columnStyles: right([3, 7, 8, 9, 10]) } as any);
  };
  const subHeading = (text: string, at: number) => {
    doc.setFontSize(10);
    doc.setFont('helvetica', 'bold');
    doc.text(text, 14, at);
    doc.setFont('helvetica', 'normal');
    return at + 3;
  };
  if (spec.mode === 'summary') {
    const { head, body, total } = summaryTable(rows, spec);
    const a = head.indexOf('Claim Amount');
    autoTable(doc, { ...standardTable(y), head: [head], body: [...body, total.map((c) => ({ content: c, styles: bold }))], columnStyles: right([a, a + 1, a + 2, a + 3]) } as any);
  } else if (spec.mode === 'employee') {
    peopleTable(manyDepartments(rows), y);
  } else if (spec.mode === 'department') {
    // The department totals first, then each department's people one row each.
    const d = departmentTables(rows, spec);
    y = subHeading('Department summary', y + 2);
    autoTable(doc, { ...standardTable(y), head: [d.deptHead], body: [...d.deptBody, d.deptTotal.map((c) => ({ content: c, styles: bold }))], columnStyles: right([2, 3, 4, 5, 6, 7]) } as any);
    let ny = ((doc as any).lastAutoTable?.finalY || y) + 10;
    if (ny > doc.internal.pageSize.getHeight() - 30) {
      doc.addPage();
      ny = 20;
    }
    peopleTable(true, subHeading('Employees by department', ny));
  } else {
    for (const r of rows) {
      const body: any[] = [
        [{ content: `Claim ${r.claim_no} — ${[`${r.name}${r.code ? ` (${r.code})` : ''}`, r.designation, statusLabel(r.status)].filter(Boolean).join(' — ')}`, colSpan: 4, styles: { fillColor: [255, 243, 230], textColor: [154, 52, 18], fontStyle: 'bold' } }],
        [{ content: [`Created ${dmy(r.created)}`, `Claim date ${dmy(r.claim_date)}`, `Claim ${amt(r.claim_amount)}`, `Approved ${amt(r.approved_amount)}`, `Disbursed ${amt(r.disbursed_amount)}`, r.description].filter(Boolean).join(' · '), colSpan: 4 }],
        ...(r.items?.length ? r.items : [{ category: r.category, date: r.claim_date, amount: r.claim_amount, description: '' }]).map((i) => [i.category, dmy(i.date), amt(i.amount), i.description || ''])
      ];
      if (r.history?.length) {
        body.push([{ content: 'Approval history', colSpan: 4, styles: bold }]);
        r.history.forEach((h, i) => body.push([`${i + 1}. ${h.approver}`, `${h.action} ${dmy(h.date)}`, '', h.note || '']));
      }
      autoTable(doc, { ...standardTable(y), head: [['Category', 'Date', 'Amount', 'Remarks']], body, columnStyles: right([2]) } as any);
      y = ((doc as any).lastAutoTable?.finalY || y) + 4;
    }
  }
  if (spec.sign && !spec.one) {
    let sy = ((doc as any).lastAutoTable?.finalY || y) + 22;
    const W = doc.internal.pageSize.getWidth();
    if (sy > doc.internal.pageSize.getHeight() - 14) {
      doc.addPage();
      sy = 30;
    }
    doc.setFontSize(8);
    ['Prepared by', 'Checked by', 'Accounts', 'Approved by'].forEach((s, i) => {
      const x = 14 + ((W - 28) / 4) * i;
      doc.line(x + 4, sy, x + (W - 28) / 4 - 8, sy);
      doc.text(s, x + 4, sy + 4);
    });
  }
  finalizePdfPageNumbers(doc);
  if (tab) showPdfInTab(tab, doc, `${spec.fileName}.pdf`);
  else await savePdfCrossPlatform(doc, `${spec.fileName}.pdf`);
}

export function downloadClaimExcel(rows: ClaimRow[], spec: ReportSpec, companyName: string) {
  const wb = XLSX.utils.book_new();
  const top = [[companyName], [REPORT_TITLE[spec.mode]], ...spec.meta.map(([k, v]) => [`${k}: ${v}`]), []];
  const peopleSheet = (grouped: boolean) => {
    const { head, body } = employeeTable(rows, spec, grouped, asNumber);
    return XLSX.utils.aoa_to_sheet([...top, head, ...body.map((b) => b.cells)]);
  };
  if (spec.mode === 'employee') {
    XLSX.utils.book_append_sheet(wb, peopleSheet(manyDepartments(rows)), 'Employee wise');
  } else if (spec.mode === 'department') {
    const d = departmentTables(rows, spec, asNumber);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...top, d.deptHead, ...d.deptBody, d.deptTotal]), 'Department totals');
    XLSX.utils.book_append_sheet(wb, peopleSheet(true), 'Employees by department');
  } else {
    // Details in Excel: one row a claim line, with its claim's columns.
    if (spec.mode === 'details') {
      const head = ['Claim No.', 'Employee', 'Code', 'Designation', 'Department', 'Status', 'Claim Date', 'Line category', 'Line date', 'Line amount', 'Approved Amount', 'Disbursed Amount', 'Approvals'];
      const body: any[][] = [];
      for (const r of rows) {
        const lines = r.items?.length ? r.items : [{ category: r.category, date: r.claim_date, amount: r.claim_amount, description: '' }];
        const approvals = (r.history || []).map((h) => `${h.approver} ${h.action} ${dmy(h.date)}`).join('; ');
        lines.forEach((l, i) => body.push([r.claim_no, r.name, r.code, r.designation, r.department, statusLabel(r.status), dmy(r.claim_date), l.category, dmy(l.date), l.amount, i === 0 ? r.approved_amount : '', i === 0 ? r.disbursed_amount : '', i === 0 ? approvals : '']));
      }
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...top, head, ...body]), 'Claim details');
    } else {
      const { head, body, total } = summaryTable(rows, spec, asNumber);
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...top, head, ...body, total]), 'Claim Report');
    }
  }
  XLSX.writeFile(wb, `${spec.fileName}.xlsx`);
}
