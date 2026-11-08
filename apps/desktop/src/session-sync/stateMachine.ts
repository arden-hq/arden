export type SessionRunState =
  | { readonly kind: "idle" }
  | { readonly kind: "running"; readonly runId: string; readonly turnId: string | null };

export interface SessionDocument<Content> {
  readonly content: Content;
  readonly run: SessionRunState;
}

type SessionProjection<Content> =
  | { readonly kind: "empty" }
  | { readonly kind: "preview"; readonly document: SessionDocument<Content> }
  | { readonly kind: "authoritative"; readonly document: SessionDocument<Content> };

export type SessionRunTransition =
  | { readonly kind: "unchanged" }
  | { readonly kind: "started"; readonly runId: string; readonly turnId: string | null }
  | { readonly kind: "terminal"; readonly runId: string; readonly turnId: string | null };

export interface SessionStreamEvent<Event> {
  readonly sequence: number;
  readonly payload: Event;
  readonly run: SessionRunTransition;
}

export interface SessionSnapshot<Content> {
  readonly sequence: number;
  readonly document: SessionDocument<Content>;
}

export type SessionProjectionResult<Content> =
  | { readonly kind: "applied"; readonly content: Content }
  | { readonly kind: "failed"; readonly message: string };

export type SessionSyncTransportFailure =
  | { readonly reason: "transport"; readonly kind: "error"; readonly message: string }
  | { readonly reason: "transport"; readonly kind: "closed"; readonly message: string };

export type SessionSyncOverflowSource = "follower_buffer" | "active_projection";

export type SessionSyncFailure =
  | SessionSyncTransportFailure
  | { readonly reason: "overflow"; readonly message: string }
  | { readonly reason: "projection"; readonly message: string }
  | { readonly reason: "protocol"; readonly message: string }
  | { readonly reason: "http"; readonly status: number; readonly message: string };

export type SessionSyncResumeMode = "incremental" | "cold";

interface SessionSyncStateBase<Content> {
  readonly sessionId: string;
  readonly generation: number;
  readonly observerCount: number;
  readonly appliedSequence: number;
  readonly overflowRestarts: number;
  readonly projection: SessionProjection<Content>;
}

interface ClosedSessionSyncState<Content> extends SessionSyncStateBase<Content> {
  readonly phase: "closed";
}

interface ResumingSessionSyncState<Content, Event> extends SessionSyncStateBase<Content> {
  readonly phase: "resuming";
  readonly mode: SessionSyncResumeMode;
  readonly refreshQueued: boolean;
  readonly retryFailure: SessionSyncTransportFailure | undefined;
  readonly pending: ReadonlyArray<PendingStreamItem<Event>>;
}

interface CatchingUpSessionSyncState<Content> extends SessionSyncStateBase<Content> {
  readonly phase: "catching_up";
  readonly mode: SessionSyncResumeMode;
  readonly refreshQueued: boolean;
  readonly retryFailure: SessionSyncTransportFailure | undefined;
}

interface LiveSessionSyncState<Content> extends SessionSyncStateBase<Content> {
  readonly phase: "live";
  readonly catchUpThrough: number;
}

interface FailedSessionSyncState<Content> extends SessionSyncStateBase<Content> {
  readonly phase: "failed";
  readonly failure: SessionSyncFailure;
}

export type SessionSyncState<Content, Event> =
  | ClosedSessionSyncState<Content>
  | ResumingSessionSyncState<Content, Event>
  | CatchingUpSessionSyncState<Content>
  | LiveSessionSyncState<Content>
  | FailedSessionSyncState<Content>;

type PendingStreamItem<Event> =
  | { readonly kind: "event"; readonly event: SessionStreamEvent<Event> }
  | { readonly kind: "live"; readonly caughtUpThrough: number };

interface SessionInputBase {
  readonly sessionId: string;
}

interface GenerationInputBase extends SessionInputBase {
  readonly generation: number;
}

export type SessionSyncInput<Content, Event> =
  | (SessionInputBase & {
      readonly type: "observer_acquired";
      readonly initialMode: SessionSyncResumeMode;
    })
  | (SessionInputBase & { readonly type: "observer_released" })
  | (SessionInputBase & { readonly type: "refresh_requested" })
  | (SessionInputBase & {
      readonly type: "cache_preview_received";
      readonly document: SessionDocument<Content>;
    })
  | (GenerationInputBase & {
      readonly type: "snapshot_received";
      readonly snapshot: SessionSnapshot<Content>;
    })
  | (GenerationInputBase & {
      readonly type: "event_received";
      readonly event: SessionStreamEvent<Event>;
    })
  | (GenerationInputBase & {
      readonly type: "live_received";
      readonly caughtUpThrough: number;
    })
  | (GenerationInputBase & {
      readonly type: "invalidation_received";
      readonly sequence: number;
    })
  | (GenerationInputBase & {
      readonly type: "overflow_received";
      readonly reason?: SessionSyncOverflowSource;
      readonly cursor?: number;
    })
  | (GenerationInputBase & {
      readonly type: "protocol_error_received";
      readonly message: string;
    })
  | (GenerationInputBase & {
      readonly type: "projection_error_received";
      readonly message: string;
    })
  | (GenerationInputBase & {
      readonly type: "transport_closed";
      readonly failure: SessionSyncTransportFailure;
    })
  | (GenerationInputBase & {
      readonly type: "recovery_failed";
      readonly failure: SessionSyncFailure;
    })
  | (GenerationInputBase & { readonly type: "watchdog_fired" });

