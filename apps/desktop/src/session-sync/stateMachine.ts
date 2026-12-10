import {
  type CatchingUpSessionSyncState,
  type LiveSessionSyncState,
  type PendingStreamItem,
  type ResumingSessionSyncState,
  type SessionDocument,
  type SessionProjectionResult,
  type SessionRunState,
  type SessionRunTransition,
  type SessionSnapshot,
  type SessionStreamEvent,
  type SessionSyncCommand,
  type SessionSyncFailure,
  type SessionSyncOverflowSource,
  type SessionSyncReducer,
  type SessionSyncReducerOptions,
  type SessionSyncResumeMode,
  type SessionSyncState,
  type SessionSyncTransition,
  type SessionSyncTransportFailure
} from "@/session-sync/stateMachineTypes";
import {
  MAX_ACTIVE_PROJECTION_RESUME_DELAY_MS,
  OVERFLOW_RESUME_DELAY_STEP_MS,
  cancelWatchdog,
  changed,
  closeTransport,
  installPreview,
  resumeCommands,
  startResuming,
  toClosed,
  unchanged
} from "@/session-sync/sessionSyncStates";

export function createSessionSyncReducer<Content, Event>({
  applyEvent,
  applyEvents,
  maxPendingItems = 1_024,
  maxOverflowRestarts = 3,
  overflowStrategy = "cold_resume"
}: SessionSyncReducerOptions<Content, Event>): SessionSyncReducer<Content, Event> {
  if (!Number.isInteger(maxPendingItems) || maxPendingItems < 1)
    throw new Error(`maxPendingItems must be a positive integer, received ${maxPendingItems}`);
  if (!Number.isInteger(maxOverflowRestarts) || maxOverflowRestarts < 0)
    throw new Error(
      `maxOverflowRestarts must be a non-negative integer, received ${maxOverflowRestarts}`
    );

  return (state, input) => {
    if (input.sessionId !== state.sessionId) return unchanged(state);
    switch (input.type) {
      case "observer_acquired":
        return acquireObserver(state, input.initialMode);
      case "observer_released":
        return releaseObserver(state);
      case "refresh_requested":
        return refresh(state);
      case "cache_preview_received":
        return installPreview(state, input.document);
      case "snapshot_received":
        return isCurrentGeneration(state, input.generation)
          ? installSnapshot(state, input.snapshot, applyEvent, applyEvents)
          : unchanged(state);
      case "event_received":
        return isCurrentGeneration(state, input.generation)
          ? receiveStreamItem(
              state,
              { kind: "event", event: input.event },
              applyEvent,
              maxPendingItems,
              overflowStrategy,
              maxOverflowRestarts
            )
          : unchanged(state);
      case "events_received":
        return isCurrentGeneration(state, input.generation)
          ? receiveStreamEvents(
              state,
              input.events,
              applyEvent,
              applyEvents,
              maxPendingItems,
              overflowStrategy,
              maxOverflowRestarts
            )
          : unchanged(state);
      case "live_received":
        return isCurrentGeneration(state, input.generation)
          ? receiveStreamItem(
              state,
              { kind: "live", caughtUpThrough: input.caughtUpThrough },
              applyEvent,
              maxPendingItems,
              overflowStrategy,
              maxOverflowRestarts
            )
          : unchanged(state);
      case "invalidation_received":
        return isCurrentGeneration(state, input.generation) &&
          input.sequence > state.appliedSequence
          ? refresh(state)
          : unchanged(state);
      case "overflow_received":
        return isCurrentGeneration(state, input.generation)
          ? handleOverflow(state, overflowStrategy, maxOverflowRestarts, input.reason)
          : unchanged(state);
      case "protocol_error_received":
        return isCurrentGeneration(state, input.generation)
          ? fail(state, { reason: "protocol", message: input.message }, true)
          : unchanged(state);
      case "projection_error_received":
        return isCurrentGeneration(state, input.generation)
          ? fail(state, { reason: "projection", message: input.message }, true)
          : unchanged(state);
      case "transport_closed":
        if (
          !isCurrentGeneration(state, input.generation) ||
          state.phase === "closed" ||
          state.phase === "failed"
        )
          return unchanged(state);
        return restart(
          state,
          retryMode(state),
          false,
          state.overflowRestarts,
          preferTransportFailure(retryFailureOf(state), input.failure)
        );
      case "recovery_failed":
        return isCurrentGeneration(state, input.generation)
          ? fail(state, input.failure, true)
          : unchanged(state);
      case "watchdog_fired":
        return isCurrentGeneration(state, input.generation) && hasWatchdog(state)
          ? restart(
              state,
              retryMode(state),
              true,
              state.overflowRestarts,
              retryFailureOf(state) ?? {
                reason: "transport",
                kind: "error",
                message: "Chat stream stopped responding"
              }
            )
          : unchanged(state);
    }
  };
}

