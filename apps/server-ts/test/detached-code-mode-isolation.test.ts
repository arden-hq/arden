import { PauseRequested, createToolset } from "@arden-hq/loop"
import type { ChatApprovalMode } from "@arden-hq/protocol/chat"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Schema, Semaphore, Stream } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { makeDurableTools, type ToolHost } from "../src/chat/durable-tools.js"
import { makeHeldBackground } from "../src/chat/held-background.js"
import { makeDetachedRun } from "../src/chat/message-detached-run.js"
import type { RunServices } from "../src/chat/run-driver-support.js"
import { RecordedToolPause } from "../src/execution/recorded-tool-pause.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { ScriptStore } from "../src/persistence/scripts/store.js"
import { SessionQueries } from "../src/persistence/sessions/queries.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { TOOL_OUTCOME_UNCERTAIN, ToolExecutionStore } from "../src/persistence/tools/store.js"
import { CODE_MODE_TOOL, NESTING } from "../src/persistence/tools/tool-roles.js"
import { makeCodeModeHost } from "../src/tools/code-mode-host.js"
import { defineServerTool } from "../src/tools/define.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { serverRunContext } from "./kit.js"

const AT = "2026-10-30T16:21:05.000Z"

const makeToolHost = (): ToolHost => ({
  lifecycle: Semaphore.makeUnsafe(1),
  launch: () => Effect.void,
  cancelAgent: () => Effect.void,
  sendMessage: () => Effect.die("sendMessage is outside this test"),
  detachedRun: () => Effect.die("detachedRun is outside this test"),
  draining: () => false,
  heldBackground: makeHeldBackground()
})

const startRunWithScripts = (scriptIds: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const sessions = yield* SessionStore
    const sessionQueries = yield* SessionQueries
    const chat = yield* ChatWriteStore
    const toolStore = yield* ToolExecutionStore
    const scripts = yield* ScriptStore
    const session = yield* sessions.create({ name: "Detached isolation" })
    const header = yield* sessionQueries.loadHistoryHeader(session.sessionId)
    if (header === null) throw new Error("expected session header")
    const started = yield* chat.start({
      sessionId: session.sessionId,
      clientId: "start-1",
      requestHash: "hash-1",
      assistantMessageId: "assistant-1",
      message: {
        message_id: "start-1",
        client_id: "start-1",
        role: ROLE.user,
        content: "Run scripts",
        created_at: AT
      }
    })
    for (const [index, scriptId] of scriptIds.entries()) {
      const identity = {
        runId: started.runId,
        sessionId: session.sessionId,
        toolCallId: scriptId,
        toolName: CODE_MODE_TOOL,
        arguments: { code: "return 1" },
        changesState: false
      }
      yield* toolStore.begin(identity)
      yield* scripts.create({
        ref: `wf-${index + 1}`,
        originSessionRef: header.publicRef,
        originRunId: started.runId,
        originToolCallId: scriptId,
        profileHash: "profile-1"
      })
      yield* toolStore.complete(identity, {
        content: "Moved to background",
        preview: "Moved to background",
        is_error: false
      })
    }
    const tools = yield* makeDurableTools(makeToolHost(), {
      sessionId: session.sessionId,
      runId: started.runId,
      signal: new AbortController().signal,
      eventSequence: { value: undefined }
    })
    return { session, runId: started.runId, tools }
  })

