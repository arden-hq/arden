import { useRef } from "react";
import { sessionById } from "@/stores/session-sets";
import { markConversationRead } from "@/actions/read-state";
import { useStore } from "@/stores";
import { useEventListener } from "@/lib/react/useEventListener";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { DOCUMENT_VISIBILITY_STATE } from "@/lib/desktop/bridgeValues";

function markIfVisible(sessionId: string | null): void {
  if (
    !sessionId ||
    document.visibilityState !== DOCUMENT_VISIBILITY_STATE.visible ||
    !document.hasFocus()
  )
    return;
  void markConversationRead(sessionId).catch(() => undefined);
}

export function useConversationReadMarker(sessionId: string | null, completionKey?: string): void {
  const hasUnread = useStore(
    (state) => sessionById(state.sessions, sessionId)?.has_unread === true
  );
  const previousUnread = useRef({ sessionId, value: hasUnread });
  const previousCompletion = useRef({ sessionId, key: completionKey });

  useAsyncWork(() => markIfVisible(sessionId), [sessionId]);
  const mark = () => markIfVisible(sessionId);
  useEventListener(window, "focus", mark);
  useEventListener(document, "visibilitychange", mark);

  useAsyncWork(() => {
    const previous = previousUnread.current;
    previousUnread.current = { sessionId, value: hasUnread };
    if (previous.sessionId === sessionId && !previous.value && hasUnread) {
      markIfVisible(sessionId);
    }
  }, [hasUnread, sessionId]);

  useAsyncWork(() => {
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
