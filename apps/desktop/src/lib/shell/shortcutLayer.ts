import { isTextEntry } from "@/lib/dom/keyboard";
import { SHORTCUTS, type ShortcutBinding, type ShortcutId } from "@/lib/shell/shortcutTable";
import { useSubscription } from "@/lib/react/useSubscription";
import { useLatest } from "@/lib/react/useLatest";

type ShortcutHandler = (event: KeyboardEvent, index: number) => boolean;

function matchesBinding(event: KeyboardEvent, binding: ShortcutBinding): boolean {
  if (event.isComposing || event.keyCode === 229) return false;
  if ((event.metaKey || event.ctrlKey) !== binding.mods.includes("mod")) return false;
  if (event.shiftKey !== binding.mods.includes("shift")) return false;
  if (event.altKey !== binding.mods.includes("alt")) return false;
  if (binding.code !== undefined) return event.code === binding.code;
  return event.key.toLowerCase() === binding.key.toLowerCase();
}

const handlers = new Map<ShortcutId, ShortcutHandler[]>();
const fallbacks: Array<(event: KeyboardEvent) => void> = [];

function inEditable(event: KeyboardEvent): boolean {
  return isTextEntry(event.target) || isTextEntry(document.activeElement);
}

const PHASE = { capture: "capture", bubble: "bubble" } as const;
type Phase = (typeof PHASE)[keyof typeof PHASE];

function dispatch(event: KeyboardEvent, phase: Phase): boolean {
  for (const entry of SHORTCUTS) {
    const stack = handlers.get(entry.id);
    if (stack === undefined || stack.length === 0) continue;
    if ("capture" in entry !== (phase === PHASE.capture)) continue;
    if (event.repeat && !("repeat" in entry)) continue;
    const index = entry.bindings.findIndex((binding) => matchesBinding(event, binding));
    if (index < 0) continue;
    if ("skipInEditable" in entry && inEditable(event)) continue;
    for (const handler of [...stack].reverse()) {
      if (!handler(event, index)) continue;
      if (phase === PHASE.capture) event.stopImmediatePropagation();
      return true;
    }
  }
  return false;
}

const onCapture = (event: KeyboardEvent): void => void dispatch(event, "capture");
const onBubble = (event: KeyboardEvent): void => {
  if (dispatch(event, "bubble")) return;
  for (const fallback of fallbacks) fallback(event);
};

let listening = 0;

function listen(): () => void {
  if (listening++ === 0) {
    window.addEventListener("keydown", onCapture, true);
    window.addEventListener("keydown", onBubble);
  }
  return () => {
    if (--listening === 0) {
      window.removeEventListener("keydown", onCapture, true);
      window.removeEventListener("keydown", onBubble);
    }
  };
}

export function useShortcut(id: ShortcutId, handler: ShortcutHandler, enabled = true): void {
  const latest = useLatest(handler);
  useSubscription(() => {
    if (!enabled) return;
    const run: ShortcutHandler = (event, index) => latest.current(event, index);
    handlers.set(id, [...(handlers.get(id) ?? []), run]);
    const stop = listen();
    return () => {
      stop();
      const rest = (handlers.get(id) ?? []).filter((each) => each !== run);
      if (rest.length === 0) handlers.delete(id);
      else handlers.set(id, rest);
    };
  }, [id, enabled]);
}

export function useUnhandledKey(handler: (event: KeyboardEvent) => void): void {
  const latest = useLatest(handler);
  useSubscription(() => {
    const run = (event: KeyboardEvent): void => latest.current(event);
    fallbacks.push(run);
    const stop = listen();
    return () => {
      stop();
      fallbacks.splice(fallbacks.indexOf(run), 1);
    };
  }, []);
}
