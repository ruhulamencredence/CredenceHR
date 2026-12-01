# 2026-11-29 — P.O Import: Download template

PEPM Management -> Reports -> P.O Import now has a "Download template" button.
It gives `PO-Import-Template.xlsx`: sheet `P.O` with the ERP export's own column
titles and a two-item example P.O, sheet `How to fill` with what each column is
for. The titles come from the page's own reader (`src/lib/poSheet.ts`), so the
template and the import can't drift apart. No request, no new permission: it holds
no data and sits on a page that already needs the Reports layer `po_import`.

`scripts/po-import-template.cjs` (dev server :3200, Superadmin):

```
PASS P.O Import page has a "Download template" button
PASS the page text points to the template
PASS file name: PO-Import-Template.xlsx
PASS two sheets: P.O / How to fill
PASS row 1 = the ERP export column titles
PASS two example items; the second leaves Project and Order No empty (carried down)
PASS the "How to fill" sheet explains the columns (11 lines)
PASS the page finds the header row of the template
PASS both example lines come back as lines to check ("MPR not in PEPM"), nothing breaks
PASS two lines were read from the template
PASS no page errors []
ALL PASS
```

Screens: `po-import-page.png` (the button), `po-import-template-read.png` (the page reading the
template it just gave).

## P.O Import: the ERP export's real 23 columns

A real export (`PO_29-11-26.xlsx`: 23 columns, 29 rows, 2 "CARRING" lines) read only 15 of its
columns and, because the titles differ from what the reader knew, Suppliers Name, Appoved No,
Approve Qty and Total Amt came back empty (0 of 27 lines); Order Ref, Re. Amount, Bill. Qty,
Bill. Amount, Order Process / Approved / Print were never read, and "29-Nov-26" (two-digit year)
was not understood as a date. Now every column is read (Sl # is only the row's number in the
export, so it is not kept), shown in the check table, and saved on the matched MPR row
(`mpr_po_lines`: new `order_ref`, `received_amount`, `bill_qty`, `bill_amount`, `order_process`,
`order_approved`, `order_print`). The template's titles are the export's own.

`scripts/po-import-real-sheet.cjs` makes MPR rows for a few of the sheet's lines, uploads the file
through the page, saves, and compares every saved column with the sheet (and removes its test rows).
It builds a sample with the export's titles and shape (made-up values) when no file is given;
`PO_FILE=/path/to/export.xlsx` runs a real export. The real file itself is not kept here.

Sample sheet:

```
PASS the file has all 23 titles of the ERP export
sheet: 7 rows, 6 item lines, 5 MPR rows made for them
PASS the check table shows every column of the sheet
PASS the header row is found
PASS 5 lines matched the MPR rows made for them
PASS Suppliers Name and Appoved No are on the table rows (they were empty before)
PASS Save: Saved: 5 new P.O on MPR rows. 1 line(s) didn't match and were left out.
PASS every column of 5 lines is saved as the sheet has it (5 identical)
PASS the Order Date "29-Nov-26" (two-digit year) is saved on every line
PASS no page errors []
ALL PASS
```

The real export (27 item lines, MPR rows made for 5 of them, the other 22 correctly "MPR not in PEPM"):

```
PASS the file has all 23 titles of the ERP export
sheet: 29 rows, 27 item lines, 5 MPR rows made for them
PASS the check table shows every column of the sheet
PASS the header row is found
PASS 5 lines matched the MPR rows made for them
PASS Suppliers Name and Appoved No are on the table rows (they were empty before)
PASS Save: Saved: 5 new P.O on MPR rows. 22 line(s) didn't match and were left out.
PASS every column of 5 lines is saved as the sheet has it (5 identical)
PASS the Order Date "29-Nov-26" (two-digit year) is saved on every line
PASS no page errors []
ALL PASS
```

Screen: `po-import-real-preview.png`.


## Dispatch popup, Qty from the P.O's Order Qty, Challan / Vehicle at receipt

`scripts/dispatch-challan-at-receive.cjs` (dev server :3200, Superadmin; rows made and removed):