function stopCommands<Content, Event>(
  state: SessionSyncState<Content, Event>,
  closeCurrent: boolean
): SessionSyncCommand[] {
  const commands: SessionSyncCommand[] = [];
  if (hasWatchdog(state)) commands.push(cancelWatchdog(state));
  if (closeCurrent && state.phase !== "closed" && state.phase !== "failed")
    commands.push(closeTransport(state));
  return commands;
}

function refresh<Content, Event>(
  state: SessionSyncState<Content, Event>
): SessionSyncTransition<Content, Event> {
  if (state.observerCount === 0) return unchanged(state);
  if (
    ((state.phase === "resuming" && state.retryFailure === undefined) ||
      state.phase === "catching_up") &&
    state.mode === "cold"
  ) {
    return state.refreshQueued ? unchanged(state) : changed({ ...state, refreshQueued: true });
  }
  return restart(state, "cold", state.phase !== "closed" && state.phase !== "failed", 0, undefined);
}

function acquireObserver<Content, Event>(
  state: SessionSyncState<Content, Event>,
  initialMode: SessionSyncResumeMode
): SessionSyncTransition<Content, Event> {
  if (state.observerCount > 0 || state.phase !== "closed")
    return changed({ ...state, observerCount: state.observerCount + 1 });
  const next = startResuming<Content, Event>(
    state,
    initialMode,
    state.generation + 1,
    1,
    0,
    undefined
  );
  return changed<Content, Event>(next, resumeCommands(next));
}

function releaseObserver<Content, Event>(
  state: SessionSyncState<Content, Event>
): SessionSyncTransition<Content, Event> {
  if (state.observerCount === 0) return unchanged(state);
  if (state.observerCount > 1) return changed({ ...state, observerCount: state.observerCount - 1 });
  return changed(toClosed(state), stopCommands(state, true));
}

function installSnapshot<Content, Event>(
  state: SessionSyncState<Content, Event>,
  snapshot: SessionSnapshot<Content>,
  applyEvent: SessionSyncReducerOptions<Content, Event>["applyEvent"],
  applyEvents: SessionSyncReducerOptions<Content, Event>["applyEvents"]
): SessionSyncTransition<Content, Event> {
  if (state.phase !== "resuming") return unchanged(state);
  let nextState: SessionSyncState<Content, Event> = {
    phase: "catching_up",
    sessionId: state.sessionId,
    generation: state.generation,
    observerCount: state.observerCount,
    appliedSequence: snapshot.sequence,
    overflowRestarts: state.overflowRestarts,
    projection: { kind: "authoritative", document: snapshot.document },
    mode: state.mode,
    refreshQueued: state.refreshQueued,
    retryFailure: state.retryFailure
  };
  const commands: SessionSyncCommand[] = [];
  let pendingEvents: SessionStreamEvent<Event>[] = [];
  for (const item of state.pending) {
    if (item.kind === "event") {
      pendingEvents.push(item.event);
      continue;
    }
    if (pendingEvents.length > 0) {
      const drained: SessionSyncTransition<Content, Event> = applyStreamEvents(
        nextState,
        pendingEvents,
        applyEvent,
        applyEvents
      );
      nextState = drained.state;
      commands.push(...drained.commands);
      pendingEvents = [];
      if (nextState.phase === "failed") break;
    }
    const transition: SessionSyncTransition<Content, Event> = applyLiveMarker(
      nextState,
      item.caughtUpThrough
    );
    nextState = transition.state;
    commands.push(...transition.commands);
    if (nextState.phase === "failed") break;
  }
  if (nextState.phase !== "failed" && pendingEvents.length > 0) {
    const drained: SessionSyncTransition<Content, Event> = applyStreamEvents(
      nextState,
      pendingEvents,
      applyEvent,
      applyEvents
    );
    nextState = drained.state;
    commands.push(...drained.commands);
  }
  return changed(nextState, commands);
}

