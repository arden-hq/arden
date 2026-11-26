import {
  type ClosedSessionSyncState,
  type ResumingSessionSyncState,
  type SessionDocument,
  type SessionSyncCommand,
  type SessionSyncResumeMode,
  type SessionSyncState,
  type SessionSyncTransition,
  type SessionSyncTransportFailure,
  SESSION_PROJECTION_KIND
} from "@/session-sync/stateMachineTypes";

export const OVERFLOW_RESUME_DELAY_STEP_MS = 500;

export const MAX_ACTIVE_PROJECTION_RESUME_DELAY_MS = 30_000;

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

export function installPreview<Content, Event>(
  state: SessionSyncState<Content, Event>,
  document: SessionDocument<Content>
): SessionSyncTransition<Content, Event> {
  if (state.projection.kind === SESSION_PROJECTION_KIND.authoritative) return unchanged(state);
  return changed({ ...state, projection: { kind: "preview", document } });
}

export function startResuming<Content, Event>(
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

export function toClosed<Content, Event>(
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

export function resumeCommands<Content, Event>(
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

export function closeTransport<Content, Event>(
  state: SessionSyncState<Content, Event>
): SessionSyncCommand {
  return {
    type: "close_transport",
    sessionId: state.sessionId,
    generation: state.generation
  };
}

export function cancelWatchdog<Content, Event>(
  state: SessionSyncState<Content, Event>
): SessionSyncCommand {
  return {
    type: "cancel_watchdog",
    sessionId: state.sessionId,
    generation: state.generation
  };
}

export function unchanged<Content, Event>(
  state: SessionSyncState<Content, Event>
): SessionSyncTransition<Content, Event> {
  return { state, commands: [] };
}

export function changed<Content, Event>(
  state: SessionSyncState<Content, Event>,
  commands: ReadonlyArray<SessionSyncCommand> = []
): SessionSyncTransition<Content, Event> {
  return { state, commands };
}
