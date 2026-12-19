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
import { localizeOutputs } from "../src/tools/registry.js"
import { withMiddleware } from "../src/execution/toolset-middleware.js"
import { makeCodeModeHost } from "../src/tools/code-mode-host.js"
import { OUTPUT_SHAPES, SCRIPT_RETURNS, outputShapeOf } from "../src/tools/code-mode-result.js"
import { defineServerTool } from "../src/tools/define.js"
import { claimObservedRevision } from "../src/tools/browser-support.js"
import { makeBrowserObservationRegistry } from "../src/tools/run-context.js"
import { serverRunContext } from "./kit.js"
import { PersistedToolResultSchema } from "../src/persistence/sqlite/tool-rows.js"
import { NESTING } from "../src/persistence/tools/tool-roles.js"

it("invalidates browser authority when a recovered call failed before reporting its page", async () => {
  const tab = "browser-tab-4-3afbbbf5"
  const observations = makeBrowserObservationRegistry({ newRef: () => "snap-abcdef" })
  observations.observe(tab, 3, { "@e1": "Save" }, "https://example.test")
  const tool = defineServerTool({
    name: "browser_act",
    description: "Act on the page",
    parameters: Schema.toStandardSchemaV1(Schema.Struct({ tab_ref: Schema.String })),
    metadata: {
      effect: "external",
      code_mode: true,
      display_name: "Act on the page",
      kind: "browser",
      action: "write",
      source: "_browser",
      changes_state: true,
      target: "reported",
      concurrency_group: null,
      destructive: false
    },
    execute: async () => {
      throw new Error("A completed call must not run again")
    }
  })
  const run = serverRunContext({
    executeTool: async () => failedToolResult(new ToolExecutionError("Action failed"))
  })
  const toolset = createToolset([tool], { toJsonSchema: () => ({}) })(run)
  const host = makeCodeModeHost({
    run,
    tools: [tool],
    scope: new Set(["browser_act"]),
    toolset: () => toolset,
    browserObservations: observations
  })
  await expect(
    host.call({
      toolCallId: "script:code:failed",
      parent: { toolCallId: "script", nesting: { kind: NESTING.code } },
      name: "browser_act",
      args: { tab_ref: tab },
      signal: new AbortController().signal,
      detached: false,
      messages: []
    })
  ).rejects.toBeInstanceOf(ToolExecutionError)
  expect(() => claimObservedRevision(observations, tab, "snap-abcdef", "next-act")).toThrow(
    ToolExecutionError
  )
})

