/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> Users -> App updates (Users layer "app_updates"): which
// Android app each account's phone has, against the newest one on the server.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BellRing, Download, Loader2, Search, Smartphone } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { saveWorkbookCrossPlatform } from '../lib/saveFile';
import { confirmDialog } from '../lib/confirmDialog';
import { MailPopup as Popup, inputCls, primaryBtn, ghostBtn } from './mail/MailPopup';
import { SearchSelect } from './Combobox';
import { useClientPage } from './PagerBar';

type Status = 'old' | 'updated' | 'unknown' | 'none';
interface Person {
  user_id: number;
  name: string;
  employee_id: string | null;
  designation: string | null;
  department: string | null;
  status: Status;
  required?: boolean;
  device: string | null;
  // When the app on the phone was built, and when it last told us.
  built_at: string | null;
  seen_at: string | null;
  version?: string | null;
  // The day (Dhaka) of the last reminder: once a day each.
  reminded_on?: string | null;
}
interface Data {
  // Is there an APK on the server to compare with?
  has_apk: boolean;
  latest_built_at: string | null;
  today: string;
  people: Person[];
}
// One list of everybody; these narrow it.
const STATUS: Record<Status, { label: string; badge: string }> = {
  updated: { label: 'Updated', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  old: { label: 'Not updated', badge: 'bg-amber-50 text-amber-800 border-amber-200' },
  unknown: { label: 'Not known yet', badge: 'bg-slate-100 text-slate-600 border-slate-300' },
  none: { label: 'No app', badge: 'bg-white text-slate-500 border-slate-200' }
};
const FILTERS: Status[] = ['updated', 'old', 'unknown', 'none'];
const canRemind = (p: Person) => p.status === 'old' || p.status === 'unknown';
const byId = (a: Person, b: Person) => String(a.employee_id || '~').localeCompare(String(b.employee_id || '~'), undefined, { numeric: true });
const day = (v: string | null | undefined) => (v ? new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');

const full = (v: string | null | undefined) => (v ? new Date(v).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '');

export const AppUpdatesPopup: React.FC<{ token: string; onClose: () => void }> = ({ token, onClose }) => {
  const [data, setData] = useState<Data | null>(null);
  const [view, setView] = useState<Status | 'all'>('all');
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('');
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const headers = useMemo(() => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }), [token]);

  const load = useCallback(async () => {
    try {
      const r = await fetch(apiUrl('/api/users/app-updates'), { headers });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Could not load');
      setData(j);
      setPicked(new Set());
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }, [headers]);
  useEffect(() => {
    void load();
  }, [load]);

  const people = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (data?.people || []).filter(
      (p) => (!dept || (p.department || '') === dept) && (!t || [p.name, p.employee_id, p.designation, p.department, p.device].some((v) => String(v || '').toLowerCase().includes(t)))
    );
  }, [data, q, dept]);
  const depts = useMemo(() => [...new Set((data?.people || []).map((p) => p.department || '').filter(Boolean))].sort(), [data]);
  const found = useMemo(() => people.filter((p) => view === 'all' || p.status === view).sort(byId), [people, view]);
  const pickable = found.filter(canRemind);
  const { rows, bar } = useClientPage(found, `${view}|${q}|${dept}`);
  const allOn = pickable.length > 0 && pickable.every((p) => picked.has(p.user_id));
  const flip = (id: number) =>
    setPicked((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  const flipAll = () =>
    setPicked((s) => {
      const n = new Set(s);
      pickable.forEach((p) => (allOn ? n.delete(p.user_id) : n.add(p.user_id)));
      return n;
    });

  const remind = async () => {
    const n = picked.size;
    if (!(await confirmDialog(`Send an "Update the app" notification to ${n} ${n === 1 ? 'person' : 'people'}?`))) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(apiUrl('/api/users/app-updates/remind'), { method: 'POST', headers, body: JSON.stringify({ user_ids: [...picked] }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Could not send');
      setMsg({ ok: true, text: [`Reminder sent to ${j.sent} ${j.sent === 1 ? 'person' : 'people'}.`, j.already ? `${j.already} already reminded today.` : ''].filter(Boolean).join(' ') });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  // The list as it is on screen now (filters included), every page of it.
  const excel = async () => {
    try {
      const XLSX = await import('xlsx');
      const ws = XLSX.utils.aoa_to_sheet([
        ['Employee ID', 'Name', 'Designation', 'Department', 'Status', 'App built on', 'App version', 'Phone', 'Last opened', 'Last reminded'],
        ...found.map((p) => [p.employee_id || '', p.name, p.designation || '', p.department || '', STATUS[p.status].label, full(p.built_at), p.version || '', p.device || '', full(p.seen_at) || 'Never', full(p.reminded_on)])
      ]);
      ws['!cols'] = [14, 28, 26, 24, 14, 14, 12, 22, 14, 14].map((wch) => ({ wch }));
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'App updates');
      await saveWorkbookCrossPlatform(wb, `App_updates_${data?.today || ''}.xlsx`);
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message || 'Could not make the Excel file.' });
    }
  };

  return (
    <Popup
      title="App updates"
      icon={<Smartphone className="w-4 h-4" />}
      size="full"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={`${ghostBtn} inline-flex items-center gap-1.5 mr-auto`} disabled={!found.length} onClick={() => void excel()}>
            <Download className="w-4 h-4" /> Excel
          </button>
          <button type="button" className={ghostBtn} onClick={onClose}>
            Close
          </button>
          <button type="button" className={primaryBtn} onClick={() => void remind()} disabled={busy || !picked.size || !data?.has_apk}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <BellRing className="w-4 h-4" />} {picked.size ? `Remind ${picked.size}` : 'Remind'}
          </button>
        </>
      }
    >
      <div className="space-y-3 text-left">
        {data?.latest_built_at && <p className="text-xs text-slate-600">Newest app: <b>{day(data.latest_built_at)}</b></p>}
        {data && !data.has_apk && <div className="text-xs px-3 py-2 rounded-xl bg-amber-50 text-amber-800">There is no app on the server to compare with. Put CredenceHR.apk in the server's downloads folder.</div>}
        {msg && <div className={`text-xs px-3 py-2 rounded-xl ${msg.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-700'}`}>{msg.text}</div>}
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_16rem] gap-2">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input className={`${inputCls} !pl-9`} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Employee ID, name or phone model" />
          </div>
          <SearchSelect aria-label="Department" value={dept} onChange={(e) => setDept(e.target.value)} className={inputCls}>
            <option value="">All departments</option>
            {depts.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </SearchSelect>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={view === k}
              onClick={() => setView(view === k ? 'all' : k)}
              className={`text-xs font-semibold px-3 py-1.5 rounded-full border ${view === k ? 'bg-slate-800 text-white border-slate-800' : 'bg-white/80 text-slate-700 border-slate-200'}`}
            >
              {STATUS[k].label} <span className={view === k ? 'text-white/80' : 'text-slate-500'}>{people.filter((p) => p.status === k).length.toLocaleString()}</span>
            </button>
          ))}
        </div>
        {!data ? (
          <div className="py-8 flex justify-center">{!msg && <Loader2 className="w-5 h-5 animate-spin text-slate-400" />}</div>
        ) : !found.length ? (
          <div className="py-8 text-center text-sm text-slate-500">No one matches.</div>
        ) : (
          /* On a wide screen every fact has its own column, so more people fit; narrower, they share cells. */
          <div className="liquid-glass-inset rounded-[22px] overflow-clip">
            <table className="w-full text-left text-sm text-slate-700">
              <thead className="text-xs text-slate-600 sticky top-0 z-10 bg-slate-100/95 shadow-[0_1px_0_rgba(148,163,184,.35)]">
                <tr>
                  <th className="pl-4 pr-1 py-2.5 w-9">
                    <input type="checkbox" aria-label="Select everyone not updated in this list" checked={allOn} disabled={!pickable.length} onChange={flipAll} className="w-4 h-4 align-middle" />
                  </th>
                  <th className="px-2 py-2.5 font-semibold"><span className="lg:hidden">Employee</span><span className="hidden lg:inline">Employee ID</span></th>
                  <th className="px-2 py-2.5 font-semibold hidden lg:table-cell">Name</th>
                  <th className="px-2 pr-4 sm:pr-2 py-2.5 font-semibold">Status</th>
                  <th className="px-2 py-2.5 font-semibold hidden sm:table-cell">Department</th>
                  <th className="px-2 py-2.5 font-semibold hidden lg:table-cell">Designation</th>
                  <th className="px-2 py-2.5 font-semibold hidden sm:table-cell">App on the phone</th>
                  <th className="px-2 py-2.5 font-semibold hidden lg:table-cell">Phone</th>
                  <th className="px-2 pr-4 py-2.5 font-semibold hidden sm:table-cell">Last opened</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/60">
                {rows.map((p) => {
                  const app = p.built_at ? `App of ${day(p.built_at)}` : p.version ? `Version ${p.version}` : '';
                  return (
                    <tr key={p.user_id} className="align-top">
                      <td className="pl-4 pr-1 py-2.5">
                        <input type="checkbox" aria-label={`Select ${p.name}`} checked={picked.has(p.user_id)} disabled={!canRemind(p)} onChange={() => flip(p.user_id)} className={`w-4 h-4 align-middle ${canRemind(p) ? '' : 'invisible'}`} />
                      </td>
                      <td className="px-2 py-2.5">
                        <span className="block font-semibold text-slate-900 break-words">{p.employee_id || '—'}</span>
                        <span className="block text-slate-700 lg:hidden">{p.name}</span>
                        <span className="block text-xs text-slate-500 sm:hidden">{p.department}</span>
                      </td>
                      <td className="px-2 py-2.5 hidden lg:table-cell">{p.name}</td>
                      <td className="px-2 pr-4 sm:pr-2 py-2.5">
                        <span className={`inline-block whitespace-nowrap text-xs font-semibold px-2.5 py-0.5 rounded-full border ${p.required ? 'bg-rose-50 text-rose-700 border-rose-200' : STATUS[p.status].badge}`}>{STATUS[p.status].label}</span>
                        {p.reminded_on && canRemind(p) && <span className="block text-xs text-sky-700 mt-0.5">Reminded {day(p.reminded_on)}</span>}
                        <span className="block text-xs text-slate-500 mt-0.5 sm:hidden">{[app, p.seen_at && `opened ${day(p.seen_at)}`].filter(Boolean).join(', ')}</span>
                      </td>
                      <td className="px-2 py-2.5 hidden sm:table-cell">
                        <span className="block">{p.department || '—'}</span>
                        <span className="block text-xs text-slate-500 lg:hidden">{p.designation}</span>
                      </td>
                      <td className="px-2 py-2.5 hidden lg:table-cell">{p.designation || '—'}</td>
                      <td className="px-2 py-2.5 hidden sm:table-cell">
                        <span className="block">{app || '—'}</span>
                        <span className="block text-xs text-slate-500 lg:hidden">{p.device}</span>
                      </td>
                      <td className="px-2 py-2.5 hidden lg:table-cell">{p.device || '—'}</td>
                      <td className="px-2 pr-4 py-2.5 whitespace-nowrap hidden sm:table-cell">{day(p.seen_at) || 'Never'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {bar}
      </div>
    </Popup>
  );
};
