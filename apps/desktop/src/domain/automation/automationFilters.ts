import { countOf, listWords, quoted } from "@arden-hq/std/count";
import type { Automation, SessionListItem } from "@/api/types";
import type { AskQuestion } from "@/lib/desktop/ask";
import { AUTOMATION_CHAT_CHOICE_KIND } from "@/lib/protocolValues/automations";

export function isInternalAutomation(automation: Automation): boolean {
  return automation.builtin;
}

export function yoursChatId(automation: Pick<Automation, "chat">): string | null {
  return automation.chat?.kind === AUTOMATION_CHAT_CHOICE_KIND.yours
    ? automation.chat.session_id
    : null;
}

function archiveWarning(automations: ReadonlyArray<Automation>, sessionId: string): string | null {
  const names = automations
    .filter((automation) => automation.chat?.session_id === sessionId)
    .map((automation) => quoted(automation.name));
  if (names.length === 0) return null;
  const listed = `${names.length === 1 ? "the automation" : "the automations"} ${listWords(names)}`;
  return `Also deletes ${listed}. This cannot be undone.`;
}

function spaceArchiveWarning(
  automations: ReadonlyArray<Automation>,
  sessions: ReadonlyArray<SessionListItem>,
  spaceId: string
): string | null {
  const inSpace = new Set(
    sessions.filter((session) => session.space_id === spaceId).map((session) => session.session_id)
  );
  const count = automations.filter((automation) => {
    const chatId = yoursChatId(automation);
    return automation.enabled && chatId !== null && inSpace.has(chatId);
  }).length;
  if (count === 0) return null;
  return `Also pauses ${countOf(count, "automation")}.`;
}

export function archiveChatQuestion(
  automations: ReadonlyArray<Automation>,
  sessionId: string
): AskQuestion | null {
  const warning = archiveWarning(automations, sessionId);
  return warning === null
    ? null
    : { title: "Archive this chat?", message: warning, confirmLabel: "Archive chat" };
}

export function archiveSpaceQuestion(
  automations: ReadonlyArray<Automation>,
  sessions: ReadonlyArray<SessionListItem>,
  spaceId: string
): AskQuestion | null {
  const warning = spaceArchiveWarning(automations, sessions, spaceId);
  return warning === null
    ? null
    : { title: "Archive this Space?", message: warning, confirmLabel: "Archive Space" };
}
