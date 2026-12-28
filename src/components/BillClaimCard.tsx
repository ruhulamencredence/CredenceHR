/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useLiveRefresh } from '../lib/liveRefresh';
import React, { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Wallet, Plus, ChevronRight, Inbox, Paperclip } from 'lucide-react';
import { BillClaim } from '../types';
import { apiUrl } from '../lib/api';
import { formatDate } from '../lib/formatDate';
import { BillClaimStatusBadge } from './BillClaimStatusBadge';
import { SelfCard, toneOfStatus } from './SelfCard';
import { NewBillClaimModal, BILL_CLAIM_DRAFT, type BillClaimDraft } from './NewBillClaimModal';
import { readDraft } from '../lib/formDraft';
import { BillClaimDetailModal } from './BillClaimDetailModal';
import { Spinner } from './Spinner';
import { ModulePath } from './ModulePath';
import { BillClaimRulesSheet, type RulesReading } from './BillClaimRulesSheet';
import { Info, Lock } from 'lucide-react';
import { claimNo } from '../lib/claimNo';

interface BillClaimCardProps {
  token: string;
  // Present only on mobile, where this card is one of the tile-menu sections
  // (alongside Budget/Jobs/Entries/Attendance/My Claims) — same "Back to Menu"
  // pattern those cards already use. Omit on desktop, where it's always visible.
  onBack?: () => void;
  // users.can_view_approval_history — every approval layer with its remarks in the claim popup.
  canSeeApprovalHistory?: boolean;
}

type ClaimTab = 'pending' | 'approved' | 'disbursed' | 'rejected';

// One line under a claim in the list when it's back with the employee.
const ClaimEditNote: React.FC<{ claim: BillClaim }> = ({ claim }) =>
  claim.edit_mode === 'returned' ? (
    <div className="text-[11px] font-semibold text-amber-700 mt-0.5">Returned for correction — tap to edit</div>
  ) : claim.edit_mode === 'reclaim' ? (
    <div className="text-[11px] font-semibold text-amber-700 mt-0.5">You may correct it and resubmit</div>
  ) : null;

// Under an approved claim: is the money still to come, or when it was paid.
const PaidNote: React.FC<{ claim: BillClaim }> = ({ claim }) =>
  claim.status !== 'approved' ? null : claim.is_disbursed ? (
    <div className="text-[11px] text-slate-500 mt-0.5">Paid {formatDate(claim.disbursed_at)}</div>
  ) : (
    <div className="text-[11px] font-semibold text-amber-700 mt-0.5">Payment pending</div>
  );

const TABS: { key: ClaimTab; label: string }[] = [
  { key: 'pending', label: 'Review' },
  { key: 'approved', label: 'Approved' },
  { key: 'disbursed', label: 'Disbursed' },
  { key: 'rejected', label: 'Rejected' }
];

