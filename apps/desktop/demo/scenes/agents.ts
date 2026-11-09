import type { Stage } from "../builder/stage";

const ANSWER = "**Lumen: €15/mo** for 20 GB, no contract. Orbit is €24 with a 2-year contract; Vesta is €19 for 15 GB, no roaming.";
const CARRIERS = [
  { id: "ag-orbit", name: "Check Orbit", carrier: "Orbit", host: "orbit.example", result: "€24/mo, 20 GB, 2-year contract" },
  { id: "ag-lumen", name: "Check Lumen", carrier: "Lumen", host: "lumen.example", result: "€15/mo, 20 GB, no contract" },
  { id: "ag-vesta", name: "Check Vesta", carrier: "Vesta", host: "vesta.example", result: "€19/mo, 15 GB, no roaming" }
] as const;

export async function agents(s: Stage): Promise<void> {
  await s.openChat("life-subs");
  await s.frame(900);
  await s.foldSidebar();
  await s.frame(900, 1500);

  const run = await s.send("life-subs", "find me a cheaper phone plan, 20 GB or more");
  await s.frame(700);
  s.advance(2600);
  const [orbit, lumen, vesta] = CARRIERS.map((c) => ({ ...c, run: run.spawn({ id: c.id, name: c.name, task: `Find ${c.carrier}’s cheapest plan with 20 GB.` }) }));
  if (!orbit || !lumen || !vesta) return;
  s.advance(1500);
  run.say("Checking three carriers at once.");
  run.finish();

  s.advance(1500);
  const searches = [orbit, lumen, vesta].map((a) => ({ a, call: a.run.startTool("web_search", { query: `${a.carrier} mobile plans` }) }));
  s.advance(2500);
  await s.frame(1400);
  s.advance(2000);
  const pages = searches.map(({ a, call }) => {
    call.finish(2100);
    return { a, call: a.run.startTool("browser_open", { url: `https://${a.host}/plans` }) };
  });
  await s.frame(1400);
  const [orbitPage, lumenPage, vestaPage] = pages;
  if (!orbitPage || !lumenPage || !vestaPage) return;

  s.advance(3500);
  vestaPage.call.finish(2600);
  const afterVesta = vesta.run.report(`Vesta: ${vesta.result}.`);
  await s.frame(1400);
  s.advance(2500);
  afterVesta.finish();

  s.advance(2000);
  lumenPage.call.finish(2600);
  const snapshot = lumen.run.startTool("browser_snapshot", {});
  await s.frame(1200, 2300);

  s.advance(3000);
  orbitPage.call.finish(2600);
  const afterOrbit = orbit.run.report(`Orbit: ${orbit.result}.`);
  await s.frame(1400);
  s.advance(2500);
  afterOrbit.finish();

  s.advance(4000);
  snapshot.finish(1500);
  const answer = lumen.run.report(`Lumen: ${lumen.result}.`);
  await s.frame(1200);
  s.advance(2200);
  await answer.reply(ANSWER, { started: true });
  s.advance(300);
  answer.finish();
  await s.frame(2200);
}
