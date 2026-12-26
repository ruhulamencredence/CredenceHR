/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, AlertTriangle, CheckCircle2, CalendarDays, UserCheck } from 'lucide-react';
import { LeaveType, LeaveBalance, LeaveApprover, LeaveCategory, LeaveCategoryPolicy, LeaveApplication } from '../types';
import { LeaveYearNote, type LeaveYearPart } from './LeaveYearNote';
import { apiUrl } from '../lib/api';
import { todayDateOnlyString, formatDate } from '../lib/formatDate';
import { useBackButtonClose } from '../lib/useBackButtonClose';
import { LeaveDurationCalendar } from './LeaveDurationCalendar';
import { Spinner } from './Spinner';

import { SearchSelect } from './Combobox';
import { personLabel } from '../lib/personLabel';
import { LeaveMedicalField, PickedLeaveFile, leaveFilesBody } from './LeaveMedicalFiles';
interface NewLeaveApplicationModalProps {
  token: string;
  // "Apply again" after a Withdraw: the form starts with that application's
  // details, and the new one is linked to it (replaces_id).
  initial?: LeaveApplication;
  onClose: () => void;
  onSubmitted: () => void;
}

const FIXED_LEAVE_TYPE_OPTIONS: { value: LeaveType; label: string }[] = [
  { value: 'casual', label: 'Casual Leave' },
  { value: 'sick', label: 'Sick Leave' },
  { value: 'without_pay', label: 'Leave Without Pay' }
];

// Calendar days between start/end (both "YYYY-MM-DD"), inclusive of both ends —
// e.g. the same day counts as 1, tomorrow makes it 2. Half Day knocks 0.5 off the
// total (floored at 0.5) rather than being its own separate calculation, since in
// practice Half Day is used to trim a single extra half-day off either end of an
// otherwise ordinary date range.
function calcDayCount(start: string, end: string, halfDay: boolean): number {
  if (!start || !end) return 0;
  const s = new Date(`${start}T00:00:00`);
  const e = new Date(`${end}T00:00:00`);
  const diff = Math.round((e.getTime() - s.getTime()) / (1000 * 60 * 60 * 24)) + 1;
  if (diff <= 0) return 0;
  return halfDay ? Math.max(0.5, diff - 0.5) : diff;
}

