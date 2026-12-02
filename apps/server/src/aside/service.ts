import { SERVER_EVENT_TYPE } from "@arden-hq/protocol"
import {
  ASIDE_FINISH_ACTION,
  ASIDE_LISTEN_STATE,
  type AsideAskResponse,
  type AsideFinishAction,
  type AsideFinishResponse,
  type AsideImageData,
  type AsideLiveEvent,
  type AsideStatus,
  type AsideStopResponse
} from "@arden-hq/protocol/aside"
import { MODEL_ROLE } from "@arden-hq/protocol/models"
import { isActiveRunStatus, RUN_STATUS } from "@arden-hq/protocol/runs"
import { SPACE_KIND } from "@arden-hq/protocol/spaces"
import { errorMessage } from "@arden-hq/std/errors"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { randomUUID } from "node:crypto"
import { Context, Effect, Fiber, Layer, Queue, Schema, Scope, Stream } from "effect"
import { ChatStop } from "../chat/chat-stop.js"
import { ChatMessage } from "../chat/message.js"
import { readSecureDocument, writeSecureDocument } from "../credentials/vault.js"
import { contentText } from "../lib/text.js"
import { ChatEventStore } from "../persistence/events/store.js"
import { RunQueries } from "../persistence/runs/queries.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { SessionStore } from "../persistence/sessions/store.js"
import { SpaceStore } from "../persistence/spaces/store.js"
import { currentMillis } from "../runtime/clock.js"
import {
  closeListenStreams,
  createActiveHold,
  decodePcm24k,
  drainAndCloseListenStreams,
  finalizeActiveHold,
  openListenStreams,
  type ActiveHold,
  type ActiveListen
} from "./audio-runtime.js"
import { loadFireRedVadWeights, type FireRedVadWeights } from "./firered-vad.js"
import { transcribeOnce } from "./openai-transcribe.js"
import { TranscriptBuffer } from "./transcript.js"
import {
  ASIDE_ERROR_REASON,
  ASIDE_KEY_TARGET,
  AsideError,
  formatAsideTurnMessage,
  KeyDocumentSchema,
  sessionLinkOf,
  toChatImage,
  type ActiveAsideChat,
  type AsideAskInput,
  type AsideAudioInput,
  type AsideHoldAudioInput,
  type AsideHoldCommitInput,
  type AsideHoldStartInput,
  type AsideServiceOptions,
  type AsideStartInput,
  type AsideVoiceAskInput
} from "./types.js"

export { ASIDE_ERROR_REASON, AsideError, type AsideServiceOptions }

const ASIDE_IDLE_RESET_MS = 10 * 60 * 1000
const RUN_POLL_INTERVAL_MS = 40
const DEFAULT_TURN_TIMEOUT_MS = 60_000

export interface AsideServiceShape {
  readonly status: () => Effect.Effect<AsideStatus>
  readonly events: () => Stream.Stream<AsideLiveEvent>
  readonly setApiKey: (apiKey: string) => Effect.Effect<void, AsideError>
  readonly clearApiKey: () => Effect.Effect<void, AsideError>
  readonly startListen: (input: AsideStartInput) => Effect.Effect<AsideStatus, AsideError>
  readonly pushAudio: (
    input: AsideAudioInput
  ) => Effect.Effect<{ readonly active: boolean; readonly prob: number }, AsideError>
  readonly stopListen: () => Effect.Effect<AsideStopResponse, AsideError>
  readonly finishListen: (
    action: AsideFinishAction,
    languages?: readonly string[]
  ) => Effect.Effect<AsideFinishResponse, AsideError>
  readonly startHold: (input?: AsideHoldStartInput) => Effect.Effect<void, AsideError>
  readonly pushHoldAudio: (
    input: AsideHoldAudioInput
  ) => Effect.Effect<{ readonly active: boolean; readonly prob: number }, AsideError>
  readonly commitHold: (input: AsideHoldCommitInput) => Effect.Effect<AsideAskResponse, AsideError>
  readonly cancelHold: () => Effect.Effect<void>
  readonly ask: (input: AsideAskInput) => Effect.Effect<AsideAskResponse, AsideError>
  readonly voiceAsk: (input: AsideVoiceAskInput) => Effect.Effect<AsideAskResponse, AsideError>
  readonly handoff: (prompt: string | undefined) => Effect.Effect<AsideAskResponse, AsideError>
  readonly reset: () => Effect.Effect<void>
}

