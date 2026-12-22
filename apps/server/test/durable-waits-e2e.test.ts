import {
  MODEL_PROVIDER_PROTOCOL,
  type ChatMessage,
  type ModelProvider,
  type ModelProviderRequest
} from "@arden-hq/loop"
import { chatDecoders, chatRequests, chatRoutes } from "@arden-hq/protocol/chat"
import { runDecoders, runRoutes } from "@arden-hq/protocol/runs"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Schema } from "effect"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { expect, it } from "vitest"
import { startServer, type ServerHandle } from "../src/index.js"
import type { ModelHost } from "../src/models/host.js"
import {
  CODE_MODE_TOOL,
  RUN_ACTION_TOOL,
  WORKFLOW_CANCEL_TOOL
} from "../src/persistence/tools/tool-roles.js"
import { newAutomation, sentenceTrigger } from "./fixtures/automation-input.js"
import { messageInput, receiptRunId } from "./fixtures/chat-requests.js"
import { newChat } from "./fixtures/new-chat.js"

const headers = { "content-type": "application/json" }
const decodeSession = Schema.decodeUnknownSync(Schema.Struct({ session_id: Schema.String }))
const decodeText = Schema.decodeUnknownSync(Schema.String)
const startTime = "2026-12-18T08:00:00.000Z"
const wakeTime = "2026-12-18T08:01:00.000Z"

const modelHost: ModelHost = {
  models: [
    {
      id: "script-test",
      name: "Script test",
      provider: { id: "fake", name: "Fake" },
      reasoningEfforts: [],
      context: { hardLimit: 200_000, compactionTrigger: 160_000 }
    }
  ],
  defaults: {
    chatModelId: "script-test",
    reasoningEfforts: {},
    roles: {
      background: { modelId: "script-test", reasoningEffort: null },
      helper: { modelId: null, reasoningEffort: null }
    }
  }
}

const script = `
  const start = await now();
  const fixed = Date.now();
  const read = await tools.current_time({});
  if (!args.rolled) {
    await scratch.put("checkpoint", { start, fixed, read });
    await sleepUntil(start + 60_000);
    await continueAsNew({ rolled: true });
  }
  return { next: start, fixed, checkpoint: await scratch.get("checkpoint") };
`

const childScript = `
  await sleepUntil(await now() + 60_000);
  await scratch.put("child-ran", true);
  return "child finished";
`

const permissionScript = `
  await sleepUntil(await now() + 60_000);
  try {
    await tools.session_create({ name: "Revoked workflow write" });
    return "write allowed";
  } catch {
    return "write blocked";
  }
`

const liveScript = `
  const before = await now();
  const wake = await sleepUntil(before + 2_000);
  return { wake, before, after: await now() };
`

const variablesScript = `
  rows.push(rows.length);
  await sleepUntil(await now() + 60_000);
  return "total " + total(rows);
`

const messageText = (message: ChatMessage): string =>
  typeof message.content === "string" ? message.content : JSON.stringify(message.content)

const toolCall = (id: string, name: string, args: unknown) => ({
  role: ROLE.assistant,
  content: null,
  tool_calls: [
    { id, type: "function" as const, function: { name, arguments: JSON.stringify(args) } }
  ],
  reasoning_content: null
})

const finish = { role: ROLE.assistant, content: "Done.", tool_calls: null, reasoning_content: null }

