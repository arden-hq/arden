import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Schema } from "effect"
import {
  PauseRequested,
  ToolExecutionError,
  createTool,
  createToolset,
  failedToolResult,
  type JsonObject,
  type ToolCallRequest,
  type ToolResult,
  type Toolset
} from "@arden-hq/loop"
import { expect, it } from "vitest"

import { makeManagedOutputWriter } from "../src/artifacts/managed-output/managed-output.js"
import type { ChatRunnerToolRequest } from "../src/chat/runner-contract.js"
import { TOOL_DISPLAY_TITLE } from "../src/execution/tool-call-presentation.js"
import { withMiddleware } from "../src/execution/toolset-middleware.js"
import { PersistedToolResultSchema } from "../src/persistence/sqlite/tool-rows.js"
import { NESTING } from "../src/persistence/tools/tool-roles.js"
import { claimObservedRevision } from "../src/tools/browser-support.js"
import { makeCodeModeHost } from "../src/tools/code-mode-host.js"
import { defineServerTool } from "../src/tools/define.js"
import { localizeOutputs } from "../src/tools/registry.js"
import { makeBrowserObservationRegistry } from "../src/tools/run-context.js"
import { readToolText, presentToolText } from "../src/tools/text-page.js"
import { serverRunContext } from "./kit.js"

const signal = new AbortController().signal

const testTool = (options: {
  readonly name: string
  readonly description?: string
  readonly summary?: string
  readonly discovery?: "direct" | { readonly group: string }
  readonly parameters?: Schema.Top
  readonly source?: string
  readonly kind?: "tool" | "browser" | "mcp"
  readonly changes_state?: boolean
  readonly code_mode?: boolean
  readonly internal_catalog?: boolean
  readonly invocation_only?: true
  readonly outputSchema?: Readonly<Record<string, unknown>>
  readonly execute?: (
    input: unknown,
    ctx: { readonly toolCallId: string; readonly signal: AbortSignal }
  ) => Promise<unknown>
}) => {
  const changesState = options.changes_state ?? false
  const base = defineServerTool({
    name: options.name,
    ...(options.summary === undefined ? {} : { summary: options.summary }),
    ...(options.discovery === undefined ? {} : { discovery: options.discovery }),
    description: options.description ?? options.name,
    parameters: Schema.toStandardSchemaV1(options.parameters ?? Schema.Struct({})),
    metadata: {
      effect: changesState ? "external" : "none",
      code_mode: options.code_mode ?? true,
      ...(options.internal_catalog === undefined
        ? {}
        : { internal_catalog: options.internal_catalog }),
      ...(options.invocation_only === undefined
        ? {}
        : { invocation_only: options.invocation_only }),
      display_name: options.name,
      kind: options.kind ?? (options.source?.startsWith("mcp:") ? "mcp" : "tool"),
      action: changesState ? "write" : "read",
      source: options.source ?? "_test",
      changes_state: changesState,
      ...(changesState ? { target: "reported" as const } : {}),
      concurrency_group: null,
      destructive: false
    },
    execute: (input, ctx) =>
      options.execute !== undefined ? options.execute(input, ctx) : Promise.resolve("ok")
  })
  return options.outputSchema === undefined
    ? base
    : { ...base, definition: { ...base.definition, outputSchema: options.outputSchema } }
}

const callReq = (
  name: string,
  overrides: Partial<Parameters<ReturnType<typeof makeCodeModeHost>["call"]>[0]> = {}
) => ({
  toolCallId: `script:code:${name}`,
  parent: { toolCallId: "script", nesting: { kind: NESTING.code } },
  name,
  args: {},
  signal: new AbortController().signal,
  detached: false,
  messages: [],
  ...overrides
})

