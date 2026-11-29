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

