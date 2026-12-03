// Chat R2-B4, part 3: who an accepted "@all" names. Run with: npx tsx chat-mention-all-who.ts <roomId> <senderId>
// (the numbers printed by chat-mention-all.cjs). Uses the real database; no server needed.
import mysql from "mysql2/promise";
import { mentionedIdsFor } from "../../../../ChatRoutes";

const [room, sender] = process.argv.slice(2).map(Number);
(async () => {
  const pool = mysql.createPool({ host: "127.0.0.1", user: "cred", password: "credpass", database: "admin_ui" });
  const queryDB = async (sql: string, params?: any[]): Promise<any> => ((await pool.query(sql, params)) as any)[0];
  let fails = 0;
  const ok = (c: boolean, m: string) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
  const members: any[] = await queryDB("SELECT user_id FROM chat_room_members WHERE room_id = ?", [room]);
  const ids = members.map((m) => Number(m.user_id));
  const others = ids.filter((i) => i !== sender).sort();
  const all = await mentionedIdsFor(queryDB as any, { room_id: room, sender_id: sender, content: "@all meeting", payload: JSON.stringify({ all: 1 }) });
  ok(JSON.stringify([...all].sort()) === JSON.stringify(others) && !all.includes(sender), `an accepted @all names every other member (${others.length}), not the sender — the muted one included`);
  const plain = await mentionedIdsFor(queryDB as any, { room_id: room, sender_id: sender, content: "@all meeting", payload: null });
  ok(plain.length === 0, "the same words without the accepted flag name nobody");
  const [one] = await queryDB("SELECT u.id, u.name FROM chat_room_members m JOIN users u ON u.id = m.user_id WHERE m.room_id = ? AND u.id <> ? LIMIT 1", [room, sender]) as any[];
  const named = await mentionedIdsFor(queryDB as any, { room_id: room, sender_id: sender, content: `hi @${one.name} look`, payload: null });
  ok(named.length === 1 && named[0] === Number(one.id), "an @Name still names just that person");
  const broken = await mentionedIdsFor(queryDB as any, { room_id: room, sender_id: sender, content: "@all", payload: "{not json" });
  ok(broken.length === 0, "a damaged payload names nobody");
  await pool.end();
  console.log(fails ? `${fails} FAILED` : "ALL PASS");
  process.exit(fails ? 1 : 0);
})();
