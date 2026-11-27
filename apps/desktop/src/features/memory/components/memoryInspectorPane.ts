import { readStoredText, writeStoredText } from "@/lib/data/storage";

export type MemoryInspectorPane = "links" | "activity";

const PANE_STORAGE_KEY = "arden.desktop.memory.ctxPane";

export function loadMemoryInspectorPane(): MemoryInspectorPane {
  const value = readStoredText(PANE_STORAGE_KEY);
  return value === "links" || value === "activity" ? value : "links";
}

export function persistMemoryInspectorPane(value: MemoryInspectorPane): void {
  writeStoredText(PANE_STORAGE_KEY, value);
}
