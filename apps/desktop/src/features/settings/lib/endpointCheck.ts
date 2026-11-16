// What every endpoint form shares: the key it sends, and the words of its check line.
// The search/decision endpoint form (`endpointForm.ts`) and the model server dialog
// (`modelServers.ts`) both read these, so one rule decides a kept key and one voice says a check.
import { listWords } from "@arden-hq/std/count";

/** How a check line reads: a plain hint or result, the running "Checking…", or a failure. */
export interface CheckWords {
  readonly tone: "hint" | "running" | "bad";
  readonly text: string;
}

export const hintWords = (text: string): CheckWords => ({ tone: "hint", text });
export const badWords = (text: string): CheckWords => ({ tone: "bad", text });

export const CHECKING: CheckWords = { tone: "running", text: "Checking…" };
export const KEY_REFUSED: CheckWords = badWords("The service did not accept the key.");
export const unreachableWords = (host: string): CheckWords =>
  badWords(`Arden could not reach ${host}.`);

/** "Add the key and a model to check." from what is still missing, in form order. */
export function missingWords(parts: ReadonlyArray<string>): CheckWords {
  return hintWords(`Add ${listWords(parts)} to check.`);
}

export const sameOrigin = (left: string, right: string): boolean =>
  URL.parse(left)?.origin === URL.parse(right)?.origin;

/**
 * Whether an untouched key field keeps the saved key: one is saved (`savedKeyAt` is the
 * address it was saved for) and the address still has that origin, so the key is not
 * sent somewhere new.
 */
export const keepsKey = ({ url, savedKeyAt }: KeySource): boolean =>
  savedKeyAt !== undefined && sameOrigin(savedKeyAt, url);

/** The key to send: the typed one, the saved one (`keep`), or none yet (undefined). */
export function keyAuth({
  key,
  url,
  savedKeyAt
}: KeySource & { readonly key: string }):
  | { readonly kind: "bearer"; readonly apiKey: string }
  | { readonly kind: "keep" }
  | undefined {
  if (key !== "") return { kind: "bearer", apiKey: key };
  return keepsKey({ url, savedKeyAt }) ? { kind: "keep" } : undefined;
}

interface KeySource {
  readonly url: string;
  /** The address of the saved endpoint that has a key; undefined when none is saved. */
  readonly savedKeyAt: string | undefined;
}
