/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Attendance Reports -> Edit Log (layer "attendance_edit_log", explicit-only):
// every time HR gave or changed someone's In / Out (Monthly report -> Edit
// attendance), with the reason and who did it — filters, totals, Excel / PDF,
// one day's full story (all edits + the office machine's punches), and the
// switch that alerts the employee when their attendance is changed.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, FileSpreadsheet, FileText, Bell } from 'lucide-react';
import jsPDF from '../lib/jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import { apiUrl } from '../lib/api';
import { SearchSelect } from './Combobox';
import { finalizePdfPageNumbers } from '../lib/pdfLetterhead';
import { savePdfCrossPlatform } from '../lib/saveFile';
import { drawStandardHeader, loadPdfCompany, standardTable } from '../lib/pdfStandard';

interface EditRow {
  id: number;
  user_id: number;
  name: string;
  employee_code: string;
  designation: string;
  department: string;
  date: string;
  project: string;
  old_in: string | null;
  old_out: string | null;
  new_in: string | null;
  new_out: string | null;
  is_new: boolean;
  remarks: string;
  edited_by: number | null;
  edited_by_name: string;
  edited_at: string;
}

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dmy = (s: string | null) => (s ? `${s.slice(8, 10)}-${s.slice(5, 7)}-${s.slice(0, 4)}` : '');
const hm = (v: string | null) => (v ? String(v).replace('T', ' ').slice(11, 16) : '');
const at = (v: string) => {
  const s = String(v || '').replace('T', ' ');
  return { d: dmy(s.slice(0, 10)), t: s.slice(11, 16) };
};
const who = (r: EditRow) => [r.employee_code, r.designation, r.department].filter(Boolean).join(' · ');
// "10:32 → 09:00", "— → 09:05", or just "18:05" when it did not change.
const change = (o: string | null, n: string | null) => (hm(o) === hm(n) ? hm(n) || '—' : `${hm(o) || '—'} → ${hm(n) || '—'}`);

