import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  currentChatOpenNavigationId,
  markChatOpen,
  chatOpenRecordingEpoch,
  traceChatScrollFrame
} from "@/lib/dom/chatOpenPerformance";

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
  useEffect(() => {
    const epoch = chatOpenRecordingEpoch();
    if (epoch === undefined) return;
    let frame = 0;
    let count = 0;
    const sample = () => {
      if (chatOpenRecordingEpoch() !== epoch || count >= 480) return;
      count = count + 1;
      const element = scrollRef.current;
      if (element) traceChatScrollFrame({ element, positioned, placed, following });
      frame = requestAnimationFrame(sample);
    };
    frame = requestAnimationFrame(sample);
    return () => cancelAnimationFrame(frame);
  }, [following, placed, positioned, scrollRef, sessionId]);
  useEffect(() => {
    if (navigationId === undefined || sessionId === null || !sessionReady || !positioned) return;
    markChatOpen({ sessionId, phase: "positioned", navigationId });
  }, [navigationId, positioned, sessionId, sessionReady]);

  useEffect(() => {
    if (navigationId === undefined || !presented || !placed || sessionId === null) return;
    let paintedFrame = 0;
    const committedFrame = requestAnimationFrame(() => {
      paintedFrame = requestAnimationFrame(() => {
        if (isWindowPresented())
          markChatOpen({ sessionId, phase: "first_readable_frame", navigationId });
      });
    });
    return () => {
      cancelAnimationFrame(committedFrame);
      if (paintedFrame !== 0) cancelAnimationFrame(paintedFrame);
    };
  }, [navigationId, placed, presented, sessionId]);
}
