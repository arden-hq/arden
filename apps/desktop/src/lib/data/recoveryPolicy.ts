import { ladderDelayMs } from "@arden-hq/std/retry";

const RECOVERY_DEADLINE_MS = 60_000;
const RECOVERY_LADDER_MS = [250, 1_000, 2_000, 5_000] as const;

export function recoveryRetryDelay(attempt: number): number {
  return ladderDelayMs(RECOVERY_LADDER_MS, attempt + 1);
}

export class AwakeRecoveryClock {
  readonly #now: () => number;
  #elapsed = 0;
  #awakeSince: number | undefined;

  constructor({ now, suspended }: { readonly now: () => number; readonly suspended: boolean }) {
    this.#now = now;
    this.#awakeSince = suspended ? undefined : now();
  }

  update({ suspended }: { readonly suspended: boolean }): number {
    if (this.#awakeSince !== undefined) this.#elapsed += this.#now() - this.#awakeSince;
    this.#awakeSince = suspended ? undefined : this.#now();
    return Math.max(0, RECOVERY_DEADLINE_MS - this.#elapsed);
  }
}

interface RecoveryTimers<TimerHandle> {
  readonly schedule: (options: { delayMs: number; onFire: () => void }) => TimerHandle;
  readonly cancel: (options: { timer: TimerHandle }) => void;
}

export class RecoveryDeadline<TimerHandle> {
  readonly #timers: RecoveryTimers<TimerHandle>;
  readonly #clock: AwakeRecoveryClock;
  #timer: TimerHandle | undefined;

  constructor({
    timers,
    now,
    suspended
  }: {
    readonly timers: RecoveryTimers<TimerHandle>;
    readonly now: () => number;
    readonly suspended: boolean;
  }) {
    this.#timers = timers;
    this.#clock = new AwakeRecoveryClock({ now, suspended });
  }

  arm({
    suspended,
    settled,
    onExpire
  }: {
    readonly suspended: boolean;
    readonly settled: boolean;
    readonly onExpire: () => void;
  }): void {
    this.cancel();
    const remaining = this.#clock.update({ suspended });
    if (settled || suspended) return;
    this.#timer = this.#timers.schedule({ delayMs: remaining, onFire: onExpire });
  }

  cancel(): void {
    if (this.#timer !== undefined) this.#timers.cancel({ timer: this.#timer });
    this.#timer = undefined;
  }
}
