/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Breadcrumb trail (ModulePath) for every Admin Panel tab — same grouping
// and labels as the sidebar (GlobalSidebar.tsx): Admin Panel -> PEPM
// Management / HRM (with its Attendance, Claims/Bill/Disbursement,
// Employee, HR Advanced sub-groups) / MIS.
const HRM = ['Admin Panel', 'HRM'];

export const ADMIN_TAB_PATH: Record<string, string[]> = {
  dashboard: ['Admin Panel', 'Admin Dashboard'],
  reports_insights: ['Admin Panel', 'Reports & Insights'],
  data_import: ['Admin Panel', 'HR Data Import'],

  reports: ['Admin Panel', 'PEPM Management', 'Reports'],
  mprs: ['Admin Panel', 'PEPM Management', 'MPR Nos'],
  imports: ['Admin Panel', 'PEPM Management', 'Data Import'],
  recycle: ['Admin Panel', 'PEPM Management', 'Job Recycle'],
  editlog: ['Admin Panel', 'PEPM Management', 'MPR Edit Log'],

  approvals: [...HRM, 'Approval Chain'],
  notices: [...HRM, 'Notices'],
  holidays: [...HRM, 'Holidays'],
  leave_applications: [...HRM, 'Monthly Leave Application'],
  departments: [...HRM, 'Departments'],
  designations: [...HRM, 'Designations'],

  attendance: [...HRM, 'Attendance', 'Remote Attendance'],
  timesheet_corrections: [...HRM, 'Attendance', 'Timesheet Corrections'],
  attendance_reports: [...HRM, 'Attendance', 'Monthly Attendance Report'],
  office_attendance: [...HRM, 'Attendance', 'Office Attendance'],
  duty_roster: [...HRM, 'Attendance', 'Duty Roster'],
  break_time: [...HRM, 'Attendance', 'Break Time'],

  claims: [...HRM, 'Claims/Bill/Disbursement', 'Check In/Out'],
  bill_claim: [...HRM, 'Claims/Bill/Disbursement', 'Bill Claim'],
  disbursement: [...HRM, 'Claims/Bill/Disbursement', 'Bill Disbursement'],
  bill_claim_policy: [...HRM, 'Claims/Bill/Disbursement', 'Bill Claim Policy'],

  employees: [...HRM, 'Employee', 'Employees'],
  tracking: [...HRM, 'Employee', 'Employee Tracking'],
  asset_management: [...HRM, 'Employee', 'Asset Management'],
  vehicle_management: [...HRM, 'Employee', 'Vehicle Management'],

  exit_offboarding: [...HRM, 'HR Advanced', 'Exit / Offboarding'],
  performance_management: [...HRM, 'HR Advanced', 'Performance Management'],
  recruitment: [...HRM, 'HR Advanced', 'Recruitment (ATS)'],
  grievance_disciplinary: [...HRM, 'HR Advanced', 'Grievance & Disciplinary'],
  hr_analytics: [...HRM, 'HR Advanced', 'HR Analytics'],
  management_dashboard: ['Admin Panel', 'Management Dashboard'],
  document_vault: [...HRM, 'HR Advanced', 'Document Vault'],
  hr_operations: [...HRM, 'HR Operations'],
  task_management: [...HRM, 'Task Management'],
  mobile_bill: ['Admin Panel', 'SIM Management', 'SIM & Mobile Bill'],
  target_reports: [...HRM, 'Target Reports'],

  users: ['Admin Panel', 'MIS', 'Users'],
  projects: ['Admin Panel', 'MIS', 'Projects'],
  branches: ['Admin Panel', 'MIS', 'Branches'],
  mail_admin: ['Admin Panel', 'MIS', 'Mail Administration'],

  permanent_delete_log: ['Admin Panel', 'Permanent Delete Log'],
  companies: ['Admin Panel', 'Companies'],
  devices: ['Admin Panel', 'Device Access'],
  user_feedback: ['Admin Panel', 'MIS', 'User Feedback'],
  chat_reports: ['Admin Panel', 'MIS', 'Chat Reports'],
  assistant_insights: ['Admin Panel', 'MIS', 'Assistant Insights'],
  manage_extension: ['Admin Panel', 'Settings & Administration', 'Manage Extension'],
  developer_options: ['Admin Panel', 'Developer Options'],
  active_users: ['Admin Panel', 'Active Users'],
  chat_data: ['Admin Panel', 'Chat Data'],
  servers: ['Admin Panel', 'Servers']
};
