/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> Departments -> Edit: the Department's teams, each with its own
// Supervisor and members (DepartmentTeams.ts). A person's request goes to their
// own team's Supervisor, then the Head of Department, then the workflow — never
// to another team's Supervisor. One team may also hold "everyone else in the
// Department" (new hires land there by themselves); without it, people in no
// team go straight to the Head.
// Saved with the Department's own Save (the parent calls save()).
//
// Members can come from any Department. "Add people" lists everyone at the
// chosen Work stations ("projects", Employees -> Branch) in a Department (this
// one by default, or all) to tick and add at once, and can add a rule so new
// joiners there join this team by themselves (department_team_auto).

import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { AlertTriangle, Plus, Trash2, X, UserPlus, Sparkles, ChevronDown } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { confirmDialog } from '../lib/confirmDialog';
import { SearchSelect } from './Combobox';
import { fetchAskingWaiting } from '../lib/waitingRequests';

interface Person {
  id: number;
  name: string;
  employee_code: string | null;
  designation: string | null;
  department_id?: number | null;
  department?: string | null;
  branch?: string | null;
  team_id?: number | null;
  team_name?: string | null;
  team_department?: string | null;
}
interface AutoRule { branch: string; department_id: number | null }
interface Team {
  key: string;
  id: number | null;
  name: string;
  supervisor_user_id: string;
  everyone_else: boolean;
  // Requests of this team skip the Head of Department step.
  skip_head: boolean;
  // The Supervisor's own requests skip the Head too.
  supervisor_skip_head: boolean;
  member_ids: number[];
  auto: AutoRule[];
}
export interface DepartmentTeamsEditorHandle {
  save: (headUserId: number | null) => Promise<boolean>;
}

const field = 'block w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none';
const personText = (p: Person) => [p.name, p.employee_code, p.designation, p.department, p.branch].filter(Boolean).join(' · ');
const NO_BRANCH = '(No work station)';
const branchOf = (p: Person) => p.branch || NO_BRANCH;
let seq = 0;

export const DepartmentTeamsEditor = forwardRef<
  DepartmentTeamsEditorHandle,
  { token: string; departmentId: number; departmentName: string; supervisors: { value: string; label: string }[] }
