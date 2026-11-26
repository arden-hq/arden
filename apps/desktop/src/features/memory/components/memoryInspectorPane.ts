import { readStoredText, writeStoredText } from "@/lib/data/storage";

export const INSPECTOR_PANE = { links: "links", activity: "activity" } as const;
export type MemoryInspectorPane = (typeof INSPECTOR_PANE)[keyof typeof INSPECTOR_PANE];

const PANE_STORAGE_KEY = "arden.desktop.memory.ctxPane";

export function loadMemoryInspectorPane(): MemoryInspectorPane {
  const value = readStoredText(PANE_STORAGE_KEY);
  return value === INSPECTOR_PANE.links || value === INSPECTOR_PANE.activity
    ? value
    : INSPECTOR_PANE.links;
}

export function persistMemoryInspectorPane(value: MemoryInspectorPane): void {
  writeStoredText(PANE_STORAGE_KEY, value);
}
