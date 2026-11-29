import type { DependencyList } from "react";
import { useOnChange } from "@/lib/react/observeLayout";

export interface MirrorOptions {
  readonly restartOn?: DependencyList;
  readonly beforePaint?: boolean;
}

export function useMirror<T>(
  value: T,
  write: (value: T) => void,
  { restartOn = [], beforePaint = false }: MirrorOptions = {}
): void {
  useOnChange(
    () => [value, ...restartOn],
    () => {
      write(value);
      return undefined;
    },
    beforePaint
  );
}
