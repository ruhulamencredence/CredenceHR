/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// What a leaving person still has or owes in other modules (GET
// /api/exit-requests/:id/dues, layer "exit_dues") — shown inside the steps of
// ExitPersonView.tsx — and the popup when the server refuses to settle.

import React from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { useBackButtonClose } from '../lib/useBackButtonClose';
import { taka } from '../lib/exitSteps';

export interface ExitDue {
  key: string;
  // 'status' / 'clearance' only come with a refused Paid / Settle (the exit
  // itself: clearance not started, a department not cleared).
  kind: 'asset' | 'sim' | 'loan' | 'loan_request' | 'claim' | 'bill' | 'vehicle' | 'status' | 'clearance';
  label: string;
  detail: string | null;
  amount: number | null;
  blocking: boolean;
  added: boolean;
  asset?: { name: string; tag: string; sent: boolean; via_kind: string | null; via_name: string | null; reason: string | null; said: string | null; note: string | null };
}

// "Mark Paid" / "Settled" refused because something is still open elsewhere.
export const DuesBlockedModal: React.FC<{ message: string; items: ExitDue[]; onClose: () => void }> = ({ message, items, onClose }) => {
  useBackButtonClose(true, onClose);
  return (
  <div className="liquid-glass-backdrop fixed inset-0 z-[90] flex items-end sm:items-center justify-center p-3 sm:p-4" onClick={onClose} role="presentation">
    <div className="w-full max-w-md" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Can't settle yet">
      <div className="liquid-glass liquid-glass-in rounded-[32px] max-h-[90vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-5 pt-5 pb-3">
          <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-rose-600" /> Can't settle yet
          </h3>
          <button type="button" onClick={onClose} className="liquid-glass-chip p-1.5 rounded-full text-slate-600 hover:text-slate-900" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="px-5 pb-4 overflow-y-auto flex-1">
          <p className="text-sm text-slate-600">{items.length ? `${items.length} thing${items.length === 1 ? '' : 's'} still open — finish ${items.length === 1 ? 'it' : 'them'} first:` : message}</p>
          {items.length > 0 && (
            <ul className="liquid-glass-inset rounded-2xl mt-3 px-4 py-3 space-y-2 text-xs">
              {items.map((d) => (
                <li key={d.key}>
                  <div className="font-semibold text-slate-800">{d.label}</div>
                  <div className="text-slate-500">
                    {d.kind === 'loan' ? `Balance ${taka(d.amount || 0)} not added to the settlement` : d.detail}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="px-5 pb-5">
          <button type="button" onClick={onClose} className="liquid-glass-button w-full rounded-full py-2.5 text-sm font-semibold">
            OK
          </button>
        </div>
      </div>
    </div>
  </div>
  );
};
