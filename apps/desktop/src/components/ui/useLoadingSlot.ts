import { useDepsChanged } from "@/hooks/useDepsChanged";
import { HOLD } from "@/lib/motion/tokens";
import { useState, useEffect } from "react";

export function useLoadingSlot(
  loading: boolean,
  { delay = HOLD.grace, minVisible = HOLD.loaderMin }: { delay?: number; minVisible?: number } = {}
): { shown: boolean; holding: boolean } {
  const [shownAt, setShownAt] = useState<number | null>(null);
  const [holding, setHolding] = useState(loading);

  const slotChanged = useDepsChanged([delay, loading, minVisible, shownAt]);
  if (slotChanged) {
    if (loading) setHolding(true);
    else if (shownAt === null) setHolding(false);
  }
  useEffect(() => {
    if (loading) {
      if (shownAt !== null) return;
      const arm = setTimeout(() => setShownAt(performance.now()), delay * 1000);
      return () => clearTimeout(arm);
    }
    if (shownAt === null) return;
    const remaining = Math.max(0, minVisible * 1000 - (performance.now() - shownAt));
    const release = setTimeout(() => {
      setShownAt(null);
      setHolding(false);
    }, remaining);
    return () => clearTimeout(release);
  }, [delay, loading, minVisible, shownAt]);

  return { shown: shownAt !== null, holding };
}
