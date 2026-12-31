/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { latesCombined } from '../lib/lateDeduction';
import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { useCachedState } from '../lib/screenCache';
import { Capacitor } from '@capacitor/core';
import { Geolocation } from '@capacitor/geolocation';
import { nativeAttendanceFix, MOCK_LOCATION_MESSAGE, warmUpGps, stopWarmGps, type AttendanceFix } from '../lib/attendanceFix';
import { UserCheck, Play, CheckCircle2, AlertTriangle, MapPin, ShieldCheck, Moon } from 'lucide-react';
import { Project } from '../types';
import { apiUrl, dedupedFetchJson } from '../lib/api';
import { retryImport } from '../lib/chunkReload';
// The map (Leaflet) is fetched when Set Now opens it, not with the Home page.
const AttendanceMapConfirm = lazy(retryImport(() => import('./AttendanceMapConfirm')));
import { ApprovalBadge } from './ApprovalBadge';
import { Spinner } from './Spinner';
import { confirmDialog } from '../lib/confirmDialog';

interface AttendanceCardProps {
  token: string;
  projects: Project[];
  // True while the parent's own Project list fetch is still in flight — lets
  // this card render a skeleton in its usual spot immediately instead of
  // rendering nothing at all until that fetch resolves (which used to make
  // the whole card visibly pop in a moment after the rest of the Dashboard,
  // unlike every other card that's already in place on first paint).
  loading?: boolean;
}

// Splits a timestamp into its clock face ("08:58") and meridiem ("AM") so they
// can be styled at different sizes/weights, matching the In Time/Out Time tiles.
function formatTimeParts(iso: string): { time: string; meridiem: string } {
  const full = new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: true });
  const [time, meridiem] = full.split(' ');
  return { time, meridiem: meridiem || '' };
}

// Reuses the exact same geolocation flow AuthScreen.tsx / LocationMapPicker.tsx
// already use: Capacitor's plugin on the native Android app build (so it works
// without a browser permission prompt inside the WebView), plain
// navigator.geolocation on the web build.
async function getCurrentCoords(): Promise<AttendanceFix> {
  if (Capacitor.isNativePlatform()) {
    let status: string;
    try {
      status = (await Geolocation.checkPermissions()).location;
    } catch {
      status = 'prompt';
    }
    if (status !== 'granted') {
      try {
        status = (await Geolocation.requestPermissions()).location;
      } catch {
        throw new Error('Location permission is required to mark attendance. Please allow location access and try again.');
      }
    }
    if (status !== 'granted') {
      throw new Error('Location permission is required to mark attendance. Please allow location access and try again.');
    }
    // The APK's own fix says whether it is fake GPS (mock location).
    const fix = await nativeAttendanceFix();
    if (fix) return fix;
    const pos = await Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 15000 });
    return { latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracy: pos.coords.accuracy };
  }

  if (!navigator.geolocation) {
    throw new Error("This browser can't access your location.");
  }
  // Browsers only give location to a secure page (https:// or localhost).
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    throw new Error('This page is not secure (http://), so the browser blocks location. Open the site with https:// and try again.');
  }
  const ask = (highAccuracy: boolean, timeout: number) =>
    new Promise<AttendanceFix>((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracy: pos.coords.accuracy }),
        (err) => reject(err),
        { enableHighAccuracy: highAccuracy, timeout, maximumAge: 30000 }
      );
    });
  try {
    return await ask(true, 12000);
  } catch (first: any) {
    // A desktop often has no GPS: when the precise fix is slow or unavailable, take the Wi-Fi/network one.
    if (first?.code === 2 || first?.code === 3) {
      try {
        return await ask(false, 15000);
      } catch (second: any) {
        first = second;
      }
    }
    // The way to fix it depends on the device: an iPhone (Safari / Home
    // Screen app) has no lock icon, its switch is in the iPhone Settings.
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    const ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && (navigator as any).maxTouchPoints > 1);
    const android = /Android/i.test(ua);
    if (first?.code === 1) {
      throw new Error(
        ios
          ? 'Location is blocked for this site on your iPhone. Open iPhone Settings → Privacy → Location Services: turn Location Services on, then open Safari Websites and choose "While Using the App" (and turn on Precise Location). Come back, reload the page and try again.'
          : android
            ? 'Location is blocked for this site. Tap the icon to the left of the web address → Permissions → Location → Allow, make sure the phone\'s Location is on, then reload and try again.'
            : "Location is blocked for this site in Chrome. Click the lock icon next to the web address, set Location to Allow, reload the page and try again. (Windows' own Location switch being on is not enough.)"
      );
    }
    if (first?.code === 2) {
      throw new Error(
        ios
          ? "Your iPhone couldn't find your position. Turn on Settings → Privacy → Location Services, go outside or near a window, then try again."
          : android
            ? "Your phone couldn't find your position. Turn on Location in the quick settings, then try again."
            : "Chrome couldn't find your position. Turn on Windows Settings → Privacy & security → Location (and let Chrome use it), then try again."
      );
    }
    throw new Error('Getting your location took too long. Please try again.');
  }
}

