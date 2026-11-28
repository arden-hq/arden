import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { DatabaseSync } from "node:sqlite"
import { join } from "node:path"

import { sha256Hex } from "@arden-hq/std/hash"
import { Effect } from "effect"
import { describe, expect, test } from "vitest"

import { CorruptRepositoryError } from "../src/errors.js"
import { importLegacyFilesystemHistory } from "../src/legacy-import.js"
import { Update, encodeUtf8 } from "../src/model.js"
import { SqliteRevisionStore } from "../src/store.js"
import { useRepository } from "./kit.js"

const canonicalHash = (value: unknown): { readonly bytes: Uint8Array; readonly id: string } => {
  const bytes = new TextEncoder().encode(`${JSON.stringify(value)}\n`)
  return { bytes, id: sha256Hex(bytes) }
}

describe("legacy filesystem revision import", () => {
  const writeLegacyHistory = (root: string) => {
    const historyRoot = join(root, ".managed-history")
    mkdirSync(join(historyRoot, "refs"), { recursive: true })
    mkdirSync(join(historyRoot, "commits"), { recursive: true })
    mkdirSync(join(historyRoot, "objects", "blobs"), { recursive: true })
    mkdirSync(join(root, "areas"), { recursive: true })

    const bodyV1 = new TextEncoder().encode("# Areas v1\n")
    const blobV1 = sha256Hex(bodyV1)
    writeFileSync(join(historyRoot, "objects", "blobs", blobV1), bodyV1)

    const bodyV2 = new TextEncoder().encode("# Areas v2\nUpdated body.\n")
    const blobV2 = sha256Hex(bodyV2)
    writeFileSync(join(historyRoot, "objects", "blobs", blobV2), bodyV2)
    writeFileSync(join(root, "areas", "README.md"), bodyV2)

    const ver1 = "a".repeat(64)
    const ver2 = "b".repeat(64)
    const c1 = canonicalHash({
      actor: "system",
      changes: [
        {
          action: "create",
          after: {
            blob_id: blobV1,
            path: "areas/README.md",
            resource_id: "page-areas",
            state: "active",
            version_id: ver1
          },
          before: null
        }
      ],
      kind: "commit",
      origin: "system",
      parent_id: null,
      reason: "initial",
      timestamp: "2026-01-01T00:00:00.000Z",
      tree_id: "0".repeat(64),
      version: 2
    })
    writeFileSync(join(historyRoot, "commits", `${c1.id}.jsonl`), c1.bytes)

    const c2 = canonicalHash({
      actor: "user",
      changes: [
        {
          action: "update",
          after: {
            blob_id: blobV2,
            path: "areas/README.md",
            resource_id: "page-areas",
            state: "active",
            version_id: ver2
          },
          before: {
            blob_id: blobV1,
            path: "areas/README.md",
            resource_id: "page-areas",
            state: "active",
            version_id: ver1
          }
        }
      ],
      kind: "commit",
      origin: "user",
      parent_id: c1.id,
      reason: "update areas",
      timestamp: "2026-01-02T00:00:00.000Z",
      tree_id: "1".repeat(64),
      version: 2
    })
    writeFileSync(join(historyRoot, "commits", `${c2.id}.jsonl`), c2.bytes)
    writeFileSync(
      join(historyRoot, "refs", "current.jsonl"),
      `{"commit_id":"${c2.id}","version":2}\n`
    )

    return { c1, c2, bodyV2 }
  }

  test("imports v2 flat-file commit chain and blobs into SQLite preserving commit IDs", async () => {
    const root = mkdtempSync(join(tmpdir(), "arden-legacy-rev-"))
    try {
      const { c1, c2 } = writeLegacyHistory(root)
      await useRepository(
        root,
        Effect.fn("verifyLegacyImport")(function* (repo) {
          const head = yield* repo.currentRevision
          expect(head).toBe(c2.id)

          const listed = yield* repo.listResources()
          expect(listed).toHaveLength(1)
          expect(listed[0]?.path).toBe("areas/README.md")
          expect(listed[0]?.resourceId).toBe("page-areas")

          const content = new TextDecoder().decode(yield* repo.read("page-areas"))
          expect(content).toBe("# Areas v2\nUpdated body.\n")

          const deltaHistory = yield* repo.history({
            start: c2.id,
            stopBefore: c1.id
          })
          expect(deltaHistory.map((c) => c.commitId)).toEqual([c2.id])

          const status = yield* repo.workingTreeStatus()
          expect(status.changes).toEqual([])
        })
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("keeps actors, accepts an edit on top of the imported head, and does not import twice", async () => {
    const root = mkdtempSync(join(tmpdir(), "arden-legacy-rev-"))
    try {
      const { c2 } = writeLegacyHistory(root)
      const edited = await useRepository(
        root,
        Effect.fn("editAfterImport")(function* (repo) {
          const committed = yield* repo.commit({
            operations: [
              new Update({
                resourceId: "page-areas",
                expectedVersion: "b".repeat(64),
                content: encodeUtf8("# Areas v3\n")
              })
            ],
            actor: "user",
            origin: "test",
            reason: "edit",
            idempotencyKey: "edit-after-import"
          })
          expect(committed.commit.parentId).toBe(c2.id)
          return committed.commit.commitId
        })
      )
      await useRepository(
        root,
        Effect.fn("reopenAfterImport")(function* (repo) {
          expect(yield* repo.currentRevision).toBe(edited)
          const commits = yield* repo.history({})
          expect(commits.map((c) => c.actor)).toEqual(["user", "user", "system"])
          expect((yield* repo.workingTreeStatus()).changes).toEqual([])
        })
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  const importExpectingCorruption = (root: string): string => {
    const historyRoot = join(root, ".managed-history")
    const store = new SqliteRevisionStore(join(historyRoot, "revisions.db"))
    try {
      let failure: unknown = null
      try {
        importLegacyFilesystemHistory(store, { historyRoot, workingRoot: root })
      } catch (error) {
        failure = error
      }
      expect(failure).toBeInstanceOf(CorruptRepositoryError)
      expect(store.head()).toBeNull()
      return failure instanceof CorruptRepositoryError ? failure.message : ""
    } finally {
      store.close()
    }
  }

  const withLegacyHistory = (
    check: (root: string, history: ReturnType<typeof writeLegacyHistory>) => void
  ) => {
    const root = mkdtempSync(join(tmpdir(), "arden-legacy-rev-"))
    try {
      check(root, writeLegacyHistory(root))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  test("a missing legacy commit fails the import and leaves the store empty", () => {
    withLegacyHistory((root, { c1 }) => {
      rmSync(join(root, ".managed-history", "commits", `${c1.id}.jsonl`))
      expect(importExpectingCorruption(root)).toBe(`legacy commit is missing: ${c1.id}`)
    })
  })

  test("a missing legacy blob fails the import and rolls back the commits already inserted", () => {
    withLegacyHistory((root, { bodyV2 }) => {
      const blobV2 = sha256Hex(bodyV2)
      rmSync(join(root, ".managed-history", "objects", "blobs", blobV2))
      expect(importExpectingCorruption(root)).toBe(`legacy blob is missing: ${blobV2}`)
    })
  })

  test.each([
    ["parent_id", (value: Record<string, unknown>) => ({ ...value, parent_id: "../../escape" })],
    ["tree_id", (value: Record<string, unknown>) => ({ ...value, tree_id: "not-a-hash" })]
  ])("a legacy commit with an invalid %s fails before any path is joined", (field, corrupt) => {
    withLegacyHistory((root, { c2 }) => {
      const commitPath = join(root, ".managed-history", "commits", `${c2.id}.jsonl`)
      const value: Record<string, unknown> = JSON.parse(readFileSync(commitPath, "utf8"))
      writeFileSync(commitPath, JSON.stringify(corrupt(value)))
      expect(importExpectingCorruption(root)).toBe(`legacy commit ${c2.id} has invalid ${field}`)
    })
  })

  test("a legacy commit with a blob_id that is not a hash fails the import", () => {
    withLegacyHistory((root, { c1 }) => {
      const commitPath = join(root, ".managed-history", "commits", `${c1.id}.jsonl`)
      const raw = readFileSync(commitPath, "utf8").replace(
        /"blob_id":"[0-9a-f]{64}"/,
        '"blob_id":"../../x"'
      )
      writeFileSync(commitPath, raw)
      expect(importExpectingCorruption(root)).toBe(`legacy commit ${c1.id} has invalid blob_id`)
    })
  })

  const legacyTransaction = (
    root: string,
    history: ReturnType<typeof writeLegacyHistory>,
    markers: ReadonlyArray<string>
  ) => {
    const historyRoot = join(root, ".managed-history")
    const bodyV1 = new TextEncoder().encode("# Areas v1\n")
    writeFileSync(
      join(historyRoot, "refs", "current.jsonl"),
      `{"commit_id":"${history.c1.id}","version":2}\n`
    )
    const manifest = canonicalHash({
      key_hash: sha256Hex(new TextEncoder().encode("edit-areas")),
      kind: "transaction",
      new_head: history.c2.id,
      old_head: history.c1.id,
      request_hash: "e".repeat(64),
      rows: [
        {
          new_blob: sha256Hex(history.bodyV2),
          old_blob: sha256Hex(bodyV1),
          path: "areas/README.md"
        }
      ],
      tree_id: "1".repeat(64),
      version: 2
    })
    const directory = join(historyRoot, "transactions", manifest.id)
    mkdirSync(join(directory, "markers"), { recursive: true })
    mkdirSync(join(directory, "publish"), { recursive: true })
    mkdirSync(join(directory, "backups"), { recursive: true })
    writeFileSync(join(directory, "manifest.jsonl"), manifest.bytes)
    writeFileSync(join(directory, "PREPARED"), "")
    writeFileSync(join(directory, "publish", "0000"), history.bodyV2)
    writeFileSync(join(directory, "backups", "0000"), bodyV1)
    for (const marker of markers) writeFileSync(join(directory, "markers", marker), "")
    return { bodyV1 }
  }

  test("finishes a decided legacy transaction before importing and keeps its receipt", async () => {
    const root = mkdtempSync(join(tmpdir(), "arden-legacy-rev-"))
    try {
      const history = writeLegacyHistory(root)
      const { bodyV1 } = legacyTransaction(root, history, ["DECIDED"])
      writeFileSync(join(root, "areas", "README.md"), bodyV1)
      await useRepository(
        root,
        Effect.fn("verifyRolledForward")(function* (repo) {
          expect(yield* repo.currentRevision).toBe(history.c2.id)
          expect((yield* repo.workingTreeStatus()).changes).toEqual([])
          expect((yield* repo.idempotencyReceipt("edit-areas"))?.commitId).toBe(history.c2.id)
        })
      )
      expect(readFileSync(join(root, "areas", "README.md"), "utf8")).toBe(
        "# Areas v2\nUpdated body.\n"
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("rolls back an undecided legacy transaction before importing", async () => {
    const root = mkdtempSync(join(tmpdir(), "arden-legacy-rev-"))
    try {
      const history = writeLegacyHistory(root)
      legacyTransaction(root, history, [])
      await useRepository(
        root,
        Effect.fn("verifyRolledBack")(function* (repo) {
          expect(yield* repo.currentRevision).toBe(history.c1.id)
          expect((yield* repo.workingTreeStatus()).changes).toEqual([])
          expect(yield* repo.idempotencyReceipt("edit-areas")).toBeNull()
        })
      )
      expect(readFileSync(join(root, "areas", "README.md"), "utf8")).toBe("# Areas v1\n")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  const areas = (root: string) => join(root, "areas", "README.md")

  const openThen = (root: string, check: (head: string | null) => void) =>
    useRepository(
      root,
      Effect.fn("open")(function* (repo) {
        check(yield* repo.currentRevision)
      })
    )

  test("keeps an outside edit when a decided legacy transaction is finished", async () => {
    const root = mkdtempSync(join(tmpdir(), "arden-legacy-rev-"))
    try {
      const history = writeLegacyHistory(root)
      legacyTransaction(root, history, ["DECIDED"])
      writeFileSync(areas(root), "my own edit\n")
      await openThen(root, (head) => expect(head).toBe(history.c2.id))
      expect(readFileSync(areas(root), "utf8")).toBe("my own edit\n")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("keeps an outside edit when an undecided legacy transaction is rolled back", async () => {
    const root = mkdtempSync(join(tmpdir(), "arden-legacy-rev-"))
    try {
      const history = writeLegacyHistory(root)
      legacyTransaction(root, history, [])
      writeFileSync(areas(root), "my own edit\n")
      await openThen(root, (head) => expect(head).toBe(history.c1.id))
      expect(readFileSync(areas(root), "utf8")).toBe("my own edit\n")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("does nothing for a legacy transaction that was already rolled back", async () => {
    const root = mkdtempSync(join(tmpdir(), "arden-legacy-rev-"))
    try {
      const history = writeLegacyHistory(root)
      legacyTransaction(root, history, ["ROLLED_BACK"])
      writeFileSync(areas(root), "# Areas v1\nedited after the rollback\n")
      await openThen(root, (head) => expect(head).toBe(history.c1.id))
      expect(readFileSync(areas(root), "utf8")).toBe("# Areas v1\nedited after the rollback\n")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("an adopting legacy transaction never installs files and needs the working tree to match", async () => {
    const root = mkdtempSync(join(tmpdir(), "arden-legacy-rev-"))
    try {
      const history = writeLegacyHistory(root)
      legacyTransaction(root, history, ["ADOPTING"])
      writeFileSync(areas(root), "# Areas v1\n")
      await openThen(root, (head) => expect(head).toBe(history.c1.id))
      expect(readFileSync(areas(root), "utf8")).toBe("# Areas v1\n")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
    const adopted = mkdtempSync(join(tmpdir(), "arden-legacy-rev-"))
    try {
      const history = writeLegacyHistory(adopted)
      legacyTransaction(adopted, history, ["ADOPTING"])
      await openThen(adopted, (head) => expect(head).toBe(history.c2.id))
    } finally {
      rmSync(adopted, { recursive: true, force: true })
    }
  })

  test("a decided legacy transaction with a broken history changes no working file", () => {
    withLegacyHistory((root, history) => {
      legacyTransaction(root, history, ["DECIDED"])
      writeFileSync(areas(root), "# Areas v1\n")
      rmSync(join(root, ".managed-history", "objects", "blobs", sha256Hex(history.bodyV2)))
      importExpectingCorruption(root)
      expect(readFileSync(areas(root), "utf8")).toBe("# Areas v1\n")
    })
  })

  test("leaves a folder where a legacy transaction expected a file", async () => {
    const root = mkdtempSync(join(tmpdir(), "arden-legacy-rev-"))
    try {
      const history = writeLegacyHistory(root)
      legacyTransaction(root, history, ["DECIDED"])
      rmSync(areas(root))
      mkdirSync(areas(root))
      writeFileSync(join(areas(root), "kept.txt"), "mine")
      await openThen(root, (head) => expect(head).toBe(history.c2.id))
      expect(readFileSync(join(areas(root), "kept.txt"), "utf8")).toBe("mine")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  const writeLegacyReceipt = (root: string, key: string, commitId: string) => {
    const directory = join(root, ".managed-history", "idempotency")
    const keyHash = sha256Hex(new TextEncoder().encode(key))
    mkdirSync(directory, { recursive: true })
    writeFileSync(
      join(directory, `${keyHash}.jsonl`),
      `${JSON.stringify({ commit_id: commitId, key_hash: keyHash, request_hash: "f".repeat(64), version: 2 })}\n`
    )
  }

  test("keeps legacy idempotency receipts, also for a store imported before they were read", async () => {
    const root = mkdtempSync(join(tmpdir(), "arden-legacy-rev-"))
    try {
      const { c2 } = writeLegacyHistory(root)
      writeLegacyReceipt(root, "memory-content-step:first", c2.id)
      await useRepository(
        root,
        Effect.fn("verifyImportedReceipt")(function* (repo) {
          expect(yield* repo.idempotencyReceipt("memory-content-step:first")).toEqual({
            requestHash: "f".repeat(64),
            commitId: c2.id
          })
        })
      )

      const db = new DatabaseSync(join(root, ".managed-history", "revisions.db"))
      db.exec("DELETE FROM rev_meta; DELETE FROM rev_legacy_receipts")
      db.close()
      writeLegacyReceipt(root, "memory-content-step:second", c2.id)
      await useRepository(
        root,
        Effect.fn("verifyRepairedReceipts")(function* (repo) {
          expect((yield* repo.idempotencyReceipt("memory-content-step:first"))?.commitId).toBe(
            c2.id
          )
          expect((yield* repo.idempotencyReceipt("memory-content-step:second"))?.commitId).toBe(
            c2.id
          )
        })
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
