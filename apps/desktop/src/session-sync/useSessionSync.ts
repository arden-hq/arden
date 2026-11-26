import { useCallback, useSyncExternalStore } from "react";
import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import type { SessionDocumentContent } from "@/session-sync/documentTypes";
import { acquireSessionSync, getSessionSync } from "@/session-sync/client";
import { type SessionSyncState, SESSION_SYNC_STATE_PHASE } from "@/session-sync/stateMachineTypes";

export function useSessionSync({
  sessionId
}: {
  sessionId: string | null;
}): SessionSyncState<SessionDocumentContent, FramedChatProjectionEvent> | undefined {
  const subscribe = useCallback(
    (listener: () => void) => subscribeSessionSync(sessionId, listener),
    [sessionId]
  );
  const getSnapshot = useCallback(
    () => (sessionId === null ? undefined : getSessionSync({ sessionId })?.getSnapshot()),
    [sessionId]
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useSessionSyncFailed({ sessionId }: { sessionId: string | null }): boolean {
  const subscribe = useCallback(
    (listener: () => void) => subscribeSessionSync(sessionId, listener),
    [sessionId]
  );
  const getSnapshot = useCallback(
    () =>
      sessionId !== null &&
      getSessionSync({ sessionId })?.getSnapshot().phase === SESSION_SYNC_STATE_PHASE.failed,
    [sessionId]
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function subscribeSessionSync(sessionId: string | null, listener: () => void): () => void {
  if (sessionId === null) return () => {};
  const lease = acquireSessionSync({ sessionId });
  const unsubscribe = lease.sync.subscribe(listener);
  listener();
  return () => {
    unsubscribe();
    lease.release();
  };
}
