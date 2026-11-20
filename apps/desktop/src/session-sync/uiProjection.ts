import { INTERACTION_SOURCE } from "@arden-hq/std/message-vocabulary";
import { UI_ROLE } from "@/stores/types";
import { continuesArdenWork } from "@/domain/chat/chatGroups";
import type { ServerEvent } from "@arden-hq/protocol";
import {
  isRunTerminalEvent,
  type HistoryMessage,
  type Interaction,
  type InteractionSender
} from "@arden-hq/protocol/chat";
import type {
  SessionDocumentContent,
  SessionDocumentSelection,
  SessionLivePart
} from "@/session-sync/document";
import { selectSessionDocument } from "@/session-sync/document";
import type { SessionDocument } from "@/session-sync/stateMachine";
import { projectBoundedHistoryItems } from "@/stores/history-response";
import { endActivity, endTurn, turnErrorRow } from "@/stores/transcript-projection-helpers";
import { createTranscriptTarget } from "@/stores/transcript-target";
import { applyTranscriptOutput } from "@/stores/transcript-output";
import { createInitialTranscriptProjectionState } from "@/stores/transcript-projection-types";
import type { UiMessage } from "@/stores/types";
import type { TranscriptProjectionState } from "@/stores/transcript-projection-types";
import { livePartEvents } from "@/session-sync/livePartEvents";
import { answerRetryPlacement } from "@/session-sync/answerRetry";
import { isSenderArrival } from "@arden-hq/protocol/views";

export interface SessionUiProjection {
  readonly selection: SessionDocumentSelection;
  readonly activeRunId: string | null;
  readonly activeTurnId: string | null;
  readonly items: UiMessage[];
}

export interface SessionUiCursor {
  readonly apply: (event: ServerEvent, content: SessionDocumentContent) => void;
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
  const activeRunId = selection.run.kind === "running" ? selection.run.runId : null;
  const activeTurnId = selection.run.kind === "running" ? selection.run.turnId : null;
  const draft = createTranscriptTarget(
    historyBase(selection, activeRunId, activeTurnId, options.messages)
  );
  let state: TranscriptProjectionState = createInitialTranscriptProjectionState();
  const projectEvent = (event: ServerEvent, replay: boolean): void => {
    if (event.type === "RUN_STARTED" || (isRunTerminalEvent(event) && isCurrentTerminal(event))) {
      state = { ...state, activeAssistantMessageId: null };
    }
    state = applyTranscriptOutput(
      state,
      replay ? { ...event, replay: true } : event,
      () => draft.target
    ).state;
  };
  const isCurrentTerminal = (
    event: Extract<ServerEvent, { readonly run_id: string; readonly turn_id: string }>
  ): boolean =>
    event.run_id === draft.target.currentRunId &&
    (draft.target.currentTurnId === null || event.turn_id === draft.target.currentTurnId);
  const discarded = new Set(selection.discardedMessageIds);
  const messageIds = draft
    .items()
    .filter(
      (message) =>
        discarded.has(message.id) ||
        (message.sourceMessageId !== undefined && discarded.has(message.sourceMessageId))
    )
    .map((message) => message.id);
  draft.target.discardMessagesAndActivityItems(
    messageIds,
    selection.discardedToolCallIds.flatMap((id) => [id, `provider:${id}`])
  );
  const timeline = [
    ...selection.liveParts.map((part) => ({
      kind: "part" as const,
      sequence:
        part.kind === "tool"
          ? part.firstSequence
          : (part.firstVisibleSequence ?? part.firstSequence),
      part
    })),
    ...selection.semanticEvents.map((event) => ({
      kind: "event" as const,
      sequence: event.seq ?? 0,
      event
    }))
  ].sort((left, right) => left.sequence - right.sequence);
  draft.target.currentRunId = activeRunId;
  for (const entry of timeline) {
    if (entry.kind === "event") {
      if (entry.event.type === "RUN_STARTED") draft.target.currentRunId = entry.event.run_id;
      const closesRun = isRunTerminalEvent(entry.event) && isCurrentTerminal(entry.event);
      applySemanticRowEvent(draft, entry.event, true, closesRun);
      projectEvent(entry.event, true);
      if (closesRun) draft.target.currentRunId = null;
      continue;
    }
    const part = entry.part;
    const placement = answerRetryPlacement(selection.answerRetry, part);
    if (placement === "hold") continue;
    draft.source({ turnId: part.turnId, suppressEntryMotion: true });
    for (const event of livePartEvents(part, draft.target)) projectEvent(event, true);
    if (placement === "replace" && part.kind === "text") {
      draft.target.mutateMessage(part.messageId, { replacesAnswer: true });
    }
    if (part.kind === "text" && part.status === "streaming") {
      const message = draft.target.messages.get(part.messageId);
      if (message?.turn) {
        draft.target.mutateMessage(part.messageId, {
          turn: { ...message.turn, endedAt: null, durationMs: null }
        });
      }
    }
    if (part.kind === "tool" && part.liveOutputTruncated) {
      draft.target.mergeActivityItem(
        part.execution === "provider" ? `provider:${part.toolCallId}` : part.toolCallId,
        { liveOutputTruncated: true }
      );
    }
    if (part.kind === "tool" && part.codeModeTrace !== undefined) {
      draft.target.mergeActivityItem(
        part.execution === "provider" ? `provider:${part.toolCallId}` : part.toolCallId,
        { codeModeTrace: part.codeModeTrace }
      );
    }
  }
  if (selection.answerRetry?.state === "retrying") {
    const sentBack = new Set(selection.answerRetry.messageIds);
    for (const message of draft.items()) {
      if (
        message.role === UI_ROLE.assistant &&
        (sentBack.has(message.id) ||
          (message.sourceMessageId !== undefined && sentBack.has(message.sourceMessageId)))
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
          event.type === "TOOL_CALL_RESULT" && part?.kind === "tool"
            ? (part.result ?? event)
            : event;
        projectEvent(rowEvent, false);
        if (part?.kind === "tool" && part.codeModeTrace !== undefined) {
          draft.target.mergeActivityItem(
            part.execution === "provider" ? `provider:${part.toolCallId}` : part.toolCallId,
            { codeModeTrace: part.codeModeTrace }
          );
        }
        if (event.type === "RUN_STARTED") draft.target.currentRunId = event.run_id;
        if (isRunTerminalEvent(event)) draft.target.currentRunId = null;
      },
      takeChanges: draft.takeChanges
    }
  };
}

