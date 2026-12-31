import React, { useCallback, useEffect, useState } from 'react';
import { Lock, Users2 } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { SearchSelect } from './Combobox';
import { fetchAskingWaiting } from '../lib/waitingRequests';

// Where an employee's Supervisor comes from (GET /api/employees reports_to_source):
// their Direct Supervisor (Edit -> Supervisor), their team's Supervisor, or the
// Head of their Department — the first one set is who their requests go to.
export const SupervisorSourceTag: React.FC<{ source: 'direct' | 'team' | 'head' }> = ({ source }) => {
  const look = source === 'direct' ? 'bg-sky-50 text-sky-700 border-sky-100' : source === 'team' ? 'bg-violet-50 text-violet-700 border-violet-100' : 'bg-emerald-50 text-emerald-700 border-emerald-100';
  return <span className={`inline-block text-[9px] font-bold px-1.5 py-0.5 rounded border ${look}`}>{source === 'direct' ? 'Direct' : source === 'team' ? 'Team' : 'Head'}</span>;
};

// Employees -> Edit -> Supervisor: who this person's requests go to from the
// Department (team Supervisor or Head), and the team they are in. Changing
// the team needs the Departments page's Edit / Add power (can_edit from
// GET /api/employees/:id/team; the PUT checks it again).
interface TeamInfo {
  team_id: number | null;
  everyone_else_team: { id: number; name: string } | null;
  from: { name: string; source: 'team' | 'head'; why: string | null } | null;
  has_login: boolean;
  can_edit: boolean;
  teams: { id: number; name: string; department: string | null; supervisor_name: string | null; everyone_else: boolean }[];
}

export const EmployeeTeamCard: React.FC<{ token: string; employeeId: number; hasDirect: boolean; onSaved?: () => void }> = ({ token, employeeId, hasDirect, onSaved }) => {
  const [info, setInfo] = useState<TeamInfo | null>(null);
  const [error, setError] = useState('');
  const [pick, setPick] = useState('');
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await fetch(apiUrl(`/api/employees/${employeeId}/team`), { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't load the team.");
      setInfo(data);
      setPick(data.team_id ? String(data.team_id) : '');
    } catch (e: any) {
      setError(e.message);
    }
  }, [token, employeeId]);
  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    setSaving(true);
    setNote('');
    setError('');
    try {
      const r = await fetchAskingWaiting(apiUrl(`/api/employees/${employeeId}/team`), { method: 'PUT', headers: { Authorization: `Bearer ${token}` } }, { team_id: pick ? Number(pick) : null });
      if (r.cancelled) return;
      const { res, data } = r;
      if (!res.ok) throw new Error(data.error || "Couldn't save the team.");
      setNote('Team saved.');
      await load();
      onSaved?.();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  if (!info) {
    return error ? <p className="text-xs text-red-600">{error}</p> : <p className="text-xs text-slate-400">Loading…</p>;
  }
  const current = info.teams.find((t) => t.id === info.team_id) || null;
  const label = (t: TeamInfo['teams'][number]) => [t.name, t.department, t.supervisor_name ? `Supervisor: ${t.supervisor_name}` : 'No Supervisor'].filter(Boolean).join(' · ');
  const changed = (pick || '') !== (info.team_id ? String(info.team_id) : '');

  return (
    <div className="rounded-xl border border-dashed border-amber-300 bg-amber-50/40 p-3.5 space-y-3" data-testid="employee-team-card">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">From the Department</p>
        {info.from ? (
          <p className="text-sm text-slate-800 mt-1 flex flex-wrap items-center gap-1.5">
            <span className="font-semibold">{info.from.name}</span>
            <SupervisorSourceTag source={info.from.source} />
            {info.from.why && <span className="text-[11px] text-slate-500">{info.from.why}</span>}
          </p>
        ) : (
          <p className="text-sm mt-1 text-rose-600 font-semibold">Not set — no team Supervisor or Head</p>
        )}
        <p className="text-[11px] text-slate-500 mt-1">
          {hasDirect
            ? 'A Direct Supervisor is set below, so their requests go to the Direct Supervisor first, not this one.'
            : 'A Direct Supervisor added below comes first; without one, their requests go here.'}
        </p>
      </div>

      <div>
        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1 flex items-center gap-1">
          <Users2 className="w-3.5 h-3.5 text-slate-400" /> Team
          {!info.can_edit && <Lock className="w-3 h-3 text-slate-400" />}
        </label>
        {!info.has_login ? (
          <p className="text-xs text-slate-500">
            {current ? <span className="font-semibold text-slate-700">{label(current)}. </span> : null}
            Open a login account for this person first — a team only routes the requests of someone who can log in.
          </p>
        ) : !info.can_edit ? (
          <p className="text-xs text-slate-700" title="Only someone who can edit Departments can change a team">
            {current ? label(current) : info.everyone_else_team ? `${info.everyone_else_team.name} (everyone else in the Department)` : 'No team'}
            <span className="block text-[11px] text-slate-400 mt-0.5">Only someone with the Departments "Edit / Add" permission can change it.</span>
          </p>
        ) : (
          <div className="flex flex-col sm:flex-row gap-2 sm:items-start">
            <div className="flex-1 min-w-0" data-testid="employee-team-picker">
              <SearchSelect value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Team" className="w-full text-sm px-3 py-2 bg-white border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none">
                <option value="">— No team (Supervisor step skipped) —</option>
                {info.teams.map((t) => (
                  <option key={t.id} value={String(t.id)}>
                    {label(t)}
                  </option>
                ))}
              </SearchSelect>
              {!pick && info.everyone_else_team && (
                <p className="text-[11px] text-slate-500 mt-1">In no team of their own: "{info.everyone_else_team.name}" (everyone else in the Department) holds them.</p>
              )}
              <p className="text-[11px] text-slate-400 mt-1">Saving moves them out of any other team — a person is in one team only.</p>
            </div>
            <button
              type="button"
              disabled={!changed || saving}
              onClick={save}
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save team'}
            </button>
          </div>
        )}
        {note && <p className="text-[11px] text-emerald-700 mt-1">{note}</p>}
        {error && <p className="text-[11px] text-red-600 mt-1">{error}</p>}
      </div>
    </div>
  );
};

