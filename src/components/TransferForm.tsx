/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// The one Transfer form. Admin Panel -> Employees -> ⇄ and HR Operations ->
// New HR Action -> Transfer both open it; either way it creates one HR Action
// (type "transfer") that goes through the Transfer approval steps, can issue
// the Transfer Order letter, and on the effective date changes role, status,
// team and access (HROperationsRoutes.ts: /api/transfer-form/*).

import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, X, Loader2, ArrowLeft, Clock } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { SearchSelect, Combobox } from './Combobox';

type Named = { id: number; name: string };
interface FormData {
  employee: {
    id: number;
    name: string;
    employee_code: string | null;
    user_id: number | null;
    designation: string | null;
    department_id: number | null;
    department: string | null;
    branch_id: number | null;
    branch: string | null;
    supervisor_id: number | null;
    supervisor: string | null;
    supervisor_shown: string | null;
    division: string | null;
    unit: string | null;
    job_status: string | null;
    job_base: string | null;
    employment_category: string | null;
    team: { id: number; name: string; supervisor: string | null } | null;
    gross_salary: number | null;
  };
  departments: Named[];
  branches: (Named & { division: string })[];
  projects: Named[];
  people: { id: number; name: string; code: string | null; designation: string | null; department: string | null }[];
  teams: { id: number; name: string; department_id: number; department: string | null; everyone_else: boolean; supervisor: string | null }[];
  designations: string[];
  units: string[];
  chain: { label: string; names: string[] }[];
  pending: { id: number; status: string; effective_date: string; current_step: number; total_steps: number; waiting_on: string | null; summary: string } | null;
  lists: { reasons: string[]; job_status: string[]; job_base: string[]; employment_category: string[] };
  can_salary: boolean;
  is_superadmin: boolean;
}
interface Plan {
  to_project: Named | null;
  from_project: Named | null;
  pepm: { remove: Named[]; add: Named[]; keep: Named[] };
  attendance: { by_branch: boolean; end: Named[]; start: Named[] };
}

const base = 'block w-full px-3 py-2.5 rounded-xl text-sm border focus:outline-none focus:ring-2 focus:ring-violet-400';
const keepCls = `${base} bg-white/70 border-slate-200 text-slate-700`;
const chgCls = `${base} bg-violet-50/80 border-violet-300 text-violet-900 font-semibold`;
const lbl = 'block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1';
const sec = 'text-[11px] font-bold uppercase tracking-wider text-violet-700';
const was = (v: string | null | undefined) => <p className="text-[10.5px] text-slate-400 mt-1">was {v || '—'}</p>;
const fmt = (d: string) => {
  if (!d) return 'the effective date';
  const [y, m, day] = d.split('-').map(Number);
  return new Date(y, m - 1, day).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};

