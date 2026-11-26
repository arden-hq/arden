import { SESSION_OWNER } from "@arden-hq/protocol/sessions";
import { nameText, SESSION_PARENT, spaceIdOf, type SessionName } from "@arden-hq/protocol/sessions";
import { sessionById } from "@/stores/session-sets";
import type { SessionOwner } from "@arden-hq/protocol";
import type { Space, SessionListItem } from "@/api/types";
import type { BackgroundAgent } from "@/stores/activity-types";
import { chatName, isAgentSession } from "@/domain/chat/sessionPresentation";
import { SESSION_OWNER_KIND, SESSION_PRESENTATION_KIND } from "@/lib/protocolValues/sessions";

export const AGENT_FALLBACK_TITLE = "Agent";

interface ChatHeaderSpace {
  key: string;
  name: string;
}

export interface ChatHeaderModel {
  owner: Exclude<SessionOwner, { kind: "space" | "none" }> | null;
  space: ChatHeaderSpace | null;
  label: string | null;
  title: string;
  parentId: string | null;
  parentName: string;
}

const parentSessionIdOf = (session: SessionListItem | null | undefined): string | undefined =>
  session === undefined || session === null || session.parent.kind === SESSION_PARENT.none
    ? undefined
    : session.parent.session_id;

const trimmedNameOf = (session: { readonly name: SessionName } | undefined): string | undefined =>
  session === undefined ? undefined : nameText(session.name)?.trim();

export function resolveAgentChatPeekTitle(
  sessionId: string,
  sessions: SessionListItem[],
  agentRows: Record<string, BackgroundAgent>
): string {
  const sessionName = trimmedNameOf(sessionById(sessions, sessionId));
  if (sessionName) return sessionName;
  const agentName = Object.values(agentRows)
    .find((row) => row.childSessionId === sessionId)
    ?.command.trim();
  return agentName || AGENT_FALLBACK_TITLE;
}

export function resolveChatHeader(
  sessionId: string | null,
  sessions: SessionListItem[],
  agentRows: Record<string, BackgroundAgent>,
  spaces: Record<string, Space> = {}
): ChatHeaderModel {
  const session = sessionById(sessions, sessionId);

  const agent = sessionId
    ? Object.values(agentRows).find((row) => row.childSessionId === sessionId)
    : undefined;
  const isAgent = !!agent || isAgentSession(session);
  const agentTitle = sessionId ? agent?.command.trim() || null : null;
  const execution =
    session?.presentation?.kind === SESSION_PRESENTATION_KIND.execution
      ? session.presentation
      : null;
  const title =
    execution?.title ||
    trimmedNameOf(session) ||
    agentTitle ||
    (isAgent ? "agent chat" : untitledName(session));

  const parentId = isAgent
    ? (agent?.sessionId ?? parentSessionIdOf(session) ?? null)
    : (parentSessionIdOf(session) ?? null);
  const parentName =
    (parentId ? trimmedNameOf(sessionById(sessions, parentId)) : null) || "parent Chat";

  const conversation =
    session?.presentation?.kind === SESSION_PRESENTATION_KIND.conversation
      ? session.presentation
      : null;
  const conversationSpace =
    conversation && session ? spaces[spaceIdOf(session.space) ?? ""] : undefined;
  const runOwner =
    execution === undefined || execution === null || execution.owner.kind === SESSION_OWNER.none
      ? null
      : execution.owner;
  let space: ChatHeaderSpace | null = null;
  if (runOwner?.kind === SESSION_OWNER_KIND.space)
    space = { key: runOwner.id, name: runOwner.name };
  else if (conversationSpace)
    space = { key: conversationSpace.space_id, name: conversationSpace.name };
  const owner = runOwner?.kind === SESSION_OWNER_KIND.space ? null : runOwner;
  const label = execution?.label ?? null;

  return { title, parentId, parentName, owner, space, label };
}

function untitledName(session: SessionListItem | null | undefined): string {
  return session ? chatName(session) : "New chat";
}
