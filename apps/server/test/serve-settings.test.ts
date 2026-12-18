import { newChat } from "./fixtures/new-chat.js"
import { daemonDecoders, LOCAL_CAPABILITY_HEADER } from "@arden-hq/protocol/daemon"
import { permissionDecoders } from "@arden-hq/protocol/permissions"
import { toolDecoders } from "@arden-hq/protocol/tools"
import { Schema } from "effect"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { readyLine, startConfigured, toolProfileFromSettings } from "../src/serve/serve.js"
import { parseSettings, readSettings, SettingsError } from "../src/serve/settings.js"
import { startServerWithLocalAccess } from "../src/server.js"
import { ALL_TOOLS_PROFILE, TOOL_PROFILE } from "../src/tools/tool-profile.js"

it("accepts retired settings while keeping strict validation for other fields", () => {
  const current = { dataDirectory: "/tmp/arden-settings", maxSteps: 3 }
  expect(parseSettings({ ...current, toolSearch: false })).toEqual(current)
  expect(parseSettings({ ...current, toolSearch: true })).toEqual(current)
  expect(parseSettings({ ...current, idleCompactionAfterMs: 240_000 })).toEqual(current)
  expect(() => parseSettings({ ...current, toolsSearch: false })).toThrow(SettingsError)
})

it("a settings file is refused with the reason when it cannot be applied", () => {
  const base = { dataDirectory: "/tmp/arden-settings" }
  expect(() => parseSettings({})).toThrow(SettingsError)
  expect(() => parseSettings({ ...base, dataDirectory: "relative" })).toThrow(/absolute/)
  expect(() => parseSettings({ ...base, stepLimit: 5 })).toThrow(SettingsError)
  expect(() =>
    parseSettings({ ...base, tools: [], blockedTools: { sources: [], tools: [] } })
  ).toThrow(/not both/)
  expect(() => parseSettings({ ...base, extraModels: ["b"] })).toThrow(/needs `model`/)
  expect(() => parseSettings({ ...base, model: "a", extraModels: ["a"] })).toThrow(/repeats/)
  expect(() =>
    parseSettings({
      ...base,
      provider: { kind: "responses", baseUrl: "http://127.0.0.1:9", apiKeyEnv: "KEY" }
    })
  ).toThrow(/needs `model` and `contextLimit`/)
  expect(() => parseSettings({ ...base, reasoningEffort: "high" })).toThrow(/needs `model`/)
  expect(() => parseSettings({ ...base, model: "a", helperModel: "b" })).toThrow(
    /must be `model` or one of `extraModels`/
  )
  expect(() => parseSettings({ ...base, approvalMode: "always" })).toThrow(SettingsError)
  expect(() =>
    parseSettings({
      ...base,
      model: "a",
      contextLimit: 1000,
      provider: { kind: "responses", baseUrl: "http://example.com", apiKeyEnv: "KEY" }
    })
  ).toThrow(/would send the key in clear text to example.com/)
  const withUrl = (baseUrl: string) => ({
    ...base,
    provider: { kind: "chat-completions", baseUrl }
  })
  expect(() => parseSettings(withUrl("http://127.0.0.1:8080/v1?key=secret"))).toThrow(/query/)
  expect(() => parseSettings(withUrl("http://127.0.0.1:8080/v1?"))).toThrow(/query/)
  expect(() => parseSettings(withUrl("http://127.0.0.1:8080/v1#models"))).toThrow(/fragment/)
  expect(() => parseSettings(withUrl("http://127.0.0.1:8080/v1#"))).toThrow(/fragment/)
  expect(parseSettings(withUrl("http://127.0.0.1:8080/v1"))).toEqual(
    withUrl("http://127.0.0.1:8080/v1")
  )
  expect(parseSettings(base)).toEqual(base)
})

