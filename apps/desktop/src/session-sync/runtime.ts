import {
  openStreamsMayContinue,
  type ServiceLifecycle,
  type ServiceLifecycleState
} from "@/lib/desktop/serviceLifecycle";
import type { SessionSync } from "@/session-sync/registry";
import {
  type SessionSyncCommand,
  type SessionSyncState,
  type SessionSyncTransportFailure,
  SESSION_SYNC_COMMAND_TYPE,
  SESSION_SYNC_FAILURE_REASON,
  SESSION_SYNC_STATE_PHASE
} from "@/session-sync/stateMachineTypes";
import { toError } from "@arden-hq/std/errors";
import { sessionFrameInput } from "@/session-sync/sessionFrameInput";
import { SessionWatchdogs } from "@/session-sync/sessionWatchdogs";
import { isExplicitRefreshTransition, SessionRecoveries } from "@/session-sync/sessionRecoveries";
import {
  type RecoveryEpisode,
  type SessionSyncRuntimeOptions,
  type SessionSyncRuntimeTransition,
  type SessionSyncRuntimeTransitionFrame,
  type SessionSyncSlot,
  type SessionSyncTimerAdapter,
  type SessionSyncTransportAdapter,
  type SessionSyncTransportFrame,
  type TransportSlot,
  type WatchdogSlot,
  TRANSPORT_SLOT_STATE_KIND,
  SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE
} from "@/session-sync/runtimeTypes";
import { SERVICE_STATUS } from "@/lib/desktop/bridgeValues";

