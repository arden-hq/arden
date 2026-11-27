import {
  type CatchingUpSessionSyncState,
  type LiveSessionSyncState,
  type PendingStreamItem,
  type ResumingSessionSyncState,
  type SessionDocument,
  type SessionRunState,
  type SessionRunTransition,
  type SessionSnapshot,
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
  maxPendingItems = 1_024,
  maxOverflowRestarts = 3,
  overflowStrategy = "cold_resume"
}: SessionSyncReducerOptions<Content, Event>): SessionSyncReducer<Content, Event> {
  if (!Number.isInteger(maxPendingItems) || maxPendingItems < 1) {
    throw new Error(`maxPendingItems must be a positive integer, received ${maxPendingItems}`);
  }
  if (!Number.isInteger(maxOverflowRestarts) || maxOverflowRestarts < 0) {
    throw new Error(
      `maxOverflowRestarts must be a non-negative integer, received ${maxOverflowRestarts}`
    );
  }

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
        if (!isCurrentGeneration(state, input.generation)) return unchanged(state);
        return installSnapshot(state, input.snapshot, applyEvent);
      case "event_received":
        if (!isCurrentGeneration(state, input.generation)) return unchanged(state);
        return receiveStreamItem(
          state,
          { kind: "event", event: input.event },
          applyEvent,
          maxPendingItems,
          overflowStrategy,
          maxOverflowRestarts
        );
      case "live_received":
        if (!isCurrentGeneration(state, input.generation)) return unchanged(state);
        return receiveStreamItem(
          state,
          { kind: "live", caughtUpThrough: input.caughtUpThrough },
          applyEvent,
          maxPendingItems,
          overflowStrategy,
          maxOverflowRestarts
        );
      case "invalidation_received":
        if (!isCurrentGeneration(state, input.generation)) return unchanged(state);
        if (input.sequence <= state.appliedSequence) return unchanged(state);
        return refresh(state);
      case "overflow_received":
        if (!isCurrentGeneration(state, input.generation)) return unchanged(state);
        return handleOverflow(state, overflowStrategy, maxOverflowRestarts, input.reason);
      case "protocol_error_received":
        if (!isCurrentGeneration(state, input.generation)) return unchanged(state);
        return fail(state, { reason: "protocol", message: input.message }, true);
      case "projection_error_received":
        if (!isCurrentGeneration(state, input.generation)) return unchanged(state);
        return fail(state, { reason: "projection", message: input.message }, true);
      case "transport_closed":
        if (!isCurrentGeneration(state, input.generation)) return unchanged(state);
        if (state.phase === "closed" || state.phase === "failed") return unchanged(state);
        const failure = preferTransportFailure(retryFailureOf(state), input.failure);
        return restart(state, retryMode(state), false, state.overflowRestarts, failure);
      case "recovery_failed":
        if (!isCurrentGeneration(state, input.generation)) return unchanged(state);
        return fail(state, input.failure, true);
      case "watchdog_fired":
        if (!isCurrentGeneration(state, input.generation)) return unchanged(state);
        if (!hasWatchdog(state)) {
          return unchanged(state);
        }
        return restart(
          state,
          retryMode(state),
          true,
          state.overflowRestarts,
          retryFailureOf(state) ?? {
            reason: "transport",
            kind: "error",
            message: "Chat stream stopped responding"
          }
        );
    }
  };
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
    if (state.refreshQueued) return unchanged(state);
    return changed({ ...state, refreshQueued: true });
  }
  return restart(state, "cold", state.phase !== "closed" && state.phase !== "failed", 0, undefined);
}

function acquireObserver<Content, Event>(
  state: SessionSyncState<Content, Event>,
  initialMode: SessionSyncResumeMode
): SessionSyncTransition<Content, Event> {
  if (state.observerCount > 0 || state.phase !== "closed") {
    return changed({ ...state, observerCount: state.observerCount + 1 });
  }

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
  if (state.observerCount > 1) {
    return changed({ ...state, observerCount: state.observerCount - 1 });
  }

  const commands: SessionSyncCommand[] = [];
  if (hasWatchdog(state)) {
    commands.push(cancelWatchdog(state));
  }
  if (state.phase !== "closed" && state.phase !== "failed") {
    commands.push(closeTransport(state));
  }
  return changed(toClosed(state), commands);
}

function installSnapshot<Content, Event>(
  state: SessionSyncState<Content, Event>,
  snapshot: SessionSnapshot<Content>,
  applyEvent: SessionSyncReducerOptions<Content, Event>["applyEvent"]
): SessionSyncTransition<Content, Event> {
  if (state.phase !== "resuming") return unchanged(state);
  if (state.mode === "incremental" && snapshot.sequence < state.appliedSequence) {
    return fail(
      state,
      {
        reason: "protocol",
        message: `snapshot sequence ${snapshot.sequence} is behind applied cursor ${state.appliedSequence}`
      },
      true
    );
  }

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

  for (const item of state.pending) {
    const transition: SessionSyncTransition<Content, Event> = applyStreamItem(
      nextState,
      item,
      applyEvent
    );
    nextState = transition.state;
    commands.push(...transition.commands);
    if (nextState.phase === "failed") break;
  }
  return changed(nextState, commands);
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
    if (state.pending.length >= maxPendingItems) {
      return handleOverflow(state, overflowStrategy, maxOverflowRestarts, undefined);
    }
    return changed({ ...state, pending: [...state.pending, item] });
  }
  return applyStreamItem(state, item, applyEvent);
}

