import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { sha256Hex } from "@arden-hq/std/hash"
import { Context, Effect, Exit, Layer, Scope } from "effect"
import { afterEach, describe, expect, it } from "vitest"

import {
  InvalidRevisionInputError,
  ManagedFileRepository,
  RepositoryClosedError,
  RevisionContentLimitError,
  managedFileRepositoryNodeLayer,
  type ManagedFileRepositoryShape
} from "../src/effect/index.js"
import { Create, Update, encodeUtf8 } from "../src/model.js"
import { requireVersion, useRepository } from "./kit.js"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "arden-revisions-hdg-"))
  roots.push(root)
  return root
}

const withRepository = async <A, E>(
  use: (repository: ManagedFileRepositoryShape) => Effect.Effect<A, E>
): Promise<A> => {
  const root = await tempRoot()
  return useRepository(root, use)
}

const create = (resourceId: string, path: string, text: string) =>
  new Create({ resourceId, path, content: encodeUtf8(text) })

describe("history, diff, collection, and close", () => {
  it("queries repo and per-resource history with start, stopBefore, and limit", async () => {
    await withRepository((repository) =>
      Effect.gen(function* () {
        const c1 = yield* repository.commit({
          operations: [create("a", "a.md", "1")],
          actor: "alice",
          origin: "test",
          reason: "c1"
        })
        const c2 = yield* repository.commit({
          operations: [create("b", "b.md", "1")],
          actor: "alice",
          origin: "test",
          reason: "c2"
        })
        const a1 = yield* requireVersion(repository, "a")
        const c3 = yield* repository.commit({
          operations: [
            new Update({
              resourceId: "a",
              expectedVersion: a1.versionId,
              content: encodeUtf8("2")
            })
          ],
          actor: "alice",
          origin: "test",
          reason: "c3"
        })

        yield* repository.prepareHistory()
        expect((yield* repository.history()).map((c) => c.commitId)).toEqual([
          c3.commit.commitId,
          c2.commit.commitId,
          c1.commit.commitId
        ])
        expect((yield* repository.history({ limit: 2 })).map((c) => c.commitId)).toEqual([
          c3.commit.commitId,
          c2.commit.commitId
        ])
        expect((yield* repository.history({ resourceId: "a" })).map((c) => c.commitId)).toEqual([
          c3.commit.commitId,
          c1.commit.commitId
        ])
        expect(
          (yield* repository.history({
            start: c3.commit.commitId,
            stopBefore: c1.commit.commitId
          })).map((c) => c.commitId)
        ).toEqual([c3.commit.commitId, c2.commit.commitId])
        expect(
          yield* repository.history({ start: c2.commit.commitId, stopBefore: c2.commit.commitId })
        ).toEqual([])
        expect(
          yield* Effect.flip(
            repository.history({ start: c1.commit.commitId, stopBefore: c3.commit.commitId })
          )
        ).toBeInstanceOf(InvalidRevisionInputError)
      })
    )
  })

  it("computes diffs, paginated diffs, tail diffs, and enforces sourceByteLimit", async () => {
    await withRepository((repository) =>
      Effect.gen(function* () {
        const c1 = yield* repository.commit({
          operations: [create("a", "a.md", "line1\nline2\nline3\n")],
          actor: "alice",
          origin: "test",
          reason: "c1"
        })
        const v1 = yield* requireVersion(repository, "a")
        const c2 = yield* repository.commit({
          operations: [
            new Update({
              resourceId: "a",
              expectedVersion: v1.versionId,
              content: encodeUtf8("line1\nline2-changed\nline3\n")
            })
          ],
          actor: "alice",
          origin: "test",
          reason: "c2"
        })
        const v2 = yield* requireVersion(repository, "a")

        const full = yield* repository.diff(c1.commit.commitId, c2.commit.commitId)
        expect(full).toHaveLength(1)
        expect(full[0]?.unifiedDiff).toContain("-line2")
        expect(full[0]?.unifiedDiff).toContain("+line2-changed")

        let offset = 0
        let assembled = ""
        for (;;) {
          const page = yield* repository.diffPage(c1.commit.commitId, c2.commit.commitId, "a", {
            offset,
            limit: 12
          })
          assembled += page.unifiedDiff
          if (!page.hasMore) break
          offset = page.endOffset
        }
        expect(assembled).toBe(full[0]?.unifiedDiff)

        const tailPage = yield* repository.diffVersionsPage(v1, v2, { limit: 12, tail: true })
        expect(tailPage.hasMore).toBe(false)
        expect(assembled.endsWith(tailPage.unifiedDiff)).toBe(true)

        expect(
          yield* Effect.flip(repository.diffVersionsPage(v1, v2, { sourceByteLimit: 10 }))
        ).toBeInstanceOf(RevisionContentLimitError)
      })
    )
  })

  it("collects old unreferenced blobs while preserving reachable and within-grace blobs", async () => {
    const root = await tempRoot()
    await useRepository(root, (repository) =>
      repository.commit({
        operations: [create("a", "a.md", "reachable-content")],
        actor: "alice",
        origin: "test",
        reason: "seed"
      })
    )

    const db = new DatabaseSync(join(root, ".managed-history", "revisions.db"))
    const oldBytes = encodeUtf8("old-orphan-payload")
    const freshBytes = encodeUtf8("fresh-orphan-payload")
    db.prepare("INSERT INTO rev_blobs(hash, bytes, size, created_at) VALUES (?, ?, ?, ?)").run(
      sha256Hex(oldBytes),
      oldBytes,
      oldBytes.byteLength,
      "2020-01-01T00:00:00.000000Z"
    )
    db.prepare("INSERT INTO rev_blobs(hash, bytes, size, created_at) VALUES (?, ?, ?, ?)").run(
      sha256Hex(freshBytes),
      freshBytes,
      freshBytes.byteLength,
      "2026-11-26T00:00:00.000000Z"
    )
    db.close()

    const report = await useRepository(root, (repository) =>
      repository.collect({
        nowMillis: Date.parse("2026-11-27T00:00:00.000Z"),
        gracePeriodMs: 7 * 24 * 60 * 60 * 1_000
      })
    )
    expect(report).toEqual({
      scanned: 3,
      removed: 1,
      retained: 2,
      bytesRemoved: oldBytes.byteLength
    })
  })

  it("rejects calls with RepositoryClosedError after the layer scope closes", async () => {
    const root = await tempRoot()
    const error = await Effect.runPromise(
      Effect.gen(function* () {
        const scope = yield* Scope.make()
        const ctx = yield* Layer.buildWithScope(
          managedFileRepositoryNodeLayer({ workingRoot: root }),
          scope
        )
        const repository = Context.get(ctx, ManagedFileRepository)
        yield* Scope.close(scope, Exit.void)
        return yield* Effect.flip(repository.head)
      })
    )
    expect(error).toBeInstanceOf(RepositoryClosedError)
  })
})
