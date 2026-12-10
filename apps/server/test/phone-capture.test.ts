import {
  CONTEXT_LIMIT,
  CONTEXT_MODEL,
  HISTORY_WINDOW,
  TRANSCRIPT_ROLE,
  chatDecoders,
  chatRequests,
  chatRoutes
} from "@arden-hq/protocol/chat"
import { LOCAL_CAPABILITY_HEADER } from "@arden-hq/protocol/daemon"
import { mobileDecoders, mobileRoutes } from "@arden-hq/protocol/mobile"
import {
  sessionDecoders,
  sessionRequests,
  sessionRoutes,
  spaceIdOf
} from "@arden-hq/protocol/sessions"
import { spaceDecoders, spaceRequests, spaceRoutes } from "@arden-hq/protocol/spaces"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Layer, Schema } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { automationRulesLayer } from "../src/automations/rules.js"
import { ChatHistory } from "../src/chat/history.js"
import { chatRulesLayer } from "../src/chat/rules.js"
import { sqliteStoresOnWriter } from "../src/persistence/sqlite/layer.js"
import { sqliteWriterLayer } from "../src/persistence/sqlite/writer-client.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import { runCommand } from "../src/relay/phone.js"
import { relayLoopback } from "../src/relay/service.js"
import type { Loopback } from "../src/relay/ports.js"
import { startServerWithLocalAccess, type ServerHandle } from "../src/server.js"
import { messageInput } from "./fixtures/chat-requests.js"
import { newChat } from "./fixtures/new-chat.js"
import { openTurn } from "./fixtures/work-arrivals.js"
import { present } from "./kit.js"

const access = {
  host: "app" as const,
  capability: "desktop-secret-0000000000000000000000",
  rendererOrigin: "http://127.0.0.1",
  cliCapability: "command-line-secret-00000000000000000",
  phoneCapability: "phone-secret-0000000000000000000000000"
}

const headers = { [LOCAL_CAPABILITY_HEADER]: access.capability, "content-type": "application/json" }
const captureResult = Schema.decodeUnknownSync(Schema.Struct({ session_id: Schema.String }))

const readInProcessHistory = (databasePath: string, sessionId: string) => {
  const persistence = sqliteStoresOnWriter({ dataDir: null, filename: databasePath }).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        sqliteWriterLayer({ filename: databasePath }),
        PersistenceWriteQueue.layer,
        automationRulesLayer,
        chatRulesLayer
      )
    )
  )
  const layer = ChatHistory.layer({
    contextBudget: (input) =>
      Effect.succeed({
        kind: CONTEXT_LIMIT.unresolved,
        model:
          input.model === null
            ? { kind: CONTEXT_MODEL.unselected }
            : { kind: CONTEXT_MODEL.selected, model_id: input.model },
        input_tokens: input.inputTokens,
        message_count: input.messageCount
      })
  }).pipe(Layer.provideMerge(persistence))
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const history = yield* ChatHistory
        return yield* history.read({
          sessionId,
          limit: 10,
          window: { kind: HISTORY_WINDOW.latest }
        })
      })
    ).pipe(Effect.provide(layer))
  )
}

