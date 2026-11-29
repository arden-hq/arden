import {
  STORAGE_FILE_KIND,
  type StorageCategoryId,
  type StorageFile
} from "@arden-hq/protocol/storage"
import { sha256Hex } from "@arden-hq/std/hash"
import { Effect, Schema } from "effect"
import type { Stats } from "node:fs"
import { lstat, readdir } from "node:fs/promises"
import { join, relative } from "node:path"
import { isErrnoCode } from "../fs/private-store.js"
import { SQLITE_SEARCH_FILENAME } from "../persistence/sqlite/deps.js"

const StorageOperationSchema = Schema.Literals([
  "overview",
  "preview",
  "execute",
  "update_settings",
  "tidy"
] as const)

export type StorageOperation = typeof StorageOperationSchema.Type

export class StorageError extends Schema.TaggedError<StorageError>()("StorageError", {
  operation: StorageOperationSchema,
  reason: Schema.Literals(["invalid", "not_found", "conflict", "storage"] as const),
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect())
}) {}

export const storageError = (
  operation: StorageOperation,
  reason: StorageError["reason"],
  message: string,
  cause?: unknown
): StorageError =>
  new StorageError({
    operation,
    reason,
    message,
    ...(cause === undefined ? {} : { cause })
  })

export type RootBucket = "database" | Exclude<StorageCategoryId, "channels">

export const STORAGE_ROOT_ENTRY_KIND = { known: "known", unknown: "unknown" } as const

type RootEntry =
  | {
      readonly kind: typeof STORAGE_ROOT_ENTRY_KIND.known
      readonly bucket: RootBucket
      readonly lifecycle: string
    }
  | { readonly kind: typeof STORAGE_ROOT_ENTRY_KIND.unknown; readonly bucket: "other" }

const ROOT_ENTRIES: Record<string, Extract<RootEntry, { readonly kind: "known" }>> = {
  memory: {
    kind: "known",
    bucket: "knowledge",
    lifecycle: "Wiki pages and history. Managed in Knowledge."
  },
  skills: { kind: "known", bucket: "skills", lifecycle: "Installed skills. Managed in Skills." },
  conversations: {
    kind: "known",
    bucket: "chats",
    lifecycle: "Chat artifacts. Removed with their Chat."
  },
  "managed-outputs": {
    kind: "known",
    bucket: "chats",
    lifecycle: "Durable tool outputs. Removed only after their owning Session references are gone."
  },
  uploads: {
    kind: "known",
    bucket: "chats",
    lifecycle:
      "Copies of files attached from Downloads, the Trash or a temporary folder, so their chats can still read them. Removed when no remaining Chat names them; a copy never sent goes a day after it was attached."
  },
  [SQLITE_SEARCH_FILENAME]: {
    kind: "known",
    bucket: "housekeeping",
    lifecycle:
      "Derived transcript and Wiki search. Rebuilt from operational records and Wiki revisions."
  },
  research: {
    kind: "known",
    bucket: "agents",
    lifecycle: "Research workspaces that agents refer to."
  },
  logs: {
    kind: "known",
    bucket: "housekeeping",
    lifecycle: "Service logs. Rotated diagnostics, not operational history."
  },
  "directives.json": {
    kind: "known",
    bucket: "housekeeping",
    lifecycle: "Old copy of the global instructions, kept after they moved to AGENTS.md."
  },
  "bash-permissions.json": {
    kind: "known",
    bucket: "housekeeping",
    lifecycle: "Saved command permissions."
  },
  "google-oauth-client.json": {
    kind: "known",
    bucket: "housekeeping",
    lifecycle: "Connection configuration. Restore separately from exports."
  },
  "ui-settings.json": { kind: "known", bucket: "housekeeping", lifecycle: "App preferences." },
  "models.json": { kind: "known", bucket: "housekeeping", lifecycle: "Model configuration." }
}

const isDatabaseFile = (name: string, databaseName: string): boolean =>
  name === databaseName || name === `${databaseName}-wal` || name === `${databaseName}-shm`

