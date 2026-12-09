// "Chat: bubbles" (Android 11+ chat bubbles over other apps): who gets bubble:"1" in the chat push, and the
// Module Access switch behind it. Run from the repo with the app on :3200 (BASE to change):
//   npx tsx docs/test-logs/2026-12-09/scripts/chat-bubbles-switch.ts
// Uses the local test database (admin@credence.test + hamid.guard@credence.test, their direct chat). Nothing is
// sent to Firebase — what is checked is the split sendPushToRoomMembers() makes and the data the bubble phone gets.
import mysql from "mysql2/promise";
import { roomTokenRows, splitChatTokens, richChatData } from "../../../../PushNotificationService";

const B = process.env.BASE || "http://localhost:3200";
let fails = 0;
const ok = (c: boolean, m: string) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
const login = async (identifier: string, password: string) =>
  (await fetch(B + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier, password }) })).json();

(async () => {
  console.log("--- pure split");
  const s = splitChatTokens([
    { token: "a", native_chat: 1, rich_ok: 1, bubble_ok: 0 },
    { token: "b", native_chat: 1, rich_ok: 0, bubble_ok: 1 },
    { token: "c", native_chat: 1, rich_ok: 1, bubble_ok: 1 },
    { token: "d", native_chat: 0, rich_ok: 1, bubble_ok: 1 },
    { token: "e", native_chat: 1, rich_ok: 0, bubble_ok: 0 }
  ]);
  ok(JSON.stringify(s.bubble) === '["b","c"]', "bubble: a new app + the bubbles switch (with or without notification options)");
  ok(JSON.stringify(s.rich) === '["a"]', "rich without bubble: notification options only");
  ok(JSON.stringify(s.plain) === '["d","e"]', "an older app or no switch: the plain notification, as before");
  const d = richChatData({ roomId: "7", messageId: "9" }, "Rahim", "hello", { sender: "Rahim", bubble: "1" });
  ok(d.bubble === "1" && d.type === "chat_message", "the bubble phone's data says bubble:1");

  console.log("--- the switch (Module Access) and the login");
  const admin = await login("admin@credence.test", "ProbePass123");
  const hamid = await login("hamid.guard@credence.test", "HamidPass123");
  ok(admin.user?.can_use_chat_bubbles === true, "Superadmin: always on");
  ok(hamid.user?.can_use_chat_bubbles === false, "a new account: off by default");
  const put = (tok: string, on: boolean) =>
    fetch(B + `/api/users/${hamid.user.id}/chat-bubbles-access`, { method: "PUT", headers: { authorization: "Bearer " + tok, "content-type": "application/json" }, body: JSON.stringify({ can_use_chat_bubbles: on }) });
  const denied = await put(hamid.token, true);
  ok(denied.status === 401 || denied.status === 403, `an account without Module Access can't switch it on (${denied.status})`);

  const pool = mysql.createPool({ host: "127.0.0.1", user: "cred", password: "credpass", database: "admin_ui" });
  const real = async (sql: string, params?: any[]): Promise<any> => ((await pool.query(sql, params)) as any)[0];
  const room = (await real(
    "SELECT m1.room_id FROM chat_room_members m1 JOIN chat_room_members m2 ON m2.room_id = m1.room_id JOIN chat_rooms r ON r.id = m1.room_id WHERE m1.user_id = ? AND m2.user_id = ? AND r.type = 'direct' LIMIT 1",
    [admin.user.id, hamid.user.id]
  ))[0]?.room_id;
  ok(!!room, `their direct chat (${room})`);
  const tok = "bubble-test-" + Date.now();
  await real("DELETE FROM chat_room_settings WHERE user_id = ? AND room_id = ?", [hamid.user.id, room]);
  await real("INSERT INTO chat_push_tokens (user_id, token, platform, native_chat) VALUES (?, ?, 'android', 1)", [hamid.user.id, tok]);
  const where = async () => {
    const sp = splitChatTokens(await roomTokenRows(real, room, admin.user.id));
    return sp.bubble.includes(tok) ? "bubble" : sp.rich.includes(tok) ? "rich" : sp.plain.includes(tok) ? "plain" : "none";
  };
  const before = await where();
  ok(before !== "bubble", `switch off: no bubble (${before})`);
  ok((await put(admin.token, true)).ok, "Superadmin switches it on");
  ok((await where()) === "bubble", "switch on: the bubble push");
  const again = await login("hamid.guard@credence.test", "HamidPass123");
  ok(again.user?.can_use_chat_bubbles === true, "the login now says so (the chat info shows the Chat bubbles row)");
  await real("INSERT INTO chat_room_settings (user_id, room_id, muted_until) VALUES (?, ?, NOW() + INTERVAL 8 HOUR) ON DUPLICATE KEY UPDATE muted_until = VALUES(muted_until)", [hamid.user.id, room]);
  ok((await where()) === "none", "a muted chat: no push at all, so no bubble");
  await real("UPDATE chat_room_settings SET muted_until = NULL WHERE user_id = ? AND room_id = ?", [hamid.user.id, room]);
  ok((await put(admin.token, false)).ok && (await where()) !== "bubble", "switched off again: no bubble");
  await real("DELETE FROM chat_push_tokens WHERE token = ?", [tok]);
  await pool.end();
  console.log(fails ? `${fails} FAILED` : "ALL PASSED");
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
