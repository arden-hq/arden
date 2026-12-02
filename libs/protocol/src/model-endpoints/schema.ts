import { isWebProtocol } from "@arden-hq/std/url"
import { Effect, Schema } from "effect"
import { strict } from "../common/boundary.js"
import type { Mapped } from "../common/json.js"
import { IsoDateTimeStringSchema, NonNegativeIntSchema, withExtras } from "../common/schema.js"

export const MODEL_ENDPOINT_KIND = { search: "search" } as const
export const MODEL_ENDPOINT_FORMAT = {
  openaiEmbeddings: "openai-embeddings",
  geminiEmbeddings: "gemini-embeddings"
} as const
export const MODEL_ENDPOINT_INPUT = { text: "text", textImage: "text+image" } as const
export const MODEL_ENDPOINT_AUTH = {
  bearer: "bearer",
  header: "header",
  keep: "keep",
  provider: "provider"
} as const
export const MODEL_ENDPOINT_SOURCE = { provider: "provider", custom: "custom" } as const
export const MODEL_ENDPOINT_RESULT = {
  works: "works",
  saved: "saved",
  keyRefused: "key_refused",
  wrongFormat: "wrong_format",
  unreachable: "unreachable",
  addressRefused: "address_refused",
  noToolCalls: "no_tool_calls",
  windowTooSmall: "window_too_small",
  windowUnknown: "window_unknown",
  modelMissing: "model_missing",
  noModel: "no_model",
  modelTaken: "model_taken"
} as const
export const MODEL_ENDPOINT_HEALTH = { works: "works", failing: "failing" } as const
export const MODEL_ENDPOINT_SLOT = { unset: "unset", saved: "saved" } as const
export const CHAT_ENDPOINT_SERVICE = {
  openai: "openai",
  anthropic: "anthropic",
  gemini: "gemini",
  openrouter: "openrouter",
  llamaCpp: "llama.cpp",
  custom: "custom"
} as const
export const PROVIDER_CAPABILITY = {
  chat: "chat",
  embeddings: "embeddings",
  dictation: "dictation",
  liveTranscription: "live_transcription"
} as const
export const CHAT_ENDPOINT_AUTH = { none: "none", bearer: "bearer", keep: "keep" } as const
export const CHAT_ENDPOINT_MIN_WINDOW = 32_768
export const SEARCH_ENDPOINT_MODEL_ID = "search-endpoint"

const BaseUrlSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(2_048),
  Schema.makeFilter((value) => {
    try {
      const url = new URL(value)
      return isWebProtocol(url.protocol) ? undefined : "must be an http or https address"
    } catch {
      return "must be an address"
    }
  })
)

const ModelNameSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(512))
const SecretSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(8_192))
const HeaderNameSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.makeFilter((name) => {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u.test(name)) return "must be a header name"
    return ["content-type", "content-length", "host"].includes(name.toLowerCase())
      ? "must not be a header Arden sets"
      : undefined
  })
)
const RESERVED_CHAT_ENDPOINT_ID = "check"
const MessageSchema = Schema.String.check(Schema.isMaxLength(4_096))

export const ModelEndpointKindSchema = Schema.Literals(Object.values(MODEL_ENDPOINT_KIND))

export const ChatEndpointIdSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/u),
  Schema.makeFilter((id) => (id === RESERVED_CHAT_ENDPOINT_ID ? "must not be check" : undefined))
)

const FormatSchema = Schema.Literals(Object.values(MODEL_ENDPOINT_FORMAT))
const InputSchema = Schema.Literals(Object.values(MODEL_ENDPOINT_INPUT))
const FailureReasonSchema = Schema.Literals([
  MODEL_ENDPOINT_RESULT.keyRefused,
  MODEL_ENDPOINT_RESULT.wrongFormat,
  MODEL_ENDPOINT_RESULT.unreachable
])
const RuntimeFailureSchema = Schema.Literals([
  MODEL_ENDPOINT_RESULT.keyRefused,
  MODEL_ENDPOINT_RESULT.unreachable
])

const AuthInputWireSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MODEL_ENDPOINT_AUTH.bearer), api_key: SecretSchema }),
  Schema.Struct({
    kind: Schema.Literal(MODEL_ENDPOINT_AUTH.header),
    name: HeaderNameSchema,
    value: SecretSchema
  }),
  Schema.Struct({ kind: Schema.Literal(MODEL_ENDPOINT_AUTH.keep) })
])

