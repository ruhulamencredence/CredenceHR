/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Empty / used-up items that go back to the store (server: AssetEmpties.ts):
//  - EmptyAsk: the line under an item in New Requisition (how many empty ones
//    come back, why not all, who brings them).
//  - EmptyInfoText: the same for the approver and the requester's Status.
//  - MyEmptiesCard: what I still have to return, on top of My Assets.
//  - EmptiesDue: the store's list, with the item list popup
//    (users.can_view_asset_empties / can_manage_asset_empties).

import React, { useEffect, useState } from 'react';
import { Inbox, Minus, Plus, X } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { Spinner } from './Spinner';
import { SearchSelect } from './Combobox';
import { GlassModal, PersonValue, SELF_PERSON, glassInput, personBody, personProblem, usePeople } from './AssetHandover';

const json = (token: string): HeadersInit => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });
async function call(token: string, path: string, method = 'GET', body?: any) {
  const res = await fetch(apiUrl(path), { method, headers: json(token), body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Could not save.');
  return data;
}
const shortDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const REASONS: [string, string][] = [
  ['first', 'First time taking it'],
  ['later', 'Will return later'],
  ['lost', 'Lost or thrown away']
];
const reasonText = (r?: string | null) => REASONS.find(([k]) => k === r)?.[1] || 'No reason given';

// What the server adds to a requisition line that comes back empty.
export interface EmptyInfo {
  empty_word?: string | null;
  empty_promised?: number | string | null;
  empty_reason?: string | null;
  empty_via_kind?: string | null;
  empty_via_employee_id?: number | null;
  empty_via_name?: string | null;
  empty_via_mobile?: string | null;
  empty_strict?: boolean;
  empty_due?: number;
  empty_due_since?: string | null;
}

export interface ReturnItems {
  items: { word: string; strict: boolean }[];
  can_view: boolean;
  can_manage: boolean;
  due: number;
}
export function useReturnItems(token: string) {
  const [list, setList] = useState<ReturnItems>({ items: [], can_view: false, can_manage: false, due: 0 });
  useEffect(() => {
    call(token, '/api/assets/return-items').then(setList).catch(() => {});
  }, [token]);
  return [list, setList] as const;
}
export const comesBack = (list: ReturnItems, name: string) => list.items.some((i) => name.toLowerCase().includes(i.word.toLowerCase()));

const Stepper: React.FC<{ value: number; max: number; onChange: (n: number) => void; label: string }> = ({ value, max, onChange, label }) => (
  <span className="inline-flex items-center bg-white rounded-full border border-slate-200">
    <button type="button" onClick={() => onChange(Math.max(0, value - 1))} disabled={value <= 0} aria-label={`${label}: one less`} className="w-9 h-9 rounded-full flex items-center justify-center text-slate-600 hover:bg-slate-100 disabled:opacity-30">
      <Minus className="w-4 h-4" />
    </button>
    <output className="min-w-[1.25rem] text-center text-sm font-semibold text-slate-900 tabular-nums">{value}</output>
    <button type="button" onClick={() => onChange(Math.min(max, value + 1))} disabled={value >= max} aria-label={`${label}: one more`} className="w-9 h-9 rounded-full flex items-center justify-center text-slate-600 hover:bg-slate-100 disabled:opacity-30">
      <Plus className="w-4 h-4" />
    </button>
  </span>
);

// Who brings the empty ones: themself, an employee (type to search), or someone outside.
export const ViaLine: React.FC<{ token: string; label: string; selfLabel: string; value: PersonValue; onChange: (v: PersonValue) => void }> = ({ token, label, selfLabel, value, onChange }) => {
  const people = usePeople(token, value.kind === 'employee');
  const box = 'h-9 text-sm px-2.5 bg-white border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-100 focus:border-blue-400 focus:outline-none';
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[13px] font-semibold text-slate-800">{label}</span>
      <select value={value.kind} onChange={(e) => onChange({ ...SELF_PERSON, kind: e.target.value as PersonValue['kind'] })} aria-label={label} className={`${box} max-w-full`}>
        <option value="self">{selfLabel}</option>
        <option value="employee">Another employee</option>
        <option value="other">Someone outside</option>
      </select>
      {value.kind === 'employee' && (
        <div className="w-full sm:w-auto sm:flex-1 min-w-0 sm:min-w-[14rem]">
          <SearchSelect value={value.employee_id} onChange={(e) => onChange({ ...value, employee_id: e.target.value })} className={`${box} w-full`} aria-label={`${label}: employee`}>
            <option value="">{people === null ? '— Loading employees… —' : '— Type a name or Employee ID —'}</option>
            {(people || []).map((o) => (
              <option key={o.id} value={o.id}>
                {[o.name, o.employee_code, o.designation, o.department].filter(Boolean).join(' · ')}
              </option>
            ))}
          </SearchSelect>
        </div>
      )}
      {value.kind === 'other' && (
        <div className="w-full sm:w-auto sm:flex-1 grid grid-cols-2 gap-2">
          <input value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} placeholder="Name" aria-label="Name" maxLength={150} className={`${box} w-full min-w-0`} />
          <input value={value.mobile} onChange={(e) => onChange({ ...value, mobile: e.target.value })} placeholder="Mobile" aria-label="Mobile" inputMode="tel" maxLength={30} className={`${box} w-full min-w-0`} />
        </div>
      )}
    </div>
  );
};

