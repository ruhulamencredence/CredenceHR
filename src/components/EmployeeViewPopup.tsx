// Admin Panel -> Employees: clicking a row opens this read-only View of the
// Employee (the pencil still opens Edit). The same tabs as the Edit form,
// showing what that form shows and reading the same APIs — nothing new is
// opened up: the list row it starts from, then on demand
// /api/employees/:id/supervisors, /payment-accounts, /transfers, /change-log
// and /api/hr-ops/p360/:id/career, each guarded on the server as before.
// NID shows only its last 4 digits here (the Edit form still has it whole).
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Edit2, UserCircle2, ClipboardList, MapPin, GraduationCap, Users2, Landmark, History, Briefcase } from 'lucide-react';
import type { Employee, EmployeeSupervisor, EmployeePaymentAccount, EmployeeTransfer, EmployeeChangeLogEntry, Branch } from '../types';
import { UserAvatar } from './UserAvatar';
import { apiUrl } from '../lib/api';
import { HistoryEntryCard, buildHistoryTimeline } from './EmployeeChangeHistory';

type ViewTab = 'overview' | 'status' | 'contact' | 'career' | 'supervisor' | 'payment' | 'history';
const TABS: { key: ViewTab; label: string; short: string; icon: React.ReactNode }[] = [
  { key: 'overview', label: 'Overview', short: 'Overview', icon: <UserCircle2 className="w-3.5 h-3.5" /> },
  { key: 'status', label: 'Status', short: 'Status', icon: <ClipboardList className="w-3.5 h-3.5" /> },
  { key: 'contact', label: 'Personal Contact', short: 'Personal', icon: <MapPin className="w-3.5 h-3.5" /> },
  { key: 'career', label: 'Experience & Education', short: 'Career', icon: <GraduationCap className="w-3.5 h-3.5" /> },
  { key: 'supervisor', label: 'Supervisor', short: 'Supervisor', icon: <Users2 className="w-3.5 h-3.5" /> },
  { key: 'payment', label: 'Payment', short: 'Payment', icon: <Landmark className="w-3.5 h-3.5" /> },
  { key: 'history', label: 'History', short: 'History', icon: <History className="w-3.5 h-3.5" /> }
];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = (v: any) => {
  const s = v ? String(v).slice(0, 10) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  return `${s.slice(8, 10)}-${MONTHS[Number(s.slice(5, 7)) - 1]}-${s.slice(0, 4)}`;
};
const serviceLength = (joining: any) => {
  const s = joining ? String(joining).slice(0, 10) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const j = new Date(`${s}T00:00:00Z`);
  const now = new Date();
  let months = (now.getUTCFullYear() - j.getUTCFullYear()) * 12 + (now.getUTCMonth() - j.getUTCMonth());
  if (now.getUTCDate() < j.getUTCDate()) months--;
  if (months < 0) return '';
  const y = Math.floor(months / 12);
  const m = months % 12;
  return [y ? `${y} yr` : '', `${m} mo`].filter(Boolean).join(' ');
};
const maskNid = (v: any) => {
  const s = String(v || '').trim();
  return s ? (s.length > 4 ? `•••••• ${s.slice(-4)}` : s) : '';
};
const address = (...parts: any[]) => parts.map((p) => String(p || '').trim()).filter(Boolean).join(', ');

// One label / value; an empty value shows "—".
const KV: React.FC<{ k: string; v?: React.ReactNode; wide?: boolean }> = ({ k, v, wide }) => (
  <div className={wide ? 'sm:col-span-2 lg:col-span-3' : ''}>
    <p className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-500 mb-0.5">{k}</p>
    <p className="text-sm font-semibold text-slate-900 break-words">{v === undefined || v === null || v === '' ? <span className="text-slate-300">—</span> : v}</p>
  </div>
);
const Card: React.FC<{ title: string; children: React.ReactNode; className?: string }> = ({ title, children, className = '' }) => (
  <section className={`liquid-glass-inset rounded-[20px] p-4 ${className}`}>
    <h4 className="text-[11px] font-bold uppercase tracking-wider text-violet-700 mb-3">{title}</h4>
    <div className="grid grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-3">{children}</div>
  </section>
);

