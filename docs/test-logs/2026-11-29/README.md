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
