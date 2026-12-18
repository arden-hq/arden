import { messageInput, receiptRunId } from "./fixtures/chat-requests.js"
import { newChat } from "./fixtures/new-chat.js"
import { chatDecoders, chatRequests, chatRoutes } from "@arden-hq/protocol/chat"
import { runDecoders, runRoutes } from "@arden-hq/protocol/runs"
import { toolDecoders, toolRoutes } from "@arden-hq/protocol/tools"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"
import { makeOnboardingStart } from "../src/chat/onboarding-start.js"
import {
  makeInputMessage,
  onboardingKickoff,
  type ChatSendInput
} from "../src/chat/message-input.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { startServer } from "../src/index.js"
import {
  MODEL_PROVIDER_PROTOCOL,
  type ModelProvider,
  type ModelProviderRequest
} from "@arden-hq/loop"
import type { ModelHost } from "../src/models/host.js"

const AT = "2026-11-22T00:00:00.000Z"

const markOf = (sessionId: string) =>
  Effect.gen(function* () {
    return yield* (yield* SessionStore).onboardingKickedOff(sessionId)
  })

const mainSpace = Effect.gen(function* () {
  const main = (yield* (yield* SpaceStore).list()).find((space) => space.kind === "main")
  if (main === undefined) return yield* Effect.die("no Main Space")
  return main.space_id
})

const admitKickoff = (sessionId: string, opensOnboarding: boolean) =>
  Effect.gen(function* () {
    const chat = yield* ChatWriteStore
    const kickoff = onboardingKickoff(sessionId)
    return yield* chat
      .receive({
        sessionId,
        clientId: kickoff.clientId,
        requestHash: kickoff.clientId,
        assistantMessageId: `assistant-${sessionId}`,
        message: yield* makeInputMessage(kickoff),
        wake: true,
        ...(opensOnboarding ? { opensOnboarding: true as const } : {})
      })
      .pipe(
        Effect.map((result) => result._tag),
        Effect.catch((error) =>
          Effect.succeed(
            error._tag === "ChatWriteConflictError" ? error.message : `${error.reason}`
          )
        )
      )
  })

const ownerTurn = (sessionId: string, clientId: string) =>
  Effect.gen(function* () {
    const started = yield* (yield* ChatWriteStore).start({
      sessionId,
      clientId,
      requestHash: clientId,
      assistantMessageId: `assistant-${clientId}`,
      message: {
        message_id: clientId,
        client_id: clientId,
        role: ROLE.user,
        content: "Hi",
        created_at: AT
      }
    })
    if (started._tag !== "Started") return yield* Effect.die("the owner turn did not start")
    return started.runId
  })

it("the kickoff admission checks the chat and writes the mark in one step", async () => {
  const outcome = await withTempDatabase(
    Effect.gen(function* () {
      const sessions = yield* SessionStore
      const spaces = yield* SpaceStore
      const sql = yield* SqlClient.SqlClient
      const main = yield* mainSpace
      const fresh = yield* sessions.create({ name: "Fresh", spaceId: main })
      const busy = yield* sessions.create({ name: "Busy", spaceId: main })
      const archived = yield* sessions.create({ name: "Old", spaceId: main })
      const moved = yield* sessions.create({ name: "Moved", spaceId: main })
      const work = yield* spaces.create({ name: "Work", instructions: { kind: "unwritten" } })
      yield* ownerTurn(busy.sessionId, "turn-between")
      yield* sql`UPDATE sessions SET archived_at = ${AT} WHERE session_id = ${archived.sessionId}`
      yield* sessions.moveToSpace(moved.sessionId, work.space_id)
      const admitted = yield* admitKickoff(fresh.sessionId, true)
      const replayed = yield* admitKickoff(fresh.sessionId, true)
      return {
        admitted,
        replayed,
        freshMark: yield* markOf(fresh.sessionId),
        busy: yield* admitKickoff(busy.sessionId, true),
        busyMark: yield* markOf(busy.sessionId),
        archived: yield* admitKickoff(archived.sessionId, true),
        moved: yield* admitKickoff(moved.sessionId, true),
        missing: yield* admitKickoff("no-such-chat", true)
      }
    })
  )
  expect(outcome).toEqual({
    admitted: "Started",
    replayed: "Existing",
    freshMark: true,
    busy: expect.stringContaining("busy"),
    busyMark: false,
    archived: "not_found",
    moved: expect.stringContaining("Main"),
    missing: "not_found"
  })
})

it("the owner's start wakes a chat whose last run hit a lasting error, where a kickoff alone waits", async () => {
  const outcome = await withTempDatabase(
    Effect.gen(function* () {
      const sessions = yield* SessionStore
      const sql = yield* SqlClient.SqlClient
      const main = yield* mainSpace
      const failed = (name: string) =>
        Effect.gen(function* () {
          const chat = yield* sessions.create({ name, spaceId: main })
          const runId = yield* ownerTurn(chat.sessionId, `turn-${name}`)
          yield* sql`UPDATE chat_runs SET status = 'error', error_code = 'provider_auth',
              error_message = 'Sign in again', ended_at = ${AT}, updated_at = ${AT}, started_at = ${AT}
            WHERE run_id = ${runId}`
          return chat.sessionId
        })
      const started = yield* failed("Started")
      const waiting = yield* failed("Waiting")
      return {
        start: yield* admitKickoff(started, true),
        kickoffAlone: yield* admitKickoff(waiting, false)
      }
    })
  )
  expect(outcome).toEqual({ start: "Started", kickoffAlone: "Stored" })
})

