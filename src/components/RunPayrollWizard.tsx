/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Payroll -> Run Payroll — "পে-রোল প্রসেসিং পেজ", a 5-step wizard:
//   1. Select Month & Year
//   2. Attendance & Leave Sync — review/edit each employee's Present/Absent/
//      Leave days for the month, auto-filled where attendance data exists
//      (GET /api/payroll/wizard/attendance-summary).
//   3. Adjustments — manual Bonus/Incentive, Overtime, and Fine (Other
//      Deduction) per employee for this run.
//   4. Preview & Calculate — final breakdown per employee
//      (POST /api/payroll/generate-preview), nothing written yet.
//   5. Submit — commits every row in one batch (POST /api/payroll/generate-bulk).
//
// Same visual language as the rest of the Payroll module (card shell, table
// styling, Spinner, money()) so it drops in as a full-screen modal over
// PayrollModule.tsx.

import { lateDeductions, latesCombined } from '../lib/lateDeduction';
import { maskMoney } from '../lib/payrollAmounts';
import React, { useEffect, useMemo, useState } from 'react';
import { X, ChevronRight, ChevronLeft, RefreshCw, CheckCircle2, AlertTriangle, Info, Clock, Undo2, Search, Paperclip, Download } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { Spinner } from './Spinner';
import { LoadingBlock } from './LoadingBlock';
import { SearchSelect } from './Combobox';
import { PagerBar } from './PagerBar';
import { DeptHeaderRow, GroupByBar, NO_DEPARTMENT, statsText, useDeptGrouping } from './DeptGroupRows';
import { downloadAttendanceExcel, downloadAttendancePdf, PAY_BASIS, SHEETS, type SheetKey, type SheetRow } from '../lib/attendanceSheetExport';

interface RunPayrollWizardProps {
  token: string;
  initialMonthYear: string;
  // HR / Accounts split (PayrollRunDrafts.ts): canPrepare = HR's "Payroll"
  // layer (steps 1–2, then Submit to Accounts); canCalculate = Accounts'
  // "Run Payroll — Adjustments, Calculate & Submit" (steps 3–5 on the month
  // HR submitted). Both (Superadmin) = the whole wizard as before.
  canPrepare?: boolean;
  canCalculate?: boolean;
  onClose: () => void;
  onCompleted: () => void;
}

// The month as HR submitted it (GET /api/payroll/run-drafts/:month).
interface RunDraft {
  month_year: string;
  // review = with the HR Director / MD (days-first order).
  status: 'submitted' | 'returned' | 'done' | 'review';
  employee_count: number;
  submitted_by_name: string | null;
  submitted_at: string | null;
  returned_by_name: string | null;
  return_note: string | null;
  employees: {
    employee_id: number;
    total_working_days: number;
    present_days: number;
    absent_days: number;
    leave_days: number;
    lwp_days: number;
    late_count: number;
    late_deduction_days: number;
    extreme_late_count: number;
    extreme_late_deduction_days: number;
    weekly_holidays?: number;
    govt_holidays?: number;
    cl_days?: number;
    sl_days?: number;
    other_leave_days?: number;
    remarks?: string;
  }[];
}

interface WizardRow {
  employee_id: number;
  employee_code: string | null;
  employee_name: string;
  department: string | null;
  designation: string | null;
  total_working_days: number;
  present_days: number;
  absent_days: number;
  leave_days: number;
  lwp_days: number;
  late_count: number;
  late_deduction_days: number;
  extreme_late_count: number;
  extreme_late_deduction_days: number;
  overtime_hours: number;
  // Entered per hour; overtime_amount is the total (hours x rate) that is paid.
  overtime_rate: number;
  overtime_amount: number;
  bonus_amount: number;
  other_deduction: number;
  remarks: string;
  // Attendance Sheet (step 2): the paper sheet's own columns.
  weekly_holidays: number;
  govt_holidays: number;
  cl_days: number;
  sl_days: number;
  other_leave_days: number;
  sheet?: SheetKey;
  site?: string | null;
  fixed_salary?: boolean;
  no_late_cut?: boolean;
  has_attendance_data: boolean;
  has_salary_structure: boolean;
  already_generated: boolean;
  included: boolean;
  pending_bonus_amount?: number;
  // Overtime approved in OT Approval (OvertimeRoutes.ts) — filled in by
  // itself; a change needs a reason (kept with the run).
  ot_from_approval?: boolean;
  ot_pending?: number;
  ot_src_hours: number;
  ot_src_amount: number;
  ot_src_rate: number;
  ot_normal_minutes?: number;
  ot_off_minutes?: number;
  ot_change_reason: string;
}

// One Bank/MFS disbursement line of an employee's Payment split (Admin Panel
// -> Employees -> Edit -> Payment tab), pre-computed server-side against this
// employee's Net Salary for this run — see buildPaymentSplit in
// PayrollRoutes.ts. Empty/absent for an employee with no split configured,
// who's paid via this wizard's single Payment Method dropdown instead.
interface PaymentSplitLine {
  account_type: 'bank' | 'mfs' | 'cash';
  account_label: string;
  bank_name: string | null;
  branch_name: string | null;
  provider: string | null;
  account_number: string;
  percentage: number;
  amount: number;
}

interface PreviewResult {
  employee_id: number;
  error?: string;
  already_generated?: boolean;
  basic_amount?: number;
  allowances_earned?: number;
  overtime_amount?: number;
  bonus_amount?: number;
  gross_earned?: number;
  absent_deduction?: number;
  late_deduction_days?: number;
  late_deduction_amount?: number;
  tax_deduction?: number;
  pf_deduction?: number;
  advance_deduction?: number;
  other_deduction?: number;
  total_deduction?: number;
  net_salary?: number;
  payment_split?: PaymentSplitLine[];
  // Allowance & Adjustment lines this run will carry.
  pay_lines?: { name: string; kind: 'earning' | 'deduction'; amount: number }[];
}

interface SubmitResult {
  employee_id: number;
  success: boolean;
  net_salary?: number;
  error?: string;
}

const STEPS = ['Select Month', 'Attendance & Leave', 'Adjustments', 'Preview & Calculate', 'Submit'];

const money = maskMoney((n: number | null | undefined) =>
  `৳${(Number(n) || 0).toLocaleString('en-BD', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

const monthLabel = (my: string) => {
  const [y, m] = my.split('-').map(Number);
  if (!y || !m) return my;
  return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
};

// "09:00:00" + 10 -> "9:10 AM" — used to spell out the actual late-cutoff
// clock time next to the raw shift-start/grace numbers.
const addMinutesToTime = (time: string, minutes: number) => {
  const [h, m] = String(time || '09:00:00').split(':').map(Number);
  const total = h * 60 + m + Number(minutes || 0);
  const hh = Math.floor((total % 1440) / 60);
  const mm = total % 60;
  const period = hh >= 12 ? 'PM' : 'AM';
  const hour12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${hour12}:${String(mm).padStart(2, '0')} ${period}`;
};

const dateLabel = (iso: string) => {
  const d = new Date(iso + 'T00:00:00');
  return d.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short' });
};

