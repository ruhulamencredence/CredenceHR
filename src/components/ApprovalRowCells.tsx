// Approve Application -> "One row" view: the request's own details, laid out
// as a few columns per kind of request. Everything the details popup shows
// (GET /api/approval-details — the same call, the same access check) lands
// in one of the columns: a field this list doesn't name goes into the last
// column, so nothing is left out. Bill Claims add their bills and Check
// In/Outs from the queue row itself (claim_items / claim_refs).
import React, { useEffect, useState } from 'react';
import { apiUrl } from '../lib/api';

export interface RowDetails {
  fields: { label: string; value: string }[];
  table: { columns: string[]; rows: string[][] } | null;
  attachments: { label: string; file?: number }[];
  locations: { label: string }[];
}

// A column: its heading and the details-field labels it shows ("^X" = any
// label starting with X). `table` puts the details table in this column.
export interface RowCol {
  title: string;
  labels?: string[];
  table?: boolean;
  // Filled by the page itself (Bill Claim lines / Check In-Outs / amount).
  slot?: 'bill_lines' | 'claim_refs' | 'amount';
}

const LEAVE: RowCol[] = [
  { title: 'Leave & dates', labels: ['Leave type', 'Days', 'From', 'To', 'Half day', 'Continuous', 'Prefix / suffix holidays', 'Abroad'] },
  { title: 'Purpose & this year', labels: ['Purpose', 'Applied on', '^Approved '] },
  { title: 'Reliever · remarks', labels: ['Reliever', "Reliever's note", 'Remarks'] }
];

export const ROW_COLS: Record<string, RowCol[]> = {
  leave: LEAVE,
  // Date and notes last: fields no column names land there (never in Amount).
  bill_claim: [
    { title: 'Bill lines', slot: 'bill_lines' },
    { title: 'Check In / Out', slot: 'claim_refs' },
    { title: 'Amount', slot: 'amount', labels: ['Amount claimed', 'Approved amount (so far)'] },
    { title: 'Date · notes', labels: ['Claim date', 'Period', 'Category', 'Description', 'Filed by', 'Returned for edit', 'Version'] }
  ],
  // A Bill Claim seen from outside the queue (Admin Dashboard): its bills
  // come from the details table, the amount from the details fields.
  bill_claim_view: [
    { title: 'Bill lines', table: true },
    { title: 'Amount', labels: ['Amount claimed', 'Approved amount (so far)'] },
    { title: 'Date · notes', labels: ['Claim date', 'Period', 'Category', 'Description', 'Filed by', 'Returned for edit', 'Version'] }
  ],
  attendance_correction: [
    { title: 'Date · project', labels: ['Date', 'Project', 'Office machine that day'] },
    { title: 'Before → asked for', table: true },
    { title: 'Place', labels: ['Check in was off site', 'Check in place', 'Check in distance', 'Check in GPS accuracy', 'Check out was off site', 'Check out place', 'Check out distance', 'Check out GPS accuracy'] },
    { title: 'Reason · note', labels: ['Reason', 'Note'] }
  ],
  attendance: [
    { title: 'Date · project', labels: ['Date', 'Project'] },
    { title: 'Check in', labels: ['Checked in', 'Check in place', 'Check in distance', 'Check in GPS accuracy', 'Check in note'] },
    { title: 'Check out', labels: ['Checked out', 'Check out place', 'Check out distance', 'Check out GPS accuracy', 'Check out note'] }
  ],
  claim: [
    { title: 'Purpose', labels: ['Purpose'] },
    { title: 'Check in / out', labels: ['Checked in', 'Check in note', 'Checked out', 'Check out note'] },
    { title: 'Distance', labels: ['Distance'] }
  ],
  asset_requisition: [
    { title: 'Category · urgency', labels: ['Category', 'Urgency'] },
    { title: 'Items', table: true },
    { title: 'Needed by · reason', labels: ['Needed by', 'Reason'] }
  ],
  vehicle_requisition: [
    { title: 'Date · time', labels: ['Date', 'Start time', 'Estimated time', 'Expected back'] },
    { title: 'From → to', labels: ['From', 'To'] },
    { title: 'Purpose', labels: ['Purpose', 'Self drive'] },
    { title: 'Vehicle · driver', labels: ['Vehicle', 'Driver'] }
  ],
  mobile_limit_request: [
    { title: 'SIM', labels: ['SIM'] },
    { title: 'Limit', labels: ['Current limit', 'Asked limit'] },
    { title: 'For · reason', labels: ['For', 'Reason'] }
  ],
  advance_request: [
    { title: 'Kind · for', labels: ['Kind', 'For employee'] },
    { title: 'Amount', labels: ['Amount', 'Monthly installment', 'Installments', 'Start month'] },
    { title: 'Reason', labels: ['Reason'] }
  ],
  hr_action: [
    { title: 'Employee · effective', labels: ['Employee', 'Effective date'] },
    { title: 'What changes', table: true },
    { title: 'Reason · remarks', labels: ['Reason', 'Remarks'] }
  ],
  exit_clearance: [
    { title: 'Exit', labels: ['Exit type', 'Notice date', 'Last working day'] },
    { title: 'Your item', labels: ['Your item'] },
    { title: 'Clearance', table: true },
    { title: 'Reason', labels: ['Reason'] }
  ]
};
export const colsFor = (typeKey: string): RowCol[] => ROW_COLS[typeKey] || [{ title: 'Details', labels: [] }];

