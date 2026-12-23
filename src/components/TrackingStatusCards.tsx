/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Employee Tracking -> "Currently Under Tracking" / "Currently Not Tracked".
// Shown at the top of Admin Panel -> Employee Tracking and as a quick access
// card (web) / tile (app) on the user Dashboard, next to Book a Ride and My
// Asset. Each number opens its employees, grouped by
// Department, with a search box. GET /api/tracking/status needs the
// 'tracking' module, so without it this renders nothing (and the API refuses).

import { UserAvatar } from './UserAvatar';
import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { BarChart3, CheckCircle2, Navigation, Search, Send, X } from 'lucide-react';
import { retryImport } from '../lib/chunkReload';
// The report (with its Excel / PDF export) is fetched when opened.
const TrackingNoticeReport = lazy(retryImport(() => import('./TrackingNoticeReport').then((m) => ({ default: m.TrackingNoticeReport }))));
// A person's location on a map (Leaflet), fetched when someone is tapped.
const TrackingPersonMap = lazy(retryImport(() => import('./TrackingPersonMap').then((m) => ({ default: m.TrackingPersonMap }))));
import { apiUrl } from '../lib/api';
import type { TrackingVia } from '../types';
import { TrackingViaTags } from './TrackingViaTags';
import { readScreenCache, writeScreenCache } from '../lib/screenCache';

