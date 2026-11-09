import type { Stage } from "../builder/stage";
import { seedExchange } from "./shared";

const REPLY = "October’s invoice is **€21.40**, due Oct 15. Top up at least €18.30 to cover it; it’s on [Top up the cloud account](arden:task/t-cloud).";

export async function hand(s: Stage): Promise<void> {
  seedExchange(s, "life-cloud", "how low is the cloud balance?", "€3.10 left. Stored data is deleted in 3 days unless it’s topped up.", "2026-10-04T09:12:00.000Z");
  seedExchange(s, "life-taxes", "which receipts are still missing for 2026?", "Two: the September internet bill and the October phone bill.", "2026-10-04T15:20:00.000Z");
  await s.openChat("life-taxes");
  s.mac("hold-wide");
  await s.frame(700);

  const run = await s.handIt("life-cloud", "October invoice: €21.40, due Oct 15. Top up €18.30 to cover it.");
  await s.frame(0);
  s.showAnswer();
  s.advance(1600);
  run.think("**Reading the invoice**\n\n");
  await s.openFromNote();
  await s.frame(900);
  s.advance(2800);
  run.thought("**Reading the invoice**\n\nOctober, €21.40, due Oct 15.");
  await run.tool("space_board_read", {}, { ms: 600, think: 1200 });
  await run.reply(REPLY);
  s.advance(300);
  run.finish();
  await s.frame(2200);
}
