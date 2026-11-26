import { AUTOMATION_PROMPT, RUN_CAUSE, type RunCause } from "@arden-hq/protocol/chat";
import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import type { ValueTable } from "@/lib/valueTable";
import { INTERACTION_SOURCE } from "@arden-hq/std/message-vocabulary";
import { UI_ROLE } from "@/stores/message-types";
import { continuesArdenWork } from "@/domain/chat/chatGroups";
import type { ServerEvent } from "@arden-hq/protocol";
import {
  isRunTerminalEvent,
  type HistoryMessage,
  type Interaction,
  type InteractionSender
} from "@arden-hq/protocol/chat";
import {
  type SessionDocumentContent,
  type SessionDocumentSelection,
  type SessionLivePart,
  type SessionSemanticEvent,
  SESSION_LIVE_PART_KIND,
  SESSION_LIVE_PART_STATUS
} from "@/session-sync/documentTypes";
import { selectSessionDocument } from "@/session-sync/document";
import { type SessionDocument, SESSION_RUN_STATE_KIND } from "@/session-sync/stateMachineTypes";
import { projectBoundedHistoryItems } from "@/stores/history-response";
import { endActivity, endTurn, turnErrorRow } from "@/stores/transcript-projection-helpers";
import { createTranscriptTarget } from "@/stores/transcript-target";
import { automationRow, userRow } from "@/stores/ui-message";
import { applyTranscriptOutput } from "@/stores/transcript-output";
import { createInitialTranscriptProjectionState } from "@/stores/transcript-projection-types";
import type { UiMessage } from "@/stores/message-types";
import type { TranscriptProjectionState } from "@/stores/transcript-projection-types";
import { livePartEvents } from "@/session-sync/livePartEvents";
import {
  answerRetryPlacement,
  ANSWER_RETRY_PLACEMENT,
  ANSWER_RETRY_STATE
} from "@/session-sync/answerRetry";
import { isSenderArrival } from "@arden-hq/protocol/views";
import { turnMeta } from "@/stores/turn-meta";
import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";
import { HISTORY_TOOL_CALL_EXECUTION } from "@/lib/protocolValues/chat";
import { INTERACTION_KIND } from "@arden-hq/std/message-vocabulary";

type TimelineEntry =
  | { readonly kind: "part"; readonly sequence: number; readonly part: SessionLivePart }
  | { readonly kind: "event"; readonly sequence: number; readonly event: SessionSemanticEvent };

const TIMELINE_ENTRY_KIND: ValueTable<TimelineEntry["kind"]> = { event: "event", part: "part" };

export interface SessionUiProjection {
  readonly selection: SessionDocumentSelection;
  readonly activeRunId: string | null;
  readonly activeTurnId: string | null;
  readonly items: UiMessage[];
}

export interface SessionUiCursor {
  readonly apply: (event: FramedChatProjectionEvent, content: SessionDocumentContent) => void;
  readonly takeChanges: ReturnType<typeof createTranscriptTarget>["takeChanges"];
}

const historyBases = new WeakMap<
  SessionDocumentSelection["history"],
  Map<string | null, Map<string | null, UiMessage[]>>
>();

function historyBase(
  selection: SessionDocumentSelection,
  activeRunId: string | null,
  activeTurnId: string | null,
  messages: ReadonlyArray<HistoryMessage> | undefined
): UiMessage[] {
  const project = () =>
    projectBoundedHistoryItems({
      history: selection.history,
      messages: messages ?? selection.messages,
      activeRunId,
      activeTurnId,
      isNewestPage: true
    });
  if (messages !== undefined) return project();
  let byRun = historyBases.get(selection.history);
  if (byRun === undefined) {
    byRun = new Map();
    historyBases.set(selection.history, byRun);
  }
  let byTurn = byRun.get(activeRunId);
  if (byTurn === undefined) {
    byTurn = new Map();
    byRun.set(activeRunId, byTurn);
  }
  const held = byTurn.get(activeTurnId);
  if (held !== undefined) return held;
  const projected = project();
  byTurn.set(activeTurnId, projected);
  return projected;
}

export function projectSessionDocumentUi(
  document: SessionDocument<SessionDocumentContent>
): SessionUiProjection {
  return projectSessionSelectionUi(selectSessionDocument(document));
}

