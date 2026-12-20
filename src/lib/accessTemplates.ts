/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Admin Panel -> Users: Access Templates and bulk changes. Every change goes
// through the same per-user endpoints the Manage panel uses, so the server's
// permission checks and the access audit log (UserManagement.ts) apply to
// each account individually.

import { User } from '../types';
import { apiUrl } from './api';

export type TemplateFeature =
  | 'can_edit_delivery_date'
  | 'can_job_edit'
  | 'can_use_attendance'
  | 'can_use_tracking'
  | 'can_view_leave_summary'
  | SelfServiceFeature;

// Module Access -> "Also allow …" Self Service switches. Each has its own
// endpoint (UserManagement.ts) and, like modules, needs module-grant rights.
export type SelfServiceFeature =
  | 'can_view_movement_claims'
  | 'can_view_bill_claims'
  | 'can_view_timesheet'
  | 'can_view_leave_application'
  | 'can_view_tasks'
  | 'can_view_mobile_bill'
  | 'can_view_service_book'
  | 'can_view_loan_request'
  | 'can_view_targets'
  | 'can_use_mail'
  | 'can_view_roster'
  | 'can_take_break'
  | 'can_save_ride_places'
  | 'can_update_check_out'
  | 'can_add_adhoc_approver'
  | 'can_view_approval_history'
  | 'can_use_assistant_voice'
  | 'can_sign_documents'
  | 'can_view_payslip'
  | 'can_request_items';
const SELF_SERVICE_ENDPOINT: Record<SelfServiceFeature, string> = {
  can_view_movement_claims: 'movement-claim-access',
  can_view_bill_claims: 'bill-claim-access',
  can_view_timesheet: 'timesheet-access',
  can_view_leave_application: 'leave-application-access',
  can_view_tasks: 'tasks-access',
  can_view_mobile_bill: 'mobile-bill-access',
  can_view_service_book: 'service-book-access',
  can_view_loan_request: 'loan-request-access',
  can_view_targets: 'targets-access',
  can_use_mail: 'mail-access',
  can_view_roster: 'roster-access',
  can_take_break: 'break-access',
  can_save_ride_places: 'ride-places-access',
  can_update_check_out: 'check-out-update-access',
  can_add_adhoc_approver: 'adhoc-approver-access',
  can_view_approval_history: 'approval-history-access',
  can_use_assistant_voice: 'assistant-voice-access',
  can_sign_documents: 'sign-documents-access',
  can_view_payslip: 'payslip-access',
  can_request_items: 'request-items-access'
};
export const isSelfServiceFeature = (f: TemplateFeature): f is SelfServiceFeature => f in SELF_SERVICE_ENDPOINT;

export const TEMPLATE_FEATURES: { key: TemplateFeature; label: string; selfService?: boolean }[] = [
  { key: 'can_use_attendance', label: 'Remote Attendance' },
  { key: 'can_use_tracking', label: 'Live location tracking' },
  { key: 'can_view_leave_summary', label: 'Leave Summary on Dashboard' },
  { key: 'can_edit_delivery_date', label: 'Edit Delivery Date' },
  { key: 'can_job_edit', label: 'Job Edit' },
  { key: 'can_view_movement_claims', label: 'Check In/Out', selfService: true },
  { key: 'can_view_bill_claims', label: 'Bill Claim', selfService: true },
  { key: 'can_view_timesheet', label: 'Timesheet', selfService: true },
  { key: 'can_view_leave_application', label: 'Leave Application', selfService: true },
  { key: 'can_view_tasks', label: 'My Tasks', selfService: true },
  { key: 'can_view_mobile_bill', label: 'My SIM & Bill', selfService: true },
  { key: 'can_view_service_book', label: 'My Service Book', selfService: true },
  { key: 'can_view_loan_request', label: 'Loan / Advance Request', selfService: true },
  { key: 'can_view_targets', label: 'My Targets', selfService: true },
  { key: 'can_use_mail', label: 'Credence Mail', selfService: true },
  { key: 'can_view_roster', label: 'My Duty Roster', selfService: true },
  { key: 'can_take_break', label: 'Break Time', selfService: true },
  { key: 'can_save_ride_places', label: 'Book a Ride — saved places', selfService: true },
  { key: 'can_update_check_out', label: 'Remote Attendance — update Out Time', selfService: true },
  { key: 'can_add_adhoc_approver', label: 'Approvals — add an ad-hoc approver', selfService: true },
  { key: 'can_view_approval_history', label: 'Approval history of own requests', selfService: true },
  { key: 'can_use_assistant_voice', label: 'AI Assistant — voice', selfService: true },
  { key: 'can_sign_documents', label: 'Documents to Sign', selfService: true },
  { key: 'can_view_payslip', label: 'My Payslip', selfService: true },
  { key: 'can_request_items', label: 'Request SIM / ID Card', selfService: true }
];

