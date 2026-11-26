import { useCallback, useSyncExternalStore } from "react";

function matchesNow(queryText: string): boolean {
  return typeof window.matchMedia === "function" ? window.matchMedia(queryText).matches : false;
}

export function useMediaQuery(queryText: string): boolean {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (typeof window.matchMedia !== "function") return () => undefined;
      const query = window.matchMedia(queryText);
      query.addEventListener("change", notify);
      return () => query.removeEventListener("change", notify);
    },
    [queryText]
  );
  return useSyncExternalStore(
    subscribe,
    () => matchesNow(queryText),
    () => false
  );
}
