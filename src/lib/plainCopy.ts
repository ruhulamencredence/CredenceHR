// Text selected in the app is copied as plain text. The browser otherwise
// also puts the page's own look on the clipboard (white background, font,
// left-aligned), and Google Sheets / Excel paste that over the cell's format.
// Several cells of a table are copied as tab-separated rows, so each lands in
// its own cell. Left alone: editors and inputs, a component that fills the
// clipboard itself, and written content whose formatting matters
// (data-rich-copy: notices, mail signatures; a mail's body is its own iframe).
const tidy = (s: string) => s.replace(/\u00a0/g, ' ');
const elementOf = (n: Node | null) => (n instanceof Element ? n : n?.parentElement || null);

export function selectionAsText(sel: Selection): string {
  const range = sel.getRangeAt(0);
  const table = elementOf(range.commonAncestorContainer)?.closest('table');
  if (table) {
    const rows: string[] = [];
    let cells = 0;
    for (const tr of Array.from(table.rows)) {
      const picked = Array.from(tr.cells).filter((c) => {
        if (!range.intersectsNode(c) || !(c as HTMLElement).offsetParent) return false;
        // A selection that ends at the very start of the next cell doesn't include it.
        const part = document.createRange();
        part.selectNodeContents(c);
        if (range.startContainer !== c && part.comparePoint(range.startContainer, range.startOffset) === 0) part.setStart(range.startContainer, range.startOffset);
        if (range.endContainer !== c && part.comparePoint(range.endContainer, range.endOffset) === 0) part.setEnd(range.endContainer, range.endOffset);
        return !!part.toString().trim() || !c.textContent?.trim();
      });
      if (!picked.length) continue;
      cells += picked.length;
      rows.push(picked.map((c) => tidy((c as HTMLElement).innerText).replace(/\s+/g, ' ').trim()).join('\t'));
    }
    // Part of one cell: just the letters selected.
    if (cells > 1) return rows.join('\n');
  }
  return tidy(sel.toString()).replace(/^\n+|\s+$/g, '');
}

export function installPlainCopy(): void {
  document.addEventListener('copy', (e) => {
    if (e.defaultPrevented || !e.clipboardData) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const t = elementOf(e.target as Node | null);
    if (t && (/^(INPUT|TEXTAREA)$/.test(t.tagName) || (t as HTMLElement).isContentEditable)) return;
    const from = elementOf(sel.getRangeAt(0).commonAncestorContainer);
    if (!from || (from as HTMLElement).isContentEditable || from.closest('[data-rich-copy]')) return;
    const text = selectionAsText(sel);
    if (!text) return;
    e.clipboardData.setData('text/plain', text);
    e.preventDefault();
  });
}
