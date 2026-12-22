import { PauseRequested, createToolset, type ToolEntry, type Toolset } from "@arden-hq/loop"
import { Effect, Schema } from "effect"
import { expect, it, vi } from "vitest"

import { renderSdkIndex } from "../src/context/sdk-index.js"
import { makeCodeModeHost } from "../src/tools/code-mode-host.js"
import { makeCodeModeSdk, sdkNamespaceProblems } from "../src/tools/code-mode-sdk.js"
import { executeCodeMode, type CodeModeServices } from "../src/tools/code-mode.js"
import { defineServerTool, type ToolDiscovery } from "../src/tools/define.js"
import { modelToolEntries, reachToolEntries, TOOL_REACH } from "../src/tools/tool-catalog.js"
import { runActionTools } from "../src/tools/run-action.js"
import { NESTING } from "../src/persistence/tools/tool-roles.js"
import { SavedScriptStore } from "../src/persistence/scripts/saved-store.js"
import { ScriptStore } from "../src/persistence/scripts/store.js"
import { SessionQueries } from "../src/persistence/sessions/queries.js"
import { executeScript } from "../src/workflows/runtime/script-runtime.js"
import { createCodeModeReplPool } from "../src/workflows/runtime/code-mode-repl.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { partialService, runAuthority, serverRunContext } from "./kit.js"

const tool = (
  name: string,
  facts: {
    readonly discovery?: ToolDiscovery
    readonly source?: string
    readonly write?: true
    readonly codeMode?: false
  } = {}
) =>
  defineServerTool({
    name,
    summary: `Does ${name}.`,
    ...(facts.discovery === undefined ? {} : { discovery: facts.discovery }),
    description: `Does ${name}.`,
    parameters: Schema.toStandardSchemaV1(Schema.Struct({ text: Schema.optional(Schema.String) })),
    metadata:
      facts.write === undefined
        ? {
            effect: "none",
            display_name: name,
            kind: "tool",
            action: "read",
            source: facts.source ?? "_test",
            changes_state: false,
            concurrency_group: null,
            destructive: null,
            ...(facts.codeMode === undefined ? {} : { code_mode: false })
          }
        : {
            effect: "external",
            display_name: name,
            kind: "tool",
            action: "write",
            source: facts.source ?? "_test",
            changes_state: true,
            target: "reported",
            concurrency_group: null,
            destructive: false
          },
    execute: async (input) => `${name}:${input.text ?? ""}`
  })

const tools = [
  tool("file_read", { discovery: "direct" }),
  tool("email_search", { discovery: { group: "email" } }),
  tool("email_send", { discovery: { group: "email" }, write: true }),
  tool("email_label_list", { discovery: { group: "email_organize" } }),
  tool("calendar_search", { discovery: { group: "calendar" } }),
  tool("drive_upload", { discovery: { group: "drive_files" } }),
  tool("skill_list", { discovery: { group: "skills" } }),
  tool("vault_pay", { discovery: { group: "vault" }, codeMode: false }),
  tool("mcp__github__list_issues", { source: "mcp:github" }),
  tool("mcp__my.server__lookup", { source: "mcp:my.server" })
]

it("maps built-in, Google and MCP tools to arden namespaces keyed to their canonical names", () => {
  const sdk = makeCodeModeSdk(tools)
  expect(sdk.index(tools.map((each) => each.definition.name))).toEqual({
    calendar: { search: "calendar_search" },
    drive: { upload: "drive_upload" },
    mail: { label_list: "email_label_list", search: "email_search", send: "email_send" },
    mcp: {
      github: { list_issues: "mcp__github__list_issues" },
      my$2e$server: { lookup: "mcp__my.server__lookup" }
    },
    skills: { list: "skill_list" },
    vault: { pay: "vault_pay" }
  })
  expect(sdkNamespaceProblems(tools)).toEqual([])
  expect(
    sdkNamespaceProblems([
      tool("made_up_one", { discovery: { group: "made_up" } }),
      tool("email_send", { discovery: { group: "email" } }),
      tool("send", { discovery: { group: "email_organize" } })
    ])
  ).toEqual([
    "made_up_one has group made_up, which maps to no Code Mode namespace",
    "email_send takes the same Code Mode name as another tool in arden.mail",
    "send takes the same Code Mode name as another tool in arden.mail"
  ])
})

