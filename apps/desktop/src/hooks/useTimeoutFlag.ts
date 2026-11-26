import { useCallback, useState } from "react";
import { useTimeout } from "@/lib/react/useTimeout";

export function useTimeoutFlag(durationMs: number): readonly [boolean, () => void] {
  const [shot, setShot] = useState(0);
  useTimeout(() => setShot(0), shot === 0 ? null : durationMs, { restartOn: [shot] });
  const fire = useCallback(() => setShot((current) => current + 1), []);
  return [shot !== 0, fire] as const;
}