// User Panel -> "Bill Claim" — a dedicated card (Wallet icon, same
// visual treatment as ClaimCard/MyClaimsCard) that lets a User submit a direct
// expense claim (Claim Date, optional multi-day From/To range, Category, Amount,
// optional Description/attachment) for Admin approval, and browse their own
// submission history with status badges. Top header carries the "+ New Claim"
// action; the body is the "My Bill Claims" history list.
export const BillClaimCard: React.FC<BillClaimCardProps> = ({ token, onBack, canSeeApprovalHistory }) => {
  // Same isNativeApp split as Timesheet.tsx/LeaveManage.tsx — the
  // "Main / Bill Claim" module-path breadcrumb is a web-only
  // affordance (native app users navigate this same page via the mobile
  // tile menu/bottom nav, so a breadcrumb trail above it is redundant there).
  const isNativeApp = Capacitor.isNativePlatform();
  const [claims, setClaims] = useState<BillClaim[]>([]);
  const [loading, setLoading] = useState(true);
  // The New Claim form was open when the app reloaded / restarted: open it
  // again (with what was typed, see NewBillClaimModal's draft).
  const [showNewClaim, setShowNewClaim] = useState(() => !!readDraft<BillClaimDraft>(BILL_CLAIM_DRAFT)?.open);
  const [viewingClaim, setViewingClaim] = useState<BillClaim | null>(null);
  // The claim open in the form for editing / resubmitting.
  const [editingClaim, setEditingClaim] = useState<BillClaim | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // (i) Rules: read and confirm the Bill Claim rules before the first claim
  // (and again after they change) — until then New Claim stays locked.
  const [reading, setReading] = useState<RulesReading | null>(null);
  const [rulesOpen, setRulesOpen] = useState<'confirm' | 'view' | null>(null);
  const rulesOk = !!reading?.confirmed_at;
  useEffect(() => {
    let alive = true;
    fetch(apiUrl('/api/bill-claim-rules/mine'), { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: RulesReading | null) => {
        if (!alive || !d) return;
        setReading(d);
        if (!d.confirmed_at) setRulesOpen('confirm');
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [token]);
  const openNewClaim = () => (rulesOk ? setShowNewClaim(true) : setRulesOpen('confirm'));
  const rulesChip = (
    <button
      type="button"
      onClick={() => setRulesOpen(rulesOk ? 'view' : 'confirm')}
      className={`relative inline-flex items-center gap-1.5 shrink-0 rounded-full pl-1 pr-2.5 py-1 text-[11px] font-bold bg-sky-50 text-sky-700 ${rulesOk ? '' : 'ring-2 ring-offset-1 ring-orange-400 animate-pulse'}`}
      aria-label="Bill Claim rules"
    >
      <span className="w-[18px] h-[18px] rounded-full bg-sky-600 text-white grid place-items-center">
        <Info className="w-3 h-3" />
      </span>
      Rules
    </button>
  );
  const [tab, setTab] = useState<ClaimTab>('pending');
  // In the phone app the server sends the last 3 months only (X-History-Limited).
  const [limited, setLimited] = useState(false);

// Live refresh: reload when a request changes (src/lib/liveRefresh.ts).
useLiveRefresh(() => fetchClaims(true));
  const fetchClaims = async (silent?: unknown) => {
    if (silent !== true) setLoading(true);
    try {
      const res = await fetch(apiUrl('/api/bill-claims/mine'), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) {
        setLimited(res.headers.get('X-History-Limited') === '3-months');
        setClaims(await res.json());
      }
    } catch {
      // Offline/unreachable — just show the empty state below.
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchClaims();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const handleSubmitted = () => {
    setShowNewClaim(false);
    setMessage(editingClaim ? 'Claim saved — it\u2019s waiting for approval again.' : 'Claim submitted — it\u2019s now waiting for approval.');
    setEditingClaim(null);
    fetchClaims();
    setTimeout(() => setMessage(null), 4000);
  };

  // Counts for each tab's round badge, and the list filtered to whichever
  // tab is currently selected — same Review/Approved/Rejected split
  // LeaveReviewPage uses for Leave Applications.
  // Approved = the money is still to come; Disbursed = it has been paid out.
  const tabOf = (c: BillClaim): ClaimTab => (c.status === 'approved' && c.is_disbursed ? 'disbursed' : c.status);
  const countFor = (key: ClaimTab) => claims.filter((c) => tabOf(c) === key).length;
  const filtered = claims.filter((c) => tabOf(c) === tab);
  const emptyLabel =
    tab === 'pending' ? 'Nothing waiting on review.' : tab === 'approved' ? 'No approved claim is waiting for payment.' : tab === 'disbursed' ? 'No claims paid out yet.' : 'No rejected claims.';

  return (
    <>
      {/* Desktop only — on a phone the blended header has the title and Back. */}
      {!isNativeApp && (
        <div className="hidden md:block px-2 sm:px-0">
          <ModulePath path={['Self Service', 'My HR', 'My Claim/Bill', 'Bill Claim']} onBack={onBack} />
        </div>
      )}
    <div className="bg-gradient-to-br from-violet-100/70 via-white/50 to-indigo-50/40 backdrop-blur-xl border border-white/70 rounded-[28px] shadow-[0_8px_24px_-6px_rgba(15,23,42,0.15)] overflow-hidden md:bg-white md:from-transparent md:via-transparent md:to-transparent md:backdrop-blur-none md:border-slate-200 md:rounded-lg md:shadow-none">
      {/* Top Header — hidden on mobile: the mobile header now shows this
          page's own "Bill Claim" title in the logo's place (see
          headerPageTitle.ts in UserPanel.tsx), so repeating it here would be
          a redundant duplicate, and "+ New Claim" already lives in the
          floating pill button at the bottom of the page on mobile. Desktop
          has no such header takeover, so it keeps the full row. */}
      <div className="hidden md:flex items-center gap-2 px-4 py-3 border-b border-slate-100">
        <div className="p-1.5 bg-indigo-50 rounded-lg">
          <Wallet className="w-4 h-4 text-indigo-600" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium text-slate-900 flex items-center gap-2">Bill Claim {rulesChip}</div>
          <div className="text-xs text-slate-400">Submit an expense claim for approval</div>
        </div>
        <button
          type="button"
          onClick={openNewClaim}
          title={rulesOk ? undefined : 'Read the Bill Claim rules first'}
          className={`hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-lg transition-colors shrink-0 ${rulesOk ? '' : 'opacity-60'}`}
        >
          {rulesOk ? <Plus className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />} New Claim
        </button>
      </div>

      {/* Phone: the page title is in the app header, so the (i) Rules chip sits here. */}
      <div className="md:hidden flex items-center justify-between gap-2 px-3 pt-2">
        {rulesChip}
        {reading && !rulesOk && (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-600">
            <Lock className="w-3 h-3" /> Read the rules to claim
          </span>
        )}
      </div>
      {message && <div className="mx-4 mt-2 text-xs px-3 py-2 rounded-lg bg-emerald-50 text-emerald-700">{message}</div>}

      {/* Bottom Content — My Bill Claims history. Extra top padding on
          mobile since the header row above is hidden there (see above),
          so this doesn't sit flush against the card's rounded top edge. */}
      <div className="px-4 pt-5 md:pt-2 pb-1">
        <div className="text-xs font-semibold text-slate-500">My Bill Claims</div>
        {limited && <p className="mt-0.5 text-[11px] text-slate-400">Showing the last 3 months here. Open CredenceHR on the website to see everything.</p>}
      </div>

      {/* Review / Approved / Rejected — rounded-pill segmented control
          (matching the reference "Expense Summary" design's switcher): a
          light slate-100 track, the active pill fully filled with the app
          accent color + white text + soft shadow, and a small round count
          badge on every pill (white/25%-on-accent when active,
          slate-200-on-slate-500 when not). */}
      <div className="px-4 pt-1.5 pb-1">
        <div className="flex items-center gap-1.5 rounded-full bg-white/50 md:bg-slate-100 backdrop-blur md:backdrop-blur-none p-1 text-xs font-semibold">
          {TABS.map((t) => {
            const active = tab === t.key;
            const count = countFor(t.key);
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key)}
                className={`flex-auto sm:flex-1 px-1 flex items-center justify-center gap-1 sm:gap-1.5 py-1.5 rounded-full max-sm:text-[11px] transition-colors ${
                  active ? 'text-white shadow-sm' : 'text-slate-500 hover:text-slate-700'
                }`}
                // The app's accent colour, like every other page's tabs.
                style={active ? { background: 'var(--g-accent, #7f00ff)' } : undefined}
              >
                {t.label}
                <span
                  className={`inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold ${
                    active ? 'bg-white/25 text-white' : 'bg-slate-200 text-slate-500'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {loading ? (
        <div className="flex justify-center py-7">
          <Spinner size={20} className="text-slate-400" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center gap-2 text-center py-7 px-4 text-slate-400">
          <Inbox className="w-5 h-5 text-slate-300" />
          <p className="text-sm">
            {tab === 'pending' && claims.length === 0
              ? 'No claims submitted yet — tap + New Claim to submit your first one.'
              : emptyLabel}
          </p>
        </div>
      ) : (
        <>
          {/* Mobile — the shared Directory-style cards (SelfCard), tinted by
              the claim's state. */}
          <div className="md:hidden px-2.5 pb-3 space-y-2.5">
            {filtered.map((c) => {
              const tone = toneOfStatus(c.status);
              return (
                <SelfCard
                  key={c.id}
                  tone={tone}
                  lead={<Wallet className="w-[18px] h-[18px]" />}
                  title={`৳${Number(c.amount).toLocaleString('en-BD', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                  sub={`${claimNo(c.id, (c as any).ref_no)} · ${formatDate(c.claim_date)} · ${c.category}`}
                  chips={[
                    { label: c.is_disbursed ? 'Disbursed' : c.status === 'approved' ? 'Approved' : c.status === 'rejected' ? 'Rejected' : 'Pending', tone },
                    ...(c.has_file ? [{ label: 'File', icon: <Paperclip className="w-2.5 h-2.5" /> }] : [])
                  ]}
                  onClick={() => setViewingClaim(c)}
                >
                  <ClaimEditNote claim={c} />
                  <PaidNote claim={c} />
                  {c.status === 'pending' && c.edit_mode !== 'returned' && c.approval?.no_approver && (
                    <div className="text-[11px] text-amber-700">No approver set yet — tell HR</div>
                  )}
                  {c.status === 'pending' && c.edit_mode !== 'returned' && c.approval?.current_approver_name && (
                    <div className="text-[11px] text-amber-700">
                      Waiting on {c.approval.current_approver_name}
                      {c.approval.total_steps > 1 ? ` (Layer ${c.approval.current_step} of ${c.approval.total_steps})` : ''}
                    </div>
                  )}
                </SelfCard>
              );
            })}
          </div>

          {/* Desktop — a real row table instead of the mobile card list, same
              pattern ClaimsPanel.tsx uses for Check In/Out. It reaches down to
              the bottom of the window (it used to stop at 18rem, a short box
              on a big screen) and scrolls inside after that. */}
          <div className="hidden md:block max-h-[max(18rem,calc(100dvh-18rem))] overflow-y-auto overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200">
              <thead className="bg-slate-50 text-slate-500 text-[11px] uppercase tracking-wider sticky top-0">
                <tr>
                  <th className="px-4 py-2.5 text-left">Date</th>
                  <th className="px-4 py-2.5 text-left">Claim No · Category</th>
                  <th className="px-4 py-2.5 text-left">Amount</th>
                  <th className="px-4 py-2.5 text-left">Attachment</th>
                  <th className="px-4 py-2.5 text-left">Status</th>
                  <th className="px-4 py-2.5 text-left"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((c) => (
                  <tr
                    key={c.id}
                    onClick={() => setViewingClaim(c)}
                    className="hover:bg-slate-50/80 cursor-pointer transition-colors"
                  >
                    <td className="px-4 py-3 whitespace-nowrap font-medium text-slate-900 text-xs">{formatDate(c.claim_date)}</td>
                    <td className="px-4 py-3 text-slate-700 text-xs">
                      <span className="block font-semibold text-slate-900 tabular-nums">{claimNo(c.id, (c as any).ref_no)}</span>
                      {c.category}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-slate-700 text-xs">
                      ৳{Number(c.amount).toLocaleString('en-BD', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-xs">
                      {c.has_file ? (
                        <Paperclip className="w-3.5 h-3.5 text-slate-400" />
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-xs">
                      <div className="flex items-center gap-1.5">
                        <BillClaimStatusBadge status={c.status} disbursed={c.is_disbursed} />
                      </div>
                      <PaidNote claim={c} />
                      <ClaimEditNote claim={c} />
                      {c.status === 'pending' && c.edit_mode !== 'returned' && c.approval?.no_approver && (
                        <div className="text-[10px] text-amber-700 mt-0.5">No approver set yet — tell HR</div>
                      )}
                      {c.status === 'pending' && c.edit_mode !== 'returned' && c.approval?.current_approver_name && (
                        <div className="text-[10px] text-amber-600 mt-0.5">
                          Waiting on {c.approval.current_approver_name}
                          {c.approval.total_steps > 1 ? ` (Layer ${c.approval.current_step} of ${c.approval.total_steps})` : ''}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-right">
                      <ChevronRight className="w-3.5 h-3.5 text-slate-300 inline-block" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

    </div>

      {/* Floating "New Claim" — mobile only, same style/position as Movement
          Claim's floating "Add Check In/Out" button (bottom-right, sitting
          above BottomNav's fixed bar) instead of the old small header
          button, so the two Claims pages match. z-50 for the same reason
          that one uses it — always paints on top of BottomNav (z-40).
          Deliberately a SIBLING of the card above, not nested inside it —
          the card's own backdrop-blur-xl (liquid glass) makes it a
          containing block for any `position: fixed` descendant per the CSS
          spec (same as `transform`/`filter`), which was pinning this button
          to the CARD's box instead of the viewport and made it drift up/down
          as the card's own height changed with its content. Sitting outside
          the card sidesteps that entirely. */}
      <button
        type="button"
        onClick={openNewClaim}
        // Same pill as Check In/Out's "Add Check In/Out": the app's accent
        // colour, centred above the bottom bar (clear of the Assistant tab).
        className="md:hidden fixed left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 h-[52px] px-6 rounded-full text-white text-[15px] font-bold whitespace-nowrap active:scale-95 transition-transform"
        style={{
          bottom: 'calc(6.5rem + var(--native-safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))',
          background: 'var(--g-accent, #7f00ff)',
          boxShadow: '0 14px 30px -10px rgba(var(--g-accent-rgb, 127, 0, 255), 0.7)'
        }}
      >
        {rulesOk ? <Plus className="w-[18px] h-[18px]" strokeWidth={2.6} /> : <Lock className="w-[16px] h-[16px]" />} New Claim
      </button>

      {rulesOpen && (
        <BillClaimRulesSheet
          token={token}
          reading={reading}
          mode={rulesOpen}
          onConfirmed={(r) => {
            setReading(r);
            setRulesOpen(null);
            setMessage('Thanks — you can file Bill Claims now.');
          }}
          onClose={() => setRulesOpen(null)}
        />
      )}

      {(showNewClaim || editingClaim) && rulesOk && (
        <NewBillClaimModal
          key={editingClaim ? `edit-${editingClaim.id}` : 'new'}
          token={token}
          editClaim={editingClaim}
          onEditExisting={(id) => {
            const c = claims.find((x) => x.id === id);
            if (!c) return;
            setShowNewClaim(false);
            if (c.editable) setEditingClaim(c);
            else setViewingClaim(c);
          }}
          onClose={() => {
            setShowNewClaim(false);
            setEditingClaim(null);
          }}
          onSubmitted={handleSubmitted}
        />
      )}
      {viewingClaim && (
        <BillClaimDetailModal
          claim={viewingClaim}
          token={token}
          canSeeApprovalHistory={canSeeApprovalHistory}
          onClose={() => setViewingClaim(null)}
          onEdit={() => {
            setEditingClaim(viewingClaim);
            setViewingClaim(null);
          }}
        />
      )}
    </>
  );
};