/** Who sent the row that started a run, without its text. */
function senderOfRun(interaction: Interaction | undefined): InteractionSender | undefined {
  if (interaction === undefined) return undefined;
  const { content: _content, ...sender } = interaction;
  return sender;
}

function applySemanticRowEvent(
  draft: ReturnType<typeof createTranscriptTarget>,
  event: ServerEvent,
  replay: boolean,
  closesRun: boolean
): void {
  if (event.type === "RUN_STARTED") {
    endActivity(draft.target);
    draft.source({ turnId: event.turn_id, suppressEntryMotion: replay });
    const existing = draft.target.messages.get(event.turn_id);
    const startedAt = event.timestamp ?? 0;
    if (existing !== undefined) {
      draft.target.mutateMessage(event.turn_id, {
        ...(continuesArdenWork({
          question_answer: event.question_answer,
          agent_result: event.agent_result,
          sender: senderOfRun(event.interaction)
        })
          ? { continuesWork: true }
          : {}),
        turn: {
          ...existing.turn,
          startedAt: existing.turn?.startedAt ?? startedAt,
          endedAt: null,
          durationMs: null
        }
      });
    } else {
      const sender = senderOfRun(event.interaction);
      const awaitingInput =
        event.agent_result === undefined &&
        sender?.kind === "message" &&
        sender.from.source === INTERACTION_SOURCE.agent;
      const arrival = isSenderArrival(sender);
      const opened = {
        id: event.turn_id,
        turnId: event.turn_id,
        turn: { startedAt, endedAt: null, durationMs: null },
        suppressEntryMotion: replay,
        ...(sender === undefined || awaitingInput ? {} : { sender })
      };
      draft.target.appendMessage(
        event.automation_task_id
          ? {
              ...opened,
              role: UI_ROLE.automation,
              content: event.automation_prompt ?? "",
              automation: {
                taskId: event.automation_task_id,
                name: event.automation_name ?? "Automation",
                prompt: event.automation_prompt ?? "",
                contextMode: event.automation_context_mode ?? "continue"
              }
            }
          : {
              ...opened,
              role: UI_ROLE.user,
              ...(continuesArdenWork({
                question_answer: event.question_answer,
                agent_result: event.agent_result,
                sender
              })
                ? { continuesWork: true }
                : {}),
              content: awaitingInput
                ? ""
                : (event.agent_result?.content ??
                  event.update?.line ??
                  (arrival ? (event.interaction?.content ?? "") : "")),
              // The row that started the run is not loaded yet: this one stands in.
              ...(awaitingInput ||
              (event.agent_result === undefined && event.update === undefined && !arrival)
                ? { turnShell: true }
                : {}),
              ...(event.agent_result === undefined ? {} : { agentResult: event.agent_result }),
              ...(event.update === undefined ? {} : { update: event.update })
            }
      );
    }
  }
  if (isRunTerminalEvent(event) && !closesRun) {
    if (event.type === "RUN_ERROR") {
      const currentTurnId = draft.target.currentTurnId;
      draft.source({ turnId: event.turn_id, suppressEntryMotion: replay });
      draft.target.insertMessageBefore(
        turnErrorRow(event.turn_id, { code: event.code, message: event.message }),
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
  if (event.type === "RUN_ERROR") {
    endActivity(draft.target, "Called", { interrupted: true });
    draft.target.appendMessage(
      turnErrorRow(event.turn_id, { code: event.code, message: event.message })
    );
    endTurn(draft.target, { endedAt: event.timestamp ?? 0, turnId: event.turn_id });
  }
  if (event.type === "run_cancelled") {
    endActivity(draft.target, "Stopped");
    endTurn(draft.target, { endedAt: event.timestamp ?? 0, turnId: event.turn_id });
  }
  if (event.type === "RUN_FINISHED") {
    endActivity(draft.target);
    endTurn(draft.target, { endedAt: event.timestamp ?? 0, turnId: event.turn_id });
  }
}

function matchesEventPart(part: SessionLivePart, event: ServerEvent): boolean {
  if ("message_id" in event && part.kind !== "tool") return part.messageId === event.message_id;
  if ("tool_call_id" in event && part.kind === "tool")
    return (
      part.toolCallId === event.tool_call_id &&
      part.execution === (event.execution === "provider" ? "provider" : "runtime")
    );
  return false;
}
