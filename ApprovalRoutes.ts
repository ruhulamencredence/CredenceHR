/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Approve Applications / generic Approval workflow — the global ORDERED
// approval chain (Admin Panel -> Approvals config), the Admin-side approvals
// list + act, the recipient-side "My Approvals" list + act, and the Dynamic
// Approval Engine's Templates + Template Assignments (which request types
// route through a Template's per-step approvers instead of the old single
// global chain). Split out of server.ts on purpose — server.ts is already
// ~9,000+ lines in one file, so this moves out as-is (no logic changes) the
// same way Personal Data, Users, Holidays, Bill Claims, and
// Attendance already were. Registered from inside startServer() via
// registerApprovalRoutes(), reusing that same request's
// `app`/`authenticateToken`/`queryDB`/etc. rather than creating a second
// Express app or a second DB connection.
//
// NOT included here: Leave's own POST /api/leave-applications/:id/
// reliever-decision (still in server.ts) — a Leave-specific step that sits
// alongside this generic system rather than inside it, even though the
// Approve Applications screens surface both in one combined list.
//
// getTemplateWithSteps/validateTemplateSteps are only used within this
// module so they're defined locally below. getApprovalChain/
// performApprovalAction/toDateOnlyString are defined elsewhere in server.ts
// and shared with other modules (Attendance, Leave, Claims all create/act on
// Approval Requests through them), so they're threaded through as deps
// rather than duplicated or re-imported directly.

import { withEmptyInfo } from "./AssetEmpties";
import { dhakaDate, loadPolicy, itemFilesOf } from "./BillClaimPolicy";
import { claimChangesFor } from "./BillClaimHistory";
import type { Express } from "express";
import { loadTeamMap, teamTemplateRows, teamsUsingTemplate } from "./TeamApprovalTemplates";
import { buildQueue, QUEUE_GROUPS, QUEUE_SORTS } from "./src/lib/approvalQueue";
import { autoStepCount, isMyTurn, loadTurnContext, onHeadStep } from "./approvalTurn";
import type { AlertType } from "./Alerts";
import { getMyHrActionApprovals } from "./HROperationsRoutes";
import { activeCompanyId } from "./companyContext";
import { loadBranchIndex, placeOf } from "./EmployeeFilters";

interface ApprovalRouteDeps {
  authenticateToken: any;
  requireAdmin: any;
  requireSuperAdmin: any;
  requireModule: (moduleKey: any) => any;
  // Per-module action gate (Read Only/Edit-Add/Entry-Upload/Delete-Trash/
  // Permanent Delete) — Approvals is wired up to "edit_add" for the two
  // write actions module-gated here (acting on a pending approval,
  // reassigning Templates); Template CRUD itself is Superadmin-only already
  // (see requireSuperAdmin further down), so it never needs this. See
  // requireModuleLayer() in server.ts for the exact semantics.
  requireModuleLayer: (moduleKey: any, layer: string) => any;
  hasModuleLayer: (user: any, moduleKey: any, layer: string) => Promise<boolean>;
  queryDB: (sql: string, params?: any[]) => Promise<any>;
  getApprovalChain: () => Promise<any[]>;
  performApprovalAction: (...args: any[]) => Promise<any>;
  toDateOnlyString: (value: any) => string | null;
  // Same helper BillClaimRoutes.ts uses to attach each Movement
  // Claim's Approval Workflow status — reused here (GET /api/my-approvals)
  // to attach lat/lng + status onto every Check In/Out referenced by a
  // 'bill_claim' item, so an approver can open its location on a map without
  // a second permission-gated lookup.
  attachApprovalStatuses: (sourceType: "attendance" | "claim", rows: any[]) => Promise<any[]>;
  // Who's authorized to act on a request's CURRENT step (server.ts) — reused
  // here, AFTER performApprovalAction advances a multi-step chain to its next
  // layer, to notify whoever that next layer's approver(s) now are (e.g. an
  // Asset/Vehicle Requisition's Supervisor layer clearing hands the request
  // to the HR/Admin layer, which otherwise would only find out by refreshing
  // My Approvals). Only fires when the request stayed 'pending' past a real
  // step advance — a final approve/reject already sends its own notification
  // from inside performApprovalAction's per-source finalize/reject call.
  getCurrentStepApprovers: (request: any) => Promise<{ user_id: number; user_name: string | null }[]>;
  // Requests that had no approver (no Supervisor, no Template) move to one
  // that exists now (server.ts) — run before the approval lists are built.
  rehomeAwaitingApprovals: (onlyId?: number) => Promise<number>;
  // Pending requests follow Supervisor changes, inactive approvers and Layer
  // changes (server.ts) — after a step advance and a Template edit here.
  reconcilePendingApprovals: (onlyId?: number) => Promise<number>;
  isVehicleMaintainerStep: (request: any) => Promise<boolean>;
  isAssetFulfillerStep: (request: any) => Promise<boolean>;
  isConveyanceDisburserStep: (request: any) => Promise<boolean>;
  createAlert: (
    queryDB: (sql: string, params?: any[]) => Promise<any>,
    params: { userId: number; type: AlertType; title: string; message: string; relatedType?: string; relatedId?: number }
  ) => Promise<void>;
}

