import { UI_ROLE } from "@/stores/message-types";
import { compareOptionalIndex } from "@/lib/compareOptionalIndex";
import { ROLE } from "@arden-hq/std/message-vocabulary";
import { continuesArdenWork } from "@/domain/chat/chatGroups";
import type { ChatEventFrame, ChatProjectionEvent } from "@arden-hq/protocol";
import {
  AGENT_RESULT_ROW,
  AUTOMATION_ROW,
  COMMUNICATION_ROW,
  CONNECTION_ROW,
  FORWARDED_FROM,
  FROM_CHAT,
  messageEnd,
  QUESTION_ANSWER_ROW,
  REASONING_ROW,
  STEER_STAMP,
  TEXT_PHASE,
  TOOL_CALL_STARTED,
  UPDATE_ROW,
  type FromChat,
  type HistoryMessage,
  type HistoryToolCall,
  type InteractionSender,
  type OutputTextPhase
} from "@arden-hq/protocol/chat";
import { TODO_EXPLANATION, TODO_STATUS } from "@arden-hq/protocol/sessions/todos";
import type { ActivityItem } from "@/stores/activity-types";
import type { UiMessage } from "@/stores/message-types";
import { createTranscriptTarget } from "@/stores/transcript-target";
import { applyTranscriptOutput } from "@/stores/transcript-output";
import { createInitialTranscriptProjectionState } from "@/stores/transcript-projection-types";
import {
  activityGroupId,
  endActivity,
  isTodoToolName,
  reopenNewestHistoryActivity,
  todoStateFromArgs
} from "@/stores/transcript-projection-helpers";
import { historyCallResultEvent } from "@/stores/transcript-ui-event";
import { isAgentInstruction } from "@arden-hq/protocol/views";
import { toolDisplay } from "@/domain/tool-display";
import { turnMeta } from "@/stores/turn-meta";
import { automationRow, userRow } from "@/stores/ui-message";
import { TOOL_DISPLAY_TRAIL } from "@/lib/protocolValues/tools";
import {
  HISTORY_ASSISTANT_OUTPUT_PART_TYPE,
  HISTORY_TOOL_CALL_EXECUTION
} from "@/lib/protocolValues/chat";
import { INTERACTION_KIND } from "@arden-hq/std/message-vocabulary";