const withPhone = async (
  test: (server: ServerHandle, phone: Loopback) => Promise<void>,
  afterStop?: (databasePath: string) => Promise<void>
) => {
  const directory = await mkdtemp(join(tmpdir(), "arden-phone-capture-"))
  const databasePath = join(directory, "arden.db")
  try {
    const server = await startServerWithLocalAccess({
      port: 0,
      databasePath,
      localAccess: access,
      runner: openTurn,
      memory: false,
      sharedSkillRoots: []
    })
    try {
      await test(
        server,
        relayLoopback({ _tag: "TcpAddress", hostname: "127.0.0.1", port: server.port }, access)
      )
    } finally {
      await server.stop()
    }
    if (afterStop !== undefined) await afterStop(databasePath)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const createSpace = async (server: ServerHandle, name: string) => {
  const response = await server.fetch(spaceRoutes.collection, {
    method: "POST",
    headers,
    body: spaceRequests.create({ name, instructions: { kind: "unwritten" } })
  })
  return spaceDecoders.space(await response.json()).space_id
}

it("starts ordinary chats from phone captures in Main and in the selected Space", async () => {
  const captured: Array<{
    readonly sessionId: string
    readonly text: string
    readonly clientId: string
  }> = []
  await withPhone(
    async (server, phone) => {
      const spaces = spaceDecoders.list(
        await (await server.fetch(spaceRoutes.collection, { headers })).json()
      )
      const main = present(
        spaces.spaces.find((space) => space.kind === "main"),
        "Main Space"
      )
      const spaceId = await createSpace(server, "Project")
      for (const [target, expected] of [
        [null, main.space_id],
        [spaceId, spaceId]
      ] as const) {
        const text = `A note for ${expected}`
        const clientId = `capture-${expected}`
        const outcome = await runCommand(phone, clientId, {
          kind: "capture",
          args: { text, space_id: target }
        })
        expect(outcome).toEqual({ state: "done", result: { session_id: expect.any(String) } })
        const { session_id: sessionId } = captureResult(outcome.result)
        captured.push({ sessionId, text, clientId })
        const list = sessionRoutes.list({
          scope: "primary",
          live: false,
          limit: 1,
          sort: "activity",
          filter: { kind: "sessions", session_ids: [sessionId] },
          page: { kind: "first" }
        })
        const { sessions } = sessionDecoders.listResponse(
          await (await server.fetch(list, { headers })).json()
        )
        const session = present(
          sessions.find((row) => row.session_id === sessionId),
          "the captured chat"
        )
        expect({ origin: session.origin, space: spaceIdOf(session.space) }).toEqual({
          origin: "ordinary",
          space: expected
        })
        const rawHistory: unknown = await (
          await server.fetch(
            chatRoutes.history({ sessionId, limit: 10, window: { kind: "latest" } }),
            { headers }
          )
        ).json()
        expect(
          typeof rawHistory === "object" && rawHistory !== null && "messages" in rawHistory
        ).toBe(false)
        const history = chatDecoders.history(rawHistory)
        expect(
          history.transcript.rows.find((row) => row.role === TRANSCRIPT_ROLE.user)
        ).toMatchObject({
          content: text
        })
      }
    },
    async (databasePath) => {
      for (const item of captured) {
        const inProcess = await readInProcessHistory(databasePath, item.sessionId)
        expect(
          inProcess.history.messages.find((message) => message.role === ROLE.user)
        ).toMatchObject({
          content: item.text,
          client: { kind: "tracked", client_id: item.clientId }
        })
      }
    }
  )
})

it("reports active work on the phone for the Space that owns the running chat", async () => {
  await withPhone(async (server, phone) => {
    const working = await createSpace(server, "Project")
    const quiet = await createSpace(server, "Quiet")
    const created = await server.fetch(sessionRoutes.collection, {
      method: "POST",
      headers,
      body: sessionRequests.create(newChat({ spaceId: working }))
    })
    const session = sessionDecoders.createResponse(await created.json())
    const sent = await server.fetch(chatRoutes.message, {
      method: "POST",
      headers,
      body: chatRequests.message(messageInput(session.session_id, "Start work")).body
    })
    expect(sent.status).toBe(200)
    const response = await phone.request({ method: "GET", path: mobileRoutes.spaces })
    expect(response.status).toBe(200)
    const { spaces } = mobileDecoders.spaces(response.body)
    expect(
      [working, quiet].map((id) => spaces.find((space) => space.id === id)?.state_line)
    ).toEqual([
      { tone: "working", text: "", more: 0 },
      { tone: "quiet", text: "", more: 0 }
    ])
  })
})
