import { RecoveryDeadline } from "@/lib/data/recoveryPolicy";
import { type ServiceLifecycle } from "@/lib/desktop/serviceLifecycle";
import type { SessionSync } from "@/session-sync/registry";
import type {
  SessionSnapshot,
  SessionStreamEvent,
  SessionSyncInput,
  SessionSyncOverflowSource,
  SessionSyncState,
  SessionSyncTransportFailure,
  SessionSyncFailure
} from "@/session-sync/stateMachineTypes";

export type SessionSyncTransportFrame<Content, EventPayload> =
  | { readonly type: "snapshot"; readonly snapshot: SessionSnapshot<Content> }
  | { readonly type: "event"; readonly event: SessionStreamEvent<EventPayload> }
  | {
      readonly type: "events";
      readonly events: ReadonlyArray<SessionStreamEvent<EventPayload>>;
    }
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
  readonly afterSequence?: number | undefined;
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

export interface SessionSyncSlot<Content, EventPayload> {
  readonly sessionId: string;
  readonly generation: number;
  readonly sync: SessionSync<Content, EventPayload>;
}

export interface TransportSlot<Content, EventPayload, Connection> extends SessionSyncSlot<
  Content,
  EventPayload
> {
  state: TransportSlotState<Connection>;
}

interface WatchdogSlotBase<Content, EventPayload> extends SessionSyncSlot<Content, EventPayload> {
  readonly token: object;
}

export type WatchdogSlot<Content, EventPayload, TimerHandle> =
  | (WatchdogSlotBase<Content, EventPayload> & { readonly kind: "arming" })
  | (WatchdogSlotBase<Content, EventPayload> & {
      readonly kind: "armed";
      readonly timer: TimerHandle;
    });

export interface RecoveryEpisode<TimerHandle> {
  deadline: RecoveryDeadline<TimerHandle>;
  attempts: number;
  coldResumeAttempts: number;
  failure: SessionSyncTransportFailure;
  retry: TimerHandle | undefined;
  failed: boolean;
}

type DispatchedFrame<Content, EventPayload> = Exclude<
  SessionSyncTransportFrame<Content, EventPayload>,
  { readonly type: "activity" }
>;

export function sessionFrameInput<Content, EventPayload>(
  base: { readonly sessionId: string; readonly generation: number },
  frame: DispatchedFrame<Content, EventPayload>
): SessionSyncInput<Content, EventPayload> {
  switch (frame.type) {
    case "snapshot":
      return { type: "snapshot_received", ...base, snapshot: frame.snapshot };
    case "event":
      return { type: "event_received", ...base, event: frame.event };
    case "events":
      return { type: "events_received", ...base, events: frame.events };
    case "live":
      return { type: "live_received", ...base, caughtUpThrough: frame.caughtUpThrough };
    case "invalidate":
      return { type: "invalidation_received", ...base, sequence: frame.sequence };
    case "overflow":
      return {
        type: "overflow_received",
        ...base,
        ...(frame.reason === undefined ? {} : { reason: frame.reason }),
        ...(frame.cursor === undefined ? {} : { cursor: frame.cursor })
      };
    case "protocol_error":
      return { type: "protocol_error_received", ...base, message: frame.message };
    case "fatal":
      return { type: "recovery_failed", ...base, failure: frame.failure };
    case "closed":
      return { type: "transport_closed", ...base, failure: frame.failure };
  }
}
