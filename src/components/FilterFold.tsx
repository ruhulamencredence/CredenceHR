/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Desktop: a "Filters ▴ / ▾" button that folds a page's grid of filters away
// (like Employees -> Directory), remembered in this browser under `foldKey`.
// The active-filter count stays on the button and the page's own chips stay
// shown, so a folded filter is never forgotten. Phones are left as they are
// (PhoneSheet's "Filters" sheet, or the page's own layout).

import React, { useState } from 'react';
import { ChevronDown, ChevronUp, SlidersHorizontal } from 'lucide-react';
import { useAdminPhoneFlag } from '../lib/adminPhone';

const readFolded = (key: string) => {
  try {
    return localStorage.getItem(`filters_folded:${key}`) === '1';
  } catch {
    return false;
  }
};

export const FilterFoldButton: React.FC<{ folded: boolean; onToggle: () => void; activeCount?: number; label?: string }> = ({ folded, onToggle, activeCount, label = 'Filters' }) => (
  <button
    type="button"
    onClick={onToggle}
    aria-expanded={!folded}
    data-testid="filters-fold"
    title={folded ? 'Show the filters' : 'Hide the filters'}
    className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
  >
    <SlidersHorizontal className="w-3.5 h-3.5" />
    {label}
    {!!activeCount && <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-blue-600 text-white text-[10px] grid place-items-center">{activeCount}</span>}
    {folded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
  </button>
);

// Folded state kept per page in this browser.
export function useFilterFold(foldKey: string): [boolean, () => void] {
  const [folded, setFolded] = useState(() => readFolded(foldKey));
  const toggle = () =>
    setFolded((f) => {
      try {
        localStorage.setItem(`filters_folded:${foldKey}`, f ? '0' : '1');
      } catch {
        /* private window: just not remembered */
      }
      return !f;
    });
  return [folded, toggle];
}

export const FilterFold: React.FC<{ foldKey: string; activeCount?: number; label?: string; children: React.ReactNode }> = ({ foldKey, activeCount, label, children }) => {
  const phone = useAdminPhoneFlag();
  const [folded, toggle] = useFilterFold(foldKey);
  if (phone) return <>{children}</>;
  return (
    <div className="min-w-0">
      <div className={`flex justify-end ${folded ? '' : 'mb-2'}`}>
        <FilterFoldButton folded={folded} onToggle={toggle} activeCount={activeCount} label={label} />
      </div>
      {!folded && children}
    </div>
  );
};
