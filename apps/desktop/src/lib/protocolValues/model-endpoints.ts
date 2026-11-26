import type {
  ChatEndpointCheck,
  ChatEndpointSaveResult,
  ChatEndpointService,
  ChatEndpointSkip,
  DecisionSiteStatus,
  DecisionSource,
  ModelEndpointInput,
  ModelEndpointKind,
  ModelEndpointSaveResult
} from "@arden-hq/protocol/model-endpoints";

export const MODEL_ENDPOINT_KIND = {
  search: "search",
  decision: "decision"
} as const satisfies Record<string, ModelEndpointKind>;

export const MODEL_ENDPOINT_FORMAT = {
  openaiEmbeddings: "openai-embeddings",
  openaiDecisions: "openai-decisions",
  systemone: "systemone",
  openrouterDecisions: "openrouter-decisions"
} as const;

export const MODEL_ENDPOINT_AUTH_INFO_KIND = { bearer: "bearer", header: "header" } as const;

export const MODEL_ENDPOINT_SAVE_RESULT = {
  keyRefused: "key_refused",
  wrongFormat: "wrong_format",
  unreachable: "unreachable",
  saved: "saved"
} as const satisfies Record<string, ModelEndpointSaveResult["result"]>;

export const MODEL_ENDPOINT_HEALTH_STATE = { works: "works", failing: "failing" } as const;

export const MODEL_ENDPOINT_HEALTH_REASON = {
  keyRefused: "key_refused",
  unreachable: "unreachable"
} as const;

export const CHAT_ENDPOINT_SERVICE = {
  custom: "custom",
  llamaCpp: "llama.cpp",
  openrouter: "openrouter"
} as const satisfies Record<string, ChatEndpointService>;

export const CHAT_MODEL_ENDPOINT_AUTH_KIND = { none: "none", bearer: "bearer" } as const;

export const CHAT_ENDPOINT_CHECK_RESULT = {
  keyRefused: "key_refused",
  wrongFormat: "wrong_format",
  unreachable: "unreachable",
  works: "works",
  noToolCalls: "no_tool_calls",
  windowUnknown: "window_unknown",
  modelTaken: "model_taken",
  windowTooSmall: "window_too_small",
  addressRefused: "address_refused",
  modelMissing: "model_missing"
} as const satisfies Record<string, ChatEndpointCheck["result"]>;

export const CHAT_ENDPOINT_SKIP_REASON = {
  wrongFormat: "wrong_format",
  noToolCalls: "no_tool_calls",
  windowUnknown: "window_unknown",
  modelTaken: "model_taken",
  windowTooSmall: "window_too_small"
} as const satisfies Record<string, ChatEndpointSkip["reason"]>;

export const CHAT_ENDPOINT_SAVE_RESULT = {
  keyRefused: "key_refused",
  wrongFormat: "wrong_format",
  unreachable: "unreachable",
  noToolCalls: "no_tool_calls",
  windowUnknown: "window_unknown",
  modelTaken: "model_taken",
  windowTooSmall: "window_too_small",
  saved: "saved",
  addressRefused: "address_refused",
  modelMissing: "model_missing"
} as const satisfies Record<string, ChatEndpointSaveResult["result"]>;

export const MODEL_ENDPOINT_INPUT = {
  text: "text",
  textImage: "text+image"
} as const satisfies Record<string, ModelEndpointInput>;

export const MODEL_SOURCE = {
  off: "off",
  local: "local",
  endpoint: "endpoint"
} as const satisfies Record<string, DecisionSource>;

export const DECISION_BACKEND_STATE = {
  unavailable: "unavailable",
  ready: "ready",
  off: "off",
  failing: "failing"
} as const;

export const DECISION_SITE_STATUS_STATE = {
  helper: "helper",
  decisionModel: "decision_model"
} as const satisfies Record<string, DecisionSiteStatus["state"]>;
