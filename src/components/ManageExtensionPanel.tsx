/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
// Admin Panel -> Settings & Administration -> Manage Extension (module
// "manage_extension", ExtensionRoutes.ts).
//
// Everyone's office desk phone extension, the same value as Employees ->
// Edit -> Extension No. and what the Employee Directory shows. Four separate
// ticks in Module Access: View (this page), Add, Edit / Update, Delete. The
// server tells the page which of the last three this account has
// (GET /api/extensions -> can); a button without its tick is not shown, and
// the server refuses the action anyway.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { PhoneCall, Plus, Pencil, Trash2, Download, Search, AlertTriangle, History, Loader2, FileText, FileSpreadsheet, ChevronDown } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { formatDate } from '../lib/formatDate';
import { confirmDialog } from '../lib/confirmDialog';
import { saveWorkbookCrossPlatform, savePdfCrossPlatform, openPdfTabNow, showPdfInTab } from '../lib/saveFile';
import { SearchSelect } from './Combobox';
import { MailPopup as Popup, inputCls, primaryBtn, ghostBtn } from './mail/MailPopup';

interface Row {
  id: number;
  employee_id: string | null;
  name: string;
  designation: string | null;
  department: string | null;
  branch: string | null;
  is_active: boolean;
  extension_no: string | null;
  changed_at: string | null;
  changed_by: string | null;
  last_action: string | null;
}
interface Can {
  add: boolean;
  edit: boolean;
  delete: boolean;
}
type Show = 'with' | 'without' | 'shared' | 'all';

