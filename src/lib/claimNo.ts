// An employee's Bill Claim number, the same everywhere: BC-1042.
// (CB-… is a Disbursement Bill — a different record.)
export const claimNo = (id: number | string | null | undefined) => (id ? `BC-${id}` : '');

// "BC-1042", "bc1042" or "1042" -> 1042 (for search boxes); otherwise null.
export const parseClaimNo = (q: string): number | null => {
  const m = /^\s*(?:bc-?|#)?(\d+)\s*$/i.exec(q || '');
  return m ? Number(m[1]) : null;
};