it("declares only direct tools and marks every other tool with its arden call", () => {
  const byName = new Map(tools.map((each) => [each.definition.name, each]))
  const entries = reachToolEntries(
    tools.map((each) => each.entry(() => ({ type: "object" }))),
    { tools: byName, scope: "all", bus: { sdk: makeCodeModeSdk(tools), readOnly: true } }
  )
  expect(
    entries.map((entry) => ({
      name: entry.meta.name,
      reach: entry.meta.host?.["reach"],
      sdk: entry.meta.host?.["sdk"]
    }))
  ).toEqual([
    { name: "file_read", reach: TOOL_REACH.direct, sdk: undefined },
    { name: "email_search", reach: TOOL_REACH.codeMode, sdk: "arden.mail.search" },
    { name: "email_send", reach: TOOL_REACH.action, sdk: undefined },
    { name: "email_label_list", reach: TOOL_REACH.codeMode, sdk: "arden.mail.label_list" },
    { name: "calendar_search", reach: TOOL_REACH.codeMode, sdk: "arden.calendar.search" },
    { name: "drive_upload", reach: TOOL_REACH.codeMode, sdk: "arden.drive.upload" },
    { name: "skill_list", reach: TOOL_REACH.codeMode, sdk: "arden.skills.list" },
    { name: "vault_pay", reach: TOOL_REACH.action, sdk: undefined },
    {
      name: "mcp__github__list_issues",
      reach: TOOL_REACH.codeMode,
      sdk: "arden.mcp.github.list_issues"
    },
    {
      name: "mcp__my.server__lookup",
      reach: TOOL_REACH.codeMode,
      sdk: "arden.mcp.my$2e$server.lookup"
    }
  ])
  const names = (list: ReadonlyArray<ToolEntry>) => list.map((entry) => entry.meta.name)
  expect(names(modelToolEntries(entries))).toEqual(names(entries))
  const bus = defineServerTool({
    name: "code_mode",
    summary: "Runs scripts.",
    description: "Runs scripts.",
    parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
    metadata: {
      effect: "none",
      display_name: "Code Mode",
      kind: "code",
      action: "execute",
      source: "_code",
      changes_state: false,
      concurrency_group: null,
      destructive: false,
      code_mode: false
    },
    execute: async () => "ran"
  })
  const withBus = [bus.entry(() => ({ type: "object" })), ...entries]
  expect(names(modelToolEntries(withBus))).toEqual([
    "code_mode",
    "file_read",
    "email_send",
    "vault_pay"
  ])
  const gateway = { ...bus.entry(() => ({ type: "object" })), meta: { name: "run_action" } }
  expect(names(modelToolEntries([gateway, ...withBus]))).toEqual([
    "run_action",
    "code_mode",
    "file_read"
  ])
})

const scriptHost = (
  toolset: Toolset,
  allowed: ReadonlySet<string>,
  catalog: ReadonlyArray<ReturnType<typeof tool>> = tools,
  readOnly = false
) => {
  const run = serverRunContext()
  const host = makeCodeModeHost({
    run,
    tools: catalog,
    scope: new Set(catalog.map((each) => each.definition.name)),
    readOnly,
    toolset: () => toolset
  })
  const called: Array<string> = []
  const execute = (code: string) =>
    executeScript({
      code,
      args: {},
      parentToolCallId: "script",
      signal: new AbortController().signal,
      executionProfileHash: "profile",
      agent: async () => null,
      sdk: host.sdk,
      list: host.list,
      describe: host.describe,
      tool: async (request) => {
        called.push(request.name)
        if (!allowed.has(request.name))
          throw new Error(`Tool "${request.name}" is not allowed by this script's allowed_tools`)
        return host.call({
          toolCallId: request.toolCallId,
          parent: { toolCallId: request.parentToolCallId, nesting: { kind: NESTING.code } },
          name: request.name,
          args: request.args,
          signal: request.signal,
          detached: false,
          messages: []
        })
      }
    })
  return { execute, called }
}

