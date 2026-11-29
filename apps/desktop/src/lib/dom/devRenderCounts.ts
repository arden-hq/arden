const DEV = import.meta.env.DEV !== false;
const counts = new Map<string, number>();

export function recordRender(name: string): void {
  if (!DEV) return;
  counts.set(name, (counts.get(name) ?? 0) + 1);
}

if (DEV) {
  (globalThis as { __ardenRenderCounts?: () => Record<string, number> }).__ardenRenderCounts = () =>
    Object.fromEntries(counts);
}
