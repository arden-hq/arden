import { ASIDE_AUDIO_MODE, ASIDE_LISTEN_STATE, ASIDE_SESSION_LINK } from "@arden-hq/protocol/aside"
import type { Toolset } from "@arden-hq/loop"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { WebSocketServer, type WebSocket } from "ws"
import {
  closeListenStreams,
  openListenStreams,
  type ActiveListen
} from "../src/aside/audio-runtime.js"
import {
  FireRedStreamVad,
  SpeechGate,
  downsample24kTo16k,
  loadFireRedVadWeights
} from "../src/aside/firered-vad.js"
import { upsample16kTo24k } from "../src/aside/openai-transcribe.js"
import { AsideService } from "../src/aside/service.js"
import { TranscriptBuffer, isEchoOfThem } from "../src/aside/transcript.js"
import { formatAsideTurnMessage } from "../src/aside/types.js"
import { ChatStop, END_RESULT } from "../src/chat/chat-stop.js"
import { ChatMessage } from "../src/chat/message.js"
import type { ChatRunner } from "../src/chat/runner-contract.js"
import { ASIDE_TOOLS } from "../src/chat/runner/built-in.js"
import { onlyTools } from "../src/execution/toolset-middleware.js"
import { PROMPTS } from "../src/prompts/catalog.js"
import { NO_REPLY_TOOL_NAME } from "../src/tools/no-reply.js"
import { SessionQueries } from "../src/persistence/sessions/queries.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { terminalResult } from "./fixtures/chat-result.js"
import {
  arrivalsLayer,
  insertPendingArrival,
  resultSendInput,
  withArrivalsDatabase
} from "./fixtures/work-arrivals.js"

describe("FireRedVAD pure-TS engine", () => {
  it("loads weights and classifies silence near zero", () => {
    const weights = loadFireRedVadWeights()
    expect(weights.cmvnMean.length).toBe(80)
    expect(weights.blocks.length).toBe(7)

    const vad = new FireRedStreamVad(weights)
    const silence = new Int16Array(16_000)
    const probs = vad.processInt16(silence)
    expect(probs.length).toBe(98)
    for (const p of probs) {
      expect(p).toBeLessThan(0.1)
    }
  })

  it("gates silence cleanly and flushes active segments", () => {
    const gate = new SpeechGate({ sampleRate: 24_000, preSpeechMs: 200, hangoverMs: 300 })
    const silence = new Int16Array(24_000)
    const events = gate.push(silence)
    expect(events).toEqual([])
    expect(gate.active).toBe(false)
    expect(gate.flush()).toEqual([])
  })

  it("resamples 24k <-> 16k preserving frame ratios", () => {
    const pcm24 = new Int16Array(240)
    for (let i = 0; i < 240; i++) {
      pcm24[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / 24_000) * 10_000)
    }
    const pcm16 = downsample24kTo16k(pcm24)
    expect(pcm16.length).toBe(160)
    const roundTrip = upsample16kTo24k(pcm16)
    expect(roundTrip.length).toBe(240)
  })
})

describe("Aside TranscriptBuffer, echo guard, and append-only deltas", () => {
  it("drops acoustic echo of recent Them speech on Me while keeping real replies", () => {
    const buf = new TranscriptBuffer(1_000)
    buf.commitFinal("them", "How would you test an agent before shipping it to users?", 2_000)

    const keptEcho = buf.commitFinal("me", "how would you test an agent before shipping it", 2_150)
    expect(keptEcho).toBe(false)
    expect(buf.echoDrops).toBe(1)
    expect(buf.meLines).toBe(0)

    const keptAnswer = buf.commitFinal(
      "me",
      "We run deterministic replay suites and verify on real traces.",
      4_000
    )
    expect(keptAnswer).toBe(true)
    expect(buf.meLines).toBe(1)
    expect(buf.themLines).toBe(1)

    buf.recordWindow("VS Code", "service.ts", 5_000)
    const rendered = buf.render()
    expect(rendered).toContain(
      "[00:01] Them: How would you test an agent before shipping it to users?"
    )
    expect(rendered).toContain("[00:03] Me: We run deterministic replay suites")
    expect(rendered).toContain("[00:04 Window: VS Code — service.ts]")
  })

  it("returns only unseen lines from peekDelta after advanceCursor", () => {
    const buf = new TranscriptBuffer(1_000)
    buf.commitFinal("them", "Let us check the p99 latency numbers.", 2_000)
    buf.commitFinal("me", "Sure, pulling them now.", 3_000)

    const first = buf.peekDelta()
    expect(first.text).toContain("p99 latency numbers")
    expect(first.text).toContain("pulling them now")
    buf.advanceCursor(first.entrySeq, first.windowSeq)

    const empty = buf.peekDelta()
    expect(empty.text).toBe("")

    buf.commitFinal("them", "Can we ship Friday?", 5_000)
    const second = buf.peekDelta()
    expect(second.text).not.toContain("p99 latency numbers")
    expect(second.text).toContain("[00:04] Them: Can we ship Friday?")
  })

  it("ignores echo checks after the 6s window expires", () => {
    const them = [
      {
        seq: 1,
        atMs: 1_000,
        channel: "them" as const,
        text: "merge overlapping intervals in order"
      }
    ]
    expect(isEchoOfThem("merge overlapping intervals in order", 2_000, them)).toBe(true)
    expect(isEchoOfThem("merge overlapping intervals in order", 9_000, them)).toBe(false)
  })
})

