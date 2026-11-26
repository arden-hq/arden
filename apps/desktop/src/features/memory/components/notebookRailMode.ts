import { readStoredText, writeStoredText } from "@/lib/data/storage";

const RAIL_MODE_KEY = "arden.desktop.memory.railMode";

export function loadRailMode(): MemoryRailMode {
  return readStoredText(RAIL_MODE_KEY) === MEMORY_RAIL_MODE.notebook
    ? MEMORY_RAIL_MODE.notebook
    : MEMORY_RAIL_MODE.files;
}

export function persistRailMode(mode: MemoryRailMode): void {
  writeStoredText(RAIL_MODE_KEY, mode);
}

export type MemoryRailMode = (typeof MEMORY_RAIL_MODE)[keyof typeof MEMORY_RAIL_MODE];

export const MEMORY_RAIL_MODE = { files: "files", notebook: "notebook" } as const;