function receiveStreamEvents<Content, Event>(
  state: SessionSyncState<Content, Event>,
  events: ReadonlyArray<SessionStreamEvent<Event>>,
  applyEvent: SessionSyncReducerOptions<Content, Event>["applyEvent"],
  applyEvents: SessionSyncReducerOptions<Content, Event>["applyEvents"],
  maxPendingItems: number,
  overflowStrategy: "cold_resume" | "fail",
  maxOverflowRestarts: number
): SessionSyncTransition<Content, Event> {
  if (events.length === 0) return unchanged(state);
  if (state.phase === "resuming") {
    if (state.mode === "incremental" && state.projection.kind === "authoritative") {
      const catchingUp: SessionSyncState<Content, Event> = {
        phase: "catching_up",
        sessionId: state.sessionId,
        generation: state.generation,
        observerCount: state.observerCount,
        appliedSequence: state.appliedSequence,
        overflowRestarts: state.overflowRestarts,
        projection: state.projection,
        mode: state.mode,
        refreshQueued: state.refreshQueued,
        retryFailure: state.retryFailure
      };
      return applyStreamEvents(catchingUp, events, applyEvent, applyEvents);
    }
    return state.pending.length + events.length > maxPendingItems
      ? handleOverflow(state, overflowStrategy, maxOverflowRestarts, undefined)
      : changed({
          ...state,
          pending: [
            ...state.pending,
            ...events.map((event): PendingStreamItem<Event> => ({ kind: "event", event }))
          ]
        });
  }
  return applyStreamEvents(state, events, applyEvent, applyEvents);
}

function applyEventBatch<Content, Event>(
  content: Content,
  events: ReadonlyArray<Event>,
  applyEvent: SessionSyncReducerOptions<Content, Event>["applyEvent"],
  applyEvents: SessionSyncReducerOptions<Content, Event>["applyEvents"]
): SessionProjectionResult<Content> {
  if (applyEvents !== undefined) return applyEvents(content, events);
  let current = content;
  for (const event of events) {
    const projected = applyEvent(current, event);
    if (projected.kind === "failed") return projected;
    current = projected.content;
  }
  return { kind: "applied", content: current };
}

function applyStreamEvents<Content, Event>(
  state: SessionSyncState<Content, Event>,
  events: ReadonlyArray<SessionStreamEvent<Event>>,
  applyEvent: SessionSyncReducerOptions<Content, Event>["applyEvent"],
  applyEvents: SessionSyncReducerOptions<Content, Event>["applyEvents"]
): SessionSyncTransition<Content, Event> {
  if (state.phase !== "catching_up" && state.phase !== "live") return unchanged(state);
  const applicable: SessionStreamEvent<Event>[] = [];
  let cursor = state.appliedSequence;
  for (const event of events) {
    if (event.sequence <= cursor) continue;
    applicable.push(event);
    cursor = event.sequence;
  }
  if (applicable.length === 0) return unchanged(state);
  if (state.projection.kind !== "authoritative")
    return fail(
      state,
      { reason: "protocol", message: "stream event arrived without an authoritative snapshot" },
      true
    );
  const projected = applyEventBatch(
    state.projection.document.content,
    applicable.map((event) => event.payload),
    applyEvent,
    applyEvents
  );
  if (projected.kind === "failed")
    return fail(state, { reason: "projection", message: projected.message }, true);
  let run = state.projection.document.run;
  for (const event of applicable) run = applyRunTransition(run, event.run);
  return changed({
    ...state,
    appliedSequence: cursor,
    projection: { kind: "authoritative", document: { content: projected.content, run } }
  });
}

