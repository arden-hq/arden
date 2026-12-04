import { expect, test } from "bun:test";
import { MessageSquare } from "@/components/icons";
import { filterEntries } from "@/lib/menu/commandEntries/filter";
import type { CommandEntry } from "@/lib/menu/commandEntries/types";

function makeEntry(
  id: string,
  section: CommandEntry["section"],
  label: string,
  search = label.toLowerCase()
): CommandEntry {
  return { id, section, label, icon: MessageSquare, search };
}

test("filterEntries caps default suggested and session rows while preserving order", () => {
  const entries: CommandEntry[] = [
    ...Array.from({ length: 40 }, (_, i) => makeEntry(`sug:${i}`, "suggested", `Chat ${i}`)),
    ...Array.from({ length: 15 }, (_, i) => makeEntry(`sess:${i}`, "session", `Session ${i}`)),
    makeEntry("space:1", "space", "Alpha space"),
    makeEntry("auto:1", "automation", "Daily digest"),
    makeEntry("sys:1", "system", "Quit")
  ];

  const filtered = filterEntries(entries, "");
  expect(filtered.filter((entry) => entry.section === "suggested")).toHaveLength(30);
  expect(filtered.filter((entry) => entry.section === "session").map((e) => e.id)).toEqual([
    "sess:0",
    "sess:1",
    "sess:2",
    "sess:3",
    "sess:4",
    "sess:5"
  ]);
  expect(filtered.some((entry) => entry.section === "space")).toBe(false);
  expect(filtered.some((entry) => entry.section === "automation")).toBe(false);
  expect(filtered.at(-1)?.id).toBe("sys:1");
});

test("filterEntries caps search matches per section and total while preserving ranking", () => {
  const entries: CommandEntry[] = [
    ...Array.from({ length: 5 }, (_, i) => makeEntry(`sug:${i}`, "suggested", `Action a ${i}`)),
    ...Array.from({ length: 20 }, (_, i) => makeEntry(`space:${i}`, "space", `Alpha ${i}`)),
    ...Array.from({ length: 20 }, (_, i) => makeEntry(`auto:${i}`, "automation", `Auto a ${i}`)),
    ...Array.from({ length: 50 }, (_, i) => makeEntry(`sess:${i}`, "session", `Chat a ${i}`))
  ];

  const filtered = filterEntries(entries, "a");
  expect(filtered).toHaveLength(30);
  expect(filtered.filter((entry) => entry.section === "suggested")).toHaveLength(5);
  expect(filtered.filter((entry) => entry.section === "space")).toHaveLength(12);
  expect(filtered.filter((entry) => entry.section === "automation")).toHaveLength(12);
  expect(filtered.filter((entry) => entry.section === "session")).toHaveLength(1);
  expect(filtered.filter((entry) => entry.section === "session")[0]?.id).toBe("sess:0");

  const sessionOnly = filterEntries(
    Array.from({ length: 40 }, (_, i) => makeEntry(`sess:${i}`, "session", `Topic ${i}`)),
    "topic"
  );
  expect(sessionOnly).toHaveLength(12);
  expect(sessionOnly.map((entry) => entry.id)).toEqual(
    Array.from({ length: 12 }, (_, i) => `sess:${i}`)
  );

  const exactAfterPrefixes = filterEntries(
    [
      ...Array.from({ length: 15 }, (_, i) => makeEntry(`space:${i}`, "space", `Alpha ${i}`)),
      makeEntry("space:exact", "space", "Alpha")
    ],
    "alpha"
  );
  expect(exactAfterPrefixes).toHaveLength(12);
  expect(exactAfterPrefixes[0]?.id).toBe("space:exact");
});

test("ListRow lazy truncation tooltip and ModalScrim idle/blur behavior", () => {
  const probe = Bun.spawnSync([process.execPath, "tests/commandPalettePerfProbe.ts"], {
    cwd: `${import.meta.dir}/..`,
    stdout: "pipe",
    stderr: "pipe"
  });
  expect(probe.exitCode).toBe(0);
  expect(probe.stdout.toString().split("\n")).toEqual([
    "mountObservers=0",
    "initialTooltip=false",
    "hasNativeTitle=false",
    "focusedTooltip=A very long truncated chat title that overflows its container",
    "blurredTooltip=false",
    "idleScrim=false",
    "defaultState=open",
    "defaultHasBlur=false",
    "mediaTone=media",
    "mediaHasBlur=true",
    "closingState=closed",
    "afterExitScrim=false"
  ]);
});
