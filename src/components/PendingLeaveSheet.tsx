/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Dashboard -> Pending Leave Application: every leave application still
// waiting, 20 at a time (GET /api/leave-applications/pending,
// PendingLeaveRoutes.ts). Search, filters and counts cover all of them. The
// ones waiting for this account can be approved / rejected here, through the
// same routes Approve Application uses; the rest only say who they wait on.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ChevronLeft, ChevronRight, Loader2, Search, SlidersHorizontal, X, XCircle } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { confirmDialog, promptDialog } from '../lib/confirmDialog';
import { formatDate } from '../lib/formatDate';
import { useBackButtonClose } from '../lib/useBackButtonClose';
import { useIsPhone } from '../lib/useScrolling';
import { SearchSelect } from './Combobox';
import { RequestDetailsPopup } from './RequestDetails';
import { UserAvatar } from './UserAvatar';

interface Row {
  id: number;
  company_id: number | null;
  user_id: number;
  name: string;
  code: string | null;
  designation: string | null;
  department: string | null;
  type_label: string;
  start_date: string;
  end_date: string;
  days: number;
  half_day: boolean;
  abroad: boolean;
  purpose: string | null;
  applied_on: string | null;
  year: string;
  taken_this_year: number;
  reliever: string | null;
  reliever_status: string | null;
  reliever_remarks: string | null;
  remarks: string | null;
  waiting_days: number;
  stage: 'reliever' | 'direct' | 'layer' | 'none';
  step: number | null;
  steps: number | null;
  request_id: number | null;
  no_approver: boolean;
  mine: boolean;
  waiting_on: string[];
}
interface Answer {
  total: number;
  all_total: number;
  all_mine: number;
  counts: { all: number; me: number; others: number; today: number; mid: number; old: number };
  departments: string[];
  no_department: boolean;
  types: { key: string; label: string }[];
  rows: Row[];
}
type Who = 'all' | 'me' | 'others';
type Age = 'all' | 'today' | 'mid' | 'old';

