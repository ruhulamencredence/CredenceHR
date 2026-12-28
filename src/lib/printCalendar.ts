/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat -> Calendar -> Print the month: the schedule on one page, in the layout of the notice HR hangs up.
// Built in a hidden sandboxed frame without scripts, like a mail's print (mail/printMail.ts).

import { Capacitor } from '@capacitor/core';
import { type CalendarMonth, MONTHS, WEEK, monthTitle, time12, weeksOf } from './meetingCalendar';

// The phone app's web view has no print window.
export const canPrintHere = (): boolean => !Capacitor.isNativePlatform() && typeof window.print === 'function';

const esc = (s: string) => (s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const CSS = `
  @page { size: A4 landscape; margin: 11mm; }
  body { margin: 0; font: 12px/1.35 "Segoe UI", Roboto, "Noto Sans Bengali", Arial, sans-serif; color: #111827; }
  h1 { font-size: 18px; margin: 0 0 2px; } p { margin: 0; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; margin: 10px 0; }
  th, td { border: 1px solid #475569; text-align: center; padding: 5px 4px; vertical-align: middle; overflow-wrap: anywhere; }
  tr { break-inside: avoid; }
  .dates td { font-weight: 700; padding: 2px; background: #eef1f5; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .day td { height: 50px; } .day div + div { border-top: 1px dashed #475569; margin-top: 4px; padding-top: 4px; }
  .day b { display: block; font-weight: 600; } .off { color: #475569; }
  .sign { display: flex; justify-content: space-between; margin-top: 44px; } .sign span { border-top: 1px solid #111827; width: 190px; text-align: center; padding-top: 4px; }
`;

let last: HTMLIFrameElement | null = null;

export function calendarHtml(c: CalendarMonth): string {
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
  const today = `${+c.today.slice(8, 10)} ${MONTHS[+c.today.slice(5, 7) - 1]} ${c.today.slice(0, 4)}`;
  return `<h1>Monthly Meeting Schedule for ${monthTitle(c.month)}</h1><p>Date: ${today}</p><table><tr>${WEEK.map((w) => `<th>${w}</th>`).join('')}</tr>${weeksOf(c.month)
    .map((w) => `<tr class="dates">${w.map((d) => `<td>${d ? +d.slice(8, 10) : ''}</td>`).join('')}</tr><tr class="day">${w.map(day).join('')}</tr>`)
    .join('')}</table>${usual ? `<p>Meetings start at ${time12(usual)} unless another time is shown.</p>` : ''}<div class="sign"><span>Prepared by</span><span>Approved by</span></div>`;
}

export async function printMonth(c: CalendarMonth): Promise<void> {
  last?.remove();
  const frame = document.createElement('iframe');
  last = frame;
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  frame.setAttribute('aria-hidden', 'true');
  frame.dataset.calendarPrint = '';
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:1123px;height:794px;border:0;';
  const loaded = new Promise<void>((done) => frame.addEventListener('load', () => done(), { once: true }));
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><title>Meeting schedule ${esc(monthTitle(c.month))}</title><style>${CSS}</style></head><body>${calendarHtml(c)}</body></html>`;
  document.body.appendChild(frame);
  await loaded;
  const win = frame.contentWindow;
  if (!win) return;
  win.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 500), { once: true });
  win.focus();
  win.print();
}
