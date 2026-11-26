import type { DependencyList } from "react";
import { useOnChange } from "@/lib/react/observeLayout";

export function useAsyncWork(
  work: (signal: AbortSignal) => Promise<unknown> | void,
  deps: DependencyList
): void {
  useOnChange(
    () => deps,
    () => {
      const controller = new AbortController();
      void work(controller.signal);
      return () => controller.abort();
    },
    false
  );
}
