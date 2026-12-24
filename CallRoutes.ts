/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// Chat audio / video calls (one-to-one, from a Direct chat) — WebRTC.
//
// The media goes phone-to-phone (or through a TURN relay); this server only
// passes the call along on the same Socket.IO connection Chat already uses
// (setupChatSocket in ChatRoutes.ts authenticates it):
//
//   call:invite  {roomId, kind}      caller -> server -> callee's devices: call:incoming
//   call:accept  {callId}            callee -> caller: call:accepted (other devices: call:taken)
//   call:decline {callId}            callee -> caller: call:ended {reason:'declined'}
//   call:signal  {callId, data}      offer / answer / ICE candidates, to the other side
//                                    (also {screen} and {react}: each behind its own switch)
//   call:end     {callId}            either side -> the other: call:ended
//
//   call:rejoin  {callId}            a side whose connection dropped is back (new socket)
//                                    -> the other side: call:peer-back (call:peer-away when it dropped)
//
//   call:add     {callId, userIds}   someone in the call rings more people into it (also "Ring again")
//   call:drop    {callId, userId}    stop ringing one of them / take their tile away
//   call:party   (server -> call)    who is in, ringing or didn't answer, on every change
//
// Adding people (Module Access -> Calls: add people): the first call:add gives
// the call a list of people (`party`). The two who started keep the connection
// they have — nothing of theirs is torn down — and each person who joins makes
// one connection to everyone already in (call:signal with `to`, src/lib/callMesh.ts),
// up to MAX_PEOPLE. Someone leaving only takes themselves out; the call ends
// when one person is left. An added person is only in the call: they are not
// put in the two people's chat and get nothing from it.
//
// Unanswered after RING_MS it ends as a missed call. A side whose connection
// drops (phone switching Wi-Fi <-> mobile data, a short network gap) gets
// RECONNECT_MS to come back with call:rejoin before the call ends as
// "dropped"; the media itself reconnects with an ICE restart (CallLayer.tsx). Every call leaves a line in the chat
// ("📞 Audio call · 3:12" / "📞 Missed video call"), which also pushes the
// usual chat notification — so a missed call reaches a phone with the app
// closed.
//
// Only accounts with Calls access (users.can_use_calls, Module Access ->
// "Also allow Audio / Video Calls"; a Superadmin always) can call or be
// called.
//
// A phone with the app closed or in the background: the callee's Android
// devices also get a high-priority "call_incoming" push, which shows the
// phone's own incoming-call screen (IncomingCall.java). Accept opens the app;
// when its socket connects, the ringing call is announced to it again
// (announce below) and the page answers it. Decline posts the one-call key
// from the push to POST /api/calls/push-decline (no sign-in needed — the key
// only ever went to the callee's own devices). "call_cancel" takes the screen
// away when the call ends or is answered elsewhere.
//
// An iPhone / iPad Home Screen app (no Android push, can't ring with the app
// closed): a call notification every few seconds while the call rings —
// WebPushService webRing / public/sw.js. Tapping it opens the chat, where the
// call rings (announce).
//
// ICE servers (GET /api/calls/ice-servers): Google's public STUN always, plus
// TURN when the server is given one in .env —
//   CLOUDFLARE_TURN_KEY_ID + CLOUDFLARE_TURN_API_TOKEN  (Cloudflare Calls TURN), or
//   TURN_URLS (comma-separated) + TURN_USERNAME + TURN_CREDENTIAL  (any TURN, e.g. coturn).
// Without TURN, calls on the same Wi-Fi usually connect, but phones on mobile
// data (carrier-grade NAT) or behind strict office firewalls can't reach each
// other and the call stays on "Connecting…" until it gives up — set TURN.

import type { Express } from "express";
import type { Server as SocketIOServer, Socket } from "socket.io";
import crypto from "crypto";
import { insertChatMessage, notifyNewMessage, findOrCreateDirectRoom, CHAT_ON_SQL, CHAT_PERSON_SQL } from "./ChatRoutes";
import { currentAppMask } from "./AppAccess";
import { sendSilentPushToUserIds } from "./PushNotificationService";
import { webRing, type WebRing } from "./WebPushService";
import { inGroupCall, MAX_PARTICIPANTS as MAX_PEOPLE } from "./GroupCallRoutes";
import { parseCallLine } from "./src/lib/callHistory";

// Set by setupCallSocket: this account is in a one-to-one call on this worker
// (group calls, GroupCallRoutes.ts, refuse a join then).
// May this account share its screen in a call? (Module Access -> Chat: screen sharing; Superadmin always.)
export async function mayShareScreen(queryDB: QueryDB, userId: number): Promise<boolean> {
  const rows: any[] = (await queryDB("SELECT role, can_share_screen FROM users WHERE id = ?", [userId]).catch(() => [])) || [];
  return rows[0]?.role === "superadmin" || !!Number(rows[0]?.can_share_screen);
}

// Reactions in a one-to-one call (Module Access -> Calls: reactions & message; Superadmin always).
// The same six as the call screen's row (src/components/CallScreenParts.tsx).
const CALL_REACTIONS = new Set(["👍", "❤️", "😂", "😮", "👏", "🙏"]);
export async function mayUseCallExtras(queryDB: QueryDB, userId: number): Promise<boolean> {
  const rows: any[] = (await queryDB("SELECT role, can_use_call_extras FROM users WHERE id = ?", [userId]).catch(() => [])) || [];
  return rows[0]?.role === "superadmin" || !!Number(rows[0]?.can_use_call_extras);
}

// Ring more people into a one-to-one call (Module Access -> Calls: add people; Superadmin always).
export async function mayAddCallPeople(queryDB: QueryDB, userId: number): Promise<boolean> {
  const rows: any[] = (await queryDB("SELECT role, can_add_call_people FROM users WHERE id = ?", [userId]).catch(() => [])) || [];
  return rows[0]?.role === "superadmin" || !!Number(rows[0]?.can_add_call_people);
}

