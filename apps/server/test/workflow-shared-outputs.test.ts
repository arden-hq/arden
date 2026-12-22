import { chatDecoders, RUN_STATUS } from "@arden-hq/protocol/chat"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Semaphore } from "effect"
import path from "node:path"
import { expect, it } from "vitest"
import { makeManagedOutputWriter } from "../src/artifacts/managed-output/managed-output.js"
import { makeDurableTools, makeHeldBackground, type ToolHost } from "../src/chat/durable-tools.js"
import type { ChatRunnerSpawnAgentRequest } from "../src/chat/runner-contract.js"
import type { StructuredCompletion } from "../src/models/structured-completion.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { ManagedOutputLifecycleStore } from "../src/persistence/managed-output/lifecycle-store.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { ScriptStore } from "../src/persistence/scripts/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { ToolExecutionStore } from "../src/persistence/tools/store.js"
import { CODE_MODE_TOOL, SPAWN_AGENT_TOOL } from "../src/persistence/tools/tool-roles.js"
import { makeScriptRlmHost, stageSharedOutputs } from "../src/tools/code-mode-rlm.js"
import { runTestDatabase, withTempDatabaseFile } from "./fixtures/temp-database.js"
import { partialService, unusedScriptContext } from "./kit.js"

const task = "Read the shared evidence"
const structured = partialService<StructuredCompletion["Service"]>("StructuredCompletion", {})

const scenario = (filename: string, launch: ToolHost["launch"]) =>
  Effect.gen(function* () {
    const sessions = yield* SessionStore
    const chat = yield* ChatWriteStore
    const runs = yield* RunQueries
    const execution = yield* ToolExecutionStore
    const lifecycle = yield* ManagedOutputLifecycleStore
    const parent = yield* sessions.create({ name: task })
    const run = yield* chat.start({
      sessionId: parent.sessionId,
      clientId: "parent",
      requestHash: "parent",
      assistantMessageId: "parent-answer",
      message: {
        message_id: "parent",
        client_id: "parent",
        role: ROLE.user,
        content: task,
        created_at: "2026-12-18T10:00:00.000Z"
      }
    })
    const controller = new AbortController()
    const tools = yield* makeDurableTools(
      {
        lifecycle: Semaphore.makeUnsafe(1),
        launch,
        cancelAgent: () => Effect.die("cancelAgent was called"),
        sendMessage: () => Effect.die("sendMessage was called"),
        detachedRun: () => Effect.die("detachedRun was called"),
        draining: () => false,
        heldBackground: makeHeldBackground()
      },
      {
        sessionId: parent.sessionId,
        runId: run.runId,
        signal: controller.signal,
        eventSequence: { value: undefined }
      }
    )
    const outputs = makeManagedOutputWriter(
      path.join(path.dirname(filename), "managed-outputs"),
      lifecycle
    )
    const hostFor = (sessionId: string) =>
      makeScriptRlmHost({ run: { sessionId }, outputs, structured, context: unusedScriptContext })
    const parentHost = hostFor(parent.sessionId)
    const saved = yield* Effect.promise(() =>
      Promise.all(
        ["first", "second", "not shared"].map((text) =>
          parentHost.deliver({ text, format: "text", parentToolCallId: CODE_MODE_TOOL })
        )
      )
    )
    const [first, second, privateOutput] = saved
    if (first === undefined || second === undefined || privateOutput === undefined)
      throw new Error("Missing output fixtures")
    const stage = (refs: ReadonlyArray<string>) =>
      stageSharedOutputs({
        outputs,
        parentSessionId: parent.sessionId,
        refs,
        signal: controller.signal
      })
    const request = {
      task,
      mode: "research",
      toolCallId: "spawn",
      arguments: { task, mode: "research" },
      stageContext: stage([first.source, second.source])
    } satisfies ChatRunnerSpawnAgentRequest
    const begin = execution.begin({
      runId: run.runId,
      sessionId: parent.sessionId,
      toolCallId: request.toolCallId,
      toolName: SPAWN_AGENT_TOOL,
      arguments: request.arguments,
      effect: "arden_db",
      changesState: true
    })
    const readBlob = async (host: ReturnType<typeof hostFor>, ref: string): Promise<string> => {
      if (host.blobMeta === undefined || host.blobRead === undefined)
        throw new Error("blob streaming host missing")
      const meta = await host.blobMeta(ref)
      return (await host.blobRead({ source: meta.source, offset: 0, limit: 100_000 })).text
    }
    return {
      begin,
      rootRunId: run.runId,
      controller,
      first,
      hostFor,
      outputs,
      parentHost,
      privateOutput,
      readBlob,
      request,
      runs,
      second,
      stage,
      tools
    }
  })

it("gives the child all and only its shared outputs at its first execution", async () => {
  await withTempDatabaseFile(async (filename) => {
    await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const reads: Array<string> = []
        let atLaunch: ToolHost["launch"] = () => Effect.die("Missing launch assertion")
        const check = yield* scenario(filename, (child, controller, declined) =>
          atLaunch(child, controller, declined)
        )
        atLaunch = (child, controller) =>
          Effect.promise(async () => {
            const host = check.hostFor(child.sessionId)
            reads.push(
              await check.readBlob(host, check.first.ref),
              await check.readBlob(host, check.second.ref)
            )
            await expect(check.readBlob(host, check.privateOutput.source)).rejects.toThrow(
              "cannot be read"
            )
            await expect(check.readBlob(host, check.privateOutput.ref)).rejects.toThrow(
              "not a saved output"
            )
            controller.abort()
          })
        yield* check.begin
        const result = yield* Effect.promise(() => check.tools.spawnAgent(check.request))
        const child = chatDecoders.childAgentMetadata(result.data?.["child_agent"])
        expect(reads).toEqual(["first", "second"])
        expect(
          yield* Effect.promise(() => check.outputs.ownerDigests(child.session_id))
        ).toHaveLength(2)
      })
    )
  })
})