const scriptedProvider = (
  cancelRef: () => string,
  requests: Array<ModelProviderRequest>,
  file: string
): ModelProvider => ({
  protocolVersion: MODEL_PROVIDER_PROTOCOL,
  capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
  stream: (request) => {
    requests.push(request)
    const answered = (id: string) =>
      request.messages.some((message) => message.role === ROLE.tool && message.tool_call_id === id)
    const user = request.messages.findLast((message) => message.role === ROLE.user)
    const words = user === undefined ? "" : messageText(user)
    const assignment = request.messages.find(
      (m) => m.role === ROLE.interaction && m.kind === "assignment"
    )
    const task = assignment && messageText(assignment)
    const replies = workflowReplies(request.messages)
    const cancellable = words === "Cancel wait test"
    const message = (() => {
      if (task?.includes("Fail the check")) throw new Error("Child check failed")
      const replay = replayCases.find((test) => test.prompt === words)
      if (replay && !answered("loop"))
        return toolCall("loop", CODE_MODE_TOOL, { code: replay.code, max_agents: replay.limit })
      if (words === "Read after timer" && !answered("check"))
        return toolCall("check", CODE_MODE_TOOL, {
          code: `
            const read = () => arden.files.read({ path: ${JSON.stringify(file)} })
              .then(() => "present", () => "missing")
            const before = await read()
            await sleepUntil(await now() + 60_000)
            return before + "/" + await read()
          `
        })
      if (words === "Send a sample") {
        const attempt = requests.filter((r) => r.messages.some((m) => m.content === words)).length
        if (attempt === 1) throw new Error("No sample")
        return { ...finish, content: `sample${attempt}` }
      }
      if (words === "Spent while asleep") {
        for (const id of ["peer-a", "peer-b"]) {
          if (!answered(id))
            return toolCall(id, "spawn_agent", { mode: "research", task: "Compute the leaf" })
        }
      }
      if (task?.includes("Check child allowance") && !answered("allowance"))
        return toolCall("allowance", CODE_MODE_TOOL, {
          max_agents: 500,
          code: 'return "allowance=" + budget.remaining() + "/" + budget.total'
        })
      if (words === "Limit launches") {
        if (!answered("limit"))
          return toolCall("limit", CODE_MODE_TOOL, { max_agents: 1, code: "return budget.total" })
        if (!answered("spend"))
          return toolCall("spend", "spawn_agent", {
            mode: "research",
            task: "Check child allowance"
          })
        if (!answered("excess"))
          return toolCall("excess", "spawn_agent", { mode: "research", task: "Report progress" })
      }
      if (task?.includes("Broken leaf")) {
        if (!answered("nested"))
          return toolCall("nested", CODE_MODE_TOOL, {
            code: 'await sleepUntil(await now() + 1_000); throw Error("no evidence")'
          })
        if (!replies.some((m) => m.outcome === "failed")) {
          if (task.includes("sign-in"))
            throw Object.assign(new Error("Sign in again"), { code: "provider_auth" })
          if (task.includes("early error")) throw new Error("First reply interrupted")
          return { ...finish, content: "Still working" }
        }
        if (task.includes("pause"))
          return answered("retry")
            ? finish
            : toolCall("retry", CODE_MODE_TOOL, { code: childScript })
        if (task.includes("recover")) return { ...finish, content: "Fallback answer" }
        throw new Error("Child model failed")
      }
      if (words === "Summarize after recovery" && !answered("combine"))
        return toolCall("combine", CODE_MODE_TOOL, {
          code: 'return await llm(await agent("Broken leaf with recovery", {mode: "work"}))'
        })
      if (words === "Fallback answer") return { ...finish, content: "Summary of fallback" }
      if (words.startsWith("Broken leaf") && !answered("combine"))
        return toolCall("combine", CODE_MODE_TOOL, {
          code: `try { return await agent(${JSON.stringify(words)}, {mode: "work"}) } catch { return "child failed" }`
        })
      if (task?.includes("Compute the leaf A")) return { ...finish, content: "A" }
      if (task?.includes("Compute the leaf B")) return { ...finish, content: "B" }
      if (task?.includes("Compute the leaf")) return { ...finish, content: "LEAF_42" }
      if (task?.includes("Collect the leaf")) {
        if (!answered("nested"))
          return toolCall("nested", CODE_MODE_TOOL, {
            code: 'await sleepUntil(await now() + 60_000); return await agent("Compute the leaf")'
          })
        const collected = replies.some((m) => messageText(m).includes("LEAF_42"))
        return { ...finish, content: collected ? "CHILD_42" : "Still working" }
      }
      if ((words === "Combine children" || words === "Combine after timer") && !answered("combine"))
        return toolCall("combine", CODE_MODE_TOOL, {
          code: `
            ${words === "Combine after timer" ? "await sleepUntil(await now())" : ""}
            return (await agent("Collect the leaf", {mode: "work"})) === "CHILD_42" ? 42 : -1
          `
        })
      if (task?.includes("Child wait test") && !answered("child-script"))
        return toolCall("child-script", CODE_MODE_TOOL, { code: childScript })
      if (task?.includes("Child wait test") && replies.some((m) => m.outcome === "cancelled"))
        return { ...finish, content: "Child acknowledged cancellation" }
      if (words === "Spawn wait test" && !answered("spawn"))
        return toolCall("spawn", "spawn_agent", {
          mode: "work",
          name: "Wait child",
          task: "Child wait test"
        })
      if (words === "Permission wait test" && !answered("permission-script"))
        return toolCall("permission-script", CODE_MODE_TOOL, { code: permissionScript })
      if (words === "Event wait test" && !answered("event-wait"))
        return toolCall("event-wait", CODE_MODE_TOOL, {
          code: 'return await waitForEvent({ topic: "task.changed" });'
        })
      if (words === "Variables wait test" && !answered("setup"))
        return toolCall("setup", CODE_MODE_TOOL, {
          code: "const rows = [40]; const total = (list) => list.reduce((a, b) => a + b, 0)"
        })
      if (words === "Variables wait test" && !answered("variables"))
        return toolCall("variables", CODE_MODE_TOOL, { code: variablesScript })
      if (words === "Live wait test" && !answered("live"))
        return toolCall("live", CODE_MODE_TOOL, { code: liveScript })
      if ((words === "Restart wait test" || cancellable) && !answered("script"))
        return toolCall("script", CODE_MODE_TOOL, {
          code: cancellable ? childScript : script
        })
      if (cancellable && !answered("cancel"))
        return toolCall("cancel", RUN_ACTION_TOOL, {
          action: WORKFLOW_CANCEL_TOOL,
          input: { workflow_ref: cancelRef() }
        })
      return finish
    })()
    return [
      {
        _tag: "Completed",
        message,
        finish_reason: message.tool_calls === null ? "stop" : "tool_calls",
        usage: { prompt_tokens: 10, completion_tokens: 5 },
        model: request.model
      }
    ]
  }
})

