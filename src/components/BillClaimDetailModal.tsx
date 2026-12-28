/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Paperclip, Download, CalendarRange, MessageSquare, AlertTriangle, Route, Clock, Pencil, RotateCcw, Lock, History } from 'lucide-react';
import { BillClaim } from '../types';
import { apiUrl } from '../lib/api';
import { formatDate } from '../lib/formatDate';
import { BillClaimStatusBadge } from './BillClaimStatusBadge';
import { ClaimBillLines } from './ClaimBillLines';
import { AttachmentViewer } from './AttachmentViewer';
import { claimNo } from '../lib/claimNo';
import { MyApprovalHistory } from './MyApprovalHistory';

interface BillClaimDetailModalProps {
  claim: BillClaim;
  onClose: () => void;
  // Shown while the claim can still be edited (claim.editable).
  onEdit?: () => void;
  // Loads the claim's edit trail (GET /api/bill-claims/:id/history).
  token?: string;
  // users.can_view_approval_history (Superadmin always): every approval
  // layer with its remarks, in place of the one-line "Waiting on" box.
  canSeeApprovalHistory?: boolean;
}

interface ClaimHistoryRow {
  id: number;
  action: 'submitted' | 'edited' | 'resubmitted' | 'returned' | 'rejected';
  actor_name: string | null;
  reason: string | null;
  created_at: string;
  changes: string[];
}

const HISTORY_LABEL: Record<ClaimHistoryRow['action'], string> = {
  submitted: 'Submitted',
  edited: 'Edited',
  resubmitted: 'Resubmitted',
  returned: 'Returned for correction',
  rejected: 'Rejected'
};

