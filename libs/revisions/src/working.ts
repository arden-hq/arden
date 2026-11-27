import { lstat, mkdir, readdir, readFile, realpath, rmdir, stat, unlink } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

import { writeAtomic } from "@arden-hq/std/atomic-file"
import { errorMessage } from "@arden-hq/std/errors"
import { sha256Hex } from "@arden-hq/std/hash"
import { compareCodePoints } from "@arden-hq/std/json"
import { isWithin } from "@arden-hq/std/paths"
import { Clock, Effect, Result } from "effect"

import { RevisionStorageError, UnsafePathError, type RevisionError } from "./errors.js"
import { isActive, normalizeRelativePath, type ResourceVersion } from "./model.js"

export const WORKING_FILE_CHANGE_KIND = {
  changed: "changed",
  missing: "missing",
  unreadable: "unreadable"
} as const

export type WorkingFileChange =
  | {
      readonly kind: typeof WORKING_FILE_CHANGE_KIND.changed
      readonly resource: ResourceVersion
      readonly content: Uint8Array
    }
  | { readonly kind: typeof WORKING_FILE_CHANGE_KIND.missing; readonly resource: ResourceVersion }
  | {
      readonly kind: typeof WORKING_FILE_CHANGE_KIND.unreadable
      readonly resource: ResourceVersion
      readonly reason: string
    }

export type AdoptableWorkingChange = Exclude<
  WorkingFileChange,
  { readonly kind: typeof WORKING_FILE_CHANGE_KIND.unreadable }
>

export const UNTRACKED_FILE_KIND = {
  listed: "listed",
  read: "read",
  unreadable: "unreadable"
} as const

export type UntrackedFile =
  | { readonly kind: typeof UNTRACKED_FILE_KIND.listed; readonly path: string }
  | {
      readonly kind: typeof UNTRACKED_FILE_KIND.read
      readonly path: string
      readonly content: Uint8Array
    }
  | {
      readonly kind: typeof UNTRACKED_FILE_KIND.unreadable
      readonly path: string
      readonly reason: string
    }

export interface WorkingTreeStatus {
  readonly revision: string | null
  readonly changes: ReadonlyArray<WorkingFileChange>
  readonly untracked: ReadonlyArray<UntrackedFile>
}

export interface WorkingTreeStatusOptions {
  readonly readUntracked?: (path: string) => boolean
}

export interface WorkingScan {
  matched: ReadonlyMap<string, { readonly stamp: string; readonly blobId: string }>
  count: number
}

export const newWorkingScan = (): WorkingScan => ({ matched: new Map(), count: 0 })

interface WorkingStamp {
  readonly id: string
  readonly modifiedAt: number
}

const ENTRY_KIND = { file: "file", unreadable: "unreadable" } as const
type WorkingEntry =
  | {
      readonly kind: typeof ENTRY_KIND.file
      readonly path: string
      readonly stamp: WorkingStamp | undefined
    }
  | { readonly kind: typeof ENTRY_KIND.unreadable; readonly path: string; readonly reason: string }

const SETTLED_MS = 2_000
const FULL_SCAN_EVERY = 60
const TEMP_PREFIX = ".arden-"
const ENOENT = "ENOENT"
const PARENT_STATUS = { ok: "ok", missing: "missing" } as const

const isMissing = (cause: unknown): boolean =>
  typeof cause === "object" &&
  cause !== null &&
  "code" in cause &&
  (cause as { readonly code?: unknown }).code === ENOENT

const storageFail = (operation: string, cause: unknown): RevisionStorageError =>
  new RevisionStorageError({ message: `${operation}: ${errorMessage(cause)}`, cause })

const lstatOrNull = async (target: string) => {
  try {
    return await lstat(target)
  } catch (cause) {
    if (isMissing(cause)) return null
    throw cause
  }
}

