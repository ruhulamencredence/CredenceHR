import { activePeople } from '../lib/activePeople';
import React, { useEffect, useState } from 'react';
import { LogOut, Plus, X, CheckCircle2, AlertTriangle, ChevronDown, ChevronUp, Save, Ban, ShieldCheck, FileDown } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { Spinner } from './Spinner';
import { confirmDialog } from '../lib/confirmDialog';
import { ExitDuesCard, DuesBlockedModal, type ExitDue } from './ExitDuesCard';
import { ExitPendingList } from './ExitPendingList';
import { ExitReport } from './ExitReport';
import { ClearanceDepartments } from './ClearanceDepartments';
import { saveClearanceCertificatePdf, saveSettlementSheetPdf, clearanceCertificatePdfBytes, settlementSheetPdfBytes, type ExitDocuments } from '../lib/exitDocuments';
import { SendForSigningButton, useSignSources } from './SendForSigningButton';
import { LoadingBlock } from './LoadingBlock';
import { EmailReportButton, useCanEmailReports } from '../lib/reportEmail';

import { SearchSelect } from './Combobox';
import { personLabel } from '../lib/personLabel';
interface ExitOffboardingPanelProps {
  token: string;
}

interface ClearanceItem {
  id: number;
  department: string;
  item_label: string;
  is_cleared: boolean;
  remarks: string | null;
  approver_user_id: number | null;
  approver_name: string | null;
}

interface Settlement {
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
}

interface ExitRequest {
  id: number;
  user_id: number;
  user_name: string | null;
  user_email: string | null;
  exit_type: 'resignation' | 'termination';
  reason: string | null;
  notice_date: string | null;
  last_working_day: string | null;
  status: 'pending' | 'clearance' | 'settled' | 'cancelled';
  requested_by_name: string | null;
  created_at: string;
  clearance_items: ClearanceItem[];
  settlement: Settlement | null;
}

const STATUS_STYLE: Record<string, string> = {
  pending: 'bg-amber-50 text-amber-700 border-amber-200',
  clearance: 'bg-blue-50 text-blue-700 border-blue-200',
  settled: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  cancelled: 'bg-slate-100 text-slate-500 border-slate-200'
};

