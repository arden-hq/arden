import { useRef, useState, type RefObject } from "react";
import { useEventListener } from "@/lib/react/useEventListener";
import { useElementBinding, useIntersectionObserver } from "@/lib/react/observeLayout";
import type { SpaceTaskResult } from "@arden-hq/protocol/spaces/work";
import { readTaskResult, useTaskStore } from "@/stores/tasks";
import { useHasAnyOverlay } from "@/lib/dom/overlayStack";

const TASK_RESULT_SURFACE = { space: "space", chat: "chat", peek: "peek" } as const;

export type TaskResultSurface = (typeof TASK_RESULT_SURFACE)[keyof typeof TASK_RESULT_SURFACE];

export function useTaskResultRead({
  result,
  surface
}: {
  result: SpaceTaskResult | undefined;
  surface: TaskResultSurface;
}): {
  ref: RefObject<HTMLDivElement | null>;
  failed: boolean;
  retry: () => void;
} {
  const ref = useRef<HTMLDivElement>(null);
  const [errorKey, setErrorKey] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const peekOpen = useTaskStore((state) => state.peekId !== null);
  const overlayPresent = useHasAnyOverlay();
  const obscured = surface !== TASK_RESULT_SURFACE.peek && (peekOpen || overlayPresent);
  const itemId = result?.item_id;
  const resultKey = result?.result_key;
  const unseen = result?.unseen;
  const watching = result !== undefined && unseen === true && !obscured;
  const session = useRef<object | null>(null);
  const visible = useRef(false);
  const attempted = useRef(false);
  const acknowledge = () => {
    const current = session.current;
    if (
      current === null ||
      result === undefined ||
      !visible.current ||
      document.hidden ||
      !document.hasFocus() ||
      attempted.current
    )
      return;
    attempted.current = true;
    void readTaskResult(result).catch(() => {
      if (session.current === current) setErrorKey(result.result_key);
    });
  };
  const deps = [itemId, resultKey, unseen, attempt, obscured];
  useElementBinding(
    ref,
    (elements) => {
      if (elements.length === 0) return;
      session.current = {};
      visible.current = false;
      attempted.current = false;
      return () => {
        session.current = null;
      };
    },
    deps,
    { enabled: watching }
  );
  useIntersectionObserver(
    ref,
    ([entry]) => {
      visible.current = Boolean(entry?.isIntersecting && entry.intersectionRatio > 0);
      acknowledge();
    },
    () => ({ threshold: 0, rootMargin: "-16px 0px" }),
    deps,
    { enabled: watching }
  );
  useEventListener(window, "focus", acknowledge, { enabled: watching });
  useEventListener(document, "visibilitychange", acknowledge, { enabled: watching });
  return {
    ref,
    failed: unseen === true && errorKey === resultKey,
    retry: () => {
      setErrorKey(undefined);
      setAttempt((value) => value + 1);
    }
  };
}
