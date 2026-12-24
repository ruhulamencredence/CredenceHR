/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Shared Firebase Cloud Messaging (FCM) sender — split out of ChatRoutes.ts
// so Alerts.ts (and anything else later) can send Android push notifications
// too, without each module trying to admin.initializeApp() its own Firebase
// app (the Admin SDK throws "app already exists" the second time that's
// called with the default name). One shared getFirebaseApp() here, reused by
// every caller.
//
// Entirely optional. Set FIREBASE_SERVICE_ACCOUNT_JSON (the full JSON
// contents of a Firebase service account key) to enable; every send call
// below silently no-ops otherwise, so the app works identically with or
// without it. Manual setup this needs, none of which code can do for you:
//   1. Create a Firebase project (console.firebase.google.com), add an
//      Android app to it with this app's applicationId (see
//      android/app/build.gradle), download google-services.json into
//      android/app/.
//   2. Project Settings -> Service Accounts -> Generate new private key —
//      that JSON file's contents go into FIREBASE_SERVICE_ACCOUNT_JSON.
//   3. Rebuild the APK (see src/lib/pushNotifications.ts for the client half).
//
// chat_push_tokens holds one row per (user, device token) — despite the
// table name (it started out Chat-only), it's just user_id/token/platform,
// so every push sender (Chat, Alerts, ...) reuses the same table/registration
// rather than each needing its own.

import { initializeApp, cert, type App } from "firebase-admin/app";
import { getMessaging } from "firebase-admin/messaging";
import { sendWebPushToUserIds } from "./WebPushService";

let firebaseApp: App | null | undefined;

export function getFirebaseApp(): App | null {
  if (firebaseApp !== undefined) return firebaseApp;
  const json = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!json) {
    console.warn("ℹ️ FIREBASE_SERVICE_ACCOUNT_JSON not set — push notifications disabled (everything else works normally).");
    firebaseApp = null;
    return null;
  }
  try {
    firebaseApp = initializeApp({ credential: cert(JSON.parse(json)) });
  } catch (err: any) {
    console.warn("⚠️ Could not initialize Firebase (check FIREBASE_SERVICE_ACCOUNT_JSON) — push notifications disabled: " + err.message);
    firebaseApp = null;
  }
  return firebaseApp;
}

// A data-only, high-priority push: nothing is shown on the phone; it only
// wakes the app (out of Doze, with its socket asleep) so it can act on
// `data` — e.g. Live Follow telling a phone to start reporting. Expires
// after ttlMs if the phone can't be reached by then. Never throws.
export async function sendSilentPushToUserIds(
  queryDB: (sql: string, params?: any[]) => Promise<any>,
  userIds: number[],
  data: Record<string, string>,
  ttlMs = 60_000
): Promise<number> {
  const app = getFirebaseApp();
  if (!app || userIds.length === 0) return 0;
  try {
    const rows = await queryDB(
      `/*unscoped*/ SELECT token FROM chat_push_tokens WHERE platform = 'android' AND user_id IN (${userIds.map(() => "?").join(",")})`,
      userIds
    );
    if (rows.length === 0) return 0;
    const result = await getMessaging(app).sendEachForMulticast({
      tokens: rows.map((r: any) => r.token),
      data,
      android: { priority: "high", ttl: ttlMs }
    });
    return result.successCount;
  } catch (err: any) {
    console.warn("⚠️ Silent push failed: " + err.message);
    return 0;
  }
}

// Sends to every registered device of the given user ids (minus excludeUserId,
// if any) and prunes any token Firebase reports as no-longer-registered
// (app uninstalled/reinstalled without re-registering). Best-effort — never
// throws, so a push failure never affects the action that triggered it.
export async function sendPushToUserIds(
  queryDB: (sql: string, params?: any[]) => Promise<any>,
  userIds: number[],
  title: string,
  body: string,
  data: Record<string, string>,
  excludeUserId?: number,
  // Set only for a chat push (it has a roomId): phones that draw chat notifications get it data-only (richChatData).
  rich?: Record<string, string>
): Promise<void> {
  // Browsers too (desktop notifications) — with or without Firebase.
  void sendWebPushToUserIds(queryDB, userIds, title, body, data, excludeUserId);
  const app = getFirebaseApp();
  if (!app || userIds.length === 0) return;
  try {
    const targetIds = excludeUserId ? userIds.filter((id) => id !== excludeUserId) : userIds;
    if (targetIds.length === 0) return;
    const rows = await queryDB(
      `SELECT t.token, t.native_chat, ${rich ? RICH_OK_SQL : "0"} AS rich_ok, ${rich ? BUBBLE_OK_SQL : "0"} AS bubble_ok FROM chat_push_tokens t JOIN users u ON u.id = t.user_id WHERE t.user_id IN (${targetIds.map(() => "?").join(",")})`,
      targetIds
    );
    if (rows.length === 0) return;
    await sendSplit(app, queryDB, rows, title, body, data, rich || {});
  } catch (err: any) {
    console.warn("⚠️ Push send failed: " + err.message);
  }
}