describe("Aside session lifecycle and async-only toolset", () => {
  it("restricts toolset to async-only tools via onlyTools", async () => {
    const names = ["read_file", "spawn_agent", "session_send_message", "bash"]
    const base: Toolset = {
      entries: async () =>
        names.map((name) => ({
          meta: { name, description: name, input_schema: { type: "object", properties: {} } },
          loaded: true
        })),
      loadedNames: async () => new Set(names),
      load: async () => {},
      execute: async (call) => ({
        content: call.name,
        preview: call.name,
        is_error: false
      })
    }
    const restricted = onlyTools(base, new Set(["spawn_agent", "session_send_message"]))
    expect((await restricted.entries()).map((e) => e.meta.name)).toEqual([
      "spawn_agent",
      "session_send_message"
    ])
    expect([...(await restricted.loadedNames())]).toEqual(["spawn_agent", "session_send_message"])
    const denied = await restricted.execute({ id: "1", name: "bash", arguments: {} })
    expect(denied.is_error).toBe(true)
    const allowed = await restricted.execute({ id: "2", name: "spawn_agent", arguments: {} })
    expect(allowed.is_error).toBe(false)
  })

  it("lets Aside end a reaction wake with the tool the wake prompt names", () => {
    const wake = PROMPTS.reactionWake({ emoji: "👍", message_excerpt: "Done." })
    expect(wake).toContain(`\`${NO_REPLY_TOOL_NAME}\``)
    expect(ASIDE_TOOLS.has(NO_REPLY_TOOL_NAME)).toBe(true)
  })

  it("runs multi-turn Aside chat hidden from sidebar, keeps Main clean, and hands off once", async () => {
    const seenSessions: string[] = []
    const seenPrompts: string[] = []
    let resolveMainRun: (() => void) | undefined
    const mainRunStarted = new Promise<void>((resolve) => {
      resolveMainRun = resolve
    })

    const runner: ChatRunner = async function* (input) {
      seenSessions.push(input.sessionId)
      if (seenSessions.length === 4) resolveMainRun?.()
      const last = input.messages[input.messages.length - 1]
      const text = typeof last?.content === "string" ? last.content : ""
      seenPrompts.push(text)
      yield terminalResult(input, `Reply #${seenPrompts.length} (${input.messages.length} msgs)`)
    }

    await withArrivalsDatabase(async (filename) => {
      const base = arrivalsLayer({ filename, runner })
      const stubStop = Layer.effect(
        ChatStop,
        Effect.gen(function* () {
          const sessions = yield* SessionStore
          return ChatStop.of({
            running: () => Effect.succeed({ replies: 0, agents: 0, automations: 0, commands: 0 }),
            stop: () => Effect.void,
            end: ({ sessionId }) =>
              sessions.archive(sessionId).pipe(Effect.as({ kind: END_RESULT.ended })),
            archivePending: () => Effect.void,
            endSpace: () => Effect.succeed({ kind: END_RESULT.ended })
          })
        })
      ).pipe(Layer.provide(base))

      const layer = AsideService.layer().pipe(Layer.provide(stubStop), Layer.provideMerge(base))

      await Effect.runPromise(
        Effect.gen(function* () {
          const aside = yield* AsideService
          const sessions = yield* SessionStore
          const sessionQueries = yield* SessionQueries
          const spaces = yield* SpaceStore
          const chatMessage = yield* ChatMessage
          const work = yield* WorkStore
          const sql = yield* SqlClient.SqlClient

          const overview = yield* spaces.overview()
          const mainSpace = overview.spaces.find((s) => s.kind === "main")
          expect(mainSpace).toBeDefined()
          const mainId = yield* sessions.ensureSpaceConversation(mainSpace?.key ?? "")

          const first = yield* aside.ask({
            prompt: "What is our Q3 goal?",
            image: undefined,
            appName: "Zoom",
            windowTitle: "Standup",
            handoff: false
          })
          expect(first.handed_off).toBe(false)
          expect(first.answer).toBe("Reply #1 (1 msgs)")
          expect(first.session.kind).toBe(ASIDE_SESSION_LINK.session)
          const asideSessionId =
            first.session.kind === ASIDE_SESSION_LINK.session ? first.session.session_id : ""

          const primaryChats = yield* sessions.list({ scope: "primary" })
          expect(primaryChats.some((s) => s.sessionId === asideSessionId)).toBe(false)

          const mainBefore = yield* sessionQueries.load(mainId)
          expect(mainBefore?.messages.length).toBe(0)

          const second = yield* aside.ask({
            prompt: "Make that shorter.",
            image: undefined,
            appName: undefined,
            windowTitle: undefined,
            handoff: false
          })
          expect(second.session).toEqual(first.session)
          expect(second.answer).toBe("Reply #2 (3 msgs)")

          const deliveryId = yield* insertPendingArrival(sql, {
            name: "aside-bg-check",
            sessionId: asideSessionId,
            parentId: asideSessionId,
            kind: "result"
          })
          const pending = yield* work.pendingDeliveries()
          const delivery = pending.find((item) => item.deliveryId === deliveryId)
          expect(delivery).toBeDefined()
          if (delivery === undefined) throw new Error("Expected pending delivery")
          const quietReceipt = yield* chatMessage.send(resultSendInput(delivery))
          expect(quietReceipt.runId).toBeNull()
          expect(seenPrompts.length).toBe(2)

          const asideWithResult = yield* sessionQueries.load(asideSessionId)
          expect(asideWithResult?.messages.length).toBe(5)

          const handed = yield* aside.handoff("Draft the update email for the team")
          expect(handed.handed_off).toBe(true)
          expect(handed.session).toEqual({ kind: ASIDE_SESSION_LINK.session, session_id: mainId })
          yield* Effect.promise(() => mainRunStarted)
          expect(seenSessions[2]).toBe(asideSessionId)
          expect(seenSessions[3]).toBe(mainId)

          const afterHandoff = yield* aside.status()
          expect(afterHandoff.has_session).toBe(false)
        }).pipe(Effect.provide(layer))
      )
    })
  })

  it("uses general-purpose help prompt on blank Enter and supports explicit prompts", () => {
    const audioOnly = formatAsideTurnMessage({
      note: undefined,
      deltaText: "[01:00] Them: Should we postpone the launch to Thursday or cut scope?",
      appLabel: "Zoom — Weekly Sync",
      prompt: "",
      hasImage: false,
      hasTranscriptEver: true
    })
    expect(audioOnly).not.toContain("What just happened")
    expect(audioOnly).toContain("sharpest takeaway, decision, or next move")
    expect(audioOnly).toContain("without repeating it")

    const withScreen = formatAsideTurnMessage({
      note: undefined,
      deltaText: "[01:00] Them: Look at the failing test log.",
      appLabel: "Terminal",
      prompt: "",
      hasImage: true,
      hasTranscriptEver: true
    })
    expect(withScreen).toContain("my screen")
    expect(withScreen).toContain("without repeating it")
  })

  it("isolates per-item partials across draining sockets, omits languages in auto mode, and passes explicit language hints", async () => {
    const sockets: WebSocket[] = []
    const sessionUpdates: unknown[] = []
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" })
    await new Promise<void>((resolve) => wss.once("listening", resolve))
    const addr = wss.address()
    if (typeof addr === "string" || addr === null) throw new Error("Expected TCP address")
    const url = `ws://127.0.0.1:${addr.port}`

    wss.on("connection", (ws) => {
      const idx = sockets.push(ws)
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw)) as { type?: string; session?: unknown }
        if (msg.type === "session.update") {
          sessionUpdates.push(msg.session)
          ws.send(JSON.stringify({ type: "session.updated" }))
        } else if (msg.type === "input_audio_buffer.commit") {
          ws.send(
            JSON.stringify({
              type: "conversation.item.input_audio_transcription.completed",
              item_id: `item-sock-${idx}`,
              transcript: `utterance-${idx}`
            })
          )
        }
      })
    })

    let clockMs = 1_000_000
    const active: ActiveListen = {
      mode: ASIDE_AUDIO_MODE.mic,
      note: undefined,
      languages: undefined,
      transcript: new TranscriptBuffer(clockMs),
      channels: {},
      state: ASIDE_LISTEN_STATE.listening,
      stoppedAtMs: undefined,
      error: undefined
    }

    try {
      await openListenStreams({
        apiKey: "test-key",
        active,
        weights: loadFireRedVadWeights(),
        now: () => clockMs,
        emitLive: () => {},
        url
      })
      expect(sockets.length).toBe(1)
      expect(JSON.stringify(sessionUpdates[0])).not.toContain('"languages"')
      expect(JSON.stringify(sessionUpdates[0])).toContain('"near_field"')

      sockets[0]?.send(
        JSON.stringify({
          type: "conversation.item.input_audio_transcription.delta",
          item_id: "item-a",
          delta: "It would be"
        })
      )
      await new Promise((r) => setTimeout(r, 30))
      sockets[0]?.terminate()

      await new Promise((r) => setTimeout(r, 700))
      expect(sockets.length).toBe(2)

      const linesAfterDrop = active.transcript.snapshotLines()
      expect(linesAfterDrop.some((l) => l.text === "It would be" && !l.partial)).toBe(true)

      active.languages = ["en", "ru"]
      clockMs += 51 * 60 * 1_000
      const rt = active.channels.me
      rt?.stream.appendPcm24k(new Int16Array(2_400))
      rt?.stream.commit()
      await new Promise((r) => setTimeout(r, 150))
      expect(sockets.length).toBe(3)
      expect(JSON.stringify(sessionUpdates[2])).toContain('"languages":["en","ru"]')

      sockets[2]?.send(
        JSON.stringify({
          type: "conversation.item.input_audio_transcription.delta",
          item_id: "item-new",
          delta: "Fresh sentence on new socket"
        })
      )
      sockets[1]?.send(
        JSON.stringify({
          type: "conversation.item.input_audio_transcription.completed",
          item_id: "item-old",
          transcript: "Late final from draining socket"
        })
      )
      await new Promise((r) => setTimeout(r, 40))

      const lines = active.transcript.snapshotLines()
      expect(lines.some((l) => l.text === "Late final from draining socket" && !l.partial)).toBe(
        true
      )
      expect(lines.some((l) => l.text === "Fresh sentence on new socket" && l.partial)).toBe(true)
    } finally {
      closeListenStreams(active)
      await new Promise<void>((resolve) => wss.close(() => resolve()))
    }
  })

  it("cleans up sibling sockets if one channel fails during startup", async () => {
    let connections = 0
    let closedCount = 0
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" })
    await new Promise<void>((resolve) => wss.once("listening", resolve))
    const addr = wss.address()
    if (typeof addr === "string" || addr === null) throw new Error("Expected TCP address")
    const url = `ws://127.0.0.1:${addr.port}`

    wss.on("connection", (ws) => {
      connections += 1
      const currentIdx = connections
      ws.on("close", () => {
        closedCount += 1
      })
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw)) as { type?: string }
        if (msg.type === "session.update") {
          if (currentIdx === 1) {
            ws.send(JSON.stringify({ type: "session.updated" }))
          } else {
            ws.send(
              JSON.stringify({
                type: "error",
                error: { code: "invalid_api_key", message: "Invalid API key" }
              })
            )
          }
        }
      })
    })

    const active: ActiveListen = {
      mode: ASIDE_AUDIO_MODE.both,
      note: undefined,
      languages: undefined,
      transcript: new TranscriptBuffer(1_000),
      channels: {},
      state: ASIDE_LISTEN_STATE.listening,
      stoppedAtMs: undefined,
      error: undefined
    }

    try {
      await expect(
        openListenStreams({
          apiKey: "bad-key",
          active,
          weights: loadFireRedVadWeights(),
          now: () => 1_000,
          emitLive: () => {},
          url
        })
      ).rejects.toThrow("Invalid API key")

      await new Promise((r) => setTimeout(r, 80))
      expect(active.channels.me).toBeUndefined()
      expect(active.channels.them).toBeUndefined()
      expect(closedCount).toBe(2)
    } finally {
      await new Promise<void>((resolve) => wss.close(() => resolve()))
    }
  })
})
