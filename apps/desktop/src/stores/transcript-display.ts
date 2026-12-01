import { TOOL_DISPLAY_CARD } from "@arden-hq/protocol/tools";
import { isAskCall } from "@arden-hq/protocol/views";
import { isCodeMode } from "@/domain/activity/agent";
import { doneActionOf } from "@/domain/approval/doneAction";
import { equalChatGroupMarks, type ChatGroupMark } from "@/domain/chat/chatGroups";
import { handoffSource } from "@/domain/chat/handoff";
import {
  hasSenderRow,
  isInternalWork,
  isRoutineCompletion,
  senderDrawsRow
} from "@/domain/chat/senders";
import { hasVisibleTurnWork } from "@/domain/chat/turnWorkVisibility";
import { toolDisplay } from "@/domain/tool-display";
import { ACTIVITY_ITEM_PRESENTATION, type ActivityItem } from "@/stores/activity-types";
import {
  UI_ROLE,
  type AssistantMessage,
  type Role,
  type UiMessage,
  type UiMessageOf
} from "@/stores/message-types";

type TranscriptPhaseRole = "card" | "input" | "work" | "report" | "message";

export interface TranscriptDisplayMeta {
  groupMark: ChatGroupMark;
  role: Role;
  turnId: string | null;
  hiddenPrompt: boolean;
  startsTurn: boolean;
  hasAssistantText: boolean;
  hasConversationContent: boolean;
  hasTraceContent: boolean;
  hasPagedWork: boolean;
  phaseRole: TranscriptPhaseRole;
  assistantPhase: AssistantMessage["assistantPhase"] | null;
  userContent: string | null;
  sourceIndex: number | null;
  sourceMessageId: string | null;
  isCorrespondence: boolean;
  isArrival: boolean;
  askOnly: boolean;
  hasAutomationPrompt: boolean;
  hasSenderRow: boolean;
  continuityEnvelope: Extract<UiMessage, { role: typeof UI_ROLE.user }>["communication"];
  questionAnswerId: string | null;
  agentTerminalCount: number;
}

function rendersInlineActivity(item: ActivityItem): boolean {
  if (item.presentation === ACTIVITY_ITEM_PRESENTATION.status) return false;
  return (
    doneActionOf(item) !== null ||
    (item.error === true && item.result == null) ||
    isCodeMode(item) ||
    item.capabilityProposal !== null ||
    item.navigationRequest !== null
  );
}

function bringsNothingToDraw(message: UiMessageOf<typeof UI_ROLE.user>): boolean {
  if (message.communication !== null || message.update !== null) return true;
  if (message.sender === null)
    return (
      message.turnShell || (message.questionAnswerId !== null && steeredAnswerId(message) === null)
    );
  return !(
    message.agentResult !== null ||
    message.fromChat !== null ||
    message.forwardedFrom !== null ||
    message.connection !== null ||
    senderDrawsRow(message.sender)
  );
}

export const isHiddenUserRow = (message: UiMessage): boolean =>
  message.role === UI_ROLE.user && (isInternalWork(message) || bringsNothingToDraw(message));

export const steeredAnswerId = (message: UiMessageOf<typeof UI_ROLE.user>): string | null =>
  message.startsTurn === false ? message.questionAnswerId : null;

export const messageChatGroupMark = (
  message: UiMessage,
  continues: boolean = message.role === UI_ROLE.user && message.continuesWork === true
): ChatGroupMark => ({
  runId: null,
  turnId: message.turnId ?? null,
  at: message.turn?.startedAt ?? null,
  until:
    message.role === UI_ROLE.assistant && message.assistantPhase !== "commentary"
      ? (message.turn?.endedAt ?? null)
      : null,
  continues
});

