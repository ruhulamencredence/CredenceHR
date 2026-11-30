/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Lists shown Department by Department (Employees, Users), the way the
// Monthly Attendance Report is: an orange header row per Department — its
// name and its totals — with that Department's people under it. A tap on the
// header folds the Department away. "Group by: Department / None" switches
// it, and the choice (and which Departments are folded) is kept per list in
// this browser.

import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

export type GroupMode = 'department' | 'none';

export const NO_DEPARTMENT = 'No department';

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, v: string) => {
  try {
    localStorage.setItem(key, v);
  } catch {
    /* private window: just not remembered */
  }
};

/** Group mode and the folded Departments of one list (`id`), remembered. */
export function useDeptGrouping(id: string) {
  const [mode, setModeState] = useState<GroupMode>(() => (read(`group:${id}`) === 'none' ? 'none' : 'department'));
  const [folded, setFolded] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(read(`group:${id}:folded`) || '[]'));
    } catch {
      return new Set();
    }
  });
  useEffect(() => write(`group:${id}:folded`, JSON.stringify([...folded])), [id, folded]);
  const setMode = useCallback(
    (m: GroupMode) => {
      setModeState(m);
      write(`group:${id}`, m);
    },
    [id]
  );
  const toggle = useCallback((dept: string) => {
    setFolded((prev) => {
      const next = new Set(prev);
      if (next.has(dept)) next.delete(dept);
      else next.add(dept);
      return next;
    });
  }, []);
  const foldAll = useCallback((depts: string[]) => setFolded(new Set(depts)), []);
  const unfoldAll = useCallback(() => setFolded(new Set()), []);
  return { mode, setMode, grouped: mode === 'department', folded, toggle, foldAll, unfoldAll };
}

/** "Group by  [Department | None]  [Collapse all]" */
export const GroupByBar: React.FC<{
  mode: GroupMode;
  onMode: (m: GroupMode) => void;
  allFolded: boolean;
  onFoldAll: () => void;
  onUnfoldAll: () => void;
}> = ({ mode, onMode, allFolded, onFoldAll, onUnfoldAll }) => (
  <div className="flex items-center gap-2 flex-wrap">
    <span className="text-[11px] font-semibold text-slate-500">Group by</span>
    <div className="flex bg-slate-100 rounded-lg p-0.5" role="group" aria-label="Group by">
      {(
        [
          ['department', 'Department'],
          ['none', 'None']
        ] as const
      ).map(([k, l]) => (
        <button
          key={k}
          type="button"
          aria-pressed={mode === k}
          onClick={() => onMode(k)}
          className={`px-3 py-1 rounded-md text-xs font-semibold whitespace-nowrap transition-colors ${mode === k ? 'bg-white text-orange-600 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
        >
          {l}
        </button>
      ))}
    </div>
    {mode === 'department' && (
      <button
        type="button"
        onClick={allFolded ? onUnfoldAll : onFoldAll}
        className="px-3 py-1 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-600 hover:bg-slate-50 whitespace-nowrap"
      >
        {allFolded ? 'Expand all' : 'Collapse all'}
      </button>
    )}
  </div>
);

/** One Department's header row. `lead` is an optional first cell (a checkbox). */
export const DeptHeaderRow: React.FC<{
  colSpan: number;
  department: string;
  stats: string;
  folded: boolean;
  onToggle: () => void;
  lead?: React.ReactNode;
  continued?: boolean;
}> = ({ colSpan, department, stats, folded, onToggle, lead, continued }) => {
  const name = department || NO_DEPARTMENT;
  const Chevron = folded ? ChevronRight : ChevronDown;
  const cell = (
    <td
      colSpan={lead ? colSpan - 1 : colSpan}
      data-label=""
      className={`px-3 py-2 cursor-pointer select-none ${lead ? '' : `border-l-4 ${folded ? 'border-orange-300' : 'border-orange-500'}`}`}
      onClick={onToggle}
    >
      <div className="flex items-center gap-2 w-full">
        <Chevron className="w-4 h-4 text-orange-600 shrink-0" />
        <span className="font-bold text-orange-700 text-[13px]">{name}</span>
        {continued && <span className="text-[11px] text-slate-400">(continued)</span>}
        <span className="ml-auto text-[11.5px] text-slate-700 text-right">{stats}</span>
      </div>
    </td>
  );
  return (
    <tr
      data-group-row=""
      className={folded ? 'bg-orange-50/60' : 'bg-orange-50'}
      aria-expanded={!folded}
      title={folded ? `Show ${name}` : `Fold ${name}`}
    >
      {lead !== undefined && (
        <td data-label="" className={`px-3 py-2 w-8 border-l-4 ${folded ? 'border-orange-300' : 'border-orange-500'}`} onClick={(e) => e.stopPropagation()}>
          {lead}
        </td>
      )}
      {cell}
    </tr>
  );
};

/** "12 people · Active 10 · Inactive 2 · Has login 9" — parts with a 0 left out (except the first). */
export const statsText = (first: string, parts: [string, number][]) =>
  [first, ...parts.filter(([, n]) => n > 0).map(([l, n]) => `${l} ${n.toLocaleString()}`)].join(' · ');