function applyStreamItem<Content, Event>(
  state: SessionSyncState<Content, Event>,
  item: PendingStreamItem<Event>,
  applyEvent: SessionSyncReducerOptions<Content, Event>["applyEvent"]
): SessionSyncTransition<Content, Event> {
  if (item.kind === "live") return applyLiveMarker(state, item.caughtUpThrough);
  if (state.phase !== "catching_up" && state.phase !== "live") return unchanged(state);
  if (item.event.sequence <= state.appliedSequence) return unchanged(state);
  if (state.projection.kind !== "authoritative") {
    return fail(
      state,
      { reason: "protocol", message: "stream event arrived without an authoritative snapshot" },
      true
    );
  }

  const projected = applyEvent(state.projection.document.content, item.event.payload);
  if (projected.kind === "failed") {
    return fail(state, { reason: "projection", message: projected.message }, true);
  }

  const document = {
    content: projected.content,
    run: applyRunTransition(state.projection.document.run, item.event.run)
  } satisfies SessionDocument<Content>;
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
  if (state.phase === "live") return unchanged(state);
  if (state.phase !== "catching_up") return unchanged(state);
  if (caughtUpThrough < state.appliedSequence) {
    return fail(
      state,
      {
        reason: "protocol",
        message: `live boundary ${caughtUpThrough} is behind applied cursor ${state.appliedSequence}`
      },
      true
    );
  }
  if (state.mode === "cold" && state.refreshQueued) {
    return restart(state, "cold", true, 0, undefined);
  }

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
  switch (transition.kind) {
    case "unchanged":
      return run;
    case "started":
      return { kind: "running", runId: transition.runId, turnId: transition.turnId };
    case "terminal":
      if (run.kind === "running" && run.runId !== transition.runId) return run;
      if (
        run.kind === "running" &&
        run.turnId !== null &&
        transition.turnId !== null &&
        run.turnId !== transition.turnId
      )
        return run;
      return { kind: "idle" };
  }
}

type Strategy = "cold_resume" | "fail";

function handleOverflow<Content, Event>(
  state: SessionSyncState<Content, Event>,
  strategy: Strategy,
  maxOverflowRestarts: number,
  source: SessionSyncOverflowSource | undefined
): SessionSyncTransition<Content, Event> {
  if (
    strategy === "fail" ||
    (source !== "active_projection" && state.overflowRestarts >= maxOverflowRestarts)
  ) {
    return fail(state, { reason: "overflow", message: overflowFailureMessage(source) }, true);
  }
  const overflowRestarts = state.overflowRestarts + 1;
  return restart(
    state,
    "cold",
    true,
    overflowRestarts,
    undefined,
    source === "active_projection"
      ? Math.min(
          overflowRestarts * OVERFLOW_RESUME_DELAY_STEP_MS,
          MAX_ACTIVE_PROJECTION_RESUME_DELAY_MS
        )
      : overflowRestarts * OVERFLOW_RESUME_DELAY_STEP_MS
  );
}

function overflowFailureMessage(source: SessionSyncOverflowSource | undefined): string {
  return source === "active_projection"
    ? "Live activity outgrew the reload window. It clears when the current work finishes"
    : "Live updates fell behind. Reloading could not catch up";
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
  const commands: SessionSyncCommand[] = [];
  if (hasWatchdog(state)) {
    commands.push(cancelWatchdog(state));
  }
  if (closeCurrent && state.phase !== "closed" && state.phase !== "failed") {
    commands.push(closeTransport(state));
  }
  commands.push(...resumeCommands(next, resumeDelayMs));
  return changed(next, commands);
}

function fail<Content, Event>(
  state: SessionSyncState<Content, Event>,
  failure: SessionSyncFailure,
  closeCurrent: boolean
): SessionSyncTransition<Content, Event> {
  const commands: SessionSyncCommand[] = [];
  if (hasWatchdog(state)) {
    commands.push(cancelWatchdog(state));
  }
  if (closeCurrent && state.phase !== "closed" && state.phase !== "failed") {
    commands.push(closeTransport(state));
  }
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
    commands
  );
}

function retryMode<Content, Event>(state: SessionSyncState<Content, Event>): SessionSyncResumeMode {
  if (state.phase === "resuming" || state.phase === "catching_up") return state.mode;
  return "incremental";
}

function retryFailureOf<Content, Event>(
  state: SessionSyncState<Content, Event>
): SessionSyncTransportFailure | undefined {
  if (state.phase === "resuming" || state.phase === "catching_up") {
    return state.retryFailure;
  }
  return undefined;
}

function preferTransportFailure(
  previous: SessionSyncTransportFailure | undefined,
  current: SessionSyncTransportFailure
): SessionSyncTransportFailure {
  switch (current.kind) {
    case "error":
      return current;
    case "closed":
      return previous?.kind === "error" ? previous : current;
  }
}

function isCurrentGeneration<Content, Event>(
  state: SessionSyncState<Content, Event>,
  generation: number
): boolean {
  return state.phase !== "closed" && state.phase !== "failed" && generation === state.generation;
}

function hasWatchdog<Content, Event>(
  state: SessionSyncState<Content, Event>
): state is
  | ResumingSessionSyncState<Content, Event>
  | CatchingUpSessionSyncState<Content>
  | LiveSessionSyncState<Content> {
  return state.phase === "resuming" || state.phase === "catching_up" || state.phase === "live";
}
