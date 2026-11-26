import type { ValueTable } from "@/lib/valueTable";
import {
  MODEL_ENDPOINT_SLOT,
  type ModelEndpoint,
  type ModelEndpointDraft,
  type ModelEndpointInput,
  type ModelEndpointKind,
  type ModelEndpointSaveResult,
  type ModelEndpointSlot
} from "@arden-hq/protocol/model-endpoints";
import { keyAuth, sameOrigin } from "@/features/settings/lib/endpointCheck";
import {
  MODEL_ENDPOINT_AUTH_INFO_KIND,
  MODEL_ENDPOINT_FORMAT,
  MODEL_ENDPOINT_HEALTH_REASON,
  MODEL_ENDPOINT_HEALTH_STATE,
  MODEL_ENDPOINT_KIND,
  MODEL_ENDPOINT_SAVE_RESULT
} from "@/lib/protocolValues/model-endpoints";

export const ENDPOINT_PRESETS = {
  openrouter: {
    label: "OpenRouter",
    url: "https://openrouter.ai/api/v1",
    model: "typesafe/jev-1.14",
    format: "openrouter-decisions"
  },
  jev: { label: "Jev", url: "https://api.typesafe.ai", model: "jev-1.14.0", format: "systemone" }
} as const;

type EndpointPreset = keyof typeof ENDPOINT_PRESETS;

export type EndpointService = EndpointPreset | "custom";

export const ENDPOINT_SERVICE: ValueTable<EndpointService> = {
  custom: "custom",
  openrouter: "openrouter",
  jev: "jev"
};

export const endpointServices = (kind: ModelEndpointKind): ReadonlyArray<EndpointService> =>
  kind === MODEL_ENDPOINT_KIND.decision
    ? ["jev", "openrouter", "custom"]
    : ["openrouter", "custom"];

export type DecisionFormat = "openai-decisions" | "systemone" | "openrouter-decisions";

export const CUSTOM_DECISION_FORMATS = ["openai-decisions", "systemone"] as const;

export type EndpointCheck =
  | { readonly kind: "empty" }
  | { readonly kind: "checking" }
  | { readonly kind: "works"; readonly input: ModelEndpointInput }
  | { readonly kind: "refused" }
  | { readonly kind: "format" }
  | { readonly kind: "unreachable" };

export const ENDPOINT_CHECK_KIND: ValueTable<EndpointCheck["kind"]> = {
  format: "format",
  unreachable: "unreachable",
  works: "works",
  empty: "empty",
  checking: "checking",
  refused: "refused"
};

export interface EndpointForm {
  readonly url: string;
  readonly model: string;
  readonly key: string;
  readonly header: boolean;
  readonly headerName: string;
  readonly headerValue: string;
  readonly format: DecisionFormat;
  readonly service: EndpointService;
  readonly check: EndpointCheck;
}

function serviceOf(kind: ModelEndpointKind, saved: ModelEndpoint): EndpointService {
  if (saved.format === MODEL_ENDPOINT_FORMAT.openrouterDecisions) return "openrouter";
  const preset = endpointServices(kind).find(
    (service): service is EndpointPreset =>
      service !== ENDPOINT_SERVICE.custom &&
      sameOrigin(saved.baseUrl, ENDPOINT_PRESETS[service].url) &&
      (kind === MODEL_ENDPOINT_KIND.search || saved.format === ENDPOINT_PRESETS[service].format)
  );
  return preset ?? "custom";
}

function withEndpointPreset(
  form: EndpointForm,
  kind: ModelEndpointKind,
  preset: EndpointPreset
): EndpointForm {
  const selected = ENDPOINT_PRESETS[preset];
  return {
    ...form,
    url: selected.url,
    model: kind === MODEL_ENDPOINT_KIND.search ? "openai/text-embedding-3-small" : selected.model,
    format: selected.format,
    service: preset,
    header: false,
    key: sameOrigin(form.url, selected.url) ? form.key : "",
    headerValue: "",
    check: { kind: "empty" }
  };
}

