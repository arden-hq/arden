export type Cancel = () => void;

export function after(ms: number, run: () => void): Cancel {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
}

export interface TimerSlot {
  readonly start: (ms: number, run: () => void) => void;
  readonly cancel: () => void;
  readonly pending: () => boolean;
}

export function timerSlot(): TimerSlot {
  let cancel: Cancel | undefined;
  return {
    start: (ms, run) => {
      cancel?.();
      cancel = after(ms, () => {
        cancel = undefined;
        run();
      });
    },
    cancel: () => {
      cancel?.();
      cancel = undefined;
    },
    pending: () => cancel !== undefined
  };
}

export function pollUntil(
  reached: () => boolean,
  { firstMs, everyMs, limitMs }: { firstMs: number; everyMs: number; limitMs: number }
): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      next();
      limit();
      resolve();
    };
    const check = () => {
      if (reached()) done();
      else next = after(everyMs, check);
    };
    let next = after(firstMs, check);
    const limit = after(limitMs, done);
  });
}

export function afterFrames(count: number, run: (now: number) => void): Cancel {
  let left = count;
  const step = (now: number) => {
    left -= 1;
    if (left > 0) frame = requestAnimationFrame(step);
    else run(now);
  };
  let frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}

export function framesPassed(count: number): Promise<void> {
  return new Promise((resolve) => afterFrames(count, () => resolve()));
}

export function retryEachFrame(
  attempt: () => boolean,
  frames: number,
  onGiveUp?: () => void
): Cancel {
  let tries = 0;
  const step = () => {
    tries += 1;
    if (attempt()) return;
    if (tries < frames) frame = requestAnimationFrame(step);
    else onGiveUp?.();
  };
  let frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}

export interface FrameBatch {
  readonly request: () => void;
  readonly cancel: () => void;
}

export function oncePerFrame(run: (batch: FrameBatch) => void): FrameBatch {
  let frame = 0;
  const batch: FrameBatch = {
    request: () => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        run(batch);
      });
    },
    cancel: () => {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };
  return batch;
}

export function whenIdle(
  run: () => void,
  { timeoutMs, fallbackMs }: { readonly timeoutMs: number; readonly fallbackMs: number }
): Cancel {
  if (typeof window.requestIdleCallback !== "function") return after(fallbackMs, run);
  const handle = window.requestIdleCallback(run, { timeout: timeoutMs });
  return () => window.cancelIdleCallback(handle);
}
