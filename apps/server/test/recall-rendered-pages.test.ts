import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { spaceFacts } from "../src/context/space-render.js"
import {
  presentedRuntimeState,
  runtimeUpdate,
  textSection,
  type RuntimeContext,
  type RuntimeUpdate
} from "../src/context/runtime-update.js"
import { prepareMemorySources } from "../src/memory/retrieval.js"
import { buildMemoryIndex } from "../src/wiki/memory-index.js"
import { formatWikiPage, parseWikiPage } from "../src/wiki/page.js"
import { runPage } from "./kit.js"

const HASH = "0".repeat(64)

const page = (path: string, title: string, body: string) => {
  const pageId = `id:${path}`
  const text = formatWikiPage({
    pageId,
    title,
    aliases: [],
    lifecycle: "active",
    redirectTo: null,
    metadata: {},
    body
  })
  return runPage({
    resource: { resourceId: pageId, path, blobId: HASH, state: "active", versionId: HASH },
    page: Effect.runSync(parseWikiPage(text, pageId))
  })
}

const bytes = (value: string): number => new TextEncoder().encode(value).byteLength

const updateText = (update: RuntimeUpdate | undefined): string | undefined => {
  if (update === undefined) return undefined
  return update.kind === "full" ? update.parts.map((part) => part.text).join("\n\n") : update.text
}