const PAGE = 20;
const nDays = (n: number) => `${n} day${n === 1 ? '' : 's'}`;
const ageLook = (d: number) => (d >= 3 ? 'bg-rose-50 text-rose-700' : d >= 1 ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700');
const ageText = (d: number) => (d === 0 ? 'Waiting since today' : `Waiting ${nDays(d)}`);
const stageText = (r: Row) => (r.stage === 'reliever' ? 'With the Reliever' : r.stage === 'layer' && r.steps ? `Layer ${r.step} of ${r.steps}` : r.stage === 'direct' ? 'With the Approver' : null);
const relieverStatus: Record<string, string> = { pending: 'waiting', approved: 'approved', rejected: 'rejected' };
const relieverText = (r: Row) => (r.reliever ? `${r.reliever}${r.reliever_status ? ` (${relieverStatus[r.reliever_status] || r.reliever_status})` : ''}` : '—');
// 28-Dec – 29-Dec-2026 (the first year only when it differs).
const dateRange = (r: Row) => {
  const [a, b] = [formatDate(r.start_date), formatDate(r.end_date)];
  if (a === b) return a;
  return `${r.start_date.slice(0, 4) === r.end_date.slice(0, 4) ? a.replace(/-\d{4}$/, '') : a} – ${b}`;
};
const waitingOn = (r: Row) => (r.no_approver ? 'a Superadmin (no approver)' : r.waiting_on.join(' or ') || '—');

// 1 2 3 … 19, around the page shown.
const pageNumbers = (now: number, last: number): (number | '…')[] => {
  const keep = [...new Set([1, last, now - 1, now, now + 1, ...(now <= 2 ? [2, 3] : []), ...(now >= last - 1 ? [last - 1, last - 2] : [])])].filter((n) => n >= 1 && n <= last).sort((a, b) => a - b);
  return keep.flatMap((n, i) => (i && n - keep[i - 1] > 1 ? (['…', n] as const) : [n]));
};

const Chip: React.FC<{ label: string; n: number; on: boolean; dot?: string; onClick: () => void }> = ({ label, n, on, dot, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    aria-pressed={on}
    className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold whitespace-nowrap transition-colors ${on ? 'bg-[var(--g-accent,#ff6700)] border-transparent text-white' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'}`}
  >
    {dot && <span className={`w-1.5 h-1.5 rounded-full ${dot}`} />}
    {label} <span className={on ? 'text-white/85' : 'text-slate-400'}>{n}</span>
  </button>
);

const Fact: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="leading-relaxed">
    <span className="text-slate-400">{label} </span>
    <span className="font-semibold text-slate-900 break-words">{children}</span>
  </div>
);

export const PendingLeaveSheet: React.FC<{ token: string; onClose: (changed: boolean) => void }> = ({ token, onClose }) => {
  const phone = useIsPhone();
  const [data, setData] = useState<Answer | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [department, setDepartment] = useState('');
  const [type, setType] = useState('');
  const [sort, setSort] = useState('newest');
  const [who, setWho] = useState<Who>('all');
  const [age, setAge] = useState<Age>('all');
  const [page, setPage] = useState(1);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [picked, setPicked] = useState<Map<number, Row>>(new Map());
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | 'bulk' | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [detailsOf, setDetailsOf] = useState<number | null>(null);
  const changed = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const asked = useRef(0);
  const rowsRef = useRef<Row[]>([]);
  rowsRef.current = rows;

  const close = () => busy === null && onClose(changed.current);
  useBackButtonClose(true, close);

  useEffect(() => {
    const t = window.setTimeout(() => setQ(typed.trim()), 300);
    return () => window.clearTimeout(t);
  }, [typed]);

  const load = useCallback(
    async (offset: number, limit: number, append: boolean) => {
      const mine = ++asked.current;
      setLoading(true);
      setError('');
      try {
        const params = new URLSearchParams({ offset: String(offset), limit: String(limit), q, department, type, sort, who, age });
        const res = await fetch(apiUrl(`/api/leave-applications/pending?${params}`), {
          headers: { Authorization: `Bearer ${token}`, 'X-Company-Scope': 'group' }
        });
        const body = await res.json().catch(() => ({}));
        if (mine !== asked.current) return;
        if (!res.ok) throw new Error(body.error || 'Could not load the applications.');
        setData(body);
        // Someone may have decided one meanwhile: never the same row twice.
        setRows((cur) => (append ? [...cur, ...body.rows.filter((r: Row) => !cur.some((c) => c.id === r.id))] : body.rows));
        // The last one on the last page was decided: step back a page.
        if (!append && !body.rows.length && body.total > 0 && offset > 0) setPage(Math.max(1, Math.ceil(body.total / PAGE)));
      } catch (err: any) {
        if (mine === asked.current) setError(err.message || 'Could not load the applications.');
      } finally {
        if (mine === asked.current) setLoading(false);
      }
    },
    [token, q, department, type, sort, who, age]
  );

  // A new search / filter starts at page 1 with nothing ticked (a tick must
  // never act on a row that is no longer listed).
  useEffect(() => {
    setPicked(new Map());
    setPage(1);
  }, [q, department, type, who, age]);
  useEffect(() => {
    void load(phone ? 0 : (page - 1) * PAGE, PAGE, false);
    scroller.current?.scrollTo({ top: 0 });
  }, [load, page, phone]);

  const total = data?.total ?? 0;
  // Phone: the next 20 load on the way down.
  const more = phone && rows.length < total;
  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (more && !loading && !error && el.scrollHeight - el.scrollTop - el.clientHeight < 500) void load(rowsRef.current.length, PAGE, true);
  };
  const refresh = () => load(phone ? 0 : (page - 1) * PAGE, phone ? Math.min(200, Math.max(PAGE, rowsRef.current.length)) : PAGE, false);

  const send = async (r: Row, action: 'approved' | 'rejected', remarks: string) => {
    const url =
      r.stage === 'reliever' ? `/api/leave-applications/${r.id}/reliever-decision` : r.stage === 'direct' ? `/api/leave-applications/${r.id}/decision` : `/api/my-approvals/${r.request_id}/act`;
    const res = await fetch(apiUrl(url), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        // In the mother company the list covers the whole group: decide each in its own company.
        ...(r.company_id ? { 'X-Company-Id': String(r.company_id) } : {})
      },
      body: JSON.stringify({ action, remarks: remarks || undefined })
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'It could not be saved.');
    return body;
  };
  const forget = (ids: number[]) => {
    setPicked((cur) => new Map([...cur].filter(([id]) => !ids.includes(id))));
    setNotes((cur) => Object.fromEntries(Object.entries(cur).filter(([id]) => !ids.includes(Number(id)))));
  };

  const decide = async (r: Row, action: 'approved' | 'rejected') => {
    const note = (notes[r.id] || '').trim();
    if (action === 'rejected' && !note) {
      setMessage({ ok: false, text: `Write the reason in Remarks before you reject ${r.name}'s leave — the employee sees it.` });
      document.getElementById(`pl-note-${r.id}`)?.focus();
      return;
    }
    setBusy(r.id);
    setMessage(null);
    try {
      const out = await send(r, action, note);
      changed.current = true;
      forget([r.id]);
      const onward = action === 'approved' && r.stage !== 'direct' && (r.stage === 'reliever' || out.status === 'pending');
      setMessage({ ok: true, text: action === 'rejected' ? `${r.name}'s leave is rejected.` : onward ? `Approved — ${r.name}'s leave goes on to the next Layer.` : `${r.name}'s leave is approved.` });
      await refresh();
    } catch (err: any) {
      setMessage({ ok: false, text: `${r.name}: ${err.message}` });
      await refresh();
    } finally {
      setBusy(null);
    }
  };

  const decidePicked = async (action: 'approved' | 'rejected') => {
    const list = [...picked.values()];
    if (!list.length) return;
    const who4 = `${list.slice(0, 4).map((r) => r.name).join(', ')}${list.length > 4 ? ` and ${list.length - 4} more` : ''}`;
    let reason = '';
    if (action === 'rejected') {
      const typedReason = await promptDialog(`${who4}\nEach of them is told this reason.`, { title: `Reject ${list.length} leave application${list.length === 1 ? '' : 's'}?`, placeholder: 'Reason for rejecting', confirmLabel: `Reject ${list.length}`, tone: 'danger' });
      if (!typedReason) return;
      reason = typedReason;
    } else if (!(await confirmDialog(`${who4}\nEach one goes on to its next Layer, or is approved if this is the last.`, { title: `Approve ${list.length} leave application${list.length === 1 ? '' : 's'}?`, confirmLabel: `Approve ${list.length}` }))) return;
    setBusy('bulk');
    setMessage(null);
    const done: number[] = [];
    const failed: string[] = [];
    for (const r of list) {
      try {
        await send(r, action, reason || (notes[r.id] || '').trim());
        done.push(r.id);
      } catch (err: any) {
        failed.push(`${r.name}: ${err.message}`);
      }
    }
    if (done.length) changed.current = true;
    forget(done);
    const word = action === 'approved' ? 'Approved' : 'Rejected';
    setMessage(failed.length ? { ok: false, text: `${word} ${done.length}. Not done — ${failed.join('; ')}` } : { ok: true, text: `${word} ${done.length} leave application${done.length === 1 ? '' : 's'}.` });
    await refresh();
    setBusy(null);
  };

  const mineHere = rows.filter((r) => r.mine);
  const allHere = mineHere.length > 0 && mineHere.every((r) => picked.has(r.id));
  const toggle = (r: Row) =>
    setPicked((cur) => {
      const next = new Map(cur);
      if (!next.delete(r.id)) next.set(r.id, r);
      return next;
    });
  const toggleAll = () =>
    setPicked((cur) => {
      const next = new Map(cur);
      for (const r of mineHere) allHere ? next.delete(r.id) : next.set(r.id, r);
      return next;
    });

  const c = data?.counts;
  // rounded-[12px], not rounded-xl: the phone admin style (index.css) flattens
  // white rounded-xl boxes as nested cards.
  const field = 'w-full h-9 text-xs px-3 rounded-[12px] border border-slate-200 bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-[var(--g-accent,#ff6700)]';
  const filters = (
    <>
      <div className="w-full sm:w-48">
        <SearchSelect value={department} onChange={(e) => setDepartment(e.target.value)} aria-label="Department" className={field}>
          <option value="">All departments</option>
          {(data?.departments || []).map((d) => (
            <option key={d} value={d}>{d}</option>
          ))}
          {data?.no_department && <option value="-">No department</option>}
        </SearchSelect>
      </div>
      <div className="w-full sm:w-44">
        <SearchSelect value={type} onChange={(e) => setType(e.target.value)} aria-label="Leave type" className={field}>
          <option value="">All leave types</option>
          {(data?.types || []).map((t) => (
            <option key={t.key} value={t.key}>{t.label}</option>
          ))}
        </SearchSelect>
      </div>
      <select value={sort} onChange={(e) => { setSort(e.target.value); setPage(1); }} aria-label="Sort" className={`${field} sm:w-40`}>
        <option value="newest">Newest first</option>
        <option value="oldest">Oldest first</option>
        <option value="start">Leave starts soonest</option>
        <option value="name">Name A–Z</option>
      </select>
    </>
  );
  const ageChips = (
    <>
      <Chip label="Today" n={c?.today ?? 0} dot="bg-emerald-500" on={age === 'today'} onClick={() => setAge(age === 'today' ? 'all' : 'today')} />
      <Chip label="1–2 days" n={c?.mid ?? 0} dot="bg-amber-500" on={age === 'mid'} onClick={() => setAge(age === 'mid' ? 'all' : 'mid')} />
      <Chip label="3+ days" n={c?.old ?? 0} dot="bg-rose-500" on={age === 'old'} onClick={() => setAge(age === 'old' ? 'all' : 'old')} />
    </>
  );

  const tick = (r: Row) => (r.mine ? <input type="checkbox" checked={picked.has(r.id)} onChange={() => toggle(r)} disabled={busy !== null} aria-label={`Select ${r.name}`} className="w-4 h-4 shrink-0 accent-emerald-600 cursor-pointer" /> : null);
  const badges = (r: Row) => (
    <div className="flex flex-wrap gap-1.5">
      {stageText(r) && <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 text-[11px] font-semibold whitespace-nowrap">{stageText(r)}</span>}
      <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap ${ageLook(r.waiting_days)}`}>{ageText(r.waiting_days)}</span>
    </div>
  );
  const actions = (r: Row) =>
    r.mine ? (
      <div className="space-y-2">
        <input
          id={`pl-note-${r.id}`}
          type="text"
          value={notes[r.id] || ''}
          onChange={(e) => setNotes((cur) => ({ ...cur, [r.id]: e.target.value }))}
          maxLength={1000}
          disabled={busy !== null}
          aria-label={`Remarks for ${r.name}`}
          placeholder="Remarks (a reason is needed to Reject)"
          className={field}
        />
        <div className="flex gap-2 sm:justify-end">
          <button type="button" disabled={busy !== null} onClick={() => void decide(r, 'rejected')} className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-[12px] border border-rose-200 bg-white text-rose-700 hover:bg-rose-50 disabled:opacity-50">
            <XCircle className="w-3.5 h-3.5" /> Reject
          </button>
          <button type="button" disabled={busy !== null} onClick={() => void decide(r, 'approved')} className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 text-xs font-semibold px-3.5 py-2 rounded-[12px] bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50">
            {busy === r.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />} Approve
          </button>
        </div>
      </div>
    ) : (
      <div className="text-xs sm:text-right">
        <span className="text-slate-500">Waiting on </span>
        <span className="sm:block font-semibold text-slate-900">{waitingOn(r)}</span>
      </div>
    );
  const personSub = (r: Row) => [r.code, r.designation].filter(Boolean).join(' · ');
  const takenLabel = (r: Row) => `Approved ${r.type_label.toLowerCase()}${/leave/i.test(r.type_label) ? '' : ' leave'} in ${r.year}`;
  const extra = (r: Row) => [r.half_day && 'Half day', r.abroad && 'Abroad'].filter(Boolean).join(' · ');

  const lastPage = Math.max(1, Math.ceil(total / PAGE));
  const pageBtn = 'min-w-8 h-8 px-2 rounded-lg border text-xs font-semibold flex items-center justify-center disabled:opacity-40';

  return (
    <div className="fixed inset-0 z-[90]" role="dialog" aria-modal="true" aria-label="Pending Leave Application">
      <div className="absolute inset-0 liquid-glass-backdrop" onClick={close} />
      <div className="absolute inset-0 sm:inset-4 lg:inset-6 flex">
        <div className="liquid-glass liquid-glass-in rounded-none sm:rounded-[32px] w-full h-full flex flex-col overflow-hidden">
          <div className="flex items-center gap-3 px-4 sm:px-6 pt-[max(1rem,env(safe-area-inset-top))] sm:pt-5 pb-3 shrink-0">
            <div className="min-w-0 flex-1">
              <h3 className="text-base font-bold text-slate-900 truncate">Pending Leave Application</h3>
              <p className="text-xs text-slate-500 mt-0.5" data-testid="pl-summary">
                {data ? `${data.all_total} waiting · ${data.all_mine} of them for you` : 'Loading…'}
              </p>
            </div>
            {loading && data && <Loader2 className="w-4 h-4 animate-spin text-slate-400" aria-label="Loading" />}
            <button type="button" onClick={close} disabled={busy !== null} className="liquid-glass-chip w-9 h-9 shrink-0 rounded-full flex items-center justify-center text-slate-600 active:scale-95 transition-transform" aria-label="Close">
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="px-4 sm:px-6 pb-2.5 space-y-2.5 shrink-0">
            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
              <label className="flex-1 min-w-0 h-9 flex items-center gap-2 rounded-[12px] border border-slate-200 bg-white px-3 focus-within:ring-2 focus-within:ring-[var(--g-accent,#ff6700)]">
                <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <input value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Search" placeholder={phone ? 'Search name, ID…' : 'Search name, Employee ID, department…'} className="bg-transparent text-xs outline-none flex-1 min-w-0 text-slate-800" />
              </label>
              {phone ? (
                <button type="button" onClick={() => setFiltersOpen((v) => !v)} aria-expanded={filtersOpen} className="h-9 px-3 rounded-[12px] border border-slate-200 bg-white text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                  <SlidersHorizontal className="w-3.5 h-3.5" /> Filters{department || type || age !== 'all' ? ' •' : ''}
                </button>
              ) : (
                filters
              )}
            </div>
            {phone && filtersOpen && (
              <div className="space-y-2">
                {filters}
                <div className="flex gap-1.5 overflow-x-auto">{ageChips}</div>
              </div>
            )}
            <div className="flex items-center gap-1.5 overflow-x-auto">
              <Chip label="All" n={c?.all ?? 0} on={who === 'all'} onClick={() => setWho('all')} />
              <Chip label="Waiting for you" n={c?.me ?? 0} on={who === 'me'} onClick={() => setWho('me')} />
              <Chip label={phone ? 'Others' : 'Waiting on others'} n={c?.others ?? 0} on={who === 'others'} onClick={() => setWho('others')} />
              {!phone && (
                <>
                  <span className="ml-3 mr-0.5 text-xs text-slate-500">Waiting:</span>
                  {ageChips}
                </>
              )}
            </div>
            {mineHere.length > 0 && (
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 select-none cursor-pointer">
                <input type="checkbox" checked={allHere} onChange={toggleAll} disabled={busy !== null} className="w-4 h-4 accent-emerald-600" />
                {phone ? 'Select all shown you can decide' : 'Select all on this page you can decide'} ({mineHere.length})
              </label>
            )}
          </div>

          <div ref={scroller} onScroll={onScroll} className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-6 pb-4">
            {error && (
              <div className="text-sm text-rose-700 text-center py-10">
                {error}{' '}
                <button type="button" onClick={() => void refresh()} className="font-semibold underline">Try again</button>
              </div>
            )}
            {!data && !error ? (
              <div className="space-y-2.5" aria-hidden="true">
                {[0, 1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-24 rounded-2xl bg-white/70 animate-pulse" />
                ))}
              </div>
            ) : !rows.length && !error ? (
              <p className="text-sm text-slate-500 text-center py-16">{loading ? 'Loading…' : data?.all_total ? 'No match.' : 'Nothing is waiting.'}</p>
            ) : phone ? (
              <div className="space-y-2.5">
                {rows.map((r) => (
                  <div key={r.id} data-testid="pl-row" className="rounded-2xl bg-white border border-slate-200/70 shadow-sm p-3.5 space-y-2.5 text-xs">
                    <div className="flex items-center gap-2.5">
                      {tick(r)}
                      <UserAvatar userId={r.user_id} name={r.name} className="w-9 h-9 text-xs shrink-0" />
                      <button type="button" onClick={() => setDetailsOf(r.id)} className="min-w-0 flex-1 text-left">
                        <span className="block font-bold text-[13px] text-slate-900 truncate">{r.name}</span>
                        <span className="block text-[11px] text-slate-500">{[personSub(r), r.department].filter(Boolean).join(' · ')}</span>
                      </button>
                    </div>
                    {badges(r)}
                    <div className="grid grid-cols-2 gap-x-3 gap-y-2">
                      {(
                        [
                          ['Leave', [`${r.type_label} · ${nDays(r.days)}`, extra(r)].filter(Boolean).join(' · ')],
                          ['Dates', dateRange(r)],
                          ['Purpose', r.purpose || '—', true],
                          [takenLabel(r), nDays(r.taken_this_year)],
                          ['Reliever', relieverText(r)]
                        ] as [string, string, boolean?][]
                      ).map(([label, value, wide]) => (
                        <div key={label} className={wide ? 'col-span-2' : ''}>
                          <div className="text-[11px] text-slate-400">{label}</div>
                          <div className="font-semibold text-slate-900 break-words">{value}</div>
                        </div>
                      ))}
                    </div>
                    {actions(r)}
                  </div>
                ))}
                {more && <div className="py-3 text-center text-xs text-slate-500">{loading ? 'Loading more…' : <button type="button" onClick={() => void load(rows.length, PAGE, true)} className="font-semibold">Show more</button>}</div>}
              </div>
            ) : (
              <div className="rounded-2xl border border-slate-200/70 bg-white overflow-x-auto">
                <table className="w-full min-w-[980px] text-xs">
                  <thead className="bg-slate-50">
                    <tr className="text-left text-[10.5px] uppercase tracking-wide text-slate-500">
                      <th className="w-10 pl-3.5" />
                      <th className="px-3 py-2.5 font-bold">Employee · stage</th>
                      <th className="px-3 py-2.5 font-bold">Leave & dates</th>
                      <th className="px-3 py-2.5 font-bold">Purpose & this year</th>
                      <th className="px-3 py-2.5 font-bold">Reliever · remarks</th>
                      <th className="px-3.5 py-2.5 font-bold text-right w-[310px]">Remarks & decision</th>
                    </tr>
                  </thead>
                  <tbody className={loading ? 'opacity-60 transition-opacity' : ''}>
                    {rows.map((r) => (
                      <tr key={r.id} data-testid="pl-row" className="border-t border-slate-100 align-top">
                        <td className="pl-3.5 pt-3.5">{tick(r)}</td>
                        <td className="px-3 py-3 min-w-[210px]">
                          <button type="button" onClick={() => setDetailsOf(r.id)} title="Open the full details" className="flex items-start gap-2.5 text-left">
                            <UserAvatar userId={r.user_id} name={r.name} className="w-9 h-9 text-xs shrink-0" />
                            <span className="min-w-0">
                              <span className="block font-bold text-[13px] text-slate-900 hover:underline">{r.name}</span>
                              <span className="block text-[11px] text-slate-500">{personSub(r)}</span>
                              <span className="block text-[11px] text-slate-500">{r.department || 'No department'}</span>
                            </span>
                          </button>
                          <div className="mt-2">{badges(r)}</div>
                        </td>
                        <td className="px-3 py-3 min-w-[170px]">
                          <Fact label="Leave type">{r.type_label}</Fact>
                          <Fact label="Days">{r.days}{extra(r) && ` · ${extra(r)}`}</Fact>
                          <Fact label="From">{formatDate(r.start_date)}</Fact>
                          <Fact label="To">{formatDate(r.end_date)}</Fact>
                        </td>
                        <td className="px-3 py-3 min-w-[200px]">
                          <Fact label="Purpose">{r.purpose || '—'}</Fact>
                          <Fact label="Applied on">{formatDate(r.applied_on)}</Fact>
                          <Fact label={takenLabel(r)}>{nDays(r.taken_this_year)}</Fact>
                        </td>
                        <td className="px-3 py-3 min-w-[150px]">
                          <Fact label="Reliever">{relieverText(r)}</Fact>
                          {r.reliever_remarks && <Fact label="Reliever's note">{r.reliever_remarks}</Fact>}
                          {r.remarks && <Fact label="Remarks">{r.remarks}</Fact>}
                        </td>
                        <td className="px-3.5 py-3">{actions(r)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {!phone && total > 0 && (
              <div className="flex items-center justify-between gap-3 pt-3">
                <span className="text-xs text-slate-600" data-testid="pl-range">
                  {(page - 1) * PAGE + 1}–{Math.min(page * PAGE, total)} of {total}
                </span>
                {lastPage > 1 && (
                  <nav className="flex items-center gap-1.5" aria-label="Pages">
                    <button type="button" className={`${pageBtn} bg-white border-slate-200 text-slate-700`} disabled={page <= 1 || busy !== null} onClick={() => setPage(page - 1)} aria-label="Previous page">
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    {pageNumbers(page, lastPage).map((n, i) =>
                      n === '…' ? (
                        <span key={`gap${i}`} className="px-1 text-xs text-slate-400">…</span>
                      ) : (
                        <button key={n} type="button" disabled={busy !== null} onClick={() => setPage(n)} aria-current={n === page ? 'page' : undefined} className={`${pageBtn} ${n === page ? 'bg-[var(--g-accent,#ff6700)] border-transparent text-white' : 'bg-white border-slate-200 text-slate-700'}`}>
                          {n}
                        </button>
                      )
                    )}
                    <button type="button" className={`${pageBtn} bg-white border-slate-200 text-slate-700`} disabled={page >= lastPage || busy !== null} onClick={() => setPage(page + 1)} aria-label="Next page">
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </nav>
                )}
              </div>
            )}
          </div>

          {message && (
            <p role="status" className={`mx-4 sm:mx-6 py-2 text-xs font-semibold shrink-0 ${message.ok ? 'text-emerald-700' : 'text-rose-700'}`}>
              {message.text}
            </p>
          )}
          {picked.size > 0 && (
            <div className="px-4 sm:px-6 py-3 border-t border-white/60 flex items-center justify-between gap-2 shrink-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <span className="text-xs font-bold text-slate-900 whitespace-nowrap">{picked.size} selected</span>
              <div className="flex items-center gap-2">
                <button type="button" disabled={busy !== null} onClick={() => void decidePicked('rejected')} className="rounded-full px-3.5 sm:px-4 py-2 text-xs font-semibold border border-rose-200 bg-white text-rose-700 hover:bg-rose-50 disabled:opacity-50 whitespace-nowrap">
                  {phone ? 'Reject' : 'Reject selected'}
                </button>
                <button type="button" disabled={busy !== null} onClick={() => void decidePicked('approved')} className="rounded-full px-3.5 sm:px-4 py-2 text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap">
                  {busy === 'bulk' && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Approve selected ({picked.size})
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      {detailsOf !== null && <RequestDetailsPopup token={token} type="leave_application" id={detailsOf} onClose={() => setDetailsOf(null)} />}
    </div>
  );
};

export default PendingLeaveSheet;
