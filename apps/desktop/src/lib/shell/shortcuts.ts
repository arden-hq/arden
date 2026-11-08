import { IS_DESKTOP_MAC } from "@/lib/dom/platform";
import {
  SHORTCUTS,
  type ShortcutBinding,
  type ShortcutEntry,
  type ShortcutId
} from "@/lib/shell/shortcutTable";

const BY_ID: ReadonlyMap<string, ShortcutEntry> = new Map(
  SHORTCUTS.map((entry) => [entry.id, entry])
);

function shortcutEntry(id: ShortcutId): ShortcutEntry {
  const entry = BY_ID.get(id);
  if (entry === undefined) throw new Error(`No shortcut ${id}`);
  return entry;
}

const MAC_KEYS: Readonly<Record<string, string>> = { enter: "↩" };
const OTHER_KEYS: Readonly<Record<string, string>> = { enter: "Enter" };

function bindingKeys(binding: ShortcutBinding): string[] {
  const keys: string[] = [];
  if (IS_DESKTOP_MAC) {
    if (binding.mods.includes("alt")) keys.push("⌥");
    if (binding.mods.includes("shift")) keys.push("⇧");
    if (binding.mods.includes("mod")) keys.push("⌘");
  } else {
    if (binding.mods.includes("mod")) keys.push("Ctrl");
    if (binding.mods.includes("alt")) keys.push("Alt");
    if (binding.mods.includes("shift")) keys.push("Shift");
  }
  const named = (IS_DESKTOP_MAC ? MAC_KEYS : OTHER_KEYS)[binding.key.toLowerCase()];
  keys.push(named ?? binding.key.toUpperCase());
  return keys;
}

const chord = (binding: ShortcutBinding): string =>
  bindingKeys(binding).join(IS_DESKTOP_MAC ? "" : "+");

export function shortcutLabel(id: ShortcutId, index?: number): string {
  const { bindings } = shortcutEntry(id);
  if (index !== undefined) {
    const picked = bindings[index];
    return picked === undefined ? "" : chord(picked);
  }
  const first = bindings[0];
  const last = bindings.at(-1);
  if (first === undefined || last === undefined) return "";
  if (bindings.length > 3 && /^\d$/.test(first.key)) return `${chord(first)}–${chord(last)}`;
  return bindings.map(chord).join(" / ");
}

export const ENTER_KEY = IS_DESKTOP_MAC ? "↩" : "Enter";
export const ESCAPE_KEY = "Esc";

export function shortcutKeyList(id: ShortcutId): string[] {
  const first = shortcutEntry(id).bindings[0];
  return first === undefined ? [] : bindingKeys(first);
}

export function shortcutCaps(id: ShortcutId): string[] {
  const first = shortcutEntry(id).bindings[0];
  return first === undefined ? [] : bindingKeys(first);
}

const GROUP_ORDER: ReadonlyArray<ShortcutEntry["group"]> = [
  "Navigate",
  "Chat",
  "Find",
  "Memory",
  "Window",
  "App"
];

export function shortcutGroups(): ReadonlyArray<{
  readonly group: ShortcutEntry["group"];
  readonly rows: ReadonlyArray<{
    readonly id: ShortcutId;
    readonly label: string;
    readonly keys: string;
  }>;
}> {
  return GROUP_ORDER.flatMap((group) => {
    const rows = SHORTCUTS.filter((entry) => entry.group === group).map((entry) => ({
      id: entry.id,
      label: entry.label,
      keys: shortcutLabel(entry.id)
    }));
    return rows.length === 0 ? [] : [{ group, rows }];
  });
}