// Submit waits this long for the server's answer (a weak mobile connection can
// lose it, and the browser itself would wait for many minutes), then this long
// to ask whether the punch was recorded.
const PUNCH_TIMEOUT_MS = 20000;
const PUNCH_CHECK_MS = 8000;
async function fetchJsonWithin(url: string, init: RequestInit, ms: number): Promise<{ ok: boolean; status: number; data: any }> {
  const ctl = new AbortController();
  const timer = window.setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { ...init, signal: ctl.signal });
    const text = await res.text();
    let data: any = null;
    let fromApp = true;
    try {
      data = JSON.parse(text);
    } catch {
      fromApp = false;
      // not from the app (a proxy's error page)
    }
    // (day-status answers null when there is nothing for the day yet)
    return { ok: res.ok && fromApp, status: res.status, data: data || {} };
  } finally {
    window.clearTimeout(timer);
  }
}

// Straight-line distance in metres (same formula as the server's check).
function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (v: number) => (v * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Today's In / Out as GET /api/attendance/day-status gives it: In is the
// day's first, Out the last punch after it (Remote at any Project, or the
// office device), each with where it was given.
interface DayStatus {
  // The duty day these belong to: today, or — after midnight on a rostered
  // night shift — the night's own date (the server's dutyDate).
  attendance_date?: string | null;
  // Set by the server when the day shown is last night's rostered shift (after midnight).
  night_shift?: boolean;
  check_in_at: string | null;
  // 'offsite': an approved off-site punch — the place is where it was really given.
  check_in_source: 'remote' | 'office' | 'offsite' | null;
  check_in_place: string | null;
  check_in_distance_m: number | null;
  check_in_remarks: string | null;
  check_in_approval: any;
  check_out_at: string | null;
  check_out_source: 'remote' | 'office' | 'offsite' | null;
  check_out_place: string | null;
  check_out_distance_m: number | null;
  check_out_remarks: string | null;
  check_out_approval: any;
  check_out_first_at: string | null;
  check_out_update_count: number;
  can_update_check_out: boolean;
  // Off-site In / Out given today, waiting for approval (counts once approved).
  pending_offsite?: { in_at: string | null; in_place: string | null; out_at: string | null; out_place: string | null } | null;
}

// "at Project X" / "Office device · Head Office" under a time.
// Web Dashboard: a faint clock face in the card's bottom-right corner,
// fading out to the left so the text stays clear. Its hands show the time
// now (moved once a minute). Colours from .att-clock in index.css (light and
// dark). Decorative only; hidden on phones, whose card has its own glass look.
const AttendanceClockBg: React.FC = () => {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  const min = now.getMinutes();
  const hourDeg = ((now.getHours() % 12) + min / 60) * 30;
  const minDeg = min * 6;
  return (
    <svg
      className="att-clock hidden md:block absolute inset-0 w-full h-full pointer-events-none -z-10"
      viewBox="0 0 342 231"
      preserveAspectRatio="xMaxYMax slice"
      aria-hidden="true"
      style={{ WebkitMaskImage: 'linear-gradient(90deg, transparent 25%, #000 75%)', maskImage: 'linear-gradient(90deg, transparent 25%, #000 75%)' }}
    >
      <g transform="translate(300,205) scale(.8)">
        <circle r="112" fill="var(--ac-face)" stroke="var(--ac-rim)" strokeWidth="2" />
        {Array.from({ length: 60 }, (_, i) => (
          <line key={i} x1="0" y1={i % 5 ? -96 : -90} x2="0" y2="-104" stroke="var(--ac-tick)" strokeWidth={i % 5 ? 1.5 : 3} transform={`rotate(${i * 6})`} />
        ))}
        <path d="M0 -104 A104 104 0 0 1 90 -52" stroke="var(--ac-accent)" strokeWidth="5" fill="none" strokeLinecap="round" opacity=".55" />
        <path d="M0 0 L0 -62" stroke="var(--ac-tick)" strokeWidth="6" strokeLinecap="round" transform={`rotate(${hourDeg})`} />
        <path d="M0 0 L0 -86" stroke="var(--ac-accent)" strokeWidth="3.5" strokeLinecap="round" transform={`rotate(${minDeg})`} />
        <circle r="7" fill="var(--ac-accent)" />
      </g>
    </svg>
  );
};

// Where the punch came from (office device, project, off-site) — on the
// computer only. On the phone the In / Out tiles show just the time: the
// employee knows where they punched, and the reports keep the place.
const placeLine = (source: string | null | undefined, place: string | null | undefined) => {
  const text =
    source === 'office' ? `Office device${place ? ` · ${place}` : ''}` : source === 'offsite' ? `Off-site · ${place || 'outside the project area'}` : place ? `at ${place}` : '';
  return text ? (
    <div className="hidden md:block mt-0.5 text-[10.5px] leading-tight text-slate-500 truncate" title={text}>
      {text}
    </div>
  ) : null;
};

// A User checks in/out for one of their assigned Projects — the server only
// accepts it if the device's reported coordinates fall inside that Project's
// location_radius circle. Shown near the top of the User Panel, always
// visible (not tied to the mobile Budget/Jobs/Entries tile menu) since
// marking attendance is a quick, separate daily action.
// A relief guard duty (Duty Roster -> Guard Posts, GET /api/guard/my-relief).
interface ReliefDuty {
  id: number;
  date: string;
  post_name: string;
  site: string | null;
  project_id: number | null;
  shift_name: string;
  start_time: string;
  end_time: string;
  start: string;
  end: string;
  check_in_from: string;
  check_in_until: string;
  active: boolean;
  checked_in: boolean;
}
// The shift's own times (Bangladesh time, as set on the roster) — not the phone's clock zone.
const hm12 = (hm: string, addMin = 0) => {
  const [h, m] = hm.split(':').map(Number);
  const t = (((h * 60 + m + addMin) % 1440) + 1440) % 1440;
  const H = Math.floor(t / 60);
  return `${H % 12 || 12}:${String(t % 60).padStart(2, '0')} ${H < 12 ? 'AM' : 'PM'}`;
};
const bdToday = () => new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 10);
const dayWord = (date: string, start: string) => {
  const today = bdToday();
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
  if (date === today) return Number(start.slice(0, 2)) >= 17 ? 'Tonight' : 'Today';
  if (date === tomorrow) return 'Tomorrow';
  return new Date(`${date}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
};

export const AttendanceCard: React.FC<AttendanceCardProps> = ({ token, projects: ownProjects, loading }) => {
  // Relief guard duties: shown on the card; while one runs, its site is one
  // of the places to check in at (the server opens it for that duty only).
  const [relief, setRelief] = useState<ReliefDuty[]>([]);
  const [reliefProjects, setReliefProjects] = useState<Project[]>([]);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch(apiUrl('/api/guard/my-relief'), { headers: { Authorization: `Bearer ${token}` } });
        const j = r.ok ? await r.json() : { duties: [] };
        if (!alive) return;
        const duties: ReliefDuty[] = Array.isArray(j?.duties) ? j.duties : [];
        setRelief(duties);
        const want = new Set(duties.filter((d) => d.active && d.project_id).map((d) => Number(d.project_id)));
        if (want.size) {
          const pr = await fetch(apiUrl('/api/attendance/my-projects'), { headers: { Authorization: `Bearer ${token}` } });
          const list: Project[] = pr.ok ? await pr.json() : [];
          if (alive) setReliefProjects(list.filter((x) => want.has(Number(x.id))));
        } else setReliefProjects([]);
      } catch {
        // offline — the card works as before
      }
    };
    void load();
    const t = window.setInterval(() => void load(), 5 * 60 * 1000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [token]);
  const projects = useMemo(() => {
    const seen = new Set(ownProjects.map((x) => Number(x.id)));
    return [...ownProjects, ...reliefProjects.filter((x) => !seen.has(Number(x.id)))];
  }, [ownProjects, reliefProjects]);
  // Blur is on in the Android/iPhone app too (it used to be left out there
  // because some Android WebViews dropped it on reload); glass-mask-fix +
  // translateZ(0) on the shell keep the card itself from disappearing. The
  // blur is half the old strength (20px shell, 8px tiles), which is also
  // lighter on the WebView's GPU budget.
  // The Project of the tap being confirmed — picked from where you stand
  // (several check-in Projects) or the only one. Nothing to pick by hand.
  const [projectId, setProjectId] = useState<string>('');
  // Today's In / Out shown at once from this device's last copy (screenCache.ts,
  // keyed by the day so yesterday's never shows), then refreshed.
  // The phone's date, checked every minute and whenever the app comes back:
  // past midnight the card loads the new day instead of keeping yesterday's.
  const [today, setToday] = useState(() => new Date().toLocaleDateString('en-CA'));
  useEffect(() => {
    const check = () => {
      const d = new Date().toLocaleDateString('en-CA');
      setToday((cur) => (cur === d ? cur : d));
    };
    const t = window.setInterval(check, 60_000);
    const onShow = () => document.visibilityState === 'visible' && check();
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('focus', check);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', onShow);
      window.removeEventListener('focus', check);
    };
  }, []);
  const dayKey = `att-day:${today}`;
  const [status, setStatus, statusFromCache] = useCachedState<DayStatus | null>(dayKey, null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  // 'in'/'out' while getting the GPS fix (before the map even opens); the map
  // confirm modal has its own separate 'submitting' flag for the actual POST.
  const [working, setWorking] = useState<'in' | 'out' | null>(null);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  // Set once a GPS fix comes back for a Check In/Out tap — this is what opens
  // the map confirm modal. Cleared (without ever hitting the API) if the user
  // cancels there instead of confirming.
  // `offsite`: outside every one of the account's own Projects — it goes for
  // approval and counts once approved (AttendanceRoutes.ts offsitePunch).
  const [pending, setPending] = useState<{ kind: 'in' | 'out'; coords: AttendanceFix; offsite?: boolean } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Why the last Submit failed, shown inside the popup.
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Set when a Submit got no answer: the day as it was before that tap, to tell
  // a punch that was recorded after all from one that never arrived.
  const unansweredRef = useRef<{ kind: 'in' | 'out'; before: DayStatus | null } | null>(null);

  // Today's In / Out from every Project and the office device, each with the
  // place it was given (GET /api/attendance/day-status).
  const loadDay = async () => {
    const res = await fetch(apiUrl('/api/attendance/day-status'), { headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) setStatus(await res.json());
  };
  const shownDayRef = useRef(today);
  useEffect(() => {
    if (!projects.length) return;
    let cancelled = false;
    // A new day: yesterday's In / Out go at once, today's are loaded.
    const newDay = shownDayRef.current !== today;
    shownDayRef.current = today;
    if (newDay) setStatus(null);
    if (!statusFromCache || newDay) setLoadingStatus(true);
    setMessage(null);
    (async () => {
      try {
        // This card mounts twice on every Dashboard load (mobile + desktop
        // copies, see UserPanel.tsx) — dedupedFetchJson means only one of
        // the two actually hits the network.
        const row = await dedupedFetchJson(apiUrl('/api/attendance/day-status'), token);
        if (!cancelled && row !== undefined) setStatus(row || null);
      } catch {
        // Offline or server unreachable — leave status as-is, the buttons still work.
      } finally {
        if (!cancelled) setLoadingStatus(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projects.length, token, today]);

  const selectedProject = projects.find((p) => String(p.id) === projectId) || null;
  const waiting = status?.pending_offsite || null;
  const hasCheckedIn = !!status?.check_in_at || !!waiting?.in_at;

  // Late warning: this month's own Delay / Extreme Delay counts against the
  // Late Attendance Policy (same /api/my-attendance-summary figures the
  // This Month card and payroll use). When one more late would cost a day's
  // salary — e.g. 2 lates under "3 lates = 1 day" — a small rose badge in
  // the In Time tile's corner says so ("2/3 late"; the full sentence is its
  // tooltip).
  // Read again after each check-in, since that's what can add a late.
  const [lateSummary, setLateSummary] = useCachedState<{
    linked: boolean;
    late_count: number;
    extreme_late_count: number;
    policy: { lates_per_deduction_day: number; extreme_lates_per_deduction_day: number } | null;
  } | null>('att-late', null);
  useEffect(() => {
    let cancelled = false;
    dedupedFetchJson(apiUrl('/api/my-attendance-summary'), token).then((d) => {
      if (!cancelled) setLateSummary(d && d.linked ? d : null);
    });
    return () => {
      cancelled = true;
    };
  }, [token, status?.check_in_at]);

  const hasCheckedOut = !!status?.check_out_at;

  // Step 1: get a GPS fix and open the map confirm modal — nothing is sent to
  // the server yet.
  // Take back the off-site In / Out that still waits for approval, so an In given inside
  // the project area counts instead (POST /api/attendance/offsite/withdraw).
  const withdrawOffsite = async () => {
    if (!(await confirmDialog('Withdraw your off-site request for today? It will not go for approval, and you can check in inside the project area.', { title: 'Withdraw', confirmLabel: 'Withdraw' }))) return;
    setWorking('in');
    setMessage(null);
    try {
      const res = await fetch(apiUrl('/api/attendance/offsite/withdraw'), { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not withdraw the request.');
      setMessage({ type: 'success', text: 'Your off-site request was withdrawn.' });
      await loadDay();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Could not withdraw the request.' });
    } finally {
      setWorking(null);
    }
  };

  // Which Project a fix is at: the one whose area it is inside; outside every
  // own Project = off-site (for approval, the map shows the nearest); no
  // Project with a location = the first (the server says what's missing).
  // Worked out again for every better fix the map gets (a coarse first fix
  // must not decide it).
  const placeOf = (coords: AttendanceFix): { projectId: string; offsite: boolean } => {
    const placed = projects
      .filter((p) => p.location_lat != null && p.location_lng != null && p.location_radius)
      .map((p) => ({ p, d: distanceMeters(coords.latitude, coords.longitude, Number(p.location_lat), Number(p.location_lng)) }))
      .sort((a, b) => a.d - b.d);
    const inside = placed.filter((x) => x.d <= Number(x.p.location_radius));
    if (inside.length) return { projectId: String(inside[0].p.id), offsite: false };
    if (!placed.length) return { projectId: String(projects[0].id), offsite: false };
    return { projectId: String(placed[0].p.id), offsite: true };
  };

  const handleMark = async (kind: 'in' | 'out') => {
    // The Project is the one whose area you're standing in — for the In and
    // for the Out alike (they may be different Projects). With one Project
    // it's simply that one (the server still checks the distance).
    setWorking(kind);
    setMessage(null);
    // GPS awake from the tap on (the popup keeps it so while it is open).
    void warmUpGps();
    try {
      const coords = await getCurrentCoords();
      if (coords.mock) throw new Error(MOCK_LOCATION_MESSAGE);
      const at = placeOf(coords);
      setProjectId(at.projectId);
      setSubmitError(null);
      unansweredRef.current = null;
      setPending({ kind, coords, offsite: at.offsite });
    } catch (err: any) {
      void stopWarmGps();
      setMessage({ type: 'error', text: err.message || `Failed to check ${kind}` });
    } finally {
      setWorking(null);
    }
  };

  // Step 2: the user tapped Confirm on the map modal — this is the actual
  // check-in/check-out API call, still using the exact coords already shown
  // on the map (no second GPS read).
  const handleConfirmPending = async (remarks: string) => {
    if (!pending) return;
    const { kind, coords } = pending;
    const word = kind === 'in' ? 'In Time' : 'Out Time';
    setSubmitting(true);
    setSubmitError(null);
    setMessage(null);
    const done = (text: string) => {
      unansweredRef.current = null;
      setMessage({ type: 'success', text });
      setPending(null);
      // The times on the card; the punch is recorded whether or not this answers.
      void loadDay().catch(() => undefined);
    };
    // After a Submit without an answer: is the punch on record all the same?
    // true / false, or null when the server can't be asked either.
    const recordedAfterAll = async (): Promise<boolean | null> => {
      const lost = unansweredRef.current;
      if (!lost || lost.kind !== kind) return false;
      try {
        const r = await fetchJsonWithin(apiUrl('/api/attendance/day-status'), { headers: { Authorization: `Bearer ${token}` } }, PUNCH_CHECK_MS);
        if (!r.ok) return null;
        const now = r.data as DayStatus;
        const at = (d: DayStatus | null) => (kind === 'in' ? [d?.check_in_at, d?.pending_offsite?.in_at] : [d?.check_out_at, d?.pending_offsite?.out_at]);
        const was = at(lost.before);
        const found = at(now).some((v, i) => !!v && v !== was[i]);
        if (found) setStatus(now);
        return found;
      } catch {
        return null;
      }
    };
    try {
      let answer: { ok: boolean; status: number; data: any } | null = null;
      try {
        answer = await fetchJsonWithin(
          apiUrl(`/api/attendance/check-${kind}`),
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({
              project_id: Number(projectId),
              latitude: coords.latitude,
              longitude: coords.longitude,
              remarks: remarks || undefined,
              // From the APK's own fix (lib/attendanceFix.ts); the server refuses a mock one.
              ...(coords.mock !== undefined ? { mock: coords.mock } : {}),
              // How sure the phone was of this spot (metres) — kept with the punch.
              ...(coords.accuracy != null && Number.isFinite(coords.accuracy) ? { accuracy_m: Math.round(coords.accuracy) } : {}),
              ...(pending.offsite ? { offsite: true } : {})
            })
          },
          PUNCH_TIMEOUT_MS
        );
      } catch {
        // no connection, or no answer in time
      }
      if (!answer || answer.status >= 502) {
        if (!unansweredRef.current) unansweredRef.current = { kind, before: status };
        const recorded = await recordedAfterAll();
        if (recorded) return done(`Your ${word} is recorded.`);
        setSubmitError(
          recorded === false
            ? `No answer from the server — your ${word} is not recorded yet. Check your internet and tap Submit again.`
            : `No internet connection, so we can't tell if your ${word} was recorded. When you are back online, tap Submit again.`
        );
        return;
      }
      const data = answer.data;
      if (!answer.ok) {
        // "Already checked in" on the second tap: the first one had arrived.
        if (unansweredRef.current && (await recordedAfterAll())) return done(`Your ${word} is recorded.`);
        // Leave the map open so the user can see why (e.g. outside the radius)
        // and back out instead of losing their place.
        setSubmitError(data.error || `Your ${word} could not be recorded. Please try again.`);
        return;
      }
      if (data.pending !== undefined) {
        return done(
          data.pending
            ? `Sent for approval — your ${word} counts once it's approved. ${data.place || ''}`
            : `Recorded — ${data.place || 'off-site'}.`
        );
      }
      done(
        kind === 'in'
          ? `Checked in — ${data.distance_m}m from ${data.project_name}.`
          : data.updated
            ? `Out Time updated — ${data.distance_m}m from ${data.project_name}. It goes for approval again.`
            : `Checked out — ${data.distance_m}m from ${data.project_name}.`
      );
    } finally {
      setSubmitting(false);
    }
  };

  // Still waiting on the parent's Project list fetch — show a skeleton in the
  // exact same spot/shape the real card renders in, instead of nothing, so
  // this card is already in place on first paint like every other Dashboard
  // card and only its data (not the card itself) shows up a beat later.
  if (loading && projects.length === 0) {
    return (
      // Same shell as the real card below: tinted glass on mobile, plain
      // white card from md up (where it sits beside the other white cards).
      <div className="relative rounded-[24px] overflow-hidden border border-white/70 p-4 shadow-[0_8px_24px_-6px_rgba(15,23,42,0.15)] bg-gradient-to-br from-blue-200/80 via-white/40 to-indigo-100/60 md:bg-white md:from-transparent md:via-transparent md:to-transparent md:border-slate-200 md:rounded-2xl md:shadow-sm animate-pulse">
        <div className="flex items-center gap-2 mb-3">
          <div className="w-4 h-4 rounded bg-white/70 md:bg-slate-200" />
          <div className="h-4 w-28 bg-white/70 md:bg-slate-200 rounded-md" />
        </div>
        <div className="h-9 rounded-xl bg-white/70 md:bg-slate-100 mb-2" />
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-xl bg-white/70 border border-white/50 md:bg-slate-50 md:border-slate-100 h-14" />
          <div className="rounded-xl bg-white/70 border border-white/50 md:bg-slate-50 md:border-slate-100 h-14" />
        </div>
      </div>
    );
  }

  if (projects.length === 0) return null;

  const inParts = status?.check_in_at ? formatTimeParts(status.check_in_at as string) : null;
  const outParts = status?.check_out_at ? formatTimeParts(status.check_out_at as string) : null;
  const busy = working !== null || !!pending || loadingStatus;
  // The Out Time box itself gives the Out again (no "Set again" text).
  const canSetOutAgain = hasCheckedOut && !!outParts && !!status?.can_update_check_out && !busy;
  const setOutAgain = async () => {
    if (!canSetOutAgain || !outParts) return;
    const msg =
      status?.check_out_source === 'office'
        ? `Give your Out Time now? The office machine took ${outParts.time} ${outParts.meridiem} as your Out. That punch stays on record; the time you set now becomes your Out Time and goes for approval.`
        : `Give your Out Time again? ${outParts.time} ${outParts.meridiem} is replaced by the time you set now, and it goes for approval again.`;
    if (!(await confirmDialog(msg))) return;
    void handleMark('out');
  };

  const lateWarnings: { badge: string; text: string }[] = [];
  if (lateSummary?.policy) {
    const oneShort = (count: number, per: number) => per > 1 && count % per === per - 1;
    const per = Number(lateSummary.policy.lates_per_deduction_day) || 0;
    const xPer = Number(lateSummary.policy.extreme_lates_per_deduction_day) || 0;
    // Extreme = 0 in the Late Policy: Extreme Delay counts with the lates (lib/lateDeduction.ts).
    const combined = latesCombined(lateSummary.policy);
    const lates = (Number(lateSummary.late_count) || 0) + (combined ? Number(lateSummary.extreme_late_count) || 0 : 0);
    if (oneShort(lates, per)) {
      lateWarnings.push({
        badge: `${lates}/${per} late`,
        text: combined
          ? `${lates} lates this month (Delay and Extreme Delay together) — 1 more and a day's salary will be deducted (${per} lates = 1 day).`
          : `${lates} Delay this month — 1 more and a day's salary will be deducted (${per} Delay = 1 day).`
      });
    }
    if (oneShort(Number(lateSummary.extreme_late_count) || 0, xPer)) {
      lateWarnings.push({
        badge: `${lateSummary.extreme_late_count}/${xPer} extreme`,
        text: `${lateSummary.extreme_late_count} Extreme Delay this month — 1 more and a day's salary will be deducted (${xPer} Extreme Delay = 1 day).`
      });
    }
  }

  return (
    // Liquid glass on mobile, matching the rest of the mobile Dashboard's
    // cards; plain white from md up, because on the desktop Dashboard this
    // card sits in a grid beside plain-white ones (Today, This Month, My
    // Requests) and the tinted-glass treatment made that row read as three
    // unrelated designs pushed together.
    //
    // Blur (20px) is on for the web and the app alike; the inset highlight in
    // the shadow below (a bright top edge, same trick the floating action
    // buttons use) does most of the frosted look on this smooth background.
    //
    // Separately (see glass-mask-fix in index.css for the full story): this
    // card's own rounded gradient background was ALSO capable of losing
    // itself the same way on reload, blur or no blur — a much broader
    // Android/WebKit rounded-corner + translucent-background compositor bug,
    // not specific to backdrop-filter at all. glass-mask-fix below is the
    // actual fix for that.
    <div
      style={{ transform: 'translateZ(0)', WebkitTransform: 'translateZ(0)' }}
      className={`glass-mask-fix att-card relative rounded-[28px] overflow-hidden border border-white/70 p-4 bg-[radial-gradient(90%_70%_at_100%_100%,rgba(var(--g-accent-rgb,127,0,255),0.12)_0%,rgba(var(--g-accent-rgb,127,0,255),0)_70%),radial-gradient(70%_60%_at_0%_100%,rgba(167,90,255,0.09)_0%,rgba(167,90,255,0)_70%),linear-gradient(to_bottom,rgba(255,255,255,1)_0%,rgba(255,255,255,1)_25%,rgba(255,255,255,0.1)_100%)] shadow-[0_16px_40px_-10px_rgba(var(--g-accent-rgb,127,0,255),0.45),inset_0_1px_0_rgba(255,255,255,0.8),inset_0_-18px_36px_-18px_rgba(var(--g-accent-rgb,127,0,255),0.2)] transition-all md:bg-none md:bg-white md:border-slate-200 md:rounded-2xl md:shadow-sm backdrop-blur-[20px] backdrop-saturate-150 md:backdrop-blur-none md:backdrop-saturate-100`}
    >
      <AttendanceClockBg />
      {/* The inner tiles below (In Time/Out Time) keep their own bg-white/70
          — that opacity alone reads as a distinct panel even where a
          WebView skips the blur — with a light 8px blur on top. */}
      <h3 className="text-sm font-bold text-slate-900 mb-2 flex items-center gap-2 min-w-0">
        <UserCheck className="w-4 h-4 text-blue-600 shrink-0" />
        <span className="truncate">My Attendance</span>
        {projects.length === 1 && <span className="text-xs font-medium text-slate-500 truncate">— {projects[0].project_name}</span>}
      </h3>

      <div className="grid grid-cols-2 gap-2">
        {/* In Time — just the time itself, no "via Office/GPS" source line;
            extra padding so the text doesn't crowd its rounded corners.
            bg-white/70 (not the flatter /40 this used to be) reads as its
            own distinct tile even where backdrop-blur-lg doesn't render
            (Android WebView — see the note above), while staying low
            enough to keep some translucency instead of a flat opaque box. */}
        <div className={`relative rounded-xl px-4 py-3 border backdrop-blur-[8px] ${hasCheckedIn ? 'bg-blue-100/70 border-white/60' : 'bg-white/70 border-white/50'}`}>
          {lateWarnings.length > 0 && (
            <div className="absolute top-2 right-2 flex flex-col items-end gap-1">
              {lateWarnings.map((w) => (
                <span key={w.badge} role="status" title={w.text} aria-label={w.text} className="px-1.5 py-px rounded-full bg-rose-500 text-white text-[10px] font-bold leading-4 whitespace-nowrap">
                  {w.badge}
                </span>
              ))}
            </div>
          )}
          <div className="text-xs font-medium text-slate-500">In Time</div>
          {hasCheckedIn && inParts ? (
            <>
              <div className="mt-0.5 font-bold text-blue-700">
                <span className="text-base">{inParts.time}</span>{' '}
                <span className="text-[11px] align-middle">{inParts.meridiem}</span>
              </div>
              {placeLine(status?.check_in_source, status?.check_in_place)}
            </>
          ) : waiting?.in_at ? (
            <>
              <div className="mt-0.5 font-bold text-amber-700">
                <span className="text-base">{formatTimeParts(waiting.in_at).time}</span>{' '}
                <span className="text-[11px] align-middle">{formatTimeParts(waiting.in_at).meridiem}</span>
              </div>
              <div className="mt-0.5 text-[10.5px] leading-tight text-amber-700 font-semibold">Waiting for approval</div>
              <button
                type="button"
                onClick={() => handleMark('in')}
                disabled={busy}
                className="mt-1 flex items-center gap-1 text-[11px] font-bold text-blue-600 hover:text-blue-700 disabled:opacity-40 transition-colors"
              >
                {working === 'in' ? <Spinner size={12} /> : <Play className="w-3 h-3 fill-current" />}
                Check in here
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => handleMark('in')}
              disabled={busy}
              className="mt-0.5 flex items-center gap-1 text-xs font-bold text-blue-600 hover:text-blue-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              {working === 'in' ? <Spinner size={14} /> : <Play className="w-3.5 h-3.5 fill-current" />}
              Set Now
            </button>
          )}
        </div>

        {/* Out Time — same "time only" + extra padding/blur treatment as
            In Time above. */}
        {/* Gave it too early, or the office machine took a stray punch as
            the Out? The same day it can be given again
            (users.can_update_check_out — off unless ticked) by tapping this
            box; no "Set again" text, it asks first (confirmDialog). */}
        <div
          className={`rounded-xl px-4 py-3 border backdrop-blur-[8px] ${hasCheckedOut ? 'bg-blue-100/70 border-white/60' : 'bg-white/70 border-white/50'} ${
            canSetOutAgain ? 'cursor-pointer active:scale-[0.98] transition-transform' : ''
          }`}
          {...(canSetOutAgain
            ? {
                role: 'button',
                tabIndex: 0,
                'aria-label': 'Out Time — tap to give it again',
                onClick: setOutAgain,
                onKeyDown: (e: React.KeyboardEvent) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setOutAgain();
                  }
                }
              }
            : {})}
        >
          <div className="text-xs font-medium text-slate-500">Out Time</div>
          {!hasCheckedOut && waiting?.out_at ? (
            <>
              <div className="mt-0.5 font-bold text-amber-700">
                <span className="text-base">{formatTimeParts(waiting.out_at).time}</span>{' '}
                <span className="text-[11px] align-middle">{formatTimeParts(waiting.out_at).meridiem}</span>
              </div>
              <div className="mt-0.5 text-[10.5px] leading-tight text-amber-700 font-semibold">Waiting for approval</div>
            </>
          ) : hasCheckedOut && outParts ? (
            <>
              <div className="mt-0.5 font-bold text-blue-700">
                <span className="text-base">{outParts.time}</span>{' '}
                <span className="text-[11px] align-middle">{outParts.meridiem}</span>
              </div>
              {placeLine(status?.check_out_source, status?.check_out_place)}
              {working === 'out' && (
                <div className="mt-0.5">
                  <Spinner size={12} />
                </div>
              )}
            </>
          ) : (
            <button
              type="button"
              onClick={() => handleMark('out')}
              disabled={busy || !hasCheckedIn}
              className="mt-0.5 flex items-center gap-1 text-xs font-bold text-blue-600 hover:text-blue-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              {working === 'out' ? <Spinner size={14} /> : <Play className="w-3.5 h-3.5 fill-current" />}
              Set Now
            </button>
          )}
        </div>
      </div>

      {!loadingStatus && (
        <div className="mt-2 pt-2 border-t border-white/50 space-y-1 text-[11px] text-slate-500">
          {status?.night_shift && status.attendance_date && (
            <div className="flex items-center gap-1.5 font-semibold text-indigo-600" data-testid="night-shift-day">
              <Moon className="w-3 h-3" />
              Night shift of {new Date(`${status.attendance_date}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} — Out goes on this night
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <MapPin className="w-3 h-3" />
            {status?.check_in_at ? (
              <span>
                {status?.check_in_source === 'offsite'
                  ? 'In: off-site (approved)'
                  : status?.check_in_distance_m != null
                  ? `In ${status.check_in_distance_m}m from site`
                  : 'Checked in'}
                {status?.check_out_distance_m != null && status?.check_out_source === 'remote' ? ` · Out ${status.check_out_distance_m}m` : ''}
              </span>
            ) : waiting ? null : (
              <span>Not checked in today yet.</span>
            )}

            {waiting && (
              <span className="text-amber-700">
                Off-site · {waiting.in_place || waiting.out_place} —{' '}
                {status?.check_in_at && waiting.in_at ? 'waiting; if it is earlier than your In, the approver decides' : 'counts once approved'}
              </span>
            )}
            {waiting && (
              <button type="button" onClick={withdrawOffsite} disabled={busy} className="font-bold text-blue-600 hover:text-blue-700 disabled:opacity-40">
                Withdraw
              </button>
            )}
            {!!status?.check_in_at && <ApprovalBadge approval={status?.check_in_approval} />}
            {hasCheckedOut && <ApprovalBadge approval={status?.check_out_approval} />}
          </div>
          {relief.map((d) => (
            <div key={d.id} className="mt-2 rounded-2xl border border-indigo-200 bg-gradient-to-br from-indigo-50 to-white px-3.5 py-2.5 text-[13px] text-slate-700">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1 rounded-full bg-indigo-600 text-white px-2 py-0.5 text-[10px] font-bold">
                  <ShieldCheck className="w-3 h-3" /> RELIEF DUTY
                </span>
                <b className="text-slate-900">
                  {dayWord(d.date, d.start_time)} {hm12(d.start_time)} – {hm12(d.end_time)}
                </b>
              </div>
              <div className="mt-1">
                <b>{[d.site, d.post_name].filter(Boolean).join(' · ')}</b> · {d.shift_name}
              </div>
              <div className="mt-0.5 text-xs text-slate-500">
                {d.project_id
                  ? d.active
                    ? d.checked_in
                      ? `Checked in. Check Out here until ${hm12(d.end_time, 30)}.`
                      : `You can check in there now (until ${hm12(d.end_time, 30)}).`
                    : `You can check in there from ${hm12(d.start_time, -30)}.`
                  : 'Your site supervisor marks your attendance there.'}
              </div>
              {d.active && d.project_id && (
                <button
                  type="button"
                  onClick={() => void handleMark(d.checked_in ? 'out' : 'in')}
                  disabled={!!working}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-indigo-600 text-white px-3.5 py-1.5 text-xs font-bold disabled:opacity-50"
                >
                  {working ? <Spinner size={12} /> : <Play className="w-3 h-3" />} {d.checked_in ? 'Check Out' : 'Check In'} here
                </button>
              )}
            </div>
          ))}

          {status?.check_in_remarks && (
            <div className="pl-5 text-slate-500">
              <span className="font-medium text-slate-600">In remarks:</span> {status.check_in_remarks}
            </div>
          )}
          {status?.check_out_remarks && (
            <div className="pl-5 text-slate-500">
              <span className="font-medium text-slate-600">Out remarks:</span> {status.check_out_remarks}
            </div>
          )}
          {!!status?.check_out_update_count && status.check_out_first_at && (
            <div className="pl-5 text-slate-500">
              Out Time given again{status.check_out_update_count > 1 ? ` (${status.check_out_update_count} times)` : ''} — first was{' '}
              {formatTimeParts(status.check_out_first_at as string).time} {formatTimeParts(status.check_out_first_at as string).meridiem}
            </div>
          )}
        </div>
      )}

      {message && (
        <div
          className={`mt-2 flex items-center gap-2 text-xs px-3 py-2 rounded-xl ${
            message.type === 'success' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
          }`}
        >
          {message.type === 'success' ? <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> : <AlertTriangle className="w-3.5 h-3.5 shrink-0" />}
          <span>{message.text}</span>
        </div>
      )}

      {pending && selectedProject && (
        <Suspense fallback={null}>
        <AttendanceMapConfirm
          // A better fix that lands at another Project redraws the map for it.
          key={selectedProject.id}
          kind={pending.kind}
          offsite={!!pending.offsite}
          project={selectedProject}
          coords={pending.coords}
          submitting={submitting}
          error={submitError}
          token={token}
          onCancel={() => {
            if (submitting) return;
            setPending(null);
          }}
          onConfirm={handleConfirmPending}
          onCoordsChange={(coords) => {
            const at = placeOf(coords);
            setProjectId(at.projectId);
            setPending((p) => (p ? { ...p, coords, offsite: at.offsite } : p));
          }}
        />
        </Suspense>
      )}
    </div>
  );
};