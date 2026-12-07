/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Payroll -> Loans & Advances — "লোন এবং অ্যাডভান্স স্যালারি".
//
// Built on the existing employee_advances API
// (GET/POST/PUT/DELETE /api/payroll/advances) plus the newer
// advance_requests API (GET /api/payroll/advance-requests,
// POST /api/payroll/advance-requests/:id/decision) for the
// employee-submit -> Admin-approve/reject flow. Three tabs sharing related
// data:
//   * Requests — log a new advance/loan directly (an Admin creating one
//     here *is* immediate approval) and see every one ever logged.
//   * Approvals — pending advance_requests submitted by employees with a
//     linked login (POST /api/user-advance-requests, elsewhere in the app);
//     Approve turns one into a real employee_advances row, Reject closes it
//     out with a remark. Both decisions are final — a decided request drops
//     off this list.
//   * Repayment Tracker — the same employee_advances rows, read-focused:
//     EMI, paid so far, remaining balance, progress bar.
//
//   * To Pay — approved loans waiting for Accounts to give the money
//     ("Mark as paid", Payroll "Accounts Pay" layer). Nothing is taken from
//     the salary before that (LoanPlan.ts).
//
// Each loan's repayment plan (start month, equal / all at once / month by
// month, skipped months, pay off early) is the Plan popup; money paid back
// outside the salary is "Repaid" (Accounts Pay). Otherwise paid_amount
// moves when a salary that took an installment is marked Paid
// (settlePaidPayroll, PayrollApprovalRoutes.ts). Popups: LoanPayoutPlan.tsx.

import { maskMoney } from '../lib/payrollAmounts';
import React, { useEffect, useMemo, useState } from 'react';
import {
  HandCoins,
  Plus,
  Pencil,
  Trash2,
  X,
  CheckCircle2,
  XCircle,
  Clock,
  RefreshCw,
  Wallet,
  Lock
} from 'lucide-react';
import { apiUrl } from '../lib/api';
import { Spinner } from './Spinner';
import { confirmDialog } from '../lib/confirmDialog';
import { LoadingBlock } from './LoadingBlock';

import { SearchSelect } from './Combobox';
import { personLabel } from '../lib/personLabel';
import { PayOutModal, PlanModal, RepayModal, monthName, methodLabel } from './LoanPayoutPlan';
interface LoanAdvanceManagementPanelProps {
  token: string;
  // Accounts' "Loans & Advances — add / change" layer: new loan, edit, plan,
  // settle, delete, approve / reject a request. Without it the page only shows.
  canManage?: boolean;
}

interface AdvanceRecord {
  id: number;
  employee_id: number;
  employee_name: string;
  employee_code: string | null;
  total_amount: number;
  monthly_installment: number;
  paid_amount: number;
  remaining_amount: number;
  reason: string | null;
  status: 'active' | 'completed';
  // Loan or Salary Advance — shown apart on Payroll -> Approval -> Top Sheet.
  kind?: 'loan' | 'advance';
  created_at: string;
  // Paying it out and paying it back (LoanPlan.ts): 'pending' = approved,
  // waiting for Accounts to give the money (nothing taken from salary yet).
  disbursement_status?: 'pending' | 'paid';
  disbursed_at?: string | null;
  disbursement_method?: string | null;
  repay_start_month?: string | null;
  repay_mode?: 'equal' | 'lump' | 'custom';
}

interface AdvanceRequest {
  id: number;
  employee_id: number;
  employee_name: string;
  employee_code: string | null;
  total_amount: number;
  monthly_installment: number;
  reason: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  created_at: string;
  // Self Service requests (LoanRequestRoutes.ts): loan or salary advance,
  // how many installments, and where its approval chain is — 'in_progress'
  // = still with the approvers (decided there first), 'approved' = they
  // recommended it, 'none' = no chain.
  request_kind?: 'loan' | 'advance';
  installments?: number | null;
  chain_status?: 'in_progress' | 'approved' | 'rejected' | 'none' | null;
}

