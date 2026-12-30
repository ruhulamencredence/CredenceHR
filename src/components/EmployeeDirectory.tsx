/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useElementHeight } from '../lib/useElementHeight';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { onDirectorySearch, takeDirectorySearch } from '../lib/directorySearch';
import { createPortal } from 'react-dom';
import { Capacitor } from '@capacitor/core';
import {
  Contact, Search, X, Users2, Building2, LayoutGrid, List,
  Mail, Phone, PhoneCall, Briefcase, MapPin, ChevronLeft, ChevronRight, ChevronDown,
  Copy, MessageCircle, Smartphone, UserRound
} from 'lucide-react';
import { User, Department, EmployeeDirectoryEntry, chatAllowed } from '../types';
import { phonesOf, formatPhone, telHref } from '../lib/phoneNumbers';
import { apiUrl } from '../lib/api';
import { Spinner } from './Spinner';
import { fetchPhoto } from './UserAvatar';
import { ModulePath } from './ModulePath';
import { ExtensionListPopup } from './ExtensionListPopup';
import { usePhoneHeaderTitle } from '../lib/headerPageTitle';
import { registerHeaderSearch, unregisterHeaderSearch, setHeaderSearchBarHidden } from '../lib/headerSearch';

interface EmployeeDirectoryProps {
  token: string;
  user: User;
  onBack: () => void;
  // UserPanel.tsx keeps this component permanently mounted (just toggling a
  // CSS `hidden` class) so its scroll position/filters survive switching
  // away and back — so a mount-only header-search registration would stay
  // docked into Navbar's mobile header forever, including on the dashboard
  // tile menu. This tells us whether we're actually the visible section, so
  // we only dock/undock the header search while that's true.
  isActive: boolean;
}

const PAGE_SIZE_OPTIONS = [12, 24] as const;

// Deterministic soft background color for an initials avatar, picked off the
// employee's name so the same person always lands on the same color instead
// of a random one flickering on every re-render.
const AVATAR_PALETTE = [
  'bg-blue-100 text-blue-700',
  'bg-violet-100 text-violet-700',
  'bg-emerald-100 text-emerald-700',
  'bg-amber-100 text-amber-700',
  'bg-rose-100 text-rose-700',
  'bg-cyan-100 text-cyan-700'
];

