import {
  MODEL_ENDPOINT_RESULT,
  type ChatEndpointCheck,
  type ChatEndpointCheckFailure,
  type ChatEndpointDraft,
  type ChatEndpointService,
  type ChatEndpointSkip,
  type ChatModelEndpoint
} from "@arden-hq/protocol/model-endpoints";
import { countOf, listWords } from "@arden-hq/std/count";
import {
  badWords,
  CHECKING,
  hintWords,
  KEY_REFUSED,
  keepsKey,
  keyAuth,
  missingWords,
  unreachableWords,
  type CheckWords
} from "@/features/settings/lib/endpointCheck";
import { ENDPOINT_PRESETS } from "@/features/settings/lib/endpointForm";

export const SERVER_SERVICES: ReadonlyArray<ChatEndpointService> = [
  "openai",
  "anthropic",
  "gemini",
  "openrouter",
  "llama.cpp",
  "custom"
];
export const SERVER_SERVICE_LABEL: Record<ChatEndpointService, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Gemini",
  openrouter: ENDPOINT_PRESETS.openrouter.label,
  "llama.cpp": "llama.cpp",
  custom: "Custom"
};
export const LLAMA_CPP_ADDRESS = "http://127.0.0.1:8080/v1";

const SERVICE_ADDRESS: Record<ChatEndpointService, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  openrouter: ENDPOINT_PRESETS.openrouter.url,
  "llama.cpp": LLAMA_CPP_ADDRESS,
  custom: ""
};
export const isHostedService = (service: ChatEndpointService): boolean =>
  service === "openai" ||
  service === "anthropic" ||
  service === "gemini" ||
  service === "openrouter";
export const isAutoDiscoverApi = (service: ChatEndpointService): boolean =>
  service === "openai" || service === "anthropic" || service === "gemini";

const ADDRESS_REFUSED: Record<
  Extract<ChatEndpointCheck, { readonly result: "address_refused" }>["issue"],
  string
> = {
  invalid: "This is not a web address. Start it with http:// or https://.",
  credentials: "Take the name and password out of the address.",
  fragment: "Take the part after # out of the address.",
  query: "Take the part after ? out of the address.",
  insecure: "Arden sends a key only over https://, or to this Mac."
};
const SAID_WITH_A_VOWEL = /^(8|11k|18k)/;

type ServerCheck =
  | { readonly kind: "idle" }
  | { readonly kind: "checking" }
  | { readonly kind: "removing" }
  | { readonly kind: "failed"; readonly failure: ChatEndpointCheckFailure; readonly host: string }
  | { readonly kind: "error"; readonly message: string };

export interface ServerForm {
  readonly service: ChatEndpointService;
  readonly address: string;
  readonly key: string;
  readonly models: string;
  readonly check: ServerCheck;
}

export type ReadForm =
  | { readonly kind: "draft"; readonly draft: ChatEndpointDraft }
  | { readonly kind: "missing"; readonly missing: ReadonlyArray<string> };

export type ServerHealth = "works" | "unreachable" | "key_refused";

const IDLE: ServerCheck = { kind: "idle" };
const baseUrlOf = (form: ServerForm): string =>
  isHostedService(form.service) ? SERVICE_ADDRESS[form.service] : form.address.trim();
const savedKeyAt = (saved: ChatModelEndpoint | undefined): string | undefined =>
  saved?.auth.kind === "bearer" ? saved.baseUrl : undefined;
const windowWords = (tokens: number): string => `${Math.round(tokens / 1024)}k`;
const aWindow = (tokens: number): string => {
  const words = windowWords(tokens);
  return `${SAID_WITH_A_VOWEL.test(words) ? "an" : "a"} ${words} window`;
};

export function openServerForm(
  saved: ChatModelEndpoint | undefined,
  initialService: ChatEndpointService = "openai"
): ServerForm {
  if (saved === undefined) {
    return {
      service: initialService,
      address: SERVICE_ADDRESS[initialService],
      key: "",
      models: "",
      check: IDLE
    };
  }
  return {
    service: saved.service,
    address: saved.baseUrl,
    key: "",
    models: saved.service === "llama.cpp" ? "" : saved.models.map((model) => model.id).join(", "),
    check: IDLE
  };
}

export function withServerService(
  service: ChatEndpointService,
  saved: ChatModelEndpoint | undefined
): ServerForm {
  if (saved?.service === service) return openServerForm(saved);
  return openServerForm(undefined, service);
}

export const parseModelNames = (text: string): ReadonlyArray<string> => [
  ...new Set(
    text
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== "")
  )
];