it("two starts at once give one start, and a failed send can be retried", async () => {
  const outcome = await withTempDatabase(
    Effect.gen(function* () {
      const sessions = yield* SessionStore
      const sql = yield* SqlClient.SqlClient
      const main = yield* mainSpace
      const chat = yield* sessions.create({ name: "Fresh", spaceId: main })
      const sent: Array<boolean> = []
      const send = (input: ChatSendInput) =>
        Effect.gen(function* () {
          sent.push(input.opensOnboarding === true)
          if (sent.length === 1) return yield* Effect.fail(new Error("Not now"))
          yield* sql`INSERT INTO chat_idempotency_keys (session_id, client_id, request_hash,
              status, created_at, updated_at)
            VALUES (${input.sessionId}, ${input.clientId}, 'hash', 'accepted', ${AT}, ${AT})`.pipe(
            Effect.orDie
          )
        }).pipe(Effect.orDie)
      const start = yield* makeOnboardingStart({ store: sessions, send })
      const failed = yield* start(chat.sessionId).pipe(Effect.exit)
      const both = yield* Effect.all([start(chat.sessionId), start(chat.sessionId)], {
        concurrency: "unbounded"
      })
      return { failed: failed._tag, both: both.toSorted(), sent }
    })
  )
  expect(outcome).toEqual({ failed: "Failure", both: [false, true], sent: [true, true] })
})

const provider: ModelProvider = {
  protocolVersion: MODEL_PROVIDER_PROTOCOL,
  capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
  stream: (request) => [
    {
      _tag: "Completed",
      message: {
        role: ROLE.assistant,
        content: "Welcome.",
        tool_calls: null,
        reasoning_content: null
      },
      finish_reason: "stop",
      usage: { prompt_tokens: 2, completion_tokens: 1 },
      model: request.model
    }
  ]
}

