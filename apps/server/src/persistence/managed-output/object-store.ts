import { publishAtomicDirectory } from "@arden-hq/std/atomic-file"
import { parseJsonText } from "@arden-hq/protocol/common"
import { sha256Hex } from "@arden-hq/std/hash"
import { isPublishTemporary, publishNoReplace } from "@arden-hq/std/publish"
import { realpathSync } from "node:fs"
import { chmod, lstat, mkdtemp, readFile, readdir, rm, unlink } from "node:fs/promises"
import path from "node:path"

import { ensurePrivateDir, isErrnoCode, PrivateFileError, syncDir } from "../../fs/private-store.js"
import {
  MANAGED_OBJECT_HASH,
  MANAGED_REF_KIND,
  managedObjectRef,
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

export interface ManagedObjectStore {
  readonly publish: (input: {
    readonly sessionId: string
    readonly text: string
    readonly format: ManagedObjectFormat
    readonly source: ManagedObjectSource
  }) => Promise<ManagedObjectDescriptor>
  readonly read: (input: { readonly sessionId: string; readonly ref: string }) => Promise<string>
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

  const readVerified = async (
    owner: string,
    digest: string,
    format: ManagedObjectFormat,
    expected?: { readonly ref: string; readonly bytes: number }
  ): Promise<string> => {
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
      (expected !== undefined &&
        JSON.stringify(saved) !==
          JSON.stringify({
            ref: expected.ref,
            sha256: digest,
            bytes: expected.bytes,
            format,
            owner_session_hash: owner
          }))
    ) {
      throw new Error("Managed-output owner ref is invalid")
    }
    const obj = objectFile(digest)
    const info = await assertFile(obj)
    if (info.size !== saved.bytes) throw new Error("Managed-output object is missing or corrupt")
    const bytes = await readFile(obj)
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

  const ownerRecord = (owner: string, digest: string, format: ManagedObjectFormat, bytes: number) =>
    Buffer.from(
      JSON.stringify({
        ref: managedObjectRef({ owner, digest, format }),
        sha256: digest,
        bytes,
        format,
        owner_session_hash: owner
      }),
      "utf8"
    )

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
        const text = await readVerified(parent, digest, format)
        await publishImmutable(
          path.join(stage, `${digest}.${format}.json`),
          ownerRecord(owner, digest, format, Buffer.byteLength(text, "utf8"))
        )
      }
      await publishAtomicDirectory(stage, destination)
      published = true
      await syncDir(refsDir)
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
    await publishImmutable(
      refFile(owner, digest, input.format),
      ownerRecord(owner, digest, input.format, descriptor.bytes)
    )
    return descriptor
  }

  const readRef: ManagedObjectStore["readRef"] = async (ref) => {
    const parsed = managedObjectRefParts(ref)
    if (parsed === undefined) throw new Error("Managed-output ref is invalid")
    return readVerified(parsed.owner, parsed.digest, parsed.format)
  }

  const ownerDigests: ManagedObjectStore["ownerDigests"] = async (sessionId) => {
    if (sessionId.length === 0) throw new Error("Invalid managed-output owner")
    const ownerDir = path.join(refsDir, sha256Hex(sessionId))
    try {
      await assertDirs([dir, refsDir, ownerDir])
    } catch (cause) {
      if (isErrnoCode(cause, "ENOENT")) return []
      throw cause
    }
    const digests = new Set<string>()
    for (const entry of await readdir(ownerDir, { withFileTypes: true })) {
      if (entry.isFile() && isPublishTemporary(entry.name)) continue
      const digest = REF_FILE.exec(entry.name)?.[1]
      if (digest === undefined || !entry.isFile() || entry.isSymbolicLink())
        throw new Error("Unsafe managed-output ref entry")
      digests.add(digest)
    }
    return [...digests]
  }

  const resolve: ManagedObjectStore["resolve"] = async ({ sessionId, ref }) => {
    const short = readManagedShortRef(ref)
    if (short === undefined) return undefined
    const owner = sha256Hex(sessionId)
    const found = (await ownerDigests(sessionId)).filter((digest) =>
      matchesManagedShortRef(ref, digest)
    )
    const [digest, ...others] = found
    if (digest === undefined || others.length > 0) return undefined
    return managedObjectRef({ owner, digest, format: short.format })
  }

  return {
    publish,
    read: async (input) => {
      const parsed = ownedParts(input.sessionId, input.ref)
      return readVerified(parsed.owner, parsed.digest, parsed.format)
    },
    readRef,
    attach: async ({ descriptor, sessionId, source }) => {
      const valid = readManagedObjectDescriptor(descriptor)
      if (valid === undefined) throw new Error("Invalid managed-output descriptor")
      const text = await readVerified(valid.owner_session_hash, valid.sha256, valid.format, valid)
      return publish({
        sessionId,
        text,
        format: valid.format,
        source: source ?? valid.source
      })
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
        return true
      } catch (cause) {
        if (isErrnoCode(cause, "ENOENT")) return false
        throw cause
      }
    },
    removeOwner: async (sessionId) => {
      if (sessionId.length === 0) throw new Error("Invalid managed-output owner")
      try {
        await assertDirs([dir, refsDir, path.join(refsDir, sha256Hex(sessionId))])
        await rm(path.join(refsDir, sha256Hex(sessionId)), { recursive: true })
        await syncDir(refsDir)
      } catch (cause) {
        if (!isErrnoCode(cause, "ENOENT")) throw cause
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
