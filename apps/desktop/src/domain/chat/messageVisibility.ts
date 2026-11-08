import type { Role } from "@/stores/types";

type MessageVisibilityInput = {
  id?: string | undefined;
  role: Role | null;
  content?: string | undefined;
  isMeta?: boolean | undefined;
  startsTurn?: boolean | undefined;
  showReasoning?: boolean | undefined;
  isCorrespondence?: boolean | undefined;
};

type MessageDisplayPolicy = {
  hiddenInTranscript: boolean;
  breaksTurn: boolean;
  breaksActivity: boolean;
};

function messageDisplayPolicy(message: MessageVisibilityInput): MessageDisplayPolicy {
  const isReasoning = message.role === "reasoning";
  const isEmptyAssistant =
    message.role === "assistant" && (message.content ?? "").trim().length === 0;
  const isMetaUser = message.role === "user" && message.isMeta === true;
  const isMetaAssistant = message.role === "assistant" && message.isMeta === true;
  const isAutomation = message.role === "automation";
  const isHiddenPrompt = isMetaUser || isAutomation;
  const isHiddenPromptBoundary = isHiddenPrompt && message.startsTurn !== false;
  const isHiddenPromptContinuation = isHiddenPrompt && message.startsTurn === false;
  const isTodoState = message.role === "todo";
  const isHiddenContinuation = isReasoning || isEmptyAssistant || isTodoState;
  const keepsActivityOpen = isEmptyAssistant || isTodoState || isHiddenPromptContinuation;
  const isRevealedReasoning = isReasoning && message.showReasoning === true;

  return {
    hiddenInTranscript:
      (isHiddenContinuation && !isRevealedReasoning) ||
      isHiddenPrompt ||
      isMetaAssistant ||
      message.isCorrespondence === true,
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
  metaFlags,
  startsTurnFlags,
  contents,
  showReasoning,
  correspondenceFlags
}: {
  ids: string[];
  roles: (Role | null)[];
  metaFlags?: boolean[] | undefined;
  startsTurnFlags?: boolean[] | undefined;
  contents?: string[] | undefined;
  showReasoning?: boolean | undefined;
  correspondenceFlags?: boolean[] | undefined;
}): string[] {
  return ids.filter((id, index) => {
    const role = roles[index];
    if (role === null || role === undefined) return false;
    const assumed = role === "assistant" ? "visible" : "";
    const content = contents ? (contents[index] ?? "") : assumed;
    return !isHiddenTranscriptMessage({
      id,
      role,
      content,
      isMeta: metaFlags?.[index] ?? false,
      startsTurn: startsTurnFlags?.[index] ?? true,
      showReasoning,
      isCorrespondence: correspondenceFlags?.[index] ?? false
    });
  });
}
