import { UI_ROLE } from "@/stores/message-types";
import type { Role, UiMessage } from "@/stores/message-types";

type PromptVisibility = {
  role: Role | null;
  hiddenPrompt: boolean;
};

type TurnBoundaryInput = PromptVisibility & { startsTurn: boolean };

type HiddenTranscriptInput = PromptVisibility & { content: string };

function isEmptyAssistant(role: Role | null, content: string): boolean {
  return role === UI_ROLE.assistant && content.trim().length === 0;
}

function isHiddenPromptRow(message: PromptVisibility): boolean {
  return (
    (message.role === UI_ROLE.user && message.hiddenPrompt) || message.role === UI_ROLE.automation
  );
}

export function isActivityContinuationMessage(message: UiMessage): boolean {
  return (
    isEmptyAssistant(message.role, message.content) ||
    message.role === UI_ROLE.todo ||
    (message.role === UI_ROLE.automation && message.startsTurn === false)
  );
}

export function isHiddenTranscriptMessage(message: HiddenTranscriptInput): boolean {
  return (
    message.role === UI_ROLE.reasoning ||
    isEmptyAssistant(message.role, message.content) ||
    message.role === UI_ROLE.todo ||
    isHiddenPromptRow(message)
  );
}

export function isHiddenTurnBoundary(message: TurnBoundaryInput): boolean {
  return isHiddenPromptRow(message) && message.startsTurn;
}

export function visibleMessageIds({
  ids,
  roles,
  hiddenPromptFlags,
  contents,
  correspondenceFlags
}: {
  ids: string[];
  roles: (Role | null)[];
  hiddenPromptFlags: boolean[];
  contents: string[];
  correspondenceFlags: boolean[];
}): string[] {
  return ids.filter((_id, index) => {
    const role = roles[index];
    if (role === null || role === undefined) return false;
    if (correspondenceFlags[index] === true) return false;
    return !isHiddenTranscriptMessage({
      role,
      content: contents[index] ?? "",
      hiddenPrompt: hiddenPromptFlags[index] ?? false
    });
  });
}
