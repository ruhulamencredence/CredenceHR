/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Changing a Supervisor while requests still wait on the old one: the server
// answers 409 { needs_waiting_choice, items } and this asks who decides them,
// then sends the same save again with the answer (SupervisorChange.ts).
//
//   const r = await fetchAskingWaiting(url, { method: 'PUT', headers }, body);
//   if (r.cancelled) return;          // nothing was saved
//   if (!r.res.ok) throw new Error(r.data.error)

import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { X } from 'lucide-react';

export interface WaitingItem {
  id: number;
  employee_id: number;
  employee: string;
  type: string;
  detail: string;
  applied: string;
  from: string;
  to: string | null;
}
export type WaitingChoice = { mode: 'keep' | 'move' } | { mode: 'each'; move: number[] };

const day = (iso: string) =>
  iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' }) : '';
const only = <T,>(list: T[]): T | undefined => (new Set(list).size === 1 ? list[0] : undefined);

function WaitingCard({ items, saveLabel, onDone }: { items: WaitingItem[]; saveLabel: string; onDone: (c: WaitingChoice | null) => void }) {
  const [mode, setMode] = useState<'keep' | 'move' | 'each'>('keep');
  const [move, setMove] = useState<Set<number>>(new Set());
  useEffect(() => {
    // Capture + stop: Escape closes this card only, not the form behind it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onDone(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onDone]);

  const n = items.length;
  const from = only(items.map((x) => x.from));
  const toAll = only(items.map((x) => x.to));
  const person = only(items.map((x) => x.employee_id)) ? items[0].employee : null;
  const old = from || 'their old supervisors';
  const next = toAll === undefined ? 'their new supervisors' : toAll || 'the next approver';
  const these = n === 1 ? 'this one' : `these ${n}`;
  const noNew = toAll === null;

  const option = (key: typeof mode, title: string, text?: string) => (
    <label
      className={`liquid-glass-inset flex items-start gap-3 rounded-2xl px-4 py-3 cursor-pointer ${mode === key ? 'ring-2 ring-orange-500' : ''}`}
      data-testid={`waiting-${key}`}
    >
      <input type="radio" name="waiting-choice" checked={mode === key} onChange={() => setMode(key)} className="mt-0.5 h-4 w-4 shrink-0 accent-orange-500" />
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-slate-900 break-words">{title}</span>
        {text && <span className="mt-0.5 block text-xs text-slate-600 break-words">{text}</span>}
      </span>
    </label>
  );

  return (
    <div className="liquid-glass-backdrop fixed inset-0 z-[1000] flex items-center justify-center p-4" role="presentation">
      <div className="w-full max-w-lg" role="dialog" aria-modal="true" aria-label="Who decides the waiting requests?" data-testid="waiting-dialog">
        <div className="liquid-glass liquid-glass-in rounded-[32px] p-5 max-h-[calc(100dvh-2rem)] flex flex-col">
          <div className="flex items-start justify-between gap-3">
            <h3 className="text-base font-bold text-slate-900 pt-1.5">Who decides the waiting requests?</h3>
            <button type="button" onClick={() => onDone(null)} aria-label="Close" className="liquid-glass-chip w-9 h-9 rounded-full flex items-center justify-center shrink-0 text-slate-600">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="mt-1 -mx-1 px-1 py-1 overflow-y-auto min-h-0 space-y-2">
            <p className="text-sm text-slate-700 pb-1.5 break-words">
              {n === 1 ? '1 request' : `${n} requests`}
              {person ? (
                <>
                  {' '}of <b>{person}</b>
                </>
              ) : (
                ` of ${new Set(items.map((x) => x.employee_id)).size} employees`
              )}{' '}
              {n === 1 ? 'is' : 'are'} still waiting on <b>{old}</b>.{' '}
              {noNew ? 'No supervisor is set any more.' : toAll ? <>The new supervisor is <b>{toAll}</b>.</> : ''}
            </p>
            {option('keep', `Keep ${n === 1 ? 'it' : 'them'} with ${old}`, `${from || 'They'} decide${from ? 's' : ''} ${these}.${toAll ? ` ${toAll} gets only the new ones.` : ''}`)}
            {option('move', `Move ${n === 1 ? 'it' : 'them'} to ${next}`, noNew ? 'The Head of Department or the next Layer decides; with nobody there, a Superadmin.' : `${toAll || 'They'} decide${toAll ? 's' : ''} ${these} and all new ones. The employee is told.`)}
            {n > 1 && option('each', 'Choose for each one')}
            {mode === 'each' && (
              <ul className="liquid-glass-inset rounded-2xl px-4 divide-y divide-slate-900/10">
                {items.map((x) => {
                  const moved = move.has(x.id);
                  const pick = (m: boolean) =>
                    setMove((s) => {
                      const k = new Set(s);
                      m ? k.add(x.id) : k.delete(x.id);
                      return k;
                    });
                  const chip = (on: boolean) => `max-w-[8.5rem] truncate rounded-full px-3 py-1.5 text-xs font-semibold ${on ? 'bg-orange-500 text-white' : 'text-slate-600'}`;
                  return (
                    <li key={x.id} className="py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2" data-testid="waiting-row">
                      <div className="flex-1 min-w-[10rem]">
                        <p className="text-[13px] font-semibold text-slate-900 break-words">
                          {person ? '' : `${x.employee} · `}
                          {x.type}
                        </p>
                        <p className="text-xs text-slate-600">{[x.detail, x.applied && `applied ${day(x.applied)}`].filter(Boolean).join(' · ')}</p>
                      </div>
                      <div className="flex rounded-full bg-white/70 p-0.5" role="group" aria-label={`${x.type}: who decides`}>
                        <button type="button" aria-pressed={!moved} title={x.from} onClick={() => pick(false)} className={chip(!moved)}>
                          {x.from}
                        </button>
                        <button type="button" aria-pressed={moved} title={x.to || 'Next approver'} onClick={() => pick(true)} className={chip(moved)}>
                          {x.to || 'Next approver'}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <div className="mt-4 flex justify-end gap-2.5">
            <button type="button" onClick={() => onDone(null)} className="liquid-glass-chip rounded-full px-5 py-2.5 text-sm font-semibold text-slate-700">
              Cancel
            </button>
            <button
              type="button"
              data-testid="waiting-save"
              onClick={() => onDone(mode === 'each' ? { mode, move: [...move] } : { mode })}
              className="liquid-glass-button rounded-full px-5 py-2.5 text-sm font-semibold"
            >
              {saveLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// null = cancelled.
export function askWaitingRequests(items: WaitingItem[], saveLabel = 'Change supervisor'): Promise<WaitingChoice | null> {
  return new Promise((resolve) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    let done = false;
    root.render(
      <WaitingCard
        items={items}
        saveLabel={saveLabel}
        onDone={(c) => {
          if (done) return;
          done = true;
          resolve(c);
          setTimeout(() => {
            root.unmount();
            host.remove();
          }, 0);
        }}
      />
    );
  });
}

export async function fetchAskingWaiting(url: string, init: RequestInit, body: Record<string, any> = {}): Promise<{ cancelled: boolean; res: Response; data: any }> {
  let waiting: WaitingChoice | undefined;
  for (;;) {
    const res = await fetch(url, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init.headers as Record<string, string>) },
      body: JSON.stringify(waiting ? { ...body, waiting } : body)
    });
    const data = await res.json().catch(() => ({}));
    if (waiting || res.status !== 409 || !data?.needs_waiting_choice || !data.items?.length) return { cancelled: false, res, data };
    const choice = await askWaitingRequests(data.items);
    if (!choice) return { cancelled: true, res, data };
    waiting = choice;
  }
}
