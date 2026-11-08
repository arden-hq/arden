export const SPEED = 0.65;

export class Stopped extends Error {
  constructor() {
    super("stopped");
  }
}

export function checkpoint(signal: AbortSignal): void {
  if (signal.aborted) throw new Stopped();
}

export function wait(ms: number, signal: AbortSignal): Promise<void> {
  return pause(ms * SPEED, signal);
}

export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Stopped());
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(new Stopped());
    };
    signal.addEventListener("abort", stop, { once: true });
  });
}
