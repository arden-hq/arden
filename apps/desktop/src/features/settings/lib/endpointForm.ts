import type {
  ModelEndpoint,
  ModelEndpointDraft,
  ModelEndpointInput,
  ModelEndpointKind,
  ModelEndpointSaveResult
} from "@arden-hq/protocol/model-endpoints";
import { keyAuth, sameOrigin } from "@/features/settings/lib/endpointCheck";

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

export const endpointServices = (kind: ModelEndpointKind): ReadonlyArray<EndpointService> =>
  kind === "decision" ? ["jev", "openrouter", "custom"] : ["openrouter", "custom"];

export type DecisionFormat = "openai-decisions" | "systemone" | "openrouter-decisions";

export const CUSTOM_DECISION_FORMATS = ["openai-decisions", "systemone"] as const;

export type EndpointCheck =
  | { readonly kind: "empty" }
  | { readonly kind: "checking" }
  | { readonly kind: "works"; readonly input: ModelEndpointInput }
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
  readonly format: DecisionFormat;
  readonly service: EndpointService;
  readonly check: EndpointCheck;
}

function serviceOf(kind: ModelEndpointKind, saved: ModelEndpoint): EndpointService {
  if (saved.format === "openrouter-decisions") return "openrouter";
  const preset = endpointServices(kind).find(
    (service): service is EndpointPreset =>
      service !== "custom" &&
      sameOrigin(saved.baseUrl, ENDPOINT_PRESETS[service].url) &&
      (kind === "search" || saved.format === ENDPOINT_PRESETS[service].format)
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
    model: kind === "search" ? "openai/text-embedding-3-small" : selected.model,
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
  if (service !== "custom") return withEndpointPreset(form, kind, service);
  if (saved !== null && serviceOf(kind, saved) === "custom") return openForm(kind, saved);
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
    header: saved.auth.kind === "header",
    headerName: saved.auth.kind === "header" ? saved.auth.name : blank.headerName,
    format: saved.format === "openai-embeddings" ? "systemone" : saved.format,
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
  return kind === "search"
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
    return saved?.auth.kind === "header" &&
      saved.auth.name === name &&
      sameOrigin(saved.baseUrl, form.url)
      ? { kind: "keep" }
      : undefined;
  }
  return keyAuth({ key: form.key, url: form.url, savedKeyAt: savedKeyAt(saved) });
}

/** The address a saved endpoint's key was saved for; undefined when it has none. */
export const savedKeyAt = (saved: ModelEndpoint | null): string | undefined =>
  saved?.auth.kind === "bearer" ? saved.baseUrl : undefined;

export function checkOf(result: ModelEndpointSaveResult): EndpointCheck {
  switch (result.result) {
    case "saved":
      return { kind: "works", input: result.endpoint.input };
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
