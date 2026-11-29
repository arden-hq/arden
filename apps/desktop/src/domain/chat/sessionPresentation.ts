import type { ArchivedSession } from "@arden-hq/protocol/sessions";
import {
  FIRST_LINE,
  nameText,
  SESSION_PARENT,
  spaceIdOf,
  type SessionName
} from "@arden-hq/protocol/sessions";
import { chatName as protocolChatName } from "@arden-hq/protocol/views";
import type { SessionListItem } from "@/api/types";
import { UNTITLED_AUTOMATION_NAME } from "@/domain/automation/automationName";

export function isConversationSession(session: SessionListItem): boolean {
  return session.presentation.kind === "conversation";
}

export function isMentionableChat(session: SessionListItem): boolean {
  return isConversationSession(session) && Boolean(session.public_ref);
}

export function isMainChat(session: SessionListItem, mainId: string | null): boolean {
  return (
    mainId !== null &&
    spaceIdOf(session.space) === mainId &&
    isConversationSession(session) &&
    session.session_type !== "channel" &&
    !isSpaceConversation(session)
  );
}

export function isAgentSession(session: SessionListItem | undefined): boolean {
  return session?.session_type === "agent";
}

export function isOnboardingChat(session: SessionListItem | undefined): boolean {
  return session?.origin === "onboarding";
}

export function isSpaceConversation(session: SessionListItem): boolean {
  return session.presentation?.kind === "conversation" && session.presentation.role === "space";
}

export function isAtSpaceHome(input: {
  readonly spaceKey: string;
  readonly currentSessionId: string | null;
  readonly currentSession: SessionListItem | null;
  readonly conversationSessionId: string | null;
}): boolean {
  const { spaceKey, currentSessionId, currentSession, conversationSessionId } = input;
  return (
    currentSessionId !== null &&
    (currentSessionId === conversationSessionId ||
      (currentSession !== null &&
        spaceIdOf(currentSession.space) === spaceKey &&
        isSpaceConversation(currentSession)))
  );
}

export function isListedChat(session: SessionListItem): boolean {
  return isConversationSession(session) && !isSpaceConversation(session);
}

export function spaceListedChats(
  sessions: readonly SessionListItem[],
  spaceId: string
): SessionListItem[] {
  return sessions.filter(
    (session) => spaceIdOf(session.space) === spaceId && isListedChat(session)
  );
}

export function chatName(session: { readonly name: SessionName }): string {
  return protocolChatName(nameText(session.name));
}

export function archivedChatName(session: ArchivedSession): string {
  const named = nameText(session.name)?.trim();
  if (named && named !== UNTITLED_AUTOMATION_NAME) return named;
  return session.first_line.kind === FIRST_LINE.line ? session.first_line.text : chatName(session);
}

export function isRunCopy(session: SessionListItem): boolean {
  return runCopyOwner(session) !== null;
}

function runCopyOwner(session: SessionListItem): RunCopyHost | null {
  const presentation = session.presentation;
  if (
    session.session_type !== "chat" ||
    session.parent.kind === SESSION_PARENT.none ||
    presentation.kind !== "execution" ||
    presentation.owner.kind !== "automation"
  )
    return null;
  return {
    chatId: session.parent.session_id,
    automation: presentation.owner.name,
    automationId: presentation.owner.id
  };
}

interface RunCopyHost {
  readonly chatId: string;
  readonly automation: string;
  readonly automationId: string;
}