// Admin Panel -> HR Advanced -> "Exit / Offboarding" — one place to raise a
// resignation/termination, walk it through a department clearance checklist
// (IT/Finance/Admin/HR, auto-seeded per request), and prepare + settle the
// Full & Final Settlement. Management-only view for now (reachable only once
// the 'exit_offboarding' module is granted, same gate as every other Admin
// Panel tab) — an employee-facing "submit my own resignation" self-service
// page can be layered on later against the same POST /api/exit-requests,
// which already allows a plain account to submit for themselves.
export const ExitOffboardingPanel: React.FC<ExitOffboardingPanelProps> = ({ token }) => {
  const [requests, setRequests] = useState<ExitRequest[]>([]);
  const [users, setUsers] = useState<{ id: number; name: string; role: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const [showNew, setShowNew] = useState(false);
  const [newUserId, setNewUserId] = useState('');
  const [newExitType, setNewExitType] = useState<'resignation' | 'termination'>('resignation');
  const [newReason, setNewReason] = useState('');
  const [newNoticeDate, setNewNoticeDate] = useState('');
  const [newLastDay, setNewLastDay] = useState('');
  const [creating, setCreating] = useState(false);

  const [settlementDrafts, setSettlementDrafts] = useState<Record<number, Record<string, string>>>({});
  // Dues from other modules (layer "exit_dues"): whether to show the card,
  // a counter to reload it, and the popup when Paid / Settled is refused.
  const [canSeeDues, setCanSeeDues] = useState(false);
  // "Not given" on the SIM in that card (layer "exit_sim_return").
  const [canReturnSim, setCanReturnSim] = useState(false);
  // "Receive" on an asset there (layer "exit_asset_return").
  const [canReceiveAsset, setCanReceiveAsset] = useState(false);
  // Clearance Certificate / Settlement Sheet PDFs (layer "exit_pdf").
  const [canPdf, setCanPdf] = useState(false);
  const [pdfBusy, setPdfBusy] = useState<string | null>(null);
  const canEmailReports = useCanEmailReports();
  // E-Signature: send either PDF for signing (Document Vault access only).
  const signing = useSignSources(token, ['exit_clearance', 'exit_settlement']);
  const exitPdfBytes = async (exitId: number, which: 'clearance' | 'settlement') => {
    const res = await fetch(apiUrl(`/api/exit-requests/${exitId}/documents`), { headers: authHeaders });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not load the document');
    return which === 'clearance' ? clearanceCertificatePdfBytes(data as ExitDocuments) : settlementSheetPdfBytes(data as ExitDocuments);
  };
  const downloadPdf = async (exitId: number, which: 'clearance' | 'settlement', mode: 'save' | 'email' = 'save') => {
    setError('');
    setPdfBusy(`${exitId}:${which}`);
    try {
      const res = await fetch(apiUrl(`/api/exit-requests/${exitId}/documents`), { headers: authHeaders });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load the document');
      await (which === 'clearance' ? saveClearanceCertificatePdf(data as ExitDocuments, mode) : saveSettlementSheetPdf(data as ExitDocuments, mode));
    } catch (err: any) {
      setError(err.message || 'Could not make the PDF');
    } finally {
      setPdfBusy(null);
    }
  };
  const [duesRefresh, setDuesRefresh] = useState(0);
  // Reloads the Pending list after anything here changes.
  const [pendingRefresh, setPendingRefresh] = useState(0);
  const openFromPending = (exitId: number) => {
    setExpandedId(exitId);
    openSettlement(exitId);
    setTimeout(() => document.getElementById(`exit-request-${exitId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };
  const [duesBlocked, setDuesBlocked] = useState<{ message: string; items: ExitDue[] } | null>(null);
  // Exit Report (layer "exit_report"): every exit in a period, settled or not. A dashboard opens it straight on a
  // month through localStorage "exit_report_month" (Management / Admin Dashboard, kept a minute).
  const [canReport, setCanReport] = useState(false);
  const [reportMonth] = useState<string | null>(() => {
    try {
      // Set by a dashboard just before it opens this page (a new tab shares localStorage, not sessionStorage).
      const raw = localStorage.getItem('exit_report_month');
      if (!raw) return null;
      localStorage.removeItem('exit_report_month');
      const v = JSON.parse(raw);
      return v && /^\d{4}-\d{2}$/.test(v.m) && Date.now() - Number(v.t) < 60000 ? v.m : null;
    } catch {
      return null;
    }
  });
  const [panelView, setPanelView] = useState<'exits' | 'report'>(reportMonth !== null ? 'report' : 'exits');
  useEffect(() => {
    fetch(apiUrl('/api/exit-dues/access'), { headers: authHeaders })
      .then((r) => (r.ok ? r.json() : null))
      .then((a) => {
        setCanSeeDues(!!a?.exit_dues);
        setCanReturnSim(!!a?.exit_sim_return);
        setCanReceiveAsset(!!a?.exit_asset_return);
        setCanPdf(!!a?.exit_pdf);
        setCanSetupClearance(!!a?.exit_clearance_setup);
        setCanReport(!!a?.exit_report);
      })
      .catch(() => {
        setCanSeeDues(false);
        setCanPdf(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [savingSettlementId, setSavingSettlementId] = useState<number | null>(null);

  // Clearance Departments (ClearanceDepartments.tsx): the departments new
  // exits are cleared by and their approvers; changing the list itself needs
  // the exit_clearance_setup layer.
  const [showApprovers, setShowApprovers] = useState(false);
  const [canSetupClearance, setCanSetupClearance] = useState(false);

  const authHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  const fetchAll = async () => {
    setLoading(true);
    setError('');
    try {
      const [reqRes, usersRes] = await Promise.all([
        fetch(apiUrl('/api/exit-requests'), { headers: authHeaders }),
        fetch(apiUrl('/api/users'), { headers: authHeaders })
      ]);
      const reqData = await reqRes.json();
      if (!reqRes.ok) throw new Error(reqData.error || 'Failed to load exit requests');
      setRequests(Array.isArray(reqData) ? reqData : []);
      const usersData = await usersRes.json();
      if (usersRes.ok) setUsers(Array.isArray(usersData) ? usersData.filter((u: any) => u.role !== 'superadmin' || !!u.employee_code) : []);
    } catch (err: any) {
      setError(err.message || 'Failed to load exit requests');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const createRequest = async () => {
    if (!newUserId) {
      setError('Select an employee.');
      return;
    }
    setCreating(true);
    setError('');
    try {
      const res = await fetch(apiUrl('/api/exit-requests'), {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          user_id: Number(newUserId),
          exit_type: newExitType,
          reason: newReason,
          notice_date: newNoticeDate || null,
          last_working_day: newLastDay || null
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create exit request');
      setRequests((prev) => [data, ...prev]);
      setPendingRefresh((n) => n + 1);
      setShowNew(false);
      setNewUserId('');
      setNewReason('');
      setNewNoticeDate('');
      setNewLastDay('');
    } catch (err: any) {
      setError(err.message || 'Failed to create exit request');
    } finally {
      setCreating(false);
    }
  };

  const changeStatus = async (id: number, status: string) => {
    setError('');
    try {
      const res = await fetch(apiUrl(`/api/exit-requests/${id}/status`), {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ status })
      });
      const data = await res.json();
      if (res.status === 409 && data.blocking) {
        setDuesBlocked({ message: data.error, items: data.blocking });
        return;
      }
      if (!res.ok) throw new Error(data.error || 'Failed to update status');
      setRequests((prev) => prev.map((r) => (r.id === id ? data : r)));
      setPendingRefresh((n) => n + 1);
    } catch (err: any) {
      setError(err.message || 'Failed to update status');
    }
  };

  const toggleClearance = async (exitId: number, item: ClearanceItem) => {
    setError('');
    try {
      const res = await fetch(apiUrl(`/api/exit-clearance-items/${item.id}`), {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ is_cleared: !item.is_cleared })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update clearance item');
      setRequests((prev) =>
        prev.map((r) =>
          r.id === exitId ? { ...r, clearance_items: r.clearance_items.map((ci) => (ci.id === item.id ? data : ci)) } : r
        )
      );
      setPendingRefresh((n) => n + 1);
    } catch (err: any) {
      setError(err.message || 'Failed to update clearance item');
    }
  };

  const openSettlement = async (exitId: number, force = false) => {
    if (settlementDrafts[exitId] && !force) return;
    try {
      const res = await fetch(apiUrl(`/api/exit-requests/${exitId}/settlement`), { headers: authHeaders });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load settlement');
      setRequests((prev) => prev.map((r) => (r.id === exitId ? { ...r, settlement: data } : r)));
      setSettlementDrafts((prev) => ({
        ...prev,
        [exitId]: {
          unused_leave_days: String(data.unused_leave_days),
          unused_leave_encashment: String(data.unused_leave_encashment),
          gratuity_amount: String(data.gratuity_amount),
          outstanding_dues: String(data.outstanding_dues),
          other_additions: String(data.other_additions),
          other_deductions: String(data.other_deductions),
          notes: data.notes || ''
        }
      }));
    } catch (err: any) {
      setError(err.message || 'Failed to load settlement');
    }
  };

  const saveSettlement = async (exitId: number, markStatus?: 'approved' | 'paid') => {
    const draft = settlementDrafts[exitId];
    if (!draft) return;
    if (
      markStatus === 'paid' &&
      !(await confirmDialog('Mark the Full & Final paid and settle this exit? The settlement is then final and the login is blocked.', {
        title: 'Mark Paid & Settle',
        confirmLabel: 'Mark Paid & Settle',
        tone: 'default'
      }))
    )
      return;
    setSavingSettlementId(exitId);
    setError('');
    try {
      const res = await fetch(apiUrl(`/api/exit-requests/${exitId}/settlement`), {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          unused_leave_days: Number(draft.unused_leave_days) || 0,
          unused_leave_encashment: Number(draft.unused_leave_encashment) || 0,
          gratuity_amount: Number(draft.gratuity_amount) || 0,
          outstanding_dues: Number(draft.outstanding_dues) || 0,
          other_additions: Number(draft.other_additions) || 0,
          other_deductions: Number(draft.other_deductions) || 0,
          notes: draft.notes,
          status: markStatus || 'draft'
        })
      });
      const data = await res.json();
      if (res.status === 409 && data.blocking) {
        setDuesBlocked({ message: data.error, items: data.blocking });
        setDuesRefresh((n) => n + 1);
        return;
      }
      if (!res.ok) throw new Error(data.error || 'Failed to save settlement');
      setRequests((prev) => prev.map((r) => (r.id === exitId ? { ...r, settlement: data, status: markStatus === 'paid' ? 'settled' : r.status } : r)));
      setPendingRefresh((n) => n + 1);
    } catch (err: any) {
      setError(err.message || 'Failed to save settlement');
    } finally {
      setSavingSettlementId(null);
    }
  };

  // Why Paid & Settle can't be pressed yet (the server checks the same, plus
  // the assets / SIMs / loans still open in other modules).
  const settleHold = (r: ExitRequest): string | null => {
    if (r.status === 'cancelled') return 'This exit is cancelled.';
    if (r.status === 'pending') return 'Start Clearance first — the exit hasn’t been accepted yet.';
    const open = r.clearance_items.filter((c) => !c.is_cleared);
    if (open.length) return `Clearance not done: ${open.map((c) => c.department).join(', ')}.`;
    return null;
  };

  const netPayablePreview = (exitId: number) => {
    const d = settlementDrafts[exitId];
    if (!d) return 0;
    return (
      (Number(d.unused_leave_encashment) || 0) +
      (Number(d.gratuity_amount) || 0) +
      (Number(d.other_additions) || 0) -
      (Number(d.outstanding_dues) || 0) -
      (Number(d.other_deductions) || 0)
    );
  };

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
      <div className="p-6 border-b border-slate-200 flex items-start justify-between gap-4 flex-wrap">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-full bg-blue-50 flex items-center justify-center shrink-0">
            <LogOut className="w-5 h-5 text-blue-600" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-slate-800">Exit / Offboarding</h1>
            <p className="text-xs text-slate-500 mt-0.5 max-w-md">
              Raise a resignation or termination, track department clearance, and settle the Full &amp; Final payout.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowApprovers((v) => !v)}
            className="flex items-center gap-1.5 px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl transition-colors"
          >
            <ShieldCheck className="w-3.5 h-3.5" /> Clearance Departments
          </button>
          <button
            type="button"
            onClick={() => setShowNew((v) => !v)}
            className="flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl transition-colors"
          >
            <Plus className="w-3.5 h-3.5" /> New Exit Request
          </button>
        </div>
      </div>

      {showApprovers && <ClearanceDepartments token={token} users={users} canSetup={canSetupClearance} />}

      {canReport && (
        <div className="px-6 pt-3 flex gap-1" role="tablist">
          {(
            [
              ['exits', 'Exits'],
              ['report', 'Exit Report']
            ] as const
          ).map(([k, l]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={panelView === k}
              onClick={() => setPanelView(k)}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-full border ${panelView === k ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}
            >
              {l}
            </button>
          ))}
        </div>
      )}
      {canReport && panelView === 'report' ? (
        <ExitReport
          token={token}
          initialMonth={reportMonth}
          onOpen={(id) => {
            setPanelView('exits');
            setTimeout(() => openFromPending(id), 50);
          }}
        />
      ) : (
      <>
      {showNew && (
        <div className="px-6 py-5 border-b border-slate-200 bg-slate-50/60">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-[10px] font-semibold text-slate-500 mb-1">Employee</label>
              <SearchSelect
                value={newUserId}
                onChange={(e) => setNewUserId(e.target.value)}
                className="w-52 px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">Select…</option>
                {activePeople(users, newUserId).map((u) => (
                  <option key={u.id} value={u.id}>{personLabel(u)}</option>
                ))}
              </SearchSelect>
            </div>
            <div>
              <label className="block text-[10px] font-semibold text-slate-500 mb-1">Type</label>
              <select
                value={newExitType}
                onChange={(e) => setNewExitType(e.target.value as 'resignation' | 'termination')}
                className="w-36 px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="resignation">Resignation</option>
                <option value="termination">Termination</option>
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-semibold text-slate-500 mb-1">Notice Date</label>
              <input
                type="date"
                value={newNoticeDate}
                onChange={(e) => setNewNoticeDate(e.target.value)}
                className="px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              <label className="block text-[10px] font-semibold text-slate-500 mb-1">Last Working Day</label>
              <input
                type="date"
                value={newLastDay}
                onChange={(e) => setNewLastDay(e.target.value)}
                className="px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div className="flex-1 min-w-[200px]">
              <label className="block text-[10px] font-semibold text-slate-500 mb-1">Reason</label>
              <input
                type="text"
                value={newReason}
                onChange={(e) => setNewReason(e.target.value)}
                placeholder="Optional"
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <button
              type="button"
              onClick={createRequest}
              disabled={creating}
              className="flex items-center gap-1.5 px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white text-xs font-semibold rounded-xl transition-colors disabled:opacity-50"
            >
              {creating && <Spinner size={12} />}
              {creating ? 'Creating…' : 'Create'}
            </button>
            <button type="button" onClick={() => setShowNew(false)} className="px-2.5 py-2 text-slate-400 hover:text-slate-600">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      <ExitPendingList token={token} refreshKey={pendingRefresh} onOpen={openFromPending} />

      {error && (
        <div className="mx-6 mt-4 px-4 py-2.5 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> {error}
        </div>
      )}

      {loading ? (
        <LoadingBlock />
      ) : (
        <div className="p-4 space-y-2.5">
          {requests.map((r) => {
            const expanded = expandedId === r.id;
            const draft = settlementDrafts[r.id];
            return (
              <div key={r.id} id={`exit-request-${r.id}`} className="rounded-xl border border-slate-200 overflow-hidden scroll-mt-4">
                <button
                  type="button"
                  onClick={() => {
                    setExpandedId(expanded ? null : r.id);
                    if (!expanded) openSettlement(r.id);
                  }}
                  className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50 transition-colors"
                >
                  <div>
                    <p className="text-sm font-semibold text-slate-800">
                      {r.user_name || `User #${r.user_id}`}{' '}
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 ml-1">
                        {r.exit_type}
                      </span>
                    </p>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Last working day: {r.last_working_day || '—'} · Requested by {r.requested_by_name || '—'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`text-[11px] font-semibold px-2.5 py-1 rounded-full border ${STATUS_STYLE[r.status]}`}>{r.status}</span>
                    {expanded ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
                  </div>
                </button>

                {expanded && (
                  <div className="px-4 pb-4 border-t border-slate-100 pt-4 space-y-4">
                    {r.reason && <p className="text-xs text-slate-600">Reason: {r.reason}</p>}

                    <div className="flex flex-wrap gap-2">
                      {r.status !== 'clearance' && r.status !== 'settled' && (
                        <button
                          type="button"
                          onClick={() => changeStatus(r.id, 'clearance')}
                          className="text-[11px] font-semibold px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors"
                        >
                          Start Clearance
                        </button>
                      )}
                      {r.status !== 'cancelled' && r.status !== 'settled' && (
                        <button
                          type="button"
                          onClick={() => changeStatus(r.id, 'cancelled')}
                          className="flex items-center gap-1 text-[11px] font-semibold px-3 py-1.5 rounded-lg text-rose-600 border border-rose-200 hover:bg-rose-50 transition-colors"
                        >
                          <Ban className="w-3 h-3" /> Cancel
                        </button>
                      )}
                      {canPdf &&
                        (['clearance', 'settlement'] as const).map((w) => (
                          <React.Fragment key={w}>
                            <button
                              type="button"
                              disabled={pdfBusy === `${r.id}:${w}`}
                              onClick={() => downloadPdf(r.id, w)}
                              className="flex items-center gap-1 text-[11px] font-semibold px-3 py-1.5 rounded-lg text-slate-700 border border-slate-200 hover:bg-slate-50 transition-colors disabled:opacity-50"
                            >
                              <FileDown className="w-3 h-3" /> {w === 'clearance' ? 'Clearance Certificate (PDF)' : 'Settlement Sheet (PDF)'}
                            </button>
                            {canEmailReports && (
                              <EmailReportButton
                                onClick={() => downloadPdf(r.id, w, 'email')}
                                disabled={pdfBusy === `${r.id}:${w}`}
                                title={w === 'clearance' ? 'Email the Clearance Certificate as a PDF' : 'Email the Settlement Sheet as a PDF'}
                                className="flex items-center gap-1 text-[11px] font-semibold px-3 py-1.5 rounded-lg text-slate-700 border border-slate-200 hover:bg-slate-50 transition-colors disabled:opacity-50"
                              />
                            )}
                            {signing.enabled && r.status !== 'cancelled' && (
                              <SendForSigningButton
                                token={token}
                                sourceType={w === 'clearance' ? 'exit_clearance' : 'exit_settlement'}
                                sourceId={r.id}
                                state={signing.stateOf(w === 'clearance' ? 'exit_clearance' : 'exit_settlement', r.id)}
                                ownerName={r.user_name}
                                docType={w === 'clearance' ? 'Clearance Certificate' : 'Full & Final Settlement'}
                                makePdf={() => exitPdfBytes(r.id, w)}
                                onChanged={() => void signing.reload()}
                                onError={setError}
                              />
                            )}
                          </React.Fragment>
                        ))}
                    </div>

                    <div>
                      <p className="text-xs font-bold text-slate-700 mb-2">Clearance Checklist</p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {r.clearance_items.map((item) => (
                          <label
                            key={item.id}
                            className={`flex items-start gap-2 text-xs px-3 py-2.5 rounded-xl border cursor-pointer transition-colors ${
                              item.is_cleared ? 'bg-emerald-50/60 border-emerald-200' : 'bg-white border-slate-200'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={item.is_cleared}
                              onChange={() => toggleClearance(r.id, item)}
                              className="mt-0.5 w-3.5 h-3.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                            />
                            <span>
                              <span className="font-semibold text-slate-700">{item.department}</span>
                              <br />
                              <span className="text-slate-500">{item.item_label}</span>
                              <br />
                              <span className="text-slate-400">
                                {item.approver_name ? `Assigned to ${item.approver_name}` : 'Unassigned — see Clearance Departments above'}
                              </span>
                            </span>
                          </label>
                        ))}
                      </div>
                    </div>

                    {canSeeDues && (
                      <ExitDuesCard
                        token={token}
                        exitId={r.id}
                        settlementPaid={r.settlement?.status === 'paid'}
                        refreshKey={duesRefresh}
                        onAdded={() => {
                          openSettlement(r.id, true);
                          setPendingRefresh((n) => n + 1);
                        }}
                        canReturnSim={canReturnSim}
                        canReceiveAsset={canReceiveAsset}
                        personName={r.user_name}
                        onReturned={() => setPendingRefresh((n) => n + 1)}
                      />
                    )}

                    <div>
                      <p className="text-xs font-bold text-slate-700 mb-2">Full &amp; Final Settlement</p>
                      {!draft ? (
                        <Spinner size={16} />
                      ) : (
                        <div className="rounded-xl border border-slate-200 p-3.5 space-y-3">
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                            {[
                              ['unused_leave_days', 'Unused Leave (days)'],
                              ['unused_leave_encashment', 'Leave Encashment'],
                              ['gratuity_amount', 'Gratuity'],
                              ['outstanding_dues', 'Outstanding Dues (−)'],
                              ['other_additions', 'Other Additions'],
                              ['other_deductions', 'Other Deductions (−)']
                            ].map(([key, label]) => (
                              <div key={key}>
                                <label className="block text-[10px] font-semibold text-slate-500 mb-1">{label}</label>
                                <input
                                  type="number"
                                  value={draft[key] ?? ''}
                                  onChange={(e) =>
                                    setSettlementDrafts((prev) => ({ ...prev, [r.id]: { ...prev[r.id], [key]: e.target.value } }))
                                  }
                                  className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                                />
                              </div>
                            ))}
                          </div>
                          <div>
                            <label className="block text-[10px] font-semibold text-slate-500 mb-1">Notes</label>
                            <input
                              type="text"
                              value={draft.notes ?? ''}
                              onChange={(e) => setSettlementDrafts((prev) => ({ ...prev, [r.id]: { ...prev[r.id], notes: e.target.value } }))}
                              className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                            />
                          </div>
                          <div className="flex items-center justify-between flex-wrap gap-2 pt-1">
                            {settleHold(r) && (
                              <p className="w-full text-[11px] text-amber-700 flex items-center gap-1">
                                <AlertTriangle className="w-3 h-3 shrink-0" /> {settleHold(r)}
                              </p>
                            )}
                            <p className="text-sm font-bold text-slate-800">
                              Net Payable: <span className="text-emerald-700">{netPayablePreview(r.id).toFixed(2)}</span>
                            </p>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => saveSettlement(r.id)}
                                disabled={savingSettlementId === r.id}
                                className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-800 text-white disabled:opacity-50 transition-colors"
                              >
                                {savingSettlementId === r.id ? <Spinner size={12} className="text-white" /> : <Save className="w-3 h-3" />}
                                Save Draft
                              </button>
                              <button
                                type="button"
                                onClick={() => saveSettlement(r.id, 'paid')}
                                disabled={savingSettlementId === r.id || !!settleHold(r)}
                                title={settleHold(r) || undefined}
                                className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 transition-colors"
                              >
                                <CheckCircle2 className="w-3 h-3" /> Mark Paid &amp; Settle
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {requests.length === 0 && <p className="px-2 py-10 text-center text-xs text-slate-400">No exit requests yet.</p>}
        </div>
      )}
      {duesBlocked && <DuesBlockedModal message={duesBlocked.message} items={duesBlocked.items} onClose={() => setDuesBlocked(null)} />}
      </>
      )}
    </div>
  );
};
