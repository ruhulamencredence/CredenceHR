/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Credence Mail — the mail client, inside CredenceHR (ported from the
// separate credence-mail app, without its Ollama AI; see
// docs/CREDENCE_MAIL_PLAN.md).
//
// Each CredenceHR account connects its own mailbox(es) once (IMAP to read,
// SMTP to send — cPanel credencehousinglimited.com, Gmail, Outlook, Zoho or
// any custom host). The password is kept encrypted (AES-256-GCM, key from
// MAIL_ENCRYPTION_KEY — there is no built-in key). Mail is copied into
// mail_messages by UID, folder by folder, so lists and search are fast and
// work offline from the mail server; attachments of received mail
// are kept here too as it arrives (older mail: the first time one is opened).
//
// Access: users.can_use_mail (Self Service switch, OFF by default, Admin
// Panel -> Users -> Module Access); the Superadmin always has it. Every row
// belongs to one CredenceHR user and every query is filtered by it — nobody
// can read or send from someone else's mailbox.
//
// Scale (~1,500 staff): IMAP connections are opened only for people who are
// online (a live IDLE watcher, background-jobs worker only) or when someone
// syncs; a global cap (MAIL_MAX_IMAP, default 20) limits how many sync at
// once. New mail is announced over Socket.IO ("mail:new" to user:<id>), which
// works across PM2 workers with the Redis adapter.

import { smtpAddress } from "./smtpAddress";
import type { Express } from "express";
import type { Server as SocketIOServer } from "socket.io";
import crypto from "crypto";
import nodemailer from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { runsBackgroundJobs } from "./jobRunner";
import { createAlert } from "./Alerts";
import { currentAppMask } from "./AppAccess";

type QueryDB = (sql: string, params?: any[]) => Promise<any>;

interface MailDeps {
  authenticateToken: any;
  queryDB: QueryDB;
  isMySQL: () => boolean;
  // Admin Panel -> Mail Administration (module "mail_admin", server.ts).
  requireModuleLayer: (moduleKey: any, layer: any) => any;
  hasModuleLayer: (user: any, moduleKey: any, layer: string) => Promise<boolean>;
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------
export async function ensureMailSchema(dbPool: any): Promise<void> {
  const run = async (label: string, sql: string, ignore: string[] = []) => {
    try {
      await dbPool.query(sql);
    } catch (err: any) {
      if (!ignore.includes(err.code)) console.warn(`⚠️ Credence Mail (${label}): ${err.message}`);
    }
  };
  // Self Service switch, OFF until turned on per account in Module Access.
  await run("users.can_use_mail", "ALTER TABLE users ADD COLUMN can_use_mail TINYINT(1) NOT NULL DEFAULT 0", ["ER_DUP_FIELDNAME"]);
  // Mailboxes -> Email Directory tab, its own switch (also OFF by default).
  await run("users.can_view_mail_directory", "ALTER TABLE users ADD COLUMN can_view_mail_directory TINYINT(1) NOT NULL DEFAULT 0", ["ER_DUP_FIELDNAME"]);
  const tables: [string, string][] = [
    [
      "mail_accounts",
      `CREATE TABLE IF NOT EXISTS mail_accounts (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        email VARCHAR(255) NOT NULL,
        display_name VARCHAR(255) NULL,
        provider VARCHAR(40) NOT NULL DEFAULT 'custom',
        imap_host VARCHAR(255) NOT NULL,
        imap_port INT NOT NULL DEFAULT 993,
        imap_secure TINYINT(1) NOT NULL DEFAULT 1,
        smtp_host VARCHAR(255) NOT NULL,
        smtp_port INT NOT NULL DEFAULT 465,
        smtp_secure TINYINT(1) NOT NULL DEFAULT 1,
        username VARCHAR(255) NOT NULL,
        password_enc TEXT NOT NULL,
        tls_insecure TINYINT(1) NOT NULL DEFAULT 0,
        folders_json TEXT NULL,
        is_default TINYINT(1) NOT NULL DEFAULT 0,
        last_sync_at DATETIME NULL,
        last_error VARCHAR(500) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_mail_account (user_id, email),
        KEY idx_mail_account_user (user_id)
      ) DEFAULT CHARSET=utf8mb4`
    ],
    [
      "mail_folder_state",
      `CREATE TABLE IF NOT EXISTS mail_folder_state (
        account_id INT NOT NULL,
        role VARCHAR(20) NOT NULL,
        path VARCHAR(255) NOT NULL,
        uidvalidity BIGINT NOT NULL DEFAULT 0,
        last_uid BIGINT NOT NULL DEFAULT 0,
        PRIMARY KEY (account_id, role)
      ) DEFAULT CHARSET=utf8mb4`
    ],
    [
      "mail_messages",
      `CREATE TABLE IF NOT EXISTS mail_messages (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        account_id INT NOT NULL,
        folder_role VARCHAR(20) NULL,
        uid BIGINT NULL,
        message_id VARCHAR(500) NULL,
        in_reply_to VARCHAR(500) NULL,
        refs TEXT NULL,
        thread_id VARCHAR(64) NOT NULL,
        from_name VARCHAR(255) NULL,
        from_email VARCHAR(255) NULL,
        to_json TEXT NULL,
        cc_json TEXT NULL,
        bcc_json TEXT NULL,
        subject TEXT NULL,
        body MEDIUMTEXT NULL,
        snippet VARCHAR(300) NULL,
        mail_date DATETIME NOT NULL,
        is_read TINYINT(1) NOT NULL DEFAULT 0,
        is_starred TINYINT(1) NOT NULL DEFAULT 0,
        is_important TINYINT(1) NOT NULL DEFAULT 0,
        labels_json TEXT NULL,
        category VARCHAR(30) NOT NULL DEFAULT 'primary',
        attachments_json TEXT NULL,
        has_attachments TINYINT(1) NOT NULL DEFAULT 0,
        scheduled_at DATETIME NULL,
        send_error VARCHAR(500) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_mail_uid (account_id, folder_role, uid),
        KEY idx_mail_list (user_id, account_id, mail_date),
        KEY idx_mail_msgid (account_id, message_id(191)),
        KEY idx_mail_scheduled (scheduled_at)
      ) DEFAULT CHARSET=utf8mb4`
    ],
    [
      "mail_files",
      `CREATE TABLE IF NOT EXISTS mail_files (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        message_id BIGINT NOT NULL,
        idx INT NOT NULL,
        name VARCHAR(255) NOT NULL,
        mime VARCHAR(150) NULL,
        size INT NOT NULL DEFAULT 0,
        data LONGBLOB NULL,
        KEY idx_mail_files_msg (message_id)
      ) DEFAULT CHARSET=utf8mb4`
    ],
    [
      "mail_templates",
      `CREATE TABLE IF NOT EXISTS mail_templates (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        title VARCHAR(255) NOT NULL,
        subject VARCHAR(500) NULL,
        body MEDIUMTEXT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        KEY idx_mail_tpl_user (user_id)
      ) DEFAULT CHARSET=utf8mb4`
    ],
    [
      "mail_filters",
      `CREATE TABLE IF NOT EXISTS mail_filters (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        name VARCHAR(255) NOT NULL,
        conditions_json TEXT NOT NULL,
        actions_json TEXT NOT NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        KEY idx_mail_filter_user (user_id)
      ) DEFAULT CHARSET=utf8mb4`
    ],
    [
      "mail_tasks",
      `CREATE TABLE IF NOT EXISTS mail_tasks (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        title VARCHAR(500) NOT NULL,
        due_date VARCHAR(40) NULL,
        completed TINYINT(1) NOT NULL DEFAULT 0,
        email_id BIGINT NULL,
        email_subject VARCHAR(500) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        KEY idx_mail_task_user (user_id)
      ) DEFAULT CHARSET=utf8mb4`
    ],
    [
      "mail_events",
      `CREATE TABLE IF NOT EXISTS mail_events (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        title VARCHAR(500) NOT NULL,
        start_at VARCHAR(40) NOT NULL,
        end_at VARCHAR(40) NOT NULL,
        description TEXT NULL,
        location VARCHAR(255) NULL,
        email_id BIGINT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        KEY idx_mail_event_user (user_id)
      ) DEFAULT CHARSET=utf8mb4`
    ],
    [
      "mail_contacts",
      `CREATE TABLE IF NOT EXISTS mail_contacts (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        name VARCHAR(255) NOT NULL,
        email VARCHAR(255) NOT NULL,
        phone VARCHAR(80) NULL,
        company VARCHAR(255) NULL,
        notes TEXT NULL,
        avatar_color VARCHAR(50) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        KEY idx_mail_contact_user (user_id)
      ) DEFAULT CHARSET=utf8mb4`
    ],
    [
      "mail_settings",
      `CREATE TABLE IF NOT EXISTS mail_settings (
        user_id INT PRIMARY KEY,
        signatures_json MEDIUMTEXT NULL,
        vacation_json TEXT NULL,
        blocked_json TEXT NULL,
        layout_json TEXT NULL,
        language VARCHAR(50) NULL,
        timezone VARCHAR(80) NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) DEFAULT CHARSET=utf8mb4`
    ],
    [
      "mail_signature_images",
      `CREATE TABLE IF NOT EXISTS mail_signature_images (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        token CHAR(32) NOT NULL,
        mime VARCHAR(80) NOT NULL,
        data MEDIUMBLOB NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        KEY idx_mail_sig_user (user_id)
      ) DEFAULT CHARSET=utf8mb4`
    ],
    [
      // Admin Panel -> Mail Administration: every mailbox opened and every
      // password shown, by whom and when.
      "mail_admin_log",
      `CREATE TABLE IF NOT EXISTS mail_admin_log (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        actor_user_id INT NOT NULL,
        target_user_id INT NOT NULL,
        account_id INT NULL,
        action VARCHAR(20) NOT NULL,
        ip VARCHAR(64) NULL,
        created_at DATETIME NOT NULL,
        KEY idx_mail_admin_log_target (target_user_id, created_at),
        KEY idx_mail_admin_log_actor (actor_user_id, created_at)
      ) DEFAULT CHARSET=utf8mb4`
    ],
    [
      "mail_vacation_log",
      `CREATE TABLE IF NOT EXISTS mail_vacation_log (
        account_id INT NOT NULL,
        sender VARCHAR(255) NOT NULL,
        sent_at DATETIME NOT NULL,
        PRIMARY KEY (account_id, sender)
      ) DEFAULT CHARSET=utf8mb4`
    ]
  ];
  for (const [label, sql] of tables) await run(label, sql);
  // Internal delivery (mail between our own mailboxes stays inside
  // CredenceHR; see "Internal delivery" below): one row of settings for the
  // whole system, attachments kept once however many colleagues get them.
  await run(
    "mail_system_settings",
    `CREATE TABLE IF NOT EXISTS mail_system_settings (
      id INT PRIMARY KEY,
      internal_delivery TINYINT(1) NOT NULL DEFAULT 1,
      internal_domains VARCHAR(1000) NOT NULL DEFAULT 'credencehousinglimited.com',
      updated_by INT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) DEFAULT CHARSET=utf8mb4`
  );
  await run(
    "mail_blobs",
    `CREATE TABLE IF NOT EXISTS mail_blobs (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      sha256 CHAR(64) NOT NULL,
      size INT NOT NULL DEFAULT 0,
      data LONGBLOB NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_mail_blob_sha (sha256)
    ) DEFAULT CHARSET=utf8mb4`
  );
  await run("mail_files.blob_id", "ALTER TABLE mail_files ADD COLUMN blob_id BIGINT NULL", ["ER_DUP_FIELDNAME"]);
  await run("mail_files.blob_id index", "ALTER TABLE mail_files ADD KEY idx_mail_files_blob (blob_id)", ["ER_DUP_KEYNAME"]);
  // 1 = this copy came / went inside CredenceHR, not through the mail server.
  // An inside-only mailbox held for an Employee with no login yet (user_id 0).
  await run("mail_accounts.employee_id", "ALTER TABLE mail_accounts ADD COLUMN employee_id INT NULL", ["ER_DUP_FIELDNAME"]);
  // Senders whose pictures always show (no "Show pictures" each time).
  await run("mail_settings.picture_senders_json", "ALTER TABLE mail_settings ADD COLUMN picture_senders_json TEXT NULL", ["ER_DUP_FIELDNAME"]);
  await run("mail_messages.via_server", "ALTER TABLE mail_messages ADD COLUMN via_server TINYINT(1) NOT NULL DEFAULT 0", ["ER_DUP_FIELDNAME"]);
  await run("mail_settings.send_via_server", "ALTER TABLE mail_settings ADD COLUMN send_via_server TINYINT(1) NOT NULL DEFAULT 0", ["ER_DUP_FIELDNAME"]);
  // "Send through the mail server" is on by default for everyone (26 Nov 2026,
  // owner's decision); a person who wants an inside (internal) mail unticks it,
  // or turns off "Always use this for new mails". Once: while the column's
  // default is still 0, nobody had chosen it yet (the option is a day old), so
  // everyone moves to 1 and the default becomes 1.
  try {
    const [col]: any = await dbPool.query("SELECT COLUMN_DEFAULT AS d FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'mail_settings' AND column_name = 'send_via_server'");
    if (col.length && String(col[0].d ?? col[0].D) === "0") {
      await dbPool.query("UPDATE mail_settings SET send_via_server = 1");
      await dbPool.query("ALTER TABLE mail_settings ALTER COLUMN send_via_server SET DEFAULT 1");
    }
  } catch (e: any) {
    console.warn(`⚠️ Credence Mail (send_via_server default): ${e.message}`);
  }
  await run("mail_messages.via_internal", "ALTER TABLE mail_messages ADD COLUMN via_internal TINYINT(1) NOT NULL DEFAULT 0", ["ER_DUP_FIELDNAME"]);
  // A colleague who hasn't connected their mailbox in Credence Mail (or
  // can't open it): 'server' = the mail goes through the mail server to
  // their real mailbox (default); 'inside' = held in an inside-only mailbox
  // in CredenceHR as before.
  await run(
    "mail_system_settings.unconnected_route",
    "ALTER TABLE mail_system_settings ADD COLUMN unconnected_route VARCHAR(10) NOT NULL DEFAULT 'server'",
    ["ER_DUP_FIELDNAME"]
  );
  // The Website / Facebook / LinkedIn links of the Credence design signature
  // (Mail Administration -> Signature). NULL = the built-in address; '' = no such link.
  await run("mail_system_settings.sig_website", "ALTER TABLE mail_system_settings ADD COLUMN sig_website VARCHAR(300) NULL", ["ER_DUP_FIELDNAME"]);
  await run("mail_system_settings.sig_facebook", "ALTER TABLE mail_system_settings ADD COLUMN sig_facebook VARCHAR(300) NULL", ["ER_DUP_FIELDNAME"]);
  await run("mail_system_settings.sig_linkedin", "ALTER TABLE mail_system_settings ADD COLUMN sig_linkedin VARCHAR(300) NULL", ["ER_DUP_FIELDNAME"]);
  // References chain, so a reply to a reply stays in the same conversation.
  await run("mail_messages.refs", "ALTER TABLE mail_messages ADD COLUMN refs TEXT NULL AFTER in_reply_to", ["ER_DUP_FIELDNAME"]);
  // When read / star was last changed here (UTC). The mail server is told in
  // the background; until it has surely caught up, a sync must not put back
  // what the server still says (see the flag reconcile in the sync).
  await run("mail_messages.flags_changed_at", "ALTER TABLE mail_messages ADD COLUMN flags_changed_at DATETIME NULL", ["ER_DUP_FIELDNAME"]);
  // The send queue (Outbox): a mail sent from Credence Mail waits here until it has gone, and is tried
  // again when the mail server is briefly unreachable. send_state: 'queued' (waiting / will retry at
  // next_attempt_at) or 'sending' (taken by a worker at send_claimed_at); NULL once sent or given up.
  // external_sent_at: the mail server already took it, so a retry after a later step failed never sends
  // it to the outside people twice.
  await run("mail_messages.send_state", "ALTER TABLE mail_messages ADD COLUMN send_state VARCHAR(12) NULL", ["ER_DUP_FIELDNAME"]);
  await run("mail_messages.send_attempts", "ALTER TABLE mail_messages ADD COLUMN send_attempts INT NOT NULL DEFAULT 0", ["ER_DUP_FIELDNAME"]);
  await run("mail_messages.next_attempt_at", "ALTER TABLE mail_messages ADD COLUMN next_attempt_at DATETIME NULL", ["ER_DUP_FIELDNAME"]);
  await run("mail_messages.send_claimed_at", "ALTER TABLE mail_messages ADD COLUMN send_claimed_at DATETIME NULL", ["ER_DUP_FIELDNAME"]);
  await run("mail_messages.external_sent_at", "ALTER TABLE mail_messages ADD COLUMN external_sent_at DATETIME NULL", ["ER_DUP_FIELDNAME"]);
  await run("mail_messages.idx_mail_send_queue", "ALTER TABLE mail_messages ADD KEY idx_mail_send_queue (send_state, next_attempt_at)", ["ER_DUP_KEYNAME"]);
  // Groups (see "Groups" below). Central: one address on our domain that
  // reaches every member, set up in Mail Administration. Personal: a named
  // list of addresses in someone's own Credence Mail (users.can_use_mail_groups).
  await run(
    "mail_groups",
    `CREATE TABLE IF NOT EXISTS mail_groups (
      id INT AUTO_INCREMENT PRIMARY KEY,
      email VARCHAR(255) NOT NULL,
      name VARCHAR(255) NOT NULL,
      description VARCHAR(1000) NULL,
      members_json MEDIUMTEXT NULL,
      all_employees TINYINT(1) NOT NULL DEFAULT 0,
      departments_json TEXT NULL,
      send_policy VARCHAR(16) NOT NULL DEFAULT 'members',
      senders_json TEXT NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_by INT NULL,
      updated_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_mail_group_email (email)
    ) DEFAULT CHARSET=utf8mb4`
  );
  await run(
    "mail_personal_groups",
    `CREATE TABLE IF NOT EXISTS mail_personal_groups (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      name VARCHAR(255) NOT NULL,
      members_json MEDIUMTEXT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      KEY idx_mail_personal_groups_user (user_id)
    ) DEFAULT CHARSET=utf8mb4`
  );
  await run("users.can_use_mail_groups", "ALTER TABLE users ADD COLUMN can_use_mail_groups TINYINT(1) NOT NULL DEFAULT 0", ["ER_DUP_FIELDNAME"]);
  // My folders: the person's own folders, real folders on their mail server
  // (also seen in Outlook / the phone's mail app). Part of Credence Mail —
  // whoever has Mail has them. A message in one has folder_role "f:<id>" and
  // the label "Folder:<id>".
  await run(
    "mail_folders",
    `CREATE TABLE IF NOT EXISTS mail_folders (
      id INT AUTO_INCREMENT PRIMARY KEY,
      account_id INT NOT NULL,
      user_id INT NOT NULL,
      path VARCHAR(500) NOT NULL,
      name VARCHAR(255) NOT NULL,
      parent_id INT NULL,
      selectable TINYINT(1) NOT NULL DEFAULT 1,
      system_role VARCHAR(20) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_mail_folder_path (account_id, path(191)),
      KEY idx_mail_folders_user (user_id)
    ) DEFAULT CHARSET=utf8mb4`
  );
  // Sent / Trash / Spam / Drafts that hold folders of their own (Roundcube,
  // Outlook: "Sent > Monthly Reports > Zone-1"): kept as a heading in the tree.
  await run("mail_folders.system_role", "ALTER TABLE mail_folders ADD COLUMN system_role VARCHAR(20) NULL AFTER selectable", ["ER_DUP_FIELDNAME"]);
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const toDb = (d: Date | string | null | undefined): string => {
  const x = d instanceof Date ? d : d ? new Date(d) : new Date();
  return (Number.isNaN(x.getTime()) ? new Date() : x).toISOString().slice(0, 19).replace("T", " ");
};
// mail_date / scheduled_at are stored in UTC.
const fromDb = (s: any): string | null => (s ? `${String(s).slice(0, 19).replace(" ", "T")}Z` : null);
const parseJson = <T>(s: any, fallback: T): T => {
  if (s === null || s === undefined || s === "") return fallback;
  try {
    return JSON.parse(String(s)) as T;
  } catch {
    return fallback;
  }
};
const str = (v: any, max = 255) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const EMAIL_RE = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;
const isEmail = (s: string) => EMAIL_RE.test(s);
const splitAddresses = (v: any): string[] =>
  (Array.isArray(v) ? v : String(v || "").split(/[,;]/))
    .map((x: any) => String(x || "").trim())
    .filter(Boolean)
    .map((x: string) => {
      const m = /<([^>]+)>/.exec(x);
      return (m ? m[1] : x).trim();
    })
    .filter(isEmail)
    .slice(0, 200);
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const bad = (message: string, status = 400) => Object.assign(new Error(message), { status });
const isCertError = (e: any) =>
  ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "CERT_HAS_EXPIRED", "ERR_TLS_CERT_ALTNAME_INVALID"].includes(e?.code) ||
  /certificate/i.test(String(e?.message || ""));

// Built-in mail settings for common providers; anything else uses the
// address's own domain for both IMAP and SMTP (the cPanel default).
const PRESETS: Record<string, { imapHost: string; imapPort: number; imapSecure: boolean; smtpHost: string; smtpPort: number; smtpSecure: boolean }> = {
  gmail: { imapHost: "imap.gmail.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.gmail.com", smtpPort: 465, smtpSecure: true },
  outlook: { imapHost: "outlook.office365.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.office365.com", smtpPort: 587, smtpSecure: false },
  yahoo: { imapHost: "imap.mail.yahoo.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.mail.yahoo.com", smtpPort: 465, smtpSecure: true },
  zoho: { imapHost: "imap.zoho.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.zoho.com", smtpPort: 465, smtpSecure: true },
  credence: { imapHost: "credencehousinglimited.com", imapPort: 993, imapSecure: true, smtpHost: "credencehousinglimited.com", smtpPort: 465, smtpSecure: true }
};
const detectProvider = (email: string) => {
  const d = (email.split("@")[1] || "").toLowerCase();
  if (d === "gmail.com" || d === "googlemail.com") return "gmail";
  if (/(outlook|hotmail|live)\./.test(d)) return "outlook";
  if (d.startsWith("yahoo.")) return "yahoo";
  if (d.startsWith("zoho.")) return "zoho";
  if (d === "credencehousinglimited.com") return "credence";
  return "custom";
};

// ---------------------------------------------------------------------------
// Password encryption — AES-256-GCM, key from MAIL_ENCRYPTION_KEY only.
// ---------------------------------------------------------------------------
function mailKey(): Buffer | null {
  const raw = String(process.env.MAIL_ENCRYPTION_KEY || "").trim();
  if (!raw) return null;
  if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, "hex");
  if (raw.length < 16) return null;
  return crypto.createHash("sha256").update(raw).digest();
}
function encryptSecret(plain: string): string {
  const key = mailKey();
  if (!key) throw bad("Credence Mail isn't set up on the server yet (MAIL_ENCRYPTION_KEY is missing). Ask the system administrator.", 503);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `v1:${iv.toString("hex")}:${c.getAuthTag().toString("hex")}:${enc.toString("hex")}`;
}
function decryptSecret(stored: string): string {
  const key = mailKey();
  if (!key) throw bad("Credence Mail isn't set up on the server (MAIL_ENCRYPTION_KEY is missing).", 503);
  const [v, iv, tag, enc] = String(stored || "").split(":");
  if (v !== "v1" || !iv || !tag || !enc) throw bad("This mailbox needs to be connected again.", 409);
  try {
    const d = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "hex"));
    d.setAuthTag(Buffer.from(tag, "hex"));
    return Buffer.concat([d.update(Buffer.from(enc, "hex")), d.final()]).toString("utf8");
  } catch {
    // The key changed since this mailbox was connected.
    throw bad("This mailbox needs to be connected again (its saved password can't be read).", 409);
  }
}

// ---------------------------------------------------------------------------
// Connection limits
// ---------------------------------------------------------------------------
const MAX_IMAP = Math.max(1, Number(process.env.MAIL_MAX_IMAP) || 20);
let imapInUse = 0;
const imapWaiters: (() => void)[] = [];
async function acquireImap() {
  if (imapInUse < MAX_IMAP) {
    imapInUse++;
    return;
  }
  await new Promise<void>((resolve) => imapWaiters.push(resolve));
  imapInUse++;
}
function releaseImap() {
  imapInUse--;
  const next = imapWaiters.shift();
  if (next) next();
}
// One operation per mailbox at a time (sync, move, delete…).
const accountLocks = new Map<number, Promise<void>>();
async function withAccountLock<T>(accountId: number, fn: () => Promise<T>): Promise<T> {
  const prev = accountLocks.get(accountId) || Promise.resolve();
  let done!: () => void;
  const mine = new Promise<void>((r) => (done = r));
  const chained = prev.then(() => mine);
  accountLocks.set(accountId, chained);
  await prev;
  try {
    return await fn();
  } finally {
    done();
    if (accountLocks.get(accountId) === chained) accountLocks.delete(accountId);
  }
}

// ---------------------------------------------------------------------------
// Categories (rule-based; the original used Ollama AI)
// ---------------------------------------------------------------------------
function categorize(fromEmail: string, subject: string, text: string): string {
  const f = fromEmail.toLowerCase();
  const all = `${subject} ${text}`.toLowerCase().slice(0, 4000);
  if (/(facebook|linkedin|twitter|x\.com|instagram|tiktok|youtube|whatsapp|pinterest|reddit)/.test(f)) return "social";
  if (/(unsubscribe|% off|sale|offer|discount|deal|promo|coupon|newsletter)/.test(all) && /(no-?reply|news|marketing|promo|offers?|info@|mailer)/.test(f)) return "promotions";
  if (/(no-?reply|notification|alerts?@|updates?@|support@|billing|receipt|invoice|statement)/.test(f) || /(receipt|invoice|your order|statement|verification code|otp|password reset)/.test(all)) return "updates";
  return "primary";
}

const ROLE_LABEL: Record<string, string> = { inbox: "Inbox", sent: "Sent", junk: "Spam", trash: "Trash", drafts: "Drafts" };
const SYNC_ROLES = ["inbox", "sent", "junk"];
const INITIAL_SYNC = Math.max(20, Number(process.env.MAIL_INITIAL_SYNC) || 200);
const BATCH_MAX = 300;
// Minutes a read / star change made here is kept even if the mail server
// still says otherwise (it is told in the background).
const FLAG_GRACE_MIN = 10;

// Mail sent AS a person from another part of the app (the AI Assistant's
// report Email): from that person's own connected mailbox (the default one),
// through the same path as Compose -> Send, so it lands in their Sent folder.
// Never falls back to the server's SMTP account. Filled in by
// registerMailRoutes.
export interface OwnMailbox { email: string; name: string; internalOnly: boolean }
export let ownMailboxOf: (user: any) => Promise<OwnMailbox | null> = async () => null;
export let sendFromOwnMailbox: (
  user: any,
  m: { to: string[]; subject: string; html: string; files: { name: string; type: string; dataUrl: string }[] }
) => Promise<{ from: string; internal: number; external: number }> = async () => {
  throw Object.assign(new Error("Credence Mail isn't running on this server."), { status: 503 });
};

