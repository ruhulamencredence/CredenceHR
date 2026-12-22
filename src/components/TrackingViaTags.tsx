/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Why this account sees a person on Employee Tracking (TrackingScope.ts):
// Team / Direct / Head / Department / Picked. Nothing for an account that
// sees everyone.

import React from 'react';
import type { TrackingVia } from '../types';

const KIND: Record<TrackingVia['kind'], { name: string; cls: string }> = {
  team: { name: 'Team', cls: 'bg-emerald-50 text-emerald-700' },
  direct: { name: 'Direct', cls: 'bg-blue-50 text-blue-700' },
  head: { name: 'Head', cls: 'bg-violet-50 text-violet-700' },
  department: { name: 'Department', cls: 'bg-amber-50 text-amber-800' },
  picked: { name: 'Picked', cls: 'bg-slate-100 text-slate-600' }
};

export const TrackingViaTags: React.FC<{ via?: TrackingVia[] | null }> = ({ via }) =>
  via && via.length > 0 ? (
    <span className="flex flex-wrap gap-1 mt-0.5" data-testid="seen-via">
      {via.map((v) => (
        <span key={v.kind} className={`px-1.5 py-px rounded-full text-[10px] font-semibold ${KIND[v.kind].cls}`}>
          {KIND[v.kind].name}
          {v.label ? ` · ${v.label}` : ''}
        </span>
      ))}
    </span>
  ) : null;

// "Team 6 · Direct 2 · Picked 1" over the list: each person once, under the
// first reason.
export const TrackingViaSummary: React.FC<{ people: { seen_via?: TrackingVia[] | null }[] }> = ({ people }) => {
  const n: Partial<Record<TrackingVia['kind'], number>> = {};
  for (const p of people) if (p.seen_via?.length) n[p.seen_via[0].kind] = (n[p.seen_via[0].kind] || 0) + 1;
  const kinds = (Object.keys(KIND) as TrackingVia['kind'][]).filter((k) => n[k]);
  if (kinds.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-4 py-2 border-b border-slate-100 text-[11px]" data-testid="seen-via-summary">
      <span className="text-slate-500">You can see:</span>
      {kinds.map((k) => (
        <span key={k} className={`px-2 py-0.5 rounded-full font-semibold ${KIND[k].cls}`}>
          {KIND[k].name} {n[k]}
        </span>
      ))}
    </div>
  );
};
