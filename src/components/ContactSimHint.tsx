/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Employees -> New / Edit -> under Contact No.: whether that number is a SIM
// in SIM Management and whose (GET /api/employees/contact-sim).

import React, { useEffect, useState } from 'react';
import { apiUrl } from '../lib/api';

type Status = {
  state: 'empty' | 'invalid' | 'none' | 'stock' | 'theirs' | 'other' | 'off' | 'shared';
  operator: string | null;
  holder: string | null;
  their_sims: string[];
} | null;

export const ContactSimHint: React.FC<{ token: string; phone: string; employeeId: number | null; onUse: (phone: string) => void }> = ({ token, phone, employeeId, onUse }) => {
  const [st, setSt] = useState<Status>(null);
  useEffect(() => {
    let gone = false;
    const t = setTimeout(() => {
      fetch(apiUrl(`/api/employees/contact-sim?phone=${encodeURIComponent(phone)}${employeeId ? `&employee_id=${employeeId}` : ''}`), { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => !gone && setSt(d))
        .catch(() => !gone && setSt(null));
    }, 350);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [token, phone, employeeId]);
  if (!st) return null;
  const line: Record<string, [string, string]> = {
    theirs: ['text-emerald-700', `Same in SIM Management${st.operator ? ` (${st.operator})` : ''}.`],
    stock: ['text-emerald-700', 'This SIM is in stock — saving gives it to this employee in SIM Management.'],
    other: ['text-amber-700', `In SIM Management this SIM is with ${st.holder}. Saving here doesn’t move it.`],
    shared: ['text-amber-700', `${st.holder} has the same Contact No., so the SIM isn’t given to anyone by itself.`],
    off: ['text-amber-700', 'This SIM is turned off in SIM Management.'],
    none: ['text-amber-700', 'Not in the SIM Inventory — it counts as a personal number. You can still save.'],
    invalid: ['text-slate-400', ''],
    empty: ['text-slate-400', '']
  };
  const mine = st.state === 'theirs' ? [] : st.their_sims;
  // They already hold a SIM: a second one isn't given by itself.
  if (mine.length) line.stock = ['text-amber-700', 'This SIM is in stock, but they already have another — settle it in SIMs → Match with Employees.'];
  const [cls, text] = line[st.state];
  if (!text && !mine.length) return null;
  return (
    <p className={`text-[11px] mt-1 ${mine.length ? 'text-amber-700' : cls}`} data-contact-sim={st.state}>
      {text}
      {mine.length > 0 && (
        <>
          {text ? ' ' : ''}Their SIM there:{' '}
          {mine.map((n) => (
            <button key={n} type="button" onClick={() => onUse(n)} className="font-semibold underline mr-1.5" title="Put this number in Contact No.">
              {n}
            </button>
          ))}
        </>
      )}
    </p>
  );
};
