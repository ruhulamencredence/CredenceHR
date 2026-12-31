/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Exit / Offboarding -> one person: the exit as steps, worked top to bottom —
// Accept, Take things back (assets, SIM; layer "exit_dues"), Department
// clearance, Final settlement. The step that is next is open; the server
// still checks everything again before it lets a settlement be paid.
// Documents, the facts and "Cancel this exit" sit beside the steps.

import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, ChevronLeft, ExternalLink } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { confirmDialog } from '../lib/confirmDialog';
import { useBackButtonClose } from '../lib/useBackButtonClose';
import { EmailReportButton, useCanEmailReports } from '../lib/reportEmail';
import { saveClearanceCertificatePdf, saveSettlementSheetPdf, clearanceCertificatePdfBytes, settlementSheetPdfBytes, type ExitDocuments } from '../lib/exitDocuments';
import { daysBetween, fmtDay, joinWords, leftText, nextDay, personLine, plural, stageOf, toReview, taka, todayDhaka, type ExitRequest, type Settlement } from '../lib/exitSteps';
import { ChangeLastDay } from './ExitLastDay';
import { ReceiveReturnModal } from './AssetHandover';
import { DuesBlockedModal, type ExitDue } from './ExitDues';
import { SendForSigningButton, useSignSources } from './SendForSigningButton';
import { Spinner } from './Spinner';

export interface ExitAccess {
  exit_dues?: boolean;
  exit_sim_return?: boolean;
  exit_asset_return?: boolean;
  exit_job_base?: boolean;
  exit_pdf?: boolean;
  exit_clearance_setup?: boolean;
  exit_report?: boolean;
  exit_last_day?: boolean;
}

const MONEY: [string, string][] = [
  ['unused_leave_days', 'Unused leave, days'],
  ['unused_leave_encashment', 'Leave encashment'],
  ['gratuity_amount', 'Gratuity'],
  ['other_additions', 'Other additions'],
  ['outstanding_dues', 'Outstanding dues (−)'],
  ['other_deductions', 'Other deductions (−)']
];
const draftOf = (s: Settlement): Record<string, string> => ({
  ...Object.fromEntries(MONEY.map(([k]) => [k, String((s as any)[k] ?? 0)])),
  notes: s.notes || ''
});
const num = (v: any) => Number(v) || 0;
const openModule = (key: string) => window.dispatchEvent(new CustomEvent('credence:open-admin-module', { detail: key }));

export const btnBase = 'inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl text-sm font-semibold transition-colors disabled:opacity-60 disabled:cursor-not-allowed';
export const btnMain = `${btnBase} bg-blue-600 hover:bg-blue-700 text-white`;
export const btnSoft = `${btnBase} bg-blue-50 hover:bg-blue-100 text-blue-700`;
export const btnLine = `${btnBase} bg-white border border-slate-300 text-slate-600 hover:bg-slate-50`;
const linkBtn = 'inline-flex items-center gap-1 min-h-[44px] text-sm font-semibold text-blue-700 hover:underline disabled:opacity-50';
const card = 'bg-white border border-slate-200 rounded-2xl shadow-sm';

type StepKey = 'accept' | 'return' | 'clear' | 'pay';

