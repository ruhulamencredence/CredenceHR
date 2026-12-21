/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Speed step ka: Home's opening reads travel in one request.
//
// As the app starts (main.tsx, before Home's own code has even downloaded),
// one POST /api/boot-batch asks for the read-only addresses Home asked for
// the last time it opened (BootBatchRoutes.ts). When a card then calls
// fetch('/api/my-approvals') as before, the patched fetch (company.ts) hands
// it the answer from that batch instead of a new request. Anything not in
// the batch, a failed answer, a different sign-in or a read more than a few
// seconds after start goes to the server as usual, and any change (a non-GET
// request) throws the batch away — so a card never sees stale data.
//
// Which addresses go in the batch is learned per account and device: the
// batchable reads made in the first seconds are remembered for next time.

import { BOOT_BATCH_MAX, bootBatchPath } from './bootBatchPaths';
import { launchedIntoChat } from './chatApp';

const KEY = 'credence_boot_batch_v1';
const USE_MS = 10_000; // answers older than this are not handed out
const LEARN_MS = 6_000; // reads in this window are remembered for next time

// First open on this device: what a normal Home asks for.
const DEFAULT_URLS = [
  '/api/auth/me',
  '/api/session-policy',
  '/api/companies/mine',
  '/api/sidebar/counts',
  '/api/alerts/unread-count?bell=1',
  '/api/chat/unread-count',
  '/api/site-attendance/my-teams',
  '/api/guard/my-relief',
  '/api/my-attendance-summary',
  '/api/my-approvals',
  '/api/my-team',
  '/api/my-holiday-group',
  '/api/attendance/my-projects',
  '/api/vehicles/requisitions',
  '/api/assets/my',
  '/api/assets/requisitions/my',
  '/api/notices/active',
  '/api/tutorials',
  '/api/welcome-slides/status',
  '/api/assistant/support/access',
  '/api/assistant/support/mine'
];

interface Item {
  url: string;
  status: number;
  headers: Record<string, string>;
  body: string;
}

let started = 0;
let auth = '';
let account = '';
let asked = new Set<string>();
let pending: Promise<Map<string, Item>> | null = null;
const seen = new Set<string>();
// The answers are handed out only once Home (UserPanel / AdminPanel) has
// painted, or after GATE_MS: arriving earlier they made the app re-render
// while Home's own code was still starting, and Home showed later.
const GATE_MS = 3_000;
let openGate: () => void = () => undefined;
const gate = new Promise<void>((resolve) => {
  openGate = resolve;
});
export function markHomeShown() {
  openGate();
}

const rel = (url: string) => (url.startsWith(window.location.origin) ? url.slice(window.location.origin.length) : url);

function readLearned(): string[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    return v && v.u === account && Array.isArray(v.urls) ? v.urls.filter((u: unknown) => typeof u === 'string' && bootBatchPath(u)) : null;
  } catch {
    return null;
  }
}

function saveLearned() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ u: account, urls: [...seen].slice(0, BOOT_BATCH_MAX) }));
  } catch {
    // storage unavailable: the default list is used next time
  }
}

// Called once from main.tsx, after installCompanyHeader().
export async function startBootBatch() {
  try {
    if (started || window.location.pathname !== '/') return;
    // Opened with the Credence Chat icon: Home isn't shown (never consumes the launch).
    if (await launchedIntoChat()) return;
    if (started) return;
    const token = localStorage.getItem('mpr_token');
    const user = JSON.parse(localStorage.getItem('mpr_user') || 'null');
    if (!token || !user?.id) return;
    started = Date.now();
    auth = `Bearer ${token}`;
    account = String(user.id);
    const urls = (readLearned() ?? DEFAULT_URLS).slice(0, BOOT_BATCH_MAX);
    window.setTimeout(saveLearned, LEARN_MS);
    window.setTimeout(markHomeShown, GATE_MS);
    if (!urls.length) return;
    asked = new Set(urls);
    pending = fetch('/api/boot-batch', {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls })
    })
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((d) => new Map<string, Item>((Array.isArray(d?.items) ? d.items : []).map((i: Item) => [i.url, i])))
      .catch(() => new Map());
  } catch {
    pending = null;
  }
}

const authOf = (input: RequestInfo | URL, init?: RequestInit) => new Headers(init?.headers || (input instanceof Request ? input.headers : undefined)).get('Authorization') || '';

// From the patched fetch (company.ts), for a same-origin /api request.
// Returns the batch's answer, or null to send the request as usual.
export function fromBootBatch(url: string, input: RequestInfo | URL, init?: RequestInit): Promise<Response | null> | null {
  if (!started) return null;
  const u = rel(url);
  if (u === '/api/boot-batch') return null;
  const method = String(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
  if (method !== 'GET') {
    // Something changed: later reads go to the server.
    pending = null;
    return null;
  }
  const fresh = Date.now() - started;
  if (fresh <= LEARN_MS && bootBatchPath(u) && seen.size < BOOT_BATCH_MAX) seen.add(u);
  if (!pending || fresh > USE_MS || !asked.has(u) || authOf(input, init) !== auth) return null;
  return Promise.all([pending, gate]).then(([m]) => {
    const it = m.get(u);
    if (!it || it.status >= 500) return null;
    const empty = it.status === 204 || it.status === 304;
    return new Response(empty ? null : it.body, { status: it.status, headers: it.headers });
  });
}