export interface AccessTemplate {
  id: number;
  name: string;
  description: string;
  features: TemplateFeature[];
  modules: string[];
  // Given to every login Data Import -> Employee Details creates.
  is_default?: boolean;
  // Saved from Module Access ("Save as template"): the whole access — modules
  // with their layers, every switch, the Mobile App access. Applying it from
  // Module Access fills in exactly that; the lists above follow it.
  access?: TemplateAccess | null;
}
export interface TemplateAccess {
  modules: string[];
  layers: Record<string, string[]>;
  flags: Record<string, boolean>;
  app: { can: boolean; custom: boolean; items: string[] } | null;
}

export interface AccessViewer {
  isSuperAdmin: boolean;
  canGrantModuleAccess: boolean;
}

// Same rules as the server: a delegated Admin only ever changes role 'user'.
export function canEditUserFeatures(u: User, viewer: AccessViewer): boolean {
  return u.role !== 'superadmin' && (u.role !== 'admin' || viewer.isSuperAdmin);
}
export function canEditUserModules(u: User, viewer: AccessViewer): boolean {
  return viewer.canGrantModuleAccess && (u.role === 'user' || (u.role === 'admin' && viewer.isSuperAdmin));
}

async function put(token: string, path: string, body: unknown, templateName?: string) {
  const res = await fetch(apiUrl(path), {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(templateName ? { 'X-Access-Template': templateName } : {})
    },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Update failed');
}

// Turns on the template's switches and ADDS its modules — nothing the
// account already has is taken away.
export async function applyTemplateToUser(token: string, template: AccessTemplate, u: User, viewer: AccessViewer) {
  const basic = template.features.filter((f) => !isSelfServiceFeature(f));
  if (basic.length > 0) {
    await put(token, `/api/users/${u.id}/feature-permissions`, Object.fromEntries(basic.map((f) => [f, true])), template.name);
  }
  if (canEditUserModules(u, viewer)) {
    for (const f of template.features.filter(isSelfServiceFeature)) {
      if (!u[f]) await put(token, `/api/users/${u.id}/${SELF_SERVICE_ENDPOINT[f]}`, { [f]: true }, template.name);
    }
  }
  if (template.modules.length > 0 && canEditUserModules(u, viewer)) {
    const current = u.module_permissions || [];
    const merged = Array.from(new Set([...current, ...template.modules]));
    if (merged.length !== current.length) {
      await put(token, `/api/users/${u.id}/module-permissions`, { modules: merged }, template.name);
      // What they may do inside each module it adds, when the template sets
      // that; modules the account already had keep theirs.
      for (const m of template.modules) {
        const ls = template.access?.layers?.[m];
        if (current.includes(m as any) || !ls || !ls.length) continue;
        await put(token, `/api/users/${u.id}/module-permission-layers`, { module: m, layers: ls }, template.name);
      }
    }
  }
}

export async function setFeatureForUser(token: string, u: User, feature: TemplateFeature, value: boolean) {
  if (isSelfServiceFeature(feature)) await put(token, `/api/users/${u.id}/${SELF_SERVICE_ENDPOINT[feature]}`, { [feature]: value });
  else await put(token, `/api/users/${u.id}/feature-permissions`, { [feature]: value });
}

export interface BulkResult {
  done: number;
  skipped: string[];
  failed: { name: string; error: string }[];
}

// Runs one change per account, one after another, reporting progress.
export async function runBulk(
  users: User[],
  eligible: (u: User) => boolean,
  change: (u: User) => Promise<void>,
  onProgress: (done: number, total: number) => void
): Promise<BulkResult> {
  const result: BulkResult = { done: 0, skipped: [], failed: [] };
  const targets = users.filter((u) => {
    if (eligible(u)) return true;
    result.skipped.push(u.name);
    return false;
  });
  for (let i = 0; i < targets.length; i++) {
    try {
      await change(targets[i]);
      result.done++;
    } catch (err: any) {
      result.failed.push({ name: targets[i].name, error: err.message || 'Failed' });
    }
    onProgress(i + 1, targets.length);
  }
  return result;
}
