import { publishAtomicDirectory, writeAtomic } from "@arden-hq/std/atomic-file"
import { parseJsonText } from "@arden-hq/protocol/common"
import { hashFile, sha256Hex } from "@arden-hq/std/hash"
import { isPublishTemporary, publishNoReplace } from "@arden-hq/std/publish"
import { createReadStream, realpathSync } from "node:fs"
import { chmod, lstat, mkdtemp, readFile, readdir, rm, unlink } from "node:fs/promises"
import path from "node:path"
import { StringDecoder } from "node:string_decoder"

import { ensurePrivateDir, isErrnoCode, PrivateFileError, syncDir } from "../../fs/private-store.js"
import {
  MANAGED_OBJECT_HASH,
  MANAGED_REF_KIND,
  managedObjectRef,
  managedShortRef,
  matchesManagedShortRef,
  readManagedObjectRef,
  readManagedShortRef,
  type ManagedObjectFormat
} from "./ref.js"
import {
  MANAGED_OBJECT_KIND,
  isManagedObjectSource,
  managedObjectRefParts,
  readManagedObjectDescriptor,
  type ManagedObjectDescriptor,
  type ManagedObjectSource
} from "./descriptor.js"

interface ManagedObjectMeta {
  readonly ref: string
  readonly sha256: string
  readonly bytes: number
  readonly format: ManagedObjectFormat
  readonly userAuthored?: boolean | undefined
}

interface ManagedObjectGrepMatch {
  readonly line: number
  readonly text: string
  readonly clipped: boolean
}

export interface ManagedObjectStore {
  readonly publish: (input: {
    readonly sessionId: string
    readonly text: string
    readonly format: ManagedObjectFormat
    readonly source: ManagedObjectSource
  }) => Promise<ManagedObjectDescriptor>
  readonly read: (input: { readonly sessionId: string; readonly ref: string }) => Promise<string>
  readonly meta: (input: {
    readonly sessionId: string
    readonly ref: string
  }) => Promise<ManagedObjectMeta>
  readonly countLines: (input: {
    readonly sessionId: string
    readonly ref: string
  }) => Promise<number>
  readonly readSlice: (input: {
    readonly sessionId: string
    readonly ref: string
    readonly offset: number
    readonly limit: number
  }) => Promise<{ readonly text: string; readonly truncated: boolean }>
  readonly readLines: (input: {
    readonly sessionId: string
    readonly ref: string
    readonly fromLine: number
    readonly count: number
    readonly maxChars: number
  }) => Promise<ReadonlyArray<string>>
  readonly grep: (input: {
    readonly sessionId: string
    readonly ref: string
    readonly pattern: string
    readonly limit: number
    readonly ignoreCase: boolean
    readonly maxLineChars: number
  }) => Promise<ReadonlyArray<ManagedObjectGrepMatch>>
  readonly readRef: (ref: string) => Promise<string>
  readonly attach: (input: {
    readonly descriptor: ManagedObjectDescriptor
    readonly sessionId: string
    readonly source?: ManagedObjectSource
  }) => Promise<ManagedObjectDescriptor>
  readonly grantToNewSession: (input: {
    readonly parentSessionId: string
    readonly childSessionId: string
    readonly refs: ReadonlyArray<string>
  }) => Promise<void>
  readonly ownerDigests: (sessionId: string) => Promise<ReadonlyArray<string>>
  readonly resolve: (input: {
    readonly sessionId: string
    readonly ref: string
  }) => Promise<string | undefined>
  readonly size: (input: {
    readonly sessionId: string
    readonly ref: string
  }) => Promise<number | undefined>
  readonly removeRef: (input: {
    readonly sessionId: string
    readonly ref: string
  }) => Promise<boolean>
  readonly removeOwner: (sessionId: string) => Promise<void>
  readonly collectDigest: (digest: string) => Promise<boolean>
}

export const isManagedObjectRef = (ref: string): boolean =>
  readManagedObjectRef(ref).kind !== MANAGED_REF_KIND.other