export let inOneToOneCall: (userId: number) => boolean = () => false;

// Set by setupCallSocket: Decline tapped on the phone's call screen.
let pushDecline: ((callId: string, key: string) => Promise<boolean>) | null = null;

// Set by setupCallSocket: everyone in a one-to-one call now, on every worker.
let busyNow: () => Promise<Set<number>> = async () => new Set();

type QueryDB = (sql: string, params?: any[]) => Promise<any>;

const RING_MS = 45 * 1000;
// Lines of the Calls list asked for at a time.
const HISTORY_PAGE = 100;
// How long a side may be gone (socket dropped) before the call ends.
const RECONNECT_MS = 30 * 1000;
const STUN = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];

// Calls access per account, cached briefly.
const accessCache = new Map<number, { ok: boolean; name: string; at: number }>();
export async function callAccess(queryDB: QueryDB, userId: number) {
  // A mobile-app request with its own narrower access skips the shared cache (AppAccess.ts).
  const app = !!currentAppMask();
  const hit = app ? undefined : accessCache.get(userId);
  if (hit && Date.now() - hit.at < 30 * 1000) return hit;
  const rows: any[] = (await queryDB("SELECT id, name, role, can_use_calls, can_use_chat FROM users WHERE id = ?", [userId]).catch(() => [])) || [];
  const u = rows.find((r) => Number(r.id) === userId);
  // Calls start from a one-to-one Chat, so they need Chat too.
  const v = {
    ok: !!u && (u.role === "superadmin" || (!!Number(u.can_use_calls) && Number(u.can_use_chat ?? 1) !== 0)),
    name: u?.name || "Someone",
    at: Date.now()
  };
  if (!app) accessCache.set(userId, v);
  return v;
}