// Soft pastel gradient tints for the "liquid glass" mobile card background —
// same hash as the avatar color so a given employee's card and avatar tint
// stay visually paired instead of clashing.
const CARD_TINT_PALETTE = [
  'from-blue-100/70 via-white/50 to-indigo-50/40',
  'from-violet-100/70 via-white/50 to-fuchsia-50/40',
  'from-emerald-100/70 via-white/50 to-teal-50/40',
  'from-amber-100/70 via-white/50 to-orange-50/40',
  'from-rose-100/70 via-white/50 to-pink-50/40',
  'from-cyan-100/70 via-white/50 to-sky-50/40'
];

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function avatarColorClass(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

function cardTintClass(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return CARD_TINT_PALETTE[hash % CARD_TINT_PALETTE.length];
}

// Office location line for a directory row — Branch is the closest thing
// all_employees has to a physical "sitting place" (Status tab); Division/
// Unit are appended when on file, since a department alone doesn't say
// where someone actually sits.
// The first office number (the cell can hold several). Only the office
// Contact No. is listed here; the personal mobile stays in Admin Panel -> Employees.
const firstPhoneOf = (emp: EmployeeDirectoryEntry) => phonesOf(null, emp.phone)[0]?.number || '';

function officeLocationOf(emp: EmployeeDirectoryEntry): string | null {
  const parts = [emp.branch, emp.division, emp.unit].filter((p) => p && p.trim());
  return parts.length ? parts.join(' · ') : null;
}

const Avatar: React.FC<{ name: string; sizeClass?: string; glass?: boolean }> = ({ name, sizeClass = 'w-12 h-12 text-sm', glass = false }) => (
  <div
    className={`${sizeClass} rounded-full flex items-center justify-center font-bold shrink-0 ${avatarColorClass(name)} ${
      glass ? 'ring-2 ring-white/80 shadow-sm' : ''
    }`}
  >
    {initialsOf(name)}
  </div>
);

// In-memory cache so the same employee's photo (once fetched as a blob
// object URL) isn't re-requested every time their card re-renders or the
// user pages back to a row they've already seen this session. Keyed by
// user_id — entries without a linked user_id never had a login account to
// upload a photo against, so they always fall back to initials.
const photoUrlCache = new Map<number, string | null>();

// Employee Directory's photo shows the account's uploaded profile photo
// (Self Service -> Personal Data, same source as the Navbar/GlobalSidebar
// avatar) via GET /api/profile/photo/:userId, falling back to the initials
// Avatar while loading, when the employee has no linked user_id, or when
// they simply haven't uploaded a photo (204).
const EmployeePhoto: React.FC<{
  userId: number | null;
  token: string;
  name: string;
  sizeClass?: string;
  glass?: boolean;
}> = ({ userId, token, name, sizeClass, glass }) => {
  const [url, setUrl] = useState<string | null>(userId ? photoUrlCache.get(userId) ?? null : null);

  useEffect(() => {
    if (!userId || photoUrlCache.has(userId)) return;
    let cancelled = false;
    fetchPhoto(userId, token).then((objectUrl) => {
      photoUrlCache.set(userId, objectUrl);
      if (!cancelled) setUrl(objectUrl);
    });
    return () => {
      cancelled = true;
    };
  }, [userId, token]);

  if (url) {
    return (
      <img
        src={url}
        alt={name}
        className={`${sizeClass} rounded-full object-cover shrink-0 ${glass ? 'ring-2 ring-white/80 shadow-sm' : ''}`}
      />
    );
  }
  return <Avatar name={name} sizeClass={sizeClass} glass={glass} />;
};

const StatusBadge: React.FC<{ isActive: boolean }> = ({ isActive }) => (
  <span
    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
      isActive ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-slate-100 text-slate-500 border border-slate-200'
    }`}
  >
    {isActive ? 'Active' : 'Inactive'}
  </span>
);

// The person's card (Directory -> tap a person): liquid-glass, a sheet from
// the bottom on a phone and a two-column card on a computer. Each phone
// number on its own line (several typed into one cell are split apart — see
// lib/phoneNumbers.ts) with Call and Copy; Chat opens a direct conversation
// when both accounts have Chat.
const EmployeeContactCard: React.FC<{
  emp: EmployeeDirectoryEntry;
  token: string;
  canChat: boolean;
  showCompany: boolean;
  onClose: () => void;
}> = ({ emp, token, canChat, showCompany, onClose }) => {
  const phones = phonesOf(null, emp.phone);
  const office = officeLocationOf(emp);
  const [note, setNote] = useState<string | null>(null);
  const [chatBusy, setChatBusy] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), 1800);
    return () => clearTimeout(t);
  }, [note]);

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } catch {
        // nothing more to try
      }
      ta.remove();
    }
    setNote(`${what} copied`);
  };
  const openChat = async () => {
    if (!emp.user_id) return;
    setChatBusy(true);
    try {
      const res = await fetch(apiUrl('/api/chat/rooms'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ type: 'direct', title: '', memberIds: [emp.user_id] })
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.id) throw new Error(d.error || 'Could not open the chat.');
      onClose();
      // App.tsx opens Chat straight to that conversation.
      window.dispatchEvent(new CustomEvent('credence:open-chat-room', { detail: { roomId: Number(d.id) } }));
    } catch (e: any) {
      setNote(e.message);
    } finally {
      setChatBusy(false);
    }
  };

  const first = phones[0];
  const actionCount = (first ? 1 : 0) + (emp.email ? 1 : 0) + (canChat ? 1 : 0);
  const tileCls = 'rounded-2xl sm:rounded-full py-2.5 sm:py-2 flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 text-xs font-semibold';
  const lbl = 'text-[10px] font-semibold uppercase tracking-wider text-slate-500';
  const row = 'flex items-center gap-3 px-3.5 py-2.5 min-w-0';
  const iconBtn = 'w-8 h-8 shrink-0 rounded-full flex items-center justify-center transition-colors';

  // On document.body, so the phone's bottom bar and floating buttons stay
  // behind it (the page itself is its own stacking context).
  return createPortal(
    <div className="fixed inset-0 z-[90] liquid-glass-backdrop flex items-end sm:items-center justify-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={emp.name}
        onClick={(e) => e.stopPropagation()}
        className="liquid-glass liquid-glass-in w-full sm:max-w-[720px] rounded-t-[32px] sm:rounded-[32px] max-h-[92vh] overflow-y-auto overscroll-contain"
        style={{ paddingBottom: 'calc(var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + 1.25rem)' }}
      >
        <div className="sm:hidden mx-auto mt-2 w-10 h-1.5 rounded-full bg-slate-400/50" />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="liquid-glass-chip absolute top-3 right-3 sm:top-4 sm:right-4 z-10 w-9 h-9 rounded-full flex items-center justify-center text-slate-600"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="px-5 pt-3 sm:p-6 sm:flex sm:gap-6">
          {/* Who */}
          <div className="sm:w-56 shrink-0 flex flex-col items-center text-center">
            <div className="relative">
              <EmployeePhoto userId={emp.user_id} token={token} name={emp.name} sizeClass="w-24 h-24 sm:w-28 sm:h-28 text-3xl ring-4 ring-white/80 shadow-lg" />
              <span
                className={`absolute bottom-1 right-1 w-5 h-5 rounded-full ring-4 ring-white ${emp.is_active ? 'bg-emerald-500' : 'bg-slate-400'}`}
                title={emp.is_active ? 'Active' : 'Inactive'}
              />
            </div>
            <h2 className="mt-3 text-xl font-bold text-slate-900 leading-tight break-words">{emp.name}</h2>
            {emp.designation && <p className="text-sm text-slate-600 leading-snug break-words">{emp.designation}</p>}
            <div className="mt-2 flex flex-wrap justify-center gap-1.5">
              {emp.employee_id && (
                <button
                  type="button"
                  onClick={() => void copy(emp.employee_id!, 'ID')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-white/70 border border-white text-slate-700 hover:bg-white"
                  title="Copy ID"
                >
                  ID {emp.employee_id} <Copy className="w-3 h-3 text-slate-400" />
                </button>
              )}
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                  emp.is_active ? 'bg-emerald-50 border-emerald-100 text-emerald-700' : 'bg-slate-50 border-slate-200 text-slate-500'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${emp.is_active ? 'bg-emerald-500' : 'bg-slate-400'}`} /> {emp.is_active ? 'Active' : 'Inactive'}
              </span>
              {showCompany && emp.company_name && (
                <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-white/70 border border-white text-slate-600">{emp.company_name}</span>
              )}
            </div>

            {actionCount > 0 && (
              <div className={`mt-4 w-full grid gap-2 ${actionCount === 3 ? 'grid-cols-3' : actionCount === 2 ? 'grid-cols-2' : 'grid-cols-1'} sm:grid-cols-2`}>
                {first && (
                  <a href={telHref(first.number)} className={`liquid-glass-button ${tileCls} sm:col-span-2`}>
                    <Phone className="w-5 h-5 sm:w-4 sm:h-4" />
                    <span className="sm:hidden">Call</span>
                    <span className="hidden sm:inline tabular-nums">Call {formatPhone(first.number)}</span>
                  </a>
                )}
                {emp.email && (
                  <a href={`mailto:${emp.email}`} className={`liquid-glass-inset ${tileCls} text-slate-700 hover:bg-white/70 ${!canChat ? 'sm:col-span-2' : ''}`}>
                    <Mail className="w-5 h-5 sm:w-4 sm:h-4" /> Email
                  </a>
                )}
                {canChat && (
                  <button
                    type="button"
                    disabled={chatBusy}
                    onClick={() => void openChat()}
                    className={`liquid-glass-inset ${tileCls} text-slate-700 hover:bg-white/70 disabled:opacity-60 ${!emp.email ? 'sm:col-span-2' : ''}`}
                  >
                    {chatBusy ? <Spinner /> : <MessageCircle className="w-5 h-5 sm:w-4 sm:h-4" />} Chat
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Work and contact */}
          <div className="flex-1 min-w-0 mt-4 sm:mt-0 space-y-3">
            <p className={`hidden sm:block ${lbl} pt-1`}>Work</p>
            <div className="liquid-glass-inset rounded-2xl divide-y divide-white/70">
              <div className="flex gap-3 px-3.5 py-2.5 min-w-0">
                <Briefcase className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className={lbl}>Department</p>
                  <p className={`text-sm font-medium break-words ${emp.department ? 'text-slate-800' : 'text-slate-400'}`}>{emp.department || 'Not set'}</p>
                </div>
              </div>
              <div className="flex gap-3 px-3.5 py-2.5 min-w-0">
                <UserRound className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className={lbl}>Reports to</p>
                  <p className={`text-sm font-medium break-words ${emp.supervisor_name ? 'text-slate-800' : 'text-slate-400'}`}>{emp.supervisor_name || 'Not set'}</p>
                </div>
              </div>
              {office && (
                <div className="flex gap-3 px-3.5 py-2.5 min-w-0">
                  <MapPin className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className={lbl}>Office</p>
                    <p className="text-sm font-medium text-slate-800 break-words">{office}</p>
                  </div>
                </div>
              )}
            </div>

            <p className={`hidden sm:block ${lbl} pt-1`}>Contact</p>
            <div className="liquid-glass-inset rounded-2xl divide-y divide-white/70">
              {emp.email && (
                <div className={row}>
                  <Mail className="w-4 h-4 text-slate-400 shrink-0" />
                  {/* A long address wraps after the @, not mid-word. */}
                  <a href={`mailto:${emp.email}`} className="min-w-0 flex-1 text-sm text-slate-800 break-words hover:underline">
                    {emp.email.includes('@') ? (
                      <>
                        {emp.email.slice(0, emp.email.indexOf('@') + 1)}
                        <wbr />
                        {emp.email.slice(emp.email.indexOf('@') + 1)}
                      </>
                    ) : (
                      emp.email
                    )}
                  </a>
                  <button type="button" onClick={() => void copy(emp.email!, 'Email')} className={`${iconBtn} text-slate-400 hover:bg-white/70`} aria-label="Copy email">
                    <Copy className="w-4 h-4" />
                  </button>
                </div>
              )}
              {phones.map((p) => (
                <div key={p.number} className={row}>
                  <Smartphone className="w-4 h-4 text-slate-400 shrink-0" />
                  <a href={telHref(p.number)} className="min-w-0 flex-1 text-sm text-slate-800 tabular-nums hover:underline">
                    {formatPhone(p.number)} <span className="text-[10px] text-slate-400 ml-1">Office</span>
                  </a>
                  <button type="button" onClick={() => void copy(p.number.replace(/[^\d+]/g, ''), 'Number')} className={`${iconBtn} text-slate-400 hover:bg-white/70`} aria-label="Copy number">
                    <Copy className="w-4 h-4" />
                  </button>
                  <a href={telHref(p.number)} className={`${iconBtn} bg-emerald-50 text-emerald-600 hover:bg-emerald-100`} aria-label={`Call ${formatPhone(p.number)}`}>
                    <Phone className="w-4 h-4" />
                  </a>
                </div>
              ))}
              {emp.extension_no && (
                <div className={row}>
                  <PhoneCall className="w-4 h-4 text-slate-400 shrink-0" />
                  <span className="min-w-0 flex-1 text-sm text-slate-800 tabular-nums">
                    Ext. {emp.extension_no} <span className="text-[10px] text-slate-400 ml-1">Office extension</span>
                  </span>
                  <button type="button" onClick={() => void copy(emp.extension_no!, 'Extension')} className={`${iconBtn} text-slate-400 hover:bg-white/70`} aria-label="Copy extension">
                    <Copy className="w-4 h-4" />
                  </button>
                </div>
              )}
              {!emp.email && !phones.length && !emp.extension_no && <p className="px-3.5 py-3 text-xs text-slate-400">No contact info on file.</p>}
            </div>
          </div>
        </div>

        {note && (
          <div className="pointer-events-none sticky bottom-3 flex justify-center px-4">
            <span className="rounded-full bg-slate-900/85 text-white text-xs font-semibold px-3 py-1.5 shadow-lg">{note}</span>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
};

export const EmployeeDirectory: React.FC<EmployeeDirectoryProps> = ({ token, user, onBack, isActive }) => {
  usePhoneHeaderTitle('Employee Directory', !!isActive);
  const isNativeApp = Capacitor.isNativePlatform();

  const [employees, setEmployees] = useState<EmployeeDirectoryEntry[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [search, setSearch] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [designationFilter, setDesignationFilter] = useState('');
  // Multi-company: with the whole group's directory (mother + sister
  // companies), a company filter and a company badge on each person.
  const [companyFilter, setCompanyFilter] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [pageSize, setPageSize] = useState<(typeof PAGE_SIZE_OPTIONS)[number]>(12);
  const [currentPage, setCurrentPage] = useState(1);

  const [selectedEmployee, setSelectedEmployee] = useState<EmployeeDirectoryEntry | null>(null);
  // Every office's extensions in one list (Module Access -> Extension numbers).
  const canExtensions = user.role === 'superadmin' || !!user.can_view_extension_list;
  const [extensionsOpen, setExtensionsOpen] = useState(false);

  // Department filter as a searchable dropdown — plain <select> forces a
  // long alphabetical scroll on a phone; this lets someone type a few
  // letters to jump straight to their team.
  const [deptDropdownOpen, setDeptDropdownOpen] = useState(false);
  const [deptSearchQuery, setDeptSearchQuery] = useState('');
  const deptDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!deptDropdownOpen) return;
    function handleClickOutside(e: MouseEvent) {
      if (deptDropdownRef.current && !deptDropdownRef.current.contains(e.target as Node)) {
        setDeptDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [deptDropdownOpen]);

  // Mobile (native app, or a narrow web browser) swaps numbered pagination
  // for scroll-to-load-more, rendering only a growing slice of the already
  // fetched list so a long roster doesn't paint hundreds of cards at once.
  const [isMobileViewport, setIsMobileViewport] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 639px)').matches
  );
  useEffect(() => {
    const mql = window.matchMedia('(max-width: 639px)');
    const handler = () => setIsMobileViewport(mql.matches);
    mql.addEventListener('change', handler);
    return () => mql.removeEventListener('change', handler);
  }, []);
  const isMobile = isNativeApp || isMobileViewport;

  const [mobileVisibleCount, setMobileVisibleCount] = useState<number>(pageSize);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);

  // Dock this page's own search box into Navbar's mobile header: register it
  // on mount, and watch (via IntersectionObserver) whether the on-page
  // search bar has scrolled out from under the sticky header. Navbar reads
  // both through the useHeaderSearchState() subscription in headerSearch.ts.
  const searchBarRef = useRef<HTMLDivElement>(null);
  // Desktop: the sticky search bar's height, so the list's column titles
  // stick right under it (lib/useElementHeight.ts).
  const [barRef, barH] = useElementHeight();
  useEffect(() => {
    // We stay mounted (just hidden) while some other mobile section is
    // showing, so only dock our search box into the header while we're
    // actually the visible section — otherwise it'd stay docked forever.
    if (!isActive) return;
    registerHeaderSearch({
      value: search,
      onChange: setSearch,
      placeholder: 'Search by name, ID or branch / project…'
    });
    return () => unregisterHeaderSearch();
  }, [isActive, search]);

  useEffect(() => {
    if (!isActive) return;
    const el = searchBarRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => setHeaderSearchBarHidden(!entry.isIntersecting),
      { rootMargin: '-64px 0px 0px 0px', threshold: 0 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [isActive]);

  useEffect(() => {
    (async () => {
      setLoading(true);
      setError('');
      try {
        const authHeaders = { Authorization: `Bearer ${token}` };
        const [empRes, deptRes] = await Promise.all([
          fetch(apiUrl('/api/employee-directory'), { headers: authHeaders }),
          fetch(apiUrl('/api/departments'), { headers: authHeaders })
        ]);
        if (!empRes.ok) throw new Error((await empRes.json()).error || 'Failed to load the Employee Directory');
        // Only people still working here — someone who has left isn't listed.
        // Senior designations first (the Designations page's level), then by name.
        const lvl = (e: any) => (e.designation_level == null ? 9999 : Number(e.designation_level));
        setEmployees(
          ((await empRes.json()) as any[])
            .filter((e) => e.is_active)
            .sort((a, b) => lvl(a) - lvl(b) || String(a.name || '').localeCompare(String(b.name || '')))
        );
        if (deptRes.ok) setDepartments(await deptRes.json());
      } catch (err: any) {
        setError(err.message || 'Failed to load the Employee Directory');
      } finally {
        setLoading(false);
      }
    })();
  }, [token]);

  // Designation Filter's own option list — built from whatever designations
  // actually appear on file, rather than a fixed list, since job titles are
  // free-typed on the Employee Info tab.
  const designations = useMemo(() => {
    const set = new Set<string>();
    employees.forEach((e) => {
      if (e.designation && e.designation.trim()) set.add(e.designation.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [employees]);

  const companies = useMemo(() => {
    const m = new Map<string, string>();
    employees.forEach((e) => {
      if (e.company_code) m.set(e.company_code, e.company_name || e.company_code);
    });
    return Array.from(m, ([code, name]) => ({ code, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [employees]);
  const multiCompany = companies.length > 1;

  // Everyone matching the search box and the other filters, before the
  // department is picked — the department list and its counts follow it.
  const searchQ = search.trim().toLowerCase();
  const matching = useMemo(() => {
    return employees.filter((e) => {
      if (companyFilter && e.company_code !== companyFilter) return false;
      // Name, Employee ID, or the Branch / Project (and Division / Unit) they
      // work at — typing a project's name lists its people.
      if (searchQ && ![e.name, e.employee_id, e.branch, e.division, e.unit, e.extension_no].some((v) => String(v || '').toLowerCase().includes(searchQ))) return false;
      if (designationFilter && e.designation !== designationFilter) return false;
      return true;
    });
  }, [employees, searchQ, designationFilter, companyFilter]);
  const filtered = useMemo(
    () => (departmentFilter ? matching.filter((e) => String(e.department_id || '') === departmentFilter) : matching),
    [matching, departmentFilter]
  );

  // People per department among those matching the search (all of them when
  // nothing is typed): typing "ruhul" leaves only the departments that have
  // a Ruhul, each with how many.
  const deptCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of matching) {
      const k = String(e.department_id || '');
      if (k) m.set(k, (m.get(k) || 0) + 1);
    }
    return m;
  }, [matching]);
  const narrowed = !!searchQ || !!designationFilter || !!companyFilter;
  // While searching, only departments that have someone matching (and the
  // one already picked, so it can still be cleared).
  const shownDepartments = useMemo(
    () => (narrowed ? departments.filter((d) => (deptCounts.get(String(d.id)) || 0) > 0 || String(d.id) === departmentFilter) : departments),
    [departments, deptCounts, narrowed, departmentFilter]
  );
  const filteredDepartments = useMemo(() => {
    const q = deptSearchQuery.trim().toLowerCase();
    if (!q) return shownDepartments;
    return shownDepartments.filter((d) => d.name.toLowerCase().includes(q));
  }, [shownDepartments, deptSearchQuery]);

  const selectedDepartmentName = departmentFilter
    ? departments.find((d) => String(d.id) === departmentFilter)?.name || 'All Departments'
    : 'All Departments';

  // Any filter/search/page-size change should land back on page 1 (desktop)
  // or the first batch (mobile) — staying on, say, page 4 of a now much
  // shorter result list would just show an empty page.
  useEffect(() => {
    setCurrentPage(1);
    setMobileVisibleCount(pageSize);
  }, [search, departmentFilter, designationFilter, companyFilter, pageSize]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const pageSafe = Math.min(currentPage, totalPages);
  const paginated = filtered.slice((pageSafe - 1) * pageSize, pageSafe * pageSize);
  const displayed = isMobile ? filtered.slice(0, mobileVisibleCount) : paginated;

  // Scroll-to-load-more, mobile only: grow the visible slice as the sentinel
  // at the bottom of the list comes into view, instead of rendering every
  // matching employee up front.
  useEffect(() => {
    if (!isMobile) return;
    const el = loadMoreSentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          setMobileVisibleCount((c) => Math.min(filtered.length, c + pageSize));
        }
      },
      { rootMargin: '300px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [isMobile, filtered.length, pageSize, mobileVisibleCount]);

  const activeCount = employees.filter((e) => e.is_active).length;

  // Opened from the Dashboard search with a person picked: search for them,
  // with the other filters cleared so they show (lib/directorySearch.ts).
  useEffect(() => {
    const show = (text: string) => {
      setSearch(text);
      setDepartmentFilter('');
      setDesignationFilter('');
      setCompanyFilter('');
    };
    const waiting = takeDirectorySearch();
    if (waiting) show(waiting);
    return onDirectorySearch(show);
  }, []);

  const clearFilters = () => {
    setSearch('');
    setDepartmentFilter('');
    setDesignationFilter('');
    setCompanyFilter('');
  };

  return (
    <div className="w-full min-h-[calc(100vh-4rem)] text-slate-900">
      <div className="w-full px-2 sm:px-6 lg:px-8 pt-3 pb-8">
        {/* Phone: the title and Back are in the header (usePhoneHeaderTitle). */}
        {!isNativeApp && (
          <div className="hidden md:block">
            <ModulePath path={['Self Service', 'Employee Directory']} onBack={onBack} />
          </div>
        )}

        {/* overflow-clip (not hidden): still trims to the rounded corners, but
            isn't a scroll box, so the search bar below can stick to the page. */}
        <div className="bg-transparent sm:bg-white rounded-none sm:rounded-2xl shadow-none sm:shadow-sm border-0 sm:border sm:border-slate-200 overflow-clip">
          {/* Header */}
          <div className="p-6 border-b border-slate-200 hidden sm:flex sm:flex-row sm:items-start sm:justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-violet-50 flex items-center justify-center shrink-0">
                <Contact className="w-5 h-5 text-violet-600" />
              </div>
              <div>
                <h1 className="text-lg font-semibold text-slate-800">Employee Directory</h1>
                <p className="text-xs text-slate-500 mt-0.5 max-w-md">
                  Every employee on file, with their Department, Designation, and work contact details.
                </p>
              </div>
            </div>

            {/* Stats */}
            <div className="flex flex-wrap items-center justify-end gap-3">
              {canExtensions && (
                <button
                  type="button"
                  onClick={() => setExtensionsOpen(true)}
                  className="flex items-center justify-center gap-1.5 py-2 px-4 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl shadow-sm transition-all text-sm whitespace-nowrap"
                >
                  <PhoneCall className="w-4 h-4" /> Extension numbers
                </button>
              )}
            <div className="grid grid-cols-3 gap-2 sm:gap-3">
              <div className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-center min-w-[84px]">
                <p className="text-base font-bold text-slate-900">{employees.length}</p>
                <p className="text-[10px] uppercase tracking-wider text-slate-500">Employees</p>
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-center min-w-[84px]">
                <p className="text-base font-bold text-slate-900">{departments.length}</p>
                <p className="text-[10px] uppercase tracking-wider text-slate-500">Departments</p>
              </div>
              <div className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-center min-w-[84px]">
                <p className="text-base font-bold text-emerald-600">{activeCount}</p>
                <p className="text-[10px] uppercase tracking-wider text-slate-500">Active</p>
              </div>
            </div>
            </div>
          </div>

          {error && (
            <div className="mx-6 mt-4 px-4 py-2.5 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl">
              {error}
            </div>
          )}

          {/* Search & Control Bar */}
          {/* Phone: a white pill search box and a row of department chips,
              in the same white-card look as the employee cards below. */}
          {/* Desktop: stays under the header while the list scrolls (phones dock
              the search box into the header instead — headerSearch.ts). */}
          <div ref={barRef} className="px-1 pt-1 pb-3 sm:p-6 sm:border-b border-slate-200 flex flex-col lg:flex-row lg:items-center gap-3 sm:sticky sm:top-16 sm:z-20 sm:bg-white">
            <div className="relative flex-1" ref={searchBarRef}>
              <Search className="w-4 h-4 text-slate-400 absolute left-4 sm:left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name, Employee ID or branch / project…"
                className="w-full pl-10 sm:pl-9 pr-9 py-3 sm:py-2.5 bg-white sm:bg-slate-50 border-0 sm:border sm:border-slate-200 rounded-full sm:rounded-xl text-sm text-slate-900 shadow-[0_8px_24px_-10px_rgba(15,23,42,0.25)] sm:shadow-none focus:ring-2 focus:ring-[color:var(--g-accent)] sm:focus:ring-blue-600 focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Department filter — kept visible on mobile (both native app and a
                narrow web browser), unlike Designation/Clear Filters/View Switcher
                just below, which stay desktop-only. Department is the one filter
                most worth having on a phone: Employee Directory has no other way
                to narrow a long roster down to one team while on mobile. A
                searchable dropdown (instead of a plain <select>) so a long
                department list doesn't force a blind scroll. */}
            {canExtensions && (
                <button
                  type="button"
                  onClick={() => setExtensionsOpen(true)}
                  className="flex sm:hidden items-center justify-center gap-1.5 py-2 px-4 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl shadow-sm transition-all text-sm whitespace-nowrap"
                >
                  <PhoneCall className="w-4 h-4" /> Extension numbers
                </button>
            )}
            {/* Phone: departments as a sideways-scrolling row of chips, with
                how many people each has. */}
            <div className="sm:hidden -mx-1 px-1 flex gap-2 overflow-x-auto gsidebar-no-scrollbar pb-1" role="tablist" aria-label="Department">
              {[{ id: '', name: 'All', count: matching.length }, ...shownDepartments.map((d) => ({ id: String(d.id), name: d.name, count: deptCounts.get(String(d.id)) || 0 }))].map((d) => {
                const on = departmentFilter === d.id;
                return (
                  <button
                    key={d.id || 'all'}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    onClick={() => setDepartmentFilter(d.id)}
                    className={`shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold whitespace-nowrap transition-colors ${on ? 'text-white' : 'bg-white text-slate-600 shadow-[0_6px_16px_-10px_rgba(15,23,42,0.3)]'}`}
                    style={on ? { background: 'var(--g-accent)' } : undefined}
                  >
                    {d.name}
                    <span className={`px-1.5 rounded-full text-[10px] ${on ? 'bg-white/25' : 'bg-slate-100 text-slate-500'}`}>{d.count}</span>
                  </button>
                );
              })}
            </div>
            <div className="hidden sm:block relative w-full lg:w-56" ref={deptDropdownRef}>
              <button
                type="button"
                onClick={() => setDeptDropdownOpen((o) => !o)}
                className="w-full flex items-center justify-between gap-2 px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-700 focus:ring-2 focus:ring-blue-600 focus:outline-none"
              >
                <span className="truncate">{selectedDepartmentName}</span>
                <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
              </button>
              {deptDropdownOpen && (
                <div className="absolute z-20 mt-1 w-full bg-white border border-slate-200 rounded-xl shadow-lg max-h-64 flex flex-col overflow-hidden">
                  <div className="p-2 border-b border-slate-100 shrink-0">
                    <input
                      autoFocus
                      type="text"
                      value={deptSearchQuery}
                      onChange={(e) => setDeptSearchQuery(e.target.value)}
                      placeholder="Search department…"
                      className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-900 focus:ring-2 focus:ring-blue-600 focus:outline-none"
                    />
                  </div>
                  <div className="overflow-y-auto">
                    <button
                      type="button"
                      onClick={() => {
                        setDepartmentFilter('');
                        setDeptDropdownOpen(false);
                        setDeptSearchQuery('');
                      }}
                      className={`w-full flex items-center justify-between gap-2 text-left px-3 py-2 text-sm hover:bg-slate-50 ${!departmentFilter ? 'text-blue-600 font-semibold' : 'text-slate-700'}`}
                    >
                      <span>All Departments</span>
                      <span className="shrink-0 px-1.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-500">{matching.length}</span>
                    </button>
                    {filteredDepartments.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => {
                          setDepartmentFilter(String(d.id));
                          setDeptDropdownOpen(false);
                          setDeptSearchQuery('');
                        }}
                        className={`w-full flex items-center justify-between gap-2 text-left px-3 py-2 text-sm hover:bg-slate-50 ${departmentFilter === String(d.id) ? 'text-blue-600 font-semibold' : 'text-slate-700'}`}
                      >
                        <span className="truncate">{d.name}</span>
                        <span className="shrink-0 px-1.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-500">{deptCounts.get(String(d.id)) || 0}</span>
                      </button>
                    ))}
                    {filteredDepartments.length === 0 && (
                      <p className="px-3 py-2.5 text-xs text-slate-400">{narrowed && !deptSearchQuery.trim() ? 'No department has anyone matching the search.' : 'No matching department.'}</p>
                    )}
                  </div>
                </div>
              )}
            </div>

            {multiCompany && (
              <select
                value={companyFilter}
                onChange={(e) => setCompanyFilter(e.target.value)}
                aria-label="Company"
                className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-700 focus:ring-2 focus:ring-blue-600 focus:outline-none"
              >
                <option value="">All Companies</option>
                {companies.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}

            {!isNativeApp && (
              <div className="hidden sm:contents">
                <select
                  value={designationFilter}
                  onChange={(e) => setDesignationFilter(e.target.value)}
                  className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-700 focus:ring-2 focus:ring-blue-600 focus:outline-none"
                >
                  <option value="">All Designations</option>
                  {designations.map((d) => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>

                {(search || departmentFilter || designationFilter || companyFilter) && (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="px-3 py-2 text-xs font-semibold text-slate-500 hover:bg-slate-100 rounded-xl transition-colors whitespace-nowrap"
                  >
                    Clear Filters
                  </button>
                )}

                {/* View Switcher */}
                <div className="flex items-center bg-slate-100 rounded-xl p-1 self-start lg:self-auto">
                  <button
                    type="button"
                    onClick={() => setViewMode('grid')}
                    className={`p-1.5 rounded-lg transition-colors ${viewMode === 'grid' ? 'bg-white shadow-sm text-blue-600' : 'text-slate-400 hover:text-slate-600'}`}
                    title="Grid View"
                  >
                    <LayoutGrid className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('list')}
                    className={`p-1.5 rounded-lg transition-colors ${viewMode === 'list' ? 'bg-white shadow-sm text-blue-600' : 'text-slate-400 hover:text-slate-600'}`}
                    title="Table / List View"
                  >
                    <List className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Body */}
          <div className="p-2 sm:p-6">
            {loading ? (
              viewMode === 'grid' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <div key={i} className="rounded-2xl border border-slate-200 p-4 space-y-3 animate-pulse">
                      <div className="flex items-center gap-3">
                        <div className="w-12 h-12 rounded-full bg-slate-200" />
                        <div className="flex-1 space-y-2">
                          <div className="h-3 bg-slate-200 rounded w-2/3" />
                          <div className="h-2.5 bg-slate-100 rounded w-1/2" />
                        </div>
                      </div>
                      <div className="h-2.5 bg-slate-100 rounded w-full" />
                      <div className="h-2.5 bg-slate-100 rounded w-3/4" />
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-2">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <div key={i} className="h-12 bg-slate-100 rounded-xl animate-pulse" />
                  ))}
                </div>
              )
            ) : filtered.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-center">
                <Users2 className="w-10 h-10 text-slate-300 mb-3" />
                <p className="text-sm font-medium text-slate-600">No employees found matching your search.</p>
                <p className="text-xs text-slate-400 mt-1">Try a different name, Employee ID, or clear the filters.</p>
              </div>
            ) : viewMode === 'grid' ? (
              /* No backdrop-blur on these cards — the directory can list
                 hundreds of employees, and blurring behind every grid card
                 individually (instead of once, like a single page-level
                 card) is a real cost on Android WebView's software blur,
                 especially while scrolling. The tint gradient alone (no
                 blur) keeps the same glass look at a fraction of the cost.
                 The same goes for the badges and Mail/Phone buttons inside
                 each card (5 blurs per card made scrolling stutter), and
                 content-visibility lets the browser skip drawing cards that
                 are off screen as the scroll-loaded list grows. */
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
                {displayed.map((emp) => (
                  <button
                    key={emp.id}
                    type="button"
                    onClick={() => setSelectedEmployee(emp)}
                    className={`relative text-left [content-visibility:auto] [contain-intrinsic-size:auto_118px] rounded-[28px] sm:rounded-2xl overflow-hidden border border-white/70 sm:border-slate-200 p-3 sm:p-4 space-y-2 sm:space-y-3 shadow-[0_8px_24px_-6px_rgba(15,23,42,0.15)] sm:shadow-sm bg-gradient-to-br ${cardTintClass(emp.name)} sm:bg-none sm:bg-white hover:shadow-lg hover:border-white sm:hover:border-blue-200 transition-all`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
                        <div className="relative shrink-0">
                          <EmployeePhoto
                            userId={emp.user_id}
                            token={token}
                            name={emp.name}
                            sizeClass="w-10 h-10 text-xs sm:w-12 sm:h-12 sm:text-sm"
                            glass
                          />
                          <span
                            className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-white ${
                              emp.is_active ? 'bg-emerald-400' : 'bg-slate-300'
                            }`}
                          />
                        </div>
                        <div className="min-w-0">
                          {/* Full name, wrapping onto a second line when long. */}
                          <p className="font-semibold text-slate-900 text-sm leading-snug break-words">{emp.name}</p>
                          <p className="text-xs text-slate-600 sm:text-slate-500 leading-snug break-words">{emp.designation || '—'}</p>
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-500 sm:text-slate-300 shrink-0 sm:hidden" />
                      <div className="hidden sm:block shrink-0">
                        <StatusBadge isActive={emp.is_active} />
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="flex flex-wrap gap-1 sm:gap-1.5 min-w-0">
                        {emp.employee_id && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-white/50 sm:bg-slate-100 text-slate-700 sm:text-slate-600 border border-white/60 sm:border-slate-200">
                            ID: {emp.employee_id}
                          </span>
                        )}
                        {multiCompany && emp.company_code && (
                          <span
                            title={emp.company_name || undefined}
                            className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white/50 sm:bg-violet-50 text-violet-800 sm:text-violet-700 border border-white/60 sm:border-violet-200"
                          >
                            {emp.company_code}
                          </span>
                        )}
                        {emp.department && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-white/50 sm:bg-blue-50 text-blue-800 sm:text-blue-700 border border-white/60 sm:border-blue-200">
                            <Building2 className="w-3 h-3" /> {emp.department}
                          </span>
                        )}
                        {/* Phone only — on a computer the extension is in the contact lines below. */}
                        {emp.extension_no && (
                          <span className="sm:hidden inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold tabular-nums bg-white/50 text-emerald-800 border border-white/60">
                            <PhoneCall className="w-3 h-3" /> Ext. {emp.extension_no}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0 sm:hidden">
                        {emp.email && (
                          <a
                            href={`mailto:${emp.email}`}
                            onClick={(e) => e.stopPropagation()}
                            className="w-8 h-8 rounded-full bg-white/75 border border-white/60 shadow-sm flex items-center justify-center text-slate-600 hover:bg-white hover:text-blue-600 transition-colors"
                            title={emp.email}
                          >
                            <Mail className="w-3.5 h-3.5" />
                          </a>
                        )}
                        {emp.phone && (
                          <a
                            href={telHref(firstPhoneOf(emp))}
                            onClick={(e) => e.stopPropagation()}
                            className="w-8 h-8 rounded-full bg-white/75 border border-white/60 shadow-sm flex items-center justify-center text-slate-600 hover:bg-white hover:text-emerald-600 transition-colors"
                            title={formatPhone(firstPhoneOf(emp))}
                          >
                            <Phone className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </div>
                    </div>

                    <div className="hidden sm:block space-y-1 text-xs text-slate-600 border-t border-slate-100 pt-2">
                      {emp.email && (
                        <a
                          href={`mailto:${emp.email}`}
                          onClick={(e) => e.stopPropagation()}
                          className="flex items-center gap-1.5 hover:text-blue-600 truncate"
                        >
                          <Mail className="w-3 h-3 text-slate-400 shrink-0" /> <span className="truncate">{emp.email}</span>
                        </a>
                      )}
                      {emp.phone && (
                        <a
                          href={telHref(firstPhoneOf(emp))}
                          onClick={(e) => e.stopPropagation()}
                          className="flex items-center gap-1.5 hover:text-blue-600"
                        >
                          <Phone className="w-3 h-3 text-slate-400 shrink-0" /> {formatPhone(firstPhoneOf(emp))}
                        </a>
                      )}
                      {emp.extension_no && (
                        <p className="flex items-center gap-1.5 tabular-nums">
                          <PhoneCall className="w-3 h-3 text-slate-400 shrink-0" /> Ext. {emp.extension_no}
                        </p>
                      )}
                      {!emp.email && !emp.phone && !emp.extension_no && <p className="text-slate-400">No contact info on file</p>}
                      {/* Where they work — the Branch / Project the search also looks at. */}
                      {emp.branch && (
                        <p className="flex items-center gap-1.5 truncate" title={officeLocationOf(emp) || emp.branch}>
                          <MapPin className="w-3 h-3 text-slate-400 shrink-0" /> <span className="truncate">{emp.branch}</span>
                        </p>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <div className="overflow-x-auto xl:overflow-x-visible -mx-4 sm:mx-0">
                {/* Wide screens: no side-scroll box, so the column titles stick to
                    the page right under the sticky search bar (barH). */}
                <table className="w-full text-left border-collapse min-w-[720px]">
                  <thead className="sticky z-10 bg-white shadow-[inset_0_-1px_0_#e2e8f0]" style={{ top: 64 + barH }}>
                    <tr className="text-[11px] uppercase tracking-wider text-slate-500">
                      <th className="px-3 py-2 font-semibold">Name &amp; ID</th>
                      <th className="px-3 py-2 font-semibold">Designation</th>
                      {multiCompany && <th className="px-3 py-2 font-semibold">Company</th>}
                      <th className="px-3 py-2 font-semibold">Department</th>
                      <th className="px-3 py-2 font-semibold">Email</th>
                      <th className="px-3 py-2 font-semibold">Official Contact No.</th>
                      <th className="px-3 py-2 font-semibold">Extension</th>
                      <th className="px-3 py-2 font-semibold text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {displayed.map((emp) => (
                      <tr key={emp.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <EmployeePhoto userId={emp.user_id} token={token} name={emp.name} sizeClass="w-8 h-8 text-[10px]" />
                            <div>
                              <p className="font-semibold text-slate-900 text-xs">{emp.name}</p>
                              {emp.employee_id && <p className="text-[10px] text-slate-400 font-mono">{emp.employee_id}</p>}
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-xs text-slate-700 whitespace-nowrap">{emp.designation || '—'}</td>
                        {multiCompany && (
                          <td className="px-3 py-2.5 text-xs text-slate-700 whitespace-nowrap" title={emp.company_name || undefined}>
                            {emp.company_code || '—'}
                          </td>
                        )}
                        <td className="px-3 py-2.5 text-xs text-slate-700 whitespace-nowrap">{emp.department || '—'}</td>
                        <td className="px-3 py-2.5 text-xs text-slate-600 whitespace-nowrap">
                          {emp.email ? <a href={`mailto:${emp.email}`} className="hover:text-blue-600">{emp.email}</a> : '—'}
                        </td>
                        <td className="px-3 py-2.5 text-xs text-slate-600 whitespace-nowrap">
                          {emp.phone ? <a href={telHref(firstPhoneOf(emp))} className="hover:text-blue-600">{formatPhone(firstPhoneOf(emp))}</a> : '—'}
                        </td>
                        <td className="px-3 py-2.5 text-xs text-slate-600 whitespace-nowrap">{emp.extension_no || '—'}</td>
                        <td className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => setSelectedEmployee(emp)}
                            className="px-3 py-1.5 text-[11px] font-semibold text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                          >
                            Details
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Pagination — desktop only. Mobile swaps this for scroll-to-load-more
                just below, so a long roster never shows a "1–12 of 300" style
                counter the user has to click through. */}
            {!loading && !isMobile && filtered.length > 0 && (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 mt-6 pt-4 border-t border-slate-100">
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span>
                    Showing {(pageSafe - 1) * pageSize + 1}–{Math.min(pageSafe * pageSize, filtered.length)} of {filtered.length}
                  </span>
                  <select
                    value={pageSize}
                    onChange={(e) => setPageSize(Number(e.target.value) as (typeof PAGE_SIZE_OPTIONS)[number])}
                    className="px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg text-xs focus:outline-none"
                  >
                    {PAGE_SIZE_OPTIONS.map((n) => (
                      <option key={n} value={n}>{n} / page</option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    disabled={pageSafe <= 1}
                    className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="text-xs text-slate-600 px-2">Page {pageSafe} of {totalPages}</span>
                  <button
                    type="button"
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    disabled={pageSafe >= totalPages}
                    className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}

            {/* Scroll-to-load-more — mobile only. The sentinel sits below the
                last rendered card; scrolling it into view grows the visible
                slice by one more page instead of the whole list mounting at
                once. */}
            {!loading && isMobile && filtered.length > 0 && (
              <div ref={loadMoreSentinelRef} className="flex items-center justify-center py-4 mt-2">
                {mobileVisibleCount < filtered.length && <Spinner />}
              </div>
            )}
          </div>
        </div>
      </div>

      {extensionsOpen && canExtensions && <ExtensionListPopup token={token} onClose={() => setExtensionsOpen(false)} />}

      {selectedEmployee && (
        <EmployeeContactCard
          emp={selectedEmployee}
          token={token}
          canChat={chatAllowed(user) && !!selectedEmployee.user_id && selectedEmployee.user_id !== user.id}
          showCompany={multiCompany}
          onClose={() => setSelectedEmployee(null)}
        />
      )}
    </div>
  );
};
