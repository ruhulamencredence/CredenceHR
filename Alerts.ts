/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Personal Alerts — split out of server.ts on purpose, same convention as
// profileRoutes.ts / holidayRoutes.ts: server.ts is already huge, so new
// features go in their own module from here on instead of growing it
// further. Registered from inside startServer() via registerAlertRoutes(),
// reusing that same request's `app`/`authenticateToken`/`queryDB` rather than
// creating a second Express app or a second DB connection.
//
// Purpose: a small, per-user notification inbox (bell icon + list, both on
// the web build and the Capacitor mobile app, since they share the same React
// code). Unlike every AdminModuleKey tab, this is NOT gated behind
// requireModule — every signed-in account gets it by default, no Superadmin
// grant needed. Something elsewhere in the app (right now: a Leave
// Application being Approved/Rejected) calls createAlert() below to drop a
// row in this account's inbox; the account only ever sees its OWN alerts.
//
// `type` is deliberately a plain string (not a DB enum) so more alert types
// can be added later without an ALTER TABLE each time. 'bill_claim'
// (Bill Claim submitted — the current-step approver is notified,
// same idea as the Leave Application Reliever alert) was the second type
// added, after 'leave_application'.

import type { Express } from "express";
import { sendPushToUserIds } from "./PushNotificationService";

export type AlertType = "leave_application" | "leave_approval" | "bill_claim" | "bill_claim_approval" | "conveyance_disbursed" | "asset_requisition" | "asset_approval" | "vehicle_requisition" | "vehicle_approval" | "grievance" | "disciplinary" | "resignation" | "exit_clearance" | "exit_offboarding" | "hr_action" | "hr_letter" | "hr_report" | "hr_request" | "site_attendance" | "zk_machine" | "device_request" | "task" | "mobile_bill" | "mobile_limit_approval" | "loan_request" | "loan_approval" | "payroll_approval" | "hr_reminder" | "assistant_support" | "target" | "mail" | "roster" | "document_sign" | "mpr_dispatch" | "password_request" | "profile_photo" | "app_update" | "notice_draft" | "requisition" | "interview" | "meeting_calendar" | "site_photos";

export interface AlertRow {
  id: number;
  user_id: number;
  type: AlertType;
  title: string;
  message: string;
  related_type: string | null;
  related_id: number | null;
  is_read: boolean;
  created_at: string;
}

interface AlertRouteDeps {
  authenticateToken: any;
  queryDB: (sql: string, params?: any[]) => Promise<any>;
}

// Self-healing migration — same pattern as every other table in server.ts's
// ensureSchemaMigrations(): CREATE TABLE IF NOT EXISTS means a normal server
// restart is enough to pick this up on an already-running database, no
// manual SQL required.
export async function ensureAlertsSchema(dbPool: any): Promise<void> {
  if (!dbPool) return;
  try {
    await dbPool.query(`
      CREATE TABLE IF NOT EXISTS alerts (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        type VARCHAR(50) NOT NULL,
        title VARCHAR(200) NOT NULL,
        message TEXT NOT NULL,
        related_type VARCHAR(50) NULL,
        related_id INT NULL,
        is_read TINYINT(1) NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        INDEX idx_alerts_user_unread (user_id, is_read)
      )
    `);
  } catch (err: any) {
    console.warn("⚠️ Could not ensure alerts table exists: " + err.message);
  }
  // The bell popup's own "Clear all" / remove only hides alerts there; the
  // Alerts page keeps showing them.
  try {
    await dbPool.query("ALTER TABLE alerts ADD COLUMN hidden_in_bell TINYINT(1) NOT NULL DEFAULT 0");
  } catch (err: any) {
    if (!/Duplicate column/i.test(err.message || "")) console.warn("⚠️ Could not add alerts.hidden_in_bell: " + err.message);
  }
}

// Live refresh: open pages (Ride Status, My Leave, Approve Applications…)
// reload themselves when something of theirs changes, without a page
// reload. server.ts hands over its Socket.IO server; every alert, and every
// approval step (notifyRecordChanged from performApprovalAction), tells the
// accounts involved over their socket ("records:changed").
let alertsIo: { to: (room: string) => { emit: (ev: string, data: any) => void } } | null = null;
export function setAlertsIo(io: typeof alertsIo) {
  alertsIo = io;
}
export function notifyRecordChanged(userIds: number[], info: { type?: string; relatedType?: string | null; relatedId?: number | null }) {
  if (!alertsIo) return;
  const payload = { type: info.type || null, related_type: info.relatedType || null, related_id: info.relatedId ?? null };
  for (const id of new Set(userIds.map(Number).filter((n) => n > 0))) {
    try {
      alertsIo.to(`user:${id}`).emit("records:changed", payload);
    } catch {
      // A socket hiccup never affects the change itself.
    }
  }
}