function receiveStreamItem<Content, Event>(
  state: SessionSyncState<Content, Event>,
  item: PendingStreamItem<Event>,
  applyEvent: SessionSyncReducerOptions<Content, Event>["applyEvent"],
  maxPendingItems: number,
  overflowStrategy: "cold_resume" | "fail",
  maxOverflowRestarts: number
): SessionSyncTransition<Content, Event> {
  if (state.phase === "resuming") {
    if (state.mode === "incremental" && state.projection.kind === "authoritative") {
      const catchingUp: SessionSyncState<Content, Event> = {
        phase: "catching_up",
        sessionId: state.sessionId,
        generation: state.generation,
        observerCount: state.observerCount,
        appliedSequence: state.appliedSequence,
        overflowRestarts: state.overflowRestarts,
        projection: state.projection,
        mode: state.mode,
        refreshQueued: state.refreshQueued,
        retryFailure: state.retryFailure
      };
      return applyStreamItem(catchingUp, item, applyEvent);
    }
    return state.pending.length >= maxPendingItems
      ? handleOverflow(state, overflowStrategy, maxOverflowRestarts, undefined)
      : changed({ ...state, pending: [...state.pending, item] });
  }
  return applyStreamItem(state, item, applyEvent);
}

function applyStreamItem<Content, Event>(
  state: SessionSyncState<Content, Event>,
  item: PendingStreamItem<Event>,
  applyEvent: SessionSyncReducerOptions<Content, Event>["applyEvent"]
): SessionSyncTransition<Content, Event> {
  if (item.kind === "live") return applyLiveMarker(state, item.caughtUpThrough);
  if (
    (state.phase !== "catching_up" && state.phase !== "live") ||
    item.event.sequence <= state.appliedSequence
  )
    return unchanged(state);
  if (state.projection.kind !== "authoritative")
    return fail(
      state,
      { reason: "protocol", message: "stream event arrived without an authoritative snapshot" },
      true
    );
  const projected = applyEvent(state.projection.document.content, item.event.payload);
  if (projected.kind === "failed")
    return fail(state, { reason: "projection", message: projected.message }, true);
  const document: SessionDocument<Content> = {
    content: projected.content,
    run: applyRunTransition(state.projection.document.run, item.event.run)
  };
  return changed({
    ...state,
    appliedSequence: item.event.sequence,
    projection: { kind: "authoritative", document }
  });
}

function applyLiveMarker<Content, Event>(
  state: SessionSyncState<Content, Event>,
  caughtUpThrough: number
): SessionSyncTransition<Content, Event> {
  if (state.phase !== "catching_up") return unchanged(state);
  if (caughtUpThrough < state.appliedSequence)
    return fail(
      state,
      {
        reason: "protocol",
        message: `live boundary ${caughtUpThrough} is behind applied cursor ${state.appliedSequence}`
      },
      true
    );
  if (state.mode === "cold" && state.refreshQueued)
    return restart(state, "cold", true, 0, undefined);
  return changed(
    {
      phase: "live",
      sessionId: state.sessionId,
      generation: state.generation,
      observerCount: state.observerCount,
      appliedSequence: Math.max(state.appliedSequence, caughtUpThrough),
      overflowRestarts: 0,
      catchUpThrough: caughtUpThrough,
      projection: state.projection
    },
    []
  );
}