// Rich chat notifications (Android: Reply / Mark read buttons, one notification per chat, a sound per chat —
// ChatNotify.java). Only a phone whose app can draw them says so when it registers (chat_push_tokens.native_chat = 1),
// and only an account with "Chat: notification options" (users.can_use_chat_notify_options, off by default; a
// Superadmin always) gets them. Such a phone is sent a DATA-ONLY message — the app builds the notification itself —
// everyone else keeps the plain notification Android shows on its own. Pure, so the test can check the split.
export interface ChatTokenRow {
  token: string;
  native_chat?: number | boolean | null;
  rich_ok?: number | boolean | null;
  // "Chat: bubbles" (users.can_use_chat_bubbles): the app-drawn notification may float as a bubble over other
  // apps (Android 11+, ChatNotify.java). Needs the app-drawn notification, so it gets one even without
  // "Chat: notification options".
  bubble_ok?: number | boolean | null;
}
export function splitChatTokens(rows: ChatTokenRow[]): { plain: string[]; rich: string[]; bubble: string[] } {
  const plain: string[] = [];
  const rich: string[] = [];
  const bubble: string[] = [];
  for (const r of rows || []) {
    if (!r || !r.token) continue;
    if (Number(r.native_chat) === 1 && Number(r.bubble_ok) === 1) bubble.push(r.token);
    else if (Number(r.native_chat) === 1 && Number(r.rich_ok) === 1) rich.push(r.token);
    else plain.push(r.token);
  }
  return { plain, rich, bubble };
}
// The data a rich chat message carries: FCM data values must all be strings, and the whole message stays under
// FCM's 4 KB — the body is cut to 500 characters (the notification shows a few lines anyway).
export function richChatData(
  data: Record<string, string>,
  title: string,
  body: string,
  extra: Record<string, string> = {}
): Record<string, string> {
  const out: Record<string, string> = { ...data, type: "chat_message", title: String(title || "").slice(0, 120), body: String(body || "").slice(0, 500) };
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== null) out[k] = String(v).slice(0, 500);
  return out;
}
// "Chat: bubbles" with the person's own chat heads switch off (users.chat_heads_off, Chat's ⋮ menu): no head, but the same
// app-drawn notification as before (Reply, Mark read) — so that account counts as rich too.
const RICH_OK_SQL = "(u.role = 'superadmin' OR COALESCE(u.can_use_chat_notify_options, 0) = 1 OR COALESCE(u.can_use_chat_bubbles, 0) = 1)";
const BUBBLE_OK_SQL = "((u.role = 'superadmin' OR COALESCE(u.can_use_chat_bubbles, 0) = 1) AND COALESCE(u.chat_heads_off, 0) = 0)";

// Which Android notification channel a plain push goes to. The number on the app's icon counts chat only
// (IconCount.java): "hr_alerts" is left out of it, "chat_messages" is counted. An older app has no "hr_alerts"
// channel and keeps showing the push as it did. Exported for the test.
export function pushChannel(data: Record<string, string>): "chat_messages" | "hr_alerts" {
  return data && data.roomId ? "chat_messages" : "hr_alerts";
}

async function sendSplit(
  app: App,
  queryDB: (sql: string, params?: any[]) => Promise<any>,
  rows: ChatTokenRow[],
  title: string,
  body: string,
  data: Record<string, string>,
  extra: Record<string, string>
): Promise<void> {
  const { plain, rich, bubble } = splitChatTokens(rows);
  const deadTokens: string[] = [];
  const collect = (tokens: string[], result: any) =>
    result.responses.forEach((r: any, i: number) => {
      if (!r.success && r.error?.code === "messaging/registration-token-not-registered") deadTokens.push(tokens[i]);
    });
  if (plain.length) {
    collect(
      plain,
      await getMessaging(app).sendEachForMulticast({ tokens: plain, notification: { title, body }, data, android: { priority: "high", notification: { channelId: pushChannel(data) } } })
    );
  }
  if (rich.length) {
    collect(
      rich,
      await getMessaging(app).sendEachForMulticast({ tokens: rich, data: richChatData(data, title, body, extra), android: { priority: "high" } })
    );
  }
  if (bubble.length) {
    collect(
      bubble,
      await getMessaging(app).sendEachForMulticast({ tokens: bubble, data: richChatData(data, title, body, { ...extra, bubble: "1" }), android: { priority: "high" } })
    );
  }
  if (deadTokens.length > 0) {
    await queryDB(`DELETE FROM chat_push_tokens WHERE token IN (${deadTokens.map(() => "?").join(",")})`, deadTokens);
  }
}

