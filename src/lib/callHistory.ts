/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat -> Calls: the recent calls. There is no table of calls — every call leaves one line in its chat
// (CallRoutes.ts logCall, GroupCallRoutes.ts post) and the list is read back from those lines, so calls
// made before the list existed are in it too. Used by the server (which lines are calls) and the page.

export type CallKind = 'audio' | 'video';
export interface CallLine {
  kind: CallKind;
  // answered: they talked · missed: nobody took it · declined · started / ended: a group call.
  what: 'answered' | 'missed' | 'declined' | 'started' | 'ended';
  // "3:12", "1:02:09" — answered and ended only.
  length?: string;
}

/** What a chat line says about a call, or null when it isn't one of the server's call lines. */
export function parseCallLine(text: string | null | undefined): CallLine | null {
  const t = String(text || '');
  if (!t.startsWith('📞 ')) return null;
  const s = t.slice(3).trim();
  const kind = (v: string): CallKind => (v.toLowerCase() === 'video' ? 'video' : 'audio');
  let m = /^(Audio|Video) call · ([\d:]+)$/.exec(s);
  if (m) return { kind: kind(m[1]), what: 'answered', length: m[2] };
  if ((m = /^Missed (audio|video) call$/.exec(s))) return { kind: kind(m[1]), what: 'missed' };
  if ((m = /^Group (audio|video) call ended · ([\d:]+)$/.exec(s))) return { kind: kind(m[1]), what: 'ended', length: m[2] };
  if ((m = / declined the (audio|video) call$/.exec(s))) return { kind: kind(m[1]), what: 'declined' };
  if ((m = / started a group (audio|video) call$/.exec(s))) return { kind: kind(m[1]), what: 'started' };
  return null;
}

/** One line as GET /api/calls/history gives it. */
export interface CallHistoryLine {
  id: number;
  room_id: number;
  sender_id: number;
  content: string;
  created_at: string;
}

export interface CallRow {
  id: number;
  roomId: number;
  at: string;
  kind: CallKind;
  out: boolean;
  missed: boolean;
  // Under the name, after the time: how long, "No answer", "Declined".
  note: string;
  // The same person's calls in a row on one day are one row: "Name (3)".
  count: number;
}

/** The rows of the list, newest first, from the lines (newest first). */
export function buildCallRows(lines: CallHistoryLine[], meId: number, dayOf: (iso: string) => string, onlyMissed = false): CallRow[] {
  const rows: CallRow[] = [];
  // A group call's length is in its "ended" line, which is newer than its "started" one.
  const ended = new Map<number, string>();
  for (const l of lines) {
    const c = parseCallLine(l.content);
    if (!c) continue;
    if (c.what === 'ended') {
      ended.set(l.room_id, c.length || '');
      continue;
    }
    const out = l.sender_id === meId;
    const missed = c.what === 'missed' && !out;
    let note = c.what === 'answered' ? c.length || '' : c.what === 'declined' ? 'Declined' : c.what === 'missed' && out ? 'No answer' : '';
    if (c.what === 'started') {
      note = ended.get(l.room_id) || '';
      ended.delete(l.room_id);
    }
    if (onlyMissed && !missed) continue;
    const prev = rows[rows.length - 1];
    if (prev && prev.roomId === l.room_id && prev.out === out && prev.missed === missed && dayOf(prev.at) === dayOf(l.created_at)) {
      prev.count++;
      continue;
    }
    rows.push({ id: l.id, roomId: l.room_id, at: l.created_at, kind: c.kind, out, missed, note, count: 1 });
  }
  return rows;
}