it("a chat-completions provider needs only what its server does not report", () => {
  const base = { dataDirectory: "/tmp/arden-settings" }
  const provider = (fields: Record<string, string>) => ({
    ...base,
    provider: { kind: "chat-completions", baseUrl: "http://127.0.0.1:9931/v1", ...fields }
  })
  expect(parseSettings(provider({ server: "llama.cpp" }))).toEqual(
    provider({ server: "llama.cpp" })
  )
  expect(parseSettings(provider({}))).toEqual(provider({}))
  expect(() => parseSettings(provider({ server: "openrouter" }))).toThrow(SettingsError)
  expect(parseSettings({ ...provider({ server: "openrouter" }), model: "m" })).toBeDefined()
  expect(() => parseSettings({ ...provider({ server: "generic" }), model: "m" })).toThrow(
    SettingsError
  )
  expect(() => parseSettings(provider({ server: "vllm" }))).toThrow(/server/)
})

it("plain HTTP goes to any host only when no key is sent: a key never crosses the network in clear text", () => {
  const settings = (baseUrl: string, fields: Record<string, string> = {}) => ({
    dataDirectory: "/tmp/arden-settings",
    provider: { kind: "chat-completions", baseUrl, ...fields }
  })
  for (const url of ["http://host.docker.internal:8080/v1", "http://192.168.1.20:8080/v1"])
    expect(parseSettings(settings(url))).toEqual(settings(url))
  expect(() =>
    parseSettings(settings("http://192.168.1.20:8080/v1", { apiKeyEnv: "LLAMA_KEY" }))
  ).toThrow(SettingsError)
  expect(() =>
    parseSettings({
      dataDirectory: "/tmp/arden-settings",
      model: "m",
      contextLimit: 1000,
      provider: { kind: "responses", baseUrl: "http://192.168.1.20:8080/v1", apiKeyEnv: "KEY" }
    })
  ).toThrow(SettingsError)
  for (const url of ["http://127.0.0.1:8080/v1", "https://llama.example/v1"])
    expect(parseSettings(settings(url, { apiKeyEnv: "KEY" }))).toEqual(
      settings(url, { apiKeyEnv: "KEY" })
    )
  expect(() => parseSettings(settings("ftp://10.0.0.2/v1"))).toThrow(SettingsError)
  expect(() => parseSettings(settings("ftp://10.0.0.2/v1", { apiKeyEnv: "KEY" }))).toThrow(
    SettingsError
  )
})

it("builds the server tool profile from settings tools, blockedTools, and mcpServers", () => {
  expect(toolProfileFromSettings({})).toEqual(ALL_TOOLS_PROFILE)
  expect(
    toolProfileFromSettings({
      tools: ["exec_command"],
      mcpServers: [{ name: "linear", url: "https://mcp.linear.app/mcp" }]
    })
  ).toEqual({
    kind: TOOL_PROFILE.only,
    tools: ["exec_command"],
    sources: ["mcp:linear"]
  })
  expect(
    toolProfileFromSettings({
      blockedTools: { sources: ["gmail"], tools: ["spawn_agent"] }
    })
  ).toEqual({
    kind: TOOL_PROFILE.without,
    tools: ["spawn_agent"],
    sources: ["gmail"]
  })
})

