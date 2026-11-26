import { KEY } from "@/lib/dom/keys";
const KEY_NAME_FOR_EVENT_KEY: Record<string, string> = {
  " ": "Space",
  Spacebar: "Space",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Enter: "Return",
  Escape: "Escape",
  Backspace: "Backspace",
  Tab: "Tab",
  Delete: "Delete",
  Insert: "Insert",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Home: "Home",
  End: "End",
  "+": "Plus"
};

export function eventToAccelerator(event: KeyboardEvent): string | null {
  const k = event.key;
  if (k === KEY.control || k === KEY.meta || k === KEY.alt || k === KEY.shift) return null;

  const mods: string[] = [];
  if (event.metaKey) mods.push("CommandOrControl");
  else if (event.ctrlKey) mods.push("Control");
  if (event.altKey) mods.push("Alt");
  if (event.shiftKey) mods.push("Shift");

  if (mods.length === 0) return null;

  let keyName = KEY_NAME_FOR_EVENT_KEY[k];
  if (!keyName) {
    if (k.length === 1) {
      keyName = /[a-z]/i.test(k) ? k.toUpperCase() : k;
    } else if (/^F\d+$/.test(k)) {
      keyName = k;
    } else {
      return null;
    }
  }

  return [...mods, keyName].join("+");
}

export function formatAccelerator(accelerator: string): string {
  if (!accelerator) return "Disabled";
  const parts = accelerator.split("+");
  const sym: Record<string, string> = {
    CommandOrControl: "⌘",
    CmdOrCtrl: "⌘",
    Command: "⌘",
    Cmd: "⌘",
    Control: "⌃",
    Ctrl: "⌃",
    Alt: "⌥",
    Option: "⌥",
    Shift: "⇧",
    Return: "↩",
    Enter: "↩",
    Escape: "⎋",
    Backspace: "⌫",
    Delete: "⌦",
    Tab: "⇥",
    Up: "↑",
    Down: "↓",
    Left: "←",
    Right: "→"
  };
  return parts.map((p) => sym[p] ?? p).join("");
}