it("calls through arden.* and tools.* by canonical name under the same allowlist", async () => {
  const toolset = createToolset(tools, { toJsonSchema: () => ({ type: "object" }) })(
    serverRunContext()
  )
  const { execute, called } = scriptHost(
    toolset,
    new Set(["email_search", "mcp__github__list_issues"])
  )
  const outcome = await execute(`
    const viaSdk = await arden.mail.search({ text: "a" })
    const viaTools = await tools.email_search({ text: "b" })
    const viaMcp = await arden.mcp.github.list_issues({ text: "c" })
    const refused = await arden.calendar.search({}).then(() => "ran", (error) => error.message)
    const missing = (() => { try { return arden.nowhere } catch (error) { return error.message } })()
    const listed = await tools.list()
    const described = await tools.describe("email_label_list")
    return {
      contents: [viaSdk.content, viaTools.content, viaMcp.content],
      refused,
      missing,
      namespaces: listed.map((entry) => entry.namespace),
      call: described.call
    }
  `)
  expect(outcome).toMatchObject({
    status: "completed",
    value: {
      contents: ["email_search:a", "email_search:b", "mcp__github__list_issues:c"],
      refused: 'Tool "calendar_search" is not allowed by this script\'s allowed_tools',
      missing:
        "arden.nowhere is not available in this run; see await tools.list(). Available on arden: calendar, drive, mail, mcp, skills.",
      namespaces: [
        "calendar",
        "direct",
        "drive",
        "mail",
        "mcp.github",
        "mcp.my$2e$server",
        "skills"
      ],
      call: "arden.mail.label_list"
    }
  })
  expect(called).toEqual([
    "email_search",
    "email_search",
    "mcp__github__list_issues",
    "calendar_search"
  ])
})

it("keeps approval gates on a tool reached through arden.*", async () => {
  const toolset = createToolset(tools, {
    toJsonSchema: () => ({ type: "object" }),
    approvals: async (_run, names) =>
      Object.fromEntries(names.map((name) => [name, name === "email_send" ? "ask" : "approve"]))
  })(serverRunContext())
  const { execute, called } = scriptHost(toolset, new Set(["email_send"]))
  await expect(execute(`return await arden.mail.send({ text: "hi" })`)).rejects.toBeInstanceOf(
    PauseRequested
  )
  expect(called).toEqual(["email_send"])
})

it("keeps run_action absent from QuickJS discovery and rejects its canonical call", async () => {
  const catalog = [...Effect.runSync(runActionTools), ...tools]
  const toolset = createToolset(catalog, { toJsonSchema: () => ({ type: "object" }) })(
    serverRunContext()
  )
  const { execute } = scriptHost(toolset, new Set(["run_action"]), catalog)
  await expect(
    execute(`
    let described = false
    try { described = (await tools.describe("run_action")) != null } catch {}
    const names = (await tools.list()).flatMap((group) => group.tools)
    try {
      await tools.call("run_action", { action: "vault_pay", mode: "describe" })
      return { discovered: described || names.includes("run_action"), refusal: "ran" }
    } catch (error) {
      return { discovered: described || names.includes("run_action"), refusal: error.message }
    }
  `)
  ).resolves.toMatchObject({
    status: "completed",
    value: {
      discovered: false,
      refusal: expect.stringContaining("run_action cannot be called from a script")
    }
  })
})

