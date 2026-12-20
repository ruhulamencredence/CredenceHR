/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Installing "Credence Chat" from a browser (public/chat.webmanifest, which
// index.html puts on /chat pages). The browser offers it only on /chat, but
// Chat usually opens inside CredenceHR (a phone, the installed CredenceHR
// window), so ChatInstallSheet.tsx gives a way there. On /chat, the browser's
// install offer is kept here so the sheet's Install button can show it.

import { isStandalone } from './deviceKind';

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };

let deferred: InstallEvent | null = null;
const subs = new Set<() => void>();
const onChatPage = () => /^\/chat(\/|$)/.test(window.location.pathname);

/** Called once at start (main.tsx). Leaves the main app's own install offer alone. */
export function watchChatInstall(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('beforeinstallprompt', (e) => {
    if (!onChatPage()) return;
    e.preventDefault();
    deferred = e as InstallEvent;
    subs.forEach((f) => f());
  });
  window.addEventListener('appinstalled', () => {
    if (!onChatPage()) return;
    deferred = null;
    subs.forEach((f) => f());
  });
}

export const canPromptChatInstall = (): boolean => !!deferred;

export function onChatInstallChange(f: () => void): () => void {
  subs.add(f);
  return () => subs.delete(f);
}

/** The browser's own "Install Credence Chat?" question. True when installed. */
export async function promptChatInstall(): Promise<boolean> {
  const e = deferred;
  if (!e) return false;
  deferred = null;
  try {
    await e.prompt();
    return (await e.userChoice).outcome === 'accepted';
  } catch {
    return false;
  } finally {
    subs.forEach((f) => f());
  }
}

/** Running as the installed Credence Chat itself: nothing to install. */
export const isChatAppWindow = (): boolean => isStandalone() && onChatPage();

/** /chat?install=1 (opened from the sheet): show the sheet again there. */
export function takeInstallParam(): boolean {
  if (!onChatPage()) return false;
  const q = new URLSearchParams(window.location.search);
  if (q.get('install') !== '1') return false;
  q.delete('install');
  const rest = q.toString();
  window.history.replaceState(null, '', window.location.pathname + (rest ? '?' + rest : ''));
  return true;
}
