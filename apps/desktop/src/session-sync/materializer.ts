import { isRunTerminalEvent } from "@arden-hq/protocol/chat";
import { rebaseRetainedHistoryResults } from "@/stores/retained-history";
import { invalidateRunProgress, RUN_PROGRESS_TARGET } from "@/stores/run-progress";
import { measurePhase } from "@/lib/dom/mainThreadPerformance";
import { currentChatOpenNavigationId, markChatOpen } from "@/lib/dom/chatOpenPerformance";
import { moduleState } from "@/lib/data/moduleState";
import { oncePerFrame } from "@/lib/dom/schedule";
import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import { RUN_PROGRESS_EVENT_TYPES } from "@arden-hq/protocol/runs";
import {
  type SessionDocumentContent,
  type SessionDocumentSelection
} from "@/session-sync/documentTypes";
import { semanticEventKey } from "@/session-sync/documentMutation";
import { createSessionUiCursor, type SessionUiCursor } from "@/session-sync/uiProjection";
import {
  type SessionSyncRuntimeTransition,
  SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE
} from "@/session-sync/runtimeTypes";
import { getState, setState } from "@/stores";
import {
  applyAcceptedServerEvent,
  LIVE_WORK_TAIL_ITEMS,
  type ServerEventEffect
} from "@/stores/chat-stream";
import { asksFromRuntime, runtimeView, sessionStateFromSnapshot } from "@/stores/history-response";
import {
  approvalsStillAsked,
  connectionsStillAsked,
  listedDecisions,
  liveAskOf
} from "@/stores/decision-receipts";
import {
  reduceCompacting,
  reduceForegroundRunCleared,
  reduceRunStarted,
  reduceStreamLive
} from "@/stores/run-lifecycle";
import { reduceHistoryLoadFailed } from "@/stores/session-view";
import { reduceSessionRenamed } from "@/stores/session-rows";
import { newestHistoryActivityId } from "@/stores/transcript-projection-helpers";
import { reapplyRetainedHistoryContext } from "@/session-sync/historyReapply";
import { clearRetainedHistoryContext } from "@/stores/retained-history";
import { isStreamedDelta, queueStreamedDelta } from "@/session-sync/streamedDeltas";
import { holdsLiveEvent, redrawsForRetry, type AnswerRetry } from "@/session-sync/answerRetry";
import { commitProjectedRows, type RendererSyncState } from "@/session-sync/commitProjection";
import {
  SESSION_PROJECTION_KIND,
  SESSION_RUN_STATE_KIND,
  SESSION_SYNC_FAILURE_REASON,
  SESSION_SYNC_STATE_PHASE
} from "@/session-sync/stateMachineTypes";
import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";

type RendererSyncTransition = SessionSyncRuntimeTransition<
  SessionDocumentContent,
  FramedChatProjectionEvent
>;

type SessionUpdatedEvent = Extract<FramedChatProjectionEvent, { readonly type: "session_updated" }>;

interface MaterializedCursor {
  readonly sessionId: string;
  readonly visit: number;
  readonly generation: number;
  readonly appliedSequence: number;
}

interface SessionSyncProjectionSink {
  readonly selectedSessionId: () => string | null;
  readonly selectedVisit: () => number;
  readonly install: (state: RendererSyncState) => void;
  readonly applyEvent: (event: FramedChatProjectionEvent, state: RendererSyncState) => void;
  readonly applyEffects?: (event: FramedChatProjectionEvent) => void;
  readonly fail: (state: Extract<RendererSyncState, { readonly phase: "failed" }>) => void;
  readonly recover: () => void;
  readonly streamLive: () => void;
  readonly renameSession: (event: SessionUpdatedEvent) => void;
}

class SessionSyncMaterializer {
  readonly #sink: SessionSyncProjectionSink;
  #materialized: MaterializedCursor | null = null;

  constructor(sink: SessionSyncProjectionSink) {
    this.#sink = sink;
  }

