import { useMirror } from "@/lib/react/useMirror";
import { materializeSessionSyncState } from "@/session-sync/materializer";
import { useSessionSync } from "@/session-sync/useSessionSync";

function useEvents(sessionId: string | null): void {
  const sync = useSessionSync({ sessionId });
  useMirror(sync, materializeSessionSyncState);
}

export function SessionSyncMirror({ sessionId }: { readonly sessionId: string | null }): null {
  useEvents(sessionId);
  return null;
}
