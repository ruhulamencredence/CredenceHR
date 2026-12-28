/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat -> Calendar -> Print the month: the schedule on one page, in the layout of the notice HR hangs up.
// Built in a hidden sandboxed frame without scripts, like a mail's print (mail/printMail.ts).

import { Capacitor } from '@capacitor/core';
import { type CalendarMonth, type CalendarSheet, MONTHS, type Signed, WEEK, monthTitle, shortDate, time12, weeksOf } from './meetingCalendar';

// The phone app's web view has no print window.
export const canPrintHere = (): boolean => !Capacitor.isNativePlatform() && typeof window.print === 'function';

const esc = (s: string) => (s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

// No page margin of its own: the browser then has no room for its date and address lines.
const PAGE = { width: 1122, height: 793, margin: 42 }; // A4 landscape at 96 dpi
const CSS = `
  @page { size: A4 landscape; margin: 0; }
  html, body { margin: 0; } main { box-sizing: border-box; padding: ${PAGE.margin}px; font: 12px/1.35 "Segoe UI", Roboto, "Noto Sans Bengali", Arial, sans-serif; color: #111827; }
  h1 { font-size: 18px; margin: 0 0 2px; } h2 { font-size: 12px; margin: 10px 0 2px; } p { margin: 0; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; margin: 10px 0; }
  th, td { border: 1px solid #475569; text-align: center; padding: 4px; vertical-align: middle; overflow-wrap: anywhere; }
  tr { break-inside: avoid; }
  .dates td { font-weight: 700; padding: 1px; background: #eef1f5; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .day td { height: 34px; } .day div + div { border-top: 1px dashed #475569; margin-top: 3px; padding-top: 3px; }
  .day b { display: block; font-weight: 600; } .off { color: #475569; }
  ol { margin: 0; padding-left: 18px; }
  .depts { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px 14px; text-align: center; }
  .depts div { display: flex; flex-direction: column; min-width: 0; } .depts span { min-height: 30px; display: flex; flex-direction: column; justify-content: flex-end; font-size: 10.5px; line-height: 1.3; }
  .depts b { border-top: 1px solid #64748b; padding-top: 2px; font-weight: 600; font-size: 11px; overflow-wrap: anywhere; }
  .sign { display: flex; justify-content: space-between; margin-top: 12px; text-align: center; } .sign > div { width: 230px; }
  .sign i { display: flex; height: 42px; align-items: flex-end; justify-content: center; } .sign img { max-height: 42px; max-width: 180px; }
  .sign p { border-top: 1px solid #111827; padding-top: 3px; }
`;

let last: HTMLIFrameElement | null = null;

const signed = (s: Signed | null, label: string) =>
  `<div><i>${s?.signature?.startsWith('data:image/png;base64,') ? `<img src="${esc(s.signature)}" alt="">` : ''}</i><p>${s ? `<b>${esc(s.name)}</b><br>${s.title ? `${esc(s.title)}<br>` : ''}` : ''}${label}${s?.on ? `, ${shortDate(s.on, true)}` : ''}</p></div>`;

export function calendarHtml(c: CalendarMonth, sheet: CalendarSheet): string {
  const live = c.meetings.filter((m) => !m.cancelled);
  // The time most meetings share is said once below; the others carry their own.
  const often = new Map<string, number>();
  for (const m of live) often.set(m.start, (often.get(m.start) || 0) + 1);
  const usual = [...often].sort((a, b) => b[1] - a[1])[0]?.[0];
  const day = (d: string | null) => {
    if (!d) return '<td></td>';
    const list = live.filter((m) => m.date === d);
    if (!list.length) return `<td class="off">${esc(c.holidays[d] || '')}</td>`;
    return `<td>${list.map((m) => `<div><b>${esc(m.title)}</b>${m.start === usual ? '' : `${time12(m.start)}<br>`}${esc(m.place)}</div>`).join('')}</td>`;
  };
  const issued = sheet.approved?.on || sheet.prepared?.on || c.today;
  const date = `${+issued.slice(8, 10)} ${MONTHS[+issued.slice(5, 7) - 1]} ${issued.slice(0, 4)}`;
  // Said once: by the notes when they mention that time, else by a line of its own.
  const said = !usual || sheet.notes.some((n) => n.includes(time12(usual).slice(0, -3)));
  const notes = [...sheet.notes.map(esc), ...(said ? [] : [`Meetings start at ${time12(usual!)} unless another time is shown.`])];
  return `<h1>Monthly Meeting Schedule for ${monthTitle(c.month)}</h1><p>Date: ${date}</p><table><tr>${WEEK.map((w) => `<th>${w}</th>`).join('')}</tr>${weeksOf(c.month)
    .map((w) => `<tr class="dates">${w.map((d) => `<td>${d ? +d.slice(8, 10) : ''}</td>`).join('')}</tr><tr class="day">${w.map(day).join('')}</tr>`)
    .join('')}</table>${notes.length ? `<h2>Notes</h2><ol>${notes.map((n) => `<li>${n}</li>`).join('')}</ol>` : ''}${
    sheet.departments.length ? `<h2>Departmental acknowledgement</h2><div class="depts">${sheet.departments.map((d) => `<div><span>${d.by ? esc(d.by) : ''}${d.on ? `<br>${shortDate(d.on, true)}` : ''}</span><b>${esc(d.name)}</b></div>`).join('')}</div>` : ''
  }<div class="sign">${signed(sheet.prepared, 'Prepared by')}${signed(sheet.approved, 'Approved by')}</div>`;
}

export async function printMonth(c: CalendarMonth, sheet: CalendarSheet): Promise<void> {
  last?.remove();
  const frame = document.createElement('iframe');
  last = frame;
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  frame.setAttribute('aria-hidden', 'true');
  frame.dataset.calendarPrint = '';
  frame.style.cssText = `position:fixed;left:-10000px;top:0;width:${PAGE.width}px;height:${PAGE.height}px;border:0;`;
  const loaded = new Promise<void>((done) => frame.addEventListener('load', () => done(), { once: true }));
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><title>Meeting schedule ${esc(monthTitle(c.month))}</title><style>${CSS}</style></head><body><main>${calendarHtml(c, sheet)}</main></body></html>`;
  document.body.appendChild(frame);
  await loaded;
  const win = frame.contentWindow;
  if (!win) return;
  // Always one page: a full month with many departments is made a little smaller.
  const main = win.document.querySelector('main') as HTMLElement;
  for (let z = 1; z >= 0.5 && main.getBoundingClientRect().height > PAGE.height - 2; z -= 0.03) {
    main.style.width = `${PAGE.width / z}px`;
    main.style.setProperty('zoom', String(z));
  }
  win.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 500), { once: true });
  win.focus();
  win.print();
}
