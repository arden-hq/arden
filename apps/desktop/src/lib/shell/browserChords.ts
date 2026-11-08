import { SHORTCUTS } from "@/lib/shell/shortcutTable";

export interface AppChord {
  key: string;
  shift: boolean;
}

interface ChordInput {
  type: string;
  key: string;
  shift: boolean;
  alt: boolean;
  control: boolean;
  meta: boolean;
  isAutoRepeat?: boolean;
}

function pageKeys(shift: boolean): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const entry of SHORTCUTS) {
    if (!("fromBrowserPage" in entry)) continue;
    for (const binding of entry.bindings) {
      if (binding.mods.includes("shift") === shift) keys.add(binding.key.toLowerCase());
    }
  }
  return keys;
}

const PLAIN_KEYS = pageKeys(false);
const SHIFT_KEYS = pageKeys(true);

export function appChord(input: ChordInput, platform: string): AppChord | undefined {
  if (
    (input.type !== "keyDown" && input.type !== "rawKeyDown") ||
    input.alt ||
    input.isAutoRepeat
  ) {
    return undefined;
  }
  const command = platform === "darwin" ? input.meta && !input.control : input.control;
  if (!command) return undefined;
  const key = input.key.toLowerCase();
  const keys = input.shift ? SHIFT_KEYS : PLAIN_KEYS;
  return keys.has(key) ? { key, shift: input.shift } : undefined;
}