function applyRunTransition(
  run: SessionRunState,
  transition: SessionRunTransition
): SessionRunState {
  if (transition.kind === "unchanged") return run;
  if (transition.kind === "started")
    return { kind: "running", runId: transition.runId, turnId: transition.turnId };
  if (
    run.kind === "running" &&
    (run.runId !== transition.runId ||
      (run.turnId !== null && transition.turnId !== null && run.turnId !== transition.turnId))
  )
    return run;
  return { kind: "idle" };
}

function handleOverflow<Content, Event>(
  state: SessionSyncState<Content, Event>,
  strategy: "cold_resume" | "fail",
  maxOverflowRestarts: number,
  source: SessionSyncOverflowSource | undefined
): SessionSyncTransition<Content, Event> {
  if (
    strategy === "fail" ||
    (source !== "active_projection" && state.overflowRestarts >= maxOverflowRestarts)
  ) {
    return fail(
      state,
      {
        reason: "overflow",
        message:
          source === "active_projection"
            ? "Live activity outgrew the reload window. It clears when the current work finishes"
            : "Live updates fell behind. Reloading could not catch up"
      },
      true
    );
  }
  const overflowRestarts = state.overflowRestarts + 1;
  const delay = overflowRestarts * OVERFLOW_RESUME_DELAY_STEP_MS;
  return restart(
    state,
    "cold",
    true,
    overflowRestarts,
    undefined,
    source === "active_projection" ? Math.min(delay, MAX_ACTIVE_PROJECTION_RESUME_DELAY_MS) : delay
  );
}

function restart<Content, Event>(
  state: SessionSyncState<Content, Event>,
  mode: SessionSyncResumeMode,
  closeCurrent: boolean,
  overflowRestarts: number,
  retryFailure: SessionSyncTransportFailure | undefined,
  resumeDelayMs?: number
): SessionSyncTransition<Content, Event> {
  if (state.observerCount === 0) return unchanged(state);
  const next = startResuming(
    state,
    mode,
    state.generation + 1,
    state.observerCount,
    overflowRestarts,
    retryFailure
  );
  return changed(next, [
    ...stopCommands(state, closeCurrent),
    ...resumeCommands(next, resumeDelayMs)
  ]);
}

function fail<Content, Event>(
  state: SessionSyncState<Content, Event>,
  failure: SessionSyncFailure,
  closeCurrent: boolean
): SessionSyncTransition<Content, Event> {
  return changed(
    {
      phase: "failed",
      sessionId: state.sessionId,
      generation: state.generation,
      observerCount: state.observerCount,
      appliedSequence: state.appliedSequence,
      overflowRestarts: state.overflowRestarts,
      projection: state.projection,
      failure
    },
    stopCommands(state, closeCurrent)
  );
}

const retryMode = <C, E>(state: SessionSyncState<C, E>): SessionSyncResumeMode =>
  state.phase === "resuming" || state.phase === "catching_up" ? state.mode : "incremental";
const retryFailureOf = <C, E>(
  state: SessionSyncState<C, E>
): SessionSyncTransportFailure | undefined =>
  state.phase === "resuming" || state.phase === "catching_up" ? state.retryFailure : undefined;
const preferTransportFailure = (
  previous: SessionSyncTransportFailure | undefined,
  current: SessionSyncTransportFailure
): SessionSyncTransportFailure => {
  if (current.kind === "error") return current;
  return previous?.kind === "error" ? previous : current;
};
const isCurrentGeneration = <C, E>(state: SessionSyncState<C, E>, generation: number): boolean =>
  state.phase !== "closed" && state.phase !== "failed" && generation === state.generation;
const hasWatchdog = <C, E>(
  state: SessionSyncState<C, E>
): state is
  | ResumingSessionSyncState<C, E>
  | CatchingUpSessionSyncState<C>
  | LiveSessionSyncState<C> =>
  state.phase === "resuming" || state.phase === "catching_up" || state.phase === "live";