// ---------- New Requisition ----------
export interface EmptyAnswer {
  quantity: number | null; // null = all of them, until changed
  reason: string;
  via: PersonValue;
}
export const newEmptyAnswer = (): EmptyAnswer => ({ quantity: null, reason: '', via: SELF_PERSON });
// Whole ones only: 2.5 asked = at most 2 empty ones on the counter.
const askMax = (quantity: number) => Math.max(0, Math.floor(Number(quantity) || 0));
export const emptyQuantity = (a: EmptyAnswer, quantity: number) => Math.min(a.quantity ?? askMax(quantity), askMax(quantity));
export function emptyProblem(a: EmptyAnswer, quantity: number): string | null {
  const n = emptyQuantity(a, quantity);
  if (n < quantity && !a.reason) return 'Pick why not all the empty ones are coming back.';
  return n > 0 ? personProblem(a.via, 'Sent through') : null;
}
export const emptyBody = (a: EmptyAnswer, quantity: number) => ({ quantity: emptyQuantity(a, quantity), reason: a.reason || undefined, via: personBody(a.via) });

export const EmptyAsk: React.FC<{ token: string; value: EmptyAnswer; quantity: number; onChange: (v: EmptyAnswer) => void }> = ({ token, value, quantity, onChange }) => {
  const max = askMax(quantity);
  const n = emptyQuantity(value, quantity);
  return (
    <div className="mt-3 pt-3 border-t border-slate-300/40 space-y-2.5" data-testid="empty-ask">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-semibold text-slate-800">Empty ones you will return</span>
        <Stepper value={n} max={max} onChange={(q) => onChange({ ...value, quantity: q })} label="Empty ones" />
        <span className="text-[13px] text-slate-500">of {Number(quantity) || 0}</span>
        {n < quantity && (
          <select
            value={value.reason}
            onChange={(e) => onChange({ ...value, reason: e.target.value })}
            aria-label="Why not all"
            className="h-9 text-sm px-2.5 bg-white border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-100 focus:border-blue-400 focus:outline-none"
          >
            <option value="">— Why not all? —</option>
            {REASONS.map(([k, t]) => (
              <option key={k} value={k}>
                {t}
              </option>
            ))}
          </select>
        )}
      </div>
      {n > 0 && <ViaLine token={token} label="Sent through" selfLabel="Myself" value={value.via} onChange={(via) => onChange({ ...value, via })} />}
    </div>
  );
};

// ---------- approver, Status ----------
export const EmptyInfoText: React.FC<{ it: EmptyInfo & { quantity?: number | string | null }; due?: boolean }> = ({ it, due = true }) => {
  if (!it.empty_word) return null;
  const n = Number(it.empty_promised) || 0;
  const all = n >= Number(it.quantity);
  return (
    <div className="text-xs mt-0.5 whitespace-normal">
      <div>
        <span className={`font-semibold ${all ? 'text-emerald-700' : 'text-slate-700'}`}>
          Returns {n} of {Number(it.quantity)} empty
        </span>
        {n > 0 && it.empty_via_name && <span className="text-slate-500"> through {it.empty_via_name}</span>}
        {!all && <span className="text-slate-500"> · {reasonText(it.empty_reason)}</span>}
      </div>
      {due && !!it.empty_due && (
        <div className="font-semibold text-amber-700">
          {it.empty_due} empty still due{it.empty_due_since ? ` since ${shortDate(it.empty_due_since)}` : ''}
        </div>
      )}
    </div>
  );
};

