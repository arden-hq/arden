import type { ValueTable } from "@/lib/valueTable";
import {
  MODEL_ENDPOINT_SLOT,
  type ModelEndpoint,
  type ModelEndpointDraft,
  type ModelEndpointSaveResult,
  type ModelEndpointSlot
} from "@arden-hq/protocol/model-endpoints";
import { keyAuth, sameOrigin } from "@/features/settings/lib/endpointCheck";
import {
  MODEL_ENDPOINT_AUTH_INFO_KIND,
  MODEL_ENDPOINT_HEALTH_REASON,
  MODEL_ENDPOINT_HEALTH_STATE,
  MODEL_ENDPOINT_SAVE_RESULT
} from "@/lib/protocolValues/model-endpoints";

export const ENDPOINT_PRESETS = {
  openrouter: {
    label: "OpenRouter",
    url: "https://openrouter.ai/api/v1",
    model: "openai/text-embedding-3-small"
  }
} as const;

type EndpointPreset = keyof typeof ENDPOINT_PRESETS;

export type EndpointService = EndpointPreset | "custom";

export const ENDPOINT_SERVICE: ValueTable<EndpointService> = {
  custom: "custom",
  openrouter: "openrouter"
};

export const ENDPOINT_SERVICES: ReadonlyArray<EndpointService> = ["openrouter", "custom"];

export type EndpointCheck =
  | { readonly kind: "empty" }
  | { readonly kind: "checking" }
  | { readonly kind: "works" }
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
  readonly service: EndpointService;
  readonly check: EndpointCheck;
}

function serviceOf(saved: ModelEndpoint): EndpointService {
  const preset = ENDPOINT_SERVICES.find(
    (service): service is EndpointPreset =>
      service !== ENDPOINT_SERVICE.custom &&
      sameOrigin(saved.baseUrl, ENDPOINT_PRESETS[service].url)
  );
  return preset ?? "custom";
}

function withEndpointPreset(form: EndpointForm, preset: EndpointPreset): EndpointForm {
  const selected = ENDPOINT_PRESETS[preset];
  return {
    ...form,
    url: selected.url,
    model: selected.model,
    service: preset,
    header: false,
    key: sameOrigin(form.url, selected.url) ? form.key : "",
    headerValue: "",
    check: { kind: "empty" }
  };
}

export function withEndpointService(
  form: EndpointForm,
  service: EndpointService,
  saved: ModelEndpoint | null
): EndpointForm {
  if (service !== ENDPOINT_SERVICE.custom) return withEndpointPreset(form, service);
  if (saved !== null && serviceOf(saved) === ENDPOINT_SERVICE.custom) return openForm(saved);
  return {
    ...form,
    url: "",
    model: "",
    key: "",
    headerValue: "",
    service: "custom",
    check: { kind: "empty" }
  };
}

export function openForm(saved: ModelEndpoint | null): EndpointForm {
  const blank: EndpointForm = {
    url: "",
    model: "",
    key: "",
    header: false,
    headerName: "X-Api-Key",
    headerValue: "",
    service: "custom",
    check: { kind: "empty" }
  };
  if (saved === null) return withEndpointPreset(blank, "openrouter");
  return {
    ...blank,
    url: saved.baseUrl,
    model: saved.model,
    header: saved.auth.kind === MODEL_ENDPOINT_AUTH_INFO_KIND.header,
    headerName:
      saved.auth.kind === MODEL_ENDPOINT_AUTH_INFO_KIND.header ? saved.auth.name : blank.headerName,
    service: serviceOf(saved)
  };
}

export function draftOf(
  form: EndpointForm,
  saved: ModelEndpoint | null
): ModelEndpointDraft | undefined {
  const url = form.url.trim();
  const model = form.model.trim();
  if (url === "" || model === "") return undefined;
  const auth = authOf(form, saved);
  if (auth === undefined) return undefined;
  return { baseUrl: url, format: "openai-embeddings", model, input: "text", auth };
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
      return { kind: "works" };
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