it("lists available direct actions independently of the script gateway", () => {
  const catalog = [...Effect.runSync(runActionTools), ...tools]
  const entries = reachToolEntries(
    catalog.map((each) => each.entry(() => ({ type: "object" }))),
    {
      tools: new Map(catalog.map((each) => [each.definition.name, each])),
      scope: "all",
      bus: { sdk: makeCodeModeSdk(catalog), readOnly: false }
    }
  )
  expect(
    renderSdkIndex(
      entries.map((entry) => entry.meta),
      (name) => name !== "code_mode"
    )
  ).toContain("Direct actions (call with run_action, never from a script): vault_pay.")
})

it("keeps colliding MCP names distinct across catalog revisions and gates canonical calls", async () => {
  const catalog = [
    tool("mcp__my_server__lookup", { source: "mcp:my_server" }),
    tool("mcp__my-server__lookup", { source: "mcp:my-server" }),
    tool("mcp__my-server__look-up", { source: "mcp:my-server" }),
    tool("mcp__my-server__then", { source: "mcp:my-server" }),
    tool("mcp__my-server__123", { source: "mcp:my-server" })
  ]
  const key = "mcp__my-server__lookup"
  expect(makeCodeModeSdk(catalog).pathOf(key)).toEqual(
    makeCodeModeSdk(catalog.slice(1)).pathOf(key)
  )
  const toolset = createToolset(catalog, { toJsonSchema: () => ({ type: "object" }) })(
    serverRunContext()
  )
  const { execute, called } = scriptHost(toolset, new Set([key]), catalog)
  await expect(
    execute(`
      const value = await arden.mcp.my$2d$server.lookup({ text: "ok" })
      const denied = await arden.mcp.my_server.lookup({}).then(() => "ran", error => error.message)
      const names = (await tools.list("mcp.my$2d$server")).map(entry => entry.call).sort()
      return { value: value.content, denied, names }
    `)
  ).resolves.toMatchObject({
    status: "completed",
    value: {
      value: "mcp__my-server__lookup:ok",
      denied: 'Tool "mcp__my_server__lookup" is not allowed by this script\'s allowed_tools',
      names: [
        "arden.mcp.my$2d$server.$31$23",
        "arden.mcp.my$2d$server.$then",
        "arden.mcp.my$2d$server.look$2d$up",
        "arden.mcp.my$2d$server.lookup"
      ]
    }
  })
  expect(called).toEqual([key, "mcp__my_server__lookup"])
})

it("refuses research writes through both forms even with a permissive allowlist", async () => {
  const toolset = createToolset(tools, { toJsonSchema: () => ({ type: "object" }) })(
    serverRunContext()
  )
  const { execute, called } = scriptHost(
    toolset,
    new Set(["email_search", "email_send"]),
    tools,
    true
  )
  await expect(
    execute(`
      const read = await arden.mail.search({})
      const flat = await tools.email_send({}).then(() => "ran", error => error.message)
      let alias
      try { await arden.mail.send({}) } catch (error) { alias = error.message }
      return { read: read.content, flat, alias }
    `)
  ).resolves.toMatchObject({
    status: "completed",
    value: {
      read: "email_search:",
      flat: "email_send is not available in this chat",
      alias:
        "arden.mail.send is not available in this run; see await tools.list(). Available on arden.mail: label_list, search."
    }
  })
  expect(called).toEqual(["email_search", "email_send"])
})

const inlineServices: CodeModeServices = {
  sessions: partialService<SessionQueries["Service"]>("SessionQueries", {
    loadHistoryHeader: () => Effect.succeed(null)
  }),
  store: partialService("ScriptStore", {}),
  runner: partialService<Omit<CodeModeServices["runner"], "scratch" | "repls" | "budgets">>(
    "ScriptRunner",
    {}
  )
}