export function withEndpointService(
  form: EndpointForm,
  kind: ModelEndpointKind,
  service: EndpointService,
  saved: ModelEndpoint | null
): EndpointForm {
  if (service !== ENDPOINT_SERVICE.custom) return withEndpointPreset(form, kind, service);
  if (saved !== null && serviceOf(kind, saved) === ENDPOINT_SERVICE.custom)
    return openForm(kind, saved);
  return {
    ...form,
    url: "",
    model: "",
    key: "",
    headerValue: "",
    format: "openai-decisions",
    service: "custom",
    check: { kind: "empty" }
  };
}

export function openForm(kind: ModelEndpointKind, saved: ModelEndpoint | null): EndpointForm {
  const blank: EndpointForm = {
    url: "",
    model: "",
    key: "",
    header: false,
    headerName: "X-Api-Key",
    headerValue: "",
    format: "systemone",
    service: "custom",
    check: { kind: "empty" }
  };
  if (saved === null) return withEndpointPreset(blank, kind, "openrouter");
  return {
    ...blank,
    url: saved.baseUrl,
    model: saved.model,
    header: saved.auth.kind === MODEL_ENDPOINT_AUTH_INFO_KIND.header,
    headerName:
      saved.auth.kind === MODEL_ENDPOINT_AUTH_INFO_KIND.header ? saved.auth.name : blank.headerName,
    format: saved.format === MODEL_ENDPOINT_FORMAT.openaiEmbeddings ? "systemone" : saved.format,
    service: serviceOf(kind, saved)
  };
}

export function draftOf(
  form: EndpointForm,
  kind: ModelEndpointKind,
  saved: ModelEndpoint | null
): ModelEndpointDraft | undefined {
  const url = form.url.trim();
  const model = form.model.trim();
  if (url === "" || model === "") return undefined;
  const auth = authOf(form, saved);
  if (auth === undefined) return undefined;
  return kind === MODEL_ENDPOINT_KIND.search
    ? { baseUrl: url, format: "openai-embeddings", model, input: "text", auth }
    : { baseUrl: url, format: form.format, model, input: "text+image", auth };
}

function authOf(
  form: EndpointForm,
  saved: ModelEndpoint | null
): ModelEndpointDraft["auth"] | undefined {
  if (form.header) {
    const name = form.headerName.trim();
    if (form.headerValue !== "" && name !== "")
      return { kind: "header", name, value: form.headerValue };
    return saved?.auth.kind === MODEL_ENDPOINT_AUTH_INFO_KIND.header &&
      saved.auth.name === name &&
      sameOrigin(saved.baseUrl, form.url)
      ? { kind: "keep" }
      : undefined;
  }
  return keyAuth({ key: form.key, url: form.url, savedKeyAt: savedKeyAt(saved) });
}

export const savedEndpointOf = (slot: ModelEndpointSlot): ModelEndpoint | null =>
  slot.state === MODEL_ENDPOINT_SLOT.saved ? slot.endpoint : null;

export const savedKeyAt = (saved: ModelEndpoint | null): string | undefined =>
  saved?.auth.kind === MODEL_ENDPOINT_AUTH_INFO_KIND.bearer ? saved.baseUrl : undefined;

export function checkOf(result: ModelEndpointSaveResult): EndpointCheck {
  switch (result.result) {
    case MODEL_ENDPOINT_SAVE_RESULT.saved:
      return { kind: "works", input: result.endpoint.input };
    case MODEL_ENDPOINT_SAVE_RESULT.keyRefused:
      return { kind: "refused" };
    case MODEL_ENDPOINT_SAVE_RESULT.wrongFormat:
      return { kind: "format" };
    case MODEL_ENDPOINT_SAVE_RESULT.unreachable:
      return { kind: "unreachable" };
  }
}

export const keyRefused = (endpoint: ModelEndpoint | null): boolean =>
  endpoint?.health.state === MODEL_ENDPOINT_HEALTH_STATE.failing &&
  endpoint.health.reason === MODEL_ENDPOINT_HEALTH_REASON.keyRefused;
