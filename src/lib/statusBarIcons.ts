/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// The phone's clock / battery icons over the app (the page draws behind the status bar, App.tsx). Each screen that needs its own
// colour asks for it while it is open; the one lying on top wins, and closing it gives the screen below its colour back.
// White until someone asks (the coloured header). No-op on the web.

import { useEffect } from 'react';
import { Capacitor } from '@capacitor/core';

export type StatusIcons = 'dark' | 'white';
// The page's header < a full-screen Chat over it < a call / camera over everything.
export const STATUS_LAYER = { header: 1, chat: 2, overlay: 3 } as const;

const asked: { layer: number; icons: StatusIcons }[] = [];

export function applyStatusIcons(): void {
  if (!Capacitor.isNativePlatform()) return;
  const top = asked.reduce<(typeof asked)[number] | null>((a, b) => (!a || b.layer >= a.layer ? b : a), null);
  import('@capacitor/status-bar')
    // Style.Light = dark icons for a light page; Style.Dark = white icons.
    .then(({ StatusBar, Style }) => StatusBar.setStyle({ style: top?.icons === 'dark' ? Style.Light : Style.Dark }))
    .catch(() => {});
}

/** `icons` while this screen is open; null = this screen doesn't mind. */
export function useStatusIcons(layer: number, icons: StatusIcons | null): void {
  useEffect(() => {
    if (!icons) return;
    const me = { layer, icons };
    asked.push(me);
    applyStatusIcons();
    return () => {
      asked.splice(asked.indexOf(me), 1);
      applyStatusIcons();
    };
  }, [layer, icons]);
}

/** The same as an element, for a screen drawn inside another component (a call, the camera). */
export const StatusIconsFor = ({ layer, icons }: { layer: number; icons: StatusIcons }): null => {
  useStatusIcons(layer, icons);
  return null;
};