it("keeps root variables for fifteen idle minutes and child variables for one", async () => {
  const repls = createCodeModeReplPool()
  const root = serverRunContext()
  const child = serverRunContext({
    sessionId: "child",
    runId: "child-run",
    authority: runAuthority({ delegation: { depth: 1, chain: [root.runId] } })
  })
  const cell = async (run: typeof root, code: string) => {
    const response = await executeCodeMode(
      { code },
      { run, toolCallId: code, messages: [], signal: new AbortController().signal },
      { ...inlineServices, repls }
    )
    return response.data["value"]
  }
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  try {
    for (const run of [root, child]) expect(await cell(run, "const x = 42; return x")).toBe(42)
    vi.advanceTimersByTime(59_000)
    expect(await cell(child, "return x")).toBe(42)
    expect(await cell(root, "return x")).toBe(42)
    vi.advanceTimersByTime(61_000)
    expect(await cell(child, "return typeof x")).toBe("undefined")
    expect(await cell(root, "return x")).toBe(42)
    vi.advanceTimersByTime(15 * 60_000 - 1)
    expect(await cell(root, "return x")).toBe(42)
    vi.advanceTimersByTime(15 * 60_000)
    expect(await cell(root, "return typeof x")).toBe("undefined")
  } finally {
    vi.useRealTimers()
    await repls.disposeAll()
  }
})

it("refuses non-research agent() before a research script can detach", async () => {
  const run = serverRunContext()
  const host = makeCodeModeHost({
    run,
    tools,
    scope: new Set(["email_search"]),
    readOnly: true,
    toolset: () => undefined
  })
  const result = await executeCodeMode(
    { code: 'return await agent("Send email", { mode: "work" }).catch(error => error.message)' },
    {
      run: { ...run, codeMode: host },
      toolCallId: "research",
      signal: new AbortController().signal
    },
    inlineServices
  )
  expect(result.data["value"]).toBe("Research scripts can only start research agents")
})

it("intersects saved-script tool authority before dispatching canonical SDK calls", async () => {
  const seen: string[] = []
  const toolset = createToolset(tools, { toJsonSchema: () => ({ type: "object" }) })(
    serverRunContext()
  )
  const host = makeCodeModeHost({
    run: serverRunContext(),
    tools,
    scope: new Set(tools.map((each) => each.definition.name)),
    toolset: () => toolset,
    validateCall: async (request) => {
      seen.push(request.name)
    }
  })
  const value = await withTempDatabase(
    Effect.gen(function* () {
      const savedScripts = yield* SavedScriptStore
      yield* savedScripts.save({
        slug: "child-calendar",
        description: "Reads one calendar.",
        code: 'return (await arden.calendar.search({ text: "child" })).content',
        allowedTools: ["calendar_search"]
      })
      yield* savedScripts.save({
        slug: "parent-mail",
        description: "Reads mail and checks its scope.",
        code: `
          const mail = await arden.mail.search({ text: "parent" });
          const child = await scripts.run("child-calendar").catch(error => error.message);
          const flat = await tools.calendar_search({}).catch(error => error.message);
          return { mail: mail.content, child, flat };
        `,
        allowedTools: ["email_search"]
      })
      const services: CodeModeServices = {
        savedScripts,
        store: yield* ScriptStore,
        sessions: yield* SessionQueries,
        runner: partialService("ScriptRunner", {})
      }
      const result = yield* Effect.promise(() =>
        executeCodeMode(
          { script: "parent-mail" },
          {
            run: serverRunContext({ codeMode: host }),
            toolCallId: "script-root",
            signal: new AbortController().signal
          },
          services
        )
      )
      return result.data["value"]
    })
  )
  expect(value).toEqual({
    mail: "email_search:parent",
    child: expect.stringContaining(
      'Tool "calendar_search" is not allowed by script "child-calendar"'
    ),
    flat: 'Tool "calendar_search" is not allowed by script "parent-mail"\'s declared allowed_tools'
  })
  expect(seen).toEqual(["email_search"])
})

