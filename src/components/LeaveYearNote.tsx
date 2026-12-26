// Under a leave form's Day Count: which Leave Year the days come off and what
// is left there. Shown only when it isn't simply this year (dates of a closed
// or a coming year, or a leave crossing two). Data: the day-count endpoints
// (LeaveRoutes.ts leaveYearsOf).
import React from 'react';

export interface LeaveYearPart {
  label: number;
  start: string;
  end: string;
  days: number;
  // null: no balance is kept for that year.
  left: number | null;
  when: 'past' | 'now' | 'coming';
}

const n = (v: number) => `${v} day${v === 1 ? '' : 's'}`;

export const LeaveYearNote: React.FC<{ years: LeaveYearPart[] | undefined; problem: string | null | undefined }> = ({ years, problem }) => {
  if (!years?.length || (years.length === 1 && years[0].when === 'now')) return null;
  return (
    <div data-testid="leave-year-note" className={`rounded-xl border px-3 py-2.5 text-xs ${problem ? 'border-rose-200 bg-rose-50/70 text-rose-800' : 'border-blue-200 bg-blue-50/70 text-slate-700'}`}>
      <p className="font-semibold mb-1">Each day comes off the Leave Year it falls in</p>
      <ul className="space-y-0.5">
        {years.map((y) => (
          <li key={y.label}>
            Leave Year {y.label}
            {y.when === 'past' ? ' (closed)' : y.when === 'coming' ? ' (coming)' : ''}: <b>{n(y.days)}</b>
            {y.left === null ? ' · no balance is kept for this year' : ` · ${y.left} left, ${Math.max(0, Math.round((y.left - y.days) * 10) / 10)} after this`}
          </li>
        ))}
      </ul>
      {problem && <p className="mt-1.5">{problem}</p>}
    </div>
  );
};
