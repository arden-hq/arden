import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"

import { makeManagedOutputWriter } from "../src/artifacts/managed-output/managed-output.js"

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
})
