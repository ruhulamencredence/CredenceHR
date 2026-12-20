/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Self Service -> Approval history of the person's OWN Bill Claim or Leave
// Application (GET /api/my-requests/approval-history): every layer with who
// acted, what they did, when and the remarks they wrote, plus who has it now.
// Shown only when users.can_view_approval_history is on (Superadmin always) —
// the caller decides that; the server checks it again.

import React, { useEffect, useState } from 'react';
import { ArrowUp, Check, X, CornerUpLeft, UserPlus, RotateCcw, Ban } from 'lucide-react';
import { apiUrl } from '../lib/api';

export interface ApprovalHistoryStep {
  kind: 'submitted' | 'resubmitted' | 'reliever' | 'action' | 'adhoc' | 'current' | 'withdrawn';
  who: string | null;
  layer: string | null;
  role: string | null;
  action: string | null;
  remarks: string | null;
  at: string | null;
  change: string | null;
  earlier: boolean;
  no_approver?: boolean;
}

interface HistoryData {
  status: string;
  total_layers: number | null;
  current_layer: number | null;
  steps: ApprovalHistoryStep[];
}

const fmt = (v: string | null) => {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Dhaka' });
};

const since = (v: string | null) => {
  if (!v) return '';
  const ms = Date.now() - new Date(v).getTime();
  if (!(ms > 0)) return '';
  const h = Math.floor(ms / 3600000);
  if (h < 1) return 'under an hour';
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'}`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? '' : 's'}`;
};

const ACTION: Record<string, { label: string; pill: string }> = {
  approved: { label: 'Approved', pill: 'bg-emerald-50 text-emerald-700' },
  accepted: { label: 'Accepted', pill: 'bg-emerald-50 text-emerald-700' },
  rejected: { label: 'Rejected', pill: 'bg-rose-50 text-rose-700' },
  declined: { label: 'Declined', pill: 'bg-rose-50 text-rose-700' },
  returned: { label: 'Returned', pill: 'bg-amber-50 text-amber-700' },
  adhoc_added: { label: 'Added an approver', pill: 'bg-indigo-50 text-indigo-700' },
  pending: { label: 'Pending', pill: 'bg-amber-50 text-amber-700' },
  withdrawn: { label: 'Withdrawn', pill: 'bg-slate-100 text-slate-600' },
  cancelled: { label: 'Cancelled', pill: 'bg-slate-100 text-slate-600' }
};

function Dot({ step, n }: { step: ApprovalHistoryStep; n: number }) {
  const base = 'w-[22px] h-[22px] rounded-full grid place-items-center text-white text-[11px] font-bold shrink-0';
  if (step.kind === 'submitted' || step.kind === 'resubmitted')
    return <span className={`${base} ${step.earlier ? 'bg-slate-300' : 'bg-blue-600'}`}>{step.kind === 'resubmitted' ? <RotateCcw className="w-3 h-3" /> : <ArrowUp className="w-3 h-3" />}</span>;
  if (step.kind === 'current') return <span className={`${base} bg-amber-500 ring-4 ring-amber-500/20`}>{step.layer === 'Reliever' ? 'R' : n}</span>;
  if (step.kind === 'withdrawn') return <span className={`${base} bg-slate-400`}><Ban className="w-3 h-3" /></span>;
  const a = step.action || '';
  const tone = step.earlier ? 'bg-slate-300' : a === 'rejected' || a === 'declined' ? 'bg-rose-600' : a === 'returned' ? 'bg-amber-500' : a === 'adhoc_added' ? 'bg-indigo-500' : 'bg-emerald-600';
  const Icon = a === 'rejected' || a === 'declined' ? X : a === 'returned' ? CornerUpLeft : a === 'adhoc_added' ? UserPlus : Check;
  return <span className={`${base} ${tone}`}><Icon className="w-3 h-3" /></span>;
}

