import type { DependencyList } from "react";
import { useOnChange } from "@/lib/react/observeLayout";

export interface FocusWhenOptions {
  readonly restartOn?: DependencyList;
  readonly beforePaint?: boolean;
}

export function useFocusWhen(
  when: boolean,
  focus: () => (() => void) | void,
  { restartOn = [], beforePaint = false }: FocusWhenOptions = {}
): void {
  useOnChange(
    () => [when, ...restartOn],
    () => (when ? (focus() ?? undefined) : undefined),
    beforePaint
  );
}
