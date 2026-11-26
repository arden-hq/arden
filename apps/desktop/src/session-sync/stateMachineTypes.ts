import type { ValueTable } from "@/lib/valueTable";
export type SessionRunState =
  | { readonly kind: "idle" }
  | { readonly kind: "running"; readonly runId: string; readonly turnId: string | null };

export const SESSION_RUN_STATE_KIND: ValueTable<SessionRunState["kind"]> = {
  running: "running",
  idle: "idle"
};

export interface SessionDocument<Content> {
  readonly content: Content;
  readonly run: SessionRunState;
}

type SessionProjection<Content> =
  | { readonly kind: "empty" }
  | { readonly kind: "preview"; readonly document: SessionDocument<Content> }
  | { readonly kind: "authoritative"; readonly document: SessionDocument<Content> };

export const SESSION_PROJECTION_KIND: ValueTable<SessionProjection<unknown>["kind"]> = {
  preview: "preview",
  empty: "empty",
  authoritative: "authoritative"
};

export type SessionRunTransition =
  | { readonly kind: "unchanged" }
  | { readonly kind: "started"; readonly runId: string; readonly turnId: string | null }
  | { readonly kind: "terminal"; readonly runId: string; readonly turnId: string | null };

export const SESSION_RUN_TRANSITION_KIND: ValueTable<SessionRunTransition["kind"]> = {
  terminal: "terminal",
  started: "started",
  unchanged: "unchanged"
};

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

export const SESSION_PROJECTION_RESULT_KIND: ValueTable<SessionProjectionResult<unknown>["kind"]> =
  { failed: "failed", applied: "applied" };

export type SessionSyncTransportFailure =
  | { readonly reason: "transport"; readonly kind: "error"; readonly message: string }
  | { readonly reason: "transport"; readonly kind: "closed"; readonly message: string };

export const SESSION_SYNC_TRANSPORT_FAILURE_KIND: ValueTable<SessionSyncTransportFailure["kind"]> =
  {
    closed: "closed",
    error: "error"
  };

export const SESSION_SYNC_OVERFLOW_SOURCE = {
  followerBuffer: "follower_buffer",
  activeProjection: "active_projection"
} as const;
export type SessionSyncOverflowSource =
  (typeof SESSION_SYNC_OVERFLOW_SOURCE)[keyof typeof SESSION_SYNC_OVERFLOW_SOURCE];

export type SessionSyncFailure =
  | SessionSyncTransportFailure
  | { readonly reason: "overflow"; readonly message: string }
  | { readonly reason: "projection"; readonly message: string }
  | { readonly reason: "protocol"; readonly message: string }
  | { readonly reason: "http"; readonly status: number; readonly message: string };

export const SESSION_SYNC_FAILURE_REASON: ValueTable<SessionSyncFailure["reason"]> = {
  http: "http",
  transport: "transport",
  overflow: "overflow",
  projection: "projection",
  protocol: "protocol"
};

export const SESSION_SYNC_RESUME_MODE = { incremental: "incremental", cold: "cold" } as const;
export type SessionSyncResumeMode =
  (typeof SESSION_SYNC_RESUME_MODE)[keyof typeof SESSION_SYNC_RESUME_MODE];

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

export const SESSION_SYNC_STATE_PHASE: ValueTable<SessionSyncState<unknown, unknown>["phase"]> = {
  failed: "failed",
  closed: "closed",
  resuming: "resuming",
  catchingUp: "catching_up",
  live: "live"
};

export type PendingStreamItem<Event> =
  | { readonly kind: "event"; readonly event: SessionStreamEvent<Event> }
  | { readonly kind: "live"; readonly caughtUpThrough: number };

export const PENDING_STREAM_ITEM_KIND: ValueTable<PendingStreamItem<unknown>["kind"]> = {
  event: "event",
  live: "live"
};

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

export const SESSION_SYNC_INPUT_TYPE: ValueTable<SessionSyncInput<unknown, unknown>["type"]> = {
  snapshotReceived: "snapshot_received",
  observerAcquired: "observer_acquired",
  observerReleased: "observer_released",
  refreshRequested: "refresh_requested",
  liveReceived: "live_received",
  invalidationReceived: "invalidation_received",
  overflowReceived: "overflow_received",
  protocolErrorReceived: "protocol_error_received",
  projectionErrorReceived: "projection_error_received",
  transportClosed: "transport_closed",
  recoveryFailed: "recovery_failed",
  watchdogFired: "watchdog_fired",
  cachePreviewReceived: "cache_preview_received",
  eventReceived: "event_received"
};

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

export const SESSION_SYNC_COMMAND_TYPE: ValueTable<SessionSyncCommand["type"]> = {
  resume: "resume",
  closeTransport: "close_transport",
  armWatchdog: "arm_watchdog",
  cancelWatchdog: "cancel_watchdog"
};

export interface SessionSyncTransition<Content, Event> {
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
