import { attempt } from "@arden-hq/std/attempt";
import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { useCallback, useEffect, useRef, useState } from "react";
import { runDecoders, runRoutes, type HomeLetterResponse } from "@arden-hq/protocol/runs";
import { apiDecoded } from "@/api/core";
import { useStore } from "@/stores";
import { RefreshQueue } from "@/lib/data/refreshQueue";
import { createReadCache } from "@/lib/data/readCache";

import { subscribeHomeChanges } from "@/lib/data/homeChanges";
import { persistBootLetter } from "@/actions/bootCache";
import { startVisiblePoll } from "@/lib/dom/visiblePoll";

type HomeState =
  | { phase: "loading" | "error" }
  | { phase: "ready"; data: HomeLetterResponse; refresh: "ok" | "failed" };

const letterCache = createReadCache<HomeLetterResponse>();
const LOADING: HomeState = { phase: "loading" };

export function seedHomeLetter(letter: HomeLetterResponse): void {
  if (letterCache.get() === undefined) letterCache.set(letter);
}

export function useHomeLetter(): { state: HomeState; reload: () => void } {
  const connected = useStore((state) => state.connected);
  const [state, setState] = useState<HomeState>(() => {
    const cached = letterCache.get();
    return cached === undefined
      ? { phase: "loading" }
      : { phase: "ready", data: cached, refresh: "ok" };
  });
  const refresh = useRef<() => void>(() => {});
  const reload = useCallback(() => refresh.current(), []);
  useEffect(() => {
    if (!connected) return;
    const queue = new RefreshQueue<object>();
    const key = {};
    let generation = 0;
    let disposed = false;
    const load = async () => {
      const started = generation;
      await attempt(() => apiDecoded(runRoutes.homeLetter, runDecoders.homeLetter))
        .then((data) => {
          if (!disposed && generation === started) {
            letterCache.set(data);
            persistBootLetter(data);
            setState({ phase: "ready", data, refresh: "ok" });
          }
        })
        .catch(() => {
          if (!disposed && generation === started)
            setState((current) =>
              current.phase === "ready" ? { ...current, refresh: "failed" } : { phase: "error" }
            );
        });
    };
    const invalidate = () => {
      generation += 1;
      setState((current) => (current.phase === "ready" ? current : { phase: "loading" }));
      if (isWindowPresented()) void queue.invalidate(key, load);
    };
    const refreshVisible = () => {
      if (isWindowPresented()) invalidate();
    };
    refresh.current = refreshVisible;
    const unsubscribe = subscribeHomeChanges(invalidate);
    window.addEventListener("focus", refreshVisible);
    const stopPresentation = subscribeWindowPresentation(refreshVisible);
    const stopPoll = startVisiblePoll({
      run: () => void queue.read(key, load),
      everyMs: 30_000,
      runNow: false
    });
    refreshVisible();
    return () => {
      disposed = true;
      generation += 1;
      refresh.current = () => {};
      unsubscribe();
      window.removeEventListener("focus", refreshVisible);
      stopPresentation();
      stopPoll();
    };
  }, [connected]);
  return { state: !connected && state.phase === "error" ? LOADING : state, reload };
}