it("invalidates browser authority on failed recovered calls and restores one-use browser revisions on replay", async () => {
  const tab = "browser-tab-4-3afbbbf5"
  const obsFail = makeBrowserObservationRegistry({ newRef: () => "snap-abcdef" })
  obsFail.observe(tab, 3, { "@e1": "Save" }, "https://example.test")
  const actTool = testTool({
    name: "browser_act",
    kind: "browser",
    source: "_browser",
    changes_state: true,
    parameters: Schema.Struct({ tab_ref: Schema.String }),
    execute: async () => {
      throw new Error("must not run again")
    }
  })
  const runFail = serverRunContext({
    executeTool: async () => failedToolResult(new ToolExecutionError("Action failed"))
  })
  const hostFail = makeCodeModeHost({
    run: runFail,
    tools: [actTool],
    scope: new Set(["browser_act"]),
    toolset: () => createToolset([actTool], { toJsonSchema: () => ({}) })(runFail),
    browserObservations: obsFail
  })
  await expect(
    hostFail.call(callReq("browser_act", { args: { tab_ref: tab } }))
  ).rejects.toBeInstanceOf(ToolExecutionError)
  expect(() => claimObservedRevision(obsFail, tab, "snap-abcdef", "next")).toThrow(
    ToolExecutionError
  )

  for (const kind of ["snapshot", "action-page"] as const) {
    const saved = new Map<string, ToolResult>()
    const executed: string[] = []
    const bind = () => {
      const observations = makeBrowserObservationRegistry({ newRef: () => "snap-abcdef" })
      const run = serverRunContext({
        browserObservations: observations,
        executeTool: async (request, operation) => {
          const replay = saved.get(request.toolCallId)
          if (replay !== undefined) return replay
          const result = await operation()
          const persisted = Schema.decodeUnknownSync(PersistedToolResultSchema)(result)
          saved.set(request.toolCallId, JSON.parse(JSON.stringify(persisted)))
          return result
        }
      })
      let bound: Toolset | undefined
      const snapTool = testTool({
        name: "browser_snapshot",
        kind: "browser",
        source: "_browser",
        parameters: Schema.Struct({ tab_ref: Schema.String }),
        execute: async (_input, ctx) => {
          executed.push(ctx.toolCallId)
          const ref = observations.observe(tab, 3, { "@e1": "Save" }, "https://example.test")
          observations.remember(tab, {
            url: undefined,
            scope: undefined,
            depth: undefined,
            maxChars: 16_000
          })
          const page = { snapshot_ref: ref }
          if (kind === "action-page") host.scriptFields(ctx.toolCallId, () => ({ page }))
          return { result: "Page", preview: "Page", data: kind === "snapshot" ? page : {} }
        }
      })
      const host = makeCodeModeHost({
        run,
        tools: [snapTool],
        scope: new Set(["browser_snapshot"]),
        toolset: () => bound,
        browserObservations: observations
      })
      bound = withMiddleware(createToolset([snapTool], { toJsonSchema: () => ({}) })(run), [
        localizeOutputs({
          sessionId: "script-session",
          onResult: host.captureResult,
          outputs: { localizeToolResult: async ({ result }) => result }
        })
      ])
      return { host, observations }
    }
    const req = callReq("browser_snapshot", { args: { tab_ref: tab } })
    const original = await bind().host.call(req)
    const recovered = bind()
    expect(await recovered.host.call(req)).toEqual(original)
    expect(executed).toEqual([req.toolCallId])
    expect(claimObservedRevision(recovered.observations, tab, "snap-abcdef", "next")).toBe(3)
    expect(() =>
      claimObservedRevision(recovered.observations, tab, "snap-abcdef", "again")
    ).toThrow(ToolExecutionError)
  }
})

