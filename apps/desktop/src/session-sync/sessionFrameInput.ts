import type { SessionSyncTransportFrame } from "@/session-sync/runtimeTypes";
import type { SessionSyncInput } from "@/session-sync/stateMachineTypes";

type DispatchedFrame<Content, EventPayload> = Exclude<
  SessionSyncTransportFrame<Content, EventPayload>,
  { readonly type: "activity" }
>;

type InputBuilders<Content, EventPayload> = {
  readonly [Type in DispatchedFrame<Content, EventPayload>["type"]]: (
    base: { readonly sessionId: string; readonly generation: number },
    frame: Extract<DispatchedFrame<Content, EventPayload>, { readonly type: Type }>
  ) => SessionSyncInput<Content, EventPayload>;
};

const BUILDERS: InputBuilders<never, never> = {
  snapshot: (base, frame) => ({ type: "snapshot_received", ...base, snapshot: frame.snapshot }),
  event: (base, frame) => ({ type: "event_received", ...base, event: frame.event }),
  live: (base, frame) => ({
    type: "live_received",
    ...base,
    caughtUpThrough: frame.caughtUpThrough
  }),
  invalidate: (base, frame) => ({
    type: "invalidation_received",
    ...base,
    sequence: frame.sequence
  }),
  overflow: (base, frame) => ({
    type: "overflow_received",
    ...base,
    ...(frame.reason === undefined ? {} : { reason: frame.reason }),
    ...(frame.cursor === undefined ? {} : { cursor: frame.cursor })
  }),
  protocol_error: (base, frame) => ({
    type: "protocol_error_received",
    ...base,
    message: frame.message
  }),
  fatal: (base, frame) => ({ type: "recovery_failed", ...base, failure: frame.failure }),
  closed: (base, frame) => ({ type: "transport_closed", ...base, failure: frame.failure })
};

export function sessionFrameInput<Content, EventPayload>(
  base: { readonly sessionId: string; readonly generation: number },
  frame: DispatchedFrame<Content, EventPayload>
): SessionSyncInput<Content, EventPayload> {
  const build = BUILDERS[frame.type] as (
    base: { readonly sessionId: string; readonly generation: number },
    frame: DispatchedFrame<Content, EventPayload>
  ) => SessionSyncInput<Content, EventPayload>;
  return build(base, frame);
}
