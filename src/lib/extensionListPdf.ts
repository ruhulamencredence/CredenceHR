/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
// Manage Extension -> Export -> PDF: "Extension numbers of all department",
// the one-page notice HR pins up. Company logo, address, title and date on
// top; then four columns — one office (Branch) after another, each office a
// boxed heading, inside it every Department as a dark bar and its people as
// "Name. (Desig.) ........ 105", most senior first. The font shrinks until
// everything fits on one A4 page (down to a readable minimum; past that it
// runs on to a second page).
import type jsPDF from 'jspdf';
import { loadImageElement } from './pdfLetterhead';
import credenceLogo from '../assets/credence-logo.png';

export interface ExtensionPdfPerson {
  name: string;
  designation: string | null;
  department: string | null;
  branch: string | null;
  extension_no: string;
}

// Long designations written the way the printed list does.
const ABBR: [RegExp, string][] = [
  [/^senior\s+assistant\s+general\s+manager\b/i, 'Sr. AGM'],
  [/^assistant\s+general\s+manager\b/i, 'AGM'],
  [/^deputy\s+general\s+manager\b/i, 'DGM'],
  [/^general\s+manager\b/i, 'GM'],
  [/^senior\s+manager\b/i, 'Sr. Manager'],
  [/^deputy\s+manager\b/i, 'DM'],
  [/^assistant\s+manager\b/i, 'AM'],
  [/^senior\s+executive\b/i, 'Sr. Executive'],
  [/^junior\s+executive\b/i, 'Jr. Executive'],
  [/^assistant\s+architect\b/i, 'Asst. Arch'],
  [/^associate\s+architect\b/i, 'Associate Arch'],
  [/^junior\s+architect\b/i, 'Jr. Arch']
];
export const shortDesignation = (d: string | null | undefined): string => {
  const t = String(d || '').trim();
  for (const [re, s] of ABBR) if (re.test(t)) return t.replace(re, s);
  return t;
};

// Seniority, most senior first; anything not listed comes after, by name.
const RANK: RegExp[] = [
  /^chairman/i,
  /^managing director|^md$/i,
  /director/i,
  /^(chief|ceo|coo|cfo|cto)/i,
  /adviser|advisor|consultant/i,
  /^gm$/i,
  /^dgm$/i,
  /^sr\. agm$/i,
  /^agm$/i,
  /^sr\. manager$/i,
  /^manager$/i,
  /^dm$/i,
  /^am$/i,
  /^sr\. executive$/i,
  /^executive$/i,
  /^jr\. executive$/i
];
const rankOf = (short: string) => {
  const i = RANK.findIndex((re) => re.test(short));
  return i < 0 ? RANK.length : i;
};

type Item =
  | { kind: 'branch'; text: string }
  | { kind: 'dept'; text: string }
  | { kind: 'line'; name: string; desig: string; ext: string };

export function extensionPdfItems(people: ExtensionPdfPerson[]): { items: Item[]; branches: number } {
  const byBranch = new Map<string, Map<string, ExtensionPdfPerson[]>>();
  for (const p of people) {
    const b = (p.branch || '').trim() || 'Other';
    const d = (p.department || '').trim() || 'Other';
    if (!byBranch.has(b)) byBranch.set(b, new Map());
    const m = byBranch.get(b)!;
    if (!m.has(d)) m.set(d, []);
    m.get(d)!.push(p);
  }
  const sortPeople = (list: ExtensionPdfPerson[]) =>
    [...list].sort((a, b) => rankOf(shortDesignation(a.designation)) - rankOf(shortDesignation(b.designation)) || a.name.localeCompare(b.name));
  const bestRank = (list: ExtensionPdfPerson[]) => Math.min(...list.map((p) => rankOf(shortDesignation(p.designation))));
  const branchCount = (m: Map<string, ExtensionPdfPerson[]>) => Array.from(m.values()).reduce((n, l) => n + l.length, 0);
  const branches = Array.from(byBranch.entries()).sort((a, b) => (a[0] === 'Other' ? 1 : b[0] === 'Other' ? -1 : branchCount(b[1]) - branchCount(a[1]) || a[0].localeCompare(b[0])));
  const items: Item[] = [];
  for (const [b, depts] of branches) {
    // "CHL-Corporate Office" -> "CORPORATE OFFICE".
    items.push({ kind: 'branch', text: b.replace(/^[A-Z]{2,5}\s*-\s*/, '').toUpperCase() });
    const ds = Array.from(depts.entries()).sort((x, y) => (x[0] === 'Other' ? 1 : y[0] === 'Other' ? -1 : bestRank(x[1]) - bestRank(y[1]) || x[0].localeCompare(y[0])));
    for (const [d, list] of ds) {
      items.push({ kind: 'dept', text: d });
      for (const p of sortPeople(list)) items.push({ kind: 'line', name: p.name.trim(), desig: shortDesignation(p.designation), ext: p.extension_no.split(',').map((s) => s.trim()).filter(Boolean).join(',') });
    }
  }
  return { items, branches: branches.length };
}

