/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { onKeyboardResize } from './keyboardResize';

// The on-screen keyboard's height in the mobile app (0 on the web and while
// it's closed). Some Android WebViews never shrink the page when the keyboard
// opens, so a focused field near the bottom of a popup stays hidden under it;
// reserving this much space at the bottom (padding) gives the popup room to
// scroll the field up. Same approach as AuthScreen.tsx / ChatPanel.tsx.
//
// Inside a box that already ends above the keyboard (the dashboard's chat
// window, ChatHead.tsx) a popup must not lift itself again: that squeezed
// New Chat into a strip at the top of the window. Such a box wraps its
// content in <KeyboardAvoided>; inside it this returns 0. A popup opened from
// there but drawn on document.body (createPortal) is not in that box: it is
// wrapped in <KeyboardAvoided value={false}> (MailPopup; ChatPhotoMarkup in ChatImageViewer).
const KeyboardAvoidedContext = createContext(false);
export const KeyboardAvoided = KeyboardAvoidedContext.Provider;
// The keyboard as it is right now, for a screen that opens while it is already up
// (the focus moves to the new screen's box, and the app sends no new "shown" event).
let openNow = 0;
let fullHeight = typeof window !== 'undefined' ? window.innerHeight : 0;
let fullWidth = typeof window !== 'undefined' ? window.innerWidth : 0;
if (Capacitor.isNativePlatform()) {
  window.addEventListener('resize', () => {
    if (window.innerWidth !== fullWidth) {
      fullWidth = window.innerWidth;
      fullHeight = window.innerHeight;
    } else if (!openNow) fullHeight = Math.max(fullHeight, window.innerHeight);
  });
  onKeyboardResize((h) => { openNow = h; });
  import('@capacitor/keyboard')
    .then(({ Keyboard }) =>
      Promise.all([
        Keyboard.addListener('keyboardWillShow', (i) => { openNow = i.keyboardHeight; }),
        Keyboard.addListener('keyboardWillHide', () => { openNow = 0; })
      ])
    )
    .catch(() => { /* no plugin: as before */ });
}

/** `carry`: start from the keyboard that is already open (a screen that puts the cursor in its own box). */
export function useKeyboardInset(carry = false): number {
  const avoided = useContext(KeyboardAvoidedContext);
  const [height, setHeight] = useState(() => (carry ? openNow : 0));
  useEffect(() => {
    if (avoided || !Capacitor.isNativePlatform()) return;
    let show: { remove: () => void } | undefined;
    let hide: { remove: () => void } | undefined;
    (async () => {
      try {
        const { Keyboard } = await import('@capacitor/keyboard');
        show = await Keyboard.addListener('keyboardWillShow', (info) => setHeight(info.keyboardHeight));
        hide = await Keyboard.addListener('keyboardWillHide', () => setHeight(0));
      } catch {
        // Plugin unavailable — the scroll-into-view below still helps.
      }
    })();
    const offResize = onKeyboardResize(setHeight);
    return () => {
      offResize();
      show?.remove();
      hide?.remove();
    };
  }, [avoided]);
  return avoided ? 0 : height;
}

// How much of the screen's bottom the on-screen keyboard covers that the page
// (a popup or full-screen view) doesn't already avoid. The app: the keyboard's height,
// minus whatever the WebView shrank by itself (some Android WebViews shrink,
// some don't). A phone browser: what the visual viewport lost at the bottom.
export function useKeyboardGap(carry = false): { gap: number; open: boolean } {
  const avoided = useContext(KeyboardAvoidedContext);
  const kb = useKeyboardInset(carry);
  const [, redraw] = useState(0);
  const base = useRef(typeof window !== 'undefined' ? (carry && openNow ? fullHeight : window.innerHeight) : 0);
  useEffect(() => {
    const vv = window.visualViewport;
    const on = () => redraw((n) => n + 1);
    // Turning the phone: the full height changes, so measure it again.
    const turned = () => window.setTimeout(() => { base.current = window.innerHeight; redraw((n) => n + 1); }, 400);
    window.addEventListener('resize', on);
    window.addEventListener('orientationchange', turned);
    vv?.addEventListener('resize', on);
    vv?.addEventListener('scroll', on);
    return () => {
      window.removeEventListener('resize', on);
      window.removeEventListener('orientationchange', turned);
      vv?.removeEventListener('resize', on);
      vv?.removeEventListener('scroll', on);
    };
  }, []);
  // Never take so much that a popup has no room left: at least 240px of the
  // screen stays for it (a wrong measure must not squeeze it to one line).
  const room = (g: number) => Math.min(g, Math.max(0, window.innerHeight - 240));
  if (avoided) return { gap: 0, open: false };
  if (Capacitor.isNativePlatform()) {
    if (!kb) {
      // The full height with the keyboard closed. The largest seen, so a
      // WebView that already shrank before the keyboard event arrived can't
      // lower it (that made the gap count the keyboard twice — the popup
      // was squeezed to a single line while typing Remarks).
      base.current = Math.max(base.current, window.innerHeight);
      return { gap: 0, open: false };
    }
    const shrunk = Math.max(0, base.current - window.innerHeight);
    // The WebView made (most of the) room by itself: nothing more to add.
    const gap = shrunk > kb * 0.5 ? 0 : Math.max(0, kb - shrunk);
    return { gap: room(gap), open: kb > 80 };
  }
  const vv = window.visualViewport;
  const gap = vv ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0;
  return { gap: room(gap), open: gap > 80 };
}

// Brings a just-focused field into the middle of its scroll area once the
// keyboard has finished opening (the browser's own attempt isn't reliable in
// every WebView). Use as onFocusCapture on a popup's scrolling body.
export const scrollFocusedFieldIntoView = (e: React.FocusEvent) => {
  const el = e.target as HTMLElement;
  if (!/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
  if ((el as HTMLInputElement).type === 'checkbox' || (el as HTMLInputElement).type === 'file') return;
  setTimeout(() => el.scrollIntoView({ block: 'center', behavior: 'smooth' }), 350);
};
