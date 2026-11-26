const MODIFIERS = /[⌘⇧⌥⌃]/g;
const SHORTCUT_SEPARATOR = { spacedPlus: " + ", space: " ", plus: "+" } as const;
type ShortcutSeparator = (typeof SHORTCUT_SEPARATOR)[keyof typeof SHORTCUT_SEPARATOR];
const SPLIT_FIRST: readonly ShortcutSeparator[] = [
  SHORTCUT_SEPARATOR.spacedPlus,
  SHORTCUT_SEPARATOR.space
];

export function shortcutKeys(shortcut: string | undefined): string[] {
  if (!shortcut) return [];
  for (const separator of SPLIT_FIRST)
    if (shortcut.includes(separator)) return shortcut.split(separator).filter(Boolean);
  if (
    shortcut.length > 1 &&
    shortcut.includes(SHORTCUT_SEPARATOR.plus) &&
    !shortcut.endsWith(SHORTCUT_SEPARATOR.plus.repeat(2)) &&
    shortcut !== SHORTCUT_SEPARATOR.plus
  )
    return shortcut.split(SHORTCUT_SEPARATOR.plus).filter(Boolean);
  const modifiers = shortcut.match(MODIFIERS) ?? [];
  const key = shortcut.replace(MODIFIERS, "");
  return key ? [...modifiers, key] : modifiers;
}

const ARIA_KEY: Readonly<Record<string, string>> = {
  "⌘": "Meta",
  Ctrl: "Control",
  "⇧": "Shift",
  "⌥": "Alt",
  "⌃": "Control",
  "↵": "Enter",
  "↩": "Enter",
  "⎋": "Escape",
  "⌫": "Backspace",
  "⇥": "Tab"
};

export function ariaShortcut(shortcut: string | readonly string[] | undefined): string | undefined {
  const keys =
    typeof shortcut === "string" || shortcut === undefined ? shortcutKeys(shortcut) : shortcut;
  return keys.length === 0 ? undefined : keys.map((key) => ARIA_KEY[key] ?? key).join("+");
}
