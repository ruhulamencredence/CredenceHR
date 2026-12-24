/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
// Manage Extension -> Export -> PDF: "Extension numbers of all department",
// the one-page notice HR pins up. Company logo, address, title and date on
// top; then one column per office (Branch) — an office never runs on into a
// second column — each office a boxed heading, inside it every Department as
// a dark bar and its people as "Name. (Desig.) ........ 105", most senior
// first, "Management" always on top. The font shrinks until every office fits its column on one page;
// when even the smallest readable font does not fit A4, the paper grows
// (A3, then A2). More than 6 offices: four columns, offices flow on.
// At the foot of each office: "Administrative Support" — the office's
// numbers that belong to no person (Reception, Kitchen…), section by
// section, from Manage Extension -> Office numbers.
import type jsPDF from 'jspdf';
import { loadImageElement } from './pdfLetterhead';
import credenceLogo from '../assets/credence-logo.png';
import { extensionPdfItems, type ExtensionItem, type ExtensionPdfPerson, type ExtensionPdfOffice } from './extensionItems';

export type { ExtensionPdfPerson, ExtensionPdfOffice } from './extensionItems';
type Item = ExtensionItem;

const MARGIN = 8;
const GAP = 5;
const MAX_OFFICE_COLS = 6;
const FLOW_COLS = 4;
const MIN_F = 5.5; // pt, smallest font that still reads on paper
const MAX_F = 8.5;
// Portrait paper, smallest first: [jsPDF format, width, height] in mm.
const PAPERS: [string, number, number][] = [
  ['a4', 210, 297],
  ['a3', 297, 420],
  ['a2', 420, 594]
];
const ORANGE: [number, number, number] = [234, 88, 12];
const BAR: [number, number, number] = [71, 85, 105];

// Heights (mm) of each item at font size f (pt).
const heights = (f: number) => ({ branch: f * 0.62 + 4.2, dept: f * 0.5 + 2.2, section: f * 0.5 + 1.2, line: f * 0.46 + 0.55 });

interface Grid {
  cols: number;
  colW: number;
  pageH: number;
}

/** Places items into columns; returns where each goes (page, col, y).
 *  overflow: true when an office ran past the bottom of its own column. */
function place(items: Item[], f: number, topFirst: number, topOther: number, newColPerBranch: boolean, g: Grid) {
  const h = heights(f);
  const bottom = g.pageH - MARGIN;
  const out: { page: number; col: number; y: number }[] = [];
  let page = 0;
  let col = 0;
  let y = topFirst;
  let overflow = false;
  const top = () => (page === 0 ? topFirst : topOther);
  const nextCol = () => {
    col++;
    if (col >= g.cols) {
      col = 0;
      page++;
    }
    y = top();
  };
  items.forEach((it, i) => {
    if (it.kind === 'branch' && i > 0 && newColPerBranch) nextCol();
    const need = it.kind === 'line' ? h.line : it.kind === 'dept' ? h.dept + h.line : it.kind === 'section' ? h.section + h.line : h.branch + h.dept + h.line; // keep a heading with its first line
    if (y + need > bottom && y > top() + 0.1) {
      if (newColPerBranch) overflow = true;
      nextCol();
    }
    out.push({ page, col, y });
    y += it.kind === 'line' ? h.line : it.kind === 'dept' ? h.dept + 0.6 : it.kind === 'section' ? h.section : h.branch + 1;
  });
  return { at: out, pages: page + 1, overflow };
}

export async function buildExtensionListPdf(people: ExtensionPdfPerson[], letterhead: { name?: string; address?: string }, office: ExtensionPdfOffice[] = []): Promise<jsPDF> {
  const { default: JsPDF } = await import('./jspdf');
  const { items, branches } = extensionPdfItems(people, office);
  const perOffice = branches >= 1 && branches <= MAX_OFFICE_COLS;
  const cols = perOffice ? Math.max(1, branches) : FLOW_COLS;

  let logo: HTMLImageElement | null = null;
  try {
    logo = await loadImageElement(credenceLogo);
  } catch {
    logo = null;
  }

  // Heading height does not depend on the paper; work it out once.
  const logoH = logo ? (logo.height / logo.width) * 42 : 0;
  const headH = (logo ? logoH + 2.5 : letterhead.name ? 9 : 0) + (letterhead.address ? 3.6 : 0) + 9;
  const topFirst = MARGIN + headH;
  const topOther = MARGIN + 6;

  // Smallest paper on which every office fits its own column at a readable
  // font; the largest font that does so on that paper.
  let paper = PAPERS[0];
  let grid: Grid = { cols, colW: 0, pageH: paper[2] };
  let f = MAX_F;
  let laid: ReturnType<typeof place> | null = null;
  const gridFor = (pp: [string, number, number]): Grid => ({ cols, colW: (pp[1] - MARGIN * 2 - GAP * (cols - 1)) / cols, pageH: pp[2] });
  const fits = (r: ReturnType<typeof place>) => r.pages === 1 && !r.overflow;
  if (items.length) {
    outer: for (const pp of perOffice ? PAPERS : [PAPERS[0]]) {
      const g = gridFor(pp);
      for (let ff = pp === PAPERS[0] ? 7.5 : MAX_F; ff >= MIN_F - 1e-9; ff = Math.round((ff - 0.25) * 100) / 100) {
        const r = place(items, ff, topFirst, topOther, perOffice, g);
        if (fits(r)) {
          paper = pp;
          grid = g;
          f = ff;
          laid = r;
          break outer;
        }
      }
    }
    if (!laid) {
      // Nothing fits even on A2: four flowing columns on A4, as many pages as it takes.
      paper = PAPERS[0];
      grid = { cols: FLOW_COLS, colW: (paper[1] - MARGIN * 2 - GAP * (FLOW_COLS - 1)) / FLOW_COLS, pageH: paper[2] };
      f = MIN_F;
      laid = place(items, f, topFirst, topOther, false, grid);
    }
  }
  const PAGE_W = paper[1];
  const PAGE_H = paper[2];
  const COLS = grid.cols;
  const COL_W = grid.colW;
  const doc = new JsPDF({ unit: 'mm', format: paper[0], orientation: 'portrait' });

  // Heading: logo (or the company name), address, title, date.
  let y = MARGIN;
  if (logo) {
    const w = 42;
    doc.addImage(logo, 'PNG', (PAGE_W - w) / 2, y, w, logoH);
    y += logoH + 2.5;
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

  if (!items.length || !laid) {
    doc.setFontSize(10);
    doc.text('No extensions to list.', PAGE_W / 2, topFirst + 10, { align: 'center' });
    return doc;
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
      const ty = iy + h.dept / 2 + (f + 0.3) * 0.12;
      doc.text(t, x + 0.8, ty);
      if (it.sub) {
        // "Administrative Support  Corporate Office" — the office in small type.
        const tw = doc.getTextWidth(t);
        doc.setFontSize(f * 0.72);
        const room = COL_W - tw - 3;
        if (room > 4) doc.text(doc.splitTextToSize(it.sub, room)[0], x + 0.8 + tw + 1.2, ty);
      }
    } else if (it.kind === 'section') {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(f + 0.6);
      doc.setTextColor(20, 20, 20);
      doc.text(doc.splitTextToSize(it.text, COL_W)[0], x, iy + h.section * 0.8);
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
