import { INTERACTION_SOURCE } from "@arden-hq/std/message-vocabulary";
import { UI_ROLE } from "@/stores/message-types";
import { transcriptDisplayMeta } from "@/stores/transcript-display";
import { splitLeadingJson } from "@arden-hq/protocol/chat";
import { parseCallArgs } from "@arden-hq/protocol/views";
import { isAnsweringMessage } from "@/features/chat/lib/foregroundRunStatus";
import type { ActivityItem } from "@/stores/activity-types";
import type { UiMessage } from "@/stores/message-types";
import { type HistoryMessage } from "@/api/chat";
import { isHiddenTranscriptMessage } from "@/domain/chat/messageVisibility";
import { type SessionDocumentSelection } from "@/session-sync/documentTypes";
import { projectSessionSelectionUi } from "@/session-sync/uiProjection";

const RUN_RUNNING = "running" as const satisfies SessionDocumentSelection["run"]["kind"];

function runningTurnId(selection: SessionDocumentSelection): string | null | undefined {
  return selection.run.kind === RUN_RUNNING ? selection.run.turnId : undefined;
}

export const PEEK_ROLE = {
  user: UI_ROLE.user,
  assistant: UI_ROLE.assistant,
  error: UI_ROLE.error,
  workflow: "workflow"
} as const;

export type AgentChatReply =
  | AgentChatTextReply
  | {
      id: string;
      role: typeof PEEK_ROLE.workflow;
      content: "";
      workflowRef: string;
    };

interface AgentChatTextReply {
  id: string;
  role: typeof PEEK_ROLE.user | typeof PEEK_ROLE.assistant | typeof PEEK_ROLE.error;
  content: string;
  streaming?: boolean;
  trace?: ActivityItem[] | undefined;
  savedTurnId?: string | undefined;
}

export function agentChatTranscript(
  selection: SessionDocumentSelection,
  messages: ReadonlyArray<HistoryMessage>
): {
  readonly replies: AgentChatReply[];
  readonly answering: boolean;
  readonly reasoning: UiMessage | undefined;
} {
  const items = projectSessionSelectionUi(selection, { messages }).items;
  const liveTurn = runningTurnId(selection);
  const out: AgentChatReply[] = [];
  let pendingTrace: ActivityItem[] = [];
  const savedTurns = new Set(
    (selection.history.turn_shells ?? [])
      .filter((turn) => turn.has_work && turn.turn_id !== (liveTurn ?? null))
      .map((turn) => turn.turn_id)
  );
  const flushPendingTrace = () => {
    if (pendingTrace.length === 0) return;
    const firstId = pendingTrace[0]?.id ?? "unknown";
    out.push({
      id: `trace-only:${firstId}`,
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
      flushPendingTrace();
      out.push({
        id: item.id,
        role: PEEK_ROLE.workflow,
        content: "",
        workflowRef: item.sender.from.id
      });
      continue;
    }
    if (item.role === UI_ROLE.error) {
      flushPendingTrace();
      out.push({ id: item.id, role: item.role, content: item.content });
      continue;
    }
    if (item.role === UI_ROLE.activity) {
      pendingTrace.push(...item.activity.items);
    }
    if (item.role !== UI_ROLE.user && item.role !== UI_ROLE.assistant) continue;
    if (
      isHiddenTranscriptMessage({
        role: item.role,
        content: item.content,
        hiddenPrompt: display.hiddenPrompt
      })
    ) {
      continue;
    }
    if (!item.content.trim()) continue;
    if (item.role === UI_ROLE.user) {
      flushPendingTrace();
      out.push({
        id: item.id,
        role: item.role,
        content: item.content
      });
      continue;
    }
    const trace = pendingTrace.length ? pendingTrace : undefined;
    pendingTrace = [];
    const savedTurnId = item.turnId && savedTurns.delete(item.turnId) ? item.turnId : undefined;
    out.push({
      id: item.id,
      role: item.role,
      content: item.content,
      trace,
      savedTurnId,
      streaming: liveTurn !== undefined && item.turnId === liveTurn && item.turn?.endedAt === null
    });
  }
  flushPendingTrace();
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
  return {
    replies: out,
    answering: isAnsweringMessage(current),
    reasoning: current?.role === UI_ROLE.reasoning ? current : undefined
  };
}

export const SESSION_VIEW = { loading: "loading", failed: "failed", ready: "ready" } as const;

export type AgentSessionView =
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "ready"; readonly selection: SessionDocumentSelection };

export function spawnTask(item: ActivityItem | null): string | null {
  if (!item) return null;
  const args = parseCallArgs(item.args ?? undefined);
  const task = args?.task ?? args?.prompt;
  if (typeof task === "string" && task.trim()) return task;
  return item.target || null;
}

export const looksLikeJson = (content: string): boolean => {
  const leading = splitLeadingJson(content);
  return leading !== null && leading.rest.trim() === "";
};