export const AttendanceEditLog: React.FC<{ token: string; departments: string[] }> = ({ token, departments }) => {
  const auth = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
  const today = new Date();
  const [from, setFrom] = useState(ymd(new Date(today.getFullYear(), today.getMonth(), 1)));
  const [to, setTo] = useState(ymd(today));
  const [dateBy, setDateBy] = useState<'attendance' | 'edited'>('attendance');
  const [department, setDepartment] = useState('');
  const [kind, setKind] = useState<'all' | 'in' | 'out' | 'new'>('all');
  const [person, setPerson] = useState('');
  const [editor, setEditor] = useState('');
  const [rows, setRows] = useState<EditRow[] | null>(null);
  const [notify, setNotify] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [day, setDay] = useState<EditRow | null>(null);

  const load = useCallback(() => {
    if (!from || !to || from > to) return setError('Pick a date range (From – To).');
    const q = new URLSearchParams({ from, to, date_by: dateBy, kind });
    if (department) q.set('department', department);
    setLoading(true);
    setError('');
    fetch(apiUrl(`/api/attendance/edit-log?${q}`), { headers: auth })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || 'Could not load the Edit Log.');
        setRows(Array.isArray(d.rows) ? d.rows : []);
        setNotify(!!d.notify_employee);
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [auth, from, to, dateBy, kind, department]);
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  // Employee / Edited by pick from the people in the loaded edits.
  const people = useMemo(() => {
    const m = new Map<number, EditRow>();
    for (const r of rows || []) if (!m.has(r.user_id)) m.set(r.user_id, r);
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [rows]);
  const editors = useMemo(() => {
    const m = new Map<number, string>();
    for (const r of rows || []) if (r.edited_by != null) m.set(r.edited_by, r.edited_by_name);
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);
  const shown = useMemo(
    () => (rows || []).filter((r) => (!person || String(r.user_id) === person) && (!editor || String(r.edited_by) === editor)),
    [rows, person, editor]
  );
  const totals = useMemo(
    () => ({
      edits: shown.length,
      people: new Set(shown.map((r) => r.user_id)).size,
      editors: new Set(shown.map((r) => r.edited_by)).size,
      added: shown.filter((r) => r.is_new).length
    }),
    [shown]
  );
  const byEditor = useMemo(() => {
    const m = new Map<string, { edits: number; people: Set<number>; added: number }>();
    for (const r of shown) {
      const v = m.get(r.edited_by_name) || { edits: 0, people: new Set<number>(), added: 0 };
      v.edits++;
      v.people.add(r.user_id);
      if (r.is_new) v.added++;
      m.set(r.edited_by_name, v);
    }
    return [...m.entries()].sort((a, b) => b[1].edits - a[1].edits);
  }, [shown]);
  const [showByEditor, setShowByEditor] = useState(false);

  const toggleNotify = async () => {
    const next = !notify;
    const r = await fetch(apiUrl('/api/attendance/edit-log/settings'), {
      method: 'PUT',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ notify_employee: next })
    });
    if (r.ok) setNotify(next);
    else setError((await r.json().catch(() => ({})))?.error || 'Could not change the setting.');
  };

  const meta = (): [string, string][] => [
    ['Period', `${dmy(from)} to ${dmy(to)} (${dateBy === 'edited' ? 'edited on' : 'attendance day'})`],
    ['Department', department || 'All'],
    ['Employee', person ? people.find((p) => String(p.user_id) === person)?.name || '' : 'All'],
    ['Edited by', editor ? editors.find(([id]) => String(id) === editor)?.[1] || '' : 'Anyone'],
    ['Changed', { all: 'All', in: 'In', out: 'Out', new: 'Day given (had none)' }[kind]]
  ];
  const head = ['Sl', 'Edited at', 'Employee', 'Employee ID', 'Designation', 'Department', 'Attendance day', 'In', 'Out', 'Reason', 'Edited by'];
  const line = (r: EditRow, i: number) => {
    const a = at(r.edited_at);
    return [i + 1, `${a.d} ${a.t}`, r.name, r.employee_code, r.designation, r.department, dmy(r.date), change(r.old_in, r.new_in), change(r.old_out, r.new_out), `${r.is_new ? '[Day given] ' : ''}${r.remarks}`, r.edited_by_name];
  };
  const fileName = `Attendance-Edit-Log-${from}-to-${to}`;
  const excel = async () => {
    const co = await loadPdfCompany(token).catch(() => ({ name: '' }) as any);
    const top = [[co.name || ''], ['Attendance Edit Log'], ...meta().map(([k, v]) => [`${k}: ${v}`]), []];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...top, head, ...shown.map(line)]), 'Edit Log');
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([...top, ['Edited by', 'Edits', 'Employees', 'Days given'], ...byEditor.map(([n, v]) => [n, v.edits, v.people.size, v.added])]),
      'By editor'
    );
    XLSX.writeFile(wb, `${fileName}.xlsx`);
  };
  const pdf = async () => {
    const co = await loadPdfCompany(token);
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const y = drawStandardHeader(doc, co, 'Attendance Edit Log', meta());
    autoTable(doc, { ...standardTable(y), head: [head], body: shown.map(line), styles: { fontSize: 7 } } as any);
    finalizePdfPageNumbers(doc);
    await savePdfCrossPlatform(doc, `${fileName}.pdf`);
  };

  const inp = 'w-full text-xs px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none';
  const lbl = 'block text-[10px] font-semibold text-slate-500 mb-1';
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-amber-50/70 border border-amber-200 rounded-xl px-3 py-2">
        <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
          <input type="checkbox" checked={notify} onChange={toggleNotify} className="w-3.5 h-3.5 rounded border-slate-300 text-orange-600" />
          <Bell className="w-3.5 h-3.5 text-amber-600" />
          Tell the employee when HR changes their attendance
        </label>
        <span className="text-[11px] text-slate-500">{notify ? 'On — the employee gets an alert (and a push) with the new time and the reason.' : 'Off — no alert.'}</span>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-2">
        <div>
          <label className={lbl}>From</label>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={inp} />
        </div>
        <div>
          <label className={lbl}>To</label>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={inp} />
        </div>
        <div>
          <label className={lbl}>Date is</label>
          <select value={dateBy} onChange={(e) => setDateBy(e.target.value as any)} className={inp}>
            <option value="attendance">Attendance day</option>
            <option value="edited">Edited on</option>
          </select>
        </div>
        <div>
          <label className={lbl}>Department</label>
          <SearchSelect value={department} onChange={(e) => setDepartment(e.target.value)} className={inp}>
            <option value="">— All departments —</option>
            {departments.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </SearchSelect>
        </div>
        <div>
          <label className={lbl}>Employee</label>
          <SearchSelect value={person} onChange={(e) => setPerson(e.target.value)} className={inp}>
            <option value="">— All employees —</option>
            {people.map((p) => (
              <option key={p.user_id} value={String(p.user_id)}>
                {[p.name, p.employee_code, p.designation, p.department].filter(Boolean).join(' · ')}
              </option>
            ))}
          </SearchSelect>
        </div>
        <div>
          <label className={lbl}>Edited by</label>
          <SearchSelect value={editor} onChange={(e) => setEditor(e.target.value)} className={inp}>
            <option value="">— Anyone —</option>
            {editors.map(([id, n]) => (
              <option key={id} value={String(id)}>
                {n}
              </option>
            ))}
          </SearchSelect>
        </div>
        <div>
          <label className={lbl}>What changed</label>
          <select value={kind} onChange={(e) => setKind(e.target.value as any)} className={inp}>
            <option value="all">All</option>
            <option value="in">In</option>
            <option value="out">Out</option>
            <option value="new">Day given (had none)</option>
          </select>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        {(
          [
            ['Edits', totals.edits],
            ['Employees', totals.people],
            ['Edited by', `${totals.editors} ${totals.editors === 1 ? 'person' : 'people'}`],
            ['Day given (absent → present)', totals.added]
          ] as const
        ).map(([k, v]) => (
          <div key={k} className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
            <p className="text-[11px] text-slate-500">{k}</p>
            <p className="text-lg font-bold text-slate-800 tabular-nums">{v}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={excel} disabled={!shown.length} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-emerald-200 text-emerald-700 bg-emerald-50 disabled:opacity-50">
          <FileSpreadsheet className="w-3.5 h-3.5" /> Excel
        </button>
        <button type="button" onClick={pdf} disabled={!shown.length} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-700 bg-white disabled:opacity-50">
          <FileText className="w-3.5 h-3.5" /> PDF
        </button>
        <button type="button" onClick={() => setShowByEditor((v) => !v)} className={`px-3 py-1.5 text-xs font-semibold rounded-lg border ${showByEditor ? 'bg-blue-600 text-white border-blue-600' : 'border-slate-200 text-slate-700 bg-white'}`}>
          By editor
        </button>
      </div>

      {error ? (
        <p className="text-sm text-rose-600">{error}</p>
      ) : loading && !rows ? (
        <p className="text-xs text-slate-400 text-center py-12">Loading…</p>
      ) : !shown.length ? (
        <p className="text-sm text-slate-400 text-center py-12">No attendance was edited in this period.</p>
      ) : showByEditor ? (
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="min-w-full text-xs">
            <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider">
              <tr>
                <th className="px-3 py-2 text-left">Edited by</th>
                <th className="px-3 py-2 text-right">Edits</th>
                <th className="px-3 py-2 text-right">Employees</th>
                <th className="px-3 py-2 text-right">Days given</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {byEditor.map(([n, v]) => (
                <tr key={n}>
                  <td className="px-3 py-2 font-medium text-slate-800">{n}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{v.edits}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{v.people.size}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{v.added}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="min-w-full text-xs">
            <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider">
              <tr>
                <th className="px-3 py-2 text-left">Edited at</th>
                <th className="px-3 py-2 text-left">Employee</th>
                <th className="px-3 py-2 text-left">Attendance day</th>
                <th className="px-3 py-2 text-left">In</th>
                <th className="px-3 py-2 text-left">Out</th>
                <th className="px-3 py-2 text-left">Reason</th>
                <th className="px-3 py-2 text-left">Edited by</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shown.map((r) => {
                const a = at(r.edited_at);
                const cell = (o: string | null, n: string | null) =>
                  hm(o) === hm(n) ? (
                    <span>{hm(n) || '—'}</span>
                  ) : (
                    <span className="whitespace-nowrap">
                      <span className="text-rose-600 line-through">{hm(o) || '—'}</span> <span className="text-emerald-700 font-semibold">{hm(n) || '—'}</span>
                    </span>
                  );
                return (
                  <tr key={r.id} onClick={() => setDay(r)} className="hover:bg-slate-50/80 cursor-pointer align-top">
                    <td className="px-3 py-2 whitespace-nowrap">
                      {a.d}
                      <span className="block text-[11px] text-slate-500">{a.t}</span>
                    </td>
                    <td className="px-3 py-2">
                      <span className="font-semibold text-slate-800">{r.name}</span>
                      {who(r) && <span className="block text-[11px] text-slate-500">{who(r)}</span>}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">{dmy(r.date)}</td>
                    <td className="px-3 py-2">{cell(r.old_in, r.new_in)}</td>
                    <td className="px-3 py-2">{cell(r.old_out, r.new_out)}</td>
                    <td className="px-3 py-2 max-w-[22rem]">
                      {r.remarks}
                      {r.is_new && (
                        <span className="block text-[11px] text-slate-500 mt-0.5">
                          <span className="text-[10px] font-semibold px-1.5 py-px rounded-full border border-orange-200 bg-orange-50 text-orange-700">Day given</span>
                          {r.project && ` · Project: ${r.project}`}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">{r.edited_by_name}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {day && <DayStory auth={auth} row={day} onClose={() => setDay(null)} />}
    </div>
  );
};

// One day: every edit in order + the office machine's own punches (untouched).
const DayStory: React.FC<{ auth: Record<string, string>; row: EditRow; onClose: () => void }> = ({ auth, row, onClose }) => {
  const [data, setData] = useState<{ edits: any[]; punches: string[] } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    fetch(apiUrl(`/api/attendance/edit-log/day?user_id=${row.user_id}&date=${row.date}`), { headers: auth })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || 'Could not load the day.');
        setData(d);
      })
      .catch((e) => setError(e.message));
  }, [auth, row]);
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
      <div className="liquid-glass-backdrop absolute inset-0" onClick={onClose} />
      <div className="relative w-full max-w-lg">
        <div className="liquid-glass liquid-glass-in rounded-[32px] p-5 max-h-[85vh] overflow-y-auto">
          <div className="flex items-start justify-between gap-3 mb-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                {row.name} · {dmy(row.date)}
              </h3>
              {who(row) && <p className="text-[11px] text-slate-500">{who(row)}</p>}
            </div>
            <button type="button" onClick={onClose} className="liquid-glass-chip w-8 h-8 rounded-full flex items-center justify-center" aria-label="Close">
              <X className="w-4 h-4" />
            </button>
          </div>
          {error ? (
            <p className="text-sm text-rose-600">{error}</p>
          ) : !data ? (
            <p className="text-xs text-slate-400 py-6 text-center">Loading…</p>
          ) : (
            <>
              <div className="liquid-glass-inset rounded-2xl p-3 mb-3 text-xs">
                <p className="font-semibold text-slate-700 mb-1">Office machine punches (never changed)</p>
                <p className="text-slate-600 tabular-nums">{data.punches.length ? data.punches.join(' · ') : 'None that day'}</p>
              </div>
              <p className="text-xs font-semibold text-slate-700 mb-1">Edits, oldest first</p>
              <ol className="liquid-glass-inset rounded-2xl p-3 space-y-2 text-xs">
                {data.edits.map((e, i) => (
                  <li key={i}>
                    <span className="font-semibold">
                      {i + 1}. In {change(e.old_in, e.new_in)} · Out {change(e.old_out, e.new_out)}
                    </span>
                    <span className="block text-slate-600">{e.remarks}</span>
                    <span className="block text-[11px] text-slate-500">
                      {e.by} · {at(e.at).d} {at(e.at).t}
                    </span>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
