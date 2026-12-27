// Shared by the QA suites: takes a month's days the way they go now — HR sends
// them, the HR Director reviews them, the MD's paper copy comes back — so
// Accounts may calculate (payroll_batches.status = 'calc').
// Money steps: toMdFinal() sends the calculated month to the MD and approves it.
const BASE = process.env.BASE || 'http://localhost:3100';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

const call = async (token, path, body, company, type = 'application/json') => {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'content-type': type, authorization: `Bearer ${token}`, ...(company ? { 'x-company-id': String(company) } : {}) },
    body: type === 'application/json' ? JSON.stringify(body) : body
  });
  const text = await r.text();
  return `${r.status}${r.ok ? '' : ` ${text.slice(0, 160)}`}`;
};

// Returns "" when every step was accepted, else the steps' answers.
export async function daysToAccounts(token, month, employees, company) {
  const steps = [
    await call(token, '/api/payroll/run-drafts', { month_year: month, employees }, company),
    await call(token, `/api/payroll/days-review/${month}/hrd-done`, { note: 'QA' }, company),
    await call(token, `/api/payroll/approval/${month}/files?stage=md&name=md.pdf`, PDF, company, 'application/pdf'),
    await call(token, `/api/payroll/days-review/${month}/md-back`, { changes: false, signed: true, received_date: `${month}-28` }, company)
  ];
  return steps.every((s) => s === '200' || s === '201') ? '' : `days steps ${steps.join(' | ')}`;
}

export async function toMdFinal(token, month, company) {
  const steps = [
    await call(token, `/api/payroll/approval/${month}/to-md-final`, {}, company),
    await call(token, `/api/payroll/approval/${month}/md-final`, { action: 'approve' }, company)
  ];
  return steps.every((s) => s === '200') ? '' : `MD steps ${steps.join(' | ')}`;
}