export class AsideService extends Context.Service<AsideService, AsideServiceShape>()(
  "@arden-hq/server/aside/AsideService"
) {
  static layer(
    options: AsideServiceOptions = {}
  ): Layer.Layer<
    AsideService,
    never,
    | SpaceStore
    | SessionStore
    | SessionQueries
    | ChatMessage
    | ChatStop
    | RunQueries
    | ChatEventStore
  > {
    return Layer.effect(
      AsideService,
      Effect.gen(function* () {
        const spaces = yield* SpaceStore
        const sessions = yield* SessionStore
        const sessionQueries = yield* SessionQueries
        const chatMessage = yield* ChatMessage
        const chatStop = yield* ChatStop
        const runs = yield* RunQueries
        const chatEvents = yield* ChatEventStore
        const scope = yield* Scope.Scope
        const now = options.now ?? currentMillis
        const turnTimeoutMs = options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS
        const vault = options.vault

        let inMemoryKey: string | undefined
        let cachedKeyLoaded = false
        let vadWeights: FireRedVadWeights | undefined = options.vadWeights
        let listen: ActiveListen | undefined
        let hold: ActiveHold | undefined
        let asideChat: ActiveAsideChat | undefined
        const liveListeners = new Set<(event: AsideLiveEvent) => void>()

        const emitLive = (event: AsideLiveEvent): void => {
          for (const listener of liveListeners) {
            listener(event)
          }
        }

        const eventStream = (): Stream.Stream<AsideLiveEvent> =>
          Stream.callback<AsideLiveEvent>((queue) =>
            Effect.sync(() => {
              const listener = (event: AsideLiveEvent) => {
                Queue.offerUnsafe(queue, event)
              }
              liveListeners.add(listener)
              if (listen !== undefined) {
                Queue.offerUnsafe(queue, {
                  kind: "transcript",
                  lines: listen.transcript.snapshotLines()
                })
              }
              return Effect.sync(() => {
                liveListeners.delete(listener)
              })
            })
          )

        const getVadWeights = (): FireRedVadWeights => {
          if (vadWeights === undefined) {
            vadWeights = loadFireRedVadWeights()
          }
          return vadWeights
        }

        const readApiKey = Effect.fn("Aside.readApiKey")(function* (): Effect.fn.Return<
          string | undefined
        > {
          if (inMemoryKey !== undefined) return inMemoryKey
          if (!cachedKeyLoaded && vault !== undefined) {
            cachedKeyLoaded = true
            const raw = yield* Effect.tryPromise(() =>
              readSecureDocument(vault, ASIDE_KEY_TARGET)
            ).pipe(Effect.catch(() => Effect.succeed(null)))
            if (raw !== null) {
              const decoded = Schema.decodeUnknownOption(KeyDocumentSchema)(raw)
              if (decoded._tag === "Some") {
                inMemoryKey = decoded.value.apiKey
                return inMemoryKey
              }
            }
          }
          const envKey = options.envApiKey?.trim()
          return envKey !== undefined && envKey !== "" ? envKey : undefined
        })

        const requireApiKey = Effect.fn("Aside.requireApiKey")(function* (): Effect.fn.Return<
          string,
          AsideError
        > {
          const key = yield* readApiKey()
          if (key === undefined) {
            return yield* new AsideError({
              reason: ASIDE_ERROR_REASON.missing_key,
              message: "Add an OpenAI API key in Settings → Models → Aside for live audio."
            })
          }
          return key
        })

        const mainSpaceAndSession = Effect.fn("Aside.mainSpaceAndSession")(
          function* (): Effect.fn.Return<{
            readonly spaceId: string | undefined
            readonly sessionId: string | undefined
          }> {
            const overview = yield* spaces
              .overview()
              .pipe(Effect.catch(() => Effect.succeed(undefined)))
            const main = overview?.spaces.find((s) => s.kind === SPACE_KIND.main)
            if (main === undefined) return { spaceId: undefined, sessionId: undefined }
            const sessionId = yield* sessions
              .ensureSpaceConversation(main.key)
              .pipe(Effect.catch(() => Effect.succeed(undefined)))
            return { spaceId: main.key, sessionId }
          }
        )

        const closeStreams = (active: ActiveListen): void => closeListenStreams(active)

        const archiveAsideChat = Effect.fn("Aside.archiveChat")(function* (stopWork: boolean) {
          const current = asideChat
          asideChat = undefined
          if (current === undefined) return
          if (stopWork) {
            yield* chatStop
              .end({ sessionId: current.sessionId, action: "archive", stop: true })
              .pipe(Effect.catch(() => Effect.void))
            return
          }
          yield* sessions.archive(current.sessionId).pipe(Effect.catch(() => Effect.void))
        })

        const ensureAsideChat = Effect.fn("Aside.ensureChat")(function* (): Effect.fn.Return<
          ActiveAsideChat,
          AsideError
        > {
          const ts = now()
          if (asideChat !== undefined) {
            const stale = listen === undefined && ts - asideChat.lastUsedAtMs > ASIDE_IDLE_RESET_MS
            if (stale) {
              yield* archiveAsideChat(false)
            } else {
              const header = yield* sessionQueries
                .loadHeaderSnapshot(asideChat.sessionId)
                .pipe(Effect.catch(() => Effect.succeed(null)))
              if (header !== null) {
                asideChat.lastUsedAtMs = ts
                return asideChat
              }
              asideChat = undefined
            }
          }
          const main = yield* mainSpaceAndSession()
          const created = yield* sessions
            .create({
              name: listen?.note ? `Aside · ${listen.note}` : "Aside",
              origin: "aside",
              ...(main.spaceId === undefined ? {} : { spaceId: main.spaceId }),
              ...(main.sessionId === undefined ? {} : { parentSessionId: main.sessionId })
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new AsideError({
                    reason: ASIDE_ERROR_REASON.storage,
                    message: errorMessage(cause, "Could not start Aside chat.")
                  })
              )
            )
          const header = yield* sessionQueries
            .loadHeaderSnapshot(created.sessionId)
            .pipe(Effect.catch(() => Effect.succeed(null)))
          const next: ActiveAsideChat = {
            sessionId: created.sessionId,
            sessionRef: header?.header.publicRef ?? created.sessionId,
            lastUsedAtMs: ts,
            noteInjected: false
          }
          asideChat = next
          return next
        })

        const activeJobs = Effect.fn("Aside.activeJobs")(function* (): Effect.fn.Return<
          readonly string[]
        > {
          const current = asideChat
          if (current === undefined) return []
          const children = yield* sessionQueries
            .listDirectAgentChildren(current.sessionId)
            .pipe(Effect.catch(() => Effect.succeed([])))
          if (children.length === 0) return []
          const runMap = yield* runs
            .currentForSessions(children.map((child) => child.sessionId))
            .pipe(Effect.catch(() => Effect.succeed(new Map())))
          const labels: string[] = []
          for (const child of children) {
            const ref = runMap.get(child.sessionId)
            if (ref !== undefined && isActiveRunStatus(ref.current.status)) {
              const label = child.name?.trim() || child.purpose?.trim() || "Working in background"
              labels.push(label)
            }
          }
          return labels
        })

        const runAsideTurn = Effect.fn("Aside.runTurn")(function* (input: {
          readonly chat: ActiveAsideChat
          readonly message: string
          readonly image: AsideImageData | undefined
          readonly streamDeltas?: boolean
        }): Effect.fn.Return<string, AsideError> {
          const streamDeltas = input.streamDeltas === true
          const settled = yield* Effect.scoped(
            Effect.gen(function* () {
              const opened = yield* chatEvents
                .openFollow({ sessionId: input.chat.sessionId, startAt: "latest" })
                .pipe(Effect.catch(() => Effect.succeed(undefined)))

              const receipt = yield* chatMessage
                .send({
                  sessionId: input.chat.sessionId,
                  clientId: `aside:${randomUUID()}`,
                  message: input.message,
                  modelRole: MODEL_ROLE.aside,
                  ...(input.image === undefined ? {} : { images: [toChatImage(input.image)] })
                })
                .pipe(
                  Effect.mapError(
                    (err) =>
                      new AsideError({
                        reason: ASIDE_ERROR_REASON.upstream,
                        message: err.message
                      })
                  )
                )
              if (receipt.runId === null) {
                return yield* new AsideError({
                  reason: ASIDE_ERROR_REASON.upstream,
                  message: "Aside could not start a reply."
                })
              }

              const runId = receipt.runId
              const wake = yield* Queue.unbounded<void>()

              let followFiber: Fiber.Fiber<void, never> | undefined
              if (opened !== undefined) {
                followFiber = yield* opened.stream.pipe(
                  Stream.runForEach((delivery) =>
                    Effect.sync(() => {
                      if (delivery.kind !== "record") return
                      const rec = delivery.record
                      if (rec.runId !== undefined && rec.runId !== null && rec.runId !== runId) {
                        return
                      }
                      const ev = rec.event
                      if (streamDeltas && ev.type === SERVER_EVENT_TYPE.textMessageContent) {
                        emitLive({ kind: "answer-delta", delta: ev.delta })
                      } else if (
                        ev.type === SERVER_EVENT_TYPE.runFinished ||
                        ev.type === SERVER_EVENT_TYPE.runError ||
                        ev.type === SERVER_EVENT_TYPE.runCancelled
                      ) {
                        Queue.offerUnsafe(wake, undefined)
                      }
                    })
                  ),
                  Effect.catch(() => Effect.void),
                  Effect.forkScoped
                )
              }

              const deadline = now() + turnTimeoutMs
              let settledTurnId: string | undefined
              while (now() <= deadline) {
                const record = yield* runs.get(runId).pipe(
                  Effect.mapError(
                    (cause) =>
                      new AsideError({
                        reason: ASIDE_ERROR_REASON.storage,
                        message: errorMessage(cause, "Could not read Aside reply status.")
                      })
                  )
                )
                if (record !== null && !isActiveRunStatus(record.status)) {
                  if (record.status === RUN_STATUS.error) {
                    return yield* new AsideError({
                      reason: ASIDE_ERROR_REASON.upstream,
                      message: record.errorMessage || "Could not get an answer."
                    })
                  }
                  if (record.status === RUN_STATUS.cancelled) {
                    return yield* new AsideError({
                      reason: ASIDE_ERROR_REASON.invalid_state,
                      message: "Aside reply was cancelled."
                    })
                  }
                  settledTurnId = record.turnId
                  break
                }
                if (followFiber !== undefined) {
                  yield* Effect.raceFirst(
                    Queue.take(wake),
                    Effect.sleep(`${RUN_POLL_INTERVAL_MS} millis`)
                  )
                } else {
                  yield* Effect.sleep(`${RUN_POLL_INTERVAL_MS} millis`)
                }
              }
              if (followFiber !== undefined) {
                yield* Fiber.interrupt(followFiber)
              }
              return settledTurnId
            })
          )
          if (settled === undefined) {
            return yield* new AsideError({
              reason: ASIDE_ERROR_REASON.upstream,
              message: "Aside timed out waiting for a reply."
            })
          }
          const snapshot = yield* sessionQueries.load(input.chat.sessionId).pipe(
            Effect.mapError(
              (cause) =>
                new AsideError({
                  reason: ASIDE_ERROR_REASON.storage,
                  message: errorMessage(cause, "Could not read Aside reply.")
                })
            )
          )
          if (snapshot === null) {
            return yield* new AsideError({
              reason: ASIDE_ERROR_REASON.storage,
              message: "Aside chat disappeared before replying."
            })
          }
          const turnReplies = snapshot.messages
            .filter((msg) => msg.role === ROLE.assistant && msg.turn_id === settled)
            .map((msg) => contentText(msg["content"]).trim())
            .filter((part) => part.length > 0)
          const text = turnReplies.at(-1) ?? ""
          if (text !== "") return text
          const liveJobs = yield* activeJobs()
          return liveJobs.length > 0 ? "Working on it in the background." : "Done."
        })

        const openStreams = (apiKey: string, active: ActiveListen): Promise<void> =>
          openListenStreams({
            apiKey,
            active,
            weights: getVadWeights(),
            now,
            emitLive
          })

        const buildStatus = Effect.fn("Aside.status")(function* (): Effect.fn.Return<AsideStatus> {
          const hasKey = (yield* readApiKey()) !== undefined
          const jobs = yield* activeJobs()
          if (listen === undefined) {
            return {
              state: ASIDE_LISTEN_STATE.off,
              has_api_key: hasKey,
              has_session: asideChat !== undefined,
              jobs: [...jobs]
            }
          }
          const endMs = listen.stoppedAtMs ?? now()
          return {
            state: listen.state,
            mode: listen.mode,
            note: listen.note ?? "",
            has_api_key: hasKey,
            has_session: asideChat !== undefined,
            jobs: [...jobs],
            me_lines: listen.transcript.meLines,
            them_lines: listen.transcript.themLines,
            started_at: listen.transcript.startedAt,
            duration_sec: Math.max(0, Math.round((endMs - listen.transcript.startedAt) / 1000)),
            error: listen.error ?? ""
          }
        })

        const closeHold = (): void => {
          if (hold !== undefined) {
            const prev = hold
            hold = undefined
            prev.stream.close()
          }
        }

        yield* Scope.addFinalizer(
          scope,
          Effect.sync(() => {
            closeHold()
            if (listen !== undefined) {
              closeStreams(listen)
              listen = undefined
            }
          })
        )

        const setApiKey = Effect.fn("Aside.setApiKey")(function* (
          apiKey: string
        ): Effect.fn.Return<void, AsideError> {
          const trimmed = apiKey.trim()
          if (trimmed === "") {
            return yield* new AsideError({
              reason: ASIDE_ERROR_REASON.missing_key,
              message: "API key cannot be empty."
            })
          }
          if (vault !== undefined) {
            yield* Effect.tryPromise({
              try: () => writeSecureDocument(vault, ASIDE_KEY_TARGET, { apiKey: trimmed }),
              catch: (cause) =>
                new AsideError({
                  reason: ASIDE_ERROR_REASON.storage,
                  message: errorMessage(cause, "Could not save API key.")
                })
            })
          }
          inMemoryKey = trimmed
          cachedKeyLoaded = true
        })

        const clearApiKey = Effect.fn("Aside.clearApiKey")(function* (): Effect.fn.Return<
          void,
          AsideError
        > {
          if (vault !== undefined) {
            yield* Effect.tryPromise({
              try: () => vault.clearDocument(ASIDE_KEY_TARGET),
              catch: (cause) =>
                new AsideError({
                  reason: ASIDE_ERROR_REASON.storage,
                  message: errorMessage(cause, "Could not clear API key.")
                })
            })
          }
          inMemoryKey = undefined
          cachedKeyLoaded = true
        })

        const startListen = Effect.fn("Aside.startListen")(function* (
          input: AsideStartInput
        ): Effect.fn.Return<AsideStatus, AsideError> {
          const apiKey = yield* requireApiKey()
          if (listen !== undefined) {
            closeStreams(listen)
            listen = undefined
          }
          yield* archiveAsideChat(false)
          const next: ActiveListen = {
            mode: input.mode,
            note: input.note?.trim() || undefined,
            languages: input.languages,
            transcript: new TranscriptBuffer(now()),
            channels: {},
            state: ASIDE_LISTEN_STATE.listening,
            stoppedAtMs: undefined,
            error: undefined
          }
          yield* Effect.tryPromise({
            try: () => openStreams(apiKey, next),
            catch: (cause) => {
              closeStreams(next)
              return new AsideError({
                reason: ASIDE_ERROR_REASON.upstream,
                message: errorMessage(cause, "Could not start live transcription stream.")
              })
            }
          })
          listen = next
          return yield* buildStatus()
        })

        const pushAudio = Effect.fn("Aside.pushAudio")(function* (
          input: AsideAudioInput
        ): Effect.fn.Return<{ readonly active: boolean; readonly prob: number }, AsideError> {
          if (listen === undefined || listen.state !== ASIDE_LISTEN_STATE.listening) {
            return yield* new AsideError({
              reason: ASIDE_ERROR_REASON.invalid_state,
              message: "Aside is not currently listening."
            })
          }
          listen.transcript.recordWindow(input.appName, input.windowTitle, now())
          const channelRt = listen.channels[input.channel]
          if (channelRt === undefined) {
            return { active: false, prob: 0 }
          }
          const pcm24k = decodePcm24k(input.pcmBase64, input.sampleRate)
          const events = channelRt.gate.push(pcm24k)
          for (const ev of events) {
            if (ev.kind === "audio") {
              channelRt.stream.appendPcm24k(ev.pcm)
            } else {
              channelRt.stream.commit()
            }
          }
          const active = channelRt.gate.active
          const prob = channelRt.gate.prob
          emitLive({ kind: "vad", channel: input.channel, active, prob })
          return { active, prob }
        })

        const startHold = Effect.fn("Aside.startHold")(function* (
          input?: AsideHoldStartInput
        ): Effect.fn.Return<void, AsideError> {
          const apiKey = yield* requireApiKey()
          closeHold()
          hold = createActiveHold({
            apiKey,
            weights: getVadWeights(),
            languages: input?.languages,
            emitLive
          })
        })

        const pushHoldAudio = Effect.fn("Aside.pushHoldAudio")(function* (
          input: AsideHoldAudioInput
        ): Effect.fn.Return<{ readonly active: boolean; readonly prob: number }, AsideError> {
          if (hold === undefined) {
            return { active: false, prob: 0 }
          }
          const pcm24k = decodePcm24k(input.pcmBase64, input.sampleRate)
          hold.gate.push(pcm24k)
          hold.stream.appendPcm24k(pcm24k)
          const active = hold.gate.active
          const prob = hold.gate.prob
          emitLive({ kind: "vad", channel: "hold", active, prob })
          return { active, prob }
        })

        const cancelHold = Effect.fn("Aside.cancelHold")(function* (): Effect.fn.Return<void> {
          closeHold()
        })

        const commitHold = Effect.fn("Aside.commitHold")(function* (
          input: AsideHoldCommitInput
        ): Effect.fn.Return<AsideAskResponse, AsideError> {
          const activeHold = hold
          hold = undefined
          if (activeHold === undefined) {
            return yield* new AsideError({
              reason: ASIDE_ERROR_REASON.invalid_state,
              message: "No active hold recording."
            })
          }
          const spoken = yield* Effect.tryPromise({
            try: () => finalizeActiveHold(activeHold),
            catch: (cause) =>
              new AsideError({
                reason: ASIDE_ERROR_REASON.upstream,
                message: errorMessage(cause, "Could not finish voice transcription.")
              })
          })
          return yield* ask({
            prompt: spoken || undefined,
            image: input.image,
            appName: input.appName,
            windowTitle: input.windowTitle,
            handoff: input.handoff
          })
        })

        const stopListen = Effect.fn("Aside.stopListen")(function* (): Effect.fn.Return<
          AsideStopResponse,
          AsideError
        > {
          if (listen === undefined) {
            return yield* new AsideError({
              reason: ASIDE_ERROR_REASON.invalid_state,
              message: "No active listening session."
            })
          }
          const target = listen
          target.state = ASIDE_LISTEN_STATE.stopped
          target.stoppedAtMs = now()
          yield* Effect.promise(() => drainAndCloseListenStreams(target))
          const durationSec = Math.max(
            0,
            Math.round((target.stoppedAtMs - target.transcript.startedAt) / 1000)
          )
          return {
            state: ASIDE_LISTEN_STATE.stopped,
            lines: target.transcript.totalLines,
            duration_sec: durationSec
          }
        })

        const finishListen = Effect.fn("Aside.finishListen")(function* (
          action: AsideFinishAction,
          languages?: readonly string[]
        ): Effect.fn.Return<AsideFinishResponse, AsideError> {
          if (listen === undefined) {
            return {
              state: ASIDE_LISTEN_STATE.off,
              session: sessionLinkOf(undefined),
              saved: false
            }
          }
          if (action === ASIDE_FINISH_ACTION.discard) {
            closeStreams(listen)
            listen = undefined
            yield* archiveAsideChat(true)
            return {
              state: ASIDE_LISTEN_STATE.off,
              session: sessionLinkOf(undefined),
              saved: false
            }
          }
          if (action === ASIDE_FINISH_ACTION.resume) {
            const apiKey = yield* requireApiKey()
            const target = listen
            const prevLanguages = target.languages
            if (languages !== undefined) {
              target.languages = languages
            }
            yield* Effect.tryPromise({
              try: () => openStreams(apiKey, target),
              catch: (cause) => {
                target.languages = prevLanguages
                closeStreams(target)
                return new AsideError({
                  reason: ASIDE_ERROR_REASON.upstream,
                  message: errorMessage(cause, "Could not resume listening.")
                })
              }
            })
            target.state = ASIDE_LISTEN_STATE.listening
            target.stoppedAtMs = undefined
            target.error = undefined
            return {
              state: ASIDE_LISTEN_STATE.listening,
              session: sessionLinkOf(undefined),
              saved: false
            }
          }

          const active = listen
          closeStreams(active)
          const main = yield* mainSpaceAndSession()
          const delta = active.transcript.peekDelta({ maxChars: 40_000 })
          const hasAnything = active.transcript.totalLines > 0 || asideChat !== undefined
          if (!hasAnything || main.sessionId === undefined) {
            listen = undefined
            yield* archiveAsideChat(false)
            return {
              state: ASIDE_LISTEN_STATE.off,
              session: sessionLinkOf(main.sessionId),
              saved: false
            }
          }

          const chat = yield* ensureAsideChat()
          const noteForTurn = chat.noteInjected ? undefined : active.note
          const summaryPrompt = formatAsideTurnMessage({
            note: noteForTurn,
            deltaText: delta.text,
            appLabel: undefined,
            prompt:
              "Summarize this entire session for the Main chat in 3 to 5 concise bullet points covering key points, decisions, and next actions. Plain text only, no preamble.",
            hasImage: false,
            hasTranscriptEver: active.transcript.totalLines > 0
          })
          const summary = yield* runAsideTurn({
            chat,
            message: summaryPrompt,
            image: undefined
          })
          chat.noteInjected = true
          active.transcript.advanceCursor(delta.entrySeq, delta.windowSeq)

          const header = active.note
            ? `Aside session notes (${active.note}):`
            : "Aside session notes:"
          yield* chatMessage
            .send({
              sessionId: main.sessionId,
              clientId: `aside:save:${randomUUID()}`,
              message: `${header}\n\n${summary}\n\nKeep these notes in context. Acknowledge briefly in one line unless I ask for follow-up.`,
              fromChat: { sessionId: chat.sessionId, sessionRef: chat.sessionRef }
            })
            .pipe(
              Effect.mapError(
                (err) =>
                  new AsideError({
                    reason: ASIDE_ERROR_REASON.upstream,
                    message: err.message
                  })
              )
            )
          listen = undefined
          yield* archiveAsideChat(false)
          return {
            state: ASIDE_LISTEN_STATE.off,
            session: sessionLinkOf(main.sessionId),
            saved: true
          }
        })

        const ask = Effect.fn("Aside.ask")(function* (
          input: AsideAskInput
        ): Effect.fn.Return<AsideAskResponse, AsideError> {
          const startedAt = now()
          const appLabel =
            [input.appName, input.windowTitle].filter(Boolean).join(" — ") || undefined
          if (listen !== undefined) {
            listen.transcript.recordWindow(input.appName, input.windowTitle, startedAt)
          }
          const hasTranscriptEver = (listen?.transcript.totalLines ?? 0) > 0
          const delta = listen?.transcript.peekDelta({ maxChars: 24_000 })
          const deltaText = delta?.text ?? ""
          const used: string[] = []
          if (deltaText !== "" || hasTranscriptEver) used.push("audio")
          if (input.image !== undefined) used.push("screen")
          if (listen?.note !== undefined) used.push("note")

          if (input.handoff) {
            const main = yield* mainSpaceAndSession()
            if (main.sessionId === undefined) {
              return yield* new AsideError({
                reason: ASIDE_ERROR_REASON.storage,
                message: "Could not find Main chat."
              })
            }
            const hasWarmContext = asideChat !== undefined || hasTranscriptEver
            if (hasWarmContext) {
              const chat = yield* ensureAsideChat()
              const noteForTurn = chat.noteInjected ? undefined : listen?.note
              const userGoal = input.prompt?.trim()
              const handoffInstruction = userGoal
                ? `Write a tight, self-contained handoff brief (3 to 6 lines) for the Main chat combining our context with this request: "${userGoal}". Plain text only, no preamble.`
                : "Write a tight, self-contained handoff brief (3 to 6 lines) for the Main chat summarizing our context and what needs follow-up. Plain text only, no preamble."
              const brief = yield* runAsideTurn({
                chat,
                message: formatAsideTurnMessage({
                  note: noteForTurn,
                  deltaText,
                  appLabel,
                  prompt: handoffInstruction,
                  hasImage: input.image !== undefined,
                  hasTranscriptEver
                }),
                image: input.image
              })
              chat.noteInjected = true
              if (listen !== undefined && delta !== undefined) {
                listen.transcript.advanceCursor(delta.entrySeq, delta.windowSeq)
              }
              yield* chatMessage
                .send({
                  sessionId: main.sessionId,
                  clientId: `aside:handoff:${randomUUID()}`,
                  message: brief,
                  ...(input.image === undefined ? {} : { images: [toChatImage(input.image)] }),
                  fromChat: { sessionId: chat.sessionId, sessionRef: chat.sessionRef }
                })
                .pipe(
                  Effect.mapError(
                    (err) =>
                      new AsideError({
                        reason: ASIDE_ERROR_REASON.upstream,
                        message: err.message
                      })
                  )
                )
              yield* archiveAsideChat(false)
              return {
                answer: "Continuing in Main.",
                session: sessionLinkOf(main.sessionId),
                used,
                jobs: [],
                latency_ms: now() - startedAt,
                handed_off: true
              }
            }

            const parts: string[] = []
            if (input.prompt?.trim()) parts.push(input.prompt.trim())
            if (appLabel !== undefined) parts.push(`[Window: ${appLabel}]`)
            const body = parts.join("\n\n") || "Help with what is on screen."
            yield* chatMessage
              .send({
                sessionId: main.sessionId,
                clientId: `aside:handoff:${randomUUID()}`,
                message: body,
                ...(input.image === undefined ? {} : { images: [toChatImage(input.image)] }),
                capture: "quick"
              })
              .pipe(
                Effect.mapError(
                  (err) =>
                    new AsideError({
                      reason: ASIDE_ERROR_REASON.upstream,
                      message: err.message
                    })
                )
              )
            return {
              answer: "Working on it in Main.",
              session: sessionLinkOf(main.sessionId),
              used,
              jobs: [],
              latency_ms: now() - startedAt,
              handed_off: true
            }
          }

          const chat = yield* ensureAsideChat()
          const noteForTurn = chat.noteInjected ? undefined : listen?.note
          const message = formatAsideTurnMessage({
            note: noteForTurn,
            deltaText,
            appLabel,
            prompt: input.prompt,
            hasImage: input.image !== undefined,
            hasTranscriptEver
          })
          const answer = yield* runAsideTurn({
            chat,
            message,
            image: input.image,
            streamDeltas: true
          })
          chat.noteInjected = true
          chat.lastUsedAtMs = now()
          if (listen !== undefined && delta !== undefined) {
            listen.transcript.advanceCursor(delta.entrySeq, delta.windowSeq)
          }
          const jobs = yield* activeJobs()
          return {
            answer,
            session: sessionLinkOf(chat.sessionId),
            used,
            jobs,
            latency_ms: now() - startedAt,
            handed_off: false
          }
        })

        const voiceAsk = Effect.fn("Aside.voiceAsk")(function* (
          input: AsideVoiceAskInput
        ): Effect.fn.Return<AsideAskResponse, AsideError> {
          const apiKey = yield* requireApiKey()
          const pcm24k = decodePcm24k(input.pcmBase64, input.sampleRate)
          const spoken = yield* Effect.tryPromise({
            try: () => transcribeOnce({ apiKey, pcm24k, languages: input.languages }),
            catch: (cause) =>
              new AsideError({
                reason: ASIDE_ERROR_REASON.upstream,
                message: errorMessage(cause, "Could not transcribe voice ask.")
              })
          })
          return yield* ask({
            prompt: spoken || undefined,
            image: input.image,
            appName: input.appName,
            windowTitle: input.windowTitle,
            handoff: input.handoff
          })
        })

        const handoff = Effect.fn("Aside.handoff")(function* (
          prompt: string | undefined
        ): Effect.fn.Return<AsideAskResponse, AsideError> {
          return yield* ask({
            prompt,
            image: undefined,
            appName: undefined,
            windowTitle: undefined,
            handoff: true
          })
        })

        const reset = Effect.fn("Aside.reset")(function* (): Effect.fn.Return<void> {
          yield* archiveAsideChat(true)
        })

        return AsideService.of({
          status: buildStatus,
          events: eventStream,
          setApiKey,
          clearApiKey,
          startListen,
          pushAudio,
          stopListen,
          finishListen,
          startHold,
          pushHoldAudio,
          commitHold,
          cancelHold,
          ask,
          voiceAsk,
          handoff,
          reset
        })
      })
    )
  }
}
