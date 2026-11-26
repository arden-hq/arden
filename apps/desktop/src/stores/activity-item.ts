import { UI_ROLE } from "@/stores/message-types";
import { SEMANTIC_KIND_AGENT, SEMANTIC_KIND_CODE } from "@/domain/activity/agent";
import {
  type ActivityItem,
  type ActivityItemDraft,
  type ScriptCallItem,
  type SemanticKind,
  SEMANTIC_KIND
} from "@/stores/activity-types";
import type { ActivityMessage, UiMessage } from "@/stores/message-types";
import { toolDisplay } from "@/domain/tool-display";
import { TOOL_DISPLAY_ROW } from "@/lib/protocolValues/tools";

export function semanticKindOf(
  kind: string | undefined,
  toolName: string | undefined
): SemanticKind | null {
  if (kind === SEMANTIC_KIND_AGENT) return SEMANTIC_KIND_AGENT;
  if (kind === SEMANTIC_KIND_CODE) return SEMANTIC_KIND_CODE;
  if (toolName !== undefined && toolDisplay(toolName).row === TOOL_DISPLAY_ROW.code)
    return SEMANTIC_KIND_CODE;
  return null;
}

function blankActivityItem() {
  return {
    presentation: null,
    toolCallId: null,
    toolExecution: null,
    displayName: null,
    displayTitle: null,
    icon: null,
    noun: null,
    source: null,
    args: null,
    result: null,
    preview: null,
    compact: null,
    historyAddress: null,
    liveOutput: null,
    liveOutputTruncated: null,
    status: "ongoing" as const,
    waiting: null,
    startedAt: null,
    runId: null,
    parentToolId: null,
    error: null,
    retryable: null,
    durationMs: null,
    outcome: null,
    sourceRefs: [],
    capabilityProposal: null,
    navigationRequest: null,
    chatSent: null,
    changeEvidence: null,
    approval: null,
    mailSent: null,
    mailDraft: null,
    computerStep: null,
    automationCreated: null,
    cardPayment: null,
    codeModeCalls: null,
    codeModeTrace: null,
    childAgent: null
  };
}

export function activityItemOf(
  draft: ActivityItemDraft & { semanticKind: typeof SEMANTIC_KIND_CODE }
): ScriptCallItem;
export function activityItemOf(draft: ActivityItemDraft): ActivityItem;
export function activityItemOf(draft: ActivityItemDraft): ActivityItem {
  const { semanticKind, childAgent, taskStatus, ...base } = {
    ...blankActivityItem(),
    taskStatus: null,
    ...draft
  };
  if (semanticKind === SEMANTIC_KIND.agent) {
    return {
      ...base,
      semanticKind,
      childAgent,
      taskStatus
    };
  }
  if (semanticKind === SEMANTIC_KIND.code) return { ...base, semanticKind };
  return { ...base, semanticKind };
}

const NO_ITEMS: readonly ActivityItem[] = [];

export function activityItemsOf(message: UiMessage | undefined): readonly ActivityItem[] {
  return message?.role === UI_ROLE.activity ? message.activity.items : NO_ITEMS;
}

export function activityOf(
  message: UiMessage | undefined
): ActivityMessage["activity"] | undefined {
  return message?.role === UI_ROLE.activity ? message.activity : undefined;
}
