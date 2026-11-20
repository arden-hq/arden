import { UI_ROLE } from "@/stores/types";
import { ROLE } from "@arden-hq/std/message-vocabulary";
import { continuesArdenWork } from "@/domain/chat/chatGroups";
import type { ServerEvent } from "@arden-hq/protocol";
import type { HistoryMessage, HistoryToolCall, InteractionSender } from "@arden-hq/protocol/chat";
import type { ActivityItem, UiMessage } from "@/stores/types";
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

export function rebuildTranscriptFromHistory(
  messages: ReadonlyArray<HistoryMessage>,
  options: {
    activeRunId?: string | null;
    activeTurnId?: string | null;
    isNewestPage?: boolean;
    waitingToolCallIds?: ReadonlySet<string>;
    boundaries?: ReadonlyArray<SourcePosition>;
  } = {}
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
  const apply = (event: ServerEvent): void => {
    projection = applyTranscriptOutput(projection, { ...event, replay: true }, () => target).state;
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
    const appliedAt = msg.applied_at ? Date.parse(msg.applied_at) : undefined;
    const turnId = msg.turn_id;
    const turnIdentity = { turnId };
    draft.source({ ...source, ...turnIdentity, suppressEntryMotion: true });

    if (msg.role === ROLE.assistant && msg.automation) {
      endActivity(target);
      projection.activeAssistantMessageId = null;
      const boundary: UiMessage = {
        id: `automation:${stableId}`,
        role: UI_ROLE.automation,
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
        turn: { startedAt: stampedAt, endedAt: stampedAt, durationMs: null }
      };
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
      turnOwner.turn = {
        startedAt: turnOwner.turn.startedAt,
        endedAt: stampedAt,
        durationMs: stampedAt - turnOwner.turn.startedAt
      };
    }

    if (msg.role === ROLE.user || msg.role === ROLE.interaction) {
      const startsDurableTurn = msg.turn_id === msg.message_id;
      const sender = msg.role === ROLE.interaction ? senderOf(msg) : undefined;
      const questionAnswerId =
        msg.role === ROLE.user ? msg.question_answer?.question_id : undefined;
      // The person's words always open a display turn; a row they did not
      // write opens one only when it starts its turn or draws as a handoff.
      const opensDisplayTurn =
        msg.role === ROLE.user ||
        startsDurableTurn ||
        msg.from_chat !== undefined ||
        msg.forwarded_from !== undefined ||
        msg.connection !== undefined ||
        isAgentInstruction(sender);
      if (opensDisplayTurn) {
        endActivity(target);
        projection.activeAssistantMessageId = null;
      }
      const prompt = {
        id: stableId,
        ...turnIdentity,
        ...source,
        suppressEntryMotion: true,
        ...(msg.recipe === undefined ? {} : { recipe: msg.recipe }),
        ...(msg.reply_to === undefined
          ? {}
          : {
              replyTo: msg.reply_to.map((quoted) => ({
                messageId: quoted.message_id,
                role: quoted.role,
                content: quoted.content
              }))
            }),
        ...steerPhase({ startsDurableTurn, stampedAt, appliedAt }),
        ...(startsDurableTurn ? {} : { startsTurn: false }),
        ...(msg.role !== ROLE.user || msg.images === undefined
          ? {}
          : {
              images: msg.images.map((image) => ({
                mediaType: image.media_type,
                data: image.data
              }))
            }),
        ...(sender === undefined ? {} : { sender })
      };
      target.appendMessage(
        msg.automation
          ? {
              ...prompt,
              role: UI_ROLE.automation,
              content: msg.automation.prompt,
              automation: {
                taskId: msg.automation.task_id,
                name: msg.automation.name,
                prompt: msg.automation.prompt,
                contextMode: msg.automation.context_mode
              }
            }
          : {
              ...prompt,
              role: UI_ROLE.user,
              content: msg.content,
              ...(questionAnswerId === undefined ? {} : { questionAnswerId }),
              ...(startsDurableTurn &&
              continuesArdenWork({
                question_answer: msg.question_answer,
                agent_result: msg.agent_result,
                sender
              })
                ? { continuesWork: true }
                : {}),
              ...(msg.connection === undefined ? {} : { connection: msg.connection }),
              ...(msg.forwarded_from === undefined
                ? {}
                : {
                    forwardedFrom: {
                      sessionId: msg.forwarded_from.session_id,
                      sessionRef: msg.forwarded_from.session_ref,
                      messageId: msg.forwarded_from.message_id
                    }
                  }),
              ...(msg.from_chat === undefined
                ? {}
                : {
                    fromChat: {
                      sessionId: msg.from_chat.session_id,
                      sessionRef: msg.from_chat.session_ref
                    }
                  }),
              agentResult: msg.agent_result,
              ...(msg.communication === undefined ? {} : { communication: msg.communication }),
              ...(msg.update === undefined ? {} : { update: msg.update })
            }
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
      apply({
        type: "REASONING_MESSAGE_CONTENT",
        message_id: id,
        delta: text,
        timestamp: stampedAt
      });
    };
    const appendText = (
      text: string,
      ownsStableId: boolean,
      phase?: "commentary" | "final_answer",
      sourcePartIndex?: number
    ): void => {
      if (text.trim().length === 0) return;
      textPartCount += 1;
      partSource(sourcePartIndex);
      const id = ownsStableId ? stableId : `${stableId}-text-${textPartCount}`;
      apply({ type: "TEXT_MESSAGE_END", message_id: id, content: text, timestamp: stampedAt });
      if (phase !== undefined) apply({ type: "TEXT_MESSAGE_PHASE", message_id: id, phase });
      target.mutateMessage(id, {
        turn: stampedAt ? { startedAt: stampedAt, endedAt: stampedAt, durationMs: null } : undefined
      });
    };
    const appendToolCall = (call: HistoryToolCall, sourcePartIndex?: number): void => {
      if (toolDisplay(call.name).trail === "hidden") return;
      partSource(sourcePartIndex);
      if (isTodoToolName(call.name)) {
        const todo = todoStateFromArgs(call.arguments);
        if (todo)
          apply({
            type: "todo_updated",
            run_id: options.activeRunId ?? "history",
            tool_call_id: call.id,
            items: todo.items,
            ...(todo.explanation === undefined ? {} : { explanation: todo.explanation })
          });
        return;
      }
      const execution = call.execution ?? "runtime";
      apply({
        type: "TOOL_CALL_START",
        tool_call_id: call.id,
        tool_call_name: call.name,
        execution,
        timestamp: call.started_at ?? stampedAt,
        ...(call.parent_id === undefined ? {} : { parent_id: call.parent_id }),
        ...(call.display_name === undefined ? {} : { display_name: call.display_name }),
        ...(call.display_title === undefined ? {} : { display_title: call.display_title }),
        ...(call.kind === undefined ? {} : { kind: call.kind }),
        ...(call.icon === undefined ? {} : { icon: call.icon }),
        ...(call.noun === undefined ? {} : { noun: call.noun }),
        ...(call.source === undefined ? {} : { source: call.source }),
        ...(call.presentation === undefined ? {} : { presentation: call.presentation })
      });
      apply({ type: "TOOL_CALL_ARGS", tool_call_id: call.id, execution, delta: call.arguments });
      apply({ type: "TOOL_CALL_END", tool_call_id: call.id, execution });
      const result = execution === "runtime" ? resultsById.get(call.id) : undefined;
      const resultEvent = historyCallResultEvent({ call, result });
      if (resultEvent !== undefined) {
        apply(resultEvent);
      } else if (options.waitingToolCallIds?.has(call.id) === true) {
        apply({ type: "TOOL_CALL_WAITING", tool_call_id: call.id, execution });
      }
      const itemId = execution === "provider" ? `provider:${call.id}` : call.id;
      if (sourceIndex !== undefined)
        callSources.set(itemId, { sourceIndex, sourcePartIndex, sourceMessageId });
      target.mergeActivityItem(itemId, {
        ...(msg.compact === true || result?.compact === true ? { compact: true } : {}),
        ...(call.started_at === undefined ? { startedAt: undefined } : {})
      });
    };

    const outputParts = msg.output_parts;
    if (outputParts !== undefined) {
      const toolCallsByKey = new Map(
        (msg.tool_calls ?? []).flatMap((toolCall) =>
          toolCall.execution === undefined
            ? []
            : [[`${toolCall.execution}:${toolCall.id}`, toolCall] as const]
        )
      );
      const toolCallsById = new Map<string, NonNullable<HistoryMessage["tool_calls"]>>();
      for (const toolCall of msg.tool_calls ?? []) {
        const matching = toolCallsById.get(toolCall.id) ?? [];
        toolCallsById.set(toolCall.id, [...matching, toolCall]);
      }
      const stableTextPartIndex = outputParts.findIndex((part) => part.type === "text");
      if (import.meta.env.DEV) {
        const referenced = new Set(
          outputParts.flatMap((part) =>
            part.type === "tool_call" ? [`${part.execution}:${part.tool_call_id}`] : []
          )
        );
        for (const toolCall of msg.tool_calls ?? []) {
          if (!referenced.has(`${toolCall.execution ?? "runtime"}:${toolCall.id}`)) {
            console.warn(
              `[arden] history message ${stableId} carries tool call ${toolCall.id} with no output part; it will not render`
            );
          }
        }
      }
      for (const [partIndex, part] of outputParts.entries()) {
        switch (part.type) {
          case "reasoning":
            appendReasoning(part.text, part.source_index);
            break;
          case "text":
            appendText(part.text, partIndex === stableTextPartIndex, part.phase, part.source_index);
            break;
          case "tool_call": {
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

    if (msg.reasoning_content) {
      appendReasoning(msg.reasoning_content);
    }
    if (msg.content) appendText(msg.content, true);
    if (msg.tool_calls && msg.tool_calls.length > 0) {
      for (const toolCall of msg.tool_calls.filter((call) => isTodoToolName(call.name))) {
        appendToolCall(toolCall);
      }
      for (const toolCall of msg.tool_calls.filter((call) => !isTodoToolName(call.name))) {
        appendToolCall(toolCall);
      }
    }
  });

  endActivity(target);
  const items = splitAtBoundaries(draft.items(), callSources, options.boundaries ?? []);
  if (options.activeRunId && (options.isNewestPage ?? true)) {
    reopenNewestHistoryActivity(items, options.activeTurnId ?? null);
  }

  return items;
}

export interface SourcePosition {
  readonly sourceIndex: number;
  readonly sourcePartIndex?: number | undefined;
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
  return (left.sourcePartIndex ?? -1) - (right.sourcePartIndex ?? -1);
}

function isBetween(row: SourcePosition, after: SourcePosition, before: SourcePosition): boolean {
  return comparePositions(after, row) < 0 && comparePositions(row, before) < 0;
}

/** The sender fields of an `interaction` row, without the row around them. */
function senderOf(
  row: Extract<HistoryMessage, { role: typeof ROLE.interaction }>
): InteractionSender {
  const parties = {
    from: row.from,
    ...(row.to === undefined ? {} : { to: row.to }),
    ...(row.preview === undefined ? {} : { preview: row.preview }),
    ...(row.caused_by === undefined ? {} : { caused_by: row.caused_by })
  };
  return row.kind === "completion"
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
    return { turn: { startedAt: stampedAt, endedAt: stampedAt, durationMs: null } };
  const startedAt = appliedAt ?? stampedAt;
  return startedAt ? { turn: { startedAt, endedAt: null, durationMs: null } } : {};
}
