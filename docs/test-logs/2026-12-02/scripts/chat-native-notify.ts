// Chat B5b, part 2: which phones get the app-drawn chat notification (Reply / Mark read). Run with:
//   npx tsx chat-native-notify.ts <roomId> <senderId> <tokRich> <tokNoSwitch> <tokOldApp>   (printed by chat-native-notify.cjs)
// Uses the real database; nothing is sent (no Firebase here) — what is checked is the split sendPushToRoomMembers() makes.
import mysql from "mysql2/promise";
import { roomTokenRows, splitChatTokens, richChatData } from "../../../../PushNotificationService";

const [room, sender] = process.argv.slice(2, 4).map(Number);
const [tokRich, tokNoSwitch, tokOld] = process.argv.slice(4, 7);
let fails = 0;
const ok = (c: boolean, m: string) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
(async () => {
  console.log("--- pure split");
  const s = splitChatTokens([
    { token: "a", native_chat: 1, rich_ok: 1 },
    { token: "b", native_chat: 1, rich_ok: 0 },
    { token: "c", native_chat: 0, rich_ok: 1 },
    { token: "", native_chat: 1, rich_ok: 1 },
    { token: "d", native_chat: null, rich_ok: null }
  ]);
  ok(JSON.stringify(s.rich) === '["a"]', "rich only when the phone can draw it AND the account has the switch");
  ok(JSON.stringify(s.plain) === '["b","c","d"]', "everyone else keeps the plain notification; an empty token is dropped");
  const d = richChatData({ roomId: "7", messageId: "9" }, "Site team", "Rahim: hello", { sender: "Rahim", isGroup: "1", text: "x".repeat(900), n: 5 as any });
  ok(d.type === "chat_message" && d.roomId === "7" && d.messageId === "9" && d.title === "Site team", "data carries type, ids and title");
  ok(d.text.length === 500 && d.body.length <= 500, "long text is cut to 500 characters (FCM 4 KB limit)");
  ok(Object.values(d).every((v) => typeof v === "string"), "every value is a string (FCM data rule)");

  console.log("--- who, from the real database");
  const pool = mysql.createPool({ host: "127.0.0.1", user: "cred", password: "credpass", database: "admin_ui" });
  const real = async (sql: string, params?: any[]): Promise<any> => ((await pool.query(sql, params)) as any)[0];
  const rows = await roomTokenRows(real, room, sender);
  const split = splitChatTokens(rows);
  ok(split.rich.includes(tokRich), "a new app + the switch on: the app-drawn notification");
  ok(split.plain.includes(tokNoSwitch) && !split.rich.includes(tokNoSwitch), "a new app WITHOUT the switch: the plain notification, as before");
  ok(split.plain.includes(tokOld) && !split.rich.includes(tokOld), "an older app (never said native): the plain notification, as before");
  ok(!rows.some((r) => r.token.startsWith("nn-sender")), "the sender's own phone gets nothing");
  await pool.end();
  console.log(fails ? `${fails} FAILED` : "ALL PASS");
  process.exit(fails ? 1 : 0);
})();
