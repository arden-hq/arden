import { useLayoutEffect, useRef, useState } from "react";
import { useLatest } from "@/lib/react/useLatest";

export function useRetainedPresence(
  open: boolean,
  exitMs: number,
  onExited?: (() => void) | undefined
): boolean {
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);
  const openRef = useLatest(open);
  const exitedRef = useLatest(onExited);
  const closeVersion = useRef(0);

  useLayoutEffect(() => {
    const version = ++closeVersion.current;
    if (open || !present) return;

    const timer = window.setTimeout(() => {
      if (closeVersion.current === version && !openRef.current) {
        setPresent(false);
        exitedRef.current?.();
      }
    }, exitMs);
    return () => window.clearTimeout(timer);
  }, [exitMs, exitedRef, open, openRef, present]);

  return present;
}
