/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Employee Tracking -> whom an account may see (Admin Panel -> Users ->
// Module Access -> Employee Tracking -> "Who they can see"). Two lists per
// account: Departments (tracking_department_access) and single Employees
// (tracking_employee_access). Nothing in either = every employee, as before
// this existed. Anything ticked = only people in those Departments plus the
// Employees picked, on every tracking route: live map, status cards, notices,
// notice report, path history, Stay Report and Live Follow. A Superadmin
// always sees everyone.

// Three rules can be ticked beside the lists (tracking_rule_access), worked
// out again on every request so they follow Departments and the Employee
// record by themselves (the same people as Self Service -> My Team,
// MyTeamRoutes.ts myTeamOf):
//   team   — the team(s) this account is Supervisor of (an "everyone else"
//            team also holds its Department's people who are in no team);
//   direct — Employees whose record names them as Direct Supervisor;
//   head   — everyone of the Department(s) they are Head of.
// A ticked rule counts as "something ticked" even when it finds nobody: an
// account that stops being Supervisor then sees no one, never everyone.

import { myTeamOf } from "./MyTeamRoutes";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;

export const TRACKING_RULES = ["team", "direct", "head"] as const;
export type TrackingRule = (typeof TRACKING_RULES)[number];

export async function ensureTrackingScopeSchema(dbPool: any): Promise<void> {
  const run = async (label: string, sql: string) => {
    try {
      await dbPool.query(sql);
    } catch (err: any) {
      console.warn(`⚠️ Tracking scope (${label}): ${err.message}`);
    }
  };
  await run(
    "tracking_department_access",
    `CREATE TABLE IF NOT EXISTS tracking_department_access (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      department VARCHAR(150) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_user_department (user_id, department),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`
  );
  await run(
    "tracking_employee_access",
    `CREATE TABLE IF NOT EXISTS tracking_employee_access (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      employee_pk INT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_user_employee (user_id, employee_pk),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`
  );
  await run(
    "tracking_rule_access",
    `CREATE TABLE IF NOT EXISTS tracking_rule_access (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      rule_key VARCHAR(20) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_user_rule (user_id, rule_key),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`
  );
}

export interface TrackingScopeLists {
  departments: string[];
  employee_ids: number[];
  rules: TrackingRule[];
}

export async function getTrackingScopeLists(queryDB: QueryDB, userId: number): Promise<TrackingScopeLists> {
  const deps: any[] = (await queryDB("SELECT department FROM tracking_department_access WHERE user_id = ? ORDER BY department ASC", [userId]).catch(() => [])) || [];
  const emps: any[] = (await queryDB("SELECT employee_pk FROM tracking_employee_access WHERE user_id = ?", [userId]).catch(() => [])) || [];
  // Any other failure is thrown: reading it as "no rules" would show everyone.
  const rules: any[] =
    (await queryDB("SELECT rule_key FROM tracking_rule_access WHERE user_id = ?", [userId]).catch((err: any) => {
      if (err?.code === "ER_NO_SUCH_TABLE") return [];
      throw err;
    })) || [];
  return {
    departments: deps.map((r) => String(r.department)),
    employee_ids: emps.map((r) => Number(r.employee_pk)),
    rules: TRACKING_RULES.filter((k) => rules.some((r) => String(r.rule_key) === k))
  };
}

// Who each rule covers for this account right now: the teams / departments it
// comes from and the Employees (all_employees.id).
export type TrackingRulePeople = Record<TrackingRule, { labels: string[]; employee_ids: number[]; via: Map<number, string[]> }>;
export async function trackingRulePeople(queryDB: QueryDB, userId: number): Promise<TrackingRulePeople> {
  const out: TrackingRulePeople = {
    team: { labels: [], employee_ids: [], via: new Map() },
    direct: { labels: [], employee_ids: [], via: new Map() },
    head: { labels: [], employee_ids: [], via: new Map() }
  };
  for (const [pk, { via }] of await myTeamOf(queryDB, userId)) {
    for (const v of via) {
      // "Reports to you" = a further Supervisor on the record, not the Direct one.
      if (v.kind === "direct" && v.label !== "Direct report") continue;
      const r = out[v.kind];
      if (!r.via.has(pk)) r.employee_ids.push(pk);
      r.via.set(pk, [...(r.via.get(pk) || []), v.label]);
      if (v.kind !== "direct" && !r.labels.includes(v.label)) r.labels.push(v.label);
    }
  }
  return out;
}

// Why an account sees a person — the small tags on Employee Tracking.
export interface TrackingVia {
  kind: TrackingRule | "department" | "picked";
  label: string;
}

export interface TrackingScope {
  // all_employees.id of everyone this account may see
  employeePks: Set<number>;
  // their login accounts (location_pings are keyed by user_id)
  userIds: Set<number>;
  // all_employees.id / users.id -> why they are in it
  viaByEmployee: Map<number, TrackingVia[]>;
  viaByUser: Map<number, TrackingVia[]>;
}

// null = sees everyone (Superadmin, or nothing ticked).
export async function getTrackingScope(queryDB: QueryDB, user: any): Promise<TrackingScope | null> {
  if (!user || user.role === "superadmin") return null;
  const lists = await getTrackingScopeLists(queryDB, Number(user.id));
  if (lists.departments.length === 0 && lists.employee_ids.length === 0 && lists.rules.length === 0) return null;
  const depts = new Set(lists.departments);
  const picked = new Set(lists.employee_ids);
  const people = lists.rules.length ? await trackingRulePeople(queryDB, Number(user.id)) : null;
  const employees: any[] = (await queryDB("SELECT id, user_id, department FROM all_employees", [])) || [];
  const scope: TrackingScope = { employeePks: new Set(), userIds: new Set(), viaByEmployee: new Map(), viaByUser: new Map() };
  for (const e of employees) {
    const pk = Number(e.id);
    const via: TrackingVia[] = [];
    if (people) {
      for (const rule of lists.rules) {
        const labels = people[rule].via.get(pk);
        if (labels) via.push({ kind: rule, label: rule === "direct" ? "" : labels.join(", ") });
      }
    }
    if (depts.has(String(e.department || ""))) via.push({ kind: "department", label: String(e.department) });
    if (picked.has(pk)) via.push({ kind: "picked", label: "" });
    if (!via.length) continue;
    scope.employeePks.add(pk);
    scope.viaByEmployee.set(pk, via);
    if (e.user_id) {
      scope.userIds.add(Number(e.user_id));
      scope.viaByUser.set(Number(e.user_id), via);
    }
  }
  return scope;
}

export const inTrackingScope = (scope: TrackingScope | null, userId: number) => !scope || scope.userIds.has(Number(userId));

export const TRACKING_SCOPE_DENIED = "This employee is outside the people you can track. Ask your Superadmin to add them.";