// A member who muted this chat (Chat -> group / contact info -> Mute
// notifications, chat_room_settings) gets no push for it until the mute ends.
// A chat set to "Mentions only" (chat_room_settings.notify_mode) alerts only for @mentions, like a mute for the rest.
const NOT_MUTED =
  "NOT EXISTS (SELECT 1 FROM chat_room_settings st WHERE st.user_id = m.user_id AND st.room_id = m.room_id AND (st.muted_until > NOW() OR st.notify_mode = 'mentions'))";
// A chat this member archived is quiet too (24 Dec 2026, like WhatsApp): only an @mention, a reply to their own
// message or a missed call still alerts. The unread number stays on the Archived row.
const NOT_ARCHIVED =
  "NOT EXISTS (SELECT 1 FROM chat_room_settings sa WHERE sa.user_id = m.user_id AND sa.room_id = m.room_id AND sa.archived = 1)";
// `always`: past a mute and the archive (@mentioned). `pastArchive`: past the archive only (a reply to them), or
// "all" (a missed call); a chat that is also muted stays quiet.
function hearsSql(always: number[], pastArchive: number[] | "all"): { sql: string; params: number[] } {
  const marks = (ids: number[]) => ids.map(() => "?").join(",");
  const orIn = (cond: string, ids: number[]) => (ids.length ? `(${cond} OR m.user_id IN (${marks(ids)}))` : cond);
  const muted = orIn(NOT_MUTED, always);
  if (pastArchive === "all") return { sql: muted, params: always };
  const past = [...always, ...pastArchive];
  return { sql: `${muted} AND ${orIn(NOT_ARCHIVED, past)}`, params: [...always, ...past] };
}

// Every phone of the chat's members that should hear about a new message (not the sender, Chat still on, not muted
// unless @mentioned), with whether it gets the app-drawn notification. Exported for the test.
export async function roomTokenRows(
  queryDB: (sql: string, params?: any[]) => Promise<any>,
  roomId: number,
  excludeUserId: number,
  alwaysUserIds: number[] = [],
  pastArchive: number[] | "all" = []
): Promise<ChatTokenRow[]> {
  const hears = hearsSql(alwaysUserIds.filter((n) => Number.isFinite(n)), pastArchive);
  return (
    (await queryDB(
      `SELECT t.token, t.native_chat, ${RICH_OK_SQL} AS rich_ok, ${BUBBLE_OK_SQL} AS bubble_ok FROM chat_push_tokens t
       JOIN chat_room_members m ON m.user_id = t.user_id AND m.room_id = ?
       JOIN users u ON u.id = t.user_id
       WHERE t.user_id != ? AND (u.role = 'superadmin' OR COALESCE(u.can_use_chat, 1) <> 0) AND ${hears.sql}`,
      [roomId, excludeUserId, ...hears.params]
    )) || []
  );
}

export async function sendPushToRoomMembers(
  queryDB: (sql: string, params?: any[]) => Promise<any>,
  roomId: number,
  excludeUserId: number,
  title: string,
  body: string,
  data: Record<string, string>,
  // @mentioned members: told even when they muted the chat (like WhatsApp).
  alwaysUserIds: number[] = [],
  // Extra fields for phones that draw the notification themselves (richChatData).
  rich: Record<string, string> = {},
  // Members told even though they archived the chat (see hearsSql).
  pastArchive: number[] | "all" = []
): Promise<void> {
  const always = alwaysUserIds.filter((n) => Number.isFinite(n));
  const hears = hearsSql(always, pastArchive);
  // Browsers too (desktop notifications) — with or without Firebase.
  // Only members who still have Chat (users.can_use_chat).
  void queryDB(
    "SELECT m.user_id FROM chat_room_members m JOIN users u ON u.id = m.user_id WHERE m.room_id = ? AND (u.role = 'superadmin' OR COALESCE(u.can_use_chat, 1) <> 0) AND " + hears.sql,
    [roomId, ...hears.params]
  )
    .then((members: any[]) =>
      sendWebPushToUserIds(
        queryDB,
        (members || []).map((m: any) => Number(m.user_id)),
        title,
        body,
        data,
        excludeUserId
      )
    )
    .catch(() => {});
  const app = getFirebaseApp();
  if (!app) return;
  try {
    const rows = await roomTokenRows(queryDB, roomId, excludeUserId, always, pastArchive);
    if (rows.length === 0) return;
    await sendSplit(app, queryDB, rows, title, body, data, rich);
  } catch (err: any) {
    console.warn("⚠️ Chat push send failed: " + err.message);
  }
}
