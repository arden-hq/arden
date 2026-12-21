import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"

import {
  makeManagedOutputWriter,
  managedOutputHandle
} from "../src/artifacts/managed-output/managed-output.js"
import { makeResultHistoryProjector, toChatRunnerMessages } from "../src/chat/run-driver-support.js"
import type { StoredMessageEnvelope } from "../src/persistence/transcript/model.js"

describe("managed output text", () => {
  it("shows a short handle with no hash and reads it back", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arden-managed-text-"))
    try {
      const outputs = makeManagedOutputWriter(path.join(root, "managed-outputs"))
      const localized = await outputs.localizeText({
        sessionId: "chat",
        text: "line\n".repeat(20_000),
        source: { kind: "tool", name: "exec_command", call_id: "call-1" }
      })
      expect(localized.status).toBe("localized")
      expect(localized.content).toMatch(
        /Reference: arden:managed-output\/output~[0-9a-z]{6}\.text/u
      )
      expect(localized.content).not.toMatch(/SHA-256|[a-f0-9]{32}/u)
      const handle = /path":"([^"]+)"/u.exec(localized.content)?.[1]
      if (handle === undefined) throw new Error("no handle in the file_read hint")
      const ref = await outputs.resolve({ sessionId: "chat", ref: handle })
      if (ref === undefined) throw new Error("handle did not resolve")
      expect(await outputs.read({ sessionId: "chat", ref })).toContain("line")
      expect(await outputs.removeFromSession({ sessionId: "chat", ref })).toBe(true)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("keeps fitting tool content whole when structured data spills and pretty-prints spilled JSON", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arden-managed-mcp-"))
    try {
      const outputs = makeManagedOutputWriter(path.join(root, "managed-outputs"))
      const records = Array.from({ length: 180 }, (_, index) => ({
        id: `apt-${index}`,
        zip_code: `ZIP-${1000 + index}`,
        notes: "x".repeat(160)
      }))
      const content = JSON.stringify({ results: records })
      expect(Buffer.byteLength(content, "utf8")).toBeGreaterThan(32 * 1024)
      expect(Buffer.byteLength(content, "utf8")).toBeLessThan(50 * 1024)

      const localized = await outputs.localizeToolResult({
        sessionId: "chat",
        source: { kind: "tool", name: "mcp__are__RentAFlat__list", call_id: "call-1" },
        result: {
          content,
          preview: content.slice(0, 100),
          data: { structured_content: { result: content } }
        }
      })
      expect(localized.content).toContain('"zip_code":"ZIP-1090"')
      expect(localized.content).not.toContain("bytes elided")
      expect(localized.content).toContain("Reference: arden:managed-output/")

      const bigRecords = Array.from({ length: 320 }, (_, index) => ({
        id: `apt-${index}`,
        zip_code: `ZIP-${2000 + index}`,
        notes: "y".repeat(160)
      }))
      const bigContent = JSON.stringify({ results: bigRecords })
      expect(Buffer.byteLength(bigContent, "utf8")).toBeGreaterThan(50 * 1024)

      const spilled = await outputs.localizeToolResult({
        sessionId: "chat",
        source: { kind: "tool", name: "mcp__are__RentAFlat__list", call_id: "call-2" },
        result: {
          content: bigContent,
          preview: bigContent.slice(0, 100),
          data: { structured_content: { result: bigContent } }
        }
      })
      const handle = /path":"([^"]+)"/u.exec(spilled.content)?.[1]
      if (handle === undefined) throw new Error("missing managed output handle")
      const ref = await outputs.resolve({ sessionId: "chat", ref: handle })
      if (ref === undefined) throw new Error("managed output ref did not resolve")
      const saved = await outputs.read({ sessionId: "chat", ref })
      expect(saved.split("\n").length).toBeGreaterThan(200)
      expect(saved).toContain('"zip_code": "ZIP-2150"')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("projects oversized user messages as compact previews while preserving canonical text across checkpoints", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arden-managed-user-"))
    try {
      const outputs = makeManagedOutputWriter(path.join(root, "managed-outputs"))
      const fullText = Array.from(
        { length: 1_500 },
        (_, index) => `row-${index} ${"u".repeat(40)}`
      ).join("\n")
      const localized = await outputs.localizeUserMessage({
        sessionId: "chat",
        messageId: "user-1",
        text: fullText
      })
      expect(localized.status).toBe("localized")
      if (localized.descriptor === null) throw new Error("missing user descriptor")
      const handle = managedOutputHandle(localized.descriptor)
      const stored: StoredMessageEnvelope = {
        message_id: "user-1",
        client_id: "user-1",
        role: ROLE.user,
        content: fullText,
        created_at: "2026-12-18T10:00:00.000Z",
        managed_input: {
          ref: handle,
          source: localized.descriptor.ref,
          bytes: localized.descriptor.bytes,
          preview: localized.content
        }
      }
      const projected = await Effect.runPromise(toChatRunnerMessages("chat", [stored]))
      expect(typeof projected[0]?.content).toBe("string")
      expect(String(projected[0]?.content)).toContain(handle)
      expect(String(projected[0]?.content).length).toBeLessThan(fullText.length)

      const projector = makeResultHistoryProjector({
        initialMessages: [stored],
        assistantMessageId: "assistant-1",
        assistantMessagePersisted: false,
        terminalMessageId: "terminal-1",
        turnId: "turn-1"
      })
      const checkpointed = await Effect.runPromise(projector.checkpoint(projected))
      expect(checkpointed[0]?.content).toBe(fullText)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
