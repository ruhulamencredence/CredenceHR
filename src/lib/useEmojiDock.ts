/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Emoji in the keyboard's place on a phone (WhatsApp's way, 23 Dec 2026).
// Tapping the smiley used to close the keyboard, drop the message box to the
// bottom and float a card over the messages. Now the emoji take exactly the
// room the keyboard had, so the message box does not move; the same button
// (a keyboard then) brings the keyboard back into that room.
//
// The room is measured each time the keyboard is up and remembered on this
// device. Some WebViews shrink the page for the keyboard and some don't
// (ChatPanel's keyboardHeight), so everything is counted from the full height:
//   shrink = what the page lost by itself, pad = what is still to be kept free.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Capacitor } from '@capacitor/core';
import { useBackButtonClose } from './useBackButtonClose';

const KEY = 'chr_kb_room';
// While searching, the phone's keyboard is up: the search box and three rows of emoji above it.
const SEARCH_ROOM = 184;

const readRoom = (width: number): number => {
  try {
    return Number(JSON.parse(localStorage.getItem(KEY) || '{}')[width]) || 0;
  } catch {
    return 0;
  }
};
const saveRoom = (width: number, px: number) => {
  try {
    localStorage.setItem(KEY, JSON.stringify({ [width]: px }));
  } catch {
    // storage blocked: measured again next time
  }
};
const hideKeyboard = () => {
  if (!Capacitor.isNativePlatform()) return;
  import('@capacitor/keyboard').then(({ Keyboard }) => Keyboard.hide()).catch(() => {});
};
const showKeyboard = () => {
  if (!Capacitor.isNativePlatform()) return;
  import('@capacitor/keyboard').then(({ Keyboard }) => Keyboard.show()).catch(() => {});
};

interface Args {
  box: RefObject<HTMLTextAreaElement | null>;
  /** The app's Keyboard plugin; 0 in a browser. */
  keyboardHeight: number;
  /** window.visualViewport's height, null until measured. */
  viewportHeight: number | null;
}

export function useEmojiDock({ box, keyboardHeight, viewportHeight }: Args) {
  // 'leaving': the keyboard is on its way back; the emoji stay until it covers them.
  const [state, setState] = useState<'off' | 'on' | 'leaving'>('off');
  const [searching, setSearching] = useState(false);
  const full = useRef({ width: 0, height: 0 });
  const width = window.innerWidth;
  const height = viewportHeight ?? window.innerHeight;
  if (full.current.width !== width) full.current = { width, height };
  else if (height > full.current.height) full.current.height = height;
  const fullHeight = full.current.height;
  const shrink = Math.max(0, fullHeight - height);
  const keyboardUp = keyboardHeight > 0 || shrink > 120;

  // Measured once the keyboard has settled.
  useEffect(() => {
    if (state !== 'off' || !keyboardUp) return;
    const room = Math.round(shrink + keyboardHeight);
    if (room < 180 || room > fullHeight * 0.7) return;
    const t = setTimeout(() => saveRoom(width, room), 250);
    return () => clearTimeout(t);
  }, [state, keyboardUp, shrink, keyboardHeight, fullHeight, width]);

  const [room, setRoom] = useState(0);
  const open = useCallback(() => {
    // Straight from the keyboard that is up now, else the last one seen.
    const now = keyboardUp ? shrink + keyboardHeight : readRoom(width);
    setRoom(Math.round(Math.min(Math.max(now || 300, 200), fullHeight * 0.6)));
    setSearching(false);
    setState('on');
    const el = box.current;
    if (el) {
      // The cursor stays in the message box, without the phone's keyboard.
      el.inputMode = 'none';
      if (document.activeElement !== el) el.focus({ preventScroll: true });
    }
    hideKeyboard();
  }, [box, keyboardUp, shrink, keyboardHeight, width, fullHeight]);

  const close = useCallback(() => {
    setState('off');
    setSearching(false);
    const el = box.current;
    if (el) {
      el.blur();
      el.inputMode = '';
    }
  }, [box]);

  const toKeyboard = useCallback(() => {
    setSearching(false);
    setState('leaving');
    const el = box.current;
    if (!el) return;
    const at = el.selectionStart;
    // Out and in again: a phone browser only looks at inputMode when the box gets the focus.
    el.blur();
    el.inputMode = '';
    el.focus({ preventScroll: true });
    el.setSelectionRange(at, at);
    setTimeout(showKeyboard, 60);
  }, [box]);

  // Leaving search: the cursor goes back to the message box, the phone's keyboard goes away.
  const setSearch = useCallback(
    (on: boolean) => {
      setSearching(on);
      if (on) return;
      box.current?.focus({ preventScroll: true });
      hideKeyboard();
    },
    [box]
  );

  // The keyboard has come over the emoji (or none came: a keyboard on Bluetooth).
  useEffect(() => {
    if (state !== 'leaving') return;
    const t = setTimeout(() => setState('off'), keyboardUp ? 320 : 1200);
    return () => clearTimeout(t);
  }, [state, keyboardUp]);

  // Turning the phone: the room is another one there.
  const openWidth = useRef(width);
  useEffect(() => {
    if (openWidth.current === width) return;
    openWidth.current = width;
    if (state !== 'off') close();
  }, [width, state, close]);

  useBackButtonClose(state === 'on', close);
  useBackButtonClose(state === 'on' && searching, () => setSearch(false));

  const shown = state !== 'off';
  const overKeyboard = searching && keyboardUp;
  const pad = shown ? Math.max(room + (overKeyboard ? SEARCH_ROOM : 0) - shrink, keyboardUp ? 0 : 180) : 0;
  return {
    on: state === 'on',
    shown,
    /** Room kept free under the message box, from the bottom of the page. */
    pad,
    /** The part of it that the keyboard covers (searching). */
    covered: overKeyboard ? Math.max(0, room - shrink) : 0,
    searching,
    setSearch,
    open,
    close,
    toKeyboard
  };
}
