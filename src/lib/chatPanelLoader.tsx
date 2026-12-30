/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat's code (a big file) is fetched quietly a few seconds after the app has
// started, so the first press on the chat button opens Chat at once instead
// of an empty white box while it loads (30 Dec 2026).
import React, { lazy, useEffect, useState } from 'react';
import type { ComponentProps, ComponentType } from 'react';
import type { ChatPanel as Panel } from '../components/ChatPanel';
import { quietly, retryImport } from './chunkReload';

type PanelModule = { default: ComponentType<ComponentProps<typeof Panel>> };
const load = () => import('../components/ChatPanel').then((m) => ({ default: m.ChatPanel }) as PanelModule);

let ready: PanelModule | null = null;
let loading = false;

/** Fetches Chat's code ahead of time. A failure is left to the real opening. */
export function preloadChatPanel() {
  if (ready || loading) return;
  loading = true;
  quietly(load)
    .then((m) => {
      ready = m;
    })
    .catch(() => {})
    .finally(() => {
      loading = false;
    });
}

// Already fetched: answered on the spot. A Promise, even a finished one, makes React show the "loading" box first and
// keep it for 0.3 s.
export const LazyChatPanel = lazy(() => {
  const m = ready;
  if (m) return { then: (done: (m: PanelModule) => void) => done(m) } as unknown as Promise<PanelModule>;
  return retryImport(load)();
});

/** Asks for Chat's code once the page has settled (not on a data-saver connection). */
export function usePreloadChatPanel(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const net = (navigator as unknown as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (net?.saveData || /2g/.test(net?.effectiveType || '')) return;
    const idle = (window as unknown as { requestIdleCallback?: (cb: () => void, o: { timeout: number }) => number }).requestIdleCallback;
    const t = setTimeout(() => (idle ? idle(preloadChatPanel, { timeout: 3000 }) : preloadChatPanel()), 2000);
    return () => clearTimeout(t);
  }, [on]);
}

/** Shown in Chat's window until Chat itself is there: the shape of the list. */
export const ChatPanelShape: React.FC = () => (
  <div className="flex-1 min-h-0 w-full flex" role="status" aria-label="Opening chat" data-testid="chat-shape">
    <div className="w-full md:w-80 lg:w-96 shrink-0 border-r border-slate-200/70 p-4">
      <div className="h-6 w-24 rounded-lg bg-slate-400/20" />
      <div className="mt-4 h-10 rounded-full bg-slate-400/15" />
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="mt-5 flex items-center gap-3">
          <div className="w-11 h-11 shrink-0 rounded-full bg-slate-400/20" />
          <div className="flex-1">
            <div className="h-3 w-2/5 rounded bg-slate-400/20" />
            <div className="mt-2 h-3 w-4/5 rounded bg-slate-400/15" />
          </div>
        </div>
      ))}
    </div>
  </div>
);

/** Lets the window itself come on screen first, then what is in it. */
export const AfterPaint: React.FC<{ fallback: React.ReactNode; children: React.ReactNode }> = ({ fallback, children }) => {
  const [painted, setPainted] = useState(false);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const f = requestAnimationFrame(() => {
      t = setTimeout(() => setPainted(true), 0);
    });
    return () => {
      cancelAnimationFrame(f);
      clearTimeout(t);
    };
  }, []);
  return <>{painted ? children : fallback}</>;
};