export const ModelEndpointDraftRequestSchema = Schema.Union([
  Schema.Struct({
    source: Schema.Literal(MODEL_ENDPOINT_SOURCE.provider),
    provider_id: ChatEndpointIdSchema,
    model: ModelNameSchema
  }),
  Schema.Struct({
    source: Schema.Literal(MODEL_ENDPOINT_SOURCE.custom),
    base_url: BaseUrlSchema,
    format: FormatSchema,
    model: ModelNameSchema,
    input: InputSchema,
    auth: AuthInputWireSchema
  })
])

const HealthWireSchema = Schema.Union([
  Schema.Struct({ state: Schema.Literal(MODEL_ENDPOINT_HEALTH.works) }),
  Schema.Struct({
    state: Schema.Literal(MODEL_ENDPOINT_HEALTH.failing),
    reason: RuntimeFailureSchema,
    since: IsoDateTimeStringSchema,
    message: MessageSchema
  })
])

const AuthInfoSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MODEL_ENDPOINT_AUTH.bearer) }),
  Schema.Struct({ kind: Schema.Literal(MODEL_ENDPOINT_AUTH.header), name: HeaderNameSchema }),
  Schema.Struct({
    kind: Schema.Literal(MODEL_ENDPOINT_AUTH.provider),
    provider_id: ChatEndpointIdSchema
  })
])

const EndpointWireSchema = withExtras({
  kind: ModelEndpointKindSchema,
  base_url: BaseUrlSchema,
  format: FormatSchema,
  model: ModelNameSchema,
  input: InputSchema,
  auth: AuthInfoSchema,
  health: HealthWireSchema
})

const ChatServiceSchema = Schema.Literals(Object.values(CHAT_ENDPOINT_SERVICE))
const ProviderCapabilitySchema = Schema.Literals(Object.values(PROVIDER_CAPABILITY))
const ChatAuthInputWireSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CHAT_ENDPOINT_AUTH.none) }),
  Schema.Struct({ kind: Schema.Literal(CHAT_ENDPOINT_AUTH.bearer), api_key: SecretSchema }),
  Schema.Struct({ kind: Schema.Literal(CHAT_ENDPOINT_AUTH.keep) })
])

const UniqueModelsSchema = Schema.Array(ModelNameSchema).check(
  Schema.makeFilter((models) =>
    new Set(models).size === models.length ? undefined : "must not name a model twice"
  )
)

const NamedModelsSchema = Schema.Array(ModelNameSchema).check(
  Schema.isMinLength(1),
  Schema.makeFilter((models) =>
    new Set(models).size === models.length ? undefined : "must not name a model twice"
  )
)

export const ChatEndpointDraftRequestSchema = Schema.Union([
  Schema.Struct({
    service: Schema.Literal(CHAT_ENDPOINT_SERVICE.llamaCpp),
    base_url: BaseUrlSchema,
    auth: ChatAuthInputWireSchema
  }),
  Schema.Struct({
    service: Schema.Literals([
      CHAT_ENDPOINT_SERVICE.openai,
      CHAT_ENDPOINT_SERVICE.anthropic,
      CHAT_ENDPOINT_SERVICE.gemini
    ]),
    base_url: BaseUrlSchema,
    models: UniqueModelsSchema,
    auth: ChatAuthInputWireSchema
  }),
  Schema.Struct({
    service: Schema.Literals([CHAT_ENDPOINT_SERVICE.openrouter, CHAT_ENDPOINT_SERVICE.custom]),
    base_url: BaseUrlSchema,
    models: NamedModelsSchema,
    auth: ChatAuthInputWireSchema
  })
])

const PositiveIntSchema = Schema.Int.check(Schema.isGreaterThan(0))

const ChatModelWireSchema = withExtras({
  id: ModelNameSchema,
  context_window: PositiveIntSchema,
  image_input: Schema.Boolean
})

const ChatSkipWireSchema = Schema.Union([
  Schema.Struct({
    id: ModelNameSchema,
    reason: Schema.Literals([
      MODEL_ENDPOINT_RESULT.noToolCalls,
      MODEL_ENDPOINT_RESULT.windowUnknown,
      MODEL_ENDPOINT_RESULT.modelTaken,
      MODEL_ENDPOINT_RESULT.wrongFormat
    ])
  }),
  Schema.Struct({
    id: ModelNameSchema,
    reason: Schema.Literal(MODEL_ENDPOINT_RESULT.windowTooSmall),
    window: PositiveIntSchema
  })
])

