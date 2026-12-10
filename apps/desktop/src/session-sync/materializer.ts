import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import { RUN_PROGRESS_EVENT_TYPES } from "@arden-hq/protocol/runs";
import { moduleState } from "@/lib/data/moduleState";
import { currentChatOpenNavigationId, markChatOpen } from "@/lib/dom/chatOpenPerformance";
import { measurePhase } from "@/lib/dom/mainThreadPerformance";
import { oncePerFrame } from "@/lib/dom/schedule";
import { selectSessionDocument } from "@/session-sync/document";
import type { SessionDocumentContent } from "@/session-sync/documentTypes";
import { holdsLiveEvent, redrawsForRetry } from "@/session-sync/answerRetry";
import type { SessionSyncRuntimeTransition } from "@/session-sync/runtimeTypes";
import type { SessionStreamEvent, SessionSyncState } from "@/session-sync/stateMachineTypes";
import { isStreamedDelta, queueStreamedDelta } from "@/session-sync/streamedDeltas";
import { getState, setState } from "@/stores";
import {
  applyAcceptedServerEvent,
  LIVE_WORK_TAIL_ITEMS,
  type ServerEventEffect
} from "@/stores/chat-stream";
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
import { invalidateRunProgress } from "@/stores/run-progress";
import { asksFromRuntime, runtimeView, sessionStateFromSnapshot } from "@/stores/runtime-snapshot";
import { reduceSessionRenamed } from "@/stores/session-rows";
import { reduceHistoryLoadFailed } from "@/stores/session-view";
import type { UiMessage } from "@/stores/message-types";

export type RendererSyncState = SessionSyncState<SessionDocumentContent, FramedChatProjectionEvent>;
type RendererSyncTransition = SessionSyncRuntimeTransition<
  SessionDocumentContent,
  FramedChatProjectionEvent
>;
interface MaterializedCursor {
  readonly sessionId: string;
  readonly visit: number;
  readonly generation: number;
  readonly appliedSequence: number;
}
type ServerEffectRunner = (effects: readonly ServerEventEffect[]) => void;

let runEffects: ServerEffectRunner = () => {};
export function configureServerEffectRunner(run: ServerEffectRunner): void {
  runEffects = run;
}
const applyAcceptedEffects = (event: FramedChatProjectionEvent) =>
  runEffects(applyAcceptedServerEvent(event));

function applyAcceptedEvents(
  events: readonly FramedChatProjectionEvent[],
  transcript: { readonly replacesAnswer: boolean } | null
): void {
  if (transcript !== null) getState().applyTranscriptEvents(events, transcript.replacesAnswer);
  for (const event of events) applyAcceptedEffects(event);
}

interface DeltaBatch {
  pending: {
    readonly sessionId: string | null;
    readonly visit: number;
    state: RendererSyncState;
    readonly events: Parameters<typeof queueStreamedDelta>[0];
  } | null;
}
const deltas = moduleState<DeltaBatch>(() => ({ pending: null }), dropStreamedDeltas);
const deltaFrame = oncePerFrame(flushStreamedDeltas);

function dropStreamedDeltas(batch: DeltaBatch = deltas()): void {
  deltaFrame.cancel();
  batch.pending = null;
}

function flushStreamedDeltas(): void {
  const pending = deltas().pending;
  dropStreamedDeltas();
  if (
    !pending ||
    pending.sessionId !== getState().currentSessionId ||
    pending.visit !== getState().sessionView.historyVisit
  )
    return;
  measurePhase("sync:apply-deltas", () => {
    const authoritative = pending.state.projection.kind === "authoritative";
    applyAcceptedEvents(pending.events, authoritative ? { replacesAnswer: false } : null);
    if (!authoritative) return;
    if (pending.events.some((event) => event.type === "REASONING_MESSAGE_CONTENT"))
      trimSelectedLiveWork(pending.state);
  });
}

