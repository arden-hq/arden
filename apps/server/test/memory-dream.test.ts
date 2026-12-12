import type { ToolEntry, Toolset } from "@arden-hq/loop"
import { WIKI_PAGE_LIFECYCLE, WIKI_REPORT_FIELDS, type WikiPage } from "@arden-hq/protocol/wiki"
import { Effect, Exit, Layer } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  memoryCaptureHandler,
  memoryDreamHandler
} from "../src/automations/handlers/system-handlers.js"
import type { SystemHandlerToolServices } from "../src/automations/runner.js"
import { SYSTEM_HANDLERS } from "../src/automations/system.js"
import { automationWikiChangeSinkLayer } from "../src/automations/wiki-change-sink.js"
import { MEMORY_DREAM_AUTOMATION_ID, SYSTEM_HANDLER } from "../src/persistence/automations/model.js"
import { builtInSkillByName } from "../src/skills/builtin.js"
import { GLOBAL_WIKI_LOCATION_AUTHORITY } from "../src/wiki/authority.js"
import { buildMemoryIndex } from "../src/wiki/memory-index.js"
import { formatWikiPage, parseWikiPage, reviseWikiPage } from "../src/wiki/page.js"
import { pageKindMap, pageProvenanceLabel } from "../src/wiki/provenance.js"
import { searchWikiPages } from "../src/wiki/search.js"
import { Wiki, wikiLayer } from "../src/wiki/service.js"
import { type RunPage } from "../src/wiki/snapshot.js"
import { runPage } from "./kit.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const HASH = "0".repeat(64)

const makeRunPage = (
  path: string,
  title: string,
  body: string,
  metadata: WikiPage["metadata"] = {}
): RunPage => {
  const pageId = `id:${path}`
  const text = formatWikiPage({
    pageId,
    title,
    aliases: [],
    lifecycle: WIKI_PAGE_LIFECYCLE.active,
    redirectTo: null,
    metadata,
    body
  })
  return runPage({
    resource: { resourceId: pageId, path, blobId: HASH, state: "active", versionId: HASH },
    page: Effect.runSync(parseWikiPage(text, pageId))
  })
}

const dummyToolServices: SystemHandlerToolServices = {
  spaces: {
    getByRef: () => Effect.succeed(null),
    list: () => Effect.succeed([])
  },
  batchItems: [],
  hasNonItemEvents: false
}

