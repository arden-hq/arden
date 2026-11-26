import { isAbortError } from "@/lib/dom/domErrors";
export interface QuietMoments {
  readonly isQuiet: () => boolean;
  readonly subscribe: (listener: () => void) => () => void;
  readonly afterIdle: (callback: () => void) => () => void;
}

export function runWhenQuiet(
  moments: QuietMoments,
  task: (signal: AbortSignal) => Promise<void>
): () => void {
  let settled = false;
  let cancelWait: () => void = () => undefined;
  let active: AbortController | undefined;

  const awaitQuiet = () => {
    if (settled) return;
    if (moments.isQuiet()) {
      cancelWait = moments.afterIdle(check);
      return;
    }
    const unsubscribe = moments.subscribe(() => {
      if (settled || !moments.isQuiet()) return;
      unsubscribe();
      awaitQuiet();
    });
    cancelWait = unsubscribe;
  };

  const check = () => {
    if (settled) return;
    if (!moments.isQuiet()) {
      awaitQuiet();
      return;
    }
    const controller = new AbortController();
    active = controller;
    const unsubscribe = moments.subscribe(() => {
      if (settled || moments.isQuiet() || active !== controller) return;
      unsubscribe();
      active = undefined;
      controller.abort();
      awaitQuiet();
    });
    cancelWait = unsubscribe;
    void task(controller.signal)
      .catch((error: unknown) => {
        if (active !== controller || !isAbortError(error)) return;
        unsubscribe();
        active = undefined;
        awaitQuiet();
      })
      .finally(() => {
        if (active !== controller) return;
        unsubscribe();
        cancelWait = () => undefined;
        active = undefined;
        settled = true;
      });
  };

  awaitQuiet();
  return () => {
    settled = true;
    cancelWait();
    active?.abort();
    active = undefined;
  };
}
