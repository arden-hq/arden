import { useLatest } from "@/lib/react/useLatest";

export function useTabDirection(order: readonly string[], current: string): number {
  const index = order.indexOf(current);
  const prev = useLatest(index);
  return index >= prev.current ? 1 : -1;
}
