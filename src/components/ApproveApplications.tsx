/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useLiveRefresh } from '../lib/liveRefresh';
import { RequestDetailsInline, RequestDetailsPopup } from './RequestDetails';
import { RowDetailCells, colsFor } from './ApprovalRowCells';
import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Capacitor } from '@capacitor/core';
import { ArrowLeft, ShieldCheck, Inbox, CheckCircle2, XCircle, RefreshCw, MapPin, X, Package, Paperclip, Car, Wallet, UserPlus, Search, SlidersHorizontal, Undo2, Check } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { Spinner } from './Spinner';
import { confirmDialog } from '../lib/confirmDialog';
import { EmptyInfo, EmptyInfoText } from './AssetEmpties';
import { AssetFulfillModal } from './AssetFulfillModal';
import { AssetRequisitionEditItemsModal } from './AssetRequisitionEditItemsModal';
import { ModulePath } from './ModulePath';
import { usePhoneHeaderTitle } from '../lib/headerPageTitle';
import { useIsPhone } from '../lib/useScrolling';
import { BillClaimReference, BillClaimItem, ClaimRecord } from '../types';
import ClaimLocationMap from './ClaimLocationMap';
import { ClaimBillLines } from './ClaimBillLines';
import { formatDate } from '../lib/formatDate';
import { ApprovalHistory } from './ApprovalHistory';
import { ClaimChangesNotice, ClaimReviewFields, ReclaimTick, ReturnButton } from './ClaimReviewBits';
import { SelfBodySkeleton } from './SelfPageSkeleton';
import { ApproverSignatureCard } from './ApproverSignatureCard';

import { SearchSelect } from './Combobox';
import { formatDuration } from '../lib/rideDuration';
import { ChangeTripPopup, tripTitle, clock } from './RideTrip';
import { DriverOption, driverOptionLabel, sortDrivers, driverBusy } from '../lib/driverPicker';
import { rideTimeOf, vehicleChoices, type SlotVehicle } from '../lib/vehicleSlots';
interface ApproveApplicationsProps {
  token: string;
  onBack: () => void;
}

// One row from GET /api/my-approvals — see PendingApprovalsCard.tsx for the
// original, narrower version of this same shape.
interface MyApprovalItem extends ClaimReviewFields {
  id: number;
  source_type: 'attendance' | 'claim' | 'bill_claim' | 'attendance_correction' | 'leave_application' | 'leave_reliever' | 'leave_direct' | 'exit_clearance' | 'asset_requisition' | 'vehicle_requisition' | 'mobile_limit_request' | 'advance_request' | 'hr_action';
  source_id: number;
  source_label: string;
  source_amount: number | null;
  requested_by: number;
  requested_by_name: string | null;
  current_step: number | null;
  total_steps: number | null;
  // No Supervisor or Approval Template set — listed because this is a Superadmin.
  no_approver?: boolean;
  // Nobody active is on its current Layer any more — a Superadmin decides.
  layer_stuck?: boolean;
  created_at: string;
  // The requester's Employee ID / Designation / Department (search).
  requested_by_code?: string | null;
  requested_by_designation?: string | null;
  requested_by_department?: string | null;
  // Every earlier Layer's decision before it reached this account (the
  // card's "Before it reached you" box) — GET /api/my-approvals.
  trail?: TrailStep[];
  // Only present on a 'bill_claim' item — every Check In/Out (check-in/out)
  // this Bill Claim's Amount was built from, each with its own
  // location, so the approver can see exactly where it happened before
  // deciding. Empty/absent when the claim has no Check In/Out attached
  // (a plain hand-entered Amount).
  claim_refs?: BillClaimReference[];
  // Only on a 'bill_claim' item — the claim's bills (category / date / amount).
  claim_items?: BillClaimItem[];
  // Running Approved Amount — set once an EARLIER Layer (e.g. the
  // Department/Direct Supervisor auto-layer at step 1) has already edited
  // it on a still-pending 'bill_claim'. Used as this Layer's pre-fill
  // instead of the full Claim Amount, so a partial-approval edit carries
  // forward through the rest of the chain. Null until someone has edited it.
  source_approved_amount?: number | null;
  // Only present on an 'asset_requisition' item — the full requisition
  // (itemized line items, reason, urgency, target date, attachment) behind
  // this item's one-line source_label, shown when the card is clicked. See
  // GET /api/my-approvals's assetRequisitionDetails.
  // Only on a 'vehicle_requisition' item: what the ride is for and when.
  vehicle_requisition_details?: {
    purpose: string;
    pickup_location: string;
    destination: string;
    ride_date: string;
    start_time: string;
    estimated_duration_hours: number;
    // Round trip / Drop & pick up / One way — the approver may change it.
    trip_type?: 'round' | 'drop_pickup' | 'one_way';
    pickup_mode?: 'time' | 'call' | null;
    pickup_at?: string | null;
  } | null;
  asset_requisition_details?: {
    asset_category: string;
    reason: string;
    urgency: 'low' | 'medium' | 'high';
    target_date: string | null;
    has_attachment: boolean;
    attachment_filename: string | null;
    items: ({ id?: number; item_name: string; purpose: string; unit: string; quantity: number; source?: string; original_quantity?: number | null } & EmptyInfo)[];
  } | null;
  // True only for a 'vehicle_requisition' item sitting on its Template's
  // FINAL Layer, when that Layer's Approver Type is 'vehicle_maintainer'
  // (see server.ts's approval_template_steps.approver_type migration
  // comment). Such a Layer skips Approve/Reject entirely — the card below
  // shows "Assign Vehicle & Driver" instead, and submitting it both closes
  // this approval and confirms the ride (PUT .../approve-and-assign in
  // VehicleManagementRoutes.ts).
  vehicle_maintainer_bypass?: boolean;
  // Asset Requisition on its Template's 'asset_fulfiller' Layer — this
  // approver gets Fulfill & Hand Over instead of Approve/Reject.
  asset_fulfiller_bypass?: boolean;
  // Bill claim on its Template's 'conveyance_disburser' Layer — Approve
  // here also pays it out (own Bill + voucher no).
  conveyance_disburser_bypass?: boolean;
  // This account was asked in as an ad-hoc approver: who asked, and why.
  // Approve sends it back to them; Reject rejects it.
  adhoc?: { added_by: number | null; added_by_name: string | null; note: string | null } | null;
  // This account may ask one more person to approve first ("Add approver").
  can_add_adhoc?: boolean;
  // Requester's Supervisor Layer — may edit the items before approving.
  can_edit_asset_items?: boolean;
  // Only on an 'hr_action' item (HR Operations — Promotion, Increment,
  // Transfer…): the Employee and every FROM -> TO change being approved.
  hr_action_details?: {
    action_label: string;
    employee_name: string | null;
    employee_code: string | null;
    effective_date: string | null;
    reason: string | null;
    from: Record<string, any>;
    to: Record<string, any>;
    history: { action: string; by_name: string; step_label?: string | null; remarks?: string | null; at: string }[];
  } | null;
}

// FROM -> TO rows for an HR action card.
const HR_CHANGE_FIELDS: [string, string, boolean?][] = [
  ['designation', 'Designation'],
  ['department', 'Department'],
  ['branch', 'Branch'],
  ['supervisor', 'Supervisor'],
  ['grade', 'Grade'],
  ['gross_salary', 'Gross Salary', true],
  ['probation_end_date', 'Probation Until'],
  ['contract_end_date', 'Contract Until']
];
const hrChangeRows = (d: NonNullable<MyApprovalItem['hr_action_details']>) =>
  HR_CHANGE_FIELDS.filter(([k]) => d.to[k] !== undefined && d.to[k] !== null && d.to[k] !== '').map(([k, label, isMoney]) => {
    const f = (v: any) => (v === undefined || v === null || v === '' ? '—' : isMoney ? `৳${Number(v).toLocaleString('en-BD')}` : String(v));
    return { label, from: f(d.from[k]), to: f(d.to[k]) };
  });

type AvailableVehicle = SlotVehicle;


// Two letters for the requester's round tile on a phone card.
const initialsOf = (name: string) => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts.length === 1 ? parts[0].slice(0, 2) : parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
};

interface TrailStep {
  step: number | null;
  who: string | null;
  role: string | null;
  action: 'approved' | 'rejected' | 'returned';
  remarks: string | null;
  at: string | null;
  changes: string[];
}

