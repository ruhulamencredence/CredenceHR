// Chat R2-B5, part 2: who gets a push. Run with: npx tsx chat-notify-options.ts <roomId> <authorId> <reactorId> <otherId> <messageId>
// (printed by chat-notify-options.cjs). Uses the real database; no server needed; the push itself is not sent anywhere
// (no Firebase here) — what is checked is the DECISION: notifyReaction()'s answer and the member list
// sendPushToRoomMembers() builds (captured from its query).
import mysql from "mysql2/promise";
import { notifyReaction } from "../../../../ChatRoutes";
import { sendPushToRoomMembers } from "../../../../PushNotificationService";

const [room, author, reactor, other, messageId] = process.argv.slice(2).map(Number);
(async () => {
  const pool = mysql.createPool({ host: "127.0.0.1", user: "cred", password: "credpass", database: "admin_ui" });
  const real = async (sql: string, params?: any[]): Promise<any> => ((await pool.query(sql, params)) as any)[0];
  let fails = 0;
  const ok = (c: boolean, m: string) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
  const msg = { id: messageId, room_id: room, sender_id: author, message_type: "text", content: "Site plan v2", attachment_filename: null };
  const setup = (flag: number, muted: string | null, mode: string) =>
    real("UPDATE users SET can_use_chat_notify_options = ? WHERE id = ?", [flag, author]).then(() =>
      real("INSERT INTO chat_room_settings (user_id, room_id, muted_until, notify_mode) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE muted_until = VALUES(muted_until), notify_mode = VALUES(notify_mode)", [author, room, muted, mode])
    );

  console.log("--- reaction push");
  await setup(0, null, "all");
  ok((await notifyReaction(real, msg, reactor, "👍")) === false, "the author without the switch gets no reaction push");
  await setup(1, null, "all");
  ok((await notifyReaction(real, msg, reactor, "👍")) === true, "with the switch: a push for the reaction");
  ok((await notifyReaction(real, msg, reactor, "❤️")) === false, "the same person reacting again within 10 minutes: no second push");
  ok((await notifyReaction(real, msg, other, "🙏")) === true, "a different person reacting: a push");
  ok((await notifyReaction(real, msg, author, "👍")) === false, "reacting to your own message: no push");
  await setup(1, "9999-12-31 00:00:00", "all");
  ok((await notifyReaction(real, { ...msg, id: messageId + 100000 }, reactor, "👍")) === false, "a muted chat: no push");
  await setup(1, null, "mentions");
  ok((await notifyReaction(real, { ...msg, id: messageId + 100001 }, reactor, "👍")) === false, "a Mentions-only chat: no reaction push");
  await setup(1, null, "all");
  ok((await notifyReaction(real, { ...msg, id: messageId + 100002, message_type: "system" }, reactor, "👍")) === false, "a system note: no push");

  console.log("--- mentions only (message push)");
  let got: number[] = [];
  const spy = async (sql: string, params?: any[]): Promise<any> => {
    const r = await real(sql, params);
    if (/^SELECT m\.user_id FROM chat_room_members m JOIN users u/.test(sql)) got = (r as any[]).map((x) => Number(x.user_id));
    return r;
  };
  const who = async (always: number[]) => { got = []; await sendPushToRoomMembers(spy as any, room, reactor, "t", "b", {}, always); await new Promise((r) => setTimeout(r, 400)); return [...got].sort((a, b) => a - b); };
  await setup(1, null, "all");
  ok((await who([])).includes(author), "normal chat: the author is in the push list");
  await setup(1, null, "mentions");
  let l = await who([]);
  ok(!l.includes(author) && l.includes(other), "Mentions only: the author is NOT in the list, the others are: " + l);
  l = await who([author]);
  ok(l.includes(author), "Mentions only + @mentioned: the author IS in the list");
  await setup(1, "9999-12-31 00:00:00", "mentions");
  ok(!(await who([])).includes(author) && (await who([author])).includes(author), "muted + Mentions only: only an @mention gets through");
  await setup(1, null, "all");
  await pool.end();
  console.log(fails ? `${fails} FAILED` : "ALL PASS");
  process.exit(fails ? 1 : 0);
})();
