import {
  EmbeddingIndexStatusSchema,
  EmbeddingModelChoiceRequestSchema
} from "@arden-hq/protocol/effect/embeddings"
import { LocalModelsStatusSchema } from "@arden-hq/protocol/effect/local-models"
import {
  chatEndpointCheckResponse,
  ChatEndpointCheckResponseSchema,
  ChatEndpointDraftRequestSchema,
  ChatEndpointIdSchema,
  ChatEndpointSaveResponseSchema,
  chatEndpointSaveResponse,
  decodeChatEndpointDraftEffect,
  decodeModelEndpointDraftEffect,
  ModelEndpointCheckResponseSchema,
  ModelEndpointDraftRequestSchema,
  ModelEndpointKindSchema,
  ModelEndpointSaveResponseSchema,
  ModelEndpointsResponseSchema,
  modelEndpointSaveResponse,
  modelEndpointsResponse
} from "@arden-hq/protocol/effect/model-endpoints"
import {
  ModelCatalogResponseSchema,
  modelSlotOf,
  reasoningOf,
  TRANSCRIBE_ENGINE,
  TranscribeInputSchema,
  TranscribeResponseSchema,
  type ModelSettingsResponseSchema
} from "@arden-hq/protocol/effect/models"
import { isEmbeddingSearchStopped } from "@arden-hq/protocol/embeddings"
import {
  MODEL_ENDPOINT_KIND,
  MODEL_ENDPOINT_RESULT,
  SEARCH_ENDPOINT_MODEL_ID
} from "@arden-hq/protocol/model-endpoints"
import type { ModelCatalog as CatalogListing } from "@arden-hq/protocol/models"
import { Effect, Schema } from "effect"
import {
  CONTROL_REJECTION,
  EMBEDDING_CONTROL,
  type EmbeddingControl
} from "../../embedding/index-plan.js"
import { WikiEmbeddingIndex } from "../../embedding/wiki-index.js"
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
  return {
    chat_model: modelSlotOf(settings.chatModelId),
    at_defaults: settings.atDefaults,
    reasoning: reasoningOf(offered),
    reasoning_efforts: efforts,
    model_reasoning_efforts: modelEfforts,
    model_roles: {
      background: {
        model: modelSlotOf(role.background.modelId),
        reasoning: reasoningOf(role.background.reasoningEffort)
      },
      helper: {
        model: modelSlotOf(role.helper.modelId),
        reasoning: reasoningOf(role.helper.reasoningEffort)
      },
      aside: {
        model: modelSlotOf(role.aside.modelId),
        reasoning: reasoningOf(role.aside.reasoningEffort)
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
const endpointKindParams = { kind: ModelEndpointKindSchema }
const chatEndpointParams = { id: ChatEndpointIdSchema }

export const modelRoutes = defineRoutes(
  Effect.gen(function* () {
    const catalog = yield* ModelCatalog
    const provider = yield* ModelProviderService
    const localModels = yield* LocalModels
    const embeddings = yield* WikiEmbeddingIndex
    const endpoints = yield* ModelEndpoints

    const controlEmbeddings = (request: EmbeddingControl) =>
      embeddings
        .control(request)
        .pipe(
          Effect.catchTag("EmbeddingControlRejected", (rejected) =>
            Effect.fail(
              rejected.reason === CONTROL_REJECTION.unknownModel ? unprocessable() : conflict()
            )
          )
        )

    const searchUsesEndpoint = embeddings.status().pipe(
      Effect.map(
        (status) =>
          !isEmbeddingSearchStopped(status) && status.model_id === SEARCH_ENDPOINT_MODEL_ID
      ),
      Effect.orElseSucceed(() => false)
    )

    const followSearchChange = Effect.fn("ModelRoutes.followSearchChange")(function* (
      control: typeof EMBEDDING_CONTROL.resume | typeof EMBEDDING_CONTROL.off
    ) {
      if (!(yield* searchUsesEndpoint)) return
      yield* embeddings
        .control(
          control === EMBEDDING_CONTROL.off
            ? { kind: EMBEDDING_CONTROL.off, keepIndex: false }
            : { kind: EMBEDDING_CONTROL.resume }
        )
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Wiki search did not follow the endpoint change", cause)
          )
        )
    })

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

    const withEndpointDraft = <A>(
      payload: typeof ModelEndpointDraftRequestSchema.Type,
      run: (
        draft: Effect.Success<ReturnType<typeof decodeModelEndpointDraftEffect>>
      ) => Effect.Effect<A, ModelEndpointsError>
    ) =>
      decodeModelEndpointDraftEffect(payload).pipe(
        Effect.mapError(() => unprocessable()),
        Effect.flatMap((draft) => run(draft).pipe(Effect.catch(endpointFailed)))
      )

    return {
      catalog,
      provider,
      localModels,
      embeddings,
      endpoints,
      controlEmbeddings,
      followSearchChange,
      withChatDraft,
      withEndpointDraft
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
    r.get("/embeddings/status", { success: EmbeddingIndexStatusSchema }, (_req, { embeddings }) =>
      embeddings.status()
    ),
    r.put(
      "/embeddings/model",
      { success: EmbeddingIndexStatusSchema, payload: EmbeddingModelChoiceRequestSchema },
      ({ payload }, { controlEmbeddings }) =>
        controlEmbeddings(
          "keep_index" in payload
            ? { kind: EMBEDDING_CONTROL.off, keepIndex: payload.keep_index }
            : { kind: EMBEDDING_CONTROL.choose, modelId: payload.model_id }
        )
    ),
    r.post(
      "/embeddings/pause",
      { success: EmbeddingIndexStatusSchema },
      (_req, { controlEmbeddings }) => controlEmbeddings({ kind: EMBEDDING_CONTROL.pause })
    ),
    r.post(
      "/embeddings/resume",
      { success: EmbeddingIndexStatusSchema },
      (_req, { controlEmbeddings }) => controlEmbeddings({ kind: EMBEDDING_CONTROL.resume })
    ),
    r.post(
      "/embeddings/cancel",
      { success: EmbeddingIndexStatusSchema },
      (_req, { controlEmbeddings }) => controlEmbeddings({ kind: EMBEDDING_CONTROL.cancel })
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
    ),
    r.put(
      "/model-endpoints/:kind",
      {
        success: ModelEndpointSaveResponseSchema,
        params: endpointKindParams,
        payload: ModelEndpointDraftRequestSchema
      },
      ({ params, payload }, { endpoints, followSearchChange, withEndpointDraft }) =>
        withEndpointDraft(payload, (draft) => endpoints.save(params.kind, draft)).pipe(
          Effect.tap((result) =>
            result.result === MODEL_ENDPOINT_RESULT.saved &&
            params.kind === MODEL_ENDPOINT_KIND.search
              ? followSearchChange(EMBEDDING_CONTROL.resume)
              : Effect.void
          ),
          Effect.map(modelEndpointSaveResponse)
        )
    ),
    r.delete(
      "/model-endpoints/:kind",
      { success: ModelEndpointsResponseSchema, params: endpointKindParams },
      ({ params }, { endpoints, followSearchChange }) =>
        (params.kind === MODEL_ENDPOINT_KIND.search
          ? followSearchChange(EMBEDDING_CONTROL.off)
          : Effect.void
        ).pipe(
          Effect.andThen(endpoints.remove(params.kind)),
          Effect.map(modelEndpointsResponse),
          Effect.catch(endpointFailed)
        )
    ),
    r.post(
      "/model-endpoints/:kind/check",
      {
        success: ModelEndpointCheckResponseSchema,
        params: endpointKindParams,
        payload: ModelEndpointDraftRequestSchema
      },
      ({ params, payload }, { endpoints, withEndpointDraft }) =>
        withEndpointDraft(payload, (draft) => endpoints.check(params.kind, draft))
    )
  ]
)
