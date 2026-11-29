import { expect, test } from "bun:test";
import { memoryActorWords } from "../src/domain/memory/actorWords";

const automations = [
  { automation_ref: "3831b4b6-aaaa", name: "Weekly digest" },
  { automation_ref: "builtin-wiki-maintenance", name: "Memory upkeep" }
];

test("every engine actor becomes words and never shows an id", () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["system", "System"],
    ["system:migration", "System"],
    ["memory:capture", "Memory capture"],
    ["user:desktop", "You"],
    ["Agent", "Arden"],
    ["Automation 3831b4b6-aaaa", "Weekly digest"],
    ["Automation builtin-wiki-maintenance", "Memory upkeep"],
    ["Automation gone-0000", "An automation"],
    ["something:else", "System"]
  ];
  for (const [actor, words] of cases) expect(memoryActorWords(actor, automations)).toBe(words);
});

test("an automation actor reads as words before automations load", () => {
  expect(memoryActorWords("Automation 3831b4b6-aaaa", null)).toBe("An automation");
});
