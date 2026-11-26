import type {
  ChatEndpointSaveResult,
  ChatEndpointService,
  ChatEndpointSkip,
  ModelEndpointSaveResult
} from "@arden-hq/protocol/model-endpoints";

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

export const MODEL_SOURCE = {
  off: "off",
  local: "local",
  endpoint: "endpoint"
} as const;