// "Self Service" -> "Leave Application" -> "Add New" — a from-scratch form matching
// the reference design: a Leave-balance + quick-toggle strip up top, Leave Type /
// Day Count / two more toggles in the middle row, a "Leave Duration" inline range
// calendar (see LeaveDurationCalendar) in place of separate Start/End Date inputs,
// then Purpose, and Apply Date (always today) in the footer next to Cancel/Submit
// Application. Same portal/shell/close-button/footer treatment as
// NewBillClaimModal (fixed backdrop + centered rounded-2xl card rendered via
// createPortal, flex-col body that scrolls independently of the header/footer)
// instead of the old sticky-header/sticky-footer scrolling div, so it behaves
// identically on the same Android WebViews that clipped NewBillClaimModal
// before that fix. See POST /api/leave-applications.
//
// Dynamic Approval Engine (Part 5) — this used to also have an Approver picker
// here (the applicant chose who'd review it). That's gone: routing through the
// Approval Template (Admin Panel -> Approvals -> Templates) is automatic, same
// as Conveyance/Timesheet. Reliever workflow — a Reliever picker IS still here
// (any account, required): the request sits waiting on that Reliever's own
// Approve/Reject FIRST, and only once they Approve does it move into the
// Template-driven Approval Workflow above. See GET /api/leave-applications/
// relievers and POST /api/leave-applications/:id/reliever-decision.
export const NewLeaveApplicationModal: React.FC<NewLeaveApplicationModalProps> = ({ token, initial, onClose, onSubmitted }) => {
  const today = todayDateOnlyString();
  const authHeaders = { Authorization: `Bearer ${token}` };

  const [balance, setBalance] = useState<LeaveBalance | null>(null);
  const [relievers, setRelievers] = useState<LeaveApprover[]>([]);
  // Custom Leave Categories (Leave Manage -> Set Balance in Bulk -> Add
  // Category) — GET /api/leave-categories, appended to the fixed 3 in the
  // Leave Type dropdown below so an account can apply against one just like
  // Casual/Sick/LWP. Any authenticated account can call this endpoint (see
  // its route comment), not just Leave Managers.
  const [categories, setCategories] = useState<LeaveCategory[]>([]);
  // Per-Leave-Category Policy (Leave Manage -> "Leave Policies") — drives
  // whether the Reliever field below is shown/required and the advance-notice
  // hint under Leave Duration. The server enforces the same rules regardless
  // (see POST /api/leave-applications), this is just so the form matches
  // what it will actually accept instead of surprising the applicant at submit.
  const [policies, setPolicies] = useState<LeaveCategoryPolicy[]>([]);
  const [loadingContext, setLoadingContext] = useState(true);

  const [leaveType, setLeaveType] = useState<string>(initial?.leave_type || '');
  const [startDate, setStartDate] = useState(initial ? String(initial.start_date).slice(0, 10) : today);
  const [endDate, setEndDate] = useState(initial ? String(initial.end_date).slice(0, 10) : today);
  const [isHalfDay, setIsHalfDay] = useState(!!initial?.is_half_day);
  const [includeExtraWorkDates, setIncludeExtraWorkDates] = useState(!!initial?.include_extra_work_dates);
  const [isForeignLeave, setIsForeignLeave] = useState(!!initial?.is_foreign_leave);
  const [purpose, setPurpose] = useState(initial?.purpose || '');
  const [relieverId, setRelieverId] = useState(initial?.reliever_id ? String(initial.reliever_id) : '');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useBackButtonClose(true, submitting ? () => {} : onClose);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoadingContext(true);
      try {
        // Balance strip reads from the "own balance only" endpoint — GET
        // /api/leave-balances/mine always returns a one-row array for the
        // logged-in account, even if that account also holds can_manage_leave
        // (Leave Manager) access, unlike the shared /api/leave-balances used
        // by the admin Leave Management screen.
        const balRes = await fetch(apiUrl('/api/leave-balances/mine'), { headers: authHeaders });
        if (!cancelled && balRes.ok) {
          const balRows = await balRes.json();
          setBalance(Array.isArray(balRows) && balRows.length > 0 ? balRows[0] : null);
        }
        // Reliever candidates — any other account, see GET
        // /api/leave-applications/relievers.
        const relRes = await fetch(apiUrl('/api/leave-applications/relievers'), { headers: authHeaders });
        if (!cancelled && relRes.ok) {
          const relRows = await relRes.json();
          setRelievers(Array.isArray(relRows) ? relRows : []);
        }
        // Custom Leave Categories — appended to the fixed 3 in the Leave
        // Type dropdown below.
        const catRes = await fetch(apiUrl('/api/leave-categories'), { headers: authHeaders });
        if (!cancelled && catRes.ok) {
          const catRows = await catRes.json();
          setCategories(Array.isArray(catRows) ? catRows : []);
        }
        const polRes = await fetch(apiUrl('/api/leave-policies'), { headers: authHeaders });
        if (!cancelled && polRes.ok) {
          const polRows = await polRes.json();
          setPolicies(Array.isArray(polRows) ? polRows : []);
        }
      } catch {
        // Offline/unreachable — balance strip just stays empty; the form
        // itself is still usable once connectivity returns.
      } finally {
        if (!cancelled) setLoadingContext(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const calendarDayCount = useMemo(() => calcDayCount(startDate, endDate, isHalfDay), [startDate, endDate, isHalfDay]);

  // Fixed 3 + every custom Leave Category (GET /api/leave-categories) —
  // what actually populates the Leave Type dropdown below. This is the fix:
  // a custom category used to only ever show up in "Set Balance in Bulk" and
  // the balance views (LeaveManage/MyLeave), never here, so there was no way
  // to actually apply for one.
  const leaveTypeOptions = useMemo(
    () => [
      ...FIXED_LEAVE_TYPE_OPTIONS,
      ...categories.map((c) => ({ value: c.key, label: c.label }))
    ],
    [categories]
  );

  // The balance this Leave Type spends from — same mapping the server uses
  // to decide which balance to deduct day_count from (leave_balances' fixed
  // column for the 3 built-in types, or this account's leave_category_balances
  // row for a custom category, surfaced here as LeaveBalance.custom_leaves).
  const availableBalance = useMemo(() => {
    if (!balance || !leaveType) return null;
    if (leaveType === 'casual') return balance.casual_leave;
    if (leaveType === 'sick') return balance.sick_leave;
    // Leave Without Pay has no limit (no balance to spend).
    if (leaveType === 'without_pay') return null;
    return balance.custom_leaves?.find((c) => c.key === leaveType)?.balance ?? 0;
  }, [balance, leaveType]);

  // Defaults match the seeded server-side behavior (Reliever required, no
  // other restriction) so the form never under-validates before this loads.
  const selectedPolicy = useMemo(
    () =>
      policies.find((p) => p.category_key === leaveType) || {
        category_key: leaveType,
        min_advance_notice_days: 0,
        reliever_required: true,
        max_consecutive_days: null,
        require_paid_leave_exhausted: false
      },
    [policies, leaveType]
  );

  // It also says which Leave Year the days come off and what is left there.
  // When this Leave Type's policy leaves weekends and holidays out, only the
  // server knows this person's calendar (branch group + Duty Roster), so the
  // Day Count comes from GET /api/leave-applications/day-count — the same
  // number the submit will deduct.
  const skipsOffDays = selectedPolicy.count_off_days === false;
  const countKey = `${leaveType}|${startDate}|${endDate}|${isHalfDay ? 1 : 0}`;
  const [workingCount, setWorkingCount] = useState<{ key: string; day_count: number; off_days: string[]; years: LeaveYearPart[]; problem: string | null } | null>(null);
  useEffect(() => {
    if (!leaveType || !startDate || !endDate || endDate < startDate) return;
    let cancelled = false;
    const t = window.setTimeout(async () => {
      try {
        const q = new URLSearchParams({ leave_type: leaveType, start_date: startDate, end_date: endDate, is_half_day: isHalfDay ? '1' : '0' });
        const res = await fetch(apiUrl(`/api/leave-applications/day-count?${q}`), { headers: authHeaders });
        const data = await res.json().catch(() => ({}));
        if (!cancelled && res.ok) setWorkingCount({ key: countKey, day_count: Number(data.day_count) || 0, off_days: Array.isArray(data.off_days) ? data.off_days : [], years: Array.isArray(data.years) ? data.years : [], problem: data.problem || null });
      } catch {
        // Offline — the submit still counts it on the server.
      }
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [countKey]);
  const countReady = !skipsOffDays || workingCount?.key === countKey;
  const dayCount = skipsOffDays ? (workingCount?.key === countKey ? workingCount.day_count : 0) : calendarDayCount;
  const skippedOffDays = skipsOffDays && workingCount?.key === countKey ? workingCount.off_days.length : 0;

  // Sick Leave, and a backdated application (starting before today), never
  // need a Reliever — there's no hand-over to arrange for either. Same rule
  // as POST /api/leave-applications.
  const isBackdated = !!startDate && startDate < today;
  const needsReliever = !!selectedPolicy.reliever_required && leaveType !== 'sick' && !isBackdated;

  // Medical certificate / prescription (Leave Policies): off, optional, or
  // needed from N days — the server checks the same.
  const [medicalFiles, setMedicalFiles] = useState<PickedLeaveFile[]>([]);
  const [medicalLater, setMedicalLater] = useState(false);
  const asksMedical = !!leaveType && (selectedPolicy.medical_file_mode || 'off') !== 'off';
  const medicalMinDays = selectedPolicy.medical_file_min_days || 1;
  const needsMedical = asksMedical && selectedPolicy.medical_file_mode === 'required' && dayCount >= medicalMinDays;
  const medicalMayWait = selectedPolicy.medical_file_allow_later !== false;

  const validate = (): string | null => {
    if (!leaveType) return 'Select a Leave Type.';
    if (!startDate || !endDate) return 'Start Date and End Date are required.';
    if (endDate < startDate) return "End Date can't be before Start Date.";
    if (!countReady) return 'Counting the days — try again in a moment.';
    if (dayCount <= 0) return skipsOffDays ? 'Every day you picked is a weekend or holiday, so no leave is needed for them.' : 'Day Count must be greater than 0.';
    if (selectedPolicy.min_advance_notice_days > 0) {
      const noticeDays = Math.round((new Date(`${startDate}T00:00:00`).getTime() - new Date(`${today}T00:00:00`).getTime()) / (1000 * 60 * 60 * 24));
      if (noticeDays < selectedPolicy.min_advance_notice_days) {
        return `${leaveTypeOptions.find((o) => o.value === leaveType)?.label || 'This Leave Type'} must be applied at least ${selectedPolicy.min_advance_notice_days} day${selectedPolicy.min_advance_notice_days === 1 ? '' : 's'} before the Start Date.`;
      }
    }
    if (selectedPolicy.max_consecutive_days !== null && dayCount > selectedPolicy.max_consecutive_days) {
      return `This Leave Type allows at most ${selectedPolicy.max_consecutive_days} consecutive day${selectedPolicy.max_consecutive_days === 1 ? '' : 's'} per application.`;
    }
    // The server knows which Leave Year the dates come off; it checks again on sending.
    if (workingCount?.key === countKey && workingCount.problem) return workingCount.problem;
    if (!purpose.trim()) return 'Purpose is required.';
    if (needsReliever && !relieverId) return 'Select a Reliever.';
    if (needsMedical && !medicalFiles.length && !(medicalMayWait && medicalLater)) {
      return medicalMayWait ? 'Add the medical certificate or prescription, or tick "I\'ll add it later".' : 'Add the medical certificate or prescription.';
    }
    return null;
  };

  // The error sits at the end of the form, below the fold on a short screen:
  // scroll to it, or Submit looks like it did nothing.
  const bodyRef = useRef<HTMLDivElement>(null);
  const showError = (message: string) => {
    setError(message);
    window.setTimeout(() => bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight, behavior: 'smooth' }), 50);
  };

  const handleSubmit = async () => {
    const validationError = validate();
    if (validationError) {
      showError(validationError);
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const res = await fetch(apiUrl('/api/leave-applications'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          leave_type: leaveType,
          start_date: startDate,
          end_date: endDate,
          day_count: dayCount,
          is_half_day: isHalfDay,
          include_extra_work_dates: includeExtraWorkDates,
          is_foreign_leave: isForeignLeave,
          purpose: purpose.trim(),
          reliever_id: needsReliever && relieverId ? Number(relieverId) : null,
          medical_files: asksMedical ? leaveFilesBody(medicalFiles) : [],
          medical_file_later: needsMedical && !medicalFiles.length && medicalLater,
          replaces_id: initial?.status === 'withdrawn' ? initial.id : null
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to submit Leave Application');
      onSubmitted();
    } catch (err: any) {
      showError(err.message || 'Failed to submit Leave Application');
    } finally {
      setSubmitting(false);
    }
  };

  // Rendered via a portal straight onto document.body, same as
  // NewBillClaimModal — this modal gets mounted deep inside UserPanel's
  // dashboard tree, which has an `overflow-hidden` ancestor. On a number of
  // Android WebViews a `position: fixed` element nested inside `overflow:
  // hidden` doesn't truly pin to the full device screen — it gets clipped to
  // that ancestor's box instead. Escaping to document.body via a portal
  // sidesteps that ancestor entirely.
  return createPortal(
    <div
      className="fixed inset-0 z-50 liquid-glass-backdrop flex items-center justify-center p-2 sm:p-4"
      style={{
        paddingTop: 'calc(var(--native-safe-area-inset-top, env(safe-area-inset-top, 0px)) + 0.5rem)',
        paddingBottom: 'calc(var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + 0.5rem)'
      }}
    >
      <div
        className="liquid-glass liquid-glass-in rounded-[32px] max-w-3xl w-full overflow-hidden flex flex-col"
        style={{ maxHeight: '100%' }}
      >
        <div className="p-5 border-b border-slate-200/70 flex items-center justify-between shrink-0">
          <div className="min-w-0">
            <h3 className="text-base font-bold text-slate-900">New Leave Application</h3>
            {initial?.status === 'withdrawn' && <p className="text-[11px] text-slate-500">Replaces your withdrawn application #{initial.id} — fix what was wrong and send.</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="liquid-glass-chip p-1.5 rounded-full text-slate-600 transition-colors disabled:opacity-40"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div ref={bodyRef} className="p-5 space-y-5 overflow-y-auto min-h-0">
          {/* Balance + quick-toggle strip */}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3 rounded-xl bg-slate-50 border border-slate-200">
            {loadingContext ? (
              <span className="flex items-center gap-1.5 text-xs text-slate-400">
                <Spinner size={14} /> Loading balance…
              </span>
            ) : (
              <>
                <span className="text-xs text-slate-600">
                  Casual Leave : <span className="font-bold text-slate-900">{balance ? balance.casual_leave : '—'}</span>
                </span>
                <span className="text-xs text-slate-600">
                  Sick Leave : <span className="font-bold text-slate-900">{balance ? balance.sick_leave : '—'}</span>
                </span>
                <span className="text-xs text-slate-600">
                  Leave Without Pay : <span className="font-bold text-slate-900">No limit</span>
                </span>
                {leaveType && !['casual', 'sick', 'without_pay'].includes(leaveType) && (
                  <span className="text-xs text-slate-600">
                    {leaveTypeOptions.find((o) => o.value === leaveType)?.label || 'Selected Category'} :{' '}
                    <span className="font-bold text-slate-900">{availableBalance ?? '—'}</span>
                  </span>
                )}
              </>
            )}
            <span className="flex-1" />
            <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
              <input type="checkbox" checked={isHalfDay} onChange={(e) => setIsHalfDay(e.target.checked)} className="w-3.5 h-3.5 rounded accent-blue-600" />
              Half Day
            </label>
          </div>

          {workingCount?.key === countKey && <LeaveYearNote years={workingCount.years} problem={workingCount.problem} />}

          {/* Leave Type / Day Count / extra toggles */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                Leave Type <span className="text-rose-500">*</span>
              </label>
              <select
                value={leaveType}
                onChange={(e) => setLeaveType(e.target.value)}
                className="w-full text-sm px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none"
              >
                <option value="">Select Type</option>
                {leaveTypeOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              {leaveType && selectedPolicy.require_paid_leave_exhausted && (
                <p className="text-[11px] text-amber-600 mt-1">
                  Only allowed once your Casual Leave and Sick Leave balances are both exhausted.
                </p>
              )}
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Day Count</label>
              <input
                type="text"
                readOnly
                value={dayCount > 0 ? dayCount : ''}
                placeholder={countReady ? '—' : '…'}
                className="w-full text-sm px-3 py-2.5 bg-slate-100 border border-slate-200 rounded-xl text-slate-600"
              />
              {skippedOffDays > 0 && (
                <p className="text-[11px] text-slate-500 mt-1">
                  {skippedOffDays} weekend/holiday day{skippedOffDays === 1 ? '' : 's'} inside not counted.
                </p>
              )}
            </div>
            <div className="flex flex-col justify-center gap-2 sm:pt-5">
              <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                <input type="checkbox" checked={includeExtraWorkDates} onChange={(e) => setIncludeExtraWorkDates(e.target.checked)} className="w-3.5 h-3.5 rounded accent-blue-600" />
                Include Extra Work Dates
              </label>
              <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                <input type="checkbox" checked={isForeignLeave} onChange={(e) => setIsForeignLeave(e.target.checked)} className="w-3.5 h-3.5 rounded accent-blue-600" />
                Foreign Leave Y/N
              </label>
            </div>
          </div>

          {/* Leave Duration — single inline range calendar replacing the old
              separate Start Date / End Date inputs. startDate/endDate stay
              exactly the same state this form already tracked (both default
              to today, single-day, until a range is picked). */}
          <div>
            <h4 className="text-sm font-bold text-slate-900">
              Leave Duration <span className="text-rose-500">*</span>
            </h4>
            <p className="text-xs text-slate-400 mb-2">Select Leave Duration</p>
            <LeaveDurationCalendar
              startDate={startDate}
              endDate={endDate}
              onChange={(s, e) => {
                setStartDate(s);
                setEndDate(e);
              }}
            />
            {leaveType && selectedPolicy.min_advance_notice_days > 0 && (
              <p className="text-[11px] text-amber-600 mt-1.5">
                Must be applied at least {selectedPolicy.min_advance_notice_days} day
                {selectedPolicy.min_advance_notice_days === 1 ? '' : 's'} before the Start Date.
              </p>
            )}
            {leaveType && selectedPolicy.max_consecutive_days !== null && (
              <p className="text-[11px] text-slate-400 mt-1">
                Max {selectedPolicy.max_consecutive_days} consecutive day{selectedPolicy.max_consecutive_days === 1 ? '' : 's'} per application for this Leave Type.
              </p>
            )}
          </div>

          {/* Reliever — per Leave Type Policy (Leave Manage -> "Leave
              Policies"); ANY account (GET /api/leave-applications/relievers).
              When required, the request sits waiting on this account's own
              Approve/Reject FIRST — only once they Approve does it move into
              the Template-driven Approval Workflow below. When this Leave
              Type's policy doesn't require one, the field is hidden entirely
              and the application skips straight to that Approval Workflow. */}
          {needsReliever && (
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                Reliever <span className="text-rose-500">*</span>
              </label>
              <SearchSelect
                value={relieverId}
                onChange={(e) => setRelieverId(e.target.value)}
                className="w-full text-sm px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none"
              >
                <option value="">Select Reliever</option>
                {relievers.map((r) => (
                  <option key={r.id} value={r.id}>{personLabel(r)}</option>
                ))}
              </SearchSelect>
              <p className="text-[11px] text-slate-400 mt-1">
                Whoever will cover your work while you're away — they review this first, before it goes to your approver(s).
              </p>
            </div>
          )}

          {/* Purpose — the Approver picker that used to sit next to this is
              gone (Part 5): routing through the Dynamic Approval Engine is
              automatic now, so there's nothing left for the applicant to
              pick there. Reliever above is a separate, still-manual pick. */}
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">
              Purpose <span className="text-rose-500">*</span>
            </label>
            <textarea
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              placeholder="Type here"
              rows={4}
              className="w-full text-sm px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blue-600 focus:outline-none resize-none"
            />
          </div>

          {asksMedical && (
            <LeaveMedicalField
              typeLabel={leaveTypeOptions.find((o) => o.value === leaveType)?.label || 'This Leave Type'}
              needed={needsMedical}
              minDays={medicalMinDays}
              allowLater={medicalMayWait}
              files={medicalFiles}
              onFiles={setMedicalFiles}
              later={medicalLater}
              onLater={setMedicalLater}
              disabled={submitting}
            />
          )}

          <div className="flex items-start gap-2 text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5">
            <UserCheck className="w-3.5 h-3.5 shrink-0 mt-0.5 text-blue-600" />
            <span>
              {needsReliever
                ? "Your Reliever reviews this first. Once they approve, it's routed automatically to your approver(s) — no need to pick anyone else."
                : selectedPolicy.reliever_required
                ? `No Reliever needed for ${leaveType === 'sick' ? 'Sick Leave' : 'a backdated application'} — it's routed automatically to your approver(s) once submitted.`
                : "This Leave Type doesn't require a Reliever — it's routed automatically to your approver(s) once submitted."}
            </span>
          </div>

          {error && (
            <div role="alert" className="flex items-center gap-2 text-xs px-3 py-2.5 rounded-xl bg-rose-50 text-rose-700">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="p-5 border-t border-slate-200/70 flex items-center justify-between gap-2 shrink-0">
          <span className="hidden sm:flex items-center gap-1.5 text-xs text-slate-500">
            <CalendarDays className="w-3.5 h-3.5" /> Apply Date: <span className="font-bold text-slate-800">{formatDate(today)}</span>
          </span>
          <div className="flex items-center gap-3 ml-auto">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-700 text-sm font-semibold rounded-xl border border-slate-200"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={submitting}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold rounded-xl text-sm transition-all shadow-sm"
            >
              {submitting ? <Spinner size={16} /> : <CheckCircle2 className="w-4 h-4" />}
              Submit Application
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};