export function createSessionUiCursor(document: SessionDocument<SessionDocumentContent>): {
  readonly projection: SessionUiProjection;
  readonly cursor: SessionUiCursor;
} {
  return buildSessionSelectionUi(selectSessionDocument(document));
}

export function projectSessionSelectionUi(
  selection: SessionDocumentSelection,
  options: { readonly messages?: ReadonlyArray<HistoryMessage> } = {}
): SessionUiProjection {
  return buildSessionSelectionUi(selection, options).projection;
}

function buildSessionSelectionUi(
  selection: SessionDocumentSelection,
  options: { readonly messages?: ReadonlyArray<HistoryMessage> } = {}
): { readonly projection: SessionUiProjection; readonly cursor: SessionUiCursor } {
  const activeRunId =
    selection.run.kind === SESSION_RUN_STATE_KIND.running ? selection.run.runId : null;
  const activeTurnId =
    selection.run.kind === SESSION_RUN_STATE_KIND.running ? selection.run.turnId : null;
  const draft = createTranscriptTarget(
    historyBase(selection, activeRunId, activeTurnId, options.messages)
  );
  let state: TranscriptProjectionState = createInitialTranscriptProjectionState();
  const projectEvent = (event: FramedChatProjectionEvent, replay: boolean): void => {
    if (
      event.type === SERVER_EVENT_TYPE.RUN_STARTED ||
      (isRunTerminalEvent(event) && isCurrentTerminal(event))
    ) {
      state = { ...state, activeAssistantMessageId: null };
    }
    state = applyTranscriptOutput(
      state,
      replay ? { ...event, replay: true } : event,
      () => draft.target
    ).state;
  };
  const isCurrentTerminal = (
    event: Extract<FramedChatProjectionEvent, { readonly run_id: string; readonly turn_id: string }>
  ): boolean =>
    event.run_id === draft.target.currentRunId &&
    (draft.target.currentTurnId === null || event.turn_id === draft.target.currentTurnId);
  const discarded = new Set(selection.discardedMessageIds);
  const messageIds = draft
    .items()
    .filter(
      (message) =>
        discarded.has(message.id) ||
        (message.sourceMessageId !== null && discarded.has(message.sourceMessageId))
    )
    .map((message) => message.id);
  draft.target.discardMessagesAndActivityItems(
    messageIds,
    selection.discardedToolCallIds.flatMap((id) => [id, `provider:${id}`])
  );
  const timeline: TimelineEntry[] = [
    ...selection.liveParts.map((part) => ({
      kind: TIMELINE_ENTRY_KIND.part,
      sequence:
        part.kind === SESSION_LIVE_PART_KIND.tool
          ? part.firstSequence
          : (part.firstVisibleSequence ?? part.firstSequence),
      part
    })),
    ...selection.semanticEvents.map((event) => ({
      kind: TIMELINE_ENTRY_KIND.event,
      sequence: event.seq,
      event
    }))
  ].sort((left, right) => left.sequence - right.sequence);
  draft.target.currentRunId = activeRunId;
  for (const entry of timeline) {
    if (entry.kind === TIMELINE_ENTRY_KIND.event) {
      if (entry.event.type === SERVER_EVENT_TYPE.RUN_STARTED)
        draft.target.currentRunId = entry.event.run_id;
      const closesRun = isRunTerminalEvent(entry.event) && isCurrentTerminal(entry.event);
      applySemanticRowEvent(draft, entry.event, true, closesRun);
      projectEvent(entry.event, true);
      if (closesRun) draft.target.currentRunId = null;
      continue;
    }
    const part = entry.part;
    const placement = answerRetryPlacement(selection.answerRetry, part);
    if (placement === ANSWER_RETRY_PLACEMENT.hold) continue;
    draft.source({ turnId: part.turnId, suppressEntryMotion: true });
    const frame = {
      session_id: selection.sessionId,
      seq: part.firstSequence,
      timestamp: part.kind === SESSION_LIVE_PART_KIND.text ? part.startedAt : 0,
      replay: true
    };
    for (const event of livePartEvents(part, draft.target, frame)) projectEvent(event, true);
    if (placement === ANSWER_RETRY_PLACEMENT.replace && part.kind === SESSION_LIVE_PART_KIND.text) {
      draft.target.mutateMessage(part.messageId, { replacesAnswer: true });
    }
    if (
      part.kind === SESSION_LIVE_PART_KIND.text &&
      part.status === SESSION_LIVE_PART_STATUS.streaming
    ) {
      const message = draft.target.messages.get(part.messageId);
      if (message?.turn) {
        draft.target.mutateMessage(part.messageId, {
          turn: { ...message.turn, endedAt: null, durationMs: null }
        });
      }
    }
    if (part.kind === SESSION_LIVE_PART_KIND.tool && part.liveOutputTruncated) {
      draft.target.mergeActivityItem(
        part.execution === HISTORY_TOOL_CALL_EXECUTION.provider
          ? `provider:${part.toolCallId}`
          : part.toolCallId,
        { liveOutputTruncated: true }
      );
    }
    if (part.kind === SESSION_LIVE_PART_KIND.tool && part.codeModeTrace !== undefined) {
      draft.target.mergeActivityItem(
        part.execution === HISTORY_TOOL_CALL_EXECUTION.provider
          ? `provider:${part.toolCallId}`
          : part.toolCallId,
        { codeModeTrace: part.codeModeTrace }
      );
    }
  }
  if (selection.answerRetry?.state === ANSWER_RETRY_STATE.retrying) {
    const sentBack = new Set(selection.answerRetry.messageIds);
    for (const message of draft.items()) {
      if (
        message.role === UI_ROLE.assistant &&
        (sentBack.has(message.id) ||
          (message.sourceMessageId !== null && sentBack.has(message.sourceMessageId)))
      ) {
        draft.target.mutateMessage(message.id, { beingFixed: true });
      }
    }
  }
  draft.target.currentRunId = activeRunId;
  draft.source({
    ...(activeTurnId === null ? {} : { turnId: activeTurnId }),
    suppressEntryMotion: true
  });
  if (activeRunId === null) endActivity(draft.target);
  const projection = { selection, activeRunId, activeTurnId, items: draft.items() };
  draft.takeChanges();
  return {
    projection,
    cursor: {
      apply: (event, content) => {
        if (isRunTerminalEvent(event) && !isCurrentTerminal(event)) return;
        const part = content.liveParts.findLast((candidate) => matchesEventPart(candidate, event));
        const turnId =
          "turn_id" in event && typeof event.turn_id === "string"
            ? event.turn_id
            : (part?.turnId ?? draft.target.currentTurnId);
        draft.source({ ...(turnId === null ? {} : { turnId }), suppressEntryMotion: false });
        applySemanticRowEvent(draft, event, false, true);
        const rowEvent =
          event.type === SERVER_EVENT_TYPE.TOOL_CALL_RESULT &&
          part?.kind === SESSION_LIVE_PART_KIND.tool
            ? (part.result ?? event)
            : event;
        projectEvent(rowEvent, false);
        if (part?.kind === SESSION_LIVE_PART_KIND.tool && part.codeModeTrace !== undefined) {
          draft.target.mergeActivityItem(
            part.execution === HISTORY_TOOL_CALL_EXECUTION.provider
              ? `provider:${part.toolCallId}`
              : part.toolCallId,
            { codeModeTrace: part.codeModeTrace }
          );
        }
        if (event.type === SERVER_EVENT_TYPE.RUN_STARTED) draft.target.currentRunId = event.run_id;
        if (isRunTerminalEvent(event)) draft.target.currentRunId = null;
      },
      takeChanges: draft.takeChanges
    }
  };
}

