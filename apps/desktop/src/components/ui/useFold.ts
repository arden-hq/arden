import { useState } from "react";
import { LIST_ROWS_CAP } from "@/components/ui/ListRow";

export function useFold<T>(
  items: readonly T[],
  { cap = LIST_ROWS_CAP, step }: { cap?: number; step?: number } = {}
): { shown: readonly T[]; hidden: number; unfold: () => void } {
  const [count, setCount] = useState(cap);
  const shown = items.length > count ? items.slice(0, count) : items;
  return {
    shown,
    hidden: items.length - shown.length,
    unfold: () => setCount((current) => (step === undefined ? Infinity : current + step))
  };
}
