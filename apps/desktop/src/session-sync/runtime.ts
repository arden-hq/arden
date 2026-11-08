import { RecoveryDeadline, recoveryRetryDelay } from "@/lib/data/recoveryPolicy";
import {
  openStreamsMayContinue,
  type ServiceLifecycle,
  type ServiceLifecycleState
} from "@/lib/desktop/serviceLifecycle";
import type { SessionSync } from "@/session-sync/registry";
import type {
  SessionSnapshot,
  SessionStreamEvent,
  SessionSyncCommand,
  SessionSyncOverflowSource,
  SessionSyncState,
  SessionSyncTransportFailure,
  SessionSyncFailure
} from "@/session-sync/stateMachine";
import { toError } from "@arden-hq/std/errors";

export type SessionSyncTransportFrame<Content, EventPayload> =
  | { readonly type: "snapshot"; readonly snapshot: SessionSnapshot<Content> }
  | { readonly type: "event"; readonly event: SessionStreamEvent<EventPayload> }
  | { readonly type: "live"; readonly caughtUpThrough: number }
  | { readonly type: "invalidate"; readonly sequence: number }
  | {
      readonly type: "overflow";
      readonly reason?: SessionSyncOverflowSource;
      readonly cursor?: number;
    }
  | { readonly type: "activity" }
  | { readonly type: "protocol_error"; readonly message: string }
  | { readonly type: "closed"; readonly failure: SessionSyncTransportFailure }
  | { readonly type: "fatal"; readonly failure: SessionSyncFailure };

export type SessionSyncRuntimeTransitionFrame<Content, EventPayload> =
  | SessionSyncTransportFrame<Content, EventPayload>
  | { readonly type: "watchdog" };

export interface SessionSyncTransportOpenOptions<Content, EventPayload> {
  readonly sessionId: string;
  readonly generation: number;
  readonly onFrame: (frame: SessionSyncTransportFrame<Content, EventPayload>) => void;
}

export interface SessionSyncTransportAdapter<Content, EventPayload, Connection> {
  readonly open: (
    options: SessionSyncTransportOpenOptions<Content, EventPayload>
  ) => Promise<Connection>;
  readonly close: (options: { readonly connection: Connection }) => void | Promise<void>;
}

export interface SessionSyncTimerAdapter<TimerHandle> {
  readonly schedule: (options: {
    readonly delayMs: number;
    readonly onFire: () => void;
  }) => TimerHandle;
  readonly cancel: (options: { readonly timer: TimerHandle }) => void;
}

export interface SessionSyncRuntimeOptions<Content, EventPayload, Connection, TimerHandle> {
  readonly transport: SessionSyncTransportAdapter<Content, EventPayload, Connection>;
  readonly timers: SessionSyncTimerAdapter<TimerHandle>;
  readonly watchdogMs: number;
  readonly lifecycle?: ServiceLifecycle | undefined;
  readonly now?: (() => number) | undefined;
  readonly onError?: ((error: Error) => void) | undefined;
  readonly onTransition?:
    | ((transition: SessionSyncRuntimeTransition<Content, EventPayload>) => void)
    | undefined;
}

export interface SessionSyncRuntimeTransition<Content, EventPayload> {
  readonly sessionId: string;
  readonly generation: number;
  readonly frame: SessionSyncRuntimeTransitionFrame<Content, EventPayload>;
  readonly previous: SessionSyncState<Content, EventPayload>;
  readonly current: SessionSyncState<Content, EventPayload>;
}

type TransportSlotState<Connection> =
  | { readonly kind: "opening" }
  | { readonly kind: "open"; readonly connection: Connection }
  | { readonly kind: "failed" };

interface SessionSyncSlot<Content, EventPayload> {
  readonly sessionId: string;
  readonly generation: number;
  readonly sync: SessionSync<Content, EventPayload>;
}

interface TransportSlot<Content, EventPayload, Connection> extends SessionSyncSlot<
  Content,
  EventPayload
> {
  state: TransportSlotState<Connection>;
}

interface WatchdogSlotBase<Content, EventPayload> extends SessionSyncSlot<Content, EventPayload> {
  readonly token: object;
}

type WatchdogSlot<Content, EventPayload, TimerHandle> =
  | (WatchdogSlotBase<Content, EventPayload> & { readonly kind: "arming" })
  | (WatchdogSlotBase<Content, EventPayload> & {
      readonly kind: "armed";
      readonly timer: TimerHandle;
    });

