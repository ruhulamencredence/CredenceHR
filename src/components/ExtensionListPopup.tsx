/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
// Employee Directory -> "Extension numbers" (users.can_view_extension_list):
// the printed extension list on screen — one column per office, Departments
// as bars, "Name (Desig.) …… 105", the office's own numbers at the foot —
// with a search box and the same PDF. Read-only; numbers are changed in
// Manage Extension.
import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Download, PhoneCall, Search, X } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { extensionPdfItems, officeKey, officeName, shortDesignation, type ExtensionItem, type ExtensionPdfOffice, type ExtensionPdfPerson } from '../lib/extensionItems';
import { openPdfTabNow, savePdfCrossPlatform, showPdfInTab } from '../lib/saveFile';
import { useBackButtonClose } from '../lib/useBackButtonClose';
import { Spinner } from './Spinner';

interface Person extends ExtensionPdfPerson {
  employee_id: string | null;
}
interface ListData {
  letterhead: { name?: string; address?: string };
  people: Person[];
  office: ExtensionPdfOffice[];
}
interface Block {
  title: string;
  sub?: string;
  rows: ExtensionItem[];
}

// The part of the text that matched the search, in yellow.
const Hit: React.FC<{ text: string; q: string }> = ({ text, q }) => {
  const i = q ? text.toLowerCase().indexOf(q) : -1;
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <mark className="rounded-[3px] px-px" style={{ background: '#ffe08a', color: '#1e293b' }}>
        {text.slice(i, i + q.length)}
      </mark>
      {text.slice(i + q.length)}
    </>
  );
};

