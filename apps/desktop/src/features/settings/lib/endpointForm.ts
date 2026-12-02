import {
  MODEL_ENDPOINT_SLOT,
  MODEL_ENDPOINT_SOURCE,
  PROVIDER_CAPABILITY,
  type ChatEndpointService,
  type ChatModelEndpoint,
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

export type EndpointMode = "provider" | "custom";
export const ENDPOINT_MODES: ReadonlyArray<EndpointMode> = ["provider", "custom"];

export type EndpointCheck =
  | { readonly kind: "empty" }
  | { readonly kind: "checking" }
  | { readonly kind: "works" }
  | { readonly kind: "refused" }
  | { readonly kind: "format" }
  | { readonly kind: "unreachable" };

export interface EndpointForm {
  readonly mode: EndpointMode;
  readonly providerId: string;
  readonly url: string;
  readonly model: string;
  readonly key: string;
  readonly header: boolean;
  readonly headerName: string;
  readonly headerValue: string;
  readonly check: EndpointCheck;
}

const BLANK_FORM: EndpointForm = {
  mode: "custom",
  providerId: "",
  url: "",
  model: "",
  key: "",
  header: false,
  headerName: "X-Api-Key",
  headerValue: "",
  check: { kind: "empty" }
};

export const embeddingProvidersOf = (
  providers: ReadonlyArray<ChatModelEndpoint>
): ReadonlyArray<ChatModelEndpoint> =>
  providers.filter((provider) => provider.capabilities.includes(PROVIDER_CAPABILITY.embeddings));

const defaultEmbeddingModel = (service: ChatEndpointService): string => {
  switch (service) {
    case "openai":
      return "text-embedding-3-small";
    case "gemini":
      return "gemini-embedding-2";
    case "openrouter":
      return ENDPOINT_PRESETS.openrouter.model;
    case "anthropic":
    case "llama.cpp":
    case "custom":
      return "";
  }
};

export function withEndpointProvider(
  form: EndpointForm,
  provider: ChatModelEndpoint,
  saved: ModelEndpoint | null
): EndpointForm {
  const keepsSavedModel = saved?.auth.kind === "provider" && saved.auth.providerId === provider.id;
  return {
    ...form,
    mode: "provider",
    providerId: provider.id,
    model: keepsSavedModel ? saved.model : defaultEmbeddingModel(provider.service),
    check: { kind: "empty" }
  };
}

export function withEndpointMode(
  form: EndpointForm,
  mode: EndpointMode,
  saved: ModelEndpoint | null,
  providers: ReadonlyArray<ChatModelEndpoint>
): EndpointForm {
  if (mode === "provider") {
    const savedAuth = saved?.auth;
    const chosen =
      (savedAuth?.kind === "provider"
        ? providers.find((p) => p.id === savedAuth.providerId)
        : undefined) ?? providers[0];
    return chosen === undefined
      ? { ...form, mode: "provider", providerId: "", model: "", check: { kind: "empty" } }
      : withEndpointProvider(form, chosen, saved);
  }
  if (saved !== null && saved.auth.kind !== "provider") return openForm(saved, providers);
  return {
    ...BLANK_FORM,
    mode: "custom"
  };
}

export function openForm(
  saved: ModelEndpoint | null,
  providers: ReadonlyArray<ChatModelEndpoint> = []
): EndpointForm {
  if (saved === null) {
    const first = providers[0];
    return first !== undefined ? withEndpointProvider(BLANK_FORM, first, null) : BLANK_FORM;
  }
  if (saved.auth.kind === "provider") {
    return {
      ...BLANK_FORM,
      mode: "provider",
      providerId: saved.auth.providerId,
      model: saved.model
    };
  }
  return {
    ...BLANK_FORM,
    mode: "custom",
    url: saved.baseUrl,
    model: saved.model,
    header: saved.auth.kind === "header",
    headerName: saved.auth.kind === "header" ? saved.auth.name : BLANK_FORM.headerName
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
  const model = form.model.trim();
  if (form.mode === "provider") {
    if (form.providerId === "" || model === "") return undefined;
    return {
      source: MODEL_ENDPOINT_SOURCE.provider,
      providerId: form.providerId,
      model
    };
  }
  const url = form.url.trim();
  if (url === "" || model === "") return undefined;
  let auth: Extract<ModelEndpointDraft, { readonly source: "custom" }>["auth"] | undefined;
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
    : {
        source: MODEL_ENDPOINT_SOURCE.custom,
        baseUrl: url,
        format: "openai-embeddings",
        model,
        input: "text",
        auth
      };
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
