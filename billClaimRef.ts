/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// A Bill Claim's reference number (14 Dec 2026): YYMM + a 4-digit number
// that starts again each month — 26120001, 26120002… (a 5th digit only past
// 9999 in one month). Given once, when the claim is filed, and never changed.
// One sequence for the whole group (every company), so a number is never
// used twice. Claims filed before this have none and keep showing BC-<id>
// (src/lib/claimNo.ts). Two claims filed at the same moment can't get the
// same number: bill_claims.ref_no is UNIQUE and a clash simply tries the next.

type Q = (sql: string, params?: any[]) => Promise<any>;

export async function assignBillClaimRef(queryDB: Q, claimId: number, day: string): Promise<string | null> {
  if (!/^\d{4}-\d{2}-\d{2}/.test(day)) return null;
  const ym = day.slice(2, 4) + day.slice(5, 7);
  // The next free number; if another claim took it at the same moment, wait
  // a few milliseconds and take the next — no gaps, no number twice.
  for (let attempt = 0; attempt < 30; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 10 + Math.floor(Math.random() * 40)));
    const rows: any[] =
      (await queryDB("/*unscoped*/ SELECT MAX(CAST(SUBSTRING(ref_no, 5) AS UNSIGNED)) AS m FROM bill_claims WHERE ref_no LIKE ?", [`${ym}%`])) || [];
    const ref = ym + String(Number(rows[0]?.m || 0) + 1).padStart(4, "0");
    try {
      const r: any = await queryDB("/*unscoped*/ UPDATE bill_claims SET ref_no = ? WHERE id = ? AND ref_no IS NULL", [ref, claimId]);
      if (Number(r?.affectedRows ?? 1) !== 1) {
        const cur: any[] = (await queryDB("/*unscoped*/ SELECT ref_no FROM bill_claims WHERE id = ?", [claimId])) || [];
        return cur[0]?.ref_no || null;
      }
      return ref;
    } catch (err: any) {
      if (err?.code !== "ER_DUP_ENTRY" && !/Duplicate entry/i.test(String(err?.message))) throw err;
    }
  }
  console.warn(`⚠️ Bill Claim #${claimId}: no reference number after 30 tries — it shows as BC-${claimId}.`);
  return null;
}

// What a claim is called everywhere on the server (reports, exports).
export const billClaimNo = (c: { id: number | string; ref_no?: string | null }) => (c.ref_no ? String(c.ref_no) : `BC-${c.id}`);
