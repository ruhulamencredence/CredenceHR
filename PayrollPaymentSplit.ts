/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// How a salary is divided over the employee's Bank / MFS / Cash accounts.
// payroll_payment_splits keeps the accounts and percentages a run was made
// with; the amounts always follow the run's net salary (it can change after
// the run is made: Edit, the MD's corrections) until the salary is paid.

type QueryDB = (sql: string, params?: any[]) => Promise<any>;

const r2 = (v: any) => Math.round(((Number(v) || 0) + Number.EPSILON) * 100) / 100;
// Three accounts at 33.33% are meant as the whole salary.
const isWhole = (pct: number) => pct >= 99.95;

/** Each account's amount; when they cover the whole salary the last one takes the rounding, so they add up to it exactly. */
export function splitAmounts(net: number, percentages: number[]): number[] {
  const total = percentages.reduce((s, p) => s + (Number(p) || 0), 0);
  const out = percentages.map((p) => r2(net * ((Number(p) || 0) / 100)));
  if (out.length && isWhole(total)) {
    out[out.length - 1] = r2(net - out.slice(0, -1).reduce((s, a) => s + a, 0));
  }
  return out;
}

/** Writes a run's split again from its net salary now. */
export async function syncPaymentSplits(queryDB: QueryDB, payrollId: number, net: number): Promise<void> {
  const rows: any[] = (await queryDB("SELECT * FROM payroll_payment_splits WHERE payroll_id = ?", [payrollId])) || [];
  rows.sort((a, b) => Number(a.id) - Number(b.id));
  const amounts = splitAmounts(net, rows.map((s) => Number(s.percentage)));
  for (let i = 0; i < rows.length; i++) {
    if (r2(rows[i].amount) === amounts[i]) continue;
    await queryDB("UPDATE payroll_payment_splits SET amount = ? WHERE id = ?", [amounts[i], rows[i].id]);
  }
}

export interface RunSplit {
  payroll_id: number;
  account_type: "bank" | "mfs" | "cash";
  account_label: string | null;
  bank_name: string | null;
  branch_name: string | null;
  provider: string | null;
  account_number: string | null;
  percentage: number;
  amount: number;
}

/**
 * Each run's split, and `rest`: the part of the salary no account covers
 * (accounts that add up to less than 100%), so it is never lost from the
 * sheet. A paid run keeps the amounts it was paid with.
 */
export async function loadRunSplits(queryDB: QueryDB, runs: any[]): Promise<Map<number, { splits: RunSplit[]; rest: number }>> {
  const out = new Map<number, { splits: RunSplit[]; rest: number }>();
  if (!runs.length) return out;
  const rows: any[] =
    (await queryDB(`SELECT * FROM payroll_payment_splits WHERE payroll_id IN (${runs.map(() => "?").join(",")}) ORDER BY id ASC`, runs.map((r) => r.id))) || [];
  const byRun = new Map<number, any[]>();
  for (const s of rows) {
    const id = Number(s.payroll_id);
    if (!byRun.has(id)) byRun.set(id, []);
    byRun.get(id)!.push(s);
  }
  for (const r of runs) {
    const mine = byRun.get(Number(r.id));
    if (!mine) continue;
    const net = r2(r.net_salary);
    const pct = mine.map((s) => Number(s.percentage) || 0);
    const amounts = r.payment_status === "paid" ? mine.map((s) => r2(s.amount)) : splitAmounts(net, pct);
    const rest = isWhole(pct.reduce((s, p) => s + p, 0)) ? 0 : Math.max(0, r2(net - amounts.reduce((s, a) => s + a, 0)));
    out.set(Number(r.id), { splits: mine.map((s, i) => ({ ...s, percentage: pct[i], amount: amounts[i] })), rest });
  }
  return out;
}
