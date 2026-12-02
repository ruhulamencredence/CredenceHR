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

export type ReportMode = 'summary' | 'details' | 'department';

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
  const head = ['Sl', 'Employee', 'Designation', 'Claim No.', 'Category', 'Claim Date', 'Status', 'Claim', 'Approved', 'Disbursed', 'Remaining', ...(spec.sign ? ['Signature'] : [])];
  const blocks = groups.map(([g, list]) => {
    const t = totalsOf(list);
    return {
      group: g,
      summary: `${t.employees} employee${t.employees === 1 ? '' : 's'} · ${t.claims} claim${t.claims === 1 ? '' : 's'}`,
      rows: list.map((r, i) => [i + 1, `${r.name}${r.code ? ` (${r.code})` : ''}`, r.designation, r.claim_no, r.category, dmy(r.claim_date), statusLabel(r.status), f(r.claim_amount), f(r.approved_amount), f(r.disbursed_amount), remain(r, f), ...(spec.sign ? [''] : [])]),
      total: [`${g} total`, '', '', '', '', '', '', ...money4(t, f), ...(spec.sign ? [''] : [])]
    };
  });
  return { deptHead, deptBody, deptTotal, head, blocks, grand: ['Grand total', '', '', '', '', '', '', ...money4(all, f), ...(spec.sign ? [''] : [])] };
}

export async function downloadClaimPdf(token: string, rows: ClaimRow[], spec: ReportSpec) {
  const co = await loadPdfCompany(token);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const title = spec.mode === 'department' ? 'Claim Report — Department wise' : spec.mode === 'details' ? 'Claim Report — Details' : 'Claim Report';
  let y = drawStandardHeader(doc, co, title, spec.meta);
  const bold = { fontStyle: 'bold' as const };
  // Amount (and count) columns line up on the right.
  const right = (cols: number[]) => Object.fromEntries(cols.map((c) => [c, { halign: 'right' }]));
  if (spec.mode === 'summary') {
    const { head, body, total } = summaryTable(rows, spec);
    const a = head.indexOf('Claim Amount');
    autoTable(doc, { ...standardTable(y), head: [head], body: [...body, total.map((c) => ({ content: c, styles: bold }))], columnStyles: right([a, a + 1, a + 2, a + 3]) } as any);
  } else if (spec.mode === 'department') {
    const d = departmentTables(rows, spec);
    autoTable(doc, { ...standardTable(y), head: [d.deptHead], body: [...d.deptBody, d.deptTotal.map((c) => ({ content: c, styles: bold }))], columnStyles: right([2, 3, 4, 5, 6, 7]) } as any);
    y = ((doc as any).lastAutoTable?.finalY || y) + 6;
    const body: any[] = [];
    for (const b of d.blocks) {
      body.push([{ content: `${b.group}   —   ${b.summary}`, colSpan: d.head.length, styles: { fillColor: [255, 243, 230], textColor: [154, 52, 18], fontStyle: 'bold' } }]);
      body.push(...b.rows);
      body.push(b.total.map((c) => ({ content: c, styles: bold })));
    }
    body.push(d.grand.map((c) => ({ content: c, styles: bold })));
    autoTable(doc, { ...standardTable(y), head: [d.head], body, columnStyles: right([7, 8, 9, 10]) } as any);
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
  doc.save(`${spec.fileName}.pdf`);
}

export function downloadClaimExcel(rows: ClaimRow[], spec: ReportSpec, companyName: string) {
  const wb = XLSX.utils.book_new();
  const top = [[companyName], [spec.mode === 'department' ? 'Claim Report — Department wise' : 'Claim Report'], ...spec.meta.map(([k, v]) => [`${k}: ${v}`]), []];
  if (spec.mode === 'department') {
    const d = departmentTables(rows, spec, asNumber);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...top, d.deptHead, ...d.deptBody, d.deptTotal]), 'Department totals');
    const aoa: any[][] = [...top, d.head];
    for (const b of d.blocks) aoa.push([`${b.group} — ${b.summary}`], ...b.rows, b.total);
    aoa.push(d.grand);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Claims by department');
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
