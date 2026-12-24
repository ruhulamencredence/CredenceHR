/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
// The extension list put in order: office -> Department -> people (most senior
// first), then the office's own numbers. Used by the PDF (extensionListPdf.ts)
// and by Employee Directory -> Extension numbers, so both read the same.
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

export interface ExtensionPdfOffice {
  branch: string | null;
  section: string;
  label: string;
  extension_no: string;
}

export type ExtensionItem =
  | { kind: 'branch'; text: string; key: string }
  | { kind: 'dept'; text: string; sub?: string }
  | { kind: 'section'; text: string }
  | { kind: 'line'; name: string; desig: string; ext: string };

export const officeName = (b: string) => b.replace(/^[A-Z]{2,5}\s*-\s*/, '');

// Which column an office (Branch) belongs to.
export const officeKey = (raw: string | null) => {
  const b = (raw || '').trim();
  return b ? officeName(b).trim().toLowerCase() : 'other';
};

export function extensionPdfItems(people: ExtensionPdfPerson[], office: ExtensionPdfOffice[] = []): { items: ExtensionItem[]; branches: number } {
  const byBranch = new Map<string, Map<string, ExtensionPdfPerson[]>>();
  // Offices matched by name without the "CHL-" prefix or capitals, so an
  // employee's "CHL-Corporate Office" and the office list's "Corporate
  // Office" are one column.
  const keyOf = officeKey;
  const shown = new Map<string, string>();
  const note = (raw: string | null) => {
    const k = keyOf(raw);
    if (!shown.has(k)) shown.set(k, k === 'other' ? 'Other' : (raw || '').trim());
    return k;
  };
  for (const p of people) {
    const b = note(p.branch);
    const d = (p.department || '').trim() || 'Other';
    if (!byBranch.has(b)) byBranch.set(b, new Map());
    const m = byBranch.get(b)!;
    if (!m.has(d)) m.set(d, []);
    m.get(d)!.push(p);
  }
  // Office numbers, by office then section (sections in the order first added).
  const support = new Map<string, Map<string, ExtensionPdfOffice[]>>();
  for (const o of office) {
    const b = note(o.branch);
    if (!byBranch.has(b)) byBranch.set(b, new Map());
    if (!support.has(b)) support.set(b, new Map());
    const m = support.get(b)!;
    if (!m.has(o.section)) m.set(o.section, []);
    m.get(o.section)!.push(o);
  }
  const sortPeople = (list: ExtensionPdfPerson[]) =>
    [...list].sort((a, b) => rankOf(shortDesignation(a.designation)) - rankOf(shortDesignation(b.designation)) || a.name.localeCompare(b.name));
  const bestRank = (list: ExtensionPdfPerson[]) => Math.min(...list.map((p) => rankOf(shortDesignation(p.designation))));
  const branchCount = (m: Map<string, ExtensionPdfPerson[]>) => Array.from(m.values()).reduce((n, l) => n + l.length, 0);
  const extOf = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean).join(',');
  const branches = Array.from(byBranch.entries()).sort((a, b) => (a[0] === 'other' ? 1 : b[0] === 'other' ? -1 : branchCount(b[1]) - branchCount(a[1]) || a[0].localeCompare(b[0])));
  const items: ExtensionItem[] = [];
  for (const [b, depts] of branches) {
    // "CHL-Corporate Office" -> "CORPORATE OFFICE".
    const name = shown.get(b) || b;
    items.push({ kind: 'branch', key: b, text: officeName(name).toUpperCase() });
    // "Management" always heads the office's column; the rest most senior first.
    const isMgmt = (d: string) => /^(top\s+)?management$/i.test(d.trim());
    const ds = Array.from(depts.entries()).sort((x, y) =>
      isMgmt(x[0]) !== isMgmt(y[0]) ? (isMgmt(x[0]) ? -1 : 1) : x[0] === 'Other' ? 1 : y[0] === 'Other' ? -1 : bestRank(x[1]) - bestRank(y[1]) || x[0].localeCompare(y[0])
    );
    for (const [d, list] of ds) {
      items.push({ kind: 'dept', text: d });
      for (const p of sortPeople(list)) items.push({ kind: 'line', name: p.name.trim(), desig: shortDesignation(p.designation), ext: extOf(p.extension_no) });
    }
    const sup = support.get(b);
    if (sup && sup.size) {
      items.push({ kind: 'dept', text: 'Administrative Support', sub: b === 'other' ? '' : officeName(name) });
      for (const [sec, list] of sup) {
        items.push({ kind: 'section', text: sec });
        for (const o of list) items.push({ kind: 'line', name: o.label.trim(), desig: '', ext: extOf(o.extension_no) });
      }
    }
  }
  return { items, branches: branches.length };
}
