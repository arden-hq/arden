import {
  MODEL_ENDPOINT_SLOT,
  type ModelEndpoint,
  type ModelEndpointDraft,
  type ModelEndpointSaveResult,
  type ModelEndpointSlot
} from "@arden-hq/protocol/model-endpoints";
import { keyAuth, sameOrigin } from "@/features/settings/lib/endpointCheck";

export const ENDPOINT_PRESETS = {
  openrouter: {
    label: "OpenRouter",
    url: "https://openrouter.ai/api/v1",
    model: "openai/text-embedding-3-small"
  }
} as const;

type EndpointPreset = keyof typeof ENDPOINT_PRESETS;
export type EndpointService = EndpointPreset | "custom";
export const ENDPOINT_SERVICES: ReadonlyArray<EndpointService> = ["openrouter", "custom"];

export type EndpointCheck =
  | { readonly kind: "empty" }
  | { readonly kind: "checking" }
  | { readonly kind: "works" }
  | { readonly kind: "refused" }
  | { readonly kind: "format" }
  | { readonly kind: "unreachable" };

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

const BLANK_FORM: EndpointForm = {
  url: "",
  model: "",
  key: "",
  header: false,
  headerName: "X-Api-Key",
  headerValue: "",
  service: "custom",
  check: { kind: "empty" }
};

const serviceOf = (saved: ModelEndpoint): EndpointService =>
  ENDPOINT_SERVICES.find(
    (service): service is EndpointPreset =>
      service !== "custom" && sameOrigin(saved.baseUrl, ENDPOINT_PRESETS[service].url)
  ) ?? "custom";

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
  if (service !== "custom") return withEndpointPreset(form, service);
  if (saved !== null && serviceOf(saved) === "custom") return openForm(saved);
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
  if (saved === null) return withEndpointPreset(BLANK_FORM, "openrouter");
  return {
    ...BLANK_FORM,
    url: saved.baseUrl,
    model: saved.model,
    header: saved.auth.kind === "header",
    headerName: saved.auth.kind === "header" ? saved.auth.name : BLANK_FORM.headerName,
    service: serviceOf(saved)
  };
}

export const savedEndpointOf = (slot: ModelEndpointSlot): ModelEndpoint | null =>
  slot.state === MODEL_ENDPOINT_SLOT.saved ? slot.endpoint : null;

export const savedKeyAt = (saved: ModelEndpoint | null): string | undefined =>
  saved?.auth.kind === "bearer" ? saved.baseUrl : undefined;

export function draftOf(
  form: EndpointForm,
  saved: ModelEndpoint | null
): ModelEndpointDraft | undefined {
  const url = form.url.trim();
  const model = form.model.trim();
  if (url === "" || model === "") return undefined;
  let auth: ModelEndpointDraft["auth"] | undefined;
  if (form.header) {
    const name = form.headerName.trim();
    if (form.headerValue !== "" && name !== "") {
      auth = { kind: "header", name, value: form.headerValue };
    } else if (
      saved?.auth.kind === "header" &&
      saved.auth.name === name &&
      sameOrigin(saved.baseUrl, form.url)
    ) {
      auth = { kind: "keep" };
    }
  } else {
    auth = keyAuth({ key: form.key, url: form.url, savedKeyAt: savedKeyAt(saved) });
  }
  return auth === undefined
    ? undefined
    : { baseUrl: url, format: "openai-embeddings", model, input: "text", auth };
}

export function checkOf(result: ModelEndpointSaveResult): EndpointCheck {
  switch (result.result) {
    case "saved":
      return { kind: "works" };
    case "key_refused":
      return { kind: "refused" };
    case "wrong_format":
      return { kind: "format" };
    case "unreachable":
      return { kind: "unreachable" };
  }
}

export const keyRefused = (endpoint: ModelEndpoint | null): boolean =>
  endpoint?.health.state === "failing" && endpoint.health.reason === "key_refused";
