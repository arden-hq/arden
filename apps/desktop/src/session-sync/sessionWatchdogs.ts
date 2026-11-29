import type { SessionSync } from "@/session-sync/registry";
import type {
  SessionSyncSlot,
  SessionSyncTimerAdapter,
  WatchdogSlot
} from "@/session-sync/runtimeTypes";
import type { SessionSyncCommand } from "@/session-sync/stateMachineTypes";

const WATCHED_PHASES: ReadonlySet<string> = new Set(["resuming", "catching_up", "live"]);
const WATCHDOG_ARMED = "armed";

export class SessionWatchdogs<Content, EventPayload, TimerHandle> {
  readonly #slots = new Map<string, WatchdogSlot<Content, EventPayload, TimerHandle>>();
  readonly #timers: SessionSyncTimerAdapter<TimerHandle>;
  readonly #watchdogMs: number;
  readonly #disposed: () => boolean;
  readonly #transportGeneration: (sessionId: string) => number | undefined;
  readonly #onFire: (slot: WatchdogSlot<Content, EventPayload, TimerHandle>) => void;

  constructor({
    timers,
    watchdogMs,
    disposed,
    transportGeneration,
    onFire
  }: {
    readonly timers: SessionSyncTimerAdapter<TimerHandle>;
    readonly watchdogMs: number;
    readonly disposed: () => boolean;
    readonly transportGeneration: (sessionId: string) => number | undefined;
    readonly onFire: (slot: WatchdogSlot<Content, EventPayload, TimerHandle>) => void;
  }) {
    this.#timers = timers;
    this.#watchdogMs = watchdogMs;
    this.#disposed = disposed;
    this.#transportGeneration = transportGeneration;
    this.#onFire = onFire;
  }

  get(sessionId: string): WatchdogSlot<Content, EventPayload, TimerHandle> | undefined {
    return this.#slots.get(sessionId);
  }

  refresh(slot: SessionSyncSlot<Content, EventPayload>): void {
    const state = slot.sync.getSnapshot();
    if (state.generation !== slot.generation || !WATCHED_PHASES.has(state.phase)) return;
    const existing = this.#slots.get(slot.sessionId);
    if (existing !== undefined) this.retire(existing);
    this.arm(
      { type: "arm_watchdog", sessionId: slot.sessionId, generation: slot.generation },
      slot.sync
    );
  }

  arm(
    command: Extract<SessionSyncCommand, { readonly type: "arm_watchdog" }>,
    sync: SessionSync<Content, EventPayload>
  ): void {
    const state = sync.getSnapshot();
    if (this.#transportGeneration(command.sessionId) !== command.generation) return;
    if (state.generation !== command.generation || !WATCHED_PHASES.has(state.phase)) return;

    const existing = this.#slots.get(command.sessionId);
    if (existing?.generation === command.generation) return;
    if (existing !== undefined) this.retire(existing);

    const token = {};
    const arming: WatchdogSlot<Content, EventPayload, TimerHandle> = {
      kind: "arming",
      sessionId: command.sessionId,
      generation: command.generation,
      sync,
      token
    };
    this.#slots.set(command.sessionId, arming);
    const timer = this.#timers.schedule({
      delayMs: this.#watchdogMs,
      onFire: () => this.#fire(arming)
    });
    if (this.#disposed() || this.#slots.get(command.sessionId)?.token !== token) {
      this.#timers.cancel({ timer });
      return;
    }
    this.#slots.set(command.sessionId, { ...arming, kind: "armed", timer });
  }

  cancel(command: Extract<SessionSyncCommand, { readonly type: "cancel_watchdog" }>): void {
    const slot = this.#slots.get(command.sessionId);
    if (slot?.generation !== command.generation) return;
    this.retire(slot);
  }

  retire(slot: WatchdogSlot<Content, EventPayload, TimerHandle>): void {
    if (this.#slots.get(slot.sessionId)?.token === slot.token) {
      this.#slots.delete(slot.sessionId);
    }
    if (slot.kind === WATCHDOG_ARMED) this.#timers.cancel({ timer: slot.timer });
  }

  retireAll(): void {
    for (const slot of [...this.#slots.values()]) this.retire(slot);
  }

  #fire(slot: WatchdogSlot<Content, EventPayload, TimerHandle>): void {
    if (this.#disposed() || this.#slots.get(slot.sessionId)?.token !== slot.token) return;
    this.#slots.delete(slot.sessionId);
    this.#onFire(slot);
  }
}
