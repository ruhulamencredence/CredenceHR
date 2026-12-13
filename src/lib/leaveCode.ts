// Short code for a leave day in the attendance reports (Month Wise, Date
// Wise, their PDFs and Excel): C = Casual, S = Sick, LWP = Leave without pay,
// any other type its first letter. "½" marks a half day, "(P)" a leave
// application that is still waiting for approval (not yet counted as Leave,
// and never shown as Absent).
export function leaveCode(type: string | null | undefined, pending = false, half = false): string {
  const t = String(type || '').toLowerCase();
  const base = t === 'casual' ? 'C' : t === 'sick' ? 'S' : t === 'without_pay' ? 'LWP' : (t.charAt(0) || 'L').toUpperCase();
  return `${base}${half ? '½' : ''}${pending ? '(P)' : ''}`;
}

// "Casual", "Sick", "Without pay", or the custom type with its first letter up.
export function leaveTypeLabel(type: string | null | undefined): string {
  const t = String(type || '').replace(/_/g, ' ').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : 'Leave';
}
