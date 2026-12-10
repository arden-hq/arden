import { LocalModelsStatusSchema } from "@arden-hq/protocol/effect/local-models"
import {
  chatEndpointCheckResponse,
  ChatEndpointCheckResponseSchema,
  ChatEndpointDraftRequestSchema,
  ChatEndpointIdSchema,
  ChatEndpointSaveResponseSchema,
  chatEndpointSaveResponse,
  decodeChatEndpointDraftEffect,
  ModelEndpointsResponseSchema,
  modelEndpointsResponse
} from "@arden-hq/protocol/effect/model-endpoints"
import {
  ModelCatalogResponseSchema,
  modelSlotOf,
  reasoningOf,
  serviceTierOf,
  TRANSCRIBE_ENGINE,
  TranscribeInputSchema,
  TranscribeResponseSchema,
  type ModelSettingsResponseSchema
} from "@arden-hq/protocol/effect/models"
import type { ModelCatalog as CatalogListing } from "@arden-hq/protocol/models"
import { Effect, Schema } from "effect"
import { LocalModels } from "../../local-models/service.js"
import { ModelCatalog } from "../../models/catalog.js"
import { ModelEndpoints, type ModelEndpointsError } from "../../models/endpoints/service.js"
import { ModelProviderService } from "../../models/provider.js"
import { makeOpenAiApiTranscription } from "../../providers/openai-api/route.js"
import { STORE_REASON } from "../../persistence/errors.js"
import type { ModelSettingsSnapshot } from "../../persistence/models/store.js"
import { conflict, internalError, notFound, serviceUnavailable, unprocessable } from "../errors.js"
import { defineRoutes } from "../route.js"

type ModelSettingsWire = typeof ModelSettingsResponseSchema.Type

const catalogResponse = (catalog: CatalogListing) => {
  const models = catalog.providers.flatMap((provider) => provider.models)
  return {
    models: models.map((model) => model.id),
    names: Object.fromEntries(models.map((model) => [model.id, model.name])),
    groups: catalog.providers.flatMap((provider) => {
      const [first, ...rest] = provider.models.map((model) => model.id)
      return first === undefined
        ? []
        : [{ provider: provider.id, label: provider.name, models: [first, ...rest] as const }]
    }),
    reasoning_efforts: Object.fromEntries(
      models.map((model) => [model.id, [...model.reasoningEfforts]])
    ),
    service_tiers: Object.fromEntries(
      models.flatMap((model) =>
        model.serviceTiers.length === 0 ? [] : [[model.id, [...model.serviceTiers]] as const]
      )
    )
  }
}

export const modelSettingsResponse = (
  catalog: CatalogListing,
  settings: ModelSettingsSnapshot
): ModelSettingsWire => {
  const chatModel = catalog.providers
    .flatMap((provider) => provider.models)
    .find((model) => model.id === settings.chatModelId)
  const role = settings.effective.roles
  const efforts = chatModel === undefined ? [] : [...chatModel.reasoningEfforts]
  const saved = settings.effective.chat.reasoningEffort
  const offered = saved !== null && efforts.includes(saved) ? saved : null
  const modelEfforts = { ...settings.modelReasoningEfforts }
  if (offered === null && settings.chatModelId !== null) delete modelEfforts[settings.chatModelId]
  const tiers = chatModel === undefined ? [] : [...chatModel.serviceTiers]
  const savedTier = settings.effective.chat.serviceTier
  const offeredTier = savedTier !== null && tiers.includes(savedTier) ? savedTier : null
  const modelTiers = { ...settings.modelServiceTiers }
  if (offeredTier === null && settings.chatModelId !== null) delete modelTiers[settings.chatModelId]
  return {
    chat_model: modelSlotOf(settings.chatModelId),
    at_defaults: settings.atDefaults,
    reasoning: reasoningOf(offered),
    reasoning_efforts: efforts,
    model_reasoning_efforts: modelEfforts,
    service_tier: serviceTierOf(offeredTier),
    service_tiers: tiers,
    model_service_tiers: modelTiers,
    model_roles: {
      background: {
        model: modelSlotOf(role.background.modelId),
        reasoning: reasoningOf(role.background.reasoningEffort),
        service_tier: serviceTierOf(role.background.serviceTier)
      },
      helper: {
        model: modelSlotOf(role.helper.modelId),
        reasoning: reasoningOf(role.helper.reasoningEffort),
        service_tier: serviceTierOf(role.helper.serviceTier)
      },
      aside: {
        model: modelSlotOf(role.aside.modelId),
        reasoning: reasoningOf(role.aside.reasoningEffort),
        service_tier: serviceTierOf(role.aside.serviceTier)
      }
    }
  }
}

const endpointFailed = (error: ModelEndpointsError) => {
  switch (error.reason) {
    case STORE_REASON.invalid: {
      const detail = error.message.trim()
      return Effect.fail(unprocessable(detail.length > 0 ? { detail } : undefined))
    }
    case STORE_REASON.not_found:
      return Effect.fail(notFound())
    case STORE_REASON.storage:
      return Effect.fail(internalError(error))
  }
}

const localModelParams = { id: Schema.NonEmptyString }
const chatEndpointParams = { id: ChatEndpointIdSchema }

