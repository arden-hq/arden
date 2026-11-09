import type { Stage } from "../builder/stage";
import { chatRow } from "../builder/world";

const REF = "calm-otter~h0m3";
const REPLY = `In **[Home office, March](arden:session/${REF})** you chose the simplified method: 14 m², about €1,050. The receipts are in that chat.`;

export async function refs(s: Stage): Promise<void> {
  s.world.rows.set("life-homeoffice", chatRow("life-homeoffice", "Home office, March", 60 * 24 * 190, { public_ref: REF, summary: "Home office deduction: simplified method, 14 m², receipts saved.", message_count: 14 }));
  await s.openChat("life-taxes");
  await s.frame(900);
  const run = await s.send("life-taxes", "what did we decide about the home office deduction?");
  await s.frame(700);
  await run.tool("session_search_transcripts", { query: "home office deduction" }, { ms: 900, think: 2000 });
  await run.tool("session_read", { session_ref: REF }, { ms: 700, think: 2200 });
  s.advance(2400);
  await run.reply(REPLY);
  s.advance(300);
  run.finish();
  await s.frame(1400);

  const link = `a.destination-link[data-destination-kind="session"][href="arden:session/${REF}"]`;
  await s.hover(link);
  const peek = s.query('[role="tooltip"].surface-popover');
  if (!peek) throw new Error("refs: the chat peek did not open");
  peek.setAttribute("data-landing-anchor", link);
  await s.frame(2400, 200);
}
