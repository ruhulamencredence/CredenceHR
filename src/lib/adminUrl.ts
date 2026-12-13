// Admin Panel tab <-> browser address (/admin/departments, /admin/hr-operations…).
// The tab key itself is the page name, with "_" written as "-" in the address.
// Not used inside the native mobile app, where the page is served from files.

export const ADMIN_URL_PREFIX = '/admin/';

export const adminUrlEnabled = () => {
  try {
    return !(window as any).Capacitor?.isNativePlatform?.();
  } catch {
    return true;
  }
};

export const adminTabToPath = (tab: string) => `${ADMIN_URL_PREFIX}${tab.replace(/_/g, '-')}`;

// "/admin/hr-operations" -> "hr_operations"; anything else -> null.
export const adminPathToTab = (pathname: string): string | null => {
  const m = /^\/admin\/([a-z0-9-]+)\/?$/i.exec(pathname);
  const tab = m ? m[1].toLowerCase().replace(/-/g, '_') : null;
  // Old bookmarks: the Bill Claim tab used to be /admin/conveyance.
  return tab === 'conveyance' ? 'bill_claim' : tab;
};

export const openedOnAdminUrl = () => adminUrlEnabled() && adminPathToTab(window.location.pathname) !== null;

// Tabs an address may name — anything else is ignored.
export const ADMIN_TAB_KEYS = new Set<string>(["dashboard", "reports_insights", "data_import", "projects", "branches", "mprs", "imports", "reports", "users", "employees", "departments", "designations", "attendance", "timesheet_corrections", "attendance_reports", "leave_applications", "office_attendance", "tracking", "recycle", "editlog", "notices", "claims", "approvals", "bill_claim", "bill_claim_policy", "disbursement", "holidays", "asset_management", "vehicle_management", "permanent_delete_log", "companies", "devices", "active_users", "chat_data", "exit_offboarding", "performance_management", "recruitment", "grievance_disciplinary", "hr_analytics", "management_dashboard", "document_vault", "hr_operations", "task_management", "mobile_bill", "target_reports", "mail_admin", "duty_roster", "break_time", "user_feedback", "chat_reports", "assistant_insights", "developer_options", "manage_extension"]);
