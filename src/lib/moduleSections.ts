/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// The sections the Admin Panel modules are grouped under — Module Access
// (ModuleAccessPage.tsx) and the Access Template editor use the same ones.
import type { AdminModuleKey } from '../types';

export type SectionKey = 'general' | 'chat' | 'pepm' | 'hr' | 'attendance' | 'claims' | 'employees' | 'hrops' | 'payroll' | 'mail' | 'mis' | 'other';

export const SECTIONS: { key: SectionKey; label: string; hint: string }[] = [
  { key: 'general', label: 'General', hint: 'Panels, emailing reports and the AI Assistant.' },
  { key: 'chat', label: 'Chat', hint: 'Chatbox, audio / video calls, and everything inside a chat.' },
  { key: 'pepm', label: 'PEPM', hint: 'Budgets, MPR entries, reports and material dispatch.' },
  { key: 'hr', label: 'HR', hint: 'Dashboard, approvals, notices, departments, tasks and targets.' },
  { key: 'attendance', label: 'Attendance & Leave', hint: 'Attendance, roster, leave applications and leave balances.' },
  { key: 'claims', label: 'Claims & Bills', hint: 'Check In/Out and bill claims, disbursement and mobile bills.' },
  { key: 'employees', label: 'Employees & Assets', hint: 'Employee records, tracking, assets and vehicles.' },
  { key: 'hrops', label: 'HR Operations', hint: 'Onboarding, exit, performance, recruitment and documents.' },
  { key: 'payroll', label: 'Payroll', hint: 'Salary, payslips and loans.' },
  { key: 'mail', label: 'Mail', hint: 'Credence Mail and Mail Administration.' },
  { key: 'mis', label: 'MIS & Settings', hint: 'Users, projects and branches.' },
  { key: 'other', label: 'Other', hint: 'Modules not placed in a section yet.' }
];


export const MODULE_SECTION: Partial<Record<AdminModuleKey, SectionKey>> = {
  reports: 'pepm', mprs: 'pepm', imports: 'pepm', recycle: 'pepm', editlog: 'pepm',
  admin_dashboard: 'hr', approvals: 'hr', notices: 'hr', holidays: 'hr', departments: 'hr', designations: 'hr', task_management: 'hr', target_reports: 'hr',
  attendance: 'attendance', attendance_reports: 'attendance', office_attendance: 'attendance', duty_roster: 'attendance', break_time: 'attendance', leave_applications: 'attendance',
  claims: 'claims', bill_claim: 'claims', disbursement: 'claims', mobile_bill: 'claims',
  employees: 'employees', tracking: 'employees', asset_management: 'employees', vehicle_management: 'employees', vehicle_maintainer: 'employees',
  hr_operations: 'hrops', exit_offboarding: 'hrops', performance_management: 'hrops', recruitment: 'hrops', grievance_disciplinary: 'hrops', hr_analytics: 'hrops', management_dashboard: 'hr', data_import: 'hr', document_vault: 'hrops',
  payroll: 'payroll',
  mail_admin: 'mail',
  users: 'mis', projects: 'mis', branches: 'mis', user_feedback: 'mis', chat_reports: 'chat', assistant_insights: 'mis', developer_options: 'mis', manage_extension: 'mis'
};
export const sectionOfModule = (k: AdminModuleKey): SectionKey => MODULE_SECTION[k] || 'other';

