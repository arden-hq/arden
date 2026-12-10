import { replaceEqualDeep } from "@/lib/data/structuralSharing";
import { UI_ROLE } from "@/stores/message-types";
import { SEMANTIC_KIND_AGENT, SEMANTIC_KIND_CODE } from "@/domain/activity/agent";
import {
  type ActivityItem,
  type ActivityItemDraft,
  type ActivityItemPatch,
  type ScriptCallItem,
  type SemanticKind
} from "@/stores/activity-types";
import { withKeptCallFacts, type CodeModeTrace } from "@/stores/code-mode";
import type { ActivityMessage, UiMessage } from "@/stores/message-types";
import { mergeSourceRefs } from "@/stores/sourceRefs";
import { toolDisplay } from "@/domain/tool-display";
import { TOOL_DISPLAY_ROW } from "@arden-hq/protocol/tools";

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
  if (semanticKind === "agent") {
    return {
      ...base,
      semanticKind,
      childAgent,
      taskStatus
    };
  }
  if (semanticKind === "code") return { ...base, semanticKind };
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

export type ActivityItemDeltaPatch =
  | {
      readonly kind: "args";
      readonly args: string;
      readonly displayTitle: string | null;
      readonly target: string;
    }
  | {
      readonly kind: "output";
      readonly liveOutput: string;
      readonly liveOutputTruncated: boolean | null;
    }
  | {
      readonly kind: "progress";
      readonly codeModeTrace: CodeModeTrace;
    };

export function patchActivityItemDelta(
  existing: ActivityItem,
  patch: ActivityItemDeltaPatch
): ActivityItem {
  switch (patch.kind) {
    case "args":
      if (
        existing.args === patch.args &&
        existing.displayTitle === patch.displayTitle &&
        existing.target === patch.target
      )
        return existing;
      return {
        ...existing,
        args: patch.args,
        displayTitle: patch.displayTitle,
        target: patch.target
      };
    case "output":
      if (
        existing.liveOutput === patch.liveOutput &&
        existing.liveOutputTruncated === patch.liveOutputTruncated
      )
        return existing;
      return {
        ...existing,
        liveOutput: patch.liveOutput,
        liveOutputTruncated: patch.liveOutputTruncated
      };
    case "progress": {
      const kept = withKeptCallFacts(existing.codeModeTrace ?? undefined, patch.codeModeTrace);
      const codeModeTrace = replaceEqualDeep(existing.codeModeTrace, kept);
      if (codeModeTrace === existing.codeModeTrace) return existing;
      return { ...existing, codeModeTrace };
    }
  }
}

export function mergeActivityItem(existing: ActivityItem, patch: ActivityItemPatch): ActivityItem {
  const sourceRefs = mergeSourceRefs(existing.sourceRefs, patch.sourceRefs);
  const codeModeTrace =
    patch.codeModeTrace == null
      ? undefined
      : withKeptCallFacts(existing.codeModeTrace ?? undefined, patch.codeModeTrace);
  return replaceEqualDeep(
    existing,
    activityItemOf({
      ...existing,
      ...patch,
      sourceRefs,
      ...(codeModeTrace === undefined ? {} : { codeModeTrace })
    })
  );
}

export function withMergedActivityItem(
  message: UiMessage,
  itemId: string,
  patch: ActivityItemPatch
): UiMessage | undefined {
  if (message.role !== UI_ROLE.activity) return undefined;
  const index = message.activity.items.findIndex((item) => item.id === itemId);
  const existing = message.activity.items[index];
  if (existing === undefined) return undefined;
  const nextItem = mergeActivityItem(existing, patch);
  if (nextItem === existing) return message;
  const items = message.activity.items.slice();
  items[index] = nextItem;
  return { ...message, activity: { ...message.activity, items } };
}
