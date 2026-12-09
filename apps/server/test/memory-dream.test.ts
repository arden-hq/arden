import type { ToolEntry, Toolset } from "@arden-hq/loop"
import { WIKI_PAGE_LIFECYCLE, WIKI_REPORT_FIELDS } from "@arden-hq/protocol/wiki"
import { Effect, Exit, Layer } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  memoryCaptureHandler,
  memoryDreamHandler
} from "../src/automations/handlers/system-handlers.js"
import { SYSTEM_HANDLERS } from "../src/automations/system.js"
import { MEMORY_DREAM_AUTOMATION_ID, SYSTEM_HANDLER } from "../src/persistence/automations/model.js"
import { builtInSkillByName } from "../src/skills/builtin.js"
import { GLOBAL_WIKI_LOCATION_AUTHORITY } from "../src/wiki/authority.js"
import { buildMemoryIndex } from "../src/wiki/memory-index.js"
import { formatWikiPage, parseWikiPage, reviseWikiPage } from "../src/wiki/page.js"
import { pageKindMap, pageProvenanceLabel } from "../src/wiki/provenance.js"
import { Wiki, wikiLayer } from "../src/wiki/service.js"
import { automationWikiChangeSinkLayer } from "../src/automations/wiki-change-sink.js"
import { type RunPage } from "../src/wiki/snapshot.js"
import { runPage } from "./kit.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const HASH = "0".repeat(64)

const makeRunPage = (
  path: string,
  title: string,
  body: string,
  metadata: Record<string, unknown> = {}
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
    expect(skill?.content).toContain("Phase 1: Exhaustive Inventory and Lossless Digests")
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
    const captureAdvertised = (await (memoryCaptureHandler.tools?.(base) ?? base).entries()).map(
      (entry) => entry.meta.name
    )
    const dreamAdvertised = (await (memoryDreamHandler.tools?.(base) ?? base).entries()).map(
      (entry) => entry.meta.name
    )
    expect(captureAdvertised).toEqual(["wiki_read_page"])
    expect(dreamAdvertised).toEqual(names)
  })

  it("renders frontmatter summary in Memory Index when present and falls back to title", () => {
    const pages = [
      makeRunPage("resources/repos/acme.md", "Acme", "Repo body", {
        summary: "Acme CLI release flags and test runner contract."
      }),
      makeRunPage("projects/atlas.md", "Atlas Launch", "Launch notes.")
    ]
    const built = buildMemoryIndex(pages, { maxBytes: 4_500 })
    expect(built.text).toContain(
      "- resources/repos/acme.md — Acme CLI release flags and test runner contract."
    )
    expect(built.text).toContain("- projects/atlas.md — Atlas Launch")
  })

  it("labels provenance cleanly for owner, imported, retained, and automation pages", () => {
    const active = [
      makeRunPage("projects/atlas.md", "Atlas", "Notes."),
      makeRunPage("imported/README.md", "Imported", "## Purpose\nRefs.", {
        [WIKI_REPORT_FIELDS.imported]: true
      }),
      makeRunPage("imported/spec.md", "Spec", "External."),
      makeRunPage("sources/digest.md", "Digest", "Retained report."),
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

  it("creates batches atomically with auto-scaffolded topic folders, summary updates, and safety checks", async () => {
    await withWiki(async (wiki) => {
      const created = await Effect.runPromise(
        wiki.createMany({
          pages: [
            {
              path: "resources/repos/alpha.md",
              title: "Alpha",
              summary: "Alpha build targets and lint flags.",
              aliases: ["alpha-cli"],
              body: "# Alpha\n\nRun `bun test` before releasing.\n"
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
      expect(created[0].metadata["summary"]).toBe("Alpha build targets and lint flags.")
      expect(created[0].aliases).toEqual(["alpha-cli"])

      const snapshot = await Effect.runPromise(wiki.snapshot())
      const paths = snapshot.pages.map((record) => record.resource.path)
      expect(paths).toContain("resources/README.md")
      expect(paths).toContain("resources/repos/README.md")

      const alphaRecord = snapshot.pages.find((r) => r.resource.path === "resources/repos/alpha.md")
      expect(alphaRecord).toBeDefined()
      if (alphaRecord === undefined) return
      const parsedAlpha = Effect.runSync(parseWikiPage(alphaRecord.page.content, created[0].pageId))
      const revised = await Effect.runPromise(
        reviseWikiPage(parsedAlpha, { summary: "Updated Alpha summary." })
      )
      const reparsed = Effect.runSync(parseWikiPage(revised, created[0].pageId))
      expect(reparsed.metadata["summary"]).toBe("Updated Alpha summary.")

      const conflict = await Effect.runPromiseExit(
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
      expect(Exit.isFailure(conflict)).toBe(true)
    })
  })
})
