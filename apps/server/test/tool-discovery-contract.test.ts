import { expect, it } from "vitest"
import { ACTOR } from "../src/execution/authority.js"
import { defineServerTool, type ToolDiscovery } from "../src/tools/define.js"
import { makeCodeModeSdk } from "../src/tools/code-mode-sdk.js"
import { reachToolEntries } from "../src/tools/tool-catalog.js"
import { EMPTY_PARAMS } from "../src/tools/tool-kit.js"
import { scopedRunToolNames, scopedToolNames } from "../src/tools/tool-scopes.js"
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

it("routes a narrow run's own protocol tools through run_action and the rest through code_mode", () => {
  const claim = tool("claim_record", {
    discovery: { group: "research" },
    internalCatalog: true,
    privateScope: "agent_research"
  })
  const lookup = tool("health_status", { discovery: { group: "health" } })
  const tools = [claim, lookup]
  const byName = new Map(tools.map((each) => [each.definition.name, each]))
  const reach = (scope: ToolScopeKey) =>
    reachToolEntries(
      tools.map((each) => each.entry(schema)),
      { tools: byName, scope, bus: { sdk: makeCodeModeSdk(tools), readOnly: true } }
    ).map((entry) => [entry.meta.name, entry.meta.host?.["reach"]])
  expect(reach("agent_research")).toEqual([
    ["claim_record", "action"],
    ["health_status", "code_mode"]
  ])
  expect(reach("all")).toEqual([
    ["claim_record", "code_mode"],
    ["health_status", "code_mode"]
  ])
})

it("advertises private agent tools only within the owning scope", () => {
  const exec = tool("exec_command", { discovery: "direct" })
  const spawn = tool("spawn_agent", { discovery: "direct" })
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

  const tools = [exec, spawn, claim, summary]
  const scopes = scopedToolNames(tools)
  const names = (primary: ToolScopeKey) =>
    scopedRunToolNames(tools, scopes, primary, [], { kind: ACTOR.unrecorded })
  expect([...names("all")]).toEqual(["exec_command", "spawn_agent"])
  expect(names("agent_research").has("claim_record")).toBe(true)
  expect(names("agent_research").has("set_chat_summary")).toBe(false)
  expect(names("agent_code").has("claim_record")).toBe(false)
})