const withRuntime = async (
  use: (input: {
    readonly open: (frozen?: boolean, keep?: ReadonlySet<string>) => Promise<ServerHandle>
    readonly db: () => DatabaseSync
    readonly file: string
    readonly requests: ReadonlyArray<ModelProviderRequest>
    readonly restart: (id: string, change?: () => void | Promise<void>) => Promise<void>
    readonly stop: () => Promise<void>
    readonly setClock: (value: string) => Promise<void>
  }) => Promise<void>
): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), "arden-durable-e2e-"))
  const databasePath = join(directory, "arden.db")
  const file = join(directory, "arrived.txt")
  const clockFile = join(directory, "clock")
  const setClock = (value: string) => writeFile(clockFile, value)
  const db = () => {
    const sql = new DatabaseSync(databasePath)
    sql.exec("PRAGMA busy_timeout = 2000")
    return sql
  }
  let server: ServerHandle | undefined
  const requests: Array<ModelProviderRequest> = []
  const provider = scriptedProvider(
    () => {
      using sql = db()
      return decodeText(
        sql
          .prepare(
            "SELECT script_ref AS ref FROM code_mode_scripts WHERE origin_tool_call_id = 'script'"
          )
          .get()?.["ref"]
      )
    },
    requests,
    file
  )
  const stop = async () => {
    await server?.stop()
    server = undefined
  }
  const open = async (frozen = true, keep: ReadonlySet<string> = new Set()) => {
    await stop()
    server = await startServer({
      port: 0,
      databasePath,
      ...(frozen ? { clockFile } : {}),
      provider,
      modelHost,
      sharedSkillRoots: [],
      memory: false,
      keepAutomationsAtStartup: keep
    })
    return server
  }
  const restart = async (id: string, change?: () => void | Promise<void>) => {
    using sql = db()
    await expect
      .poll(() => workflow(sql, id), { timeout: 12_000 })
      .toMatchObject({ waits: 1, origin_status: "completed" })
    await stop()
    await change?.()
    await setClock(wakeTime)
    await open()
  }
  try {
    await setClock(startTime)
    await use({ open, db, file, requests, stop, setClock, restart })
  } finally {
    await server?.stop()
    await rm(directory, { recursive: true, force: true })
  }
}

