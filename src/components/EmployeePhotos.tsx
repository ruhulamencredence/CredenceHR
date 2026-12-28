/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Employees -> "Photos" (layer "emp_photos"; EmployeePhotos.ts): how many
// active employees have no profile photo and who they are — nobody added one,
// one waits for the Superadmin, or no login to add it with — by department,
// with Excel, and a reminder to those who can add it ("emp_photo_remind").

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { Bell, FileSpreadsheet, X } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { saveWorkbookCrossPlatform } from '../lib/saveFile';
import { useBackButtonClose } from '../lib/useBackButtonClose';
import { SearchSelect } from './Combobox';
import { LoadingBlock } from './LoadingBlock';
import { Spinner } from './Spinner';

type State = 'none' | 'waiting' | 'login';
export interface PhotoPerson {
  id: number;
  user_id: number | null;
  employee_id: string;
  name: string;
  designation: string;
  department: string;
  email: string | null;
  state: State;
  blocked: boolean;
  reminded_on: string | null;
}
interface Data {
  total: number;
  with_photo: number;
  today: string;
  departments: Record<string, { total: number; none: number }>;
  people: PhotoPerson[];
}

const LABEL: Record<State, string> = { none: 'No photo', waiting: 'Waiting for approval', login: 'No login' };
const COLOR: Record<'ok' | State, string> = { ok: 'bg-emerald-700', waiting: 'bg-amber-500', none: 'bg-blue-600', login: 'bg-slate-400' };
const PAGE = 100;
const NO_DEPT = '__none__';
const deptName = (d: string) => d || 'No department';
const day = (s: string) => new Date(`${s}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const people = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'person' : 'people'}`;
const initials = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase();

const card = 'bg-white border border-slate-200 rounded-2xl shadow-sm';
const btn = 'inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl text-sm font-semibold transition-colors disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap';
const btnMain = `${btn} bg-blue-600 hover:bg-blue-700 text-white`;
const btnSoft = `${btn} bg-blue-50 hover:bg-blue-100 text-blue-700`;
const btnLine = `${btn} bg-white border border-slate-300 text-slate-600 hover:bg-slate-50`;
const field = 'w-full h-11 px-3.5 text-sm text-slate-700 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500';

const RemindPopup: React.FC<{ who: PhotoPerson[]; today: string; busy: boolean; error: string; onClose: () => void; onSend: () => void }> = ({ who, today, busy, error, onClose, onSend }) => {
  useBackButtonClose(true, onClose);
  const already = who.filter((p) => p.reminded_on === today).length;
  const title = who.length === 1 ? `Remind ${who[0].name}` : `Remind ${people(who.length)}`;
  return (
    <div className="liquid-glass-backdrop fixed inset-0 z-[80] flex items-end sm:items-center justify-center p-3 sm:p-4" onClick={onClose} role="presentation">
      <div className="w-full max-w-md" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}>
        <div className="liquid-glass liquid-glass-in rounded-[32px] p-5">
          <div className="flex items-center gap-3 mb-3">
            <h2 className="flex-1 text-lg font-bold text-slate-900 break-words min-w-0">{title}</h2>
            <button type="button" onClick={onClose} className="liquid-glass-chip p-2 rounded-full text-slate-600" aria-label="Close">
              <X className="w-4 h-4" />
            </button>
          </div>
          <p className="text-sm text-slate-700">They get this in the app and on their phone. Tapping it opens their own Profile, where the photo is added.</p>
          <div className="liquid-glass-inset rounded-2xl mt-3 px-4 py-3 text-sm text-slate-700">
            <p className="font-semibold text-slate-800">Add your profile photo</p>
            <p>Your profile has no photo yet. Tap here to add one.</p>
          </div>
          {already > 0 && <p className="mt-3 text-sm text-slate-600">{already === who.length ? 'Already reminded today. They can be reminded again tomorrow.' : `${people(already)} here already reminded today will be left out.`}</p>}
          {error && <p role="alert" className="mt-3 text-sm font-medium text-rose-700">{error}</p>}
          <div className="mt-5 flex justify-end gap-2.5">
            <button type="button" onClick={onClose} disabled={busy} className="liquid-glass-chip rounded-full min-h-[44px] px-5 text-sm font-semibold text-slate-700">
              Back
            </button>
            <button type="button" onClick={onSend} disabled={busy || already === who.length} className="liquid-glass-button rounded-full min-h-[44px] px-6 text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-60">
              {busy && <Spinner size={14} className="text-white" />} Send
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export const EmployeePhotos: React.FC<{
  token: string;
  canRemind: boolean;
  isSuperAdmin: boolean;
  onCreateLogin: (p: PhotoPerson) => void;
  onMessage: (m: { type: 'success' | 'error'; text: string }) => void;
  // Changes after a login is created: load again.
  refreshKey: number;
}> = ({ token, canRemind, isSuperAdmin, onCreateLogin, onMessage, refreshKey }) => {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [state, setState] = useState<State>('none');
  const [dept, setDept] = useState('');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [limit, setLimit] = useState(PAGE);
  const [reminding, setReminding] = useState<PhotoPerson[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [sendError, setSendError] = useState('');

  const load = useCallback(async () => {
    try {
      const r = await fetch(apiUrl('/api/employees/photos'), { headers: { Authorization: `Bearer ${token}` } });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Could not load the list.');
      setData(d);
      setError('');
    } catch (e: any) {
      setError(e.message);
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load, refreshKey]);
  // A photo approved or refused in the Photo approvals popup moves people here.
  useEffect(() => {
    const again = () => void load();
    window.addEventListener('credence:photo-requests-count', again);
    return () => window.removeEventListener('credence:photo-requests-count', again);
  }, [load]);

  const inDept = useMemo(() => (data?.people || []).filter((p) => !dept || (p.department || NO_DEPT) === dept), [data, dept]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return inDept.filter((p) => p.state === state && (!t || `${p.name} ${p.employee_id} ${p.designation} ${p.department}`.toLowerCase().includes(t)));
  }, [inDept, state, q]);
  const filter = (fn: () => void) => {
    fn();
    setPicked(new Set());
    setLimit(PAGE);
  };

  if (error)
    return (
      <div role="alert" className={`${card} px-4 py-3.5 text-sm text-rose-700`}>
        {error}{' '}
        <button type="button" onClick={() => void load()} className="font-semibold underline">
          Try again
        </button>
      </div>
    );
  if (!data)
    return (
      <div className={card}>
        <LoadingBlock />
      </div>
    );

  const count = (s: State, list = data.people) => list.filter((p) => p.state === s).length;
  const parts: ['ok' | State, string, number][] = [
    ['ok', 'Has a photo', data.with_photo],
    ['waiting', LABEL.waiting, count('waiting')],
    ['none', LABEL.none, count('none')],
    ['login', LABEL.login, count('login')]
  ];
  const depts = Object.entries(data.departments).sort((a, b) => b[1].none - a[1].none || deptName(a[0]).localeCompare(deptName(b[0])));
  const chosen = shown.filter((p) => picked.has(p.id));
  const targets = chosen.length ? chosen : shown;
  const allPicked = shown.length > 0 && chosen.length === shown.length;

  const send = async () => {
    if (!reminding) return;
    setBusy(true);
    setSendError('');
    try {
      const r = await fetch(apiUrl('/api/employees/photos/remind'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: reminding.map((p) => p.id) })
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Could not send the reminder.');
      onMessage({ type: 'success', text: `Reminder sent to ${people(d.sent)}.${d.already ? ` ${people(d.already)} already reminded today, left out.` : ''}` });
      setReminding(null);
      setPicked(new Set());
      await load();
    } catch (e: any) {
      setSendError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const excel = async () => {
    try {
      const wb = XLSX.utils.book_new();
      const list = XLSX.utils.aoa_to_sheet([
        ['Employee ID', 'Name', 'Designation', 'Department', 'State', 'Last reminded'],
        ...[...inDept]
          .sort((a, b) => deptName(a.department).localeCompare(deptName(b.department)) || a.name.localeCompare(b.name))
          .map((p) => [p.employee_id, p.name, p.designation, p.department, p.blocked && p.state === 'login' ? 'Login blocked' : LABEL[p.state], p.reminded_on || ''])
      ]);
      list['!cols'] = [14, 30, 26, 24, 22, 14].map((wch) => ({ wch }));
      XLSX.utils.book_append_sheet(wb, list, 'No photo');
      const by = XLSX.utils.aoa_to_sheet([['Department', 'Employees', 'No photo'], ...depts.map(([d, c]) => [deptName(d), c.total, c.none])]);
      by['!cols'] = [30, 12, 12].map((wch) => ({ wch }));
      XLSX.utils.book_append_sheet(wb, by, 'By department');
      await saveWorkbookCrossPlatform(wb, `Employees_without_photo_${data.today}.xlsx`);
    } catch (e: any) {
      onMessage({ type: 'error', text: e.message || 'Could not make the Excel file.' });
    }
  };

  return (
    <div className="space-y-4" data-testid="employee-photos">
      <section className={`${card} px-5 py-4`}>
        <div className="flex items-start gap-3">
          <div className="flex-1 min-w-0">
            <p className="text-lg font-semibold leading-snug text-slate-800">
              <span className="text-3xl font-bold tracking-tight">{count('none').toLocaleString()}</span> of {data.total.toLocaleString()} still need to add a photo
            </p>
            <p className="text-sm text-slate-500">{data.with_photo.toLocaleString()} have one. Active employees only.</p>
          </div>
          <button type="button" onClick={() => void excel()} className={btnLine} title="Everyone here without a photo, with the department filter">
            <FileSpreadsheet className="w-[18px] h-[18px]" /> Excel
          </button>
        </div>
        <div className="flex gap-[3px] h-3 mt-4 mb-3" aria-hidden="true">
          {parts.map(([k, , n]) => (n ? <span key={k} className={`${COLOR[k]} rounded min-w-[6px]`} style={{ flex: n }} /> : null))}
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-sm text-slate-600">
          {parts.map(([k, label, n]) => (
            <span key={k}>
              <span className={`${COLOR[k]} inline-block w-2.5 h-2.5 rounded-[3px] mr-1.5`} aria-hidden="true" />
              {label} <span className="font-semibold text-slate-800">{n.toLocaleString()}</span>
            </span>
          ))}
        </div>
      </section>

      <div className="flex flex-wrap items-start gap-4">
        <div className="flex-[999_1_330px] min-w-0 space-y-3">
          <div className="flex md:flex-wrap gap-2 overflow-x-auto md:overflow-visible -mx-4 px-4 md:mx-0 md:px-0 py-0.5 [scrollbar-width:none]">
            {(['none', 'waiting', 'login'] as State[]).map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={state === s}
                onClick={() => filter(() => setState(s))}
                className={`h-11 px-4 shrink-0 rounded-full border text-sm font-semibold whitespace-nowrap transition-colors ${state === s ? 'bg-slate-800 border-slate-800 text-white' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`}
              >
                {LABEL[s]} <span className="ml-1 opacity-75">{count(s, inDept).toLocaleString()}</span>
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <input type="search" value={q} onChange={(e) => filter(() => setQ(e.target.value))} placeholder="Name, ID or designation" aria-label="Search" className={`${field} flex-1 min-w-0`} />
            <div className="flex-1 min-w-0">
              <SearchSelect value={dept} onChange={(e) => filter(() => setDept(e.target.value))} aria-label="Department" className={field}>
                <option value="">All departments</option>
                {Object.keys(data.departments)
                  .sort((a, b) => (a ? 0 : 1) - (b ? 0 : 1) || a.localeCompare(b))
                  .map((d) => (
                    <option key={d || NO_DEPT} value={d || NO_DEPT}>
                      {deptName(d)}
                    </option>
                  ))}
              </SearchSelect>
            </div>
          </div>

          <div className={`${card} overflow-hidden`}>
            {canRemind && state === 'none' && shown.length > 0 && (
              <div className="flex items-center gap-3 px-4 py-2.5 border-b border-slate-100 bg-slate-50/70">
                <label className="flex-1 min-h-[44px] flex items-center gap-2.5 text-sm font-semibold text-slate-600 cursor-pointer">
                  <input type="checkbox" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(shown.map((p) => p.id)))} className="w-[18px] h-[18px] accent-blue-600" />
                  {chosen.length ? `${chosen.length.toLocaleString()} selected` : 'Select all'}
                </label>
                <button type="button" onClick={() => setReminding(targets)} className={btnMain}>
                  <Bell className="w-[18px] h-[18px]" /> {chosen.length ? `Remind ${chosen.length.toLocaleString()}` : `Remind all ${shown.length.toLocaleString()}`}
                </button>
              </div>
            )}
            <ul className="divide-y divide-slate-100">
              {shown.slice(0, limit).map((p) => (
                <li key={p.id} className="flex items-center gap-3 px-4 py-2.5">
                  {canRemind && state === 'none' && (
                    <label className="min-h-[44px] flex items-center cursor-pointer">
                      <input
                        type="checkbox"
                        aria-label={`Select ${p.name}`}
                        checked={picked.has(p.id)}
                        onChange={() =>
                          setPicked((s) => {
                            const n = new Set(s);
                            if (!n.delete(p.id)) n.add(p.id);
                            return n;
                          })
                        }
                        className="w-[18px] h-[18px] accent-blue-600"
                      />
                    </label>
                  )}
                  <span className="w-10 h-10 shrink-0 rounded-full bg-slate-200 text-slate-600 text-sm font-bold grid place-items-center" aria-hidden="true">
                    {initials(p.name)}
                  </span>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-slate-800 break-words">{p.name}</p>
                    <p className="text-sm text-slate-500">{[p.employee_id, p.designation, p.department].filter(Boolean).join(' · ')}</p>
                    {p.state === 'none' && p.reminded_on && <p className="text-sm text-emerald-700">Reminded {p.reminded_on === data.today ? 'today' : day(p.reminded_on)}</p>}
                  </div>
                  {p.state === 'none' ? (
                    canRemind && (
                      <button type="button" onClick={() => setReminding([p])} disabled={p.reminded_on === data.today} className={btnSoft} aria-label={`Remind ${p.name}`}>
                        Remind
                      </button>
                    )
                  ) : p.state === 'waiting' ? (
                    isSuperAdmin ? (
                      <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('credence:photo-approvals-popup'))} className={btnLine} aria-label={`See the photo of ${p.name}`}>
                        See photo
                      </button>
                    ) : (
                      <span className="text-sm text-slate-500 text-right">With the Superadmin</span>
                    )
                  ) : p.blocked ? (
                    <span className="text-sm text-slate-500 text-right">Login blocked</span>
                  ) : (
                    <button type="button" onClick={() => onCreateLogin(p)} className={btnLine} aria-label={`Create a login for ${p.name}`}>
                      Create login
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {!shown.length && <p className="px-4 py-10 text-center text-sm text-slate-500">{q || dept ? 'Nobody here with these filters.' : state === 'none' ? 'Everyone who can add a photo has done so.' : 'Nobody here.'}</p>}
            {shown.length > limit && (
              <button type="button" onClick={() => setLimit((l) => l + PAGE)} className="w-full min-h-[48px] border-t border-slate-100 text-sm font-semibold text-blue-700 hover:bg-slate-50">
                Show more ({(shown.length - limit).toLocaleString()} left)
              </button>
            )}
          </div>
        </div>

        <aside className={`${card} flex-[1_1_270px] min-w-0 px-2.5 pt-4 pb-2.5`}>
          <h2 className="px-2.5 mb-1.5 text-sm font-semibold text-slate-800">By department</h2>
          {depts.map(([d, c]) => {
            const key = d || NO_DEPT;
            return (
              <button key={key} type="button" aria-pressed={dept === key} onClick={() => filter(() => setDept(dept === key ? '' : key))} className={`block w-full px-2.5 py-2 rounded-xl text-left text-sm ${dept === key ? 'bg-blue-50' : 'hover:bg-slate-50'}`}>
                <span className="flex justify-between gap-3">
                  <span className="font-semibold text-slate-800 min-w-0 break-words">{deptName(d)}</span>
                  <span className="text-slate-500 whitespace-nowrap">{c.none ? `${c.none} of ${c.total}` : 'None missing'}</span>
                </span>
                <span className="block h-1.5 mt-1.5 rounded-full bg-slate-200 overflow-hidden" aria-hidden="true">
                  <span className="block h-full bg-blue-600" style={{ width: `${(c.none / c.total) * 100}%` }} />
                </span>
              </button>
            );
          })}
        </aside>
      </div>

      {reminding && (
        <RemindPopup
          who={reminding}
          today={data.today}
          busy={busy}
          error={sendError}
          onClose={() => {
            setReminding(null);
            setSendError('');
          }}
          onSend={() => void send()}
        />
      )}
    </div>
  );
};
