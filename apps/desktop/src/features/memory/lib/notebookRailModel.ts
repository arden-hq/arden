import { markdownWords } from "@arden-hq/protocol/chat";
import { readStored, writeStored } from "@/lib/data/storage";
import { stripCites } from "@/features/memory/lib/format";
import type { MemoryArtifactSummary } from "@/features/memory/lib/notebookTypes";
import { displayTitle } from "@/features/memory/lib/workspaceTree";

export const OPEN_FOLDERS_KEY = "arden.desktop.memory.files.open";

export const NOTEBOOK_COLLAPSED_KEY = "arden.desktop.memory.notebook.collapsed";

export const FOLDER_PAGE_CAP = 8;

export const SEARCH_RESULT_CAP = 30;

export function loadStringSet(key: string): Set<string> {
  const stored = readStored(key, (parsed) =>
    Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string")
      : undefined
  );
  return new Set(stored);
}

export function persistStringSet(key: string, value: Set<string>): void {
  writeStored(key, [...value]);
}

export function normalizeSearchText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase();
}

export function matchesSearch(artifact: MemoryArtifactSummary, tokens: string[]): boolean {
  const searchable = normalizeSearchText(`${displayTitle(artifact)} ${artifact.path}`);
  return tokens.every((token) => searchable.includes(token));
}

export function ancestorsOf(path: string): string[] {
  return path
    .split("/")
    .slice(0, -1)
    .map((_, index, parts) => `${parts.slice(0, index + 1).join("/")}/`);
}

export function summaryLine(artifact: MemoryArtifactSummary): string {
  return markdownWords(stripCites(artifact.snippet ?? artifact.summary ?? ""))
    .replace(
      /\s*\((?:from [a-z0-9_.:-]+(?: \+ [a-z0-9_.:-]+)*|inferred(?: \+ [a-z0-9_.:-]+)*)\)/g,
      ""
    )
    .trim();
}