it.each(["snapshot", "action-page"] as const)(
  "restores a cached %s with its original one-use browser revision",
  async (kind) => {
    const tab = "browser-tab-4-3afbbbf5"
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
      const tool = defineServerTool({
        name: "browser_snapshot",
        description: "Read the page",
        parameters: Schema.toStandardSchemaV1(Schema.Struct({ tab_ref: Schema.String })),
        metadata: {
          effect: "none",
          code_mode: true,
          display_name: "Read the page",
          kind: "browser",
          action: "read",
          source: "_browser",
          changes_state: false,
          concurrency_group: null,
          destructive: false
        },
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
      let bound: Toolset | undefined
      const host = makeCodeModeHost({
        run,
        tools: [tool],
        scope: new Set(["browser_snapshot"]),
        toolset: () => bound,
        browserObservations: observations
      })
      bound = withMiddleware(createToolset([tool], { toJsonSchema: () => ({}) })(run), [
        localizeOutputs({
          sessionId: "script-session",
          onResult: host.captureResult,
          outputs: { localizeToolResult: async ({ result }) => result }
        })
      ])
      return { host, observations }
    }
    const request = {
      toolCallId: "script:code:page",
      parent: { toolCallId: "script", nesting: { kind: NESTING.code } },
      name: "browser_snapshot",
      args: { tab_ref: tab },
      signal: new AbortController().signal,
      detached: false,
      messages: []
    }
    const first = bind()
    const original = await first.host.call(request)
    const recovered = bind()
    expect(recovered.observations.latest(tab)).toBeUndefined()
    expect(await recovered.host.call(request)).toEqual(original)
    expect(executed).toEqual(["script:code:page"])
    expect(claimObservedRevision(recovered.observations, tab, "snap-abcdef", "next-act")).toBe(3)
    expect(() =>
      claimObservedRevision(recovered.observations, tab, "snap-abcdef", "second-act")
    ).toThrow(ToolExecutionError)
  }
)

it.each([
  { continuation: undefined, error: PauseRequested },
  { continuation: "caller" as const, error: ToolExecutionError }
])(
  "only suspends replayable callers at an approval ($continuation)",
  async ({ continuation, error }) => {
    const tool = defineServerTool({
      name: "lookup",
      description: "Read the protected page",
      parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
      metadata: {
        effect: "none",
        code_mode: true,
        display_name: "Lookup",
        kind: "tool",
        action: "read",
        source: "_test",
        changes_state: false,
        concurrency_group: null,
        destructive: false
      },
      execute: async () => {
        throw new PauseRequested("approval", "Open the protected page?")
      }
    })
    const run = serverRunContext()
    const toolset = createToolset([tool], { toJsonSchema: () => ({}) })(run)
    const host = makeCodeModeHost({
      run,
      tools: [tool],
      scope: new Set(["lookup"]),
      toolset: () => toolset
    })
    await expect(
      host.call({
        toolCallId: "script:code:lookup",
        parent: { toolCallId: "script", nesting: { kind: NESTING.code } },
        name: "lookup",
        args: {},
        signal: new AbortController().signal,
        detached: false,
        messages: [],
        ...(continuation === undefined ? {} : { approvalContinuation: continuation })
      })
    ).rejects.toBeInstanceOf(error)
  }
)

it("splits the display title off a script's call before the durable row and the tool", async () => {
  const durable: Array<ChatRunnerToolRequest["args"]> = []
  const executed: Array<ToolCallRequest["args"]> = []
  const media: unknown[] = []
  const stored: ToolResult[] = []
  const data = { state: { value: "x".repeat(20_000) } }
  let bound: Toolset | undefined
  const tool = defineServerTool({
    name: "automation_list",
    description: "List automations.",
    parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
    metadata: {
      effect: "none",
      code_mode: true,
      display_name: "List automations",
      kind: "tool",
      action: "read",
      source: "_automations",
      changes_state: false,
      concurrency_group: null,
      destructive: false
    },
    execute: async () => "[]"
  })
  const toolset: Toolset = {
    displayTitle: TOOL_DISPLAY_TITLE,
    entries: () => [],
    execute: (request) => {
      executed.push(request.args)
      return {
        content: "[]",
        preview: "None",
        data,
        model_content: [{ type: "image", media_type: "image/png", data: "aW1hZ2U=" }]
      }
    }
  }
  const host = makeCodeModeHost({
    run: serverRunContext({
      executeTool: async (request, operation) => {
        durable.push(request.args)
        const result = await operation()
        stored.push(result)
        return result
      }
    }),
    tools: [tool],
    scope: new Set(["automation_list"]),
    toolset: () => bound
  })
  bound = withMiddleware(toolset, [
    localizeOutputs({
      sessionId: "script-session",
      onResult: host.captureResult,
      outputs: {
        localizeToolResult: async ({ result }) => ({
          ...result,
          data: { managed_output: "private-reference" }
        })
      }
    })
  ])
  const result = await host.call({
    toolCallId: "script-call",
    parent: { toolCallId: "script", nesting: { kind: NESTING.code } },
    name: "automation_list",
    args: { [TOOL_DISPLAY_TITLE.argument]: "Listing automations", status: "active" },
    signal: new AbortController().signal,
    detached: false,
    messages: [],
    onResult: (result) => media.push(...(result.model_content ?? []))
  })
  expect(media).toEqual([{ type: "image", media_type: "image/png", data: "aW1hZ2U=" }])
  expect(result).toEqual({ content: "[]", preview: "None", data })
  expect(stored[0]?.data).toEqual({ managed_output: "private-reference" })
  expect({ durable, executed }).toEqual({
    durable: [{ status: "active" }],
    executed: [{ status: "active" }]
  })
})

it("retains inference admission through a running script's later nested calls", async () => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const executed: string[] = []
  let obsolete = false
  const tool = defineServerTool({
    name: "lookup",
    description: "Look up",
    parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
    metadata: {
      effect: "none",
      code_mode: true,
      display_name: "Lookup",
      kind: "tool",
      action: "read",
      source: "_test",
      changes_state: false,
      concurrency_group: null,
      destructive: false
    },
    execute: async (_input, ctx) => {
      executed.push(ctx.toolCallId)
      started.resolve()
      await release.promise
      expect(ctx.signal.aborted).toBe(false)
      return "found"
    }
  })
  const run = serverRunContext()
  const nested = createToolset([tool], { toJsonSchema: () => ({}) })(run)
  const host = makeCodeModeHost({
    run,
    tools: [tool],
    scope: new Set(["lookup"]),
    toolset: () => nested
  })
  const script = createTool({
    name: "script",
    description: "Run script",
    metadata: {},
    parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
    execute: async (_input, ctx) => {
      const request = {
        parent: { toolCallId: ctx.toolCallId, nesting: { kind: NESTING.code } },
        name: "lookup",
        args: {},
        signal: ctx.signal,
        detached: true,
        messages: ctx.messages,
        beforeExecute: ctx.beforeExecute
      }
      await host.call({ ...request, toolCallId: "started" })
      await host.call({ ...request, toolCallId: "obsolete" })
      return "finished"
    }
  })
  const toolset = createToolset([script], { toJsonSchema: () => ({}) })(undefined)
  const running = toolset.execute({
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
  expect(executed).toEqual(["started"])
})

const REPLAY_CASES: ReadonlyArray<{
  readonly label: string
  readonly content: string
  readonly preview: string
  readonly data: JsonObject | null
  readonly fields: Readonly<Record<string, Schema.Json>> | undefined
  readonly expectSpilledData: boolean
}> = [
  {
    label: "oversized plain-text content",
    content: Array.from({ length: 1_200 }, (_, index) => `line-${index} ${"a".repeat(50)}`).join(
      "\n"
    ),
    preview: "Long text output",
    data: { count: 1_200 },
    fields: undefined,
    expectSpilledData: false
  },
  {
    label: "oversized compact JSON content",
    content: JSON.stringify({
      rows: Array.from({ length: 350 }, (_, index) => ({
        id: `row-${index}`,
        payload: "j".repeat(160)
      }))
    }),
    preview: "Long JSON output",
    data: null,
    fields: undefined,
    expectSpilledData: false
  },
  {
    label: "oversized structured data with scriptFields",
    content: "Fetched 200 records.",
    preview: "200 records",
    data: {
      summary: "ok",
      items: Array.from({ length: 160 }, (_, index) => ({
        id: index,
        text: "d".repeat(140)
      }))
    },
    fields: { text: "raw response body", summary: "overridden-by-script-fields" },
    expectSpilledData: true
  },
  {
    label: "both oversized content and oversized data with scriptFields",
    content: JSON.stringify({
      records: Array.from({ length: 340 }, (_, index) => ({
        id: `rec-${index}`,
        notes: "b".repeat(160)
      }))
    }),
    preview: "Large combined output",
    data: {
      source: "combined",
      entries: Array.from({ length: 180 }, (_, index) => ({
        id: index,
        blob: "z".repeat(140)
      }))
    },
    fields: { text: "attached-body", json: { ok: true } },
    expectSpilledData: true
  },
  {
    label: "oversized 4-space JSON with escaped slashes and >2^53 integer",
    content: `{\n    "bigId": 9007199254740993,\n    "url": "https:\\/\\/example.com\\/a",\n    "pad": "${"q".repeat(55_000)}"\n}`,
    preview: "Non-canonical JSON",
    data: null,
    fields: undefined,
    expectSpilledData: false
  }
]

it.each(REPLAY_CASES)(
  "hydrates $label identically across live execution and replay",
  async ({ content, preview, data, fields, expectSpilledData }) => {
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
        const tool = defineServerTool({
          name: "big_read",
          description: "Read a large payload",
          parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
          metadata: {
            effect: "none",
            code_mode: true,
            display_name: "Big read",
            kind: "tool",
            action: "read",
            source: "_test",
            changes_state: false,
            concurrency_group: null,
            destructive: false
          },
          execute: async (_input, ctx) => {
            executed.push(ctx.toolCallId)
            if (fields !== undefined) host.scriptFields(ctx.toolCallId, () => fields)
            return { result: content, preview, ...(data === null ? {} : { data }) }
          }
        })
        let bound: Toolset | undefined
        const host = makeCodeModeHost({
          run,
          tools: [tool],
          scope: new Set(["big_read"]),
          toolset: () => bound,
          hydrateResult: (result) => outputs.hydrateToolResult({ sessionId, result })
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
        toolCallId: "script:code:big",
        parent: { toolCallId: "script", nesting: { kind: NESTING.code } },
        name: "big_read",
        args: {},
        signal: new AbortController().signal,
        detached: false,
        messages: []
      }
      const live = await bind().call(request)
      const persisted = saved.get(request.toolCallId)
      expect(persisted?.content).toContain("Reference: arden:managed-output/")
      if (expectSpilledData) {
        expect(persisted?.data).toMatchObject({ omitted_keys: expect.any(Array) })
      }
      const replayed = await bind().call(request)
      const expectedData = data === null && fields === undefined ? null : { ...data, ...fields }
      expect(live).toEqual({ content, preview, data: expectedData, output_ref: expect.stringMatching(/^arden:managed-output\/output~/) })
      expect(replayed).toEqual(live)
      expect(executed).toEqual(["script:code:big"])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

it("keeps invocation_only tools hidden from describe and unknown-tool suggestions while allowing direct invocation", async () => {
  const executed: string[] = []
  const checkpoint = defineServerTool({
    name: "internal_checkpoint",
    description: "Internal checkpoint",
    parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
    metadata: {
      effect: "none",
      code_mode: true,
      internal_catalog: true,
      invocation_only: true,
      display_name: "Internal checkpoint",
      kind: "tool",
      action: "read",
      source: "_test",
      changes_state: false,
      concurrency_group: null,
      destructive: false
    },
    execute: async (_input, ctx) => {
      executed.push(ctx.toolCallId)
      return "checkpointed"
    }
  })
  const visible = defineServerTool({
    name: "public_lookup",
    description: "Public lookup",
    parameters: Schema.toStandardSchemaV1(Schema.Struct({ query: Schema.String })),
    metadata: {
      effect: "none",
      code_mode: true,
      display_name: "Public lookup",
      kind: "tool",
      action: "read",
      source: "_test",
      changes_state: false,
      concurrency_group: null,
      destructive: false
    },
    execute: async () => "ok"
  })
  const run = serverRunContext()
  const toolset = createToolset([checkpoint, visible], { toJsonSchema: () => ({}) })(run)
  const host = makeCodeModeHost({
    run,
    tools: [checkpoint, visible],
    scope: new Set(["internal_checkpoint", "public_lookup"]),
    toolset: () => toolset
  })

  expect(await host.describe("internal_checkpoint")).toBeUndefined()
  expect(await host.describe("public_lookup")).toEqual({
    name: "public_lookup",
    call: "tools.public_lookup",
    agent_modes: [],
    signature:
      "public_lookup(args: { query: string }): Promise<{ content: string; preview: string; data: unknown }>",
    description: "Public lookup",
    input_schema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
      additionalProperties: false
    },
    returns: SCRIPT_RETURNS,
    changes_state: false
  })

  const unknownFailure = await host
    .call({
      toolCallId: "script:code:unknown",
      parent: { toolCallId: "script", nesting: { kind: NESTING.code } },
      name: "internal_check",
      args: {},
      signal: new AbortController().signal,
      detached: false,
      messages: []
    })
    .catch((cause: unknown) => cause)
  expect(unknownFailure).toBeInstanceOf(ToolExecutionError)
  if (!(unknownFailure instanceof ToolExecutionError))
    throw new Error("expected ToolExecutionError")
  expect(unknownFailure.message).not.toContain("internal_checkpoint")
  expect(unknownFailure.message).toContain("public_lookup")

  const invoked = await host.call({
    toolCallId: "script:code:invoke",
    parent: { toolCallId: "script", nesting: { kind: NESTING.code } },
    name: "internal_checkpoint",
    args: {},
    signal: new AbortController().signal,
    detached: false,
    messages: []
  })
  expect(invoked).toEqual({ content: "checkpointed", preview: "checkpointed", data: null })
  expect(executed).toEqual(["script:code:invoke"])
})

it("hides user never-denied tools from describe and unknown-tool suggestions live", async () => {
  const allowed = defineServerTool({
    name: "mail_read",
    description: "Read mail",
    parameters: Schema.toStandardSchemaV1(Schema.Struct({ id: Schema.String })),
    metadata: {
      effect: "none",
      code_mode: true,
      display_name: "Read mail",
      kind: "tool",
      action: "read",
      source: "_test",
      changes_state: false,
      concurrency_group: null,
      destructive: false
    },
    execute: async () => "mail"
  })
  const deniedTool = defineServerTool({
    name: "mail_delete",
    description: "Delete mail",
    parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
    metadata: {
      effect: "external",
      code_mode: true,
      display_name: "Delete mail",
      kind: "tool",
      action: "write",
      source: "_test",
      changes_state: true,
      target: "reported",
      concurrency_group: null,
      destructive: true
    },
    execute: async () => "deleted"
  })
  const denied = new Set<string>(["mail_delete"])
  const run = serverRunContext()
  const toolset = createToolset([allowed, deniedTool], { toJsonSchema: () => ({}) })(run)
  const host = makeCodeModeHost({
    run,
    tools: [allowed, deniedTool],
    scope: new Set(["mail_read", "mail_delete"]),
    toolset: () => toolset,
    deniedTools: async () => new Set(denied)
  })

  expect(await host.describe("mail_delete")).toBeUndefined()
  expect(await host.describe("mail_read")).toEqual({
    name: "mail_read",
    call: "tools.mail_read",
    agent_modes: [],
    signature:
      "mail_read(args: { id: string }): Promise<{ content: string; preview: string; data: unknown }>",
    description: "Read mail",
    input_schema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false
    },
    returns: SCRIPT_RETURNS,
    changes_state: false
  })

  const unknownFailure = await host
    .call({
      toolCallId: "script:code:unknown-mail",
      parent: { toolCallId: "script", nesting: { kind: NESTING.code } },
      name: "mail_del",
      args: {},
      signal: new AbortController().signal,
      detached: false,
      messages: []
    })
    .catch((cause: unknown) => cause)
  expect(unknownFailure).toBeInstanceOf(ToolExecutionError)
  if (!(unknownFailure instanceof ToolExecutionError))
    throw new Error("expected ToolExecutionError")
  expect(unknownFailure.message).not.toContain("mail_delete")

  denied.add("mail_read")
  expect(await host.describe("mail_read")).toBeUndefined()
})

const discoveryTool = (options: {
  readonly name: string
  readonly description: string
  readonly summary?: string
  readonly discovery?: "direct" | { readonly group: string }
  readonly parameters?: Schema.Top
  readonly source?: string
  readonly changes_state?: boolean
  readonly code_mode?: boolean
  readonly internal_catalog?: boolean
  readonly invocation_only?: true
  readonly outputSchema?: Readonly<Record<string, unknown>>
}) => {
  const changesState = options.changes_state ?? false
  const base = defineServerTool({
    name: options.name,
    ...(options.summary === undefined ? {} : { summary: options.summary }),
    ...(options.discovery === undefined ? {} : { discovery: options.discovery }),
    description: options.description,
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
      kind: options.source?.startsWith("mcp:") ? "mcp" : "tool",
      action: changesState ? "write" : "read",
      source: options.source ?? "_test",
      changes_state: changesState,
      ...(changesState ? { target: "reported" as const } : {}),
      concurrency_group: null,
      destructive: false
    },
    execute: async () => "ok"
  })
  return options.outputSchema === undefined
    ? base
    : { ...base, definition: { ...base.definition, outputSchema: options.outputSchema } }
}

it("describes tools with signatures and output_shape while enforcing visibility", async () => {
  const all = [
    discoveryTool({
      name: "email_read",
      summary: "Reads an email.",
      discovery: { group: "email" },
      description: "Read one Gmail message by message_ref.",
      parameters: Schema.Struct({ message_ref: Schema.String }),
      source: "_gmail"
    }),
    discoveryTool({
      name: "direct_only_tool",
      discovery: { group: "email" },
      description: "Cannot run inside code_mode.",
      code_mode: false
    }),
    discoveryTool({
      name: "web_fetch",
      summary: "Reads a web page.",
      discovery: "direct",
      description: "Fetch a web page.",
      parameters: Schema.Struct({ url: Schema.String }),
      source: "_web"
    }),
    discoveryTool({
      name: "mcp__linear__getIssue",
      description: "Fetch a Linear issue.",
      parameters: Schema.Struct({ issueId: Schema.String }),
      source: "mcp:linear",
      outputSchema: {
        type: "object",
        properties: { id: { type: "string" }, title: { type: "string" } },
        required: ["id", "title"]
      }
    })
  ]
  const run = serverRunContext()
  const toolset = createToolset(all, { toJsonSchema: () => ({}) })(run)
  const host = makeCodeModeHost({
    run,
    tools: all,
    scope: new Set(["email_read", "direct_only_tool", "mcp__linear__getIssue"]),
    toolset: () => toolset
  })

  expect(await host.describe("email_read")).toEqual({
    name: "email_read",
    call: "arden.mail.read",
    agent_modes: [],
    signature:
      "email_read(args: { message_ref: string }): Promise<{ content: string; preview: string; data: unknown }>",
    description: "Read one Gmail message by message_ref.",
    input_schema: {
      type: "object",
      properties: { message_ref: { type: "string" } },
      required: ["message_ref"],
      additionalProperties: false
    },
    output_shape: OUTPUT_SHAPES["email_read"],
    returns: SCRIPT_RETURNS,
    changes_state: false
  })
  expect(await host.describe("mcp__linear__getIssue")).toEqual({
    name: "mcp__linear__getIssue",
    call: "arden.mcp.linear.getIssue",
    agent_modes: [],
    signature:
      "mcp__linear__getIssue(args: { issueId: string }): Promise<{ content: string; preview: string; data: { text: string; json?: unknown; structured_content?: { id: string; title: string } } }>",
    description: "Fetch a Linear issue.",
    input_schema: {
      type: "object",
      properties: { issueId: { type: "string" } },
      required: ["issueId"],
      additionalProperties: false
    },
    output_shape:
      "{ text: string; json?: unknown; structured_content?: { id: string; title: string } }",
    returns: SCRIPT_RETURNS,
    changes_state: false
  })
  expect(await host.describe("direct_only_tool")).toBeUndefined()
  expect(await host.describe("web_fetch")).toBeUndefined()
  expect(outputShapeOf("unknown_tool")).toBeUndefined()
  expect(
    outputShapeOf("mcp__demo__ping", {
      type: "object",
      properties: { ok: { type: "boolean" } },
      required: ["ok"]
    })
  ).toBe("{ ok: boolean }")
})

it("searches and lists discoverable tools while enforcing live denials and visibility rules", async () => {
  const denied = new Set<string>(["email_send"])
  const all = [
    discoveryTool({
      name: "email_search",
      summary: "Searches your email.",
      discovery: { group: "email" },
      description: "Search Gmail messages with query syntax.",
      parameters: Schema.Struct({ query: Schema.String }),
      source: "_gmail"
    }),
    discoveryTool({
      name: "email_send",
      summary: "Sends an email.",
      discovery: { group: "email" },
      description: "Send an email message.",
      parameters: Schema.Struct({ to: Schema.String }),
      source: "_gmail",
      changes_state: true
    }),
    discoveryTool({
      name: "mcp__linear__listPullRequests",
      description: "Fetch open pull requests.\nMore detail on line 2.",
      parameters: Schema.Struct({ repo: Schema.String }),
      source: "mcp:linear"
    }),
    discoveryTool({
      name: "file_read",
      summary: "Reads a file.",
      discovery: "direct",
      description: "Read a UTF-8 file.",
      parameters: Schema.Struct({ path: Schema.String }),
      source: "_filesystem"
    }),
    discoveryTool({
      name: "internal_email_sync",
      description: "Internal email sync.",
      internal_catalog: true,
      invocation_only: true
    }),
    discoveryTool({
      name: "email_direct_only",
      discovery: { group: "email" },
      description: "Direct email tool.",
      code_mode: false
    }),
    discoveryTool({
      name: "calendar_search",
      summary: "Searches your calendar.",
      discovery: { group: "calendar" },
      description: "Search calendar events.",
      source: "_calendar"
    })
  ]
  const run = serverRunContext()
  const toolset = createToolset(all, { toJsonSchema: () => ({}) })(run)
  const host = makeCodeModeHost({
    run,
    tools: all,
    scope: new Set([
      "email_search",
      "email_send",
      "mcp__linear__listPullRequests",
      "file_read",
      "internal_email_sync",
      "email_direct_only"
    ]),
    toolset: () => toolset,
    deniedTools: async () => new Set(denied)
  })

  expect(await host.search("email")).toEqual([
    {
      name: "email_search",
      call: "arden.mail.search",
      signature:
        "email_search(args: { query: string }): Promise<{ content: string; preview: string; data: unknown }>",
      summary: "Searches your email.",
      changes_state: false,
      output_shape: OUTPUT_SHAPES["email_search"]
    }
  ])
  expect(await host.search("list pull requests")).toEqual([
    {
      name: "mcp__linear__listPullRequests",
      call: "arden.mcp.linear.listPullRequests",
      signature:
        "mcp__linear__listPullRequests(args: { repo: string }): Promise<{ content: string; preview: string; data: { text: string; json?: unknown; structured_content?: Record<string, unknown> } }>",
      output_shape:
        "{ text: string; json?: unknown; structured_content?: Record<string, unknown> }",
      summary: "Fetch open pull requests.",
      changes_state: false
    }
  ])
  expect(await host.search("+gmail query")).toEqual([
    {
      name: "email_search",
      call: "arden.mail.search",
      signature:
        "email_search(args: { query: string }): Promise<{ content: string; preview: string; data: unknown }>",
      summary: "Searches your email.",
      changes_state: false,
      output_shape: OUTPUT_SHAPES["email_search"]
    }
  ])
  expect(
    await host.search("select:file_read,email_send,email_search,internal_email_sync", 1)
  ).toEqual([
    {
      name: "file_read",
      call: "tools.file_read",
      signature:
        "file_read(args: { path: string }): Promise<{ content: string; preview: string; data: unknown }>",
      summary: "Reads a file.",
      changes_state: false,
      output_shape: OUTPUT_SHAPES["file_read"]
    }
  ])

  const grouped = [
    { namespace: "direct", count: 1, tools: ["file_read"] },
    { namespace: "mail", count: 1, tools: ["email_search"] },
    { namespace: "mcp.linear", count: 1, tools: ["mcp__linear__listPullRequests"] }
  ]
  expect(await host.list()).toEqual(grouped)
  expect(await host.list("   ")).toEqual(grouped)
  expect(await host.list("arden.MAIL")).toEqual([
    {
      name: "email_search",
      call: "arden.mail.search",
      signature:
        "email_search(args: { query: string }): Promise<{ content: string; preview: string; data: unknown }>",
      summary: "Searches your email.",
      changes_state: false
    }
  ])
  expect(await host.list("direct")).toEqual([
    {
      name: "file_read",
      call: "tools.file_read",
      signature:
        "file_read(args: { path: string }): Promise<{ content: string; preview: string; data: unknown }>",
      summary: "Reads a file.",
      changes_state: false
    }
  ])

  denied.delete("email_send")
  expect(await host.list("mail")).toEqual([
    {
      name: "email_search",
      call: "arden.mail.search",
      signature:
        "email_search(args: { query: string }): Promise<{ content: string; preview: string; data: unknown }>",
      summary: "Searches your email.",
      changes_state: false
    },
    {
      name: "email_send",
      call: "arden.mail.send",
      signature:
        "email_send(args: { to: string }): Promise<{ content: string; preview: string; data: unknown }>",
      summary: "Sends an email.",
      changes_state: true
    }
  ])

  denied.add("email_search")
  expect(await host.search("+gmail query")).toEqual([])
})
