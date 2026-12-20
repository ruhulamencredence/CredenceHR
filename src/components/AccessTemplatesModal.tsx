/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> Users -> "Access Templates": named access presets
// ("Driver", "Field Staff"…). A template lists feature switches to turn on
// and Admin Panel modules to add; applying it (bulk bar or Manage panel)
// never removes anything the account already has.
//
// Laid out for editing: the templates on the left, the open one on the
// right — switches and modules in named groups (each with All / None), one
// search over both, "Selected only", and the Save bar always in view.

import React, { useEffect, useMemo, useState } from 'react';
import { X, Plus, Trash2, Search, LayoutTemplate, Check, Star, Layers, ChevronDown } from 'lucide-react';
import { ADMIN_MODULES, AdminModuleKey, EXPLICIT_ONLY_LAYERS, PERMISSION_LAYER_MODULES, layersFor } from '../types';
import { apiUrl } from '../lib/api';
import { useBackButtonClose } from '../lib/useBackButtonClose';
import { AccessTemplate, TEMPLATE_FEATURES, TemplateAccess, TemplateFeature } from '../lib/accessTemplates';
import { SECTIONS, sectionOfModule } from '../lib/moduleSections';
import { Spinner } from './Spinner';
import { confirmDialog } from '../lib/confirmDialog';

interface AccessTemplatesModalProps {
  token: string;
  canGrantModuleAccess: boolean;
  templates: AccessTemplate[];
  onChanged: () => void;
  onClose: () => void;
}

// layers: what they may do inside each module (View / Edit / Delete…).
// Left unset until someone changes one, so an older template (switches +
// modules only) stays that kind; shown with each module's usual default.
type Draft = Omit<AccessTemplate, 'is_default'> & { is_default?: boolean; layers?: Record<string, string[]> };
const emptyDraft: Draft = { id: 0, name: '', description: '', features: [], modules: [], is_default: false };
const toDraft = (t: AccessTemplate): Draft => ({ ...t, layers: t.access ? { ...(t.access.layers || {}) } : undefined });

// The switches, in the groups people think in.
const FEATURE_GROUPS: { label: string; keys: TemplateFeature[] }[] = [
  { label: 'Attendance & Time', keys: ['can_use_attendance', 'can_update_check_out', 'can_view_timesheet', 'can_take_break', 'can_view_roster', 'can_use_tracking'] },
  { label: 'Leave', keys: ['can_view_leave_application', 'can_view_leave_summary'] },
  { label: 'Claims & Pay', keys: ['can_view_movement_claims', 'can_view_bill_claims', 'can_view_payslip', 'can_view_loan_request', 'can_view_mobile_bill'] },
  { label: 'Work & Tools', keys: ['can_view_tasks', 'can_view_targets', 'can_use_mail', 'can_sign_documents', 'can_request_items', 'can_view_service_book', 'can_save_ride_places', 'can_add_adhoc_approver', 'can_view_approval_history', 'can_use_assistant_voice'] },
  { label: 'PEPM', keys: ['can_edit_delivery_date', 'can_job_edit'] }
];

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
const toggleIn = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);
const setMany = <T,>(list: T[], items: T[], on: boolean) => (on ? [...new Set([...list, ...items])] : list.filter((x) => !items.includes(x)));

const LAYERED = PERMISSION_LAYER_MODULES as readonly string[];
const isLayered = (m: string) => LAYERED.includes(m);
const layerOptions = (m: string) => layersFor(m as AdminModuleKey).map((l) => ({ key: l.key as string, label: l.label }));
const isExtraLayer = (k: string) => (EXPLICIT_ONLY_LAYERS as readonly string[]).includes(k);
// The same default the server gives a module with no layers saved.
const defaultLayers = (m: string) => layerOptions(m).map((l) => l.key).filter((k) => !isExtraLayer(k));
const layersIn = (d: Draft, m: string) => d.layers?.[m] ?? defaultLayers(m);
const sameLayers = (a: Draft, b: Draft) => a.modules.filter(isLayered).every((m) => sameList(layersIn(a, m), layersIn(b, m)));

