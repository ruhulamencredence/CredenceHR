/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Reads the ERP's purchase-order export (Reports -> P.O Import, server:
// PoImportRoutes.ts) from the sheet's rows (an array of arrays).
//   - The header row is found by its titles (Order No, Mrf No / MPR No,
//     Material Name …), wherever it is.
//   - A P.O with several items names its project and P.O No only on its
//     first line: they are carried down to the lines under it.
//   - Carrying / loading / discount lines (no MPR No) are counted, not sent.

export interface PoSheetLine {
  line: number;
  project: string;
  poNo: string;
  poDate: string;
  reqNo: string;
  mrfNo: string;
  appNo: string;
  supplier: string;
  material: string;
  brand: string;
  unit: string;
  orderQty: string;
  appQty: string;
  rate: string;
  amount: string;
  receivedQty: string;
  orderRef: string;
  receivedAmount: string;
  billQty: string;
  billAmount: string;
  orderProcess: string;
  orderApproved: string;
  orderPrint: string;
}

const norm = (s: any) => String(s ?? '').toLowerCase().replace(/[^a-z]/g, '');
// Column titles (letters only, lower case) each field is read from.
const TITLES: Record<keyof Omit<PoSheetLine, 'line'>, string[]> = {
  project: ['projectname', 'project'],
  poNo: ['orderno', 'pono', 'purchaseorderno', 'porderno'],
  poDate: ['orderdate', 'podate', 'date'],
  reqNo: ['reqno', 'requisitionno'],
  mrfNo: ['mrfno', 'mprno', 'mprormrfno', 'mrf', 'mpr', 'mprmrfno'],
  appNo: ['appno', 'approvedno', 'appovedno'],
  supplier: ['suppliername', 'suppliersname', 'supplier'],
  material: ['materialname', 'material', 'descriptionofmaterials', 'itemname'],
  brand: ['brandname', 'brand', 'specification'],
  unit: ['unit'],
  orderQty: ['orderqty', 'poqty'],
  appQty: ['appqty', 'approveqty', 'approvedqty'],
  rate: ['apprate', 'rate'],
  amount: ['amount', 'totalamt', 'totalamount'],
  receivedQty: ['reqty', 'receivedqty', 'recqty'],
  // The rest of the ERP's order export (Sl # is only the row's number in that
  // export, so it is not kept).
  orderRef: ['orderref', 'orderreference'],
  receivedAmount: ['reamount', 'receivedamount', 'recamount'],
  billQty: ['billqty'],
  billAmount: ['billamount', 'billamt'],
  orderProcess: ['orderprocess'],
  orderApproved: ['orderapproved'],
  orderPrint: ['orderprint']
};

// The template people can download from the P.O Import page: the column
// titles above, in the ERP export's own wording (each one is read by
// readPoSheet), with a two-item P.O as the example (project and order number
// only on its first line, like the ERP's export) and a "How to fill" sheet.
export const PO_TEMPLATE_HEAD = [
  'Sl #',
  'Project Name',
  'Order No',
  'Suppliers Name',
  'Order Ref',
  'Order Date',
  'Req. No',
  'MRF No',
  'Appoved No',
  'Description of Materials',
  'Brand Name',
  'Unit',
  'Order Qty',
  'Approve Qty',
  'Rate',
  'Total Amt',
  'Re. Qty',
  'Re. Amount',
  'Bill. Qty',
  'Bill. Amount',
  'Order Process',
  'Order Approved',
  'Order Print'
];
export const PO_TEMPLATE_EXAMPLE: (string | number)[][] = [
  [1, 'Example Project', 'PO-0001', 'Example Supplier Ltd', '', '27-Nov-26', 'REQ-001', 'MPR-EXAMPLE-1', 'APP-001', 'Cement', 'Example Brand', 'Bag', 100, 100, 520, 52000, '', '', '', '', 'Example User', '', 'Example User'],
  [2, '', '', 'Example Supplier Ltd', '', '27-Nov-26', 'REQ-001', 'MPR-EXAMPLE-1', 'APP-001', 'MS Rod 10mm', 'NONE', 'Kg', 500, 500, 85, 42500, '', '', '', '', 'Example User', '', 'Example User']
];
export const PO_TEMPLATE_NOTES: string[] = [
  'How to fill the P.O Import sheet',
  'It has the same columns, in the same words, as the ERP\'s purchase order export, so you can also upload that export as it is.',
  'Row 1 holds the column titles (keep them as they are). One row per item of a P.O.',
  'Project Name — the MPR\'s project (the ERP\'s "WIP-CHL-68_" prefix and "(address)" are ignored). Needed on the first row of each P.O; the rows under it may leave it empty.',
  'Order No — the P.O No. Needed on the first row of each P.O; the rows under it may leave it empty. Importing the same P.O again updates it.',
  'MRF No — required; must be the MPR No entered in PEPM. A row with no MRF No (carrying, loading, discount) is counted and left out.',
  'Description of Materials — required; the item as it is in the MPR (case, spaces and word order don\'t matter).',
  'Brand Name — the Specification of the MPR row; it is checked when given. Leave it empty or write NONE to skip the check.',
  'Order Date — e.g. 27-Nov-26, 27-Nov-2026, 2026-11-27 or 27/11/2026.',
  'Suppliers Name, Order Ref, Req. No, Appoved No, Unit, Order Qty, Approve Qty, Rate, Total Amt, Re. Qty, Re. Amount, Bill. Qty, Bill. Amount, Order Process, Order Approved, Order Print — all saved with the P.O line; any of them may be empty.',
  'Sl # is only the row\'s number in the export, so it is not kept.',
  'Delete the two example rows before importing. The page shows what matched and why the rest didn\'t before anything is saved.'
];

