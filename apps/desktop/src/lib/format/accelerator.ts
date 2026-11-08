/** Helpers for working with Electron accelerator strings (the format
 *  used by `globalShortcut.register`, e.g. "CommandOrControl+Shift+Space"). */

const MAC = typeof navigator !== "undefined" && navigator.platform.toUpperCase().includes("MAC");

// Map DOM `event.key` values to the names Electron expects in
// accelerator strings. Most letters/digits pass through unchanged;
// special keys need explicit mapping.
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

/** Build an Electron accelerator from a KeyboardEvent, or return null
 *  if the chord isn't valid for a global shortcut. Rules:
 *  - Must have at least one non-shift modifier (Cmd/Ctrl/Alt) — the OS
 *    won't register plain letters / Shift-only chords globally. */
export function eventToAccelerator(event: KeyboardEvent): string | null {
  const k = event.key;
  if (k === "Control" || k === "Meta" || k === "Alt" || k === "Shift") return null;

  const mods: string[] = [];
  if (event.metaKey && MAC) mods.push("CommandOrControl");
  else if (event.ctrlKey && !MAC) mods.push("CommandOrControl");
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
  if (MAC) {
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
  return parts.join(" + ");
}