function trimSelectedLiveWork(state: RendererSyncState): void {
  if (state.projection.kind !== "authoritative") return;
  const run = state.projection.document.run;
  if (run.kind === "running" && run.turnId !== null)
    getState().trimLiveWork(run.turnId, LIVE_WORK_TAIL_ITEMS);
}

function admittedFrameEvents(
  t: RendererSyncTransition
): readonly SessionStreamEvent<FramedChatProjectionEvent>[] {
  if (t.frame.type !== "event" && t.frame.type !== "events") return [];
  const raw = t.frame.type === "event" ? [t.frame.event] : t.frame.events;
  const admitted: SessionStreamEvent<FramedChatProjectionEvent>[] = [];
  let cursor = t.previous.appliedSequence;
  for (const event of raw) {
    if (event.sequence <= cursor) continue;
    admitted.push(event);
    cursor = event.sequence;
  }
  return admitted;
}

function observeAcceptedRun(
  state: RendererSyncState,
  observation?: { readonly runId: string; readonly sequence: number }
): void {
  const runId =
    observation?.runId ??
    (state.projection.kind === "authoritative" && state.projection.document.run.kind === "running"
      ? state.projection.document.run.runId
      : undefined);
  if (runId === undefined) return;
  const current = getState().acceptedRunObservation;
  if (current?.sessionId === state.sessionId && current.runId === runId) return;
  setState({
    acceptedRunObservation: {
      sessionId: state.sessionId,
      runId,
      sequence: observation?.sequence ?? state.appliedSequence
    }
  });
}

