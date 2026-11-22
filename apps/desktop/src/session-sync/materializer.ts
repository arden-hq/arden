import { rebaseRetainedHistoryResults } from "@/stores/retained-history";
import { invalidateRunProgress } from "@/stores/run-progress";
import { measurePhase } from "@/lib/dom/mainThreadPerformance";
import { currentChatOpenNavigationId, markChatOpen } from "@/lib/dom/chatOpenPerformance";
import { moduleState } from "@/lib/data/moduleState";
import type { ServerEvent, SessionUpdatedEvent } from "@arden-hq/protocol";
import { isRunTerminalEvent } from "@arden-hq/protocol/chat";
import { RUN_PROGRESS_EVENT_TYPES } from "@arden-hq/protocol/runs";
import type { SessionDocumentContent, SessionSemanticEvent } from "@/session-sync/document";
import {
  createSessionUiCursor,
  projectSessionDocumentUi,
  type SessionUiCursor
} from "@/session-sync/uiProjection";
import type { SessionSyncRuntimeTransition } from "@/session-sync/runtime";
import type { SessionSyncState } from "@/session-sync/stateMachine";
import { getState, setState, type UiMessage } from "@/stores";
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
import { commitTranscript } from "@/stores/transcript-commit";
import { applyOpenedTurns, overlayLocalRows } from "@/stores/local-transcript";

