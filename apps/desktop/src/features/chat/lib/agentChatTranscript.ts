import { splitLeadingJson } from "@arden-hq/protocol/chat";
import { parseCallArgs } from "@arden-hq/protocol/views";
import { INTERACTION_SOURCE } from "@arden-hq/std/message-vocabulary";
import { isHiddenTranscriptMessage } from "@/domain/chat/messageVisibility";
import type { LiveAnswerPhase } from "@/domain/run/liveStatus";
import { isAnsweringMessage } from "@/features/chat/lib/foregroundRunStatus";
import type { SessionDocumentSelection } from "@/session-sync/documentTypes";
import type { ActivityItem } from "@/stores/activity-types";
import { UI_ROLE, type UiMessage } from "@/stores/message-types";
import { transcriptDisplayMeta } from "@/stores/transcript-display";

export const PEEK_ROLE = {
  user: UI_ROLE.user,
  assistant: UI_ROLE.assistant,
  error: UI_ROLE.error,
  workflow: "workflow"
} as const;

export type AgentChatReply =
  | {
      id: string;
      role: typeof PEEK_ROLE.user | typeof PEEK_ROLE.assistant | typeof PEEK_ROLE.error;
      content: string;
      streaming?: boolean;
      trace?: ActivityItem[] | undefined;
      savedTurnId?: string | undefined;
    }
  | { id: string; role: typeof PEEK_ROLE.workflow; content: ""; workflowRef: string };

export function agentChatTranscript(
  selection: SessionDocumentSelection,
  items: ReadonlyArray<UiMessage> = selection.items
): {
  readonly replies: AgentChatReply[];
  readonly answering: boolean;
  readonly answer: LiveAnswerPhase;
  readonly reasoning: UiMessage | undefined;
} {
  const liveTurn = selection.run.kind === "running" ? selection.run.turnId : undefined;
  const out: AgentChatReply[] = [];
  let pendingTrace: ActivityItem[] = [];
  const savedTurns = new Set(
    items.flatMap((row) =>
      row.turn?.hasWork && row.turnId !== null && row.turnId !== (liveTurn ?? null)
        ? [row.turnId]
        : []
    )
  );
  const flush = () => {
    if (pendingTrace.length === 0) return;
    out.push({
      id: `trace-only:${pendingTrace[0]?.id ?? "unknown"}`,
      role: PEEK_ROLE.assistant,
      content: "",
      trace: pendingTrace
    });
    pendingTrace = [];
  };
  for (const item of items) {
    const display = transcriptDisplayMeta(item);
    if (display.isCorrespondence) continue;
    if (item.role === UI_ROLE.user && item.sender?.from.source === INTERACTION_SOURCE.workflow) {
      flush();
      out.push({
        id: item.id,
        role: PEEK_ROLE.workflow,
        content: "",
        workflowRef: item.sender.from.id
      });
      continue;
    }
    if (item.role === UI_ROLE.error) {
      flush();
      out.push({ id: item.id, role: item.role, content: item.content });
      continue;
    }
    if (item.role === UI_ROLE.activity) pendingTrace.push(...item.activity.items);
    if (item.role !== UI_ROLE.user && item.role !== UI_ROLE.assistant) continue;
    if (
      isHiddenTranscriptMessage({
        role: item.role,
        content: item.content,
        hiddenPrompt: display.hiddenPrompt
      }) ||
      !item.content.trim()
    )
      continue;
    if (item.role === UI_ROLE.user) {
      flush();
      out.push({ id: item.id, role: item.role, content: item.content });
      continue;
    }
    const trace = pendingTrace.length ? pendingTrace : undefined;
    pendingTrace = [];
    out.push({
      id: item.id,
      role: item.role,
      content: item.content,
      trace,
      savedTurnId: item.turnId && savedTurns.delete(item.turnId) ? item.turnId : undefined,
      streaming: liveTurn !== undefined && item.turnId === liveTurn && item.turn?.endedAt === null
    });
  }
  flush();
  for (const turnId of savedTurns)
    out.push({
      id: `saved-work:${turnId}`,
      role: PEEK_ROLE.assistant,
      content: "",
      savedTurnId: turnId
    });
  const current = items.findLast(
    (item) =>
      liveTurn !== undefined &&
      item.turnId === liveTurn &&
      (item.role === UI_ROLE.assistant ||
        item.role === UI_ROLE.activity ||
        item.role === UI_ROLE.reasoning ||
        item.role === UI_ROLE.user ||
        item.role === UI_ROLE.automation)
  );
  const isAssistantReply =
    current?.role === UI_ROLE.assistant &&
    current.content.trim().length > 0 &&
    current.assistantPhase !== "commentary";
  let answer: LiveAnswerPhase = "none";
  if (isAssistantReply) {
    answer = current.turn === null || current.turn.endedAt === null ? "streaming" : "settled";
  }
  return {
    replies: out,
    answering: isAnsweringMessage(current),
    answer,
    reasoning:
      current?.role === UI_ROLE.reasoning && current.turn !== null && current.turn.endedAt === null
        ? current
        : undefined
  };
}

export type AgentSessionView =
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "ready"; readonly selection: SessionDocumentSelection };

export function spawnTask(item: ActivityItem | null): string | null {
  if (!item) return null;
  const args = parseCallArgs(item.args ?? undefined);
  const task = args?.task ?? args?.prompt;
  return typeof task === "string" && task.trim() ? task : item.target || null;
}

export const looksLikeJson = (content: string): boolean => {
  const leading = splitLeadingJson(content);
  return leading !== null && leading.rest.trim() === "";
};
