/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// "@Name" in a group chat, used by the app and the server (ChatRoutes.ts). Two members can share one name, so a name
// picked from the @ list is kept on the message by account id (payload {"mentions":[ids]}); the text holds only the name.

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
// A name as it is written after "@": some records carry a double or trailing space, which a sent message doesn't keep.
export const mentionName = (name: unknown) => String(name ?? '').replace(/\s+/g, ' ').trim();
// "@Name" of anyone in `names`, the longest name first; the name has to end there (not "@Rahimul" for "Rahim").
export function mentionPattern(names: string[]): RegExp | null {
  const list = [...new Set(names.map(mentionName).filter(Boolean))].sort((a, b) => b.length - a.length);
  return list.length ? new RegExp(`@(${list.map((n) => escapeRegExp(n).replace(/ /g, '\\s+')).join('|')})(?![\\p{L}\\p{N}])`, 'gu') : null;
}

export interface MentionPerson {
  id: number;
  name: string;
}

// The picked ids (in the order they were picked) whose "@Name" is still in the text. A name written once keeps one id,
// the last picked: someone picked and then deleted for another person of the same name is not told.
export function keepMentions(content: string, people: MentionPerson[], picked: number[]): number[] {
  const pattern = content.includes('@') && picked.length ? mentionPattern(people.map((p) => p.name)) : null;
  if (!pattern) return [];
  const left = new Map<string, number>();
  for (const m of content.matchAll(pattern)) left.set(mentionName(m[1]), (left.get(mentionName(m[1])) || 0) + 1);
  const nameOf = new Map(people.map((p) => [Number(p.id), mentionName(p.name)]));
  const kept: number[] = [];
  for (const id of [...new Set(picked.map(Number))].reverse()) {
    const name = nameOf.get(id);
    const n = name ? left.get(name) || 0 : 0;
    if (!name || !n) continue;
    left.set(name, n - 1);
    kept.unshift(id);
  }
  return kept;
}

const mentionIdsOf = (payload: unknown): number[] => {
  try {
    const p = JSON.parse(String(payload || 'null'));
    return Array.isArray(p?.mentions) ? p.mentions.map(Number) : [];
  } catch {
    return [];
  }
};

// Whose profile "@Name" in a message is. One person when it is known; several when members share the name and the text
// does not say which (typed by hand); nobody when it can't be told: a picked person who has left the group, or a
// forwarded copy, whose name may be of someone else than the member of this group who carries it.
export function mentionTargets<T extends MentionPerson>(name: string, msg: { payload?: string | null; is_forwarded?: unknown }, members: T[]): T[] {
  const n = mentionName(name);
  const same = members.filter((m) => mentionName(m.name) === n);
  const picked = mentionIdsOf(msg.payload);
  const hit = same.filter((m) => picked.includes(Number(m.id)));
  if (hit.length) return hit;
  if (Number(msg.is_forwarded || 0) || picked.some((id) => !members.some((m) => Number(m.id) === id))) return [];
  return same;
}

// Is this message for me by name? Picked by id, "@all", or my name typed by hand (nobody picked).
export function mentionsMe(msg: { content?: string | null; payload?: string | null }, me: MentionPerson): boolean {
  const picked = mentionIdsOf(msg.payload);
  if (picked.includes(Number(me.id))) return true;
  try {
    if (JSON.parse(String(msg.payload || 'null'))?.all) return true;
  } catch {
    /* no payload */
  }
  return !picked.length && !!mentionPattern([me.name])?.test(String(msg.content || ''));
}