const matches = (label: string, wanted: string[] = []) => wanted.some((w) => (w.startsWith('^') ? label.startsWith(w.slice(1)) : label === w));

// One details call per row, the same one the details popup makes.
export function useRowDetails(token: string, type: string, id: number) {
  const [data, setData] = useState<RowDetails | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch(apiUrl(`/api/approval-details?type=${encodeURIComponent(type)}&id=${id}`), { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => alive && setData(d))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [token, type, id]);
  return { data, failed };
}

const Line: React.FC<{ label: string; value: string; first?: boolean }> = ({ label, value, first }) => (
  <span className="inline-block align-top leading-snug mr-2.5">
    <span className="text-[10.5px] text-slate-400 mr-1">{label}</span>
    <span className={first ? 'font-semibold text-slate-900' : 'text-slate-700'}>{value}</span>
  </span>
);

// The details table in a few short lines: "Check in: 09:20 → 08:55".
const TableLines: React.FC<{ table: RowDetails['table'] }> = ({ table }) => {
  if (!table || !table.rows.length) return <span className="text-slate-300">—</span>;
  const arrow = table.columns.some((c) => /before|now/i.test(c));
  return (
    <div className="space-y-0.5">
      {table.rows.map((r, i) => (
        <div key={i} className="leading-snug">
          {arrow ? (
            <>
              <span className="text-slate-500">{r[0]}:</span> <span className="text-slate-400">{r[1]}</span> → <b className="text-slate-900">{r[2]}</b>
            </>
          ) : (
            <span className="inline-block px-1.5 py-0.5 rounded-md bg-slate-50 border border-slate-200 font-semibold text-slate-800">{r.filter((x) => x && x !== '—').join(' · ')}</span>
          )}
        </div>
      ))}
    </div>
  );
};

// The detail <td>s for one row. `slots` fills the page-owned columns.
export const RowDetailCells: React.FC<{
  token: string;
  type: string;
  id: number;
  typeKey: string;
  slots?: Partial<Record<NonNullable<RowCol['slot']>, React.ReactNode>>;
  onOpen: () => void;
}> = ({ token, type, id, typeKey, slots = {}, onOpen }) => {
  const { data, failed } = useRowDetails(token, type, id);
  const cols = colsFor(typeKey);
  if (!data)
    return (
      <>
        {cols.map((c, i) => (
          <td key={i} className="px-2.5 py-2 text-[11px] text-slate-300 align-top">{failed ? '—' : '…'}</td>
        ))}
      </>
    );
  const fields = data.fields.filter((f) => f.label !== 'Status' && f.value);
  const used = new Set<number>();
  const per = cols.map((c) =>
    fields.filter((f, i) => {
      if (used.has(i) || !matches(f.label, c.labels)) return false;
      used.add(i);
      return true;
    })
  );
  // Whatever no column names goes into the last one.
  const rest = fields.filter((_, i) => !used.has(i));
  return (
    <>
      {cols.map((c, ci) => {
        const last = ci === cols.length - 1;
        const fs = last ? [...per[ci], ...rest] : per[ci];
        return (
          <td key={ci} className={`px-2.5 py-2 text-[11.5px] align-top ${c.slot === 'claim_refs' ? 'min-w-[230px] max-w-[300px]' : c.slot === 'amount' ? 'min-w-[120px]' : 'min-w-[140px] max-w-[280px]'}`}>
            {c.slot && slots[c.slot]}
            {c.table && <TableLines table={data.table} />}
            {!(c.slot === 'amount') && fs.map((f, i) => <Line key={i} label={f.label} value={f.value} first={i === 0 && !c.slot && !c.table} />)}
            {last && (data.attachments.length > 0 || data.locations.length > 0) && (
              <button type="button" onClick={onOpen} className="block mt-1 text-[11px] font-semibold text-blue-600 hover:underline">
                {[data.attachments.length ? `📎 ${data.attachments.length} file${data.attachments.length === 1 ? '' : 's'}` : '', data.locations.length ? '📍 map' : ''].filter(Boolean).join(' · ')}
              </button>
            )}
            {!c.slot && !c.table && fs.length === 0 && !(last && (data.attachments.length || data.locations.length)) && <span className="text-slate-300">—</span>}
          </td>
        );
      })}
    </>
  );
};
