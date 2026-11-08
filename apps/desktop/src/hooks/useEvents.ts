import { useEffect } from "react";
import { materializeSessionSyncState } from "@/session-sync/materializer";
import { useSessionSync } from "@/session-sync/useSessionSync";

function useEvents(sessionId: string | null): void {
  const sync = useSessionSync({ sessionId });
  useEffect(() => materializeSessionSyncState(sync), [sync]);
}

export function SessionSyncMirror({ sessionId }: { readonly sessionId: string | null }): null {
  useEvents(sessionId);
  return null;
}
