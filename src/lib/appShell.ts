/**
 * The app's shell kept on the phone (public/sw.js): the app opens from the
 * kept copy at once, and a new version is fetched behind it. When the service
 * worker says one has arrived (credence-new-version), this switches over at a
 * moment nobody loses anything: when the app comes back to the screen after
 * at least AWAY_MS in the background, and no call is on. Otherwise the new
 * version simply starts on the next app open.
 */
import { dropAppShell } from './chunkReload';

const AWAY_MS = 3 * 60 * 1000;
const busy = new Set<string>();
let newVersion = false;
let hiddenAt = 0;

/** A call (or anything else that must not be cut by a reload) is on. */
export function setAppBusy(key: string, on: boolean) {
  if (on) busy.add(key);
  else busy.delete(key);
}

/** A newer version than the one running is waiting in the phone. */
export const newVersionWaiting = () => newVersion;

export function installAppShellUpdates() {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.addEventListener('message', (e: MessageEvent) => {
      if (e.data && e.data.type === 'credence-new-version') newVersion = true;
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      const away = hiddenAt ? Date.now() - hiddenAt : 0;
      hiddenAt = 0;
      if (newVersion && away >= AWAY_MS && busy.size === 0 && navigator.onLine !== false) window.location.reload();
    });
  } catch {
    // no service worker here — the app loads from the server as before
  }
}

/** A reload the person asked for (pull down to refresh): from the server,
 *  not the kept shell, so it really brings the newest version. */
export function reloadFresh() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return window.location.reload();
  void dropAppShell().finally(() => window.location.reload());
}
