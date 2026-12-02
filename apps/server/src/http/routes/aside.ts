import { ASIDE_IMAGE_KIND, type AsideImageData } from "@arden-hq/protocol/aside"
import {
  AsideAckSchema,
  AsideAskRequestSchema,
  AsideAskResponseSchema,
  AsideAudioChunkRequestSchema,
  AsideAudioChunkResponseSchema,
  AsideFinishRequestSchema,
  AsideFinishResponseSchema,
  AsideHandoffRequestSchema,
  AsideHoldAudioRequestSchema,
  AsideHoldCommitRequestSchema,
  AsideHoldStartRequestSchema,
  AsideKeyRequestSchema,
  AsideStartRequestSchema,
  AsideStatusSchema,
  AsideStopResponseSchema,
  AsideVoiceAskRequestSchema
} from "@arden-hq/protocol/effect/aside"
import { Effect, Schedule, Stream } from "effect"
import type { Event as SseEvent } from "effect/unstable/encoding/Sse"
import { ASIDE_ERROR_REASON, AsideService, type AsideError } from "../../aside/service.js"
import { badRequest, conflict, httpError, internalError, serviceUnavailable } from "../errors.js"
import { defineRoutes, RawResponse, sseResponse } from "../route.js"

const mapAsideError = (error: AsideError) => {
  switch (error.reason) {
    case ASIDE_ERROR_REASON.missing_key:
      return httpError(400, { detail: error.message })
    case ASIDE_ERROR_REASON.invalid_state:
      return conflict({ detail: error.message })
    case ASIDE_ERROR_REASON.upstream:
      return serviceUnavailable({ detail: error.message })
    case ASIDE_ERROR_REASON.storage:
      return internalError(error)
  }
}

const imageFromField = (
  field: typeof AsideAskRequestSchema.Type.image
): AsideImageData | undefined =>
  field.kind === ASIDE_IMAGE_KIND.image
    ? { media_type: field.media_type, data: field.data }
    : undefined

const nonEmpty = (text: string): string | undefined => {
  const trimmed = text.trim()
  return trimmed === "" ? undefined : trimmed
}

const mapAskResponse = (res: {
  readonly answer: string
  readonly session: typeof AsideAskResponseSchema.Type.session
  readonly used: readonly string[]
  readonly jobs: readonly string[]
  readonly latency_ms: number
  readonly handed_off: boolean
}) => ({
  answer: res.answer,
  session: res.session,
  used: [...res.used],
  jobs: [...res.jobs],
  latency_ms: res.latency_ms,
  handed_off: res.handed_off
})