const startTurn = async (server: ServerHandle, words: string) => {
  const created = await server.fetch("/sessions", {
    method: "POST",
    headers,
    body: JSON.stringify(newChat())
  })
  expect(created.ok).toBe(true)
  const { session_id: sessionId } = decodeSession(await created.json())
  const response = await server.fetch(chatRoutes.message, {
    method: "POST",
    headers,
    body: chatRequests.message(messageInput(sessionId, words)).body
  })
  expect(response.ok).toBe(true)
  const runId = receiptRunId(chatDecoders.receipt(await response.json()))
  return { sessionId, runId }
}

const cancelRun = async (server: ServerHandle, runId: string) => {
  const response = await server.fetch(chatRoutes.cancel, {
    method: "POST",
    headers,
    body: chatRequests.cancel({ kind: "run", runId })
  })
  expect(response.ok).toBe(true)
}

const workflow = (db: DatabaseSync, callId: string) =>
  db
    .prepare(`
    SELECT script.status, script.attempt, script.origin_run_id,
      (SELECT status FROM chat_runs WHERE run_id = script.origin_run_id) AS origin_status,
      (SELECT COUNT(*) FROM script_waits WHERE script_ref = script.script_ref AND status = 'waiting') AS waits,
      (SELECT status FROM automation_deliveries WHERE json_extract(payload, '$.workflowRef') = script.script_ref) AS delivery,
      (SELECT body FROM automation_deliveries WHERE json_extract(payload, '$.workflowRef') = script.script_ref) AS body
    FROM code_mode_scripts AS script WHERE script.origin_tool_call_id = ?
  `)
    .get(callId)

const workflowReplies = (messages: ReadonlyArray<ChatMessage>) =>
  messages.flatMap((m) =>
    m.role === ROLE.interaction && m.from.source === "workflow" && m.kind === "completion"
      ? [m]
      : []
  )

const reportsFor = (requests: ReadonlyArray<ModelProviderRequest>, prompt: string) => {
  const parent = requests.findLast((r) =>
    r.messages.some((m) => m.role === ROLE.user && m.content === prompt)
  )
  return workflowReplies(parent?.messages ?? []).map((m) => ({
    outcome: m.outcome,
    body: messageText(m)
  }))
}

const workerCount = (requests: ReadonlyArray<ModelProviderRequest>) =>
  new Set(
    requests.flatMap((r) =>
      r.messages.flatMap((m) =>
        m.role === ROLE.interaction && m.kind === "assignment" && m.to ? [m.to.id] : []
      )
    )
  ).size

const workerTurns = (db: DatabaseSync, callId: string) => {
  const runId = decodeText(workflow(db, callId)?.["origin_run_id"])
  const row = db
    .prepare(
      "SELECT COUNT(*) AS n FROM chat_runs WHERE session_id = (SELECT session_id FROM chat_runs WHERE run_id = ?)"
    )
    .get(runId)
  return Schema.decodeUnknownSync(Schema.Int)(row?.["n"])
}

it(
  "charges direct spawns against the root limit and prevents children raising it",
  { timeout: 30_000 },
  async () => {
    await withRuntime(async ({ open, requests }) => {
      await startTurn(await open(false), "Limit launches")
      const result = (id: string) =>
        requests
          .flatMap((r) => r.messages)
          .find((m) => m.role === ROLE.tool && m.tool_call_id === id)?.content
      await expect.poll(() => result("allowance"), { timeout: 12_000 }).toContain("allowance=0/0")
      await expect.poll(() => result("excess"), { timeout: 12_000 }).toContain("launch budget")
      expect(workerCount(requests)).toBe(1)
    })
  }
)