const modelHost: ModelHost = {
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

it("the onboarding route starts once in Main, answers 404 for an unknown chat and 409 with the reason outside Main", async () => {
  const directory = await mkdtemp(join(tmpdir(), "arden-onboarding-route-"))
  const server = await startServer({
    port: 0,
    databasePath: join(directory, "arden.db"),
    provider,
    modelHost,
    sharedSkillRoots: [],
    memory: false
  })
  const headers = { "content-type": "application/json" }
  const post = async (path: string, body: unknown) =>
    (await server.fetch(path, { method: "POST", headers, body: JSON.stringify(body) })).json()
  const start = async (sessionId: string) => {
    const answer = await server.fetch(`/sessions/${sessionId}/onboarding`, { method: "POST" })
    return { status: answer.status, body: await answer.text() }
  }
  try {
    const spaces = (await (await server.fetch("/spaces")).json()) as {
      readonly spaces: ReadonlyArray<{ readonly space_id: string; readonly kind: string }>
    }
    const main = spaces.spaces.find((space) => space.kind === "main")?.space_id
    const work = (await post("/spaces", { name: "Work", instructions: { kind: "unwritten" } })) as {
      readonly space_id: string
    }
    const inMain = (await post("/sessions", newChat({ spaceId: main }))) as {
      readonly session_id: string
    }
    const outside = (await post("/sessions", newChat({ spaceId: work.space_id }))) as {
      readonly session_id: string
    }
    const first = await start(inMain.session_id)
    const unknown = await start("no-such-chat")
    const refused = await start(outside.session_id)
    expect([first.status, JSON.parse(first.body).started, unknown.status, refused.status]).toEqual([
      200,
      true,
      404,
      409
    ])
    expect(JSON.parse(refused.body).detail).toContain("Main")
  } finally {
    await server.stop()
    await rm(directory, { recursive: true, force: true })
  }
})

it(
  "ordinary chats omit onboarding-only tools from both the tool catalog and code_mode, while onboarding keeps them",
  { timeout: 30_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "arden-onboarding-omit-"))
    const requests: Array<ModelProviderRequest> = []
    let regularStep = 0
    let regularSessionId = ""
    const recordingProvider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
      stream: (request) => {
        if (request.cacheScope === undefined) {
          return [
            {
              _tag: "Completed",
              message: {
                role: ROLE.assistant,
                content: "Ok.",
                tool_calls: null,
                reasoning_content: null
              },
              finish_reason: "stop",
              usage: { prompt_tokens: 1, completion_tokens: 1 },
              model: request.model
            }
          ]
        }
        requests.push(request)
        if (request.cacheScope === regularSessionId && regularStep === 0) {
          regularStep += 1
          return [
            {
              _tag: "Completed",
              message: {
                role: ROLE.assistant,
                content: "",
                tool_calls: [
                  {
                    id: "call_cm_1",
                    type: "function",
                    function: {
                      name: "code_mode",
                      arguments: JSON.stringify({
                        code: `return await tools.list("onboarding")`
                      })
                    }
                  }
                ],
                reasoning_content: null
              },
              finish_reason: "tool_calls",
              usage: { prompt_tokens: 2, completion_tokens: 1 },
              model: request.model
            }
          ]
        }
        return [
          {
            _tag: "Completed",
            message: {
              role: ROLE.assistant,
              content: "Done.",
              tool_calls: null,
              reasoning_content: null
            },
            finish_reason: "stop",
            usage: { prompt_tokens: 2, completion_tokens: 1 },
            model: request.model
          }
        ]
      }
    }
    const server = await startServer({
      port: 0,
      databasePath: join(directory, "arden.db"),
      provider: recordingProvider,
      modelHost,
      sharedSkillRoots: [],
      memory: false
    })
    const headers = { "content-type": "application/json" }
    const post = async (path: string, body: unknown) =>
      (await server.fetch(path, { method: "POST", headers, body: JSON.stringify(body) })).json()
    try {
      const spaces = (await (await server.fetch("/spaces")).json()) as {
        readonly spaces: ReadonlyArray<{ readonly space_id: string; readonly kind: string }>
      }
      const main = spaces.spaces.find((space) => space.kind === "main")?.space_id
      const regular = (await post("/sessions", newChat({ spaceId: main }))) as {
        readonly session_id: string
      }
      regularSessionId = regular.session_id
      const receipt = chatDecoders.receipt(
        await (
          await server.fetch(chatRoutes.message, {
            method: "POST",
            headers,
            body: chatRequests.message(messageInput(regular.session_id, "Check tools")).body
          })
        ).json()
      )
      const regularRunId = receiptRunId(receipt)
      await expect
        .poll(
          async () =>
            runDecoders.detail(await (await server.fetch(runRoutes.detail(regularRunId))).json())
              .status,
          { timeout: 15_000 }
        )
        .toBe("completed")

      const onboardingChat = (await post("/sessions", newChat({ spaceId: main }))) as {
        readonly session_id: string
      }
      const kickoff = (await (
        await server.fetch(`/sessions/${onboardingChat.session_id}/onboarding`, { method: "POST" })
      ).json()) as { readonly started: boolean }
      expect(kickoff.started).toBe(true)
      await expect
        .poll(() => requests.some((req) => req.cacheScope === onboardingChat.session_id), {
          timeout: 15_000
        })
        .toBe(true)

      const regularRequests = requests.filter((req) => req.cacheScope === regular.session_id)
      expect(regularRequests.length).toBeGreaterThanOrEqual(2)
      const firstRegular = regularRequests[0]
      const secondRegular = regularRequests[1]
      expect(firstRegular).toBeDefined()
      expect(secondRegular).toBeDefined()
      const regularToolNames = (firstRegular?.tools ?? []).map((tool) => tool.name)
      expect(regularToolNames).not.toContain("onboarding_finish")
      expect(regularToolNames).not.toContain("approval_mode_set")
      expect(regularToolNames).not.toContain("agent_knowledge_scan")
      const regularMessagesText = JSON.stringify(firstRegular?.messages ?? [])
      expect(regularMessagesText).not.toContain("onboarding_finish")
      expect(regularMessagesText).not.toContain("approval_mode_set")
      const toolOutput = secondRegular?.messages.find(
        (message) => message.role === ROLE.tool && message.tool_call_id === "call_cm_1"
      )
      expect(toolOutput?.content).toContain("show_tour")
      expect(toolOutput?.content).not.toContain("onboarding_finish")
      expect(toolOutput?.content).not.toContain("approval_mode_set")

      const onboardingRequest = requests.find((req) => req.cacheScope === onboardingChat.session_id)
      expect(onboardingRequest).toBeDefined()
      const onboardingNames = (onboardingRequest?.tools ?? []).map((tool) => tool.name)
      expect(onboardingNames).toContain("run_action")
      expect(onboardingNames).not.toContain("agent_knowledge_scan")
      expect(onboardingNames).not.toContain("onboarding_finish")
      expect(JSON.stringify(onboardingRequest?.messages ?? [])).toMatch(
        /Direct actions \(call with run_action[^\n]*agent_knowledge_scan/u
      )
      expect(JSON.stringify(onboardingRequest?.messages ?? [])).toMatch(/onboarding \(\d+\)/u)

      const catalog = toolDecoders.catalog(await (await server.fetch(toolRoutes.catalog)).json())
      for (const name of [
        "browser_history_summary",
        "agent_knowledge_scan",
        "agent_knowledge_import",
        "agent_knowledge_digest"
      ]) {
        const entry = catalog.tools.find((candidate) => candidate.name === name)
        expect(entry?.defaultApproval).toBe("ask")
        expect(entry?.effectivePolicy.requiresApproval).toBe(true)
      }
    } finally {
      await server.stop()
      await rm(directory, { recursive: true, force: true })
    }
  }
)
