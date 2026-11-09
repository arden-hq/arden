import type { Stage } from "../builder/stage";
import { seedExchange } from "./shared";

const KICKOFF = "The renewal is **€412 a year**, up €46. I’ll get two other quotes before it renews on Nov 1.";

export async function thread(s: Stage): Promise<void> {
  seedExchange(s, "life-cards", "read my card statement when it arrives", "I’ll read it when it lands and tell you what’s new.", "2026-10-03T17:40:00.000Z");
  await s.openChat("life-cards");
  await s.frame(900);
  const run = await s.send("life-cards", "also the car insurance renewal came in, can you check it?");
  await s.frame(700);
  await run.tool("wiki_search", { query: "car insurance" }, { ms: 800, think: 2000 });
  s.advance(2400);
  const offer = run.offerChat({
    id: "life-car", name: "Car insurance renewal", prompt: "Give the car insurance its own chat?",
    purpose: "Check the car insurance renewal and compare quotes.",
    startsWith: ["Renewal arrived: €412 for the year, up from €366.", "Next: compare two other quotes before Nov 1."]
  });
  s.advance(1600);
  await run.reply("Car insurance is a new topic.");
  s.advance(300);
  run.finish();
  await s.frame(1600);

  s.advance(4000);
  await s.click(offer.door);
  await s.frame(1000, 2100);
  s.advance(2600);
  await offer.chat.reply(KICKOFF, { started: true });
  s.advance(300);
  offer.chat.finish();
  await s.frame(1800);
  await s.openChat("life-cards");
  await s.frame(1800, 1800);
}
