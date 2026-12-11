import { expect, it } from "vitest"
import { defineServerTool, type ToolDiscovery } from "../src/tools/define.js"
import {
  applyToolCatalog,
  preloadToolNames,
  SPACE_CHAT_PRELOAD,
  SPECIAL_CHAT_PRELOAD,
  treeToolNames
} from "../src/tools/tool-catalog.js"
import { EMPTY_PARAMS } from "../src/tools/tool-kit.js"
import { scopedToolNames } from "../src/tools/tool-scopes.js"
import type { ToolScopeKey } from "../src/execution/policy.js"

const tool = (
  name: string,
  extra: {
    readonly discovery?: unknown
    readonly source?: string
    readonly hosted?: true
    readonly internalCatalog?: boolean
    readonly privateScope?: ToolScopeKey
  } = {}
) =>
  defineServerTool({
    name,
    summary: `Does ${name}.`,
    ...(extra.discovery === undefined ? {} : { discovery: extra.discovery as ToolDiscovery }),
    description: `The long text the model reads for ${name}.`,
    parameters: EMPTY_PARAMS,
    metadata: {
      effect: "none",
      display_name: name,
      kind: "tool",
      action: "read",
      source: extra.source ?? "_test",
      changes_state: false,
      concurrency_group: null,
      destructive: null,
      ...(extra.hosted === undefined ? {} : { hosted: true }),
      ...(extra.internalCatalog === undefined ? {} : { internal_catalog: extra.internalCatalog }),
      ...(extra.privateScope === undefined ? {} : { private_scope: extra.privateScope })
    },
    execute: async () => "done"
  })
const schema = () => ({ type: "object", properties: {} })

it("a malformed fact is refused where the tool is defined", () => {
  for (const discovery of [
    "always",
    {},
    { group: "" },
    { group: "Made_Up" },
    { group: "made-up" },
    { group: "browser" },
    { group: "mcp_made_up" },
    { group: "made_up", extra: true },
    { group: 7 }
  ])
    expect(() => tool("made_up_bad", { discovery }), JSON.stringify(discovery)).toThrow(
      /made_up_bad has an invalid discovery/
    )
  expect(() => tool("made_up_ok", { discovery: { group: "web_browser" } })).not.toThrow()
})

it("a broad run defers by the definition's fact; MCP tools get their server's group", () => {
  const tools = [
    tool("made_up_always", { discovery: "always_loaded" }),
    tool("made_up_grouped", { discovery: { group: "made_up" } }),
    tool("made_up_none"),
    tool("made_up_hosted", { hosted: true }),
    tool("mcp__my_server__lookup", { source: "mcp:my.server/1" })
  ]
  const entries = tools.map((each) => each.entry(schema))
  const context = (scope: "all" | "worker") => ({
    scopes: [scope] as const,
    tools: new Map(tools.map((each) => [each.definition.name, each]))
  })
  const shown = applyToolCatalog(entries, context("all")).map((entry) => ({
    name: entry.meta.name,
    deferred: entry.meta.deferred,
    group: entry.meta.group
  }))
  expect(shown).toEqual([
    { name: "made_up_always", deferred: false, group: undefined },
    { name: "made_up_grouped", deferred: true, group: "made_up" },
    { name: "made_up_none", deferred: true, group: undefined },
    { name: "made_up_hosted", deferred: false, group: undefined },
    { name: "mcp__my_server__lookup", deferred: true, group: "mcp_my_server_1" }
  ])
  expect(applyToolCatalog(entries, context("worker"))).toEqual(entries)
})

it("a chat preload is its named tools, then its groups' tools in definition order", () => {
  const tools = [
    tool("made_up_b", { discovery: { group: "second" } }),
    tool("made_up_a", { discovery: { group: "first" } }),
    tool("made_up_c", { discovery: { group: "second" } }),
    tool("made_up_d", { discovery: "always_loaded" })
  ]
  expect(
    preloadToolNames(tools, { tools: ["made_up_d", "excluded_tool"], groups: ["second", "first"] })
  ).toEqual(["made_up_d", "made_up_b", "made_up_c", "made_up_a"])
})

it("keeps space and special chat preloads lean so secondary tools load on demand", () => {
  expect(SPACE_CHAT_PRELOAD.groups).toEqual([])
  expect(SPACE_CHAT_PRELOAD.tools.length).toBeLessThanOrEqual(6)
  expect(SPECIAL_CHAT_PRELOAD.onboarding.tools).not.toContain("ask_user")
  expect(SPECIAL_CHAT_PRELOAD.onboarding.tools).not.toContain("skill")
  expect(SPECIAL_CHAT_PRELOAD.onboarding.tools).not.toContain("wiki_read_page")
})

it("includes internal agent tools in treeToolNames only when spawn_agent or their own scope is active, and never leaks chat_summary", () => {
  const exec = tool("exec_command", { discovery: "always_loaded" })
  const spawn = tool("spawn_agent", { discovery: "always_loaded" })
  const claim = tool("claim_record", {
    discovery: { group: "research" },
    internalCatalog: true,
    privateScope: "agent_research"
  })
  const summary = tool("set_chat_summary", {
    discovery: { group: "chat_summary" },
    internalCatalog: true,
    privateScope: "chat_summary"
  })

  const withoutSpawn = [exec, claim, summary]
  expect([...treeToolNames(withoutSpawn, scopedToolNames(withoutSpawn), ["all"])]).toEqual([
    "exec_command"
  ])
  expect([
    ...treeToolNames(withoutSpawn, scopedToolNames(withoutSpawn), ["agent_research"])
  ]).toEqual(["exec_command", "claim_record"])

  const withSpawn = [exec, spawn, claim, summary]
  expect([...treeToolNames(withSpawn, scopedToolNames(withSpawn), ["all"])]).toEqual([
    "exec_command",
    "spawn_agent",
    "claim_record"
  ])
  expect([
    ...treeToolNames(withSpawn, scopedToolNames(withSpawn), ["all"], new Set(["spawn_agent"]))
  ]).toEqual(["exec_command", "spawn_agent"])
})
