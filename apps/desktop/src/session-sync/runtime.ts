import {
  openStreamsMayContinue,
  type ServiceLifecycle,
  type ServiceLifecycleState
} from "@/lib/desktop/serviceLifecycle";
import type { SessionSync } from "@/session-sync/registry";
import {
  type SessionSyncCommand,
  type SessionSyncState,
  type SessionSyncTransportFailure
} from "@/session-sync/stateMachineTypes";
import { toError } from "@arden-hq/std/errors";
import { SessionWatchdogs } from "@/session-sync/sessionWatchdogs";
import { isExplicitRefreshTransition, SessionRecoveries } from "@/session-sync/sessionRecoveries";
import {
  sessionFrameInput,
  type RecoveryEpisode,
  type SessionSyncRuntimeOptions,
  type SessionSyncRuntimeTransition,
  type SessionSyncRuntimeTransitionFrame,
  type SessionSyncSlot,
  type SessionSyncTimerAdapter,
  type SessionSyncTransportAdapter,
  type SessionSyncTransportFrame,
  type TransportSlot,
  type WatchdogSlot
} from "@/session-sync/runtimeTypes";

export class SessionSyncRuntime<Content, EventPayload, Connection, TimerHandle> {
  readonly #transport: SessionSyncTransportAdapter<Content, EventPayload, Connection>;
  readonly #timers: SessionSyncTimerAdapter<TimerHandle>;
  readonly #onError: (error: Error) => void;
  readonly #onTransition: (transition: SessionSyncRuntimeTransition<Content, EventPayload>) => void;
  readonly #transports = new Map<string, TransportSlot<Content, EventPayload, Connection>>();
  readonly #watchdogs: SessionWatchdogs<Content, EventPayload, TimerHandle>;
  readonly #lifecycle: ServiceLifecycle | undefined;
  readonly #now: () => number;
  readonly #observed = new Map<
    string,
    { sync: SessionSync<Content, EventPayload>; release: () => void }
  >();
  readonly #recoveries: SessionRecoveries<Content, EventPayload, TimerHandle>;
  readonly #delays = new Map<string, TimerHandle>();
  readonly #internalRefreshes = new Set<string>();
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
    if (!Number.isFinite(watchdogMs) || watchdogMs < 0)
      throw new Error(`watchdogMs must be a non-negative finite number, received ${watchdogMs}`);
    this.#lifecycle = lifecycle;
    this.#now = now;
    this.#transport = transport;
    this.#timers = timers;
    this.#onError = onError;
    this.#onTransition = onTransition;
    this.#watchdogs = new SessionWatchdogs({
      timers,
      watchdogMs,
      disposed: () => this.#disposed,
      transportGeneration: (id) => this.#transports.get(id)?.generation,
      onFire: (slot) => this.#fireWatchdog(slot)
    });
    this.#recoveries = new SessionRecoveries({
      timers,
      now: this.#now,
      suspended: () => this.#service?.suspended ?? false,
      onExpire: (sync, episode) => this.#exhaust(sync, episode)
    });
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
          this.#delays.set(
            command.sessionId,
            this.#timers.schedule({
              delayMs: command.delayMs,
              onFire: () => {
                if (!this.#disposed) {
                  this.#delays.delete(command.sessionId);
                  this.#resume(command, sync);
                }
              }
            })
          );
          return;
        }
        this.#resume(command, sync);
        return;
      case "close_transport": {
        const slot = this.#transports.get(command.sessionId);
        if (slot?.generation === command.generation) this.#retireTransport(slot);
        return;
      }
      case "arm_watchdog":
        this.#watchdogs.arm(command, sync);
        return;
      case "cancel_watchdog":
        this.#watchdogs.cancel(command);
        return;
    }
  };

  resetRecovery({ sessionId }: { readonly sessionId: string }): void {
    this.#recoveries.reset(sessionId);
    this.#clearDelay(sessionId);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const entry of this.#observed.values()) entry.release();
    this.#observed.clear();
    this.#stopLifecycle?.();
    this.#stopLifecycle = undefined;
    this.#recoveries.clearAll();
    for (const id of this.#delays.keys()) this.#clearDelay(id);
    for (const slot of [...this.#transports.values()]) this.#retireTransport(slot);
    this.#watchdogs.retireAll();
  }

  #resume(
    command: Extract<SessionSyncCommand, { readonly type: "resume" }>,
    sync: SessionSync<Content, EventPayload>,
    admitted = false
  ): void {
    const state = sync.getSnapshot();
    if (state.generation !== command.generation || state.phase !== "resuming") return;
    if (!admitted && (state.retryFailure !== undefined || !this.#serviceReady()))
      return this.#waitToResume(sync, state.retryFailure);
    if (!this.#serviceReady()) return;
    this.#recoveries.begin(sync);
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
    this.#watchdogs.arm(
      { type: "arm_watchdog", sessionId: slot.sessionId, generation: slot.generation },
      sync
    );

    const afterSequence =
      state.mode === "incremental" &&
      state.projection.kind === "authoritative" &&
      state.appliedSequence > 0
        ? state.appliedSequence
        : undefined;
    let opening: Promise<Connection>;
    try {
      opening = this.#transport.open({
        sessionId: command.sessionId,
        generation: command.generation,
        ...(afterSequence === undefined ? {} : { afterSequence }),
        onFrame: (frame) => this.#receiveFrame(slot, frame)
      });
    } catch (cause) {
      return this.#failOpen(slot, cause);
    }
    void opening.then(
      (connection) => {
        if (this.#disposed || this.#transports.get(slot.sessionId) !== slot)
          this.#closeConnection(connection);
        else slot.state = { kind: "open", connection };
      },
      (cause) => this.#failOpen(slot, cause)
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
    const previous = slot.sync.getSnapshot();
    if (previous.generation !== slot.generation || previous.phase === "closed") return;
    if (frame.type === "activity") {
      if (previous.phase === "live") this.#watchdogs.refresh(slot);
      return;
    }
    if (
      frame.type === "snapshot" ||
      frame.type === "event" ||
      frame.type === "events" ||
      frame.type === "live"
    )
      this.#watchdogs.refresh(slot);
    if (frame.type === "closed") this.#retireTransport(slot);
    slot.sync.dispatch(
      sessionFrameInput({ sessionId: slot.sessionId, generation: slot.generation }, frame)
    );
    const current = slot.sync.getSnapshot();
    if (current !== previous) this.#publishTransition({ slot, frame, previous, current });
  }

  #emitTransition(
    slot: SessionSyncSlot<Content, EventPayload>,
    frame: SessionSyncRuntimeTransitionFrame<Content, EventPayload>,
    previous: SessionSyncState<Content, EventPayload>,
    current: SessionSyncState<Content, EventPayload>
  ): void {
    this.#onTransition({
      sessionId: slot.sessionId,
      generation: previous.generation,
      frame,
      previous,
      current
    });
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
        this.#emitTransition(slot, frame, failurePrevious, failed);
      } catch (failureCause) {
        this.#onError(toError(failureCause));
      }
    }
  }

  #observe(sync: SessionSync<Content, EventPayload>): void {
    if (this.#observed.has(sync.sessionId) || sync.getSnapshot().phase === "closed") return;
    let previous = sync.getSnapshot();
    const release = sync.subscribe(() => {
      const [state, prior] = [sync.getSnapshot(), previous];
      previous = state;
      if (state.phase === "closed") {
        this.resetRecovery({ sessionId: sync.sessionId });
        this.#observed.get(sync.sessionId)?.release();
        this.#observed.delete(sync.sessionId);
        if (this.#observed.size === 0) {
          this.#stopLifecycle?.();
          this.#stopLifecycle = undefined;
        }
      } else if (state.phase === "live") {
        this.#recoveries.reset(sync.sessionId);
      } else if (state.phase === "failed") {
        if (
          (state.failure.reason === "overflow" || state.failure.reason === "projection") &&
          !this.#disposed
        ) {
          this.#recoveries.scheduleColdResume(sync, {
            serviceReady: this.#serviceReady(),
            onRefresh: () => {
              if (!this.#disposed && this.#serviceReady() && sync.getSnapshot().phase === "failed")
                this.#dispatchInternalRefresh(sync);
            }
          });
        } else if (state.failure.reason !== "transport") this.#recoveries.clear(sync.sessionId);
      } else if (
        !this.#internalRefreshes.has(sync.sessionId) &&
        isExplicitRefreshTransition(prior, state)
      ) {
        this.resetRecovery({ sessionId: sync.sessionId });
      } else if (
        state.phase === "resuming" &&
        state.retryFailure === undefined &&
        this.#recoveries.get(sync.sessionId)?.failed
      ) {
        this.#recoveries.clear(sync.sessionId);
      }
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
      if (episode !== undefined) this.#recoveries.armDeadline(sync, episode);
      if (!openStreamsMayContinue(next)) {
        this.#recoveries.cancelRetry(sync.sessionId);
        if (state.phase === "failed") continue;
        const slot = this.#transports.get(sync.sessionId);
        if (slot !== undefined) this.#retireTransport(slot);
        const watchdog = this.#watchdogs.get(sync.sessionId);
        if (watchdog !== undefined) this.#watchdogs.retire(watchdog);
        this.#loseConnection(sync, "Arden isn’t answering right now.");
      } else if (previous?.status !== "ready" || previous.suspended) {
        if (state.phase === "failed" && this.#recoveries.beginProbe(sync.sessionId))
          this.#dispatchInternalRefresh(sync);
        else if (state.phase === "resuming") this.#attempt(sync);
      }
    }
  }

  #dispatchInternalRefresh(sync: SessionSync<Content, EventPayload>): void {
    this.#internalRefreshes.add(sync.sessionId);
    try {
      sync.dispatch({ type: "refresh_requested", sessionId: sync.sessionId });
    } finally {
      this.#internalRefreshes.delete(sync.sessionId);
    }
  }

  #loseConnection(sync: SessionSync<Content, EventPayload>, message: string): void {
    const previous = sync.getSnapshot();
    if (previous.phase === "closed" || previous.phase === "failed") return;
    if (previous.phase === "resuming" && previous.retryFailure !== undefined)
      return this.#waitToResume(sync, previous.retryFailure);
    const failure: SessionSyncTransportFailure = { reason: "transport", kind: "error", message };
    sync.dispatch({
      type: "transport_closed",
      sessionId: sync.sessionId,
      generation: previous.generation,
      failure
    });
    this.#emitTransition(
      { sessionId: sync.sessionId, generation: previous.generation, sync },
      { type: "closed", failure },
      previous,
      sync.getSnapshot()
    );
  }

  #waitToResume(
    sync: SessionSync<Content, EventPayload>,
    failure: SessionSyncTransportFailure | undefined
  ): void {
    this.#recoveries.scheduleTransportRetry(sync, {
      failure,
      serviceFailed: this.#service?.status === "failed" && !this.#service.suspended,
      serviceReady: this.#serviceReady(),
      onExhaust: (episode) => this.#exhaust(sync, episode),
      onAttempt: () => this.#attempt(sync)
    });
  }

  #attempt(sync: SessionSync<Content, EventPayload>): void {
    if (this.#disposed || !this.#serviceReady()) return;
    const state = sync.getSnapshot();
    if (state.phase !== "resuming" || this.#recoveries.get(sync.sessionId)?.failed) return;
    this.#recoveries.cancelRetry(sync.sessionId);
    this.#resume(
      { type: "resume", sessionId: sync.sessionId, generation: state.generation },
      sync,
      true
    );
  }

  #exhaust(sync: SessionSync<Content, EventPayload>, episode: RecoveryEpisode<TimerHandle>): void {
    if (this.#disposed || this.#recoveries.get(sync.sessionId) !== episode) return;
    this.#recoveries.settle(episode);
    const previous = sync.getSnapshot();
    if (previous.phase === "closed" || previous.phase === "failed") return;
    sync.dispatch({
      type: "recovery_failed",
      sessionId: sync.sessionId,
      generation: previous.generation,
      failure: episode.failure
    });
    this.#emitTransition(
      { sessionId: sync.sessionId, generation: previous.generation, sync },
      { type: "closed", failure: episode.failure },
      previous,
      sync.getSnapshot()
    );
  }

  #clearDelay(id: string): void {
    const timer = this.#delays.get(id);
    if (timer === undefined) return;
    this.#timers.cancel({ timer });
    this.#delays.delete(id);
  }

  #retireTransport(slot: TransportSlot<Content, EventPayload, Connection>): void {
    if (this.#transports.get(slot.sessionId) === slot) this.#transports.delete(slot.sessionId);
    if (slot.state.kind === "open") this.#closeConnection(slot.state.connection);
  }

  #closeConnection(connection: Connection): void {
    try {
      void Promise.resolve(this.#transport.close({ connection })).catch((cause) =>
        this.#onError(toError(cause))
      );
    } catch (cause) {
      this.#onError(toError(cause));
    }
  }

  #fireWatchdog(slot: WatchdogSlot<Content, EventPayload, TimerHandle>): void {
    const previous = slot.sync.getSnapshot();
    const transport = this.#transports.get(slot.sessionId);
    if (transport !== undefined) this.#retireTransport(transport);
    slot.sync.dispatch({
      type: "watchdog_fired",
      sessionId: slot.sessionId,
      generation: slot.generation
    });
    const current = slot.sync.getSnapshot();
    if (current !== previous)
      this.#publishTransition({ slot, frame: { type: "watchdog" }, previous, current });
  }
}