export function readServerForm(form: ServerForm, saved: ChatModelEndpoint | undefined): ReadForm {
  const baseUrl = baseUrlOf(form);
  const hasKeyField = form.service !== "llama.cpp";
  const key = keyAuth({
    key: hasKeyField ? form.key : "",
    url: baseUrl,
    savedKeyAt: hasKeyField || saved?.service === "llama.cpp" ? savedKeyAt(saved) : undefined
  });
  const auth = key ?? { kind: "none" as const };
  if (form.service === "llama.cpp")
    return baseUrl === ""
      ? { kind: "missing", missing: ["the address"] }
      : { kind: "draft", draft: { service: "llama.cpp", baseUrl, auth } };
  const models = parseModelNames(form.models);
  const needsKey = isHostedService(form.service);
  const needsModels = form.service === "openrouter" || form.service === "custom";
  const missing = [
    ...(baseUrl === "" ? ["the address"] : []),
    ...(needsKey && key === undefined ? ["the key"] : []),
    ...(needsModels && models.length === 0 ? ["a model"] : [])
  ];
  return missing.length > 0
    ? { kind: "missing", missing }
    : { kind: "draft", draft: { service: form.service, baseUrl, models, auth } };
}

export const serverKeepsKey = (form: ServerForm, saved: ChatModelEndpoint | undefined): boolean =>
  keepsKey({ url: baseUrlOf(form), savedKeyAt: savedKeyAt(saved) });

function skipWords(skip: ChatEndpointSkip): string {
  switch (skip.reason) {
    case "no_tool_calls":
      return `${skip.id} cannot call tools.`;
    case "window_too_small":
      return `${skip.id} has ${aWindow(skip.window)}.`;
    case "window_unknown":
      return `The server does not report the window of ${skip.id}.`;
    case "model_taken":
      return `${skip.id} is already in Arden’s model list.`;
    case "wrong_format":
      return `The server does not describe ${skip.id} as llama.cpp does.`;
  }
}

function checkWords(check: ChatEndpointCheck, host: string): CheckWords {
  switch (check.result) {
    case MODEL_ENDPOINT_RESULT.works:
      return hintWords(`Works. ${countOf(check.models.length, "model")}.`);
    case MODEL_ENDPOINT_RESULT.keyRefused:
      return KEY_REFUSED;
    case MODEL_ENDPOINT_RESULT.unreachable:
      return unreachableWords(host);
    case MODEL_ENDPOINT_RESULT.wrongFormat:
      return badWords("The answer was not in the expected model format.");
    case MODEL_ENDPOINT_RESULT.addressRefused:
      return badWords(ADDRESS_REFUSED[check.issue]);
    case MODEL_ENDPOINT_RESULT.noToolCalls:
      return badWords(`${check.model} cannot call tools. Arden needs a model that can.`);
    case MODEL_ENDPOINT_RESULT.windowTooSmall:
      return badWords(
        `${check.model} has ${aWindow(check.window)}. Arden needs ${windowWords(check.needed)}.`
      );
    case MODEL_ENDPOINT_RESULT.windowUnknown:
      return badWords(
        `The server does not report the window of ${check.model}. Load the model, then check again.`
      );
    case MODEL_ENDPOINT_RESULT.noModel:
      return badWords("No usable models were found.");
    case MODEL_ENDPOINT_RESULT.modelMissing:
      return badWords(`The provider does not have ${check.model}. Check the name.`);
    case MODEL_ENDPOINT_RESULT.modelTaken:
      return badWords(
        `${check.model} is already in Arden’s model list. A model can be on one provider only.`
      );
  }
}

export function serverFormWords(
  form: ServerForm,
  saved: ChatModelEndpoint | undefined
): CheckWords | undefined {
  switch (form.check.kind) {
    case "checking":
      return CHECKING;
    case "removing":
      return undefined;
    case "failed":
      return checkWords(form.check.failure, form.check.host);
    case "error":
      return badWords(form.check.message);
    case "idle": {
      const read = readServerForm(form, saved);
      if (read.kind === "missing") return missingWords(read.missing);
      if (saved !== undefined && saved.skipped.length > 0)
        return hintWords(saved.skipped.map(skipWords).join(" "));
      if (form.service === "llama.cpp")
        return hintWords("Arden reads the model list from the server.");
      if (isAutoDiscoverApi(form.service) && form.models.trim() === "")
        return hintWords("Leave models empty to use the account’s available models.");
      return undefined;
    }
  }
}

export function serverDetail(server: ChatModelEndpoint): string {
  const offered =
    server.service === "llama.cpp" || isAutoDiscoverApi(server.service)
      ? `${countOf(server.models.length, "model")} on ${server.host}.`
      : `${listWords(server.models.map((model) => model.id))} on ${server.host}.`;
  return server.skipped.length === 0
    ? offered
    : `${offered} ${server.skipped.length} cannot be used.`;
}

export const serverHealth = (server: ChatModelEndpoint): ServerHealth =>
  server.health.state === "works" ? "works" : server.health.reason;
