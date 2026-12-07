// Chat fix: who an "@Name" names. Run with: npx tsx chat-mentions-who.ts   (no database, no server)
import { mentionedIdsFor, namesInText } from "../../../../ChatRoutes";
let fails = 0;
const ok = (c: boolean, m: string) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
const same = (a: number[], b: number[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const M = [
  { id: 1, name: "Rahim" }, { id: 2, name: "Rahim Uddin" }, { id: 3, name: "Karim Hasan" }, { id: 4, name: "Karim Hasan" },
  { id: 5, name: "Rahimul Islam" }, { id: 6, name: "রহিম উদ্দিন" }, { id: 9, name: "Sender" }
];
const stub: any = async () => M;
const who = (content: string, payload: any = null, sender = 9) => mentionedIdsFor(stub, { room_id: 1, sender_id: sender, content, payload: payload ? JSON.stringify(payload) : null });
(async () => {
  ok(same(namesInText("hi @Rahim please look", M), [1]), '"@Rahim" names only Rahim');
  ok(same(namesInText("hi @Rahim Uddin please look", M), [2]), '"@Rahim Uddin" names Rahim Uddin and NOT also Rahim (longest name first)');
  ok(same(namesInText("@Rahim and @Rahim Uddin", M), [1, 2]), 'both written: both named');
  ok(same(namesInText("hi @Rahimul Islam", M), [5]), '"@Rahimul Islam" is not "@Rahim" (the name has to end there)');
  ok(same(namesInText("hi @Rahimul", M), []), '"@Rahimul" alone names nobody (not Rahim, no such member)');
  ok(same(namesInText("hi @Karim Hasan", M), []), "two members called Karim Hasan: a hand-typed name is never guessed");
  ok(same(namesInText("ok @রহিম উদ্দিন দেখুন", M), [6]), "a Bangla name is found");
  ok(same(namesInText("mail a@Rahim.com", M), [1]), "known limit: an e-mail like a@Rahim.com still reads as @Rahim (as it always did)");
  ok(same(await who("hello @Karim Hasan", { mentions: [4] }), [4]), "picked by id: exactly the one picked of two with the same name");
  ok(same(await who("hello @Karim Hasan @Rahim", { mentions: [3] }), [3, 1]), "picked id + a hand-typed unique name together");
  ok(same(await who("hello @Karim Hasan", { mentions: [999] }), []), "a picked id that is not a member names nobody");
  ok(same(await who("hello", { mentions: [3] }), []), "no @ in the text: nobody is named, whatever was stored");
  ok(same(await who("@all", { all: 1 }), [1, 2, 3, 4, 5, 6]), "an accepted @all still names everyone but the sender");
  ok(same(await who("@all", null), []), "@all without the accepted flag names nobody");
  ok(same(await mentionedIdsFor(stub, { room_id: 1, sender_id: 9, content: "x @Rahim", payload: "{not json" }), [1]), "a damaged payload falls back to names");
  console.log(fails ? `${fails} FAILED` : "ALL PASS");
  process.exit(fails ? 1 : 0);
})();
