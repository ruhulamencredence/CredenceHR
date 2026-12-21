/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// The read-only addresses Home asks for as the app opens, which may travel
// together in one POST /api/boot-batch (BootBatchRoutes.ts, lib/bootBatch.ts)
// instead of ~20 separate requests. Shared by the server (what it accepts)
// and the app (what it asks for). Only GETs that return JSON; each one still
// runs through its own route with the user's own token, so nothing here
// grants anything the route itself would refuse.
export const BOOT_BATCH_PATHS = new Set<string>([
  '/api/auth/me',
  '/api/session-policy',
  '/api/companies/mine',
  '/api/sidebar/counts',
  '/api/alerts/unread-count',
  '/api/chat/unread-count',
  '/api/site-attendance/my-teams',
  '/api/guard/my-relief',
  '/api/my-attendance-summary',
  '/api/my-approvals',
  '/api/my-team',
  '/api/my-holiday-group',
  '/api/calendar-attendance',
  '/api/holidays',
  '/api/attendance/my-projects',
  '/api/vehicles/requisitions',
  '/api/assets/my',
  '/api/assets/requisitions/my',
  '/api/notices/active',
  '/api/tutorials',
  '/api/welcome-slides/status',
  '/api/assistant/support/access',
  '/api/assistant/support/mine'
]);

export const BOOT_BATCH_MAX = 25;

// "/api/x?y=1" -> "/api/x" when it's an address that may go in the batch.
export function bootBatchPath(url: string): string | null {
  if (!url.startsWith('/api/') || url.length > 300 || url.includes('..') || url.includes('#')) return null;
  const path = url.split('?')[0];
  return BOOT_BATCH_PATHS.has(path) ? path : null;
}