export const RunPayrollWizard: React.FC<RunPayrollWizardProps> = ({ token, initialMonthYear, canPrepare = true, canCalculate = true, onClose, onCompleted }) => {
  const authHeaders = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
  // HR only: steps 1–2 then Submit to Accounts. Accounts only: steps 3–5.
  const prepOnly = canPrepare && !canCalculate;
  const calcOnly = canCalculate && !canPrepare;
  const split = prepOnly || calcOnly;
  const [draft, setDraft] = useState<RunDraft | null>(null);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [sendingDraft, setSendingDraft] = useState(false);
  const [draftError, setDraftError] = useState('');
  const [draftSent, setDraftSent] = useState(false);
  const [showReturn, setShowReturn] = useState(false);
  const [returnNote, setReturnNote] = useState('');
  const [returned, setReturned] = useState(false);
  // Days-first order (8 Dec 2026): where the month is in Payroll → Approval —
  // HR's days go to the HR Director (or, after the MD's changes, to Accounts).
  const [stage, setStage] = useState<{ flow: 'days' | 'old'; status: string } | null>(null);
  const [sentTo, setSentTo] = useState<'accounts' | 'hrd'>('accounts');

  const [step, setStep] = useState(1);
  const [monthYear, setMonthYear] = useState(initialMonthYear);
  const [rows, setRows] = useState<WizardRow[]>([]);
  const [loadingSummary, setLoadingSummary] = useState(false);
  // OT still waiting for approval this salary month (OT Approval).
  const [otPendingTotal, setOtPendingTotal] = useState(0);
  const [summaryError, setSummaryError] = useState('');

  const [previewResults, setPreviewResults] = useState<Map<number, PreviewResult>>(new Map());
  const [calculating, setCalculating] = useState(false);
  const [previewError, setPreviewError] = useState('');

  const [latePolicy, setLatePolicy] = useState<{
    shift_start_time: string;
    grace_minutes: number;
    lates_per_deduction_day: number;
    extreme_grace_minutes: number;
    extreme_lates_per_deduction_day: number;
  } | null>(null);
  const [viewingLateFor, setViewingLateFor] = useState<WizardRow | null>(null);
  // The salary month's own dates (Salary Setup -> Salary Month), e.g.
  // 26 Aug – 25 Sep for September with a 26th start.
  const [period, setPeriod] = useState<{ start: string; end: string } | null>(null);
  const [daysInMonth, setDaysInMonth] = useState(30);
  const [attSheet, setAttSheet] = useState<SheetKey>('head_office');
  const [exporting, setExporting] = useState<'' | 'excel' | 'pdf'>('');

  const [paymentMethod, setPaymentMethod] = useState('Bank Transfer');
  const [submitting, setSubmitting] = useState(false);
  const [submitResults, setSubmitResults] = useState<SubmitResult[] | null>(null);
  const [submitError, setSubmitError] = useState('');

  useEffect(() => {
    let alive = true;
    fetch(apiUrl(`/api/payroll/approval/${monthYear}`), { headers: authHeaders })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => alive && setStage(d ? { flow: d.flow === 'days' ? 'days' : 'old', status: String(d.status || 'draft') } : null))
      .catch(() => alive && setStage(null));
    return () => {
      alive = false;
    };
  }, [monthYear, authHeaders, draftSent]);
  const loadDraft = async (month: string): Promise<RunDraft | null> => {
    try {
      const res = await fetch(apiUrl(`/api/payroll/run-drafts/${month}`), { headers: authHeaders });
      const d = res.ok ? await res.json() : null;
      setDraft(d || null);
      return d || null;
    } catch {
      setDraft(null);
      return null;
    } finally {
      setDraftLoaded(true);
    }
  };

  // HR's submitted days over the freshly loaded month: only the people HR
  // included, with HR's numbers (Accounts sees them read-only).
  const withDraft = (list: WizardRow[], d: RunDraft | null): WizardRow[] => {
    if (!d || !Array.isArray(d.employees) || d.employees.length === 0) return list;
    const byId = new Map(d.employees.map((e) => [Number(e.employee_id), e]));
    return list.map((r) => {
      const e = byId.get(r.employee_id);
      if (!e) return { ...r, included: false };
      return {
        ...r,
        included: selectable(r),
        total_working_days: e.total_working_days,
        present_days: e.present_days,
        absent_days: e.absent_days,
        leave_days: e.leave_days,
        lwp_days: e.lwp_days,
        late_count: e.late_count,
        late_deduction_days: e.late_deduction_days,
        extreme_late_count: e.extreme_late_count,
        extreme_late_deduction_days: e.extreme_late_deduction_days,
        weekly_holidays: e.weekly_holidays ?? r.weekly_holidays,
        govt_holidays: e.govt_holidays ?? r.govt_holidays,
        cl_days: e.cl_days ?? r.cl_days,
        sl_days: e.sl_days ?? r.sl_days,
        other_leave_days: e.other_leave_days ?? r.other_leave_days,
        remarks: e.remarks ?? r.remarks
      };
    });
  };

  const fetchSummary = async (overlay?: RunDraft | null) => {
    setLoadingSummary(true);
    setSummaryError('');
    try {
      const res = await fetch(apiUrl(`/api/payroll/wizard/attendance-summary?month_year=${monthYear}`), { headers: authHeaders });
      const data = await res.json();
      if (!res.ok) {
        setSummaryError(data.error || 'Failed to load attendance summary.');
        return;
      }
      setLatePolicy(data.late_policy || null);
      setOtPendingTotal(Number(data.ot_pending_total) || 0);
      setPeriod(data.period_start && data.period_end ? { start: data.period_start, end: data.period_end } : null);
      setDaysInMonth(Number(data.days_in_month) || 30);
      const loaded: WizardRow[] = (data.employees || []).map((e: any) => ({
          ...e,
          overtime_hours: Number(e.overtime_hours) || 0,
          overtime_rate: Number(e.overtime_rate) || 0,
          overtime_amount: Number(e.overtime_amount) || 0,
          ot_src_hours: Number(e.overtime_hours) || 0,
          ot_src_amount: Number(e.overtime_amount) || 0,
          ot_src_rate: Number(e.overtime_rate) || 0,
          ot_change_reason: '',
          // Pre-filled from any bonus staged earlier via Bonus & Incentive
          // -> "Stage" (POST /api/payroll/pending-bonuses) for an employee
          // who had no run yet for this month — still editable here, and
          // consumed server-side once this run is actually generated.
          bonus_amount: Number(e.pending_bonus_amount) || 0,
          other_deduction: 0,
          weekly_holidays: Number(e.weekly_holidays) || 0,
          govt_holidays: Number(e.govt_holidays) || 0,
          cl_days: Number(e.cl_days) || 0,
          sl_days: Number(e.sl_days) || 0,
          other_leave_days: Number(e.other_leave_days) || 0,
          remarks: '',
          included: e.has_salary_structure && !e.already_generated
        }));
      setRows(overlay ? withDraft(loaded, overlay) : loaded);
    } catch {
      setSummaryError('Failed to load attendance summary.');
    } finally {
      setLoadingSummary(false);
    }
  };

  const goToStep2 = async () => {
    setStep(2);
    // HR sees what they submitted before (or what Accounts returned).
    const d = split ? await loadDraft(monthYear) : null;
    await fetchSummary(d && d.status !== 'done' ? d : null);
  };

  // Accounts: open the month HR submitted at step 3.
  const openSubmitted = async () => {
    const d = await loadDraft(monthYear);
    if (!d || d.status !== 'submitted') return;
    setStep(3);
    await fetchSummary(d);
  };
  useEffect(() => {
    if (calcOnly) void openSubmitted();
    // HR: a month Accounts returned opens on its days, with Accounts' note.
    if (prepOnly)
      void loadDraft(monthYear).then((d) => {
        if (d?.status === 'returned') void goToStep2();
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // HR: Submit to Accounts (steps 1–2 done).
  const sendToAccounts = async () => {
    setSendingDraft(true);
    setDraftError('');
    try {
      const res = await fetch(apiUrl('/api/payroll/run-drafts'), {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          month_year: monthYear,
          employees: includedRows.map((r) => ({
            employee_id: r.employee_id,
            total_working_days: r.total_working_days,
            present_days: r.present_days,
            absent_days: r.absent_days,
            leave_days: r.leave_days,
            lwp_days: r.lwp_days,
            late_count: r.late_count,
            late_deduction_days: r.late_deduction_days,
            extreme_late_count: r.extreme_late_count,
            extreme_late_deduction_days: r.extreme_late_deduction_days,
            weekly_holidays: r.weekly_holidays,
            govt_holidays: r.govt_holidays,
            cl_days: r.cl_days,
            sl_days: r.sl_days,
            other_leave_days: r.other_leave_days,
            remarks: r.remarks
          }))
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setDraftError(data.error || 'Could not submit to Accounts.');
        return;
      }
      setSentTo(data.status === 'days_hrd' ? 'hrd' : 'accounts');
      setDraftSent(true);
      onCompleted();
    } catch {
      setDraftError('Could not submit to Accounts.');
    } finally {
      setSendingDraft(false);
    }
  };

  // Accounts: send the month back to HR with a note.
  const returnToHr = async () => {
    setSendingDraft(true);
    setDraftError('');
    try {
      const res = await fetch(apiUrl(`/api/payroll/run-drafts/${monthYear}/return`), {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: returnNote })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setDraftError(data.error || 'Could not return it to HR.');
        return;
      }
      setShowReturn(false);
      setReturned(true);
      onCompleted();
    } catch {
      setDraftError('Could not return it to HR.');
    } finally {
      setSendingDraft(false);
    }
  };

  const updateRow = (employeeId: number, patch: Partial<WizardRow>) => {
    setRows((prev) => prev.map((r) => (r.employee_id === employeeId ? { ...r, ...patch } : r)));
  };

  const includedRows = rows.filter((r) => r.included);

  // Steps 2–4: find people by name / Employee ID / designation / department
  // and narrow to one Department. Only what is shown changes — every included
  // employee is still calculated and submitted.
  const [search, setSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const departments = useMemo(() => [...new Set(rows.map((r) => r.department || '').filter(Boolean))].sort((a, b) => a.localeCompare(b)), [rows]);
  const filtering = !!search.trim() || !!deptFilter;
  const matchesFilter = (r: WizardRow) => {
    if (deptFilter && (r.department || '') !== deptFilter) return false;
    const q = search.trim().toLowerCase();
    return !q || [r.employee_name, r.employee_code, r.designation, r.department].some((t) => (t || '').toLowerCase().includes(q));
  };
  const shownRows = rows.filter(matchesFilter);
  const shownIncluded = includedRows.filter(matchesFilter);
  const selectable = (r: WizardRow) => r.has_salary_structure && !r.already_generated;
  const shownSelectable = shownRows.filter(selectable);
  const shownSelected = shownSelectable.filter((r) => r.included).length;
  // Step 2 Department by Department, like Admin Panel -> Users: an orange
  // header per Department (its counts, a checkbox for its people), foldable.
  const attGrouping = useDeptGrouping('run-payroll-attendance');
  // Step 2 is the company's Attendance Sheet: Head Office (by Department),
  // Project and Security (by site), each with its own columns — one Submit.
  const sheetOf = (r: WizardRow): SheetKey => r.sheet || 'head_office';
  const groupKey = (r: WizardRow) => ((sheetOf(r) === 'head_office' ? r.department : r.site || r.department) || '').trim();
  const lateDaysOf = (r: WizardRow) => (r.fixed_salary || r.no_late_cut ? 0 : r.late_deduction_days + r.extreme_late_deduction_days);
  const payableDays = (r: WizardRow) => (r.fixed_salary ? PAY_BASIS : Math.max(0, PAY_BASIS - r.absent_days - r.lwp_days - lateDaysOf(r)));
  const daysSum = (r: WizardRow) => r.present_days + r.weekly_holidays + r.govt_holidays + r.leave_days + r.absent_days + r.lwp_days;
  const daysAddUp = (r: WizardRow) => !!r.fixed_salary || daysSum(r) === daysInMonth;
  const badRows = includedRows.filter((r) => !daysAddUp(r));
  const badBySheet = SHEETS.reduce((m, s) => ({ ...m, [s.key]: badRows.filter((r) => sheetOf(r) === s.key).length }), {} as Record<SheetKey, number>);
  const attShown = shownRows.filter((r) => sheetOf(r) === attSheet);
  const attSelectable = attShown.filter(selectable);
  const attSelected = attSelectable.filter((r) => r.included).length;
  const attRows = attGrouping.grouped
    ? [...attShown].sort((a, b) => (groupKey(a) ? 0 : 1) - (groupKey(b) ? 0 : 1) || groupKey(a).localeCompare(groupKey(b)))
    : attShown;
  const attDeptKeys = [...new Set(attRows.map((r) => `${attSheet}:${groupKey(r)}`))];
  const allAttDeptsFolded = attDeptKeys.length > 0 && attDeptKeys.every((k) => attGrouping.folded.has(k));
  const showOther = attShown.some((r) => r.other_leave_days > 0);
  const attCols = (attSheet === 'head_office' ? 13 : 12) + (showOther ? 1 : 0);
  // Steps 2–4 show one page of people at a time (8 Dec 2026): with a few
  // hundred employees every keystroke in a day cell redrew the whole sheet.
  // Only the screen is paged — search, Select all, the checks, the PDF /
  // Excel and Submit still cover everyone. A folded Department keeps just
  // its header row, so folding still shortens the pages.
  const [listPage, setListPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  useEffect(() => setListPage(1), [step, search, deptFilter, attSheet]);
  const attVisible = attGrouping.grouped
    ? attRows.filter((r, i) => !attGrouping.folded.has(`${attSheet}:${groupKey(r)}`) || i === 0 || groupKey(attRows[i - 1]) !== groupKey(r))
    : attRows;
  const pageOf = <T,>(list: T[]) => {
    const n = Math.min(listPage, Math.max(1, Math.ceil(list.length / pageSize)));
    return list.slice((n - 1) * pageSize, n * pageSize);
  };
  const attPageRows = pageOf(attVisible);
  const pagedIncluded = pageOf(shownIncluded);
  const pager = (total: number) =>
    total > pageSize ? (
      <PagerBar
        page={Math.min(listPage, Math.ceil(total / pageSize))}
        pageSize={pageSize}
        total={total}
        onPage={setListPage}
        onPageSize={(n) => {
          setPageSize(n);
          setListPage(1);
        }}
      />
    ) : null;
  // A day cell on the sheet. Holidays move the working days with them, leave
  // kinds add up to Leave; on Project / Security (no Present column) Present
  // is what is left, and LWP stands for every unpaid day.
  const setDays = (r: WizardRow, key: keyof WizardRow, v: number) => {
    const whole = key === 'weekly_holidays' || key === 'govt_holidays';
    const n: WizardRow = { ...r, [key]: Math.max(0, whole ? Math.round(v || 0) : Math.round((v || 0) * 2) / 2) } as WizardRow; // leave / attendance: half days allowed
    if (key === 'lwp_days' && sheetOf(r) !== 'head_office') n.absent_days = 0;
    n.total_working_days = Math.max(1, daysInMonth - n.weekly_holidays - n.govt_holidays);
    n.leave_days = n.cl_days + n.sl_days + n.other_leave_days;
    if (sheetOf(r) !== 'head_office') n.present_days = Math.max(0, n.total_working_days - n.leave_days - n.absent_days - n.lwp_days);
    updateRow(r.employee_id, n);
  };
  const dayInput = (r: WizardRow, key: keyof WizardRow) => (
    <input
      type="number"
      min={0}
      step={key === 'weekly_holidays' || key === 'govt_holidays' ? 1 : 0.5}
      value={r[key] as number}
      disabled={!r.included || !!r.fixed_salary}
      onChange={(e) => setDays(r, key, Number(e.target.value))}
      aria-label={`${r.employee_name} ${String(key).replace(/_/g, ' ')}`}
      className="w-12 px-1 py-1 text-xs border border-slate-200 rounded-md text-right focus:outline-none focus:ring-2 focus:ring-blue-400 disabled:bg-slate-50 disabled:text-slate-400"
    />
  );
  const exportSheet = async (kind: 'excel' | 'pdf') => {
    setExporting(kind);
    try {
      const toRow = (r: WizardRow): SheetRow => ({
        employee_code: r.employee_code,
        employee_name: r.employee_name,
        designation: r.designation,
        group: groupKey(r) || NO_DEPARTMENT,
        present_days: r.present_days,
        weekly_holidays: r.weekly_holidays,
        govt_holidays: r.govt_holidays,
        cl_days: r.cl_days,
        sl_days: r.sl_days,
        other_leave_days: r.other_leave_days,
        absent_days: r.absent_days,
        lwp_days: r.lwp_days,
        late_count: r.late_count + r.extreme_late_count,
        late_days: lateDaysOf(r),
        payable: payableDays(r),
        remarks: r.remarks,
        fixed_salary: !!r.fixed_salary,
        no_late_cut: !!r.no_late_cut
      });
      const list = (includedRows.length ? includedRows : rows).filter((r) => r.has_salary_structure || includedRows.length === 0);
      const sorted = [...list].sort((a, b) => groupKey(a).localeCompare(groupKey(b)) || a.employee_name.localeCompare(b.employee_name));
      const bySheet = SHEETS.reduce((m, s) => ({ ...m, [s.key]: sorted.filter((r) => sheetOf(r) === s.key).map(toRow) }), {} as Record<SheetKey, SheetRow[]>);
      const monthText = monthLabel(monthYear);
      if (kind === 'excel') await downloadAttendanceExcel(token, bySheet, monthText, monthText);
      else await downloadAttendancePdf(token, bySheet, monthText, monthText);
    } finally {
      setExporting('');
    }
  };
  const setIncludedFor = (list: WizardRow[], on: boolean) => {
    const ids = new Set(list.filter(selectable).map((r) => r.employee_id));
    setRows((prev) => prev.map((r) => (ids.has(r.employee_id) ? { ...r, included: on } : r)));
  };

  const filterBar = (shown: number, total: number, extra?: React.ReactNode) => (
    <div className="flex flex-col sm:flex-row sm:items-center gap-2 mb-3">
      <div className="relative flex-1 min-w-0">
        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search name, Employee ID, designation, department…"
          aria-label="Search employees"
          className="w-full pl-8 pr-2.5 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400"
        />
      </div>
      <SearchSelect
        value={deptFilter}
        onChange={(e) => setDeptFilter(e.target.value)}
        aria-label="Filter by department"
        className="w-full sm:w-56 px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400"
      >
        <option value="">All departments</option>
        {departments.map((d) => (
          <option key={d} value={d}>
            {d}
          </option>
        ))}
      </SearchSelect>
      {extra}
      <span className="text-[11px] text-slate-500 whitespace-nowrap">
        {filtering ? `Showing ${shown} of ${total}` : `${total} employee${total === 1 ? '' : 's'}`}
        {filtering && (
          <button
            type="button"
            onClick={() => {
              setSearch('');
              setDeptFilter('');
            }}
            className="ml-2 font-semibold text-blue-600 hover:underline"
          >
            Clear
          </button>
        )}
      </span>
    </div>
  );

  const runPreview = async () => {
    setCalculating(true);
    setPreviewError('');
    try {
      const res = await fetch(apiUrl('/api/payroll/generate-preview'), {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          month_year: monthYear,
          employees: includedRows.map((r) => ({
            employee_id: r.employee_id,
            total_working_days: r.total_working_days,
            present_days: r.present_days,
            absent_days: r.absent_days,
            leave_days: r.leave_days,
            lwp_days: r.lwp_days,
            // Delay + Extreme Delay combined — both tiers price identically
            // (one deducted day per threshold crossed), the server's preview
            // math just needs the total day count, not which tier it came
            // from; the tiers stay visually separate in Step 2/late-summary.
            late_count: r.late_count + r.extreme_late_count,
            late_deduction_days: r.late_deduction_days + r.extreme_late_deduction_days,
            overtime_amount: r.overtime_amount,
            bonus_amount: r.bonus_amount,
            other_deduction: r.other_deduction
          }))
        })
      });
      const data = await res.json();
      if (!res.ok) {
        setPreviewError(data.error || 'Failed to calculate preview.');
        return;
      }
      const map = new Map<number, PreviewResult>();
      for (const r of data.results || []) map.set(r.employee_id, r);
      setPreviewResults(map);
    } catch {
      setPreviewError('Failed to calculate preview.');
    } finally {
      setCalculating(false);
    }
  };

  const goToStep4 = async () => {
    setStep(4);
    await runPreview();
  };

  const submitBatch = async () => {
    setSubmitting(true);
    setSubmitError('');
    try {
      const validRows = includedRows.filter((r) => {
        const p = previewResults.get(r.employee_id);
        return p && !p.error;
      });
      const res = await fetch(apiUrl('/api/payroll/generate-bulk'), {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          month_year: monthYear,
          payment_method: paymentMethod,
          employees: validRows.map((r) => ({
            employee_id: r.employee_id,
            total_working_days: r.total_working_days,
            present_days: r.present_days,
            absent_days: r.absent_days,
            leave_days: r.leave_days,
            lwp_days: r.lwp_days,
            late_count: r.late_count + r.extreme_late_count,
            late_deduction_days: r.late_deduction_days + r.extreme_late_deduction_days,
            overtime_hours: r.overtime_hours,
            overtime_amount: r.overtime_amount,
            ot_change_reason: otChanged(r) ? r.ot_change_reason : undefined,
            bonus_amount: r.bonus_amount,
            other_deduction: r.other_deduction,
            remarks: r.remarks || null
          }))
        })
      });
      const data = await res.json();
      if (!res.ok) {
        setSubmitError(data.error || 'Failed to process payroll batch.');
        return;
      }
      setSubmitResults(data.results || []);
      onCompleted();
    } catch {
      setSubmitError('Failed to process payroll batch.');
    } finally {
      setSubmitting(false);
    }
  };

  const previewTotals = includedRows.reduce(
    (acc, r) => {
      const p = previewResults.get(r.employee_id);
      if (p && !p.error) {
        acc.gross += p.gross_earned || 0;
        acc.deductions += p.total_deduction || 0;
        acc.net += p.net_salary || 0;
        acc.count += 1;
      }
      return acc;
    },
    { gross: 0, deductions: 0, net: 0, count: 0 }
  );

  const otTotal = (hours: number, rate: number) => Math.round((Number(hours) || 0) * (Number(rate) || 0) * 100) / 100;
  // OT that differs from what OT Approval gave needs a reason.
  function otChanged(r: WizardRow) {
    return Math.abs((Number(r.overtime_hours) || 0) - r.ot_src_hours) > 0.009 || Math.abs((Number(r.overtime_amount) || 0) - r.ot_src_amount) > 0.009;
  }
  const otReasonMissing = includedRows.filter((r) => otChanged(r) && r.ot_change_reason.trim().length < 3);

  const numInput = (row: WizardRow, key: keyof WizardRow, width = 'w-16') => (
    <input
      type="number"
      value={row[key] as number}
      disabled={!row.included}
      onChange={(e) => {
        const v = Number(e.target.value);
        // OT hours / rate keep the total (hours x rate) in step.
        // Back to the approved hours and rate = back to the approved amount
        // (worked from the exact rate, so hours x the rounded rate can be a paisa off).
        const amountFor = (h: number, r: number) => (h === row.ot_src_hours && r === row.ot_src_rate ? row.ot_src_amount : otTotal(h, r));
        if (key === 'overtime_hours') updateRow(row.employee_id, { overtime_hours: v, overtime_amount: amountFor(v, row.overtime_rate) });
        else if (key === 'overtime_rate') updateRow(row.employee_id, { overtime_rate: v, overtime_amount: amountFor(row.overtime_hours, v) });
        else updateRow(row.employee_id, { [key]: v } as any);
      }}
      className={`${width} px-1.5 py-1 text-xs border border-slate-200 rounded-md text-right focus:outline-none focus:ring-2 focus:ring-blue-400 disabled:bg-slate-50 disabled:text-slate-300`}
    />
  );

  return (
    <>
    {/* Above the floating Chat button (z-50), which otherwise sits on the footer's Next button. */}
    <div className="fixed inset-0 bg-black/40 z-[70] flex items-center justify-center p-2 sm:p-3">
      {/* Nearly the whole screen, so every column of the step tables fits without scrolling sideways. */}
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-[1680px] max-h-[94vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 shrink-0">
          <h2 className="text-sm font-semibold text-slate-800">Run Payroll — {monthLabel(monthYear)}</h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Step indicator */}
        <div className="flex items-center gap-1 px-5 py-3 border-b border-slate-100 shrink-0 overflow-x-auto">
          {STEPS.map((label, i) => {
            const num = i + 1;
            const active = step === num;
            const done = step > num;
            return (
              <React.Fragment key={label}>
                <div className="flex items-center gap-1.5 shrink-0">
                  <div
                    className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${
                      active ? 'bg-blue-600 text-white' : done ? 'bg-emerald-500 text-white' : 'bg-slate-100 text-slate-400'
                    }`}
                  >
                    {done ? <CheckCircle2 className="w-3 h-3" /> : num}
                  </div>
                  <span className={`text-[11px] font-medium whitespace-nowrap ${active ? 'text-slate-800' : 'text-slate-400'}`}>{label}</span>
                  {split && (
                    <span className={`text-[9px] font-bold rounded px-1 py-px ${num <= 2 ? 'bg-violet-100 text-violet-700' : 'bg-emerald-100 text-emerald-700'}`}>
                      {num <= 2 ? 'HR' : 'Accounts'}
                    </span>
                  )}
                </div>
                {num < STEPS.length && <div className="w-6 h-px bg-slate-200 shrink-0" />}
              </React.Fragment>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {(draftSent || returned) && (
            <div className="max-w-md mx-auto py-14 text-center space-y-3">
              <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
              <p className="text-sm font-semibold text-slate-800">
                {draftSent ? (sentTo === 'hrd' ? `${monthLabel(monthYear)} was sent to the HR Director` : `${monthLabel(monthYear)} was submitted to Accounts`) : `${monthLabel(monthYear)} was returned to HR`}
              </p>
              <p className="text-xs text-slate-500">
                {draftSent
                  ? sentTo === 'hrd'
                    ? 'The HR Director was told. After the HR Director and the MD have seen the days, Accounts calculates. Follow it in Payroll → Approval.'
                    : stage?.flow === 'days'
                      ? 'Accounts was told. They add OT, Bonus and Fine, calculate and send it to the MD for approval.'
                      : `Accounts was told. They add OT, Bonus and Fine, calculate and submit it. You can still change the days and submit again until they do.`
                  : 'HR was told, with your note. When they submit it again it comes back to you.'}
              </p>
              <button type="button" onClick={onClose} className="mt-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg">
                Close
              </button>
            </div>
          )}
          {!draftSent && !returned && step === 1 && (
            <div className="max-w-sm mx-auto py-10 text-center space-y-4">
              <p className="text-sm text-slate-600">
                {calcOnly ? 'Select the month HR submitted for calculation.' : 'Select the month you want to run Payroll for.'}
              </p>
              <input
                type="month"
                value={monthYear}
                onChange={(e) => {
                  setMonthYear(e.target.value);
                  setDraftLoaded(false);
                  setDraft(null);
                }}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg text-center focus:outline-none focus:ring-2 focus:ring-blue-400"
              />
              {calcOnly && draftLoaded && (!draft || draft.status !== 'submitted') && (
                <p className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">
                  {draft?.status === 'done'
                    ? `${monthLabel(monthYear)} has already been calculated and submitted.`
                    : draft?.status === 'review'
                      ? `${monthLabel(monthYear)}'s days are with the HR Director / MD — Accounts calculates once the MD has seen them.`
                    : draft?.status === 'returned'
                      ? `${monthLabel(monthYear)} was returned to HR — it comes back when HR submits it again.`
                      : `HR hasn't submitted ${monthLabel(monthYear)}'s attendance & leave yet.`}
                </p>
              )}
              {prepOnly && (
                <p className="text-[11px] text-slate-500">
                  {stage?.flow === 'days'
                    ? 'You check the attendance & leave days and send them to the HR Director; then the MD sees them on paper, and Accounts calculates.'
                    : 'You check the attendance & leave days and submit them to Accounts; Accounts adds OT, Bonus and Fine, calculates and submits.'}
                </p>
              )}
            </div>
          )}

          {!draftSent && !returned && step === 2 && (
            <div>
              {prepOnly && draft && draft.status !== 'done' && (
                <div
                  className={`mb-3 text-xs px-3 py-2 rounded-xl ${draft.status === 'returned' ? 'bg-amber-50 text-amber-900 border border-amber-200' : 'bg-emerald-50 text-emerald-900 border border-emerald-200'}`}
                >
                  {draft.status === 'returned' ? (
                    <>
                      <b>Returned by {draft.returned_by_name || 'Accounts'}:</b> {draft.return_note} — fix it below and submit again.
                    </>
                  ) : draft.status === 'review' ? (
                    <>These days are with the HR Director / MD. To change them, take them back in Payroll → Approval first.</>
                  ) : (
                    <>Already submitted to Accounts by {draft.submitted_by_name || 'HR'}. These are the days you sent; submitting again replaces them.</>
                  )}
                </div>
              )}
              {prepOnly && draft?.status === 'done' && (
                <div className="mb-3 text-xs px-3 py-2 rounded-xl bg-slate-50 text-slate-700 border border-slate-200">
                  Accounts has already calculated and submitted {monthLabel(monthYear)} — it can't be submitted again.
                </div>
              )}
              <div className="flex items-center justify-between mb-3">
                <div>
                  <p className="text-xs text-slate-500">
                    Present/Absent/Leave days for {monthLabel(monthYear)}
                    {period && (
                      <span className="font-semibold text-slate-700">
                        {' '}({new Date(`${period.start}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} –{' '}
                        {new Date(`${period.end}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })})
                      </span>
                    )}
                    , auto-filled where attendance data exists — edit any row as needed.
                  </p>
                  {latePolicy && (
                    <p className="text-[10px] text-slate-400 mt-0.5">
                      Delay: shift starts {latePolicy.shift_start_time?.slice(0, 5)}, grace {latePolicy.grace_minutes} min (late past{' '}
                      {addMinutesToTime(latePolicy.shift_start_time, latePolicy.grace_minutes)}), {latePolicy.lates_per_deduction_day} lates ={' '}
                      1 day's pay deducted. Extreme Delay: past{' '}
                      {addMinutesToTime(latePolicy.shift_start_time, latePolicy.extreme_grace_minutes)},{' '}
                      {latesCombined(latePolicy) ? (
                        <>no separate deduction — counted with the lates ({latePolicy.lates_per_deduction_day} lates of either kind = 1 day).</>
                      ) : (
                        <>
                          {latePolicy.extreme_lates_per_deduction_day} late{latePolicy.extreme_lates_per_deduction_day === 1 ? '' : 's'} = 1 day's pay deducted.
                        </>
                      )}
                    </p>
                  )}
                </div>
                <button
                  onClick={() => fetchSummary()}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold text-slate-500 hover:text-blue-600 border border-slate-200 rounded-lg shrink-0"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Re-sync
                </button>
              </div>
              {!loadingSummary && !summaryError && rows.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  <div className="flex bg-slate-100 rounded-lg p-0.5" role="group" aria-label="Sheet">
                    {SHEETS.map((s) => (
                      <button
                        key={s.key}
                        type="button"
                        aria-pressed={attSheet === s.key}
                        onClick={() => setAttSheet(s.key)}
                        className={`px-3 py-1 rounded-md text-xs font-semibold whitespace-nowrap ${attSheet === s.key ? 'bg-white text-orange-600 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                      >
                        {s.label} ({rows.filter((r) => sheetOf(r) === s.key).length})
                        {badBySheet[s.key] > 0 && <span className="ml-1 text-rose-600">· {badBySheet[s.key]} to fix</span>}
                      </button>
                    ))}
                  </div>
                  <GroupByBar
                    mode={attGrouping.mode}
                    onMode={attGrouping.setMode}
                    allFolded={allAttDeptsFolded}
                    onFoldAll={() => attGrouping.foldAll(attDeptKeys)}
                    onUnfoldAll={attGrouping.unfoldAll}
                  />
                  <span className="flex-1" />
                  <button
                    type="button"
                    onClick={() => exportSheet('excel')}
                    disabled={exporting !== ''}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40"
                  >
                    <Download className="w-3.5 h-3.5" /> {exporting === 'excel' ? 'Preparing…' : 'Excel'}
                  </button>
                  <button
                    type="button"
                    onClick={() => exportSheet('pdf')}
                    disabled={exporting !== ''}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40"
                  >
                    <Download className="w-3.5 h-3.5" /> {exporting === 'pdf' ? 'Preparing…' : 'PDF'}
                  </button>
                </div>
              )}
              {!loadingSummary &&
                !summaryError &&
                filterBar(
                  attShown.length,
                  rows.filter((r) => sheetOf(r) === attSheet).length,
                  <span className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setIncludedFor(attShown, true)}
                      disabled={attSelectable.length === 0 || attSelected === attSelectable.length}
                      className="px-2.5 py-1.5 text-[11px] font-semibold text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 disabled:opacity-40"
                    >
                      {filtering ? `Select shown (${attSelectable.length})` : 'Select all'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setIncludedFor(attShown, false)}
                      disabled={attSelected === 0}
                      className="px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40"
                    >
                      {filtering ? 'Unselect shown' : 'Unselect all'}
                    </button>
                  </span>
                )}
              {!loadingSummary && !summaryError && (
                <p className="text-[11px] text-slate-500 -mt-1 mb-2">
                  <span className="font-semibold text-slate-700">{includedRows.length}</span> of {rows.filter(selectable).length} employees included in this run (all
                  sheets) · Total Payable = {PAY_BASIS} − Absent / LWP − days for lates; <span className="font-semibold text-emerald-700">Fixed</span> and{' '}
                  <span className="font-semibold text-slate-700">No late cut</span> come from Salary Setup.
                  {badRows.length > 0 && (
                    <span className="text-rose-600 font-semibold"> {badRows.length} included {badRows.length === 1 ? "person's days don't" : "people's days don't"} add up to the month — fix the red cells.</span>
                  )}
                </p>
              )}
              {loadingSummary ? (
                <LoadingBlock />
              ) : summaryError ? (
                <p className="text-xs text-rose-600 text-center py-16">{summaryError}</p>
              ) : (
                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                  <table className="min-w-full divide-y divide-slate-200">
                    <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider">
                      <tr>
                        <th className="px-3 py-2 text-left">
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              aria-label={filtering ? 'Include every employee shown' : 'Include every employee on this sheet'}
                              checked={attSelectable.length > 0 && attSelected === attSelectable.length}
                              ref={(el) => {
                                if (el) el.indeterminate = attSelected > 0 && attSelected < attSelectable.length;
                              }}
                              disabled={attSelectable.length === 0}
                              onChange={(e) => setIncludedFor(attShown, e.target.checked)}
                            />
                            Include
                          </label>
                        </th>
                        <th className="px-3 py-2 text-left">Employee</th>
                        {attSheet === 'head_office' ? (
                          <>
                            <th className="px-2 py-2 text-right">Working</th>
                            <th className="px-2 py-2 text-right">Weekly Holiday</th>
                            <th className="px-2 py-2 text-right">Govt. Holiday / SPL</th>
                            <th className="px-2 py-2 text-right">CL</th>
                            <th className="px-2 py-2 text-right">SL</th>
                            {showOther && <th className="px-2 py-2 text-right">Other leave</th>}
                            <th className="px-2 py-2 text-right">Absent</th>
                          </>
                        ) : (
                          <>
                            <th className="px-2 py-2 text-right">Working Day</th>
                            <th className="px-2 py-2 text-right">CL</th>
                            <th className="px-2 py-2 text-right">SL</th>
                            {showOther && <th className="px-2 py-2 text-right">Other leave</th>}
                            <th className="px-2 py-2 text-right">Govt. / Eid Holiday</th>
                            <th className="px-2 py-2 text-right">LWP</th>
                          </>
                        )}
                        <th className="px-2 py-2 text-right">Late</th>
                        <th className="px-2 py-2 text-right">{attSheet === 'head_office' ? 'Total Deduction Days' : 'Late Deduction'}</th>
                        <th className="px-2 py-2 text-right">{attSheet === 'head_office' ? 'Total Payable Days' : 'Payable Working Days'}</th>
                        <th className="px-3 py-2 text-left">Remarks</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {attShown.length === 0 && (
                        <tr>
                          <td colSpan={attCols} className="px-3 py-8 text-center text-slate-400">
                            {rows.some((r) => sheetOf(r) === attSheet) ? 'No employee matches the search.' : 'Nobody is on this sheet.'}
                          </td>
                        </tr>
                      )}
                      {attPageRows.map((r, i) => {
                        const dk = groupKey(r);
                        const head = attGrouping.grouped && (i === 0 || groupKey(attPageRows[i - 1]) !== dk);
                        const fk = `${attSheet}:${dk}`;
                        const folded = attGrouping.grouped && attGrouping.folded.has(fk);
                        const members = head ? attRows.filter((x) => groupKey(x) === dk) : [];
                        const mSel = members.filter(selectable);
                        const mOn = mSel.filter((x) => x.included).length;
                        const bad = r.included && !daysAddUp(r);
                        const cell = (key: keyof WizardRow) => <td className="px-2 py-1.5 text-right">{dayInput(r, key)}</td>;
                        return (
                          <React.Fragment key={r.employee_id}>
                            {head && (
                              <DeptHeaderRow
                                colSpan={attCols}
                                department={dk}
                                stats={statsText(`${members.length} employee${members.length === 1 ? '' : 's'}`, [
                                  ['Included', mOn],
                                  ['Payable days', members.filter((x) => x.included).reduce((a, x) => a + payableDays(x), 0)],
                                  ['Absent', members.filter((x) => x.absent_days + x.lwp_days > 0).length],
                                  ['Late', members.filter((x) => x.late_count + x.extreme_late_count > 0).length],
                                  ['No salary setup', members.filter((x) => !x.has_salary_structure).length]
                                ])}
                                folded={folded}
                                onToggle={() => attGrouping.toggle(fk)}
                                lead={
                                  <input
                                    type="checkbox"
                                    aria-label={`Include everyone in ${dk || NO_DEPARTMENT}`}
                                    checked={mSel.length > 0 && mOn === mSel.length}
                                    ref={(el) => {
                                      if (el) el.indeterminate = mOn > 0 && mOn < mSel.length;
                                    }}
                                    disabled={mSel.length === 0}
                                    onChange={(e) => setIncludedFor(members, e.target.checked)}
                                  />
                                }
                              />
                            )}
                            {!folded && (
                              <tr className={!r.included ? 'bg-slate-50/60' : ''}>
                                <td className="px-3 py-2">
                                  <input
                                    type="checkbox"
                                    checked={r.included}
                                    disabled={!r.has_salary_structure || r.already_generated}
                                    onChange={(e) => updateRow(r.employee_id, { included: e.target.checked })}
                                    aria-label={`Include ${r.employee_name}`}
                                  />
                                </td>
                                <td className="px-3 py-2 whitespace-nowrap">
                                  <p className="font-medium text-slate-800">
                                    {r.employee_name}
                                    {r.fixed_salary && <span className="ml-1.5 text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700">Fixed</span>}
                                    {r.no_late_cut && <span className="ml-1.5 text-[9px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">No late cut</span>}
                                  </p>
                                  <p className="text-[10px] text-slate-400">{[r.employee_code || '—', r.designation, attSheet === 'head_office' ? r.department : r.site || r.department].filter(Boolean).join(' · ')}</p>
                                  {r.already_generated ? (
                                    <p className="text-[10px] font-semibold text-amber-600">Already generated</p>
                                  ) : !r.has_salary_structure ? (
                                    <p className="text-[10px] font-semibold text-rose-600">No Salary Structure</p>
                                  ) : !r.has_attendance_data && !r.fixed_salary ? (
                                    <p className="text-[10px] text-slate-400">No attendance source — defaulted full present</p>
                                  ) : null}
                                </td>
                                {attSheet === 'head_office' ? (
                                  <>
                                    {cell('present_days')}
                                    {cell('weekly_holidays')}
                                    {cell('govt_holidays')}
                                    {cell('cl_days')}
                                    {cell('sl_days')}
                                    {showOther && cell('other_leave_days')}
                                    {cell('absent_days')}
                                  </>
                                ) : (
                                  <>
                                    <td className="px-2 py-1.5 text-right text-slate-400">{PAY_BASIS}</td>
                                    {cell('cl_days')}
                                    {cell('sl_days')}
                                    {showOther && cell('other_leave_days')}
                                    {cell('govt_holidays')}
                                    {cell('lwp_days')}
                                  </>
                                )}
                                <td className="px-2 py-2 text-right whitespace-nowrap">
                                  <button
                                    onClick={() => setViewingLateFor(r)}
                                    disabled={!r.late_count && !r.extreme_late_count}
                                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] font-semibold ${
                                      r.late_count > 0 ? 'text-amber-700 bg-amber-50 hover:bg-amber-100' : 'text-slate-300 cursor-default'
                                    }`}
                                    title={r.late_count ? 'View / waive late days' : 'No late days this month'}
                                  >
                                    <Clock className="w-3 h-3" /> {r.late_count || 0}
                                  </button>
                                  {r.extreme_late_count > 0 && (
                                    <button
                                      onClick={() => setViewingLateFor(r)}
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 ml-1 rounded-md text-[11px] font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100"
                                      title="View / waive Extreme Delay days"
                                    >
                                      <Clock className="w-3 h-3" /> {r.extreme_late_count}
                                    </button>
                                  )}
                                </td>
                                <td className="px-2 py-2 text-right font-semibold text-rose-600">{lateDaysOf(r) || ''}</td>
                                <td
                                  className={`px-2 py-2 text-right font-bold ${bad ? 'bg-rose-50 text-rose-700' : 'text-slate-800'}`}
                                  title={bad ? `Working + holidays + leave + absent = ${daysSum(r)}, the month has ${daysInMonth} days` : undefined}
                                >
                                  {payableDays(r)}
                                </td>
                                <td className="px-3 py-1.5">
                                  <input
                                    value={r.remarks}
                                    onChange={(e) => updateRow(r.employee_id, { remarks: e.target.value.slice(0, 300) })}
                                    placeholder="—"
                                    aria-label={`Remarks for ${r.employee_name}`}
                                    className="w-40 px-1.5 py-1 text-xs border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-400"
                                  />
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                  {pager(attVisible.length)}
                </div>
              )}
            </div>
          )}

          {!draftSent && !returned && step === 3 && (
            <div>
              <p className="text-xs text-slate-500 mb-3">
                Add any manual Bonus/Incentive, Overtime, or Fine for this run — only for the {includedRows.length} employee
                {includedRows.length === 1 ? '' : 's'} included from Step 2{split && draft?.submitted_by_name ? ` (submitted by ${draft.submitted_by_name})` : ''}.
              </p>
              {otPendingTotal > 0 && (
                <div className="mb-3 text-xs px-3 py-2 rounded-xl bg-amber-50 text-amber-800">
                  {otPendingTotal} overtime entr{otPendingTotal === 1 ? 'y is' : 'ies are'} still waiting for approval (Duty Roster → OT Approval) — only approved OT is filled in below.
                </div>
              )}
              <p className="text-[11px] text-slate-500 mb-2">
                OT hours, rate and amount come from approved OT (Payroll → OT Rules). Change them only with a reason — it is kept with the run.
              </p>
              {otReasonMissing.length > 0 && (
                <div className="mb-2 text-xs px-3 py-2 rounded-xl bg-amber-50 text-amber-800">
                  Overtime changed for {otReasonMissing.length} employee{otReasonMissing.length === 1 ? '' : 's'} — write the reason next to the amount to go on.
                </div>
              )}
              {filterBar(shownIncluded.length, includedRows.length)}
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="min-w-full divide-y divide-slate-200">
                  <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider">
                    <tr>
                      <th className="px-3 py-2 text-left">Employee</th>
                      {split && <th className="px-3 py-2 text-right">Days P / A / L (HR)</th>}
                      <th className="px-3 py-2 text-right">OT Hours</th>
                      <th className="px-3 py-2 text-right">OT Amount (per hour)</th>
                      <th className="px-3 py-2 text-right">Total OT Amount</th>
                      <th className="px-3 py-2 text-right">Bonus / Incentive</th>
                      <th className="px-3 py-2 text-right">Fine / Other Ded.</th>
                      <th className="px-3 py-2 text-left">Remarks</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {pagedIncluded.map((r) => (
                      <tr key={r.employee_id}>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <p className="font-medium text-slate-800">{r.employee_name}</p>
                          <p className="text-[10px] text-slate-400">{[r.employee_code || '—', r.department || '—'].join(' · ')}</p>
                        </td>
                        {split && (
                          <td className="px-3 py-2 text-right whitespace-nowrap text-slate-600" title="Submitted by HR — only HR changes the days">
                            {r.present_days} / {r.absent_days} / {r.leave_days}
                            {r.lwp_days > 0 ? ` · LWP ${r.lwp_days}` : ''}
                          </td>
                        )}
                        <td className="px-3 py-2 text-right">
                          {numInput(r, 'overtime_hours')}
                          {r.ot_from_approval && <p className="text-[9px] text-emerald-700 mt-0.5">From OT Approval{r.ot_off_minutes ? ` · ${Math.round((r.ot_off_minutes / 60) * 100) / 100} h Off day` : ''}</p>}
                          {!!r.ot_pending && <p className="text-[9px] text-amber-600 mt-0.5">{r.ot_pending} waiting</p>}
                        </td>
                        <td className="px-3 py-2 text-right">{numInput(r, 'overtime_rate', 'w-20')}</td>
                        <td className="px-3 py-2 text-right whitespace-nowrap font-semibold text-slate-800" title={`${r.overtime_hours || 0} h × ${r.overtime_rate || 0}`}>
                          {r.included && r.overtime_amount > 0 ? money(r.overtime_amount) : '—'}
                          {otChanged(r) && (
                            <input
                              type="text"
                              value={r.ot_change_reason}
                              onChange={(e) => updateRow(r.employee_id, { ot_change_reason: e.target.value })}
                              placeholder="Reason for the change"
                              aria-label={`Reason for changing ${r.employee_name}'s overtime`}
                              className={`block mt-1 w-36 ml-auto px-1.5 py-1 text-[11px] font-normal border rounded-md focus:outline-none focus:ring-2 focus:ring-blue-400 ${r.ot_change_reason.trim().length < 3 ? 'border-amber-400 bg-amber-50' : 'border-slate-200'}`}
                            />
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
                          {numInput(r, 'bonus_amount', 'w-20')}
                          {!!r.pending_bonus_amount && (
                            <p className="text-[9px] text-amber-600 mt-0.5">Staged: {money(r.pending_bonus_amount)}</p>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">{numInput(r, 'other_deduction', 'w-20')}</td>
                        <td className="px-3 py-2">
                          <input
                            type="text"
                            value={r.remarks}
                            onChange={(e) => updateRow(r.employee_id, { remarks: e.target.value })}
                            placeholder="Optional"
                            className="w-32 px-1.5 py-1 text-xs border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-400"
                          />
                        </td>
                      </tr>
                    ))}
                    {includedRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-3 py-8 text-center text-slate-400">
                          No employees included — go back to Step 2.
                        </td>
                      </tr>
                    ) : (
                      shownIncluded.length === 0 && (
                        <tr>
                          <td colSpan={7} className="px-3 py-8 text-center text-slate-400">
                            No employee matches the search.
                          </td>
                        </tr>
                      )
                    )}
                  </tbody>
                </table>
                {pager(shownIncluded.length)}
              </div>
            </div>
          )}

          {!draftSent && !returned && step === 4 && (
            <div>
              <div className="flex items-center justify-between mb-3">
                <p className="text-xs text-slate-500">Final calculation before submitting — nothing is saved yet.</p>
                <button
                  onClick={runPreview}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold text-slate-500 hover:text-blue-600 border border-slate-200 rounded-lg shrink-0"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Recalculate
                </button>
              </div>
              {calculating ? (
                <LoadingBlock />
              ) : previewError ? (
                <p className="text-xs text-rose-600 text-center py-16">{previewError}</p>
              ) : (
                <>
                  {filterBar(shownIncluded.length, includedRows.length)}
                  <div className="overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="min-w-full divide-y divide-slate-200">
                      <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider">
                        <tr>
                          <th className="px-3 py-2 text-left">Employee</th>
                          <th className="px-3 py-2 text-right">Gross Earned</th>
                          <th className="px-3 py-2 text-right">Deductions</th>
                          <th className="px-3 py-2 text-right">Net Salary</th>
                          <th className="px-3 py-2 text-left">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {shownIncluded.length === 0 && (
                          <tr>
                            <td colSpan={5} className="px-3 py-8 text-center text-slate-400">
                              No employee matches the search.
                            </td>
                          </tr>
                        )}
                        {pagedIncluded.map((r) => {
                          const p = previewResults.get(r.employee_id);
                          return (
                            <tr key={r.employee_id}>
                              <td className="px-3 py-2 whitespace-nowrap font-medium text-slate-800">
                                {r.employee_name}
                                <p className="text-[10px] font-normal text-slate-400">{[r.employee_code || '—', r.department || '—'].join(' · ')}</p>
                                {p && !p.error && p.payment_split && p.payment_split.length > 0 && (
                                  <div className="mt-0.5 flex flex-wrap gap-1">
                                    {p.payment_split.map((s, i) => (
                                      <span
                                        key={i}
                                        title={`${s.account_type === 'mfs' ? s.provider || 'MFS' : s.account_type === 'cash' ? 'Cash' : [s.bank_name, s.branch_name].filter(Boolean).join(' — ')}${s.account_type === 'cash' ? '' : ` · ${s.account_number}`} · ${money(s.amount)}`}
                                        className="inline-flex items-center text-[10px] font-normal px-1.5 py-0.5 rounded-full bg-blue-50 text-blue-700"
                                      >
                                        {s.account_label} {s.percentage}%
                                      </span>
                                    ))}
                                  </div>
                                )}
                                {p && !p.error && p.pay_lines && p.pay_lines.length > 0 && (
                                  <div className="mt-0.5 flex flex-wrap gap-1">
                                    {p.pay_lines.map((l, i) => (
                                      <span
                                        key={i}
                                        className={`inline-flex items-center text-[10px] font-normal px-1.5 py-0.5 rounded-full ${
                                          l.kind === 'earning' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                                        }`}
                                      >
                                        {l.name} {l.kind === 'earning' ? '+' : '−'}
                                        {money(l.amount)}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right">{p && !p.error ? money(p.gross_earned) : '—'}</td>
                              <td className="px-3 py-2 text-right text-rose-600">{p && !p.error ? money(p.total_deduction) : '—'}</td>
                              <td className="px-3 py-2 text-right font-semibold text-slate-900">{p && !p.error ? money(p.net_salary) : '—'}</td>
                              <td className="px-3 py-2">
                                {!p ? (
                                  <span className="text-[10px] text-slate-400">—</span>
                                ) : p.error ? (
                                  <span className="text-[10px] font-semibold text-rose-600">{p.error}</span>
                                ) : (
                                  <span className="text-[10px] font-semibold text-emerald-600">Ready</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr className="bg-slate-50 font-semibold text-slate-700">
                          <td className="px-3 py-2">
                            Total ({previewTotals.count} employee{previewTotals.count === 1 ? '' : 's'})
                            {filtering && <span className="block text-[10px] font-normal text-slate-400">whole run, not only those shown</span>}
                          </td>
                          <td className="px-3 py-2 text-right">{money(previewTotals.gross)}</td>
                          <td className="px-3 py-2 text-right text-rose-600">{money(previewTotals.deductions)}</td>
                          <td className="px-3 py-2 text-right">{money(previewTotals.net)}</td>
                          <td />
                        </tr>
                      </tfoot>
                    </table>
                    {pager(shownIncluded.length)}
                  </div>
                  <div className="flex items-center gap-2 mt-3">
                    <label className="text-[11px] text-slate-500">Payment Method (for employees with no Bank/MFS split set up)</label>
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value)}
                      className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400"
                    >
                      <option>Bank Transfer</option>
                      <option>Cash</option>
                      <option>Mobile Banking</option>
                      <option>Cheque</option>
                    </select>
                  </div>
                  <p className="text-[10px] text-slate-400 mt-1">
                    An employee with Bank/MFS accounts set up (Admin Panel → Employees → Edit → Payment tab) is always paid out by that
                    split instead — the badges above show each account's share of Net Salary.
                  </p>
                </>
              )}
            </div>
          )}

          {!draftSent && !returned && step === 5 && (
            <div className="max-w-lg mx-auto py-6 space-y-4">
              {!submitResults ? (
                <>
                  <div className="bg-blue-50 border border-blue-100 rounded-xl p-4 flex items-start gap-2">
                    <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                    <p className="text-xs text-blue-800">
                      Ready to process Payroll for {monthLabel(monthYear)} — {previewTotals.count} employee
                      {previewTotals.count === 1 ? '' : 's'}, total net {money(previewTotals.net)}. This creates one
                      Unpaid payroll run per employee; nothing is disbursed yet.
                    </p>
                  </div>
                  {submitError && <p className="text-xs text-rose-600 bg-rose-50 border border-rose-100 rounded-lg px-3 py-2">{submitError}</p>}
                  <button
                    onClick={submitBatch}
                    disabled={submitting || previewTotals.count === 0}
                    className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-xl disabled:opacity-50"
                  >
                    {submitting ? <Spinner size={16} /> : 'Submit for Processing'}
                  </button>
                </>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center gap-2 text-emerald-700">
                    <CheckCircle2 className="w-5 h-5" />
                    <p className="text-sm font-semibold">
                      {submitResults.filter((r) => r.success).length} of {submitResults.length} payroll runs generated.
                    </p>
                  </div>
                  {submitResults.some((r) => !r.success) && (
                    <div className="border border-amber-200 bg-amber-50 rounded-xl p-3 space-y-1">
                      <p className="text-[11px] font-semibold text-amber-700 flex items-center gap-1">
                        <AlertTriangle className="w-3.5 h-3.5" /> Some rows failed
                      </p>
                      {submitResults.filter((r) => !r.success).map((r) => {
                        const row = rows.find((x) => x.employee_id === r.employee_id);
                        return (
                          <p key={r.employee_id} className="text-[11px] text-amber-700">
                            {row?.employee_name || `Employee #${r.employee_id}`}: {r.error}
                          </p>
                        );
                      })}
                    </div>
                  )}
                  <button
                    onClick={onClose}
                    className="w-full px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-semibold rounded-xl"
                  >
                    Done
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer nav */}
        {!(step === 5 && submitResults) && !draftSent && !returned && (
          <div className="flex items-center justify-between gap-3 px-5 py-4 border-t border-slate-200 shrink-0">
            <div className="flex items-center gap-2">
              <button
                onClick={() => setStep((s) => Math.max(1, s - 1))}
                disabled={step === 1 || (calcOnly && step === 3)}
                className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-slate-500 hover:text-slate-700 disabled:opacity-30"
              >
                <ChevronLeft className="w-3.5 h-3.5" /> Back
              </button>
              {calcOnly && (step === 3 || step === 4) && (
                <button
                  type="button"
                  onClick={() => {
                    setDraftError('');
                    setShowReturn(true);
                  }}
                  className="flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg hover:bg-rose-100"
                >
                  <Undo2 className="w-3.5 h-3.5" /> Return to HR
                </button>
              )}
            </div>
            {draftError && <span className="text-[11px] text-rose-600 flex-1 text-right">{draftError}</span>}
            {(prepOnly || (canPrepare && stage?.flow === 'days' && stage.status !== 'calc')) && step === 2 ? (
              <button
                onClick={sendToAccounts}
                disabled={sendingDraft || loadingSummary || includedRows.length === 0 || badRows.length > 0 || draft?.status === 'done' || draft?.status === 'review'}
                className="flex items-center gap-1.5 px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg disabled:opacity-50"
              >
                {sendingDraft ? <Spinner size={14} /> : <CheckCircle2 className="w-3.5 h-3.5" />}{' '}
                {stage?.flow === 'days' ? (stage.status === 'days_fix' ? 'Send to Accounts' : 'Send to HR Director') : 'Submit to Accounts'}
              </button>
            ) : calcOnly && step === 1 ? (
              <button
                onClick={openSubmitted}
                className="flex items-center gap-1 px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg disabled:opacity-50"
              >
                Open <ChevronRight className="w-3.5 h-3.5" />
              </button>
            ) : step < 5 ? (
              <button
                onClick={() => {
                  if (step === 1) goToStep2();
                  else if (step === 3) goToStep4();
                  else setStep((s) => s + 1);
                }}
                disabled={(step === 2 && (loadingSummary || includedRows.length === 0 || badRows.length > 0)) || (step === 3 && otReasonMissing.length > 0) || (step === 4 && calculating)}
                title={step === 3 && otReasonMissing.length > 0 ? 'Give the reason for each changed overtime' : undefined}
                className="flex items-center gap-1 px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg disabled:opacity-50"
              >
                Next <ChevronRight className="w-3.5 h-3.5" />
              </button>
            ) : null}
          </div>
        )}
      </div>
    </div>
    {showReturn && (
      <div className="fixed inset-0 z-[80] liquid-glass-backdrop flex items-center justify-center p-4" onClick={() => !sendingDraft && setShowReturn(false)}>
        <div className="liquid-glass liquid-glass-in rounded-[32px] w-full max-w-md p-5" role="dialog" aria-label="Return to HR" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Return {monthLabel(monthYear)} to HR</h3>
              <p className="text-xs text-slate-600 mt-1">HR gets this note, fixes the days and submits again. Nothing is calculated or saved for the month now.</p>
            </div>
            <button type="button" aria-label="Close" onClick={() => setShowReturn(false)} className="liquid-glass-chip w-8 h-8 rounded-full flex items-center justify-center text-slate-600 shrink-0">
              <X className="w-4 h-4" />
            </button>
          </div>
          <label className="block mt-4 text-xs font-semibold text-slate-700">
            What should HR check?
            <textarea
              value={returnNote}
              onChange={(e) => setReturnNote(e.target.value)}
              rows={3}
              maxLength={1000}
              placeholder="e.g. Durjoy Barai's leave on 12 Dec looks wrong"
              className="liquid-glass-inset mt-1.5 w-full rounded-2xl px-3 py-2 text-sm font-normal focus:outline-none focus:ring-2 focus:ring-blue-400"
            />
          </label>
          {draftError && <p className="text-xs text-rose-600 mt-2">{draftError}</p>}
          <button
            type="button"
            onClick={returnToHr}
            disabled={sendingDraft || returnNote.trim().length < 3}
            className="liquid-glass-button rounded-full w-full mt-4 py-2.5 bg-rose-600 text-white text-sm font-semibold disabled:opacity-40"
          >
            {sendingDraft ? 'Returning…' : 'Return to HR'}
          </button>
        </div>
      </div>
    )}
    {viewingLateFor && (
      <LateDaysModal
        authHeaders={authHeaders}
        employeeId={viewingLateFor.employee_id}
        employeeName={viewingLateFor.employee_name}
        monthYear={monthYear}
        onClose={() => {
          setViewingLateFor(null);
          // Waiving/un-waiving changes late_count for this employee, which
          // changes late_deduction_days and therefore the payroll math — a
          // full re-sync keeps Step 2 (and any already-calculated Step 4
          // preview, on its own Recalculate) consistent with the server.
          fetchSummary();
        }}
      />
    )}
    </>
  );
};

// Per-employee, per-day late drill-down — lists every late day this month
// (from real check-in times, per the current Late Policy) and lets HR waive
// or un-waive any single one, e.g. a documented traffic/medical exception
// that shouldn't count toward the "3 lates = 1 day" threshold. Closing this
// always re-syncs Step 2 so the row's Late count reflects whatever changed.
interface LateDay {
  date: string;
  extreme: boolean;
  waived: boolean;
  waiver_id: number | null;
  reason: string | null;
  attachment_name?: string | null;
}

const LateDaysModal: React.FC<{
  authHeaders: Record<string, string>;
  employeeId: number;
  employeeName: string;
  monthYear: string;
  onClose: () => void;
}> = ({ authHeaders, employeeId, employeeName, monthYear, onClose }) => {
  const [days, setDays] = useState<LateDay[]>([]);
  const [policy, setPolicy] = useState<{
    shift_start_time: string;
    grace_minutes: number;
    lates_per_deduction_day: number;
    extreme_grace_minutes: number;
    extreme_lates_per_deduction_day: number;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busyDate, setBusyDate] = useState<string | null>(null);
  const [reasonDraft, setReasonDraft] = useState<Record<string, string>>({});
  // Optional supporting file per day (approval mail, doctor's note…).
  const [fileDraft, setFileDraft] = useState<Record<string, File | null>>({});
  const [rowError, setRowError] = useState<Record<string, string>>({});

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(apiUrl(`/api/payroll/late-summary/${employeeId}?month_year=${monthYear}`), { headers: authHeaders });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to load late-day details.');
        return;
      }
      setDays(data.days || []);
      setPolicy(data.policy || null);
    } catch {
      setError('Failed to load late-day details.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employeeId, monthYear]);

  const waive = async (date: string) => {
    const reason = (reasonDraft[date] || '').trim();
    if (reason.length < 3) {
      setRowError((p) => ({ ...p, [date]: 'Write why this day is waived.' }));
      return;
    }
    const file = fileDraft[date] || null;
    if (file && file.size > 5 * 1024 * 1024) {
      setRowError((p) => ({ ...p, [date]: 'Attachment must be 5MB or smaller.' }));
      return;
    }
    setRowError((p) => ({ ...p, [date]: '' }));
    setBusyDate(date);
    try {
      const file_base64 = file
        ? await new Promise<string>((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(String(r.result).split(',')[1] || '');
            r.onerror = () => reject(new Error('Could not read the file.'));
            r.readAsDataURL(file);
          })
        : undefined;
      const res = await fetch(apiUrl('/api/payroll/late-waivers'), {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ employee_id: employeeId, waiver_date: date, reason, file_base64, file_name: file?.name, file_mimetype: file?.type })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRowError((p) => ({ ...p, [date]: data.error || 'Could not waive this day.' }));
        return;
      }
      setFileDraft((p) => ({ ...p, [date]: null }));
      await load();
    } catch (e: any) {
      setRowError((p) => ({ ...p, [date]: e.message || 'Could not waive this day.' }));
    } finally {
      setBusyDate(null);
    }
  };

  const openAttachment = async (day: LateDay) => {
    if (!day.waiver_id) return;
    const win = window.open('', '_blank');
    try {
      const res = await fetch(apiUrl(`/api/payroll/late-waivers/${day.waiver_id}/attachment`), { headers: authHeaders });
      if (!res.ok) throw new Error();
      const url = URL.createObjectURL(await res.blob());
      if (win) win.location.href = url;
      else window.location.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch {
      win?.close();
      setError('Could not open the attachment.');
    }
  };

  const unwaive = async (day: LateDay) => {
    if (!day.waiver_id) return;
    setBusyDate(day.date);
    try {
      const res = await fetch(apiUrl(`/api/payroll/late-waivers/${day.waiver_id}`), { method: 'DELETE', headers: authHeaders });
      if (res.ok) await load();
    } finally {
      setBusyDate(null);
    }
  };

  const countedLate = days.filter((d) => !d.waived && !d.extreme).length;
  const countedExtremeLate = days.filter((d) => !d.waived && d.extreme).length;
  // Extreme = 0: both kinds counted together (lib/lateDeduction.ts).
  const combined = latesCombined(policy);
  const { late: deductionDays, extreme: extremeDeductionDays } = lateDeductions(countedLate, countedExtremeLate, policy);

  return (
    <div className="liquid-glass-backdrop fixed inset-0 z-[80] flex items-center justify-center p-4" onClick={onClose}>
      <div className="w-full max-w-md" onClick={(e) => e.stopPropagation()}>
      <div className="liquid-glass liquid-glass-in rounded-[32px] max-h-[85vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/50">
          <div>
            <h2 className="text-sm font-semibold text-slate-800">Late Days — {employeeName}</h2>
            <p className="text-[11px] text-slate-500">{monthLabel(monthYear)}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="liquid-glass-chip w-8 h-8 rounded-full flex items-center justify-center text-slate-500">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {loading ? (
            <LoadingBlock />
          ) : error ? (
            <p className="text-xs text-rose-600 text-center py-10">{error}</p>
          ) : days.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-10">No late days this month.</p>
          ) : (
            <>
              <div className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-[11px] text-slate-600 space-y-1">
                {combined ? (
                  <p data-testid="late-days-combined">
                    {countedLate} Delay + {countedExtremeLate} Extreme Delay = {countedLate + countedExtremeLate} counted late day
                    {countedLate + countedExtremeLate === 1 ? '' : 's'}
                    {policy ? ` — every ${policy.lates_per_deduction_day} lates of either kind deducts 1 day's pay` : ''} →{' '}
                    <span className="font-semibold text-rose-600">{deductionDays} day{deductionDays === 1 ? '' : 's'}</span> deducted.
                  </p>
                ) : (
                <>
                <p>
                  {countedLate} counted Delay day{countedLate === 1 ? '' : 's'}
                  {policy ? ` — every ${policy.lates_per_deduction_day} lates deducts 1 day's pay` : ''} →{' '}
                  <span className="font-semibold text-rose-600">{deductionDays} day{deductionDays === 1 ? '' : 's'}</span> deducted.
                </p>
                <p>
                  {countedExtremeLate} counted Extreme Delay day{countedExtremeLate === 1 ? '' : 's'}
                  {policy ? ` — every ${policy.extreme_lates_per_deduction_day} deducts 1 day's pay` : ''} →{' '}
                  <span className="font-semibold text-rose-600">{extremeDeductionDays} day{extremeDeductionDays === 1 ? '' : 's'}</span> deducted.
                </p>
                </>
                )}
              </div>
              <div className="space-y-2">
                {days.map((d) => (
                  <div
                    key={d.date}
                    className={`border rounded-lg p-2.5 ${d.waived ? 'border-slate-200 bg-slate-50/60' : d.extreme ? 'border-rose-200 bg-rose-50/60' : 'border-amber-200 bg-amber-50/60'}`}
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <p className={`text-xs font-medium ${d.waived ? 'text-slate-400 line-through' : 'text-slate-800'}`}>
                          {dateLabel(d.date)}
                          {d.extreme && (
                            <span className="ml-1.5 text-[9px] font-semibold uppercase tracking-wide text-rose-600 bg-rose-100 px-1.5 py-0.5 rounded-full">
                              Extreme
                            </span>
                          )}
                        </p>
                        {d.waived && d.reason && <p className="text-[10px] text-slate-500 mt-0.5">Waived: {d.reason}</p>}
                        {d.waived && d.attachment_name && (
                          <button type="button" onClick={() => openAttachment(d)} className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-semibold text-blue-700 hover:underline">
                            <Paperclip className="w-3 h-3" /> {d.attachment_name}
                          </button>
                        )}
                      </div>
                      {d.waived ? (
                        <button
                          onClick={() => unwaive(d)}
                          disabled={busyDate === d.date}
                          className="flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-slate-500 hover:text-blue-600 border border-slate-200 rounded-md disabled:opacity-50"
                        >
                          {busyDate === d.date ? <Spinner size={12} /> : <Undo2 className="w-3 h-3" />} Un-waive
                        </button>
                      ) : (
                        <button
                          onClick={() => waive(d.date)}
                          disabled={busyDate === d.date || (reasonDraft[d.date] || '').trim().length < 3}
                          title={(reasonDraft[d.date] || '').trim().length < 3 ? 'Write the reason first' : undefined}
                          className="px-2 py-1 text-[11px] font-semibold text-amber-700 hover:text-amber-900 bg-amber-100 hover:bg-amber-200 rounded-md disabled:opacity-50"
                        >
                          {busyDate === d.date ? <Spinner size={12} /> : 'Waive'}
                        </button>
                      )}
                    </div>
                    {!d.waived && (
                      <div className="mt-2 space-y-1.5">
                        <label className="block">
                          <span className="sr-only">Reason</span>
                          <input
                            type="text"
                            required
                            value={reasonDraft[d.date] || ''}
                            onChange={(e) => setReasonDraft((prev) => ({ ...prev, [d.date]: e.target.value }))}
                            placeholder="Reason * — e.g. approved late start, client meeting"
                            className="w-full px-2 py-1.5 text-[11px] bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-400"
                          />
                        </label>
                        <div className="flex items-center gap-2">
                          <label className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-slate-600 bg-white border border-slate-200 rounded-md cursor-pointer hover:bg-slate-50">
                            <Paperclip className="w-3 h-3" /> {fileDraft[d.date] ? 'Change file' : 'Attach file (optional)'}
                            <input
                              type="file"
                              accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx"
                              className="sr-only"
                              onChange={(e) => {
                                const f = e.target.files?.[0] || null;
                                setFileDraft((prev) => ({ ...prev, [d.date]: f }));
                                e.target.value = '';
                              }}
                            />
                          </label>
                          {fileDraft[d.date] && (
                            <span className="flex items-center gap-1 min-w-0 text-[10px] text-slate-600">
                              <span className="truncate max-w-[180px]">{fileDraft[d.date]!.name}</span>
                              <button type="button" aria-label="Remove file" onClick={() => setFileDraft((prev) => ({ ...prev, [d.date]: null }))} className="text-slate-400 hover:text-rose-600">
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          )}
                        </div>
                        {rowError[d.date] && <p className="text-[10px] text-rose-600">{rowError[d.date]}</p>}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="px-5 py-4 border-t border-white/50">
          <button type="button" onClick={onClose} className="liquid-glass-button rounded-full w-full px-4 py-2 text-xs font-semibold">
            Done
          </button>
        </div>
      </div>
      </div>
    </div>
  );
};