const requireRegular = (
  target: string,
  info: Awaited<ReturnType<typeof lstat>>
): UnsafePathError | null => {
  if (info.isSymbolicLink()) return new UnsafePathError({ message: `file is a symlink: ${target}` })
  if (!info.isFile())
    return new UnsafePathError({ message: `path is not a regular file: ${target}` })
  if (info.nlink !== 1)
    return new UnsafePathError({ message: `file has unsupported hard links: ${target}` })
  return null
}

const walkParents = async (
  workingRoot: string,
  parentParts: readonly string[],
  create: boolean
): Promise<typeof PARENT_STATUS.ok | typeof PARENT_STATUS.missing | string> => {
  let current = workingRoot
  for (const part of parentParts) {
    current = join(current, part)
    let info = await lstatOrNull(current)
    if (info === null) {
      if (!create) return PARENT_STATUS.missing
      await mkdir(current, { mode: 0o700 })
      info = await lstat(current)
    }
    if (info.isSymbolicLink() || !info.isDirectory()) {
      return `repository path is not a directory: ${current}`
    }
  }
  return PARENT_STATUS.ok
}

const safeTarget = Effect.fn("RevisionWorking.safeTarget")(function* (
  workingRoot: string,
  historyRoot: string,
  relativePath: string
): Effect.fn.Return<
  { readonly target: string; readonly parts: readonly string[] },
  UnsafePathError
> {
  const normalized = yield* normalizeRelativePath(relativePath)
  const parts = normalized.split("/")
  const target = join(workingRoot, ...parts)
  if (isWithin(historyRoot, target)) {
    return yield* new UnsafePathError({
      message: `managed path enters repository history: ${relativePath}`
    })
  }
  return { target, parts }
})

export const resolveRoots = Effect.fn("RevisionWorking.resolveRoots")(function* (
  workingInput: string,
  historyInput?: string
): Effect.fn.Return<{ readonly workingRoot: string; readonly historyRoot: string }, RevisionError> {
  const workingCandidate = resolve(workingInput)
  const historyCandidate =
    historyInput === undefined ? join(workingCandidate, ".managed-history") : resolve(historyInput)
  const resolved = yield* Effect.tryPromise({
    try: async () => {
      await mkdir(workingCandidate, { recursive: true, mode: 0o700 })
      await mkdir(historyCandidate, { recursive: true, mode: 0o700 })
      const workingRoot = await realpath(workingCandidate)
      const historyRoot = await realpath(historyCandidate)
      const [workingInfo, historyInfo] = await Promise.all([stat(workingRoot), stat(historyRoot)])
      return { workingRoot, historyRoot, workingInfo, historyInfo }
    },
    catch: (cause) => storageFail("resolve repository roots", cause)
  })
  if (resolved.workingInfo.dev !== resolved.historyInfo.dev) {
    return yield* new UnsafePathError({
      message: "working and history roots must be on the same filesystem"
    })
  }
  const defaultHistory = join(resolved.workingRoot, ".managed-history")
  if (
    resolved.workingRoot === resolved.historyRoot ||
    isWithin(resolved.historyRoot, resolved.workingRoot) ||
    (isWithin(resolved.workingRoot, resolved.historyRoot) &&
      resolved.historyRoot !== defaultHistory)
  ) {
    return yield* new UnsafePathError({
      message: "history root must be separate or the default .managed-history child"
    })
  }
  return { workingRoot: resolved.workingRoot, historyRoot: resolved.historyRoot }
})

