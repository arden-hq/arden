import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join } from "node:path"

import { sha256Hex } from "@arden-hq/std/hash"
import { Schema } from "effect"

import { CorruptRepositoryError } from "./errors.js"
import { validHash } from "./model.js"

const Hash = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))

const LegacyTransaction = Schema.Struct({
  kind: Schema.Literal("transaction"),
  old_head: Schema.NullOr(Hash),
  new_head: Hash,
  key_hash: Hash,
  request_hash: Hash,
  rows: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      old_blob: Schema.NullOr(Hash),
      new_blob: Schema.NullOr(Hash)
    })
  )
})

const decodeTransaction = Schema.decodeUnknownSync(Schema.fromJsonString(LegacyTransaction))

const MARKER = {
  prepared: "PREPARED",
  decided: join("markers", "DECIDED"),
  committed: join("markers", "COMMITTED"),
  adopting: join("markers", "ADOPTING")
} as const

export interface LegacyReceipt {
  readonly keyHash: string
  readonly requestHash: string
  readonly commitId: string
}

export interface LegacyRecovery {
  readonly head: string | null
  readonly receipts: ReadonlyArray<LegacyReceipt>
}

type LegacyRow = (typeof LegacyTransaction.Type)["rows"][number]

export const recoverLegacyTransactions = (options: {
  readonly historyRoot: string
  readonly workingRoot: string
  readonly head: string | null
}): LegacyRecovery => {
  const root = join(options.historyRoot, "transactions")
  if (!existsSync(root)) return { head: options.head, receipts: [] }
  let head = options.head
  const receipts: LegacyReceipt[] = []
  const ids = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  for (const id of ids) {
    if (!validHash(id))
      throw new CorruptRepositoryError({ message: `invalid legacy transaction directory: ${id}` })
    const directory = join(root, id)
    if (!existsSync(join(directory, MARKER.prepared))) continue
    const transaction = readTransaction(directory, id)
    const decided = [MARKER.decided, MARKER.committed, MARKER.adopting].some((marker) =>
      existsSync(join(directory, marker))
    )
    if (head !== transaction.old_head && head !== transaction.new_head)
      throw new CorruptRepositoryError({
        message: `legacy transaction ${id} does not match the current ref`
      })
    if (decided || head === transaction.new_head) {
      if (!existsSync(join(options.historyRoot, "commits", `${transaction.new_head}.jsonl`)))
        throw new CorruptRepositoryError({
          message: `legacy transaction ${id} names a missing commit`
        })
      transaction.rows.forEach((row, index) =>
        settleRow(options, directory, row, row.new_blob, ["publish"], index)
      )
      head = transaction.new_head
      receipts.push({
        keyHash: transaction.key_hash,
        requestHash: transaction.request_hash,
        commitId: transaction.new_head
      })
      continue
    }
    transaction.rows.forEach((row, index) =>
      settleRow(options, directory, row, row.old_blob, ["displaced", "backups"], index)
    )
  }
  return { head, receipts }
}

const readTransaction = (directory: string, id: string) => {
  const manifest = join(directory, "manifest.jsonl")
  if (!existsSync(manifest))
    throw new CorruptRepositoryError({ message: `legacy transaction ${id} has no manifest` })
  const bytes = readFileSync(manifest)
  if (sha256Hex(bytes) !== id)
    throw new CorruptRepositoryError({ message: `legacy transaction ${id} failed its hash` })
  try {
    return decodeTransaction(bytes.toString("utf8"))
  } catch {
    throw new CorruptRepositoryError({ message: `legacy transaction ${id} has an invalid shape` })
  }
}

const settleRow = (
  options: { readonly historyRoot: string; readonly workingRoot: string },
  directory: string,
  row: LegacyRow,
  wanted: string | null,
  artifacts: ReadonlyArray<string>,
  index: number
): void => {
  if (isAbsolute(row.path) || row.path.split("/").some((part) => part === ".." || part === ""))
    throw new CorruptRepositoryError({
      message: `legacy transaction has an unsafe path: ${row.path}`
    })
  const target = join(options.workingRoot, row.path)
  const current = existsSync(target) ? sha256Hex(readFileSync(target)) : null
  if (current === wanted) return
  if (wanted === null) {
    rmSync(target, { force: true })
    return
  }
  const source = [
    ...artifacts.map((kind) => join(directory, kind, index.toString().padStart(4, "0"))),
    join(options.historyRoot, "objects", "blobs", wanted)
  ].find((candidate) => existsSync(candidate) && sha256Hex(readFileSync(candidate)) === wanted)
  if (source === undefined)
    throw new CorruptRepositoryError({
      message: `legacy transaction has no copy of ${row.path} at ${wanted}`
    })
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, readFileSync(source))
}