it("a configured server refuses the owner's own data folder", async () => {
  await expect(
    startConfigured(
      parseSettings({ dataDirectory: join(homedir(), ".arden") }),
      startServerWithLocalAccess,
      {}
    )
  ).rejects.toThrow(/owner's own Arden folder/)
})

it("a configured server starts with its settings in place and publishes its access file", async () => {
  const root = await mkdtemp(join(tmpdir(), "arden-serve-"))
  const dataDirectory = join(root, "data")
  const workspace = join(root, "work")
  const settingsFile = join(root, "settings.json")
  await writeFile(
    settingsFile,
    JSON.stringify({
      dataDirectory,
      provider: { kind: "responses", baseUrl: "http://127.0.0.1:9", apiKeyEnv: "SERVE_TEST_KEY" },
      model: "test-model",
      contextLimit: 100_000,
      extraModels: ["small-model"],
      maxSteps: 40,
      tools: ["exec_command"],
      workspace,
      memory: false,
      automations: false,
      skillRoots: [],
      helperModel: "small-model",
      approvalMode: "allow",
      idleCompactionAfterMs: 0
    })
  )
  const configured = await startConfigured(
    await readSettings(settingsFile),
    startServerWithLocalAccess,
    { SERVE_TEST_KEY: "not-a-real-key" }
  )
  try {
    expect(configured.applied.offeredTools).toEqual(["exec_command"])
    expect(daemonDecoders.configuredServerReady(readyLine(configured))).toEqual({
      type: "ready",
      url: configured.server.url.href,
      dataDirectory,
      accessFile: join(dataDirectory, "cli-access.json"),
      usageFile: join(dataDirectory, "usage.json"),
      offeredTools: { kind: "listed", names: ["exec_command"] },
      toolsWithoutRule: [],
      mcpServers: [],
      provider: "responses",
      model: "test-model",
      contextWindow: 100_000
    })
    const catalogResponse = toolDecoders.catalog(await (await configured.request("/tools")).json())
    expect(catalogResponse.tools.map((tool) => tool.name)).toEqual(["exec_command"])
    const toolRules = permissionDecoders
      .rules(await (await configured.request("/permissions/rules")).json())
      .rules.filter((entry) => entry.subject.kind === "tool")
      .map((entry) => ({
        tool: entry.subject.kind === "tool" ? entry.subject.tool : undefined,
        decision: entry.decision
      }))
    expect(toolRules).toEqual([{ tool: "exec_command", decision: "allow" }])
    const access = daemonDecoders.cliAccess(
      JSON.parse(await readFile(configured.accessFile, "utf8"))
    )
    expect(configured.accessFile).toBe(join(dataDirectory, "cli-access.json"))
    expect(access.serverUrl).toBe(configured.server.url.href)
    expect(access.pid).toBe(process.pid)
    const headers = { "content-type": "application/json" }
    const get = async (path: string): Promise<unknown> => {
      const response = await configured.request(path, { headers })
      expect(response.status).toBe(200)
      return response.json()
    }
    const published = { [LOCAL_CAPABILITY_HEADER]: access.capability }
    expect(
      (await configured.server.fetch("/settings/intelligence", { headers: published })).status
    ).toBe(200)
    expect((await configured.server.fetch("/sessions")).status).toBe(403)

    expect(await get("/settings/intelligence")).toMatchObject({
      max_agent_depth: 1,
      max_concurrent_agents: 1
    })
    const { automations } = Schema.decodeUnknownSync(
      Schema.Struct({ automations: Schema.Array(Schema.Struct({ enabled: Schema.Boolean })) })
    )(await get("/automations"))
    expect(automations.length).toBeGreaterThan(0)
    expect(automations.every((automation) => !automation.enabled)).toBe(true)
    const created = await configured.request("/sessions", {
      method: "POST",
      headers,
      body: JSON.stringify(newChat({ name: "Configured" }))
    })
    const session = Schema.decodeUnknownSync(Schema.Struct({ session_id: Schema.String }))(
      await created.json()
    )
    expect(
      (await configured.request(`/context/experiments/${encodeURIComponent(session.session_id)}`))
        .status
    ).toBe(404)
  } finally {
    await configured.stop()
    await expect(readFile(configured.accessFile, "utf8")).rejects.toThrow()
  }
  const again = await startConfigured(
    parseSettings({
      dataDirectory,
      provider: { kind: "responses", baseUrl: "http://127.0.0.1:9", apiKeyEnv: "SERVE_TEST_KEY" },
      model: "test-model",
      contextLimit: 100_000,
      tools: ["exec_command", "spawn_agent"],
      subAgents: { maxConcurrent: 2 },
      workspace
    }),
    startServerWithLocalAccess,
    { SERVE_TEST_KEY: "not-a-real-key" }
  )
  try {
    expect(again.applied.offeredTools).toEqual(["exec_command", "spawn_agent"])
    const response = await again.request("/permissions/rules")
    const { rules } = permissionDecoders.rules(await response.json())
    const forTool = (tool: string) =>
      rules.filter((entry) => entry.subject.kind === "tool" && entry.subject.tool === tool)
    expect(forTool("spawn_agent").map((entry) => entry.decision)).toEqual(["allow"])
    expect(forTool("exec_command").map((entry) => entry.decision)).toEqual(["allow"])
    const settings = await again.request("/settings/intelligence")
    expect(await settings.json()).toMatchObject({ max_agent_depth: 3, max_concurrent_agents: 2 })
  } finally {
    await again.stop()
    await rm(root, { recursive: true, force: true })
  }
})
