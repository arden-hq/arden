const listeners = new Set<() => void>();
let rootWatch: MutationObserver | undefined;

export function notifyThemeChange(): void {
  for (const listener of listeners) listener();
}

export function onThemeChange(listener: () => void): () => void {
  listeners.add(listener);
  if (rootWatch === undefined) {
    rootWatch = new MutationObserver(notifyThemeChange);
    rootWatch.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"]
    });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    rootWatch?.disconnect();
    rootWatch = undefined;
  };
}
