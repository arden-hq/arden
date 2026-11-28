import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { dirname, isAbsolute, join } from "node:path"

import { ERRNO, isErrnoCode } from "@arden-hq/std/errors"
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
  adopting: join("markers", "ADOPTING"),
  rolledBack: join("markers", "ROLLED_BACK")
} as const

export interface LegacyReceipt {
  readonly keyHash: string
  readonly requestHash: string
  readonly commitId: string
}

export type LegacyFileAction =
  | {
      readonly kind: "write"
      readonly target: string
      readonly from: string | null
      readonly bytes: Uint8Array
    }
  | { readonly kind: "remove"; readonly target: string; readonly from: string }

export interface LegacyRecovery {
  readonly head: string | null
  readonly receipts: ReadonlyArray<LegacyReceipt>
  readonly actions: ReadonlyArray<LegacyFileAction>
}

type LegacyRow = (typeof LegacyTransaction.Type)["rows"][number]

const FOREIGN = Symbol("foreign")
type FileState = string | null | typeof FOREIGN

const fileState = (target: string): FileState => {
  try {
    const info = lstatSync(target)
    return info.isFile() && info.nlink === 1 ? sha256Hex(readFileSync(target)) : FOREIGN
  } catch (cause) {
    if (isErrnoCode(cause, ERRNO.ENOENT)) return null
    if (isErrnoCode(cause, ERRNO.ENOTDIR)) return FOREIGN
    throw cause
  }
}

const rowIndexName = (index: number): string => index.toString().padStart(4, "0")

export const recoverLegacyTransactions = (options: {
  readonly historyRoot: string
  readonly workingRoot: string
  readonly head: string | null
}): LegacyRecovery => {
  const root = join(options.historyRoot, "transactions")
  if (!existsSync(root)) return { head: options.head, receipts: [], actions: [] }
  let head = options.head
  const receipts: LegacyReceipt[] = []
  const actions: LegacyFileAction[] = []
  const ids = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  for (const id of ids) {
    if (!validHash(id))
      throw new CorruptRepositoryError({ message: `invalid legacy transaction directory: ${id}` })
    const directory = join(root, id)
    if (!existsSync(join(directory, MARKER.prepared))) continue
    if (existsSync(join(directory, MARKER.rolledBack))) continue
    const transaction = readTransaction(directory, id)
    const marked = (marker: string) => existsSync(join(directory, marker))
    const decided = marked(MARKER.decided) || marked(MARKER.committed)
    const adopting = marked(MARKER.adopting)
    if (head !== transaction.old_head && head !== transaction.new_head)
      throw new CorruptRepositoryError({
        message: `legacy transaction ${id} does not match the current ref`
      })
    if (decided || adopting || head === transaction.new_head) {
      if (!existsSync(join(options.historyRoot, "commits", `${transaction.new_head}.jsonl`)))
        throw new CorruptRepositoryError({
          message: `legacy transaction ${id} names a missing commit`
        })
      const installed = adopting
        ? transaction.rows.every(
            (row) => fileState(workingPath(options.workingRoot, row)) === row.new_blob
          )
        : true
      if (!installed && !decided) {
        head = transaction.old_head
        continue
      }
      if (!adopting)
        actions.push(
          ...settleRows(options, directory, transaction.rows, {
            wanted: (row) => row.new_blob,
            opposite: (row) => row.old_blob,
            artifacts: ["publish"],
            restoresAbsent: false
          })
        )
      head = transaction.new_head
      receipts.push({
        keyHash: transaction.key_hash,
        requestHash: transaction.request_hash,
        commitId: transaction.new_head
      })
      continue
    }
    actions.push(
      ...settleRows(options, directory, transaction.rows, {
        wanted: (row) => row.old_blob,
        opposite: (row) => row.new_blob,
        artifacts: ["displaced", "backups"],
        restoresAbsent: true
      })
    )
  }
  return { head, receipts, actions }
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

const workingPath = (workingRoot: string, row: LegacyRow): string => {
  if (isAbsolute(row.path) || row.path.split("/").some((part) => part === ".." || part === ""))
    throw new CorruptRepositoryError({
      message: `legacy transaction has an unsafe path: ${row.path}`
    })
  return join(workingRoot, row.path)
}

const settleRows = (
  options: { readonly historyRoot: string; readonly workingRoot: string },
  directory: string,
  rows: ReadonlyArray<LegacyRow>,
  side: {
    readonly wanted: (row: LegacyRow) => string | null
    readonly opposite: (row: LegacyRow) => string | null
    readonly artifacts: ReadonlyArray<string>
    readonly restoresAbsent: boolean
  }
): ReadonlyArray<LegacyFileAction> =>
  rows.flatMap((row, index): ReadonlyArray<LegacyFileAction> => {
    const target = workingPath(options.workingRoot, row)
    const wanted = side.wanted(row)
    const opposite = side.opposite(row)
    const current = fileState(target)
    if (current === FOREIGN || current === wanted) return []
    const displaced = existsSync(join(directory, "displaced", rowIndexName(index)))
    const ours = current === opposite || (current === null && (side.restoresAbsent || displaced))
    if (!ours) return []
    if (wanted === null) return current === null ? [] : [{ kind: "remove", target, from: current }]
    const source = [
      ...side.artifacts.map((kind) => join(directory, kind, rowIndexName(index))),
      join(options.historyRoot, "objects", "blobs", wanted)
    ].find((candidate) => existsSync(candidate) && sha256Hex(readFileSync(candidate)) === wanted)
    if (source === undefined)
      throw new CorruptRepositoryError({
        message: `legacy transaction has no copy of ${row.path} at ${wanted}`
      })
    return [{ kind: "write", target, from: current, bytes: new Uint8Array(readFileSync(source)) }]
  })

export const applyLegacyFileActions = (actions: ReadonlyArray<LegacyFileAction>): void => {
  const ordered = [
    ...actions.filter((action) => action.kind === "remove"),
    ...actions.filter((action) => action.kind === "write")
  ]
  for (const action of ordered) {
    const current = fileState(action.target)
    if (current === FOREIGN) continue
    if (action.kind === "remove") {
      if (current === action.from) rmSync(action.target, { force: true })
      continue
    }
    if (current !== action.from) continue
    try {
      mkdirSync(dirname(action.target), { recursive: true })
      writeFileSync(action.target, action.bytes)
    } catch (cause) {
      if (
        isErrnoCode(cause, ERRNO.ENOTDIR) ||
        isErrnoCode(cause, ERRNO.EISDIR) ||
        isErrnoCode(cause, ERRNO.EEXIST)
      )
        continue
      throw cause
    }
  }
}
