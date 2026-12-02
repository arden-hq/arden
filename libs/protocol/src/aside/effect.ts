import { Schema } from "effect"

export const AsideAudioModeSchema = Schema.Literals(["mic", "both"] as const)
export const AsideChannelSchema = Schema.Literals(["me", "them"] as const)
export const AsideListenStateSchema = Schema.Literals(["off", "listening", "stopped"] as const)
export const AsideFinishActionSchema = Schema.Literals(["save", "resume", "discard"] as const)
export const AsideLanguagesSchema = Schema.Array(
  Schema.Trim.check(Schema.isMinLength(2), Schema.isMaxLength(16))
)

export const AsideImageFieldSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("none") }),
  Schema.Struct({
    kind: Schema.Literal("image"),
    media_type: Schema.Literals(["image/jpeg", "image/png"] as const),
    data: Schema.NonEmptyString
  })
])

export const AsideSessionLinkSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("none") }),
  Schema.Struct({ kind: Schema.Literal("session"), session_id: Schema.NonEmptyString })
])

export const AsideStatusSchema = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("off"),
    has_api_key: Schema.Boolean,
    has_session: Schema.Boolean,
    jobs: Schema.Array(Schema.String)
  }),
  Schema.Struct({
    state: Schema.Literals(["listening", "stopped"] as const),
    mode: AsideAudioModeSchema,
    note: Schema.String,
    has_api_key: Schema.Boolean,
    has_session: Schema.Boolean,
    jobs: Schema.Array(Schema.String),
    me_lines: Schema.Number,
    them_lines: Schema.Number,
    started_at: Schema.Number,
    duration_sec: Schema.Number,
    error: Schema.String
  })
])

export const AsideKeyRequestSchema = Schema.Struct({
  api_key: Schema.NonEmptyString
})

export const AsideAckSchema = Schema.Struct({
  ok: Schema.Literal(true)
})

export const AsideStartRequestSchema = Schema.Struct({
  mode: AsideAudioModeSchema,
  note: Schema.String,
  languages: AsideLanguagesSchema
})

export const AsideHoldStartRequestSchema = Schema.Struct({
  languages: AsideLanguagesSchema
})

export const AsideAudioChunkRequestSchema = Schema.Struct({
  channel: AsideChannelSchema,
  pcm_base64: Schema.NonEmptyString,
  sample_rate: Schema.Literals([16000, 24000] as const),
  app_name: Schema.String,
  window_title: Schema.String
})

export const AsideAudioChunkResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  active: Schema.Boolean,
  prob: Schema.Number
})

export const AsideHoldAudioRequestSchema = Schema.Struct({
  pcm_base64: Schema.NonEmptyString,
  sample_rate: Schema.Literals([16000, 24000] as const)
})

export const AsideHoldCommitRequestSchema = Schema.Struct({
  image: AsideImageFieldSchema,
  app_name: Schema.String,
  window_title: Schema.String,
  handoff: Schema.Boolean
})

export const AsideStopResponseSchema = Schema.Struct({
  state: Schema.Literal("stopped"),
  lines: Schema.Number,
  duration_sec: Schema.Number
})

export const AsideFinishRequestSchema = Schema.Struct({
  action: AsideFinishActionSchema,
  languages: AsideLanguagesSchema
})

export const AsideFinishResponseSchema = Schema.Struct({
  state: AsideListenStateSchema,
  session: AsideSessionLinkSchema,
  saved: Schema.Boolean
})

export const AsideAskRequestSchema = Schema.Struct({
  prompt: Schema.String,
  image: AsideImageFieldSchema,
  app_name: Schema.String,
  window_title: Schema.String,
  handoff: Schema.Boolean
})

export const AsideVoiceAskRequestSchema = Schema.Struct({
  pcm_base64: Schema.NonEmptyString,
  sample_rate: Schema.Literals([16000, 24000] as const),
  image: AsideImageFieldSchema,
  app_name: Schema.String,
  window_title: Schema.String,
  handoff: Schema.Boolean,
  languages: AsideLanguagesSchema
})

export const AsideHandoffRequestSchema = Schema.Struct({
  prompt: Schema.String
})

export const AsideAskResponseSchema = Schema.Struct({
  answer: Schema.String,
  session: AsideSessionLinkSchema,
  used: Schema.Array(Schema.String),
  jobs: Schema.Array(Schema.String),
  latency_ms: Schema.Number,
  handed_off: Schema.Boolean
})
