// An employee's Bill Claim number, the same everywhere. Claims filed from
// 14 Dec 2026 have a reference number — YYMM + a monthly 4-digit count,
// 26120001 (billClaimRef.ts); older ones are BC-1042 (their record id).
// (CB-… is a Disbursement Bill — a different record.)
export const claimNo = (id: number | string | null | undefined, ref?: string | null) => (ref ? String(ref) : id ? `BC-${id}` : '');

// "BC-1042", "bc1042" or "1042" -> 1042 (for search boxes); otherwise null.
export const parseClaimNo = (q: string): number | null => {
  const m = /^\s*(?:bc-?|#)?(\d+)\s*$/i.exec(q || '');
  return m ? Number(m[1]) : null;
};