  readonly transition = (transition: RendererSyncTransition): void => {
    if (transition.current === transition.previous) return;
    if (transition.frame.type === SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.snapshot) {
      const { runtime } = transition.frame.snapshot.document.content.history;
      getState().forgetAnsweredDecisions(transition.sessionId, {
        ...asksFromRuntime(runtime),
        listed: listedDecisions(runtime)
      });
    }
    if (transition.frame.type === SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.event)
      getState().hearAsk(liveAskOf(transition.frame.event.payload));
    if (
      transition.frame.type === SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.snapshot ||
      (transition.frame.type === SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.event &&
        RUN_PROGRESS_EVENT_TYPES.has(transition.frame.event.payload.type))
    ) {
      invalidateRunProgress({ kind: RUN_PROGRESS_TARGET.session, sessionId: transition.sessionId });
    }
    if (this.#sink.selectedSessionId() !== transition.sessionId) {
      const renamed = renameHeard(transition);
      if (renamed !== undefined) this.#sink.renameSession(renamed);
      return;
    }
    if (transition.current.phase === SESSION_SYNC_STATE_PHASE.failed) {
      this.#sink.fail(transition.current);
      return;
    }

    switch (transition.frame.type) {
      case SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.snapshot:
        this.#install(transition.current);
        return;
      case SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.event:
        this.#applyIncremental(transition);
        return;
      case SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.live:
        this.#reachLive(transition.current);
        return;
      case SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.invalidate:
      case SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.overflow:
      case SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.protocolError:
      case SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.fatal:
      case SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.closed:
      case SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.activity:
      case SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.watchdog:
        return;
    }
  };

  readonly reconcile = (state: RendererSyncState | undefined): void => {
    if (state === undefined || this.#sink.selectedSessionId() !== state.sessionId) return;
    if (state.phase === SESSION_SYNC_STATE_PHASE.failed) {
      this.#sink.fail(state);
      return;
    }
    if (
      state.phase !== SESSION_SYNC_STATE_PHASE.catchingUp &&
      state.phase !== SESSION_SYNC_STATE_PHASE.live
    )
      return;
    if (this.#matches(state)) {
      if (state.phase === SESSION_SYNC_STATE_PHASE.live) this.#sink.recover();
      return;
    }
    this.#install(state);
  };

  reset(): void {
    this.#materialized = null;
    selectedProjectionCursor = null;
    clearRetainedHistoryContext();
  }

  #install(state: RendererSyncState): void {
    if (state.projection.kind !== SESSION_PROJECTION_KIND.authoritative) return;
    this.#sink.install(state);
    this.#materialized = cursorOf(state, this.#sink.selectedVisit());
    if (state.phase === SESSION_SYNC_STATE_PHASE.live) this.#sink.recover();
  }

  #applyIncremental(transition: RendererSyncTransition): void {
    if (transition.frame.type !== SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.event) return;
    if (
      transition.current.phase !== SESSION_SYNC_STATE_PHASE.catchingUp &&
      transition.current.phase !== SESSION_SYNC_STATE_PHASE.live
    ) {
      return;
    }
    if (
      this.#materialized?.sessionId !== transition.sessionId ||
      this.#materialized.visit !== this.#sink.selectedVisit() ||
      this.#materialized.generation !== transition.previous.generation ||
      this.#materialized.appliedSequence !== transition.previous.appliedSequence ||
      transition.current.appliedSequence !== transition.frame.event.sequence
    ) {
      this.#sink.applyEffects?.(transition.frame.event.payload);
      this.#install(transition.current);
      return;
    }

    const retryBefore = answerRetryOf(transition.previous);
    const retryAfter = answerRetryOf(transition.current);
    if (redrawsForRetry(retryBefore, retryAfter)) {
      this.#sink.applyEffects?.(transition.frame.event.payload);
      this.#install(transition.current);
      return;
    }
    if (!holdsLiveEvent(retryAfter, transition.frame.event.payload)) {
      this.#sink.applyEvent(transition.frame.event.payload, transition.current);
    } else {
      this.#sink.applyEffects?.(transition.frame.event.payload);
    }
    this.#materialized = cursorOf(transition.current, this.#sink.selectedVisit());
  }

  #reachLive(state: RendererSyncState): void {
    if (
      state.phase !== SESSION_SYNC_STATE_PHASE.live ||
      state.projection.kind !== SESSION_PROJECTION_KIND.authoritative
    )
      return;
    this.#sink.streamLive();
    if (!this.#matches(state, { ignoreSequence: true })) {
      this.#install(state);
      return;
    }
    this.#materialized = cursorOf(state, this.#sink.selectedVisit());
    this.#sink.recover();
  }

  #matches(state: RendererSyncState, options: { readonly ignoreSequence?: boolean } = {}): boolean {
    return (
      this.#materialized?.sessionId === state.sessionId &&
      this.#materialized.visit === this.#sink.selectedVisit() &&
      this.#materialized.generation === state.generation &&
      (options.ignoreSequence === true ||
        this.#materialized.appliedSequence === state.appliedSequence)
    );
  }
}