interface RecoveryEpisode<TimerHandle> {
  deadline: RecoveryDeadline<TimerHandle>;
  attempts: number;
  failure: SessionSyncTransportFailure;
  retry: TimerHandle | undefined;
  failed: boolean;
}

export class SessionSyncRuntime<Content, EventPayload, Connection, TimerHandle> {
  readonly #transport: SessionSyncTransportAdapter<Content, EventPayload, Connection>;
  readonly #timers: SessionSyncTimerAdapter<TimerHandle>;
  readonly #watchdogMs: number;
  readonly #onError: (error: Error) => void;
  readonly #onTransition: (transition: SessionSyncRuntimeTransition<Content, EventPayload>) => void;
  readonly #transports = new Map<string, TransportSlot<Content, EventPayload, Connection>>();
  readonly #watchdogs = new Map<string, WatchdogSlot<Content, EventPayload, TimerHandle>>();
  readonly #lifecycle: ServiceLifecycle | undefined;
  readonly #now: () => number;
  readonly #observed = new Map<
    string,
    { sync: SessionSync<Content, EventPayload>; release: () => void }
  >();
  readonly #recoveries = new Map<string, RecoveryEpisode<TimerHandle>>();
  readonly #delays = new Map<string, TimerHandle>();
  readonly #singleProbes = new Set<string>();
  #stopLifecycle: (() => void) | undefined;
  #service: ServiceLifecycleState | undefined;
  #disposed = false;

  constructor({
    transport,
    timers,
    watchdogMs,
    lifecycle,
    now = () => performance.now(),
    onError = () => {},
    onTransition = () => {}
  }: SessionSyncRuntimeOptions<Content, EventPayload, Connection, TimerHandle>) {
    if (!Number.isFinite(watchdogMs) || watchdogMs < 0) {
      throw new Error(`watchdogMs must be a non-negative finite number, received ${watchdogMs}`);
    }
    this.#lifecycle = lifecycle;
    this.#now = now;
    this.#transport = transport;
    this.#timers = timers;
    this.#watchdogMs = watchdogMs;
    this.#onError = onError;
    this.#onTransition = onTransition;
  }

  readonly execute = (
    command: SessionSyncCommand,
    sync: SessionSync<Content, EventPayload>
  ): void => {
    if (this.#disposed || command.sessionId !== sync.sessionId) return;
    this.#observe(sync);

    switch (command.type) {
      case "resume":
        if (command.delayMs !== undefined && command.delayMs > 0) {
          this.#clearDelay(command.sessionId);
          const timer = this.#timers.schedule({
            delayMs: command.delayMs,
            onFire: () => {
              if (this.#disposed) return;
              this.#delays.delete(command.sessionId);
              this.#resume(command, sync);
            }
          });
          this.#delays.set(command.sessionId, timer);
          return;
        }
        this.#resume(command, sync);
        return;
      case "close_transport":
        this.#closeTransport(command);
        return;
      case "arm_watchdog":
        this.#armWatchdog(command, sync);
        return;
      case "cancel_watchdog":
        this.#cancelWatchdog(command);
        return;
    }
  };

