/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat -> Approvals: the account's own pending approvals, decided without
// leaving Chat. It reads the same list as Approve Application
// (GET /api/my-approvals — only requests this account is a current approver
// for) and decides through the same endpoints, so every rule, check and trail
// of the approval system applies exactly as there; this is only another door.
// Leave and timesheet requests can be approved / rejected here; the rest (bill
// claims with an amount to review, asset and ride requests that need picking
// something, exit clearance…) show "Open in Approve Application", because
// they need more than a yes or no. A rejection always needs a reason.
// Shown only with Module Access -> Chat: approvals.
import React, { useCallback, useEffect, useState } from 'react';
import { ClipboardCheck, CheckCircle2, XCircle, ExternalLink } from 'lucide-react';
import { MailPopup as Popup, inputCls, ghostBtn } from '../mail/MailPopup';
import { apiUrl } from '../../lib/api';
import { formatDate } from '../../lib/formatDate';
import { useLiveRefresh } from '../../lib/liveRefresh';

interface Item {
  id: number;
  source_type: string;
  source_id: number;
  source_label: string;
  source_amount: number | null;
  requested_by_name: string | null;
  requested_by_info?: { employee_code: string | null; designation: string | null; department: string | null } | null;
  current_step: number;
  total_steps: number;
  created_at: string;
}

const TYPE_LABEL: Record<string, string> = {
  leave_application: 'Leave', leave_reliever: 'Leave — reliever', leave_direct: 'Leave', attendance_correction: 'Timesheet edit',
  attendance: 'Attendance', claim: 'Claim', bill_claim: 'Bill claim', asset_requisition: 'Asset request', vehicle_requisition: 'Ride request',
  mobile_limit_request: 'Mobile limit', advance_request: 'Advance / loan', exit_clearance: 'Exit clearance', hr_action: 'HR action'
};
// A yes or no is enough for these.
const QUICK = new Set(['leave_application', 'leave_reliever', 'leave_direct', 'attendance_correction', 'attendance']);
const decideUrl = (it: Item) =>
  it.source_type === 'leave_reliever' ? `/api/leave-applications/${it.id}/reliever-decision`
  : it.source_type === 'leave_direct' ? `/api/leave-applications/${it.id}/decision`
  : `/api/my-approvals/${it.id}/act`;