export type SessionSyncCommand =
  | {
      readonly type: "resume";
      readonly sessionId: string;
      readonly generation: number;
      readonly delayMs?: number;
    }
  | {
      readonly type: "close_transport";
      readonly sessionId: string;
      readonly generation: number;
    }
  | {
      readonly type: "arm_watchdog";
      readonly sessionId: string;
      readonly generation: number;
    }
  | {
      readonly type: "cancel_watchdog";
      readonly sessionId: string;
      readonly generation: number;
    };

interface SessionSyncTransition<Content, Event> {
  readonly state: SessionSyncState<Content, Event>;
  readonly commands: ReadonlyArray<SessionSyncCommand>;
}

export interface SessionSyncReducerOptions<Content, Event> {
  readonly applyEvent: (content: Content, event: Event) => SessionProjectionResult<Content>;
  readonly maxPendingItems?: number;
  readonly maxOverflowRestarts?: number;
  readonly overflowStrategy?: "cold_resume" | "fail";
}

export type SessionSyncReducer<Content, Event> = (
  state: SessionSyncState<Content, Event>,
  input: SessionSyncInput<Content, Event>
) => SessionSyncTransition<Content, Event>;

const OVERFLOW_RESUME_DELAY_STEP_MS = 500;
const MAX_ACTIVE_PROJECTION_RESUME_DELAY_MS = 30_000;

export function createSessionSyncState<Content, Event>({
  sessionId,
  generation = 0
}: {
  sessionId: string;
  generation?: number;
}): SessionSyncState<Content, Event> {
  return {
    phase: "closed",
    sessionId,
    generation,
    observerCount: 0,
    appliedSequence: 0,
    overflowRestarts: 0,
    projection: { kind: "empty" }
  };
}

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
  if ((state.phase === "resuming" || state.phase === "catching_up") && state.mode === "cold") {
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

function installPreview<Content, Event>(
  state: SessionSyncState<Content, Event>,
  document: SessionDocument<Content>
): SessionSyncTransition<Content, Event> {
  if (state.projection.kind === "authoritative") return unchanged(state);
  return changed({ ...state, projection: { kind: "preview", document } });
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

function startResuming<Content, Event>(
  state: SessionSyncState<Content, Event>,
  mode: SessionSyncResumeMode,
  generation: number,
  observerCount: number,
  overflowRestarts: number,
  retryFailure: SessionSyncTransportFailure | undefined
): ResumingSessionSyncState<Content, Event> {
  return {
    phase: "resuming",
    sessionId: state.sessionId,
    generation,
    observerCount,
    appliedSequence: state.appliedSequence,
    overflowRestarts,
    projection: state.projection,
    mode,
    refreshQueued: false,
    retryFailure,
    pending: []
  };
}

function toClosed<Content, Event>(
  state: SessionSyncState<Content, Event>
): ClosedSessionSyncState<Content> {
  return {
    phase: "closed",
    sessionId: state.sessionId,
    generation: state.generation,
    observerCount: 0,
    appliedSequence: state.appliedSequence,
    overflowRestarts: state.overflowRestarts,
    projection: state.projection
  };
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

function resumeCommands<Content, Event>(
  state: ResumingSessionSyncState<Content, Event>,
  delayMs?: number
): ReadonlyArray<SessionSyncCommand> {
  return [
    {
      type: "resume",
      sessionId: state.sessionId,
      generation: state.generation,
      ...(delayMs === undefined ? {} : { delayMs })
    },
    { type: "arm_watchdog", sessionId: state.sessionId, generation: state.generation }
  ];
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

function closeTransport<Content, Event>(
  state: SessionSyncState<Content, Event>
): SessionSyncCommand {
  return {
    type: "close_transport",
    sessionId: state.sessionId,
    generation: state.generation
  };
}

function cancelWatchdog<Content, Event>(
  state: SessionSyncState<Content, Event>
): SessionSyncCommand {
  return {
    type: "cancel_watchdog",
    sessionId: state.sessionId,
    generation: state.generation
  };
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

function unchanged<Content, Event>(
  state: SessionSyncState<Content, Event>
): SessionSyncTransition<Content, Event> {
  return { state, commands: [] };
}

function changed<Content, Event>(
  state: SessionSyncState<Content, Event>,
  commands: ReadonlyArray<SessionSyncCommand> = []
): SessionSyncTransition<Content, Event> {
  return { state, commands };
}