it("handles approval continuation, display-title stripping, and inference admission across nested calls", async () => {
  const pausing = testTool({
    name: "lookup",
    execute: async () => {
      throw new PauseRequested("approval", "Allow?")
    }
  })
  const pauseRun = serverRunContext()
  const pauseHost = makeCodeModeHost({
    run: pauseRun,
    tools: [pausing],
    scope: new Set(["lookup"]),
    toolset: () => createToolset([pausing], { toJsonSchema: () => ({}) })(pauseRun)
  })
  await expect(pauseHost.call(callReq("lookup"))).rejects.toBeInstanceOf(PauseRequested)
  await expect(
    pauseHost.call(callReq("lookup", { approvalContinuation: "caller" }))
  ).rejects.toBeInstanceOf(ToolExecutionError)

  const durable: Array<ChatRunnerToolRequest["args"]> = []
  const executedArgs: Array<ToolCallRequest["args"]> = []
  const media: unknown[] = []
  const stored: ToolResult[] = []
  const data = { state: { value: "x".repeat(20_000) } }
  let bound: Toolset | undefined
  const autoTool = testTool({ name: "automation_list" })
  const rawToolset: Toolset = {
    displayTitle: TOOL_DISPLAY_TITLE,
    entries: () => [],
    execute: (request) => {
      executedArgs.push(request.args)
      return {
        content: "[]",
        preview: "None",
        data,
        model_content: [{ type: "image", media_type: "image/png", data: "aW1hZ2U=" }]
      }
    }
  }
  const titleHost = makeCodeModeHost({
    run: serverRunContext({
      executeTool: async (request, operation) => {
        durable.push(request.args)
        const result = await operation()
        stored.push(result)
        return result
      }
    }),
    tools: [autoTool],
    scope: new Set(["automation_list"]),
    toolset: () => bound
  })
  bound = withMiddleware(rawToolset, [
    localizeOutputs({
      sessionId: "script-session",
      onResult: titleHost.captureResult,
      outputs: {
        localizeToolResult: async ({ result }) => ({ ...result, data: { managed_output: "ref" } })
      }
    })
  ])
  const res = await titleHost.call(
    callReq("automation_list", {
      args: { [TOOL_DISPLAY_TITLE.argument]: "Listing", status: "active" },
      onResult: (r) => media.push(...(r.model_content ?? []))
    })
  )
  expect(media).toHaveLength(1)
  expect(res).toEqual({ content: "[]", preview: "None", data })
  expect(stored[0]?.data).toEqual({ managed_output: "ref" })
  expect({ durable, executedArgs }).toEqual({
    durable: [{ status: "active" }],
    executedArgs: [{ status: "active" }]
  })

  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const ranIds: string[] = []
  let obsolete = false
  const gatedTool = testTool({
    name: "lookup",
    execute: async (_i, ctx) => {
      ranIds.push(ctx.toolCallId)
      started.resolve()
      await release.promise
      return "found"
    }
  })
  const admRun = serverRunContext()
  const admHost = makeCodeModeHost({
    run: admRun,
    tools: [gatedTool],
    scope: new Set(["lookup"]),
    toolset: () => createToolset([gatedTool], { toJsonSchema: () => ({}) })(admRun)
  })
  const script = createTool({
    name: "script",
    description: "script",
    metadata: {},
    parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
    execute: async (_i, ctx) => {
      const req = {
        parent: { toolCallId: ctx.toolCallId, nesting: { kind: NESTING.code } },
        name: "lookup",
        args: {},
        signal: ctx.signal,
        detached: true,
        messages: ctx.messages,
        beforeExecute: ctx.beforeExecute
      }
      await admHost.call({ ...req, toolCallId: "started" })
      await admHost.call({ ...req, toolCallId: "obsolete" })
      return "done"
    }
  })
  const running = createToolset([script], { toJsonSchema: () => ({}) })(undefined).execute({
    name: "script",
    args: {},
    toolCallId: "script",
    beforeExecute: async () =>
      obsolete
        ? { content: "New input", preview: "Not started", is_error: true, retryable: true }
        : undefined
  })
  await started.promise
  obsolete = true
  release.resolve()
  await expect(running).rejects.toMatchObject({ retryable: true })
  expect(ranIds).toEqual(["started"])
})