// Opened by tapping a row in "My Bill Claims" — shows everything the
// compact history row doesn't have room for: Description, Date Range, a File
// Preview/Download link (if an attachment was uploaded), and Admin Remarks
// whenever the claim has been reviewed (always shown on Rejected, optionally
// present on Approved).
export const BillClaimDetailModal: React.FC<BillClaimDetailModalProps> = ({ claim, onClose, onEdit, token, canSeeApprovalHistory }) => {
  const showApprovalHistory = !!canSeeApprovalHistory && !!token;
  const [history, setHistory] = useState<ClaimHistoryRow[]>([]);
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    fetch(apiUrl(`/api/bill-claims/${claim.id}/history`), { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : []))
      .then((rows) => {
        if (!cancelled && Array.isArray(rows)) setHistory(rows);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [token, claim.id]);
  const isImage = (claim.file_mimetype || '').startsWith('image/');
  const fileUrl = apiUrl(`/api/bill-claims/${claim.id}/file`);
  const [viewingFile, setViewingFile] = useState(false);

  // Rendered via a portal straight onto document.body instead of in place —
  // this row is opened from BillClaimCard, which sits inside
  // UserPanel's dashboard tree, which has an `overflow-hidden` ancestor. On
  // a number of Android WebViews a `position: fixed` element nested inside
  // `overflow: hidden` doesn't truly pin to the full device screen — it gets
  // clipped to that ancestor's box instead, which is what was pushing this
  // modal under BottomNav. Escaping to document.body via a portal sidesteps
  // that ancestor entirely (same fix as NewBillClaimModal/
  // AttendanceMapConfirm/CheckInOutMap).
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 backdrop-blur-sm p-0 sm:p-4">
      {/* Bottom padding = the phone's own navigation bar (Android buttons /
          iPhone home bar), so the last line or the Edit button is never
          drawn under it. On the footer when there is one (it sticks to the
          bottom), on the sheet otherwise. */}
      <div
        className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl shadow-xl max-h-[92vh] overflow-y-auto"
        style={claim.editable && onEdit ? undefined : { paddingBottom: 'var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px))' }}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 sticky top-0 bg-white z-10">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              <span className="tabular-nums">{claimNo(claim.id, (claim as any).ref_no)}</span> · {claim.category} Claim
            </h3>
            <p className="text-xs text-slate-400">Submitted {formatDate(claim.created_at)}</p>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-400">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-xl font-bold text-slate-900">
              ৳{Number(claim.amount).toLocaleString('en-BD', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
            <BillClaimStatusBadge status={claim.status} disbursed={claim.is_disbursed} />
          </div>

          {claim.edit_mode === 'returned' && (
            <div className="flex items-start gap-2 text-xs px-3 py-2.5 rounded-xl bg-amber-50 text-amber-800 border border-amber-200">
              <RotateCcw className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">Returned to you for correction</div>
                {claim.return_reason && <p className="mt-0.5">{claim.return_reason}</p>}
                <p className="mt-0.5 text-amber-700">Edit it and submit it again — it starts again from the first approver.</p>
              </div>
            </div>
          )}
          {claim.edit_mode === 'reclaim' && (
            <div className="flex items-start gap-2 text-xs px-3 py-2.5 rounded-xl bg-amber-50 text-amber-800 border border-amber-200">
              <RotateCcw className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">Rejected — but you may correct it and submit it again</div>
                {claim.admin_remarks && <p className="mt-0.5">{claim.admin_remarks}</p>}
              </div>
            </div>
          )}
          {!claim.editable && claim.lock_reason && claim.status === 'pending' && (
            <div className="flex items-start gap-2 text-[11px] px-3 py-2 rounded-xl bg-slate-50 text-slate-500">
              <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{claim.lock_reason}</span>
            </div>
          )}

          {showApprovalHistory && token && <MyApprovalHistory token={token} type="bill_claim" id={claim.id} />}
          {!showApprovalHistory && claim.status === 'pending' && claim.edit_mode !== 'returned' && claim.approval?.no_approver && (
            <div className="flex items-start gap-2 text-xs px-3 py-2.5 rounded-xl bg-amber-50 text-amber-700">
              <Clock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">No approver set yet</div>
                <p className="mt-0.5">No Supervisor or Approval Template is set for you. HR has been told — it moves on by itself once one is set.</p>
              </div>
            </div>
          )}
          {!showApprovalHistory && claim.status === 'pending' && claim.edit_mode !== 'returned' && claim.approval?.current_approver_name && (
            <div className="flex items-start gap-2 text-xs px-3 py-2.5 rounded-xl bg-amber-50 text-amber-700">
              <Clock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">
                  Waiting on {claim.approval.current_approver_name}
                </div>
                {claim.approval.total_steps > 1 && (
                  <p className="mt-0.5">
                    Layer {claim.approval.current_step} of {claim.approval.total_steps}
                  </p>
                )}
              </div>
            </div>
          )}

          <div className="flex items-start gap-2 text-sm text-slate-600">
            <CalendarRange className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
            <div>
              <div className="text-[11px] font-semibold text-slate-400">Claim Date</div>
              <div>{formatDate(claim.claim_date)}</div>
              {String(claim.from_date) !== String(claim.to_date) && (
                <div className="text-xs text-slate-500 mt-1">
                  Covers {formatDate(claim.from_date)} → {formatDate(claim.to_date)}
                </div>
              )}
            </div>
          </div>

          <ClaimBillLines items={claim.items} token={token} fileSrc={(f) => `/api/bill-claims/${claim.id}/item-files/${f}`} />

          {claim.claim_refs && claim.claim_refs.length > 0 && (
            <div>
              <div className="text-[11px] font-semibold text-slate-400 mb-1.5">
                Referenced Check In/Out ({claim.claim_refs.length})
              </div>
              <div className="space-y-1.5">
                {claim.claim_refs.map((r) => (
                  <div key={r.claim_id} className="flex items-start justify-between gap-3 text-xs px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg">
                    <div className="flex items-start gap-1.5 min-w-0">
                      <Route className="w-3.5 h-3.5 text-slate-400 mt-0.5 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-slate-700 font-medium truncate">{r.purpose}</div>
                        <div className="text-[11px] text-slate-500">
                          {formatDate(r.check_in_at)}
                          {r.check_out_at
                            ? ` \u00b7 ${new Date(r.check_in_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} \u2192 ${new Date(
                                r.check_out_at
                              ).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                            : ''}
                          {r.distance_km != null ? ` \u00b7 ${r.distance_km} km` : ''}
                        </div>
                      </div>
                    </div>
                    <span className="shrink-0 font-semibold text-slate-900">
                      ৳{Number(r.amount).toLocaleString('en-BD', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {claim.description && (
            <div>
              <div className="text-[11px] font-semibold text-slate-400 mb-1">Description</div>
              <p className="text-sm text-slate-700 whitespace-pre-wrap">{claim.description}</p>
            </div>
          )}

          {claim.has_file && (
            <div>
              <div className="text-[11px] font-semibold text-slate-400 mb-1.5">Attachment</div>
              {/* Opens in the app's own viewer (a new tab does nothing in the app). */}
              {isImage ? (
                <button type="button" onClick={() => setViewingFile(true)} className="block w-full" aria-label={`View ${claim.file_name || 'attachment'}`}>
                  <img
                    src={fileUrl}
                    alt={claim.file_name || 'Attachment'}
                    className="w-full max-h-56 object-contain rounded-xl border border-slate-200 bg-slate-50"
                  />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setViewingFile(true)}
                  className="w-full flex items-center gap-2 text-sm px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl hover:bg-slate-100 transition-colors text-left"
                >
                  <Paperclip className="w-4 h-4 text-slate-400 shrink-0" />
                  <span className="truncate text-slate-700">{claim.file_name || 'View attachment'}</span>
                  <Download className="w-3.5 h-3.5 text-blue-600 ml-auto shrink-0" />
                </button>
              )}
              {viewingFile && (
                <AttachmentViewer token={token || localStorage.getItem('mpr_token') || ''} src={`/api/bill-claims/${claim.id}/file`} name={claim.file_name || 'Attachment'} onClose={() => setViewingFile(false)} />
              )}
            </div>
          )}

          {claim.status === 'rejected' && claim.admin_remarks && claim.edit_mode !== 'reclaim' && (
            <div className="flex items-start gap-2 text-xs px-3 py-2.5 rounded-xl bg-rose-50 text-rose-700">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">Admin Remarks</div>
                <p className="mt-0.5">{claim.admin_remarks}</p>
              </div>
            </div>
          )}

          {claim.status === 'approved' && claim.admin_remarks && (
            <div className="flex items-start gap-2 text-xs px-3 py-2.5 rounded-xl bg-emerald-50 text-emerald-700">
              <MessageSquare className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">Admin Remarks</div>
                <p className="mt-0.5">{claim.admin_remarks}</p>
              </div>
            </div>
          )}

          {claim.status === 'approved' &&
            (claim.is_disbursed ? (
              <div className="rounded-xl bg-emerald-50 text-emerald-800 px-3 py-2.5" data-testid="claim-paid">
                <div className="flex items-center justify-between gap-3 text-sm font-semibold">
                  <span>Paid on {formatDate(claim.disbursed_at)}</span>
                  <span className="tabular-nums">৳{Number(claim.disbursed_amount ?? claim.amount).toLocaleString('en-BD', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                </div>
                <div className="text-xs text-emerald-700 mt-0.5">
                  {[claim.voucher_no ? `Voucher ${claim.voucher_no}` : '', claim.bill_id ? `Bill CB-${claim.bill_id}` : ''].filter(Boolean).join(' · ')}
                </div>
              </div>
            ) : (
              <div className="rounded-xl bg-amber-50 text-amber-800 px-3 py-2.5">
                <div className="text-sm font-semibold">Payment pending</div>
                <div className="text-xs text-amber-700 mt-0.5">Approved. Accounts will pay it{claim.bill_id ? ` with Bill CB-${claim.bill_id}` : ''}.</div>
              </div>
            ))}

          {history.length > 1 && (
            <div>
              <div className="text-[11px] font-semibold text-slate-400 mb-1.5 flex items-center gap-1">
                <History className="w-3.5 h-3.5" /> History
              </div>
              <ol className="space-y-1.5">
                {history.map((h) => (
                  <li key={h.id} className="text-xs text-slate-600">
                    <span className="font-semibold text-slate-800">{HISTORY_LABEL[h.action] || h.action}</span>
                    {h.actor_name ? ` by ${h.actor_name}` : ''} · {formatDate(h.created_at)}
                    {h.reason && <span className="block text-slate-500">“{h.reason}”</span>}
                    {h.changes.length > 0 && (
                      <ul className="mt-0.5 list-disc pl-4 text-[11px] text-slate-500">
                        {h.changes.map((c) => (
                          <li key={c}>{c}</li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
        {claim.editable && onEdit && (
          <div className="sticky bottom-0 bg-white border-t border-slate-100 px-5 pt-3" style={{ paddingBottom: 'calc(var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) + 0.75rem)' }}>
            <button
              type="button"
              onClick={onEdit}
              className="w-full inline-flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold"
            >
              <Pencil className="w-4 h-4" /> {claim.edit_mode === 'pending' ? 'Edit claim' : 'Correct & resubmit'}
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
};