// "15 Nov 2026, 4:05 PM" from a DB time ("YYYY-MM-DD HH:MM:SS") or ISO.
const whenOf = (v: string | null | undefined) => {
  if (!v) return '';
  const d = new Date(String(v).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return String(v);
  return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
};
// Whole days since it was submitted (0 = today).
const ageDays = (v: string | null | undefined) => {
  const d = new Date(String(v || '').replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return 0;
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  return Math.max(0, Math.round((start(new Date()) - start(d)) / 864e5));
};
const ageChip = (days: number) =>
  days >= 3
    ? 'bg-rose-50 text-rose-700 border-rose-200'
    : days >= 1
      ? 'bg-amber-50 text-amber-700 border-amber-200'
      : 'bg-emerald-50 text-emerald-700 border-emerald-200';
const ageText = (days: number) => (days === 0 ? 'today' : days === 1 ? '1 day ago' : `${days} days ago`);

// "Before it reached you": every earlier Layer — who, what, when, remarks and
// what they changed. Long ones stay short: only the last two steps are open
// (plus any that changed something or was a Return); the rest fold into one
// line, and a long remark shows two lines with "more".
const TrailBox: React.FC<{ trail: TrailStep[]; nextStep: number | null; className?: string }> = ({ trail, nextStep, className = '' }) => {
  const [all, setAll] = useState(false);
  const [openNotes, setOpenNotes] = useState<Set<number>>(new Set());
  if (!trail.length) return null;
  const keep = (t: TrailStep, i: number) => all || i >= trail.length - 2 || t.changes.length > 0 || t.action === 'returned';
  const hidden = trail.filter((t, i) => !keep(t, i)).length;
  const actionStyle: Record<string, string> = { approved: 'text-emerald-700', returned: 'text-amber-700', rejected: 'text-rose-700' };
  const actionLabel: Record<string, string> = { approved: 'Approved', returned: 'Returned', rejected: 'Rejected' };
  return (
    <div className={`rounded-xl border border-indigo-100 bg-indigo-50/40 px-3 py-2.5 text-xs text-slate-700 ${className}`}>
      <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-800 mb-1.5">Before it reached you</div>
      {hidden > 0 && (
        <button type="button" onClick={(e) => { e.stopPropagation(); setAll(true); }} className="w-full text-left py-1.5 border-t border-dashed border-indigo-100 text-indigo-700 font-semibold hover:underline">
          {hidden} earlier step{hidden === 1 ? '' : 's'} — show
        </button>
      )}
      {trail.map((t, i) =>
        !keep(t, i) ? null : (
          <div key={i} className="flex gap-2.5 py-1.5 border-t border-dashed border-indigo-100">
            <span
              className={`shrink-0 w-5 h-5 rounded-full flex items-center justify-center ${
                t.action === 'approved' ? 'bg-emerald-100 text-emerald-700' : t.action === 'returned' ? 'bg-amber-100 text-amber-700' : 'bg-rose-100 text-rose-700'
              }`}
            >
              {t.action === 'approved' ? <Check className="w-3 h-3" /> : t.action === 'returned' ? <Undo2 className="w-3 h-3" /> : <X className="w-3 h-3" />}
            </span>
            <div className="min-w-0 flex-1">
              <div className="leading-snug">
                <b className="text-slate-900">{t.step ? `Layer ${t.step} · ` : ''}{t.who || 'Someone'}</b>
                {t.role && <span className="text-slate-500"> ({t.role})</span>}
                {' · '}
                <span className={`font-bold ${actionStyle[t.action] || ''}`}>{actionLabel[t.action] || t.action}</span>
                {t.at && <span className="text-slate-400"> · {whenOf(t.at)}</span>}
              </div>
              {t.remarks && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenNotes((cur) => {
                      const n = new Set(cur);
                      if (n.has(i)) n.delete(i);
                      else n.add(i);
                      return n;
                    });
                  }}
                  className={`mt-0.5 block text-left text-slate-600 break-words ${openNotes.has(i) ? '' : 'line-clamp-2'}`}
                  title={openNotes.has(i) ? 'Show less' : 'Show all'}
                >
                  “{t.remarks}”
                </button>
              )}
              {t.changes.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {t.changes.map((c, j) => (
                    <span key={j} className="px-2 py-0.5 rounded-md bg-orange-50 border border-orange-200 text-orange-800 font-semibold">
                      Changed · {c}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )
      )}
      <div className="flex gap-2.5 pt-1.5 border-t border-dashed border-indigo-100 items-center">
        <span className="shrink-0 w-5 h-5 rounded-full bg-orange-100 text-orange-700 flex items-center justify-center text-[10px] font-extrabold">{nextStep ?? trail.length + 1}</span>
        <span className="font-bold text-orange-700">Now waiting on you</span>
      </div>
    </div>
  );
};

// One filter chip (type / waiting time) with its count.
const FilterChip: React.FC<{ label: string; n: number; on: boolean; dot?: string; onClick: () => void }> = ({ label, n, on, dot, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    aria-pressed={on}
    className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold whitespace-nowrap transition-colors ${
      on ? 'bg-[var(--g-accent,#ff6700)] border-transparent text-white' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
    }`}
  >
    {dot && <span className={`w-1.5 h-1.5 rounded-full ${dot}`} />}
    {label}
    <span className={`px-1.5 rounded-full text-[11px] ${on ? 'bg-white/25 text-white' : 'bg-slate-100 text-slate-500'}`}>{n}</span>
  </button>
);

// Requests of the same kind share one filter chip (the three Leave sources).
const typeKeyOf = (t: string) => (t === 'leave_application' || t === 'leave_direct' || t === 'leave_reliever' ? 'leave' : t);

const sourceTitle = (t: MyApprovalItem['source_type']) =>
  t === 'bill_claim'
    ? 'Bill Claim'
    : t === 'attendance_correction'
    ? 'Timesheet Correction'
    : t === 'leave_application'
    ? 'Leave Application'
    : t === 'leave_reliever'
    ? 'Leave Application \u2014 Reliever Review'
    : t === 'leave_direct'
    ? 'Leave Application'
    : t === 'attendance'
    ? 'Remote Attendance'
    : t === 'exit_clearance'
    ? 'Exit Clearance'
    : t === 'asset_requisition'
    ? 'Asset Requisition'
    : t === 'vehicle_requisition'
    ? 'Vehicle Requisition'
    : t === 'mobile_limit_request'
    ? 'Mobile Limit Request'
    : t === 'advance_request'
    ? 'Loan / Advance Request'
    : t === 'hr_action'
    ? 'HR Action'
    : 'Check In/Out';

// "Self Service" -> "Approve Application" — reachable from the Navbar/Sidebar
// like Leave Application/Timesheet, but NOT gated to Admin Panel access or any
// role: shown to every logged-in account, the same "Role Permissiveness"
// philosophy as the Dashboard's Pending Approvals card (PendingApprovalsCard,
// still shown there too — this is the same data as a dedicated full page
// instead of a small card), because a Template Layer or a Leave Application's
// Reliever can be ANY account, role='user' included. Pulls every request
// currently waiting on this account across every workflow (Remote Attendance,
// Bill Claim, Timesheet Correction, Leave Application, and Leave
// Application Reliever review, and Exit/Offboarding Clearance) from GET
// /api/my-approvals and lets them Approve/Reject right here. A
// 'leave_reliever' item is routed to its own POST
// /api/leave-applications/:id/reliever-decision, and an 'exit_clearance' item
// to its own POST /api/exit-clearance-items/:id/decision, instead of the
// generic POST /api/my-approvals/:id/act every other source_type uses, since
// neither is an approval_requests row — see the design note on GET
// /api/my-approvals server-side.
export const ApproveApplications: React.FC<ApproveApplicationsProps> = ({ token, onBack }) => {
  usePhoneHeaderTitle('Approve Application');
  // Phone: each request is a Directory-style card (tinted by how it stands)
  // on the page instead of a row inside one big white panel.
  const isPhone = useIsPhone();
  // Same isNativeApp split as LeaveManage.tsx / Timesheet.tsx: the
  // web build keeps the module-path breadcrumb + Back button, the Android
  // APK build hides both — the bottom nav is the only way to leave this
  // section there.
  const isNativeApp = Capacitor.isNativePlatform();
  const authHeaders = { Authorization: `Bearer ${token}` };
  const [items, setItems] = useState<MyApprovalItem[]>([]);
  // Filters (Pending list): search, kind, how long it has waited, when it
  // was submitted, who sent it, and the order. They only narrow what is
  // shown — Select all / Approve selected act on what is shown.
  const [fq, setFq] = useState('');
  const [fType, setFType] = useState('all');
  const [fAge, setFAge] = useState<'all' | 'today' | 'mid' | 'old'>('all');
  const [fWhen, setFWhen] = useState<'any' | 'today' | '7' | '30' | 'custom'>('any');
  const [fFrom, setFFrom] = useState('');
  const [fTo, setFTo] = useState('');
  const [fWho, setFWho] = useState('');
  const [fSort, setFSort] = useState<'oldest' | 'newest'>('oldest');
  const [filterSheet, setFilterSheet] = useState(false);
  // "One row" (a table per kind of request, one line each) or "Detailed"
  // (the cards); remembered on this device. Phones always get the cards.
  const LAYOUT_KEY = 'chr_approvals_layout';
  const [layout, setLayoutState] = useState<'row' | 'card'>(() => {
    try {
      return localStorage.getItem(LAYOUT_KEY) === 'card' ? 'card' : 'row';
    } catch {
      return 'row';
    }
  });
  const setLayout = (v: 'row' | 'card') => {
    setLayoutState(v);
    try {
      localStorage.setItem(LAYOUT_KEY, v);
    } catch {
      // storage unavailable — the choice lasts until the page is left
    }
  };
  // Rows opened to show their full card underneath.
  const [openRows, setOpenRows] = useState<Set<string>>(new Set());
  const toggleRow = (k: string) =>
    setOpenRows((cur) => {
      const n = new Set(cur);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  // The details popup opened from a row.
  const [detailsOf, setDetailsOf] = useState<MyApprovalItem | null>(null);
  // Pending queue, or this account's own approve / reject history.
  const [view, setView] = useState<'pending' | 'history'>('pending');
  const [loading, setLoading] = useState(true);
  const [actingKey, setActingKey] = useState<string | null>(null);
  const [remarksDraft, setRemarksDraft] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  // Approved Amount draft for a 'bill_claim' item — editable on EVERY Layer,
  // not just the last one (so the Supervisor auto-layer, or any earlier
  // Template Layer, can partially-approve just like the final approver
  // always could). Pre-filled with source_approved_amount when an earlier
  // Layer already set one, otherwise the full Claim Amount (approve as
  // claimed by default). Remaining Amount is derived from this, never its
  // own state. Edits made on a non-final Layer are recorded as a running
  // draft server-side (see updateBillClaimApprovedAmountDraft) and carry
  // forward as the next Layer's pre-fill.
  const [approvedAmountDraft, setApprovedAmountDraft] = useState<Record<string, string>>({});
  const [voucherDraft, setVoucherDraft] = useState<Record<string, string>>({});
  // "Add approver" popup (ad-hoc approver) for one item.
  const [adhocFor, setAdhocFor] = useState<MyApprovalItem | null>(null);
  // The referenced Check In/Out currently shown on the read-only location
  // map (opened by tapping a claim_refs row below) — same ClaimLocationMap
  // every other Bill Claim view (BillClaimCard, the Admin
  // Panel's Bill Claim tab) already reuses for this.
  const [viewingRef, setViewingRef] = useState<{ ref: BillClaimReference; item: MyApprovalItem } | null>(null);
  // The Asset Requisition currently opened for full-details view — tapping
  // anywhere on that item's card (source_type === 'asset_requisition') opens
  // this, so the Supervisor/HR/Inventory approver can see every requested
  // item (not just the asset_category summary in source_label) before
  // deciding. Closed by the modal's own X/backdrop, not by acting on it —
  // acting still happens from the card underneath.
  const [viewingAssetRequisition, setViewingAssetRequisition] = useState<MyApprovalItem | null>(null);
  // asset_fulfiller_bypass item whose Fulfill & Hand Over form is open.
  const [fulfilling, setFulfilling] = useState<MyApprovalItem | null>(null);
  // Supervisor editing a requisition's items (AssetRequisitionEditItemsModal).
  const [editingItems, setEditingItems] = useState<MyApprovalItem | null>(null);

  // Vehicle + driver picker data for a vehicle_maintainer_bypass item's
  // "Assign Vehicle & Driver" form below — the same driver list as every
  // other Assign form (GET /api/vehicles/driver-picker): Vehicle Management
  // -> Inventory -> Drivers with what each is doing now, or every account
  // while that list is empty. Fetched on mount (cheap).
  const [availableVehicles, setAvailableVehicles] = useState<AvailableVehicle[]>([]);
  const [driverCandidates, setDriverCandidates] = useState<DriverOption[]>([]);
  const [assignForm, setAssignForm] = useState<Record<string, { vehicle_id: string; driver_user_id: string }>>({});

  useEffect(() => {
    fetch(apiUrl('/api/vehicles/available'), { headers: authHeaders })
      .then((r) => r.json())
      .then((rows) => setAvailableVehicles(Array.isArray(rows) ? rows : []))
      .catch(() => {});
    fetch(apiUrl('/api/vehicles/driver-picker'), { headers: authHeaders })
      .then((r) => r.json())
      .then((rows) => setDriverCandidates(Array.isArray(rows) ? rows : []))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const refToClaimRecord = (ref: BillClaimReference, item: MyApprovalItem): ClaimRecord => ({
    id: ref.claim_id,
    user_id: item.requested_by,
    user_name: item.requested_by_name,
    purpose: ref.purpose,
    status: ref.check_out_at ? 'completed' : 'open',
    check_in_at: ref.check_in_at,
    check_in_lat: Number(ref.check_in_lat),
    check_in_lng: Number(ref.check_in_lng),
    check_out_at: ref.check_out_at,
    check_out_lat: ref.check_out_lat != null ? Number(ref.check_out_lat) : null,
    check_out_lng: ref.check_out_lng != null ? Number(ref.check_out_lng) : null,
    distance_km: ref.distance_km,
    check_in_approval: ref.check_in_approval,
    check_out_approval: ref.check_out_approval
  });

// Live refresh: reload when a request changes (src/lib/liveRefresh.ts).
useLiveRefresh(() => load(true));
  // Change a ride's trip from its approval card (RideTrip.tsx).
  const [tripFor, setTripFor] = useState<import('./RideTrip').TripRide | null>(null);
  const load = async (silent?: unknown) => {
    if (silent !== true) setLoading(true);
    try {
      const res = await fetch(apiUrl('/api/my-approvals'), { headers: authHeaders });
      if (res.ok) setItems(await res.json());
    } catch {
      // Offline/unreachable — list just stays with whatever it already had.
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const keyFor = (item: MyApprovalItem) => `${item.source_type}-${item.id}`;

  // Reject with "Allow re-claim" ticked, per item.
  const [reclaimDraft, setReclaimDraft] = useState<Record<string, boolean>>({});

  const handleAct = async (item: MyApprovalItem, action: 'approved' | 'rejected' | 'returned', approvedAmount?: number) => {
    const key = keyFor(item);
    // Bill Claim: Return / Reject tell the employee why.
    if (item.source_type === 'bill_claim' && action !== 'approved' && !(remarksDraft[key] || '').trim()) {
      setMessage({ type: 'error', text: `Write the reason in Remarks before you ${action === 'returned' ? 'return' : 'reject'} it — the employee sees it.` });
      return;
    }
    // A ride request is never rejected without a reason (the server refuses too).
    if (item.source_type === 'vehicle_requisition' && action === 'rejected' && !(remarksDraft[key] || '').trim()) {
      setMessage({ type: 'error', text: 'Write why this ride is rejected in Remarks — the rider sees it.' });
      return;
    }
    // The hand-over Layers (Asset Fulfiller / Vehicle Maintainer): a Reject
    // needs the reason too (e.g. "not in stock"), and is asked once more.
    if (action === 'rejected' && (item.asset_fulfiller_bypass || item.vehicle_maintainer_bypass)) {
      if (!(remarksDraft[key] || '').trim()) {
        setMessage({ type: 'error', text: 'Write why you are rejecting it — the employee sees it.' });
        return;
      }
      if (!(await confirmDialog(`Reject this ${item.asset_fulfiller_bypass ? 'asset requisition' : 'ride request'}? The employee is told why.`, { tone: 'danger' }))) return;
    }
    setActingKey(key);
    setMessage(null);
    try {
      const data = await sendDecision(item, action, approvedAmount);
      setMessage({
        type: 'success',
        text: action === 'returned' ? 'Returned to the employee for correction.' : action !== 'approved' ? 'Rejected.' : data.voucher_no ? `Disbursed — voucher ${data.voucher_no}.` : 'Approved.'
      });
      setRemarksDraft((prev) => ({ ...prev, [key]: '' }));
      setApprovedAmountDraft((prev) => ({ ...prev, [key]: '' }));
      setItems((prev) => prev.filter((i) => keyFor(i) !== key));
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Something went wrong.' });
    } finally {
      setActingKey(null);
    }
  };

  // One decision to the server (the route depends on the kind of request).
  // Throws with the server's message when it says no.
  const sendDecision = async (item: MyApprovalItem, action: 'approved' | 'rejected' | 'returned', approvedAmount?: number) => {
    const key = keyFor(item);
    {
      const url =
        item.source_type === 'leave_reliever'
          ? apiUrl(`/api/leave-applications/${item.id}/reliever-decision`)
          : item.source_type === 'leave_direct'
          ? apiUrl(`/api/leave-applications/${item.id}/decision`)
          : item.source_type === 'exit_clearance'
          ? apiUrl(`/api/exit-clearance-items/${item.id}/decision`)
          : item.source_type === 'hr_action'
          ? apiUrl(`/api/hr-ops/actions/${item.id}/decision`)
          : apiUrl(`/api/my-approvals/${item.id}/act`);
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          action,
          remarks: remarksDraft[key] || undefined,
          approved_amount: action === 'approved' && approvedAmount != null ? approvedAmount : undefined,
          voucher_no: action === 'approved' && item.conveyance_disburser_bypass ? voucherDraft[key] || undefined : undefined,
          claim_version: item.source_type === 'bill_claim' ? item.claim_version : undefined,
          allow_reclaim: item.source_type === 'bill_claim' && action === 'rejected' ? !!reclaimDraft[key] : undefined
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Failed to ${action === 'approved' ? 'approve' : 'reject'} this request`);
      return data;
    }
  };

  // The hand-over Layers (Asset Fulfiller / Vehicle Maintainer) have their own
  // main button (Fulfill & Hand Over / Assign & Confirm); this row lets the
  // same approver turn the request down instead, with the reason.
  const handOverReject = (item: MyApprovalItem) => {
    const key = keyFor(item);
    return (
      <div className="self-stretch flex flex-col sm:flex-row sm:items-center gap-2 order-last pt-1">
        <input
          type="text"
          aria-label="Reason for rejecting"
          placeholder={item.asset_fulfiller_bypass ? 'Reason to reject (e.g. not in stock) — the employee sees it' : 'Reason to reject (e.g. no vehicle free) — the employee sees it'}
          value={remarksDraft[key] || ''}
          onChange={(e) => setRemarksDraft((prev) => ({ ...prev, [key]: e.target.value }))}
          className="flex-1 min-w-[160px] text-xs px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none"
        />
        <button
          type="button"
          disabled={actingKey === key}
          onClick={() => handleAct(item, 'rejected')}
          className="flex items-center justify-center gap-1 text-xs px-3 py-2 rounded-lg bg-rose-50 text-rose-700 hover:bg-rose-100 font-semibold disabled:opacity-50 transition-colors"
        >
          <XCircle className="w-3.5 h-3.5" /> Reject
        </button>
      </div>
    );
  };

  // ---- Filters ------------------------------------------------------------
  const ymdLocal = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const shown = useMemo(() => {
    const q = fq.trim().toLowerCase();
    const today = new Date();
    const since =
      fWhen === 'today' ? ymdLocal(today) : fWhen === '7' ? ymdLocal(new Date(Date.now() - 6 * 864e5)) : fWhen === '30' ? ymdLocal(new Date(Date.now() - 29 * 864e5)) : fWhen === 'custom' ? fFrom : '';
    const until = fWhen === 'custom' ? fTo : '';
    const out = items.filter((i) => {
      if (fType !== 'all' && typeKeyOf(i.source_type) !== fType) return false;
      const days = ageDays(i.created_at);
      if (fAge === 'today' && days !== 0) return false;
      if (fAge === 'mid' && (days < 1 || days > 2)) return false;
      if (fAge === 'old' && days < 3) return false;
      const day = (() => {
        const d = new Date(String(i.created_at || '').replace(' ', 'T'));
        return Number.isNaN(d.getTime()) ? '' : ymdLocal(d);
      })();
      if (since && day && day < since) return false;
      if (until && day && day > until) return false;
      if (fWho && String(i.requested_by) !== fWho) return false;
      if (q) {
        const hay = [i.requested_by_name, i.requested_by_code, i.requested_by_designation, i.requested_by_department, i.source_label, sourceTitle(i.source_type)]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const t = (i: MyApprovalItem) => new Date(String(i.created_at || '').replace(' ', 'T')).getTime() || 0;
    out.sort((a, b) => (fSort === 'oldest' ? t(a) - t(b) : t(b) - t(a)));
    return out;
  }, [items, fq, fType, fAge, fWhen, fFrom, fTo, fWho, fSort]);
  const typeCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of items) m.set(typeKeyOf(i.source_type), (m.get(typeKeyOf(i.source_type)) || 0) + 1);
    return Array.from(m.entries());
  }, [items]);
  const ageCounts = useMemo(() => {
    const c = { today: 0, mid: 0, old: 0 };
    for (const i of items) {
      const d = ageDays(i.created_at);
      if (d === 0) c.today++;
      else if (d <= 2) c.mid++;
      else c.old++;
    }
    return c;
  }, [items]);
  const requesters = useMemo(() => {
    const m = new Map<string, MyApprovalItem>();
    for (const i of items) if (i.requested_by && !m.has(String(i.requested_by))) m.set(String(i.requested_by), i);
    return Array.from(m.entries()).sort((a, b) => String(a[1].requested_by_name || '').localeCompare(String(b[1].requested_by_name || '')));
  }, [items]);
  const extraFilters = (fWhen !== 'any' ? 1 : 0) + (fWho ? 1 : 0) + (fSort !== 'oldest' ? 1 : 0);
  const anyFilter = !!fq.trim() || fType !== 'all' || fAge !== 'all' || extraFilters > 0;
  const clearFilters = () => {
    setFq('');
    setFType('all');
    setFAge('all');
    setFWhen('any');
    setFFrom('');
    setFTo('');
    setFWho('');
    setFSort('oldest');
  };
  const typeLabelOf = (k: string) => (k === 'leave' ? 'Leave' : sourceTitle(k as MyApprovalItem['source_type']));
  const whenSelect = (
    <select value={fWhen} onChange={(e) => setFWhen(e.target.value as any)} aria-label="Submitted" className="h-9 text-xs font-medium px-3 rounded-xl border border-slate-200 bg-white text-slate-700">
      <option value="any">Submitted: Any date</option>
      <option value="today">Submitted: Today</option>
      <option value="7">Submitted: Last 7 days</option>
      <option value="30">Submitted: Last 30 days</option>
      <option value="custom">Submitted: Pick dates…</option>
    </select>
  );
  const customDates = fWhen === 'custom' && (
    <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
      <input type="date" aria-label="Submitted from" value={fFrom} onChange={(e) => setFFrom(e.target.value)} className="h-9 px-2 rounded-xl border border-slate-200 bg-white text-slate-700" />
      to
      <input type="date" aria-label="Submitted to" value={fTo} onChange={(e) => setFTo(e.target.value)} className="h-9 px-2 rounded-xl border border-slate-200 bg-white text-slate-700" />
    </span>
  );
  const whoSelect = (
    <SearchSelect value={fWho} onChange={(e) => setFWho(e.target.value)} className="h-9 text-xs px-3 rounded-xl border border-slate-200 bg-white text-slate-700 min-w-[180px]">
      <option value="">— From: Anyone —</option>
      {requesters.map(([id, i]) => (
        <option key={id} value={id}>
          {[i.requested_by_name || `User #${id}`, i.requested_by_code, i.requested_by_designation, i.requested_by_department].filter(Boolean).join(' · ')}
        </option>
      ))}
    </SearchSelect>
  );
  const sortSelect = (
    <select value={fSort} onChange={(e) => setFSort(e.target.value as any)} aria-label="Sort" className="h-9 text-xs font-medium px-3 rounded-xl border border-slate-200 bg-white text-slate-700">
      <option value="oldest">Sort: Oldest first</option>
      <option value="newest">Sort: Newest first</option>
    </select>
  );

  // ---- Select & approve several at once ----------------------------------
  // Only requests whose Approve is a plain yes: not the ones that need a form
  // first (assign a vehicle, fulfil an asset, disburse with a voucher).
  const bulkable = (item: MyApprovalItem) => !item.vehicle_maintainer_bypass && !item.asset_fulfiller_bypass && !item.conveyance_disburser_bypass;
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const pickable = shown.filter(bulkable);
  const pickedItems = pickable.filter((i) => picked.has(keyFor(i)));
  const allPicked = pickable.length > 0 && pickedItems.length === pickable.length;
  const togglePick = (item: MyApprovalItem) =>
    setPicked((cur) => {
      const n = new Set(cur);
      const k = keyFor(item);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  // A bill claim approves at the amount shown on its card (as claimed, or
  // what was typed / what the previous Layer approved), checked like a single Approve.
  const bulkAmount = (item: MyApprovalItem): { amount?: number; error?: string } => {
    if (item.source_type !== 'bill_claim') return {};
    const claimAmount = item.source_amount != null ? Number(item.source_amount) : null;
    const draft = approvedAmountDraft[keyFor(item)];
    const fallback = item.source_approved_amount != null ? item.source_approved_amount : claimAmount;
    const amount = Number(draft != null && draft !== '' ? draft : fallback);
    if (!Number.isFinite(amount) || amount <= 0) return { error: 'Approved Amount must be a positive number' };
    if (fallback != null && amount > Number(fallback)) return { error: 'Approved Amount is more than allowed' };
    return { amount };
  };
  const approvePicked = async () => {
    const list = pickedItems;
    if (!list.length) return;
    if (!(await confirmDialog(`Approve ${list.length} request${list.length === 1 ? '' : 's'}? Each one moves on to its next Layer, or is approved if this is the last.`, { title: 'Approve selected', confirmLabel: `Approve ${list.length}` })))
      return;
    setBulkBusy(true);
    setMessage(null);
    const done = new Set<string>();
    const failed: string[] = [];
    for (const item of list) {
      const k = keyFor(item);
      const { amount, error } = bulkAmount(item);
      try {
        if (error) throw new Error(error);
        await sendDecision(item, 'approved', amount);
        done.add(k);
      } catch (err: any) {
        failed.push(`${item.requested_by_name || 'Request'} (${sourceTitle(item.source_type)}): ${err.message || 'could not approve'}`);
      }
    }
    setItems((prev) => prev.filter((i) => !done.has(keyFor(i))));
    setPicked((cur) => new Set([...cur].filter((k) => !done.has(k))));
    setRemarksDraft((prev) => {
      const n = { ...prev };
      done.forEach((k) => delete n[k]);
      return n;
    });
    setMessage(
      failed.length
        ? { type: 'error', text: `Approved ${done.size}. Not approved — ${failed.join('; ')}` }
        : { type: 'success', text: `Approved ${done.size} request${done.size === 1 ? '' : 's'}.` }
    );
    setBulkBusy(false);
  };

  // For a vehicle_maintainer_bypass item — the vehicle+driver form's own
  // "submit" doubles as this Layer's Approve, so it goes through PUT
  // .../approve-and-assign instead of POST /api/my-approvals/:id/act (see
  // that route in VehicleManagementRoutes.ts). Removes the item from the
  // list on success, same as handleAct.
  const handleAssignAndApprove = async (item: MyApprovalItem) => {
    const key = keyFor(item);
    const form = assignForm[key];
    if (!form?.vehicle_id || !form?.driver_user_id) {
      setMessage({ type: 'error', text: 'Pick a vehicle and a driver.' });
      return;
    }
    setActingKey(key);
    setMessage(null);
    try {
      const res = await fetch(apiUrl(`/api/vehicles/requisitions/${item.source_id}/approve-and-assign`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          vehicle_id: Number(form.vehicle_id),
          driver_user_id: Number(form.driver_user_id),
          remarks: remarksDraft[key] || undefined
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not assign a vehicle to this ride.');
      setMessage({ type: 'success', text: 'Assigned — ride confirmed.' });
      setRemarksDraft((prev) => ({ ...prev, [key]: '' }));
      setAssignForm((prev) => ({ ...prev, [key]: { vehicle_id: '', driver_user_id: '' } }));
      setItems((prev) => prev.filter((i) => keyFor(i) !== key));
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Something went wrong.' });
    } finally {
      setActingKey(null);
    }
  };

  // Wraps handleAct('approved', ...) with the same Approved Amount validation
  // the Admin Panel's Approvals tab uses — relevant for a 'bill_claim' item
  // on ANY Layer (Supervisor auto-layer included), not just the last one;
  // every other item just approves as-is.
  const handleApprove = async (item: MyApprovalItem) => {
    const key = keyFor(item);
    if (item.source_type === 'bill_claim') {
      const claimAmount = item.source_amount != null ? Number(item.source_amount) : null;
      const draft = approvedAmountDraft[key];
      const fallback = item.source_approved_amount != null ? item.source_approved_amount : claimAmount;
      const approvedAmount = Number(draft != null && draft !== '' ? draft : fallback);
      if (!Number.isFinite(approvedAmount) || approvedAmount <= 0) {
        setMessage({ type: 'error', text: 'Approved Amount must be a positive number.' });
        return;
      }
      // A Layer may cut the amount but never raise it above what the previous Layer approved.
      const cap = fallback != null ? Number(fallback) : null;
      if (cap != null && approvedAmount > cap) {
        setMessage({
          type: 'error',
          text:
            item.source_approved_amount != null
              ? `Approved Amount can't be more than ৳${cap.toLocaleString('en-BD')} — the amount the previous Layer approved.`
              : "Approved Amount can't be more than the Claim Amount."
        });
        return;
      }
      if (
        item.conveyance_disburser_bypass &&
        !(await confirmDialog(`Disburse \u09f3${approvedAmount.toLocaleString('en-BD')} to ${item.requested_by_name || 'this employee'}? The claim is approved and marked paid.`, {
          title: 'Disburse conveyance',
          confirmLabel: 'Disburse'
        }))
      )
        return;
      handleAct(item, 'approved', approvedAmount);
    } else {
      handleAct(item, 'approved');
    }
  };

  // ---- One row view ------------------------------------------------------
  // A table per kind of request (ApprovalRowCells.tsx picks the columns);
  // each request one line with its details, the Layer and the decision. The
  // requests that need a form first (assign a vehicle, fulfil, disburse) or
  // more room open their full card underneath with ▾.
  const formOnly = (item: MyApprovalItem) => !!(item.vehicle_maintainer_bypass || item.asset_fulfiller_bypass || item.conveyance_disburser_bypass);
  const renderRow = (item: MyApprovalItem, idx: number) => {
    const key = keyFor(item);
    const tk = typeKeyOf(item.source_type);
    const cols = colsFor(tk);
    const open = openRows.has(key);
    const days = ageDays(item.created_at);
    const money = (n: number) => `৳${n.toLocaleString('en-BD', { minimumFractionDigits: 2 })}`;
    const claimAmount = item.source_amount != null ? Number(item.source_amount) : null;
    const running = item.source_approved_amount != null ? Number(item.source_approved_amount) : claimAmount;
    const slots =
      item.source_type === 'bill_claim'
        ? {
            bill_lines:
              item.claim_items && item.claim_items.length ? (
                <div className="flex flex-wrap gap-1">
                  {item.claim_items.slice(0, 3).map((b, i) => (
                    <span key={i} className="px-1.5 py-0.5 rounded-md bg-slate-50 border border-slate-200 font-semibold text-slate-800 whitespace-nowrap" title={[formatDate(b.bill_date), b.description].filter(Boolean).join(' · ')}>
                      {b.category_name} ৳{Number(b.amount).toLocaleString('en-BD')}
                    </span>
                  ))}
                  {item.claim_items.length > 3 && (
                    <button type="button" onClick={() => toggleRow(key)} className="px-1.5 py-0.5 rounded-md border border-violet-200 bg-violet-50 text-violet-700 font-semibold">+{item.claim_items.length - 3} ▸</button>
                  )}
                  <span className="block w-full text-[10.5px] text-slate-400">
                    {item.claim_items.length} line{item.claim_items.length === 1 ? '' : 's'}
                    {(() => {
                      const n = item.claim_items.reduce((a, b) => a + (b.files?.length || 0), 0);
                      return n ? ` · 📎 ${n} receipt${n === 1 ? '' : 's'}` : '';
                    })()}
                  </span>
                </div>
              ) : (
                <span className="text-slate-300">—</span>
              ),
            claim_refs:
              item.claim_refs && item.claim_refs.length ? (
                <div className="space-y-0.5">
                  {item.claim_refs.slice(0, 2).map((r) => (
                    <button
                      key={r.claim_id}
                      type="button"
                      onClick={() => setViewingRef({ ref: r, item })}
                      title="View check-in/out location"
                      className="block w-full text-left px-1.5 py-0.5 rounded-md bg-blue-50 border border-blue-200 text-blue-900 hover:bg-blue-100 text-[11px] leading-snug"
                    >
                      <MapPin className="w-3 h-3 inline -mt-0.5 mr-0.5 text-blue-500" />
                      {r.purpose} · {formatDate(r.check_in_at)} · {new Date(r.check_in_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      {r.check_out_at ? ` → ${new Date(r.check_out_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
                      {!r.check_out_at && <span className="text-rose-600"> → not checked out</span>}
                      {r.distance_km != null ? ` · ${r.distance_km} km` : ''} · <b>৳{Number(r.amount).toLocaleString('en-BD')}</b>
                    </button>
                  ))}
                  {item.claim_refs.length > 2 && (
                    <button type="button" onClick={() => toggleRow(key)} className="text-[11px] font-semibold text-violet-700">+{item.claim_refs.length - 2} more ▸</button>
                  )}
                  <span className="block text-[10.5px] text-slate-400">
                    {item.claim_refs.length} check-in{item.claim_refs.length === 1 ? '' : 's'} · ৳{item.claim_refs.reduce((a, r) => a + Number(r.amount || 0), 0).toLocaleString('en-BD')}
                  </span>
                </div>
              ) : (
                <span className="text-slate-300">—</span>
              ),
            amount: (
              <div>
                <div className="font-bold text-slate-900">{claimAmount != null ? money(claimAmount) : '—'}</div>
                {!item.adhoc && running != null ? (
                  <label className="block text-[10.5px] text-slate-500 mt-0.5">
                    Approve
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      max={running}
                      value={approvedAmountDraft[key] ?? String(running)}
                      onChange={(e) => setApprovedAmountDraft((prev) => ({ ...prev, [key]: e.target.value }))}
                      className="ml-1 w-[84px] text-[11px] px-1.5 py-0.5 bg-white border border-slate-200 rounded-md focus:ring-2 focus:ring-blue-600 focus:outline-none"
                    />
                  </label>
                ) : null}
                {item.source_approved_amount != null && <div className="text-[10.5px] text-slate-500">Earlier Layer: {money(Number(item.source_approved_amount))}</div>}
              </div>
            )
          }
        : {};
    const trailTip = (item.trail || []).map((t) => `${t.step ? `Layer ${t.step} · ` : ''}${t.who || 'Someone'} — ${t.action}${t.at ? ` · ${whenOf(t.at)}` : ''}${t.remarks ? ` — “${t.remarks}”` : ''}`).join('\n');
    return (
      <React.Fragment key={key}>
        <tr
          className={`group bg-white hover:bg-slate-50/80 cursor-pointer ${open ? '[&>td]:border-b-0' : ''}`}
          onClick={(e) => {
            if ((e.target as HTMLElement).closest('button, a, input, select, label, textarea')) return;
            setDetailsOf(item);
          }}
          title="Click for the full details"
        >
          <td className="pl-3 pr-2 py-2 align-top min-w-[200px]">
            <div className="flex items-start gap-2">
              {bulkable(item) ? (
                <input type="checkbox" className="mt-0.5 w-4 h-4 accent-emerald-600 cursor-pointer" checked={picked.has(key)} onChange={() => togglePick(item)} aria-label={`Select ${sourceTitle(item.source_type)} from ${item.requested_by_name || 'this person'}`} />
              ) : (
                <span className="w-4" />
              )}
              <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1 rounded-full bg-slate-900 text-white text-[10px] font-bold">{idx + 1}</span>
              <div className="min-w-0">
                <div className="font-bold text-slate-900 text-[12.5px] whitespace-nowrap">{item.requested_by_name || `User #${item.requested_by}`}</div>
                <div className="text-[11px] text-slate-500">{[item.requested_by_code, item.requested_by_designation, item.requested_by_department].filter(Boolean).join(' · ')}</div>
                {item.source_type === 'leave_reliever' && <span className="inline-block mt-0.5 text-[10px] font-semibold px-1.5 rounded bg-violet-50 text-violet-700">You are asked to relieve</span>}
                {item.adhoc && <span className="inline-block mt-0.5 text-[10px] font-semibold px-1.5 rounded bg-violet-50 text-violet-700" title={item.adhoc.note || ''}>Asked by {item.adhoc.added_by_name || 'someone'}</span>}
                {(item.no_approver || item.layer_stuck) && <span className="inline-block mt-0.5 text-[10px] font-semibold px-1.5 rounded bg-rose-50 text-rose-700">{item.no_approver ? 'No approver set' : 'Nobody on this Layer'}</span>}
                {/* Stage & submitted (earlier steps on hover). */}
                <div className="mt-1" title={trailTip || undefined}>
                  <div className="flex flex-wrap gap-1">
                    {item.total_steps ? <span className="px-1.5 py-0.5 rounded-md bg-indigo-50 text-indigo-700 text-[10.5px] font-semibold">Layer {item.current_step}/{item.total_steps}</span> : null}
                    <span className={`px-1.5 py-0.5 rounded-md border text-[10.5px] font-semibold ${ageChip(days)}`}>{ageText(days)}</span>
                  </div>
                  <div className="text-[10.5px] text-slate-500 mt-0.5 whitespace-nowrap">
                    {whenOf(item.created_at)}
                    {item.trail && item.trail.length > 0 ? ` · ${item.trail.length} earlier step${item.trail.length === 1 ? '' : 's'}` : ''}
                  </div>
                </div>
              </div>
            </div>
          </td>
          <RowDetailCells token={token} type={item.source_type} id={item.source_id} typeKey={tk} slots={slots} onOpen={() => setDetailsOf(item)} />
          <td className="pl-2.5 pr-3 py-2 align-top sticky right-0 bg-white group-hover:bg-slate-50 shadow-[-8px_0_12px_-10px_rgba(15,23,42,0.25)]">
            <div className="flex items-center justify-end gap-1.5">
              {formOnly(item) ? (
                <button type="button" onClick={() => toggleRow(key)} className="flex items-center whitespace-nowrap gap-1 text-xs px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold">
                  {item.vehicle_maintainer_bypass ? 'Assign vehicle' : item.asset_fulfiller_bypass ? 'Fulfill' : 'Disburse'} {open ? '▴' : '▾'}
                </button>
              ) : (
                <>
                  {item.can_edit_asset_items && item.asset_requisition_details && (
                    <button type="button" onClick={() => setEditingItems(item)} className="text-xs px-2.5 py-1.5 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 font-semibold">Edit items</button>
                  )}
                  <input
                    type="text"
                    aria-label="Remarks"
                    placeholder={item.source_type === 'bill_claim' ? 'Remarks (to Return / Reject)' : item.source_type === 'vehicle_requisition' ? 'Remarks (to Reject)' : 'Remarks (optional)'}
                    value={remarksDraft[key] || ''}
                    onChange={(e) => setRemarksDraft((prev) => ({ ...prev, [key]: e.target.value }))}
                    className="w-[130px] text-xs px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none"
                  />
                  <button type="button" disabled={actingKey === key} onClick={() => handleAct(item, 'rejected')} className="flex items-center whitespace-nowrap gap-1 text-xs px-2.5 py-1.5 rounded-lg bg-rose-50 text-rose-700 hover:bg-rose-100 font-semibold disabled:opacity-50">
                    <XCircle className="w-3.5 h-3.5" /> Reject
                  </button>
                  {item.source_type === 'bill_claim' && !item.adhoc && <ReturnButton item={item} compact disabled={actingKey === key} onClick={() => handleAct(item, 'returned')} />}
                  {item.can_add_adhoc && (
                    <button type="button" disabled={actingKey === key} onClick={() => setAdhocFor(item)} title="Ask one more person to approve before you decide" className="flex items-center whitespace-nowrap gap-1 text-xs px-2.5 py-1.5 rounded-lg bg-violet-50 text-violet-700 hover:bg-violet-100 font-semibold disabled:opacity-50">
                      <UserPlus className="w-3.5 h-3.5" /> Add approver
                    </button>
                  )}
                  <button type="button" disabled={actingKey === key} onClick={() => handleApprove(item)} className="flex items-center whitespace-nowrap gap-1 text-xs px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold disabled:opacity-50">
                    {actingKey === key ? <Spinner size={14} /> : <CheckCircle2 className="w-3.5 h-3.5" />} Approve
                  </button>
                </>
              )}
              <button type="button" onClick={() => toggleRow(key)} aria-expanded={open} title={open ? 'Hide the full card' : 'Show the full card (bills, earlier steps, every option)'} className="w-7 h-7 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 text-xs">
                {open ? '▴' : '▾'}
              </button>
            </div>
            {item.source_type === 'bill_claim' && <ClaimChangesNotice item={item} className="mt-1.5" />}
          </td>
        </tr>
        {open && (
          <tr>
            <td colSpan={cols.length + 2} className="px-3 pb-3 bg-white">
              <div className="sticky left-3 w-[min(1180px,calc(100vw-8rem))]">{renderCard(item, idx)}</div>
            </td>
          </tr>
        )}
      </React.Fragment>
    );
  };
  const renderRowTables = () => {
    const groups: [string, MyApprovalItem[]][] = [];
    for (const it of shown) {
      const k = typeKeyOf(it.source_type);
      const g = groups.find((x) => x[0] === k);
      if (g) g[1].push(it);
      else groups.push([k, [it]]);
    }
    let n = 0;
    return (
      <div className="space-y-5">
        {groups.map(([k, list]) => (
          <section key={k}>
            <h3 className="text-sm font-bold text-slate-900 mb-1.5 flex items-center gap-2">
              {typeLabelOf(k)}
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-violet-50 text-violet-700">{list.length} pending</span>
            </h3>
            <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-[0_6px_18px_-12px_rgba(15,23,42,0.25)]">
              <table className="min-w-full text-xs [&>tbody>tr>td]:border-t [&>tbody>tr>td]:border-slate-100">
                <thead className="bg-slate-50/80 text-[10px] uppercase tracking-wider text-slate-500 text-left">
                  <tr>
                    <th className="pl-3 pr-2 py-2 whitespace-nowrap">Employee · stage</th>
                    {colsFor(k).map((c) => (
                      <th key={c.title} className="px-2.5 py-2 whitespace-nowrap">{c.title}</th>
                    ))}
                    <th className="pl-2.5 pr-3 py-2 text-right whitespace-nowrap sticky right-0 bg-slate-50">Remarks &amp; decision</th>
                  </tr>
                </thead>
                <tbody>{list.map((it) => renderRow(it, n++))}</tbody>
              </table>
            </div>
          </section>
        ))}
      </div>
    );
  };

  // One request as its card (the Detailed view, and the open part under a row).
  const renderCard = (item: MyApprovalItem, idx: number) => {
                const key = keyFor(item);
                // Editable on EVERY Layer now (Supervisor auto-layer included),
                // not just the last one — see the state comment above.
                const editable = item.source_type === 'bill_claim' && !item.adhoc;
                const claimAmount = item.source_amount != null ? Number(item.source_amount) : null;
                // Pre-fill: an earlier Layer's running draft if one exists,
                // otherwise the full Claim Amount.
                const runningAmount = item.source_approved_amount != null ? Number(item.source_approved_amount) : claimAmount;
                const fmt = (n: number) => `৳${n.toLocaleString('en-BD', { minimumFractionDigits: 2 })}`;
                const draft = approvedAmountDraft[key];
                const approvedAmount =
                  editable && runningAmount != null
                    ? (() => {
                        const parsed = Number(draft != null && draft !== '' ? draft : runningAmount);
                        return Number.isFinite(parsed) ? parsed : null;
                      })()
                    : null;
                const remainingAmount = claimAmount != null && approvedAmount != null ? claimAmount - approvedAmount : null;
                const isAssetRequisition = item.source_type === 'asset_requisition' && !!item.asset_requisition_details;
                return (
                  <div
                    key={key}
                    className={`${
                      isPhone
                        ? `rounded-[28px] border border-white/70 p-3 bg-gradient-to-br shadow-[0_8px_24px_-6px_rgba(15,23,42,0.15)] [&_input]:bg-white/70 ${
                            item.no_approver || item.layer_stuck ? 'from-rose-100/70 via-white/50 to-pink-50/40' : 'from-amber-100/70 via-white/50 to-orange-50/40'
                          }`
                        : 'px-6 pb-4 rounded-2xl border border-slate-200 bg-white shadow-[0_6px_18px_-10px_rgba(15,23,42,0.25)] overflow-hidden'
                    } ${isAssetRequisition ? 'cursor-pointer hover:bg-slate-50/70 transition-colors' : ''}`}
                    onClick={isAssetRequisition ? () => setViewingAssetRequisition(item) : undefined}
                  >
                    {/* When it was sent and how long it has waited, the Layer on the right. */}
                    <div className={`flex items-center gap-2 flex-wrap text-xs font-semibold ${isPhone ? 'pb-2.5' : '-mx-6 mb-3.5 px-6 py-2.5 border-b border-slate-100 bg-slate-50/70'}`}>
                      <span className="inline-flex items-center justify-center min-w-[22px] h-[22px] px-1 rounded-full bg-slate-900 text-white text-[11px]">{idx + 1}</span>
                      <span className="text-slate-700">Submitted {whenOf(item.created_at)}</span>
                      <span className={`px-2 py-0.5 rounded-full border text-[11px] ${ageChip(ageDays(item.created_at))}`}>{ageText(ageDays(item.created_at))}</span>
                      {item.total_steps ? (
                        <span className="ml-auto px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 text-[11px]">
                          Layer {item.current_step} of {item.total_steps}
                        </span>
                      ) : null}
                    </div>
                    <div className={`flex items-start gap-3 ${isPhone ? '' : 'flex-wrap lg:flex-nowrap'}`}>
                      {bulkable(item) && (
                        <input
                          type="checkbox"
                          className="mt-1 w-4 h-4 shrink-0 accent-emerald-600 cursor-pointer"
                          checked={picked.has(key)}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => togglePick(item)}
                          aria-label={`Select ${sourceTitle(item.source_type)} from ${item.requested_by_name || 'this person'}`}
                        />
                      )}
                      {isPhone && (
                        <div className="relative shrink-0">
                          <div
                            className={`w-10 h-10 rounded-full flex items-center justify-center text-xs font-extrabold ring-2 ring-white/80 shadow-sm ${
                              item.no_approver || item.layer_stuck ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-700'
                            }`}
                          >
                            {initialsOf(item.requested_by_name || '?')}
                          </div>
                        </div>
                      )}
                      <div className="min-w-0 max-w-full lg:flex-1">
                        {/* Who asked — big, first (it was a small grey "From …" line). */}
                        <div className="text-[15px] font-bold text-slate-900 leading-tight">{item.requested_by_name || `User #${item.requested_by}`}</div>
                        {[item.requested_by_code, item.requested_by_designation, item.requested_by_department].some(Boolean) && (
                          <div className="text-xs text-slate-600 mt-0.5">{[item.requested_by_code, item.requested_by_designation, item.requested_by_department].filter(Boolean).join(' · ')}</div>
                        )}
                        <div className="flex items-center gap-2 flex-wrap mt-1.5">
                          <span className="text-sm font-semibold text-slate-800">
                            {item.vehicle_maintainer_bypass
                              ? 'Ride Request — Assign Vehicle'
                              : item.asset_fulfiller_bypass
                                ? 'Asset Requisition — Fulfill'
                                : item.conveyance_disburser_bypass
                                  ? 'Conveyance — Disburse'
                                  : item.hr_action_details
                                  ? `${item.hr_action_details.action_label} — ${item.hr_action_details.employee_name || ''}`
                                  : sourceTitle(item.source_type)}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {item.hr_action_details
                            ? `${item.hr_action_details.employee_code ? item.hr_action_details.employee_code + ' · ' : ''}Effective ${item.hr_action_details.effective_date || '—'}`
                            : item.source_label}
                          {!editable && item.source_amount != null && <> &middot; ৳{item.source_amount.toLocaleString('en-BD', { minimumFractionDigits: 2 })}</>}
                        </p>
                        {item.vehicle_requisition_details && (
                          <div className="mt-1.5 max-w-xl text-[11px] text-slate-600 space-y-0.5">
                            <div>
                              <span className="text-slate-400 font-semibold">When: </span>
                              {formatDate(item.vehicle_requisition_details.ride_date)} · {item.vehicle_requisition_details.start_time} · Est.{' '}
                              {formatDuration(item.vehicle_requisition_details.estimated_duration_hours)}
                            </div>
                            {item.vehicle_requisition_details.purpose && (
                              <div className="whitespace-pre-line break-words">
                                <span className="text-slate-400 font-semibold">Purpose: </span>
                                {item.vehicle_requisition_details.purpose}
                              </div>
                            )}
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-slate-400 font-semibold">Trip: </span>
                              {tripTitle(item.vehicle_requisition_details.trip_type)}
                              {item.vehicle_requisition_details.trip_type === 'drop_pickup' &&
                                ` · pick-up ${item.vehicle_requisition_details.pickup_mode === 'call' ? 'when called' : clock(item.vehicle_requisition_details.pickup_at)}`}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const d = item.vehicle_requisition_details!;
                                  setTripFor({ id: item.source_id, status: 'pending', ride_date: d.ride_date, trip_type: d.trip_type || 'round', pickup_mode: d.pickup_mode || null, pickup_at: d.pickup_at || null });
                                }}
                                className="font-semibold text-[color:var(--g-accent-700)] underline underline-offset-2"
                              >
                                Change
                              </button>
                            </div>
                          </div>
                        )}
                        <p className="text-[11px] text-slate-400 mt-1">
                          {item.no_approver ? (
                            <span className="text-amber-700 font-medium">No approver set — you decide as Superadmin</span>
                          ) : item.layer_stuck ? (
                            <span className="text-amber-700 font-medium">Layer {item.current_step} of {item.total_steps} has nobody active — you decide as Superadmin</span>
                          ) : item.total_steps ? (
                            <>Layer {item.current_step} of {item.total_steps}</>
                          ) : null}
                          {isAssetRequisition && <span className="text-blue-500 font-medium"> &middot; Tap to view details</span>}
                        </p>
                        {/* The request itself, right on the card — nothing to open
                            (RequestDetails.tsx). HR actions already list their
                            changes below; a bill claim draws its own lines;
                            a ride's When / Purpose show above. */}
                        {!item.hr_action_details && (
                          <RequestDetailsInline
                            token={token}
                            type={item.source_type}
                            id={item.source_id}
                            noTable={item.source_type === 'bill_claim'}
                            hide={item.vehicle_requisition_details ? ['Purpose', 'Date', 'Start time', 'Estimated time'] : []}
                          />
                        )}
                        {item.adhoc && (
                          <div className="mt-2 max-w-xl rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                            <span className="font-semibold">{item.adhoc.added_by_name || 'An approver'} asks for your approval</span>
                            {item.adhoc.note ? <>: “{item.adhoc.note}”</> : null}
                            <span className="block text-amber-700 mt-0.5">Approve sends it back to {item.adhoc.added_by_name || 'them'}; Reject rejects the request.</span>
                          </div>
                        )}

                        {item.hr_action_details && (
                          <div className="mt-2 max-w-md">
                            <div className="rounded-lg border border-slate-200 overflow-hidden text-[11px]">
                              {hrChangeRows(item.hr_action_details).map((r) => (
                                <div key={r.label} className="grid grid-cols-[90px_1fr] gap-2 px-2.5 py-1.5 border-b last:border-b-0 border-slate-100">
                                  <span className="text-slate-400 font-semibold">{r.label}</span>
                                  <span className="text-slate-700">
                                    <span className="text-slate-400 line-through decoration-slate-300">{r.from}</span> → <span className="font-semibold text-slate-900">{r.to}</span>
                                  </span>
                                </div>
                              ))}
                            </div>
                            {item.hr_action_details.reason && <p className="text-[11px] text-slate-500 mt-1.5">Reason: {item.hr_action_details.reason}</p>}
                            {item.hr_action_details.history.filter((h) => h.action === 'approved').map((h, i) => (
                              <p key={i} className="text-[11px] text-emerald-700 mt-1">
                                ✓ {h.step_label ? `${h.step_label}: ` : ''}{h.by_name}{h.remarks ? ` — ${h.remarks}` : ''}
                              </p>
                            ))}
                          </div>
                        )}

                        {item.source_type === 'bill_claim' && <ClaimBillLines items={item.claim_items} compact token={token} fileSrc={(f) => `/api/approval-details/file?type=bill_claim&id=${item.source_id}&file=${f}`} />}
                        {item.source_type === 'bill_claim' && item.claim_refs && item.claim_refs.length > 0 && (
                          <div className="mt-2 space-y-1 max-w-md">
                            {item.claim_refs.map((r) => (
                              <button
                                key={r.claim_id}
                                type="button"
                                onClick={() => setViewingRef({ ref: r, item })}
                                title="View check-in/out location"
                                className="w-full flex items-center justify-between gap-2 text-[11px] px-2 py-1 bg-slate-50 hover:bg-blue-50 border border-slate-200 hover:border-blue-200 rounded-lg transition-colors text-left"
                              >
                                <span className="flex items-center gap-1 text-slate-600 min-w-0">
                                  <MapPin className="w-3 h-3 text-blue-500 shrink-0" />
                                  <span className="truncate">
                                    Check In/Out &middot; {r.purpose}
                                    <span className="block text-[10px] text-slate-400 truncate">
                                      {formatDate(r.check_in_at)} &middot; {new Date(r.check_in_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                      {r.check_out_at ? ` \u2192 ${new Date(r.check_out_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ' \u2192 not checked out'}
                                      {r.distance_km != null ? ` \u00b7 ${r.distance_km} km` : ''}
                                    </span>
                                  </span>
                                </span>
                                <span className="shrink-0 font-semibold text-slate-800">
                                  ৳{Number(r.amount).toLocaleString('en-BD', { minimumFractionDigits: 2 })}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                        {isPhone && item.trail && item.trail.length > 0 && <TrailBox trail={item.trail} nextStep={item.current_step} className="mt-3" />}
                      </div>
                      {/* Computer: in the card's empty right-hand column. */}
                      {!isPhone && item.trail && item.trail.length > 0 && (
                        <TrailBox trail={item.trail} nextStep={item.current_step} className="w-full lg:w-[min(46%,560px)] lg:shrink-0 lg:ml-auto" />
                      )}
                    </div>

                    {editable && (
                      <div className="mt-3 grid grid-cols-3 gap-2 text-xs bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                        <div>
                          <div className="text-[10px] font-semibold text-slate-400 mb-0.5">Claim Amount</div>
                          <div className="font-semibold text-slate-800">{claimAmount != null ? fmt(claimAmount) : '—'}</div>
                        </div>
                        <div>
                          <div className="text-[10px] font-semibold text-slate-400 mb-0.5">Approved Amount</div>
                          <input
                            type="number"
                            step="0.01"
                            min={0}
                            max={runningAmount ?? undefined}
                            value={draft ?? (runningAmount != null ? String(runningAmount) : '')}
                            onChange={(e) => setApprovedAmountDraft((prev) => ({ ...prev, [key]: e.target.value }))}
                            className="w-full text-xs px-2 py-1 bg-white border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none"
                          />
                        </div>
                        <div>
                          <div className="text-[10px] font-semibold text-slate-400 mb-0.5">Remaining Amount</div>
                          <div className="font-semibold text-slate-800">{remainingAmount != null ? fmt(remainingAmount) : '—'}</div>
                        </div>
                      </div>
                    )}

                    {item.asset_fulfiller_bypass ? (
                      <div className="mt-3 flex flex-col items-start gap-2" onClick={(e) => e.stopPropagation()}>
                        {handOverReject(item)}
                        <p className="text-[11px] text-slate-500 flex items-center gap-1">
                          <Package className="w-3 h-3 shrink-0 text-emerald-600" /> This Layer is yours to hand over the items — type what you're giving; the employee then confirms it in My Asset.
                        </p>
                        <button
                          type="button"
                          onClick={() => setFulfilling(item)}
                          className="flex items-center gap-1 text-xs px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold transition-colors"
                        >
                          <Package className="w-3.5 h-3.5" /> Fulfill & Hand Over
                        </button>
                      </div>
                    ) : item.vehicle_maintainer_bypass ? (
                      <div className="mt-3 flex flex-col items-start gap-2" onClick={(e) => e.stopPropagation()}>
                        {handOverReject(item)}
                        <p className="text-[11px] text-slate-500 flex items-center gap-1">
                          <Car className="w-3 h-3 shrink-0 text-blue-500" /> This Layer is yours to hand over a vehicle — pick one below to approve and confirm the ride in one step.
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          <SearchSelect
                            value={assignForm[key]?.vehicle_id || ''}
                            onChange={(e) => setAssignForm((prev) => ({ ...prev, [key]: { vehicle_id: e.target.value, driver_user_id: prev[key]?.driver_user_id || '' } }))}
                            className="text-xs px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none"
                          >
                            <option value="">Pick a vehicle…</option>
                            {/* Free for this ride's time first; a car booked then can't be picked. */}
                            {vehicleChoices(availableVehicles, rideTimeOf({ ...item.vehicle_requisition_details, id: item.source_id })).map(({ v, label, busy }) => (
                              <option key={v.id} value={v.id} disabled={busy}>
                                {label}
                              </option>
                            ))}
                          </SearchSelect>
                          <SearchSelect
                            value={assignForm[key]?.driver_user_id || ''}
                            onChange={(e) => setAssignForm((prev) => ({ ...prev, [key]: { vehicle_id: prev[key]?.vehicle_id || '', driver_user_id: e.target.value } }))}
                            className="text-xs px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none"
                          >
                            <option value="">Pick a driver…</option>
                            {sortDrivers(driverCandidates, assignForm[key]?.vehicle_id, rideTimeOf({ ...item.vehicle_requisition_details, id: item.source_id })).map((d) => (
                              <option key={d.id} value={d.id} disabled={!!driverBusy(d, rideTimeOf({ ...item.vehicle_requisition_details, id: item.source_id }))}>
                                {driverOptionLabel(d, assignForm[key]?.vehicle_id, rideTimeOf({ ...item.vehicle_requisition_details, id: item.source_id }))}
                              </option>
                            ))}
                          </SearchSelect>
                          <button
                            type="button"
                            disabled={actingKey === key}
                            onClick={() => handleAssignAndApprove(item)}
                            className="flex items-center gap-1 text-xs px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold disabled:opacity-50 transition-colors"
                          >
                            {actingKey === key ? <Spinner size={14} /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                            Assign & Confirm
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                      {item.source_type === 'bill_claim' && <ClaimChangesNotice item={item} className="mt-3" />}
                      <div className="mt-3 flex flex-col sm:flex-row sm:items-center gap-2" onClick={(e) => e.stopPropagation()}>
                        {item.can_edit_asset_items && item.asset_requisition_details && (
                          <button
                            type="button"
                            onClick={() => setEditingItems(item)}
                            className="flex items-center justify-center gap-1 text-xs px-3 py-2 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 font-semibold transition-colors"
                          >
                            <Package className="w-3.5 h-3.5" /> Edit items
                          </button>
                        )}
                        {item.conveyance_disburser_bypass && (
                          <input
                            type="text"
                            placeholder="Voucher no (blank = automatic)"
                            title="Disburse approves this claim, puts it on its own Bill and records this voucher"
                            value={voucherDraft[key] || ''}
                            onChange={(e) => setVoucherDraft((prev) => ({ ...prev, [key]: e.target.value }))}
                            className="min-w-[160px] text-xs px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none"
                          />
                        )}
                        <input
                          type="text"
                          aria-label="Remarks"
                          placeholder={item.source_type === 'bill_claim' ? 'Remarks (needed to Return or Reject)' : item.source_type === 'vehicle_requisition' ? 'Remarks (a reason is needed to Reject)' : 'Remarks (optional)'}
                          value={remarksDraft[key] || ''}
                          onChange={(e) => setRemarksDraft((prev) => ({ ...prev, [key]: e.target.value }))}
                          className="flex-1 min-w-[160px] text-xs px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none"
                        />
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={actingKey === key}
                            onClick={() => handleAct(item, 'rejected')}
                            className="flex items-center gap-1 text-xs px-3 py-2 rounded-lg bg-rose-50 text-rose-700 hover:bg-rose-100 font-semibold disabled:opacity-50 transition-colors"
                          >
                            <XCircle className="w-3.5 h-3.5" /> Reject
                          </button>
                          {item.source_type === 'bill_claim' && !item.adhoc && (
                            <ReturnButton item={item} compact disabled={actingKey === key} onClick={() => handleAct(item, 'returned')} />
                          )}
                          {item.can_add_adhoc && (
                            <button
                              type="button"
                              disabled={actingKey === key}
                              onClick={() => setAdhocFor(item)}
                              title="Ask one more person to approve before you decide"
                              className="flex items-center gap-1 text-xs px-3 py-2 rounded-lg bg-violet-50 text-violet-700 hover:bg-violet-100 font-semibold disabled:opacity-50 transition-colors"
                            >
                              <UserPlus className="w-3.5 h-3.5" /> Add approver
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={actingKey === key}
                            onClick={() => handleApprove(item)}
                            className="flex items-center gap-1 text-xs px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold disabled:opacity-50 transition-colors"
                          >
                            {actingKey === key ? (
                              <Spinner size={14} />
                            ) : item.conveyance_disburser_bypass ? (
                              <Wallet className="w-3.5 h-3.5" />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            )}
                            {item.conveyance_disburser_bypass ? 'Disburse' : 'Approve'}
                          </button>
                        </div>
                      </div>
                      {item.source_type === 'bill_claim' && (
                        <div onClick={(e) => e.stopPropagation()}>
                          <ReclaimTick item={item} checked={!!reclaimDraft[key]} onChange={(v) => setReclaimDraft((prev) => ({ ...prev, [key]: v }))} />
                        </div>
                      )}
                      </>
                    )}
                  </div>
                );
  };

  return (
    // Phone: no page colour of its own (the header's glow shows through)
    // and the title sits in the header (usePhoneHeaderTitle).
    <div className="w-full min-h-[calc(100vh-4rem)] text-slate-900">
      {tripFor && <ChangeTripPopup r={tripFor} onClose={() => setTripFor(null)} onDone={() => { setTripFor(null); void load(true); }} />}
      <div className="w-full px-4 sm:px-6 lg:px-8 pt-3 pb-8">
        {!isNativeApp && (
          <div className="hidden md:block">
            <ModulePath path={['Self Service', 'Approve Application']} onBack={onBack} />
          </div>
        )}

        <ApproverSignatureCard token={token} />
        <div className={isPhone ? '' : 'bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden'}>
          <div className="flex items-center justify-between gap-3 px-4 py-3 md:px-6 md:py-5 border-b border-slate-100 flex-wrap">
            <div className="hidden md:flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-blue-50 flex items-center justify-center shrink-0">
                <ShieldCheck className="w-5 h-5 text-blue-600" />
              </div>
              <div>
                <h1 className="text-base font-bold text-slate-900">
                  Approve Application
                  {items.length > 0 && (
                    <span className="ml-2 inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1.5 rounded-full bg-blue-600 text-white text-[11px] font-bold align-middle">
                      {items.length}
                    </span>
                  )}
                </h1>
                <p className="text-xs text-slate-500">Requests waiting on your approval, across every workflow you're a part of.</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-full bg-slate-100 p-0.5" role="tablist" aria-label="Approve Application">
                {(
                  [
                    ['pending', 'Pending'],
                    ['history', 'History']
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={view === key}
                    onClick={() => setView(key)}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                      view === key ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {label}
                    {/* Phone: the count sits here, the title row is hidden. */}
                    {key === 'pending' && items.length > 0 && (
                      <span className={`md:hidden ml-1.5 px-1.5 rounded-full text-[11px] ${view === key ? 'bg-white/25' : 'bg-blue-100 text-blue-700'}`}>{items.length}</span>
                    )}
                  </button>
                ))}
              </div>
              {view === 'pending' && !isPhone && (
                <div className="inline-flex rounded-full bg-slate-100 p-0.5" role="group" aria-label="Layout">
                  {(
                    [
                      ['row', 'One row'],
                      ['card', 'Detailed']
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={layout === k}
                      onClick={() => setLayout(k)}
                      className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors ${layout === k ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
              {view === 'pending' && (
                <button
                  type="button"
                  onClick={load}
                  disabled={loading}
                  className="flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
                </button>
              )}
            </div>
          </div>

          {view === 'history' ? (
            <ApprovalHistory token={token} />
          ) : (
          <>
          {message && (
            <div
              className={`mx-6 mt-4 flex items-center gap-2 text-xs px-3 py-2.5 rounded-xl ${
                message.type === 'success' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
              }`}
            >
              {message.type === 'success' ? <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> : <XCircle className="w-3.5 h-3.5 shrink-0" />}
              <span>{message.text}</span>
            </div>
          )}

          {!loading && items.length > 0 && (
            <div className={`flex flex-col gap-2.5 ${isPhone ? 'pt-3' : 'px-6 py-3.5 border-b border-slate-100'}`}>
              <div className="flex items-center gap-2 flex-wrap">
                <span className={`relative ${isPhone ? 'flex-1 min-w-0' : 'flex-1 min-w-[240px]'}`}>
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={fq}
                    onChange={(e) => setFq(e.target.value)}
                    placeholder="Search name, Employee ID, department…"
                    aria-label="Search requests"
                    className="w-full h-9 pl-8 pr-3 text-xs rounded-xl border border-slate-200 bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-300"
                  />
                </span>
                {isPhone ? (
                  <button
                    type="button"
                    onClick={() => setFilterSheet(true)}
                    className="shrink-0 h-9 inline-flex items-center gap-1.5 px-3 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" /> Filters{extraFilters ? ` · ${extraFilters}` : ''}
                  </button>
                ) : (
                  <>
                    {whenSelect}
                    {customDates}
                    {whoSelect}
                    {sortSelect}
                  </>
                )}
              </div>
              <div className={`flex gap-1.5 ${isPhone ? 'overflow-x-auto pb-0.5 -mx-1 px-1' : 'flex-wrap'}`}>
                <FilterChip label="All" n={items.length} on={fType === 'all'} onClick={() => setFType('all')} />
                {typeCounts.map(([k, n]) => (
                  <FilterChip key={k} label={typeLabelOf(k)} n={n} on={fType === k} onClick={() => setFType(fType === k ? 'all' : k)} />
                ))}
              </div>
              <div className={`flex gap-1.5 items-center ${isPhone ? 'overflow-x-auto pb-0.5 -mx-1 px-1' : 'flex-wrap'}`}>
                <span className="shrink-0 text-[11px] font-semibold text-slate-500 mr-0.5">Waiting:</span>
                <FilterChip label="Today" n={ageCounts.today} dot="bg-emerald-500" on={fAge === 'today'} onClick={() => setFAge(fAge === 'today' ? 'all' : 'today')} />
                <FilterChip label="1–2 days" n={ageCounts.mid} dot="bg-amber-500" on={fAge === 'mid'} onClick={() => setFAge(fAge === 'mid' ? 'all' : 'mid')} />
                <FilterChip label="3+ days" n={ageCounts.old} dot="bg-rose-500" on={fAge === 'old'} onClick={() => setFAge(fAge === 'old' ? 'all' : 'old')} />
                {anyFilter && (
                  <button type="button" onClick={clearFilters} className="shrink-0 ml-1 text-xs font-semibold text-blue-600 hover:underline">
                    Clear filters
                  </button>
                )}
              </div>
            </div>
          )}

          {filterSheet &&
            createPortal(
              <div className="liquid-glass-backdrop fixed inset-0 z-[1300] flex items-end sm:items-center justify-center p-3" onClick={() => setFilterSheet(false)}>
                <div className="w-full max-w-sm" onClick={(e) => e.stopPropagation()}>
                  <div role="dialog" aria-modal="true" aria-label="Filters" className="liquid-glass liquid-glass-in rounded-[32px] p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-base font-bold text-slate-900">Filters</h3>
                      <button type="button" onClick={() => setFilterSheet(false)} aria-label="Close" className="liquid-glass-chip w-9 h-9 rounded-full flex items-center justify-center text-slate-600">
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="liquid-glass-inset rounded-2xl p-3 space-y-2.5 [&_select]:w-full">
                      {whenSelect}
                      {customDates}
                      <div className="[&>*]:w-full">{whoSelect}</div>
                      {sortSelect}
                    </div>
                    <div className="flex gap-2">
                      <button type="button" onClick={clearFilters} className="liquid-glass-chip flex-1 rounded-full py-2.5 text-sm font-semibold text-slate-700">
                        Clear
                      </button>
                      <button type="button" onClick={() => setFilterSheet(false)} className="liquid-glass-button flex-1 rounded-full py-2.5 text-sm font-semibold">
                        Show {shown.length}
                      </button>
                    </div>
                  </div>
                </div>
              </div>,
              document.body
            )}

          {!loading && pickable.length > 0 && (
            <div className={`flex items-center justify-between gap-3 flex-wrap ${isPhone ? 'pt-3 pb-1' : 'px-6 py-3 border-b border-slate-100'}`}>
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  className="w-4 h-4 accent-emerald-600"
                  checked={allPicked}
                  onChange={() => setPicked(allPicked ? new Set() : new Set(pickable.map(keyFor)))}
                />
                {allPicked ? 'Unselect all' : `Select all (${pickable.length})`}
              </label>
              <button
                type="button"
                onClick={() => void approvePicked()}
                disabled={!pickedItems.length || bulkBusy}
                className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-2 rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                {bulkBusy ? <Spinner size={12} /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                Approve selected{pickedItems.length ? ` (${pickedItems.length})` : ''}
              </button>
            </div>
          )}

          {/* While something is ticked, the action also floats at the bottom,
              so it is at hand however far down the list you are. */}
          {!loading && pickedItems.length > 0 && (
            <div className="fixed inset-x-0 bottom-[calc(6rem+env(safe-area-inset-bottom))] md:bottom-6 z-40 flex justify-center px-4 pointer-events-none">
              <div className="pointer-events-auto flex items-center gap-2 rounded-full bg-slate-900/90 backdrop-blur px-2 py-2 shadow-xl">
                <button
                  type="button"
                  onClick={() => setPicked(new Set())}
                  className="px-3 py-1.5 rounded-full text-xs font-semibold text-white/80 hover:text-white"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={() => void approvePicked()}
                  disabled={bulkBusy}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold px-4 py-2 rounded-full bg-emerald-500 text-white hover:bg-emerald-600 disabled:opacity-50"
                >
                  {bulkBusy ? <Spinner size={12} /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                  Approve {pickedItems.length} selected
                </button>
              </div>
            </div>
          )}

          {loading ? (
            <SelfBodySkeleton shape="requests" />
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center gap-2 text-center py-14 px-5 text-slate-400">
              <Inbox className="w-6 h-6 text-slate-300" />
              <p className="text-sm">Nothing waiting on you right now.</p>
            </div>
          ) : shown.length === 0 ? (
            <div className="flex flex-col items-center gap-2 text-center py-12 px-5 text-slate-400">
              <Search className="w-6 h-6 text-slate-300" />
              <p className="text-sm">No request matches these filters.</p>
              <button type="button" onClick={clearFilters} className="text-xs font-semibold text-blue-600 hover:underline">
                Clear filters
              </button>
            </div>
          ) : (
            <div className={isPhone ? 'space-y-3.5 pt-2' : 'p-5 space-y-4 bg-slate-50/60'}>
              {layout === 'row' && !isPhone ? renderRowTables() : shown.map((item, idx) => renderCard(item, idx))}
            </div>
          )}
          </>
          )}
        </div>
      </div>

      {adhocFor && (
        <AddAdhocApproverModal
          token={token}
          item={adhocFor}
          onClose={() => setAdhocFor(null)}
          onDone={(name) => {
            const k = keyFor(adhocFor);
            setAdhocFor(null);
            setItems((prev) => prev.filter((i) => keyFor(i) !== k));
            setMessage({ type: 'success', text: `Sent to ${name} for approval — it comes back to you after they approve.` });
          }}
        />
      )}

      {editingItems && (
        <AssetRequisitionEditItemsModal
          token={token}
          requisitionId={Number(editingItems.source_id)}
          requesterName={editingItems.requested_by_name}
          items={editingItems.asset_requisition_details?.items || []}
          onClose={() => setEditingItems(null)}
          onSaved={() => {
            setEditingItems(null);
            setViewingAssetRequisition(null);
            load();
          }}
        />
      )}

      {fulfilling && (
        <AssetFulfillModal
          token={token}
          requisitionId={Number(fulfilling.source_id)}
          mode="approve"
          requesterName={fulfilling.requested_by_name}
          items={fulfilling.asset_requisition_details?.items || []}
          onClose={() => setFulfilling(null)}
          onDone={() => {
            const f = fulfilling;
            setFulfilling(null);
            setMessage({ type: 'success', text: 'Handed over — the employee has been notified to confirm it.' });
            setItems((prev) => prev.filter((i) => keyFor(i) !== keyFor(f)));
          }}
        />
      )}

      {detailsOf && <RequestDetailsPopup token={token} type={detailsOf.source_type} id={Number(detailsOf.source_id)} onClose={() => setDetailsOf(null)} />}

      {viewingRef && (
        <ClaimLocationMap claim={refToClaimRecord(viewingRef.ref, viewingRef.item)} onClose={() => setViewingRef(null)} />
      )}

      {viewingAssetRequisition && viewingAssetRequisition.asset_requisition_details && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={(e) => { if (e.target === e.currentTarget) setViewingAssetRequisition(null); }}
        >
          <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-100 sticky top-0 bg-white">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-full bg-blue-50 flex items-center justify-center shrink-0">
                  <Package className="w-4.5 h-4.5 text-blue-600" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-slate-900">Asset Requisition Details</h2>
                  <p className="text-xs text-slate-500">
                    From {viewingAssetRequisition.requested_by_name || `User #${viewingAssetRequisition.requested_by}`}
                  </p>
                </div>
              </div>
              {viewingAssetRequisition.can_edit_asset_items && (
                <button
                  type="button"
                  onClick={() => setEditingItems(viewingAssetRequisition)}
                  className="ml-auto text-xs font-semibold px-3 py-1.5 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 shrink-0"
                >
                  Edit items
                </button>
              )}
              <button
                type="button"
                onClick={() => setViewingAssetRequisition(null)}
                aria-label="Close"
                className="w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-5 py-4 space-y-4">
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <div className="font-semibold text-slate-400 mb-0.5">Category</div>
                  <div className="text-slate-800">{viewingAssetRequisition.asset_requisition_details.asset_category}</div>
                </div>
                <div>
                  <div className="font-semibold text-slate-400 mb-0.5">Urgency</div>
                  <div
                    className={`inline-flex px-2 py-0.5 rounded-full font-semibold capitalize ${
                      viewingAssetRequisition.asset_requisition_details.urgency === 'high'
                        ? 'bg-rose-50 text-rose-700'
                        : viewingAssetRequisition.asset_requisition_details.urgency === 'medium'
                        ? 'bg-amber-50 text-amber-700'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {viewingAssetRequisition.asset_requisition_details.urgency}
                  </div>
                </div>
                {viewingAssetRequisition.asset_requisition_details.target_date && (
                  <div>
                    <div className="font-semibold text-slate-400 mb-0.5">Needed By</div>
                    <div className="text-slate-800">{viewingAssetRequisition.asset_requisition_details.target_date}</div>
                  </div>
                )}
                <div>
                  <div className="font-semibold text-slate-400 mb-0.5">Layer</div>
                  <div className="text-slate-800">
                    {viewingAssetRequisition.current_step} of {viewingAssetRequisition.total_steps}
                  </div>
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold text-slate-400 mb-1">Reason</div>
                <p className="text-sm text-slate-700 whitespace-pre-wrap">{viewingAssetRequisition.asset_requisition_details.reason}</p>
              </div>

              <div>
                <div className="text-xs font-semibold text-slate-400 mb-1.5">
                  Requested Items ({viewingAssetRequisition.asset_requisition_details.items.length})
                </div>
                <div className="space-y-1.5">
                  {viewingAssetRequisition.asset_requisition_details.items.map((it, idx) => (
                    <div key={idx} className="flex items-baseline justify-between gap-2 text-sm bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                      <div>
                        <span className="font-medium text-slate-800">{it.item_name}</span>
                        <span className="text-slate-500"> — {it.purpose}</span>
                        <EmptyInfoText it={it} />
                      </div>
                      <span className="shrink-0 font-semibold text-slate-700">{Number(it.quantity)} {it.unit}</span>
                    </div>
                  ))}
                </div>
              </div>

              {viewingAssetRequisition.asset_requisition_details.has_attachment && (
                <div className="flex items-center gap-2 text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                  <Paperclip className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{viewingAssetRequisition.asset_requisition_details.attachment_filename}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
// "Add approver": ask one more person to approve this request before you
// decide (POST /api/my-approvals/:id/adhoc). Liquid-glass popup (house style).
const AddAdhocApproverModal: React.FC<{
  token: string;
  item: MyApprovalItem;
  onClose: () => void;
  onDone: (name: string) => void;
}> = ({ token, item, onClose, onDone }) => {
  const [people, setPeople] = useState<{ id: number; name: string; employee_id: string | null; designation: string | null; department: string | null }[] | null>(null);
  const [pick, setPick] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetch(apiUrl('/api/my-approvals/adhoc-candidates'), { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => {
        const data = await r.json().catch(() => []);
        if (!r.ok) throw new Error(data?.error || 'Could not load people.');
        setPeople((Array.isArray(data) ? data : []).filter((p: any) => Number(p.id) !== Number(item.requested_by)));
      })
      .catch((e) => {
        setPeople([]);
        setError(e.message);
      });
  }, [token, item.requested_by]);
  const send = async () => {
    const who = people?.find((p) => String(p.id) === pick);
    if (!who || !note.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(apiUrl(`/api/my-approvals/${item.id}/adhoc`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ approver_user_id: who.id, note: note.trim() })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not add the approver.');
      onDone(who.name);
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <div className="fixed inset-0 z-[95] liquid-glass-backdrop flex items-end sm:items-center justify-center p-3 sm:p-4" onClick={onClose}>
      <div role="dialog" aria-label="Add an approver" onClick={(e) => e.stopPropagation()} className="liquid-glass liquid-glass-in rounded-[32px] w-full max-w-md">
        <button type="button" onClick={onClose} aria-label="Close" className="liquid-glass-chip absolute top-3.5 right-3.5 z-10 p-1.5 rounded-full text-slate-600 hover:text-slate-900">
          <X className="w-4 h-4" />
        </button>
        <div className="px-6 pt-6 pb-5">
          <div className="liquid-glass-inset w-12 h-12 rounded-[16px] flex items-center justify-center mb-3">
            <UserPlus className="w-6 h-6 text-violet-600" />
          </div>
          <h2 className="text-lg font-bold text-slate-900">Add an approver</h2>
          <p className="mt-1 text-sm text-slate-600">
            {item.source_label} — from {item.requested_by_name || 'the employee'}. The person you pick approves first; then it comes back to you to decide.
          </p>
          <label className="block mt-4 text-xs font-semibold text-slate-700">Who should approve</label>
          <SearchSelect
            value={pick}
            onChange={(e) => setPick(e.target.value)}
            disabled={people === null}
            className="mt-1 w-full text-sm px-3 py-2.5 bg-white/80 border border-slate-200 rounded-xl focus:ring-2 focus:ring-violet-500 focus:outline-none"
          >
            <option value="">{people === null ? 'Loading…' : '— Select employee —'}</option>
            {(people || []).map((p) => (
              <option key={p.id} value={p.id}>
                {[p.name, p.employee_id, p.designation, p.department].filter(Boolean).join(' · ')}
              </option>
            ))}
          </SearchSelect>
          <label className="block mt-3 text-xs font-semibold text-slate-700">Why their approval is needed</label>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            maxLength={500}
            placeholder="e.g. Please check the budget before I approve."
            className="mt-1 w-full text-sm px-3 py-2.5 bg-white/80 border border-slate-200 rounded-xl focus:ring-2 focus:ring-violet-500 focus:outline-none"
          />
          {error && <p className="mt-2 text-xs font-semibold text-rose-600">{error}</p>}
          <button
            type="button"
            onClick={send}
            disabled={busy || !pick || !note.trim()}
            className="liquid-glass-button w-full mt-4 py-3 rounded-full font-semibold disabled:opacity-50"
          >
            {busy ? 'Sending…' : 'Send for approval'}
          </button>
        </div>
      </div>
    </div>
  );
};
