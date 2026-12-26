/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// SIM & Mobile Bill -> SIMs -> "Match with Employees" (SimContactLink.ts):
// the SIM list against each employee's Contact No. What has one clear answer
// is done together; where the two say different things HR picks, row by row.

import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, Search, X } from 'lucide-react';
import { mbApi, OperatorBadge, tk } from './MobileBillParts';
import { confirmDialog } from '../lib/confirmDialog';
import { useBackButtonClose } from '../lib/useBackButtonClose';

type Kind = 'give' | 'fill' | 'new' | 'differ' | 'other' | 'shared' | 'no_limit' | 'invalid' | 'already';
type Row = {
  employee_id: number;
  employee_code: string | null;
  name: string;
  department: string | null;
  phone_number: string | null;
  duty_location: string | null;
  operator: string | null;
  limit_amount: number | null;
  their_sims: string[];
  status: Kind;
  note: string;
};
const LABEL: Record<Kind, string> = {
  give: 'In stock — give to them',
  fill: 'Contact No. is empty',
  new: 'Not in the SIM list',
  differ: 'Two different numbers',
  other: 'With someone else',
  shared: 'Same number on two people',
  no_limit: 'No limit set',
  invalid: 'Not a mobile number',
  already: 'Match'
};
const KINDS = Object.keys(LABEL) as Kind[];
const BULK: Partial<Record<Kind, { button: (n: number) => string; ask: (n: number) => string }>> = {
  give: { button: (n) => `Give ${n} SIM${n === 1 ? '' : 's'}`, ask: (n) => `Give ${n} SIM${n === 1 ? '' : 's'} from stock to the employees whose Contact No. they are?` },
  fill: { button: (n) => `Fill ${n} Contact No.`, ask: (n) => `Write their SIM number as Contact No. for ${n} employee${n === 1 ? '' : 's'}?` },
  new: { button: (n) => `Add ${n} SIM${n === 1 ? '' : 's'}`, ask: (n) => `Add ${n} SIM${n === 1 ? '' : 's'} from the employees' Contact No., each given to that employee with their type's limit?` }
};
// How many need attention, for the button on the SIMs tab.
export const matchTodo = (s: Record<string, number>) => KINDS.filter((k) => k !== 'already').reduce((n, k) => n + (s[k] || 0), 0);