describe("detached code_mode mutation isolation", () => {
  it("does not halt parent foreground mutations when a detached script pauses for approval or hits an uncertain outcome", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const { runId, session, tools } = yield* startRunWithScripts([
          "script-pause",
          "script-uncertain"
        ])
        const mutatingTool = defineServerTool({
          name: "state_write",
          description: "Write state",
          parameters: Schema.toStandardSchemaV1(
            Schema.Struct({
              action: Schema.Literals(["pause", "uncertain", "ok"])
            })
          ),
          metadata: {
            effect: "external",
            code_mode: true,
            display_name: "State write",
            kind: "tool",
            action: "write",
            source: "_test",
            changes_state: true,
            target: "reported",
            concurrency_group: null,
            destructive: false
          },
          execute: async (input) => {
            if (input.action === "pause") {
              throw new PauseRequested("approval", "Approve detached write?")
            }
            if (input.action === "uncertain") {
              throw new PauseRequested(TOOL_OUTCOME_UNCERTAIN, "Detached write uncertain")
            }
            return "written"
          }
        })
        const run = serverRunContext({
          sessionId: session.sessionId,
          runId,
          executeTool: tools.execute,
          executeDetachedTool: tools.executeDetached
        })
        const toolset = createToolset([mutatingTool], { toJsonSchema: () => ({}) })(run)
        const host = makeCodeModeHost({
          run,
          tools: [mutatingTool],
          scope: new Set(["state_write"]),
          toolset: () => toolset
        })

        yield* Effect.promise(() =>
          expect(
            host.call({
              toolCallId: "script-pause:code:1",
              parent: { toolCallId: "script-pause", nesting: { kind: NESTING.code } },
              name: "state_write",
              args: { action: "pause" },
              signal: new AbortController().signal,
              detached: true,
              messages: []
            })
          ).rejects.toBeInstanceOf(RecordedToolPause)
        )

        const afterPause = yield* Effect.promise(() =>
          tools.execute(
            {
              toolCallId: "fg-after-pause",
              name: "state_write",
              args: { action: "ok" },
              changesState: true
            },
            () => ({ content: "fg-ok-1", preview: "fg-ok-1", is_error: false })
          )
        )
        expect(afterPause.content).toBe("fg-ok-1")

        yield* Effect.promise(() =>
          expect(
            host.call({
              toolCallId: "script-uncertain:code:1",
              parent: { toolCallId: "script-uncertain", nesting: { kind: NESTING.code } },
              name: "state_write",
              args: { action: "uncertain" },
              signal: new AbortController().signal,
              detached: true,
              messages: []
            })
          ).rejects.toBeInstanceOf(PauseRequested)
        )

        const afterUncertain = yield* Effect.promise(() =>
          tools.execute(
            {
              toolCallId: "fg-after-uncertain",
              name: "state_write",
              args: { action: "ok" },
              changesState: true
            },
            () => ({ content: "fg-ok-2", preview: "fg-ok-2", is_error: false })
          )
        )
        expect(afterUncertain.content).toBe("fg-ok-2")

        const runs = yield* RunQueries
        expect((yield* runs.get(runId))?.status).toBe("running")
      })
    )
  })

  it("isolates mutation permits and halts between parent foreground and concurrent detached scripts", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const { tools } = yield* startRunWithScripts(["script-a", "script-b"])
        const startedA = Promise.withResolvers<void>()
        const releaseA = Promise.withResolvers<void>()

        const detachedA = tools.executeDetached(
          {
            toolCallId: "script-a:code:1",
            name: "write_a",
            args: {},
            changesState: true,
            plan: { kind: "call", toolCallId: "script-a", nesting: { kind: NESTING.code } }
          },
          async () => {
            startedA.resolve()
            await releaseA.promise
            throw new PauseRequested("approval", "Approve script-a?")
          }
        )
        yield* Effect.promise(() => startedA.promise)

        const fgResult = yield* Effect.promise(() =>
          tools.execute(
            {
              toolCallId: "fg-while-a-running",
              name: "fg_write",
              args: {},
              changesState: true
            },
            () => ({ content: "fg-ran", preview: "fg-ran", is_error: false })
          )
        )
        expect(fgResult.content).toBe("fg-ran")

        const detachedBResult = yield* Effect.promise(() =>
          tools.executeDetached(
            {
              toolCallId: "script-b:code:1",
              name: "write_b",
              args: {},
              changesState: true,
              plan: { kind: "call", toolCallId: "script-b", nesting: { kind: NESTING.code } }
            },
            () => ({ content: "b-ran", preview: "b-ran", is_error: false })
          )
        )
        expect(detachedBResult.content).toBe("b-ran")

        releaseA.resolve()
        yield* Effect.promise(() => expect(detachedA).rejects.toBeInstanceOf(RecordedToolPause))

        yield* Effect.promise(() =>
          expect(
            tools.executeDetached(
              {
                toolCallId: "script-a:code:2",
                name: "write_a_next",
                args: {},
                changesState: true,
                plan: { kind: "call", toolCallId: "script-a", nesting: { kind: NESTING.code } }
              },
              () => ({ content: "should-not-run", preview: "no", is_error: false })
            )
          ).rejects.toBeInstanceOf(RecordedToolPause)
        )

        const detachedBSecond = yield* Effect.promise(() =>
          tools.executeDetached(
            {
              toolCallId: "script-b:code:2",
              name: "write_b_next",
              args: {},
              changesState: true,
              plan: { kind: "call", toolCallId: "script-b", nesting: { kind: NESTING.code } }
            },
            () => ({ content: "b-ran-again", preview: "b-ran-again", is_error: false })
          )
        )
        expect(detachedBSecond.content).toBe("b-ran-again")
      })
    )
  })
})

