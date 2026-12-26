/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> Approvals -> Queue: request type names, how long each has
// waited, search, Group by, Sort and "Approve all". Shared by the server
// (GET /api/approvals?queue=1 — ApprovalRoutes.ts), which does the grouping
// over the whole queue, and the page, which gets only the rows it shows.

export interface QueueRow {
  id: number;
  source_type: string;
  status: string;
  created_at?: any;
  awaiting_approver?: any;
  current_step: any;
  total_steps: any;
  requested_by: any;
  requested_by_name?: string | null;
  requested_by_code?: string | null;
  requested_by_designation?: string | null;
  requested_by_department?: string | null;
  source_label?: string;
  source_category?: string | null;
  source_amount?: number | null;
  current_approver_name?: string | null;
  current_approver_ids?: number[];
  conveyance_disburser_step?: boolean;
}

const TYPE_LABEL: Record<string, string> = {
  attendance: 'Remote Attendance',
  bill_claim: 'Bill Claim',
  attendance_correction: 'Attendance Correction',
  leave_application: 'Leave Application',
  asset_requisition: 'Asset Requisition',
  vehicle_requisition: 'Vehicle Requisition',
  mobile_limit_request: 'Mobile Limit Request',
  advance_request: 'Loan / Advance Request'
};
export const requestTypeLabel = (r: { source_type: string }): string => TYPE_LABEL[r.source_type] || 'Check In/Out';

export const daysWaiting = (r: { created_at?: any }) => Math.max(0, Math.floor((Date.now() - new Date(r.created_at).getTime()) / 86400000));
export type AgeBand = 'old' | 'mid' | 'today';
export const ageBand = (r: { created_at?: any }): AgeBand => (daysWaiting(r) >= 3 ? 'old' : daysWaiting(r) >= 1 ? 'mid' : 'today');
const AGE_LABEL: Record<AgeBand, string> = { old: 'Waiting 3+ days', mid: '1–2 days', today: 'Today' };
const AGE_ORDER = ['Waiting 3+ days', '1–2 days', 'Today', 'Decided'];

export const QUEUE_GROUPS = ['type', 'who', 'dept', 'waiting', 'age', 'none'] as const;
export type QueueGroup = (typeof QUEUE_GROUPS)[number];
export const QUEUE_SORTS = ['old', 'new', 'amount', 'name'] as const;
export type QueueSort = (typeof QUEUE_SORTS)[number];

const at = (r: QueueRow) => new Date(r.created_at).getTime();
const SORTERS: Record<QueueSort, (a: QueueRow, b: QueueRow) => number> = {
  old: (a, b) => at(a) - at(b) || a.id - b.id,
  new: (a, b) => at(b) - at(a) || b.id - a.id,
  amount: (a, b) => (Number(b.source_amount) || 0) - (Number(a.source_amount) || 0) || a.id - b.id,
  name: (a, b) => String(a.requested_by_name || '').localeCompare(String(b.requested_by_name || '')) || a.id - b.id
};

const groupKey = (r: QueueRow, by: QueueGroup): string => {
  if (by === 'none') return '';
  if (by === 'type') return requestTypeLabel(r);
  if (by === 'who') return `${r.requested_by_name || `User #${r.requested_by}`}${r.requested_by_code ? ` · ${r.requested_by_code}` : ''}`;
  if (by === 'dept') return r.requested_by_department || 'No department';
  if (r.status !== 'pending') return 'Decided';
  return by === 'waiting' ? r.current_approver_name || 'No approver set' : AGE_LABEL[ageBand(r)];
};

const matches = (r: QueueRow, needle: string) =>
  [requestTypeLabel(r), r.source_label, r.source_category, r.requested_by_name, r.requested_by_code, r.requested_by_designation, r.requested_by_department, r.current_approver_name]
    .join(' ')
    .toLowerCase()
    .includes(needle);

// "Approve all" on a group: only the ones this account may decide and that
// need nothing else filled in (Bill Claim's last Layer — Bill / Approved
// Amount / voucher —, the Vehicle and Asset steps that assign or hand out).
export const canQuickApprove = (r: QueueRow, me: { id: number; superadmin: boolean }): boolean => {
  if (r.status !== 'pending' || Number(r.awaiting_approver) === 1) return false;
  if (!(me.superadmin || (r.current_approver_ids || []).includes(me.id))) return false;
  if (r.conveyance_disburser_step) return false;
  const last = Number(r.current_step) >= Number(r.total_steps);
  return !(last && ['bill_claim', 'vehicle_requisition', 'asset_requisition'].includes(r.source_type));
};

export interface QueueGroupInfo<T> {
  key: string;
  count: number;
  old: number; // waiting 3+ days
  money: number; // Bill Claims and loans
  quick: T[]; // what "Approve all" would approve
  list: T[];
}

export function buildQueue<T extends QueueRow>(
  rows: T[],
  opts: { q: string; types: string[]; group: QueueGroup; sort: QueueSort; me: { id: number; superadmin: boolean } }
): { total: number; types: [string, number][]; groups: QueueGroupInfo<T>[] } {
  const types = new Map<string, number>();
  for (const r of rows) types.set(requestTypeLabel(r), (types.get(requestTypeLabel(r)) || 0) + 1);
  const needle = opts.q.trim().toLowerCase();
  const shown = rows.filter((r) => (!opts.types.length || opts.types.includes(requestTypeLabel(r))) && (!needle || matches(r, needle))).sort(SORTERS[opts.sort]);
  const map = new Map<string, T[]>();
  for (const r of shown) {
    const k = groupKey(r, opts.group);
    const l = map.get(k);
    if (l) l.push(r);
    else map.set(k, [r]);
  }
  const groups = [...map.entries()]
    .map(([key, list]) => ({
      key,
      list,
      longest: list.reduce((m, r) => Math.max(m, daysWaiting(r)), 0),
      count: list.length,
      old: list.filter((r) => r.status === 'pending' && ageBand(r) === 'old').length,
      money: list.reduce((t, r) => t + (r.source_type === 'bill_claim' || r.source_type === 'advance_request' ? Number(r.source_amount) || 0 : 0), 0),
      quick: list.filter((r) => canQuickApprove(r, opts.me))
    }))
    .sort((a, b) => (opts.group === 'age' ? AGE_ORDER.indexOf(a.key) - AGE_ORDER.indexOf(b.key) : b.longest - a.longest || a.key.localeCompare(b.key)))
    .map(({ longest, ...g }) => g);
  return { total: rows.length, types: [...types.entries()].sort((a, b) => b[1] - a[1]), groups };
}