export const classifyStorageRootEntry = (name: string, databaseName: string | null): RootEntry => {
  if (databaseName !== null && isDatabaseFile(name, databaseName)) {
    return {
      kind: STORAGE_ROOT_ENTRY_KIND.known,
      bucket: "database",
      lifecycle: "Active database and companion files. Never delete while Arden runs."
    }
  }
  const key = isDatabaseFile(name, SQLITE_SEARCH_FILENAME) ? SQLITE_SEARCH_FILENAME : name
  const entry = Object.hasOwn(ROOT_ENTRIES, key) ? ROOT_ENTRIES[key] : undefined
  return entry ?? { kind: STORAGE_ROOT_ENTRY_KIND.unknown, bucket: "other" }
}

export interface ScanFileSystem {
  readonly lstat: typeof lstat
  readonly readdir: typeof readdir
}

const nodeFileSystem: ScanFileSystem = { lstat, readdir }

const ifThere = async <A>(read: Promise<A>): Promise<A | null> => {
  try {
    return await read
  } catch (cause) {
    if (isErrnoCode(cause, "ENOENT")) return null
    throw cause
  }
}

export interface CategoryTally {
  totalBytes: number
  itemCount: number
}

interface StorageUnitMember {
  readonly name: string
  readonly path: string
  readonly kind: StorageFile["kind"]
  readonly sizeBytes: number
  readonly modifiedMilliseconds: number
  readonly fingerprint: string
}

export interface StorageUnit {
  readonly id: string
  readonly name: string
  readonly members: ReadonlyArray<StorageUnitMember>
  readonly sizeBytes: number
  readonly modifiedMilliseconds: number
}

export const filesystem = <A>(
  operation: StorageOperation,
  message: string,
  run: () => Promise<A>
): Effect.Effect<A, StorageError> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => storageError(operation, "storage", message, cause)
  })

export const addSafe = (current: number, next: number): number => {
  const total = current + next
  if (!Number.isSafeInteger(total) || total < 0)
    throw new Error("Storage size exceeds the supported range")
  return total
}

const requireFileSize = (status: Stats): number => {
  if (!Number.isSafeInteger(status.size) || status.size < 0)
    throw new Error("Storage file size is invalid")
  return status.size
}

const unitKind = (status: Stats): StorageUnitMember["kind"] | null => {
  if (status.isFile()) return STORAGE_FILE_KIND.file
  if (status.isDirectory()) return STORAGE_FILE_KIND.directory
  return null
}

const fingerprintType = (status: Stats): string => {
  if (status.isFile()) return "file"
  if (status.isDirectory()) return "directory"
  if (status.isSymbolicLink()) return "symlink"
  return "other"
}

export const scanInventoryUnsafe = async (
  root: string,
  databaseName: string | null,
  fs: ScanFileSystem = nodeFileSystem
): Promise<Record<RootBucket, CategoryTally>> => {
  const rootStatus = await fs.lstat(root)
  if (!rootStatus.isDirectory() || rootStatus.isSymbolicLink())
    throw new Error("Arden storage root is not a directory")
  const tallies: Record<RootBucket, CategoryTally> = {
    database: { totalBytes: 0, itemCount: 0 },
    chats: { totalBytes: 0, itemCount: 0 },
    agents: { totalBytes: 0, itemCount: 0 },
    knowledge: { totalBytes: 0, itemCount: 0 },
    skills: { totalBytes: 0, itemCount: 0 },
    housekeeping: { totalBytes: 0, itemCount: 0 },
    other: { totalBytes: 0, itemCount: 0 }
  }
  const directories = (await fs.readdir(root, { withFileTypes: true })).map((entry) => ({
    path: join(root, entry.name),
    category: classifyStorageRootEntry(entry.name, databaseName).bucket
  }))
  for (let next = directories.pop(); next !== undefined; next = directories.pop()) {
    const status = await ifThere(fs.lstat(next.path))
    if (status === null || status.isSymbolicLink()) continue
    if (status.isFile()) {
      const tally = tallies[next.category]
      tally.totalBytes = addSafe(tally.totalBytes, requireFileSize(status))
      tally.itemCount = addSafe(tally.itemCount, 1)
      continue
    }
    if (!status.isDirectory()) continue
    for (const entry of (await ifThere(fs.readdir(next.path, { withFileTypes: true }))) ?? [])
      directories.push({ path: join(next.path, entry.name), category: next.category })
  }
  return tallies
}