it.each([
  ["parent", "Combine children", "nested"],
  ["parent", "Broken leaf with pause", "retry"],
  ["child", "Combine children", "nested"],
  ["direct child", "Spawn wait test", "child-script"]
])(
  "stopping the %s cancels the parked workflow – %s",
  { timeout: 30_000 },
  async (target, task, call) => {
    await withRuntime(async ({ open, stop, db, requests }) => {
      const server = await open(false)
      const root = await startTurn(server, task)
      using sql = db()
      await expect
        .poll(() => workflow(sql, call), { timeout: 12_000 })
        .toMatchObject({ waits: 1, origin_status: "completed" })
      const before = workerTurns(sql, call)
      const runId =
        target === "parent" ? root.runId : decodeText(workflow(sql, call)?.["origin_run_id"])
      await cancelRun(server, runId)
      const direct = target === "direct child"
      for (const id of direct ? [call] : ["combine", call])
        await expect
          .poll(() => workflow(sql, id), { timeout: 12_000 })
          .toMatchObject({ status: "cancelled", waits: 0, delivery: "delivered" })
      if (direct) {
        const reports = () =>
          requests
            .flatMap((r) => r.messages)
            .filter((m) => m.role === ROLE.interaction)
            .map(messageText)
        await expect
          .poll(reports, { timeout: 12_000 })
          .toContainEqual(expect.stringContaining("Child acknowledged cancellation"))
      }
      await stop()
      expect(workerTurns(sql, call)).toBe(direct ? before + 1 : before)
    })
  }
)

it(
  "keeps a late result from waking a child after its caller stopped",
  { timeout: 30_000 },
  async () => {
    await withRuntime(async ({ open, stop, db }) => {
      const server = await open(false)
      using sql = db()
      sql.exec(`CREATE TRIGGER hold_notice AFTER INSERT ON automation_deliveries
        WHEN NEW.body LIKE 'no evidence%' BEGIN
          UPDATE automation_deliveries SET next_attempt_at = '2099-01-01T00:00:00.000Z'
          WHERE delivery_id = NEW.delivery_id;
        END`)
      const { runId } = await startTurn(server, "Broken leaf with recovery")
      await expect
        .poll(() => workflow(sql, "nested"), { timeout: 12_000 })
        .toMatchObject({ status: "failed", origin_status: "completed", delivery: "pending" })
      const before = workerTurns(sql, "nested")
      await cancelRun(server, runId)
      await expect.poll(() => workflow(sql, "combine")).toMatchObject({ status: "cancelled" })
      await stop()
      sql.exec(
        "DROP TRIGGER hold_notice; UPDATE automation_deliveries SET next_attempt_at = NULL WHERE body LIKE 'no evidence%'"
      )
      await open(false)
      await expect
        .poll(() => workflow(sql, "nested"), { timeout: 12_000 })
        .toMatchObject({ delivery: "delivered" })
      expect(workerTurns(sql, "nested")).toBe(before)
    })
  }
)

it.each([
  ["Broken leaf", "child failed"],
  ["Broken leaf with sign-in required", "child failed"],
  ["Broken leaf with recovery", "Fallback answer"],
  ["Summarize after recovery", "Summary of fallback"],
  ["Broken leaf with early error and recovery", "Fallback answer"]
])(
  "waits for the child's response to a failed script – %s",
  { timeout: 30_000 },
  async (task, answer) => {
    await withRuntime(async ({ open, requests }) => {
      await startTurn(await open(false), task)
      await expect
        .poll(() => reportsFor(requests, task), { timeout: 12_000 })
        .toEqual([{ outcome: "completed", body: answer }])
    })
  }
)

const replayCases = [
  {
    prompt: "Failed sample",
    body: "failed/sample2",
    count: 0,
    code: `const sample = () => llm("Send a sample").catch(() => "failed")
           const first = await sample()
           await sleepUntil(await now() + 60_000)
           return first + "/" + await sample()`
  },
  {
    prompt: "Caught failure",
    body: "agent_failed/2|agent_failed/2|agent_failed/1",
    count: 2,
    limit: 3,
    code: `const check = () => agent("Fail the check", { key: "same" })
             .catch(e => e.code + "/" + budget.remaining())
           const together = await Promise.all([check(), check()])
           await sleepUntil(await now() + 60_000)
           return [...together, await check()].join("|")`
  },
  {
    prompt: "Limited replay",
    body: "A/B/B/LEAF_42:0",
    count: 3,
    limit: 3,
    code: `const answers = await Promise.all(["A", "B", "B"].map(
             label => agent("Compute the leaf " + label, { key: "item" })
           ))
           while (budget.remaining() > 0) answers.push(await agent("Compute the leaf"))
           await sleepUntil(await now() + 60_000)
           return answers.join("/") + ":" + budget.remaining()`
  },
  {
    prompt: "Spent while asleep",
    body: "2/denied/0",
    count: 2,
    limit: 2,
    code: `const before = budget.remaining()
           await sleepUntil(await now() + 60_000)
           try { await agent("Compute the leaf") }
           catch { return [before, "denied", budget.remaining()].join("/") }`
  }
]
it.each(replayCases)(
  "replays calls and their budget after a restart – $prompt",
  { timeout: 45_000 },
  async ({ prompt, body, count }) => {
    await withRuntime(async ({ open, restart, requests }) => {
      await startTurn(await open(), prompt)
      await restart("loop")
      await expect
        .poll(() => reportsFor(requests, prompt), { timeout: 15_000 })
        .toEqual([{ outcome: "completed", body }])
      expect(workerCount(requests)).toBe(count)
    })
  }
)