function answerRetryOf(state: RendererSyncState): AnswerRetry | undefined {
  return state.projection.kind === SESSION_PROJECTION_KIND.authoritative
    ? state.projection.document.content.answerRetry
    : undefined;
}

function renameHeard(transition: RendererSyncTransition): SessionUpdatedEvent | undefined {
  if (transition.frame.type === SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.event) {
    const event = transition.frame.event.payload;
    return event.type === SERVER_EVENT_TYPE.sessionUpdated ? event : undefined;
  }
  if (
    transition.frame.type !== SESSION_SYNC_RUNTIME_TRANSITION_FRAME_TYPE.snapshot ||
    transition.current.projection.kind !== SESSION_PROJECTION_KIND.authoritative
  )
    return undefined;
  return transition.current.projection.document.content.events.find(
    (event): event is SessionUpdatedEvent => event.type === SERVER_EVENT_TYPE.sessionUpdated
  );
}

type ServerEffectRunner = (effects: readonly ServerEventEffect[]) => void;
let runEffects: ServerEffectRunner = () => {};

export function configureServerEffectRunner(run: ServerEffectRunner): void {
  runEffects = run;
}

interface PendingDeltas {
  readonly sessionId: string | null;
  readonly visit: number;
  state: RendererSyncState;
  readonly events: Parameters<typeof queueStreamedDelta>[0];
}
interface DeltaBatch {
  pending: PendingDeltas | null;
}
const deltas = moduleState<DeltaBatch>(() => ({ pending: null }), dropStreamedDeltas);
const deltaFrame = oncePerFrame(flushStreamedDeltas);

function dropStreamedDeltas(batch: DeltaBatch = deltas()): void {
  deltaFrame.cancel();
  batch.pending = null;
}

let selectedProjectionCursor: SessionUiCursor | null = null;

function flushStreamedDeltas(): void {
  const pending = deltas().pending;
  dropStreamedDeltas();
  if (
    pending === null ||
    pending.sessionId !== getState().currentSessionId ||
    pending.visit !== getState().sessionView.historyVisit
  )
    return;
  measurePhase("sync:apply-deltas", () => {
    for (const event of pending.events) applyAcceptedEffects(event);
    if (pending.state.projection.kind !== SESSION_PROJECTION_KIND.authoritative) return;
    if (selectedProjectionCursor === null) {
      installSelectedSession(pending.state);
      return;
    }
    for (const event of pending.events)
      selectedProjectionCursor.apply(event, pending.state.projection.document.content);
    commitProjectedRows(pending.state, selectedProjectionCursor?.takeChanges());
    if (pending.events.some((event) => event.type === SERVER_EVENT_TYPE.REASONING_MESSAGE_CONTENT))
      trimSelectedLiveWork(pending.state);
  });
}

function applyAcceptedEffects(event: FramedChatProjectionEvent): void {
  runEffects(applyAcceptedServerEvent(event));
}

function trimSelectedLiveWork(state: RendererSyncState): void {
  if (state.projection.kind !== SESSION_PROJECTION_KIND.authoritative) return;
  const run = state.projection.document.run;
  if (run.kind === SESSION_RUN_STATE_KIND.running && run.turnId !== null)
    getState().trimLiveWork(run.turnId, LIVE_WORK_TAIL_ITEMS);
}

