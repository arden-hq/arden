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
import {
  SESSION_LIST_ITEM_ORIGIN,
  SESSION_OWNER_KIND,
  SESSION_PRESENTATION_KIND,
  SESSION_PRESENTATION_ROLE,
  SESSION_TYPE
} from "@/lib/protocolValues/sessions";

export function isConversationSession(session: SessionListItem): boolean {
  return session.presentation.kind === SESSION_PRESENTATION_KIND.conversation;
}

export function isMentionableChat(session: SessionListItem): boolean {
  return isConversationSession(session) && Boolean(session.public_ref);
}

export function isMainChat(session: SessionListItem, mainId: string | null): boolean {
  return (
    mainId !== null &&
    spaceIdOf(session.space) === mainId &&
    isConversationSession(session) &&
    session.session_type !== SESSION_TYPE.channel &&
    !isSpaceConversation(session)
  );
}

export function isAgentSession(session: SessionListItem | undefined): boolean {
  return session?.session_type === SESSION_TYPE.agent;
}

export function isOnboardingChat(session: SessionListItem | undefined): boolean {
  return session?.origin === SESSION_LIST_ITEM_ORIGIN.onboarding;
}

export function isSpaceConversation(session: SessionListItem): boolean {
  return (
    session.presentation?.kind === SESSION_PRESENTATION_KIND.conversation &&
    session.presentation.role === SESSION_PRESENTATION_ROLE.space
  );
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
    session.session_type !== SESSION_TYPE.chat ||
    session.parent.kind === SESSION_PARENT.none ||
    presentation.kind !== SESSION_PRESENTATION_KIND.execution ||
    presentation.owner.kind !== SESSION_OWNER_KIND.automation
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
