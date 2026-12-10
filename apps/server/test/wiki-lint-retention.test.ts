import { WIKI_REPORT_FIELDS } from "@arden-hq/protocol/wiki"
import { DatabaseSync } from "node:sqlite"
import { mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer } from "effect"
import { describe, expect, it } from "vitest"
import {
  memoryCaptureHandler,
  wikiMaintenanceHandler
} from "../src/automations/handlers/system-handlers.js"
import { ACTOR } from "../src/execution/authority.js"
import { KNOWLEDGE_PAGE_HARD_CHARS, KNOWLEDGE_PAGE_SOFT_CHARS } from "../src/memory/core-memory.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { WikiReadStore } from "../src/persistence/wiki-reads/store.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import { toolRunsUnattended } from "../src/tools/tool-scopes.js"
import { automationOrigin } from "../src/wiki/origin.js"
import { GLOBAL_WIKI_LOCATION_AUTHORITY } from "../src/wiki/authority.js"
import { commitWiki, createPage, updatePage } from "../src/wiki/commit.js"
import { publishReport } from "../src/wiki/commit-write-types.js"
import { parseFolderRetention, renderWikiHygieneBrief, scanWikiHygiene } from "../src/wiki/lint.js"
import { makeWikiMaintenanceMethods } from "../src/wiki/maintenance.js"
import { formatActivePage, formatWikiPage, parseWikiPage } from "../src/wiki/page.js"
import { loadSnapshot } from "../src/wiki/snapshot.js"
import { managedFileRepositoryNodeLayer, ManagedFileRepository } from "@arden-hq/revisions/effect"
import {
  sqlitePersistenceLayer,
  withTempDatabase,
  withTestSqlClient
} from "./fixtures/temp-database.js"
import { runPage } from "./kit.js"

const HASH = "0".repeat(64)
const EMAIL_PRODUCER = "auto-email-digest"
const PINNED_NOW = new Date("2026-12-06T00:00:00.000Z")

const makeRecord = (
  path: string,
  title: string,
  body: string,
  metadata: Record<string, unknown> = {}
) => {
  const pageId = `id:${path}`
  const text = formatWikiPage({
    pageId,
    title,
    aliases: [],
    lifecycle: "active",
    redirectTo: null,
    metadata,
    body
  })
  return runPage({
    resource: { resourceId: pageId, path, blobId: HASH, state: "active", versionId: HASH },
    page: Effect.runSync(parseWikiPage(text, pageId))
  })
}