function causeOf<Kind extends RunCause["kind"]>(
  causes: ReadonlyArray<RunCause>,
  kind: Kind
): Extract<RunCause, { readonly kind: Kind }> | undefined {
  return causes.find(
    (cause): cause is Extract<RunCause, { readonly kind: Kind }> => cause.kind === kind
  );
}

function senderOfRun(interaction: Interaction | undefined): InteractionSender | null {
  if (interaction === undefined) return null;
  const { content: _content, ...sender } = interaction;
  return sender;
}

function applySemanticRowEvent(
  draft: ReturnType<typeof createTranscriptTarget>,
  event: FramedChatProjectionEvent,
  replay: boolean,
  closesRun: boolean
): void {
  if (event.type === SERVER_EVENT_TYPE.RUN_STARTED) {
    endActivity(draft.target);
    draft.source({ turnId: event.turn_id, suppressEntryMotion: replay });
    const existing = draft.target.messages.get(event.turn_id);
    const startedAt = event.timestamp;
    const answered = causeOf(event.causes, RUN_CAUSE.questionAnswer);
    const reported = causeOf(event.causes, RUN_CAUSE.agentResult)?.agent_result;
    const interaction = causeOf(event.causes, RUN_CAUSE.interaction)?.interaction;
    const update = causeOf(event.causes, RUN_CAUSE.update)?.update;
    const automation = causeOf(event.causes, RUN_CAUSE.automation);
    if (existing !== undefined) {
      draft.target.mutateMessage(event.turn_id, {
        ...(continuesArdenWork({
          question_answer: answered?.question_id,
          agent_result: reported,
          sender: senderOfRun(interaction)
        })
          ? { continuesWork: true }
          : {}),
        turn: {
          ...(existing.turn ?? turnMeta({ startedAt, endedAt: null, durationMs: null })),
          endedAt: null,
          durationMs: null
        }
      });
    } else {
      const sender = senderOfRun(interaction);
      const awaitingInput =
        reported === undefined &&
        sender?.kind === INTERACTION_KIND.message &&
        sender.from.source === INTERACTION_SOURCE.agent;
      const arrival = isSenderArrival(sender ?? undefined);
      const opened = {
        id: event.turn_id,
        turnId: event.turn_id,
        turn: turnMeta({ startedAt, endedAt: null, durationMs: null }),
        suppressEntryMotion: replay,
        sender: awaitingInput ? null : sender
      };
      draft.target.appendMessage(
        automation !== undefined
          ? automationRow({
              ...opened,
              content:
                automation.prompt.kind === AUTOMATION_PROMPT.own ? automation.prompt.text : "",
              automation: {
                taskId: automation.task_id,
                name: automation.name,
                prompt:
                  automation.prompt.kind === AUTOMATION_PROMPT.own ? automation.prompt.text : "",
                contextMode: automation.context_mode
              }
            })
          : userRow({
              ...opened,
              continuesWork: continuesArdenWork({
                question_answer: answered?.question_id,
                agent_result: reported,
                sender
              }),
              content: awaitingInput
                ? ""
                : (reported?.content ??
                  update?.line ??
                  (arrival ? (interaction?.content ?? "") : "")),
              turnShell:
                awaitingInput || (reported === undefined && update === undefined && !arrival),
              agentResult: reported ?? null,
              update: update ?? null
            })
      );
    }
  }
  if (isRunTerminalEvent(event) && !closesRun) {
    if (event.type === SERVER_EVENT_TYPE.RUN_ERROR) {
      const currentTurnId = draft.target.currentTurnId;
      draft.source({ turnId: event.turn_id, suppressEntryMotion: replay });
      draft.target.insertMessageBefore(
        turnErrorRow(event.turn_id, { code: event.code ?? null, message: event.message }),
        draft.target.activeActivityId
      );
      draft.source({
        ...(currentTurnId === null ? {} : { turnId: currentTurnId }),
        suppressEntryMotion: replay
      });
    }
    endTurn(draft.target, { endedAt: event.timestamp ?? 0, turnId: event.turn_id });
    return;
  }
  if (event.type === SERVER_EVENT_TYPE.RUN_ERROR) {
    endActivity(draft.target, "Called", true);
    draft.target.appendMessage(
      turnErrorRow(event.turn_id, { code: event.code ?? null, message: event.message })
    );
    endTurn(draft.target, { endedAt: event.timestamp ?? 0, turnId: event.turn_id });
  }
  if (event.type === SERVER_EVENT_TYPE.runCancelled) {
    endActivity(draft.target, "Stopped");
    endTurn(draft.target, { endedAt: event.timestamp ?? 0, turnId: event.turn_id });
  }
  if (event.type === SERVER_EVENT_TYPE.RUN_FINISHED) {
    endActivity(draft.target);
    endTurn(draft.target, { endedAt: event.timestamp ?? 0, turnId: event.turn_id });
  }
}

function matchesEventPart(part: SessionLivePart, event: ServerEvent): boolean {
  if ("message_id" in event && part.kind !== SESSION_LIVE_PART_KIND.tool)
    return part.messageId === event.message_id;
  if ("tool_call_id" in event && part.kind === SESSION_LIVE_PART_KIND.tool)
    return (
      part.toolCallId === event.tool_call_id &&
      part.execution ===
        ("execution" in event && event.execution === HISTORY_TOOL_CALL_EXECUTION.provider
          ? HISTORY_TOOL_CALL_EXECUTION.provider
          : HISTORY_TOOL_CALL_EXECUTION.runtime)
    );
  return false;
}