export const SimMatchSheet: React.FC<{ token: string; onClose: () => void; onChanged: () => void }> = ({ token, onClose, onChanged }) => {
  const [data, setData] = useState<{ summary: Record<string, number>; rows: Row[] } | null>(null);
  const [show, setShow] = useState<Kind | null>(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  useBackButtonClose(true, () => !busy && onClose());
  const load = useCallback(
    () =>
      mbApi<{ summary: Record<string, number>; rows: Row[] }>(token, '/api/mobile-bill/match').then((d) => {
        setData(d);
        // Stay on the tab being worked on; the first time, the first one with something in it.
        setShow((cur) => cur ?? KINDS.find((k) => d.summary[k] > 0) ?? 'already');
      }),
    [token]
  );
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [load]);
  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setError('');
    setNote('');
    try {
      const text = await work();
      await load();
      setNote(text);
      onChanged();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const kind = show || 'give';
  const n = data?.summary[kind] || 0;
  const bulk = BULK[kind];
  const doBulk = async () => {
    if (!bulk || !n || !(await confirmDialog(bulk.ask(n), { confirmLabel: bulk.button(n), tone: 'default' }))) return;
    await run(async () => {
      const r = await mbApi<{ done: number }>(token, '/api/mobile-bill/match', 'POST', { statuses: [kind] });
      return `${r.done} done.`;
    });
  };
  const resolve = async (r: Row, action: 'use_sim' | 'use_contact' | 'replace') => {
    const mine = r.their_sims[0];
    const ask =
      action === 'use_sim'
        ? mine
          ? `Change ${r.name}'s Contact No. from ${r.phone_number} to ${mine}?`
          : `Clear ${r.name}'s Contact No. (${r.phone_number})?`
        : action === 'replace'
          ? `Give ${r.name} the SIM ${r.phone_number}, and take ${r.their_sims.join(', ')} back to stock?`
          : r.status === 'other'
          ? `Move the SIM ${r.phone_number} to ${r.name}? ${r.note}.`
          : `Give ${r.name} the SIM ${r.phone_number} too? They keep ${r.their_sims.join(', ')}.`;
    if (!(await confirmDialog(ask, { confirmLabel: 'Yes, do it', tone: 'default' }))) return;
    await run(async () => {
      await mbApi(token, `/api/mobile-bill/match/${r.employee_id}`, 'POST', { action });
      return `${r.name} — done.`;
    });
  };
  const s = q.trim().toLowerCase();
  const rows = (data?.rows || []).filter((r) => r.status === kind && (!s || [r.name, r.employee_code, r.department, r.phone_number, ...r.their_sims].some((v) => String(v || '').toLowerCase().includes(s))));
  const choose = kind === 'differ' || kind === 'other';
  const act = 'liquid-glass-chip rounded-full px-3 py-1.5 text-[11px] font-semibold text-slate-700 whitespace-nowrap disabled:opacity-50';
  return (
    <div className="fixed inset-0 z-[90]" role="dialog" aria-modal="true" aria-label="Match SIMs with Employees">
      <div className="absolute inset-0 liquid-glass-backdrop" onClick={() => !busy && onClose()} />
      <div className="absolute inset-0 sm:inset-4 lg:inset-6 flex pointer-events-none">
        <div className="liquid-glass liquid-glass-in rounded-none sm:rounded-[32px] w-full h-full flex flex-col overflow-hidden pointer-events-auto">
          <div className="flex items-start gap-3 px-4 sm:px-6 pt-[max(1rem,env(safe-area-inset-top))] sm:pt-5 pb-3 shrink-0">
            <div className="min-w-0 flex-1">
              <h3 className="text-base font-bold text-slate-900">Match SIMs with Employees</h3>
              <p className="text-xs text-slate-500 mt-0.5">The SIM list compared with each active employee’s Contact No. From now on a change on either side updates the other; here you put right what was already different.</p>
            </div>
            <button type="button" onClick={onClose} disabled={busy} className="liquid-glass-chip w-9 h-9 shrink-0 rounded-full flex items-center justify-center text-slate-600" aria-label="Close">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="px-4 sm:px-6 pb-3 flex flex-wrap gap-1.5 shrink-0">
            {KINDS.filter((k) => !data || data.summary[k] > 0 || k === kind || k === 'already').map((k) => (
              <button key={k} type="button" onClick={() => setShow(k)} className={`px-3 py-1.5 rounded-full text-xs font-semibold ${kind === k ? 'bg-slate-900 text-white' : 'liquid-glass-chip text-slate-700'}`}>
                {LABEL[k]} · {data ? data.summary[k] : '…'}
              </button>
            ))}
          </div>
          <div className="px-4 sm:px-6 pb-3 shrink-0">
            <div className="relative max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, ID, number…" className="liquid-glass-inset w-full rounded-xl pl-9 pr-3 py-2 text-sm" />
            </div>
          </div>
          {error && <p className="mx-4 sm:mx-6 mb-2 text-xs font-semibold text-rose-700">{error}</p>}
          {note && <p className="mx-4 sm:mx-6 mb-2 text-xs font-semibold text-emerald-700">{note}</p>}
          <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-6 pb-4">
            {!data ? (
              !error && (
                <div className="flex justify-center py-16">
                  <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
                </div>
              )
            ) : rows.length === 0 ? (
              <p className="text-sm text-slate-500 text-center py-16">Nobody here.</p>
            ) : (
              <div className="liquid-glass-inset rounded-2xl overflow-x-auto">
                <table className="w-full text-xs" data-phone-card>
                  <thead className="bg-white/80">
                    <tr className="text-left text-slate-500">
                      <th className="px-3 py-2 font-semibold">Employee</th>
                      <th className="px-3 py-2 font-semibold">Contact No.</th>
                      <th className="px-3 py-2 font-semibold">Their SIM in the SIM list</th>
                      <th className="px-3 py-2 font-semibold text-right">Limit</th>
                      <th className="px-3 py-2 font-semibold">{choose ? 'Which one is right?' : 'What it means'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.employee_id} className="border-t border-slate-200/60">
                        <td className="px-3 py-2">
                          <span className="block font-semibold text-slate-800">{r.name}</span>
                          <span className="block text-[11px] text-slate-500">{[r.employee_code, r.department].filter(Boolean).join(' · ')}</span>
                        </td>
                        <td data-label="Contact No." className="px-3 py-2 text-slate-700 whitespace-nowrap">
                          {r.phone_number || '—'} {r.operator && <OperatorBadge op={r.operator} />}
                        </td>
                        <td data-label="Their SIM" className="px-3 py-2 text-slate-700">{r.their_sims.join(', ') || '—'}</td>
                        <td data-label="Limit" className="px-3 py-2 text-right text-slate-700">{r.limit_amount != null ? tk(r.limit_amount) : '—'}</td>
                        <td data-label="" className="px-3 py-2 text-slate-600">
                          <span className="block">{r.note}</span>
                          {choose && (
                            <span className="flex flex-wrap gap-1.5 mt-1.5">
                              <button type="button" className={act} disabled={busy} onClick={() => void resolve(r, 'use_sim')}>
                                {r.their_sims[0] ? `Contact No. → ${r.their_sims[0]}` : 'Clear Contact No.'}
                              </button>
                              {r.status === 'differ' && (
                                <button type="button" className={act} disabled={busy} onClick={() => void resolve(r, 'replace')}>
                                  Their SIM → {r.phone_number}
                                </button>
                              )}
                              {!/turned off/.test(r.note) && (
                                <button type="button" className={act} disabled={busy} onClick={() => void resolve(r, 'use_contact')}>
                                  {r.status === 'other' ? 'Move the SIM to them' : 'Both are theirs'}
                                </button>
                              )}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          {bulk && (
            <div className="px-4 sm:px-6 py-3 border-t border-white/60 shrink-0 flex items-center gap-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <span className="text-xs text-slate-500 flex-1">Nothing changes until you press the button.</span>
              <button type="button" onClick={() => void doBulk()} disabled={busy || !n} className="liquid-glass-button rounded-full px-4 py-2 text-xs font-semibold disabled:opacity-50 flex items-center gap-1.5">
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {bulk.button(n)}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
