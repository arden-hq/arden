import { isWindowPresented } from "@/lib/dom/windowPresentation";
const FOCUS_REFRESH_STALE_MS = 30_000;

export function refreshWhenStale(
  refresh: () => void,
  {
    staleMs = FOCUS_REFRESH_STALE_MS,
    now = Date.now
  }: { staleMs?: number; now?: () => number } = {}
): () => void {
  let readAt = now();
  return () => {
    if (!isWindowPresented() || now() - readAt < staleMs) return;
    readAt = now();
    refresh();
  };
}
