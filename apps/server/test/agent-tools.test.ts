import { MODEL_PROVIDER_PROTOCOL, type ModelProvider } from "@arden-hq/loop"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { makeCodeModeHost } from "../src/tools/code-mode-host.js"
import { defineServerTool } from "../src/tools/define.js"
import { checkAgentTools } from "../src/tools/spawn-agent.js"
import { makeAgentToolCatalog } from "../src/tools/tool-catalog.js"
import { EMPTY_PARAMS, readToolMeta } from "../src/tools/tool-kit.js"
import { scopedToolNames } from "../src/tools/tool-scopes.js"
import { webFetchTools } from "../src/tools/web-fetch.js"
import { serverRunContext } from "./kit.js"

const checkpoint = defineServerTool({
  name: "checkpoint",
  description: "Check a browser procedure.",
  parameters: EMPTY_PARAMS,
  metadata: readToolMeta({
    display_name: "Checkpoint",
    source: "_browser",
    internal_catalog: true,
    invocation_only: true
  }),
  execute: async () => "ok"
})

const tools = [...Effect.runSync(webFetchTools), checkpoint]
const provider: ModelProvider = {
  protocolVersion: MODEL_PROVIDER_PROTOCOL,
  capabilities: (model) => ({
    hostedTools: model === "hosted" ? ["web_search"] : [],
    structuredOutput: "none"
  }),
  stream: () => {
    throw new Error("Preflight must not run the model")
  }
}

const catalog = (denied = new Set<string>()) =>
  makeAgentToolCatalog({
    run: serverRunContext(),
    tools: new Map(tools.map((tool) => [tool.definition.name, tool])),
    scopeNames: scopedToolNames(tools),
    omitTools: undefined,
    deniedTools: async () => new Set(denied),
    provider: () => provider,
    parent: async () => "hosted",
    background: async () => "plain"
  })

it("checks hosted requirements against the selected child model", async () => {
  const run = catalog()
  const required = ["web_fetch", "web_search"]
  await expect(checkAgentTools(run, "research", required, "plain")).rejects.toThrow(
    "cannot use web_search"
  )
  await checkAgentTools(run, "research", required, "hosted")
  await checkAgentTools(run, "research", required, { from: "parent" })
  await expect(checkAgentTools(run, "work", required, { from: "background" })).rejects.toThrow(
    "cannot use web_search"
  )
})

it("checks current denials on every launch and excludes invocation-only tools", async () => {
  const denied = new Set<string>()
  const run = catalog(denied)
  const required = ["web_fetch", "web_search"]
  await checkAgentTools(run, "research", required, "hosted")
  denied.add("web_fetch")
  denied.add("web_search")
  await expect(checkAgentTools(run, "research", required, "hosted")).rejects.toThrow(
    "cannot use web_fetch, web_search"
  )
  denied.clear()
  await checkAgentTools(run, "research", required, "hosted")
  await expect(checkAgentTools(run, "research", ["checkpoint"], "hosted")).rejects.toThrow(
    "cannot use checkpoint"
  )
})

it("lists child modes for local tools only while spawning is available", async () => {
  const denied = new Set<string>()
  const host = makeCodeModeHost({
    run: serverRunContext(),
    tools,
    scope: new Set(["web_fetch", "spawn_agent"]),
    agentModes: catalog(denied).agentModes,
    deniedTools: async () => new Set(denied),
    toolset: () => undefined
  })
  expect((await host.describe("web_fetch"))?.agent_modes).toEqual(["research", "code", "work"])
  denied.add("spawn_agent")
  expect((await host.describe("web_fetch"))?.agent_modes).toEqual([])
})
