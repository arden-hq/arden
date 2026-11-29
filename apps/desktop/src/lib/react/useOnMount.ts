import { useOnChange } from "@/lib/react/observeLayout";

const ONCE: readonly [] = [];

export function useOnMount(run: () => (() => void) | void): void {
  useOnChange(
    () => ONCE,
    () => run() ?? undefined,
    false
  );
}
