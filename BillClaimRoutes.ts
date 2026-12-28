/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Bill Claim (Admin Panel -> Conveyance, Conveyance Disbursement,
// and the User Panel's own "Bill Claim" self-service card) routes,
// split out of server.ts on purpose — same convention as
// profileRoutes.ts/holidayRoutes.ts/Alerts.ts/UserManagement.ts: server.ts is
// already huge, so this module goes in its own file instead of growing it
// further. Registered from inside startServer() via
// registerBillClaimRoutes(), reusing that same request's
// `app`/`authenticateToken`/`requireAdmin`/`requireModule`/`requireAnyModule`/
// `requireBillClaimAccess`/`queryDB`/`createAlert`/`getAdminModules`/
// the Dynamic Approval Engine helpers/`toDateOnlyString`/`todayInDhaka`
// rather than creating a second Express app, a second DB connection, or a
// second copy of any of that shared logic.
//
// Extracted as-is from server.ts's "---- Bill Claim (Superadmin +
// explicitly-granted Admins only) ----", "---- Conveyance Disbursement
// (Superadmin + explicitly-granted Admins only) ----" (kept alongside it —
// disbursement is one step downstream of the same conveyance_bills/
// conveyance_bill_items data model and its routes are interleaved with the
// Bill/Items routes below), and "---- Bill Claim (User Panel —
// direct user-submitted claims) ----" sections — no logic changed, only
// moved. conveyance_bills/conveyance_bill_items table creation stays behind
// in server.ts's ensureSchemaMigrations(), same as every other table.

import { assignBillClaimRef, billClaimNo } from "./billClaimRef";
import { requestApprovalReconcile } from "./approvalReconcile";
import type { Express } from "express";
import { isAppSession } from "./SessionSecurity";
import { checkClaimBills, loadCategories, categoriesFor, hasReadCurrentRules, attachClaimItems, loadPolicy, dateWindow, lockedDates, dhakaDate, claimFiledOn, MAX_FILES_PER_BILL } from "./BillClaimPolicy";
// A bill's receipts in a request: kept (ids already on the claim) and new.
type LineFiles = { keep: number[]; add: { name: string; mime: string; buffer: Buffer }[] };
import { claimEditState, claimRequests, recordClaimHistory, diffSnapshots, type ClaimEditMode } from "./BillClaimHistory";

interface BillClaimRouteDeps {
  authenticateToken: any;
  requireAdmin: any;
  // Same requireModule(moduleKey) factory used by every other Admin Panel
  // module in server.ts — pass "bill_claim"/"disbursement" through it here so
  // a Superadmin can grant/revoke either module independently of every other
  // one.
  requireModule: (moduleKey: "bill_claim" | "disbursement") => any;
  // Same as requireModule, but passes if the account has ANY of the given
  // modules — Bill Claim and Conveyance Disbursement both need to
  // read conveyance_bills, without forcing an Admin who only has one of the
  // two to also be granted the other.
  requireAnyModule: (moduleKeys: ("bill_claim" | "disbursement")[]) => any;
  // Bill Claim self-service routes (User Panel) gate — a
  // Superadmin always passes; an Admin/User passes only once granted
  // can_view_bill_claims.
  requireBillClaimAccess: any;
  // Conveyance -> "Claim on Behalf" layer (explicit-only, see
  // CONVEYANCE_LAYER_KEYS in server.ts).
  // Bill Claim -> Edit / Delete (bill_edit / bill_delete, explicit only) and
  // Bill Disbursement -> "Disbursement — pay / undo" ('read').
  requireModuleLayer: (moduleKey: "bill_claim" | "disbursement", layer: "on_behalf" | "bill_edit" | "bill_delete" | "read") => any;
  hasModuleLayer: (user: any, moduleKey: "bill_claim" | "disbursement", layer: "on_behalf" | "bill_edit" | "bill_delete" | "read") => Promise<boolean>;
  queryDB: (sql: string, params?: any[]) => Promise<any>;
  createAlert: (queryDB: (sql: string, params?: any[]) => Promise<any>, alert: any) => Promise<any>;
  // Every account's Admin Panel module grants — used directly here (not just
  // through requireModule/requireAnyModule) wherever a route needs to tell an
  // owner apart from an Admin with the "bill_claim" module.
  getAdminModules: (userId: number) => Promise<string[]>;
  // Dynamic Approval Engine (Part 3) — same helpers every other request_type
  // (leave/timesheet/attendance) routes through.
  createTemplateApprovalRequest: (
    requestType: "bill_claim" | "leave" | "timesheet",
    sourceType: "bill_claim",
    sourceId: number,
    employeeUserId: number
  ) => Promise<{ autoApproved: boolean; [key: string]: any }>;
  getCurrentStepApprovers: (request: any) => Promise<{ user_id: number; user_name: string | null }[]>;
  attachApprovalStatuses: (sourceType: "attendance" | "claim", rows: any[]) => Promise<any[]>;
  attachBillClaimApproval: (rows: any[]) => Promise<any[]>;
  finalizeBillClaimApproval: (
    billClaimId: number,
    approvedBy: number,
    billId: number | null,
    remarks: string | null
  ) => Promise<{ bill_id: number; bill_item_id: number }>;
  rejectBillClaimRecord: (billClaimId: number, rejectedBy: number, remarks: string | null) => Promise<void>;
  toDateOnlyString: (value: any) => string | null;
  todayInDhaka: () => string;
  // Department-wise scope for the 'bill_claim' module (Admin Panel -> Users
  // -> Module Access -> "Bill Claim Departments") — same
  // getAttendanceReportDeptScope/getLeaveApplicationDeptScope convention
  // used by AttendanceRoutes.ts/LeaveRoutes.ts. Returns null for
  // unrestricted (every Department's claims visible); see the
  // bill_claim_department_access table comment in server.ts's
  // initDB() for the full design.
  getBillClaimDeptScope: (userId: number) => Promise<string[] | null>;
}

// Marks a Bill paid out: voucher no + who/when, and tells the claimant. Used
// by Conveyance Disbursement and by a Conveyance Template's "Conveyance
// Disburser" Layer (server.ts performApprovalAction). Errors carry statusCode.
export async function disburseConveyanceBill(
  queryDB: (sql: string, params?: any[]) => Promise<any>,
  createAlert: (queryDB: (sql: string, params?: any[]) => Promise<any>, alert: any) => Promise<any>,
  todayInDhaka: () => string,
  id: number,
  userId: number,
  voucherNo?: unknown
): Promise<string> {
  const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
  const bills = await queryDB("SELECT * FROM conveyance_bills WHERE id = ?", [id]);
  if (bills.length === 0) throw fail(404, "Bill not found");
  const bill = bills[0];
  if (!!Number(bill.is_disbursed)) throw fail(400, "This Bill has already been disbursed.");
  // Nobody pays out their own bill — not even the Superadmin.
  if (Number(bill.user_id) === Number(userId)) throw fail(403, "You can't disburse a bill in your own name. Someone else has to pay it out.");

  const itemCountRows = await queryDB("SELECT COUNT(*) AS cnt FROM conveyance_bill_items WHERE bill_id = ?", [id]);
  if (Number(itemCountRows[0]?.cnt || 0) === 0) {
    throw fail(400, "This Bill has no line items yet — add at least one before disbursing.");
  }

  // Auto-suggested if the client didn't send one (or sent blank) — same
  // "PV-<billId>-<YYYYMMDD>" shape the frontend pre-fills, computed here too
  // so a bulk-disburse call (which sends no voucher_no per bill) still gets
  // one, and a single manual disburse can still override it.
  let voucher_no = typeof voucherNo === "string" ? voucherNo.trim().slice(0, 100) : "";
  if (!voucher_no) voucher_no = `PV-${id}-${todayInDhaka().replace(/-/g, "")}`;

  // Only if still not paid out: a second click (or bulk + single at the same
  // moment) pays nothing twice.
  const paid: any = await queryDB("UPDATE conveyance_bills SET is_disbursed = 1, voucher_no = ?, disbursed_at = NOW(), disbursed_by = ? WHERE id = ? AND COALESCE(is_disbursed, 0) = 0", [
    voucher_no,
    userId,
    id
  ]);
  if (paid && paid.affectedRows === 0) throw fail(409, "This Bill was just disbursed by someone else.");

  try {
    const totalRows = await queryDB("SELECT COALESCE(SUM(amount), 0) AS total FROM conveyance_bill_items WHERE bill_id = ?", [id]);
    const total = Number(totalRows[0]?.total || 0);
    await createAlert(queryDB, {
      userId: bill.user_id,
      type: "conveyance_disbursed",
      title: "Conveyance Bill Disbursed",
      message: `Your conveyance bill CB-${id} of ৳${total.toLocaleString("en-BD", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} has been disbursed (Voucher ${voucher_no}).`,
      relatedType: "conveyance_bill",
      relatedId: id
    });
  } catch (alertErr: any) {
    console.warn("⚠️ Could not notify the claimant for disbursed Bill #" + id + ": " + alertErr.message);
  }
  return voucher_no;
}

export function registerBillClaimRoutes(app: Express, deps: BillClaimRouteDeps) {
  const {
    authenticateToken,
    requireAdmin,
    requireModule,
    requireAnyModule,
    requireBillClaimAccess,
    requireModuleLayer,
    hasModuleLayer,
    queryDB,
    createAlert,
    getAdminModules,
    createTemplateApprovalRequest,
    getCurrentStepApprovers,
    attachApprovalStatuses,
    attachBillClaimApproval,
    finalizeBillClaimApproval,
    rejectBillClaimRecord,
    toDateOnlyString,
    todayInDhaka,
    getBillClaimDeptScope
  } = deps;

  // After requireAnyModule(["bill_claim", "disbursement"]): an account that
  // reaches the bills only through Bill Disbursement also needs its
  // "Disbursement — pay / undo" tick. One given just Claim Report (an
  // auditor) reads claims through /api/claim-report instead.
  const billsReader = async (req: any, res: any, next: any) => {
    try {
      if (req.user.role === "superadmin") return next();
      if ((await getAdminModules(req.user.id)).includes("bill_claim")) return next();
      if (await hasModuleLayer(req.user, "disbursement", "read")) return next();
      return res.status(403).json({ error: "You don't have access to this section. Ask your Superadmin to grant it." });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  };

  // Bills are made only from approved claims now (finalizeBillClaimApproval
  // in server.ts). What an Admin with the "bill_claim" module may still do
  // to a bill, and what it may not:
  //   - nothing at all to a bill in their own name (Superadmin included),
  //   - nothing to a disbursed bill until the disbursement is undone,
  //   - lower an amount, never raise it (a Layer's approved amount is the cap),
  //   - add a check-in/out only once its approval is through.
  // Returns the bill, or sends the error and returns null.
  const loadBillForChange = async (id: any, req: any, res: any): Promise<any | null> => {
    const bills = await queryDB("SELECT * FROM conveyance_bills WHERE id = ?", [id]);
    if (bills.length === 0) {
      res.status(404).json({ error: "Bill not found" });
      return null;
    }
    const bill = bills[0];
    if (Number(bill.user_id) === Number(req.user.id)) {
      res.status(403).json({ error: "You can't change a bill in your own name." });
      return null;
    }
    if (!!Number(bill.is_disbursed)) {
      res.status(400).json({ error: "This Bill has been disbursed and is locked. Undo the disbursement first." });
      return null;
    }
    return bill;
  };

  // A check-in/out (Check In/Out) can go on a bill only once every approval
  // request on it (check-in and check-out) is approved; one with no approval
  // chain at all counts as approved.
  const movementClaimApproved = async (claimId: number): Promise<boolean> => {
    const reqs = await queryDB("SELECT status FROM approval_requests WHERE source_type = 'claim' AND source_id = ?", [claimId]);
    return reqs.every((r: any) => r.status === "approved");
  };

  // ---- Bill Claim (Superadmin + explicitly-granted Admins only) ----
  // See the conveyance_bills/conveyance_bill_items table comments above for the
  // data model. Every route here is gated behind the "bill_claim" Admin Panel
  // module — requireModule already lets a Superadmin through unconditionally and
  // otherwise checks admin_module_permissions, exactly like every other module.

  app.get("/api/conveyance-bills", authenticateToken, requireAdmin, requireAnyModule(["bill_claim", "disbursement"]), billsReader, async (req, res) => {
    try {
      // ?slim=1 (with ?since=YYYY-MM-DD): disbursed bills only, as id/date/disbursed/total —
      // all the Admin Dashboard adds up.
      if (String(req.query.slim || "") === "1") {
        const since = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.since || "")) ? String(req.query.since) : null;
        const slim = await queryDB(
          `SELECT b.id, b.user_id, u.name AS user_name, b.bill_date, b.is_disbursed,
              (SELECT COALESCE(SUM(i.amount), 0) FROM conveyance_bill_items i WHERE i.bill_id = b.id) AS total_amount,
              (SELECT e.employee_id FROM all_employees e WHERE e.user_id = b.user_id LIMIT 1) AS employee_code,
              (SELECT e.department FROM all_employees e WHERE e.user_id = b.user_id LIMIT 1) AS department
           FROM conveyance_bills b LEFT JOIN users u ON u.id = b.user_id
           WHERE b.is_disbursed = 1 ${since ? "AND b.bill_date >= ?" : ""}
           ORDER BY b.id DESC`,
          since ? [since] : []
        );
        return res.json(slim.map((r: any) => ({ ...r, is_disbursed: true, total_amount: Number(r.total_amount) })));
      }
      // ?page=&limit= : one page, filtered in SQL — { rows, total, page, limit, summary }.
      // The Disbursement tab reads it this way. Filters (all optional):
      //   user_id, status=pending|disbursed, from/to (bill date),
      //   q (name, Employee ID, CB-no, voucher no), department, designation,
      //   branch, dfrom/dto (disbursed date), disbursed_by, category, source
      //   (bill_claim | checkin = movement_claim | manual), min/max (bill total).
      if (req.query.limit !== undefined) {
        const limit = Math.min(200, Math.max(1, Math.floor(Number(req.query.limit)) || 50));
        const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
        const where: string[] = [];
        const params: any[] = [];
        const qs = (k: string) => String(req.query[k] ?? "").trim();
        const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
        const TOTAL = "(SELECT COALESCE(SUM(i.amount), 0) FROM conveyance_bill_items i WHERE i.bill_id = b.id)";
        const EMP = (col: string) => `(SELECT e.${col} FROM all_employees e WHERE e.user_id = b.user_id ORDER BY e.id LIMIT 1)`;
        // The Branch by name — from Branches when only its id was saved.
        const BRANCH = `(SELECT COALESCE(NULLIF(TRIM(e.branch), ''), (SELECT bb.branch_name FROM branches bb WHERE bb.id = e.branch_id)) FROM all_employees e WHERE e.user_id = b.user_id ORDER BY e.id LIMIT 1)`;
        // Head Office / Project: the type of the employee's Branch (Admin Panel
        // -> Branches) — read the same way as BRANCH above (by its written
        // name, else by id), else their Division text. A picked Branch
        // decides on its own: with one, Head Office / Project filters nothing
        // more (a Branch missing from Branches, or of a sister company, has
        // no type here and would otherwise hide every bill — 14 Dec 2026).
        const PLACE = `(SELECT CASE
            WHEN br.branch_type = 'project_site' THEN 'project'
            WHEN br.id IS NOT NULL THEN 'head_office'
            WHEN LOWER(COALESCE(pe.division, '')) REGEXP 'project|site' THEN 'project'
            WHEN LOWER(COALESCE(pe.division, '')) REGEXP 'head|corporate|office' THEN 'head_office'
            ELSE 'none' END
          FROM all_employees pe
          LEFT JOIN branches br ON (NULLIF(TRIM(pe.branch), '') IS NOT NULL AND LOWER(TRIM(br.branch_name)) = LOWER(TRIM(pe.branch))) OR (NULLIF(TRIM(pe.branch), '') IS NULL AND br.id = pe.branch_id)
          WHERE pe.user_id = b.user_id ORDER BY pe.id LIMIT 1)`;
        // When the Bill came to Disbursement: the last approval of its Bill
        // Claim(s) (the Layer before the one who pays it), else when the Bill
        // was made (Check In/Out and typed-in Bills). afrom/ato filter on it.
        const APPROVED = `COALESCE((SELECT MAX(ar.updated_at) FROM conveyance_bill_items ai JOIN approval_requests ar ON ar.source_type = 'bill_claim' AND ar.source_id = ai.bill_claim_id AND ar.status = 'approved' WHERE ai.bill_id = b.id), b.created_at)`;
        if (req.query.user_id) {
          where.push("b.user_id = ?");
          params.push(Number(req.query.user_id));
        }
        if (req.query.status === "pending") where.push("COALESCE(b.is_disbursed, 0) = 0");
        if (req.query.status === "disbursed") where.push("b.is_disbursed = 1");
        if (isDate(qs("from"))) {
          where.push("b.bill_date >= ?");
          params.push(qs("from"));
        }
        if (isDate(qs("to"))) {
          where.push("b.bill_date <= ?");
          params.push(qs("to"));
        }
        if (isDate(qs("afrom"))) {
          where.push(`DATE(${APPROVED}) >= ?`);
          params.push(qs("afrom"));
        }
        if (isDate(qs("ato"))) {
          where.push(`DATE(${APPROVED}) <= ?`);
          params.push(qs("ato"));
        }
        if (isDate(qs("dfrom"))) {
          where.push("b.is_disbursed = 1 AND DATE(b.disbursed_at) >= ?");
          params.push(qs("dfrom"));
        }
        if (isDate(qs("dto"))) {
          where.push("b.is_disbursed = 1 AND DATE(b.disbursed_at) <= ?");
          params.push(qs("dto"));
        }
        if (Number(req.query.disbursed_by) > 0) {
          where.push("b.disbursed_by = ?");
          params.push(Number(req.query.disbursed_by));
        }
        // Head Office / Project and Branch are kept apart (pbWhere): the
        // counts beside their choices (?facets=1) use every OTHER filter.
        const pbWhere: string[] = [];
        const pbParams: any[] = [];
        if (!qs("branch") && (qs("place") === "head_office" || qs("place") === "project")) {
          pbWhere.push(`${PLACE} = ?`);
          pbParams.push(qs("place"));
        }
        if (qs("branch")) {
          pbWhere.push(`${BRANCH} = ?`);
          pbParams.push(qs("branch"));
        }
        for (const col of ["department", "designation"]) {
          if (qs(col)) {
            where.push(`${EMP(col)} = ?`);
            params.push(qs(col));
          }
        }
        if (qs("q")) {
          const raw = qs("q").slice(0, 80);
          const like = `%${raw.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
          const cb = /^cb-?(\d+)$/i.exec(raw);
          // BC-1042: the Bill that holds that employee's Bill Claim.
          const bc = /^bc-?(\d+)$/i.exec(raw);
          // 26120001: a claim's reference number (billClaimRef.ts).
          const ref = /^\d{8,9}$/.test(raw) ? raw : null;
          where.push(
            `(u.name LIKE ? OR ${EMP("employee_id")} LIKE ? OR b.voucher_no LIKE ?${cb ? " OR b.id = ?" : ""}${bc ? " OR EXISTS (SELECT 1 FROM conveyance_bill_items ci WHERE ci.bill_id = b.id AND ci.bill_claim_id = ?)" : ""}${ref ? " OR EXISTS (SELECT 1 FROM conveyance_bill_items ci JOIN bill_claims rc ON rc.id = ci.bill_claim_id WHERE ci.bill_id = b.id AND rc.ref_no = ?)" : ""})`
          );
          params.push(like, like, like, ...(cb ? [Number(cb[1])] : []), ...(bc ? [Number(bc[1])] : []), ...(ref ? [ref] : []));
        }
        if (qs("source") === "bill_claim") where.push("EXISTS (SELECT 1 FROM conveyance_bill_items i WHERE i.bill_id = b.id AND i.source = 'bill_claim')");
        else if (qs("source") === "checkin") where.push("EXISTS (SELECT 1 FROM conveyance_bill_items i WHERE i.bill_id = b.id AND i.source = 'movement_claim')");
        else if (qs("source") === "manual") where.push("EXISTS (SELECT 1 FROM conveyance_bill_items i WHERE i.bill_id = b.id AND i.source = 'manual')");
        if (qs("category")) {
          // A Check In/Out or manual line is "Conveyance"; a Bill Claim line
          // has its claim's own categories.
          where.push(`EXISTS (SELECT 1 FROM conveyance_bill_items i WHERE i.bill_id = b.id AND (
              (i.source <> 'bill_claim' AND ? = 'Conveyance')
              OR (i.source = 'bill_claim' AND (
                EXISTS (SELECT 1 FROM bill_claim_items ci WHERE ci.bill_claim_id = i.bill_claim_id AND ci.category_name = ?)
                OR EXISTS (SELECT 1 FROM bill_claims bc WHERE bc.id = i.bill_claim_id AND bc.category = ?
                           AND NOT EXISTS (SELECT 1 FROM bill_claim_items cx WHERE cx.bill_claim_id = bc.id))))))`);
          params.push(qs("category"), qs("category"), qs("category"));
        }
        if (qs("min") !== "" && Number.isFinite(Number(qs("min")))) {
          where.push(`${TOTAL} >= ?`);
          params.push(Number(qs("min")));
        }
        if (qs("max") !== "" && Number.isFinite(Number(qs("max")))) {
          where.push(`${TOTAL} <= ?`);
          params.push(Number(qs("max")));
        }
        const baseW = where.length ? `WHERE ${where.join(" AND ")}` : "";
        const baseParams = [...params];
        where.push(...pbWhere);
        params.push(...pbParams);
        const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
        const FROM = "FROM conveyance_bills b LEFT JOIN users u ON u.id = b.user_id";
        // ?facets=1 (Bill Disbursement): how many people and bills each Head
        // Office / Project type and each Branch has under the other filters.
        // A person's place and Branch come from the same Employee record, so
        // the people of a type add up across its Branches.
        const facetsP: Promise<any[]> =
          req.query.facets === "1"
            ? queryDB(
                `SELECT t.place, t.branch, COUNT(*) AS bills, COUNT(DISTINCT t.user_id) AS people
                 FROM (SELECT b.user_id, ${PLACE} AS place, ${BRANCH} AS branch ${FROM} ${baseW}) t
                 GROUP BY t.place, t.branch`,
                baseParams
              ).then((r: any) => r || [])
            : Promise.resolve([]);
        const [sumRows, pageRows, facetRows]: any[] = await Promise.all([
          queryDB(
            `SELECT COUNT(*) AS n, COALESCE(SUM(t.total), 0) AS total,
                COALESCE(SUM(CASE WHEN t.d = 1 THEN 0 ELSE 1 END), 0) AS pending_n,
                COALESCE(SUM(CASE WHEN t.d = 1 THEN 0 ELSE t.total END), 0) AS pending_total,
                COALESCE(SUM(CASE WHEN t.d = 1 THEN t.total ELSE 0 END), 0) AS disbursed_total
             FROM (SELECT COALESCE(b.is_disbursed, 0) AS d, ${TOTAL} AS total ${FROM} ${w}) t`,
            params
          ),
          queryDB(
            `SELECT b.*, u.name AS user_name, du.name AS disbursed_by_name,
                ${EMP("employee_id")} AS employee_code, ${EMP("designation")} AS designation,
                ${EMP("department")} AS department, ${BRANCH} AS branch,
                (SELECT COUNT(*) FROM conveyance_bill_items i WHERE i.bill_id = b.id) AS item_count,
                (SELECT GROUP_CONCAT(DISTINCT i.bill_claim_id ORDER BY i.bill_claim_id) FROM conveyance_bill_items i WHERE i.bill_id = b.id AND i.bill_claim_id IS NOT NULL) AS claim_ids,
                (SELECT GROUP_CONCAT(DISTINCT CONCAT(i.bill_claim_id, ':', COALESCE(rc.ref_no, '')) ORDER BY i.bill_claim_id) FROM conveyance_bill_items i JOIN bill_claims rc ON rc.id = i.bill_claim_id WHERE i.bill_id = b.id) AS claim_refs,
                ${TOTAL} AS total_amount, ${APPROVED} AS approved_at
             ${FROM}
             LEFT JOIN users du ON du.id = b.disbursed_by
             ${w}
             ORDER BY b.id DESC LIMIT ? OFFSET ?`,
            [...params, limit, (page - 1) * limit]
          ),
          facetsP
        ]);
        const sm = sumRows[0] || {};
        let facets: any = undefined;
        if (req.query.facets === "1") {
          const place: Record<string, { people: number; bills: number }> = { all: { people: 0, bills: 0 }, head_office: { people: 0, bills: 0 }, project: { people: 0, bills: 0 } };
          const branch: Record<string, { people: number; bills: number }> = {};
          for (const r of facetRows) {
            const n = { people: Number(r.people || 0), bills: Number(r.bills || 0) };
            place.all.people += n.people;
            place.all.bills += n.bills;
            if (place[r.place] && r.place !== "all") {
              place[r.place].people += n.people;
              place[r.place].bills += n.bills;
            }
            if (r.branch) {
              const k = String(r.branch).trim();
              branch[k] = { people: (branch[k]?.people || 0) + n.people, bills: (branch[k]?.bills || 0) + n.bills };
            }
          }
          facets = { place, branch };
        }
        const n = Number(sm.n || 0);
        return res.json({
          total: n,
          page,
          limit,
          summary: {
            bills: n,
            total: Number(sm.total || 0),
            pending: Number(sm.pending_n || 0),
            pending_total: Number(sm.pending_total || 0),
            disbursed: n - Number(sm.pending_n || 0),
            disbursed_total: Number(sm.disbursed_total || 0)
          },
          ...(facets ? { facets } : {}),
          rows: pageRows.map((r: any) => ({
            ...r,
            is_disbursed: !!Number(r.is_disbursed),
            item_count: Number(r.item_count),
            total_amount: Number(r.total_amount),
            // The employees' Bill Claims (BC-…) this Bill pays.
            claim_ids: String(r.claim_ids || "").split(",").filter(Boolean).map(Number),
            // id -> reference number (26120001) where the claim has one.
            claim_refs: Object.fromEntries(
              String(r.claim_refs || "")
                .split(",")
                .map((x) => x.split(":"))
                .filter(([id, ref]) => id && ref)
                .map(([id, ref]) => [id, ref])
            )
          }))
        });
      }
      const rows = await queryDB(
        `SELECT b.*, u.name AS user_name, du.name AS disbursed_by_name,
            (SELECT COUNT(*) FROM conveyance_bill_items i WHERE i.bill_id = b.id) AS item_count,
            (SELECT COALESCE(SUM(i.amount), 0) FROM conveyance_bill_items i WHERE i.bill_id = b.id) AS total_amount
         FROM conveyance_bills b
         LEFT JOIN users u ON u.id = b.user_id
         LEFT JOIN users du ON du.id = b.disbursed_by
         ORDER BY b.id DESC`
      );
      const user_id = req.query.user_id ? Number(req.query.user_id) : null;
      const from = req.query.from ? String(req.query.from) : null;
      const to = req.query.to ? String(req.query.to) : null;
      const filtered = rows.filter((r: any) => {
        if (user_id && Number(r.user_id) !== user_id) return false;
        const d = toDateOnlyString(r.bill_date);
        if (from && d && d < from) return false;
        if (to && d && d > to) return false;
        return true;
      });
      res.json(
        filtered.map((r: any) => ({
          ...r,
          is_disbursed: !!Number(r.is_disbursed),
          item_count: Number(r.item_count),
          total_amount: Number(r.total_amount)
        }))
      );
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The Bill Claim table: Bills and the Claims not yet in a Bill, one row each,
  // newest date first — ONE PAGE at a time (?page=&limit=&user_id=&from=&to=). Each Bill
  // comes with its items' particulars, so the screen needs no request per Bill.
  // Claims are included only for an account with the "bill_claim" module and inside its
  // Department scope, like GET /api/bill-claims; Bills follow GET /api/conveyance-bills.
  // Registered before /api/conveyance-bills/:id so "combined" is not taken for an id.
  // The choices for the Disbursement tab's filters: only what the bills
  // actually have (departments, designations, branches of their claimants,
  // who disbursed, claim categories). Same access as the list.
  app.get("/api/conveyance-bills/filter-options", authenticateToken, requireAdmin, requireAnyModule(["bill_claim", "disbursement"]), billsReader, async (_req: any, res) => {
    try {
      const EMP = (col: string) => `(SELECT e.${col} FROM all_employees e WHERE e.user_id = b.user_id ORDER BY e.id LIMIT 1)`;
      const BRANCH = `(SELECT COALESCE(NULLIF(TRIM(e.branch), ''), (SELECT bb.branch_name FROM branches bb WHERE bb.id = e.branch_id)) FROM all_employees e WHERE e.user_id = b.user_id ORDER BY e.id LIMIT 1)`;
      // The Employee picker's people: everyone who has a bill (not an inactive employee: their bills stay in the list and Search finds them), then every active employee (below), with what they are known by. From here, not
      // /api/users (that needs the Users module, so a Disbursement-only account got an empty list — 20 Dec 2026).
      const billPeople: any[] =
        (await queryDB(
          `SELECT u.id, u.name, u.role, ${EMP("employee_id")} AS employee_code, ${EMP("designation")} AS designation, ${EMP("department")} AS department, ${BRANCH} AS branch
             FROM (SELECT DISTINCT user_id FROM conveyance_bills) b JOIN users u ON u.id = b.user_id
            WHERE NOT EXISTS (SELECT 1 FROM all_employees x WHERE x.user_id = b.user_id AND COALESCE(x.is_active, 1) = 0)
               OR EXISTS (SELECT 1 FROM all_employees y WHERE y.user_id = b.user_id AND COALESCE(y.is_active, 1) = 1)
            ORDER BY u.name`
        ).catch(() => [])) || [];
      // Every active employee too, bill or no bill (a Department's list matches the Employee Directory — 20 Dec 2026).
      // One with no login account gets a negative id: picking them simply finds no bills.
      const staff: any[] =
        (await queryDB(
          `SELECT COALESCE(u.id, -e.id) AS id, COALESCE(NULLIF(TRIM(e.name), ''), u.name) AS name, u.role, e.employee_id AS employee_code, e.designation, e.department,
                  COALESCE(NULLIF(TRIM(e.branch), ''), (SELECT bb.branch_name FROM branches bb WHERE bb.id = e.branch_id)) AS branch
             FROM all_employees e LEFT JOIN users u ON u.id = e.user_id
            WHERE COALESCE(e.is_active, 1) = 1 ORDER BY e.id`
        ).catch(() => [])) || [];
      const seen = new Set<number>();
      const people: any[] = [];
      for (const r of [...billPeople, ...staff]) {
        const id = Number(r.id);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        people.push(r);
      }
      people.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
      const [emp, disb, cats, plain]: any[] = await Promise.all([
        queryDB(`SELECT DISTINCT ${EMP("department")} AS department, ${EMP("designation")} AS designation, ${BRANCH} AS branch FROM conveyance_bills b`),
        queryDB("SELECT DISTINCT u.id, u.name FROM conveyance_bills b JOIN users u ON u.id = b.disbursed_by ORDER BY u.name"),
        queryDB(
          `SELECT DISTINCT COALESCE(ci.category_name, bc.category) AS category
           FROM conveyance_bill_items i
           LEFT JOIN bill_claims bc ON bc.id = i.bill_claim_id
           LEFT JOIN bill_claim_items ci ON ci.bill_claim_id = i.bill_claim_id
           WHERE i.source = 'bill_claim'`
        ),
        queryDB("SELECT COUNT(*) AS n FROM conveyance_bill_items WHERE source <> 'bill_claim'")
      ]);
      // Each Branch's type, so the Branch list can follow Head Office / Project.
      const brs: any[] = (await queryDB("SELECT branch_name, branch_type FROM branches").catch(() => [])) || [];
      const branchPlace: Record<string, string> = {};
      for (const b of brs) if (b.branch_name) branchPlace[String(b.branch_name).trim()] = b.branch_type === "project_site" ? "project" : "head_office";
      const uniq = (xs: any[]) => [...new Set(xs.map((x) => (x == null ? "" : String(x).trim())).filter(Boolean))].sort((a, b) => a.localeCompare(b));
      res.json({
        departments: uniq([...emp.map((r: any) => r.department), ...people.map((r: any) => r.department)]),
        designations: uniq([...emp.map((r: any) => r.designation), ...people.map((r: any) => r.designation)]),
        branches: uniq([...emp.map((r: any) => r.branch), ...people.map((r: any) => r.branch)]),
        branch_place: branchPlace,
        disbursers: disb.map((r: any) => ({ id: Number(r.id), name: r.name })),
        people: people.map((r: any) => ({ id: Number(r.id), name: r.name, role: r.role, employee_code: r.employee_code || null, designation: r.designation || null, department: r.department || null, branch: r.branch || null })),
        categories: uniq([...(Number(plain[0]?.n) > 0 ? ["Conveyance"] : []), ...cats.map((r: any) => r.category)])
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/conveyance-bills/combined/list", authenticateToken, requireAdmin, requireAnyModule(["bill_claim", "disbursement"]), billsReader, async (req: any, res) => {
    try {
      const limit = Math.min(200, Math.max(1, Math.floor(Number(req.query.limit)) || 50));
      const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
      const qs = (k: string) => String(req.query[k] ?? "").trim();
      const userId = req.query.user_id ? Number(req.query.user_id) : null;
      const isDate = (v: any) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ""));
      const from = isDate(req.query.from) ? String(req.query.from) : null;
      const to = isDate(req.query.to) ? String(req.query.to) : null;

      const billWhere: string[] = [];
      const billParams: any[] = [];
      const claimWhere: string[] = ["NOT EXISTS (SELECT 1 FROM conveyance_bill_items ci WHERE ci.bill_claim_id = uc.id)"];
      const claimParams: any[] = [];
      // Filters that only a Claim (or only a Bill) can meet leave the other kind out.
      let showBills = qs("type") !== "claim";
      let showClaims = qs("type") !== "bill";
      if (userId) {
        billWhere.push("b.user_id = ?");
        billParams.push(userId);
        claimWhere.push("uc.user_id = ?");
        claimParams.push(userId);
      }
      if (from) {
        billWhere.push("b.bill_date >= ?");
        billParams.push(from);
        claimWhere.push("uc.claim_date >= ?");
        claimParams.push(from);
      }
      if (to) {
        billWhere.push("b.bill_date <= ?");
        billParams.push(to);
        claimWhere.push("uc.claim_date <= ?");
        claimParams.push(to);
      }
      // The claimant as people know them (Department, Designation, Branch,
      // Head Office / Project) — the same reading as Bill Disbursement.
      const EMP = (u: string, col: string) => `(SELECT e.${col} FROM all_employees e WHERE e.user_id = ${u} ORDER BY e.id LIMIT 1)`;
      const BRANCH = (u: string) => `(SELECT COALESCE(NULLIF(TRIM(e.branch), ''), (SELECT bb.branch_name FROM branches bb WHERE bb.id = e.branch_id)) FROM all_employees e WHERE e.user_id = ${u} ORDER BY e.id LIMIT 1)`;
      const PLACE = (u: string) => `(SELECT CASE
          WHEN br.branch_type = 'project_site' THEN 'project'
          WHEN br.id IS NOT NULL THEN 'head_office'
          WHEN LOWER(COALESCE(pe.division, '')) REGEXP 'project|site' THEN 'project'
          WHEN LOWER(COALESCE(pe.division, '')) REGEXP 'head|corporate|office' THEN 'head_office'
          ELSE 'none' END
        FROM all_employees pe
        LEFT JOIN branches br ON (NULLIF(TRIM(pe.branch), '') IS NOT NULL AND LOWER(TRIM(br.branch_name)) = LOWER(TRIM(pe.branch))) OR (NULLIF(TRIM(pe.branch), '') IS NULL AND br.id = pe.branch_id)
        WHERE pe.user_id = ${u} ORDER BY pe.id LIMIT 1)`;
      const both = (sqlOf: (u: string) => string, value: any) => {
        billWhere.push(sqlOf("b.user_id"));
        billParams.push(value);
        claimWhere.push(sqlOf("uc.user_id"));
        claimParams.push(value);
      };
      for (const col of ["department", "designation"]) if (qs(col)) both((u) => `${EMP(u, col)} = ?`, qs(col));
      if (qs("branch")) both((u) => `${BRANCH(u)} = ?`, qs("branch"));
      // A picked Branch decides on its own (see GET /api/conveyance-bills).
      if (!qs("branch") && (qs("place") === "head_office" || qs("place") === "project")) both((u) => `${PLACE(u)} = ?`, qs("place"));
      // Status: Pending / Approved / Rejected / Returned — a Claim's; Bills have none.
      const st = qs("status");
      if (["pending", "approved", "rejected", "returned"].includes(st)) {
        showBills = false;
        if (st === "returned") claimWhere.push("uc.edit_state = 'returned'");
        else if (st === "pending") claimWhere.push("uc.status = 'pending' AND COALESCE(uc.edit_state, '') <> 'returned'");
        else {
          claimWhere.push("uc.status = ?");
          claimParams.push(st);
        }
      }
      if (qs("q")) {
        const raw = qs("q").slice(0, 80);
        const like = `%${raw.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
        const cb = /^cb-?(\d+)$/i.exec(raw);
        const num = /^(?:#|bc-?)?(\d+)$/i.exec(raw);
        const refNo = /^\d{8,9}$/.test(raw) ? raw : null;
        billWhere.push(`(u.name LIKE ? OR ${EMP("b.user_id", "employee_id")} LIKE ? OR b.voucher_no LIKE ?
          OR EXISTS (SELECT 1 FROM conveyance_bill_items i WHERE i.bill_id = b.id AND i.particulars LIKE ?)${cb ? " OR b.id = ?" : ""})`);
        billParams.push(like, like, like, like, ...(cb ? [Number(cb[1])] : []));
        // A Claim by its number (#12), an imported PiHR Claim No., its text or its bills' text.
        claimWhere.push(`(u.name LIKE ? OR ${EMP("uc.user_id", "employee_id")} LIKE ? OR uc.description LIKE ? OR uc.admin_remarks LIKE ?
          OR EXISTS (SELECT 1 FROM bill_claim_items bi WHERE bi.bill_claim_id = uc.id AND bi.description LIKE ?)${num ? " OR uc.id = ?" : ""}${refNo ? " OR uc.ref_no = ?" : ""})`);
        claimParams.push(like, like, like, like, like, ...(num ? [Number(num[1])] : []), ...(refNo ? [refNo] : []));
      }
      if (qs("category")) {
        // A category name, also inside a joined one ("Conveyance Bill, Food
        // Allowance" — a claim imported with several bills on one line).
        const c = qs("category");
        const inList = `%, ${c.replace(/[\\%_]/g, (x) => "\\" + x)}, %`;
        const IN = (col: string) => `CONCAT(', ', ${col}, ', ') LIKE ?`;
        claimWhere.push(`(EXISTS (SELECT 1 FROM bill_claim_items bi WHERE bi.bill_claim_id = uc.id AND ${IN("bi.category_name")})
          OR (${IN("uc.category")} AND NOT EXISTS (SELECT 1 FROM bill_claim_items bx WHERE bx.bill_claim_id = uc.id)))`);
        claimParams.push(inList, inList);
        billWhere.push(`EXISTS (SELECT 1 FROM conveyance_bill_items i WHERE i.bill_id = b.id AND (
            (i.source <> 'bill_claim' AND ? = 'Conveyance')
            OR (i.source = 'bill_claim' AND (
              EXISTS (SELECT 1 FROM bill_claim_items ci WHERE ci.bill_claim_id = i.bill_claim_id AND ${IN("ci.category_name")})
              OR EXISTS (SELECT 1 FROM bill_claims bc WHERE bc.id = i.bill_claim_id AND ${IN("bc.category")}
                         AND NOT EXISTS (SELECT 1 FROM bill_claim_items cx WHERE cx.bill_claim_id = bc.id))))))`);
        billParams.push(c, inList, inList);
      }
      // Submitted: when the Claim was first filed (a Bill: when it was made).
      if (isDate(qs("sfrom"))) {
        claimWhere.push("DATE(COALESCE(uc.first_submitted_at, uc.created_at)) >= ?");
        claimParams.push(qs("sfrom"));
        billWhere.push("DATE(b.created_at) >= ?");
        billParams.push(qs("sfrom"));
      }
      if (isDate(qs("sto"))) {
        claimWhere.push("DATE(COALESCE(uc.first_submitted_at, uc.created_at)) <= ?");
        claimParams.push(qs("sto"));
        billWhere.push("DATE(b.created_at) <= ?");
        billParams.push(qs("sto"));
      }
      // Approved: the Claim's final approval (a Bill: its claims' last approval, else when it was made).
      const BILL_APPROVED = `COALESCE((SELECT MAX(ar.updated_at) FROM conveyance_bill_items ai JOIN approval_requests ar ON ar.source_type = 'bill_claim' AND ar.source_id = ai.bill_claim_id AND ar.status = 'approved' WHERE ai.bill_id = b.id), b.created_at)`;
      if (isDate(qs("afrom"))) {
        claimWhere.push("uc.status = 'approved' AND DATE(uc.reviewed_at) >= ?");
        claimParams.push(qs("afrom"));
        billWhere.push(`DATE(${BILL_APPROVED}) >= ?`);
        billParams.push(qs("afrom"));
      }
      if (isDate(qs("ato"))) {
        claimWhere.push("uc.status = 'approved' AND DATE(uc.reviewed_at) <= ?");
        claimParams.push(qs("ato"));
        billWhere.push(`DATE(${BILL_APPROVED}) <= ?`);
        billParams.push(qs("ato"));
      }
      if (Number(req.query.approved_by) > 0) {
        const a = Number(req.query.approved_by);
        claimWhere.push("uc.status = 'approved' AND uc.reviewed_by = ?");
        claimParams.push(a);
        billWhere.push("EXISTS (SELECT 1 FROM conveyance_bill_items i JOIN bill_claims bc ON bc.id = i.bill_claim_id WHERE i.bill_id = b.id AND bc.reviewed_by = ?)");
        billParams.push(a);
      }
      // Waiting on: Claims whose current Layer is with this person.
      if (Number(req.query.waiting_on) > 0) {
        const who = Number(req.query.waiting_on);
        showBills = false;
        const pend: any[] = (await queryDB("SELECT * FROM approval_requests WHERE source_type = 'bill_claim' AND status = 'pending'").catch(() => [])) || [];
        const ids: number[] = [];
        for (const r of pend) if ((await getCurrentStepApprovers(r)).some((a) => Number(a.user_id) === who)) ids.push(Number(r.source_id));
        claimWhere.push(ids.length ? `uc.id IN (${ids.map(() => "?").join(",")})` : "1 = 0");
        claimParams.push(...ids);
      }
      const TOTAL = "(SELECT COALESCE(SUM(i.amount), 0) FROM conveyance_bill_items i WHERE i.bill_id = b.id)";
      for (const [k, op] of [["min", ">="], ["max", "<="]] as const) {
        if (qs(k) !== "" && Number.isFinite(Number(qs(k)))) {
          billWhere.push(`${TOTAL} ${op} ?`);
          billParams.push(Number(qs(k)));
          claimWhere.push(`uc.amount ${op} ?`);
          claimParams.push(Number(qs(k)));
        }
      }

      const modules = req.user.role === "superadmin" ? ["bill_claim"] : await getAdminModules(req.user.id);
      let includeClaims = modules.includes("bill_claim") && showClaims;
      if (includeClaims && req.user.role !== "superadmin") {
        const scope = await getBillClaimDeptScope(req.user.id);
        if (scope) {
          if (scope.length === 0) includeClaims = false;
          else {
            claimWhere.push(`uc.user_id IN (SELECT user_id FROM all_employees WHERE user_id IS NOT NULL AND department IN (${scope.map(() => "?").join(",")}))`);
            claimParams.push(...scope);
          }
        }
      }

      const billSql = `SELECT 'bill' AS kind, b.id AS id, b.bill_date AS d, ${TOTAL} AS amt FROM conveyance_bills b LEFT JOIN users u ON u.id = b.user_id ${billWhere.length ? "WHERE " + billWhere.join(" AND ") : ""}`;
      const claimSql = `SELECT 'claim' AS kind, uc.id AS id, uc.claim_date AS d, uc.amount AS amt FROM bill_claims uc LEFT JOIN users u ON u.id = uc.user_id WHERE ${claimWhere.join(" AND ")}`;
      const parts: string[] = [];
      const unionParams: any[] = [];
      if (showBills) {
        parts.push(billSql);
        unionParams.push(...billParams);
      }
      if (includeClaims) {
        parts.push(claimSql);
        unionParams.push(...claimParams);
      }
      if (!parts.length) return res.json({ total: 0, page, limit, summary: { count: 0, amount: 0 }, bills: [], claims: [] });
      const unionSql = parts.join(" UNION ALL ");

      const [totalRows, pageRows]: any[] = await Promise.all([
        queryDB(`SELECT COUNT(*) AS n, COALESCE(SUM(x.amt), 0) AS amount FROM (${unionSql}) x`, unionParams),
        queryDB(`SELECT kind, id, d FROM (${unionSql}) x ORDER BY d DESC, id DESC LIMIT ? OFFSET ?`, [...unionParams, limit, (page - 1) * limit])
      ]);
      const billIds = pageRows.filter((r: any) => r.kind === "bill").map((r: any) => Number(r.id));
      const claimIds = pageRows.filter((r: any) => r.kind === "claim").map((r: any) => Number(r.id));

      const bills: any[] = billIds.length
        ? await queryDB(
            `SELECT b.*, u.name AS user_name, du.name AS disbursed_by_name,
                (SELECT COUNT(*) FROM conveyance_bill_items i WHERE i.bill_id = b.id) AS item_count,
                (SELECT COALESCE(SUM(i.amount), 0) FROM conveyance_bill_items i WHERE i.bill_id = b.id) AS total_amount
             FROM conveyance_bills b
             LEFT JOIN users u ON u.id = b.user_id
             LEFT JOIN users du ON du.id = b.disbursed_by
             WHERE b.id IN (${billIds.map(() => "?").join(",")})`,
            billIds
          )
        : [];
      const itemRows: any[] = billIds.length
        ? await queryDB(`SELECT id, bill_id, particulars FROM conveyance_bill_items WHERE bill_id IN (${billIds.map(() => "?").join(",")}) ORDER BY entry_date ASC, id ASC`, billIds)
        : [];
      const itemsByBill = new Map<number, any[]>();
      for (const it of itemRows) itemsByBill.set(Number(it.bill_id), [...(itemsByBill.get(Number(it.bill_id)) || []), it]);
      const billById = new Map<number, any>(
        bills.map((b: any) => [
          Number(b.id),
          { ...b, is_disbursed: !!Number(b.is_disbursed), item_count: Number(b.item_count), total_amount: Number(b.total_amount), items: itemsByBill.get(Number(b.id)) || [] }
        ])
      );

      let claimById = new Map<number, any>();
      if (claimIds.length) {
        const [claimRows, employees]: any[] = await Promise.all([
          queryDB(
            `SELECT uc.id, uc.ref_no, uc.user_id, u.name AS user_name, uc.claim_date, uc.from_date, uc.to_date, uc.category, uc.amount,
                    uc.description, uc.file_name, uc.file_mimetype, (uc.file_data IS NOT NULL) AS has_file,
                    uc.status, uc.admin_remarks, uc.reviewed_by, r.name AS reviewed_by_name, uc.reviewed_at,
                    uc.created_at, uc.updated_at, i.id AS bill_item_id, i.bill_id, uc.filed_by, fb.name AS filed_by_name,
                    uc.version, uc.edit_state, uc.return_reason, uc.reclaim_allowed, uc.first_submitted_at
               FROM bill_claims uc
               LEFT JOIN users u ON u.id = uc.user_id
               LEFT JOIN users r ON r.id = uc.reviewed_by
               LEFT JOIN users fb ON fb.id = uc.filed_by
               LEFT JOIN conveyance_bill_items i ON i.bill_claim_id = uc.id
              WHERE uc.id IN (${claimIds.map(() => "?").join(",")})`,
            claimIds
          ),
          queryDB("SELECT user_id, department FROM all_employees WHERE user_id IS NOT NULL")
        ]);
        const dept = new Map<number, string>();
        for (const e of employees) if (e.user_id != null && e.department) dept.set(Number(e.user_id), e.department);
        const withRefs = await attachBillClaimRefs(
          claimRows.map((r: any) => ({ ...r, amount: Number(r.amount), has_file: !!r.has_file, department: dept.get(Number(r.user_id)) || null }))
        );
        const withApproval = await attachBillClaimApproval(withRefs);
        const full = await attachEditState(await attachClaimItems(queryDB, withApproval));
        claimById = new Map<number, any>(full.map((c: any) => [Number(c.id), c]));
      }

      // Employee ID · Designation · Department under each name.
      const pageUserIds = [...new Set([...billById.values(), ...claimById.values()].map((r: any) => Number(r.user_id)).filter((x) => x > 0))];
      const empRows: any[] = pageUserIds.length
        ? (await queryDB(`SELECT user_id, employee_id, designation, department FROM all_employees WHERE user_id IN (${pageUserIds.map(() => "?").join(",")}) ORDER BY id`, pageUserIds).catch(() => [])) || []
        : [];
      const empOf = new Map<number, any>();
      for (const e of empRows) if (!empOf.has(Number(e.user_id))) empOf.set(Number(e.user_id), e);
      const withEmp = (r: any) => {
        const e = empOf.get(Number(r.user_id));
        return { ...r, employee_code: e?.employee_id || null, designation: e?.designation || null, department: r.department || e?.department || null };
      };
      for (const [k, v] of billById) billById.set(k, withEmp(v));
      for (const [k, v] of claimById) claimById.set(k, withEmp(v));

      res.json({
        total: Number(totalRows[0]?.n || 0),
        page,
        limit,
        summary: { count: Number(totalRows[0]?.n || 0), amount: Number(totalRows[0]?.amount || 0) },
        bills: pageRows.filter((r: any) => r.kind === "bill").map((r: any) => billById.get(Number(r.id))).filter(Boolean),
        claims: pageRows.filter((r: any) => r.kind === "claim").map((r: any) => claimById.get(Number(r.id))).filter(Boolean)
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // The choices for the Bill Claim tab's filters: the departments,
  // designations and branches of everyone with a Claim or a Bill (Claims
  // inside the account's Department scope), every category, who approved
  // Claims, and who pending Claims are waiting on. Same access as the list.
  app.get("/api/conveyance-bills/combined/filter-options", authenticateToken, requireAdmin, requireAnyModule(["bill_claim", "disbursement"]), billsReader, async (req: any, res) => {
    try {
      const modules = req.user.role === "superadmin" ? ["bill_claim"] : await getAdminModules(req.user.id);
      let claimScope = "";
      const scopeParams: any[] = [];
      let withClaims = modules.includes("bill_claim");
      if (withClaims && req.user.role !== "superadmin") {
        const scope = await getBillClaimDeptScope(req.user.id);
        if (scope) {
          if (scope.length === 0) withClaims = false;
          else {
            claimScope = ` AND uc.user_id IN (SELECT user_id FROM all_employees WHERE user_id IS NOT NULL AND department IN (${scope.map(() => "?").join(",")}))`;
            scopeParams.push(...scope);
          }
        }
      }
      const claimUsers = withClaims ? `SELECT DISTINCT uc.user_id FROM bill_claims uc WHERE 1 = 1${claimScope}` : "SELECT NULL AS user_id FROM DUAL WHERE 1 = 0";
      const [emp, cats, itemCats, plainCats, plain, approvers, pending, brs]: any[] = await Promise.all([
        queryDB(
          `SELECT e.department, e.designation, COALESCE(NULLIF(TRIM(e.branch), ''), (SELECT bb.branch_name FROM branches bb WHERE bb.id = e.branch_id)) AS branch
           FROM all_employees e WHERE e.user_id IN (SELECT user_id FROM conveyance_bills UNION ${claimUsers})`,
          scopeParams
        ),
        queryDB("SELECT name FROM bill_claim_categories WHERE deleted_at IS NULL").catch(() => []),
        withClaims ? queryDB(`SELECT DISTINCT bi.category_name AS category FROM bill_claim_items bi JOIN bill_claims uc ON uc.id = bi.bill_claim_id WHERE 1 = 1${claimScope}`, scopeParams) : [],
        withClaims ? queryDB(`SELECT DISTINCT uc.category FROM bill_claims uc WHERE NOT EXISTS (SELECT 1 FROM bill_claim_items bx WHERE bx.bill_claim_id = uc.id)${claimScope}`, scopeParams) : [],
        queryDB("SELECT COUNT(*) AS n FROM conveyance_bill_items WHERE source <> 'bill_claim'"),
        withClaims
          ? queryDB(`SELECT DISTINCT u.id, u.name FROM bill_claims uc JOIN users u ON u.id = uc.reviewed_by WHERE uc.status = 'approved'${claimScope} ORDER BY u.name`, scopeParams)
          : [],
        withClaims
          ? queryDB(
              `SELECT ar.* FROM approval_requests ar JOIN bill_claims uc ON uc.id = ar.source_id
               WHERE ar.source_type = 'bill_claim' AND ar.status = 'pending'${claimScope}`,
              scopeParams
            ).catch(() => [])
          : [],
        queryDB("SELECT branch_name, branch_type FROM branches").catch(() => [])
      ]);
      const waiting = new Map<number, string>();
      for (const r of pending || []) for (const a of await getCurrentStepApprovers(r)) waiting.set(Number(a.user_id), a.user_name || `User #${a.user_id}`);
      const branchPlace: Record<string, string> = {};
      for (const b of brs || []) if (b.branch_name) branchPlace[String(b.branch_name).trim()] = b.branch_type === "project_site" ? "project" : "head_office";
      const uniq = (xs: any[]) => [...new Set(xs.map((x) => (x == null ? "" : String(x).trim())).filter(Boolean))].sort((a, b) => a.localeCompare(b));
      // "Conveyance Bill, Food Allowance" (imported, several bills on one line) counts as both.
      const split = (rows: any[]) => (rows || []).flatMap((r: any) => String(r.category ?? "").split(","));
      res.json({
        departments: uniq(emp.map((r: any) => r.department)),
        designations: uniq(emp.map((r: any) => r.designation)),
        branches: uniq(emp.map((r: any) => r.branch)),
        branch_place: branchPlace,
        categories: uniq([
          ...(Number(plain[0]?.n) > 0 ? ["Conveyance"] : []),
          ...(cats || []).map((r: any) => r.name),
          ...split(itemCats),
          ...split(plainCats)
        ]),
        approvers: (approvers || []).map((r: any) => ({ id: Number(r.id), name: r.name })),
        waiting_on: [...waiting.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get("/api/conveyance-bills/:id", authenticateToken, requireAdmin, requireAnyModule(["bill_claim", "disbursement"]), billsReader, async (req, res) => {
    try {
      const { id } = req.params;
      const bills = await queryDB(
        `SELECT b.*, u.name AS user_name, du.name AS disbursed_by_name
         FROM conveyance_bills b
         LEFT JOIN users u ON u.id = b.user_id
         LEFT JOIN users du ON du.id = b.disbursed_by
         WHERE b.id = ?`,
        [id]
      );
      if (bills.length === 0) return res.status(404).json({ error: "Bill not found" });
      const items = await queryDB(`SELECT * FROM conveyance_bill_items WHERE bill_id = ? ORDER BY entry_date ASC, id ASC`, [id]);
      // The claimant's Employee record — the Payment Voucher prints their
      // code, designation and department.
      const emp: any[] = (await queryDB("SELECT employee_id, designation, department FROM all_employees WHERE user_id = ?", [bills[0].user_id])) || [];
      // An item that came from a Bill Claim carries that claim's
      // category lines (bill_claim_items: category, date, amount,
      // description) so the voucher can group the bill by category.
      const ucIds = items.map((it: any) => Number(it.bill_claim_id)).filter((v: number) => v > 0);
      const [ucRows, ucItemRows]: any[] = ucIds.length
        ? await Promise.all([
            queryDB(`SELECT id, category FROM bill_claims WHERE id IN (${ucIds.map(() => "?").join(",")})`, ucIds),
            queryDB(`SELECT * FROM bill_claim_items WHERE bill_claim_id IN (${ucIds.map(() => "?").join(",")}) ORDER BY bill_date, id`, ucIds)
          ])
        : [[], []];
      const ucCategory = new Map<number, string>((ucRows || []).map((r: any) => [Number(r.id), r.category]));
      res.json({
        ...bills[0],
        employee_code: emp[0]?.employee_id || null,
        designation: emp[0]?.designation || null,
        department: emp[0]?.department || null,
        is_disbursed: !!Number(bills[0].is_disbursed),
        items: items.map((it: any) => ({
          ...it,
          distance_km: it.distance_km !== null ? Number(it.distance_km) : null,
          rate_per_km: it.rate_per_km !== null ? Number(it.rate_per_km) : null,
          amount: Number(it.amount),
          claim_category: it.bill_claim_id ? ucCategory.get(Number(it.bill_claim_id)) || null : null,
          claim_lines: it.bill_claim_id
            ? (ucItemRows || [])
                .filter((l: any) => Number(l.bill_claim_id) === Number(it.bill_claim_id))
                .map((l: any) => ({ category: l.category_name, bill_date: l.bill_date, amount: Number(l.amount), description: l.description || null }))
            : []
        }))
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Who approved the claims on this bill, Layer by Layer, with the signature each
  // kept when approving (Bill Claim Policy -> "Put each approver's signature on
  // the Bill and Voucher"; off -> enabled:false and nothing else). One entry per
  // approver and Layer even when several claims on the bill went through the
  // same people. For the "Approved By" block of the Bill and Payment Voucher PDFs.
  app.get("/api/conveyance-bills/:id/approver-signatures", authenticateToken, requireAdmin, requireAnyModule(["bill_claim", "disbursement"]), billsReader, async (req, res) => {
    try {
      const policy = await loadPolicy(queryDB);
      if (!policy.approver_signature) return res.json({ enabled: false, approvers: [] });
      const items: any[] = (await queryDB("SELECT bill_claim_id FROM conveyance_bill_items WHERE bill_id = ?", [req.params.id])) || [];
      const ucIds = [...new Set(items.map((it) => Number(it.bill_claim_id)).filter((v) => v > 0))];
      if (!ucIds.length) return res.json({ enabled: true, approvers: [] });
      const ph = ucIds.map(() => "?").join(",");
      const requests: any[] = (await queryDB(`SELECT * FROM approval_requests WHERE source_type = 'bill_claim' AND source_id IN (${ph})`, ucIds)) || [];
      const reqIds = requests.map((r) => Number(r.id));
      const sigs: any[] = reqIds.length ? (await queryDB(`SELECT * FROM claim_approval_signatures WHERE approval_request_id IN (${reqIds.map(() => "?").join(",")})`, reqIds).catch(() => [])) || [] : [];
      const tmplIds = [...new Set(requests.map((r) => Number(r.template_id)).filter((v) => v > 0))];
      const steps: any[] = tmplIds.length ? (await queryDB(`SELECT template_id, step_order, label FROM approval_template_steps WHERE template_id IN (${tmplIds.map(() => "?").join(",")})`, tmplIds)) || [] : [];
      const out = new Map<string, any>();
      for (const r of requests) {
        let actions: any[] = [];
        try { actions = JSON.parse(r.actions_json || "[]"); } catch { actions = []; }
        // Supervisor and Head of Department steps come before the Template's.
        const offset = (Number(r.supervisor_step_user_id) > 0 ? 1 : 0) + (Number(r.head_step_user_id) > 0 ? 1 : 0);
        for (const a of actions) {
          if (a.action !== "approved") continue;
          const step = Number(a.step_order);
          const key = `${step}:${a.approver_id}`;
          const sig = sigs.find((x) => Number(x.approval_request_id) === Number(r.id) && Number(x.step_order) === step && Number(x.approver_user_id) === Number(a.approver_id));
          const prev = out.get(key);
          if (prev && (prev.image || !sig)) continue;
          const tmpl = steps.find((t) => Number(t.template_id) === Number(r.template_id) && Number(t.step_order) === step - offset);
          const img = sig?.image ? (Buffer.isBuffer(sig.image) ? sig.image : Buffer.from(sig.image)) : null;
          out.set(key, {
            step_order: step,
            label:
              step === 1 && Number(r.supervisor_step_user_id) > 0
                ? "Supervisor"
                : Number(r.head_step_user_id) > 0 && step === (Number(r.supervisor_step_user_id) > 0 ? 2 : 1)
                  ? "Head of Department"
                  : tmpl?.label || `Layer ${step}`,
            approver_id: Number(a.approver_id),
            approver_name: a.approver_name || null,
            approved_at: a.acted_at || null,
            image: img ? `data:image/png;base64,${img.toString("base64")}` : null
          });
        }
      }
      res.json({ enabled: true, approvers: [...out.values()].sort((x, y) => x.step_order - y.step_order || String(x.approver_name).localeCompare(String(y.approver_name))) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // "New Bill" is gone: a bill is made only when a Bill Claim is
  // approved through its chain. To claim for someone else, use
  // POST /api/bill-claims/on-behalf/:userId (that claim gets approved like
  // any other). Kept as a clear refusal for older app versions.
  app.post("/api/conveyance-bills", authenticateToken, requireAdmin, requireModule("bill_claim"), async (_req: any, res) => {
    res.status(410).json({
      error: "Bills can't be created by hand any more. File a Bill Claim (Claim on Behalf) — the bill is made when it is approved."
    });
  });

  app.put("/api/conveyance-bills/:id", authenticateToken, requireAdmin, requireModuleLayer("bill_claim", "bill_edit"), async (req: any, res) => {
    try {
      const { id } = req.params;
      if (!(await loadBillForChange(id, req, res))) return;
      const { bill_date, remarks } = req.body;
      const result = await queryDB(
        "UPDATE conveyance_bills SET bill_date = COALESCE(?, bill_date), remarks = ? WHERE id = ?",
        [bill_date || null, remarks || null, id]
      );
      if (result.affectedRows === 0) return res.status(404).json({ error: "Bill not found" });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Deleting a Bill only removes the Bill + its line items (ON DELETE CASCADE) —
  // the underlying Check In/Out(s), if any were pulled in, are untouched and
  // become billable again in a future Bill. A Bill that's already been
  // disbursed (money actually paid out — see .../disburse below) can't be
  // deleted from here; it has to be undone first (POST .../undisburse), so a
  // paid-out Bill never just vanishes from the record without a trace.
  app.delete("/api/conveyance-bills/:id", authenticateToken, requireAdmin, requireModuleLayer("bill_claim", "bill_delete"), async (req: any, res) => {
    try {
      const { id } = req.params;
      const bills = await queryDB("SELECT is_disbursed, user_id FROM conveyance_bills WHERE id = ?", [id]);
      if (bills.length === 0) return res.status(404).json({ error: "Bill not found" });
      if (Number(bills[0].user_id) === Number(req.user.id)) {
        return res.status(403).json({ error: "You can't change a bill in your own name." });
      }
      if (!!Number(bills[0].is_disbursed)) {
        return res.status(400).json({ error: "This Bill has already been disbursed and can't be deleted. Undo the disbursement first." });
      }
      const result = await queryDB("DELETE FROM conveyance_bills WHERE id = ?", [id]);
      if (result.affectedRows === 0) return res.status(404).json({ error: "Bill not found" });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Conveyance Disbursement (Superadmin + explicitly-granted Admins only) ----
  // One step downstream of Bill Claim above: once a Bill's items have
  // been approved/finalized there, this is where the money actually going out
  // gets recorded — a Voucher No + who/when — so a Payment Voucher can be
  // printed for the claimant's signature. Kept behind its own "disbursement"
  // module (see ADMIN_MODULE_KEYS) so an Admin can be granted the power to BUILD
  // bills (the "bill_claim" module above) without also being trusted to
  // authorize payouts, and vice versa.

  app.post("/api/conveyance-bills/:id/disburse", authenticateToken, requireAdmin, requireModuleLayer("disbursement", "read"), async (req: any, res) => {
    try {
      const voucher_no = await disburseConveyanceBill(queryDB, createAlert, todayInDhaka, Number(req.params.id), req.user.id, req.body?.voucher_no);
      res.json({ success: true, voucher_no });
    } catch (err: any) {
      res.status(Number.isInteger(err?.statusCode) ? err.statusCode : 500).json({ error: err.message || "Failed to disburse bill" });
    }
  });

  // Marks a disbursed Bill back as Pending (mistaken entry, wrong voucher, needs
  // re-doing) — clears voucher_no/disbursed_at/disbursed_by so it reads as never
  // having been paid out, and can be re-disbursed (getting a fresh voucher_no)
  // once corrected.
  app.post("/api/conveyance-bills/:id/undisburse", authenticateToken, requireAdmin, requireModuleLayer("disbursement", "read"), async (req, res) => {
    try {
      const { id } = req.params;
      const bills = await queryDB("SELECT is_disbursed FROM conveyance_bills WHERE id = ?", [id]);
      if (bills.length === 0) return res.status(404).json({ error: "Bill not found" });
      if (!Number(bills[0].is_disbursed)) {
        return res.status(400).json({ error: "This Bill isn't currently marked as disbursed." });
      }
      await queryDB(
        "UPDATE conveyance_bills SET is_disbursed = 0, voucher_no = NULL, disbursed_at = NULL, disbursed_by = NULL WHERE id = ?",
        [id]
      );
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to undo disbursement" });
    }
  });

  // Completed Check In/Out belonging to ONE User that haven't been pulled into
  // any Bill yet (a Claim can only ever be billed once — see the UNIQUE claim_id
  // constraint on conveyance_bill_items) — powers the "Add from Check In/Out"
  // picker inside a Bill.
  app.get("/api/conveyance-bills/available-claims/:userId", authenticateToken, requireAdmin, requireModuleLayer("bill_claim", "bill_edit"), async (req, res) => {
    try {
      const { userId } = req.params;
      const rows = await queryDB(
        `SELECT c.* FROM claims c
         WHERE c.user_id = ? AND c.status = 'completed'
           AND NOT EXISTS (SELECT 1 FROM conveyance_bill_items i WHERE i.claim_id = c.id)
         ORDER BY c.check_in_at DESC`,
        [userId]
      );
      const approved: any[] = [];
      for (const r of rows) if (await movementClaimApproved(Number(r.id))) approved.push(r);
      res.json(approved.map((r: any) => ({ ...r, distance_km: r.distance_km !== null ? Number(r.distance_km) : null })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Adds ONE line item to a Bill — either `source: "movement_claim"` (pulls
  // Particulars/Date/Distance straight from that Claim, computes Amount at the
  // given Rate/KM unless an explicit Amount override is sent) or
  // `source: "manual"` (every field typed in directly; Distance/Rate are optional
  // there since not every conveyance expense is KM-based).
  app.post("/api/conveyance-bills/:id/items", authenticateToken, requireAdmin, requireModuleLayer("bill_claim", "bill_edit"), async (req: any, res) => {
    try {
      const { id } = req.params;
      const bill = await loadBillForChange(id, req, res);
      if (!bill) return;
      const { source } = req.body;

      if (source === "movement_claim") {
        const { claim_id, rate_per_km, amount, remarks } = req.body;
        if (!claim_id) return res.status(400).json({ error: "Select a Check In/Out record." });
        const claimRows = await queryDB("SELECT * FROM claims WHERE id = ?", [claim_id]);
        if (claimRows.length === 0) return res.status(404).json({ error: "Check In/Out record not found" });
        const claim = claimRows[0];
        if (claim.status !== "completed") {
          return res.status(400).json({ error: "Only a completed Check In/Out (already checked out) can be billed." });
        }
        if (Number(claim.user_id) !== Number(bill.user_id)) {
          return res.status(400).json({ error: "That Check In/Out belongs to a different User than this Bill." });
        }
        const already = await queryDB("SELECT id FROM conveyance_bill_items WHERE claim_id = ?", [claim_id]);
        if (already.length > 0) return res.status(400).json({ error: "That Check In/Out has already been billed." });
        if (!(await movementClaimApproved(Number(claim_id)))) {
          return res.status(400).json({ error: "That check-in/out hasn't been approved yet — it can go on a bill once its approval is through." });
        }

        const distanceKm = claim.distance_km !== null && claim.distance_km !== undefined ? Number(claim.distance_km) : null;
        const rate = rate_per_km !== undefined && rate_per_km !== null && rate_per_km !== "" ? Number(rate_per_km) : null;
        let finalAmount: number;
        if (amount !== undefined && amount !== null && amount !== "") {
          finalAmount = Number(amount);
        } else if (distanceKm !== null && rate !== null) {
          finalAmount = Math.round(distanceKm * rate * 100) / 100;
        } else {
          return res.status(400).json({ error: "Enter a Rate per KM (or a fixed Amount) for this Claim." });
        }
        if (!Number.isFinite(finalAmount) || finalAmount <= 0) {
          return res.status(400).json({ error: "Amount must be a positive number." });
        }

        const result = await queryDB(
          `INSERT INTO conveyance_bill_items
             (bill_id, source, claim_id, entry_date, particulars, from_location, to_location, distance_km, rate_per_km, amount, remarks)
           VALUES (?, 'movement_claim', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, claim_id, toDateOnlyString(claim.check_in_at), claim.purpose, null, null, distanceKm, rate, finalAmount, remarks || null]
        );
        return res.json({ success: true, id: result.insertId });
      }

      // Hand-typed lines are off: every amount on a bill comes from an
      // approved claim or an approved check-in/out.
      return res.status(403).json({ error: "Manual lines can't be added. File a Bill Claim for it instead." });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to add item" });
    }
  });

  app.put("/api/conveyance-bills/:billId/items/:itemId", authenticateToken, requireAdmin, requireModuleLayer("bill_claim", "bill_edit"), async (req: any, res) => {
    try {
      const { billId, itemId } = req.params;
      if (!(await loadBillForChange(billId, req, res))) return;
      const items = await queryDB("SELECT * FROM conveyance_bill_items WHERE id = ? AND bill_id = ?", [itemId, billId]);
      if (items.length === 0) return res.status(404).json({ error: "Item not found" });
      const { entry_date, particulars, from_location, to_location, distance_km, rate_per_km, amount, remarks } = req.body;

      const distanceKm = distance_km !== undefined && distance_km !== null && distance_km !== "" ? Number(distance_km) : null;
      const rate = rate_per_km !== undefined && rate_per_km !== null && rate_per_km !== "" ? Number(rate_per_km) : null;
      let finalAmount: number;
      if (amount !== undefined && amount !== null && amount !== "") {
        finalAmount = Number(amount);
      } else if (distanceKm !== null && rate !== null) {
        finalAmount = Math.round(distanceKm * rate * 100) / 100;
      } else {
        return res.status(400).json({ error: "Enter an Amount (or both Distance and Rate per KM)." });
      }
      if (!Number.isFinite(finalAmount) || finalAmount <= 0) {
        return res.status(400).json({ error: "Amount must be a positive number." });
      }
      // An amount on a bill was approved (or worked out from an approved
      // check-in/out): it may be lowered here, never raised.
      const currentAmount = Number(items[0].amount);
      if (finalAmount > currentAmount + 0.005) {
        return res.status(400).json({
          error: `The amount can only be lowered — it can't go above the approved ৳${currentAmount.toLocaleString("en-BD", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`
        });
      }

      await queryDB(
        `UPDATE conveyance_bill_items SET
           entry_date = COALESCE(?, entry_date),
           particulars = COALESCE(?, particulars),
           from_location = ?, to_location = ?, distance_km = ?, rate_per_km = ?, amount = ?, remarks = ?
         WHERE id = ?`,
        [entry_date || null, particulars || null, from_location || null, to_location || null, distanceKm, rate, finalAmount, remarks || null, itemId]
      );
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete("/api/conveyance-bills/:billId/items/:itemId", authenticateToken, requireAdmin, requireModuleLayer("bill_claim", "bill_delete"), async (req: any, res) => {
    try {
      const { billId, itemId } = req.params;
      if (!(await loadBillForChange(billId, req, res))) return;
      const result = await queryDB("DELETE FROM conveyance_bill_items WHERE id = ? AND bill_id = ?", [itemId, billId]);
      if (result.affectedRows === 0) return res.status(404).json({ error: "Item not found" });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Bill Claim (User Panel — direct user-submitted claims) ----
  // A User fills this in by hand (Claim Date, an optional From/To Date range for
  // multi-day tours, Category, Amount, optional Description/attachment) instead
  // of going through a live GPS check-in/out. Starts 'pending'; only the Admin
  // decision route below can move it to 'approved'/'rejected'. Mirrors the
  // FileReader/Base64 upload pattern already used for Budget Excel imports —
  // file_base64/file_name/file_mimetype in the JSON body, no multipart/multer.
  const MAX_BILL_CLAIM_FILE_BYTES = 5 * 1024 * 1024; // 5MB, matches the client-side cap

  // Attaches a `claim_refs: [{ claim_id, amount, purpose, check_in_at,
  // check_out_at, distance_km }]` array onto each row (empty array when a claim
  // has none) — used by both /api/bill-claims/mine and the Admin's
  // /api/bill-claims list so the UI can show exactly which check-in/out(s) a
  // Bill Claim's Amount was built from.
  async function attachBillClaimRefs(rows: any[]): Promise<any[]> {
    if (rows.length === 0) return rows;
    const ids = rows.map((r: any) => Number(r.id));
    const refRows = await queryDB(
      `SELECT r.bill_claim_id, r.claim_id, r.amount, c.purpose, c.check_in_at, c.check_out_at, c.distance_km,
              c.check_in_lat, c.check_in_lng, c.check_out_lat, c.check_out_lng
         FROM bill_claim_references r
         JOIN claims c ON c.id = r.claim_id
        WHERE r.bill_claim_id IN (${ids.map(() => "?").join(",")})
        ORDER BY r.id ASC`,
      ids
    );
    // Same Approval Workflow status shown everywhere else a Check In/Out
    // appears (My Claims, Admin's Check In/Out tab) — reuses
    // attachApprovalStatuses by giving each row an `id` equal to its claim_id,
    // which is the join key that helper expects.
    const withApproval = await attachApprovalStatuses(
      "claim",
      refRows.map((rr: any) => ({ ...rr, id: rr.claim_id }))
    );
    const byClaim: Record<number, any[]> = {};
    for (const rr of withApproval) {
      const key = Number(rr.bill_claim_id);
      if (!byClaim[key]) byClaim[key] = [];
      byClaim[key].push({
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
    return rows.map((r: any) => ({ ...r, claim_refs: byClaim[Number(r.id)] || [] }));
  }

  // The bills' receipts after the bills were (re)written: kept ones move to
  // their bill's new row, new ones are added, and on an edit the ones left
  // out are deleted. null = an older form that sent no per-bill receipts —
  // nothing changes.
  async function saveItemFiles(claimId: number, itemIds: number[], files: LineFiles[] | null, editing: boolean) {
    if (!files) return;
    for (let i = 0; i < files.length && i < itemIds.length; i++) {
      const itemId = itemIds[i];
      if (!Number.isFinite(itemId)) continue;
      const { keep, add } = files[i];
      if (keep.length) {
        await queryDB(`UPDATE bill_claim_item_files SET item_id = ? WHERE bill_claim_id = ? AND id IN (${keep.map(() => "?").join(",")})`, [itemId, claimId, ...keep]);
      }
      for (const f of add) {
        await queryDB(
          "INSERT INTO bill_claim_item_files (bill_claim_id, item_id, file_name, file_mimetype, file_size, file_data) VALUES (?, ?, ?, ?, ?, ?)",
          [claimId, itemId, f.name, f.mime, f.buffer.length, f.buffer]
        );
      }
    }
    if (editing) {
      const live = itemIds.filter((n) => Number.isFinite(n));
      await queryDB(
        `DELETE FROM bill_claim_item_files WHERE bill_claim_id = ? AND (item_id IS NULL${live.length ? ` OR item_id NOT IN (${live.map(() => "?").join(",")})` : " OR 1 = 1"})`,
        [claimId, ...live]
      );
    }
  }

  // The save half of an edit (see submitBillClaim): the checks have passed;
  // rewrite the claim, its bills and check-in/out references, record the
  // change, and put it (back) in front of the right approver.
  async function saveClaimEdit(
    req: any,
    res: any,
    editing: any,
    mode: ClaimEditMode,
    request: any | null,
    checked: { lines: any[] },
    claimCategory: string,
    amt: number,
    desc: string | null,
    fileBuffer: Buffer | null,
    refs: { claim_id: number; amount: number }[],
    dates: { from: string; to: string },
    actor: { id: number; name: string },
    itemFiles: LineFiles[] | null = null
  ) {
    const id = Number(editing.id);
    const { file_name, file_mimetype } = req.body || {};
    const fileSql = fileBuffer
      ? ", file_name = ?, file_mimetype = ?, file_data = ?"
      : req.body?.remove_file
        ? ", file_name = NULL, file_mimetype = NULL, file_data = NULL"
        : "";
    const fileParams = fileBuffer ? [String(file_name || "attachment").slice(0, 255), String(file_mimetype || "application/octet-stream"), fileBuffer] : [];
    await queryDB(
      `UPDATE bill_claims SET from_date = ?, to_date = ?, category = ?, amount = ?, description = ?${fileSql},
              status = 'pending', approved_amount = NULL, edit_state = NULL, reclaim_allowed = 0, version = version + 1
              ${mode !== "pending" ? ", admin_remarks = NULL, reviewed_by = NULL, reviewed_at = NULL" : ""}
        WHERE id = ?`,
      [dates.from, dates.to, claimCategory, amt, desc, ...fileParams, id]
    );
    await queryDB("DELETE FROM bill_claim_items WHERE bill_claim_id = ?", [id]);
    const itemIds: number[] = [];
    for (const l of checked.lines) {
      const ins = await queryDB(
        "INSERT INTO bill_claim_items (bill_claim_id, category_id, category_name, bill_date, amount, description) VALUES (?, ?, ?, ?, ?, ?)",
        [id, l.category_id, l.category_name, l.bill_date, l.amount, l.description]
      );
      itemIds.push(Number(ins?.insertId));
    }
    await saveItemFiles(id, itemIds, itemFiles, true);
    const oldRefs: any[] = await queryDB("SELECT claim_id, amount FROM bill_claim_references WHERE bill_claim_id = ?", [id]);
    await queryDB("DELETE FROM bill_claim_references WHERE bill_claim_id = ?", [id]);
    try {
      for (const r of refs) {
        await queryDB("INSERT INTO bill_claim_references (bill_claim_id, claim_id, amount) VALUES (?, ?, ?)", [id, r.claim_id, r.amount]);
      }
    } catch {
      await queryDB("DELETE FROM bill_claim_references WHERE bill_claim_id = ?", [id]);
      for (const r of oldRefs) {
        await queryDB("INSERT INTO bill_claim_references (bill_claim_id, claim_id, amount) VALUES (?, ?, ?)", [id, r.claim_id, r.amount]).catch(() => {});
      }
      return res.status(409).json({ error: "One of the selected check-in/outs was just referenced elsewhere — please refresh and try again." });
    }
    await recordClaimHistory(queryDB, id, mode === "pending" ? "edited" : "resubmitted", actor, null);

    const claimantId = Number(editing.user_id);
    let current = request;
    if (!current) {
      // A claim with no approval request (filed before the chain existed, or
      // rejected through the legacy decision route) is routed now.
      if (mode !== "pending") {
        const { autoApproved } = await createTemplateApprovalRequest("bill_claim", "bill_claim", id, claimantId);
        if (autoApproved) {
          await finalizeBillClaimApproval(id, claimantId, null, null);
          return res.json({ success: true, id, auto_approved: true });
        }
        current = (await claimRequests(queryDB, [id])).get(id) || null;
      }
    } else if (mode !== "pending" || Number(current.current_step) > 1) {
      // After a Return / re-claim, or once past Layer 1: Layer 1 sees it again.
      let actions: any[] = [];
      try {
        actions = JSON.parse(current.actions_json || "[]");
      } catch {
        actions = [];
      }
      actions.push({
        step_order: Number(current.current_step),
        approver_id: actor.id,
        approver_name: actor.name,
        action: "resubmitted",
        remarks: null,
        acted_at: new Date().toISOString()
      });
      await queryDB("UPDATE approval_requests SET status = 'pending', current_step = 1, stuck_since = NULL, actions_json = ? WHERE id = ?", [JSON.stringify(actions), current.id]);
      // Back at Layer 1: re-checked for a Supervisor change / nobody active.
      requestApprovalReconcile();
      current = { ...current, status: "pending", current_step: 1 };
    }
    if (current) {
      try {
        const approvers = await getCurrentStepApprovers(current);
        for (const approver of approvers) {
          await createAlert(queryDB, {
            userId: approver.user_id,
            type: "bill_claim_approval",
            title: mode === "pending" ? "Bill Claim Edited" : "Bill Claim Resubmitted",
            message: `${actor.name} ${mode === "pending" ? "edited" : "resubmitted"} Bill Claim #${id} (now \u09f3${amt.toLocaleString("en-BD", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}). Please review the changes.`,
            relatedType: "bill_claim",
            relatedId: id
          });
        }
      } catch (alertErr: any) {
        console.warn("⚠️ Could not notify the approver about edited Bill Claim #" + id + ": " + alertErr.message);
      }
    }
    return res.json({ success: true, id });
  }

  // Files a Bill Claim for `claimant` — the employee's own
  // (filedBy null) or one an Admin files for them (Claim on Behalf). Either
  // way it is checked against the claimant's Bill Claim Policy and goes
  // through the claimant's approval chain; nothing skips approval.
  //
  // `editing` (a bill_claims row) re-saves that claim instead, with the same
  // checks: allowed only while claimEditState() says so (before the lock
  // Layer approves, after a Return, or after a Reject with re-claim allowed).
  // An edit after a Return/Reject — or once the request has moved past
  // Layer 1 — starts the chain again from Layer 1.
  async function submitBillClaim(
    req: any,
    res: any,
    claimant: { id: number; name: string },
    filedBy: { id: number; name: string } | null,
    editing: any | null = null,
    actor: { id: number; name: string } | null = null
  ) {
    try {
      const { claim_date, from_date, to_date, category, amount, description, file_base64, file_name, file_mimetype, claim_refs, items } =
        req.body || {};

      // A claim is filed today; its bills (items) carry their own dates.
      // Older app versions still send one Category + Amount instead of
      // items — that becomes a single bill dated From Date.
      const today = todayInDhaka();
      const policyNow = await loadPolicy(queryDB);
      // Their own claim: the current Bill Claim rules must have been read and
      // confirmed first (Bill Claim → (i) Rules). Filing for someone else
      // doesn't confirm for them, and doesn't need it.
      const filer = actor || filedBy || claimant;
      if (Number(filer.id) === Number(claimant.id) && !(await hasReadCurrentRules(queryDB, Number(claimant.id)))) {
        return res.status(403).json({ error: "Read the Bill Claim rules and confirm them first — tap (i) Rules on Bill Claim.", code: "rules_unread" });
      }
      let editMode: ClaimEditMode | null = null;
      let editRequest: any = null;
      if (editing) {
        editRequest = (await claimRequests(queryDB, [Number(editing.id)])).get(Number(editing.id)) || null;
        const st = claimEditState(editing, editRequest, policyNow);
        if (!st.editable) return res.status(400).json({ error: st.reason || "This claim can't be edited any more." });
        if (req.body?.version != null && Number(req.body.version) !== Number(editing.version)) {
          return res.status(409).json({ error: "This claim was changed in the meantime — reopen it and try again." });
        }
        editMode = st.mode;
      } else if (policyNow.one_claim_per_day) {
        // One new claim a day: more bills today go in today's claim.
        const todays = await claimFiledOn(queryDB, claimant.id, today);
        if (todays) {
          return res.status(400).json({
            error: `A claim was already filed today (#${todays}). One claim a day — edit that claim to add or change bills.`,
            today_claim_id: todays
          });
        }
      }
      const from = toDateOnlyString(from_date || claim_date || today) || today;
      const to = toDateOnlyString(to_date || from_date || claim_date || today) || from;
      if (String(to) < String(from)) {
        return res.status(400).json({ error: "To Date can't be before From Date." });
      }
      const usesItems = Array.isArray(items);

      // Optional Check In/Out references — each one is a completed Check In/Out
      // (claims table) the User owns, carrying its OWN Amount. A given check-in/
      // out can be referenced on at most one Bill Claim ever, so every
      // id here must still show up in GET /api/claims/available at submit time.
      const refs: { claim_id: number; amount: number }[] = [];
      if (Array.isArray(claim_refs) && claim_refs.length > 0) {
        const seen = new Set<number>();
        for (const r of claim_refs) {
          const claimId = Number(r?.claim_id);
          const refAmount = Number(r?.amount);
          if (!Number.isFinite(claimId) || claimId <= 0) {
            return res.status(400).json({ error: "Invalid check-in/out reference." });
          }
          if (!Number.isFinite(refAmount) || refAmount <= 0) {
            return res.status(400).json({ error: "Each referenced check-in/out needs its own Amount greater than 0." });
          }
          if (seen.has(claimId)) {
            return res.status(400).json({ error: "The same check-in/out was selected twice." });
          }
          seen.add(claimId);
          refs.push({ claim_id: claimId, amount: refAmount });
        }

        const claimRows = await queryDB(
          `SELECT id, user_id, status, DATE_FORMAT(check_in_at, '%Y-%m-%d') AS check_in_day FROM claims WHERE id IN (${refs.map(() => "?").join(",")})`,
          [...refs.map((r) => r.claim_id)]
        );
        for (const r of refs) {
          const claimRow = claimRows.find((c: any) => Number(c.id) === r.claim_id);
          if (!claimRow || Number(claimRow.user_id) !== Number(claimant.id)) {
            return res.status(400).json({ error: "One of the referenced check-in/outs doesn't belong to this employee." });
          }
          if (claimRow.status !== "completed") {
            return res.status(400).json({ error: "A referenced Check In/Out must be checked out first." });
          }
          // Only check-ins inside the claim's own From–To range.
          const day = String(claimRow.check_in_day || "").slice(0, 10);
          if (usesItems && day && (day < String(from) || day > String(to))) {
            return res.status(400).json({ error: `A referenced check-in/out (${day}) is outside this claim's dates (${from} to ${to}).` });
          }
        }
        const alreadyUsed = await queryDB(
          `SELECT claim_id FROM bill_claim_references WHERE claim_id IN (${refs.map(() => "?").join(",")}) AND bill_claim_id <> ?
           UNION
           SELECT claim_id FROM conveyance_bill_items WHERE claim_id IN (${refs.map(() => "?").join(",")})`,
          [...refs.map((r) => r.claim_id), editing ? Number(editing.id) : 0, ...refs.map((r) => r.claim_id)]
        );
        if (alreadyUsed.length > 0) {
          return res.status(409).json({ error: "One of the selected check-in/outs has already been referenced on another claim." });
        }
      }

      const refsTotal = refs.reduce((sum, r) => sum + r.amount, 0);
      const desc = typeof description === "string" ? description.trim().slice(0, 2000) : null;

      let fileBuffer: Buffer | null = null;
      if (file_base64 && typeof file_base64 === "string") {
        fileBuffer = Buffer.from(file_base64, "base64");
        if (fileBuffer.length > MAX_BILL_CLAIM_FILE_BYTES) {
          return res.status(400).json({ error: "Attachment must be 5MB or smaller." });
        }
      }
      // Editing: the attachment already on the claim stays unless replaced or
      // removed (remove_file).
      const keepOldFile = !!editing && !fileBuffer && !req.body?.remove_file && !!editing.file_data;

      // Each bill's own receipts (items[].files new, items[].keep_file_ids
      // already on the claim being edited). Sent by the current form only;
      // an older form's one claim file is checked the old way.
      const perBillReceipts = usesItems && items.some((it: any) => Array.isArray(it?.files) || Array.isArray(it?.keep_file_ids));
      let itemFiles: LineFiles[] | null = null;
      if (perBillReceipts) {
        const owned = new Set<number>(
          editing ? (((await queryDB("SELECT id FROM bill_claim_item_files WHERE bill_claim_id = ?", [Number(editing.id)])) || []) as any[]).map((r) => Number(r.id)) : []
        );
        itemFiles = [];
        for (let i = 0; i < items.length; i++) {
          const it = items[i] || {};
          const keep = (Array.isArray(it.keep_file_ids) ? it.keep_file_ids : []).map(Number).filter((n: number) => owned.has(n));
          const add: { name: string; mime: string; buffer: Buffer }[] = [];
          for (const f of Array.isArray(it.files) ? it.files : []) {
            if (!f || typeof f.file_base64 !== "string" || !f.file_base64) continue;
            const mime = String(f.file_mimetype || "").toLowerCase();
            if (!/^image\/(png|jpe?g|webp|heic|heif)$/.test(mime) && mime !== "application/pdf") {
              return res.status(400).json({ error: `Bill ${i + 1}: a receipt must be a photo or a PDF.` });
            }
            const buffer = Buffer.from(f.file_base64, "base64");
            if (buffer.length > MAX_BILL_CLAIM_FILE_BYTES) return res.status(400).json({ error: `Bill ${i + 1}: each receipt must be 5MB or smaller.` });
            add.push({ name: String(f.file_name || "receipt").slice(0, 255), mime, buffer });
          }
          if (keep.length + add.length > MAX_FILES_PER_BILL) {
            return res.status(400).json({ error: `Bill ${i + 1}: at most ${MAX_FILES_PER_BILL} receipts per bill.` });
          }
          itemFiles.push({ keep, add });
        }
      }

      // Bill Claim Policy (BillClaimPolicy.ts): dates, closed dates, limits,
      // categories, receipts. When references are attached and no bills, the
      // Claim Amount is their sum (older app versions).
      let lines = usesItems
        ? items.map((it: any, i: number) => (itemFiles ? { ...it, file_count: itemFiles[i].keep.length + itemFiles[i].add.length } : it))
        : refs.length > 0
          ? []
          : [{ category, bill_date: from, amount, description: desc }];
      // With bills, check-in/out references belong to a Transport bill and
      // ARE its amount — the claim total counts them once, not on top of it.
      let extraTotal = refsTotal;
      const cats = await loadCategories(queryDB);
      const isTransport = (l: any) => {
        const c = cats.find((x) => x.id === Number(l?.category_id)) || (l?.category ? cats.find((x) => x.name.toLowerCase() === String(l.category).trim().toLowerCase()) : undefined);
        return !!c && /transport/i.test(c.name);
      };
      // Bill Claim Policy "Transport bills come only from Check In/Out": the
      // Transport amount is never typed in — it is its ticked check-in/outs.
      if ((await loadPolicy(queryDB)).transport_from_check_in_out) {
        const transportLines = lines.filter(isTransport).length;
        if (transportLines > 1) {
          return res.status(400).json({ error: "Only one Transport bill per claim — tick all your check-in/outs on it." });
        }
        if (transportLines === 1 && refs.length === 0) {
          return res.status(400).json({ error: "A Transport bill needs its Check In/Out — tick the check-in/out(s) this travel was for. Its amount can't be typed in." });
        }
      }
      if (usesItems && refs.length > 0) {
        const at = lines.findIndex(isTransport);
        if (at < 0) {
          return res.status(400).json({ error: "Check-in/out references go with a Transport bill — choose Transport as a bill's category." });
        }
        lines = lines.map((l: any, i: number) => (i === at ? { ...l, amount: Math.round(refsTotal * 100) / 100 } : l));
        extraTotal = 0;
      }
      const checked = await checkClaimBills(queryDB, {
        userId: claimant.id,
        today,
        from,
        to,
        lines,
        extraTotal,
        hasAttachment: !!fileBuffer || keepOldFile,
        perBillReceipts,
        editingClaimId: editing ? Number(editing.id) : null,
        firstFiled: editing ? dhakaDate(editing.first_submitted_at || editing.created_at) : null
      });
      if ("error" in checked) return res.status(400).json({ error: checked.error });
      let claimCategory = checked.categorySummary;
      if (!claimCategory) {
        // References only: the category the older form sent, else "Check In/Out".
        const known = (await loadCategories(queryDB)).find((c) => c.is_active && c.name.toLowerCase() === String(category || "").toLowerCase());
        claimCategory = known ? known.name : "Check In/Out";
      }
      const amt = checked.total;
      if (!Number.isFinite(amt) || amt <= 0) {
        return res.status(400).json({ error: "Claim Amount must be a positive number." });
      }

      if (editing) {
        return await saveClaimEdit(req, res, editing, editMode!, editRequest, checked, claimCategory, amt, desc, fileBuffer, refs, { from, to }, actor || claimant, itemFiles);
      }
      const result = await queryDB(
        `INSERT INTO bill_claims
           (user_id, claim_date, from_date, to_date, category, amount, description, file_name, file_mimetype, file_data, status, filed_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
        [
          claimant.id,
          today,
          from,
          to,
          claimCategory,
          amt,
          desc,
          fileBuffer ? String(file_name || "attachment").slice(0, 255) : null,
          fileBuffer ? String(file_mimetype || "application/octet-stream") : null,
          fileBuffer,
          filedBy ? filedBy.id : null
        ]
      );
      // One claim a day: two sent at the same moment both pass the check
      // above; the later one is taken back here (works across server workers).
      if (policyNow.one_claim_per_day) {
        const rows: any[] = (await queryDB("SELECT id, claim_date, ref_no FROM bill_claims WHERE user_id = ? AND id < ?", [claimant.id, result.insertId])) || [];
        const earlier = rows.find((r: any) => dhakaDate(r.claim_date) === today);
        if (earlier) {
          await queryDB("DELETE FROM bill_claims WHERE id = ?", [result.insertId]);
          return res.status(400).json({
            error: `A claim was already filed today (${billClaimNo(earlier)}). One claim a day — edit that claim to add or change bills.`,
            today_claim_id: Number(earlier.id)
          });
        }
      }

      try {
        const itemIds: number[] = [];
        for (const l of checked.lines) {
          const ins = await queryDB(
            "INSERT INTO bill_claim_items (bill_claim_id, category_id, category_name, bill_date, amount, description) VALUES (?, ?, ?, ?, ?, ?)",
            [result.insertId, l.category_id, l.category_name, l.bill_date, l.amount, l.description]
          );
          itemIds.push(Number(ins?.insertId));
        }
        await saveItemFiles(Number(result.insertId), itemIds, itemFiles, false);
      } catch (itemErr: any) {
        await queryDB("DELETE FROM bill_claims WHERE id = ?", [result.insertId]);
        throw itemErr;
      }
      // Its reference number (26120001 — billClaimRef.ts), once it is surely kept.
      await assignBillClaimRef(queryDB, Number(result.insertId), today).catch((e) => console.warn("⚠️ Bill Claim reference number:", e?.message));

      if (refs.length > 0) {
        try {
          for (const r of refs) {
            await queryDB("INSERT INTO bill_claim_references (bill_claim_id, claim_id, amount) VALUES (?, ?, ?)", [
              result.insertId,
              r.claim_id,
              r.amount
            ]);
          }
        } catch (refErr: any) {
          // Someone else grabbed one of these check-in/outs in the split second
          // since we checked (UNIQUE claim_id) — undo the just-created claim
          // rather than leave a half-referenced row behind.
          await queryDB("DELETE FROM bill_claims WHERE id = ?", [result.insertId]);
          return res
            .status(409)
            .json({ error: "One of the selected check-in/outs was just referenced elsewhere — please refresh and try again." });
        }
      }

      await queryDB("UPDATE bill_claims SET first_submitted_at = NOW() WHERE id = ?", [result.insertId]);
      await recordClaimHistory(queryDB, result.insertId, "submitted", filedBy || claimant, null);

      // Dynamic Approval Engine (Part 3) — Bill Claims are routed
      // through this Employee's assigned Template for request_type
      // 'bill_claim' (falling back to that request_type's default, and to a
      // straight auto-approve if neither exists). This REPLACES the old
      // global-chain routing this endpoint used before — see the long
      // comment above createTemplateApprovalRequest().
      const { autoApproved } = await createTemplateApprovalRequest("bill_claim", "bill_claim", result.insertId, claimant.id);
      if (autoApproved) {
        try {
          await finalizeBillClaimApproval(result.insertId, claimant.id, null, null);
        } catch (finalizeErr: any) {
          console.warn("⚠️ Could not auto-process Bill Claim #" + result.insertId + ": " + finalizeErr.message);
        }
      } else {
        // Notify whoever the request is actually sitting with first — same
        // idea as the Reliever alert on POST /api/leave-applications, just
        // without a dedicated pre-engine step to hang it off of here: fetch
        // the just-created approval_requests row and alert its current-step
        // approver(s) (Department/Direct Supervisor if that's step 1,
        // otherwise the Template's own first Layer). Best-effort — a missed
        // notification should never fail the submission itself.
        try {
          // Same query shape as attachBillClaimApproval (source_type = ?,
          // filtered by source_id in JS) so this also works against the
          // in-memory fallback DB's mock query matcher, not just real MySQL.
          const requestRows = await queryDB("SELECT * FROM approval_requests WHERE source_type = ?", ["bill_claim"]);
          const createdRequest = requestRows.find((r: any) => Number(r.source_id) === Number(result.insertId));
          if (createdRequest) {
            const approvers = await getCurrentStepApprovers(createdRequest);
            for (const approver of approvers) {
              await createAlert(queryDB, {
                userId: approver.user_id,
                type: "bill_claim_approval",
                title: "New Bill Claim Awaiting Your Approval",
                message: `${filedBy ? `${filedBy.name} filed (for ${claimant.name})` : claimant.name} submitted a ${claimCategory} claim of \u09f3${amt.toLocaleString("en-BD", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${today}). Please review it.`,
                relatedType: "bill_claim",
                relatedId: result.insertId
              });
            }
          }
        } catch (alertErr: any) {
          console.warn("⚠️ Could not notify the current-step approver for Bill Claim #" + result.insertId + ": " + alertErr.message);
        }
      }

      res.status(201).json({ success: true, id: result.insertId });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to submit claim" });
    }
  }

  app.post("/api/bill-claims", authenticateToken, requireBillClaimAccess, async (req: any, res) => {
    await submitBillClaim(req, res, { id: Number(req.user.id), name: req.user.name }, null);
  });

  // Self-service Bill Claim access (same rule as
  // requireBillClaimAccess in server.ts), as a yes/no.
  const hasBillClaimAccess = async (user: any): Promise<boolean> => {
    if (user.role === "superadmin") return true;
    const rows: any[] = await queryDB("SELECT can_view_bill_claims FROM users WHERE id = ?", [user.id]);
    if (rows.length > 0 && !!Number(rows[0].can_view_bill_claims)) return true;
    return (await getAdminModules(user.id)).includes("bill_claim");
  };

  // Edit (or resubmit) a claim — the employee, or the Admin who filed it for
  // them with Claim on Behalf. Same body as POST /api/bill-claims, plus
  // `version` (the one the form was opened with) and optional `remove_file`.
  app.post("/api/bill-claims/:id/edit", authenticateToken, async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM bill_claims WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Claim not found" });
      const uc = rows[0];
      const me = { id: Number(req.user.id), name: String(req.user.name || "") };
      if (Number(uc.user_id) === me.id) {
        if (!(await hasBillClaimAccess(req.user))) {
          return res.status(403).json({ error: "You don't have access to Bill Claim. Ask your Superadmin to grant it." });
        }
      } else if (!(Number(uc.filed_by) === me.id && (await hasModuleLayer(req.user, "bill_claim", "on_behalf")))) {
        return res.status(403).json({ error: "Only the employee, or whoever filed it for them, can edit this claim." });
      }
      const owner: any[] = await queryDB("SELECT id, name FROM users WHERE id = ?", [uc.user_id]);
      await submitBillClaim(req, res, { id: Number(uc.user_id), name: String(owner[0]?.name || "") }, null, uc, me);
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to save the claim" });
    }
  });

  // A claim's edit trail: submit / edit / return / reject / resubmit, who,
  // when, why, and what changed each time. Open to the employee, whoever filed
  // it for them, its approvers, and accounts with the Conveyance module.
  app.get("/api/bill-claims/:id/history", authenticateToken, async (req: any, res) => {
    try {
      const id = Number(req.params.id);
      const rows = await queryDB("SELECT id, user_id, filed_by FROM bill_claims WHERE id = ?", [id]);
      if (rows.length === 0) return res.status(404).json({ error: "Claim not found" });
      const uc = rows[0];
      const me = Number(req.user.id);
      let allowed = req.user.role === "superadmin" || Number(uc.user_id) === me || Number(uc.filed_by) === me;
      if (!allowed) allowed = (await getAdminModules(me)).some((m) => m === "bill_claim" || m === "approvals" || m === "disbursement");
      if (!allowed) {
        const request = (await claimRequests(queryDB, [id])).get(id);
        if (request) {
          let acted = false;
          try {
            acted = JSON.parse(request.actions_json || "[]").some((a: any) => Number(a.approver_id) === me);
          } catch {
            acted = false;
          }
          allowed = acted || (await getCurrentStepApprovers(request)).some((a) => Number(a.user_id) === me);
        }
      }
      if (!allowed) return res.status(403).json({ error: "You can't see this claim." });
      const hist: any[] = await queryDB(
        "SELECT id, action, actor_id, actor_name, reason, version, snapshot_json, created_at FROM bill_claim_history WHERE bill_claim_id = ? ORDER BY id",
        [id]
      );
      let prev: any = null;
      const out = hist.map((h: any) => {
        let snap: any = null;
        try {
          snap = JSON.parse(h.snapshot_json || "null");
        } catch {
          snap = null;
        }
        const changes = prev && snap && (h.action === "edited" || h.action === "resubmitted") ? diffSnapshots(prev, snap) : [];
        if (snap) prev = snap;
        return { id: h.id, action: h.action, actor_name: h.actor_name, reason: h.reason, version: h.version, created_at: h.created_at, changes, amount: snap?.amount ?? null };
      });
      res.json(out);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Conveyance -> Claim on Behalf. Finds the employee the claim is for; never
  // the filer themself (that is the normal self-service claim, and nobody —
  // the Superadmin included — makes a bill in their own name from here).
  const loadOnBehalfClaimant = async (req: any, res: any): Promise<{ id: number; name: string } | null> => {
    const userId = Number(req.params.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
      res.status(400).json({ error: "Select an employee." });
      return null;
    }
    if (userId === Number(req.user.id)) {
      res.status(403).json({ error: "You can't file a claim on behalf of yourself. Use your own Bill Claim." });
      return null;
    }
    const rows = await queryDB("SELECT id, name FROM users WHERE id = ?", [userId]);
    if (rows.length === 0) {
      res.status(404).json({ error: "Employee not found." });
      return null;
    }
    return { id: Number(rows[0].id), name: String(rows[0].name) };
  };

  app.get("/api/bill-claims/on-behalf/access", authenticateToken, requireAdmin, requireModule("bill_claim"), async (req: any, res) => {
    res.json({
      on_behalf: await hasModuleLayer(req.user, "bill_claim", "on_behalf"),
      edit: await hasModuleLayer(req.user, "bill_claim", "bill_edit"),
      delete: await hasModuleLayer(req.user, "bill_claim", "bill_delete")
    });
  });

  // The employee's Bill Claim Policy (date window, categories, dates already
  // claimed) — what GET /api/bill-claim-policy/mine gives the employee.
  app.get(
    "/api/bill-claims/on-behalf/:userId/policy",
    authenticateToken,
    requireAdmin,
    requireModule("bill_claim"),
    requireModuleLayer("bill_claim", "on_behalf"),
    async (req: any, res) => {
      try {
        const claimant = await loadOnBehalfClaimant(req, res);
        if (!claimant) return;
        const policy = await loadPolicy(queryDB);
        const today = todayInDhaka();
        // ?claim_id=: that employee's claim being edited (see /mine's twin).
        let editing: any = null;
        if (req.query.claim_id) {
          const rows: any[] = await queryDB("SELECT id, user_id, first_submitted_at, created_at FROM bill_claims WHERE id = ?", [Number(req.query.claim_id)]);
          if (rows.length && Number(rows[0].user_id) === claimant.id) editing = rows[0];
        }
        const win = dateWindow(policy, today, editing ? dhakaDate(editing.first_submitted_at || editing.created_at) : null);
        res.json({
          today,
          min_date: win.min,
          max_date: win.max,
          values: policy,
          categories: (await categoriesFor(queryDB, claimant.id)).filter((c) => c.is_active),
          locked_dates: await lockedDates(queryDB, claimant.id, today, win.min, win.max, policy, editing ? Number(editing.id) : null),
          today_claim_id: policy.one_claim_per_day && !editing ? await claimFiledOn(queryDB, claimant.id, today) : null
        });
      } catch (err: any) {
        res.status(500).json({ error: err.message });
      }
    }
  );

  // The employee's own check-in/outs that can still be referenced — what
  // GET /api/claims/available gives the employee.
  app.get(
    "/api/bill-claims/on-behalf/:userId/available-claims",
    authenticateToken,
    requireAdmin,
    requireModule("bill_claim"),
    requireModuleLayer("bill_claim", "on_behalf"),
    async (req: any, res) => {
      try {
        const claimant = await loadOnBehalfClaimant(req, res);
        if (!claimant) return;
        const rows = await queryDB(
          `SELECT c.* FROM claims c
            WHERE c.user_id = ? AND c.status = 'completed'
              AND NOT EXISTS (SELECT 1 FROM conveyance_bill_items i WHERE i.claim_id = c.id)
              AND NOT EXISTS (SELECT 1 FROM bill_claim_references r WHERE r.claim_id = c.id)
            ORDER BY c.check_in_at DESC`,
          [claimant.id]
        );
        res.json(rows.map((r: any) => ({ ...r, distance_km: r.distance_km !== null ? Number(r.distance_km) : null })));
      } catch (err: any) {
        res.status(500).json({ error: err.message });
      }
    }
  );

  app.post(
    "/api/bill-claims/on-behalf/:userId",
    authenticateToken,
    requireAdmin,
    requireModule("bill_claim"),
    requireModuleLayer("bill_claim", "on_behalf"),
    async (req: any, res) => {
      try {
        const claimant = await loadOnBehalfClaimant(req, res);
        if (!claimant) return;
        await submitBillClaim(req, res, claimant, { id: Number(req.user.id), name: req.user.name });
      } catch (err: any) {
        res.status(500).json({ error: err.message || "Failed to submit claim" });
      }
    }
  );

  // Adds `editable` / `lock_reason` (claimEditState) to each claim row, so the
  // employee's list shows Edit only where the server would accept it.
  async function attachEditState(rows: any[]): Promise<any[]> {
    if (!rows.length) return rows;
    const policy = await loadPolicy(queryDB);
    const requests = await claimRequests(queryDB, rows.map((r: any) => Number(r.id)));
    return rows.map((r: any) => {
      const st = claimEditState(r, requests.get(Number(r.id)) || null, policy);
      return { ...r, reclaim_allowed: !!Number(r.reclaim_allowed), version: Number(r.version || 1), editable: st.editable, edit_mode: st.mode, lock_reason: st.reason };
    });
  }

  // The calling user's own submission history, most recent first — powers the
  // "My Bill Claims" list on the Bill Claim card. In the phone
  // app only the last 3 months are sent (plus any claim not yet settled, whatever
  // its age); the website gets the whole history.
  app.get("/api/bill-claims/mine", authenticateToken, requireBillClaimAccess, async (req: any, res) => {
    try {
      const inApp = isAppSession(req.user, req);
      res.setHeader("X-History-Limited", inApp ? "3-months" : "none");
      const rows = await queryDB(
        `SELECT uc.id, uc.ref_no, uc.user_id, uc.claim_date, uc.from_date, uc.to_date, uc.category, uc.amount, uc.description,
                uc.file_name, uc.file_mimetype, (uc.file_data IS NOT NULL) AS has_file,
                uc.status, uc.admin_remarks, uc.reviewed_by, r.name AS reviewed_by_name, uc.reviewed_at,
                uc.created_at, uc.updated_at, i.id AS bill_item_id, i.bill_id, uc.filed_by, fb.name AS filed_by_name,
                uc.version, uc.edit_state, uc.return_reason, uc.reclaim_allowed, uc.first_submitted_at,
                cb.is_disbursed, cb.disbursed_at, cb.voucher_no, i.amount AS billed_amount
           FROM bill_claims uc
           LEFT JOIN users r ON r.id = uc.reviewed_by
           LEFT JOIN users fb ON fb.id = uc.filed_by
           LEFT JOIN conveyance_bill_items i ON i.bill_claim_id = uc.id
           LEFT JOIN conveyance_bills cb ON cb.id = i.bill_id
          WHERE uc.user_id = ?${inApp ? " AND (uc.status NOT IN ('approved', 'rejected') OR COALESCE(uc.claim_date, uc.created_at) >= NOW() - INTERVAL 3 MONTH)" : ""}
          ORDER BY uc.id DESC`,
        [req.user.id]
      );
      // Paid out or not follows the bill itself, so undoing a disbursement shows here at once.
      const withRefs = await attachBillClaimRefs(
        rows.map(({ billed_amount, ...r }: any) => {
          const paid = !!Number(r.is_disbursed);
          return {
            ...r,
            amount: Number(r.amount),
            has_file: !!r.has_file,
            is_disbursed: paid,
            disbursed_at: paid ? r.disbursed_at : null,
            voucher_no: paid ? r.voucher_no : null,
            disbursed_amount: paid ? Number(billed_amount) : null
          };
        })
      );
      const withApproval = await attachBillClaimApproval(withRefs);
      res.json(await attachEditState(await attachClaimItems(queryDB, withApproval)));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // System-wide list for the Admin Panel's Bill Claim tab (source
  // "bill_claim"), filterable by status/user — pending ones are what need
  // review. Visibility is also narrowed by the 'bill_claim' module's own
  // Department scope (Admin Panel -> Users -> Module Access -> "Conveyance
  // Claim Departments") — same convention GET /api/leave-applications/report
  // and GET /api/attendance/report/* use: a Superadmin, or an Admin/User
  // with no scope rows at all, sees every claim; a scoped account only ever
  // sees claims from accounts whose linked Employee Directory row has a
  // Department they've been granted. A claimant with no linked Employee row
  // (so no Department at all) is only ever visible to an unrestricted
  // viewer.
  app.get("/api/bill-claims", authenticateToken, requireAdmin, requireModule("bill_claim"), async (req: any, res) => {
    try {
      // ?since=YYYY-MM-DD: only claims dated on/after that day (the Admin
      // Dashboard's last three months).
      const since = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.since || "")) ? String(req.query.since) : null;
      // ?slim=1: just id, user, date, amount, status — no joins, attachments or approval
      // lookups (the Admin Dashboard only adds amounts up). Same Department scope as below.
      if (String(req.query.slim || "") === "1") {
        const [slimRows, slimEmployees] = await Promise.all([
          queryDB(
            `SELECT c.id, c.ref_no, c.user_id, u.name AS user_name, c.claim_date, c.category, c.amount, c.status
               FROM bill_claims c LEFT JOIN users u ON u.id = c.user_id ${since ? "WHERE c.claim_date >= ?" : ""} ORDER BY c.id DESC`,
            since ? [since] : []
          ),
          queryDB("SELECT user_id, department, employee_id FROM all_employees WHERE user_id IS NOT NULL")
        ]);
        const slimDept = new Map<number, string>();
        const slimCode = new Map<number, string>();
        for (const e of slimEmployees) {
          if (e.user_id != null && e.department) slimDept.set(Number(e.user_id), e.department);
          if (e.user_id != null && e.employee_id) slimCode.set(Number(e.user_id), e.employee_id);
        }
        const slimScope = req.user.role === "superadmin" ? null : await getBillClaimDeptScope(req.user.id);
        return res.json(
          slimRows
            .filter((r: any) => {
              if (!slimScope) return true;
              const dept = slimDept.get(Number(r.user_id)) || null;
              return !!dept && slimScope.includes(dept);
            })
            .map((r: any) => ({ ...r, amount: Number(r.amount), department: slimDept.get(Number(r.user_id)) || null, employee_code: slimCode.get(Number(r.user_id)) || null }))
        );
      }
      // Filtered in the database (status, person, date, the Department scope of a
      // scoped Admin) and capped — with tens of thousands of imported claims the
      // old "load everything, then filter" made this list slow and, past 65,535
      // claims, fail with "too many placeholders". ?limit= (default 5000, at
      // most 20000) takes the newest claims first.
      const status = req.query.status ? String(req.query.status) : null;
      const user_id = req.query.user_id ? Number(req.query.user_id) : null;
      const limit = Math.min(20000, Math.max(1, Math.floor(Number(req.query.limit)) || 5000));
      const deptScope = req.user.role === "superadmin" ? null : await getBillClaimDeptScope(req.user.id);
      if (deptScope && deptScope.length === 0) return res.json([]);
      const where: string[] = [];
      const params: any[] = [];
      if (since) { where.push("uc.claim_date >= ?"); params.push(since); }
      if (status) { where.push("uc.status = ?"); params.push(status); }
      if (user_id) { where.push("uc.user_id = ?"); params.push(user_id); }
      if (deptScope) {
        where.push(`uc.user_id IN (SELECT user_id FROM all_employees WHERE user_id IS NOT NULL AND department IN (${deptScope.map(() => "?").join(",")}))`);
        params.push(...deptScope);
      }
      const [rows, employees] = await Promise.all([
        queryDB(
          `SELECT uc.id, uc.ref_no, uc.user_id, u.name AS user_name, uc.claim_date, uc.from_date, uc.to_date, uc.category, uc.amount,
                  uc.description, uc.file_name, uc.file_mimetype, (uc.file_data IS NOT NULL) AS has_file,
                  uc.status, uc.admin_remarks, uc.reviewed_by, r.name AS reviewed_by_name, uc.reviewed_at,
                  uc.created_at, uc.updated_at, i.id AS bill_item_id, i.bill_id, uc.filed_by, fb.name AS filed_by_name,
                uc.version, uc.edit_state, uc.return_reason, uc.reclaim_allowed, uc.first_submitted_at
             FROM bill_claims uc
             LEFT JOIN users u ON u.id = uc.user_id
             LEFT JOIN users r ON r.id = uc.reviewed_by
             LEFT JOIN users fb ON fb.id = uc.filed_by
             LEFT JOIN conveyance_bill_items i ON i.bill_claim_id = uc.id
            ${where.length ? "WHERE " + where.join(" AND ") : ""}
            ORDER BY uc.id DESC
            LIMIT ${limit}`,
          params
        ),
        queryDB("SELECT user_id, department FROM all_employees WHERE user_id IS NOT NULL")
      ]);
      const departmentByUserId = new Map<number, string>();
      for (const e of employees) {
        if (e.user_id != null && e.department) departmentByUserId.set(Number(e.user_id), e.department);
      }
      const mapped = rows.map((r: any) => ({
        ...r,
        amount: Number(r.amount),
        has_file: !!r.has_file,
        department: departmentByUserId.get(Number(r.user_id)) || null
      }));
      // The lookups below take the claim ids in one IN (...) list, so they run in
      // slices — a list can never grow past the database's placeholder limit.
      const out: any[] = [];
      for (let i = 0; i < mapped.length; i += 3000) {
        const part = mapped.slice(i, i + 3000);
        const withRefs = await attachBillClaimRefs(part);
        const withApproval = await attachBillClaimApproval(withRefs);
        out.push(...(await attachEditState(await attachClaimItems(queryDB, withApproval))));
      }
      res.json(out);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Download/preview the attachment on a User Claim — the owner themself, or an
  // Admin with the "bill_claim" module, may fetch it.
  app.get("/api/bill-claims/:id/file", authenticateToken, async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM bill_claims WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Claim not found" });
      const uc = rows[0];
      const isOwner = Number(uc.user_id) === Number(req.user.id);
      if (!isOwner) {
        if (req.user.role !== "superadmin") {
          if (req.user.role !== "admin" && req.user.role !== "user") return res.status(403).json({ error: "Not authorized" });
          const modules = await getAdminModules(req.user.id);
          if (!modules.includes("bill_claim")) return res.status(403).json({ error: "Not authorized" });
        }
      }
      if (!uc.file_data) return res.status(404).json({ error: "No attachment on this claim" });
      const buffer: Buffer = Buffer.isBuffer(uc.file_data) ? uc.file_data : Buffer.from(uc.file_data);
      res.setHeader("Content-Type", uc.file_mimetype || "application/octet-stream");
      res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(uc.file_name || `claim_${uc.id}`)}"`);
      res.send(buffer);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // One receipt of one bill — the same people as the claim's own attachment
  // (the owner, an Admin with Bill Claim); approvers open it through
  // /api/approval-details/file?file=.
  app.get("/api/bill-claims/:id/item-files/:fileId", authenticateToken, async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT id, user_id FROM bill_claims WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Claim not found" });
      const uc = rows[0];
      if (Number(uc.user_id) !== Number(req.user.id) && req.user.role !== "superadmin") {
        if (req.user.role !== "admin" && req.user.role !== "user") return res.status(403).json({ error: "Not authorized" });
        const modules = await getAdminModules(req.user.id);
        if (!modules.includes("bill_claim")) return res.status(403).json({ error: "Not authorized" });
      }
      const f = ((await queryDB("SELECT file_name, file_mimetype, file_data FROM bill_claim_item_files WHERE id = ? AND bill_claim_id = ?", [req.params.fileId, uc.id])) || [])[0];
      if (!f) return res.status(404).json({ error: "Receipt not found" });
      const buffer: Buffer = Buffer.isBuffer(f.file_data) ? f.file_data : Buffer.from(f.file_data);
      res.setHeader("Content-Type", f.file_mimetype || "application/octet-stream");
      res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(f.file_name || `receipt_${req.params.fileId}`)}"`);
      res.setHeader("Cache-Control", "private, no-store");
      res.send(buffer);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Admin edit on a User Claim — corrects a typo'd Category/Amount/Description/
  // date range after the fact. When claim_refs are attached, Amount is always
  // re-derived from their sum (never taken from the request body) — the same
  // rule POST /api/bill-claims enforces on submit. If the claim is already
  // Approved and attached to a Conveyance Bill line item, that item's
  // date/particulars/amount are updated too, so the issued Bill never drifts
  // out of sync with the claim it came from.
  app.put("/api/bill-claims/:id", authenticateToken, requireAdmin, requireModuleLayer("bill_claim", "bill_edit"), async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM bill_claims WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Claim not found" });
      const uc = rows[0];
      // Same lock as the employee's own edit: nothing once the lock Layer has
      // approved it, never one's own claim, and never a higher amount.
      if (Number(uc.user_id) === Number(req.user.id)) {
        return res.status(403).json({ error: "You can't change a claim in your own name." });
      }
      const ucState = claimEditState(uc, (await claimRequests(queryDB, [Number(uc.id)])).get(Number(uc.id)) || null, await loadPolicy(queryDB));
      if (!ucState.editable) return res.status(400).json({ error: ucState.reason || "This claim is locked." });

      const { claim_date, from_date, to_date, category, amount, description } = req.body || {};
      if (!claim_date) return res.status(400).json({ error: "Claim Date is required." });
      const from = from_date || claim_date;
      const to = to_date || claim_date;
      if (String(to) < String(from)) {
        return res.status(400).json({ error: "To Date can't be before From Date." });
      }
      // A claim with bill lines keeps its categories and total from those
      // lines; the Admin edits its dates and description here.
      const itemRows = await queryDB("SELECT amount, category_name FROM bill_claim_items WHERE bill_claim_id = ?", [uc.id]);
      const hasItems = itemRows.length > 0;
      const editCategory = hasItems ? uc.category : category;
      if (!hasItems && editCategory !== uc.category) {
        const known = (await loadCategories(queryDB)).some((c) => c.is_active && c.name === editCategory);
        if (!known) return res.status(400).json({ error: "Select a valid Category." });
      }

      const refRows = await queryDB("SELECT amount FROM bill_claim_references WHERE bill_claim_id = ?", [uc.id]);
      let amt: number;
      if (hasItems) {
        const refsSum = refRows.reduce((sum: number, r: any) => sum + Number(r.amount), 0);
        // Claims filed since references became the Transport bill's own
        // amount already carry them in that bill — count them once.
        const inTransportBill =
          refRows.length > 0 && itemRows.some((r: any) => /transport/i.test(String(r.category_name || "")) && Math.abs(Number(r.amount) - refsSum) < 0.005);
        amt = itemRows.reduce((sum: number, r: any) => sum + Number(r.amount), 0) + (inTransportBill ? 0 : refsSum);
      } else if (refRows.length > 0) {
        // Referenced check-in/outs still drive the total — an Admin edits the
        // date/category/description here, not the Amount itself.
        amt = refRows.reduce((sum: number, r: any) => sum + Number(r.amount), 0);
      } else {
        amt = Number(amount);
        if (!Number.isFinite(amt) || amt <= 0) {
          return res.status(400).json({ error: "Claim Amount must be a positive number." });
        }
        if (amt > Number(uc.amount) + 0.005) {
          return res.status(400).json({ error: "The amount can only be lowered here, not raised." });
        }
      }
      const desc = typeof description === "string" ? description.trim().slice(0, 2000) : null;

      await queryDB(
        "UPDATE bill_claims SET claim_date = ?, from_date = ?, to_date = ?, category = ?, amount = ?, description = ?, version = version + 1 WHERE id = ?",
        [claim_date, from, to, editCategory, amt, desc, uc.id]
      );
      await recordClaimHistory(queryDB, Number(uc.id), "edited", { id: Number(req.user.id), name: String(req.user.name || "") }, "Edited by an Admin");

      if (uc.status === "approved") {
        const itemRows = await queryDB("SELECT id FROM conveyance_bill_items WHERE bill_claim_id = ?", [uc.id]);
        if (itemRows.length > 0) {
          const particulars = String(desc || `${editCategory} claim`).slice(0, 255);
          await queryDB("UPDATE conveyance_bill_items SET entry_date = ?, particulars = ?, amount = ? WHERE id = ?", [
            toDateOnlyString(claim_date),
            particulars,
            amt,
            itemRows[0].id
          ]);
        }
      }

      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to update claim" });
    }
  });

  // A User may withdraw their own claim while it's still Pending (mistaken entry,
  // duplicate, etc.) — once Approved/Rejected it's part of the review trail and
  // can no longer be removed from here. An Admin with the "bill_claim" module may
  // instead delete ANY claim regardless of status (e.g. a duplicate or mistaken
  // submission an Admin spots during review) — if it was already Approved and
  // attached to a Conveyance Bill, that line item is removed too, so the Bill's
  // total never keeps a stale amount around for a claim that no longer exists.
  app.delete("/api/bill-claims/:id", authenticateToken, async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM bill_claims WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Claim not found" });
      const uc = rows[0];

      const isOwner = Number(uc.user_id) === Number(req.user.id);
      let isAdmin = false;
      if (!isOwner) {
        if (req.user.role === "superadmin") {
          isAdmin = true;
        } else if (req.user.role === "admin" || (req.user.role === "user" && !req.user.onb)) {
          const modules = await getAdminModules(req.user.id);
          isAdmin = modules.includes("bill_claim");
        }
        // Deleting someone else's claim needs Bill Claim -> Delete.
        if (isAdmin && !(await hasModuleLayer(req.user, "bill_claim", "bill_delete"))) {
          return res.status(403).json({ error: "You don't have permission to delete claims. Ask your Superadmin to grant it." });
        }
      }

      const request = (await claimRequests(queryDB, [Number(uc.id)])).get(Number(uc.id)) || null;
      if (isOwner) {
        // Withdrawing is an edit too: only while the claim may still be edited.
        const st = claimEditState(uc, request, await loadPolicy(queryDB));
        if (!st.editable || uc.status === "rejected") {
          return res.status(400).json({ error: st.reason || "Only a claim that's still open for editing can be withdrawn." });
        }
      } else if (!isAdmin) {
        return res.status(403).json({ error: "This claim doesn't belong to you." });
      } else {
        // An Admin can't delete a claim whose bill has been paid out.
        const paid = await queryDB(
          "SELECT b.id FROM conveyance_bill_items i JOIN conveyance_bills b ON b.id = i.bill_id WHERE i.bill_claim_id = ? AND b.is_disbursed = 1",
          [req.params.id]
        );
        if (paid.length > 0) return res.status(400).json({ error: "This claim's bill has been disbursed — undo the disbursement first." });
      }

      await queryDB("DELETE FROM conveyance_bill_items WHERE bill_claim_id = ?", [req.params.id]);
      if (request) await queryDB("DELETE FROM approval_requests WHERE source_type = 'bill_claim' AND source_id = ?", [req.params.id]);
      await queryDB("DELETE FROM bill_claims WHERE id = ?", [req.params.id]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Legacy single-step Admin Approve/Reject on a Pending User Claim — only usable
  // when NO Approval Chain is configured (in that case POST /api/bill-claims
  // already auto-processed the claim immediately, so this mostly exists for very
  // old rows created before this endpoint existed) OR as a Superadmin override for
  // a claim that somehow has no Approval Request tracking it. Once a chain exists,
  // new claims route through POST /api/approvals/:id/act instead — this route
  // refuses to touch a claim that already has an Approval Request in flight, so
  // the two paths can never double-process the same claim.
  app.post("/api/bill-claims/:id/decision", authenticateToken, requireAdmin, requireModule("bill_claim"), async (req: any, res) => {
    try {
      const rows = await queryDB("SELECT * FROM bill_claims WHERE id = ?", [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Claim not found" });
      const uc = rows[0];
      if (uc.status !== "pending") return res.status(400).json({ error: "This claim has already been reviewed." });

      const existingRequest = await queryDB("SELECT id FROM approval_requests WHERE source_type = 'bill_claim' AND source_id = ?", [uc.id]);
      if (existingRequest.length > 0) {
        return res.status(400).json({ error: "This claim is going through the Approval Workflow — act on it from the Approvals tab instead." });
      }

      const { action, remarks, bill_id } = req.body || {};
      const trimmedRemarks = typeof remarks === "string" ? remarks.trim().slice(0, 1000) : null;

      if (action === "reject") {
        if (!trimmedRemarks) return res.status(400).json({ error: "Please give a reason so the User understands why." });
        await rejectBillClaimRecord(uc.id, req.user.id, trimmedRemarks);
        return res.json({ success: true, status: "rejected" });
      }

      if (action !== "approve") return res.status(400).json({ error: "action must be 'approve' or 'reject'" });

      const targetBillId = bill_id ? Number(bill_id) : null;
      const result = await finalizeBillClaimApproval(uc.id, req.user.id, targetBillId, trimmedRemarks);
      res.json({ success: true, status: "approved", bill_id: result.bill_id, bill_item_id: result.bill_item_id });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to record the decision" });
    }
  });
}