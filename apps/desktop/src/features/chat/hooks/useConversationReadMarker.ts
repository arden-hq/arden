import { useEffect, useRef } from "react";
import { sessionById } from "@/stores/session-sets";
import { markConversationRead } from "@/actions/read-state";
import { useStore } from "@/stores";

function markIfVisible(sessionId: string | null): void {
  if (!sessionId || document.visibilityState !== "visible" || !document.hasFocus()) return;
  void markConversationRead(sessionId).catch(() => undefined);
}

export function useConversationReadMarker(sessionId: string | null, completionKey?: string): void {
  const hasUnread = useStore(
    (state) => sessionById(state.sessions, sessionId)?.has_unread === true
  );
  const previousUnread = useRef({ sessionId, value: hasUnread });
  const previousCompletion = useRef({ sessionId, key: completionKey });

  useEffect(() => {
    const mark = () => markIfVisible(sessionId);
    mark();
    window.addEventListener("focus", mark);
    document.addEventListener("visibilitychange", mark);
    return () => {
      window.removeEventListener("focus", mark);
      document.removeEventListener("visibilitychange", mark);
    };
  }, [sessionId]);

  useEffect(() => {
    const previous = previousUnread.current;
    previousUnread.current = { sessionId, value: hasUnread };
    if (previous.sessionId === sessionId && !previous.value && hasUnread) {
      markIfVisible(sessionId);
    }
  }, [hasUnread, sessionId]);

  useEffect(() => {
    const previous = previousCompletion.current;
    previousCompletion.current = { sessionId, key: completionKey };
    if (
      previous.sessionId === sessionId &&
      completionKey !== undefined &&
      completionKey !== previous.key
    ) {
      markIfVisible(sessionId);
    }
  }, [completionKey, sessionId]);
}
