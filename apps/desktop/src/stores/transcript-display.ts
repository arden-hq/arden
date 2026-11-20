import { UI_ROLE } from "@/stores/types";
import { isShellCommandTool } from "@/domain/approval/approvalCommand";
import { equalChatGroupMarks, type ChatGroupMark } from "@/domain/chat/chatGroups";
import { handoffSource } from "@/domain/chat/handoff";
import {
  hasSenderRow,
  isInternalWork,
  isRoutineCompletion,
  senderDrawsRow
} from "@/domain/chat/senders";
import { hasVisibleTurnWork } from "@/domain/chat/turnWorkVisibility";
import { isAskCall } from "@arden-hq/protocol/views";
import type { AssistantMessage, Role, UiMessage, UiMessageOf } from "@/stores/types";

type TranscriptPhaseRole = "card" | "input" | "work" | "report" | "message";

export interface TranscriptDisplayMeta {
  groupMark: ChatGroupMark;
  role: Role;
  turnId: string | null;
  /** A prompt row that draws nothing (see `isHiddenUserRow`). */
  hiddenPrompt: boolean;
  startsTurn: boolean;
  hasAssistantText: boolean;
  hasConversationContent: boolean;
  hasTraceContent: boolean;
  phaseRole: TranscriptPhaseRole;
  assistantPhase?: AssistantMessage["assistantPhase"] | undefined;
  userContent: string | null;
  sourceIndex?: number | undefined;
  sourceMessageId?: string | undefined;
  isCorrespondence: boolean;
  isArrival: boolean;
  askOnly: boolean;
  hasAutomationPrompt: boolean;
  hasSenderRow: boolean;
  continuityEnvelope: Extract<UiMessage, { role: typeof UI_ROLE.user }>["communication"];
  questionAnswerId: string | undefined;
  agentTerminalCount: number;
}

export function transcriptDisplayMeta(message: UiMessage): TranscriptDisplayMeta {
  const prompt =
    message.role === UI_ROLE.user || message.role === UI_ROLE.automation ? message : undefined;
  const sender = hasSenderRow(message);
  const hiddenPrompt = isHiddenUserRow(message);
  const activity = message.role === UI_ROLE.activity ? message.activity : undefined;
  const hasWorkItems =
    activity?.items.some(
      (item) =>
        item.presentation !== "conversation" &&
        item.presentation !== "status" &&
        !isAskCall(item.kind)
    ) ?? false;
  const correspondence = isInternalWork(message);
  const askOnly =
    activity !== undefined &&
    activity.items.length > 0 &&
    activity.items.every((item) => isAskCall(item.kind));
  const hasPagedToolWork =
    message.id === message.turnId && hasVisibleTurnWork({ turn: message.turn });
  const phaseRole = phaseRoleOf(message.role, {
    askOnly,
    correspondence,
    report: prompt?.startsTurn === false && isRoutineCompletion(message)
  });
  return {
    groupMark: messageChatGroupMark(message),
    role: message.role,
    turnId: message.turnId ?? null,
    hiddenPrompt,
    startsTurn: prompt?.startsTurn !== false,
    hasAssistantText: message.role === UI_ROLE.assistant && message.content.trim().length > 0,
    hasConversationContent:
      (message.role === UI_ROLE.user && !hiddenPrompt && !correspondence) ||
      message.role === UI_ROLE.automation ||
      (message.role === UI_ROLE.assistant && message.content.trim().length > 0) ||
      message.role === UI_ROLE.error ||
      message.role === UI_ROLE.status ||
      (activity?.items.some((item) => item.presentation === "conversation") ?? false),
    hasTraceContent:
      !correspondence && (hasWorkItems || (hiddenPrompt && sender) || hasPagedToolWork),
    phaseRole,
    assistantPhase: message.role === UI_ROLE.assistant ? message.assistantPhase : undefined,
    userContent: userContentOf(message),
    sourceIndex: message.sourceIndex,
    sourceMessageId: message.sourceMessageId,
    isCorrespondence: correspondence,
    isArrival:
      !correspondence && message.role === UI_ROLE.user && message.communication !== undefined,
    askOnly,
    hasAutomationPrompt: message.role === UI_ROLE.automation && message.content.trim().length > 0,
    hasSenderRow: sender,
    continuityEnvelope:
      message.role === UI_ROLE.user && !correspondence ? message.communication : undefined,
    questionAnswerId: message.role === UI_ROLE.user ? steeredAnswerId(message) : undefined,
    agentTerminalCount:
      activity?.items.filter(
        (item) => isShellCommandTool(item.kind) && item.toolExecution !== "provider"
      ).length ?? 0
  };
}

export function messageChatGroupMark(
  message: UiMessage,
  {
    continues = message.role === UI_ROLE.user && message.continuesWork === true
  }: {
    readonly continues?: boolean;
  } = {}
): ChatGroupMark {
  return {
    turnId: message.turnId ?? null,
    at: message.turn?.startedAt ?? null,
    until:
      message.role === UI_ROLE.assistant && message.assistantPhase !== "commentary"
        ? (message.turn?.endedAt ?? null)
        : null,
    continues
  };
}

/** A prompt row that draws nothing in the chat: one that brings nothing to
 *  draw, or work input kept for the main agent. */
export function isHiddenUserRow(message: UiMessage): boolean {
  return message.role === UI_ROLE.user && (isInternalWork(message) || bringsNothingToDraw(message));
}