>(function DepartmentTeamsEditor({ token, departmentId, departmentName, supervisors }, ref) {
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [pool, setPool] = useState<Person[]>([]);
  const [error, setError] = useState('');
  // Which teams are open. A department with one team shows it open; with
  // more, each is a one-line summary until tapped. A new team opens on top.
  const [openKeys, setOpenKeys] = useState<Set<string>>(new Set());
  const [focusKey, setFocusKey] = useState('');
  const cardRefs = useRef(new Map<string, HTMLDivElement>());
  useEffect(() => {
    if (!focusKey) return;
    const el = cardRefs.current.get(focusKey);
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    el?.querySelector<HTMLInputElement>('input[data-team-name]')?.focus({ preventScroll: true });
    setFocusKey('');
  }, [focusKey]);

  useEffect(() => {
    let alive = true;
    setTeams(null);
    fetch(apiUrl(`/api/departments/${departmentId}/teams`), { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => {
        const j = await r.json().catch(() => null);
        if (!r.ok) throw new Error(j?.error || `Request failed (${r.status})`);
        if (!alive) return;
        setPeople(j.people || []);
        setPool(j.pool || j.people || []);
        const loaded: Team[] = (j.teams || []).map((t: any) => ({
            key: `t${t.id}`,
            id: t.id,
            name: t.name,
            supervisor_user_id: t.supervisor_user_id ? String(t.supervisor_user_id) : '',
            everyone_else: !!t.everyone_else,
            skip_head: !!t.skip_head,
            supervisor_skip_head: !!t.supervisor_skip_head,
            member_ids: t.member_ids || [],
            auto: t.auto || []
          }));
        setTeams(loaded);
        setOpenKeys(new Set(loaded.length === 1 ? [loaded[0].key] : []));
      })
      .catch((e) => alive && (setError(e.message), setTeams([])));
    return () => {
      alive = false;
    };
  }, [token, departmentId]);

  useImperativeHandle(ref, () => ({
    save: async (headUserId: number | null) => {
      if (!teams) return true;
      const r = await fetchAskingWaiting(
        apiUrl(`/api/departments/${departmentId}/teams`),
        { method: 'PUT', headers: { Authorization: `Bearer ${token}` } },
        {
          head_user_id: headUserId,
          teams: teams.map((t) => ({ id: t.id, name: t.name.trim(), supervisor_user_id: t.supervisor_user_id ? Number(t.supervisor_user_id) : null, everyone_else: t.everyone_else, skip_head: t.skip_head, supervisor_skip_head: t.supervisor_skip_head, member_ids: t.member_ids, auto: t.auto }))
        }
      );
      if (r.cancelled) return false;
      if (!r.res.ok) throw new Error(r.data?.error || 'Could not save the teams.');
      return true;
    }
  }));

  const byId = useMemo(() => new Map(pool.map((p) => [p.id, p])), [pool]);
  const teamOf = useMemo(() => {
    const m = new Map<number, string>();
    for (const t of teams || []) for (const id of t.member_ids) m.set(id, t.key);
    return m;
  }, [teams]);
  const catchAll = (teams || []).find((t) => t.everyone_else);
  const nowIn = (p: Person, here: string) => {
    const k = teamOf.get(p.id);
    if (k) return k === here ? '' : teams?.find((x) => x.key === k)?.name || 'another team';
    // In a team of another Department (moves here if added; unless already moved out locally).
    const ourIds = new Set((teams || []).map((t) => t.id).filter(Boolean));
    return p.team_id && !ourIds.has(p.team_id) ? `${p.team_name}${p.team_department ? ` (${p.team_department})` : ''}` : '';
  };
  // One team per person: into this team, out of the others here.
  const addTo = (key: string, ids: number[], rules: AutoRule[] = []) =>
    setTeams((ts) =>
      (ts || []).map((x) =>
        x.key === key
          ? {
              ...x,
              member_ids: [...x.member_ids.filter((y) => !ids.includes(y)), ...ids],
              auto: [...x.auto, ...rules.filter((r) => !x.auto.some((a) => a.branch.toLowerCase() === r.branch.toLowerCase() && a.department_id === r.department_id))]
            }
          : { ...x, member_ids: x.member_ids.filter((y) => !ids.includes(y)) }
      )
    );
  // A member's own team in ANY Department wins (DepartmentTeams.ts), so someone
  // here who is in another Department's team is not "in no team".
  const ourTeamIds = new Set((teams || []).map((t) => t.id).filter(Boolean));
  const inOtherTeam = (p: Person) => !!p.team_id && !ourTeamIds.has(p.team_id);
  const noTeam = people.filter((p) => !teamOf.has(p.id) && !inOtherTeam(p));
  const elsewhere = people.filter((p) => !teamOf.has(p.id) && inOtherTeam(p));
  const set = (key: string, patch: Partial<Team>) => setTeams((ts) => (ts || []).map((t) => (t.key === key ? { ...t, ...patch } : t)));

  if (!teams) return <p className="text-xs text-slate-500">{error || 'Loading teams…'}</p>;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">
          Teams <span className="normal-case tracking-normal font-normal text-slate-500">— each with its own Supervisor and members</span>
        </p>
        <div className="flex items-center gap-2">
          {teams.length > 1 && (
            <button
              type="button"
              onClick={() => setOpenKeys(openKeys.size === teams.length ? new Set() : new Set(teams.map((t) => t.key)))}
              className="text-xs font-semibold text-slate-600 hover:underline"
            >
              {openKeys.size === teams.length ? 'Collapse all' : 'Open all'}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const key = `n${++seq}`;
              // On top, open, and the name box focused — no scrolling down to find it.
              setTeams((ts) => [{ key, id: null, name: '', supervisor_user_id: '', everyone_else: false, skip_head: false, supervisor_skip_head: false, member_ids: [], auto: [] }, ...(ts || [])]);
              setOpenKeys((o) => new Set([...o, key]));
              setFocusKey(key);
            }}
            className="inline-flex items-center gap-1 h-8 px-3 rounded-full border border-dashed border-orange-300 bg-orange-50 text-orange-700 text-xs font-semibold"
          >
            <Plus className="w-3.5 h-3.5" /> Add team
          </button>
        </div>
      </div>
      {error && <div className="text-xs px-3 py-2 rounded-xl bg-rose-50 text-rose-700">{error}</div>}
      {!teams.length && <p className="text-xs text-slate-500">No teams yet. Without a team, everyone's requests go to the Head of Department, then the workflow.</p>}
      <div className="grid gap-3">
        {teams.map((t, i) => {
          const isOpen = openKeys.has(t.key);
          const toggle = () => setOpenKeys((o) => { const y = new Set(o); isOpen ? y.delete(t.key) : y.add(t.key); return y; });
          const sup = supervisors.find((x) => x.value === t.supervisor_user_id)?.label.split(' · ')[0] || '';
          return (
          <div key={t.key} ref={(el) => { if (el) cardRefs.current.set(t.key, el); else cardRefs.current.delete(t.key); }} className="rounded-2xl border border-slate-200 bg-slate-50/60 p-3 space-y-2.5">
            <div className="flex items-center gap-2">
              <button type="button" aria-expanded={isOpen} onClick={toggle} className="flex-1 min-w-0 flex items-center gap-2 text-left rounded-xl px-1 py-0.5 hover:bg-white/70">
                <ChevronDown className={`w-4 h-4 shrink-0 text-slate-500 transition-transform ${isOpen ? '' : '-rotate-90'}`} />
                <span className="min-w-0">
                  <span className={`block text-sm font-bold truncate ${t.name.trim() ? 'text-slate-900' : 'text-slate-400 italic'}`}>{t.name.trim() || 'New team — give it a name'}</span>
                  <span className="block text-[11px] text-slate-500 truncate">
                    {sup ? `Supervisor: ${sup}` : <span className="text-orange-600 font-semibold">No supervisor</span>}
                    {` · ${t.member_ids.length} ${t.member_ids.length === 1 ? 'member' : 'members'}`}
                    {t.auto.length > 0 && ` · new joiners at ${t.auto.length} ${t.auto.length === 1 ? 'project' : 'projects'}`}
                    {t.everyone_else && ' · everyone else'}
                    {t.skip_head && <span className="text-orange-700 font-semibold"> · skips Head</span>}
                    {t.supervisor_skip_head && <span className="text-amber-700 font-semibold"> · Supervisor skips Head</span>}
                  </span>
                </span>
              </button>
              <button
                type="button"
                aria-label={`Remove team ${t.name || i + 1}`}
                onClick={async () => {
                  if (await confirmDialog(`Remove the team "${t.name || 'new team'}"? Its people go to the "everyone else" team, or to the Head of Department.`, { confirmLabel: 'Remove', tone: 'danger' }))
                    setTeams((ts) => (ts || []).filter((x) => x.key !== t.key));
                }}
                className="p-2 rounded-lg text-rose-600 hover:bg-rose-50 shrink-0"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
            {isOpen && (<>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Team name</label>
              <input data-team-name aria-label={`Team ${i + 1} name`} className={`${field} font-semibold`} value={t.name} onChange={(e) => set(t.key, { name: e.target.value })} placeholder="e.g. Accounts team" />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Supervisor</label>
              <SearchSelect aria-label={`Supervisor of ${t.name || `team ${i + 1}`}`} className={field} value={t.supervisor_user_id} onChange={(e) => set(t.key, { supervisor_user_id: e.target.value })}>
                <option value="">— Select supervisor —</option>
                {supervisors.map((s) => (
                  <option key={s.value} value={s.value}>{s.label}</option>
                ))}
              </SearchSelect>
            </div>
            <AddPeople
              teamName={t.name || `team ${i + 1}`}
              departmentId={departmentId}
              departmentName={departmentName}
              pool={pool}
              memberIds={t.member_ids}
              nowIn={(p) => nowIn(p, t.key)}
              onAdd={(ids, rules) => addTo(t.key, ids, rules)}
            />
            {t.auto.length > 0 && (
              <div className="flex flex-wrap gap-1.5" aria-label="New joiners added by themselves">
                {t.auto.map((r) => (
                  <span key={`${r.branch}|${r.department_id}`} className="inline-flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-full bg-emerald-50 text-emerald-800 text-[11px] font-semibold">
                    <Sparkles className="w-3 h-3" /> New joiners · {r.branch} · {r.department_id ? pool.find((p) => p.department_id === r.department_id)?.department || (r.department_id === departmentId ? departmentName : 'Department') : 'any department'}
                    <button type="button" aria-label={`Stop adding new joiners at ${r.branch}`} onClick={() => set(t.key, { auto: t.auto.filter((x) => x !== r) })} className="p-0.5 rounded-full hover:bg-emerald-100">
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            {t.member_ids.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold text-slate-600">Members — {t.member_ids.length}, by work station</p>
                {[...t.member_ids.reduce((m, id) => { const p = byId.get(id); const b = p ? branchOf(p) : NO_BRANCH; m.set(b, [...(m.get(b) || []), id]); return m; }, new Map<string, number[]>())]
                  .sort((a, b) => b[1].length - a[1].length)
                  .map(([b, ids]) => (
                    <div key={b} className="rounded-xl bg-white border border-slate-200 px-2.5 py-2">
                      <div className="flex items-center justify-between gap-2 mb-1.5 text-[11px] font-bold text-slate-700">
                        <span>{b} <span className="font-medium text-slate-500">· {ids.length}</span></span>
                        <button type="button" className="font-semibold text-rose-600 hover:underline" onClick={() => set(t.key, { member_ids: t.member_ids.filter((x) => !ids.includes(x)) })}>
                          Remove all
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {ids.map((id) => {
                          const p = byId.get(id);
                          const other = p?.department_id && p.department_id !== departmentId ? p.department : '';
                          return (
                            <span key={id} className="inline-flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-full bg-blue-50 text-blue-700 text-xs font-semibold" title={p ? personText(p) : undefined}>
                              {p?.name || `#${id}`}
                              {other && <span className="text-[10px] font-medium text-blue-500">· {other}</span>}
                              <button type="button" aria-label={`Take ${p?.name || id} out of ${t.name}`} onClick={() => set(t.key, { member_ids: t.member_ids.filter((x) => x !== id) })} className="p-0.5 rounded-full hover:bg-blue-100">
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  ))}
              </div>
            )}
            <SearchSelect
              aria-label={`Add member to ${t.name || `team ${i + 1}`}`}
              className={field}
              value=""
              onChange={(e) => {
                const id = Number(e.target.value);
                if (!id) return;
                // One team per person: taken out of any other team.
                addTo(t.key, [id]);
              }}
            >
              <option value="">— Add one person (any department) —</option>
              {pool
                .filter((p) => teamOf.get(p.id) !== t.key)
                .map((p) => {
                  const w = nowIn(p, t.key);
                  return (
                    <option key={p.id} value={String(p.id)}>
                      {personText(p)}
                      {w ? ` (now in ${w})` : ''}
                    </option>
                  );
                })}
            </SearchSelect>
            <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 accent-blue-600"
                checked={t.everyone_else}
                onChange={(e) => setTeams((ts) => (ts || []).map((x) => ({ ...x, everyone_else: x.key === t.key ? e.target.checked : e.target.checked ? false : x.everyone_else })))}
              />
              <span>
                Also everyone else in {departmentName} (people in no other team, new hires too)
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 accent-orange-600"
                aria-label={`${t.name || 'This team'} skips the Head of Department`}
                checked={t.skip_head}
                onChange={(e) => set(t.key, { skip_head: e.target.checked })}
              />
              <span>
                <b>Skip the Head of Department</b> — this team's requests go from its Supervisor straight to the Approval Template
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 accent-amber-600"
                aria-label={`The Supervisor of ${t.name || 'this team'} skips the Head of Department`}
                checked={t.supervisor_skip_head}
                onChange={(e) => set(t.key, { supervisor_skip_head: e.target.checked })}
              />
              <span>
                <b>Its Supervisor skips the Head too</b> — {sup || 'the Supervisor'}'s own requests (leave, claims…) go straight to the Approval Template, not to the Head of Department
              </span>
            </label>
            </>)}
          </div>
          );
        })}
      </div>
      {elsewhere.length > 0 && (
        <p className="text-[11px] text-slate-500">
          {elsewhere.length} {elsewhere.length === 1 ? 'person' : 'people'} of {departmentName} {elsewhere.length === 1 ? 'is' : 'are'} in another Department's team —{' '}
          {elsewhere.slice(0, 3).map((p) => `${p.name} (${p.team_name}${p.team_department ? `, ${p.team_department}` : ''})`).join('; ')}
          {elsewhere.length > 3 ? '…' : ''}. Their requests go to that team's Supervisor.
        </p>
      )}
      {!catchAll && noTeam.length > 0 && (
        <NoTeamList
          people={noTeam}
          departmentName={departmentName}
          teams={teams.map((t, i) => ({ key: t.key, name: t.name.trim() || `Team ${i + 1}` }))}
          onAdd={(key, ids) => addTo(key, ids)}
        />
      )}
      <p className="text-[11px] text-slate-500">
        Approval: own team's Supervisor → Head of Department → the Approval Template. Someone with a Direct Supervisor (Employees → Supervisor) goes to that person instead of the team Supervisor.
      </p>
    </div>
  );
});

// Team -> "Add people": pick Work stations (projects) first — one Supervisor
// often has people at several — then the Department: this Department to
// start with, and its people there are ticked by themselves (except anyone
// already in another team, who would be moved). Another Department's people
// can be shown and ticked by hand, since a team may hold people from other
// Departments. Optionally new joiners there — of this Department only —
// join this team by themselves. "Add one person" still picks anyone.
const NO_DEPT = '0';
const deptKey = (p: Person) => (p.department_id ? String(p.department_id) : NO_DEPT);

function AddPeople({
  teamName,
  departmentId,
  departmentName,
  pool,
  memberIds,
  nowIn,
  onAdd
}: {
  teamName: string;
  departmentId: number;
  departmentName: string;
  pool: Person[];
  memberIds: number[];
  nowIn: (p: Person) => string;
  onAdd: (ids: number[], rules: AutoRule[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [branches, setBranches] = useState<Set<string>>(new Set());
  const [bq, setBq] = useState('');
  // null = every Department; otherwise the Departments picked. This
  // Department to start with (a Department not saved yet has no id: all).
  const ownKey = departmentId ? String(departmentId) : null;
  const startDepts = () => (ownKey ? new Set([ownKey]) : null);
  const [depts, setDepts] = useState<Set<string> | null>(startDepts);
  const [q, setQ] = useState('');
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [auto, setAuto] = useState(true);
  const [done, setDone] = useState('');
  const members = useMemo(() => new Set(memberIds), [memberIds]);
  const deptName = (k: string, p?: Person) =>
    k === NO_DEPT ? '(No department)' : Number(k) === departmentId ? departmentName : p?.department || 'Department';

  // Every Work station, with how many people are there (any Department).
  const stations = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of pool) m.set(branchOf(p), (m.get(branchOf(p)) || 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [pool]);
  const atStations = useMemo(() => pool.filter((p) => branches.has(branchOf(p))), [pool, branches]);
  // The Departments people at the picked Work stations belong to.
  const deptsHere = useMemo(() => {
    const m = new Map<string, { name: string; n: number }>();
    for (const p of atStations) {
      const k = deptKey(p);
      const e = m.get(k) || { name: deptName(k, p), n: 0 };
      e.n++;
      m.set(k, e);
    }
    return [...m].sort((a, b) => (Number(b[0]) === departmentId ? 1 : 0) - (Number(a[0]) === departmentId ? 1 : 0) || b[1].n - a[1].n || a[1].name.localeCompare(b[1].name));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atStations, departmentId, departmentName]);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return atStations.filter(
      (p) => (!depts || depts.has(deptKey(p))) && !members.has(p.id) && (!s || [p.name, p.employee_code, p.designation].some((v) => String(v || '').toLowerCase().includes(s)))
    );
  }, [atStations, depts, q, members]);
  const groups = useMemo(() => {
    const m = new Map<string, Person[]>();
    for (const p of list) m.set(branchOf(p), [...(m.get(branchOf(p)) || []), p]);
    return [...m].sort((a, b) => a[0].localeCompare(b[0]));
  }, [list]);
  // This Department's people at the picked projects are ticked by
  // themselves, each time the projects or Departments change — not anyone
  // in another team now (ticking them moves them here).
  useEffect(() => {
    if (!ownKey) return setTicked(new Set());
    setTicked(new Set(atStations.filter((p) => deptKey(p) === ownKey && !members.has(p.id) && !nowIn(p)).map((p) => p.id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branches, depts, ownKey]);
  const ownHere = ownKey ? atStations.filter((p) => deptKey(p) === ownKey).length : 0;
  const picked = list.filter((p) => ticked.has(p.id));
  const moving = picked.filter((p) => nowIn(p)).length;
  const others = picked.filter((p) => p.department_id !== departmentId).length;
  const chip = 'px-2.5 py-1 rounded-full border text-[11px] font-semibold';
  const on = (x: boolean) => (x ? 'bg-orange-500 border-orange-500 text-white' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50');
  const count = (x: boolean) => (x ? 'text-white/80' : 'text-slate-400');
  const tick = (ids: number[], v: boolean) => setTicked((x) => { const y = new Set(x); ids.forEach((id) => (v ? y.add(id) : y.delete(id))); return y; });
  const shownStations = stations.filter(([b]) => b.toLowerCase().includes(bq.trim().toLowerCase()) || branches.has(b));
  // New joiners: of this Department only (any department only when the
  // Department isn't saved yet and has no id).
  const deptLabel = ownKey ? `${departmentName || 'this department'} only` : 'any department';

  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} className="w-full inline-flex items-center justify-center gap-1.5 h-9 rounded-xl border border-dashed border-orange-300 bg-orange-50 text-orange-700 text-xs font-semibold">
        <UserPlus className="w-3.5 h-3.5" /> Add people by project
      </button>
    );
  return (
    <div className="rounded-2xl border-2 border-orange-300 bg-white p-3 space-y-3" aria-label={`Add people to ${teamName}`}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-bold text-slate-800">Add people by project</p>
        <button type="button" aria-label="Close add people" onClick={() => setOpen(false)} className="p-1 rounded-full text-slate-500 hover:bg-slate-100"><X className="w-3.5 h-3.5" /></button>
      </div>
      <div className="space-y-1.5">
        <p className="text-[11px] font-semibold text-slate-600">1 · Project / Work station <span className="font-normal text-slate-500">— pick one or more</span></p>
        {stations.length > 8 && (
          <input aria-label="Search projects" className={field} value={bq} onChange={(e) => setBq(e.target.value)} placeholder="Search projects" />
        )}
        <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto">
          {stations.length === 0 && <span className="text-[11px] text-slate-500">Nobody to add.</span>}
          {shownStations.map(([b, n]) => {
            const x = branches.has(b);
            return (
              <button key={b} type="button" aria-pressed={x} onClick={() => setBranches((s) => { const y = new Set(s); x ? y.delete(b) : y.add(b); return y; })} className={`${chip} ${on(x)}`}>
                {b} <span className={count(x)}>{n}</span>
              </button>
            );
          })}
        </div>
      </div>
      {branches.size > 0 && (
        <>
          <div className="space-y-1.5">
            <p className="text-[11px] font-semibold text-slate-600">2 · Department <span className="font-normal text-slate-500">— {ownKey ? `${departmentName || 'this department'} is picked; tap another to add its people too` : 'of the people at these projects'}</span></p>
            <div className="flex flex-wrap gap-1.5">
              {[...(ownKey && !deptsHere.some(([k]) => k === ownKey) ? [[ownKey, { name: departmentName || 'This department', n: 0 }] as [string, { name: string; n: number }]] : []), ...deptsHere].map(([k, d]) => {
                const x = !!depts && depts.has(k);
                return (
                  <button key={k} type="button" aria-pressed={x}
                    onClick={() => setDepts((s) => { const y = new Set(s || []); x ? y.delete(k) : y.add(k); return y.size ? y : startDepts(); })}
                    className={`${chip} ${on(x)}`}>
                    {d.name} <span className={count(x)}>{d.n}</span>
                  </button>
                );
              })}
              <button type="button" aria-pressed={!depts} onClick={() => setDepts((s) => (s ? null : startDepts()))} className={`${chip} ${on(!depts)}`}>
                All departments <span className={count(!depts)}>{atStations.length}</span>
              </button>
            </div>
            {ownKey && ownHere === 0 && (
              <p className="text-[11px] px-2.5 py-1.5 rounded-lg bg-slate-50 border border-dashed border-slate-300 text-slate-600">
                Nobody from {departmentName || 'this department'} at {[...branches].join(', ')}. To take someone from another department, tap it above, or use "Add one person" below.
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <p className="text-[11px] font-semibold text-slate-600">3 · Who to add</p>
            <input aria-label="Search the list" className={field} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search — name, Employee ID, designation" />
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="text-slate-500">{list.length} not in this team yet · {picked.length} ticked</span>
              <span className="flex gap-3">
                <button type="button" className="font-semibold text-orange-700 hover:underline" onClick={() => setTicked(new Set(list.map((p) => p.id)))}>Select all</button>
                <button type="button" className="font-semibold text-slate-500 hover:underline" onClick={() => setTicked(new Set())}>Clear</button>
              </span>
            </div>
            <div className="max-h-64 overflow-y-auto rounded-xl border border-slate-200" role="list">
              {list.length === 0 && <p className="px-3 py-3 text-[11px] text-slate-500">Everyone here is already in this team.</p>}
              {groups.map(([b, ps]) => {
                const all = ps.every((p) => ticked.has(p.id));
                return (
                  <div key={b}>
                    <div className="sticky top-0 z-[1] flex items-center justify-between gap-2 px-3 py-1.5 bg-slate-50 border-b border-slate-200 text-[11px]">
                      <span className="font-bold text-slate-700">{b} · {ps.length}</span>
                      <button type="button" className="font-semibold text-orange-700 hover:underline" onClick={() => tick(ps.map((p) => p.id), !all)}>
                        {all ? 'Untick this project' : 'Everyone at this project'}
                      </button>
                    </div>
                    {ps.map((p) => {
                      const w = nowIn(p);
                      return (
                        <label key={p.id} role="listitem" className="flex items-start gap-2 px-3 py-1.5 text-xs cursor-pointer hover:bg-slate-50 border-b border-slate-100 last:border-b-0">
                          <input type="checkbox" className="mt-0.5 accent-orange-500" checked={ticked.has(p.id)} onChange={(e) => tick([p.id], e.target.checked)} />
                          <span className="flex-1 min-w-0">
                            <span className="font-semibold text-slate-800">{p.name}</span>
                            <span className="text-slate-500"> · {[p.employee_code, p.designation, p.department].filter(Boolean).join(' · ')}</span>
                            {w && <span className="block text-[10px] font-semibold text-amber-700">now in {w}</span>}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
          {(moving > 0 || others > 0) && (
            <div className="text-[11px] px-2.5 py-1.5 rounded-lg bg-amber-50 text-amber-800 space-y-0.5">
              {moving > 0 && <p>{moving} {moving === 1 ? 'is' : 'are'} in another team now — adding moves them here.</p>}
              {others > 0 && <p>{others} from another department: their requests come to this team's Supervisor, then their own department's Head.</p>}
            </div>
          )}
          <label className="flex items-start gap-2 text-[11px] text-slate-700 cursor-pointer">
            <input type="checkbox" className="mt-0.5 accent-emerald-600" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
            <span>Also add <b>new joiners</b> at {[...branches].filter((b) => b !== NO_BRANCH).join(', ') || 'these work stations'} ({deptLabel}) to this team by themselves</span>
          </label>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-emerald-700">{done}</span>
            <button
              type="button"
              disabled={!picked.length && !auto}
              onClick={() => {
                const bs = [...branches].filter((b) => b !== NO_BRANCH);
                const ds: (number | null)[] = ownKey ? [Number(ownKey)] : [null];
                const rules = auto ? bs.flatMap((b) => ds.map((d) => ({ branch: b, department_id: d }))) : [];
                onAdd(picked.map((p) => p.id), rules);
                setDone(`${picked.length} added${rules.length ? ' · new joiners too' : ''} — Save Changes to keep it`);
                setTicked(new Set());
              }}
              className="inline-flex items-center gap-1.5 h-8 px-4 rounded-full bg-orange-500 text-white text-xs font-bold disabled:opacity-40"
            >
              <UserPlus className="w-3.5 h-3.5" /> {picked.length ? `Add ${picked.length} to team` : 'Add the rule'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// The Department's people in no team (their requests go to the Head): the
// first few names, and "Show all" opens the whole list — name, ID,
// designation, work station — to put someone, or the ticked ones, in a team
// (kept with the Department's own Save), or to download as Excel.
function NoTeamList({
  people,
  departmentName,
  teams,
  onAdd
}: {
  people: Person[];
  departmentName: string;
  teams: { key: string; name: string }[];
  onAdd: (teamKey: string, ids: number[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [bulkTeam, setBulkTeam] = useState('');
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = people.filter((p) => words.every((w) => personText(p).toLowerCase().includes(w)));
  const ticked = shown.filter((p) => picked.has(p.id));
  const add = (key: string, ids: number[]) => {
    if (!key || !ids.length) return;
    onAdd(key, ids);
    setPicked((cur) => new Set([...cur].filter((id) => !ids.includes(id))));
  };
  const exportExcel = () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ['Employee', 'Employee ID', 'Designation', 'Department', 'Work station'],
      ...people.map((p) => [p.name, p.employee_code || '', p.designation || '', p.department || departmentName, p.branch || ''])
    ]);
    ws['!cols'] = [{ wch: 30 }, { wch: 14 }, { wch: 26 }, { wch: 24 }, { wch: 28 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'No team');
    XLSX.writeFile(wb, `${departmentName.replace(/[^\w-]+/g, '-')}-No-team.xlsx`);
  };
  return (
    <div className="rounded-xl bg-orange-50 border border-orange-200 text-xs text-orange-800 overflow-hidden">
      <div className="flex items-start gap-2 px-3 py-2">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
        <span className="flex-1">
          {people.length} {people.length === 1 ? 'person' : 'people'} in {departmentName} in no team
          {!open && (
            <>
              {' '}({people.slice(0, 4).map((p) => p.name).join(', ')}
              {people.length > 4 ? '…' : ''})
            </>
          )}{' '}
          — their requests go to the Head of Department, then the workflow.
        </span>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="shrink-0 rounded-full border border-orange-300 bg-white/70 px-2.5 py-1 font-semibold text-orange-700 hover:bg-white whitespace-nowrap"
        >
          {open ? 'Hide list' : `Show all ${people.length}`}
        </button>
      </div>
      {open && (
        <div className="border-t border-orange-200">
          <div className="flex flex-wrap items-center gap-2 px-3 py-2">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search name, ID, designation, work station"
              className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-lg border border-orange-200 bg-white text-slate-800 text-xs"
            />
            {teams.length > 0 && (
              <>
                <SearchSelect aria-label="Team for the ticked people" className="px-2.5 py-1.5 rounded-lg border border-orange-200 bg-white text-slate-800 text-xs" value={bulkTeam} onChange={(e) => setBulkTeam(e.target.value)}>
                  <option value="">— Team for ticked —</option>
                  {teams.map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.name}
                    </option>
                  ))}
                </SearchSelect>
                <button
                  type="button"
                  disabled={!bulkTeam || !ticked.length}
                  onClick={() => add(bulkTeam, ticked.map((p) => p.id))}
                  className="px-3 py-1.5 rounded-lg bg-orange-600 text-white font-semibold disabled:opacity-40 whitespace-nowrap"
                >
                  Add {ticked.length || ''} to team
                </button>
              </>
            )}
            <button type="button" onClick={exportExcel} className="px-3 py-1.5 rounded-lg border border-orange-300 bg-white text-orange-700 font-semibold whitespace-nowrap">
              Excel
            </button>
          </div>
          <div className="max-h-72 overflow-auto bg-white">
            <table className="w-full text-xs text-slate-700">
              <thead className="sticky top-0 bg-orange-100/90 text-[10.5px] uppercase tracking-wide text-orange-900">
                <tr>
                  <th className="px-2 py-1.5 w-7">
                    <input
                      type="checkbox"
                      aria-label="Tick all shown"
                      checked={shown.length > 0 && ticked.length === shown.length}
                      onChange={(e) => setPicked(e.target.checked ? new Set(shown.map((p) => p.id)) : new Set())}
                    />
                  </th>
                  <th className="px-2 py-1.5 text-left">Employee</th>
                  <th className="px-2 py-1.5 text-left">Designation</th>
                  <th className="px-2 py-1.5 text-left">Work station</th>
                  <th className="px-2 py-1.5 text-left">Add to team</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-orange-100">
                {shown.map((p) => (
                  <tr key={p.id}>
                    <td className="px-2 py-1.5">
                      <input
                        type="checkbox"
                        aria-label={`Tick ${p.name}`}
                        checked={picked.has(p.id)}
                        onChange={(e) =>
                          setPicked((cur) => {
                            const next = new Set(cur);
                            if (e.target.checked) next.add(p.id);
                            else next.delete(p.id);
                            return next;
                          })
                        }
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <div className="font-semibold text-slate-900">{p.name}</div>
                      {p.employee_code && <div className="text-[11px] text-slate-500">{p.employee_code}</div>}
                    </td>
                    <td className="px-2 py-1.5">{p.designation || '—'}</td>
                    <td className="px-2 py-1.5">{p.branch || '—'}</td>
                    <td className="px-2 py-1.5">
                      {teams.length ? (
                        <SearchSelect aria-label={`Team for ${p.name}`} className="px-2 py-1 rounded-lg border border-slate-200 bg-white text-xs" value="" onChange={(e) => add(e.target.value, [p.id])}>
                          <option value="">— Team —</option>
                          {teams.map((t) => (
                            <option key={t.key} value={t.key}>
                              {t.name}
                            </option>
                          ))}
                        </SearchSelect>
                      ) : (
                        <span className="text-slate-400">Add a team first</span>
                      )}
                    </td>
                  </tr>
                ))}
                {!shown.length && (
                  <tr>
                    <td colSpan={5} className="px-2 py-4 text-center text-slate-500">
                      No one matches the search.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="px-3 py-1.5 text-[11px] text-orange-700">Added people leave this list; Save Changes keeps it.</p>
        </div>
      )}
    </div>
  );
}
