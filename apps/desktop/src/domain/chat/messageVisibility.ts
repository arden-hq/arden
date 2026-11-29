import { UI_ROLE, type Role, type UiMessage } from "@/stores/message-types";
import type { TranscriptDisplayMeta } from "@/stores/transcript-display";

type PromptVisibility = { role: Role | null; hiddenPrompt: boolean };

const isEmptyAssistant = (role: Role | null, content: string): boolean =>
  role === UI_ROLE.assistant && content.trim().length === 0;

const isHiddenPromptRow = (message: PromptVisibility): boolean =>
  (message.role === UI_ROLE.user && message.hiddenPrompt) || message.role === UI_ROLE.automation;

export const isActivityContinuationMessage = (message: UiMessage): boolean =>
  isEmptyAssistant(message.role, message.content) ||
  message.role === UI_ROLE.todo ||
  (message.role === UI_ROLE.automation && message.startsTurn === false);

export const isHiddenTranscriptMessage = (
  message: PromptVisibility & { content: string }
): boolean =>
  message.role === UI_ROLE.reasoning ||
  isEmptyAssistant(message.role, message.content) ||
  message.role === UI_ROLE.todo ||
  isHiddenPromptRow(message);

export const isHiddenTurnBoundary = (
  message: PromptVisibility & { startsTurn: boolean }
): boolean => isHiddenPromptRow(message) && message.startsTurn;

export function visibleMessageIds(
  ids: readonly string[],
  display: ReadonlyMap<string, TranscriptDisplayMeta>
): string[] {
  return ids.filter((id) => {
    const m = display.get(id);
    return (
      m !== undefined &&
      !m.isCorrespondence &&
      !isHiddenTranscriptMessage({
        role: m.role,
        content: m.hasAssistantText ? "x" : "",
        hiddenPrompt: m.hiddenPrompt
      })
    );
  });
}