// Employees -> Add Employee -> Supervisor: the same choice before the record
// exists. The team is saved with the employee (POST /api/employees team_id).
interface NewTeamInfo {
  can_edit: boolean;
  teams: { id: number; name: string; department_id: number; department: string | null; supervisor_name: string | null; everyone_else: boolean }[];
  heads: { department_id: number; name: string }[];
  rules: { team_id: number; branch: string; department_id: number | null }[];
}

export const NewEmployeeTeam: React.FC<{
  token: string;
  departmentId: number | null;
  branchName: string | null;
  // Active, with a login: the only people a team can hold.
  canJoin: boolean;
  value: string;
  onChange: (teamId: string) => void;
}> = ({ token, departmentId, branchName, canJoin, value, onChange }) => {
  const [info, setInfo] = useState<NewTeamInfo | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setError('');
    try {
      const res = await fetch(apiUrl('/api/employees/new/team'), { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't load the teams.");
      setInfo(data);
    } catch (e: any) {
      setError(e.message || "Couldn't load the teams.");
    }
  }, [token]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!info) {
    return error ? (
      <p className="text-xs text-red-600">
        {error} <button type="button" onClick={() => void load()} className="font-semibold underline">Retry</button>
      </p>
    ) : (
      <p className="text-xs text-slate-400">Loading…</p>
    );
  }
  const same = (a: string | null, b: string | null) => (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();
  const picked = info.teams.find((t) => String(t.id) === value) || null;
  // Left blank: the first new-joiner rule that fits, else the Department's "everyone else" team.
  const rule = canJoin && branchName ? info.rules.find((r) => same(r.branch, branchName) && (r.department_id == null || r.department_id === departmentId)) : undefined;
  const byRule = rule ? info.teams.find((t) => t.id === rule.team_id) || null : null;
  const catchAll = departmentId ? info.teams.find((t) => t.everyone_else && t.department_id === departmentId) || null : null;
  const team = picked || byRule || catchAll;
  const head = departmentId ? info.heads.find((h) => h.department_id === departmentId) || null : null;
  const from = team?.supervisor_name ? { name: team.supervisor_name, source: 'team' as const, why: team.name } : head ? { name: head.name, source: 'head' as const, why: null } : null;
  const label = (t: NewTeamInfo['teams'][number]) => [t.name, t.department, t.supervisor_name ? `Supervisor: ${t.supervisor_name}` : 'No Supervisor'].filter(Boolean).join(' · ');
  // The chosen Department's teams first.
  const teams = [...info.teams].sort((a, b) => Number(b.department_id === departmentId) - Number(a.department_id === departmentId));

  return (
    <div className="rounded-xl border border-dashed border-amber-300 bg-amber-50/40 p-3.5 space-y-3" data-testid="new-employee-team">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">From the Department</p>
        {from ? (
          <p className="text-sm text-slate-800 mt-1 flex flex-wrap items-center gap-1.5">
            <span className="font-semibold">{from.name}</span>
            <SupervisorSourceTag source={from.source} />
            {from.why && <span className="text-[11px] text-slate-500">{from.why}</span>}
          </p>
        ) : (
          <p className="text-sm mt-1 text-slate-500">{departmentId ? 'Not set — no team Supervisor or Head' : 'Pick the Department (Employee Info) first.'}</p>
        )}
        <p className="text-[11px] text-slate-500 mt-1">Requests go to the Direct Supervisor above first, not this one.</p>
      </div>
      <div>
        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1 flex items-center gap-1">
          <Users2 className="w-3.5 h-3.5 text-slate-400" /> Team
          {!info.can_edit && <Lock className="w-3 h-3 text-slate-400" />}
        </label>
        {!canJoin ? (
          <p className="text-xs text-slate-500">A team only holds an active employee with a login account.</p>
        ) : !info.can_edit ? (
          <p className="text-xs text-slate-700">
            {team ? label(team) : 'No team'}
            <span className="block text-[11px] text-slate-400 mt-0.5">Only someone with the Departments "Edit / Add" permission can choose it.</span>
          </p>
        ) : (
          <div className="sm:max-w-xl" data-testid="new-employee-team-picker">
            <SearchSelect value={value} onChange={(e) => onChange(e.target.value)} aria-label="Team" className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none">
              <option value="">— Select team (optional) —</option>
              {teams.map((t) => (
                <option key={t.id} value={String(t.id)}>
                  {label(t)}
                </option>
              ))}
            </SearchSelect>
            {!picked && (
              <p className="text-[11px] text-slate-500 mt-1">
                {byRule ? `Left blank, they join "${byRule.name}" (its new-joiner rule).` : catchAll ? `Left blank, "${catchAll.name}" (everyone else in the Department) holds them.` : 'Left blank, they are in no team. You can set it later in Edit.'}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
