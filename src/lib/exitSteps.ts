/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Exit / Offboarding: how far an exit has got and the one thing to do next.
// Accept -> take things back -> department clearance -> settlement. Used by
// the list (ExitOffboardingPanel.tsx) and the person's page (ExitPersonView.tsx).

export const JOB_BASES = ['Permanent', 'Probation', 'Contractual', 'Intern'];
export const sameBase = (a: string | null | undefined, b: string) => String(a || '').trim().toLowerCase() === b.toLowerCase();

export interface ClearanceItem {
  id: number;
  department: string;
  item_label: string;
  is_cleared: boolean;
  remarks: string | null;
  approver_user_id: number | null;
  approver_name: string | null;
}
export interface Settlement {
  id: number;
  unused_leave_days: number;
  unused_leave_encashment: number;
  gratuity_amount: number;
  outstanding_dues: number;
  other_additions: number;
  other_deductions: number;
  net_payable: number;
  notes: string | null;
  status: 'draft' | 'approved' | 'paid';
  paid_at?: string | null;
}
export interface ExitRequest {
  id: number;
  user_id: number;
  user_name: string | null;
  user_email: string | null;
  employee_code?: string | null;
  department?: string | null;
  designation?: string | null;
  // Only with the layer "exit_job_base".
  job_base?: string | null;
  job_base_since?: string | null;
  exit_type: 'resignation' | 'termination';
  reason: string | null;
  notice_date: string | null;
  last_working_day: string | null;
  status: 'pending' | 'clearance' | 'settled' | 'cancelled';
  // HR's list only: still working here, and when the exit made them Inactive (ExitLastDay.ts).
  employee_active?: boolean;
  separated_at?: string | null;
  needs_review?: boolean;
  requested_by_name: string | null;
  created_at: string;
  clearance_items: ClearanceItem[];
  settlement: Settlement | null;
}
export interface BlockingDue {
  key: string;
  kind: string;
  label: string;
  amount: number | null;
}

export type Stage = 'accept' | 'return' | 'clear' | 'pay' | 'finished' | 'cancelled';
export const STAGES: Stage[] = ['accept', 'return', 'clear', 'pay'];

const isThing = (d: BlockingDue) => d.kind === 'asset' || d.kind === 'sim';

export function stageOf(r: ExitRequest, dues: BlockingDue[]): Stage {
  if (r.status === 'cancelled') return 'cancelled';
  // Settled long ago without a paid Full & Final still waits for the payment.
  if (r.status === 'settled') return r.settlement && r.settlement.status !== 'paid' ? 'pay' : 'finished';
  if (r.status === 'pending') return 'accept';
  if (dues.some(isThing)) return 'return';
  if (r.clearance_items.some((c) => !c.is_cleared)) return 'clear';
  return 'pay';
}

export const joinWords = (a: string[]) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
export const taka = (n: number) => `৳${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** What the list says under the four bars, and on its button. */
export function nextStep(r: ExitRequest, dues: BlockingDue[]): { text: string; button: string } {
  const things = dues.filter(isThing);
  switch (stageOf(r, dues)) {
    case 'accept':
      return { text: `${r.exit_type === 'termination' ? 'Termination' : 'Resignation'} to accept`, button: 'Accept' };
    case 'return': {
      const sims = things.filter((d) => d.kind === 'sim').length;
      const names = [...things.filter((d) => d.kind === 'asset').map((d) => d.label), ...(sims ? [sims > 1 ? `${sims} SIMs` : 'SIM'] : [])];
      return { text: `${names.length > 2 ? `${names[0]} and ${names.length - 1} more` : joinWords(names)} to return`, button: `Take back ${things.length}` };
    }
    case 'clear': {
      const open = r.clearance_items.filter((c) => !c.is_cleared).map((c) => c.department);
      return { text: `${open.length > 3 ? `${open.length} departments` : joinWords(open)} to clear`, button: 'Clear' };
    }
    case 'pay':
      if (dues.some((d) => d.kind === 'loan')) return { text: 'Loan to deduct', button: 'Settle' };
      return { text: r.settlement && r.settlement.net_payable ? `Ready to pay ${taka(r.settlement.net_payable)}` : 'Ready to settle', button: 'Settle' };
    case 'finished':
      return { text: 'Paid and settled', button: 'View' };
    default:
      return { text: 'Cancelled', button: 'View' };
  }
}

const ymd = (v: string | null | undefined) => {
  const s = String(v || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};
export const todayDhaka = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
export const daysBetween = (a: string | null | undefined, b: string | null | undefined) => {
  const x = ymd(a);
  const y = ymd(b);
  return x && y ? Math.round((Date.parse(`${y}T00:00:00Z`) - Date.parse(`${x}T00:00:00Z`)) / 86400000) : null;
};
export const nextDay = (v: string | null | undefined) => {
  const s = ymd(v);
  return s ? new Date(Date.parse(`${s}T00:00:00Z`) + 86400000).toISOString().slice(0, 10) : null;
};
export const daysLeft = (r: ExitRequest) => daysBetween(todayDhaka(), r.last_working_day);
export const fmtDay = (v: string | null | undefined, year = true) => {
  const s = ymd(v);
  return s ? new Date(`${s}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' }) : '—';
};
export const leftText = (r: ExitRequest, stage: Stage) => {
  if (stage === 'finished') return 'Finished';
  if (stage === 'cancelled') return 'Cancelled';
  const n = daysLeft(r);
  if (n === null) return 'No last day set';
  return n === 0 ? 'Last day today' : n > 0 ? `${plural(n, 'day')} left` : `${plural(-n, 'day')} past`;
};
/** Accepted, past the last day, and still Active because HR has to say so first. */
export const toReview = (r: ExitRequest) => r.status === 'clearance' && r.employee_active === true && !r.separated_at && (daysLeft(r) ?? 0) < 0;
export const personLine = (r: ExitRequest) => [r.employee_code, r.designation, r.department].filter(Boolean).join(' · ');
