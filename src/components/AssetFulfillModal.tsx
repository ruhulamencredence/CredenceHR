/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Fulfill / Hand Over form for an Asset Requisition. Opens with one line per
// item the employee requested (prefilled name/quantity/unit); the fulfiller
// types what was actually handed over — Serial No, Asset Tag and a note are
// optional. There's no picking from inventory: each line becomes the
// employee's My Asset entry, where they Accept & Acknowledge it or report an
// issue. Only the requested items can be handed over — a line can be removed
// or its quantity lowered, but no extra line added or quantity raised (the
// API checks the same).
//
// mode 'fulfill'  -> POST /api/assets/requisitions/:id/fulfill (already Approved)
// mode 'approve'  -> PUT  /api/assets/requisitions/:id/approve-and-fulfill
//                    (the Template's Asset Fulfiller Layer on Pending Approvals)

import { UnitPicker } from './UnitPicker';
import React, { useState } from 'react';
import { X, Trash2, PackageCheck } from 'lucide-react';
import { apiUrl } from '../lib/api';
import { useBackButtonClose } from '../lib/useBackButtonClose';
import { Spinner } from './Spinner';
import { EmptyInfo, ViaLine, emptyExpected, viaOf } from './AssetEmpties';
import { PersonPicker, PersonValue, SELF_PERSON, personBody, personProblem } from './AssetHandover';

export interface RequestedItem extends EmptyInfo {
  item_name: string;
  purpose?: string | null;
  unit?: string | null;
  quantity?: number | string | null;
}

interface Line {
  item_name: string;
  quantity: string;
  unit: string;
  serial_number: string;
  asset_tag: string;
  note: string;
  requested?: string;
  // The requested item's name ("Laptop") — saved as the handed-over item's
  // category, so "Dell Latitude 5440" reads as a Laptop in My Asset.
  category?: string;
  // Which requested item this line hands over, and its requested quantity.
  requested_index: number;
  max_quantity: number | null;
  // An item that comes back empty: what was promised, and how many the store got.
  source: RequestedItem;
  empty_received: string;
}

interface AssetFulfillModalProps {
  token: string;
  requisitionId: number;
  mode: 'fulfill' | 'approve';
  requesterName?: string | null;
  items: RequestedItem[];
  onClose: () => void;
  onDone: () => void;
}

// An input that fills its table cell, the cell border doing the framing.
const cellInput =
  'w-full min-w-0 text-[11px] px-1.5 py-1.5 bg-transparent border-0 focus:ring-2 focus:ring-inset focus:ring-blue-600 focus:outline-none placeholder:text-slate-300';

const inputClass =
  'w-full text-xs px-2.5 py-2 bg-white border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none';