export const TransferForm: React.FC<{
  token: string;
  employeeId: number;
  source: 'employees' | 'hr_ops';
  onClose: () => void;
  onSaved: (message: string, status: string) => void;
  onBack?: () => void;
}> = ({ token, employeeId, source, onClose, onSaved, onBack }) => {
  const [data, setData] = useState<FormData | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [reasonCode, setReasonCode] = useState('');
  const [eff, setEff] = useState('');
  const [remarks, setRemarks] = useState('');
  const [dept, setDept] = useState('');
  const [desig, setDesig] = useState('');
  const [sup, setSup] = useState('');
  const [branch, setBranch] = useState('');
  const [unit, setUnit] = useState('');
  const [jobStatus, setJobStatus] = useState('');
  const [jobBase, setJobBase] = useState('');
  const [category, setCategory] = useState('');
  const [teamMode, setTeamMode] = useState<'move' | 'keep' | 'remove'>('keep');
  const [teamId, setTeamId] = useState('');
  const [teamTouched, setTeamTouched] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [pepm, setPepm] = useState(true);
  const [attendance, setAttendance] = useState(true);
  const [extra, setExtra] = useState<number[]>([]);
  const [salaryOn, setSalaryOn] = useState(false);
  const [gross, setGross] = useState('');
  const [issueLetter, setIssueLetter] = useState(true);
  const [notify, setNotify] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const auth = { Authorization: `Bearer ${token}` };
  useEffect(() => {
    fetch(apiUrl(`/api/transfer-form/${employeeId}`), { headers: auth })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'Could not open the transfer form.');
        setData(j);
      })
      .catch((e) => setLoadErr(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employeeId, token]);

  const e = data?.employee;
  const deptChanged = !!dept && Number(dept) !== Number(e?.department_id || 0);
  const branchChanged = !!branch && Number(branch) !== Number(e?.branch_id || 0);

  // What moves with them + which team to suggest.
  useEffect(() => {
    if (!data) return;
    let off = false;
    fetch(apiUrl(`/api/transfer-form/${employeeId}/plan`), {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ department_id: dept || null, branch_id: branchChanged ? branch : null, effective_date: eff || null })
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (off || !j) return;
        setPlan(j.plan);
        if (!teamTouched) {
          if ((deptChanged || branchChanged) && j.suggested_team_id) {
            setTeamMode('move');
            setTeamId(String(j.suggested_team_id));
          } else {
            setTeamMode('keep');
            setTeamId('');
          }
        }
      })
      .catch(() => {});
    return () => {
      off = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, dept, branch, eff]);

  const newBranch = data?.branches.find((b) => String(b.id) === branch) || null;
  const newDeptName = data?.departments.find((d) => String(d.id) === dept)?.name || null;
  const supPerson = data?.people.find((p) => String(p.id) === sup) || null;
  const team = data?.teams.find((t) => String(t.id) === teamId) || null;
  const desigChanged = !!desig.trim() && desig.trim() !== (e?.designation || '');
  const unitChanged = !!unit.trim() && unit.trim() !== (e?.unit || '');
  const stChanged = !!jobStatus && jobStatus !== e?.job_status;
  const jbChanged = !!jobBase && jobBase !== e?.job_base;
  const catChanged = !!category && category !== e?.employment_category;
  const statusCount = [branchChanged, unitChanged, stChanged, jbChanged, catChanged].filter(Boolean).length;
  const divisionNew = newBranch && branchChanged && newBranch.division !== e?.division ? newBranch.division : null;

  const changes = useMemo(() => {
    if (!e) return [] as string[];
    const out: string[] = [];
    if (deptChanged) out.push(`Department ${e.department || '—'} → ${newDeptName}`);
    if (desigChanged) out.push(`Designation → ${desig.trim()}`);
    if (sup && supPerson) out.push(`Supervisor → ${supPerson.name}`);
    if (branchChanged) out.push(`Work Station → ${newBranch?.name}`);
    if (divisionNew) out.push(`Division → ${divisionNew} (follows the work station)`);
    if (unitChanged) out.push(`Unit → ${unit.trim()}`);
    if (stChanged) out.push(`Job Status → ${jobStatus}`);
    if (jbChanged) out.push(`Job Base → ${jobBase}`);
    if (catChanged) out.push(`Employment Category → ${category}`);
    if (teamMode === 'move' && team && team.id !== e.team?.id) out.push(`Team → ${team.name}${team.supervisor ? ` (${team.supervisor})` : ''}`);
    if (teamMode === 'remove' && e.team) out.push(`Taken out of ${e.team.name}`);
    if (branchChanged && plan && pepm && (plan.pepm.add.length || plan.pepm.remove.length))
      out.push(`PEPM: ${[...plan.pepm.remove.map((p) => `${p.name} goes`), ...plan.pepm.add.map((p) => `${p.name} comes in`)].join(', ')}`);
    if (branchChanged && plan && attendance && !plan.attendance.by_branch && (plan.attendance.start.length || plan.attendance.end.length))
      out.push(`Check-in: ${[...plan.attendance.end.map((p) => `${p.name} ends`), ...plan.attendance.start.map((p) => `${p.name} starts`)].join(', ')}`);
    if (extra.length) out.push(`Also given: ${data!.projects.filter((p) => extra.includes(p.id)).map((p) => p.name).join(', ')}`);
    if (salaryOn && Number(gross) > 0) out.push(`Gross → ৳${Number(gross).toLocaleString('en-IN')}`);
    return out;
  }, [e, deptChanged, newDeptName, desigChanged, desig, sup, supPerson, branchChanged, newBranch, divisionNew, unitChanged, unit, stChanged, jobStatus, jbChanged, jobBase, catChanged, category, teamMode, team, plan, pepm, attendance, extra, salaryOn, gross, data]);

  const submit = async (approveNow: boolean) => {
    setErr('');
    if (!reasonCode) return setErr('Pick the reason for the transfer.');
    if (!eff) return setErr('Pick the effective date.');
    if (changes.length === 0) return setErr('Change at least one thing — department, designation, work station, status or team.');
    if (teamMode === 'move' && !teamId) return setErr('Pick the team to move them to.');
    if (salaryOn && !(Number(gross) > 0)) return setErr('Enter the new gross salary, or untick Salary change.');
    const to: Record<string, any> = { reason_code: reasonCode, issue_letter: issueLetter, notify };
    if (deptChanged) to.department_id = Number(dept);
    if (desigChanged) to.designation = desig.trim();
    if (sup) to.supervisor_id = Number(sup);
    if (branchChanged) {
      to.branch_id = Number(branch);
      to.access = { pepm, attendance, team: false, extra_project_ids: extra };
    } else if (extra.length) {
      to.access = { pepm: false, attendance: false, team: false, extra_project_ids: extra };
    }
    if (unitChanged) to.unit = unit.trim();
    if (stChanged) to.job_status = jobStatus;
    if (jbChanged) to.job_base = jobBase;
    if (catChanged) to.employment_category = category;
    to.team_choice = teamMode === 'move' ? { mode: 'move', team_id: Number(teamId) } : { mode: teamMode };
    if (salaryOn) to.gross_salary = Number(gross);
    setSaving(true);
    try {
      const r = await fetch(apiUrl(`/api/transfer-form/${employeeId}`), {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ effective_date: eff, reason: remarks.trim() || null, to, approve_now: approveNow, source })
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Could not save the transfer.');
      onSaved(
        j.status === 'approved'
          ? `Transfer for ${e!.name} approved${eff > new Date().toISOString().slice(0, 10) ? ` — it takes effect on ${fmt(eff)}` : ' and applied'}.`
          : `Transfer for ${e!.name} sent for approval.`,
        j.status
      );
    } catch (x: any) {
      setErr(x.message);
    } finally {
      setSaving(false);
    }
  };

  const keepOpt = (v: string | null | undefined) => `Keep — ${v || 'not set'}`;
  const teamOptions = data
    ? data.teams.filter((t) => t.id !== e?.team?.id).sort((a, b) => {
        const want = Number(dept || e?.department_id || 0);
        return Number(b.department_id === want) - Number(a.department_id === want) || (a.department || '').localeCompare(b.department || '') || a.name.localeCompare(b.name);
      })
    : [];

  return (
    <div className="fixed inset-0 z-50 liquid-glass-backdrop flex items-start justify-center overflow-y-auto p-3 sm:p-6" data-testid="transfer-form">
      <div className="liquid-glass liquid-glass-in rounded-[32px] w-full max-w-3xl my-2">
        <div className="p-5 sm:p-6 pb-3 flex items-start gap-3">
          {onBack && (
            <button type="button" onClick={onBack} aria-label="Pick another action" className="liquid-glass-chip w-9 h-9 rounded-full flex items-center justify-center text-slate-500 shrink-0">
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <ArrowLeftRight className="w-5 h-5 text-violet-600" /> Transfer
              </h3>
              {data && (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-violet-100 text-violet-700">
                  HR Action · {data.chain.length ? 'needs approval' : 'no approval steps set'}
                </span>
              )}
            </div>
            {e && (
              <p className="text-xs text-slate-500 mt-1">
                <b className="text-slate-700">{e.name}</b>
                {[e.employee_code, e.designation, e.department, e.branch].filter(Boolean).map((v) => ` · ${v}`)}
              </p>
            )}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="liquid-glass-chip w-9 h-9 rounded-full flex items-center justify-center text-slate-500 shrink-0">
            <X className="w-4 h-4" />
          </button>
        </div>

        {!data ? (
          <div className="px-6 pb-8 text-sm text-slate-500 flex items-center gap-2">
            {loadErr ? <span className="text-rose-600">{loadErr}</span> : <><Loader2 className="w-4 h-4 animate-spin" /> Loading…</>}
          </div>
        ) : data.pending ? (
          <div className="px-6 pb-6 space-y-4" data-testid="transfer-pending">
            <div className="liquid-glass-inset rounded-2xl p-4 text-sm text-slate-700 space-y-1">
              <p className="font-semibold text-amber-800 flex items-center gap-1.5">
                <Clock className="w-4 h-4" /> A transfer is already {data.pending.status === 'pending' ? 'waiting for approval' : `approved, due on ${fmt(data.pending.effective_date)}`}
              </p>
              <p>{data.pending.summary}</p>
              {data.pending.status === 'pending' && (
                <p className="text-xs text-slate-500">
                  Step {data.pending.current_step} of {data.pending.total_steps}
                  {data.pending.waiting_on ? ` · waiting on ${data.pending.waiting_on}` : ''}. Open it from HR Operations → Personnel Actions to change or cancel it.
                </p>
              )}
            </div>
            <button type="button" onClick={onClose} className="liquid-glass-button rounded-full px-5 py-2.5 text-sm font-semibold">
              Close
            </button>
          </div>
        ) : (
          <div className="px-5 sm:px-6 pb-6 space-y-5">
            <div className="grid sm:grid-cols-3 gap-3">
              <div>
                <label className={lbl}>Reason *</label>
                <select value={reasonCode} onChange={(x) => setReasonCode(x.target.value)} className={reasonCode ? chgCls : keepCls} data-testid="trf-reason">
                  <option value="">— Pick a reason —</option>
                  {data.lists.reasons.map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={lbl}>Effective Date *</label>
                <input type="date" value={eff} onChange={(x) => setEff(x.target.value)} className={eff ? chgCls : keepCls} data-testid="trf-eff" />
              </div>
              <div>
                <label className={lbl}>Remarks</label>
                <input value={remarks} onChange={(x) => setRemarks(x.target.value)} className={keepCls} placeholder="Seen by approvers" />
              </div>
            </div>

            <div className="space-y-2">
              <p className={sec}>1 · Role</p>
              <div className="grid sm:grid-cols-3 gap-3">
                <div>
                  <label className={lbl}>Department</label>
                  <SearchSelect value={dept} onChange={(x) => setDept(x.target.value)} className={deptChanged ? chgCls : keepCls} aria-label="Department">
                    <option value="">{keepOpt(e!.department)}</option>
                    {data.departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </SearchSelect>
                  {deptChanged && was(e!.department)}
                </div>
                <div>
                  <label className={lbl}>Designation</label>
                  <Combobox free ariaLabel="Designation" value={desig} onChange={setDesig} options={data.designations} placeholder={keepOpt(e!.designation)} className={desigChanged ? chgCls : keepCls} />
                  {desigChanged && was(e!.designation)}
                </div>
                <div>
                  <label className={lbl}>Direct Supervisor</label>
                  <SearchSelect value={sup} onChange={(x) => setSup(x.target.value)} className={sup ? chgCls : keepCls} aria-label="Direct Supervisor">
                    <option value="">{keepOpt(e!.supervisor_shown)}</option>
                    {data.people.map((p) => (
                      <option key={p.id} value={p.id}>
                        {[p.name, p.code, p.designation, p.department].filter(Boolean).join(' · ')}
                      </option>
                    ))}
                  </SearchSelect>
                  {sup && was(e!.supervisor_shown)}
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex justify-between">
                <p className={sec}>2 · Status</p>
                {statusCount > 0 && <span className="text-[11px] font-semibold text-violet-700">{statusCount} changed</span>}
              </div>
              <div className="grid sm:grid-cols-3 gap-3">
                <div>
                  <label className={lbl}>Work Station (Branch)</label>
                  <SearchSelect value={branch} onChange={(x) => setBranch(x.target.value)} className={branchChanged ? chgCls : keepCls} aria-label="Work Station">
                    <option value="">{keepOpt(e!.branch)}</option>
                    {data.branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </SearchSelect>
                  {branchChanged && was(e!.branch)}
                </div>
                <div>
                  <label className={lbl}>Division</label>
                  <div className={divisionNew ? chgCls : keepCls}>{divisionNew || e!.division || '—'}</div>
                  <p className="text-[10.5px] text-slate-400 mt-1">{divisionNew ? `was ${e!.division || '—'} · ` : ''}follows the work station</p>
                </div>
                <div>
                  <label className={lbl}>Unit</label>
                  <Combobox free ariaLabel="Unit" value={unit} onChange={setUnit} options={data.units} placeholder={keepOpt(e!.unit)} className={unitChanged ? chgCls : keepCls} />
                  {unitChanged && was(e!.unit)}
                </div>
                <div>
                  <label className={lbl}>Job Status</label>
                  <select value={jobStatus} onChange={(x) => setJobStatus(x.target.value)} className={stChanged ? chgCls : keepCls} aria-label="Job Status">
                    <option value="">{keepOpt(e!.job_status)}</option>
                    {data.lists.job_status.map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                  {stChanged && was(e!.job_status)}
                </div>
                <div>
                  <label className={lbl}>Job Base</label>
                  <select value={jobBase} onChange={(x) => setJobBase(x.target.value)} className={jbChanged ? chgCls : keepCls} aria-label="Job Base">
                    <option value="">{keepOpt(e!.job_base)}</option>
                    {data.lists.job_base.map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                  {jbChanged && was(e!.job_base)}
                </div>
                <div>
                  <label className={lbl}>Employment Category</label>
                  <select value={category} onChange={(x) => setCategory(x.target.value)} className={catChanged ? chgCls : keepCls} aria-label="Employment Category">
                    <option value="">{keepOpt(e!.employment_category)}</option>
                    {data.lists.employment_category.map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                  {catChanged && was(e!.employment_category)}
                </div>
              </div>
              <p className="text-[10.5px] text-slate-400">Resigning, termination and confirmation have their own HR Actions.</p>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <p className={sec}>3 · Department team</p>
                <div className="liquid-glass-inset rounded-2xl p-3 space-y-1.5 text-[13px]">
                  <p className="text-[11.5px] text-slate-500">
                    {e!.team ? (
                      <>
                        Now in <b className="text-slate-700">{e!.team.name}</b>
                        {e!.team.supervisor ? ` · ${e!.team.supervisor}` : ''}
                      </>
                    ) : (
                      'Not in a named team now'
                    )}
                  </p>
                  <label className={`flex gap-2 items-start rounded-xl p-2 cursor-pointer ${teamMode === 'move' ? 'bg-white/70 border border-violet-200' : ''}`}>
                    <input type="radio" name="trf-team" className="mt-1 accent-violet-600" checked={teamMode === 'move'} onChange={() => { setTeamTouched(true); setTeamMode('move'); }} data-testid="trf-team-move" />
                    <span className="flex-1 min-w-0">
                      <b className="text-slate-800">Move to</b>
                      {teamMode === 'move' && (
                        <SearchSelect value={teamId} onChange={(x) => { setTeamTouched(true); setTeamId(x.target.value); }} className={`${teamId ? chgCls : keepCls} mt-1 !py-1.5`} aria-label="Team">
                          <option value="">— Pick a team —</option>
                          {teamOptions.map((t) => (
                            <option key={t.id} value={t.id}>
                              {[t.name, t.department, t.supervisor].filter(Boolean).join(' · ')}
                              {t.everyone_else ? ' (everyone else)' : ''}
                            </option>
                          ))}
                        </SearchSelect>
                      )}
                    </span>
                  </label>
                  {e!.team && (
                    <label className="flex gap-2 items-start p-2 cursor-pointer">
                      <input type="radio" name="trf-team" className="mt-1 accent-violet-600" checked={teamMode === 'keep'} onChange={() => { setTeamTouched(true); setTeamMode('keep'); }} />
                      <b className="text-slate-700">Keep in {e!.team.name}</b>
                    </label>
                  )}
                  {e!.team ? (
                    <label className="flex gap-2 items-start p-2 cursor-pointer">
                      <input type="radio" name="trf-team" className="mt-1 accent-violet-600" checked={teamMode === 'remove'} onChange={() => { setTeamTouched(true); setTeamMode('remove'); }} data-testid="trf-team-remove" />
                      <span>
                        <b className="text-slate-700">Take out of the team</b>
                        <span className="block text-[11px] text-slate-500">Requests then go by the new department's “everyone else” team.</span>
                      </span>
                    </label>
                  ) : (
                    <label className="flex gap-2 items-start p-2 cursor-pointer">
                      <input type="radio" name="trf-team" className="mt-1 accent-violet-600" checked={teamMode !== 'move'} onChange={() => { setTeamTouched(true); setTeamMode('keep'); }} />
                      <b className="text-slate-700">No named team</b>
                    </label>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <p className={sec}>4 · Access on the new job</p>
                <div className="liquid-glass-inset rounded-2xl p-3 space-y-2 text-[12.5px] text-slate-700">
                  {!branchChanged ? (
                    <p className="text-[11.5px] text-slate-500">PEPM project and check-in place move only when the work station changes.</p>
                  ) : !e!.user_id ? (
                    <p className="text-[11.5px] text-amber-700">No login, so there are no PEPM projects or check-in to move.</p>
                  ) : plan ? (
                    <>
                      <label className="flex gap-2 cursor-pointer">
                        <input type="checkbox" className="mt-0.5 accent-violet-600" checked={pepm} onChange={(x) => setPepm(x.target.checked)} />
                        <span>
                          <b>PEPM project:</b>{' '}
                          {plan.pepm.remove.length || plan.pepm.add.length
                            ? [...plan.pepm.remove.map((p) => `${p.name} goes`), ...plan.pepm.add.map((p) => `${p.name} comes in`)].join(', ')
                            : 'nothing to move'}
                        </span>
                      </label>
                      <label className="flex gap-2 cursor-pointer">
                        <input type="checkbox" className="mt-0.5 accent-violet-600" checked={attendance} onChange={(x) => setAttendance(x.target.checked)} disabled={plan.attendance.by_branch} />
                        <span>
                          <b>Check-in place:</b>{' '}
                          {plan.attendance.by_branch
                            ? 'follows the work station already'
                            : plan.attendance.start.length || plan.attendance.end.length
                              ? [...plan.attendance.end.map((p) => `${p.name} ends`), ...plan.attendance.start.map((p) => `${p.name} starts`)].join(', ')
                              : 'nothing to move'}
                        </span>
                      </label>
                    </>
                  ) : (
                    <p className="text-[11.5px] text-slate-500">Working out what moves…</p>
                  )}
                  {!!e!.user_id && (
                    <div>
                      <b>Also give projects:</b>
                      <div className="flex flex-wrap gap-1 mt-1">
                        {data.projects
                          .filter((p) => extra.includes(p.id))
                          .map((p) => (
                            <span key={p.id} className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700">
                              + {p.name}
                              <button type="button" aria-label={`Remove ${p.name}`} onClick={() => setExtra(extra.filter((x) => x !== p.id))}>
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          ))}
                      </div>
                      <SearchSelect value="" onChange={(x) => { const id = Number(x.target.value); if (id && !extra.includes(id)) setExtra([...extra, id]); }} className={`${keepCls} mt-1 !py-1.5`} aria-label="Give a project">
                        <option value="">— Type to add a project —</option>
                        {data.projects
                          .filter((p) => !extra.includes(p.id))
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                      </SearchSelect>
                    </div>
                  )}
                  {data.can_salary && (
                    <div>
                      <label className="flex gap-2 cursor-pointer">
                        <input type="checkbox" className="mt-0.5 accent-violet-600" checked={salaryOn} onChange={(x) => setSalaryOn(x.target.checked)} />
                        <span>
                          <b>Salary change</b>
                          <span className="text-slate-500"> — now {e!.gross_salary ? `৳${e!.gross_salary.toLocaleString('en-IN')}` : 'not set'}</span>
                        </span>
                      </label>
                      {salaryOn && <input type="number" min={0} value={gross} onChange={(x) => setGross(x.target.value)} placeholder="New gross (৳ / month)" className={`${gross ? chgCls : keepCls} mt-1 !py-1.5`} />}
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="liquid-glass-inset rounded-2xl p-3 grid sm:grid-cols-2 gap-4">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1.5">
                  What changes on {fmt(eff)}
                  {data.chain.length ? ' (after approval)' : ''}
                </p>
                {changes.length ? (
                  <ul className="text-[12px] text-slate-700 space-y-0.5" data-testid="trf-changes">
                    {changes.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[12px] text-slate-400">Nothing changed yet.</p>
                )}
              </div>
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1.5">Approval (HR Operations → Transfer steps)</p>
                {data.chain.length ? (
                  <ol className="text-[12px] text-slate-700 space-y-1">
                    {data.chain.map((c, i) => (
                      <li key={i}>
                        {i + 1}. {c.label} — <span className="text-slate-500">{c.names.join(', ')}</span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-[12px] text-slate-500">No approval steps are set, so it is approved when you confirm.</p>
                )}
                <label className="flex gap-2 mt-2 text-[12px] text-slate-700 cursor-pointer">
                  <input type="checkbox" className="mt-0.5 accent-violet-600" checked={issueLetter} onChange={(x) => setIssueLetter(x.target.checked)} />
                  Issue the Transfer Order letter when approved
                </label>
                <label className="flex gap-2 mt-1 text-[12px] text-slate-700 cursor-pointer">
                  <input type="checkbox" className="mt-0.5 accent-violet-600" checked={notify} onChange={(x) => setNotify(x.target.checked)} />
                  Tell {e!.name.split(' ')[0]}, the old and the new supervisor
                </label>
              </div>
            </div>

            {err && <p className="text-sm text-rose-600" role="alert">{err}</p>}
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={saving} onClick={() => submit(false)} className="liquid-glass-button rounded-full px-5 py-2.5 text-sm font-semibold disabled:opacity-60" data-testid="trf-submit">
                {saving ? 'Saving…' : data.chain.length ? 'Send for approval' : 'Confirm transfer'}
              </button>
              {data.is_superadmin && data.chain.length > 0 && (
                <button type="button" disabled={saving} onClick={() => submit(true)} className="px-4 py-2.5 text-sm font-semibold text-violet-700 hover:bg-white/60 rounded-full" data-testid="trf-approve-now">
                  Approve &amp; apply now
                </button>
              )}
              <button type="button" onClick={onClose} className="px-4 py-2.5 text-sm font-semibold text-slate-500 hover:bg-white/60 rounded-full">
                Close
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
