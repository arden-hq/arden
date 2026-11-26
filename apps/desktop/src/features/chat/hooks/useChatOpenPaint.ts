import { retryEachFrame } from "@/lib/dom/schedule";
import { useAfterFrames } from "@/lib/react/useFrames";
import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { useState, useSyncExternalStore } from "react";
import {
  currentChatOpenNavigationId,
  markChatOpen,
  chatOpenRecordingEpoch,
  traceChatScrollFrame
} from "@/lib/dom/chatOpenPerformance";
import { useSubscription } from "@/lib/react/useSubscription";
import { useMirror } from "@/lib/react/useMirror";

export function useChatOpenPaint({
  sessionId,
  sessionReady,
  positioned,
  placed,
  following,
  scrollRef
}: {
  readonly sessionId: string | null;
  readonly sessionReady: boolean;
  readonly positioned: boolean;
  readonly placed: boolean;
  readonly following: boolean;
  readonly scrollRef: { readonly current: HTMLElement | null };
}): void {
  const presented = useSyncExternalStore(subscribeWindowPresentation, isWindowPresented);
  const [navigationId] = useState(() =>
    sessionId === null ? undefined : currentChatOpenNavigationId(sessionId)
  );
  useSubscription(() => {
    const epoch = chatOpenRecordingEpoch();
    if (epoch === undefined) return;
    return retryEachFrame(() => {
      if (chatOpenRecordingEpoch() !== epoch) return true;
      const element = scrollRef.current;
      if (element) traceChatScrollFrame({ element, positioned, placed, following });
      return false;
    }, 480);
  }, [following, placed, positioned, scrollRef, sessionId]);
  useMirror(
    sessionReady && positioned,
    (ready) => {
      if (navigationId === undefined || sessionId === null || !ready) return;
      markChatOpen({ sessionId, phase: "positioned", navigationId });
    },
    { restartOn: [navigationId, sessionId] }
  );

  const readable = navigationId !== undefined && presented && placed && sessionId !== null;
  useAfterFrames(
    () => {
      if (navigationId === undefined || sessionId === null || !isWindowPresented()) return;
      markChatOpen({ sessionId, phase: "first_readable_frame", navigationId });
    },
    readable ? 2 : null,
    { restartOn: [navigationId, sessionId] }
  );
}