export function rebuildTranscriptFromHistory(
  messages: ReadonlyArray<HistoryMessage>,
  options: {
    activeRunId: string | null;
    activeTurnId: string | null;
    isNewestPage: boolean;
    waitingToolCallIds: ReadonlySet<string>;
    boundaries: ReadonlyArray<SourcePosition>;
  }
): UiMessage[] {
  const callSources = new Map<string, CallSource>();
  const resultsById = new Map<string, Extract<HistoryMessage, { role: typeof ROLE.tool }>>();
  for (const message of messages) {
    if (message.role === ROLE.tool && message.tool_call_id)
      resultsById.set(message.tool_call_id, message);
  }

  const draft = createTranscriptTarget();
  const target = draft.target;
  let projection = createInitialTranscriptProjectionState();
  let frame: ChatEventFrame = { session_id: "", seq: 0, timestamp: 0, replay: true };
  const apply = (event: ChatProjectionEvent): void => {
    projection = applyTranscriptOutput(projection, { ...event, ...frame }, () => target).state;
  };
  let turnOwner: UiMessage | null = null;

  messages.forEach((msg) => {
    const sourceIndex = msg.seq;
    const sourceMessageId = msg.message_id;
    const source = {
      ...(sourceIndex === undefined ? {} : { sourceIndex }),
      sourceMessageId
    };
    const stableId = msg.message_id;
    const stampedAt = msg.created_at ? Date.parse(msg.created_at) : 0;
    const appliedAt =
      msg.applied.kind === STEER_STAMP.stamped ? Date.parse(msg.applied.at) : undefined;
    frame = { session_id: "", seq: msg.seq, timestamp: stampedAt, replay: true };
    const turnId = msg.turn_id;
    const turnIdentity = { turnId };
    const replyTo =
      msg.reply_to.length === 0
        ? undefined
        : msg.reply_to.map((quoted) => ({
            messageId: quoted.message_id,
            role: quoted.role,
            content: quoted.content
          }));
    draft.source({ ...source, ...turnIdentity, suppressEntryMotion: true });

    if (msg.role === ROLE.assistant && msg.automation.kind === AUTOMATION_ROW.automation) {
      endActivity(target);
      projection.activeAssistantMessageId = null;
      const boundary = automationRow({
        id: `automation:${stableId}`,
        ...turnIdentity,
        ...source,
        suppressEntryMotion: true,
        content: msg.automation.prompt,
        automation: {
          taskId: msg.automation.task_id,
          name: msg.automation.name,
          prompt: msg.automation.prompt,
          contextMode: msg.automation.context_mode
        },
        turn: turnMeta({ startedAt: stampedAt, endedAt: stampedAt, durationMs: null })
      });
      target.appendMessage(boundary);
      turnOwner = stampedAt ? (target.messages.get(boundary.id) ?? null) : null;
    }

    if (
      msg.role !== ROLE.user &&
      msg.role !== ROLE.interaction &&
      turnOwner?.turn &&
      turnOwner.turnId === turnId &&
      stampedAt > turnOwner.turn.startedAt
    ) {
      turnOwner.turn = turnMeta({
        startedAt: turnOwner.turn.startedAt,
        endedAt: stampedAt,
        durationMs: stampedAt - turnOwner.turn.startedAt
      });
    }

    if (msg.role === ROLE.user || msg.role === ROLE.interaction) {
      const startsDurableTurn = msg.turn_id === msg.message_id;
      const sender = msg.role === ROLE.interaction ? senderOf(msg) : null;
      const questionAnswerId =
        msg.role === ROLE.user && msg.question_answer.kind === QUESTION_ANSWER_ROW.answer
          ? msg.question_answer.question_id
          : null;
      const forwarded =
        msg.forwarded_from.kind === FORWARDED_FROM.forwarded ? msg.forwarded_from : null;
      const handedOver = msg.role === ROLE.interaction ? handedOverOf(msg.from_chat) : null;
      const reported =
        msg.role === ROLE.interaction && msg.agent_result.kind === AGENT_RESULT_ROW.report
          ? msg.agent_result.result
          : null;
      const answeredConnection =
        msg.role === ROLE.interaction && msg.connection.kind === CONNECTION_ROW.answered
          ? msg.connection.arrival
          : null;
      const handedRef = handedOver === null ? undefined : handedOver.session_ref;
      const opensDisplayTurn =
        msg.role === ROLE.user ||
        startsDurableTurn ||
        handedOver !== null ||
        forwarded !== null ||
        answeredConnection !== null ||
        isAgentInstruction(sender ?? undefined, handedRef);
      if (opensDisplayTurn) {
        endActivity(target);
        projection.activeAssistantMessageId = null;
      }
      const prompt = {
        id: stableId,
        ...turnIdentity,
        ...source,
        suppressEntryMotion: true,
        replyTo: replyTo ?? null,
        ...steerPhase({ startsDurableTurn, stampedAt, appliedAt }),
        startsTurn: startsDurableTurn,
        images:
          msg.role === ROLE.user
            ? msg.images.map((image) => ({
                mediaType: image.media_type,
                data: image.data
              }))
            : [],
        sender
      };
      const interactionAutomation =
        msg.role === ROLE.interaction && msg.automation.kind === AUTOMATION_ROW.automation
          ? msg.automation
          : null;
      target.appendMessage(
        interactionAutomation !== null
          ? automationRow({
              ...prompt,
              content: interactionAutomation.prompt,
              automation: {
                taskId: interactionAutomation.task_id,
                name: interactionAutomation.name,
                prompt: interactionAutomation.prompt,
                contextMode: interactionAutomation.context_mode
              }
            })
          : userRow({
              ...prompt,
              content: msg.content,
              questionAnswerId,
              continuesWork:
                startsDurableTurn &&
                continuesArdenWork({
                  question_answer: questionAnswerId ?? undefined,
                  agent_result: reported ?? undefined,
                  sender
                }),
              connection: answeredConnection,
              forwardedFrom:
                forwarded === null
                  ? null
                  : {
                      sessionId: forwarded.session_id,
                      sessionRef: forwarded.session_ref,
                      messageId: forwarded.message_id
                    },
              fromChat:
                handedOver === null
                  ? null
                  : {
                      sessionId: handedOver.session_id,
                      sessionRef: handedOver.session_ref
                    },
              agentResult: reported,
              communication:
                msg.role === ROLE.interaction && msg.communication.kind === COMMUNICATION_ROW.letter
                  ? msg.communication.envelope
                  : null,
              update:
                msg.role === ROLE.interaction && msg.update.kind === UPDATE_ROW.update
                  ? msg.update.update
                  : null
            })
      );
      if (startsDurableTurn) turnOwner = stampedAt ? (target.messages.get(stableId) ?? null) : null;
      return;
    }

    if (msg.role === ROLE.tool) return;

    let reasoningPartCount = 0;
    let textPartCount = 0;

    const partSource = (sourcePartIndex: number | undefined): void => {
      draft.source({
        ...source,
        ...turnIdentity,
        suppressEntryMotion: true,
        ...(sourcePartIndex === undefined ? {} : { sourcePartIndex })
      });
    };
    const appendReasoning = (text: string, sourcePartIndex?: number): void => {
      if (text.trim().length === 0) return;
      reasoningPartCount += 1;
      partSource(sourcePartIndex);
      const id =
        reasoningPartCount === 1
          ? `${stableId}-reasoning`
          : `${stableId}-reasoning-${reasoningPartCount}`;
      apply({ type: "REASONING_MESSAGE_CONTENT", message_id: id, delta: text });
    };
    const appendText = (
      text: string,
      ownsStableId: boolean,
      phase?: OutputTextPhase,
      sourcePartIndex?: number
    ): void => {
      if (text.trim().length === 0) return;
      textPartCount += 1;
      partSource(sourcePartIndex);
      const id = ownsStableId ? stableId : `${stableId}-text-${textPartCount}`;
      const quoted = ownsStableId ? replyTo : undefined;
      apply({ type: "TEXT_MESSAGE_END", message_id: id, ...messageEnd(text) });
      if (phase !== undefined && phase !== TEXT_PHASE.unmarked)
        apply({ type: "TEXT_MESSAGE_PHASE", message_id: id, phase });
      target.mutateMessage(id, {
        turn: stampedAt
          ? turnMeta({ startedAt: stampedAt, endedAt: stampedAt, durationMs: null })
          : null,
        ...(quoted === undefined ? {} : { replyTo: quoted })
      });
    };
    const appendToolCall = (call: HistoryToolCall, sourcePartIndex?: number): void => {
      if (toolDisplay(call.name).trail === TOOL_DISPLAY_TRAIL.hidden) return;
      partSource(sourcePartIndex);
      if (isTodoToolName(call.name)) {
        const todo = todoStateFromArgs(call.arguments);
        if (todo)
          apply({
            type: "todo_updated",
            run_id: options.activeRunId ?? "history",
            tool_call_id: call.id,
            items: todo.items.flatMap((item) =>
              item.status === TODO_STATUS.cancelled
                ? []
                : [{ id: "", content: item.content, status: item.status }]
            ),
            explanation:
              todo.explanation === null
                ? { kind: TODO_EXPLANATION.none }
                : { kind: TODO_EXPLANATION.given, text: todo.explanation }
          });
        return;
      }
      const execution = call.execution;
      const startedAt = call.started.kind === TOOL_CALL_STARTED.at ? call.started.at : stampedAt;
      frame = { ...frame, timestamp: startedAt };
      apply({
        type: "TOOL_CALL_START",
        tool_call_id: call.id,
        tool_call_name: call.name,
        execution,
        parent: call.parent,
        display_name: call.display_name,
        title: call.title,
        kind: call.kind,
        icon: call.icon,
        noun: call.noun,
        source: call.source,
        presentation: call.presentation
      });
      frame = { ...frame, timestamp: stampedAt };
      apply({ type: "TOOL_CALL_ARGS", tool_call_id: call.id, execution, delta: call.arguments });
      apply({ type: "TOOL_CALL_END", tool_call_id: call.id, execution });
      const result =
        execution === HISTORY_TOOL_CALL_EXECUTION.runtime
          ? (resultsById.get(call.id) ?? null)
          : null;
      const resultEvent = historyCallResultEvent({ call, result, frame });
      if (resultEvent !== undefined) {
        apply(resultEvent);
      } else if (options.waitingToolCallIds.has(call.id)) {
        apply({ type: "TOOL_CALL_WAITING", tool_call_id: call.id, execution });
      }
      const itemId =
        execution === HISTORY_TOOL_CALL_EXECUTION.provider ? `provider:${call.id}` : call.id;
      if (sourceIndex !== undefined)
        callSources.set(itemId, {
          sourceIndex,
          sourcePartIndex: sourcePartIndex ?? null,
          sourceMessageId
        });
      target.mergeActivityItem(itemId, {
        ...(msg.compact || result?.compact === true ? { compact: true } : {}),
        ...(call.started.kind === TOOL_CALL_STARTED.unrecorded ? { startedAt: null } : {})
      });
    };

    if (msg.role !== ROLE.assistant) return;
    const outputParts = msg.output_parts;
    if (outputParts.length > 0) {
      const toolCallsByKey = new Map(
        msg.tool_calls.flatMap((toolCall) => [
          [`${toolCall.execution}:${toolCall.id}`, toolCall] as const
        ])
      );
      const toolCallsById = new Map<string, HistoryToolCall[]>();
      for (const toolCall of msg.tool_calls) {
        const matching = toolCallsById.get(toolCall.id) ?? [];
        toolCallsById.set(toolCall.id, [...matching, toolCall]);
      }
      const stableTextPartIndex = outputParts.findIndex(
        (part) => part.type === HISTORY_ASSISTANT_OUTPUT_PART_TYPE.text
      );
      if (import.meta.env.DEV) {
        const referenced = new Set(
          outputParts.flatMap((part) =>
            part.type === HISTORY_ASSISTANT_OUTPUT_PART_TYPE.toolCall
              ? [`${part.execution}:${part.tool_call_id}`]
              : []
          )
        );
        for (const toolCall of msg.tool_calls) {
          if (!referenced.has(`${toolCall.execution}:${toolCall.id}`)) {
            console.warn(
              `[arden] history message ${stableId} carries tool call ${toolCall.id} with no output part; it will not render`
            );
          }
        }
      }
      for (const [partIndex, part] of outputParts.entries()) {
        switch (part.type) {
          case HISTORY_ASSISTANT_OUTPUT_PART_TYPE.reasoning:
            appendReasoning(part.text, part.source_index);
            break;
          case HISTORY_ASSISTANT_OUTPUT_PART_TYPE.text:
            appendText(part.text, partIndex === stableTextPartIndex, part.phase, part.source_index);
            break;
          case HISTORY_ASSISTANT_OUTPUT_PART_TYPE.toolCall: {
            const sameIdCalls = toolCallsById.get(part.tool_call_id) ?? [];
            const toolCall =
              toolCallsByKey.get(`${part.execution}:${part.tool_call_id}`) ??
              (sameIdCalls.length === 1 ? sameIdCalls[0] : undefined);
            if (toolCall) appendToolCall(toolCall, part.source_index);
            break;
          }
        }
      }
      return;
    }

    if (msg.reasoning.kind === REASONING_ROW.reasoned) {
      appendReasoning(msg.reasoning.text);
    }
    if (msg.content) appendText(msg.content, true);
    if (msg.tool_calls.length > 0) {
      for (const toolCall of msg.tool_calls.filter((call) => isTodoToolName(call.name))) {
        appendToolCall(toolCall);
      }
      for (const toolCall of msg.tool_calls.filter((call) => !isTodoToolName(call.name))) {
        appendToolCall(toolCall);
      }
    }
  });

  endActivity(target);
  const items = splitAtBoundaries(draft.items(), callSources, options.boundaries);
  if (options.activeRunId && options.isNewestPage) {
    reopenNewestHistoryActivity(items, options.activeTurnId);
  }

  return items;
}

