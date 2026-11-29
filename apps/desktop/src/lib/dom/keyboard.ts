const TEXT_ENTRY_TAGS: ReadonlySet<string> = new Set(["INPUT", "TEXTAREA", "SELECT"]);

export function isTextEntry(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || TEXT_ENTRY_TAGS.has(target.tagName))
  );
}

const ACTIVATES_ON_SPACE = [
  "button",
  "summary",
  '[role="button"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="radio"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="tab"]'
].join(", ");

function spaceActivates(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(ACTIVATES_ON_SPACE) !== null;
}

export function redirectsTypingToComposer(event: KeyboardEvent, focused: Element | null): boolean {
  if (event.isComposing || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey)
    return false;
  if (event.key.length !== 1) return false;
  if (isTextEntry(focused)) return false;
  if (event.key === " " && spaceActivates(focused)) return false;
  return true;
}

export function rovingIndex({
  key,
  current,
  count,
  forward
}: {
  key: string;
  current: number;
  count: number;
  forward: string;
}): number {
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === forward) return (current + 1) % count;
  return (current - 1 + count) % count;
}

export function isImeKey(event: { nativeEvent: KeyboardEvent }): boolean {
  return event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
}