interface TrackingRow {
  employee_pk: number | null;
  employee_id: string;
  name: string;
  designation: string;
  department: string;
  user_id: number | null;
  // Why the viewer sees them (TrackingScope.ts); null = sees everyone.
  seen_via?: TrackingVia[] | null;
  tracking_enabled: boolean;
  tracked: boolean;
  last_ping: string | null;
  minutes_ago: number | null;
  standing_still?: boolean;
  // Outside their Tracking Schedule right now (not counted as Not Tracked).
  off_schedule?: boolean;
  reason: string | null;
  // The phone's Android app (reported when it opens): 'old' = too old to stop
  // at the end of the Tracking Schedule; 'update' = a newer one is out.
  app_version?: string | null;
  app_status?: 'old' | 'update' | 'ok' | null;
}
// Dashboard card background: a faint street map (blocks, a park, a river)
// with people on it — green pins for those sending their location, with the
// dashed trail each came along, the newest one pulsing; a grey pin for one
// who isn't. It sits in the bottom-right corner and fades out to the left so
// the text stays clear. Colours from .ride-map / .trk-map in index.css
// (light and dark). Decorative only.
const TrkPin: React.FC<{ x: number; y: number; s?: number; on?: boolean }> = ({ x, y, s = 1, on = true }) => (
  <g transform={`translate(${x},${y}) scale(${s})`}>
    <ellipse cx="0" cy="2" rx="9" ry="3" fill="var(--trk-shadow)" />
    <path d="M0 0 C-8 -8 -13 -14 -13 -22 A13 13 0 0 1 13 -22 C13 -14 8 -8 0 0 Z" fill={on ? 'url(#trk-pin-on)' : 'var(--trk-off)'} stroke="#fff" strokeWidth="2" />
    <circle cy="-22" r="5" fill="#fff" />
  </g>
);
const TrackingMapBg: React.FC = () => (
  <svg
    className="ride-map trk-map absolute inset-0 w-full h-full pointer-events-none"
    viewBox="0 0 420 262"
    preserveAspectRatio="xMaxYMax slice"
    aria-hidden="true"
    style={{ WebkitMaskImage: 'linear-gradient(90deg, transparent 22%, #000 72%)', maskImage: 'linear-gradient(90deg, transparent 22%, #000 72%)' }}
  >
    <defs>
      <linearGradient id="trk-pin-on" x1="0" y1="-36" x2="0" y2="0" gradientUnits="userSpaceOnUse">
        <stop offset="0" stopColor="var(--trk-on-hi)" />
        <stop offset="1" stopColor="var(--trk-on)" />
      </linearGradient>
      <linearGradient id="trk-trail-a" x1="230" y1="200" x2="384" y2="234" gradientUnits="userSpaceOnUse">
        <stop offset="0" stopColor="var(--trk-on)" stopOpacity="0" />
        <stop offset="1" stopColor="var(--trk-on)" stopOpacity=".9" />
      </linearGradient>
      <linearGradient id="trk-trail-b" x1="440" y1="10" x2="398" y2="94" gradientUnits="userSpaceOnUse">
        <stop offset="0" stopColor="var(--trk-on)" stopOpacity="0" />
        <stop offset="1" stopColor="var(--trk-on)" stopOpacity=".85" />
      </linearGradient>
    </defs>
    <rect width="420" height="262" fill="var(--rm-land)" />
    {/* River across the bottom */}
    <path d="M120 238 C 200 214, 250 252, 320 236 S 400 210, 440 222 L440 270 L120 270 Z" fill="var(--rm-water)" />
    {/* Blocks and a park */}
    <g fill="var(--rm-block)">
      <rect x="176" y="10" width="68" height="46" rx="7" />
      <rect x="262" y="10" width="68" height="46" rx="7" />
      <rect x="348" y="10" width="74" height="46" rx="7" />
      <rect x="176" y="84" width="68" height="62" rx="7" />
      <rect x="348" y="84" width="74" height="62" rx="7" />
      <rect x="176" y="174" width="68" height="44" rx="7" />
      <rect x="348" y="174" width="74" height="40" rx="7" />
    </g>
    <rect x="262" y="84" width="68" height="62" rx="9" fill="var(--rm-park)" />
    <g fill="var(--trk-tree)">
      <circle cx="280" cy="102" r="6" />
      <circle cx="296" cy="124" r="7" />
      <circle cx="314" cy="100" r="5" />
    </g>
    {/* Roads */}
    <g stroke="var(--rm-road)" strokeWidth="10" fill="none" strokeLinecap="round">
      <path d="M140 70 H440" />
      <path d="M140 160 H440" />
      <path d="M253 -10 V232" />
      <path d="M339 -10 V226" />
      <path d="M150 262 C 180 220, 214 190, 253 160" strokeWidth="8" />
    </g>
    <g stroke="var(--trk-lane)" strokeWidth="1.2" strokeDasharray="6 7" fill="none">
      <path d="M140 70 H440" />
      <path d="M140 160 H440" />
    </g>
    {/* Trails to where each person is now */}
    <path d="M230 200 C 270 196, 300 214, 330 226 S 368 232, 384 234" stroke="url(#trk-trail-a)" strokeWidth="3.5" fill="none" strokeDasharray="7 6" strokeLinecap="round" />
    <path d="M440 10 C 424 34, 410 58, 398 94" stroke="url(#trk-trail-b)" strokeWidth="3.5" fill="none" strokeDasharray="7 6" strokeLinecap="round" />
    {/* Newest location: a soft pulse under the pin */}
    <circle cx="384" cy="236" r="10" fill="var(--trk-fill)" />
    <circle className="trk-pulse" cx="384" cy="236" r="10" fill="none" stroke="var(--trk-on)" strokeWidth="2" />
    <TrkPin x={384} y={234} />
    <TrkPin x={398} y={94} s={0.82} />
    <g opacity=".85">
      <TrkPin x={306} y={250} s={0.78} on={false} />
    </g>
  </svg>
);

export interface TrackingStatus {
  live_minutes: number;
  tracked: number;
  not_tracked: number;
  // Outside their Tracking Schedule right now.
  off_schedule?: number;
  // Phones whose app is too old to stop at the end of the Tracking Schedule.
  old_app?: number;
  // Accounts with the Notices module may send a notice from the Not Tracked list.
  can_send_notice?: boolean;
  // Location updates per minute over the last 30 minutes, oldest first.
  updates_per_minute?: number[];
  employees: TrackingRow[];
}

const REFRESH_MS = 60_000;

const DEFAULT_NOTICE_TITLE = 'Please turn on location tracking';
const DEFAULT_NOTICE_MESSAGE =
  "Your phone hasn't sent its location to CredenceHR recently.\n\nPlease open the CredenceHR app, allow location \"All the time\", and keep tracking on during working hours.";

