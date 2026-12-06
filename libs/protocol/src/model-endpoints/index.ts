import { projectedDecoderFor, routeFor, strictEncoderFor } from "../common/boundary.js"
import {
  CHAT_ENDPOINT_AUTH,
  CHAT_ENDPOINT_SERVICE,
  ChatEndpointCheckResponseSchema,
  ChatEndpointDraftRequestSchema,
  ChatEndpointIdSchema,
  ChatEndpointSaveResponseSchema,
  ModelEndpointsResponseSchema,
  mapChatEndpointCheck,
  mapChatEndpointSave,
  mapModelEndpoints,
  type ChatEndpointDraft
} from "./schema.js"

export * from "./schema.js"

const encodeChatDraftWire = strictEncoderFor(ChatEndpointDraftRequestSchema, "Invalid model server")

export const modelEndpointDecoders = {
  endpoints: projectedDecoderFor(
    ModelEndpointsResponseSchema,
    mapModelEndpoints,
    "Invalid model endpoints"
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
  chatServers: "/model-endpoints/chat",
  chatServer: chatServerPath,
  chatCheck: "/model-endpoints/chat/check",
  chatServerCheck: (id: string) => `${chatServerPath(id)}/check`
} as const
