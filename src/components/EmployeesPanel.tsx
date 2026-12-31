import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useElementHeight } from '../lib/useElementHeight';
import {
  Camera,
  Contact, Plus, Trash2, Edit2, X, Search, Eye, EyeOff, Mail, Phone, Briefcase, Building2, KeyRound, ShieldCheck,
  FolderKanban, LayoutGrid, UserCircle2, ClipboardList, MapPin, Users2, Star, Link2, ArrowLeftRight, History,
  Landmark, GraduationCap, FileSpreadsheet
} from 'lucide-react';
import { Employee, EmployeeSupervisor, EmployeePaymentAccount, EmployeeTransfer, EmployeeChangeLogEntry, User, Project, Department, Branch, AdminModuleKey, ADMIN_MODULES } from '../types';
import { UserAvatar } from './UserAvatar';
import { apiUrl } from '../lib/api';
import { Spinner } from './Spinner';
import { EmployeeChangeHistory, HistoryEntryCard, buildHistoryTimeline, HISTORY_FILTERS, HistoryFilter } from './EmployeeChangeHistory';
import { RecordFields, useNameSuggestions, refreshNameSuggestions } from './HrOps360Parts';
import { confirmDialog } from '../lib/confirmDialog';
import { LoadingBlock } from './LoadingBlock';
import { passwordProblem, PASSWORD_HINT } from '../lib/passwordPolicy';
import { useMyCompanies } from '../lib/company';

import { DateInput } from './DateInput';
import { ContactSimHint } from './ContactSimHint';
import { TransferForm } from './TransferForm';
import { SearchSelect, Combobox } from './Combobox';
import { EmployeeTeamCard, NewEmployeeTeam, SupervisorSourceTag } from './EmployeeTeamCard';
import { UnlinkedLoginsPopup } from './UnlinkedLoginsPopup';
import { EmployeeHeadcountSheet, employeeLayer, exportEmployees } from './EmployeeHeadcountSheet';
import { EmployeePhotos } from './EmployeePhotos';
import { DeptHeaderRow, GroupByBar, statsText, useDeptGrouping } from './DeptGroupRows';
import { EmployeeFilterBar } from './EmployeeFilterBar';
import { EmployeeViewPopup } from './EmployeeViewPopup';
import { CheckInCell, EmployeeCheckInBulkBar, EmployeeCheckInTab, NewEmployeeCheckIn, type NewCheckIn } from './EmployeeCheckIn';
import { fetchAskingWaiting } from '../lib/waitingRequests';
import { EmployeeWaitingRequests } from './EmployeeWaitingRequests';
// Add/Edit Employee modal tabs — Basic + Employee Info fields live under
// "info", the rest mirror the reference HR system's own tab split (Status /
// Contact / Supervisor), just restyled to this app's own design. "payment"
// (Bank/MFS payroll disbursement split) is this app's own addition, not part
// of that reference split.
// "career" (previous experience + education) saves into HR Operations'
// Employee 360 records (HrOps360Routes.ts) right after the Employee itself.
type EmployeeFormTab = 'info' | 'status' | 'contact' | 'career' | 'supervisor' | 'checkin' | 'payment' | 'history';

// `short` is the phone label (the tabs sit in a grid there, no sideways scroll).
const FORM_TABS: { key: EmployeeFormTab; label: string; short: string; icon: React.ReactNode }[] = [
  { key: 'info', label: 'Employee Info', short: 'Info', icon: <UserCircle2 className="w-3.5 h-3.5" /> },
  { key: 'status', label: 'Status', short: 'Status', icon: <ClipboardList className="w-3.5 h-3.5" /> },
  { key: 'contact', label: 'Personal Contact', short: 'Personal', icon: <MapPin className="w-3.5 h-3.5" /> },
  { key: 'career', label: 'Experience & Education', short: 'Career', icon: <GraduationCap className="w-3.5 h-3.5" /> },
  { key: 'supervisor', label: 'Supervisor', short: 'Supervisor', icon: <Users2 className="w-3.5 h-3.5" /> },
  { key: 'checkin', label: 'Check-in', short: 'Check-in', icon: <MapPin className="w-3.5 h-3.5" /> },
  { key: 'payment', label: 'Payment', short: 'Payment', icon: <Landmark className="w-3.5 h-3.5" /> },
  // Read-only audit trail: Department/Designation changes (employee_transfers)
  // merged with every other field changed by an Edit save (employee_change_log).
  { key: 'history', label: 'History', short: 'History', icon: <History className="w-3.5 h-3.5" /> }
];

interface EmployeesPanelProps {
  token: string;
  user: User;
  // Opens this login account's Module Access page (Users). Left out for
  // accounts that can't grant module access.
  onOpenModuleAccess?: (userId: number) => void;
  // Users module + its "Edit / Add" layer: may change where people check in
  // (Check-in tab, bulk bar) — the same as Module Access.
  canEditCheckIn?: boolean;
}

interface EmergencyRow {
  id: number | null;
  name: string;
  relation: string;
  phone: string;
}
const noEmergency = (): EmergencyRow[] => [0, 1].map(() => ({ id: null, name: '', relation: '', phone: '' }));

interface EmployeeFormState {
  employee_id: string;
  name: string;
  designation: string;
  department: string;
  // The structured Department (Admin Panel -> Departments) this Employee is
  // linked to — the Department dropdown writes here; department (above)
  // stays only as the legacy free-text mirror the backend fills in from it.
  department_id: number | null;
  // The structured Branch (Admin Panel -> Branches) this Employee is linked
  // to — the Branch dropdown writes here; branch (below) stays only as the
  // legacy free-text mirror kept in sync when a real Branch is picked.
  branch_id: number | null;
  email: string;
  phone: string;
  extension_no: string;
  // Office Attendance (ZKTeco) device PIN — see checkZkDevicePin in server.ts.
  zk_device_pin: string;
  is_active: boolean;
  // "Also create a login account" — only offered on the New Employee form (an
  // existing row that still has none gets the same option later via the
  // per-row "Create Login" action further down instead, since editing goes
  // through PUT /api/employees/:id, which never touches users).
  create_login: boolean;
  login_username: string;
  login_password: string;
  // Project Access / Module Access to grant the new login the moment it's
  // created — sent alongside create_login (see login_project_ids/
  // login_module_keys on POST /api/employees). Module Access is Superadmin-
  // only, same gate PUT /api/users/:id/module-permissions enforces.
  login_project_ids: number[];
  login_module_keys: AdminModuleKey[];

  // --- Employee Info tab ---
  middle_name: string;
  gender: string;
  date_of_birth: string;
  joining_date: string;
  nid_ssn: string;
  nationality: string;
  marital_status: string;
  blood_group: string;
  religion: string;
  is_foreigner: boolean;

  // --- Status tab ---
  division: string;
  branch: string;
  unit: string;
  status_effective_date: string;
  job_status: string;
  job_status_effective_date: string;
  job_base: string;
  job_base_effective_date: string;
  review_month: string;
  employment_category: string;
  employment_category_effective_date: string;
  designation_effective_date: string;

  // --- Contact tab ---
  mobile: string;
  telephone: string;
  personal_email: string;
  present_address: string;
  present_country: string;
  present_state: string;
  present_city: string;
  present_zip: string;
  permanent_address: string;
  permanent_country: string;
  permanent_state: string;
  permanent_city: string;
  permanent_zip: string;
}

const emptyForm: EmployeeFormState = {
  employee_id: '',
  name: '',
  designation: '',
  department: '',
  department_id: null,
  branch_id: null,
  email: '',
  phone: '',
  extension_no: '',
  zk_device_pin: '',
  is_active: true,
  create_login: false,
  login_username: '',
  login_password: '',
  login_project_ids: [],
  login_module_keys: [],

  middle_name: '',
  gender: '',
  date_of_birth: '',
  joining_date: '',
  nid_ssn: '',
  nationality: '',
  marital_status: '',
  blood_group: '',
  religion: '',
  is_foreigner: false,

  division: '',
  branch: '',
  unit: '',
  status_effective_date: '',
  job_status: '',
  job_status_effective_date: '',
  job_base: '',
  job_base_effective_date: '',
  review_month: '',
  employment_category: '',
  employment_category_effective_date: '',
  designation_effective_date: '',

  mobile: '',
  telephone: '',
  personal_email: '',
  present_address: '',
  present_country: '',
  present_state: '',
  present_city: '',
  present_zip: '',
  permanent_address: '',
  permanent_country: '',
  permanent_state: '',
  permanent_city: '',
  permanent_zip: ''
};

const GENDER_OPTIONS = ['Male', 'Female', 'Other'];
const MARITAL_STATUS_OPTIONS = ['Single', 'Married', 'Divorced', 'Widowed'];
const BLOOD_GROUP_OPTIONS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const JOB_STATUS_OPTIONS = ['Active', 'Inactive', 'On Leave', 'Resigned', 'Terminated'];
// The Department / Branch with this name (letters and digits only, any
// case) — for a record imported as text.
const nameKey = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
function matchByName<T extends { id: number }>(list: T[], nameOf: (x: T) => string, name: unknown): number | null {
  const k = nameKey(name);
  if (!k) return null;
  const hit = list.find((x) => nameKey(nameOf(x)) === k);
  return hit ? Number(hit.id) : null;
}
const JOB_BASE_OPTIONS = ['Permanent', 'Probation', 'Contractual', 'Intern'];
const EMPLOYMENT_CATEGORY_OPTIONS = ['Management', 'Non-Management'];
// As in the Service Book (HrOps360Parts.tsx).
const RELATION_OPTIONS = ['Father', 'Mother', 'Spouse', 'Wife', 'Husband', 'Son', 'Daughter', 'Brother', 'Sister', 'Other'];
const REVIEW_MONTH_OPTIONS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

// "Create Login" modal state — opened from an existing Employee row that has
// no linked user_id yet (see POST /api/employees/:id/create-login).
interface LoginFormState {
  login_username: string;
  login_password: string;
  login_project_ids: number[];
  login_module_keys: AdminModuleKey[];
}

const emptyLoginForm: LoginFormState = { login_username: '', login_password: '', login_project_ids: [], login_module_keys: [] };

// Supervisor tab's own small "add/edit one row" form — always picks the
// Supervisor from the same Employee list via a dropdown (supervisor_id),
// never a typed name. See /api/employees/:id/supervisors.
interface SupervisorFormState {
  supervisor_id: string;
  effective_date: string;
  is_direct: boolean;
}

const emptySupervisorForm: SupervisorFormState = { supervisor_id: '', effective_date: '', is_direct: true };

// Payment tab's own small "add/edit one row" form — see
// /api/employees/:id/payment-accounts. bank_name/branch_name apply to
// account_type 'bank'; provider applies to 'mfs' (bKash/Nagad/Rocket/…).
interface PaymentAccountFormState {
  account_type: 'bank' | 'mfs' | 'cash';
  account_label: string;
  bank_name: string;
  branch_name: string;
  provider: string;
  account_number: string;
  routing_number: string;
  account_name: string;
  percentage: string;
}

const emptyPaymentAccountForm: PaymentAccountFormState = {
  account_type: 'bank',
  account_label: '',
  bank_name: '',
  branch_name: '',
  provider: '',
  account_number: '',
  routing_number: '',
  account_name: '',
  percentage: ''
};

const MFS_PROVIDERS = ['bKash', 'Nagad', 'Rocket', 'Upay', 'SureCash'];

