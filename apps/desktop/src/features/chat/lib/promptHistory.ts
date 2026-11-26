import { readStored, writeStored } from "@/lib/data/storage";

const STORAGE_KEY = "arden.desktop.promptHistory.v1";
const KEPT = 50;
const SHORTEST = 12;
const LONGEST = 240;
export const RECENT_PROMPTS = 5;

function decodeHistory(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : undefined;
}

export function loadPromptHistory(): string[] {
  return readStored(STORAGE_KEY, decodeHistory) ?? [];
}

export function rememberPrompt(history: ReadonlyArray<string>, sent: string): string[] {
  const text = sent.trim();
  if (text.length < SHORTEST || text.length > LONGEST || text.includes("\n")) return [...history];
  const key = text.toLowerCase();
  const next = [text, ...history.filter((item) => item.toLowerCase() !== key)].slice(0, KEPT);
  writeStored(STORAGE_KEY, next);
  return next;
}

const MENTION_OR_REFERENCE = /(^|\s)[/@]|[{[]/;

export function promptCompletion(
  draft: string,
  history: ReadonlyArray<string>
): string | undefined {
  if (draft.trim().length < 2 || /^\s/.test(draft) || draft.includes("\n")) return undefined;
  if (MENTION_OR_REFERENCE.test(draft)) return undefined;
  const typed = draft.toLowerCase();
  const match = history.find(
    (item) => item.length > draft.length && item.toLowerCase().startsWith(typed)
  );
  return match?.slice(draft.length);
}
