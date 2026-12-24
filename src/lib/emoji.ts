/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Every emoji for Chat's picker (components/chat/EmojiPicker.tsx), each with English and Bangla words to search by.
// The list itself is emojiFull.json — [emoji, words, Emoji version, the 5 skin tones] by group — made from emojibase-data
// 18 (MIT, (c) Miles Johnson) plus our own words. It is its own file, fetched when Chat opens, so the app's first page
// does not carry it.
//   - one this device has no picture for (an old phone; country flags on Windows) is left out;
//   - the skin tone picked for an emoji is remembered on this device and used the next time.
import { useEffect, useState } from 'react';

export interface EmojiRow {
  e: string;
  words: string;
  skins?: string[];
}
export interface EmojiGroup {
  id: string;
  label: string;
  items: EmojiRow[];
}

// ---- What this device can draw ----------------------------------------------
// Drawn in red and in blue: a real emoji keeps its own colours, a missing one (an empty box, plain letters) takes the
// pen's. One put together from others (👩‍🚀) that is not known is drawn as its parts, side by side: too wide.
function makeTester(): ((e: string) => boolean) | null {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 20;
    const x = c.getContext('2d', { willReadFrequently: true });
    if (!x) return null;
    x.font = '16px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
    x.textBaseline = 'top';
    const one = x.measureText('😀').width;
    const drawn = (e: string, color: string) => {
      x.clearRect(0, 0, 20, 20);
      x.fillStyle = color;
      x.fillText(e, 0, 2);
      return x.getImageData(0, 0, 20, 20).data;
    };
    const test = (e: string) => {
      if (x.measureText(e).width > one * 1.4) return false;
      const red = drawn(e, '#f00');
      const blue = drawn(e, '#00f');
      let penned = 0;
      let any = false;
      for (let i = 0; i < red.length; i += 4) {
        if (red[i + 3]) any = true;
        if (Math.abs(red[i] - blue[i]) > 100 && ++penned > 3) return false;
      }
      return any;
    };
    // A browser that does not let a page read its own drawing: show everything.
    return test('😀') ? test : null;
  } catch {
    return null;
  }
}

// The ones this device has no picture for. Tried a few at a time, so nothing on the screen waits for it, and remembered
// for a week (an update of the phone brings new ones).
const MISSING_KEY = 'chr_chat_emoji_missing';
async function missingHere(list: string[]): Promise<Set<string>> {
  const by = `${navigator.userAgent}|${list.length}`;
  try {
    const v = JSON.parse(localStorage.getItem(MISSING_KEY) || 'null');
    if (v?.by === by && Date.now() - v.at < 7 * 24 * 3600 * 1000 && Array.isArray(v.list)) return new Set(v.list);
  } catch {
    // tried again below
  }
  const test = makeTester();
  if (!test) return new Set();
  const out: string[] = [];
  let since = performance.now();
  for (const e of list) {
    if (!test(e)) out.push(e);
    if (performance.now() - since > 8) {
      await new Promise((r) => setTimeout(r));
      since = performance.now();
    }
  }
  try {
    localStorage.setItem(MISSING_KEY, JSON.stringify({ by, at: Date.now(), list: out }));
  } catch {
    // storage blocked — tried again the next time
  }
  return new Set(out);
}

let loaded: EmojiGroup[] | null = null;
let loading: Promise<EmojiGroup[]> | null = null;
const rowOf = new Map<string, EmojiRow>();
export function loadEmoji(): Promise<EmojiGroup[]> {
  if (!loading) {
    loading = import('./emojiFull.json')
      .then(async (m) => {
        const all = m.default as unknown as { id: string; label: string; items: [string, string, number, string?][] }[];
        // Up to Emoji 4 (2016) every device the app runs on has them; flags depend on the device, so all of those are tried.
        const missing = await missingHere(all.flatMap((g) => g.items.filter(([, , v]) => g.id === 'flags' || v > 4).map(([e]) => e)));
        loaded = all
          .map((g) => ({
            id: g.id,
            label: g.label,
            items: g.items
              .filter(([e]) => !missing.has(e))
              .map(([e, words, , skins]) => ({ e, words, ...(skins ? { skins: skins.split(' ') } : {}) }))
          }))
          .filter((g) => g.items.length);
        for (const g of loaded)
          for (const r of g.items) {
            rowOf.set(r.e, r);
            r.skins?.forEach((s) => rowOf.set(s, r));
          }
        return loaded;
      })
      .catch((err) => {
        loading = null; // no connection: tried again the next time it is asked for
        throw err;
      });
  }
  return loading;
}
export function useEmojiGroups(): { groups: EmojiGroup[] | null; failed: boolean; retry: () => void } {
  const [groups, setGroups] = useState(loaded);
  const [failed, setFailed] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (groups) return;
    let on = true;
    loadEmoji().then((g) => on && setGroups(g), () => on && setFailed(true));
    return () => {
      on = false;
    };
  }, [groups, n]);
  return { groups, failed, retry: () => (setFailed(false), setN((x) => x + 1)) };
}

// Every word typed has to be there; the ones that begin with what was typed come first.
const norm = (s: string) => s.normalize('NFC').toLowerCase();
export const searchWords = (q: string) => norm(q).split(/\s+/).filter(Boolean);
export const hasWords = (text: string, words: string[]) => words.every((w) => norm(text).includes(w));
export function searchEmoji(groups: EmojiGroup[], q: string): EmojiRow[] {
  const words = searchWords(q);
  const ranked: EmojiRow[][] = [[], [], []];
  for (const g of groups)
    for (const it of g.items) {
      if (!words.every((w) => it.words.includes(w))) continue;
      const all = ` ${it.words} `;
      ranked[words.every((w) => all.includes(` ${w} `)) ? 0 : words.every((w) => all.includes(` ${w}`)) ? 1 : 2].push(it);
    }
  return ranked.flat();
}

// ---- Skin tones ---------------------------------------------------------------
const TONE_KEY = 'chr_chat_emoji_tone';
export function readTones(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(TONE_KEY) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
export function rememberTone(base: string, picked: string): Record<string, string> {
  const all = readTones();
  if (picked === base) delete all[base];
  else all[base] = picked;
  try {
    localStorage.setItem(TONE_KEY, JSON.stringify(all));
  } catch {
    // storage blocked — it just isn't remembered
  }
  return all;
}
// The emoji with its tones, from the plain one or from any of its tones.
export const emojiRow = (e: string): EmojiRow | undefined => rowOf.get(e);
