import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { createToolset, type ToolResult, type Toolset } from "@arden-hq/loop"
import { Schema } from "effect"
import { expect, it } from "vitest"
import { makeManagedOutputWriter } from "../src/artifacts/managed-output/managed-output.js"
import { withMiddleware } from "../src/execution/toolset-middleware.js"
import { PersistedToolResultSchema } from "../src/persistence/sqlite/tool-rows.js"
import { NESTING } from "../src/persistence/tools/tool-roles.js"
import { makeCodeModeHost } from "../src/tools/code-mode-host.js"
import { defineServerTool } from "../src/tools/define.js"
import { localizeOutputs } from "../src/tools/registry.js"
import { serverRunContext } from "./kit.js"

it("keeps tool outputs over 512 KiB localized with output_ref across live execution and replay without hydrating", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "arden-code-mode-huge-"))
  try {
    const outputs = makeManagedOutputWriter(path.join(root, "managed-outputs"))
    const sessionId = "huge-session"
    const saved = new Map<string, ToolResult>()
    let hydratedCalls = 0
    const hugeContent = Array.from(
      { length: 12_000 },
      (_, i) => `line-${i} ${"h".repeat(50)}`
    ).join("\n")
    expect(Buffer.byteLength(hugeContent, "utf8")).toBeGreaterThan(512 * 1024)

    const bind = () => {
      const run = serverRunContext({
        sessionId,
        executeTool: async (request, operation) => {
          const cached = saved.get(request.toolCallId)
          if (cached !== undefined) return cached
          const result = await operation()
          const persisted = Schema.decodeUnknownSync(PersistedToolResultSchema)(result)
          saved.set(request.toolCallId, JSON.parse(JSON.stringify(persisted)))
          return result
        }
      })
      const tool = defineServerTool({
        name: "huge_read",
        description: "Read a huge payload",
        parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
        metadata: {
          effect: "none",
          code_mode: true,
          display_name: "Huge read",
          kind: "tool",
          action: "read",
          source: "_test",
          changes_state: false,
          concurrency_group: null,
          destructive: false
        },
        execute: async (_input, ctx) => {
          host.scriptFields(ctx.toolCallId, () => ({
            text: hugeContent,
            json: { huge: hugeContent }
          }))
          return { result: hugeContent, preview: "Huge output" }
        }
      })
      let bound: Toolset | undefined
      const host = makeCodeModeHost({
        run,
        tools: [tool],
        scope: new Set(["huge_read"]),
        toolset: () => bound,
        hydrateResult: async (result) => {
          hydratedCalls += 1
          return outputs.hydrateToolResult({ sessionId, result })
        }
      })
      bound = withMiddleware(createToolset([tool], { toJsonSchema: () => ({}) })(run), [
        localizeOutputs({
          sessionId,
          outputs,
          onResult: host.captureResult
        })
      ])
      return host
    }

    const request = {
      toolCallId: "script:code:huge",
      parent: { toolCallId: "script", nesting: { kind: NESTING.code } },
      name: "huge_read",
      args: {},
      signal: new AbortController().signal,
      detached: false,
      messages: []
    }
    const live = await bind().call(request)
    const replayed = await bind().call(request)
    expect(hydratedCalls).toBe(0)
    expect(live).toEqual(replayed)
    expect(live).toMatchObject({
      output_ref: expect.stringMatching(/^arden:managed-output\/output~/),
      preview: "Huge output"
    })
    expect(
      typeof live === "object" && live !== null && "content" in live
        ? String(live.content).length
        : 0
    ).toBeLessThan(16 * 1024)
    const data = typeof live === "object" && live !== null && "data" in live ? live.data : null
    expect(data).toBeNull()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it("streams huge single-line blobs bounded in grep/lines and upgrades user provenance regardless of publish order", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "arden-huge-line-"))
  try {
    const outputs = makeManagedOutputWriter(path.join(root, "managed-outputs"))
    const singleLine = `${"a".repeat(1_000_000)}NEEDLE_TOKEN${"b".repeat(1_000_000)}`
    const toolFirst = await outputs.localizeText({
      sessionId: "s1",
      text: singleLine,
      source: { kind: "tool", name: "web_fetch", call_id: "c1" },
      force: true
    })
    if (toolFirst.descriptor === null) throw new Error("missing tool descriptor")
    const beforeMeta = await outputs.meta({ sessionId: "s1", ref: toolFirst.descriptor.ref })
    expect(beforeMeta.userAuthored).not.toBe(true)

    const userSecond = await outputs.localizeUserMessage({
      sessionId: "s1",
      messageId: "u1",
      text: singleLine
    })
    expect(userSecond.status).toBe("localized")
    const afterMeta = await outputs.meta({ sessionId: "s1", ref: toolFirst.descriptor.ref })
    expect(afterMeta.userAuthored).toBe(true)

    const hits = await outputs.grep({
      sessionId: "s1",
      ref: toolFirst.descriptor.ref,
      pattern: "NEEDLE_TOKEN",
      limit: 1,
      ignoreCase: false,
      maxLineChars: 120
    })
    expect(hits).toHaveLength(1)
    expect(hits[0]?.line).toBe(1)
    expect(hits[0]?.text).toContain("NEEDLE_TOKEN")
    expect(hits[0]?.text.length).toBeLessThanOrEqual(120)
    expect(hits[0]?.clipped).toBe(true)

    await expect(
      outputs.readLines({
        sessionId: "s1",
        ref: toolFirst.descriptor.ref,
        fromLine: 1,
        count: 1,
        maxChars: 10_000
      })
    ).rejects.toThrow("at most 10000 characters")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
