import { ManagedFileRepository, managedFileRepositoryNodeLayer } from "@arden-hq/revisions/effect"
import { WIKI_PAGE_LIST, WIKI_REPORT_FIELDS } from "@arden-hq/protocol/wiki"
import { Effect, Exit } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

import type { SpaceStore } from "../src/persistence/spaces/store.js"
import { GLOBAL_WIKI_LOCATION_AUTHORITY } from "../src/wiki/authority.js"
import { archivePage, commitWiki, createPage } from "../src/wiki/commit.js"
import { publishReport } from "../src/wiki/commit-write-types.js"
import { makeWikiListingMethods } from "../src/wiki/listing.js"
import { makeWikiMaintenanceMethods } from "../src/wiki/maintenance.js"
import { automationOrigin, ownerInApp, upkeepOrigin } from "../src/wiki/origin.js"
import { formatActivePage, formatRedirectPage } from "../src/wiki/page.js"
import { makeWikiChanges, makeWikiMutationMethods } from "../src/wiki/page-change.js"
import { makeWikiRenameMethods } from "../src/wiki/rename.js"
import { loadSnapshot } from "../src/wiki/snapshot.js"
import { ownerEdit, withWikiRepository, withoutSpaces } from "./fixtures/wiki-repository.js"
import { partialService } from "./kit.js"

const EMAIL_PRODUCER = "auto-email-digest"
const PINNED_NOW = new Date("2026-12-06T00:00:00.000Z")

