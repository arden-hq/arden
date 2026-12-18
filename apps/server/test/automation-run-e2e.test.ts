import { randomUUID } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  MODEL_PROVIDER_PROTOCOL,
  type ModelProvider,
  type ModelProviderRequest
} from "@arden-hq/loop"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { startServer, type ServerHandle } from "../src/index.js"
import type { HostedServerOptions } from "../src/config/options.js"
import type { ModelHost } from "../src/models/host.js"
import type { PlanReading } from "../src/models/plan-limits.js"
import { everyTrigger, newAutomation, sentenceTrigger } from "./fixtures/automation-input.js"
import { newChat } from "./fixtures/new-chat.js"
import { messageInput, receiptRunId } from "./fixtures/chat-requests.js"
import { chatDecoders, chatRequests, chatRoutes } from "@arden-hq/protocol/chat"
import { runRoutes } from "@arden-hq/protocol/runs"

const host: ModelHost = {
  models: [
    {
      id: "m",
      name: "m",
      provider: { id: "p", name: "P" },
      reasoningEfforts: [],
      context: { hardLimit: 32_768, compactionTrigger: 26_214 }
    }
  ],
  defaults: {
    chatModelId: "m",
    reasoningEfforts: {},
    roles: {
      background: { modelId: null, reasoningEffort: null },
      helper: { modelId: null, reasoningEffort: null }
    }
  }
}

const text = (request: ModelProviderRequest) => JSON.stringify(request.messages)

const completed = (
  request: ModelProviderRequest,
  message: { readonly content: string; readonly tool_calls: unknown }
) => [
  {
    _tag: "Completed" as const,
    message: { role: ROLE.assistant, reasoning_content: null, ...message },
    finish_reason: message.tool_calls === null ? "stop" : "tool_calls",
    usage: { prompt_tokens: 2, completion_tokens: 1 },
    model: request.model
  }
]

let releaseSlowTurn = () => {}
let slowTurn = Promise.resolve()
const holdSlowTurn = () => {
  slowTurn = new Promise<void>((resolve) => {
    releaseSlowTurn = resolve
  })
}

