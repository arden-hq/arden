import { listWords } from "@arden-hq/std/count";

export interface CheckWords {
  readonly tone: CheckWordsTone;
  readonly text: string;
}

export const CHECK_WORDS_TONE = { hinted: "hint", running: "running", bad: "bad" } as const;
type CheckWordsTone = (typeof CHECK_WORDS_TONE)[keyof typeof CHECK_WORDS_TONE];

export const hintWords = (text: string): CheckWords => ({ tone: "hint", text });
export const badWords = (text: string): CheckWords => ({ tone: "bad", text });

export const CHECKING: CheckWords = { tone: "running", text: "Checking…" };
export const KEY_REFUSED: CheckWords = badWords("The service did not accept the key.");
export const unreachableWords = (host: string): CheckWords =>
  badWords(`Arden could not reach ${host}.`);

export function missingWords(parts: ReadonlyArray<string>): CheckWords {
  return hintWords(`Add ${listWords(parts)} to check.`);
}

export const sameOrigin = (left: string, right: string): boolean =>
  URL.parse(left)?.origin === URL.parse(right)?.origin;

export const keepsKey = ({ url, savedKeyAt }: KeySource): boolean =>
  savedKeyAt !== undefined && sameOrigin(savedKeyAt, url);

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
  readonly savedKeyAt: string | undefined;
}