describe("frozen Core Memory and code-generated Memory Index", () => {
  it("renders Core Memory without volatile timestamps and excludes standing pages from Memory Index", () => {
    const pages = [
      page("me.md", "Profile", "Timezone: UTC+4. Prefers concise answers."),
      page("clients/acme.md", "Acme Renewal", "Enterprise plan."),
      page("runbooks/failover.md", "Postgres Failover", "Run pg_rewind.")
    ]
    const sources = prepareMemorySources(pages)
    const standing = sources.standing(28_000)
    const index = sources.index(4_500)

    expect(standing.text).toContain("## Core Memory")
    expect(standing.text).toContain("Timezone: UTC+4")
    expect(standing.text).not.toContain("Last changed:")
    expect(index.text).toContain("## Memory Index")
    expect(index.text).toContain("clients/acme.md")
    expect(index.text).toContain("runbooks/failover.md")
    expect(index.text).not.toContain("- me.md")
    expect(bytes(index.text ?? "")).toBeLessThanOrEqual(4_500)
  })

  it("handles 5-page, 50-page flat, and 5,000-page synthetic wikis within budget without hardcoded folders", () => {
    const small = Array.from({ length: 5 }, (_, i) =>
      page(`notes/note-${i}.md`, `Note ${i}`, "Body")
    )
    const flat50 = Array.from({ length: 50 }, (_, i) =>
      page(`doc-${String(i).padStart(2, "0")}.md`, `Topic ${i}`, "Body")
    )
    const huge5000 = Array.from({ length: 5_000 }, (_, i) => {
      const group = `dept-${String(i % 25).padStart(2, "0")}`
      const dated = i % 5 === 0
      const name = dated
        ? `2026-01-${String((i % 28) + 1).padStart(2, "0")}-${i}.md`
        : `item-${i}.md`
      return page(`${group}/${name}`, `Item ${i}`, "Body")
    })

    for (const [label, corpus] of [
      ["small", small],
      ["flat50", flat50],
      ["huge5000", huge5000]
    ] as const) {
      const built = buildMemoryIndex(corpus, { maxBytes: 4_500 })
      expect(built.bytes, label).toBeLessThanOrEqual(4_500)
      expect(built.text.length, label).toBeGreaterThan(0)
    }

    const flatBuilt = buildMemoryIndex(flat50, { maxBytes: 4_500 })
    expect(flatBuilt.listed).toBe(50)
    expect(flatBuilt.unlisted).toBe(0)

    const hugeBuilt = buildMemoryIndex(huge5000, { maxBytes: 4_500 })
    expect(hugeBuilt.folded.length).toBe(25)
    expect(hugeBuilt.text).toContain("dept-24/")
  })

  it("freezes epoch sections across turns even when wiki content mutates and refreshes cleanly after compaction", () => {
    const turn1Context: RuntimeContext = {
      sections: [],
      shared: [
        ...textSection("Core Memory", "## Core Memory\n\nVersion 1.", "epoch"),
        ...textSection("Memory Index", "## Memory Index\n\n- clients/a.md", "epoch")
      ],
      endNote: undefined
    }
    const first = runtimeUpdate({ presented: undefined, current: turn1Context, endNoteDue: true })
    expect(first?.kind).toBe("full")
    expect(updateText(first)).toContain("Version 1.")

    const history = [{ update: first?.kind, state: first?.state }]
    const presented = presentedRuntimeState(history)

    const turn2Context: RuntimeContext = {
      sections: [],
      shared: [
        ...textSection("Core Memory", "## Core Memory\n\nVersion 2 (edited mid-session).", "epoch"),
        ...textSection("Memory Index", "## Memory Index\n\n- clients/a.md\n- clients/b.md", "epoch")
      ],
      endNote: undefined
    }
    const second = runtimeUpdate({ presented, current: turn2Context, endNoteDue: false })
    expect(second).toBeUndefined()

    const afterCompaction = runtimeUpdate({
      presented: presentedRuntimeState([]),
      current: turn2Context,
      endNoteDue: true
    })
    expect(afterCompaction?.kind).toBe("full")
    expect(updateText(afterCompaction)).toContain("Version 2 (edited mid-session).")
    expect(updateText(afterCompaction)).toContain("clients/b.md")
  })

  it("emits newly appearing epoch sections on pre-upgrade or empty-turn-1 sessions once and freezes them thereafter", () => {
    const preUpgradeHistory = [
      {
        update: "full" as const,
        state: {
          sections: { "Core Memory": "legacy-digest-123" },
          turn: {}
        }
      }
    ]
    const preUpgradePresented = presentedRuntimeState(preUpgradeHistory)
    const upgradedTurn: RuntimeContext = {
      sections: [],
      shared: [
        ...textSection("Core Memory", "## Core Memory\n\nUpdated body.", "epoch"),
        ...textSection("Memory Index", "## Memory Index\n\n- clients/a.md", "epoch")
      ],
      endNote: undefined
    }
    const firstUpgraded = runtimeUpdate({
      presented: preUpgradePresented,
      current: upgradedTurn,
      endNoteDue: false
    })
    expect(firstUpgraded?.kind).toBe("delta")
    expect(updateText(firstUpgraded)).toContain("clients/a.md")
    expect(updateText(firstUpgraded)).not.toContain("Updated body.")
    expect(updateText(firstUpgraded)).not.toContain("No longer applies.")

    const afterUpgradePresented = presentedRuntimeState([
      ...preUpgradeHistory,
      { update: firstUpgraded?.kind, state: firstUpgraded?.state }
    ])
    const secondUpgraded = runtimeUpdate({
      presented: afterUpgradePresented,
      current: {
        shared: [],
        sections: [],
        endNote: undefined
      },
      endNoteDue: false
    })
    expect(secondUpgraded).toBeUndefined()

    const nestedCollision = ["a", "b", "c", "d"].map((team) =>
      page(`teams/${team}/plan.md`, "Plan", "Plan body")
    )
    const regrouped = buildMemoryIndex(nestedCollision, { maxBytes: 80 })
    expect(regrouped.text).toContain("a/plan.md")
    expect(regrouped.text).toContain("d/plan.md")
  })

  it("refreshes pre-upgrade Space runtime context once so retired endNote instructions are replaced", () => {
    const legacySpaceFacts = spaceFacts({
      space_id: "space-1",
      name: "Engineering",
      instructions: undefined,
      isConversation: true,
      chats: [],
      page: undefined,
      questions: [],
      tasks: []
    })
    const legacySpaceState = {
      sections: { "Core Memory": "legacy-digest-123" },
      turn: {},
      space: { key: "Current Space", facts: legacySpaceFacts }
    }
    expect(
      presentedRuntimeState([
        { update: "full" as const, state: { ...legacySpaceState, endNote: null } }
      ])
    ).toBeDefined()

    const preUpgradeSpaceHistory = [{ update: "full" as const, state: legacySpaceState }]
    expect(presentedRuntimeState(preUpgradeSpaceHistory)).toBeUndefined()

    const preUpgradeAfterMissingSpace = [
      { update: "full" as const, state: legacySpaceState },
      {
        update: "delta" as const,
        state: { sections: { "Core Memory": "legacy-digest-123" }, turn: {} }
      }
    ]
    expect(presentedRuntimeState(preUpgradeAfterMissingSpace)).toBeUndefined()

    const refreshed = runtimeUpdate({
      presented: presentedRuntimeState(preUpgradeAfterMissingSpace),
      current: {
        sections: [],
        shared: [...textSection("Core Memory", "## Core Memory\n\nFacts.", "epoch")],
        endNote: undefined
      },
      endNoteDue: false
    })
    expect(refreshed?.kind).toBe("full")
    expect(refreshed?.state.endNote).toBeNull()

    const next = runtimeUpdate({
      presented: presentedRuntimeState([
        ...preUpgradeAfterMissingSpace,
        { update: refreshed?.kind, state: refreshed?.state }
      ]),
      current: {
        sections: [],
        shared: [...textSection("Core Memory", "## Core Memory\n\nFacts.", "epoch")],
        endNote: undefined
      },
      endNoteDue: false
    })
    expect(next).toBeUndefined()
  })

  it("shows one newest entry per calendar day across the folder's last 7 days when folding dated folders", () => {
    const entries = [
      page("daily/2026-11-20.md", "Nov 20", "Old"),
      page("daily/2026-11-25.md", "Nov 25", "Old"),
      page("daily/2026-11-28.md", "Nov 28", "Day 1"),
      page("daily/2026-11-29.md", "Nov 29", "Day 2"),
      page("daily/2026-11-30.md", "Nov 30", "Day 3"),
      page("daily/2026-12-01.md", "Dec 1", "Day 4"),
      page("daily/2026-12-02-01.md", "Dec 2 AM", "Morning"),
      page("daily/2026-12-02-02.md", "Dec 2 PM", "Evening"),
      page("daily/2026-12-03.md", "Dec 3", "Day 6"),
      page("daily/2026-12-04.md", "Dec 4", "Day 7"),
      page("daily/2026-12-05-01.md", "Dec 5 #1", "First"),
      page("daily/2026-12-05-02.md", "Dec 5 #2", "Second"),
      page("daily/2026-12-05-03.md", "Dec 5 #3", "Third")
    ]
    const built = buildMemoryIndex(entries, { maxBytes: 4_500 })
    expect(built.text).toContain("2026-12-05-03.md")
    expect(built.text).not.toContain("2026-12-05-01.md")
    expect(built.text).not.toContain("2026-12-05-02.md")
    expect(built.text).toContain("2026-12-04.md")
    expect(built.text).toContain("2026-12-03.md")
    expect(built.text).toContain("2026-12-02-02.md")
    expect(built.text).not.toContain("2026-12-02-01.md")
    expect(built.text).toContain("2026-12-01.md")
    expect(built.text).toContain("2026-11-30.md")
    expect(built.text).toContain("2026-11-29.md")
    expect(built.text).not.toContain("2026-11-28.md")
  })
})