// Loading placeholder for the directory: the same white card, header row
// and columns as the real table, so nothing jumps when the list arrives.
const SKELETON_COLS = ['Employee', 'Designation', 'Department', 'Supervisor', 'Duty Location / Branch', 'Contact', 'Status', 'Login', 'Actions'];
const EmployeesTableSkeleton: React.FC = () => {
  const bar = (w: string, tone = 'bg-slate-200/80') => <div className={`h-3 rounded ${tone} ${w}`} />;
  return (
    <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden animate-pulse" aria-busy="true" aria-label="Loading employees">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200">
              {SKELETON_COLS.map((c) => (
                <th key={c} className={`px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400 ${c === 'Actions' ? 'text-right' : 'text-left'}`}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {Array.from({ length: 8 }).map((_, i) => (
              <tr key={i}>
                <td className="px-4 py-3.5">
                  <div className="space-y-1.5">
                    {bar(i % 3 === 0 ? 'w-32' : i % 3 === 1 ? 'w-24' : 'w-28')}
                    {bar('w-16 h-2.5', 'bg-slate-100')}
                  </div>
                </td>
                <td className="px-4 py-3.5">{bar(i % 2 ? 'w-24' : 'w-32')}</td>
                <td className="px-4 py-3.5">{bar(i % 2 ? 'w-28' : 'w-20')}</td>
                <td className="px-4 py-3.5">{bar(i % 2 ? 'w-20' : 'w-24')}</td>
                <td className="px-4 py-3.5">
                  <div className="space-y-1.5">
                    {bar('w-36', 'bg-slate-100')}
                    {bar('w-24', 'bg-slate-100')}
                  </div>
                </td>
                <td className="px-4 py-3.5">
                  <div className="h-5 w-14 rounded-full bg-emerald-50 border border-emerald-100" />
                </td>
                <td className="px-4 py-3.5">
                  <div className="h-5 w-20 rounded-full bg-slate-100" />
                </td>
                <td className="px-4 py-3.5">
                  <div className="flex justify-end gap-1.5">
                    {[0, 1, 2].map((k) => (
                      <div key={k} className="w-7 h-7 rounded-lg bg-slate-100" />
                    ))}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

// Where the list was (search, filters, page, scroll) when a row's key button
// opened Module Access; read back once when Back returns here.
const RETURN_VIEW_KEY = 'credence_employees_return_view';
interface EmployeesReturnView { search: string; status: 'all' | 'active' | 'inactive'; dept: string; filters?: Record<string, string>; page: number; pageSize: number; scrollY: number }
function takeReturnView(): EmployeesReturnView | null {
  try {
    const raw = sessionStorage.getItem(RETURN_VIEW_KEY);
    sessionStorage.removeItem(RETURN_VIEW_KEY);
    return raw ? (JSON.parse(raw) as EmployeesReturnView) : null;
  } catch {
    return null;
  }
}

export const EmployeesPanel: React.FC<EmployeesPanelProps> = ({ token, user, onOpenModuleAccess, canEditCheckIn = false }) => {
  const returnView = useRef<EmployeesReturnView | null | undefined>(undefined);
  if (returnView.current === undefined) returnView.current = takeReturnView();
  const rv = returnView.current;
  const [employees, setEmployees] = useState<Employee[]>([]);
  // The sticky filter bar's height (lib/useElementHeight.ts).
  const [barRef, barH] = useElementHeight(120);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [search, setSearch] = useState(rv?.search ?? '');
  // The directory shows one page at a time — drawing every employee at once
  // made the tab (and typing in the edit form above it) slow.
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>(rv?.status ?? 'all');
  // Department filter: '' = all, '__none__' = no department, else the department's name.
  const [deptFilter, setDeptFilter] = useState(rv?.dept ?? '');
  // The rest of the Filters (EmployeeFilters.ts on the server): key -> value.
  const [filters, setFilters] = useState<Record<string, string>>(rv?.filters ?? {});
  const [filterOptions, setFilterOptions] = useState<Record<string, { value: string; count?: number; label?: string }[]>>({});
  const setFilter = (k: string, v: string) => setFilters((f) => {
    const n = { ...f };
    if (v) n[k] = v;
    else delete n[k];
    return n;
  });
  // Office / Project & Branch headcount (EmployeeHeadcountSheet) and Export —
  // each its own Employees layer.
  const canHeadcount = employeeLayer(user, 'employees', 'headcount');
  const canExportEmployees = employeeLayer(user, 'employees', 'export');
  const [headcountOpen, setHeadcountOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [page, setPage] = useState(rv?.page ?? 1);
  const [pageSize, setPageSize] = useState(rv?.pageSize ?? 50);
  // The server pages and searches the directory; `employees` is just the page on screen.
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<{ all: number; active: number; inactive: number; no_supervisor: number; checkin?: { any: number; list: number; branch: number; none: number } }>({ all: 0, active: 0, inactive: 0, no_supervisor: 0 });
  // ?checkin= filter: '' | any | list | branch | none (can't check in).
  const [checkinFilter, setCheckinFilter] = useState('');
  // Ticked rows (employee ids) for the Check-in bulk bar.
  const [picked, setPicked] = useState<Set<number>>(new Set());
  // Only the ones whose requests go to nobody first (Supervisor: Not set).
  const [noSupervisor, setNoSupervisor] = useState(false);
  // Who's who for the Supervisor / Transfer pickers (light: id, code, name…).
  const [pickerEmployees, setPickerEmployees] = useState<Employee[]>([]);
  const empReq = useRef(0);
  const listQuery = useRef<{ page: number; pageSize: number; q: string; status: string; department: string; filters: Record<string, string>; group: boolean; noSupervisor?: boolean; checkin?: string }>({ page: 1, pageSize: 50, q: '', status: 'all', department: '', filters: {}, group: true });
  // Department by Department (DeptGroupRows.tsx): header rows with each
  // Department's totals over the whole filtered list (from the API).
  const grouping = useDeptGrouping('employees');
  const [deptGroups, setDeptGroups] = useState<{ department: string; count: number; active: number; inactive: number; has_login: number }[]>([]);
  // Directory (the employee table) vs. all-employees Change History.
  const [view, setView] = useState<'directory' | 'history' | 'photos'>('directory');
  // Photos: who has no profile photo (EmployeePhotos.tsx).
  const canPhotos = employeeLayer(user, 'employees', 'photos');
  const [photosKey, setPhotosKey] = useState(0);

  // Project list for the Project Access checklist offered alongside "create a
  // login" — same source Admin Panel -> Users' own Project Access modal uses.
  const [projects, setProjects] = useState<Project[]>([]);
  // Department dropdown (Admin Panel -> Departments) — GET /api/departments is
  // open to any signed-in account, so this loads regardless of whether this
  // account has the separate "departments" module itself.
  const [departments, setDepartments] = useState<Department[]>([]);
  // Branch dropdown (Admin Panel -> Branches) — GET /api/branches is open to
  // any signed-in account, same reasoning as departments above.
  const [branches, setBranches] = useState<Branch[]>([]);
  const isSuperAdmin = user?.role === 'superadmin';

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  // Row click -> read-only View (EmployeeViewPopup); the pencil still opens Edit.
  const [viewEmp, setViewEmp] = useState<Employee | null>(null);
  // The Device PIN the edited employee had when the form opened — the PIN is
  // sent on Save only when it was actually changed, so editing anything else
  // (status, branch…) can never wipe it (Office Attendance would then ask to
  // link that PIN again).
  const [loadedPin, setLoadedPin] = useState('');
  const [form, setForm] = useState<EmployeeFormState>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [formTab, setFormTab] = useState<EmployeeFormTab>('info');
  // New Employee: Supervisor and check-in places are chosen before saving. `triedAdd` = show what is missing;
  // `hasLoginFor` = the Employee ID the server says already has a login (the new employee is linked to it).
  const [newCheckIn, setNewCheckIn] = useState<NewCheckIn>({ mode: '', projects: [] });
  const [triedAdd, setTriedAdd] = useState(false);
  const [hasLoginFor, setHasLoginFor] = useState('');
  const [formError, setFormError] = useState('');
  // Personal Contact's two emergency numbers; null while an employee's own are loading (then Save leaves them alone).
  const [emergency, setEmergency] = useState<EmergencyRow[] | null>(noEmergency);
  const [moreEmergency, setMoreEmergency] = useState(0);
  const emergencyFor = useRef<number | null>(null);
  const setEmergencyAt = (i: number, patch: Partial<EmergencyRow>) => setEmergency((l) => l && l.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const star = editingId ? '' : ' *'; // needed on a new employee
  // Experience & Education tab — rows typed here are added on Save; the
  // Employee's already-saved ones are listed (read-only) above them.
  const [careerDrafts, setCareerDrafts] = useState<{ kind: 'experience' | 'education'; data: Record<string, any> }[]>([]);
  const [savedCareer, setSavedCareer] = useState<{ experience: any[]; education: any[] } | null>(null);
  const nameSuggestions = useNameSuggestions(token);
  // Designations (one list for all companies, DesignationRoutes.ts): type to find one; a new name is
  // added to the list by itself when the employee is saved.
  const [designationNames, setDesignationNames] = useState<string[]>([]);
  useEffect(() => {
    fetch(apiUrl('/api/designations/options'), { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : []))
      .then((list: { name: string }[]) => setDesignationNames(Array.isArray(list) ? list.map((d) => d.name) : []))
      .catch(() => undefined);
  }, [token]);
  const isNewDesignation = (v: string) => {
    const k = v.toLowerCase().replace(/\./g, ' ').replace(/\s+/g, ' ').trim();
    return !!k && designationNames.length > 0 && !designationNames.some((n) => n.toLowerCase().replace(/\./g, ' ').replace(/\s+/g, ' ').trim() === k);
  };
  // All companies mode (switcher): the list mixes companies, so each row
  // shows whose employee it is.
  const myCompanies = useMyCompanies(token);
  const companyCode = (id: any) =>
    myCompanies?.all_companies ? myCompanies.companies.find((c) => c.id === Number(id ?? 1))?.short_code || null : null;

  // Supervisor tab — loaded on demand for the employee currently being
  // edited (a brand-new, not-yet-saved employee has no id yet, so the tab
  // asks the admin to save the employee first).
  const [supervisors, setSupervisors] = useState<EmployeeSupervisor[]>([]);
  const [loadingSupervisors, setLoadingSupervisors] = useState(false);
  const [supervisorForm, setSupervisorForm] = useState<SupervisorFormState>(emptySupervisorForm);
  const [newTeamId, setNewTeamId] = useState(''); // Add Employee: the team they join
  const [editingSupervisorRowId, setEditingSupervisorRowId] = useState<number | null>(null);
  const [savingSupervisor, setSavingSupervisor] = useState(false);
  // Where the requests go after the last save, said under the form.
  const [waitingRefresh, setWaitingRefresh] = useState(0);
  const [supervisorNote, setSupervisorNote] = useState<{ ok: boolean; text: string } | null>(null);

  // Payment tab — same "loaded on demand for the employee currently being
  // edited" shape as Supervisor above.
  const [paymentAccounts, setPaymentAccounts] = useState<EmployeePaymentAccount[]>([]);
  const [loadingPaymentAccounts, setLoadingPaymentAccounts] = useState(false);
  const [paymentAccountForm, setPaymentAccountForm] = useState<PaymentAccountFormState>(emptyPaymentAccountForm);
  const [editingPaymentAccountRowId, setEditingPaymentAccountRowId] = useState<number | null>(null);
  const [savingPaymentAccount, setSavingPaymentAccount] = useState(false);
  const [paymentAccountError, setPaymentAccountError] = useState<string | null>(null);

  // "Create Login" modal — for an existing Employee row that has no linked
  // user_id yet. Separate from the New Employee form's own create_login
  // checkbox above; this covers every employee added before that checkbox
  // existed, or added without ticking it at the time.
  const [creatingLoginFor, setCreatingLoginFor] = useState<Employee | null>(null);
  const [loginForm, setLoginForm] = useState<LoginFormState>(emptyLoginForm);
  const [creatingLogin, setCreatingLogin] = useState(false);

  // "Link Existing User" modal — the reverse case: a login account already
  // exists (created before this Employee row, or on its own) and just needs
  // pointing at this Employee instead of a brand-new account being made for
  // them (see PUT /api/employees/:id/link-user).
  const [linkingUserFor, setLinkingUserFor] = useState<Employee | null>(null);
  // "Unlinked logins": link logins that have no Employee record (UnlinkedLoginsPopup).
  const [unlinkedOpen, setUnlinkedOpen] = useState(false);
  const [unlinkedUsers, setUnlinkedUsers] = useState<{ id: number; name: string; email: string | null; username: string | null; role: string }[]>([]);
  const [loadingUnlinkedUsers, setLoadingUnlinkedUsers] = useState(false);
  const [linkUserSearch, setLinkUserSearch] = useState('');
  const [selectedLinkUserId, setSelectedLinkUserId] = useState<number | null>(null);
  const [linkingUser, setLinkingUser] = useState(false);
  const [unlinkingId, setUnlinkingId] = useState<number | null>(null);

  // Transfer — the one Transfer form (TransferForm.tsx), the same one HR
  // Operations -> New HR Action -> Transfer opens; it creates an HR Action
  // that goes through the Transfer approval steps.
  const [transferringFor, setTransferringFor] = useState<Employee | null>(null);
  // Transfers waiting for approval or their date, by employee (⇄ badge).
  const [pendingTransfers, setPendingTransfers] = useState<Map<number, { effective_date: string; status: string; current_step: number; total_steps: number; to_department: string | null }>>(new Map());
  const loadPendingTransfers = useCallback(async () => {
    try {
      const r = await fetch(apiUrl('/api/transfer-form/pending'), { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) return;
      const rows: any[] = await r.json();
      setPendingTransfers(new Map(rows.map((x) => [Number(x.employee_id), x])));
    } catch {
      // the badge is a hint only
    }
  }, [token]);
  useEffect(() => {
    loadPendingTransfers();
  }, [loadPendingTransfers]);

  // Edit modal -> History tab (GET /transfers + GET /change-log, merged).
  const [formTransfers, setFormTransfers] = useState<EmployeeTransfer[]>([]);
  const [formChangeLog, setFormChangeLog] = useState<EmployeeChangeLogEntry[]>([]);
  const [loadingFormHistory, setLoadingFormHistory] = useState(false);
  const [formHistoryError, setFormHistoryError] = useState<string | null>(null);
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all');

  const authHeaders = { Authorization: `Bearer ${token}` };

  const toggleFormProject = (projectId: number) => {
    setForm((f) => ({
      ...f,
      login_project_ids: f.login_project_ids.includes(projectId)
        ? f.login_project_ids.filter((id) => id !== projectId)
        : [...f.login_project_ids, projectId]
    }));
  };

  const toggleFormModule = (moduleKey: AdminModuleKey) => {
    setForm((f) => ({
      ...f,
      login_module_keys: f.login_module_keys.includes(moduleKey)
        ? f.login_module_keys.filter((k) => k !== moduleKey)
        : [...f.login_module_keys, moduleKey]
    }));
  };

  const toggleLoginFormProject = (projectId: number) => {
    setLoginForm((f) => ({
      ...f,
      login_project_ids: f.login_project_ids.includes(projectId)
        ? f.login_project_ids.filter((id) => id !== projectId)
        : [...f.login_project_ids, projectId]
    }));
  };

  const toggleLoginFormModule = (moduleKey: AdminModuleKey) => {
    setLoginForm((f) => ({
      ...f,
      login_module_keys: f.login_module_keys.includes(moduleKey)
        ? f.login_module_keys.filter((k) => k !== moduleKey)
        : [...f.login_module_keys, moduleKey]
    }));
  };

  // One page of the directory, as the search / status / page currently say.
  const fetchEmployees = useCallback(async () => {
    const req = ++empReq.current;
    const { page: p, pageSize: size, q, status, department, filters: fl, group, noSupervisor: noSup, checkin: ck } = listQuery.current;
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(p), limit: String(size), q, status, options: '1', ...fl });
      if (department) params.set('department', department);
      if (group) params.set('group', 'department');
      if (noSup) params.set('supervisor', 'none');
      if (ck) params.set('checkin', ck);
      const res = await fetch(apiUrl(`/api/employees?${params.toString()}`), { headers: authHeaders });
      if (req !== empReq.current) return; // a newer request is on its way
      if (res.ok) {
        const data = await res.json();
        setEmployees(Array.isArray(data) ? data : data.rows || []);
        setTotal(Array.isArray(data) ? data.length : Number(data.total) || 0);
        if (data.counts) setCounts({ no_supervisor: 0, ...data.counts });
        setDeptGroups(Array.isArray(data.groups) ? data.groups : []);
        if (data.options) setFilterOptions(data.options);
      }
    } catch {
      setMessage({ type: 'error', text: "Couldn't reach the server. Please try again." });
    } finally {
      if (req === empReq.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Projects, Departments, Branches and the picker list.
  const fetchMeta = useCallback(async () => {
    try {
      const [projRes, deptRes, branchRes, pickRes] = await Promise.all([
        fetch(apiUrl('/api/projects'), { headers: authHeaders }),
        fetch(apiUrl('/api/departments'), { headers: authHeaders }),
        fetch(apiUrl('/api/branches'), { headers: authHeaders }),
        fetch(apiUrl('/api/employees?slim=1'), { headers: authHeaders })
      ]);
      if (projRes.ok) setProjects(await projRes.json());
      if (deptRes.ok) setDepartments(await deptRes.json());
      if (branchRes.ok) setBranches(await branchRes.json());
      if (pickRes.ok) setPickerEmployees(await pickRes.json());
    } catch {
      setMessage({ type: 'error', text: "Couldn't reach the server. Please try again." });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // After a change: refresh the page on screen and the lists around it.
  const fetchAll = useCallback(async () => {
    await Promise.all([fetchEmployees(), fetchMeta()]);
  }, [fetchEmployees, fetchMeta]);

  useEffect(() => {
    fetchMeta();
  }, [fetchMeta]);

  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), 4000);
    return () => clearTimeout(t);
  }, [message]);

  // A DATE column can come back as a full ISO timestamp depending on the
  // driver — trim to the plain 'YYYY-MM-DD' an <input type="date"> expects.
  const toDateInput = (v: string | null | undefined) => (v ? String(v).slice(0, 10) : '');

  // Loads both halves of an Employee's edit history. Unlike the Transfer
  // modal's list this one surfaces a failure, since the tab has nothing else
  // to show — an empty list would read as "no history" when it's really an
  // error.
  const fetchFormHistory = useCallback(async (employeeId: number) => {
    setLoadingFormHistory(true);
    setFormHistoryError(null);
    try {
      const [tRes, cRes] = await Promise.all([
        fetch(apiUrl(`/api/employees/${employeeId}/transfers`), { headers: { Authorization: `Bearer ${token}` } }),
        fetch(apiUrl(`/api/employees/${employeeId}/change-log`), { headers: { Authorization: `Bearer ${token}` } })
      ]);
      if (!tRes.ok || !cRes.ok) throw new Error('Could not load history');
      setFormTransfers(await tRes.json());
      setFormChangeLog(await cRes.json());
    } catch (err: any) {
      setFormHistoryError(err.message || 'Could not load history');
    } finally {
      setLoadingFormHistory(false);
    }
  }, [token]);

  // Refetch every time the History tab is opened, so it's never stale.
  useEffect(() => {
    if (showForm && editingId && formTab === 'history') fetchFormHistory(editingId);
  }, [showForm, editingId, formTab, fetchFormHistory]);

  // Newest-first merge of both sources — see buildHistoryTimeline.
  const historyTimeline = useMemo(() => buildHistoryTimeline(formTransfers, formChangeLog), [formTransfers, formChangeLog]);

  // Contact No.: the SIMs in stock to pick from, read again each time the form opens (another save may have used one).
  const canPickSim = employeeLayer(user, 'employees', 'sim_pick');
  const [simStock, setSimStock] = useState<{ value: string; label: string; note: string }[]>([]);
  useEffect(() => {
    if (!showForm || !canPickSim) return;
    let gone = false;
    setSimStock([]);
    fetch(apiUrl(`/api/employees/sim-stock${editingId ? `?employee_id=${editingId}` : ''}`), { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : []))
      .then((d: { phone: string; operator: string; type: string }[]) => !gone && setSimStock(d.map((x) => ({ value: x.phone, label: x.phone, note: [x.operator, x.type && x.type[0].toUpperCase() + x.type.slice(1)].filter(Boolean).join(' · ') }))))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [showForm, editingId, canPickSim, token]);

  const openCreateForm = () => {
    setEditingId(null);
    setForm({ ...emptyForm, create_login: true }); // Active from the start, so with a login
    setNewCheckIn({ mode: '', projects: [] });
    setNewTeamId('');
    emergencyFor.current = null;
    setEmergency(noEmergency());
    setMoreEmergency(0);
    setTriedAdd(false);
    setHasLoginFor('');
    setFormError('');
    setFormTab('info');
    setCareerDrafts([]);
    setSavedCareer(null);
    setSupervisors([]);
    setSupervisorNote(null);
    setSupervisorForm(emptySupervisorForm);
    setEditingSupervisorRowId(null);
    setPaymentAccounts([]);
    setPaymentAccountForm(emptyPaymentAccountForm);
    setEditingPaymentAccountRowId(null);
    setPaymentAccountError(null);
    setFormTransfers([]);
    setFormChangeLog([]);
    setFormHistoryError(null);
    setHistoryFilter('all');
    setShowForm(true);
    // Multi-company: suggest the next Employee ID of the selected company
    // (its short code + the next number), editable as before.
    fetch('/api/companies/next-employee-code', { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.code) setForm((f) => (f.employee_id ? f : { ...f, employee_id: d.code }));
      })
      .catch(() => {});
  };

  const openEditForm = (e: Employee) => {
    setEditingId(e.id);
    setFormError('');
    emergencyFor.current = e.id;
    setEmergency(null);
    setMoreEmergency(0);
    fetch(apiUrl(`/api/employees/${e.id}/emergency-contacts`), { headers: authHeaders })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error())))
      .then((d) => {
        if (emergencyFor.current !== e.id) return;
        setEmergency(noEmergency().map((x, i) => d.contacts?.[i] || x));
        setMoreEmergency(Number(d.more) || 0);
      })
      .catch(() => {});
    setLoadedPin(e.zk_device_pin || '');
    setForm({
      employee_id: e.employee_id || '',
      name: e.name || '',
      designation: e.designation || '',
      department: e.department || '',
      // Imported as text only (the name isn't exactly in Departments /
      // Branches): pick the one with the same name if there is one.
      department_id: e.department_id ?? matchByName(departments, (d) => d.name, e.department),
      branch_id: e.branch_id ?? matchByName(branches, (b) => b.branch_name, e.branch),
      email: e.email || '',
      phone: e.phone || '',
      extension_no: e.extension_no || '',
      zk_device_pin: e.zk_device_pin || '',
      is_active: e.is_active,
      create_login: false,
      login_username: '',
      login_password: '',
      login_project_ids: [],
      login_module_keys: [],

      middle_name: e.middle_name || '',
      gender: e.gender || '',
      date_of_birth: toDateInput(e.date_of_birth),
      joining_date: toDateInput(e.joining_date),
      nid_ssn: e.nid_ssn || '',
      nationality: e.nationality || '',
      marital_status: e.marital_status || '',
      blood_group: e.blood_group || '',
      religion: e.religion || '',
      is_foreigner: !!e.is_foreigner,

      division: e.division || '',
      branch: e.branch || '',
      unit: e.unit || '',
      status_effective_date: toDateInput(e.status_effective_date),
      job_status: e.job_status || '',
      job_status_effective_date: toDateInput(e.job_status_effective_date),
      job_base: e.job_base || '',
      job_base_effective_date: toDateInput(e.job_base_effective_date),
      review_month: e.review_month || '',
      employment_category: e.employment_category || '',
      employment_category_effective_date: toDateInput(e.employment_category_effective_date),
      designation_effective_date: toDateInput(e.designation_effective_date),

      mobile: e.mobile || '',
      telephone: e.telephone || '',
      personal_email: e.personal_email || '',
      present_address: e.present_address || '',
      present_country: e.present_country || '',
      present_state: e.present_state || '',
      present_city: e.present_city || '',
      present_zip: e.present_zip || '',
      permanent_address: e.permanent_address || '',
      permanent_country: e.permanent_country || '',
      permanent_state: e.permanent_state || '',
      permanent_city: e.permanent_city || '',
      permanent_zip: e.permanent_zip || ''
    });
    setFormTab('info');
    setSupervisorForm(emptySupervisorForm);
    setEditingSupervisorRowId(null);
    setPaymentAccountForm(emptyPaymentAccountForm);
    setEditingPaymentAccountRowId(null);
    setPaymentAccountError(null);
    setFormTransfers([]);
    setFormChangeLog([]);
    setFormHistoryError(null);
    setHistoryFilter('all');
    setShowForm(true);
    fetchSupervisors(e.id);
    fetchPaymentAccounts(e.id);
    setCareerDrafts([]);
    setSavedCareer(null);
    fetch(apiUrl(`/api/hr-ops/p360/${e.id}/career`), { headers: authHeaders })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setSavedCareer(d))
      .catch(() => {});
  };

  const closeForm = () => {
    setShowForm(false);
    setEditingId(null);
    setForm(emptyForm);
    setSupervisors([]);
    setSupervisorNote(null);
    setSupervisorForm(emptySupervisorForm);
    setEditingSupervisorRowId(null);
    setPaymentAccounts([]);
    setPaymentAccountForm(emptyPaymentAccountForm);
    setEditingPaymentAccountRowId(null);
    setPaymentAccountError(null);
  };

  // --- Supervisor tab ---

  const fetchSupervisors = useCallback(async (employeeId: number) => {
    setLoadingSupervisors(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/${employeeId}/supervisors`), { headers: authHeaders });
      if (res.ok) setSupervisors(await res.json());
    } catch {
      // Leave the previous list up rather than blanking it on a blip.
    } finally {
      setLoadingSupervisors(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const openAddSupervisor = () => {
    setSupervisorNote(null);
    setEditingSupervisorRowId(null);
    setSupervisorForm(emptySupervisorForm);
  };

  const openEditSupervisor = (row: EmployeeSupervisor) => {
    setSupervisorNote(null);
    setEditingSupervisorRowId(row.id);
    setSupervisorForm({
      supervisor_id: String(row.supervisor_id),
      effective_date: toDateInput(row.effective_date),
      is_direct: row.is_direct
    });
  };

  // Deliberately a plain click handler, not a nested <form onSubmit> — this
  // whole tab already lives inside the Employee modal's own <form>, and HTML
  // doesn't support nested forms.
  const handleSaveSupervisor = async () => {
    if (!editingId) return;
    if (!supervisorForm.supervisor_id) {
      return setMessage({ type: 'error', text: 'Select an employee as the Supervisor.' });
    }
    setSavingSupervisor(true);
    setSupervisorNote(null);
    try {
      const url = editingSupervisorRowId
        ? apiUrl(`/api/employees/${editingId}/supervisors/${editingSupervisorRowId}`)
        : apiUrl(`/api/employees/${editingId}/supervisors`);
      const r = await fetchAskingWaiting(
        url,
        { method: editingSupervisorRowId ? 'PUT' : 'POST', headers: authHeaders },
        { supervisor_id: Number(supervisorForm.supervisor_id), effective_date: supervisorForm.effective_date || null, is_direct: supervisorForm.is_direct }
      );
      if (r.cancelled) return;
      const { res, data } = r;
      if (!res.ok) throw new Error(data.error || 'Failed to save supervisor');
      const who = pickerEmployees.find((x) => String(x.id) === supervisorForm.supervisor_id)?.name || 'This person';
      if (supervisorForm.is_direct)
        setSupervisorNote(
          data.has_login === false
            ? { ok: false, text: `Saved, but ${who} has no login account, so requests can't go to them yet. Open their login first.` }
            : { ok: true, text: `Saved. New requests now go to ${who}.` }
        );
      setSupervisorForm(emptySupervisorForm);
      setEditingSupervisorRowId(null);
      fetchSupervisors(editingId);
      setWaitingRefresh((n) => n + 1);
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Something went wrong' });
    } finally {
      setSavingSupervisor(false);
    }
  };

  const handleDeleteSupervisor = async (rowId: number) => {
    if (!editingId) return;
    if (!(await confirmDialog('Remove this supervisor assignment?'))) return;
    try {
      const r = await fetchAskingWaiting(apiUrl(`/api/employees/${editingId}/supervisors/${rowId}`), { method: 'DELETE', headers: authHeaders });
      if (r.cancelled) return;
      if (!r.res.ok) throw new Error(r.data.error || 'Failed to remove');
      fetchSupervisors(editingId);
      setWaitingRefresh((n) => n + 1);
      if (editingSupervisorRowId === rowId) {
        setEditingSupervisorRowId(null);
        setSupervisorForm(emptySupervisorForm);
      }
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Something went wrong' });
    }
  };

  // --- Payment tab (Bank/MFS/Cash payroll disbursement split) ---

  const fetchPaymentAccounts = useCallback(async (employeeId: number) => {
    setLoadingPaymentAccounts(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/${employeeId}/payment-accounts`), { headers: authHeaders });
      if (res.ok) setPaymentAccounts(await res.json());
    } catch {
      // Leave the previous list up rather than blanking it on a blip.
    } finally {
      setLoadingPaymentAccounts(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const openAddPaymentAccount = () => {
    setEditingPaymentAccountRowId(null);
    setPaymentAccountForm(emptyPaymentAccountForm);
    setPaymentAccountError(null);
  };

  const openEditPaymentAccount = (row: EmployeePaymentAccount) => {
    setEditingPaymentAccountRowId(row.id);
    setPaymentAccountForm({
      account_type: row.account_type,
      account_label: row.account_label,
      bank_name: row.bank_name || '',
      branch_name: row.branch_name || '',
      provider: row.provider || '',
      account_number: row.account_number,
      routing_number: row.routing_number || '',
      account_name: row.account_name || '',
      percentage: String(row.percentage)
    });
    setPaymentAccountError(null);
  };

  const activePaymentAccountsTotal = paymentAccounts
    .filter((a) => a.is_active && a.id !== editingPaymentAccountRowId)
    .reduce((sum, a) => sum + a.percentage, 0);

  // Same "plain click handler inside the Employee modal's own <form>" reason
  // as handleSaveSupervisor above — no nested <form>.
  const handleSavePaymentAccount = async () => {
    if (!editingId) return;
    setPaymentAccountError(null);
    if (!paymentAccountForm.account_label.trim()) {
      if (paymentAccountForm.account_type !== 'cash') {
        return setPaymentAccountError(paymentAccountForm.account_type === 'mfs' ? 'Give this MFS account a label (e.g. bKash 1).' : 'Give this Bank account a label (e.g. Bank 1).');
      }
    }
    if (paymentAccountForm.account_type !== 'cash' && !paymentAccountForm.account_number.trim()) {
      return setPaymentAccountError(paymentAccountForm.account_type === 'mfs' ? 'Mobile/Wallet number is required.' : 'Account number is required.');
    }
    const routing = paymentAccountForm.routing_number.replace(/\s+/g, '');
    if (paymentAccountForm.account_type === 'bank' && routing && !/^\d{9}$/.test(routing)) {
      return setPaymentAccountError('Routing number must be 9 digits.');
    }
    const pct = Number(paymentAccountForm.percentage);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
      return setPaymentAccountError('Percentage must be greater than 0 and at most 100.');
    }
    setSavingPaymentAccount(true);
    try {
      const url = editingPaymentAccountRowId
        ? apiUrl(`/api/employees/${editingId}/payment-accounts/${editingPaymentAccountRowId}`)
        : apiUrl(`/api/employees/${editingId}/payment-accounts`);
      const res = await fetch(url, {
        method: editingPaymentAccountRowId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          account_type: paymentAccountForm.account_type,
          account_label: paymentAccountForm.account_label.trim() || (paymentAccountForm.account_type === 'cash' ? 'Cash' : ''),
          bank_name: paymentAccountForm.bank_name.trim() || null,
          branch_name: paymentAccountForm.branch_name.trim() || null,
          provider: paymentAccountForm.provider.trim() || null,
          account_number: paymentAccountForm.account_number.trim(),
          routing_number: paymentAccountForm.account_type === 'bank' ? routing : '',
          account_name: paymentAccountForm.account_name.trim(),
          percentage: pct
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save this payment account');
      setPaymentAccountForm(emptyPaymentAccountForm);
      setEditingPaymentAccountRowId(null);
      fetchPaymentAccounts(editingId);
    } catch (err: any) {
      setPaymentAccountError(err.message || 'Something went wrong');
    } finally {
      setSavingPaymentAccount(false);
    }
  };

  const handleDeletePaymentAccount = async (rowId: number) => {
    if (!editingId) return;
    if (!(await confirmDialog('Remove this payment account?'))) return;
    try {
      const res = await fetch(apiUrl(`/api/employees/${editingId}/payment-accounts/${rowId}`), { method: 'DELETE', headers: authHeaders });
      if (!res.ok) throw new Error((await res.json()).error || 'Failed to remove');
      fetchPaymentAccounts(editingId);
      if (editingPaymentAccountRowId === rowId) {
        setEditingPaymentAccountRowId(null);
        setPaymentAccountForm(emptyPaymentAccountForm);
      }
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Something went wrong' });
    }
  };

  // What a new employee still needs before Add Employee saves (the API checks the same — EmployeeRoutes.ts).
  const activeSupervisors = useMemo(() => pickerEmployees.filter((p) => p.is_active), [pickerEmployees]);
  const linkedLogin = !!hasLoginFor && hasLoginFor === form.employee_id.trim();
  const willBeActive = form.is_active && !['Inactive', 'Resigned', 'Terminated'].includes(form.job_status);
  const needsCheckIn = form.create_login || linkedLogin;
  const missing: { tab: EmployeeFormTab; text: string }[] = [];
  if (!editingId) {
    const need = (tab: EmployeeFormTab, text: string, v: unknown) => !String(v ?? '').trim() && missing.push({ tab, text });
    need('info', 'Employee ID', form.employee_id);
    need('info', 'Name', form.name);
    need('info', 'Designation', form.designation);
    need('info', 'Department', form.department_id);
    need('info', 'Joining Date', form.joining_date);
    need('info', 'Gender', form.gender);
    need('info', 'Date of Birth', form.date_of_birth);
    if (willBeActive && !form.create_login && !linkedLogin) missing.push({ tab: 'info', text: 'Login account — an active employee needs one' });
    if (form.create_login) {
      const pwBad = passwordProblem(form.login_password);
      if (pwBad) missing.push({ tab: 'info', text: form.login_password ? pwBad : 'Login Password' });
    }
    need('status', 'Branch', form.branch_id);
    need('status', 'Job Base', form.job_base);
    need('status', 'Employment Category', form.employment_category);
    if (activeSupervisors.length > 0 && !supervisorForm.supervisor_id) missing.push({ tab: 'supervisor', text: 'Supervisor' });
    if (needsCheckIn) {
      if (!newCheckIn.mode) missing.push({ tab: 'checkin', text: 'Check-in' });
      else if (newCheckIn.mode === 'list' && !newCheckIn.projects.length) missing.push({ tab: 'checkin', text: 'Check-in — at least one project' });
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    if (editingId && !form.name.trim()) return setFormError('Please enter the employee name.');
    if (missing.length) {
      setTriedAdd(true);
      if (!missing.some((m) => m.tab === formTab)) setFormTab(missing[0].tab);
      return;
    }

    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        employee_id: form.employee_id.trim() || null,
        name: form.name.trim(),
        designation: form.designation.trim() || null,
        department_id: form.department_id || null,
        branch_id: form.branch_id || null,
        // Not in Departments / Branches (e.g. imported as text): keep the
        // text instead of wiping it on Save.
        ...(form.department_id ? {} : { department: form.department.trim() || null }),
        ...(form.branch_id ? {} : { branch: form.branch.trim() || null }),
        email: form.email.trim() || null,
        phone: form.phone.trim() || null,
        extension_no: form.extension_no.trim() || null,
        // Only when changed (or a new employee) — see loadedPin.
        ...(!editingId || form.zk_device_pin.trim() !== loadedPin.trim() ? { zk_device_pin: form.zk_device_pin.trim() || null } : {}),
        is_active: form.is_active,

        middle_name: form.middle_name.trim() || null,
        gender: form.gender || null,
        date_of_birth: form.date_of_birth || null,
        joining_date: form.joining_date || null,
        nid_ssn: form.nid_ssn.trim() || null,
        nationality: form.nationality.trim() || null,
        marital_status: form.marital_status || null,
        blood_group: form.blood_group || null,
        religion: form.religion.trim() || null,
        is_foreigner: form.is_foreigner,

        division: form.division.trim() || null,
        unit: form.unit.trim() || null,
        status_effective_date: form.status_effective_date || null,
        job_status: form.job_status || null,
        job_status_effective_date: form.job_status_effective_date || null,
        job_base: form.job_base || null,
        job_base_effective_date: form.job_base_effective_date || null,
        review_month: form.review_month || null,
        employment_category: form.employment_category || null,
        employment_category_effective_date: form.employment_category_effective_date || null,
        designation_effective_date: form.designation_effective_date || null,

        mobile: form.mobile.trim() || null,
        telephone: form.telephone.trim() || null,
        personal_email: form.personal_email.trim() || null,
        ...(emergency ? { emergency_contacts: emergency } : {}),
        present_address: form.present_address.trim() || null,
        present_country: form.present_country.trim() || null,
        present_state: form.present_state.trim() || null,
        present_city: form.present_city.trim() || null,
        present_zip: form.present_zip.trim() || null,
        permanent_address: form.permanent_address.trim() || null,
        permanent_country: form.permanent_country.trim() || null,
        permanent_state: form.permanent_state.trim() || null,
        permanent_city: form.permanent_city.trim() || null,
        permanent_zip: form.permanent_zip.trim() || null
      };
      // create_login only ever applies on the New Employee form — editing an
      // existing row goes through PUT, which has nothing to do with users.
      if (!editingId && form.create_login) {
        payload.create_login = true;
        payload.login_username = form.login_username.trim() || null;
        payload.login_password = form.login_password;
        payload.login_project_ids = form.login_project_ids;
        // Module Access is Superadmin-only — don't even send it as a plain
        // Admin, matching what the server would silently ignore anyway.
        if (isSuperAdmin) payload.login_module_keys = form.login_module_keys;
      }
      if (!editingId) {
        payload.supervisor_id = Number(supervisorForm.supervisor_id) || null;
        payload.supervisor_effective_date = supervisorForm.effective_date || null;
        if (newTeamId && willBeActive && needsCheckIn) payload.team_id = Number(newTeamId); // needsCheckIn: they have a login
        if (needsCheckIn) payload.check_in = { mode: newCheckIn.mode, projects: newCheckIn.projects.map((p) => ({ project_id: p.project_id, valid_from: p.valid_from, valid_to: p.valid_to })) };
      }
      const url = editingId ? apiUrl(`/api/employees/${editingId}`) : apiUrl('/api/employees');
      const r = await fetchAskingWaiting(url, { method: editingId ? 'PUT' : 'POST', headers: authHeaders }, payload);
      if (r.cancelled) return;
      const { res, data } = r;
      if (!res.ok && data.code === 'has_login') {
        setHasLoginFor(form.employee_id.trim());
        setForm((f) => ({ ...f, create_login: false }));
        setFormTab('info');
        return setFormError(`${form.employee_id.trim()} already has a login. Press Add Employee again to link this employee to it.`);
      }
      if (!res.ok) throw new Error(data.error || 'Failed to save employee');

      // Experience & Education rows typed on this form — added once the
      // Employee row exists. Blank rows are skipped.
      let careerNote = '';
      const savedId = editingId || Number(data.id);
      const items = careerDrafts
        .filter((d) => (d.kind === 'experience' ? String(d.data.company_name || '').trim() : String(d.data.degree || '').trim()))
        .map((d) => ({ kind: d.kind, ...d.data }));
      if (savedId && items.length > 0) {
        const cr = await fetch(apiUrl(`/api/hr-ops/p360/${savedId}/records`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({ items })
        });
        const cd = await cr.json().catch(() => ({}));
        refreshNameSuggestions();
        careerNote = !cr.ok ? ` Experience/education not saved: ${cd.error || 'failed'}.` : cd.errors?.length ? ` Some experience/education rows were not saved: ${cd.errors.join('; ')}.` : ` ${cd.created} experience/education record(s) added.`;
      }

      setMessage({
        type: careerNote.includes('not saved') ? 'error' : 'success',
        text: (editingId ? 'Employee updated.' : form.create_login ? 'Employee added with a login account.' : 'Employee added.') + (data.sim_given ? ` The SIM ${data.sim_given} is now theirs in SIM Management too.` : '') + (data.leave_note ? ` ${data.leave_note}` : '') + (data.supervisor_has_login === false ? ' Their Supervisor has no login, so requests can’t reach them yet.' : '') + careerNote
      });
      closeForm();
      fetchAll();
    } catch (err: any) {
      setFormError(err.message || 'Something went wrong'); // the page message is behind the popup
    } finally {
      setSaving(false);
    }
  };

  // Deleting is its own explicit tick (Employees -> "Delete employee
  // records"), and only an Employee with no pay or service records can go —
  // anyone else is set to Resigned / Terminated (EmployeeRecordsGuard.ts).
  const canDeleteEmployee = user.role === 'superadmin' || !!user.module_permission_layers?.employees?.includes('employee_delete');
  const handleDelete = async (id: number) => {
    if (!(await confirmDialog('Delete this employee record? Only an employee added by mistake (no salary, advance, letter or other kept records) can be deleted. This cannot be undone.'))) return;
    setDeletingId(id);
    try {
      const res = await fetch(apiUrl(`/api/employees/${id}`), { method: 'DELETE', headers: authHeaders });
      if (!res.ok) throw new Error((await res.json()).error || 'Failed to delete');
      setEmployees((prev) => prev.filter((e) => e.id !== id));
      setMessage({ type: 'success', text: 'Employee deleted.' });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Something went wrong' });
    } finally {
      setDeletingId(null);
    }
  };

  const openTransferForm = (emp: Employee) => setTransferringFor(emp);
  const closeTransferForm = () => setTransferringFor(null);

  const openCreateLoginForm = (emp: Employee) => {
    setCreatingLoginFor(emp);
    setLoginForm(emptyLoginForm);
  };

  const closeCreateLoginForm = () => {
    setCreatingLoginFor(null);
    setLoginForm(emptyLoginForm);
  };

  // Gives an existing Employee row (no user_id yet) a login account —
  // POST /api/employees/:id/create-login. Falls back to the Employee's own
  // `email` for the login if no separate username is typed here, same
  // fallback the New Employee form's create_login checkbox uses server-side.
  const handleCreateLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!creatingLoginFor) return;
    if (!creatingLoginFor.employee_id && !loginForm.login_username.trim() && !creatingLoginFor.email) {
      return setMessage({ type: 'error', text: 'Give this employee an Employee ID first — it is their Login ID.' });
    }
    const pwBad = passwordProblem(loginForm.login_password);
    if (pwBad) {
      return setMessage({ type: 'error', text: pwBad });
    }

    setCreatingLogin(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/${creatingLoginFor.id}/create-login`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          login_username: loginForm.login_username.trim() || null,
          login_password: loginForm.login_password,
          login_project_ids: loginForm.login_project_ids,
          // Module Access is Superadmin-only — don't even send it as a plain
          // Admin, matching what the server would silently ignore anyway.
          ...(isSuperAdmin ? { login_module_keys: loginForm.login_module_keys } : {})
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create login');

      setMessage({ type: 'success', text: `Login account created for ${creatingLoginFor.name}.` });
      closeCreateLoginForm();
      setPhotosKey((k) => k + 1);
      fetchAll();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Something went wrong' });
    } finally {
      setCreatingLogin(false);
    }
  };

  const openLinkUserForm = async (emp: Employee) => {
    setLinkingUserFor(emp);
    setLinkUserSearch('');
    setSelectedLinkUserId(null);
    setLoadingUnlinkedUsers(true);
    try {
      const res = await fetch(apiUrl('/api/employees/unlinked-users'), { headers: authHeaders });
      if (res.ok) setUnlinkedUsers(await res.json());
    } catch {
      setMessage({ type: 'error', text: "Couldn't load existing user accounts. Please try again." });
    } finally {
      setLoadingUnlinkedUsers(false);
    }
  };

  const closeLinkUserForm = () => {
    setLinkingUserFor(null);
    setUnlinkedUsers([]);
    setLinkUserSearch('');
    setSelectedLinkUserId(null);
  };

  // Points this existing Employee row at an EXISTING login account —
  // PUT /api/employees/:id/link-user — instead of creating a new one.
  const handleLinkUser = async () => {
    if (!linkingUserFor || !selectedLinkUserId) return;
    setLinkingUser(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/${linkingUserFor.id}/link-user`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ user_id: selectedLinkUserId })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to link user account');

      setMessage({ type: 'success', text: `Linked ${linkingUserFor.name} to their existing login account.` });
      closeLinkUserForm();
      fetchAll();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Something went wrong' });
    } finally {
      setLinkingUser(false);
    }
  };

  const filteredUnlinkedUsers = unlinkedUsers.filter((u) => {
    const q = linkUserSearch.trim().toLowerCase();
    if (!q) return true;
    return u.name.toLowerCase().includes(q) || (u.email || '').toLowerCase().includes(q) || (u.username || '').toLowerCase().includes(q);
  });

  // Clears a stale/mistaken link — e.g. the linked user was deleted from
  // Admin Panel -> Users (all_employees.user_id has no FK, so it wouldn't
  // clear itself for anything deleted before that cleanup was added), or the
  // wrong account got linked. Employee goes back to showing "Create Login" /
  // "Link Existing" afterward.
  const handleUnlinkUser = async (emp: Employee) => {
    if (!(await confirmDialog(`Unlink ${emp.name}'s login account? This only removes the link — the user account itself (if it still exists) is not deleted.`))) return;
    setUnlinkingId(emp.id);
    try {
      const res = await fetch(apiUrl(`/api/employees/${emp.id}/link-user`), { method: 'DELETE', headers: authHeaders });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to unlink');
      setMessage({ type: 'success', text: `Unlinked ${emp.name}'s login account.` });
      fetchAll();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Something went wrong' });
    } finally {
      setUnlinkingId(null);
    }
  };

  // Tooltip on the Department cell below — who that Department's Supervisor
  // is (if any), so the Admin doesn't have to jump to the Departments tab
  // just to see who'd auto-approve this Employee's requests first.
  // Head of the Department and who this person reports to (their requests'
  // first approver: Direct Supervisor, else their team's Supervisor, else the
  // Head — not when their team skips the Head).
  const departmentSupervisorLabel = (departmentId: number | null | undefined, reportsTo?: string | null) => {
    const d = departmentId ? departments.find((x) => x.id === departmentId) : null;
    return [d?.head_name ? `Head: ${d.head_name}` : '', `Reports to: ${reportsTo || 'Not set'}`].filter(Boolean).join('\n');
  };

  // The search waits for a pause in typing; any change of search / status / size goes back to page 1.
  const [appliedSearch, setAppliedSearch] = useState((rv?.search ?? '').trim());
  useEffect(() => {
    const t = setTimeout(() => setAppliedSearch(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);
  // Not on the first run when coming back from Module Access — keep its page.
  const keepPage = useRef(!!rv);
  useEffect(() => {
    if (keepPage.current) {
      keepPage.current = false;
      return;
    }
    setPage(1);
    setPicked(new Set());
  }, [appliedSearch, statusFilter, deptFilter, filters, pageSize, grouping.grouped, noSupervisor, checkinFilter]);
  // Back at the same place in the list once it has loaded.
  const restoreScroll = useRef(rv?.scrollY ?? 0);
  useEffect(() => {
    if (!restoreScroll.current || loading) return;
    const y = restoreScroll.current;
    restoreScroll.current = 0;
    requestAnimationFrame(() => window.scrollTo({ top: y }));
  }, [loading]);
  useEffect(() => {
    listQuery.current = { page, pageSize, q: appliedSearch, status: statusFilter, department: deptFilter, filters, group: grouping.grouped, noSupervisor, checkin: checkinFilter };
    fetchEmployees();
  }, [page, pageSize, appliedSearch, statusFilter, deptFilter, filters, grouping.grouped, noSupervisor, checkinFilter, fetchEmployees]);
  const filtered = employees;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageRows = employees;
  const deptOf = (e: { department?: string | null }) => String(e.department || '').trim();
  const groupOf = new Map(deptGroups.map((g) => [g.department, g]));
  const allFolded = deptGroups.length > 0 && deptGroups.every((g) => grouping.folded.has(g.department));

  return (
    <div className="space-y-5">
      {headcountOpen && <EmployeeHeadcountSheet token={token} source="employees" canExport={canExportEmployees} onClose={() => setHeadcountOpen(false)} />}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <Contact className="w-5 h-5 text-blue-600" />
            Employees
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            The company-wide employee directory — Employee ID, Name, Designation, Department, Email, Phone.
          </p>
        </div>
        {/* The Photos list has its own Excel; these belong to the directory. */}
        <div className={`flex-wrap items-center gap-2 ${view === 'photos' ? 'hidden' : 'flex'}`}>
          {canHeadcount && (
            <button
              type="button"
              onClick={() => setHeadcountOpen(true)}
              className="flex items-center justify-center gap-1.5 py-2 px-4 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 font-semibold rounded-xl shadow-sm transition-all text-sm whitespace-nowrap"
              title="How many work at each Head Office / Project and Branch, with the list"
            >
              <Building2 className="w-4 h-4" /> Office / Project
            </button>
          )}
          {canExportEmployees && (
            <button
              type="button"
              disabled={exporting}
              onClick={async () => {
                setExporting(true);
                try {
                  const n = await exportEmployees(token, 'employees', statusFilter, deptFilter, { ...filters, ...(appliedSearch ? { q: appliedSearch } : {}) }, grouping.grouped);
                  setMessage({ type: 'success', text: `Exported ${n} employees.` });
                } catch (e: any) {
                  setMessage({ type: 'error', text: e.message });
                } finally {
                  setExporting(false);
                }
              }}
              className="flex items-center justify-center gap-1.5 py-2 px-4 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 font-semibold rounded-xl shadow-sm transition-all text-sm whitespace-nowrap disabled:opacity-50"
              title="Every employee the search and filters show (all pages), as Excel in the HR Data Import layout"
            >
              <FileSpreadsheet className="w-4 h-4" /> {exporting ? 'Exporting…' : 'Export'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setUnlinkedOpen(true)}
            className="flex items-center justify-center gap-1.5 py-2 px-4 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 font-semibold rounded-xl shadow-sm transition-all text-sm whitespace-nowrap"
            title="Logins with no employee record linked — link them here"
          >
            <Link2 className="w-4 h-4" /> Unlinked logins
          </button>
          <button
            type="button"
            onClick={openCreateForm}
            className="flex items-center justify-center gap-1.5 py-2 px-4 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl shadow-sm transition-all text-sm whitespace-nowrap"
          >
            <Plus className="w-4 h-4" /> New Employee
          </button>
        </div>
      </div>

      {message && (
        <div className={`p-3.5 rounded-xl border flex items-center justify-between text-sm ${
          message.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-800'
        }`}>
          <span>{message.text}</span>
          <button onClick={() => setMessage(null)} className="text-xs underline opacity-70 hover:opacity-100">Dismiss</button>
        </div>
      )}

      <div className="inline-flex p-1 bg-slate-100 rounded-xl gap-1">
        {([
          ['directory', 'Directory', <Contact key="d" className="w-3.5 h-3.5" />],
          ['history', 'Change History', <History key="h" className="w-3.5 h-3.5" />],
          ...(canPhotos ? [['photos', 'Photos', <Camera key="p" className="w-3.5 h-3.5" />]] : [])
        ] as [typeof view, string, React.ReactNode][]).map(([k, label, icon]) => (
          <button
            key={k}
            type="button"
            onClick={() => setView(k)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              view === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            {icon} {label}
          </button>
        ))}
      </div>

      {view === 'directory' && (
        // Desktop: search & filters stay under the header while the list
        // scrolls; the column titles stick right under them (barH).
        <div ref={barRef} className="md:sticky md:top-16 md:z-20">
        <EmployeeFilterBar
          search={search}
          onSearch={setSearch}
          status={statusFilter}
          onStatus={setStatusFilter}
          counts={counts}
          total={total}
          dept={deptFilter}
          onDept={setDeptFilter}
          departments={[...new Set(departments.map((d) => d.name))].sort((a, b) => a.localeCompare(b))}
          filters={filters}
          onFilter={setFilter}
          options={filterOptions}
          onClearAll={() => {
            setSearch('');
            setDeptFilter('');
            setFilters({});
            setNoSupervisor(false);
            setCheckinFilter('');
          }}
        />
        <div className="flex flex-wrap items-center gap-2 mt-2 px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-[11px] text-slate-500">
          <button
            type="button"
            data-testid="filter-no-supervisor"
            aria-pressed={noSupervisor}
            onClick={() => setNoSupervisor((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border font-semibold transition-colors ${
              noSupervisor ? 'bg-rose-600 border-rose-600 text-white' : 'bg-white border-rose-200 text-rose-700 hover:bg-rose-50'
            }`}
            title="Active employees whose requests go to nobody first — no Direct Supervisor, team Supervisor or Head"
          >
            Supervisor: Not set ({(counts.no_supervisor || 0).toLocaleString()}){noSupervisor ? ' ✕' : ''}
          </button>
          <select
            aria-label="Check-in"
            data-testid="filter-checkin"
            value={checkinFilter}
            onChange={(e) => setCheckinFilter(e.target.value)}
            className={`px-2.5 py-1 rounded-full border font-semibold text-[11px] ${checkinFilter ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-slate-200 text-slate-600'}`}
            title="Where they may check in (Users → Module Access → Remote Attendance)"
          >
            <option value="">Check-in: All</option>
            <option value="any">Any project ({counts.checkin?.any ?? 0})</option>
            <option value="list">Only listed projects ({counts.checkin?.list ?? 0})</option>
            <option value="branch">Their Branch ({counts.checkin?.branch ?? 0})</option>
            <option value="none">Can't check in ({counts.checkin?.none ?? 0})</option>
          </select>
          <span className="hidden sm:inline-flex items-center gap-1.5">
            Supervisor from: <SupervisorSourceTag source="direct" /> <SupervisorSourceTag source="team" /> <SupervisorSourceTag source="head" />
            <span className="text-slate-400">— the first one set is used</span>
          </span>
        </div>
        </div>
      )}

      {unlinkedOpen && <UnlinkedLoginsPopup token={token} onClose={() => setUnlinkedOpen(false)} onLinked={() => void fetchEmployees()} />}

      {view === 'photos' && canPhotos ? (
        <EmployeePhotos
          token={token}
          canRemind={employeeLayer(user, 'employees', 'photo_remind')}
          isSuperAdmin={isSuperAdmin}
          onCreateLogin={(p) => openCreateLoginForm({ id: p.id, employee_id: p.employee_id || null, name: p.name, designation: p.designation, department: p.department, email: p.email, phone: null, is_active: true })}
          onMessage={setMessage}
          refreshKey={photosKey}
        />
      ) : view === 'history' ? (
        <EmployeeChangeHistory token={token} />
      ) : loading ? (
        <EmployeesTableSkeleton />
      ) : filtered.length === 0 ? (
        <div className="bg-white border border-dashed border-slate-300 rounded-2xl p-10 text-center">
          <Contact className="w-8 h-8 text-slate-300 mx-auto mb-2" />
          <p className="text-sm text-slate-500">
            {counts.all === 0 ? 'No employees yet. Add the first one to get started.' : 'No employees match your search.'}
          </p>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-clip">
          <div className="flex flex-col-reverse sm:flex-row items-start sm:items-center justify-between gap-2 px-3 py-2 border-b border-slate-100">
            <span className="text-[11.5px] text-slate-500">
              {total.toLocaleString()} {total === 1 ? 'person' : 'people'}
              {grouping.grouped && deptGroups.length > 0 ? ` in ${deptGroups.length} ${deptGroups.length === 1 ? 'department' : 'departments'}` : ''}
            </span>
            <GroupByBar
              mode={grouping.mode}
              onMode={grouping.setMode}
              allFolded={allFolded}
              onFoldAll={() => grouping.foldAll(deptGroups.map((g) => g.department))}
              onUnfoldAll={grouping.unfoldAll}
            />
          </div>
          {canEditCheckIn && picked.size > 0 && (
            <EmployeeCheckInBulkBar
              token={token}
              picked={picked.size}
              userIds={pageRows.filter((x) => picked.has(x.id) && x.user_id).map((x) => Number(x.user_id))}
              projects={projects}
              onClear={() => setPicked(new Set())}
              onDone={(msg) => {
                setPicked(new Set());
                setMessage({ type: 'success', text: msg });
                void fetchEmployees();
              }}
            />
          )}
          {/* Wide screens: no side-scroll box, so the column titles stick to the
              page right under the sticky filter bar. Phones show cards. */}
          <div className="overflow-x-auto xl:overflow-x-visible">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50">
                  <th style={{ top: 64 + barH }} className="sticky z-[2] bg-slate-50 shadow-[inset_0_-1px_0_#e2e8f0] px-2.5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <span className="inline-flex items-center gap-2">
                      {canEditCheckIn && (
                        <input
                          type="checkbox"
                          aria-label="Select every row on this page"
                          title="Select rows to change their check-in projects together"
                          checked={pageRows.length > 0 && pageRows.every((x) => picked.has(x.id))}
                          onChange={(e) => setPicked(e.target.checked ? new Set(pageRows.map((x) => x.id)) : new Set())}
                        />
                      )}
                      Employee
                    </span>
                  </th>
                  <th style={{ top: 64 + barH }} className="sticky z-[2] bg-slate-50 shadow-[inset_0_-1px_0_#e2e8f0] px-2.5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">Designation</th>
                  <th style={{ top: 64 + barH }} className="sticky z-[2] bg-slate-50 shadow-[inset_0_-1px_0_#e2e8f0] px-2.5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">Department</th>
                  <th style={{ top: 64 + barH }} className="sticky z-[2] bg-slate-50 shadow-[inset_0_-1px_0_#e2e8f0] px-2.5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">Supervisor</th>
                  <th style={{ top: 64 + barH }} className="sticky z-[2] bg-slate-50 shadow-[inset_0_-1px_0_#e2e8f0] px-2.5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">Duty Location<br />/ Branch · Check-in</th>
                  <th style={{ top: 64 + barH }} className="sticky z-[2] bg-slate-50 shadow-[inset_0_-1px_0_#e2e8f0] px-2.5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">Contact</th>
                  <th style={{ top: 64 + barH }} className="sticky z-[2] bg-slate-50 shadow-[inset_0_-1px_0_#e2e8f0] px-2.5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">Status</th>
                  <th style={{ top: 64 + barH }} className="sticky z-[2] bg-slate-50 shadow-[inset_0_-1px_0_#e2e8f0] px-2.5 py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">Login</th>
                  <th style={{ top: 64 + barH }} className="sticky right-0 z-[3] bg-slate-50 px-2.5 py-3 text-right text-[11px] font-semibold uppercase tracking-wider text-slate-500 shadow-[inset_0_-1px_0_#e2e8f0,-8px_0_12px_-10px_rgba(15,23,42,0.25)]">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pageRows.map((emp, i) => {
                  const dept = deptOf(emp);
                  const head = grouping.grouped && (i === 0 || deptOf(pageRows[i - 1]) !== dept);
                  const g = groupOf.get(dept);
                  const folded = grouping.grouped && grouping.folded.has(dept);
                  return (
                  <React.Fragment key={emp.id}>
                  {head && (
                    <DeptHeaderRow
                      colSpan={9}
                      department={dept}
                      continued={i === 0 && currentPage > 1 && (g?.count || 0) > 0 && !!pageRows.length && (() => { const prev = (currentPage - 1) * pageSize; let before = 0; for (const x of deptGroups) { if (x.department === dept) break; before += x.count; } return prev > before; })()}
                      stats={g ? statsText(`${g.count.toLocaleString()} ${g.count === 1 ? 'person' : 'people'}`, [['Active', g.active], ['Inactive', g.inactive], ['Has login', g.has_login]]) : ''}
                      folded={folded}
                      onToggle={() => grouping.toggle(dept)}
                    />
                  )}
                  {!folded && (
                  <tr
                    className="group hover:bg-slate-50 transition-colors cursor-pointer"
                    title="Click to view"
                    onClick={(ev) => {
                      // The row's own buttons (Edit, Transfer, Login…) keep their job.
                      if ((ev.target as HTMLElement).closest('button, a, input, select, label, textarea')) return;
                      setViewEmp(emp);
                    }}
                  >
                    <td className="px-2.5 py-3 min-w-[160px]">
                      <div className="flex items-center gap-2.5">
                    {canEditCheckIn && (
                        <input
                          type="checkbox"
                          aria-label={`Select ${emp.name}`}
                          checked={picked.has(emp.id)}
                          onChange={(e) =>
                            setPicked((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(emp.id);
                              else next.delete(emp.id);
                              return next;
                            })
                          }
                        />
                    )}
                      {/* Their profile photo (Self Service -> Personal Data), or
                          initials when there is none / no login is linked. */}
                      <UserAvatar userId={emp.user_id ?? null} name={emp.name} token={token} className="w-8 h-8 text-[11px]" />
                      <div className="min-w-0">
                      <div className="font-semibold text-slate-900 text-xs">
                        {emp.name}
                        {companyCode((emp as any).company_id) && (
                          <span className="ml-1.5 align-middle text-[9px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">
                            {companyCode((emp as any).company_id)}
                          </span>
                        )}
                      </div>
                      {emp.employee_id && (
                        <div className="text-[11px] text-slate-400 font-mono">{emp.employee_id}</div>
                      )}
                      </div>
                      </div>
                    </td>
                    <td className="px-2.5 py-3 text-xs text-slate-700 min-w-[95px] max-w-[160px]">
                      {emp.designation ? (
                        <span className="inline-flex items-start gap-1"><Briefcase className="w-3 h-3 text-slate-400 shrink-0 mt-0.5" />{emp.designation}</span>
                      ) : '—'}
                    </td>
                    <td className="px-2.5 py-3 text-xs text-slate-700 min-w-[90px] max-w-[150px]">
                      {emp.department ? (
                        <span className="inline-flex items-start gap-1" title={departmentSupervisorLabel(emp.department_id, emp.reports_to_name)}>
                          <Building2 className="w-3 h-3 text-slate-400 shrink-0 mt-0.5" />{emp.department}
                        </span>
                      ) : '—'}
                    </td>
                    <td className="px-2.5 py-3 text-xs text-slate-700 min-w-[95px] max-w-[150px]" data-testid="emp-supervisor">
                      {emp.reports_to_name ? (
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="font-medium text-slate-800">{emp.reports_to_name}</span>
                            <SupervisorSourceTag source={emp.reports_to_source || 'direct'} />
                          </div>
                          {emp.reports_to_why && <div className="text-[10.5px] text-slate-400 truncate" title={emp.reports_to_why}>{emp.reports_to_why}</div>}
                        </div>
                      ) : (
                        <span className="inline-block text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-50 text-rose-600 border border-rose-100">Not set</span>
                      )}
                    </td>
                    <td className="px-2.5 py-3 text-xs text-slate-700 min-w-[110px] max-w-[150px]">
                      {(() => {
                        // The linked Branch (Admin Panel -> Branches), else the imported text.
                        const b = emp.branch_id ? branches.find((x) => x.id === Number(emp.branch_id)) : undefined;
                        const label = b?.branch_name || emp.branch || '';
                        if (!label) return <span className="text-slate-400">—</span>;
                        return (
                          <span className="flex items-start gap-1" title={b ? undefined : 'Not in Admin Panel -> Branches'}>
                            <MapPin className="w-3 h-3 text-slate-400 shrink-0 mt-0.5" />
                            <span className="min-w-0">
                              <span className="block">{label}</span>
                              {b && (
                                <span className={`inline-block mt-0.5 text-[9px] font-bold px-1.5 py-0.5 rounded ${b.branch_type === 'project_site' ? 'bg-amber-50 text-amber-700' : 'bg-sky-50 text-sky-700'}`}>
                                  {b.branch_type === 'project_site' ? 'Project Side' : 'Head Office'}
                                </span>
                              )}
                            </span>
                          </span>
                        );
                      })()}
                      {/* Where their login may check in (Users -> Module Access -> Remote Attendance). */}
                      {emp.user_id && (
                        <div className="mt-1.5 pt-1.5 border-t border-dashed border-slate-200" data-testid="emp-checkin">
                          <span className="block text-[9.5px] font-semibold uppercase tracking-wider text-slate-400 mb-0.5">Check-in</span>
                          <CheckInCell summary={emp.checkin} hasLogin />
                        </div>
                      )}
                    </td>
                    <td className="px-2.5 py-3 text-xs text-slate-600 min-w-[130px] max-w-[180px]">
                      {emp.email && (
                        <div className="flex items-center gap-1 min-w-0 max-w-[150px]" title={emp.email}><Mail className="w-3 h-3 text-slate-400 shrink-0" /><span className="truncate">{emp.email}</span></div>
                      )}
                      {emp.phone && (
                        <div className="flex items-center gap-1 mt-0.5"><Phone className="w-3 h-3 text-slate-400" />{emp.phone}</div>
                      )}
                      {!emp.email && !emp.phone && '—'}
                    </td>
                    <td className="px-2.5 py-3 whitespace-nowrap">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${emp.is_active ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-slate-100 text-slate-500 border border-slate-200'}`}>
                        {emp.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="px-2.5 py-3 whitespace-nowrap">
                      {emp.user_id ? (
                        <div className="flex items-center gap-1">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                            <ShieldCheck className="w-3 h-3" /> Has Login
                          </span>
                          {onOpenModuleAccess && (
                            <button
                              type="button"
                              onClick={() => {
                                try {
                                  sessionStorage.setItem(RETURN_VIEW_KEY, JSON.stringify({ search, status: statusFilter, dept: deptFilter, filters, page, pageSize, scrollY: window.scrollY }));
                                } catch {
                                  // storage unavailable — Back opens the list from the top
                                }
                                onOpenModuleAccess(emp.user_id!);
                              }}
                              className="p-1 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                              title="Open this account (Account, Access, Features, Activity)"
                              aria-label="Open login account"
                            >
                              <KeyRound className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleUnlinkUser(emp)}
                            disabled={unlinkingId === emp.id}
                            className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors disabled:opacity-50"
                            title="Unlink this login account (e.g. it was deleted, or linked by mistake)"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ) : (
                        <div className="flex flex-col items-start gap-1">
                          <button
                            type="button"
                            onClick={() => openCreateLoginForm(emp)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-500 border border-slate-200 hover:bg-blue-50 hover:text-blue-700 hover:border-blue-200 transition-colors"
                            title="Create a login account for this employee"
                          >
                            <KeyRound className="w-3 h-3" /> Create Login
                          </button>
                          <button
                            type="button"
                            onClick={() => openLinkUserForm(emp)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-500 border border-slate-200 hover:bg-blue-50 hover:text-blue-700 hover:border-blue-200 transition-colors"
                            title="Link this employee to an already-existing login account"
                          >
                            <Link2 className="w-3 h-3" /> Link Existing
                          </button>
                        </div>
                      )}
                    </td>
                    <td className="sticky right-0 bg-white group-hover:bg-slate-50 px-2 py-3 whitespace-nowrap text-right shadow-[-8px_0_12px_-10px_rgba(15,23,42,0.25)]">
                      <div className="flex items-center justify-end gap-1">
                        {pendingTransfers.get(emp.id) && (
                          <span
                            className="hidden md:inline-flex flex-col items-end mr-1 leading-tight"
                            data-testid="transfer-pending-badge"
                            title={pendingTransfers.get(emp.id)!.status === 'pending' ? 'Transfer waiting for approval' : 'Transfer approved, waiting for its date'}
                          >
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                              Transfer {pendingTransfers.get(emp.id)!.status === 'pending' ? 'pending' : 'due'} · {toDateInput(pendingTransfers.get(emp.id)!.effective_date)}
                            </span>
                            <span className="text-[10px] text-slate-500">
                              {pendingTransfers.get(emp.id)!.to_department ? `→ ${pendingTransfers.get(emp.id)!.to_department}` : ''}
                              {pendingTransfers.get(emp.id)!.status === 'pending' ? ` · step ${pendingTransfers.get(emp.id)!.current_step}/${pendingTransfers.get(emp.id)!.total_steps}` : ''}
                            </span>
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => openTransferForm(emp)}
                          className={`p-1.5 rounded-lg transition-colors ${pendingTransfers.get(emp.id) ? 'text-amber-600 bg-amber-50' : 'text-slate-400 hover:text-violet-600 hover:bg-violet-50'}`}
                          title={pendingTransfers.get(emp.id) ? 'Open the waiting transfer' : 'Transfer'}
                        >
                          <ArrowLeftRight className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditForm(emp)}
                          className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                          title="Edit"
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                        {canDeleteEmployee && (
                        <button
                          type="button"
                          onClick={() => handleDelete(emp.id)}
                          disabled={deletingId === emp.id}
                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors disabled:opacity-50"
                          title="Delete"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                        )}
                      </div>
                    </td>
                  </tr>
                  )}
                  </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-col sm:flex-row items-center justify-between gap-2 px-4 py-3 border-t border-slate-200 bg-slate-50/60 text-xs text-slate-600">
            <div className="flex items-center gap-2">
              <span>
                Showing {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, total)} of {total}
              </span>
              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                className="py-1 px-2 bg-white border border-slate-200 rounded-lg text-xs"
                aria-label="Rows per page"
              >
                {[25, 50, 100, 200].map((n) => (
                  <option key={n} value={n}>{n} / page</option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-1">
              <button type="button" onClick={() => setPage(1)} disabled={currentPage === 1} className="px-2 py-1 rounded-lg border border-slate-200 bg-white disabled:opacity-40">First</button>
              <button type="button" onClick={() => setPage(currentPage - 1)} disabled={currentPage === 1} className="px-2 py-1 rounded-lg border border-slate-200 bg-white disabled:opacity-40">Prev</button>
              <span className="px-2">Page {currentPage} of {pageCount}</span>
              <button type="button" onClick={() => setPage(currentPage + 1)} disabled={currentPage === pageCount} className="px-2 py-1 rounded-lg border border-slate-200 bg-white disabled:opacity-40">Next</button>
              <button type="button" onClick={() => setPage(pageCount)} disabled={currentPage === pageCount} className="px-2 py-1 rounded-lg border border-slate-200 bg-white disabled:opacity-40">Last</button>
            </div>
          </div>
        </div>
      )}

      {viewEmp && (
        <EmployeeViewPopup
          token={token}
          emp={viewEmp}
          branches={branches}
          onClose={() => setViewEmp(null)}
          onEdit={() => {
            const e = viewEmp;
            setViewEmp(null);
            openEditForm(e);
          }}
        />
      )}

      {/* --- Create / Edit Modal --- (wide, three columns on a big screen,
          full screen on a phone; house-style liquid glass) */}
      {showForm && (
        <div className="fixed inset-0 z-50 liquid-glass-backdrop flex items-stretch sm:items-center justify-center sm:p-4">
          <div className="liquid-glass liquid-glass-in w-full max-w-6xl h-full sm:h-auto sm:max-h-[92vh] overflow-y-auto rounded-none sm:rounded-[32px]">
            <div className="p-5 border-b border-slate-900/5 flex items-center justify-between sticky top-0 bg-white/75 backdrop-blur-md z-10">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Contact className="w-4.5 h-4.5 text-blue-600" />
                {editingId ? 'Edit Employee' : 'New Employee'}
              </h3>
              <button type="button" onClick={closeForm} aria-label="Close" className="liquid-glass-chip w-9 h-9 rounded-full grid place-items-center text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Tab nav — Employee Info / Status / Contact / Supervisor, restyled
                to this app's own look (not the reference screenshots' purple
                sidebar). Payment and History need a saved employee; Supervisor
                and Check-in are set on a new one too, before it can be added. */}
            <div className="grid grid-cols-4 sm:grid-cols-8 gap-1 px-3 sm:px-5 pt-2 border-b border-slate-900/5 sticky top-[77px] bg-white/75 backdrop-blur-md z-10">
              {FORM_TABS.map((t) => {
                const disabled = (t.key === 'payment' || t.key === 'history') && !editingId;
                const lacks = triedAdd && missing.some((m) => m.tab === t.key);
                const active = formTab === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    disabled={disabled}
                    onClick={() => setFormTab(t.key)}
                    title={disabled ? `Save the employee first to manage ${t.label}` : undefined}
                    className={`flex flex-col items-center justify-start gap-0.5 px-1 py-1.5 text-[11px] leading-tight text-center font-semibold rounded-t-lg border-b-2 transition-colors ${
                      active
                        ? 'border-blue-600 text-blue-700'
                        : disabled
                        ? 'border-transparent text-slate-300 cursor-not-allowed'
                        : 'border-transparent text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {t.icon}
                    <span className={`sm:hidden ${lacks ? 'text-rose-600' : ''}`}>{t.short}{!editingId && (t.key === 'supervisor' || t.key === 'checkin') ? ' *' : ''}</span>
                    <span className={`hidden sm:inline ${lacks ? 'text-rose-600' : ''}`}>{t.label}{!editingId && (t.key === 'supervisor' || t.key === 'checkin') ? ' *' : ''}</span>
                  </button>
                );
              })}
            </div>

            <form onSubmit={handleSubmit} noValidate={!editingId} className="p-5 space-y-4">
              {formTab === 'info' && (
              <>
              <div className="space-y-4 lg:space-y-0 lg:grid lg:grid-cols-3 lg:gap-4">
              <div className="grid sm:grid-cols-2 gap-4 lg:contents">
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Employee ID{star}</label>
                  <input
                    type="text"
                    value={form.employee_id}
                    onChange={(e) => setForm((f) => ({ ...f, employee_id: e.target.value }))}
                    placeholder="e.g. 220810019"
                    className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Name *</label>
                  <input
                    type="text"
                    required
                    value={form.name}
                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="Full name"
                    className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-4 lg:contents">
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Designation{star}</label>
                  <Combobox
                    free
                    ariaLabel="Designation"
                    value={form.designation}
                    onChange={(v) => setForm((f) => ({ ...f, designation: v }))}
                    options={designationNames}
                    placeholder="Type to find — e.g. Executive"
                    className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                  />
                  {isNewDesignation(form.designation) && (
                    <p className="mt-1 text-[11px] text-amber-700">New designation — it is added to Designations (with its own code) when you save.</p>
                  )}
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Department{star}</label>
                  <SearchSelect
                    value={form.department_id ?? ''}
                    onChange={(e) => setForm((f) => ({ ...f, department_id: e.target.value ? Number(e.target.value) : null, department: '' }))}
                    className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                  >
                    <option value="">— None —</option>
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}{d.supervisor_name ? ` (Supervisor: ${d.supervisor_name})` : ''}</option>
                    ))}
                  </SearchSelect>
                  {departments.length === 0 && (
                    <p className="mt-1 text-[11px] text-slate-400">
                      No Departments set up yet — add one from Admin Panel -&gt; Departments.
                    </p>
                  )}
                  {!form.department_id && form.department.trim() && (
                    <p className="mt-1 text-[11px] text-amber-700">
                      On file: <b>{form.department}</b> — not in Admin Panel -&gt; Departments. It stays as it is; pick one above to link it.
                    </p>
                  )}
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-4 lg:contents">
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Email</label>
                  <input
                    type="email"
                    value={form.email}
                    onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                    placeholder="name@company.com"
                    className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Official Contact No.</label>
                  {canPickSim ? (
                    <Combobox
                      free
                      value={form.phone}
                      onChange={(v) => setForm((f) => ({ ...f, phone: v }))}
                      options={[]}
                      items={simStock}
                      heading="SIMs in stock"
                      ariaLabel="Official Contact No."
                      placeholder="Type, or pick from SIM stock"
                      className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                    />
                  ) : (
                    <input
                      type="text"
                      value={form.phone}
                      onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
                      placeholder="e.g. 01877772209"
                      className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                    />
                  )}
                  <ContactSimHint token={token} phone={form.phone} employeeId={editingId} onUse={(n) => setForm((f) => ({ ...f, phone: n }))} />
                </div>
                <div>
                  <label htmlFor="emp-extension-no" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Extension No.</label>
                  <input
                    id="emp-extension-no"
                    type="text"
                    inputMode="numeric"
                    maxLength={60}
                    value={form.extension_no}
                    onChange={(e) => setForm((f) => ({ ...f, extension_no: e.target.value }))}
                    placeholder="e.g. 105 (several: 105, 210)"
                    className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                  />
                  <p className="text-[11px] text-slate-400 mt-1">The office desk phone extension — shown in the Employee Directory.</p>
                </div>
                <div>
                  <DateField label={`Joining Date${star}`} value={form.joining_date} onChange={(v) => setForm((f) => ({ ...f, joining_date: v }))} />
                  <p className="text-[11px] text-slate-400 mt-1">Days before this aren't counted as Absent.</p>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Attendance Device PIN</label>
                  <input
                    type="text"
                    value={form.zk_device_pin}
                    onChange={(e) => setForm((f) => ({ ...f, zk_device_pin: e.target.value }))}
                    placeholder={editingId ? 'e.g. 1045' : 'Blank = the Employee ID'}
                    className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                  />
                  <p className="text-[11px] text-slate-400 mt-1">The User ID this person is enrolled under on the office fingerprint/face machine — links their punches to Office Attendance.{!editingId && ' Left blank, the Employee ID is used.'}</p>
                </div>
              </div>

              </div>

              <div className="pt-1">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">Personal Details</p>
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  <TextField label="Middle Name" value={form.middle_name} onChange={(v) => setForm((f) => ({ ...f, middle_name: v }))} placeholder="Middle name" />
                  <SelectField label={`Gender${star}`} value={form.gender} onChange={(v) => setForm((f) => ({ ...f, gender: v }))} options={GENDER_OPTIONS} />
                  <DateField label={`Date of Birth${star}`} value={form.date_of_birth} onChange={(v) => setForm((f) => ({ ...f, date_of_birth: v }))} />
                  <TextField label="NID / SSN" value={form.nid_ssn} onChange={(v) => setForm((f) => ({ ...f, nid_ssn: v }))} placeholder="e.g. 5108703397" />
                  <TextField label="Nationality" value={form.nationality} onChange={(v) => setForm((f) => ({ ...f, nationality: v }))} placeholder="e.g. Bangladeshi" />
                  <SelectField label="Marital Status" value={form.marital_status} onChange={(v) => setForm((f) => ({ ...f, marital_status: v }))} options={MARITAL_STATUS_OPTIONS} />
                  <SelectField label="Blood Group" value={form.blood_group} onChange={(v) => setForm((f) => ({ ...f, blood_group: v }))} options={BLOOD_GROUP_OPTIONS} />
                  <TextField label="Religion" value={form.religion} onChange={(v) => setForm((f) => ({ ...f, religion: v }))} placeholder="e.g. Islam" />
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer mt-3">
                  <input
                    type="checkbox"
                    checked={form.is_foreigner}
                    onChange={(e) => setForm((f) => ({ ...f, is_foreigner: e.target.checked }))}
                    className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600 cursor-pointer"
                  />
                  Foreigner
                </label>
              </div>

              <label className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
                <button
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, is_active: !f.is_active, create_login: editingId || linkedLogin ? f.create_login : !f.is_active }))}
                  className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors shrink-0 ${
                    form.is_active ? 'bg-emerald-500' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                      form.is_active ? 'translate-x-[18px]' : 'translate-x-1'
                    }`}
                  />
                </button>
                <span className="flex items-center gap-1.5">
                  {form.is_active ? <Eye className="w-3.5 h-3.5 text-slate-400" /> : <EyeOff className="w-3.5 h-3.5 text-slate-400" />}
                  {form.is_active ? 'Active' : 'Inactive'}
                </span>
              </label>

              {/* Also create a login — only offered while adding a brand-new
                  Employee (editing goes through PUT, which never touches
                  users; an already-existing employee without a login gets
                  one later via the row's own "Create Login" action instead). */}
              {!editingId && (
                <div className="rounded-xl border border-slate-200 p-3.5 space-y-3">
                  <label className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
                    <button
                      type="button"
                      onClick={() => setForm((f) => ({ ...f, create_login: !f.create_login }))}
                      className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors shrink-0 ${
                        form.create_login ? 'bg-blue-600' : 'bg-slate-300'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                          form.create_login ? 'translate-x-[18px]' : 'translate-x-1'
                        }`}
                      />
                    </button>
                    <span className="flex items-center gap-1.5 font-semibold">
                      <KeyRound className="w-3.5 h-3.5 text-slate-400" /> Also create a login account for this employee
                    </span>
                  </label>
                  {!form.create_login && (linkedLogin || willBeActive) && (
                    <p className={`pl-11 text-[11px] ${linkedLogin ? 'text-slate-500' : 'text-amber-700'}`}>
                      {linkedLogin ? `${form.employee_id.trim()} already has a login — this employee is linked to it.` : 'An active employee needs a login account.'}
                    </p>
                  )}

                  {form.create_login && (
                    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 pl-11">
                      <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Login ID</label>
                        {form.employee_id.trim() ? (
                          <div className="px-3 py-2.5 bg-slate-100 border border-slate-200 rounded-xl text-slate-900 text-sm font-mono">{form.employee_id.trim()}</div>
                        ) : (
                          <input
                            type="text"
                            value={form.login_username}
                            onChange={(e) => setForm((f) => ({ ...f, login_username: e.target.value }))}
                            placeholder="Enter the Employee ID above"
                            className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                          />
                        )}
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Login Password *</label>
                        <input
                          type="text"
                          value={form.login_password}
                          onChange={(e) => setForm((f) => ({ ...f, login_password: e.target.value }))}
                          placeholder={PASSWORD_HINT}
                          className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                        />
                      </div>
                      <p className="sm:col-span-2 lg:col-span-3 text-[11px] text-slate-400">
                        Signs in with the Employee ID as Login ID (the Email above works too) + this password, as a regular User.
                      </p>

                      {/* Project Access — same user_project_permissions grant Admin Panel ->
                          Users -> Project Access sets, just applied the moment the login is
                          created instead of as a separate follow-up trip. */}
                      <div className="sm:col-span-2 lg:col-span-3 rounded-xl border border-slate-200 p-3 space-y-2">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                          <FolderKanban className="w-3.5 h-3.5 text-slate-400" /> Project Access
                        </p>
                        {projects.length === 0 ? (
                          <p className="text-xs text-slate-400">No projects exist yet. Add one from the Projects tab first.</p>
                        ) : (
                          <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                            {projects.map((p) => (
                              <label key={p.id} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer py-1">
                                <input
                                  type="checkbox"
                                  checked={form.login_project_ids.includes(p.id)}
                                  onChange={() => toggleFormProject(p.id)}
                                  className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600 cursor-pointer"
                                />
                                {p.project_name}
                              </label>
                            ))}
                          </div>
                        )}
                        <p className="text-[11px] text-slate-400">Which Projects this login can see/use. Leave unchecked to grant none for now.</p>
                      </div>

                      {/* Module Access — Superadmin-only, same admin_module_permissions grant
                          Admin Panel -> Users -> Module Access sets. Hidden entirely for a
                          plain Admin, same as that dedicated action already is. */}
                      {isSuperAdmin && (
                        <div className="sm:col-span-2 lg:col-span-3 rounded-xl border border-slate-200 p-3 space-y-2">
                          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                            <LayoutGrid className="w-3.5 h-3.5 text-slate-400" /> Module Access
                          </p>
                          <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                            {ADMIN_MODULES.map((m) => (
                              <label key={m.key} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer py-1">
                                <input
                                  type="checkbox"
                                  checked={form.login_module_keys.includes(m.key)}
                                  onChange={() => toggleFormModule(m.key)}
                                  className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600 cursor-pointer"
                                />
                                {m.label}
                              </label>
                            ))}
                          </div>
                          <p className="text-[11px] text-slate-400">Which Admin Panel tabs this login can open. Leave unchecked to grant none for now.</p>
                        </div>
                      )}

                      <p className="sm:col-span-2 lg:col-span-3 text-[11px] text-slate-400">
                        Role and any further access can still be adjusted afterward from Admin Panel → Users.
                      </p>
                    </div>
                  )}
                </div>
              )}
              </>
              )}

              {formTab === 'status' && (
                <div className="space-y-4">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">Division, Department &amp; Branch</p>
                    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                      {/* Division is the Branch's type, set by the system (BranchDivision.ts). */}
                      {(() => {
                        const picked = form.branch_id ? branches.find((b) => b.id === form.branch_id) : null;
                        const shown = picked ? (picked.branch_type === 'project_site' ? 'Project Side' : 'Head Office') : form.division;
                        return (
                          <div>
                            <label className={fieldLabelClass}>Division</label>
                            <input type="text" value={shown} readOnly disabled placeholder="From the Branch" className={`${fieldInputClass} opacity-80 cursor-not-allowed`} />
                            <p className="mt-1 text-[11px] text-slate-400">Set from the Branch: Head Office or Project Side.</p>
                          </div>
                        );
                      })()}
                      <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Branch{star}</label>
                        <SearchSelect
                          value={form.branch_id ?? ''}
                          onChange={(e) => setForm((f) => ({ ...f, branch_id: e.target.value ? Number(e.target.value) : null, branch: '' }))}
                          className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                        >
                          <option value="">— None —</option>
                          {branches.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.branch_name} ({b.branch_type === 'project_site' ? 'Project Side' : 'Head Office'})
                            </option>
                          ))}
                        </SearchSelect>
                        {branches.length === 0 && (
                          <p className="mt-1 text-[11px] text-slate-400">
                            No Branches set up yet — add one from Admin Panel -&gt; Branches.
                          </p>
                        )}
                        {!form.branch_id && form.branch.trim() && (
                          <p className="mt-1 text-[11px] text-amber-700">
                            On file: <b>{form.branch}</b> — not in Admin Panel -&gt; Branches. It stays as it is; pick one above to link it.
                          </p>
                        )}
                      </div>
                      <TextField label="Unit" value={form.unit} onChange={(v) => setForm((f) => ({ ...f, unit: v }))} placeholder="Unit" />
                      <DateField label="Effective Date" value={form.status_effective_date} onChange={(v) => setForm((f) => ({ ...f, status_effective_date: v }))} />
                    </div>
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">Job Status &amp; Base</p>
                    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                      <SelectField
                        label="Job Status"
                        value={form.job_status}
                        // Resigned / Terminated / Inactive: no longer an active employee (the server enforces it too).
                        onChange={(v) => setForm((f) => { const left = ['Resigned', 'Terminated', 'Inactive'].includes(v); return { ...f, job_status: v, is_active: left ? false : f.is_active, create_login: left && !editingId ? false : f.create_login }; })}
                        options={JOB_STATUS_OPTIONS}
                      />
                      <DateField label="Job Status Effective Date" value={form.job_status_effective_date} onChange={(v) => setForm((f) => ({ ...f, job_status_effective_date: v }))} />
                      <SelectField label={`Job Base${star}`} value={form.job_base} onChange={(v) => setForm((f) => ({ ...f, job_base: v }))} options={JOB_BASE_OPTIONS} />
                      <DateField label="Job Base Effective Date" value={form.job_base_effective_date} onChange={(v) => setForm((f) => ({ ...f, job_base_effective_date: v }))} />
                    </div>
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">Category, Review &amp; Designation</p>
                    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                      <SelectField label={`Employment Category${star}`} value={form.employment_category} onChange={(v) => setForm((f) => ({ ...f, employment_category: v }))} options={EMPLOYMENT_CATEGORY_OPTIONS} />
                      <DateField label="Employment Category Effective Date" value={form.employment_category_effective_date} onChange={(v) => setForm((f) => ({ ...f, employment_category_effective_date: v }))} />
                      <SelectField label="Review Month" value={form.review_month} onChange={(v) => setForm((f) => ({ ...f, review_month: v }))} options={REVIEW_MONTH_OPTIONS} />
                      <DateField label="Designation Effective Date" value={form.designation_effective_date} onChange={(v) => setForm((f) => ({ ...f, designation_effective_date: v }))} />
                    </div>
                  </div>
                </div>
              )}

              {formTab === 'contact' && (
                <div className="space-y-4">
                  <div>
                    {/* The person's own numbers / email / addresses; the office email
                        and phone are on Employee Info. */}
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">Personal Contact</p>
                    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                      <TextField label="Personal Mobile" value={form.mobile} onChange={(v) => setForm((f) => ({ ...f, mobile: v }))} placeholder="e.g. 01896055404" />
                      <TextField label="Telephone" value={form.telephone} onChange={(v) => setForm((f) => ({ ...f, telephone: v }))} placeholder="Landline" />
                      <TextField label="Personal Email" value={form.personal_email} onChange={(v) => setForm((f) => ({ ...f, personal_email: v }))} placeholder="name@gmail.com" type="email" />
                    </div>
                  </div>
                  <div data-testid="emergency-contacts">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">Emergency Numbers</p>
                    {emergency ? (
                      <div className="space-y-3">
                        {emergency.map((c, i) => (
                          <div key={i} className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                            <TextField label={`Emergency Number ${i + 1}`} value={c.phone} onChange={(v) => setEmergencyAt(i, { phone: v })} placeholder="e.g. 01700000000" />
                            <TextField label="Whose number" value={c.name} onChange={(v) => setEmergencyAt(i, { name: v })} placeholder="Name" />
                            <SelectField label="Relation" value={c.relation} onChange={(v) => setEmergencyAt(i, { relation: v })} options={RELATION_OPTIONS} />
                          </div>
                        ))}
                        {moreEmergency > 0 && <p className="text-[11px] text-slate-400">{moreEmergency} more in HR Operations → Service Book.</p>}
                      </div>
                    ) : (
                      <p className="text-xs text-slate-400">Loading…</p>
                    )}
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">Present Address</p>
                    <div className="space-y-3">
                      <TextField label="Address" value={form.present_address} onChange={(v) => setForm((f) => ({ ...f, present_address: v }))} placeholder="House, Road, Area" />
                      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                        <TextField label="Country" value={form.present_country} onChange={(v) => setForm((f) => ({ ...f, present_country: v }))} />
                        <TextField label="State / Division" value={form.present_state} onChange={(v) => setForm((f) => ({ ...f, present_state: v }))} />
                        <TextField label="City" value={form.present_city} onChange={(v) => setForm((f) => ({ ...f, present_city: v }))} />
                        <TextField label="Zip Code" value={form.present_zip} onChange={(v) => setForm((f) => ({ ...f, present_zip: v }))} />
                      </div>
                    </div>
                  </div>
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">Permanent Address</p>
                    <div className="space-y-3">
                      <TextField label="Address" value={form.permanent_address} onChange={(v) => setForm((f) => ({ ...f, permanent_address: v }))} placeholder="House, Road, Area" />
                      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                        <TextField label="Country" value={form.permanent_country} onChange={(v) => setForm((f) => ({ ...f, permanent_country: v }))} />
                        <TextField label="State / Division" value={form.permanent_state} onChange={(v) => setForm((f) => ({ ...f, permanent_state: v }))} />
                        <TextField label="City" value={form.permanent_city} onChange={(v) => setForm((f) => ({ ...f, permanent_city: v }))} />
                        <TextField label="Zip Code" value={form.permanent_zip} onChange={(v) => setForm((f) => ({ ...f, permanent_zip: v }))} />
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {formTab === 'career' && (
                <div className="space-y-4">
                  {savedCareer && (savedCareer.experience.length > 0 || savedCareer.education.length > 0) && (
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Already recorded</p>
                      {savedCareer.experience.map((x: any) => (
                        <div key={`e${x.id}`} className="text-xs text-slate-700">
                          <Briefcase className="w-3 h-3 inline mr-1 text-slate-400" />
                          {x.designation ? `${x.designation}, ` : ''}
                          {x.company_name} <span className="text-slate-400">({x.from_date || '?'} – {x.to_date || 'present'})</span>
                        </div>
                      ))}
                      {savedCareer.education.map((x: any) => (
                        <div key={`d${x.id}`} className="text-xs text-slate-700">
                          <GraduationCap className="w-3 h-3 inline mr-1 text-slate-400" />
                          {x.degree}
                          {x.institute ? `, ${x.institute}` : ''} {x.passing_year && <span className="text-slate-400">({x.passing_year})</span>}
                        </div>
                      ))}
                      <p className="text-[10px] text-slate-400">Edit, verify or attach certificates from HR Operations → Service Book.</p>
                    </div>
                  )}
                  {careerDrafts.map((d, i) => (
                    <div key={i} className="rounded-xl border border-slate-200 p-3">
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">{d.kind === 'experience' ? 'Previous Experience' : 'Education'}</p>
                        <button type="button" onClick={() => setCareerDrafts((ds) => ds.filter((_, j) => j !== i))} className="p-1 text-slate-400 hover:text-rose-600" aria-label="Remove">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <RecordFields kind={d.kind} form={d.data} suggestions={nameSuggestions} onChange={(data) => setCareerDrafts((ds) => ds.map((x, j) => (j === i ? { ...x, data } : x)))} />
                    </div>
                  ))}
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => setCareerDrafts((ds) => [...ds, { kind: 'experience', data: {} }])} className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50">
                      <Plus className="w-3.5 h-3.5" /> Add Previous Experience
                    </button>
                    <button type="button" onClick={() => setCareerDrafts((ds) => [...ds, { kind: 'education', data: {} }])} className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50">
                      <Plus className="w-3.5 h-3.5" /> Add Education
                    </button>
                  </div>
                  {careerDrafts.length === 0 && <p className="text-[11px] text-slate-400">Add the employee's previous jobs and degrees — saved together with the employee.</p>}
                </div>
              )}

              {formTab === 'history' && editingId && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                      <History className="w-3.5 h-3.5 text-slate-400" /> Change History
                    </p>
                    <div className="flex items-center gap-1">
                      {HISTORY_FILTERS.map(([k, label]) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() => setHistoryFilter(k)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                            historyFilter === k ? 'bg-slate-800 text-white' : 'text-slate-500 hover:bg-slate-100'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {loadingFormHistory && historyTimeline.length === 0 ? (
                    <p className="text-xs text-slate-400">Loading…</p>
                  ) : formHistoryError ? (
                    <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700 flex items-center justify-between gap-2">
                      <span>{formHistoryError}</span>
                      <button type="button" onClick={() => fetchFormHistory(editingId)} className="font-semibold underline">Retry</button>
                    </div>
                  ) : (
                    (() => {
                      const visible = historyTimeline.filter((h) => historyFilter === 'all' || h.kind === historyFilter);
                      if (visible.length === 0) {
                        return (
                          <p className="text-xs text-slate-400">
                            Nothing recorded yet. Changes saved from now on will appear here; edits made before this
                            history existed were not captured.
                          </p>
                        );
                      }
                      return (
                        <ol className="space-y-2">
                          {visible.map((h) => (
                            <HistoryEntryCard key={h.key} entry={h} />
                          ))}
                        </ol>
                      );
                    })()
                  )}
                </div>
              )}

              {formTab === 'supervisor' && !editingId && (
                <div className="space-y-4">
                <div className="rounded-xl border border-slate-200 p-3.5 space-y-3" data-testid="new-employee-supervisor">
                  {activeSupervisors.length === 0 ? (
                    <p className="text-xs text-slate-500">There is no active employee in this company yet, so the first one is added without a Supervisor.</p>
                  ) : (
                    <>
                      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Direct Supervisor *</label>
                          <EmployeeSearchSelect
                            employees={activeSupervisors}
                            value={supervisorForm.supervisor_id}
                            onChange={(v) => setSupervisorForm((f) => ({ ...f, supervisor_id: v }))}
                          />
                        </div>
                        <DateField label="Effective Date" value={supervisorForm.effective_date} onChange={(v) => setSupervisorForm((f) => ({ ...f, effective_date: v }))} />
                      </div>
                      <p className="text-[11px] text-slate-500">Leave and other requests go to this person.</p>
                    </>
                  )}
                </div>
                <NewEmployeeTeam
                  token={token}
                  departmentId={form.department_id}
                  branchName={branches.find((b) => b.id === form.branch_id)?.branch_name || null}
                  canJoin={willBeActive && needsCheckIn}
                  value={newTeamId}
                  onChange={setNewTeamId}
                />
                </div>
              )}

              {formTab === 'checkin' && !editingId &&
                (needsCheckIn ? (
                  <NewEmployeeCheckIn
                    value={newCheckIn}
                    onChange={setNewCheckIn}
                    projects={projects}
                    branch={(() => {
                      const b: any = branches.find((x) => x.id === form.branch_id);
                      return b ? { branch_name: b.branch_name, project_name: projects.find((p) => p.id === Number(b.project_id))?.project_name || null } : null;
                    })()}
                  />
                ) : (
                  <p className="text-xs text-slate-500 rounded-xl border border-slate-200 p-3">Check-in places belong to a login — turn on “Also create a login account” in Employee Info first.</p>
                ))}

              {formTab === 'supervisor' && editingId && (
                <div className="space-y-4">
                  <EmployeeTeamCard token={token} employeeId={editingId} hasDirect={supervisors.some((s) => !!s.is_direct)} onSaved={() => { setWaitingRefresh((n) => n + 1); void fetchEmployees(); }} />
                  <EmployeeWaitingRequests token={token} employeeId={editingId} refresh={waitingRefresh} />
                  <div className="rounded-xl border border-slate-200 p-3.5 space-y-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                      <Users2 className="w-3.5 h-3.5 text-slate-400" /> {editingSupervisorRowId ? 'Edit Supervisor' : 'Add Supervisor'}
                    </p>
                    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Employee (Supervisor) *</label>
                        <EmployeeSearchSelect
                          employees={pickerEmployees}
                          value={supervisorForm.supervisor_id}
                          onChange={(v) => setSupervisorForm((f) => ({ ...f, supervisor_id: v }))}
                          excludeId={editingId ?? undefined}
                        />
                      </div>
                      <DateField label="Effective Date" value={supervisorForm.effective_date} onChange={(v) => setSupervisorForm((f) => ({ ...f, effective_date: v }))} />
                    </div>
                    <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={supervisorForm.is_direct}
                        onChange={(e) => setSupervisorForm((f) => ({ ...f, is_direct: e.target.checked }))}
                        className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600 cursor-pointer"
                      />
                      Direct Supervisor
                    </label>
                    {(() => {
                      const now = supervisors.find((s) => s.is_direct && String(s.supervisor_id) !== supervisorForm.supervisor_id && s.id !== editingSupervisorRowId);
                      if (!supervisorForm.is_direct)
                        return (
                          <p data-testid="supervisor-hint" className="text-[11px] font-semibold text-amber-700">
                            {now ? `Not ticked: leave and other requests keep going to ${now.supervisor_name}.` : 'Not ticked: leave and other requests do not go to this person.'}
                          </p>
                        );
                      return (
                        <p data-testid="supervisor-hint" className="text-[11px] text-slate-500">
                          New leave and other requests go to this person. If some still wait on the old supervisor, you choose who decides them when you save.
                          {now && supervisorForm.supervisor_id ? ` ${now.supervisor_name} stays in the list as an other supervisor — remove them there if they no longer supervise.` : ''}
                        </p>
                      );
                    })()}
                    {supervisorNote && (
                      <p role="status" className={`text-xs font-semibold ${supervisorNote.ok ? 'text-emerald-700' : 'text-amber-700'}`}>
                        {supervisorNote.text}
                      </p>
                    )}
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleSaveSupervisor}
                        disabled={savingSupervisor}
                        className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl shadow-sm transition-all disabled:opacity-50"
                      >
                        {savingSupervisor ? 'Saving…' : editingSupervisorRowId ? 'Save Changes' : 'Add'}
                      </button>
                      {editingSupervisorRowId && (
                        <button type="button" onClick={openAddSupervisor} className="px-3 py-2 text-xs font-semibold text-slate-500 hover:bg-slate-100 rounded-xl transition-colors">
                          Cancel Edit
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 overflow-hidden">
                    {loadingSupervisors ? (
                      <LoadingBlock />
                    ) : supervisors.length === 0 ? (
                      <p className="text-xs text-slate-400 text-center py-8">No supervisor assigned yet.</p>
                    ) : (
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200">
                            <th className="px-3 py-2 text-left font-semibold uppercase tracking-wider text-slate-500">Name</th>
                            <th className="px-3 py-2 text-left font-semibold uppercase tracking-wider text-slate-500">Employee Code</th>
                            <th className="px-3 py-2 text-left font-semibold uppercase tracking-wider text-slate-500">Direct</th>
                            <th className="px-3 py-2 text-left font-semibold uppercase tracking-wider text-slate-500">Effective Date</th>
                            <th className="px-3 py-2 text-right font-semibold uppercase tracking-wider text-slate-500">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {supervisors.map((s) => (
                            <tr key={s.id} className="hover:bg-slate-50/80 transition-colors">
                              <td className="px-3 py-2.5 font-semibold text-slate-900">{s.supervisor_name}</td>
                              <td className="px-3 py-2.5 text-slate-500 font-mono">{s.supervisor_employee_code || '—'}</td>
                              <td className="px-3 py-2.5">
                                {s.is_direct ? (
                                  <span className="inline-flex items-center gap-1 text-emerald-700"><Star className="w-3 h-3" /> Yes</span>
                                ) : 'No'}
                              </td>
                              <td className="px-3 py-2.5 text-slate-600">{s.effective_date ? String(s.effective_date).slice(0, 10) : '—'}</td>
                              <td className="px-3 py-2.5 text-right">
                                <div className="flex items-center justify-end gap-1">
                                  <button type="button" onClick={() => openEditSupervisor(s)} className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors" title="Edit">
                                    <Edit2 className="w-3.5 h-3.5" />
                                  </button>
                                  <button type="button" onClick={() => handleDeleteSupervisor(s.id)} className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors" title="Remove">
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-400">
                    The Supervisor is always picked from the Employee list above, and can be changed at any time.
                  </p>
                </div>
              )}

              {formTab === 'checkin' && editingId && (() => {
                const emp = employees.find((x) => x.id === editingId);
                return (
                  <EmployeeCheckInTab
                    token={token}
                    name={emp?.name || form.name}
                    userId={emp?.user_id ? Number(emp.user_id) : null}
                    summary={emp?.checkin}
                    canEdit={canEditCheckIn}
                    projects={projects}
                    onChanged={() => void fetchEmployees()}
                  />
                );
              })()}

              {formTab === 'payment' && editingId && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-slate-200 p-3.5 space-y-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                      <Landmark className="w-3.5 h-3.5 text-slate-400" /> {editingPaymentAccountRowId ? 'Edit Account' : 'Add Bank / MFS / Cash'}
                    </p>
                    <div className="flex items-center gap-4">
                      {(['bank', 'mfs', 'cash'] as const).map((t) => (
                        <label key={t} className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                          <input
                            type="radio"
                            checked={paymentAccountForm.account_type === t}
                            onChange={() => setPaymentAccountForm((f) => ({ ...f, account_type: t, provider: t === 'mfs' ? f.provider : '', bank_name: t === 'bank' ? f.bank_name : '', account_number: t === 'cash' ? '' : f.account_number }))}
                            className="w-3.5 h-3.5 text-blue-600 focus:ring-blue-600 cursor-pointer"
                          />
                          {t === 'bank' ? 'Bank' : t === 'mfs' ? 'MFS (bKash/Nagad/Rocket)' : 'Cash'}
                        </label>
                      ))}
                    </div>
                    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Label{paymentAccountForm.account_type === 'cash' ? '' : ' *'}</label>
                        <input
                          type="text"
                          value={paymentAccountForm.account_label}
                          onChange={(e) => setPaymentAccountForm((f) => ({ ...f, account_label: e.target.value }))}
                          placeholder={paymentAccountForm.account_type === 'mfs' ? 'e.g. bKash 1' : paymentAccountForm.account_type === 'cash' ? 'Cash (optional)' : 'e.g. Bank 1'}
                          className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Percentage of Net Salary *</label>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step="0.01"
                          value={paymentAccountForm.percentage}
                          onChange={(e) => setPaymentAccountForm((f) => ({ ...f, percentage: e.target.value }))}
                          placeholder="e.g. 70"
                          className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                        />
                      </div>
                    </div>
                    {paymentAccountForm.account_type === 'bank' ? (
                      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Bank Name</label>
                          <input
                            type="text"
                            value={paymentAccountForm.bank_name}
                            onChange={(e) => setPaymentAccountForm((f) => ({ ...f, bank_name: e.target.value }))}
                            placeholder="e.g. Dutch-Bangla Bank"
                            className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Branch</label>
                          <input
                            type="text"
                            value={paymentAccountForm.branch_name}
                            onChange={(e) => setPaymentAccountForm((f) => ({ ...f, branch_name: e.target.value }))}
                            placeholder="e.g. Gulshan Branch"
                            className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Routing Number</label>
                          <input
                            type="text"
                            inputMode="numeric"
                            value={paymentAccountForm.routing_number}
                            onChange={(e) => setPaymentAccountForm((f) => ({ ...f, routing_number: e.target.value }))}
                            placeholder="e.g. 090261725 (9 digits)"
                            data-testid="pay-routing_number"
                            className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Account Name</label>
                          <input
                            type="text"
                            value={paymentAccountForm.account_name}
                            onChange={(e) => setPaymentAccountForm((f) => ({ ...f, account_name: e.target.value }))}
                            placeholder="Name on the account"
                            data-testid="pay-account_name"
                            className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                          />
                        </div>
                      </div>
                    ) : paymentAccountForm.account_type === 'cash' ? (
                      <p className="text-[11px] text-emerald-700 bg-emerald-50 rounded-lg px-3 py-2">Paid in cash — no account number needed. The payment voucher gets a signature column for this part of the salary.</p>
                    ) : (
                      <div>
                        <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Provider</label>
                        <select
                          value={paymentAccountForm.provider}
                          onChange={(e) => setPaymentAccountForm((f) => ({ ...f, provider: e.target.value }))}
                          className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                        >
                          <option value="">Select provider…</option>
                          {MFS_PROVIDERS.map((p) => (
                            <option key={p} value={p}>{p}</option>
                          ))}
                        </select>
                      </div>
                    )}
                    {paymentAccountForm.account_type !== 'cash' && (
                    <div>
                      <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">
                        {paymentAccountForm.account_type === 'mfs' ? 'Mobile / Wallet Number *' : 'Account Number *'}
                      </label>
                      <input
                        type="text"
                        value={paymentAccountForm.account_number}
                        onChange={(e) => setPaymentAccountForm((f) => ({ ...f, account_number: e.target.value }))}
                        placeholder={paymentAccountForm.account_type === 'mfs' ? 'e.g. 01XXXXXXXXX' : 'e.g. 1234567890123'}
                        className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                      />
                    </div>
                    )}
                    {paymentAccountForm.account_type === 'mfs' && (
                      <div>
                          <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Account Name</label>
                          <input
                            type="text"
                            value={paymentAccountForm.account_name}
                            onChange={(e) => setPaymentAccountForm((f) => ({ ...f, account_name: e.target.value }))}
                            placeholder="Name the wallet is registered in"
                            data-testid="pay-account_name"
                            className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                          />
                        </div>
                    )}
                    {paymentAccountError && <p className="text-xs text-rose-600">{paymentAccountError}</p>}
                    <p className="text-[11px] text-slate-500">
                      Active accounts so far total <span className="font-semibold">{activePaymentAccountsTotal}%</span>
                      {paymentAccountForm.percentage && Number.isFinite(Number(paymentAccountForm.percentage))
                        ? ` — adding this one makes ${(Math.round((activePaymentAccountsTotal + Number(paymentAccountForm.percentage)) * 100) / 100)}%.`
                        : ' of Net Salary.'}
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleSavePaymentAccount}
                        disabled={savingPaymentAccount}
                        className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl shadow-sm transition-all disabled:opacity-50"
                      >
                        {savingPaymentAccount ? 'Saving…' : editingPaymentAccountRowId ? 'Save Changes' : 'Add Account'}
                      </button>
                      {editingPaymentAccountRowId && (
                        <button type="button" onClick={openAddPaymentAccount} className="px-3 py-2 text-xs font-semibold text-slate-500 hover:bg-slate-100 rounded-xl transition-colors">
                          Cancel Edit
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 overflow-hidden">
                    {loadingPaymentAccounts ? (
                      <LoadingBlock />
                    ) : paymentAccounts.length === 0 ? (
                      <p className="text-xs text-slate-400 text-center py-8">
                        No Bank/MFS/Cash account set up yet — Payroll will use the Run Payroll wizard's single Payment Method for this employee.
                      </p>
                    ) : (
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200">
                            <th className="px-3 py-2 text-left font-semibold uppercase tracking-wider text-slate-500">Account</th>
                            <th className="px-3 py-2 text-left font-semibold uppercase tracking-wider text-slate-500">Details</th>
                            <th className="px-3 py-2 text-right font-semibold uppercase tracking-wider text-slate-500">%</th>
                            <th className="px-3 py-2 text-left font-semibold uppercase tracking-wider text-slate-500">Status</th>
                            <th className="px-3 py-2 text-right font-semibold uppercase tracking-wider text-slate-500">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {paymentAccounts.map((a) => (
                            <tr key={a.id} className="hover:bg-slate-50/80 transition-colors">
                              <td className="px-3 py-2.5 font-semibold text-slate-900">
                                {a.account_label}
                                <span className="ml-1.5 inline-flex items-center text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-500">
                                  {a.account_type === 'mfs' ? (a.provider || 'MFS') : a.account_type === 'cash' ? 'Cash' : 'Bank'}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 text-slate-500">
                                {a.account_type === 'bank' ? [a.bank_name, a.branch_name].filter(Boolean).join(' — ') || '—' : a.account_type === 'cash' ? 'Cash in hand' : a.provider || '—'}
                                <span className="ml-1.5 font-mono text-slate-400">{a.account_number}</span>
                                {(a.routing_number || a.account_name) && (
                                  <div className="text-[11px] text-slate-400 mt-0.5">
                                    {[a.routing_number ? `Routing ${a.routing_number}` : '', a.account_name ? `Name: ${a.account_name}` : ''].filter(Boolean).join(' · ')}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2.5 text-right font-semibold text-slate-700">{a.percentage}%</td>
                              <td className="px-3 py-2.5">
                                <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${a.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
                                  {a.is_active ? 'Active' : 'Inactive'}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 text-right">
                                <div className="flex items-center justify-end gap-1">
                                  <button type="button" onClick={() => openEditPaymentAccount(a)} className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors" title="Edit">
                                    <Edit2 className="w-3.5 h-3.5" />
                                  </button>
                                  <button type="button" onClick={() => handleDeletePaymentAccount(a.id)} className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors" title="Remove">
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Net Salary is split across these active accounts by percentage each payroll run. Leave this empty to keep paying this
                    employee via Run Payroll's single Payment Method instead.
                  </p>
                </div>
              )}

              {triedAdd && missing.length > 0 && (
                <div role="alert" data-testid="new-employee-missing" className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs text-rose-800">
                  <span className="font-semibold">Still needed before adding:</span>{' '}
                  {missing.map((m, i) => (
                    <React.Fragment key={m.text}>
                      {i > 0 && ' · '}
                      <button type="button" onClick={() => setFormTab(m.tab)} className="underline font-medium">{m.text}</button>
                    </React.Fragment>
                  ))}
                </div>
              )}
              {formError && <p role="alert" className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs text-rose-800">{formError}</p>}
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={closeForm}
                  className="px-4 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors"
                >
                  {!editingId ? 'Cancel' : formTab === 'supervisor' || formTab === 'checkin' || formTab === 'payment' || formTab === 'history' ? 'Close' : 'Cancel'}
                </button>
                {(!editingId || (formTab !== 'supervisor' && formTab !== 'checkin' && formTab !== 'payment' && formTab !== 'history')) && (
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-xl shadow-sm transition-all disabled:opacity-50"
                  >
                    {saving ? 'Saving…' : editingId ? 'Save Changes' : 'Add Employee'}
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {/* --- Transfer (the one Transfer form) --- */}
      {transferringFor && (
        <TransferForm
          token={token}
          employeeId={transferringFor.id}
          source="employees"
          onClose={closeTransferForm}
          onSaved={(m) => {
            setTransferringFor(null);
            setMessage({ type: 'success', text: m });
            fetchAll();
            loadPendingTransfers();
          }}
        />
      )}

      {/* --- Create Login Modal (for an existing employee with no user_id) --- */}
      {creatingLoginFor && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full shadow-2xl">
            <div className="p-5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <KeyRound className="w-4.5 h-4.5 text-blue-600" /> Create Login
              </h3>
              <button onClick={closeCreateLoginForm} className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors">
                <X className="w-4.5 h-4.5" />
              </button>
            </div>
            <form onSubmit={handleCreateLogin} className="p-5 space-y-4">
              <p className="text-xs text-slate-500">
                Creates a User account for <span className="font-semibold text-slate-700">{creatingLoginFor.name}</span>.
              </p>
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Login ID</label>
                {creatingLoginFor.employee_id ? (
                  <>
                    <div className="px-3 py-2.5 bg-slate-100 border border-slate-200 rounded-xl text-slate-900 text-sm font-mono">{creatingLoginFor.employee_id}</div>
                    <p className="mt-1 text-[11px] text-slate-400">Their Employee ID{creatingLoginFor.email ? ` — ${creatingLoginFor.email} signs in too` : ''}.</p>
                  </>
                ) : (
                  <input
                    type="text"
                    value={loginForm.login_username}
                    onChange={(e) => setLoginForm((f) => ({ ...f, login_username: e.target.value }))}
                    placeholder={creatingLoginFor.email ? `No Employee ID — falls back to ${creatingLoginFor.email}` : 'No Employee ID — give them one first'}
                    className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                  />
                )}
              </div>
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Login Password *</label>
                <input
                  type="text"
                  value={loginForm.login_password}
                  onChange={(e) => setLoginForm((f) => ({ ...f, login_password: e.target.value }))}
                  placeholder={PASSWORD_HINT}
                  className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                />
              </div>

              {/* Project Access — same optional grant the New Employee form's
                  create_login checkbox offers; see the comment there. */}
              <div className="rounded-xl border border-slate-200 p-3 space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                  <FolderKanban className="w-3.5 h-3.5 text-slate-400" /> Project Access
                </p>
                {projects.length === 0 ? (
                  <p className="text-xs text-slate-400">No projects exist yet. Add one from the Projects tab first.</p>
                ) : (
                  <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                    {projects.map((p) => (
                      <label key={p.id} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer py-1">
                        <input
                          type="checkbox"
                          checked={loginForm.login_project_ids.includes(p.id)}
                          onChange={() => toggleLoginFormProject(p.id)}
                          className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600 cursor-pointer"
                        />
                        {p.project_name}
                      </label>
                    ))}
                  </div>
                )}
              </div>

              {/* Module Access — Superadmin-only, hidden for a plain Admin. */}
              {isSuperAdmin && (
                <div className="rounded-xl border border-slate-200 p-3 space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                    <LayoutGrid className="w-3.5 h-3.5 text-slate-400" /> Module Access
                  </p>
                  <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                    {ADMIN_MODULES.map((m) => (
                      <label key={m.key} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer py-1">
                        <input
                          type="checkbox"
                          checked={loginForm.login_module_keys.includes(m.key)}
                          onChange={() => toggleLoginFormModule(m.key)}
                          className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600 cursor-pointer"
                        />
                        {m.label}
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={closeCreateLoginForm}
                  className="px-4 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingLogin}
                  className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-xl shadow-sm transition-all disabled:opacity-50"
                >
                  {creatingLogin ? 'Creating…' : 'Create Login'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* --- Link Existing User modal (for an existing employee with no
          user_id, whose login account already exists separately) --- */}
      {linkingUserFor && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full shadow-2xl">
            <div className="p-5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Link2 className="w-4.5 h-4.5 text-blue-600" /> Link Existing User
              </h3>
              <button onClick={closeLinkUserForm} className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors">
                <X className="w-4.5 h-4.5" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-slate-500">
                Links <span className="font-semibold text-slate-700">{linkingUserFor.name}</span> to an already-existing
                login account, instead of creating a new one.
              </p>
              <div>
                <label className={fieldLabelClass}>Search users</label>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={linkUserSearch}
                    onChange={(e) => setLinkUserSearch(e.target.value)}
                    placeholder="Name, email or username"
                    className="block w-full pl-8 pr-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                  />
                </div>
              </div>
              <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200 divide-y divide-slate-100">
                {loadingUnlinkedUsers ? (
                  <div className="p-4 text-center"><Spinner /></div>
                ) : filteredUnlinkedUsers.length === 0 ? (
                  <p className="p-4 text-xs text-slate-400 text-center">
                    {unlinkedUsers.length === 0 ? 'No unlinked user accounts found.' : 'No match for that search.'}
                  </p>
                ) : (
                  filteredUnlinkedUsers.map((u) => (
                    <label
                      key={u.id}
                      className={`flex items-center gap-2 px-3 py-2 text-xs cursor-pointer transition-colors ${
                        selectedLinkUserId === u.id ? 'bg-blue-50' : 'hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="link-user"
                        checked={selectedLinkUserId === u.id}
                        onChange={() => setSelectedLinkUserId(u.id)}
                        className="w-3.5 h-3.5 text-blue-600 focus:ring-blue-600 cursor-pointer"
                      />
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-800 truncate">{u.name}</div>
                        <div className="text-[11px] text-slate-400 truncate">{u.email || u.username || '—'}</div>
                      </div>
                    </label>
                  ))
                )}
              </div>
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={closeLinkUserForm}
                  className="px-4 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleLinkUser}
                  disabled={linkingUser || !selectedLinkUserId}
                  className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-xl shadow-sm transition-all disabled:opacity-50"
                >
                  {linkingUser ? 'Linking…' : 'Link Account'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// Small shared input wrappers for the Employee Info / Status / Contact tabs
// above — same visual language (label style, bg-slate-50 rounded-xl input,
// blue-600 focus ring) as every other field already in this form.
const fieldInputClass = "block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none";
const fieldLabelClass = "block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1";

const TextField: React.FC<{ label: string; value: string; onChange: (v: string) => void; placeholder?: string; type?: string }> = ({
  label, value, onChange, placeholder, type = 'text'
}) => (
  <div>
    <label className={fieldLabelClass}>{label}</label>
    <input type={type} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className={fieldInputClass} />
  </div>
);

const DateField: React.FC<{ label: string; value: string; onChange: (v: string) => void }> = ({ label, value, onChange }) => (
  <div>
    <label className={fieldLabelClass}>{label}</label>
    <DateInput value={value} onChange={onChange} className={fieldInputClass} aria-label={label} />
  </div>
);

const SelectField: React.FC<{ label: string; value: string; onChange: (v: string) => void; options: string[] }> = ({
  label, value, onChange, options
}) => (
  <div>
    <label className={fieldLabelClass}>{label}</label>
    <select value={value} onChange={(e) => onChange(e.target.value)} className={fieldInputClass}>
      <option value="">Select</option>
      {/* A value saved before / imported that isn't in this list still shows. */}
      {value && !options.includes(value) && <option value={value}>{value}</option>}
      {options.map((o) => (
        <option key={o} value={o}>{o}</option>
      ))}
    </select>
  </div>
);

// Searchable Employee picker (used by the Supervisor tab's "Employee
// (Supervisor)" field) — types like a normal input but filters the Employee
// list live by Name OR Employee ID as you type, instead of scrolling a long
// plain <select>. Click a result (or click elsewhere / Escape) to close.
const EmployeeSearchSelect: React.FC<{
  employees: Employee[];
  value: string;
  onChange: (v: string) => void;
  excludeId?: number;
  placeholder?: string;
}> = ({ employees, value, onChange, excludeId, placeholder = 'Search by name or ID…' }) => {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // The list is drawn on the page (fixed, via a portal) — not inside the popup —
  // so a popup's own scroll/clip never cuts it off and rows never sit on top of
  // the fields below. It opens upward when there is no room underneath.
  const [pos, setPos] = useState<{ left: number; width: number; top?: number; bottom?: number; maxH: number } | null>(null);
  const place = useCallback(() => {
    const r = wrapRef.current?.getBoundingClientRect();
    if (!r) return;
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const up = below < 260 && above > below;
    const room = Math.max(160, up ? above : below);
    setPos(up
      ? { left: r.left, width: r.width, bottom: window.innerHeight - r.top + 4, maxH: room }
      : { left: r.left, width: r.width, top: r.bottom + 4, maxH: room });
  }, []);
  useEffect(() => {
    if (!open) return;
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open, place]);

  const selected = employees.find((emp) => String(emp.id) === value) || null;

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const n = e.target as Node;
      if (wrapRef.current && !wrapRef.current.contains(n) && !panelRef.current?.contains(n)) {
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const q = query.trim().toLowerCase();
  const filtered = employees
    .filter((emp) => emp.id !== excludeId)
    .filter((emp) => !q || [emp.name, emp.employee_id, (emp as any).designation, (emp as any).department].some((v) => String(v || '').toLowerCase().includes(q)));

  return (
    <div className="relative" ref={wrapRef}>
      <div
        onClick={() => setOpen((o) => !o)}
        className={`${fieldInputClass} cursor-pointer flex items-center justify-between gap-2`}
      >
        <span className={selected ? 'text-slate-900' : 'text-slate-400'}>
          {selected ? `${selected.name}${selected.employee_id ? ' (' + selected.employee_id + ')' : ''}` : 'Select Employee'}
        </span>
        <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
      </div>
      {open && pos && createPortal(
        <div
          ref={panelRef}
          style={{ position: 'fixed', left: pos.left, width: pos.width, top: pos.top, bottom: pos.bottom, zIndex: 100000 }}
          className="bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden flex flex-col"
        >
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setOpen(false);
                setQuery('');
              }
            }}
            placeholder={placeholder}
            className="block w-full px-3 py-2 text-sm border-b border-slate-100 focus:outline-none"
          />
          <div className="overflow-y-auto overscroll-contain" style={{ maxHeight: Math.min(pos.maxH - 48, 340) }}>
            {value && (
              <button
                type="button"
                onClick={() => { onChange(''); setQuery(''); setOpen(false); }}
                className="w-full text-left px-3 py-2 text-xs text-slate-400 hover:bg-slate-50 border-b border-slate-100"
              >
                Clear selection
              </button>
            )}
            {filtered.length === 0 ? (
              <p className="px-3 py-3 text-xs text-slate-400 text-center">No employee matches "{query}".</p>
            ) : (
              filtered.slice(0, 50).map((emp) => (
                <button
                  key={emp.id}
                  type="button"
                  onClick={() => { onChange(String(emp.id)); setQuery(''); setOpen(false); }}
                  className={`block w-full text-left px-3 py-2 hover:bg-blue-50 transition-colors border-b border-slate-50 last:border-0 ${
                    String(emp.id) === value ? 'bg-blue-50' : ''
                  }`}
                >
                  <span className={`block text-sm leading-snug ${String(emp.id) === value ? 'font-semibold text-blue-700' : 'font-medium text-slate-800'}`}>
                    {emp.name}
                    {emp.employee_id ? <span className="text-slate-400 font-normal"> ({emp.employee_id})</span> : null}
                  </span>
                  {[(emp as any).designation, (emp as any).department].some(Boolean) ? (
                    <span className="block text-[11px] leading-snug text-slate-500 truncate">{[(emp as any).designation, (emp as any).department].filter(Boolean).join(' · ')}</span>
                  ) : null}
                </button>
              ))
            )}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};