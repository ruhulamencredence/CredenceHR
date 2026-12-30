/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Employees: where each person may check in (Users -> Module Access ->
// Remote Attendance, user_attendance_projects — AttendanceProjects.ts).
// The list's "Check-in at" cell, the Edit form's Check-in tab and the
// bulk bar. Changing it needs the Users module's "Edit / Add" layer, the
// same as Module Access (the API checks it again).

import React, { useState } from 'react';
import { Lock, MapPin, X } from 'lucide-react';
import { AttendanceProjectsEditor, BulkAttendanceProjectsPopup, PickList, type AttendanceProjectPick } from './AttendanceProjectsEditor';

export interface CheckInSummary {
  mode: 'any' | 'list' | 'branch';
  projects: { name: string; valid_from: string | null; valid_to: string | null; active: boolean }[];
  branch_name: string | null;
  cannot: boolean;
}

const fmt = (d: string | null) => {
  if (!d) return '';
  const t = new Date(`${d}T00:00:00`);
  return isNaN(t.getTime()) ? d : t.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
};
const span = (p: { valid_from: string | null; valid_to: string | null }) =>
  p.valid_from && p.valid_to ? `${fmt(p.valid_from)} – ${fmt(p.valid_to)}` : p.valid_from ? `from ${fmt(p.valid_from)}` : p.valid_to ? `until ${fmt(p.valid_to)}` : '';

// The list cell (and the read-only view in the Edit form).
export const CheckInCell: React.FC<{ summary: CheckInSummary | null | undefined; hasLogin: boolean }> = ({ summary, hasLogin }) => {
  if (!hasLogin || !summary) return <span className="text-slate-400">—{!hasLogin && <span className="block text-[10.5px]">No login</span>}</span>;
  if (summary.mode === 'any') return <span className="text-slate-500">Any project</span>;
  return (
    <div className="min-w-0">
      {summary.mode === 'branch' && (
        <span className="inline-block text-[9px] font-bold px-1.5 py-0.5 rounded border bg-emerald-50 text-emerald-700 border-emerald-100 mb-0.5">Their Branch</span>
      )}
      <div className="flex flex-wrap gap-1">
        {summary.projects.map((p) => (
          <span
            key={p.name}
            className={`inline-flex flex-wrap items-center gap-x-1 text-[10.5px] font-semibold px-1.5 py-0.5 rounded-lg border ${
              p.active ? 'bg-indigo-50 text-indigo-700 border-indigo-100' : 'bg-slate-50 text-slate-400 border-slate-200 line-through'
            }`}
            title={p.active ? undefined : 'Its dates have run out'}
          >
            {p.name}
            {span(p) && <span className="font-normal opacity-75 whitespace-nowrap">{span(p)}</span>}
          </span>
        ))}
      </div>
      {summary.mode === 'branch' && summary.branch_name && <div className="text-[10.5px] text-slate-400 truncate">Branch: {summary.branch_name}</div>}
      {summary.cannot && (
        <div className="text-[10.5px] font-semibold text-rose-600">
          {summary.mode === 'branch' ? "Can't check in — Branch has no project" : "Can't check in — list ended"}
        </div>
      )}
    </div>
  );
};

// Edit -> Check-in tab.
export const EmployeeCheckInTab: React.FC<{
  token: string;
  name: string;
  userId: number | null;
  summary: CheckInSummary | null | undefined;
  canEdit: boolean;
  projects: { id: number; project_name: string }[];
  onChanged: () => void;
}> = ({ token, name, userId, summary, canEdit, projects, onChanged }) => (
  <div className="space-y-3" data-testid="employee-checkin-tab">
    <div>
      <p className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
        <MapPin className="w-4 h-4 text-slate-400" /> Where {name || 'this person'} may check in
        {userId && !canEdit && <Lock className="w-3.5 h-3.5 text-slate-400" />}
      </p>
      <p className="text-[11px] text-slate-500 mt-0.5">
        The same list as Users → Module Access → Remote Attendance — a change here shows there too.
      </p>
    </div>
    {!userId ? (
      <p className="text-xs text-slate-500 rounded-xl border border-slate-200 p-3">Open a login account for this person first — check-in places belong to a login.</p>
    ) : canEdit ? (
      <div className="rounded-xl border border-slate-200 p-3.5">
        <AttendanceProjectsEditor token={token} userId={userId} projects={projects} onChanged={onChanged} />
      </div>
    ) : (
      <div className="rounded-xl border border-slate-200 p-3.5 text-xs">
        <CheckInCell summary={summary} hasLogin />
        <p className="text-[11px] text-slate-400 mt-2">Only someone with the Users module's "Edit / Add" permission can change it.</p>
      </div>
    )}
    {summary?.cannot && (
      <p className="text-[11.5px] rounded-xl bg-rose-50 text-rose-700 px-3 py-2">
        They can't check in anywhere today — add a project, set new dates, or pick Any project.
      </p>
    )}
  </div>
);

// New Employee -> Check-in tab: chosen here, saved with the employee (POST /api/employees). Nothing is chosen
// beforehand — it has to be set.
export interface NewCheckIn {
  mode: '' | 'any' | 'list' | 'branch';
  projects: AttendanceProjectPick[];
}
export const NewEmployeeCheckIn: React.FC<{
  value: NewCheckIn;
  onChange: (v: NewCheckIn) => void;
  projects: { id: number; project_name: string }[];
  // The Branch picked in the Status tab.
  branch: { branch_name: string; project_name?: string | null } | null;
}> = ({ value, onChange, projects, branch }) => (
  <div className="space-y-3" data-testid="new-employee-checkin">
    <p className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
      <MapPin className="w-4 h-4 text-slate-400" /> Where may this person check in? *
    </p>
    <div className="rounded-xl border border-slate-200 p-3.5 space-y-2">
      <div className="flex rounded-full bg-slate-100 p-0.5 text-[11px] font-semibold" role="radiogroup" aria-label="Allowed projects for check-in">
        {(
          [
            ['any', 'Any project'],
            ['list', 'Only these projects'],
            ['branch', 'Their Branch']
          ] as const
        ).map(([v, label]) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={value.mode === v}
            onClick={() => onChange({ ...value, mode: v })}
            className={`flex-1 py-1.5 rounded-full transition-colors ${value.mode === v ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {value.mode === 'list' ? (
        <PickList picks={value.projects} projects={projects} onChange={(next) => onChange({ ...value, projects: next })} />
      ) : value.mode === 'branch' ? (
        <p className={`text-[11px] ${branch?.project_name ? 'text-slate-600' : 'text-amber-700'}`}>
          {branch?.project_name
            ? `Only ${branch.project_name} — the project of their Branch “${branch.branch_name}”. Changes by itself when their Branch changes.`
            : branch
              ? `Their Branch “${branch.branch_name}” has no project linked (Admin Panel → Branches) — they can’t check in anywhere until it has one.`
              : 'Pick their Branch in the Status tab.'}
        </p>
      ) : (
        <p className="text-[11px] text-slate-500">{value.mode === 'any' ? 'Any of the company’s projects — the person checks in at whichever one they are at.' : 'Pick one of the three.'}</p>
      )}
    </div>
  </div>
);

// The bar over the list when rows are ticked.
export const EmployeeCheckInBulkBar: React.FC<{
  token: string;
  userIds: number[];
  picked: number;
  projects: { id: number; project_name: string }[];
  onClear: () => void;
  onDone: (msg: string) => void;
}> = ({ token, userIds, picked, projects, onClear, onDone }) => {
  const [open, setOpen] = useState(false);
  return (
    <div
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 w-[min(560px,calc(100vw-32px))] flex flex-wrap items-center gap-2 px-4 py-2.5 rounded-2xl bg-white border border-blue-200 shadow-[0_12px_30px_-12px_rgba(15,23,42,0.45)] text-xs"
      data-testid="employee-bulk-bar"
    >
      <span className="font-semibold text-blue-800">{picked} selected</span>
      {picked > userIds.length && <span className="text-slate-500">({picked - userIds.length} without a login skipped)</span>}
      <button
        type="button"
        disabled={!userIds.length}
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-white border border-blue-200 font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
      >
        <MapPin className="w-3.5 h-3.5" /> Check-in projects…
      </button>
      <button type="button" onClick={onClear} className="ml-auto inline-flex items-center gap-1 text-slate-500 hover:text-slate-800">
        <X className="w-3.5 h-3.5" /> Clear
      </button>
      {open && (
        <BulkAttendanceProjectsPopup
          token={token}
          userIds={userIds}
          projects={projects}
          onClose={() => setOpen(false)}
          onDone={(msg) => {
            setOpen(false);
            onDone(msg);
          }}
        />
      )}
    </div>
  );
};
