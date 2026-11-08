import { useCallback, useEffect, useRef, useState } from "react";

export function useTimeoutFlag(durationMs: number): readonly [boolean, () => void] {
  const [flag, setFlag] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    []
  );
  const fire = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    setFlag(true);
    timerRef.current = window.setTimeout(() => {
      setFlag(false);
      timerRef.current = null;
    }, durationMs);
  }, [durationMs]);
  return [flag, fire] as const;
}