it("forwards non-text model_content blocks from nested calls on inline code_mode results", async () => {
  const imageBlock = { type: "image", media_type: "image/png", data: "aW1hZ2U=" } as const
  const fileRead = defineServerTool({
    name: "file_read",
    summary: "Reads a file.",
    discovery: { group: "files" },
    description: "Reads a file.",
    parameters: Schema.toStandardSchemaV1(Schema.Struct({ path: Schema.String })),
    metadata: {
      effect: "none",
      display_name: "Read File",
      kind: "filesystem",
      action: "read",
      source: "_filesystem",
      changes_state: false,
      concurrency_group: "filesystem",
      destructive: null
    },
    execute: async (input) => ({
      result: `Read ${input.path}`,
      model_content: [{ type: "text", text: "ignore duplicate text" }, imageBlock]
    })
  })
  const toolset = createToolset([fileRead], { toJsonSchema: () => ({ type: "object" }) })(
    serverRunContext()
  )
  const host = makeCodeModeHost({
    run: serverRunContext(),
    tools: [fileRead],
    scope: new Set(["file_read"]),
    toolset: () => toolset
  })
  const result = await executeCodeMode(
    {
      code: 'for (let i = 0; i < 6; i += 1) await arden.files.read({ path: `p${i}.png` }); return "ok"'
    },
    {
      run: serverRunContext({ codeMode: host }),
      toolCallId: "img-root",
      signal: new AbortController().signal
    },
    inlineServices
  )
  expect(result.data["value"]).toBe("ok")
  expect(result.model_content).toEqual([imageBlock, imageBlock, imageBlock, imageBlock])

  let capturedImages: ReadonlyArray<unknown> | undefined
  const detached = await executeCodeMode(
    {
      code: 'await arden.files.read({ path: "before.png" }); await agent("worker"); await arden.files.read({ path: "after.png" }); return "done"'
    },
    {
      run: serverRunContext({
        codeMode: host,
        agentCatalog: {
          available: async () => new Set(),
          agentModes: () => ["research"]
        }
      }),
      toolCallId: "img-detached",
      signal: new AbortController().signal
    },
    {
      sessions: partialService("SessionQueries", {
        loadHistoryHeader: () =>
          Effect.succeed({
            sessionId: "s-1",
            publicRef: "chat-1",
            kind: "chat",
            title: "Chat",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            archivedAt: null,
            spaceId: null,
            parentSessionId: null,
            treeRootSessionId: "s-1",
            agentMode: null,
            agentName: null,
            agentWorkspace: null,
            modelId: null,
            reasoningEffort: null,
            approvalMode: "ask",
            unreadCount: 0,
            lastReadSeq: 0,
            messageCount: 0,
            pinnedAt: null
          })
      }),
      store: partialService("ScriptStore", {
        create: () =>
          Effect.succeed({
            ref: "wf-img",
            originSessionRef: "chat-1",
            originSessionId: "s-1",
            originRunId: "r-1",
            originToolCallId: "img-detached",
            profileHash: "hash",
            status: "running",
            version: 1,
            attempt: 1,
            autoRetries: 0,
            error: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            endedAt: null
          })
      }),
      runner: partialService("ScriptRunner", {
        start: (input) =>
          Effect.promise(async () => {
            const settled = await input.adopted.adopt({
              agent: async () => "child-ok",
              signal: new AbortController().signal,
              onProgress: () => undefined
            })
            if (settled.status === "completed") capturedImages = settled.images
          })
      })
    }
  )
  expect(detached.preview).toBe("Moved to the background")
  expect(capturedImages).toEqual([
    { mediaType: "image/png", data: "aW1hZ2U=" },
    { mediaType: "image/png", data: "aW1hZ2U=" }
  ])
})

