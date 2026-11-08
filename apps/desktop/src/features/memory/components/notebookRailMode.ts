import { readStoredText, writeStoredText } from "@/lib/data/storage";

const RAIL_MODE_KEY = "arden.desktop.memory.railMode";

const RAIL_MODES = ["files", "notebook"] as const;

export function loadRailMode(): MemoryRailMode {
  return readStoredText(RAIL_MODE_KEY) === "notebook" ? "notebook" : "files";
}

export function persistRailMode(mode: MemoryRailMode): void {
  writeStoredText(RAIL_MODE_KEY, mode);
}

export type MemoryRailMode = (typeof RAIL_MODES)[number];