const withWiki = async <A>(run: (wiki: Wiki["Service"]) => Promise<A>): Promise<A> => {
  const root = await mkdtemp(join(tmpdir(), "arden-memory-dream-"))
  try {
    return await withTempDatabase(
      Effect.gen(function* () {
        const layer = wikiLayer({
          workingRoot: join(root, "pages"),
          historyRoot: join(root, ".wiki-history")
        }).pipe(Layer.provide(automationWikiChangeSinkLayer))
        return yield* Effect.gen(function* () {
          const wiki = yield* Wiki
          return yield* Effect.promise(() => run(wiki))
        }).pipe(Effect.provide(layer))
      })
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

describe("Memory Dream and granular Wiki integration", () => {
  it("registers the built-in memory-dream skill as user-invocable", () => {
    const skill = builtInSkillByName("memory-dream")
    expect(skill).toBeDefined()
    expect(skill?.userInvocable).toBe(true)
    expect(skill?.content).toContain("Bounded nightly window")
    expect(skill?.content).toContain("Phase 1: Scope Inventory and Lossless Digests")
    expect(skill?.content).toContain("standing-preference sweep")
    expect(skill?.content).toContain("clause by clause")
    expect(skill?.content).toContain("Phase 4: Procedural Skill Distillation")
  })

  it("registers the nightly builtin-memory-dream automation and isolates capture tools", async () => {
    expect(SYSTEM_HANDLERS.memory_dream).toBe(memoryDreamHandler)
    expect(memoryDreamHandler.spec).toMatchObject({
      automationId: MEMORY_DREAM_AUTOMATION_ID,
      handler: SYSTEM_HANDLER.memoryDream,
      enabled: true,
      manualRun: true
    })
    const names = [
      "wiki_read_page",
      "session_list",
      "skill",
      "skill_list",
      "wiki_merge_page",
      "wiki_archive_page"
    ]
    const base: Toolset = {
      entries: () =>
        names.map((name): ToolEntry => ({ description: name, parameters: {}, meta: { name } })),
      loadedNames: () => new Set(names),
      load: () => undefined,
      execute: () => ({ content: "ran", preview: "ran" })
    }
    const captureAdvertised = (
      await (memoryCaptureHandler.tools?.(base, dummyToolServices) ?? base).entries()
    ).map((entry) => entry.meta.name)
    const dreamAdvertised = (
      await (memoryDreamHandler.tools?.(base, dummyToolServices) ?? base).entries()
    ).map((entry) => entry.meta.name)
    expect(captureAdvertised).toEqual(["wiki_read_page"])
    expect(dreamAdvertised).toEqual(names)
  })

  it("renders frontmatter summary in Memory Index and indexes summary-only terms in wiki search", () => {
    const pages = [
      makeRunPage("resources/repos/acme.md", "Acme", "Repo body without keyword.", {
        summary: "Acme CLI release flags and hyperion test runner contract."
      }),
      makeRunPage("projects/atlas.md", "Atlas Launch", "Launch notes.")
    ]
    const built = buildMemoryIndex(pages, { maxBytes: 4_500 })
    expect(built.text).toContain(
      "- resources/repos/acme.md — Acme CLI release flags and hyperion test runner contract."
    )
    expect(built.text).toContain("- projects/atlas.md — Atlas Launch")

    const snapshot = { head: HASH, pages, wholeSet: pages }
    const hits = searchWikiPages(snapshot, "hyperion", { limit: 5 })
    expect(hits.map((hit) => hit.record.resource.path)).toEqual(["resources/repos/acme.md"])
  })

  it("preserves the exact leading contract in a clipped index summary without exposing page details", () => {
    const signature = "Studio exports use render(job, *, dpi=600) for print only."
    const page = makeRunPage("resources/press.md", "Press", "Separate access instructions.", {
      summary: `${signature} ${"Additional context. ".repeat(8)}`
    })
    const { text } = buildMemoryIndex([page], { maxBytes: 500 })
    expect(text).toContain(signature)
    expect(text.endsWith("…")).toBe(true)
    expect(text).not.toContain("Separate access instructions.")
  })

  it("labels provenance cleanly for owner, imported, retained, and automation pages", () => {
    const active = [
      makeRunPage("projects/atlas.md", "Atlas", "Notes."),
      makeRunPage("imported/README.md", "Imported", "## Purpose\nRefs."),
      makeRunPage("imported/spec.md", "Spec", "External."),
      makeRunPage("sources/digest.md", "Digest", "Retained report.", {
        [WIKI_REPORT_FIELDS.sources]: ["https://example.com/report"]
      }),
      makeRunPage("reports/README.md", "Reports", "## Purpose\nAuto.", {
        [WIKI_REPORT_FIELDS.automationId]: "auto-weekly"
      }),
      makeRunPage("reports/2026-12-09.md", "Weekly", "Summary.", {
        [WIKI_REPORT_FIELDS.automationId]: "auto-weekly"
      })
    ]
    const kinds = pageKindMap(active)
    const labelOf = (path: string) => {
      const record = active.find((item) => item.resource.path === path)
      if (record === undefined) throw new Error(`Missing ${path}`)
      const kind = kinds.get(record.page.pageId) ?? { kind: "knowledge" as const }
      return pageProvenanceLabel(record, kind)
    }
    expect(labelOf("projects/atlas.md")).toBe("user-owned Memory page")
    expect(labelOf("imported/spec.md")).toContain("imported page")
    expect(labelOf("sources/digest.md")).toContain("retained report")
    expect(labelOf("reports/2026-12-09.md")).toContain("automation report")
  })

  it("creates batches atomically with auto-scaffolded folders, blocks collisions, and strips forgotten summaries", async () => {
    await withWiki(async (wiki) => {
      const created = await Effect.runPromise(
        wiki.createMany({
          pages: [
            {
              path: "resources/repos/alpha.md",
              title: "Alpha",
              summary: "User lives in Lisbon and prefers dark mode.",
              aliases: ["alpha-cli"],
              body: "# Alpha\n\nUser lives in Lisbon and prefers dark mode.\nRun `bun test` before releasing.\n"
            },
            {
              path: "resources/repos/beta.md",
              title: "Beta",
              summary: "Beta schema conventions.",
              body: "# Beta\n\nKeep schemas strict.\n"
            }
          ],
          autoCreateDirectories: true,
          authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
          commit: {
            actor: "Agent",
            origin: { kind: "agent", sessionId: "s-1", chainDepth: 0 },
            reason: "batch create topic pages"
          }
        })
      )
      expect(created.map((p) => p.path)).toEqual([
        "resources/repos/alpha.md",
        "resources/repos/beta.md"
      ])
      expect(created[0].metadata["summary"]).toBe("User lives in Lisbon and prefers dark mode.")
      expect(created[0].aliases).toEqual(["alpha-cli"])

      const snapshot = await Effect.runPromise(wiki.snapshot())
      const paths = snapshot.pages.map((record) => record.resource.path)
      expect(paths).toContain("resources/README.md")
      expect(paths).toContain("resources/repos/README.md")

      const forgotten = await Effect.runPromise(
        wiki.forget({
          lines: ["User lives in Lisbon and prefers dark mode."],
          claim: "User does not live in Lisbon",
          turn: {
            chat: "arden:session/s-1",
            sessionId: "s-1",
            authority: GLOBAL_WIKI_LOCATION_AUTHORITY
          }
        })
      )
      expect(forgotten.entry.removed.length).toBeGreaterThanOrEqual(2)
      const afterForget = await Effect.runPromise(wiki.snapshot())
      const alphaAfter = afterForget.pages.find(
        (record) => record.resource.path === "resources/repos/alpha.md"
      )
      expect(alphaAfter?.page.metadata["summary"]).toBeUndefined()
      expect(buildMemoryIndex(afterForget.pages, { maxBytes: 4_500 }).text).not.toContain("Lisbon")

      const betaPage = created[1]
      expect(betaPage).toBeDefined()
      const betaRecord = afterForget.pages.find(
        (r) => r.resource.path === "resources/repos/beta.md"
      )
      expect(betaRecord).toBeDefined()
      if (betaRecord === undefined || betaPage === undefined) return
      const parsedBeta = Effect.runSync(parseWikiPage(betaRecord.page.content, betaPage.pageId))
      const revised = await Effect.runPromise(
        reviseWikiPage(parsedBeta, { summary: "Updated Beta summary." })
      )
      const reparsed = Effect.runSync(parseWikiPage(revised, betaPage.pageId))
      expect(reparsed.metadata["summary"]).toBe("Updated Beta summary.")

      const existingConflict = await Effect.runPromiseExit(
        wiki.create({
          path: "resources/repos/alpha/child.md",
          title: "Child",
          body: "Should conflict with existing alpha.md",
          autoCreateDirectories: true,
          authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
          commit: {
            actor: "Agent",
            origin: { kind: "agent", sessionId: "s-1", chainDepth: 0 },
            reason: "conflict check"
          }
        })
      )
      expect(Exit.isFailure(existingConflict)).toBe(true)

      const sameBatchConflict = await Effect.runPromiseExit(
        wiki.createMany({
          pages: [
            { path: "resources/repos/gamma.md", title: "Gamma", body: "Gamma page" },
            { path: "resources/repos/gamma/child.md", title: "Gamma Child", body: "Child page" }
          ],
          autoCreateDirectories: true,
          authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
          commit: {
            actor: "Agent",
            origin: { kind: "agent", sessionId: "s-1", chainDepth: 0 },
            reason: "same-batch conflict check"
          }
        })
      )
      expect(Exit.isFailure(sameBatchConflict)).toBe(true)
    })
  })
})