it("publishes no child refs when a later source is missing", async () => {
  await withTempDatabaseFile((filename) =>
    runTestDatabase(
      filename,
      Effect.gen(function* () {
        const check = yield* scenario(filename, () => Effect.die("The child must not start"))
        const missing = check.second.source.replace(
          /\/[a-f0-9]{64}\/text$/u,
          `/${"0".repeat(64)}/text`
        )
        yield* Effect.promise(() =>
          expect(check.stage([check.first.source, missing])("unpublished-child")).rejects.toThrow()
        )
        expect(
          yield* Effect.promise(() => check.outputs.ownerDigests("unpublished-child"))
        ).toEqual([])
        expect(yield* Effect.promise(() => check.readBlob(check.parentHost, check.first.ref))).toBe(
          "first"
        )
      })
    )
  )
})

it("removes staged refs when the child database transaction is rejected", async () => {
  await withTempDatabaseFile((filename) =>
    runTestDatabase(
      filename,
      Effect.gen(function* () {
        const check = yield* scenario(filename, () => Effect.die("The child must not start"))
        let staged: string | undefined
        yield* Effect.promise(() =>
          expect(
            check.tools.spawnAgent({
              ...check.request,
              stageContext: async (sessionId) => {
                staged = sessionId
                const stagedGrant = await check.request.stageContext(sessionId)
                expect(await check.outputs.ownerDigests(sessionId)).toHaveLength(2)
                return stagedGrant
              }
            })
          ).rejects.toThrow()
        )
        if (staged === undefined) throw new Error("Expected the shared outputs to be staged")
        const sessionId = staged
        expect(yield* Effect.promise(() => check.outputs.ownerDigests(sessionId))).toEqual([])
      })
    )
  )
})

it("charges one launch when the same child is requested twice", async () => {
  await withTempDatabaseFile((file) =>
    runTestDatabase(
      file,
      Effect.gen(function* () {
        const check = yield* scenario(file, () => Effect.void)
        const scripts = yield* ScriptStore
        yield* scripts.agentAllowance(check.rootRunId, 1)
        yield* check.begin
        const spawn = Effect.promise(() => check.tools.spawnAgent(check.request)).pipe(
          Effect.map(
            (result) => chatDecoders.childAgentMetadata(result.data?.["child_agent"]).run_id
          )
        )
        const first = yield* spawn
        expect(yield* spawn).toBe(first)
        expect(yield* scripts.agentAllowance(check.rootRunId)).toBe(0)
      })
    )
  )
})

it.each(["declined", "defect"] as const)("revokes the batch when launch is %s", async (failure) => {
  await withTempDatabaseFile((filename) =>
    runTestDatabase(
      filename,
      Effect.gen(function* () {
        let launches = 0
        const check = yield* scenario(filename, (child, _controller, onDeclined) =>
          Effect.promise(async () => {
            launches += 1
            expect(await check.outputs.ownerDigests(child.sessionId)).toHaveLength(2)
            if (failure === "declined") onDeclined?.()
            else throw new Error("Launcher failed")
          })
        )
        const scripts = yield* ScriptStore
        yield* scripts.agentAllowance(check.rootRunId, 1)
        yield* check.begin
        const result = yield* Effect.promise(() => check.tools.spawnAgent(check.request))
        const child = chatDecoders.childAgentMetadata(result.data?.["child_agent"])
        expect(launches).toBe(1)
        expect(yield* scripts.agentAllowance(check.rootRunId)).toBe(0)
        expect(yield* Effect.promise(() => check.outputs.ownerDigests(child.session_id))).toEqual(
          []
        )
        expect((yield* check.runs.get(child.run_id))?.status).toBe(RUN_STATUS.error)
        expect(yield* Effect.promise(() => check.readBlob(check.parentHost, check.first.ref))).toBe(
          "first"
        )
      })
    )
  )
})

it("revokes the batch without starting the child when cancellation follows staging", async () => {
  await withTempDatabaseFile((filename) =>
    runTestDatabase(
      filename,
      Effect.gen(function* () {
        let launches = 0
        const check = yield* scenario(filename, () =>
          Effect.sync(() => {
            launches += 1
          })
        )
        yield* check.begin
        const result = yield* Effect.promise(() =>
          check.tools.spawnAgent({
            ...check.request,
            stageContext: async (sessionId) => {
              const grant = await check.request.stageContext(sessionId)
              check.controller.abort()
              return grant
            }
          })
        )
        const child = chatDecoders.childAgentMetadata(result.data?.["child_agent"])
        expect(launches).toBe(0)
        expect(yield* Effect.promise(() => check.outputs.ownerDigests(child.session_id))).toEqual(
          []
        )
        expect((yield* check.runs.get(child.run_id))?.status).toBe(RUN_STATUS.error)
      })
    )
  )
})
