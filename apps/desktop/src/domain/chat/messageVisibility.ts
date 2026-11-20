import { UI_ROLE } from "@/stores/types";
import type { Role } from "@/stores/types";

type MessageVisibilityInput = {
  id?: string | undefined;
  role: Role | null;
  content?: string | undefined;
  hiddenPrompt?: boolean | undefined;
  startsTurn?: boolean | undefined;
  isCorrespondence?: boolean | undefined;
};

type MessageDisplayPolicy = {
  hiddenInTranscript: boolean;
  breaksTurn: boolean;
  breaksActivity: boolean;
};

function messageDisplayPolicy(message: MessageVisibilityInput): MessageDisplayPolicy {
  const isReasoning = message.role === UI_ROLE.reasoning;
  const isEmptyAssistant =
    message.role === UI_ROLE.assistant && (message.content ?? "").trim().length === 0;
  const isHiddenUser = message.role === UI_ROLE.user && message.hiddenPrompt === true;
  const isAutomation = message.role === UI_ROLE.automation;
  const isHiddenPrompt = isHiddenUser || isAutomation;
  const isHiddenPromptBoundary = isHiddenPrompt && message.startsTurn !== false;
  const isHiddenPromptContinuation = isHiddenPrompt && message.startsTurn === false;
  const isTodoState = message.role === UI_ROLE.todo;
  const isHiddenContinuation = isReasoning || isEmptyAssistant || isTodoState;
  const keepsActivityOpen = isEmptyAssistant || isTodoState || isHiddenPromptContinuation;

  return {
    hiddenInTranscript: isHiddenContinuation || isHiddenPrompt || message.isCorrespondence === true,
    breaksTurn: isHiddenPromptBoundary,
    breaksActivity: isHiddenPromptBoundary || !keepsActivityOpen
  };
}

export function isActivityContinuationMessage(message: MessageVisibilityInput): boolean {
  return !messageDisplayPolicy(message).breaksActivity;
}

export function isHiddenTranscriptMessage(message: MessageVisibilityInput): boolean {
  return messageDisplayPolicy(message).hiddenInTranscript;
}

export function isHiddenTurnBoundary(message: MessageVisibilityInput): boolean {
  return messageDisplayPolicy(message).breaksTurn;
}

export function visibleMessageIds({
  ids,
  roles,
  hiddenPromptFlags,
  startsTurnFlags,
  contents,
  correspondenceFlags
}: {
  ids: string[];
  roles: (Role | null)[];
  hiddenPromptFlags?: boolean[] | undefined;
  startsTurnFlags?: boolean[] | undefined;
  contents?: string[] | undefined;
  correspondenceFlags?: boolean[] | undefined;
}): string[] {
  return ids.filter((id, index) => {
    const role = roles[index];
    if (role === null || role === undefined) return false;
    const assumed = role === UI_ROLE.assistant ? "visible" : "";
    const content = contents ? (contents[index] ?? "") : assumed;
    return !isHiddenTranscriptMessage({
      id,
      role,
      content,
      hiddenPrompt: hiddenPromptFlags?.[index] ?? false,
      startsTurn: startsTurnFlags?.[index] ?? true,
      isCorrespondence: correspondenceFlags?.[index] ?? false
    });
  });
}
