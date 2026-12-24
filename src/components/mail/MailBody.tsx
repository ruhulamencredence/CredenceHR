/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// One mail's HTML, made safe: DOMPurify removes scripts, forms, frames and
// event handlers; it is then shown in a sandboxed iframe (no scripts at all,
// and the mail's own styles can't touch the app). Pictures from the internet
// stay off until "Show pictures" — they tell the sender the mail was opened —
// except in mail from oneself, from our own domains, or from a sender the
// person chose "Always show pictures" for (autoShowImages).

import React, { useEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { ImageOff } from 'lucide-react';

const REMOTE = /^\s*(https?:)?\/\//i;
const CSS_REMOTE_URL = /url\(\s*(['"]?)\s*(https?:)?\/\/[^)]*\)/gi;

export function sanitizeMailHtml(html: string, showImages: boolean): { html: string; blocked: number } {
  let blocked = 0;
  const hook = (node: Element) => {
    if (node.tagName === 'A') {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
    if (showImages) return;
    if (node.tagName === 'IMG') {
      const src = node.getAttribute('src') || '';
      if (REMOTE.test(src)) {
        node.removeAttribute('src');
        node.removeAttribute('srcset');
        node.setAttribute('alt', node.getAttribute('alt') || '');
        blocked++;
      }
    }
    if (node.hasAttribute('background') && REMOTE.test(node.getAttribute('background') || '')) {
      node.removeAttribute('background');
      blocked++;
    }
    const style = node.getAttribute('style');
    if (style && CSS_REMOTE_URL.test(style)) {
      node.setAttribute('style', style.replace(CSS_REMOTE_URL, 'none'));
      blocked++;
    }
    CSS_REMOTE_URL.lastIndex = 0;
  };
  DOMPurify.addHook('afterSanitizeAttributes', hook);
  let clean: string;
  try {
    clean = DOMPurify.sanitize(html || '', {
      FORBID_TAGS: ['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'meta', 'link', 'base', 'svg', 'math'],
      FORBID_ATTR: ['srcdoc', 'formaction', 'action'],
      ADD_TAGS: ['style'],
      ADD_ATTR: ['target'],
      FORCE_BODY: true,
      WHOLE_DOCUMENT: false
    }) as unknown as string;
  } finally {
    DOMPurify.removeHook('afterSanitizeAttributes');
  }
  if (!showImages) {
    // <style> blocks can load pictures too.
    clean = clean.replace(/<style[\s\S]*?<\/style>/gi, (block) => {
      const out = block.replace(CSS_REMOTE_URL, 'none');
      if (out !== block) blocked++;
      return out;
    });
  }
  return { html: clean, blocked };
}

const FRAME_CSS = `
  html, body { margin: 0; padding: 0; background: transparent; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans Bengali", sans-serif; font-size: 14px; line-height: 1.55; color: #1e293b; overflow-wrap: anywhere; word-break: break-word; }
  img { max-width: 100%; height: auto; }
  table { max-width: 100%; }
  pre { white-space: pre-wrap; font-family: inherit; margin: 0; }
  blockquote { margin: 0 0 0 .6em; padding-left: .8em; border-left: 3px solid #cbd5e1; color: #475569; }
  a { color: #2563eb; }
`;

// The mail's own CSS for html / body can't fix their height: a mail with "body { height: … }" or a body placed absolutely showed only its
// first lines in a small scrolling box (24 Dec 2026).
const FREE = 'height:auto!important;min-height:0!important;max-height:none!important;position:static!important;overflow:visible!important';

export const MailBody: React.FC<{ html: string; className?: string; autoShowImages?: boolean; sender?: string; onAlwaysShow?: () => void; onPicturesShown?: () => void }> = ({
  html,
  className,
  autoShowImages,
  sender,
  onAlwaysShow,
  onPicturesShown
}) => {
  const [showImages, setShowImages] = useState(!!autoShowImages);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(60);
  const { html: clean, blocked } = useMemo(() => sanitizeMailHtml(html, showImages), [html, showImages]);
  const srcDoc = useMemo(
    () => `<!doctype html><html style="${FREE}"><head><meta charset="utf-8"><base target="_blank"><style>${FRAME_CSS}</style></head><body style="${FREE}">${clean}</body></html>`,
    [clean]
  );

  useEffect(() => setShowImages(!!autoShowImages), [html, autoShowImages]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    let ro: ResizeObserver | null = null;
    let grown = 0;
    let width = 0;
    const measure = () => {
      const doc = frame.contentDocument;
      const root = doc?.documentElement;
      // Not on the screen (its tab or pane is hidden): measured when it comes back.
      if (!doc?.body || !root || !frame.clientWidth || !frame.clientHeight) return;
      const bar = frame.clientHeight - root.clientHeight; // a sideways scrollbar takes room too
      const over = root.scrollHeight > root.clientHeight;
      let need = root.scrollHeight;
      if (!over) {
        // All of it fits: is there empty room below? The lowest edge of anything, also of parts placed outside the body's own box.
        need = root.getBoundingClientRect().height;
        for (const el of Array.from(doc.body.getElementsByTagName('*'))) need = Math.max(need, el.getBoundingClientRect().bottom);
        need = Math.min(need, root.clientHeight);
      }
      if (frame.clientWidth !== width) {
        width = frame.clientWidth;
        grown = 0;
      }
      // A mail sized by its window ("100vh") would grow with every measure.
      if (over && ++grown > 12) return;
      setHeight(Math.max(24, Math.ceil(need)) + bar);
    };
    const onLoad = () => {
      const doc = frame.contentDocument;
      if (!doc?.body) return;
      ro?.disconnect();
      grown = 0;
      // A box with its own scrollbar inside the mail opens to its full height.
      for (const el of Array.from(doc.body.getElementsByTagName('*')) as HTMLElement[]) {
        if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(frame.contentWindow!.getComputedStyle(el).overflowY)) {
          el.style.setProperty('height', 'auto', 'important');
          el.style.setProperty('max-height', 'none', 'important');
        }
      }
      measure();
      if (typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver(measure);
        ro.observe(doc.body);
        ro.observe(frame);
      }
      // Pictures arriving later change the height.
      doc.querySelectorAll('img').forEach((img) =>
        img.addEventListener('load', () => {
          grown = 0;
          measure();
        })
      );
    };
    frame.addEventListener('load', onLoad);
    // Loaded before this ran.
    if (frame.contentDocument?.readyState === 'complete' && frame.contentDocument.body?.childNodes.length) onLoad();
    return () => {
      frame.removeEventListener('load', onLoad);
      ro?.disconnect();
    };
  }, [srcDoc]);

  return (
    <div className={className}>
      {blocked > 0 && !showImages && (
        <div className="mb-3 flex items-center justify-between gap-2 rounded-xl bg-amber-50 text-amber-800 text-xs px-3 py-2">
          <span className="flex items-center gap-1.5">
            <ImageOff className="w-3.5 h-3.5 shrink-0" /> Pictures in this mail are hidden.
          </span>
          <span className="flex items-center gap-3 shrink-0">
            <button type="button" onClick={() => {
                setShowImages(true);
                onPicturesShown?.();
              }}
              className="font-semibold underline underline-offset-2">
              Show pictures
            </button>
            {onAlwaysShow && sender && (
              <button
                type="button"
                onClick={() => {
                  setShowImages(true);
                  onPicturesShown?.();
                  onAlwaysShow();
                }}
                className="font-semibold underline underline-offset-2 hidden sm:inline"
                title={`Always show pictures in mail from ${sender}`}
              >
                Always from this sender
              </button>
            )}
          </span>
        </div>
      )}
      <iframe
        ref={frameRef}
        title="Mail"
        // Dark mode: a mail keeps its own (light) colours on a white sheet (index.css).
        data-mail-frame=""
        // No allow-scripts: nothing in a mail can run. allow-same-origin only
        // lets this page measure the height; allow-popups opens links.
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        srcDoc={srcDoc}
        style={{ height }}
        className="w-full border-0 block"
      />
    </div>
  );
};