export function transcriptDisplayMeta(message: UiMessage): TranscriptDisplayMeta {
  const prompt =
    message.role === UI_ROLE.user || message.role === UI_ROLE.automation ? message : undefined;
  const hasSender = hasSenderRow(message);
  const hiddenPrompt = isHiddenUserRow(message);
  const items = message.role === UI_ROLE.activity ? message.activity.items : undefined;
  const hasWorkItems =
    items?.some(
      (item) =>
        item.presentation !== ACTIVITY_ITEM_PRESENTATION.conversation &&
        item.presentation !== ACTIVITY_ITEM_PRESENTATION.status &&
        !isAskCall(item.kind)
    ) ?? false;
  const correspondence = isInternalWork(message);
  const askOnly =
    items !== undefined && items.length > 0 && items.every((item) => isAskCall(item.kind));
  const hasPagedWork =
    !correspondence && message.id === message.turnId && hasVisibleTurnWork({ turn: message.turn });
  const hasInlineActivity = items?.some(rendersInlineActivity) ?? false;
  let phaseRole: TranscriptPhaseRole = "message";
  if (correspondence || askOnly) phaseRole = "card";
  else if (prompt?.startsTurn === false && isRoutineCompletion(message)) phaseRole = "report";
  else if (message.role === UI_ROLE.activity || message.role === UI_ROLE.reasoning)
    phaseRole = "work";
  else if (message.role === UI_ROLE.user || message.role === UI_ROLE.automation)
    phaseRole = "input";

  let userContent: string | null = null;
  if (message.role === UI_ROLE.automation) userContent = `Automation: ${message.automation.name}`;
  else if (
    message.role === UI_ROLE.user &&
    !hiddenPrompt &&
    message.questionAnswerId === null &&
    handoffSource(message) === null &&
    !correspondence
  )
    userContent = message.content.trim();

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
      hasInlineActivity,
    hasTraceContent: !correspondence && (hasWorkItems || hasPagedWork),
    hasPagedWork,
    phaseRole,
    assistantPhase: message.role === UI_ROLE.assistant ? message.assistantPhase : null,
    userContent,
    sourceIndex: message.sourceIndex,
    sourceMessageId: message.sourceMessageId,
    isCorrespondence: correspondence,
    isArrival: !correspondence && message.role === UI_ROLE.user && message.communication !== null,
    askOnly,
    hasAutomationPrompt: message.role === UI_ROLE.automation && message.content.trim().length > 0,
    hasSenderRow: hasSender,
    continuityEnvelope:
      message.role === UI_ROLE.user && !correspondence ? message.communication : null,
    questionAnswerId: message.role === UI_ROLE.user ? steeredAnswerId(message) : null,
    agentTerminalCount:
      items?.filter(
        (item) =>
          toolDisplay(item.kind).card === TOOL_DISPLAY_CARD.command &&
          item.toolExecution !== "provider"
      ).length ?? 0
  };
}

function sameDisplayMeta(
  left: TranscriptDisplayMeta | undefined,
  right: TranscriptDisplayMeta
): boolean {
  if (!left || !equalChatGroupMarks(left.groupMark, right.groupMark)) return false;
  for (const key of Object.keys(right) as Array<keyof TranscriptDisplayMeta>) {
    if (key !== "groupMark" && left[key] !== right[key]) return false;
  }
  return true;
}

export const buildTranscriptDisplay = (
  messages: ReadonlyMap<string, UiMessage>
): Map<string, TranscriptDisplayMeta> =>
  new Map([...messages].map(([id, message]) => [id, transcriptDisplayMeta(message)] as const));

export function withTranscriptDisplayRows(
  display: Map<string, TranscriptDisplayMeta>,
  rows: Iterable<UiMessage>
): Map<string, TranscriptDisplayMeta> {
  let next = display;
  for (const message of rows) {
    const meta = transcriptDisplayMeta(message);
    if (sameDisplayMeta(next.get(message.id), meta)) continue;
    if (next === display) next = new Map(display);
    next.set(message.id, meta);
  }
  return next;
}

export function createTurnDisplaySelector(
  ids: readonly string[]
): (messages: ReadonlyMap<string, UiMessage>) => ReadonlyMap<string, TranscriptDisplayMeta> {
  const rows = new Map<string, UiMessage>();
  let display = new Map<string, TranscriptDisplayMeta>();
  return (messages) => {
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
      if (sameDisplayMeta(display.get(id), meta)) continue;
      if (next === display) next = new Map(display);
      next.set(id, meta);
    }
    display = next;
    return display;
  };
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