/** A prompt row with nothing of its own to draw: a notice (a letter or an
 *  update), a turn's stand-in, an answer that opened its own turn, or a row the
 *  person did not write whose payload and sender have no row. The person's own
 *  words always draw. */
export function bringsNothingToDraw(message: UiMessageOf<typeof UI_ROLE.user>): boolean {
  if (message.communication !== undefined || message.update !== undefined) return true;
  const sender = message.sender;
  if (sender === undefined)
    return (
      message.turnShell === true ||
      (message.questionAnswerId !== undefined && steeredAnswerId(message) === undefined)
    );
  return !(
    message.agentResult !== undefined ||
    message.fromChat !== undefined ||
    message.forwardedFrom !== undefined ||
    message.connection !== undefined ||
    senderDrawsRow(sender)
  );
}

/** The question an answer taken into a running turn settles: it draws as that
 *  question's answered card. */
export function steeredAnswerId(message: UiMessageOf<typeof UI_ROLE.user>): string | undefined {
  return message.startsTurn === false ? message.questionAnswerId : undefined;
}

function phaseRoleOf(
  role: Role,
  {
    askOnly,
    correspondence,
    report
  }: { askOnly: boolean; correspondence: boolean; report: boolean }
): TranscriptPhaseRole {
  if (correspondence || askOnly) return "card";
  if (report) return "report";
  if (role === UI_ROLE.activity || role === UI_ROLE.reasoning) return "work";
  if (role === UI_ROLE.user || role === UI_ROLE.automation) return "input";
  return "message";
}

function sameTranscriptDisplayMeta(
  left: TranscriptDisplayMeta | undefined,
  right: TranscriptDisplayMeta
): boolean {
  return Boolean(
    left &&
    equalChatGroupMarks(left.groupMark, right.groupMark) &&
    left.role === right.role &&
    left.turnId === right.turnId &&
    left.hiddenPrompt === right.hiddenPrompt &&
    left.startsTurn === right.startsTurn &&
    left.hasAssistantText === right.hasAssistantText &&
    left.hasConversationContent === right.hasConversationContent &&
    left.hasTraceContent === right.hasTraceContent &&
    left.phaseRole === right.phaseRole &&
    left.assistantPhase === right.assistantPhase &&
    left.userContent === right.userContent &&
    left.sourceIndex === right.sourceIndex &&
    left.sourceMessageId === right.sourceMessageId &&
    left.isCorrespondence === right.isCorrespondence &&
    left.isArrival === right.isArrival &&
    left.askOnly === right.askOnly &&
    left.hasAutomationPrompt === right.hasAutomationPrompt &&
    left.hasSenderRow === right.hasSenderRow &&
    left.continuityEnvelope === right.continuityEnvelope &&
    left.questionAnswerId === right.questionAnswerId &&
    left.agentTerminalCount === right.agentTerminalCount
  );
}

export function buildTranscriptDisplay(
  messages: ReadonlyMap<string, UiMessage>
): Map<string, TranscriptDisplayMeta> {
  const display = new Map<string, TranscriptDisplayMeta>();
  for (const [id, message] of messages) display.set(id, transcriptDisplayMeta(message));
  return display;
}

export function withTranscriptDisplayRows(
  display: Map<string, TranscriptDisplayMeta>,
  rows: Iterable<UiMessage>
): Map<string, TranscriptDisplayMeta> {
  let next = display;
  for (const message of rows) {
    const meta = transcriptDisplayMeta(message);
    if (sameTranscriptDisplayMeta(next.get(message.id), meta)) continue;
    if (next === display) next = new Map(display);
    next.set(message.id, meta);
  }
  return next;
}

export function createTurnDisplaySelector(ids: readonly string[]) {
  const rows = new Map<string, UiMessage>();
  let display = new Map<string, TranscriptDisplayMeta>();
  return (messages: ReadonlyMap<string, UiMessage>): ReadonlyMap<string, TranscriptDisplayMeta> => {
    let next = display;
    for (const id of ids) {
      const message = messages.get(id);
      if (rows.get(id) === message) continue;
      if (message === undefined) {
        rows.delete(id);
        if (next === display) next = new Map(display);
        next.delete(id);
        continue;
      }
      rows.set(id, message);
      const meta = transcriptDisplayMeta(message);
      if (sameTranscriptDisplayMeta(display.get(id), meta)) continue;
      if (next === display) next = new Map(display);
      next.set(id, meta);
    }
    display = next;
    return display;
  };
}

function userContentOf(message: UiMessage): string | null {
  if (message.role === UI_ROLE.automation) return `Automation: ${message.automation.name}`;
  return message.role === UI_ROLE.user &&
    !isHiddenUserRow(message) &&
    message.questionAnswerId === undefined &&
    handoffSource(message) === null &&
    !isInternalWork(message)
    ? message.content.trim()
    : null;
}

const workTurns = new WeakMap<
  readonly string[],
  {
    readonly display: ReadonlyMap<string, TranscriptDisplayMeta>;
    readonly found: ReadonlySet<string>;
  }
>();
export function turnsContinuingWork(
  order: readonly string[],
  display: ReadonlyMap<string, TranscriptDisplayMeta>
): ReadonlySet<string> {
  const known = workTurns.get(order);
  if (known?.display === display) return known.found;
  const found = new Set<string>();
  for (const id of order) {
    const row = display.get(id);
    if (row?.groupMark.continues === true && row.turnId) found.add(row.turnId);
  }
  workTurns.set(order, { display, found });
  return found;
}
