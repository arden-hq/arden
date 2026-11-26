import type { DependencyList } from "react";
import { useOnChange } from "@/lib/react/observeLayout";

export type Unsubscribe = () => void;

export function useSubscription(subscribe: () => Unsubscribe | void, deps: DependencyList): void {
  useOnChange(
    () => deps,
    () => subscribe() ?? undefined,
    false
  );
}
