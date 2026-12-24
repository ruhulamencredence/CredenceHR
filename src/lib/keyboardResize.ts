/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// The keyboard's height changed while it stayed open: letters to the phone's
// own emoji page, the suggestion strip, another keyboard. The Capacitor
// Keyboard plugin only reports opening and closing, so the message box stayed
// where the lower keyboard had ended, behind the taller one. AppActivity.java
// sends this event with the new height (same measure as keyboardWillShow).
// An app from before this never sends it: then nothing changes.
export function onKeyboardResize(cb: (height: number) => void): () => void {
  const on = (e: Event) => {
    const h = Number((e as CustomEvent).detail);
    if (h > 0) cb(h);
  };
  window.addEventListener('credence-keyboard-resize', on);
  return () => window.removeEventListener('credence-keyboard-resize', on);
}