const ChatEndpointWireSchema = withExtras({
  kind: Schema.Literal("chat"),
  id: ChatEndpointIdSchema,
  service: ChatServiceSchema,
  base_url: BaseUrlSchema,
  host: ModelNameSchema,
  group: ModelNameSchema,
  capabilities: Schema.Array(ProviderCapabilitySchema),
  auth: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(CHAT_ENDPOINT_AUTH.none) }),
    Schema.Struct({ kind: Schema.Literal(CHAT_ENDPOINT_AUTH.bearer) })
  ]),
  models: Schema.Array(ChatModelWireSchema),
  skipped: Schema.Array(ChatSkipWireSchema),
  health: HealthWireSchema
})

const EndpointSlotWireSchema = Schema.Union([
  Schema.Struct({ state: Schema.Literal(MODEL_ENDPOINT_SLOT.unset) }),
  Schema.Struct({ state: Schema.Literal(MODEL_ENDPOINT_SLOT.saved), endpoint: EndpointWireSchema })
])

export const ModelEndpointsResponseSchema = withExtras({
  search: EndpointSlotWireSchema,
  chat: Schema.Array(ChatEndpointWireSchema)
})

const FailureWireSchema = Schema.Struct({ result: FailureReasonSchema, message: MessageSchema })

export const ModelEndpointCheckResponseSchema = Schema.Union([
  Schema.Struct({
    result: Schema.Literal(MODEL_ENDPOINT_RESULT.works),
    input: InputSchema,
    ms: NonNegativeIntSchema
  }),
  FailureWireSchema
])

export const ModelEndpointSaveResponseSchema = Schema.Union([
  Schema.Struct({
    result: Schema.Literal(MODEL_ENDPOINT_RESULT.saved),
    endpoint: EndpointWireSchema
  }),
  FailureWireSchema
])

const ChatFailureWireSchema = Schema.Union([
  FailureWireSchema,
  Schema.Struct({
    result: Schema.Literal(MODEL_ENDPOINT_RESULT.addressRefused),
    issue: Schema.Literals(["invalid", "credentials", "fragment", "query", "insecure"] as const),
    message: MessageSchema
  }),
  Schema.Struct({
    result: Schema.Literals([
      MODEL_ENDPOINT_RESULT.noToolCalls,
      MODEL_ENDPOINT_RESULT.windowUnknown,
      MODEL_ENDPOINT_RESULT.modelTaken
    ]),
    model: ModelNameSchema,
    message: MessageSchema
  }),
  Schema.Struct({
    result: Schema.Literal(MODEL_ENDPOINT_RESULT.windowTooSmall),
    model: ModelNameSchema,
    window: PositiveIntSchema,
    needed: PositiveIntSchema,
    message: MessageSchema
  }),
  Schema.Struct({
    result: Schema.Literal(MODEL_ENDPOINT_RESULT.modelMissing),
    model: ModelNameSchema,
    message: MessageSchema
  }),
  Schema.Struct({ result: Schema.Literal(MODEL_ENDPOINT_RESULT.noModel), message: MessageSchema })
])

export const ChatEndpointCheckResponseSchema = Schema.Union([
  Schema.Struct({
    result: Schema.Literal(MODEL_ENDPOINT_RESULT.works),
    host: ModelNameSchema,
    group: ModelNameSchema,
    models: Schema.Array(ChatModelWireSchema),
    skipped: Schema.Array(ChatSkipWireSchema),
    ms: NonNegativeIntSchema
  }),
  ChatFailureWireSchema
])

export const ChatEndpointSaveResponseSchema = Schema.Union([
  Schema.Struct({
    result: Schema.Literal(MODEL_ENDPOINT_RESULT.saved),
    endpoint: ChatEndpointWireSchema
  }),
  ChatFailureWireSchema
])

export type ModelEndpointKind = typeof ModelEndpointKindSchema.Type
export type ModelEndpointCheck = typeof ModelEndpointCheckResponseSchema.Type
export type ChatEndpointService = typeof ChatServiceSchema.Type
export type ProviderCapability = typeof ProviderCapabilitySchema.Type
export type ChatEndpointSkip = typeof ChatSkipWireSchema.Type
export type ChatEndpointCheckFailure = typeof ChatFailureWireSchema.Type

type DraftWire = typeof ModelEndpointDraftRequestSchema.Type
type CustomDraftWire = Extract<DraftWire, { readonly source: typeof MODEL_ENDPOINT_SOURCE.custom }>
type EndpointWire = typeof EndpointWireSchema.Type
type ChatDraftWire = typeof ChatEndpointDraftRequestSchema.Type
type ChatEndpointWire = typeof ChatEndpointWireSchema.Type
type EndpointSlotWire = typeof EndpointSlotWireSchema.Type
type ChatModelWire = typeof ChatModelWireSchema.Type

