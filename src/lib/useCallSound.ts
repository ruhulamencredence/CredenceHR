/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// The others' voices in a call must really be playing. A browser can hold the sound back (a call opened from its
// notification with no tap on the page yet), and a phone stops it when something else takes the sound: the call then
// looks fine and is silent. Everything marked data-call-sound is started again, by itself or with the next tap.

import { useEffect, useState } from 'react';

export const SOUND_BLOCKED = 'Tap the screen to hear the others.';

/** true: the sound is held back and needs a tap (say SOUND_BLOCKED). */
export function useCallSound(on: boolean): boolean {
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    if (!on) return;
    let held = 0;
    const silent = () =>
      Array.from(document.querySelectorAll<HTMLMediaElement>('[data-call-sound]')).filter(
        (el) => el.paused && (el.srcObject as MediaStream | null)?.getAudioTracks().some((t) => t.readyState === 'live')
      );
    const start = () => silent().forEach((el) => void el.play().catch(() => undefined));
    const timer = setInterval(() => {
      held = silent().length ? held + 1 : 0;
      setBlocked(held >= 2);
      if (held) start();
    }, 800);
    document.addEventListener('pointerdown', start, true);
    document.addEventListener('visibilitychange', start);
    return () => {
      clearInterval(timer);
      document.removeEventListener('pointerdown', start, true);
      document.removeEventListener('visibilitychange', start);
      setBlocked(false);
    };
  }, [on]);
  return blocked;
}