const REF_FILE = /^([a-f0-9]{64})\.(text|json)\.json$/u

const assertDirs = async (dirs: ReadonlyArray<string>): Promise<void> => {
  for (const dir of dirs) {
    const info = await lstat(dir)
    if (info.isSymbolicLink() || !info.isDirectory())
      throw new Error("Unsafe managed-output directory")
  }
}

const assertFile = async (file: string) => {
  const info = await lstat(file)
  if (info.isSymbolicLink() || !info.isFile()) throw new Error("Unsafe managed-output file")
  return info
}

const ensurePrivate = async (directory: string): Promise<void> => {
  const created = await ensurePrivateDir(directory).catch((cause: unknown) => {
    if (cause instanceof PrivateFileError)
      throw new Error("Managed-output directory is unsafe", { cause })
    throw cause
  })
  if (created !== undefined) await syncDir(path.dirname(created))
}

const publishImmutable = async (target: string, bytes: Buffer): Promise<void> => {
  await ensurePrivate(path.dirname(target))
  if (!(await publishNoReplace(target, bytes))) {
    const info = await lstat(target)
    if (info.isSymbolicLink() || !info.isFile() || !(await readFile(target)).equals(bytes)) {
      throw new Error("Managed-output destination differs from immutable content")
    }
  }
  await chmod(target, 0o600)
  await syncDir(path.dirname(target))
}

