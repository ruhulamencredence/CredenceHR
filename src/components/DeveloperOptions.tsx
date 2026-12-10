/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> Developer Options (9 Dec 2026). Module "developer_options";
// each part needs its own tick (explicit-only layers, server.ts
// DEVELOPER_LAYER_KEYS), and the API checks the same:
//
//   API Service ("api_service") — partner apps WE serve: register one
//     (company, name, limit, IPs), its App ID and secret (shown once — only
//     a hash is kept), route permissions, new secret, on / off, remove,
//     and Access Logs (every API call and every SSO sign-in attempt).
//     Server: Erp360InboundSsoRoutes.ts, ServiceApiRoutes.ts,
//     DeveloperOptionsRoutes.ts (/api/developer/api-logs).
//
//   API Client ("api_client") — partner APIs WE call: each application's
//     company, name, code, base URL, App ID and App Secret (kept encrypted,
//     👁 fetches it on request), its services (Load standard 5 services),
//     Run Test from our server, and the calls made. Server:
//     DeveloperOptionsRoutes.ts.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity, ArrowLeft, Check, Code2, Copy, Download, Eye, EyeOff, Filter, KeyRound, Pencil, Play, Plug, Plus, Power, RefreshCw, ShieldCheck, Trash2, X
} from 'lucide-react';
import { useHrApi, Notice, inputCls } from './HrOpsShared';
import { SearchSelect } from './Combobox';
import { confirmDialog } from '../lib/confirmDialog';
import { apiUrl } from '../lib/api';
import type { User } from '../types';

type Msg = { type: 'success' | 'error'; text: string } | null;
type Tab = 'service' | 'logs' | 'client';
type Company = { id: number; name: string };

const ROUTE_LABELS: Record<string, string> = {
  'sso.initiate': 'SSO Initiate',
  'service.users.list': 'Service Users List',
  'service.departments.list': 'Service Departments List',
  'service.designations.list': 'Service Designations List',
  'service.branches.list': 'Service Branches List',
  'service.projects.list': 'Service Projects List'
};
const ROUTE_PATHS: Record<string, string> = {
  'sso.initiate': 'POST /v1/service/sso/initiate',
  'service.users.list': 'GET /v1/service/users',
  'service.departments.list': 'GET /v1/service/departments',
  'service.designations.list': 'GET /v1/service/designations',
  'service.branches.list': 'GET /v1/service/branches',
  'service.projects.list': 'GET /v1/service/projects'
};

const when = (s: string | null | undefined) =>
  s ? new Date(s).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
const day = (s: string | null | undefined) => (s ? new Date(s).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' }) : '—');
const btn = 'inline-flex items-center justify-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg border border-slate-200 text-slate-700 bg-white hover:bg-slate-50 disabled:opacity-50';
const btnMain = 'inline-flex items-center justify-center gap-1.5 text-xs font-semibold px-3.5 py-2 rounded-lg liquid-glass-button disabled:opacity-50';
// Icon buttons (house style): round glass chips, grey icon, theme colour on hover; delete turns red.
const iconBtn = 'liquid-glass-chip w-8 h-8 rounded-full inline-flex items-center justify-center text-slate-500 hover:text-[color:var(--g-accent)] transition-colors disabled:opacity-50';
const iconDanger = 'liquid-glass-chip w-8 h-8 rounded-full inline-flex items-center justify-center text-slate-500 hover:text-rose-600 transition-colors disabled:opacity-50';
const th = 'px-3 py-2 text-left text-[11px] font-bold uppercase tracking-wide text-slate-500 whitespace-nowrap';
const td = 'px-3 py-2 align-top';

const copyText = (text: string, onMsg: (m: Msg) => void) =>
  void navigator.clipboard?.writeText(text).then(
    () => onMsg({ type: 'success', text: 'Copied.' }),
    () => onMsg({ type: 'error', text: "Couldn't copy." })
  );

// House-style popup (CLAUDE.md): liquid-glass card over a dimmed page.
// Rendered on <body>: inside the Admin Panel card (blurred / transformed in
// the glass themes) a fixed popup would be held inside that card.
const GlassModal: React.FC<{ title: React.ReactNode; sub?: React.ReactNode; onClose: () => void; wide?: boolean; children: React.ReactNode }> = ({ title, sub, onClose, wide, children }) => {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-[1100] liquid-glass-backdrop flex items-end sm:items-center justify-center p-2 sm:p-4" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`w-full ${wide ? 'max-w-5xl' : 'max-w-lg'} max-h-full flex`}>
        <div role="dialog" aria-modal="true" className="liquid-glass liquid-glass-in rounded-[32px] w-full flex flex-col overflow-hidden">
          <div className="shrink-0 flex items-start gap-3 px-5 pt-4 pb-3">
            <div className="min-w-0 flex-1">
              <div className="font-bold text-slate-900">{title}</div>
              {sub && <div className="text-[11px] text-slate-500 mt-0.5 break-all">{sub}</div>}
            </div>
            <button type="button" onClick={onClose} className="liquid-glass-chip w-9 h-9 rounded-full flex items-center justify-center shrink-0" aria-label="Close">
              <X className="w-4 h-4 text-slate-600" />
            </button>
          </div>
          <div className="px-5 pb-5 overflow-y-auto min-h-0">{children}</div>
        </div>
      </div>
    </div>,
    document.body
  );
};

const Field: React.FC<{ label: string; children: React.ReactNode; hint?: string; className?: string }> = ({ label, children, hint, className }) => (
  <label className={`block ${className || ''}`}>
    <span className="block text-[11px] font-semibold text-slate-600 mb-1">{label}</span>
    {children}
    {hint && <span className="block text-[10px] text-slate-400 mt-0.5">{hint}</span>}
  </label>
);

const CompanyPicker: React.FC<{ companies: Company[]; value: string; onChange: (v: string) => void }> = ({ companies, value, onChange }) => (
  <SearchSelect value={value} onChange={(e) => onChange(e.target.value)} className={inputCls} aria-label="Company">
    <option value="">— Select company —</option>
    {companies.map((c) => (
      <option key={c.id} value={String(c.id)}>
        {c.name}
      </option>
    ))}
  </SearchSelect>
);

// =============================================================================
// API Service — partner apps we serve
// =============================================================================
interface SvcClient {
  id: number;
  name: string;
  app_id: string;
  is_active: boolean;
  allowed_ips: string;
  rate_per_minute: number;
  token_ttl_seconds: number;
  company_id: number;
  allowed_routes: string[];
  secret_rotated_at: string | null;
  last_used_at: string | null;
  created_at: string | null;
}
type SvcData = { clients: SvcClient[]; companies: Company[]; routes: string[]; base_url: string };