// ---------- hand-over ----------
// How many should come back when `given` new ones are handed over (the server counts the same).
export const emptyExpected = (it: EmptyInfo, given: number) => (!it.empty_word ? 0 : it.empty_reason === 'first' ? Math.min(Number(it.empty_promised) || 0, given) : given);
export const viaOf = (it?: EmptyInfo): PersonValue =>
  it?.empty_via_kind === 'employee' && it.empty_via_employee_id
    ? { ...SELF_PERSON, kind: 'employee', employee_id: String(it.empty_via_employee_id) }
    : it?.empty_via_kind === 'other'
      ? { ...SELF_PERSON, kind: 'other', name: it.empty_via_name || '', mobile: it.empty_via_mobile || '' }
      : SELF_PERSON;

// ---------- due ----------
interface EmptyRow {
  id: number;
  requisition_id: number;
  item_name: string;
  unit: string;
  left: number;
  since: string;
  days: number;
  reason: string | null;
  sent: boolean;
  via_kind: PersonValue['kind'] | null;
  via_name: string | null;
  via_mobile: string | null;
  via_employee_id: number | null;
  employee_name: string;
  employee_code: string | null;
  department: string | null;
}
const through = (r: EmptyRow) => (r.via_kind && r.via_kind !== 'self' ? `, through ${r.via_name}${r.via_mobile ? ` (${r.via_mobile})` : ''}` : '');
const rowVia = (r: EmptyRow): PersonValue =>
  r.via_kind === 'employee' && r.via_employee_id
    ? { ...SELF_PERSON, kind: 'employee', employee_id: String(r.via_employee_id) }
    : r.via_kind === 'other'
      ? { ...SELF_PERSON, kind: 'other', name: r.via_name || '', mobile: r.via_mobile || '' }
      : SELF_PERSON;

const ErrorLine = ({ error }: { error: string }) => (error ? <div role="alert" className="rounded-xl bg-rose-50 text-rose-700 text-xs px-3.5 py-2.5">{error}</div> : null);

// Cancel + the action, which stays open with the error when it fails.
const Ask: React.FC<{ title: string; sub: string; button: string; danger?: boolean; onClose: () => void; onGo: () => Promise<void>; children: React.ReactNode }> = ({ title, sub, button, danger, onClose, onGo, children }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      await onGo();
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <GlassModal
      title={title}
      sub={sub}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className="liquid-glass-chip px-4 py-2 text-sm font-semibold text-slate-700 rounded-full">
            Cancel
          </button>
          <button type="button" onClick={go} disabled={busy} data-testid="empty-go" className={`${danger ? 'bg-rose-600 hover:bg-rose-700 text-white' : 'liquid-glass-button'} rounded-full px-5 py-2 text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-50`}>
            {busy && <Spinner size={14} />} {button}
          </button>
        </>
      }
    >
      {children}
      <ErrorLine error={error} />
    </GlassModal>
  );
};

export const MyEmptiesCard: React.FC<{ token: string }> = ({ token }) => {
  const [rows, setRows] = useState<EmptyRow[]>([]);
  const [sending, setSending] = useState<EmptyRow | null>(null);
  const [via, setVia] = useState<PersonValue>(SELF_PERSON);
  const load = () =>
    call(token, '/api/assets/empties/mine')
      .then((d) => setRows(d.rows || []))
      .catch(() => {});
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  if (!rows.length) return null;
  return (
    <div className="bg-white rounded-2xl max-md:rounded-[28px] border border-slate-200 shadow-sm mb-3 md:mb-4 divide-y divide-slate-100" data-testid="my-empties">
      {rows.map((r) => (
        <div key={r.id} className="px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-900">
              {r.left} empty {r.item_name} to return
            </div>
            <div className="text-xs text-slate-500">
              Requisition #{r.requisition_id} · due since {shortDate(r.since)}
            </div>
          </div>
          {r.sent ? (
            <div className="text-[13px] font-semibold text-amber-700">On its way to the store{through(r)}</div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setVia(SELF_PERSON);
                setSending(r);
              }}
              className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700"
            >
              Send to store
            </button>
          )}
        </div>
      ))}
      {sending && (
        <Ask
          title="Send the empty one"
          sub={`${sending.left} empty ${sending.item_name}. The store is told who is bringing it.`}
          button="Send"
          onClose={() => setSending(null)}
          onGo={async () => {
            const p = personProblem(via, 'Sent through');
            if (p) throw new Error(p);
            await call(token, `/api/assets/empties/${sending.id}/send`, 'POST', { via: personBody(via) });
            setSending(null);
            await load();
          }}
        >
          <ViaLine token={token} label="Sent through" selfLabel="Myself" value={via} onChange={setVia} />
        </Ask>
      )}
    </div>
  );
};

