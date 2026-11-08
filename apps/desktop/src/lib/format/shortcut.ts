const MODIFIERS = /[⌘⇧⌥⌃]/g;

export function shortcutKeys(shortcut: string | undefined): string[] {
  if (!shortcut) return [];
  if (shortcut.includes(" + ")) return shortcut.split(" + ").filter(Boolean);
  if (shortcut.includes(" ")) return shortcut.split(" ").filter(Boolean);
  if (shortcut.length > 1 && shortcut.includes("+") && !shortcut.endsWith("++") && shortcut !== "+")
    return shortcut.split("+").filter(Boolean);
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