function Chip({ on, label, onClick, className = '', small = false }: { on: boolean; label: React.ReactNode; onClick: () => void; className?: string; small?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={`${className} flex items-center gap-2 ${small ? 'px-2.5 py-1.5 text-[12px]' : 'px-3 py-2 text-[13px]'} rounded-xl text-left border transition-colors ${
        on ? 'bg-blue-600 border-blue-600 text-white shadow-sm' : 'bg-white/70 border-slate-200 text-slate-700 hover:border-blue-300 hover:bg-white'
      }`}
    >
      <span className={`w-4 h-4 shrink-0 rounded-md flex items-center justify-center border ${on ? 'bg-white border-white text-blue-600' : 'border-slate-300 bg-white'}`}>{on && <Check className="w-3 h-3" />}</span>
      <span className="min-w-0">{label}</span>
    </button>
  );
}

function Group({ label, count, total, onAll, onNone, children }: { label: string; count: number; total: number; onAll: () => void; onNone: () => void; children: React.ReactNode }) {
  return (
    <div className="liquid-glass-inset rounded-2xl p-3">
      <div className="flex items-center gap-2 mb-2">
        <span className="text-xs font-bold text-slate-700">{label}</span>
        <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${count ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-500'}`}>
          {count}/{total}
        </span>
        <span className="ml-auto flex gap-1 text-[11px]">
          <button type="button" onClick={onAll} className="px-2 py-0.5 rounded-md text-blue-700 hover:bg-blue-50 font-semibold">
            All
          </button>
          <button type="button" onClick={onNone} className="px-2 py-0.5 rounded-md text-slate-500 hover:bg-slate-100 font-semibold">
            None
          </button>
        </span>
      </div>
      <div className="grid sm:grid-cols-2 gap-1.5">{children}</div>
    </div>
  );
}

export function AccessTemplatesModal({ token, canGrantModuleAccess, templates, onChanged, onClose }: AccessTemplatesModalProps) {
  useBackButtonClose(true, onClose);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [query, setQuery] = useState('');
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [tab, setTab] = useState<'switches' | 'modules'>('switches');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string[]>([]);

  // Open the first template (or a new one when there are none).
  useEffect(() => {
    setDraft(templates.length ? toDraft(templates[0]) : { ...emptyDraft });
    if (templates[0] && !templates[0].features.length && templates[0].modules.length && canGrantModuleAccess) setTab('modules');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const original = draft?.id ? templates.find((t) => t.id === draft.id) || null : null;
  const dirty =
    !!draft &&
    (original
      ? draft.name !== original.name ||
        draft.description !== original.description ||
        !!draft.is_default !== !!original.is_default ||
        !sameList(draft.features, original.features) ||
        !sameList(draft.modules, original.modules) ||
        !sameLayers(draft, toDraft(original))
      : !!(draft.name.trim() || draft.description.trim() || draft.features.length || draft.modules.length));

  // Ask before leaving unsaved changes behind.
  const leave = async () => !dirty || (await confirmDialog('Leave without saving? Your changes to this template will be lost.', { confirmLabel: 'Leave', tone: 'danger' }));
  const open = async (t: AccessTemplate | null) => {
    if (draft && (t ? t.id === draft.id : !draft.id)) return;
    if (!(await leave())) return;
    setError(null);
    setDraft(t ? toDraft(t) : { ...emptyDraft });
    setExpanded([]);
    setTab(t && !t.features.length && t.modules.length && canGrantModuleAccess ? 'modules' : 'switches');
  };
  const close = async () => {
    if (await leave()) onClose();
  };

  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(apiUrl(path), {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      // With layers set, the whole access goes with it (as Module Access
      // "Save as template" does); the Mobile App access it held stays.
      const keepLeave = draft.access?.layers?.leave_manage;
      const access: TemplateAccess | undefined = draft.layers
        ? {
            modules: draft.modules,
            layers: { ...(keepLeave ? { leave_manage: keepLeave } : {}), ...Object.fromEntries(draft.modules.filter(isLayered).map((m) => [m, layersIn(draft, m)])) },
            flags: draft.access
              ? { ...(draft.access.flags || {}), ...Object.fromEntries(TEMPLATE_FEATURES.map((f) => [f.key, draft.features.includes(f.key)])) }
              : Object.fromEntries(draft.features.map((f) => [f, true])),
            app: draft.access?.app ?? null
          }
        : undefined;
      const body = { name: draft.name, description: draft.description, features: draft.features, modules: draft.modules, is_default: !!draft.is_default, ...(access ? { access } : {}) };
      const saved = draft.id ? await call('PUT', `/api/access-templates/${draft.id}`, body) : await call('POST', '/api/access-templates', body);
      // Stay on it, now saved (the list reloads with it).
      const nextAccess = saved?.access ?? access ?? draft.access;
      setDraft({ ...draft, id: Number(saved?.id || draft.id), access: nextAccess, layers: nextAccess ? { ...(nextAccess.layers || {}) } : undefined });
      onChanged();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!draft?.id) return;
    if (!(await confirmDialog(`Delete the template “${draft.name}”? Accounts it was applied to keep their access.`, { tone: 'danger' }))) return;
    try {
      await call('DELETE', `/api/access-templates/${draft.id}`);
      setDraft(null);
      onChanged();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const q = query.trim().toLowerCase();
  const featureLabel = (k: TemplateFeature) => TEMPLATE_FEATURES.find((f) => f.key === k)?.label || k;
  const allowedFeature = (k: TemplateFeature) => {
    const f = TEMPLATE_FEATURES.find((x) => x.key === k);
    return !!f && (!f.selfService || canGrantModuleAccess);
  };
  // Every switch is in a group; any not listed above lands in "Other".
  const featureGroups = useMemo(() => {
    const listed = new Set<string>(FEATURE_GROUPS.flatMap((g) => g.keys));
    const rest = TEMPLATE_FEATURES.map((f) => f.key).filter((k) => !listed.has(k));
    return [...FEATURE_GROUPS, ...(rest.length ? [{ label: 'Other', keys: rest }] : [])];
  }, []);
  const moduleGroups = useMemo(
    () => SECTIONS.map((s) => ({ key: s.key, label: s.label, mods: ADMIN_MODULES.filter((m) => sectionOfModule(m.key) === s.key) })).filter((g) => g.mods.length),
    []
  );
  const show = (label: string, on: boolean) => (!q || label.toLowerCase().includes(q)) && (!selectedOnly || on);
  // Ticking / unticking modules: one ticked again starts at its default.
  const withModules = (d: Draft, modules: string[]): Draft => {
    if (!d.layers) return { ...d, modules };
    const layers = { ...d.layers };
    for (const m of modules) if (isLayered(m) && !d.modules.includes(m)) layers[m] = defaultLayers(m);
    return { ...d, modules, layers };
  };
  const setModuleLayers = (m: string, ls: string[]) => {
    if (!draft) return;
    const base = draft.layers ?? Object.fromEntries(draft.modules.filter(isLayered).map((x) => [x, defaultLayers(x)]));
    setDraft({ ...draft, layers: { ...base, [m]: ls } });
  };
  const layerMatch = (m: string) => !!q && layerOptions(m).some((l) => l.label.toLowerCase().includes(q));

  let shownAny = false;
  const featureSection = draft && tab === 'switches'
    ? featureGroups.map((g) => {
        const keys = g.keys.filter(allowedFeature);
        const visible = keys.filter((k) => show(featureLabel(k), draft.features.includes(k)));
        if (!visible.length) return null;
        shownAny = true;
        return (
          <Group
            key={g.label}
            label={g.label}
            count={keys.filter((k) => draft.features.includes(k)).length}
            total={keys.length}
            onAll={() => setDraft({ ...draft, features: setMany(draft.features, visible, true) })}
            onNone={() => setDraft({ ...draft, features: setMany(draft.features, visible, false) })}
          >
            {visible.map((k) => (
              <Chip key={k} on={draft.features.includes(k)} label={featureLabel(k)} onClick={() => setDraft({ ...draft, features: toggleIn(draft.features, k) })} />
            ))}
          </Group>
        );
      })
    : null;
  const moduleSection =
    draft && canGrantModuleAccess && tab === 'modules'
      ? moduleGroups.map((g) => {
          const visible = g.mods.filter((m) => show(m.label, draft.modules.includes(m.key)) || (draft.modules.includes(m.key) && layerMatch(m.key)));
          if (!visible.length) return null;
          shownAny = true;
          const keys = visible.map((m) => m.key as string);
          return (
            <Group
              key={g.key}
              label={g.label}
              count={g.mods.filter((m) => draft.modules.includes(m.key)).length}
              total={g.mods.length}
              onAll={() => setDraft(withModules(draft, setMany(draft.modules, keys, true)))}
              onNone={() => setDraft(withModules(draft, setMany(draft.modules, keys, false)))}
            >
              {visible.map((m) => {
                const on = draft.modules.includes(m.key);
                const opts = on && isLayered(m.key) ? layerOptions(m.key) : [];
                const cur = opts.length ? layersIn(draft, m.key) : [];
                const isOpen = opts.length > 0 && (expanded.includes(m.key) || layerMatch(m.key));
                const shownOpts = layerMatch(m.key) && !m.label.toLowerCase().includes(q) ? opts.filter((l) => l.label.toLowerCase().includes(q)) : opts;
                return (
                  <div key={m.key} className={isOpen ? 'sm:col-span-2' : ''}>
                    <div className="flex gap-1">
                      <Chip className="flex-1 min-w-0" on={on} label={m.label} onClick={() => setDraft(withModules(draft, toggleIn(draft.modules, m.key)))} />
                      {opts.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setExpanded((x) => toggleIn(x, m.key))}
                          aria-expanded={isOpen}
                          aria-label={`What they may do inside ${m.label}`}
                          title="What they may do inside this module"
                          className={`shrink-0 flex items-center gap-1 px-2 rounded-xl border text-[11px] font-semibold ${
                            isOpen ? 'bg-blue-50 border-blue-300 text-blue-700' : 'bg-white/70 border-slate-200 text-slate-600 hover:border-blue-300'
                          }`}
                        >
                          {cur.length}/{opts.length}
                          <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                        </button>
                      )}
                    </div>
                    {isOpen && (
                      <div className="mt-1.5 ml-2 pl-3 border-l-2 border-blue-200">
                        <div className="flex items-center gap-2 mb-1">
                          <span className="text-[11px] font-semibold text-slate-600">Inside {m.label}</span>
                          <span className="ml-auto flex gap-1 text-[11px]">
                            <button type="button" onClick={() => setModuleLayers(m.key, opts.map((l) => l.key))} className="px-2 py-0.5 rounded-md text-blue-700 hover:bg-blue-50 font-semibold">
                              All
                            </button>
                            <button type="button" onClick={() => setModuleLayers(m.key, defaultLayers(m.key))} className="px-2 py-0.5 rounded-md text-slate-500 hover:bg-slate-100 font-semibold">
                              Default
                            </button>
                          </span>
                        </div>
                        <div className="grid sm:grid-cols-2 gap-1">
                          {shownOpts.map((l) => (
                            <Chip
                              key={l.key}
                              small
                              on={cur.includes(l.key)}
                              onClick={() => setModuleLayers(m.key, toggleIn(cur, l.key))}
                              label={
                                <>
                                  {l.label}
                                  {isExtraLayer(l.key) && (
                                    <span title="Not part of the usual default — only when ticked" className={`ml-1.5 text-[9px] font-bold uppercase px-1 rounded ${cur.includes(l.key) ? 'bg-white/25' : 'bg-amber-100 text-amber-700'}`}>
                                      extra
                                    </span>
                                  )}
                                </>
                              }
                            />
                          ))}
                        </div>
                        {cur.length === 0 && <p className="text-[11px] text-amber-700 mt-1">Nothing ticked — they get the module’s usual default.</p>}
                      </div>
                    )}
                  </div>
                );
              })}
            </Group>
          );
        })
      : null;

  const input = 'mt-1 w-full px-3 py-2 bg-white/80 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none';
  const isDefaultSaved = !!original?.is_default;

  return (
    <div className="fixed inset-0 z-50 liquid-glass-backdrop">
      <div className="fixed inset-0 flex items-center justify-center p-2 sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && void close()}>
        <div className="liquid-glass liquid-glass-in rounded-[32px] w-full max-w-5xl h-[94vh] sm:h-[88vh] flex flex-col overflow-hidden" role="dialog" aria-modal="true" aria-label="Access Templates">
          <div className="px-5 sm:px-6 pt-5 pb-3 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <LayoutTemplate className="w-4 h-4 text-blue-600" /> Access Templates
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">Ready-made access for a job role. Applying a template turns its switches on and adds its modules — nothing is removed.</p>
            </div>
            <button type="button" onClick={() => void close()} className="liquid-glass-chip w-9 h-9 rounded-full flex items-center justify-center text-slate-600 shrink-0" aria-label="Close">
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 min-h-0 flex flex-col md:flex-row gap-3 px-3 sm:px-4 pb-3">
            {/* Templates */}
            <div className="md:w-64 shrink-0 liquid-glass-inset rounded-2xl p-2 flex md:flex-col gap-1.5 overflow-x-auto md:overflow-x-visible md:overflow-y-auto">
              {templates.map((t) => {
                const on = draft?.id === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => void open(t)}
                    className={`shrink-0 text-left px-3 py-2 rounded-xl border w-[180px] md:w-auto ${on ? 'bg-blue-600 border-blue-600 text-white' : 'bg-white/70 border-transparent hover:bg-white text-slate-800'}`}
                  >
                    <div className="text-[13px] font-semibold flex items-center gap-1.5 min-w-0">
                      <span className="truncate">{t.name}</span>
                      {t.is_default && (
                        <span title="Default for new logins" className="shrink-0">
                          <Star className={`w-3.5 h-3.5 ${on ? 'text-white' : 'text-amber-500'}`} />
                        </span>
                      )}
                      {t.access && (
                        <span title="Holds what they may do inside each module" className="shrink-0">
                          <Layers className={`w-3.5 h-3.5 ${on ? 'text-white' : 'text-violet-500'}`} />
                        </span>
                      )}
                    </div>
                    <div className={`text-[11px] ${on ? 'text-blue-100' : 'text-slate-500'}`}>
                      {t.features.length} switches · {t.modules.length} modules
                    </div>
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => void open(null)}
                className={`shrink-0 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-[13px] font-semibold border-2 border-dashed w-[160px] md:w-auto ${
                  draft && !draft.id ? 'border-blue-400 text-blue-700 bg-white/70' : 'border-slate-300 text-slate-600 hover:border-blue-300 hover:text-blue-700'
                }`}
              >
                <Plus className="w-4 h-4" /> New template
              </button>
            </div>

            {/* Editor */}
            <div className="flex-1 min-w-0 min-h-0 flex flex-col">
              {!draft ? (
                <div className="flex-1 flex items-center justify-center text-sm text-slate-500">Pick a template, or make a new one.</div>
              ) : (
                <>
                  <div className="flex-1 min-h-0 overflow-y-auto px-1 space-y-3">
                    {error && <div className="rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs px-3.5 py-2.5">{error}</div>}
                    <div className="grid sm:grid-cols-2 gap-3">
                      <label className="block">
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">Name</span>
                        <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Driver" className={input} />
                      </label>
                      <label className="block">
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">Description</span>
                        <input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder="Who is this for?" className={input} />
                      </label>
                    </div>

                    <label className="flex items-start gap-2 px-3 py-2.5 rounded-xl border border-amber-200 bg-amber-50/70 text-sm cursor-pointer">
                      <input type="checkbox" className="mt-0.5" checked={!!draft.is_default} disabled={isDefaultSaved} onChange={(e) => setDraft({ ...draft, is_default: e.target.checked })} />
                      <span>
                        <span className="font-semibold text-slate-800">Default for new logins</span>
                        <span className="block text-xs text-slate-500">
                          Given to every login created by Data Import → Employee Details. Only one template is the default{isDefaultSaved ? ' — to change it, make another template the default.' : '.'}
                        </span>
                      </span>
                    </label>

                    {draft.access && (
                      <div className="rounded-xl border border-violet-200 bg-violet-50/70 text-xs text-violet-800 px-3 py-2">
                        Saved from Module Access: it also keeps the Mobile App access, and fills Module Access in exactly when applied there.
                      </div>
                    )}

                    <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 py-1.5 bg-white/70 backdrop-blur rounded-xl">
                      {canGrantModuleAccess && (
                        <div className="flex bg-slate-100 rounded-full p-0.5 text-xs font-semibold" role="tablist">
                          {(
                            [
                              ['switches', 'Switches', draft.features.length],
                              ['modules', 'Admin modules', draft.modules.length]
                            ] as const
                          ).map(([k, l, n]) => (
                            <button
                              key={k}
                              type="button"
                              role="tab"
                              aria-selected={tab === k}
                              onClick={() => setTab(k)}
                              className={`px-3 py-1.5 rounded-full flex items-center gap-1.5 ${tab === k ? 'bg-white shadow-sm text-slate-900' : 'text-slate-500'}`}
                            >
                              {l}
                              <span className={`text-[10px] px-1.5 rounded-full ${n ? 'bg-blue-100 text-blue-700' : 'bg-slate-200 text-slate-500'}`}>{n}</span>
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="relative flex-1 min-w-[180px]">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          value={query}
                          onChange={(e) => setQuery(e.target.value)}
                          placeholder="Search switches and modules…"
                          aria-label="Search switches and modules"
                          className="w-full pl-9 pr-8 py-2 bg-white/90 border border-slate-200 rounded-xl text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                        />
                        {query && (
                          <button type="button" onClick={() => setQuery('')} className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400" aria-label="Clear search">
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 px-2 cursor-pointer">
                        <input type="checkbox" checked={selectedOnly} onChange={(e) => setSelectedOnly(e.target.checked)} /> Selected only
                      </label>
                    </div>

                    {tab === 'switches' ? (
                      <div>
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1.5">Switches to turn on</div>
                        <div className="space-y-2">{featureSection}</div>
                      </div>
                    ) : (
                      <div>
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1.5">Admin Panel modules to add</div>
                        <div className="space-y-2">{moduleSection}</div>
                        <p className="text-[11px] text-slate-400 mt-1">
                          Press the <b>n/m</b> beside a ticked module to choose what they may do inside it. That applies to a module the template adds; one the account already has keeps its own. Modules are only added to accounts you’re allowed to give modules to.
                        </p>
                      </div>
                    )}
                    {!shownAny && <div className="text-center text-sm text-slate-500 py-6">{selectedOnly ? 'Nothing selected yet.' : 'Nothing matches your search.'}</div>}
                  </div>

                  {/* Always in view */}
                  <div className="mt-3 liquid-glass-inset rounded-2xl px-3 py-2.5 flex flex-wrap items-center gap-2">
                    <span className="text-xs text-slate-600">
                      <b className="text-slate-900">{draft.features.length}</b> switches · <b className="text-slate-900">{draft.modules.length}</b> modules
                      {dirty && <span className="ml-2 text-amber-700 font-semibold">· not saved</span>}
                    </span>
                    <span className="ml-auto flex flex-wrap gap-2">
                      {!!draft.id && !isDefaultSaved && (
                        <button type="button" onClick={() => void remove()} className="flex items-center gap-1 px-3 py-2 text-sm font-semibold rounded-full text-rose-600 hover:bg-rose-50">
                          <Trash2 className="w-4 h-4" /> Delete
                        </button>
                      )}
                      {dirty && original && (
                        <button type="button" onClick={() => setDraft(toDraft(original))} className="px-4 py-2 text-sm font-semibold rounded-full bg-white/80 text-slate-700 hover:bg-white">
                          Undo changes
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void save()}
                        disabled={saving || !draft.name.trim() || (!!draft.id && !dirty)}
                        className="liquid-glass-button rounded-full flex items-center gap-1.5 px-5 py-2 text-sm font-semibold disabled:opacity-50"
                      >
                        {saving && <Spinner size={14} />} {draft.id ? 'Save template' : 'Create template'}
                      </button>
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