const toolCall = (request: ModelProviderRequest, name: string, args: unknown) =>
  completed(request, {
    content: "",
    tool_calls: [
      { id: `call-${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }
    ]
  })

const provider = {
  protocolVersion: MODEL_PROVIDER_PROTOCOL,
  capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
  stream: (request: ModelProviderRequest) => {
    const seen = text(request)
    if (seen.includes("BLOCK-ME") && !seen.includes("Blocked:"))
      return toolCall(request, "report", {
        event: "blocked",
        kind: "needs_input",
        line: "I need your city to check the weather."
      })
    if (seen.includes("SLOW-TURN") && !seen.includes("AUTOMATION-UPDATE"))
      return slowTurn.then(() =>
        completed(request, { content: "Slow turn done.", tool_calls: null })
      )
    if (seen.includes("FAIL-ME")) throw new Error("provider exploded")
    return completed(request, { content: "The weather is fine today.", tool_calls: null })
  }
} as unknown as ModelProvider

interface RunRow {
  readonly status: string
}

let databasePath = ""
const withServer = async (
  body: (server: ServerHandle) => Promise<void>,
  options: Pick<
    HostedServerOptions,
    "provider" | "modelHost" | "planLimits" | "keepAutomationsAtStartup"
  > = {}
) => {
  const directory = await mkdtemp(join(tmpdir(), "arden-automation-e2e-"))
  let server: ServerHandle | undefined
  try {
    server = await startServer({
      port: 0,
      databasePath: (databasePath = join(directory, "arden.db")),
      provider,
      modelHost: host,
      sharedSkillRoots: [],
      memory: false,
      ...options
    })
    await body(server)
  } finally {
    await server?.stop().catch(() => undefined)
    await rm(directory, { recursive: true, force: true })
  }
}

const json = async (server: ServerHandle, method: string, path: string, body?: unknown) => {
  const response = await server.fetch(path, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  })
  const raw = await response.text()
  return { status: response.status, body: raw === "" ? undefined : (JSON.parse(raw) as unknown) }
}

const runOnce = async (
  server: ServerHandle,
  prompt: string,
  settled: string,
  extra: Record<string, unknown> = {}
) => {
  const created = await json(
    server,
    "POST",
    "/automations",
    newAutomation({
      name: prompt,
      prompt,
      history: "fresh",
      triggers: [everyTrigger("1h")],
      idempotency_key: randomUUID(),
      ...extra
    })
  )
  if (created.status !== 200) throw new Error(JSON.stringify(created.body))
  const { task_id } = created.body as { readonly task_id: string }
  const startedAt = Date.now()
  expect(await json(server, "POST", `/automations/${task_id}/run`)).toEqual({
    status: 200,
    body: { status: "started" }
  })
  let last: RunRow | undefined
  await expect
    .poll(
      async () => {
        const runs = await json(server, "GET", `/automations/${task_id}/runs?limit=5`)
        last = (runs.body as { readonly runs: ReadonlyArray<RunRow> }).runs[0]
        return last?.status
      },
      { timeout: 40_000, interval: 100 }
    )
    .toBe(settled)
  const elapsed = Date.now() - startedAt
  return { task_id, elapsed }
}

const deliveriesInto = (sessionId: string) => {
  const db = new DatabaseSync(databasePath, { readOnly: true })
  try {
    return db
      .prepare(
        `SELECT subject, status, last_error FROM automation_deliveries
         WHERE json_extract(payload, '$.sessionId') = ? ORDER BY created_at`
      )
      .all(sessionId)
  } finally {
    db.close()
  }
}

describe("a user Automation run end to end", () => {
  it("defers a passing event wake when the plan reaches its limit during screening", async () => {
    const resetsAt = Date.now() + 5 * 60_000
    let usedPercent = 0
    const latest = (): PlanReading => ({
      provider: "p",
      plan: undefined,
      credits: undefined,
      observedAt: Date.now(),
      windows: [{ usedPercent, resetsAt, windowSeconds: 3_600 }]
    })
    const requests: Array<string> = []
    await withServer(
      async (server) => {
        const created = await json(
          server,
          "POST",
          "/automations",
          newAutomation({
            name: "Quota while screening",
            prompt: "MARKER_QUOTA_WAKE_MUST_NOT_RUN",
            history: "fresh",
            triggers: [sentenceTrigger("task.changed", "MARKER_QUOTA_SCREEN_CONDITION")],
            idempotency_key: randomUUID()
          })
        )
        expect(created.status).toBe(200)
        const { task_id: automationId } = Schema.decodeUnknownSync(
          Schema.Struct({ task_id: Schema.String })
        )(created.body)
        using sql = new DatabaseSync(databasePath, { readOnly: true })
        const spaceId = sql.prepare("SELECT space_id FROM spaces WHERE kind = 'main'").get()?.[
          "space_id"
        ]
        if (typeof spaceId !== "string") throw new Error("Expected the Main Space")
        const task = await json(server, "POST", `/spaces/${spaceId}/work`, {
          text: "Quota test task",
          body: { kind: "plain" },
          owner: "user",
          runs_in: "background",
          token_budget: { kind: "uncapped" }
        })
        expect(task.status).toBeLessThan(300)
        await expect
          .poll(
            () =>
              sql
                .prepare(`SELECT q.claimed_at, q.next_attempt_at, r.chat_run_id
        FROM automation_event_queue q JOIN automation_runs r ON r.id = json_extract(q.context, '$.automation_run_id')
        WHERE q.task_id = ?`)
                .get(automationId),
            { timeout: 12_000 }
          )
          .toMatchObject({
            claimed_at: null,
            next_attempt_at: new Date(resetsAt).toISOString(),
            chat_run_id: null
          })
        expect(
          requests.filter((request) => request.includes("MARKER_QUOTA_SCREEN_CONDITION"))
        ).toHaveLength(1)
        expect(requests.some((request) => request.includes("MARKER_QUOTA_WAKE_MUST_NOT_RUN"))).toBe(
          false
        )
      },
      {
        provider: {
          ...provider,
          stream: async function* (request) {
            const seen = text(request)
            requests.push(seen)
            const screening = seen.includes("MARKER_QUOTA_SCREEN_CONDITION")
            if (screening) usedPercent = 100
            yield {
              _tag: "Completed",
              message: {
                role: ROLE.assistant,
                content: screening ? '{"answer":true}' : "Unexpected run",
                tool_calls: null,
                reasoning_content: null
              },
              finish_reason: "stop",
              usage: { prompt_tokens: 2, completion_tokens: 1 },
              model: request.model
            }
          }
        },
        modelHost: {
          ...host,
          defaults: {
            ...host.defaults,
            roles: { ...host.defaults.roles, helper: { modelId: "m", reasoningEffort: null } }
          }
        },
        planLimits: {
          latest,
          history: () => [],
          refresh: async () => latest(),
          onReading: () => () => {}
        },
        keepAutomationsAtStartup: new Set()
      }
    )
  })

  it("runs now, settles promptly and pauses and resumes", { timeout: 90_000 }, async () => {
    await withServer(async (server) => {
      const finished = await runOnce(server, "Tell me the weather.", "completed")
      expect(finished.elapsed).toBeLessThan(5_000)
      expect((await json(server, "POST", `/automations/${finished.task_id}/toggle`)).body).toEqual({
        enabled: false
      })
      expect((await json(server, "POST", `/automations/${finished.task_id}/toggle`)).body).toEqual({
        enabled: true
      })
    })
  })

  it("settles a blocked run promptly as blocked", { timeout: 90_000 }, async () => {
    await withServer(async (server) => {
      const blocked = await runOnce(server, "BLOCK-ME weather", "blocked")
      expect(blocked.elapsed).toBeLessThan(5_000)
    })
  })

  it("settles a failed run promptly and lists it in the inbox", { timeout: 90_000 }, async () => {
    await withServer(async (server) => {
      const failed = await runOnce(server, "FAIL-ME weather", "failed")
      expect(failed.elapsed).toBeLessThan(5_000)
      const inbox = (await json(server, "GET", "/inbox")).body as {
        readonly groups: ReadonlyArray<{ readonly kind: string; readonly count: number }>
      }
      expect(inbox.groups).toEqual([expect.objectContaining({ kind: "failures", count: 1 })])
    })
  })

  it(
    "delivers its update into a chat of yours as soon as that chat's turn ends",
    { timeout: 90_000 },
    async () => {
      await withServer(async (server) => {
        const chat = await json(server, "POST", "/sessions", newChat({ name: "Mine" }))
        const { session_id } = chat.body as { readonly session_id: string }
        holdSlowTurn()
        const receipt = chatDecoders.receipt(
          (
            await json(
              server,
              "POST",
              chatRoutes.message,
              JSON.parse(chatRequests.message(messageInput(session_id, "SLOW-TURN")).body)
            )
          ).body
        )
        await runOnce(server, "AUTOMATION-UPDATE weather", "completed", {
          chat: { kind: "yours", session_id }
        })
        await expect
          .poll(() => deliveriesInto(session_id), { timeout: 5_000, interval: 50 })
          .toEqual([{ subject: "finished", status: "pending", last_error: expect.any(String) }])
        const releasedAt = Date.now()
        releaseSlowTurn()
        await expect
          .poll(
            async () => (await json(server, "GET", runRoutes.detail(receiptRunId(receipt)))).body,
            {
              timeout: 5_000,
              interval: 50
            }
          )
          .toMatchObject({ status: "completed" })
        await expect
          .poll(() => deliveriesInto(session_id).map((row) => row.status), {
            timeout: 5_000,
            interval: 50
          })
          .toEqual(["delivered"])
        expect(Date.now() - releasedAt).toBeLessThan(900)
      })
    }
  )
})
