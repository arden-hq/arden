import { useEffect, useState } from "react";
import { updateBridge } from "@/lib/desktop/bridge";
import type { ReleaseNotes } from "@/lib/desktop/whatsNew";

export function useReleaseHistory(): readonly ReleaseNotes[] {
  const [history, setHistory] = useState<readonly ReleaseNotes[]>([]);
  useEffect(() => {
    let live = true;
    void updateBridge()
      ?.releaseHistory()
      .then((value) => {
        if (live) setHistory(value);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return history;
}
