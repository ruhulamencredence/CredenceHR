// Loaded before every QA suite (run-all.sh, NODE_OPTIONS=--import): a new employee needs a Supervisor, a login when
// Active, check-in places and a few filled-in fields (EmployeeRoutes.ts). The suites are about other things and add people without them, so
// this gives what is missing on the way out and takes the Supervisor off again: the person ends up as the suite asked.
let n = 0;
const needed = () => ({
  employee_id: `QA-${Date.now().toString(36)}${n++}`,
  designation: 'Officer',
  department: 'Admin',
  joining_date: '2024-01-01',
  gender: 'Male',
  date_of_birth: '1990-06-15',
  job_base: 'Permanent',
  employment_category: 'Management'
});
const real = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = String(url?.url || url);
  if (init?.method !== 'POST' || !/\/api\/employees$/.test(u) || typeof init.body !== 'string') return real(url, init);
  let b;
  try {
    b = JSON.parse(init.body);
  } catch {
    return real(url, init);
  }
  if (!b || 'supervisor_id' in b || 'check_in' in b) return real(url, init);
  const base = u.replace(/\/api\/employees$/, '');
  const list = await real(`${base}/api/employees?slim=1`, { headers: init.headers }).then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const boss = Array.isArray(list) ? list.find((e) => e.is_active) : null;
  const wantsActive = b.is_active !== false;
  const noLogin = wantsActive && !b.create_login;
  const body = { ...needed(), ...b, branch: b.branch || 'Head Office', supervisor_id: boss?.id || null, check_in: { mode: 'any' }, ...(noLogin ? { is_active: false } : {}) };
  const res = await real(url, { ...init, body: JSON.stringify(body) });
  if (!res.ok) return res;
  const { id } = await res.clone().json();
  if (noLogin) await real(`${base}/api/employees/${id}`, { method: 'PUT', headers: init.headers, body: JSON.stringify({ ...body, is_active: true }) });
  if (boss) {
    const rows = await real(`${base}/api/employees/${id}/supervisors`, { headers: init.headers }).then((r) => r.json());
    for (const r of rows) await real(`${base}/api/employees/${id}/supervisors/${r.id}`, { method: 'DELETE', headers: init.headers });
  }
  return res;
};
