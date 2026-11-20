import { UI_ROLE } from "@/stores/types";
import { SEMANTIC_KIND_AGENT, SEMANTIC_KIND_CODE } from "@/domain/activity/agent";
import type {
  ActivityItem,
  ActivityItemFields,
  ActivityMessage,
  SemanticKind,
  UiMessage
} from "@/stores/types";
import { toolDisplay } from "@/domain/tool-display";

export function semanticKindOf(
  kind: string | undefined,
  toolName: string | undefined
): SemanticKind | undefined {
  if (kind === SEMANTIC_KIND_AGENT) return SEMANTIC_KIND_AGENT;
  if (kind === SEMANTIC_KIND_CODE) return SEMANTIC_KIND_CODE;
  if (toolName !== undefined && toolDisplay(toolName).row === "code") return SEMANTIC_KIND_CODE;
  return undefined;
}

export function activityItemOf(fields: ActivityItemFields): ActivityItem {
  const { semanticKind, childAgent, taskStatus, ...base } = fields;
  if (semanticKind === "agent") {
    return {
      ...base,
      semanticKind,
      ...(childAgent === undefined ? {} : { childAgent }),
      ...(taskStatus === undefined ? {} : { taskStatus })
    };
  }
  if (semanticKind === "code") return { ...base, semanticKind };
  return base;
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
