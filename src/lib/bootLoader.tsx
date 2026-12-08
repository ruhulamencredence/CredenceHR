/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect } from 'react';

// The loader a reload shows (index.html #mpr-boot-loader: on the website
// every load, in the Android / iOS app after a pull-down reload). It sits
// outside #root, so React's first draw doesn't replace it: the same SVG keeps
// running — no restart, no jump — until the first screen is drawn, then
// fades out in 200 ms. No minimum time: a fast reload shows the app at once.
export function hideBootLoader(): void {
  const el = typeof document !== 'undefined' ? document.getElementById('mpr-boot-loader') : null;
  if (!el || el.dataset.done) return;
  el.dataset.done = '1';
  // Two frames: the screen under it is painted before it fades.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      el.classList.add('is-done');
      window.setTimeout(() => el.remove(), 260);
    })
  );
}

// Put next to the first screen, inside the same <Suspense>: its effect runs
// only once that screen (and its code) is on the page.
export function BootLoaderDone(): null {
  useEffect(() => hideBootLoader(), []);
  return null;
}