let cfCache: { servers: any[]; until: number } | null = null;
async function turnServers(): Promise<any[]> {
  const keyId = process.env.CLOUDFLARE_TURN_KEY_ID;
  const token = process.env.CLOUDFLARE_TURN_API_TOKEN;
  if (keyId && token) {
    if (cfCache && cfCache.until > Date.now()) return cfCache.servers;
    try {
      const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${keyId}/credentials/generate`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ttl: 86400 })
      });
      const data: any = await r.json();
      const ice = data?.iceServers;
      const servers = Array.isArray(ice) ? ice : ice ? [ice] : [];
      if (servers.length) {
        cfCache = { servers, until: Date.now() + 12 * 3600 * 1000 };
        return servers;
      }
      console.warn("⚠️ Cloudflare TURN gave no ICE servers: " + JSON.stringify(data).slice(0, 200));
    } catch (err: any) {
      console.warn("⚠️ Could not get Cloudflare TURN credentials: " + err.message);
    }
    return [];
  }
  const urls = String(process.env.TURN_URLS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!urls.length) return [];
  return [{ urls, username: process.env.TURN_USERNAME || "", credential: process.env.TURN_CREDENTIAL || "" }];
}

export function registerCallRoutes(app: Express, deps: { authenticateToken: any; queryDB: QueryDB }) {
  const { authenticateToken, queryDB } = deps;
  if (!(process.env.CLOUDFLARE_TURN_KEY_ID && process.env.CLOUDFLARE_TURN_API_TOKEN) && !String(process.env.TURN_URLS || "").trim()) {
    console.warn(
      "⚠️ Calls: no TURN relay set (CLOUDFLARE_TURN_KEY_ID / CLOUDFLARE_TURN_API_TOKEN or TURN_URLS in .env) — calls between phones on mobile data or strict networks will stay on \"Connecting…\" and fail."
    );
  }
  // Decline from the phone's incoming-call notification, the app not open.
  // The key was in that call's push only (see the top of this file).
  app.post("/api/calls/push-decline", async (req: any, res) => {
    const callId = String(req.body?.callId || "").slice(0, 64);
    const key = String(req.body?.key || "").slice(0, 128);
    if (!callId || !key || !pushDecline) return res.status(400).json({ error: "Missing call." });
    try {
      res.json({ ok: await pushDecline(callId, key) });
    } catch {
      res.json({ ok: false });
    }
  });

  // The "Add people" list of a call: everyone with Chat, and whether they can be rung now.
  app.get("/api/calls/people", authenticateToken, async (req: any, res) => {
    try {
      const me = Number(req.user.id);
      if (!(await callAccess(queryDB, me)).ok || !(await mayAddCallPeople(queryDB, me))) return res.status(403).json({ error: "Adding people to a call isn't turned on for your account." });
      const [rows, emps, busy] = await Promise.all([
        queryDB(`SELECT u.id, u.name, (u.role = 'superadmin' OR u.can_use_calls = 1) AS calls_on FROM users u WHERE u.id <> ? AND ${CHAT_ON_SQL("u")} AND ${CHAT_PERSON_SQL("u")} ORDER BY u.name`, [me]),
        queryDB("SELECT user_id, employee_id, designation, department FROM all_employees WHERE user_id IS NOT NULL ORDER BY id").catch(() => []),
        busyNow()
      ]);
      const work = new Map<number, any>();
      for (const e of (emps as any[]) || []) if (!work.has(Number(e.user_id))) work.set(Number(e.user_id), e);
      res.json(
        ((rows as any[]) || []).map((r) => {
          const e = work.get(Number(r.id));
          const id = Number(r.id);
          return {
            id,
            name: r.name,
            info: [e?.employee_id, e?.designation, e?.department].filter(Boolean).join(" · "),
            unavailable: !Number(r.calls_on) ? "Calls not turned on" : busy.has(id) || inGroupCall(id) ? "On another call" : null
          };
        })
      );
    } catch (err: any) {
      res.status(500).json({ error: err?.message || String(err) });
    }
  });

  // Chat -> Calls: this account's own recent calls, newest first, read from the lines calls leave in its chats
  // (src/lib/callHistory.ts). A line it deleted or cleared, or that has disappeared, is not in it.
  // ?before=<id>: the ones older than that line.
  app.get("/api/calls/history", authenticateToken, async (req: any, res) => {
    try {
      const me = Number(req.user.id);
      if (!(await callAccess(queryDB, me)).ok) return res.status(403).json({ error: "Calls aren't turned on for your account." });
      const before = Math.max(0, Math.floor(Number(req.query.before) || 0));
      const rows: any[] =
        (await queryDB(
          // client_id: a line someone typed themselves has one, the server's own call lines don't.
          // The first LIKE uses the index on content; the second is exact (some collations hold all emoji equal).
          `SELECT cm.id, cm.room_id, cm.sender_id, cm.content, cm.created_at
             FROM chat_messages cm
             JOIN chat_room_members rm ON rm.room_id = cm.room_id AND rm.user_id = ?
            WHERE cm.content LIKE '📞 %' AND BINARY cm.content LIKE BINARY '📞 %' AND cm.message_type = 'text' AND cm.client_id IS NULL
              AND cm.deleted_at IS NULL AND cm.unsent_at IS NULL AND (cm.expires_at IS NULL OR cm.expires_at > NOW())
              ${before ? "AND cm.id < ?" : ""}
              AND NOT EXISTS (SELECT 1 FROM chat_message_hidden h WHERE h.message_id = cm.id AND h.user_id = ?)
            ORDER BY cm.id DESC LIMIT ${HISTORY_PAGE + 1}`,
          before ? [me, before, me] : [me, me]
        )) || [];
      const page = rows.slice(0, HISTORY_PAGE);
      const lines = page.filter((r) => parseCallLine(r.content));
      const roomIds = [...new Set(lines.map((r) => Number(r.room_id)))];
      const rooms: any[] = roomIds.length
        ? (await queryDB(
            `SELECT r.id, r.type, r.title, (r.avatar_data IS NOT NULL) AS has_avatar, r.avatar_version, u.id AS other_id, u.name AS other_name
               FROM chat_rooms r
               LEFT JOIN chat_room_members om ON r.type = 'direct' AND om.room_id = r.id AND om.user_id <> ?
               LEFT JOIN users u ON u.id = om.user_id
              WHERE r.id IN (${roomIds.map(() => "?").join(",")})`,
            [me, ...roomIds]
          )) || []
        : [];
      res.json({ lines, rooms, next: rows.length > HISTORY_PAGE ? Number(page[page.length - 1].id) : null });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || String(err) });
    }
  });

  // Chat -> Calls -> New call: everyone who can be called (Chat and Calls both on).
  app.get("/api/calls/contacts", authenticateToken, async (req: any, res) => {
    try {
      const me = Number(req.user.id);
      if (!(await callAccess(queryDB, me)).ok) return res.status(403).json({ error: "Calls aren't turned on for your account." });
      const [rows, emps] = await Promise.all([
        queryDB(`SELECT u.id, u.name FROM users u WHERE u.id <> ? AND (u.role = 'superadmin' OR u.can_use_calls = 1) AND ${CHAT_ON_SQL("u")} AND ${CHAT_PERSON_SQL("u")} ORDER BY u.name`, [me]),
        queryDB("SELECT user_id, employee_id, designation, department FROM all_employees WHERE user_id IS NOT NULL ORDER BY id").catch(() => [])
      ]);
      const work = new Map<number, any>();
      for (const e of (emps as any[]) || []) if (!work.has(Number(e.user_id))) work.set(Number(e.user_id), e);
      res.json(
        ((rows as any[]) || []).map((r) => {
          const e = work.get(Number(r.id));
          return { id: Number(r.id), name: r.name, employee_id: e?.employee_id || "", designation: e?.designation || "", department: e?.department || "" };
        })
      );
    } catch (err: any) {
      res.status(500).json({ error: err?.message || String(err) });
    }
  });

  app.get("/api/calls/ice-servers", authenticateToken, async (req: any, res) => {
    try {
      if (!(await callAccess(queryDB, Number(req.user.id))).ok) return res.status(403).json({ error: "Calls aren't turned on for your account." });
      const turn = await turnServers();
      res.json({ iceServers: [...STUN, ...turn], turn: turn.length > 0 });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || String(err) });
    }
  });
}

// Someone in a call people were added to.
interface Member {
  id: number;
  name: string;
  state: "in" | "ringing" | "none"; // none: didn't answer / declined
  declined: boolean;
  socket: string | null;
  // Their connection dropped and may come back.
  away: boolean;
  timer: NodeJS.Timeout | null; // ringing / away / "none" tile
  // Who added them, and the chat between the two (null: they have none yet).
  by: number;
  byName: string;
  roomId: number | null;
  pushKey: string;
  webRing: WebRing | null;
}

interface Call {
  id: string;
  roomId: number;
  kind: "audio" | "video";
  callerId: number;
  callerName: string;
  callerSocket: string;
  calleeId: number;
  calleeName: string;
  calleeSocket: string | null;
  state: "ringing" | "active";
  acceptedAt: number | null;
  ringTimer: NodeJS.Timeout | null;
  // Set while a side's socket has dropped and it may still come back.
  awayTimer: NodeJS.Timeout | null;
  // The callee's phones were rung by push (IncomingCall.java); pushKey lets
  // Decline on that screen end the call without signing in.
  pushed: boolean;
  pushKey: string;
  // iPhone / iPad Home Screen app: a notification every few seconds while
  // it rings (WebPushService webRing), stopped on answer / end.
  webRing: WebRing | null;
  // The version of each side's call screen (2: can have more people).
  callerV: number;
  calleeV: number;
  // Set once people were added. pairOn: the two who started are both still in,
  // on the connection they made between themselves.
  party: Map<number, Member> | null;
  pairOn: boolean;
}

// An unanswered person's tile goes by itself after this.
const NO_ANSWER_TILE_MS = 60 * 1000;

export function setupCallSocket(io: SocketIOServer, deps: { queryDB: QueryDB }) {
  const { queryDB } = deps;
  const calls = new Map<string, Call>();
  const busy = new Map<number, string>(); // userId -> callId
  inOneToOneCall = (userId: number) => busy.has(userId);

  const duration = (ms: number) => {
    const s = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
  };

  // The line the call leaves in the chat (and its push notification).
  const logCall = async (c: Pick<Call, "roomId" | "callerId" | "kind">, text: string) => {
    try {
      const message = await insertChatMessage(queryDB, { roomId: c.roomId, senderId: c.callerId, messageType: "text", content: text });
      io.to(`room:${c.roomId}`).emit("receive_message", message);
      void notifyNewMessage(queryDB, message, text.includes("Missed "));
    } catch {
      // The call itself already happened; the log line is best-effort.
    }
  };
  const label = (kind: string) => (kind === "video" ? "video call" : "audio call");

  // ---- a call people were added to ----------------------------------------------
  const members = (c: Call, state: Member["state"]) => Array.from(c.party?.values() || []).filter((m) => m.state === state);
  const partyFor = (c: Call, userId: number) => ({
    callId: c.id,
    you: userId,
    pair: c.pairOn ? [c.callerId, c.calleeId] : null,
    max: MAX_PEOPLE,
    people: Array.from(c.party?.values() || []).map((m) => ({ id: m.id, name: m.name, state: m.state, away: m.away, declined: m.declined }))
  });
  const tellParty = (c: Call) => {
    for (const m of members(c, "in")) if (m.socket) io.to(m.socket).emit("call:party", partyFor(c, m.id));
  };
  const ringData = (c: Call, m: Member) => ({
    callId: c.id,
    roomId: m.roomId,
    kind: c.kind,
    from: { id: m.by, name: m.byName },
    people: members(c, "in").map((x) => ({ id: x.id, name: x.name }))
  });
  const stopRing = (c: Call, m: Member) => {
    if (m.timer) clearTimeout(m.timer);
    m.timer = null;
    m.webRing?.stop();
    m.webRing = null;
    m.pushKey = "";
    void sendSilentPushToUserIds(queryDB, [m.id], { type: "call_cancel", callId: c.id }, RING_MS);
  };
  // A person who was added and didn't come: said in the chat between them and whoever added them.
  const logMissed = async (c: Call, m: Member) => {
    try {
      const roomId = m.roomId || (await findOrCreateDirectRoom(queryDB, m.by, m.id));
      for (const id of [m.by, m.id]) io.in(`user:${id}`).socketsJoin(`room:${roomId}`);
      await logCall({ roomId, callerId: m.by, kind: c.kind }, m.declined ? `📞 ${m.name} declined the ${label(c.kind)}` : `📞 Missed ${label(c.kind)}`);
    } catch {
      // best-effort, as logCall
    }
  };
  // The two who started are no longer both in: their call's line goes in their chat now.
  const endPair = (c: Call) => {
    if (!c.pairOn) return;
    c.pairOn = false;
    if (c.acceptedAt) void logCall(c, `📞 ${c.kind === "video" ? "Video" : "Audio"} call · ${duration(Date.now() - c.acceptedAt)}`);
  };
  const freeUser = (c: Call, userId: number) => {
    if (busy.get(userId) === c.id) busy.delete(userId);
  };
  // After any change: over when one person is left with nobody ringing.
  const settle = (c: Call) => {
    const inCall = members(c, "in").length;
    if (inCall === 0 || inCall + members(c, "ringing").length < 2) return finish(c, "ended", null);
    tellParty(c);
  };
  const ringOver = (c: Call, m: Member, declined: boolean) => {
    if (m.state !== "ringing") return;
    stopRing(c, m);
    io.to(`user:${m.id}`).emit("call:ended", { callId: c.id, reason: declined ? "declined" : "no-answer" });
    m.state = "none";
    m.declined = declined;
    freeUser(c, m.id);
    void logMissed(c, m);
    m.timer = setTimeout(() => {
      if (m.state === "none" && c.party?.get(m.id) === m && calls.has(c.id)) {
        c.party.delete(m.id);
        settle(c);
      }
    }, NO_ANSWER_TILE_MS);
    settle(c);
  };
  const leaveParty = (c: Call, m: Member) => {
    if (m.timer) clearTimeout(m.timer);
    c.party?.delete(m.id);
    freeUser(c, m.id);
    if (m.id === c.callerId || m.id === c.calleeId) endPair(c);
    settle(c);
  };
  const ringMember = (c: Call, m: Member) => {
    m.state = "ringing";
    m.declined = false;
    m.pushKey = crypto.randomBytes(24).toString("hex");
    busy.set(m.id, c.id);
    if (m.timer) clearTimeout(m.timer);
    m.timer = setTimeout(() => ringOver(c, m, false), RING_MS);
    io.to(`user:${m.id}`).emit("call:incoming", ringData(c, m));
    // people "1": answered in the app (the phone's own call engine knows only two-person calls).
    void sendSilentPushToUserIds(
      queryDB,
      [m.id],
      { type: "call_incoming", callId: c.id, roomId: String(m.roomId || ""), kind: c.kind, fromId: String(m.by), fromName: m.byName, declineKey: m.pushKey, people: "1" },
      RING_MS
    );
    m.webRing = webRing(queryDB, [m.id], `📞 ${m.byName}`, `Added you to ${c.kind === "video" ? "a video" : "an audio"} call · tap to answer`, { type: "call", callId: c.id, roomId: String(m.roomId || ""), kind: c.kind }, RING_MS);
  };
  const addPeople = (c: Call, me: number, myName: string, list: { id: number; name: string; roomId: number | null }[]): any => {
    if (c.state !== "active" || (c.party ? c.party.get(me)?.state !== "in" : me !== c.callerId && me !== c.calleeId)) return { ok: false, error: "This call has ended." };
    if (!c.party) {
      const old = c.callerV < 2 ? c.callerName : c.calleeV < 2 ? c.calleeName : "";
      if (old) return { ok: false, error: `${old} is on an older version of the call screen — people can't be added to this call.` };
      if (c.awayTimer || !c.calleeSocket) return { ok: false, error: "Reconnecting — try again in a moment." };
    }
    const now = c.party?.size || 2;
    const fresh = list.filter((p) => !c.party || !c.party.has(p.id) || c.party.get(p.id)!.state === "none").filter((p) => c.party || (p.id !== c.callerId && p.id !== c.calleeId));
    const free = fresh.filter((p) => !busy.has(p.id) && !inGroupCall(p.id));
    if (!free.length) return { ok: false, error: fresh.length ? `${fresh[0].name} is on another call.` : "They're already in this call." };
    if (now + free.filter((p) => !c.party?.has(p.id)).length > MAX_PEOPLE) return { ok: false, error: `Up to ${MAX_PEOPLE} people can be in a call.` };
    if (!c.party) {
      const side = (id: number, name: string, socket: string | null): Member => ({ id, name, state: "in", declined: false, socket, away: false, timer: null, by: id, byName: name, roomId: null, pushKey: "", webRing: null });
      c.party = new Map([
        [c.callerId, side(c.callerId, c.callerName, c.callerSocket)],
        [c.calleeId, side(c.calleeId, c.calleeName, c.calleeSocket)]
      ]);
      c.pairOn = true;
    }
    for (const p of free) {
      const was = c.party.get(p.id);
      if (was?.timer) clearTimeout(was.timer);
      const m: Member = { id: p.id, name: p.name, state: "ringing", declined: false, socket: null, away: false, timer: null, by: me, byName: myName, roomId: p.roomId, pushKey: "", webRing: null };
      c.party.set(p.id, m);
      ringMember(c, m);
    }
    tellParty(c);
    return { ok: true, added: free.length, busy: fresh.filter((p) => !free.includes(p)).map((p) => p.name) };
  };

  const finish = (c: Call, reason: string, by: number | null) => {
    if (!calls.has(c.id)) return;
    if (c.party) {
      calls.delete(c.id);
      for (const m of c.party.values()) {
        freeUser(c, m.id);
        if (m.state === "ringing") {
          stopRing(c, m);
          io.to(`user:${m.id}`).emit("call:ended", { callId: c.id, reason: "ended" });
          void logMissed(c, m);
        } else if (m.timer) clearTimeout(m.timer);
        if (m.state === "in" && m.socket) io.to(m.socket).emit("call:ended", { callId: c.id, reason });
      }
      endPair(c);
      return;
    }
    calls.delete(c.id);
    if (c.ringTimer) clearTimeout(c.ringTimer);
    if (c.awayTimer) clearTimeout(c.awayTimer);
    if (busy.get(c.callerId) === c.id) busy.delete(c.callerId);
    if (busy.get(c.calleeId) === c.id) busy.delete(c.calleeId);
    c.webRing?.stop();
    // Take the phone's incoming-call screen away (still ringing there).
    if (c.pushed) void sendSilentPushToUserIds(queryDB, [c.calleeId], { type: "call_cancel", callId: c.id }, RING_MS);
    const payload = { callId: c.id, reason };
    // Tell both sides (every device of the callee while it was still ringing).
    io.to(c.callerSocket).emit("call:ended", payload);
    if (c.calleeSocket) io.to(c.calleeSocket).emit("call:ended", payload);
    else io.to(`user:${c.calleeId}`).emit("call:ended", payload);
    if (c.state === "active" && c.acceptedAt) void logCall(c, `📞 ${c.kind === "video" ? "Video" : "Audio"} call · ${duration(Date.now() - c.acceptedAt)}`);
    else if (reason === "declined") void logCall(c, `📞 ${c.calleeName} declined the ${label(c.kind)}`);
    else void logCall(c, `📞 Missed ${label(c.kind)}`);
    void by;
  };

  // One call event, for a call this process holds. Returns the reply for
  // call:accept (null = no such call here).
  const handle = (type: string, callId: string, me: number, socketId: string, data: any): any => {
    const c = calls.get(callId);
    if (type === "disconnect") {
      for (const x of Array.from(calls.values())) {
        if (x.party) {
          const m = members(x, "in").find((p) => p.socket === socketId);
          if (!m) continue;
          m.away = true;
          if (m.timer) clearTimeout(m.timer);
          m.timer = setTimeout(() => leaveParty(x, m), RECONNECT_MS);
          tellParty(x);
          continue;
        }
        const caller = x.callerSocket === socketId;
        if (!caller && x.calleeSocket !== socketId) continue;
        // Give the side a moment to come back (call:rejoin) instead of
        // ending the call on the first network blip.
        const other = caller ? x.calleeSocket : x.callerSocket;
        if (other) io.to(other).emit("call:peer-away", { callId: x.id });
        if (x.awayTimer) clearTimeout(x.awayTimer);
        x.awayTimer = setTimeout(() => finish(x, "disconnected", me), RECONNECT_MS);
      }
      return null;
    }
    if (type === "announce") {
      // An account's socket just connected (e.g. the app opened from the
      // incoming-call screen): a call still ringing for it rings there too.
      for (const x of Array.from(calls.values())) {
        const m = x.party?.get(me);
        if (m?.state === "ringing") io.to(socketId).emit("call:incoming", ringData(x, m));
        if (x.calleeId === me && x.state === "ringing") io.to(socketId).emit("call:incoming", { callId: x.id, roomId: x.roomId, kind: x.kind, from: { id: x.callerId, name: x.callerName } });
      }
      return null;
    }
    if (!c) return null;
    if (type === "add") return addPeople(c, me, String(data?.name || "Someone"), data?.list || []);
    if (c.party) {
      if (type === "pushdecline") {
        const m = members(c, "ringing").find((x) => x.pushKey && x.pushKey === data);
        if (m) ringOver(c, m, true);
        return { ok: !!m };
      }
      const m = c.party.get(me);
      if (type === "drop") {
        const x = c.party.get(Number(data));
        if (m?.state !== "in" || !x) return { ok: true };
        if (x.state === "ringing") ringOver(c, x, false);
        if (x.state === "none" && calls.has(c.id)) {
          if (x.timer) clearTimeout(x.timer);
          c.party.delete(x.id);
          settle(c);
        }
        return { ok: true };
      }
      if (type === "accept") {
        if (m?.state !== "ringing") return { ok: false, error: "This call has ended." };
        if (!(Number(data?.v) >= 2)) return { ok: false, error: "Update or reload the app to join this call." };
        stopRing(c, m);
        m.state = "in";
        m.socket = socketId;
        io.to(`user:${me}`).except(socketId).emit("call:taken", { callId: c.id });
        tellParty(c);
        return { ok: true, party: partyFor(c, me) };
      }
      if (type === "decline") {
        if (m) ringOver(c, m, true);
        return { ok: true };
      }
      if (type === "rejoin") {
        if (m?.state !== "in") return { ok: false, error: "This call has ended." };
        if (m.timer) clearTimeout(m.timer);
        m.timer = null;
        m.away = false;
        m.socket = socketId;
        if (c.pairOn && (me === c.callerId || me === c.calleeId)) {
          if (me === c.callerId) c.callerSocket = socketId;
          else c.calleeSocket = socketId;
          io.to((me === c.callerId ? c.calleeSocket : c.callerSocket) || "").emit("call:peer-back", { callId: c.id });
        }
        tellParty(c);
        return { ok: true, state: "active", party: partyFor(c, me) };
      }
      if (type === "end") {
        if (m?.state === "ringing") ringOver(c, m, true);
        else if (m?.state === "in" && m.socket === socketId) leaveParty(c, m);
        return { ok: true };
      }
      if (type === "signal" && (data?.to || data?.data?.react !== undefined)) {
        if (m?.state !== "in" || m.socket !== socketId) return { ok: true };
        const to = data.to ? [c.party.get(Number(data.to))] : members(c, "in").filter((x) => x.id !== me);
        for (const x of to) if (x?.state === "in" && x.socket) io.to(x.socket).emit("call:signal", { callId: c.id, from: me, data: data.data });
        return { ok: true };
      }
      // What is left: the two who started, talking over their own connection.
      if (type === "signal" && !c.pairOn) return { ok: true };
    }
    if (type === "pushdecline") {
      if (c.state !== "ringing" || !c.pushKey || data !== c.pushKey) return { ok: false };
      finish(c, "declined", c.calleeId);
      return { ok: true };
    }
    if (type === "rejoin") {
      // Only the same account, for its own side of the call.
      let side: "caller" | "callee" | null = null;
      if (c.callerId === me) side = "caller";
      else if (c.calleeId === me && c.state === "active") side = "callee";
      if (!side) return { ok: false, error: "This call has ended." };
      if (side === "caller") c.callerSocket = socketId;
      else c.calleeSocket = socketId;
      if (c.awayTimer) clearTimeout(c.awayTimer);
      c.awayTimer = null;
      const other = side === "caller" ? c.calleeSocket : c.callerSocket;
      if (other) io.to(other).emit("call:peer-back", { callId: c.id });
      return { ok: true, state: c.state, role: side };
    }
    if (type === "accept") {
      if (c.calleeId !== me || c.state !== "ringing") return { ok: false, error: "This call has ended." };
      if (c.ringTimer) clearTimeout(c.ringTimer);
      c.ringTimer = null;
      c.state = "active";
      c.calleeSocket = socketId;
      c.calleeV = Number(data?.v) || 1;
      c.acceptedAt = Date.now();
      io.to(c.callerSocket).emit("call:accepted", { callId: c.id });
      // The callee's other devices stop ringing.
      io.to(`user:${me}`).except(socketId).emit("call:taken", { callId: c.id });
      c.webRing?.stop();
      // Other phones of the callee may still show the call screen.
      if (c.pushed) void sendSilentPushToUserIds(queryDB, [c.calleeId], { type: "call_cancel", callId: c.id }, RING_MS);
      return { ok: true };
    }
    if (type === "decline") {
      if (c.calleeId === me && c.state === "ringing") finish(c, "declined", me);
      return { ok: true };
    }
    if (type === "signal") {
      if (c.state !== "active") return { ok: true };
      const to = socketId === c.callerSocket ? c.calleeSocket : socketId === c.calleeSocket ? c.callerSocket : null;
      if (to) io.to(to).emit("call:signal", { callId: c.id, data: data?.data });
      return { ok: true };
    }
    if (type === "end") {
      if (socketId !== c.callerSocket && socketId !== c.calleeSocket && !(c.state === "ringing" && c.calleeId === me)) return { ok: true };
      finish(c, c.state === "ringing" && socketId === c.callerSocket ? "cancelled" : "ended", me);
      return { ok: true };
    }
    return null;
  };

  // Several workers share events only through the Redis adapter
  // (server.ts, REDIS_URL); with the default in-memory adapter there is no
  // other process to ask.
  const clustered = () => io.of("/").adapter.constructor.name !== "Adapter";

  // Ask every other worker; resolves with their answers (none on error/timeout).
  const askOthers = (ev: string, payload: any): Promise<any[]> =>
    new Promise((resolve) => {
      try {
        (io as any).serverSideEmit(ev, payload, (err: any, answers: any[]) => resolve(err ? [] : answers || []));
      } catch {
        resolve([]);
      }
    });

  const handleOrRelay = async (type: string, callId: string, me: number, socketId: string, data: any): Promise<any> => {
    if (calls.has(callId) || !clustered()) return handle(type, callId, me, socketId, data);
    try {
      const answers = await askOthers("call:relay", { type, callId, me, socketId, data });
      return answers.find((a) => a) || null;
    } catch {
      return null;
    }
  };
  pushDecline = async (callId: string, key: string) => !!(await handleOrRelay("pushdecline", callId, 0, "", key))?.ok;
  (io as any).on("call:relay", (p: any, done?: (r: any) => void) => {
    const r = p && (p.type === "disconnect" || p.type === "announce" || calls.has(String(p.callId))) ? handle(String(p.type), String(p.callId), Number(p.me), String(p.socketId), p.data) : null;
    if (typeof done === "function") done(r);
  });

  (io as any).on("call:busy-all", (_: any, done?: (r: number[]) => void) => {
    if (typeof done === "function") done(Array.from(busy.keys()));
  });
  busyNow = async () => new Set([...busy.keys(), ...(clustered() ? (await askOthers("call:busy-all", null)).flat().map(Number) : [])]);

  // Whether another worker has this account in a call.
  const busyElsewhere = async (userId: number): Promise<boolean> => {
    if (!clustered()) return false;
    try {
      return (await askOthers("call:busy", userId)).some(Boolean);
    } catch {
      return false;
    }
  };
  (io as any).on("call:busy", (userId: any, done?: (r: boolean) => void) => {
    if (typeof done === "function") done(busy.has(Number(userId)));
  });

  io.on("connection", (socket: Socket) => {
    const me = Number((socket.data as any)?.user?.id);
    if (!me) return;
    // A call ringing for this account (e.g. it just opened the app from the
    // phone's call screen) rings on this socket too — here and on any other worker.
    if (busy.has(me)) handle("announce", "", me, socket.id, null);
    if (clustered()) (io as any).serverSideEmit("call:relay", { type: "announce", callId: "", me, socketId: socket.id, data: null });

    let lastReact = 0;
    socket.on("call:invite", async (data: { roomId: number; kind: string; v?: number }, ack?: (r: any) => void) => {
      const reply = (r: any) => ack && ack(r);
      try {
        const roomId = Number(data?.roomId);
        const kind: "audio" | "video" = data?.kind === "video" ? "video" : "audio";
        const mine = await callAccess(queryDB, me);
        if (!mine.ok) return reply({ ok: false, error: "Calls aren't turned on for your account." });
        const rooms: any[] = (await queryDB("SELECT id, type FROM chat_rooms WHERE id = ?", [roomId])) || [];
        const room = rooms.find((r) => Number(r.id) === roomId);
        if (!room || room.type !== "direct") return reply({ ok: false, error: "Calls work from a one-to-one chat." });
        const members: any[] = (await queryDB("SELECT user_id FROM chat_room_members WHERE room_id = ?", [roomId])) || [];
        const ids = members.map((m) => Number(m.user_id));
        if (!ids.includes(me)) return reply({ ok: false, error: "You're not in this chat." });
        const peerId = ids.find((id) => id !== me);
        if (!peerId) return reply({ ok: false, error: "Nobody else is in this chat." });
        const peer = await callAccess(queryDB, peerId);
        if (!peer.ok) return reply({ ok: false, error: `${peer.name} can't receive calls yet — Calls aren't turned on for them.` });
        if (busy.has(me) || inGroupCall(me) || (await busyElsewhere(me))) return reply({ ok: false, error: "You're already in a call." });
        if (busy.has(peerId) || inGroupCall(peerId) || (await busyElsewhere(peerId))) return reply({ ok: false, error: `${peer.name} is on another call.` });
        const peerSockets = await io.in(`user:${peerId}`).fetchSockets();
        // Ring the callee's phones by push too: with the app closed or in the
        // background there is no socket (or a sleeping one). The phone shows
        // its call screen only when the app isn't on screen.
        const callId = crypto.randomUUID();
        const pushKey = crypto.randomBytes(24).toString("hex");
        const pushedTo = await sendSilentPushToUserIds(
          queryDB,
          [peerId],
          { type: "call_incoming", callId, roomId: String(roomId), kind, fromId: String(me), fromName: mine.name, declineKey: pushKey },
          RING_MS
        );
        // An iPhone / iPad Home Screen app can't ring: it gets a call
        // notification, repeated while the call rings (sound + buzz each time).
        const ring = webRing(
          queryDB,
          [peerId],
          `📞 ${mine.name}`,
          `Incoming ${label(kind)} · tap to answer`,
          { type: "call", callId, roomId: String(roomId), kind },
          RING_MS
        );
        const webTo = await ring.sent;
        if (peerSockets.length === 0 && pushedTo === 0 && webTo === 0) {
          ring.stop();
          void logCall({ roomId, callerId: me, kind }, `📞 Missed ${label(kind)}`);
          return reply({ ok: false, error: `${peer.name} isn't online right now — they'll see a missed call.` });
        }
        const call: Call = {
          id: callId,
          roomId,
          kind,
          callerId: me,
          callerName: mine.name,
          callerSocket: socket.id,
          calleeId: peerId,
          calleeName: peer.name,
          calleeSocket: null,
          state: "ringing",
          acceptedAt: null,
          ringTimer: null,
          awayTimer: null,
          pushed: pushedTo > 0,
          pushKey: pushedTo > 0 ? pushKey : "",
          webRing: ring,
          callerV: Number(data?.v) || 1,
          calleeV: 1,
          party: null,
          pairOn: false
        };
        call.ringTimer = setTimeout(() => finish(call, "no-answer", null), RING_MS);
        calls.set(call.id, call);
        busy.set(me, call.id);
        busy.set(peerId, call.id);
        io.to(`user:${peerId}`).emit("call:incoming", { callId: call.id, roomId, kind, from: { id: me, name: mine.name } });
        reply({ ok: true, callId: call.id, peer: { id: peerId, name: peer.name } });
      } catch (err: any) {
        reply({ ok: false, error: err?.message || "Couldn't start the call." });
      }
    });

    // accept / decline / signal / end / disconnect: handled where the call
    // lives (the caller's process). Under PM2 cluster mode the other side
    // may be connected to another worker — then it is passed on to the
    // worker that has the call (relay below), which answers the same way.
    socket.on("call:accept", async (data: { callId: string; v?: number }, ack?: (r: any) => void) => {
      const r = await handleOrRelay("accept", String(data?.callId), me, socket.id, { v: Number(data?.v) || 1 });
      ack && ack(r || { ok: false, error: "This call has ended." });
    });
    socket.on("call:add", async (data: { callId: string; userIds: number[] }, ack?: (r: any) => void) => {
      const reply = (r: any) => ack && ack(r);
      try {
        const mine = await callAccess(queryDB, me);
        if (!mine.ok || !(await mayAddCallPeople(queryDB, me))) return reply({ ok: false, error: "Adding people to a call isn't turned on for your account." });
        const asked: number[] = (Array.isArray(data?.userIds) ? data.userIds : []).slice(0, MAX_PEOPLE).map(Number);
        const ids = Array.from(new Set(asked)).filter((n) => Number.isInteger(n) && n > 0 && n !== me);
        if (!ids.length) return reply({ ok: false, error: "Choose someone to add." });
        const rows: any[] = (await queryDB(`SELECT u.id, u.name FROM users u WHERE u.id IN (${ids.map(() => "?").join(",")}) AND ${CHAT_PERSON_SQL("u")}`, ids)) || [];
        const list: { id: number; name: string; roomId: number | null }[] = [];
        let no = "";
        for (const r of rows) {
          const id = Number(r.id);
          if (!(await callAccess(queryDB, id)).ok) no = `${r.name} can't receive calls yet — Calls aren't turned on for them.`;
          else {
            const room: any[] = await queryDB(
              "SELECT r.id FROM chat_rooms r JOIN chat_room_members a ON a.room_id = r.id AND a.user_id = ? JOIN chat_room_members b ON b.room_id = r.id AND b.user_id = ? WHERE r.type = 'direct' LIMIT 1",
              [me, id]
            );
            list.push({ id, name: r.name, roomId: Number(room?.[0]?.id) || null });
          }
        }
        if (!list.length) return reply({ ok: false, error: no || "That person can't be added." });
        // In a call held by another worker (this call's own people are sorted out where it lives).
        const elsewhere: string[] = [];
        for (const p of [...list]) {
          if (calls.has(String(data?.callId)) && (await busyElsewhere(p.id))) {
            elsewhere.push(p.name);
            list.splice(list.indexOf(p), 1);
          }
        }
        if (!list.length) return reply({ ok: false, error: `${elsewhere[0]} is on another call.` });
        const r = await handleOrRelay("add", String(data?.callId), me, socket.id, { name: mine.name, list });
        reply(r?.ok ? { ...r, busy: [...(r.busy || []), ...elsewhere] } : r || { ok: false, error: "This call has ended." });
      } catch (err: any) {
        reply({ ok: false, error: err?.message || "Couldn't add them." });
      }
    });
    socket.on("call:drop", async (data: { callId: string; userId: number }) => {
      if (!(await mayAddCallPeople(queryDB, me))) return;
      void handleOrRelay("drop", String(data?.callId), me, socket.id, Number(data?.userId));
    });
    socket.on("call:decline", (data: { callId: string }) => void handleOrRelay("decline", String(data?.callId), me, socket.id, null));
    // Screen sharing needs "Chat: screen sharing" (users.can_share_screen). The picture itself goes
    // peer to peer, so the server cannot stop the bytes — but it drops the "I am sharing" signal of an
    // account without the switch, and the other side only gives the share its own screen on that signal.
    socket.on("call:signal", async (data: { callId: string; to?: number; data: any }) => {
      if (data?.data?.screen === true && !(await mayShareScreen(queryDB, me))) return;
      // A reaction: one of the known six, not faster than a person taps, and only with the switch.
      if (data?.data?.react !== undefined) {
        const now = Date.now();
        if (!CALL_REACTIONS.has(data.data.react) || now - lastReact < 200) return;
        lastReact = now;
        if (!(await mayUseCallExtras(queryDB, me))) return;
        return void handleOrRelay("signal", String(data?.callId), me, socket.id, { data: { react: data.data.react } });
      }
      void handleOrRelay("signal", String(data?.callId), me, socket.id, { to: Number(data?.to) || 0, data: data?.data });
    });
    socket.on("call:end", (data: { callId: string }) => void handleOrRelay("end", String(data?.callId), me, socket.id, null));
    // The page asks again once it is ready (it may have missed the announce
    // sent the moment its socket connected).
    socket.on("call:announce", () => {
      handle("announce", "", me, socket.id, null);
      if (clustered()) (io as any).serverSideEmit("call:relay", { type: "announce", callId: "", me, socketId: socket.id, data: null });
    });
    socket.on("call:rejoin", async (data: { callId: string }, ack?: (r: any) => void) => {
      const r = await handleOrRelay("rejoin", String(data?.callId), me, socket.id, null);
      ack && ack(r || { ok: false, error: "This call has ended." });
    });
    socket.on("disconnect", () => {
      handle("disconnect", "", me, socket.id, null);
      if (clustered()) (io as any).serverSideEmit("call:relay", { type: "disconnect", callId: "", me, socketId: socket.id, data: null });
    });
  });
}
