import { useEffect, useRef, useState, type RefObject } from "react";
import type { SpaceTaskResult } from "@arden-hq/protocol/spaces/work";
import { readTaskResult, useTaskStore } from "@/stores/tasks";
import { useHasAnyOverlay } from "@/lib/dom/overlayStack";

export function useTaskResultRead({
  result,
  surface
}: {
  result: SpaceTaskResult | undefined;
  surface: "chat" | "space" | "peek";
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
  const obscured = surface !== "peek" && (peekOpen || overlayPresent);
  const itemId = result?.item_id;
  const resultKey = result?.result_key;
  const unseen = result?.unseen;
  useEffect(() => {
    const node = ref.current;
    if (!node || !result || !unseen || obscured || typeof IntersectionObserver === "undefined")
      return;
    let current = true;
    let visible = false;
    let attempted = false;
    const acknowledge = () => {
      if (!current || !visible || document.hidden || !document.hasFocus() || attempted) return;
      attempted = true;
      void readTaskResult(result).catch(() => {
        if (current) setErrorKey(result.result_key);
      });
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible = Boolean(entry?.isIntersecting && entry.intersectionRatio > 0);
        acknowledge();
      },
      { threshold: 0, rootMargin: "-16px 0px" }
    );
    observer.observe(node);
    window.addEventListener("focus", acknowledge);
    document.addEventListener("visibilitychange", acknowledge);
    return () => {
      current = false;
      observer.disconnect();
      window.removeEventListener("focus", acknowledge);
      document.removeEventListener("visibilitychange", acknowledge);
    };
    // oxlint-disable-next-line react-hooks-js/exhaustive-deps -- the result text does not control acknowledgment: identity and unseen state do
  }, [itemId, resultKey, unseen, attempt, obscured]);
  return {
    ref,
    failed: unseen === true && errorKey === resultKey,
    retry: () => {
      setErrorKey(undefined);
      setAttempt((value) => value + 1);
    }
  };
}