export const EmployeeViewPopup: React.FC<{
  token: string;
  emp: Employee;
  branches: Branch[];
  onEdit: () => void;
  onClose: () => void;
}> = ({ token, emp, branches, onEdit, onClose }) => {
  const [tab, setTab] = useState<ViewTab>('overview');
  const [supervisors, setSupervisors] = useState<EmployeeSupervisor[] | null>(null);
  const [payments, setPayments] = useState<EmployeePaymentAccount[] | null>(null);
  const [career, setCareer] = useState<{ experience: any[]; education: any[] } | null>(null);
  const [history, setHistory] = useState<{ transfers: EmployeeTransfer[]; changes: EmployeeChangeLogEntry[] } | null>(null);
  const [emergency, setEmergency] = useState<{ name: string; relation: string; phone: string }[]>([]);
  const [errors, setErrors] = useState<Partial<Record<ViewTab, string>>>({});
  const e: any = emp;
  const headers = { Authorization: `Bearer ${token}` };

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => ev.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const get = async (url: string) => {
    const r = await fetch(apiUrl(url), { headers });
    if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error || 'Could not load this part.');
    return r.json();
  };
  const fail = (t: ViewTab) => (err: any) => setErrors((x) => ({ ...x, [t]: err?.message || 'Could not load this part.' }));

  // Supervisors show on the Overview too, so they load at once; the rest when
  // their tab is opened.
  useEffect(() => {
    get(`/api/employees/${emp.id}/supervisors`).then(setSupervisors).catch(fail('supervisor'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emp.id]);
  useEffect(() => {
    if (tab === 'contact') get(`/api/employees/${emp.id}/emergency-contacts`).then((d) => setEmergency(d.contacts || [])).catch(fail('contact'));
    if (tab === 'payment' && !payments) get(`/api/employees/${emp.id}/payment-accounts`).then(setPayments).catch(fail('payment'));
    if (tab === 'career' && !career) get(`/api/hr-ops/p360/${emp.id}/career`).then(setCareer).catch(fail('career'));
    if (tab === 'history' && !history)
      Promise.all([get(`/api/employees/${emp.id}/transfers`), get(`/api/employees/${emp.id}/change-log`)])
        .then(([transfers, changes]) => setHistory({ transfers, changes }))
        .catch(fail('history'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, emp.id]);

  const branch = e.branch_id ? branches.find((b) => b.id === Number(e.branch_id)) : undefined;
  const branchLabel = branch?.branch_name || e.branch || '';
  const branchType = branch ? (branch.branch_type === 'project_site' ? 'Project Side' : 'Head Office') : '';
  const direct = (supervisors || []).filter((s) => s.is_direct);
  const loading = <p className="text-xs text-slate-400 py-6 text-center">Loading…</p>;
  const errorOf = (t: ViewTab) => errors[t] && <p className="text-xs text-rose-600 py-4">{errors[t]}</p>;

  const chip = (text: string, cls: string) => <span className={`text-[11px] font-semibold rounded-full px-2.5 py-0.5 ${cls}`}>{text}</span>;

  return createPortal(
    <div className="fixed inset-0 z-50 liquid-glass-backdrop flex items-stretch sm:items-center justify-center sm:p-4" onMouseDown={(ev) => ev.target === ev.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={`Employee — ${emp.name}`} className="liquid-glass liquid-glass-in w-full max-w-6xl h-full sm:h-auto sm:max-h-[92vh] overflow-y-auto rounded-none sm:rounded-[32px]">
        <div className="sticky top-0 z-10 bg-white/70 backdrop-blur-md border-b border-slate-900/5">
          <div className="flex items-start gap-4 px-5 sm:px-7 pt-5 pb-3">
            <UserAvatar userId={emp.user_id ?? null} name={emp.name} token={token} className="w-14 h-14 sm:w-16 sm:h-16 text-lg rounded-2xl shrink-0" />
            <div className="min-w-0 flex-1">
              <h3 className="text-lg sm:text-xl font-bold text-slate-900 truncate">{emp.name}</h3>
              <p className="text-xs sm:text-[13px] text-slate-500">{[emp.employee_id, emp.designation, emp.department].filter(Boolean).join(' · ') || '—'}</p>
              <div className="flex flex-wrap gap-1.5 mt-2">
                {chip(emp.is_active ? 'Active' : 'Inactive', emp.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500')}
                {chip(emp.user_id ? 'Has Login' : 'No login', emp.user_id ? 'bg-violet-50 text-violet-700' : 'bg-slate-100 text-slate-500')}
                {branchLabel && chip([branchLabel, branchType].filter(Boolean).join(' · '), 'bg-slate-100 text-slate-600')}
                {fmtDate(e.joining_date) && chip(`Joined ${fmtDate(e.joining_date)}`, 'bg-slate-100 text-slate-600')}
              </div>
            </div>
            <button type="button" onClick={onEdit} className="liquid-glass-button rounded-full px-4 py-2 text-sm font-semibold inline-flex items-center gap-1.5 shrink-0">
              <Edit2 className="w-3.5 h-3.5" /> Edit
            </button>
            <button type="button" onClick={onClose} aria-label="Close" className="liquid-glass-chip w-9 h-9 rounded-full grid place-items-center text-slate-600 shrink-0">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-4 sm:flex gap-1 px-3 sm:px-6">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key)}
                className={`flex flex-col sm:flex-row items-center gap-1 px-2 sm:px-3 py-2 text-[11px] sm:text-xs font-semibold border-b-2 transition-colors ${tab === t.key ? 'border-violet-600 text-violet-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
              >
                {t.icon}
                <span className="sm:hidden">{t.short}</span>
                <span className="hidden sm:inline">{t.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="p-4 sm:p-6">
          {tab === 'overview' && (
            <div className="grid lg:grid-cols-2 gap-4">
              <Card title="Employee info">
                <KV k="Employee ID" v={emp.employee_id} />
                <KV k="Designation" v={emp.designation} />
                <KV k="Department" v={emp.department} />
                <KV k="Email" v={emp.email} />
                <KV k="Official Contact No." v={emp.phone} />
                <KV k="Extension" v={e.extension_no} />
                <KV k="Joining Date" v={fmtDate(e.joining_date)} />
                <KV k="Device PIN" v={e.zk_device_pin} />
                <KV k="Branch" v={branchLabel} />
              </Card>
              <Card title="Personal details">
                <KV k="Gender" v={e.gender} />
                <KV k="Date of Birth" v={fmtDate(e.date_of_birth)} />
                <KV k="Blood Group" v={e.blood_group} />
                <KV k="Nationality" v={e.nationality} />
                <KV k="Marital Status" v={e.marital_status} />
                <KV k="Religion" v={e.religion} />
                <KV k="NID / SSN" v={maskNid(e.nid_ssn)} />
                <KV k="Middle Name" v={e.middle_name} />
                <KV k="Foreigner" v={e.is_foreigner ? 'Yes' : ''} />
              </Card>
              <Card title="Job status">
                <KV k="Job Status" v={e.job_status} />
                <KV k="Category" v={e.employment_category} />
                <KV k="Job Base" v={e.job_base} />
                <KV k="Service length" v={serviceLength(e.joining_date)} />
                <KV k="Division" v={e.division} />
                <KV k="Unit" v={e.unit} />
              </Card>
              <Card title="Supervisor">
                {supervisors === null && !errors.supervisor ? (
                  <div className="col-span-full">{loading}</div>
                ) : (
                  <>
                    <KV k="Direct supervisor" v={direct.map((s) => s.supervisor_name).join(', ')} />
                    <KV k="Other supervisors" v={(supervisors || []).filter((s) => !s.is_direct).map((s) => s.supervisor_name).join(', ')} />
                    <KV k="Department supervisor" v={e.reports_to_name} />
                  </>
                )}
              </Card>
            </div>
          )}

          {tab === 'status' && (
            <div className="grid lg:grid-cols-2 gap-4">
              <Card title="Job">
                <KV k="Job Status" v={e.job_status} />
                <KV k="Since" v={fmtDate(e.job_status_effective_date)} />
                <KV k="Review Month" v={e.review_month} />
                <KV k="Job Base" v={e.job_base} />
                <KV k="Since" v={fmtDate(e.job_base_effective_date)} />
                <KV k="Status since" v={fmtDate(e.status_effective_date)} />
                <KV k="Employment Category" v={e.employment_category} />
                <KV k="Since" v={fmtDate(e.employment_category_effective_date)} />
                <KV k="Designation since" v={fmtDate(e.designation_effective_date)} />
              </Card>
              <Card title="Place">
                <KV k="Division" v={e.division} />
                <KV k="Branch" v={branchLabel} />
                <KV k="Branch type" v={branchType} />
                <KV k="Unit" v={e.unit} />
                <KV k="Department" v={emp.department} />
                <KV k="Active" v={emp.is_active ? 'Yes' : 'No'} />
              </Card>
            </div>
          )}

          {tab === 'contact' && (
            <div className="grid lg:grid-cols-2 gap-4">
              <Card title="Personal contact" className="lg:col-span-2">
                <KV k="Personal Mobile" v={e.mobile} />
                <KV k="Telephone" v={e.telephone} />
                <KV k="Personal Email" v={e.personal_email} />
                {[0, 1].map((i) => (
                  <KV key={i} k={`Emergency number ${i + 1}`} v={emergency[i] ? [emergency[i].phone, emergency[i].name, emergency[i].relation].filter(Boolean).join(' · ') : null} />
                ))}
                {errorOf('contact')}
              </Card>
              <Card title="Present address">
                <KV k="Address" v={e.present_address} wide />
                <KV k="City" v={e.present_city} />
                <KV k="State" v={e.present_state} />
                <KV k="Country" v={e.present_country} />
                <KV k="ZIP" v={e.present_zip} />
              </Card>
              <Card title="Permanent address">
                <KV k="Address" v={e.permanent_address} wide />
                <KV k="City" v={e.permanent_city} />
                <KV k="State" v={e.permanent_state} />
                <KV k="Country" v={e.permanent_country} />
                <KV k="ZIP" v={e.permanent_zip} />
              </Card>
            </div>
          )}

          {tab === 'career' &&
            (errorOf('career') ||
              (!career ? (
                loading
              ) : (
                <div className="grid lg:grid-cols-2 gap-4">
                  <section className="liquid-glass-inset rounded-[20px] p-4">
                    <h4 className="text-[11px] font-bold uppercase tracking-wider text-violet-700 mb-3">Previous experience</h4>
                    {career.experience.length === 0 ? (
                      <p className="text-xs text-slate-400">None recorded.</p>
                    ) : (
                      <ul className="space-y-2">
                        {career.experience.map((x: any) => (
                          <li key={x.id} className="text-sm text-slate-800">
                            <Briefcase className="w-3.5 h-3.5 inline mr-1.5 text-slate-400" />
                            <span className="font-semibold">{x.designation || '—'}</span>, {x.company_name}
                            <span className="block text-xs text-slate-500 pl-5">{x.from_date || '?'} – {x.to_date || 'present'}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                  <section className="liquid-glass-inset rounded-[20px] p-4">
                    <h4 className="text-[11px] font-bold uppercase tracking-wider text-violet-700 mb-3">Education</h4>
                    {career.education.length === 0 ? (
                      <p className="text-xs text-slate-400">None recorded.</p>
                    ) : (
                      <ul className="space-y-2">
                        {career.education.map((x: any) => (
                          <li key={x.id} className="text-sm text-slate-800">
                            <GraduationCap className="w-3.5 h-3.5 inline mr-1.5 text-slate-400" />
                            <span className="font-semibold">{x.degree}</span>
                            {x.institute ? `, ${x.institute}` : ''}
                            {x.passing_year && <span className="block text-xs text-slate-500 pl-5">{x.passing_year}</span>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </div>
              )))}

          {tab === 'supervisor' &&
            (errorOf('supervisor') ||
              (!supervisors ? (
                loading
              ) : supervisors.length === 0 ? (
                <p className="text-xs text-slate-400 py-6 text-center">No supervisor set.</p>
              ) : (
                <div className="liquid-glass-inset rounded-[20px] overflow-hidden">
                  <table className="min-w-full text-sm">
                    <thead className="text-[11px] uppercase tracking-wider text-slate-500 text-left">
                      <tr><th className="px-4 py-2.5">Supervisor</th><th className="px-4 py-2.5">Employee ID</th><th className="px-4 py-2.5">Direct</th><th className="px-4 py-2.5">From</th></tr>
                    </thead>
                    <tbody>
                      {supervisors.map((s) => (
                        <tr key={s.id} className="border-t border-slate-900/5">
                          <td className="px-4 py-2.5 font-semibold text-slate-900">{s.supervisor_name}</td>
                          <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{s.supervisor_employee_code || '—'}</td>
                          <td className="px-4 py-2.5">{s.is_direct ? 'Yes' : 'No'}</td>
                          <td className="px-4 py-2.5">{fmtDate(s.effective_date) || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )))}

          {tab === 'payment' &&
            (errorOf('payment') ||
              (!payments ? (
                loading
              ) : payments.length === 0 ? (
                <p className="text-xs text-slate-400 py-6 text-center">No payment account set — salary is paid in cash.</p>
              ) : (
                <div className="grid lg:grid-cols-2 gap-4">
                  {payments.map((p) => (
                    <Card key={p.id} title={`${p.account_label || (p.account_type === 'mfs' ? 'Mobile banking' : p.account_type === 'cash' ? 'Cash' : 'Bank')} · ${p.percentage}%${p.is_active ? '' : ' · inactive'}`}>
                      <KV k="Type" v={p.account_type === 'mfs' ? 'MFS' : p.account_type === 'cash' ? 'Cash' : 'Bank'} />
                      <KV k={p.account_type === 'mfs' ? 'Provider' : 'Bank'} v={p.account_type === 'mfs' ? p.provider : p.bank_name} />
                      <KV k="Branch" v={p.branch_name} />
                      <KV k="Account No." v={p.account_number} />
                      <KV k="Account Name" v={p.account_name} />
                      <KV k="Routing No." v={p.routing_number} />
                    </Card>
                  ))}
                </div>
              )))}

          {tab === 'history' &&
            (errorOf('history') ||
              (!history ? (
                loading
              ) : (() => {
                const entries = buildHistoryTimeline(history.transfers, history.changes);
                return entries.length === 0 ? (
                  <p className="text-xs text-slate-400 py-6 text-center">No changes recorded yet.</p>
                ) : (
                  <ol className="space-y-2">
                    {entries.map((h) => (
                      <li key={h.key}>
                        <HistoryEntryCard entry={h} />
                      </li>
                    ))}
                  </ol>
                );
              })()))}
        </div>
      </div>
    </div>,
    document.body
  );
};