function installSelectedSession(state: RendererSyncState, opening: boolean): void {
  dropStreamedDeltas();
  if (state.projection.kind !== "authoritative") return;
  const document = state.projection.document;
  const navigationId = currentChatOpenNavigationId(state.sessionId);
  const startedMs = navigationId === undefined ? undefined : performance.now();
  measurePhase("sync:install", () => {
    observeAcceptedRun(state);
    const selection = selectSessionDocument(document);
    const activeRunId = selection.run.kind === "running" ? selection.run.runId : null;
    const activeTurnId = selection.run.kind === "running" ? selection.run.turnId : null;
    const { history, live, compacting, semanticEvents, sessionUpdated } = document.content;
    const store = getState();
    store.setHistory(opening ? settledItems(selection.items) : [...selection.items], history.page);
    if (activeRunId !== null && activeTurnId !== null)
      store.trimLiveWork(activeTurnId, LIVE_WORK_TAIL_ITEMS);
    const view = runtimeView(activeRunId, history.runtime);
    setState((held) => {
      const snapshot = sessionStateFromSnapshot({ history, usage: held.usage, compacting });
      const current = { ...held, activeActivityId: live.activeActivityId };
      return {
        activeActivityId: live.activeActivityId,
        transcriptProjection: {
          pendingResultPatches: live.pendingResultPatches,
          pendingToolCalls: live.pendingToolCalls,
          reasoningMessageIds: live.reasoningMessageIds,
          activeAssistantMessageId: live.activeAssistantMessageId
        },
        ...(selection.run.kind === "running"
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
        ...(selection.readingMessage && selection.run.kind === "running"
          ? { inputTakenRunId: selection.run.runId }
          : {}),
        pendingApprovals: approvalsStillAsked(snapshot.pendingApprovals, held.decisionReceipts),
        pendingConnections: connectionsStillAsked(
          snapshot.pendingConnections,
          held.decisionReceipts
        ),
        ...reduceCompacting(current, snapshot.compacting)
      };
    });
    if (sessionUpdated !== undefined) applyAcceptedEffects({ ...sessionUpdated, replay: true });
    for (const event of semanticEvents) applyAcceptedEffects({ ...event, replay: true });
  });
  if (navigationId !== undefined && startedMs !== undefined) {
    markChatOpen({
      sessionId: state.sessionId,
      phase: "authoritative_installed",
      navigationId,
      durationMs: performance.now() - startedMs
    });
  }
}

function settledItems(items: readonly UiMessage[]): UiMessage[] {
  return items.map((item) =>
    item.suppressEntryMotion ? item : { ...item, suppressEntryMotion: true }
  );
}

function applyLiveEvent(
  event: FramedChatProjectionEvent,
  state: RendererSyncState,
  sequence: number
): void {
  observeAcceptedRun(
    state,
    state.projection.kind === "authoritative" && state.projection.document.run.kind === "running"
      ? { runId: state.projection.document.run.runId, sequence }
      : undefined
  );
  if (!isStreamedDelta(event)) {
    flushStreamedDeltas();
    measurePhase("sync:apply-event", () => {
      const doc =
        state.projection.kind === "authoritative" ? state.projection.document.content : undefined;
      const replacesAnswer =
        (event.type === "TEXT_MESSAGE_START" || event.type === "TEXT_MESSAGE_END") &&
        doc?.answerRetry?.state === "replaced" &&
        event.seq > doc.answerRetry.sinceSequence &&
        !doc.preRetryTextIds.has(event.message_id);
      applyAcceptedEvents([event], { replacesAnswer });
      if (
        event.type === "TOOL_CALL_START" ||
        event.type === "TOOL_CALL_RESULT" ||
        event.type === "REASONING_MESSAGE_START"
      )
        trimSelectedLiveWork(state);
    });
    return;
  }
  const [sessionId, visit, batch] = [
    getState().currentSessionId,
    getState().sessionView.historyVisit,
    deltas()
  ];
  if (
    batch.pending !== null &&
    (batch.pending.sessionId !== sessionId || batch.pending.visit !== visit)
  )
    flushStreamedDeltas();
  batch.pending ??= { sessionId, visit, state, events: [] };
  batch.pending.state = state;
  queueStreamedDelta(batch.pending.events, event);
  deltaFrame.request();
}

function failSession(state: Extract<RendererSyncState, { readonly phase: "failed" }>): void {
  flushStreamedDeltas();
  const message =
    state.failure.reason === "overflow"
      ? state.failure.message
      : `${state.failure.reason}: ${state.failure.message}`;
  setState((current) => ({
    ...current,
    sessionView: reduceHistoryLoadFailed(current.sessionView, state.sessionId, message)
  }));
}

class SessionSyncMaterializer {
  #cursor: MaterializedCursor | null = null;

  transition(t: RendererSyncTransition): void {
    if (t.current === t.previous) return;
    if (t.frame.type === "snapshot") {
      const { runtime } = t.frame.snapshot.document.content.history;
      getState().forgetAnsweredDecisions(t.sessionId, {
        ...asksFromRuntime(runtime),
        listed: listedDecisions(runtime)
      });
    }
    const admitted = admittedFrameEvents(t);
    for (const event of admitted) getState().hearAsk(liveAskOf(event.payload));
    if (
      t.frame.type === "snapshot" ||
      admitted.some((event) => RUN_PROGRESS_EVENT_TYPES.has(event.payload.type))
    )
      invalidateRunProgress({ kind: "session", sessionId: t.sessionId });
    if (getState().currentSessionId !== t.sessionId) {
      let renamed:
        | Extract<FramedChatProjectionEvent, { readonly type: "session_updated" }>
        | undefined;
      for (const event of admitted) {
        if (event.payload.type === "session_updated") renamed = event.payload;
      }
      if (t.frame.type === "snapshot" && t.current.projection.kind === "authoritative")
        renamed = t.current.projection.document.content.sessionUpdated;
      if (renamed !== undefined) setState((state) => reduceSessionRenamed(state, renamed));
      return;
    }
    if (t.current.phase === "failed") return failSession(t.current);
    if (t.frame.type === "snapshot") return this.#install(t.current);
    if (t.frame.type === "live") {
      if (t.current.phase !== "live" || t.current.projection.kind !== "authoritative") return;
      setState((state) => reduceStreamLive(state));
      if (
        !this.#matches(t.current, true) ||
        (t.previous.phase === "catching_up" && !this.#matches(t.previous))
      )
        this.#install(t.current);
      else this.#cursor = this.#cursorOf(t.current);
      return;
    }
    if (
      (t.frame.type !== "event" && t.frame.type !== "events") ||
      (t.current.phase !== "catching_up" && t.current.phase !== "live")
    )
      return;
    const retryBefore =
      t.previous.projection.kind === "authoritative"
        ? t.previous.projection.document.content.answerRetry
        : undefined;
    const retryAfter =
      t.current.projection.kind === "authoritative"
        ? t.current.projection.document.content.answerRetry
        : undefined;
    const lastEvent = admitted.at(-1);
    const hasBatchRetryChange =
      t.frame.type === "events" &&
      (retryBefore !== retryAfter ||
        admitted.some((event) => event.payload.type === "final_text_superseded"));
    if (
      lastEvent === undefined ||
      this.#cursor?.sessionId !== t.sessionId ||
      this.#cursor.visit !== getState().sessionView.historyVisit ||
      this.#cursor.generation !== t.previous.generation ||
      this.#cursor.appliedSequence !== t.previous.appliedSequence ||
      t.current.appliedSequence !== lastEvent.sequence ||
      redrawsForRetry(retryBefore, retryAfter) ||
      hasBatchRetryChange
    ) {
      for (const event of admitted) {
        if (event.run.kind === "started")
          observeAcceptedRun(t.current, { runId: event.run.runId, sequence: event.sequence });
        applyAcceptedEffects(event.payload);
      }
      this.#install(t.current);
      return;
    }
    for (const event of admitted) {
      if (event.run.kind === "started")
        observeAcceptedRun(t.current, { runId: event.run.runId, sequence: event.sequence });
      if (holdsLiveEvent(retryAfter, event.payload)) applyAcceptedEffects(event.payload);
      else applyLiveEvent(event.payload, t.current, event.sequence);
    }
    this.#cursor = this.#cursorOf(t.current);
  }

  reconcile(state: RendererSyncState | undefined): void {
    if (!state || getState().currentSessionId !== state.sessionId) return;
    if (state.phase === "failed") return failSession(state);
    if (
      (state.phase === "catching_up" ||
        state.phase === "live" ||
        (state.phase === "resuming" && state.mode === "incremental")) &&
      !this.#matches(state)
    )
      this.#install(state);
  }

  reset(): void {
    this.#cursor = null;
  }
  #install(state: RendererSyncState): void {
    if (state.projection.kind === "authoritative") {
      installSelectedSession(
        state,
        this.#cursor?.sessionId !== state.sessionId ||
          this.#cursor.visit !== getState().sessionView.historyVisit
      );
      this.#cursor = this.#cursorOf(state);
    }
  }
  #matches(state: RendererSyncState, ignoreSeq = false): boolean {
    return (
      this.#cursor?.sessionId === state.sessionId &&
      this.#cursor.visit === getState().sessionView.historyVisit &&
      this.#cursor.generation === state.generation &&
      (ignoreSeq || this.#cursor.appliedSequence === state.appliedSequence)
    );
  }
  #cursorOf = (state: RendererSyncState): MaterializedCursor => ({
    sessionId: state.sessionId,
    visit: getState().sessionView.historyVisit,
    generation: state.generation,
    appliedSequence: state.appliedSequence
  });
}

const materializer = moduleState(
  () => new SessionSyncMaterializer(),
  (held) => held.reset()
);
export const hasRetainedSessionSyncState = (state: RendererSyncState | undefined): boolean =>
  state !== undefined &&
  state.projection.kind === "authoritative" &&
  (state.phase === "catching_up" ||
    state.phase === "live" ||
    (state.phase === "resuming" && state.mode === "incremental"));
export const materializeSessionSyncTransition = (transition: RendererSyncTransition): void =>
  materializer().transition(transition);
export const materializeSessionSyncState = (state: RendererSyncState | undefined): void =>
  materializer().reconcile(state);