export function readPoSheet(rows: any[][]): { lines: PoSheetLine[]; chargeLines: number; error?: string } {
  const headerAt = rows.findIndex((r) => {
    const t = (r || []).map(norm);
    return TITLES.mrfNo.some((k) => t.includes(k)) && TITLES.material.some((k) => t.includes(k)) && TITLES.poNo.some((k) => t.includes(k));
  });
  if (headerAt < 0) return { lines: [], chargeLines: 0, error: 'This sheet has no "Order No", "Mrf No" (or "MPR No") and "Material Name" columns.' };
  const head = rows[headerAt].map(norm);
  const col: Partial<Record<keyof typeof TITLES, number>> = {};
  for (const [field, names] of Object.entries(TITLES) as [keyof typeof TITLES, string[]][]) {
    // The first column whose title is one of these (in the order listed).
    for (const n of names) {
      const i = head.indexOf(n);
      if (i >= 0) {
        col[field] = i;
        break;
      }
    }
  }
  const get = (r: any[], f: keyof typeof TITLES) => (col[f] === undefined ? '' : String(r[col[f]!] ?? '').trim());
  const lines: PoSheetLine[] = [];
  let chargeLines = 0;
  let project = '';
  let poNo = '';
  for (let i = headerAt + 1; i < rows.length; i++) {
    const r = rows[i] || [];
    if (!r.some((c) => String(c ?? '').trim())) continue;
    // A new P.O starts where the project / order number is written.
    if (get(r, 'project')) project = get(r, 'project');
    if (get(r, 'poNo')) poNo = get(r, 'poNo');
    const mrfNo = get(r, 'mrfNo');
    const material = get(r, 'material');
    if (!mrfNo || mrfNo === '-' || !material) {
      if (material) chargeLines++;
      continue;
    }
    lines.push({
      line: i + 1,
      project,
      poNo,
      poDate: get(r, 'poDate'),
      reqNo: get(r, 'reqNo'),
      mrfNo,
      appNo: get(r, 'appNo'),
      supplier: get(r, 'supplier'),
      material,
      brand: get(r, 'brand'),
      unit: get(r, 'unit'),
      orderQty: get(r, 'orderQty'),
      appQty: get(r, 'appQty'),
      rate: get(r, 'rate'),
      amount: get(r, 'amount'),
      receivedQty: get(r, 'receivedQty'),
      orderRef: get(r, 'orderRef'),
      receivedAmount: get(r, 'receivedAmount'),
      billQty: get(r, 'billQty'),
      billAmount: get(r, 'billAmount'),
      orderProcess: get(r, 'orderProcess'),
      orderApproved: get(r, 'orderApproved'),
      orderPrint: get(r, 'orderPrint')
    });
  }
  return { lines, chargeLines };
}
