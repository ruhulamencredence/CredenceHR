// hrServiceStatus.ts
// An Employee's service status (probation / confirmed / contract / separated)
// when HR hasn't set one in Service Details (employee_service). Read from
// what the record actually says — Job Status, Employment Category or Job
// Base containing "Probation", "Contract", "Permanent"… — and nothing is
// guessed: "Job Base" usually holds a place (Head Office / Project), which
// used to make everyone without Service Details show as "On Probation".
// Empty string = not known (no badge).
export function fallbackServiceStatus(e: { is_active?: any; job_status?: any; employment_category?: any; job_base?: any }): string {
  if (Number(e.is_active ?? 1) === 0) return "separated";
  const text = [e.job_status, e.employment_category, e.job_base]
    .map((v) => String(v ?? "").toLowerCase())
    .join(" ");
  if (/probation/.test(text)) return "probation";
  if (/contract/.test(text)) return "contract";
  if (/permanent|confirm|regular/.test(text)) return "confirmed";
  return "";
}

// Whether someone is still on probation, by the same rule as HR Operations'
// Quick Reports / the Admin Dashboard's probation card (HrQuickReports.ts):
// not confirmed, a probation end (Service Details, else joining date +
// probation months — the employee's, else HR Settings' default), and status
// "probation" — or no status at all, but then only when that end is within
// the last 6 months (so long-serving people without Service Details don't
// all count). Management Dashboard's "On probation" uses it too.
export function onProbation(
  e: { joining_date?: any; created_at?: any; is_active?: any; job_status?: any; employment_category?: any; job_base?: any },
  service: { probation_end_date?: any; probation_months?: any; confirmation_date?: any; service_status?: any } | null | undefined,
  defaultMonths: number,
  today: string
): boolean {
  const day = (v: any): string | null => {
    if (!v) return null;
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
    const s = String(v).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
  };
  if (day(service?.confirmation_date)) return false;
  const joining = day(e.joining_date) || day(e.created_at);
  let end = day(service?.probation_end_date);
  if (!end && joining) {
    const d = new Date(`${joining}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + Number(service?.probation_months ?? defaultMonths ?? 6));
    end = d.toISOString().slice(0, 10);
  }
  if (!end) return false;
  const status = String(service?.service_status || "") || fallbackServiceStatus(e);
  if (status === "probation") return true;
  if (status !== "") return false;
  const sixMonthsAgo = new Date(`${today}T00:00:00Z`);
  sixMonthsAgo.setUTCDate(sixMonthsAgo.getUTCDate() - 183);
  return end >= sixMonthsAgo.toISOString().slice(0, 10);
}
