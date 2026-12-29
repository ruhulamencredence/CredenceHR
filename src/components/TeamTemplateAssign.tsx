/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> Approvals -> Templates -> "Assign to Teams": one Approval
// Template for a whole team of a Department (TeamApprovalTemplates.ts).
// Shown only with the Approvals layer "team_templates".
import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, CheckCircle2, Search, Users2, X } from 'lucide-react';
import { ApprovalRequestType, ApprovalTemplate } from '../types';
import { apiUrl } from '../lib/api';
import { confirmDialog } from '../lib/confirmDialog';
import { LoadingBlock } from './LoadingBlock';
import { SearchSelect } from './Combobox';
import { MultiSelectFilter } from './MultiSelectFilter';

interface OwnPick { user_id: number; name: string; employee_code: string | null; designation: string | null; template_name: string }
interface TeamRow {
  id: number; name: string; department_id: number; department: string; department_head: string | null;
  supervisor_name: string | null; head_step_name: string | null; everyone_else: boolean; people: number;
  template_id: number | null; template_name: string | null; template_active: boolean | null; own_picks: OwnPick[];
}

const DEFAULT_KEY = '__default';
const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export const TeamTemplateAssign: React.FC<{
  token: string;
  requestType: ApprovalRequestType;
  typeLabel: string;
  templates: ApprovalTemplate[]; // this Request Type's, with their chains
  canClearPicks: boolean;
  layerWho: (t: ApprovalTemplate) => { label: string; who: string }[]; // the Template's own Layers
  onMessage: (m: { type: 'success' | 'error'; text: string }) => void;
}> = ({ token, requestType, typeLabel, templates, canClearPicks, layerWho, onMessage }) => {
  const [teams, setTeams] = useState<TeamRow[]>([]);
  const [def, setDef] = useState<{ id: number; name: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState('');
  const [fDept, setFDept] = useState<string[]>([]);
  const [fTpl, setFTpl] = useState<string[]>([]);
  const [ownOnly, setOwnOnly] = useState(false);
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [bulkTpl, setBulkTpl] = useState('');
  const [busy, setBusy] = useState(false);
  const [picksOf, setPicksOf] = useState<number | null>(null);

  const load = async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const res = await fetch(apiUrl(`/api/team-template-assignments?request_type=${requestType}`), { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setTeams(data.teams || []);
      setDef(data.default_template || null);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    setTicked(new Set());
    setBulkTpl('');
    setFTpl([]);
    setPicksOf(null);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestType]);

  const save = async (ids: number[], templateId: string) => {
    setBusy(true);
    try {
      const res = await fetch(apiUrl('/api/team-template-assignments'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ team_ids: ids, request_type: requestType, template_id: templateId ? Number(templateId) : null })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save');
      const tpl = templates.find((t) => String(t.id) === templateId);
      const who = ids.length === 1 ? teams.find((t) => t.id === ids[0])?.name || '1 team' : n(ids.length, 'team');
      onMessage({ type: 'success', text: tpl ? `${who} now ${ids.length === 1 ? 'uses' : 'use'} “${tpl.name}” for ${typeLabel}.` : `${who} back on the default for ${typeLabel}.` });
      setTicked(new Set());
      await load(true);
    } catch (err: any) {
      onMessage({ type: 'error', text: err.message || 'Could not save' });
    } finally {
      setBusy(false);
    }
  };

  const clearPicks = async (people: OwnPick[]) => {
    const team = teams.find((t) => t.id === picksOf);
    if (!team || !people.length) return;
    const who = people.length === 1 ? people[0].name : n(people.length, 'person', 'people');
    if (!(await confirmDialog(`Remove the own pick of ${who}? They will follow ${team.name}'s chain for ${typeLabel}.`))) return;
    setBusy(true);
    try {
      const res = await fetch(apiUrl('/api/template-assignments/bulk'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ employee_user_ids: people.map((p) => p.user_id), request_type: requestType, template_id: null })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save');
      if (people.length === team.own_picks.length) setPicksOf(null);
      onMessage({ type: 'success', text: `${who} now ${people.length === 1 ? 'follows' : 'follow'} ${team.name}'s chain.` });
      await load(true);
    } catch (err: any) {
      onMessage({ type: 'error', text: err.message || 'Could not save' });
    } finally {
      setBusy(false);
    }
  };

  const defaultLabel = def ? `Use default (${def.name})` : 'Use default (none set)';
  const active = templates.filter((t) => t.is_active);
  const needle = q.trim().toLowerCase();
  const tplKey = (t: TeamRow) => (t.template_id ? String(t.template_id) : DEFAULT_KEY);
  const shown = teams.filter(
    (t) =>
      (!needle || `${t.name} ${t.supervisor_name || ''} ${t.department}`.toLowerCase().includes(needle)) &&
      (!fDept.length || fDept.includes(String(t.department_id))) &&
      (!fTpl.length || fTpl.includes(tplKey(t))) &&
      (!ownOnly || !!t.template_id)
  );
  const groups = useMemo(() => {
    const m = new Map<number, TeamRow[]>();
    for (const t of shown) m.set(t.department_id, [...(m.get(t.department_id) || []), t]);
    return [...m.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teams, needle, fDept, fTpl, ownOnly]);
  const countBy = (key: (t: TeamRow) => string, label: (t: TeamRow) => string) => {
    const m = new Map<string, { value: string; label: string; count: number }>();
    for (const t of teams) {
      const k = key(t);
      const cur = m.get(k);
      if (cur) cur.count++;
      else m.set(k, { value: k, label: label(t), count: 1 });
    }
    return [...m.values()].sort((a, b) => a.label.localeCompare(b.label));
  };
  const chosen = shown.filter((t) => ticked.has(t.id));
  const allTicked = shown.length > 0 && chosen.length === shown.length;
  const toggle = (ids: number[], on: boolean) =>
    setTicked((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
      return next;
    });

  const chain = (t: TeamRow) => {
    const tpl = active.find((x) => x.id === t.template_id) || (def ? active.find((x) => x.id === def.id) : undefined);
    const steps: { who: string; label: string; cls: string }[] = [];
    if (!tpl || tpl.uses_supervisor) {
      if (t.supervisor_name) steps.push({ who: t.supervisor_name, label: 'Supervisor', cls: 'bg-sky-50 text-sky-700' });
      if (t.head_step_name) steps.push({ who: t.head_step_name, label: 'Head of the person’s own Department', cls: 'bg-violet-50 text-violet-700' });
    }
    if (tpl) layerWho(tpl).forEach((l) => steps.push({ ...l, cls: 'bg-slate-100 text-slate-700' }));
    if (!steps.length) return <span className="text-[11px] font-semibold text-rose-700">No approver yet</span>;
    return (
      <div className="flex flex-wrap items-center gap-1">
        {steps.map((s, i) => (
          <React.Fragment key={i}>
            {i > 0 && <ArrowRight className="w-3 h-3 text-slate-400 shrink-0" />}
            <span title={`${s.label}: ${s.who}`} className={`px-2 py-0.5 rounded-md text-[11px] font-semibold max-w-[200px] truncate ${s.cls}`}>{s.who}</span>
          </React.Fragment>
        ))}
      </div>
    );
  };
  const status = (t: TeamRow) =>
    !t.template_id ? (
      <span className="whitespace-nowrap text-[11px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-500">Default</span>
    ) : t.template_active ? (
      <span className="whitespace-nowrap text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700">Own chain</span>
    ) : (
      <span title="This template is inactive, so the default is used" className="whitespace-nowrap text-[11px] font-semibold px-2 py-0.5 rounded-full bg-rose-50 text-rose-700">Inactive</span>
    );
  const picker = (t: TeamRow) => (
    <>
      <SearchSelect
        value={t.template_id ? String(t.template_id) : ''}
        disabled={busy}
        onChange={(e) => { if (e.target.value !== (t.template_id ? String(t.template_id) : '')) save([t.id], e.target.value); }}
        aria-label={`Template for ${t.name}`}
        className="w-full lg:w-60 text-xs px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none disabled:opacity-50"
      >
        <option value="">{defaultLabel}</option>
        {t.template_id && !t.template_active && <option value={t.template_id}>{t.template_name} (inactive — default used)</option>}
        {active.map((x) => (
          <option key={x.id} value={x.id}>{x.name}</option>
        ))}
      </SearchSelect>
      {t.own_picks.length > 0 && (
        <button type="button" onClick={() => setPicksOf(t.id)} className="mt-1.5 block text-[11px] font-semibold text-amber-700 underline underline-offset-2">
          {t.own_picks.length === 1 ? '1 person has their own pick' : `${t.own_picks.length} people have their own pick`}
        </button>
      )}
    </>
  );
  const nameCell = (t: TeamRow) => (
    <div className="text-[11px] text-slate-500">
      {t.supervisor_name ? `Supervisor: ${t.supervisor_name}` : 'No Supervisor'}
      {t.everyone_else && ' · everyone else in the Department'}
    </div>
  );
  const tick = (ids: number[], on: boolean, label: string) => (
    <input type="checkbox" checked={on} onChange={(e) => toggle(ids, e.target.checked)} aria-label={label} className="w-4 h-4 rounded" />
  );

  if (loading) return <LoadingBlock />;
  if (failed)
    return (
      <div className="p-10 text-center text-sm text-slate-500">
        Could not load the teams.{' '}
        <button type="button" onClick={() => load()} className="font-semibold text-blue-600 hover:underline">Try again</button>
      </div>
    );
  const picks = teams.find((t) => t.id === picksOf);

  return (
    <div>
      <p className="px-4 pt-4 text-xs text-slate-500">
        Everyone in a team follows the team&apos;s template, new joiners too. A person&apos;s own pick comes first; a team with none uses the default
        {def ? <>: <span className="font-semibold text-slate-700">{def.name}</span>.</> : ' — none is set for this Request Type.'} Requests already waiting finish on their old chain.
      </p>
      <div className="px-4 pt-3 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 w-full sm:w-60 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
          <Search className="w-3.5 h-3.5 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search team, Supervisor…" aria-label="Search teams" className="bg-transparent text-xs outline-none flex-1 min-w-0" />
        </label>
        <MultiSelectFilter label="Department" options={countBy((t) => String(t.department_id), (t) => t.department)} selected={fDept} onChange={setFDept} />
        <MultiSelectFilter label="Template" options={countBy(tplKey, (t) => t.template_name || 'Using the default')} selected={fTpl} onChange={setFTpl} />
        <label className="flex items-center gap-1.5 text-xs text-slate-600">
          <input type="checkbox" checked={ownOnly} onChange={(e) => setOwnOnly(e.target.checked)} className="w-4 h-4 rounded" /> Only teams with their own chain
        </label>
        <span className="text-[11px] text-slate-500 sm:ml-auto">
          {shown.length === teams.length ? n(teams.length, 'team') : `${shown.length} of ${n(teams.length, 'team')}`} · {teams.filter((t) => t.template_id).length} with their own chain
        </span>
      </div>
      {shown.length > 0 && (
        <div className="px-4 pt-3 flex flex-wrap items-center gap-2">
          <span className="lg:hidden inline-flex items-center gap-1.5 text-xs text-slate-600">{tick(shown.map((t) => t.id), allTicked, 'Tick every team shown')} All shown</span>
          <span className="text-xs font-semibold text-slate-600">{chosen.length ? `Give ${n(chosen.length, 'ticked team')}:` : 'Tick teams to give them one template:'}</span>
          {/* On a phone only once a team is ticked, to keep the list near. */}
          <div className={`${chosen.length ? 'flex' : 'hidden lg:flex'} flex-wrap items-center gap-2`}>
          <SearchSelect
            value={bulkTpl}
            onChange={(e) => setBulkTpl(e.target.value)}
            aria-label="Template for the ticked teams"
            className="w-64 text-xs px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none"
          >
            <option value="">{defaultLabel}</option>
            {active.map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </SearchSelect>
          <button
            type="button"
            disabled={busy || !chosen.length}
            onClick={async () => {
              const tpl = active.find((t) => String(t.id) === bulkTpl);
              if (await confirmDialog(`Give ${tpl ? `“${tpl.name}”` : 'the default template'} to ${n(chosen.length, 'team')} for ${typeLabel}?`)) save(chosen.map((t) => t.id), bulkTpl);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <CheckCircle2 className="w-3.5 h-3.5" /> Assign ({n(chosen.length, 'team')})
          </button>
          </div>
        </div>
      )}

      {shown.length === 0 ? (
        <div className="px-4 py-14 text-center">
          <Users2 className="w-8 h-8 mx-auto text-slate-300" />
          <div className="mt-2 text-sm font-semibold text-slate-700">{teams.length ? 'No team matches these filters' : 'No teams yet'}</div>
          <div className="mt-1 text-xs text-slate-500">{teams.length ? 'Change a filter above.' : 'Add teams in Admin Panel → Departments → Edit.'}</div>
        </div>
      ) : (
        <>
          <table className="hidden lg:table w-full text-sm mt-3">
            <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
              <tr>
                <th className="w-10 pl-4 py-3 text-left">{tick(shown.map((t) => t.id), allTicked, 'Tick every team shown')}</th>
                <th className="text-left px-2 py-3 font-semibold">Team</th>
                <th className="text-left px-3 py-3 font-semibold">People</th>
                <th className="text-left px-3 py-3 font-semibold">Template for this team</th>
                <th className="text-left px-3 py-3 font-semibold">Full chain</th>
                <th className="text-left px-3 py-3 font-semibold">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {groups.map((g) => (
                <React.Fragment key={g[0].department_id}>
                  <tr className="bg-slate-50"><td colSpan={6} className="px-4 py-2 text-xs">{deptLine(g)}</td></tr>
                  {g.map((t) => (
                    <tr key={t.id} className="hover:bg-slate-50/60">
                      <td className="pl-4 py-3">{tick([t.id], ticked.has(t.id), `Tick ${t.name}`)}</td>
                      <td className="px-2 py-3"><div className="font-medium text-slate-900">{t.name}</div>{nameCell(t)}</td>
                      <td className="px-3 py-3 text-xs tabular-nums text-slate-700">{t.people}</td>
                      <td className="px-3 py-3">{picker(t)}</td>
                      <td className="px-3 py-3">{chain(t)}</td>
                      <td className="px-3 py-3">{status(t)}</td>
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
          <div className="lg:hidden mt-3">
            {groups.map((g) => (
              <div key={g[0].department_id}>
                <div className="bg-slate-50 px-4 py-2 text-xs">{deptLine(g)}</div>
                {g.map((t) => (
                  <div key={t.id} className="px-4 py-3 border-t border-slate-100">
                    <div className="flex items-center gap-2">
                      {tick([t.id], ticked.has(t.id), `Tick ${t.name}`)}
                      <span className="text-sm font-semibold text-slate-900 min-w-0 truncate">{t.name}</span>
                      <span className="text-xs text-slate-500 whitespace-nowrap">{n(t.people, 'person', 'people')}</span>
                      <span className="ml-auto">{status(t)}</span>
                    </div>
                    {nameCell(t)}
                    <div className="mt-2">{picker(t)}</div>
                    <div className="mt-2">{chain(t)}</div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </>
      )}

      {picks &&
        createPortal(
          <div className="liquid-glass-backdrop fixed inset-0 z-[300] flex items-center justify-center p-4" onClick={(e) => { if (e.target === e.currentTarget) setPicksOf(null); }}>
            <div role="dialog" aria-label="People with their own pick" className="liquid-glass liquid-glass-in rounded-[32px] w-full max-w-md max-h-[80vh] flex flex-col overflow-hidden p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold text-slate-900">Own picks in {picks.name}</h3>
                  <p className="text-xs text-slate-600 mt-0.5">For {typeLabel} they use their own template, not the team&apos;s.</p>
                </div>
                <button type="button" onClick={() => setPicksOf(null)} aria-label="Close" className="liquid-glass-chip w-9 h-9 rounded-full flex items-center justify-center shrink-0"><X className="w-4 h-4" /></button>
              </div>
              <div className="liquid-glass-inset rounded-2xl mt-4 overflow-y-auto min-h-0">
                {picks.own_picks.map((p) => (
                  <div key={p.user_id} className="flex items-center gap-3 px-3.5 py-2.5 border-b border-slate-200/60 last:border-0">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-slate-900 truncate">{p.name}</div>
                      <div className="text-[11px] text-slate-600">{[p.employee_code, p.designation].filter(Boolean).join(' · ')}</div>
                      <div className="text-[11px] font-semibold text-amber-700">{p.template_name}</div>
                    </div>
                    {canClearPicks && picks.own_picks.length > 1 && (
                      <button type="button" disabled={busy} onClick={() => clearPicks([p])} className="text-xs font-semibold text-blue-700 hover:underline disabled:opacity-50 whitespace-nowrap">Use team&apos;s</button>
                    )}
                  </div>
                ))}
              </div>
              {canClearPicks && (
                <button type="button" disabled={busy} onClick={() => clearPicks(picks.own_picks)} className="liquid-glass-button rounded-full mt-4 px-4 py-2.5 text-sm font-semibold disabled:opacity-50">
                  {picks.own_picks.length === 1 ? "Use the team's chain" : `All ${picks.own_picks.length}: use the team's chain`}
                </button>
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};

const deptLine = (g: TeamRow[]) => (
  <>
    <b className="text-slate-900">{g[0].department}</b>{' '}
    <span className="text-slate-500">
      · {g[0].department_head ? `Head: ${g[0].department_head}` : 'No Head'} · {n(g.length, 'team')}, {n(g.reduce((a, t) => a + t.people, 0), 'person', 'people')}
    </span>
  </>
);