describe("resumed detached run approval mode", () => {
  it.each(["read_only", "safe", "ask", "allow"] as const satisfies ReadonlyArray<ChatApprovalMode>)(
    "derives approvalMode=%s from the run policy",
    async (mode) => {
      await withTempDatabase(
        Effect.gen(function* () {
          const sessions = yield* SessionStore
          const chat = yield* ChatWriteStore
          const runs = yield* RunQueries
          const runServices = yield* Effect.context<RunServices>()
          const session = yield* sessions.create({ name: "Detached mode" })
          const started = yield* chat.start({
            sessionId: session.sessionId,
            clientId: "start-mode",
            requestHash: "hash-mode",
            assistantMessageId: "assistant-mode",
            approvalMode: mode,
            message: {
              message_id: "start-mode",
              client_id: "start-mode",
              role: ROLE.user,
              content: "Check mode",
              created_at: AT
            }
          })
          const runner = {
            current: () =>
              async function* () {
                yield* []
              },
            availability: Stream.succeed(true)
          }
          const detachedRun = makeDetachedRun({
            runServices,
            runs,
            chatRunner: runner,
            toolHost: makeToolHost
          })
          const resumed = yield* detachedRun({
            sessionId: session.sessionId,
            runId: started.runId
          })
          expect(resumed.approvalMode).toBe(mode)
        })
      )
    }
  )

  it("derives allow from legacy run_policy rows that only record auto_approve=true", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const runs = yield* RunQueries
        const sql = yield* SqlClient.SqlClient
        const runServices = yield* Effect.context<RunServices>()
        const session = yield* sessions.create({ name: "Legacy auto approve" })
        yield* sql`INSERT INTO execution_budgets (budget_id) VALUES ('budget-legacy')`
        yield* sql`
          INSERT INTO chat_runs (
            run_id, session_id, status, started_at, updated_at, metadata_json, assistant_message_id
          ) VALUES (
            'run-legacy-allow',
            ${session.sessionId},
            'running',
            ${AT},
            ${AT},
            json_object(
              'turn_id', 'turn-legacy',
              'run_context', json_object(
                'origin', json_object('kind', 'chat', 'session_id', ${session.sessionId}, 'turn_id', 'turn-legacy'),
                'task', NULL
              ),
              'run_policy', json_object(
                'budget_id', 'budget-legacy',
                'execution', json_object('mode', 'inline', 'observe', json('false')),
                'capabilities', json_array('all'),
                'auto_approve', json('true'),
                'google_accounts', NULL,
                'space', NULL
              )
            ),
            'assistant-legacy'
          )
        `
        const runner = {
          current: () =>
            async function* () {
              yield* []
            },
          availability: Stream.succeed(true)
        }
        const detachedRun = makeDetachedRun({
          runServices,
          runs,
          chatRunner: runner,
          toolHost: makeToolHost
        })
        const resumed = yield* detachedRun({
          sessionId: session.sessionId,
          runId: "run-legacy-allow"
        })
        expect(resumed.approvalMode).toBe("allow")
      })
    )
  })
})
