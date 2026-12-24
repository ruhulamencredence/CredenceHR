/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Changing someone's Supervisor while their requests still wait on the old
// one: whoever makes the change says who decides those — the old Supervisor
// (default) or the new one, all together or one by one. Nothing moves by
// itself while the old Supervisor can still act (24 Dec 2026).
//
//   save route -> saveWithWaitingChoice(...)
//     1. the change is tried and rolled back, to see which requests it touches
//     2. some, and no `waiting` choice sent -> 409 { needs_waiting_choice, items }
//        (the page asks with WaitingRequestsDialog and sends it again)
//     3. saved for real, the picked requests move, both go to the employee's
//        History.
// The engine itself (preview, move) is in server.ts.

export interface WaitingItem {
  id: number;
  employee_id: number;
  employee: string;
  type: string;
  detail: string;
  applied: string;
  from: string;
  to: string | null; // null = no Supervisor any more: the next approver
}
export type WaitingChoice = { mode: "keep" | "move" } | { mode: "each"; move: number[] };

type Preview = (employeeIds: number[], write: (() => Promise<unknown>) | null) => Promise<WaitingItem[]>;
type Move = (approvalRequestId: number) => Promise<boolean>;
type QueryDB = (sql: string, params?: any[]) => Promise<any>;

let engine: { preview: Preview; move: Move; queryDB: QueryDB } | null = null;
export function setSupervisorChangeEngine(e: { preview: Preview; move: Move; queryDB: QueryDB }) {
  engine = e;
}

export function parseWaitingChoice(raw: any): WaitingChoice | null {
  if (raw?.mode === "keep" || raw?.mode === "move") return { mode: raw.mode };
  if (raw?.mode === "each" && Array.isArray(raw.move)) return { mode: "each", move: raw.move.slice(0, 5000).map(Number).filter((n: number) => Number.isInteger(n) && n > 0) };
  return null;
}

export class WaitingChoiceNeeded extends Error {
  statusCode = 409;
  constructor(public items: WaitingItem[]) {
    super("Requests are still waiting on the old supervisor. Reload the page and choose who decides them.");
  }
}
// In a route's catch: true when the answer was the question itself.
export function askedForChoice(res: any, err: any): boolean {
  if (!(err instanceof WaitingChoiceNeeded)) return false;
  res.status(409).json({ error: err.message, needs_waiting_choice: true, items: err.items });
  return true;
}

// Requests of these employees that a change would leave with someone else
// than their Supervisor; write = null: as things are now.
export const waitingRequests = (employeeIds: number[], write: (() => Promise<unknown>) | null = null): Promise<WaitingItem[]> =>
  engine ? engine.preview(employeeIds, write) : Promise.resolve([]);

export async function settleWaiting(items: WaitingItem[], choice: WaitingChoice, actorId: number | null): Promise<{ moved: number; kept: number }> {
  const out = { moved: 0, kept: 0 };
  if (!engine) return out;
  const history = new Map<string, { employee: number; from: string; label: string; what: string[] }>();
  for (const x of items) {
    const wanted = choice.mode === "move" || (choice.mode === "each" && choice.move.includes(x.id));
    const moved = wanted && (await engine.move(x.id));
    if (wanted && !moved) continue; // decided meanwhile
    moved ? out.moved++ : out.kept++;
    const label = moved ? `Moved to ${x.to || "the next approver"}` : `Kept with ${x.from}`;
    const key = `${x.employee_id}|${x.from}|${label}`;
    if (!history.has(key)) history.set(key, { employee: x.employee_id, from: x.from, label, what: [] });
    history.get(key)!.what.push(`${x.type}${x.detail ? ` (${x.detail})` : ""}`);
  }
  for (const h of history.values()) {
    await engine
      .queryDB("INSERT INTO employee_change_log (employee_id, field_name, old_value, new_value, action_by) VALUES (?, 'waiting_requests', ?, ?, ?)", [
        h.employee,
        `Waiting on ${h.from}`,
        `${h.label}: ${h.what.join(", ")}`.slice(0, 4000),
        actorId
      ])
      .catch((err: any) => console.warn("⚠️ Could not log the waiting requests: " + err.message));
  }
  return out;
}

export async function saveWithWaitingChoice<T>(employeeIds: number[], rawChoice: any, actorId: number | null, write: () => Promise<T>): Promise<T> {
  const items = await waitingRequests(employeeIds, write);
  const choice = parseWaitingChoice(rawChoice);
  if (items.length && !choice) throw new WaitingChoiceNeeded(items);
  const result = await write();
  if (items.length && choice) await settleWaiting(items, choice, actorId);
  return result;
}