const scanUnitMemberUnsafe = async (
  path: string,
  name: string,
  fs: ScanFileSystem
): Promise<StorageUnitMember | null> => {
  const rootStatus = await ifThere(fs.lstat(path))
  if (rootStatus === null || rootStatus.isSymbolicLink()) return null
  const kind = unitKind(rootStatus)
  if (kind === null) return null
  let sizeBytes = rootStatus.isFile() ? requireFileSize(rootStatus) : 0
  let modifiedMilliseconds = rootStatus.mtimeMs
  const entries = rootStatus.isDirectory() ? [path] : []
  const fingerprintEntries: Array<{
    readonly path: string
    readonly type: string
    readonly device: number
    readonly inode: number
    readonly size: number
    readonly modifiedMilliseconds: number
    readonly changedMilliseconds: number
  }> = []
  const record = (entryPath: string, status: Stats): void => {
    fingerprintEntries.push({
      path: entryPath === path ? "." : relative(path, entryPath),
      type: fingerprintType(status),
      device: status.dev,
      inode: status.ino,
      size: status.size,
      modifiedMilliseconds: status.mtimeMs,
      changedMilliseconds: status.ctimeMs
    })
  }
  record(path, rootStatus)
  for (let directory = entries.pop(); directory !== undefined; directory = entries.pop()) {
    for (const child of (await ifThere(fs.readdir(directory, { withFileTypes: true }))) ?? []) {
      const childPath = join(directory, child.name)
      const status = await ifThere(fs.lstat(childPath))
      if (status === null) continue
      record(childPath, status)
      if (status.isSymbolicLink()) continue
      modifiedMilliseconds = Math.max(modifiedMilliseconds, status.mtimeMs)
      if (status.isFile()) sizeBytes = addSafe(sizeBytes, requireFileSize(status))
      else if (status.isDirectory()) entries.push(childPath)
    }
  }
  return {
    name,
    path,
    kind,
    sizeBytes,
    modifiedMilliseconds,
    fingerprint: sha256Hex(
      JSON.stringify(fingerprintEntries.sort((left, right) => left.path.localeCompare(right.path)))
    )
  }
}

export const scanStorageUnitsUnsafe = async (
  root: string,
  fs: ScanFileSystem = nodeFileSystem
): Promise<ReadonlyArray<StorageUnit>> => {
  const status = await ifThere(fs.lstat(root))
  if (status === null) return []
  if (!status.isDirectory() || status.isSymbolicLink())
    throw new Error("Arden storage root is not a directory")
  const entries = await fs.readdir(root, { withFileTypes: true })
  const names = new Set(entries.map((entry) => entry.name))
  const units: Array<StorageUnit> = []
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const sidecarBase =
      entry.name.endsWith("-wal") || entry.name.endsWith("-shm") ? entry.name.slice(0, -4) : null
    if (sidecarBase !== null && names.has(sidecarBase)) continue
    const memberNames =
      names.has(`${entry.name}-wal`) || names.has(`${entry.name}-shm`)
        ? [entry.name, `${entry.name}-wal`, `${entry.name}-shm`].filter((name) => names.has(name))
        : [entry.name]
    const members: Array<StorageUnitMember> = []
    let valid = true
    for (const memberName of memberNames) {
      const member = await scanUnitMemberUnsafe(join(root, memberName), memberName, fs)
      if (member === null) {
        valid = false
        break
      }
      members.push(member)
    }
    if (valid) {
      units.push({
        id: sha256Hex(
          JSON.stringify({
            name: entry.name,
            members: members.map((member) => ({
              name: member.name,
              fingerprint: member.fingerprint
            }))
          })
        ),
        name: entry.name,
        members,
        sizeBytes: members.reduce((total, member) => addSafe(total, member.sizeBytes), 0),
        modifiedMilliseconds: members.reduce(
          (latest, member) => Math.max(latest, member.modifiedMilliseconds),
          0
        )
      })
    }
  }
  return units.sort(
    (left, right) =>
      right.modifiedMilliseconds - left.modifiedMilliseconds || left.name.localeCompare(right.name)
  )
}