/** How many approvals wait for this account (the badge on Chat's Approvals button). */
export function useApprovalCount(token: string, enabled: boolean): [number, () => void] {
  const [n, setN] = useState(0);
  const load = useCallback(async () => {
    if (!enabled) return;
    try {
      const res = await fetch(apiUrl('/api/my-approvals'), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setN(((await res.json()) as unknown[]).length);
    } catch {
      // offline — the badge keeps its last number
    }
  }, [token, enabled]);
  useEffect(() => void load(), [load]);
  useLiveRefresh(() => void load());
  return [n, load];
}

export const ChatApprovals: React.FC<{ token: string; onClose: () => void; onChanged: () => void }> = ({ token, onClose, onChanged }) => {
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<number | null>(null);
  const [rejecting, setRejecting] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const load = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/api/my-approvals'), { headers: { Authorization: `Bearer ${token}` } });
      setItems(res.ok ? await res.json() : []);
    } catch {
      setItems((p) => p || []);
      setError('Could not load — check your connection.');
    }
  }, [token]);
  useEffect(() => void load(), [load]);
  useLiveRefresh(() => void load());

  const decide = async (it: Item, action: 'approved' | 'rejected') => {
    if (action === 'rejected' && !reason.trim()) return setError('Write why you are rejecting it — the person sees it.');
    setBusy(it.id);
    setError('');
    try {
      const res = await fetch(apiUrl(decideUrl(it)), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action, remarks: action === 'rejected' ? reason.trim() : undefined })
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'Could not save your decision.');
      setItems((p) => (p || []).filter((x) => !(x.id === it.id && x.source_type === it.source_type)));
      setNote(action === 'approved' ? 'Approved.' : 'Rejected.');
      setRejecting(null);
      setReason('');
      onChanged();
    } catch (e: any) {
      setError(e.message || 'Something went wrong.');
    } finally {
      setBusy(null);
    }
  };
  const openFull = () => {
    onClose();
    window.dispatchEvent(new CustomEvent('credence:open-self-service', { detail: 'approveApplications' }));
  };

  return (
    <Popup title="Approvals" icon={<ClipboardCheck className="w-4 h-4" />} size="lg" onClose={onClose}
      footer={<div className="flex justify-between items-center gap-2"><button type="button" className={ghostBtn} onClick={openFull}><ExternalLink className="inline w-3.5 h-3.5 mr-1" /> Open Approve Application</button><button type="button" className={ghostBtn} onClick={onClose}>Close</button></div>}>
      <div className="space-y-2.5 text-left" data-testid="chat-approvals">
        {note && <div className="text-xs text-emerald-700" role="status">{note}</div>}
        {error && <div className="text-xs text-rose-700" role="alert">{error}</div>}
        {items === null && <div className="text-sm text-slate-500">Loading…</div>}
        {items !== null && items.length === 0 && <div className="text-sm text-slate-500 py-6 text-center" data-testid="chat-approvals-empty">Nothing is waiting for you.</div>}
        {items?.map((it) => {
          const who = [it.requested_by_info?.designation, it.requested_by_info?.department].filter(Boolean).join(' · ');
          const quick = QUICK.has(it.source_type);
          return (
            <div key={`${it.source_type}-${it.id}`} className="liquid-glass-inset rounded-[20px] p-3" data-testid="chat-approval-row">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold uppercase text-slate-500">{TYPE_LABEL[it.source_type] || it.source_type.replace(/_/g, ' ')}{it.total_steps > 1 ? ` · step ${it.current_step}/${it.total_steps}` : ''}</div>
                  <div className="text-sm font-semibold text-slate-800 break-words">{it.requested_by_name || 'Someone'}</div>
                  {who && <div className="text-xs text-slate-500">{who}</div>}
                </div>
                <div className="text-[11px] text-slate-400 shrink-0">{formatDate(it.created_at)}</div>
              </div>
              <div className="text-sm text-slate-700 mt-1 break-words">{it.source_label}{it.source_amount != null ? ` · ${Number(it.source_amount).toLocaleString()}` : ''}</div>
              {quick ? (
                rejecting === it.id ? (
                  <div className="mt-2 space-y-2">
                    <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={1000} className={inputCls} placeholder="Why are you rejecting it?" aria-label="Reason for rejecting" data-testid="chat-approval-reason" autoFocus />
                    <div className="flex gap-2">
                      <button type="button" disabled={busy === it.id} onClick={() => void decide(it, 'rejected')} className="px-4 py-1.5 rounded-full bg-rose-600 text-white text-sm font-semibold disabled:opacity-60" data-testid="chat-approval-confirm-reject">Reject</button>
                      <button type="button" className={ghostBtn} onClick={() => { setRejecting(null); setReason(''); }}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-2 flex gap-2">
                    <button type="button" disabled={busy === it.id} onClick={() => void decide(it, 'approved')} className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-emerald-600 text-white text-sm font-semibold disabled:opacity-60" data-testid="chat-approval-approve">
                      <CheckCircle2 className="w-4 h-4" /> Approve
                    </button>
                    <button type="button" disabled={busy === it.id} onClick={() => { setRejecting(it.id); setReason(''); setError(''); }} className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-white/70 border border-rose-200 text-rose-700 text-sm font-semibold disabled:opacity-60" data-testid="chat-approval-reject">
                      <XCircle className="w-4 h-4" /> Reject
                    </button>
                  </div>
                )
              ) : (
                <button type="button" onClick={openFull} className="mt-2 text-xs text-sky-700 underline" data-testid="chat-approval-open-full">Needs a closer look — open in Approve Application</button>
              )}
            </div>
          );
        })}
      </div>
    </Popup>
  );
};