export const asideRoutes = defineRoutes(
  Effect.gen(function* () {
    const aside = yield* AsideService
    return { aside }
  }),
  (r) => [
    r.get("/aside/status", { success: AsideStatusSchema }, (_req, { aside }) =>
      aside.status().pipe(
        Effect.map((status) => ({
          ...status,
          jobs: [...status.jobs]
        }))
      )
    ),
    r.get("/aside/events", { success: RawResponse }, (_req, { aside }) =>
      Effect.sync(() => {
        const live = aside.events().pipe(
          Stream.map((ev): SseEvent => ({
            _tag: "Event",
            id: undefined,
            event: "aside",
            data: JSON.stringify(ev)
          }))
        )
        const keepalive = Stream.fromSchedule(Schedule.spaced("15 seconds")).pipe(
          Stream.map((): SseEvent => ({
            _tag: "Event",
            id: undefined,
            event: "keepalive",
            data: "{}"
          }))
        )
        return sseResponse(Stream.merge(live, keepalive))
      })
    ),
    r.put(
      "/aside/key",
      { success: AsideAckSchema, payload: AsideKeyRequestSchema },
      ({ payload }, { aside }) =>
        aside
          .setApiKey(payload.api_key)
          .pipe(Effect.as({ ok: true as const }), Effect.mapError(mapAsideError))
    ),
    r.delete("/aside/key", { success: AsideAckSchema }, (_req, { aside }) =>
      aside.clearApiKey().pipe(Effect.as({ ok: true as const }), Effect.mapError(mapAsideError))
    ),
    r.post(
      "/aside/listen/start",
      { success: AsideStatusSchema, payload: AsideStartRequestSchema },
      ({ payload }, { aside }) =>
        aside
          .startListen({
            mode: payload.mode,
            note: nonEmpty(payload.note),
            languages: payload.languages
          })
          .pipe(
            Effect.map((status) => ({
              ...status,
              jobs: [...status.jobs]
            })),
            Effect.mapError(mapAsideError)
          )
    ),
    r.post(
      "/aside/listen/audio",
      { success: AsideAudioChunkResponseSchema, payload: AsideAudioChunkRequestSchema },
      ({ payload }, { aside }) =>
        aside
          .pushAudio({
            channel: payload.channel,
            pcmBase64: payload.pcm_base64,
            sampleRate: payload.sample_rate,
            appName: nonEmpty(payload.app_name),
            windowTitle: nonEmpty(payload.window_title)
          })
          .pipe(
            Effect.map((res) => ({ ok: true as const, active: res.active, prob: res.prob })),
            Effect.mapError(mapAsideError)
          )
    ),
    r.post("/aside/listen/stop", { success: AsideStopResponseSchema }, (_req, { aside }) =>
      aside.stopListen().pipe(Effect.mapError(mapAsideError))
    ),
    r.post(
      "/aside/listen/finish",
      { success: AsideFinishResponseSchema, payload: AsideFinishRequestSchema },
      ({ payload }, { aside }) =>
        aside.finishListen(payload.action, payload.languages).pipe(Effect.mapError(mapAsideError))
    ),
    r.post(
      "/aside/hold/start",
      { success: AsideAckSchema, payload: AsideHoldStartRequestSchema },
      ({ payload }, { aside }) =>
        aside
          .startHold({ languages: payload.languages })
          .pipe(Effect.as({ ok: true as const }), Effect.mapError(mapAsideError))
    ),
    r.post(
      "/aside/hold/audio",
      { success: AsideAudioChunkResponseSchema, payload: AsideHoldAudioRequestSchema },
      ({ payload }, { aside }) =>
        aside
          .pushHoldAudio({
            pcmBase64: payload.pcm_base64,
            sampleRate: payload.sample_rate
          })
          .pipe(
            Effect.map((res) => ({ ok: true as const, active: res.active, prob: res.prob })),
            Effect.mapError(mapAsideError)
          )
    ),
    r.post(
      "/aside/hold/commit",
      { success: AsideAskResponseSchema, payload: AsideHoldCommitRequestSchema },
      ({ payload }, { aside }) =>
        aside
          .commitHold({
            image: imageFromField(payload.image),
            appName: nonEmpty(payload.app_name),
            windowTitle: nonEmpty(payload.window_title),
            handoff: payload.handoff
          })
          .pipe(Effect.map(mapAskResponse), Effect.mapError(mapAsideError))
    ),
    r.post("/aside/hold/cancel", { success: AsideAckSchema }, (_req, { aside }) =>
      aside.cancelHold().pipe(Effect.as({ ok: true as const }))
    ),
    r.post(
      "/aside/ask",
      { success: AsideAskResponseSchema, payload: AsideAskRequestSchema },
      ({ payload }, { aside }) => {
        if (payload.prompt.length > 8_000) {
          return Effect.fail(badRequest())
        }
        return aside
          .ask({
            prompt: nonEmpty(payload.prompt),
            image: imageFromField(payload.image),
            appName: nonEmpty(payload.app_name),
            windowTitle: nonEmpty(payload.window_title),
            handoff: payload.handoff
          })
          .pipe(Effect.map(mapAskResponse), Effect.mapError(mapAsideError))
      }
    ),
    r.post(
      "/aside/voice-ask",
      { success: AsideAskResponseSchema, payload: AsideVoiceAskRequestSchema },
      ({ payload }, { aside }) =>
        aside
          .voiceAsk({
            pcmBase64: payload.pcm_base64,
            sampleRate: payload.sample_rate,
            image: imageFromField(payload.image),
            appName: nonEmpty(payload.app_name),
            windowTitle: nonEmpty(payload.window_title),
            handoff: payload.handoff,
            languages: payload.languages
          })
          .pipe(Effect.map(mapAskResponse), Effect.mapError(mapAsideError))
    ),
    r.post(
      "/aside/handoff",
      { success: AsideAskResponseSchema, payload: AsideHandoffRequestSchema },
      ({ payload }, { aside }) =>
        aside
          .handoff(nonEmpty(payload.prompt))
          .pipe(Effect.map(mapAskResponse), Effect.mapError(mapAsideError))
    ),
    r.post("/aside/reset", { success: AsideAckSchema }, (_req, { aside }) =>
      aside.reset().pipe(Effect.as({ ok: true as const }))
    )
  ]
)
