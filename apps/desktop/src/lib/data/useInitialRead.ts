import { useState } from "react";
import { useAsyncWork } from "@/lib/react/useAsyncWork";

export function useInitialRead(key: string | null, read?: () => Promise<void>): boolean {
  const [visit, setVisit] = useState({ key, completed: false });
  if (visit.key !== key) setVisit({ key, completed: false });
  useAsyncWork(
    (signal) => {
      if (key === null || read === undefined) return;
      return read().then(
        () => {
          if (!signal.aborted)
            setVisit((current) => (current.key === key ? { key, completed: true } : current));
        },
        () => {}
      );
    },
    [key, read]
  );
  return key === null || (visit.key === key && visit.completed);
}
