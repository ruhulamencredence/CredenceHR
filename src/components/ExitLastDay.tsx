/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Exit / Offboarding -> the last working day (layer "exit_last_day"; server:
// ExitLastDay.ts). From the day after it an accepted exit makes the person
// Inactive by itself. ChangeLastDay moves the date; ReviewPastLastDay is for
// people already past it who are still Active — HR says who has really left.

import React, { useState } from 'react';
import { Check, X } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { useBackButtonClose } from '../lib/useBackButtonClose';
import { fmtDay, nextDay, personLine, todayDhaka, type ExitRequest } from '../lib/exitSteps';
import { Spinner } from './Spinner';

const field = 'w-full h-11 px-3 text-sm text-slate-800 bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500';
const label = 'block text-xs font-semibold text-slate-600 mb-1';

const Card: React.FC<{ title: string; busy: boolean; onClose: () => void; action: string; disabled?: boolean; onAction: () => void; error: string; children: React.ReactNode }> = ({ title, busy, onClose, action, disabled, onAction, error, children }) => {
  const close = () => !busy && onClose();
  useBackButtonClose(true, close);
  return (
    <div className="liquid-glass-backdrop fixed inset-0 z-[80] flex items-end sm:items-center justify-center p-3 sm:p-4" onClick={close} role="presentation">
      <div className="w-full max-w-md" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}>
        <div className="liquid-glass liquid-glass-in rounded-[32px] max-h-[90vh] flex flex-col overflow-hidden">
          <div className="flex items-center gap-3 px-5 pt-5 pb-3">
            <h2 className="flex-1 text-lg font-bold text-slate-900">{title}</h2>
            <button type="button" onClick={close} className="liquid-glass-chip p-2 rounded-full text-slate-600" aria-label="Close">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="px-5 pb-5 overflow-y-auto flex-1">
            {children}
            {error && (
              <p role="alert" className="mt-3 text-sm font-medium text-rose-700">
                {error}
              </p>
            )}
          </div>
          <div className="px-5 pb-5 flex justify-end gap-2.5">
            <button type="button" onClick={close} disabled={busy} className="liquid-glass-chip rounded-full min-h-[44px] px-5 text-sm font-semibold text-slate-700">
              Back
            </button>
            <button type="button" onClick={onAction} disabled={busy || disabled} className="liquid-glass-button rounded-full min-h-[44px] px-6 text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-60">
              {busy && <Spinner size={14} className="text-white" />} {action}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const send = async (token: string, path: string, method: string, body: any) => {
  const res = await fetch(apiUrl(path), { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error || 'That did not work. Try again.');
  return d;
};

export const ChangeLastDay: React.FC<{ token: string; exit: ExitRequest; onClose: () => void; onSaved: (patch: Partial<ExitRequest>) => void }> = ({ token, exit: r, onClose, onSaved }) => {
  const now = String(r.last_working_day || '').slice(0, 10);
  const [day, setDay] = useState(now);
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const name = r.user_name || 'They';
  const save = async () => {
    if (!day || day === now) return setError('Pick the new last day.');
    if (!why.trim()) return setError('Write why the last day changes.');
    setBusy(true);
    setError('');
    try {
      onSaved(await send(token, `/api/exit-requests/${r.id}/last-day`, 'PUT', { last_working_day: day, reason: why.trim() }));
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };
  const past = !!day && day < todayDhaka();
  return (
    <Card title={now ? 'Change last day' : 'Set last day'} busy={busy} onClose={onClose} action="Save" onAction={() => void save()} error={error}>
      <p className="text-sm text-slate-600">
        <span className="font-semibold text-slate-900">{name}</span> · now {now ? fmtDay(now) : 'not set'}
      </p>
      <label className="block mt-3">
        <span className={label}>New last day</span>
        <input type="date" value={day} onChange={(e) => setDay(e.target.value)} className={field} />
      </label>
      <label className="block mt-3">
        <span className={label}>Why</span>
        <input type="text" value={why} onChange={(e) => (setWhy(e.target.value), setError(''))} maxLength={255} className={field} />
      </label>
      {day && day !== now && (
        <p className="mt-3 text-sm text-slate-600">
          {r.status === 'pending'
            ? 'Nothing changes on their account until you accept the exit.'
            : past
              ? 'That day has passed: they become Inactive now and can’t sign in.'
              : `They stay Active until ${fmtDay(day)} and become Inactive on ${fmtDay(nextDay(day))}.`}
        </p>
      )}
    </Card>
  );
};

export const ReviewPastLastDay: React.FC<{ token: string; people: ExitRequest[]; onClose: () => void; onDone: (ids: number[]) => void }> = ({ token, people, onClose, onDone }) => {
  const [off, setOff] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ids = people.filter((r) => !off.has(r.id)).map((r) => r.id);
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      const d = await send(token, '/api/exit-requests/mark-left', 'POST', { ids });
      onDone(d.done || []);
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <Card title="Past their last day, still Active" busy={busy} onClose={onClose} action={`Make ${ids.length} Inactive`} disabled={!ids.length} onAction={() => void go()} error={error}>
      <p className="text-sm text-slate-600">
        Ticked people become <b>Resigned</b> (or Terminated) and <b>Inactive</b>, and can’t sign in. Untick anyone who is still working, and change their last day.
      </p>
      <ul className="liquid-glass-inset mt-3 rounded-[20px] overflow-hidden divide-y divide-slate-200/60">
        {people.map((r) => {
          const on = !off.has(r.id);
          return (
            <li key={r.id}>
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                onClick={() =>
                  setOff((p) => {
                    const n = new Set(p);
                    if (!n.delete(r.id)) n.add(r.id);
                    return n;
                  })
                }
                className="w-full flex items-center gap-3 px-3.5 py-3 text-left"
              >
                <span className={`w-5 h-5 shrink-0 rounded-md border grid place-items-center ${on ? 'bg-blue-600 border-blue-600 text-white' : 'bg-white border-slate-400'}`}>{on && <Check className="w-3.5 h-3.5" strokeWidth={3} />}</span>
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-semibold text-slate-900 break-words">{r.user_name || `User #${r.user_id}`}</span>
                  <span className="block text-xs text-slate-500">{personLine(r)}</span>
                </span>
                <span className="shrink-0 text-xs font-semibold text-rose-700 text-right">Last day {fmtDay(r.last_working_day, false)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
};