// The counts, refreshed every minute: undefined while the first load is on
// its way, null without the tracking module (the API refuses).
// `cache`: start from this device's last counts (screenCache.ts) — only the
// numbers are kept on the device, never the list of people; that comes with
// the fresh load a moment later.
export function useTrackingStatus(token: string, enabled = true, cache = false): TrackingStatus | null | undefined {
  const [data, setData] = useState<TrackingStatus | null | undefined>(() =>
    !enabled ? null : (cache && readScreenCache<TrackingStatus>('tracking-counts')) || undefined
  );
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = () =>
      fetch(apiUrl('/api/tracking/status'), { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!alive) return;
          setData(d);
          if (cache) writeScreenCache('tracking-counts', d ? { live_minutes: d.live_minutes, tracked: d.tracked, not_tracked: d.not_tracked, employees: [] } : null);
        })
        .catch(() => {});
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [token, enabled, cache]);
  return data;
}

function ago(min: number | null): string {
  if (min == null) return '';
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ${min % 60}m ago`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

function initials(name: string): string {
  return name.split(' ').filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('') || '?';
}

interface Props {
  token: string;
  // 'panel': two big tiles (Admin Panel -> Employee Tracking).
  // 'card': the web Dashboard's quick access card (like My Asset).
  // 'chooser': no tile of its own — the app Dashboard's quick access tile
  // (UserPanel.tsx) opens it via chooserOpen; it shows both numbers.
  // 'lists': no tile at all — Employee Tracking's own cards open the who-list
  // (and its Send Notice step) through openRequest / reportRequest.
  variant?: 'panel' | 'card' | 'chooser' | 'lists';
  className?: string;
  // Counts loaded by the caller (useTrackingStatus) — set `external` and this
  // component skips its own fetch. undefined = still loading.
  external?: boolean;
  status?: TrackingStatus | null;
  chooserOpen?: boolean;
  onChooserClose?: () => void;
  // Open a list from outside; `at` changes on every request, `query` pre-fills
  // the search (e.g. a Department name).
  openRequest?: { which: 'tracked' | 'not_tracked'; query?: string; at: number } | null;
  /** Inside Employee Tracking: "Full path" from a person's map selects them there. */
  onFullPath?: (u: { id: number; name: string }) => void;
  reportRequest?: number;
}

// Admin Panel -> Employee Tracking (the live map).
const openTrackingMap = () => window.dispatchEvent(new CustomEvent('credence:open-admin-module', { detail: 'tracking' }));

export const TrackingStatusCards = React.memo(function TrackingStatusCards({ token, variant = 'panel', className = '', external = false, status, chooserOpen = false, onChooserClose, openRequest, reportRequest, onFullPath }: Props) {
  // Tap a person in the list: their location on a map (TrackingPersonMap).
  const [person, setPerson] = useState<{ userId: number; name: string; detail?: string } | null>(null);
  const own = useTrackingStatus(token, !external);
  const data = external ? status : own;
  const chooser = chooserOpen;
  const setChooser = (v: boolean) => {
    if (!v) onChooserClose?.();
  };
  const [open, setOpen] = useState<'tracked' | 'not_tracked' | null>(null);
  const [query, setQuery] = useState('');
  // Not Tracked -> Send Notice: picked accounts (user ids), then a compose step.
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [composing, setComposing] = useState(false);
  const [noticeTitle, setNoticeTitle] = useState(DEFAULT_NOTICE_TITLE);
  const [noticeMessage, setNoticeMessage] = useState(DEFAULT_NOTICE_MESSAGE);
  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const canSend = !!data?.can_send_notice && open === 'not_tracked';
  const togglePick = (ids: number[], on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
      return next;
    });
  const sendNotice = async () => {
    setSending(true);
    setSendResult(null);
    try {
      const res = await fetch(apiUrl('/api/tracking/notices'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ title: noticeTitle, message: noticeMessage, user_ids: Array.from(picked) })
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Could not send the notice.');
      setSendResult({ ok: true, text: `Notice sent to ${body.sent_to} employee${body.sent_to === 1 ? '' : 's'}. It's saved in Admin Panel → Notices.` });
      setPicked(new Set());
      setComposing(false);
    } catch (err: any) {
      setSendResult({ ok: false, text: err.message });
    } finally {
      setSending(false);
    }
  };

  useEffect(() => {
    if (!openRequest) return;
    setPicked(new Set());
    setComposing(false);
    setSendResult(null);
    setQuery(openRequest.query || '');
    setOpen(openRequest.which);
  }, [openRequest?.at]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (reportRequest) setReportOpen(true);
  }, [reportRequest]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const groups = useMemo(() => {
    if (!data || !open) return [];
    const q = query.trim().toLowerCase();
    const rows = data.employees
      .filter((r) => (open === 'tracked' ? r.tracked : !r.tracked && !r.off_schedule))
      .filter((r) => !q || [r.name, r.employee_id, r.designation, r.department, r.reason || ''].some((v) => v.toLowerCase().includes(q)));
    const map = new Map<string, TrackingRow[]>();
    for (const r of rows) {
      const list = map.get(r.department) || [];
      list.push(r);
      map.set(r.department, list);
    }
    return Array.from(map.entries())
      .map(([department, list]) => ({ department, list: list.sort((a, b) => a.name.localeCompare(b.name)) }))
      .sort((a, b) => (a.department === 'Unassigned' ? 1 : b.department === 'Unassigned' ? -1 : a.department.localeCompare(b.department)));
  }, [data, open, query]);

  // First load: a placeholder of the same size, so the card doesn't pop in.
  if (data === undefined && variant === 'card') {
    return (
      <div className={`bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden animate-pulse ${className}`} aria-label="Loading Employee Tracking">
        <div className="px-5 pt-5 pb-4 sm:px-6 border-b border-slate-200 flex items-start justify-between gap-3">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 rounded bg-slate-200" />
              <div className="h-4 w-36 rounded bg-slate-200/80" />
            </div>
            <div className="h-3 w-44 rounded bg-slate-100" />
          </div>
          <div className="h-3 w-16 rounded bg-slate-100" />
        </div>
        <div className="p-5 sm:px-6 space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <div className="h-[62px] rounded-xl border border-slate-200 bg-slate-50" />
            <div className="h-[62px] rounded-xl border border-slate-200 bg-slate-50" />
          </div>
          <div className="h-3 w-3/4 rounded bg-slate-100" />
        </div>
      </div>
    );
  }
  if (data === undefined && variant === 'panel') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 animate-pulse">
        <div className="h-[50px] rounded-xl border border-emerald-100 bg-emerald-50/60" />
        <div className="h-[50px] rounded-xl border border-slate-200 bg-slate-50" />
      </div>
    );
  }
  if (!data) return null;

  const openList = (which: 'tracked' | 'not_tracked') => {
    setChooser(false);
    setQuery('');
    setPicked(new Set());
    setComposing(false);
    setSendResult(null);
    setOpen(which);
  };
  const shown = groups.reduce((n, g) => n + g.list.length, 0);
  const total = open === 'tracked' ? data.tracked : data.not_tracked;

  return (
    <>
      {variant === 'panel' ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {(
            [
              ['tracked', 'Currently Under Tracking', data.tracked, `Sent a location in the last ${data.live_minutes} min`, 'bg-emerald-50 border-emerald-200 text-emerald-700', 'bg-emerald-500'],
              [
                'not_tracked',
                'Currently Not Tracked',
                data.not_tracked,
                `Tracking off, Location off, or app not running${data.off_schedule ? ` · ${data.off_schedule} off schedule (not counted)` : ''}`,
                'bg-slate-50 border-slate-200 text-slate-700',
                'bg-slate-400'
              ]
            ] as const
          ).map(([key, label, count, hint, cls, dot]) => (
            <button
              key={key}
              type="button"
              onClick={() => openList(key)}
              title={`${hint} · tap to see who`}
              className={`text-left rounded-xl border px-3 py-2 hover:shadow-sm transition-shadow flex items-center gap-3 ${cls}`}
            >
              <div className="text-2xl font-bold text-slate-900 leading-none min-w-[2ch]">{count}</div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${dot}`} /> {label}
                </div>
                <div className="text-[10px] text-slate-500 truncate">{hint} · tap to see who</div>
              </div>
            </button>
          ))}
          <div className="sm:col-span-2 flex justify-end -mt-0.5">
            <button type="button" onClick={() => setReportOpen(true)} className="flex items-center gap-1 text-[11px] font-semibold text-blue-600 hover:underline">
              <BarChart3 className="w-3.5 h-3.5" /> Not Tracked Notice Report
            </button>
          </div>
        </div>
      ) : variant === 'card' ? (
        <div className={`relative bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden flex flex-col ${className}`}>
          <TrackingMapBg />
          <div className="relative px-5 pt-5 pb-4 sm:px-6 flex items-start justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Navigation className="w-4 h-4 text-blue-600" /> Employee Tracking
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">Who is sending their location right now</p>
            </div>
            <button type="button" onClick={openTrackingMap} className="text-xs font-medium text-blue-600 hover:underline shrink-0">
              Open map
            </button>
          </div>
          <div className="relative p-5 pt-1 sm:px-6 flex-1">
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => openList('tracked')} className="rounded-xl bg-white/80 backdrop-blur-sm border border-slate-200 px-2 py-2.5 text-center hover:bg-white transition-colors">
                <div className="text-lg font-bold text-emerald-600">{data.tracked}</div>
                <div className="text-[11px] text-slate-500 leading-tight">Currently Under Tracking</div>
              </button>
              <button type="button" onClick={() => openList('not_tracked')} className="rounded-xl bg-white/80 backdrop-blur-sm border border-slate-200 px-2 py-2.5 text-center hover:bg-white transition-colors">
                <div className="text-lg font-bold text-slate-900">{data.not_tracked}</div>
                <div className="text-[11px] text-slate-500 leading-tight">Currently Not Tracked</div>
              </button>
            </div>
            <p className="text-[11px] text-slate-400 mt-3">Under tracking = a location in the last {data.live_minutes} min. Tap a number to see who, by Department.</p>
          </div>
        </div>
      ) : null}

      {/* Portalled to <body>: the Dashboard's glass tiles use backdrop-blur,
          which would otherwise trap these fixed overlays inside the tile. */}
      {chooser && createPortal(
        <div className="fixed inset-0 z-[1050] flex items-end sm:items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4" onClick={() => setChooser(false)}>
          <div role="dialog" aria-label="Employee Tracking" className="bg-white rounded-2xl shadow-xl border border-slate-200 w-full max-w-sm p-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Navigation className="w-4 h-4 text-emerald-600" /> Employee Tracking
              </h3>
              <button type="button" onClick={() => setChooser(false)} className="w-7 h-7 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100" aria-label="Close">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => openList('tracked')} className="rounded-xl bg-emerald-50 border border-emerald-100 px-3 py-3 text-left">
                <div className="text-2xl font-bold text-emerald-700">{data.tracked}</div>
                <div className="text-[11px] font-semibold text-emerald-700">Currently Under Tracking</div>
              </button>
              <button type="button" onClick={() => openList('not_tracked')} className="rounded-xl bg-slate-50 border border-slate-100 px-3 py-3 text-left">
                <div className="text-2xl font-bold text-slate-700">{data.not_tracked}</div>
                <div className="text-[11px] font-semibold text-slate-600">Currently Not Tracked</div>
              </button>
            </div>
            <p className="text-[11px] text-slate-400 mt-3">Under tracking = a location in the last {data.live_minutes} min. Tap a number to see who, by Department.</p>
          </div>
        </div>,
        document.body
      )}

      {/* z-[1050]: above the Leaflet map on Employee Tracking (its panes and
          controls go up to 1000), below the Notice Report it opens (1100). */}
      {open && createPortal(
        <div className="liquid-glass-backdrop fixed inset-0 z-[1050] flex items-center justify-center p-4" onClick={() => setOpen(null)}>
          <div
            role="dialog"
            aria-label={open === 'tracked' ? 'Currently Under Tracking' : 'Currently Not Tracked'}
            className="liquid-glass liquid-glass-in rounded-[32px] w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-100 shrink-0">
              <div>
                <h3 className="text-sm font-bold text-slate-900">{open === 'tracked' ? 'Currently Under Tracking' : 'Currently Not Tracked'}</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  {total} employee{total === 1 ? '' : 's'} · by Department
                </p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {open === 'not_tracked' && (
                  <button
                    type="button"
                    onClick={() => setReportOpen(true)}
                    className="flex items-center gap-1 text-[11px] font-semibold text-blue-600 hover:bg-blue-50 rounded-full px-2.5 py-1"
                  >
                    <BarChart3 className="w-3.5 h-3.5" /> Notice Report
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setOpen(null)}
                  className="w-7 h-7 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                  aria-label="Close"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            {sendResult && (
              <div className={`mx-5 mt-3 flex items-start gap-2 text-xs rounded-lg px-3 py-2 ${sendResult.ok ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-rose-50 text-rose-700 border border-rose-200'}`}>
                {sendResult.ok && <CheckCircle2 className="w-4 h-4 shrink-0" />}
                <span>{sendResult.text}</span>
              </div>
            )}
            {composing ? (
              <div className="px-5 py-4 space-y-3 overflow-y-auto">
                <p className="text-xs text-slate-500">
                  To {picked.size} employee{picked.size === 1 ? '' : 's'}. They see it as a popup in the app, and it's kept in Admin Panel → Notices.
                </p>
                <label className="block">
                  <span className="text-[11px] font-semibold text-slate-600">Title</span>
                  <input
                    value={noticeTitle}
                    onChange={(e) => setNoticeTitle(e.target.value)}
                    maxLength={200}
                    className="mt-1 w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] font-semibold text-slate-600">Message</span>
                  <textarea
                    value={noticeMessage}
                    onChange={(e) => setNoticeMessage(e.target.value)}
                    rows={6}
                    className="mt-1 w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </label>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setComposing(false)} className="px-3 py-2 text-xs font-semibold rounded-lg text-slate-600 hover:bg-slate-100">
                    Back
                  </button>
                  <button
                    type="button"
                    onClick={sendNotice}
                    disabled={sending || !noticeTitle.trim() || !noticeMessage.trim()}
                    className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    <Send className="w-3.5 h-3.5" /> {sending ? 'Sending…' : 'Send Notice'}
                  </button>
                </div>
              </div>
            ) : (
            <>
            <div className="px-5 pt-3 shrink-0">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search name, ID, department…"
                  className="w-full pl-8 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-full focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>
            <div className="overflow-y-auto px-5 py-4 space-y-4">
              {shown === 0 && <p className="text-xs text-slate-400 text-center py-6">{total === 0 ? 'Nobody here right now.' : 'No matching employees.'}</p>}
              {groups.map((g) => (
                <div key={g.department}>
                  <div className="flex items-center justify-between mb-1.5">
                    {canSend ? (
                      (() => {
                        const ids = g.list.filter((r) => r.user_id).map((r) => Number(r.user_id));
                        const all = ids.length > 0 && ids.every((id) => picked.has(id));
                        return (
                          <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                            <input
                              type="checkbox"
                              disabled={ids.length === 0}
                              checked={all}
                              onChange={(e) => togglePick(ids, e.target.checked)}
                              className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600"
                              aria-label={`Select all in ${g.department}`}
                            />
                            {g.department}
                          </label>
                        );
                      })()
                    ) : (
                      <span className="text-xs font-semibold text-slate-700">{g.department}</span>
                    )}
                    <span className="inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1.5 rounded-full bg-blue-600 text-white text-[11px] font-bold">{g.list.length}</span>
                  </div>
                  <div className="space-y-1">
                    {g.list.map((r) => (
                      <div
                        key={r.employee_pk ?? `u${r.user_id}`}
                        className={`flex items-center gap-2 text-xs px-2.5 py-2 bg-slate-50 border border-slate-100 rounded-lg ${r.user_id && r.last_ping ? 'cursor-pointer hover:bg-emerald-50/60 hover:border-emerald-100' : ''}`}
                        role={r.user_id && r.last_ping ? 'button' : undefined}
                        tabIndex={r.user_id && r.last_ping ? 0 : undefined}
                        title={r.user_id && r.last_ping ? `Show ${r.name}'s location on the map` : undefined}
                        onClick={() => r.user_id && r.last_ping && setPerson({ userId: Number(r.user_id), name: r.name, detail: [r.employee_id, r.designation, r.department].filter(Boolean).join(' · ') })}
                        onKeyDown={(e) => {
                          if ((e.key === 'Enter' || e.key === ' ') && r.user_id && r.last_ping) {
                            e.preventDefault();
                            setPerson({ userId: Number(r.user_id), name: r.name, detail: [r.employee_id, r.designation, r.department].filter(Boolean).join(' · ') });
                          }
                        }}
                      >
                        {canSend && (
                          <input
                            type="checkbox"
                            disabled={!r.user_id}
                            checked={!!r.user_id && picked.has(Number(r.user_id))}
                            onChange={(e) => r.user_id && togglePick([Number(r.user_id)], e.target.checked)}
                            onClick={(e) => e.stopPropagation()}
                            title={r.user_id ? 'Select for notice' : 'No login account — a notice cannot reach them'}
                            className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 shrink-0 disabled:opacity-30"
                            aria-label={`Select ${r.name}`}
                          />
                        )}
                        <UserAvatar userId={r.user_id ? Number(r.user_id) : null} name={r.name} className="w-6 h-6 text-[9px]" color={r.tracked ? '#10b981' : '#94a3b8'} />
                        <span className="min-w-0 flex-1">
                          <span className="block text-slate-800 font-semibold truncate">{r.name}</span>
                          <span className="block text-[10px] text-slate-400 truncate">{[r.employee_id, r.designation].filter(Boolean).join(' · ') || '—'}</span>
                          <TrackingViaTags via={r.seen_via} />
                          {r.app_status === 'old' && (
                            <span className="inline-block mt-0.5 px-1.5 py-px rounded-full bg-rose-50 text-rose-700 text-[9px] font-bold" title={`App ${r.app_version || ''} — too old to stop tracking at the end of the Tracking Schedule. Ask them to install the latest app.`}>
                              Old app — update needed
                            </span>
                          )}
                          {r.app_status === 'update' && (
                            <span className="inline-block mt-0.5 px-1.5 py-px rounded-full bg-amber-50 text-amber-700 text-[9px] font-bold" title={`App ${r.app_version || ''} — a newer app is out.`}>
                              App update available
                            </span>
                          )}
                        </span>
                        <span className={`text-[10px] font-semibold text-right shrink-0 ${r.tracked ? 'text-emerald-600' : 'text-slate-500'}`}>
                          {r.tracked ? (r.standing_still ? 'Phone on, standing still' : ago(r.minutes_ago)) : r.reason}
                          {(!r.tracked || r.standing_still) && r.minutes_ago != null && <span className="block font-normal text-slate-400">last location {ago(r.minutes_ago)}</span>}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            {canSend && (
              <div className="px-5 py-3 border-t border-slate-100 flex items-center justify-between gap-3 shrink-0">
                <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                  {(() => {
                    const ids = groups.flatMap((g) => g.list).filter((r) => r.user_id).map((r) => Number(r.user_id));
                    const all = ids.length > 0 && ids.every((id) => picked.has(id));
                    return (
                      <input
                        type="checkbox"
                        disabled={ids.length === 0}
                        checked={all}
                        onChange={(e) => togglePick(ids, e.target.checked)}
                        className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600"
                        aria-label="Select all shown"
                      />
                    );
                  })()}
                  Select all shown
                </label>
                <button
                  type="button"
                  disabled={picked.size === 0}
                  onClick={() => {
                    setSendResult(null);
                    setComposing(true);
                  }}
                  className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40"
                >
                  <Send className="w-3.5 h-3.5" /> Send Notice{picked.size ? ` (${picked.size})` : ''}
                </button>
              </div>
            )}
            </>
            )}
          </div>
        </div>,
        document.body
      )}
      {reportOpen && (
        <Suspense fallback={null}>
          <TrackingNoticeReport token={token} onClose={() => setReportOpen(false)} />
        </Suspense>
      )}
      {person && (
        <Suspense fallback={null}>
          <TrackingPersonMap
            token={token}
            person={person}
            onClose={() => setPerson(null)}
            onFullPath={
              onFullPath
                ? () => {
                    setOpen(null);
                    onFullPath({ id: person.userId, name: person.name });
                  }
                : undefined
            }
          />
        </Suspense>
      )}
    </>
  );
});