const CLOSED_FRAME = "closed";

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
    if (!Number.isFinite(watchdogMs) || watchdogMs < 0) {
      throw new Error(`watchdogMs must be a non-negative finite number, received ${watchdogMs}`);
    }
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
      transportGeneration: (sessionId) => this.#transports.get(sessionId)?.generation,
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
      case SESSION_SYNC_COMMAND_TYPE.resume:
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
      case SESSION_SYNC_COMMAND_TYPE.closeTransport:
        this.#closeTransport(command);
        return;
      case SESSION_SYNC_COMMAND_TYPE.armWatchdog:
        this.#watchdogs.arm(command, sync);
        return;
      case SESSION_SYNC_COMMAND_TYPE.cancelWatchdog:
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
    if (
      state.generation !== command.generation ||
      state.phase !== SESSION_SYNC_STATE_PHASE.resuming
    )
      return;
    if (!admitted && (state.retryFailure !== undefined || !this.#serviceReady())) {
      this.#waitToResume(sync, state.retryFailure);
      return;
    }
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
    if (state.generation !== slot.generation || state.phase === SESSION_SYNC_STATE_PHASE.closed)
      return;

    if (frame.type === SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.activity) {
      if (state.phase === SESSION_SYNC_STATE_PHASE.live) this.#watchdogs.refresh(slot);
      return;
    }
    if (
      frame.type === SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.snapshot ||
      frame.type === SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.event ||
      frame.type === SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.live
    ) {
      this.#watchdogs.refresh(slot);
    }

    const previous = slot.sync.getSnapshot();
    if (frame.type === CLOSED_FRAME) this.#retireTransport(slot);
    slot.sync.dispatch(
      sessionFrameInput({ sessionId: slot.sessionId, generation: slot.generation }, frame)
    );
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
      if (
        failurePrevious.phase === SESSION_SYNC_STATE_PHASE.closed ||
        failurePrevious.phase === SESSION_SYNC_STATE_PHASE.failed
      )
        return;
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
    if (
      this.#observed.has(sync.sessionId) ||
      sync.getSnapshot().phase === SESSION_SYNC_STATE_PHASE.closed
    )
      return;
    let previous = sync.getSnapshot();
    const release = sync.subscribe(() => {
      const state = sync.getSnapshot();
      const prior = previous;
      previous = state;
      if (state.phase === SESSION_SYNC_STATE_PHASE.closed) {
        this.#recoveries.reset(sync.sessionId);
        this.#clearDelay(sync.sessionId);
        this.#observed.get(sync.sessionId)?.release();
        this.#observed.delete(sync.sessionId);
        if (this.#observed.size === 0) {
          this.#stopLifecycle?.();
          this.#stopLifecycle = undefined;
        }
      } else if (state.phase === SESSION_SYNC_STATE_PHASE.live) {
        this.#recoveries.reset(sync.sessionId);
      } else if (state.phase === SESSION_SYNC_STATE_PHASE.failed) {
        if (
          state.failure.reason === SESSION_SYNC_FAILURE_REASON.overflow ||
          state.failure.reason === SESSION_SYNC_FAILURE_REASON.projection
        ) {
          if (!this.#disposed) {
            this.#recoveries.scheduleColdResume(sync, {
              serviceReady: this.#serviceReady(),
              onRefresh: () => {
                if (this.#disposed || !this.#serviceReady()) return;
                if (sync.getSnapshot().phase === SESSION_SYNC_STATE_PHASE.failed)
                  this.#dispatchInternalRefresh(sync);
              }
            });
          }
        } else if (state.failure.reason !== SESSION_SYNC_FAILURE_REASON.transport) {
          this.#recoveries.clear(sync.sessionId);
        }
      } else if (
        !this.#internalRefreshes.has(sync.sessionId) &&
        isExplicitRefreshTransition(prior, state)
      ) {
        this.resetRecovery({ sessionId: sync.sessionId });
      } else if (
        state.phase === SESSION_SYNC_STATE_PHASE.resuming &&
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
      (this.#service?.status === SERVICE_STATUS.ready && !this.#service.suspended)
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
      if (state.phase === SESSION_SYNC_STATE_PHASE.closed) continue;
      const episode = this.#recoveries.get(sync.sessionId);
      if (episode !== undefined) this.#recoveries.armDeadline(sync, episode);
      if (!openStreamsMayContinue(next)) {
        this.#recoveries.cancelRetry(sync.sessionId);
        if (state.phase === SESSION_SYNC_STATE_PHASE.failed) continue;
        const slot = this.#transports.get(sync.sessionId);
        if (slot !== undefined) this.#retireTransport(slot);
        const watchdog = this.#watchdogs.get(sync.sessionId);
        if (watchdog !== undefined) this.#watchdogs.retire(watchdog);
        this.#loseConnection(sync, "Arden isn’t answering right now.");
      } else if (previous?.status !== SERVICE_STATUS.ready || previous.suspended) {
        if (state.phase === SESSION_SYNC_STATE_PHASE.failed) {
          if (this.#recoveries.beginProbe(sync.sessionId)) this.#dispatchInternalRefresh(sync);
        } else if (state.phase === SESSION_SYNC_STATE_PHASE.resuming) this.#attempt(sync);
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
    if (
      previous.phase === SESSION_SYNC_STATE_PHASE.closed ||
      previous.phase === SESSION_SYNC_STATE_PHASE.failed
    )
      return;
    if (
      previous.phase === SESSION_SYNC_STATE_PHASE.resuming &&
      previous.retryFailure !== undefined
    ) {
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

  #waitToResume(
    sync: SessionSync<Content, EventPayload>,
    failure: SessionSyncTransportFailure | undefined
  ): void {
    this.#recoveries.scheduleTransportRetry(sync, {
      failure,
      serviceFailed: this.#service?.status === SERVICE_STATUS.failed && !this.#service.suspended,
      serviceReady: this.#serviceReady(),
      onExhaust: (episode) => this.#exhaust(sync, episode),
      onAttempt: () => this.#attempt(sync)
    });
  }

  #attempt(sync: SessionSync<Content, EventPayload>): void {
    if (this.#disposed || !this.#serviceReady()) return;
    const state = sync.getSnapshot();
    if (state.phase !== SESSION_SYNC_STATE_PHASE.resuming) return;
    if (this.#recoveries.get(sync.sessionId)?.failed) return;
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
    if (
      previous.phase === SESSION_SYNC_STATE_PHASE.closed ||
      previous.phase === SESSION_SYNC_STATE_PHASE.failed
    )
      return;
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

  #clearDelay(id: string): void {
    const timer = this.#delays.get(id);
    if (timer === undefined) return;
    this.#timers.cancel({ timer });
    this.#delays.delete(id);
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
    if (slot.state.kind === TRANSPORT_SLOT_STATE_KIND.open)
      this.#closeConnection(slot.state.connection);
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
    if (current === previous) return;
    this.#publishTransition({ slot, frame: { type: "watchdog" }, previous, current });
  }
}