const authFromWire = (auth: CustomDraftWire["auth"]) => {
  switch (auth.kind) {
    case MODEL_ENDPOINT_AUTH.bearer:
      return { kind: MODEL_ENDPOINT_AUTH.bearer, apiKey: auth.api_key }
    case MODEL_ENDPOINT_AUTH.header:
      return { kind: MODEL_ENDPOINT_AUTH.header, name: auth.name, value: auth.value }
    case MODEL_ENDPOINT_AUTH.keep:
      return { kind: MODEL_ENDPOINT_AUTH.keep }
  }
}

const draftFromWire = (wire: DraftWire) =>
  wire.source === MODEL_ENDPOINT_SOURCE.provider
    ? {
        source: wire.source,
        providerId: wire.provider_id,
        model: wire.model
      }
    : {
        source: wire.source,
        baseUrl: wire.base_url,
        format: wire.format,
        model: wire.model,
        input: wire.input,
        auth: authFromWire(wire.auth)
      }

const chatAuthInputFromWire = (auth: ChatDraftWire["auth"]) =>
  auth.kind === CHAT_ENDPOINT_AUTH.bearer
    ? { kind: CHAT_ENDPOINT_AUTH.bearer, apiKey: auth.api_key }
    : auth

const chatDraftFromWire = (wire: ChatDraftWire) =>
  wire.service === CHAT_ENDPOINT_SERVICE.llamaCpp
    ? { service: wire.service, baseUrl: wire.base_url, auth: chatAuthInputFromWire(wire.auth) }
    : {
        service: wire.service,
        baseUrl: wire.base_url,
        models: wire.models,
        auth: chatAuthInputFromWire(wire.auth)
      }

const endpointAuthFromWire = (auth: EndpointWire["auth"]) =>
  auth.kind === MODEL_ENDPOINT_AUTH.provider
    ? { kind: MODEL_ENDPOINT_AUTH.provider, providerId: auth.provider_id }
    : auth

const endpointAuthToWire = (auth: ReturnType<typeof endpointAuthFromWire>): EndpointWire["auth"] =>
  auth.kind === MODEL_ENDPOINT_AUTH.provider
    ? { kind: MODEL_ENDPOINT_AUTH.provider, provider_id: auth.providerId }
    : auth

const endpointFromWire = (wire: EndpointWire) => ({
  kind: wire.kind,
  baseUrl: wire.base_url,
  format: wire.format,
  model: wire.model,
  input: wire.input,
  auth: endpointAuthFromWire(wire.auth),
  health: wire.health
})

const chatModelFromWire = (wire: ChatModelWire) => ({
  id: wire.id,
  contextWindow: wire.context_window,
  imageInput: wire.image_input
})

const chatEndpointFromWire = (wire: ChatEndpointWire) => ({
  kind: "chat" as const,
  id: wire.id,
  service: wire.service,
  baseUrl: wire.base_url,
  host: wire.host,
  group: wire.group,
  capabilities: wire.capabilities,
  auth: wire.auth,
  models: wire.models.map(chatModelFromWire),
  skipped: wire.skipped,
  health: wire.health
})

const slotFromWire = (wire: EndpointSlotWire) =>
  wire.state === MODEL_ENDPOINT_SLOT.saved
    ? { state: wire.state, endpoint: endpointFromWire(wire.endpoint) }
    : wire

const mapModelEndpointsValue = (wire: typeof ModelEndpointsResponseSchema.Type) => ({
  search: slotFromWire(wire.search),
  chat: wire.chat.map(chatEndpointFromWire)
})

const mapChatEndpointCheckValue = (wire: typeof ChatEndpointCheckResponseSchema.Type) =>
  wire.result === MODEL_ENDPOINT_RESULT.works
    ? { ...wire, models: wire.models.map(chatModelFromWire) }
    : wire

const mapChatEndpointSaveValue = (wire: typeof ChatEndpointSaveResponseSchema.Type) =>
  wire.result === MODEL_ENDPOINT_RESULT.saved
    ? { result: MODEL_ENDPOINT_RESULT.saved, endpoint: chatEndpointFromWire(wire.endpoint) }
    : wire

const mapModelEndpointSaveValue = (wire: typeof ModelEndpointSaveResponseSchema.Type) =>
  wire.result === MODEL_ENDPOINT_RESULT.saved
    ? { result: MODEL_ENDPOINT_RESULT.saved, endpoint: endpointFromWire(wire.endpoint) }
    : wire