export const modelRoutes = defineRoutes(
  Effect.gen(function* () {
    const catalog = yield* ModelCatalog
    const provider = yield* ModelProviderService
    const localModels = yield* LocalModels
    const endpoints = yield* ModelEndpoints

    const withChatDraft = <A>(
      payload: typeof ChatEndpointDraftRequestSchema.Type,
      run: (
        draft: Effect.Success<ReturnType<typeof decodeChatEndpointDraftEffect>>
      ) => Effect.Effect<A, ModelEndpointsError>
    ) =>
      decodeChatEndpointDraftEffect(payload).pipe(
        Effect.mapError(() => unprocessable()),
        Effect.flatMap((draft) => run(draft).pipe(Effect.catch(endpointFailed)))
      )

    return {
      catalog,
      provider,
      localModels,
      endpoints,
      withChatDraft
    }
  }),
  (r) => [
    r.get("/models", { success: ModelCatalogResponseSchema }, (_req, { catalog }) =>
      catalog.catalog({ refresh: "revalidate" }).pipe(Effect.map(catalogResponse))
    ),
    r.post(
      "/transcribe",
      { success: TranscribeResponseSchema, payload: TranscribeInputSchema },
      ({ payload }, { provider, endpoints }) => {
        const transcription = (() => {
          if (payload.engine === TRANSCRIBE_ENGINE.openai) {
            const openAi = endpoints.openAiRuntime()
            return openAi === undefined
              ? undefined
              : makeOpenAiApiTranscription({
                  baseUrl: openAi.baseUrl,
                  key: openAi.apiKey,
                  fetch: globalThis.fetch
                })
          }
          return provider.current()?.transcription
        })()
        if (transcription === undefined) return Effect.fail(serviceUnavailable())
        return Effect.tryPromise((signal) =>
          transcription.transcribe({ bytes: payload.data, mediaType: payload.media_type }, signal)
        ).pipe(
          Effect.map((text) => ({ text })),
          Effect.tapError((cause) => Effect.logWarning("Transcription failed", { cause }))
        )
      }
    ),
    r.get("/local-models", { success: LocalModelsStatusSchema }, (_req, { localModels }) =>
      localModels.status()
    ),
    r.post(
      "/local-models/:id/install",
      { success: LocalModelsStatusSchema, params: localModelParams },
      ({ params }, { localModels }) =>
        localModels
          .install(params.id)
          .pipe(Effect.catchTag("LocalModelNotFound", () => Effect.fail(notFound())))
    ),
    r.post(
      "/local-models/:id/stop",
      { success: LocalModelsStatusSchema, params: localModelParams },
      ({ params }, { localModels }) =>
        localModels
          .stop(params.id)
          .pipe(Effect.catchTag("LocalModelNotFound", () => Effect.fail(notFound())))
    ),
    r.delete(
      "/local-models/:id",
      { success: LocalModelsStatusSchema, params: localModelParams },
      ({ params }, { localModels }) =>
        localModels.remove(params.id).pipe(
          Effect.catchTags({
            LocalModelNotFound: () => Effect.fail(notFound()),
            LocalModelInUse: () => Effect.fail(conflict()),
            LocalModelsError: (error) => Effect.fail(internalError(error))
          })
        )
    ),
    r.get("/model-endpoints", { success: ModelEndpointsResponseSchema }, (_req, { endpoints }) =>
      endpoints.list().pipe(Effect.map(modelEndpointsResponse), Effect.catch(endpointFailed))
    ),
    r.post(
      "/model-endpoints/chat",
      { success: ChatEndpointSaveResponseSchema, payload: ChatEndpointDraftRequestSchema },
      ({ payload }, { endpoints, withChatDraft }) =>
        withChatDraft(payload, (draft) => endpoints.saveChat({ draft, editing: undefined })).pipe(
          Effect.map(chatEndpointSaveResponse)
        )
    ),
    r.post(
      "/model-endpoints/chat/check",
      { success: ChatEndpointCheckResponseSchema, payload: ChatEndpointDraftRequestSchema },
      ({ payload }, { endpoints, withChatDraft }) =>
        withChatDraft(payload, (draft) => endpoints.checkChat({ draft, editing: undefined })).pipe(
          Effect.map(chatEndpointCheckResponse)
        )
    ),
    r.put(
      "/model-endpoints/chat/:id",
      {
        success: ChatEndpointSaveResponseSchema,
        params: chatEndpointParams,
        payload: ChatEndpointDraftRequestSchema
      },
      ({ params, payload }, { endpoints, withChatDraft }) =>
        withChatDraft(payload, (draft) => endpoints.saveChat({ draft, editing: params.id })).pipe(
          Effect.map(chatEndpointSaveResponse)
        )
    ),
    r.delete(
      "/model-endpoints/chat/:id",
      { success: ModelEndpointsResponseSchema, params: chatEndpointParams },
      ({ params }, { endpoints }) =>
        endpoints
          .removeChat(params.id)
          .pipe(Effect.map(modelEndpointsResponse), Effect.catch(endpointFailed))
    ),
    r.post(
      "/model-endpoints/chat/:id/check",
      {
        success: ChatEndpointCheckResponseSchema,
        params: chatEndpointParams,
        payload: ChatEndpointDraftRequestSchema
      },
      ({ params, payload }, { endpoints, withChatDraft }) =>
        withChatDraft(payload, (draft) => endpoints.checkChat({ draft, editing: params.id })).pipe(
          Effect.map(chatEndpointCheckResponse)
        )
    )
  ]
)
