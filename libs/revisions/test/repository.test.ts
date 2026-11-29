import { existsSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { sha256Hex } from "@arden-hq/std/hash"
import { Deferred, Effect, Exit, Fiber } from "effect"
import { afterEach, describe, expect, it } from "vitest"

import {
  IdempotencyConflictError,
  InvalidRevisionInputError,
  ManagedFileRepository,
  NoChangesError,
  RevisionConflictError,
  RevisionStorageError,
  managedFileRepositoryNodeLayer,
  type ManagedFileRepositoryShape
} from "../src/effect/index.js"
import { Archive, ChangeSet, Create, Move, Restore, Update, encodeUtf8 } from "../src/model.js"
import { requireVersion, useRepository } from "./kit.js"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "arden-revisions-"))
  roots.push(root)
  return root
}

const withRepository = async <A, E>(
  use: (repository: ManagedFileRepositoryShape, root: string) => Effect.Effect<A, E>
): Promise<A> => {
  const root = await tempRoot()
  return useRepository(root, (repository) => use(repository, root))
}

const create = (resourceId: string, path: string, text: string) =>
  new Create({ resourceId, path, content: encodeUtf8(text) })

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

describe("sqlite revisions repository", () => {
  it("initializes revisions.db under default history root and persists across reopens", async () => {
    const root = await tempRoot()
    const phases: string[] = []
    const first = await Effect.runPromise(
      ManagedFileRepository.pipe(
        Effect.flatMap((repository) =>
          Effect.gen(function* () {
            const committed = yield* repository.commit({
              operations: [create("guide", "docs/guide.md", "one\n")],
              actor: "alice",
              origin: "test",
              reason: "create",
              idempotencyKey: "create-guide"
            })
            const version = yield* requireVersion(repository, "guide")
            expect(version.path).toBe("docs/guide.md")
            expect(decode(yield* repository.read("guide"))).toBe("one\n")
            expect(yield* repository.contentSize("guide")).toBe(4)
            expect(yield* repository.contentSize(version)).toBe(4)
            return { commitId: committed.commit.commitId, versionId: version.versionId }
          })
        ),
        Effect.provide(
          managedFileRepositoryNodeLayer({
            workingRoot: root,
            onOpenPhase: (phase) => {
              phases.push(phase)
            }
          })
        )
      )
    )

    expect(first.commitId).toHaveLength(64)
    expect(phases).toEqual([
      "revision_storage_ready",
      "revision_lock_acquired",
      "revision_initialized",
      "revision_recovered",
      "revision_ref_checked"
    ])
    expect(existsSync(join(root, ".managed-history", "revisions.db"))).toBe(true)
    expect(await readFile(join(root, "docs", "guide.md"), "utf8")).toBe("one\n")

    const reopened = await useRepository(root, (repository) =>
      Effect.gen(function* () {
        expect(yield* repository.head).toBe(first.commitId)
        expect(yield* repository.currentRevision).toBe(first.commitId)
        expect((yield* repository.get("guide"))?.versionId).toBe(first.versionId)
        expect((yield* repository.findByPath("docs/guide.md"))?.resourceId).toBe("guide")
        expect(decode(yield* repository.read("guide"))).toBe("one\n")
        return true
      })
    )
    expect(reopened).toBe(true)
  })

  it("supports atomic multi-file Create, Update, Move (including path swaps), Archive, and Restore", async () => {
    await withRepository((repository, root) =>
      Effect.gen(function* () {
        const c1 = yield* repository.commit({
          operations: [create("a", "a.md", "alpha"), create("b", "sub/b.md", "beta")],
          actor: "alice",
          origin: "test",
          reason: "seed"
        })
        const a1 = yield* requireVersion(repository, "a")
        const b1 = yield* requireVersion(repository, "b")

        const c2 = yield* repository.commit({
          operations: [
            new Move({ resourceId: "a", expectedVersion: a1.versionId, path: "sub/b.md" }),
            new Move({
              resourceId: "b",
              expectedVersion: b1.versionId,
              path: "a.md",
              content: encodeUtf8("beta-2")
            })
          ],
          actor: "alice",
          origin: "test",
          reason: "swap"
        })
        expect(yield* Effect.promise(() => readFile(join(root, "sub", "b.md"), "utf8"))).toBe(
          "alpha"
        )
        expect(yield* Effect.promise(() => readFile(join(root, "a.md"), "utf8"))).toBe("beta-2")

        const a2 = yield* requireVersion(repository, "a")
        const c3 = yield* repository.commit({
          operations: [new Archive({ resourceId: "a", expectedVersion: a2.versionId })],
          actor: "alice",
          origin: "test",
          reason: "archive"
        })
        expect(existsSync(join(root, "sub", "b.md"))).toBe(false)
        expect(yield* repository.findByPath("sub/b.md")).toBeNull()
        expect((yield* repository.findByPath("sub/b.md", { includeArchived: true }))?.state).toBe(
          "archived"
        )
        expect((yield* repository.listResources()).map((r) => r.resourceId)).toEqual(["b"])
        expect(
          (yield* repository.listResources({ includeArchived: true })).map((r) => r.resourceId)
        ).toEqual(["a", "b"])

        const a3 = yield* requireVersion(repository, "a")
        yield* repository.commit({
          operations: [
            new Restore({
              resourceId: "a",
              expectedVersion: a3.versionId,
              path: "restored/a.md",
              content: encodeUtf8("alpha-restored")
            })
          ],
          actor: "alice",
          origin: "test",
          reason: "restore"
        })
        expect(yield* Effect.promise(() => readFile(join(root, "restored", "a.md"), "utf8"))).toBe(
          "alpha-restored"
        )

        expect((yield* repository.get("a", { at: c1.commit.commitId }))?.path).toBe("a.md")
        expect((yield* repository.get("a", { at: c2.commit.commitId }))?.path).toBe("sub/b.md")
        expect((yield* repository.get("a", { at: c3.commit.commitId }))?.state).toBe("archived")
        expect(
          (yield* repository.listResources({ at: c1.commit.commitId })).map((r) => r.path)
        ).toEqual(["a.md", "sub/b.md"])
        expect(
          (yield* repository.listResources({ at: c3.commit.commitId })).map((r) => r.path)
        ).toEqual(["a.md"])
      })
    )
  })

  it("enforces optimistic concurrency on expectedHead, enforceExpectedHead, and expectedVersion", async () => {
    await withRepository((repository) =>
      Effect.gen(function* () {
        const c1 = yield* repository.commit({
          operations: [create("note", "note.md", "one")],
          actor: "alice",
          origin: "test",
          reason: "create",
          expectedHead: null,
          enforceExpectedHead: true
        })

        expect(
          yield* Effect.flip(
            repository.commit({
              operations: [create("other", "other.md", "x")],
              actor: "alice",
              origin: "test",
              reason: "conflict",
              expectedHead: null,
              enforceExpectedHead: true
            })
          )
        ).toBeInstanceOf(RevisionConflictError)

        const v1 = yield* requireVersion(repository, "note")
        expect(
          yield* Effect.flip(
            repository.commit({
              operations: [
                new Update({
                  resourceId: "note",
                  expectedVersion: v1.versionId,
                  content: encodeUtf8("one")
                })
              ],
              actor: "alice",
              origin: "test",
              reason: "noop"
            })
          )
        ).toBeInstanceOf(NoChangesError)

        yield* repository.commit({
          operations: [
            new Update({
              resourceId: "note",
              expectedVersion: v1.versionId,
              content: encodeUtf8("two")
            })
          ],
          actor: "alice",
          origin: "test",
          reason: "update"
        })

        expect(
          yield* Effect.flip(
            repository.commit({
              operations: [
                new Update({
                  resourceId: "note",
                  expectedVersion: v1.versionId,
                  content: encodeUtf8("three")
                })
              ],
              actor: "alice",
              origin: "test",
              reason: "stale"
            })
          )
        ).toBeInstanceOf(RevisionConflictError)

        const v2 = yield* requireVersion(repository, "note")
        expect(
          yield* Effect.flip(
            repository.commit({
              operations: [
                new Update({
                  resourceId: "note",
                  expectedVersion: v2.versionId,
                  content: encodeUtf8("three")
                })
              ],
              actor: "alice",
              origin: "test",
              reason: "stale head",
              expectedHead: c1.commit.commitId
            })
          )
        ).toBeInstanceOf(RevisionConflictError)
        expect(decode(yield* repository.read("note"))).toBe("two")
      })
    )
  })

  it("deduplicates idempotent commits and manages finalized idempotency receipts", async () => {
    await withRepository((repository) =>
      Effect.gen(function* () {
        expect(
          yield* Effect.flip(repository.finalizeIdempotencyReceipt("batch-0", "batch-0"))
        ).toBeInstanceOf(InvalidRevisionInputError)

        const input = {
          operations: [create("doc", "doc.md", "hello")],
          actor: "alice",
          origin: "test",
          reason: "create",
          idempotencyKey: "req-1"
        }
        const first = yield* repository.commit(input)
        const second = yield* repository.commit(input)
        expect(first.replayed).toBe(false)
        expect(second.replayed).toBe(true)
        expect(second.commit.commitId).toBe(first.commit.commitId)

        expect(
          yield* Effect.flip(
            repository.commit({ ...input, operations: [create("doc", "doc.md", "different")] })
          )
        ).toBeInstanceOf(IdempotencyConflictError)

        expect((yield* repository.idempotencyReceipt("req-1"))?.commitId).toBe(
          first.commit.commitId
        )

        const r1 = yield* repository.finalizeIdempotencyReceipt("batch-1", "batch-1")
        const r1Again = yield* repository.finalizeIdempotencyReceipt("batch-1", "batch-1")
        const r2 = yield* repository.finalizeIdempotencyReceipt("batch-2", "batch-2")
        expect(r1).toEqual(r1Again)
        expect(r2.commitId).toBe(first.commit.commitId)
        expect((yield* repository.idempotencyReceipt("batch-1"))?.commitId).toBe(
          first.commit.commitId
        )

        expect(
          yield* Effect.flip(repository.finalizeIdempotencyReceipt("batch-1", "different-identity"))
        ).toBeInstanceOf(IdempotencyConflictError)
      })
    )
  })

  it("rolls back both SQLite and all working files if a multi-file commit fails before commit", async () => {
    const root = await tempRoot()
    const first = await useRepository(root, (repository) =>
      repository.commit({
        operations: [create("a", "a.md", "one"), create("b", "b.md", "two")],
        actor: "alice",
        origin: "test",
        reason: "seed"
      })
    )

    await Effect.runPromise(
      Effect.gen(function* () {
        const repository = yield* ManagedFileRepository
        const a = yield* requireVersion(repository, "a")
        const b = yield* requireVersion(repository, "b")
        const exit = yield* Effect.exit(
          repository.commit(
            new ChangeSet({
              operations: [
                new Update({
                  resourceId: "a",
                  expectedVersion: a.versionId,
                  content: encodeUtf8("one-updated")
                }),
                new Archive({ resourceId: "b", expectedVersion: b.versionId }),
                create("c", "c.md", "three")
              ],
              actor: "alice",
              origin: "test",
              reason: "interrupted multi-file",
              idempotencyKey: "interrupted-1",
              expectedHead: first.commit.commitId
            })
          )
        )
        expect(Exit.isFailure(exit)).toBe(true)
      }).pipe(
        Effect.provide(
          managedFileRepositoryNodeLayer({
            workingRoot: root,
            checkpoint: (stage) =>
              stage === "before_ref"
                ? Effect.fail(new RevisionStorageError({ message: "simulated disk failure" }))
                : Effect.void
          })
        )
      )
    )

    expect(await readFile(join(root, "a.md"), "utf8")).toBe("one")
    expect(await readFile(join(root, "b.md"), "utf8")).toBe("two")
    expect(existsSync(join(root, "c.md"))).toBe(false)
    await useRepository(root, (repository) =>
      Effect.gen(function* () {
        expect(yield* repository.head).toBe(first.commit.commitId)
        expect(decode(yield* repository.read("a"))).toBe("one")
        expect(decode(yield* repository.read("b"))).toBe("two")
        expect(yield* repository.get("c")).toBeNull()
        expect(yield* repository.idempotencyReceipt("interrupted-1")).toBeNull()
      })
    )
  })

  const sha = (text: string) => sha256Hex(encodeUtf8(text))

  const leaveCrashedCommit = async (
    root: string,
    pending: ReadonlyArray<{
      readonly path: string
      readonly oldText: string | null
      readonly newText: string | null
    }>
  ) => {
    const db = new DatabaseSync(join(root, ".managed-history", "revisions.db"))
    const insert = db.prepare(
      "INSERT INTO rev_pending_writes(commit_id, path, old_blob, new_blob) VALUES (?, ?, ?, ?)"
    )
    for (const row of pending)
      insert.run(
        "c".repeat(64),
        row.path,
        row.oldText === null ? null : sha(row.oldText),
        row.newText === null ? null : sha(row.newText)
      )
    db.close()
  }

  it("restores the working files on open after a crash between the file writes and the commit", async () => {
    const root = await tempRoot()
    const first = await useRepository(root, (repository) =>
      repository.commit({
        operations: [create("a", "a.md", "one"), create("b", "b.md", "two")],
        actor: "alice",
        origin: "test",
        reason: "seed"
      })
    )
    await leaveCrashedCommit(root, [
      { path: "a.md", oldText: "one", newText: "one-updated" },
      { path: "b.md", oldText: "two", newText: null },
      { path: "c.md", oldText: null, newText: "three" }
    ])
    await writeFile(join(root, "a.md"), "one-updated")
    await rm(join(root, "b.md"))
    await writeFile(join(root, "c.md"), "three")

    await useRepository(root, (repository) =>
      Effect.gen(function* () {
        expect(yield* repository.head).toBe(first.commit.commitId)
        expect((yield* repository.workingTreeStatus()).changes).toEqual([])
      })
    )
    expect(await readFile(join(root, "a.md"), "utf8")).toBe("one")
    expect(await readFile(join(root, "b.md"), "utf8")).toBe("two")
    expect(existsSync(join(root, "c.md"))).toBe(false)
  })

  it("leaves an outside edit alone when a crashed commit left a pending row for the path", async () => {
    const root = await tempRoot()
    await useRepository(root, (repository) =>
      repository.commit({
        operations: [create("a", "a.md", "one"), create("b", "b.md", "two")],
        actor: "alice",
        origin: "test",
        reason: "seed"
      })
    )
    await leaveCrashedCommit(root, [
      { path: "a.md", oldText: "one", newText: "one-updated" },
      { path: "b.md", oldText: "two", newText: "two-updated" }
    ])
    await writeFile(join(root, "a.md"), "my own edit")
    await writeFile(join(root, "b.md"), "two-updated")
    await useRepository(root, () => Effect.void)
    expect(await readFile(join(root, "a.md"), "utf8")).toBe("my own edit")
    expect(await readFile(join(root, "b.md"), "utf8")).toBe("two")
  })

  it("opens after a crash even when a pending path was swapped for a folder meanwhile", async () => {
    const root = await tempRoot()
    await useRepository(root, (repository) =>
      repository.commit({
        operations: [create("a", "a.md", "one"), create("b", "b.md", "two")],
        actor: "alice",
        origin: "test",
        reason: "seed"
      })
    )
    await leaveCrashedCommit(root, [
      { path: "a.md", oldText: "one", newText: "one-updated" },
      { path: "b.md", oldText: "two", newText: "two-updated" }
    ])
    await writeFile(join(root, "b.md"), "two-updated")
    await rm(join(root, "a.md"))
    await mkdir(join(root, "a.md"))
    await writeFile(join(root, "a.md", "kept.txt"), "mine")

    await useRepository(root, () => Effect.void)
    expect(await readFile(join(root, "a.md", "kept.txt"), "utf8")).toBe("mine")
    expect(await readFile(join(root, "b.md"), "utf8")).toBe("two")
  })

  it("never restores over a path a newer commit changed", async () => {
    const root = await tempRoot()
    const seed = await useRepository(root, (repository) =>
      repository.commit({
        operations: [create("a", "a.md", "one")],
        actor: "alice",
        origin: "test",
        reason: "seed"
      })
    )
    const oldBlob = seed.commit.changes[0]?.after?.blobId ?? null
    await useRepository(root, (repository) =>
      Effect.gen(function* () {
        const a = yield* requireVersion(repository, "a")
        yield* repository.commit({
          operations: [
            new Update({
              resourceId: "a",
              expectedVersion: a.versionId,
              content: encodeUtf8("two")
            })
          ],
          actor: "alice",
          origin: "test",
          reason: "newer"
        })
      })
    )
    const db = new DatabaseSync(join(root, ".managed-history", "revisions.db"))
    db.prepare(
      "INSERT INTO rev_pending_writes(commit_id, path, old_blob, new_blob) VALUES (?, ?, ?, ?)"
    ).run("f".repeat(64), "a.md", oldBlob, sha("in flight"))
    db.close()
    await useRepository(root, (repository) =>
      Effect.gen(function* () {
        expect((yield* repository.workingTreeStatus()).changes).toEqual([])
      })
    )
    expect(await readFile(join(root, "a.md"), "utf8")).toBe("two")
    const after = new DatabaseSync(join(root, ".managed-history", "revisions.db"))
    expect(after.prepare("SELECT COUNT(*) AS n FROM rev_pending_writes").get()).toEqual({ n: 0 })
    after.close()
  })

  it("undoes its file writes and frees the database when the commit is interrupted", async () => {
    const root = await tempRoot()
    await useRepository(root, (repository) =>
      repository.commit({
        operations: [create("a", "a.md", "one")],
        actor: "alice",
        origin: "test",
        reason: "seed"
      })
    )
    const reached = Effect.runSync(Deferred.make<void>())
    await Effect.runPromise(
      Effect.gen(function* () {
        const repository = yield* ManagedFileRepository
        const a = yield* requireVersion(repository, "a")
        const fiber = yield* Effect.forkChild(
          repository.commit({
            operations: [
              new Update({
                resourceId: "a",
                expectedVersion: a.versionId,
                content: encodeUtf8("interrupted")
              })
            ],
            actor: "alice",
            origin: "test",
            reason: "interrupted"
          })
        )
        yield* Deferred.await(reached)
        expect(yield* Effect.promise(() => readFile(join(root, "a.md"), "utf8"))).toBe(
          "interrupted"
        )
        yield* Fiber.interrupt(fiber)
        expect(yield* Effect.promise(() => readFile(join(root, "a.md"), "utf8"))).toBe("one")
        yield* repository.commit({
          operations: [create("b", "b.md", "after")],
          actor: "alice",
          origin: "test",
          reason: "next"
        })
      }).pipe(
        Effect.provide(
          managedFileRepositoryNodeLayer({
            workingRoot: root,
            checkpoint: (stage) =>
              stage === "before_ref" && !Deferred.isDoneUnsafe(reached)
                ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never))
                : Effect.void
          })
        )
      )
    )
  })

  it("materializes a case-only Move without losing the working file", async () => {
    const root = await tempRoot()
    await useRepository(root, (repository) =>
      Effect.gen(function* () {
        const input = { actor: "alice", origin: "test", reason: "case move" }
        yield* repository.commit({ ...input, operations: [create("a", "Page.md", "one")] })
        const version = yield* requireVersion(repository, "a")
        yield* repository.commit({
          ...input,
          operations: [new Move({ resourceId: "a", path: "page.md", expectedVersion: version.versionId })]
        })
        expect((yield* requireVersion(repository, "a")).path).toBe("page.md")
      })
    )
    expect(await readFile(join(root, "page.md"), "utf8")).toBe("one")
  })

  it("preserves a pre-existing file matching newBlob when crash recovery runs after after_prepared", async () => {
    const root = await tempRoot()
    await writeFile(join(root, "already.md"), "existing content\n", "utf8")
    const recordedPaths: string[] = []
    const crash = new RevisionStorageError({ message: "simulated crash after_prepared" })
    const exit = await Effect.runPromiseExit(
      ManagedFileRepository.pipe(
        Effect.flatMap((repository) =>
          repository.commit({
            operations: [
              create("already", "already.md", "existing content\n"),
              create("fresh", "fresh.md", "new content\n")
            ],
            actor: "alice",
            origin: "test",
            reason: "mixed create"
          })
        ),
        Effect.provide(
          managedFileRepositoryNodeLayer({
            workingRoot: root,
            checkpoint: (stage) =>
              stage === "after_prepared"
                ? Effect.sync(() => {
                    // Inspect rev_pending_writes via a separate connection before abandon runs:
                    // the outer committed pending-write rows are what an abrupt SIGKILL leaves behind.
                    const db = new DatabaseSync(join(root, ".managed-history", "revisions.db"))
                    try {
                      const rows = db.prepare("SELECT path FROM rev_pending_writes").all()
                      recordedPaths.push(...rows.map((row) => String(row.path)))
                    } finally {
                      db.close()
                    }
                  }).pipe(Effect.andThen(Effect.fail(crash)))
                : Effect.void
          })
        )
      )
    )
    expect(Exit.isFailure(exit)).toBe(true)
    expect(recordedPaths).toEqual(["fresh.md"])

    // Re-insert the exact pending rows that a hard kill at after_prepared would leave behind and reopen.
    await writeFile(join(root, "fresh.md"), "new content\n", "utf8")
    const db = new DatabaseSync(join(root, ".managed-history", "revisions.db"))
    db.prepare(
      "INSERT INTO rev_pending_writes(commit_id, path, old_blob, new_blob) VALUES (?, ?, ?, ?)"
    ).run("e".repeat(64), "fresh.md", null, sha("new content\n"))
    db.close()

    await useRepository(root, () => Effect.void)
    expect(await readFile(join(root, "already.md"), "utf8")).toBe("existing content\n")
    expect(existsSync(join(root, "fresh.md"))).toBe(false)
  })
})