const ApiServiceView: React.FC<{ api: ReturnType<typeof useHrApi>; token: string; onMsg: (m: Msg) => void; onLogs: () => void }> = ({ api, token, onMsg, onLogs }) => {
  const [data, setData] = useState<SvcData | null>(null);
  const [reg, setReg] = useState({ company_id: '1', name: '', rate: '60', ips: '' });
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<{ name: string; app_id: string; secret: string } | null>(null);
  const [editing, setEditing] = useState<SvcClient | null>(null);
  const [routesFor, setRoutesFor] = useState<SvcClient | null>(null);

  const load = useCallback(() => {
    api.get<SvcData>('/api/system/sso-clients').then(setData).catch((e) => onMsg({ type: 'error', text: e.message }));
  }, [api, onMsg]);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e: any) {
      onMsg({ type: 'error', text: e.message });
    } finally {
      setBusy(false);
    }
  };
  const register = () =>
    run(async () => {
      const name = reg.name.trim();
      if (!name) throw new Error('Give the client app a name, e.g. 360 ERP.');
      const d = await api.post('/api/system/sso-clients', { name, company_id: reg.company_id || null, rate_per_minute: Number(reg.rate) || 60, allowed_ips: reg.ips, allowed_routes: [] });
      setSecret({ name, ...d });
      setReg({ ...reg, name: '', ips: '' });
      load();
    });
  const update = (c: SvcClient, patch: Partial<SvcClient>) =>
    api.put(`/api/system/sso-clients/${c.id}`, {
      name: patch.name ?? c.name,
      is_active: patch.is_active ?? c.is_active,
      allowed_ips: patch.allowed_ips ?? c.allowed_ips,
      rate_per_minute: patch.rate_per_minute ?? c.rate_per_minute,
      token_ttl_seconds: patch.token_ttl_seconds ?? c.token_ttl_seconds,
      company_id: patch.company_id ?? c.company_id,
      allowed_routes: patch.allowed_routes ?? c.allowed_routes
    });
  const toggle = async (c: SvcClient) => {
    if (c.is_active && !(await confirmDialog(`Switch off ${c.name}? Its calls are refused until it is switched on again.`, { tone: 'danger', confirmLabel: 'Switch off' }))) return;
    await run(async () => {
      await update(c, { is_active: !c.is_active });
      onMsg({ type: 'success', text: `${c.name} switched ${c.is_active ? 'off' : 'on'}.` });
      load();
    });
  };
  const rotate = async (c: SvcClient) => {
    if (!(await confirmDialog(`Make a new secret for ${c.name}? The old one stops working at once — its server needs the new one.`, { tone: 'danger', confirmLabel: 'New secret' }))) return;
    await run(async () => {
      const d = await api.post(`/api/system/sso-clients/${c.id}/rotate`, {});
      setSecret({ name: c.name, ...d });
      load();
    });
  };
  const remove = async (c: SvcClient) => {
    if (!(await confirmDialog(`Delete ${c.name}? Its App ID stops working at once. Its log stays.`, { tone: 'danger', confirmLabel: 'Delete' }))) return;
    await run(async () => {
      await api.del(`/api/system/sso-clients/${c.id}`);
      onMsg({ type: 'success', text: `${c.name} deleted.` });
      load();
    });
  };
  const downloadGuide = () =>
    run(async () => {
      const res = await fetch(apiUrl('/api/developer/partner-guide'), { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Couldn't download the guide.");
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await res.blob());
      a.download = 'CredenceHR-API-Guide.md';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    });

  if (!data) return <div className="text-xs text-slate-400 py-6 text-center">Loading…</div>;
  const companyName = (id: number) => data.companies.find((c) => c.id === id)?.name || (id === 1 ? 'Mother company' : `Company ${id}`);

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="px-4 py-3 border-b border-slate-100 text-sm font-bold text-slate-900">Register New API Service Client</div>
        <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_140px_1.3fr_auto] gap-3 items-end">
          <Field label="Company">
            <CompanyPicker companies={data.companies} value={reg.company_id} onChange={(v) => setReg({ ...reg, company_id: v })} />
          </Field>
          <Field label="Client App Name">
            <input value={reg.name} onChange={(e) => setReg({ ...reg, name: e.target.value })} maxLength={100} placeholder="e.g. 360 ERP" className={inputCls} />
          </Field>
          <Field label="Rate Limit (req/min)">
            <input type="number" min={1} max={1000} value={reg.rate} onChange={(e) => setReg({ ...reg, rate: e.target.value })} className={inputCls} />
          </Field>
          <Field label="Allowed IPs (comma separated, empty = any)">
            <input value={reg.ips} onChange={(e) => setReg({ ...reg, ips: e.target.value })} placeholder="192.168.1.1, 10.0.0.1" className={inputCls} />
          </Field>
          <button type="button" disabled={busy || !reg.name.trim()} onClick={register} className={`${btnMain} h-[38px]`}>
            <KeyRound className="w-3.5 h-3.5" /> Register
          </button>
        </div>
        <div className="px-4 pb-3 text-[11px] text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            Base URL: <span className="font-mono">{data.base_url}</span>
          </span>
          <button type="button" onClick={() => copyText(data.base_url, onMsg)} className="inline-flex items-center gap-0.5 text-[color:var(--g-accent)] font-semibold">
            <Copy className="w-3 h-3" /> Copy
          </button>
          <button type="button" onClick={downloadGuide} disabled={busy} className="inline-flex items-center gap-1 text-[color:var(--g-accent)] font-semibold">
            <Download className="w-3 h-3" /> Download API guide (for the partner's developers)
          </button>
        </div>
      </div>

      {secret && (
        <div data-testid="dev-secret-once" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-1.5">
          <div className="font-semibold">Give these to {secret.name} now — the secret is shown only this once (only its hash is kept).</div>
          {[
            ['X-App-Id', secret.app_id],
            ['X-App-Secret', secret.secret]
          ].map(([k, v]) => (
            <div key={k} className="flex items-center gap-2">
              <span className="w-24 shrink-0 font-semibold">{k}</span>
              <span className="font-mono break-all flex-1">{v}</span>
              <button type="button" onClick={() => copyText(v, onMsg)} className="shrink-0 text-[color:var(--g-accent)]" aria-label={`Copy ${k}`}>
                <Copy className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
          <button type="button" onClick={() => setSecret(null)} className="text-[11px] font-semibold underline">
            I've saved it
          </button>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-2">
          <span className="text-sm font-bold text-slate-900">Registered API Clients</span>
          <span className="flex items-center gap-2">
            <button type="button" onClick={onLogs} className={btn}>
              <Activity className="w-3.5 h-3.5" /> Access Logs
            </button>
            <span className="text-[11px] font-bold bg-slate-700 text-white rounded-full px-2 py-0.5">{data.clients.length}</span>
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50">
              <tr>
                <th className={th}>Client</th>
                <th className={th}>App ID</th>
                <th className={th}>Secret key</th>
                <th className={th}>Allowed IPs</th>
                <th className={th}>Rate</th>
                <th className={th}>Status</th>
                <th className={`${th} text-right`}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {data.clients.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-slate-400">
                    No client yet. Register one above to give it its keys.
                  </td>
                </tr>
              )}
              {data.clients.map((c) => {
                const ips = c.allowed_ips.split(/[\s,]+/).filter(Boolean);
                return (
                  <tr key={c.id} className="border-t border-slate-100" data-testid="dev-service-row">
                    <td className={td}>
                      <div className="font-semibold text-slate-900">{c.name}</div>
                      <div className="text-[11px] text-slate-500">{companyName(c.company_id)}</div>
                    </td>
                    <td className={td}>
                      <span className="font-mono">{c.app_id}</span>
                      <button type="button" onClick={() => copyText(c.app_id, onMsg)} className="ml-1 text-slate-500 hover:text-slate-800 align-middle" aria-label="Copy App ID">
                        <Copy className="w-3.5 h-3.5 inline" />
                      </button>
                    </td>
                    <td className={td} title="Shown once when made — only a hash is kept. Use 🔑 for a new one.">
                      <span className="font-mono tracking-widest text-slate-500">••••••••••</span>
                      <div className="text-[10px] text-slate-400">made {day(c.secret_rotated_at)}</div>
                    </td>
                    <td className={td}>
                      {ips.length === 0 ? (
                        <span className="px-2 py-0.5 rounded border border-slate-200 text-slate-600">Any IP</span>
                      ) : (
                        <span className="flex flex-wrap gap-1" title={ips.join(', ')}>
                          {ips.slice(0, 2).map((ip) => (
                            <span key={ip} className="px-2 py-0.5 rounded bg-slate-600 text-white font-mono">
                              {ip}
                            </span>
                          ))}
                          {ips.length > 2 && <span className="px-2 py-0.5 rounded border border-slate-200 font-semibold">+{ips.length - 2} more</span>}
                        </span>
                      )}
                    </td>
                    <td className={`${td} whitespace-nowrap`}>{c.rate_per_minute} req/m</td>
                    <td className={`${td} whitespace-nowrap`}>
                      <span className={`inline-flex items-center gap-1 ${c.is_active ? 'text-emerald-700' : 'text-slate-500'}`}>
                        <span className={`w-2 h-2 rounded-full ${c.is_active ? 'bg-emerald-500' : 'bg-slate-400'}`} /> {c.is_active ? 'Active' : 'Off'}
                      </span>
                      <div className="text-[10px] text-slate-400">last used {day(c.last_used_at)}</div>
                    </td>
                    <td className={`${td} text-right whitespace-nowrap`}>
                      <span className="inline-flex gap-1">
                        <button type="button" onClick={() => setEditing(c)} className={`${iconBtn}`} aria-label="Edit" title="Edit">
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button type="button" onClick={() => setRoutesFor(c)} className={`${iconBtn} relative`} aria-label="Route permission" title="Route permission">
                          <ShieldCheck className="w-3.5 h-3.5" />
                          <span className="absolute -top-1.5 -right-1.5 min-w-4 h-4 px-1 rounded-full bg-[color:var(--g-accent)] text-white text-[9px] font-bold ring-2 ring-white flex items-center justify-center">{c.allowed_routes.length}</span>
                        </button>
                        <button type="button" disabled={busy} onClick={() => void rotate(c)} className={`${iconBtn}`} aria-label="New secret" title="New secret">
                          <KeyRound className="w-3.5 h-3.5" />
                        </button>
                        <button type="button" disabled={busy} onClick={() => void toggle(c)} className={`${iconBtn}`} aria-label={c.is_active ? 'Switch off' : 'Switch on'} title={c.is_active ? 'Switch off' : 'Switch on'}>
                          <Power className="w-3.5 h-3.5" />
                        </button>
                        <button type="button" disabled={busy} onClick={() => void remove(c)} className={`${iconDanger}`} aria-label="Delete" title="Delete">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {editing && (
        <EditServiceClient
          client={editing}
          companies={data.companies}
          onClose={() => setEditing(null)}
          onSave={async (patch) => {
            await update(editing, patch);
            onMsg({ type: 'success', text: `${patch.name || editing.name} saved.` });
            setEditing(null);
            load();
          }}
        />
      )}
      {routesFor && (
        <RoutePermissions
          client={routesFor}
          routes={data.routes}
          onClose={() => setRoutesFor(null)}
          onSave={async (routes) => {
            await update(routesFor, { allowed_routes: routes });
            onMsg({ type: 'success', text: `Route permission saved for ${routesFor.name}.` });
            setRoutesFor(null);
            load();
          }}
        />
      )}
    </div>
  );
};

const EditServiceClient: React.FC<{ client: SvcClient; companies: Company[]; onClose: () => void; onSave: (p: Partial<SvcClient>) => Promise<void> }> = ({ client, companies, onClose, onSave }) => {
  const [f, setF] = useState({
    name: client.name,
    company_id: String(client.company_id || 1),
    rate: String(client.rate_per_minute),
    ips: client.allowed_ips,
    ttl: String(client.token_ttl_seconds),
    active: client.is_active
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      await onSave({ name: f.name.trim(), company_id: Number(f.company_id) || 1, rate_per_minute: Number(f.rate) || 60, allowed_ips: f.ips, token_ttl_seconds: Number(f.ttl) || 120, is_active: f.active });
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <GlassModal title={`Edit ${client.name}`} sub={`App ID ${client.app_id}`} onClose={onClose}>
      <div className="space-y-3">
        <Field label="Company (only its lists are given)">
          <CompanyPicker companies={companies} value={f.company_id} onChange={(v) => setF({ ...f, company_id: v })} />
        </Field>
        <Field label="Client App Name">
          <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={100} className={inputCls} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Rate Limit (req/min)">
            <input type="number" min={1} max={1000} value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} className={inputCls} />
          </Field>
          <Field label="SSO link valid for (seconds)">
            <input type="number" min={30} max={600} value={f.ttl} onChange={(e) => setF({ ...f, ttl: e.target.value })} className={inputCls} />
          </Field>
        </div>
        <Field label="Allowed IPs (comma separated, empty = any)">
          <input value={f.ips} onChange={(e) => setF({ ...f, ips: e.target.value })} className={inputCls} />
        </Field>
        <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          <input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Active
        </label>
        {err && <p className="text-xs text-rose-700">{err}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className={btn}>
            Cancel
          </button>
          <button type="button" disabled={busy || !f.name.trim()} onClick={save} className="liquid-glass-button rounded-full px-5 py-2 text-sm font-semibold">
            Save
          </button>
        </div>
      </div>
    </GlassModal>
  );
};

const RoutePermissions: React.FC<{ client: SvcClient; routes: string[]; onClose: () => void; onSave: (r: string[]) => Promise<void> }> = ({ client, routes, onClose, onSave }) => {
  const [picked, setPicked] = useState<string[]>(client.allowed_routes);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const all = routes.every((r) => picked.includes(r));
  return (
    <GlassModal title={`API Route Permission: ${client.name}`} sub="Only ticked routes can be called with this App ID — the rest answer 403." onClose={onClose}>
      <label className="flex items-center gap-2 text-sm font-bold text-slate-800 pb-2 border-b border-slate-200/70">
        <input type="checkbox" checked={all} onChange={(e) => setPicked(e.target.checked ? [...routes] : [])} /> Select All
      </label>
      <div className="liquid-glass-inset rounded-2xl mt-3 p-3 space-y-2">
        {routes.map((r) => (
          <label key={r} className="flex items-start gap-2 text-sm text-slate-800">
            <input type="checkbox" className="mt-1" checked={picked.includes(r)} onChange={(e) => setPicked(e.target.checked ? [...picked, r] : picked.filter((x) => x !== r))} />
            <span>
              {ROUTE_LABELS[r] || r} <span className="font-mono text-xs text-pink-600">{r}</span>
              <span className="block text-[10px] text-slate-400 font-mono">{ROUTE_PATHS[r] || ''}</span>
            </span>
          </label>
        ))}
      </div>
      {err && <p className="text-xs text-rose-700 mt-2">{err}</p>}
      <div className="flex justify-end gap-2 pt-4">
        <button type="button" onClick={onClose} className={btn}>
          Close
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onSave(picked);
            } catch (e: any) {
              setErr(e.message);
            } finally {
              setBusy(false);
            }
          }}
          className="liquid-glass-button rounded-full px-5 py-2 text-sm font-semibold"
        >
          Save Permission
        </button>
      </div>
    </GlassModal>
  );
};

// =============================================================================
// Access Logs — API calls and SSO logins
// =============================================================================
const AccessLogsView: React.FC<{ api: ReturnType<typeof useHrApi>; onMsg: (m: Msg) => void; onBack: () => void }> = ({ api, onMsg, onBack }) => {
  const weekAgo = useMemo(() => new Date(Date.now() - 7 * 86400000).toLocaleDateString('en-CA'), []);
  const [tab, setTab] = useState<'calls' | 'sso'>('calls');
  const [f, setF] = useState({ client: '', route: '', result: '', ip: '', from: weekAgo, to: '' });
  const [clients, setClients] = useState<{ id: number; name: string; app_id: string }[]>([]);
  const [data, setData] = useState<{ summary: any[]; rows: any[] } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get('/api/system/sso-clients').then((d: any) => setClients(d.clients || [])).catch(() => undefined);
  }, [api]);
  const load = useCallback(
    (filters = f, which = tab) => {
      setBusy(true);
      const qs = new URLSearchParams({ tab: which, ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)) });
      api
        .get(`/api/developer/api-logs?${qs}`)
        .then((d: any) => setData({ summary: d.summary || [], rows: d.rows || [] }))
        .catch((e) => onMsg({ type: 'error', text: e.message }))
        .finally(() => setBusy(false));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [api, onMsg]
  );
  useEffect(() => load(f, tab), [tab]); // eslint-disable-line react-hooks/exhaustive-deps
  const reset = () => {
    const blank = { client: '', route: '', result: '', ip: '', from: weekAgo, to: '' };
    setF(blank);
    load(blank, tab);
  };
  const statusChip = (s: number) => <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${s < 300 ? 'bg-emerald-600 text-white' : s < 500 ? 'bg-amber-400 text-slate-900' : 'bg-rose-600 text-white'}`}>{s}</span>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex gap-1 border-b border-slate-200">
          {(
            [
              ['calls', 'API calls'],
              ['sso', 'SSO logins']
            ] as const
          ).map(([k, label]) => (
            <button key={k} type="button" onClick={() => setTab(k)} className={`px-3 py-2 text-sm font-semibold -mb-px border-b-2 ${tab === k ? 'border-[color:var(--g-accent)] text-[color:var(--g-accent)]' : 'border-transparent text-slate-500'}`}>
              {label}
            </button>
          ))}
        </div>
        <button type="button" onClick={onBack} className={btn}>
          <ArrowLeft className="w-3.5 h-3.5" /> API Clients
        </button>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
        <div className="grid grid-cols-2 lg:grid-cols-[1.2fr_1.2fr_1fr_1fr_150px_150px_auto] gap-3 items-end">
          <Field label="Client">
            <SearchSelect value={f.client} onChange={(e) => setF({ ...f, client: e.target.value })} className={inputCls} aria-label="Client">
              <option value="">All</option>
              <option value="unknown">Unknown client (wrong App ID)</option>
              {clients.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.name} · {c.app_id}
                </option>
              ))}
            </SearchSelect>
          </Field>
          {tab === 'calls' ? (
            <Field label="Service route">
              <select value={f.route} onChange={(e) => setF({ ...f, route: e.target.value })} className={inputCls}>
                <option value="">All</option>
                {Object.keys(ROUTE_LABELS).map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <span className="hidden lg:block" />
          )}
          <Field label={tab === 'calls' ? 'Result' : 'SSO result'}>
            <select value={f.result} onChange={(e) => setF({ ...f, result: e.target.value })} className={inputCls}>
              <option value="">All</option>
              <option value="ok">{tab === 'calls' ? 'Succeeded' : 'Signed in'}</option>
              <option value="fail">{tab === 'calls' ? 'Refused / failed' : 'Refused'}</option>
            </select>
          </Field>
          <Field label="IP address">
            <input value={f.ip} onChange={(e) => setF({ ...f, ip: e.target.value })} className={inputCls} />
          </Field>
          <Field label="From">
            <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} className={inputCls} />
          </Field>
          <Field label="To">
            <input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} className={inputCls} />
          </Field>
          <span className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => load(f, tab)} className={btnMain}>
              <Filter className="w-3.5 h-3.5" /> Filter
            </button>
            <button type="button" onClick={reset} className={btn}>
              Reset
            </button>
          </span>
        </div>
        <p className="text-[11px] text-slate-500">
          {tab === 'calls'
            ? 'Default range is the last 7 days. Refused calls (wrong secret, no permission, IP, rate limit) are logged too.'
            : 'Default range is the last 7 days. One row per sign-in attempt when the person’s browser opens the link: signed in, no matching account, expired or reused link and so on.'}
        </p>
      </div>

      {data && (
        <>
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
              <span className="text-sm font-bold text-slate-900">{tab === 'calls' ? 'Summary by client and service route' : 'SSO summary by client and result'}</span>
              <span className="text-[11px] font-bold bg-slate-700 text-white rounded-full px-2 py-0.5">{data.summary.length}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50">
                  {tab === 'calls' ? (
                    <tr>
                      <th className={th}>Client</th>
                      <th className={th}>Service route</th>
                      <th className={`${th} text-right`}>Calls</th>
                      <th className={`${th} text-right`}>Failed</th>
                      <th className={th}>Last call</th>
                    </tr>
                  ) : (
                    <tr>
                      <th className={th}>Client</th>
                      <th className={th}>Result</th>
                      <th className={`${th} text-right`}>Count</th>
                      <th className={th}>Last</th>
                    </tr>
                  )}
                </thead>
                <tbody>
                  {data.summary.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-3 py-6 text-center text-slate-400">
                        {tab === 'calls' ? 'No calls in this range.' : 'No SSO attempts in this range.'}
                      </td>
                    </tr>
                  )}
                  {data.summary.map((s, i) =>
                    tab === 'calls' ? (
                      <tr key={i} className="border-t border-slate-100">
                        <td className={td}>
                          <div className="font-semibold">{s.client_name || 'Unknown client'}</div>
                          <div className="font-mono text-[10px] text-slate-500">{s.app_id || ''}</div>
                        </td>
                        <td className={`${td} font-mono text-pink-600`}>{s.route}</td>
                        <td className={`${td} text-right`}>{s.calls}</td>
                        <td className={`${td} text-right ${Number(s.failed) ? 'text-rose-600 font-bold' : ''}`}>{Number(s.failed) || 0}</td>
                        <td className={td}>{when(s.last_call)}</td>
                      </tr>
                    ) : (
                      <tr key={i} className="border-t border-slate-100">
                        <td className={`${td} font-semibold`}>{s.client_name || 'Unknown client'}</td>
                        <td className={td}>
                          <span className={Number(s.success) ? 'text-emerald-700' : 'text-rose-700'}>{s.reason || (Number(s.success) ? 'signed in' : 'refused')}</span>
                        </td>
                        <td className={`${td} text-right`}>{s.n}</td>
                        <td className={td}>{when(s.last_at)}</td>
                      </tr>
                    )
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
              <span className="text-sm font-bold text-slate-900">{tab === 'calls' ? 'Call log' : 'SSO login log'}</span>
              <span className="text-[11px] font-bold bg-slate-700 text-white rounded-full px-2 py-0.5">{data.rows.length}</span>
            </div>
            <div className="overflow-x-auto max-h-[60vh]">
              <table className="w-full text-xs" data-testid="dev-log-table">
                <thead className="bg-slate-50 sticky top-0">
                  {tab === 'calls' ? (
                    <tr>
                      <th className={th}>Time</th>
                      <th className={th}>Client</th>
                      <th className={th}>Service route</th>
                      <th className={th}>Request</th>
                      <th className={th}>IP</th>
                      <th className={th}>Status</th>
                      <th className={`${th} text-right`}>ms</th>
                    </tr>
                  ) : (
                    <tr>
                      <th className={th}>Time</th>
                      <th className={th}>Client</th>
                      <th className={th}>Identity sent</th>
                      <th className={th}>Matched user</th>
                      <th className={th}>Partner IP</th>
                      <th className={th}>Browser IP</th>
                      <th className={th}>Result</th>
                    </tr>
                  )}
                </thead>
                <tbody>
                  {data.rows.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-3 py-6 text-center text-slate-400">
                        {tab === 'calls' ? 'No calls in this range.' : 'No SSO attempts in this range.'}
                      </td>
                    </tr>
                  )}
                  {data.rows.map((r) =>
                    tab === 'calls' ? (
                      <tr key={r.id} className="border-t border-slate-100">
                        <td className={`${td} whitespace-nowrap`}>{when(r.created_at)}</td>
                        <td className={td}>
                          <div className={r.client_name ? 'font-semibold' : 'text-slate-500'}>{r.client_name || 'Unknown client'}</div>
                          <div className="font-mono text-[10px] text-slate-500">{r.app_id || ''}</div>
                        </td>
                        <td className={`${td} font-mono text-pink-600`}>{r.route}</td>
                        <td className={`${td} font-mono break-all`} title={r.message || ''}>
                          {r.method ? `${r.method} ${r.path || ''}` : '—'}
                          {r.status >= 400 && r.message && <div className="text-[10px] text-rose-600 font-sans">{r.message}</div>}
                        </td>
                        <td className={`${td} font-mono`}>{r.ip || ''}</td>
                        <td className={td}>{statusChip(Number(r.status))}</td>
                        <td className={`${td} text-right`}>{r.ms ?? '—'}</td>
                      </tr>
                    ) : (
                      <tr key={r.id} className="border-t border-slate-100">
                        <td className={`${td} whitespace-nowrap`}>{when(r.created_at)}</td>
                        <td className={`${td} font-semibold`}>{r.client_name || '—'}</td>
                        <td className={td}>
                          {r.sent_email || '—'}
                          {r.sent_employee_id && <div className="text-[10px] text-slate-500">ID {r.sent_employee_id}</div>}
                        </td>
                        <td className={td}>
                          {r.user_name || '—'}
                          {r.user_email && <div className="text-[10px] text-slate-500">{r.user_email}</div>}
                        </td>
                        <td className={`${td} font-mono`}>{r.partner_ip || '—'}</td>
                        <td className={`${td} font-mono`}>
                          {r.browser_ip || '—'}
                          {r.platform && <div className="text-[10px] text-slate-500 font-sans">{r.platform}</div>}
                        </td>
                        <td className={td}>
                          <span className={`font-semibold ${Number(r.success) ? 'text-emerald-700' : 'text-rose-700'}`}>{Number(r.success) ? 'Signed in' : 'Refused'}</span>
                          {r.reason && <div className="text-[10px] text-slate-500">{r.reason}</div>}
                        </td>
                      </tr>
                    )
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

// =============================================================================
// API Client — partner APIs we call
// =============================================================================
interface ClientService {
  id: number;
  name: string;
  label: string;
  method: string;
  path: string;
  cache_seconds: number;
  is_active: boolean;
}
interface ClientApp {
  id: number;
  company_id: number | null;
  name: string;
  code: string;
  base_url: string;
  app_id: string;
  has_secret: boolean;
  is_active: boolean;
  created_at: string | null;
  updated_at: string | null;
  created_by_name: string | null;
  updated_by_name: string | null;
  services: ClientService[];
}
type ClientData = { apps: ClientApp[]; companies: Company[]; encryption_ready: boolean };

const methodChip = (m: string) => (
  <span className={`px-2 py-0.5 rounded text-[10px] font-bold text-white ${m === 'GET' ? 'bg-emerald-600' : m === 'POST' ? 'bg-blue-600' : m === 'DELETE' ? 'bg-rose-600' : 'bg-amber-500'}`}>{m}</span>
);
const exampleCode = (code: string, s: ClientService) =>
  `// Server code (TypeScript) — DeveloperOptionsRoutes.ts\nimport { callClientApi } from "./DeveloperOptionsRoutes";\n\nconst res = await callClientApi("${code}", "${s.name}", ${s.method === 'GET' ? '{ status: "all" }' : '{ /* body */ }'});\nif (res.ok) {\n  const data = res.body; // the partner's JSON\n} else {\n  console.warn(res.status, res.error);\n}`;

const ApiClientView: React.FC<{ api: ReturnType<typeof useHrApi>; onMsg: (m: Msg) => void }> = ({ api, onMsg }) => {
  const [data, setData] = useState<ClientData | null>(null);
  const [form, setForm] = useState<ClientApp | 'new' | null>(null);
  const [servicesOf, setServicesOf] = useState<number | null>(null);
  const [shown, setShown] = useState<Record<number, string>>({});
  const [calls, setCalls] = useState<any[] | null>(null);

  const load = useCallback(() => {
    api.get<ClientData>('/api/developer/client-apps').then(setData).catch((e) => onMsg({ type: 'error', text: e.message }));
  }, [api, onMsg]);
  useEffect(load, [load]);
  const loadCalls = () => api.get('/api/developer/client-calls').then((d: any) => setCalls(d.rows || [])).catch((e) => onMsg({ type: 'error', text: e.message }));

  const reveal = async (a: ClientApp) => {
    if (shown[a.id] != null) return setShown(({ [a.id]: _, ...rest }) => rest);
    try {
      const d = await api.get(`/api/developer/client-apps/${a.id}/secret`);
      setShown((s) => ({ ...s, [a.id]: d.secret }));
    } catch (e: any) {
      onMsg({ type: 'error', text: e.message });
    }
  };
  const copySecret = async (a: ClientApp) => {
    try {
      const d = shown[a.id] != null ? { secret: shown[a.id] } : await api.get(`/api/developer/client-apps/${a.id}/secret`);
      copyText(d.secret, onMsg);
    } catch (e: any) {
      onMsg({ type: 'error', text: e.message });
    }
  };
  const remove = async (a: ClientApp) => {
    if (!(await confirmDialog(`Delete ${a.name} (${a.code}) and its ${a.services.length} services? Our code that calls ${a.code} stops working.`, { tone: 'danger', confirmLabel: 'Delete' }))) return;
    try {
      const d = await api.del<ClientData>(`/api/developer/client-apps/${a.id}`);
      setData((x) => (x ? { ...x, apps: d.apps } : x));
      onMsg({ type: 'success', text: `${a.name} deleted.` });
    } catch (e: any) {
      onMsg({ type: 'error', text: e.message });
    }
  };

  if (!data) return <div className="text-xs text-slate-400 py-6 text-center">Loading…</div>;
  const companyName = (id: number | null) => (id ? data.companies.find((c) => c.id === id)?.name || `Company ${id}` : '—');
  const svcApp = data.apps.find((a) => a.id === servicesOf) || null;

  return (
    <div className="space-y-4">
      {!data.encryption_ready && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          The server has no encryption key for partner secrets yet. Add <span className="font-mono">API_CLIENT_ENCRYPTION_KEY</span> (or <span className="font-mono">MAIL_ENCRYPTION_KEY</span>) to the server's .env, then restart.
        </div>
      )}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-bold text-slate-900">Partner APIs we call</span>
          <span className="flex gap-2">
            <button type="button" onClick={() => void loadCalls()} className={btn}>
              <Activity className="w-3.5 h-3.5" /> Recent calls
            </button>
            <button type="button" onClick={() => setForm('new')} className={btnMain} data-testid="dev-client-add">
              <Plus className="w-3.5 h-3.5" /> Add Client API
            </button>
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50">
              <tr>
                <th className={th}>No.</th>
                <th className={th}>Company</th>
                <th className={th}>Application</th>
                <th className={th}>App ID</th>
                <th className={th}>App Secret</th>
                <th className={th}>Status</th>
                <th className={th}>Created</th>
                <th className={th}>Updated</th>
                <th className={`${th} text-right`}>Action</th>
              </tr>
            </thead>
            <tbody>
              {data.apps.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-3 py-6 text-center text-slate-400">
                    No partner API yet. Add one with the App ID and Secret the partner gave you.
                  </td>
                </tr>
              )}
              {data.apps.map((a, i) => (
                <tr key={a.id} className="border-t border-slate-100" data-testid="dev-client-row">
                  <td className={td}>{i + 1}</td>
                  <td className={td}>{companyName(a.company_id)}</td>
                  <td className={td}>
                    <span className="font-semibold text-slate-900">{a.name}</span> <span className="ml-1 px-1.5 py-0.5 rounded border border-slate-200 text-[10px] font-bold">{a.code}</span>
                    <div className="text-[11px] text-sky-700 break-all">{a.base_url}</div>
                  </td>
                  <td className={td}>
                    <span className="font-mono">{a.app_id}</span>
                    <button type="button" onClick={() => copyText(a.app_id, onMsg)} className="ml-1 text-slate-500 hover:text-slate-800" aria-label="Copy App ID">
                      <Copy className="w-3.5 h-3.5 inline" />
                    </button>
                  </td>
                  <td className={`${td} whitespace-nowrap`}>
                    {a.has_secret ? (
                      <>
                        <span className="font-mono">{shown[a.id] != null ? shown[a.id] : '••••••••••'}</span>
                        <button type="button" onClick={() => void reveal(a)} className="ml-1 text-slate-500 hover:text-[color:var(--g-accent)]" aria-label={shown[a.id] != null ? 'Hide secret' : 'Show secret'}>
                          {shown[a.id] != null ? <EyeOff className="w-3.5 h-3.5 inline" /> : <Eye className="w-3.5 h-3.5 inline" />}
                        </button>
                        <button type="button" onClick={() => void copySecret(a)} className="ml-1 text-slate-500 hover:text-[color:var(--g-accent)]" aria-label="Copy secret">
                          <Copy className="w-3.5 h-3.5 inline" />
                        </button>
                      </>
                    ) : (
                      <span className="text-rose-600">not set</span>
                    )}
                  </td>
                  <td className={td}>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold text-white ${a.is_active ? 'bg-emerald-600' : 'bg-slate-400'}`}>{a.is_active ? 'Active' : 'Off'}</span>
                  </td>
                  <td className={`${td} whitespace-nowrap`}>
                    {day(a.created_at)}
                    <div className="text-[10px] text-slate-500">{a.created_by_name || ''}</div>
                  </td>
                  <td className={`${td} whitespace-nowrap`}>
                    {day(a.updated_at || a.created_at)}
                    <div className="text-[10px] text-slate-500">{a.updated_by_name || ''}</div>
                  </td>
                  <td className={`${td} text-right whitespace-nowrap`}>
                    <span className="inline-flex gap-1">
                      <button type="button" onClick={() => setServicesOf(a.id)} className={`${iconBtn} relative`} aria-label="Services" title="Services" data-testid="dev-client-services">
                        <Plug className="w-3.5 h-3.5" />
                        <span className="absolute -top-1.5 -right-1.5 min-w-4 h-4 px-1 rounded-full bg-[color:var(--g-accent)] text-white text-[9px] font-bold ring-2 ring-white flex items-center justify-center">{a.services.length}</span>
                      </button>
                      <button type="button" onClick={() => setForm(a)} className={`${iconBtn}`} aria-label="Edit" title="Edit">
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button type="button" onClick={() => void remove(a)} className={`${iconDanger}`} aria-label="Delete" title="Delete">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {calls && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
            <span className="text-sm font-bold text-slate-900">Our calls to partners (last 30 days)</span>
            <button type="button" onClick={() => setCalls(null)} className="text-slate-500" aria-label="Hide">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="overflow-x-auto max-h-[50vh]">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 sticky top-0">
                <tr>
                  <th className={th}>Time</th>
                  <th className={th}>Application</th>
                  <th className={th}>Service</th>
                  <th className={th}>Request</th>
                  <th className={th}>Status</th>
                  <th className={`${th} text-right`}>ms</th>
                  <th className={th}>By</th>
                </tr>
              </thead>
              <tbody>
                {calls.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-3 py-6 text-center text-slate-400">
                      No calls yet.
                    </td>
                  </tr>
                )}
                {calls.map((c) => (
                  <tr key={c.id} className="border-t border-slate-100">
                    <td className={`${td} whitespace-nowrap`}>{when(c.created_at)}</td>
                    <td className={td}>{c.app_name || '—'}</td>
                    <td className={`${td} font-mono text-pink-600`}>{c.service}</td>
                    <td className={`${td} font-mono break-all`}>
                      {c.method} {c.path}
                      {c.error && <div className="text-[10px] text-rose-600 font-sans">{c.error}</div>}
                    </td>
                    <td className={td}>{c.status ?? '—'}</td>
                    <td className={`${td} text-right`}>{c.ms ?? '—'}</td>
                    <td className={td}>{Number(c.is_test) ? `Test · ${c.user_name || ''}` : 'Server'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {form && (
        <ClientAppForm
          app={form === 'new' ? null : form}
          companies={data.companies}
          onClose={() => setForm(null)}
          onSave={async (body) => {
            const d = form === 'new' ? await api.post<ClientData>('/api/developer/client-apps', body) : await api.put<ClientData>(`/api/developer/client-apps/${form.id}`, body);
            setData((x) => (x ? { ...x, apps: d.apps } : x));
            setShown({});
            onMsg({ type: 'success', text: `${body.name} saved.` });
            setForm(null);
          }}
        />
      )}
      {svcApp && <ServicesModal app={svcApp} api={api} onMsg={onMsg} onClose={() => setServicesOf(null)} onApps={(apps) => setData((x) => (x ? { ...x, apps } : x))} />}
    </div>
  );
};

const ClientAppForm: React.FC<{ app: ClientApp | null; companies: Company[]; onClose: () => void; onSave: (b: any) => Promise<void> }> = ({ app, companies, onClose, onSave }) => {
  const [f, setF] = useState({
    company_id: app?.company_id ? String(app.company_id) : '',
    name: app?.name || '',
    code: app?.code || '',
    base_url: app?.base_url || '',
    app_id: app?.app_id || '',
    app_secret: '',
    is_active: app ? app.is_active : true
  });
  const [see, setSee] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      await onSave({ ...f, company_id: f.company_id || null });
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <GlassModal title={app ? `Edit ${app.name}` : 'Add Client API'} onClose={onClose}>
      <div className="space-y-3">
        <Field label="Company">
          <CompanyPicker companies={companies} value={f.company_id} onChange={(v) => setF({ ...f, company_id: v })} />
        </Field>
        <Field label="Application Name">
          <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={100} placeholder="e.g. HRM" className={inputCls} />
        </Field>
        <div className="grid grid-cols-1 sm:grid-cols-[140px_1fr] gap-3">
          <Field label="App Code" hint="Our code calls it by this name">
            <input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} maxLength={40} placeholder="HRM" className={`${inputCls} font-mono`} />
          </Field>
          <Field label="Base URL">
            <input value={f.base_url} onChange={(e) => setF({ ...f, base_url: e.target.value })} placeholder="https://erp.example.com/api" className={inputCls} />
          </Field>
        </div>
        <Field label="App ID">
          <input value={f.app_id} onChange={(e) => setF({ ...f, app_id: e.target.value })} maxLength={128} className={`${inputCls} font-mono`} />
        </Field>
        <Field label="App Secret" hint={app ? 'Leave empty to keep the saved secret.' : 'Kept encrypted on the server.'}>
          <span className="flex">
            <input type={see ? 'text' : 'password'} autoComplete="new-password" value={f.app_secret} onChange={(e) => setF({ ...f, app_secret: e.target.value })} className={`${inputCls} rounded-r-none font-mono`} />
            <button type="button" onClick={() => setSee((v) => !v)} className="px-3 border border-l-0 border-slate-200 rounded-r-lg bg-white text-slate-600" aria-label={see ? 'Hide' : 'Show'}>
              {see ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </span>
        </Field>
        <Field label="Status">
          <select value={f.is_active ? '1' : '0'} onChange={(e) => setF({ ...f, is_active: e.target.value === '1' })} className={inputCls}>
            <option value="1">Active</option>
            <option value="0">Off</option>
          </select>
        </Field>
        {err && <p className="text-xs text-rose-700">{err}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className={btn}>
            Cancel
          </button>
          <button type="button" disabled={busy} onClick={save} className="liquid-glass-button rounded-full px-5 py-2 text-sm font-semibold">
            Save
          </button>
        </div>
      </div>
    </GlassModal>
  );
};

type SvcForm = { id?: number; name: string; label: string; method: string; path: string; cache_seconds: string; is_active: boolean };
const ServicesModal: React.FC<{ app: ClientApp; api: ReturnType<typeof useHrApi>; onMsg: (m: Msg) => void; onClose: () => void; onApps: (apps: ClientApp[]) => void }> = ({ app, api, onMsg, onClose, onApps }) => {
  const [form, setForm] = useState<SvcForm | null>(null);
  const [codeOf, setCodeOf] = useState<number | null>(null);
  const [testOf, setTestOf] = useState<ClientService | null>(null);
  const [testData, setTestData] = useState('{\n  "status": "all"\n}');
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr('');
    try {
      await fn();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      if (!form) return;
      const body = { ...form, cache_seconds: Number(form.cache_seconds) || 0 };
      const d: any = form.id ? await api.put(`/api/developer/client-apps/${app.id}/services/${form.id}`, body) : await api.post(`/api/developer/client-apps/${app.id}/services`, body);
      onApps(d.apps);
      setForm(null);
    });
  const loadStandard = () =>
    run(async () => {
      const d: any = await api.post(`/api/developer/client-apps/${app.id}/services`, { standard: true });
      onApps(d.apps);
      onMsg({ type: 'success', text: 'Standard services loaded.' });
    });
  const remove = async (s: ClientService) => {
    if (!(await confirmDialog(`Delete the service ${s.name}?`, { tone: 'danger', confirmLabel: 'Delete' }))) return;
    await run(async () => {
      const d: any = await api.del(`/api/developer/client-apps/${app.id}/services/${s.id}`);
      onApps(d.apps);
    });
  };
  const test = () =>
    run(async () => {
      if (!testOf) return;
      let data: any = {};
      try {
        data = testData.trim() ? JSON.parse(testData) : {};
      } catch {
        throw new Error('Data (JSON) is not valid JSON.');
      }
      setResult(null);
      setResult(await api.post(`/api/developer/client-apps/${app.id}/services/${testOf.id}/test`, { data }));
    });

  return (
    <GlassModal title={`Services — ${app.name}`} sub={`Code: ${app.code} | ${app.base_url}`} onClose={onClose} wide>
      <div className="flex flex-wrap gap-2 mb-3">
        <button type="button" onClick={() => setForm({ name: '', label: '', method: 'GET', path: '/v1/service/', cache_seconds: '0', is_active: true })} className={btn}>
          <Plus className="w-3.5 h-3.5" /> Add Service
        </button>
        <button type="button" disabled={busy} onClick={loadStandard} className={btn} data-testid="dev-load-standard">
          <Download className="w-3.5 h-3.5" /> Load standard 5 services
        </button>
      </div>

      {form && (
        <div className="liquid-glass-inset rounded-2xl p-3 mb-3 grid grid-cols-2 lg:grid-cols-[1.1fr_1.2fr_100px_1.5fr_90px_auto] gap-2 items-end">
          <Field label="Service name">
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="users.list" className={`${inputCls} font-mono`} />
          </Field>
          <Field label="Label">
            <input value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder="User list" className={inputCls} />
          </Field>
          <Field label="Method">
            <select value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })} className={inputCls}>
              {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </Field>
          <Field label="Path (after the base URL)">
            <input value={form.path} onChange={(e) => setForm({ ...form, path: e.target.value })} className={`${inputCls} font-mono`} />
          </Field>
          <Field label="Cache (s)">
            <input type="number" min={0} max={86400} value={form.cache_seconds} onChange={(e) => setForm({ ...form, cache_seconds: e.target.value })} className={inputCls} />
          </Field>
          <span className="flex items-center gap-2">
            <label className="flex items-center gap-1 text-xs">
              <input type="checkbox" checked={form.is_active} onChange={(e) => setForm({ ...form, is_active: e.target.checked })} /> Active
            </label>
            <button type="button" disabled={busy} onClick={save} className={btnMain}>
              <Check className="w-3.5 h-3.5" /> Save
            </button>
            <button type="button" onClick={() => setForm(null)} className={btn}>
              Cancel
            </button>
          </span>
        </div>
      )}
      {err && <p className="text-xs text-rose-700 mb-2">{err}</p>}

      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-slate-200/70">
              <th className={th}>Service name / in our code</th>
              <th className={th}>Method</th>
              <th className={th}>URL</th>
              <th className={th}>Cache</th>
              <th className={th}>Status</th>
              <th className={`${th} text-right`}>Action</th>
            </tr>
          </thead>
          <tbody>
            {app.services.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-slate-400">
                  No service yet — add one, or load the standard five.
                </td>
              </tr>
            )}
            {app.services.map((s) => (
              <React.Fragment key={s.id}>
                <tr className="border-b border-slate-200/60" data-testid="dev-service-item">
                  <td className={td}>
                    <span className="font-semibold text-slate-900">{s.name}</span> <span className="text-slate-500">{s.label}</span>
                    <div className="font-mono text-[11px] text-pink-600">
                      callClientApi('{app.code}', '{s.name}')
                      <button type="button" onClick={() => copyText(`callClientApi('${app.code}', '${s.name}')`, onMsg)} className="ml-1 text-slate-500 hover:text-[color:var(--g-accent)]" aria-label="Copy call">
                        <Copy className="w-3 h-3 inline" />
                      </button>
                    </div>
                  </td>
                  <td className={td}>{methodChip(s.method)}</td>
                  <td className={`${td} break-all`}>
                    {app.base_url}
                    {s.path}
                  </td>
                  <td className={td}>{s.cache_seconds ? `${s.cache_seconds}s` : '-'}</td>
                  <td className={td}>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold text-white ${s.is_active ? 'bg-emerald-600' : 'bg-slate-400'}`}>{s.is_active ? 'Active' : 'Off'}</span>
                  </td>
                  <td className={`${td} text-right whitespace-nowrap`}>
                    <span className="inline-flex gap-1">
                      <button type="button" onClick={() => setCodeOf(codeOf === s.id ? null : s.id)} className={iconBtn} aria-label="Example code" title="Example code">
                        <Code2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setTestOf(s);
                          setResult(null);
                          setTestData(s.method === 'GET' ? '{\n  "status": "all"\n}' : '{\n}');
                        }}
                        className={iconBtn}
                        aria-label="Run test"
                        title="Run test"
                        data-testid="dev-service-test"
                      >
                        <Play className="w-3.5 h-3.5" />
                      </button>
                      <button type="button" onClick={() => setForm({ id: s.id, name: s.name, label: s.label, method: s.method, path: s.path, cache_seconds: String(s.cache_seconds), is_active: s.is_active })} className={iconBtn} aria-label="Edit" title="Edit">
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button type="button" onClick={() => void remove(s)} className={iconDanger} aria-label="Delete" title="Delete">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </span>
                  </td>
                </tr>
                {codeOf === s.id && (
                  <tr>
                    <td colSpan={6} className="px-3 py-2">
                      <div className="liquid-glass-inset rounded-xl p-3">
                        <div className="flex justify-between text-[11px] font-bold text-slate-700 mb-1">
                          Example code
                          <button type="button" onClick={() => copyText(exampleCode(app.code, s), onMsg)} className="text-sky-700 underline font-semibold">
                            Copy
                          </button>
                        </div>
                        <pre className="text-[11px] font-mono whitespace-pre-wrap text-slate-800">{exampleCode(app.code, s)}</pre>
                      </div>
                    </td>
                  </tr>
                )}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>

      {testOf && (
        <div className="liquid-glass-inset rounded-2xl p-3 mt-4 space-y-2" data-testid="dev-test-panel">
          <div className="text-xs font-semibold text-slate-700">
            Test: <span className="font-mono text-pink-600">
              {app.code}.{testOf.name} ({testOf.method} {testOf.path})
            </span>
          </div>
          <Field label={testOf.method === 'GET' || testOf.method === 'DELETE' ? 'Data (JSON) — sent as ?query' : 'Data (JSON) — sent as the body'}>
            <textarea value={testData} onChange={(e) => setTestData(e.target.value)} rows={5} className={`${inputCls} font-mono text-xs`} />
          </Field>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={test} className={btnMain}>
              {busy ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />} Run Test
            </button>
            <button type="button" onClick={() => setTestOf(null)} className={btn}>
              Close
            </button>
          </div>
          {result && (
            <div data-testid="dev-test-result">
              <div className={`text-xs font-semibold ${result.ok ? 'text-emerald-700' : 'text-rose-700'}`}>
                {result.status ? `HTTP ${result.status}` : 'No answer'} · {result.ms} ms{result.error ? ` · ${result.error}` : ''}
              </div>
              <pre className="mt-1 text-[11px] font-mono whitespace-pre-wrap break-all max-h-72 overflow-auto bg-white/70 rounded-lg p-2 text-slate-800">
                {typeof result.body === 'string' ? result.body : JSON.stringify(result.body, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </GlassModal>
  );
};

// =============================================================================
// The page
// =============================================================================
const TAB_KEY = 'dev_ops_tab';
export const DeveloperOptions: React.FC<{ token: string; user: User }> = ({ token, user }) => {
  const api = useHrApi(token);
  const isSuper = user.role === 'superadmin';
  const layers: string[] = (user as any).module_permission_layers?.developer_options || [];
  const canService = isSuper || layers.includes('api_service');
  const canClient = isSuper || layers.includes('api_client');
  const allowed: Tab[] = [...(canService ? (['service', 'logs'] as Tab[]) : []), ...(canClient ? (['client'] as Tab[]) : [])];
  const pick = (t: string | null): Tab => (allowed.includes(t as Tab) ? (t as Tab) : allowed[0]);
  const [tab, setTab] = useState<Tab>(() => {
    try {
      return pick(sessionStorage.getItem(TAB_KEY));
    } catch {
      return pick(null);
    }
  });
  const [msg, setMsg] = useState<Msg>(null);
  useEffect(() => {
    const on = (e: Event) => setTab(pick(String((e as CustomEvent).detail || '')));
    window.addEventListener('credence:dev-ops-tab', on);
    return () => window.removeEventListener('credence:dev-ops-tab', on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canService, canClient]);
  useEffect(() => {
    try {
      sessionStorage.setItem(TAB_KEY, tab);
    } catch {
      // storage unavailable
    }
    window.dispatchEvent(new CustomEvent('credence:dev-ops-tab-shown', { detail: tab }));
  }, [tab]);
  useEffect(() => {
    if (msg?.type !== 'success') return;
    const t = setTimeout(() => setMsg(null), 3000);
    return () => clearTimeout(t);
  }, [msg]);

  if (!allowed.length) {
    return (
      <div className="text-sm text-slate-500 p-6 text-center">
        Developer Options has two parts — API Service and API Client. Neither is ticked for your account; ask the Superadmin (Module Access → Developer Options).
      </div>
    );
  }
  const title = tab === 'client' ? 'API Client' : tab === 'logs' ? 'API Access Logs' : 'API Service';
  const sub =
    tab === 'client'
      ? 'Partner APIs this server calls — their keys, services and test runs.'
      : tab === 'logs'
        ? 'Every call partner apps made to our API, and every SSO sign-in attempt.'
        : 'Partner apps that call our API — their App IDs, secrets, limits and route permissions.';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold text-slate-900">{title}</h2>
          <p className="text-xs text-slate-500">{sub}</p>
        </div>
        <div className="flex gap-1 rounded-full bg-slate-100 p-1">
          {canService && (
            <button type="button" onClick={() => setTab('service')} className={`px-3 py-1.5 rounded-full text-xs font-semibold ${tab !== 'client' ? 'bg-white shadow text-[color:var(--g-accent)]' : 'text-slate-600'}`}>
              API Service
            </button>
          )}
          {canClient && (
            <button type="button" onClick={() => setTab('client')} className={`px-3 py-1.5 rounded-full text-xs font-semibold ${tab === 'client' ? 'bg-white shadow text-[color:var(--g-accent)]' : 'text-slate-600'}`}>
              API Client
            </button>
          )}
        </div>
      </div>
      <Notice msg={msg} onClose={() => setMsg(null)} />
      {tab === 'service' && canService && <ApiServiceView api={api} token={token} onMsg={setMsg} onLogs={() => setTab('logs')} />}
      {tab === 'logs' && canService && <AccessLogsView api={api} onMsg={setMsg} onBack={() => setTab('service')} />}
      {tab === 'client' && canClient && <ApiClientView api={api} onMsg={setMsg} />}
    </div>
  );
};

export default DeveloperOptions;