it.each<{
  readonly label: string
  readonly content: string
  readonly data: JsonObject | null
  readonly fields?: Readonly<Record<string, Schema.Json>>
}>([
  {
    label: "oversized plain-text",
    content: Array.from({ length: 1_200 }, (_, i) => `line-${i} ${"a".repeat(50)}`).join("\n"),
    data: { count: 1_200 }
  },
  {
    label: "oversized structured data with scriptFields",
    content: "Fetched records.",
    data: {
      summary: "ok",
      items: Array.from({ length: 180 }, (_, i) => ({ id: i, text: "d".repeat(140) }))
    },
    fields: { text: "raw body", summary: "override" }
  },
  {
    label: "non-canonical JSON with >2^53 integer",
    content: `{\n    "bigId": 9007199254740993,\n    "url": "https:\\/\\/example.com\\/a",\n    "pad": "${"q".repeat(55_000)}"\n}`,
    data: null
  }
])(
  "hydrates $label identically across live execution and replay",
  async ({ content, data, fields }) => {
    const root = await mkdtemp(path.join(tmpdir(), "arden-code-mode-replay-"))
    try {
      const outputs = makeManagedOutputWriter(path.join(root, "managed-outputs"))
      const sessionId = "replay-session"
      const saved = new Map<string, ToolResult>()
      const executed: string[] = []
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
        let bound: Toolset | undefined
        const tool = testTool({
          name: "big_read",
          execute: async (_i, ctx) => {
            executed.push(ctx.toolCallId)
            if (fields !== undefined) host.scriptFields(ctx.toolCallId, () => fields)
            return { result: content, preview: "big", ...(data === null ? {} : { data }) }
          }
        })
        const host = makeCodeModeHost({
          run,
          tools: [tool],
          scope: new Set(["big_read"]),
          toolset: () => bound,
          hydrateResult: (result) => outputs.hydrateToolResult({ sessionId, result })
        })
        bound = withMiddleware(createToolset([tool], { toJsonSchema: () => ({}) })(run), [
          localizeOutputs({ sessionId, outputs, onResult: host.captureResult })
        ])
        return host
      }
      const req = callReq("big_read")
      const live = await bind().call(req)
      expect(saved.get(req.toolCallId)?.content).toContain("Reference: arden:managed-output/")
      const replayed = await bind().call(req)
      const expectedData = data === null && fields === undefined ? null : { ...data, ...fields }
      expect(live).toEqual({
        content,
        preview: "big",
        data: expectedData,
        output_ref: expect.stringMatching(/^arden:managed-output\/output~/)
      })
      expect(replayed).toEqual(live)
      expect(executed).toEqual([req.toolCallId])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

it("enforces discovery, invocation_only visibility, live denials, and MCP output schemas", async () => {
  const denied = new Set<string>(["email_send"])
  const invoked: string[] = []
  const all = [
    testTool({
      name: "email_search",
      summary: "Searches email.",
      discovery: { group: "email" },
      parameters: Schema.Struct({ query: Schema.String }),
      source: "_gmail"
    }),
    testTool({
      name: "email_send",
      summary: "Sends email.",
      discovery: { group: "email" },
      parameters: Schema.Struct({ to: Schema.String }),
      source: "_gmail",
      changes_state: true
    }),
    testTool({
      name: "mcp__linear__getIssue",
      description: "Fetch issue.",
      parameters: Schema.Struct({ issueId: Schema.String }),
      source: "mcp:linear",
      outputSchema: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"]
      }
    }),
    testTool({
      name: "file_read",
      summary: "Reads a file.",
      discovery: "direct",
      parameters: Schema.Struct({ path: Schema.String }),
      source: "_filesystem"
    }),
    testTool({
      name: "internal_checkpoint",
      internal_catalog: true,
      invocation_only: true,
      execute: async () => {
        invoked.push("internal_checkpoint")
        return "checkpointed"
      }
    }),
    testTool({ name: "direct_only", discovery: { group: "email" }, code_mode: false }),
    testTool({ name: "out_of_scope", discovery: { group: "calendar" }, source: "_calendar" })
  ]
  const run = serverRunContext()
  const toolset = createToolset(all, { toJsonSchema: () => ({}) })(run)
  const host = makeCodeModeHost({
    run,
    tools: all,
    scope: new Set([
      "email_search",
      "email_send",
      "mcp__linear__getIssue",
      "file_read",
      "internal_checkpoint",
      "direct_only"
    ]),
    toolset: () => toolset,
    deniedTools: async () => new Set(denied)
  })

  expect(await host.describe("internal_checkpoint")).toBeUndefined()
  expect(await host.describe("email_send")).toBeUndefined()
  expect(await host.describe("direct_only")).toBeUndefined()
  expect(await host.describe("out_of_scope")).toBeUndefined()
  expect(await host.describe("mcp__linear__getIssue")).toMatchObject({
    name: "mcp__linear__getIssue",
    call: "arden.mcp.linear.getIssue",
    output_shape: expect.stringContaining("{ id: string }")
  })

  expect((await host.search("email")).map((t) => t.name)).toEqual(["email_search"])
  expect((await host.search("+gmail query")).map((t) => t.name)).toEqual(["email_search"])
  expect(
    (await host.search("select:file_read,email_send,email_search,internal_checkpoint", 1)).map(
      (t) => t.name
    )
  ).toEqual(["file_read"])
  expect((await host.search("arden.mail.search")).map((t) => t.name)).toEqual(["email_search"])
  expect((await host.search("select:arden.mail.search")).map((t) => t.name)).toEqual([
    "email_search"
  ])
  expect(await host.list()).toEqual([
    { namespace: "direct", count: 1, tools: ["tools.file_read"] },
    { namespace: "mail", count: 1, tools: ["arden.mail.search"] },
    { namespace: "mcp.linear", count: 1, tools: ["arden.mcp.linear.getIssue"] }
  ])
  expect((await host.list("arden.MAIL")).map((t) => ("name" in t ? t.name : ""))).toEqual([
    "email_search"
  ])

  const unknownErr = await host.call(callReq("internal_check")).catch((c: unknown) => c)
  expect(unknownErr).toBeInstanceOf(ToolExecutionError)
  if (unknownErr instanceof ToolExecutionError) {
    expect(unknownErr.message).not.toContain("internal_checkpoint")
    expect(unknownErr.message).not.toContain("email_send")
  }

  expect(await host.call(callReq("internal_checkpoint"))).toMatchObject({ content: "checkpointed" })
  expect(invoked).toEqual(["internal_checkpoint"])

  denied.delete("email_send")
  expect((await host.list("mail")).map((t) => ("name" in t ? t.name : ""))).toEqual([
    "email_search",
    "email_send"
  ])
  denied.add("email_search")
  expect(await host.describe("email_search")).toBeUndefined()
  expect(await host.search("+gmail query")).toEqual([])
})

it("returns a 412 KiB file in one Code Mode file_read without stale next while keeping direct reads at 32 KiB", async () => {
  const lines = Array.from({ length: 2_400 }, (_, i) =>
    JSON.stringify({ id: i + 1, tenant: `t-${i % 12}`, payload: "x".repeat(120) })
  )
  const source = `${lines.join("\n")}\n`
  expect(Buffer.byteLength(source, "utf8")).toBeGreaterThan(380_000)
  expect(Buffer.byteLength(source, "utf8")).toBeLessThan(460_000)

  const direct = await readToolText(source, { offset: 1, grep_context: 0 }, signal)
  expect(direct.data["has_more"]).toBe(true)
  expect(direct.data["next"]).toBeDefined()
  expect(Buffer.byteLength(direct.result, "utf8")).toBeLessThan(40_000)

  const root = await mkdtemp(path.join(tmpdir(), "arden-code-mode-read-"))
  try {
    const outputs = makeManagedOutputWriter(path.join(root, "managed-outputs"))
    const sessionId = "read-session"
    const saved = new Map<string, ToolResult>()
    const bind = () => {
      let host!: ReturnType<typeof makeCodeModeHost>
      const run = serverRunContext({
        sessionId,
        codeMode: {
          readOnly: false,
          changesState: () => false,
          concurrencyGroup: () => null,
          scriptFields: (id, fields) => host.scriptFields(id, fields),
          call: () => Promise.reject(new Error("unused"))
        },
        executeTool: async (request, operation) => {
          const cached = saved.get(request.toolCallId)
          if (cached !== undefined) return cached
          const result = await operation()
          const persisted = Schema.decodeUnknownSync(PersistedToolResultSchema)(result)
          saved.set(request.toolCallId, JSON.parse(JSON.stringify(persisted)))
          return result
        }
      })
      let bound: Toolset | undefined
      const readTool = testTool({
        name: "file_read",
        discovery: { group: "files" },
        execute: async (_input, ctx) =>
          presentToolText(ctx, await readToolText(source, { offset: 1, grep_context: 0 }, signal))
      })
      host = makeCodeModeHost({
        run,
        tools: [readTool],
        scope: new Set(["file_read"]),
        toolset: () => bound,
        hydrateResult: (result) => outputs.hydrateToolResult({ sessionId, result })
      })
      bound = withMiddleware(createToolset([readTool], { toJsonSchema: () => ({}) })(run), [
        localizeOutputs({ sessionId, outputs, onResult: host.captureResult })
      ])
      return host
    }
    const req = callReq("file_read")
    const live = (await bind().call(req)) as Readonly<Record<string, unknown>>
    const liveData = live["data"] as Readonly<Record<string, unknown>>
    expect(liveData["text"]).toBe(source)
    expect(liveData["has_more"]).toBe(false)
    expect(liveData["next"]).toBeUndefined()
    const replayed = await bind().call(req)
    expect(replayed).toEqual(live)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it("marks oversized scriptFields with fields_truncated instead of silently dropping them", async () => {
  const run = serverRunContext()
  let bound: Toolset | undefined
  let host!: ReturnType<typeof makeCodeModeHost>
  const huge = testTool({
    name: "huge_fields",
    execute: async (_input, ctx) => {
      host.scriptFields(ctx.toolCallId, () => ({ blob: "z".repeat(600_000) }))
      return { result: "small", preview: "small", data: { ok: true } }
    }
  })
  host = makeCodeModeHost({
    run,
    tools: [huge],
    scope: new Set(["huge_fields"]),
    toolset: () => bound
  })
  bound = createToolset([huge], { toJsonSchema: () => ({}) })(run)
  const out = (await host.call(callReq("huge_fields"))) as Readonly<Record<string, unknown>>
  expect(out["data"]).toEqual({ ok: true, fields_truncated: true })
})
