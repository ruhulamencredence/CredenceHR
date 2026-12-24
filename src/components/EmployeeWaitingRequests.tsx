/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Employees -> Edit -> Supervisor: requests still waiting on someone other
// than this employee's Supervisor (kept with the old one, or filed before a
// Supervisor was set), and "Change" to hand them over later.

import React, { useCallback, useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { askWaitingRequests, type WaitingItem } from '../lib/waitingRequests';

export const EmployeeWaitingRequests: React.FC<{ token: string; employeeId: number; refresh: number }> = ({ token, employeeId, refresh }) => {
  const [items, setItems] = useState<WaitingItem[]>([]);
  const [error, setError] = useState('');
  const url = apiUrl(`/api/employees/${employeeId}/waiting-requests`);

  const load = useCallback(async () => {
    try {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      setItems(res.ok && Array.isArray(data) ? data : []);
    } catch {
      setItems([]);
    }
  }, [url, token]);
  useEffect(() => {
    void load();
  }, [load, refresh]);

  const change = async () => {
    setError('');
    const waiting = await askWaitingRequests(items, 'Save');
    if (!waiting) return;
    try {
      const res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ waiting }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not save.');
    } catch (e: any) {
      setError(e.message);
    }
    await load();
  };

  if (!items.length) return error ? <p className="text-xs text-red-600">{error}</p> : null;
  return (
    <div className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2" data-testid="employee-waiting-requests">
      <Clock className="w-4 h-4 shrink-0 text-amber-700" />
      <p className="flex-1 min-w-[12rem] text-xs text-amber-900">
        {items.length === 1 ? '1 request is' : `${items.length} requests are`} still waiting on <b>{[...new Set(items.map((x) => x.from))].join(', ')}</b>.
      </p>
      <button type="button" onClick={() => void change()} className="rounded-full border border-amber-400 bg-white px-3.5 py-1.5 text-xs font-semibold text-amber-900">
        Change
      </button>
      {error && <p className="w-full text-xs text-red-600">{error}</p>}
    </div>
  );
};
