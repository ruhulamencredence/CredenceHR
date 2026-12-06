/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useLiveRefresh } from '../lib/liveRefresh';
import React, { useEffect, useRef, useState } from 'react';
import { useLeaveCarve } from '../lib/leaveCarve';
import { useCachedState } from '../lib/screenCache';
import { CalendarDays } from 'lucide-react';
import { Lottie, useLottieJson } from './LazyLottie';
import { LeaveApplication, LeaveBalance } from '../types';
import { apiUrl, dedupedFetchJson } from '../lib/api';
const loadBeachAnimation = () => import('../assets/Beach.json');

interface LeaveSummaryCardProps {
  token: string;
  // Opens the full Review/Approved/Rejected page (LeaveReviewPage) — same
  // "tap the summary tile to drill into its own page" pattern the Conveyance
  // Bill Claim tile already uses, just triggered by tapping this card instead
  // of a Dashboard tile-menu icon.
  onOpen: () => void;
}

// One Leave Type as a ring: the days left inside it, "taken out of given" beside it.
const LeaveRing: React.FC<{ label: string; left: number; used: number; fmt: (n: number) => string }> = ({ label, left, used, fmt }) => {
  const given = left + used;
  const c = 2 * Math.PI * 17;
  const share = given > 0 ? Math.min(1, Math.max(0, left / given)) : 0;
  return (
    <div className="flex items-center gap-2.5 flex-1 min-w-0">
      <div className="relative w-[46px] h-[46px] shrink-0">
        <svg width="46" height="46" viewBox="0 0 46 46" aria-hidden="true">
          <circle cx="23" cy="23" r="17" fill="none" strokeWidth="6" style={{ stroke: 'rgba(var(--g-accent-rgb, 255, 103, 0), 0.2)' }} />
          <circle
            cx="23"
            cy="23"
            r="17"
            fill="none"
            stroke="#10b981"
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={c * (1 - share)}
            transform="rotate(-90 23 23)"
          />
        </svg>
        <div className="leave-num absolute inset-0 flex items-center justify-center text-[15px] font-extrabold text-slate-900">{fmt(left)}</div>
      </div>
      <div className="min-w-0">
        <div className="text-xs font-bold text-slate-800">{label}</div>
        <div className="text-[11px] leading-tight text-slate-500">
          {fmt(used)} taken
          <br />
          out of {fmt(given)}
        </div>
      </div>
    </div>
  );
};