const withRepo = async <A>(run: (root: string) => Promise<A>): Promise<A> => {
  const root = await mkdtemp(join(tmpdir(), "arden-wiki-lint-"))
  try {
    return await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

describe("Wave 4 wiki lint, retention, caps, and read telemetry", () => {
  it("requires explicit frontmatter opt-in for retention and dedup and ignores prose", () => {
    const fm = makeRecord("sources/email/README.md", "Email", "## Retention\nIgnore prose.", {
      retention_days: 30,
      max_pages: 45,
      dedup_per_day: true
    })
    expect(parseFolderRetention(fm)).toEqual({
      retentionDays: 30,
      maxPages: 45,
      dedupPerDay: true
    })

    const negatedProse = makeRecord(
      "sources/feed/README.md",
      "Feed",
      "## Purpose\nDaily feed.\n\n## Retention\nDo not expire after 1 day. Keep at least 20 pages forever."
    )
    expect(parseFolderRetention(negatedProse)).toEqual({
      dedupPerDay: false
    })
  })

  it("uses 4-gram shingles, producer ownership, inbound-link and Space guards, and real read/change timestamps", () => {
    const sharedDigest =
      "Inbox summary covering quarterly billing invoice approval, visa attorney document review, " +
      "calendar invite for Monday architecture sync, and cloud cost report from finance team."
    const producerMeta = { [WIKI_REPORT_FIELDS.automationId]: EMAIL_PRODUCER }
    const emailReadme = makeRecord(
      "sources/email/README.md",
      "Email",
      "## Purpose\nEmail snapshots.\n## Producers\nEmail automation.\n## Consumers\nChat.\n## Boundaries\nDerived.\n## Retention\nKeep 30 days.\n## Records\nYYYY-MM-DD-HHMM.md",
      {
        [WIKI_REPORT_FIELDS.automationId]: EMAIL_PRODUCER,
        retention_days: 30,
        dedup_per_day: true
      }
    )
    const olderEmail = makeRecord(
      "sources/email/2026-12-05-0900.md",
      "Email 09:00",
      `${sharedDigest} Morning check.`,
      producerMeta
    )
    const newerEmail = makeRecord(
      "sources/email/2026-12-05-1700.md",
      "Email 17:00",
      `${sharedDigest} Morning check. Added evening confirmation from Alex about Thursday flight.`,
      producerMeta
    )
    const handwrittenInEmail = makeRecord(
      "sources/email/2025-01-01-personal.md",
      "Personal note",
      "Handwritten user note inside email folder should never be auto-archived."
    )
    const linkedOldEmail = makeRecord(
      "sources/email/2025-02-01-linked.md",
      "Linked old email",
      "Old automation email referenced from a knowledge page.",
      producerMeta
    )
    const memoryHrefOldEmail = makeRecord(
      "sources/email/2025-02-02-href.md",
      "Href linked old email",
      "Old automation email cited via arden:memory link.",
      producerMeta
    )
    const expiredEmail = makeRecord(
      "sources/email/2026-10-01-1200.md",
      "Old email",
      "Old October digest that is past the 30-day retention window.",
      producerMeta
    )
    const sharedBoardPrefix =
      "Quarterly executive committee review covering regional expansion milestones, security audit readiness, " +
      "infrastructure capacity budgets, vendor compliance signoffs, and customer migration schedules."
    const flippedA = makeRecord(
      "sources/email/2026-12-04-0900.md",
      "Decision 09",
      `${sharedBoardPrefix} Board approved launch.`,
      producerMeta
    )
    const flippedB = makeRecord(
      "sources/email/2026-12-04-1700.md",
      "Decision 17",
      `${sharedBoardPrefix} Board rejected launch.`,
      producerMeta
    )
    const oversized = makeRecord(
      "projects/monolith.md",
      "Monolith",
      "Detailed specification paragraph. ".repeat(600)
    )
    const stub = makeRecord("projects/empty-idea.md", "Empty Idea", "# Empty Idea\n\nTBD")
    const spaceStub = makeRecord("spaces/work.md", "Work Space", "# Work\n\nNew")
    const broken = makeRecord(
      "projects/index-note.md",
      "Index Note",
      "Links to [[projects/monolith.md|Monolith]], [[sources/email/2025-02-01-linked.md|Linked]], [Href](arden:memory/sources/email/2025-02-02-href.md), and [[projects/does-not-exist.md|Missing]] with enough context to avoid stub."
    )
    const coldUnread = makeRecord(
      "projects/old-plan.md",
      "Old Plan",
      "Detailed old migration plan written months ago covering database sharding, cutover windows, rollback steps, and legacy infrastructure that has never been opened since September."
    )
    const freshUnread = makeRecord(
      "projects/new-plan.md",
      "New Plan",
      "Detailed brand-new quarterly architecture plan written yesterday covering telemetry ingestion, regional failover drills, and latency budgets so it must not be flagged as a cold page yet."
    )
    const dormantPages = Array.from({ length: 22 }, (_, i) =>
      makeRecord(
        `sources/legacy/2026-09-${String(i + 1).padStart(2, "0")}.md`,
        `Legacy ${i}`,
        `Legacy feed entry number ${i} with unique content token_${i}.`
      )
    )

    const allPages = [
      emailReadme,
      olderEmail,
      newerEmail,
      handwrittenInEmail,
      linkedOldEmail,
      memoryHrefOldEmail,
      expiredEmail,
      flippedA,
      flippedB,
      oversized,
      stub,
      spaceStub,
      broken,
      coldUnread,
      freshUnread,
      ...dormantPages
    ]

    const readStats = new Map(
      Array.from({ length: 5 }, (_, i) => [
        `read-seed-${i}`,
        { pageId: `read-seed-${i}`, readCount: 2, lastReadAt: "2026-12-05T00:00:00.000Z" }
      ])
    )
    const lastChangedAt = new Map<string, string>([
      [olderEmail.page.pageId, "2026-12-05T09:00:00.000Z"],
      [newerEmail.page.pageId, "2026-12-05T17:00:00.000Z"],
      [coldUnread.page.pageId, "2026-09-10T00:00:00.000Z"],
      [freshUnread.page.pageId, "2026-12-05T12:00:00.000Z"]
    ])

    const report = scanWikiHygiene(
      { head: HASH, pages: allPages, wholeSet: allPages },
      {
        now: PINNED_NOW,
        readStats,
        telemetrySince: "2026-10-01T00:00:00.000Z",
        lastChangedAt,
        spacePageIds: new Set([spaceStub.page.pageId])
      }
    )

    const dayOneReport = scanWikiHygiene(
      { head: HASH, pages: allPages, wholeSet: allPages },
      {
        now: PINNED_NOW,
        readStats,
        telemetrySince: "2026-12-05T00:00:00.000Z",
        lastChangedAt,
        spacePageIds: new Set([spaceStub.page.pageId])
      }
    )
    expect(dayOneReport.coldPages).toEqual([])

    expect(report.isClean).toBe(false)
    expect(report.actionableFingerprint).not.toBeNull()
    expect(report.intradayDuplicates.map((d) => d.path)).toEqual([
      "sources/email/2026-12-05-0900.md"
    ])
    expect(report.retentionExpired.map((e) => e.path)).toEqual(["sources/email/2026-10-01-1200.md"])
    expect(report.oversized.map((o) => o.path)).toEqual(["projects/monolith.md"])
    expect(report.stubs.map((s) => s.path)).toEqual(["projects/empty-idea.md"])
    expect(report.coldPages.map((c) => c.path)).toEqual(["projects/old-plan.md"])
    expect(report.brokenLinks).toEqual([
      {
        pageId: "id:projects/index-note.md",
        path: "projects/index-note.md",
        target: "projects/does-not-exist.md"
      }
    ])
    expect(report.dormantRecordFolders).toEqual([
      { directory: "sources/legacy", pages: 22, latestDay: "2026-09-22", daysIdle: 75 }
    ])

    const brief = renderWikiHygieneBrief(report)
    expect(brief).toContain("Oversized pages (1 over 16000 chars")
    expect(brief).toContain("projects/monolith.md")
    expect(brief).toContain("projects/empty-idea.md")
    expect(brief).toContain("projects/does-not-exist.md")
    expect(brief).toContain("projects/old-plan.md")
    expect(brief).toContain("informational for the user")
  })

  it("enforces hard 28K cap on knowledge pages while grandfathering shrinking edits and records", async () => {
    await withRepo(async (root) => {
      await withTempDatabase(
        Effect.gen(function* () {
          const spaces = yield* SpaceStore
          const repo = yield* ManagedFileRepository
          const point = { repository: repo, spaces }
          const readmeId = "dir-projects"
          const dirCommit = yield* commitWiki(
            point,
            {
              actor: "owner",
              origin: { kind: "user", via: "desktop" },
              authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
              reason: "Create projects dir",
              expectedRevision: null
            },
            [
              createPage(
                readmeId,
                "projects/README.md",
                formatActivePage({ pageId: readmeId, title: "Projects", body: "Projects." })
              )
            ]
          )

          const tooBig = "x".repeat(KNOWLEDGE_PAGE_HARD_CHARS + 500)
          const refused = yield* Effect.exit(
            commitWiki(
              point,
              {
                actor: "owner",
                origin: { kind: "user", via: "desktop" },
                authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
                reason: "Attempt oversized page",
                expectedRevision: dirCommit.commit.commitId
              },
              [
                createPage(
                  "big-1",
                  "projects/big.md",
                  formatActivePage({ pageId: "big-1", title: "Big", body: tooBig })
                )
              ]
            )
          )
          expect(Exit.isFailure(refused)).toBe(true)

          const grandfathered = yield* commitWiki(
            point,
            {
              actor: "user:external",
              origin: { kind: "user", via: "filesystem" },
              authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
              reason: "External oversized page",
              expectedRevision: dirCommit.commit.commitId
            },
            [
              createPage(
                "big-2",
                "projects/legacy.md",
                formatActivePage({ pageId: "big-2", title: "Legacy", body: tooBig })
              )
            ]
          )
          const version = yield* repo.get("big-2")
          if (version === null) throw new Error("Missing grandfathered page")

          const shrunk = "x".repeat(KNOWLEDGE_PAGE_HARD_CHARS + 100)
          const shrinkOk = yield* Effect.exit(
            commitWiki(
              point,
              {
                actor: "owner",
                origin: { kind: "user", via: "desktop" },
                authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
                reason: "Shrink grandfathered page",
                expectedRevision: grandfathered.commit.commitId
              },
              [
                updatePage(
                  version,
                  formatActivePage({ pageId: "big-2", title: "Legacy", body: shrunk })
                )
              ]
            )
          )
          expect(Exit.isSuccess(shrinkOk)).toBe(true)
        }).pipe(
          Effect.provide(
            managedFileRepositoryNodeLayer({
              workingRoot: join(root, "pages"),
              historyRoot: join(root, "history")
            })
          )
        )
      )
    })
  })

  it("records wiki page reads, sweeps opt-in retention with pinned clock, and suppresses repeated hygiene reviews via defect fingerprint", async () => {
    await withRepo(async (root) => {
      await withTempDatabase(
        Effect.gen(function* () {
          const spaces = yield* SpaceStore
          const reads = yield* WikiReadStore
          const repo = yield* ManagedFileRepository
          const point = { repository: repo, spaces }

          yield* reads.recordRead("p1")
          yield* reads.recordRead("p1")
          yield* reads.recordRead("p2")
          const stats = yield* reads.listAll()
          expect(stats.get("p1")?.readCount).toBe(2)
          expect(stats.get("p2")?.readCount).toBe(1)

          const digest =
            "Daily digest of engineering updates, deployment metrics, customer support tickets, and hiring pipeline status."
          const producerMeta = { [WIKI_REPORT_FIELDS.automationId]: EMAIL_PRODUCER }
          const seededBase = yield* commitWiki(
            point,
            {
              actor: "owner",
              origin: { kind: "user", via: "desktop" },
              authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
              reason: "Seed folders and owner pages",
              expectedRevision: null
            },
            [
              createPage(
                "r-email",
                "sources/email/README.md",
                formatActivePage({
                  pageId: "r-email",
                  title: "Email",
                  metadata: {
                    [WIKI_REPORT_FIELDS.automationId]: EMAIL_PRODUCER,
                    retention_days: 30,
                    dedup_per_day: true
                  },
                  body: "## Purpose\nEmail snapshots.\n## Producers\nEmail automation.\n## Consumers\nChat.\n## Boundaries\nDerived.\n## Retention\nKeep for 30 days.\n## Records\nYYYY-MM-DD-HHMM.md"
                })
              ),
              createPage(
                "e-hand",
                "sources/email/2025-01-02-handwritten.md",
                formatActivePage({
                  pageId: "e-hand",
                  title: "Handwritten",
                  body: "User handwritten note must survive retention sweep."
                })
              ),
              createPage(
                "p-dir",
                "projects/README.md",
                formatActivePage({ pageId: "p-dir", title: "Projects", body: "Projects." })
              ),
              createPage(
                "p-stub",
                "projects/tiny.md",
                formatActivePage({ pageId: "p-stub", title: "Tiny", body: "TBD" })
              )
            ]
          )

          const seeded = yield* commitWiki(
            point,
            {
              actor: `Automation ${EMAIL_PRODUCER}`,
              origin: automationOrigin(EMAIL_PRODUCER),
              authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
              reason: "Publish email snapshots",
              expectedRevision: seededBase.commit.commitId
            },
            [
              publishReport(
                { resourceId: "e-am", path: "sources/email/2026-12-05-0900.md" },
                formatActivePage({
                  pageId: "e-am",
                  title: "AM",
                  metadata: producerMeta,
                  body: `${digest} Morning.`
                })
              ),
              publishReport(
                { resourceId: "e-pm", path: "sources/email/2026-12-05-1700.md" },
                formatActivePage({
                  pageId: "e-pm",
                  title: "PM",
                  metadata: producerMeta,
                  body: `${digest} Morning. Evening update added.`
                })
              ),
              publishReport(
                { resourceId: "e-old", path: "sources/email/2025-01-01-0900.md" },
                formatActivePage({
                  pageId: "e-old",
                  title: "Old",
                  metadata: producerMeta,
                  body: "Ancient snapshot."
                })
              ),
              publishReport(
                { resourceId: "e-rescued", path: "sources/email/2025-01-03-rescued.md" },
                formatActivePage({
                  pageId: "e-rescued",
                  title: "Rescued",
                  metadata: producerMeta,
                  body: "Old snapshot later edited by owner."
                })
              )
            ]
          )

          const rescuedVersion = yield* repo.get("e-rescued")
          if (rescuedVersion === null) throw new Error("Missing rescued page")
          const ownerEditCommit = yield* commitWiki(
            point,
            {
              actor: "owner",
              origin: { kind: "user", via: "desktop" },
              authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
              reason: "Owner keeps rescued report",
              expectedRevision: seeded.commit.commitId
            },
            [
              updatePage(
                rescuedVersion,
                formatActivePage({
                  pageId: "e-rescued",
                  title: "Rescued",
                  metadata: producerMeta,
                  body: "Old snapshot later edited by owner with critical note."
                })
              )
            ]
          )

          const maintenance = makeWikiMaintenanceMethods(repo, {
            commitPoint: point,
            wikiReads: reads,
            spaces
          })
          const prepared = yield* maintenance.prepare({
            processedHead: ownerEditCommit.commit.commitId,
            sweepRetention: true,
            includeHygiene: true,
            now: PINNED_NOW
          })
          expect(prepared.kind).toBe("advance")

          const snap = yield* loadSnapshot(repo, "list")
          const activePaths = snap.pages
            .filter((p) => p.resource.state === "active")
            .map((p) => p.resource.path)
            .sort()
          expect(activePaths).toEqual([
            "projects/README.md",
            "projects/tiny.md",
            "sources/email/2025-01-02-handwritten.md",
            "sources/email/2025-01-03-rescued.md",
            "sources/email/2026-12-05-1700.md",
            "sources/email/README.md"
          ])

          const firstHygiene = yield* maintenance.prepare({
            processedHead: snap.head,
            sweepRetention: false,
            includeHygiene: true,
            lastHygieneFingerprint: null,
            now: PINNED_NOW
          })
          expect(firstHygiene.kind).toBe("review")
          if (firstHygiene.kind !== "review") throw new Error("Expected hygiene review")
          expect(firstHygiene.hygieneFingerprint).toBeTruthy()

          const repeatedHygiene = yield* maintenance.prepare({
            processedHead: snap.head,
            sweepRetention: false,
            includeHygiene: true,
            lastHygieneFingerprint: firstHygiene.hygieneFingerprint ?? null,
            now: PINNED_NOW
          })
          expect(repeatedHygiene.kind).toBe("idle")
        }).pipe(
          Effect.provide(
            managedFileRepositoryNodeLayer({
              workingRoot: join(root, "pages"),
              historyRoot: join(root, "history")
            })
          )
        )
      )
    })
  })

  it("coalesces wiki_maintenance cadence, blocks unattended wiki_archive_page in owner chats, and refuses to unlink unrelated search.sqlite", async () => {
    expect(wikiMaintenanceHandler.spec.cooldownMinutes).toBe(360)
    expect(wikiMaintenanceHandler.spec.triggers.some((t) => t.type === "time")).toBe(true)
    const names = ["wiki_read_page", "wiki_archive_page", "wiki_merge_page"]
    const toolset = {
      entries: () => names.map((name) => ({ description: name, parameters: {}, meta: { name } })),
      loadedNames: () => new Set(names),
      load: () => undefined,
      execute: () => ({ content: "ok", preview: "ok" })
    }
    const captureNames = (await (memoryCaptureHandler.tools?.(toolset) ?? toolset).entries()).map(
      (e) => e.meta.name
    )
    expect(captureNames).toEqual(["wiki_read_page"])
    expect(KNOWLEDGE_PAGE_SOFT_CHARS).toBe(16_000)

    expect(toolRunsUnattended({ meta: { unattended_scope: "memory_capture" } }, ["all"])).toBe(
      false
    )
    expect(
      toolRunsUnattended({ meta: { unattended_scope: "memory_capture" } }, ["memory_capture"])
    ).toBe(true)
    expect(ACTOR.person).toBe("person")

    await withRepo(async (root) => {
      const mainDb = join(root, "arden.db")
      const mixedDb = join(root, "search.sqlite")
      const db = new DatabaseSync(mixedDb)
      db.exec("CREATE TABLE search_meta (k TEXT PRIMARY KEY)")
      db.exec("CREATE TABLE family_notes (id INTEGER PRIMARY KEY, title TEXT)")
      db.close()

      await Effect.runPromise(
        Effect.void.pipe(
          Effect.provide(
            sqlitePersistenceLayer({ dataDir: root, filename: mainDb }).pipe(
              Layer.provide(PersistenceWriteQueue.layer),
              withTestSqlClient(mainDb)
            )
          )
        )
      )

      const surviving = await stat(mixedDb)
      expect(surviving.isFile()).toBe(true)
    })

    await withRepo(async (root) => {
      const mainDb = join(root, "arden.db")
      const v5SearchDb = join(root, "search.sqlite")
      const db = new DatabaseSync(v5SearchDb)
      db.exec("CREATE TABLE wiki_embedding_indexes (index_version TEXT PRIMARY KEY)")
      db.exec("CREATE TABLE wiki_embedding_pages (index_version TEXT, page_id TEXT)")
      db.exec("CREATE TABLE wiki_embedding_chunks (index_version TEXT, page_id TEXT)")
      db.close()

      await Effect.runPromise(
        Effect.void.pipe(
          Effect.provide(
            sqlitePersistenceLayer({ dataDir: root, filename: mainDb }).pipe(
              Layer.provide(PersistenceWriteQueue.layer),
              withTestSqlClient(mainDb)
            )
          )
        )
      )

      const existsAfter = await stat(v5SearchDb).catch(() => null)
      expect(existsAfter).toBeNull()
    })
  })

  it("archives stale zero-inbound redirect tombstones via sweepRetention while keeping referenced and recent redirects", async () => {
    await withRepo(async (root) => {
      const repoLayer = managedFileRepositoryNodeLayer({
        workingRoot: join(root, "pages"),
        historyRoot: join(root, "history")
      })
      const program = Effect.scoped(
        Effect.gen(function* () {
          const repository = yield* ManagedFileRepository
          const spaces = yield* SpaceStore
          const point = { repository, spaces }

          const targetContent = formatActivePage({
            pageId: "target-page",
            title: "Target Page",
            body: "## Summary\nConsolidated project knowledge."
          })
          const linkerContent = formatActivePage({
            pageId: "linker-page",
            title: "Linker Page",
            body: "Still points to [[legacy/linked-old.md]]."
          })
          const staleRedirectContent = formatWikiPage({
            pageId: "stale-redirect",
            title: "Stale Redirect",
            aliases: [],
            lifecycle: "redirect",
            redirectTo: "target-page",
            metadata: {},
            body: ""
          })
          const freshRedirectContent = formatWikiPage({
            pageId: "fresh-redirect",
            title: "Fresh Redirect",
            aliases: [],
            lifecycle: "redirect",
            redirectTo: "target-page",
            metadata: {},
            body: ""
          })
          const linkedRedirectContent = formatWikiPage({
            pageId: "linked-redirect",
            title: "Linked Redirect",
            aliases: [],
            lifecycle: "redirect",
            redirectTo: "target-page",
            metadata: {},
            body: ""
          })

          yield* commitWiki(
            point,
            {
              actor: "owner",
              origin: { kind: "user", via: "desktop" },
              authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
              reason: "seed target and redirects",
              expectedRevision: null
            },
            [
              createPage("target-page", "projects/target.md", targetContent),
              createPage("linker-page", "projects/linker.md", linkerContent),
              createPage("stale-redirect", "legacy/stale-old.md", staleRedirectContent),
              createPage("fresh-redirect", "legacy/fresh-old.md", freshRedirectContent),
              createPage("linked-redirect", "legacy/linked-old.md", linkedRedirectContent)
            ]
          )

          const times = new Map([
            [
              "stale-redirect",
              { createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z" }
            ],
            [
              "fresh-redirect",
              { createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" }
            ],
            [
              "linked-redirect",
              { createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z" }
            ]
          ])
          const maintenance = makeWikiMaintenanceMethods(repository, {
            commitPoint: point,
            pageTimes: () => Effect.succeed(times),
            spaces
          })
          const swept = yield* maintenance.sweepRetention(PINNED_NOW)
          const afterHead = yield* repository.currentRevision
          const afterSnapshot = yield* loadSnapshot(repository, "list", undefined, {
            at: afterHead ?? undefined
          })
          return {
            archived: swept.archived,
            paths: afterSnapshot.pages.map((r) => r.resource.path).sort()
          }
        })
      ).pipe(Effect.provide(repoLayer))

      const result = await withTempDatabase(program)
      expect(result.archived).toBe(1)
      expect(result.paths).toEqual([
        "legacy/fresh-old.md",
        "legacy/linked-old.md",
        "projects/linker.md",
        "projects/target.md"
      ])
    })
  })
})
