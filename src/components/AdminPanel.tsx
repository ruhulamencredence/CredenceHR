import { MprEditLog } from './MprEditLog';
import { useElementHeight } from '../lib/useElementHeight';
import { AttendanceEditPopup } from './AttendanceEditPopup';
import { activePeople } from '../lib/activePeople';
import { ColumnFilterMenu, ColumnToggleMenu } from './ColumnFilterMenu';
import React, { useState, useEffect, useRef, useMemo } from 'react';
import { markHomeShown } from '../lib/bootBatch';
import credenceLogo from '../assets/credence-logo.png';
import { AttendanceDateWise } from './AttendanceDateWise';
import { drawPdfLetterhead, finalizePdfPageNumbers, loadImageElement } from '../lib/pdfLetterhead';
import { savePdfCrossPlatform, saveWorkbookCrossPlatform } from '../lib/saveFile';
import { EmailReportButton, emailReport, useCanEmailReports } from '../lib/reportEmail';
import { Project, Branch, MprNumber, Entry, User, Budget, BudgetItem, BudgetSubmission, UserProjectPermission, EntryEditHistory, EntryPermanentDeleteLog, BulkUserRow, BulkUserResultItem, AdminModuleKey, ADMIN_MODULES, REPORTS_INSIGHTS_MODULES, PermissionLayerKey, PERMISSION_LAYERS, PERMISSION_LAYER_MODULES, EXPLICIT_ONLY_LAYERS, layersFor, LeaveManageLayerKey, LEAVE_MANAGE_LAYERS, AttendanceRecord, ClaimsNavRequest, AdminNavRequest, Department, LeaveApplication, PendingJobEdit } from '../types';
import { Building2, GitMerge, FileText, Users, Users2, BarChart3, Plus, Trash2, Edit2, Search, Filter, UserCheck, Calendar, CalendarClock, Download, Upload, FolderPlus, X, Eye, FileSpreadsheet, KeyRound, History, RotateCcw, Recycle, ListChecks, FileDown, MapPin, LayoutGrid, Navigation, LogIn, LogOut, Bell, Route, ShieldCheck, Wallet, Contact, Lock, Unlock, Mail, CheckCircle2, XCircle, Clock3, ShieldAlert, Copy, Eraser, LayoutTemplate, Loader2, Truck, ArrowLeft, Archive, ArchiveRestore, Link2, Smartphone } from 'lucide-react';
import { ApprovalBadge } from './ApprovalBadge';
import { AdminDashboard } from './AdminDashboard';
import { UserAccessDrawer, UserAccessChips, ROLE_BADGE, ROLE_LABEL } from './UserAccessDrawer';
import { UserAvatar } from './UserAvatar';
import { UserBulkBar } from './UserBulkBar';
import { AppAccessBanner } from './AppAccessBanner';
import { BudgetNoticePopup, type BudgetNoticeDraftInfo } from './BudgetNoticePopup';
import { MdStatusChip, MdTimelinePopup, mdStatusLabel } from './MprDispatchShared';
import { ProgressOverlay, useLongTask, xhrJson } from './ProgressOverlay';
import { AccessTemplate, applyTemplateToUser, canEditUserFeatures } from '../lib/accessTemplates';
import { apiUrl } from '../lib/api';
import { expandRows } from '../lib/compactRows';
import { Capacitor } from '@capacitor/core';
import { ModulePath } from './ModulePath';
import { ADMIN_TAB_PATH } from '../lib/modulePaths';
import { useAdminPhonePage } from '../lib/adminPhone';
import { PhoneSheet } from './PhoneSheet';
import { formatDate, todayDateOnlyString } from '../lib/formatDate';
import { useStableCallback } from '../lib/useStableCallback';
import { reverseGeocode } from '../lib/reverseGeocode';
import { useBackButtonClose } from '../lib/useBackButtonClose';
import { confirmDialog } from '../lib/confirmDialog';
import { PagerBar } from './PagerBar';
import { ADMIN_TAB_KEYS, adminUrlEnabled, adminTabToPath, adminPathToTab } from '../lib/adminUrl';
import { selfViewToPath } from '../lib/selfUrl';
import type { DashPage, DashPageLink } from './ManagementDashboard';
import { LoadingBlock } from './LoadingBlock';
import { retryImport } from '../lib/chunkReload';

import { STD_STYLES, STD_HEAD } from '../lib/pdfStandard';
import { passwordProblem, PASSWORD_HINT, PASSWORD_MIN } from '../lib/passwordPolicy';
import { MultiSelectFilter } from './MultiSelectFilter';
import { SearchSelect } from './Combobox';
import { ProjectEntrySharing, ENTRY_SCOPE_LABEL, type EntryScope } from './ProjectEntrySharing';
import { ProjectAccessPopup } from './ProjectAccessPopup';
import { ProjectMatchPopup, type UnknownProject } from './ProjectMatchPopup';
import { DepartmentTeamsEditor, type DepartmentTeamsEditorHandle } from './DepartmentTeamsEditor';
import { Combobox } from './Combobox';
import { personLabel } from '../lib/personLabel';
import { leaveCode, leaveTypeLabel } from '../lib/leaveCode';
import { DeptHeaderRow, GroupByBar, NO_DEPARTMENT, statsText, useDeptGrouping } from './DeptGroupRows';

// Each module's page is downloaded only when it is opened, not all at once
// with the Admin Panel: an account with many modules (a Superadmin) used to
// download every page — megabytes of code — before the first one showed,
// which made the phone app slow. lazyPanel = React.lazy + its own loader.
function lazyPanel<P extends object>(load: () => Promise<{ default: React.ComponentType<P> }>): React.FC<P> {
  const Lazy = React.lazy(retryImport(load));
  const Panel: React.FC<P> = (props) => (
    <React.Suspense fallback={<LoadingBlock />}>
      <Lazy {...(props as any)} />
    </React.Suspense>
  );
  return Panel;
}
const NoticeManager = lazyPanel(() => import('./NoticeManager').then((m) => ({ default: m.NoticeManager })));
const EmployeesPanel = lazyPanel(() => import('./EmployeesPanel').then((m) => ({ default: m.EmployeesPanel })));
const ClaimsPanel = lazyPanel(() => import('./ClaimsPanel').then((m) => ({ default: m.ClaimsPanel })));
const ConveyanceBillPanel = lazyPanel(() => import('./ConveyanceBillPanel').then((m) => ({ default: m.ConveyanceBillPanel })));
const BillClaimPolicyPanel = lazyPanel(() => import('./BillClaimPolicyPanel').then((m) => ({ default: m.BillClaimPolicyPanel })));
const TimesheetCorrectionsPanel = lazyPanel(() => import('./TimesheetCorrectionsPanel').then((m) => ({ default: m.TimesheetCorrectionsPanel })));
const DisbursementPanel = lazyPanel(() => import('./DisbursementPanel').then((m) => ({ default: m.BillDisbursementPage })));
const ApprovalManager = lazyPanel(() => import('./ApprovalManager').then((m) => ({ default: m.ApprovalManager })));
const ApprovalTemplateManager = lazyPanel(() => import('./ApprovalTemplateManager').then((m) => ({ default: m.ApprovalTemplateManager })));
const ManagementDashboard = lazyPanel(() => import('./ManagementDashboard').then((m) => ({ default: m.ManagementDashboard })));
const DepartmentAttendanceSummary = lazyPanel(() => import('./DepartmentAttendanceSummary').then((m) => ({ default: m.DepartmentAttendanceSummary })));
const AttendanceReportBuilder = lazyPanel(() => import('./AttendanceReportBuilder').then((m) => ({ default: m.AttendanceReportBuilder })));
const AttendanceEditLog = lazyPanel(() => import('./AttendanceEditLog').then((m) => ({ default: m.AttendanceEditLog })));
const EmployeeTrackingPanel = lazyPanel(() => import('./EmployeeTrackingPanel').then((m) => ({ default: m.EmployeeTrackingPanel })));
const OfficeAttendanceHub = lazyPanel(() => import('./SiteAttendanceAdmin').then((m) => ({ default: m.OfficeAttendanceHub })));
const SystemCompanies = lazyPanel(() => import('./SystemCompanies').then((m) => ({ default: m.SystemCompanies })));
const DeviceAccess = lazyPanel(() => import('./DeviceAccess').then((m) => ({ default: m.DeviceAccess })));
const ChatDataPanel = lazyPanel(() => import('./ChatDataPanel').then((m) => ({ default: m.ChatDataPanel })));
const ActiveUsers = lazyPanel(() => import('./ActiveUsers').then((m) => ({ default: m.ActiveUsers })));
const DeliveryDateConditionsPanel = lazyPanel(() => import('./DeliveryDateConditionsPanel').then((m) => ({ default: m.DeliveryDateConditionsPanel })));
const HolidayCalendarPanel = lazyPanel(() => import('./HolidayCalendarPanel').then((m) => ({ default: m.HolidayCalendarPanel })));
const AssetManagementAdmin = lazyPanel(() => import('./AssetManagementAdmin').then((m) => ({ default: m.AssetManagementAdmin })));
const VehicleManagementAdmin = lazyPanel(() => import('./VehicleManagementAdmin').then((m) => ({ default: m.VehicleManagementAdmin })));
const ExitOffboardingPanel = lazyPanel(() => import('./ExitOffboardingPanel').then((m) => ({ default: m.ExitOffboardingPanel })));
const PerformanceManagementPanel = lazyPanel(() => import('./PerformanceManagementPanel').then((m) => ({ default: m.PerformanceManagementPanel })));
const RecruitmentPanel = lazyPanel(() => import('./RecruitmentPanel').then((m) => ({ default: m.RecruitmentPanel })));
const GrievanceDisciplinaryPanel = lazyPanel(() => import('./GrievanceDisciplinaryPanel').then((m) => ({ default: m.GrievanceDisciplinaryPanel })));
const HRAnalyticsDashboard = lazyPanel(() => import('./HRAnalyticsDashboard').then((m) => ({ default: m.HRAnalyticsDashboard })));
const ReportsInsights = lazyPanel(() => import('./ReportsInsights').then((m) => ({ default: m.ReportsInsights })));
const DataImport = lazyPanel(() => import('./DataImport').then((m) => ({ default: m.DataImport })));
const DocumentVaultPanel = lazyPanel(() => import('./DocumentVaultPanel').then((m) => ({ default: m.DocumentVaultPanel })));
const HROperationsPanel = lazyPanel(() => import('./HROperationsPanel').then((m) => ({ default: m.HROperationsPanel })));
const TaskManagement = lazyPanel(() => import('./TaskManagement').then((m) => ({ default: m.TaskManagement })));
const TargetReports = lazyPanel(() => import('./TargetReports').then((m) => ({ default: m.TargetReports })));
const MailAdministration = lazyPanel(() => import('./mail/MailAdministration').then((m) => ({ default: m.MailAdministration })));
const DutyRoster = lazyPanel(() => import('./DutyRoster').then((m) => ({ default: m.DutyRoster })));
const DesignationsPanel = lazyPanel(() => import('./DesignationsPanel').then((m) => ({ default: m.DesignationsPanel })));
const BreakTimeAdmin = lazyPanel(() => import('./BreakTimeAdmin').then((m) => ({ default: m.BreakTimeAdmin })));
const MobileBillAdmin = lazyPanel(() => import('./MobileBillAdmin').then((m) => ({ default: m.MobileBillAdmin })));
const ModuleAccessPage = lazyPanel(() => import('./ModuleAccessPage').then((m) => ({ default: m.ModuleAccessPage })));
const FeedbackAdmin = lazyPanel(() => import('./feedback/FeedbackAdmin').then((m) => ({ default: m.FeedbackAdmin })));
const ChatReportsAdmin = lazyPanel(() => import('./chat/ChatReportsAdmin').then((m) => ({ default: m.ChatReportsAdmin })));
const ManageExtensionPanel = lazyPanel(() => import('./ManageExtensionPanel').then((m) => ({ default: m.ManageExtensionPanel })));
const AssistantInsightsAdmin = lazyPanel(() => import('./AssistantInsightsAdmin').then((m) => ({ default: m.AssistantInsightsAdmin })));
const DeveloperOptions = lazyPanel(() => import('./DeveloperOptions').then((m) => ({ default: m.DeveloperOptions })));
const BudgetSubmissionReport = lazyPanel(() => import('./BudgetSubmissionReport').then((m) => ({ default: m.BudgetSubmissionReport })));
const MprPoImport = lazyPanel(() => import('./MprPoImport').then((m) => ({ default: m.MprPoImport })));
const MprUndelivered = lazyPanel(() => import('./MprUndelivered').then((m) => ({ default: m.MprUndelivered })));
const MprDispatchMaterial = lazyPanel(() => import('./MprDispatchMaterial').then((m) => ({ default: m.MprDispatchMaterial })));
const AccessTemplatesModal = lazyPanel(() => import('./AccessTemplatesModal').then((m) => ({ default: m.AccessTemplatesModal })));
const AccountMergePopup = lazyPanel(() => import('./AccountMergePopup').then((m) => ({ default: m.AccountMergePopup })));
const AppUpdatesPopup = lazyPanel(() => import('./AppUpdatesPopup').then((m) => ({ default: m.AppUpdatesPopup })));
const PasswordRequestsPopup = lazyPanel(() => import('./PasswordRequestsPopup').then((m) => ({ default: m.PasswordRequestsPopup })));
const ProfilePhotoRequestsPopup = lazyPanel(() => import('./ProfilePhotoRequestsPopup').then((m) => ({ default: m.ProfilePhotoRequestsPopup })));
const JobEditDetailsPopup = lazyPanel(() => import('./JobEditDetailsPopup').then((m) => ({ default: m.JobEditDetailsPopup })));
const UserEmployeeModal = lazyPanel(() => import('./UserEmployeeModal').then((m) => ({ default: m.UserEmployeeModal })));
const LocationMapPicker = lazyPanel(() => import('./LocationMapPicker'));

interface AdminPanelProps {
  token: string;
  // The logged-in Admin/Superadmin viewing this panel — used to decide which tabs
  // are visible (a Superadmin always sees every tab; a plain Admin only sees the
  // ones granted via user.module_permissions) and whether Superadmin-only controls
  // (role promotion, Module Access) render in the Users tab.
  user: User;
  // Navbar's web-only "Claims" header menu — jumps this panel's activeTab to
  // 'claims' (Check In/Out) or 'bill_claim' (Bill Claim). Ignored
  // if this Admin hasn't been granted that module.
  claimsNavRequest?: ClaimsNavRequest | null;
  // Navbar's web-only "Budget" header menu — jumps this panel's activeTab to
  // one of 'reports' / 'mprs' / 'imports' / 'editlog' / 'recycle'. Ignored if
  // this Admin hasn't been granted that module.
  adminNavRequest?: AdminNavRequest | null;
  // Reports this panel's own activeTab back up to App.tsx on every change —
  // whether it moved because of adminNavRequest above, the "View Reports"
  // shortcut inside the Dashboard tab, or its own localStorage-restored
  // default on mount — so GlobalSidebar can highlight whichever item
  // actually matches what's on screen right now, not just the last thing it
  // was asked to navigate to.
  onActiveTabChange?: (tab: string) => void;
}

// Qty as Job Entry Details shows it: this entry's own Qty / the item's imported Qty.
const reportQty = (ent: Entry): string =>
  ent.requisitioned_qty !== null && ent.requisitioned_qty !== undefined
    ? `${ent.requisitioned_qty}${ent.req_qty ? ` / ${ent.req_qty}` : ''}`
    : String(ent.req_qty || '');

// MPR Entries Report column filters — one box under each header, like Job Entry
// Details. Text boxes match anywhere in the cell (case-insensitive); Delivery Date
// is a From/To range.
type ReportColumnFilterKey =
  | 'job_no' | 'job_name' | 'project_name' | 'mpr_no' | 'item_name' | 'specification' | 'qty'
  | 'delivery_from' | 'delivery_to' | 'rate' | 'amount' | 'entry_date' | 'job_duration'
  | 'category' | 'logged_by' | 'budget' | 'sub1' | 'sub2' | 'sub3';
const EMPTY_REPORT_COLUMN_FILTERS: Record<ReportColumnFilterKey, string> = {
  job_no: '', job_name: '', project_name: '', mpr_no: '', item_name: '', specification: '', qty: '',
  delivery_from: '', delivery_to: '', rate: '', amount: '', entry_date: '', job_duration: '',
  category: '', logged_by: '', budget: '', sub1: '', sub2: '', sub3: ''
};
const reportColumnText = (ent: Entry, key: ReportColumnFilterKey): string => {
  switch (key) {
    case 'job_no': return ent.job_no;
    case 'job_name': return ent.job_name;
    case 'project_name': return ent.project_name;
    case 'mpr_no': return ent.mpr_no;
    case 'item_name': return ent.item_name;
    case 'specification': return ent.specification || '';
    case 'qty': return reportQty(ent);
    case 'rate': return ent.matched_rate != null ? String(ent.matched_rate) : '';
    case 'amount': return ent.matched_rate != null ? String(ent.computed_amount ?? '') : '';
    case 'entry_date': return `${ent.entry_date || ''} ${formatDate(ent.entry_date) || ''}`;
    case 'job_duration': return ent.job_duration || '';
    case 'category':
      return [ent.category_head, ent.category_sub1, ent.category_sub2, ent.category_sub3, ent.category_sector].filter(Boolean).join(' ');
    case 'logged_by': return ent.user_name || 'User';
    case 'budget': return ent.budget_name || '';
    case 'sub1': return ent.category_sub1 || '';
    case 'sub2': return ent.category_sub2 || '';
    case 'sub3': return ent.category_sub3 || '';
    default: return '';
  }
};

// --- Column menus (sort + tick-to-hide values, like Google Sheets) and optional columns ---
// Every column that has the menu. Values are the text shown in the cell.
type ReportMenuKey =
  | 'job_no' | 'job_name' | 'project_name' | 'mpr_no' | 'item_name' | 'specification' | 'qty'
  | 'delivery_date' | 'md_status' | 'rate' | 'amount' | 'entry_date' | 'job_duration' | 'category'
  | 'sub1' | 'sub2' | 'sub3' | 'logged_by' | 'budget';
// Columns the user can hide/show from the "Columns" button. Sub-1/2/3 start hidden
// (the Category column already shows the path); the rest start shown.
const REPORT_OPTIONAL_COLS: { key: ReportMenuKey; label: string }[] = [
  { key: 'job_duration', label: 'Duration' },
  { key: 'logged_by', label: 'Logged By' },
  { key: 'budget', label: 'Budget' },
  { key: 'sub1', label: 'Sub-1' },
  { key: 'sub2', label: 'Sub-2' },
  { key: 'sub3', label: 'Sub-3' }
];
const REPORT_HIDDEN_DEFAULT: string[] = ['sub1', 'sub2', 'sub3'];
const REPORT_HIDDEN_STORAGE_KEY = 'credence_report_hidden_cols';
// Relative widths of every column, in table order (shares of whatever is visible).
const REPORT_COL_WIDTHS: { key: string; w: number }[] = [
  { key: 'pick', w: 1.9 }, { key: 'sl', w: 2.34 }, { key: 'job_no', w: 6.33 }, { key: 'job_name', w: 6.33 }, { key: 'project_name', w: 7.43 },
  { key: 'mpr_no', w: 6.6 }, { key: 'item_name', w: 8.94 }, { key: 'specification', w: 6.33 }, { key: 'qty', w: 4.68 },
  { key: 'delivery_date', w: 7.7 }, { key: 'md_status', w: 6.2 }, { key: 'rate', w: 4.4 }, { key: 'amount', w: 5.5 }, { key: 'entry_date', w: 5.5 },
  { key: 'job_duration', w: 4.68 }, { key: 'category', w: 6.19 }, { key: 'sub1', w: 5.5 }, { key: 'sub2', w: 5.5 },
  { key: 'sub3', w: 5.5 }, { key: 'logged_by', w: 4.81 }, { key: 'budget', w: 5.36 }, { key: 'actions', w: 6.88 }
];
const money2 = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// The text a cell shows — what the menu lists and what unticking hides.
const reportCellValue = (ent: Entry, key: ReportMenuKey, subsShown: boolean): string => {
  switch (key) {
    case 'job_no': return ent.job_no || '';
    case 'job_name': return ent.job_name || '';
    case 'project_name': return ent.project_name || '';
    case 'mpr_no': return ent.mpr_no || '';
    case 'item_name': return ent.item_name || '';
    case 'specification': return ent.specification || '';
    case 'qty': return reportQty(ent);
    case 'delivery_date': return formatDate(ent.delivery_date);
    // Dispatch / receive status (Dispatch Material, MprDispatchRoutes.ts).
    case 'md_status': return mdStatusLabel(ent.md_status, ent.md_queued_at);
    case 'rate': return ent.matched_rate != null ? money2(Number(ent.matched_rate)) : '';
    case 'amount': return ent.matched_rate != null ? money2(Number(ent.computed_amount ?? 0)) : '';
    case 'entry_date': return formatDate(ent.entry_date);
    case 'job_duration': return ent.job_duration || '';
    case 'category': {
      const path = (subsShown ? [ent.category_head] : [ent.category_head, ent.category_sub1, ent.category_sub2, ent.category_sub3]).filter(Boolean).join(' › ');
      return [path, ent.category_sector].filter(Boolean).join(' · ');
    }
    case 'sub1': return ent.category_sub1 || '';
    case 'sub2': return ent.category_sub2 || '';
    case 'sub3': return ent.category_sub3 || '';
    case 'logged_by': return ent.user_name || 'User';
    case 'budget': return ent.budget_name || '';
  }
};
// What a column sorts by: numbers as numbers, dates by their ISO day, the rest as text. null = blank (always last).
const reportSortValue = (ent: Entry, key: ReportMenuKey, subsShown: boolean): string | number | null => {
  switch (key) {
    case 'qty': {
      const n = Number(ent.requisitioned_qty ?? parseFloat(String(ent.req_qty || '')));
      return Number.isFinite(n) ? n : null;
    }
    case 'rate': return ent.matched_rate != null ? Number(ent.matched_rate) : null;
    case 'amount': return ent.matched_rate != null ? Number(ent.computed_amount ?? 0) : null;
    case 'delivery_date': return String(ent.delivery_date || '').slice(0, 10) || null;
    case 'entry_date': return String(ent.entry_date || '').slice(0, 10) || null;
    default: return reportCellValue(ent, key, subsShown) || null;
  }
};
const compareReportEntries = (a: Entry, b: Entry, key: ReportMenuKey, dir: 'asc' | 'desc', subsShown: boolean): number => {
  const x = reportSortValue(a, key, subsShown);
  const y = reportSortValue(b, key, subsShown);
  if (x === null && y === null) return 0;
  if (x === null) return 1;
  if (y === null) return -1;
  const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' });
  return dir === 'asc' ? c : -c;
};
interface ReportFilterCtx {
  text: (readonly [ReportColumnFilterKey, string])[];
  from: string;
  to: string;
  jobNo: string;
  projectId: string;
  start: string;
  end: string;
  budgetId: string;
  excluded: (readonly [ReportMenuKey, Set<string>])[];
  subsShown: boolean;
}
// Whether an entry passes every filter — `except` leaves out one column's own tick-list,
// so that column's menu can still list (and re-tick) the values it has hidden.
const reportEntryPasses = (ent: Entry, c: ReportFilterCtx, except?: ReportMenuKey): boolean => {
  for (const [k, q] of c.text) if (!String(reportColumnText(ent, k) || '').toLowerCase().includes(q)) return false;
  const delivery = String(ent.delivery_date || '').slice(0, 10);
  if (c.from && (!delivery || delivery < c.from)) return false;
  if (c.to && (!delivery || delivery > c.to)) return false;
  if (c.jobNo && !String(ent.job_no || '').toLowerCase().includes(c.jobNo.toLowerCase())) return false;
  if (c.projectId && ent.project_id.toString() !== c.projectId) return false;
  if (c.start && !(ent.entry_date >= c.start)) return false;
  if (c.end && !(ent.entry_date <= c.end)) return false;
  if (c.budgetId && String(ent.budget_id ?? '') !== c.budgetId) return false;
  for (const [k, set] of c.excluded) if (k !== except && set.has(reportCellValue(ent, k, c.subsShown))) return false;
  return true;
};

// Purely presentational, read-only row — memoized so that typing in the report
// filter inputs above (Job No, dates, etc.) only re-renders rows whose underlying
// entry object actually changed, instead of rebuilding every row in a potentially
// long "All MPR Entries" table on every keystroke.
const ReportRow = React.memo(function ReportRow({
  ent,
  onOpenHistory,
  onOpenDelivery,
  onDelete,
  onEdit,
  onPermanentDelete,
  can,
  deletingEntryId,
  sl,
  hidden,
  picked,
  onPick
}: {
  ent: Entry;
  sl: number;
  // Purchase (Reports layer "Dispatch Material"): tick rows to send to Dispatch Material.
  picked?: boolean;
  onPick?: (entryId: number) => void;
  // Optional columns turned off with the "Columns" button.
  hidden: ReadonlySet<string>;
  onOpenHistory: (entryId: number) => void;
  // The row's dispatch / receive timeline.
  onOpenDelivery: (entryId: number) => void;
  onDelete: (entryId: number) => void;
  onEdit: (ent: Entry) => void;
  onPermanentDelete: (ent: Entry) => void;
  // Reports permission layers (Edit / Delete-Trash / Permanent Delete).
  can: { edit: boolean; trash: boolean; permanent: boolean };
  deletingEntryId: number | null;
}) {
  const dash = <span className="text-slate-300">—</span>;
  const subsShown = !hidden.has('sub1') || !hidden.has('sub2') || !hidden.has('sub3');
  // With Sub-1/2/3 columns on, the Category cell keeps just the Head so nothing shows twice.
  const categoryPath = (subsShown ? [ent.category_head] : [ent.category_head, ent.category_sub1, ent.category_sub2, ent.category_sub3]).filter(Boolean);
  return (
    <tr className={`${picked ? 'bg-sky-50' : 'odd:bg-white even:bg-slate-50/70'} hover:bg-blue-50/50 transition-colors`}>
      {onPick && (
        <td className="px-1 py-1.5 border border-slate-200 align-top text-center">
          {ent.md_queued_at || ent.md_status === 'received' ? (
            <span className="text-[9px] text-slate-400" title={ent.md_status === 'received' ? 'Received in full' : 'Already in Dispatch Material'}>✓</span>
          ) : (
            <input type="checkbox" checked={!!picked} onChange={() => onPick(ent.id)} aria-label={`Tick ${ent.mpr_no} ${ent.item_name}`} />
          )}
        </td>
      )}
      <td className="px-1.5 py-1.5 border border-slate-200 align-top text-right text-slate-500 tabular-nums">{sl}.</td>
      <td className="px-1.5 py-1.5 border border-slate-200 align-top font-semibold text-blue-600 truncate" title={ent.job_no}>{ent.job_no}</td>
      <td className="px-1.5 py-1.5 border border-slate-200 align-top font-medium text-slate-900" title={ent.job_name}><div className="line-clamp-2 break-words">{ent.job_name}</div></td>
      <td className="px-1.5 py-1.5 border border-slate-200 align-top text-slate-700" title={ent.project_name}><div className="line-clamp-2 break-words">{ent.project_name}</div></td>
      <td className="px-1.5 py-1.5 border border-slate-200 align-top text-slate-700 truncate" title={ent.mpr_no}>{ent.mpr_no}</td>
      <td className="px-1.5 py-1.5 border border-slate-200 align-top text-slate-800" title={ent.item_name}><div className="line-clamp-2 break-words">{ent.item_name}</div></td>
      <td className="px-1.5 py-1.5 border border-slate-200 align-top text-slate-600" title={ent.specification || ''}><div className="line-clamp-2 break-words">{ent.specification || dash}</div></td>
      <td className="px-1.5 py-1.5 border border-slate-200 align-top text-right text-slate-800 tabular-nums" title={reportQty(ent)}>
        {ent.requisitioned_qty !== null && ent.requisitioned_qty !== undefined ? (
          <>
            <div className="truncate">{ent.requisitioned_qty}</div>
            {ent.req_qty && <div className="truncate text-[10px] text-slate-400">of {ent.req_qty}</div>}
          </>
        ) : (
          ent.req_qty || dash
        )}
      </td>
      <td className="px-1.5 py-1.5 border border-slate-200 align-top whitespace-nowrap text-slate-700">{formatDate(ent.delivery_date)}</td>
      <td className="px-1.5 py-1.5 border border-slate-200 align-top">
        <button type="button" onClick={() => onOpenDelivery(ent.id)} className="text-left" title="Dispatch / receive history">
          <MdStatusChip status={ent.md_status} queued={ent.md_queued_at} />
          {ent.md_status && ent.md_status !== 'pending' && (
            <div className="text-[10px] text-slate-500 tabular-nums mt-0.5">
              Sent {Number(ent.md_dispatched_qty || 0)} · Got {Number(ent.md_received_qty || 0)}
            </div>
          )}
        </button>
        {/* Purchase orders from Reports -> P.O Import. */}
        {ent.po_numbers && (
          <div className="text-[10px] font-semibold text-indigo-700 mt-0.5 break-words" title="P.O No (from P.O Import)">
            P.O {ent.po_numbers}
          </div>
        )}
      </td>
      <td className="px-1.5 py-1.5 border border-slate-200 align-top text-right tabular-nums whitespace-nowrap">
        {ent.matched_rate != null ? (
          <span className="text-slate-900">{Number(ent.matched_rate).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
        ) : ent.rate_calculated_at ? (
          <span className="text-rose-500 text-[10px] font-medium" title="No rate match">No match</span>
        ) : (
          dash
        )}
      </td>
      <td className="px-1.5 py-1.5 border border-slate-200 align-top text-right tabular-nums">
        {ent.matched_rate != null ? (
          <span className="font-semibold text-slate-900">{Number(ent.computed_amount ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
        ) : (
          dash
        )}
      </td>
      <td className="px-1.5 py-1.5 border border-slate-200 align-top whitespace-nowrap text-slate-600">{formatDate(ent.entry_date)}</td>
      {!hidden.has('job_duration') && <td className="px-1.5 py-1.5 border border-slate-200 align-top text-center text-slate-600">{ent.job_duration || dash}</td>}
      <td className="px-1.5 py-1.5 border border-slate-200 align-top text-slate-600 truncate" title={[categoryPath.join(' › '), ent.category_sector ? `Sector: ${ent.category_sector}` : ''].filter(Boolean).join(' · ')}>
        {categoryPath.length ? (
          <span>{categoryPath.join(' › ')}</span>
        ) : ent.rate_calculated_at ? (
          <span className="text-amber-500 text-[10px] font-medium">No match</span>
        ) : (
          dash
        )}
        {ent.category_sector && <span className="text-slate-400"> · {ent.category_sector}</span>}
      </td>
      {(['sub1', 'sub2', 'sub3'] as const).map((k, i) =>
        hidden.has(k) ? null : (
          <td key={k} className="px-1.5 py-1.5 border border-slate-200 align-top text-slate-600" title={[ent.category_sub1, ent.category_sub2, ent.category_sub3][i] || ''}>
            <div className="line-clamp-2 break-words">{[ent.category_sub1, ent.category_sub2, ent.category_sub3][i] || dash}</div>
          </td>
        )
      )}
      {!hidden.has('logged_by') && <td className="px-1.5 py-1.5 border border-slate-200 align-top text-slate-500" title={ent.user_name || 'User'}><div className="line-clamp-2 break-words">{ent.user_name || 'User'}</div></td>}
      {!hidden.has('budget') && <td className="px-1.5 py-1.5 border border-slate-200 align-top text-blue-700 truncate" title={ent.budget_name || ''}>{ent.budget_name || dash}</td>}
      <td className="px-1.5 py-1.5 border border-slate-200 align-top">
        <div className="flex items-center justify-center">
          <button
            type="button"
            onClick={() => onOpenHistory(ent.id)}
            className="p-0.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-md transition-colors"
            title="View edit history"
            aria-label={`History of entry ${ent.id}`}
          >
            <History className="w-3.5 h-3.5" />
          </button>
          {can.edit && (
            <button
              type="button"
              onClick={() => onEdit(ent)}
              className="p-0.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-md transition-colors"
              title="Edit this entry"
              aria-label={`Edit entry ${ent.id}`}
            >
              <Edit2 className="w-3.5 h-3.5" />
            </button>
          )}
          {can.trash && (
            <button
              type="button"
              onClick={() => onDelete(ent.id)}
              disabled={deletingEntryId === ent.id}
              className="p-0.5 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-md transition-colors disabled:opacity-50"
              title="Delete this entry (moves to Job Recycle bin)"
              aria-label={`Delete entry ${ent.id}`}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          {can.permanent && (
            <button
              type="button"
              onClick={() => onPermanentDelete(ent)}
              disabled={deletingEntryId === ent.id}
              className="p-0.5 text-slate-400 hover:text-white hover:bg-rose-600 rounded-md transition-colors disabled:opacity-50"
              title="Delete permanently (can't be restored)"
              aria-label={`Permanently delete entry ${ent.id}`}
            >
              <XCircle className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </td>
    </tr>
  );
});

// User Management's "Last Login" column — was showing the bare lat/lng pair
// (e.g. "23.7519, 90.3741"), meaningless to read at a glance. Reverse-geocodes
// it into a short place name via the same free Nominatim helper My Claims
// already uses for Check In/Out points, with the raw coordinates kept as a
// title tooltip and the Google Maps link unchanged. Self-contained per row
// (not a bulk lookup keyed by the whole Users list) so it only ever looks up
// what's actually rendered, and re-lookups are free — reverseGeocode's own
// cache (keyed by rounded coordinate) already dedupes accounts sharing a
// login spot, like an office Wi-Fi gate.
// A login that is blocked, or whose employee has left (or is marked Inactive).
// No employee record (Project logins, Superadmin) counts as active.
const isInactiveUser = (u: User) => !!u.is_blocked || u.employee_active === false;
// User Management: Active / Inactive, on top of whichever chip below is chosen.
const USER_STATUS_FILTERS: { key: 'active' | 'inactive'; label: string; match: (u: User) => boolean; on: string }[] = [
  { key: 'active', label: 'Active', match: (u) => !isInactiveUser(u), on: 'bg-emerald-600 text-white border-emerald-600' },
  { key: 'inactive', label: 'Inactive', match: isInactiveUser, on: 'bg-rose-600 text-white border-rose-600' }
];
// User Management quick filter chips.
const USER_ACCESS_FILTERS: { key: string; label: string; match: (u: User) => boolean; deptRole?: boolean }[] = [
  { key: 'admins', label: 'Admins', match: (u) => u.role === 'admin' },
  { key: 'no_modules', label: 'No modules', match: (u) => u.role !== 'superadmin' && (u.module_permissions || []).length === 0 },
  { key: 'attendance', label: 'Attendance on', match: (u) => u.role !== 'superadmin' && !!u.can_use_attendance },
  { key: 'tracking', label: 'Tracking on', match: (u) => u.role !== 'superadmin' && !!u.can_use_tracking },
  { key: 'leave_summary', label: 'Leave Summary on', match: (u) => u.role !== 'superadmin' && !!u.can_view_leave_summary },
  { key: 'job_edit', label: 'Job Edit on', match: (u) => u.role !== 'superadmin' && !!u.can_job_edit },
  // Departments data: the server sends these only to an account that may read Departments.
  { key: 'dept_head', label: 'Department Head', deptRole: true, match: (u) => (u.dept_head_of || []).length > 0 },
  { key: 'dept_supervisor', label: 'Department Supervisor', deptRole: true, match: (u) => (u.dept_supervisor_of || []).length > 0 },
  { key: 'never_logged_in', label: 'Never logged in', match: (u) => u.last_login_at == null },
  // Mobile App (APK) off — turn it on for them from the bar above (AppAccessBanner).
  { key: 'app_off', label: 'Mobile App off', match: (u) => u.role !== 'superadmin' && u.app_on === false }
];

const LastLoginAddress: React.FC<{ lat: number; lng: number; asOf?: string }> = ({ lat, lng, asOf }) => {
  const [address, setAddress] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setAddress(null);
    reverseGeocode(lat, lng).then((addr) => {
      if (!cancelled) setAddress(addr);
    });
    return () => {
      cancelled = true;
    };
  }, [lat, lng]);

  return (
    <a
      href={`https://maps.google.com/?q=${lat},${lng}`}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-start gap-1 text-blue-700 hover:text-blue-900 hover:underline"
      title={`${lat.toFixed(4)}, ${lng.toFixed(4)}${asOf ? ` — as of ${formatDate(asOf)}` : ''}`}
    >
      <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5" />
      <span className="line-clamp-2">{address ?? `${lat.toFixed(4)}, ${lng.toFixed(4)}`}</span>
    </a>
  );
};

export const AdminPanel: React.FC<AdminPanelProps> = ({ token, user, claimsNavRequest, adminNavRequest, onActiveTabChange }) => {
  // Home is on screen: the batched opening reads may now reach the cards
  // (lib/bootBatch.ts) — not earlier, so they don't hold up its first paint.
  useEffect(() => markHomeShown(), []);
  const isSuperAdmin = user.role === 'superadmin';
  const canEmailReports = useCanEmailReports();
  // Which Admin Panel tabs THIS logged-in Admin/Superadmin may see. A Superadmin
  // always gets every tab; a plain Admin only gets the ones the Superadmin granted
  // (user.module_permissions, refreshed on every login/app-open by App.tsx).
  const visibleModules: AdminModuleKey[] = isSuperAdmin
    ? ADMIN_MODULES.map((m) => m.key)
    : (user.module_permissions || []);
  const canSee = (key: AdminModuleKey) => visibleModules.includes(key);
  // The Admin Dashboard tab is this account's own home screen whenever the
  // real role is admin/superadmin — no module grant needed for that case.
  // A plain 'user' role account only gets it once explicitly granted the
  // 'admin_dashboard' module (see GlobalSidebar's adminDashboardItem, and
  // canSee below).
  const isAdminRole = user.role === 'admin' || user.role === 'superadmin';
  const canSeeDashboard = isAdminRole || canSee('admin_dashboard');
  const canSeeReportsInsights = isSuperAdmin || REPORTS_INSIGHTS_MODULES.some((m) => visibleModules.includes(m));
  const canSeeDataImport = isSuperAdmin || visibleModules.includes('data_import');
  // Whether THIS logged-in Admin/Superadmin can see the "Last Login Location"
  // column. Always true for a Superadmin; a plain Admin needs the Superadmin to
  // have explicitly granted user.can_view_login_location.
  const canSeeLoginLocation = isSuperAdmin || !!user.can_view_login_location;
  // Whether THIS logged-in Admin/Superadmin can set another account's Module
  // Access (the "Modules" column below). Always true for a Superadmin; a plain
  // Admin needs the Superadmin to have explicitly granted
  // user.can_grant_module_access — and even then, only ever against a role='user'
  // target (enforced again per-row below, and server-side in
  // PUT /api/users/:id/module-permissions).
  const canGrantModuleAccess = isSuperAdmin || !!user.can_grant_module_access;

  // Whether this account may open that tab. 'bill_claim_policy' isn't its own
  // module_permissions entry — it rides along with 'bill_claim'.
  // 'permanent_delete_log' isn't either — Superadmin-only, never granted via
  // module_permissions (see GET /api/entries/permanent-delete-log).
  const isTabVisible = (tab: string) =>
    tab === 'dashboard' ? canSeeDashboard :
    tab === 'reports_insights' ? canSeeReportsInsights :
    tab === 'data_import' ? canSeeDataImport :
    tab === 'bill_claim_policy' ? isSuperAdmin || visibleModules.includes('bill_claim') :
    tab === 'permanent_delete_log' || tab === 'companies' || tab === 'devices' || tab === 'active_users' || tab === 'chat_data' ? isSuperAdmin :
    isSuperAdmin || visibleModules.includes(tab as AdminModuleKey);

  // Users / Monthly Leave Application: the sticky search bar's height, so
  // the table's column titles stick right under it (lib/useElementHeight.ts).
  const [usersBarRef, usersBarH] = useElementHeight();
  const [leaveBarRef, leaveBarH] = useElementHeight();
  const [activeTab, setActiveTab] = useState<'dashboard' | 'reports_insights' | 'data_import' | 'projects' | 'branches' | 'mprs' | 'imports' | 'reports' | 'users' | 'employees' | 'departments' | 'designations' | 'attendance' | 'timesheet_corrections' | 'attendance_reports' | 'leave_applications' | 'office_attendance' | 'tracking' | 'recycle' | 'editlog' | 'notices' | 'claims' | 'approvals' | 'bill_claim' | 'bill_claim_policy' | 'disbursement' | 'holidays' | 'asset_management' | 'vehicle_management' | 'permanent_delete_log' | 'companies' | 'devices' | 'active_users' | 'chat_data' | 'exit_offboarding' | 'performance_management' | 'recruitment' | 'grievance_disciplinary' | 'hr_analytics' | 'management_dashboard' | 'document_vault' | 'hr_operations' | 'task_management' | 'mobile_bill' | 'target_reports' | 'mail_admin' | 'duty_roster' | 'break_time' | 'user_feedback' | 'chat_reports' | 'assistant_insights' | 'developer_options' | 'manage_extension'>(
    () => {
      // Restores whichever tab this Admin was last looking at — see the
      // "pull down to reload" note in App.tsx: since a reload now has to be
      // able to land back on the same page, the active tab is mirrored to
      // localStorage (survives a reload) instead of living only in memory.
      try {
        // An address like /admin/departments wins over the remembered tab.
        const fromUrl = adminUrlEnabled() ? adminPathToTab(window.location.pathname) : null;
        if (fromUrl && ADMIN_TAB_KEYS.has(fromUrl) && isTabVisible(fromUrl)) return fromUrl as any;
        const saved = localStorage.getItem(`mpr_admin_tab_${user.id}`);
        if (saved && isTabVisible(saved)) return saved as any;
      } catch {
        // ignore — falls through to the normal default below
      }
      return canSeeDashboard ? 'dashboard' : ((visibleModules[0] as any) || 'reports');
    }
  );

  // Keeps the saved tab in sync as the Admin navigates, so the restore above
  // always reflects wherever they actually are.
  useEffect(() => {
    try {
      localStorage.setItem(`mpr_admin_tab_${user.id}`, activeTab);
    } catch {
      // localStorage can be unavailable in some embedded WebViews — safe to
      // ignore, it just means a reload won't be able to restore this tab.
    }
  }, [activeTab, user.id]);

  // Mirrors the tab in the browser address (/admin/<tab>) so a page can be
  // copied, bookmarked and stepped back to with the browser's Back button.
  // The first write replaces the entry (no extra Back step); later ones push.
  const urlSynced = useRef(false);
  const frozenUsersTab = useRef<React.ReactNode>(null);
  const frozenDrawer = useRef<React.ReactNode>(null);
  useEffect(() => {
    if (!adminUrlEnabled()) return;
    const target = adminTabToPath(activeTab);
    if (window.location.pathname === target) {
      urlSynced.current = true;
      return;
    }
    try {
      if (urlSynced.current) window.history.pushState(null, '', target + window.location.search);
      else window.history.replaceState(null, '', target + window.location.search);
    } catch {
      // history can be unavailable in some embedded WebViews — the tab still works, just no address.
    }
    urlSynced.current = true;
  }, [activeTab]);
  // Back / Forward: follow the address, but only to a tab this account may open.
  useEffect(() => {
    if (!adminUrlEnabled()) return;
    const onPop = () => {
      const tab = adminPathToTab(window.location.pathname);
      if (tab && ADMIN_TAB_KEYS.has(tab) && isTabVisible(tab)) setActiveTab(tab as any);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canSeeDashboard, canSeeReportsInsights, canSeeDataImport, isSuperAdmin, visibleModules]);
  // Leaving the Admin Panel (User Panel, Self Service…) clears its address.
  useEffect(
    () => () => {
      try {
        if (adminUrlEnabled() && adminPathToTab(window.location.pathname)) window.history.replaceState(null, '', '/');
      } catch {
        // ignore
      }
    },
    []
  );

  // On a phone: the module's name in the blended app header, the phone
  // layout on (lib/adminPhone.ts). The name is the last breadcrumb segment.
  const adminPhone = useAdminPhonePage(ADMIN_TAB_PATH[activeTab]?.slice(-1)[0] || 'Admin Panel');

  // Reports the live activeTab up to App.tsx (see onActiveTabChange above) so
  // GlobalSidebar can highlight whichever item actually matches this tab.
  useEffect(() => {
    onActiveTabChange?.(activeTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  // Navbar's web-only "Claims" header menu — jump straight to the matching tab.
  // Silently ignored if this Admin hasn't been granted that module.
  useEffect(() => {
    if (!claimsNavRequest) return;
    const wanted = claimsNavRequest.target === 'movementClaims' ? 'claims' : 'bill_claim';
    if (canSee(wanted as AdminModuleKey)) setActiveTab(wanted as any);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [claimsNavRequest]);

  // Navbar's web-only "Budget" header menu — same idea, for the five tabs it
  // groups (Reports / MPR Nos / Data Import / MPR Edit Log / Job Recycle).
  useEffect(() => {
    if (!adminNavRequest) return;
    if (adminNavRequest.target === 'dashboard') {
      if (canSeeDashboard) setActiveTab('dashboard');
      return;
    }
    if (adminNavRequest.target === 'data_import') {
      if (canSeeDataImport) setActiveTab('data_import');
      return;
    }
    if (adminNavRequest.target === 'reports_insights') {
      if (canSeeReportsInsights) setActiveTab('reports_insights');
      return;
    }
    // 'permanent_delete_log' isn't an AdminModuleKey/module_permissions
    // entry either — Superadmin-only, same reasoning as 'bill_claim_policy'
    // below.
    if (adminNavRequest.target === 'permanent_delete_log' || adminNavRequest.target === 'companies' || adminNavRequest.target === 'devices' || adminNavRequest.target === 'active_users' || adminNavRequest.target === 'chat_data') {
      if (isSuperAdmin) setActiveTab(adminNavRequest.target);
      return;
    }
    // 'bill_claim_policy' isn't its own module_permissions entry — it rides along
    // with 'bill_claim' (see the "Bill Claim Policy" item in GlobalSidebar).
    const visible = adminNavRequest.target === 'bill_claim_policy' ? canSee('bill_claim') : canSee(adminNavRequest.target as AdminModuleKey);
    if (visible) setActiveTab(adminNavRequest.target as any);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adminNavRequest]);

  // If an Admin's module grants change (or they land on a tab they no longer have),
  // fall back to the first tab they can actually see instead of showing a blank/
  // forbidden panel.
  useEffect(() => {
    const activeTabStillVisible =
      activeTab === 'dashboard' ? canSeeDashboard :
      activeTab === 'reports_insights' ? canSeeReportsInsights :
      activeTab === 'data_import' ? canSeeDataImport :
      activeTab === 'permanent_delete_log' || activeTab === 'companies' || activeTab === 'devices' || activeTab === 'active_users' || activeTab === 'chat_data' ? isSuperAdmin :
      activeTab === 'bill_claim_policy' ? canSee('bill_claim') : canSee(activeTab);
    if (!activeTabStillVisible && visibleModules.length > 0) {
      setActiveTab(visibleModules[0] as any);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleModules.join(',')]);

  // --- Superadmin: per-Admin Module Access modal ---
  const [managingModulesFor, setManagingModulesFor] = useState<User | null>(null);
  // Reset Password modal (Admin Panel -> Users) — an Admin/Superadmin sets a brand
  // new password for a user who's forgotten theirs; no old password needed, since
  // that's the whole point (see PUT /api/users/:id/reset-password).
  const [resettingPasswordFor, setResettingPasswordFor] = useState<User | null>(null);
  const [newPasswordInput, setNewPasswordInput] = useState('');
  const [resettingPassword, setResettingPassword] = useState(false);
  // Change Login ID modal (Admin Panel -> Users) — an Admin/Superadmin changes
  // the email address a user logs in with. Same idea as Reset Password above,
  // no old value needed (see PUT /api/users/:id/email).
  const [changingEmailFor, setChangingEmailFor] = useState<User | null>(null);
  const [newEmailInput, setNewEmailInput] = useState('');
  // The other Login ID: users.username (an employee's starts as their Employee ID).
  const [newUsernameInput, setNewUsernameInput] = useState('');
  const [changingEmail, setChangingEmail] = useState(false);
  const [loginIdError, setLoginIdError] = useState('');
  // Accounts the Module Access page opened with (ModuleAccessPage.tsx).
  const [moduleAccessIds, setModuleAccessIds] = useState<number[]>([]);

  // The Module Access page belongs to the Users page: leaving it closes it.
  useEffect(() => {
    if (activeTab !== 'users') {
      setManagingModulesFor(null);
      setManagingUserId(null);
    }
  }, [activeTab]);
  // Where Back on the Module Access page goes: the Users page, or Employees
  // when it was opened from an Employees row's key button.
  const [moduleAccessFrom, setModuleAccessFrom] = useState<'users' | 'employees'>('users');
  // Users -> "Employee" on a row: that account's Employee record (needs the Employees module).
  const [employeeOf, setEmployeeOf] = useState<{ id: number; name: string } | null>(null);
  const openManageModules = (u: User | User[], from: 'users' | 'employees' = 'users') => {
    const list = Array.isArray(u) ? u : [u];
    if (list.length === 0) return;
    setModuleAccessFrom(from);
    setModuleAccessIds(list.map((x) => x.id));
    setManagingModulesFor(list[0]);
    // Opens as a page: start at its top.
    window.scrollTo({ top: 0 });
  };

  // Employees -> a row's key button: go to Users and open that account's
  // page (Account / Access / Features / Activity), from where Module Access opens. Offered only to someone who can see Users
  // and grant module access (same gate as the button on the Users page).
  const [pendingModuleAccessUser, setPendingModuleAccessUser] = useState<number | null>(null);
  const canOpenModuleAccessFromEmployees = canSee('users') && canGrantModuleAccess;

  const [projects, setProjects] = useState<Project[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  // Departments list: search (name, Head, team, supervisor) and filters.
  const [deptQ, setDeptQ] = useState('');
  const [deptStatus, setDeptStatus] = useState<'all' | 'active' | 'inactive'>('all');
  const [deptSetup, setDeptSetup] = useState<'all' | 'no_head' | 'no_teams' | 'no_supervisor'>('all');
  const [editingDepartment, setEditingDepartment] = useState<Department | null>(null);
  // Teams of the Department being edited (DepartmentTeamsEditor), saved with it.
  const deptTeamsRef = useRef<DepartmentTeamsEditorHandle | null>(null);
  const [deptForm, setDeptForm] = useState<{ name: string; head_user_id: string; supervisor_user_id: string; include_supervisor_approval: boolean; is_active: boolean }>({
    name: '',
    head_user_id: '',
    supervisor_user_id: '',
    include_supervisor_approval: true,
    is_active: true
  });
  const [savingDepartment, setSavingDepartment] = useState(false);
  const [mprNumbers, setMprNumbers] = useState<MprNumber[]>([]);
  const [entries, setEntries] = useState<Entry[]>([]);
  // Who's who (id, name, role…) for the pickers and filters of every tab but Users.
  const [people, setPeople] = useState<User[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  // User Management table search + role filter — narrows the (often long)
  // users list by name/Login ID and/or role without touching the underlying
  // `users` state, so every other tab (Add User, Departments' Supervisor
  // dropdown, etc.) still sees the full list.
  const [userSearchText, setUserSearchText] = useState('');
  const [userRoleFilter, setUserRoleFilter] = useState<'all' | 'superadmin' | 'admin' | 'user'>('all');
  // Quick filter chips above the list (see USER_ACCESS_FILTERS).
  const [userAccessFilter, setUserAccessFilter] = useState<string>('all');
  const [userStatusFilter, setUserStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  // Department filter ('' = all, '__none__' = no department) — from each account's linked Employee record.
  const [userDeptFilter, setUserDeptFilter] = useState('');
  // Account open on the "Manage" page (UserAccessDrawer), by id so it
  // always shows the latest copy from `users`.
  const [managingUserId, setManagingUserId] = useState<number | null>(null);
  // Where Back on that page goes: Users, or Employees when an Employees row's key button opened it.
  const [manageFrom, setManageFrom] = useState<'users' | 'employees'>('users');
  const openManageUser = (id: number, from: 'users' | 'employees' = 'users') => {
    setManageFrom(from);
    setManagingUserId(id);
    // Opens as a page: start at its top.
    window.scrollTo({ top: 0 });
  };
  // An account deleted from its Manage page: back to the Users page.
  useEffect(() => {
    if (managingUserId != null && users.length > 0 && !users.some((x) => x.id === managingUserId)) setManagingUserId(null);
  }, [users, managingUserId]);
  // Ticked rows for the bulk bar (UserBulkBar), and the Access Templates list.
  const [selectedUserIds, setSelectedUserIds] = useState<Set<number>>(new Set());
  const [accessTemplates, setAccessTemplates] = useState<AccessTemplate[]>([]);
  const [showAccessTemplates, setShowAccessTemplates] = useState(false);
  // Users -> Password requests (Forgot password, layer "password_requests");
  // a "Password reset request" alert opens it too.
  const [showPasswordRequests, setShowPasswordRequests] = useState(false);
  // Users -> App updates (layer "app_updates"): whose phone has the newest Android app.
  const [showAppUpdates, setShowAppUpdates] = useState(false);
  // Users -> Merge accounts (layer "merge_accounts"): a hand-made login + the import's login for one person.
  const [showMergeAccounts, setShowMergeAccounts] = useState(false);
  // Users -> Photo approvals (Superadmin only): new profile photos waiting;
  // a "New Profile Photo to Approve" alert opens it too.
  const [showPhotoRequests, setShowPhotoRequests] = useState(false);
  const [photoRequestCount, setPhotoRequestCount] = useState(0);
  // The draft notice a Budget import just wrote, opened for editing (BudgetNoticePopup.tsx).
  const [budgetNotice, setBudgetNotice] = useState<BudgetNoticeDraftInfo | null>(null);
  useEffect(() => {
    const open = () => setShowPasswordRequests(true);
    window.addEventListener('credence:password-requests', open);
    return () => window.removeEventListener('credence:password-requests', open);
  }, []);
  useEffect(() => {
    const open = () => setShowPhotoRequests(true);
    window.addEventListener('credence:photo-requests', open);
    return () => window.removeEventListener('credence:photo-requests', open);
  }, []);
  // Decided in the popup opened from an alert (App.tsx): the count follows.
  useEffect(() => {
    const set = (e: Event) => setPhotoRequestCount(Number((e as CustomEvent).detail) || 0);
    window.addEventListener('credence:photo-requests-count', set);
    return () => window.removeEventListener('credence:photo-requests-count', set);
  }, []);
  useEffect(() => {
    if (pendingModuleAccessUser == null || activeTab !== 'users') return;
    const u = users.find((x) => x.id === pendingModuleAccessUser);
    if (!u) return;
    setPendingModuleAccessUser(null);
    // The account's own page first (Account / Access / Features / Activity);
    // its Module Access button goes on from there.
    openManageUser(u.id, 'employees');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingModuleAccessUser, activeTab, users]);
  // Department by Department (DeptGroupRows.tsx), like the Monthly Attendance Report.
  const userGrouping = useDeptGrouping('users');
  const filteredUsers = useMemo(() => {
    const q = userSearchText.trim().toLowerCase();
    const accessFilter = USER_ACCESS_FILTERS.find((f) => f.key === userAccessFilter);
    // Your own account, then the Superadmin, at the top — not on whichever
    // page the alphabetical order happens to put them.
    const pin = (u: (typeof users)[number]) => (u.id === user.id ? 0 : u.role === 'superadmin' ? 1 : 2);
    const dk = (u: (typeof users)[number]) => (u.department || '').trim();
    const byDept = (a: (typeof users)[number], b: (typeof users)[number]) =>
      userGrouping.grouped ? (dk(a) ? 0 : 1) - (dk(b) ? 0 : 1) || dk(a).localeCompare(dk(b)) : 0;
    return [...users].sort((a, b) => byDept(a, b) || pin(a) - pin(b)).filter((u) => {
      if (userRoleFilter !== 'all' && u.role !== userRoleFilter) return false;
      if (accessFilter && !accessFilter.match(u)) return false;
      if (userStatusFilter !== 'all' && isInactiveUser(u) !== (userStatusFilter === 'inactive')) return false;
      if (userDeptFilter) {
        const d = (u.department || '').trim();
        if (userDeptFilter === '__none__' ? d !== '' : d.toLowerCase() !== userDeptFilter.toLowerCase()) return false;
      }
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q) ||
        (u.username || '').toLowerCase().includes(q)
      );
    });
  }, [users, userSearchText, userRoleFilter, userAccessFilter, userStatusFilter, userDeptFilter, user.id, userGrouping.grouped]);
  // Each Department's totals over every filtered account (not only this page).
  const userDeptGroups = useMemo(() => {
    const m = new Map<string, { department: string; ids: number[]; superadmin: number; admin: number; user: number; never: number }>();
    for (const u of filteredUsers) {
      const k = (u.department || '').trim();
      const g = m.get(k) || { department: k, ids: [], superadmin: 0, admin: 0, user: 0, never: 0 };
      g.ids.push(u.id);
      if (u.role === 'superadmin') g.superadmin++;
      else if (u.role === 'admin') g.admin++;
      else g.user++;
      if (u.last_login_at == null) g.never++;
      m.set(k, g);
    }
    return m;
  }, [filteredUsers]);
  const userDeptStats = (k: string) => {
    const g = userDeptGroups.get(k);
    if (!g) return '';
    return statsText(`${g.ids.length.toLocaleString()} ${g.ids.length === 1 ? 'user' : 'users'}`, [
      ['Superadmin', g.superadmin],
      ['Admin', g.admin],
      ['User', g.user],
      ['Never logged in', g.never]
    ]);
  };
  const allUserDeptsFolded = userDeptGroups.size > 0 && [...userDeptGroups.keys()].every((k) => userGrouping.folded.has(k));
  // A Department header's checkbox: everyone in it (that this Admin may edit) at once.
  const deptSelectBox = (k: string) => {
    const ids = (userDeptGroups.get(k)?.ids || []).filter((id) => {
      const x = users.find((y) => y.id === id);
      return !!x && canEditUserFeatures(x, { isSuperAdmin, canGrantModuleAccess });
    });
    const all = ids.length > 0 && ids.every((id) => selectedUserIds.has(id));
    return (
      <input
        type="checkbox"
        aria-label={`Select everyone in ${k || NO_DEPARTMENT}`}
        title={`Select everyone in ${k || NO_DEPARTMENT}`}
        checked={all}
        disabled={ids.length === 0}
        onChange={() =>
          setSelectedUserIds((prev) => {
            const next = new Set(prev);
            ids.forEach((id) => (all ? next.delete(id) : next.add(id)));
            return next;
          })
        }
      />
    );
  };
  // Only one page of the (filtered) accounts is drawn at a time.
  const [userPage, setUserPage] = useState(1);
  const [userPageSize, setUserPageSize] = useState(50);
  useEffect(() => {
    setUserPage(1);
  }, [userSearchText, userRoleFilter, userAccessFilter, userStatusFilter, userDeptFilter, userGrouping.grouped]);
  const pagedUsers = useMemo(
    () => filteredUsers.slice((userPage - 1) * userPageSize, userPage * userPageSize),
    [filteredUsers, userPage, userPageSize]
  );
  const loadAccessTemplates = async () => {
    try {
      const res = await fetch(apiUrl('/api/access-templates'), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setAccessTemplates(await res.json());
    } catch {
      // Templates are optional — the list just stays empty.
    }
  };
  useEffect(() => {
    if (activeTab === 'users') loadAccessTemplates();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);
  // How many new profile photos wait for the Superadmin (badge on Photo approvals).
  useEffect(() => {
    if (activeTab !== 'users' || !isSuperAdmin) return;
    fetch(apiUrl('/api/profile/photo-requests'), { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => setPhotoRequestCount(Array.isArray(d) ? d.length : 0))
      .catch(() => {});
  }, [activeTab, isSuperAdmin, token]);
  const toggleUserSelected = (id: number) =>
    setSelectedUserIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const [budgets, setBudgets] = useState<Budget[]>([]);
  const [permissions, setPermissions] = useState<UserProjectPermission[]>([]);

  // Job Recycle bin — every soft-deleted entry (own delete by a User, or an Admin
  // deleting someone else's entry). Loaded on demand only when that tab is opened.
  const [recycledEntries, setRecycledEntries] = useState<Entry[]>([]);
  const [loadingRecycle, setLoadingRecycle] = useState(false);
  const [restoringEntryId, setRestoringEntryId] = useState<number | null>(null);
  const [erasingEntryId, setErasingEntryId] = useState<number | null>(null);
  const [deletingEntryId, setDeletingEntryId] = useState<number | null>(null);

  // Permanent Delete Log (Superadmin-only tab) — every entry ever erased from
  // the Job Recycle bin above, including ones a Superadmin erased themselves.
  // See GET /api/entries/permanent-delete-log.
  const [permanentDeleteLog, setPermanentDeleteLog] = useState<EntryPermanentDeleteLog[]>([]);
  const [loadingPermanentDeleteLog, setLoadingPermanentDeleteLog] = useState(false);

  const fetchPermanentDeleteLog = async () => {
    setLoadingPermanentDeleteLog(true);
    try {
      const res = await fetch(apiUrl('/api/entries/permanent-delete-log'), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setPermanentDeleteLog(await res.json());
    } catch (err) {
      console.error('Failed to load the Permanent Delete Log', err);
    } finally {
      setLoadingPermanentDeleteLog(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'permanent_delete_log') fetchPermanentDeleteLog();
  }, [activeTab]);

  // Entry edit history modal (Reports tab -> History icon per row)
  const [historyEntryId, setHistoryEntryId] = useState<number | null>(null);
  const [historyRecords, setHistoryRecords] = useState<EntryEditHistory[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const openEntryHistory = async (entryId: number) => {
    setHistoryEntryId(entryId);
    setHistoryRecords([]);
    setLoadingHistory(true);
    try {
      const res = await fetch(apiUrl(`/api/entries/${entryId}/history`), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setHistoryRecords(await res.json());
    } catch (err) {
      console.error('Failed to load entry history', err);
    } finally {
      setLoadingHistory(false);
    }
  };

  const closeEntryHistory = () => {
    setHistoryEntryId(null);
    setHistoryRecords([]);
  };

  // System-wide MPR Edit Log (separate Admin tab) — every entry edit across every
  // User, Job No and MPR No, so an Admin can see at a glance which day which MPR
  // rows were edited without opening each entry's own history one at a time.
  const [mprEditLog, setMprEditLog] = useState<EntryEditHistory[]>([]);
  const [loadingMprEditLog, setLoadingMprEditLog] = useState(false);
  const [editLogSearch, setEditLogSearch] = useState('');

  const fetchMprEditLog = async () => {
    setLoadingMprEditLog(true);
    try {
      const res = await fetch(apiUrl('/api/entries/edit-history'), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setMprEditLog(await res.json());
    } catch (err) {
      console.error('Failed to load MPR edit log', err);
    } finally {
      setLoadingMprEditLog(false);
    }
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  // Job Edit Approvals — Job Edit's Add MPR / Delete MPR requests queued for review
  // (see EntriesRoutes.ts's job_edit_requests), shown at the top of the same "Edit
  // Log" tab since it's the same "editlog" module access and the same subject
  // (Job Edit) as the log table below it.
  const [jobEditRequests, setJobEditRequests] = useState<PendingJobEdit[]>([]);
  const [loadingJobEditRequests, setLoadingJobEditRequests] = useState(false);
  // Which request id currently has an approve/reject call in flight, so its two
  // buttons (and only its two) disable instead of the whole list.
  const [actingJobEditId, setActingJobEditId] = useState<number | null>(null);
  const [jobEditActionError, setJobEditActionError] = useState('');

  const fetchJobEditRequests = async () => {
    setLoadingJobEditRequests(true);
    try {
      const res = await fetch(apiUrl('/api/job-edits'), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setJobEditRequests(await res.json());
    } catch (err) {
      console.error('Failed to load Job Edit requests', err);
    } finally {
      setLoadingJobEditRequests(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'editlog') fetchJobEditRequests();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  const pendingJobEditRequests = jobEditRequests.filter((r) => r.status === 'pending');
  // Approved/Rejected within roughly the same window the server itself keeps
  // returning them for (see GET /api/job-edits/mine's 2-day window) — just for
  // context under "Recently Reviewed", not meant to be a full audit trail (the MPR
  // Edit Log table below already covers approved Add MPRs permanently).
  const recentlyReviewedJobEditRequests = jobEditRequests.filter((r) => r.status !== 'pending');

  // Edit Log -> Job Edit Approvals -> Details (JobEditDetailsPopup.tsx).
  const [jobEditDetails, setJobEditDetails] = useState<PendingJobEdit | null>(null);
  const actOnJobEditRequest = async (id: number, action: 'approve' | 'reject') => {
    if (action === 'reject' && !(await confirmDialog('Reject this Job Edit request?'))) return;
    setActingJobEditId(id);
    setJobEditActionError('');
    try {
      const res = await fetch(apiUrl(`/api/job-edits/${id}/act`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to act on this request');
      // An approved Add MPR shows up in the MPR Edit Log table too — refresh both.
      await Promise.all([fetchJobEditRequests(), fetchMprEditLog()]);
      setJobEditDetails(null);
    } catch (err: any) {
      setJobEditActionError(err.message || 'Something went wrong');
    } finally {
      setActingJobEditId(null);
    }
  };

  // Job Edit Approvals: several pending requests ticked and approved /
  // rejected together. Each one goes through the same POST /:id/act as a
  // single request (same "editlog" gate, same checks); one that can't be
  // approved any more is reported and the rest still go through.
  const [selectedJobEditIds, setSelectedJobEditIds] = useState<Set<number>>(new Set());
  const [bulkJobEditBusy, setBulkJobEditBusy] = useState(false);
  const toggleJobEditSelected = (id: number) =>
    setSelectedJobEditIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const actOnSelectedJobEdits = async (action: 'approve' | 'reject') => {
    const ids = jobEditRequests.filter((r) => r.status === 'pending' && selectedJobEditIds.has(r.id)).map((r) => r.id);
    if (ids.length === 0) return;
    const ok = await confirmDialog(
      `${action === 'approve' ? 'Approve' : 'Reject'} ${ids.length} Job Edit request${ids.length === 1 ? '' : 's'}?`,
      action === 'reject' ? { tone: 'danger' } : undefined
    );
    if (!ok) return;
    setBulkJobEditBusy(true);
    setJobEditActionError('');
    const failed: string[] = [];
    for (const id of ids) {
      try {
        const res = await fetch(apiUrl(`/api/job-edits/${id}/act`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ action })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Failed');
      } catch (err: any) {
        const r = jobEditRequests.find((x) => x.id === id);
        failed.push(`${r ? describeJobEditRequest(r) : `#${id}`}: ${err.message || 'Failed'}`);
      }
    }
    setSelectedJobEditIds(new Set());
    await Promise.all([fetchJobEditRequests(), fetchMprEditLog()]);
    if (failed.length) setJobEditActionError(`${ids.length - failed.length} of ${ids.length} done. Not done — ${failed.join(' · ')}`);
    setBulkJobEditBusy(false);
  };

  // One line describing what a Job Edit request is actually proposing — used by
  // both the pending list and the recently-reviewed list below.
  const describeJobEditRequest = (r: PendingJobEdit) => {
    if (r.action === 'add_item') {
      const p = r.payload || {};
      return `Add MPR ${p.mpr_no || '—'} · ${p.item_name || '—'} · Qty ${p.requisitioned_qty ?? '—'} · Delivery ${formatDate(p.delivery_date || '') || '—'}`;
    }
    if (r.action === 'add_job') {
      const p = r.payload || {};
      const items = Array.isArray(p.items) ? p.items : [];
      return `New Job "${p.job_name || '—'}" · ${p.project_name || '—'} · ${p.budget_name || '—'} · ${items.length} MPR row${items.length === 1 ? '' : 's'}`;
    }
    return `Delete MPR ${r.entry_mpr_no || '—'} · ${r.entry_item_name || '—'} · Qty ${r.entry_requisitioned_qty ?? '—'} · Delivery ${formatDate(r.entry_delivery_date || '') || '—'}`;
  };

  // The Edit Reason the requesting user gave — same payload.reason field across all
  // three actions (add_item, add_job, delete_entry) — used alongside
  // describeJobEditRequest above.
  const jobEditRequestReason = (r: PendingJobEdit): string => String((r.payload || {}).reason || '').trim();

  // Remote Attendance (separate Admin tab, Superadmin always sees it) — every
  // Check In / Check Out a User has recorded, system-wide, filterable by
  // Project/User/date. Loaded on demand only when that tab is opened.
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>([]);
  const [loadingAttendance, setLoadingAttendance] = useState(false);
  const [attendanceProjectFilter, setAttendanceProjectFilter] = useState('');
  const [attendanceUserFilter, setAttendanceUserFilter] = useState('');
  const [attendanceFromFilter, setAttendanceFromFilter] = useState('');
  const [attendanceToFilter, setAttendanceToFilter] = useState('');
  // One page of the server's list at a time — every record is reachable, not only the newest 1,000.
  const [attendancePage, setAttendancePage] = useState(1);
  const [attendancePageSize, setAttendancePageSize] = useState(50);
  const [attendanceTotal, setAttendanceTotal] = useState(0);
  const attendanceReq = useRef(0);
  // Remote Attendance shows one of two views: the Check In / Out log, or the
  // In / Out given outside a Project waiting for approval. It opens on the
  // second while anything waits there (so the Dashboard tile lands on it).
  const [remoteView, setRemoteView] = useState<'log' | 'offsite'>('log');
  const [offsitePending, setOffsitePending] = useState<number | null>(null);
  const loadOffsiteCount = async (pick: boolean) => {
    try {
      const r = await fetch(apiUrl('/api/timesheet-corrections?kind=offsite&status=pending'), { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) return;
      const n = ((await r.json()).rows || []).length;
      setOffsitePending(n);
      if (pick) setRemoteView(n > 0 ? 'offsite' : 'log');
    } catch {
      // the count just isn't shown
    }
  };
  useEffect(() => {
    if (activeTab === 'attendance' && canSee('attendance')) void loadOffsiteCount(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  const fetchAttendance = async () => {
    const req = ++attendanceReq.current;
    setLoadingAttendance(true);
    try {
      const params = new URLSearchParams({ page: String(attendancePage), limit: String(attendancePageSize) });
      if (attendanceProjectFilter) params.set('project_id', attendanceProjectFilter);
      if (attendanceUserFilter) params.set('user_id', attendanceUserFilter);
      if (attendanceFromFilter) params.set('from', attendanceFromFilter);
      if (attendanceToFilter) params.set('to', attendanceToFilter);
      const res = await fetch(apiUrl(`/api/attendance?${params.toString()}`), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) {
        const data = await res.json();
        if (req !== attendanceReq.current) return; // a newer request is on its way
        setAttendanceRecords(Array.isArray(data) ? data : data.rows || []);
        setAttendanceTotal(Array.isArray(data) ? data.length : Number(data.total) || 0);
      }
    } catch (err) {
      console.error('Failed to load attendance', err);
    } finally {
      if (req === attendanceReq.current) setLoadingAttendance(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'attendance') fetchAttendance();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, attendancePage, attendancePageSize]);

  // Applying a filter always starts again from page 1.
  const applyAttendanceFilters = () => {
    if (attendancePage !== 1) setAttendancePage(1);
    else fetchAttendance();
  };

  // Monthly Attendance Report (separate Admin tab from the raw 'attendance'
  // log above, its own 'attendance_reports' module — can be granted to an
  // Admin OR a plain User independently) — two sub-views: Month Wise (every
  // User's day-by-day Present/Absent grid for one month) and Date Wise
  // (Present vs Absent split for one specific day).
  const now = new Date();
  const [attendanceReportView, setAttendanceReportView] = useState<'month' | 'date' | 'dept' | 'custom' | 'editlog'>(() => {
    // The Assistant's "Attendance Report Builder খুলুন" opens straight on the
    // Custom Report tab (still shown only with the custom_report layer).
    try {
      // Read, not removed: the panel can mount twice while it opens; the
      // Assistant clears the key a few seconds later.
      const v = sessionStorage.getItem('credence_attendance_report_view');
      if (v === 'custom' || v === 'dept' || v === 'date') return v;
    } catch {
      /* no storage */
    }
    return 'month';
  });
  useEffect(() => {
    const onView = (e: Event) => {
      const v = (e as CustomEvent).detail;
      if (v === 'custom' || v === 'dept' || v === 'date' || v === 'month') setAttendanceReportView(v);
    };
    window.addEventListener('credence:attendance-report-view', onView);
    return () => window.removeEventListener('credence:attendance-report-view', onView);
  }, []);
  // Admin Panel -> Approvals has two engines side by side: the OLD single
  // global chain (ApprovalManager — its own "Queue"/"Manage Chain" views) and
  // the NEW per-Employee/per-Request-Type Templates (ApprovalTemplateManager).
  // This just switches which one is visible; both hit their own APIs.
  const [approvalsSection, setApprovalsSection] = useState<'queue' | 'templates'>('queue');
  // Month Wise / Date Wise filters: several Projects, Departments or Branches can be ticked at once.
  const [reportProjectFilter, setReportProjectFilter] = useState<string[]>([]);
  const [reportBranchFilter, setReportBranchFilter] = useState<string[]>([]);
  const [reportBranchType, setReportBranchType] = useState<'' | 'head_office' | 'project_site'>('');
  const [reportEmployeeFilter, setReportEmployeeFilter] = useState('');
  // The Employee picker's list — the report's own (GET
  // /api/attendance/report/people): everyone the report counts, a Superadmin
  // linked to an Employee record included, within this account's Department
  // scope. Not the Users list, which hides Superadmins from HR.
  const [reportPeople, setReportPeople] = useState<User[]>([]);
  // Until that list has loaded (or if it can't — an older server without the
  // route), fall back to the shared people list as before, so the picker is
  // never left empty.
  const reportPickerPeople: User[] = reportPeople.length
    ? reportPeople
    : people
        .filter((u) => u.role !== 'superadmin' || !!u.employee_code)
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name));
  const [reportDepartmentFilter, setReportDepartmentFilter] = useState<string[]>([]);
  const [reportDepartments, setReportDepartments] = useState<string[]>([]);
  // Active / Inactive employees (by their Employee record); '' = everyone.
  // Active by default (the server's default too); Inactive / All when picked.
  const [reportStatusFilter, setReportStatusFilter] = useState<'all' | 'active' | 'inactive'>('active');
  // Month Wise grid cell display — 'symbol' is the original compact P/A/H/W
  // per day (times only on hover); 'times' widens each day column and prints
  // the actual Check In/Out time stacked in the cell, for when the Admin
  // wants to read times off the grid directly instead of hovering every cell.
  const [monthlyCellDisplay, setMonthlyCellDisplay] = useState<'symbol' | 'times'>('symbol');

  // Admin Panel -> Monthly Leave Application (its own 'leave_applications'
  // module — separate from the 'attendance_reports' module above, and from
  // can_manage_leave / the old approver-based "Leave Approvals" page). A
  // read-only list of every submitted Leave Application, Department-scoped
  // server-side (GET /api/leave-applications/report) the same way the
  // Attendance Report is above.
  const [leaveApplicationsReport, setLeaveApplicationsReport] = useState<LeaveApplication[]>([]);
  const [leaveApplicationsReportLoading, setLeaveApplicationsReportLoading] = useState(false);
  const [leaveApplicationsReportError, setLeaveApplicationsReportError] = useState('');
  const [leaveApplicationsReportSearch, setLeaveApplicationsReportSearch] = useState('');
  const [leaveApplicationsReportDeptFilter, setLeaveApplicationsReportDeptFilter] = useState('');
  const [leaveApplicationsReportDepartments, setLeaveApplicationsReportDepartments] = useState<string[]>([]);
  // Paged by the server: one page of applications at a time, name search done there too.
  const [leaveReportPage, setLeaveReportPage] = useState(1);
  const [leaveReportPageSize, setLeaveReportPageSize] = useState(50);
  const [leaveReportTotal, setLeaveReportTotal] = useState(0);
  const [leaveReportQuery, setLeaveReportQuery] = useState('');
  const leaveReportReq = useRef(0);

  const [reportYear, setReportYear] = useState(now.getFullYear());
  const [reportMonth, setReportMonth] = useState(now.getMonth() + 1);
  const [loadingMonthlyReport, setLoadingMonthlyReport] = useState(false);
  const [monthlyReport, setMonthlyReport] = useState<any>(null);

  const [reportDate, setReportDate] = useState(todayDateOnlyString());
  const [loadingDailyReport, setLoadingDailyReport] = useState(false);
  const [dailyReport, setDailyReport] = useState<any>(null);
  // Month Wise grid: one page of employees at a time, fetched from the
  // server page by page (the whole month for ~1,500 staff was ~12 MB). The
  // PDF download fetches everyone when it is clicked.
  const [monthGridPage, setMonthGridPage] = useState(1);
  const [monthGridPageSize, setMonthGridPageSize] = useState(50);
  const [exportingMonthlyReport, setExportingMonthlyReport] = useState(false);
  const monthlyReportReq = useRef(0);
  // The filters both reports share, as query parameters.
  const reportFilterParams = (params: URLSearchParams) => {
    if (reportProjectFilter.length) params.set('project_ids', reportProjectFilter.join(','));
    if (reportBranchFilter.length) params.set('branch_ids', reportBranchFilter.join(','));
    if (reportBranchType) params.set('branch_type', reportBranchType);
    if (reportDepartmentFilter.length) params.set('departments', reportDepartmentFilter.join(','));
    return params;
  };
  const monthlyReportParams = () => {
    const params = new URLSearchParams();
    params.set('year', String(reportYear));
    params.set('month', String(reportMonth));
    reportFilterParams(params);
    if (reportEmployeeFilter) params.set('user_id', reportEmployeeFilter);
    if (reportStatusFilter) params.set('status', reportStatusFilter);
    return params;
  };
  const monthlyReportTotal = (r: any) => (r ? Number(r.total ?? r.users?.length ?? 0) : 0);

  const fetchMonthlyReport = async (page = 1, pageSize = monthGridPageSize) => {
    const reqId = ++monthlyReportReq.current;
    setLoadingMonthlyReport(true);
    try {
      const params = monthlyReportParams();
      params.set('limit', String(pageSize));
      params.set('page', String(page));
      const res = await fetch(apiUrl(`/api/attendance/report/monthly?${params.toString()}`), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok && reqId === monthlyReportReq.current) {
        const data = await res.json();
        setMonthlyReport(data);
        setMonthGridPage(Number(data.page) || page);
      }
    } catch (err) {
      console.error('Failed to load monthly attendance report', err);
    } finally {
      if (reqId === monthlyReportReq.current) setLoadingMonthlyReport(false);
    }
  };

  const fetchDailyReport = async () => {
    setLoadingDailyReport(true);
    try {
      const params = new URLSearchParams();
      params.set('date', reportDate);
      reportFilterParams(params);
      if (reportEmployeeFilter) params.set('user_id', reportEmployeeFilter);
      if (reportStatusFilter) params.set('status', reportStatusFilter);
      const res = await fetch(apiUrl(`/api/attendance/report/daily?${params.toString()}`), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setDailyReport(await res.json());
    } catch (err) {
      console.error('Failed to load daily attendance report', err);
    } finally {
      setLoadingDailyReport(false);
    }
  };

  // "Filtered By" box on both exports below — whichever of Project/Employee/
  // Department is currently active, resolved to its display name (not the
  // raw id/value the API call itself used).
  const activeReportFilters = (): [string, string][] => {
    const filters: [string, string][] = [];
    if (reportBranchType) filters.push(['Office / Project', reportBranchType === 'head_office' ? 'Head Office' : 'Project Side']);
    if (reportProjectFilter.length) {
      filters.push(['Project', reportProjectFilter.map((id) => projects.find((p) => String(p.id) === id)?.project_name || id).join(', ')]);
    }
    if (reportBranchFilter.length) {
      filters.push(['Branch', reportBranchFilter.map((id) => (branches as any[]).find((b) => String(b.id) === id)?.branch_name || id).join(', ')]);
    }
    if (reportEmployeeFilter) {
      const emp = reportPickerPeople.find((u) => String(u.id) === reportEmployeeFilter);
      filters.push(['Employee', emp?.name || reportEmployeeFilter]);
    }
    if (reportDepartmentFilter.length) filters.push(['Department', reportDepartmentFilter.join(', ')]);
    filters.push(['Status', reportStatusFilter === 'active' ? 'Active employees' : reportStatusFilter === 'inactive' ? 'Inactive employees' : 'All employees']);
    return filters;
  };

  // Export PDF — Month Wise. Landscape (up to 31 day columns plus Present/
  // Holiday/Absent totals needs the extra width A4 portrait doesn't have),
  // one row per Employee with the same compact P/H/W/- symbol the on-screen
  // grid uses in "Symbols" mode — the actual per-day Check In/Out times don't
  // fit legibly across that many columns on paper, so the PDF always uses
  // symbols regardless of which mode the on-screen toggle is set to.
  // Month Wise, Department by Department, for the PDF and Excel: a header line
  // per Department, its people (symbols per day + P/H/L/A), then its total.
  // Compact "8:58a" / "5:32p" — the Month Wise In/Out Times grid and its PDF.
  const shortClock = (v: string | null | undefined) => {
    if (!v) return null;
    const full = new Date(v).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });
    return full.replace(' AM', 'a').replace(' PM', 'p');
  };
  const monthlyGrouped = (rep: any) => {
    // A leave day shows its type (C / S / LWP…, C½ for a half day); a leave
    // application still waiting for approval shows C(P) instead of Absent.
    const symbol = (d: any) => (d.present ? 'P' : d.day_type ? (d.day_type === 'weekend' ? 'W' : 'H') : d.leave_type ? leaveCode(d.leave_type, false, d.leave_half) : d.leave_pending ? leaveCode(d.leave_pending, true, d.leave_half) : d.future || d.before_joining ? '' : '-');
    const out: ({ kind: 'head'; text: string } | { kind: 'row'; cells: string[] } | { kind: 'total'; cells: string[] })[] = [];
    const users: any[] = rep.users || [];
    const deptOf = (u: any) => u?.department || 'No department';
    for (let i = 0; i < users.length; i++) {
      const u = users[i];
      const dept = deptOf(u);
      if (i === 0 || deptOf(users[i - 1]) !== dept) {
        const n = users.filter((x) => deptOf(x) === dept).length;
        out.push({ kind: 'head', text: `${dept} — ${n} ${n === 1 ? 'person' : 'people'}` });
      }
      const name = [u.user_name, [u.employee_code, u.designation].filter(Boolean).join(' · ')].filter(Boolean).join('\n');
      out.push({ kind: 'row', cells: [name, ...u.days.map(symbol), String(u.present_days), String(u.holiday_days ?? 0), String(u.leave_days ?? 0), String(u.leave_pending_days ?? 0), String(u.delay_days ?? 0), String(u.absent_days)] });
      if (i === users.length - 1 || deptOf(users[i + 1]) !== dept) {
        const g = users.filter((x) => deptOf(x) === dept);
        const sum = (k: string) => String(g.reduce((n, x) => n + Number(x[k] || 0), 0));
        out.push({ kind: 'total', cells: [`${dept} total`, ...Array(rep.days_in_month).fill(''), sum('present_days'), sum('holiday_days'), sum('leave_days'), sum('leave_pending_days'), sum('delay_days'), sum('absent_days')] });
      }
    }
    return out;
  };

  const handleExportMonthlyReportPdf = async (mode: 'save' | 'email' = 'save') => {
    // PDF / Excel libraries are fetched when first used, not with the Admin Panel.
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import('../lib/jspdf'), import('jspdf-autotable')]);
    if (!monthlyReport || monthlyReportTotal(monthlyReport) === 0 || exportingMonthlyReport) return;
    setExportingMonthlyReport(true);
    try {
      // The grid holds one page; the PDF covers everyone, so fetch them all now.
      const fullRes = await fetch(apiUrl(`/api/attendance/report/monthly?${monthlyReportParams().toString()}`), { headers: { Authorization: `Bearer ${token}` } });
      if (!fullRes.ok) return;
      const monthlyReport = await fullRes.json();
      if (!monthlyReport.users?.length) return;
      const logoImg = await loadImageElement(credenceLogo);
      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

      const monthLabel = new Date(monthlyReport.year, monthlyReport.month - 1, 1).toLocaleString('en-US', { month: 'long' });
      const letterheadOptions = {
        reportTitle: `Monthly Attendance Report — ${monthLabel} ${monthlyReport.year}`,
        filters: activeReportFilters()
      };
      const contentStartY = drawPdfLetterhead(doc, logoImg, letterheadOptions);

      const dayHeaders = Array.from({ length: monthlyReport.days_in_month }, (_, i) => String(i + 1));
      // "In/Out Times" on screen -> the PDF shows the times too (In over Out),
      // coloured as on screen: the dot is where it came from (blue ZKT, green
      // GPS, orange Team sheet), a yellow / red cell a Delay / Extreme delay.
      const times = monthlyCellDisplay === 'times';
      const nDays = monthlyReport.days_in_month;
      const dayAt = new Map<string, any>();
      const grouped = monthlyGrouped(monthlyReport);
      if (times) {
        let ri = 0;
        const rowsOnly = grouped.filter((g) => g.kind === 'row');
        for (const u of monthlyReport.users) {
          const g: any = rowsOnly[ri++];
          u.days.forEach((d: any, di: number) => {
            if (d.present) {
              g.cells[di + 1] = `${shortClock(d.check_in_at) || ''}\n${shortClock(d.check_out_at) || '—'}`;
              dayAt.set(`${ri - 1}|${di + 1}`, d);
            }
          });
        }
      }
      const rowIndexOfBody: number[] = [];
      { let ri = 0; grouped.forEach((g) => rowIndexOfBody.push(g.kind === 'row' ? ri++ : -1)); }

      autoTable(doc, {
      theme: 'grid',
        startY: contentStartY,
        margin: { top: contentStartY, left: 6, right: 6 },
        head: [['Employee', ...dayHeaders, 'P', 'H', 'L', 'L(P)', 'D', 'A']],
        showHead: 'everyPage',
        // Department by Department: a header bar, the people, the total.
        body: grouped.map((g) =>
          g.kind === 'head'
            ? [{ content: g.text, colSpan: monthlyReport.days_in_month + 7, styles: { halign: 'left', fillColor: [255, 233, 214], textColor: [154, 52, 18], fontStyle: 'bold', fontSize: 6.5 } }]
            : g.kind === 'total'
              ? g.cells.map((c) => ({ content: c, styles: { fillColor: [241, 245, 249], fontStyle: 'bold' } }))
              : g.cells
        ),
        styles: { ...STD_STYLES, fontSize: 5.5, cellPadding: times ? 0.5 : 0.8, halign: 'center', overflow: 'visible' },
        // Every day column the same width (a pending "LWP(P)" no longer
        // widens its day), then P / H / L / L(P) / A.
        columnStyles: {
          0: { cellWidth: 30, halign: 'left', fontStyle: 'bold' },
          ...Object.fromEntries(dayHeaders.map((_, i) => [i + 1, { cellWidth: (doc.internal.pageSize.getWidth() - 12 - 30 - 43) / monthlyReport.days_in_month }])),
          [monthlyReport.days_in_month + 1]: { cellWidth: 7 },
          [monthlyReport.days_in_month + 2]: { cellWidth: 7 },
          [monthlyReport.days_in_month + 3]: { cellWidth: 7 },
          [monthlyReport.days_in_month + 4]: { cellWidth: 9 },
          [monthlyReport.days_in_month + 5]: { cellWidth: 6 },
          [monthlyReport.days_in_month + 6]: { cellWidth: 7 }
        },
        headStyles: { ...STD_HEAD, fontSize: 5.5 },
        // Same color convention as the on-screen grid: green Present, amber
        // Holiday, sky Weekend, slate Absent.
        didParseCell: (data: any) => {
          if (data.section === 'body' && data.column.index === nDays + 5) data.cell.styles.textColor = [180, 110, 0];
          if (times && data.section === 'body' && data.column.index > 0 && data.column.index <= nDays) {
            const d = dayAt.get(`${rowIndexOfBody[data.row.index]}|${data.column.index}`);
            if (d) {
              data.cell.styles.fontSize = 4.3;
              data.cell.styles.fontStyle = 'bold';
              data.cell.styles.textColor = d.late === 'extreme' ? [190, 18, 60] : d.late === 'delay' ? [180, 83, 9] : [51, 65, 85];
              if (d.late === 'extreme') data.cell.styles.fillColor = [255, 228, 230];
              else if (d.late === 'delay') data.cell.styles.fillColor = [254, 243, 199];
              return;
            }
          }
          if (data.section === 'body' && data.column.index > 0 && data.column.index <= monthlyReport.days_in_month) {
            const val = data.cell.raw;
            if (val === 'P') data.cell.styles.textColor = [5, 150, 105];
            else if (val === 'H') data.cell.styles.textColor = [217, 119, 6];
            else if (val === 'W') data.cell.styles.textColor = [2, 132, 199];
            else if (typeof val === 'string' && val.endsWith('(P)')) { data.cell.styles.textColor = [180, 83, 9]; data.cell.styles.fillColor = [254, 243, 199]; data.cell.styles.fontSize = 4.2; }
            else if (/^(C|S|LWP|[A-Z])½?$/.test(String(val)) && val !== 'A') data.cell.styles.textColor = [13, 148, 136];
            else if (val === '-') data.cell.styles.textColor = [148, 163, 184];
          }
        },
        // The source dot at the left edge of a time cell.
        didDrawCell: (data: any) => {
          if (!times || data.section !== 'body' || data.column.index < 1 || data.column.index > nDays) return;
          const d = dayAt.get(`${rowIndexOfBody[data.row.index]}|${data.column.index}`);
          if (!d) return;
          const c = d.source === 'office' ? [2, 132, 199] : d.source === 'site' ? [234, 88, 12] : [5, 150, 105];
          doc.setFillColor(c[0], c[1], c[2]);
          doc.circle(data.cell.x + 0.75, data.cell.y + 0.9, 0.42, 'F');
        },
        didDrawPage: () => {
          drawPdfLetterhead(doc, logoImg, letterheadOptions);
        }
      });

      let finalY = (doc as any).lastAutoTable.finalY;
      // Keep the totals and legend clear of the page footer.
      if (finalY + 20 > doc.internal.pageSize.getHeight() - 12) {
        doc.addPage();
        finalY = drawPdfLetterhead(doc, logoImg, letterheadOptions) - 4;
      }
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.setTextColor(15, 23, 42);
      doc.text(`Total Employees: ${monthlyReport.users.length}`, 6, finalY + 8);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text('P = Present   H = Holiday   W = Weekend   C = Casual   S = Sick   LWP = Leave without pay   ½ = Half day   (P) = Leave pending approval   - = Absent   D = Delay days', 6, finalY + 13);
      if (times) doc.text('Times: In over Out (— = no Out).   Dot: blue = ZKT, green = GPS, orange = Team sheet.   Yellow cell = Delay, red cell = Extreme delay.', 6, finalY + 17);

      finalizePdfPageNumbers(doc);
      const filename = `Monthly_Attendance_Report_${monthlyReport.year}_${String(monthlyReport.month).padStart(2, '0')}${times ? '_In_Out' : ''}.pdf`;
      if (mode === 'email') {
        await emailReport(doc, { fileName: filename, title: letterheadOptions.reportTitle });
        return;
      }
      await savePdfCrossPlatform(doc, filename);
    } catch (err) {
      console.error('Failed to export the monthly attendance report', err);
    } finally {
      setExportingMonthlyReport(false);
    }
  };

  // Excel — Month Wise, the same Department groups as the PDF.
  const handleExportMonthlyReportExcel = async () => {
    if (!monthlyReport || monthlyReportTotal(monthlyReport) === 0 || exportingMonthlyReport) return;
    setExportingMonthlyReport(true);
    try {
      const fullRes = await fetch(apiUrl(`/api/attendance/report/monthly?${monthlyReportParams().toString()}`), { headers: { Authorization: `Bearer ${token}` } });
      if (!fullRes.ok) return;
      const rep = await fullRes.json();
      if (!rep.users?.length) return;
      const XLSX = await import('xlsx');
      const monthLabel = new Date(rep.year, rep.month - 1, 1).toLocaleString('en-US', { month: 'long' });
      const head = ['Employee', ...Array.from({ length: rep.days_in_month }, (_, i) => String(i + 1)), 'Present', 'Holiday', 'Leave', 'Leave pending', 'Delay', 'Absent'];
      const aoa: any[][] = [[`Monthly Attendance Report — ${monthLabel} ${rep.year}`], ...activeReportFilters().map(([k, v]) => [k, v]), [], head];
      const merges: any[] = [];
      for (const g of monthlyGrouped(rep)) {
        if (g.kind === 'head') {
          merges.push({ s: { r: aoa.length, c: 0 }, e: { r: aoa.length, c: head.length - 1 } });
          aoa.push([g.text]);
        } else aoa.push(g.cells.map((c, i) => (i === 0 ? c.replace('\n', ' — ') : i > rep.days_in_month && c !== '' ? Number(c) : c)));
      }
      aoa.push([], [`Total employees: ${rep.users.length}`], ['P = Present   H = Holiday   W = Weekend   C = Casual   S = Sick   LWP = Leave without pay   ½ = Half day   (P) = Leave pending approval   - = Absent']);
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      ws['!merges'] = merges;
      ws['!cols'] = [{ wch: 42 }, ...Array(rep.days_in_month).fill({ wch: 5 }), { wch: 8 }, { wch: 8 }, { wch: 7 }, { wch: 13 }, { wch: 7 }, { wch: 7 }];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Month Wise');
      await saveWorkbookCrossPlatform(wb, `Monthly_Attendance_Report_${rep.year}_${String(rep.month).padStart(2, '0')}.xlsx`);
    } catch (err) {
      console.error('Failed to export the monthly attendance report to Excel', err);
    } finally {
      setExportingMonthlyReport(false);
    }
  };

  // Export PDF — Date Wise. Portrait, one row per Employee across all three
  // groups (Present / Absent / Holiday) with a colored Status column, same
  // convention as ConveyanceBillPanel/UserPanel's own PDF exports.
  const handleExportDailyReportPdf = async (mode: 'save' | 'email' = 'save') => {
    // PDF / Excel libraries are fetched when first used, not with the Admin Panel.
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import('../lib/jspdf'), import('jspdf-autotable')]);
    if (!dailyReport) return;
    const logoImg = await loadImageElement(credenceLogo);
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

    const letterheadOptions = {
      reportTitle: 'Monthly Attendance Report — Date Wise',
      filters: [['Date', formatDate(dailyReport.date) || dailyReport.date], ...activeReportFilters()] as [string, string][]
    };
    const contentStartY = drawPdfLetterhead(doc, logoImg, letterheadOptions);

    const timeOnly = (v: string | null | undefined) =>
      v ? new Date(v).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';

    const rows: any[] = [
      ...dailyReport.present.map((p: any) => [
        'Present',
        p.user_name,
        p.department || '—',
        p.project_name || '—',
        timeOnly(p.check_in_at),
        timeOnly(p.check_out_at),
        p.source === 'office' ? 'ZKT' : p.source === 'site' ? 'Team' : 'GPS'
      ]),
      ...dailyReport.absent.map((a: any) => ['Absent', a.user_name, a.department || '—', '—', '—', '—', '—']),
      ...dailyReport.on_holiday.map((h: any) => ['Holiday', h.user_name, h.department || '—', '—', '—', '—', '—'])
    ];

    autoTable(doc, {
      theme: 'grid',
      startY: contentStartY,
      margin: { top: contentStartY, left: 10, right: 10 },
      head: [['Status', 'Employee', 'Department', 'Project', 'Check In', 'Check Out', 'Source']],
      body: rows,
      styles: { ...STD_STYLES, fontSize: 7.5, cellPadding: 1.5, overflow: 'linebreak' },
      headStyles: { ...STD_HEAD, fontSize: 7.5 },
      didParseCell: (data: any) => {
        if (data.section === 'body' && data.column.index === 0) {
          const val = data.cell.raw;
          if (val === 'Present') data.cell.styles.textColor = [5, 150, 105];
          else if (val === 'Absent') data.cell.styles.textColor = [225, 29, 72];
          else if (val === 'Holiday') data.cell.styles.textColor = [217, 119, 6];
        }
      },
      didDrawPage: () => {
        drawPdfLetterhead(doc, logoImg, letterheadOptions);
      }
    });

    const finalY = (doc as any).lastAutoTable.finalY;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    doc.text(
      `Present: ${dailyReport.present.length}   Absent: ${dailyReport.absent.length}   Holiday: ${dailyReport.on_holiday.length}   Total: ${dailyReport.total_users}`,
      10,
      finalY + 8
    );

    finalizePdfPageNumbers(doc);
    const filename = `Daily_Attendance_Report_${dailyReport.date}.pdf`;
    if (mode === 'email') {
      await emailReport(doc, { fileName: filename, title: letterheadOptions.reportTitle });
      return;
    }
    await savePdfCrossPlatform(doc, filename);
  };

  const fetchReportDepartments = async () => {
    try {
      const res = await fetch(apiUrl('/api/attendance/report/departments'), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setReportDepartments(await res.json());
    } catch (err) {
      console.error('Failed to load department list', err);
    }
  };

  const fetchReportPeople = async () => {
    try {
      const res = await fetch(apiUrl('/api/attendance/report/people'), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setReportPeople(await res.json());
    } catch (err) {
      console.error('Failed to load the employee list', err);
    }
  };

  useEffect(() => {
    if (activeTab !== 'attendance_reports') return;
    if (attendanceReportView === 'month') fetchMonthlyReport();
    // Date Wise loads itself (AttendanceDateWise).
    if (reportDepartments.length === 0) fetchReportDepartments();
    if (reportPeople.length === 0) void fetchReportPeople();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, attendanceReportView]);

  // Monthly Leave Application report — fetched fresh whenever the Department
  // filter changes (the filter is applied server-side, same as Attendance
  // Report's ?department= above) and whenever this tab is opened.
  const fetchLeaveApplicationsReport = async () => {
    const req = ++leaveReportReq.current;
    setLeaveApplicationsReportLoading(true);
    setLeaveApplicationsReportError('');
    try {
      const qs =
        `?page=${leaveReportPage}&limit=${leaveReportPageSize}&q=${encodeURIComponent(leaveReportQuery)}` +
        (leaveApplicationsReportDeptFilter ? `&department=${encodeURIComponent(leaveApplicationsReportDeptFilter)}` : '');
      const res = await fetch(apiUrl(`/api/leave-applications/report${qs}`), {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load Leave Applications');
      if (req !== leaveReportReq.current) return; // a newer request is on its way
      const rows = Array.isArray(data) ? data : Array.isArray(data.rows) ? data.rows : [];
      setLeaveApplicationsReport(rows);
      setLeaveReportTotal(Array.isArray(data) ? rows.length : Number(data.total) || 0);
    } catch (err: any) {
      if (req === leaveReportReq.current) setLeaveApplicationsReportError(err.message || 'Failed to load Leave Applications');
    } finally {
      if (req === leaveReportReq.current) setLeaveApplicationsReportLoading(false);
    }
  };

  const leaveStatusPill = (st: string) =>
    st === 'approved' ? 'bg-emerald-50 text-emerald-700' : st === 'rejected' ? 'bg-rose-50 text-rose-700' : st === 'cancelled' || st === 'withdrawn' ? 'bg-slate-100 text-slate-600' : 'bg-amber-50 text-amber-700';

  const fetchLeaveApplicationsReportDepartments = async () => {
    try {
      const res = await fetch(apiUrl('/api/leave-applications/report/departments'), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setLeaveApplicationsReportDepartments(await res.json());
    } catch (err) {
      console.error('Failed to load department list', err);
    }
  };

  useEffect(() => {
    if (activeTab !== 'leave_applications') return;
    fetchLeaveApplicationsReport();
    if (leaveApplicationsReportDepartments.length === 0) fetchLeaveApplicationsReportDepartments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, leaveApplicationsReportDeptFilter, leaveReportPage, leaveReportPageSize, leaveReportQuery]);
  // The name search waits for a pause in typing, then goes back to page 1.
  useEffect(() => {
    if (leaveApplicationsReportSearch === leaveReportQuery) return;
    const t = setTimeout(() => {
      setLeaveReportQuery(leaveApplicationsReportSearch);
      setLeaveReportPage(1);
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaveApplicationsReportSearch]);

  // Groups the flat edit-log rows by calendar day (in the local timezone), newest day
  // first, so the tab reads as "which MPR rows were edited on which day" instead of one
  // long undifferentiated list — matching how the Admin actually wants to scan it.
  const mprEditLogByDay = () => {
    const q = editLogSearch.trim().toLowerCase();
    const filtered = q
      ? mprEditLog.filter(
          (h) =>
            (h.job_no || '').toLowerCase().includes(q) ||
            (h.mpr_no || '').toLowerCase().includes(q) ||
            (h.entry_owner_name || '').toLowerCase().includes(q) ||
            (h.editor_name || '').toLowerCase().includes(q)
        )
      : mprEditLog;
    const groups = new Map<string, EntryEditHistory[]>();
    for (const h of filtered) {
      const day = formatDate(h.edited_at) || 'Unknown date';
      if (!groups.has(day)) groups.set(day, []);
      groups.get(day)!.push(h);
    }
    return Array.from(groups.entries());
  };

  const FIELD_LABELS: Record<string, string> = {
    item_name: 'Item Name',
    delivery_date: 'Delivery Date',
    mpr_no: 'MPR No',
    job_name: 'Job Name',
    job_duration: 'Job Duration',
    requisitioned_qty: 'Requisitioned Qty',
    // A brand-new MPR row added into an already Final-Submitted Job via the "Job
    // Edit" feature (Admin Panel -> Users -> Job Edit permission) — distinct from an
    // edit to an existing row, since there's no "old value" to show, just what was
    // newly added (see new_value on this row for its Qty/Delivery Date).
    job_edit_add: 'MPR Added (Job Edit)',
    // A brand-new Job created via Job Edit's "Add New Job" (same permission, same
    // Admin approval flow as job_edit_add above) — new_value carries the new Job No
    // plus this row's Qty/Delivery Date, since there's no "old value" either.
    job_edit_new_job: 'New Job Added (Job Edit)'
  };

  // --- Export the (currently searched/filtered) MPR Edit Log to Excel (.xlsx) ---
  // Same flat row shape as the on-screen table, minus the day-grouping (a plain sheet
  // is easier to re-filter/pivot in Excel than the day-header rows would be).
  const handleExportEditLogExcel = async () => {
    const XLSX = await import('xlsx');
    const rows = mprEditLogByDay().flatMap(([day, records]) =>
      records.map((h) => ({
        Date: day,
        Time: new Date(h.edited_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        'Job No': h.job_no || '',
        'MPR No': h.mpr_no || '',
        'Item Name': h.item_name || '',
        'Job Owner': h.entry_owner_name || '',
        'Field Changed': FIELD_LABELS[h.field_name] || h.field_name,
        From: h.old_value || '',
        To: h.new_value || '',
        'Edited By': h.editor_name || ''
      }))
    );

    const worksheet = XLSX.utils.json_to_sheet(rows);
    worksheet['!cols'] = new Array(10).fill({ wch: 16 });
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'MPR Edit Log');
    void saveWorkbookCrossPlatform(workbook, `MPR_Edit_Log_${todayDateOnlyString()}.xlsx`);
  };

  // Manage-Projects modal (Admin sets which Projects a User can access)
  const [managingUser, setManagingUser] = useState<User | null>(null);
  const [selectedProjectIds, setSelectedProjectIds] = useState<Set<number>>(new Set());
  // Search box inside the "Project Access" modal — filters the checklist so an Admin
  // doesn't have to scroll through every Project to find the one they want.
  const [managePermSearch, setManagePermSearch] = useState('');
  const [savingPermissions, setSavingPermissions] = useState(false);

  // Form states for adding/editing
  const [newProjectName, setNewProjectName] = useState('');
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  // Entry sharing of the Project being added / edited (ProjectEntrySharing.tsx).
  const [projectEntryScope, setProjectEntryScope] = useState<EntryScope>('team');
  // Budget import: project names to match first (ProjectMatchPopup.tsx).
  const [projectMatch, setProjectMatch] = useState<{ budgetId: number; body: any; unknown: UnknownProject[] } | null>(null);
  const [projectMatchBusy, setProjectMatchBusy] = useState(false);
  const [projectSharingReload, setProjectSharingReload] = useState(0);
  const [projectListSearch, setProjectListSearch] = useState('');
  const [showAllProjects, setShowAllProjects] = useState(false);
  // Projects -> Edit: the Branch this Project belongs to and its type
  // (Head Office / Project Side). Only sent when changed (docs/branch-project-rules.md).
  const [projectBranchType, setProjectBranchType] = useState<'head_office' | 'project_site'>('project_site');
  const [projectBranchLink, setProjectBranchLink] = useState<string>('none');
  const [projectBranchFilter, setProjectBranchFilter] = useState<'all' | 'head_office' | 'project_site' | 'none' | 'archived'>('all');
  // Branches list: which slice to show, the "Link by name" preview and the "Merge" popup.
  const [branchListFilter, setBranchListFilter] = useState<'active' | 'head_office' | 'project_site' | 'no_project' | 'archived'>('active');
  // Branches -> "Link Branches…": pick the Project for each Branch whose name differs from it.
  const [linkChoose, setLinkChoose] = useState<null | { loading: boolean; branches: any[]; projects: any[]; choice: Record<number, string>; busy: boolean; error?: string }>(null);
  const [linkByName, setLinkByName] = useState<null | { loading: boolean; pairs: any[]; skipped: any[]; picked: Set<number>; busy: boolean; error?: string }>(null);
  // "Set Division from Branch" (BranchTools.ts): preview, then apply.
  const [divisionSync, setDivisionSync] = useState<null | { loading: boolean; busy: boolean; data?: any; error?: string }>(null);
  // Projects -> Merge projects (layer "merge_projects"): a duplicate Project's data moves onto the real one.
  const [mergeProject, setMergeProject] = useState<null | { from: any; intoId: string; preview: any | null; busy: boolean; error?: string }>(null);
  const [mergeProjectLog, setMergeProjectLog] = useState<null | any[]>(null);
  const [mergeBranch, setMergeBranch] = useState<null | { from: any; intoId: string; preview: any | null; busy: boolean; error?: string; needsConfirm?: boolean }>(null);
  // Site location pin for the project being added/edited (free OpenStreetMap/
  // Leaflet picker — see LocationMapPicker). Null lat/lng = no pin set yet.
  const [projectLocation, setProjectLocation] = useState<{ lat: number | null; lng: number | null; label: string | null; radius: number | null }>({
    lat: null,
    lng: null,
    radius: null,
    label: null
  });
  const [showLocationPicker, setShowLocationPicker] = useState(false);
  // Project street address. Typed freely; when it is empty and a map pin is
  // set, it is filled from the pin (reverse geocode). Editing it never moves
  // the pin, and a pin change never overwrites an address already there.
  const [projectAddress, setProjectAddress] = useState('');
  const [addressFromMap, setAddressFromMap] = useState(false);

  // Same pattern as the Project form states just above, for Admin Panel ->
  // Branches. Kept as its own separate set of state (not reused from Projects)
  // since the two forms/pickers can't otherwise tell which one is open.
  const [newBranchName, setNewBranchName] = useState('');
  // Which Holiday Calendar (Admin Panel -> Holidays) applies to every
  // Employee at this Branch — see branches.branch_type / getEmployeeBranchTypeMap.
  const [newBranchType, setNewBranchType] = useState<'head_office' | 'project_site'>('head_office');
  const [editingBranch, setEditingBranch] = useState<Branch | null>(null);
  // The Project (attendance site + PEPM) this Branch is kept in step with:
  // 'auto' = link/create the same-name Project, 'none', or a Project id.
  // Only sent by an account that can see Projects; the API checks Edit/Add.
  const [branchProjectLink, setBranchProjectLink] = useState<string>('auto');
  const [branchListSearch, setBranchListSearch] = useState('');
  const [showAllBranches, setShowAllBranches] = useState(false);
  const [branchLocation, setBranchLocation] = useState<{ lat: number | null; lng: number | null; label: string | null; radius: number | null }>({
    lat: null,
    lng: null,
    radius: null,
    label: null
  });
  const [showBranchLocationPicker, setShowBranchLocationPicker] = useState(false);

  const [newMprNo, setNewMprNo] = useState('');
  const [editingMpr, setEditingMpr] = useState<MprNumber | null>(null);
  const [mprListSearch, setMprListSearch] = useState('');
  const [showAllMprs, setShowAllMprs] = useState(false);

  // Budget (Excel import) state
  const [showNewBudgetForm, setShowNewBudgetForm] = useState(false);
  const [newBudgetName, setNewBudgetName] = useState('');
  const [creatingBudget, setCreatingBudget] = useState(false);
  const [activeBudgetId, setActiveBudgetId] = useState<number | null>(null);
  const [activeBudgetName, setActiveBudgetName] = useState('');
  const [importingBudgetId, setImportingBudgetId] = useState<number | null>(null);
  const pendingImportBudgetId = useRef<number | null>(null);
  const budgetFileInputRef = useRef<HTMLInputElement | null>(null);
  const bulkUsersFileInputRef = useRef<HTMLInputElement | null>(null);
  // "Submit" (publish) a Budget so it becomes visible to Users — until this is clicked,
  // a Budget only exists here on the Admin's Data Import page.
  const [publishingBudgetId, setPublishingBudgetId] = useState<number | null>(null);

  // Rate File (Excel import, two sheets: "Rate" + "Materials Category") state
  const [importingRateFile, setImportingRateFile] = useState(false);
  // "% done" loader for the long Data Import jobs (see ProgressOverlay.tsx).
  const longTask = useLongTask();
  const [rateFileSummary, setRateFileSummary] = useState<{
    rate_count: number;
    category_count: number;
    original_filename: string | null;
    imported_at: string | null;
  } | null>(null);
  const rateFileInputRef = useRef<HTMLInputElement | null>(null);

  // Rate File "View" modal
  const [showRateFileModal, setShowRateFileModal] = useState(false);
  const [rateFileModalTab, setRateFileModalTab] = useState<'rate' | 'category'>('rate');
  const [rateListData, setRateListData] = useState<any[]>([]);
  const [categoryListData, setCategoryListData] = useState<any[]>([]);
  const [loadingRateFileData, setLoadingRateFileData] = useState(false);
  const [rateFileSearch, setRateFileSearch] = useState('');

  // "Approve & Calculate" per Budget — matches Rate/Category onto every entry.
  const [approvingBudgetId, setApprovingBudgetId] = useState<number | null>(null);
  const [approveResult, setApproveResult] = useState<{
    budgetName: string;
    total_entries: number;
    matched_rate_count: number;
    missing_rate: { item_name: string; specification: string }[];
    missing_category: string[];
  } | null>(null);

  // Budget view modal (full imported Excel data for one budget)
  const [viewingBudget, setViewingBudget] = useState<Budget | null>(null);
  const [viewingBudgetItems, setViewingBudgetItems] = useState<BudgetItem[]>([]);
  const [loadingBudgetItems, setLoadingBudgetItems] = useState(false);

  // Delivery Date range modal — lets the Admin set the allowed Delivery Date window
  // for a Budget (after it's been imported). Users then can't pick a Delivery Date
  // outside this window when creating/editing an MPR Entry under that Budget.
  const [rangeBudget, setRangeBudget] = useState<Budget | null>(null);
  const [rangeFrom, setRangeFrom] = useState('');
  const [rangeTo, setRangeTo] = useState('');
  const [savingRange, setSavingRange] = useState(false);
  const [rangeError, setRangeError] = useState('');

  // Budget Submissions modal — who has Final Submitted this Budget, with a manual
  // "Unlock" per user (see /api/budgets/:id/submissions and the DELETE next to it;
  // the same lock also lifts itself automatically once a user's last active entry
  // under the Budget is deleted, this modal is the Admin's manual override for it).
  const [submissionsBudget, setSubmissionsBudget] = useState<Budget | null>(null);
  const [budgetSubmissions, setBudgetSubmissions] = useState<BudgetSubmission[]>([]);
  const [loadingSubmissions, setLoadingSubmissions] = useState(false);
  const [unlockingUserId, setUnlockingUserId] = useState<number | null>(null);

  // Add-user form state
  const [newUserName, setNewUserName] = useState('');
  // Add New User: a login is an Employee's (picked here) or, for someone who
  // isn't one, comes with a reason. New joiners: HR Operations -> Onboarding.
  const [newUserFor, setNewUserFor] = useState<'employee' | 'other'>('employee');
  const [newUserEmployeeId, setNewUserEmployeeId] = useState('');
  const [newUserReason, setNewUserReason] = useState('');
  const [employeesNoLogin, setEmployeesNoLogin] = useState<{ id: number; name: string; employee_id: string | null; designation: string | null; department: string | null; email: string | null }[] | null>(null);
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserRole, setNewUserRole] = useState<'user' | 'admin'>('user');
  const [creatingUser, setCreatingUser] = useState(false);

  // Bulk Add Users state — a small editable table of { Project Name, Password }
  // rows (SL is just the row's position, shown for reference, not stored). Users
  // created this way log in with Project Name + Password instead of email.
  const [showBulkUsers, setShowBulkUsers] = useState(false);
  const [bulkRows, setBulkRows] = useState<{ project_name: string; password: string }[]>([
    { project_name: '', password: '' },
    { project_name: '', password: '' },
    { project_name: '', password: '' },
  ]);
  const [bulkPasteText, setBulkPasteText] = useState('');
  const [bulkImporting, setBulkImporting] = useState(false);
  const [bulkResult, setBulkResult] = useState<{ created: BulkUserResultItem[]; skipped: BulkUserResultItem[] } | null>(null);

  // Filters for reports
  const [filterJobNo, setFilterJobNo] = useState('');
  const [filterProjectId, setFilterProjectId] = useState('');
  const [filterStartDate, setFilterStartDate] = useState('');
  const [filterEndDate, setFilterEndDate] = useState('');
  const [filterBudgetId, setFilterBudgetId] = useState('');

  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Android hardware back button: closes whichever modal is currently open
  // instead of exiting the app (see useBackButtonClose.ts). Each line is a
  // no-op unless that particular modal's state is actually set.
  useBackButtonClose(deletingEntryId !== null, () => setDeletingEntryId(null));
  useBackButtonClose(historyEntryId !== null, closeEntryHistory);
  useBackButtonClose(managingUser !== null, () => setManagingUser(null));
  useBackButtonClose(editingProject !== null, () => setEditingProject(null));
  useBackButtonClose(editingBranch !== null, () => setEditingBranch(null));
  useBackButtonClose(editingMpr !== null, () => setEditingMpr(null));
  useBackButtonClose(showNewBudgetForm, () => setShowNewBudgetForm(false));
  useBackButtonClose(showRateFileModal, () => setShowRateFileModal(false));
  useBackButtonClose(viewingBudget !== null, () => setViewingBudget(null));
  useBackButtonClose(rangeBudget !== null, () => setRangeBudget(null));
  useBackButtonClose(submissionsBudget !== null, () => setSubmissionsBudget(null));
  useBackButtonClose(showBulkUsers, () => setShowBulkUsers(false));
  useBackButtonClose(approveResult !== null, () => setApproveResult(null));

  // The Admin Panel's shared lists (projects, branches, MPR numbers, PEPM
  // entries, users, budgets, permissions, departments) load only when a tab
  // that uses them is opened — not every time the panel opens. A tab that
  // fetches its own data (Dashboard, HR Operations, Mobile Bill…) loads none
  // of them, and the PEPM entries (the biggest list) only load for Reports.
  // Each list loads once; fetchAllData() refreshes the ones already loaded.
  type SharedKey = 'projects' | 'branches' | 'mprNumbers' | 'entries' | 'users' | 'people' | 'budgets' | 'permissions' | 'departments';
  const loadedShared = useRef<Set<SharedKey>>(new Set());
  const SHARED_URL: Record<SharedKey, string> = {
    projects: '/api/projects?include_archived=1',
    branches: '/api/branches?include_archived=1',
    mprNumbers: '/api/mpr-numbers',
    entries: '/api/entries?scope=all',
    users: '/api/users?compact=1',
    people: '/api/users?slim=1',
    budgets: '/api/budgets',
    permissions: '/api/permissions',
    departments: '/api/departments'
  };
  const SHARED_SET: Record<SharedKey, (v: any) => void> = {
    projects: setProjects,
    branches: setBranches,
    mprNumbers: setMprNumbers,
    entries: setEntries,
    users: (v) => setUsers(expandRows<User>(v)),
    people: setPeople,
    budgets: setBudgets,
    permissions: setPermissions,
    departments: setDepartments
  };
  // Which lists are being fetched / failed to load, so a page can say
  // "Loading…" (or "Could not load") instead of looking empty.
  const [sharedBusy, setSharedBusy] = useState<Set<SharedKey>>(new Set());
  const [sharedFailed, setSharedFailed] = useState<Set<SharedKey>>(new Set());
  const markShared = (setter: typeof setSharedBusy, k: SharedKey, on: boolean) =>
    setter((cur) => {
      if (cur.has(k) === on) return cur;
      const n = new Set(cur);
      if (on) n.add(k);
      else n.delete(k);
      return n;
    });
  const loadShared = async (keys: SharedKey[]) => {
    if (!keys.length) return;
    keys.forEach((k) => loadedShared.current.add(k));
    await Promise.all(
      keys.map(async (k) => {
        markShared(setSharedBusy, k, true);
        try {
          const res = await fetch(apiUrl(SHARED_URL[k]), { headers: { Authorization: `Bearer ${token}` } });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          SHARED_SET[k](await res.json());
          markShared(setSharedFailed, k, false);
        } catch (err) {
          console.error('Failed to load admin data: ' + k, err);
          markShared(setSharedFailed, k, true);
        } finally {
          markShared(setSharedBusy, k, false);
        }
      })
    );
  };
  // Tabs that read none of the shared lists.
  const SELF_CONTAINED_TABS = new Set<string>([
    'dashboard', 'reports_insights', 'data_import', 'hr_analytics', 'management_dashboard', 'exit_offboarding', 'performance_management',
    'recruitment', 'grievance_disciplinary', 'document_vault', 'hr_operations', 'task_management', 'mobile_bill', 'target_reports', 'mail_admin', 'duty_roster', 'break_time', 'timesheet_corrections', 'user_feedback', 'chat_reports', 'assistant_insights', 'developer_options', 'manage_extension', 'devices', 'active_users', 'companies', 'designations'
  ]);
  const ALL_SHARED: SharedKey[] = ['projects', 'branches', 'mprNumbers', 'entries', 'users', 'people', 'budgets', 'permissions', 'departments'];
  // The full accounts list (every access switch — the biggest list after PEPM entries) is
  // only for the Users tab. Tabs that just pick or filter by an account get the light
  // `people` list (id, name, role…); every other tab loads neither.
  const PEOPLE_TABS = new Set<string>([
    'departments', 'attendance', 'attendance_reports', 'vehicle_management', 'claims', 'bill_claim', 'disbursement', 'approvals'
  ]);
  const PEPM_LIST_TABS = new Set<string>(['imports', 'mprs', 'reports']);
  const sharedFor = (tab: string): SharedKey[] =>
    SELF_CONTAINED_TABS.has(tab)
      ? []
      : ALL_SHARED.filter(
          (k) =>
            (k !== 'entries' || tab === 'reports') &&
            (k !== 'users' || tab === 'users') &&
            (k !== 'people' || PEOPLE_TABS.has(tab)) &&
            // Budgets / MPR Nos: only the PEPM tabs that show them (the
            // server lets only PEPM accounts read them — requireBudgetRead).
            ((k !== 'budgets' && k !== 'mprNumbers') || PEPM_LIST_TABS.has(tab))
        );

  useEffect(() => {
    loadedShared.current = new Set();
  }, [token]);
  useEffect(() => {
    loadShared(sharedFor(activeTab).filter((k) => !loadedShared.current.has(k)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, token]);

  // After a change: reload the lists this panel has already loaded.
  const fetchAllData = async () => {
    await loadShared(ALL_SHARED.filter((k) => loadedShared.current.has(k)));
  };

  const fetchRateFileSummary = async () => {
    try {
      const res = await fetch(apiUrl('/api/rate-file/summary'), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setRateFileSummary(await res.json());
    } catch (err) {
      console.error('Failed to load Rate File summary', err);
    }
  };

  useEffect(() => {
    if (activeTab === 'imports') fetchRateFileSummary();
  }, [activeTab]);

  const openRateFileModal = async () => {
    setShowRateFileModal(true);
    setRateFileModalTab('rate');
    setRateFileSearch('');
    setLoadingRateFileData(true);
    try {
      const [rateRes, catRes] = await Promise.all([
        fetch(apiUrl('/api/rate-file/rate-list'), { headers: { Authorization: `Bearer ${token}` } }),
        fetch(apiUrl('/api/rate-file/categories'), { headers: { Authorization: `Bearer ${token}` } })
      ]);
      if (rateRes.ok) setRateListData(await rateRes.json());
      if (catRes.ok) setCategoryListData(await catRes.json());
    } catch (err) {
      console.error('Failed to load Rate File data', err);
    } finally {
      setLoadingRateFileData(false);
    }
  };

  const closeRateFileModal = () => {
    setShowRateFileModal(false);
    setRateListData([]);
    setCategoryListData([]);
    setRateFileSearch('');
  };

  // Downloads the current Missing Rate / Missing Category list from an Approve &
  // Calculate result as a .xlsx — same column shape shown on screen, so it can be
  // filled in and merged back into the Rate File for re-import.
  const downloadMissingListExcel = async (
    kind: 'rate' | 'category',
    result: { budgetName: string; missing_rate: { item_name: string; specification: string }[]; missing_category: string[] }
  ) => {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    if (kind === 'rate') {
      const sheetRows = result.missing_rate.map((r) => ({
        'Materials Name': r.item_name,
        Specification: r.specification || '',
        Rate: ''
      }));
      const ws = XLSX.utils.json_to_sheet(sheetRows);
      ws['!cols'] = [{ wch: 35 }, { wch: 25 }, { wch: 12 }];
      XLSX.utils.book_append_sheet(wb, ws, 'Missing Rate');
      void saveWorkbookCrossPlatform(wb, `Missing_Rate_${result.budgetName.replace(/[^a-z0-9]+/gi, '_')}.xlsx`);
    } else {
      const sheetRows = result.missing_category.map((name) => ({
        'Materials Name': name,
        Head: '',
        'Sub-1': '',
        'Sub-2': '',
        'Sub-3': '',
        Sector: ''
      }));
      const ws = XLSX.utils.json_to_sheet(sheetRows);
      ws['!cols'] = [{ wch: 35 }, { wch: 15 }, { wch: 15 }, { wch: 15 }, { wch: 15 }, { wch: 12 }];
      XLSX.utils.book_append_sheet(wb, ws, 'Missing Category');
      void saveWorkbookCrossPlatform(wb, `Missing_Category_${result.budgetName.replace(/[^a-z0-9]+/gi, '_')}.xlsx`);
    }
  };

  const handleApproveBudget = async (budget: Budget) => {
    setApprovingBudgetId(budget.id);
    setMessage(null);
    longTask.start('Approve & Calculate', 'Matching every entry with the Rate File…');
    longTask.creep(95);
    try {
      const res = await fetch(apiUrl(`/api/budgets/${budget.id}/approve`), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Approve & Calculate failed');
      await longTask.finish();

      setApproveResult({
        budgetName: budget.budget_name,
        total_entries: data.total_entries,
        matched_rate_count: data.matched_rate_count,
        missing_rate: data.missing_rate || [],
        missing_category: data.missing_category || []
      });
      fetchAllData(); // refresh budgets (rate_approved_at) + entries (matched_rate/amount/category)
    } catch (err: any) {
      longTask.close();
      setMessage({ type: 'error', text: err.message || 'Failed to approve & calculate this budget.' });
    } finally {
      setApprovingBudgetId(null);
    }
  };

  // --- Budget "Submit" (publish) Handler ---
  // Flips a Budget's visibility for Users. Until this is clicked, the Budget was only
  // ever visible here on the Admin's Data Import page — Users can't pick it, so they
  // can't see or enter anything against it.
  const handlePublishBudget = async (budget: Budget, publish: boolean) => {
    setPublishingBudgetId(budget.id);
    setMessage(null);
    try {
      const res = await fetch(apiUrl(`/api/budgets/${budget.id}/publish`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ published: publish })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update submission status');
      setMessage({
        type: 'success',
        text: publish
          ? `Budget "${budget.budget_name}" submitted — Users can now see it.`
          : `Budget "${budget.budget_name}" withdrawn — Users can no longer see it.`
      });
      fetchAllData();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Failed to update this budget\'s submission status.' });
    } finally {
      setPublishingBudgetId(null);
    }
  };

  // --- Job Recycle Handlers ---

  const fetchRecycledEntries = async () => {
    setLoadingRecycle(true);
    try {
      const res = await fetch(apiUrl('/api/entries/recycle'), { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setRecycledEntries(await res.json());
    } catch (err) {
      console.error('Failed to load Job Recycle bin', err);
    } finally {
      setLoadingRecycle(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'recycle') fetchRecycledEntries();
  }, [activeTab]);

  const handleRestoreEntry = async (id: number) => {
    setRestoringEntryId(id);
    try {
      const res = await fetch(apiUrl(`/api/entries/${id}/restore`), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to restore entry');

      setRecycledEntries((prev) => prev.filter((e) => e.id !== id));
      fetchAllData();
      setMessage({ type: 'success', text: 'Entry restored.' });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setRestoringEntryId(null);
    }
  };

  const handlePermanentDelete = async (id: number) => {
    if (!(await confirmDialog('Permanently erase this entry? This cannot be undone.'))) return;
    setErasingEntryId(id);
    try {
      const res = await fetch(apiUrl(`/api/entries/${id}/permanent`), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to permanently delete entry');

      setRecycledEntries((prev) => prev.filter((e) => e.id !== id));
      setMessage({ type: 'success', text: 'Entry permanently erased.' });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setErasingEntryId(null);
    }
  };

  // Delete an entry from the "All MPR Entries" report (Admin-only action here, though
  // the same DELETE endpoint also lets a User delete their own). This is a SOFT
  // delete — the entry moves into the Job Recycle bin (Reports -> Job Recycle) so it
  // can still be restored, rather than being erased outright.
  const handleDeleteEntry = async (id: number) => {
    if (!(await confirmDialog('Delete this entry? It will be moved to the Job Recycle bin.'))) return;
    setDeletingEntryId(id);
    try {
      const res = await fetch(apiUrl(`/api/reports/entries/${id}`), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to delete entry');

      setEntries((prev) => prev.filter((e) => e.id !== id));
      setMessage({ type: 'success', text: 'Entry moved to the Job Recycle bin.' });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setDeletingEntryId(null);
    }
  };

  // Permanent Delete straight from the report (Reports permission layer).
  const handlePermanentDeleteReportEntry = async (ent: Entry) => {
    if (!(await confirmDialog(`Permanently delete this entry (${ent.job_no || ''} · ${ent.item_name})? It can't be restored. It will be recorded in the Permanent Delete Log.`))) return;
    setDeletingEntryId(ent.id);
    try {
      const res = await fetch(apiUrl(`/api/reports/entries/${ent.id}/permanent`), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to permanently delete entry');
      setEntries((prev) => prev.filter((e) => e.id !== ent.id));
      setMessage({ type: 'success', text: 'Entry permanently deleted.' });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setDeletingEntryId(null);
    }
  };

  // Edit from the report: Item Name and Delivery Date.
  const [editingReportEntry, setEditingReportEntry] = useState<Entry | null>(null);
  const [reportEditForm, setReportEditForm] = useState({ item_name: '', delivery_date: '' });
  const [savingReportEdit, setSavingReportEdit] = useState(false);
  const openReportEdit = (ent: Entry) => {
    setEditingReportEntry(ent);
    setReportEditForm({ item_name: ent.item_name || '', delivery_date: String(ent.delivery_date || '').slice(0, 10) });
  };
  const saveReportEdit = async () => {
    if (!editingReportEntry) return;
    setSavingReportEdit(true);
    try {
      const res = await fetch(apiUrl(`/api/reports/entries/${editingReportEntry.id}`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(reportEditForm)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to update entry');
      setEntries((prev) =>
        prev.map((e) => (e.id === editingReportEntry.id ? { ...e, item_name: reportEditForm.item_name.trim(), delivery_date: reportEditForm.delivery_date } : e))
      );
      setEditingReportEntry(null);
      setMessage({ type: 'success', text: data.changed ? 'Entry updated.' : 'Nothing changed.' });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSavingReportEdit(false);
    }
  };

  // --- Projects Handlers ---

  const handleSaveProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjectName.trim()) return;

    try {
      const url = editingProject ? `/api/projects/${editingProject.id}` : '/api/projects';
      const method = editingProject ? 'PUT' : 'POST';

      // The Branch part goes along only when it was changed, and only for an
      // account that has the Branches section (the server refuses otherwise).
      const branchBody: Record<string, string> = {};
      if (editingProject && canSee('branches')) {
        const wasLink = editingProject.linked_branch_id ? String(editingProject.linked_branch_id) : 'none';
        const wasType = editingProject.linked_branch_type || 'project_site';
        const linkChanged = projectBranchLink !== wasLink;
        const typeChanged = projectBranchLink !== 'none' && projectBranchType !== wasType;
        if (linkChanged) branchBody.branch_link = projectBranchLink;
        if (linkChanged || typeChanged) {
          if (projectBranchLink !== 'none') branchBody.branch_type = projectBranchType;
        }
        // A type change moves people to the other Weekend / Holiday calendar: say how many.
        const target = projectBranchLink === 'none' ? null : branches.find((b) => String(b.id) === projectBranchLink) || (editingProject.linked_branch_id ? { id: editingProject.linked_branch_id, branch_name: editingProject.linked_branch_name, branch_type: wasType } : null);
        if (target && branchBody.branch_type && target.branch_type !== projectBranchType) {
          let people = 0;
          try {
            const r = await fetch(apiUrl(`/api/projects/${editingProject.id}/branch-impact?branch_id=${target.id}`), { headers: { Authorization: `Bearer ${token}` } });
            if (r.ok) people = Number((await r.json()).employees || 0);
          } catch {
            // count unavailable — the question is still asked
          }
          const label = (t: string) => (t === 'project_site' ? 'Project Side' : 'Head Office');
          const ok = await confirmDialog(
            `Change Branch "${target.branch_name}" from ${label(String(target.branch_type))} to ${label(projectBranchType)}? ${people} employee${people === 1 ? '' : 's'} at this Branch will follow the ${label(projectBranchType)} Weekend / Holiday calendar from now on. Payroll already generated is not recalculated.`,
            { title: 'Change Branch type', confirmLabel: 'Change type' }
          );
          if (!ok) return;
        }
      }

      const res = await fetch(apiUrl(url), {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          project_name: newProjectName.trim(),
          location_lat: projectLocation.lat,
          location_lng: projectLocation.lng,
          location_label: projectLocation.label,
          location_radius: projectLocation.radius,
          address: projectAddress,
          entry_scope: projectEntryScope,
          ...branchBody
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save project');

      // Just switched to "By home project": stay on it, so the Admin sees any
      // old entries whose For still has to be picked.
      if (editingProject && projectEntryScope === 'home' && editingProject.entry_scope !== 'home') {
        setEditingProject({ ...editingProject, project_name: newProjectName.trim(), entry_scope: 'home' });
        setProjectSharingReload((n) => n + 1);
        fetchAllData();
        setMessage({ type: 'success', text: `Project saved. ${Number(data.for_filled || 0)} old entr${Number(data.for_filled) === 1 ? 'y' : 'ies'} got their "For" from the person who made them.` });
        return;
      }
      setNewProjectName('');
      setEditingProject(null);
      setProjectEntryScope('team');
      setProjectLocation({ lat: null, lng: null, label: null, radius: null });
      setProjectAddress(''); setAddressFromMap(false);
      fetchAllData();
      setMessage({ type: 'success', text: 'Project saved successfully.' });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    }
  };

  const handleDeleteProject = async (id: number) => {
    if (!(await confirmDialog('Are you sure you want to delete this project?'))) return;
    try {
      const res = await fetch(apiUrl(`/api/projects/${id}`), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        fetchAllData();
        setMessage({ type: 'success', text: 'Project deleted.' });
      } else {
        const data = await res.json().catch(() => ({}));
        setMessage({ type: 'error', text: data.error || 'Could not delete the Project.' });
      }
    } catch (err) {
      console.error(err);
    }
  };

  // --- Branches Handlers --- (same pattern as Projects above)

  const handleSaveBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBranchName.trim()) return;

    try {
      const url = editingBranch ? `/api/branches/${editingBranch.id}` : '/api/branches';
      const method = editingBranch ? 'PUT' : 'POST';

      const res = await fetch(apiUrl(url), {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          branch_name: newBranchName.trim(),
          branch_type: newBranchType,
          location_lat: branchLocation.lat,
          location_lng: branchLocation.lng,
          location_label: branchLocation.label,
          location_radius: branchLocation.radius,
          ...(canSee('projects') ? { project_link: branchProjectLink } : {})
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save branch');
      setBranchProjectLink('auto');

      setNewBranchName('');
      setNewBranchType('head_office');
      setEditingBranch(null);
      setBranchLocation({ lat: null, lng: null, label: null, radius: null });
      fetchAllData();
      // A renamed branch: say what else took the new name (server's `renamed`).
      const rn = data.renamed || {};
      const also = [
        rn.employees ? `${rn.employees} employee${rn.employees === 1 ? '' : 's'}` : '',
        rn.team_rules ? `${rn.team_rules} team new-joiner rule${rn.team_rules === 1 ? '' : 's'}` : '',
        rn.office_machines ? `${rn.office_machines} office machine${rn.office_machines === 1 ? '' : 's'}` : '',
        rn.sims ? `${rn.sims} SIM${rn.sims === 1 ? '' : 's'}` : ''
      ].filter(Boolean);
      setMessage({ type: 'success', text: also.length ? `Branch saved. The new name is also on ${also.join(', ')}.` : 'Branch saved successfully.' });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    }
  };

  const handleDeleteBranch = async (id: number) => {
    const b = (branches as any[]).find((x) => x.id === id);
    if (
      !(await confirmDialog(
        `Delete the branch "${b?.branch_name || ''}"? Its employees keep "${b?.branch_name || 'it'}" written as their branch, but are no longer linked to it (attendance project, reports by branch). To give it a new name instead, edit it.`,
        { confirmLabel: 'Delete', tone: 'danger' }
      ))
    )
      return;
    try {
      const res = await fetch(apiUrl(`/api/branches/${id}`), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        fetchAllData();
        setMessage({ type: 'success', text: 'Branch deleted.' });
      } else {
        const data = await res.json().catch(() => ({}));
        setMessage({ type: 'error', text: data.error || 'Could not delete the Branch.' });
      }
    } catch (err) {
      console.error(err);
    }
  };

  // --- Archive, Link by name, Merge (BranchTools.ts) ---
  const archiveCall = async (kind: 'branches' | 'projects', id: number, archived: boolean) => {
    const res = await fetch(apiUrl(`/api/${kind}/${id}/archive`), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ archived })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Could not change this.');
    fetchAllData();
    setMessage({ type: 'success', text: archived ? 'Archived. It is hidden from lists and pickers; nothing was deleted.' : 'Restored.' });
  };
  const handleArchive = async (kind: 'branches' | 'projects', item: any) => {
    const archiving = !isArchived(item);
    const name = kind === 'branches' ? item.branch_name : item.project_name;
    if (archiving) {
      const ok = await confirmDialog(
        kind === 'branches'
          ? `Archive the Branch "${name}"? It is hidden from lists and pickers. Nothing is deleted, and it can be restored.`
          : `Archive the Project "${name}"? It is hidden from lists, pickers and check-in. Its PEPM entries and attendance stay, and it can be restored.`,
        { title: 'Archive', confirmLabel: 'Archive' }
      );
      if (!ok) return;
    }
    try {
      await archiveCall(kind, item.id, archiving);
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    }
  };

  const openLinkChoose = async () => {
    setLinkChoose({ loading: true, branches: [], projects: [], choice: {}, busy: false });
    try {
      const res = await fetch(apiUrl('/api/branches/link-suggestions'), { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not read the Branches.');
      const choice: Record<number, string> = {};
      for (const b of data.branches || []) if (b.sure && b.suggested_project_id) choice[b.branch_id] = String(b.suggested_project_id);
      setLinkChoose({ loading: false, branches: data.branches || [], projects: data.projects || [], choice, busy: false });
    } catch (err: any) {
      setLinkChoose({ loading: false, branches: [], projects: [], choice: {}, busy: false, error: err.message });
    }
  };
  const confirmLinkChoose = async () => {
    if (!linkChoose) return;
    const pairs = Object.entries(linkChoose.choice).filter(([, v]) => v).map(([b, v]) => ({ branch_id: Number(b), project_id: Number(v) }));
    if (!pairs.length) return;
    const twice = pairs.length - new Set(pairs.map((p) => p.project_id)).size;
    if (twice > 0) {
      setLinkChoose({ ...linkChoose, error: 'A Project can be linked to only one Branch — two Branches have the same Project picked.' });
      return;
    }
    setLinkChoose({ ...linkChoose, busy: true, error: undefined });
    try {
      const res = await fetch(apiUrl('/api/branches/link-pairs'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ pairs })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not link.');
      setLinkChoose(null);
      fetchAllData();
      setMessage({ type: data.skipped?.length ? 'error' : 'success', text: `${data.linked} Branch${data.linked === 1 ? '' : 'es'} linked.${data.skipped?.length ? ` ${data.skipped.length} skipped: ${data.skipped.slice(0, 3).join('; ')}${data.skipped.length > 3 ? '…' : ''}` : ''}` });
    } catch (err: any) {
      setLinkChoose({ ...linkChoose, busy: false, error: err.message });
    }
  };
  const openLinkByName = async () => {
    setLinkByName({ loading: true, pairs: [], skipped: [], picked: new Set(), busy: false });
    try {
      const res = await fetch(apiUrl('/api/branches/link-preview'), { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not read the matches.');
      setLinkByName({ loading: false, pairs: data.pairs || [], skipped: data.skipped || [], picked: new Set<number>((data.pairs || []).map((p: any) => p.branch_id)), busy: false });
    } catch (err: any) {
      setLinkByName({ loading: false, pairs: [], skipped: [], picked: new Set(), busy: false, error: err.message });
    }
  };
  const confirmLinkByName = async () => {
    if (!linkByName) return;
    const pairs = linkByName.pairs.filter((p) => linkByName.picked.has(p.branch_id)).map((p) => ({ branch_id: p.branch_id, project_id: p.project_id }));
    if (!pairs.length) return;
    setLinkByName({ ...linkByName, busy: true });
    try {
      const res = await fetch(apiUrl('/api/branches/link-by-name'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ pairs })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not link.');
      setLinkByName(null);
      fetchAllData();
      setMessage({ type: 'success', text: `${data.linked} Branch${data.linked === 1 ? '' : 'es'} linked to the Project of the same name.${data.skipped?.length ? ` ${data.skipped.length} skipped.` : ''}` });
    } catch (err: any) {
      setLinkByName({ ...linkByName, busy: false, error: err.message });
    }
  };

  const openDivisionSync = async () => {
    setDivisionSync({ loading: true, busy: false });
    try {
      const res = await fetch(apiUrl('/api/branches/division-preview'), { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not read the details.');
      setDivisionSync({ loading: false, busy: false, data });
    } catch (err: any) {
      setDivisionSync({ loading: false, busy: false, error: err.message });
    }
  };
  const confirmDivisionSync = async () => {
    if (!divisionSync?.data) return;
    setDivisionSync({ ...divisionSync, busy: true });
    try {
      const res = await fetch(apiUrl('/api/branches/division-sync'), { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not change the Divisions.');
      setDivisionSync(null);
      setMessage({ type: 'success', text: `Division set from the Branch for ${data.changed} employee${data.changed === 1 ? '' : 's'}. Each change is in their history.` });
    } catch (err: any) {
      setDivisionSync({ ...divisionSync, busy: false, error: err.message });
    }
  };

  const loadProjectMergePreview = async (from: any, intoId: string) => {
    if (!intoId) {
      setMergeProject({ from, intoId: '', preview: null, busy: false });
      return;
    }
    setMergeProject({ from, intoId, preview: null, busy: true });
    try {
      const res = await fetch(apiUrl(`/api/projects/${from.id}/merge-preview?into=${intoId}`), { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not read the details.');
      setMergeProject({ from, intoId, preview: data, busy: false });
    } catch (err: any) {
      setMergeProject({ from, intoId, preview: null, busy: false, error: err.message });
    }
  };
  const confirmProjectMerge = async () => {
    if (!mergeProject) return;
    const into = projects.find((p) => String(p.id) === mergeProject.intoId);
    if (!(await confirmDialog(`Merge "${mergeProject.from.project_name}" into "${into?.project_name || 'the chosen Project'}"? Everything of "${mergeProject.from.project_name}" moves over and it is archived. This can't be undone.`, { tone: 'danger', confirmLabel: 'Merge' }))) return;
    setMergeProject({ ...mergeProject, busy: true, error: undefined });
    try {
      const res = await fetch(apiUrl(`/api/projects/${mergeProject.from.id}/merge`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ into_id: Number(mergeProject.intoId) })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not merge.');
      const total = Object.values(data.moved || {}).reduce((a: number, b: any) => a + Number(b), 0);
      const left = Object.values(data.left || {}).reduce((a: number, b: any) => a + Number(b), 0);
      setMergeProject(null);
      fetchAllData();
      setMessage({ type: 'success', text: `Merged: ${total} item${total === 1 ? '' : 's'} moved to "${into?.project_name}". "${mergeProject.from.project_name}" is archived (not deleted).${left ? ` ${left} attendance record${left === 1 ? '' : 's'} stayed on it (the person already had one that day on the kept Project).` : ''}` });
    } catch (err: any) {
      setMergeProject({ ...mergeProject, busy: false, error: err.message });
    }
  };
  const openProjectMergeLog = async () => {
    setMergeProjectLog([]);
    try {
      const res = await fetch(apiUrl('/api/projects/merge/log'), { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load.');
      setMergeProjectLog(data);
    } catch (err: any) {
      setMergeProjectLog(null);
      setMessage({ type: 'error', text: err.message });
    }
  };

  const loadMergePreview = async (from: any, intoId: string) => {
    if (!intoId) {
      setMergeBranch({ from, intoId: '', preview: null, busy: false });
      return;
    }
    setMergeBranch({ from, intoId, preview: null, busy: true });
    try {
      const res = await fetch(apiUrl(`/api/branches/${from.id}/merge-preview?into=${intoId}`), { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not read the details.');
      setMergeBranch({ from, intoId, preview: data, busy: false });
    } catch (err: any) {
      setMergeBranch({ from, intoId, preview: null, busy: false, error: err.message });
    }
  };
  const confirmMerge = async (acknowledge: boolean) => {
    if (!mergeBranch) return;
    setMergeBranch({ ...mergeBranch, busy: true, error: undefined });
    try {
      const res = await fetch(apiUrl(`/api/branches/${mergeBranch.from.id}/merge`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ into_id: Number(mergeBranch.intoId), acknowledge_calendar_change: acknowledge })
      });
      const data = await res.json();
      if (res.status === 409 && data.needs_calendar_confirmation) {
        setMergeBranch({ ...mergeBranch, busy: false, needsConfirm: true, error: data.error });
        return;
      }
      if (!res.ok) throw new Error(data.error || 'Could not merge.');
      setMergeBranch(null);
      fetchAllData();
      setMessage({ type: 'success', text: `${data.moved} ${data.moved === 1 ? 'person' : 'people'} moved. "${mergeBranch.from.branch_name}" is archived (not deleted).` });
    } catch (err: any) {
      setMergeBranch({ ...mergeBranch, busy: false, error: err.message });
    }
  };

  // --- Departments Handlers --- (same pattern as Branches above)

  const openCreateDepartment = () => {
    setEditingDepartment(null);
    setDeptForm({ name: '', head_user_id: '', supervisor_user_id: '', include_supervisor_approval: true, is_active: true });
  };

  const openEditDepartment = (d: Department) => {
    setEditingDepartment(d);
    setDeptForm({
      name: d.name,
      head_user_id: d.head_user_id ? String(d.head_user_id) : '',
      supervisor_user_id: d.supervisor_user_id ? String(d.supervisor_user_id) : '',
      include_supervisor_approval: d.include_supervisor_approval,
      is_active: d.is_active
    });
  };

  const handleSaveDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deptForm.name.trim()) return;

    setSavingDepartment(true);
    try {
      // Teams first: "Cancel" on who decides the waiting requests saves nothing.
      if (editingDepartment && deptTeamsRef.current && !(await deptTeamsRef.current.save(deptForm.head_user_id ? Number(deptForm.head_user_id) : null))) return;
      const url = editingDepartment ? `/api/departments/${editingDepartment.id}` : '/api/departments';
      const method = editingDepartment ? 'PUT' : 'POST';
      const res = await fetch(apiUrl(url), {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        // The old single Supervisor is replaced by teams (DepartmentTeamsEditor).
        body: JSON.stringify({
          name: deptForm.name.trim(),
          head_user_id: deptForm.head_user_id ? Number(deptForm.head_user_id) : null,
          is_active: deptForm.is_active
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save department');

      setEditingDepartment(null);
      setDeptForm({ name: '', head_user_id: '', supervisor_user_id: '', include_supervisor_approval: true, is_active: true });
      fetchAllData();
      setMessage({ type: 'success', text: 'Department saved successfully.' });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSavingDepartment(false);
    }
  };

  const handleDeleteDepartment = async (id: number) => {
    if (!(await confirmDialog('Delete this Department? Employees linked to it will just lose that link — nothing else about them changes.'))) return;
    try {
      const res = await fetch(apiUrl(`/api/departments/${id}`), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        fetchAllData();
        setMessage({ type: 'success', text: 'Department deleted.' });
      }
    } catch (err) {
      console.error(err);
    }
  };

  // --- MPR Numbers Handlers ---
  const handleSaveMpr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMprNo.trim()) return;

    try {
      const url = editingMpr ? `/api/mpr-numbers/${editingMpr.id}` : '/api/mpr-numbers';
      const method = editingMpr ? 'PUT' : 'POST';

      const res = await fetch(apiUrl(url), {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ mpr_no: newMprNo.trim() })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save MPR number');

      setNewMprNo('');
      setEditingMpr(null);
      fetchAllData();
      setMessage({ type: 'success', text: 'MPR number saved successfully.' });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    }
  };

  const handleDeleteMpr = async (id: number) => {
    if (!(await confirmDialog('Are you sure you want to delete this MPR number?'))) return;
    try {
      const res = await fetch(apiUrl(`/api/mpr-numbers/${id}`), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) {
        fetchAllData();
        setMessage({ type: 'success', text: 'MPR number deleted.' });
      }
    } catch (err) {
      console.error(err);
    }
  };

  // --- Budget (Excel Import) Handlers ---
  const handleCreateBudget = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBudgetName.trim()) return;

    setCreatingBudget(true);
    setMessage(null);
    try {
      const res = await fetch(apiUrl('/api/budgets'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ budget_name: newBudgetName.trim() })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create budget');

      setActiveBudgetId(data.id);
      setActiveBudgetName(data.budget_name);
      setNewBudgetName('');
      setShowNewBudgetForm(false);
      fetchAllData();
      setMessage({ type: 'success', text: `Budget "${data.budget_name}" created. Now choose the Excel file to import.` });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setCreatingBudget(false);
    }
  };

  // Non-destructive cleanup — only budget_items rows with zero entries
  // against them are removed; the Budget itself, and any row a User has
  // already submitted an entry against, are left untouched. See POST
  // /api/budgets/:id/remove-unused-items's own comment for the exact "used"
  // check. Separate action from the real Delete Budget below.
  const handleRemoveUnusedItems = async (id: number) => {
    if (!(await confirmDialog("Remove this budget's unused rows? Rows a User has already submitted an entry against will be kept. This cannot be undone."))) return;
    longTask.start('Removing unused rows', 'Checking every row against the entries…');
    longTask.creep(95);
    try {
      const res = await fetch(apiUrl(`/api/budgets/${id}/remove-unused-items`), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) await longTask.finish();
      else longTask.close();
      if (res.ok) {
        fetchAllData();
        setMessage({
          type: 'success',
          text:
            data.deleted_count > 0
              ? `Removed ${data.deleted_count} unused row${data.deleted_count === 1 ? '' : 's'}.${
                  data.kept_count > 0 ? ` ${data.kept_count} row${data.kept_count === 1 ? '' : 's'} with entries were kept.` : ''
                }`
              : 'Nothing to remove — every row in this budget already has an entry against it.'
        });
      } else {
        setMessage({ type: 'error', text: data.error || 'Could not remove unused rows.' });
      }
    } catch (err) {
      longTask.close();
      console.error(err);
    }
  };

  // The real, permanent delete — wipes the Budget itself and every Job/Entry
  // ever submitted under it, not just its imported Excel rows. Separate
  // button from "Remove unused rows" above; this one has no going back.
  const handleDeleteBudget = async (id: number) => {
    if (!(await confirmDialog('Delete this budget and all its imported rows, Jobs and Entries? This cannot be undone.'))) return;
    longTask.start('Deleting budget', 'Deleting the budget, its imported rows, Jobs and entries…');
    longTask.creep(95);
    try {
      const res = await fetch(apiUrl(`/api/budgets/${id}`), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) await longTask.finish();
      else longTask.close();
      if (res.ok) {
        if (activeBudgetId === id) {
          setActiveBudgetId(null);
          setActiveBudgetName('');
        }
        fetchAllData();
        setMessage({ type: 'success', text: 'Budget deleted.' });
      } else {
        const data = await res.json().catch(() => ({}));
        setMessage({ type: 'error', text: data.error || 'Could not delete this budget.' });
      }
    } catch (err) {
      longTask.close();
      console.error(err);
    }
  };

  // Normalize an Excel header cell so header variants/typos still match
  // (e.g. "Sl.No.", "Req. No.", "Aproved Date" as given in the real template).
  const normalizeHeader = (h: string) =>
    h.toString().trim().toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();

  const BUDGET_HEADER_MAP: Record<string, string> = {
    'slno': 'sl_no',
    'project name': 'project_name',
    'req no': 'req_no',
    'mrf no': 'mrf_no',
    'date': 'item_date',
    'description of materials': 'description',
    'unit': 'unit',
    'specification': 'specification',
    'req qty': 'req_qty',
    'reqqty': 'req_qty',
    'req quantity': 'req_qty',
    'reqd qty': 'req_qty',
    'required qty': 'req_qty',
    'requisition qty': 'req_qty',
    'purchase order qty': 'po_qty',
    'received qty': 'received_qty',
    'balance qty': 'balance_qty',
    'entry user': 'entry_user',
    'aproved date': 'approved_date',
    'approved date': 'approved_date',
    'app user': 'app_user',
    'site sup date': 'site_sup_date'
  };

  const DATE_FIELDS = new Set(['item_date', 'approved_date', 'site_sup_date']);

  // Last-resort fallback for the Req. Qty column: if the header text isn't one of the
  // exact variants above (e.g. the real sheet has extra wording like "Req. Qty (Nos)"),
  // still catch it as long as it clearly says "req" + "qty" and isn't one of the OTHER
  // Qty columns — this is the column that feeds the Qty shown in Job Entry Details, so
  // a missed match here is what makes that column look empty after import.
  const looksLikeReqQtyHeader = (normalized: string): boolean =>
    normalized.includes('req') &&
    normalized.includes('qty') &&
    !normalized.includes('order') &&
    !normalized.includes('received') &&
    !normalized.includes('balance');

  const excelCellToString = (val: any): string => {
    if (val == null) return '';
    if (val instanceof Date) return val.toISOString().split('T')[0];
    return String(val).trim();
  };

  const triggerBudgetImport = (budgetId: number) => {
    pendingImportBudgetId.current = budgetId;
    budgetFileInputRef.current?.click();
  };

  const handleBudgetFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const { readWorkbook } = await import('../lib/readWorkbook');
    const XLSX = await import('xlsx');
    const file = e.target.files?.[0];
    const budgetId = pendingImportBudgetId.current;
    e.target.value = ''; // allow re-selecting the same file later
    if (!file || !budgetId) return;

    setImportingBudgetId(budgetId);
    setMessage(null);
    let taskDone = false;
    longTask.start('Importing Budget Excel', `Reading ${file.name}…`);
    try {
      const buf = await file.arrayBuffer();
      longTask.step(8, 'Opening the workbook…');
      await new Promise((r) => setTimeout(r, 30)); // let the bar paint before the heavy parse
      const workbook = readWorkbook(buf, { cellDates: true });
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      const rawRows: any[] = XLSX.utils.sheet_to_json(sheet, { defval: '' });
      longTask.step(18, `Reading ${rawRows.length.toLocaleString()} rows…`);

      if (rawRows.length === 0) {
        setMessage({ type: 'error', text: 'The Excel file has no data rows.' });
        return;
      }

      const rows = rawRows.map((row) => {
        const mapped: Record<string, string> = {};
        for (const key of Object.keys(row)) {
          const normalized = normalizeHeader(key);
          let field = BUDGET_HEADER_MAP[normalized];
          if (!field && looksLikeReqQtyHeader(normalized)) field = 'req_qty';
          if (!field) continue;
          mapped[field] = DATE_FIELDS.has(field) ? excelCellToString(row[key]) : String(row[key] ?? '').trim();
        }
        return mapped;
      });

      // Also send the original file itself (base64) so the server can save it as-is —
      // the Admin can re-download/view exactly what was imported later.
      const fileBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve((reader.result as string).split(',')[1] || '');
        reader.onerror = () => reject(new Error('Could not read the Excel file'));
        reader.readAsDataURL(file);
      });

      longTask.step(28, 'Uploading…');
      longTask.creep(65);
      const body = {
        rows,
        file_base64: fileBase64,
        file_name: file.name,
        file_mimetype: file.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      };
      const res = await xhrJson(`/api/budgets/${budgetId}/import`, {
        method: 'POST',
        token,
        body,
        onUpload: (f) => {
          longTask.step(28 + f * 37, f < 1 ? `Uploading… ${Math.round(f * 100)}%` : undefined);
          if (f >= 1) longTask.creep(96, `Saving ${rows.length.toLocaleString()} rows on the server…`, rows.length * 4);
        }
      });
      const data = res.data;
      // Project names not in Projects: nothing saved yet — the Admin matches
      // them (ProjectMatchPopup.tsx) and the import runs again.
      if (res.status === 409 && Array.isArray(data?.needs_project_match)) {
        setProjectMatch({ budgetId, body, unknown: data.needs_project_match });
        return;
      }
      if (!res.ok) throw new Error(data.error || 'Import failed');
      await longTask.finish();
      taskDone = true;
      afterBudgetImport(data);
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Failed to import the Excel file.' });
    } finally {
      if (!taskDone) longTask.close();
      setImportingBudgetId(null);
      pendingImportBudgetId.current = null;
    }
  };

  // The same import again, with the Admin's project for each unknown name.
  const finishProjectMatch = async (map: Record<string, number | 'new'>) => {
    if (!projectMatch) return;
    setProjectMatchBusy(true);
    try {
      const res = await xhrJson(`/api/budgets/${projectMatch.budgetId}/import`, { method: 'POST', token, body: { ...projectMatch.body, project_map: map } });
      const data = res.data;
      if (res.status === 409 && Array.isArray(data?.needs_project_match)) {
        setProjectMatch({ ...projectMatch, unknown: data.needs_project_match });
        return;
      }
      if (!res.ok) throw new Error(data.error || 'Import failed');
      setProjectMatch(null);
      afterBudgetImport(data);
    } catch (err: any) {
      setProjectMatch(null);
      setMessage({ type: 'error', text: err.message || 'Failed to import the Excel file.' });
    } finally {
      setProjectMatchBusy(false);
    }
  };

  const afterBudgetImport = (data: any) => {
    {
      setMessage({
        type: 'success',
        text: `Imported ${data.items_inserted} new row(s)${
          data.items_replaced > 0 ? `, replaced ${data.items_replaced} existing row(s) matched by Project/MRF No/Description/Specification` : ''
        }. MPR No added: ${data.mpr_added} (already existed: ${data.mpr_already_existing}). Projects added: ${data.projects_added} (already existed: ${data.projects_already_existing}).${
          data.notice_draft && !canSee('notices') ? ' A draft notice about it is waiting in Notices for someone to publish.' : ''
        }`
      });
      // "<Budget> - MPR Updated up to <date>": check and publish it now.
      if (data.notice_draft && canSee('notices')) setBudgetNotice(data.notice_draft);
      fetchAllData();
    }
  };

  const triggerRateFileImport = () => {
    rateFileInputRef.current?.click();
  };

  // "Rate" sheet header -> field name
  const RATE_HEADER_MAP: Record<string, string> = {
    'materials name': 'materials_name',
    'unit': 'unit',
    'rate': 'rate',
    'specification': 'specification',
    'assigned person': 'assigned_person',
    'remarks': 'remarks'
  };

  // "Materials Category" sheet header -> field name (source header has a typo,
  // "Detials", which normalizeHeader still matches exactly as given)
  const CATEGORY_HEADER_MAP: Record<string, string> = {
    'sl no': 'sl_no',
    'head': 'head',
    'sub-1': 'sub1',
    'sub1': 'sub1',
    'sub-2': 'sub2',
    'sub2': 'sub2',
    'sub-3': 'sub3',
    'sub3': 'sub3',
    'detials': 'details',
    'details': 'details',
    'sector': 'sector'
  };

  const mapSheetRows = (rawRows: any[], headerMap: Record<string, string>) =>
    rawRows.map((row) => {
      const mapped: Record<string, string> = {};
      for (const key of Object.keys(row)) {
        const field = headerMap[normalizeHeader(key)];
        if (!field) continue;
        mapped[field] = excelCellToString(row[key]);
      }
      return mapped;
    });

  const handleRateFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const { readWorkbook } = await import('../lib/readWorkbook');
    const XLSX = await import('xlsx');
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-selecting the same file later
    if (!file) return;

    setImportingRateFile(true);
    setMessage(null);
    let taskDone = false;
    longTask.start('Importing Rate File', `Reading ${file.name}…`);
    try {
      const buf = await file.arrayBuffer();
      longTask.step(8, 'Opening the workbook…');
      await new Promise((r) => setTimeout(r, 30)); // let the bar paint before the heavy parse
      const workbook = readWorkbook(buf, { cellDates: true });
      longTask.step(18, 'Reading the Rate and Materials Category sheets…');

      const rateSheet = workbook.Sheets['Rate'];
      const categorySheet = workbook.Sheets['Materials Category'];
      if (!rateSheet && !categorySheet) {
        setMessage({
          type: 'error',
          text: 'Could not find a "Rate" or "Materials Category" sheet in this Excel file. Check the sheet tab names.'
        });
        return;
      }

      const rateRawRows: any[] = rateSheet ? XLSX.utils.sheet_to_json(rateSheet, { defval: '' }) : [];
      const categoryRawRows: any[] = categorySheet ? XLSX.utils.sheet_to_json(categorySheet, { defval: '' }) : [];

      const rate_rows = mapSheetRows(rateRawRows, RATE_HEADER_MAP);
      const category_rows = mapSheetRows(categoryRawRows, CATEGORY_HEADER_MAP);

      const fileBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve((reader.result as string).split(',')[1] || '');
        reader.onerror = () => reject(new Error('Could not read the Excel file'));
        reader.readAsDataURL(file);
      });

      longTask.step(28, 'Uploading…');
      longTask.creep(65);
      const res = await xhrJson('/api/rate-file/import', {
        method: 'POST',
        token,
        body: {
          rate_rows,
          category_rows,
          file_base64: fileBase64,
          file_name: file.name,
          file_mimetype: file.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        },
        onUpload: (f) => {
          longTask.step(28 + f * 37, f < 1 ? `Uploading… ${Math.round(f * 100)}%` : undefined);
          if (f >= 1) longTask.creep(96, `Saving ${(rate_rows.length + category_rows.length).toLocaleString()} rows on the server…`, (rate_rows.length + category_rows.length) * 2);
        }
      });
      const data = res.data;
      if (!res.ok) throw new Error(data.error || 'Import failed');
      await longTask.finish();
      taskDone = true;

      setMessage({
        type: 'success',
        text: `Rate File imported: ${data.rate_inserted} Rate row(s), ${data.category_inserted} Materials Category row(s). This replaced whatever was saved before.`
      });
      fetchRateFileSummary();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Failed to import the Rate file.' });
    } finally {
      if (!taskDone) longTask.close();
      setImportingRateFile(false);
    }
  };

  const openRangeModal = (budget: Budget) => {
    setRangeBudget(budget);
    setRangeFrom(budget.delivery_date_from || '');
    setRangeTo(budget.delivery_date_to || '');
    setRangeError('');
  };

  const closeRangeModal = () => {
    setRangeBudget(null);
    setRangeFrom('');
    setRangeTo('');
    setRangeError('');
  };

  const handleSaveDeliveryRange = async () => {
    if (!rangeBudget) return;
    if (rangeFrom && rangeTo && rangeFrom > rangeTo) {
      setRangeError('Delivery Date From must be on or before Delivery Date To.');
      return;
    }
    setSavingRange(true);
    setRangeError('');
    try {
      const res = await fetch(apiUrl(`/api/budgets/${rangeBudget.id}/delivery-range`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ delivery_date_from: rangeFrom || null, delivery_date_to: rangeTo || null })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save Delivery Date range');

      setBudgets((prev) =>
        prev.map((b) =>
          b.id === rangeBudget.id ? { ...b, delivery_date_from: rangeFrom || null, delivery_date_to: rangeTo || null } : b
        )
      );
      setMessage({ type: 'success', text: `Delivery Date range saved for "${rangeBudget.budget_name}".` });
      closeRangeModal();
    } catch (err: any) {
      setRangeError(err.message);
    } finally {
      setSavingRange(false);
    }
  };

  // --- Budget Submissions modal (manual unlock) ---

  const fetchBudgetSubmissions = async (budget: Budget) => {
    setLoadingSubmissions(true);
    try {
      const res = await fetch(apiUrl(`/api/budgets/${budget.id}/submissions`), {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.ok) setBudgetSubmissions(await res.json());
    } catch (err) {
      console.error('Failed to load Budget submissions', err);
    } finally {
      setLoadingSubmissions(false);
    }
  };

  const openSubmissionsModal = (budget: Budget) => {
    setSubmissionsBudget(budget);
    setBudgetSubmissions([]);
    fetchBudgetSubmissions(budget);
  };

  const closeSubmissionsModal = () => {
    setSubmissionsBudget(null);
    setBudgetSubmissions([]);
  };

  // Manual unlock: lifts this one user's Final Submit lock on this Budget, whether
  // or not they still have active entries under it (the automatic version — see
  // EntriesRoutes.ts unlockBudgetSubmissionIfEmpty — only fires once their entries
  // are all gone; this is the Admin's override for any other reason to reopen it).
  const handleUnlockSubmission = async (userId: number, job?: { id: number; no: string | null }) => {
    if (!submissionsBudget) return;
    if (
      !(await confirmDialog(
        job
          ? `Unlock Job ${job.no || job.id} for this user? They will be able to change that Job's entries again.`
          : 'Unlock this user\'s Final Submit on this Budget? They will be able to add new entries to it again.'
      ))
    )
      return;
    setUnlockingUserId(userId);
    try {
      const res = await fetch(apiUrl(`/api/budgets/${submissionsBudget.id}/submissions/${userId}${job ? `?job_id=${job.id}` : ''}`), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to unlock');
      setBudgetSubmissions((prev) =>
        prev.filter((s) => !(s.user_id === userId && (job ? s.kind === 'job' && s.job_id === job.id : s.kind !== 'job')))
      );
      setMessage({ type: 'success', text: 'Submission unlocked — this user can add entries to this Budget again.' });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Failed to unlock this submission.' });
    } finally {
      setUnlockingUserId(null);
    }
  };

  const handleViewBudget = async (budget: Budget) => {
    setViewingBudget(budget);
    setViewingBudgetItems([]);
    setLoadingBudgetItems(true);
    try {
      const res = await fetch(apiUrl(`/api/budgets/${budget.id}/items`), {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) throw new Error('Failed to load budget data');
      setViewingBudgetItems(await res.json());
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Failed to load budget data' });
    } finally {
      setLoadingBudgetItems(false);
    }
  };

  const handleDownloadBudgetFile = async (budgetId: number, fallbackName: string) => {
    try {
      const res = await fetch(apiUrl(`/api/budgets/${budgetId}/file`), {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to download the Excel file');
      }
      const disposition = res.headers.get('Content-Disposition') || '';
      const match = disposition.match(/filename="?([^"]+)"?/);
      const filename = match ? decodeURIComponent(match[1]) : `${fallbackName || 'budget'}.xlsx`;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message || 'Failed to download the Excel file' });
    }
  };

  // --- User Management Handlers ---
  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newUserFor === 'employee' ? !newUserEmployeeId || !newUserPassword.trim() : !newUserName.trim() || !newUserEmail.trim() || !newUserPassword.trim()) return;

    setCreatingUser(true);
    setMessage(null);
    try {
      const res = await fetch(apiUrl('/api/users'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          name: newUserName.trim(),
          email: newUserEmail.trim(),
          password: newUserPassword,
          role: newUserRole,
          ...(newUserFor === 'employee' ? { employee_id: Number(newUserEmployeeId) } : { non_employee_reason: newUserReason.trim() })
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create user');

      setNewUserEmployeeId('');
      setNewUserReason('');
      setEmployeesNoLogin(null);
      setNewUserName('');
      setNewUserEmail('');
      setNewUserPassword('');
      setNewUserRole('user');
      fetchAllData();
      setMessage({ type: 'success', text: `User "${data.name}" created successfully.` });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setCreatingUser(false);
    }
  };

  // --- Bulk Add Users Handlers ---
  const addBulkRow = () => setBulkRows((rows) => [...rows, { project_name: '', password: '' }]);

  const removeBulkRow = (idx: number) =>
    setBulkRows((rows) => (rows.length > 1 ? rows.filter((_, i) => i !== idx) : rows));

  const updateBulkRow = (idx: number, field: 'project_name' | 'password', value: string) =>
    setBulkRows((rows) => rows.map((r, i) => (i === idx ? { ...r, [field]: value } : r)));

  // Parses pasted rows (e.g. copied straight from Excel: Project Name, Password
  // columns) — accepts tab, comma, or multi-space separated values, one row per line.
  const handleParseBulkPaste = () => {
    const lines = bulkPasteText.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) return;
    const parsed = lines.map((line) => {
      const parts = line.split(/\t|,|\s{2,}/).map((p) => p.trim()).filter(Boolean);
      return { project_name: parts[0] || '', password: parts[1] || '' };
    });
    setBulkRows(parsed);
    setBulkPasteText('');
  };

  const triggerBulkUsersFileImport = () => bulkUsersFileInputRef.current?.click();

  // Reads an uploaded Excel/CSV (columns: SL, Project Name, Password — SL is
  // optional/ignored, header names are matched loosely so "Project" / "Password" /
  // "Pass" etc. still work) and fills the rows table below for review before Import.
  const handleBulkUsersFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const { readWorkbook } = await import('../lib/readWorkbook');
    const XLSX = await import('xlsx');
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-selecting the same file later
    if (!file) return;

    setMessage(null);
    longTask.start('Reading the users file', `Reading ${file.name}…`);
    try {
      const buf = await file.arrayBuffer();
      longTask.step(30, 'Opening the workbook…');
      await new Promise((r) => setTimeout(r, 30)); // let the bar paint before the parse
      const workbook = readWorkbook(buf, { cellDates: true });
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      const rawRows: any[] = XLSX.utils.sheet_to_json(sheet, { defval: '' });
      longTask.step(80, `Reading ${rawRows.length.toLocaleString()} rows…`);

      if (rawRows.length === 0) {
        longTask.close();
        setMessage({ type: 'error', text: 'The Excel file has no data rows.' });
        return;
      }

      const parsed = rawRows.map((row) => {
        let project_name = '';
        let password = '';
        for (const key of Object.keys(row)) {
          const normalized = normalizeHeader(key);
          const value = String(row[key] ?? '').trim();
          if (normalized.includes('project')) project_name = value;
          else if (normalized.includes('pass')) password = value;
        }
        return { project_name, password };
      }).filter((r) => r.project_name || r.password);

      if (parsed.length === 0) {
        longTask.close();
        setMessage({ type: 'error', text: 'Could not find "Project Name" / "Password" columns in that file.' });
        return;
      }

      setBulkRows(parsed);
      setBulkResult(null);
      await longTask.finish();
      setMessage({ type: 'success', text: `Loaded ${parsed.length} row(s) from the Excel file — review below, then click Import Users.` });
    } catch (err: any) {
      longTask.close();
      setMessage({ type: 'error', text: err.message || 'Failed to read the Excel file.' });
    }
  };

  const handleBulkImport = async () => {
    const rows = bulkRows
      .map((r, i) => ({ sl: i + 1, project_name: r.project_name.trim(), password: r.password }))
      .filter((r) => r.project_name || r.password);

    if (rows.length === 0) {
      setMessage({ type: 'error', text: 'Add at least one row (Project Name + Password) before importing.' });
      return;
    }

    setBulkImporting(true);
    setMessage(null);
    setBulkResult(null);
    longTask.start('Importing users', `Adding ${rows.length.toLocaleString()} user${rows.length === 1 ? '' : 's'}…`);
    longTask.creep(95, undefined, rows.length * 150);
    try {
      const res = await fetch(apiUrl('/api/users/bulk'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ rows })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Bulk import failed');
      await longTask.finish();

      setBulkResult({ created: data.created, skipped: data.skipped });
      setMessage({
        type: data.skipped_count > 0 ? 'error' : 'success',
        text: `Imported ${data.created_count} user${data.created_count === 1 ? '' : 's'}.` +
          (data.skipped_count > 0 ? ` ${data.skipped_count} row${data.skipped_count === 1 ? '' : 's'} skipped — see details below.` : '')
      });
      if (data.created_count > 0) {
        setBulkRows([{ project_name: '', password: '' }]);
        fetchAllData();
      }
    } catch (err: any) {
      longTask.close();
      setMessage({ type: 'error', text: err.message });
    } finally {
      setBulkImporting(false);
    }
  };

  const handleRoleChange = async (userId: number, newRole: 'admin' | 'user') => {
    try {
      const res = await fetch(apiUrl(`/api/users/${userId}/role`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ role: newRole })
      });
      if (res.ok) {
        fetchAllData();
        setMessage({ type: 'success', text: 'User role updated.' });
      }
    } catch (err) {
      console.error(err);
    }
  };

  // Toggle one of the per-user feature permissions — can_edit_delivery_date
  // (Delivery Date edit, ON by default), can_job_edit (the User Page's "Job Edit"
  // section, OFF by default), or can_use_attendance (the Remote Attendance card on
  // their own Dashboard, OFF by default). Sends only the one field that changed;
  // the server keeps the others at their current value.
  const handleFeaturePermissionToggle = async (
    userId: number,
    field:
      | 'can_edit_delivery_date'
      | 'can_job_edit'
      | 'can_use_attendance'
      | 'can_use_tracking'
      | 'can_view_leave_summary'
      // Superadmin-only, and only ever sent for a role='admin' target — the
      // server silently ignores it from anyone/anything else (see PUT
      // /api/users/:id/feature-permissions in UserManagement.ts).
      | 'can_grant_module_access',
    value: boolean
  ) => {
    try {
      const res = await fetch(apiUrl(`/api/users/${userId}/feature-permissions`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ [field]: value })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update permission');
      setUsers((prev) => prev.map((x) => (x.id === userId ? { ...x, [field]: value } : x)));
      fetchAllData();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    }
  };

  // Sets or clears the single Project a user/admin account is pinned to for
  // Remote Attendance (Admin Panel -> Users -> "Attend. Project", right next
  // to the can_use_attendance toggle). Reuses the same feature-permissions
  // endpoint as the toggles above — sending just this one field leaves every
  // other permission untouched. `projectId` is null to clear back to
  // unrestricted (falls back to whatever Projects the account can otherwise
  // see for Attendance).
  const handleAttendanceProjectChange = async (userId: number, projectId: number | null) => {
    try {
      const res = await fetch(apiUrl(`/api/users/${userId}/feature-permissions`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ attendance_project_id: projectId })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update attendance project');
      setUsers((prev) => prev.map((x) => (x.id === userId ? { ...x, attendance_project_id: projectId } : x)));
      fetchAllData();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    }
  };

  // Superadmin-only: grant/revoke a given Admin's ability to see the "Last Login
  // Location" column for other users (Admin Panel -> Users). OFF by default for
  // every Admin; a Superadmin always sees it regardless of this toggle.
  const handleLoginLocationAccessToggle = async (userId: number, value: boolean) => {
    try {
      const res = await fetch(apiUrl(`/api/users/${userId}/login-location-access`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ can_view_login_location: value })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update permission');
      setUsers((prev) => prev.map((x) => (x.id === userId ? { ...x, can_view_login_location: value } : x)));
      fetchAllData();
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    }
  };

  // Users module layers for this account (Module Access -> Users). No saved
  // layers = the defaults, which never include Block Account.
  // HR Operations layers (Module Access -> HR Operations), same rule.
  const hrOpsLayer = (key: PermissionLayerKey) => {
    if (user.role === 'superadmin') return true;
    const saved = user.module_permission_layers?.hr_operations;
    return saved && saved.length > 0 ? saved.includes(key) : !EXPLICIT_ONLY_LAYERS.includes(key);
  };
  // Exit / Offboarding -> Exit Report (the dashboards' links to it).
  const exitReportLayer = () => {
    if (user.role === 'superadmin') return true;
    const saved = user.module_permission_layers?.exit_offboarding;
    return saved && saved.length > 0 ? saved.includes('exit_report') : !EXPLICIT_ONLY_LAYERS.includes('exit_report');
  };
  // Bill Disbursement -> "Disbursement — pay / undo" ('read'). Without it
  // the page shows only Claim Report (an auditor's view).
  const canDisburse = (() => {
    if (user.role === 'superadmin') return true;
    const saved = user.module_permission_layers?.disbursement;
    return saved && saved.length > 0 ? saved.includes('read') : true;
  })();
  // Attendance Reports layers (Module Access -> Monthly Attendance Report).
  const attendanceReportsLayer = (key: PermissionLayerKey) => {
    if (user.role === 'superadmin') return true;
    const saved = user.module_permission_layers?.attendance_reports;
    return saved && saved.length > 0 ? saved.includes(key) : !EXPLICIT_ONLY_LAYERS.includes(key);
  };
  // Monthly Attendance Report: tap a day to give / fix In / Out (AttendanceEditPopup).
  const canEditAttendance = attendanceReportsLayer('attendance_edit');
  const [editAttendance, setEditAttendance] = useState<{ userId: number; userName: string; date: string } | null>(null);
  // Admin Panel -> Designations: the same rule as usersLayer (saved layers, else every non-explicit one).
  const designationsLayer = (key: PermissionLayerKey) => {
    if (user.role === 'superadmin') return true;
    const saved = user.module_permission_layers?.designations;
    return saved && saved.length > 0 ? saved.includes(key) : !EXPLICIT_ONLY_LAYERS.includes(key);
  };
  // MPR Edit Log: read (history, approvals) and the explicit-only mpr_followup.
  const editlogLayer = (key: PermissionLayerKey) => {
    if (user.role === 'superadmin') return true;
    const saved = user.module_permission_layers?.editlog;
    return saved && saved.length > 0 ? saved.includes(key) : !EXPLICIT_ONLY_LAYERS.includes(key);
  };
  // Employees module layers: "Set Division from Branch" changes people, so it needs Edit/Add.
  const employeesLayer = (key: PermissionLayerKey) => {
    if (user.role === 'superadmin') return true;
    const saved = user.module_permission_layers?.employees;
    return saved && saved.length > 0 ? saved.includes(key) : !EXPLICIT_ONLY_LAYERS.includes(key);
  };
  // Projects module layers: "merge_projects" is explicit-only.
  const projectsLayer = (key: PermissionLayerKey) => {
    if (user.role === 'superadmin') return true;
    const saved = user.module_permission_layers?.projects;
    return saved && saved.length > 0 ? saved.includes(key) : !EXPLICIT_ONLY_LAYERS.includes(key);
  };
  const usersLayer = (key: PermissionLayerKey) => {
    if (user.role === 'superadmin') return true;
    const saved = user.module_permission_layers?.users;
    return saved && saved.length > 0 ? saved.includes(key) : !EXPLICIT_ONLY_LAYERS.includes(key);
  };

  const handleDeleteUser = async (userId: number) => {
    if (!(await confirmDialog('Are you sure you want to delete this user?'))) return;
    try {
      const res = await fetch(apiUrl(`/api/users/${userId}`), {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete user');
      fetchAllData();
      setMessage({ type: 'success', text: 'User deleted.' });
    } catch (err: any) {
      // A login with records (attendance, claims…) is refused: say why and what to do instead.
      setMessage({ type: 'error', text: err.message });
    }
  };

  // A quick, memorable random password — 8 characters drawn from an
  // unambiguous set (no 0/O/1/l/I) so it's easy to read aloud or retype if the
  // Admin hands it to the user verbally instead of typing it in for them.
  const generateRandomPassword = () => {
    const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    let out = '';
    for (let i = 0; i < 8; i++) out += chars[Math.floor(Math.random() * chars.length)];
    setNewPasswordInput(out);
  };

  const handleResetPassword = async () => {
    if (!resettingPasswordFor) return;
    const pwBad = passwordProblem(newPasswordInput);
    if (pwBad) {
      setMessage({ type: 'error', text: pwBad });
      return;
    }
    setResettingPassword(true);
    try {
      const res = await fetch(apiUrl(`/api/users/${resettingPasswordFor.id}/reset-password`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ new_password: newPasswordInput })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to reset password');
      setMessage({ type: 'success', text: `Password reset for ${resettingPasswordFor.name}. Share the new password with them directly — it won't be shown again.` });
      setResettingPasswordFor(null);
      setNewPasswordInput('');
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setResettingPassword(false);
    }
  };

  // Change Login ID: saves whichever of email / username was changed.
  const handleChangeEmail = async () => {
    if (!changingEmailFor) return;
    const email = (newEmailInput || '').trim();
    const username = (newUsernameInput || '').trim();
    const emailChanged = email !== (changingEmailFor.email || '');
    const usernameChanged = username !== (changingEmailFor.username || '');
    if (!emailChanged && !usernameChanged) {
      setChangingEmailFor(null);
      return;
    }
    if (emailChanged && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setLoginIdError('Enter a valid email address.');
      return;
    }
    if (usernameChanged && !/^[A-Za-z0-9._-]{3,50}$/.test(username)) {
      setLoginIdError('Username: 3–50 letters, digits, dot (.), dash (-) or underscore (_) — no spaces or @.');
      return;
    }
    setChangingEmail(true);
    setLoginIdError('');
    const put = async (path: string, body: unknown) => {
      const res = await fetch(apiUrl(`/api/users/${changingEmailFor.id}/${path}`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to update Login ID');
    };
    try {
      if (usernameChanged) await put('username', { new_username: username });
      if (emailChanged) await put('email', { new_email: email });
      setMessage({ type: 'success', text: `Login ID updated for ${changingEmailFor.name}.` });
      setChangingEmailFor(null);
      setNewEmailInput('');
      setNewUsernameInput('');
      fetchAllData();
    } catch (err: any) {
      setLoginIdError(err.message);
      fetchAllData();
    } finally {
      setChangingEmail(false);
    }
  };

  // --- User <-> Project Permissions ---

  const projectIdsForUser = (userId: number) =>
    new Set(permissions.filter((p) => p.user_id === userId).map((p) => p.project_id));

  const openManageProjects = (u: User) => {
    setSelectedProjectIds(projectIdsForUser(u.id));
    setManagePermSearch('');
    setManagingUser(u);
  };

  const toggleSelectedProject = (projectId: number) => {
    setSelectedProjectIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };


  const handleSavePermissions = async () => {
    if (!managingUser) return;
    setSavingPermissions(true);
    try {
      const res = await fetch(apiUrl(`/api/users/${managingUser.id}/projects`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ project_ids: Array.from(selectedProjectIds) })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save project permissions');

      setManagingUser(null);
      fetchAllData();
      setMessage({ type: 'success', text: `Project access updated for ${managingUser.name}.` });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSavingPermissions(false);
    }
  };

  // --- Filtered Entries ---
  // Memoized: previously this ran on EVERY render of the whole Admin panel (a large,
  // multi-tab component), including renders triggered by typing in totally unrelated
  // inputs elsewhere on the page. Scoping recomputation to just these 6 dependencies
  // means unrelated keystrokes no longer re-filter (and, via stableOpenEntryHistory +
  // ReportRow below, no longer re-render) this whole entries table.
  // Typing in the Job No filter re-filters a moment later, so the box stays
  // responsive even with thousands of entries.
  const deferredFilterJobNo = React.useDeferredValue(filterJobNo);
  const [reportColFilters, setReportColFilters] = useState(EMPTY_REPORT_COLUMN_FILTERS);
  const deferredReportColFilters = React.useDeferredValue(reportColFilters);
  const setReportColFilter = (key: ReportColumnFilterKey, value: string) => setReportColFilters((f) => ({ ...f, [key]: value }));
  const hasReportColFilterText = Object.values(reportColFilters).some((v) => v.trim() !== '');
  const reportItemNameOptions = React.useMemo(
    () => [...new Set(entries.map((e) => String(e.item_name || '').trim()).filter(Boolean))].sort(),
    [entries]
  );
  // Column menus: values unticked per column (hidden rows), and the active sort.
  const [reportExcluded, setReportExcluded] = useState<Partial<Record<ReportMenuKey, string[]>>>({});
  const deferredReportExcluded = React.useDeferredValue(reportExcluded);
  const [reportSort, setReportSort] = useState<{ key: ReportMenuKey; dir: 'asc' | 'desc' } | null>(null);
  // MPR Entries report: rows still owed (default), rows received in full, or all.
  const [reportDeliveryView, setReportDeliveryView] = useState<'open' | 'received' | 'all'>('open');
  const [reportPicked, setReportPicked] = useState<Set<number>>(new Set());
  const [sendingToDispatch, setSendingToDispatch] = useState(false);
  const toggleReportPick = useStableCallback((id: number) =>
    setReportPicked((cur) => {
      const n = new Set(cur);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    })
  );
  // Optional columns turned off ("Columns" button) — remembered on this device.
  const [reportHidden, setReportHidden] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(REPORT_HIDDEN_STORAGE_KEY);
      const v = raw ? JSON.parse(raw) : null;
      return Array.isArray(v) ? v.filter((k) => typeof k === 'string') : REPORT_HIDDEN_DEFAULT;
    } catch {
      return REPORT_HIDDEN_DEFAULT;
    }
  });
  const reportHiddenSet = React.useMemo(() => new Set(reportHidden), [reportHidden]);
  const changeReportHidden = (next: string[]) => {
    setReportHidden(next);
    try {
      localStorage.setItem(REPORT_HIDDEN_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Storage blocked — the choice just isn't remembered.
    }
  };
  const reportSubsShown = !reportHiddenSet.has('sub1') || !reportHiddenSet.has('sub2') || !reportHiddenSet.has('sub3');
  const hasReportExcluded = Object.values(reportExcluded).some((v) => (v || []).length > 0);
  const hasReportColFilter = hasReportColFilterText || hasReportExcluded;
  const buildReportFilterCtx = (cols: typeof reportColFilters, jobNo: string, excluded: typeof reportExcluded): ReportFilterCtx => ({
    text: (Object.keys(cols) as ReportColumnFilterKey[])
      .filter((k) => k !== 'delivery_from' && k !== 'delivery_to' && cols[k].trim() !== '')
      .map((k) => [k, cols[k].trim().toLowerCase()] as const),
    from: cols.delivery_from,
    to: cols.delivery_to,
    jobNo,
    projectId: filterProjectId,
    start: filterStartDate,
    end: filterEndDate,
    budgetId: filterBudgetId,
    excluded: (Object.keys(excluded) as ReportMenuKey[]).filter((k) => (excluded[k] || []).length > 0).map((k) => [k, new Set(excluded[k])] as const),
    subsShown: reportSubsShown
  });
  const filteredEntries = React.useMemo(() => {
    const ctx = buildReportFilterCtx(deferredReportColFilters, deferredFilterJobNo, deferredReportExcluded);
    // A row the project has received in full moves to "Received" (Dispatch Material).
    const list = entries.filter(
      (ent) =>
        (reportDeliveryView === 'all' || (reportDeliveryView === 'received') === (ent.md_status === 'received')) && reportEntryPasses(ent, ctx)
    );
    if (!reportSort) return list;
    return list.sort((a, b) => compareReportEntries(a, b, reportSort.key, reportSort.dir, reportSubsShown));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, deferredReportColFilters, deferredReportExcluded, reportSort, reportSubsShown, deferredFilterJobNo, filterProjectId, filterStartDate, filterEndDate, filterBudgetId, reportDeliveryView]);
  // What a column's menu offers: its values among the rows every OTHER filter leaves.
  const reportMenuValues = (key: ReportMenuKey): string[] => {
    const ctx = buildReportFilterCtx(reportColFilters, filterJobNo, reportExcluded);
    const probe = entries.filter((ent) => reportEntryPasses(ent, ctx, key));
    const sample = new Map<string, Entry>();
    for (const ent of probe) {
      const v = reportCellValue(ent, key, reportSubsShown);
      if (!sample.has(v)) sample.set(v, ent);
    }
    // A hidden value no longer in the rows still gets listed (so it can be re-ticked).
    return [...sample.entries()]
      .sort((a, b) => compareReportEntries(a[1], b[1], key, 'asc', reportSubsShown))
      .map(([v]) => v);
  };

  // The report table shows one page at a time — mounting every entry at once
  // made the Reports tab slow. Excel export still takes every matching entry.
  const REPORT_PAGE_SIZES = [50, 100, 200, 500];
  const [reportPageSize, setReportPageSize] = useState(50);
  const [reportPage, setReportPage] = useState(1);
  const reportPageCount = Math.max(1, Math.ceil(filteredEntries.length / reportPageSize));
  useEffect(() => {
    setReportPage(1);
  }, [filteredEntries, reportPageSize]);
  const pagedEntries = React.useMemo(
    () => filteredEntries.slice((reportPage - 1) * reportPageSize, reportPage * reportPageSize),
    [filteredEntries, reportPage, reportPageSize]
  );
  // Footer totals over every matching entry (all pages), not just this page.
  const reportTotals = React.useMemo(() => {
    let qty = 0;
    let amount = 0;
    for (const ent of filteredEntries) {
      const q = Number(ent.requisitioned_qty ?? parseFloat(String(ent.req_qty || '')));
      if (Number.isFinite(q)) qty += q;
      if (ent.matched_rate != null) amount += Number(ent.computed_amount ?? 0) || 0;
    }
    return { qty, amount };
  }, [filteredEntries]);

  const stableOpenEntryHistory = useStableCallback(openEntryHistory);
  // Delivery Status cell -> that row's dispatch / receive timeline.
  const [deliveryTimelineId, setDeliveryTimelineId] = useState<number | null>(null);
  const stableOpenDelivery = useStableCallback((id: number) => setDeliveryTimelineId(id));
  const stableDeleteEntry = useStableCallback(handleDeleteEntry);
  const stableEditReportEntry = useStableCallback(openReportEdit);
  const stablePermanentDeleteReportEntry = useStableCallback(handlePermanentDeleteReportEntry);
  // PEPM Reports permission layers for this account (Module Access ->
  // Reports). No saved layers = everything except Permanent Delete, the same
  // default the server applies (requireModuleLayer).
  const reportLayer = (key: PermissionLayerKey) => {
    if (user.role === 'superadmin') return true;
    const saved = user.module_permission_layers?.reports;
    return saved && saved.length > 0 ? saved.includes(key) : !EXPLICIT_ONLY_LAYERS.includes(key);
  };
  const reportCan = React.useMemo(
    () => ({
      read: reportLayer('read'),
      edit: reportLayer('edit_add'),
      trash: reportLayer('delete_trash'),
      permanent: reportLayer('permanent_delete'),
      // Budget Submission Status — its own tick in Module Access -> Reports.
      submission: reportLayer('submission_status'),
      // Dispatch Material (Purchase) — its own tick too.
      dispatch: reportLayer('dispatch_material'),
      // P.O Import — its own tick too (MprPoImport.tsx).
      poImport: reportLayer('po_import'),
      // Undelivered MPR & Close short — its own tick too (MprUndelivered.tsx).
      closeShort: reportLayer('close_short')
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [user.role, user.module_permission_layers]
  );

  // --- Approved Projects / MPR Numbers lists ---
  // These are imported straight from Excel and can run into the hundreds, so by
  // default only a capped number renders (search narrows it; "Show all" opts in to
  // the full list) instead of always mounting every single row at once.
  const LIST_PAGE_SIZE = 30;

  const isArchived = (x: any) => !!Number(x?.is_archived);
  const activeProjects = React.useMemo(() => projects.filter((p) => !isArchived(p)), [projects]);
  const projectBranchCounts = React.useMemo(
    () => ({
      all: activeProjects.length,
      head_office: activeProjects.filter((p) => p.linked_branch_type === 'head_office').length,
      project_site: activeProjects.filter((p) => p.linked_branch_type === 'project_site').length,
      none: activeProjects.filter((p) => !p.linked_branch_id).length,
      archived: projects.filter((p) => isArchived(p)).length
    }),
    [projects, activeProjects]
  );
  const visibleProjects = React.useMemo(() => {
    const q = projectListSearch.trim().toLowerCase();
    const byBranch =
      projectBranchFilter === 'archived'
        ? projects.filter((p) => isArchived(p))
        : projectBranchFilter === 'all'
          ? activeProjects
          : activeProjects.filter((p) => (projectBranchFilter === 'none' ? !p.linked_branch_id : p.linked_branch_type === projectBranchFilter));
    const filtered = q ? byBranch.filter((p) => p.project_name.toLowerCase().includes(q)) : byBranch;
    return showAllProjects || q ? filtered : filtered.slice(0, LIST_PAGE_SIZE);
  }, [projects, activeProjects, projectListSearch, showAllProjects, projectBranchFilter]);

  const activeBranches = React.useMemo(() => (branches as any[]).filter((b) => !isArchived(b)), [branches]);
  const branchCounts = React.useMemo(
    () => ({
      active: activeBranches.length,
      head_office: activeBranches.filter((b) => b.branch_type === 'head_office').length,
      project_site: activeBranches.filter((b) => b.branch_type !== 'head_office').length,
      no_project: activeBranches.filter((b) => !b.project_id).length,
      archived: (branches as any[]).filter((b) => isArchived(b)).length
    }),
    [branches, activeBranches]
  );
  const visibleBranches = React.useMemo(() => {
    const q = branchListSearch.trim().toLowerCase();
    const bySlice =
      branchListFilter === 'archived'
        ? (branches as any[]).filter((b) => isArchived(b))
        : branchListFilter === 'active'
          ? activeBranches
          : activeBranches.filter((b) =>
              branchListFilter === 'no_project' ? !b.project_id : branchListFilter === 'head_office' ? b.branch_type === 'head_office' : b.branch_type !== 'head_office'
            );
    const filtered = q ? bySlice.filter((b) => b.branch_name.toLowerCase().includes(q)) : bySlice;
    return showAllBranches || q ? filtered : filtered.slice(0, LIST_PAGE_SIZE);
  }, [branches, activeBranches, branchListSearch, showAllBranches, branchListFilter]);

  const visibleMprNumbers = React.useMemo(() => {
    const q = mprListSearch.trim().toLowerCase();
    const filtered = q ? mprNumbers.filter((m) => m.mpr_no.toLowerCase().includes(q)) : mprNumbers;
    return showAllMprs || q ? filtered : filtered.slice(0, LIST_PAGE_SIZE);
  }, [mprNumbers, mprListSearch, showAllMprs]);

  // --- Export filtered entries to Excel (.xlsx) ---
  // Two groups of columns, kept together rather than interleaved:
  // 1. Entry-specific columns (things that only exist because a Job/MPR was entered —
  //    not part of the original imported sheet) — placed first.
  // 2. The original imported Budget Excel's own columns, in the EXACT same header text
  //    and order as that template (see BUDGET_HEADER_MAP above / schema.sql comment):
  //    Sl.No. | Project Name | Req. No. | MRF No | Date | Description of Materials |
  //    Unit | Specification | Req. Qty | Purchase Order Qty | Received Qty |
  //    Balance Qty | Entry User | Aproved Date | App. User | Site Sup. Date
  // Project Name / MRF No / Description of Materials come from the entry's own fields
  // (always present) rather than the joined budget_items row, so they still show even
  // for an older entry that predates the Budget feature or doesn't have a matching
  // budget_items row — every other original column comes from that joined row and is
  // blank when there's no match, which is accurate (that import data doesn't exist).
  // Reports tab: the MPR Entries report or the per-Project Budget
  // Submission Status (BudgetSubmissionReport).
  const [reportViewPicked, setReportView] = useState<'entries' | 'submission' | 'dispatch' | 'po_import' | 'undelivered'>('entries');
  // The reports this account may open, in page order; a view it can't open
  // falls back to the first one it can.
  const reportViews = ([
    ['entries', 'MPR Entries Report', reportCan.read],
    ['submission', 'Budget Submission Status', reportCan.submission],
    ['dispatch', 'Dispatch Material', reportCan.dispatch],
    ['po_import', 'P.O Import', reportCan.poImport],
    ['undelivered', 'Undelivered MPR', reportCan.closeShort]
  ] as const).filter(([, , ok]) => ok);
  const reportView = reportViews.some(([k]) => k === reportViewPicked) ? reportViewPicked : reportViews[0]?.[0] || 'entries';

  // A header cell: the label plus its sort/filter menu.
  const reportHeaderCell = (key: ReportMenuKey, label: string, align: 'left' | 'right' | 'center') => (
    <th key={key} className="px-1.5 py-2 border border-slate-200 font-semibold text-slate-700 align-bottom">
      <div className={`flex items-center gap-1 ${align === 'right' ? 'justify-end' : align === 'center' ? 'justify-center' : 'justify-start'}`}>
        <span className="truncate">{label}</span>
        <ColumnFilterMenu
          plain
          label={label}
          getValues={() => reportMenuValues(key)}
          excluded={reportExcluded[key] || []}
          sortDir={reportSort?.key === key ? reportSort.dir : null}
          onSort={(dir) => setReportSort(dir ? { key, dir } : null)}
          onChange={(ex) => setReportExcluded((prev) => ({ ...prev, [key]: ex }))}
        />
      </div>
    </th>
  );
  const reportFilterInput = (key: ReportColumnFilterKey, label: string) => (
    <th key={key} className="px-1.5 py-1 border border-slate-200 bg-white">
      <input type="text" aria-label={`Filter ${label}`} value={reportColFilters[key]} onChange={(e) => setReportColFilter(key, e.target.value)} placeholder="Filter..." className="w-full min-w-0 px-1.5 py-1 bg-white border border-slate-300 rounded text-slate-700 text-[10px] font-normal focus:ring-1 focus:ring-blue-600 focus:border-blue-600 focus:outline-none placeholder-slate-400" />
    </th>
  );
  // Columns on screen, in order — drives the widths and the footer spans.
  const reportVisibleCols = REPORT_COL_WIDTHS.filter((c) => !reportHiddenSet.has(c.key) && (c.key !== 'pick' || reportCan.dispatch));
  // Purchase: rows ticked in the report, to send to Dispatch Material.
  const pickCol = reportCan.dispatch ? 1 : 0;
  const pickableIds = pagedEntries.filter((e) => !e.md_queued_at && e.md_status !== 'received').map((e) => e.id);
  const allPagePicked = pickableIds.length > 0 && pickableIds.every((id) => reportPicked.has(id));
  const sendToDispatch = async () => {
    const ids = [...reportPicked];
    if (!ids.length) return;
    setSendingToDispatch(true);
    try {
      const res = await fetch(apiUrl('/api/mpr-dispatch/queue'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ entryIds: ids })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not send to Dispatch Material');
      // Re-read so only the rows the server took show as sent.
      void fetchAllData();
      setReportPicked(new Set());
      setMessage({
        type: 'success',
        text: `${data.added} MPR row${data.added === 1 ? '' : 's'} sent to Dispatch Material.${data.already ? ` ${data.already} already there.` : ''}${data.received ? ` ${data.received} already received.` : ''}`
      });
    } catch (err: any) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSendingToDispatch(false);
    }
  };
  const reportWidthTotal = reportVisibleCols.reduce((n, c) => n + c.w, 0);

  const handleDownloadExcel = async () => {
    const XLSX = await import('xlsx');
    const rows = filteredEntries.map((ent) => ({
      'Job No': ent.job_no,
      'Job Name': ent.job_name,
      'Project Name': ent.project_name,
      'MPR No': ent.mpr_no,
      'Description of Material': ent.item_name,
      Specification: ent.specification || '',
      Qty: reportQty(ent),
      'Delivery Date': formatDate(ent.delivery_date),
      'Delivery Status': mdStatusLabel(ent.md_status),
      'P.O No': ent.po_numbers || '',
      'Qty Sent': Number(ent.md_dispatched_qty || 0),
      'Qty Received': Number(ent.md_received_qty || 0),
      'Received On': ent.md_received_date ? formatDate(ent.md_received_date) : '',
      Rate: ent.matched_rate != null ? Number(ent.matched_rate) : '',
      Amount: ent.matched_rate != null ? Number(ent.computed_amount ?? 0) : '',
      'Entry Date': ent.entry_date,
      'Job Duration': ent.job_duration,
      Head: ent.category_head || '',
      'Sub-1': ent.category_sub1 || '',
      'Sub-2': ent.category_sub2 || '',
      'Sub-3': ent.category_sub3 || '',
      Sector: ent.category_sector || '',
      'Logged By': ent.user_name || 'User',
      Budget: ent.budget_name || '—',
      'Sl.No.': ent.bi_sl_no || '',
      'Req. No.': ent.bi_req_no || '',
      Date: ent.bi_item_date || '',
      Unit: ent.unit || '',
      'Req. Qty': ent.req_qty || '',
      'Purchase Order Qty': ent.po_qty || '',
      'Received Qty': ent.received_qty || '',
      'Balance Qty': ent.balance_qty || '',
      'Entry User': ent.bi_entry_user || '',
      'Aproved Date': ent.bi_approved_date || '',
      'App. User': ent.bi_app_user || '',
      'Site Sup. Date': ent.site_sup_date || ''
    }));

    const worksheet = XLSX.utils.json_to_sheet(rows);
    worksheet['!cols'] = new Array(Object.keys(rows[0] || {}).length || 1).fill({ wch: 16 });
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'MPR Entries');
    void saveWorkbookCrossPlatform(workbook, `MPR_Report_${todayDateOnlyString()}.xlsx`);
  };

  // --- Export a Budget's raw imported sheet (every column, every row) to Excel ---
  const handleDownloadBudgetItemsExcel = async (budget: Budget, items: BudgetItem[]) => {
    const XLSX = await import('xlsx');
    const rows = items.map((it) => ({
      'Sl.No.': it.sl_no || '',
      'Project Name': it.project_name || '',
      'Req. No.': it.req_no || '',
      'MRF No': it.mrf_no || '',
      Date: it.item_date || '',
      'Description of Materials': it.description || '',
      Unit: it.unit || '',
      Specification: it.specification || '',
      'Req. Qty': it.req_qty || '',
      'Purchase Order Qty': it.po_qty || '',
      'Received Qty': it.received_qty || '',
      'Balance Qty': it.balance_qty || '',
      'Entry User': it.entry_user || '',
      'Aproved Date': it.approved_date || '',
      'App. User': it.app_user || '',
      'Site Sup. Date': it.site_sup_date || ''
    }));
    const worksheet = XLSX.utils.json_to_sheet(rows);
    worksheet['!cols'] = new Array(16).fill({ wch: 16 });
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Budget Items');
    void saveWorkbookCrossPlatform(workbook, `${budget.budget_name.replace(/[^\w\- ]+/g, '')}_ImportedSheet.xlsx`);
  };

  return (
    <div className="w-full px-4 sm:px-6 lg:px-8 pt-3 pb-8 space-y-4 min-h-[calc(100vh-4rem)] text-slate-900">
      {/* Where this page sits in the menu — web only, same as every
          Self Service page's breadcrumb. */}
      {!Capacitor.isNativePlatform() && !adminPhone && ADMIN_TAB_PATH[activeTab] && (
        <div className="-mb-2">
          <ModulePath path={ADMIN_TAB_PATH[activeTab]} />
        </div>
      )}
      {/* Welcome greeting — plain text straight on the page background (no
          banner card): a small "Hi, Name" line in the accent colour, a large
          heading, and the overview line under it. Only on the Admin
          Dashboard and HR Analytics — every other Admin Panel page goes
          straight to its own content, web and mobile. */}
      {(activeTab === 'dashboard' || activeTab === 'hr_analytics') && (
      <div className="pt-1 pb-1">
        <p className="text-sm font-semibold" style={{ color: 'var(--g-accent)' }}>Hi {user.name.split(' ')[0]},</p>
        <h3 className="mt-0.5 text-2xl sm:text-[32px] sm:leading-tight font-bold tracking-tight text-slate-900">Welcome back!</h3>
        <p className="mt-1 text-sm text-slate-500">
          {isSuperAdmin
            ? "Here's your full overview — projects, reports, users, and every admin module."
            : "Here's your overview for the modules you've been granted access to."}
        </p>
      </div>
      )}

      {visibleModules.length === 0 && activeTab !== 'dashboard' && (
        <div className="p-6 rounded-xl border border-amber-200 bg-amber-50 text-amber-800 text-sm">
          Your Superadmin hasn't granted you access to any Admin Panel section yet. Please contact them.
        </div>
      )}

      {message && (
        <div className={`p-4 rounded-xl border flex items-center justify-between text-sm ${
          message.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-800'
        }`}>
          <span>{message.text}</span>
          <button onClick={() => setMessage(null)} className="text-xs underline opacity-70 hover:opacity-100">Dismiss</button>
        </div>
      )}

      {/* TAB 0: DASHBOARD — role admin/superadmin, or a granted 'admin_dashboard' module (see canSeeDashboard above) */}
      {activeTab === 'dashboard' && canSeeDashboard && (
        <AdminDashboard
          token={token}
          user={user}
          onNavigate={(tab) => {
            if (tab === 'companies' || tab === 'devices' || tab === 'active_users' || tab === 'chat_data' || tab === 'permanent_delete_log' ? isSuperAdmin : canSee(tab as AdminModuleKey)) setActiveTab(tab as any);
          }}
        />
      )}

      {/* TAB 1: REPORTS */}
      {activeTab === 'reports' && reportViews.length > 1 && (
        <div className="flex items-center gap-1.5 rounded-full bg-slate-100 p-1.5 text-xs font-semibold w-fit mb-6 max-w-full overflow-x-auto">
          {reportViews.map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setReportView(key)}
              className={`px-4 py-2 rounded-full transition-colors ${reportView === key ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {activeTab === 'reports' && reportViews.length === 0 && (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-sm text-slate-500 shadow-sm">
          You don't have Read access to Reports. Ask your Superadmin to tick "Read Only" for Reports in Module Access.
        </div>
      )}

      {/* Each report shows only with its own tick: MPR Entries needs Read Only,
          Budget Submission Status needs Budget Submission Status. */}
      {activeTab === 'reports' && reportView === 'submission' && (
        <BudgetSubmissionReport token={token} budgets={budgets} />
      )}

      {activeTab === 'reports' && reportView === 'dispatch' && <MprDispatchMaterial token={token} />}
      {activeTab === 'reports' && reportView === 'undelivered' && reportCan.closeShort && <MprUndelivered token={token} projects={projects} />}
      {activeTab === 'reports' && reportView === 'po_import' && reportCan.poImport && <MprPoImport token={token} onImported={() => void loadShared(['entries'])} />}

      {activeTab === 'reports' && reportCan.read && reportView === 'entries' && (
        <div className="space-y-6">
          {/* Filters Bar */}
          <PhoneSheet label="Filters" kind="filter" foldKey="pepm_entries_report" title="Filter Entries Report" closeOnApply activeCount={[filterJobNo, filterProjectId, filterBudgetId, filterStartDate, filterEndDate].filter(Boolean).length}>
          <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
            <h3 className="text-sm font-bold text-slate-900 mb-4 flex items-center gap-2">
              <Filter className="w-4 h-4 text-blue-600" /> Filter Entries Report
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1">Job No</label>
                <input
                  type="text"
                  value={filterJobNo}
                  onChange={(e) => setFilterJobNo(e.target.value)}
                  placeholder="e.g. JOB-9901"
                  className="block w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1">Project Name</label>
                <SearchSelect
                  value={filterProjectId}
                  onChange={(e) => setFilterProjectId(e.target.value)}
                  className="block w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="">All Projects</option>
                  {projects.map(p => (
                    <option key={p.id} value={p.id}>{p.project_name}</option>
                  ))}
                </SearchSelect>
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1">Budget</label>
                <SearchSelect
                  value={filterBudgetId}
                  onChange={(e) => setFilterBudgetId(e.target.value)}
                  className="block w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="">All Budgets</option>
                  {budgets.map(b => (
                    <option key={b.id} value={b.id}>{b.budget_name}</option>
                  ))}
                </SearchSelect>
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1">Start Date</label>
                <input
                  type="date"
                  value={filterStartDate}
                  onChange={(e) => setFilterStartDate(e.target.value)}
                  className="block w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1">End Date</label>
                <input
                  type="date"
                  value={filterEndDate}
                  onChange={(e) => setFilterEndDate(e.target.value)}
                  className="block w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>

            {(filterJobNo || filterProjectId || filterStartDate || filterEndDate || filterBudgetId || hasReportColFilter || reportSort) && (
              <div className="mt-4 flex justify-end">
                <button
                  onClick={() => { setFilterJobNo(''); setFilterProjectId(''); setFilterStartDate(''); setFilterEndDate(''); setFilterBudgetId(''); setReportColFilters(EMPTY_REPORT_COLUMN_FILTERS); setReportExcluded({}); setReportSort(null); }}
                  className="text-xs text-blue-600 hover:underline font-medium"
                >
                  Clear Filters
                </button>
              </div>
            )}
          </div>
          </PhoneSheet>

          {/* Entries Report Table */}
          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
            <div className="p-6 border-b border-slate-200 flex justify-between items-center gap-3 flex-wrap">
              <div>
                <h3 className="text-lg font-bold text-slate-900">All MPR Entries Report</h3>
                <p className="text-xs text-slate-500">
                  {sharedBusy.has('entries') ? (
                    <span className="inline-flex items-center gap-1.5 text-blue-600 font-medium">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" /> {entries.length ? 'Refreshing entries…' : 'Loading entries…'}
                    </span>
                  ) : (
                    <>Showing {filteredEntries.length} matching records</>
                  )}
                </p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
              {/* Rows the project has received in full move out to "Received". */}
              <div className="inline-flex rounded-xl bg-slate-100 p-1" role="group" aria-label="Delivery">
                {([['open', 'Open'], ['received', 'Received'], ['all', 'All']] as const).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setReportDeliveryView(k)}
                    title={k === 'open' ? 'Rows not yet fully received by the project' : k === 'received' ? 'Rows the project has received in full' : 'Every row'}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold ${reportDeliveryView === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {reportCan.dispatch && (
                <button
                  type="button"
                  onClick={() => void sendToDispatch()}
                  disabled={!reportPicked.size || sendingToDispatch}
                  title="Tick MPR rows below (filter first), then send them to Dispatch Material"
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {sendingToDispatch ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Truck className="w-3.5 h-3.5" />}
                  Send to Dispatch{reportPicked.size ? ` (${reportPicked.size})` : ''}
                </button>
              )}
              <ColumnToggleMenu plain options={REPORT_OPTIONAL_COLS} hidden={reportHidden} onChange={changeReportHidden} />
              <button
                onClick={handleDownloadExcel}
                disabled={filteredEntries.length === 0}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl transition-colors shadow-2xs disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Download className="w-3.5 h-3.5" />
                Download Excel
              </button>
              </div>
            </div>

            <div className="overflow-auto max-h-[75vh]">
              <table className="w-full min-w-[1280px] table-fixed border-collapse text-[11px] leading-snug">
                <colgroup>
                  {reportVisibleCols.map((c) => (
                    <col key={c.key} style={{ width: `${((c.w / reportWidthTotal) * 100).toFixed(2)}%` }} />
                  ))}
                </colgroup>
                <thead className="sticky top-0 z-10 bg-blue-50">
                  <tr>
                    {pickCol > 0 && (
                      <th className="px-1 py-2 border border-slate-200 align-bottom text-center">
                        <input
                          type="checkbox"
                          checked={allPagePicked}
                          disabled={!pickableIds.length}
                          onChange={() =>
                            setReportPicked((cur) => {
                              const n = new Set(cur);
                              for (const id of pickableIds) {
                                if (allPagePicked) n.delete(id);
                                else n.add(id);
                              }
                              return n;
                            })
                          }
                          aria-label={allPagePicked ? 'Untick this page' : 'Tick every row on this page'}
                          title={allPagePicked ? 'Untick this page' : 'Tick every row on this page'}
                        />
                      </th>
                    )}
                    <th className="px-1.5 py-2 border border-slate-200 font-semibold text-slate-700 align-bottom text-right">Sl</th>
                    {reportHeaderCell('job_no', 'Job No', 'left')}
                    {reportHeaderCell('job_name', 'Job Name', 'left')}
                    {reportHeaderCell('project_name', 'Project Name', 'left')}
                    {reportHeaderCell('mpr_no', 'MPR No', 'left')}
                    {reportHeaderCell('item_name', 'Description of Material', 'left')}
                    {reportHeaderCell('specification', 'Specification', 'left')}
                    {reportHeaderCell('qty', 'Qty', 'right')}
                    {reportHeaderCell('delivery_date', 'Delivery Date', 'left')}
                    {reportHeaderCell('md_status', 'Delivery Status', 'left')}
                    {reportHeaderCell('rate', 'Rate', 'right')}
                    {reportHeaderCell('amount', 'Amount', 'right')}
                    {reportHeaderCell('entry_date', 'Entry Date', 'left')}
                    {!reportHiddenSet.has('job_duration') && reportHeaderCell('job_duration', 'Duration', 'center')}
                    {reportHeaderCell('category', 'Category / Sector', 'left')}
                    {!reportHiddenSet.has('sub1') && reportHeaderCell('sub1', 'Sub-1', 'left')}
                    {!reportHiddenSet.has('sub2') && reportHeaderCell('sub2', 'Sub-2', 'left')}
                    {!reportHiddenSet.has('sub3') && reportHeaderCell('sub3', 'Sub-3', 'left')}
                    {!reportHiddenSet.has('logged_by') && reportHeaderCell('logged_by', 'Logged By', 'left')}
                    {!reportHiddenSet.has('budget') && reportHeaderCell('budget', 'Budget', 'left')}
                    <th className="px-1.5 py-2 border border-slate-200 font-semibold text-slate-700 align-bottom text-center">Actions</th>
                  </tr>
                  <tr>
                    {pickCol > 0 && <th className="px-1 py-1 border border-slate-200 bg-white"></th>}
                    <th className="px-1.5 py-1 border border-slate-200 bg-white"></th>
                    {reportFilterInput('job_no', 'Job No')}
                    {reportFilterInput('job_name', 'Job Name')}
                    {reportFilterInput('project_name', 'Project Name')}
                    {reportFilterInput('mpr_no', 'MPR No')}
                    <th className="px-1.5 py-1 border border-slate-200 bg-white">
                      <Combobox
                        free
                        ariaLabel="Filter Description of Material"
                        value={reportColFilters.item_name}
                        onChange={(v) => setReportColFilter('item_name', v)}
                        options={reportItemNameOptions}
                        placeholder="Type or select..."
                        className="w-full min-w-0 px-1.5 py-1 bg-white border border-slate-300 rounded text-slate-700 text-[10px] font-normal focus:ring-1 focus:ring-blue-600 focus:border-blue-600 focus:outline-none placeholder-slate-400"
                      />
                    </th>
                    {reportFilterInput('specification', 'Specification')}
                    {reportFilterInput('qty', 'Qty')}
                    <th className="px-1.5 py-1 border border-slate-200 bg-white">
                      <div className="flex flex-col gap-0.5">
                        <input type="date" aria-label="Delivery Date from" title="From" value={reportColFilters.delivery_from} onChange={(e) => setReportColFilter('delivery_from', e.target.value)} className="w-full min-w-0 px-1.5 py-1 bg-white border border-slate-300 rounded text-slate-700 text-[10px] font-normal focus:ring-1 focus:ring-blue-600 focus:border-blue-600 focus:outline-none placeholder-slate-400" />
                        <input type="date" aria-label="Delivery Date to" title="To" value={reportColFilters.delivery_to} onChange={(e) => setReportColFilter('delivery_to', e.target.value)} className="w-full min-w-0 px-1.5 py-1 bg-white border border-slate-300 rounded text-slate-700 text-[10px] font-normal focus:ring-1 focus:ring-blue-600 focus:border-blue-600 focus:outline-none placeholder-slate-400" />
                      </div>
                    </th>
                    <th className="px-1.5 py-1 border border-slate-200 bg-white text-[10px] font-normal text-slate-400">Use ⋮ to show / hide</th>
                    {reportFilterInput('rate', 'Rate')}
                    {reportFilterInput('amount', 'Amount')}
                    {reportFilterInput('entry_date', 'Entry Date')}
                    {!reportHiddenSet.has('job_duration') && reportFilterInput('job_duration', 'Duration')}
                    {reportFilterInput('category', 'Category')}
                    {!reportHiddenSet.has('sub1') && reportFilterInput('sub1', 'Sub-1')}
                    {!reportHiddenSet.has('sub2') && reportFilterInput('sub2', 'Sub-2')}
                    {!reportHiddenSet.has('sub3') && reportFilterInput('sub3', 'Sub-3')}
                    {!reportHiddenSet.has('logged_by') && reportFilterInput('logged_by', 'Logged By')}
                    {!reportHiddenSet.has('budget') && reportFilterInput('budget', 'Budget')}
                    <th className="px-1.5 py-1 border border-slate-200 bg-white text-center">
                      {(hasReportColFilter || reportSort) && (
                        <button type="button" onClick={() => { setReportColFilters(EMPTY_REPORT_COLUMN_FILTERS); setReportExcluded({}); setReportSort(null); }} className="text-[10px] font-semibold text-blue-600 hover:text-blue-800">
                          Clear
                        </button>
                      )}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filteredEntries.length === 0 && entries.length === 0 && sharedBusy.has('entries') ? (
                    // The first load of every PEPM entry can take a few seconds:
                    // skeleton rows in the table's own columns, so it reads as
                    // "data on its way", not "the data is gone".
                    Array.from({ length: 10 }, (_, r) => (
                      <tr key={`sk-${r}`} aria-hidden="true">
                        {reportVisibleCols.map((c, j) => (
                          <td key={c.key} className="px-1.5 py-2.5 border border-slate-200">
                            <div
                              className="h-2.5 rounded-full bg-slate-200/80 animate-pulse"
                              style={{ width: `${j < 2 ? 70 : 45 + ((r * 7 + j * 13) % 50)}%`, animationDelay: `${(r % 5) * 120}ms` }}
                            />
                          </td>
                        ))}
                      </tr>
                    ))
                  ) : filteredEntries.length === 0 ? (
                    <tr>
                      <td colSpan={reportVisibleCols.length} className="px-6 py-12 text-center text-slate-400 border border-slate-200">
                        {entries.length === 0 && sharedFailed.has('entries') ? (
                          <span className="inline-flex flex-col items-center gap-2 text-rose-600">
                            <span className="text-sm font-medium">Could not load the MPR entries.</span>
                            <button type="button" onClick={() => void loadShared(['entries'])} className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold">
                              Try again
                            </button>
                          </span>
                        ) : (
                          'No entries found matching the filter criteria.'
                        )}
                      </td>
                    </tr>
                  ) : (
                    pagedEntries.map((ent, i) => (
                      <ReportRow
                        key={ent.id}
                        sl={(reportPage - 1) * reportPageSize + i + 1}
                        ent={ent}
                        onOpenHistory={stableOpenEntryHistory}
                        onOpenDelivery={stableOpenDelivery}
                        onDelete={stableDeleteEntry}
                        onEdit={stableEditReportEntry}
                        onPermanentDelete={stablePermanentDeleteReportEntry}
                        can={reportCan}
                        deletingEntryId={deletingEntryId}
                        hidden={reportHiddenSet}
                        picked={reportPicked.has(ent.id)}
                        onPick={reportCan.dispatch ? toggleReportPick : undefined}
                      />
                    ))
                  )}
                </tbody>
                {filteredEntries.length > 0 && (
                  <tfoot className="sticky bottom-0 bg-blue-50 font-semibold text-slate-800">
                    <tr>
                      <td colSpan={7 + pickCol} className="px-2 py-2 border border-slate-200">
                        Total <span className="font-normal text-slate-500">({filteredEntries.length} matching)</span>
                      </td>
                      <td className="px-2 py-2 border border-slate-200 text-right tabular-nums">{reportTotals.qty.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td>
                      {/* Delivery Date, Delivery Status, Rate */}
                      <td colSpan={3} className="px-2 py-2 border border-slate-200"></td>
                      <td className="px-2 py-2 border border-slate-200 text-right tabular-nums">{reportTotals.amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                      <td colSpan={Math.max(1, reportVisibleCols.length - 12 - pickCol)} className="px-2 py-2 border border-slate-200"></td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
            {filteredEntries.length > 0 && (
              <div className="px-6 py-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
                <div className="flex items-center gap-2">
                  <span>
                    {(reportPage - 1) * reportPageSize + 1}–{Math.min(reportPage * reportPageSize, filteredEntries.length)} of {filteredEntries.length}
                  </span>
                  <select
                    aria-label="Rows per page"
                    value={reportPageSize}
                    onChange={(e) => setReportPageSize(Number(e.target.value))}
                    className="px-2 py-1 bg-white border border-slate-200 rounded-lg"
                  >
                    {REPORT_PAGE_SIZES.map((n) => (
                      <option key={n} value={n}>
                        {n} / page
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setReportPage(1)}
                    disabled={reportPage === 1}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40"
                  >
                    « First
                  </button>
                  <button
                    type="button"
                    onClick={() => setReportPage((p) => Math.max(1, p - 1))}
                    disabled={reportPage === 1}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40"
                  >
                    ‹ Prev
                  </button>
                  <span className="px-2 font-semibold">
                    Page {reportPage} of {reportPageCount}
                  </span>
                  <button
                    type="button"
                    onClick={() => setReportPage((p) => Math.min(reportPageCount, p + 1))}
                    disabled={reportPage >= reportPageCount}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40"
                  >
                    Next ›
                  </button>
                  <button
                    type="button"
                    onClick={() => setReportPage(reportPageCount)}
                    disabled={reportPage >= reportPageCount}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40"
                  >
                    Last »
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Edit an entry from the MPR Entries Report (Reports -> Edit layer) */}
      {editingReportEntry && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setEditingReportEntry(null)}>
          <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full shadow-2xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Edit entry">
            <div className="p-5 border-b border-slate-200 flex justify-between items-center">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Edit2 className="w-4 h-4 text-blue-600" /> Edit Entry #{editingReportEntry.id}
              </h3>
              <button onClick={() => setEditingReportEntry(null)} className="p-2 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors" aria-label="Close">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <p className="text-xs text-slate-500">
                {editingReportEntry.project_name} · {editingReportEntry.job_no} · MPR {editingReportEntry.mpr_no}
              </p>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Item Name *</label>
                <input
                  value={reportEditForm.item_name}
                  onChange={(e) => setReportEditForm((f) => ({ ...f, item_name: e.target.value }))}
                  className="w-full text-sm px-3 py-2 bg-white border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Delivery Date *</label>
                <input
                  type="date"
                  value={reportEditForm.delivery_date}
                  onChange={(e) => setReportEditForm((f) => ({ ...f, delivery_date: e.target.value }))}
                  className="w-full text-sm px-3 py-2 bg-white border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none"
                />
              </div>
              <p className="text-[11px] text-slate-400">Every change is kept in this entry's edit history.</p>
            </div>
            <div className="px-5 py-3 border-t border-slate-200 flex justify-end gap-2">
              <button type="button" onClick={() => setEditingReportEntry(null)} className="text-xs font-semibold px-3 py-2 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50">
                Cancel
              </button>
              <button
                type="button"
                onClick={saveReportEdit}
                disabled={savingReportEdit || !reportEditForm.item_name.trim() || !reportEditForm.delivery_date}
                className="text-xs font-semibold px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Entry Edit History Modal */}
      {historyEntryId !== null && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={closeEntryHistory}
        >
          <div
            className="bg-white border border-slate-200 rounded-2xl max-w-2xl w-full max-h-[80vh] flex flex-col shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-5 border-b border-slate-200 flex justify-between items-center">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <History className="w-4 h-4 text-blue-600" /> Edit History — Entry #{historyEntryId}
              </h3>
              <button
                onClick={closeEntryHistory}
                className="p-2 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="overflow-auto flex-1 p-5">
              {loadingHistory ? (
                <p className="text-xs text-slate-400 text-center py-6">Loading history...</p>
              ) : historyRecords.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-6">No edits have been made to this entry yet.</p>
              ) : (
                <div className="space-y-3">
                  {historyRecords.map((h) => (
                    <div key={h.id} className="border border-slate-200 rounded-xl p-3 text-xs">
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="font-semibold text-slate-900">{FIELD_LABELS[h.field_name] || h.field_name}</span>
                        <span className="text-[10px] text-slate-400">
                          {formatDate(h.edited_at)} {h.editor_name ? `• ${h.editor_name}` : ''}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-2 py-0.5 rounded-md bg-rose-50 text-rose-700 border border-rose-100 line-through">
                          {h.old_value || '—'}
                        </span>
                        <span className="text-slate-400">→</span>
                        <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-100 font-medium">
                          {h.new_value || '—'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB: REMOTE ATTENDANCE — every Check In / Check Out a User has recorded,
          system-wide, with the exact distance from the Project's pin at the time. */}
      {activeTab === 'attendance' && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
          <div className="p-6 border-b border-slate-200 flex flex-col gap-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                  <Navigation className="w-4 h-4 text-blue-600" /> Remote Attendance
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {remoteView === 'offsite'
                    ? "Given from outside the person's own Project, with a reason. It counts as attendance only once approved."
                    : "Every Check In / Check Out a User has recorded from the User Panel — only accepted when their device's location fell inside that Project's attendance circle."}
                </p>
              </div>
              {/* An In / Out given outside a Project waits for approval as a correction — its own view here. */}
              <div className="inline-flex shrink-0 gap-1 rounded-xl bg-slate-100 p-1 self-start sm:self-auto whitespace-nowrap" role="group" aria-label="View">
                {([['log', 'Check In / Out log'], ['offsite', 'Outside project']] as const).map(([v, label]) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={remoteView === v}
                    onClick={() => setRemoteView(v)}
                    className={`inline-flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-semibold ${remoteView === v ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                  >
                    {label}
                    {v === 'offsite' && !!offsitePending && <span className="rounded-full bg-red-600 text-white text-[11px] font-bold px-2">{offsitePending > 99 ? '99+' : offsitePending}</span>}
                  </button>
                ))}
              </div>
            </div>
            {remoteView === 'log' && (
            <PhoneSheet label="Filters" kind="filter" foldKey="remote_attendance_log" title="Filter check-ins" closeOnApply activeCount={[attendanceProjectFilter, attendanceUserFilter, attendanceFromFilter, attendanceToFilter].filter(Boolean).length}>
            <div className="flex flex-wrap items-end gap-2">
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 mb-1">Project</label>
                <SearchSelect
                  value={attendanceProjectFilter}
                  onChange={(e) => setAttendanceProjectFilter(e.target.value)}
                  className="text-xs px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none"
                >
                  <option value="">All Projects</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>{p.project_name}</option>
                  ))}
                </SearchSelect>
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 mb-1">User</label>
                <SearchSelect
                  value={attendanceUserFilter}
                  onChange={(e) => setAttendanceUserFilter(e.target.value)}
                  className="text-xs px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none"
                >
                  <option value="">All Users</option>
                  {people.filter((u) => u.role !== 'superadmin' || !!u.employee_code).map((u) => (
                    <option key={u.id} value={u.id}>{personLabel(u)}</option>
                  ))}
                </SearchSelect>
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 mb-1">From</label>
                <input
                  type="date"
                  value={attendanceFromFilter}
                  onChange={(e) => setAttendanceFromFilter(e.target.value)}
                  className="text-xs px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 mb-1">To</label>
                <input
                  type="date"
                  value={attendanceToFilter}
                  onChange={(e) => setAttendanceToFilter(e.target.value)}
                  className="text-xs px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={applyAttendanceFilters}
                className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium whitespace-nowrap transition-colors"
              >
                <Filter className="w-3.5 h-3.5" /> Apply
              </button>
              {(attendanceProjectFilter || attendanceUserFilter || attendanceFromFilter || attendanceToFilter) && (
                <button
                  type="button"
                  onClick={() => {
                    setAttendanceProjectFilter('');
                    setAttendanceUserFilter('');
                    setAttendanceFromFilter('');
                    setAttendanceToFilter('');
                  }}
                  className="text-xs px-3 py-2 rounded-lg border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50 font-medium whitespace-nowrap transition-colors"
                >
                  Clear
                </button>
              )}
            </div>
            </PhoneSheet>
            )}
          </div>

          {remoteView === 'offsite' ? (
            <TimesheetCorrectionsPanel token={token} kind="offsite" embedded onChanged={() => void loadOffsiteCount(false)} />
          ) : loadingAttendance ? (
            <p className="text-xs text-slate-400 text-center py-12">Loading attendance...</p>
          ) : attendanceRecords.length === 0 ? (
            <div className="text-center text-xs text-slate-400 py-12 flex flex-col items-center gap-2">
              <Navigation className="w-6 h-6 text-slate-300" />
              No attendance recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200">
                <thead className="bg-slate-50 text-slate-500 text-[11px] uppercase tracking-wider">
                  <tr>
                    <th className="px-4 py-2.5 text-left">Date</th>
                    <th className="px-4 py-2.5 text-left">User</th>
                    <th className="px-4 py-2.5 text-left">Project</th>
                    <th className="px-4 py-2.5 text-left">Check In</th>
                    <th className="px-4 py-2.5 text-left">In Distance</th>
                    <th className="px-4 py-2.5 text-left">In Remarks</th>
                    <th className="px-4 py-2.5 text-left">Check Out</th>
                    <th className="px-4 py-2.5 text-left">Out Distance</th>
                    <th className="px-4 py-2.5 text-left">Out Remarks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {attendanceRecords.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="px-4 py-3 whitespace-nowrap text-slate-600 text-xs">{formatDate(r.attendance_date)}</td>
                      <td className="px-4 py-3 whitespace-nowrap font-semibold text-slate-900 text-xs">{r.user_name || '—'}</td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-700 text-xs">
                        {r.project_name || '—'}
                        {r.project_office_type && (
                          <span
                            className={`ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full border ${
                              r.project_office_type === 'project_site'
                                ? 'bg-amber-50 text-amber-700 border-amber-200'
                                : 'bg-blue-50 text-blue-700 border-blue-200'
                            }`}
                          >
                            {r.project_office_type === 'project_site' ? 'Project Side' : 'Head Office'}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-xs">
                        {r.check_in_at ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700">
                            <LogIn className="w-3 h-3" /> {new Date(r.check_in_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                        {r.check_in_at && (
                          <div className="mt-1">
                            <ApprovalBadge approval={r.check_in_approval} />
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-500 text-xs">
                        {r.check_in_distance_m != null ? `${r.check_in_distance_m} m` : '—'}
                      </td>
                      <td className="px-4 py-3 text-slate-600 text-xs max-w-[220px]">
                        {r.check_in_remarks ? (
                          <span className="block truncate" title={r.check_in_remarks}>{r.check_in_remarks}</span>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-xs">
                        {r.check_out_at ? (
                          <span className="inline-flex items-center gap-1 text-blue-700">
                            <LogOut className="w-3 h-3" /> {new Date(r.check_out_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                        {r.check_out_at && (
                          <div className="mt-1">
                            <ApprovalBadge approval={r.check_out_approval} />
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-slate-500 text-xs">
                        {r.check_out_distance_m != null ? `${r.check_out_distance_m} m` : '—'}
                      </td>
                      <td className="px-4 py-3 text-slate-600 text-xs max-w-[220px]">
                        {r.check_out_remarks ? (
                          <span className="block truncate" title={r.check_out_remarks}>{r.check_out_remarks}</span>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <PagerBar
                page={attendancePage}
                pageSize={attendancePageSize}
                total={attendanceTotal}
                onPage={setAttendancePage}
                onPageSize={(n) => { setAttendancePageSize(n); setAttendancePage(1); }}
              />
            </div>
          )}
        </div>
      )}

      {/* TAB: MONTHLY ATTENDANCE REPORT — Month Wise (day-by-day grid per user
          for one month) / Date Wise (Present vs Absent for one day). Separate
          'attendance_reports' module from the raw 'attendance' log above. */}
      {activeTab === 'attendance_reports' && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
          <div className="p-6 border-b border-slate-200 flex flex-col gap-4">
            <div>
              <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <Calendar className="w-4 h-4 text-blue-600" /> Monthly Attendance Report
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                The final Attendance record for everyone — merges GPS (Remote Attendance Check In/Out) with ZKT (office biometric device) for whichever
                one an account actually used each day, with remarks — view a whole month at once, or one day across everyone.
              </p>
            </div>

            <div className="flex flex-wrap items-end gap-2">
              <div className="flex rounded-lg border border-slate-200 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setAttendanceReportView('month')}
                  className={`text-xs px-3 py-2 font-semibold transition-colors ${
                    attendanceReportView === 'month' ? 'bg-blue-600 text-white' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Month Wise
                </button>
                <button
                  type="button"
                  onClick={() => setAttendanceReportView('date')}
                  className={`text-xs px-3 py-2 font-semibold transition-colors border-l border-slate-200 ${
                    attendanceReportView === 'date' ? 'bg-blue-600 text-white' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Date Wise
                </button>
                {attendanceReportsLayer('dept_summary') && (
                  <button
                    type="button"
                    onClick={() => setAttendanceReportView('dept')}
                    className={`text-xs px-3 py-2 font-semibold transition-colors border-l border-slate-200 ${
                      attendanceReportView === 'dept' ? 'bg-blue-600 text-white' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    Department Summary
                  </button>
                )}
                {attendanceReportsLayer('custom_report') && (
                  <button
                    type="button"
                    onClick={() => setAttendanceReportView('custom')}
                    className={`text-xs px-3 py-2 font-semibold transition-colors border-l border-slate-200 ${
                      attendanceReportView === 'custom' ? 'bg-blue-600 text-white' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    Custom Report
                  </button>
                )}
                {/* Every HR edit of someone's In / Out — layer attendance_edit_log (explicit-only). */}
                {attendanceReportsLayer('attendance_edit_log') && (
                  <button
                    type="button"
                    onClick={() => setAttendanceReportView('editlog')}
                    className={`text-xs px-3 py-2 font-semibold transition-colors border-l border-slate-200 ${
                      attendanceReportView === 'editlog' ? 'bg-blue-600 text-white' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    Edit Log
                  </button>
                )}
              </div>

              {attendanceReportView !== 'dept' && attendanceReportView !== 'custom' && attendanceReportView !== 'editlog' && (<>
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 mb-1">Office / Project</label>
                <SearchSelect
                  value={reportBranchType}
                  onChange={(e) => {
                    // Choosing Head Office / Project Side ticks every Branch / Site of that kind
                    // (untick any you don't want); All clears the Branch / Site pick.
                    const kind = e.target.value as '' | 'head_office' | 'project_site';
                    setReportBranchType(kind);
                    setReportBranchFilter(kind ? (branches as any[]).filter((b) => !Number(b.is_archived) && b.branch_type === kind).map((b) => String(b.id)) : []);
                    setReportProjectFilter([]);
                  }}
                  className="text-xs px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none"
                >
                  <option value="">All</option>
                  <option value="head_office">Head Office</option>
                  <option value="project_site">Project Side</option>
                </SearchSelect>
              </div>

              <div>
                <span className="block text-[10px] font-semibold text-slate-500 mb-1">Branch / Site</span>
                <MultiSelectFilter
                  label="Branch / Site"
                  options={(branches as any[])
                    .filter((b) => !Number(b.is_archived) && (!reportBranchType || b.branch_type === reportBranchType))
                    .map((b) => ({ value: String(b.id), label: b.branch_name }))}
                  selected={reportBranchFilter}
                  onChange={setReportBranchFilter}
                />
              </div>

              <div>
                <span className="block text-[10px] font-semibold text-slate-500 mb-1">Project (check-ins at)</span>
                <MultiSelectFilter
                  label="Project"
                  options={projects
                    .filter((p) => !Number((p as any).is_archived) && (!reportBranchType || (p as any).linked_branch_type === reportBranchType))
                    .map((p) => ({ value: String(p.id), label: p.project_name }))}
                  selected={reportProjectFilter}
                  onChange={setReportProjectFilter}
                />
              </div>

              <div>
                <label className="block text-[10px] font-semibold text-slate-500 mb-1">Employee</label>
                <SearchSelect
                  value={reportEmployeeFilter}
                  onChange={(e) => setReportEmployeeFilter(e.target.value)}
                  className="text-xs px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none max-w-[160px]"
                >
                  <option value="">All Employees</option>
                  {reportPickerPeople
                    .map((u) => (
                      <option key={u.id} value={u.id}>{personLabel(u)}</option>
                    ))}
                </SearchSelect>
              </div>

              <div>
                <span className="block text-[10px] font-semibold text-slate-500 mb-1">Department</span>
                <MultiSelectFilter
                  label="Department"
                  options={reportDepartments.map((d) => ({ value: d, label: d }))}
                  selected={reportDepartmentFilter}
                  onChange={setReportDepartmentFilter}
                />
              </div>

              <div>
                <label className="block text-[10px] font-semibold text-slate-500 mb-1">Status</label>
                <SearchSelect
                  value={reportStatusFilter}
                  onChange={(e) => setReportStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
                  className="text-xs px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none max-w-[140px]"
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                  <option value="all">All Employees</option>
                </SearchSelect>
              </div>

              {attendanceReportView === 'month' ? (
                <>
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-500 mb-1">Year</label>
                    <input
                      type="number"
                      value={reportYear}
                      onChange={(e) => setReportYear(Number(e.target.value))}
                      className="text-xs px-2.5 py-2 w-24 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-500 mb-1">Month</label>
                    <SearchSelect
                      value={reportMonth}
                      onChange={(e) => setReportMonth(Number(e.target.value))}
                      className="text-xs px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-600 focus:outline-none"
                    >
                      {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                        <option key={m} value={m}>
                          {new Date(2000, m - 1, 1).toLocaleString('en-US', { month: 'long' })}
                        </option>
                      ))}
                    </SearchSelect>
                  </div>
                  <button
                    type="button"
                    onClick={() => fetchMonthlyReport(1)}
                    className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium whitespace-nowrap transition-colors"
                  >
                    <Filter className="w-3.5 h-3.5" /> Apply
                  </button>

                  <div className="flex rounded-lg border border-slate-200 overflow-hidden ml-1">
                    <button
                      type="button"
                      onClick={() => setMonthlyCellDisplay('symbol')}
                      className={`text-xs px-3 py-2 font-semibold transition-colors ${
                        monthlyCellDisplay === 'symbol' ? 'bg-blue-600 text-white' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      Symbols
                    </button>
                    <button
                      type="button"
                      onClick={() => setMonthlyCellDisplay('times')}
                      className={`text-xs px-3 py-2 font-semibold transition-colors border-l border-slate-200 ${
                        monthlyCellDisplay === 'times' ? 'bg-blue-600 text-white' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      In/Out Times
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleExportMonthlyReportPdf()}
                    disabled={monthlyReportTotal(monthlyReport) === 0 || exportingMonthlyReport}
                    title="Download this report as a PDF"
                    className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-medium whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed transition-colors ml-1"
                  >
                    <FileDown className="w-3.5 h-3.5" /> {exportingMonthlyReport ? 'Preparing…' : 'Export PDF'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExportMonthlyReportExcel()}
                    disabled={monthlyReportTotal(monthlyReport) === 0 || exportingMonthlyReport}
                    title="Download this report as an Excel file (grouped by Department)"
                    className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg border border-emerald-600 bg-white hover:bg-emerald-50 text-emerald-700 font-medium whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed transition-colors ml-1"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" /> Excel
                  </button>
                  {canEmailReports && (
                    <EmailReportButton
                      onClick={() => handleExportMonthlyReportPdf('email')}
                      disabled={monthlyReportTotal(monthlyReport) === 0 || exportingMonthlyReport}
                      className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg border border-emerald-600 bg-white hover:bg-emerald-50 text-emerald-700 font-medium whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed transition-colors ml-1"
                    />
                  )}
                </>
              ) : (
                // Date Wise has its own date / range, Apply and exports
                // (AttendanceDateWise below); the filters above still apply.
                <></>
              )}
              </>)}
            </div>
          </div>

          {attendanceReportView === 'dept' && attendanceReportsLayer('dept_summary') ? (
            <DepartmentAttendanceSummary token={token} projects={projects} departments={reportDepartments} />
          ) : attendanceReportView === 'custom' && attendanceReportsLayer('custom_report') ? (
            <AttendanceReportBuilder token={token} departments={reportDepartments} branches={branches as any[]} projects={projects as any[]} />
          ) : attendanceReportView === 'editlog' && attendanceReportsLayer('attendance_edit_log') ? (
            <AttendanceEditLog token={token} departments={reportDepartments} />
          ) : attendanceReportView === 'month' ? (
            loadingMonthlyReport && !monthlyReport ? (
              <p className="text-xs text-slate-400 text-center py-12">Loading report...</p>
            ) : monthlyReportTotal(monthlyReport) === 0 ? (
              <div className="text-center text-xs text-slate-400 py-12 flex flex-col items-center gap-2">
                <Calendar className="w-6 h-6 text-slate-300" />
                No users to report on yet.
              </div>
            ) : (
              <div className={`overflow-x-auto transition-opacity ${loadingMonthlyReport ? 'opacity-50 pointer-events-none' : ''}`}>
                <table className="min-w-full divide-y divide-slate-200">
                  <thead className="bg-slate-50 text-slate-500 text-[11px] uppercase tracking-wider">
                    <tr>
                      <th className="px-4 py-2.5 text-left sticky left-0 bg-slate-50">User</th>
                      {Array.from({ length: monthlyReport.days_in_month }, (_, i) => i + 1).map((d) => (
                        <th key={d} className={`px-1 py-2.5 text-center ${monthlyCellDisplay === 'times' ? 'w-16' : 'w-6'}`}>{d}</th>
                      ))}
                      <th className="px-2 py-2.5 text-center">Present</th>
                      <th className="px-2 py-2.5 text-center">Holiday</th>
                      <th className="px-2 py-2.5 text-center">Leave</th>
                      <th className="px-2 py-2.5 text-center whitespace-nowrap" title="Leave applied for, still waiting for approval — not counted as Absent">Leave pending</th>
                      <th className="px-2 py-2.5 text-center" title="Days with a Delay or Extreme delay, by the payroll late rule">Delay</th>
                      <th className="px-2 py-2.5 text-center">Absent</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {monthlyReport.users.map((u: any, ui: number) => {
                      // Department groups: a header row where a Department starts
                      // and a total row where it ends (rows come Department by
                      // Department from the server, pages included).
                      const deptOf = (x: any) => x?.department || 'No department';
                      const dept = deptOf(u);
                      const all = monthlyReport.users as any[];
                      const starts = ui === 0 || deptOf(all[ui - 1]) !== dept;
                      const ends = ui === all.length - 1 || deptOf(all[ui + 1]) !== dept;
                      const inDept = Number(monthlyReport.dept_counts?.[dept] || 0);
                      const onPage = ends ? all.filter((x) => deptOf(x) === dept) : [];
                      const sum = (k: string) => onPage.reduce((n, x) => n + Number(x[k] || 0), 0);
                      const span = Number(monthlyReport.days_in_month || 0) + 7;
                      return (
                      <React.Fragment key={u.user_id}>
                      {starts && (
                        <tr className="bg-orange-50">
                          <td colSpan={span} className="px-4 py-2 border-l-4 border-orange-500 text-xs">
                            <span className="sticky left-4 font-bold text-orange-700 text-[13px]">{dept}</span>
                            <span className="ml-3 text-slate-600">{inDept || all.filter((x) => deptOf(x) === dept).length} {inDept === 1 ? 'person' : 'people'}</span>
                          </td>
                        </tr>
                      )}
                      <tr className="hover:bg-slate-50/80 transition-colors">
                        <td className="px-4 py-3 whitespace-nowrap font-semibold text-slate-900 text-xs sticky left-0 bg-white">{u.user_name}{(u.employee_code || u.designation) && <span className="block text-[10px] font-normal text-slate-400">{[u.employee_code, u.designation].filter(Boolean).join(' · ')}</span>}</td>
                        {u.days.map((d: any) => {
                          // A Global Calendar date (Admin Panel -> Holidays) is never
                          // shown as Absent, whether or not this person checked in.
                          const isHoliday = !!d.day_type;
                          // A leave day shows its type (C / S / LWP…, C½ for a half
                          // day); a leave application still waiting for approval
                          // shows C(P) in amber instead of Absent.
                          const label = d.present ? 'P' : isHoliday ? (d.day_type === 'weekend' ? 'W' : 'H') : d.leave_type ? leaveCode(d.leave_type, false, d.leave_half) : d.leave_pending ? leaveCode(d.leave_pending, true, d.leave_half) : d.future || d.before_joining ? '' : '·';
                          const pendingCls = 'inline-block px-0.5 rounded border border-dashed border-amber-400 bg-amber-50 text-amber-700 text-[8px] leading-tight';
                          const colorClass = d.present
                            ? d.source === 'office' ? 'text-sky-600' : d.source === 'site' ? 'text-orange-600' : 'text-emerald-600'
                            : isHoliday
                              ? d.day_type === 'weekend' ? 'text-violet-500' : 'text-amber-500'
                              : d.leave_type ? 'text-teal-600' : d.leave_pending ? 'text-amber-700' : 'text-slate-300';
                          // "Which way" attendance was given (GPS via Remote
                          // Attendance, or ZKT via the office biometric device),
                          // plus either Check In/Out remarks, in the tooltip.
                          const remarksPart = [d.check_in_remarks && `In: ${d.check_in_remarks}`, d.check_out_remarks && `Out: ${d.check_out_remarks}`]
                            .filter(Boolean)
                            .join(' \u2022 ');
                          const sourcePart = d.present ? (d.source === 'office' ? ' \u2014 ZKT' : d.source === 'site' ? ' \u2014 Team sheet' : ' \u2014 GPS') : '';
                          // Compact "8:58a"/"5:32p" — short enough to fit two
                          // stacked lines in a day column without wrapping.
                          const shortTime = (v: string | null) => {
                            if (!v) return null;
                            const full = new Date(v).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });
                            return full.replace(' AM', 'a').replace(' PM', 'p');
                          };
                          const cellTitle =
                            d.present
                              ? `${d.date}${d.project_name ? ' — ' + d.project_name : ''}${sourcePart}${d.late === 'extreme' ? ' — Extreme delay' : d.late === 'delay' ? ' — Delay' : ''}${remarksPart ? ' — ' + remarksPart : ''}`
                              : isHoliday
                                ? `${d.date} — ${d.holiday_title || (d.day_type === 'weekend' ? 'Weekend' : 'Holiday')}`
                                : d.leave_type
                                  ? `${d.date} — ${leaveTypeLabel(d.leave_type)} leave${d.leave_half ? ' (half day)' : ''} — approved`
                                  : d.leave_pending
                                    ? `${d.date} — ${leaveTypeLabel(d.leave_pending)} leave${d.leave_half ? ' (half day)' : ''} — applied, waiting for approval`
                                    : d.date;
                          // Attendance Reports layer "attendance_edit": tap a day to give / fix In / Out.
                          const editable = canEditAttendance && !d.future && !d.before_joining;
                          const editProps = editable
                            ? {
                                onClick: () => setEditAttendance({ userId: Number(u.user_id), userName: u.user_name, date: d.date }),
                                role: 'button' as const,
                                tabIndex: 0,
                                onKeyDown: (e: React.KeyboardEvent) => e.key === 'Enter' && setEditAttendance({ userId: Number(u.user_id), userName: u.user_name, date: d.date })
                              }
                            : {};
                          const editCls = editable ? ' cursor-pointer hover:bg-blue-50 hover:ring-1 hover:ring-blue-200' : '';
                          const titleWithEdit = editable ? `${cellTitle} — click to edit` : cellTitle;
                          if (monthlyCellDisplay === 'times') {
                            const inTime = shortTime(d.check_in_at);
                            const outTime = shortTime(d.check_out_at);
                            return (
                              <td key={d.date} title={titleWithEdit} {...editProps} className={`px-1 py-2 text-center align-middle${editCls}`}>
                                {d.present ? (
                                  // The dot: where it came from (blue ZKT, green GPS, orange
                                  // Team sheet); the cell: yellow Delay, red Extreme delay.
                                  <div className={`inline-block rounded-md px-1 py-0.5 leading-tight text-[9px] font-bold ${d.late === 'extreme' ? 'bg-rose-100' : d.late === 'delay' ? 'bg-amber-100' : ''}`}>
                                    <div className={`whitespace-nowrap ${d.late === 'extreme' ? 'text-rose-700' : d.late === 'delay' ? 'text-amber-700' : 'text-slate-700'}`}>
                                      <span className={`inline-block w-1.5 h-1.5 rounded-full mr-0.5 align-middle ${d.source === 'office' ? 'bg-sky-600' : d.source === 'site' ? 'bg-orange-600' : 'bg-emerald-600'}`} />
                                      {inTime}
                                    </div>
                                    <div className={`pl-2 ${outTime ? 'text-slate-500 font-semibold' : 'text-rose-600'}`}>{outTime || '—'}</div>
                                  </div>
                                ) : (
                                  <span className={`text-[10px] font-bold ${colorClass}`}>{d.leave_pending && !d.present && !isHoliday && !d.leave_type ? <span className={pendingCls}>{label}</span> : label}</span>
                                )}
                              </td>
                            );
                          }
                          return (
                            <td
                              key={d.date}
                              title={titleWithEdit}
                              {...editProps}
                              className={`px-1 py-3 text-center text-[10px] font-bold ${colorClass}${editCls}`}
                            >
                              {d.leave_pending && !d.present && !isHoliday && !d.leave_type ? <span className={pendingCls}>{label}</span> : label}
                            </td>
                          );
                        })}
                        <td className="px-2 py-3 text-center text-xs font-semibold text-emerald-700">{u.present_days}</td>
                        <td className="px-2 py-3 text-center text-xs font-semibold text-amber-600">{u.holiday_days ?? 0}</td>
                        <td className="px-2 py-3 text-center text-xs font-semibold text-teal-600">{u.leave_days ?? 0}</td>
                        <td className="px-2 py-3 text-center text-xs font-semibold text-amber-600">{u.leave_pending_days ?? 0}</td>
                        <td className="px-2 py-3 text-center text-xs font-semibold text-amber-700">{u.delay_days ?? 0}</td>
                        <td className="px-2 py-3 text-center text-xs font-semibold text-rose-600">{u.absent_days}</td>
                      </tr>
                      {ends && (
                        <tr className="bg-slate-50 font-bold text-xs">
                          <td className="px-4 py-2 sticky left-0 bg-slate-50 whitespace-nowrap text-slate-700">
                            {inDept && onPage.length < inDept ? `${dept} — this page (${onPage.length} of ${inDept})` : `${dept} total`}
                          </td>
                          <td colSpan={Number(monthlyReport.days_in_month || 0)} />
                          <td className="px-2 py-2 text-center text-emerald-700">{sum('present_days')}</td>
                          <td className="px-2 py-2 text-center text-amber-600">{sum('holiday_days')}</td>
                          <td className="px-2 py-2 text-center text-teal-600">{sum('leave_days')}</td>
                          <td className="px-2 py-2 text-center text-amber-600">{sum('leave_pending_days')}</td>
                          <td className="px-2 py-2 text-center text-amber-700">{sum('delay_days')}</td>
                          <td className="px-2 py-2 text-center text-rose-600">{sum('absent_days')}</td>
                        </tr>
                      )}
                      </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
                <PagerBar page={monthGridPage} pageSize={monthGridPageSize} total={monthlyReportTotal(monthlyReport)} onPage={(p) => fetchMonthlyReport(p)} onPageSize={(n) => { setMonthGridPageSize(n); fetchMonthlyReport(1, n); }} />
                {editAttendance && (
                  <AttendanceEditPopup
                    token={token}
                    userId={editAttendance.userId}
                    userName={editAttendance.userName}
                    date={editAttendance.date}
                    onClose={() => setEditAttendance(null)}
                    onSaved={() => {
                      setEditAttendance(null);
                      void fetchMonthlyReport(monthGridPage);
                    }}
                  />
                )}
                <div className="flex flex-wrap items-center gap-4 px-4 py-3 text-[10px] text-slate-500 border-t border-slate-100">
                  {monthlyCellDisplay === 'times' && (
                    <>
                      <span className="flex items-center gap-1.5"><span className="w-5 h-3 rounded bg-amber-100" /> <span className="font-semibold text-amber-700">Delay</span></span>
                      <span className="flex items-center gap-1.5"><span className="w-5 h-3 rounded bg-rose-100" /> <span className="font-semibold text-rose-700">Extreme delay</span></span>
                      <span className="flex items-center gap-1.5"><span className="font-bold text-rose-600">—</span> No Out</span>
                      <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-orange-600" /> Team sheet</span>
                    </>
                  )}
                  <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-emerald-500" /> Present — GPS (Remote Attendance)</span>
                  <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-sky-500" /> Present — ZKT (Office Attendance)</span>
                  <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-violet-500" /> W — Weekend</span>
                  <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-amber-400" /> H — Holiday</span>
                  <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-slate-300" /> Absent</span>
                  <span className="text-slate-400">Hover a day for check-in time, project, source and remarks.{canEditAttendance ? ' Click a day to edit its attendance.' : ''}</span>
                </div>
              </div>
            )
          ) : (
            <AttendanceDateWise token={token} applyFilters={(params) => {
              reportFilterParams(params);
              if (reportEmployeeFilter) params.set('user_id', reportEmployeeFilter);
              if (reportStatusFilter) params.set('status', reportStatusFilter);
            }} filterLabels={activeReportFilters} canEmail={canEmailReports} />
          )}
        </div>
      )}

      {/* TAB: MONTHLY LEAVE APPLICATION — read-only, Department-scoped list of
          every submitted Leave Application, gated by its own
          'leave_applications' module (see ADMIN_MODULES in types.ts). Distinct
          from "Leave Approvals" (approver-only, decision workflow) and from
          "Leave Manage" (can_manage_leave, balances) — this is purely a
          viewing report, the same "Monthly Attendance Report" pattern applied
          to Leave Applications instead of attendance. */}
      {activeTab === 'leave_applications' && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-clip">
          <div className="p-6 pb-3 flex flex-col gap-4">
            <div>
              <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <CalendarClock className="w-5 h-5 text-blue-600" />
                Monthly Leave Application
              </h3>
              <p className="text-sm text-slate-500 mt-1">
                Every submitted Leave Application{leaveApplicationsReportDeptFilter ? ` — ${leaveApplicationsReportDeptFilter}` : ''}.
                {leaveApplicationsReportDepartments.length > 0 && ' Only Departments you have access to are listed below.'}
              </p>
            </div>
          </div>
          {/* Search + Department stay at the top while the list scrolls (a
              computer); the table's column titles stick right under them. */}
          <div ref={leaveBarRef} className="md:sticky md:top-16 z-20 bg-white/95 backdrop-blur-sm px-6 pt-1 pb-4 border-b border-slate-200">
            <div className="flex flex-wrap gap-3 items-center">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={leaveApplicationsReportSearch}
                  onChange={(e) => setLeaveApplicationsReportSearch(e.target.value)}
                  placeholder="Search by name..."
                  className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <select
                value={leaveApplicationsReportDeptFilter}
                onChange={(e) => {
                  setLeaveApplicationsReportDeptFilter(e.target.value);
                  setLeaveReportPage(1);
                }}
                className="px-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">All Departments</option>
                {leaveApplicationsReportDepartments.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>
          </div>

          {leaveApplicationsReportLoading ? (
            <LoadingBlock />
          ) : leaveApplicationsReportError ? (
            <p className="p-6 text-sm text-rose-600">{leaveApplicationsReportError}</p>
          ) : (
            <>
              {/* Desktop — unchanged full table. */}
              <div className="hidden md:block overflow-x-clip">
                <table className="w-full text-sm">
                  <thead className="sticky z-10 bg-slate-50 text-left text-xs font-semibold text-slate-500 uppercase tracking-wider shadow-[0_1px_0_rgb(226,232,240)]" style={{ top: 64 + leaveBarH }}>
                    <tr>
                      <th className="px-4 py-3">Employee</th>
                      <th className="px-4 py-3">Department</th>
                      <th className="px-4 py-3">Leave Type</th>
                      <th className="px-4 py-3">Start Date</th>
                      <th className="px-4 py-3">End Date</th>
                      <th className="px-4 py-3">Days</th>
                      <th className="px-4 py-3">Purpose</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Approver</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {leaveApplicationsReport
                      .map((a) => (
                        <tr key={a.id} className="hover:bg-slate-50">
                          <td className="px-4 py-3 font-medium text-slate-900">{a.user_name || '(account removed)'}</td>
                          <td className="px-4 py-3 text-slate-600">{a.department || '—'}</td>
                          <td className="px-4 py-3 text-slate-600 capitalize">{a.leave_type.replace('_', ' ')}</td>
                          <td className="px-4 py-3 text-slate-600">{formatDate(a.start_date)}</td>
                          <td className="px-4 py-3 text-slate-600">{formatDate(a.end_date)}</td>
                          <td className="px-4 py-3 text-slate-600">{a.day_count}</td>
                          <td className="px-4 py-3 text-slate-600 max-w-[260px]">
                            <span className="line-clamp-2 break-words" title={a.purpose || ''}>{a.purpose || '—'}</span>
                          </td>
                          <td className="px-4 py-3">
                            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold ${leaveStatusPill(a.status)}`}>
                              <span className="capitalize">{a.status}</span>
                            </span>
                            {(a.status === 'cancelled' || a.status === 'withdrawn') && (
                              <span className="block text-[11px] text-slate-400 mt-0.5">
                                {a.cancelled_by_name ? `By ${a.cancelled_by_name}` : ''}{a.cancel_reason ? ` — ${a.cancel_reason}` : ''}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-slate-600">{a.approver_name || '—'}</td>
                        </tr>
                      ))}
                    {leaveApplicationsReport.length === 0 && (
                      <tr>
                        <td colSpan={9} className="px-4 py-10 text-center text-slate-400">No Leave Applications found.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* Mobile — stacked cards instead of the same table squeezed
                  into a horizontal scroll (same pattern as ClaimsPanel.tsx /
                  BillClaimCard.tsx's own mobile treatment). */}
              <div className="md:hidden divide-y divide-slate-100">
                {leaveApplicationsReport
                  .map((a) => (
                    <div key={a.id} className="p-4 flex flex-col gap-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-900 text-sm truncate">{a.user_name || '(account removed)'}</p>
                          <p className="text-xs text-slate-500 mt-0.5">{a.department || '—'}</p>
                        </div>
                        <span className={`shrink-0 inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold ${leaveStatusPill(a.status)}`}>
                          <span className="capitalize">{a.status}</span>
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 text-xs text-slate-600 capitalize">
                        <CalendarClock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        {a.leave_type.replace('_', ' ')} &middot; {a.day_count} day{Number(a.day_count) === 1 ? '' : 's'}
                      </div>
                      {a.purpose && <p className="text-xs text-slate-600 break-words">{a.purpose}</p>}

                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-500">
                          {formatDate(a.start_date)} &rarr; {formatDate(a.end_date)}
                        </span>
                        <span className="text-slate-400">{a.approver_name || '—'}</span>
                      </div>
                      {(a.status === 'cancelled' || a.status === 'withdrawn') && (a.cancelled_by_name || a.cancel_reason) && (
                        <p className="text-[11px] text-slate-500">{a.status === 'withdrawn' ? 'Withdrawn' : 'Cancelled'}{a.cancelled_by_name ? ` by ${a.cancelled_by_name}` : ''}{a.cancel_reason ? ` — ${a.cancel_reason}` : ''}</p>
                      )}
                    </div>
                  ))}
                {leaveApplicationsReport.length === 0 && (
                  <p className="px-4 py-10 text-center text-slate-400 text-sm">No Leave Applications found.</p>
                )}
              </div>
              {leaveReportTotal > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-slate-200 text-xs text-slate-600">
                  <span>
                    {(leaveReportPage - 1) * leaveReportPageSize + 1}–{Math.min(leaveReportPage * leaveReportPageSize, leaveReportTotal)} of {leaveReportTotal}
                  </span>
                  <div className="flex items-center gap-2">
                    <select
                      value={leaveReportPageSize}
                      onChange={(e) => {
                        setLeaveReportPageSize(Number(e.target.value));
                        setLeaveReportPage(1);
                      }}
                      className="border border-slate-200 rounded-lg px-2 py-1 bg-white"
                      aria-label="Rows per page"
                    >
                      {[25, 50, 100, 200].map((n) => (
                        <option key={n} value={n}>{n} / page</option>
                      ))}
                    </select>
                    <button type="button" disabled={leaveReportPage <= 1} onClick={() => setLeaveReportPage((p) => Math.max(1, p - 1))} className="px-3 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40">
                      Prev
                    </button>
                    <span>Page {leaveReportPage} / {Math.max(1, Math.ceil(leaveReportTotal / leaveReportPageSize))}</span>
                    <button
                      type="button"
                      disabled={leaveReportPage >= Math.ceil(leaveReportTotal / leaveReportPageSize)}
                      onClick={() => setLeaveReportPage((p) => p + 1)}
                      className="px-3 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB: EMPLOYEE TRACKING — live map + last-known location of every user
          with can_use_tracking granted, plus per-user path playback. */}
      {activeTab === 'tracking' && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-6">
          <EmployeeTrackingPanel
            token={token}
            canStayReport={
              user.role === 'superadmin' ||
              (user.module_permission_layers?.tracking?.length ? user.module_permission_layers.tracking.includes('stay_report') : true)
            }
            canLive={user.role === 'superadmin' || !!user.module_permission_layers?.tracking?.includes('live')}
            canSchedule={user.role === 'superadmin' || !!user.module_permission_layers?.tracking?.includes('tracking_schedule')}
          />
        </div>
      )}

      {/* TAB: OFFICE ATTENDANCE — raw ZKTeco biometric punches, auto-synced off
          the office terminals every 5 minutes (zkSync.ts). Separate from Remote
          Attendance above: no project/GPS involved, keyed to the employee
          roster's zk_device_pin instead of a logged-in user. */}
      {activeTab === 'office_attendance' && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-6">
          <OfficeAttendanceHub token={token} />
        </div>
      )}

      {/* TAB: HOLIDAYS — Global Calendar of Weekend/Holiday dates, gated behind
          its own 'holidays' module so a Superadmin can grant just this to
          whoever should maintain it. Every date added here is picked up by the
          Monthly/Date-Wise Attendance Report above and by every account's own
          Timesheet, so nobody is marked Absent on a date set here. */}
      {activeTab === 'holidays' && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-6">
          <HolidayCalendarPanel token={token} />
        </div>
      )}

      {/* TAB: ASSET MANAGEMENT — IT/Admin side: inventory, final approval
          queue, and fulfilling/dispatching approved requests. Gated behind
          the 'asset_management' AdminModuleKey like every other tab here. */}
      {activeTab === 'asset_management' && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-6">
          <AssetManagementAdmin />
        </div>
      )}

      {/* TAB: VEHICLE MANAGEMENT — IT/Admin side: vehicle inventory, ride
          request review/approval (vehicle + driver assignment), and
          return/lateness tracking. Gated behind the 'vehicle_management'
          AdminModuleKey like every other tab here. */}
      {activeTab === 'vehicle_management' && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-6">
          <VehicleManagementAdmin users={people} />
        </div>
      )}

      {/* TABS: world-class HRM extension modules — Exit/Offboarding,
          Performance Management, Recruitment/ATS, Grievance & Disciplinary,
          HR Analytics, Document Vault. Each gated behind its own
          AdminModuleKey, same as every tab above. */}
      {activeTab === 'exit_offboarding' && <ExitOffboardingPanel token={token} />}
      {activeTab === 'performance_management' && <PerformanceManagementPanel token={token} />}
      {activeTab === 'recruitment' && <RecruitmentPanel token={token} />}
      {activeTab === 'grievance_disciplinary' && <GrievanceDisciplinaryPanel token={token} />}
      {activeTab === 'hr_analytics' && <HRAnalyticsDashboard token={token} />}
      {activeTab === 'management_dashboard' && canSee('management_dashboard') && (
        <ManagementDashboard
          token={token}
          pageLink={(page: DashPage): DashPageLink => {
            // Only pages this account may open (same checks as the menu).
            if (page === 'payroll') {
              if (!(isSuperAdmin || canSee('payroll')) || !adminUrlEnabled()) return null;
              return { href: selfViewToPath('payroll'), go: () => undefined };
            }
            // Exit Report: also needs its layer (Exit / Offboarding -> "exit_report"; in the default when none saved).
            if (page === 'exit_offboarding' && !exitReportLayer()) return null;
            if (!ADMIN_TAB_KEYS.has(page) || !isTabVisible(page)) return null;
            return { href: adminUrlEnabled() ? adminTabToPath(page) : null, go: () => setActiveTab(page as any) };
          }}
        />
      )}
      {employeeOf && canSee('employees') && (
        <UserEmployeeModal
          token={token}
          account={employeeOf}
          onClose={() => setEmployeeOf(null)}
          onOpenEmployees={(search) => {
            setEmployeeOf(null);
            try {
              sessionStorage.setItem('credence_employees_return_view', JSON.stringify({ search, status: 'all', dept: '', page: 1, pageSize: 50, scrollY: 0 }));
            } catch {
              // storage unavailable — Employees opens unsearched
            }
            setActiveTab('employees');
          }}
        />
      )}
      {activeTab === 'reports_insights' && <ReportsInsights token={token} />}
      {/* TAB: DATA IMPORT — employees, leave, claims and attendance history from Excel/CSV (DataImport.tsx). */}
      {activeTab === 'data_import' && canSeeDataImport && <DataImport token={token} />}
      {activeTab === 'document_vault' && <DocumentVaultPanel token={token} />}
      {activeTab === 'hr_operations' && <HROperationsPanel token={token} canGrievance={canSee('grievance_disciplinary')} canRequisitions={hrOpsLayer('requisitions')} canQuickReports={hrOpsLayer('quick_reports')} canQuickOt={hrOpsLayer('quick_ot')} canHeadcount={hrOpsLayer('hr_headcount')} canExportEmployees={hrOpsLayer('hr_emp_export')} />}
      {activeTab === 'task_management' && <TaskManagement token={token} user={user} />}
      {activeTab === 'target_reports' && <TargetReports token={token} user={user} />}
      {activeTab === 'mobile_bill' && <MobileBillAdmin token={token} />}
      {activeTab === 'mail_admin' && canSee('mail_admin') && <MailAdministration token={token} user={user} />}
      {activeTab === 'duty_roster' && canSee('duty_roster') && <DutyRoster token={token} user={user} />}
      {activeTab === 'break_time' && canSee('break_time') && <BreakTimeAdmin token={token} />}
      {activeTab === 'timesheet_corrections' && canSee('timesheet_corrections') && <TimesheetCorrectionsPanel token={token} />}
      {activeTab === 'designations' && canSee('designations') && (
        <DesignationsPanel token={token} canEdit={designationsLayer('edit_add')} canDelete={designationsLayer('delete_trash')} />
      )}
      {activeTab === 'user_feedback' && canSee('user_feedback') && <FeedbackAdmin token={token} isSuperAdmin={user.role === 'superadmin'} />}
      {activeTab === 'chat_reports' && canSee('chat_reports') && <ChatReportsAdmin token={token} />}
      {activeTab === 'assistant_insights' && canSee('assistant_insights') && <AssistantInsightsAdmin token={token} />}
      {activeTab === 'manage_extension' && canSee('manage_extension') && <ManageExtensionPanel token={token} />}
      {/* TAB: DEVELOPER OPTIONS — API Service / Access Logs / API Client, each part its own tick (DeveloperOptions.tsx). */}
      {activeTab === 'developer_options' && canSee('developer_options') && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-4 sm:p-6">
          <DeveloperOptions token={token} user={user} />
        </div>
      )}

      {/* TAB: PERMANENT DELETE LOG — Superadmin-only (see GET
          /api/entries/permanent-delete-log and the comment on DELETE
          /api/entries/:id/permanent) audit trail of every entry ever erased
          from the Job Recycle bin below, including an Admin's erases and a
          Superadmin's own. Not a grantable AdminModuleKey — gated purely by
          isSuperAdmin in the effects above, same as the "Users" tab's
          role-promotion controls. */}
      {/* TAB: DEVICE ACCESS — which phone each account may use the app on, Superadmin only (DeviceAccess.tsx). */}
      {activeTab === 'devices' && isSuperAdmin && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-6">
          <DeviceAccess token={token} />
        </div>
      )}

      {/* TAB: CHAT DATA — retention, legal holds, export, activity log; Superadmin only (ChatDataPanel.tsx). */}
      {activeTab === 'chat_data' && isSuperAdmin && (
        <div className="bg-white/60 rounded-2xl p-1 sm:p-2">
          <ChatDataPanel token={token} />
        </div>
      )}

      {/* TAB: ACTIVE USERS — who is signed in right now, with IP and device, Superadmin only (ActiveUsers.tsx). */}
      {activeTab === 'active_users' && isSuperAdmin && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-4 sm:p-6">
          <ActiveUsers token={token} />
        </div>
      )}

      {/* TAB: COMPANIES — multi-company setup, Superadmin only (SystemCompanies.tsx). */}
      {activeTab === 'companies' && isSuperAdmin && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-6">
          <SystemCompanies token={token} />
        </div>
      )}

      {activeTab === 'permanent_delete_log' && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
          <div className="p-6 border-b border-slate-200">
            <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-rose-600" /> Permanent Delete Log
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Every entry ever permanently erased from the Job Recycle bin — by an Admin or a Superadmin, including a
              Superadmin's own erases. This log itself can never be cleared or hidden from here.
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200">
              <thead className="bg-slate-50 text-slate-500 text-[11px] uppercase tracking-wider">
                <tr>
                  <th className="px-4 py-3 text-left">Entry Date</th>
                  <th className="px-4 py-3 text-left">Job Name</th>
                  <th className="px-4 py-3 text-left">Project</th>
                  <th className="px-4 py-3 text-left">Job No</th>
                  <th className="px-4 py-3 text-left">MPR No</th>
                  <th className="px-4 py-3 text-left">Item Name</th>
                  <th className="px-4 py-3 text-left">Originally Logged By</th>
                  <th className="px-4 py-3 text-left">Soft-Deleted By</th>
                  <th className="px-4 py-3 text-left">Permanently Deleted By</th>
                  <th className="px-4 py-3 text-left">Permanently Deleted At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {loadingPermanentDeleteLog ? (
                  <tr>
                    <td colSpan={10} className="px-6 py-12 text-center text-slate-400">
                      Loading Permanent Delete Log...
                    </td>
                  </tr>
                ) : permanentDeleteLog.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="px-6 py-12 text-center text-slate-400">
                      No entry has ever been permanently deleted.
                    </td>
                  </tr>
                ) : (
                  permanentDeleteLog.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="px-4 py-3.5 whitespace-nowrap text-slate-600 text-xs">
                        {log.entry_date ? formatDate(log.entry_date) : '—'}
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap font-semibold text-slate-900 text-xs">{log.job_name || '—'}</td>
                      <td className="px-4 py-3.5 whitespace-nowrap font-medium text-slate-900 text-xs">{log.project_name || '—'}</td>
                      <td className="px-4 py-3.5 whitespace-nowrap text-xs font-semibold text-blue-600">{log.job_no || '—'}</td>
                      <td className="px-4 py-3.5 whitespace-nowrap text-xs">
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 font-mono">
                          {log.mpr_no || '—'}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-slate-800 text-xs">{log.item_name || '—'}</td>
                      <td className="px-4 py-3.5 whitespace-nowrap text-slate-500 text-xs">{log.entry_created_by_name || '—'}</td>
                      <td className="px-4 py-3.5 whitespace-nowrap text-amber-600 text-xs">{log.entry_deleted_by_name || '—'}</td>
                      <td className="px-4 py-3.5 whitespace-nowrap text-rose-600 font-semibold text-xs">
                        {log.permanently_deleted_by_name}
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap text-slate-500 text-xs">{formatDate(log.permanently_deleted_at)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB: JOB RECYCLE — every soft-deleted entry, with Restore + permanently erase */}
      {activeTab === 'recycle' && (
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
          <div className="p-6 border-b border-slate-200">
            <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <Recycle className="w-4 h-4 text-blue-600" /> Job Recycle
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Entries deleted by Users (from their own Job Entries) or by an Admin land here first. Restore brings an
              entry back into the live Reports list; permanently erasing it cannot be undone.
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200">
              <thead className="bg-slate-50 text-slate-500 text-[11px] uppercase tracking-wider">
                <tr>
                  <th className="px-4 py-3 text-left">Date</th>
                  <th className="px-4 py-3 text-left">Job Name</th>
                  <th className="px-4 py-3 text-left">Project</th>
                  <th className="px-4 py-3 text-left">Job No & Duration</th>
                  <th className="px-4 py-3 text-left">MPR No</th>
                  <th className="px-4 py-3 text-left">Item Name</th>
                  <th className="px-4 py-3 text-left">Logged By</th>
                  <th className="px-4 py-3 text-left">Deleted By</th>
                  <th className="px-4 py-3 text-left">Deleted At</th>
                  <th className="px-4 py-3 text-left">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {loadingRecycle ? (
                  <tr>
                    <td colSpan={10} className="px-6 py-12 text-center text-slate-400">
                      Loading Job Recycle bin...
                    </td>
                  </tr>
                ) : recycledEntries.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="px-6 py-12 text-center text-slate-400">
                      Job Recycle bin is empty — no deleted entries.
                    </td>
                  </tr>
                ) : (
                  recycledEntries.map((ent) => (
                    <tr key={ent.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="px-4 py-3.5 whitespace-nowrap text-slate-600 text-xs">{formatDate(ent.entry_date)}</td>
                      <td className="px-4 py-3.5 whitespace-nowrap font-semibold text-slate-900 text-xs">{ent.job_name}</td>
                      <td className="px-4 py-3.5 whitespace-nowrap font-medium text-slate-900 text-xs">{ent.project_name}</td>
                      <td className="px-4 py-3.5 whitespace-nowrap text-xs">
                        <div className="font-semibold text-blue-600">{ent.job_no}</div>
                        <div className="text-[10px] text-slate-400">{ent.job_duration}</div>
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap text-xs">
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 font-mono">
                          {ent.mpr_no}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-slate-800 text-xs">{ent.item_name}</td>
                      <td className="px-4 py-3.5 whitespace-nowrap text-slate-500 text-xs">{ent.user_name || 'User'}</td>
                      <td className="px-4 py-3.5 whitespace-nowrap text-rose-600 text-xs">{ent.deleted_by_name || '—'}</td>
                      <td className="px-4 py-3.5 whitespace-nowrap text-slate-500 text-xs">
                        {ent.deleted_at ? formatDate(ent.deleted_at) : '—'}
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap text-xs">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleRestoreEntry(ent.id)}
                            disabled={restoringEntryId === ent.id}
                            className="p-1.5 text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors disabled:opacity-50"
                            title="Restore this entry"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handlePermanentDelete(ent.id)}
                            disabled={erasingEntryId === ent.id}
                            className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg transition-colors disabled:opacity-50"
                            title="Permanently erase"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB: MPR EDIT LOG — every entry edit across every User, grouped by the day it
          happened, so an Admin can see at a glance which day which Job/MPR rows were
          touched (and by whom) without opening each entry's own history one at a time. */}
      {activeTab === 'editlog' && (
        // MprEditLog.tsx: Pending approvals (the Job Edit section below), Edit
        // history, and — with the mpr_followup layer — Needs update and People.
        <MprEditLog
          token={token}
          projects={projects}
          pendingCount={pendingJobEditRequests.length}
          canFollowup={editlogLayer('mpr_followup')}
          pendingSection={<>
        {/* Job Edit Approvals — pending first, so an Admin with "editlog" access sees
            what needs action before scrolling into the (much longer) permanent log
            below. Only an Admin/User account with the "editlog" module actually gets
            data back from GET /api/job-edits — this section simply doesn't render
            anything for anyone else since this whole tab is already gated the same way. */}
        <div>
          <div className="p-6 border-b border-slate-200">
            <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <Clock3 className="w-4 h-4 text-amber-600" /> Job Edit Approvals
              {pendingJobEditRequests.length > 0 && (
                <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">
                  {pendingJobEditRequests.length} pending
                </span>
              )}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Add MPR / Delete MPR / New Job requests a User submitted through Job Edit on an already Final
              Submitted Budget (via the can_job_edit permission) — each one needs your Approve or Reject before it takes effect.
            </p>
          </div>

          {jobEditActionError && (
            <div className="mx-6 mt-4 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
              {jobEditActionError}
            </div>
          )}

          {loadingJobEditRequests ? (
            <p className="text-xs text-slate-400 text-center py-10">Loading Job Edit requests...</p>
          ) : pendingJobEditRequests.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-10">No Job Edit requests are pending review.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {/* Tick several and approve / reject them together. */}
              <div className="px-6 py-2.5 flex flex-wrap items-center gap-3 bg-slate-50/70">
                <label className="flex items-center gap-2 text-xs font-medium text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    className="w-4 h-4 rounded accent-[color:var(--g-accent,#7f00ff)]"
                    checked={pendingJobEditRequests.length > 0 && pendingJobEditRequests.every((r) => selectedJobEditIds.has(r.id))}
                    onChange={(e) => setSelectedJobEditIds(e.target.checked ? new Set(pendingJobEditRequests.map((r) => r.id)) : new Set())}
                    disabled={bulkJobEditBusy}
                  />
                  Select all ({pendingJobEditRequests.length})
                </label>
                {selectedJobEditIds.size > 0 && (
                  <div className="flex items-center gap-2 ml-auto">
                    <span className="text-xs text-slate-500">{pendingJobEditRequests.filter((r) => selectedJobEditIds.has(r.id)).length} selected</span>
                    <button
                      type="button"
                      disabled={bulkJobEditBusy}
                      onClick={() => actOnSelectedJobEdits('approve')}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 transition-colors"
                    >
                      {bulkJobEditBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />} Approve selected
                    </button>
                    <button
                      type="button"
                      disabled={bulkJobEditBusy}
                      onClick={() => actOnSelectedJobEdits('reject')}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 disabled:opacity-50 transition-colors"
                    >
                      <XCircle className="w-3.5 h-3.5" /> Reject selected
                    </button>
                  </div>
                )}
              </div>
              {pendingJobEditRequests.map((r) => (
                <div key={r.id} className={`px-6 py-3.5 flex items-start gap-3 ${selectedJobEditIds.has(r.id) ? 'bg-violet-50/60' : ''}`}>
                  <input
                    type="checkbox"
                    aria-label="Select this request"
                    className="mt-1 w-4 h-4 rounded shrink-0 accent-[color:var(--g-accent,#7f00ff)]"
                    checked={selectedJobEditIds.has(r.id)}
                    onChange={() => toggleJobEditSelected(r.id)}
                    disabled={bulkJobEditBusy}
                  />
                  <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-semibold text-blue-600">
                        {r.job_no || (r.action === 'add_job' ? (r.payload || {}).job_name : '') || '—'}
                      </span>
                      <span
                        className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                          r.action === 'add_item'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : r.action === 'add_job'
                            ? 'bg-blue-50 text-blue-700 border-blue-200'
                            : 'bg-rose-50 text-rose-700 border-rose-200'
                        }`}
                      >
                        {r.action === 'add_item' ? 'Add MPR' : r.action === 'add_job' ? 'New Job' : 'Delete MPR'}
                      </span>
                    </div>
                    {(r.project_name || (r.payload as any)?.project_name) && (
                      <p className="text-xs font-semibold text-slate-600 mt-0.5 break-words">Project: {r.project_name || (r.payload as any)?.project_name}</p>
                    )}
                    <p className="text-sm text-slate-800 mt-1 break-words">{describeJobEditRequest(r)}</p>
                    {jobEditRequestReason(r) && (
                      <p className="text-xs text-slate-500 mt-1 italic break-words">Reason: {jobEditRequestReason(r)}</p>
                    )}
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Requested by {r.requested_by_name || '—'} on {formatDate(r.created_at) || r.created_at}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <button
                      type="button"
                      onClick={() => setJobEditDetails(r)}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 transition-colors"
                    >
                      <Eye className="w-3.5 h-3.5" /> Details
                    </button>
                    <button
                      type="button"
                      disabled={actingJobEditId === r.id}
                      onClick={() => actOnJobEditRequest(r.id, 'approve')}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 transition-colors"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" /> Approve
                    </button>
                    <button
                      type="button"
                      disabled={actingJobEditId === r.id}
                      onClick={() => actOnJobEditRequest(r.id, 'reject')}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 disabled:opacity-50 transition-colors"
                    >
                      <XCircle className="w-3.5 h-3.5" /> Reject
                    </button>
                  </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {recentlyReviewedJobEditRequests.length > 0 && (
            <div className="border-t border-slate-200">
              <p className="px-6 pt-3 pb-1 text-[11px] font-semibold text-slate-400 uppercase tracking-wide">
                Recently Reviewed
              </p>
              <div className="divide-y divide-slate-100">
                {recentlyReviewedJobEditRequests.map((r) => (
                  <div key={r.id} className="px-6 py-2.5 flex items-center justify-between gap-3">
                    <button type="button" onClick={() => setJobEditDetails(r)} className="text-xs text-slate-500 truncate text-left hover:text-blue-700 hover:underline" title="Details">
                      {describeJobEditRequest(r)}
                    </button>
                    <span
                      className={`text-[10px] font-semibold px-2 py-0.5 rounded-full flex-shrink-0 ${
                        r.status === 'approved'
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-rose-50 text-rose-700'
                      }`}
                    >
                      {r.status === 'approved' ? 'Approved' : 'Rejected'} by {r.reviewed_by_name || '—'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        {jobEditDetails && (
          <JobEditDetailsPopup
            r={jobEditDetails}
            token={token}
            acting={actingJobEditId === jobEditDetails.id}
            onClose={() => setJobEditDetails(null)}
            onAct={(action) => void actOnJobEditRequest(jobEditDetails.id, action)}
          />
        )}
</>}
        />
      )}

      {/* TAB 2: PROJECTS */}
      {activeTab === 'projects' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-1">
            <PhoneSheet label="Add Project" title={editingProject ? 'Edit Project' : 'Add New Project'} editing={editingProject !== null} onCancelEdit={() => { setEditingProject(null); setNewProjectName(''); setProjectEntryScope('team'); setProjectLocation({ lat: null, lng: null, label: null, radius: null }); setProjectAddress(''); setAddressFromMap(false); }} doneKey={projects.length}>
            <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
              <h3 className="text-lg font-bold text-slate-900 mb-4">
                {editingProject ? 'Edit Project' : 'Add New Project'}
              </h3>
              <form onSubmit={handleSaveProject} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1">
                    Project Name
                  </label>
                  <input
                    type="text"
                    required
                    value={newProjectName}
                    onChange={(e) => setNewProjectName(e.target.value)}
                    placeholder="e.g. Metro Rail Extension"
                    className="block w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1">
                    Project Location
                  </label>
                  {projectLocation.lat != null && projectLocation.lng != null ? (
                    <div className="flex items-center justify-between gap-2 px-3 py-2 bg-blue-50 border border-blue-100 rounded-xl">
                      <span className="inline-flex items-center gap-1.5 text-xs font-mono text-blue-800 truncate">
                        <MapPin className="w-3.5 h-3.5 shrink-0" />
                        {projectLocation.label || `${Number(projectLocation.lat).toFixed(6)}, ${Number(projectLocation.lng).toFixed(6)}`}
                        {projectLocation.radius != null && (
                          <span className="text-blue-500">· {projectLocation.radius >= 1000 ? `${(projectLocation.radius / 1000).toFixed(1)}km` : `${projectLocation.radius}m`} radius</span>
                        )}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => setShowLocationPicker(true)}
                          className="text-[11px] font-semibold text-blue-700 hover:text-blue-900 px-2 py-1 rounded-lg hover:bg-blue-100"
                        >
                          Change
                        </button>
                        <button
                          type="button"
                          onClick={() => setProjectLocation({ lat: null, lng: null, label: null, radius: null })}
                          className="text-[11px] font-semibold text-rose-600 hover:text-rose-800 px-2 py-1 rounded-lg hover:bg-rose-50"
                        >
                          Clear
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setShowLocationPicker(true)}
                      className="w-full flex items-center justify-center gap-1.5 px-3 py-2 bg-slate-50 hover:bg-slate-100 text-slate-600 text-xs font-semibold rounded-xl border border-dashed border-slate-300 transition-colors"
                    >
                      <MapPin className="w-3.5 h-3.5" />
                      Set Location on Map
                    </button>
                  )}
                  <p className="text-[11px] text-slate-400 mt-1">Optional — mark this project's site on a free map.</p>
                </div>
                <div>
                  <label htmlFor="project-address" className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1">Address</label>
                  <textarea
                    id="project-address"
                    data-testid="project-address"
                    rows={3}
                    maxLength={500}
                    value={projectAddress}
                    onChange={(e) => { setProjectAddress(e.target.value); setAddressFromMap(false); }}
                    placeholder="House, road, area, city"
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900/10 resize-y"
                  />
                  {addressFromMap ? (
                    <p className="text-[11px] text-emerald-700 mt-1" data-testid="project-address-from-map">Filled from the map pin. Edit it freely: the pin stays where it is.</p>
                  ) : (
                    <p className="text-[11px] text-slate-400 mt-1">Left empty, it is filled from the map when you set the location.</p>
                  )}
                </div>
                {editingProject && canSee('branches') && (
                  <>
                    <div>
                      <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1">Branch</label>
                      <SearchSelect
                        value={projectBranchLink}
                        onChange={(e) => {
                          const v = e.target.value;
                          setProjectBranchLink(v);
                          // Picking an existing Branch shows its own type.
                          const b = branches.find((x) => String(x.id) === v);
                          if (b) setProjectBranchType(b.branch_type === 'head_office' ? 'head_office' : 'project_site');
                        }}
                        className="block w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                      >
                        <option value="none">{editingProject.linked_branch_id ? 'Not linked (release this Branch)' : '— No Branch —'}</option>
                        {!editingProject.linked_branch_id && <option value="auto">New Branch with this Project's name (or the one already called that)</option>}
                        {branches.map((b) => {
                          const takenBy = b.project_id && b.project_id !== editingProject.id ? b.linked_project_name || 'another Project' : null;
                          return (
                            <option key={b.id} value={String(b.id)} disabled={!!takenBy}>
                              {b.branch_name} · {b.branch_type === 'project_site' ? 'Project Side' : 'Head Office'}
                              {takenBy ? ` — linked to ${takenBy}` : b.project_id && b.project_id === editingProject.id ? ' — this Project' : ' — free'}
                            </option>
                          );
                        })}
                      </SearchSelect>
                      <p className="text-[11px] text-slate-400 mt-1">The Branch this Project belongs to. A Branch can hold one Project; a Branch already linked elsewhere is greyed out.</p>
                    </div>
                    {projectBranchLink !== 'none' && (
                      <div>
                        <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1">Branch Type</label>
                        <div className="flex gap-2">
                          {(['head_office', 'project_site'] as const).map((t) => (
                            <button
                              key={t}
                              type="button"
                              onClick={() => setProjectBranchType(t)}
                              className={`flex-1 py-2 px-3 rounded-xl text-xs font-semibold border transition-colors ${
                                projectBranchType === t ? 'bg-blue-600 border-blue-600 text-white' : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                              }`}
                            >
                              {t === 'head_office' ? 'Head Office' : 'Project Side'}
                            </button>
                          ))}
                        </div>
                        <p className="text-[11px] text-slate-400 mt-1">
                          Which Weekend / Holiday calendar the people of this Branch follow (Admin Panel &rarr; Holidays). Changing it asks to confirm first.
                        </p>
                      </div>
                    )}
                  </>
                )}
                <ProjectEntrySharing
                  token={token}
                  value={projectEntryScope}
                  onChange={setProjectEntryScope}
                  projectId={editingProject ? editingProject.id : null}
                  savedScope={editingProject ? ((editingProject.entry_scope as EntryScope) || 'team') : null}
                  reloadKey={projectSharingReload}
                />
                <div className="flex space-x-3">
                  <button
                    type="submit"
                    className="flex-1 py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl text-sm transition-all shadow-sm"
                  >
                    {editingProject ? 'Update Project' : 'Add Project'}
                  </button>
                  {editingProject && (
                    <button
                      type="button"
                      onClick={() => { setEditingProject(null); setNewProjectName(''); setProjectEntryScope('team'); setProjectLocation({ lat: null, lng: null, label: null, radius: null }); setProjectAddress(''); setAddressFromMap(false); }}
                      className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-semibold rounded-xl border border-slate-200"
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </form>
            </div>
            </PhoneSheet>
          </div>

          <div className="lg:col-span-2">
            <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
              <div className="p-6 border-b border-slate-200">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div>
                    <h3 className="text-lg font-bold text-slate-900">Approved Projects List</h3>
                    <p className="text-xs text-slate-500">Users select projects strictly from this list</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {projectsLayer('merge_projects') && (
                      <button
                        type="button"
                        onClick={openProjectMergeLog}
                        className="text-xs px-2.5 py-1 rounded-full bg-white text-slate-600 font-medium border border-slate-200 hover:bg-slate-50 whitespace-nowrap"
                        title="Projects merged so far"
                      >
                        Merge log
                      </button>
                    )}
                    <span className="text-xs px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 font-medium border border-slate-200 whitespace-nowrap">
                      {activeProjects.length} Project{activeProjects.length === 1 ? '' : 's'}
                    </span>
                  </div>
                </div>
                <div className="mt-3 relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={projectListSearch}
                    onChange={(e) => setProjectListSearch(e.target.value)}
                    placeholder="Search projects..."
                    className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5" role="tablist" aria-label="Filter by Branch type">
                  {([
                    ['all', 'All'],
                    ['head_office', 'Head Office'],
                    ['project_site', 'Project Side'],
                    ['none', 'No Branch'],
                    ['archived', 'Archived']
                  ] as const).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      role="tab"
                      aria-selected={projectBranchFilter === k}
                      onClick={() => setProjectBranchFilter(k)}
                      className={`px-3 py-1 rounded-full text-[11px] font-semibold border transition-colors ${
                        projectBranchFilter === k ? 'bg-blue-600 border-blue-600 text-white' : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {label} ({projectBranchCounts[k]})
                    </button>
                  ))}
                </div>
              </div>
              <div className="divide-y divide-slate-200 max-h-[32rem] overflow-y-auto">
                {visibleProjects.length === 0 ? (
                  <p className="p-4 text-xs text-slate-400 text-center">No projects match your search.</p>
                ) : (
                  visibleProjects.map((p) => (
                    <div key={p.id} className="p-4 flex items-center justify-between hover:bg-slate-50/80 transition-colors">
                      <div className="flex items-center space-x-3">
                        <div className="bg-blue-50 text-blue-600 p-2 rounded-xl border border-blue-100">
                          <Building2 className="w-5 h-5" />
                        </div>
                        <div>
                          <span className="font-semibold text-slate-900 text-sm flex items-center gap-1.5 flex-wrap">
                            {p.project_name}
                            {p.linked_branch_id && (
                              <span
                                className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full border ${
                                  p.linked_branch_type === 'project_site'
                                    ? 'bg-amber-50 text-amber-700 border-amber-200'
                                    : 'bg-blue-50 text-blue-700 border-blue-200'
                                }`}
                                title={`Branch: ${p.linked_branch_name}`}
                              >
                                {p.linked_branch_type === 'project_site' ? 'Project Side' : 'Head Office'}
                              </span>
                            )}
                            {p.entry_scope && p.entry_scope !== 'team' && (
                              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full border bg-violet-50 text-violet-700 border-violet-200" title="Entry sharing">
                                {ENTRY_SCOPE_LABEL[p.entry_scope as EntryScope]}
                              </span>
                            )}
                          </span>
                          {p.linked_branch_id && p.linked_branch_name !== p.project_name && (
                            <span className="block text-[11px] text-slate-500">Branch: {p.linked_branch_name}</span>
                          )}
                          {p.location_lat != null && p.location_lng != null && (
                            <a
                              href={`https://www.openstreetmap.org/?mlat=${p.location_lat}&mlon=${p.location_lng}#map=17/${p.location_lat}/${p.location_lng}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 text-[11px] text-blue-700 hover:text-blue-900 hover:underline font-mono mt-0.5"
                              title="View on map"
                            >
                              <MapPin className="w-3 h-3 shrink-0" />
                              {p.location_label ? p.location_label : `${Number(p.location_lat).toFixed(5)}, ${Number(p.location_lng).toFixed(5)}`}
                              {p.location_radius != null && (
                                <span className="text-blue-400">· {Number(p.location_radius) >= 1000 ? `${(Number(p.location_radius) / 1000).toFixed(1)}km` : `${p.location_radius}m`}</span>
                              )}
                            </a>
                          )}
                          {p.address && (
                            <span className="flex items-start gap-1 text-[11px] text-slate-600 mt-0.5 whitespace-pre-line" data-testid="project-address-line">
                              <MapPin className="w-3 h-3 shrink-0 mt-0.5 text-slate-400" />
                              {p.address}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center space-x-2">
                        <button
                          onClick={() => {
                            setEditingProject(p);
                            setNewProjectName(p.project_name);
                            setProjectEntryScope((p.entry_scope as EntryScope) || 'team');
                            setProjectBranchLink(p.linked_branch_id ? String(p.linked_branch_id) : 'none');
                            setProjectBranchType(p.linked_branch_type === 'head_office' ? 'head_office' : 'project_site');
                            setProjectLocation({
                              lat: p.location_lat != null ? Number(p.location_lat) : null,
                              lng: p.location_lng != null ? Number(p.location_lng) : null,
                              label: p.location_label ?? null,
                              radius: p.location_radius != null ? Number(p.location_radius) : null
                            });
                            setProjectAddress(p.address ?? '');
                            setAddressFromMap(false);
                          }}
                          className="p-2 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
                          title="Edit project"
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                        {!isArchived(p) && projectsLayer('merge_projects') && (
                          <button
                            onClick={() => setMergeProject({ from: p, intoId: '', preview: null, busy: false })}
                            className="p-2 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
                            title="Merge into another Project"
                          >
                            <GitMerge className="w-4 h-4" />
                          </button>
                        )}
                        <button
                          onClick={() => handleArchive('projects', p)}
                          className="p-2 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
                          title={isArchived(p) ? 'Restore project' : 'Archive project'}
                        >
                          {isArchived(p) ? <ArchiveRestore className="w-4 h-4" /> : <Archive className="w-4 h-4" />}
                        </button>
                        <button
                          onClick={() => handleDeleteProject(p.id)}
                          className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                          title="Delete project"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
              {!projectListSearch && !showAllProjects && projects.length > LIST_PAGE_SIZE && (
                <div className="p-3 border-t border-slate-200 text-center">
                  <button
                    type="button"
                    onClick={() => setShowAllProjects(true)}
                    className="text-xs font-semibold text-blue-600 hover:text-blue-800"
                  >
                    Show all {projects.length} projects
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Branches — same layout as Projects above (form + searchable list) */}
      {activeTab === 'branches' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-1">
            <PhoneSheet label="Add Branch" title={editingBranch ? 'Edit Branch' : 'Add New Branch'} editing={editingBranch !== null} onCancelEdit={() => { setEditingBranch(null); setNewBranchName(''); setNewBranchType('head_office'); setBranchProjectLink('auto'); setBranchLocation({ lat: null, lng: null, label: null, radius: null }); }} doneKey={branches.length}>
            <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
              <h3 className="text-lg font-bold text-slate-900 mb-4">
                {editingBranch ? 'Edit Branch' : 'Add New Branch'}
              </h3>
              <form onSubmit={handleSaveBranch} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1">
                    Branch Name
                  </label>
                  <input
                    type="text"
                    required
                    value={newBranchName}
                    onChange={(e) => setNewBranchName(e.target.value)}
                    placeholder="e.g. Head Office"
                    className="block w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1">
                    Branch Type (Holiday Calendar)
                  </label>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setNewBranchType('head_office')}
                      className={`flex-1 py-2 px-3 rounded-xl text-xs font-semibold border transition-colors ${
                        newBranchType === 'head_office'
                          ? 'bg-blue-600 border-blue-600 text-white'
                          : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      Head Office
                    </button>
                    <button
                      type="button"
                      onClick={() => setNewBranchType('project_site')}
                      className={`flex-1 py-2 px-3 rounded-xl text-xs font-semibold border transition-colors ${
                        newBranchType === 'project_site'
                          ? 'bg-blue-600 border-blue-600 text-white'
                          : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      Project Side
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1">
                    Every Employee assigned to this Branch follows this group's Weekend/Holiday calendar (Admin Panel -&gt; Holidays).
                  </p>
                </div>
                {canSee('projects') ? (
                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1">
                      Linked Project (optional)
                    </label>
                    <SearchSelect
                      value={branchProjectLink}
                      onChange={(e) => {
                        const v = e.target.value;
                        setBranchProjectLink(v);
                        // A Branch with no pin of its own takes the Project's.
                        const p = projects.find((x) => String(x.id) === v);
                        if (p && branchLocation.lat == null && p.location_lat != null && p.location_lng != null) {
                          setBranchLocation({
                            lat: Number(p.location_lat),
                            lng: Number(p.location_lng),
                            label: p.location_label ?? null,
                            radius: p.location_radius != null ? Number(p.location_radius) : null
                          });
                        }
                      }}
                      className="block w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                    >
                      {!editingBranch?.project_id && <option value="auto">Same name as this Branch (link or create)</option>}
                      <option value="none">Not linked</option>
                      {projects.map((p) => {
                        const takenBy = p.linked_branch_id && p.linked_branch_id !== editingBranch?.id ? p.linked_branch_name : null;
                        return (
                          <option key={p.id} value={String(p.id)} disabled={!!takenBy}>
                            {p.project_name}
                            {takenBy ? ` — linked to ${takenBy}${p.linked_branch_type ? ` (${p.linked_branch_type === 'project_site' ? 'Project Side' : 'Head Office'})` : ''}` : p.linked_branch_id && p.linked_branch_id === editingBranch?.id ? ' — this Branch' : ' — free'}
                          </option>
                        );
                      })}
                    </SearchSelect>
                    <p className="text-[11px] text-slate-400 mt-1">
                      Leave it as it is for most Branches. A linked Project lets "Their Branch" check-in and Transfer find it, and its name and map location are kept the same as this Branch's.
                    </p>
                  </div>
                ) : editingBranch?.linked_project_name ? (
                  <p className="text-[11px] text-slate-500">
                    Linked Project: <span className="font-semibold text-slate-700">{editingBranch.linked_project_name}</span>
                  </p>
                ) : null}
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1">
                    Branch Location
                  </label>
                  {branchLocation.lat != null && branchLocation.lng != null ? (
                    <div className="flex items-center justify-between gap-2 px-3 py-2 bg-blue-50 border border-blue-100 rounded-xl">
                      <span className="inline-flex items-center gap-1.5 text-xs font-mono text-blue-800 truncate">
                        <MapPin className="w-3.5 h-3.5 shrink-0" />
                        {branchLocation.label || `${Number(branchLocation.lat).toFixed(6)}, ${Number(branchLocation.lng).toFixed(6)}`}
                        {branchLocation.radius != null && (
                          <span className="text-blue-500">· {branchLocation.radius >= 1000 ? `${(branchLocation.radius / 1000).toFixed(1)}km` : `${branchLocation.radius}m`} radius</span>
                        )}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => setShowBranchLocationPicker(true)}
                          className="text-[11px] font-semibold text-blue-700 hover:text-blue-900 px-2 py-1 rounded-lg hover:bg-blue-100"
                        >
                          Change
                        </button>
                        <button
                          type="button"
                          onClick={() => setBranchLocation({ lat: null, lng: null, label: null, radius: null })}
                          className="text-[11px] font-semibold text-rose-600 hover:text-rose-800 px-2 py-1 rounded-lg hover:bg-rose-50"
                        >
                          Clear
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setShowBranchLocationPicker(true)}
                      className="w-full flex items-center justify-center gap-1.5 px-3 py-2 bg-slate-50 hover:bg-slate-100 text-slate-600 text-xs font-semibold rounded-xl border border-dashed border-slate-300 transition-colors"
                    >
                      <MapPin className="w-3.5 h-3.5" />
                      Set Location on Map
                    </button>
                  )}
                  <p className="text-[11px] text-slate-400 mt-1">Optional — mark this branch's site on a free map.</p>
                </div>
                <div className="flex space-x-3">
                  <button
                    type="submit"
                    className="flex-1 py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl text-sm transition-all shadow-sm"
                  >
                    {editingBranch ? 'Update Branch' : 'Add Branch'}
                  </button>
                  {editingBranch && (
                    <button
                      type="button"
                      onClick={() => { setEditingBranch(null); setNewBranchName(''); setNewBranchType('head_office'); setBranchProjectLink('auto'); setBranchLocation({ lat: null, lng: null, label: null, radius: null }); }}
                      className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-semibold rounded-xl border border-slate-200"
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </form>
            </div>
            </PhoneSheet>
          </div>

          <div className="lg:col-span-2">
            <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
              <div className="p-6 border-b border-slate-200">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div>
                    <h3 className="text-lg font-bold text-slate-900">Branches List</h3>
                    <p className="text-xs text-slate-500">Company branches — Phase 1 (management only)</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {canSee('projects') && projectsLayer('edit_add') && (
                      <button
                        type="button"
                        onClick={openLinkChoose}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors"
                        title="Pick the Project for each Branch that has none (the closest-named one is suggested)"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        Link Branches…
                      </button>
                    )}
                    {canSee('projects') && (
                      <button
                        type="button"
                        onClick={openLinkByName}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors"
                        title="Link Branches to the Project with exactly the same name"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        Link by name
                      </button>
                    )}
                    {canSee('employees') && employeesLayer('edit_add') && (
                      <button
                        type="button"
                        onClick={openDivisionSync}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-700 hover:bg-slate-800 text-white text-xs font-semibold transition-colors"
                        title="Set every employee's Division from their Branch (Head Office / Project Side)"
                      >
                        Set Division from Branch
                      </button>
                    )}
                    <span className="text-xs px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 font-medium border border-slate-200 whitespace-nowrap">
                      {activeBranches.length} Branch{activeBranches.length === 1 ? '' : 'es'}
                    </span>
                  </div>
                </div>
                <div className="mt-3 relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={branchListSearch}
                    onChange={(e) => setBranchListSearch(e.target.value)}
                    placeholder="Search branches..."
                    className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5" role="tablist" aria-label="Filter Branches">
                  {([
                    ['active', 'All'],
                    ['head_office', 'Head Office'],
                    ['project_site', 'Project Side'],
                    ['no_project', 'No project'],
                    ['archived', 'Archived']
                  ] as const).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      role="tab"
                      aria-selected={branchListFilter === k}
                      onClick={() => setBranchListFilter(k)}
                      className={`px-3 py-1 rounded-full text-[11px] font-semibold border transition-colors ${
                        branchListFilter === k ? 'bg-blue-600 border-blue-600 text-white' : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {label} ({branchCounts[k]})
                    </button>
                  ))}
                </div>
              </div>
              <div className="divide-y divide-slate-200 max-h-[32rem] overflow-y-auto">
                {visibleBranches.length === 0 ? (
                  <p className="p-4 text-xs text-slate-400 text-center">No branches match your search.</p>
                ) : (
                  visibleBranches.map((b) => (
                    <div key={b.id} className="p-4 flex items-center justify-between hover:bg-slate-50/80 transition-colors">
                      <div className="flex items-center space-x-3">
                        <div className="bg-blue-50 text-blue-600 p-2 rounded-xl border border-blue-100">
                          <Building2 className="w-5 h-5" />
                        </div>
                        <div>
                          <span className="font-semibold text-slate-900 text-sm inline-flex items-center gap-1.5">
                            {b.branch_name}
                            <span
                              className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full border ${
                                b.branch_type === 'project_site'
                                  ? 'bg-amber-50 text-amber-700 border-amber-200'
                                  : 'bg-blue-50 text-blue-700 border-blue-200'
                              }`}
                            >
                              {b.branch_type === 'project_site' ? 'Project Side' : 'Head Office'}
                            </span>
                          </span>
                          {b.linked_project_name && (
                            <span className="block text-[11px] text-slate-500 mt-0.5">Attendance Project: {b.linked_project_name}</span>
                          )}
                          {b.location_lat != null && b.location_lng != null && (
                            <a
                              href={`https://www.openstreetmap.org/?mlat=${b.location_lat}&mlon=${b.location_lng}#map=17/${b.location_lat}/${b.location_lng}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 text-[11px] text-blue-700 hover:text-blue-900 hover:underline font-mono mt-0.5"
                              title="View on map"
                            >
                              <MapPin className="w-3 h-3 shrink-0" />
                              {b.location_label ? b.location_label : `${Number(b.location_lat).toFixed(5)}, ${Number(b.location_lng).toFixed(5)}`}
                              {b.location_radius != null && (
                                <span className="text-blue-400">· {Number(b.location_radius) >= 1000 ? `${(Number(b.location_radius) / 1000).toFixed(1)}km` : `${b.location_radius}m`}</span>
                              )}
                            </a>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center space-x-2">
                        <button
                          onClick={() => {
                            setEditingBranch(b);
                            setNewBranchName(b.branch_name);
                            setNewBranchType(b.branch_type === 'project_site' ? 'project_site' : 'head_office');
                            setBranchProjectLink(b.project_id ? String(b.project_id) : 'none');
                            setBranchLocation({
                              lat: b.location_lat != null ? Number(b.location_lat) : null,
                              lng: b.location_lng != null ? Number(b.location_lng) : null,
                              label: b.location_label ?? null,
                              radius: b.location_radius != null ? Number(b.location_radius) : null
                            });
                          }}
                          className="p-2 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
                          title="Edit branch"
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                        {!isArchived(b) && (
                          <button
                            onClick={() => setMergeBranch({ from: b, intoId: '', preview: null, busy: false })}
                            className="p-2 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
                            title="Merge into another Branch"
                          >
                            <GitMerge className="w-4 h-4" />
                          </button>
                        )}
                        <button
                          onClick={() => handleArchive('branches', b)}
                          className="p-2 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
                          title={isArchived(b) ? 'Restore branch' : 'Archive branch'}
                        >
                          {isArchived(b) ? <ArchiveRestore className="w-4 h-4" /> : <Archive className="w-4 h-4" />}
                        </button>
                        <button
                          onClick={() => handleDeleteBranch(b.id)}
                          className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                          title="Delete branch"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
              {!branchListSearch && !showAllBranches && branches.length > LIST_PAGE_SIZE && (
                <div className="p-3 border-t border-slate-200 text-center">
                  <button
                    type="button"
                    onClick={() => setShowAllBranches(true)}
                    className="text-xs font-semibold text-blue-600 hover:text-blue-800"
                  >
                    Show all {branches.length} branches
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: DATA IMPORT (Rate File + Budget Excel Import) */}
      {activeTab === 'imports' && (
        <div className="space-y-8">
          {/* Hidden file input shared by every "Import Excel" button */}
          <input
            ref={budgetFileInputRef}
            type="file"
            accept=".xlsx,.xls"
            onChange={handleBudgetFileSelected}
            className="hidden"
          />
          <input
            ref={rateFileInputRef}
            type="file"
            accept=".xlsx,.xls"
            onChange={handleRateFileSelected}
            className="hidden"
          />

          {/* Rate File Excel Import — reference data, not tied to any Budget */}
          <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
            <div className="flex items-start justify-between gap-4 flex-wrap mb-4">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Import Rate File</h3>
                <p className="text-xs text-slate-500 mt-1">
                  One Excel file with two sheets — <span className="font-semibold">"Rate"</span> (materials price list) and{' '}
                  <span className="font-semibold">"Materials Category"</span> (Head / Sub-1 / Sub-2 / Sub-3 tree) — both sheets
                  are imported together, with all their columns. Re-importing replaces whatever was saved before.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {rateFileSummary && (rateFileSummary.rate_count > 0 || rateFileSummary.category_count > 0) && (
                  <button
                    type="button"
                    onClick={openRateFileModal}
                    className="flex items-center gap-1.5 py-2 px-4 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 font-semibold rounded-xl shadow-sm transition-all text-sm whitespace-nowrap"
                  >
                    <Eye className="w-4 h-4" /> View
                  </button>
                )}
                <button
                  type="button"
                  onClick={triggerRateFileImport}
                  disabled={importingRateFile}
                  className="flex items-center gap-1.5 py-2 px-4 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl shadow-sm transition-all text-sm disabled:opacity-50 whitespace-nowrap"
                >
                  <Upload className="w-4 h-4" />
                  {importingRateFile ? 'Importing...' : 'Choose & Import Rate File'}
                </button>
              </div>
            </div>

            {rateFileSummary && (rateFileSummary.rate_count > 0 || rateFileSummary.category_count > 0) ? (
              <div className="flex items-center gap-4 flex-wrap bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-xs text-slate-600">
                <span className="flex items-center gap-1.5">
                  <ListChecks className="w-3.5 h-3.5 text-blue-600" />
                  <span className="font-semibold text-slate-900">{rateFileSummary.rate_count}</span> Rate row(s)
                </span>
                <span className="flex items-center gap-1.5">
                  <ListChecks className="w-3.5 h-3.5 text-blue-600" />
                  <span className="font-semibold text-slate-900">{rateFileSummary.category_count}</span> Materials Category row(s)
                </span>
                {rateFileSummary.original_filename && (
                  <span className="text-slate-400 truncate">
                    from <span className="font-medium text-slate-600">{rateFileSummary.original_filename}</span>
                    {rateFileSummary.imported_at && ` · ${formatDate(rateFileSummary.imported_at)}`}
                  </span>
                )}
              </div>
            ) : (
              <div className="text-center text-xs text-slate-400 bg-slate-50 border border-dashed border-slate-200 rounded-xl py-6 px-4">
                No Rate File imported yet.
              </div>
            )}
          </div>

          {/* Budget Excel Import */}
          <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
            <div className="flex items-start justify-between gap-4 flex-wrap mb-4">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Import Budget from Excel</h3>
                <p className="text-xs text-slate-500 mt-1">
                  Click "New Budget", give it a name, then import the Excel sheet into it. Every MRF No in the
                  sheet is added to the Approved MPR list, and every Project Name is added to the Approved
                  Project list, automatically. A new budget stays in <span className="font-semibold">Draft</span> and
                  is hidden from Users until you click <span className="font-semibold">Submit</span> on it below.
                </p>
              </div>
              {!showNewBudgetForm && (
                <button
                  type="button"
                  onClick={() => { setShowNewBudgetForm(true); setActiveBudgetId(null); setActiveBudgetName(''); }}
                  className="flex items-center gap-1.5 py-2 px-4 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl shadow-sm transition-all text-sm whitespace-nowrap"
                >
                  <FolderPlus className="w-4 h-4" /> New Budget
                </button>
              )}
            </div>

            {/* New Budget Name form */}
            {showNewBudgetForm && (
              <form onSubmit={handleCreateBudget} className="flex items-end gap-3 flex-wrap bg-slate-50 border border-slate-200 rounded-xl p-4 mb-4">
                <div className="flex-1 min-w-[220px]">
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">
                    Budget Name
                  </label>
                  <input
                    type="text"
                    required
                    autoFocus
                    value={newBudgetName}
                    onChange={(e) => setNewBudgetName(e.target.value)}
                    placeholder="e.g. FY2026 Q1 Budget"
                    className="block w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <button
                  type="submit"
                  disabled={creatingBudget}
                  className="py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl text-sm transition-all shadow-sm disabled:opacity-50"
                >
                  {creatingBudget ? 'Creating...' : 'Create Budget'}
                </button>
                <button
                  type="button"
                  onClick={() => { setShowNewBudgetForm(false); setNewBudgetName(''); }}
                  className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-semibold rounded-xl border border-slate-200"
                >
                  Cancel
                </button>
              </form>
            )}

            {/* Active budget ready for import */}
            {activeBudgetId && (
              <div className="flex items-center justify-between gap-4 flex-wrap bg-emerald-50 border border-emerald-200 rounded-xl p-4 mb-4">
                <div className="text-sm text-emerald-800">
                  Budget <span className="font-bold">"{activeBudgetName}"</span> is ready. Choose the Excel file to import its rows.
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => triggerBudgetImport(activeBudgetId)}
                    disabled={importingBudgetId === activeBudgetId}
                    className="flex items-center gap-1.5 py-2 px-4 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-xl shadow-sm transition-all text-sm disabled:opacity-50 whitespace-nowrap"
                  >
                    <Upload className="w-4 h-4" />
                    {importingBudgetId === activeBudgetId ? 'Importing...' : 'Choose & Import Excel'}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setActiveBudgetId(null); setActiveBudgetName(''); }}
                    className="p-2 text-emerald-700 hover:bg-emerald-100 rounded-lg transition-colors"
                    title="Done"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}

            {/* Existing budgets list */}
            {budgets.length > 0 ? (
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="min-w-full divide-y divide-slate-200">
                  <thead className="bg-slate-50 text-slate-500 text-[11px] uppercase tracking-wider">
                    <tr>
                      <th className="px-4 py-2.5 text-left">Budget Name</th>
                      <th className="px-4 py-2.5 text-left">Imported Rows</th>
                      <th className="px-4 py-2.5 text-left">Delivery Date Range</th>
                      <th className="px-4 py-2.5 text-left">Rate &amp; Category</th>
                      <th className="px-4 py-2.5 text-left">Status</th>
                      <th className="px-4 py-2.5 text-left">Created</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-sm">
                    {budgets.map((b) => (
                      <tr key={b.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="px-4 py-3 text-xs">
                          <button
                            type="button"
                            onClick={() => handleViewBudget(b)}
                            className="font-semibold text-blue-700 hover:text-blue-900 hover:underline text-left"
                            title="View full imported Excel data"
                          >
                            {b.budget_name}
                          </button>
                          {b.original_filename && (
                            <div className="flex items-center gap-1 text-slate-400 text-[10px] mt-0.5">
                              <FileSpreadsheet className="w-3 h-3" /> {b.original_filename}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-600 text-xs">{b.item_count ?? 0}</td>
                        <td className="px-4 py-3 text-xs">
                          {b.delivery_date_from || b.delivery_date_to ? (
                            <span className="inline-flex items-center gap-1 text-slate-600">
                              {formatDate(b.delivery_date_from) || '—'} <span className="text-slate-300">→</span> {formatDate(b.delivery_date_to) || '—'}
                            </span>
                          ) : (
                            <span className="text-slate-300">Not restricted</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <button
                            type="button"
                            onClick={() => handleApproveBudget(b)}
                            disabled={approvingBudgetId === b.id}
                            className="flex items-center gap-1.5 py-1.5 px-2.5 bg-white hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 text-slate-700 hover:text-emerald-700 font-semibold rounded-lg transition-all disabled:opacity-50 whitespace-nowrap"
                            title="Match Rate + Category onto every entry in this Budget from the Rate File"
                          >
                            <ListChecks className="w-3.5 h-3.5" />
                            {approvingBudgetId === b.id ? 'Calculating...' : 'Approve & Calculate'}
                          </button>
                          {b.rate_approved_at && (
                            <div className="text-[10px] text-slate-400 mt-1">
                              Last calculated {formatDate(b.rate_approved_at)}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          {b.is_published ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">
                              Published
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-500 border border-slate-200 font-semibold">
                              Draft — hidden from Users
                            </span>
                          )}
                          <div className="mt-1.5">
                            {b.is_published ? (
                              <button
                                type="button"
                                onClick={() => handlePublishBudget(b, false)}
                                disabled={publishingBudgetId === b.id}
                                className="text-[11px] font-semibold text-slate-500 hover:text-rose-600 underline disabled:opacity-50"
                                title="Hide this budget from Users again"
                              >
                                {publishingBudgetId === b.id ? 'Updating...' : 'Withdraw'}
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handlePublishBudget(b, true)}
                                disabled={publishingBudgetId === b.id}
                                className="flex items-center gap-1.5 py-1.5 px-2.5 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg transition-all disabled:opacity-50 whitespace-nowrap text-[11px]"
                                title="Make this budget visible to Users"
                              >
                                {publishingBudgetId === b.id ? 'Submitting...' : 'Submit'}
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-slate-500 text-xs">
                          {b.created_at ? formatDate(b.created_at) : 'N/A'}
                        </td>
                        <td className="px-4 py-3 text-right text-xs">
                          <div className="flex items-center justify-end gap-1">
                            <button
                              onClick={() => openSubmissionsModal(b)}
                              className="p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors"
                              title="See who has Final Submitted this budget, and unlock them if needed"
                            >
                              <Unlock className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => openRangeModal(b)}
                              className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
                              title="Set allowed Delivery Date range for this budget"
                            >
                              <Calendar className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => handleViewBudget(b)}
                              className="p-1.5 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                              title="View full imported data"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            {b.has_file && (
                              <button
                                onClick={() => handleDownloadBudgetFile(b.id, b.budget_name)}
                                className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                                title="Download the original Excel file"
                              >
                                <Download className="w-4 h-4" />
                              </button>
                            )}
                            <button
                              onClick={() => triggerBudgetImport(b.id)}
                              disabled={importingBudgetId === b.id}
                              className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors disabled:opacity-50"
                              title="Import more rows into this budget"
                            >
                              <Upload className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => handleRemoveUnusedItems(b.id)}
                              className="p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors"
                              title="Remove unused rows (rows with entries already submitted are kept)"
                            >
                              <Eraser className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => handleDeleteBudget(b.id)}
                              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                              title="Delete budget (permanently deletes the budget and every Job/Entry under it)"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              !showNewBudgetForm && !activeBudgetId && (
                <p className="text-xs text-slate-400">No budgets yet. Click "New Budget" to import your first Excel sheet.</p>
              )
            )}
          </div>

          {/* Delivery Date "minimum lead time" — see DeliveryDateConditionsPanel.tsx */}
          <DeliveryDateConditionsPanel token={token} />
        </div>
      )}

      {/* TAB 3: MPR NUMBERS */}
      {activeTab === 'mprs' && (
        <div className="space-y-8">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-1">
            <PhoneSheet label="Add MPR No" title={editingMpr ? 'Edit MPR No' : 'Add New MPR No'} editing={editingMpr !== null} onCancelEdit={() => { setEditingMpr(null); setNewMprNo(''); }} doneKey={mprNumbers.length}>
            <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
              <h3 className="text-lg font-bold text-slate-900 mb-4">
                {editingMpr ? 'Edit MPR No' : 'Add New MPR No'}
              </h3>
              <form onSubmit={handleSaveMpr} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1">
                    MPR Number
                  </label>
                  <input
                    type="text"
                    required
                    value={newMprNo}
                    onChange={(e) => setNewMprNo(e.target.value)}
                    placeholder="e.g. MPR-2026-006"
                    className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div className="flex space-x-3">
                  <button
                    type="submit"
                    className="flex-1 py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl text-sm transition-all shadow-sm"
                  >
                    {editingMpr ? 'Update MPR' : 'Add MPR'}
                  </button>
                  {editingMpr && (
                    <button
                      type="button"
                      onClick={() => { setEditingMpr(null); setNewMprNo(''); }}
                      className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-semibold rounded-xl border border-slate-200"
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </form>
            </div>
            </PhoneSheet>
          </div>

          <div className="lg:col-span-2">
            <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
              <div className="p-6 border-b border-slate-200">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div>
                    <h3 className="text-lg font-bold text-slate-900">Approved MPR Numbers List</h3>
                    <p className="text-xs text-slate-500">Users select MPR numbers strictly from this list</p>
                  </div>
                  <span className="text-xs px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 font-medium border border-slate-200 whitespace-nowrap">
                    {mprNumbers.length} MPR{mprNumbers.length === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="mt-3 relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={mprListSearch}
                    onChange={(e) => setMprListSearch(e.target.value)}
                    placeholder="Search MPR numbers..."
                    className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>
              <div className="divide-y divide-slate-200 max-h-[32rem] overflow-y-auto">
                {visibleMprNumbers.length === 0 ? (
                  <p className="p-4 text-xs text-slate-400 text-center">No MPR numbers match your search.</p>
                ) : (
                  visibleMprNumbers.map((m) => (
                    <div key={m.id} className="p-4 flex items-center justify-between hover:bg-slate-50/80 transition-colors">
                      <div className="flex items-center space-x-3">
                        <div className="bg-indigo-50 text-indigo-600 p-2 rounded-xl border border-indigo-100">
                          <FileText className="w-5 h-5" />
                        </div>
                        <span className="font-mono font-semibold text-slate-900 text-sm">{m.mpr_no}</span>
                      </div>
                      <div className="flex items-center space-x-2">
                        <button
                          onClick={() => { setEditingMpr(m); setNewMprNo(m.mpr_no); }}
                          className="p-2 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
                          title="Edit MPR"
                        >
                          <Edit2 className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleDeleteMpr(m.id)}
                          className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                          title="Delete MPR"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
              {!mprListSearch && !showAllMprs && mprNumbers.length > LIST_PAGE_SIZE && (
                <div className="p-3 border-t border-slate-200 text-center">
                  <button
                    type="button"
                    onClick={() => setShowAllMprs(true)}
                    className="text-xs font-semibold text-blue-600 hover:text-blue-800"
                  >
                    Show all {mprNumbers.length} MPR numbers
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
        </div>
      )}

      {/* TAB 4: USERS */}
      {/* While an account's Manage page or Module Access is open the Users
          page sits behind it, hidden — the last drawing is reused (same
          element, so React skips it). Drawn fresh once they close. */}
      {activeTab === 'users' && (
        <div className={managingModulesFor || managingUserId != null ? 'hidden' : undefined}>
        {(managingModulesFor || managingUserId != null) && frozenUsersTab.current ? frozenUsersTab.current : (frozenUsersTab.current = (
        <div className="space-y-6">
          {/* Add New User Form */}
          <PhoneSheet label="Add New User" doneKey={users.length}>
          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-6">
            <h3 className="text-lg font-bold text-slate-900 mb-1">Add New User</h3>
            <p className="text-xs text-slate-500 mb-4">
              Create an account for a User or Admin. There is no public sign-up — accounts are only created here.
            </p>
            <form onSubmit={handleCreateUser} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
              <div className="sm:col-span-2 lg:col-span-5 space-y-2">
                <span className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600">Login for</span>
                <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5" role="radiogroup" aria-label="Login for">
                  {(
                    [
                      ['employee', 'An employee'],
                      ['other', 'Not an employee']
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      role="radio"
                      aria-checked={newUserFor === k}
                      onClick={() => setNewUserFor(k)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-md ${newUserFor === k ? 'bg-white shadow-sm text-blue-700' : 'text-slate-600'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-slate-500">
                  A <b>new joiner</b> doesn&rsquo;t start here — open their onboarding in HR Operations → Onboarding → New Joiners; it makes the Employee and the login together.
                </p>
                {newUserFor === 'employee' ? (
                  <div className="max-w-xl">
                    <SearchSelect
                      value={newUserEmployeeId}
                      onFocus={() => {
                        if (employeesNoLogin) return;
                        fetch(apiUrl('/api/users/employees-without-login'), { headers: { Authorization: `Bearer ${token}` } })
                          .then((r) => (r.ok ? r.json() : []))
                          .then(setEmployeesNoLogin)
                          .catch(() => setEmployeesNoLogin([]));
                      }}
                      onChange={(e) => {
                        setNewUserEmployeeId(e.target.value);
                        const emp = (employeesNoLogin || []).find((x) => String(x.id) === e.target.value);
                        if (emp) {
                          setNewUserName(emp.name);
                          setNewUserEmail(emp.email || '');
                        }
                      }}
                      aria-label="Employee"
                      className="block w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm"
                    >
                      <option value="">— Select an employee with no login —</option>
                      {(employeesNoLogin || []).map((x) => (
                        <option key={x.id} value={x.id}>
                          {[x.name, x.employee_id, x.designation, x.department].filter(Boolean).join(' · ')}
                        </option>
                      ))}
                    </SearchSelect>
                    <p className="text-[11px] text-slate-500 mt-1">They sign in with their Employee ID.</p>
                  </div>
                ) : (
                  <div className="max-w-xl">
                    <input
                      value={newUserReason}
                      onChange={(e) => setNewUserReason(e.target.value)}
                      placeholder="Who is this? e.g. External auditor, IT vendor, system account"
                      aria-label="Who is this login for"
                      className="block w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none placeholder-slate-400"
                    />
                  </div>
                )}
              </div>
              <div className="lg:col-span-1">
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Full Name</label>
                <input
                  type="text"
                  required={newUserFor === 'other'}
                  readOnly={newUserFor === 'employee'}
                  value={newUserName}
                  onChange={(e) => setNewUserName(e.target.value)}
                  placeholder={newUserFor === 'employee' ? 'From the employee' : 'John Doe'}
                  className="block w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none placeholder-slate-400"
                />
              </div>
              <div className="lg:col-span-1">
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Email</label>
                <input
                  type="email"
                  required={newUserFor === 'other'}
                  value={newUserEmail}
                  onChange={(e) => setNewUserEmail(e.target.value)}
                  placeholder="user@company.com"
                  className="block w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none placeholder-slate-400"
                />
              </div>
              <div className="lg:col-span-1">
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Password</label>
                <input
                  type="text"
                  required
                  minLength={PASSWORD_MIN}
                  value={newUserPassword}
                  onChange={(e) => setNewUserPassword(e.target.value)}
                  placeholder={PASSWORD_HINT}
                  className="block w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none placeholder-slate-400"
                />
              </div>
              <div className="lg:col-span-1">
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Role</label>
                {isSuperAdmin ? (
                  <select
                    value={newUserRole}
                    onChange={(e) => setNewUserRole(e.target.value as 'user' | 'admin')}
                    className="block w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none cursor-pointer"
                  >
                    <option value="user">User</option>
                    <option value="admin">Admin</option>
                  </select>
                ) : (
                  <div
                    className="block w-full px-3 py-2 bg-slate-100 border border-slate-200 rounded-xl text-slate-500 text-sm"
                    title="Only the Superadmin can create Admin accounts"
                  >
                    User
                  </div>
                )}
              </div>
              <div className="lg:col-span-1">
                <button
                  type="submit"
                  disabled={creatingUser}
                  className="w-full flex items-center justify-center gap-1.5 py-2 px-4 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl shadow-sm transition-all text-sm disabled:opacity-50"
                >
                  <Plus className="w-4 h-4" />
                  {creatingUser ? 'Creating...' : 'Create User'}
                </button>
              </div>
            </form>
          </div>
          </PhoneSheet>

          {/* Bulk Add Users — SL, Project Name, Password only. These accounts log in
              with Project Name (spaces ignored) + Password instead of email. */}
          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-6">
            <button
              type="button"
              onClick={() => setShowBulkUsers((v) => !v)}
              className="w-full flex items-center justify-between text-left"
            >
              <div>
                <h3 className="text-lg font-bold text-slate-900">Bulk Add Users</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Add many Project logins at once — SL, Project Name, Password. These users sign in with
                  their Project Name (no spaces) + Password.
                </p>
              </div>
              <Upload className="w-5 h-5 text-slate-400 flex-shrink-0" />
            </button>

            {showBulkUsers && (
              <div className="mt-5 space-y-4">
                <input
                  ref={bulkUsersFileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleBulkUsersFileSelected}
                  className="hidden"
                />
                <div className="flex items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <p className="text-xs text-slate-500">
                    Upload an Excel/CSV with <span className="font-semibold text-slate-700">SL, Project Name, Password</span> columns
                    (SL is optional — column names are matched loosely).
                  </p>
                  <button
                    type="button"
                    onClick={triggerBulkUsersFileImport}
                    className="flex items-center gap-1.5 py-2 px-3 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-xl text-xs transition-all shadow-sm whitespace-nowrap"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" /> Import from Excel
                  </button>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">
                    Or paste rows — Project Name, Password per line
                  </label>
                  <div className="flex gap-2">
                    <textarea
                      value={bulkPasteText}
                      onChange={(e) => setBulkPasteText(e.target.value)}
                      placeholder={"Riverside Tower, ab12cd\nGreenfield Plaza, xy98zt"}
                      rows={3}
                      className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-xs font-mono focus:ring-2 focus:ring-blue-600 focus:outline-none placeholder-slate-400"
                    />
                    <button
                      type="button"
                      onClick={handleParseBulkPaste}
                      disabled={!bulkPasteText.trim()}
                      className="self-start px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-xs transition-colors disabled:opacity-40"
                    >
                      Fill rows below
                    </button>
                  </div>
                </div>

                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <table className="min-w-full divide-y divide-slate-200">
                    <thead className="bg-slate-50 text-slate-500 text-[11px] uppercase tracking-wider">
                      <tr>
                        <th className="px-3 py-2 text-left w-14">SL</th>
                        <th className="px-3 py-2 text-left">Project Name</th>
                        <th className="px-3 py-2 text-left w-40">Password (6 chars)</th>
                        <th className="px-3 py-2 w-10"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {bulkRows.map((row, idx) => (
                        <tr key={idx}>
                          <td className="px-3 py-2 text-xs text-slate-500">{idx + 1}</td>
                          <td className="px-3 py-2">
                            <input
                              type="text"
                              value={row.project_name}
                              onChange={(e) => updateBulkRow(idx, 'project_name', e.target.value)}
                              placeholder="Project Name"
                              className="block w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 text-xs focus:ring-2 focus:ring-blue-600 focus:outline-none placeholder-slate-400"
                            />
                          </td>
                          <td className="px-3 py-2">
                            <input
                              type="text"
                              value={row.password}
                              onChange={(e) => updateBulkRow(idx, 'password', e.target.value.slice(0, 6))}
                              maxLength={6}
                              placeholder="6 characters"
                              className="block w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 text-xs font-mono focus:ring-2 focus:ring-blue-600 focus:outline-none placeholder-slate-400"
                            />
                          </td>
                          <td className="px-3 py-2 text-right">
                            <button
                              type="button"
                              onClick={() => removeBulkRow(idx)}
                              className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                              title="Remove row"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={addBulkRow}
                    className="flex items-center gap-1.5 py-2 px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-xs transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Row
                  </button>
                  <button
                    type="button"
                    onClick={handleBulkImport}
                    disabled={bulkImporting}
                    className="flex items-center gap-1.5 py-2 px-4 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl shadow-sm transition-all text-xs disabled:opacity-50"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {bulkImporting ? 'Importing...' : 'Import Users'}
                  </button>
                </div>

                {bulkResult && (bulkResult.created.length > 0 || bulkResult.skipped.length > 0) && (
                  <div className="border border-slate-200 rounded-xl divide-y divide-slate-200 text-xs">
                    {bulkResult.created.length > 0 && (
                      <div className="p-3">
                        <p className="font-semibold text-emerald-700 mb-1.5">
                          Created ({bulkResult.created.length})
                        </p>
                        <ul className="space-y-0.5 text-slate-600">
                          {bulkResult.created.map((r) => (
                            <li key={`c-${r.sl}`}>
                              SL {r.sl}: <span className="font-medium text-slate-900">{r.project_name}</span>
                              {r.username && <span className="text-slate-400"> — login: {r.username}</span>}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {bulkResult.skipped.length > 0 && (
                      <div className="p-3">
                        <p className="font-semibold text-rose-700 mb-1.5">
                          Skipped ({bulkResult.skipped.length})
                        </p>
                        <ul className="space-y-0.5 text-slate-600">
                          {bulkResult.skipped.map((r) => (
                            <li key={`s-${r.sl}`}>
                              SL {r.sl}: <span className="font-medium text-slate-900">{r.project_name || '(blank)'}</span>
                              <span className="text-rose-500"> — {r.reason}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-clip">
          <div className="p-6 pb-3 flex flex-col gap-4">
            <div>
              <h3 className="text-lg font-bold text-slate-900">User Management</h3>
              <p className="text-xs text-slate-500">
                {isSuperAdmin
                  ? 'Manage system users, promote/demote Admins, and set which Admin Panel modules each Admin can access.'
                  : 'Manage system users. Only the Superadmin can change roles or an Admin\u2019s module access.'}
              </p>
            </div>
          </div>
          {/* Search, filters and buttons stay at the top while the list
              scrolls (a computer); the column titles stick right under them. */}
          <div ref={usersBarRef} className="md:sticky md:top-16 z-20 bg-white/95 backdrop-blur-sm px-6 pt-1 pb-4 border-b border-slate-200">
            {/* Search (name / Login ID) + role filter \u2014 narrows filteredUsers below
                without touching the `users` state other tabs on this page depend on. */}
            {/* Phone: search on its own line, Role + Department side by side,
                the buttons wrapping below — one row that never wraps squeezed
                the search to nothing and pushed the buttons off the screen. */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-auto">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={userSearchText}
                  onChange={(e) => setUserSearchText(e.target.value)}
                  placeholder="Search name or Login ID..."
                  className="w-full sm:w-56 pl-8 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-xs focus:ring-2 focus:ring-blue-600 focus:outline-none placeholder-slate-400"
                />
              </div>
              <div className="flex gap-2 w-full sm:w-auto">
              <div className="relative flex-1 sm:flex-none min-w-0">
                <Filter className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <select
                  value={userRoleFilter}
                  onChange={(e) => setUserRoleFilter(e.target.value as typeof userRoleFilter)}
                  className="w-full sm:w-auto pl-8 pr-7 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-xs focus:ring-2 focus:ring-blue-600 focus:outline-none cursor-pointer appearance-none"
                >
                  <option value="all">All Roles</option>
                  <option value="superadmin">Superadmin</option>
                  <option value="admin">Admin</option>
                  <option value="user">User</option>
                </select>
              </div>
              <div className="flex-1 sm:flex-none min-w-0">
              <SearchSelect
                aria-label="Department filter"
                value={userDeptFilter}
                onChange={(e) => setUserDeptFilter(e.target.value)}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-xs focus:ring-2 focus:ring-blue-600 focus:outline-none cursor-pointer sm:max-w-[11rem]"
              >
                <option value="">All departments</option>
                {[...new Set(users.map((u) => (u.department || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)).map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
                <option value="__none__">No department</option>
              </SearchSelect>
              </div>
              </div>
              <div className="flex flex-wrap gap-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => setShowAccessTemplates(true)}
                className="flex-1 sm:flex-none justify-center flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-200 rounded-full sm:rounded-xl text-slate-700 text-xs font-semibold hover:bg-slate-50 whitespace-nowrap"
              >
                <LayoutTemplate className="w-3.5 h-3.5" /> Access Templates
              </button>
              {isSuperAdmin && (
                <button
                  type="button"
                  onClick={() => setShowPhotoRequests(true)}
                  className="flex-1 sm:flex-none justify-center flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-200 rounded-full sm:rounded-xl text-slate-700 text-xs font-semibold hover:bg-slate-50 whitespace-nowrap"
                >
                  <UserCheck className="w-3.5 h-3.5" /> Photo approvals
                  {photoRequestCount > 0 && <span className="ml-0.5 min-w-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] leading-[18px] text-center">{photoRequestCount}</span>}
                </button>
              )}
              {usersLayer('password_requests') && (
                <button
                  type="button"
                  onClick={() => setShowPasswordRequests(true)}
                  className="flex-1 sm:flex-none justify-center flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-200 rounded-full sm:rounded-xl text-slate-700 text-xs font-semibold hover:bg-slate-50 whitespace-nowrap"
                >
                  <KeyRound className="w-3.5 h-3.5" /> Password requests
                </button>
              )}
              {usersLayer('app_updates') && (
                <button
                  type="button"
                  onClick={() => setShowAppUpdates(true)}
                  className="flex-1 sm:flex-none justify-center flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-200 rounded-full sm:rounded-xl text-slate-700 text-xs font-semibold hover:bg-slate-50 whitespace-nowrap"
                >
                  <Smartphone className="w-3.5 h-3.5" /> App updates
                </button>
              )}
              {usersLayer('merge_accounts') && (
                <button
                  type="button"
                  onClick={() => setShowMergeAccounts(true)}
                  title="A login made by hand and the login the employee import made for the same person — merge them into one"
                  className="flex-1 sm:flex-none justify-center flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-200 rounded-full sm:rounded-xl text-slate-700 text-xs font-semibold hover:bg-slate-50 whitespace-nowrap"
                >
                  <GitMerge className="w-3.5 h-3.5" /> Merge accounts
                </button>
              )}
              </div>
            </div>
          </div>
          {/* Quick filters — one tap narrows the list to accounts with a given
              switch on (counts are for the whole list, not the current search). */}
          <div className="px-6 py-3 border-b border-slate-100 flex flex-wrap items-center gap-1.5">
            {USER_STATUS_FILTERS.map((f) => {
              const active = userStatusFilter === f.key;
              return (
                <button
                  key={f.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setUserStatusFilter(active ? 'all' : f.key)}
                  className={`text-[11px] font-semibold px-2.5 py-1 rounded-full border transition-colors ${active ? f.on : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}
                >
                  {f.label} <span className={active ? 'text-white/80' : 'text-slate-400'}>{users.filter(f.match).length}</span>
                </button>
              );
            })}
            <span className="w-px h-4 bg-slate-200 mx-1" aria-hidden="true" />
            {USER_ACCESS_FILTERS.filter((f) => !f.deptRole || users.some((u) => u.dept_head_of !== undefined)).map((f) => {
              const count = users.filter(f.match).length;
              const active = userAccessFilter === f.key;
              return (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setUserAccessFilter(active ? 'all' : f.key)}
                  className={`text-[11px] font-semibold px-2.5 py-1 rounded-full border transition-colors ${
                    active ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {f.label} <span className={active ? 'text-white/80' : 'text-slate-400'}>{count}</span>
                </button>
              );
            })}
            {(userSearchText || userRoleFilter !== 'all' || userAccessFilter !== 'all' || userStatusFilter !== 'all' || userDeptFilter) && (
              <span className="ml-auto text-[11px] text-slate-500">
                Showing {filteredUsers.length} of {users.length} users
              </span>
            )}
          </div>

          <AppAccessBanner
            token={token}
            users={users}
            viewer={{ isSuperAdmin, canGrantModuleAccess }}
            showingOff={userAccessFilter === 'app_off'}
            onShowOff={() => setUserAccessFilter('app_off')}
            onDone={() => fetchAllData()}
          />

          <div className="flex flex-col-reverse sm:flex-row items-start sm:items-center justify-between gap-2 px-5 py-2 border-b border-slate-100">
            <span className="text-[11.5px] text-slate-500">
              {filteredUsers.length.toLocaleString()} {filteredUsers.length === 1 ? 'user' : 'users'}
              {userGrouping.grouped && userDeptGroups.size > 0 ? ` in ${userDeptGroups.size} ${userDeptGroups.size === 1 ? 'department' : 'departments'}` : ''}
            </span>
            <GroupByBar
              mode={userGrouping.mode}
              onMode={userGrouping.setMode}
              allFolded={allUserDeptsFolded}
              onFoldAll={() => userGrouping.foldAll([...userDeptGroups.keys()])}
              onUnfoldAll={userGrouping.unfoldAll}
            />
          </div>

          {selectedUserIds.size > 0 && (
            <UserBulkBar
              token={token}
              selected={users.filter((x) => selectedUserIds.has(x.id))}
              templates={accessTemplates}
              viewer={{ isSuperAdmin, canGrantModuleAccess }}
              onClear={() => setSelectedUserIds(new Set())}
              onDone={() => fetchAllData()}
              onOpenTemplates={() => setShowAccessTemplates(true)}
              onOpenModuleAccess={canGrantModuleAccess ? (list) => openManageModules(list) : undefined}
              projects={projects}
            />
          )}

          {/* Simple list: who, role, what they can access at a glance, last
              login. Every switch lives in the "Manage" side panel
              (UserAccessDrawer) with a plain-language description. */}
          {filteredUsers.length === 0 ? (
            <div className="px-4 py-10 text-center text-sm text-slate-400">No users match your search.</div>
          ) : (
            <>
              <table className="hidden md:table w-full divide-y divide-slate-200">
                <thead className="sticky z-10 bg-slate-50 text-slate-500 text-[11px] uppercase tracking-wider shadow-[0_1px_0_rgb(226,232,240)]" style={{ top: 64 + usersBarH }}>
                  <tr>
                    <th className="pl-5 pr-1 py-2.5 w-8">
                      {(() => {
                        const selectable = filteredUsers.filter((x) => canEditUserFeatures(x, { isSuperAdmin, canGrantModuleAccess }));
                        const all = selectable.length > 0 && selectable.every((x) => selectedUserIds.has(x.id));
                        return (
                          <input
                            type="checkbox"
                            aria-label="Select all"
                            checked={all}
                            disabled={selectable.length === 0}
                            onChange={() =>
                              setSelectedUserIds((prev) => {
                                const next = new Set(prev);
                                selectable.forEach((x) => (all ? next.delete(x.id) : next.add(x.id)));
                                return next;
                              })
                            }
                          />
                        );
                      })()}
                    </th>
                    <th className="px-3 py-2.5 text-left">User</th>
                    <th className="px-3 py-2.5 text-left">Department</th>
                    <th className="px-3 py-2.5 text-left w-28">Role</th>
                    <th className="px-3 py-2.5 text-left">Access</th>
                    {canSeeLoginLocation && <th className="px-3 py-2.5 text-left w-56">Last Login</th>}
                    <th className="px-5 py-2.5 text-right w-28"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {pagedUsers.map((u, i) => {
                    const dk = (u.department || '').trim();
                    const head = userGrouping.grouped && (i === 0 || (pagedUsers[i - 1].department || '').trim() !== dk);
                    const folded = userGrouping.grouped && userGrouping.folded.has(dk);
                    return (
                    <React.Fragment key={u.id}>
                    {head && (
                      <DeptHeaderRow
                        colSpan={canSeeLoginLocation ? 7 : 6}
                        department={dk}
                        stats={userDeptStats(dk)}
                        folded={folded}
                        onToggle={() => userGrouping.toggle(dk)}
                        lead={deptSelectBox(dk)}
                      />
                    )}
                    {!folded && (
                    <tr
                      onClick={() => openManageUser(u.id)}
                      className={`transition-colors cursor-pointer ${selectedUserIds.has(u.id) ? 'bg-blue-50/60' : 'hover:bg-slate-50/80'}`}
                    >
                      <td className="pl-5 pr-1 py-3" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`Select ${u.name}`}
                          checked={selectedUserIds.has(u.id)}
                          disabled={!canEditUserFeatures(u, { isSuperAdmin, canGrantModuleAccess })}
                          onChange={() => toggleUserSelected(u.id)}
                        />
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <UserAvatar userId={u.id} name={u.name} token={token} className="w-9 h-9 text-xs" color="var(--g-gradient)" />
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 truncate">{u.name}</div>
                            <div className="text-xs text-slate-500 truncate">{u.username ? <><span className="font-mono">{u.username}</span>{u.email ? ` · ${u.email}` : ''}</> : u.email || '—'}</div>
                          </div>
                        </div>
                      </td>
                      {/* From the linked Employee record; none = not an employee. */}
                      <td className="px-3 py-3 text-xs">
                        {u.department ? <span className="text-slate-700">{u.department}</span> : <span className="text-slate-400">—</span>}
                      </td>
                      <td className="px-3 py-3">
                        <span className={`inline-block text-[11px] font-semibold px-2 py-0.5 rounded-full border ${ROLE_BADGE[u.role]}`}>{ROLE_LABEL[u.role]}</span>
                        {!!u.is_blocked && (
                          <span className="ml-1 inline-block text-[11px] font-semibold px-2 py-0.5 rounded-full border border-rose-200 bg-rose-50 text-rose-700" title={u.blocked_reason || undefined}>
                            Blocked
                          </span>
                        )}
                        {!u.is_blocked && u.employee_active === false && (
                          <span className="ml-1 inline-block text-[11px] font-semibold px-2 py-0.5 rounded-full border border-slate-300 bg-slate-100 text-slate-600">Inactive</span>
                        )}
                        {u.role !== 'superadmin' && u.app_on === false && (
                          <span className="ml-1 inline-block text-[11px] font-semibold px-2 py-0.5 rounded-full border border-orange-200 bg-orange-50 text-orange-700" title="Can't sign in to the Mobile App">
                            No app
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <UserAccessChips u={u} projectCount={projectIdsForUser(u.id).size} />
                      </td>
                      {canSeeLoginLocation && (
                        <td className="px-3 py-3 text-xs" onClick={(e) => e.stopPropagation()}>
                          {u.last_login_lat != null && u.last_login_lng != null ? (
                            <LastLoginAddress lat={Number(u.last_login_lat)} lng={Number(u.last_login_lng)} asOf={u.last_login_at || undefined} />
                          ) : (
                            <span className="text-slate-400">No login yet</span>
                          )}
                        </td>
                      )}
                      <td className="px-5 py-3 text-right whitespace-nowrap">
                        {canSee('employees') && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEmployeeOf({ id: u.id, name: u.name });
                            }}
                            title="Show this account's Employee record"
                            className="mr-2 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-700 hover:bg-white hover:border-violet-300 hover:text-violet-700 transition-colors"
                          >
                            Employee
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openManageUser(u.id);
                          }}
                          className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-700 hover:bg-white hover:border-blue-300 hover:text-blue-700 transition-colors"
                        >
                          Manage
                        </button>
                      </td>
                    </tr>
                    )}
                    </React.Fragment>
                    );
                  })}
                </tbody>
              </table>

              {/* Phone: one card per user instead of a wide table. */}
              <div className="md:hidden divide-y divide-slate-100">
                {pagedUsers.map((u, i) => {
                  const dk = (u.department || '').trim();
                  const head = userGrouping.grouped && (i === 0 || (pagedUsers[i - 1].department || '').trim() !== dk);
                  const folded = userGrouping.grouped && userGrouping.folded.has(dk);
                  return (
                  <React.Fragment key={u.id}>
                  {head && (
                    <div
                      role="button"
                      tabIndex={0}
                      aria-expanded={!folded}
                      onClick={() => userGrouping.toggle(dk)}
                      className={`sticky top-14 z-[1] flex items-center gap-2 px-3 py-2 border-l-4 ${folded ? 'bg-orange-50/90 border-orange-300' : 'bg-orange-50 border-orange-500'}`}
                    >
                      <span onClick={(e) => e.stopPropagation()}>{deptSelectBox(dk)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-bold text-orange-700 text-[13px] truncate">{folded ? '▸' : '▾'} {dk || NO_DEPARTMENT}</span>
                        <span className="block text-[11px] text-slate-600">{userDeptStats(dk)}</span>
                      </span>
                    </div>
                  )}
                  {!folded && (
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => openManageUser(u.id)}
                    className={`w-full text-left px-4 py-3 flex items-start gap-3 active:bg-slate-50 ${selectedUserIds.has(u.id) ? 'bg-blue-50/60' : ''}`}
                  >
                    <input
                      type="checkbox"
                      aria-label={`Select ${u.name}`}
                      className="mt-2.5"
                      checked={selectedUserIds.has(u.id)}
                      disabled={!canEditUserFeatures(u, { isSuperAdmin, canGrantModuleAccess })}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggleUserSelected(u.id)}
                    />
                    <UserAvatar userId={u.id} name={u.name} token={token} className="w-9 h-9 text-xs" color="var(--g-gradient)" />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-sm text-slate-900 truncate">{u.name}</span>
                        <span className="flex items-center gap-1 shrink-0">
                          {!!u.is_blocked && (
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full border border-rose-200 bg-rose-50 text-rose-700">Blocked</span>
                          )}
                          {!u.is_blocked && u.employee_active === false && (
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full border border-slate-300 bg-slate-100 text-slate-600">Inactive</span>
                          )}
                          {u.role !== 'superadmin' && u.app_on === false && (
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full border border-orange-200 bg-orange-50 text-orange-700">No app</span>
                          )}
                          <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${ROLE_BADGE[u.role]}`}>{ROLE_LABEL[u.role]}</span>
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 truncate">{u.username ? `${u.username}${u.email ? ` · ${u.email}` : ''}` : u.email || '—'}</div>
                      {u.department && <div className="text-[11px] text-slate-600 truncate">{u.department}</div>}
                      <div className="mt-1.5">
                        <UserAccessChips u={u} projectCount={projectIdsForUser(u.id).size} />
                      </div>
                      {canSee('employees') && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEmployeeOf({ id: u.id, name: u.name });
                          }}
                          className="mt-2 text-xs font-semibold text-violet-700"
                        >
                          Employee record →
                        </button>
                      )}
                    </div>
                  </div>
                  )}
                  </React.Fragment>
                  );
                })}
              </div>
              <PagerBar page={userPage} pageSize={userPageSize} total={filteredUsers.length} onPage={setUserPage} onPageSize={(n) => { setUserPageSize(n); setUserPage(1); }} />
            </>
          )}
          </div>
        </div>
        ))}
        </div>
      )}

      {/* TAB: EMPLOYEES — the company-wide employee directory (Employee ID,
          Name, Designation, Department, Email, Phone). Plain hand-entered
          reference data, not tied to a login account. */}
      {activeTab === 'employees' && (
        <EmployeesPanel
          token={token}
          user={user}
          canEditCheckIn={canSee('users') && usersLayer('edit_add')}
          onOpenModuleAccess={
            canOpenModuleAccessFromEmployees
              ? (userId) => {
                  setPendingModuleAccessUser(userId);
                  setActiveTab('users');
                }
              : undefined
          }
        />
      )}

      {/* TAB: DEPARTMENTS — real org-structure master data: a Department name
          + an optional Supervisor (a login account) who, unless turned off,
          is auto-inserted as the first layer of the Approval Workflow for
          every request an Employee in that Department submits (Conveyance
          Bill Claim / Timesheet Correction / Leave Application) — ahead of
          whatever Approval Template applies. See the `departments` table
          comment in server.ts for the full design. */}
      {activeTab === 'departments' && (
        <div className="space-y-4">
          <PhoneSheet label="Add Department" title={editingDepartment ? 'Edit Department' : 'Add Department'} editing={!!editingDepartment} onCancelEdit={openCreateDepartment} doneKey={departments.length} editPopupOnDesktop>
          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-5">
            <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2 mb-1">
              <Users2 className="w-4 h-4 text-blue-600" /> {editingDepartment ? 'Edit Department' : 'Add Department'}
            </h3>
            <p className="text-xs text-slate-500 mb-4">
              The Head of Department leads it. Its people are split into teams, each with its own Supervisor. A request goes to the person's own team Supervisor, then the Head, then the Approval Template — never to another team's Supervisor.
            </p>
            <form onSubmit={handleSaveDepartment} className="space-y-4">
              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Department Name</label>
                  <input
                    type="text"
                    required
                    value={deptForm.name}
                    onChange={(e) => setDeptForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="e.g. Accounts & Finance"
                    className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-600 mb-1">Head of Department</label>
                  <SearchSelect
                    aria-label="Head of Department"
                    value={deptForm.head_user_id}
                    onChange={(e) => setDeptForm((f) => ({ ...f, head_user_id: e.target.value }))}
                    className="block w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                  >
                    <option value="">— None —</option>
                    {activePeople(people, deptForm.head_user_id).map((u) => (
                      <option key={u.id} value={u.id}>{personLabel(u)}</option>
                    ))}
                  </SearchSelect>
                </div>
              </div>

              {editingDepartment ? (
                <DepartmentTeamsEditor
                  key={editingDepartment.id}
                  ref={deptTeamsRef}
                  token={token}
                  departmentId={editingDepartment.id}
                  departmentName={deptForm.name || editingDepartment.name}
                  supervisors={activePeople(people, '').map((u) => ({ value: String(u.id), label: personLabel(u) }))}
                />
              ) : (
                <p className="text-[11px] text-slate-500">Add the Department first, then Edit it to set up its teams.</p>
              )}

              <div className="flex flex-wrap items-center gap-6">
                <label className="flex items-center gap-2 cursor-pointer">
                  <button
                    type="button"
                    onClick={() => setDeptForm((f) => ({ ...f, is_active: !f.is_active }))}
                    className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors shrink-0 ${
                      deptForm.is_active ? 'bg-emerald-500' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                        deptForm.is_active ? 'translate-x-[18px]' : 'translate-x-1'
                      }`}
                    />
                  </button>
                  <span className="text-xs font-medium text-slate-700">Active</span>
                </label>
              </div>

              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={savingDepartment}
                  className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl transition-all disabled:opacity-50"
                >
                  {savingDepartment ? 'Saving...' : editingDepartment ? 'Save Changes' : 'Add Department'}
                </button>
                {editingDepartment && (
                  <button
                    type="button"
                    onClick={openCreateDepartment}
                    className="px-5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl transition-all"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </form>
          </div>
          </PhoneSheet>

          {(() => {
            const q = deptQ.trim().toLowerCase();
            const shownDepts = departments.filter((d) => {
              if (deptStatus === 'active' && !d.is_active) return false;
              if (deptStatus === 'inactive' && d.is_active) return false;
              if (deptSetup === 'no_head' && d.head_user_id) return false;
              if (deptSetup === 'no_teams' && d.teams && d.teams.length) return false;
              if (deptSetup === 'no_supervisor' && !(d.teams || []).some((t) => !t.supervisor_name)) return false;
              if (q) {
                const hay = [d.name, d.head_name, ...(d.teams || []).flatMap((t) => [t.name, t.supervisor_name])].filter(Boolean).join(' ').toLowerCase();
                if (!hay.includes(q)) return false;
              }
              return true;
            });
            const filtered = !!q || deptStatus !== 'all' || deptSetup !== 'all';
            return (
          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-bold text-slate-900 mr-auto">
                {filtered ? `${shownDepts.length} of ${departments.length}` : departments.length} Department{departments.length === 1 ? '' : 's'}
              </h3>
              <span className="relative w-full sm:w-64">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={deptQ}
                  onChange={(e) => setDeptQ(e.target.value)}
                  placeholder="Search department, Head, team…"
                  aria-label="Search departments"
                  className="w-full h-9 pl-8 pr-3 text-xs rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-blue-300"
                />
              </span>
              <select value={deptStatus} onChange={(e) => setDeptStatus(e.target.value as any)} aria-label="Status" className="h-9 text-xs px-3 rounded-xl border border-slate-200 bg-white text-slate-700">
                <option value="all">Active &amp; inactive</option>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
              <select value={deptSetup} onChange={(e) => setDeptSetup(e.target.value as any)} aria-label="Setup" className="h-9 text-xs px-3 rounded-xl border border-slate-200 bg-white text-slate-700">
                <option value="all">Any setup</option>
                <option value="no_head">No Head</option>
                <option value="no_teams">No teams</option>
                <option value="no_supervisor">A team without Supervisor</option>
              </select>
              {filtered && (
                <button type="button" onClick={() => { setDeptQ(''); setDeptStatus('all'); setDeptSetup('all'); }} className="text-xs font-semibold text-blue-600 hover:underline">
                  Clear
                </button>
              )}
            </div>
            {departments.length === 0 ? (
              <p className="p-4 text-xs text-slate-400 text-center">No Departments yet — add one above.</p>
            ) : shownDepts.length === 0 ? (
              <p className="p-6 text-xs text-slate-400 text-center">No department matches.</p>
            ) : (
              // The table scrolls inside its own box (the page and the Add form
              // stay put) and its header stays on top while scrolling.
              <div className="overflow-auto md:max-h-[calc(100dvh-240px)]">
                <table className="min-w-full divide-y divide-slate-200">
                  <thead className="bg-slate-50 text-slate-500 text-[11px] uppercase tracking-wider sticky top-0 z-10 shadow-[0_1px_0_rgba(15,23,42,0.08)]">
                    <tr>
                      <th className="px-4 py-2.5 text-left">Department</th>
                      <th className="px-4 py-2.5 text-left">Head</th>
                      <th className="px-4 py-2.5 text-left">Teams · Supervisor · People</th>
                      <th className="px-4 py-2.5 text-left">Approval</th>
                      <th className="px-4 py-2.5 text-left">Status</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {shownDepts.map((d) => (
                      <tr key={d.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="px-4 py-3 whitespace-nowrap font-semibold text-slate-900 text-xs">{d.name}</td>
                        <td className="px-4 py-3 whitespace-nowrap text-xs text-slate-700">
                          {d.head_name ? (
                            <span className="inline-flex items-center gap-1"><Users2 className="w-3 h-3 text-slate-400" />{d.head_name}</span>
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-700">
                          {d.teams && d.teams.length ? (
                            <span className="flex flex-col gap-0.5">
                              {d.teams.map((t) => (
                                <span key={t.id}>
                                  <b>{t.name}</b> · {t.supervisor_name || '—'} · {t.everyone_else ? `${t.members} + everyone else` : t.members}
                                  {t.skip_head && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-orange-50 text-orange-700 text-[10.5px] font-semibold">skips Head</span>}
                                  {t.supervisor_skip_head && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 text-[10.5px] font-semibold" title="The Supervisor's own requests skip the Head too">Supervisor skips Head</span>}
                                </span>
                              ))}
                            </span>
                          ) : (
                            <span className="text-slate-300">No teams</span>
                          )}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-xs">
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700">
                            {[d.teams && d.teams.length ? 'Team Supervisor' : null, d.head_user_id ? 'Head' : null, 'workflow'].filter(Boolean).join(' → ')}
                          </span>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-xs">
                          {d.is_active ? (
                            <span className="text-emerald-700 font-semibold">Active</span>
                          ) : (
                            <span className="text-slate-400 font-semibold">Inactive</span>
                          )}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              onClick={() => openEditDepartment(d)}
                              className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                              title="Edit"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => handleDeleteDepartment(d.id)}
                              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                              title="Delete"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
            );
          })()}
        </div>
      )}

      {/* TAB: NOTICES — compose a login popup (text/HTML + optional custom Lottie
          animation) that shows to Users right after they sign in. */}
      {activeTab === 'notices' && (
        <NoticeManager token={token} user={user} />
      )}

      {/* TAB: MOVEMENT CLAIMS — review point A -> point B travel check-in/outs
          Users have recorded for office work (TA/DA-style reimbursement). */}
      {activeTab === 'claims' && (
        <ClaimsPanel token={token} users={people} />
      )}

      {/* TAB: CONVEYANCE BILL CLAIM — Superadmin + explicitly-granted Admins only.
          Build a travel/conveyance claim bill for a User: pull items in from their
          completed Check In/Out (computing Amount at a Rate/KM) or add items by
          hand, then export a printable PDF bill. */}
      {activeTab === 'bill_claim' && (
        <ConveyanceBillPanel token={token} users={people} currentUserId={user.id} />
      )}

      {/* TAB: BILL CLAIM POLICY — same "bill_claim" grant as the Bill Claim tab;
          only the Superadmin can change it (BillClaimPolicyPanel.tsx). */}
      {activeTab === 'bill_claim_policy' && <BillClaimPolicyPanel token={token} />}

      {/* TAB: CONVEYANCE DISBURSEMENT — Superadmin + explicitly-granted Admins
          only. Marks a Conveyance Bill's claim(s) as actually paid out (voucher
          no. + disbursed date/by) and prints a Payment Voucher PDF for it. Kept
          as its own module (separate from 'bill_claim' above) so an Admin can be
          allowed to BUILD bills without also being able to authorize payouts. */}
      {activeTab === 'disbursement' && (
        <DisbursementPanel token={token} users={people} canDisburse={canDisburse} />
      )}

      {/* TAB: APPROVALS — the OLD single global chain (Queue) sits alongside the
          NEW per-Employee/per-Request-Type Templates engine (Templates), so
          nothing already in flight on the old chain is disrupted while the
          new Dynamic Approval Engine is rolled out request-type by request-type. */}
      {activeTab === 'approvals' && (
        <div className="space-y-4">
          <div className="flex bg-slate-100 rounded-xl p-1 w-fit">
            <button
              type="button"
              onClick={() => setApprovalsSection('queue')}
              className={`text-xs font-semibold px-4 py-2 rounded-lg transition-colors ${
                approvalsSection === 'queue' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
              }`}
            >
              Queue (Global Chain)
            </button>
            <button
              type="button"
              onClick={() => setApprovalsSection('templates')}
              className={`text-xs font-semibold px-4 py-2 rounded-lg transition-colors ${
                approvalsSection === 'templates' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
              }`}
            >
              Templates
            </button>
          </div>
          {approvalsSection === 'queue' ? (
            <ApprovalManager token={token} user={user} users={people} />
          ) : (
            <ApprovalTemplateManager token={token} user={user} users={people} />
          )}
        </div>
      )}

      {/* Budget full imported-data modal */}
      {viewingBudget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-6xl max-h-[85vh] flex flex-col">
            <div className="flex items-start justify-between gap-4 p-5 border-b border-slate-200">
              <div>
                <h3 className="text-lg font-bold text-slate-900">{viewingBudget.budget_name}</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {viewingBudgetItems.length} imported row{viewingBudgetItems.length === 1 ? '' : 's'}
                  {viewingBudget.original_filename && <> — from <span className="font-medium">{viewingBudget.original_filename}</span></>}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {viewingBudgetItems.length > 0 && (
                  <button
                    onClick={() => handleDownloadBudgetItemsExcel(viewingBudget, viewingBudgetItems)}
                    className="flex items-center gap-1.5 py-2 px-3 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-xl text-xs transition-all shadow-sm whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" /> Download Imported Sheet (All Columns)
                  </button>
                )}
                {viewingBudget.has_file && (
                  <button
                    onClick={() => handleDownloadBudgetFile(viewingBudget.id, viewingBudget.budget_name)}
                    className="flex items-center gap-1.5 py-2 px-3 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl text-xs transition-all shadow-sm whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" /> Download Original Excel
                  </button>
                )}
                <button
                  onClick={() => {
                    // Jump to the Reports tab pre-filtered to this Budget, where
                    // "Download Excel" exports every entry-MPR row with full columns.
                    setFilterBudgetId(String(viewingBudget.id));
                    setActiveTab('reports');
                    setViewingBudget(null);
                    setViewingBudgetItems([]);
                  }}
                  className="flex items-center gap-1.5 py-2 px-3 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 font-semibold rounded-xl text-xs transition-all shadow-sm whitespace-nowrap"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" /> View Entries Report
                </button>
                <button
                  onClick={() => { setViewingBudget(null); setViewingBudgetItems([]); }}
                  className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
                  title="Close"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="overflow-auto flex-1">
              {loadingBudgetItems ? (
                <p className="text-sm text-slate-400 p-6">Loading...</p>
              ) : viewingBudgetItems.length === 0 ? (
                <p className="text-sm text-slate-400 p-6">No rows imported into this budget yet.</p>
              ) : (
                <table className="min-w-full divide-y divide-slate-200 text-xs">
                  <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider sticky top-0">
                    <tr>
                      <th className="px-3 py-2 text-left">Sl.No.</th>
                      <th className="px-3 py-2 text-left">Project Name</th>
                      <th className="px-3 py-2 text-left">Req. No.</th>
                      <th className="px-3 py-2 text-left">MRF No</th>
                      <th className="px-3 py-2 text-left">Date</th>
                      <th className="px-3 py-2 text-left">Description of Materials</th>
                      <th className="px-3 py-2 text-left">Unit</th>
                      <th className="px-3 py-2 text-left">Specification</th>
                      <th className="px-3 py-2 text-left">Req. Qty</th>
                      <th className="px-3 py-2 text-left">Purchase Order Qty</th>
                      <th className="px-3 py-2 text-left">Received Qty</th>
                      <th className="px-3 py-2 text-left">Balance Qty</th>
                      <th className="px-3 py-2 text-left">Entry User</th>
                      <th className="px-3 py-2 text-left">Approved Date</th>
                      <th className="px-3 py-2 text-left">App. User</th>
                      <th className="px-3 py-2 text-left">Site Sup. Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {viewingBudgetItems.map((it) => (
                      <tr key={it.id} className="hover:bg-slate-50/80">
                        <td className="px-3 py-2 whitespace-nowrap">{it.sl_no}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{it.project_name}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{it.req_no}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{it.mrf_no}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{formatDate(it.item_date)}</td>
                        <td className="px-3 py-2 min-w-[180px]">{it.description}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{it.unit}</td>
                        <td className="px-3 py-2 min-w-[150px]">{it.specification}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{it.req_qty}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{it.po_qty}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{it.received_qty}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{it.balance_qty}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{it.entry_user}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{formatDate(it.approved_date)}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{it.app_user}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{formatDate(it.site_sup_date)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Rate File "View" modal — Rate list / Materials Category tree, each with a
          client-side search filter since Materials Category alone can run into the
          thousands of rows. */}
      {showRateFileModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-6xl max-h-[85vh] flex flex-col">
            <div className="flex items-start justify-between gap-4 p-5 border-b border-slate-200">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Rate File</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {rateFileSummary?.original_filename && (
                    <>from <span className="font-medium">{rateFileSummary.original_filename}</span></>
                  )}
                </p>
              </div>
              <button
                onClick={closeRateFileModal}
                className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
                title="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Sub-tabs + search */}
            <div className="flex items-center justify-between gap-3 flex-wrap px-5 py-3 border-b border-slate-100 bg-slate-50">
              <div className="flex items-center gap-1.5 bg-white border border-slate-200 rounded-xl p-1">
                <button
                  type="button"
                  onClick={() => setRateFileModalTab('rate')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    rateFileModalTab === 'rate' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Rate ({rateListData.length})
                </button>
                <button
                  type="button"
                  onClick={() => setRateFileModalTab('category')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    rateFileModalTab === 'category' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Materials Category ({categoryListData.length})
                </button>
              </div>
              <div className="relative flex-1 min-w-[200px] max-w-xs">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={rateFileSearch}
                  onChange={(e) => setRateFileSearch(e.target.value)}
                  placeholder="Search this table..."
                  className="w-full pl-8 pr-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>

            <div className="overflow-auto flex-1">
              {loadingRateFileData ? (
                <p className="text-sm text-slate-400 p-6">Loading...</p>
              ) : rateFileModalTab === 'rate' ? (
                (() => {
                  const q = rateFileSearch.trim().toLowerCase();
                  const filtered = q
                    ? rateListData.filter((r) =>
                        [r.materials_name, r.unit, r.specification, r.assigned_person, r.remarks]
                          .some((v) => v != null && String(v).toLowerCase().includes(q))
                      )
                    : rateListData;
                  return filtered.length === 0 ? (
                    <p className="text-sm text-slate-400 p-6">No Rate rows found.</p>
                  ) : (
                    <table className="min-w-full divide-y divide-slate-200 text-xs">
                      <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider sticky top-0">
                        <tr>
                          <th className="px-3 py-2 text-left">Materials Name</th>
                          <th className="px-3 py-2 text-left">Unit</th>
                          <th className="px-3 py-2 text-left">Rate</th>
                          <th className="px-3 py-2 text-left">Specification</th>
                          <th className="px-3 py-2 text-left">Assigned Person</th>
                          <th className="px-3 py-2 text-left">Remarks</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filtered.map((r) => (
                          <tr key={r.id} className="hover:bg-slate-50/80">
                            <td className="px-3 py-2 min-w-[180px]">{r.materials_name}</td>
                            <td className="px-3 py-2 whitespace-nowrap">{r.unit}</td>
                            <td className="px-3 py-2 whitespace-nowrap">{r.rate}</td>
                            <td className="px-3 py-2 min-w-[150px]">{r.specification}</td>
                            <td className="px-3 py-2 whitespace-nowrap">{r.assigned_person}</td>
                            <td className="px-3 py-2 whitespace-nowrap">{r.remarks}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  );
                })()
              ) : (
                (() => {
                  const q = rateFileSearch.trim().toLowerCase();
                  const filtered = q
                    ? categoryListData.filter((r) =>
                        [r.head, r.sub1, r.sub2, r.sub3, r.details, r.sector]
                          .some((v) => v != null && String(v).toLowerCase().includes(q))
                      )
                    : categoryListData;
                  return filtered.length === 0 ? (
                    <p className="text-sm text-slate-400 p-6">No Materials Category rows found.</p>
                  ) : (
                    <table className="min-w-full divide-y divide-slate-200 text-xs">
                      <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider sticky top-0">
                        <tr>
                          <th className="px-3 py-2 text-left">Sl No.</th>
                          <th className="px-3 py-2 text-left">Head</th>
                          <th className="px-3 py-2 text-left">Sub-1</th>
                          <th className="px-3 py-2 text-left">Sub-2</th>
                          <th className="px-3 py-2 text-left">Sub-3</th>
                          <th className="px-3 py-2 text-left">Detials</th>
                          <th className="px-3 py-2 text-left">Sector</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filtered.map((r) => (
                          <tr key={r.id} className="hover:bg-slate-50/80">
                            <td className="px-3 py-2 whitespace-nowrap">{r.sl_no}</td>
                            <td className="px-3 py-2 whitespace-nowrap">{r.head}</td>
                            <td className="px-3 py-2 whitespace-nowrap">{r.sub1}</td>
                            <td className="px-3 py-2 whitespace-nowrap">{r.sub2}</td>
                            <td className="px-3 py-2 whitespace-nowrap">{r.sub3}</td>
                            <td className="px-3 py-2 min-w-[180px]">{r.details}</td>
                            <td className="px-3 py-2 whitespace-nowrap">{r.sector}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  );
                })()
              )}
            </div>
          </div>
        </div>
      )}

      {/* "Approve & Calculate" result — Missing Rate / Missing Category review lists.
          The Admin resolves these by updating the Rate File (both sheets) and
          re-importing via "Import Rate File", then running Approve & Calculate again —
          no separate edit UI needed since that already fully replaces both tables. */}
      {approveResult && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setApproveResult(null)}
        >
          <div
            className="bg-white border border-slate-200 rounded-2xl max-w-2xl w-full max-h-[85vh] flex flex-col shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 p-5 border-b border-slate-200">
              <div>
                <h3 className="text-lg font-bold text-slate-900">Approve &amp; Calculate — {approveResult.budgetName}</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {approveResult.matched_rate_count} of {approveResult.total_entries} entr
                  {approveResult.total_entries === 1 ? 'y' : 'ies'} matched a Rate.
                </p>
              </div>
              <button
                onClick={() => setApproveResult(null)}
                className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
                title="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="overflow-auto flex-1 p-5 space-y-6">
              {approveResult.missing_rate.length === 0 && approveResult.missing_category.length === 0 ? (
                <div className="flex items-center gap-2 text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 text-sm font-medium">
                  Every entry matched both a Rate and a Category. Nothing to review.
                </div>
              ) : (
                <>
                  {approveResult.missing_rate.length > 0 && (
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <h4 className="text-sm font-bold text-rose-700">
                          Missing Rate ({approveResult.missing_rate.length})
                        </h4>
                        <button
                          type="button"
                          onClick={() => downloadMissingListExcel('rate', approveResult)}
                          className="flex items-center gap-1 py-1 px-2.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-600 font-semibold rounded-lg text-[11px] transition-colors whitespace-nowrap"
                        >
                          <Download className="w-3 h-3" /> Download Excel
                        </button>
                      </div>
                      <p className="text-xs text-slate-500 mb-2">
                        No exact Item Name + Specification match in the Rate sheet. Add these to the Rate File and
                        re-import, then run Approve &amp; Calculate again.
                      </p>
                      <div className="border border-slate-200 rounded-xl overflow-hidden">
                        <table className="min-w-full divide-y divide-slate-200 text-xs">
                          <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider">
                            <tr>
                              <th className="px-3 py-2 text-left">Item Name</th>
                              <th className="px-3 py-2 text-left">Specification</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {approveResult.missing_rate.map((r, i) => (
                              <tr key={i}>
                                <td className="px-3 py-2">{r.item_name}</td>
                                <td className="px-3 py-2 text-slate-500">{r.specification || <span className="text-slate-300">(blank)</span>}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {approveResult.missing_category.length > 0 && (
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <h4 className="text-sm font-bold text-amber-700">
                          Missing Category ({approveResult.missing_category.length})
                        </h4>
                        <button
                          type="button"
                          onClick={() => downloadMissingListExcel('category', approveResult)}
                          className="flex items-center gap-1 py-1 px-2.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-600 font-semibold rounded-lg text-[11px] transition-colors whitespace-nowrap"
                        >
                          <Download className="w-3 h-3" /> Download Excel
                        </button>
                      </div>
                      <p className="text-xs text-slate-500 mb-2">
                        No matching Item Name in the Materials Category sheet. Add these (with their Head / Sub-1 /
                        Sub-2 / Sub-3 / Sector) to the Rate File and re-import, then run Approve &amp; Calculate again.
                      </p>
                      <div className="border border-slate-200 rounded-xl overflow-hidden">
                        <table className="min-w-full divide-y divide-slate-200 text-xs">
                          <thead className="bg-slate-50 text-slate-500 uppercase tracking-wider">
                            <tr>
                              <th className="px-3 py-2 text-left">Item Name</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {approveResult.missing_category.map((name, i) => (
                              <tr key={i}>
                                <td className="px-3 py-2">{name}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* An account's "Manage" page, in place of the Users page — rendered
          before every popup it can open (Manage Projects, Reset Password,
          Change Login ID) so those appear on top of it. */}
      {managingUserId != null && activeTab === 'users' && (
        // Frozen like the Users page — and out of sight — while the Module Access page is open.
        <div className={managingModulesFor ? 'hidden' : undefined}>
        {managingModulesFor && frozenDrawer.current ? frozenDrawer.current : (frozenDrawer.current = (() => {
          const mu = users.find((x) => x.id === managingUserId);
          if (!mu) return null;
          return (
            <UserAccessDrawer
              u={mu}
              isSuperAdmin={isSuperAdmin}
              canGrantModuleAccess={canGrantModuleAccess}
              canSeeLoginLocation={canSeeLoginLocation}
              projectCount={projectIdsForUser(mu.id).size}
              projects={projects}
              lastLogin={
                mu.last_login_lat != null && mu.last_login_lng != null ? (
                  <LastLoginAddress lat={Number(mu.last_login_lat)} lng={Number(mu.last_login_lng)} asOf={mu.last_login_at || undefined} />
                ) : (
                  <span className="text-slate-400">No login yet</span>
                )
              }
              backTo={manageFrom === 'employees' && canSee('employees') ? 'Employees' : 'Users'}
              onClose={() => {
                setManagingUserId(null);
                if (manageFrom === 'employees' && canSee('employees')) setActiveTab('employees');
              }}
              onToggleFeature={(field, value) => handleFeaturePermissionToggle(mu.id, field, value)}
              onToggleLoginLocation={(value) => handleLoginLocationAccessToggle(mu.id, value)}
              onAttendanceProject={(projectId) => handleAttendanceProjectChange(mu.id, projectId)}
              onRoleChange={(role) => handleRoleChange(mu.id, role)}
              onOpenModules={() => openManageModules(mu)}
              onOpenProjects={() => openManageProjects(mu)}
              onChangeLoginId={() => {
                // A login with no email starts from the one in the employee's profile.
                setNewEmailInput(mu.email || mu.profile_email || '');
                setNewUsernameInput(mu.username || '');
                setLoginIdError('');
                setChangingEmailFor(mu);
              }}
              onResetPassword={() => {
                setNewPasswordInput('');
                setResettingPasswordFor(mu);
              }}
              onDelete={async () => {
                await handleDeleteUser(mu.id);
              }}
              canBlock={usersLayer('block_account')}
              onBlock={async (blocked, reason) => {
                const res = await fetch(apiUrl(`/api/users/${mu.id}/block`), {
                  method: 'PUT',
                  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                  body: JSON.stringify({ blocked, reason })
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.error || 'Could not change the block.');
                setUsers((prev) =>
                  prev.map((x) =>
                    x.id === mu.id
                      ? { ...x, is_blocked: blocked, blocked_reason: blocked ? reason : null, blocked_at: blocked ? new Date().toISOString() : null }
                      : x
                  )
                );
              }}
              token={token}
              templates={accessTemplates}
              onApplyTemplate={async (t) => {
                await applyTemplateToUser(token, t, mu, { isSuperAdmin, canGrantModuleAccess });
                fetchAllData();
              }}
            />
          );
        })())}
        </div>
      )}

      {/* Manage Projects modal — Admin sets which Projects a User can access
          (and with it, which PEPM teams they are on — ProjectAccessPopup.tsx). */}
      {managingUser && (
        <ProjectAccessPopup
          user={managingUser}
          projects={projects}
          users={users}
          permissions={permissions}
          selected={selectedProjectIds}
          onToggle={toggleSelectedProject}
          search={managePermSearch}
          onSearch={setManagePermSearch}
          saving={savingPermissions}
          onSave={handleSavePermissions}
          onClose={() => setManagingUser(null)}
        />
      )}

      {/* Module Access modal — Superadmin sets which Admin Panel tabs a given Admin
          may open (projects, mprs, imports, reports, users, recycle, editlog). */}
      {showAccessTemplates && (
        <AccessTemplatesModal
          token={token}
          canGrantModuleAccess={canGrantModuleAccess}
          templates={accessTemplates}
          onChanged={loadAccessTemplates}
          onClose={() => setShowAccessTemplates(false)}
        />
      )}

      {projectMatch && (
        <ProjectMatchPopup
          unknown={projectMatch.unknown}
          projects={projects}
          busy={projectMatchBusy}
          onCancel={() => {
            setProjectMatch(null);
            setMessage({ type: 'error', text: 'Import cancelled — nothing was saved.' });
          }}
          onConfirm={finishProjectMatch}
        />
      )}

      {budgetNotice && (
        <BudgetNoticePopup
          token={token}
          draft={budgetNotice}
          onClose={() => setBudgetNotice(null)}
          onDone={(text) => {
            setBudgetNotice(null);
            setMessage({ type: 'success', text });
          }}
        />
      )}

      {showPhotoRequests && isSuperAdmin && (
        <ProfilePhotoRequestsPopup token={token} onClose={() => setShowPhotoRequests(false)} onChanged={setPhotoRequestCount} />
      )}
      {showMergeAccounts && usersLayer('merge_accounts') && (
        <AccountMergePopup token={token} onClose={() => setShowMergeAccounts(false)} onChanged={() => fetchAllData()} />
      )}
      {showAppUpdates && usersLayer('app_updates') && <AppUpdatesPopup token={token} onClose={() => setShowAppUpdates(false)} />}
      {showPasswordRequests && usersLayer('password_requests') && (
        <PasswordRequestsPopup token={token} onClose={() => setShowPasswordRequests(false)} onChanged={() => fetchAllData()} />
      )}

      {/* Module Access — a full page in place of the Users page (Users ->
          Manage -> Module Access, or several ticked accounts from the bulk
          bar), Back returns to it. */}
      {managingModulesFor && activeTab === 'users' && (
        <ModuleAccessPage
          token={token}
          users={users}
          initialIds={moduleAccessIds}
          departments={departments}
          viewer={{ isSuperAdmin, canGrantModuleAccess }}
          backTo={moduleAccessFrom === 'employees' && canSee('employees') ? 'Employees' : 'Users'}
          templatesAllowed={canSee('users')}
          canSaveTemplate={canSee('users') && usersLayer('edit_add')}
          onClose={() => {
            setManagingModulesFor(null);
            if (moduleAccessFrom === 'employees' && canSee('employees')) setActiveTab('employees');
          }}
          onSaved={(text, ok) => {
            fetchAllData();
            setMessage({ type: ok ? 'success' : 'error', text });
          }}
        />
      )}

      {/* Reset Password modal — Admin/Superadmin sets a brand new password for a
          user who's forgotten theirs. No old password is asked for; that's the
          entire point of this flow existing (see PUT /api/users/:id/reset-password). */}
      {resettingPasswordFor && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !resettingPassword && setResettingPasswordFor(null)}
        >
          <div
            className="bg-white border border-slate-200 rounded-2xl max-w-sm w-full shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-5 border-b border-slate-200 flex justify-between items-center">
              <div>
                <h3 className="text-base font-bold text-slate-900">Reset Password</h3>
                <p className="text-xs text-slate-500">{resettingPasswordFor.name} • {resettingPasswordFor.email}</p>
              </div>
              <button
                onClick={() => setResettingPasswordFor(null)}
                disabled={resettingPassword}
                className="p-2 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <label className="block text-xs font-semibold text-slate-600">New password</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newPasswordInput}
                  onChange={(e) => setNewPasswordInput(e.target.value)}
                  placeholder={PASSWORD_HINT}
                  className="flex-1 px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  autoFocus
                />
                <button
                  type="button"
                  onClick={generateRandomPassword}
                  className="px-3 py-2 text-xs font-semibold rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors whitespace-nowrap"
                >
                  Generate
                </button>
              </div>
              <p className="text-xs text-slate-500">
                This immediately replaces {resettingPasswordFor.name}'s current password. Make sure to share it with
                them directly — it won't be shown again after this.
              </p>
            </div>
            <div className="p-5 border-t border-slate-200 flex justify-end gap-2">
              <button
                onClick={() => setResettingPasswordFor(null)}
                disabled={resettingPassword}
                className="px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100 rounded-lg transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={handleResetPassword}
                disabled={resettingPassword || newPasswordInput.length < PASSWORD_MIN}
                className="px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors disabled:opacity-50"
              >
                {resettingPassword ? 'Resetting…' : 'Reset Password'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Change Login ID modal — shows how this account signs in now (email
          and username, either one works) and lets an Admin set a new email,
          a new username or both (PUT /api/users/:id/email, /username). */}
      {changingEmailFor && (
        <div
          className="fixed inset-0 z-50 liquid-glass-backdrop flex items-end sm:items-center justify-center p-3 sm:p-4"
          onClick={() => !changingEmail && setChangingEmailFor(null)}
        >
          <div className="liquid-glass liquid-glass-in rounded-[32px] max-w-md w-full max-h-[92vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setChangingEmailFor(null)}
              disabled={changingEmail}
              aria-label="Close"
              className="liquid-glass-chip absolute top-3.5 right-3.5 z-10 p-1.5 text-slate-600 hover:text-slate-900 rounded-full disabled:opacity-50"
            >
              <X className="w-4 h-4" />
            </button>
            <div className="px-6 pt-6 pb-3">
              <h3 className="text-lg font-bold text-slate-900">Change Login ID</h3>
              <p className="text-xs text-slate-500">{changingEmailFor.name}</p>
            </div>
            <div className="px-6 pb-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">Current Login ID</p>
              <div className="liquid-glass-inset rounded-2xl divide-y divide-white/70 text-sm">
                <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <span className="text-xs text-slate-500">Email</span>
                  <span className="font-semibold text-slate-900 truncate">{changingEmailFor.email || '—'}</span>
                </div>
                <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <span className="text-xs text-slate-500">Username</span>
                  <span className="font-semibold text-slate-900 truncate">{changingEmailFor.username || '— none —'}</span>
                </div>
              </div>
              <p className="text-[11px] text-slate-500 mt-1.5">They can sign in with either one.</p>
            </div>
            <div className="px-6 py-3 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">New email</label>
                <input
                  type="email"
                  value={newEmailInput || ''}
                  onChange={(e) => setNewEmailInput(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full px-3 py-2 bg-white/80 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                {changingEmailFor.profile_email &&
                  changingEmailFor.profile_email.toLowerCase() !== (changingEmailFor.email || '').toLowerCase() &&
                  ((newEmailInput || '').trim() === changingEmailFor.profile_email ? (
                    <p className="text-[11px] text-slate-500 mt-1">From the employee's profile. Save to use it for this login.</p>
                  ) : (
                    <button type="button" onClick={() => setNewEmailInput(changingEmailFor.profile_email || '')} className="mt-1 text-left text-[11px] font-semibold text-blue-600 hover:underline break-all">
                      Use profile email: {changingEmailFor.profile_email}
                    </button>
                  ))}
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">New username</label>
                <input
                  type="text"
                  value={newUsernameInput || ''}
                  onChange={(e) => setNewUsernameInput(e.target.value.replace(/\s+/g, ''))}
                  placeholder="e.g. bipul.sarker"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  className="w-full px-3 py-2 bg-white/80 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <p className="text-[11px] text-slate-500 mt-1">Letters, digits, dot, dash or underscore. Can't be someone else's username, email or Employee ID.</p>
              </div>
              {loginIdError && <p className="text-xs font-semibold text-rose-600">{loginIdError}</p>}
            </div>
            <div className="px-6 pb-6 pt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setChangingEmailFor(null)}
                disabled={changingEmail}
                className="liquid-glass-chip px-4 py-2 text-sm font-semibold text-slate-700 rounded-full disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleChangeEmail}
                disabled={
                  changingEmail ||
                  ((newEmailInput || '').trim() === (changingEmailFor.email || '') && (newUsernameInput || '').trim() === (changingEmailFor.username || ''))
                }
                className="liquid-glass-button rounded-full px-5 py-2 text-sm font-semibold disabled:opacity-50"
              >
                {changingEmail ? 'Saving…' : 'Save Login ID'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delivery Date range modal — Admin sets the allowed Delivery Date window for
          a Budget; Users then can't pick a Delivery Date outside it. */}
      {rangeBudget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md">
            <div className="p-5 border-b border-slate-200">
              <h3 className="text-lg font-bold text-slate-900">Set Delivery Date Range</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Budget <span className="font-semibold">"{rangeBudget.budget_name}"</span> — Users won't be able to pick a
                Delivery Date outside this range when creating or editing an MPR entry under this Budget. Leave both blank to remove the restriction.
              </p>
            </div>
            <div className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1">
                  Delivery Date From
                </label>
                <input
                  type="date"
                  value={rangeFrom}
                  onChange={(e) => setRangeFrom(e.target.value)}
                  max={rangeTo || undefined}
                  className="block w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1">
                  Delivery Date To
                </label>
                <input
                  type="date"
                  value={rangeTo}
                  onChange={(e) => setRangeTo(e.target.value)}
                  min={rangeFrom || undefined}
                  className="block w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-slate-900 text-sm focus:ring-2 focus:ring-blue-600 focus:outline-none"
                />
              </div>
              {rangeError && <p className="text-xs text-rose-600">{rangeError}</p>}
            </div>
            <div className="p-5 border-t border-slate-200 flex justify-between items-center">
              <button
                type="button"
                onClick={() => { setRangeFrom(''); setRangeTo(''); }}
                className="text-xs font-semibold text-slate-500 hover:text-slate-700"
              >
                Clear Dates
              </button>
              <div className="flex gap-2">
                <button
                  onClick={closeRangeModal}
                  className="px-5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl transition-all"
                >
                  Cancel
                </button>
                <button
                  onClick={handleSaveDeliveryRange}
                  disabled={savingRange}
                  className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl transition-all disabled:opacity-50"
                >
                  {savingRange ? 'Saving...' : 'Save Range'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ProgressOverlay state={longTask.state} />
      {deliveryTimelineId !== null && <MdTimelinePopup token={token} entryId={deliveryTimelineId} onClose={() => setDeliveryTimelineId(null)} />}

      {/* Budget Submissions modal — every user who has Final Submitted this budget,
          with a manual Unlock per user. See openSubmissionsModal/handleUnlockSubmission
          above and GET/DELETE /api/budgets/:id/submissions on the server. */}
      {submissionsBudget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50" onClick={closeSubmissionsModal}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="p-5 border-b border-slate-200 flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                  <Unlock className="w-4 h-4 text-amber-600" /> Budget Submissions
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Budget <span className="font-semibold">"{submissionsBudget.budget_name}"</span> — everyone who has Final
                  Submitted this budget. A submitted user can't add new entries to it; Unlock lifts that for one user, even
                  if they still have entries here. (This lifts on its own the moment a user's last active entry under this
                  Budget is deleted — Unlock is only needed for any other reason to reopen it.)
                </p>
              </div>
              <button
                onClick={closeSubmissionsModal}
                className="p-2 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="overflow-auto flex-1 p-5">
              {loadingSubmissions ? (
                <p className="text-xs text-slate-400 text-center py-6">Loading...</p>
              ) : budgetSubmissions.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-6">No one has Final Submitted this budget yet.</p>
              ) : (
                <div className="space-y-2">
                  {budgetSubmissions.map((s) => (
                    <div
                      key={`${s.kind || 'budget'}-${s.user_id}-${s.job_id || 0}`}
                      className="flex items-center justify-between gap-3 border border-slate-200 rounded-xl p-3"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 truncate">
                          {s.user_name || `User #${s.user_id}`}
                          <span className="ml-1.5 text-[11px] font-medium text-slate-500">
                            {s.kind === 'job' ? `· Job ${s.job_no || s.job_id} only` : '· Whole Budget'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          Submitted {formatDate(s.submitted_at)} •{' '}
                          {s.active_entry_count > 0
                            ? `${s.active_entry_count} active entr${s.active_entry_count === 1 ? 'y' : 'ies'}`
                            : 'No active entries left'}
                        </div>
                      </div>
                      <button
                        onClick={() => handleUnlockSubmission(s.user_id, s.kind === 'job' && s.job_id ? { id: s.job_id, no: s.job_no || null } : undefined)}
                        disabled={unlockingUserId === s.user_id}
                        className="flex items-center gap-1.5 py-1.5 px-3 bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-700 font-semibold rounded-lg transition-all disabled:opacity-50 whitespace-nowrap text-xs shrink-0"
                      >
                        <Unlock className="w-3.5 h-3.5" />
                        {unlockingUserId === s.user_id ? 'Unlocking...' : 'Unlock'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {showLocationPicker && (
        <LocationMapPicker
          title={editingProject ? `Set Location — ${editingProject.project_name}` : 'Set Project Location'}
          initialLat={projectLocation.lat}
          initialLng={projectLocation.lng}
          initialLabel={projectLocation.label}
          initialRadius={projectLocation.radius}
          onCancel={() => setShowLocationPicker(false)}
          onConfirm={(lat, lng, label, radius) => {
            setProjectLocation({ lat, lng, label, radius });
            setShowLocationPicker(false);
            // Fill an empty Address from the pin; never overwrite one already typed.
            if (!projectAddress.trim() && lat != null && lng != null) {
              fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&lat=${lat}&lon=${lng}`, { headers: { Accept: 'application/json' } })
                .then((r) => (r.ok ? r.json() : null))
                .then((d) => {
                  const text = String(d?.display_name || '').trim().slice(0, 500);
                  if (!text) return;
                  setProjectAddress((cur) => {
                    if (cur.trim()) return cur;
                    setAddressFromMap(true);
                    return text;
                  });
                })
                .catch(() => {});
            }
          }}
        />
      )}

      {divisionSync && (
        <div className="liquid-glass-backdrop fixed inset-0 z-[300] flex items-center justify-center p-4">
          <div className="liquid-glass liquid-glass-in rounded-[32px] w-full max-w-xl max-h-[88vh] overflow-y-auto p-6 sm:p-7">
            <h3 className="text-lg font-bold text-slate-900">Set Division from Branch</h3>
            <p className="text-[13px] text-slate-600 mt-1.5 leading-relaxed">
              Division becomes the type of the employee's Branch: Head Office or Project Side. Employees with no Branch keep their Division. Each change is written to the person's history.
            </p>
            {divisionSync.loading ? (
              <p className="text-sm text-slate-500 mt-4">Reading the employees…</p>
            ) : divisionSync.error ? (
              <p className="text-sm text-rose-600 mt-4">{divisionSync.error}</p>
            ) : divisionSync.data ? (
              <>
                <div className="liquid-glass-inset rounded-2xl px-4 py-3 mt-4 text-[13px] text-slate-800 space-y-0.5">
                  <div><b>{divisionSync.data.will_change}</b> will change · {divisionSync.data.already_right} already right</div>
                  <div className="text-slate-500">{divisionSync.data.no_branch} employees have no Branch and are left as they are.</div>
                </div>
                {divisionSync.data.summary.length > 0 && (
                  <div className="mt-3 space-y-1">
                    {divisionSync.data.summary.slice(0, 12).map((r: any) => (
                      <div key={r.change} className="flex justify-between text-[12px] text-slate-700 px-1">
                        <span>{r.change}</span>
                        <span className="font-semibold">{r.count}</span>
                      </div>
                    ))}
                  </div>
                )}
                {divisionSync.data.sample.length > 0 && (
                  <details className="mt-3 text-[12px] text-slate-600">
                    <summary className="cursor-pointer font-semibold">First {divisionSync.data.sample.length} people</summary>
                    <ul className="mt-1.5 space-y-1">
                      {divisionSync.data.sample.map((p: any, i: number) => (
                        <li key={i}>
                          <span className="font-semibold">{p.name}</span> ({p.employee_id}) · {p.branch}: {p.from || '(empty)'} → {p.to}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </>
            ) : null}
            <div className="flex justify-end gap-2 mt-5">
              <button type="button" className="liquid-glass-chip px-4 py-2 rounded-full text-sm font-semibold text-slate-700" onClick={() => setDivisionSync(null)} disabled={divisionSync.busy}>
                {divisionSync.data && divisionSync.data.will_change > 0 ? 'Cancel' : 'Close'}
              </button>
              {divisionSync.data && divisionSync.data.will_change > 0 && (
                <button type="button" className="liquid-glass-button rounded-full px-5 py-2 text-sm font-semibold" onClick={confirmDivisionSync} disabled={divisionSync.busy}>
                  {divisionSync.busy ? 'Changing…' : `Change ${divisionSync.data.will_change} Division${divisionSync.data.will_change === 1 ? '' : 's'}`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {linkChoose && (
        <div className="liquid-glass-backdrop fixed inset-0 z-[300] flex items-center justify-center p-4">
          <div className="liquid-glass liquid-glass-in rounded-[32px] w-full max-w-3xl max-h-[90vh] overflow-y-auto p-6 sm:p-7">
            <h3 className="text-lg font-bold text-slate-900">Link Branches to Projects</h3>
            <p className="text-[13px] text-slate-600 mt-1.5 leading-relaxed">
              These Branches have active staff but no Project, so people on "Their Branch" check-in see no Project to check in at. Pick the Project for each Branch; the clearly-best match is already picked, the rest you choose. Names and map pins are never changed. Leave a row empty to skip it.
            </p>
            {linkChoose.loading ? (
              <p className="text-sm text-slate-500 mt-4">Looking at the Branches…</p>
            ) : linkChoose.branches.length === 0 && !linkChoose.error ? (
              <p className="text-sm text-slate-500 mt-4">Every Branch with active staff already has a Project.</p>
            ) : (
              <div className="mt-3 space-y-1.5">
                {linkChoose.branches.map((b) => (
                  <div key={b.branch_id} className="liquid-glass-inset rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-slate-800">
                    <div className="min-w-[180px] flex-1">
                      <div className="font-semibold">{b.branch_name}</div>
                      <div className="text-[11px] text-slate-500">
                        {b.staff} staff{b.their_branch_users > 0 ? ` · ${b.their_branch_users} on "Their Branch"` : ''}
                      </div>
                      {b.suggested_project_id && !b.sure && !linkChoose.choice[b.branch_id] && (
                        <button
                          type="button"
                          className="mt-0.5 text-left text-[11px] text-blue-700 hover:underline"
                          onClick={() => setLinkChoose({ ...linkChoose, error: undefined, choice: { ...linkChoose.choice, [b.branch_id]: String(b.suggested_project_id) } })}
                        >
                          Closest name: {linkChoose.projects.find((p) => p.id === b.suggested_project_id)?.name || '—'} — click to pick
                        </button>
                      )}
                    </div>
                    <span className="text-slate-400">→</span>
                    <div className="min-w-[220px] flex-[1.4]">
                      <SearchSelect
                        value={linkChoose.choice[b.branch_id] || ''}
                        onChange={(e) => setLinkChoose({ ...linkChoose, error: undefined, choice: { ...linkChoose.choice, [b.branch_id]: e.target.value } })}
                        className="block w-full px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-[13px] focus:outline-none focus:ring-2 focus:ring-blue-600"
                      >
                        <option value="">— No Project (skip) —</option>
                        {linkChoose.projects.map((p) => (
                          <option key={p.id} value={String(p.id)}>{p.name}</option>
                        ))}
                      </SearchSelect>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {linkChoose.error && <p className="text-sm text-rose-600 mt-3">{linkChoose.error}</p>}
            <div className="mt-5 flex items-center justify-between gap-2.5">
              <span className="text-[12px] text-slate-500">{Object.values(linkChoose.choice).filter(Boolean).length} of {linkChoose.branches.length} picked</span>
              <div className="flex gap-2.5">
                <button type="button" onClick={() => setLinkChoose(null)} className="liquid-glass-chip rounded-full px-5 py-2 text-sm font-semibold text-slate-700">
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={linkChoose.busy || Object.values(linkChoose.choice).filter(Boolean).length === 0}
                  onClick={confirmLinkChoose}
                  className="liquid-glass-button rounded-full px-5 py-2 text-sm font-semibold text-white disabled:opacity-50"
                >
                  {linkChoose.busy ? 'Linking…' : `Link ${Object.values(linkChoose.choice).filter(Boolean).length} Branch${Object.values(linkChoose.choice).filter(Boolean).length === 1 ? '' : 'es'}`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {linkByName && (
        <div className="liquid-glass-backdrop fixed inset-0 z-[300] flex items-center justify-center p-4">
          <div className="liquid-glass liquid-glass-in rounded-[32px] w-full max-w-xl max-h-[88vh] overflow-y-auto p-6 sm:p-7">
            <h3 className="text-lg font-bold text-slate-900">Link Branches to Projects by name</h3>
            <p className="text-[13px] text-slate-600 mt-1.5 leading-relaxed">
              These Branches have exactly the same name as a Project that has no Branch yet. Linking keeps every name and map pin as it is. Branches with no matching Project stay as they are.
            </p>
            {linkByName.loading ? (
              <p className="text-sm text-slate-500 mt-4">Looking for matches…</p>
            ) : linkByName.error ? (
              <p className="text-sm text-rose-600 mt-4">{linkByName.error}</p>
            ) : linkByName.pairs.length === 0 ? (
              <p className="text-sm text-slate-500 mt-4">No Branch has the same name as a free Project.</p>
            ) : (
              <>
                <div className="mt-3 flex items-center justify-between text-[11px] text-slate-500">
                  <span>{linkByName.picked.size} of {linkByName.pairs.length} ticked</span>
                  <button
                    type="button"
                    className="font-semibold text-slate-700 hover:text-slate-900"
                    onClick={() => setLinkByName({ ...linkByName, picked: linkByName.picked.size === linkByName.pairs.length ? new Set() : new Set(linkByName.pairs.map((p) => p.branch_id)) })}
                  >
                    {linkByName.picked.size === linkByName.pairs.length ? 'Untick all' : 'Tick all'}
                  </button>
                </div>
                <div className="mt-2 space-y-1.5">
                  {linkByName.pairs.map((p) => (
                    <label key={p.branch_id} className="liquid-glass-inset rounded-2xl px-3.5 py-2.5 flex items-center gap-3 cursor-pointer text-[13px] text-slate-800">
                      <input
                        type="checkbox"
                        checked={linkByName.picked.has(p.branch_id)}
                        onChange={() => {
                          const next = new Set(linkByName.picked);
                          if (next.has(p.branch_id)) next.delete(p.branch_id);
                          else next.add(p.branch_id);
                          setLinkByName({ ...linkByName, picked: next });
                        }}
                      />
                      <span className="font-semibold">{p.branch_name}</span>
                      <span className="text-slate-400">→</span>
                      <span>Project: {p.project_name}</span>
                      <span className="ml-auto text-[11px] text-slate-500 text-right">
                        {p.staff} staff{p.their_branch_users > 0 ? ` · ${p.their_branch_users} on "Their Branch"` : ''}
                        {p.name_differs ? ' · capital letters differ' : ''}
                      </span>
                    </label>
                  ))}
                </div>
                <p className="text-[11px] text-slate-500 mt-3 leading-relaxed">
                  After linking, people on "Their Branch" check-in can check in at the Project, and a Transfer into the Branch gives the Project (PEPM and Remote Attendance).
                </p>
              </>
            )}
            {linkByName.skipped.length > 0 && (
              <details className="mt-3 text-[12px] text-slate-600">
                <summary className="cursor-pointer font-semibold">{linkByName.skipped.length} not offered</summary>
                <ul className="mt-1.5 space-y-1">
                  {linkByName.skipped.map((k: any) => (
                    <li key={k.branch_id}>
                      <span className="font-semibold">{k.branch_name}</span>: {k.reason}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <div className="mt-5 flex justify-end gap-2.5">
              <button type="button" onClick={() => setLinkByName(null)} className="liquid-glass-chip rounded-full px-5 py-2 text-sm font-semibold text-slate-700">
                Cancel
              </button>
              <button
                type="button"
                disabled={linkByName.busy || linkByName.picked.size === 0}
                onClick={confirmLinkByName}
                className="liquid-glass-button rounded-full px-5 py-2 text-sm font-semibold text-white disabled:opacity-50"
              >
                {linkByName.busy ? 'Linking…' : `Link ${linkByName.picked.size} Branch${linkByName.picked.size === 1 ? '' : 'es'}`}
              </button>
            </div>
          </div>
        </div>
      )}
      {mergeProject && projectsLayer('merge_projects') && (
        <div className="liquid-glass-backdrop fixed inset-0 z-[300] flex items-center justify-center p-4">
          <div className="liquid-glass liquid-glass-in rounded-[32px] w-full max-w-lg max-h-[88vh] overflow-y-auto p-6 sm:p-7">
            <h3 className="text-lg font-bold text-slate-900">Merge "{mergeProject.from.project_name}" into another Project</h3>
            <p className="text-[13px] text-slate-600 mt-1.5 leading-relaxed">
              Use this when two Projects are the same place. Its attendance, check-in lists, access, budgets and entries move to the Project you keep, and this one is archived, not deleted.
            </p>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mt-4 mb-1">Keep this Project</label>
            <SearchSelect
              value={mergeProject.intoId}
              onChange={(e) => loadProjectMergePreview(mergeProject.from, e.target.value)}
              className="block w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value="">— Select Project —</option>
              {activeProjects
                .filter((p) => p.id !== mergeProject.from.id)
                .map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.project_name}
                    {p.linked_branch_type ? ` · ${p.linked_branch_type === 'head_office' ? 'Head Office' : 'Project Side'}` : ''}
                  </option>
                ))}
            </SearchSelect>
            {mergeProject.busy && !mergeProject.preview && <p className="text-sm text-slate-500 mt-3">Checking…</p>}
            {mergeProject.preview && (
              <div className="liquid-glass-inset rounded-2xl px-4 py-3 mt-3 text-[13px] text-slate-800 space-y-1">
                {mergeProject.preview.rows.length === 0 ? (
                  <div>Nothing points at "{mergeProject.preview.from.name}" — it will just be archived.</div>
                ) : (
                  <>
                    <div className="font-semibold">Moves to "{mergeProject.preview.into.name}":</div>
                    {mergeProject.preview.rows.map((r: any) => (
                      <div key={r.label} className="flex justify-between gap-3">
                        <span>{r.label}</span>
                        <span className="font-semibold tabular-nums">{r.count}</span>
                      </div>
                    ))}
                  </>
                )}
                {mergeProject.preview.rows.some((r: any) => r.collide > 0 && r.mode === 'unique-keep') && (
                  <div className="text-amber-700 font-medium">
                    {mergeProject.preview.rows.filter((r: any) => r.mode === 'unique-keep').reduce((n: number, r: any) => n + r.collide, 0)} attendance record(s) can't move: the person already has a record that day on the kept Project. They stay on the archived one.
                  </div>
                )}
                {mergeProject.preview.rows.some((r: any) => r.collide > 0 && r.mode === 'unique-drop') && (
                  <div className="text-slate-600">
                    Where a person already has the kept Project in a list, the duplicate entry is dropped.
                  </div>
                )}
                {mergeProject.preview.branch_moves && <div className="text-slate-600">The Branch "{mergeProject.preview.branch_moves}" stays linked, now to "{mergeProject.preview.into.name}".</div>}
                {mergeProject.preview.budget_names > 0 && <div className="text-slate-600">{mergeProject.preview.budget_names} budget line(s) take the kept Project's name.</div>}
                {mergeProject.preview.blocked.map((t: string) => (
                  <div key={t} className="text-rose-600 font-medium">{t}</div>
                ))}
              </div>
            )}
            {mergeProject.error && <p className="text-sm text-rose-600 mt-3">{mergeProject.error}</p>}
            <div className="mt-5 flex justify-end gap-2.5">
              <button type="button" onClick={() => setMergeProject(null)} className="liquid-glass-chip rounded-full px-5 py-2 text-sm font-semibold text-slate-700">
                Cancel
              </button>
              <button
                type="button"
                disabled={mergeProject.busy || !mergeProject.preview || mergeProject.preview.blocked.length > 0}
                onClick={confirmProjectMerge}
                className="liquid-glass-button rounded-full px-5 py-2 text-sm font-semibold text-white disabled:opacity-50"
                style={{ '--g-accent': '#dc2626' } as React.CSSProperties}
              >
                {mergeProject.busy ? 'Working…' : 'Merge'}
              </button>
            </div>
          </div>
        </div>
      )}
      {mergeProjectLog && projectsLayer('merge_projects') && (
        <div className="liquid-glass-backdrop fixed inset-0 z-[300] flex items-center justify-center p-4">
          <div className="liquid-glass liquid-glass-in rounded-[32px] w-full max-w-lg max-h-[88vh] overflow-y-auto p-6 sm:p-7">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-lg font-bold text-slate-900">Projects merged so far</h3>
              <button type="button" onClick={() => setMergeProjectLog(null)} className="liquid-glass-chip rounded-full w-9 h-9 flex items-center justify-center text-slate-700" aria-label="Close">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="liquid-glass-inset rounded-2xl mt-3 divide-y divide-slate-200/60">
              {mergeProjectLog.length === 0 ? (
                <p className="px-4 py-3 text-sm text-slate-500">No merges yet.</p>
              ) : (
                mergeProjectLog.map((l: any) => (
                  <div key={l.id} className="px-4 py-2.5 text-[13px] text-slate-800">
                    <div className="font-semibold">{l.from_name} → {l.into_name}</div>
                    <div className="text-slate-500 text-[12px]">
                      {new Date(l.merged_at).toLocaleString()} · {l.merged_by_name || '—'} · {Object.values(l.moved?.moved || {}).reduce((a: number, b: any) => a + Number(b), 0)} moved
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
      {mergeBranch && (
        <div className="liquid-glass-backdrop fixed inset-0 z-[300] flex items-center justify-center p-4">
          <div className="liquid-glass liquid-glass-in rounded-[32px] w-full max-w-lg max-h-[88vh] overflow-y-auto p-6 sm:p-7">
            <h3 className="text-lg font-bold text-slate-900">Merge "{mergeBranch.from.branch_name}" into another Branch</h3>
            <p className="text-[13px] text-slate-600 mt-1.5 leading-relaxed">
              Use this for a duplicate or misspelled Branch. Its people move to the Branch you pick (each change goes into their history), and this Branch is archived, not deleted.
            </p>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mt-4 mb-1">Move everyone to</label>
            <SearchSelect
              value={mergeBranch.intoId}
              onChange={(e) => loadMergePreview(mergeBranch.from, e.target.value)}
              className="block w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value="">— Select Branch —</option>
              {activeBranches
                .filter((b) => b.id !== mergeBranch.from.id)
                .map((b) => (
                  <option key={b.id} value={String(b.id)}>
                    {b.branch_name} · {b.branch_type === 'project_site' ? 'Project Side' : 'Head Office'}
                  </option>
                ))}
            </SearchSelect>
            {mergeBranch.busy && !mergeBranch.preview && <p className="text-sm text-slate-500 mt-3">Checking…</p>}
            {mergeBranch.preview && (
              <div className="liquid-glass-inset rounded-2xl px-4 py-3 mt-3 text-[13px] text-slate-800 space-y-1">
                <div>
                  <span className="font-semibold">{mergeBranch.preview.employees}</span> {mergeBranch.preview.employees === 1 ? 'person' : 'people'} will move ({mergeBranch.preview.active_employees} active).
                </div>
                {(mergeBranch.preview.text_copies.team_rules > 0 || mergeBranch.preview.text_copies.office_machines > 0 || mergeBranch.preview.text_copies.sims > 0) && (
                  <div className="text-slate-600">
                    The name also changes on {mergeBranch.preview.text_copies.team_rules} Team rule(s), {mergeBranch.preview.text_copies.office_machines} office machine(s) and {mergeBranch.preview.text_copies.sims} SIM(s).
                  </div>
                )}
                {mergeBranch.preview.type_differs && (
                  <div className="text-amber-700 font-medium">
                    "{mergeBranch.preview.from.name}" is {mergeBranch.preview.from.type === 'project_site' ? 'Project Side' : 'Head Office'} but "{mergeBranch.preview.into.name}" is {mergeBranch.preview.into.type === 'project_site' ? 'Project Side' : 'Head Office'}: the people moved follow the other Weekend / Holiday calendar.
                  </div>
                )}
                {mergeBranch.preview.from.project_id && !mergeBranch.preview.into.project_id && (
                  <div className="text-slate-600">The Project link moves to "{mergeBranch.preview.into.name}".</div>
                )}
                {mergeBranch.preview.blocked.map((t: string) => (
                  <div key={t} className="text-rose-600 font-medium">{t}</div>
                ))}
              </div>
            )}
            {mergeBranch.error && <p className="text-sm text-rose-600 mt-3">{mergeBranch.error}</p>}
            <div className="mt-5 flex justify-end gap-2.5">
              <button type="button" onClick={() => setMergeBranch(null)} className="liquid-glass-chip rounded-full px-5 py-2 text-sm font-semibold text-slate-700">
                Cancel
              </button>
              <button
                type="button"
                disabled={mergeBranch.busy || !mergeBranch.preview || mergeBranch.preview.blocked.length > 0}
                onClick={() => confirmMerge(!!mergeBranch.preview?.type_differs && !!mergeBranch.needsConfirm)}
                className="liquid-glass-button rounded-full px-5 py-2 text-sm font-semibold text-white disabled:opacity-50"
                style={{ '--g-accent': '#dc2626' } as React.CSSProperties}
              >
                {mergeBranch.busy ? 'Working…' : mergeBranch.needsConfirm ? 'Yes, move them' : 'Merge'}
              </button>
            </div>
          </div>
        </div>
      )}
      {showBranchLocationPicker && (
        <LocationMapPicker
          title={editingBranch ? `Set Location — ${editingBranch.branch_name}` : 'Set Branch Location'}
          initialLat={branchLocation.lat}
          initialLng={branchLocation.lng}
          initialLabel={branchLocation.label}
          initialRadius={branchLocation.radius}
          onCancel={() => setShowBranchLocationPicker(false)}
          onConfirm={(lat, lng, label, radius) => {
            setBranchLocation({ lat, lng, label, radius });
            setShowBranchLocationPicker(false);
          }}
        />
      )}
    </div>
  );
};