import { listGoogleAccounts } from "@/api/google";
import { useState } from "react";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useEventListener } from "@/lib/react/useEventListener";
export function useGoogleAccountCount(wanted: boolean): number | null {
  const [count, setCount] = useState<number | null>(null);
  const [round, setRound] = useState(0);
  const wantedChanged = useDepsChanged([wanted]);
  if (wantedChanged) setCount(null);
  useAsyncWork(
    (signal) => {
      if (!wanted) return;
      return listGoogleAccounts().then(
        (response) => {
          if (!signal.aborted) setCount(response.accounts.length);
        },
        () => {
          if (!signal.aborted) setCount(null);
        }
      );
    },
    [wanted, round]
  );
  useEventListener(
    window,
    "focus",
    () => {
      setCount(null);
      setRound((value) => value + 1);
    },
    { enabled: wanted }
  );
  return count;
}