const storeSink = {
  selectedSessionId: () => getState().currentSessionId,
  selectedVisit: () => getState().sessionView.historyVisit,
  applyEffects: applyAcceptedEffects,
  install: (state) => {
    dropStreamedDeltas();
    const navigationId = currentChatOpenNavigationId(state.sessionId);
    const startedMs = navigationId === undefined ? undefined : performance.now();
    measurePhase("sync:install", () => installSelectedSession(state));
    if (navigationId !== undefined && startedMs !== undefined)
      markChatOpen({
        sessionId: state.sessionId,
        phase: "authoritative_installed",
        navigationId,
        durationMs: performance.now() - startedMs
      });
  },
  applyEvent: (event, state) => {
    observeAcceptedRun(state);
    if (!isStreamedDelta(event)) {
      flushStreamedDeltas();
      if (event.type === SERVER_EVENT_TYPE.TOOL_CALL_RESULT && event.session_id !== undefined)
        rebaseRetainedHistoryResults({
          sessionId: event.session_id,
          visit: getState().sessionView.historyVisit,
          history: null,
          liveResults: [event]
        });
      measurePhase("sync:apply-event", () => {
        applyAcceptedEffects(event);
        if (
          state.projection.kind === SESSION_PROJECTION_KIND.authoritative &&
          selectedProjectionCursor !== null
        ) {
          selectedProjectionCursor.apply(event, state.projection.document.content);
          commitProjectedRows(state, selectedProjectionCursor?.takeChanges());
          if (
            event.type === SERVER_EVENT_TYPE.TOOL_CALL_START ||
            event.type === SERVER_EVENT_TYPE.TOOL_CALL_RESULT ||
            event.type === SERVER_EVENT_TYPE.REASONING_MESSAGE_START
          )
            trimSelectedLiveWork(state);
        } else installSelectedSession(state, event);
      });
      return;
    }
    const sessionId = getState().currentSessionId;
    const visit = getState().sessionView.historyVisit;
    const batch = deltas();
    if (
      batch.pending !== null &&
      (batch.pending.sessionId !== sessionId || batch.pending.visit !== visit)
    ) {
      flushStreamedDeltas();
    }
    batch.pending ??= { sessionId, visit, state, events: [] };
    batch.pending.state = state;
    queueStreamedDelta(batch.pending.events, event);
    deltaFrame.request();
  },
  fail: (state) => {
    flushStreamedDeltas();
    const message =
      state.failure.reason === SESSION_SYNC_FAILURE_REASON.overflow
        ? state.failure.message
        : `${state.failure.reason}: ${state.failure.message}`;
    setState((current) => ({
      ...current,
      sessionView: reduceHistoryLoadFailed(current.sessionView, state.sessionId, message)
    }));
  },
  recover: () => {},
  streamLive: () => setState((state) => reduceStreamLive(state)),
  renameSession: (event) => setState((state) => reduceSessionRenamed(state, event))
} satisfies SessionSyncProjectionSink;

const materializer = moduleState(
  () => new SessionSyncMaterializer(storeSink),
  (held) => held.reset()
);

export const materializeSessionSyncTransition = (transition: RendererSyncTransition): void =>
  materializer().transition(transition);
export const materializeSessionSyncState = (state: RendererSyncState | undefined): void =>
  materializer().reconcile(state);

function observeAcceptedRun(state: RendererSyncState): void {
  if (state.projection.kind !== SESSION_PROJECTION_KIND.authoritative) return;
  const run = state.projection.document.run;
  if (run.kind !== SESSION_RUN_STATE_KIND.running) return;
  const current = getState().acceptedRunObservation;
  if (current?.sessionId === state.sessionId && current.runId === run.runId) return;
  setState({
    acceptedRunObservation: {
      sessionId: state.sessionId,
      runId: run.runId,
      sequence: state.appliedSequence
    }
  });
}