const PAGE_W = 210;
const PAGE_H = 297;
const MARGIN = 8;
const COLS = 4;
const GAP = 5;
const COL_W = (PAGE_W - MARGIN * 2 - GAP * (COLS - 1)) / COLS;
const ORANGE: [number, number, number] = [234, 88, 12];
const BAR: [number, number, number] = [71, 85, 105];

// Heights (mm) of each item at font size f (pt).
const heights = (f: number) => ({ branch: f * 0.62 + 4.2, dept: f * 0.5 + 2.2, line: f * 0.46 + 0.55 });

/** Places items into columns; returns where each goes (page, col, y). */
function place(items: Item[], f: number, topFirst: number, topOther: number, newColPerBranch: boolean) {
  const h = heights(f);
  const bottom = PAGE_H - MARGIN;
  const out: { page: number; col: number; y: number }[] = [];
  let page = 0;
  let col = 0;
  let y = topFirst;
  const top = () => (page === 0 ? topFirst : topOther);
  const nextCol = () => {
    col++;
    if (col >= COLS) {
      col = 0;
      page++;
    }
    y = top();
  };
  items.forEach((it, i) => {
    if (it.kind === 'branch' && i > 0 && newColPerBranch) nextCol();
    const need = it.kind === 'line' ? h.line : it.kind === 'dept' ? h.dept + h.line : h.branch + h.dept + h.line; // keep a heading with its first line
    if (y + need > bottom && y > top() + 0.1) nextCol();
    out.push({ page, col, y });
    y += it.kind === 'line' ? h.line : it.kind === 'dept' ? h.dept + 0.6 : h.branch + 1;
  });
  return { at: out, pages: page + 1 };
}