const withTempRoot = async <A>(run: (root: string) => Promise<A>): Promise<A> => {
  const root = await mkdtemp(join(tmpdir(), "arden-wiki-archive-redirects-"))
  try {
    return await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

describe("wiki archive with redirects", () => {
  it("archives a moved page alongside its redirect and restores cleanly via restoreArchived", async () => {
    await withWikiRepository(async ({ repository, wiki, save }) => {
      await save({
        pageId: "dir-topics",
        path: "topics/README.md",
        body: "Topics.\n",
        origin: ownerEdit
      })
      await save({
        pageId: "note-1",
        path: "topics/old-plan.md",
        body: "Original plan body.\n",
        origin: ownerEdit
      })

      const beforeRename = await Effect.runPromise(wiki.read("note-1"))
      await Effect.runPromise(
        wiki.rename({
          pageId: beforeRename.pageId,
          newPath: "topics/new-plan.md",
          newTitle: "New Plan",
          expectedVersion: beforeRename.version,
          expectedHead: beforeRename.repositoryHead,
          authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
          commit: ownerInApp("move plan")
        })
      )

      const movedSnapshot = await Effect.runPromise(loadSnapshot(repository, "list"))
      const redirect = movedSnapshot.wholeSet.find((r) => r.resource.path === "topics/old-plan.md")
      expect(redirect?.page.lifecycle).toBe("redirect")
      expect(redirect?.page.redirectTo).toBe("note-1")
      if (redirect === undefined) throw new Error("Expected redirect record")

      const moved = await Effect.runPromise(wiki.read("note-1"))
      const archived = await Effect.runPromise(
        wiki.archive({
          pageId: moved.pageId,
          expectedVersion: moved.version,
          expectedHead: moved.repositoryHead,
          authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
          commit: ownerInApp("archive moved plan")
        })
      )
      expect(archived.pageId).toBe("note-1")
      expect(archived.path).toBe("topics/new-plan.md")
      expect(archived.resourceState).toBe("archived")

      const afterArchive = await Effect.runPromise(loadSnapshot(repository, "list"))
      expect(afterArchive.wholeSet.map((r) => r.resource.path)).toEqual(["topics/README.md"])

      const allResources = await Effect.runPromise(
        repository.listResources({ includeArchived: true })
      )
      const archivedIds = allResources
        .filter((r) => r.state === "archived")
        .map((r) => r.resourceId)
        .sort()
      expect(archivedIds).toEqual(["note-1", redirect.page.pageId].sort())

      const listedArchived = await Effect.runPromise(wiki.listArchived())
      expect(listedArchived.kind).toBe(WIKI_PAGE_LIST.snapshot)
      if (listedArchived.kind !== WIKI_PAGE_LIST.snapshot) return
      expect(listedArchived.pages.map((p) => p.pageId)).toEqual(["note-1"])

      const restored = await Effect.runPromise(
        wiki.restoreArchived({
          pageId: archived.pageId,
          expectedVersion: archived.version,
          expectedHead: archived.repositoryHead,
          authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
          commit: ownerInApp("restore moved plan")
        })
      )
      expect(restored.pageId).toBe("note-1")
      expect(restored.path).toBe("topics/new-plan.md")
      expect(restored.resourceState).toBe("active")

      const afterRestore = await Effect.runPromise(loadSnapshot(repository, "list"))
      expect(afterRestore.wholeSet.map((r) => r.resource.path).sort()).toEqual([
        "topics/README.md",
        "topics/new-plan.md",
        "topics/old-plan.md"
      ])
      const remainingArchived = await Effect.runPromise(wiki.listArchived())
      expect(
        remainingArchived.kind === WIKI_PAGE_LIST.snapshot ? remainingArchived.pages : []
      ).toEqual([])
    })
  })

  it("archives chained redirects and rename redirects atomically in one commit", async () => {
    await withWikiRepository(async ({ repository, wiki, save }) => {
      await save({
        pageId: "dir-topics",
        path: "topics/README.md",
        body: "Topics.\n",
        origin: ownerEdit
      })
      await save({ pageId: "p-a", path: "topics/a.md", body: "Alpha.\n", origin: ownerEdit })
      await save({ pageId: "p-b", path: "topics/b.md", body: "Beta.\n", origin: ownerEdit })
      await save({ pageId: "p-c", path: "topics/c.md", body: "Gamma.\n", origin: ownerEdit })

      const a = await Effect.runPromise(wiki.read("p-a"))
      await Effect.runPromise(
        wiki.mergeInto({
          pageId: a.pageId,
          targetPageId: "p-b",
          expectedVersion: a.version,
          expectedHead: a.repositoryHead,
          authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
          commit: ownerInApp("merge a into b")
        })
      )

      const b = await Effect.runPromise(wiki.read("p-b"))
      await Effect.runPromise(
        wiki.mergeInto({
          pageId: b.pageId,
          targetPageId: "p-c",
          expectedVersion: b.version,
          expectedHead: b.repositoryHead,
          authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
          commit: ownerInApp("merge b into c")
        })
      )

      const cBefore = await Effect.runPromise(wiki.read("p-c"))
      await Effect.runPromise(
        wiki.rename({
          pageId: cBefore.pageId,
          newPath: "topics/c-final.md",
          newTitle: "Gamma Final",
          expectedVersion: cBefore.version,
          expectedHead: cBefore.repositoryHead,
          authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
          commit: ownerInApp("rename c")
        })
      )

      const beforeArchive = await Effect.runPromise(loadSnapshot(repository, "list"))
      const renameRedirect = beforeArchive.wholeSet.find((r) => r.resource.path === "topics/c.md")
      if (renameRedirect === undefined) throw new Error("Expected rename redirect")

      const cFinal = await Effect.runPromise(wiki.read("p-c"))
      const archived = await Effect.runPromise(
        wiki.archive({
          pageId: cFinal.pageId,
          expectedVersion: cFinal.version,
          expectedHead: cFinal.repositoryHead,
          authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
          commit: ownerInApp("archive chained target")
        })
      )

      const commit = await Effect.runPromise(repository.inspectCommit(archived.repositoryHead))
      expect(commit.changes.map((ch) => [ch.action, ch.after?.resourceId]).sort()).toEqual(
        [
          ["archive", "p-a"],
          ["archive", "p-b"],
          ["archive", "p-c"],
          ["archive", renameRedirect.page.pageId]
        ].sort()
      )

      const afterArchive = await Effect.runPromise(loadSnapshot(repository, "list"))
      expect(afterArchive.wholeSet.map((r) => r.resource.path)).toEqual(["topics/README.md"])

      const restoredC = await Effect.runPromise(
        wiki.restoreArchived({
          pageId: "p-c",
          expectedVersion: archived.version,
          expectedHead: archived.repositoryHead,
          authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
          commit: ownerInApp("restore chained target")
        })
      )
      const afterRestore = await Effect.runPromise(loadSnapshot(repository, "list"))
      expect(afterRestore.wholeSet.map((r) => r.resource.path).sort()).toEqual([
        "topics/README.md",
        "topics/a.md",
        "topics/b.md",
        "topics/c-final.md",
        "topics/c.md"
      ])

      const aHistory = await Effect.runPromise(wiki.history("p-a", { limit: 10 }))
      const aActiveCommit = aHistory.commits.find((entry) => entry.restorable.includes("after"))
      if (aActiveCommit === undefined)
        throw new Error("Expected restorable pre-merge version of p-a")
      const aNow = await Effect.runPromise(wiki.read("p-a"))
      const unmergedA = await Effect.runPromise(
        wiki.restore({
          pageId: "p-a",
          version: { commitId: aActiveCommit.commitId, side: "after" },
          expectedVersion: aNow.version,
          expectedHead: restoredC.repositoryHead,
          authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
          commit: ownerInApp("unmerge p-a after target restore")
        })
      )
      expect(unmergedA.lifecycle).toEqual({ kind: "active" })
      expect(unmergedA.content).toContain("Alpha.")
    })
  })

  it("retires incoming redirects during sweepRetention when archiving expired record pages", async () => {
    await withTempRoot(async (root) => {
      await Effect.runPromise(
        Effect.gen(function* () {
          const repository = yield* ManagedFileRepository
          const spaces = partialService<SpaceStore["Service"]>("SpaceStore", {
            activeBindings: () => Effect.succeed([]),
            get: () => Effect.succeed(null)
          })
          const point = { repository, spaces }
          const producerMeta = { [WIKI_REPORT_FIELDS.automationId]: EMAIL_PRODUCER }

          const seededBase = yield* commitWiki(
            point,
            {
              actor: "owner",
              origin: { kind: "user", via: "desktop" },
              authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
              reason: "Seed email folder",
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
                    retention_days: 30
                  },
                  body: "## Purpose\nEmail snapshots.\n## Producers\nEmail automation.\n## Consumers\nChat.\n## Boundaries\nDerived.\n## Retention\nKeep for 30 days.\n## Records\nYYYY-MM-DD-HHMM.md"
                })
              ),
              createPage(
                "r-topics",
                "topics/README.md",
                formatActivePage({ pageId: "r-topics", title: "Topics", body: "Topics." })
              )
            ]
          )

          const published = yield* commitWiki(
            point,
            {
              actor: `Automation ${EMAIL_PRODUCER}`,
              origin: automationOrigin(EMAIL_PRODUCER),
              authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
              reason: "Publish expired reports",
              expectedRevision: seededBase.commit.commitId
            },
            [
              publishReport(
                { resourceId: "e-expired", path: "sources/email/2025-01-01-0900.md" },
                formatActivePage({
                  pageId: "e-expired",
                  title: "Expired",
                  metadata: producerMeta,
                  body: "Old unlinked snapshot."
                })
              ),
              publishReport(
                { resourceId: "e-linked", path: "sources/email/2025-01-02-0900.md" },
                formatActivePage({
                  pageId: "e-linked",
                  title: "Linked",
                  metadata: producerMeta,
                  body: "Old snapshot still referenced through a redirect."
                })
              )
            ]
          )

          yield* commitWiki(
            point,
            {
              actor: "system",
              origin: { kind: "system", name: "memory.content-step.test" },
              authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
              reason: "Add redirects and inbound reference",
              expectedRevision: published.commit.commitId
            },
            [
              createPage(
                "wiki-redirect:expired-old",
                "sources/email/2025-01-01-old.md",
                formatRedirectPage({
                  pageId: "wiki-redirect:expired-old",
                  title: "Expired Old",
                  redirectTo: "e-expired"
                })
              ),
              createPage(
                "wiki-redirect:linked-old",
                "sources/email/2025-01-02-old.md",
                formatRedirectPage({
                  pageId: "wiki-redirect:linked-old",
                  title: "Linked Old",
                  redirectTo: "e-linked"
                })
              ),
              createPage(
                "topic-ref",
                "topics/ref.md",
                formatActivePage({
                  pageId: "topic-ref",
                  title: "Ref",
                  body: "See arden:memory/sources/email/2025-01-02-old.md for context."
                })
              )
            ]
          )

          const maintenance = makeWikiMaintenanceMethods(repository, {
            commitPoint: point,
            spaces
          })
          const swept = yield* maintenance.sweepRetention(PINNED_NOW)
          expect(swept.archived).toBe(1)

          const snap = yield* loadSnapshot(repository, "list")
          expect(snap.wholeSet.map((r) => r.resource.path).sort()).toEqual([
            "sources/email/2025-01-02-0900.md",
            "sources/email/2025-01-02-old.md",
            "sources/email/README.md",
            "topics/README.md",
            "topics/ref.md"
          ])

          const allResources = yield* repository.listResources({ includeArchived: true })
          expect(
            allResources
              .filter((r) => r.state === "archived")
              .map((r) => r.resourceId)
              .sort()
          ).toEqual(["e-expired", "wiki-redirect:expired-old"])
        }).pipe(
          Effect.scoped,
          Effect.provide(managedFileRepositoryNodeLayer({ workingRoot: root }))
        )
      )
    })
  })

  it("still rejects direct commits that leave dangling redirects or archive redirects alone", async () => {
    await withWikiRepository(async ({ repository, wiki, save }) => {
      await save({
        pageId: "dir-topics",
        path: "topics/README.md",
        body: "Topics.\n",
        origin: ownerEdit
      })
      await save({ pageId: "p-a", path: "topics/a.md", body: "Alpha.\n", origin: ownerEdit })
      await save({ pageId: "p-b", path: "topics/b.md", body: "Beta.\n", origin: ownerEdit })
      await save({ pageId: "p-c", path: "topics/c.md", body: "Gamma.\n", origin: ownerEdit })

      const a = await Effect.runPromise(wiki.read("p-a"))
      await Effect.runPromise(
        wiki.mergeInto({
          pageId: a.pageId,
          targetPageId: "p-b",
          expectedVersion: a.version,
          expectedHead: a.repositoryHead,
          authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
          commit: ownerInApp("merge a into b")
        })
      )
      const b = await Effect.runPromise(wiki.read("p-b"))
      await Effect.runPromise(
        wiki.mergeInto({
          pageId: b.pageId,
          targetPageId: "p-c",
          expectedVersion: b.version,
          expectedHead: b.repositoryHead,
          authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
          commit: ownerInApp("merge b into c")
        })
      )

      const head = await Effect.runPromise(repository.currentRevision)
      const resA = await Effect.runPromise(repository.get("p-a"))
      const resB = await Effect.runPromise(repository.get("p-b"))
      const resC = await Effect.runPromise(repository.get("p-c"))
      if (resA === null || resB === null || resC === null) throw new Error("Missing pages")

      const attempt = (writes: ReadonlyArray<ReturnType<typeof archivePage>>) =>
        Effect.runPromise(
          Effect.exit(
            commitWiki(
              withoutSpaces(repository),
              {
                ...ownerInApp("direct archive test"),
                authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
                expectedRevision: head
              },
              writes
            )
          )
        )

      const targetOnly = await attempt([archivePage(resC)])
      expect(Exit.isFailure(targetOnly)).toBe(true)
      if (Exit.isFailure(targetOnly))
        expect(String(targetOnly.cause)).toContain("Page is still the target of redirect")

      const partialChain = await attempt([archivePage(resC), archivePage(resB)])
      expect(Exit.isFailure(partialChain)).toBe(true)
      if (Exit.isFailure(partialChain))
        expect(String(partialChain.cause)).toContain("Only active Memory pages can be retired")

      const uncascadedFullChain = await attempt([
        archivePage(resC),
        archivePage(resB),
        archivePage(resA)
      ])
      expect(Exit.isFailure(uncascadedFullChain)).toBe(true)
      if (Exit.isFailure(uncascadedFullChain))
        expect(String(uncascadedFullChain.cause)).toContain(
          "Only active Memory pages can be retired"
        )

      const redirectOnly = await attempt([archivePage(resA)])
      expect(Exit.isFailure(redirectOnly)).toBe(true)
      if (Exit.isFailure(redirectOnly))
        expect(String(redirectOnly.cause)).toContain("Only active Memory pages can be retired")

      const redirectsOnly = await attempt([archivePage(resA), archivePage(resB)])
      expect(Exit.isFailure(redirectsOnly)).toBe(true)
      if (Exit.isFailure(redirectsOnly))
        expect(String(redirectsOnly.cause)).toContain("Only active Memory pages can be retired")
    })
  })

  it("allows Space runs and automated upkeep to cascade-archive redirects outside their boundary or folder rules while still blocking direct violations", async () => {
    await withTempRoot(async (root) => {
      await Effect.runPromise(
        Effect.gen(function* () {
          const repository = yield* ManagedFileRepository
          const spaces = partialService<SpaceStore["Service"]>("SpaceStore", {
            get: (spaceId) =>
              Effect.succeed(
                spaceId === "space-alpha"
                  ? {
                      space_id: "space-alpha",
                      space_ref: "space~alpha",
                      name: "Alpha",
                      instructions: "",
                      created_at: "2026-11-01T00:00:00.000Z",
                      updated_at: "2026-11-01T00:00:00.000Z",
                      archived_at: null,
                      page_id: "space-alpha-readme",
                      page_path: "projects/alpha/README.md"
                    }
                  : null
              ),
            activeBindings: () =>
              Effect.succeed([
                {
                  space_id: "space-alpha",
                  page_id: "space-alpha-readme",
                  page_path: "projects/alpha/README.md"
                }
              ])
          })
          const point = { repository, spaces }
          const listing = makeWikiListingMethods(repository)
          const changes = makeWikiChanges(point, listing.read)
          const mutations = makeWikiMutationMethods(changes, spaces)
          const rename = makeWikiRenameMethods(repository, changes)

          yield* commitWiki(
            point,
            {
              ...ownerInApp("seed boundary and upkeep fixture"),
              authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
              expectedRevision: null
            },
            [
              createPage(
                "space-alpha-readme",
                "projects/alpha/README.md",
                formatActivePage({
                  pageId: "space-alpha-readme",
                  title: "Alpha",
                  body: "Alpha space."
                })
              ),
              createPage(
                "notes-readme",
                "notes/README.md",
                formatActivePage({ pageId: "notes-readme", title: "Notes", body: "Notes." })
              ),
              createPage(
                "notes-outside",
                "notes/outside.md",
                formatActivePage({
                  pageId: "notes-outside",
                  title: "Outside",
                  body: "Active outside note."
                })
              ),
              createPage(
                "moved-into-space",
                "notes/legacy-alpha.md",
                formatActivePage({
                  pageId: "moved-into-space",
                  title: "Legacy Alpha",
                  body: "Will move into Alpha."
                })
              ),
              createPage(
                "topics-readme",
                "topics/README.md",
                formatActivePage({ pageId: "topics-readme", title: "Topics", body: "Topics." })
              ),
              createPage(
                "email-readme",
                "sources/email/README.md",
                formatActivePage({
                  pageId: "email-readme",
                  title: "Email",
                  metadata: { [WIKI_REPORT_FIELDS.automationId]: EMAIL_PRODUCER },
                  body: "## Purpose\nEmail.\n## Producers\nAutomation.\n## Consumers\nChat.\n## Boundaries\nDerived.\n## Retention\nKeep.\n## Records\nYYYY-MM-DD.md"
                })
              ),
              createPage(
                "root-moved",
                "scratch.md",
                formatActivePage({
                  pageId: "root-moved",
                  title: "Scratch",
                  body: "Started at root."
                })
              ),
              createPage(
                "root-kept",
                "keep-root.md",
                formatActivePage({
                  pageId: "root-kept",
                  title: "Keep Root",
                  body: "Stays at root."
                })
              )
            ]
          )

          const legacy = yield* listing.read("moved-into-space")
          yield* rename.rename({
            pageId: legacy.pageId,
            newPath: "projects/alpha/spec.md",
            newTitle: "Alpha Spec",
            expectedVersion: legacy.version,
            expectedHead: legacy.repositoryHead,
            authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
            commit: ownerInApp("move into space")
          })

          const spaceAuthority = { _tag: "Space", spaceId: "space-alpha" } as const
          const outside = yield* listing.read("notes-outside")
          const outsideBlocked = yield* Effect.exit(
            mutations.archive({
              pageId: outside.pageId,
              expectedVersion: outside.version,
              expectedHead: outside.repositoryHead,
              authority: spaceAuthority,
              commit: {
                actor: "Agent",
                origin: { kind: "agent", sessionId: "space-chat" },
                reason: "try outside archive"
              }
            })
          )
          expect(Exit.isFailure(outsideBlocked)).toBe(true)

          const inSpace = yield* listing.read("moved-into-space")
          const archivedInSpace = yield* mutations.archive({
            pageId: inSpace.pageId,
            expectedVersion: inSpace.version,
            expectedHead: inSpace.repositoryHead,
            authority: spaceAuthority,
            commit: {
              actor: "Agent",
              origin: { kind: "agent", sessionId: "space-chat" },
              reason: "archive page inside space"
            }
          })
          expect(archivedInSpace.resourceState).toBe("archived")

          const scratch = yield* listing.read("root-moved")
          yield* rename.rename({
            pageId: scratch.pageId,
            newPath: "topics/scratch.md",
            newTitle: "Scratch",
            expectedVersion: scratch.version,
            expectedHead: scratch.repositoryHead,
            authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
            commit: ownerInApp("move scratch off root")
          })

          const afterRootMoveHead = yield* repository.currentRevision
          yield* commitWiki(
            point,
            {
              ...ownerInApp("add redirect inside record folder"),
              authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
              expectedRevision: afterRootMoveHead
            },
            [
              createPage(
                "wiki-redirect:email-old",
                "sources/email/2025-01-01-old.md",
                formatRedirectPage({
                  pageId: "wiki-redirect:email-old",
                  title: "Old Email Ref",
                  redirectTo: "root-moved"
                })
              )
            ]
          )

          const upkeepCommit = {
            actor: "Automation builtin-wiki-maintenance",
            origin: upkeepOrigin("builtin-wiki-maintenance"),
            reason: "archive stub"
          }
          const rootKept = yield* listing.read("root-kept")
          const rootBlocked = yield* Effect.exit(
            mutations.archive({
              pageId: rootKept.pageId,
              expectedVersion: rootKept.version,
              expectedHead: rootKept.repositoryHead,
              authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
              commit: upkeepCommit
            })
          )
          expect(Exit.isFailure(rootBlocked)).toBe(true)

          const scratchMoved = yield* listing.read("root-moved")
          const upkeepArchived = yield* mutations.archive({
            pageId: scratchMoved.pageId,
            expectedVersion: scratchMoved.version,
            expectedHead: scratchMoved.repositoryHead,
            authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
            commit: upkeepCommit
          })
          expect(upkeepArchived.resourceState).toBe("archived")

          const finalSnap = yield* loadSnapshot(repository, "list")
          expect(finalSnap.wholeSet.map((r) => r.resource.path).sort()).toEqual([
            "keep-root.md",
            "notes/README.md",
            "notes/outside.md",
            "projects/alpha/README.md",
            "sources/email/README.md",
            "topics/README.md"
          ])
        }).pipe(
          Effect.scoped,
          Effect.provide(managedFileRepositoryNodeLayer({ workingRoot: root }))
        )
      )
    })
  })
})
