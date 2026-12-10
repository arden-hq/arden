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

export interface ClosedSessionSyncState<Content> extends SessionSyncStateBase<Content> {
  readonly phase: "closed";
}

export interface ResumingSessionSyncState<Content, Event> extends SessionSyncStateBase<Content> {
  readonly phase: "resuming";
  readonly mode: SessionSyncResumeMode;
  readonly refreshQueued: boolean;
  readonly retryFailure: SessionSyncTransportFailure | undefined;
  readonly pending: ReadonlyArray<PendingStreamItem<Event>>;
}

export interface CatchingUpSessionSyncState<Content> extends SessionSyncStateBase<Content> {
  readonly phase: "catching_up";
  readonly mode: SessionSyncResumeMode;
  readonly refreshQueued: boolean;
  readonly retryFailure: SessionSyncTransportFailure | undefined;
}

export interface LiveSessionSyncState<Content> extends SessionSyncStateBase<Content> {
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

export type PendingStreamItem<Event> =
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
      readonly type: "events_received";
      readonly events: ReadonlyArray<SessionStreamEvent<Event>>;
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

export interface SessionSyncTransition<Content, Event> {
  readonly state: SessionSyncState<Content, Event>;
  readonly commands: ReadonlyArray<SessionSyncCommand>;
}

export interface SessionSyncReducerOptions<Content, Event> {
  readonly applyEvent: (content: Content, event: Event) => SessionProjectionResult<Content>;
  readonly applyEvents?: (
    content: Content,
    events: ReadonlyArray<Event>
  ) => SessionProjectionResult<Content>;
  readonly maxPendingItems?: number;
  readonly maxOverflowRestarts?: number;
  readonly overflowStrategy?: "cold_resume" | "fail";
}

export type SessionSyncReducer<Content, Event> = (
  state: SessionSyncState<Content, Event>,
  input: SessionSyncInput<Content, Event>
) => SessionSyncTransition<Content, Event>;
