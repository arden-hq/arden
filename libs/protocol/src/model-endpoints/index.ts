import { projectedDecoderFor, routeFor, strictEncoderFor } from "../common/boundary.js"
import {
  CHAT_ENDPOINT_AUTH,
  CHAT_ENDPOINT_SERVICE,
  ChatEndpointCheckResponseSchema,
  ChatEndpointDraftRequestSchema,
  ChatEndpointIdSchema,
  ChatEndpointSaveResponseSchema,
  MODEL_ENDPOINT_AUTH,
  MODEL_ENDPOINT_SOURCE,
  ModelEndpointDraftRequestSchema,
  ModelEndpointSaveResponseSchema,
  ModelEndpointsResponseSchema,
  mapChatEndpointCheck,
  mapChatEndpointSave,
  mapModelEndpointSave,
  mapModelEndpoints,
  type ChatEndpointDraft,
  type ModelEndpointDraft,
  type ModelEndpointKind
} from "./schema.js"

export * from "./schema.js"

const encodeDraftWire = strictEncoderFor(ModelEndpointDraftRequestSchema, "Invalid model endpoint")
const encodeChatDraftWire = strictEncoderFor(ChatEndpointDraftRequestSchema, "Invalid model server")

export const modelEndpointDecoders = {
  endpoints: projectedDecoderFor(
    ModelEndpointsResponseSchema,
    mapModelEndpoints,
    "Invalid model endpoints"
  ),
  save: projectedDecoderFor(
    ModelEndpointSaveResponseSchema,
    mapModelEndpointSave,
    "Invalid model endpoint save result"
  ),
  chatSave: projectedDecoderFor(
    ChatEndpointSaveResponseSchema,
    mapChatEndpointSave,
    "Invalid model server save result"
  ),
  chatCheck: projectedDecoderFor(
    ChatEndpointCheckResponseSchema,
    mapChatEndpointCheck,
    "Invalid model server check"
  )
} as const

export const modelEndpointRequests = {
  draft: (draft: ModelEndpointDraft): string =>
    encodeDraftWire(
      draft.source === MODEL_ENDPOINT_SOURCE.provider
        ? {
            source: draft.source,
            provider_id: draft.providerId,
            model: draft.model
          }
        : {
            source: draft.source,
            base_url: draft.baseUrl,
            format: draft.format,
            model: draft.model,
            input: draft.input,
            auth:
              draft.auth.kind === MODEL_ENDPOINT_AUTH.bearer
                ? { kind: MODEL_ENDPOINT_AUTH.bearer, api_key: draft.auth.apiKey }
                : draft.auth
          }
    ),
  chatDraft: (draft: ChatEndpointDraft): string =>
    encodeChatDraftWire(
      draft.service === CHAT_ENDPOINT_SERVICE.llamaCpp
        ? {
            service: draft.service,
            base_url: draft.baseUrl,
            auth:
              draft.auth.kind === CHAT_ENDPOINT_AUTH.bearer
                ? { kind: CHAT_ENDPOINT_AUTH.bearer, api_key: draft.auth.apiKey }
                : draft.auth
          }
        : {
            service: draft.service,
            base_url: draft.baseUrl,
            models: draft.models,
            auth:
              draft.auth.kind === CHAT_ENDPOINT_AUTH.bearer
                ? { kind: CHAT_ENDPOINT_AUTH.bearer, api_key: draft.auth.apiKey }
                : draft.auth
          }
    )
} as const

const chatServerPath = routeFor(
  ChatEndpointIdSchema,
  (valid) => `/model-endpoints/chat/${valid}`,
  "Invalid model server route"
)

export const modelEndpointRoutes = {
  list: "/model-endpoints",
  endpoint: (kind: ModelEndpointKind) => `/model-endpoints/${kind}`,
  check: (kind: ModelEndpointKind) => `/model-endpoints/${kind}/check`,
  chatServers: "/model-endpoints/chat",
  chatServer: chatServerPath,
  chatCheck: "/model-endpoints/chat/check",
  chatServerCheck: (id: string) => `${chatServerPath(id)}/check`
} as const