export const ExtensionListPopup: React.FC<{ token: string; onClose: () => void }> = ({ token, onClose }) => {
  const [data, setData] = useState<ListData | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [office, setOffice] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  useBackButtonClose(true, onClose);

  useEffect(() => {
    let off = false;
    (async () => {
      try {
        const res = await fetch(apiUrl('/api/extensions/list'), { headers: { Authorization: `Bearer ${token}` } });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error || 'Could not load the extension list.');
        if (!off) setData(d);
      } catch (e: any) {
        if (!off) setError(e.message || 'Could not load the extension list.');
      }
    })();
    return () => {
      off = true;
    };
  }, [token]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const q = search.trim().toLowerCase();
  // The offices in the printed list's order, with how many numbers each has.
  const offices = useMemo(() => {
    if (!data) return [];
    const names = new Map<string, { label: string; count: number }>();
    for (const r of [...data.people, ...data.office]) {
      const k = officeKey(r.branch);
      const had = names.get(k);
      if (had) had.count++;
      else names.set(k, { label: k === 'other' ? 'Other' : officeName((r.branch || '').trim()), count: 1 });
    }
    return extensionPdfItems(data.people, data.office)
      .items.flatMap((it) => (it.kind === 'branch' ? [{ key: it.key, ...names.get(it.key)! }] : []));
  }, [data]);

  const shown = useMemo(() => {
    if (!data) return { people: [], office: [] };
    const has = (...v: (string | null | undefined)[]) => !q || v.some((x) => String(x || '').toLowerCase().includes(q));
    const inOffice = (b: string | null) => !office || officeKey(b) === office;
    return {
      people: data.people.filter((p) => inOffice(p.branch) && has(p.name, p.employee_id, p.designation, shortDesignation(p.designation), p.department, p.extension_no)),
      office: data.office.filter((o) => inOffice(o.branch) && has(o.section, o.label, o.extension_no))
    };
  }, [data, q, office]);
  const count = shown.people.length + shown.office.length;
  const narrowed = !!q || !!office;

  const columns = useMemo(() => {
    const cols: { key: string; text: string; blocks: Block[] }[] = [];
    for (const it of extensionPdfItems(shown.people, shown.office).items) {
      if (it.kind === 'branch') cols.push({ key: it.key, text: it.text, blocks: [] });
      else if (it.kind === 'dept') cols[cols.length - 1].blocks.push({ title: it.text, sub: it.sub, rows: [] });
      else {
        const b = cols[cols.length - 1].blocks;
        b[b.length - 1].rows.push(it);
      }
    }
    // Offices keep their place while a search changes the counts.
    const order = new Map(offices.map((o, i) => [o.key, i]));
    return cols.sort((a, b) => (order.get(a.key) ?? 99) - (order.get(b.key) ?? 99));
  }, [shown, offices]);

  const exportPdf = async (list: { people: ExtensionPdfPerson[]; office: ExtensionPdfOffice[] }) => {
    if (!data) return;
    setExportOpen(false);
    setError('');
    const tab = openPdfTabNow('Preparing the extension list…');
    setExporting(true);
    try {
      const { buildExtensionListPdf } = await import('../lib/extensionListPdf');
      const doc = await buildExtensionListPdf(list.people, data.letterhead, list.office);
      const filename = `Extension_Numbers_${new Date().toISOString().slice(0, 10)}.pdf`;
      if (tab) showPdfInTab(tab, doc, filename);
      else await savePdfCrossPlatform(doc, filename);
    } catch (e: any) {
      tab?.close();
      setError(e?.message || 'Could not build the PDF.');
    } finally {
      setExporting(false);
    }
  };

  const chip = (key: string, label: string, n?: number) => (
    <button
      key={key || 'all'}
      type="button"
      aria-pressed={office === key}
      onClick={() => setOffice(key)}
      className={`shrink-0 px-3.5 py-1.5 rounded-full text-xs font-semibold border whitespace-nowrap transition-colors ${
        office === key ? 'text-white border-transparent' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
      }`}
      style={office === key ? { background: 'var(--g-accent)' } : undefined}
    >
      {label}
      {n !== undefined && <span className="ml-1.5 opacity-70 font-medium">{n}</span>}
    </button>
  );
  const menuItem = 'w-full text-left px-3 py-2 rounded-xl hover:bg-white/70 text-sm font-semibold text-slate-800';

  // One office alone (or a phone) flows its Departments over the free width.
  const single = columns.length === 1;
  return createPortal(
    <div className="fixed inset-0 z-[90] liquid-glass-backdrop flex items-end sm:items-center justify-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Extension numbers"
        onClick={(e) => e.stopPropagation()}
        className="liquid-glass liquid-glass-in w-full sm:max-w-[1400px] h-[94dvh] sm:h-[90vh] rounded-t-[32px] sm:rounded-[32px] flex flex-col overflow-hidden"
      >
        <div className="px-4 sm:px-6 pt-4 sm:pt-5 pb-3 space-y-3 shrink-0 relative z-10">
          <div className="flex flex-wrap items-center gap-3">
            <PhoneCall className="w-5 h-5 text-orange-500 shrink-0" />
            <div className="min-w-0 flex-1">
              <h2 className="text-base sm:text-lg font-bold text-slate-900 leading-tight whitespace-nowrap">Extension numbers</h2>
              <p className="text-xs text-slate-500" aria-live="polite">
                {!data ? ' ' : q ? `${count} ${count === 1 ? 'match' : 'matches'}` : `${shown.people.length} people · ${shown.office.length} office numbers`}
              </p>
            </div>
            <div className="relative order-last w-full sm:order-none sm:w-96">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search extensions"
                placeholder="Name, designation, department or number"
                className="w-full pl-9 pr-9 py-2 bg-white border border-slate-200 rounded-xl text-sm text-slate-900 focus:ring-2 focus:ring-blue-600 focus:outline-none"
              />
              {search && (
                <button type="button" onClick={() => setSearch('')} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700">
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            <div className="relative">
              <button
                type="button"
                disabled={!data || exporting || (!data.people.length && !data.office.length)}
                onClick={() => (narrowed ? setExportOpen((o) => !o) : void exportPdf(data!))}
                aria-haspopup={narrowed ? 'menu' : undefined}
                aria-expanded={narrowed ? exportOpen : undefined}
                className="flex items-center justify-center gap-1.5 py-2 px-4 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white font-semibold rounded-xl shadow-sm transition-all text-sm whitespace-nowrap"
              >
                {exporting ? <Spinner /> : <Download className="w-4 h-4" />} <span className="hidden sm:inline">Export</span> PDF
                {narrowed && <ChevronDown className="w-3.5 h-3.5" />}
              </button>
              {exportOpen && narrowed && data && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setExportOpen(false)} aria-hidden="true" />
                  <div role="menu" className="absolute right-0 top-full mt-2 z-20 w-60 rounded-2xl p-1.5 bg-white border border-slate-200 shadow-xl">
                    <button type="button" role="menuitem" disabled={!count} onClick={() => void exportPdf(shown)} className={`${menuItem} disabled:opacity-50`}>
                      Only what is shown <span className="font-normal text-slate-500">({count})</span>
                    </button>
                    <button type="button" role="menuitem" onClick={() => void exportPdf(data)} className={menuItem}>
                      The full list <span className="font-normal text-slate-500">({data.people.length + data.office.length})</span>
                    </button>
                  </div>
                </>
              )}
            </div>
            <button type="button" onClick={onClose} aria-label="Close" className="liquid-glass-chip w-9 h-9 rounded-full flex items-center justify-center text-slate-600 shrink-0">
              <X className="w-4 h-4" />
            </button>
          </div>
          {offices.length > 1 && (
            <div className="flex gap-2 overflow-x-auto gsidebar-no-scrollbar -mx-1 px-1">
              {chip('', 'All offices')}
              {offices.map((o) => chip(o.key, o.label, o.count))}
            </div>
          )}
          {error && <p className="px-4 py-2 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl">{error}</p>}
        </div>

        <div
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain mx-2 sm:mx-4 px-3 sm:px-4 pt-3 rounded-t-2xl bg-white border border-b-0 border-slate-200"
          style={{ paddingBottom: 'calc(var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + 1.25rem)' }}
        >
          {!data && !error && (
            <div className="py-16 flex justify-center">
              <Spinner />
            </div>
          )}
          {data && !count && (
            <p className="py-16 text-center text-sm text-slate-500">{q ? `Nothing matches “${search.trim()}”.` : 'No extension numbers yet.'}</p>
          )}
          <div className={single ? '' : 'grid gap-x-7 gap-y-6 sm:grid-cols-2 xl:grid-cols-4'}>
            {columns.map((c) => (
              <section key={c.key} aria-label={c.text} className="min-w-0">
                <h3 className={`border-2 border-orange-500 rounded-lg py-2 px-2 mb-2 text-center text-[13px] font-bold text-slate-900 ${single ? 'sm:max-w-sm' : ''}`}>{c.text}</h3>
                <div className={!single ? '' : count > 20 ? 'sm:columns-2 xl:columns-3 gap-7' : 'sm:max-w-sm'}>
                  {c.blocks.map((b, bi) => (
                    <div key={bi} className="mb-2.5">
                      <h4 className="rounded px-2.5 py-1.5 mb-1 text-[13px] font-bold break-after-avoid" style={{ background: '#475569', color: '#fff' }}>
                        <Hit text={b.title} q={q} />
                        {b.sub && <span className="ml-1.5 text-[10px] font-medium opacity-80">{b.sub}</span>}
                      </h4>
                      {b.rows.map((r, i) =>
                        r.kind === 'section' ? (
                          <p key={i} className="mt-2 text-[13px] font-bold text-slate-900 break-after-avoid">
                            <Hit text={r.text} q={q} />
                          </p>
                        ) : r.kind === 'line' ? (
                          <div key={i} className="flex items-center sm:items-baseline gap-1.5 py-2 sm:py-[3px] border-b border-slate-900/5 sm:border-0 break-inside-avoid text-sm sm:text-[13px] text-slate-800">
                            <span className="min-w-0 break-words">
                              <Hit text={r.name} q={q} />
                              {r.desig && (
                                <span className="block sm:inline sm:ml-1 text-xs sm:text-[11px] text-slate-500">
                                  <span className="hidden sm:inline">(</span>
                                  <Hit text={r.desig} q={q} />
                                  <span className="hidden sm:inline">)</span>
                                </span>
                              )}
                            </span>
                            <span className="flex-1 min-w-[12px] sm:border-b sm:border-dotted sm:border-slate-400" aria-hidden="true" />
                            <b className="shrink-0 tabular-nums text-[15px] sm:text-[13px] text-slate-900">
                              <Hit text={r.ext} q={q} />
                            </b>
                          </div>
                        ) : null
                      )}
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
