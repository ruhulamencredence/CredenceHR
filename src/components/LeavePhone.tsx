/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Phone-width layout of the Leave Applications page (LeaveReviewPage.tsx):
// a half gauge of this year's leave (days left in the middle, each leave
// type's days taken as its own coloured piece), one button per leave type
// that filters both the gauge and the list, the Review / Approved / Rejected
// switch, and compact application cards. Desktop keeps its table.

import React from 'react';
import { createPortal } from 'react-dom';
import { SelfCard } from './SelfCard';
import { Check, Clock, X } from 'lucide-react';
import { LeaveApplication } from '../types';

export interface LeaveTypeInfo {
  key: string;
  label: string;
  short: string;
  // Days still available; null for a type with no yearly allowance
  // (Leave Without Pay), which then shows days taken instead.
  left: number | null;
  taken: number;
  // Days in applications still waiting for approval — already taken off
  // `left` when they were sent (LeaveRoutes.ts), so they are part of what
  // was given.
  pending?: number;
}

// What this year's balance of a type was: what is left + approved this year
// + still waiting (both already deducted). Matches the person's own balance
// even after HR changed it by hand (Set Balance, joiner pro-rata,
// Confirmation), which the Balance Workflow's figure wouldn't.
export const givenOf = (t: LeaveTypeInfo): number | null => (t.left == null ? null : Math.max(0, t.left) + t.taken + (t.pending || 0));
const num = (n: number) => String(Math.round(n * 10) / 10);

const PALETTE: Record<string, { color: string; soft: string; fg: string }> = {
  casual: { color: 'var(--g-leave-casual, #2563eb)', soft: 'var(--g-leave-casual-soft, #dbeafe)', fg: 'var(--g-leave-casual-fg, #1e40af)' },
  sick: { color: '#0d9488', soft: '#ccfbf1', fg: '#115e59' },
  without_pay: { color: '#d97706', soft: '#fef3c7', fg: '#92400e' }
};
const CUSTOM_PALETTE = [
  { color: '#7c3aed', soft: '#ede9fe', fg: '#5b21b6' },
  { color: '#db2777', soft: '#fce7f3', fg: '#9d174d' },
  { color: '#0891b2', soft: '#cffafe', fg: '#155e75' },
  { color: '#65a30d', soft: '#ecfccb', fg: '#3f6212' }
];

// Colours for a leave type: the three built-in ones are fixed; custom
// categories take the next colour in order of the list passed in.
export function leaveTypeStyle(key: string, allKeys: string[]) {
  if (PALETTE[key]) return PALETTE[key];
  const customs = allKeys.filter((k) => !PALETTE[k]);
  const i = customs.indexOf(key);
  return CUSTOM_PALETTE[(i < 0 ? 0 : i) % CUSTOM_PALETTE.length];
}

const ARC = 'M 20 100 A 80 80 0 0 1 180 100';
const ARC_LEN = 251.3;
const plural = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

