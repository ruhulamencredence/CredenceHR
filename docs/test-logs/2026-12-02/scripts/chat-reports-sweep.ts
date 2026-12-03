// Chat R2-C1: handled reports older than a year are erased, open ones never. Run: npx tsx chat-reports-sweep.ts <openId> <oldHandledId> <freshHandledId>
import mysql from "mysql2/promise";
import { sweepChatReports } from "../../../../ChatReportRoutes";
const [openId, oldId, freshId] = process.argv.slice(2).map(Number);
(async () => {
  const pool = mysql.createPool({ host: "127.0.0.1", user: "cred", password: "credpass", database: "admin_ui" });
  const q = async (sql: string, p?: any[]): Promise<any> => ((await pool.query(sql, p)) as any)[0];
  let fails = 0; const ok = (c: boolean, m: string) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
  await q("UPDATE chat_reports SET handled_at = NOW() - INTERVAL 400 DAY WHERE id = ?", [oldId]);
  await q("UPDATE chat_reports SET created_at = NOW() - INTERVAL 500 DAY WHERE id = ?", [openId]);
  const n = await sweepChatReports(q as any);
  const left = (await q("SELECT id FROM chat_reports WHERE id IN (?, ?, ?)", [openId, oldId, freshId])).map((r: any) => r.id);
  ok(n >= 1 && !left.includes(oldId), "a report handled 400 days ago is erased");
  ok(left.includes(openId), "an OPEN report is kept however old");
  ok(left.includes(freshId), "a recently handled report is kept");
  await pool.end();
  console.log(fails ? `${fails} FAILED` : "ALL PASS");
  process.exit(fails ? 1 : 0);
})();
