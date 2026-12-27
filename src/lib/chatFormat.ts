/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Formatted text in Chat, written the WhatsApp way: *bold* _italic_ ~strike~ `code` ```block```, "1. " and "- " lists, "> " quote.
// The text keeps its signs; the server marks a new message {"fmt":1} (ChatRoutes.ts), and only a
// marked message is drawn formatted — anything else, and every older message, shows exactly as it was typed.
// Used by the app and the server.

export type Mark = 'b' | 'i' | 's' | 'c';
export type Inline = { text: string; at: number } | { mark: Mark; kids: Inline[]; at: number; end: number };
export type Block =
  | { type: 'text'; kids: Inline[] }
  | { type: 'ol' | 'ul'; items: { n: string; kids: Inline[] }[] }
  | { type: 'quote'; kids: Inline[] }
  | { type: 'mono'; text: string; at: number; end: number };

export const SIGN: Record<Mark, string> = { b: '*', i: '_', s: '~', c: '`' };
const MARK_OF: Record<string, Mark> = { '*': 'b', _: 'i', '~': 's', '`': 'c' };
const WORD = /[\p{L}\p{N}\p{M}]/u;
const word = (c: string | undefined) => !!c && WORD.test(c);
const space = (c: string | undefined) => !c || /\s/.test(c);
// A web address is never cut by a sign inside it; signs right after it still close.
const urlEnd = (s: string, i: number): number => {
  if (s[i] !== 'h') return 0;
  const m = /^https?:\/\/[^\s<>"']+/i.exec(s.slice(i, i + 2100));
  return m ? i + m[0].replace(/[*_~`.,;:!?)\]}]+$/, '').length : 0;
};
// Where the sign opened at `i` closes, or -1. A sign counts only at the edge of a word, on one line ("5*3*2" is not bold).
function closeOf(s: string, i: number): number {
  const c = s[i];
  if (word(s[i - 1]) || space(s[i + 1]) || s[i + 1] === c) return -1;
  for (let j = i + 1; j < s.length && s[j] !== '\n'; j++) {
    if (s[j] === c) {
      if (j > i + 1 && !space(s[j - 1]) && !word(s[j + 1])) return j;
    } else if (c !== '`') {
      const u = urlEnd(s, j);
      if (u) j = u - 1;
    }
  }
  return -1;
}
function inline(s: string, at: number): Inline[] {
  const out: Inline[] = [];
  let from = 0;
  let i = 0;
  while (i < s.length) {
    const u = urlEnd(s, i);
    if (u) {
      i = u;
      continue;
    }
    const mark = MARK_OF[s[i]];
    const end = mark ? closeOf(s, i) : -1;
    if (end < 0) {
      i++;
      continue;
    }
    if (i > from) out.push({ text: s.slice(from, i), at: at + from });
    const inner = s.slice(i + 1, end);
    out.push({ mark, at: at + i, end: at + end + 1, kids: mark === 'c' ? [{ text: inner, at: at + i + 1 }] : inline(inner, at + i + 1) });
    i = from = end + 1;
  }
  if (from < s.length) out.push({ text: s.slice(from), at: at + from });
  return out;
}

const LINE = /^(?:(\d{1,3})\. |([-*]) |(> ))(?=\S)/;
export function parseChat(text: string): Block[] {
  const out: Block[] = [];
  const lines = (part: string, at: number) => {
    let pos = 0;
    let plain: [number, number] | null = null; // the plain lines in a row, as one piece
    const flush = () => {
      if (plain) out.push({ type: 'text', kids: inline(part.slice(plain[0], plain[1]), at + plain[0]) });
      plain = null;
    };
    for (const line of part.split('\n')) {
      const end = pos + line.length;
      const m = LINE.exec(line);
      if (!m) plain = [plain ? plain[0] : pos, end];
      else {
        flush();
        const kids = inline(line.slice(m[0].length), at + pos + m[0].length);
        const last = out[out.length - 1];
        const type = m[1] ? 'ol' : m[2] ? 'ul' : 'quote';
        if (type === 'quote') out.push({ type, kids });
        else if (last && last.type === type && pos > 0) last.items.push({ n: m[1] || '', kids });
        else out.push({ type, items: [{ n: m[1] || '', kids }] });
      }
      pos = end + 1;
    }
    flush();
  };
  let last = 0;
  for (const m of text.matchAll(/\n?```([\s\S]+?)```\n?/g)) {
    if (!m[1].trim()) continue;
    const at = m.index!;
    if (at > last) lines(text.slice(last, at), last);
    out.push({ type: 'mono', text: m[1].replace(/^\n|\n$/g, ''), at, end: at + m[0].length });
    last = at + m[0].length;
  }
  if (last < text.length) lines(text.slice(last), last);
  return out;
}

const hasMark = (kids: Inline[]): boolean => kids.some((k) => 'mark' in k);
export const hasFormat = (text: string): boolean => /[*_~`]|^(\d{1,3}\. |- |> )/m.test(text) && parseChat(text).some((b) => b.type !== 'text' || hasMark(b.kids));

const plainInline = (kids: Inline[]): string => kids.map((k) => ('mark' in k ? plainInline(k.kids) : k.text)).join('');
/** The words without their signs, for one-line previews and notifications. */
export const stripFormat = (text: string): string =>
  parseChat(text)
    .map((b) => (b.type === 'mono' ? b.text : 'items' in b ? b.items.map((it) => `${it.n ? `${it.n}.` : '•'} ${plainInline(it.kids)}`).join('\n') : plainInline(b.kids)))
    .join('\n');

export function isFormatted(payload: unknown): boolean {
  if (!payload || !String(payload).includes('"fmt"')) return false;
  try {
    return !!JSON.parse(String(payload))?.fmt;
  } catch {
    return false;
  }
}
/** A message's words as they read, without signs when it is a formatted one. */
export const wordsOf = (m: { content?: string | null; payload?: unknown }): string => (m.content && isFormatted(m.payload) ? stripFormat(m.content) : m.content || '');

// ---- The bar above the message box -------------------------------------------
export type FormatKind = Mark | 'ol' | 'ul' | 'quote';
// The part of the text to replace, with what, and what is selected afterwards.
export interface FormatEdit { from: number; to: number; insert: string; a: number; b: number }

const PREFIX = /^(?:\d{1,3}\. |[-*] |> )/;
const prefixIs = (kind: FormatKind, line: string) => (kind === 'ol' ? /^\d{1,3}\. / : kind === 'ul' ? /^[-*] / : /^> /).test(line);

// The selection without the spaces at its ends, and with whole words (a sign inside a word does nothing).
function tidy(t: string, a: number, b: number): [number, number] {
  while (a < b && /\s/.test(t[a])) a++;
  while (b > a && /\s/.test(t[b - 1])) b--;
  if (a === b) return [a, b];
  if (word(t[a])) while (a > 0 && word(t[a - 1])) a--;
  if (word(t[b - 1])) while (b < t.length && word(t[b])) b++;
  return [a, b];
}
// Where this sign stands around [a, b): just outside it (other signs may be between) or at its two ends inside.
function around(t: string, a: number, b: number, sign: string): [number, number] | null {
  for (let i = a - 1, j = b; i >= 0 && j < t.length && t[i] === t[j] && MARK_OF[t[i]]; i--, j++) if (t[i] === sign) return [i, j];
  for (let i = a, j = b - 1; i < j - 1 && t[i] === t[j] && MARK_OF[t[i]]; i++, j--) if (t[i] === sign) return [i, j];
  return null;
}
// Each line of the selection that has words, without its list or quote sign.
function pieces(t: string, a: number, b: number): [number, number][] {
  const out: [number, number][] = [];
  let pos = a;
  for (const line of t.slice(a, b).split('\n')) {
    const p = pos === 0 || t[pos - 1] === '\n' ? PREFIX.exec(line)?.[0].length || 0 : 0;
    const [x, y] = tidy(t, pos + p, pos + line.length);
    if (y > x) out.push([x, y]);
    pos += line.length + 1;
  }
  return out;
}
const lineSpan = (t: string, a: number, b: number): [number, number] => {
  const end = t.indexOf('\n', b > a && t[b - 1] === '\n' ? b - 1 : b);
  return [t.lastIndexOf('\n', a - 1) + 1, end < 0 ? t.length : end];
};

/** Is all of the selection already so? (Its button is lit, and takes it off.) */
export function isOn(t: string, a: number, b: number, kind: FormatKind): boolean {
  if (kind === 'ol' || kind === 'ul' || kind === 'quote') {
    const [x, y] = lineSpan(t, a, b);
    const ls = t.slice(x, y).split('\n').filter((l) => l.trim());
    return ls.length > 0 && ls.every((l) => prefixIs(kind, l));
  }
  const ps = pieces(t, a, b);
  return ps.length > 0 && ps.every(([x, y]) => !!around(t, x, y, SIGN[kind]));
}

export function applyFormat(t: string, a: number, b: number, kind: FormatKind): FormatEdit | null {
  const on = isOn(t, a, b, kind);
  if (kind === 'ol' || kind === 'ul' || kind === 'quote') {
    const [from, to] = lineSpan(t, a, b);
    let n = 0;
    const insert = t
      .slice(from, to)
      .split('\n')
      .map((l) => {
        if (!l.trim()) return l;
        const bare = l.replace(PREFIX, '');
        return on ? bare : `${kind === 'ol' ? `${++n}. ` : kind === 'ul' ? '- ' : '> '}${bare}`;
      })
      .join('\n');
    return insert === t.slice(from, to) ? null : { from, to, insert, a: from, b: from + insert.length };
  }
  const ps = pieces(t, a, b);
  if (!ps.length) return null;
  const sign = SIGN[kind];
  // [position, letters taken out, letters put in]
  const cuts: [number, number, string][] = [];
  for (const [x, y] of ps) {
    const had = around(t, x, y, sign);
    if (on && had) cuts.push([had[0], 1, ''], [had[1], 1, '']);
    else if (!on && !had) cuts.push([x, 0, sign], [y, 0, sign]);
  }
  if (!cuts.length) return null;
  const s = ps[0][0];
  const e = ps[ps.length - 1][1];
  const from = Math.min(s, cuts[0][0]);
  const to = Math.max(e, ...cuts.map(([p, d]) => p + d));
  let insert = '';
  let pos = from;
  for (const [p, d, put] of cuts) {
    insert += t.slice(pos, p) + put;
    pos = p + d;
  }
  insert += t.slice(pos, to);
  // The same words stay selected, so B and then I can be pressed one after the other.
  const one = ps.length === 1;
  const lead = !on ? (one ? 1 : 0) : 0;
  return { from, to, insert, a: on ? (one && cuts[0][0] < s ? s - 1 : from) : from + lead, b: on ? (one && cuts[1][0] >= e ? e - (cuts[0][0] < s ? 1 : 0) : from + insert.length) : from + insert.length - lead };
}

// ---- A new line inside a list or quote ------------------------------------------
/** A new line at [a, b) in the box: the list goes on ("1. " -> "2. ", the numbers below move up by one), and on an item
 *  with no words it ends. null = an ordinary new line. */
export function newLineEdit(t: string, a: number, b: number): FormatEdit | null {
  const from = t.lastIndexOf('\n', a - 1) + 1;
  const m = PREFIX.exec(t.slice(from, a));
  if (!m || (t.slice(0, a).split('```').length - 1) % 2) return null;
  const eol = t.indexOf('\n', b);
  const rest = t.slice(b, eol < 0 ? t.length : eol);
  if (!(t.slice(from + m[0].length, a) + rest).trim()) return { from, to: a, insert: '', a: from, b: from };
  const n = parseInt(m[0], 10);
  if (!n) return { from: a, to: b, insert: `\n${m[0]}`, a: a + 1 + m[0].length, b: a + 1 + m[0].length };
  if (n >= 999) return null;
  const sign = `\n${n + 1}. `;
  let insert = sign;
  let to = b;
  if (eol >= 0) {
    let next = n + 1;
    let moved = '';
    let end = eol;
    for (const line of t.slice(eol + 1).split('\n')) {
      if (!line.startsWith(`${next}. `) || next >= 999) break;
      moved += `\n${next + 1}${line.slice(String(next).length)}`;
      end += line.length + 1;
      next++;
    }
    if (moved) {
      insert += rest + moved;
      to = end;
    }
  }
  return { from: a, to, insert, a: a + sign.length, b: a + sign.length };
}
/** What is sent: without the empty item a list ends with ("1. Cement\n2. "). */
export const dropEmptyItem = (t: string): string => {
  const [last, before] = t.split('\n').reverse();
  return before && PREFIX.test(before) && /^(?:\d{1,3}\.|[-*]|>) +$/.test(last) ? t.slice(0, t.length - last.length - 1) : t;
};