export const LeaveGauge: React.FC<{
  types: LeaveTypeInfo[];
  year: number;
  filter: string | null;
  onFilter: (key: string | null) => void;
}> = ({ types, year, filter, onFilter }) => {
  const keys = types.map((t) => t.key);
  const picked = filter ? types.find((t) => t.key === filter) || null : null;
  // Without a pick: every type with a yearly allowance. With one: just it.
  const shown = picked ? [picked] : types.filter((t) => t.left != null);
  const used = shown.reduce((n, t) => n + t.taken, 0);
  const left = shown.reduce((n, t) => n + Math.max(0, t.left ?? 0), 0);
  const noAllowance = !!picked && picked.left == null;
  const whole = noAllowance ? Math.max(picked!.taken, 1) : used + left || 1;

  let pos = 0;
  const arcs = shown.map((t) => {
    const len = (t.taken / whole) * ARC_LEN;
    const dash = `0 ${pos.toFixed(1)} ${len.toFixed(1)} 600`;
    const first = pos === 0;
    pos += len;
    return { key: t.key, len, dash, first };
  });

  const big = noAllowance ? plural(picked!.taken) : plural(left);
  const caption = noAllowance ? `taken without pay · ${year}` : `left · ${used} taken in ${year}`;
  const centerColor = picked ? leaveTypeStyle(picked.key, keys).fg : '#18181b';

  return (
    // A shorter drop shadow than .liquid-glass's own, so it doesn't spill
    // over the Review / Approved / Rejected switch below.
    <div
      className="liquid-glass rounded-[28px] px-3.5 pt-3 pb-3 flex flex-col items-center gap-2.5"
      style={{ boxShadow: 'inset 0 1px 0 rgba(255,255,255,.95), inset 0 -1px 1px rgba(255,255,255,.35), 0 10px 30px -16px rgba(var(--g-accent-rgb,127,0,255),.3)' }}
    >
      {/* Given this year: one thin row — every type, or the picked one's
          Given / Taken / Left (and Waiting when something is pending). */}
      <div className="w-full" data-testid="leave-given">
        <div className="flex items-center gap-2 text-[9.5px] font-bold uppercase tracking-[.06em] text-zinc-500 after:content-[''] after:flex-1 after:h-px after:bg-zinc-900/[.07]">
          {picked ? `${picked.label} · ${year}` : `Given for ${year} (days)`}
        </div>
        {(() => {
          const pills: { k: string; label: string; value: string; bg: string; fg: string }[] = picked
            ? [
                ...(givenOf(picked) == null
                  ? [{ k: 'given', label: 'Given', value: 'No limit', bg: leaveTypeStyle(picked.key, keys).soft, fg: leaveTypeStyle(picked.key, keys).fg }]
                  : [{ k: 'given', label: 'Given', value: num(givenOf(picked)!), bg: leaveTypeStyle(picked.key, keys).soft, fg: leaveTypeStyle(picked.key, keys).fg }]),
                { k: 'taken', label: 'Taken', value: num(picked.taken), bg: 'rgba(24,24,27,.05)', fg: '#3f3f46' },
                ...(picked.pending ? [{ k: 'wait', label: 'Waiting', value: num(picked.pending), bg: 'rgba(24,24,27,.05)', fg: '#3f3f46' }] : []),
                ...(picked.left != null ? [{ k: 'left', label: 'Left', value: num(Math.max(0, picked.left)), bg: 'rgba(24,24,27,.05)', fg: '#3f3f46' }] : [])
              ]
            : types.map((t) => {
                const st = leaveTypeStyle(t.key, keys);
                const g = givenOf(t);
                return { k: t.key, label: t.short, value: g == null ? 'No limit' : num(g), bg: st.soft, fg: st.fg };
              });
          return (
            <div
              className={pills.length > 4 ? 'mt-1.5 flex gap-1.5 overflow-x-auto no-scrollbar [&>div]:shrink-0 [&>div]:px-3' : 'mt-1.5 grid gap-1.5'}
              style={pills.length > 4 ? undefined : { gridTemplateColumns: `repeat(${pills.length}, minmax(0, 1fr))` }}
            >
              {pills.map((x) => (
                <div key={x.k} className="h-[26px] rounded-full flex items-baseline justify-center gap-1 px-1.5 leading-[26px] whitespace-nowrap min-w-0" style={{ background: x.bg, color: x.fg }}>
                  <span className="text-[10.5px] font-semibold truncate">{x.label}</span>
                  <span className="text-[12.5px] font-extrabold tabular-nums">{x.value}</span>
                </div>
              ))}
            </div>
          );
        })()}
      </div>
      <div className="relative w-[200px] h-[108px]">
        <svg width="200" height="108" viewBox="0 0 200 108" role="img" aria-label={`${big} ${caption}`}>
          <path d={ARC} fill="none" stroke="rgba(99,0,198,.10)" strokeWidth="14" strokeLinecap="round" />
          {[...arcs].reverse().map((a) =>
            a.len > 0 ? (
              <path
                key={a.key}
                d={ARC}
                fill="none"
                style={{ stroke: leaveTypeStyle(a.key, keys).color }}
                strokeWidth="14"
                strokeLinecap={a.first ? 'round' : 'butt'}
                strokeDasharray={a.dash}
              />
            ) : null
          )}
        </svg>
        <div className="absolute inset-x-0 bottom-1 text-center">
          <div className="text-[28px] font-extrabold leading-none tracking-tight" style={{ color: centerColor }}>{big}</div>
          <div className="text-[11px] text-zinc-500 mt-1 truncate">{caption}</div>
        </div>
      </div>
      {/* One row: up to five types share the width; more scroll sideways. */}
      <div
        className={types.length > 5 ? 'flex gap-1 w-full overflow-x-auto [&>button]:w-[68px] [&>button]:shrink-0' : 'grid gap-1 w-full'}
        style={types.length > 5 ? undefined : { gridTemplateColumns: `repeat(${Math.max(types.length, 1)}, minmax(0, 1fr))` }}
      >
        {types.map((t) => {
          const on = filter === t.key;
          const s = leaveTypeStyle(t.key, keys);
          return (
            <button
              key={t.key}
              type="button"
              aria-pressed={on}
              onClick={() => onFilter(on ? null : t.key)}
              title={t.left == null ? `${t.label}: ${plural(t.taken)} taken` : `${t.label}: ${plural(t.left)} left`}
              className="min-w-0 min-h-[40px] flex flex-col items-center justify-center gap-[3px] px-0.5 py-1 rounded-xl border whitespace-nowrap"
              style={{ color: on ? s.fg : '#3f3f46', background: on ? s.soft : 'rgba(255,255,255,.45)', borderColor: on ? s.color : 'rgba(255,255,255,.8)' }}
            >
              <span className="flex items-center gap-1 text-sm font-extrabold tabular-nums leading-none">
                <span className="w-2 h-2 rounded-full shrink-0" style={{ background: s.color }} />
                {t.left == null ? t.taken : t.left}
              </span>
              <span className="text-[10.5px] font-semibold leading-none max-w-full truncate">{t.short}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayMonth = (ds: string) => `${Number(ds.slice(8, 10))} ${MONTH_SHORT[Number(ds.slice(5, 7)) - 1]}`;

const STATUS = {
  pending: { label: 'In review', soft: '#fef3c7', fg: '#92400e' },
  approved: { label: 'Approved', soft: '#dcfce7', fg: '#166534' },
  rejected: { label: 'Rejected', soft: '#ffe4e6', fg: '#9f1239' },
  cancelled: { label: 'Cancelled', soft: '#f1f5f9', fg: '#475569' },
  withdrawn: { label: 'Withdrawn', soft: '#f1f5f9', fg: '#475569' }
};

// Withdraw stops once the leave's first day is in the past (Dhaka date).
export const withdrawPassed = (a: LeaveApplication) =>
  String(a.start_date).slice(0, 10) < new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });

// "Casual" -> "CL", "Sick" -> "SL", "Leave Without Pay" -> "LWP".
const typeBadge = (label: string) => {
  const words = label.split(/\s+/).filter(Boolean);
  if (words.length > 1) return words.map((w) => w[0]).join('').slice(0, 3).toUpperCase();
  return `${(words[0] || 'L')[0]}L`.toUpperCase();
};

// One application on a phone: type badge, type + purpose, status chip; a
// From / To / Days row; and who it waits on or who decided it.
// onOpen: a tap opens LeaveDetailSheet (Withdraw / Apply again live there,
// so the card itself stays as clean as before).
export const LeavePhoneCard: React.FC<{
  app: LeaveApplication;
  typeLabel: string;
  style: { soft: string; fg: string };
  onOpen?: () => void;
}> = ({ app: a, typeLabel, style, onOpen }) => {
  const start = String(a.start_date).slice(0, 10);
  const end = String(a.end_date).slice(0, 10);
  const st = STATUS[a.status];
  const decided = a.decided_at ? ` · ${dayMonth(String(a.decided_at).slice(0, 10))}` : '';
  const note =
    a.status === 'pending'
      ? a.no_approver
        ? 'No approver set yet — tell HR'
        : a.stuck
        ? 'No active approver on this layer — tell HR'
        : `Waiting on ${a.approver_name || 'approver'}${a.total_steps ? ` (layer ${a.current_step} of ${a.total_steps})` : ''}`
      : a.status === 'approved'
      ? `Approved${a.decided_by_name ? ` by ${a.decided_by_name}` : ''}${decided}`
      : a.status === 'withdrawn'
      ? `Withdrawn by ${a.cancelled_by_name || 'you'}${a.cancelled_at ? ` · ${dayMonth(String(a.cancelled_at).slice(0, 10))}` : ''}${a.cancel_reason ? ` — ${a.cancel_reason}` : ''}`
      : a.status === 'cancelled'
      ? `Cancelled${a.cancelled_by_name ? ` by ${a.cancelled_by_name}` : ''}${a.cancel_reason ? ` — ${a.cancel_reason}` : ''}`
      : a.remarks
      ? `Reason: ${a.remarks}`
      : `Rejected${a.decided_by_name ? ` by ${a.decided_by_name}` : ''}${decided}`;
  const Icon = a.status === 'pending' ? Clock : a.status === 'approved' ? Check : X;
  const title = /leave/i.test(typeLabel) ? typeLabel : `${typeLabel} leave`;

  // The shared Directory-style card (SelfCard): tinted by the state, the
  // leave type's own colour on the tile.
  const tone = a.status === 'approved' ? 'green' : a.status === 'rejected' ? 'rose' : a.status === 'cancelled' || a.status === 'withdrawn' ? 'slate' : 'amber';
  const dates = start === end ? dayMonth(start) : `${dayMonth(start)} – ${dayMonth(end)}`;
  const days = Number(a.day_count);
  return (
    <SelfCard
      tone={tone}
      lead={typeBadge(typeLabel)}
      leadStyle={{ background: style.soft, color: style.fg }}
      onClick={onOpen}
      title={title}
      sub={`${dates} ${end.slice(0, 4)} · ${days} day${days === 1 ? '' : 's'}`}
      chips={[{ label: st.label, tone }]}
    >
      {a.purpose && <p className="text-xs text-slate-700 whitespace-pre-wrap break-words"><span className="font-semibold">Purpose:</span> {a.purpose}</p>}
      <div className="text-[11px] flex items-start gap-1.5" style={{ color: a.status === 'pending' ? '#92400e' : a.status === 'rejected' ? '#9f1239' : '#3f3f46' }}>
        <Icon className="w-3.5 h-3.5 shrink-0 mt-px" style={a.status === 'approved' ? { color: '#16a34a' } : undefined} />
        <span className="min-w-0 break-words">{note}</span>
      </div>
    </SelfCard>
  );
};

// A tapped Leave Application (phone card or web row): every detail, and what
// the applicant can still do — Withdraw while it waits and its first day
// hasn't passed; "Apply again with these details" on a withdrawn one.
export const LeaveDetailSheet: React.FC<{
  app: LeaveApplication;
  typeLabel: string;
  onClose: () => void;
  onWithdraw: () => void;
  onApplyAgain: () => void;
  /** Approval history (users.can_view_approval_history), under the details. */
  history?: React.ReactNode;
  /** The medical certificate / prescription (LeaveMedicalFiles.tsx). */
  medical?: React.ReactNode;
}> = ({ app: a, typeLabel, onClose, onWithdraw, onApplyAgain, history, medical }) => {
  const start = String(a.start_date).slice(0, 10);
  const end = String(a.end_date).slice(0, 10);
  const st = STATUS[a.status];
  const days = Number(a.day_count);
  const fmt = (d: string) => `${dayMonth(d)} ${d.slice(0, 4)}`;
  const when = (v?: string | null) => (v ? fmt(String(v).slice(0, 10)) : '');
  const rows: [string, React.ReactNode][] = [
    ['Dates', start === end ? fmt(start) : `${fmt(start)} – ${fmt(end)}`],
    ['Days', `${days}${a.is_half_day ? ' (half day)' : ''}`],
    ['Applied', when(a.apply_date)],
    ...(a.filed_by ? ([['Filed by HR', a.filed_by_name || 'HR']] as [string, React.ReactNode][]) : []),
    ...(a.reliever_name ? ([['Reliever', a.reliever_name]] as [string, React.ReactNode][]) : []),
    ...(a.purpose ? ([['Purpose', a.purpose]] as [string, React.ReactNode][]) : []),
    ...(a.status === 'pending'
      ? ([['Waiting on', a.no_approver ? 'No approver set yet — tell HR' : `${a.approver_name || 'approver'}${a.total_steps ? ` (layer ${a.current_step} of ${a.total_steps})` : ''}`]] as [string, React.ReactNode][])
      : a.status === 'approved' || a.status === 'rejected'
      ? ([[a.status === 'approved' ? 'Approved by' : 'Rejected by', `${a.decided_by_name || '—'}${a.decided_at ? ` · ${when(a.decided_at)}` : ''}`]] as [string, React.ReactNode][])
      : ([[a.status === 'withdrawn' ? 'Withdrawn by' : 'Cancelled by', `${a.cancelled_by_name || '—'}${a.cancelled_at ? ` · ${when(a.cancelled_at)}` : ''}`]] as [string, React.ReactNode][])),
    ...((a.status === 'rejected' && a.remarks) || a.cancel_reason ? ([['Reason', a.status === 'rejected' ? a.remarks : a.cancel_reason]] as [string, React.ReactNode][]) : []),
    ...(a.replaces_id ? ([['Replaces', `Application #${a.replaces_id}`]] as [string, React.ReactNode][]) : [])
  ];
  const passed = withdrawPassed(a);
  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center p-3 sm:p-4">
      <div className="liquid-glass-backdrop absolute inset-0" onClick={onClose} />
      <div className="relative w-full max-w-md">
        <div className="liquid-glass liquid-glass-in rounded-[32px] p-5 max-h-[85vh] overflow-y-auto">
          <div className="flex items-start justify-between gap-3 mb-3">
            <div className="min-w-0">
              <h3 className="text-base font-bold text-slate-900">{/leave/i.test(typeLabel) ? typeLabel : `${typeLabel} leave`}</h3>
              <span className="inline-block mt-1 text-[11px] font-semibold px-2 py-0.5 rounded-full" style={{ background: st.soft, color: st.fg }}>
                {st.label}
              </span>
            </div>
            <button type="button" onClick={onClose} className="liquid-glass-chip w-9 h-9 rounded-full flex items-center justify-center shrink-0" aria-label="Close">
              <X className="w-4 h-4" />
            </button>
          </div>
          <dl className="liquid-glass-inset rounded-2xl p-3 text-xs space-y-2">
            {rows.map(([k, v]) => (
              <div key={k} className="flex gap-3">
                <dt className="w-24 shrink-0 text-slate-500">{k}</dt>
                <dd className="min-w-0 text-slate-800 whitespace-pre-wrap break-words">{v}</dd>
              </div>
            ))}
          </dl>
          {medical}
          {history && <div className="mt-3">{history}</div>}
          {a.status === 'pending' &&
            (a.filed_by ? (
              <p className="mt-3 text-[11px] text-slate-500 text-center">HR filed this leave for you — ask HR to withdraw it.</p>
            ) : passed ? (
              <p className="mt-3 text-[11px] text-slate-500 text-center">The date has passed — it can't be withdrawn now.</p>
            ) : (
              <button
                type="button"
                onClick={onWithdraw}
                className="liquid-glass-button rounded-full w-full mt-4 py-2.5 text-sm font-semibold"
                style={{ '--g-accent': '#e11d48' } as React.CSSProperties}
              >
                Withdraw
              </button>
            ))}
          {a.status === 'withdrawn' && (
            <button type="button" onClick={onApplyAgain} className="liquid-glass-button rounded-full w-full mt-4 py-2.5 text-sm font-semibold">
              Apply again with these details
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
