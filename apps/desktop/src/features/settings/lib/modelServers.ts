import type { ValueTable } from "@/lib/valueTable";
import type {
  ChatEndpointCheck,
  ChatEndpointCheckFailure,
  ChatEndpointDraft,
  ChatEndpointService,
  ChatEndpointSkip,
  ChatModelEndpoint
} from "@arden-hq/protocol/model-endpoints";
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
import { listWords } from "@arden-hq/std/count";
import { ENDPOINT_PRESETS } from "@/features/settings/lib/endpointForm";
import {
  CHAT_ENDPOINT_CHECK_RESULT,
  CHAT_ENDPOINT_SERVICE,
  CHAT_ENDPOINT_SKIP_REASON,
  CHAT_MODEL_ENDPOINT_AUTH_KIND,
  MODEL_ENDPOINT_HEALTH_STATE
} from "@/lib/protocolValues/model-endpoints";

export const SERVER_SERVICES: ReadonlyArray<ChatEndpointService> = [
  CHAT_ENDPOINT_SERVICE.llamaCpp,
  CHAT_ENDPOINT_SERVICE.openrouter,
  CHAT_ENDPOINT_SERVICE.custom
];

export const SERVER_SERVICE_LABEL: Record<ChatEndpointService, string> = {
  "llama.cpp": "llama.cpp",
  openrouter: ENDPOINT_PRESETS.openrouter.label,
  custom: "Custom"
};

export const LLAMA_CPP_ADDRESS = "http://127.0.0.1:8080/v1";

type ServerCheck =
  | { readonly kind: "idle" }
  | { readonly kind: "checking" }
  | { readonly kind: "removing" }
  | { readonly kind: "failed"; readonly failure: ChatEndpointCheckFailure; readonly host: string }
  | { readonly kind: "error"; readonly message: string };

export const SERVER_CHECK_KIND: ValueTable<ServerCheck["kind"]> = {
  failed: "failed",
  error: "error",
  idle: "idle",
  checking: "checking",
  removing: "removing"
};

export interface ServerForm {
  readonly service: ChatEndpointService;
  readonly address: string;
  readonly key: string;
  readonly models: string;
  readonly check: ServerCheck;
}

const IDLE: ServerCheck = { kind: "idle" };

export function openServerForm(saved: ChatModelEndpoint | undefined): ServerForm {
  if (saved === undefined)
    return { service: "llama.cpp", address: LLAMA_CPP_ADDRESS, key: "", models: "", check: IDLE };
  return {
    service: saved.service,
    address: saved.baseUrl,
    key: "",
    models:
      saved.service === CHAT_ENDPOINT_SERVICE.llamaCpp
        ? ""
        : saved.models.map((model) => model.id).join(", "),
    check: IDLE
  };
}

export function withServerService(
  service: ChatEndpointService,
  saved: ChatModelEndpoint | undefined
): ServerForm {
  if (saved?.service === service) return openServerForm(saved);
  return { ...openServerForm(undefined), service, address: SERVICE_ADDRESS[service] };
}

const SERVICE_ADDRESS: Record<ChatEndpointService, string> = {
  "llama.cpp": LLAMA_CPP_ADDRESS,
  openrouter: ENDPOINT_PRESETS.openrouter.url,
  custom: ""
};

export function parseModelNames(text: string): ReadonlyArray<string> {
  return [
    ...new Set(
      text
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name !== "")
    )
  ];
}

export type ReadForm =
  | { readonly kind: "draft"; readonly draft: ChatEndpointDraft }
  | { readonly kind: "missing"; readonly missing: ReadonlyArray<string> };

export const READ_FORM_KIND: ValueTable<ReadForm["kind"]> = { draft: "draft", missing: "missing" };

export function readServerForm(form: ServerForm, saved: ChatModelEndpoint | undefined): ReadForm {
  const baseUrl = baseUrlOf(form);
  const hasKeyField = form.service !== CHAT_ENDPOINT_SERVICE.llamaCpp;
  const key = keyAuth({
    key: hasKeyField ? form.key : "",
    url: baseUrl,
    savedKeyAt:
      hasKeyField || saved?.service === CHAT_ENDPOINT_SERVICE.llamaCpp
        ? savedKeyAt(saved)
        : undefined
  });
  const auth = key ?? { kind: "none" as const };
  if (form.service === CHAT_ENDPOINT_SERVICE.llamaCpp)
    return baseUrl === ""
      ? { kind: "missing", missing: ["the address"] }
      : { kind: "draft", draft: { service: "llama.cpp", baseUrl, auth } };
  const models = parseModelNames(form.models);
  const missing = [
    ...(baseUrl === "" ? ["the address"] : []),
    ...(form.service === CHAT_ENDPOINT_SERVICE.openrouter && key === undefined ? ["the key"] : []),
    ...(models.length === 0 ? ["a model"] : [])
  ];
  if (missing.length > 0) return { kind: "missing", missing };
  return { kind: "draft", draft: { service: form.service, baseUrl, models, auth } };
}

export const serverKeepsKey = (form: ServerForm, saved: ChatModelEndpoint | undefined): boolean =>
  keepsKey({ url: baseUrlOf(form), savedKeyAt: savedKeyAt(saved) });

