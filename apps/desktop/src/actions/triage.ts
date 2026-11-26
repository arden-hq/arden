import { SESSION_TRIAGE_STATE, type SessionTriageState } from "@arden-hq/protocol/sessions";
import { sessionSpaceOf } from "@/api/sessions";
import { UI_ROLE } from "@/stores/message-types";
import { fetchSpacesOverview, refreshOpenSpaceDetail } from "@/actions/spaces/records";
import { refreshSessions } from "@/actions/session-roster";
import { isApiStatus } from "@/api/core";
import { settleTriageApi, triageSessionApi } from "@/api/sessions";
import type { SessionListItem } from "@/api/types";
import { chatName, isMainChat } from "@/domain/chat/sessionPresentation";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { hideToast, showNotice, showToast } from "@/lib/toast/toast";
import { getState } from "@/stores";
import { refreshQuestions } from "@/stores/questions";
import {
  triageSuggestion,
  type TriageFiling,
  TRIAGE_SUGGESTION_KIND
} from "@/stores/triage-domain";
import { sessionById } from "@/stores/session-sets";
import { selectMainSpaceId } from "@/stores/session-space";
import { SESSION_TRIAGE_DECISION } from "@/lib/protocolValues/sessions";

const NO_SUGGESTION: SessionTriageState = {
  kind: SESSION_TRIAGE_STATE.none
};

export async function maybeTriageChat(sessionId: string): Promise<void> {
  const state = getState();
  const session = findSession(sessionId);
  if (session === undefined || !isMainChat(session, selectMainSpaceId(state))) return;
  const hasAssistantReply = state.order.some(
    (messageId) => state.messages.get(messageId)?.role === UI_ROLE.assistant
  );
  if (!hasAssistantReply) return;
  await triageChat(sessionId);
}

async function triageChat(sessionId: string): Promise<void> {
  try {
    const decision = await triageSessionApi(sessionId);
    if (decision.decision === SESSION_TRIAGE_DECISION.moved) {
      landFiling(sessionId, {
        spaceId: decision.target.space_id,
        title: decision.target.title,
        created: false
      });
      return;
    }
    const session = findSession(sessionId);
    if (session === undefined || !isMainChat(session, selectMainSpaceId(getState()))) return;
    patchSession(sessionId, { triage: { kind: SESSION_TRIAGE_STATE.decided, decision } });
  } catch {}
}

export async function acceptTriage(sessionId: string): Promise<void> {
  const session = findSession(sessionId);
  const suggestion =
    session === undefined ? undefined : triageSuggestion(session, selectMainSpaceId(getState()));
  if (suggestion === undefined) return;
  const state = getState();
  state.setTriageFiling(sessionId, true);
  if (suggestion.kind === TRIAGE_SUGGESTION_KIND.move)
    patchSession(sessionId, { space: sessionSpaceOf(suggestion.spaceId) });
  try {
    const decision = await settleTriageApi(sessionId, "accept");
    if (decision.decision !== SESSION_TRIAGE_DECISION.moved)
      throw new Error("The server did not file the Chat");
    landFiling(sessionId, {
      spaceId: decision.target.space_id,
      title: decision.target.title,
      created: suggestion.kind === TRIAGE_SUGGESTION_KIND.create
    });
  } catch (error) {
    const reason = reportActionFailure("file chat", error, { context: { sessionId, suggestion } });
    const refused = isApiStatus(error, 409);
    const space = sessionSpaceOf(selectMainSpaceId(getState()));
    patchSession(sessionId, refused ? { space, triage: NO_SUGGESTION } : { space });
    getState().setTriageFiling(sessionId, false);
    resync();
    showToast({
      id: `triage-fail:${sessionId}`,
      title: "Couldn’t file this Chat",
      detail: reason,
      status: "failed",
      target: { kind: "session", sessionId }
    });
  }
}

export async function undoTriage(sessionId: string): Promise<void> {
  const filed = getState().triage.filedBySession[sessionId];
  getState().setTriageFiled(sessionId, undefined);
  hideToast(receiptId(sessionId));
  patchSession(sessionId, {
    space: sessionSpaceOf(selectMainSpaceId(getState())),
    triage: NO_SUGGESTION
  });
  try {
    await settleTriageApi(sessionId, "undo");
    afterFiling({ created: filed?.created === true });
  } catch (error) {
    const reason = reportActionFailure("undo triage", error, { context: { sessionId } });
    if (filed !== undefined) patchSession(sessionId, { space: sessionSpaceOf(filed.spaceId) });
    resync();
    showToast({
      id: `triage-undo-fail:${sessionId}`,
      title: "Couldn’t move this Chat back",
      detail: reason,
      status: "failed",
      target: { kind: "session", sessionId }
    });
  }
}

export function dismissTriage(sessionId: string): void {
  patchSession(sessionId, { triage: NO_SUGGESTION });
  void settleTriageApi(sessionId, "dismiss").catch(() => {});
}

export function closeTriageReceipt(sessionId: string): void {
  getState().setTriageFiled(sessionId, undefined);
}

function landFiling(sessionId: string, filed: TriageFiling): void {
  const state = getState();
  patchSession(sessionId, { space: sessionSpaceOf(filed.spaceId), triage: NO_SUGGESTION });
  state.setTriageFiling(sessionId, false);
  state.setTriageFiled(sessionId, filed);
  if (state.currentSessionId === sessionId && state.spaces.openSpaceKey !== filed.spaceId)
    state.openSpace(filed.spaceId);
  const session = findSession(sessionId);
  showNotice(
    {
      title: filed.created ? `Now a space: ${filed.title}` : `Moved to ${filed.title}`,
      ...(session === undefined ? {} : { detail: chatName(session) }),
      action: { label: "Undo", onClick: () => void undoTriage(sessionId) }
    },
    receiptId(sessionId)
  );
  afterFiling({ created: filed.created });
}

function afterFiling({ created }: { readonly created: boolean }): void {
  void fetchSpacesOverview();
  void refreshOpenSpaceDetail();
  void refreshQuestions();
  if (created) resync();
}

function resync(): void {
  refreshSessions().catch(() => undefined);
}

const receiptId = (sessionId: string) => `triage:${sessionId}`;

function findSession(sessionId: string): SessionListItem | undefined {
  return sessionById(getState().sessions, sessionId);
}

function patchSession(sessionId: string, patch: Partial<SessionListItem>): void {
  const state = getState();
  state.setSessions(
    state.sessions.map((session) =>
      session.session_id === sessionId ? { ...session, ...patch } : session
    )
  );
}