it.each(["saved", "missing"])(
  "preserves a caught file error across a wait with a %s receipt",
  { timeout: 30_000 },
  async (receipt) => {
    await withRuntime(async ({ open, db, file, restart, requests }) => {
      const prompt = "Read after timer"
      const { runId } = await startTurn(await open(), prompt)
      await restart("check", async () => {
        if (receipt === "missing") {
          using sql = db()
          sql
            .prepare("DELETE FROM tool_calls WHERE run_id = ? AND tool_name = 'file_read'")
            .run(runId)
        }
        await writeFile(file, "arrived")
      })
      const expected =
        receipt === "saved"
          ? { outcome: "completed", body: "missing/present" }
          : { outcome: "needs_attention" }
      await expect
        .poll(() => reportsFor(requests, prompt), { timeout: 12_000 })
        .toMatchObject([expected])
    })
  }
)

it.each(["Combine children", "Combine after timer"])(
  "aggregates the final nested answer once after a restart – %s",
  { timeout: 45_000 },
  async (task) => {
    await withRuntime(async ({ open, stop, restart, requests }) => {
      await startTurn(await open(), task)
      await restart("nested", () => {
        expect(reportsFor(requests, task)).toEqual([])
      })
      await expect
        .poll(() => reportsFor(requests, task).length, { timeout: 15_000 })
        .toBeGreaterThan(0)
      await stop()
      expect(reportsFor(requests, task)).toEqual([{ outcome: "completed", body: "42" }])
    })
  }
)

it(
  "detaches an inline timer and delivers the result through the running scheduler",
  { timeout: 30_000 },
  async () => {
    await withRuntime(async ({ open, db }) => {
      const server = await open(false)
      using sql = db()
      await startTurn(server, "Live wait test")
      await expect
        .poll(() => workflow(sql, "live"), { timeout: 10_000 })
        .toMatchObject({ status: "running", attempt: 1, waits: 1 })
      await expect
        .poll(() => workflow(sql, "live"), { timeout: 12_000 })
        .toMatchObject({ status: "succeeded", attempt: 2, waits: 0, delivery: "delivered" })
      expect(workflow(sql, "live")?.["body"]).toContain('"kind": "woke"')
    })
  }
)

it.each(["none", "unknown", "applied"])(
  "checks prior changes before a write on wake (%s)",
  { timeout: 45_000 },
  async (effect) => {
    await withRuntime(async ({ open, db, restart, requests }) => {
      const prompt = "Permission wait test"
      const { runId } = await startTurn(await open(), prompt)
      using sql = db()
      await restart("permission-script", () => {
        if (effect === "none") return
        sql
          .prepare(
            `INSERT INTO tool_calls (run_id, session_id, tool_call_id, tool_name, arguments_json,
           changes_state, status, result_json, started_at, ended_at, effect, parent_tool_call_id, nesting)
         SELECT run_id, session_id, 'prior', 'send', '{}', 1, 'completed',
           json_set('{"is_error":true}', '$.host.mutation_receipt.outcome', ?),
           started_at, ended_at, 'external', tool_call_id, 'code'
         FROM tool_calls WHERE run_id = ? AND tool_name = 'code_mode'`
          )
          .run(effect, runId)
      })
      const allowed = effect === "none"
      await expect
        .poll(() => reportsFor(requests, prompt), { timeout: 12_000 })
        .toMatchObject([
          allowed ? { outcome: "completed", body: "write allowed" } : { outcome: "needs_attention" }
        ])
      expect(
        sql.prepare("SELECT name FROM sessions WHERE name = 'Revoked workflow write'").all()
      ).toHaveLength(allowed ? 1 : 0)
    })
  }
)