export function AssetFulfillModal({ token, requisitionId, mode, requesterName, items, onClose, onDone }: AssetFulfillModalProps) {
  useBackButtonClose(true, onClose);
  const [lines, setLines] = useState<Line[]>(() =>
    (items.length > 0 ? items : [{ item_name: '' }]).map((it: RequestedItem, i) => ({
      item_name: it.item_name || '',
      quantity: it.quantity != null && it.quantity !== '' ? String(Number(it.quantity)) : '1',
      unit: it.unit || 'pcs',
      serial_number: '',
      asset_tag: '',
      note: '',
      category: it.item_name || undefined,
      requested_index: i,
      source: it,
      empty_received: String(Math.min(Number(it.empty_promised) || 0, emptyExpected(it, Number(it.quantity ?? 1)))),
      max_quantity: it.quantity != null && it.quantity !== '' && Number(it.quantity) > 0 ? Number(it.quantity) : null,
      requested: it.item_name ? `${it.item_name} × ${Number(it.quantity ?? 1)} ${it.unit || 'pcs'}${it.purpose ? ` — ${it.purpose}` : ''}` : undefined
    }))
  );
  const [condition, setCondition] = useState<'new' | 'good'>('good');
  const [remarks, setRemarks] = useState('');
  // Who actually took the items: the requester, or someone on their behalf.
  const [handedTo, setHandedTo] = useState<PersonValue>(SELF_PERSON);
  const [handedAt, setHandedAt] = useState(() => {
    const d = new Date(Date.now() - new Date().getTimezoneOffset() * 60e3);
    return d.toISOString().slice(0, 16);
  });
  const expected = (l: Line) => emptyExpected(l.source, Number(l.quantity) || 0);
  const emptyInput = (l: Line, idx: number) => (
    <>
      <input
        type="number"
        min={0}
        max={expected(l)}
        step="any"
        value={l.empty_received}
        onChange={(e) => update(idx, { empty_received: e.target.value })}
        aria-label={`Empty ${l.source.item_name} received`}
        className="w-12 max-sm:w-16 text-[11px] max-sm:text-sm px-1.5 py-1 max-sm:py-1.5 bg-white border border-slate-300 rounded-md text-right tabular-nums focus:ring-2 focus:ring-blue-600 focus:outline-none"
      />{' '}
      of {expected(l)}
    </>
  );
  const askEmpty = lines.some((l) => l.source.empty_word);
  const [emptyBy, setEmptyBy] = useState<PersonValue>(() => viaOf(items.find((it) => it.empty_word && Number(it.empty_promised) > 0)));
  const anyEmpty = lines.some((l) => expected(l) > 0 && Number(l.empty_received) > 0);
  const stillDue = lines
    .map((l) => ({ name: l.source.item_name, strict: l.source.empty_strict, n: Math.round((expected(l) - (Number(l.empty_received) || 0)) * 100) / 100 }))
    .filter((d) => d.n > 0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const update = (idx: number, patch: Partial<Line>) => setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));

  const submit = async () => {
    setError(null);
    for (const [i, l] of lines.entries()) {
      if (!l.item_name.trim()) return setError(`Item #${i + 1}: type what you're handing over.`);
      if (!(Number(l.quantity) > 0)) return setError(`Item #${i + 1}: quantity must be greater than 0.`);
      if (l.max_quantity != null && Number(l.quantity) > l.max_quantity) {
        return setError(`Item #${i + 1}: at most ${l.max_quantity} ${l.unit || 'pcs'} were requested.`);
      }
      const back = expected(l);
      if (back > 0 && !(Number(l.empty_received) >= 0 && Number(l.empty_received) <= back)) {
        return setError(`Item #${i + 1}: empty ones received must be between 0 and ${back}.`);
      }
      if (l.source.empty_strict && Number(l.empty_received) < back) {
        return setError(`Item #${i + 1}: ${l.source.item_name} is given only when the empty ones are back.`);
      }
    }
    const who = personProblem(handedTo, 'Handed over to');
    if (who) return setError(who);
    const by = anyEmpty ? personProblem(emptyBy, 'Empty brought by') : null;
    if (by) return setError(by);
    setSaving(true);
    try {
      const url =
        mode === 'approve'
          ? `/api/assets/requisitions/${requisitionId}/approve-and-fulfill`
          : `/api/assets/requisitions/${requisitionId}/fulfill`;
      const res = await fetch(apiUrl(url), {
        method: mode === 'approve' ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          condition_on_assign: condition,
          remarks: remarks.trim() || undefined,
          handed_to: personBody(handedTo),
          handed_over_at: handedAt ? new Date(handedAt).toISOString() : undefined,
          empty_by: anyEmpty ? personBody(emptyBy) : undefined,
          items: lines.map((l) => ({
            item_name: l.item_name.trim(),
            requested_index: l.requested_index,
            empty_received: expected(l) > 0 ? Number(l.empty_received) || 0 : undefined,
            quantity: Number(l.quantity),
            unit: l.unit.trim() || 'pcs',
            serial_number: l.serial_number.trim() || undefined,
            asset_tag: l.asset_tag.trim() || undefined,
            note: l.note.trim() || undefined,
            category: l.category || undefined
          }))
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not fulfill this requisition.');
      onDone();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 liquid-glass-backdrop flex items-center justify-center p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div className="liquid-glass liquid-glass-in rounded-[32px] w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="px-5 pt-5 pb-3 flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-full bg-emerald-50 flex items-center justify-center shrink-0">
              <PackageCheck className="w-4.5 h-4.5 text-emerald-600" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">Fulfill & Hand Over — Requisition #{requisitionId}</h2>
              <p className="text-xs text-slate-500">
                {requesterName ? `For ${requesterName}. ` : ''}Type what you're handing over; they'll confirm it in My Asset.
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} disabled={saving} className="liquid-glass-chip p-1.5 rounded-full text-slate-600 hover:text-slate-900" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {error && <div className="rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs px-3.5 py-2.5">{error}</div>}

          {/* Same look as the PEPM report table: bordered cells, blue header. */}
          <div className="overflow-x-auto border border-slate-200 rounded-lg bg-white">
            <table className="w-full min-w-[860px] border-collapse text-[11px] leading-snug">
              <thead className="bg-blue-50">
                <tr>
                  <th className="px-1.5 py-2 border border-slate-200 font-semibold text-slate-700 text-right w-8">Sl</th>
                  <th className="px-1.5 py-2 border border-slate-200 font-semibold text-slate-700 text-left w-[18%]">Requested</th>
                  <th className="px-1.5 py-2 border border-slate-200 font-semibold text-slate-700 text-left w-[20%]">Item handed over *</th>
                  <th className="px-1.5 py-2 border border-slate-200 font-semibold text-slate-700 text-right w-16">Qty *</th>
                  <th className="px-1.5 py-2 border border-slate-200 font-semibold text-slate-700 text-left w-16">Unit</th>
                  {askEmpty && <th className="px-1.5 py-2 border border-slate-200 font-semibold text-slate-700 text-left w-28 max-sm:hidden">Empty received</th>}
                  <th className="px-1.5 py-2 border border-slate-200 font-semibold text-slate-700 text-left">Serial No</th>
                  <th className="px-1.5 py-2 border border-slate-200 font-semibold text-slate-700 text-left">Asset Tag</th>
                  <th className="px-1.5 py-2 border border-slate-200 font-semibold text-slate-700 text-left">Note</th>
                  <th className="px-1.5 py-2 border border-slate-200 font-semibold text-slate-700 text-center w-10"></th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l, idx) => (
                  <tr key={idx} className="odd:bg-white even:bg-slate-50/70 hover:bg-blue-50/50 transition-colors">
                    <td className="px-1.5 py-1.5 border border-slate-200 align-top text-right text-slate-500 tabular-nums">{idx + 1}.</td>
                    <td className="px-1.5 py-1.5 border border-slate-200 align-top text-slate-700">
                      <div className="line-clamp-2 break-words" title={l.requested}>{l.requested || '—'}</div>
                    </td>
                    <td className="p-0 border border-slate-200 align-top">
                      <input value={l.item_name} onChange={(e) => update(idx, { item_name: e.target.value })} placeholder="e.g. Dell Latitude 5440" className={cellInput} />
                    </td>
                    <td className="p-0 border border-slate-200 align-top">
                      <input
                        type="number"
                        min={0}
                        max={l.max_quantity ?? undefined}
                        step="any"
                        value={l.quantity}
                        onChange={(e) => update(idx, { quantity: e.target.value })}
                        className={`${cellInput} text-right tabular-nums`}
                      />
                    </td>
                    <td className="p-0 border border-slate-200 align-top">
                      <UnitPicker value={l.unit} onChange={(unit) => update(idx, { unit })} className={cellInput} />
                    </td>
                    {askEmpty && (
                      <td className="px-1.5 py-1 border border-slate-200 align-top whitespace-nowrap max-sm:hidden">
                        {expected(l) > 0 ? (
                          emptyInput(l, idx)
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                    )}
                    <td className="p-0 border border-slate-200 align-top">
                      <input value={l.serial_number} onChange={(e) => update(idx, { serial_number: e.target.value })} placeholder="Optional" className={cellInput} />
                    </td>
                    <td className="p-0 border border-slate-200 align-top">
                      <input value={l.asset_tag} onChange={(e) => update(idx, { asset_tag: e.target.value })} placeholder="Auto if blank" className={cellInput} />
                    </td>
                    <td className="p-0 border border-slate-200 align-top">
                      <input value={l.note} onChange={(e) => update(idx, { note: e.target.value })} placeholder="Brand, condition…" className={cellInput} />
                    </td>
                    <td className="px-1 py-1 border border-slate-200 align-top text-center">
                      {lines.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1 text-slate-400 hover:text-rose-600 rounded"
                          title="Remove this line"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {askEmpty && (stillDue.length > 0 || anyEmpty) && (
            <div className="space-y-2" data-testid="empty-handover">
              {/* On a phone the table scrolls sideways, so the count is asked here. */}
              {lines.map((l, idx) =>
                expected(l) > 0 ? (
                  <div key={idx} className="sm:hidden flex items-center justify-between gap-3 text-[13px]">
                    <span className="min-w-0 font-semibold text-slate-800">Empty {l.source.item_name} received</span>
                    <span className="shrink-0">{emptyInput(l, idx)}</span>
                  </div>
                ) : null
              )}
              <p className="text-[13px]">
                {stillDue.length ? (
                  <>
                    <span className="font-semibold text-amber-700">
                      {stillDue.map((d) => `${d.n} empty ${d.name}`).join(', ')} still due from {requesterName || 'the requester'}.
                    </span>{' '}
                    <span className="text-slate-500">{stillDue.some((d) => d.strict) ? 'No new one is given before it is back.' : 'They are reminded until the store gets it.'}</span>
                  </>
                ) : (
                  <span className="font-semibold text-emerald-700">All empty ones received.</span>
                )}
              </p>
              {anyEmpty && <ViaLine token={token} label="Empty brought by" selfLabel={requesterName || 'The requester'} value={emptyBy} onChange={setEmptyBy} />}
            </div>
          )}

          <p className="text-[11px] text-slate-400">Only the requested items can be handed over — remove a line or lower its quantity if something isn't given.</p>

          <div className="grid md:grid-cols-2 gap-3">
            <div className="liquid-glass-inset rounded-2xl p-3">
              <span className="block text-[11px] font-semibold text-slate-600 mb-1.5">Handed over to</span>
              <PersonPicker
                token={token}
                value={handedTo}
                onChange={setHandedTo}
                selfLabel={`${requesterName || 'The requester'} — in person`}
                otherLabel="Someone else on their behalf"
                pickLabel="Who received it"
              />
            </div>
            <div className="space-y-3">
            <label className="block">
              <span className="block text-[10px] font-semibold text-slate-500 mb-0.5">Handed over on</span>
              <input
                type="datetime-local"
                value={handedAt}
                max={new Date(Date.now() - new Date().getTimezoneOffset() * 60e3).toISOString().slice(0, 16)}
                onChange={(e) => setHandedAt(e.target.value)}
                className={inputClass}
                aria-label="Handed over on"
              />
            </label>
            <label className="block">
              <span className="block text-[10px] font-semibold text-slate-500 mb-0.5">Condition</span>
              <select value={condition} onChange={(e) => setCondition(e.target.value as 'new' | 'good')} className={inputClass}>
                <option value="new">New</option>
                <option value="good">Good</option>
              </select>
            </label>
            {mode === 'approve' && (
              <label className="block">
                <span className="block text-[10px] font-semibold text-slate-500 mb-0.5">Remarks (optional)</span>
                <input value={remarks} onChange={(e) => setRemarks(e.target.value)} className={inputClass} />
              </label>
            )}
            </div>
          </div>
        </div>

        <div className="px-5 py-3 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={saving} className="liquid-glass-chip px-4 py-2 text-sm font-semibold rounded-full text-slate-700">
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={saving}
            className="liquid-glass-button flex items-center gap-1.5 px-5 py-2 text-sm font-semibold rounded-full disabled:opacity-50"
          >
            {saving ? <Spinner size={14} /> : <PackageCheck className="w-4 h-4" />} Fulfill & Hand Over
          </button>
        </div>
      </div>
    </div>
  );
}