export async function buildExtensionListPdf(people: ExtensionPdfPerson[], letterhead: { name?: string; address?: string }): Promise<jsPDF> {
  const { default: JsPDF } = await import('./jspdf');
  const doc = new JsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
  const { items, branches } = extensionPdfItems(people);

  // Heading: logo (or the company name), address, title, date.
  let logo: HTMLImageElement | null = null;
  try {
    logo = await loadImageElement(credenceLogo);
  } catch {
    logo = null;
  }
  let y = MARGIN;
  if (logo) {
    const w = 42;
    const hh = (logo.height / logo.width) * w;
    doc.addImage(logo, 'PNG', (PAGE_W - w) / 2, y, w, hh);
    y += hh + 2.5;
  } else if (letterhead.name) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.setTextColor(...ORANGE);
    doc.text(letterhead.name, PAGE_W / 2, y + 6, { align: 'center' });
    y += 9;
  }
  doc.setTextColor(60, 60, 60);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  if (letterhead.address) {
    doc.text(letterhead.address, PAGE_W / 2, y + 2.5, { align: 'center' });
    y += 3.6;
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(20, 20, 20);
  doc.text('EXTENSION NUMBERS OF ALL DEPARTMENT', PAGE_W / 2, y + 4, { align: 'center' });
  const today = new Date();
  const dd = `${String(today.getDate()).padStart(2, '0')}-${String(today.getMonth() + 1).padStart(2, '0')}-${today.getFullYear()}`;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.text(`Date: ${dd}`, PAGE_W - MARGIN, y + 4, { align: 'right' });
  const topFirst = y + 9;
  const topOther = MARGIN + 6;

  if (!items.length) {
    doc.setFontSize(10);
    doc.text('No extensions to list.', PAGE_W / 2, topFirst + 10, { align: 'center' });
    return doc;
  }

  // Largest font that fits on one page (7.5pt … 5.5pt).
  const newColPerBranch = branches <= COLS;
  let f = 7.5;
  let laid = place(items, f, topFirst, topOther, newColPerBranch);
  while (laid.pages > 1 && f > 5.5) {
    f = Math.round((f - 0.25) * 100) / 100;
    laid = place(items, f, topFirst, topOther, newColPerBranch);
  }
  if (laid.pages > 1 && newColPerBranch) {
    const flow = place(items, f, topFirst, topOther, false);
    if (flow.pages < laid.pages) laid = flow;
  }
  const h = heights(f);

  // Dashed lines between the columns, on every page.
  for (let pg = 0; pg < laid.pages; pg++) {
    if (pg > 0) doc.addPage();
    doc.setDrawColor(150, 150, 150);
    doc.setLineWidth(0.2);
    doc.setLineDashPattern([0.8, 0.8], 0);
    for (let c = 1; c < COLS; c++) {
      const x = MARGIN + c * (COL_W + GAP) - GAP / 2;
      doc.line(x, pg === 0 ? topFirst : topOther, x, PAGE_H - MARGIN);
    }
    doc.setLineDashPattern([], 0);
  }

  items.forEach((it, i) => {
    const { page, col, y: iy } = laid.at[i];
    doc.setPage(page + 1);
    const x = MARGIN + col * (COL_W + GAP);
    if (it.kind === 'branch') {
      doc.setDrawColor(...ORANGE);
      doc.setLineWidth(0.4);
      doc.rect(x + 2, iy, COL_W - 4, h.branch - 0.6);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(f + 0.8);
      doc.setTextColor(20, 20, 20);
      const t = doc.splitTextToSize(it.text, COL_W - 6)[0];
      doc.text(t, x + COL_W / 2, iy + (h.branch - 0.6) / 2 + (f + 0.8) * 0.12, { align: 'center' });
    } else if (it.kind === 'dept') {
      doc.setFillColor(...BAR);
      doc.rect(x, iy, COL_W, h.dept, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(f + 0.3);
      doc.setTextColor(255, 255, 255);
      const t = doc.splitTextToSize(it.text, COL_W - 2)[0];
      doc.text(t, x + 0.8, iy + h.dept / 2 + (f + 0.3) * 0.12);
    } else {
      const base = iy + h.line * 0.78;
      doc.setTextColor(20, 20, 20);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(f);
      const extW = doc.getTextWidth(it.ext);
      doc.text(it.ext, x + COL_W, base, { align: 'right' });
      doc.setFont('helvetica', 'normal');
      const desig = it.desig ? ` (${it.desig})` : '';
      doc.setFontSize(f);
      let name = `${it.name}.`;
      const room = COL_W - extW - 2;
      doc.setFontSize(f * 0.78);
      let dW = desig ? doc.getTextWidth(desig) : 0;
      doc.setFontSize(f);
      // Too long: drop the designation first, then shorten the name.
      let shownDesig = desig;
      if (doc.getTextWidth(name) + dW > room) {
        shownDesig = '';
        dW = 0;
      }
      while (doc.getTextWidth(name) > room && name.length > 4) name = name.slice(0, -2) + '…';
      doc.text(name, x, base);
      let endX = x + doc.getTextWidth(name);
      if (shownDesig) {
        doc.setFontSize(f * 0.78);
        doc.setTextColor(80, 80, 80);
        doc.text(shownDesig, endX, base);
        endX += dW;
        doc.setFontSize(f);
      }
      // Dot leader up to the number.
      doc.setTextColor(120, 120, 120);
      const dotW = doc.getTextWidth('.');
      const from = endX + 0.6;
      const to = x + COL_W - extW - 0.8;
      if (to > from + dotW) doc.text('.'.repeat(Math.floor((to - from) / dotW)), from, base);
    }
  });
  doc.setPage(1);
  return doc;
}
