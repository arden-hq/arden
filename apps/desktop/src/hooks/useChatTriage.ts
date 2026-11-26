import { useRef } from "react";
import { useMirror } from "@/lib/react/useMirror";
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

  useMirror(
    isActive,
    (active) => {
      const prior = previous.current;
      previous.current = { sessionId, active };
      if (sessionId === null) return;
      if (prior.sessionId === sessionId && prior.active && !active) {
        void maybeTriageChat(sessionId);
      }
    },
    { restartOn: [sessionId] }
  );
}