export interface SourcePosition {
  readonly sourceIndex: number;
  readonly sourcePartIndex: number | null;
}

interface CallSource extends SourcePosition {
  readonly sourceMessageId: string;
}

function splitAtBoundaries(
  items: UiMessage[],
  callSources: ReadonlyMap<string, CallSource>,
  boundaries: ReadonlyArray<SourcePosition>
): UiMessage[] {
  if (boundaries.length === 0) return items;
  return items.flatMap((message) => {
    if (message.role !== UI_ROLE.activity) return [message];
    const groups: { source: CallSource | undefined; items: ActivityItem[] }[] = [];
    let last: SourcePosition | undefined;
    for (const item of message.activity.items) {
      const source = item.parentToolId ? undefined : callSources.get(item.id);
      const current = groups.at(-1);
      const crosses =
        source !== undefined &&
        last !== undefined &&
        boundaries.some((row) => isBetween(row, last as SourcePosition, source));
      if (current === undefined || crosses) groups.push({ source, items: [item] });
      else current.items.push(item);
      if (source !== undefined) last = source;
    }
    return groups.map((group, index): UiMessage => {
      const activity = { ...message.activity, items: group.items };
      const first = group.items[0];
      if (index === 0 || group.source === undefined || first === undefined)
        return { ...message, activity };
      return {
        ...message,
        id: activityGroupId(first.id),
        sourceIndex: group.source.sourceIndex,
        sourcePartIndex: group.source.sourcePartIndex,
        sourceMessageId: group.source.sourceMessageId,
        activity
      };
    });
  });
}

