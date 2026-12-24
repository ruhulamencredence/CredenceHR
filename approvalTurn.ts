/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Whose turn is a pending approval request? One rule for every list that has
// to know it for many requests at once: Approve Application (GET
// /api/my-approvals) and the Admin Dashboard's Pending Leave Application
// (GET /api/leave-applications/pending). Deciding itself is checked again by
// performApprovalAction in server.ts.

type QueryDB = (sql: string, params?: any[]) => Promise<any>;

export interface TurnContext {
  // `${template_id}:${step_order}` -> its approvers
  templateApprovers: Map<string, number[]>;
  // the old global chain: step_order -> its row
  chainByStep: Map<number, any>;
}

export const autoStepCount = (r: any) => (r?.supervisor_step_user_id ? 1 : 0) + (r?.head_step_user_id ? 1 : 0);
export const onHeadStep = (r: any) => !!r?.head_step_user_id && Number(r.current_step) === (r?.supervisor_step_user_id ? 2 : 1);

export async function loadTurnContext(queryDB: QueryDB, getApprovalChain: () => Promise<any[]>): Promise<TurnContext> {
  const [rows, chain] = await Promise.all([
    queryDB(
      `SELECT s.template_id, s.step_order, sa.user_id
       FROM approval_template_step_approvers sa
       JOIN approval_template_steps s ON s.id = sa.step_id`
    ),
    getApprovalChain()
  ]);
  const templateApprovers = new Map<string, number[]>();
  for (const r of rows || []) {
    const key = `${r.template_id}:${r.step_order}`;
    if (!templateApprovers.has(key)) templateApprovers.set(key, []);
    templateApprovers.get(key)!.push(Number(r.user_id));
  }
  return { templateApprovers, chainByStep: new Map<number, any>((chain || []).map((s: any) => [Number(s.step_order), s])) };
}

// The people on the request's current Layer.
export function turnUserIds(r: any, ctx: TurnContext): number[] {
  if (Number(r.awaiting_approver) === 1) return [];
  // Ad-hoc approver asked in: only theirs until they approve.
  if (r.adhoc_approver_id) return [Number(r.adhoc_approver_id)];
  // Department Supervisor auto-layer (Part 6) — step 1 is the Supervisor when
  // supervisor_step_user_id is set; it shifts the Template's steps by one.
  if (r.supervisor_step_user_id && Number(r.current_step) === 1) return [Number(r.supervisor_step_user_id)];
  if (onHeadStep(r)) return [Number(r.head_step_user_id)];
  if (r.template_id) return ctx.templateApprovers.get(`${r.template_id}:${Number(r.current_step) - autoStepCount(r)}`) || [];
  const step = ctx.chainByStep.get(Number(r.current_step));
  return step ? [Number(step.user_id)] : [];
}

export function isMyTurn(r: any, me: { id: number; role: string }, ctx: TurnContext): boolean {
  const myId = Number(me.id);
  const superOnOthers = me.role === "superadmin" && Number(r.requested_by) !== myId;
  // No approver yet: it shows in a Superadmin's queue (never their own).
  if (Number(r.awaiting_approver) === 1) return superOnOthers;
  // Its Layer has nobody active on it: a Superadmin decides meanwhile.
  if (r.stuck_since && !r.adhoc_approver_id && superOnOthers) return true;
  return turnUserIds(r, ctx).includes(myId);
}