```
PASS E: 150 sent on its P.O earlier (201)
PASS the popup has no P.O-Number (all lines), Challan No, Vehicle No or shared Supplier
PASS Dispatch date and Note (optional) are there
PASS Dispatch date and Note sit on one row
PASS the popup says the project fills Challan No and Vehicle No
PASS Supplier, Rate and P.O-Number of the line still come from the imported P.O
PASS Sylhet Sand: Qty sent 200 — P.O Order Qty (200), not what is left (600)
PASS A is dispatched from the popup: 200.00|ABC Star International|POR-A|-|- (no challan / vehicle)
PASS Cement Bag: Qty sent 80 — a second item: its own P.O Order Qty (80)
PASS No-PO Item: Qty sent 50 — no imported P.O: what is left (50)
PASS Capped Item: Qty sent 300 — P.O Order Qty 500 is more than what is left: capped at 300
PASS Partly Sent Item: Qty sent 50 — P.O Order Qty 200 less 150 already sent on it: 50
PASS B and C are dispatched (201)
PASS a challan / vehicle sent along with a dispatch is not saved
PASS the sheet has no Challan No / Vehicle No columns: SL | M-Date | Project Name | Items | Specification | Qty | Unit | MRF | Suppliers Name | Rate | Delivery Date | P.O-Number | Dispatch Qty | Dispatch Date | Row ID
PASS the sheet: Dispatch Qty left blank with P.O POR-F typed gives that P.O's Order Qty (120), not what is left (400)
PASS On the way: "Receive a whole P.O." (grouped by P.O only, no challan yet)
PASS the delivery form has Challan No * and Vehicle No * (no "Truck No")
PASS without a Challan No the button stays off
PASS with Challan No and Vehicle No it turns on
PASS both items of the truck are received with the same Challan No and Vehicle No: 86:received:CH-4821:11-2345 87:received:CH-4821:11-2345
PASS single item: without a Challan No Confirm stays off
PASS the single item is received with its Challan No and Vehicle No
PASS the server refuses a receipt without a Challan No: Enter the challan number.
PASS and a Vehicle No with letters: Vehicle No can only have numbers (e.g. 11-2345).
PASS the row's history (Purchase) shows Challan CH-4821 and Vehicle 11-2345
PASS no page errors []
ALL PASS
```

Screens: `dispatch-popup-new.png`, `receive-popup-new.png`.
The test also caught a bug in the first version of the change: the downloaded Excel sheet's rows
had one empty cell too many, so "Row ID" sat one column away from its heading.

## Material received: P.O No, Van / Truck, Remarks when the date / time is changed

`scripts/receive-vehicle-date-remarks.cjs` (dev server :3200, Superadmin; rows made and removed;
the time checks are skipped in the first 20 minutes after midnight):

```
PASS P.O No is there, filled from the dispatch (POR-X), and read only
PASS it is marked "automatic · from the dispatch"
PASS Van or Truck not chosen: Confirm stays off
PASS Truck chosen: "Truck No *" appears
PASS …and Confirm stays off until the number is typed
PASS with the truck number Confirm turns on (date and time untouched: no remark needed)
PASS a receiving date other than today: "Changed from today — a remark is needed"
PASS …Remarks becomes (needed) and Confirm stays off
PASS with a remark Confirm turns on
PASS X is saved: received|2026-11-28|truck|11-2345|Truck came last night
PASS Van chosen: no Truck No field ("A van needs no number")
PASS …and Confirm is on without a number
PASS a time edited to 20 minutes ago: remark needed, Confirm off
PASS a time within 10 minutes of now: no remark needed
PASS Y is saved as a Van with no truck number: received|van|-|Entered later
PASS the whole-delivery form has the P.O No too (POR-G)
PASS Van, nothing changed: Receive is on
PASS a changed date: a shared Remarks is needed, Receive is off
PASS with the remark Receive turns on
PASS both items are saved with the date, the Van and the remark: received|2026-11-28|van|Came last night ; received|2026-11-28|van|Came last night
PASS no Van / Truck: refused — Pick Van or Truck.
PASS Truck without a number: refused — Enter the truck number.
PASS a date other than today without a remark: refused — The receiving date / time was changed — say why in Remarks.
PASS an edited time 30 minutes ago without a remark: refused — The receiving date / time was changed — say why in Remarks.
PASS a Van with nothing changed is accepted (200)
PASS a number sent with a Van is not kept
PASS X's history: Truck 11-2345 and "Date / time changed"
PASS Y's history: Van
PASS no page errors []
ALL PASS
```

`scripts/dispatch-challan-at-receive.cjs` was adapted to the Van / Truck buttons and passes again.
Screens: `receive-date-changed.png`, `receive-van.png`.