const readWorkingFile = Effect.fn("RevisionWorking.readWorkingFile")(function* (
  workingRoot: string,
  historyRoot: string,
  relativePath: string
): Effect.fn.Return<Uint8Array | null, RevisionStorageError | UnsafePathError> {
  const { target, parts } = yield* safeTarget(workingRoot, historyRoot, relativePath)
  const parent = yield* Effect.tryPromise({
    try: () => walkParents(workingRoot, parts.slice(0, -1), false),
    catch: (cause) => storageFail("inspect working parent", cause)
  })
  if (parent === PARENT_STATUS.missing) return null
  if (parent !== PARENT_STATUS.ok) return yield* new UnsafePathError({ message: parent })
  const info = yield* Effect.tryPromise({
    try: () => lstatOrNull(target),
    catch: (cause) => storageFail("stat working file", cause)
  })
  if (info === null) return null
  const invalid = requireRegular(target, info)
  if (invalid !== null) return yield* invalid
  return yield* Effect.tryPromise({
    try: async () => new Uint8Array(await readFile(target)),
    catch: (cause) => storageFail("read working file", cause)
  })
})

export const workingHash = Effect.fn("RevisionWorking.workingHash")(function* (
  workingRoot: string,
  historyRoot: string,
  relativePath: string
): Effect.fn.Return<string | null, RevisionStorageError | UnsafePathError> {
  const bytes = yield* readWorkingFile(workingRoot, historyRoot, relativePath)
  return bytes === null ? null : sha256Hex(bytes)
})

export const writeWorkingFile = Effect.fn("RevisionWorking.writeWorkingFile")(function* (
  workingRoot: string,
  historyRoot: string,
  relativePath: string,
  content: Uint8Array
): Effect.fn.Return<void, RevisionStorageError | UnsafePathError> {
  const { target, parts } = yield* safeTarget(workingRoot, historyRoot, relativePath)
  const parent = yield* Effect.tryPromise({
    try: () => walkParents(workingRoot, parts.slice(0, -1), true),
    catch: (cause) => storageFail("create working directory", cause)
  })
  if (parent !== PARENT_STATUS.ok) return yield* new UnsafePathError({ message: parent })
  const existing = yield* Effect.tryPromise({
    try: () => lstatOrNull(target),
    catch: (cause) => storageFail("inspect working target", cause)
  })
  if (existing !== null) {
    const invalid = requireRegular(target, existing)
    if (invalid !== null) return yield* invalid
  }
  yield* Effect.tryPromise({
    try: () => writeAtomic(target, content, { mode: 0o600 }),
    catch: (cause) => storageFail("write working file", cause)
  })
})

export const removeWorkingFile = Effect.fn("RevisionWorking.removeWorkingFile")(function* (
  workingRoot: string,
  historyRoot: string,
  relativePath: string
): Effect.fn.Return<void, RevisionStorageError | UnsafePathError> {
  const { target, parts } = yield* safeTarget(workingRoot, historyRoot, relativePath)
  const parent = yield* Effect.tryPromise({
    try: () => walkParents(workingRoot, parts.slice(0, -1), false),
    catch: (cause) => storageFail("inspect working parent", cause)
  })
  if (parent === PARENT_STATUS.missing) return
  if (parent !== PARENT_STATUS.ok) return yield* new UnsafePathError({ message: parent })
  yield* Effect.tryPromise({
    try: async () => {
      const info = await lstatOrNull(target)
      if (info === null || info.isSymbolicLink() || !info.isFile()) return
      await unlink(target)
      let current = dirname(target)
      while (current !== workingRoot && isWithin(workingRoot, current)) {
        try {
          await rmdir(current)
        } catch {
          break
        }
        current = dirname(current)
      }
    },
    catch: (cause) => storageFail("remove working file", cause)
  })
})

const listFolder = async (
  historyRoot: string,
  directory: string,
  prefix: string
): Promise<WorkingEntry[]> => {
  const names = (await readdir(directory)).sort(compareCodePoints)
  const entries: WorkingEntry[] = []
  for (const name of names) {
    const entry = join(directory, name)
    if (entry === historyRoot || name.startsWith(TEMP_PREFIX)) continue
    const relative = `${prefix}${name}`
    try {
      const info = await lstat(entry)
      if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) {
        entries.push({ kind: ENTRY_KIND.file, path: relative, stamp: undefined })
      } else if (info.isFile()) {
        entries.push({
          kind: ENTRY_KIND.file,
          path: relative,
          stamp: {
            id: `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}`,
            modifiedAt: info.mtimeMs
          }
        })
      } else {
        entries.push(...(await listFolder(historyRoot, entry, `${relative}/`)))
      }
    } catch (cause) {
      if (!isMissing(cause)) {
        entries.push({ kind: ENTRY_KIND.unreadable, path: relative, reason: errorMessage(cause) })
      }
    }
  }
  return entries
}