it(
  "resumes a parked script after restart, replays a tool once, and rolls its KV into the next segment",
  { timeout: 45_000 },
  async () => {
    await withRuntime(async ({ open, db, setClock }) => {
      const server = await open()
      using sql = db()
      const { sessionId, runId } = await startTurn(server, "Restart wait test")
      await expect
        .poll(() => workflow(sql, "script"), { timeout: 12_000 })
        .toMatchObject({ status: "running", attempt: 1, waits: 1 })
      await expect
        .poll(
          async () =>
            runDecoders.detail(await (await server.fetch(runRoutes.detail(runId))).json()).status
        )
        .toBe("completed")
      await setClock(wakeTime)
      await open()
      await expect
        .poll(() => workflow(sql, "script"), { timeout: 12_000 })
        .toMatchObject({ status: "succeeded", attempt: 3, waits: 0, delivery: "delivered" })
      const reads = sql
        .prepare(
          "SELECT tool_call_id FROM tool_calls WHERE run_id = ? AND tool_name = 'current_time'"
        )
        .all(runId)
      expect(reads).toHaveLength(2)
      const value = sql
        .prepare(
          "SELECT value_json FROM script_session_kv WHERE session_id = ? AND key = 'checkpoint'"
        )
        .get(sessionId)?.["value_json"]
      expect(JSON.parse(decodeText(value))).toMatchObject({ start: Date.parse(startTime) })
      expect(workflow(sql, "script")?.["body"]).toContain(String(Date.parse(wakeTime)))
      expect(sql.prepare("SELECT COUNT(*) AS n FROM script_segments").get()?.["n"]).toBe(0)
    })
  }
)

it(
  "resumes a parked script after restart with the variables it started from",
  { timeout: 45_000 },
  async () => {
    await withRuntime(async ({ open, db, setClock }) => {
      await startTurn(await open(), "Variables wait test")
      using sql = db()
      await expect
        .poll(() => workflow(sql, "variables"), { timeout: 12_000 })
        .toMatchObject({ status: "running", attempt: 1, waits: 1 })
      await setClock(wakeTime)
      await open()
      await expect
        .poll(() => workflow(sql, "variables"), { timeout: 12_000 })
        .toMatchObject({ status: "succeeded", attempt: 2, waits: 0 })
      expect(workflow(sql, "variables")?.["body"]).toContain("total 41")
      expect(sql.prepare("SELECT COUNT(*) AS n FROM script_variables").get()?.["n"]).toBe(0)
    })
  }
)

it("cancels a parked workflow and never runs its continuation", { timeout: 30_000 }, async () => {
  await withRuntime(async ({ open, db, setClock }) => {
    const server = await open()
    using sql = db()
    await startTurn(server, "Cancel wait test")
    await expect
      .poll(() => workflow(sql, "script"), { timeout: 12_000 })
      .toMatchObject({ status: "cancelled", waits: 0 })
    await setClock(wakeTime)
    await open()
    expect(workflow(sql, "script")).toMatchObject({ status: "cancelled", attempt: 1, waits: 0 })
    expect(sql.prepare("SELECT COUNT(*) AS n FROM script_session_kv").get()?.["n"]).toBe(0)
  })
})

it(
  "cancels a sub-agent's parked workflow when its parent's authority was revoked during the wait",
  { timeout: 45_000 },
  async () => {
    await withRuntime(async ({ open, db, stop, setClock }) => {
      const server = await open()
      using sql = db()
      const { sessionId, runId } = await startTurn(server, "Spawn wait test")
      await expect
        .poll(() => workflow(sql, "child-script"), { timeout: 12_000 })
        .toMatchObject({ status: "running", attempt: 1, waits: 1 })
      expect(workflow(sql, "child-script")?.["origin_run_id"]).not.toBe(runId)
      await expect
        .poll(
          async () =>
            runDecoders.detail(await (await server.fetch(runRoutes.detail(runId))).json()).status
        )
        .toBe("completed")
      await stop()
      sql
        .prepare(
          "UPDATE sessions SET metadata = json_set(COALESCE(metadata, '{}'), '$.policy_generation', 1 + COALESCE(json_extract(metadata, '$.policy_generation'), 0)) WHERE session_id = ?"
        )
        .run(sessionId)
      await setClock(wakeTime)
      await open()
      await expect
        .poll(() => workflow(sql, "child-script"), { timeout: 12_000 })
        .toMatchObject({ status: "cancelled", attempt: 1, waits: 0 })
      expect(sql.prepare("SELECT COUNT(*) AS n FROM script_session_kv").get()?.["n"]).toBe(0)
    })
  }
)

