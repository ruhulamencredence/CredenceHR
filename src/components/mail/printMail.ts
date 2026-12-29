/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Credence Mail -> Print (everyone with Credence Mail): the mails open on the screen on paper (or "Save as PDF"): subject, From / To / Cc / Date, the text and the names of the attachments. Built in a hidden sandboxed frame (no scripts;
// allow-modals only lets the print window open). Each mail sits in its own shadow root, so one mail's styles can't touch another.

import { Capacitor } from '@capacitor/core';
import { sanitizeMailHtml } from './MailBody';
import { MailMessage, formatBytes, fullMailDate } from '../../lib/mailApi';

// The phone app's web view has no print window.
export const canPrintHere = (): boolean => !Capacitor.isNativePlatform() && typeof window.print === 'function';

const esc = (s: string) => (s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const PAGE_CSS = `
  @page { margin: 14mm; }
  body { margin: 0; font: 13px/1.5 "Segoe UI", Roboto, "Noto Sans Bengali", Arial, sans-serif; color: #111827; }
  h1 { font-size: 19px; line-height: 1.3; margin: 0 0 12px; overflow-wrap: anywhere; }
  section { border-top: 1px solid #9ca3af; padding: 10px 0 18px; }
  section:last-of-type { padding-bottom: 0; } /* the space after the last mail alone could take one more, empty page */
  .head { break-inside: avoid; break-after: avoid; margin-bottom: 12px; font-size: 12px; overflow-wrap: anywhere; }
  .head b { display: inline-block; min-width: 44px; color: #4b5563; font-weight: 600; }
  .files { margin-top: 12px; font-size: 12px; break-inside: avoid; overflow-wrap: anywhere; }
`;
const BODY_CSS = `
  :host { display: block; overflow-wrap: anywhere; }
  /* A picture taller than the page (a phone photo) is fitted into one page: it used to be cut across two, after an empty one.
     100vh = the page on paper; 900px = the lowest upright one (Letter), should a browser measure vh by the frame. Both leave room for the line and padding under the picture, else those alone take one more page. */
  img { max-width: 100%; height: auto; max-height: min(100vh - 48px, 900px) !important; object-fit: contain; object-position: left top; break-inside: avoid; }
  table { max-width: 100%; }
  pre { white-space: pre-wrap; font-family: inherit; margin: 0; }
  blockquote { margin: 0 0 0 .6em; padding-left: .8em; border-left: 3px solid #cbd5e1; color: #475569; }
`;

let last: HTMLIFrameElement | null = null;

export async function printMails(subject: string, mails: MailMessage[], picturesOf: (m: MailMessage) => boolean): Promise<void> {
  last?.remove();
  const line = (k: string, v: string) => (v ? `<div><b>${k}</b> ${esc(v)}</div>` : '');
  const sections = mails
    .map(
      (m) => `<section><div class="head">${line('From', `${m.from.name} <${m.from.email}>`)}${line('To', m.to.join(', '))}${line('Cc', m.cc.join(', '))}${line('Date', fullMailDate(m.date))}</div><div data-body></div>${
        m.attachments.length ? `<div class="files"><b>Attachments (${m.attachments.length}):</b> ${m.attachments.map((a) => esc(`${a.name} (${formatBytes(a.size)})`)).join(', ')}</div>` : ''
      }</section>`
    )
    .join('');
  const frame = document.createElement('iframe');
  last = frame;
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  frame.setAttribute('aria-hidden', 'true');
  frame.dataset.mailPrint = '';
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:794px;height:1123px;border:0;';
  const loaded = new Promise<void>((done) => frame.addEventListener('load', () => done(), { once: true }));
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(subject || 'Mail')}</title><style>${PAGE_CSS}</style></head><body><h1>${esc(subject || '(no subject)')}</h1>${sections}</body></html>`;
  document.body.appendChild(frame);
  await loaded;
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc || !win) return;
  doc.querySelectorAll<HTMLElement>('[data-body]').forEach((host, i) => {
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${BODY_CSS}</style>${sanitizeMailHtml(mails[i].body || '', picturesOf(mails[i])).html}`;
    root.querySelectorAll<HTMLElement>('*').forEach((el) => {
      const cs = win.getComputedStyle(el);
      // On paper everything follows on: nothing floats over the next lines or hides in a scrolling box.
      if (cs.position === 'absolute' || cs.position === 'fixed') el.style.setProperty('position', 'static', 'important');
      if (/auto|scroll/.test(cs.overflowY)) {
        for (const [k, v] of [['height', 'auto'], ['max-height', 'none'], ['overflow', 'visible']]) el.style.setProperty(k, v, 'important');
      }
    });
  });
  // Pictures first, but never wait long for one.
  const pics = [...doc.querySelectorAll('[data-body]')].flatMap((h) => [...(h.shadowRoot?.querySelectorAll('img[src]') || [])]) as HTMLImageElement[];
  await Promise.race([Promise.all(pics.map((i) => i.decode().catch(() => undefined))), new Promise((r) => setTimeout(r, 5000))]);
  win.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 500), { once: true });
  win.focus();
  win.print();
}