interface EmployeeLite {
  id: number;
  employee_code: string | null;
  name: string;
  department: string | null;
  designation: string | null;
}

const money = maskMoney((n: number | null | undefined) =>
  `৳${(Number(n) || 0).toLocaleString('en-BD', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

export const LoanAdvanceManagementPanel: React.FC<LoanAdvanceManagementPanelProps> = ({ token, canManage = true }) => {
  const authHeaders = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
  const [subTab, setSubTab] = useState<'requests' | 'approvals' | 'topay' | 'tracker'>(() => {
    // A "Loan / Advance request" alert opens Approvals; "Loan Ready to Pay" opens To Pay.
    try {
      const t = sessionStorage.getItem('loans_subtab');
      sessionStorage.removeItem('loans_subtab');
      if (t === 'approvals') return 'approvals';
      if (t === 'topay') return 'topay';
    } catch {
      // storage unavailable
    }
    return 'requests';
  });

  const [advances, setAdvances] = useState<AdvanceRecord[]>([]);
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'completed'>('active');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');

  const [pendingRequests, setPendingRequests] = useState<AdvanceRequest[]>([]);
  const [requestsLoading, setRequestsLoading] = useState(false);
  const [requestsError, setRequestsError] = useState('');
  const [decidingId, setDecidingId] = useState<number | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<AdvanceRecord | null>(null);
  // Loans approved but not paid out yet, and whether this account may pay
  // them out / record repayments (Payroll "Accounts Pay" layer).
  const [toPay, setToPay] = useState<AdvanceRecord[]>([]);
  const [canPay, setCanPay] = useState(false);
  const [popup, setPopup] = useState<{ kind: 'payout' | 'plan' | 'repay'; loan: AdvanceRecord } | null>(null);

  const fetchToPay = async () => {
    try {
      const res = await fetch(apiUrl('/api/payroll/advances?status=active'), { headers: authHeaders });
      if (res.ok) setToPay(((await res.json()) as AdvanceRecord[]).filter((a) => a.disbursement_status === 'pending'));
    } catch {
      // the To Pay list just stays as it was
    }
  };
  useEffect(() => {
    fetchToPay();
    fetch(apiUrl('/api/payroll/approval-access'), { headers: authHeaders })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setCanPay(!!d?.accounts_pay))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const refreshAll = () => {
    fetchAdvances();
    fetchToPay();
  };

  const fetchAdvances = async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (statusFilter !== 'all') params.set('status', statusFilter);
      const res = await fetch(apiUrl(`/api/payroll/advances?${params.toString()}`), { headers: authHeaders });
      if (!res.ok) {
        setError(res.status === 403 ? "You don't have access to Loans & Advances." : 'Failed to load advances.');
        return;
      }
      setAdvances(await res.json());
    } catch {
      setError('Failed to load advances.');
    } finally {
      setLoading(false);
    }
  };

  const fetchPendingRequests = async () => {
    setRequestsLoading(true);
    setRequestsError('');
    try {
      const res = await fetch(apiUrl('/api/payroll/advance-requests?status=pending'), { headers: authHeaders });
      if (!res.ok) {
        setRequestsError(res.status === 403 ? "You don't have access to Loans & Advances." : 'Failed to load pending requests.');
        return;
      }
      setPendingRequests(await res.json());
    } catch {
      setRequestsError('Failed to load pending requests.');
    } finally {
      setRequestsLoading(false);
    }
  };

  useEffect(() => {
    fetchAdvances();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter]);

  useEffect(() => {
    fetchPendingRequests();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const decideRequest = async (request: AdvanceRequest, action: 'approve' | 'reject') => {
    if (action === 'reject' && !(await confirmDialog(`Reject ${request.employee_name}'s loan/advance request?`))) return;
    setDecidingId(request.id);
    setRequestsError('');
    try {
      const res = await fetch(apiUrl(`/api/payroll/advance-requests/${request.id}/decision`), {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action })
      });
      const data = await res.json();
      if (!res.ok) {
        setRequestsError(data.error || `Failed to ${action} the request.`);
        return;
      }
      await fetchPendingRequests();
      if (action === 'approve') refreshAll();
    } catch {
      setRequestsError(`Failed to ${action} the request.`);
    } finally {
      setDecidingId(null);
    }
  };

  const markCompleted = async (a: AdvanceRecord) => {
    if (!(await confirmDialog(`Mark "${a.employee_name}"'s advance as fully settled (Completed)?`))) return;
    setActionError('');
    try {
      const res = await fetch(apiUrl(`/api/payroll/advances/${a.id}`), {
        method: 'PUT',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'completed' })
      });
      const data = await res.json();
      if (!res.ok) {
        setActionError(data.error || 'Failed to update advance.');
        return;
      }
      await fetchAdvances();
    } catch {
      setActionError('Failed to update advance.');
    }
  };

  const remove = async (a: AdvanceRecord) => {
    if (!(await confirmDialog(`Delete this advance for "${a.employee_name}"? This cannot be undone.`))) return;
    setActionError('');
    try {
      const res = await fetch(apiUrl(`/api/payroll/advances/${a.id}`), { method: 'DELETE', headers: authHeaders });
      const data = await res.json();
      if (!res.ok) {
        setActionError(data.error || 'Failed to delete advance.');
        return;
      }
      await fetchAdvances();
    } catch {
      setActionError('Failed to delete advance.');
    }
  };

  const totals = advances.reduce(
    (acc, a) => {
      acc.total += Number(a.total_amount) || 0;
      acc.paid += Number(a.paid_amount) || 0;
      acc.remaining += Number(a.remaining_amount) || 0;
      return acc;
    },
    { total: 0, paid: 0, remaining: 0 }
  );

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-full bg-blue-50 flex items-center justify-center shrink-0">
            <HandCoins className="w-5 h-5 text-blue-600" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-800">Loans &amp; Advance Salary</h2>
            <p className="text-[11px] text-slate-500 mt-0.5 max-w-md">
              Log employee loans/advances and track EMI recovery against each month's payroll.
            </p>
          </div>
        </div>
        {canManage && (
        <button
          onClick={() => {
            setEditing(null);
            setShowForm(true);
          }}
          className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg transition-colors shrink-0"
        >
          <Plus className="w-3.5 h-3.5" /> New Loan / Advance
        </button>
        )}
      </div>
      {!canManage && (
        <div className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600">
          <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            <b className="text-slate-800">Loans &amp; Advances are handled by Accounts.</b> You can see every loan and request here; giving, changing or deciding one needs
            the "Loans &amp; Advances — add / change" permission.
          </span>
        </div>
      )}

      <div className="flex items-center gap-1 bg-white border border-slate-200 rounded-xl p-1 w-fit">
        <button
          onClick={() => setSubTab('requests')}
          className={`px-4 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
            subTab === 'requests' ? 'bg-blue-600 text-white' : 'text-slate-500 hover:text-blue-600'
          }`}
        >
          Requests
        </button>
        <button
          onClick={() => setSubTab('approvals')}
          className={`relative px-4 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
            subTab === 'approvals' ? 'bg-blue-600 text-white' : 'text-slate-500 hover:text-blue-600'
          }`}
        >
          Approvals
          {pendingRequests.length > 0 && (
            <span className="absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 flex items-center justify-center text-[9px] font-bold rounded-full bg-rose-500 text-white">
              {pendingRequests.length}
            </span>
          )}
        </button>
        <button
          onClick={() => setSubTab('topay')}
          className={`relative px-4 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
            subTab === 'topay' ? 'bg-blue-600 text-white' : 'text-slate-500 hover:text-blue-600'
          }`}
        >
          To Pay
          {toPay.length > 0 && (
            <span className="absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 flex items-center justify-center text-[9px] font-bold rounded-full bg-rose-500 text-white">
              {toPay.length}
            </span>
          )}
        </button>
        <button
          onClick={() => setSubTab('tracker')}
          className={`px-4 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
            subTab === 'tracker' ? 'bg-blue-600 text-white' : 'text-slate-500 hover:text-blue-600'
          }`}
        >
          Repayment Tracker
        </button>
      </div>

      {/* Filters */}
      {subTab !== 'approvals' && subTab !== 'topay' && (
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-3 flex flex-wrap items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
            className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400"
          >
            <option value="active">Active</option>
            <option value="completed">Completed</option>
            <option value="all">All</option>
          </select>
          <button
            onClick={fetchAdvances}
            className="w-8 h-8 flex items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:text-blue-600 hover:border-blue-200 transition-colors shrink-0"
            title="Refresh"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {actionError && (
        <p className="text-xs text-rose-600 bg-rose-50 border border-rose-100 rounded-lg px-3 py-2">{actionError}</p>
      )}

      {subTab === 'topay' ? (
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-100">
            <p className="text-xs text-slate-500">
              Approved, waiting for Accounts to give the money. Nothing is taken from the salary until it is marked paid.
            </p>
            <button
              onClick={fetchToPay}
              className="w-7 h-7 flex items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:text-blue-600 hover:border-blue-200 transition-colors shrink-0"
              title="Refresh"
              aria-label="Refresh"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
          {toPay.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-16">Nothing waiting to be paid out.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {toPay.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-800 truncate">
                      {a.employee_name}
                      <span className="ml-2 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">{a.kind === 'loan' ? 'Loan' : 'Salary Advance'}</span>
                    </p>
                    <p className="text-[11px] text-slate-400">
                      {a.employee_code || '—'} &middot; {money(a.total_amount)} &middot; EMI {money(a.monthly_installment)}/mo
                      {a.repay_start_month ? ` · wants to start ${monthName(a.repay_start_month)}` : ''}
                      {a.reason ? ` · ${a.reason}` : ''}
                    </p>
                  </div>
                  {canPay ? (
                    <button
                      onClick={() => setPopup({ kind: 'payout', loan: a })}
                      className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg shrink-0"
                    >
                      <Wallet className="w-3.5 h-3.5" /> Mark as paid
                    </button>
                  ) : (
                    <span className="text-[11px] text-amber-700 bg-amber-50 rounded-lg px-2 py-1 shrink-0">Waiting for Accounts</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : subTab === 'approvals' ? (
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
          {requestsError && (
            <p className="text-xs text-rose-600 bg-rose-50 border-b border-rose-100 px-4 py-2">{requestsError}</p>
          )}
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-100">
            <p className="text-xs text-slate-500">Loan/advance requests submitted by employees, awaiting a decision.</p>
            <button
              onClick={fetchPendingRequests}
              className="w-7 h-7 flex items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:text-blue-600 hover:border-blue-200 transition-colors shrink-0"
              title="Refresh"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
          {requestsLoading ? (
            <LoadingBlock />
          ) : pendingRequests.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-16">No pending requests.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {pendingRequests.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-800 truncate">
                      {r.employee_name}
                      <span className="ml-2 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                        {r.request_kind === 'advance' ? 'Salary Advance' : 'Loan'}
                      </span>
                      {r.chain_status === 'in_progress' && (
                        <span className="ml-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 text-amber-700">With approvers</span>
                      )}
                      {r.chain_status === 'approved' && (
                        <span className="ml-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700">Recommended by approvers</span>
                      )}
                    </p>
                    <p className="text-[11px] text-slate-400">
                      {r.employee_code || '—'} &middot; {money(r.total_amount)} total &middot; EMI {money(r.monthly_installment)}/mo
                      {r.installments ? ` × ${r.installments}` : ''}
                      {r.reason ? ` · ${r.reason}` : ''}
                    </p>
                  </div>
                  {canManage && (
                  <div className="flex items-center gap-1.5 shrink-0" title={r.chain_status === 'in_progress' ? 'Still with its approvers in Approve Applications' : undefined}>
                    <button
                      onClick={() => decideRequest(r, 'approve')}
                      disabled={decidingId === r.id || r.chain_status === 'in_progress'}
                      className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-semibold rounded-lg transition-all disabled:opacity-50"
                    >
                      {decidingId === r.id ? <Spinner size={14} /> : <CheckCircle2 className="w-3.5 h-3.5" />} Approve
                    </button>
                    <button
                      onClick={() => decideRequest(r, 'reject')}
                      disabled={decidingId === r.id || r.chain_status === 'in_progress'}
                      className="flex items-center gap-1.5 px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold rounded-lg transition-all disabled:opacity-50"
                    >
                      {decidingId === r.id ? <Spinner size={14} /> : <XCircle className="w-3.5 h-3.5" />} Reject
                    </button>
                  </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
      <>
      {subTab === 'tracker' && !loading && !error && advances.length > 0 && (
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4">
            <p className="text-[11px] text-slate-500">Total Issued</p>
            <p className="text-lg font-semibold text-slate-800">{money(totals.total)}</p>
          </div>
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4">
            <p className="text-[11px] text-slate-500">Recovered So Far</p>
            <p className="text-lg font-semibold text-emerald-700">{money(totals.paid)}</p>
          </div>
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4">
            <p className="text-[11px] text-slate-500">Outstanding</p>
            <p className="text-lg font-semibold text-rose-600">{money(totals.remaining)}</p>
          </div>
        </div>
      )}

      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        {loading ? (
          <LoadingBlock />
        ) : error ? (
          <p className="text-xs text-rose-600 text-center py-16">{error}</p>
        ) : advances.length === 0 ? (
          <p className="text-xs text-slate-400 text-center py-16">No advances match this filter.</p>
        ) : subTab === 'requests' ? (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200">
              <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider">
                <tr>
                  <th className="px-4 py-2.5 text-left">Employee</th>
                  <th className="px-4 py-2.5 text-left">Reason</th>
                  <th className="px-4 py-2.5 text-right">Total Amount</th>
                  <th className="px-4 py-2.5 text-right">Monthly EMI</th>
                  <th className="px-4 py-2.5 text-left">Status</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {advances.map((a) => (
                  <tr key={a.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <p className="font-medium text-slate-800">{a.employee_name}</p>
                      <p className="text-[10px] text-slate-400">{a.employee_code || '—'}</p>
                    </td>
                    <td className="px-4 py-2.5 text-slate-500">
                      <span className={`inline-block mr-1.5 px-1.5 py-0.5 rounded text-[10px] font-semibold ${a.kind === 'loan' ? 'bg-indigo-50 text-indigo-700' : 'bg-amber-50 text-amber-700'}`}>{a.kind === 'loan' ? 'Loan' : 'Advance'}</span>
                      {a.reason || '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right text-slate-700">{money(a.total_amount)}</td>
                    <td className="px-4 py-2.5 text-right text-slate-700">{money(a.monthly_installment)}</td>
                    <td className="px-4 py-2.5">
                      {a.status === 'completed' ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700">
                          <CheckCircle2 className="w-2.5 h-2.5" /> Completed
                        </span>
                      ) : a.disbursement_status === 'pending' ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-rose-50 text-rose-700">
                          <Clock className="w-2.5 h-2.5" /> Waiting for payment
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700">
                          <Clock className="w-2.5 h-2.5" /> Active
                        </span>
                      )}
                      {a.disbursed_at && (
                        <p className="text-[10px] text-slate-400 mt-0.5">
                          Paid {String(a.disbursed_at).slice(0, 10)} · {methodLabel(a.disbursement_method)}
                          {a.repay_start_month ? ` · from ${monthName(a.repay_start_month)}` : ''}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        {canManage && (
                        <button
                          onClick={() => {
                            setEditing(a);
                            setShowForm(true);
                          }}
                          className="w-7 h-7 flex items-center justify-center text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg"
                          title="Edit"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        )}
                        {a.status === 'active' && canPay && a.disbursement_status === 'pending' && (
                          <button
                            onClick={() => setPopup({ kind: 'payout', loan: a })}
                            className="px-2.5 py-1 text-[11px] font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg"
                          >
                            Pay out
                          </button>
                        )}
                        {canManage && a.status === 'active' && (
                          <button
                            onClick={() => setPopup({ kind: 'plan', loan: a })}
                            className="px-2.5 py-1 text-[11px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg"
                          >
                            Plan
                          </button>
                        )}
                        {a.status === 'active' && canPay && a.disbursement_status !== 'pending' && (
                          <button
                            onClick={() => setPopup({ kind: 'repay', loan: a })}
                            className="px-2.5 py-1 text-[11px] font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-lg"
                          >
                            Repaid
                          </button>
                        )}
                        {canManage && a.status === 'active' && (
                          <button
                            onClick={() => markCompleted(a)}
                            className="px-2.5 py-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-lg"
                          >
                            Settle
                          </button>
                        )}
                        {canManage && Number(a.paid_amount) === 0 && !a.disbursed_at && (
                          <button
                            onClick={() => remove(a)}
                            className="w-7 h-7 flex items-center justify-center text-rose-500 hover:bg-rose-50 rounded-lg"
                            title="Delete"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {advances.map((a) => {
              const pct = Number(a.total_amount) > 0 ? Math.min(100, (Number(a.paid_amount) / Number(a.total_amount)) * 100) : 0;
              return (
                <li key={a.id} className="px-4 py-3">
                  <div className="flex items-center justify-between gap-3 mb-1.5">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-800 truncate">{a.employee_name}</p>
                      <p className="text-[11px] text-slate-400">{a.employee_code || '—'} &middot; EMI {money(a.monthly_installment)}/mo</p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-xs font-semibold text-slate-800">{money(a.paid_amount)} / {money(a.total_amount)}</p>
                      <p className="text-[10px] text-rose-500">{money(a.remaining_amount)} remaining</p>
                    </div>
                  </div>
                  <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full ${a.status === 'completed' ? 'bg-emerald-500' : 'bg-blue-500'}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      </>
      )}

      {popup && (() => {
        const props = {
          loan: popup.loan,
          authHeaders,
          onClose: () => setPopup(null),
          onDone: () => {
            setPopup(null);
            refreshAll();
          }
        };
        return popup.kind === 'payout' ? <PayOutModal key={`p${popup.loan.id}`} {...props} /> : popup.kind === 'plan' ? <PlanModal key={`l${popup.loan.id}`} {...props} /> : <RepayModal key={`r${popup.loan.id}`} {...props} />;
      })()}

      {showForm && (
        <AdvanceFormModal
          authHeaders={authHeaders}
          advance={editing}
          onClose={() => setShowForm(false)}
          onSaved={() => {
            setShowForm(false);
            refreshAll();
          }}
        />
      )}
    </div>
  );
};

const AdvanceFormModal: React.FC<{
  authHeaders: Record<string, string>;
  advance: AdvanceRecord | null;
  onClose: () => void;
  onSaved: () => void;
}> = ({ authHeaders, advance, onClose, onSaved }) => {
  const [employees, setEmployees] = useState<EmployeeLite[]>([]);
  const [employeeId, setEmployeeId] = useState(advance ? String(advance.employee_id) : '');
  const [totalAmount, setTotalAmount] = useState(advance ? String(advance.total_amount) : '');
  const [installment, setInstallment] = useState(advance ? String(advance.monthly_installment) : '');
  const [reason, setReason] = useState(advance?.reason || '');
  const [kind, setKind] = useState<'loan' | 'advance'>(advance?.kind === 'loan' ? 'loan' : 'advance');
  const [startMonth, setStartMonth] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (advance) return; // editing: employee/total are fixed, no need to load the picker
    (async () => {
      try {
        const res = await fetch(apiUrl('/api/payroll/employees'), { headers: authHeaders });
        if (res.ok) setEmployees(await res.json());
      } catch {
        // Dropdown just stays empty — error surfaces on submit instead.
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    })();
  }, []);

  const submit = async () => {
    setError('');
    if (!advance && !employeeId) {
      setError('Please select an employee.');
      return;
    }
    const inst = Number(installment);
    if (!inst || inst <= 0) {
      setError('Monthly EMI must be a positive number.');
      return;
    }
    if (!advance) {
      const total = Number(totalAmount);
      if (!total || total <= 0) {
        setError('Total Amount must be a positive number.');
        return;
      }
      if (inst > total) {
        setError("Monthly EMI can't be more than the Total Amount.");
        return;
      }
    }
    setSubmitting(true);
    try {
      const url = advance ? `/api/payroll/advances/${advance.id}` : '/api/payroll/advances';
      const res = await fetch(apiUrl(url), {
        method: advance ? 'PUT' : 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(
          advance
            ? { monthly_installment: inst, reason: reason.trim() || null, kind }
            : { employee_id: Number(employeeId), total_amount: Number(totalAmount), monthly_installment: inst, reason: reason.trim() || null, kind, repay_start_month: startMonth || null }
        )
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to save the advance.');
        return;
      }
      onSaved();
    } catch {
      setError('Failed to save the advance.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-800 flex items-center gap-2">
            <Wallet className="w-4 h-4 text-blue-600" /> {advance ? 'Edit Advance' : 'New Loan / Advance'}
          </h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5 space-y-3">
          {!advance && (
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">Employee</label>
              <SearchSelect
                value={employeeId}
                onChange={(e) => setEmployeeId(e.target.value)}
                className="w-full px-2.5 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400"
              >
                <option value="">Select an employee</option>
                {employees.map((e) => (
                  <option key={e.id} value={e.id}>{personLabel(e)}</option>
                ))}
              </SearchSelect>
            </div>
          )}
          {!advance && (
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">Total Amount</label>
              <input
                type="number"
                value={totalAmount}
                onChange={(e) => setTotalAmount(e.target.value)}
                className="w-full px-2.5 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400"
              />
            </div>
          )}
          <div>
            <label htmlFor="adv-kind" className="block text-[11px] text-slate-500 mb-1">Type</label>
            <select
              id="adv-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value === 'loan' ? 'loan' : 'advance')}
              className="w-full px-2.5 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400 bg-white"
            >
              <option value="advance">Salary Advance</option>
              <option value="loan">Loan</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">Monthly EMI (deducted from payroll each month)</label>
            <input
              type="number"
              value={installment}
              onChange={(e) => setInstallment(e.target.value)}
              className="w-full px-2.5 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">Reason (optional)</label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Eid advance, emergency loan"
              className="w-full px-2.5 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400"
            />
          </div>
          {!advance && (
            <div>
              <label htmlFor="adv-start" className="block text-[11px] text-slate-500 mb-1">Installments start from (optional)</label>
              <input
                id="adv-start"
                type="month"
                value={startMonth}
                onChange={(e) => setStartMonth(e.target.value)}
                className="w-full px-2.5 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400"
              />
              <p className="text-[10px] text-slate-400 mt-1">It waits for Accounts to pay it out (To Pay); nothing is taken from the salary before that.</p>
            </div>
          )}
          {error && <p className="text-xs text-rose-600">{error}</p>}
        </div>
        <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-slate-200">
          <button onClick={onClose} className="px-3 py-1.5 text-xs font-semibold text-slate-500 hover:text-slate-700">
            Cancel
          </button>
          <button
            onClick={submit}
            disabled={submitting}
            className="flex items-center gap-1.5 px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg disabled:opacity-50"
          >
            {submitting ? <Spinner size={14} /> : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
};
