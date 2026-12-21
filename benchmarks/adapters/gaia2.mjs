import { once } from "node:events"
import { existsSync } from "node:fs"
import { appendFile, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { createConnection } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"
import { SERVE_PROVIDER } from "../../apps/server/dist/serve/settings.js"
import { createHeadlessClient, startConfiguredServer } from "../../libs/headless/dist/index.js"
import { RUN_STATUS } from "../../libs/protocol/dist/runs/index.js"
import { parseJsonText } from "../../libs/std/dist/json-text.js"
import { sleep } from "../../libs/std/dist/sleep.js"
import { modelSettings } from "../profile.mjs"
import { resultText } from "../prompt-result.mjs"
import { createTrialSession, declineTrialRequest, submitTrialMessage } from "../trial-session.mjs"

const entry = fileURLToPath(new URL("../../apps/server/dist/main.js", import.meta.url))

function model({ PROVIDER, MODEL, THINKING, BASE_URL }) {
  if (!MODEL) throw new Error("Gaia2 must specify MODEL")
  const profile = {
    model: MODEL,
    reasoningEffort: THINKING || null,
    contextLimit: 200_000,
    apiKeyEnv: "API_KEY"
  }
  switch (PROVIDER) {
    case "openai-codex":
      if (BASE_URL) throw new Error("Codex uses its own endpoint")
      return modelSettings({
        ...profile,
        provider: SERVE_PROVIDER.codex,
        model: MODEL.startsWith("openai-codex/") ? MODEL : `openai-codex/${MODEL}`
      })
    case "openai":
      return modelSettings({
        ...profile,
        provider: SERVE_PROVIDER.responses,
        baseUrl: BASE_URL || "https://api.openai.com/v1"
      })
    case "anthropic":
      return modelSettings({
        ...profile,
        provider: SERVE_PROVIDER.anthropic,
        baseUrl: BASE_URL || "https://api.anthropic.com"
      })
    case "openrouter":
      return modelSettings({
        ...profile,
        provider: SERVE_PROVIDER.chatCompletions,
        baseUrl: BASE_URL || "https://openrouter.ai/api/v1"
      })
    case "openai-compat":
    case "openai-completions":
      if (!BASE_URL) throw new Error(`BASE_URL is required for provider: ${PROVIDER}`)
      return modelSettings({
        ...profile,
        provider: SERVE_PROVIDER.chatCompletions,
        baseUrl: BASE_URL
      })
    default:
      throw new Error(`Unsupported Gaia2 provider: ${PROVIDER}`)
  }
}

async function connect(path) {
  const deadline = Date.now() + 60_000
  for (;;) {
    const socket = createConnection(path)
    try {
      await once(socket, "connect")
      return socket
    } catch (error) {
      socket.destroy()
      if (Date.now() >= deadline || !["ENOENT", "ECONNREFUSED"].includes(error.code)) throw error
      await sleep(100)
    }
  }
}

async function readUsage(dataDirectory) {
  try {
    return parseJsonText(await readFile(join(dataDirectory, "usage.json"), "utf8"))
  } catch {
    return null
  }
}

async function serve(socket, client, sessionId, dataDirectory) {
  const pending = new Map()
  const declined = []
  const send = (frame) => socket.write(`${JSON.stringify(frame)}\n`)
  const respond = (id, state, message) => send({ type: "response", run_id: id, state, message })
  let updates = Promise.resolve()
  const enqueue = (operation) => {
    updates = updates.then(operation).catch((error) => socket.destroy(error))
  }

  async function finish(run) {
    const arrivals = pending.get(run.run_id)
    pending.delete(run.run_id)
    if (!arrivals?.length) return
    if (process.env.GAIA2_TRACE_FILE) {
      const row = {
        type: "arden_run",
        backend: "arden",
        provider: process.env.PROVIDER || "",
        model: process.env.MODEL || "",
        arrivals,
        run,
        cumulative_usage: await readUsage(dataDirectory)
      }
      await appendFile(process.env.GAIA2_TRACE_FILE, `${JSON.stringify(row)}\n`, { mode: 0o600 })
    }
    const id = arrivals.at(-1)
    if (run.status === RUN_STATUS.completed) respond(id, "final", resultText(run))
    else if (run.status === RUN_STATUS.cancelled) respond(id, "aborted", "")
    else respond(id, "error", `Arden run ended with status ${run.status}`)
  }

  async function accept(line) {
    const frame = parseJsonText(line)
    if (frame.type === "interrupt") {
      await Promise.all(
        [...pending.keys()].map((runId) =>
          client.cancel({ sessionId, runId }).catch(() => undefined)
        )
      )
      return
    }
    const { run_id: id, text } = frame
    if (frame.type !== "message" || !id || typeof text !== "string")
      throw new Error("Invalid Gaia2 worker frame")
    const submitted = await submitTrialMessage(client, sessionId, id, text)
    const arrivals = pending.get(submitted.runId)
    if (arrivals) {
      respond(arrivals.at(-1), "aborted", "")
      arrivals.push(id)
      return
    }
    pending.set(submitted.runId, [id])
    const onEvent = declineTrialRequest(client, submitted.runId, declined)
    client.wait(submitted, { onEvent }).then(
      (run) => enqueue(() => finish(run)),
      (error) => socket.destroy(error)
    )
  }

  const lines = createInterface({ input: socket })
  lines.on("error", (error) => socket.destroy(error))
  lines.on("line", (line) => enqueue(() => accept(line)))
  const stop = () => socket.destroy()
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
  try {
    send({ type: "ready" })
    await once(socket, "close")
  } finally {
    process.off("SIGINT", stop)
    process.off("SIGTERM", stop)
    lines.close()
  }
}

async function main() {
  const workspace = process.cwd()
  const shell =
    process.env.GAIA2_SHELL || (existsSync("/home/agent/bin/bash") ? "/home/agent/bin/bash" : null)
  const clockFile =
    process.env.GAIA2_CLOCK_FILE ||
    (existsSync("/tmp/faketime.rc") || process.env.FAKETIME || process.env.FAKETIME_TIMESTAMP_FILE
      ? process.env.FAKETIME_TIMESTAMP_FILE || "/tmp/faketime.rc"
      : null)
  const settings = {
    ...model(process.env),
    dataDirectory: await mkdtemp(join(tmpdir(), "arden-gaia2-")),
    workspace,
    maxModelRequests: 90,
    tools: ["exec_command"],
    memory: false,
    automations: false,
    skillRoots: [],
    commandSandbox: false,
    ...(shell ? { shell } : {}),
    ...(clockFile ? { clockFile } : {}),
    approvalMode: "allow"
  }
  const instructions = await readFile(join(workspace, "AGENTS.md"), "utf8")
  const rules = instructions
    .replaceAll("`terminal`", "`exec_command`")
    .replaceAll("`terminal(command=", "`exec_command(cmd=")
  await writeFile(join(settings.dataDirectory, "AGENTS.md"), rules, { mode: 0o600 })
  const config = join(settings.dataDirectory, "settings.json")
  await writeFile(config, JSON.stringify(settings), { mode: 0o600 })
  const env = { ...process.env }
  delete env.SHELL
  const server = await startConfiguredServer({ entry, config, env })
  try {
    const client = createHeadlessClient({
      baseUrl: server.connection.url,
      headers: server.connection.headers
    })
    const session = await createTrialSession(client, "Gaia2")
    const socket = await connect(process.env.HERMES_WORKER_SOCK || "/tmp/hermes-worker.sock")
    await serve(socket, client, session.session_id, settings.dataDirectory)
  } finally {
    await server.stop()
  }
}

await main()