export const makeManagedObjectStore = (root: string): ManagedObjectStore => {
  if (!path.isAbsolute(root)) throw new Error("Managed-output root must be absolute")
  const resolved = path.resolve(root)
  const dir = path.join(realpathSync(path.dirname(resolved)), path.basename(resolved))
  const objectsDir = path.join(dir, "objects")
  const refsDir = path.join(dir, "refs")
  const objectFile = (digest: string) => path.join(objectsDir, digest.slice(0, 2), digest)
  const refFile = (owner: string, digest: string, format: ManagedObjectFormat) =>
    path.join(refsDir, owner, `${digest}.${format}.json`)
  const lineCountCache = new Map<string, number>()
  const ownerIndex = new Map<string, Map<string, Set<string>>>()

  const indexOwnerRef = (owner: string, digest: string, format: ManagedObjectFormat): void => {
    const bucket = ownerIndex.get(owner)
    if (bucket === undefined) return
    const key = managedShortRef({ digest, format })
    const set = bucket.get(key)
    if (set === undefined) bucket.set(key, new Set([digest]))
    else set.add(digest)
  }

  const unindexOwnerRef = (owner: string, digest: string, format: ManagedObjectFormat): void => {
    const bucket = ownerIndex.get(owner)
    if (bucket === undefined) return
    const key = managedShortRef({ digest, format })
    const set = bucket.get(key)
    if (set === undefined) return
    set.delete(digest)
    if (set.size === 0) bucket.delete(key)
  }

  const verifyMeta = async (
    owner: string,
    digest: string,
    format: ManagedObjectFormat,
    expected?: { readonly ref: string; readonly bytes: number }
  ): Promise<{ readonly meta: ManagedObjectMeta; readonly objectPath: string }> => {
    await assertDirs([
      dir,
      refsDir,
      path.join(refsDir, owner),
      objectsDir,
      path.join(objectsDir, digest.slice(0, 2))
    ])
    const rPath = refFile(owner, digest, format)
    await assertFile(rPath)
    const saved: unknown = parseJsonText(await readFile(rPath, "utf8"))
    const ref = managedObjectRef({ owner, digest, format })
    if (
      typeof saved !== "object" ||
      saved === null ||
      !("ref" in saved) ||
      saved.ref !== ref ||
      !("bytes" in saved) ||
      typeof saved.bytes !== "number" ||
      !Number.isSafeInteger(saved.bytes) ||
      saved.bytes < 0 ||
      ("sha256" in saved && saved.sha256 !== digest) ||
      ("format" in saved && saved.format !== format) ||
      ("owner_session_hash" in saved && saved.owner_session_hash !== owner) ||
      (expected !== undefined && (saved.ref !== expected.ref || saved.bytes !== expected.bytes))
    ) {
      throw new Error("Managed-output owner ref is invalid")
    }
    const obj = objectFile(digest)
    const info = await assertFile(obj)
    if (info.size !== saved.bytes) throw new Error("Managed-output object is missing or corrupt")
    const userAuthored = "user_authored" in saved && saved.user_authored === true
    return {
      meta: {
        ref,
        sha256: digest,
        bytes: saved.bytes,
        format,
        ...(userAuthored ? { userAuthored: true } : {})
      },
      objectPath: obj
    }
  }

  const readVerified = async (
    owner: string,
    digest: string,
    format: ManagedObjectFormat,
    expected?: { readonly ref: string; readonly bytes: number }
  ): Promise<string> => {
    const { objectPath } = await verifyMeta(owner, digest, format, expected)
    const bytes = await readFile(objectPath)
    if (sha256Hex(bytes) !== digest) throw new Error("Managed-output object hash differs")
    const text = bytes.toString("utf8")
    if (!Buffer.from(text, "utf8").equals(bytes))
      throw new Error("Managed-output object is not UTF-8")
    return text
  }

  const ownedParts = (sessionId: string, ref: string) => {
    const parsed = managedObjectRefParts(ref)
    if (parsed === undefined || parsed.owner !== sha256Hex(sessionId))
      throw new Error("Managed-output ref is not owned by this Session")
    return parsed
  }

  const ownerRecord = (
    owner: string,
    digest: string,
    format: ManagedObjectFormat,
    bytes: number,
    userAuthored = false
  ) =>
    Buffer.from(
      JSON.stringify({
        ref: managedObjectRef({ owner, digest, format }),
        sha256: digest,
        bytes,
        format,
        owner_session_hash: owner,
        ...(userAuthored ? { user_authored: true } : {})
      }),
      "utf8"
    )

  const publishOwnerRef = async (
    target: string,
    owner: string,
    digest: string,
    format: ManagedObjectFormat,
    bytes: number,
    userAuthored: boolean
  ): Promise<void> => {
    await ensurePrivate(path.dirname(target))
    const next = ownerRecord(owner, digest, format, bytes, userAuthored)
    if (await publishNoReplace(target, next)) {
      await chmod(target, 0o600)
      await syncDir(path.dirname(target))
      return
    }
    const info = await assertFile(target)
    const existing: unknown = parseJsonText(await readFile(target, "utf8"))
    const ref = managedObjectRef({ owner, digest, format })
    if (
      typeof existing !== "object" ||
      existing === null ||
      !("ref" in existing) ||
      existing.ref !== ref ||
      !("bytes" in existing) ||
      existing.bytes !== bytes ||
      info.size === 0
    ) {
      throw new Error("Managed-output destination differs from immutable content")
    }
    const alreadyUser = "user_authored" in existing && existing.user_authored === true
    if (userAuthored && !alreadyUser) {
      await writeAtomic(target, next, { mode: 0o600 })
    }
  }

  const grantToNewSession: ManagedObjectStore["grantToNewSession"] = async (input) => {
    const owner = sha256Hex(input.childSessionId)
    const refs = [...new Set(input.refs)].map((ref) => ownedParts(input.parentSessionId, ref))
    if (refs.length === 0) return
    const destination = path.join(refsDir, owner)
    const existing = await lstat(destination).catch((cause: unknown) => {
      if (isErrnoCode(cause, "ENOENT")) return undefined
      throw cause
    })
    if (existing !== undefined)
      throw new Error("Managed-output child already has an owner directory")
    const stage = await mkdtemp(path.join(dir, ".grant-"))
    let published = false
    try {
      for (const { owner: parent, digest, format } of refs) {
        const { meta, objectPath } = await verifyMeta(parent, digest, format)
        await verifyObjectDigest(objectPath, meta.sha256, meta.bytes)
        await publishImmutable(
          path.join(stage, `${digest}.${format}.json`),
          ownerRecord(owner, digest, format, meta.bytes, meta.userAuthored === true)
        )
      }
      await publishAtomicDirectory(stage, destination)
      published = true
      await syncDir(refsDir)
      ownerIndex.delete(owner)
    } catch (cause) {
      await rm(published ? destination : stage, { recursive: true, force: true })
      if (published) await syncDir(refsDir)
      throw cause
    }
  }

  const publish: ManagedObjectStore["publish"] = async (input) => {
    if (input.sessionId.length === 0 || !isManagedObjectSource(input.source))
      throw new Error("Invalid managed-output owner or source")
    const bytes = Buffer.from(input.text, "utf8")
    const owner = sha256Hex(input.sessionId)
    const digest = sha256Hex(bytes)
    const descriptor: ManagedObjectDescriptor = {
      kind: MANAGED_OBJECT_KIND,
      ref: managedObjectRef({ owner, digest, format: input.format }),
      sha256: digest,
      bytes: bytes.byteLength,
      format: input.format,
      owner_session_hash: owner,
      source: input.source
    }
    await ensurePrivate(dir)
    await ensurePrivate(objectsDir)
    await ensurePrivate(refsDir)
    await publishImmutable(objectFile(digest), bytes)
    await publishOwnerRef(
      refFile(owner, digest, input.format),
      owner,
      digest,
      input.format,
      descriptor.bytes,
      input.source.kind === "user_message"
    )
    indexOwnerRef(owner, digest, input.format)
    return descriptor
  }

  const readRef: ManagedObjectStore["readRef"] = async (ref) => {
    const parsed = managedObjectRefParts(ref)
    if (parsed === undefined) throw new Error("Managed-output ref is invalid")
    return readVerified(parsed.owner, parsed.digest, parsed.format)
  }

  const loadOwnerEntries = async (
    sessionId: string
  ): Promise<ReadonlyArray<{ readonly digest: string; readonly format: ManagedObjectFormat }>> => {
    if (sessionId.length === 0) throw new Error("Invalid managed-output owner")
    const owner = sha256Hex(sessionId)
    const ownerDir = path.join(refsDir, owner)
    try {
      await assertDirs([dir, refsDir, ownerDir])
    } catch (cause) {
      if (isErrnoCode(cause, "ENOENT")) return []
      throw cause
    }
    const entries: Array<{ readonly digest: string; readonly format: ManagedObjectFormat }> = []
    for (const entry of await readdir(ownerDir, { withFileTypes: true })) {
      if (entry.isFile() && isPublishTemporary(entry.name)) continue
      const match = REF_FILE.exec(entry.name)
      const digest = match?.[1]
      const format = match?.[2] as ManagedObjectFormat | undefined
      if (digest === undefined || format === undefined || !entry.isFile() || entry.isSymbolicLink())
        throw new Error("Unsafe managed-output ref entry")
      entries.push({ digest, format })
    }
    return entries
  }

  const ownerDigests: ManagedObjectStore["ownerDigests"] = async (sessionId) => {
    const entries = await loadOwnerEntries(sessionId)
    return [...new Set(entries.map((entry) => entry.digest))]
  }

  const ensureOwnerIndex = async (sessionId: string): Promise<Map<string, Set<string>>> => {
    const owner = sha256Hex(sessionId)
    const existing = ownerIndex.get(owner)
    if (existing !== undefined) return existing
    const entries = await loadOwnerEntries(sessionId)
    const bucket = new Map<string, Set<string>>()
    for (const { digest, format } of entries) {
      const key = managedShortRef({ digest, format })
      const set = bucket.get(key)
      if (set === undefined) bucket.set(key, new Set([digest]))
      else set.add(digest)
    }
    ownerIndex.set(owner, bucket)
    return bucket
  }

  const resolve: ManagedObjectStore["resolve"] = async ({ sessionId, ref }) => {
    const short = readManagedShortRef(ref)
    if (short === undefined) return undefined
    const owner = sha256Hex(sessionId)
    const indexed = await ensureOwnerIndex(sessionId)
    const direct = indexed.get(ref)
    if (direct !== undefined) {
      if (direct.size !== 1) return undefined
      const [digest] = direct
      return digest === undefined
        ? undefined
        : managedObjectRef({ owner, digest, format: short.format })
    }
    const entries = await loadOwnerEntries(sessionId)
    const bucket = new Map<string, Set<string>>()
    for (const { digest, format } of entries) {
      const key = managedShortRef({ digest, format })
      const set = bucket.get(key)
      if (set === undefined) bucket.set(key, new Set([digest]))
      else set.add(digest)
    }
    ownerIndex.set(owner, bucket)
    const found = [...new Set(entries.map((entry) => entry.digest))].filter((digest) =>
      matchesManagedShortRef(ref, digest)
    )
    const [digest, ...others] = found
    if (digest === undefined || others.length > 0) return undefined
    return managedObjectRef({ owner, digest, format: short.format })
  }

  const verifyObjectDigest = async (
    objectPath: string,
    expectedDigest: string,
    expectedBytes: number
  ): Promise<void> => {
    const info = await lstat(objectPath)
    if (
      !info.isFile() ||
      info.size !== expectedBytes ||
      (await hashFile(objectPath)) !== expectedDigest
    ) {
      throw new Error("Managed-output object is corrupt")
    }
  }

  const countLinesFile = async (
    digest: string,
    objectPath: string,
    bytes: number
  ): Promise<number> => {
    if (bytes === 0) return 0
    const cached = lineCountCache.get(digest)
    if (cached !== undefined) return cached
    let lines = 0
    let lastByte = -1
    for await (const chunk of createReadStream(objectPath, { highWaterMark: 64 * 1024 })) {
      const buf = chunk as Buffer
      if (buf.length === 0) continue
      lastByte = buf.at(-1) ?? -1
      for (let i = 0; i < buf.length; i += 1) {
        if (buf[i] === 0x0a) lines += 1
      }
    }
    const total = lastByte === 0x0a ? lines : lines + 1
    if (lineCountCache.size >= 4_096) {
      const oldest = lineCountCache.keys().next().value
      if (oldest !== undefined) lineCountCache.delete(oldest)
    }
    lineCountCache.set(digest, total)
    return total
  }

  const readSliceFile = async (
    objectPath: string,
    offset: number,
    limit: number
  ): Promise<{ readonly text: string; readonly truncated: boolean }> => {
    if (limit === 0) return { text: "", truncated: false }
    const decoder = new StringDecoder("utf8")
    let seen = 0
    const parts: Array<string> = []
    let collected = 0
    let truncated = false
    const stream = createReadStream(objectPath, { highWaterMark: 64 * 1024 })
    try {
      for await (const chunk of stream) {
        const text = decoder.write(chunk as Buffer)
        if (text.length === 0) continue
        const end = seen + text.length
        if (end > offset) {
          const startInChunk = Math.max(0, offset - seen)
          const need = limit - collected
          const available = text.length - startInChunk
          if (available > need) {
            parts.push(text.slice(startInChunk, startInChunk + need))
            collected = limit
            truncated = true
            break
          }
          parts.push(text.slice(startInChunk))
          collected += available
        }
        seen = end
      }
      if (!truncated) {
        const tail = decoder.end()
        if (tail.length > 0 && seen + tail.length > offset) {
          const startInChunk = Math.max(0, offset - seen)
          const need = limit - collected
          const available = tail.length - startInChunk
          if (available > need) {
            parts.push(tail.slice(startInChunk, startInChunk + need))
            truncated = true
          } else {
            parts.push(tail.slice(startInChunk))
          }
        }
      }
    } finally {
      stream.destroy()
    }
    return { text: parts.join(""), truncated }
  }

  const readLinesFile = async (
    objectPath: string,
    fromLine: number,
    count: number,
    maxChars: number
  ): Promise<ReadonlyArray<string>> => {
    if (count === 0) return []
    const lines: Array<string> = []
    let chars = 0
    let lineNumber = 1
    let current = ""
    let hasPendingLine = false
    const decoder = new StringDecoder("utf8")
    const stream = createReadStream(objectPath, { highWaterMark: 64 * 1024 })
    const feed = (text: string): boolean => {
      let pos = 0
      while (pos < text.length) {
        const nl = text.indexOf("\n", pos)
        const piece = nl === -1 ? text.slice(pos) : text.slice(pos, nl)
        if (piece.length > 0 || nl !== -1) hasPendingLine = true
        if (lineNumber >= fromLine && lines.length < count) {
          if (piece.length > 0) {
            if (chars + current.length + piece.length > maxChars + 1) {
              throw new RangeError(
                `blob.lines returns at most ${maxChars} characters per call. Use blob.read for long lines.`
              )
            }
            current += piece
          }
        }
        if (nl === -1) break
        if (lineNumber >= fromLine && lines.length < count) {
          const clean = current.endsWith("\r") ? current.slice(0, -1) : current
          if (chars + clean.length > maxChars) {
            throw new RangeError(
              `blob.lines returns at most ${maxChars} characters per call. Use blob.read for long lines.`
            )
          }
          chars += clean.length
          lines.push(clean)
          current = ""
          if (lines.length === count) return true
        }
        lineNumber += 1
        hasPendingLine = false
        pos = nl + 1
      }
      return false
    }
    try {
      let done = false
      for await (const chunk of stream) {
        done = feed(decoder.write(chunk as Buffer))
        if (done) break
      }
      if (!done) {
        const tail = decoder.end()
        if (tail.length > 0) done = feed(tail)
      }
      if (!done && hasPendingLine && lineNumber >= fromLine && lines.length < count) {
        const clean = current.endsWith("\r") ? current.slice(0, -1) : current
        if (chars + clean.length > maxChars) {
          throw new RangeError(
            `blob.lines returns at most ${maxChars} characters per call. Use blob.read for long lines.`
          )
        }
        lines.push(clean)
      }
    } finally {
      stream.destroy()
    }
    return lines
  }

  const grepFile = async (
    objectPath: string,
    pattern: string,
    limit: number,
    ignoreCase: boolean,
    maxLineChars: number
  ): Promise<ReadonlyArray<ManagedObjectGrepMatch>> => {
    if (limit === 0) return []
    const needle = ignoreCase ? pattern.toLowerCase() : pattern
    const prefixBudget = Math.floor(maxLineChars / 4)
    const keepTail = Math.max(needle.length - 1, prefixBudget)
    const matches: Array<ManagedObjectGrepMatch> = []
    let lineNumber = 1
    let window = ""
    let clippedBefore = false
    let matchedLine = false
    let pendingBuf: string | undefined
    let pendingClipped = false
    let hasPendingLine = false
    const decoder = new StringDecoder("utf8")
    const stream = createReadStream(objectPath, { highWaterMark: 64 * 1024 })
    const emitPending = (atLineEnd: boolean): boolean => {
      if (pendingBuf === undefined) return false
      const clean = atLineEnd && pendingBuf.endsWith("\r") ? pendingBuf.slice(0, -1) : pendingBuf
      const clipped = pendingClipped || clean.length > maxLineChars
      matches.push({
        line: lineNumber,
        text: clipped ? clean.slice(0, maxLineChars) : clean,
        clipped
      })
      pendingBuf = undefined
      pendingClipped = false
      return matches.length >= limit
    }
    const consumeSegment = (piece: string): boolean => {
      if (piece.length === 0) return false
      if (matchedLine) {
        if (pendingBuf === undefined) return false
        const need = maxLineChars + 2 - pendingBuf.length
        if (need > 0) pendingBuf += piece.slice(0, need)
        if (pendingBuf.length > maxLineChars + 1) {
          pendingClipped = true
          return emitPending(false)
        }
        return false
      }
      window += piece
      const haystack = ignoreCase ? window.toLowerCase() : window
      const at = haystack.indexOf(needle)
      if (at >= 0) {
        matchedLine = true
        const start = Math.max(0, at - prefixBudget)
        pendingClipped = clippedBefore || start > 0
        pendingBuf = window.slice(start, start + maxLineChars + 2)
        if (window.length > start + maxLineChars + 1) pendingClipped = true
        window = ""
        if (pendingBuf.length > maxLineChars + 1) {
          return emitPending(false)
        }
        return false
      }
      if (window.length > keepTail) {
        window = window.slice(window.length - keepTail)
        clippedBefore = true
      }
      return false
    }
    const feed = (text: string): boolean => {
      let pos = 0
      while (pos < text.length) {
        const nl = text.indexOf("\n", pos)
        const piece = nl === -1 ? text.slice(pos) : text.slice(pos, nl)
        if (piece.length > 0 || nl !== -1) hasPendingLine = true
        if (consumeSegment(piece)) return true
        if (nl === -1) break
        if (emitPending(true)) return true
        lineNumber += 1
        window = ""
        clippedBefore = false
        matchedLine = false
        pendingBuf = undefined
        pendingClipped = false
        hasPendingLine = false
        pos = nl + 1
      }
      return false
    }
    try {
      let done = false
      for await (const chunk of stream) {
        done = feed(decoder.write(chunk as Buffer))
        if (done) break
      }
      if (!done) {
        const tail = decoder.end()
        if (tail.length > 0) done = feed(tail)
      }
      if (!done && hasPendingLine) emitPending(true)
    } finally {
      stream.destroy()
    }
    return matches
  }

  return {
    publish,
    read: async (input) => {
      const parsed = ownedParts(input.sessionId, input.ref)
      return readVerified(parsed.owner, parsed.digest, parsed.format)
    },
    meta: async (input) => {
      const parsed = ownedParts(input.sessionId, input.ref)
      return (await verifyMeta(parsed.owner, parsed.digest, parsed.format)).meta
    },
    countLines: async (input) => {
      const parsed = ownedParts(input.sessionId, input.ref)
      const { meta, objectPath } = await verifyMeta(parsed.owner, parsed.digest, parsed.format)
      return countLinesFile(meta.sha256, objectPath, meta.bytes)
    },
    readSlice: async (input) => {
      const parsed = ownedParts(input.sessionId, input.ref)
      const { objectPath } = await verifyMeta(parsed.owner, parsed.digest, parsed.format)
      return readSliceFile(objectPath, input.offset, input.limit)
    },
    readLines: async (input) => {
      const parsed = ownedParts(input.sessionId, input.ref)
      const { objectPath } = await verifyMeta(parsed.owner, parsed.digest, parsed.format)
      return readLinesFile(objectPath, input.fromLine, input.count, input.maxChars)
    },
    grep: async (input) => {
      const parsed = ownedParts(input.sessionId, input.ref)
      const { objectPath } = await verifyMeta(parsed.owner, parsed.digest, parsed.format)
      return grepFile(objectPath, input.pattern, input.limit, input.ignoreCase, input.maxLineChars)
    },
    readRef,
    attach: async ({ descriptor, sessionId, source }) => {
      const valid = readManagedObjectDescriptor(descriptor)
      if (valid === undefined) throw new Error("Invalid managed-output descriptor")
      if (sessionId.length === 0) throw new Error("Invalid managed-output owner or source")
      const resolvedSource = source ?? valid.source
      if (!isManagedObjectSource(resolvedSource))
        throw new Error("Invalid managed-output owner or source")
      const { meta, objectPath } = await verifyMeta(
        valid.owner_session_hash,
        valid.sha256,
        valid.format,
        valid
      )
      await verifyObjectDigest(objectPath, meta.sha256, meta.bytes)
      const owner = sha256Hex(sessionId)
      const next: ManagedObjectDescriptor = {
        kind: MANAGED_OBJECT_KIND,
        ref: managedObjectRef({ owner, digest: meta.sha256, format: meta.format }),
        sha256: meta.sha256,
        bytes: meta.bytes,
        format: meta.format,
        owner_session_hash: owner,
        source: resolvedSource
      }
      await ensurePrivate(dir)
      await ensurePrivate(refsDir)
      await publishOwnerRef(
        refFile(owner, meta.sha256, meta.format),
        owner,
        meta.sha256,
        meta.format,
        meta.bytes,
        meta.userAuthored === true || resolvedSource.kind === "user_message"
      )
      indexOwnerRef(owner, meta.sha256, meta.format)
      return next
    },
    size: async (input) => {
      const { sessionId } = input
      const parsed = managedObjectRefParts(input.ref)
      if (parsed === undefined || parsed.owner !== sha256Hex(sessionId)) return undefined
      try {
        await assertFile(refFile(parsed.owner, parsed.digest, parsed.format))
        const saved: unknown = parseJsonText(
          await readFile(refFile(parsed.owner, parsed.digest, parsed.format), "utf8")
        )
        return typeof saved === "object" &&
          saved !== null &&
          "bytes" in saved &&
          typeof saved.bytes === "number"
          ? saved.bytes
          : undefined
      } catch (cause) {
        if (isErrnoCode(cause, "ENOENT")) return undefined
        throw cause
      }
    },
    removeRef: async (input) => {
      const { sessionId } = input
      const parsed = ownedParts(sessionId, input.ref)
      const ownerDir = path.join(refsDir, parsed.owner)
      try {
        await assertDirs([dir, refsDir, ownerDir])
        const target = refFile(parsed.owner, parsed.digest, parsed.format)
        await assertFile(target)
        await unlink(target)
        await syncDir(ownerDir)
        unindexOwnerRef(parsed.owner, parsed.digest, parsed.format)
        return true
      } catch (cause) {
        if (isErrnoCode(cause, "ENOENT")) return false
        throw cause
      }
    },
    removeOwner: async (sessionId) => {
      if (sessionId.length === 0) throw new Error("Invalid managed-output owner")
      const owner = sha256Hex(sessionId)
      try {
        await assertDirs([dir, refsDir, path.join(refsDir, owner)])
        await rm(path.join(refsDir, owner), { recursive: true })
        await syncDir(refsDir)
      } catch (cause) {
        if (!isErrnoCode(cause, "ENOENT")) throw cause
      } finally {
        ownerIndex.delete(owner)
      }
    },
    grantToNewSession,
    ownerDigests,
    resolve,
    collectDigest: async (digest) => {
      if (!MANAGED_OBJECT_HASH.test(digest)) throw new Error("Invalid managed-output digest")
      await assertDirs([dir, refsDir, objectsDir])
      for (const owner of await readdir(refsDir, { withFileTypes: true })) {
        if (!MANAGED_OBJECT_HASH.test(owner.name) || !owner.isDirectory() || owner.isSymbolicLink())
          throw new Error("Unsafe managed-output owner entry")
        for (const format of ["text", "json"] as const) {
          try {
            await assertFile(refFile(owner.name, digest, format))
            return false
          } catch (cause) {
            if (!isErrnoCode(cause, "ENOENT")) throw cause
          }
        }
      }
      const folder = path.join(objectsDir, digest.slice(0, 2))
      try {
        await assertDirs([folder])
        await assertFile(objectFile(digest))
        await unlink(objectFile(digest))
        await syncDir(folder)
        return true
      } catch (cause) {
        if (!isErrnoCode(cause, "ENOENT")) throw cause
        return false
      }
    }
  }
}