const partsOf = (v: string | null | undefined) =>
  String(v || '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);

export const ManageExtensionPanel: React.FC<{ token: string }> = ({ token }) => {
  const headers = { Authorization: `Bearer ${token}` };
  const [rows, setRows] = useState<Row[]>([]);
  const [can, setCan] = useState<Can>({ add: false, edit: false, delete: false });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('');
  const [show, setShow] = useState<Show>('with');
  const [toast, setToast] = useState('');
  // The Add / Edit popup: mode, who, the number typed.
  const [form, setForm] = useState<{ mode: 'add' | 'edit'; id: string; value: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [history, setHistory] = useState<{ row: Row; items: any[] | null } | null>(null);
  const [letterhead, setLetterhead] = useState<{ name?: string; address?: string }>({});
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  // Rows drawn so far: the table grows as you scroll (a few hundred rows at
  // once made the page slow), with the heading row pinned on top.
  const PAGE = 60;
  const [limit, setLimit] = useState(PAGE);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLTableRowElement | null>(null);
  const tableRef = useRef<HTMLDivElement | null>(null);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(apiUrl('/api/extensions'), { headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not load extensions.');
      setRows(data.employees || []);
      setCan(data.can || { add: false, edit: false, delete: false });
      setLetterhead(data.letterhead || {});
    } catch (e: any) {
      setError(e.message || 'Could not load extensions.');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  // Which numbers are on more than one person (allowed — only flagged).
  const usage = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const r of rows) for (const p of partsOf(r.extension_no)) m.set(p, [...(m.get(p) || []), r.name]);
    return m;
  }, [rows]);
  const isShared = (r: Row) => partsOf(r.extension_no).some((p) => (usage.get(p) || []).length > 1);

  const departments = useMemo(() => Array.from(new Set(rows.map((r) => r.department).filter(Boolean) as string[])).sort(), [rows]);
  const stats = useMemo(() => {
    const active = rows.filter((r) => r.is_active);
    return {
      with: active.filter((r) => r.extension_no).length,
      without: active.filter((r) => !r.extension_no).length,
      shared: Array.from(usage.values()).filter((names) => names.length > 1).length,
      inUse: usage.size
    };
  }, [rows, usage]);

  const visible = useMemo(() => {
    const s = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (dept && r.department !== dept) return false;
      if (show === 'with' && !r.extension_no) return false;
      if (show === 'without' && (r.extension_no || !r.is_active)) return false;
      if (show === 'shared' && !isShared(r)) return false;
      if (s && ![r.name, r.employee_id, r.extension_no, r.department, r.designation, r.branch].some((v) => String(v || '').toLowerCase().includes(s))) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, q, dept, show, usage]);
  useEffect(() => {
    setLimit(PAGE);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, dept, show]);
  useEffect(() => {
    const el = moreRef.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setLimit((n) => n + PAGE); }, { root: scrollRef.current, rootMargin: '300px' });
    io.observe(el);
    return () => io.disconnect();
  }, [limit, visible.length, loading]);

  // People who can be given an extension (Add): active, none yet.
  const addable = useMemo(() => rows.filter((r) => r.is_active && !r.extension_no), [rows]);
  const optionText = (r: Row) => [r.name, r.employee_id, r.designation, r.department].filter(Boolean).join(' · ');

  // Who else has a number typed in the popup (warning only).
  const clash = useMemo(() => {
    if (!form) return [];
    const mine = partsOf(form.value.replace(/[;/\s]+/g, ','));
    const out: string[] = [];
    for (const p of mine) for (const name of usage.get(p) || []) {
      const self = rows.find((r) => String(r.id) === form.id)?.name;
      if (name !== self) out.push(`${p} is also ${name}'s extension`);
    }
    return out;
  }, [form, usage, rows]);

  const save = async () => {
    if (!form) return;
    if (!form.id) return setFormError('Pick an employee.');
    if (!form.value.trim()) return setFormError('Write the extension number.');
    setSaving(true);
    setFormError('');
    try {
      const res = await fetch(apiUrl(`/api/extensions/${form.id}`), {
        method: form.mode === 'add' ? 'POST' : 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ extension_no: form.value })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not save the extension.');
      setForm(null);
      setToast(data.unchanged ? 'No change.' : `Saved — Ext. ${data.extension_no}.`);
      await load();
    } catch (e: any) {
      setFormError(e.message || 'Could not save the extension.');
    } finally {
      setSaving(false);
    }
  };

  const remove = async (r: Row) => {
    if (!(await confirmDialog(`Delete extension ${r.extension_no} of ${r.name}? The Employee Directory will no longer show it.`, { tone: 'danger', confirmLabel: 'Delete' }))) return;
    try {
      const res = await fetch(apiUrl(`/api/extensions/${r.id}`), { method: 'DELETE', headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not delete the extension.');
      setToast(`Extension of ${r.name} deleted.`);
      await load();
    } catch (e: any) {
      setToast(e.message || 'Could not delete the extension.');
    }
  };

  const openHistory = async (r: Row) => {
    setHistory({ row: r, items: null });
    try {
      const res = await fetch(apiUrl(`/api/extensions/${r.id}/history`), { headers });
      setHistory({ row: r, items: res.ok ? await res.json() : [] });
    } catch {
      setHistory({ row: r, items: [] });
    }
  };

  const exportExcel = async () => {
    const XLSX = await import('xlsx');
    const data = visible.map((r) => ({
      Name: r.name,
      'Employee ID': r.employee_id || '',
      Designation: r.designation || '',
      Department: r.department || '',
      Branch: r.branch || '',
      'Extension No': r.extension_no || '',
      Status: r.is_active ? 'Active' : 'Inactive'
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data), 'Extensions');
    await saveWorkbookCrossPlatform(wb, `Extensions_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  // The printed notice: everyone shown here who has an extension (active),
  // by office and department — see lib/extensionListPdf.ts.
  const exportPdf = async () => {
    setExportOpen(false);
    const people = visible.filter((r) => r.is_active && r.extension_no).map((r) => ({ name: r.name, designation: r.designation, department: r.department, branch: r.branch, extension_no: r.extension_no as string }));
    if (!people.length) return setToast('Nobody shown here has an extension.');
    const tab = openPdfTabNow('Preparing the extension list…');
    setExporting(true);
    try {
      const { buildExtensionListPdf } = await import('../lib/extensionListPdf');
      const doc = await buildExtensionListPdf(people, letterhead);
      const filename = `Extension_Numbers_${new Date().toISOString().slice(0, 10)}.pdf`;
      if (tab) showPdfInTab(tab, doc, filename);
      else await savePdfCrossPlatform(doc, filename);
    } catch (e: any) {
      tab?.close();
      setToast(e?.message || 'Could not build the PDF.');
    } finally {
      setExporting(false);
    }
  };

  const chip = (key: Show, label: string) => (
    <button
      key={key}
      type="button"
      onClick={() => setShow(key)}
      aria-pressed={show === key}
      className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors ${show === key ? 'bg-orange-500 text-white border-orange-500' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}
    >
      {label}
    </button>
  );

  const actionBtn = 'w-8 h-8 inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white hover:bg-slate-50';

  return (
    <div className="space-y-4" data-testid="manage-extension">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <PhoneCall className="w-5 h-5 text-orange-500" /> Manage Extension
          </h2>
          <p className="text-sm text-slate-500">Office desk phone extensions — what the Employee Directory shows.</p>
        </div>
        <div className="flex gap-2">
          <div className="relative">
            <button type="button" onClick={() => setExportOpen((o) => !o)} disabled={!visible.length || exporting} aria-haspopup="menu" aria-expanded={exportOpen} className={`${ghostBtn} inline-flex items-center gap-1.5`}>
              {exporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />} Export <ChevronDown className="w-3.5 h-3.5" />
            </button>
            {exportOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setExportOpen(false)} aria-hidden="true" />
                <div role="menu" className="absolute right-0 mt-1 z-40 w-64 bg-white border border-slate-200 rounded-xl shadow-lg p-1">
                  <button type="button" role="menuitem" onClick={() => void exportPdf()} className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 flex gap-2">
                    <FileText className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
                    <span><span className="block text-sm font-semibold text-slate-800">PDF — extension list</span><span className="block text-xs text-slate-500">One page, by office and department, to print</span></span>
                  </button>
                  <button type="button" role="menuitem" onClick={() => { setExportOpen(false); void exportExcel(); }} className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-50 flex gap-2">
                    <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    <span><span className="block text-sm font-semibold text-slate-800">Excel</span><span className="block text-xs text-slate-500">The rows shown, one per person</span></span>
                  </button>
                </div>
              </>
            )}
          </div>
          {can.add && (
            <button type="button" onClick={() => { setFormError(''); setForm({ mode: 'add', id: '', value: '' }); }} className={`${primaryBtn} inline-flex items-center gap-1.5`}>
              <Plus className="w-4 h-4" /> Add Extension
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {([
          { n: stats.with, l: 'Have an extension', to: 'with' },
          { n: stats.without, l: 'Without one (active)', to: 'without' },
          { n: stats.shared, l: 'Extensions on 2+ people', warn: stats.shared > 0, to: 'shared' },
          { n: stats.inUse, l: 'Extensions in use', to: 'all' }
        ] as { n: number; l: string; warn?: boolean; to: Show }[]).map((s) => (
          <button
            key={s.l}
            type="button"
            onClick={() => { setShow(s.to); tableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }}
            aria-pressed={show === s.to}
            title={`Show: ${s.l}`}
            className={`text-left bg-white border rounded-2xl px-4 py-3 transition-colors hover:border-orange-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 ${show === s.to ? 'border-orange-400 ring-1 ring-orange-300 bg-orange-50/40' : 'border-slate-200'}`}
          >
            <p className={`text-2xl font-bold tabular-nums ${s.warn ? 'text-red-600' : 'text-slate-900'}`}>{s.n.toLocaleString()}</p>
            <p className="text-xs text-slate-500">{s.l}</p>
          </button>
        ))}
      </div>

      <div ref={tableRef} className="bg-white border border-slate-200 rounded-2xl p-3 sm:p-4 scroll-mt-4">
        <div className="flex flex-wrap gap-2 items-center">
          <label className="relative flex-1 min-w-[220px]">
            <span className="sr-only">Search</span>
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, Employee ID, extension, department…" className={`${inputCls} pl-9`} />
          </label>
          <select aria-label="Department" value={dept} onChange={(e) => setDept(e.target.value)} className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-sm">
            <option value="">All departments</option>
            {departments.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
          <div className="flex flex-wrap gap-1.5">
            {chip('with', 'With extension')}
            {chip('without', 'Without')}
            {chip('shared', 'Shared (2+)')}
            {chip('all', 'All')}
          </div>
        </div>

        {loading ? (
          <div className="py-12 flex justify-center text-slate-400"><Loader2 className="w-5 h-5 animate-spin" /></div>
        ) : error ? (
          <p className="py-8 text-center text-sm text-red-600">{error}</p>
        ) : !visible.length ? (
          <div className="py-10 text-center text-sm text-slate-500">
            {show === 'with' && !q && !dept ? 'Nobody has an extension yet.' : 'Nobody matches.'}
            {can.add && show === 'with' && !q && !dept && (
              <div className="mt-3">
                <button type="button" onClick={() => setForm({ mode: 'add', id: '', value: '' })} className={primaryBtn}>Add the first extension</button>
              </div>
            )}
          </div>
        ) : (
          <div ref={scrollRef} className="mt-3 overflow-auto max-h-[calc(100vh-220px)] min-h-[320px] rounded-xl border border-slate-100" data-testid="ext-scroll">
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10">
                <tr className="text-left text-[11px] uppercase tracking-wider text-slate-500 bg-slate-50 shadow-[0_1px_0_#e2e8f0]">
                  <th className="px-3 py-2 font-semibold">Employee</th>
                  <th className="px-3 py-2 font-semibold hidden md:table-cell">Designation</th>
                  <th className="px-3 py-2 font-semibold hidden lg:table-cell">Department</th>
                  <th className="px-3 py-2 font-semibold hidden xl:table-cell">Branch</th>
                  <th className="px-3 py-2 font-semibold">Extension</th>
                  <th className="px-3 py-2 font-semibold hidden md:table-cell">Last changed</th>
                  <th className="px-3 py-2 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.slice(0, limit).map((r) => (
                  <tr key={r.id} className="border-t border-slate-100" data-testid={`ext-row-${r.id}`}>
                    <td className="px-3 py-2.5">
                      <p className="font-semibold text-slate-900">
                        {r.name} {!r.is_active && <span className="ml-1 text-[10px] font-semibold text-slate-500 bg-slate-100 rounded-full px-1.5 py-0.5">Inactive</span>}
                      </p>
                      <p className="text-xs text-slate-500 font-mono">{r.employee_id || '—'}</p>
                    </td>
                    <td className="px-3 py-2.5 text-slate-600 hidden md:table-cell">{r.designation || '—'}</td>
                    <td className="px-3 py-2.5 text-slate-600 hidden lg:table-cell">{r.department || '—'}</td>
                    <td className="px-3 py-2.5 text-slate-600 hidden xl:table-cell">{r.branch || '—'}</td>
                    <td className="px-3 py-2.5">
                      {r.extension_no ? (
                        <div className="flex flex-wrap gap-1">
                          {partsOf(r.extension_no).map((p) => {
                            const others = (usage.get(p) || []).filter((n) => n !== r.name);
                            return (
                              <span
                                key={p}
                                tabIndex={others.length ? 0 : undefined}
                                aria-label={others.length ? `${p}, also ${others.join(', ')}` : undefined}
                                className={`group relative inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold tabular-nums border ${others.length ? 'bg-red-50 text-red-700 border-red-200 cursor-help focus:outline-none focus-visible:ring-2 focus-visible:ring-red-300' : 'bg-emerald-50 text-emerald-700 border-emerald-200'}`}
                              >
                                {p} {others.length > 0 && <AlertTriangle className="w-3 h-3" aria-hidden="true" />}
                                {others.length > 0 && (
                                  // Shows at once on hover / tap (the browser's own tooltip waits ~1s).
                                  <span role="tooltip" className="pointer-events-none invisible opacity-0 group-hover:visible group-hover:opacity-100 group-focus:visible group-focus:opacity-100 absolute left-0 top-full mt-1 z-20 w-max max-w-[260px] rounded-lg bg-slate-900 text-white text-[11px] font-medium px-2.5 py-1.5 shadow-lg">
                                    <span className="block text-slate-300 mb-0.5">{p} is also:</span>
                                    {others.map((n, k) => <span key={k} className="block">{n}</span>)}
                                  </span>
                                )}
                              </span>
                            );
                          })}
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-xs text-slate-500 hidden md:table-cell">
                      {r.changed_at ? (
                        <button type="button" onClick={() => void openHistory(r)} className="hover:text-orange-600 hover:underline text-left">
                          {formatDate(r.changed_at)} · {r.changed_by || '—'}
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      {r.changed_at && (
                        <button type="button" onClick={() => void openHistory(r)} className={`${actionBtn} text-slate-500 md:hidden`} aria-label={`History of ${r.name}`} title="History">
                          <History className="w-4 h-4" />
                        </button>
                      )}
                      {r.extension_no && can.edit && (
                        <button type="button" onClick={() => { setFormError(''); setForm({ mode: 'edit', id: String(r.id), value: r.extension_no || '' }); }} className={`${actionBtn} text-slate-600 ml-1`} aria-label={`Edit extension of ${r.name}`} title="Edit / Update">
                          <Pencil className="w-4 h-4" />
                        </button>
                      )}
                      {r.extension_no && can.delete && (
                        <button type="button" onClick={() => void remove(r)} className={`${actionBtn} text-red-600 ml-1`} aria-label={`Delete extension of ${r.name}`} title="Delete">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                      {!r.extension_no && r.is_active && can.add && (
                        <button type="button" onClick={() => { setFormError(''); setForm({ mode: 'add', id: String(r.id), value: '' }); }} className={`${actionBtn} text-orange-600 ml-1`} aria-label={`Add extension for ${r.name}`} title="Add">
                          <Plus className="w-4 h-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {limit < visible.length && (
                  <tr ref={moreRef}>
                    <td colSpan={7} className="px-3 py-3 text-center text-xs text-slate-400">Loading more…</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
        {!loading && !error && visible.length > 0 && (
          <p className="text-xs text-slate-500 mt-2">{Math.min(limit, visible.length).toLocaleString()} of {visible.length.toLocaleString()} shown{limit < visible.length ? ' — scroll for more' : ''}.</p>
        )}
      </div>

      {form && (
        <Popup
          title={form.mode === 'add' ? 'Add Extension' : 'Edit Extension'}
          icon={<PhoneCall className="w-4 h-4 text-orange-500" />}
          size="md"
          onClose={() => setForm(null)}
          footer={
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setForm(null)} className={ghostBtn}>Cancel</button>
              <button type="button" onClick={() => void save()} disabled={saving} className={primaryBtn} data-testid="ext-save">
                {saving ? 'Saving…' : 'Save extension'}
              </button>
            </div>
          }
        >
          <div className="liquid-glass-inset rounded-2xl p-3 space-y-3">
            <div>
              <label htmlFor="ext-employee" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Employee</label>
              {form.mode === 'add' ? (
                <SearchSelect id="ext-employee" value={form.id} onChange={(e: any) => setForm((f) => (f ? { ...f, id: e.target.value } : f))}>
                  <option value="">— Select employee —</option>
                  {addable.map((r) => (
                    <option key={r.id} value={String(r.id)}>{optionText(r)}</option>
                  ))}
                </SearchSelect>
              ) : (
                <p className="text-sm font-semibold text-slate-900">{optionText(rows.find((r) => String(r.id) === form.id) || ({ name: '' } as Row))}</p>
              )}
            </div>
            <div>
              <label htmlFor="ext-value" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Extension No.</label>
              <input
                id="ext-value"
                inputMode="numeric"
                maxLength={60}
                value={form.value}
                onChange={(e) => setForm((f) => (f ? { ...f, value: e.target.value } : f))}
                onKeyDown={(e) => { if (e.key === 'Enter') void save(); }}
                placeholder="e.g. 105"
                className={inputCls}
                autoFocus={form.mode === 'edit'}
              />
              <p className="text-xs text-slate-500 mt-1">Several? Separate with commas: 105, 210.</p>
            </div>
            {clash.length > 0 && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 flex gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" /> {clash.join('; ')}. You can still save (a shared line).
              </p>
            )}
            {formError && <p className="text-xs text-red-700 bg-red-50 rounded-xl px-3 py-2" role="alert">{formError}</p>}
          </div>
        </Popup>
      )}

      {history && (
        <Popup title={`Extension history — ${history.row.name}`} icon={<History className="w-4 h-4 text-orange-500" />} size="md" onClose={() => setHistory(null)}>
          {history.items === null ? (
            <div className="py-8 flex justify-center text-slate-400"><Loader2 className="w-5 h-5 animate-spin" /></div>
          ) : !history.items.length ? (
            <p className="py-6 text-center text-sm text-slate-500">No changes recorded.</p>
          ) : (
            <ul className="liquid-glass-inset rounded-2xl divide-y divide-white/60">
              {history.items.map((h, i) => (
                <li key={i} className="px-3 py-2.5 text-sm">
                  <p className="font-semibold text-slate-800">
                    {h.action === 'add' ? `Added ${h.new_value}` : h.action === 'delete' ? `Deleted ${h.old_value}` : `Changed ${h.old_value} → ${h.new_value}`}
                  </p>
                  <p className="text-xs text-slate-500">{formatDate(h.created_at)} · {h.actor_name || '—'}</p>
                </li>
              ))}
            </ul>
          )}
        </Popup>
      )}

      {toast && (
        <div role="status" className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[95] bg-slate-900 text-white text-sm px-4 py-2 rounded-full shadow-lg">{toast}</div>
      )}
    </div>
  );
};