function installSelectedSession(
  state: RendererSyncState,
  liveEvent?: FramedChatProjectionEvent
): void {
  if (state.projection.kind !== SESSION_PROJECTION_KIND.authoritative) return;
  observeAcceptedRun(state);
  const document = state.projection.document;
  const { projection, cursor } = createSessionUiCursor(document);
  selectedProjectionCursor = cursor;
  const { selection, activeRunId, activeTurnId } = projection;
  const history = document.content.history;
  const store = getState();
  const items =
    liveEvent === undefined
      ? projection.items
      : projection.items.map((item) =>
          store.messages.has(item.id) ? item : { ...item, suppressEntryMotion: false }
        );

  store.setHistory(items, history.page);
  if (activeRunId !== null && activeTurnId !== null)
    store.trimLiveWork(activeTurnId, LIVE_WORK_TAIL_ITEMS);
  rebaseRetainedHistoryResults({
    sessionId: selection.sessionId,
    visit: getState().sessionView.historyVisit,
    history,
    liveResults: selection.events.filter(
      (event) => event.type === SERVER_EVENT_TYPE.TOOL_CALL_RESULT
    )
  });
  reapplyRetainedHistoryContext({
    sessionId: selection.sessionId,
    visit: getState().sessionView.historyVisit
  });

  const view = runtimeView(activeRunId, history.runtime);
  setState((held) => {
    const snapshot = sessionStateFromSnapshot({
      history,
      usage: held.usage,
      compacting: snapshotCompacting(selection, activeRunId)
    });
    const current = {
      ...held,
      activeActivityId: activeRunId === null ? null : newestHistoryActivityId(items, activeTurnId)
    };
    return {
      activeActivityId: current.activeActivityId,
      ...(selection.run.kind === SESSION_RUN_STATE_KIND.running
        ? reduceRunStarted(current, {
            runId: selection.run.runId,
            turnId: selection.run.turnId,
            sessionId: selection.sessionId
          })
        : reduceForegroundRunCleared(current, {
            runId: view.activeRunId ?? current.currentRunId,
            turnId: view.activeTurnId ?? current.currentTurnId,
            sessionId: selection.sessionId
          })),
      ...snapshot,
      pendingApprovals: approvalsStillAsked(snapshot.pendingApprovals, held.decisionReceipts),
      pendingConnections: connectionsStillAsked(snapshot.pendingConnections, held.decisionReceipts),
      ...reduceCompacting(current, snapshot.compacting)
    };
  });

  for (const event of selection.events) {
    applySnapshotSemanticEvent(event);
  }
}

function applySnapshotSemanticEvent(event: FramedChatProjectionEvent): void {
  if (semanticEventKey(event) === undefined) return;
  if (event.type === SERVER_EVENT_TYPE.RUN_STARTED) return;
  if (
    event.type === SERVER_EVENT_TYPE.compactionStarted ||
    event.type === SERVER_EVENT_TYPE.compactionFinished
  )
    return;
  applyAcceptedEffects({ ...event, replay: true });
}

const COMPACTION_CLEARED_TYPES: ReadonlySet<FramedChatProjectionEvent["type"]> = new Set([
  SERVER_EVENT_TYPE.TEXT_MESSAGE_START,
  SERVER_EVENT_TYPE.TEXT_MESSAGE_CONTENT,
  SERVER_EVENT_TYPE.TEXT_MESSAGE_END,
  SERVER_EVENT_TYPE.TEXT_MESSAGE_PHASE,
  SERVER_EVENT_TYPE.REASONING_MESSAGE_START,
  SERVER_EVENT_TYPE.REASONING_MESSAGE_CONTENT,
  SERVER_EVENT_TYPE.REASONING_MESSAGE_END,
  SERVER_EVENT_TYPE.TOOL_CALL_START
]);

function snapshotCompacting(
  selection: SessionDocumentSelection,
  activeRunId: string | null
): boolean {
  if (activeRunId === null) return false;
  const lifecycle = selection.events.findLast(
    (event) =>
      (event.type === SERVER_EVENT_TYPE.compactionStarted ||
        event.type === SERVER_EVENT_TYPE.compactionFinished) &&
      event.run_id === activeRunId
  );
  if (lifecycle?.type !== SERVER_EVENT_TYPE.compactionStarted) return false;
  const startedAt = lifecycle.seq ?? 0;
  return !selection.events.some(
    (event) =>
      event.seq > startedAt &&
      (COMPACTION_CLEARED_TYPES.has(event.type) ||
        ((isRunTerminalEvent(event) || event.type === SERVER_EVENT_TYPE.thinking) &&
          event.run_id === activeRunId))
  );
}

function cursorOf(state: RendererSyncState, visit: number): MaterializedCursor {
  return {
    sessionId: state.sessionId,
    visit,
    generation: state.generation,
    appliedSequence: state.appliedSequence
  };
}