export const EmptiesDue: React.FC<{ token: string; list: ReturnItems; onList: (l: ReturnItems) => void; onCount: (n: number) => void }> = ({ token, list, onList, onCount }) => {
  const [rows, setRows] = useState<EmptyRow[] | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<{ kind: 'receive' | 'off'; row: EmptyRow } | { kind: 'list' } | null>(null);
  const [by, setBy] = useState<PersonValue>(SELF_PERSON);
  const [count, setCount] = useState(1);
  const [why, setWhy] = useState('');
  const load = () =>
    call(token, '/api/assets/empties')
      .then((d) => {
        setRows(d.rows || []);
        onCount((d.rows || []).length);
        setError('');
      })
      .catch((e) => {
        setRows((r) => r || []);
        setError(e.message);
      });
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  const done = async () => {
    setOpen(null);
    await load();
  };
  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden" data-testid="empties-due">
      <div className="px-4 sm:px-5 py-3 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-bold text-slate-900">Empties due</div>
          <div className="text-xs text-slate-500">New ones were given, the empty ones have not reached the store.</div>
        </div>
        {list.can_manage && (
          <button type="button" onClick={() => setOpen({ kind: 'list' })} className="shrink-0 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50">
            Items that come back
          </button>
        )}
      </div>
      {error && <p className="px-5 pb-3 text-xs text-rose-600">{error}</p>}
      {rows === null ? (
        <p className="px-5 py-4 border-t border-slate-100 text-sm text-slate-500">Loading…</p>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center gap-1.5 text-center px-5 py-10 border-t border-slate-100">
          <Inbox className="w-6 h-6 text-slate-300" />
          <p className="text-xs font-semibold text-slate-500">
            {list.items.length ? 'Nothing due right now.' : list.can_manage ? 'Add the items that come back, such as Toner. Requisitions with them then ask for the empty one.' : 'No item is set to come back yet.'}
          </p>
        </div>
      ) : (
        <ul>
          {rows.map((r) => (
            <li key={r.id} className="px-4 sm:px-5 py-3 border-t border-slate-100 grid md:grid-cols-[1.3fr_1.2fr_1.5fr_auto] gap-x-4 gap-y-1.5 md:items-center text-sm text-slate-700">
              <div className="min-w-0">
                <div className="font-semibold text-slate-900 truncate">{r.employee_name}</div>
                <div className="text-xs text-slate-500 truncate">{[r.employee_code, r.department].filter(Boolean).join(' · ')}</div>
              </div>
              <div className="min-w-0">
                <b className="font-semibold text-slate-900">{r.left}</b> {r.item_name}
                <div className="text-xs text-slate-500">Requisition #{r.requisition_id}</div>
              </div>
              <div className="min-w-0">
                {r.days === 0 ? 'Today' : `${r.days} day${r.days === 1 ? '' : 's'}`}
                {r.sent ? (
                  <div className="text-xs font-semibold text-amber-700">On its way{through(r)}</div>
                ) : (
                  <div className="text-xs text-slate-500">
                    Since {shortDate(r.since)} · {reasonText(r.reason)}
                  </div>
                )}
              </div>
              <div className="flex gap-2 max-md:mt-1">
                <button
                  type="button"
                  onClick={() => {
                    setWhy(r.reason === 'lost' ? 'Lost or thrown away' : '');
                    setOpen({ kind: 'off', row: r });
                  }}
                  className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50"
                >
                  Write off
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBy(rowVia(r));
                    setCount(r.left);
                    setOpen({ kind: 'receive', row: r });
                  }}
                  className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700"
                >
                  Received
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {open?.kind === 'receive' && (
        <Ask
          title="Receive the empty one"
          sub={`${open.row.left} empty ${open.row.item_name}, due from ${open.row.employee_name}.`}
          button="Received"
          onClose={() => setOpen(null)}
          onGo={async () => {
            if (count <= 0) throw new Error('How many did the store get?');
            const p = personProblem(by, 'Brought by');
            if (p) throw new Error(p);
            await call(token, `/api/assets/empties/${open.row.id}/receive`, 'POST', { quantity: count, by: personBody(by) });
            await done();
          }}
        >
          {open.row.left > 1 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-semibold text-slate-800">Received</span>
              <Stepper value={count} max={open.row.left} onChange={setCount} label="Received" />
              <span className="text-[13px] text-slate-500">of {open.row.left}</span>
            </div>
          )}
          <ViaLine token={token} label="Brought by" selfLabel={open.row.employee_name} value={by} onChange={setBy} />
        </Ask>
      )}
      {open?.kind === 'off' && (
        <Ask
          title="Write off the empty one?"
          sub={`${open.row.employee_name} no longer has to return ${open.row.left} empty ${open.row.item_name}, and is told why.`}
          button="Write off"
          danger
          onClose={() => setOpen(null)}
          onGo={async () => {
            if (!why.trim()) throw new Error('Write why it is not coming back.');
            await call(token, `/api/assets/empties/${open.row.id}/write-off`, 'POST', { reason: why.trim() });
            await done();
          }}
        >
          <label className="block text-[13px] font-semibold text-slate-800">
            Reason
            <input value={why} onChange={(e) => setWhy(e.target.value)} maxLength={300} placeholder="Lost or thrown away" className={`${glassInput} mt-1 font-normal`} />
          </label>
        </Ask>
      )}
      {open?.kind === 'list' && <ItemList token={token} list={list} onList={onList} onClose={() => setOpen(null)} />}
    </div>
  );
};

// Each change is saved at once; what the server refuses is put back.
const ItemList: React.FC<{ token: string; list: ReturnItems; onList: (l: ReturnItems) => void; onClose: () => void }> = ({ token, list, onList, onClose }) => {
  const [word, setWord] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (items: ReturnItems['items']) => {
    setBusy(true);
    setError('');
    try {
      const d = await call(token, '/api/assets/return-items', 'PUT', { items });
      onList({ ...list, items: d.items });
      return true;
    } catch (e: any) {
      setError(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <GlassModal title="Items that come back" sub="When a requisition has one of these words, it asks for the empty one." onClose={onClose} busy={busy}>
      {list.items.length > 0 && (
        <ul className="liquid-glass-inset rounded-2xl divide-y divide-slate-300/40">
          {list.items.map((i) => (
            <li key={i.word} className="flex items-center gap-3 pl-3.5 pr-1.5 py-1.5">
              <div className="flex-1 min-w-0 sm:flex sm:items-center sm:justify-between sm:gap-3">
                <span className="block min-w-0 text-sm text-slate-900 break-words">{i.word}</span>
                <label className="shrink-0 py-1 flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                  <input type="checkbox" checked={i.strict} disabled={busy} onChange={(e) => void save(list.items.map((x) => (x === i ? { ...x, strict: e.target.checked } : x)))} className="w-4 h-4 shrink-0 accent-violet-600" />
                  No new one before the empty
                </label>
              </div>
              <button type="button" onClick={() => void save(list.items.filter((x) => x !== i))} disabled={busy} aria-label={`Remove ${i.word}`} className="w-9 h-9 shrink-0 rounded-full flex items-center justify-center text-slate-500 hover:bg-white">
                <X className="w-4 h-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (word.trim() && (await save([...list.items, { word: word.trim(), strict: false }]))) setWord('');
        }}
      >
        <input value={word} onChange={(e) => setWord(e.target.value)} maxLength={60} placeholder="Add an item, e.g. Toner" aria-label="Add an item" className={`${glassInput} flex-1 min-w-0`} />
        <button type="submit" disabled={busy || !word.trim()} className="liquid-glass-button rounded-full px-5 text-sm font-semibold disabled:opacity-50">
          Add
        </button>
      </form>
      <ErrorLine error={error} />
    </GlassModal>
  );
};
