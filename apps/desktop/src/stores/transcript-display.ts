import { isShellCommandTool } from "@/domain/approval/approvalCommand";
import { equalChatGroupMarks, type ChatGroupMark } from "@/domain/chat/chatGroups";
import { handoffSource } from "@/domain/chat/handoff";
import { hasSenderRow, isRoutineCompletion } from "@/domain/chat/senders";
import { hasVisibleTurnWork } from "@/domain/chat/turnWorkVisibility";
import { isAskCall, isInternalWorkMessage } from "@arden-hq/protocol/views";
import type { AssistantMessage, Role, UiMessage } from "@/stores/types";

type TranscriptPhaseRole = "card" | "input" | "work" | "report" | "message";

export interface TranscriptDisplayMeta {
  groupMark: ChatGroupMark;
  role: Role;
  turnId: string | null;
  isMeta: boolean;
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
  continuityEnvelope: Extract<UiMessage, { role: "user" }>["communication"];
  questionAnswerId: string | undefined;
  agentTerminalCount: number;
}

export function transcriptDisplayMeta(message: UiMessage): TranscriptDisplayMeta {
  const prompt = message.role === "user" || message.role === "automation" ? message : undefined;
  const sender = hasSenderRow(message);
  const isMeta = isHiddenUserRow(message);
  const activity = message.role === "activity" ? message.activity : undefined;
  const hasWorkItems =
    activity?.items.some(
      (item) =>
        item.presentation !== "conversation" &&
        item.presentation !== "status" &&
        !isAskCall(item.kind)
    ) ?? false;
  const correspondence = isInternalWorkMessage(message);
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
    isMeta,
    startsTurn: prompt?.startsTurn !== false,
    hasAssistantText: message.role === "assistant" && message.content.trim().length > 0,
    hasConversationContent:
      (message.role === "user" && !isMeta && !correspondence) ||
      message.role === "automation" ||
      (message.role === "assistant" && message.content.trim().length > 0) ||
      message.role === "error" ||
      message.role === "status" ||
      (activity?.items.some((item) => item.presentation === "conversation") ?? false),
    hasTraceContent: !correspondence && (hasWorkItems || (isMeta && sender) || hasPagedToolWork),
    phaseRole,
    assistantPhase: message.role === "assistant" ? message.assistantPhase : undefined,
    userContent: userContentOf(message),
    sourceIndex: message.sourceIndex,
    sourceMessageId: message.sourceMessageId,
    isCorrespondence: correspondence,
    isArrival: !correspondence && message.role === "user" && message.communication !== undefined,
    askOnly,
    hasAutomationPrompt: message.role === "automation" && message.content.trim().length > 0,
    hasSenderRow: sender,
    continuityEnvelope:
      message.role === "user" && !correspondence ? message.communication : undefined,
    questionAnswerId: message.role === "user" ? message.questionAnswerId : undefined,
    agentTerminalCount:
      activity?.items.filter(
        (item) => isShellCommandTool(item.kind) && item.toolExecution !== "provider"
      ).length ?? 0
  };
}

export function messageChatGroupMark(
  message: UiMessage,
  {
    continues = message.role === "user" && message.continuesWork === true
  }: {
    readonly continues?: boolean;
  } = {}
): ChatGroupMark {
  return {
    turnId: message.turnId ?? null,
    at: message.turn?.startedAt ?? null,
    until:
      message.role === "assistant" && message.assistantPhase !== "commentary"
        ? (message.turn?.endedAt ?? null)
        : null,
    continues
  };
}

export function isHiddenUserRow(message: UiMessage): boolean {
  if (message.role !== "user") return false;
  return (
    isInternalWorkMessage(message) ||
    (message.isMeta === true &&
      handoffSource(message) === null &&
      message.forwardedFrom === undefined)
  );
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
  if (role === "activity" || role === "reasoning") return "work";
  if (role === "user" || role === "automation") return "input";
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
    left.isMeta === right.isMeta &&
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
  if (message.role === "automation") return `Automation: ${message.automation.name}`;
  return message.role === "user" &&
    !message.isMeta &&
    message.questionAnswerId === undefined &&
    handoffSource(message) === null &&
    !isInternalWorkMessage(message)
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
