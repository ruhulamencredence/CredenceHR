/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Asset Management (Employee Profile -> "My Assets" / "New Requisition" /
// "Requisition Status", plus Admin Panel -> Asset Management) — split into
// its own file from day one, same reasoning as profileRoutes.ts /
// BillClaimRoutes.ts / PayrollRoutes.ts: server.ts is already huge,
// so new features go in their own module and are registered from inside
// startServer() via registerAssetManagementRoutes(), reusing that request's
// authenticateToken/requireAdmin/requireModule/queryDB rather than a second
// Express app or DB connection.
//
// Data model (see ensureAssetManagementSchema below / schema.sql):
//   assets              — the company's asset inventory (one row per
//                          physical item: a specific laptop, monitor, etc.).
//   asset_requisitions  — an Employee's request for a new/replacement asset.
//                          Status timeline: pending -> approved -> dispatched
//                          -> fulfilled, or rejected at any approval step.
//                          ('manager_approved' is a legacy status kept in the
//                          ENUM only so pre-existing rows from before this
//                          Approval Workflow migration still render — new
//                          requisitions never enter it.)
//   asset_assignments   — who has which asset right now, and the full
//                          handover/return history for a given asset.
//                          returned_date IS NULL means still in use.
//
// Approval routing (matching the Asset Management flowchart — Supervisor
// Approval, then HR/IT Department Review) now goes entirely through the same
// Dynamic Approval Engine every other module uses (see
// createTemplateApprovalRequest/performApprovalAction in server.ts,
// request_type 'asset'): Layer 1 defaults to the requester's own Supervisor
// (Direct Supervisor, falling back to Department Supervisor) exactly like
// Conveyance/Leave/Timesheet, unless a Superadmin builds an 'asset' Template
// whose own Layer 1 overrides it; every Layer after that is that Template's
// hand-picked approvers, changeable from Admin Panel -> Approvals ->
// Templates the same way as any other module's chain. This REPLACES the
// hardcoded two-step Line-Manager-then-IT/Admin flow this file used to
// implement itself — approving/rejecting a requisition now happens from the
// generic Admin Panel -> Approvals queue / "My Approvals" (POST
// /api/approvals/:id/act, /api/my-approvals/:id/act), not from a route in
// this file. Once the LAST step approves, the requisition flips to
// 'approved' (finalizeAssetRequisitionApproval, server.ts) — IT/Admin then
// still has to actually hand over a specific inventory item via POST
// /api/assets/requisitions/:id/fulfill below, which remains this file's own
// concern (not part of the Approval Workflow).

import type { Express } from "express";
import type { AlertType } from "./Alerts";
import { registerAssetEmptiesRoutes, withEmptyInfo } from "./AssetEmpties";

interface AssetManagementRouteDeps {
  authenticateToken: any;
  requireAdmin: any;
  // Same requireModule(moduleKey) factory every other Admin Panel module
  // uses (server.ts) — a Superadmin always passes; an Admin/User needs the
  // 'asset_management' key granted via Admin Panel -> Users -> Module Access.
  requireModule: (moduleKey: "asset_management") => any;
  queryDB: (sql: string, params?: any[]) => Promise<any>;
  // Same helper GrievanceRoutes.ts/VehicleManagementRoutes.ts use for their
  // own canManage() — lets POST .../fulfill recognize a plain 'user' role
  // account that holds the 'asset_management' Module Access grant, same as
  // requireModule's own role-permissiveness (see wasFinalApprover's own
  // callers below for the OTHER way in, no grant needed at all).
  getAdminModules: (userId: number) => Promise<string[]>;
  createAlert: (
    queryDB: (sql: string, params?: any[]) => Promise<any>,
    params: { userId: number; type: AlertType; title: string; message: string; relatedType?: string; relatedId?: number }
  ) => Promise<void>;
  // Dynamic Approval Engine (server.ts) — routes a submitted requisition
  // through request_type 'asset' the same way Conveyance/Leave/Timesheet
  // already do. See the design note above registerAssetManagementRoutes.
  createTemplateApprovalRequest: (
    requestType: "bill_claim" | "leave" | "timesheet" | "asset",
    sourceType: "bill_claim" | "attendance_correction" | "leave_application" | "asset_requisition",
    sourceId: number,
    requestedBy: number
  ) => Promise<{ autoApproved: boolean; template: any | null }>;
  getCurrentStepApprovers: (request: any) => Promise<{ user_id: number; user_name: string | null }[]>;
  // True when the request's current Layer is the Template's 'asset_fulfiller'
  // Layer (server.ts) — that approver fulfills instead of approving.
  isAssetFulfillerStep: (request: any) => Promise<boolean>;
  // Auto-approve path (no Supervisor and no Template resolved at all) — same
  // finalize function performApprovalAction's 'asset_requisition' branch
  // calls once the Approval Workflow's LAST step signs off.
  finalizeAssetRequisitionApproval: (requisitionId: number, approvedBy: number, remarks: string | null) => Promise<void>;
}

const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

// Self-healing migration — same pattern as ensurePayrollSchema in
// PayrollRoutes.ts: CREATE TABLE IF NOT EXISTS means a normal server restart
// is enough to pick this up on an already-running database, no manual SQL
// required. Called from server.ts's ensureSchemaMigrations() alongside every
// other table.
export async function ensureAssetManagementSchema(dbPool: any): Promise<void> {
  if (!dbPool) return;
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS assets (
        id INT AUTO_INCREMENT PRIMARY KEY,
        asset_tag VARCHAR(50) NOT NULL UNIQUE,
        name VARCHAR(255) NOT NULL,
        category VARCHAR(100) NOT NULL,
        serial_number VARCHAR(150) NULL,
        purchase_date DATE NULL,
        status ENUM('available','assigned','maintenance','disposed') NOT NULL DEFAULT 'available',
        condition_note VARCHAR(255) NULL,
        created_by INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS asset_requisitions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        employee_user_id INT NOT NULL,
        asset_category VARCHAR(100) NOT NULL,
        reason TEXT NOT NULL,
        urgency ENUM('low','medium','high') NOT NULL DEFAULT 'medium',
        target_date DATE NULL,
        attachment_filename VARCHAR(255) NULL,
        attachment_mimetype VARCHAR(150) NULL,
        attachment_data LONGBLOB NULL,
        status ENUM('pending','manager_approved','approved','rejected','dispatched','fulfilled') NOT NULL DEFAULT 'pending',
        manager_id INT NULL,
        manager_decided_at TIMESTAMP NULL DEFAULT NULL,
        manager_remarks TEXT NULL,
        admin_decided_by INT NULL,
        admin_decided_at TIMESTAMP NULL DEFAULT NULL,
        rejection_reason TEXT NULL,
        assigned_asset_id INT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (employee_user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (manager_id) REFERENCES users(id) ON DELETE SET NULL,
        FOREIGN KEY (admin_decided_by) REFERENCES users(id) ON DELETE SET NULL,
        FOREIGN KEY (assigned_asset_id) REFERENCES assets(id) ON DELETE SET NULL
      )
    `);
    // Line items on a requisition — an Employee's "New Requisition" can now
    // ask for several things at once (e.g. "Stapler x2" + "A4 Paper x5
    // reams"), each with its own purpose/unit/quantity. asset_requisitions
    // itself still holds ONE summarized asset_category/reason (see
    // summarizeItems() below) purely so every existing column/alert/message
    // that reads requisition.asset_category or .reason keeps working
    // unchanged — the itemized breakdown always lives here instead.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS asset_requisition_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        requisition_id INT NOT NULL,
        item_name VARCHAR(150) NOT NULL,
        purpose TEXT NOT NULL,
        unit VARCHAR(50) NOT NULL,
        quantity DECIMAL(10,2) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (requisition_id) REFERENCES asset_requisitions(id) ON DELETE CASCADE
      )
    `);
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS asset_assignments (
        id INT AUTO_INCREMENT PRIMARY KEY,
        asset_id INT NOT NULL,
        employee_user_id INT NOT NULL,
        requisition_id INT NULL,
        assigned_date DATE NOT NULL,
        returned_date DATE NULL,
        condition_on_assign ENUM('new','good') NOT NULL DEFAULT 'good',
        condition_on_return ENUM('good','damaged','lost') NULL,
        assigned_by INT NOT NULL,
        acknowledged_at TIMESTAMP NULL DEFAULT NULL,
        return_requested_at TIMESTAMP NULL DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (asset_id) REFERENCES assets(id) ON DELETE CASCADE,
        FOREIGN KEY (employee_user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (requisition_id) REFERENCES asset_requisitions(id) ON DELETE SET NULL,
        FOREIGN KEY (assigned_by) REFERENCES users(id) ON DELETE CASCADE
      )
    `);
    // Flowchart's "মালামাল কি ঠিক আছে? — না (গরমিল/ড্যামেজ) -> অ্যাডজাস্টমেন্ট/
    // ক্লেইম রিকোয়েস্ট -> ইনভেন্টরি কর্তৃক সমস্যার সমাধান" branch: instead of
    // Accept & Acknowledge, an Employee can report the handed-over item
    // doesn't match the requisition (wrong item) or arrived damaged/missing.
    // One row per report; resolving it (optionally swapping in a different
    // asset) is what lets the Employee go back to a normal Acknowledge.
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS asset_assignment_claims (
        id INT AUTO_INCREMENT PRIMARY KEY,
        assignment_id INT NOT NULL,
        employee_user_id INT NOT NULL,
        issue_type ENUM('mismatch','damaged','missing','other') NOT NULL DEFAULT 'other',
        description TEXT NOT NULL,
        status ENUM('pending','resolved') NOT NULL DEFAULT 'pending',
        resolution_note TEXT NULL,
        resolved_by INT NULL,
        resolved_at TIMESTAMP NULL DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (assignment_id) REFERENCES asset_assignments(id) ON DELETE CASCADE,
        FOREIGN KEY (employee_user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (resolved_by) REFERENCES users(id) ON DELETE SET NULL
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure Asset Management tables exist: " + err.message);
  }
  // Supervisor item edits: which lines the employee asked for vs. which the
  // Supervisor added, the quantity the employee originally asked for, and
  // soft-removal so a deleted line still shows in the history.
  for (const [col, def] of [
    ["source", "VARCHAR(20) NULL"],
    ["original_quantity", "DECIMAL(10,2) NULL"],
    ["edited_by", "INT NULL"],
    ["removed_at", "TIMESTAMP NULL DEFAULT NULL"],
    ["removed_by", "INT NULL"]
  ]) {
    try {
      await dbPool.query(`ALTER TABLE asset_requisition_items ADD COLUMN ${col} ${def}`);
    } catch (err: any) {
      if (err.code !== "ER_DUP_FIELDNAME") console.warn(`⚠️ Could not add asset_requisition_items.${col}: ` + err.message);
    }
  }
  // Whether Admin Panel -> Asset Management shows its Inventory tab (and
  // accepts inventory add/edit). Off by default; a Superadmin turns it back
  // on from that page when stock is to be kept in the app again.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS asset_settings (
        id INT PRIMARY KEY,
        show_inventory TINYINT(1) NOT NULL DEFAULT 0,
        updated_by INT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure asset_settings table: " + err.message);
  }
  // One row per operation on a requisition (submitted, each approval, item
  // edits, hand-over, acknowledge, issue reported/resolved, return…) — the
  // requester's History view reads this.
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS asset_requisition_events (
        id INT AUTO_INCREMENT PRIMARY KEY,
        requisition_id INT NOT NULL,
        actor_user_id INT NULL,
        actor_name VARCHAR(150) NULL,
        action VARCHAR(50) NOT NULL,
        message TEXT NOT NULL,
        details_json TEXT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_asset_req_events_req (requisition_id)
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure asset_requisition_events table exists: " + err.message);
  }
  // What the fulfiller typed on the handover form for this line (quantity,
  // unit and a free-text note) — the fulfill form lists the requisition's
  // own items instead of picking from inventory, so a consumable ("A4 Paper
  // x 5 reams") is handed over with its real quantity.
  for (const [col, def] of [
    ["quantity", "DECIMAL(10,2) NULL"],
    ["unit", "VARCHAR(50) NULL"],
    ["handover_note", "TEXT NULL"],
    // Who physically got it, when (the employee, someone on their behalf —
    // an Employee — or an outsider by name and mobile).
    ["handed_to_kind", "VARCHAR(10) NULL"],
    ["handed_to_employee_id", "INT NULL"],
    ["handed_to_name", "VARCHAR(150) NULL"],
    ["handed_to_mobile", "VARCHAR(30) NULL"],
    ["handed_over_at", "DATETIME NULL"],
    // My Assets -> Return: why, the condition as the employee sees it, and how
    // it reaches the store (themself, or through someone).
    ["return_reason", "VARCHAR(30) NULL"],
    ["return_condition_said", "VARCHAR(10) NULL"],
    ["return_via_kind", "VARCHAR(10) NULL"],
    ["return_via_employee_id", "INT NULL"],
    ["return_via_name", "VARCHAR(150) NULL"],
    ["return_via_mobile", "VARCHAR(30) NULL"],
    ["return_note", "VARCHAR(500) NULL"],
    // The store keeper (or Asset Management) taking it back.
    ["received_by", "INT NULL"],
    ["received_from_name", "VARCHAR(150) NULL"],
    ["received_at", "DATETIME NULL"],
    ["receive_note", "VARCHAR(500) NULL"]
  ]) {
    try {
      await dbPool.query(`ALTER TABLE asset_assignments ADD COLUMN ${col} ${def}`);
    } catch (err: any) {
      if (err.code !== "ER_DUP_FIELDNAME") console.warn(`⚠️ Could not add asset_assignments.${col}: ` + err.message);
    }
  }
  // A handover / return through an Employee used to copy their personal mobile
  // (all_employees.mobile). The personal number is shown only in Admin Panel ->
  // Employees, so saved copies become the office Contact No. (phone), or empty.
  // An outsider's typed number ("other") is left alone. Idempotent.
  for (const [kind, empCol, mobCol] of [
    ["handed_to_kind", "handed_to_employee_id", "handed_to_mobile"],
    ["return_via_kind", "return_via_employee_id", "return_via_mobile"]
  ]) {
    try {
      await dbPool.query(
        `UPDATE asset_assignments a JOIN all_employees e ON e.id = a.${empCol}
            SET a.${mobCol} = NULLIF(TRIM(e.phone), '')
          WHERE a.${kind} = 'employee' AND e.mobile IS NOT NULL AND TRIM(e.mobile) <> '' AND a.${mobCol} = e.mobile AND NOT (e.phone <=> e.mobile)`
      );
    } catch (err: any) {
      console.warn(`⚠️ Could not replace saved personal mobiles in asset_assignments.${mobCol}: ` + err.message);
    }
  }
}

// Title of the alert the requester gets for each kind of operation.
const EVENT_ALERT_TITLE: Record<string, string> = {
  submitted: "Asset Requisition Submitted",
  approved_step: "Asset Requisition — Layer Approved",
  approved: "Requisition Approved",
  rejected: "Requisition Rejected",
  items_edited: "Your Asset Requisition Was Edited",
  handed_over: "Asset Handed Over",
  acknowledged: "Asset Acknowledged",
  issue_reported: "Asset Issue Reported",
  issue_resolved: "Asset Issue Resolved",
  return_requested: "Asset Return Requested",
  returned: "Asset Return Recorded"
};

// Records an item coming back: the assignment closes, the asset goes back
// to stock (good), maintenance (damaged) or is disposed (lost), the
// requisition log notes it and the employee is told. False when someone
// already received it (two people at once): nothing is written then.
// Also used by Exit / Offboarding (ExitOffboardingRoutes.ts).
export type ReturnCondition = "good" | "damaged" | "lost";
export async function recordAssetReturn(
  queryDB: AssetManagementRouteDeps["queryDB"],
  createAlert: AssetManagementRouteDeps["createAlert"],
  a: any,
  actor: any,
  condition: ReturnCondition,
  receivedFrom: string | null,
  note: string | null
): Promise<boolean> {
  // Brought back in person: it came from the employee.
  if (!receivedFrom) {
    const e: any[] = (await queryDB("SELECT name FROM users WHERE id = ?", [a.employee_user_id])) || [];
    receivedFrom = e[0]?.name ? String(e[0].name).slice(0, 150) : null;
  }
  const done: any = await queryDB(
    "UPDATE asset_assignments SET returned_date = CURDATE(), condition_on_return = ?, received_by = ?, received_from_name = ?, received_at = NOW(), receive_note = ? WHERE id = ? AND returned_date IS NULL",
    [condition, actor.id, receivedFrom, note, a.id]
  );
  if (!Number(done?.affectedRows)) return false;
  const nextAssetStatus = condition === "good" ? "available" : condition === "damaged" ? "maintenance" : "disposed";
  await queryDB("UPDATE assets SET status = ? WHERE id = ?", [nextAssetStatus, a.asset_id]);
  const asset = (await queryDB("SELECT * FROM assets WHERE id = ?", [a.asset_id]))[0];
  const what = asset ? `${asset.name} (${asset.asset_tag})` : "an item";
  if (a.requisition_id) {
    await queryDB("UPDATE asset_requisitions SET status = 'fulfilled' WHERE id = ? AND status = 'dispatched'", [a.requisition_id]);
    await logAssetRequisitionEvent(queryDB, createAlert, { requisitionId: Number(a.requisition_id), actor, action: "returned", message: `${actor.name || "IT/Admin"} received ${what} back${receivedFrom ? ` from ${receivedFrom}` : ""} — condition: ${condition}.` });
  }
  if (Number(a.employee_user_id) !== Number(actor.id)) {
    await createAlert(queryDB, {
      userId: Number(a.employee_user_id),
      type: "asset_requisition" as AlertType,
      title: "Return received",
      message: `${actor.name || "The store"} received ${what} back${receivedFrom ? ` from ${receivedFrom}` : ""} — condition: ${condition}. It is no longer in your name.`,
      relatedType: "asset_handover",
      relatedId: Number(a.requisition_id) || Number(a.id)
    }).catch(() => {});
  }
  return true;
}

// Records one operation on an Asset Requisition in asset_requisition_events
// and, unless the requester did it themselves (or notify is false because
// the caller already sends its own alert), notifies the requester. Never
// throws — history/notification failures mustn't fail the operation.
// Exported so server.ts's performApprovalAction can log approvals too.
export async function logAssetRequisitionEvent(
  queryDB: (sql: string, params?: any[]) => Promise<any>,
  createAlert: AssetManagementRouteDeps["createAlert"],
  opts: {
    requisitionId: number;
    actor: { id?: number | null; name?: string | null } | null;
    action: string;
    message: string;
    details?: any;
    notify?: boolean;
  }
) {
  try {
    await queryDB(
      `INSERT INTO asset_requisition_events (requisition_id, actor_user_id, actor_name, action, message, details_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        opts.requisitionId,
        opts.actor?.id ?? null,
        opts.actor?.name ?? null,
        opts.action,
        opts.message,
        opts.details != null ? JSON.stringify(opts.details) : null
      ]
    );
    if (opts.notify === false) return;
    const rows = await queryDB("SELECT * FROM asset_requisitions WHERE id = ?", [opts.requisitionId]);
    const requisition = rows[0];
    if (!requisition || Number(requisition.employee_user_id) === Number(opts.actor?.id)) return;
    await createAlert(queryDB, {
      userId: Number(requisition.employee_user_id),
      type: "asset_requisition" as AlertType,
      title: EVENT_ALERT_TITLE[opts.action] || "Asset Requisition Update",
      message: opts.message,
      relatedType: "asset_requisition",
      relatedId: opts.requisitionId
    });
  } catch (err: any) {
    console.warn("⚠️ Could not record history for Asset Requisition #" + opts.requisitionId + ": " + err.message);
  }
}