it("applies projectEntry when describing tools inside Code Mode", async () => {
  const execTool = tool("exec_command", { discovery: { group: "shell", core: true } })
  const host = makeCodeModeHost({
    run: serverRunContext(),
    tools: [execTool],
    scope: new Set(["exec_command"]),
    toolset: () => undefined,
    projectEntry: (entry) => ({
      ...entry,
      description: "Projected command description.",
      parameters: { type: "object", properties: { cmd: { type: "string" } }, required: ["cmd"] }
    })
  })
  const described = await host.describe("arden.shell.run")
  expect(described?.name).toBe("exec_command")
  expect(described?.call).toBe("arden.shell.run")
  expect(described?.signature).toContain("arden.shell.run(")
  expect(described?.description).toBe("Projected command description.")
  expect(described?.input_schema).toEqual({
    type: "object",
    properties: { cmd: { type: "string" } },
    required: ["cmd"]
  })
  expect(await host.describe("shell.run")).toEqual(described)
  expect(await host.describe("exec_command")).toEqual(described)
})

it("resolves canonical, full, and short SDK paths before RPC and prints scoped core signatures", async () => {
  const catalog = [
    tool("exec_command", { discovery: { group: "shell", core: true }, write: true }),
    tool("write_stdin", { discovery: { group: "shell", core: true } }),
    tool("file_read", { discovery: { group: "files", core: true } }),
    tool("file_search_text", { discovery: { group: "files", core: true } }),
    tool("email_search", { discovery: { group: "email" } })
  ]
  const sdk = makeCodeModeSdk(catalog)
  expect(sdk.index(catalog.map((each) => each.definition.name))).toEqual({
    files: { read: "file_read", search: "file_search_text" },
    mail: { search: "email_search" },
    shell: { run: "exec_command", stdin: "write_stdin" }
  })
  const toolset = createToolset(catalog, { toJsonSchema: () => ({ type: "object" }) })(
    serverRunContext()
  )
  const { execute, called } = scriptHost(
    toolset,
    new Set(catalog.map((each) => each.definition.name)),
    catalog
  )
  const outcome = await execute(`
    const a = await arden.shell.run({ text: "1" })
    const b = await tools.call("arden.shell.run", { text: "2" })
    const c = await tools.call("shell.run", { text: "3" })
    const d = await tools.call("exec_command", { text: "4" })
    const e = await arden.files.search({ text: "5" })
    const desc = await tools.describe("shell.run")
    const miss = await tools.describe("files.file_read").then(() => "ok", (err) => err.message)
    return {
      contents: [a.content, b.content, c.content, d.content, e.content],
      descCall: desc.call,
      descSig: desc.signature,
      miss
    }
  `)
  expect(outcome).toMatchObject({
    status: "completed",
    value: {
      contents: [
        "exec_command:1",
        "exec_command:2",
        "exec_command:3",
        "exec_command:4",
        "file_search_text:5"
      ],
      descCall: "arden.shell.run",
      descSig: expect.stringContaining("arden.shell.run("),
      miss: expect.stringContaining(
        "Available in arden.files: arden.files.read, arden.files.search."
      )
    }
  })
  expect(called).toEqual([
    "exec_command",
    "exec_command",
    "exec_command",
    "exec_command",
    "file_search_text"
  ])

  const byName = new Map(catalog.map((each) => [each.definition.name, each]))
  const roEntries = reachToolEntries(
    catalog.map((each) =>
      each.entry(() => ({
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"]
      }))
    ),
    { tools: byName, scope: "all", bus: { sdk, readOnly: true } }
  )
  const index = renderSdkIndex(
    roEntries.map((entry) => entry.meta),
    () => true
  )
  expect(index).toContain("arden.files.read(args: { path: string })")
  expect(index).toContain("arden.files.search(args: { path: string })")
  expect(index).not.toContain("arden.shell.run")
  expect(index).toContain("Other namespaces: mail (1)")
})
