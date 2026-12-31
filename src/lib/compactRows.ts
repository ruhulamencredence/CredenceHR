/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// A long list whose rows are mostly alike (Admin Panel -> Users: every access
// switch of every account), sent small: `base` holds each field's most common
// value once and a row carries only what differs from it. expandRows() gives
// back exactly the rows packRows() was given, as JSON would have carried them.
// Used by GET /api/users?compact=1 (UserManagement.ts) and AdminPanel.tsx.

type Row = Record<string, any>;
export interface CompactRows {
  base: Row;
  rows: Row[];
}

const isObject = (v: any) => typeof v === 'object' && v !== null;
const has = (r: Row, f: string) => Object.prototype.hasOwnProperty.call(r, f);
// Same key = same value once it is JSON (the letter keeps the text "[]" and an empty list apart).
const keyOf = (v: any) => (typeof v === 'string' ? `s${v}` : isObject(v) ? `o${JSON.stringify(v)}` : v);

export function packRows(list: Row[]): CompactRows {
  const base: Row = {};
  const baseKey = new Map<string, any>();
  const fields = new Set<string>();
  for (const r of list) for (const f of Object.keys(r)) fields.add(f);
  for (const f of fields) {
    const seen = new Map<any, { n: number; v: any }>();
    let best: { n: number; v: any } | null = null;
    for (const r of list) {
      const v = has(r, f) ? r[f] : undefined;
      // A field some row doesn't have can't be filled in from the base.
      if (v === undefined) {
        best = null;
        break;
      }
      const k = keyOf(v);
      const s = seen.get(k) || { n: 0, v };
      s.n++;
      seen.set(k, s);
      if (!best || s.n > best.n) best = s;
    }
    if (best && best.n > 1) {
      base[f] = best.v;
      baseKey.set(f, keyOf(best.v));
    }
  }
  const rows = list.map((r) => {
    const out: Row = {};
    for (const f of Object.keys(r)) if (!baseKey.has(f) || keyOf(r[f]) !== baseKey.get(f)) out[f] = r[f];
    return out;
  });
  return { base, rows };
}

export function expandRows<T = any>(data: CompactRows | T[]): T[] {
  // A plain list (a server without ?compact=1) is taken as it is.
  if (Array.isArray(data)) return data;
  if (!data || !isObject(data.base) || !Array.isArray(data.rows)) throw new Error('Unexpected list from the server');
  const plain: Row = {};
  const nested: [string, string][] = [];
  for (const [f, v] of Object.entries(data.base)) {
    if (isObject(v)) nested.push([f, JSON.stringify(v)]);
    else plain[f] = v;
  }
  return data.rows.map((r) => {
    const out: Row = { ...plain, ...r };
    // Each row its own list / object, never one shared by many accounts.
    for (const [f, json] of nested) if (!has(r, f)) out[f] = JSON.parse(json);
    return out as T;
  });
}