export const ExitPersonView: React.FC<{
  token: string;
  exit: ExitRequest;
  access: ExitAccess;
  onBack: () => void;
  onChanged: (patch: Partial<ExitRequest>) => void;
  onDues: () => void;
}> = ({ token, exit: r, access, onBack, onChanged, onDues }) => {
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [picked, setPicked] = useState<StepKey | 'none' | null>(null); // null = the next step
  const [dues, setDues] = useState<ExitDue[] | null>(null);
  const [duesError, setDuesError] = useState('');
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [receiving, setReceiving] = useState<ExitDue | null>(null);
  const [blocked, setBlocked] = useState<{ message: string; items: ExitDue[] } | null>(null);
  const [changingDay, setChangingDay] = useState(false);
  const [events, setEvents] = useState<{ id: number; detail: string; reason: string | null; at: string; by: string }[]>([]);
  const canEmail = useCanEmailReports();
  const signing = useSignSources(token, ['exit_clearance', 'exit_settlement']);
  useBackButtonClose(true, onBack);

  const cancelled = r.status === 'cancelled';
  const paid = r.settlement?.status === 'paid';
  const locked = cancelled || paid;
  const name = r.user_name || `User #${r.user_id}`;

  const ask = async (path: string, init?: { method: string; body?: any }) => {
    const res = await fetch(apiUrl(path), { headers, method: init?.method, body: init?.body ? JSON.stringify(init.body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (res.status === 409 && Array.isArray(data.blocking)) {
      setBlocked({ message: data.error, items: data.blocking });
      return null;
    }
    if (!res.ok) throw new Error(data.error || 'That did not work. Try again.');
    return data;
  };
  // One action at a time; what goes wrong is said at the top.
  const run = async (key: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    setError('');
    try {
      await fn();
    } catch (e: any) {
      setError(e.message);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setBusy('');
    }
  };

  // `after` a thing is taken back: the step stays open until nothing is left.
  const loadDues = async (after = false) => {
    if (!access.exit_dues) return;
    try {
      const d = await ask(`/api/exit-requests/${r.id}/dues`);
      const items: ExitDue[] = d?.items || [];
      setDues(items);
      if (after) setPicked(items.some((i) => i.blocking && (i.kind === 'asset' || i.kind === 'sim')) ? 'return' : null);
      setDuesError('');
    } catch (e: any) {
      setDuesError(e.message || 'Could not check what is with them.');
    }
  };
  useEffect(() => {
    window.scrollTo({ top: 0 });
    void loadDues();
    if (r.settlement) setDraft(draftOf(r.settlement));
    // The first look at an exit makes its draft (unused leave filled in). A cancelled one needs none.
    if (!cancelled)
      ask(`/api/exit-requests/${r.id}/settlement`)
        .then((s) => {
          if (!s) return;
          setDraft((d) => d || draftOf(s));
          onChanged({ settlement: { ...r.settlement, ...s } });
        })
        .catch((e) => setError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r.id]);

  const things = (dues || []).filter((d) => d.kind === 'asset' || d.kind === 'sim' || d.kind === 'vehicle');
  const toReturn = things.filter((d) => d.blocking);
  const owed = (dues || []).filter((d) => ['loan', 'loan_request', 'claim', 'bill'].includes(d.kind));
  const loansOpen = owed.filter((d) => d.kind === 'loan' && !d.added);
  const open = r.clearance_items.filter((c) => !c.is_cleared).map((c) => c.department);
  const net = draft ? num(draft.unused_leave_encashment) + num(draft.gratuity_amount) + num(draft.other_additions) - num(draft.outstanding_dues) - num(draft.other_deductions) : 0;

  // Why it can't be paid yet, in the order HR works.
  const hold = cancelled || paid ? '' : r.status === 'pending' ? 'Accept it first' : toReturn.length ? 'Take everything back first' : open.length ? `Waiting on ${joinWords(open)}` : loansOpen.length ? 'Deduct the loan first' : '';

  // What the exit did to the person's record, and each change of the last day.
  const accountKey = `${r.id}|${r.last_working_day}|${r.employee_active}|${r.status}`;
  useEffect(() => {
    ask(`/api/exit-requests/${r.id}/events`)
      .then((d) => setEvents(Array.isArray(d) ? d : []))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountKey]);
  const passed = !!r.last_working_day && String(r.last_working_day).slice(0, 10) < todayDhaka();
  const account = (): { text: string; more: string; off: boolean } => {
    if (r.employee_active === false) return { text: 'Inactive', more: r.separated_at && r.last_working_day ? `since ${fmtDay(nextDay(r.last_working_day))}` : '', off: true };
    const more = locked || r.status !== 'clearance' ? '' : toReview(r) ? 'past the last day' : r.last_working_day ? `Inactive from ${fmtDay(nextDay(r.last_working_day))}` : 'set a last day to end it by itself';
    return { text: 'Active', more, off: false };
  };

  const accept = () =>
    run('accept', async () => {
      const d = await ask(`/api/exit-requests/${r.id}/status`, { method: 'PUT', body: { status: 'clearance' } });
      if (!d) return;
      onChanged({ status: d.status, employee_active: d.employee_active, separated_at: d.separated_at, needs_review: d.needs_review });
      setPicked(null);
    });
  const cancelExit = async () => {
    if (!(await confirmDialog(`Cancel this exit? ${name} stays in the job, and is told so.${r.separated_at ? ' If this exit made them Inactive, they become Active again.' : ''}`, { title: 'Cancel this exit', confirmLabel: 'Cancel this exit', cancelLabel: 'Keep it', tone: 'danger' }))) return;
    await run('cancel', async () => {
      const d = await ask(`/api/exit-requests/${r.id}/status`, { method: 'PUT', body: { status: 'cancelled' } });
      if (d) onChanged({ status: d.status, employee_active: d.employee_active, separated_at: d.separated_at, needs_review: d.needs_review });
      onDues();
    });
  };
  const takeSim = async (d: ExitDue) => {
    if (
      !(await confirmDialog(`Take ${d.label} back? It goes to "Not given" in SIM & Mobile Bill, ready for someone else. If their Contact No. is this number, it is cleared.`, {
        title: 'Take the SIM back',
        confirmLabel: 'Not given',
        tone: 'default'
      }))
    )
      return;
    await run(d.key, async () => {
      try {
        await ask(`/api/exit-requests/${r.id}/sims/${d.key.slice(4)}/not-given`, { method: 'POST' });
      } finally {
        await loadDues(true);
        onDues();
      }
    });
  };
  const setCleared = (id: number, is_cleared: boolean) =>
    run(`clear:${id}`, async () => {
      const d = await ask(`/api/exit-clearance-items/${id}`, { method: 'PUT', body: { is_cleared } });
      const items = r.clearance_items.map((c) => (c.id === id ? d : c));
      onChanged({ clearance_items: items });
      setPicked(items.every((c) => c.is_cleared) ? null : 'clear');
    });
  const deduct = async (d: ExitDue) => {
    if (!(await confirmDialog(`Deduct ${taka(d.amount || 0)} from this settlement? It is added to Outstanding dues.`, { title: 'Deduct the loan', confirmLabel: 'Deduct', tone: 'default' }))) return;
    await run(d.key, async () => {
      const x = await ask(`/api/exit-requests/${r.id}/settlement/add-dues`, { method: 'POST', body: { keys: [d.key] } });
      if (!x) return;
      const s = await ask(`/api/exit-requests/${r.id}/settlement`);
      // Only the dues move: figures typed but not saved yet stay as they are.
      const moved = num(s.outstanding_dues) - num(r.settlement?.outstanding_dues);
      setDraft((p) => (p ? { ...p, outstanding_dues: String(Math.round((num(p.outstanding_dues) + moved) * 100) / 100) } : draftOf(s)));
      onChanged({ settlement: { ...r.settlement, ...s } });
      await loadDues();
      onDues();
    });
  };
  const save = async (pay: boolean) => {
    if (!draft) return;
    if (pay && !(await confirmDialog(`Mark ${taka(net)} paid and finish this exit? The settlement is then final and the login is blocked.`, { title: 'Mark paid and finish', confirmLabel: 'Mark paid and finish', tone: 'default' }))) return;
    await run(pay ? 'pay' : 'draft', async () => {
      const s = await ask(`/api/exit-requests/${r.id}/settlement`, {
        method: 'PUT',
        body: { ...Object.fromEntries(MONEY.map(([k]) => [k, num(draft[k])])), notes: draft.notes, status: pay ? 'paid' : 'draft' }
      });
      if (!s) return void loadDues();
      setDraft(draftOf(s));
      onChanged({ settlement: { ...r.settlement, ...s, ...(pay ? { paid_at: todayDhaka() } : {}) }, ...(pay ? { status: 'settled' as const, employee_active: false } : {}) });
      if (pay) setPicked('pay');
    });
  };

  const documents = async () => (await ask(`/api/exit-requests/${r.id}/documents`)) as ExitDocuments;
  const pdf = (which: 'clearance' | 'settlement', mode: 'save' | 'email') =>
    run(`${which}:${mode}`, async () => {
      const d = await documents();
      await (which === 'clearance' ? saveClearanceCertificatePdf(d, mode) : saveSettlementSheetPdf(d, mode));
    });

  // The steps. "Take things back" needs the dues layer.
  const steps: { key: StepKey; title: string; sub: string; done: boolean }[] = [
    {
      key: 'accept',
      title: 'Accept',
      done: r.status === 'clearance' || r.status === 'settled',
      sub: cancelled ? 'Cancelled' : r.status === 'pending' ? (access.exit_job_base ? 'Check the Job Base and notice' : 'Check the notice and last day') : `${r.exit_type === 'termination' ? 'Termination' : 'Resignation'} accepted`
    },
    ...(access.exit_dues
      ? [
          {
            key: 'return' as const,
            title: 'Take things back',
            done: !!dues && !toReturn.length,
            sub: duesError ? 'Could not check' : !dues ? 'Checking…' : toReturn.length ? `${plural(toReturn.length, 'thing')} still with them` : 'Nothing is with them'
          }
        ]
      : []),
    { key: 'clear', title: 'Department clearance', done: !open.length, sub: open.length ? `Waiting on ${joinWords(open)}` : 'All departments cleared' },
    { key: 'pay', title: 'Final settlement', done: !!paid, sub: paid ? `Paid ${taka(r.settlement!.net_payable)}${r.settlement?.paid_at ? ` on ${fmtDay(r.settlement.paid_at)}` : ''}` : draft ? `${taka(net)} to pay` : cancelled ? 'Not prepared' : 'Loading…' }
  ];
  const next = cancelled ? undefined : steps.find((s) => !s.done)?.key;
  const shown = picked === null ? next : picked;
  const stage = stageOf(r, toReturn);

  const body: Record<StepKey, () => React.ReactNode> = {
    accept: () => {
      const notice = daysBetween(r.notice_date, r.last_working_day);
      const facts: [string, string, string][] = [
        ...(access.exit_job_base ? ([['Job Base', r.job_base || 'Not set', r.job_base && r.job_base_since ? `since ${fmtDay(r.job_base_since)}` : '']] as [string, string, string][]) : []),
        ['Notice given', fmtDay(r.notice_date), notice !== null && notice >= 0 ? `${plural(notice, 'day')} before leaving` : ''],
        ['Last day', fmtDay(r.last_working_day), leftText(r, stage)]
      ];
      return (
        <>
          <dl className="grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] gap-x-5 gap-y-3 border-t border-slate-100 py-3.5">
            {facts.map(([k, v, more]) => (
              <div key={k}>
                <dt className="text-sm text-slate-500">{k}</dt>
                <dd className="text-base font-semibold text-slate-800">{v}</dd>
                {more && <dd className="text-sm text-slate-500">{more}</dd>}
              </div>
            ))}
          </dl>
          {r.status === 'pending' && passed && <p className="pb-3 text-sm text-amber-700">The last day has passed: accepting makes them Inactive now.</p>}
          {r.status === 'pending' && (
            <button type="button" className={btnMain} onClick={accept} disabled={!!busy}>
              {busy === 'accept' && <Spinner size={14} className="text-white" />} Accept and start clearance
            </button>
          )}
        </>
      );
    },
    return: () => (
      <>
        {duesError ? (
          <p className="border-t border-slate-100 py-3 text-sm text-rose-600">
            {duesError}{' '}
            <button type="button" className={linkBtn} onClick={() => void loadDues()}>
              Try again
            </button>
          </p>
        ) : !dues ? (
          <Spinner size={18} />
        ) : (
          <ul>
            {things.map((d) => (
              <li key={d.key} className="flex items-center gap-3 min-h-[62px] border-t border-slate-100 py-2">
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-semibold text-slate-800">{d.label}</div>
                  {d.detail && <div className="text-sm text-slate-500">{d.kind === 'sim' ? 'Still with them' : d.detail}</div>}
                </div>
                {d.kind === 'vehicle' ? (
                  <span className="text-sm text-slate-500">For information</span>
                ) : !cancelled && d.kind === 'asset' && access.exit_asset_return ? (
                  <button type="button" className={btnMain} disabled={!!busy} onClick={() => setReceiving(d)} aria-label={`Receive ${d.label} back`}>
                    Receive
                  </button>
                ) : !cancelled && d.kind === 'sim' && access.exit_sim_return ? (
                  <button type="button" className={btnMain} disabled={!!busy} onClick={() => void takeSim(d)} aria-label={`Not given — take ${d.label} back`}>
                    {busy === d.key && <Spinner size={14} className="text-white" />} Not given
                  </button>
                ) : (
                  <span className="text-sm text-slate-500">With them</span>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-x-5 border-t border-slate-100">
          <button type="button" className={linkBtn} onClick={() => openModule('asset_management')}>
            Open Asset Management <ExternalLink className="w-3.5 h-3.5" />
          </button>
          <button type="button" className={linkBtn} onClick={() => openModule('mobile_bill')}>
            Open SIM &amp; Mobile Bill <ExternalLink className="w-3.5 h-3.5" />
          </button>
          {things.some((d) => d.kind === 'vehicle') && (
            <button type="button" className={linkBtn} onClick={() => openModule('vehicle_management')}>
              Open Vehicle Management <ExternalLink className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </>
    ),
    clear: () => (
      <ul>
        {r.clearance_items.map((c) => (
          <li key={c.id} className="flex items-center gap-3 min-h-[62px] border-t border-slate-100 py-2">
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-slate-800">{c.department}</div>
              <div className="text-sm text-slate-500">{c.item_label}</div>
              <div className="text-sm text-slate-500">{c.approver_name ? `Approver: ${c.approver_name}` : 'No approver yet'}</div>
            </div>
            {c.is_cleared && <span className="text-sm font-semibold text-emerald-700">Cleared</span>}
            {cancelled || r.status === 'settled' ? (
              !c.is_cleared && <span className="text-sm text-slate-500">Not cleared</span>
            ) : c.is_cleared ? (
              <button type="button" className="min-h-[44px] text-sm font-semibold text-slate-500 hover:underline" disabled={!!busy} onClick={() => void setCleared(c.id, false)} aria-label={`Undo ${c.department} clearance`}>
                Undo
              </button>
            ) : (
              <button type="button" className={btnSoft} disabled={!!busy} onClick={() => void setCleared(c.id, true)} aria-label={`Clear ${c.department}`}>
                {busy === `clear:${c.id}` && <Spinner size={14} />} Clear
              </button>
            )}
          </li>
        ))}
      </ul>
    ),
    pay: () =>
      !draft ? (
        cancelled ? <p className="border-t border-slate-100 py-3 text-sm text-slate-500">No settlement was prepared.</p> : <Spinner size={18} />
      ) : (
        <div className="border-t border-slate-100 pt-3">
          <div className="max-w-[480px] space-y-2">
            {MONEY.map(([k, l]) => (
              <label key={k} className="flex items-center gap-3 text-sm text-slate-700">
                <span className="flex-1">{l}</span>
                <input
                  type="number"
                  inputMode="decimal"
                  value={draft[k] ?? ''}
                  disabled={locked}
                  onChange={(e) => setDraft((p) => ({ ...p!, [k]: e.target.value }))}
                  className="w-32 h-11 px-3 text-right tabular-nums text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-50 disabled:text-slate-500"
                />
              </label>
            ))}
            {owed.map((d) => (
              <div key={d.key} className="flex items-center gap-3 min-h-[44px] text-sm">
                <div className="flex-1 min-w-0">
                  <div className="text-slate-700">{d.label}</div>
                  {d.detail && <div className="text-slate-500">{d.detail}</div>}
                </div>
                {d.amount ? <span className="tabular-nums font-semibold text-slate-800">{taka(d.amount)}</span> : null}
                {d.kind !== 'loan' ? (
                  <span className="text-slate-500">For information</span>
                ) : d.added ? (
                  <span className="font-semibold text-emerald-700">Deducted</span>
                ) : locked ? null : (
                  <button type="button" className={btnSoft} disabled={!!busy} onClick={() => void deduct(d)} aria-label={`Deduct ${d.label}`}>
                    {busy === d.key && <Spinner size={14} />} Deduct
                  </button>
                )}
              </div>
            ))}
            <label className="flex items-center gap-3 text-sm text-slate-700">
              <span className="flex-1">Notes</span>
              <input
                type="text"
                value={draft.notes ?? ''}
                maxLength={500}
                disabled={locked}
                onChange={(e) => setDraft((p) => ({ ...p!, notes: e.target.value }))}
                className="flex-[2] min-w-0 h-11 px-3 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-50 disabled:text-slate-500"
              />
            </label>
            <div className="flex items-baseline gap-3 border-t border-slate-300 pt-3 text-xl font-bold text-slate-800">
              <span className="flex-1">Net payable</span>
              <span className="tabular-nums" data-testid="exit-net">{taka(net)}</span>
            </div>
          </div>
          {owed.length > 0 && (
            <div className="flex flex-wrap gap-x-5">
              {owed.some((d) => d.kind === 'loan' || d.kind === 'loan_request') && (
                <button type="button" className={linkBtn} onClick={() => openModule('payroll')}>
                  Open Payroll <ExternalLink className="w-3.5 h-3.5" />
                </button>
              )}
              {owed.some((d) => d.kind === 'claim' || d.kind === 'bill') && (
                <button type="button" className={linkBtn} onClick={() => openModule('claims')}>
                  Open Claims <ExternalLink className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
          {!locked && (
            <>
              <div className="flex flex-wrap gap-2.5 pt-3.5">
                <button type="button" disabled={!!hold || !!busy} onClick={() => void save(true)} className={`${btnBase} ${hold ? 'bg-slate-200 text-slate-600' : 'bg-emerald-700 hover:bg-emerald-800 text-white'}`}>
                  {busy === 'pay' && <Spinner size={14} className="text-white" />} Mark paid and finish
                </button>
                <button type="button" disabled={!!busy} onClick={() => void save(false)} className={btnLine}>
                  {busy === 'draft' && <Spinner size={14} />} Save draft
                </button>
              </div>
              {hold && <p className="pt-2 text-sm text-amber-700">{hold}</p>}
            </>
          )}
        </div>
      )
  };

  return (
    <div className="space-y-4" data-testid="exit-person">
      <div className="flex items-center gap-3.5">
        <button type="button" onClick={onBack} aria-label="Back to the list" className="hidden md:grid place-items-center w-11 h-11 shrink-0 rounded-xl bg-white border border-slate-300 text-slate-600 hover:bg-slate-50">
          <ChevronLeft className="w-5 h-5" />
        </button>
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-slate-800 break-words">{name}</h1>
          <p className="text-sm text-slate-500">{personLine(r) || r.user_email || ''}</p>
        </div>
      </div>

      {error && (
        <div role="alert" className="px-4 py-3 bg-rose-50 border border-rose-200 text-rose-700 text-sm rounded-xl flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" /> {error}
        </div>
      )}
      {cancelled && <div className={`${card} px-4 py-3.5 text-sm font-semibold text-rose-700`}>This exit was cancelled. Nothing here can be changed.</div>}

      <div className="flex flex-wrap items-start gap-4">
        <section className={`${card} flex-[999_1_330px] min-w-0 overflow-hidden`} aria-label="Steps">
          {steps.map((s, i) => {
            const isOpen = shown === s.key;
            const ok = s.done && !cancelled;
            return (
              <div key={s.key} className={i ? 'border-t border-slate-100' : ''}>
                <button type="button" aria-expanded={isOpen} onClick={() => setPicked(isOpen ? 'none' : s.key)} className="w-full flex items-center gap-3.5 px-4 py-3.5 text-left hover:bg-slate-50">
                  <span className={`w-[30px] h-[30px] shrink-0 rounded-full grid place-items-center text-sm font-bold ${ok ? 'bg-emerald-700 text-white' : next === s.key ? 'bg-blue-600 text-white' : 'bg-slate-200 text-slate-600'}`}>
                    {ok ? <Check className="w-4 h-4" strokeWidth={3} /> : i + 1}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-base font-semibold text-slate-800">{s.title}</span>
                    <span className="block text-sm text-slate-500">{s.sub}</span>
                  </span>
                </button>
                {isOpen && <div className="px-4 pb-4 md:pl-[60px]">{body[s.key]()}</div>}
              </div>
            );
          })}
        </section>

        <aside className="flex-[1_1_280px] min-w-0 space-y-4">
          <section className={`${card} px-5 py-4`}>
            <p className="text-xl font-bold text-slate-800">{leftText(r, stage)}</p>
            <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
              {(
                [
                  ['Last day', fmtDay(r.last_working_day)],
                  ['Notice given', fmtDay(r.notice_date)],
                  ...(access.exit_job_base ? [['Job Base', r.job_base || 'Not set']] : []),
                  ['Type', r.exit_type === 'termination' ? 'Termination' : 'Resignation'],
                  ['Reason', r.reason || 'Not given'],
                  ['Requested by', r.requested_by_name || '—']
                ] as [string, string][]
              ).map(([k, v]) => (
                <React.Fragment key={k}>
                  <dt className="text-slate-500">{k}</dt>
                  <dd className="text-slate-800 break-words">
                    {v}
                    {k === 'Last day' && access.exit_last_day && !locked && r.status !== 'settled' && (
                      <button type="button" onClick={() => setChangingDay(true)} className="ml-2 -my-1 py-1 font-semibold text-blue-700 hover:underline">
                        {r.last_working_day ? 'Change' : 'Set'}
                      </button>
                    )}
                  </dd>
                  {k === 'Last day' && r.employee_active !== undefined && (
                    <>
                      <dt className="text-slate-500">Account</dt>
                      <dd>
                        <span className={`font-semibold ${account().off ? 'text-rose-700' : 'text-emerald-700'}`}>{account().text}</span>
                        {account().more && <span className="block text-slate-500">{account().more}</span>}
                      </dd>
                    </>
                  )}
                </React.Fragment>
              ))}
            </dl>
          </section>

          {events.length > 0 && (
            <section className={`${card} px-5 py-4`}>
              <p className="text-base font-semibold text-slate-800">History</p>
              <ul className="mt-2 space-y-2.5 text-sm">
                {events.map((v) => (
                  <li key={v.id}>
                    <span className="block text-slate-800">{v.detail}</span>
                    {v.reason && <span className="block text-slate-600 break-words">{v.reason}</span>}
                    <span className="block text-slate-500">
                      {v.by} · {new Date(v.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Dhaka' })}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {access.exit_pdf && (
            <section className={`${card} px-5 pt-4 pb-2`}>
              <p className="text-base font-semibold text-slate-800">Documents</p>
              {(['clearance', 'settlement'] as const).map((w, i) => (
                <div key={w} className={`pt-2.5 ${i ? 'border-t border-slate-100' : ''}`}>
                  <p className="text-sm font-medium text-slate-700">{w === 'clearance' ? 'Clearance Certificate' : 'Settlement Sheet'}</p>
                  <div className="flex flex-wrap items-center gap-x-5">
                    <button type="button" className={linkBtn} disabled={!!busy} onClick={() => void pdf(w, 'save')} aria-label={`${w === 'clearance' ? 'Clearance Certificate' : 'Settlement Sheet'} PDF`}>
                      {busy === `${w}:save` && <Spinner size={12} />} PDF
                    </button>
                    {canEmail && (
                      <EmailReportButton
                        onClick={() => void pdf(w, 'email')}
                        disabled={!!busy}
                        title={w === 'clearance' ? 'Email the Clearance Certificate as a PDF' : 'Email the Settlement Sheet as a PDF'}
                        className={linkBtn}
                      />
                    )}
                    {signing.enabled && !cancelled && (
                      <SendForSigningButton
                        token={token}
                        sourceType={w === 'clearance' ? 'exit_clearance' : 'exit_settlement'}
                        sourceId={r.id}
                        state={signing.stateOf(w === 'clearance' ? 'exit_clearance' : 'exit_settlement', r.id)}
                        ownerName={r.user_name}
                        docType={w === 'clearance' ? 'Clearance Certificate' : 'Full & Final Settlement'}
                        makePdf={async () => (w === 'clearance' ? clearanceCertificatePdfBytes(await documents()) : settlementSheetPdfBytes(await documents()))}
                        onChanged={() => void signing.reload()}
                        onError={setError}
                      />
                    )}
                  </div>
                </div>
              ))}
            </section>
          )}

          {!cancelled && r.status !== 'settled' && (
            <button type="button" onClick={() => void cancelExit()} disabled={!!busy} className="min-h-[44px] px-5 text-sm font-semibold text-rose-700 hover:underline disabled:opacity-50">
              Cancel this exit
            </button>
          )}
        </aside>
      </div>

      {receiving?.asset && (
        <ReceiveReturnModal
          token={token}
          url={`/api/exit-requests/${r.id}/assets/${receiving.key.slice(6)}/receive`}
          sent={receiving.asset.sent}
          row={{
            assignment_id: Number(receiving.key.slice(6)),
            asset_tag: receiving.asset.tag,
            asset_name: receiving.asset.name,
            employee_name: r.user_name,
            return_reason: receiving.asset.reason,
            return_condition_said: receiving.asset.said,
            return_via_kind: receiving.asset.via_kind,
            return_via_name: receiving.asset.via_name,
            return_via_mobile: null,
            return_note: receiving.asset.note
          }}
          onClose={() => setReceiving(null)}
          onDone={() => {
            setReceiving(null);
            void loadDues(true);
            onDues();
          }}
        />
      )}
      {changingDay && (
        <ChangeLastDay
          token={token}
          exit={r}
          onClose={() => setChangingDay(false)}
          onSaved={(patch) => {
            setChangingDay(false);
            onChanged(patch);
          }}
        />
      )}
      {blocked && <DuesBlockedModal message={blocked.message} items={blocked.items} onClose={() => setBlocked(null)} />}
    </div>
  );
};
