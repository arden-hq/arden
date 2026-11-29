import { useState } from "react";
import { useTimeout } from "@/lib/react/useTimeout";

export function useRetainedPresence(
  open: boolean,
  exitMs: number,
  onExited?: (() => void) | undefined
): boolean {
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);
  useTimeout(
    () => {
      setPresent(false);
      onExited?.();
    },
    open || !present ? null : exitMs,
    { beforePaint: true }
  );
  return present;
}