export type ModelEndpointDraft = Mapped<typeof draftFromWire>
export type ModelEndpoint = Mapped<typeof endpointFromWire>
export type ModelEndpointSlot = Mapped<typeof slotFromWire>
export type ChatEndpointDraft = Mapped<typeof chatDraftFromWire>
export type ChatEndpointModel = Mapped<typeof chatModelFromWire>
export type ChatModelEndpoint = Mapped<typeof chatEndpointFromWire>
export type ModelEndpoints = Mapped<typeof mapModelEndpointsValue>
export type ChatEndpointCheck = Mapped<typeof mapChatEndpointCheckValue>
export type ChatEndpointSaveResult = Mapped<typeof mapChatEndpointSaveValue>
export type ModelEndpointSaveResult = Mapped<typeof mapModelEndpointSaveValue>

export const decodeModelEndpointDraftEffect = (
  value: unknown
): Effect.Effect<ModelEndpointDraft, Schema.SchemaError, never> =>
  Schema.decodeUnknownEffect(ModelEndpointDraftRequestSchema)(value, strict).pipe(
    Effect.map(draftFromWire)
  )

export const decodeChatEndpointDraftEffect = (
  value: unknown
): Effect.Effect<ChatEndpointDraft, Schema.SchemaError, never> =>
  Schema.decodeUnknownEffect(ChatEndpointDraftRequestSchema)(value, strict).pipe(
    Effect.map(chatDraftFromWire)
  )

const endpointResponse = (endpoint: ModelEndpoint): EndpointWire => ({
  kind: endpoint.kind,
  base_url: endpoint.baseUrl,
  format: endpoint.format,
  model: endpoint.model,
  input: endpoint.input,
  auth: endpointAuthToWire(endpoint.auth),
  health: endpoint.health
})

const chatModelResponse = (model: ChatEndpointModel): ChatModelWire => ({
  id: model.id,
  context_window: model.contextWindow,
  image_input: model.imageInput
})

const chatEndpointResponse = (endpoint: ChatModelEndpoint): ChatEndpointWire => ({
  kind: endpoint.kind,
  id: endpoint.id,
  service: endpoint.service,
  base_url: endpoint.baseUrl,
  host: endpoint.host,
  group: endpoint.group,
  capabilities: endpoint.capabilities,
  auth: endpoint.auth,
  models: endpoint.models.map(chatModelResponse),
  skipped: endpoint.skipped,
  health: endpoint.health
})

const slotResponse = (slot: ModelEndpointSlot): EndpointSlotWire =>
  slot.state === MODEL_ENDPOINT_SLOT.saved
    ? { state: slot.state, endpoint: endpointResponse(slot.endpoint) }
    : slot

export const mapModelEndpoints = (wire: typeof ModelEndpointsResponseSchema.Type): ModelEndpoints =>
  mapModelEndpointsValue(wire)

export const modelEndpointsResponse = (
  endpoints: ModelEndpoints
): typeof ModelEndpointsResponseSchema.Type => ({
  search: slotResponse(endpoints.search),
  chat: endpoints.chat.map(chatEndpointResponse)
})

export const mapChatEndpointCheck = (
  wire: typeof ChatEndpointCheckResponseSchema.Type
): ChatEndpointCheck => mapChatEndpointCheckValue(wire)

export const chatEndpointCheckResponse = (
  check: ChatEndpointCheck
): typeof ChatEndpointCheckResponseSchema.Type =>
  check.result === MODEL_ENDPOINT_RESULT.works
    ? { ...check, models: check.models.map(chatModelResponse) }
    : check

export const mapChatEndpointSave = (
  wire: typeof ChatEndpointSaveResponseSchema.Type
): ChatEndpointSaveResult => mapChatEndpointSaveValue(wire)

export const chatEndpointSaveResponse = (
  result: ChatEndpointSaveResult
): typeof ChatEndpointSaveResponseSchema.Type =>
  result.result === MODEL_ENDPOINT_RESULT.saved
    ? { result: MODEL_ENDPOINT_RESULT.saved, endpoint: chatEndpointResponse(result.endpoint) }
    : result

export const mapModelEndpointSave = (
  wire: typeof ModelEndpointSaveResponseSchema.Type
): ModelEndpointSaveResult => mapModelEndpointSaveValue(wire)

export const modelEndpointSaveResponse = (
  result: ModelEndpointSaveResult
): typeof ModelEndpointSaveResponseSchema.Type =>
  result.result === MODEL_ENDPOINT_RESULT.saved
    ? { result: MODEL_ENDPOINT_RESULT.saved, endpoint: endpointResponse(result.endpoint) }
    : result