export const scanWorkingTree = Effect.fn("RevisionWorking.scanWorkingTree")(function* (
  workingRoot: string,
  historyRoot: string,
  scan: WorkingScan,
  revision: string | null,
  resources: ReadonlyMap<string, ResourceVersion>,
  statusOptions: WorkingTreeStatusOptions
): Effect.fn.Return<WorkingTreeStatus, RevisionStorageError | UnsafePathError> {
  const active = [...resources.values()]
    .filter(isActive)
    .sort((left, right) => compareCodePoints(left.resourceId, right.resourceId))
  const startedAt = yield* Clock.currentTimeMillis
  const rehashAll = scan.count % FULL_SCAN_EVERY === 0
  scan.count += 1
  const listing = yield* Effect.tryPromise({
    try: () => listFolder(historyRoot, workingRoot, ""),
    catch: (cause) => storageFail("list working tree", cause)
  })
  const stamps = new Map(
    listing.flatMap((entry) =>
      entry.kind === ENTRY_KIND.file && entry.stamp !== undefined
        ? [[entry.path, entry.stamp] as const]
        : []
    )
  )
  const changes: WorkingFileChange[] = []
  const stillMatched = new Map<string, { readonly stamp: string; readonly blobId: string }>()
  for (const resource of active) {
    const stamp = stamps.get(resource.path)
    const known = scan.matched.get(resource.path)
    if (
      !rehashAll &&
      stamp !== undefined &&
      known?.stamp === stamp.id &&
      known.blobId === resource.blobId
    ) {
      stillMatched.set(resource.path, known)
      continue
    }
    const read = yield* Effect.result(readWorkingFile(workingRoot, historyRoot, resource.path))
    if (Result.isFailure(read)) {
      changes.push({
        kind: WORKING_FILE_CHANGE_KIND.unreadable,
        resource,
        reason: read.failure.message
      })
    } else if (read.success === null) {
      changes.push({ kind: WORKING_FILE_CHANGE_KIND.missing, resource })
    } else if (sha256Hex(read.success) !== resource.blobId) {
      changes.push({ kind: WORKING_FILE_CHANGE_KIND.changed, resource, content: read.success })
    } else if (stamp !== undefined && stamp.modifiedAt < startedAt - SETTLED_MS) {
      stillMatched.set(resource.path, { stamp: stamp.id, blobId: resource.blobId })
    }
  }
  scan.matched = stillMatched

  const tracked = new Set(active.map((resource) => resource.path))
  const untracked: UntrackedFile[] = []
  for (const entry of listing) {
    if (tracked.has(entry.path)) continue
    if (
      entry.kind === ENTRY_KIND.unreadable ||
      statusOptions.readUntracked?.(entry.path) !== true
    ) {
      untracked.push(
        entry.kind === ENTRY_KIND.file
          ? { kind: UNTRACKED_FILE_KIND.listed, path: entry.path }
          : entry
      )
      continue
    }
    const read = yield* Effect.result(readWorkingFile(workingRoot, historyRoot, entry.path))
    if (Result.isFailure(read)) {
      untracked.push({
        kind: UNTRACKED_FILE_KIND.unreadable,
        path: entry.path,
        reason: read.failure.message
      })
    } else if (read.success !== null) {
      untracked.push({ kind: UNTRACKED_FILE_KIND.read, path: entry.path, content: read.success })
    }
  }
  return { revision, changes, untracked }
})