export function registerApprovalRoutes(app: Express, deps: ApprovalRouteDeps) {
  const {
    authenticateToken,
    requireAdmin,
    requireSuperAdmin,
    requireModule,
    requireModuleLayer,
    hasModuleLayer,
    queryDB,
    getApprovalChain,
    performApprovalAction,
    toDateOnlyString,
    attachApprovalStatuses,
    getCurrentStepApprovers,
    rehomeAwaitingApprovals,
    reconcilePendingApprovals,
    isVehicleMaintainerStep,
    isAssetFulfillerStep,
    isConveyanceDisburserStep,
    createAlert
  } = deps;

  // One-line summary of a Mobile Bill limit raise request (MobileBillRoutes.ts).
  // advance_requests (LoanRequestRoutes.ts) — "Loan ৳50,000 · 10 × ৳5,000".
  const advanceLabel = (a: any) =>
    `${a.request_kind === "advance" ? "Salary Advance" : "Loan"} \u09f3${Number(a.total_amount).toLocaleString("en-US")}` +
    (a.installments ? ` \u00b7 ${a.installments} \u00d7 \u09f3${Number(a.monthly_installment).toLocaleString("en-US")}` : "");
  const mobileLimitLabel = (ml: any) => {
    const [y, m] = String(ml.for_month || "").split("-").map(Number);
    const month = y && m ? new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }) : ml.for_month;
    return `Mobile Limit \u2014 ${ml.phone_number || "SIM"}: \u09f3${Number(ml.current_limit)} \u2192 \u09f3${Number(ml.requested_limit)} ${ml.scope === "permanent" ? `from ${month} on` : `for ${month} only`}`;
  };

  // Alert type + a friendly "waiting on you" label per source_type — used
  // only by notifyNextStepApprovers below, so a step advance's notification
  // reads naturally regardless of which module the request belongs to.
  const SOURCE_TYPE_ALERT: Partial<Record<string, { type: AlertType; label: string }>> = {
    bill_claim: { type: "bill_claim_approval", label: "Bill Claim" },
    asset_requisition: { type: "asset_approval", label: "Asset Requisition" },
    leave_application: { type: "leave_approval", label: "Leave Application" },
    // "… Awaiting Your Approval" titles open Approve Application (AlertsBell.tsx).
    attendance_correction: { type: "hr_action", label: "Attendance Correction" },
    // 'vehicle_approval' (not 'vehicle_requisition', which is the requester's
    // own ride-status alerts) so a click opens Approve Application.
    vehicle_requisition: { type: "vehicle_approval", label: "Vehicle Requisition" },
    mobile_limit_request: { type: "mobile_limit_approval", label: "Mobile Limit Request" },
    advance_request: { type: "loan_approval", label: "Loan / Advance Request" }
  };

  // Fires right after performApprovalAction advances a request to its NEXT
  // step (status still 'pending', current_step already moved on) — tells
  // that next step's approver(s) it's now waiting on them, instead of them
  // only finding out by happening to open My Approvals. A no-op for source
  // types with no alert mapping above or a request whose new step has nobody
  // assigned yet.
  async function notifyNextStepApprovers(requestId: number, newStatus: string, actorName: string) {
    if (newStatus !== "pending") return;
    try {
      const rows = await queryDB("SELECT * FROM approval_requests WHERE id = ?", [requestId]);
      const request = rows[0];
      if (!request) return;
      const mapping = SOURCE_TYPE_ALERT[request.source_type];
      if (!mapping) return;
      const approvers = await getCurrentStepApprovers(request);
      const assignOnly = request.source_type === "vehicle_requisition" && (await isVehicleMaintainerStep(request));
      const fulfillOnly = request.source_type === "asset_requisition" && (await isAssetFulfillerStep(request));
      const disburseOnly = request.source_type === "bill_claim" && (await isConveyanceDisburserStep(request));
      for (const approver of approvers) {
        await createAlert(queryDB, {
          userId: approver.user_id,
          type: mapping.type,
          title: assignOnly
            ? "Ride Request Awaiting Vehicle Assignment"
            : fulfillOnly
              ? "Asset Requisition Awaiting Fulfillment"
              : disburseOnly
                ? "Bill Claim Awaiting Disbursement"
                : `${mapping.label} Awaiting Your Approval`,
          message: assignOnly
            ? `${actorName || "A previous approver"} approved this ride request — assign a vehicle and driver to confirm it.`
            : fulfillOnly
              ? `${actorName || "A previous approver"} approved this asset requisition — fulfill and hand over the items from Pending Approvals.`
              : disburseOnly
                ? `${actorName || "A previous approver"} approved this bill claim — pay it out and record the voucher from Pending Approvals.`
                : `${actorName || "A previous approver"} approved this ${mapping.label.toLowerCase()} — it's now waiting on your review.`,
          relatedType: request.source_type,
          relatedId: Number(request.source_id)
        });
      }
    } catch (err: any) {
      console.warn("⚠️ Could not notify next-step approver(s) for approval request #" + requestId + ": " + err.message);
    }
  }

  // Attaches a `claim_refs: [{ claim_id, amount, purpose, check_in_at,
  // check_out_at, distance_km, check_in_lat/lng, check_out_lat/lng, ... }]`
  // array onto every 'bill_claim' item in a GET /api/my-approvals list (every
  // other source_type is left untouched) — same shape/query as
  // BillClaimRoutes.ts's own attachBillClaimRefs, duplicated here
  // rather than imported since that one is private to that module's route
  // factory. Lets the Approve Application page show a "View Location" button
  // for any Check In/Out a Bill Claim was built from, same as
  // the Admin Panel's own Bill Claim review already does.
  async function attachClaimRefsToMyApprovals(rows: any[]): Promise<any[]> {
    const billClaimIds = rows.filter((r: any) => r.source_type === "bill_claim").map((r: any) => Number(r.source_id));
    if (billClaimIds.length === 0) return rows;
    const refRows = await queryDB(
      `SELECT r.bill_claim_id, r.claim_id, r.amount, c.purpose, c.check_in_at, c.check_out_at, c.distance_km,
              c.check_in_lat, c.check_in_lng, c.check_out_lat, c.check_out_lng
         FROM bill_claim_references r
         JOIN claims c ON c.id = r.claim_id
        WHERE r.bill_claim_id IN (${billClaimIds.map(() => "?").join(",")})
        ORDER BY r.id ASC`,
      billClaimIds
    );
    const withApproval = await attachApprovalStatuses(
      "claim",
      refRows.map((rr: any) => ({ ...rr, id: rr.claim_id }))
    );
    const byBillClaim: Record<number, any[]> = {};
    for (const rr of withApproval) {
      const key = Number(rr.bill_claim_id);
      if (!byBillClaim[key]) byBillClaim[key] = [];
      byBillClaim[key].push({
        claim_id: Number(rr.claim_id),
        amount: Number(rr.amount),
        purpose: rr.purpose,
        check_in_at: rr.check_in_at,
        check_out_at: rr.check_out_at,
        distance_km: rr.distance_km !== null ? Number(rr.distance_km) : null,
        check_in_lat: rr.check_in_lat !== null ? Number(rr.check_in_lat) : null,
        check_in_lng: rr.check_in_lng !== null ? Number(rr.check_in_lng) : null,
        check_out_lat: rr.check_out_lat !== null ? Number(rr.check_out_lat) : null,
        check_out_lng: rr.check_out_lng !== null ? Number(rr.check_out_lng) : null,
        check_in_approval: rr.check_in_approval,
        check_out_approval: rr.check_out_approval
      });
    }
    // The claim's bills (category / date / amount) for the approver.
    const itemRows: any[] =
      (await queryDB(
        `SELECT id, bill_claim_id, category_name, bill_date, amount, description FROM bill_claim_items
          WHERE bill_claim_id IN (${billClaimIds.map(() => "?").join(",")}) ORDER BY bill_date, id`,
        billClaimIds
      ).catch(() => [])) || [];
    // and each bill's receipts (names only; opened via /api/approval-details/file?file=)
    const itemFiles = await itemFilesOf(queryDB, billClaimIds);
    const itemsByClaim: Record<number, any[]> = {};
    for (const it of itemRows) {
      (itemsByClaim[Number(it.bill_claim_id)] ||= []).push({
        id: Number(it.id),
        category_name: it.category_name,
        bill_date: dhakaDate(it.bill_date),
        amount: Number(it.amount),
        description: it.description ?? null,
        files: itemFiles.get(Number(it.id)) || []
      });
    }
    return rows.map((r: any) =>
      r.source_type === "bill_claim"
        ? { ...r, claim_refs: byBillClaim[Number(r.source_id)] || [], claim_items: itemsByClaim[Number(r.source_id)] || [] }
        : r
    );
  }

  // 2c-2. Approval Workflow — a single global, ORDERED chain of Admin/Superadmin
  // approvers (Superadmin-only to configure). Every Check In / Check Out (Remote
  // Attendance OR Check In/Out) already recorded immediately (non-blocking) also
  // routes an Approval Request through this chain layer by layer — see
  // createApprovalRequest above. Gated behind the "approvals" Admin Panel module.

  // The chain itself, in order — any Admin/Superadmin with the "approvals" module
  // can view it (so they know who's ahead of / behind them), only a Superadmin can
  // change it (PUT below).
  app.get("/api/approvals/chain", authenticateToken, requireAdmin, requireModule("approvals"), async (req, res) => {
    try {
      const chain = await getApprovalChain();
      res.json(chain);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Replaces the entire chain with an ordered list of user_ids (index 0 = first
  // layer / first approver, last index = final layer). Superadmin-only. Doesn't
  // touch any Approval Request already in flight — those keep their own
  // total_steps snapshot from when they were created.
  app.put("/api/approvals/chain", authenticateToken, requireSuperAdmin, async (req: any, res) => {
    try {
      const userIds = Array.isArray(req.body?.user_ids) ? req.body.user_ids.map((v: any) => Number(v)).filter((v: number) => Number.isFinite(v)) : null;
      if (!userIds) return res.status(400).json({ error: "user_ids must be an array." });
      if (new Set(userIds).size !== userIds.length) {
        return res.status(400).json({ error: "The same approver can't appear twice in the chain." });
      }
      if (userIds.length > 0) {
        const allUsers = await queryDB("SELECT id, role FROM users");
        const userMap = new Map<number, any>(allUsers.map((u: any) => [Number(u.id), u]));
        for (const uid of userIds) {
          const u = userMap.get(uid);
          if (!u) return res.status(400).json({ error: `User #${uid} not found.` });
          if (u.role !== "admin" && u.role !== "superadmin") {
            return res.status(400).json({ error: `Only Admin/Superadmin accounts can be in the Approval Chain (user #${uid} is a plain user).` });
          }
        }
      }
      await queryDB("DELETE FROM approval_chain_steps");
      for (let i = 0; i < userIds.length; i++) {
        await queryDB("INSERT INTO approval_chain_steps (step_order, user_id) VALUES (?, ?)", [i + 1, userIds[i]]);
      }
      res.json({ success: true, chain: await getApprovalChain() });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Every Approval Request, newest first, with enough context (source event
  // details + who's up next) for the Admin Panel -> Approvals queue/history.
  // ?queue=1 (the page): the whole queue is searched, grouped and sorted here,
  // but only the rows on screen are sent — each group's first ones (`take`
  // says how many of which group; unopened groups past the first 60 rows send
  // none), or one group's next ones (`only` + `offset`).
  const QUEUE_PAGE = 20;
  const QUEUE_FIRST = 60;
  app.get("/api/approvals", authenticateToken, requireAdmin, requireModule("approvals"), async (req: any, res) => {
    try {
      const queue = req.query.queue === "1";
      const only = queue && typeof req.query.only === "string" ? req.query.only : null;
      if (only === null) await rehomeAwaitingApprovals().catch(() => 0);
      const mineOnly = req.query.mine === "true";
      const status = mineOnly ? "pending" : ["pending", "approved", "rejected", "returned"].includes(String(req.query.status || "")) ? String(req.query.status) : null;
      const [requests, chain, templateStepApproverRows, projects, users] = await Promise.all([
        queryDB(`SELECT ar.*, u.name AS requested_by_name FROM approval_requests ar LEFT JOIN users u ON u.id = ar.requested_by${status ? " WHERE ar.status = ?" : ""} ORDER BY ar.id DESC`, status ? [status] : []),
        getApprovalChain(),
        queryDB(
          `SELECT s.template_id, s.step_order, sa.user_id, u.name AS user_name
           FROM approval_template_step_approvers sa
           JOIN approval_template_steps s ON s.id = sa.step_id
           LEFT JOIN users u ON u.id = sa.user_id`
        ),
        queryDB("SELECT * FROM projects"),
        queryDB("SELECT id, name, email, role, created_at FROM users")
      ]);
      // Only the columns the label needs (never the attached files), and only
      // the source rows these requests point at, by id — this used to
      // read every row of every source table (the whole attendance history,
      // every claim with its attached file), which grows without end.
      const KNOWN = ["attendance", "bill_claim", "attendance_correction", "leave_application", "asset_requisition", "vehicle_requisition", "mobile_limit_request", "advance_request"];
      const idsOf = (type: string | null) => [
        ...new Set<number>(requests.filter((r: any) => (type ? r.source_type === type : !KNOWN.includes(r.source_type))).map((r: any) => Number(r.source_id)).filter((n: number) => n > 0))
      ];
      const byIds = async (sql: string, ids: number[]): Promise<any[]> => {
        const out: any[] = [];
        for (let i = 0; i < ids.length; i += 1000) {
          const part = ids.slice(i, i + 1000);
          out.push(...((await queryDB(`${sql} WHERE ${sql.includes(" r LEFT JOIN ") ? "r." : ""}id IN (${part.map(() => "?").join(",")})`, part)) || []));
        }
        return out;
      };
      const [attendanceRows, claimRows, billClaimRows, attendanceCorrectionRows, leaveApplicationRows, assetRequisitionRows, vehicleRequisitionRows, mobileLimitRows, advanceRows] = await Promise.all([
        byIds("SELECT id, project_id FROM attendance", idsOf("attendance")),
        byIds("SELECT id, purpose FROM claims", idsOf(null)),
        byIds("SELECT id, description, category, amount, approved_amount FROM bill_claims", idsOf("bill_claim")),
        byIds("SELECT id, project_id, attendance_date FROM attendance_corrections", idsOf("attendance_correction")),
        byIds("SELECT id, leave_type, start_date, end_date, day_count FROM leave_applications", idsOf("leave_application")),
        byIds("SELECT id, asset_category FROM asset_requisitions", idsOf("asset_requisition")),
        byIds("SELECT id, pickup_location, destination FROM vehicle_requisitions", idsOf("vehicle_requisition")),
        byIds("SELECT r.*, s.phone_number FROM mobile_limit_requests r LEFT JOIN mobile_sims s ON s.id = r.sim_id", idsOf("mobile_limit_request")).catch(() => []),
        byIds("SELECT * FROM advance_requests", idsOf("advance_request")).catch(() => [])
      ]);
      const attendanceMap = new Map<number, any>(attendanceRows.map((a: any) => [Number(a.id), a]));
      const claimMap = new Map<number, any>(claimRows.map((c: any) => [Number(c.id), c]));
      const billClaimMap = new Map<number, any>(billClaimRows.map((c: any) => [Number(c.id), c]));
      const attendanceCorrectionMap = new Map<number, any>(attendanceCorrectionRows.map((c: any) => [Number(c.id), c]));
      const leaveApplicationMap = new Map<number, any>(leaveApplicationRows.map((l: any) => [Number(l.id), l]));
      const assetRequisitionMap = new Map<number, any>(assetRequisitionRows.map((r: any) => [Number(r.id), r]));
      const vehicleRequisitionMap = new Map<number, any>(vehicleRequisitionRows.map((r: any) => [Number(r.id), r]));
      const mobileLimitMap = new Map<number, any>(mobileLimitRows.map((r: any) => [Number(r.id), r]));
      const advanceMap = new Map<number, any>((advanceRows || []).map((r: any) => [Number(r.id), r]));
      const projectMap = new Map<number, any>(projects.map((p: any) => [Number(p.id), p]));
      const userMap = new Map<number, any>(users.map((u: any) => [Number(u.id), u]));
      const chainByStep = new Map<number, any>(chain.map((s: any) => [Number(s.step_order), s]));
      // Dynamic Approval Engine (Part 3) — same idea as chainByStep above, but
      // keyed by "template_id:step_order" and holding an ARRAY of approvers
      // (any one of whom clears that step), not a single user_id.
      // Which template Layers are a Conveyance Disburser (Approve there also pays out).
      const disburserSteps = new Set<string>(
        (await queryDB("SELECT * FROM approval_template_steps"))
          .filter((s: any) => s.approver_type === "conveyance_disburser")
          .map((s: any) => `${s.template_id}:${s.step_order}`)
      );
      const templateStepApproversMap = new Map<string, { user_id: number; user_name: string | null }[]>();
      for (const r of templateStepApproverRows) {
        const key = `${r.template_id}:${r.step_order}`;
        if (!templateStepApproversMap.has(key)) templateStepApproversMap.set(key, []);
        templateStepApproversMap.get(key)!.push({ user_id: Number(r.user_id), user_name: r.user_name });
      }

      const enriched = requests
        .map((r: any) => {
          let sourceLabel = "";
          let sourceAmount: number | null = null;
          let sourceCategory: string | null = null;
          let sourceApprovedAmount: number | null = null;
          if (r.source_type === "attendance") {
            const a = attendanceMap.get(Number(r.source_id));
            const proj = a ? projectMap.get(Number(a.project_id)) : null;
            sourceLabel = proj ? proj.project_name : "(project removed)";
          } else if (r.source_type === "bill_claim") {
            const uc = billClaimMap.get(Number(r.source_id));
            sourceLabel = uc ? String(uc.description || `${uc.category} claim`) : "(claim removed)";
            sourceAmount = uc ? Number(uc.amount) : null;
            sourceCategory = uc ? uc.category : null;
            sourceApprovedAmount = uc && uc.approved_amount != null ? Number(uc.approved_amount) : null;
          } else if (r.source_type === "attendance_correction") {
            const ac = attendanceCorrectionRows.length ? attendanceCorrectionMap.get(Number(r.source_id)) : null;
            const proj = ac ? projectMap.get(Number(ac.project_id)) : null;
            sourceLabel = ac
              ? `${toDateOnlyString(ac.attendance_date)} \u2014 ${proj ? proj.project_name : "(project removed)"}`
              : "(request removed)";
          } else if (r.source_type === "leave_application") {
            const la = leaveApplicationMap.get(Number(r.source_id));
            const leaveTypeLabel = la ? (la.leave_type === "casual" ? "Casual" : la.leave_type === "sick" ? "Sick" : "Leave Without Pay") : null;
            sourceLabel = la
              ? `${leaveTypeLabel} \u2014 ${toDateOnlyString(la.start_date)} to ${toDateOnlyString(la.end_date)} (${Number(la.day_count)} day${Number(la.day_count) === 1 ? "" : "s"})`
              : "(application removed)";
          } else if (r.source_type === "asset_requisition") {
            const ar = assetRequisitionMap.get(Number(r.source_id));
            sourceLabel = ar ? `Asset Requisition \u2014 ${ar.asset_category}` : "(requisition removed)";
          } else if (r.source_type === "vehicle_requisition") {
            const vr = vehicleRequisitionMap.get(Number(r.source_id));
            sourceLabel = vr ? `Vehicle Requisition \u2014 ${vr.pickup_location} \u2192 ${vr.destination}` : "(requisition removed)";
          } else if (r.source_type === "mobile_limit_request") {
            const ml = mobileLimitMap.get(Number(r.source_id));
            sourceLabel = ml ? mobileLimitLabel(ml) : "(request removed)";
            sourceAmount = ml ? Number(ml.requested_limit) : null;
          } else if (r.source_type === "advance_request") {
            const ad = advanceMap.get(Number(r.source_id));
            sourceLabel = ad ? advanceLabel(ad) : "(request removed)";
            sourceAmount = ad ? Number(ad.total_amount) : null;
          } else {
            const c = claimMap.get(Number(r.source_id));
            sourceLabel = c ? c.purpose : "(claim removed)";
          }
          // Dynamic Approval Engine (Part 3) — resolve current-step approver(s)
          // from the Template if this request is riding one (template_id set),
          // else fall back to the OLD single-approver global chain exactly as
          // before. Department Supervisor auto-layer (Part 6): when
          // supervisor_step_user_id is set, step_order 1 IS that Supervisor and
          // the Template's own steps are shifted down by one.
          let currentApprovers: { user_id: number; user_name: string | null }[] = [];
          // Still waiting for an approver (no Supervisor, no Template): nobody.
          if (r.status === "pending" && Number(r.awaiting_approver) !== 1) {
            const hasSupervisorStep = !!r.supervisor_step_user_id;
            if (r.adhoc_approver_id) {
              // Asked in as an ad-hoc approver — waiting on them only.
              const au = userMap.get(Number(r.adhoc_approver_id));
              currentApprovers = [{ user_id: Number(r.adhoc_approver_id), user_name: au ? au.name : null }];
            } else if (hasSupervisorStep && Number(r.current_step) === 1) {
              const su = userMap.get(Number(r.supervisor_step_user_id));
              currentApprovers = [{ user_id: Number(r.supervisor_step_user_id), user_name: su ? su.name : null }];
            } else if (onHeadStep(r)) {
              // Head of Department (DepartmentTeams.ts), the step after the Supervisor.
              const hu = userMap.get(Number(r.head_step_user_id));
              currentApprovers = [{ user_id: Number(r.head_step_user_id), user_name: hu ? hu.name : null }];
            } else if (r.template_id) {
              const templateStepOrder = Number(r.current_step) - autoStepCount(r);
              currentApprovers = templateStepApproversMap.get(`${r.template_id}:${templateStepOrder}`) || [];
            } else {
              const step = chainByStep.get(Number(r.current_step));
              if (step) currentApprovers = [{ user_id: Number(step.user_id), user_name: step.user_name }];
            }
          }
          return {
            ...r,
            source_label: sourceLabel,
            source_amount: sourceAmount,
            source_category: sourceCategory,
            source_approved_amount: sourceApprovedAmount,
            current_approver_id: currentApprovers[0] ? Number(currentApprovers[0].user_id) : null,
            current_approver_name: currentApprovers.length > 0 ? currentApprovers.map((a) => a.user_name || `User #${a.user_id}`).join(" or ") : null,
            current_approver_ids: currentApprovers.map((a) => a.user_id),
            conveyance_disburser_step:
              r.status === "pending" &&
              r.source_type === "bill_claim" &&
              !!r.template_id &&
              Number(r.current_step) >= Number(r.total_steps) &&
              disburserSteps.has(`${r.template_id}:${Number(r.current_step) - autoStepCount(r)}`)
          };
        })
        .filter((r: any) => {
          if (status && r.status !== status) return false;
          if (mineOnly) {
            if (req.user.role === "superadmin") return r.status === "pending";
            return r.status === "pending" && r.current_approver_ids.includes(Number(req.user.id));
          }
          return true;
        });

      // Who asked, on the Employee record — for the Queue's search and its
      // Group by Department (ApprovalManager.tsx).
      const shown = queue ? enriched : enriched.slice(0, 1000);
      const askers = [...new Set<number>(shown.map((r: any) => Number(r.requested_by)).filter((n: number) => n > 0))];
      const empOf = new Map<number, any>();
      if (askers.length) {
        const emps: any[] =
          (await queryDB(
            `SELECT user_id, employee_id, designation, department FROM all_employees WHERE user_id IN (${askers.map(() => "?").join(",")}) ORDER BY is_active ASC`,
            askers
          ).catch(() => [])) || [];
        for (const e of emps) empOf.set(Number(e.user_id), e);
      }
      for (const r of shown) {
        const e = empOf.get(Number(r.requested_by));
        r.requested_by_code = e?.employee_id || null;
        r.requested_by_designation = e?.designation || null;
        r.requested_by_department = e?.department || null;
      }
      const withActions = (r: any) => {
        const { actions_json, ...rest } = r;
        try {
          return { ...rest, actions: JSON.parse(actions_json || "[]") };
        } catch {
          return { ...rest, actions: [] };
        }
      };
      // Pages opened before this change still ask for the plain list.
      if (!queue) return res.json(await attachClaimReview(shown.map(withActions)));

      const pick = <T extends string>(v: any, all: readonly T[], d: T): T => (all.includes(v) ? (v as T) : d);
      const parse = (v: any, d: any) => {
        try {
          return JSON.parse(String(v)) ?? d;
        } catch {
          return d;
        }
      };
      const types = parse(req.query.types, []);
      const built = buildQueue(shown as any[], {
        q: String(req.query.q || "").slice(0, 100),
        types: Array.isArray(types) ? types.map(String) : [],
        group: pick(req.query.group, QUEUE_GROUPS, "type"),
        sort: pick(req.query.sort, QUEUE_SORTS, "old"),
        me: { id: Number(req.user.id), superadmin: req.user.role === "superadmin" }
      });
      const rowsOf = async (lists: any[][]) => {
        const all = await attachClaimReview(lists.flat().map(withActions));
        const byId = new Map<number, any>(all.map((r: any) => [Number(r.id), r]));
        return lists.map((l) => l.map((r) => byId.get(Number(r.id))));
      };
      if (only !== null) {
        const offset = Math.max(0, Number(req.query.offset) || 0);
        const list = built.groups.find((g) => g.key === only)?.list || [];
        return res.json({ rows: (await rowsOf([list.slice(offset, offset + 50)]))[0] });
      }
      const take = parse(req.query.take, {});
      let left = QUEUE_FIRST;
      const lists = built.groups.map((g) => {
        const asked = Object.prototype.hasOwnProperty.call(take, g.key) ? Number(take[g.key]) || 0 : null;
        const n = asked ?? (left > 0 ? QUEUE_PAGE : 0);
        const list = g.list.slice(0, Math.max(0, Math.min(n, 1000)));
        left -= Math.min(list.length, QUEUE_PAGE); // a long loaded group doesn't close the others
        return list;
      });
      const rows = await rowsOf(lists);
      // "Approve all" sends each Bill Claim's version, so it can't approve one changed meanwhile.
      const quickClaims = built.groups.flatMap((g) => g.quick).filter((r: any) => r.source_type === "bill_claim").map((r: any) => Number(r.source_id));
      const versions = new Map<number, number>((await byIds("SELECT id, version FROM bill_claims", quickClaims)).map((x: any) => [Number(x.id), Number(x.version || 1)]));
      res.json({
        total: built.total,
        types: built.types,
        groups: built.groups.map((g, i) => ({
          key: g.key,
          count: g.count,
          old: g.old,
          money: g.money,
          quick: g.quick.map((r: any) => ({
            id: Number(r.id),
            source_type: r.source_type,
            requested_by_name: r.requested_by_name || null,
            ...(r.source_type === "bill_claim" ? { claim_version: versions.get(Number(r.source_id)) ?? 1 } : {})
          })),
          rows: rows[i]
        }))
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Approve or Reject the request at its CURRENT step. Only the approver assigned
  // to that step may act (a Superadmin may act at any step, as an override). An
  // Approve on the LAST step marks the whole request 'approved'; otherwise it just
  // advances current_step to the next layer. A Reject is terminal — the chain stops
  // there regardless of which step it happened at.
  // Bill Claims in an approvals list also carry `claim_version`
  // (sent back with Approve/Return/Reject, so nothing is decided on a version
  // the approver hasn't seen) and, when the employee has edited it,
  // `claim_change_note` + `claim_changes` — what changed since the last
  // Return/Reject or since it was first submitted (BillClaimHistory.ts).
  async function attachClaimReview(list: any[]): Promise<any[]> {
    const ids = [...new Set(list.filter((r: any) => r.source_type === "bill_claim").map((r: any) => Number(r.source_id)))];
    if (!ids.length) return list;
    const versions = new Map<number, number>(
      ((await queryDB(`SELECT id, version FROM bill_claims WHERE id IN (${ids.map(() => "?").join(",")})`, ids)) || []).map((x: any) => [
        Number(x.id),
        Number(x.version || 1)
      ])
    );
    const changes = await claimChangesFor(queryDB, ids);
    const policy = await loadPolicy(queryDB);
    return list.map((r: any) => {
      if (r.source_type !== "bill_claim") return r;
      const c = changes.get(Number(r.source_id));
      return {
        ...r,
        claim_version: versions.get(Number(r.source_id)) ?? 1,
        claim_change_note: c?.note ?? null,
        claim_changes: c?.changes ?? [],
        // Whether this screen offers Return / "Allow re-claim" (Bill Claim Policy).
        claim_allow_return: !!policy.allow_return && (r.status ?? "pending") === "pending",
        claim_allow_reclaim: !!policy.allow_reclaim_on_reject && (r.status ?? "pending") === "pending"
      };
    });
  }

  // Shared parsing of an act body: Approve / Reject / Return (Conveyance Bill
  // Claims only), plus the claim version and the "Allow re-claim" tick.
  const parseActBody = (body: any) => ({
    action: body?.action,
    claimOpts: {
      claimVersion: body?.claim_version != null && body.claim_version !== "" ? Number(body.claim_version) : null,
      allowReclaim: body?.allow_reclaim === true || body?.allow_reclaim === 1 || body?.allow_reclaim === "1"
    }
  });

  app.post("/api/approvals/:id/act", authenticateToken, requireAdmin, requireModule("approvals"), requireModuleLayer("approvals", "edit_add"), async (req: any, res) => {
    try {
      const { id } = req.params;
      const { action, claimOpts } = parseActBody(req.body);
      if (action !== "approved" && action !== "rejected" && action !== "returned") {
        return res.status(400).json({ error: "action must be 'approved', 'rejected' or 'returned'." });
      }
      const remarks = typeof req.body?.remarks === "string" ? req.body.remarks.trim().slice(0, 1000) || null : null;
      const billId = req.body?.bill_id ? Number(req.body.bill_id) : null;
      // Approved Amount — only meaningful for a 'bill_claim' Approve; ignored
      // otherwise. Lets the approver approve for less than the Claim Amount.
      const approvedAmount = req.body?.approved_amount != null && req.body.approved_amount !== "" ? Number(req.body.approved_amount) : null;

      const voucherNo = typeof req.body?.voucher_no === "string" ? req.body.voucher_no : null;
      const { status, current_step, billInfo } = await performApprovalAction(Number(id), req.user, action, remarks, billId, approvedAmount, voucherNo, claimOpts);
      if (action === "approved") await notifyNextStepApprovers(Number(id), status, req.user.name);
      // The next Layer may have nobody active on it.
      if (status === "pending") await reconcilePendingApprovals(Number(id)).catch(() => 0);
      res.json({ success: true, status, current_step, ...billInfo });
    } catch (err: any) {
      res.status(Number.isInteger(err?.statusCode) ? err.statusCode : 500).json({ error: err.message });
    }
  });

  // ==========================================================================
  // Personal "waiting on me" Approval Queue (Part 4 of 5) — Role Permissiveness.
  // A Template step's approvers may be ANY user account, role='user' included
  // (Part 2/3) — but role='user' normally can't get anywhere near
  // GET/POST /api/approvals above (requireAdmin blocks it unless that account
  // also happens to hold an Admin Panel module grant, which most approvers
  // never will). These two routes are the fix: authenticateToken ONLY, no
  // requireAdmin/requireModule, so a plain Employee named as an approver on a
  // Template can see and act on exactly the handful of requests genuinely
  // waiting on them — nothing about the wider Approvals module opens up
  // because of this; performApprovalAction still independently checks that
  // the caller is actually one of the current step's approvers (or a
  // Superadmin override) before allowing the action either way.
  // ==========================================================================

  // Every 'pending' request where the calling account is one of the CURRENT
  // step's approvers — powers the Dashboard "Pending Approvals" card/alert
  // for a regular Employee (see PendingApprovalsCard.tsx), as well as the
  // same widget reused inside the Admin Panel queue for consistency.
  // Approve Application -> "Add approver" (users.can_add_adhoc_approver,
  // Module Access; Superadmin always).
  const mayAddAdhoc = async (user: any): Promise<boolean> => {
    if (user?.role === "superadmin") return true;
    const rows: any[] = await queryDB("SELECT can_add_adhoc_approver FROM users WHERE id = ?", [user?.id]).catch(() => []);
    return !!rows[0] && Number(rows[0].can_add_adhoc_approver) === 1;
  };

  // People that can be asked in: Name · Employee ID · Designation · Department.
  app.get("/api/my-approvals/adhoc-candidates", authenticateToken, async (req: any, res) => {
    try {
      if (!(await mayAddAdhoc(req.user))) return res.status(403).json({ error: "Adding an approver isn't turned on for your account." });
      const users: any[] = await queryDB("SELECT id, name, role, is_blocked FROM users ORDER BY name ASC");
      const profiles = new Map<number, any>();
      for (const e of (await queryDB("SELECT * FROM all_employees").catch(() => [])) as any[]) if (e.user_id) profiles.set(Number(e.user_id), e);
      res.json(
        users
          .filter((u) => Number(u.id) !== Number(req.user.id) && !Number(u.is_blocked || 0))
          .map((u) => {
            const p = profiles.get(Number(u.id));
            return { id: Number(u.id), name: u.name, employee_id: p?.employee_id || null, designation: p?.designation || null, department: p?.department || null };
          })
      );
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/my-approvals/:id/adhoc { approver_user_id, note } — this
  // Layer's approver asks one more person to approve first. The request then
  // waits on that person only; their Approve brings it back to this Layer
  // (performApprovalAction), their Reject rejects it.
  app.post("/api/my-approvals/:id/adhoc", authenticateToken, async (req: any, res) => {
    try {
      if (!(await mayAddAdhoc(req.user))) return res.status(403).json({ error: "Adding an approver isn't turned on for your account." });
      const id = Number(req.params.id);
      const targetId = Number(req.body?.approver_user_id);
      const note = String(req.body?.note || "").trim().slice(0, 500);
      if (!Number.isFinite(targetId) || targetId <= 0) return res.status(400).json({ error: "Pick who should approve." });
      if (!note) return res.status(400).json({ error: "Write why their approval is needed." });
      const rows: any[] = await queryDB("SELECT * FROM approval_requests WHERE id = ?", [id]);
      const request = rows[0];
      if (!request) return res.status(404).json({ error: "Approval request not found." });
      if (request.status !== "pending") return res.status(400).json({ error: `This request was already ${request.status}.` });
      if (request.adhoc_approver_id) return res.status(400).json({ error: "This request is already waiting on an added approver." });
      const current = await getCurrentStepApprovers(request);
      if (req.user.role !== "superadmin" && !current.some((a) => Number(a.user_id) === Number(req.user.id))) {
        return res.status(403).json({ error: "This request isn't waiting on you." });
      }
      if (targetId === Number(req.user.id)) return res.status(400).json({ error: "Pick someone other than yourself." });
      if (targetId === Number(request.requested_by)) return res.status(400).json({ error: "The person who made the request can't approve it." });
      const target: any[] = await queryDB("SELECT id, name, is_blocked FROM users WHERE id = ?", [targetId]);
      if (target.length === 0 || Number(target[0].is_blocked || 0)) return res.status(404).json({ error: "That account wasn't found or is blocked." });

      let trail: any[] = [];
      try {
        trail = JSON.parse(request.actions_json || "[]");
      } catch {
        trail = [];
      }
      trail.push({
        step_order: Number(request.current_step),
        approver_id: req.user.id,
        approver_name: req.user.name,
        action: "adhoc_added",
        adhoc_to_id: targetId,
        adhoc_to_name: target[0].name,
        remarks: note,
        acted_at: new Date().toISOString()
      });
      const upd: any = await queryDB(
        "UPDATE approval_requests SET adhoc_approver_id = ?, adhoc_added_by = ?, adhoc_note = ?, actions_json = ? WHERE id = ? AND status = 'pending' AND adhoc_approver_id IS NULL AND current_step = ?",
        [targetId, req.user.id, note, JSON.stringify(trail), id, Number(request.current_step)]
      );
      if (upd && upd.affectedRows === 0) return res.status(409).json({ error: "Someone acted on this request a moment ago — reload it." });

      const mapping = SOURCE_TYPE_ALERT[request.source_type];
      if (mapping) {
        await createAlert(queryDB, {
          userId: targetId,
          type: mapping.type,
          title: `${mapping.label}: your approval is needed`,
          message: `${req.user.name} asks you to approve this ${mapping.label.toLowerCase()} before they decide: ${note}`,
          relatedType: request.source_type,
          relatedId: Number(request.source_id)
        });
      }
      res.json({ success: true, adhoc_approver: { id: targetId, name: target[0].name } });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Approve Application: for each request, what happened BEFORE it reached
  // this account (the card's "Before it reached you" box) — every earlier
  // Layer's approver (name, designation / department), what they did, when,
  // their remarks, and what they changed (a bill claim's Approved Amount,
  // an asset requisition's items). All from the request's own record
  // (approval_requests.actions_json, asset_requisition_events), so it shows
  // only what this approver may already see on the card. Also the
  // requester's Employee ID / Designation / Department, for the page's search.
  async function attachTrailAndRequester(combined: any[], mine: any[]) {
    try {
      const uids = new Set<number>();
      for (const c of combined) if (c?.requested_by) uids.add(Number(c.requested_by));
      const actsById = new Map<number, any[]>();
      for (const r of mine) {
        let a: any[] = [];
        try {
          a = JSON.parse(r.actions_json || "[]");
        } catch {
          a = [];
        }
        a = Array.isArray(a) ? a : [];
        actsById.set(Number(r.id), a);
        for (const x of a) if (x?.approver_id) uids.add(Number(x.approver_id));
      }
      const empOf = new Map<number, any>();
      const ids = Array.from(uids).filter((n) => Number.isFinite(n) && n > 0);
      for (let i = 0; i < ids.length; i += 500) {
        const part = ids.slice(i, i + 500);
        const rows: any[] =
          (await queryDB(`SELECT user_id, employee_id, designation, department FROM all_employees WHERE user_id IN (${part.map(() => "?").join(",")})`, part).catch(() => [])) || [];
        for (const e of rows) if (!empOf.has(Number(e.user_id))) empOf.set(Number(e.user_id), e);
      }
      // Asset requisitions: item edits, by who and when.
      const assetIds = mine.filter((r: any) => r.source_type === "asset_requisition").map((r: any) => Number(r.source_id));
      const editsByReq = new Map<number, any[]>();
      if (assetIds.length) {
        const rows: any[] =
          (await queryDB(
            `SELECT requisition_id, actor_user_id, details_json, created_at FROM asset_requisition_events WHERE action = 'items_edited' AND requisition_id IN (${assetIds.map(() => "?").join(",")}) ORDER BY created_at ASC, id ASC`,
            assetIds
          ).catch(() => [])) || [];
        for (const e of rows) {
          const k = Number(e.requisition_id);
          if (!editsByReq.has(k)) editsByReq.set(k, []);
          editsByReq.get(k)!.push(e);
        }
      }
      const ms = (v: any) => {
        const t = new Date(String(v || "").replace(" ", "T")).getTime();
        return Number.isFinite(t) ? t : 0;
      };
      const tk = (n: number) => `৳${Number(n).toLocaleString("en-BD", { maximumFractionDigits: 2 })}`;
      const describeEdit = (c: any) =>
        c?.action === "added"
          ? `Added ${c.item_name} × ${c.to?.quantity} ${c.to?.unit || ""}`.trim()
          : c?.action === "removed"
            ? `Removed ${c.item_name}`
            : c?.from && c?.to && Number(c.from.quantity) !== Number(c.to.quantity)
              ? `${c.item_name}: Qty ${c.from.quantity} → ${c.to.quantity}`
              : c?.from && c?.to && c.from.item_name !== c.to.item_name
                ? `Item ${c.from.item_name} → ${c.to.item_name}`
                : `Edited ${c?.item_name || "an item"}`;
      const mineIds = new Set<number>(mine.map((r: any) => Number(r.id)));
      const ownRoutes = new Set(["leave_reliever", "leave_direct", "exit_clearance", "hr_action"]);
      for (const c of combined) {
        const req = c?.requested_by ? empOf.get(Number(c.requested_by)) : null;
        c.requested_by_code = req?.employee_id || null;
        c.requested_by_designation = req?.designation || null;
        c.requested_by_department = req?.department || null;
        if (ownRoutes.has(c?.source_type) || !mineIds.has(Number(c?.id))) continue;
        const acts = (actsById.get(Number(c.id)) || []).filter((a: any) => a && ["approved", "rejected", "returned"].includes(a.action));
        const edits = editsByReq.get(Number(c.source_id)) || [];
        let prevAmount = c.source_type === "bill_claim" && c.source_amount != null ? Number(c.source_amount) : null;
        let prevAt = 0;
        c.trail = acts.map((a: any) => {
          const who = a.approver_id ? empOf.get(Number(a.approver_id)) : null;
          const changes: string[] = [];
          if (c.source_type === "bill_claim" && a.approved_amount != null) {
            if (a.amount_edited && prevAmount != null) changes.push(`Approved amount ${tk(prevAmount)} → ${tk(Number(a.approved_amount))}`);
            prevAmount = Number(a.approved_amount);
          }
          const at = ms(a.acted_at);
          if (c.source_type === "asset_requisition") {
            for (const e of edits) {
              const et = ms(e.created_at);
              if (Number(e.actor_user_id) !== Number(a.approver_id) || et < prevAt || (at && et > at)) continue;
              let d: any = null;
              try {
                d = JSON.parse(e.details_json || "null");
              } catch {
                d = null;
              }
              for (const ch of d?.changes || []) changes.push(describeEdit(ch));
            }
          }
          prevAt = at || prevAt;
          return {
            step: Number(a.step_order) || null,
            who: a.approver_name || null,
            role: who?.designation || who?.department || null,
            action: a.action,
            remarks: a.remarks || null,
            at: a.acted_at || null,
            changes
          };
        });
      }
    } catch (err: any) {
      // The page works without it — the box just doesn't show.
      console.warn("my-approvals trail:", err?.message || err);
    }
  }

  // Self Service -> Approval history of the caller's OWN Bill Claim or Leave
  // Application: every layer with who acted, what they did, when and their
  // remarks, plus who has it now. Off by default per account
  // (users.can_view_approval_history, Module Access); Superadmin always.
  // Only the person the request is for may read it — never anyone else's.
  app.get("/api/my-requests/approval-history", authenticateToken, async (req: any, res) => {
    try {
      const me = Number(req.user.id);
      if (req.user.role !== "superadmin") {
        const f: any[] = (await queryDB("SELECT can_view_approval_history FROM users WHERE id = ?", [me])) || [];
        if (!f[0] || Number(f[0].can_view_approval_history) !== 1) return res.status(403).json({ error: "Approval history isn't turned on for your account." });
      }
      const type = String(req.query.type || "");
      const id = Number(req.query.id);
      if (!["bill_claim", "leave_application"].includes(type) || !Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "type and id are required." });

      const row: any = (((await queryDB(type === "bill_claim" ? "SELECT * FROM bill_claims WHERE id = ?" : "SELECT * FROM leave_applications WHERE id = ?", [id])) as any[]) || [])[0];
      // Not theirs reads the same as not there.
      if (!row || Number(row.user_id) !== me) return res.status(404).json({ error: "Not found." });

      const request: any = (((await queryDB("SELECT * FROM approval_requests WHERE source_type = ? AND source_id = ? ORDER BY id DESC LIMIT 1", [type, id])) as any[]) || [])[0] || null;
      let acts: any[] = [];
      try {
        acts = request ? JSON.parse(request.actions_json || "[]") : [];
      } catch {
        acts = [];
      }
      if (!Array.isArray(acts)) acts = [];

      // Names / designations of everyone in the trail.
      const uids = new Set<number>();
      for (const a of acts) {
        if (a?.approver_id) uids.add(Number(a.approver_id));
        if (a?.adhoc_to_id) uids.add(Number(a.adhoc_to_id));
      }
      for (const k of ["reliever_id", "approver_id", "decided_by"]) if (row[k]) uids.add(Number(row[k]));
      const ids = Array.from(uids).filter((n) => Number.isFinite(n) && n > 0);
      const nameOf = new Map<number, string>();
      const roleOf = new Map<number, string>();
      if (ids.length) {
        const ph = ids.map(() => "?").join(",");
        for (const u of ((await queryDB(`SELECT id, name FROM users WHERE id IN (${ph})`, ids)) as any[]) || []) nameOf.set(Number(u.id), u.name);
        for (const e of ((await queryDB(`SELECT user_id, designation, department FROM all_employees WHERE user_id IN (${ph})`, ids).catch(() => [])) as any[]) || []) {
          if (!roleOf.has(Number(e.user_id))) roleOf.set(Number(e.user_id), e.designation || e.department || "");
        }
      }

      // "Layer 2 · Accounts" — the Supervisor / Head of Department steps in
      // front of a Template's own layers, then the Template's step labels.
      const tplLabels = new Map<number, string>();
      if (request?.template_id) {
        for (const s of ((await queryDB("SELECT step_order, label FROM approval_template_steps WHERE template_id = ?", [request.template_id])) as any[]) || []) {
          if (s.label) tplLabels.set(Number(s.step_order), String(s.label));
        }
      }
      const layerName = (n: number) => {
        if (!request || !n) return null;
        const sup = request.supervisor_step_user_id ? 1 : 0;
        const head = request.head_step_user_id ? 1 : 0;
        let label: string | null = null;
        if (sup && n === 1) label = "Supervisor";
        else if (head && n === sup + 1) label = "Head of Department";
        else label = tplLabels.get(n - sup - head) || null;
        return `Layer ${n}${label ? ` \u00b7 ${label}` : ""}`;
      };

      type Step = {
        kind: "submitted" | "resubmitted" | "reliever" | "action" | "adhoc" | "current" | "withdrawn";
        who: string | null;
        layer: string | null;
        role: string | null;
        action: string | null;
        remarks: string | null;
        at: string | null;
        change: string | null;
        earlier: boolean;
        no_approver?: boolean;
      };
      const steps: Step[] = [];
      const push = (s: Partial<Step>) =>
        steps.push({ kind: "action", who: null, layer: null, role: null, action: null, remarks: null, at: null, change: null, earlier: false, ...s } as Step);
      const iso = (v: any) => (v ? new Date(v).toISOString() : null);

      push({ kind: "submitted", at: iso(row.first_submitted_at || row.created_at) });

      // Leave: the Reliever accepts before the approvers see it.
      let relieverPending = false;
      if (type === "leave_application" && row.reliever_id) {
        const rs = String(row.reliever_status || "pending");
        relieverPending = rs === "pending" && row.status === "pending";
        push({
          kind: relieverPending ? "current" : "reliever",
          who: nameOf.get(Number(row.reliever_id)) || null,
          layer: "Reliever",
          role: roleOf.get(Number(row.reliever_id)) || null,
          action: rs === "approved" ? "accepted" : rs === "rejected" ? "declined" : "pending",
          remarks: row.reliever_remarks || null,
          at: relieverPending ? iso(row.created_at) : iso(row.reliever_decided_at)
        });
      }

      const tk = (n: number) => `\u09f3${Number(n).toLocaleString("en-US")}`;
      let prevAmount = type === "bill_claim" ? Number(row.amount) : null;
      let lastAt: string | null = steps[steps.length - 1]?.at || null;
      for (const a of acts) {
        if (!a || !a.action) continue;
        const uid = a.approver_id ? Number(a.approver_id) : 0;
        if (a.action === "resubmitted") {
          for (const s of steps) if (s.kind !== "submitted") s.earlier = true;
          push({ kind: "resubmitted", at: iso(a.acted_at) });
        } else if (a.action === "adhoc_added") {
          push({
            kind: "adhoc",
            who: a.approver_name || nameOf.get(uid) || null,
            layer: layerName(Number(a.step_order)),
            role: roleOf.get(uid) || null,
            action: "adhoc_added",
            change: `Asked ${a.adhoc_to_name || nameOf.get(Number(a.adhoc_to_id)) || "someone"} to approve first`,
            remarks: a.remarks || null,
            at: iso(a.acted_at)
          });
        } else {
          let change: string | null = null;
          if (type === "bill_claim" && a.approved_amount != null) {
            if (a.amount_edited && prevAmount != null) change = `Approved amount ${tk(prevAmount)} \u2192 ${tk(Number(a.approved_amount))}`;
            prevAmount = Number(a.approved_amount);
          }
          push({
            who: a.approver_name || nameOf.get(uid) || null,
            layer: layerName(Number(a.step_order)),
            role: roleOf.get(uid) || null,
            action: String(a.action),
            remarks: a.remarks || null,
            at: iso(a.acted_at),
            change
          });
        }
        lastAt = iso(a.acted_at) || lastAt;
      }

      // Who has it now.
      if (request && request.status === "pending" && !relieverPending) {
        if (Number(request.awaiting_approver) === 1) {
          push({ kind: "current", no_approver: true, action: "pending", at: lastAt });
        } else {
          const now = await getCurrentStepApprovers(request).catch(() => []);
          const adhoc = !!request.adhoc_approver_id;
          push({
            kind: "current",
            who: now.length ? now.map((x: any) => x.user_name || `User #${x.user_id}`).join(" or ") : null,
            no_approver: now.length === 0,
            layer: adhoc ? "Asked to approve first" : layerName(Number(request.current_step)),
            role: now.length === 1 ? roleOf.get(Number(now[0].user_id)) || null : null,
            action: "pending",
            at: lastAt
          });
        }
      } else if (!request && type === "leave_application" && !relieverPending) {
        // A leave with a single direct approver (no approval workflow row).
        if (row.status === "pending") {
          push({ kind: "current", who: row.approver_id ? nameOf.get(Number(row.approver_id)) || null : null, no_approver: !row.approver_id, layer: "Approver", action: "pending", at: lastAt });
        } else if (row.decided_by && (row.status === "approved" || row.status === "rejected")) {
          push({ who: nameOf.get(Number(row.decided_by)) || null, layer: "Approver", role: roleOf.get(Number(row.decided_by)) || null, action: row.status, remarks: row.remarks || null, at: iso(row.decided_at) });
        }
      }
      if (type === "leave_application" && (row.status === "withdrawn" || row.status === "cancelled")) {
        push({ kind: "withdrawn", action: row.status, remarks: row.cancel_reason || null, at: iso(row.cancelled_at) });
      }

      res.json({
        status: request ? request.status : row.status,
        total_layers: request ? Number(request.total_steps) || null : null,
        current_layer: request && request.status === "pending" ? Number(request.current_step) : null,
        steps
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/my-approvals", authenticateToken, async (req: any, res) => {
    try {
      const myId = Number(req.user.id);
      await rehomeAwaitingApprovals().catch(() => 0);

      // Phase 1 — everything needed to work out WHICH pending requests are
      // actually this account's to act on. approval_requests is already
      // scoped to status='pending' (small and indexed — see
      // idx_approval_requests_status in server.ts's initDB), and
      // templateStepApproverRows/chain are both small, fixed-size config
      // tables (their size tracks the number of configured approval
      // steps/chain layers, never the number of employees or requests).
      // The reliever query is similarly scoped directly in SQL instead of
      // pulling every Leave Application ever filed — see the old version's
      // comment (now below) on why this exists.
      const [pendingRequests, turnContext, templateSteps, relieverRows, allClearanceItems, allExitRequests, directLeaveRows] = await Promise.all([
        // A request still waiting for an approver (no Supervisor, no
        // Template) is only a Superadmin's to decide (filtered below) —
        // never the old global chain's.
        queryDB("SELECT * FROM approval_requests WHERE status = 'pending' ORDER BY id ASC"),
        loadTurnContext(queryDB, getApprovalChain),
        // approver_type per (template_id, step_order) — only used to detect a
        // Vehicle Requisition's FINAL Layer set to 'vehicle_maintainer' (see
        // vehicle_maintainer_bypass below); a plain SELECT * so the in-memory
        // fallback DB's generic-table simulator understands it.
        queryDB("SELECT * FROM approval_template_steps"),
        queryDB(
          "SELECT * FROM leave_applications WHERE reliever_id = ? AND reliever_status = 'pending' AND status = 'pending'",
          [myId]
        ),
        // Exit/Offboarding clearance — same "own personal queue, no
        // approval_chain_steps row" shape as the reliever workflow above:
        // ExitOffboardingRoutes.ts stamps a department's currently-assigned
        // approver directly onto exit_clearance_items.approver_user_id at
        // creation time (see that file), so this is a plain scoped lookup,
        // not a chain/template walk. Full-table SELECTs, filtered in JS
        // below — ExitOffboardingRoutes.ts's own top comment already
        // establishes that style for this data ("every write route here
        // only ever does WHERE id = ? in SQL, everything else filtered/
        // joined in JS"), and it's the only form the in-memory fallback DB's
        // generic-table simulator actually understands (it pattern-matches
        // `SELECT * FROM <table>` verbatim, not an arbitrary WHERE clause).
        queryDB("SELECT * FROM exit_clearance_items"),
        queryDB("SELECT * FROM exit_requests"),
        // Leave Applications from before the Approval Workflow, where the
        // applicant picked this account as their Approver directly
        // (approver_id set). They used to be decided only on the old
        // Self Service -> Leave Approvals page; listed here so this one
        // queue covers them too. Decided via POST
        // /api/leave-applications/:id/decision.
        queryDB("SELECT * FROM leave_applications WHERE approver_id = ? AND status = 'pending'", [myId]).catch(() => [])
      ]);
      const directLeaveItems = ((directLeaveRows || []) as any[]).filter(
        (la: any) => Number(la.approver_id) === myId && la.status === "pending" && la.reliever_status !== "pending"
      );
      const templateStepApproverType = new Map<string, string>(
        templateSteps.map((s: any) => [`${s.template_id}:${s.step_order}`, s.approver_type])
      );
      // Whose turn it is: approvalTurn.ts (shared with Pending Leave Application).
      const mine = pendingRequests.filter((r: any) => isMyTurn(r, req.user, turnContext));

      // Reliever workflow — Leave Applications waiting specifically on THIS
      // account as Reliever haven't reached the Dynamic Approval Engine yet
      // (no approval_requests row exists for them), so they're invisible to
      // the `mine` filter above. Surfaced here as their own source_type
      // ('leave_reliever') so this one personal queue still covers both
      // roles an account can be asked to act in. See POST
      // /api/leave-applications/:id/reliever-decision for how these are
      // actually decided. (Fetched directly by this exact filter as
      // relieverRows in Phase 1 above, rather than pulling every Leave
      // Application ever filed and filtering in JS.)
      const relieverItems = relieverRows;

      // Exit clearance items — this account's own not-yet-cleared items
      // whose exit request has actually reached 'clearance' (HR's own
      // initial 'pending' review doesn't route to department heads yet).
      const clearanceExitById = new Map<number, any>(
        allExitRequests.filter((er: any) => er.status === "clearance").map((er: any) => [Number(er.id), er])
      );
      const clearanceItems = allClearanceItems.filter(
        (ci: any) => Number(ci.approver_user_id) === myId && !Number(ci.is_cleared) && clearanceExitById.has(Number(ci.exit_id))
      );

      // Phase 2 — only the specific bill_claims/attendance_corrections/
      // leave_applications/projects/users rows `mine` and relieverItems
      // actually reference, instead of every row in each of those tables
      // system-wide (the previous version's SELECT * FROM ... with no
      // WHERE at all). `mine` is bounded by how many requests are
      // currently pending — not by how many claims/corrections/leave
      // applications have ever existed — so this scales with pending
      // workload rather than with total history.
      const billClaimIds = mine.filter((r: any) => r.source_type === "bill_claim").map((r: any) => Number(r.source_id));
      const attendanceCorrectionIds = mine
        .filter((r: any) => r.source_type === "attendance_correction")
        .map((r: any) => Number(r.source_id));
      const leaveApplicationIds = mine.filter((r: any) => r.source_type === "leave_application").map((r: any) => Number(r.source_id));
      const assetRequisitionIds = mine.filter((r: any) => r.source_type === "asset_requisition").map((r: any) => Number(r.source_id));
      const vehicleRequisitionIds = mine.filter((r: any) => r.source_type === "vehicle_requisition").map((r: any) => Number(r.source_id));
      const mobileLimitIds = mine.filter((r: any) => r.source_type === "mobile_limit_request").map((r: any) => Number(r.source_id));
      const advanceIds = mine.filter((r: any) => r.source_type === "advance_request").map((r: any) => Number(r.source_id));
      const requestedByIds = Array.from(
        new Set([
          ...mine.map((r: any) => Number(r.requested_by)),
          ...relieverItems.map((la: any) => Number(la.user_id)),
          ...directLeaveItems.map((la: any) => Number(la.user_id)),
          ...clearanceItems.map((ci: any) => Number(clearanceExitById.get(Number(ci.exit_id))!.user_id))
        ])
      );

      const fetchByIds = (table: string, ids: number[], columns = "*") =>
        ids.length === 0 ? Promise.resolve([]) : queryDB(`SELECT ${columns} FROM ${table} WHERE id IN (${ids.map(() => "?").join(",")})`, ids);

      const [billClaimRows, attendanceCorrectionRows, leaveApplicationRows, assetRequisitionRows, assetRequisitionItemRows, vehicleRequisitionRows, mobileLimitRows, advanceRows, requesterRows] = await Promise.all([
        fetchByIds("bill_claims", billClaimIds),
        fetchByIds("attendance_corrections", attendanceCorrectionIds),
        fetchByIds("leave_applications", leaveApplicationIds),
        fetchByIds("asset_requisitions", assetRequisitionIds),
        // Line items (item_name/purpose/unit/quantity) — needed so the
        // approver's card can show the full itemized requisition, not just
        // the one-line asset_category summary sourceLabel already carries.
        assetRequisitionIds.length === 0
          ? Promise.resolve([])
          : queryDB(
              `SELECT * FROM asset_requisition_items WHERE requisition_id IN (${assetRequisitionIds.map(() => "?").join(",")})`,
              assetRequisitionIds
            ),
        fetchByIds("vehicle_requisitions", vehicleRequisitionIds),
        mobileLimitIds.length === 0
          ? Promise.resolve([])
          : queryDB(
              `SELECT r.*, s.phone_number FROM mobile_limit_requests r LEFT JOIN mobile_sims s ON s.id = r.sim_id WHERE r.id IN (${mobileLimitIds.map(() => "?").join(",")})`,
              mobileLimitIds
            ),
        fetchByIds("advance_requests", advanceIds),
        fetchByIds("users", requestedByIds, "id, name")
      ]);
      // attendance_corrections' project_name comes from a second lookup —
      // only for the specific projects these narrowed rows actually
      // reference, same reasoning as above.
      const projectIds: number[] = Array.from(
        new Set<number>(attendanceCorrectionRows.map((ac: any) => Number(ac.project_id)).filter((id: number) => Number.isFinite(id)))
      );
      const projects = await fetchByIds("projects", projectIds);

      const billClaimMap = new Map<number, any>(billClaimRows.map((c: any) => [Number(c.id), c]));
      const attendanceCorrectionMap = new Map<number, any>(attendanceCorrectionRows.map((c: any) => [Number(c.id), c]));
      const leaveApplicationMap = new Map<number, any>(leaveApplicationRows.map((l: any) => [Number(l.id), l]));
      const assetRequisitionMap = new Map<number, any>(assetRequisitionRows.map((r: any) => [Number(r.id), r]));
      const assetRequisitionItemsMap = new Map<number, any[]>();
      for (const it of await withEmptyInfo(queryDB, assetRequisitionItemRows, (x: any) => Number(assetRequisitionMap.get(Number(x.requisition_id))?.employee_user_id) || 0)) {
        const reqId = Number(it.requisition_id);
        if (!assetRequisitionItemsMap.has(reqId)) assetRequisitionItemsMap.set(reqId, []);
        // Items the Supervisor removed stay in the table for history but
        // aren't part of the requisition any more.
        if (it.removed_at) continue;
        assetRequisitionItemsMap.get(reqId)!.push({
          id: Number(it.id),
          item_name: it.item_name,
          purpose: it.purpose,
          unit: it.unit,
          quantity: Number(it.quantity),
          source: it.source || "requested",
          original_quantity: it.original_quantity != null ? Number(it.original_quantity) : null,
          // Items that come back empty (AssetEmpties.ts).
          ...(it.empty_word
            ? {
                empty_word: it.empty_word,
                empty_promised: Number(it.empty_promised) || 0,
                empty_reason: it.empty_reason,
                empty_via_kind: it.empty_via_kind,
                empty_via_employee_id: it.empty_via_employee_id,
                empty_via_name: it.empty_via_name,
                empty_via_mobile: it.empty_via_mobile,
                empty_strict: !!it.empty_strict,
                empty_due: it.empty_due || 0,
                empty_due_since: it.empty_due_since || null
              }
            : {})
        });
      }
      const vehicleRequisitionMap = new Map<number, any>(vehicleRequisitionRows.map((r: any) => [Number(r.id), r]));
      const mobileLimitMap = new Map<number, any>(mobileLimitRows.map((r: any) => [Number(r.id), r]));
      const advanceMap = new Map<number, any>((advanceRows || []).map((r: any) => [Number(r.id), r]));
      const projectMap = new Map<number, any>(projects.map((p: any) => [Number(p.id), p]));
      const requesterMap = new Map<number, any>(requesterRows.map((u: any) => [Number(u.id), u]));
      // Who asked, as people know them: Employee ID · Designation · Department
      // (shown big at the top of each request — it was a small grey line).
      const requesterIds = Array.from(requesterMap.keys());
      const requesterEmpRows: any[] = requesterIds.length
        ? (await queryDB(
            `SELECT e.user_id, e.employee_id, e.designation, COALESCE(d.name, e.department) AS department
             FROM all_employees e LEFT JOIN departments d ON d.id = e.department_id
             WHERE e.user_id IN (${requesterIds.map(() => "?").join(",")}) ORDER BY e.id`,
            requesterIds
          ).catch(() => [])) || []
        : [];
      const requesterInfo = new Map<number, { employee_code: string | null; designation: string | null; department: string | null }>();
      for (const e of requesterEmpRows) {
        if (!requesterInfo.has(Number(e.user_id))) requesterInfo.set(Number(e.user_id), { employee_code: e.employee_id || null, designation: e.designation || null, department: e.department || null });
      }
      // Ad-hoc: names of who asked, and whether this account may ask someone in.
      const adhocAdderIds: number[] = Array.from(new Set<number>(mine.filter((r: any) => r.adhoc_added_by).map((r: any) => Number(r.adhoc_added_by))));
      const adhocNames = new Map<number, string>(((await fetchByIds("users", adhocAdderIds, "id, name")) as any[]).map((u: any) => [Number(u.id), u.name]));
      const canAddAdhoc = await mayAddAdhoc(req.user);

      const combined = [
        ...mine.map((r: any) => {
          let sourceLabel = "";
          let sourceAmount: number | null = null;
          // Running Approved Amount (Part 6b) — if an EARLIER Layer (e.g. the
          // Department/Direct Supervisor auto-layer, step 1) already edited the
          // Approved Amount on a still-pending 'bill_claim', this carries that
          // value forward as this Layer's pre-fill instead of the full Claim
          // Amount — see updateBillClaimApprovedAmountDraft in server.ts.
          let sourceApprovedAmount: number | null = null;
          if (r.source_type === "bill_claim") {
            const uc = billClaimMap.get(Number(r.source_id));
            sourceLabel = uc ? String(uc.description || `${uc.category} claim`) : "(claim removed)";
            sourceAmount = uc ? Number(uc.amount) : null;
            sourceApprovedAmount = uc && uc.approved_amount != null ? Number(uc.approved_amount) : null;
          } else if (r.source_type === "attendance_correction") {
            const ac = attendanceCorrectionMap.get(Number(r.source_id));
            const proj = ac ? projectMap.get(Number(ac.project_id)) : null;
            sourceLabel = ac
              ? `${toDateOnlyString(ac.attendance_date)} \u2014 ${proj ? proj.project_name : "(project removed)"}`
              : "(request removed)";
          } else if (r.source_type === "leave_application") {
            const la = leaveApplicationMap.get(Number(r.source_id));
            const leaveTypeLabel = la ? (la.leave_type === "casual" ? "Casual" : la.leave_type === "sick" ? "Sick" : "Leave Without Pay") : null;
            sourceLabel = la
              ? `${leaveTypeLabel} \u2014 ${toDateOnlyString(la.start_date)} to ${toDateOnlyString(la.end_date)} (${Number(la.day_count)} day${Number(la.day_count) === 1 ? "" : "s"})`
              : "(application removed)";
          } else if (r.source_type === "asset_requisition") {
            const ar = assetRequisitionMap.get(Number(r.source_id));
            sourceLabel = ar ? `Asset Requisition \u2014 ${ar.asset_category}` : "(requisition removed)";
          } else if (r.source_type === "vehicle_requisition") {
            const vr = vehicleRequisitionMap.get(Number(r.source_id));
            sourceLabel = vr ? `Vehicle Requisition \u2014 ${vr.pickup_location} \u2192 ${vr.destination}` : "(requisition removed)";
          } else if (r.source_type === "mobile_limit_request") {
            const ml = mobileLimitMap.get(Number(r.source_id));
            sourceLabel = ml ? `${mobileLimitLabel(ml)}${ml.reason ? ` \u2014 ${ml.reason}` : ""}` : "(request removed)";
            sourceAmount = ml ? Number(ml.requested_limit) : null;
          } else if (r.source_type === "advance_request") {
            const ad = advanceMap.get(Number(r.source_id));
            sourceLabel = ad ? `${advanceLabel(ad)}${ad.reason ? ` \u2014 ${ad.reason}` : ""}` : "(request removed)";
            sourceAmount = ad ? Number(ad.total_amount) : null;
          }
          // Full requisition details for the card's "click to expand" view \u2014
          // only populated for asset_requisition (see AssetRequisitionDetails
          // in ApproveApplications.tsx); source_label above stays the
          // one-line summary every other list/notification already reads.
          let assetRequisitionDetails: any = null;
          if (r.source_type === "asset_requisition") {
            const ar = assetRequisitionMap.get(Number(r.source_id));
            if (ar) {
              assetRequisitionDetails = {
                asset_category: ar.asset_category,
                reason: ar.reason,
                urgency: ar.urgency,
                target_date: ar.target_date ? toDateOnlyString(ar.target_date) : null,
                has_attachment: !!ar.attachment_filename,
                attachment_filename: ar.attachment_filename || null,
                items: assetRequisitionItemsMap.get(Number(r.source_id)) || []
              };
            }
          }
          // Vehicle Maintainer bypass Layer (see server.ts's
          // approval_template_steps.approver_type migration comment) — true
          // only when this IS a vehicle_requisition's FINAL step and that
          // step is set to 'vehicle_maintainer'. The frontend uses this to
          // show "Assign Vehicle & Driver" instead of Approve/Reject: that
          // one action both closes this approval and confirms the ride (see
          // PUT .../approve-and-assign in VehicleManagementRoutes.ts).
          let vehicleMaintainerBypass = false;
          let assetFulfillerBypass = false;
          let conveyanceDisburserBypass = false;
          if (Number(r.current_step) >= Number(r.total_steps) && r.template_id && !r.adhoc_approver_id && !onHeadStep(r)) {
            const templateStepOrder = Number(r.current_step) - autoStepCount(r);
            const stepType = templateStepApproverType.get(`${r.template_id}:${templateStepOrder}`);
            vehicleMaintainerBypass = r.source_type === "vehicle_requisition" && stepType === "vehicle_maintainer";
            // Asset Fulfiller Layer — this approver fulfills (types what was
            // handed over) instead of Approve/Reject; see PUT
            // .../approve-and-fulfill in AssetManagementRoutes.ts.
            assetFulfillerBypass = r.source_type === "asset_requisition" && stepType === "asset_fulfiller";
            // Conveyance Disburser Layer — Approve here also pays the claim
            // out (own Bill + voucher); see performApprovalAction.
            conveyanceDisburserBypass = r.source_type === "bill_claim" && stepType === "conveyance_disburser";
          }
          return {
            id: r.id,
            source_type: r.source_type,
            source_id: r.source_id,
            source_label: sourceLabel,
            source_amount: sourceAmount,
            source_approved_amount: sourceApprovedAmount,
            requested_by: r.requested_by,
            requested_by_name: requesterMap.get(Number(r.requested_by))?.name || null,
            requested_by_info: requesterInfo.get(Number(r.requested_by)) || null,
            requested_by_code: requesterInfo.get(Number(r.requested_by))?.employee_code || null,
            requested_by_designation: requesterInfo.get(Number(r.requested_by))?.designation || null,
            requested_by_department: requesterInfo.get(Number(r.requested_by))?.department || null,
            current_step: r.current_step,
            total_steps: r.total_steps,
            // No Supervisor and no Approval Template: here only because this is a Superadmin.
            no_approver: Number(r.awaiting_approver) === 1,
            // Nobody active on its current Layer any more (reconcilePendingApprovals).
            layer_stuck: !!r.stuck_since,
            // Asked in as an ad-hoc approver: who asked, and why.
            adhoc: r.adhoc_approver_id
              ? { added_by: Number(r.adhoc_added_by) || null, added_by_name: adhocNames.get(Number(r.adhoc_added_by)) || null, note: r.adhoc_note || null }
              : null,
            // This account may ask one more person in (not on an ad-hoc row itself).
            can_add_adhoc: !r.adhoc_approver_id && Number(r.awaiting_approver) !== 1 && canAddAdhoc,
            vehicle_maintainer_bypass: vehicleMaintainerBypass,
            asset_fulfiller_bypass: assetFulfillerBypass,
            conveyance_disburser_bypass: conveyanceDisburserBypass,
            // The requester's Supervisor (auto Layer 1) may add/delete items
            // and change quantities before approving — PUT
            // /api/assets/requisitions/:id/items (AssetManagementRoutes.ts).
            can_edit_asset_items:
              r.source_type === "asset_requisition" && !!r.supervisor_step_user_id && Number(r.current_step) === 1,
            created_at: r.created_at,
            asset_requisition_details: assetRequisitionDetails,
            // A ride's purpose, date, time and duration — the one-line
            // source_label only carries the route.
            vehicle_requisition_details: (() => {
              if (r.source_type !== "vehicle_requisition") return null;
              const vr = vehicleRequisitionMap.get(Number(r.source_id));
              return vr
                ? {
                    purpose: vr.purpose || "",
                    pickup_location: vr.pickup_location,
                    destination: vr.destination,
                    ride_date: toDateOnlyString(vr.ride_date),
                    start_time: String(vr.start_time || "").slice(0, 5),
                    estimated_duration_hours: Number(vr.estimated_duration_hours),
                    // Drop & pick up: the approver sees (and can change) the trip.
                    trip_type: vr.trip_type || "round",
                    pickup_mode: vr.pickup_mode || null,
                    pickup_at: vr.pickup_at || null
                  }
                : null;
            })()
          };
        }),
        ...relieverItems.map((la: any) => {
          const leaveTypeLabel = la.leave_type === "casual" ? "Casual" : la.leave_type === "sick" ? "Sick" : "Leave Without Pay";
          return {
            id: la.id,
            source_type: "leave_reliever",
            source_id: la.id,
            source_label: `${leaveTypeLabel} \u2014 ${toDateOnlyString(la.start_date)} to ${toDateOnlyString(la.end_date)} (${Number(la.day_count)} day${Number(la.day_count) === 1 ? "" : "s"})`,
            source_amount: null,
            requested_by: la.user_id,
            requested_by_name: requesterMap.get(Number(la.user_id))?.name || null,
            requested_by_info: requesterInfo.get(Number(la.user_id)) || null,
            requested_by_code: requesterInfo.get(Number(la.user_id))?.employee_code || null,
            requested_by_designation: requesterInfo.get(Number(la.user_id))?.designation || null,
            requested_by_department: requesterInfo.get(Number(la.user_id))?.department || null,
            current_step: null,
            total_steps: null,
            created_at: la.created_at
          };
        }),
        ...directLeaveItems.map((la: any) => {
          const leaveTypeLabel = la.leave_type === "casual" ? "Casual" : la.leave_type === "sick" ? "Sick" : "Leave Without Pay";
          return {
            id: la.id,
            source_type: "leave_direct",
            source_id: la.id,
            source_label: `${leaveTypeLabel} \u2014 ${toDateOnlyString(la.start_date)} to ${toDateOnlyString(la.end_date)} (${Number(la.day_count)} day${Number(la.day_count) === 1 ? "" : "s"})`,
            source_amount: null,
            requested_by: la.user_id,
            requested_by_name: requesterMap.get(Number(la.user_id))?.name || null,
            requested_by_info: requesterInfo.get(Number(la.user_id)) || null,
            requested_by_code: requesterInfo.get(Number(la.user_id))?.employee_code || null,
            requested_by_designation: requesterInfo.get(Number(la.user_id))?.designation || null,
            requested_by_department: requesterInfo.get(Number(la.user_id))?.department || null,
            current_step: null,
            total_steps: null,
            created_at: la.created_at
          };
        }),
        ...clearanceItems.map((ci: any) => {
          const er = clearanceExitById.get(Number(ci.exit_id))!;
          return {
            id: ci.id,
            source_type: "exit_clearance",
            source_id: ci.id,
            source_label: `${ci.department} Clearance — ${ci.item_label}`,
            source_amount: null,
            requested_by: er.user_id,
            requested_by_name: requesterMap.get(Number(er.user_id))?.name || null,
            current_step: null,
            total_steps: null,
            created_at: er.created_at
          };
        })
      ];

      // HR Operations personnel actions (Promotion/Increment/Transfer…)
      // waiting on this account — their own chain lives in
      // HROperationsRoutes.ts and is decided through
      // POST /api/hr-ops/actions/:id/decision.
      (combined as any[]).push(...(await getMyHrActionApprovals(queryDB, myId)));

      // Newest request first (Approve Applications, Pending Approvals card).
      const t = (x: any) => {
        const v = new Date(x?.created_at || 0).getTime();
        return Number.isFinite(v) ? v : 0;
      };
      combined.sort((a: any, b: any) => t(b) - t(a) || Number(b.id) - Number(a.id));
      await attachTrailAndRequester(combined, mine);
      res.json(await attachClaimReview(await attachClaimRefsToMyApprovals(combined)));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Self Service -> Approve Application -> History: everything THIS account
  // has approved or rejected, newest first, with counts. Only the caller's
  // own decisions, so it needs nothing beyond sign-in — same as the queue.
  // Covers the Approval Workflow (every request type riding
  // approval_requests), HR personnel actions, Leave Applications decided
  // directly or as Reliever, and Exit clearance items.
  app.get("/api/my-approvals/history", authenticateToken, async (req: any, res) => {
    try {
      const myId = Number(req.user.id);
      const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
      const from = DATE_RE.test(String(req.query.from || "")) ? String(req.query.from) : null;
      const to = DATE_RE.test(String(req.query.to || "")) ? String(req.query.to) : null;
      const day = (v: any) => {
        if (!v) return "";
        const d = v instanceof Date ? v : new Date(v);
        return Number.isNaN(d.getTime()) ? String(v).slice(0, 10) : d.toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
      };
      // SQL lower bound for "decided on or after `from`": a day early, so a
      // decision near midnight (Dhaka vs the server clock) is never missed;
      // inRange() below is the exact check.
      const since = from ? new Date(Date.parse(`${from}T00:00:00Z`) - 2 * 864e5).toISOString().slice(0, 10) : null;
      const inRange = (at: any) => {
        const d = day(at);
        return (!from || d >= from) && (!to || d <= to);
      };
      type Row = { key: string; type: string; title: string; source_type?: string; source_id?: number; requester_id: number | null; action: "approved" | "rejected"; remarks: string | null; acted_at: string; step: number | null; amount?: number | null };
      const rows: Row[] = [];

      // 1. Approval Workflow — actions_json carries {approver_id, action, ...}.
      const reqRows: any[] =
        (await queryDB(
          `SELECT id, source_type, source_id, requested_by, actions_json FROM approval_requests
            WHERE (actions_json LIKE ? OR actions_json LIKE ?)${since ? " AND updated_at >= ?" : ""}`,
          // Every action writes the row, so updated_at is never older than
          // the decision in it.
          [`%"approver_id":${myId},%`, `%"approver_id":${myId}}%`, ...(since ? [since] : [])]
        ).catch(() => [])) || [];
      const TYPE_TITLE: Record<string, string> = {
        attendance: "Remote Attendance",
        claim: "Check In/Out",
        bill_claim: "Bill Claim",
        attendance_correction: "Timesheet Correction",
        leave_application: "Leave Application",
        asset_requisition: "Asset Requisition",
        vehicle_requisition: "Vehicle Requisition",
        mobile_limit_request: "Mobile Limit Request",
        advance_request: "Loan / Advance Request"
      };
      const idsOf = (t: string) => reqRows.filter((r) => r.source_type === t).map((r) => Number(r.source_id));
      // Only the columns the list shows — SELECT * also pulled every Bill
      // Claim's / Asset Requisition's attached file, which made this slow.
      const fetchByIds = (table: string, ids: number[], cols = "*") =>
        ids.length === 0 ? Promise.resolve([]) : queryDB(`SELECT ${cols} FROM ${table} WHERE id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => []);
      const [ucs, cls, las, ars, vrs, mls, ads] = await Promise.all([
        fetchByIds("bill_claims", idsOf("bill_claim"), "id, description, category, amount, approved_amount"),
        fetchByIds("claims", idsOf("claim"), "id, purpose"),
        fetchByIds("leave_applications", idsOf("leave_application"), "id, leave_type, start_date, end_date, day_count"),
        fetchByIds("asset_requisitions", idsOf("asset_requisition"), "id, asset_category"),
        fetchByIds("vehicle_requisitions", idsOf("vehicle_requisition"), "id, pickup_location, destination"),
        fetchByIds("mobile_limit_requests", idsOf("mobile_limit_request")),
        fetchByIds("advance_requests", idsOf("advance_request"))
      ]);
      const byId = (list: any[]) => new Map<number, any>(list.map((x: any) => [Number(x.id), x]));
      const ucMap = byId(ucs), clMap = byId(cls), laMap = byId(las), arMap = byId(ars), vrMap = byId(vrs), mlMap = byId(mls), adMap = byId(ads);
      const detailOf = (r: any): string => {
        const id = Number(r.source_id);
        if (r.source_type === "bill_claim") {
          const x = ucMap.get(id);
          return x ? `${x.description || x.category} · ৳${Number(x.approved_amount ?? x.amount).toLocaleString("en-US")}` : "";
        }
        if (r.source_type === "claim") return clMap.get(id)?.purpose || "";
        if (r.source_type === "leave_application") {
          const x = laMap.get(id);
          return x ? `${x.leave_type} · ${day(x.start_date)} to ${day(x.end_date)} (${Number(x.day_count)} day${Number(x.day_count) === 1 ? "" : "s"})` : "";
        }
        if (r.source_type === "asset_requisition") return arMap.get(id)?.asset_category || "";
        if (r.source_type === "vehicle_requisition") {
          const x = vrMap.get(id);
          return x ? `${x.pickup_location} → ${x.destination}` : "";
        }
        if (r.source_type === "mobile_limit_request") {
          const x = mlMap.get(id);
          return x ? mobileLimitLabel(x) : "";
        }
        if (r.source_type === "advance_request") {
          const x = adMap.get(id);
          return x ? advanceLabel(x) : "";
        }
        return "";
      };
      for (const r of reqRows) {
        let actions: any[] = [];
        try {
          actions = JSON.parse(r.actions_json || "[]");
        } catch {
          actions = [];
        }
        actions.forEach((a: any, n: number) => {
          if (Number(a.approver_id) !== myId || (a.action !== "approved" && a.action !== "rejected") || !inRange(a.acted_at)) return;
          const detail = detailOf(r);
          // A Bill Claim's amount, for the "Bill Claims approved ৳…" total.
          const bc = r.source_type === "bill_claim" ? ucMap.get(Number(r.source_id)) : null;
          rows.push({
            key: `ar-${r.id}-${n}`,
            source_type: r.source_type,
            source_id: Number(r.source_id),
            type: TYPE_TITLE[r.source_type] || r.source_type,
            title: detail,
            amount: bc ? Number(bc.approved_amount ?? bc.amount) || 0 : null,
            requester_id: Number(r.requested_by) || null,
            action: a.action,
            remarks: a.remarks || null,
            acted_at: a.acted_at,
            step: Number(a.step_order) || null
          });
        });
      }

      // 2. HR personnel actions — history_json carries {action, by, at, step}.
      const hrRows: any[] =
        (await queryDB(
          `SELECT id, employee_id, action_type, effective_date, history_json FROM hr_actions
            WHERE (history_json LIKE ? OR history_json LIKE ?)${since ? " AND updated_at >= ?" : ""}`,
          [`%"by":${myId},%`, `%"by":${myId}}%`, ...(since ? [since] : [])]
        ).catch(() => [])) || [];
      if (hrRows.length) {
        const empIds = Array.from(new Set(hrRows.map((a) => Number(a.employee_id))));
        const emps = byId(await fetchByIds("all_employees", empIds, "id, name, user_id"));
        for (const a of hrRows) {
          let hist: any[] = [];
          try {
            hist = JSON.parse(a.history_json || "[]");
          } catch {
            hist = [];
          }
          hist.forEach((h: any, n: number) => {
            if (Number(h.by) !== myId || (h.action !== "approved" && h.action !== "rejected") || !inRange(h.at)) return;
            const emp = emps.get(Number(a.employee_id));
            rows.push({
              key: `hr-${a.id}-${n}`,
              source_type: "hr_action",
              source_id: Number(a.id),
              type: "HR Action",
              title: `${String(a.action_type).replace(/_/g, " ")}${emp ? ` · ${emp.name}` : ""} · from ${day(a.effective_date)}`,
              requester_id: emp?.user_id ? Number(emp.user_id) : null,
              action: h.action,
              remarks: h.remarks || null,
              acted_at: h.at,
              step: Number(h.step) || null
            });
          });
        }
      }

      // 3. Leave Applications decided directly (no Approval Workflow) or as Reliever.
      const viaWorkflow = new Set(reqRows.filter((r) => r.source_type === "leave_application").map((r) => Number(r.source_id)));
      const direct: any[] =
        (await queryDB(
          `SELECT id, user_id, leave_type, start_date, end_date, day_count, status, remarks, decided_by, decided_at FROM leave_applications
            WHERE decided_by = ? AND status IN ('approved', 'rejected')${since ? " AND decided_at >= ?" : ""}`,
          [myId, ...(since ? [since] : [])]
        ).catch(() => [])) || [];
      for (const la of direct) {
        if (viaWorkflow.has(Number(la.id)) || Number(la.decided_by) !== myId || !inRange(la.decided_at)) continue;
        rows.push({
          key: `la-${la.id}`,
          source_type: "leave_application",
          source_id: Number(la.id),
          type: "Leave Application",
          title: `${la.leave_type} · ${day(la.start_date)} to ${day(la.end_date)} (${Number(la.day_count)} day${Number(la.day_count) === 1 ? "" : "s"})`,
          requester_id: Number(la.user_id),
          action: la.status,
          remarks: la.remarks || null,
          acted_at: la.decided_at,
          step: null
        });
      }
      const relieved: any[] =
        (await queryDB(
          `SELECT id, user_id, leave_type, start_date, end_date, reliever_id, reliever_status, reliever_remarks, reliever_decided_at, created_at FROM leave_applications
            WHERE reliever_id = ? AND reliever_status IN ('approved', 'rejected')${since ? " AND COALESCE(reliever_decided_at, created_at) >= ?" : ""}`,
          [myId, ...(since ? [since] : [])]
        ).catch(() => [])) || [];
      for (const la of relieved) {
        if (Number(la.reliever_id) !== myId) continue;
        const at = la.reliever_decided_at || la.created_at;
        if (!inRange(at)) continue;
        rows.push({
          key: `lr-${la.id}`,
          source_type: "leave_application",
          source_id: Number(la.id),
          type: "Leave (as Reliever)",
          title: `${la.leave_type} · ${day(la.start_date)} to ${day(la.end_date)}`,
          requester_id: Number(la.user_id),
          action: la.reliever_status,
          remarks: la.reliever_remarks || null,
          acted_at: at,
          step: null
        });
      }

      // 4. Exit clearance items this account cleared.
      const cleared: any[] =
        (await queryDB(`SELECT * FROM exit_clearance_items WHERE cleared_by = ?${since ? " AND cleared_at >= ?" : ""}`, [myId, ...(since ? [since] : [])]).catch(() => [])) || [];
      if (cleared.length) {
        const exits = byId(await fetchByIds("exit_requests", Array.from(new Set(cleared.map((c) => Number(c.exit_id)))), "id, exit_type, user_id"));
        for (const c of cleared) {
          if (Number(c.cleared_by) !== myId || !Number(c.is_cleared) || !inRange(c.cleared_at)) continue;
          const ex = exits.get(Number(c.exit_id));
          rows.push({
            key: `ec-${c.id}`,
            source_type: "exit_clearance",
            source_id: Number(c.id),
            type: "Exit Clearance",
            title: `${c.department}${c.item_label ? ` — ${c.item_label}` : ""}${ex ? ` · ${ex.exit_type}` : ""}`,
            requester_id: ex ? Number(ex.user_id) : null,
            action: "approved",
            remarks: c.remarks || null,
            acted_at: c.cleared_at,
            step: null
          });
        }
      }

      const requesterIds = Array.from(new Set(rows.map((r) => r.requester_id).filter((x): x is number => !!x)));
      const names = byId(await fetchByIds("users", requesterIds, "id, name"));
      // Who asked, the way people know them: Employee ID, designation and
      // Department from their Employee record (the History's Employee /
      // Department filters and columns).
      const empOf = new Map<number, any>();
      if (requesterIds.length) {
        const emps: any[] =
          (await queryDB(
            `SELECT user_id, employee_id, designation, department FROM all_employees WHERE user_id IN (${requesterIds.map(() => "?").join(",")}) ORDER BY is_active ASC`,
            requesterIds
          ).catch(() => [])) || [];
        for (const e of emps) empOf.set(Number(e.user_id), e); // the active record wins (last)
      }
      const items = rows
        .map((r) => {
          const e = r.requester_id ? empOf.get(r.requester_id) : null;
          return {
            ...r,
            requested_by_name: r.requester_id ? names.get(r.requester_id)?.name || null : null,
            requested_by_code: e?.employee_id || null,
            requested_by_designation: e?.designation || null,
            requested_by_department: e?.department || null
          };
        })
        .sort((a, b) => new Date(b.acted_at).getTime() - new Date(a.acted_at).getTime());
      const byType: Record<string, { approved: number; rejected: number }> = {};
      for (const r of items) {
        byType[r.type] ||= { approved: 0, rejected: 0 };
        byType[r.type][r.action]++;
      }
      res.json({
        summary: {
          total: items.length,
          approved: items.filter((r) => r.action === "approved").length,
          rejected: items.filter((r) => r.action === "rejected").length,
          by_type: byType
        },
        items
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to load your approval history." });
    }
  });

  // Approve/Reject a request from the personal queue — same underlying
  // performApprovalAction as the Admin Panel's version, just without the
  // Admin Panel module gate. Still 403s if the caller isn't actually one of
  // the current step's approvers.
  // GET /api/disbursement/awaiting-claims — Admin Panel -> Disbursement:
  // Bill Claims that every approver has passed and that now wait
  // on a "Conveyance Disburser (Pay Out)" Layer. They have no Bill yet (the
  // Disburse action makes one and pays it), so they are listed here as
  // Pending beside the Bills. can_disburse: this account is one of that
  // Layer's people (or the Superadmin) — they pay it out from here or from
  // Approve Application (POST /api/my-approvals/:id/act); everyone else
  // with Disbursement sees who it waits on.
  app.get("/api/disbursement/awaiting-claims", authenticateToken, requireAdmin, requireModuleLayer("disbursement", "read"), async (req: any, res) => {
    try {
      const requests: any[] = (await queryDB("SELECT * FROM approval_requests WHERE source_type = 'bill_claim' AND status = 'pending'")) || [];
      const out: any[] = [];
      const branchIdx = await loadBranchIndex(queryDB);
      for (const r of requests) {
        if (!(await isConveyanceDisburserStep(r).catch(() => false))) continue;
        const uc: any = ((await queryDB("SELECT * FROM bill_claims WHERE id = ?", [Number(r.source_id)])) || [])[0];
        if (!uc || uc.status !== "pending") continue;
        const people = await getCurrentStepApprovers(r).catch(() => [] as { user_id: number; user_name: string | null }[]);
        const owner: any = ((await queryDB("SELECT u.name, e.employee_id AS employee_code, e.designation, e.department, e.branch, e.branch_id, e.division FROM users u LEFT JOIN all_employees e ON e.user_id = u.id WHERE u.id = ? LIMIT 1", [Number(uc.user_id)])) || [])[0] || {};
        // Head Office / Project of the claimant (Branch type), for the filter.
        const where = placeOf(owner, branchIdx);
        // When it came to the payer: the Layer before approved it (its last
        // Approve in the request's trail), and who that was.
        let lastApprove: any = null;
        try {
          const trail = JSON.parse(r.actions_json || "[]");
          if (Array.isArray(trail)) for (const a of trail) if (a?.action === "approved") lastApprove = a;
        } catch {
          lastApprove = null;
        }
        out.push({
          approval_id: Number(r.id),
          bill_claim_id: Number(uc.id),
          bill_claim_ref: uc.ref_no || null,
          user_id: Number(uc.user_id),
          user_name: owner.name || null,
          employee_code: owner.employee_code || "",
          designation: owner.designation || "",
          department: owner.department || "",
          claim_date: toDateOnlyString(uc.claim_date),
          category: uc.category || "",
          description: uc.description || "",
          amount: Number(uc.amount),
          approved_amount: uc.approved_amount != null ? Number(uc.approved_amount) : Number(uc.amount),
          waiting_on: people.map((p) => p.user_name).filter(Boolean),
          can_disburse: req.user.role === "superadmin" || people.some((p) => Number(p.user_id) === Number(req.user.id)),
          since: r.updated_at || r.created_at || null,
          arrived_at: lastApprove?.acted_at || r.updated_at || r.created_at || null,
          arrived_from: lastApprove?.approver_name || null,
          // Read like the Branch filter of the bill lists: the written name, else by id.
          branch: String(owner.branch || "").trim() || where.branch || "",
          place: where.kind === "Project" ? "project" : where.kind === "Head Office" ? "head_office" : "none"
        });
      }
      out.sort((a, b) => a.approval_id - b.approval_id);
      res.json(out);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/my-approvals/:id/act", authenticateToken, async (req: any, res) => {
    try {
      const { id } = req.params;
      const { action, claimOpts } = parseActBody(req.body);
      if (action !== "approved" && action !== "rejected" && action !== "returned") {
        return res.status(400).json({ error: "action must be 'approved', 'rejected' or 'returned'." });
      }
      const remarks = typeof req.body?.remarks === "string" ? req.body.remarks.trim().slice(0, 1000) || null : null;
      const billId = req.body?.bill_id ? Number(req.body.bill_id) : null;
      // Approved Amount — only meaningful for a 'bill_claim' Approve; ignored
      // otherwise. Lets the approver approve for less than the Claim Amount,
      // same as the Admin Panel's Approvals tab.
      const approvedAmount = req.body?.approved_amount != null && req.body.approved_amount !== "" ? Number(req.body.approved_amount) : null;

      const voucherNo = typeof req.body?.voucher_no === "string" ? req.body.voucher_no : null;
      const { status, current_step, billInfo } = await performApprovalAction(Number(id), req.user, action, remarks, billId, approvedAmount, voucherNo, claimOpts);
      if (action === "approved") await notifyNextStepApprovers(Number(id), status, req.user.name);
      // The next Layer may have nobody active on it.
      if (status === "pending") await reconcilePendingApprovals(Number(id)).catch(() => 0);
      res.json({ success: true, status, current_step, ...billInfo });
    } catch (err: any) {
      res.status(Number.isInteger(err?.statusCode) ? err.statusCode : 500).json({ error: err.message });
    }
  });

  // ==========================================================================
  // Approval Workflow TEMPLATES — Admin Panel APIs (Dynamic Approval Engine,
  // Part 2 of 5). This is a SEPARATE system from the old single-global-chain
  // above (approval_chain_steps/approval_requests) — see the long design
  // comment above approval_templates in initDB(). Superadmin builds/edits/
  // deletes Templates here; Part 3 is what actually reads them to route a
  // freshly-submitted Conveyance/Leave/Timesheet request.
  //
  // NOTE: unlike the old chain's PUT /api/approvals/chain (which only allows
  // 'admin'/'superadmin' accounts as approvers), a Template step's approvers
  // may be ANY user account regardless of role — see Part 4's "role='user'
  // can be an approver" requirement. That loosening is intentional here, not
  // an oversight.
  // ==========================================================================

  // Loads one Template's ordered steps, each with its approver list —
  // shared by the detail route below and (in Part 3) the engine that builds
  // a request's approval chain from a Template.
  async function getTemplateWithSteps(templateId: number) {
    const templates = await queryDB("SELECT * FROM approval_templates WHERE id = ?", [templateId]);
    if (templates.length === 0) return null;
    const template = templates[0];
    const steps = await queryDB("SELECT * FROM approval_template_steps WHERE template_id = ? ORDER BY step_order ASC", [templateId]);
    const approverRows = await queryDB(
      `SELECT sa.*, u.name AS user_name
       FROM approval_template_step_approvers sa
       JOIN approval_template_steps s ON s.id = sa.step_id
       LEFT JOIN users u ON u.id = sa.user_id
       WHERE s.template_id = ?
       ORDER BY sa.id ASC`,
      [templateId]
    );
    const approversByStep = new Map<number, any[]>();
    for (const a of approverRows) {
      const key = Number(a.step_id);
      if (!approversByStep.has(key)) approversByStep.set(key, []);
      approversByStep.get(key)!.push({ id: a.id, step_id: a.step_id, user_id: a.user_id, user_name: a.user_name });
    }
    return {
      ...template,
      is_default: !!Number(template.is_default),
      is_active: !!Number(template.is_active),
      skip_auto_supervisor: !!Number(template.skip_auto_supervisor),
      steps: steps.map((s: any) => ({
        ...s,
        approver_type:
          ["admin", "vehicle_maintainer", "asset_fulfiller", "conveyance_disburser"].includes(s.approver_type) ? s.approver_type : "employee",
        approvers: approversByStep.get(Number(s.id)) || []
      }))
    };
  }

  // Validates the `steps` array a Template create/update request sends:
  // [{ approver_user_ids: number[], approver_type?: 'employee'|'admin' }, ...],
  // step_order assigned by array position (index + 1). approver_type is a
  // UI label/filter only (Part 6, "Approver Type" dropdown) — it doesn't
  // change how a step is cleared, so it isn't cross-checked against the
  // approver_user_ids' actual roles here. Returns a cleaned copy, or throws
  // with a message safe to send straight back to the client.
  async function validateTemplateSteps(
    steps: any,
    requestType: string
  ): Promise<{ approver_user_ids: number[]; approver_type: "employee" | "admin" | "vehicle_maintainer" | "asset_fulfiller" | "conveyance_disburser"; label: string | null }[]> {
    if (!Array.isArray(steps) || steps.length === 0) {
      throw new Error("A template needs at least one Layer/Step.");
    }
    const allUsers = await queryDB("SELECT * FROM users");
    const validUserIds = new Set<number>(allUsers.map((u: any) => Number(u.id)));
    const cleaned: { approver_user_ids: number[]; approver_type: "employee" | "admin" | "vehicle_maintainer" | "asset_fulfiller" | "conveyance_disburser"; label: string | null }[] = [];
    steps.forEach((step: any, idx: number) => {
      const ids: number[] = Array.isArray(step?.approver_user_ids) ? step.approver_user_ids.map((v: any) => Number(v)).filter((v: number) => Number.isFinite(v)) : [];
      const uniqueIds: number[] = Array.from(new Set(ids));
      if (uniqueIds.length === 0) {
        throw new Error(`Layer ${idx + 1} needs at least one approver.`);
      }
      for (const uid of uniqueIds) {
        if (!validUserIds.has(uid)) throw new Error(`Layer ${idx + 1}: user #${uid} not found.`);
      }
      // 'vehicle_maintainer' only makes sense on a Vehicle Requisition
      // template's LAST Layer (see PUT .../approve-and-assign in
      // VehicleManagementRoutes.ts — it only fires once the chain's final
      // step is reached), so it's rejected everywhere else instead of
      // silently downgrading to 'employee' and confusing whoever picked it.
      let approverType: "employee" | "admin" | "vehicle_maintainer" | "asset_fulfiller" | "conveyance_disburser" = step?.approver_type === "admin" ? "admin" : "employee";
      if (step?.approver_type === "vehicle_maintainer") {
        if (requestType !== "vehicle") {
          throw new Error(`Layer ${idx + 1}: "Vehicle Maintainer" is only available for Vehicle Requisition templates.`);
        }
        if (idx !== steps.length - 1) {
          throw new Error(`Layer ${idx + 1}: "Vehicle Maintainer" can only be used on the last Layer.`);
        }
        approverType = "vehicle_maintainer";
      }
      // Asset Requisition counterpart — the last Layer's approver fulfills
      // and hands over the items instead of approving.
      if (step?.approver_type === "asset_fulfiller") {
        if (requestType !== "asset") {
          throw new Error(`Layer ${idx + 1}: "Asset Fulfiller" is only available for Asset Requisition templates.`);
        }
        if (idx !== steps.length - 1) {
          throw new Error(`Layer ${idx + 1}: "Asset Fulfiller" can only be used on the last Layer.`);
        }
        approverType = "asset_fulfiller";
      }
      // Conveyance counterpart — the last Layer's approver pays the claim out
      // (Bill + voucher) as they approve it.
      if (step?.approver_type === "conveyance_disburser") {
        if (requestType !== "bill_claim") {
          throw new Error(`Layer ${idx + 1}: "Conveyance Disburser" is only available for Conveyance templates.`);
        }
        if (idx !== steps.length - 1) {
          throw new Error(`Layer ${idx + 1}: "Conveyance Disburser" can only be used on the last Layer.`);
        }
        approverType = "conveyance_disburser";
      }
      // Custom Layer name — travels with THIS step's approvers regardless of
      // where it ends up after a drag/reorder, instead of the position-based
      // fallback name (see server.ts's approval_template_steps.label
      // migration comment). Empty/whitespace-only clears back to the
      // fallback, same as leaving it blank on create.
      const label = step?.label != null && String(step.label).trim() ? String(step.label).trim().slice(0, 100) : null;
      cleaned.push({ approver_user_ids: uniqueIds, approver_type: approverType, label });
    });
    return cleaned;
  }

  // Anyone placed on a 'vehicle_maintainer' Layer needs the matching module
  // grant too (the Vehicle Maintainer screens and bypass routes check it), so
  // picking them in the Template is enough — no separate Module Access step.
  async function grantVehicleMaintainerAccess(steps: { approver_user_ids: number[]; approver_type: string }[]) {
    const userIds = new Set<number>();
    for (const step of steps) {
      if (step.approver_type === "vehicle_maintainer") step.approver_user_ids.forEach((uid) => userIds.add(uid));
    }
    for (const uid of userIds) {
      const existing = await queryDB("SELECT module_key FROM admin_module_permissions WHERE user_id = ? AND company_id = ?", [uid, activeCompanyId()]);
      if (!existing.some((r: any) => r.module_key === "vehicle_maintainer")) {
        await queryDB("INSERT INTO admin_module_permissions (user_id, module_key, company_id) VALUES (?, ?, ?)", [uid, "vehicle_maintainer", activeCompanyId()]);
      }
    }
  }

  // Every Template, newest-first, with a step_count so the list screen doesn't
  // need a second call per row. Optional ?request_type= filter for the
  // "New Assignment" screen's template picker.
  app.get("/api/approval-templates", authenticateToken, requireAdmin, requireModule("approvals"), async (req: any, res) => {
    try {
      const requestType = req.query?.request_type ? String(req.query.request_type) : null;
      const templates = await queryDB(
        requestType ? "SELECT * FROM approval_templates WHERE request_type = ? ORDER BY name ASC" : "SELECT * FROM approval_templates ORDER BY request_type ASC, name ASC",
        requestType ? [requestType] : []
      );
      const stepCounts = await queryDB("SELECT template_id, COUNT(*) AS cnt FROM approval_template_steps GROUP BY template_id");
      const countByTemplate = new Map<number, number>(stepCounts.map((r: any) => [Number(r.template_id), Number(r.cnt)]));
      // ?with=chain (the Templates list): each template's Layers with who
      // approves, and how many accounts it covers — its own assignments, plus
      // everyone with no pick for that type when it is the default.
      if (req.query?.with === "chain") {
        const ids = templates.map((t: any) => Number(t.id));
        const steps: any[] = ids.length
          ? (await queryDB(`SELECT * FROM approval_template_steps WHERE template_id IN (${ids.map(() => "?").join(",")}) ORDER BY step_order ASC`, ids)) || []
          : [];
        const approvers: any[] = steps.length
          ? (await queryDB(
              `SELECT sa.step_id, u.name AS user_name FROM approval_template_step_approvers sa LEFT JOIN users u ON u.id = sa.user_id WHERE sa.step_id IN (${steps.map(() => "?").join(",")}) ORDER BY sa.id ASC`,
              steps.map((x) => x.id)
            )) || []
          : [];
        const namesByStep = new Map<number, string[]>();
        for (const a of approvers) namesByStep.set(Number(a.step_id), [...(namesByStep.get(Number(a.step_id)) || []), a.user_name || "Unknown"]);
        const assigned: any[] = (await queryDB("SELECT request_type, template_id, COUNT(*) AS cnt FROM employee_template_assignments GROUP BY request_type, template_id")) || [];
        // Who each template covers: own picks, then the team's, then the default.
        const accounts: number[] = ((await queryDB("SELECT id FROM users")) || []).map((u: any) => Number(u.id));
        const picks: any[] = (await queryDB("SELECT employee_user_id, request_type FROM employee_template_assignments")) || [];
        const teamRows = (await teamTemplateRows(queryDB)).filter((x) => x.is_active === 1);
        const viaTeam = new Map<number, number>(); // template -> accounts through their team
        const teamsOf = new Map<number, number>(); // template -> teams
        const viaTeamByType = new Map<string, number>();
        if (teamRows.length) {
          const { byUser } = await loadTeamMap(queryDB);
          const picked = new Set(picks.map((p) => `${p.request_type}:${Number(p.employee_user_id)}`));
          for (const tr of teamRows) {
            const n = accounts.filter((id) => byUser.get(id)?.id === tr.team_id && !picked.has(`${tr.request_type}:${id}`)).length;
            viaTeam.set(tr.template_id, (viaTeam.get(tr.template_id) || 0) + n);
            teamsOf.set(tr.template_id, (teamsOf.get(tr.template_id) || 0) + 1);
            viaTeamByType.set(tr.request_type, (viaTeamByType.get(tr.request_type) || 0) + n);
          }
        }
        const assignedOf = (id: number) => Number(assigned.find((r) => Number(r.template_id) === id)?.cnt || 0);
        const pickedFor = (type: string) => assigned.filter((r) => r.request_type === type).reduce((n, r) => n + Number(r.cnt), 0);
        return res.json(
          templates.map((t: any) => {
            const own = steps.filter((x) => Number(x.template_id) === Number(t.id));
            const isDefault = !!Number(t.is_default);
            return {
              ...t,
              is_default: isDefault,
              is_active: !!Number(t.is_active),
              step_count: own.length,
              // Layer 1 is the employee's own Supervisor unless the template says otherwise.
              uses_supervisor: !Number(t.skip_auto_supervisor),
              chain: own.map((x) => ({ step_order: Number(x.step_order), label: x.label || null, approver_type: x.approver_type, approvers: namesByStep.get(Number(x.id)) || [] })),
              employee_count:
                assignedOf(Number(t.id)) +
                (viaTeam.get(Number(t.id)) || 0) +
                (isDefault && Number(t.is_active) ? Math.max(0, accounts.length - pickedFor(t.request_type) - (viaTeamByType.get(t.request_type) || 0)) : 0),
              team_count: teamsOf.get(Number(t.id)) || 0
            };
          })
        );
      }
      res.json(
        templates.map((t: any) => ({
          ...t,
          is_default: !!Number(t.is_default),
          is_active: !!Number(t.is_active),
          step_count: countByTemplate.get(Number(t.id)) || 0
        }))
      );
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Full detail — name/flags plus every ordered step and its approvers — for
  // the Template edit screen.
  app.get("/api/approval-templates/:id", authenticateToken, requireAdmin, requireModule("approvals"), async (req: any, res) => {
    try {
      const template = await getTemplateWithSteps(Number(req.params.id));
      if (!template) return res.status(404).json({ error: "Template not found." });
      res.json(template);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Creates a Template plus its ordered steps/approvers in one call — the
  // Template edit screen always submits the whole thing at once, never a step
  // at a time. Superadmin-only.
  app.post("/api/approval-templates", authenticateToken, requireSuperAdmin, async (req: any, res) => {
    try {
      const name = req.body?.name ? String(req.body.name).trim() : "";
      const requestType = req.body?.request_type;
      const isDefault = !!req.body?.is_default;
      const isActive = req.body?.is_active === false ? false : true;
      // Approver Type override for Layer 1 (see server.ts's createTemplateApprovalRequest) —
      // true only when the editor's Layer 1 was explicitly set to Employee/Admin
      // instead of left as the default virtual Supervisor position.
      const skipAutoSupervisor = !!req.body?.skip_auto_supervisor;
      if (!name) return res.status(400).json({ error: "Template name is required." });
      if (!["bill_claim", "leave", "timesheet", "asset", "vehicle", "mobile", "loan"].includes(requestType)) {
        return res.status(400).json({ error: "request_type must be one of conveyance, leave, timesheet, asset, vehicle, mobile." });
      }
      const steps = await validateTemplateSteps(req.body?.steps, requestType);

      if (isDefault) {
        // At most one default per request_type — enforced here, not in the DB
        // (see the comment on approval_templates.is_default in initDB()).
        await queryDB("UPDATE approval_templates SET is_default = 0 WHERE request_type = ?", [requestType]);
      }

      const result = await queryDB(
        "INSERT INTO approval_templates (name, request_type, is_default, is_active, created_by, skip_auto_supervisor) VALUES (?, ?, ?, ?, ?, ?)",
        [name, requestType, isDefault ? 1 : 0, isActive ? 1 : 0, req.user.id, skipAutoSupervisor ? 1 : 0]
      );
      const templateId = result.insertId;

      for (let i = 0; i < steps.length; i++) {
        const stepResult = await queryDB("INSERT INTO approval_template_steps (template_id, step_order, approver_type, label) VALUES (?, ?, ?, ?)", [
          templateId,
          i + 1,
          steps[i].approver_type,
          steps[i].label
        ]);
        const stepId = stepResult.insertId;
        for (const uid of steps[i].approver_user_ids) {
          await queryDB("INSERT INTO approval_template_step_approvers (step_id, user_id) VALUES (?, ?)", [stepId, uid]);
        }
      }

      await grantVehicleMaintainerAccess(steps);
      res.status(201).json(await getTemplateWithSteps(templateId));
    } catch (err: any) {
      res.status(err.message?.includes("not found") || err.message?.includes("needs at least") || /^Layer \d+/.test(err.message || "") ? 400 : 500).json({ error: err.message });
    }
  });

  // Replaces a Template's name/flags AND its entire step/approver list
  // wholesale (delete-and-reinsert, same pattern as PUT /api/notices/:id's
  // target list) — the edit form always submits the full intended shape, not
  // a diff. Superadmin-only. request_type can't be changed once ANY employee
  // is assigned this template — that would silently point their
  // Conveyance/Leave/Timesheet request at the wrong flow's chain.
  app.put("/api/approval-templates/:id", authenticateToken, requireSuperAdmin, async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const existingRows = await queryDB("SELECT * FROM approval_templates WHERE id = ?", [id]);
      if (existingRows.length === 0) return res.status(404).json({ error: "Template not found." });
      const existing = existingRows[0];

      const name = req.body?.name ? String(req.body.name).trim() : "";
      const requestType = req.body?.request_type;
      const isDefault = !!req.body?.is_default;
      const isActive = req.body?.is_active === false ? false : true;
      const skipAutoSupervisor = !!req.body?.skip_auto_supervisor;
      if (!name) return res.status(400).json({ error: "Template name is required." });
      if (!["bill_claim", "leave", "timesheet", "asset", "vehicle", "mobile", "loan"].includes(requestType)) {
        return res.status(400).json({ error: "request_type must be one of conveyance, leave, timesheet, asset, vehicle, mobile." });
      }
      if (requestType !== existing.request_type) {
        const assignedCount = await queryDB("SELECT COUNT(*) AS cnt FROM employee_template_assignments WHERE template_id = ?", [id]);
        if (Number(assignedCount[0]?.cnt || 0) > 0) {
          return res.status(400).json({ error: "This template is assigned to one or more employees — create a new template instead of changing its Request Type." });
        }
        if (await teamsUsingTemplate(queryDB, id)) {
          return res.status(400).json({ error: "This template is set for one or more teams — create a new template instead of changing its Request Type." });
        }
      }
      const steps = await validateTemplateSteps(req.body?.steps, requestType);

      if (isDefault) {
        await queryDB("UPDATE approval_templates SET is_default = 0 WHERE request_type = ? AND id <> ?", [requestType, id]);
      }

      await queryDB("UPDATE approval_templates SET name = ?, request_type = ?, is_default = ?, is_active = ?, skip_auto_supervisor = ? WHERE id = ?", [
        name,
        requestType,
        isDefault ? 1 : 0,
        isActive ? 1 : 0,
        skipAutoSupervisor ? 1 : 0,
        id
      ]);

      // Who was on each Layer before, so people newly added are told about the
      // requests already waiting on their Layer (below).
      const before: any[] =
        (await queryDB(
          `SELECT s.step_order, sa.user_id FROM approval_template_steps s JOIN approval_template_step_approvers sa ON sa.step_id = s.id WHERE s.template_id = ?`,
          [id]
        ).catch(() => [])) || [];
      // Replace the step/approver tree wholesale — ON DELETE CASCADE on
      // approval_template_step_approvers.step_id takes the approver rows with it.
      await queryDB("DELETE FROM approval_template_steps WHERE template_id = ?", [id]);
      for (let i = 0; i < steps.length; i++) {
        const stepResult = await queryDB("INSERT INTO approval_template_steps (template_id, step_order, approver_type, label) VALUES (?, ?, ?, ?)", [
          id,
          i + 1,
          steps[i].approver_type,
          steps[i].label
        ]);
        const stepId = stepResult.insertId;
        for (const uid of steps[i].approver_user_ids) {
          await queryDB("INSERT INTO approval_template_step_approvers (step_id, user_id) VALUES (?, ?)", [stepId, uid]);
        }
      }

      await grantVehicleMaintainerAccess(steps);
      await alertNewLayerApprovers(id, before, steps).catch(() => {});
      res.json(await getTemplateWithSteps(id));
    } catch (err: any) {
      res.status(err.message?.includes("not found") || err.message?.includes("needs at least") || /^Layer \d+/.test(err.message || "") ? 400 : 500).json({ error: err.message });
    }
  });

  // After a Template edit: anyone newly put on a Layer hears about the
  // requests already waiting on that Layer; then every pending request is
  // re-checked (a Layer that had nobody active may have someone now).
  async function alertNewLayerApprovers(templateId: number, before: any[], steps: { approver_user_ids: number[] }[]) {
    const had = new Map<number, Set<number>>();
    for (const b of before) {
      const k = Number(b.step_order);
      if (!had.has(k)) had.set(k, new Set());
      had.get(k)!.add(Number(b.user_id));
    }
    const pending: any[] =
      (await queryDB(
        "SELECT * FROM approval_requests WHERE status = 'pending' AND template_id = ? AND COALESCE(awaiting_approver, 0) = 0 AND adhoc_approver_id IS NULL AND stuck_since IS NULL",
        [templateId]
      ).catch(() => [])) || [];
    const names = new Map<number, string>();
    for (const r of pending) {
      const hasSup = !!r.supervisor_step_user_id;
      if (hasSup && Number(r.current_step) === 1) continue;
      if (onHeadStep(r)) continue;
      const order = Number(r.current_step) - autoStepCount(r);
      const now = steps[order - 1]?.approver_user_ids || [];
      const added = now.map(Number).filter((u) => !had.get(order)?.has(u) && u !== Number(r.requested_by));
      if (!added.length) continue;
      const mapping = SOURCE_TYPE_ALERT[r.source_type];
      if (!names.has(Number(r.requested_by))) {
        const u: any[] = (await queryDB("SELECT name FROM users WHERE id = ?", [r.requested_by]).catch(() => [])) || [];
        names.set(Number(r.requested_by), u[0]?.name || "An employee");
      }
      for (const uid of added) {
        await createAlert(queryDB, {
          userId: uid,
          type: mapping?.type || "hr_action",
          title: "Approval waiting on you",
          message: `You were added to Layer ${r.current_step} — ${names.get(Number(r.requested_by))}'s ${mapping?.label || "request"} is already waiting there.`,
          relatedType: r.source_type,
          relatedId: Number(r.source_id)
        }).catch(() => {});
      }
    }
    await reconcilePendingApprovals().catch(() => 0);
  }

  // Deletes a Template outright. Blocked (400, not a silent cascade) whenever
  // it's still in active use — either as a request_type's default fallback, or
  // explicitly assigned to one or more employees — since
  // employee_template_assignments.template_id is ON DELETE CASCADE and would
  // otherwise quietly strip those employees' routing without telling anyone.
  app.delete("/api/approval-templates/:id", authenticateToken, requireSuperAdmin, async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const rows = await queryDB("SELECT * FROM approval_templates WHERE id = ?", [id]);
      if (rows.length === 0) return res.status(404).json({ error: "Template not found." });
      const template = rows[0];
      if (Number(template.is_default)) {
        return res.status(400).json({ error: "This is the default template for its Request Type — make another template the default first." });
      }
      const assignedCount = await queryDB("SELECT COUNT(*) AS cnt FROM employee_template_assignments WHERE template_id = ?", [id]);
      if (Number(assignedCount[0]?.cnt || 0) > 0) {
        return res.status(400).json({ error: `${assignedCount[0].cnt} employee(s) are assigned this template — reassign them first.` });
      }
      const teamsOn = await teamsUsingTemplate(queryDB, id);
      if (teamsOn > 0) {
        return res.status(400).json({ error: `${teamsOn} team(s) are set to this template (Assign to Teams) — give them another one first.` });
      }
      await queryDB("DELETE FROM approval_templates WHERE id = ?", [id]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Makes this Template the default (company-wide fallback) for its
  // request_type, unsetting whichever one held that spot before. Pass
  // { is_default: false } to just unset this one without picking a new default.
  app.put("/api/approval-templates/:id/default", authenticateToken, requireSuperAdmin, async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const rows = await queryDB("SELECT * FROM approval_templates WHERE id = ?", [id]);
      if (rows.length === 0) return res.status(404).json({ error: "Template not found." });
      const template = rows[0];
      const makeDefault = req.body?.is_default !== false;
      if (makeDefault) {
        await queryDB("UPDATE approval_templates SET is_default = 0 WHERE request_type = ?", [template.request_type]);
      }
      await queryDB("UPDATE approval_templates SET is_default = ? WHERE id = ?", [makeDefault ? 1 : 0, id]);
      res.json(await getTemplateWithSteps(id));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Soft on/off switch — an inactive Template stays intact (and still shows in
  // history for anyone already routed through it) but can no longer be newly
  // assigned or picked as a default. Doesn't retroactively touch requests
  // already in flight on it.
  app.put("/api/approval-templates/:id/active", authenticateToken, requireSuperAdmin, async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const rows = await queryDB("SELECT * FROM approval_templates WHERE id = ?", [id]);
      if (rows.length === 0) return res.status(404).json({ error: "Template not found." });
      const isActive = req.body?.is_active !== false;
      if (!isActive && Number(rows[0].is_default)) {
        return res.status(400).json({ error: "The default template for a Request Type can't be deactivated — make another one the default first." });
      }
      await queryDB("UPDATE approval_templates SET is_active = ? WHERE id = ?", [isActive ? 1 : 0, id]);
      res.json(await getTemplateWithSteps(id));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ==========================================================================
  // Employee <-> Template Assignment — Admin Panel "Template Assignment" screen
  // (Part 2 of 5, continued). One row per (employee, request_type); a missing
  // row just means "use that request_type's default template" (resolved
  // client-side here as effective_template_id/name so the screen can show it
  // without a second lookup).
  // ==========================================================================

  // Every user account, joined against any assignment row for the given
  // request_type, plus that request_type's current default (so the UI can
  // show "— uses default (X)" for anyone without an explicit pick).
  app.get("/api/template-assignments", authenticateToken, requireAdmin, requireModule("approvals"), async (req: any, res) => {
    try {
      const requestType = req.query?.request_type ? String(req.query.request_type) : null;
      if (!requestType || !["bill_claim", "leave", "timesheet", "asset", "vehicle", "mobile", "loan"].includes(requestType)) {
        return res.status(400).json({ error: "?request_type= is required (conveyance, leave, timesheet, asset, vehicle or mobile)." });
      }
      const users = await queryDB("SELECT id, name, email, username, role FROM users ORDER BY name ASC");
      const assignments = await queryDB(
        `SELECT eta.employee_user_id, eta.template_id, t.name AS template_name
         FROM employee_template_assignments eta
         JOIN approval_templates t ON t.id = eta.template_id
         WHERE eta.request_type = ?`,
        [requestType]
      );
      const assignmentByUser = new Map<number, any>(assignments.map((a: any) => [Number(a.employee_user_id), a]));
      const defaultRows = await queryDB("SELECT id, name FROM approval_templates WHERE request_type = ? AND is_default = 1 LIMIT 1", [requestType]);
      const defaultTemplate = defaultRows[0] || null;
      // Department / Designation / Employee ID for the Assign screen's filters
      // (the account itself only has name + role).
      const profiles = new Map<number, any>();
      try {
        for (const e of await queryDB("SELECT * FROM all_employees")) if (e.user_id) profiles.set(Number(e.user_id), e);
      } catch { /* filters just come up empty */ }
      // Their team and its Template (Assign to Teams). Everyone here sees which
      // Template really applies; the team itself only with "team_templates".
      const [{ byUser: teamOf }, teamRows, seesTeams] = await Promise.all([
        loadTeamMap(queryDB),
        teamTemplateRows(queryDB, requestType),
        hasModuleLayer(req.user, "approvals", "team_templates")
      ]);
      const userName = new Map<number, string>(users.map((u: any) => [Number(u.id), u.name]));
      const teamTpl = new Map(teamRows.filter((x) => x.is_active === 1).map((x) => [x.team_id, x]));

      res.json({
        default_template: defaultTemplate,
        employees: users.map((u: any) => {
          const a = assignmentByUser.get(Number(u.id));
          const prof = profiles.get(Number(u.id));
          const team = teamOf.get(Number(u.id));
          const viaTeam = team ? teamTpl.get(team.id) : undefined;
          return {
            employee_user_id: u.id,
            employee_name: u.name,
            employee_role: u.role,
            employee_code: prof?.employee_id || null,
            department: prof?.department || null,
            designation: prof?.designation || null,
            assigned_template_id: a ? a.template_id : null,
            assigned_template_name: a ? a.template_name : null,
            effective_template_id: a ? a.template_id : viaTeam?.template_id || defaultTemplate?.id || null,
            effective_template_name: a ? a.template_name : viaTeam?.template_name || defaultTemplate?.name || null,
            // What applies without an own pick, when it comes from the team.
            team_template_name: viaTeam?.template_name || null,
            team_id: seesTeams ? team?.id || null : null,
            team_name: seesTeams ? team?.name || null : null,
            team_department: seesTeams ? team?.department || null : null,
            team_supervisor: seesTeams && team?.supervisor_user_id ? userName.get(team.supervisor_user_id) || null : null,
            uses_default: !a && !viaTeam
          };
        })
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Same pick for many employees at once (the Assign screen's filtered list).
  // template_id: null clears them back to the default. Same permission as the
  // single PUT above.
  app.put("/api/template-assignments/bulk", authenticateToken, requireAdmin, requireModule("approvals"), requireModuleLayer("approvals", "edit_add"), async (req: any, res) => {
    try {
      const requestType = req.body?.request_type;
      const templateId = req.body?.template_id === null || req.body?.template_id === undefined ? null : Number(req.body.template_id);
      const ids: number[] = Array.from(new Set((Array.isArray(req.body?.employee_user_ids) ? req.body.employee_user_ids : []).map(Number).filter(Number.isFinite)));
      if (ids.length === 0) return res.status(400).json({ error: "Pick at least one employee." });
      if (ids.length > 5000) return res.status(400).json({ error: "Too many employees at once (max 5000)." });
      if (!["bill_claim", "leave", "timesheet", "asset", "vehicle", "mobile", "loan"].includes(requestType)) {
        return res.status(400).json({ error: "request_type must be one of conveyance, leave, timesheet, asset, vehicle, mobile, loan." });
      }
      if (templateId !== null) {
        const templateRows = await queryDB("SELECT * FROM approval_templates WHERE id = ?", [templateId]);
        if (templateRows.length === 0) return res.status(404).json({ error: "Template not found." });
        if (templateRows[0].request_type !== requestType) return res.status(400).json({ error: "That template is for a different Request Type." });
        if (!Number(templateRows[0].is_active)) return res.status(400).json({ error: "That template is inactive — activate it first, or pick a different one." });
      }
      let done = 0;
      for (const id of ids) {
        if ((await queryDB("SELECT id FROM users WHERE id = ?", [id])).length === 0) continue;
        if (templateId === null) {
          await queryDB("DELETE FROM employee_template_assignments WHERE employee_user_id = ? AND request_type = ?", [id, requestType]);
        } else {
          await queryDB(
            `INSERT INTO employee_template_assignments (employee_user_id, request_type, template_id, assigned_by)
             VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE template_id = VALUES(template_id), assigned_by = VALUES(assigned_by)`,
            [id, requestType, templateId, req.user.id]
          );
        }
        done++;
      }
      res.json({ success: true, updated: done });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Sets (or clears, with template_id: null) one employee's explicit template
  // pick for one request_type. Clearing just deletes the row — that employee
  // falls back to the request_type's default from then on.
  app.put("/api/template-assignments", authenticateToken, requireAdmin, requireModule("approvals"), requireModuleLayer("approvals", "edit_add"), async (req: any, res) => {
    try {
      const employeeUserId = Number(req.body?.employee_user_id);
      const requestType = req.body?.request_type;
      const templateId = req.body?.template_id === null || req.body?.template_id === undefined ? null : Number(req.body.template_id);
      if (!Number.isFinite(employeeUserId)) return res.status(400).json({ error: "employee_user_id is required." });
      if (!["bill_claim", "leave", "timesheet", "asset", "vehicle", "mobile", "loan"].includes(requestType)) {
        return res.status(400).json({ error: "request_type must be one of conveyance, leave, timesheet, asset, vehicle, mobile." });
      }
      const userRows = await queryDB("SELECT id FROM users WHERE id = ?", [employeeUserId]);
      if (userRows.length === 0) return res.status(404).json({ error: "Employee account not found." });

      if (templateId === null) {
        await queryDB("DELETE FROM employee_template_assignments WHERE employee_user_id = ? AND request_type = ?", [employeeUserId, requestType]);
        return res.json({ success: true, cleared: true });
      }

      const templateRows = await queryDB("SELECT * FROM approval_templates WHERE id = ?", [templateId]);
      if (templateRows.length === 0) return res.status(404).json({ error: "Template not found." });
      if (templateRows[0].request_type !== requestType) {
        return res.status(400).json({ error: "That template is for a different Request Type." });
      }
      if (!Number(templateRows[0].is_active)) {
        return res.status(400).json({ error: "That template is inactive — activate it first, or pick a different one." });
      }

      await queryDB(
        `INSERT INTO employee_template_assignments (employee_user_id, request_type, template_id, assigned_by)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE template_id = VALUES(template_id), assigned_by = VALUES(assigned_by)`,
        [employeeUserId, requestType, templateId, req.user.id]
      );
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });
}