// Claims (issues an employee reports on a handed-over item) are resolved
// from Admin Panel -> Asset Management -> Issue Reports, which needs the
// 'asset_management' module. When this is true, whoever handed the item
// over (asset_assignments.assigned_by — e.g. the Template's Asset Fulfiller)
// can also resolve claims on it from Self Service -> My Asset -> "Approved
// by Me", with no module grant. Ready but switched off for now.
const FULFILLER_CAN_RESOLVE_CLAIMS = false;

export function registerAssetManagementRoutes(app: Express, deps: AssetManagementRouteDeps) {
  const {
    authenticateToken,
    requireAdmin,
    requireModule,
    queryDB,
    getAdminModules,
    createAlert,
    createTemplateApprovalRequest,
    getCurrentStepApprovers,
    isAssetFulfillerStep,
    finalizeAssetRequisitionApproval
  } = deps;

  async function canManage(userId: number, role: string): Promise<boolean> {
    if (role === "superadmin") return true;
    if (role !== "admin" && role !== "user") return false;
    const modules = await getAdminModules(userId);
    return modules.includes("asset_management");
  }

  const logEvent = (
    requisitionId: number,
    actor: { id?: number | null; name?: string | null } | null,
    action: string,
    message: string,
    opts: { details?: any; notify?: boolean } = {}
  ) => logAssetRequisitionEvent(queryDB, createAlert, { requisitionId, actor, action, message, ...opts });

  const requisitionSelectBase = `
    SELECT r.*, u.name AS employee_name, m.name AS manager_name, a.name AS asset_name, a.asset_tag AS asset_tag
      FROM asset_requisitions r
      JOIN users u ON u.id = r.employee_user_id
      LEFT JOIN users m ON m.id = r.manager_id
      LEFT JOIN assets a ON a.id = r.assigned_asset_id
  `;

  // A validated, non-empty items[] from the New Requisition form -> the
  // single asset_category/reason string asset_requisitions itself stores
  // (so Alerts messages and every other place that reads those two columns
  // don't need to know about multi-item requisitions at all).
  function summarizeItems(items: { item_name: string; purpose: string }[]): { category: string; reason: string } {
    const category =
      items.length === 1 ? items[0].item_name : `${items[0].item_name} +${items.length - 1} more`;
    const reason = items.map((it) => `${it.item_name}: ${it.purpose}`).join(" | ");
    return { category, reason };
  }

  // Attaches each requisition's line items (asset_requisition_items) as
  // r.items. A requisition submitted before this feature existed has no
  // child rows, so it falls back to a single synthetic item built from its
  // own asset_category/reason/quantity-less legacy shape — old requests
  // still render fine in the itemized UI without a data migration.
  // Items that come back empty carry what was promised and what is still due
  // (AssetEmpties.ts).
  async function attachItems<T extends { id: number; asset_category: string; reason: string }>(rows: T[]): Promise<(T & { items: any[] })[]> {
    if (rows.length === 0) return rows as (T & { items: any[] })[];
    const ids = rows.map((r) => r.id);
    const lines: any[] = await queryDB(
      `SELECT * FROM asset_requisition_items WHERE requisition_id IN (${ids.map(() => "?").join(",")}) ORDER BY id ASC`,
      ids
    );
    const employeeOf = new Map<number, number>(rows.map((r: any) => [Number(r.id), Number(r.employee_user_id)]));
    const itemRows = await withEmptyInfo(queryDB, lines, (it) => employeeOf.get(Number(it.requisition_id)) || 0);
    const byRequisition = new Map<number, any[]>();
    for (const it of itemRows) {
      if (!byRequisition.has(it.requisition_id)) byRequisition.set(it.requisition_id, []);
      byRequisition.get(it.requisition_id)!.push(it);
    }
    // Lines the Supervisor removed are kept (for history) as removed_items,
    // never as part of the live requisition.
    return rows.map((r) => {
      const all = byRequisition.get(r.id);
      if (!all) return { ...r, items: [{ item_name: r.asset_category, purpose: r.reason, unit: "pcs", quantity: 1 }], removed_items: [] };
      return { ...r, items: all.filter((it) => !it.removed_at), removed_items: all.filter((it) => !!it.removed_at) };
    });
  }

  // Attaches r.pending_with — who this requisition's Approval Workflow is
  // CURRENTLY waiting on, for every row with status 'pending' (undefined/
  // null on any other status, or if no approval_requests row is found —
  // e.g. a legacy pre-Approval-Workflow requisition). Resolved the same way
  // GET /api/approvals does: the request's current step's approver(s), via
  // getCurrentStepApprovers (the Supervisor auto-layer when it's step 1, or
  // the Template's own step otherwise) — ANY ONE of them clears the step,
  // so all are shown, not just one.
  // Plain any[] in/out (not generic over T) — chaining this with attachItems
  // (which has its own, differently-shaped generic) defeats TS's inference
  // either order; every caller already treats these rows as loosely-typed
  // DB result objects anyway.
  async function attachPendingApprover(rows: any[]): Promise<any[]> {
    const pendingIds = new Set(rows.filter((r) => r.status === "pending").map((r) => r.id));
    if (pendingIds.size === 0) return rows.map((r) => ({ ...r, pending_with: null }));

    const requestRows = await queryDB("SELECT * FROM approval_requests WHERE source_type = ?", ["asset_requisition"]);
    const requestByRequisitionId = new Map<number, any>(
      requestRows
        .filter((rr: any) => rr.status === "pending" && pendingIds.has(Number(rr.source_id)))
        .map((rr: any) => [Number(rr.source_id), rr])
    );

    const result: any[] = [];
    for (const r of rows) {
      const request = requestByRequisitionId.get(r.id);
      if (!request) {
        result.push({ ...r, pending_with: null });
        continue;
      }
      const approvers = await getCurrentStepApprovers(request);
      const names = approvers.map((a) => a.user_name).filter((n): n is string => !!n);
      result.push({ ...r, pending_with: names.length > 0 ? names.join(", ") : null });
    }
    return result;
  }

  // Was this account the one who cast the FINAL 'approved' action that
  // actually cleared a requisition's Approval Workflow (the last entry in
  // approval_requests.actions_json)? Answers "the person who approved this
  // may want to also finish the job (dispatch a specific inventory item)
  // without needing a SEPARATE 'asset_management' Module Access grant on
  // top of already being trusted as a Template approver" — see POST
  // .../requisitions/:id/fulfill and GET .../awaiting-my-fulfillment below.
  // Same pattern as VehicleManagementRoutes.ts's own wasFinalApprover.
  async function wasFinalApprover(requisitionId: number, userId: number): Promise<boolean> {
    const requestRows: any = await queryDB("SELECT * FROM approval_requests WHERE source_type = ?", ["asset_requisition"]);
    const request = requestRows.find((r: any) => Number(r.source_id) === requisitionId);
    if (!request) return false;
    let actions: any[] = [];
    try {
      actions = JSON.parse(request.actions_json || "[]");
    } catch {
      actions = [];
    }
    const last = actions[actions.length - 1];
    return !!last && last.action === "approved" && Number(last.approver_id) === Number(userId);
  }

  // This requisition's "HR/Admin Review" layer approvers (ApprovalTemplate
  // Manager.tsx's LAYER_NAMES step 2 — the Template's OWN step_order 1,
  // always, regardless of whether the auto Supervisor gate is also active as
  // a virtual step in front of it — a Template's own steps are always
  // HR-first: normally Supervisor(auto) -> HR(step_order 1) -> Inventory
  // (step_order 2), or, when skip_auto_supervisor's "জরুরি/HR Direct" path
  // is used (VehicleManagementRoutes.ts's POST .../admin-create equivalent
  // idea), HR/Admin's own step_order 1 IS the first real decision with no
  // Supervisor layer at all — either way HR is step_order 1). Used to CC HR
  // on every downstream operation (dispatch, issue reported/resolved,
  // employee's final Acknowledge) even once their own approval step is long
  // past and the request has moved on to Inventory/Store or fully cleared —
  // so HR keeps full visibility over where every requisition/asset stands
  // without having to be the one physically handling it (the user's
  // "admin/superadmin won't be doing the hand-over work, but still needs to
  // see it happen" requirement). Returns [] for a requisition with no
  // Template at all (Supervisor-only or auto-approved) — there's no
  // configured "HR layer" to notify in that case.
  async function getHrLayerApprovers(requisitionId: number): Promise<{ user_id: number; user_name: string | null }[]> {
    const requestRows: any = await queryDB("SELECT * FROM approval_requests WHERE source_type = ?", ["asset_requisition"]);
    const request = requestRows.find((r: any) => Number(r.source_id) === requisitionId);
    if (!request || !request.template_id) return [];
    const rows = await queryDB(
      `SELECT sa.user_id, u.name AS user_name
       FROM approval_template_step_approvers sa
       JOIN approval_template_steps s ON s.id = sa.step_id
       LEFT JOIN users u ON u.id = sa.user_id
       WHERE s.template_id = ? AND s.step_order = ?`,
      [request.template_id, 1]
    );
    return rows.map((r: any) => ({ user_id: Number(r.user_id), user_name: r.user_name }));
  }

  // Alerts every HR/Admin-layer approver on this requisition — see
  // getHrLayerApprovers above. Never throws — a notification failure
  // shouldn't fail the actual operation it's reporting on.
  // skipUserIds: whoever did the operation, or already got their own alert
  // about it, so nobody is told twice (or about their own action).
  async function notifyHrLayer(requisitionId: number, title: string, message: string, skipUserIds: (number | null | undefined)[] = []) {
    try {
      const skip = new Set(skipUserIds.filter((id) => id != null).map(Number));
      const approvers = await getHrLayerApprovers(requisitionId);
      for (const approver of approvers) {
        if (skip.has(Number(approver.user_id))) continue;
        await createAlert(queryDB, {
          userId: approver.user_id,
          type: "asset_requisition" as AlertType,
          title,
          message,
          relatedType: "asset_requisition",
          relatedId: requisitionId
        });
      }
    } catch (err: any) {
      console.warn("⚠️ Could not notify HR layer for Asset Requisition #" + requisitionId + ": " + err.message);
    }
  }

  // ---------------------------------------------------------------------
  // Employee self-service (Employee Profile -> Asset Management)
  // ---------------------------------------------------------------------

  // GET /api/assets/my — assets currently assigned to me (My Assets tab).
  // Each row also carries pending_claim (null once none/resolved) so the
  // Employee sees "Issue Reported — Awaiting Resolution" instead of the
  // Accept & Acknowledge button while IT/Admin is still working it.
  app.get("/api/assets/my", authenticateToken, async (req: any, res) => {
    try {
      const rows = await queryDB(
        `SELECT asg.id AS assignment_id, asg.assigned_date, asg.condition_on_assign,
                asg.acknowledged_at, asg.return_requested_at, asg.quantity, asg.unit, asg.handover_note, asg.requisition_id,
                asg.handed_to_kind, asg.handed_to_name, asg.return_via_kind, asg.return_via_name, asg.return_condition_said,
                a.id AS asset_id, a.asset_tag, a.name, a.category, a.serial_number, g.name AS given_by_name
           FROM asset_assignments asg
           JOIN assets a ON a.id = asg.asset_id
           LEFT JOIN users g ON g.id = asg.assigned_by
          WHERE asg.employee_user_id = ? AND asg.returned_date IS NULL
          ORDER BY asg.assigned_date DESC`,
        [req.user.id]
      );
      if (rows.length === 0) return res.json(rows);
      const ids = rows.map((r: any) => r.assignment_id);
      const claims = await queryDB(
        `SELECT * FROM asset_assignment_claims WHERE assignment_id IN (${ids.map(() => "?").join(",")}) AND status = 'pending'`,
        ids
      );
      const pendingByAssignment = new Map<number, any>(claims.map((c: any) => [Number(c.assignment_id), c]));
      res.json(rows.map((r: any) => ({ ...r, pending_claim: pendingByAssignment.get(Number(r.assignment_id)) || null })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/assets/assignments/:id/acknowledge — the "Accept & Acknowledge"
  // digital handover button: the Employee confirms they've received the
  // asset 100% as requisitioned. Only the assignment's own Employee may
  // acknowledge it. This is what closes out the REQUISITION as successful
  // (status -> 'fulfilled') — the asset's own later physical return (if any,
  // e.g. on resignation or no longer needing it) is a separate, unrelated
  // asset_assignments lifecycle event (see PUT .../return below) and no
  // longer what used to flip this status.
  app.post("/api/assets/assignments/:id/acknowledge", authenticateToken, async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM asset_assignments WHERE id = ?", [req.params.id]);
      const assignment = rows[0];
      if (!assignment) return res.status(404).json({ error: "Assignment not found." });
      if (assignment.employee_user_id !== req.user.id) {
        return res.status(403).json({ error: "Not authorized." });
      }
      if (assignment.acknowledged_at) {
        return res.status(400).json({ error: "Already acknowledged." });
      }
      const pendingClaims = await queryDB("SELECT id FROM asset_assignment_claims WHERE assignment_id = ? AND status = 'pending'", [
        assignment.id
      ]);
      if (pendingClaims.length > 0) {
        return res.status(400).json({ error: "You've already reported an issue on this item — wait for IT/Admin to resolve it first." });
      }
      await queryDB("UPDATE asset_assignments SET acknowledged_at = NOW() WHERE id = ?", [assignment.id]);
      // A requisition handed over as several lines is only complete once
      // every one of them has been acknowledged.
      const siblings = assignment.requisition_id
        ? await queryDB("SELECT * FROM asset_assignments WHERE requisition_id = ?", [assignment.requisition_id])
        : [];
      const allAcknowledged = siblings.every((a: any) => Number(a.id) === Number(assignment.id) || !!a.acknowledged_at || !!a.returned_date);
      if (assignment.requisition_id) {
        const ackAsset = (await queryDB("SELECT * FROM assets WHERE id = ?", [assignment.asset_id]))[0];
        await logEvent(
          Number(assignment.requisition_id),
          req.user,
          "acknowledged",
          `${req.user.name || "The employee"} confirmed receipt of ${ackAsset ? `${ackAsset.name} (${ackAsset.asset_tag})` : "an item"}.`
        );
      }
      if (assignment.requisition_id && allAcknowledged) {
        await queryDB("UPDATE asset_requisitions SET status = 'fulfilled' WHERE id = ? AND status = 'dispatched'", [assignment.requisition_id]);
        await notifyHrLayer(
          Number(assignment.requisition_id),
          "Asset Requisition Completed",
          `${req.user.name || "The employee"} confirmed receipt — requisition #${assignment.requisition_id} is now successfully fulfilled.`,
          [req.user.id]
        );
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/assets/assignments/:id/report-issue — flowchart's "রিকুইজিশন
  // অনুযায়ী মালামাল কি ঠিক আছে? -> না (গরমিল/ড্যামেজ) -> অ্যাডজাস্টমেন্ট/ক্লেইম
  // রিকোয়েস্ট" branch: instead of Accept & Acknowledge, the Employee reports
  // the handed-over item is wrong/damaged/missing. Blocks Acknowledge until
  // IT/Admin resolves it (PUT .../resolve below).
  app.post("/api/assets/assignments/:id/report-issue", authenticateToken, async (req: any, res) => {
    try {
      const { issue_type, description } = req.body || {};
      const issueType = ["mismatch", "damaged", "missing", "other"].includes(issue_type) ? issue_type : "other";
      const desc = String(description || "").trim();
      if (!desc) return res.status(400).json({ error: "Describe the issue." });

      const rows = await queryDB("SELECT * FROM asset_assignments WHERE id = ?", [req.params.id]);
      const assignment = rows[0];
      if (!assignment) return res.status(404).json({ error: "Assignment not found." });
      if (assignment.employee_user_id !== req.user.id) {
        return res.status(403).json({ error: "Not authorized." });
      }
      if (assignment.acknowledged_at) {
        return res.status(400).json({ error: "This item was already acknowledged — use Request Return / Replace instead." });
      }
      const existing = await queryDB("SELECT id FROM asset_assignment_claims WHERE assignment_id = ? AND status = 'pending'", [
        assignment.id
      ]);
      if (existing.length > 0) return res.status(400).json({ error: "An issue is already reported on this item and awaiting resolution." });

      const result = await queryDB(
        `INSERT INTO asset_assignment_claims (assignment_id, employee_user_id, issue_type, description)
         VALUES (?, ?, ?, ?)`,
        [assignment.id, req.user.id, issueType, desc]
      );

      const assetRows = await queryDB("SELECT * FROM assets WHERE id = ?", [assignment.asset_id]);
      const asset = assetRows[0];
      await createAlert(queryDB, {
        userId: assignment.assigned_by,
        type: "asset_requisition" as AlertType,
        title: "Asset Issue Reported",
        message: `${req.user.name || "An employee"} reported a problem with ${asset ? asset.name : "an asset"}${
          asset ? ` (${asset.asset_tag})` : ""
        }: ${desc}`,
        relatedType: "asset_assignment_claim",
        relatedId: result.insertId
      });
      if (assignment.requisition_id) {
        await logEvent(
          Number(assignment.requisition_id),
          req.user,
          "issue_reported",
          `${req.user.name || "The employee"} reported an issue with ${asset ? `${asset.name} (${asset.asset_tag})` : "an item"}: ${desc}`,
          { details: { issue_type: issueType } }
        );
        await notifyHrLayer(
          Number(assignment.requisition_id),
          "Asset Issue Reported",
          `${req.user.name || "An employee"} reported a problem on requisition #${assignment.requisition_id}: ${desc}`,
          [req.user.id, assignment.assigned_by]
        );
      }

      res.json({ success: true, id: result.insertId });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---------- Handover / return: who, through whom ----------
  // A person on the handover or return form: the employee themself, another
  // Employee (picked), or an outsider typed in by name and mobile.
  async function readPerson(raw: any, label: string): Promise<{ kind: "self" | "employee" | "other"; employeeId: number | null; name: string | null; mobile: string | null }> {
    const kind = raw?.kind === "employee" ? "employee" : raw?.kind === "other" ? "other" : "self";
    if (kind === "self") return { kind, employeeId: null, name: null, mobile: null };
    if (kind === "employee") {
      const id = Number(raw?.employee_id);
      const e: any[] = id ? (await queryDB("SELECT id, name, phone FROM all_employees WHERE id = ?", [id])) || [] : [];
      if (!e.length) throw Object.assign(new Error(`${label}: pick the employee.`), { statusCode: 400 });
      return { kind, employeeId: Number(e[0].id), name: String(e[0].name || "").slice(0, 150), mobile: String(e[0].phone || "").slice(0, 30) || null };
    }
    const name = String(raw?.name ?? "").trim().slice(0, 150);
    const mobile = String(raw?.mobile ?? "").trim().slice(0, 30);
    if (!name) throw Object.assign(new Error(`${label}: type the person's name.`), { statusCode: 400 });
    if (!mobile) throw Object.assign(new Error(`${label}: type the person's mobile number.`), { statusCode: 400 });
    return { kind, employeeId: null, name, mobile };
  }
  const empties = registerAssetEmptiesRoutes(app, { authenticateToken, queryDB, createAlert, readPerson, logEvent });
  const readWhen = (v: any) => {
    const t = String(v ?? "").trim();
    if (!t) return new Date();
    const d = new Date(t);
    if (Number.isNaN(d.getTime())) throw Object.assign(new Error("The handover time is not a valid date."), { statusCode: 400 });
    if (d.getTime() > Date.now() + 5 * 60e3) throw Object.assign(new Error("The handover time can't be in the future."), { statusCode: 400 });
    return d;
  };
  // May this account take back this assignment's item: whoever handed it
  // over (the store keeper), or Asset Management. A store keeper whose
  // account is blocked can't — Asset Management takes over.
  async function mayReceive(user: any, a: any): Promise<boolean> {
    if (await canManage(user.id, user.role)) return true;
    if (!a.assigned_by || Number(a.assigned_by) !== Number(user.id)) return false;
    const u: any[] = (await queryDB("SELECT is_blocked FROM users WHERE id = ?", [user.id])) || [];
    return !!u.length && !Number(u[0].is_blocked);
  }
  const recordReturn = (a: any, actor: any, condition: ReturnCondition, receivedFrom: string | null, note: string | null) =>
    recordAssetReturn(queryDB, createAlert, a, actor, condition, receivedFrom, note);
  // The hand-to-hand story of one asset, newest first, built from its
  // assignments (handed over -> acknowledged -> return sent -> received).
  async function assetHistory(assetId: number, onlyUserId?: number) {
    const rows: any[] =
      (await queryDB(
        `SELECT asg.*, e.name AS employee_name, g.name AS giver_name, r.name AS receiver_name
           FROM asset_assignments asg
           LEFT JOIN users e ON e.id = asg.employee_user_id
           LEFT JOIN users g ON g.id = asg.assigned_by
           LEFT JOIN users r ON r.id = asg.received_by
          WHERE asg.asset_id = ?${onlyUserId ? " AND asg.employee_user_id = ?" : ""}`,
        onlyUserId ? [assetId, onlyUserId] : [assetId]
      )) || [];
    const ev: { at: string; kind: string; title: string; detail: string }[] = [];
    const iso = (v: any) => (v ? new Date(v).toISOString() : "");
    for (const a of rows) {
      const owner = a.employee_name || "the employee";
      const to = a.handed_to_kind === "employee" || a.handed_to_kind === "other" ? `to ${a.handed_to_name}${a.handed_to_mobile ? ` (${a.handed_to_mobile})` : ""} on behalf of ${owner}` : `to ${owner}`;
      ev.push({
        at: iso(a.handed_over_at || a.assigned_date),
        kind: "handed_over",
        title: `Handed over by ${a.giver_name || "the store"}`,
        detail: [to, a.condition_on_assign ? `condition ${a.condition_on_assign}` : "", a.handover_note ? `"${a.handover_note}"` : ""].filter(Boolean).join(" · ")
      });
      if (a.acknowledged_at) ev.push({ at: iso(a.acknowledged_at), kind: "acknowledged", title: `Acknowledged by ${owner}`, detail: "" });
      if (a.return_requested_at) {
        const via = a.return_via_kind === "employee" || a.return_via_kind === "other" ? `through ${a.return_via_name}${a.return_via_mobile ? ` (${a.return_via_mobile})` : ""}` : a.return_via_kind === "self" ? "bringing it themself" : "";
        ev.push({
          at: iso(a.return_requested_at),
          kind: "return_sent",
          title: `Return sent by ${owner}`,
          detail: [via, a.return_reason ? `reason: ${String(a.return_reason).replace(/_/g, " ")}` : "", a.return_condition_said ? `said: ${a.return_condition_said}` : "", a.return_note ? `"${a.return_note}"` : ""].filter(Boolean).join(" · ")
        });
      }
      if (a.returned_date) {
        ev.push({
          at: iso(a.received_at || a.returned_date),
          kind: "received",
          title: `Received back${a.receiver_name ? ` by ${a.receiver_name}` : ""}`,
          detail: [a.received_from_name ? `from ${a.received_from_name}` : "", a.condition_on_return ? `condition checked: ${a.condition_on_return}` : "", a.receive_note ? `"${a.receive_note}"` : ""].filter(Boolean).join(" · ")
        });
      }
    }
    return ev.sort((x, y) => (x.at < y.at ? 1 : -1));
  }

  // People for the handover / return pickers: active Employees (Name · ID ·
  // Designation · Department), the same details the Employee Directory
  // already shows every signed-in account.
  app.get("/api/assets/people", authenticateToken, async (_req: any, res) => {
    try {
      const rows: any[] =
        (await queryDB("SELECT id, name, employee_id, designation, department FROM all_employees WHERE is_active = 1 ORDER BY name ASC")) || [];
      res.json(rows.map((e) => ({ id: Number(e.id), name: e.name, employee_code: e.employee_id || "", designation: e.designation || "", department: e.department || "" })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Items on their way back to this account: the ones it handed over, and —
  // for Asset Management — every pending return.
  app.get("/api/assets/returns-to-receive", authenticateToken, async (req: any, res) => {
    try {
      const all = await canManage(req.user.id, req.user.role);
      const rows: any[] =
        (await queryDB(
          `SELECT asg.id AS assignment_id, asg.asset_id, asg.assigned_by, asg.return_requested_at, asg.return_reason, asg.return_condition_said,
                  asg.return_via_kind, asg.return_via_name, asg.return_via_mobile, asg.return_note, asg.quantity, asg.unit,
                  a.asset_tag, a.name AS asset_name, u.name AS employee_name, g.name AS given_by_name
             FROM asset_assignments asg
             JOIN assets a ON a.id = asg.asset_id
             LEFT JOIN users u ON u.id = asg.employee_user_id
             LEFT JOIN users g ON g.id = asg.assigned_by
            WHERE asg.return_requested_at IS NOT NULL AND asg.returned_date IS NULL${all ? "" : " AND asg.assigned_by = ?"}
            ORDER BY asg.return_requested_at ASC`,
          all ? [] : [req.user.id]
        )) || [];
      res.json({ rows, all });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The store keeper (or Asset Management) takes the item back.
  app.post("/api/assets/assignments/:id/receive", authenticateToken, async (req: any, res) => {
    try {
      const a = (await queryDB("SELECT * FROM asset_assignments WHERE id = ?", [req.params.id]))[0];
      if (!a) return res.status(404).json({ error: "Assignment not found." });
      if (!(await mayReceive(req.user, a))) return res.status(403).json({ error: "Only the person who handed it over, or Asset Management, can take it back." });
      if (a.returned_date) return res.status(400).json({ error: "Already received back." });
      const condition = req.body?.condition;
      if (!["good", "damaged", "lost"].includes(condition)) return res.status(400).json({ error: "Pick the condition: good, damaged or lost." });
      const from = String(req.body?.received_from ?? "").trim().slice(0, 150) || a.return_via_name || null;
      const note = String(req.body?.note ?? "").trim().slice(0, 500) || null;
      if (!(await recordReturn(a, req.user, condition, from, note))) return res.status(400).json({ error: "Already received back." });
      res.json({ success: true });
    } catch (err: any) {
      res.status(err?.statusCode || 500).json({ error: err.message });
    }
  });

  // History of one asset: Asset Management sees all of it; the employee who
  // holds / held it sees their own part; the store keeper who gave it too.
  app.get("/api/assets/:id/timeline", authenticateToken, async (req: any, res) => {
    try {
      const assetId = Number(req.params.id);
      const asset = (await queryDB("SELECT id, asset_tag, name, status FROM assets WHERE id = ?", [assetId]))[0];
      if (!asset) return res.status(404).json({ error: "Asset not found." });
      if (await canManage(req.user.id, req.user.role)) return res.json({ asset, events: await assetHistory(assetId) });
      const mine: any[] = (await queryDB("SELECT id FROM asset_assignments WHERE asset_id = ? AND (employee_user_id = ? OR assigned_by = ?)", [assetId, req.user.id, req.user.id])) || [];
      if (!mine.length) return res.status(403).json({ error: "Not authorized." });
      const gave: any[] = (await queryDB("SELECT id FROM asset_assignments WHERE asset_id = ? AND assigned_by = ?", [assetId, req.user.id])) || [];
      res.json({ asset, events: await assetHistory(assetId, gave.length ? undefined : Number(req.user.id)) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/assets/assignments/:id/request-return — Asset Return &
  // Clearance: the Employee flags they want to return an asset (e.g. on
  // resignation, or simply no longer needing it). This only records intent —
  // IT/Admin still has to action the actual return (PUT .../return below),
  // which is what frees the asset back into inventory.
  app.post("/api/assets/assignments/:id/request-return", authenticateToken, async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM asset_assignments WHERE id = ?", [req.params.id]);
      const assignment = rows[0];
      if (!assignment) return res.status(404).json({ error: "Assignment not found." });
      if (assignment.employee_user_id !== req.user.id) {
        return res.status(403).json({ error: "Not authorized." });
      }
      if (assignment.returned_date) return res.status(400).json({ error: "This asset was already returned." });
      if (assignment.return_requested_at) return res.status(400).json({ error: "A return is already on its way to the store." });
      const reasons = ["not_needed", "replace_faulty", "leaving", "other"];
      const reason = reasons.includes(req.body?.reason) ? req.body.reason : "other";
      const said = ["good", "damaged", "lost"].includes(req.body?.condition) ? req.body.condition : null;
      let via;
      try {
        via = await readPerson(req.body?.via, "How it reaches the store");
      } catch (e: any) {
        return res.status(400).json({ error: e.message });
      }
      const note = String(req.body?.note ?? "").trim().slice(0, 500) || null;
      await queryDB(
        `UPDATE asset_assignments SET return_requested_at = NOW(), return_reason = ?, return_condition_said = ?, return_via_kind = ?,
                return_via_employee_id = ?, return_via_name = ?, return_via_mobile = ?, return_note = ? WHERE id = ?`,
        [reason, said, via.kind, via.employeeId, via.name, via.mobile, note, assignment.id]
      );
      // The store keeper who handed it over hears it first-hand.
      if (assignment.assigned_by && Number(assignment.assigned_by) !== Number(req.user.id)) {
        const it = (await queryDB("SELECT name, asset_tag FROM assets WHERE id = ?", [assignment.asset_id]))[0];
        await createAlert(queryDB, {
          userId: Number(assignment.assigned_by),
          type: "asset_requisition" as AlertType,
          title: "Asset coming back to you",
          message: `${req.user.name || "An employee"} is returning ${it ? `${it.name} (${it.asset_tag})` : "an item"} you handed over${via.kind === "self" ? "" : ` — through ${via.name}${via.mobile ? ` (${via.mobile})` : ""}`}${said ? `, condition: ${said}` : ""}. Receive it in My Asset -> Returns to receive.`,
          relatedType: "asset_return_incoming",
          relatedId: Number(assignment.id)
        }).catch(() => {});
      }
      // Whoever runs Asset Management takes it back — tell them.
      try {
        const asset = (await queryDB("SELECT name, asset_tag FROM assets WHERE id = ?", [assignment.asset_id]))[0];
        const keepers: any[] =
          (await queryDB(
            `SELECT DISTINCT u.id FROM users u
              WHERE COALESCE(u.is_blocked, 0) = 0 AND (u.role = 'superadmin'
                 OR EXISTS (SELECT 1 FROM admin_module_permissions m WHERE m.user_id = u.id AND m.module_key = 'asset_management'))`
          )) || [];
        for (const k of keepers) {
          if (Number(k.id) === Number(req.user.id) || Number(k.id) === Number(assignment.assigned_by)) continue;
          await createAlert(queryDB, {
            userId: Number(k.id),
            type: "asset_requisition" as AlertType,
            title: "Asset return requested",
            message: `${req.user.name || "An employee"} wants to return ${asset ? `${asset.name} (${asset.asset_tag})` : "an asset"}. Receive it in My Asset -> Returns to receive.`,
            relatedType: "asset_return_incoming",
            relatedId: Number(assignment.id)
          }).catch(() => {});
        }
      } catch {
        // Not telling HR never blocks the request itself.
      }
      if (assignment.requisition_id) {
        const retAsset = (await queryDB("SELECT * FROM assets WHERE id = ?", [assignment.asset_id]))[0];
        await logEvent(
          Number(assignment.requisition_id),
          req.user,
          "return_requested",
          `${req.user.name || "The employee"} asked to return ${retAsset ? `${retAsset.name} (${retAsset.asset_tag})` : "an item"}.`
        );
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/assets/requisitions — New Requisition tab: submit a request
  // for a new/replacement asset. Attachment is optional, same base64 ->
  // LONGBLOB pattern already used for Bill Claim attachments and
  // the Profile photo upload (profileRoutes.ts) — no multipart/multer
  // anywhere else in this app, so this doesn't introduce a second upload
  // mechanism. Routing (who has to approve it) is entirely the Dynamic
  // Approval Engine's job from here — see createTemplateApprovalRequest.
  app.post("/api/assets/requisitions", authenticateToken, async (req: any, res) => {
    try {
      const { items, urgency, target_date, attachment_base64, attachment_filename, attachment_mimetype } = req.body || {};

      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: "Add at least one item to the requisition." });
      }
      // Trim/validate every row up front — one bad row fails the whole
      // request rather than silently dropping it (same "fail loud" pattern
      // every other form-submit route in this app already follows).
      const cleanItems = items.map((raw: any, idx: number) => {
        const item_name = String(raw?.item_name || "").trim();
        const purpose = String(raw?.purpose || "").trim();
        const unit = String(raw?.unit || "").trim();
        const quantity = Number(raw?.quantity);
        if (!item_name) throw new Error(`Item #${idx + 1}: item name is required.`);
        if (!purpose) throw new Error(`Item #${idx + 1}: purpose is required.`);
        if (!unit) throw new Error(`Item #${idx + 1}: unit is required.`);
        if (!Number.isFinite(quantity) || quantity <= 0) throw new Error(`Item #${idx + 1}: quantity must be greater than 0.`);
        return { item_name, purpose, unit, quantity };
      });

      const promised = await empties.readPromised(Number(req.user.id), cleanItems, items);

      const urgencyLevel = ["low", "medium", "high"].includes(urgency) ? urgency : "medium";
      const { category, reason } = summarizeItems(cleanItems);

      let attachmentBuffer: Buffer | null = null;
      let mimetype: string | null = null;
      let filename: string | null = null;
      if (attachment_base64) {
        mimetype = String(attachment_mimetype || "application/octet-stream");
        filename = String(attachment_filename || "attachment").slice(0, 255);
        attachmentBuffer = Buffer.from(String(attachment_base64), "base64");
        if (attachmentBuffer.length > MAX_ATTACHMENT_BYTES) {
          return res.status(400).json({ error: "Attachment must be less than 5MB." });
        }
      }

      const result = await queryDB(
        `INSERT INTO asset_requisitions
           (employee_user_id, asset_category, reason, urgency, target_date,
            attachment_filename, attachment_mimetype, attachment_data, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
        [req.user.id, category, reason, urgencyLevel, target_date || null, filename, mimetype, attachmentBuffer]
      );

      for (const [i, it] of cleanItems.entries()) {
        const ins: any = await queryDB(
          `INSERT INTO asset_requisition_items (requisition_id, item_name, purpose, unit, quantity)
           VALUES (?, ?, ?, ?, ?)`,
          [result.insertId, it.item_name, it.purpose, it.unit, it.quantity]
        );
        const p = promised[i];
        if (p) await empties.savePromised(Number(ins.insertId), p);
      }

      await logEvent(
        Number(result.insertId),
        req.user,
        "submitted",
        `${req.user.name || "The employee"} submitted the requisition: ${cleanItems.map((it: any) => `${it.item_name} × ${it.quantity} ${it.unit}`).join(", ")}.`,
        { details: { items: cleanItems } }
      );

      // Dynamic Approval Engine — routed through this Employee's assigned
      // Template for request_type 'asset' (Layer 1 defaults to their own
      // Supervisor per the flowchart's "Supervisor Approval" step unless a
      // Template overrides it; Layer 2+ is HR/IT's hand-picked approvers).
      // Falls back to a straight auto-approve if neither a Supervisor nor a
      // Template resolve at all.
      const { autoApproved } = await createTemplateApprovalRequest("asset", "asset_requisition", result.insertId, req.user.id);
      // Already told about this requisition below — left out of the HR CC.
      const alreadyAlerted: number[] = [req.user.id];
      if (autoApproved) {
        try {
          await finalizeAssetRequisitionApproval(result.insertId, req.user.id, null);
        } catch (finalizeErr: any) {
          console.warn("⚠️ Could not auto-process Asset Requisition #" + result.insertId + ": " + finalizeErr.message);
        }
      } else {
        // Notify whoever the request is actually sitting with first — same
        // idea as Bill Claim's own submit route.
        try {
          const requestRows = await queryDB("SELECT * FROM approval_requests WHERE source_type = ?", ["asset_requisition"]);
          const createdRequest = requestRows.find((r: any) => Number(r.source_id) === Number(result.insertId));
          if (createdRequest) {
            const approvers = await getCurrentStepApprovers(createdRequest);
            const fulfillOnly = await isAssetFulfillerStep(createdRequest);
            for (const approver of approvers) {
              alreadyAlerted.push(Number(approver.user_id));
              await createAlert(queryDB, {
                userId: approver.user_id,
                type: "asset_approval" as AlertType,
                title: fulfillOnly ? "New Asset Requisition Awaiting Fulfillment" : "New Asset Requisition Awaiting Your Approval",
                message: fulfillOnly
                  ? `${req.user.name || "An employee"} requested ${category}. Fulfill and hand it over from Pending Approvals.`
                  : `${req.user.name || "An employee"} requested ${category}. Please review.`,
                relatedType: "asset_requisition",
                relatedId: result.insertId
              });
            }
          }
        } catch (alertErr: any) {
          console.warn("⚠️ Could not notify the current-step approver for Asset Requisition #" + result.insertId + ": " + alertErr.message);
        }
      }

      // HR/Admin layer stays CC'd from the very start, even on a step they
      // aren't currently waiting on (e.g. still sitting with the requester's
      // Supervisor) — see notifyHrLayer's own comment.
      await notifyHrLayer(
        Number(result.insertId),
        "New Asset Requisition Submitted",
        `${req.user.name || "An employee"} submitted a request for ${category}.`,
        alreadyAlerted
      );

      await empties.tellCarriers(req.user, Number(result.insertId), cleanItems, promised);

      res.json({ success: true, id: result.insertId });
    } catch (err: any) {
      res.status(err.message?.startsWith("Item #") ? 400 : 500).json({ error: err.message });
    }
  });

  // GET /api/assets/requisitions/my — Requisition Status tab: my own
  // requests and where each one stands on the approval timeline.
  app.get("/api/assets/requisitions/my", authenticateToken, async (req: any, res) => {
    try {
      const rows = await queryDB(
        `${requisitionSelectBase} WHERE r.employee_user_id = ? ORDER BY r.created_at DESC`,
        [req.user.id]
      );
      res.json(await attachItems(await attachPendingApprover(rows)));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/assets/requisitions/awaiting-my-fulfillment — the OTHER half
  // of "who does the Fulfill/Hand Over step": an account named as a
  // Template approver (Admin Panel -> Approvals -> Templates) may hold NO
  // 'asset_management' Module Access at all, so it has no Admin Panel page
  // to go finish the job on once it approves. This is that page's
  // self-service equivalent — no module gate, just "did I approve this"
  // (wasFinalApprover) — so the exact same account that cleared the
  // Approval Workflow can see and act on its own approved-but-undispatched
  // requisitions without a Superadmin having to grant it Admin Panel access
  // on top of already being trusted as an approver.
  app.get("/api/assets/requisitions/awaiting-my-fulfillment", authenticateToken, async (req: any, res) => {
    try {
      const rows = await queryDB(`${requisitionSelectBase} WHERE r.status = ? ORDER BY r.created_at DESC`, ["approved"]);
      const mine: any[] = [];
      for (const r of rows) {
        if (await wasFinalApprover(Number((r as any).id), req.user.id)) mine.push(r);
      }
      res.json(await attachItems(mine));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/assets/available — no module gate, just enough (id/name/
  // asset_tag/category) for the asset picker on POST .../fulfill below, so
  // an approver acting via the self-service route above can still pick an
  // item without 'asset_management' Module Access. GET /api/assets (the
  // full inventory record, Admin Panel's own list) stays module-gated.
  app.get("/api/assets/available", authenticateToken, async (_req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM assets WHERE status = ?", ["available"]);
      res.json(rows.map((a: any) => ({ id: Number(a.id), asset_tag: a.asset_tag, name: a.name, category: a.category })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---------------------------------------------------------------------
  // IT/Admin (Admin Panel -> Asset Management) — gated behind the
  // 'asset_management' AdminModuleKey, same convention as every other
  // Admin Panel module (a Superadmin always passes requireModule).
  // Approve/Reject itself now happens through the generic Approval Workflow
  // queue (Admin Panel -> Approvals / "My Approvals") — see the design note
  // above registerAssetManagementRoutes. What's left here is inventory
  // management plus fulfilling an already-approved requisition.
  // ---------------------------------------------------------------------

  async function inventoryShown(): Promise<boolean> {
    try {
      const rows: any[] = await queryDB("SELECT * FROM asset_settings WHERE id = 1");
      return rows.length > 0 && Number(rows[0].show_inventory) === 1;
    } catch {
      return false;
    }
  }

  // GET/PUT /api/assets/inventory-setting — the Inventory tab switch above
  // (asset_settings). Anyone with Asset Management reads it; only a
  // Superadmin changes it. Registered before PUT /api/assets/:id.
  app.get("/api/assets/inventory-setting", authenticateToken, requireAdmin, requireModule("asset_management"), async (req: any, res) => {
    try {
      res.json({ show_inventory: await inventoryShown(), can_change: req.user.role === "superadmin" });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put("/api/assets/inventory-setting", authenticateToken, async (req: any, res) => {
    try {
      if (req.user.role !== "superadmin") return res.status(403).json({ error: "Only a Superadmin can turn the Inventory tab on or off." });
      const show = req.body?.show_inventory ? 1 : 0;
      const rows: any[] = await queryDB("SELECT * FROM asset_settings WHERE id = 1");
      if (rows.length === 0) {
        await queryDB("INSERT INTO asset_settings (id, show_inventory, updated_by) VALUES (1, ?, ?)", [show, req.user.id]);
      } else {
        await queryDB("UPDATE asset_settings SET show_inventory = ?, updated_by = ? WHERE id = 1", [show, req.user.id]);
      }
      res.json({ success: true, show_inventory: show === 1 });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/assets — inventory list, optional ?status=&category= filters.
  app.get("/api/assets", authenticateToken, requireAdmin, requireModule("asset_management"), async (req: any, res) => {
    try {
      const clauses: string[] = [];
      const params: any[] = [];
      if (req.query.status) {
        clauses.push("status = ?");
        params.push(req.query.status);
      }
      if (req.query.category) {
        clauses.push("category = ?");
        params.push(req.query.category);
      }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const rows = await queryDB(`SELECT * FROM assets ${where} ORDER BY created_at DESC`, params);
      // ?with_holder=1: who holds each assigned asset now (its open
      // assignment) — the CredenceHR AI Assistant's "who has LAP-0042".
      if (String(req.query.with_holder || "") === "1") {
        const open: any[] = await queryDB(
          `SELECT aa.asset_id, aa.employee_user_id, aa.assigned_date, aa.acknowledged_at, u.name AS holder_name
           FROM asset_assignments aa LEFT JOIN users u ON u.id = aa.employee_user_id
           WHERE aa.returned_date IS NULL ORDER BY aa.id DESC`
        );
        const byAsset = new Map<number, any>();
        for (const a of open) if (!byAsset.has(Number(a.asset_id))) byAsset.set(Number(a.asset_id), a);
        return res.json(
          rows.map((r: any) => {
            const h = byAsset.get(Number(r.id));
            return { ...r, holder_user_id: h?.employee_user_id ?? null, holder_name: h?.holder_name ?? null, assigned_date: h?.assigned_date ?? null, acknowledged: h ? !!h.acknowledged_at : null };
          })
        );
      }
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/assets — add a new asset to inventory.
  app.post("/api/assets", authenticateToken, requireAdmin, requireModule("asset_management"), async (req: any, res) => {
    try {
      if (!(await inventoryShown())) return res.status(403).json({ error: "Inventory is turned off. A Superadmin can turn it on in Asset Management." });
      const { asset_tag, name, category, serial_number, purchase_date, condition_note } = req.body || {};
      const tag = String(asset_tag || "").trim();
      const assetName = String(name || "").trim();
      const cat = String(category || "").trim();
      if (!tag) return res.status(400).json({ error: "Asset Tag is required." });
      if (!assetName) return res.status(400).json({ error: "Asset Name is required." });
      if (!cat) return res.status(400).json({ error: "Category is required." });

      const dup = await queryDB("SELECT id FROM assets WHERE asset_tag = ?", [tag]);
      if (dup.length > 0) return res.status(400).json({ error: "That Asset Tag already exists." });

      const result = await queryDB(
        `INSERT INTO assets (asset_tag, name, category, serial_number, purchase_date, condition_note, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [tag, assetName, cat, serial_number || null, purchase_date || null, condition_note || null, req.user.id]
      );
      res.json({ success: true, id: result.insertId });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // PUT /api/assets/:id — edit an inventory item's details/status.
  app.put("/api/assets/:id", authenticateToken, requireAdmin, requireModule("asset_management"), async (req: any, res) => {
    try {
      if (!(await inventoryShown())) return res.status(403).json({ error: "Inventory is turned off. A Superadmin can turn it on in Asset Management." });
      const { name, category, serial_number, purchase_date, status, condition_note } = req.body || {};
      const rows = await queryDB("SELECT id FROM assets WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Asset not found." });

      const allowedStatus = ["available", "assigned", "maintenance", "disposed"];
      if (status && !allowedStatus.includes(status)) {
        return res.status(400).json({ error: "Invalid status." });
      }

      await queryDB(
        `UPDATE assets
            SET name = COALESCE(?, name), category = COALESCE(?, category),
                serial_number = ?, purchase_date = ?, status = COALESCE(?, status),
                condition_note = ?
          WHERE id = ?`,
        [name || null, category || null, serial_number || null, purchase_date || null, status || null, condition_note || null, req.params.id]
      );
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/assets/:id/history — Asset History: every Employee this exact
  // item has ever been assigned to, most recent first (Admin panel -> click
  // into an asset).
  app.get("/api/assets/:id/history", authenticateToken, requireAdmin, requireModule("asset_management"), async (req: any, res) => {
    try {
      const rows = await queryDB(
        `SELECT asg.*, u.name AS employee_name
           FROM asset_assignments asg
           JOIN users u ON u.id = asg.employee_user_id
          WHERE asg.asset_id = ?
          ORDER BY asg.assigned_date DESC`,
        [req.params.id]
      );
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/assets/requisitions — full requisition list for IT/Admin,
  // optional ?status= filter. Approve/Reject itself is done from the generic
  // Approval Workflow queue (Admin Panel -> Approvals), not from here.
  app.get("/api/assets/requisitions", authenticateToken, requireAdmin, requireModule("asset_management"), async (req: any, res) => {
    try {
      const clauses: string[] = [];
      const params: any[] = [];
      if (req.query.status) {
        clauses.push("r.status = ?");
        params.push(req.query.status);
      }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const rows = await queryDB(`${requisitionSelectBase} ${where} ORDER BY r.created_at DESC`, params);
      res.json(await attachItems(await attachPendingApprover(rows)));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/assets/assignment-claims — IT/Admin's queue for the flowchart's
  // "গরমিল/ড্যামেজ" branch (POST .../report-issue above), optional ?status=
  // filter (defaults to showing everything, newest first).
  app.get("/api/assets/assignment-claims", authenticateToken, requireAdmin, requireModule("asset_management"), async (req: any, res) => {
    try {
      const clauses: string[] = [];
      const params: any[] = [];
      if (req.query.status) {
        clauses.push("ac.status = ?");
        params.push(req.query.status);
      }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const rows = await queryDB(
        `SELECT ac.*, u.name AS employee_name, asg.asset_id, a.name AS asset_name, a.asset_tag AS asset_tag
           FROM asset_assignment_claims ac
           JOIN asset_assignments asg ON asg.id = ac.assignment_id
           JOIN users u ON u.id = ac.employee_user_id
           LEFT JOIN assets a ON a.id = asg.asset_id
          ${where}
          ORDER BY ac.created_at DESC`,
        params
      );
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // PUT /api/assets/assignment-claims/:id/resolve — flowchart's "ইনভেন্টরি
  // কর্তৃক সমস্যার সমাধান": IT/Admin closes out a reported issue, optionally
  // swapping in a different in-stock item (replacement_asset_id) when the
  // original one was actually wrong/damaged — the Employee still has to
  // Acknowledge afterwards either way (flowchart routes back to "ইউজার কর্তৃক
  // সিস্টেমে প্রাপ্তি স্বীকার", not straight to closed).
  app.put(
    "/api/assets/assignment-claims/:id/resolve",
    authenticateToken,
    async (req: any, res) => {
      try {
        const { resolution_note, replacement_asset_id } = req.body || {};
        const note = String(resolution_note || "").trim();
        if (!note) return res.status(400).json({ error: "Add a note on how this was resolved." });

        const claimRows = await queryDB("SELECT * FROM asset_assignment_claims WHERE id = ?", [req.params.id]);
        const claim = claimRows[0];
        if (!claim) return res.status(404).json({ error: "Claim not found." });
        if (claim.status !== "pending") return res.status(400).json({ error: "This claim was already resolved." });

        const assignmentRows = await queryDB("SELECT * FROM asset_assignments WHERE id = ?", [claim.assignment_id]);
        const assignment = assignmentRows[0];
        if (!assignment) return res.status(404).json({ error: "Assignment not found." });

        // Asset Management module holders, or — only when
        // FULFILLER_CAN_RESOLVE_CLAIMS is on — whoever handed this item over.
        const manage = await canManage(req.user.id, req.user.role);
        const isHandoverPerson = FULFILLER_CAN_RESOLVE_CLAIMS && Number(assignment.assigned_by) === Number(req.user.id);
        if (!manage && !isHandoverPerson) {
          return res.status(403).json({ error: "You need Asset Management access to resolve this issue." });
        }
        if (replacement_asset_id && !manage) {
          return res.status(403).json({ error: "Only Asset Management can swap in a replacement item from inventory." });
        }

        if (replacement_asset_id) {
          const newAssetRows = await queryDB("SELECT * FROM assets WHERE id = ?", [replacement_asset_id]);
          const newAsset = newAssetRows[0];
          if (!newAsset) return res.status(404).json({ error: "Replacement asset not found." });
          if (newAsset.status !== "available") return res.status(400).json({ error: "That replacement asset is not currently available." });

          // The original item goes to Maintenance rather than back to
          // Available — it was reported wrong/damaged/missing, so it isn't
          // safe to hand to the next requester untouched.
          await queryDB("UPDATE assets SET status = 'maintenance' WHERE id = ?", [assignment.asset_id]);
          await queryDB("UPDATE assets SET status = 'assigned' WHERE id = ?", [newAsset.id]);
          await queryDB("UPDATE asset_assignments SET asset_id = ? WHERE id = ?", [newAsset.id, assignment.id]);
          if (assignment.requisition_id) {
            await queryDB("UPDATE asset_requisitions SET assigned_asset_id = ? WHERE id = ?", [newAsset.id, assignment.requisition_id]);
          }
        }

        await queryDB(
          `UPDATE asset_assignment_claims
              SET status = 'resolved', resolution_note = ?, resolved_by = ?, resolved_at = NOW()
            WHERE id = ?`,
          [note, req.user.id, claim.id]
        );

        await createAlert(queryDB, {
          userId: claim.employee_user_id,
          type: "asset_requisition" as AlertType,
          title: "Asset Issue Resolved",
          message: `Your reported issue was resolved: ${note}${replacement_asset_id ? " A replacement item was assigned." : ""} Please Accept & Acknowledge in My Assets.`,
          relatedType: "asset_assignment_claim",
          relatedId: claim.id
        });
        if (assignment.requisition_id) {
          await logEvent(
            Number(assignment.requisition_id),
            req.user,
            "issue_resolved",
            `${req.user.name || "Inventory"} resolved the reported issue: ${note}${replacement_asset_id ? " (a replacement item was assigned)" : ""}`,
            { notify: false }
          );
          await notifyHrLayer(
            Number(assignment.requisition_id),
            "Asset Issue Resolved",
            `The reported issue on requisition #${assignment.requisition_id} was resolved: ${note}`,
            [req.user.id]
          );
        }

        res.json({ success: true });
      } catch (err: any) {
        res.status(500).json({ error: err.message });
      }
    }
  );

  // Validates the fulfill form: one line per item actually handed over,
  // typed by the fulfiller (prefilled from the requisition's own items —
  // there's no picking from inventory). Throws a message safe to show.
  function cleanHandoverItems(raw: any): {
    item_name: string;
    quantity: number;
    unit: string;
    serial_number: string | null;
    asset_tag: string | null;
    note: string | null;
    category: string | null;
  }[] {
    if (!Array.isArray(raw) || raw.length === 0) throw new Error("Add at least one item to hand over.");
    const tags = new Set<string>();
    return raw.map((it: any, idx: number) => {
      const item_name = String(it?.item_name || "").trim().slice(0, 255);
      const quantity = Number(it?.quantity);
      const unit = String(it?.unit || "").trim().slice(0, 50) || "pcs";
      if (!item_name) throw new Error(`Item #${idx + 1}: item name is required.`);
      if (!Number.isFinite(quantity) || quantity <= 0) throw new Error(`Item #${idx + 1}: quantity must be greater than 0.`);
      const asset_tag = String(it?.asset_tag || "").trim().slice(0, 50) || null;
      if (asset_tag) {
        if (tags.has(asset_tag.toLowerCase())) throw new Error(`Item #${idx + 1}: Asset Tag "${asset_tag}" is used twice.`);
        tags.add(asset_tag.toLowerCase());
      }
      return {
        item_name,
        quantity,
        unit,
        serial_number: String(it?.serial_number || "").trim().slice(0, 150) || null,
        asset_tag,
        note: String(it?.note || "").trim().slice(0, 1000) || null,
        category: String(it?.category || "").trim().slice(0, 100) || null
      };
    });
  }

  // The fulfiller hands over only what was requested: each line points at
  // one requested item (requested_index, or its position when left out),
  // no requested item twice, and never more than its requested quantity.
  // Handing over fewer lines or a smaller quantity is fine.
  async function checkAgainstRequested(requisition: any, raw: any[], items: ReturnType<typeof cleanHandoverItems>): Promise<string | null> {
    const [withItems] = await attachItems([requisition]);
    const requested: any[] = withItems.items || [];
    if (items.length > requested.length) return `Only the ${requested.length} requested item${requested.length === 1 ? "" : "s"} can be handed over — extra items can't be added.`;
    const used = new Set<number>();
    for (let i = 0; i < items.length; i++) {
      const rawIdx = raw[i]?.requested_index;
      const idx = rawIdx === undefined || rawIdx === null || rawIdx === "" ? i : Number(rawIdx);
      if (!Number.isInteger(idx) || idx < 0 || idx >= requested.length) return `Item #${i + 1} isn't one of the requested items.`;
      if (used.has(idx)) return `Item #${i + 1}: "${requested[idx].item_name}" is already on another line.`;
      used.add(idx);
      const max = Number(requested[idx].quantity ?? 1);
      if (Number.isFinite(max) && max > 0 && items[i].quantity > max) {
        return `Item #${i + 1}: at most ${max} ${requested[idx].unit || "pcs"} of "${requested[idx].item_name}" were requested.`;
      }
    }
    return null;
  }

  // Hands the typed items over to the requester: each line becomes an
  // inventory record (assets, tagged with the typed Asset Tag or an
  // auto one like AR-12-1) assigned to the employee, so it shows in their
  // My Asset list where they Accept & Acknowledge or report an issue.
  // Moves the requisition to 'dispatched' and alerts the employee + HR.
  async function handOverItems(
    requisition: any,
    items: ReturnType<typeof cleanHandoverItems>,
    condition: string,
    actor: any,
    handover: { person: Awaited<ReturnType<typeof readPerson>>; at: Date },
    empty: Awaited<ReturnType<typeof empties.readHandover>>
  ) {
    for (const it of items) {
      if (it.asset_tag) {
        const dup = await queryDB("SELECT id FROM assets WHERE asset_tag = ?", [it.asset_tag]);
        if (dup.length > 0) throw new Error(`Asset Tag "${it.asset_tag}" already exists.`);
      }
    }
    let firstAssetId: number | null = null;
    let n = 0;
    for (const it of items) {
      n++;
      let tag = it.asset_tag;
      if (!tag) {
        let suffix = n;
        tag = `AR-${requisition.id}-${suffix}`;
        while ((await queryDB("SELECT id FROM assets WHERE asset_tag = ?", [tag])).length > 0) {
          suffix += items.length;
          tag = `AR-${requisition.id}-${suffix}`;
        }
      }
      const assetResult = await queryDB(
        `INSERT INTO assets (asset_tag, name, category, serial_number, purchase_date, condition_note, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [tag, it.item_name, it.category || it.item_name, it.serial_number, null, it.note, actor.id]
      );
      const assetId = Number(assetResult.insertId);
      if (firstAssetId === null) firstAssetId = assetId;
      await queryDB("UPDATE assets SET status = 'assigned' WHERE id = ?", [assetId]);
      const asg = await queryDB(
        `INSERT INTO asset_assignments (asset_id, employee_user_id, requisition_id, assigned_date, condition_on_assign, assigned_by)
         VALUES (?, ?, ?, CURDATE(), ?, ?)`,
        [assetId, requisition.employee_user_id, requisition.id, condition, actor.id]
      );
      await queryDB(
        "UPDATE asset_assignments SET quantity = ?, unit = ?, handover_note = ?, handed_to_kind = ?, handed_to_employee_id = ?, handed_to_name = ?, handed_to_mobile = ?, handed_over_at = ? WHERE id = ?",
        [it.quantity, it.unit, it.note, handover.person.kind, handover.person.employeeId, handover.person.name, handover.person.mobile, handover.at, asg.insertId]
      );
    }
    await queryDB("UPDATE asset_requisitions SET status = 'dispatched', assigned_asset_id = ? WHERE id = ?", [firstAssetId, requisition.id]);

    const summary = items.map((it) => `${it.item_name} × ${it.quantity} ${it.unit}`).join(", ");
    await createAlert(queryDB, {
      userId: requisition.employee_user_id,
      type: "asset_requisition" as AlertType,
      title: "Asset Handed Over",
      message: `${actor.name || "The fulfiller"} handed over your requisition: ${summary}${handover.person.kind === "self" ? "" : ` — given to ${handover.person.name} on your behalf`}. Please check it in My Asset — Accept & Acknowledge, or report an issue if something is wrong.${empties.stillDue(empty)}`,
      // 'asset_handover' so a click opens My Asset on My Assets (where the
      // Accept button is) rather than the Status tab.
      relatedType: "asset_handover",
      relatedId: requisition.id
    });
    await notifyHrLayer(Number(requisition.id), "Asset Dispatched", `Requisition #${requisition.id} was handed over by ${actor.name || "the fulfiller"}: ${summary}.`, [
      actor.id,
      requisition.employee_user_id
    ]);
    await logEvent(Number(requisition.id), actor, "handed_over", `${actor.name || "The fulfiller"} handed over: ${summary}${handover.person.kind === "self" ? "" : ` (to ${handover.person.name}${handover.person.mobile ? `, ${handover.person.mobile}` : ""}, on the employee's behalf)`}.`, {
      details: { items },
      notify: false
    });
    await empties.saveHandover(requisition, empty, actor);
  }

  // POST /api/assets/requisitions/:id/fulfill — Digital Handover of an
  // already-Approved requisition: the fulfiller types what was handed over
  // (the form is prefilled from the requisition's items). The Employee then
  // confirms receipt via POST .../acknowledge above, or reports an issue.
  //
  // NOT module-gated the way every other Admin Panel route in this file is —
  // a plain 'asset_management' Module Access grant is one way in, but the
  // account that just cleared THIS SPECIFIC requisition's Approval Workflow
  // (wasFinalApprover) is also allowed to finish the job — see GET
  // .../awaiting-my-fulfillment above for where that account finds this
  // action without any Admin Panel access at all.
  app.post("/api/assets/requisitions/:id/fulfill", authenticateToken, async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const manage = await canManage(req.user.id, req.user.role);
      if (!manage && !(await wasFinalApprover(id, req.user.id))) {
        return res.status(403).json({ error: "You need Asset Management access, or to be this request's approver, to fulfill it." });
      }
      const reqRows = await queryDB("SELECT * FROM asset_requisitions WHERE id = ?", [id]);
      const requisition = reqRows[0];
      if (!requisition) return res.status(404).json({ error: "Requisition not found." });
      if (requisition.status !== "approved") {
        return res.status(400).json({ error: "This requisition must be Approved before it can be fulfilled." });
      }
      let items;
      try {
        items = cleanHandoverItems(req.body?.items);
      } catch (e: any) {
        return res.status(400).json({ error: e.message });
      }
      const overRequest = await checkAgainstRequested(requisition, req.body.items, items);
      if (overRequest) return res.status(400).json({ error: overRequest });
      const condition = ["new", "good"].includes(req.body?.condition_on_assign) ? req.body.condition_on_assign : "good";
      let handover;
      let empty;
      try {
        handover = { person: await readPerson(req.body?.handed_to, "Handed over to"), at: readWhen(req.body?.handed_over_at) };
        empty = await empties.readHandover(requisition, (await attachItems([requisition]))[0].items, req.body.items, items, req.body?.empty_by);
      } catch (e: any) {
        return res.status(400).json({ error: e.message });
      }
      try {
        await handOverItems(requisition, items, condition, req.user, handover, empty);
      } catch (e: any) {
        if (String(e.message).startsWith("Asset Tag")) return res.status(400).json({ error: e.message });
        throw e;
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // PUT /api/assets/requisitions/:id/approve-and-fulfill — for an 'asset'
  // Template whose LAST Layer is 'asset_fulfiller' (same idea as Vehicle's
  // PUT .../approve-and-assign): that Layer's approver gets a Fulfill form
  // on Pending Approvals instead of Approve/Reject, and submitting it both
  // closes the approval chain (recorded like a normal 'approved' action in
  // actions_json) and hands the items over. Holding the Layer's approver
  // slot IS the authorization — no module grant needed.
  app.put("/api/assets/requisitions/:id/approve-and-fulfill", authenticateToken, async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const reqRows = await queryDB("SELECT * FROM asset_requisitions WHERE id = ?", [id]);
      const requisition = reqRows[0];
      if (!requisition) return res.status(404).json({ error: "Requisition not found." });
      if (requisition.status !== "pending") {
        return res.status(400).json({ error: "This requisition isn't waiting on fulfillment right now." });
      }
      const requestRows: any = await queryDB("SELECT * FROM approval_requests WHERE source_type = ?", ["asset_requisition"]);
      const request = requestRows.find((r: any) => Number(r.source_id) === id && r.status === "pending");
      if (!request) return res.status(400).json({ error: "No pending approval found for this requisition." });
      if (Number(request.current_step) < Number(request.total_steps) || !(await isAssetFulfillerStep(request))) {
        return res.status(400).json({ error: "This requisition hasn't reached the Asset Fulfiller Layer yet." });
      }
      const currentApprovers = await getCurrentStepApprovers(request);
      const isApprover = currentApprovers.some((a) => Number(a.user_id) === Number(req.user.id));
      if (req.user.role !== "superadmin" && !isApprover) {
        return res.status(403).json({ error: "This requisition isn't waiting on you." });
      }
      let items;
      try {
        items = cleanHandoverItems(req.body?.items);
      } catch (e: any) {
        return res.status(400).json({ error: e.message });
      }
      const overRequest = await checkAgainstRequested(requisition, req.body.items, items);
      if (overRequest) return res.status(400).json({ error: overRequest });
      const condition = ["new", "good"].includes(req.body?.condition_on_assign) ? req.body.condition_on_assign : "good";
      const remarks = typeof req.body?.remarks === "string" ? req.body.remarks.trim().slice(0, 1000) || null : null;
      let handover;
      let empty;
      try {
        handover = { person: await readPerson(req.body?.handed_to, "Handed over to"), at: readWhen(req.body?.handed_over_at) };
        empty = await empties.readHandover(requisition, (await attachItems([requisition]))[0].items, req.body.items, items, req.body?.empty_by);
      } catch (e: any) {
        return res.status(400).json({ error: e.message });
      }

      for (const it of items) {
        if (it.asset_tag && (await queryDB("SELECT id FROM assets WHERE asset_tag = ?", [it.asset_tag])).length > 0) {
          return res.status(400).json({ error: `Asset Tag "${it.asset_tag}" already exists.` });
        }
      }
      const actedStep = Number(request.current_step);
      await logEvent(id, req.user, "approved", `${req.user.name || "The fulfiller"} approved the requisition (Layer ${actedStep} of ${request.total_steps}).`, {
        details: { remarks },
        notify: false
      });
      // Mark approved first (records who decided), then hand over.
      await queryDB(
        "UPDATE asset_requisitions SET status = 'approved', admin_decided_by = ?, admin_decided_at = NOW() WHERE id = ?",
        [req.user.id, id]
      );
      try {
        await handOverItems({ ...requisition, status: "approved" }, items, condition, req.user, handover, empty);
      } catch (e: any) {
        await queryDB("UPDATE asset_requisitions SET status = 'pending', admin_decided_by = ?, admin_decided_at = NULL WHERE id = ?", [null, id]);
        if (String(e.message).startsWith("Asset Tag")) return res.status(400).json({ error: e.message });
        throw e;
      }

      let actions: any[] = [];
      try {
        actions = JSON.parse(request.actions_json || "[]");
      } catch {
        actions = [];
      }
      actions.push({
        step_order: Number(request.current_step),
        approver_id: req.user.id,
        approver_name: req.user.name,
        action: "approved",
        remarks,
        acted_at: new Date().toISOString()
      });
      // Same 4-param shape performApprovalAction uses (memoryDbFallback's
      // approval_requests UPDATE handler only recognizes that exact form).
      await queryDB("UPDATE approval_requests SET status = ?, current_step = ?, actions_json = ? WHERE id = ?", [
        "approved",
        request.current_step,
        JSON.stringify(actions),
        request.id
      ]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Can this account see a requisition's history? The requester, Asset
  // Management, anyone on its approval trail or currently waiting on it, and
  // whoever handed its items over.
  async function canViewRequisition(requisition: any, user: any): Promise<boolean> {
    if (Number(requisition.employee_user_id) === Number(user.id)) return true;
    if (await canManage(user.id, user.role)) return true;
    const requestRows: any = await queryDB("SELECT * FROM approval_requests WHERE source_type = ?", ["asset_requisition"]);
    const request = requestRows.find((r: any) => Number(r.source_id) === Number(requisition.id));
    if (request) {
      let actions: any[] = [];
      try {
        actions = JSON.parse(request.actions_json || "[]");
      } catch {
        actions = [];
      }
      if (actions.some((a) => Number(a.approver_id) === Number(user.id))) return true;
      if (request.status === "pending" && (await getCurrentStepApprovers(request)).some((a) => Number(a.user_id) === Number(user.id))) return true;
    }
    const assignments = await queryDB("SELECT * FROM asset_assignments WHERE requisition_id = ?", [requisition.id]);
    return assignments.some((a: any) => Number(a.assigned_by) === Number(user.id));
  }

  // GET /api/assets/requisitions/:id/history — every operation on this
  // requisition (asset_requisition_events, oldest first) plus every line
  // ever on it, including ones the Supervisor added/changed/removed, so the
  // requester can see what they asked for vs. what the Supervisor changed.
  app.get("/api/assets/requisitions/:id/history", authenticateToken, async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const rows = await queryDB("SELECT * FROM asset_requisitions WHERE id = ?", [id]);
      const requisition = rows[0];
      if (!requisition) return res.status(404).json({ error: "Requisition not found." });
      if (!(await canViewRequisition(requisition, req.user))) return res.status(403).json({ error: "Not authorized." });
      const events = (await queryDB("SELECT * FROM asset_requisition_events WHERE requisition_id = ?", [id]))
        .filter((e: any) => Number(e.requisition_id) === id)
        .sort((a: any, b: any) => String(a.created_at).localeCompare(String(b.created_at)) || Number(a.id) - Number(b.id))
        .map((e: any) => {
          let details = null;
          try {
            details = e.details_json ? JSON.parse(e.details_json) : null;
          } catch {
            details = null;
          }
          return { id: e.id, action: e.action, message: e.message, actor_name: e.actor_name, created_at: e.created_at, details };
        });
      const items = await queryDB(`SELECT * FROM asset_requisition_items WHERE requisition_id IN (?) ORDER BY id ASC`, [id]);
      res.json({
        events,
        items: items.map((it: any) => ({
          id: Number(it.id),
          item_name: it.item_name,
          purpose: it.purpose,
          unit: it.unit,
          quantity: Number(it.quantity),
          source: it.source || "requested",
          original_quantity: it.original_quantity != null ? Number(it.original_quantity) : null,
          removed: !!it.removed_at
        }))
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // PUT /api/assets/requisitions/:id/items — the requester's Supervisor,
  // while the requisition is waiting on them (auto Supervisor Layer 1), may
  // change quantities, delete lines and add lines before approving. Body:
  // { items: [{ id?, item_name, purpose, unit, quantity }] } — the full
  // list as it should be; a missing id is a new line, an existing line not
  // in the list is removed (kept for history). Every change is recorded and
  // the requester is notified.
  app.put("/api/assets/requisitions/:id/items", authenticateToken, async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const rows = await queryDB("SELECT * FROM asset_requisitions WHERE id = ?", [id]);
      const requisition = rows[0];
      if (!requisition) return res.status(404).json({ error: "Requisition not found." });
      if (requisition.status !== "pending") return res.status(400).json({ error: "Only a requisition still waiting on approval can be edited." });
      const requestRows: any = await queryDB("SELECT * FROM approval_requests WHERE source_type = ?", ["asset_requisition"]);
      const request = requestRows.find((r: any) => Number(r.source_id) === id && r.status === "pending");
      if (!request || !request.supervisor_step_user_id || Number(request.current_step) !== 1) {
        return res.status(400).json({ error: "Items can only be edited while the requisition is with the Supervisor." });
      }
      if (req.user.role !== "superadmin" && Number(request.supervisor_step_user_id) !== Number(req.user.id)) {
        return res.status(403).json({ error: "Only this employee's Supervisor can edit the items." });
      }

      const raw = req.body?.items;
      if (!Array.isArray(raw) || raw.length === 0) return res.status(400).json({ error: "Keep at least one item on the requisition." });
      let wanted: { id: number | null; item_name: string; purpose: string; unit: string; quantity: number }[];
      try {
        wanted = raw.map((it: any, idx: number) => {
          const item_name = String(it?.item_name || "").trim().slice(0, 150);
          const purpose = String(it?.purpose || "").trim();
          const unit = String(it?.unit || "").trim().slice(0, 50);
          const quantity = Number(it?.quantity);
          if (!item_name) throw new Error(`Item #${idx + 1}: item name is required.`);
          if (!purpose) throw new Error(`Item #${idx + 1}: purpose is required.`);
          if (!unit) throw new Error(`Item #${idx + 1}: unit is required.`);
          if (!Number.isFinite(quantity) || quantity <= 0) throw new Error(`Item #${idx + 1}: quantity must be greater than 0.`);
          return { id: it?.id ? Number(it.id) : null, item_name, purpose, unit, quantity };
        });
      } catch (e: any) {
        return res.status(400).json({ error: e.message });
      }

      const existing = (await queryDB(`SELECT * FROM asset_requisition_items WHERE requisition_id IN (?) ORDER BY id ASC`, [id])).filter(
        (it: any) => !it.removed_at
      );
      const existingById = new Map<number, any>(existing.map((it: any) => [Number(it.id), it]));
      for (const w of wanted) {
        if (w.id && !existingById.has(w.id)) return res.status(400).json({ error: "One of the items no longer exists — reload and try again." });
      }

      const changes: { action: "added" | "edited" | "removed"; item_name: string; from?: any; to?: any }[] = [];
      const now = new Date();
      const wantedIds = new Set(wanted.filter((w) => w.id).map((w) => w.id));
      for (const it of existing) {
        if (!wantedIds.has(Number(it.id))) {
          await queryDB("UPDATE asset_requisition_items SET removed_at = ?, removed_by = ? WHERE id = ?", [now, req.user.id, it.id]);
          changes.push({ action: "removed", item_name: it.item_name, from: { quantity: Number(it.quantity), unit: it.unit } });
        }
      }
      for (const w of wanted) {
        if (w.id) {
          // Snapshot before the UPDATE so the history keeps the old values.
          const it = { ...existingById.get(w.id) };
          const changed =
            it.item_name !== w.item_name || it.purpose !== w.purpose || it.unit !== w.unit || Number(it.quantity) !== w.quantity;
          if (!changed) continue;
          const originalQty = it.original_quantity != null ? Number(it.original_quantity) : Number(it.quantity);
          await queryDB(
            "UPDATE asset_requisition_items SET item_name = ?, purpose = ?, unit = ?, quantity = ?, original_quantity = ?, edited_by = ? WHERE id = ?",
            [w.item_name, w.purpose, w.unit, w.quantity, originalQty, req.user.id, w.id]
          );
          await empties.lineEdited(Number(requisition.employee_user_id), w.id);
          changes.push({
            action: "edited",
            item_name: w.item_name,
            from: { item_name: it.item_name, quantity: Number(it.quantity), unit: it.unit, purpose: it.purpose },
            to: { item_name: w.item_name, quantity: w.quantity, unit: w.unit, purpose: w.purpose }
          });
        } else {
          const ins = await queryDB(
            `INSERT INTO asset_requisition_items (requisition_id, item_name, purpose, unit, quantity)
             VALUES (?, ?, ?, ?, ?)`,
            [id, w.item_name, w.purpose, w.unit, w.quantity]
          );
          await queryDB("UPDATE asset_requisition_items SET source = ?, edited_by = ? WHERE id = ?", ["supervisor", req.user.id, ins.insertId]);
          await empties.lineEdited(Number(requisition.employee_user_id), Number(ins.insertId));
          changes.push({ action: "added", item_name: w.item_name, to: { quantity: w.quantity, unit: w.unit, purpose: w.purpose } });
        }
      }
      if (changes.length === 0) return res.json({ success: true, changes: [] });

      const { category, reason } = summarizeItems(wanted);
      await queryDB("UPDATE asset_requisitions SET asset_category = ?, reason = ? WHERE id = ?", [category, reason, id]);

      const describe = changes
        .map((c) =>
          c.action === "added"
            ? `added ${c.item_name} × ${c.to.quantity} ${c.to.unit}`
            : c.action === "removed"
              ? `removed ${c.item_name}`
              : c.from.quantity !== c.to.quantity
                ? `changed ${c.item_name} quantity ${c.from.quantity} → ${c.to.quantity} ${c.to.unit}`
                : `edited ${c.item_name}`
        )
        .join("; ");
      await logEvent(id, req.user, "items_edited", `${req.user.name || "Your Supervisor"} ${describe}.`, { details: { changes } });
      res.json({ success: true, changes });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/assets/assignment-claims/mine — open issues on items THIS
  // account handed over, for Self Service -> "Approved by Me". Returns
  // { enabled: false } while FULFILLER_CAN_RESOLVE_CLAIMS is off.
  app.get("/api/assets/assignment-claims/mine", authenticateToken, async (req: any, res) => {
    try {
      if (!FULFILLER_CAN_RESOLVE_CLAIMS) return res.json({ enabled: false, claims: [] });
      const claims = await queryDB("SELECT * FROM asset_assignment_claims WHERE status = ?", ["pending"]);
      const out: any[] = [];
      for (const c of claims) {
        const asg = (await queryDB("SELECT * FROM asset_assignments WHERE id = ?", [c.assignment_id]))[0];
        if (!asg || Number(asg.assigned_by) !== Number(req.user.id)) continue;
        const asset = (await queryDB("SELECT * FROM assets WHERE id = ?", [asg.asset_id]))[0];
        const emp = (await queryDB("SELECT id, name FROM users WHERE id = ?", [c.employee_user_id]))[0];
        out.push({
          id: c.id,
          issue_type: c.issue_type,
          description: c.description,
          created_at: c.created_at,
          requisition_id: asg.requisition_id,
          asset_name: asset?.name || null,
          asset_tag: asset?.asset_tag || null,
          employee_name: emp?.name || null
        });
      }
      res.json({ enabled: true, claims: out });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // PUT /api/assets/assignments/:id/return — Asset Return & Clearance:
  // IT/Admin actions an Employee's returned item (or a forced recall). Frees
  // the asset back to 'available' unless it came back damaged/lost, in which
  // case it's routed to 'maintenance'/'disposed' instead. The originating
  // requisition (if any) was already marked 'fulfilled' the moment the
  // Employee Accept & Acknowledged it (POST .../acknowledge above) — a
  // later physical return is a separate, unrelated asset_assignments event
  // (resignation, no longer needed, etc.) and no longer re-touches
  // asset_requisitions.status; the UPDATE below is a harmless no-op on the
  // normal path (status is already 'fulfilled', not 'dispatched') and only
  // still matters for a pre-existing row acknowledged before this change.
  app.put(
    "/api/assets/assignments/:id/return",
    authenticateToken,
    requireAdmin,
    requireModule("asset_management"),
    async (req: any, res) => {
      try {
        const { condition_on_return } = req.body || {};
        if (!["good", "damaged", "lost"].includes(condition_on_return)) {
          return res.status(400).json({ error: "condition_on_return must be 'good', 'damaged', or 'lost'." });
        }
        const rows = await queryDB("SELECT * FROM asset_assignments WHERE id = ?", [req.params.id]);
        const assignment = rows[0];
        if (!assignment) return res.status(404).json({ error: "Assignment not found." });
        if (assignment.returned_date) return res.status(400).json({ error: "Already returned." });

        const from = String(req.body?.received_from ?? "").trim().slice(0, 150) || assignment.return_via_name || null;
        const note = String(req.body?.note ?? "").trim().slice(0, 500) || null;
        if (!(await recordReturn(assignment, req.user, condition_on_return, from, note))) return res.status(400).json({ error: "Already returned." });

        res.json({ success: true });
      } catch (err: any) {
        res.status(500).json({ error: err.message });
      }
    }
  );
}