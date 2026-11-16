// Settings → Models → Model servers: the dialog's form, the draft it sends, and every
// sentence the section and the dialog show about a server and its check.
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

export const SERVER_SERVICES: ReadonlyArray<ChatEndpointService> = [
  "llama.cpp",
  "openrouter",
  "custom"
];

export const SERVER_SERVICE_LABEL: Record<ChatEndpointService, string> = {
  "llama.cpp": "llama.cpp",
  openrouter: ENDPOINT_PRESETS.openrouter.label,
  custom: "Custom"
};

/** Where `llama-server` answers when started without `--host`/`--port`. */
export const LLAMA_CPP_ADDRESS = "http://127.0.0.1:8080/v1";

/** The dialog's last check: none yet, running, or why the server was not saved. */
type ServerCheck =
  | { readonly kind: "idle" }
  | { readonly kind: "checking" }
  | { readonly kind: "removing" }
  | { readonly kind: "failed"; readonly failure: ChatEndpointCheckFailure; readonly host: string }
  /** The request itself failed (the engine refused the draft, or did not answer). */
  | { readonly kind: "error"; readonly message: string };

export interface ServerForm {
  readonly service: ChatEndpointService;
  /** Unused for OpenRouter, whose address is fixed. */
  readonly address: string;
  readonly key: string;
  /** The model names as typed: one or several, separated by commas. */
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
    models: saved.service === "llama.cpp" ? "" : saved.models.map((model) => model.id).join(", "),
    check: IDLE
  };
}

/** The form for another service: the saved server's values when it is that service, else blanks. */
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

/** One or several model names separated by commas: trimmed, blanks and repeats dropped. */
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

/** The draft the form sends, or what is still missing before it can be sent. */
export type ReadForm =
  | { readonly kind: "draft"; readonly draft: ChatEndpointDraft }
  | { readonly kind: "missing"; readonly missing: ReadonlyArray<string> };

export function readServerForm(form: ServerForm, saved: ChatModelEndpoint | undefined): ReadForm {
  const baseUrl = baseUrlOf(form);
  // llama.cpp has no Key field: it keeps a key only one saved as llama.cpp already had.
  const key = keyAuth({
    key: form.service === "llama.cpp" ? "" : form.key,
    url: baseUrl,
    savedKeyAt:
      form.service === "llama.cpp" && saved?.service !== "llama.cpp" ? undefined : savedKeyAt(saved)
  });
  const auth = key ?? { kind: "none" as const };
  if (form.service === "llama.cpp")
    return baseUrl === ""
      ? { kind: "missing", missing: ["the address"] }
      : { kind: "draft", draft: { service: "llama.cpp", baseUrl, auth } };
  const models = parseModelNames(form.models);
  const missing = [
    ...(baseUrl === "" ? ["the address"] : []),
    ...(form.service === "openrouter" && key === undefined ? ["the key"] : []),
    ...(models.length === 0 ? ["a model"] : [])
  ];
  if (missing.length > 0) return { kind: "missing", missing };
  return { kind: "draft", draft: { service: form.service, baseUrl, models, auth } };
}

/** Whether the empty Key field sends the saved server's key (`keep`). */
export const serverKeepsKey = (form: ServerForm, saved: ChatModelEndpoint | undefined): boolean =>
  keepsKey({ url: baseUrlOf(form), savedKeyAt: savedKeyAt(saved) });

const baseUrlOf = (form: ServerForm): string =>
  form.service === "openrouter" ? SERVICE_ADDRESS.openrouter : form.address.trim();

const savedKeyAt = (saved: ChatModelEndpoint | undefined): string | undefined =>
  saved?.auth.kind === "bearer" ? saved.baseUrl : undefined;

/** The dialog's check line. */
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
      return form.service === "llama.cpp"
        ? hintWords("Arden reads the model list from the server.")
        : undefined;
    }
  }
}

/** Every check result as its sentence. `host`: the address's host, which unreachable names. */
export function checkWords(check: ChatEndpointCheck, host: string): CheckWords {
  switch (check.result) {
    case "works":
      return hintWords(`Works. ${modelCount(check.models.length)}.`);
    case "key_refused":
      return KEY_REFUSED;
    case "unreachable":
      return unreachableWords(host);
    case "wrong_format":
      return badWords("The answer was not in the OpenAI chat format.");
    case "address_refused":
      return badWords(ADDRESS_REFUSED[check.issue]);
    case "no_tool_calls":
      return badWords(`${check.model} cannot call tools. Arden needs a model that can.`);
    case "window_too_small":
      return badWords(
        `${check.model} has ${aWindow(check.window)}. Arden needs ${windowWords(check.needed)}.`
      );
    case "window_unknown":
      return badWords(
        `The server does not report the window of ${check.model}. Load the model, then check again.`
      );
    case "model_missing":
      return badWords(
        check.model === null
          ? "The server lists no models. Load one, then check again."
          : `The server does not have ${check.model}. Check the name.`
      );
    case "model_taken":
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

/** Why Arden does not offer one of the server's models. */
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

/** A context window in thousands of tokens: 16384 → "16k". */
const windowWords = (tokens: number): string => `${Math.round(tokens / 1024)}k`;

/** "a 16k window", "an 8k window": the article as the number is said. */
const aWindow = (tokens: number): string => {
  const words = windowWords(tokens);
  return `${/^(8|11k|18k)/.test(words) ? "an" : "a"} ${words} window`;
};

const modelCount = (count: number): string => `${count} ${count === 1 ? "model" : "models"}`;

/**
 * The server row's detail. llama.cpp offers what it lists, so the row counts it; OpenRouter
 * and Custom offer the models the owner named, so the row names them. A model the server
 * lists but Arden cannot use is counted, never left out unsaid; the dialog says why.
 */
export function serverDetail(server: ChatModelEndpoint): string {
  const offered =
    server.service === "llama.cpp"
      ? `${modelCount(server.models.length)} on ${server.host}.`
      : `${listWords(server.models.map((model) => model.id))} on ${server.host}.`;
  return server.skipped.length === 0
    ? offered
    : `${offered} ${server.skipped.length} cannot be used.`;
}

/** The row's state: a working server is in use; a failing one says why. */
export type ServerHealth = "works" | "unreachable" | "key_refused";

export const serverHealth = (server: ChatModelEndpoint): ServerHealth =>
  server.health.state === "works" ? "works" : server.health.reason;