// Called from elsewhere in server.ts (e.g. the Leave Application
// approve/reject handler) whenever something worth notifying one account
// about happens. Fails soft — a notification that couldn't be written should
// never take down the action that triggered it (the leave decision itself
// already succeeded by the time this runs).
export async function createAlert(
  queryDB: (sql: string, params?: any[]) => Promise<any>,
  params: {
    userId: number;
    type: AlertType;
    title: string;
    message: string;
    relatedType?: string;
    relatedId?: number;
  }
): Promise<void> {
  try {
    await queryDB(
      "INSERT INTO alerts (user_id, type, title, message, related_type, related_id) VALUES (?, ?, ?, ?, ?, ?)",
      [
        params.userId,
        params.type,
        params.title,
        params.message,
        params.relatedType || null,
        params.relatedId ?? null
      ]
    );
  } catch (err: any) {
    console.warn("⚠️ Could not write alert: " + err.message);
    return;
  }
  notifyRecordChanged([params.userId], { type: params.type, relatedType: params.relatedType, relatedId: params.relatedId });
  // Fire-and-forget — never awaited by the caller, same reasoning as
  // ChatRoutes.ts's notifyNewMessage: a push failure never affects the
  // alert itself, which is already in this account's inbox by the time
  // this runs. No-ops entirely until FIREBASE_SERVICE_ACCOUNT_JSON is set
  // (see PushNotificationService.ts).
  void sendPushToUserIds(queryDB, [params.userId], params.title, params.message, {
    type: params.type,
    relatedType: params.relatedType || "",
    relatedId: params.relatedId != null ? String(params.relatedId) : ""
  });
}

export function registerAlertRoutes(app: Express, deps: AlertRouteDeps) {
  const { authenticateToken, queryDB } = deps;

  // GET /api/alerts — this account's own inbox, newest first. No module gate:
  // every signed-in account (User/Admin/Superadmin) always has this. Capped
  // at 50 so the bell dropdown stays fast; older read alerts just fall off.
  // ?bell=1 (the bell popup) leaves out what was cleared from the popup.
  const bellOnly = (req: any) => String(req.query?.bell || "") === "1";
  app.get("/api/alerts", authenticateToken, async (req: any, res) => {
    try {
      // ?page= (the Alerts page): every alert this account ever got, a page
      // at a time, with All / Unread / Read and their counts.
      if (req.query?.page !== undefined) {
        const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
        const size = Math.min(200, Math.max(1, Math.floor(Number(req.query.page_size)) || 50));
        const show = String(req.query.show || "all");
        const where = show === "unread" ? " AND is_read = 0" : show === "read" ? " AND is_read = 1" : "";
        const counts: any = await queryDB("SELECT COUNT(*) AS total, COALESCE(SUM(is_read = 0), 0) AS unread FROM alerts WHERE user_id = ?", [req.user.id]);
        const total = Number(counts[0]?.total || 0);
        const unread = Number(counts[0]?.unread || 0);
        const rows: any = await queryDB(
          `SELECT * FROM alerts WHERE user_id = ?${where} ORDER BY created_at DESC, id DESC LIMIT ${size} OFFSET ${(page - 1) * size}`,
          [req.user.id]
        );
        return res.json({
          alerts: rows.map((r: any) => ({ ...r, is_read: !!r.is_read })),
          page,
          page_size: size,
          total,
          unread,
          read: total - unread,
          shown_total: show === "unread" ? unread : show === "read" ? total - unread : total
        });
      }
      const rows: any = await queryDB(
        bellOnly(req)
          ? "SELECT * FROM alerts WHERE user_id = ? AND hidden_in_bell = 0 ORDER BY created_at DESC LIMIT 50"
          : "SELECT * FROM alerts WHERE user_id = ? ORDER BY created_at DESC LIMIT 50",
        [req.user.id]
      );
      res.json(rows.map((r: any) => ({ ...r, is_read: !!r.is_read })));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // GET /api/alerts/unread-count — lightweight poll target for the bell's
  // badge, so the whole list doesn't need re-fetching just to check for
  // something new.
  app.get("/api/alerts/unread-count", authenticateToken, async (req: any, res) => {
    try {
      const rows: any = await queryDB(
        bellOnly(req)
          ? "SELECT COUNT(*) AS cnt FROM alerts WHERE user_id = ? AND is_read = 0 AND hidden_in_bell = 0"
          : "SELECT COUNT(*) AS cnt FROM alerts WHERE user_id = ? AND is_read = 0",
        [req.user.id]
      );
      res.json({ count: Number(rows[0]?.cnt || 0) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/alerts/:id/read — mark one of THIS account's own alerts read
  // (the WHERE user_id guard stops anyone from marking someone else's).
  app.post("/api/alerts/:id/read", authenticateToken, async (req: any, res) => {
    try {
      await queryDB("UPDATE alerts SET is_read = 1 WHERE id = ? AND user_id = ?", [req.params.id, req.user.id]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/alerts/:id/unread — the Alerts page's "Mark unread" (own alert only).
  app.post("/api/alerts/:id/unread", authenticateToken, async (req: any, res) => {
    try {
      await queryDB("UPDATE alerts SET is_read = 0 WHERE id = ? AND user_id = ?", [req.params.id, req.user.id]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/alerts/read-all — the bell dropdown's "Mark all read".
  app.post("/api/alerts/read-all", authenticateToken, async (req: any, res) => {
    try {
      await queryDB("UPDATE alerts SET is_read = 1 WHERE user_id = ? AND is_read = 0", [req.user.id]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/alerts/bell-clear — the bell popup's "Clear all": hides this
  // account's alerts from the popup only (the Alerts page still lists them).
  app.post("/api/alerts/bell-clear", authenticateToken, async (req: any, res) => {
    try {
      await queryDB("UPDATE alerts SET hidden_in_bell = 1 WHERE user_id = ?", [req.user.id]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // POST /api/alerts/:id/bell-hide — one alert out of the popup only.
  app.post("/api/alerts/:id/bell-hide", authenticateToken, async (req: any, res) => {
    try {
      await queryDB("UPDATE alerts SET hidden_in_bell = 1 WHERE id = ? AND user_id = ?", [req.params.id, req.user.id]);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // No DELETE: an alert is never removed — the bell popup only hides it
  // (bell-clear / bell-hide above) and the Alerts page keeps every one.
}