type RendererSyncState = SessionSyncState<SessionDocumentContent, ServerEvent>;
type RendererSyncTransition = SessionSyncRuntimeTransition<SessionDocumentContent, ServerEvent>;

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
  readonly applyEvent: (event: ServerEvent, state: RendererSyncState) => void;
  readonly applyEffects?: (event: ServerEvent) => void;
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
    if (transition.frame.type === "snapshot") {
      const { runtime } = transition.frame.snapshot.document.content.history;
      getState().forgetAnsweredDecisions(transition.sessionId, {
        ...asksFromRuntime(runtime),
        listed: listedDecisions(runtime)
      });
    }
    if (transition.frame.type === "event")
      getState().hearAsk(liveAskOf(transition.frame.event.payload));
    if (
      transition.frame.type === "snapshot" ||
      (transition.frame.type === "event" &&
        RUN_PROGRESS_EVENT_TYPES.has(transition.frame.event.payload.type))
    ) {
      invalidateRunProgress({ sessionId: transition.sessionId });
    }
    if (this.#sink.selectedSessionId() !== transition.sessionId) {
      const renamed = renameHeard(transition);
      if (renamed !== undefined) this.#sink.renameSession(renamed);
      return;
    }
    if (transition.current.phase === "failed") {
      this.#sink.fail(transition.current);
      return;
    }

    switch (transition.frame.type) {
      case "snapshot":
        this.#install(transition.current);
        return;
      case "event":
        this.#applyIncremental(transition);
        return;
      case "live":
        this.#reachLive(transition.current);
        return;
      case "invalidate":
      case "overflow":
      case "protocol_error":
      case "fatal":
      case "closed":
      case "activity":
      case "watchdog":
        return;
    }
  };

  readonly reconcile = (state: RendererSyncState | undefined): void => {
    if (state === undefined || this.#sink.selectedSessionId() !== state.sessionId) return;
    if (state.phase === "failed") {
      this.#sink.fail(state);
      return;
    }
    if (state.phase !== "catching_up" && state.phase !== "live") return;
    if (this.#matches(state)) {
      if (state.phase === "live") this.#sink.recover();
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
    if (state.projection.kind !== "authoritative") return;
    this.#sink.install(state);
    this.#materialized = cursorOf(state, this.#sink.selectedVisit());
    if (state.phase === "live") this.#sink.recover();
  }

  #applyIncremental(transition: RendererSyncTransition): void {
    if (transition.frame.type !== "event") return;
    if (transition.current.phase !== "catching_up" && transition.current.phase !== "live") {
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
    if (state.phase !== "live" || state.projection.kind !== "authoritative") return;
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
  return state.projection.kind === "authoritative"
    ? state.projection.document.content.answerRetry
    : undefined;
}

function renameHeard(transition: RendererSyncTransition): SessionUpdatedEvent | undefined {
  if (transition.frame.type === "event") {
    const event = transition.frame.event.payload;
    return event.type === "session_updated" ? event : undefined;
  }
  if (
    transition.frame.type !== "snapshot" ||
    transition.current.projection.kind !== "authoritative"
  )
    return undefined;
  return transition.current.projection.document.content.semanticEvents.find(
    (event): event is SessionUpdatedEvent => event.type === "session_updated"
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
  frame: number;
}
const deltas = moduleState<DeltaBatch>(() => ({ pending: null, frame: 0 }), dropStreamedDeltas);

function dropStreamedDeltas(batch: DeltaBatch = deltas()): void {
  if (batch.frame) cancelAnimationFrame(batch.frame);
  batch.frame = 0;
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
    if (pending.state.projection.kind !== "authoritative") return;
    if (selectedProjectionCursor === null) {
      installSelectedSession(pending.state);
      return;
    }
    for (const event of pending.events)
      selectedProjectionCursor.apply(event, pending.state.projection.document.content);
    commitProjectedRows(pending.state);
    if (pending.events.some((event) => event.type === "REASONING_MESSAGE_CONTENT"))
      trimSelectedLiveWork(pending.state);
  });
}

function applyAcceptedEffects(event: ServerEvent): void {
  runEffects(applyAcceptedServerEvent(event));
}

function projectedActiveActivityId(
  changes: ReturnType<SessionUiCursor["takeChanges"]>,
  current: string | null,
  rows: ReadonlyMap<string, unknown>
): string | null {
  if (!changes.activityChanged) return current;
  const id = changes.activeActivityId;
  return id !== null && rows.has(id) ? id : null;
}

function commitProjectedRows(state: RendererSyncState): void {
  const changes = selectedProjectionCursor?.takeChanges();
  if (
    changes === undefined ||
    (changes.changed.size === 0 &&
      changes.removed.size === 0 &&
      changes.inserted.length === 0 &&
      !changes.activityChanged)
  )
    return;
  setState((current) => {
    if (current.currentSessionId !== state.sessionId) return {};
    const rowsChanged =
      changes.changed.size > 0 || changes.removed.size > 0 || changes.inserted.length > 0;
    if (!rowsChanged) {
      const activeActivityId = projectedActiveActivityId(
        changes,
        current.activeActivityId,
        current.messages
      );
      return activeActivityId === current.activeActivityId ? {} : { activeActivityId };
    }
    const local = current.localTranscript;
    const hasStructuralOverlay =
      local.rows.size > 0 || local.itemPatches.size > 0 || local.hiddenAfter !== undefined;

    if (
      !hasStructuralOverlay &&
      local.openedTurns.size > 0 &&
      changes.removed.size === 0 &&
      changes.inserted.length === 0 &&
      current.messages.size === current.order.length
    ) {
      // Match the full overlay's transcript order without rebuilding placement for unchanged rows.
      const messages = new Map<string, UiMessage>();
      const changed = new Set<string>();
      for (const id of current.order) {
        const previous = current.messages.get(id);
        if (previous === undefined) continue;
        const row = changes.changed.get(id) ?? previous;
        messages.set(id, row);
        if (row !== previous) changed.add(id);
      }
      if (messages.size === current.messages.size) {
        const localTranscript = applyOpenedTurns(local, messages, current.currentRunId, changed);
        return {
          localTranscript,
          activeActivityId: projectedActiveActivityId(changes, current.activeActivityId, messages),
          ...commitTranscript(current, { messages, changed })
        };
      }
    }
    const messages = new Map(current.messages);
    const insertedIds = new Set(changes.inserted.map((entry) => entry.id));
    const visibleChanged: string[] = [];
    let order = current.order;
    if (changes.removed.size > 0) {
      for (const id of changes.removed) messages.delete(id);
      order = order.filter((id) => !changes.removed.has(id));
    }
    for (const [id, row] of changes.changed) {
      if (!current.messages.has(id) && !insertedIds.has(id)) continue;
      messages.set(id, row);
      visibleChanged.push(id);
    }
    for (const insertion of changes.inserted) {
      if (!messages.has(insertion.id)) continue;
      if (order.includes(insertion.id)) continue;
      const at = insertion.beforeId === null ? -1 : order.indexOf(insertion.beforeId);
      if (order === current.order) order = [...order];
      if (at < 0) order.push(insertion.id);
      else order.splice(at, 0, insertion.id);
    }
    if (hasStructuralOverlay || local.openedTurns.size > 0) {
      for (const id of local.rows.keys()) {
        if (!changes.changed.has(id)) messages.delete(id);
      }
      const overlaid = overlayLocalRows(
        local,
        messages,
        order.filter((id) => messages.has(id)),
        { previousOrder: current.order, activeRunId: current.currentRunId }
      );
      const activeActivityId = projectedActiveActivityId(
        changes,
        current.activeActivityId,
        overlaid.rows
      );
      const orderChanged =
        overlaid.order.length !== current.order.length ||
        overlaid.order.some((id, index) => id !== current.order[index]);
      return {
        localTranscript: overlaid.local,
        activeActivityId,
        ...commitTranscript(current, {
          messages: overlaid.rows,
          ...(orderChanged
            ? { order: overlaid.order }
            : {
                changed: [...overlaid.rows.keys()].filter(
                  (id) => overlaid.rows.get(id) !== current.messages.get(id)
                )
              })
        })
      };
    }
    const activeActivityId = projectedActiveActivityId(changes, current.activeActivityId, messages);
    return {
      activeActivityId,
      ...commitTranscript(current, {
        messages,
        ...(order === current.order ? {} : { order }),
        ...(changes.removed.size > 0 ? {} : { changed: visibleChanged })
      })
    };
  });
}

function trimSelectedLiveWork(state: RendererSyncState): void {
  if (state.projection.kind !== "authoritative") return;
  const run = state.projection.document.run;
  if (run.kind === "running" && run.turnId !== null)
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
      if (event.type === "TOOL_CALL_RESULT" && event.session_id !== undefined)
        rebaseRetainedHistoryResults({
          sessionId: event.session_id,
          visit: getState().sessionView.historyVisit,
          liveResults: [event]
        });
      measurePhase("sync:apply-event", () => {
        applyAcceptedEffects(event);
        if (state.projection.kind === "authoritative" && selectedProjectionCursor !== null) {
          selectedProjectionCursor.apply(event, state.projection.document.content);
          commitProjectedRows(state);
          if (
            event.type === "TOOL_CALL_START" ||
            event.type === "TOOL_CALL_RESULT" ||
            event.type === "REASONING_MESSAGE_START"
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
    if (!batch.frame) batch.frame = requestAnimationFrame(flushStreamedDeltas);
  },
  fail: (state) => {
    flushStreamedDeltas();
    const message =
      state.failure.reason === "overflow"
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
  if (state.projection.kind !== "authoritative") return;
  const run = state.projection.document.run;
  if (run.kind !== "running") return;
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

function installSelectedSession(state: RendererSyncState, liveEvent?: ServerEvent): void {
  if (state.projection.kind !== "authoritative") return;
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
    liveResults: selection.liveParts.flatMap((part) =>
      part.kind === "tool" && part.result !== undefined ? [part.result] : []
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
      pendingApprovals: approvalsStillAsked(snapshot.pendingApprovals, held.decisionReceipts),
      pendingConnections: connectionsStillAsked(snapshot.pendingConnections, held.decisionReceipts),
      ...reduceCompacting(current, snapshot.compacting)
    };
  });

  for (const event of selection.semanticEvents) {
    applySnapshotSemanticEvent(event);
  }
}

function applySnapshotSemanticEvent(event: SessionSemanticEvent): void {
  if (event.type === "RUN_STARTED") return;
  if (event.type === "compaction_started" || event.type === "compaction_finished") return;
  applyAcceptedEffects({ ...event, replay: true });
}

function snapshotCompacting(
  selection: ReturnType<typeof projectSessionDocumentUi>["selection"],
  activeRunId: string | null
): boolean {
  if (activeRunId === null) return false;
  const lifecycle = selection.semanticEvents.findLast(
    (event) =>
      (event.type === "compaction_started" || event.type === "compaction_finished") &&
      event.run_id === activeRunId
  );
  if (lifecycle?.type !== "compaction_started") return false;
  const startedAt = lifecycle.seq ?? 0;
  const laterSemanticProof = selection.semanticEvents.some((event) => {
    if ((event.seq ?? 0) <= startedAt) return false;
    return (isRunTerminalEvent(event) || event.type === "thinking") && event.run_id === activeRunId;
  });
  if (laterSemanticProof) return false;
  return !selection.liveParts.some((part) => {
    if (part.kind === "text" || part.kind === "reasoning") {
      return part.lastSequence > startedAt;
    }
    return (part.startEvent?.seq ?? 0) > startedAt;
  });
}

function cursorOf(state: RendererSyncState, visit: number): MaterializedCursor {
  return {
    sessionId: state.sessionId,
    visit,
    generation: state.generation,
    appliedSequence: state.appliedSequence
  };
}