  resetRecovery({ sessionId }: { readonly sessionId: string }): void {
    this.#singleProbes.delete(sessionId);
    this.#clearRecovery(sessionId);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const entry of this.#observed.values()) entry.release();
    this.#observed.clear();
    this.#stopLifecycle?.();
    this.#stopLifecycle = undefined;
    for (const id of this.#recoveries.keys()) this.#clearRecovery(id);
    for (const id of this.#delays.keys()) this.#clearDelay(id);
    for (const slot of [...this.#transports.values()]) this.#retireTransport(slot);
    for (const slot of [...this.#watchdogs.values()]) this.#retireWatchdog(slot);
  }

  #resume(
    command: Extract<SessionSyncCommand, { readonly type: "resume" }>,
    sync: SessionSync<Content, EventPayload>,
    admitted = false
  ): void {
    const state = sync.getSnapshot();
    if (state.generation !== command.generation || state.phase !== "resuming") return;
    if (!admitted && (state.retryFailure !== undefined || !this.#serviceReady())) {
      this.#waitToResume(sync, state.retryFailure);
      return;
    }
    if (!this.#serviceReady()) return;
    this.#beginRecovery(sync);

    const existing = this.#transports.get(command.sessionId);
    if (existing?.generation === command.generation) return;
    if (existing !== undefined) this.#retireTransport(existing);

    const slot: TransportSlot<Content, EventPayload, Connection> = {
      sessionId: command.sessionId,
      generation: command.generation,
      sync,
      state: { kind: "opening" }
    };
    this.#transports.set(command.sessionId, slot);
    this.#armWatchdog(
      { type: "arm_watchdog", sessionId: slot.sessionId, generation: slot.generation },
      sync
    );

    let opening: Promise<Connection>;
    try {
      opening = this.#transport.open({
        sessionId: command.sessionId,
        generation: command.generation,
        onFrame: (frame) => this.#receiveFrame(slot, frame)
      });
    } catch (cause) {
      this.#failOpen(slot, cause);
      return;
    }

    void opening.then(
      (connection) => {
        if (this.#disposed || this.#transports.get(slot.sessionId) !== slot) {
          this.#closeConnection(connection);
          return;
        }
        slot.state = { kind: "open", connection };
      },
      (cause) => {
        this.#failOpen(slot, cause);
      }
    );
  }

  #failOpen(slot: TransportSlot<Content, EventPayload, Connection>, cause: unknown): void {
    if (this.#disposed || this.#transports.get(slot.sessionId) !== slot) return;
    slot.state = { kind: "failed" };
    const error = toError(cause);
    this.#onError(error);
    this.#receiveFrame(slot, {
      type: "closed",
      failure: { reason: "transport", kind: "error", message: error.message }
    });
  }

  #receiveFrame(
    slot: TransportSlot<Content, EventPayload, Connection>,
    frame: SessionSyncTransportFrame<Content, EventPayload>
  ): void {
    if (this.#disposed || this.#transports.get(slot.sessionId) !== slot) return;
    const state = slot.sync.getSnapshot();
    if (state.generation !== slot.generation || state.phase === "closed") return;

    if (frame.type === "activity") {
      if (state.phase === "live") this.#refreshWatchdog(slot);
      return;
    }
    if (frame.type === "snapshot" || frame.type === "event" || frame.type === "live") {
      this.#refreshWatchdog(slot);
    }

    const previous = slot.sync.getSnapshot();
    switch (frame.type) {
      case "snapshot":
        slot.sync.dispatch({
          type: "snapshot_received",
          sessionId: slot.sessionId,
          generation: slot.generation,
          snapshot: frame.snapshot
        });
        break;
      case "event":
        slot.sync.dispatch({
          type: "event_received",
          sessionId: slot.sessionId,
          generation: slot.generation,
          event: frame.event
        });
        break;
      case "live":
        slot.sync.dispatch({
          type: "live_received",
          sessionId: slot.sessionId,
          generation: slot.generation,
          caughtUpThrough: frame.caughtUpThrough
        });
        break;
      case "invalidate":
        slot.sync.dispatch({
          type: "invalidation_received",
          sessionId: slot.sessionId,
          generation: slot.generation,
          sequence: frame.sequence
        });
        break;
      case "overflow":
        slot.sync.dispatch({
          type: "overflow_received",
          sessionId: slot.sessionId,
          generation: slot.generation,
          ...(frame.reason === undefined ? {} : { reason: frame.reason }),
          ...(frame.cursor === undefined ? {} : { cursor: frame.cursor })
        });
        break;
      case "protocol_error":
        slot.sync.dispatch({
          type: "protocol_error_received",
          sessionId: slot.sessionId,
          generation: slot.generation,
          message: frame.message
        });
        break;
      case "fatal":
        slot.sync.dispatch({
          type: "recovery_failed",
          sessionId: slot.sessionId,
          generation: slot.generation,
          failure: frame.failure
        });
        break;
      case "closed":
        this.#retireTransport(slot);
        slot.sync.dispatch({
          type: "transport_closed",
          sessionId: slot.sessionId,
          generation: slot.generation,
          failure: frame.failure
        });
        break;
    }
    const current = slot.sync.getSnapshot();
    if (current === previous) return;
    this.#publishTransition({ slot, frame, previous, current });
  }

  #publishTransition({
    slot,
    frame,
    previous,
    current
  }: {
    readonly slot: SessionSyncSlot<Content, EventPayload>;
    readonly frame: SessionSyncRuntimeTransitionFrame<Content, EventPayload>;
    readonly previous: SessionSyncState<Content, EventPayload>;
    readonly current: SessionSyncState<Content, EventPayload>;
  }): void {
    try {
      this.#onTransition({
        sessionId: slot.sessionId,
        generation: slot.generation,
        frame,
        previous,
        current
      });
    } catch (cause) {
      const error = toError(cause);
      this.#onError(error);
      const failurePrevious = slot.sync.getSnapshot();
      if (failurePrevious.phase === "closed" || failurePrevious.phase === "failed") return;
      slot.sync.dispatch({
        type: "projection_error_received",
        sessionId: slot.sessionId,
        generation: failurePrevious.generation,
        message: error.message
      });
      const failed = slot.sync.getSnapshot();
      if (failed === failurePrevious) return;
      try {
        this.#onTransition({
          sessionId: slot.sessionId,
          generation: failurePrevious.generation,
          frame,
          previous: failurePrevious,
          current: failed
        });
      } catch (failureCause) {
        this.#onError(toError(failureCause));
      }
    }
  }

  #observe(sync: SessionSync<Content, EventPayload>): void {
    if (this.#observed.has(sync.sessionId) || sync.getSnapshot().phase === "closed") return;
    const release = sync.subscribe(() => {
      const state = sync.getSnapshot();
      if (state.phase === "closed") {
        this.#clearRecovery(sync.sessionId);
        this.#singleProbes.delete(sync.sessionId);
        this.#clearDelay(sync.sessionId);
        this.#observed.get(sync.sessionId)?.release();
        this.#observed.delete(sync.sessionId);
        if (this.#observed.size === 0) {
          this.#stopLifecycle?.();
          this.#stopLifecycle = undefined;
        }
      } else if (state.phase === "live") {
        this.#clearRecovery(sync.sessionId);
        this.#singleProbes.delete(sync.sessionId);
      } else if (state.phase === "failed" && state.failure.reason !== "transport")
        this.#clearRecovery(sync.sessionId);
      else if (
        state.phase === "resuming" &&
        state.retryFailure === undefined &&
        this.#recoveries.get(sync.sessionId)?.failed
      )
        this.#clearRecovery(sync.sessionId);
    });
    this.#observed.set(sync.sessionId, { sync, release });
    if (this.#lifecycle !== undefined && this.#stopLifecycle === undefined) {
      this.#stopLifecycle = this.#lifecycle.subscribe(() => this.#serviceChanged());
      this.#service = this.#lifecycle.getSnapshot();
    }
  }

  #serviceReady(): boolean {
    return (
      this.#lifecycle === undefined ||
      (this.#service?.status === "ready" && !this.#service.suspended)
    );
  }

  #serviceChanged(): void {
    const next = this.#lifecycle?.getSnapshot();
    if (
      next === undefined ||
      (this.#service !== undefined && next.revision <= this.#service.revision)
    )
      return;
    const previous = this.#service;
    this.#service = next;
    for (const { sync } of [...this.#observed.values()]) {
      const state = sync.getSnapshot();
      if (state.phase === "closed") continue;
      const episode = this.#recoveries.get(sync.sessionId);
      if (episode !== undefined) this.#armDeadline(sync, episode);
      if (!openStreamsMayContinue(next)) {
        if (state.phase === "failed") continue;
        const slot = this.#transports.get(sync.sessionId);
        if (slot !== undefined) this.#retireTransport(slot);
        const watchdog = this.#watchdogs.get(sync.sessionId);
        if (watchdog !== undefined) this.#retireWatchdog(watchdog);
        if (episode?.retry !== undefined) {
          this.#timers.cancel({ timer: episode.retry });
          episode.retry = undefined;
        }
        this.#loseConnection(sync, "Arden isn’t answering right now.");
      } else if (previous?.status !== "ready" || previous.suspended) {
        if (state.phase === "failed") {
          if (state.failure.reason === "transport") {
            this.#singleProbes.add(sync.sessionId);
            sync.dispatch({ type: "refresh_requested", sessionId: sync.sessionId });
          }
        } else if (state.phase === "resuming") this.#attempt(sync);
      }
    }
  }

  #loseConnection(sync: SessionSync<Content, EventPayload>, message: string): void {
    const previous = sync.getSnapshot();
    if (previous.phase === "closed" || previous.phase === "failed") return;
    if (previous.phase === "resuming" && previous.retryFailure !== undefined) {
      this.#waitToResume(sync, previous.retryFailure);
      return;
    }
    const failure = {
      reason: "transport",
      kind: "error",
      message
    } satisfies SessionSyncTransportFailure;
    sync.dispatch({
      type: "transport_closed",
      sessionId: sync.sessionId,
      generation: previous.generation,
      failure
    });
    this.#publishTransition({
      slot: { sessionId: sync.sessionId, generation: previous.generation, sync },
      frame: { type: "closed", failure },
      previous,
      current: sync.getSnapshot()
    });
  }

  #beginRecovery(sync: SessionSync<Content, EventPayload>): RecoveryEpisode<TimerHandle> {
    let episode = this.#recoveries.get(sync.sessionId);
    if (episode === undefined) {
      episode = {
        deadline: new RecoveryDeadline({
          timers: this.#timers,
          now: this.#now,
          suspended: this.#service?.suspended ?? false
        }),
        attempts: 0,
        failure: {
          reason: "transport",
          kind: "error",
          message: "Arden isn’t answering right now."
        },
        retry: undefined,
        failed: false
      };
      this.#recoveries.set(sync.sessionId, episode);
      this.#armDeadline(sync, episode);
    }
    return episode;
  }

  #waitToResume(
    sync: SessionSync<Content, EventPayload>,
    failure: SessionSyncTransportFailure | undefined
  ): void {
    const episode = this.#beginRecovery(sync);
    if (episode.failed) return;
    if (failure !== undefined) episode.failure = failure;
    if (failure !== undefined && this.#singleProbes.has(sync.sessionId)) {
      this.#exhaust(sync, episode);
      return;
    }
    if (this.#service?.status === "failed" && !this.#service.suspended) {
      this.#exhaust(sync, episode);
      return;
    }
    if (!this.#serviceReady() || episode.retry !== undefined) return;
    const delayMs = recoveryRetryDelay(episode.attempts++);
    episode.retry = this.#timers.schedule({
      delayMs,
      onFire: () => {
        episode.retry = undefined;
        this.#attempt(sync);
      }
    });
  }

  #attempt(sync: SessionSync<Content, EventPayload>): void {
    if (this.#disposed || !this.#serviceReady()) return;
    const state = sync.getSnapshot();
    if (state.phase !== "resuming") return;
    const episode = this.#recoveries.get(sync.sessionId);
    if (episode?.failed) return;
    if (episode?.retry !== undefined) {
      this.#timers.cancel({ timer: episode.retry });
      episode.retry = undefined;
    }
    this.#resume(
      { type: "resume", sessionId: sync.sessionId, generation: state.generation },
      sync,
      true
    );
  }

  #armDeadline(
    sync: SessionSync<Content, EventPayload>,
    episode: RecoveryEpisode<TimerHandle>
  ): void {
    episode.deadline.arm({
      suspended: this.#service?.suspended ?? false,
      settled: episode.failed,
      onExpire: () => this.#exhaust(sync, episode)
    });
  }

  #exhaust(sync: SessionSync<Content, EventPayload>, episode: RecoveryEpisode<TimerHandle>): void {
    if (this.#disposed || this.#recoveries.get(sync.sessionId) !== episode) return;
    episode.failed = true;
    if (episode.retry !== undefined) this.#timers.cancel({ timer: episode.retry });
    episode.deadline.cancel();
    episode.retry = undefined;
    const previous = sync.getSnapshot();
    if (previous.phase === "closed" || previous.phase === "failed") return;
    sync.dispatch({
      type: "recovery_failed",
      sessionId: sync.sessionId,
      generation: previous.generation,
      failure: episode.failure
    });
    this.#publishTransition({
      slot: { sessionId: sync.sessionId, generation: previous.generation, sync },
      frame: { type: "closed", failure: episode.failure },
      previous,
      current: sync.getSnapshot()
    });
  }

  #clearRecovery(id: string): void {
    const episode = this.#recoveries.get(id);
    if (episode === undefined) return;
    if (episode.retry !== undefined) this.#timers.cancel({ timer: episode.retry });
    episode.deadline.cancel();
    this.#recoveries.delete(id);
  }

  #clearDelay(id: string): void {
    const timer = this.#delays.get(id);
    if (timer === undefined) return;
    this.#timers.cancel({ timer });
    this.#delays.delete(id);
  }

  #refreshWatchdog(slot: TransportSlot<Content, EventPayload, Connection>): void {
    const state = slot.sync.getSnapshot();
    if (
      state.generation !== slot.generation ||
      (state.phase !== "resuming" && state.phase !== "catching_up" && state.phase !== "live")
    ) {
      return;
    }
    const existing = this.#watchdogs.get(slot.sessionId);
    if (existing !== undefined) this.#retireWatchdog(existing);
    this.#armWatchdog(
      {
        type: "arm_watchdog",
        sessionId: slot.sessionId,
        generation: slot.generation
      },
      slot.sync
    );
  }

  #closeTransport(
    command: Extract<SessionSyncCommand, { readonly type: "close_transport" }>
  ): void {
    const slot = this.#transports.get(command.sessionId);
    if (slot?.generation !== command.generation) return;
    this.#retireTransport(slot);
  }

  #retireTransport(slot: TransportSlot<Content, EventPayload, Connection>): void {
    if (this.#transports.get(slot.sessionId) === slot) {
      this.#transports.delete(slot.sessionId);
    }
    if (slot.state.kind === "open") this.#closeConnection(slot.state.connection);
  }

  #closeConnection(connection: Connection): void {
    try {
      void Promise.resolve(this.#transport.close({ connection })).catch((cause) => {
        this.#onError(toError(cause));
      });
    } catch (cause) {
      this.#onError(toError(cause));
    }
  }

  #armWatchdog(
    command: Extract<SessionSyncCommand, { readonly type: "arm_watchdog" }>,
    sync: SessionSync<Content, EventPayload>
  ): void {
    const state = sync.getSnapshot();
    if (this.#transports.get(command.sessionId)?.generation !== command.generation) return;
    if (
      state.generation !== command.generation ||
      (state.phase !== "resuming" && state.phase !== "catching_up" && state.phase !== "live")
    ) {
      return;
    }

    const existing = this.#watchdogs.get(command.sessionId);
    if (existing?.generation === command.generation) return;
    if (existing !== undefined) this.#retireWatchdog(existing);

    const token = {};
    const arming: WatchdogSlot<Content, EventPayload, TimerHandle> = {
      kind: "arming",
      sessionId: command.sessionId,
      generation: command.generation,
      sync,
      token
    };
    this.#watchdogs.set(command.sessionId, arming);
    const timer = this.#timers.schedule({
      delayMs: this.#watchdogMs,
      onFire: () => this.#fireWatchdog(arming)
    });
    if (this.#disposed || this.#watchdogs.get(command.sessionId)?.token !== token) {
      this.#timers.cancel({ timer });
      return;
    }
    this.#watchdogs.set(command.sessionId, { ...arming, kind: "armed", timer });
  }

  #fireWatchdog(slot: WatchdogSlot<Content, EventPayload, TimerHandle>): void {
    if (this.#disposed || this.#watchdogs.get(slot.sessionId)?.token !== slot.token) return;
    this.#watchdogs.delete(slot.sessionId);
    const previous = slot.sync.getSnapshot();
    const transport = this.#transports.get(slot.sessionId);
    if (transport !== undefined) this.#retireTransport(transport);
    slot.sync.dispatch({
      type: "watchdog_fired",
      sessionId: slot.sessionId,
      generation: slot.generation
    });
    const current = slot.sync.getSnapshot();
    if (current === previous) return;
    this.#publishTransition({ slot, frame: { type: "watchdog" }, previous, current });
  }

  #cancelWatchdog(
    command: Extract<SessionSyncCommand, { readonly type: "cancel_watchdog" }>
  ): void {
    const slot = this.#watchdogs.get(command.sessionId);
    if (slot?.generation !== command.generation) return;
    this.#retireWatchdog(slot);
  }

  #retireWatchdog(slot: WatchdogSlot<Content, EventPayload, TimerHandle>): void {
    if (this.#watchdogs.get(slot.sessionId)?.token === slot.token) {
      this.#watchdogs.delete(slot.sessionId);
    }
    if (slot.kind === "armed") this.#timers.cancel({ timer: slot.timer });
  }
}
