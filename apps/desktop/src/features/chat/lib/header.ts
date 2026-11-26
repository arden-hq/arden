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
  owner: Exclude<SessionOwner, { kind: "space" }> | null;
  space: ChatHeaderSpace | null;
  label: string | null;
  title: string;
  parentId: string | null;
  parentName: string;
}

export function resolveAgentChatPeekTitle(
  sessionId: string,
  sessions: SessionListItem[],
  agentRows: Record<string, BackgroundAgent>
): string {
  const sessionName = sessionById(sessions, sessionId)?.name?.trim();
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
    session?.name?.trim() ||
    agentTitle ||
    (isAgent ? "agent chat" : untitledName(session));

  const parentId = isAgent
    ? (agent?.sessionId ?? session?.parent_session_id ?? null)
    : (session?.parent_session_id ?? null);
  const parentName =
    (parentId ? sessionById(sessions, parentId)?.name : null)?.trim() || "parent Chat";

  const conversation =
    session?.presentation?.kind === SESSION_PRESENTATION_KIND.conversation
      ? session.presentation
      : null;
  const conversationSpace =
    conversation && session?.space_id ? spaces[session.space_id] : undefined;
  const runOwner = execution?.owner ?? null;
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