// Dashboard-only compact version of the old all-in-one Leave Summary card:
// still every account's own Leave Applications (not Admin-gated, same data
// as "Self Service -> Leave Application"), but now trimmed down to just the
// violet header ("Leave Summary" + a decorative Lottie badge) and the Total
// Leave (Available/Used) strip. Submit Leave now lives only on
// LeaveReviewPage (opened via onOpen), so this card doesn't need its own
// "Submit Leave" button or <NewLeaveApplicationModal> anymore. The
// Review/Approved/Rejected tabs + list that used to sit inline here also
// live in LeaveReviewPage — mirrors how the Bill Claim tile
// summarizes on the Dashboard and opens its own dedicated page for the rest.
export const LeaveSummaryCard: React.FC<LeaveSummaryCardProps> = ({ token, onOpen }) => {
  // The coloured head is cut out around the leave card, with a thin gap (leaveCarve.ts).
  const headRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  useLeaveCarve(headRef, stripRef);
  const beachAnimation = useLottieJson(loadBeachAnimation);
  // The Total Leave strip's blur is on in the app too (half the old
  // strength: 20px), with glass-mask-fix + translateZ(0) keeping the strip
  // from dropping out on Android reloads.
  // Last numbers shown at once from this device (screenCache.ts), then refreshed.
  const [applications, setApplications] = useCachedState<LeaveApplication[]>('leave-apps', []);
  const [balance, setBalance] = useCachedState<LeaveBalance | null>('leave-balance', null);

// Live refresh: reload when a request changes (src/lib/liveRefresh.ts).
useLiveRefresh(() => load());
  const load = async () => {
    try {
      // This card mounts twice on every Dashboard load (mobile + desktop
      // copies, see UserPanel.tsx) — dedupedFetchJson means only one of the
      // two actually hits the network.
      const [apps, rows] = await Promise.all([
        dedupedFetchJson(apiUrl('/api/leave-applications/mine'), token),
        dedupedFetchJson(apiUrl('/api/leave-balances/mine'), token)
      ]);
      if (apps) setApplications(apps);
      if (rows) setBalance(Array.isArray(rows) && rows.length > 0 ? rows[0] : null);
    } catch {
      // Offline/unreachable — the card just shows whatever it already had (or
      // stays empty).
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Per Leave Type (Casual, Sick): Given = what the year gave (left + taken),
  // Enjoyed = this year's leave not rejected (pending included, since day_count
  // comes off the balance when it is submitted), Left = the balance now
  // (rejections already refund their day_count server-side). Only this year's
  // leave counts (the period shown on the card). Leave Without Pay is not a
  // balance to spend, so it is left out; it is in the bottom line's tooltip.
  // The Leave Year (Year Settings, e.g. 26 Dec – 25 Dec); cancelled leave isn't taken.
  const ly = balance?.leave_year || { start: `${new Date().getFullYear()}-01-01`, end: `${new Date().getFullYear()}-12-31`, label: new Date().getFullYear() };
  const inLy = (d: unknown) => String(d || '').slice(0, 10) >= ly.start && String(d || '').slice(0, 10) <= ly.end;
  const thisYear = applications.filter((a) => (a.status === 'pending' || a.status === 'approved') && inLy(a.start_date));
  const periodText = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const takenOf = (type: string) => thisYear.filter((a) => a.leave_type === type).reduce((sum, a) => sum + a.day_count, 0);
  const casualLeft = balance ? balance.casual_leave : 0;
  const sickLeft = balance ? balance.sick_leave : 0;
  const casualUsed = takenOf('casual');
  const sickUsed = takenOf('sick');
  const withoutPay = takenOf('without_pay');
  const available = casualLeft + sickLeft;
  const enjoyed = casualUsed + sickUsed;
  const fmt = (n: number) => String(Math.round(n * 10) / 10);

  return (
    <>
      <div
        role="button"
        tabIndex={0}
        onClick={onOpen}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') onOpen();
        }}
        // Liquid glass on mobile like the rest of that Dashboard; plain white
        // from md up so it matches the other cards in the desktop Dashboard
        // grid (see the same note on AttendanceCard). The violet header
        // inside stays either way — that's this card's own identity, not the
        // mobile surface treatment.
        className="glass-mask-fix leave-card relative rounded-[28px] overflow-hidden border border-white/70 shadow-[0_8px_24px_-6px_rgba(15,23,42,0.15)] bg-gradient-to-br from-violet-100/70 via-white/50 to-indigo-50/40 text-left cursor-pointer hover:shadow-lg hover:border-white transition-all md:bg-white md:from-transparent md:via-transparent md:to-transparent md:border-slate-200 md:rounded-2xl md:shadow-sm"
      >
      {/* No backdrop-blur on this outer shell (there used to be one, split
          onto its own absolutely-positioned -z-10 child layer to work
          around an Android compositor gap) — confirmed on real hardware
          that this device's WebView doesn't render backdrop-filter at all,
          so that layer was dead weight, and the negative-z-index child was
          the likely cause of a separate bug where the card's background
          would render correctly on first paint and then disappear after a
          reload.
          That reload bug, it turns out, wasn't really about the -z-10 child
          at all — it's a broader Android/WebKit rounded-corner +
          translucent-background compositor bug (see glass-mask-fix in
          index.css), and it can hit this shell's own rounded gradient
          background too, blur or no blur, hence glass-mask-fix being
          applied here as well now. The "Total Leave" strip below doesn't
          depend on blur to read as a distinct panel — see the note on it
          further down. */}
      {/* Violet gradient header — same drop-notch corner treatment as the
          mobile Dashboard banner (rounded-b on this card's own top instead,
          since it sits inline among other cards rather than at the very top
          of the screen). Submit Leave now lives on LeaveReviewPage only, so
          this header is just the title/subtitle plus a decorative Lottie
          badge in the top-right corner (pointer-events-none — purely
          visual, so it never blocks the card's onOpen tap target). */}
      {/* Dark Glass: the header's colour band gives way to a soft orange
          glow from the top-right corner and a thin orange line along the top
          edge (.leave-card in index.css). Light and plain Dark keep the band. */}
      <div className="leave-glow" aria-hidden="true" />
      <div ref={headRef} className="leave-head relative px-5 pt-5 pb-6 sm:px-6 text-white" style={{ background: 'var(--g-gradient)' }}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-bold flex items-center gap-2">
              <CalendarDays className="w-4 h-4" /> Leave Summary
            </h3>
            <p className="text-xs text-white/70 mt-0.5">Period {periodText(ly.start)} – {periodText(ly.end)}</p>
          </div>
          <div className="shrink-0 w-20 h-20 -mt-2 -mr-1 pointer-events-none">
            {beachAnimation && <Lottie src={beachAnimation} autoplay loop className="w-full h-full" />}
          </div>
        </div>
      </div>

      {/* Total Leave strip — overlaps the header the same way AttendanceCard
          overlaps the Dashboard banner, so this reads as one connected card.
          backdrop-blur-xl is close to invisible here on its own, since the
          violet header right behind this strip is a flat gradient with no
          texture to blur — the bright inset top-edge highlight below (same
          trick the floating action buttons use) is what mainly sells
          "glass" on this screen. bg-white/75: /50 read as a washed-out
          purple smear (no separation from the header); /95 swung the other
          way — flat opaque white, no glass feel. /75 is the middle ground.
          The blur (20px) is on in the app as well as the web.
          glass-mask-fix (index.css) covers the broader version of that same
          bug for this strip's own rounded translucent background,
          independent of whether blur is present at all. */}
      <div className="relative px-5 sm:px-6 -mt-4 pb-5">
        <div
          style={{ transform: 'translateZ(0)', WebkitTransform: 'translateZ(0)' }}
          ref={stripRef}
          className={`glass-mask-fix bg-[radial-gradient(90%_70%_at_100%_100%,rgba(var(--g-accent-rgb,127,0,255),0.12)_0%,rgba(var(--g-accent-rgb,127,0,255),0)_70%),radial-gradient(70%_60%_at_0%_100%,rgba(167,90,255,0.09)_0%,rgba(167,90,255,0)_70%),linear-gradient(to_bottom,rgba(255,255,255,1)_0%,rgba(255,255,255,1)_25%,rgba(255,255,255,0.1)_100%)] border border-white/70 rounded-[28px] px-5 py-2.5 shadow-[0_16px_40px_-10px_rgba(var(--g-accent-rgb,127,0,255),0.45),inset_0_1px_0_rgba(255,255,255,0.8),inset_0_-18px_36px_-18px_rgba(var(--g-accent-rgb,127,0,255),0.2)] md:bg-none md:bg-white/75 md:border-white/60 md:rounded-2xl md:shadow-[0_8px_24px_-6px_rgba(15,23,42,0.15),inset_0_1px_0_rgba(255,255,255,0.6)] backdrop-blur-[20px] backdrop-saturate-150 md:backdrop-blur-xl md:backdrop-saturate-100`}
        >
          <div className="flex gap-3 mt-0.5">
            <LeaveRing label="Casual" left={casualLeft} used={casualUsed} fmt={fmt} />
            <LeaveRing label="Sick" left={sickLeft} used={sickUsed} fmt={fmt} />
          </div>
          <p
            className="text-[11px] text-slate-500 mt-1"
            title={withoutPay > 0 ? `Without pay ${fmt(withoutPay)} this year (not counted)` : undefined}
          >
            <b className="text-emerald-600">{fmt(available)}</b> available in all · {fmt(enjoyed)} taken
          </p>
        </div>
      </div>
      </div>
    </>
  );
};