export function registerMailRoutes(app: Express, io: SocketIOServer, deps: MailDeps) {
  const { authenticateToken, queryDB, isMySQL, requireModuleLayer, hasModuleLayer } = deps;

  // -------------------------------------------------------------------------
  // Access
  // -------------------------------------------------------------------------
  const accessCache = new Map<number, { ok: boolean; at: number }>();
  async function hasMail(user: any): Promise<boolean> {
    if (!user) return false;
    if (user.onb) return false;
    if (user.role === "superadmin") return true;
    const id = Number(user.id);
    // A mobile-app request with its own narrower access skips the shared cache (AppAccess.ts).
    const app = !!currentAppMask();
    const hit = app ? undefined : accessCache.get(id);
    if (hit && Date.now() - hit.at < 30_000) return hit.ok;
    const rows: any[] = (await queryDB("SELECT role, can_use_mail, is_onboarding FROM users WHERE id = ?", [id]).catch(() => [])) || [];
    const u = rows[0];
    const ok = !!u && (u.role === "superadmin" || (!!Number(u.can_use_mail) && !Number(u.is_onboarding)));
    if (!app) accessCache.set(id, { ok, at: Date.now() });
    return ok;
  }
  // Mail Administration: an account with the "mail_open" layer can open
  // someone else's mailbox, read only, by sending X-Mail-View-As: <user id>.
  // The Superadmin's own mailbox only the Superadmin can open.
  const lastOpenLog = new Map<string, number>();
  async function viewAsTarget(req: any): Promise<number | null> {
    const raw = req.headers["x-mail-view-as"];
    if (raw === undefined || raw === "") return null;
    const target = Number(raw);
    if (!Number.isInteger(target) || target <= 0) throw bad("Unknown mailbox owner.", 400);
    if (target === Number(req.user.id)) return null;
    if (!(await hasModuleLayer(req.user, "mail_admin", "mail_open"))) throw bad("You don't have permission to open other people's mailboxes.", 403);
    const rows: any[] = (await queryDB("SELECT id, role FROM users WHERE id = ?", [target])) || [];
    if (!rows[0]) throw bad("Unknown mailbox owner.", 404);
    if (rows[0].role === "superadmin" && req.user.role !== "superadmin") throw bad("Only the Superadmin can open this mailbox.", 403);
    // Only reading: nothing in the mailbox may change (a manual sync and a
    // search on the mail server just fetch mail).
    const path = String(req.path || "");
    if (req.method !== "GET" && !(req.method === "POST" && (path === "/api/mail/sync" || path === "/api/mail/search-server" || path === "/api/mail/older"))) throw bad("An opened mailbox is read only.", 403);
    // One log line per person per mailbox every 30 minutes, not per click.
    const key = `${req.user.id}:${target}`;
    if (Date.now() - (lastOpenLog.get(key) || 0) > 30 * 60_000) {
      lastOpenLog.set(key, Date.now());
      await queryDB("INSERT INTO mail_admin_log (actor_user_id, target_user_id, action, ip, created_at) VALUES (?, ?, 'open', ?, UTC_TIMESTAMP())", [Number(req.user.id), target, String(req.ip || "").slice(0, 64)]);
    }
    return target;
  }
  const requireMail = async (req: any, res: any, next: any) => {
    try {
      if (!isMySQL()) return res.status(503).json({ error: "Credence Mail needs the MySQL database." });
      const target = await viewAsTarget(req);
      if (target) {
        req.mailViewAs = target;
        return next();
      }
      if (!(await hasMail(req.user))) return res.status(403).json({ error: "Credence Mail isn't turned on for your account." });
      next();
    } catch (err: any) {
      res.status(Number(err?.status) || 500).json({ error: err.message });
    }
  };
  const gate = [authenticateToken, requireMail];
  const fail = (res: any, err: any) => {
    const status = Number(err?.status) || 500;
    if (status >= 500 && status !== 503) console.warn("⚠️ Credence Mail:", err?.message || err);
    res.status(status).json({ error: err?.message || "Something went wrong." });
  };
  const handler = (fn: (req: any, res: any) => Promise<any>) => async (req: any, res: any) => {
    try {
      await fn(req, res);
    } catch (err) {
      fail(res, err);
    }
  };
  // Whose mailbox this request works on: one's own, or the one an admin opened.
  const uid = (req: any) => Number(req.mailViewAs || req.user.id);

  async function accountOf(userId: number, accountId: any): Promise<any> {
    const rows: any[] = await queryDB("SELECT * FROM mail_accounts WHERE id = ? AND user_id = ?", [Number(accountId), userId]);
    if (!rows[0]) throw bad("Mailbox not found.", 404);
    return rows[0];
  }
  async function accountsOf(userId: number): Promise<any[]> {
    return (await queryDB("SELECT * FROM mail_accounts WHERE user_id = ? ORDER BY is_default DESC, id ASC", [userId])) || [];
  }
  const publicAccount = (a: any) => ({
    id: Number(a.id),
    emailAddress: a.email,
    name: a.display_name || a.email,
    provider: a.provider,
    imapHost: a.imap_host,
    imapPort: Number(a.imap_port),
    imapSecure: !!Number(a.imap_secure),
    smtpHost: a.smtp_host,
    smtpPort: Number(a.smtp_port),
    smtpSecure: !!Number(a.smtp_secure),
    isDefault: !!Number(a.is_default),
    isConnected: !a.last_error,
    // Only inside CredenceHR until its owner connects it with the password.
    internalOnly: a.provider === "internal",
    lastSyncAt: fromDb(a.last_sync_at),
    lastError: a.last_error || null
  });

  // -------------------------------------------------------------------------
  // IMAP / SMTP
  // -------------------------------------------------------------------------
  function imapClient(a: any, pass: string, insecure: boolean) {
    const c = new ImapFlow({
      host: a.imap_host,
      port: Number(a.imap_port) || 993,
      secure: !!Number(a.imap_secure),
      auth: { user: a.username, pass },
      logger: false,
      emitLogs: false,
      tls: insecure ? { rejectUnauthorized: false } : {},
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 120_000
    } as any);
    c.on("error", () => undefined);
    return c;
  }
  // Connects, falling back to an unverified certificate once (cPanel's
  // self-signed certificates) and remembering that for the mailbox.
  async function openImap(a: any): Promise<ImapFlow> {
    const pass = decryptSecret(a.password_enc);
    let c = imapClient(a, pass, !!Number(a.tls_insecure));
    try {
      await c.connect();
      return c;
    } catch (e: any) {
      if (Number(a.tls_insecure) || !isCertError(e)) throw e;
      c = imapClient(a, pass, true);
      await c.connect();
      a.tls_insecure = 1;
      if (a.id) await queryDB("UPDATE mail_accounts SET tls_insecure = 1 WHERE id = ?", [Number(a.id)]).catch(() => undefined);
      return c;
    }
  }
  // An "internal" mailbox (made for a colleague who got mail inside
  // CredenceHR before connecting their own) has no mail server behind it.
  const INTERNAL_ONLY = "This mailbox is only inside CredenceHR. Connect it with its mail password (Mailboxes → Add) to read and send outside mail too.";
  const isInternalBox = (a: any) => a?.provider === "internal";
  async function withImap<T>(a: any, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
    if (isInternalBox(a)) throw bad(INTERNAL_ONLY, 409);
    await acquireImap();
    let c: ImapFlow | null = null;
    try {
      c = await openImap(a);
      return await fn(c);
    } finally {
      if (c) await c.logout().catch(() => c?.close());
      releaseImap();
    }
  }
  // The SMTP host is looked up by the system resolver first (smtpAddress.ts)
  // — nodemailer's own lookup timed out on some servers while IMAP worked.
  async function smtpTransport(a: any, pass: string, insecure: boolean) {
    const where = await smtpAddress(a.smtp_host);
    return nodemailer.createTransport({
      host: where.host,
      ...(where.servername ? { servername: where.servername } : {}),
      port: Number(a.smtp_port) || 465,
      secure: !!Number(a.smtp_secure),
      auth: { user: a.username, pass },
      tls: insecure ? { rejectUnauthorized: false } : undefined,
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 60_000
    } as any);
  }
  async function sendRaw(a: any, envelope: { from: string; to: string[] }, raw: Buffer) {
    if (isInternalBox(a)) throw bad(`Only colleagues on Credence Mail can get mail from here (${envelope.to.join(", ")} can't). ${INTERNAL_ONLY.replace(/\.$/, "")}`, 409);
    const pass = decryptSecret(a.password_enc);
    try {
      await (await smtpTransport(a, pass, !!Number(a.tls_insecure))).sendMail({ envelope, raw });
    } catch (e: any) {
      if (Number(a.tls_insecure) || !isCertError(e)) throw e;
      await (await smtpTransport(a, pass, true)).sendMail({ envelope, raw });
    }
  }
  const imapError = (e: any) =>
    e?.authenticationFailed || /auth/i.test(String(e?.responseText || ""))
      ? "The mail server refused the email or password."
      : e?.code === "ENOTFOUND"
        ? "The mail server's address wasn't found."
        : e?.code === "ECONNREFUSED" || e?.code === "ETIMEDOUT"
          ? "Couldn't reach the mail server."
          : `Mail server error: ${e?.responseText || e?.message || e}`;

  // Which folder is which on this server (Sent / Trash / Spam / Drafts).
  async function resolveFolders(a: any, c: ImapFlow): Promise<Record<string, string>> {
    const list: any[] = await c.list();
    const byUse = (use: string, names: string[]) =>
      list.find((m) => m.specialUse === use)?.path ||
      list.find((m) => names.some((n) => String(m.path).toLowerCase() === n.toLowerCase() || String(m.name).toLowerCase() === n.toLowerCase()))?.path ||
      null;
    const folders: Record<string, string> = { inbox: "INBOX" };
    const sent = byUse("\\Sent", ["Sent", "Sent Items", "Sent Messages", "INBOX.Sent", "[Gmail]/Sent Mail"]);
    const trash = byUse("\\Trash", ["Trash", "Deleted Items", "Deleted Messages", "INBOX.Trash", "[Gmail]/Trash"]);
    const junk = byUse("\\Junk", ["Junk", "Spam", "Junk E-mail", "INBOX.Junk", "INBOX.spam", "[Gmail]/Spam"]);
    const drafts = byUse("\\Drafts", ["Drafts", "INBOX.Drafts", "[Gmail]/Drafts"]);
    if (sent) folders.sent = sent;
    if (trash) folders.trash = trash;
    if (junk) folders.junk = junk;
    if (drafts) folders.drafts = drafts;
    a.folders_json = JSON.stringify(folders);
    if (a.id) await queryDB("UPDATE mail_accounts SET folders_json = ? WHERE id = ?", [a.folders_json, Number(a.id)]).catch(() => undefined);
    return folders;
  }
  async function foldersOf(a: any, c: ImapFlow) {
    const f = parseJson<Record<string, string> | null>(a.folders_json, null);
    return f && f.inbox ? f : resolveFolders(a, c);
  }

  // ---- My folders (part of Credence Mail) ----------------------------------
  // Real folders on the person's mail server. Each one is a sync "role" of
  // its own ("f:<id>" -> its server path), so syncing, moving, read / star
  // and delete work for it the same way as for Inbox.
  const folderCache = new Map<number, { ok: boolean; at: number }>();
  // No switch of their own: whoever may use Credence Mail (users.can_use_mail,
  // or a Superadmin; not a new joiner's temporary login) has their folders.
  async function hasFolders(userId: number): Promise<boolean> {
    const hit = folderCache.get(userId);
    if (hit && Date.now() - hit.at < 30_000) return hit.ok;
    const rows: any[] = (await queryDB("SELECT role, can_use_mail, is_onboarding FROM users WHERE id = ?", [userId]).catch(() => [])) || [];
    const u = rows[0];
    const ok = !!u && (u.role === "superadmin" || (!!Number(u.can_use_mail) && !Number(u.is_onboarding)));
    folderCache.set(userId, { ok, at: Date.now() });
    return ok;
  }
  const folderIdOf = (role: any): number | null => {
    const m = /^f:(\d+)$/.exec(String(role || ""));
    return m ? Number(m[1]) : null;
  };
  const folderLabelOf = (labels: string[]) => labels.find((l) => /^Folder:\d+$/.test(l)) || null;
  const folderRows = async (accountId: number): Promise<any[]> =>
    ((await queryDB("SELECT * FROM mail_folders WHERE account_id = ? ORDER BY path ASC", [accountId]).catch(() => [])) || []) as any[];
  // Inbox / Sent / Trash / Spam / Drafts, plus the person's own folders.
  async function allFoldersOf(a: any, c: ImapFlow) {
    const f: Record<string, string> = { ...(await foldersOf(a, c)) };
    if (await hasFolders(Number(a.user_id))) for (const r of await folderRows(Number(a.id))) if (Number(r.selectable)) f[`f:${r.id}`] = r.path;
    return f;
  }
  // The folders as the mail server has them now (also ones made in Outlook /
  // on the phone): new ones added, renamed / deleted ones followed.
  const foldersListedAt = new Map<number, number>();
  async function refreshFolders(a: any, force = false) {
    if (isInternalBox(a)) return;
    if (!force && Date.now() - (foldersListedAt.get(Number(a.id)) || 0) < 60_000) return;
    foldersListedAt.set(Number(a.id), Date.now());
    await withAccountLock(Number(a.id), () =>
      withImap(a, async (c) => {
        // Inbox / Sent / Trash / Spam / Drafts are shown already (and synced as themselves).
        const roleByPath = new Map<string, string>(Object.entries(await foldersOf(a, c)).map(([role, path]) => [String(path).toLowerCase(), role]));
        const list: any[] = await c.list();
        // Gmail-style views of mail that is in other folders anyway — never folders of their own.
        const virtual = (m: any) => ["\\All", "\\Flagged", "\\Important"].includes(String(m.specialUse || ""));
        const hasKids = (p: string) => list.some((x) => String(x.path).startsWith(p + (x.delimiter || "/")) && String(x.path) !== p);
        const mine = list.filter((m) => {
          if (virtual(m)) return false;
          const role = String(m.path).toUpperCase() === "INBOX" ? "inbox" : roleByPath.get(String(m.path).toLowerCase());
          // A special folder only as the heading of the folders inside it (not Inbox: its folders sit at the top).
          return role ? role !== "inbox" && hasKids(String(m.path)) : true;
        });
        const have = await folderRows(Number(a.id));
        const byPath = new Map<string, any>(have.map((r) => [String(r.path), r]));
        for (const m of mine) {
          const role = roleByPath.get(String(m.path).toLowerCase()) || null;
          // A heading (Sent / Trash…) opens as itself, never as "one of my folders".
          const selectable = role || m.flags?.has?.("\\Noselect") || m.flags?.has?.("\\NonExistent") ? 0 : 1;
          const name = String(m.name || m.path).slice(0, 255);
          const old = byPath.get(String(m.path));
          if (!old) await queryDB("INSERT IGNORE INTO mail_folders (account_id, user_id, path, name, selectable, system_role) VALUES (?, ?, ?, ?, ?, ?)", [Number(a.id), Number(a.user_id), String(m.path).slice(0, 500), name, selectable, role]);
          else if (old.name !== name || Number(old.selectable) !== selectable || (old.system_role || null) !== role)
            await queryDB("UPDATE mail_folders SET name = ?, selectable = ?, system_role = ? WHERE id = ?", [name, selectable, role, old.id]);
        }
        // Gone from the server: its local copies go too (the mail itself is wherever the server put it).
        const onServer = new Set(mine.map((m) => String(m.path)));
        for (const r of have) if (!onServer.has(String(r.path))) await dropFolderRow(a, Number(r.id));
        // Parents by path ("Projects/Gulshan" sits in "Projects").
        const rows = await folderRows(Number(a.id));
        const delimOf = (p: string) => list.find((m) => String(m.path) === p)?.delimiter || "/";
        const idByPath = new Map<string, number>(rows.map((r) => [String(r.path), Number(r.id)]));
        for (const r of rows) {
          const d = delimOf(String(r.path));
          const cut = String(r.path).lastIndexOf(d);
          const parent = cut > 0 ? idByPath.get(String(r.path).slice(0, cut)) ?? null : null;
          if ((r.parent_id == null ? null : Number(r.parent_id)) !== parent) await queryDB("UPDATE mail_folders SET parent_id = ? WHERE id = ?", [parent, r.id]);
        }
      })
    );
  }
  async function dropFolderRow(a: any, id: number) {
    const ids = [id, ...(await folderRows(Number(a.id))).filter((r) => Number(r.parent_id) === id).map((r) => Number(r.id))];
    for (const x of ids) {
      // Mail kept here only by label (a CredenceHR-only mailbox) goes back to Inbox.
      await queryDB(
        "UPDATE mail_messages SET labels_json = REPLACE(labels_json, ?, '\"Inbox\"'), folder_role = IF(folder_role = ?, 'inbox', folder_role) WHERE account_id = ? AND uid IS NULL AND labels_json LIKE ?",
        [JSON.stringify(`Folder:${x}`), `f:${x}`, Number(a.id), `%${JSON.stringify(`Folder:${x}`)}%`]
      );
      await queryDB("DELETE FROM mail_messages WHERE account_id = ? AND folder_role = ? AND uid IS NOT NULL", [Number(a.id), `f:${x}`]);
      await queryDB("DELETE FROM mail_folder_state WHERE account_id = ? AND role = ?", [Number(a.id), `f:${x}`]);
      await queryDB("DELETE FROM mail_folders WHERE id = ? AND account_id = ?", [x, Number(a.id)]);
    }
  }

  // -------------------------------------------------------------------------
  // Settings helpers
  // -------------------------------------------------------------------------
  async function settingsOf(userId: number) {
    const r: any = ((await queryDB("SELECT * FROM mail_settings WHERE user_id = ?", [userId])) || [])[0] || {};
    return {
      signatures: parseJson<any[]>(r.signatures_json, []),
      vacationResponder: parseJson<any>(r.vacation_json, { enabled: false, subject: "", message: "" }),
      blockedSenders: parseJson<string[]>(r.blocked_json, []),
      pictureSenders: parseJson<string[]>(r.picture_senders_json, []),
      layout: parseJson<any>(r.layout_json, { density: "comfortable", previewPane: "right", theme: "light" }),
      language: r.language || "en",
      timezone: r.timezone || "Asia/Dhaka",
      // The person's own default for "Send through the mail server" in Compose.
      sendViaServer: r.send_via_server == null ? true : !!Number(r.send_via_server),
      // What the Credence design signature links to (Mail Administration -> Signature).
      signatureLinks: (await systemSettings()).signatureLinks
    };
  }

  // -------------------------------------------------------------------------
  // Turning one fetched IMAP message into a row
  // -------------------------------------------------------------------------
  const addr = (a: any) => {
    const mb = String(a?.mailbox || "").trim();
    const host = String(a?.host || "").trim();
    return mb && host ? `${mb}@${host}` : String(a?.address || "").trim();
  };
  const refList = (references: string[] | string | null | undefined): string[] =>
    (Array.isArray(references) ? references : references ? String(references).split(/\s+/) : []).map((x) => String(x).trim()).filter(Boolean);
  const threadOf = (messageId: string | null, inReplyTo: string | null, references: string[] | string | null | undefined) => {
    const refs = refList(references);
    const root = refs[0] || inReplyTo || messageId || crypto.randomUUID();
    return `t${crypto.createHash("sha1").update(root).digest("hex").slice(0, 24)}`;
  };

  // Blocked senders and the user's own rules, for mail arriving in an Inbox
  // (from the mail server, or from a colleague inside CredenceHR).
  async function incomingRules(
    userId: number,
    m: { fromEmail: string; fromName: string; to: string[]; subject: string; text: string; hasFiles: boolean },
    start: { labels: string[]; isRead: number; isStarred: number; category: string }
  ) {
    let lab = [...start.labels];
    let { isRead, isStarred, category } = start;
    const settings = await settingsOf(userId);
    const blocked = (settings.blockedSenders || []).map((b: string) => String(b).toLowerCase().trim()).filter(Boolean);
    if (blocked.some((b: string) => m.fromEmail.includes(b))) lab = ["Spam"];
    else {
      const rules: any[] = (await queryDB("SELECT * FROM mail_filters WHERE user_id = ? AND is_active = 1", [userId])) || [];
      for (const r of rules) {
        const cnd = parseJson<any>(r.conditions_json, {});
        const act = parseJson<any>(r.actions_json, {});
        const inc = (hay: string, needle: any) => !needle || hay.toLowerCase().includes(String(needle).toLowerCase());
        const ok =
          inc(m.fromEmail + " " + m.fromName, cnd.from) &&
          inc(m.to.join(" "), cnd.to) &&
          inc(m.subject, cnd.subjectContains) &&
          inc(m.text, cnd.bodyContains) &&
          (!cnd.hasAttachment || m.hasFiles);
        if (!ok) continue;
        if (act.archive) lab = lab.filter((l) => l !== "Inbox").concat("Archive");
        if (act.markRead) isRead = 1;
        if (act.star) isStarred = 1;
        if (act.categorize) category = String(act.categorize).slice(0, 30);
        // "Move to folder": one of the person's own folders in this mailbox (checked when the rule is saved and here).
        const fid = Number(act.moveToFolder);
        if (fid > 0 && lab.includes("Inbox") && (await hasFolders(userId))) {
          const f: any[] = (await queryDB("SELECT id FROM mail_folders WHERE id = ? AND user_id = ? AND selectable = 1", [fid, userId]).catch(() => [])) || [];
          if (f.length) lab = lab.filter((l) => l !== "Inbox" && !/^Folder:\d+$/.test(l)).concat(`Folder:${fid}`);
        }
        const extra = [...(Array.isArray(act.applyLabels) ? act.applyLabels : []), ...(act.applyLabel ? [act.applyLabel] : [])];
        for (const l of extra) if (l && !lab.includes(String(l))) lab.push(String(l).slice(0, 60));
      }
    }
    return { labels: lab, isRead, isStarred, category };
  }

  async function storeFetched(a: any, role: string, msg: any, fresh: boolean, noRules = false): Promise<any | null> {
    const env = msg.envelope || {};
    let parsed: any = {};
    try {
      parsed = await simpleParser(msg.source, { skipImageLinks: true } as any);
    } catch {
      parsed = {};
    }
    const fromAddr = env.from?.[0];
    const fromEmail = (addr(fromAddr) || parsed.from?.value?.[0]?.address || "").toLowerCase().slice(0, 255);
    const fromName = String(fromAddr?.name || parsed.from?.value?.[0]?.name || fromEmail.split("@")[0] || "").trim().slice(0, 255);
    const listOf = (envList: any[], parsedList: any) =>
      (envList && envList.length ? envList.map(addr) : (parsedList?.value || []).map((x: any) => x.address)).filter(Boolean).slice(0, 200);
    const to = listOf(env.to, parsed.to);
    const cc = listOf(env.cc, parsed.cc);
    const subject = String(env.subject || parsed.subject || "(no subject)").slice(0, 2000);
    const date = env.date || parsed.date || msg.internalDate || new Date();
    const messageId = String(env.messageId || parsed.messageId || "").slice(0, 500) || null;
    const inReplyTo = String(env.inReplyTo || parsed.inReplyTo || "").slice(0, 500) || null;
    const refs = refList(parsed.references).join(" ").slice(0, 4000) || null;

    // Inline images (cid:) shown from the message itself when small.
    let html: string = parsed.html || parsed.textAsHtml || `<pre>${escapeHtml(parsed.text || "")}</pre>`;
    const files: any[] = [];
    let inlineBytes = 0;
    (parsed.attachments || []).forEach((att: any, idx: number) => {
      const cid = att.contentId ? String(att.contentId).replace(/[<>]/g, "") : "";
      if (cid && att.content && html.includes(`cid:${cid}`) && att.size < 400_000 && inlineBytes + att.size < 2_000_000) {
        inlineBytes += att.size;
        html = html.split(`cid:${cid}`).join(`data:${att.contentType || "application/octet-stream"};base64,${att.content.toString("base64")}`);
        return;
      }
      files.push({ idx, name: String(att.filename || att.generatedFileName || `attachment-${idx + 1}`).slice(0, 255), type: att.contentType || "application/octet-stream", size: att.size || 0 });
    });
    if (html.length > 15_000_000) html = html.slice(0, 15_000_000);
    const text = String(parsed.text || "").replace(/\s+/g, " ").trim();
    const snippet = (text || subject).slice(0, 200);
    const flags: Set<string> = msg.flags || new Set();
    const fid = folderIdOf(role);
    const labels = [fid ? `Folder:${fid}` : ROLE_LABEL[role] || "Inbox"];
    let category = role === "inbox" ? categorize(fromEmail, subject, text) : "primary";
    let isRead = flags.has("\\Seen") || role === "sent" ? 1 : 0;
    let isStarred = flags.has("\\Flagged") ? 1 : 0;
    let lab = labels;

    // Incoming mail: blocked senders go to Spam; then the user's own rules
    // (not for older mail fetched on request — it stays where the server has it).
    if (role === "inbox" && !noRules) {
      const ruled = await incomingRules(Number(a.user_id), { fromEmail, fromName, to, subject, text, hasFiles: files.length > 0 }, { labels: lab, isRead, isStarred, category });
      lab = ruled.labels;
      isRead = ruled.isRead;
      isStarred = ruled.isStarred;
      category = ruled.category;
    }

    const result: any = await queryDB(
      `INSERT IGNORE INTO mail_messages
        (user_id, account_id, folder_role, uid, message_id, in_reply_to, refs, thread_id, from_name, from_email, to_json, cc_json, subject, body, snippet,
         mail_date, is_read, is_starred, labels_json, category, attachments_json, has_attachments)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        Number(a.user_id),
        Number(a.id),
        role,
        Number(msg.uid),
        messageId,
        inReplyTo,
        refs,
        threadOf(messageId, inReplyTo, parsed.references),
        fromName,
        fromEmail,
        JSON.stringify(to),
        JSON.stringify(cc),
        subject,
        html,
        snippet,
        toDb(date),
        isRead,
        isStarred,
        JSON.stringify(lab),
        category,
        JSON.stringify(files),
        files.length ? 1 : 0
      ]
    );
    if (!Number(result?.affectedRows)) return null;
    // Our own copy of its files (26 Dec 2026): Outlook over POP3, or anyone tidying the mailbox,
    // can take the mail off the server later. Not for Spam.
    if (role !== "junk") await keepFiles(Number(result.insertId), files, parsed.attachments || []);
    // A rule's read / star goes to the mail server too — otherwise the next
    // sync would take the server's flags back.
    const addFlags = [...(isRead && !flags.has("\\Seen") ? ["\\Seen"] : []), ...(isStarred && !flags.has("\\Flagged") ? ["\\Flagged"] : [])];
    const row = { id: Number(result.insertId), fromEmail, fromName, subject, labels: lab, date, addFlags };
    if (role === "inbox" && fresh && lab.includes("Inbox")) await maybeVacationReply(a, fromEmail, subject, date).catch(() => undefined);
    return row;
  }

  // Vacation responder: once per sender per day, only for mail that just
  // arrived (never for the old mail of a first sync).
  async function maybeVacationReply(a: any, fromEmail: string, subject: string, date: any) {
    const s = await settingsOf(Number(a.user_id));
    const v = s.vacationResponder || {};
    if (!v.enabled || !fromEmail || fromEmail === String(a.email).toLowerCase()) return;
    if (/no.?reply|mailer-daemon|postmaster|bounce/i.test(fromEmail)) return;
    const now = Date.now();
    if (v.startDate && new Date(v.startDate).getTime() > now) return;
    if (v.endDate && new Date(v.endDate).getTime() + 86_400_000 < now) return;
    if (now - new Date(date).getTime() > 2 * 86_400_000) return;
    const claim: any = await queryDB(
      "INSERT INTO mail_vacation_log (account_id, sender, sent_at) VALUES (?, ?, UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE sent_at = IF(sent_at < UTC_TIMESTAMP() - INTERVAL 1 DAY, UTC_TIMESTAMP(), sent_at)",
      [Number(a.id), fromEmail.slice(0, 255)]
    );
    // affectedRows: 1 = new row, 2 = renewed after a day, 0 = already replied today.
    if (!Number(claim?.affectedRows)) return;
    const messageId = newMessageId(a);
    const replySubject = v.subject || `Re: ${subject}`;
    const html = `<p>${escapeHtml(String(v.message || "")).replace(/\n/g, "<br>")}</p>`;
    const raw = await new MailComposer({
      from: { name: a.display_name || a.email, address: a.email },
      to: fromEmail,
      subject: replySubject,
      html,
      messageId,
      headers: { "Auto-Submitted": "auto-replied" }
    })
      .compile()
      .build();
    // A colleague's mail is answered inside CredenceHR too; never answered
    // back (opts.auto), so two away messages can't loop.
    await sendRouted(a, [fromEmail], raw, { messageId, inReplyTo: null, refs: null, to: [fromEmail], cc: [], subject: replySubject, html, files: [] }, { auto: true });
  }

  // -------------------------------------------------------------------------
  // Sync: new mail by UID, folder by folder
  // -------------------------------------------------------------------------
  // A mail moved to another folder in Outlook / webmail / on the phone comes in again from its new
  // folder; the row of its old place would stay, and the mail showed twice (26 Dec 2026). Asks the
  // server which of the same mail's places are still there and keeps one row: the older one (its own
  // labels, files and tasks), at the new place. A mail that really is in two folders stays in both.
  // `newIds`: the rows this sync brought in; the account's older ones are looked through once per
  // server start. Runs with no folder open. Returns the rows that turned out to be a moved mail.
  const movedLookedAt = new Set<number>();
  async function mergeMoved(a: any, c: ImapFlow, folders: Record<string, string>, newIds: number[]): Promise<Set<number>> {
    const accountId = Number(a.id);
    const whole = !movedLookedAt.has(accountId);
    movedLookedAt.add(accountId);
    const settled = new Set<number>();
    if (!whole && !newIds.length) return settled;
    const rows: any[] =
      (await queryDB(
        `SELECT m.id, m.folder_role, m.uid, m.message_id, m.subject, m.from_email, m.labels_json, m.is_read, m.is_starred
           FROM mail_messages m
           JOIN (SELECT DISTINCT message_id FROM mail_messages WHERE account_id = ? AND message_id IS NOT NULL AND message_id <> ''${whole ? "" : ` AND id IN (${newIds.map(() => "?").join(",")})`}
                  ${whole ? "GROUP BY message_id HAVING COUNT(*) > 1" : ""}) d ON d.message_id = m.message_id
          WHERE m.account_id = ? AND m.folder_role IS NOT NULL ORDER BY m.id ASC`,
        whole ? [accountId, accountId] : [accountId, ...newIds, accountId]
      )) || [];
    const groups = new Map<string, any[]>();
    for (const r of rows) {
      const k = JSON.stringify([r.message_id, r.subject, r.from_email]);
      groups.set(k, [...(groups.get(k) || []), r]);
    }
    const twice = [...groups.values()].filter((g) => g.length > 1 && g.some((r) => r.uid));
    if (!twice.length) return settled;
    // Which of their numbers the server still has, folder by folder (only folders it could answer for).
    const there = new Map<string, Set<number>>();
    for (const role of new Set(twice.flat().filter((r) => r.uid).map((r) => String(r.folder_role)))) {
      if (!folders[role]) continue;
      const st: any = ((await queryDB("SELECT uidvalidity FROM mail_folder_state WHERE account_id = ? AND role = ?", [accountId, role])) || [])[0];
      let lock: any;
      try {
        lock = await c.getMailboxLock(folders[role]);
      } catch (e) {
        if (!c.usable) throw e;
        continue;
      }
      try {
        if (!st || Number(st.uidvalidity) !== Number((c.mailbox as any)?.uidValidity || 0)) continue;
        const uids = twice.flat().filter((r) => r.uid && String(r.folder_role) === role).map((r) => Number(r.uid));
        const have = new Set<number>();
        let sure = true;
        for (let i = 0; i < uids.length && sure; i += 200) {
          const hits: any = await c.search({ uid: uids.slice(i, i + 200).join(",") }, { uid: true });
          if (Array.isArray(hits)) for (const n of hits) have.add(Number(n));
          else sure = false;
        }
        if (sure) there.set(role, have);
      } finally {
        lock.release();
      }
    }
    const isPlace = (l: string) => ["Inbox", "Sent", "Spam", "Trash", "Archive"].includes(l) || /^Folder:\d+$/.test(l);
    for (const g of twice) {
      const known = g.filter((r) => r.uid && there.has(String(r.folder_role)));
      const present = known.filter((r) => there.get(String(r.folder_role))!.has(Number(r.uid)));
      if (!present.length) continue;
      const now = present[present.length - 1];
      const gone = [
        ...known.filter((r) => !present.includes(r)),
        // Moved from here on a server that didn't say the new number: the folder's own sync brought it in again.
        ...g.filter((r) => !r.uid && folderIdOf(r.folder_role) && r.folder_role === now.folder_role)
      ].sort((x, y) => Number(x.id) - Number(y.id));
      if (!gone.length) continue;
      const keep = Number(gone[0].id) < Number(now.id) ? gone[0] : now;
      const drop = [now, ...gone].filter((r) => r !== keep).map((r) => Number(r.id));
      const marks = drop.map(() => "?").join(",");
      const own: any[] = (await queryDB("SELECT 1 FROM mail_files WHERE message_id = ? LIMIT 1", [Number(keep.id)])) || [];
      if (!own.length) await queryDB("UPDATE mail_files SET message_id = ? WHERE message_id = ?", [Number(keep.id), drop[0]]);
      await queryDB(`DELETE FROM mail_files WHERE message_id IN (${marks})`, drop);
      for (const t of ["mail_tasks", "mail_events"]) await queryDB(`UPDATE ${t} SET email_id = ? WHERE email_id IN (${marks})`, [Number(keep.id), ...drop]).catch(() => undefined);
      await queryDB(`DELETE FROM mail_messages WHERE id IN (${marks})`, drop);
      if (keep !== now) {
        const place = parseJson<string[]>(now.labels_json, []);
        const labels = [...new Set([...place, ...parseJson<string[]>(keep.labels_json, []).filter((l) => !isPlace(l))])];
        await queryDB("UPDATE mail_messages SET folder_role = ?, uid = ?, labels_json = ?, is_read = ?, is_starred = ? WHERE id = ?", [
          now.folder_role,
          Number(now.uid),
          JSON.stringify(labels),
          Number(now.is_read),
          Number(now.is_starred),
          Number(keep.id)
        ]);
      }
      settled.add(Number(now.id));
      for (const id of drop) settled.add(id);
    }
    return settled;
  }

  async function syncAccount(a: any, roles?: string[]): Promise<{ inbox: number; sent: number; junk: number; folders: number; fresh: any[] }> {
    if (isInternalBox(a)) return { inbox: 0, sent: 0, junk: 0, folders: 0, fresh: [] };
    return withAccountLock(Number(a.id), () =>
      withImap(a, async (c) => {
        const out = { inbox: 0, sent: 0, junk: 0, folders: 0, fresh: [] as any[] };
        const newIds: number[] = [];
        const folders = await allFoldersOf(a, c);
        // A full sync covers the person's own folders too.
        for (const role of roles || [...SYNC_ROLES, ...Object.keys(folders).filter((k) => folderIdOf(k))]) {
          const path = folders[role];
          if (!path) continue;
          let lock: any;
          try {
            lock = await c.getMailboxLock(path);
          } catch {
            continue;
          }
          try {
            const box: any = c.mailbox;
            const validity = Number(box?.uidValidity || 0);
            const st: any = ((await queryDB("SELECT * FROM mail_folder_state WHERE account_id = ? AND role = ?", [Number(a.id), role])) || [])[0];
            let lastUid = st && Number(st.uidvalidity) === validity ? Number(st.last_uid) : 0;
            const firstTime = !st;
            if (st && Number(st.uidvalidity) !== validity) {
              // The server renumbered this folder: start it again.
              await queryDB("DELETE FROM mail_messages WHERE account_id = ? AND folder_role = ? AND uid IS NOT NULL", [Number(a.id), role]);
              lastUid = 0;
            }
            const exists = Number(box?.exists || 0);
            let maxUid = lastUid;
            if (exists > 0) {
              let range: string;
              let byUid = true;
              if (lastUid === 0) {
                range = `${Math.max(1, exists - INITIAL_SYNC + 1)}:*`;
                byUid = false;
              } else range = `${lastUid + 1}:*`;
              const msgs: any[] = [];
              for await (const m of c.fetch(range, { uid: true, envelope: true, flags: true, source: true, internalDate: true }, { uid: byUid })) {
                if (Number(m.uid) <= lastUid) continue;
                msgs.push(m);
                if (msgs.length >= BATCH_MAX) break;
              }
              msgs.sort((x, y) => Number(x.uid) - Number(y.uid));
              for (const m of msgs) {
                maxUid = Math.max(maxUid, Number(m.uid));
                // Our own sent mail, already saved when it was sent.
                if (role === "sent" && m.envelope?.messageId) {
                  const dup: any[] = await queryDB("SELECT id FROM mail_messages WHERE account_id = ? AND message_id = ? AND folder_role = 'sent' LIMIT 1", [Number(a.id), String(m.envelope.messageId).slice(0, 500)]);
                  if (dup.length) {
                    await queryDB("UPDATE mail_messages SET uid = ? WHERE id = ? AND uid IS NULL", [Number(m.uid), Number(dup[0].id)]).catch(() => undefined);
                    continue;
                  }
                }
                const row = await storeFetched(a, role, m, !firstTime);
                if (row?.addFlags.length) await c.messageFlagsAdd(String(m.uid), row.addFlags, { uid: true }).catch(() => undefined);
                // A rule filed it in one of the person's folders: there on the server too.
                const ruled = role === "inbox" && row ? folderLabelOf(row.labels) : null;
                if (ruled) {
                  const toRole = `f:${ruled.slice(7)}`;
                  const res: any = folders[toRole] ? await c.messageMove(String(m.uid), folders[toRole], { uid: true }).catch(() => null) : null;
                  const newUid = res?.uidMap?.get(Number(m.uid));
                  if (newUid) await queryDB("UPDATE mail_messages SET folder_role = ?, uid = ? WHERE id = ?", [toRole, newUid, row.id]);
                  // No new number from the server: the folder's own sync brings it in.
                  else if (res) await queryDB("DELETE FROM mail_messages WHERE id = ?", [row.id]);
                  else await queryDB("UPDATE mail_messages SET labels_json = ? WHERE id = ?", [JSON.stringify(row.labels.filter((l: string) => l !== ruled).concat("Inbox")), row.id]);
                }
                if (row) {
                  newIds.push(Number(row.id));
                  if (folderIdOf(role)) out.folders++;
                  else (out as any)[role]++;
                  if (role === "inbox" && !firstTime && row.labels.includes("Inbox")) out.fresh.push(row);
                }
              }
            }
            await queryDB(
              "INSERT INTO mail_folder_state (account_id, role, path, uidvalidity, last_uid) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE path = VALUES(path), uidvalidity = VALUES(uidvalidity), last_uid = VALUES(last_uid)",
              [Number(a.id), role, path, validity, maxUid]
            );
            // Read / starred changed elsewhere (phone, webmail) — recent inbox only.
            if (role === "inbox" && lastUid > 0 && exists > 0) {
              const since = Math.max(1, exists - 300 + 1);
              const flagsByUid = new Map<number, Set<string>>();
              for await (const m of c.fetch(`${since}:*`, { uid: true, flags: true })) flagsByUid.set(Number(m.uid), m.flags || new Set());
              if (flagsByUid.size) {
                const uids = [...flagsByUid.keys()];
                const rows: any[] = await queryDB(
                  // Not the ones just read / starred here — the server may not have them yet.
                  `SELECT id, uid, is_read, is_starred FROM mail_messages WHERE account_id = ? AND folder_role = 'inbox' AND uid IN (${uids.map(() => "?").join(",")})
                     AND (flags_changed_at IS NULL OR flags_changed_at < UTC_TIMESTAMP() - INTERVAL ${FLAG_GRACE_MIN} MINUTE)`,
                  [Number(a.id), ...uids]
                );
                for (const r of rows) {
                  const f = flagsByUid.get(Number(r.uid));
                  if (!f) continue;
                  const read = f.has("\\Seen") ? 1 : 0;
                  const star = f.has("\\Flagged") ? 1 : 0;
                  if (read !== Number(r.is_read) || star !== Number(r.is_starred)) {
                    await queryDB("UPDATE mail_messages SET is_read = ?, is_starred = ? WHERE id = ?", [read, star, Number(r.id)]);
                  }
                }
              }
            }
          } finally {
            lock.release();
          }
        }
        // Moved elsewhere: one mail, not two — and not news either.
        const moved = await mergeMoved(a, c, folders, newIds).catch((e: any) => {
          console.warn("⚠️ Credence Mail: moved mails:", e?.message);
          movedLookedAt.delete(Number(a.id)); // look through them again next time
          return new Set<number>();
        });
        if (moved.size) out.fresh = out.fresh.filter((r) => !moved.has(Number(r.id)));
        await queryDB("UPDATE mail_accounts SET last_sync_at = UTC_TIMESTAMP(), last_error = NULL WHERE id = ?", [Number(a.id)]);
        a.last_error = null;
        return out;
      })
    );
  }
  // New mail in someone's Inbox: the open screen hears "mail:new", and
  // CredenceHR's own notifications (the Alerts bell, and a push to the
  // phone) — Credence Mail has no bell of its own.
  function announceNew(userId: number, accountId: number, fresh: { id: number; fromName: string; fromEmail: string; subject: string }[]) {
    if (!fresh.length) return;
    const latest = fresh[fresh.length - 1];
    io.to(`user:${userId}`).emit("mail:new", { accountId, count: fresh.length, from: latest.fromName || latest.fromEmail, subject: latest.subject });
    const n = fresh.length;
    void createAlert(queryDB, {
      userId,
      type: "mail",
      title: n > 1 ? `${n} new mails` : `New mail from ${latest.fromName || latest.fromEmail}`,
      message: n > 1 ? `Latest: ${latest.subject} — ${latest.fromName || latest.fromEmail}` : String(latest.subject || "(no subject)"),
      relatedType: "mail_message",
      relatedId: Number(latest.id)
    });
  }
  async function syncAndNotify(a: any, roles?: string[]) {
    try {
      const r = await syncAccount(a, roles);
      if (r.fresh.length) announceNew(Number(a.user_id), Number(a.id), r.fresh);
      if (r.inbox || r.sent || r.junk || r.folders) io.to(`user:${Number(a.user_id)}`).emit("mail:changed", { accountId: Number(a.id) });
      return r;
    } catch (e: any) {
      const msg = e?.status ? e.message : imapError(e);
      await queryDB("UPDATE mail_accounts SET last_error = ? WHERE id = ?", [String(msg).slice(0, 500), Number(a.id)]).catch(() => undefined);
      throw Object.assign(new Error(msg), { status: e?.status || 502 });
    }
  }

  // -------------------------------------------------------------------------
  // Internal delivery
  // -------------------------------------------------------------------------
  // Mail from one of our own mailboxes (credencehousinglimited.com, or the
  // domains set in Mail Administration) to a colleague whose mailbox is
  // connected in CredenceHR never goes through the mail server (cPanel): it
  // is put straight into the colleague's Inbox here. Only the recipients
  // outside — another domain, or one of ours that isn't connected in
  // CredenceHR / whose Credence Mail is off — get it through SMTP. To and Cc
  // stay as written for everyone, so a Reply-all from outside still reaches
  // all; Bcc is never shown to anyone.
  // Such mail is only in CredenceHR — Outlook or a phone's mail app on the
  // cPanel mailbox doesn't see it.
  const DOMAIN_RE = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
  const DEFAULT_DOMAINS = ["credencehousinglimited.com"];
  type Unconnected = "server" | "inside";
  let systemCache: { at: number; v: { internalDelivery: boolean; domains: string[]; unconnected: Unconnected; signatureLinks: { website: string; facebook: string; linkedin: string } } } | null = null;
  const DEFAULT_SIG_LINKS = { website: "https://www.credencehousingltd.com/", facebook: "https://www.facebook.com/credencehousingltd/", linkedin: "https://www.linkedin.com/company/credencehousinglimited/posts/" };
  async function systemSettings() {
    if (systemCache && Date.now() - systemCache.at < 30_000) return systemCache.v;
    const row: any = ((await queryDB("SELECT * FROM mail_system_settings WHERE id = 1").catch(() => [])) || [])[0];
    const domains = row
      ? String(row.internal_domains || "")
          .split(/[\s,;]+/)
          .map((d) => d.trim().toLowerCase())
          .filter((d) => DOMAIN_RE.test(d))
      : DEFAULT_DOMAINS;
    const v = {
      internalDelivery: row ? !!Number(row.internal_delivery) : true,
      domains,
      unconnected: (row?.unconnected_route === "inside" ? "inside" : "server") as Unconnected,
      signatureLinks: {
        website: row?.sig_website == null ? DEFAULT_SIG_LINKS.website : String(row.sig_website),
        facebook: row?.sig_facebook == null ? DEFAULT_SIG_LINKS.facebook : String(row.sig_facebook),
        linkedin: row?.sig_linkedin == null ? DEFAULT_SIG_LINKS.linkedin : String(row.sig_linkedin)
      }
    };
    systemCache = { at: Date.now(), v };
    return v;
  }
  const domainOf = (email: string) => (String(email).split("@")[1] || "").toLowerCase();

  // Which recipients get the mail inside CredenceHR: address -> the
  // connected mailboxes with that address (usually one).
  async function internalTargets(a: any, recipients: string[], opts: { create?: boolean; viaServer?: boolean } = { create: true }): Promise<Map<string, any[]>> {
    const out = new Map<string, any[]>();
    // The sender chose "Send through the mail server": nobody gets it inside.
    if (opts.viaServer) return out;
    const sys = await systemSettings();
    if (!sys.internalDelivery || !sys.domains.includes(domainOf(a.email))) return out;
    const wanted = [...new Set(recipients.map((x) => x.toLowerCase()))].filter((x) => sys.domains.includes(domainOf(x)));
    if (!wanted.length) return out;
    const marks = wanted.map(() => "?").join(",");
    const add = (email: string, t: any) => {
      const list = out.get(email) || [];
      if (!list.some((x) => (t.id && x.id === t.id) || (!t.id && x.user_id === t.user_id && x.employee_id === t.employee_id))) list.push(t);
      out.set(email, list);
    };
    // Whether the person can open Credence Mail now (then they're told).
    const hasAccess = (r: any) => r.role === "superadmin" || (!!Number(r.can_use_mail) && !Number(r.is_onboarding));
    // Unscoped: an address is the same mailbox whichever company is active.
    // 1. A mailbox with that address already in CredenceHR (connected, or
    //    made here for mail that came before).
    const boxes: any[] =
      (await queryDB(
        `/*unscoped*/ SELECT m.id, m.user_id, m.employee_id, m.email, m.provider, u.role, u.can_use_mail, u.is_onboarding, u.is_blocked
         FROM mail_accounts m LEFT JOIN users u ON u.id = m.user_id
         WHERE m.email IN (${marks})`,
        wanted
      ).catch(() => [])) || [];
    // Only a colleague using Credence Mail gets it inside: their own mailbox
    // connected (not an inside-only one), Mail on for them, not blocked.
    // Anyone else gets it through the mail server in their real mailbox
    // (seen in Outlook / the phone, and in Credence Mail once they connect)
    // — unless Mail Administration keeps such mail inside (sys.unconnected).
    // A sender with only an inside-only mailbox can't use the mail server
    // at all: their mail to colleagues stays inside as before.
    const keepInside = sys.unconnected === "inside" || isInternalBox(a);
    for (const r of boxes) {
      if (Number(r.user_id) && Number(r.is_blocked)) continue;
      const usable = !isInternalBox(r) && Number(r.user_id) > 0 && hasAccess(r);
      if (!usable && !keepInside) continue;
      add(String(r.email).toLowerCase(), { id: Number(r.id), user_id: Number(r.user_id), employee_id: r.employee_id, email: r.email, notify: Number(r.user_id) > 0 && hasAccess(r) });
    }
    // 2. Everyone else whose address it is: a CredenceHR login email, or an
    //    Employee's email in the Employee Directory (all_employees.email) —
    //    the mail goes to that Employee whether or not they have a login or
    //    Credence Mail turned on. It waits in an inside-only mailbox made now
    //    (for the Employee's login, or — no login yet — held for the
    //    Employee and handed over when they get one; see claimHeld).
    const missing = wanted.filter((x) => !out.has(x));
    if (!missing.length || !keepInside) return out;
    const mm = missing.map(() => "?").join(",");
    const people: any[] = [
      ...((await queryDB(
        `/*unscoped*/ SELECT u.id AS user_id, NULL AS employee_id, u.name, LOWER(TRIM(u.email)) AS email, u.role, u.can_use_mail, u.is_onboarding, u.is_blocked
         FROM users u WHERE LOWER(TRIM(u.email)) IN (${mm})`,
        missing
      ).catch(() => [])) || []),
      ...((await queryDB(
        `/*unscoped*/ SELECT e.user_id, e.id AS employee_id, e.name, LOWER(TRIM(e.email)) AS email, u.role, u.can_use_mail, u.is_onboarding, u.is_blocked
         FROM all_employees e LEFT JOIN users u ON u.id = e.user_id
         WHERE COALESCE(e.is_active, 1) = 1 AND LOWER(TRIM(e.email)) IN (${mm})`,
        missing
      ).catch(() => [])) || [])
    ];
    for (const email of missing) {
      // One per person: a login wins over its own Employee row.
      const seen = new Set<string>();
      for (const p of people.filter((x) => x.email === email)) {
        const userId = Number(p.user_id) || 0;
        if (userId && Number(p.is_blocked)) continue;
        const key = userId ? `u${userId}` : `e${p.employee_id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const notify = userId > 0 && hasAccess(p);
        if (!opts.create) {
          add(email, { id: 0, user_id: userId, employee_id: p.employee_id, email, notify });
          continue;
        }
        const box = await ensureInternalBox(userId, email, p.name, userId ? null : Number(p.employee_id));
        if (box) add(email, { ...box, notify });
      }
    }
    return out;
  }
  async function ensureInternalBox(userId: number, email: string, name: string | null, employeeId: number | null = null): Promise<any | null> {
    const has: any[] = userId ? (await queryDB("SELECT COUNT(*) AS n FROM mail_accounts WHERE user_id = ?", [userId])) || [] : [{ n: 1 }];
    const r: any = await queryDB(
      `INSERT INTO mail_accounts (user_id, employee_id, email, display_name, provider, imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure, username, password_enc, tls_insecure, is_default)
       VALUES (?, ?, ?, ?, 'internal', '', 0, 0, '', 0, 0, ?, '', 0, ?)
       ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
      [userId, employeeId, email, name || email.split("@")[0], email, Number(has[0]?.n || 0) ? 0 : 1]
    );
    const id = Number(r?.insertId);
    if (!id) return null;
    return { id, user_id: userId, employee_id: employeeId, email };
  }

  // Mail held for an Employee with no login (user_id 0) goes to them once
  // they have one: into their own mailbox with that address if they have it,
  // or the held mailbox becomes theirs.
  const claimChecked = new Map<number, number>();
  async function claimHeld(userId: number) {
    if (!userId || Date.now() - (claimChecked.get(userId) || 0) < 60_000) return;
    claimChecked.set(userId, Date.now());
    const held: any[] =
      (await queryDB(
        `/*unscoped*/ SELECT m.id, m.email FROM mail_accounts m JOIN all_employees e ON e.id = m.employee_id WHERE m.user_id = 0 AND e.user_id = ?`,
        [userId]
      ).catch(() => [])) || [];
    for (const h of held) {
      const mine: any = ((await queryDB("SELECT id FROM mail_accounts WHERE user_id = ? AND email = ?", [userId, h.email])) || [])[0];
      if (mine) {
        await queryDB("UPDATE mail_messages SET user_id = ?, account_id = ? WHERE account_id = ?", [userId, Number(mine.id), Number(h.id)]);
        await queryDB("DELETE FROM mail_accounts WHERE id = ?", [Number(h.id)]);
      } else {
        const n: any[] = (await queryDB("SELECT COUNT(*) AS n FROM mail_accounts WHERE user_id = ?", [userId])) || [];
        await queryDB("UPDATE mail_accounts SET user_id = ?, is_default = ? WHERE id = ?", [userId, Number(n[0]?.n || 0) ? 0 : 1, Number(h.id)]);
        await queryDB("UPDATE mail_messages SET user_id = ? WHERE account_id = ?", [userId, Number(h.id)]);
      }
    }
  }

  // Attachments are kept once (mail_blobs), whichever and
  // however many mailboxes hold them.
  async function blobIds(files: { name: string; mime: string; data: Buffer }[]): Promise<number[]> {
    const ids: number[] = [];
    for (const f of files) {
      const sha = crypto.createHash("sha256").update(f.data).digest("hex");
      const r: any = await queryDB(
        "INSERT INTO mail_blobs (sha256, size, data) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id), created_at = CURRENT_TIMESTAMP",
        [sha, f.data.length, f.data]
      );
      ids.push(Number(r.insertId));
    }
    return ids;
  }

  // Keeps a received mail's files here, one shared copy however many mailboxes got it. `listed` is
  // the mail's attachments_json, `parts` the parsed mail's attachments. Never stops the mail itself:
  // a file that couldn't be kept is still read from the mail server when it is opened.
  async function keepFiles(messageId: number, listed: any[], parts: any[]) {
    for (const f of listed) {
      const data = partOf(f, parts)?.content;
      if (!Buffer.isBuffer(data) || !data.length) continue;
      try {
        const [blob] = await blobIds([{ name: f.name, mime: f.type, data }]);
        await queryDB(
          "INSERT INTO mail_files (message_id, idx, name, mime, size, data, blob_id) SELECT ?, ?, ?, ?, ?, NULL, ? FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM mail_files WHERE message_id = ? AND idx = ?)",
          [messageId, Number(f.idx), f.name, f.type, data.length, blob, messageId, Number(f.idx)]
        );
      } catch (e: any) {
        console.warn("⚠️ Credence Mail: couldn't keep a copy of an attachment:", e?.message);
      }
    }
  }
  // The part of a parsed mail that a listed attachment is: same place and name, else the one with that name.
  function partOf(f: any, parts: any[]): any | null {
    const at = parts[Number(f.idx)];
    const nameOf = (x: any) => String(x?.filename || x?.generatedFileName || "").slice(0, 255);
    if (at && (!nameOf(at) || nameOf(at) === f.name)) return at;
    return parts.find((x) => nameOf(x) === f.name) || at || null;
  }

  // The mail as the server has it now, wherever it was moved: by its number in the folder we know,
  // then by its Message-ID there and in every other folder. null = looked everywhere, not there;
  // a server that couldn't be asked is an error ("try again"), never "gone".
  async function sourceOnServer(a: any, m: any): Promise<Buffer | null> {
    const key = (v: any) => String(v || "").trim().slice(0, 500);
    const wanted = key(m.message_id);
    const until = Date.now() + 25_000;
    let unsure = false;
    const found = await withImap(a, async (c) => {
      const sameMail = (x: any) => !!x?.source && (wanted ? key(x.envelope?.messageId) === wanted : String(x.envelope?.subject || "(no subject)").slice(0, 2000) === m.subject);
      const look = async (path: string, no: number | null): Promise<Buffer | null> => {
        let lock: any;
        try {
          lock = await c.getMailboxLock(path);
        } catch (e) {
          if (!c.usable) throw e;
          return null; // the folder isn't there any more
        }
        try {
          const fetch = (n: number) => c.fetchOne(String(n), { source: true, envelope: true }, { uid: true }) as Promise<any>;
          if (no) {
            const x = await fetch(no);
            if (sameMail(x)) return x.source;
          }
          if (!wanted) return null;
          const hits: any = await c.search({ header: { "message-id": wanted } }, { uid: true });
          if (!Array.isArray(hits)) {
            unsure = true;
            return null;
          }
          for (const n of hits.slice(-3).reverse()) {
            const x = await fetch(n);
            if (sameMail(x)) return x.source;
          }
          return null;
        } finally {
          lock.release();
        }
      };
      const home = m.folder_role ? (await allFoldersOf(a, c))[m.folder_role] : null;
      if (home) {
        const here = await look(home, Number(m.uid) || null);
        if (here || !wanted) return here;
      }
      const rest = ((await c.list()) as any[]).filter((f) => f.path !== home && !f.flags?.has?.("\\Noselect") && !f.flags?.has?.("\\NonExistent"));
      const likely = (f: any) => (f.path === "INBOX" || ["\\All", "\\Archive", "\\Trash", "\\Sent"].includes(String(f.specialUse || "")) ? 0 : 1);
      for (const f of rest.sort((x, y) => likely(x) - likely(y))) {
        if (Date.now() > until) {
          unsure = true;
          break;
        }
        const there = await look(f.path, null);
        if (there) return there;
      }
      return null;
    }).catch((e: any) => {
      if (e?.status) throw e;
      const said = imapError(e);
      throw bad(/refused/.test(said) ? said : "Couldn't reach the mail server just now. Try again in a little while.", 503);
    });
    if (!found && unsure) throw bad("The mail server didn't answer for every folder. Try again in a little while.", 503);
    return found;
  }
  // One look on the server per mail, though several of its files are asked for at once.
  const partsLooking = new Map<number, Promise<any[] | null>>();
  function partsOnServer(a: any, m: any): Promise<any[] | null> {
    const id = Number(m.id);
    let p = partsLooking.get(id);
    if (!p) {
      p = (async () => {
        const source = await sourceOnServer(a, m);
        if (!source) return null;
        const parts: any[] = ((await simpleParser(source, { skipImageLinks: true } as any)) as any).attachments || [];
        // Kept from now on, all of its files.
        await keepFiles(id, parseJson<any[]>(m.attachments_json, []), parts);
        return parts;
      })().finally(() => partsLooking.delete(id));
      partsLooking.set(id, p);
    }
    return p;
  }

  type Outgoing = {
    messageId: string;
    inReplyTo: string | null;
    refs: string | null;
    to: string[];
    cc: string[];
    subject: string;
    html: string;
    files: { name: string; mime: string; data: Buffer }[];
    blobs?: number[];
  };
  // Puts the mail into each internal recipient's Inbox, with their own
  // blocked senders and rules applied, and tells them.
  async function deliverInside(a: any, targets: Map<string, any[]>, m: Outgoing, opts: { auto?: boolean } = {}): Promise<number[]> {
    const accounts = new Map<number, any>();
    for (const list of targets.values()) for (const t of list) accounts.set(Number(t.id), t);
    if (!accounts.size) return [];
    const blobs = m.blobs || (m.files.length ? await blobIds(m.files) : []);
    const meta = m.files.map((f, idx) => ({ idx, name: f.name, type: f.mime, size: f.data.length }));
    const text = m.html.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    const fromEmail = String(a.email).toLowerCase();
    const fromName = a.display_name || a.email;
    const subject = m.subject || "(no subject)";
    const thread = threadOf(m.messageId, m.inReplyTo, m.refs);
    for (const t of accounts.values()) {
      // Already there (a retried send): once is enough.
      const dup: any[] = await queryDB("SELECT id FROM mail_messages WHERE account_id = ? AND message_id = ? AND folder_role = 'inbox' LIMIT 1", [Number(t.id), m.messageId]);
      if (dup.length) continue;
      const ruled = await incomingRules(
        Number(t.user_id),
        { fromEmail, fromName, to: m.to, subject, text, hasFiles: m.files.length > 0 },
        { labels: ["Inbox"], isRead: 0, isStarred: 0, category: categorize(fromEmail, subject, text) }
      );
      const ins: any = await queryDB(
        `INSERT INTO mail_messages
          (user_id, account_id, folder_role, uid, message_id, in_reply_to, refs, thread_id, from_name, from_email, to_json, cc_json, bcc_json, subject, body, snippet,
           mail_date, is_read, is_starred, labels_json, category, attachments_json, has_attachments, via_internal)
         VALUES (?, ?, 'inbox', NULL, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, UTC_TIMESTAMP(), ?, ?, ?, ?, ?, ?, 1)`,
        [
          Number(t.user_id),
          Number(t.id),
          m.messageId,
          m.inReplyTo,
          m.refs,
          thread,
          fromName,
          fromEmail,
          JSON.stringify(m.to),
          JSON.stringify(m.cc),
          subject,
          m.html,
          (text || subject).slice(0, 200),
          ruled.isRead,
          ruled.isStarred,
          JSON.stringify(ruled.labels),
          ruled.category,
          JSON.stringify(meta),
          meta.length ? 1 : 0
        ]
      );
      const id = Number(ins.insertId);
      for (let i = 0; i < m.files.length; i++) {
        await queryDB("INSERT INTO mail_files (message_id, idx, name, mime, size, data, blob_id) VALUES (?, ?, ?, ?, ?, NULL, ?)", [id, i, m.files[i].name, m.files[i].mime, m.files[i].data.length, blobs[i]]);
      }
      if (!Number(t.user_id)) continue; // held for an Employee with no login yet
      io.to(`user:${Number(t.user_id)}`).emit("mail:changed", { accountId: Number(t.id) });
      if (ruled.labels.includes("Inbox") && t.notify !== false) {
        announceNew(Number(t.user_id), Number(t.id), [{ id, fromName, fromEmail, subject }]);
        if (!opts.auto) {
          const full: any = ((await queryDB("SELECT * FROM mail_accounts WHERE id = ?", [Number(t.id)])) || [])[0];
          if (full) void maybeVacationReply(full, fromEmail, subject, new Date()).catch(() => undefined);
        }
      }
    }
    return blobs;
  }

  // -------------------------------------------------------------------------
  // Groups
  // -------------------------------------------------------------------------
  // A central group is an address on one of our domains (e.g.
  // accounts-team@credencehousinglimited.com) set up in Mail Administration.
  // Mail sent to it from Credence Mail goes to every member — inside
  // CredenceHR for colleagues, through the mail server for anyone outside.
  // Members: addresses picked by hand, plus (optional) every active Employee
  // or everyone in some departments, read from the Employee Directory each
  // time, so joiners and leavers are in and out without anyone editing it.
  // Who may write to it: anyone, only its members, or only the listed people.
  // The group address itself never goes to the mail server; mail from
  // outside CredenceHR to it isn't covered (that would be a cPanel forwarder).
  const GROUP_POLICIES = ["anyone", "members", "listed"] as const;
  const groupOut = (g: any) => ({
    id: Number(g.id),
    email: String(g.email),
    name: String(g.name || ""),
    description: g.description || "",
    members: parseJson<string[]>(g.members_json, []),
    allEmployees: !!Number(g.all_employees),
    departments: parseJson<string[]>(g.departments_json, []),
    sendPolicy: (GROUP_POLICIES as readonly string[]).includes(g.send_policy) ? g.send_policy : "members",
    senders: parseJson<string[]>(g.senders_json, []),
    active: !!Number(g.is_active)
  });
  async function groupsByEmail(emails: string[]): Promise<Map<string, ReturnType<typeof groupOut>>> {
    const out = new Map<string, ReturnType<typeof groupOut>>();
    const list = [...new Set(emails.map((x) => x.toLowerCase()))];
    if (!list.length) return out;
    const rows: any[] =
      (await queryDB(`SELECT * FROM mail_groups WHERE is_active = 1 AND email IN (${list.map(() => "?").join(",")})`, list).catch(() => [])) || [];
    for (const r of rows) out.set(String(r.email).toLowerCase(), groupOut(r));
    return out;
  }
  // Everyone the group reaches now (lower-case addresses).
  async function groupMembers(g: ReturnType<typeof groupOut>): Promise<string[]> {
    const set = new Set(g.members.map((x) => x.toLowerCase()).filter(isEmail));
    const rule = g.allEmployees ? "" : g.departments.length ? ` AND department IN (${g.departments.map(() => "?").join(",")})` : null;
    if (rule !== null) {
      const rows: any[] =
        (await queryDB(
          `/*unscoped*/ SELECT LOWER(TRIM(email)) AS email FROM all_employees WHERE is_active = 1 AND email IS NOT NULL AND email <> ''${rule}`,
          g.allEmployees ? [] : g.departments
        ).catch(() => [])) || [];
      for (const r of rows) if (isEmail(r.email)) set.add(r.email);
    }
    set.delete(g.email.toLowerCase());
    return [...set];
  }
  async function maySendToGroup(g: ReturnType<typeof groupOut>, sender: string, members: string[]): Promise<boolean> {
    const s = sender.toLowerCase();
    if (g.sendPolicy === "anyone") return true;
    if (g.sendPolicy === "listed") return g.senders.map((x) => x.toLowerCase()).includes(s);
    return members.includes(s);
  }
  // Splits recipients into plain addresses and groups, and opens each group
  // into its members. A group the sender may not write to is "denied".
  async function expandGroups(a: any, recipients: string[]) {
    const all = [...new Set(recipients.map((x) => x.toLowerCase()))];
    const groups = await groupsByEmail(all);
    const sender = String(a.email || "").toLowerCase();
    const rest = all.filter((x) => !groups.has(x));
    const members = new Set<string>();
    const info: { email: string; name: string; count: number; denied: boolean }[] = [];
    for (const [email, g] of groups) {
      const list = await groupMembers(g);
      const ok = await maySendToGroup(g, sender, list);
      info.push({ email, name: g.name, count: list.length, denied: !ok });
      if (ok) for (const m of list) if (m !== sender) members.add(m);
    }
    return { rest, members: [...members], groups: info };
  }

  // Sends one built message: inside CredenceHR to the internal recipients,
  // by SMTP to the rest. SMTP goes first — if it fails, nobody got it yet
  // and the mail can simply be sent again.
  async function sendRouted(
    a: any,
    recipients: string[],
    raw: Buffer,
    m: Outgoing,
    opts: { auto?: boolean; viaServer?: boolean; externalDone?: boolean; onExternalSent?: () => Promise<void> } = {}
  ) {
    // Group addresses are opened into their members (the To / Cc lines still
    // show the group, so a Reply all goes back to it).
    const g = await expandGroups(a, recipients);
    const denied = g.groups.filter((x) => x.denied);
    if (denied.length) throw bad(`You can't write to ${denied.map((x) => `${x.name} (${x.email})`).join(", ")} — ask Mail Administration to let you`, 403);
    const all = [...new Set([...g.rest, ...g.members])];
    const internal = await internalTargets(a, all, { create: true, viaServer: !!opts.viaServer });
    const external = all.filter((x) => !internal.has(x));
    // externalDone: a retry from the send queue after the mail server already took it.
    if (external.length && !opts.externalDone) {
      await sendRaw(a, { from: a.email, to: external }, raw);
      if (opts.onExternalSent) await opts.onExternalSent();
    }
    const blobs = internal.size ? await deliverInside(a, internal, m, opts) : [];
    return { internal: [...internal.keys()], external, blobs };
  }

  // -------------------------------------------------------------------------
  // Pushing a change to the mail server
  // -------------------------------------------------------------------------
  async function serverFlags(a: any, row: any, set: { read?: boolean; star?: boolean }) {
    if (!row.uid || !row.folder_role) return;
    await withAccountLock(Number(a.id), () =>
      withImap(a, async (c) => {
        const folders = await foldersOf(a, c);
        const path = folders[row.folder_role];
        if (!path) return;
        const lock = await c.getMailboxLock(path);
        try {
          const range = String(row.uid);
          if (set.read !== undefined) await (set.read ? c.messageFlagsAdd(range, ["\\Seen"], { uid: true }) : c.messageFlagsRemove(range, ["\\Seen"], { uid: true }));
          if (set.star !== undefined) await (set.star ? c.messageFlagsAdd(range, ["\\Flagged"], { uid: true }) : c.messageFlagsRemove(range, ["\\Flagged"], { uid: true }));
        } finally {
          lock.release();
        }
      })
    );
  }
  // Moves to another folder role; returns the new UID (or null).
  async function serverMove(a: any, row: any, toRole: string): Promise<number | null | undefined> {
    if (!row.uid || !row.folder_role || row.folder_role === toRole) return undefined;
    return withAccountLock(Number(a.id), () =>
      withImap(a, async (c) => {
        const folders = await foldersOf(a, c);
        const from = folders[row.folder_role];
        const to = folders[toRole];
        if (!from || !to) return undefined;
        const lock = await c.getMailboxLock(from);
        try {
          const r: any = await c.messageMove(String(row.uid), to, { uid: true });
          const map: Map<number, number> | undefined = r?.uidMap;
          return map?.get(Number(row.uid)) ?? null;
        } finally {
          lock.release();
        }
      })
    );
  }
  async function serverDelete(a: any, row: any) {
    if (!row.uid || !row.folder_role) return;
    await withAccountLock(Number(a.id), () =>
      withImap(a, async (c) => {
        const folders = await foldersOf(a, c);
        const path = folders[row.folder_role];
        if (!path) return;
        const lock = await c.getMailboxLock(path);
        try {
          await c.messageDelete(String(row.uid), { uid: true });
        } finally {
          lock.release();
        }
      })
    );
  }
  // Moving between Inbox / Trash / Spam: which folder a set of labels means.
  const roleForLabels = (labels: string[], current: string | null) => {
    if (labels.includes("Trash")) return "trash";
    if (labels.includes("Spam")) return "junk";
    const own = folderLabelOf(labels);
    if (own) return `f:${own.slice(7)}`;
    if (labels.includes("Inbox") && (current === "trash" || current === "junk")) return "inbox";
    // Out of one of the person's folders (to Inbox / Archive): back in the server's Inbox.
    if (folderIdOf(current)) return "inbox";
    return current;
  };

  // -------------------------------------------------------------------------
  // Message rows -> API shape (the credence-mail screens' Email type)
  // -------------------------------------------------------------------------
  const toApi = (r: any, withBody: boolean) => ({
    id: String(r.id),
    accountId: Number(r.account_id),
    threadId: r.thread_id,
    from: { name: r.from_name || (r.from_email || "").split("@")[0] || "Unknown", email: r.from_email || "" },
    to: parseJson<string[]>(r.to_json, []),
    cc: parseJson<string[]>(r.cc_json, []),
    bcc: parseJson<string[]>(r.bcc_json, []),
    subject: r.subject || "(no subject)",
    ...(withBody ? { body: r.body || "" } : {}),
    snippet: r.snippet || "",
    date: fromDb(r.mail_date),
    isRead: !!Number(r.is_read),
    isStarred: !!Number(r.is_starred),
    isImportant: !!Number(r.is_important),
    isDraft: parseJson<string[]>(r.labels_json, []).includes("Drafts"),
    labels: parseJson<string[]>(r.labels_json, []),
    category: r.category || "primary",
    attachments: parseJson<any[]>(r.attachments_json, []),
    hasAttachments: !!Number(r.has_attachments),
    scheduledSendTime: fromDb(r.scheduled_at),
    sendError: r.send_error || null,
    // The Outbox: 'queued' (waiting / will try again at nextAttemptAt) or 'sending'.
    sendState: r.send_state || null,
    sendAttempts: Number(r.send_attempts || 0),
    nextAttemptAt: fromDb(r.next_attempt_at),
    messageId: r.message_id || null,
    // Came / went inside CredenceHR, not through the mail server.
    internal: !!Number(r.via_internal),
    // Chosen "Send through the mail server" (kept on drafts / scheduled mail).
    viaServer: !!Number(r.via_server)
  });
  const LIST_COLS =
    "id, account_id, thread_id, from_name, from_email, to_json, cc_json, bcc_json, subject, snippet, mail_date, is_read, is_starred, is_important, labels_json, category, attachments_json, has_attachments, scheduled_at, send_error, message_id, via_internal, via_server, send_state, send_attempts, next_attempt_at, external_sent_at";
  async function messageOf(userId: number, id: any, withBody = true): Promise<any> {
    const rows: any[] = await queryDB(`SELECT ${withBody ? "*" : LIST_COLS + ", folder_role, uid"} FROM mail_messages WHERE id = ? AND user_id = ?`, [Number(id), userId]);
    if (!rows[0]) throw bad("Message not found.", 404);
    return rows[0];
  }

  // =========================================================================
  // Routes
  // =========================================================================

  // Whether Credence Mail is on for this account and ready on the server.
  app.get(
    "/api/mail/status",
    authenticateToken,
    handler(async (req, res) => {
      const enabled = isMySQL() && (await hasMail(req.user));
      if (enabled) await claimHeld(uid(req)).catch(() => undefined);
      res.json({
        enabled,
        serverReady: !!mailKey(),
        ourDomains: enabled ? (await systemSettings()).domains : [],
        canDirectory: enabled && (await hasDirectory(req.user)),
        canMyGroups: enabled && (await hasMyGroups(Number(req.user.id))),
        canFolders: enabled && (await hasFolders(Number(req.user.id))),
        accounts: enabled ? (await accountsOf(uid(req))).map(publicAccount) : []
      });
    })
  );

  // ---- Admin Panel -> Mail Administration ------------------------------------
  // Everyone's connected mailboxes in this company (queryDB scopes "users" to
  // the active company). Opening one uses X-Mail-View-As (requireMail above).
  async function adminMailboxes(): Promise<any[]> {
    return (
      (await queryDB(
        `SELECT a.id, a.user_id, a.email, a.display_name, a.provider, a.imap_host, a.smtp_host, a.last_sync_at, a.last_error, a.created_at,
                u.name AS user_name, u.email AS user_login, u.username AS user_username, u.role AS user_role
         FROM mail_accounts a JOIN users u ON u.id = a.user_id
         ORDER BY u.name ASC, a.email ASC`
      )) || []
    );
  }
  const noStore = (res: any) => res.setHeader("Cache-Control", "no-store");
  app.get(
    "/api/mail/admin/accounts",
    authenticateToken,
    requireModuleLayer("mail_admin", "read"),
    handler(async (req, res) => {
      if (!isMySQL()) throw bad("Credence Mail needs the MySQL database.", 503);
      const [canOpen, canPassword] = await Promise.all([hasModuleLayer(req.user, "mail_admin", "mail_open"), hasModuleLayer(req.user, "mail_admin", "mail_password")]);
      const isSuper = req.user.role === "superadmin";
      noStore(res);
      // One page at a time: the whole list used to be sent at once.
      const all = await adminMailboxes();
      const perPerson = new Map<number, number>();
      for (const r of all) perPerson.set(Number(r.user_id), (perPerson.get(Number(r.user_id)) || 0) + 1);
      const nameOf = (r: any) => String(r.user_name || r.user_login || r.user_username || `#${r.user_id}`);
      const q = String(req.query.q || "").trim().toLowerCase();
      const multi = String(req.query.multi || "") === "1";
      const perPage = Math.min(200, Math.max(10, Math.trunc(Number(req.query.per_page)) || 50));
      const filtered = all
        .filter((r) => !q || `${nameOf(r)} ${r.user_login || r.user_username || ""} ${r.email || ""}`.toLowerCase().includes(q))
        .filter((r) => !multi || (perPerson.get(Number(r.user_id)) || 0) > 1)
        // One person's mailboxes stay together.
        .sort((x, y) => nameOf(x).localeCompare(nameOf(y)) || Number(x.user_id) - Number(y.user_id));
      const pages = Math.max(1, Math.ceil(filtered.length / perPage));
      const page = Math.min(pages, Math.max(1, Math.trunc(Number(req.query.page)) || 1));
      res.json({
        canOpen,
        canPassword,
        serverReady: !!mailKey(),
        total: filtered.length,
        page,
        perPage,
        pages,
        totalMailboxes: all.length,
        people: perPerson.size,
        multiPeople: [...perPerson.values()].filter((n) => n > 1).length,
        items: filtered.slice((page - 1) * perPage, page * perPage).map((r) => ({
          id: Number(r.id),
          userId: Number(r.user_id),
          userName: nameOf(r),
          userLogin: r.user_login || r.user_username || "",
          emailAddress: r.email,
          name: r.display_name || r.email,
          provider: r.provider,
          imapHost: r.imap_host,
          smtpHost: r.smtp_host,
          lastSyncAt: fromDb(r.last_sync_at),
          lastError: r.last_error || null,
          connectedAt: fromDb(r.created_at),
          boxes: perPerson.get(Number(r.user_id)) || 1,
          // The Superadmin's own mailbox is only for the Superadmin.
          locked: r.user_role === "superadmin" && !isSuper
        }))
      });
    })
  );
  app.post(
    "/api/mail/admin/accounts/:id/password",
    authenticateToken,
    requireModuleLayer("mail_admin", "mail_password"),
    handler(async (req, res) => {
      if (!isMySQL()) throw bad("Credence Mail needs the MySQL database.", 503);
      const id = Number(req.params.id);
      const row = (await adminMailboxes()).find((r) => Number(r.id) === id);
      if (!row) throw bad("Mailbox not found.", 404);
      if (row.user_role === "superadmin" && req.user.role !== "superadmin") throw bad("Only the Superadmin can see this mailbox's password.", 403);
      const full: any = ((await queryDB("SELECT password_enc, provider FROM mail_accounts WHERE id = ?", [id])) || [])[0];
      if (!full) throw bad("Mailbox not found.", 404);
      if (isInternalBox(full)) throw bad("This mailbox is only inside CredenceHR — it has no saved password.", 409);
      const password = decryptSecret(full.password_enc);
      await queryDB("INSERT INTO mail_admin_log (actor_user_id, target_user_id, account_id, action, ip, created_at) VALUES (?, ?, ?, 'password', ?, UTC_TIMESTAMP())", [
        Number(req.user.id),
        Number(row.user_id),
        id,
        String(req.ip || "").slice(0, 64)
      ]);
      noStore(res);
      res.json({ password });
    })
  );
  app.get(
    "/api/mail/admin/log",
    authenticateToken,
    requireModuleLayer("mail_admin", "read"),
    handler(async (req, res) => {
      if (!isMySQL()) throw bad("Credence Mail needs the MySQL database.", 503);
      const perPage = Math.min(200, Math.max(10, Math.trunc(Number(req.query.per_page)) || 50));
      const total = Number((((await queryDB("SELECT COUNT(*) AS n FROM mail_admin_log l JOIN users t ON t.id = l.target_user_id")) as any[])[0] || {}).n || 0);
      const pages = Math.max(1, Math.ceil(total / perPage));
      const page = Math.min(pages, Math.max(1, Math.trunc(Number(req.query.page)) || 1));
      const rows: any[] =
        (await queryDB(
          `SELECT l.id, l.action, l.account_id, l.created_at, l.actor_user_id, l.target_user_id, a.name AS actor_name, t.name AS target_name, m.email AS mailbox
           FROM mail_admin_log l
           JOIN users t ON t.id = l.target_user_id
           LEFT JOIN users a ON a.id = l.actor_user_id
           LEFT JOIN mail_accounts m ON m.id = l.account_id
           ORDER BY l.id DESC LIMIT ? OFFSET ?`,
          [perPage, (page - 1) * perPage]
        )) || [];
      noStore(res);
      res.json({
        total,
        page,
        perPage,
        pages,
        items: rows.map((r) => ({
          id: Number(r.id),
          action: r.action,
          at: fromDb(r.created_at),
          actor: r.actor_name || `#${r.actor_user_id}`,
          target: r.target_name || `#${r.target_user_id}`,
          mailbox: r.mailbox || null
        }))
      });
    })
  );

  // Why an address gets the mail through the mail server and not inside.
  async function whyOutside(a: any, email: string): Promise<string> {
    const sys = await systemSettings();
    if (!sys.internalDelivery) return "internal delivery is turned off (Mail Administration)";
    if (!sys.domains.includes(domainOf(a.email))) return `it's sent from ${a.email}, which isn't one of our domains`;
    if (!sys.domains.includes(domainOf(email))) return "outside address";
    const blocked: any[] =
      (await queryDB(
        `/*unscoped*/ SELECT u.name FROM users u LEFT JOIN all_employees e ON e.user_id = u.id
         WHERE u.is_blocked = 1 AND (LOWER(TRIM(u.email)) = ? OR LOWER(TRIM(e.email)) = ?) LIMIT 1`,
        [email, email]
      ).catch(() => [])) || [];
    if (blocked[0]) return `${blocked[0].name}'s CredenceHR account is blocked`;
    const inactive: any[] = (await queryDB(`/*unscoped*/ SELECT name FROM all_employees WHERE LOWER(TRIM(email)) = ? AND is_active = 0 LIMIT 1`, [email]).catch(() => [])) || [];
    if (inactive[0]) return `${inactive[0].name} is no longer an active Employee`;
    if (sys.unconnected === "server") {
      // Someone of ours, just not on Credence Mail.
      const box: any[] =
        (await queryDB(
          `/*unscoped*/ SELECT m.provider, u.role, u.can_use_mail, u.is_onboarding, u.name FROM mail_accounts m LEFT JOIN users u ON u.id = m.user_id WHERE m.email = ? LIMIT 1`,
          [email]
        ).catch(() => [])) || [];
      const who: any[] =
        (await queryDB(
          `/*unscoped*/ SELECT u.name, u.role, u.can_use_mail, u.is_onboarding FROM users u WHERE LOWER(TRIM(u.email)) = ?
           UNION ALL SELECT e.name, NULL, NULL, NULL FROM all_employees e WHERE COALESCE(e.is_active, 1) = 1 AND LOWER(TRIM(e.email)) = ? LIMIT 1`,
          [email, email]
        ).catch(() => [])) || [];
      const b = box[0];
      const name = b?.name || who[0]?.name;
      if (b && !isInternalBox(b) && !(b.role === "superadmin" || (Number(b.can_use_mail) && !Number(b.is_onboarding))))
        return `${name || "This colleague"} has Credence Mail turned off — it goes to their mailbox through the mail server`;
      if (b || who[0]) return `${name || "This colleague"} hasn't connected their mailbox in Credence Mail — it goes to their mailbox through the mail server`;
    }
    return "no Employee in the Employee Directory (and no CredenceHR login) has this email";
  }

  // Admin: would mail from one address to another stay inside, and if not, why.
  app.get(
    "/api/mail/admin/check",
    authenticateToken,
    requireModuleLayer("mail_admin", "read"),
    handler(async (req, res) => {
      if (!isMySQL()) throw bad("Credence Mail needs the MySQL database.", 503);
      const from = str(req.query.from).toLowerCase();
      const to = str(req.query.to).toLowerCase();
      if (!isEmail(from) || !isEmail(to)) throw bad("Enter both addresses.");
      const inside = await internalTargets({ email: from }, [to], { create: false });
      res.json({ inside: inside.has(to), reason: inside.has(to) ? "Delivered inside CredenceHR." : await whyOutside({ email: from }, to) });
    })
  );

  // Compose: which of these recipients would get the mail inside CredenceHR
  // and which through the mail server (nothing is created or sent).
  app.post(
    "/api/mail/route-preview",
    ...gate,
    handler(async (req, res) => {
      const a = await accountOf(uid(req), req.body?.accountId);
      const written = [...new Set([...splitAddresses(req.body?.to), ...splitAddresses(req.body?.cc), ...splitAddresses(req.body?.bcc)].map((x) => x.toLowerCase()))];
      const g = await expandGroups(a, written);
      const all = [...new Set([...g.rest, ...g.members])];
      const viaServer = !!req.body?.viaServer;
      const inside = await internalTargets(a, all, { create: false, viaServer });
      const external = all.filter((x) => !inside.has(x));
      res.json({
        viaServer,
        internal: all.filter((x) => inside.has(x)),
        // Groups written, how many each reaches, and any the sender can't use.
        groups: g.groups,
        external,
        // Why each one goes through the mail server.
        reasons: Object.fromEntries(await Promise.all(external.map(async (x) => [x, viaServer ? "you chose to send through the mail server" : await whyOutside(a, x)]))),
        // So the screen can say why ours went out through the server.
        ourDomains: (await systemSettings()).domains,
        enabled: (await systemSettings()).internalDelivery
      });
    })
  );

  // Internal delivery on / off and which domains are ours. Seeing it: the
  // module's "read"; changing it: the explicit-only "mail_settings" layer.
  const publicSystem = async (req: any) => ({
    ...(await systemSettings()),
    canEdit: await hasModuleLayer(req.user, "mail_admin", "mail_settings"),
    canEditSignature: await hasModuleLayer(req.user, "mail_admin", "mail_signature")
  });
  app.get(
    "/api/mail/admin/settings",
    authenticateToken,
    requireModuleLayer("mail_admin", "read"),
    handler(async (req, res) => {
      if (!isMySQL()) throw bad("Credence Mail needs the MySQL database.", 503);
      res.json(await publicSystem(req));
    })
  );
  app.put(
    "/api/mail/admin/settings",
    authenticateToken,
    requireModuleLayer("mail_admin", "mail_settings"),
    handler(async (req, res) => {
      if (!isMySQL()) throw bad("Credence Mail needs the MySQL database.", 503);
      const b = req.body || {};
      const cur = await systemSettings();
      const on = b.internalDelivery === undefined ? cur.internalDelivery : !!b.internalDelivery;
      const unconnected: Unconnected = b.unconnected === undefined ? cur.unconnected : b.unconnected === "inside" ? "inside" : "server";
      let domains = cur.domains;
      if (b.domains !== undefined) {
        const list = (Array.isArray(b.domains) ? b.domains : String(b.domains).split(/[\s,;]+/)).map((d: any) => String(d || "").trim().toLowerCase().replace(/^@/, "")).filter(Boolean);
        const wrong = list.filter((d: string) => !DOMAIN_RE.test(d));
        if (wrong.length) throw bad(`Not a domain: ${wrong.join(", ")}`);
        domains = [...new Set<string>(list)].slice(0, 10);
        if (!domains.length) throw bad("Keep at least one domain (e.g. credencehousinglimited.com).");
      }
      await queryDB(
        `INSERT INTO mail_system_settings (id, internal_delivery, internal_domains, unconnected_route, updated_by) VALUES (1, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE internal_delivery = VALUES(internal_delivery), internal_domains = VALUES(internal_domains), unconnected_route = VALUES(unconnected_route), updated_by = VALUES(updated_by)`,
        [on ? 1 : 0, domains.join(","), unconnected, Number(req.user.id)]
      );
      systemCache = null;
      res.json(await publicSystem(req));
    })
  );


  // The links on the Credence design signature. Seeing them: the module's "read";
  // changing them: the explicit-only "mail_signature" layer. An empty address hides that link.
  app.put(
    "/api/mail/admin/signature-links",
    authenticateToken,
    requireModuleLayer("mail_admin", "mail_signature"),
    handler(async (req, res) => {
      if (!isMySQL()) throw bad("Credence Mail needs the MySQL database.", 503);
      const b = req.body || {};
      const cur = (await systemSettings()).signatureLinks;
      const pick = (key: "website" | "facebook" | "linkedin", label: string) => {
        if (b[key] === undefined) return cur[key];
        const v = String(b[key] ?? "").trim();
        if (v === "") return "";
        if (!/^https?:\/\/[^\s"'<>]{3,290}$/i.test(v)) throw bad(`${label} must be a full web address starting with https:// (or leave it empty to hide the link).`);
        return v;
      };
      const next = { website: pick("website", "Website"), facebook: pick("facebook", "Facebook"), linkedin: pick("linkedin", "LinkedIn") };
      await queryDB(
        `INSERT INTO mail_system_settings (id, sig_website, sig_facebook, sig_linkedin, updated_by) VALUES (1, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE sig_website = VALUES(sig_website), sig_facebook = VALUES(sig_facebook), sig_linkedin = VALUES(sig_linkedin), updated_by = VALUES(updated_by)`,
        [next.website, next.facebook, next.linkedin, Number(req.user.id)]
      );
      systemCache = null;
      res.json(await publicSystem(req));
    })
  );

  // ---- Groups: Mail Administration -> Groups ---------------------------------
  // Seeing them: the module's "read"; adding / changing / removing: the
  // explicit-only "mail_groups" layer.
  async function groupDepartments(): Promise<string[]> {
    const rows: any[] =
      (await queryDB("/*unscoped*/ SELECT DISTINCT department FROM all_employees WHERE is_active = 1 AND department IS NOT NULL AND department <> '' ORDER BY department").catch(() => [])) || [];
    return rows.map((r) => String(r.department));
  }
  app.get(
    "/api/mail/admin/groups",
    authenticateToken,
    requireModuleLayer("mail_admin", "read"),
    handler(async (req, res) => {
      if (!isMySQL()) throw bad("Credence Mail needs the MySQL database.", 503);
      noStore(res);
      const rows: any[] = (await queryDB("SELECT * FROM mail_groups ORDER BY name ASC")) || [];
      const items = [];
      for (const r of rows) {
        const g = groupOut(r);
        items.push({ ...g, memberCount: (await groupMembers(g)).length });
      }
      res.json({
        items,
        canEdit: await hasModuleLayer(req.user, "mail_admin", "mail_groups"),
        departments: await groupDepartments(),
        domains: (await systemSettings()).domains
      });
    })
  );
  // Who a group reaches right now, with names from the Employee Directory.
  app.get(
    "/api/mail/admin/groups/:id/members",
    authenticateToken,
    requireModuleLayer("mail_admin", "read"),
    handler(async (req, res) => {
      const r: any = ((await queryDB("SELECT * FROM mail_groups WHERE id = ?", [Number(req.params.id)])) || [])[0];
      if (!r) throw bad("Group not found.", 404);
      const list = await groupMembers(groupOut(r));
      const names = new Map<string, any>();
      if (list.length) {
        const rows: any[] =
          (await queryDB(
            `/*unscoped*/ SELECT LOWER(TRIM(email)) AS email, name, employee_id, designation, department FROM all_employees WHERE LOWER(TRIM(email)) IN (${list.map(() => "?").join(",")})`,
            list
          ).catch(() => [])) || [];
        for (const x of rows) names.set(x.email, x);
      }
      noStore(res);
      res.json(
        list
          .map((e) => {
            const x = names.get(e);
            return { email: e, name: x?.name || "", employeeId: x?.employee_id || "", designation: x?.designation || "", department: x?.department || "" };
          })
          .sort((p, q) => (p.name || p.email).localeCompare(q.name || q.email))
      );
    })
  );
  // Checks and cleans what the editor sent.
  async function groupInput(b: any, id: number | null) {
    const email = str(b.email).toLowerCase();
    const name = str(b.name);
    if (!isEmail(email)) throw bad("Enter the group's address, e.g. accounts-team@credencehousinglimited.com.");
    if (!name) throw bad("Give the group a name.");
    const domains = (await systemSettings()).domains;
    if (!domains.includes(domainOf(email))) throw bad(`The group's address must be on one of our domains (${domains.join(", ")}).`);
    const taken: any[] = (await queryDB("SELECT id FROM mail_groups WHERE email = ? AND id <> ?", [email, id || 0])) || [];
    if (taken.length) throw bad("Another group already has this address.");
    // A person's own address can't be a group, or their mail would vanish into it.
    const person: any[] =
      (await queryDB(
        `/*unscoped*/ SELECT name FROM users WHERE LOWER(TRIM(email)) = ? UNION SELECT name FROM all_employees WHERE LOWER(TRIM(email)) = ? LIMIT 1`,
        [email, email]
      ).catch(() => [])) || [];
    if (person.length) throw bad(`${email} is ${person[0].name}'s own address — pick another one for the group.`);
    const list = (v: any) =>
      [...new Set<string>((Array.isArray(v) ? v : String(v || "").split(/[\s,;]+/)).map((x: any) => String(x || "").trim().toLowerCase()).filter(Boolean))];
    const members = list(b.members);
    const senders = list(b.senders);
    const wrong = [...members, ...senders].filter((x) => !isEmail(x));
    if (wrong.length) throw bad(`Not an email address: ${wrong.slice(0, 5).join(", ")}`);
    if (members.includes(email)) throw bad("A group can't be a member of itself.");
    const departments = [...new Set<string>((Array.isArray(b.departments) ? b.departments : []).map((x: any) => String(x || "").trim()).filter(Boolean))];
    const allEmployees = !!b.allEmployees;
    if (!members.length && !departments.length && !allEmployees) throw bad("Add at least one member, a department, or every employee.");
    const sendPolicy = (GROUP_POLICIES as readonly string[]).includes(b.sendPolicy) ? b.sendPolicy : "members";
    if (sendPolicy === "listed" && !senders.length) throw bad("Add who may write to the group, or let everyone / its members.");
    return {
      email,
      name,
      description: str(b.description, 1000) || null,
      members: JSON.stringify(members.slice(0, 5000)),
      allEmployees: allEmployees ? 1 : 0,
      departments: JSON.stringify(departments.slice(0, 100)),
      sendPolicy,
      senders: JSON.stringify(senders.slice(0, 500)),
      active: b.active === false ? 0 : 1
    };
  }
  app.post(
    "/api/mail/admin/groups",
    authenticateToken,
    requireModuleLayer("mail_admin", "mail_groups"),
    handler(async (req, res) => {
      const v = await groupInput(req.body || {}, null);
      const r: any = await queryDB(
        `INSERT INTO mail_groups (email, name, description, members_json, all_employees, departments_json, send_policy, senders_json, is_active, created_by, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [v.email, v.name, v.description, v.members, v.allEmployees, v.departments, v.sendPolicy, v.senders, v.active, Number(req.user.id), Number(req.user.id)]
      );
      const row: any = ((await queryDB("SELECT * FROM mail_groups WHERE id = ?", [Number(r.insertId)])) || [])[0];
      res.status(201).json(groupOut(row));
    })
  );
  app.put(
    "/api/mail/admin/groups/:id",
    authenticateToken,
    requireModuleLayer("mail_admin", "mail_groups"),
    handler(async (req, res) => {
      const id = Number(req.params.id);
      const had: any[] = (await queryDB("SELECT id FROM mail_groups WHERE id = ?", [id])) || [];
      if (!had.length) throw bad("Group not found.", 404);
      const v = await groupInput(req.body || {}, id);
      await queryDB(
        `UPDATE mail_groups SET email = ?, name = ?, description = ?, members_json = ?, all_employees = ?, departments_json = ?, send_policy = ?, senders_json = ?, is_active = ?, updated_by = ? WHERE id = ?`,
        [v.email, v.name, v.description, v.members, v.allEmployees, v.departments, v.sendPolicy, v.senders, v.active, Number(req.user.id), id]
      );
      const row: any = ((await queryDB("SELECT * FROM mail_groups WHERE id = ?", [id])) || [])[0];
      res.json(groupOut(row));
    })
  );
  app.delete(
    "/api/mail/admin/groups/:id",
    authenticateToken,
    requireModuleLayer("mail_admin", "mail_groups"),
    handler(async (req, res) => {
      await queryDB("DELETE FROM mail_groups WHERE id = ?", [Number(req.params.id)]);
      res.json({ success: true });
    })
  );

  // ---- Groups in the composer ----------------------------------------------
  // The central groups this person may write to, and — with the Self Service
  // switch — their own groups.
  async function hasMyGroups(userId: number): Promise<boolean> {
    const rows: any[] = (await queryDB("SELECT role, can_use_mail_groups FROM users WHERE id = ?", [userId]).catch(() => [])) || [];
    return rows[0]?.role === "superadmin" || !!Number(rows[0]?.can_use_mail_groups);
  }
  const myGroupOut = (r: any) => ({ id: Number(r.id), name: String(r.name || ""), members: parseJson<string[]>(r.members_json, []) });
  app.get(
    "/api/mail/groups",
    ...gate,
    handler(async (req, res) => {
      noStore(res);
      const mine = await accountsOf(uid(req));
      const senders = mine.map((x: any) => String(x.email).toLowerCase());
      const rows: any[] = (await queryDB("SELECT * FROM mail_groups WHERE is_active = 1 ORDER BY name ASC").catch(() => [])) || [];
      const central = [];
      for (const r of rows) {
        const g = groupOut(r);
        const members = await groupMembers(g);
        let ok = false;
        for (const s of senders) if (await maySendToGroup(g, s, members)) ok = true;
        if (ok) central.push({ email: g.email, name: g.name, description: g.description, count: members.length });
      }
      const canMine = await hasMyGroups(uid(req));
      const own: any[] = canMine ? (await queryDB("SELECT * FROM mail_personal_groups WHERE user_id = ? ORDER BY name ASC", [uid(req)])) || [] : [];
      res.json({ central, mine: own.map(myGroupOut), canMine });
    })
  );

  // ---- My groups (Self Service switch users.can_use_mail_groups) -------------
  const requireMyGroups = async (req: any) => {
    if (req.mailViewAs) throw bad("Read only.", 403);
    if (!(await hasMyGroups(uid(req)))) throw bad("My groups isn't turned on for your account.", 403);
  };
  const myGroupInput = (b: any) => {
    const name = str(b.name);
    if (!name) throw bad("Give the group a name.");
    const members = [...new Set<string>((Array.isArray(b.members) ? b.members : String(b.members || "").split(/[\s,;]+/)).map((x: any) => String(x || "").trim().toLowerCase()).filter(Boolean))];
    const wrong = members.filter((x) => !isEmail(x));
    if (wrong.length) throw bad(`Not an email address: ${wrong.slice(0, 5).join(", ")}`);
    if (!members.length) throw bad("Add at least one person.");
    return { name, members: JSON.stringify(members.slice(0, 500)) };
  };
  app.post(
    "/api/mail/my-groups",
    ...gate,
    handler(async (req, res) => {
      await requireMyGroups(req);
      const n: any[] = (await queryDB("SELECT COUNT(*) AS n FROM mail_personal_groups WHERE user_id = ?", [uid(req)])) || [];
      if (Number(n[0]?.n || 0) >= 100) throw bad("You can keep up to 100 groups.");
      const v = myGroupInput(req.body || {});
      const r: any = await queryDB("INSERT INTO mail_personal_groups (user_id, name, members_json) VALUES (?, ?, ?)", [uid(req), v.name, v.members]);
      const row: any = ((await queryDB("SELECT * FROM mail_personal_groups WHERE id = ?", [Number(r.insertId)])) || [])[0];
      res.status(201).json(myGroupOut(row));
    })
  );
  app.put(
    "/api/mail/my-groups/:id",
    ...gate,
    handler(async (req, res) => {
      await requireMyGroups(req);
      const id = Number(req.params.id);
      const had: any[] = (await queryDB("SELECT id FROM mail_personal_groups WHERE id = ? AND user_id = ?", [id, uid(req)])) || [];
      if (!had.length) throw bad("Group not found.", 404);
      const v = myGroupInput(req.body || {});
      await queryDB("UPDATE mail_personal_groups SET name = ?, members_json = ? WHERE id = ? AND user_id = ?", [v.name, v.members, id, uid(req)]);
      const row: any = ((await queryDB("SELECT * FROM mail_personal_groups WHERE id = ?", [id])) || [])[0];
      res.json(myGroupOut(row));
    })
  );
  app.delete(
    "/api/mail/my-groups/:id",
    ...gate,
    handler(async (req, res) => {
      await requireMyGroups(req);
      await queryDB("DELETE FROM mail_personal_groups WHERE id = ? AND user_id = ?", [Number(req.params.id), uid(req)]);
      res.json({ success: true });
    })
  );

  // ---- Mailboxes ----------------------------------------------------------
  app.get(
    "/api/mail/accounts",
    ...gate,
    handler(async (req, res) => {
      await claimHeld(uid(req)).catch(() => undefined);
      res.json((await accountsOf(uid(req))).map(publicAccount));
    })
  );

  // Connect a mailbox: checked against the mail server, then saved.
  app.post(
    "/api/mail/accounts",
    ...gate,
    handler(async (req, res) => {
      const b = req.body || {};
      const email = str(b.email || b.emailAddress).toLowerCase();
      const password = typeof b.password === "string" ? b.password : "";
      if (!isEmail(email)) throw bad("Enter a valid email address.");
      if (!password) throw bad("Enter the mailbox password.");
      if (!mailKey()) throw bad("Credence Mail isn't set up on the server yet (MAIL_ENCRYPTION_KEY is missing). Ask the system administrator.", 503);
      const mine = await accountsOf(uid(req));
      if (mine.length >= 5 && !mine.some((x) => x.email === email)) throw bad("At most 5 mailboxes per account.");
      const provider = detectProvider(email);
      const p = PRESETS[provider];
      const domain = email.split("@")[1];
      const a: any = {
        user_id: uid(req),
        email,
        display_name: str(b.name) || req.user.name || email.split("@")[0],
        provider,
        imap_host: str(b.imapHost) || p?.imapHost || domain,
        imap_port: Number(b.imapPort) || p?.imapPort || 993,
        imap_secure: b.imapSecure !== undefined ? (b.imapSecure ? 1 : 0) : p ? (p.imapSecure ? 1 : 0) : 1,
        smtp_host: str(b.smtpHost) || p?.smtpHost || domain,
        smtp_port: Number(b.smtpPort) || p?.smtpPort || 465,
        smtp_secure: b.smtpSecure !== undefined ? (b.smtpSecure ? 1 : 0) : p ? (p.smtpSecure ? 1 : 0) : 1,
        username: str(b.username) || email,
        tls_insecure: 0
      };
      a.password_enc = encryptSecret(password);
      // IMAP must work; SMTP is checked too so sending won't fail later.
      try {
        await withImap(a, async (c) => resolveFolders(a, c));
      } catch (e: any) {
        throw bad(imapError(e), 400);
      }
      try {
        const t = await smtpTransport(a, password, !!a.tls_insecure);
        try {
          await t.verify();
        } catch (e: any) {
          if (a.tls_insecure || !isCertError(e)) throw e;
          await (await smtpTransport(a, password, true)).verify();
          a.tls_insecure = 1;
        }
      } catch (e: any) {
        throw bad(`Reading mail works, but sending doesn't: ${e?.response || e?.message || e}. Check the SMTP settings.`, 400);
      }
      await queryDB(
        `INSERT INTO mail_accounts (user_id, email, display_name, provider, imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure, username, password_enc, tls_insecure, folders_json, is_default)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE display_name = VALUES(display_name), provider = VALUES(provider), imap_host = VALUES(imap_host), imap_port = VALUES(imap_port),
           imap_secure = VALUES(imap_secure), smtp_host = VALUES(smtp_host), smtp_port = VALUES(smtp_port), smtp_secure = VALUES(smtp_secure),
           username = VALUES(username), password_enc = VALUES(password_enc), tls_insecure = VALUES(tls_insecure), folders_json = VALUES(folders_json), last_error = NULL`,
        [a.user_id, a.email, a.display_name, a.provider, a.imap_host, a.imap_port, a.imap_secure, a.smtp_host, a.smtp_port, a.smtp_secure, a.username, a.password_enc, a.tls_insecure, a.folders_json, mine.length ? 0 : 1]
      );
      const saved: any = ((await queryDB("SELECT * FROM mail_accounts WHERE user_id = ? AND email = ?", [a.user_id, a.email])) || [])[0];
      res.status(201).json(publicAccount(saved));
      // First sync in the background; the screen hears "mail:changed".
      syncAndNotify(saved).catch(() => undefined);
    })
  );

  app.put(
    "/api/mail/accounts/:id",
    ...gate,
    handler(async (req, res) => {
      const a = await accountOf(uid(req), req.params.id);
      const name = str(req.body?.name);
      if (name) await queryDB("UPDATE mail_accounts SET display_name = ? WHERE id = ?", [name, Number(a.id)]);
      if (req.body?.isDefault) {
        await queryDB("UPDATE mail_accounts SET is_default = 0 WHERE user_id = ?", [uid(req)]);
        await queryDB("UPDATE mail_accounts SET is_default = 1 WHERE id = ?", [Number(a.id)]);
      }
      res.json(publicAccount(await accountOf(uid(req), a.id)));
    })
  );

  app.delete(
    "/api/mail/accounts/:id",
    ...gate,
    handler(async (req, res) => {
      const a = await accountOf(uid(req), req.params.id);
      stopIdle(Number(a.id));
      await queryDB("DELETE f FROM mail_files f JOIN mail_messages m ON m.id = f.message_id WHERE m.account_id = ?", [Number(a.id)]);
      await queryDB("DELETE FROM mail_messages WHERE account_id = ?", [Number(a.id)]);
      await queryDB("DELETE FROM mail_folder_state WHERE account_id = ?", [Number(a.id)]);
      await queryDB("DELETE FROM mail_vacation_log WHERE account_id = ?", [Number(a.id)]);
      await queryDB("DELETE FROM mail_accounts WHERE id = ?", [Number(a.id)]);
      if (Number(a.is_default)) {
        const rest = await accountsOf(uid(req));
        if (rest[0]) await queryDB("UPDATE mail_accounts SET is_default = 1 WHERE id = ?", [Number(rest[0].id)]);
      }
      res.json({ success: true });
    })
  );

  // ---- Sync ---------------------------------------------------------------
  const lastManualSync = new Map<string, number>();
  app.post(
    "/api/mail/sync",
    ...gate,
    handler(async (req, res) => {
      const list = req.body?.accountId ? [await accountOf(uid(req), req.body.accountId)] : await accountsOf(uid(req));
      const result: any[] = [];
      for (const a of list) {
        // A sync for the same mailbox a few seconds ago is enough.
        const syncKey = `${a.id}:${Number(req.body?.folderId) || ""}`;
        const prev = lastManualSync.get(syncKey) || 0;
        if (Date.now() - prev < 10_000) {
          result.push({ accountId: Number(a.id), skipped: true });
          continue;
        }
        lastManualSync.set(syncKey, Date.now());
        try {
          // { folderId }: just that one of the person's folders (opened in the list).
          const fid = Number(req.body?.folderId);
          const r = await syncAndNotify(a, fid > 0 ? [`f:${fid}`] : undefined);
          result.push({ accountId: Number(a.id), inbox: r.inbox, sent: r.sent, spam: r.junk, folders: r.folders });
        } catch (e: any) {
          result.push({ accountId: Number(a.id), error: e.message });
        }
      }
      res.json({ accounts: result });
    })
  );

  // ---- My folders (part of Credence Mail) -----------------------------------
  const requireFolders = async (req: any, write: boolean) => {
    if (write && req.mailViewAs) throw bad("Read only.", 403);
    // An admin reading someone's mailbox (requireMail checked "mail_open") sees its folders too.
    if (req.mailViewAs) return;
    if (!(await hasFolders(uid(req)))) throw bad("Credence Mail isn't turned on for your account.", 403);
  };
  const RESERVED_FOLDERS = new Set(["inbox", "sent", "sent items", "trash", "deleted items", "spam", "junk", "drafts", "archive", "starred", "important", "scheduled", "all"]);
  const folderName = (v: any, delim: string) => {
    const name = String(v ?? "").replace(/[\u0000-\u001f]/g, "").trim();
    if (!name) throw bad("Give the folder a name.");
    if (name.length > 60) throw bad("A folder name can be at most 60 characters.");
    if (name.includes(delim) || /[\\/*%]/.test(name)) throw bad(`A folder name can't have ${delim === "/" ? "/" : `"${delim}" or /`} \\ * or %.`);
    return name;
  };
  const folderOut = (r: any, counts: Map<string, any>) => {
    const c = counts.get(`Folder:${r.id}`) || {};
    return { id: Number(r.id), accountId: Number(r.account_id), name: r.name, path: r.path, parentId: r.parent_id == null ? null : Number(r.parent_id), selectable: !!Number(r.selectable), systemRole: r.system_role || null, total: Number(c.n || 0), unread: Number(c.unread || 0) };
  };
  async function folderCounts(userId: number) {
    const rows: any[] =
      (await queryDB(
        `SELECT labels_json, is_read FROM mail_messages WHERE user_id = ? AND labels_json LIKE '%"Folder:%' AND labels_json NOT LIKE '%"Trash"%' AND labels_json NOT LIKE '%"Spam"%'`,
        [userId]
      ).catch(() => [])) || [];
    const m = new Map<string, any>();
    for (const r of rows) {
      const l = folderLabelOf(parseJson<string[]>(r.labels_json, []));
      if (!l) continue;
      const c = m.get(l) || { n: 0, unread: 0 };
      c.n++;
      if (!Number(r.is_read)) c.unread++;
      m.set(l, c);
    }
    return m;
  }
  const myFolder = async (req: any, id: any) => {
    const f: any = ((await queryDB("SELECT * FROM mail_folders WHERE id = ? AND user_id = ?", [Number(id), uid(req)])) || [])[0];
    if (!f) throw bad("That folder no longer exists.", 404);
    return { f, a: await accountOf(uid(req), f.account_id) };
  };
  // ?accountId= &refresh=1 — every mailbox's folders (as the server has them), with counts.
  app.get(
    "/api/mail/folders",
    ...gate,
    handler(async (req, res) => {
      noStore(res);
      await requireFolders(req, false);
      const list = req.query.accountId ? [await accountOf(uid(req), req.query.accountId)] : await accountsOf(uid(req));
      const errors: any[] = [];
      for (const a of list) await refreshFolders(a, req.query.refresh === "1").catch((e) => errors.push({ accountId: Number(a.id), error: imapError(e) }));
      const counts = await folderCounts(uid(req));
      const out: any[] = [];
      for (const a of list) out.push(...(await folderRows(Number(a.id))).map((r) => folderOut(r, counts)));
      res.json({ folders: out, errors });
    })
  );
  // { accountId, name, parentId? } — a new folder on the mail server.
  app.post(
    "/api/mail/folders",
    ...gate,
    handler(async (req, res) => {
      await requireFolders(req, true);
      const a = await accountOf(uid(req), req.body?.accountId);
      const parent = req.body?.parentId ? (await myFolder(req, req.body.parentId)).f : null;
      if (parent && Number(parent.account_id) !== Number(a.id)) throw bad("That folder belongs to another mailbox.");
      if ((await folderRows(Number(a.id))).length >= 300) throw bad("At most 300 folders in a mailbox.");
      let path = "";
      let name = "";
      if (isInternalBox(a)) {
        name = folderName(req.body?.name, "/");
        path = parent ? `${parent.path}/${name}` : name;
      } else {
        await withAccountLock(Number(a.id), () =>
          withImap(a, async (c) => {
            const ns: any = (c as any).namespace || {};
            const delim = ns.delimiter || (await c.list())[0]?.delimiter || "/";
            name = folderName(req.body?.name, delim);
            if (!parent && RESERVED_FOLDERS.has(name.toLowerCase())) throw bad(`"${name}" is already a mail folder — pick another name.`);
            path = parent ? `${parent.path}${delim}${name}` : `${ns.prefix || ""}${name}`;
            const exists = (await c.list()).some((m: any) => String(m.path).toLowerCase() === path.toLowerCase());
            if (exists) throw bad(`There is already a folder "${name}" here.`);
            const r: any = await c.mailboxCreate(path);
            path = String(r?.path || path);
            await c.mailboxSubscribe(path).catch(() => undefined);
          })
        );
      }
      const dupe: any[] = await queryDB("SELECT id FROM mail_folders WHERE account_id = ? AND LOWER(path) = LOWER(?)", [Number(a.id), path]);
      if (dupe.length) throw bad(`There is already a folder "${name}" here.`);
      const ins: any = await queryDB("INSERT INTO mail_folders (account_id, user_id, path, name, parent_id, selectable) VALUES (?, ?, ?, ?, ?, 1)", [
        Number(a.id), uid(req), path.slice(0, 500), name, parent ? Number(parent.id) : null
      ]);
      res.json({ success: true, folder: folderOut({ id: ins.insertId, account_id: a.id, name, path, parent_id: parent?.id ?? null, selectable: 1 }, new Map()) });
    })
  );
  // { name } — renamed on the server; the folders inside it move with it.
  app.patch(
    "/api/mail/folders/:id",
    ...gate,
    handler(async (req, res) => {
      await requireFolders(req, true);
      const { f, a } = await myFolder(req, req.params.id);
      if (f.system_role) throw bad(`This is your ${ROLE_LABEL[f.system_role] || "mail"} folder — it can't be renamed here.`);
      const all = await folderRows(Number(a.id));
      let newPath = "";
      let name = "";
      if (isInternalBox(a)) {
        name = folderName(req.body?.name, "/");
        const cut = String(f.path).lastIndexOf("/");
        newPath = cut > 0 ? `${String(f.path).slice(0, cut)}/${name}` : name;
      } else {
        await withAccountLock(Number(a.id), () =>
          withImap(a, async (c) => {
            const list = await c.list();
            const delim = list.find((m: any) => String(m.path) === String(f.path))?.delimiter || (c as any).namespace?.delimiter || "/";
            name = folderName(req.body?.name, delim);
            const cut = String(f.path).lastIndexOf(delim);
            const ns: any = (c as any).namespace || {};
            newPath = cut > 0 ? `${String(f.path).slice(0, cut)}${delim}${name}` : `${ns.prefix && String(f.path).startsWith(ns.prefix) ? ns.prefix : ""}${name}`;
            if (newPath === f.path) return;
            if (!f.parent_id && RESERVED_FOLDERS.has(name.toLowerCase())) throw bad(`"${name}" is already a mail folder — pick another name.`);
            if (list.some((m: any) => String(m.path).toLowerCase() === newPath.toLowerCase() && String(m.path) !== String(f.path))) throw bad(`There is already a folder "${name}" here.`);
            const r: any = await c.mailboxRename(String(f.path), newPath);
            newPath = String(r?.newPath || newPath);
            await c.mailboxSubscribe(newPath).catch(() => undefined);
          })
        );
      }
      if (newPath && newPath !== f.path) {
        // This folder and every folder inside it: the new path in front.
        const inside = (id: number): any[] => all.filter((r) => Number(r.parent_id) === id).flatMap((r) => [r, ...inside(Number(r.id))]);
        for (const r of [f, ...inside(Number(f.id))]) {
          const p = String(r.path);
          if (!p.startsWith(String(f.path))) continue;
          const np = newPath + p.slice(String(f.path).length);
          await queryDB("UPDATE mail_folders SET path = ?, name = IF(id = ?, ?, name) WHERE id = ?", [np.slice(0, 500), Number(f.id), name, Number(r.id)]);
          await queryDB("UPDATE mail_folder_state SET path = ? WHERE account_id = ? AND role = ?", [np.slice(0, 255), Number(a.id), `f:${r.id}`]);
        }
      }
      res.json({ success: true });
    })
  );
  // Deleted on the server with the folders inside it; their mail goes back to Inbox first — no mail is deleted.
  app.delete(
    "/api/mail/folders/:id",
    ...gate,
    handler(async (req, res) => {
      await requireFolders(req, true);
      const { f, a } = await myFolder(req, req.params.id);
      if (f.system_role) throw bad(`This is your ${ROLE_LABEL[f.system_role] || "mail"} folder — it can't be deleted here.`);
      const all = await folderRows(Number(a.id));
      const under = (id: number): any[] => all.filter((r) => Number(r.parent_id) === id).flatMap((r) => [...under(Number(r.id)), r]);
      const doomed = [...under(Number(f.id)), f]; // deepest first
      let moved = 0;
      const toInbox = async (id: number, map?: Map<number, number>) => {
        const rows: any[] = (await queryDB("SELECT id, uid, labels_json FROM mail_messages WHERE account_id = ? AND labels_json LIKE ?", [Number(a.id), `%${JSON.stringify(`Folder:${id}`)}%`])) || [];
        for (const r of rows) {
          const labels = parseJson<string[]>(r.labels_json, []).filter((l) => l !== `Folder:${id}`);
          if (!labels.includes("Inbox")) labels.unshift("Inbox");
          const newUid = r.uid != null && map ? map.get(Number(r.uid)) ?? null : r.uid;
          await queryDB("UPDATE mail_messages SET labels_json = ?, folder_role = 'inbox', uid = ? WHERE id = ?", [JSON.stringify(labels), newUid, Number(r.id)]);
        }
        moved += rows.length;
      };
      if (isInternalBox(a)) {
        for (const r of doomed) await toInbox(Number(r.id));
      } else {
        await withAccountLock(Number(a.id), () =>
          withImap(a, async (c) => {
            for (const r of doomed) {
              let map: Map<number, number> | undefined;
              if (Number(r.selectable)) {
                const lock = await c.getMailboxLock(String(r.path)).catch(() => null);
                if (lock) {
                  try {
                    if (Number((c as any).mailbox?.exists || 0) > 0) map = ((await c.messageMove("1:*", "INBOX")) as any)?.uidMap;
                  } finally {
                    lock.release();
                  }
                }
              }
              await toInbox(Number(r.id), map);
              await c.mailboxDelete(String(r.path)).catch((e: any) => {
                if (!/NONEXISTENT|doesn't exist|not exist/i.test(String(e?.responseText || e?.message || ""))) throw e;
              });
            }
          })
        );
      }
      for (const r of doomed) {
        await queryDB("DELETE FROM mail_folder_state WHERE account_id = ? AND role = ?", [Number(a.id), `f:${r.id}`]);
        await queryDB("DELETE FROM mail_folders WHERE id = ?", [Number(r.id)]);
      }
      io.to(`user:${uid(req)}`).emit("mail:changed", { accountId: Number(a.id) });
      res.json({ success: true, folders: doomed.length, movedToInbox: moved });
    })
  );

  // ---- Messages -----------------------------------------------------------
  // ?accountId= &label=Inbox|Sent|Drafts|Scheduled|Starred|Important|Spam|Trash|Archive|<own>
  // &category= &q= &page= &limit=  (one page at a time, no bodies)
  app.get(
    "/api/mail/messages",
    ...gate,
    handler(async (req, res) => {
      const where: string[] = ["user_id = ?"];
      const params: any[] = [uid(req)];
      if (req.query.accountId) {
        await accountOf(uid(req), req.query.accountId);
        where.push("account_id = ?");
        params.push(Number(req.query.accountId));
      }
      const label = str(req.query.label, 60) || "Inbox";
      const has = (l: string) => `labels_json LIKE ${queryLike(l)}`;
      const queryLike = (l: string) => {
        params.push(`%${JSON.stringify(l)}%`);
        return "?";
      };
      if (label === "Starred") where.push("is_starred = 1", `NOT ${has("Trash")}`, `NOT ${has("Spam")}`);
      else if (label === "Important") where.push("is_important = 1", `NOT ${has("Trash")}`, `NOT ${has("Spam")}`);
      else if (label === "All") where.push(`NOT ${has("Trash")}`, `NOT ${has("Spam")}`, `NOT ${has("Drafts")}`, `NOT ${has("Scheduled")}`, `NOT ${has("Outbox")}`);
      else if (label === "Unread") where.push("is_read = 0", has("Inbox"));
      else {
        where.push(has(label));
        if (label !== "Trash") where.push(`NOT ${has("Trash")}`);
        if (label !== "Spam" && label !== "Trash") where.push(`NOT ${has("Spam")}`);
      }
      if (req.query.category) {
        where.push("category = ?");
        params.push(str(req.query.category, 30));
      }
      // "Unread" filter on any folder.
      if (req.query.unread === "1") where.push("is_read = 0");
      const q = str(req.query.q, 200);
      if (q) {
        // Each word on its own, anywhere in the mail (subject, people, text).
        for (const word of q.split(/\s+/).filter(Boolean).slice(0, 8)) {
          where.push("(subject LIKE ? OR from_name LIKE ? OR from_email LIKE ? OR to_json LIKE ? OR cc_json LIKE ? OR snippet LIKE ? OR body LIKE ?)");
          const t = `%${word.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
          params.push(t, t, t, t, t, t, t);
        }
      }
      const limit = Math.min(200, Math.max(1, Math.floor(Number(req.query.limit)) || 50));
      const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
      const w = where.join(" AND ");
      const [countRows, rows]: any[] = await Promise.all([
        queryDB(`SELECT COUNT(*) AS n, SUM(is_read = 0) AS unread FROM mail_messages WHERE ${w}`, params),
        queryDB(`SELECT ${LIST_COLS} FROM mail_messages WHERE ${w} ORDER BY mail_date DESC, id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}`, params)
      ]);
      res.json({ items: rows.map((r: any) => toApi(r, false)), total: Number(countRows[0]?.n || 0), unread: Number(countRows[0]?.unread || 0), page, limit });
    })
  );

  // { label: Inbox | Sent | Spam | Folder:<id>, accountId? } — older mail
  // than the mailbox brought in (it starts with the latest INITIAL_SYNC of
  // each folder): the next OLDER_BATCH from the server, oldest kept last.
  const OLDER_BATCH = 100;
  app.post(
    "/api/mail/older",
    ...gate,
    handler(async (req, res) => {
      const label = String(req.body?.label || "");
      const fid = /^Folder:(\d+)$/.exec(label)?.[1];
      const role = fid ? `f:${fid}` : label === "Inbox" ? "inbox" : label === "Sent" ? "sent" : label === "Spam" ? "junk" : "";
      if (!role) throw bad("Older mail comes for Inbox, Sent, Spam or one of your folders.");
      let list: any[];
      if (fid) {
        await requireFolders(req, false);
        const { f, a } = await myFolder(req, fid);
        if (!Number(f.selectable)) throw bad("That folder only holds other folders.");
        list = [a];
      } else list = req.body?.accountId ? [await accountOf(uid(req), req.body.accountId)] : await accountsOf(uid(req));
      let added = 0;
      let left = 0;
      for (const a of list) {
        if (isInternalBox(a)) continue;
        // Never synced yet: the normal first sync brings the latest ones.
        const known: any[] = await queryDB("SELECT MIN(uid) AS u FROM mail_messages WHERE account_id = ? AND folder_role = ? AND uid IS NOT NULL", [Number(a.id), role]);
        if (!known[0]?.u) {
          const r = await syncAndNotify(a, [role]).catch(() => null);
          added += r ? r.inbox + r.sent + r.junk + r.folders : 0;
          continue;
        }
        await withAccountLock(Number(a.id), () =>
          withImap(a, async (c) => {
            const path = (await allFoldersOf(a, c))[role];
            if (!path) return;
            const lock = await c.getMailboxLock(path);
            try {
              const upto = Number(known[0].u) - 1;
              if (upto < 1) return;
              const uids: number[] = ((await c.search({ uid: `1:${upto}` }, { uid: true })) || []) as number[];
              const take = uids.slice(-OLDER_BATCH);
              left += uids.length - take.length;
              if (!take.length) return;
              for await (const m of c.fetch(take.join(","), { uid: true, envelope: true, flags: true, source: true, internalDate: true }, { uid: true })) {
                // Old mail: no alert, no auto-reply; rules don't move it.
                const row = await storeFetched(a, role, m, false, true);
                if (row) added++;
              }
            } finally {
              lock.release();
            }
          })
        );
      }
      res.json({ added, left });
    })
  );

  // Search the mail server itself. A mailbox comes in with only its latest
  // INITIAL_SYNC mails, so older mail could never be found from here.
  // Matches not stored yet are fetched like any other mail (newest first,
  // up to 50 a search); the list's own search then shows them.
  const SERVER_SEARCH_MAX = 50;
  app.post(
    "/api/mail/search-server",
    ...gate,
    handler(async (req, res) => {
      const q = str(req.body?.q, 200).trim();
      const label = str(req.body?.label, 60) || "Inbox";
      const roles = label === "Inbox" ? ["inbox"] : label === "Sent" ? ["sent"] : label === "Spam" ? ["junk"] : ["All", "Starred", "Important"].includes(label) ? ["inbox", "sent"] : [];
      if (q.length < 2 || !roles.length) return res.json({ added: 0 });
      const list = req.body?.accountId ? [await accountOf(uid(req), req.body.accountId)] : await accountsOf(uid(req));
      let added = 0;
      const errors: string[] = [];
      for (const a of list) {
        if (isInternalBox(a)) continue;
        try {
          const work = withAccountLock(Number(a.id), () =>
            withImap(a, async (c) => {
              const folders = await foldersOf(a, c);
              for (const role of roles) {
                const path = folders[role];
                if (!path) continue;
                const lock = await c.getMailboxLock(path);
                try {
                  // The mail server gets the longest word (IMAP can't AND several
                  // either-or tests); the list's own search then needs every word.
                  const word = q.split(/\s+/).filter(Boolean).sort((x, y) => y.length - x.length)[0];
                  const found: any = await c.search({ or: [{ subject: word }, { from: word }, { to: word }, { body: word }] }, { uid: true }).catch(() => false);
                  const uids: number[] = Array.isArray(found) ? found.map(Number) : [];
                  if (!uids.length) continue;
                  const have = new Set<number>();
                  for (let i = 0; i < uids.length; i += 500) {
                    const part = uids.slice(i, i + 500);
                    const rows: any[] = await queryDB(
                      `SELECT uid FROM mail_messages WHERE account_id = ? AND folder_role = ? AND uid IN (${part.map(() => "?").join(",")})`,
                      [Number(a.id), role, ...part]
                    );
                    for (const r of rows) have.add(Number(r.uid));
                  }
                  const missing = uids.filter((u) => !have.has(u)).sort((x, y) => y - x).slice(0, SERVER_SEARCH_MAX);
                  if (!missing.length) continue;
                  const msgs: any[] = [];
                  for await (const m of c.fetch(missing.join(","), { uid: true, envelope: true, flags: true, source: true, internalDate: true }, { uid: true })) msgs.push(m);
                  for (const m of msgs) if (await storeFetched(a, role, m, false)) added++;
                } finally {
                  lock.release();
                }
              }
            })
          );
          // A slow server: answer anyway; the mail still lands for the next look.
          await Promise.race([work, new Promise((r) => setTimeout(r, 25_000))]);
        } catch (e: any) {
          errors.push(e?.status ? e.message : imapError(e));
        }
      }
      res.json({ added, errors });
    })
  );

  // Unread / item counts for the folder list.
  app.get(
    "/api/mail/counts",
    ...gate,
    handler(async (req, res) => {
      const params: any[] = [uid(req)];
      let acc = "";
      if (req.query.accountId) {
        await accountOf(uid(req), req.query.accountId);
        acc = " AND account_id = ?";
        params.push(Number(req.query.accountId));
      }
      const rows: any[] = await queryDB(
        `SELECT
           SUM(labels_json LIKE '%"Inbox"%' AND labels_json NOT LIKE '%"Trash"%' AND labels_json NOT LIKE '%"Spam"%' AND is_read = 0) AS inbox_unread,
           SUM(labels_json LIKE '%"Spam"%' AND labels_json NOT LIKE '%"Trash"%' AND is_read = 0) AS spam_unread,
           SUM(labels_json LIKE '%"Drafts"%' AND labels_json NOT LIKE '%"Trash"%') AS drafts,
           SUM(labels_json LIKE '%"Scheduled"%') AS scheduled,
           SUM(labels_json LIKE '%"Outbox"%' AND labels_json NOT LIKE '%"Trash"%') AS outbox,
           SUM(is_starred = 1 AND labels_json NOT LIKE '%"Trash"%') AS starred
         FROM mail_messages WHERE user_id = ?${acc}`,
        params
      );
      const r = rows[0] || {};
      res.json({ inboxUnread: Number(r.inbox_unread || 0), spamUnread: Number(r.spam_unread || 0), drafts: Number(r.drafts || 0), scheduled: Number(r.scheduled || 0), outbox: Number(r.outbox || 0), starred: Number(r.starred || 0) });
    })
  );

  app.get(
    "/api/mail/messages/:id",
    ...gate,
    handler(async (req, res) => res.json(toApi(await messageOf(uid(req), req.params.id), true)))
  );

  // The whole conversation (same thread), oldest first.
  app.get(
    "/api/mail/threads/:threadId",
    ...gate,
    handler(async (req, res) => {
      const rows: any[] = await queryDB(
        "SELECT * FROM mail_messages WHERE user_id = ? AND thread_id = ? AND labels_json NOT LIKE '%\"Trash\"%' ORDER BY mail_date ASC, id ASC LIMIT 100",
        [uid(req), str(req.params.threadId, 64)]
      );
      res.json(rows.map((r) => toApi(r, true)));
    })
  );

  // One attachment: from the saved copy (mail written here) or fetched from
  // the mail server (mail received).
  app.get(
    "/api/mail/messages/:id/attachments/:idx",
    ...gate,
    handler(async (req, res) => {
      const m = await messageOf(uid(req), req.params.id, false);
      const idx = Number(req.params.idx);
      const meta = parseJson<any[]>(m.attachments_json, []).find((x) => Number(x.idx) === idx);
      if (!meta) throw bad("Attachment not found.", 404);
      const send = (buf: Buffer, name: string, type: string) => {
        const safe = name.replace(/[^\w.\- ()]+/g, "_");
        res.setHeader("Content-Type", type || "application/octet-stream");
        res.setHeader("Content-Disposition", `${req.query.inline ? "inline" : "attachment"}; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(name)}`);
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.send(buf);
      };
      const local: any[] = await queryDB(
        "SELECT f.name, f.mime, COALESCE(f.data, b.data) AS data FROM mail_files f LEFT JOIN mail_blobs b ON b.id = f.blob_id WHERE f.message_id = ? AND f.idx = ?",
        [Number(m.id), idx]
      );
      if (local[0]?.data) return send(Buffer.isBuffer(local[0].data) ? local[0].data : Buffer.from(local[0].data), local[0].name, local[0].mime);
      const a = await accountOf(uid(req), m.account_id);
      if (isInternalBox(a) || (!m.uid && !m.message_id)) throw bad("This attachment is no longer available.", 404);
      const parts = await partsOnServer(a, m);
      if (!parts) throw bad("No longer in any folder on the mail server.", 404);
      const part = partOf(meta, parts);
      if (!part?.content) throw bad("This attachment is no longer available.", 404);
      send(part.content, meta.name, meta.type);
    })
  );

  // Read / star / important / labels / category — also on the mail server.
  async function applyPatch(userId: number, row: any, patch: any) {
    const sets: string[] = [];
    const vals: any[] = [];
    const flagSet: { read?: boolean; star?: boolean } = {};
    if (patch.isRead !== undefined) {
      sets.push("is_read = ?");
      vals.push(patch.isRead ? 1 : 0);
      flagSet.read = !!patch.isRead;
    }
    if (patch.isStarred !== undefined) {
      sets.push("is_starred = ?");
      vals.push(patch.isStarred ? 1 : 0);
      flagSet.star = !!patch.isStarred;
    }
    if (patch.isImportant !== undefined) {
      sets.push("is_important = ?");
      vals.push(patch.isImportant ? 1 : 0);
    }
    if (patch.category !== undefined) {
      sets.push("category = ?");
      vals.push(str(patch.category, 30) || "primary");
    }
    let newRole: string | null | undefined;
    if (Array.isArray(patch.labels)) {
      const labels = [...new Set(patch.labels.map((l: any) => String(l).slice(0, 60)).filter(Boolean))].slice(0, 30) as string[];
      sets.push("labels_json = ?");
      vals.push(JSON.stringify(labels));
      newRole = roleForLabels(labels, row.folder_role);
    }
    const a = await accountOf(userId, row.account_id);
    if (Object.keys(flagSet).length) {
      sets.push("flags_changed_at = UTC_TIMESTAMP()");
      const push = serverFlags(a, row, flagSet).catch((e) => console.warn("⚠️ Credence Mail flags:", e?.message));
      // Read / star alone: saved here at once, the mail server is told in the
      // background (it can take seconds). With a move, its uid changes, so
      // the flags go first.
      if (Array.isArray(patch.labels)) await push;
    }
    if (newRole && newRole !== row.folder_role && row.uid) {
      const moved = await serverMove(a, row, newRole).catch((e) => {
        console.warn("⚠️ Credence Mail move:", e?.message);
        return undefined;
      });
      if (moved !== undefined) {
        sets.push("folder_role = ?", "uid = ?");
        vals.push(newRole, moved);
      }
    }
    if (sets.length) await queryDB(`UPDATE mail_messages SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`, [...vals, Number(row.id), userId]);
  }

  app.patch(
    "/api/mail/messages/:id",
    ...gate,
    handler(async (req, res) => {
      const row = await messageOf(uid(req), req.params.id, false);
      await applyPatch(uid(req), row, req.body || {});
      res.json(toApi(await messageOf(uid(req), row.id, false), false));
    })
  );

  // Delete: to Trash first; from Trash (or a draft / scheduled mail) for good.
  // In Trash already (or a draft / scheduled mail that only lives here): gone for good.
  const deletesForGood = (row: any) => {
    const labels = parseJson<string[]>(row.labels_json, []);
    return labels.includes("Trash") || (!row.uid && (labels.includes("Drafts") || labels.includes("Scheduled") || labels.includes("Outbox")));
  };
  const toTrashLabels = (row: any) => [...parseJson<string[]>(row.labels_json, []).filter((l) => l !== "Inbox" && l !== "Spam" && l !== "Archive" && !/^Folder:\d+$/.test(l)), "Trash"];
  async function deleteOne(userId: number, row: any) {
    if (row.send_state === "sending") throw bad("This mail is being sent right now — try again in a moment.", 409);
    const labels = parseJson<string[]>(row.labels_json, []);
    if (deletesForGood(row)) {
      if (row.uid) {
        const a = await accountOf(userId, row.account_id);
        await serverDelete(a, row).catch((e) => console.warn("⚠️ Credence Mail delete:", e?.message));
      }
      await queryDB("DELETE FROM mail_files WHERE message_id = ?", [Number(row.id)]);
      await queryDB("DELETE FROM mail_messages WHERE id = ? AND user_id = ?", [Number(row.id), userId]);
      return;
    }
    await applyPatch(userId, row, { labels: toTrashLabels(row) });
  }

  app.delete(
    "/api/mail/messages/:id",
    ...gate,
    handler(async (req, res) => {
      await deleteOne(uid(req), await messageOf(uid(req), req.params.id, false));
      res.json({ success: true });
    })
  );

  // Many at once. One mail-server login per mailbox folder for the whole
  // selection — logging in once per mail made "select 30, Delete" take
  // minutes on a real server, run into the proxy's timeout and trip the
  // server's login limit, so the mails never went.
  async function onServerFolder(userId: number, accountId: number, role: string, fn: (c: ImapFlow, folders: Record<string, string>) => Promise<void>) {
    const a = await accountOf(userId, accountId);
    await withAccountLock(Number(a.id), () =>
      withImap(a, async (c) => {
        const folders = await allFoldersOf(a, c);
        const path = folders[role];
        if (!path) return;
        const lock = await c.getMailboxLock(path);
        try {
          await fn(c, folders);
        } finally {
          lock.release();
        }
      })
    );
  }
  const byServerFolder = <T extends { r: any }>(list: T[], extraKey: (x: T) => string = () => "") => {
    const groups = new Map<string, T[]>();
    for (const x of list) {
      if (!x.r.uid || !x.r.folder_role) continue;
      const k = `${x.r.account_id}|${x.r.folder_role}|${extraKey(x)}`;
      groups.set(k, [...(groups.get(k) || []), x]);
    }
    return [...groups.values()];
  };
  const uidList = (list: { r: any }[]) => list.map((x) => Number(x.r.uid)).join(",");

  async function moveMany(userId: number, rows: any[], labelsFor: (r: any) => string[]) {
    const plan = rows.map((r) => {
      const labels = labelsFor(r);
      return { r, labels, role: roleForLabels(labels, r.folder_role) };
    });
    const moved = new Map<number, number | null>();
    for (const g of byServerFolder(plan.filter((x) => x.role && x.role !== x.r.folder_role), (x) => String(x.role))) {
      const toRole = String(g[0].role);
      await onServerFolder(userId, Number(g[0].r.account_id), g[0].r.folder_role, async (c, folders) => {
        if (!folders[toRole]) return;
        const res: any = await c.messageMove(uidList(g), folders[toRole], { uid: true });
        const map: Map<number, number> | undefined = res?.uidMap;
        for (const x of g) moved.set(Number(x.r.id), map?.get(Number(x.r.uid)) ?? null);
      }).catch((e) => console.warn("⚠️ Credence Mail move:", e?.message));
    }
    for (const x of plan) {
      const id = Number(x.r.id);
      if (moved.has(id)) await queryDB("UPDATE mail_messages SET labels_json = ?, folder_role = ?, uid = ? WHERE id = ? AND user_id = ?", [JSON.stringify(x.labels), x.role, moved.get(id), id, userId]);
      else await queryDB("UPDATE mail_messages SET labels_json = ? WHERE id = ? AND user_id = ?", [JSON.stringify(x.labels), id, userId]);
    }
  }

  async function deleteMany(userId: number, rows: any[]) {
    // A mail the Outbox is sending right now stays (it lands in Sent in a moment).
    rows = rows.filter((r) => r.send_state !== "sending");
    const gone = rows.filter(deletesForGood);
    for (const g of byServerFolder(gone.map((r) => ({ r })))) {
      await onServerFolder(userId, Number(g[0].r.account_id), g[0].r.folder_role, async (c) => {
        await c.messageDelete(uidList(g), { uid: true });
      }).catch((e) => console.warn("⚠️ Credence Mail delete:", e?.message));
    }
    if (gone.length) {
      const ids = gone.map((r) => Number(r.id));
      const marks = ids.map(() => "?").join(",");
      await queryDB(`DELETE FROM mail_files WHERE message_id IN (${marks})`, ids);
      await queryDB(`DELETE FROM mail_messages WHERE user_id = ? AND id IN (${marks})`, [userId, ...ids]);
    }
    await moveMany(userId, rows.filter((r) => !deletesForGood(r)), toTrashLabels);
  }

  async function flagMany(userId: number, rows: any[], patch: any) {
    const sets: string[] = [];
    const vals: any[] = [];
    const flags: [string, boolean][] = [];
    if (patch.isRead !== undefined) {
      sets.push("is_read = ?");
      vals.push(patch.isRead ? 1 : 0);
      flags.push(["\\Seen", !!patch.isRead]);
    }
    if (patch.isStarred !== undefined) {
      sets.push("is_starred = ?");
      vals.push(patch.isStarred ? 1 : 0);
      flags.push(["\\Flagged", !!patch.isStarred]);
    }
    if (patch.isImportant !== undefined) {
      sets.push("is_important = ?");
      vals.push(patch.isImportant ? 1 : 0);
    }
    if (patch.category !== undefined) {
      sets.push("category = ?");
      vals.push(str(patch.category, 30) || "primary");
    }
    if (flags.length) sets.push("flags_changed_at = UTC_TIMESTAMP()");
    // Saved here first, so the list and the counts are right at once ...
    if (sets.length) {
      const ids = rows.map((r) => Number(r.id));
      await queryDB(`UPDATE mail_messages SET ${sets.join(", ")} WHERE user_id = ? AND id IN (${ids.map(() => "?").join(",")})`, [...vals, userId, ...ids]);
    }
    // ... then the mail server, in the background (a login there can take
    // seconds). Meanwhile a sync leaves these mails alone (flags_changed_at).
    if (flags.length) {
      void (async () => {
        for (const g of byServerFolder(rows.map((r) => ({ r })))) {
          await onServerFolder(userId, Number(g[0].r.account_id), g[0].r.folder_role, async (c) => {
            for (const [flag, on] of flags) await (on ? c.messageFlagsAdd(uidList(g), [flag], { uid: true }) : c.messageFlagsRemove(uidList(g), [flag], { uid: true }));
          }).catch((e) => console.warn("⚠️ Credence Mail flags:", e?.message));
        }
      })();
    }
  }

  // { ids, action: "delete" }  — to Trash, or for good from Trash
  // { ids, action: "move", to: "Inbox" | "Spam" | "Archive" }
  // { ids, patch: { isRead, isStarred, isImportant, category } }
  app.post(
    "/api/mail/messages/batch",
    ...gate,
    handler(async (req, res) => {
      const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((n: number) => n > 0).slice(0, 500);
      if (!ids.length) return res.json({ success: true, done: 0 });
      const rows: any[] = await queryDB(`SELECT ${LIST_COLS}, folder_role, uid FROM mail_messages WHERE user_id = ? AND id IN (${ids.map(() => "?").join(",")})`, [uid(req), ...ids]);
      const action = req.body?.action;
      if (action === "delete") await deleteMany(uid(req), rows);
      else if (action === "move") {
        const to = String(req.body?.to || "");
        const fid = /^Folder:(\d+)$/.exec(to)?.[1];
        if (!["Inbox", "Spam", "Archive"].includes(to) && !fid) throw bad("Move to Inbox, Spam, Archive or one of your folders.");
        let list = rows;
        if (fid) {
          // One of the person's own folders: only mail of that same mailbox goes in.
          if (!(await hasFolders(uid(req)))) throw bad("Credence Mail isn't turned on for your account.", 403);
          const f: any = ((await queryDB("SELECT * FROM mail_folders WHERE id = ? AND user_id = ?", [Number(fid), uid(req)])) || [])[0];
          if (!f) throw bad("That folder no longer exists.", 404);
          if (!Number(f.selectable)) throw bad("That folder only holds other folders.");
          list = rows.filter((r) => Number(r.account_id) === Number(f.account_id));
          if (!list.length) throw bad("That folder belongs to another mailbox.");
        }
        await moveMany(uid(req), list, (r) => [...parseJson<string[]>(r.labels_json, []).filter((l) => !["Inbox", "Spam", "Trash", "Archive"].includes(l) && !/^Folder:\d+$/.test(l)), to]);
        return res.json({ success: true, done: list.length, skipped: rows.length - list.length });
      } else {
        const patch = req.body?.patch || {};
        if (Array.isArray(patch.labels)) for (const r of rows) await applyPatch(uid(req), r, patch);
        else await flagMany(uid(req), rows, patch);
      }
      res.json({ success: true, done: rows.length });
    })
  );

  // ---- Writing ------------------------------------------------------------
  type InFile = { name: string; type: string; data: Buffer };
  function filesFrom(list: any): InFile[] {
    if (!Array.isArray(list)) return [];
    let total = 0;
    const out: InFile[] = [];
    for (const f of list.slice(0, 20)) {
      const dataUrl = String(f?.dataUrl || "");
      const b64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
      if (!b64) continue;
      const data = Buffer.from(b64, "base64");
      total += data.length;
      if (total > 15 * 1024 * 1024) throw bad("Attachments can be at most 15 MB in total.");
      out.push({ name: str(f.name, 255) || "attachment", type: str(f.type, 150) || "application/octet-stream", data });
    }
    return out;
  }
  async function saveFiles(messageId: number, files: InFile[], keep: any[] = []) {
    await queryDB("DELETE FROM mail_files WHERE message_id = ?", [messageId]);
    const meta: any[] = [];
    let idx = 0;
    for (const k of keep) {
      await queryDB("INSERT INTO mail_files (message_id, idx, name, mime, size, data) VALUES (?, ?, ?, ?, ?, ?)", [messageId, idx, k.name, k.mime, k.data.length, k.data]);
      meta.push({ idx, name: k.name, type: k.mime, size: k.data.length });
      idx++;
    }
    for (const f of files) {
      await queryDB("INSERT INTO mail_files (message_id, idx, name, mime, size, data) VALUES (?, ?, ?, ?, ?, ?)", [messageId, idx, f.name, f.type, f.data.length, f.data]);
      meta.push({ idx, name: f.name, type: f.type, size: f.data.length });
      idx++;
    }
    await queryDB("UPDATE mail_messages SET attachments_json = ?, has_attachments = ? WHERE id = ?", [JSON.stringify(meta), meta.length ? 1 : 0, messageId]);
  }
  async function storedFiles(messageId: number) {
    return ((await queryDB("SELECT f.name, f.mime, COALESCE(f.data, b.data) AS data FROM mail_files f LEFT JOIN mail_blobs b ON b.id = f.blob_id WHERE f.message_id = ? ORDER BY f.idx", [messageId])) || []).map((f: any) => ({
      name: f.name,
      mime: f.mime,
      data: Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data || "")
    }));
  }

  // Builds the message once: the same bytes go to SMTP and into Sent.
  const newMessageId = (a: any) => `<${crypto.randomUUID()}@${String(a.email).split("@")[1] || "credence.mail"}>`;
  async function compose(a: any, m: { messageId?: string | null; to: string[]; cc: string[]; bcc: string[]; subject: string; html: string; inReplyTo?: string | null; references?: string | null; files: { name: string; mime: string; data: Buffer }[] }) {
    const messageId = m.messageId || newMessageId(a);
    const raw = await new MailComposer({
      from: { name: a.display_name || a.email, address: a.email },
      to: m.to.join(", ") || undefined,
      cc: m.cc.join(", ") || undefined,
      bcc: m.bcc.join(", ") || undefined,
      subject: m.subject,
      html: m.html,
      messageId,
      inReplyTo: m.inReplyTo || undefined,
      references: m.references || m.inReplyTo || undefined,
      attachments: m.files.map((f) => ({ filename: f.name, content: f.data, contentType: f.mime }))
    })
      .compile()
      .build();
    return { raw, messageId };
  }
  // Sends a saved row (send now / scheduled / draft) and files it as Sent.
  async function deliver(a: any, row: any) {
    const to = parseJson<string[]>(row.to_json, []);
    const cc = parseJson<string[]>(row.cc_json, []);
    const bcc = parseJson<string[]>(row.bcc_json, []);
    const files = await storedFiles(Number(row.id));
    const { raw, messageId } = await compose(a, { messageId: row.message_id, to, cc, bcc, subject: row.subject || "", html: row.body || "", inReplyTo: row.in_reply_to, references: row.refs, files });
    const routed = await sendRouted(a, [...to, ...cc, ...bcc], raw, {
      messageId,
      inReplyTo: row.in_reply_to || null,
      refs: row.refs || row.in_reply_to || null,
      to,
      cc,
      subject: row.subject || "",
      html: row.body || "",
      files
    }, {
      viaServer: !!Number(row.via_server),
      externalDone: !!row.external_sent_at,
      onExternalSent: async () => {
        await queryDB("UPDATE mail_messages SET external_sent_at = UTC_TIMESTAMP() WHERE id = ?", [Number(row.id)]);
      }
    });
    // A copy in the server's Sent folder (other mail apps see it too) — only
    // when it went out through the server; mail that stayed inside
    // CredenceHR is kept here only.
    let sentUid: number | null = null;
    if (routed.external.length) {
      try {
        sentUid = await withImap(a, async (c) => {
          const folders = await foldersOf(a, c);
          if (!folders.sent) return null;
          const r: any = await c.append(folders.sent, raw, ["\\Seen"]);
          return r?.uid ? Number(r.uid) : null;
        });
      } catch (e: any) {
        console.warn("⚠️ Credence Mail: couldn't save to Sent on the server:", e?.message);
      }
    }
    await queryDB(
      `UPDATE mail_messages SET labels_json = ?, folder_role = 'sent', uid = ?, message_id = ?, mail_date = UTC_TIMESTAMP(), scheduled_at = NULL, send_error = NULL, is_read = 1, via_internal = ?,
         send_state = NULL, next_attempt_at = NULL, send_claimed_at = NULL WHERE id = ?`,
      [JSON.stringify(["Sent"]), sentUid, messageId, routed.external.length ? 0 : 1, Number(row.id)]
    );
    // Our copy of the attachments is kept even when the server has a Sent copy (12 Dec 2026): opening
    // one from the server failed ("no longer on the mail server") when the Sent copy was moved, purged
    // or renumbered, and Mail Administration then could not open it either.
    if (routed.blobs.length) {
      // Kept here: point at the one shared copy instead of a second one.
      const ids = routed.blobs;
      for (let i = 0; i < ids.length; i++) await queryDB("UPDATE mail_files SET data = NULL, blob_id = ? WHERE message_id = ? AND idx = ?", [ids[i], Number(row.id), i]);
    }
    return { internal: routed.internal.length, external: routed.external.length };
  }

  // Saves the composer's content as a local row (draft / scheduled / outgoing).
  async function upsertLocal(userId: number, b: any, labels: string[], existingId?: number) {
    const a = await accountOf(userId, b.accountId);
    const to = splitAddresses(b.to);
    const cc = splitAddresses(b.cc);
    const bcc = splitAddresses(b.bcc);
    const subject = str(b.subject, 2000) || "(no subject)";
    const html = typeof b.body === "string" ? b.body.slice(0, 5_000_000) : "";
    const text = html.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    const scheduledAt = labels.includes("Scheduled") && b.scheduledAt ? toDb(b.scheduledAt) : null;
    const inReplyTo = str(b.inReplyTo, 500) || null;
    // The Message-ID is fixed when the mail is first saved, so the thread
    // (rooted at the first mail's Message-ID) is the same one the
    // recipients' replies will point back to.
    let messageId: string | null = null;
    if (existingId) messageId = (((await queryDB("SELECT message_id FROM mail_messages WHERE id = ? AND user_id = ?", [existingId, userId])) || [])[0] || {}).message_id || null;
    if (!messageId) messageId = newMessageId(a);
    // A reply carries the whole chain of the mail it answers.
    let refs: string | null = null;
    if (inReplyTo) {
      const orig: any = ((await queryDB("SELECT refs FROM mail_messages WHERE user_id = ? AND message_id = ? LIMIT 1", [userId, inReplyTo])) || [])[0];
      refs = [...refList(orig?.refs), inReplyTo].filter((x, i, all) => all.indexOf(x) === i).join(" ").slice(0, 4000);
    }
    const thread = threadOf(messageId, inReplyTo, refs);
    const viaServer = b.viaServer ? 1 : 0;
    let id = existingId;
    if (id) {
      await queryDB(
        `UPDATE mail_messages SET account_id = ?, to_json = ?, cc_json = ?, bcc_json = ?, subject = ?, body = ?, snippet = ?, labels_json = ?, scheduled_at = ?, in_reply_to = ?, refs = ?, message_id = ?, thread_id = ?, mail_date = UTC_TIMESTAMP(), from_email = ?, from_name = ?, via_server = ? WHERE id = ? AND user_id = ?`,
        [Number(a.id), JSON.stringify(to), JSON.stringify(cc), JSON.stringify(bcc), subject, html, text.slice(0, 200), JSON.stringify(labels), scheduledAt, inReplyTo, refs, messageId, thread, a.email, a.display_name || a.email, viaServer, id, userId]
      );
    } else {
      const r: any = await queryDB(
        `INSERT INTO mail_messages (user_id, account_id, folder_role, uid, message_id, thread_id, in_reply_to, refs, from_name, from_email, to_json, cc_json, bcc_json, subject, body, snippet, mail_date, is_read, labels_json, category, attachments_json, scheduled_at, via_server)
         VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), 1, ?, 'primary', '[]', ?, ?)`,
        [userId, Number(a.id), messageId, thread, inReplyTo, refs, a.display_name || a.email, a.email, JSON.stringify(to), JSON.stringify(cc), JSON.stringify(bcc), subject, html, text.slice(0, 200), JSON.stringify(labels), scheduledAt, viaServer]
      );
      id = Number(r.insertId);
    }
    return { a, id: id!, to, cc, bcc };
  }
  // Keeps attachments of the draft being sent ("keepAttachments": idx list)
  // plus the new ones.
  async function attachFor(id: number, b: any, previousId?: number) {
    const keepIdx: number[] = Array.isArray(b.keepAttachments) ? b.keepAttachments.map(Number) : [];
    const keep = previousId ? (await storedFiles(previousId)).filter((_: any, i: number) => keepIdx.includes(i)) : [];
    const files = filesFrom(b.attachments);
    if (keep.length || files.length || previousId) await saveFiles(id, files, keep);
  }

  // For the rest of the app (see ownMailboxOf / sendFromOwnMailbox above).
  // Only for people Credence Mail is turned on for, from their own mailbox.
  ownMailboxOf = async (user: any) => {
    if (!isMySQL() || !(await hasMail(user))) return null;
    const a = (await accountsOf(Number(user.id)))[0];
    return a ? { email: a.email, name: a.display_name || a.email, internalOnly: isInternalBox(a) } : null;
  };
  sendFromOwnMailbox = async (user, m) => {
    if (!isMySQL()) throw bad("Credence Mail needs the MySQL database.", 503);
    if (!(await hasMail(user))) throw bad("Credence Mail isn't turned on for your account — ask the Superadmin (Module Access → Mail).", 403);
    const userId = Number(user.id);
    const box = (await accountsOf(userId))[0];
    if (!box) throw bad("Connect your mailbox first: Self Service → Mail → add your email account. Then send again.", 409);
    const groupCheck = await expandGroups(box, m.to);
    const denied = groupCheck.groups.filter((x) => x.denied);
    if (denied.length) throw bad(`You can't write to ${denied.map((x) => `${x.name} (${x.email})`).join(", ")} — ask Mail Administration to let you.`, 403);
    const b = { accountId: box.id, to: m.to, cc: [], bcc: [], subject: m.subject, body: m.html, attachments: m.files };
    const { a, id } = await upsertLocal(userId, b, ["Outbox"]);
    await attachFor(id, b);
    try {
      const d = await deliver(a, await messageOf(userId, id));
      io.to(`user:${userId}`).emit("mail:changed", { accountId: Number(a.id) });
      return { from: a.email, ...d };
    } catch (e: any) {
      const msg = `Not sent: ${e?.response || e?.message || e}`;
      await queryDB("UPDATE mail_messages SET labels_json = ?, send_error = ? WHERE id = ?", [JSON.stringify(["Drafts"]), msg.slice(0, 500), id]);
      throw bad(`${msg}. It was kept in your Mail Drafts.`, 502);
    }
  };

  // Send now, or later (scheduledAt) — { accountId, to, cc, bcc, subject,
  // body, attachments: [{ name, type, dataUrl }], inReplyTo,
  // draftId, keepAttachments }
  app.post(
    "/api/mail/send",
    ...gate,
    handler(async (req, res) => {
      const b = req.body || {};
      const draftId = b.draftId ? Number(b.draftId) : undefined;
      if (draftId) await messageOf(uid(req), draftId, false);
      // A group the sender may not write to: say so before anything is saved.
      const groupCheck = await expandGroups(await accountOf(uid(req), b.accountId), [...splitAddresses(b.to), ...splitAddresses(b.cc), ...splitAddresses(b.bcc)]);
      const deniedGroups = groupCheck.groups.filter((x) => x.denied);
      if (deniedGroups.length) throw bad(`You can't write to ${deniedGroups.map((x) => `${x.name} (${x.email})`).join(", ")} — ask Mail Administration to let you.`, 403);
      const later = b.scheduledAt && new Date(b.scheduledAt).getTime() > Date.now() + 30_000;
      if (b.scheduledAt && Number.isNaN(new Date(b.scheduledAt).getTime())) throw bad("Pick a valid time to send.");
      const { a, id, to, cc, bcc } = await upsertLocal(uid(req), b, later ? ["Scheduled"] : ["Outbox"], draftId);
      if (!to.length && !cc.length && !bcc.length) {
        if (!draftId) await queryDB("DELETE FROM mail_messages WHERE id = ?", [id]);
        throw bad("Add at least one recipient.");
      }
      await attachFor(id, b, draftId);
      if (later) {
        res.status(201).json(toApi(await messageOf(uid(req), id), false));
        return;
      }
      // Undo send (Credence Mail's Send button, 9 Dec 2026): the mail waits in the Outbox for
      // undoSeconds, the answer comes at once and the sender carries on; Undo is cancel-send. The mail
      // then goes in the background, and the sender's screen is told how it went (mail:sent /
      // mail:send-retry / mail:send-failed). The queue worker also takes it if this server restarts.
      const undoSeconds = Math.max(0, Math.min(30, Math.floor(Number(b.undoSeconds) || 0)));
      await enqueueSend(id, undoSeconds);
      io.to(`user:${uid(req)}`).emit("mail:changed", { accountId: Number(a.id) });
      if (undoSeconds) {
        setTimeout(() => void sendQueued(id).catch((e) => console.warn("⚠️ Credence Mail undo-send:", e?.message)), undoSeconds * 1000 + 300);
        res.status(202).json({ ...toApi(await messageOf(uid(req), id), false), queued: true, undoSeconds });
        return;
      }
      // Into the Outbox (the send queue), then tried at once.
      await answerSend(req, res, id);
    })
  );
  // How a Send / Send now went: sent (201), still in the Outbox — the mail server is slow or will be tried
  // again (202, queued), or refused for good (502, back in Drafts — as before the queue).
  async function answerSend(req: any, res: any, id: number) {
    const r = await sendAndAnswer(id);
    if (r.status === "failed") throw bad(`${r.error}. It was kept in Drafts.`, 502);
    const row = toApi(await messageOf(uid(req), id), false);
    if (r.status === "sent") return void res.status(201).json({ ...row, delivery: r.delivery });
    res.status(202).json({ ...row, queued: true });
  }

  // Outbox: try a waiting mail now instead of at its next retry time.
  app.post(
    "/api/mail/messages/:id/send-now",
    ...gate,
    handler(async (req, res) => {
      const row = await messageOf(uid(req), req.params.id, false);
      const r: any = await queryDB("UPDATE mail_messages SET next_attempt_at = UTC_TIMESTAMP() WHERE id = ? AND user_id = ? AND send_state = 'queued'", [Number(row.id), uid(req)]);
      if (!Number(r?.affectedRows)) throw bad(row.send_state === "sending" ? "This mail is being sent right now." : "This mail isn't waiting to be sent.", 409);
      await answerSend(req, res, Number(row.id));
    })
  );
  // Outbox: stop a waiting mail and put it back in Drafts to change it. Not once the mail server has
  // taken it (only the copies inside CredenceHR were still waiting) or while it is being sent.
  app.post(
    "/api/mail/messages/:id/cancel-send",
    ...gate,
    handler(async (req, res) => {
      const row = await messageOf(uid(req), req.params.id, false);
      if (row.external_sent_at) throw bad("The mail server already took this mail, so it can't be stopped now.", 409);
      const r: any = await queryDB(
        "UPDATE mail_messages SET labels_json = ?, send_state = NULL, next_attempt_at = NULL, send_claimed_at = NULL, scheduled_at = NULL WHERE id = ? AND user_id = ? AND send_state = 'queued' AND external_sent_at IS NULL",
        [JSON.stringify(["Drafts"]), Number(row.id), uid(req)]
      );
      if (!Number(r?.affectedRows)) throw bad(row.send_state === "sending" ? "This mail is being sent right now — try again in a moment." : "This mail isn't waiting to be sent.", 409);
      io.to(`user:${uid(req)}`).emit("mail:changed", { accountId: Number(row.account_id) });
      res.json(toApi(await messageOf(uid(req), Number(row.id)), false));
    })
  );

  // Save a draft (new or the same one again).
  app.post(
    "/api/mail/drafts",
    ...gate,
    handler(async (req, res) => {
      const b = req.body || {};
      const existing = b.id ? Number(b.id) : undefined;
      if (existing) {
        const row = await messageOf(uid(req), existing, false);
        if (!parseJson<string[]>(row.labels_json, []).includes("Drafts")) throw bad("Only drafts can be changed.");
      }
      const { id } = await upsertLocal(uid(req), b, ["Drafts"], existing);
      if (Array.isArray(b.attachments) || Array.isArray(b.keepAttachments)) await attachFor(id, b, existing);
      res.json(toApi(await messageOf(uid(req), id), false));
    })
  );

  // A scheduled mail back to Drafts (cancel sending).
  app.post(
    "/api/mail/messages/:id/unschedule",
    ...gate,
    handler(async (req, res) => {
      const row = await messageOf(uid(req), req.params.id, false);
      const r: any = await queryDB("UPDATE mail_messages SET labels_json = ?, scheduled_at = NULL WHERE id = ? AND user_id = ? AND labels_json LIKE '%\"Scheduled\"%'", [
        JSON.stringify(["Drafts"]),
        Number(row.id),
        uid(req)
      ]);
      if (!Number(r?.affectedRows)) throw bad("This mail has already been sent.", 409);
      res.json(toApi(await messageOf(uid(req), row.id), false));
    })
  );

  // ---- Settings, templates, rules, contacts, tasks, events ---------------
  app.get(
    "/api/mail/settings",
    ...gate,
    handler(async (req, res) => res.json(await settingsOf(uid(req))))
  );
  app.put(
    "/api/mail/settings",
    ...gate,
    handler(async (req, res) => {
      const cur = await settingsOf(uid(req));
      const b = req.body || {};
      const next = {
        signatures: Array.isArray(b.signatures)
          ? b.signatures.slice(0, 20).map((s: any) => ({
              id: str(s.id, 60) || crypto.randomUUID(),
              name: str(s.name, 120) || "Signature",
              content: String(s.content || "").slice(0, 200_000),
              isDefault: !!s.isDefault,
              // The signature maker's fields, so it can be edited again.
              fields: s.fields && typeof s.fields === "object"
                ? { fullName: str(s.fields.fullName, 120), title: str(s.fields.title, 120), department: str(s.fields.department, 120), mobile: str(s.fields.mobile, 60), pabx: str(s.fields.pabx, 30) }
                : undefined,
              logoUrl: /^(https?:\/\/[^\s"'<>]+)?\/api\/mail\/public\/signature\/\d+\/[0-9a-f]{32}$/.test(String(s.logoUrl || "")) ? String(s.logoUrl) : undefined
            }))
          : cur.signatures,
        vacationResponder:
          b.vacationResponder && typeof b.vacationResponder === "object"
            ? { enabled: !!b.vacationResponder.enabled, subject: str(b.vacationResponder.subject, 500), message: String(b.vacationResponder.message || "").slice(0, 10_000), startDate: str(b.vacationResponder.startDate, 40) || undefined, endDate: str(b.vacationResponder.endDate, 40) || undefined }
            : cur.vacationResponder,
        blockedSenders: Array.isArray(b.blockedSenders) ? [...new Set(b.blockedSenders.map((x: any) => str(x, 255).toLowerCase()).filter(Boolean))].slice(0, 500) : cur.blockedSenders,
        pictureSenders: Array.isArray(b.pictureSenders) ? [...new Set(b.pictureSenders.map((x: any) => str(x, 255).toLowerCase()).filter(Boolean))].slice(0, 500) : cur.pictureSenders,
        layout:
          b.layout && typeof b.layout === "object" && !Array.isArray(b.layout)
            ? { density: b.layout.density === "compact" ? "compact" : "comfortable", previewPane: str(b.layout.previewPane, 20) || "right", theme: str(b.layout.theme, 20) || "light" }
            : cur.layout,
        language: str(b.language, 50) || cur.language,
        timezone: str(b.timezone, 80) || cur.timezone
      };
      await queryDB(
        `INSERT INTO mail_settings (user_id, signatures_json, vacation_json, blocked_json, picture_senders_json, layout_json, language, timezone) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE signatures_json = VALUES(signatures_json), vacation_json = VALUES(vacation_json), blocked_json = VALUES(blocked_json),
           picture_senders_json = VALUES(picture_senders_json), layout_json = VALUES(layout_json), language = VALUES(language), timezone = VALUES(timezone)`,
        [uid(req), JSON.stringify(next.signatures), JSON.stringify(next.vacationResponder), JSON.stringify(next.blockedSenders), JSON.stringify(next.pictureSenders), JSON.stringify(next.layout), next.language, next.timezone]
      );
      // The person's own "Send through the mail server" default (a plain true / false).
      let sendViaServer = cur.sendViaServer;
      if (typeof b.sendViaServer === "boolean") {
        sendViaServer = b.sendViaServer;
        await queryDB(
          "INSERT INTO mail_settings (user_id, send_via_server) VALUES (?, ?) ON DUPLICATE KEY UPDATE send_via_server = VALUES(send_via_server)",
          [uid(req), sendViaServer ? 1 : 0]
        );
      }
      res.json({ ...next, sendViaServer });
    })
  );

  // Signature pictures (logo): kept in the database; the picture's address
  // carries a random token so recipients' mail apps can show it.
  app.post(
    "/api/mail/signature-images",
    ...gate,
    handler(async (req, res) => {
      const m = /^data:(image\/(png|jpe?g|gif|webp));base64,(.+)$/i.exec(String(req.body?.dataUrl || ""));
      if (!m) throw bad("Pick a PNG, JPG, GIF or WebP picture.");
      const data = Buffer.from(m[3], "base64");
      if (data.length > 1024 * 1024) throw bad("The picture can be at most 1 MB.");
      const token = crypto.randomBytes(16).toString("hex");
      const r: any = await queryDB("INSERT INTO mail_signature_images (user_id, token, mime, data) VALUES (?, ?, ?, ?)", [uid(req), token, m[1].toLowerCase(), data]);
      res.status(201).json({ id: Number(r.insertId), url: `/api/mail/public/signature/${Number(r.insertId)}/${token}` });
    })
  );
  app.delete(
    "/api/mail/signature-images/:id",
    ...gate,
    handler(async (req, res) => {
      await queryDB("DELETE FROM mail_signature_images WHERE id = ? AND user_id = ?", [Number(req.params.id), uid(req)]);
      res.json({ success: true });
    })
  );
  app.get("/api/mail/public/signature/:id/:token", async (req: any, res: any) => {
    try {
      if (!isMySQL()) return res.status(404).end();
      const rows: any[] = await queryDB("SELECT mime, data, token FROM mail_signature_images WHERE id = ?", [Number(req.params.id)]);
      const r = rows[0];
      const given = String(req.params.token || "");
      if (!r || given.length !== 32 || !crypto.timingSafeEqual(Buffer.from(r.token), Buffer.from(given))) return res.status(404).end();
      res.setHeader("Content-Type", r.mime);
      res.setHeader("Cache-Control", "public, max-age=604800");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.send(Buffer.isBuffer(r.data) ? r.data : Buffer.from(r.data));
    } catch {
      res.status(404).end();
    }
  });

  // Simple per-user lists (templates, contacts, tasks, events, rules).
  const crud = (path: string, table: string, toRow: (b: any) => Record<string, any>, toOut: (r: any) => any, order = "id DESC") => {
    app.get(
      `/api/mail/${path}`,
      ...gate,
      handler(async (req, res) => res.json(((await queryDB(`SELECT * FROM ${table} WHERE user_id = ? ORDER BY ${order} LIMIT 1000`, [uid(req)])) || []).map(toOut)))
    );
    app.post(
      `/api/mail/${path}`,
      ...gate,
      handler(async (req, res) => {
        const row = toRow(req.body || {});
        const cols = Object.keys(row);
        const r: any = await queryDB(`INSERT INTO ${table} (user_id, ${cols.join(", ")}) VALUES (?, ${cols.map(() => "?").join(", ")})`, [uid(req), ...cols.map((c) => row[c])]);
        const saved: any[] = await queryDB(`SELECT * FROM ${table} WHERE id = ?`, [Number(r.insertId)]);
        res.status(201).json(toOut(saved[0]));
      })
    );
    const update = handler(async (req, res) => {
      const old: any[] = await queryDB(`SELECT * FROM ${table} WHERE id = ? AND user_id = ?`, [Number(req.params.id), uid(req)]);
      if (!old[0]) throw bad("Not found.", 404);
      const merged = { ...toOut(old[0]), ...(req.body || {}) };
      const row = toRow(merged);
      const cols = Object.keys(row);
      await queryDB(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ? AND user_id = ?`, [...cols.map((c) => row[c]), Number(req.params.id), uid(req)]);
      const saved: any[] = await queryDB(`SELECT * FROM ${table} WHERE id = ?`, [Number(req.params.id)]);
      res.json(toOut(saved[0]));
    });
    app.patch(`/api/mail/${path}/:id`, ...gate, update);
    app.put(`/api/mail/${path}/:id`, ...gate, update);
    app.delete(
      `/api/mail/${path}/:id`,
      ...gate,
      handler(async (req, res) => {
        await queryDB(`DELETE FROM ${table} WHERE id = ? AND user_id = ?`, [Number(req.params.id), uid(req)]);
        res.json({ success: true });
      })
    );
  };
  crud(
    "templates",
    "mail_templates",
    (b) => {
      if (!str(b.title)) throw bad("Give the template a name.");
      return { title: str(b.title), subject: str(b.subject, 500), body: String(b.body || "").slice(0, 2_000_000) };
    },
    (r) => ({ id: String(r.id), title: r.title, subject: r.subject || "", body: r.body || "" })
  );
  crud(
    "filters",
    "mail_filters",
    (b) => {
      if (!str(b.name)) throw bad("Give the rule a name.");
      const c = b.conditions || {};
      const ac = b.actions || {};
      return {
        name: str(b.name),
        conditions_json: JSON.stringify({ from: str(c.from), to: str(c.to), subjectContains: str(c.subjectContains), bodyContains: str(c.bodyContains), hasAttachment: !!c.hasAttachment }),
        actions_json: JSON.stringify({
          archive: !!ac.archive,
          markRead: !!ac.markRead,
          star: !!ac.star,
          applyLabels: (Array.isArray(ac.applyLabels) ? ac.applyLabels : ac.applyLabel ? [ac.applyLabel] : []).map((x: any) => str(x, 60)).filter(Boolean).slice(0, 10),
          categorize: str(ac.categorize, 30) || undefined,
          // One of the person's own folders (My folders); checked again when mail arrives.
          moveToFolder: Number(ac.moveToFolder) > 0 ? Number(ac.moveToFolder) : undefined
        }),
        is_active: b.isActive === false ? 0 : 1
      };
    },
    (r) => ({ id: String(r.id), name: r.name, conditions: parseJson(r.conditions_json, {}), actions: parseJson(r.actions_json, {}), isActive: !!Number(r.is_active) })
  );
  crud(
    "contacts",
    "mail_contacts",
    (b) => {
      if (!str(b.name) || !isEmail(str(b.email).toLowerCase())) throw bad("A contact needs a name and a valid email.");
      return { name: str(b.name), email: str(b.email).toLowerCase(), phone: str(b.phone, 80) || null, company: str(b.company) || null, notes: String(b.notes || "").slice(0, 5000) || null, avatar_color: str(b.avatarColor, 50) || null };
    },
    (r) => ({ id: String(r.id), name: r.name, email: r.email, phone: r.phone || "", company: r.company || "", notes: r.notes || "", avatarColor: r.avatar_color || "" }),
    "name ASC"
  );
  crud(
    "tasks",
    "mail_tasks",
    (b) => {
      if (!str(b.title, 500)) throw bad("A task needs a title.");
      return { title: str(b.title, 500), due_date: str(b.dueDate, 40) || null, completed: b.completed ? 1 : 0, email_id: Number(b.emailId) || null, email_subject: str(b.emailSubject, 500) || null };
    },
    (r) => ({ id: String(r.id), title: r.title, dueDate: r.due_date || undefined, completed: !!Number(r.completed), emailId: r.email_id ? String(r.email_id) : undefined, emailSubject: r.email_subject || undefined })
  );
  crud(
    "events",
    "mail_events",
    (b) => {
      if (!str(b.title, 500) || !str(b.start, 40) || !str(b.end, 40)) throw bad("An event needs a title, a start and an end.");
      return { title: str(b.title, 500), start_at: str(b.start, 40), end_at: str(b.end, 40), description: String(b.description || "").slice(0, 10_000) || null, location: str(b.location) || null, email_id: Number(b.emailId) || null };
    },
    (r) => ({ id: String(r.id), title: r.title, start: r.start_at, end: r.end_at, description: r.description || "", location: r.location || "", emailId: r.email_id ? String(r.email_id) : undefined }),
    "start_at ASC"
  );

  // Addresses for the composer: own contacts, people written with, and
  // CredenceHR colleagues (Employee Directory emails).
  app.get(
    "/api/mail/address-book",
    ...gate,
    handler(async (req, res) => {
      const q = str(req.query.q, 100).toLowerCase();
      const like = `%${q}%`;
      const out = new Map<string, { name: string; email: string; source: string }>();
      const add = (name: any, email: any, source: string) => {
        const e = String(email || "").trim().toLowerCase();
        if (!isEmail(e) || out.has(e)) return;
        out.set(e, { name: String(name || "").trim() || e.split("@")[0], email: e, source });
      };
      const [contacts, people, colleagues]: any[] = await Promise.all([
        queryDB("SELECT name, email FROM mail_contacts WHERE user_id = ? AND (name LIKE ? OR email LIKE ?) ORDER BY name LIMIT 20", [uid(req), like, like]),
        queryDB(
          "SELECT from_name AS name, from_email AS email, MAX(mail_date) AS last FROM mail_messages WHERE user_id = ? AND (from_name LIKE ? OR from_email LIKE ?) AND from_email <> '' GROUP BY from_email, from_name ORDER BY last DESC LIMIT 20",
          [uid(req), like, like]
        ),
        queryDB("SELECT name, email FROM all_employees WHERE email IS NOT NULL AND email <> '' AND is_active = 1 AND (name LIKE ? OR email LIKE ?) ORDER BY name LIMIT 20", [like, like]).catch(() => [])
      ]);
      for (const r of contacts || []) add(r.name, r.email, "contact");
      for (const r of colleagues || []) add(r.name, r.email, "colleague");
      for (const r of people || []) add(r.name, r.email, "recent");
      res.json([...out.values()].slice(0, 30));
    })
  );

  // Everyone in the Employee Directory who has an email, for the composer's
  // To / Cc / Bcc lists (queryDB keeps all_employees to the active company).
  app.get(
    "/api/mail/directory",
    ...gate,
    handler(async (_req, res) => {
      const rows: any[] =
        (await queryDB(
          "SELECT name, employee_id, email, designation, department FROM all_employees WHERE is_active = 1 AND email IS NOT NULL AND email <> '' ORDER BY name LIMIT 10000"
        ).catch(() => [])) || [];
      const seen = new Set<string>();
      const out: { name: string; email: string; employeeId: string; designation: string; department: string }[] = [];
      for (const r of rows) {
        const e = String(r.email || "").trim().toLowerCase();
        if (!isEmail(e) || seen.has(e)) continue;
        seen.add(e);
        out.push({ name: String(r.name || "").trim() || e.split("@")[0], email: e, employeeId: String(r.employee_id || "").trim(), designation: r.designation || "", department: r.department || "" });
      }
      res.setHeader("Cache-Control", "private, max-age=300");
      res.json(out);
    })
  );

  // Avatars: which of these addresses belong to someone with a profile photo
  // (Profile page upload, user_profile_details). Matched by login email, the
  // Employee Directory email or a connected mailbox; returns { email: userId }
  // only for those with a photo. The picture itself is GET /api/profile/photo/:id,
  // which any signed-in account may already read (profileRoutes.ts).
  app.post(
    "/api/mail/photos",
    ...gate,
    handler(async (req, res) => {
      const emails = [...new Set((Array.isArray(req.body?.emails) ? req.body.emails : []).map((e: any) => String(e || "").trim().toLowerCase()).filter(isEmail))].slice(0, 200) as string[];
      if (!emails.length) return res.json({});
      const marks = emails.map(() => "?").join(",");
      const [byLogin, byDirectory, byBox]: any[] = await Promise.all([
        queryDB(`SELECT id AS user_id, LOWER(TRIM(email)) AS email FROM users WHERE LOWER(TRIM(email)) IN (${marks})`, emails).catch(() => []),
        queryDB(`SELECT user_id, LOWER(TRIM(email)) AS email FROM all_employees WHERE user_id IS NOT NULL AND LOWER(TRIM(email)) IN (${marks})`, emails).catch(() => []),
        queryDB(`SELECT user_id, LOWER(TRIM(email)) AS email FROM mail_accounts WHERE user_id > 0 AND LOWER(TRIM(email)) IN (${marks})`, emails).catch(() => [])
      ]);
      // A login email wins, then the directory, then a mailbox.
      const owner = new Map<string, number>();
      for (const r of [...(byBox || []), ...(byDirectory || []), ...(byLogin || [])]) if (Number(r.user_id) > 0) owner.set(r.email, Number(r.user_id));
      const ids = [...new Set(owner.values())];
      const withPhoto = new Set<number>();
      if (ids.length) {
        const rows: any[] =
          (await queryDB(`SELECT user_id FROM user_profile_details WHERE photo_data IS NOT NULL AND user_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => [])) || [];
        for (const r of rows) withPhoto.add(Number(r.user_id));
      }
      const out: Record<string, number> = {};
      for (const [e, id] of owner) if (withPhoto.has(id)) out[e] = id;
      res.setHeader("Cache-Control", "private, max-age=300");
      res.json(out);
    })
  );

  // Mailboxes -> Email Directory: the same people, plus whether each one's
  // mail stays inside CredenceHR. Needs users.can_view_mail_directory.
  async function hasDirectory(user: any): Promise<boolean> {
    if (user?.role === "superadmin") return true;
    const rows: any[] = (await queryDB("SELECT can_view_mail_directory FROM users WHERE id = ?", [Number(user?.id)]).catch(() => [])) || [];
    return !!Number(rows[0]?.can_view_mail_directory);
  }
  app.get(
    "/api/mail/directory/browse",
    ...gate,
    handler(async (req, res) => {
      noStore(res);
      if (!(await hasDirectory(req.user))) throw bad("The Email Directory isn't turned on for your account.", 403);
      const [rows, boxes]: any[] = await Promise.all([
        queryDB(
          "SELECT name, employee_id, email, designation, department FROM all_employees WHERE is_active = 1 AND email IS NOT NULL AND email <> '' ORDER BY name LIMIT 10000"
        ).catch(() => []),
        queryDB("/*unscoped*/ SELECT DISTINCT LOWER(TRIM(email)) AS email FROM mail_accounts").catch(() => [])
      ]);
      const domains = (await systemSettings()).domains;
      const inBox = new Set<string>((boxes || []).map((b: any) => String(b.email || "")));
      const seen = new Set<string>();
      const out: any[] = [];
      for (const r of rows || []) {
        const e = String(r.email || "").trim().toLowerCase();
        if (!isEmail(e) || seen.has(e)) continue;
        seen.add(e);
        out.push({
          name: String(r.name || "").trim() || e.split("@")[0],
          email: e,
          employeeId: String(r.employee_id || "").trim(),
          designation: r.designation || "",
          department: r.department || "",
          inCredenceMail: inBox.has(e),
          ourDomain: domains.includes(e.split("@")[1] || "")
        });
      }
      res.json(out);
    })
  );

  // Numbers for the Analytics view (last 14 days).
  app.get(
    "/api/mail/analytics",
    ...gate,
    handler(async (req, res) => {
      const u = uid(req);
      const [totals, trend, top, cats, resp]: any[] = await Promise.all([
        queryDB(
          `SELECT SUM(labels_json LIKE '%"Sent"%') AS sent, SUM(labels_json LIKE '%"Inbox"%') AS received, SUM(labels_json LIKE '%"Spam"%') AS spam FROM mail_messages WHERE user_id = ?`,
          [u]
        ),
        queryDB(
          `SELECT DATE(mail_date) AS day, SUM(labels_json LIKE '%"Sent"%') AS sent, SUM(labels_json LIKE '%"Inbox"%') AS received
           FROM mail_messages WHERE user_id = ? AND mail_date >= UTC_TIMESTAMP() - INTERVAL 14 DAY GROUP BY DATE(mail_date) ORDER BY day`,
          [u]
        ),
        queryDB(
          `SELECT from_name AS name, from_email AS email, COUNT(*) AS n FROM mail_messages WHERE user_id = ? AND labels_json LIKE '%"Inbox"%' AND from_email <> '' GROUP BY from_email, from_name ORDER BY n DESC LIMIT 5`,
          [u]
        ),
        queryDB("SELECT category AS name, COUNT(*) AS n FROM mail_messages WHERE user_id = ? AND labels_json LIKE '%\"Inbox\"%' GROUP BY category", [u]),
        queryDB(
          `SELECT AVG(TIMESTAMPDIFF(MINUTE, r.mail_date, s.mail_date)) AS m FROM mail_messages r JOIN mail_messages s ON s.thread_id = r.thread_id AND s.user_id = r.user_id
           WHERE r.user_id = ? AND r.labels_json LIKE '%"Inbox"%' AND s.labels_json LIKE '%"Sent"%' AND s.mail_date > r.mail_date AND s.mail_date < r.mail_date + INTERVAL 7 DAY`,
          [u]
        )
      ]);
      const t = totals[0] || {};
      res.json({
        sentCount: Number(t.sent || 0),
        receivedCount: Number(t.received || 0),
        spamCount: Number(t.spam || 0),
        averageResponseTimeMinutes: Math.round(Number(resp[0]?.m || 0)),
        dailyTrends: trend.map((r: any) => ({ date: String(r.day).slice(0, 10), sent: Number(r.sent || 0), received: Number(r.received || 0) })),
        contactEngagement: top.map((r: any) => ({ name: r.name || r.email, email: r.email, count: Number(r.n || 0) })),
        categoryDistribution: cats.map((r: any) => ({ name: r.name, value: Number(r.n || 0) }))
      });
    })
  );

  // =========================================================================
  // Background (one worker only — jobRunner.ts)
  // =========================================================================
  // Live watchers: one IMAP IDLE connection per mailbox of people who are
  // online right now (any worker's sockets, via fetchSockets), capped.
  const MAX_IDLE = Math.max(0, Number(process.env.MAIL_MAX_IDLE) || 200);
  const idle = new Map<number, { client: ImapFlow; userId: number; offlineSince: number | null }>();
  function stopIdle(accountId: number) {
    const w = idle.get(accountId);
    if (!w) return;
    idle.delete(accountId);
    w.client.logout().catch(() => w.client.close());
  }
  async function startIdle(a: any) {
    const id = Number(a.id);
    if (idle.has(id) || idle.size >= MAX_IDLE) return;
    let c: ImapFlow;
    try {
      c = await openImap(a);
    } catch {
      return;
    }
    idle.set(id, { client: c, userId: Number(a.user_id), offlineSince: null });
    let pending: NodeJS.Timeout | null = null;
    c.on("exists", () => {
      // New mail: fetch it on a separate connection (debounced).
      if (pending) clearTimeout(pending);
      pending = setTimeout(() => {
        pending = null;
        syncAndNotify(a, ["inbox"]).catch(() => undefined);
      }, 1500);
    });
    c.on("close", () => {
      if (idle.get(id)?.client === c) idle.delete(id);
    });
    try {
      await c.mailboxOpen("INBOX");
      // imapflow keeps the connection in IDLE by itself while nothing else runs.
    } catch {
      stopIdle(id);
      return;
    }
    // Mail that came in before the watcher started raises no "exists" — catch up once.
    syncAndNotify(a, ["inbox"]).catch(() => undefined);
  }
  async function onlineUserIds(): Promise<Set<number>> {
    try {
      const sockets = await io.fetchSockets();
      return new Set(sockets.map((s: any) => Number(s.data?.user?.id)).filter((n) => n > 0));
    } catch {
      return new Set();
    }
  }
  async function tickWatchers() {
    if (!isMySQL() || !mailKey()) return;
    const online = await onlineUserIds();
    const now = Date.now();
    for (const [id, w] of idle) {
      if (online.has(w.userId)) w.offlineSince = null;
      else if (!w.offlineSince) w.offlineSince = now;
      else if (now - w.offlineSince > 5 * 60_000) stopIdle(id);
    }
    if (!online.size) return;
    const ids = [...online];
    const accts: any[] =
      (await queryDB(
        `SELECT a.* FROM mail_accounts a JOIN users u ON u.id = a.user_id
         WHERE a.user_id IN (${ids.map(() => "?").join(",")}) AND (u.role = 'superadmin' OR u.can_use_mail = 1) AND (a.last_error IS NULL OR a.last_sync_at > UTC_TIMESTAMP() - INTERVAL 1 HOUR)`,
        ids
      ).catch(() => [])) || [];
    for (const a of accts) {
      if (idle.has(Number(a.id)) || isInternalBox(a)) continue;
      if (idle.size < MAX_IDLE) await startIdle(a);
      else {
        // Over the cap: a plain sync every few minutes instead.
        const last = a.last_sync_at ? new Date(fromDb(a.last_sync_at)!).getTime() : 0;
        if (now - last > 3 * 60_000) syncAndNotify(a, ["inbox"]).catch(() => undefined);
      }
    }
    for (const a of accts) {
      if (isInternalBox(a) || now - (folderCheckAt.get(Number(a.id)) || 0) < 5 * 60_000) continue;
      folderCheckAt.set(Number(a.id), now);
      if (await hasFolders(Number(a.user_id))) await syncFolderChanges(a).catch(() => undefined);
    }
  }

  // My folders in the background: every 5 minutes for people online, one
  // login asks the server how far each folder has got (STATUS — no mail is
  // fetched for that); only folders with new mail are then synced. A folder
  // nobody has opened yet comes in a few at a time.
  const folderCheckAt = new Map<number, number>();
  async function syncFolderChanges(a: any) {
    if (isInternalBox(a)) return;
    await refreshFolders(a).catch(() => undefined);
    const rows = (await folderRows(Number(a.id))).filter((r) => Number(r.selectable));
    if (!rows.length) return;
    const states = new Map<string, any>(
      (((await queryDB("SELECT role, uidvalidity, last_uid FROM mail_folder_state WHERE account_id = ?", [Number(a.id)])) || []) as any[]).map((x) => [String(x.role), x])
    );
    const changed: string[] = [];
    let firstTimes = 0;
    await withAccountLock(Number(a.id), () =>
      withImap(a, async (c) => {
        for (const r of rows) {
          const role = `f:${r.id}`;
          const st = states.get(role);
          if (!st) {
            if (firstTimes++ < 3) changed.push(role);
            continue;
          }
          const s: any = await c.status(String(r.path), { uidNext: true, uidValidity: true }).catch(() => null);
          if (!s) continue;
          if (Number(s.uidValidity) !== Number(st.uidvalidity) || Number(s.uidNext) - 1 > Number(st.last_uid)) changed.push(role);
        }
      })
    );
    if (changed.length) await syncAndNotify(a, changed);
  }

  // ---- The send queue (Outbox) -------------------------------------------
  // A mail sent from Credence Mail waits in the Outbox (label "Outbox", send_state 'queued') until it has
  // gone. Whoever takes it first (the Send request itself, or the queue worker) marks it 'sending', so it
  // is never sent twice at once. If the mail server can't be reached it is tried again later; if the
  // server refuses it for good, or after the last try, it goes back to Drafts with the reason.
  const SEND_RETRY_MINUTES = [1, 5, 15, 60, 180]; // the wait after failed try 1..5
  const MAX_SEND_ATTEMPTS = SEND_RETRY_MINUTES.length + 1; // the 6th failure gives up
  const SEND_LEASE_MINUTES = 10; // a 'sending' mail older than this was left by a stopped server
  const SEND_INLINE_WAIT_MS = Number(process.env.MAIL_SEND_INLINE_WAIT_MS || 25_000);
  // Not worth trying again: our own rule (a 4xx from bad()), the server said no for good (5xx), or the
  // login / certificate is wrong — trying again would only fail the same way.
  const permanentSendError = (e: any): boolean => {
    if (e?.status && Number(e.status) < 500) return true;
    // The server's own answer decides when there is one: 5xx = no for good, 4xx = try later (nodemailer
    // marks a refusal at any step EENVELOPE / EMESSAGE, a temporary one too).
    const code = Number(e?.responseCode || 0);
    if (code >= 400 && code < 600) return code >= 500;
    if (["EAUTH", "EENVELOPE"].includes(String(e?.code || ""))) return true;
    return isCertError(e);
  };
  const sendErrorText = (e: any) => String(e?.response || e?.message || e).replace(/\s+/g, " ").slice(0, 400);
  type SendOutcome =
    | { status: "sent"; delivery: { internal: number; external: number } }
    | { status: "retry"; nextAttemptAt: string | null; error: string }
    | { status: "failed"; error: string }
    | { status: "skipped" };
  // Back to Drafts with the reason; the owner is told through Alerts unless they are looking at the answer.
  async function giveUpSend(row: any, error: string, tellOwner: boolean) {
    await queryDB(
      "UPDATE mail_messages SET labels_json = ?, send_error = ?, send_state = NULL, next_attempt_at = NULL, send_claimed_at = NULL, scheduled_at = NULL WHERE id = ?",
      [JSON.stringify(["Drafts"]), error.slice(0, 500), Number(row.id)]
    ).catch(() => undefined);
    io.to(`user:${Number(row.user_id)}`).emit("mail:send-failed", { id: String(row.id), subject: row.subject, error });
    if (!tellOwner) return;
    void createAlert(queryDB, {
      userId: Number(row.user_id),
      type: "mail",
      title: row.scheduled_at ? "Scheduled mail not sent" : "Mail not sent",
      message: `${row.subject || "(no subject)"} — kept in Drafts. ${error}`.slice(0, 900),
      relatedType: "mail_message",
      relatedId: Number(row.id)
    });
  }
  // One try at one queued mail. watch.userWaiting: the Send request is still waiting for this answer.
  async function sendQueued(id: number, watch: { userWaiting: boolean } = { userWaiting: false }): Promise<SendOutcome> {
    const claim: any = await queryDB(
      `UPDATE mail_messages SET send_state = 'sending', send_claimed_at = UTC_TIMESTAMP(), send_attempts = send_attempts + 1
        WHERE id = ? AND send_state = 'queued' AND next_attempt_at <= UTC_TIMESTAMP()
          AND labels_json LIKE '%"Outbox"%' AND labels_json NOT LIKE '%"Trash"%'`,
      [id]
    );
    if (!Number(claim?.affectedRows)) return { status: "skipped" };
    const row: any = ((await queryDB("SELECT * FROM mail_messages WHERE id = ?", [id])) || [])[0];
    if (!row) return { status: "skipped" };
    const changed = () => io.to(`user:${Number(row.user_id)}`).emit("mail:changed", { accountId: Number(row.account_id) });
    try {
      const a = await accountOf(Number(row.user_id), row.account_id);
      const delivery = await deliver(a, row);
      changed();
      io.to(`user:${Number(row.user_id)}`).emit("mail:sent", { id: String(id), delivery });
      return { status: "sent", delivery };
    } catch (e: any) {
      const text = sendErrorText(e);
      const tries = Number(row.send_attempts || 1);
      if (!permanentSendError(e) && tries < MAX_SEND_ATTEMPTS) {
        const wait = SEND_RETRY_MINUTES[tries - 1];
        const error = `Try ${tries} of ${MAX_SEND_ATTEMPTS} didn't go through: ${text}`;
        await queryDB(
          "UPDATE mail_messages SET send_state = 'queued', send_claimed_at = NULL, next_attempt_at = UTC_TIMESTAMP() + INTERVAL ? MINUTE, send_error = ? WHERE id = ? AND send_state = 'sending'",
          [wait, error.slice(0, 500), id]
        );
        changed();
        const r: any = ((await queryDB("SELECT next_attempt_at FROM mail_messages WHERE id = ?", [id])) || [])[0];
        io.to(`user:${Number(row.user_id)}`).emit("mail:send-retry", { id: String(id), nextAttemptAt: fromDb(r?.next_attempt_at), error });
        return { status: "retry", nextAttemptAt: fromDb(r?.next_attempt_at), error };
      }
      const error = `Not sent: ${text}`;
      await giveUpSend(row, error, !watch.userWaiting);
      return { status: "failed", error };
    }
  }
  // Puts a saved mail in the queue, due now (or after the Undo time).
  async function enqueueSend(id: number, delaySeconds = 0) {
    await queryDB(
      `UPDATE mail_messages SET labels_json = ?, send_state = 'queued', send_attempts = 0, next_attempt_at = UTC_TIMESTAMP() + INTERVAL ? SECOND,
              send_claimed_at = NULL, external_sent_at = NULL, send_error = NULL WHERE id = ?`,
      [JSON.stringify(["Outbox"]), delaySeconds, id]
    );
  }
  // The Send / Send now request: tries at once and answers with how it went, but never waits longer than
  // SEND_INLINE_WAIT_MS — a slow mail server keeps going in the background and the mail stays in the Outbox.
  async function sendAndAnswer(id: number): Promise<SendOutcome | { status: "slow" }> {
    const watch = { userWaiting: true };
    let timer: any;
    const slow = new Promise<{ status: "slow" }>((resolve) => {
      timer = setTimeout(() => {
        watch.userWaiting = false;
        resolve({ status: "slow" });
      }, SEND_INLINE_WAIT_MS);
    });
    try {
      return await Promise.race([sendQueued(id, watch), slow]);
    } finally {
      clearTimeout(timer);
    }
  }

  // The worker: mail whose time has come, one at a time per mailbox (keeps the order, spares the mail
  // server), up to 3 mailboxes at once.
  let sendQueueBusy = false;
  async function runSendQueue() {
    if (sendQueueBusy || !isMySQL() || !mailKey()) return;
    sendQueueBusy = true;
    try {
      // Taken by a server that stopped part-way (restart): back in line.
      await queryDB(
        "UPDATE mail_messages SET send_state = 'queued', send_claimed_at = NULL, next_attempt_at = UTC_TIMESTAMP() WHERE send_state = 'sending' AND send_claimed_at < UTC_TIMESTAMP() - INTERVAL ? MINUTE",
        [SEND_LEASE_MINUTES]
      ).catch(() => undefined);
      for (let round = 0; round < 10; round++) {
        const due: any[] =
          (await queryDB("SELECT id, account_id FROM mail_messages WHERE send_state = 'queued' AND next_attempt_at <= UTC_TIMESTAMP() ORDER BY next_attempt_at, id LIMIT 30").catch(() => [])) || [];
        if (!due.length) break;
        const lanes = new Map<number, number[]>();
        for (const d of due) lanes.set(Number(d.account_id), [...(lanes.get(Number(d.account_id)) || []), Number(d.id)]);
        const queue = [...lanes.values()];
        let next = 0;
        await Promise.all(
          Array.from({ length: Math.min(3, queue.length) }, async () => {
            while (next < queue.length) {
              const lane = queue[next++];
              for (const id of lane) await sendQueued(id).catch((e) => console.warn("⚠️ Credence Mail send queue:", e?.message));
            }
          })
        );
      }
    } finally {
      sendQueueBusy = false;
    }
  }

  // Scheduled mail whose time has come joins the queue (and so is tried again like any other).
  async function sendScheduled() {
    if (!isMySQL() || !mailKey()) return;
    const due: any[] = (await queryDB("SELECT id FROM mail_messages WHERE scheduled_at IS NOT NULL AND scheduled_at <= UTC_TIMESTAMP() AND labels_json LIKE '%\"Scheduled\"%' LIMIT 50").catch(() => [])) || [];
    for (const row of due) {
      await queryDB(
        `UPDATE mail_messages SET labels_json = ?, send_state = 'queued', send_attempts = 0, next_attempt_at = UTC_TIMESTAMP(),
                send_claimed_at = NULL, external_sent_at = NULL, send_error = NULL
          WHERE id = ? AND labels_json LIKE '%"Scheduled"%'`,
        [JSON.stringify(["Outbox"]), Number(row.id)]
      ).catch(() => undefined);
    }
    if (due.length) await runSendQueue();
  }

  if (runsBackgroundJobs()) {
    setTimeout(() => {
      void tickWatchers();
      setInterval(() => void tickWatchers(), 60_000);
    }, 20_000);
    setTimeout(() => {
      void sendScheduled();
      setInterval(() => void sendScheduled(), 60_000);
    }, 25_000);
    // The Outbox: what is due now (a retry's time has come, or a mail left by a restart).
    setTimeout(() => {
      void runSendQueue();
      setInterval(() => void runSendQueue(), Number(process.env.MAIL_SEND_QUEUE_TICK_MS || 15_000));
    }, 15_000);
    // Files of mails that are gone, then shared copies that no mail points at any more.
    const sweepBlobs = async () => {
      await queryDB("DELETE f FROM mail_files f LEFT JOIN mail_messages m ON m.id = f.message_id WHERE m.id IS NULL").catch(() => undefined);
      await queryDB(
        "DELETE b FROM mail_blobs b LEFT JOIN mail_files f ON f.blob_id = b.id WHERE f.id IS NULL AND b.created_at < UTC_TIMESTAMP() - INTERVAL 1 DAY"
      ).catch(() => undefined);
    };
    setTimeout(() => {
      void sweepBlobs();
      setInterval(() => void sweepBlobs(), 6 * 60 * 60_000);
    }, 10 * 60_000);
  }
}
