import { useEffect, useRef } from "react";
import { maybeTriageChat } from "@/actions/triage";
import { useStore } from "@/stores";

export function useChatTriage(): void {
  const sessionId = useStore((state) => state.currentSessionId);
  const isActive = useStore((state) =>
    state.currentSessionId ? state.activeRunSessionIds.has(state.currentSessionId) : false
  );
  const previous = useRef<{ readonly sessionId: string | null; readonly active: boolean }>({
    sessionId: null,
    active: false
  });

  useEffect(() => {
    const prior = previous.current;
    previous.current = { sessionId, active: isActive };
    if (sessionId === null) return;
    if (prior.sessionId === sessionId && prior.active && !isActive) {
      void maybeTriageChat(sessionId);
    }
  }, [isActive, sessionId]);
}
