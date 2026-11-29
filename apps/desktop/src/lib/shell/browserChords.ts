import { SHORTCUTS } from "@/lib/shell/shortcutTable";

const KEY_DOWN_INPUT_TYPES: ReadonlySet<string> = new Set(["keyDown", "rawKeyDown"]);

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

export function appChord(input: ChordInput): AppChord | undefined {
  if (!KEY_DOWN_INPUT_TYPES.has(input.type) || input.alt || input.isAutoRepeat) {
    return undefined;
  }
  if (!input.meta || input.control) return undefined;
  const key = input.key.toLowerCase();
  const keys = input.shift ? SHIFT_KEYS : PLAIN_KEYS;
  return keys.has(key) ? { key, shift: input.shift } : undefined;
}