function Body({ step, horizontal }: { step: ApprovalHistoryStep; horizontal?: boolean }) {
  const a = ACTION[step.action || ''];
  const muted = step.earlier;
  let title: React.ReactNode;
  if (step.kind === 'submitted') title = 'You submitted';
  else if (step.kind === 'resubmitted') title = 'You sent it again';
  else if (step.kind === 'withdrawn') title = step.action === 'cancelled' ? 'Cancelled' : 'You withdrew it';
  else if (step.kind === 'current' && step.no_approver) title = 'No approver set yet';
  else title = step.who || '—';
  const sub = [step.layer, step.role && step.role !== step.layer ? step.role : null].filter(Boolean).join(' · ');
  return (
    <div className={`min-w-0 ${muted ? 'opacity-60' : ''}`}>
      <div className={`flex ${horizontal ? 'flex-col' : 'justify-between'} gap-x-2`}>
        <div className="min-w-0">
          <span className="font-semibold text-slate-900 text-[13px]">{title}</span>
          {a && step.kind !== 'submitted' && step.kind !== 'resubmitted' && step.kind !== 'withdrawn' && !(step.kind === 'current' && step.no_approver) && (
            <span className={`ml-1.5 text-[10px] font-bold px-1.5 py-[1px] rounded-full ${a.pill}`}>{a.label}</span>
          )}
          {muted && <span className="ml-1.5 text-[10px] font-semibold text-slate-400">earlier round</span>}
          {sub && <div className="text-[11.5px] text-slate-500">{sub}{horizontal && step.kind !== 'current' && step.at ? ` · ${fmt(step.at)}` : ''}</div>}
        </div>
        {(!horizontal || !sub) && step.kind !== 'current' && step.at && <span className="text-[11px] text-slate-500 whitespace-nowrap">{fmt(step.at)}</span>}
      </div>
      {step.change && <div className="mt-1 inline-block text-[11.5px] text-amber-700 bg-amber-50 rounded-lg px-2 py-0.5">{step.change}</div>}
      {step.remarks && (
        <div className="mt-1 bg-white border border-slate-200 rounded-xl px-2.5 py-1.5 text-[12px] text-slate-700 break-words">
          <span className="text-slate-400 font-bold mr-0.5">“</span>
          {step.remarks}
        </div>
      )}
      {step.kind === 'current' && (
        <div className="mt-1 border border-dashed border-amber-400 bg-amber-50 rounded-xl px-2.5 py-1 text-[11.5px] text-amber-800">
          {step.no_approver
            ? 'No Supervisor or Approval Template is set for you. HR has been told — it moves on by itself once one is set.'
            : `With them${step.at ? ` since ${fmt(step.at)}` : ''}${since(step.at) ? ` · ${since(step.at)}` : ''}`}
        </div>
      )}
    </div>
  );
}

interface ApprovalHistoryProps {
  token: string;
  type: 'bill_claim' | 'leave_application';
  id: number;
  /** 'vertical' (a popup) or 'horizontal' (under a table row). */
  layout?: 'vertical' | 'horizontal';
}

export const MyApprovalHistory: React.FC<ApprovalHistoryProps> = ({ token, type, id, layout = 'vertical' }) => {
  const [data, setData] = useState<HistoryData | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError('');
    fetch(apiUrl(`/api/my-requests/approval-history?type=${type}&id=${id}`), { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (cancelled) return;
        if (!r.ok) setError(j?.error || 'Could not load the approval history.');
        else setData(j);
      })
      .catch(() => !cancelled && setError('Could not load the approval history.'));
    return () => {
      cancelled = true;
    };
  }, [token, type, id]);

  const steps = data?.steps || [];
  const done = data?.total_layers && data.current_layer ? data.current_layer - 1 : null;
  const header = (
    <div className="flex items-center justify-between mb-2.5">
      <span className="text-[13px] font-bold text-slate-900">Approval history</span>
      {data?.total_layers && done != null && data.status === 'pending' && (
        <span className="text-[11.5px] text-slate-500">
          {done} of {data.total_layers} layer{data.total_layers === 1 ? '' : 's'} done
        </span>
      )}
    </div>
  );

  if (error) return <div className="text-xs text-rose-600 px-3 py-2 rounded-xl bg-rose-50">{error}</div>;
  if (!data) return <div className="text-xs text-slate-400 px-3 py-2">Loading approval history…</div>;

  if (layout === 'horizontal') {
    return (
      <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
        {header}
        <div className="flex gap-0 overflow-x-auto pb-1">
          {steps.map((s, i) => (
            <div key={i} className="relative flex-1 min-w-[180px] pt-8 pr-4">
              <span className="absolute left-0 top-0">
                <Dot step={s} n={data.current_layer || i} />
              </span>
              {i < steps.length - 1 && <span className={`absolute top-[10px] left-[28px] right-1 h-0.5 ${s.kind === 'current' ? 'bg-slate-200' : 'bg-emerald-300'}`} />}
              <Body step={s} horizontal />
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-slate-50 px-3.5 py-3">
      {header}
      <ol className="list-none m-0 p-0">
        {steps.map((s, i) => (
          <li key={i} className="relative pl-8 pb-3 last:pb-0">
            {i < steps.length - 1 && <span className={`absolute left-[10px] top-[24px] bottom-0 w-0.5 ${s.kind === 'current' ? 'bg-slate-200' : 'bg-emerald-300'}`} />}
            <span className="absolute left-0 top-0">
              <Dot step={s} n={data.current_layer || i} />
            </span>
            <Body step={s} />
          </li>
        ))}
      </ol>
    </div>
  );
};
