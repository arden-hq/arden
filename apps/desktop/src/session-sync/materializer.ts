import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import { RUN_PROGRESS_EVENT_TYPES } from "@arden-hq/protocol/runs";
import { moduleState } from "@/lib/data/moduleState";
import { currentChatOpenNavigationId, markChatOpen } from "@/lib/dom/chatOpenPerformance";
import { measurePhase } from "@/lib/dom/mainThreadPerformance";
import { oncePerFrame } from "@/lib/dom/schedule";
import { applySessionDocumentEvents, selectSessionDocument } from "@/session-sync/document";
import type { SessionDocumentContent } from "@/session-sync/documentTypes";
import { holdsLiveEvent, redrawsForRetry } from "@/session-sync/answerRetry";
import type { SessionSyncRuntimeTransition } from "@/session-sync/runtimeTypes";
import { applyRunTransition } from "@/session-sync/stateMachine";
import type {
  SessionRunState,
  SessionStreamEvent,
  SessionSyncState
} from "@/session-sync/stateMachineTypes";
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
    authoritative: boolean;
    run: SessionRunState;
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
    applyAcceptedEvents(pending.events, pending.authoritative ? { replacesAnswer: false } : null);
    if (!pending.authoritative) return;
    if (pending.events.some((event) => event.type === "REASONING_MESSAGE_CONTENT"))
      trimSelectedLiveWork(pending.run);
  });
}

function trimSelectedLiveWork(run: SessionRunState): void {
  if (run.kind === "running" && run.turnId !== null)
    getState().trimLiveWork(run.turnId, LIVE_WORK_TAIL_ITEMS);
}

function admittedFrameEvents(
  t: RendererSyncTransition
): readonly SessionStreamEvent<FramedChatProjectionEvent>[] {
  if (t.frame.type !== "events") return [];
  const admitted: SessionStreamEvent<FramedChatProjectionEvent>[] = [];
  let cursor = t.previous.appliedSequence;
  for (const event of t.frame.events) {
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
  context: {
    readonly doc: SessionDocumentContent | undefined;
    readonly run: SessionRunState;
  }
): void {
  if (!isStreamedDelta(event)) {
    flushStreamedDeltas();
    measurePhase("sync:apply-event", () => {
      const replacesAnswer =
        (event.type === "TEXT_MESSAGE_START" || event.type === "TEXT_MESSAGE_END") &&
        context.doc?.answerRetry?.state === "replaced" &&
        event.seq > context.doc.answerRetry.sinceSequence &&
        !context.doc.preRetryTextIds.has(event.message_id);
      applyAcceptedEvents([event], { replacesAnswer });
      if (
        event.type === "TOOL_CALL_START" ||
        event.type === "TOOL_CALL_RESULT" ||
        event.type === "REASONING_MESSAGE_START"
      )
        trimSelectedLiveWork(context.run);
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
  const authoritative = context.doc !== undefined;
  batch.pending ??= { sessionId, visit, authoritative, run: context.run, events: [] };
  batch.pending.authoritative = authoritative;
  batch.pending.run = context.run;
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
        !this.#matchesRun(t.current) ||
        (t.previous.phase === "catching_up" && !this.#matches(t.previous))
      )
        this.#install(t.current);
      else this.#cursor = this.#cursorOf(t.current);
      return;
    }
    if (
      t.frame.type !== "events" ||
      (t.current.phase !== "catching_up" && t.current.phase !== "live")
    )
      return;
    const lastEvent = admitted.at(-1);
    if (
      lastEvent === undefined ||
      this.#cursor?.sessionId !== t.sessionId ||
      this.#cursor.visit !== getState().sessionView.historyVisit ||
      this.#cursor.generation !== t.previous.generation ||
      this.#cursor.appliedSequence !== t.previous.appliedSequence ||
      t.current.appliedSequence !== lastEvent.sequence ||
      t.previous.projection.kind !== "authoritative" ||
      t.current.projection.kind !== "authoritative"
    ) {
      for (const event of admitted) {
        if (event.run.kind === "started")
          observeAcceptedRun(t.current, { runId: event.run.runId, sequence: event.sequence });
        applyAcceptedEffects(event.payload);
      }
      this.#install(t.current);
      return;
    }
    const retryBefore = t.previous.projection.document.content.answerRetry;
    const hasRetryActivity =
      retryBefore !== undefined ||
      admitted.some((event) => event.payload.type === "final_text_superseded");
    if (hasRetryActivity) {
      let stepDoc = t.previous.projection.document;
      for (const event of admitted) {
        const projected = applySessionDocumentEvents(stepDoc.content, [event.payload]);
        if (projected.kind === "failed") {
          this.#install(t.current);
          return;
        }
        const nextRun = applyRunTransition(stepDoc.run, event.run);
        const nextDoc = { content: projected.content, run: nextRun };
        const nextState: RendererSyncState = {
          ...t.current,
          appliedSequence: event.sequence,
          projection: { kind: "authoritative", document: nextDoc }
        };
        const prevRetry = stepDoc.content.answerRetry;
        const nextRetry = nextDoc.content.answerRetry;
        if (event.run.kind === "started")
          observeAcceptedRun(nextState, { runId: event.run.runId, sequence: event.sequence });
        if (redrawsForRetry(prevRetry, nextRetry)) {
          applyAcceptedEffects(event.payload);
          this.#install(nextState);
        } else if (holdsLiveEvent(nextRetry, event.payload)) {
          applyAcceptedEffects(event.payload);
        } else {
          applyLiveEvent(event.payload, { doc: nextDoc.content, run: nextRun });
        }
        stepDoc = nextDoc;
      }
      this.#cursor = this.#cursorOf(t.current);
      return;
    }
    let run = t.previous.projection.document.run;
    const doc = t.current.projection.document.content;
    for (const event of admitted) {
      run = applyRunTransition(run, event.run);
      if (event.run.kind === "started")
        observeAcceptedRun(t.current, { runId: event.run.runId, sequence: event.sequence });
      applyLiveEvent(event.payload, { doc, run });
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
  #matchesRun(state: RendererSyncState): boolean {
    if (state.projection.kind !== "authoritative") return true;
    const current = getState();
    const { run } = state.projection.document;
    if (run.kind === "running") {
      return (
        current.running &&
        current.currentRunId === run.runId &&
        current.currentTurnId === run.turnId
      );
    }
    return !current.running && current.currentRunId === null && current.currentTurnId === null;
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
