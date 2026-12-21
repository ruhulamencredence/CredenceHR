// A date filter as a period: Any time / Today / Yesterday / This month /
// Last month / This year / Pick dates… — Bill Disbursement and Bill Claim.
// "Till yesterday" (everything up to yesterday, today's left out) is offered
// only where a field asks for it (tillYesterday — Bill Disbursement's
// Approved date).
import React from 'react';
import { formatDate } from '../lib/formatDate';

export type PeriodKey = 'any' | 'till_yesterday' | 'today' | 'yesterday' | 'this_month' | 'last_month' | 'this_year' | 'custom';
export const PERIOD_LABEL: Record<PeriodKey, string> = { any: 'Any time', till_yesterday: 'Till yesterday', today: 'Today', yesterday: 'Yesterday', this_month: 'This month', last_month: 'Last month', this_year: 'This year', custom: 'Pick dates…' };
export const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export function periodRange(p: PeriodKey, custom: { from: string; to: string }): { from: string; to: string } {
  const now = new Date();
  if (p === 'today') return { from: ymd(now), to: ymd(now) };
  if (p === 'till_yesterday') {
    const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    return { from: '', to: ymd(y) };
  }
  if (p === 'yesterday') {
    const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    return { from: ymd(y), to: ymd(y) };
  }
  if (p === 'this_month') return { from: ymd(new Date(now.getFullYear(), now.getMonth(), 1)), to: ymd(new Date(now.getFullYear(), now.getMonth() + 1, 0)) };
  if (p === 'last_month') return { from: ymd(new Date(now.getFullYear(), now.getMonth() - 1, 1)), to: ymd(new Date(now.getFullYear(), now.getMonth(), 0)) };
  if (p === 'this_year') return { from: `${now.getFullYear()}-01-01`, to: `${now.getFullYear()}-12-31` };
  if (p === 'custom') return custom;
  return { from: '', to: '' };
}
export const periodText = (p: PeriodKey, r: { from: string; to: string }) =>
  p === 'custom' ? `${r.from ? formatDate(r.from) : '…'} – ${r.to ? formatDate(r.to) : '…'}` : PERIOD_LABEL[p];

export const PeriodField: React.FC<{
  labelClass?: string;
  inputClass?: string;
  id: string;
  label: string;
  value: PeriodKey;
  onChange: (p: PeriodKey) => void;
  range: { from: string; to: string };
  onRange: (r: { from: string; to: string }) => void;
  tillYesterday?: boolean;
}> = ({ id, label, value, onChange, range, onRange, tillYesterday = false, labelClass = 'block text-[10px] font-semibold text-slate-500 mb-1', inputClass = 'w-full text-xs px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-emerald-600 focus:outline-none' }) => (
  <div className="min-w-0">
    <label htmlFor={id} className={labelClass}>{label}</label>
    <select id={id} value={value} onChange={(e) => onChange(e.target.value as PeriodKey)} className={inputClass}>
      {(Object.keys(PERIOD_LABEL) as PeriodKey[])
        .filter((k) => k !== 'till_yesterday' || tillYesterday)
        .map((k) => (
          // Till yesterday: the date it reaches on hover (a short name fits the closed box).
          <option key={k} value={k} title={k === 'till_yesterday' ? `Up to ${formatDate(periodRange('till_yesterday', range).to)}` : undefined}>
            {PERIOD_LABEL[k]}
          </option>
        ))}
    </select>
    {value === 'custom' && (
      <div className="grid grid-cols-2 gap-1.5 mt-1.5">
        <input type="date" aria-label={`${label} from`} value={range.from} onChange={(e) => onRange({ ...range, from: e.target.value })} className={inputClass} />
        <input type="date" aria-label={`${label} to`} value={range.to} onChange={(e) => onRange({ ...range, to: e.target.value })} className={inputClass} />
      </div>
    )}
  </div>
);