const baseUrlOf = (form: ServerForm): string =>
  form.service === CHAT_ENDPOINT_SERVICE.openrouter
    ? SERVICE_ADDRESS.openrouter
    : form.address.trim();

const savedKeyAt = (saved: ChatModelEndpoint | undefined): string | undefined =>
  saved?.auth.kind === CHAT_MODEL_ENDPOINT_AUTH_KIND.bearer ? saved.baseUrl : undefined;

export function serverFormWords(
  form: ServerForm,
  saved: ChatModelEndpoint | undefined
): CheckWords | undefined {
  switch (form.check.kind) {
    case SERVER_CHECK_KIND.checking:
      return CHECKING;
    case SERVER_CHECK_KIND.removing:
      return undefined;
    case SERVER_CHECK_KIND.failed:
      return checkWords(form.check.failure, form.check.host);
    case SERVER_CHECK_KIND.error:
      return badWords(form.check.message);
    case SERVER_CHECK_KIND.idle: {
      const read = readServerForm(form, saved);
      if (read.kind === READ_FORM_KIND.missing) return missingWords(read.missing);
      if (saved !== undefined && saved.skipped.length > 0)
        return hintWords(saved.skipped.map(skipWords).join(" "));
      return form.service === CHAT_ENDPOINT_SERVICE.llamaCpp
        ? hintWords("Arden reads the model list from the server.")
        : undefined;
    }
  }
}

function checkWords(check: ChatEndpointCheck, host: string): CheckWords {
  switch (check.result) {
    case CHAT_ENDPOINT_CHECK_RESULT.works:
      return hintWords(`Works. ${modelCount(check.models.length)}.`);
    case CHAT_ENDPOINT_CHECK_RESULT.keyRefused:
      return KEY_REFUSED;
    case CHAT_ENDPOINT_CHECK_RESULT.unreachable:
      return unreachableWords(host);
    case CHAT_ENDPOINT_CHECK_RESULT.wrongFormat:
      return badWords("The answer was not in the OpenAI chat format.");
    case CHAT_ENDPOINT_CHECK_RESULT.addressRefused:
      return badWords(ADDRESS_REFUSED[check.issue]);
    case CHAT_ENDPOINT_CHECK_RESULT.noToolCalls:
      return badWords(`${check.model} cannot call tools. Arden needs a model that can.`);
    case CHAT_ENDPOINT_CHECK_RESULT.windowTooSmall:
      return badWords(
        `${check.model} has ${aWindow(check.window)}. Arden needs ${windowWords(check.needed)}.`
      );
    case CHAT_ENDPOINT_CHECK_RESULT.windowUnknown:
      return badWords(
        `The server does not report the window of ${check.model}. Load the model, then check again.`
      );
    case CHAT_ENDPOINT_CHECK_RESULT.modelMissing:
      return badWords(
        check.model === null
          ? "The server lists no models. Load one, then check again."
          : `The server does not have ${check.model}. Check the name.`
      );
    case CHAT_ENDPOINT_CHECK_RESULT.modelTaken:
      return badWords(
        `${check.model} is already in Arden’s model list. A model can be on one server only.`
      );
  }
}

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

function skipWords(skip: ChatEndpointSkip): string {
  switch (skip.reason) {
    case CHAT_ENDPOINT_SKIP_REASON.noToolCalls:
      return `${skip.id} cannot call tools.`;
    case CHAT_ENDPOINT_SKIP_REASON.windowTooSmall:
      return `${skip.id} has ${aWindow(skip.window)}.`;
    case CHAT_ENDPOINT_SKIP_REASON.windowUnknown:
      return `The server does not report the window of ${skip.id}.`;
    case CHAT_ENDPOINT_SKIP_REASON.modelTaken:
      return `${skip.id} is already in Arden’s model list.`;
    case CHAT_ENDPOINT_SKIP_REASON.wrongFormat:
      return `The server does not describe ${skip.id} as llama.cpp does.`;
  }
}

const windowWords = (tokens: number): string => `${Math.round(tokens / 1024)}k`;

const SAID_WITH_A_VOWEL = /^(8|11k|18k)/;

const aWindow = (tokens: number): string => {
  const words = windowWords(tokens);
  return `${SAID_WITH_A_VOWEL.test(words) ? "an" : "a"} ${words} window`;
};

const modelCount = (count: number): string => `${count} ${count === 1 ? "model" : "models"}`;

export function serverDetail(server: ChatModelEndpoint): string {
  const offered =
    server.service === CHAT_ENDPOINT_SERVICE.llamaCpp
      ? `${modelCount(server.models.length)} on ${server.host}.`
      : `${listWords(server.models.map((model) => model.id))} on ${server.host}.`;
  return server.skipped.length === 0
    ? offered
    : `${offered} ${server.skipped.length} cannot be used.`;
}

export const SERVER_HEALTH = {
  works: "works",
  unreachable: "unreachable",
  keyRefused: "key_refused"
} as const;
export type ServerHealth = (typeof SERVER_HEALTH)[keyof typeof SERVER_HEALTH];

export const serverHealth = (server: ChatModelEndpoint): ServerHealth =>
  server.health.state === MODEL_ENDPOINT_HEALTH_STATE.works ? "works" : server.health.reason;
