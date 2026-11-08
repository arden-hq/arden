import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";

export function startVisiblePoll({
  run,
  everyMs,
  runNow = true
}: {
  run: () => void;
  everyMs: number;
  runNow?: boolean;
}): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const update = (immediate: boolean) => {
    if (!isWindowPresented()) {
      clearInterval(timer);
      timer = undefined;
      return;
    }
    if (timer !== undefined) return;
    if (immediate) run();
    timer = setInterval(run, everyMs);
  };
  const stop = subscribeWindowPresentation(() => update(true));
  update(runNow);
  return () => {
    stop();
    clearInterval(timer);
  };
}

export function whenVisible(run: () => void, delayMs: number): () => void {
  let cancelWait: (() => void) | undefined;
  const timer = window.setTimeout(() => {
    if (isWindowPresented()) {
      run();
      return;
    }
    cancelWait = subscribeWindowPresentation(() => {
      if (!isWindowPresented()) return;
      cancelWait?.();
      run();
    });
  }, delayMs);
  return () => {
    window.clearTimeout(timer);
    cancelWait?.();
  };
}

export function startPresentedFrames(draw: (now: number) => void): () => void {
  let frame = 0;
  let pausedAt: number | undefined = performance.now();
  let pausedFor = 0;
  const tick = (at: number) => {
    frame = requestAnimationFrame(tick);
    draw(at - pausedFor);
  };
  const update = () => {
    if (isWindowPresented()) {
      if (pausedAt === undefined) return;
      pausedFor += performance.now() - pausedAt;
      pausedAt = undefined;
      frame = requestAnimationFrame(tick);
      return;
    }
    if (pausedAt !== undefined) return;
    cancelAnimationFrame(frame);
    pausedAt = performance.now();
  };
  const stop = subscribeWindowPresentation(update);
  update();
  return () => {
    stop();
    cancelAnimationFrame(frame);
  };
}