it("uses the updated chat permissions for a write after waking", { timeout: 45_000 }, async () => {
  await withRuntime(async ({ open, db, setClock }) => {
    const server = await open()
    using sql = db()
    const { sessionId, runId } = await startTurn(server, "Permission wait test")
    await expect
      .poll(() => workflow(sql, "permission-script"), { timeout: 12_000 })
      .toMatchObject({ status: "running", waits: 1 })
    await expect
      .poll(
        async () =>
          runDecoders.detail(await (await server.fetch(runRoutes.detail(runId))).json()).status
      )
      .toBe("completed")
    const response = await server.fetch(`/permissions/sessions/${sessionId}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ approval_mode: "read_only" })
    })
    expect(response.ok).toBe(true)
    await setClock(wakeTime)
    await open()
    await expect
      .poll(() => workflow(sql, "permission-script"), { timeout: 12_000 })
      .toMatchObject({ status: "succeeded", attempt: 2, waits: 0 })
    expect(workflow(sql, "permission-script")?.["body"]).toContain("write blocked")
    expect(
      sql
        .prepare("SELECT COUNT(*) AS n FROM sessions WHERE name = 'Revoked workflow write'")
        .get()?.["n"]
    ).toBe(0)
  })
})

it(
  "dispatches a real event to a parked script and skips the Automation before any model call",
  { timeout: 40_000 },
  async () => {
    await withRuntime(async ({ open, db, requests, stop }) => {
      const server = await open()
      using sql = db()
      const automation = await server.fetch("/automations", {
        method: "POST",
        headers,
        body: JSON.stringify(
          newAutomation({
            name: "Screen task events",
            prompt: "MARKER_AUTOMATION_MUST_NOT_RUN",
            history: "fresh",
            triggers: [sentenceTrigger("task.changed", "MARKER_PREFILTER_MUST_NOT_RUN")],
            idempotency_key: globalThis.crypto.randomUUID()
          })
        )
      })
      expect(automation.ok).toBe(true)
      const { task_id: automationId } = Schema.decodeUnknownSync(
        Schema.Struct({ task_id: Schema.String })
      )(await automation.json())
      await stop()
      sql
        .prepare(
          "INSERT INTO automation_event_handlers (task_id, code, revision, updated_at) VALUES (?, ?, 1, ?)"
        )
        .run(automationId, "return { wake: false }", startTime)
      const running = await open(true, new Set([automationId]))
      await startTurn(running, "Event wait test")
      await expect
        .poll(() => workflow(sql, "event-wait"), { timeout: 12_000 })
        .toMatchObject({ status: "running", waits: 1 })
      const spaceId = decodeText(
        sql.prepare("SELECT space_id FROM spaces WHERE kind = 'main'").get()?.["space_id"]
      )
      const created = await running.fetch(`/spaces/${spaceId}/work`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          text: "Observed task event",
          body: { kind: "plain" },
          owner: "user",
          runs_in: "background",
          token_budget: { kind: "uncapped" }
        })
      })
      expect(created.ok).toBe(true)
      await expect
        .poll(() => workflow(sql, "event-wait"), { timeout: 12_000 })
        .toMatchObject({ status: "succeeded", attempt: 2 })
      expect(workflow(sql, "event-wait")?.["body"]).toContain("Observed task event")
      const skips = () =>
        sql
          .prepare(
            "SELECT status, chat_run_id, json_extract(skip_json, '$.backend') AS backend FROM automation_runs WHERE task_id = ? ORDER BY id DESC LIMIT 1"
          )
          .get(automationId)
      await expect
        .poll(skips, { timeout: 12_000 })
        .toMatchObject({ status: "completed", chat_run_id: null, backend: "script" })
      expect(
        requests.filter((request) => JSON.stringify(request.messages).includes("MARKER_"))
      ).toEqual([])
    })
  }
)
