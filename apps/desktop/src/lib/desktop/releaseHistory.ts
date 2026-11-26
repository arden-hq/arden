import { useState } from "react";
import { updateBridge } from "@/lib/desktop/bridge";
import type { ReleaseNotes } from "@/lib/desktop/whatsNew";
import { useOnMount } from "@/lib/react/useOnMount";

export function useReleaseHistory(): readonly ReleaseNotes[] {
  const [history, setHistory] = useState<readonly ReleaseNotes[]>([]);
  useOnMount(() => {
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
  });
  return history;
}