function comparePositions(left: SourcePosition, right: SourcePosition): number {
  if (left.sourceIndex !== right.sourceIndex) return left.sourceIndex - right.sourceIndex;
  return compareOptionalIndex(left.sourcePartIndex, right.sourcePartIndex);
}

function isBetween(row: SourcePosition, after: SourcePosition, before: SourcePosition): boolean {
  return comparePositions(after, row) < 0 && comparePositions(row, before) < 0;
}

function handedOverOf(
  fromChat: FromChat
): { readonly session_id: string; readonly session_ref: string } | null {
  return fromChat.kind === FROM_CHAT.handedOver ? fromChat : null;
}

function senderOf(
  row: Extract<HistoryMessage, { role: typeof ROLE.interaction }>
): InteractionSender {
  const parties = {
    from: row.from,
    to: row.to,
    preview: row.preview,
    caused_by: row.caused_by
  };
  return row.kind === INTERACTION_KIND.completion
    ? { ...parties, kind: row.kind, outcome: row.outcome }
    : { ...parties, kind: row.kind };
}

function steerPhase({
  startsDurableTurn,
  stampedAt,
  appliedAt
}: {
  startsDurableTurn: boolean;
  stampedAt: number;
  appliedAt: number | undefined;
}) {
  if (startsDurableTurn)
    return { turn: turnMeta({ startedAt: stampedAt, endedAt: stampedAt, durationMs: null }) };
  const startedAt = appliedAt ?? stampedAt;
  return startedAt ? { turn: turnMeta({ startedAt, endedAt: null, durationMs: null }) } : {};
}
