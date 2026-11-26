import { useDepsChanged } from "@/hooks/useDepsChanged";
import { HOLD } from "@/lib/motion/tokens";
import { useState } from "react";
import { useTimeout } from "@/lib/react/useTimeout";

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
  useTimeout(() => setShownAt(Date.now()), loading && shownAt === null ? delay * 1000 : null);
  useTimeout(
    () => {
      setShownAt(null);
      setHolding(false);
    },
    !loading && shownAt !== null ? { at: shownAt + minVisible * 1000 } : null
  );

  return { shown: shownAt !== null, holding };
}
