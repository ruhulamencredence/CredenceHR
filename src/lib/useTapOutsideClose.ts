/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useRef, type RefObject } from 'react';
import { useBackButtonClose } from './useBackButtonClose';

// Closes a small menu when anything outside it is tapped, and on the phone's
// Back. The menus used an invisible full-screen layer for this, which only
// caught what lay under it: Chat's bottom bar and new-chat button sit above
// it, and on a real phone no tap closed the ⋮ menu (23 Dec 2026). This
// listens on the document, before anything on the page, so layers don't matter.
//
// `box` holds the menu AND the button that opens it (the button closes it by
// itself). The closing tap does nothing else: it does not also open the chat
// that happens to be under the finger.
export function useTapOutsideClose(open: boolean, box: RefObject<HTMLElement | null>, onClose: () => void): void {
  const close = useRef(onClose);
  close.current = onClose;
  useBackButtonClose(open, () => close.current());
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (box.current?.contains(e.target as Node)) return;
      e.stopPropagation();
      // This tap's click only: a quick next tap (the ⋮ again) must work.
      const swallow = (c: MouseEvent) => {
        window.removeEventListener('click', swallow, true);
        c.preventDefault();
        c.stopPropagation();
      };
      // The click comes when the finger lifts; a scroll sends none.
      const lift = () => {
        window.removeEventListener('pointerup', lift, true);
        window.removeEventListener('pointercancel', lift, true);
        setTimeout(() => window.removeEventListener('click', swallow, true), 350);
      };
      window.addEventListener('click', swallow, true);
      window.addEventListener('pointerup', lift, true);
      window.addEventListener('pointercancel', lift, true);
      close.current();
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, [open, box]);
}
