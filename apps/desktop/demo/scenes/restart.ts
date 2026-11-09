import type { Stage } from "../builder/stage";

const REPLY = "All three are in Downloads: **€61.40** in total (Aug €19.20, Sep €20.80, Oct €21.40).";

export async function restart(s: Stage): Promise<void> {
  s.updateReady("1.1.4");
  await s.openChat("life-cloud");
  await s.frame(900);
  const run = await s.send("life-cloud", "download the last three invoices and check the total");
  await s.frame(700);
  await run.tool("browser_open", { url: "https://cloud.example/billing" }, { ms: 2600, think: 2200 });
  await run.tool("browser_snapshot", {}, { ms: 1400, think: 1800 });
  s.advance(1200);
  run.think("**Finding the invoices**\n\n");
  await s.frame(800);

  await s.restartForUpdate(run, "1.1.4");

  await run.tool("browser_open", { url: "https://cloud.example/billing/invoices" }, { ms: 2200, think: 2000 });
  s.advance(2400);
  await run.reply(REPLY);
  s.advance(300);
  run.finish();
  await s.frame(2200);
}
