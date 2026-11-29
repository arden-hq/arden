import { createHash } from "node:crypto"
import { mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"

import { makeManagedObjectStore } from "../src/persistence/managed-output/object-store.js"
import {
  MANAGED_REF_KIND,
  managedObjectRef,
  managedShortRef,
  readManagedObjectRef
} from "../src/persistence/managed-output/ref.js"

const hash = (value: string): string => createHash("sha256").update(value).digest("hex")

describe("managed object store", () => {
  it("resolves a short handle, refuses the stored ref, and reads, sizes and removes the object without hashes in it", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arden-managed-object-"))
    const store = makeManagedObjectStore(path.join(root, "managed-outputs"))
    try {
      const descriptor = await store.publish({
        sessionId: "first",
        text: "handle me",
        format: "json",
        source: { kind: "tool", name: "x", call_id: "y" }
      })
      const handle = managedShortRef({ digest: descriptor.sha256, format: descriptor.format })
      expect(handle).toMatch(/^arden:managed-output\/output~[0-9a-z]{6}\.json$/u)
      expect(await store.resolve({ sessionId: "first", ref: handle })).toBe(descriptor.ref)
      expect(await store.resolve({ sessionId: "first", ref: descriptor.ref })).toBeUndefined()
      expect(await store.resolve({ sessionId: "second", ref: handle })).toBeUndefined()
      expect(await store.read({ sessionId: "first", ref: descriptor.ref })).toBe("handle me")
      expect(await store.size({ sessionId: "first", ref: descriptor.ref })).toBe(9)
      await expect(store.read({ sessionId: "second", ref: descriptor.ref })).rejects.toThrow()
      expect(await store.removeRef({ sessionId: "first", ref: descriptor.ref })).toBe(true)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("resolves a short handle while another save is mid-publish in the same owner folder", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arden-managed-object-"))
    const managed = path.join(root, "managed-outputs")
    const store = makeManagedObjectStore(managed)
    try {
      const descriptor = await store.publish({
        sessionId: "first",
        text: "committed",
        format: "text",
        source: { kind: "tool", name: "x", call_id: "y" }
      })
      const ownerDir = path.join(managed, "refs", descriptor.owner_session_hash)
      await writeFile(
        path.join(ownerDir, `.${hash("next")}.text.json-8b7f2f0e-5c1d-4f8e-9a3b-0c6d2e4f1a7b.tmp`),
        "half"
      )
      const handle = managedShortRef({ digest: descriptor.sha256, format: descriptor.format })
      const resolved = await store.resolve({ sessionId: "first", ref: handle })
      expect(resolved).toBe(descriptor.ref)
      expect(await store.read({ sessionId: "first", ref: descriptor.ref })).toBe("committed")
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("publishes owner refs before returning and restores at a new root", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arden-managed-object-"))
    const store = makeManagedObjectStore(path.join(root, "managed-outputs"))
    const text = `head🙂\n${"content\n".repeat(9000)}`
    try {
      const first = await store.publish({
        sessionId: "first",
        text,
        format: "text",
        source: { kind: "tool", name: "web_fetch", call_id: "call-1" }
      })
      expect(await store.read({ sessionId: "first", ref: first.ref })).toBe(text)
      await expect(store.read({ sessionId: "second", ref: first.ref })).rejects.toThrow()
      const second = await store.attach({ descriptor: first, sessionId: "second" })
      expect(second.ref).not.toBe(first.ref)
      expect(second.sha256).toBe(first.sha256)
      expect(await store.read({ sessionId: "second", ref: second.ref })).toBe(text)

      const moved = path.join(root, "relocated")
      const { cp } = await import("node:fs/promises")
      await cp(path.join(root, "managed-outputs"), moved, { recursive: true })
      expect(await makeManagedObjectStore(moved).read({ sessionId: "first", ref: first.ref })).toBe(
        text
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("rejects guessed owner hash without a ref and corrupt object bytes", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arden-managed-object-"))
    const store = makeManagedObjectStore(path.join(root, "managed-outputs"))
    try {
      const descriptor = await store.publish({
        sessionId: "first",
        text: "same bytes",
        format: "text",
        source: { kind: "tool", name: "x", call_id: "y" }
      })
      const address = readManagedObjectRef(descriptor.ref)
      if (address.kind !== MANAGED_REF_KIND.managed) throw new Error("The ref is not a managed ref")
      const guessed = managedObjectRef({ ...address, owner: hash("second") })
      expect(guessed).not.toBe(descriptor.ref)
      await expect(store.read({ sessionId: "second", ref: guessed })).rejects.toThrow()
      const entries = await readdir(path.join(root, "managed-outputs"), {
        recursive: true,
        withFileTypes: true
      })
      const object = entries.find((entry) => entry.isFile() && entry.name === descriptor.sha256)
      if (!object) throw new Error("object file not found")
      await writeFile(path.join(object.parentPath, object.name), "sane bytes")
      await expect(store.read({ sessionId: "first", ref: descriptor.ref })).rejects.toThrow()
      await expect(store.attach({ descriptor, sessionId: "second" })).rejects.toThrow()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("rejects a symlinked owner ref before reading it", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arden-managed-object-"))
    const store = makeManagedObjectStore(path.join(root, "managed-outputs"))
    try {
      const descriptor = await store.publish({
        sessionId: "first",
        text: "private text",
        format: "text",
        source: { kind: "tool", name: "x", call_id: "y" }
      })
      const refFile = path.join(
        root,
        "managed-outputs",
        "refs",
        descriptor.owner_session_hash,
        `${descriptor.sha256}.text.json`
      )
      await rm(refFile)
      await symlink(path.join(root, "other.json"), refFile)
      await expect(store.read({ sessionId: "first", ref: descriptor.ref })).rejects.toThrow()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("collects shared bytes only after every owner ref is removed", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arden-managed-object-"))
    const store = makeManagedObjectStore(path.join(root, "managed-outputs"))
    try {
      const first = await store.publish({
        sessionId: "first",
        text: "shared",
        format: "text",
        source: { kind: "tool", name: "x", call_id: "one" }
      })
      const second = await store.attach({ descriptor: first, sessionId: "branch" })
      expect(await store.ownerDigests("first")).toEqual([first.sha256])
      await store.removeOwner("first")
      expect(await store.collectDigest(first.sha256)).toBe(false)
      expect(await store.read({ sessionId: "branch", ref: second.ref })).toBe("shared")
      await store.removeOwner("first")
      await store.removeOwner("branch")
      expect(await store.collectDigest(first.sha256)).toBe(true)
      await expect(store.read({ sessionId: "branch", ref: second.ref })).rejects.toThrow()
      expect(await store.collectDigest(first.sha256)).toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
