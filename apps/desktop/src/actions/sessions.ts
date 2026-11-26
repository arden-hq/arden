import { closeReplies } from "@/stores/reply-index";
import { refreshQuestions } from "@/stores/questions";
import { viewState } from "@/stores/view";
import { abandonMessageJump, focusMessageInChat, readyMessageJump } from "@/actions/messageJump";
import { beginNavigation } from "@/lib/navigation/navigationIntent";
import type { SessionExportFormat } from "@arden-hq/protocol/sessions";
import {
  branchSessionApi,
  continueRunApi,
  createSessionApi,
  exportSessionApi,
  renameSessionApi,
  setSessionModelApi
} from "@/api/sessions";
import {
  BRANCH_REQUEST,
  PARENT_MESSAGE,
  SESSION_MODEL,
  SESSION_NAME,
  SESSION_ORIGIN,
  SESSION_SPACE,
  spaceIdOf,
  type SessionChatModel
} from "@arden-hq/protocol/sessions";
import type { SessionListItem } from "@/api/types";
import { getState, setState } from "@/stores";
import { selectSettledSession } from "@/stores/session-sets";
import { fetchQueuedMessages } from "@/actions/queue";
import { loadAnswerBlockStates } from "@/stores/answerBlockState";
import { fetchSessionTodo } from "@/actions/todos";
import { loadAroundHistory, type LoadHistoryOptions } from "@/actions/history";
import { refreshOpenSpaceDetail } from "@/actions/spaces/records";
import { downloadSessionExport } from "@/lib/dom/sessionExport";
import { askForText } from "@/lib/desktop/ask";
import { acquireSessionSync, waitForAuthoritativeSessionSync } from "@/session-sync/client";
import { materializeSessionSyncState } from "@/session-sync/materializer";
import { beginChatOpen, failChatOpen, markChatOpen } from "@/lib/dom/chatOpenPerformance";
import { hydrateAgentRoster, refreshSessions, resolveSessionId } from "@/actions/session-roster";
import { SESSION_PROJECTION_KIND } from "@/session-sync/stateMachineTypes";

let releaseHeldSessionLease: (() => void) | null = null;

function holdSessionLease(release: (() => void) | null): void {
  releaseHeldSessionLease?.();
  releaseHeldSessionLease = release;
}

export async function switchSession(
  sessionId: string,
  historyOptions: LoadHistoryOptions = {}
): Promise<void> {
  const intent = beginNavigation();
  const s = getState();
  const warmed = s.sessionCache.get(sessionId)?.sessionView.historyLoadedFor === sessionId;
  const navigationId =
    s.currentSessionId === sessionId
      ? undefined
      : beginChatOpen({ sessionId, warm: warmed, signal: intent });
  const lease = acquireSessionSync({ sessionId });
  if (s.currentSessionId !== sessionId) setState({ pendingSessionId: sessionId });
  setState({ workspace: null });
  viewState().closePalette();
  getState().setAgentChatPeek(null);
  getState().setWorkPeek(null);
  if (s.currentSessionId !== sessionId) closeReplies();
  getState().setCurrentSession(sessionId);
  materializeSessionSyncState(lease.sync.getSnapshot());
  const focus = historyOptions.focusMessageId
    ? focusMessageInChat(sessionId, historyOptions.focusMessageId, { phase: "loading" })
    : undefined;
  const abandonFocus = () => {
    if (focus) abandonMessageJump(focus);
  };
  intent.addEventListener("abort", abandonFocus, { once: true });
  holdSessionLease(lease.release);
  void fetchSessionTodo(sessionId);
  void fetchQueuedMessages(sessionId);
  void loadAnswerBlockStates(sessionId);
  try {
    if (!warmed || focus) {
      const authoritative = await waitForAuthoritativeSessionSync({
        sync: lease.sync,
        signal: intent
      });
      if (intent.aborted || getState().currentSessionId !== sessionId) {
        abandonFocus();
        return;
      }
      materializeSessionSyncState(authoritative);
      markChatOpen({ sessionId, phase: "authoritative_wait_done", navigationId });
    }
    void hydrateAgentRoster({ scope: "parent" }).catch(() => undefined);
    if (historyOptions.around !== undefined || historyOptions.aroundSeq !== undefined) {
      await loadHistoryAround(sessionId, historyOptions);
    }
    if (intent.aborted || getState().currentSessionId !== sessionId) {
      abandonFocus();
      return;
    }
    if (focus) readyMessageJump(focus);
  } catch (error) {
    abandonFocus();
    if (intent.aborted) return;
    failChatOpen(sessionId, navigationId);
    throw error;
  } finally {
    intent.removeEventListener("abort", abandonFocus);
  }
}

export async function loadHistoryAround(
  sessionId: string,
  historyOptions: LoadHistoryOptions
): Promise<void> {
  const lease = acquireSessionSync({ sessionId });
  try {
    const authoritative = waitForAuthoritativeSessionSync({ sync: lease.sync })
      .then((state) => {
        materializeSessionSyncState(state);
        if (state.projection.kind !== SESSION_PROJECTION_KIND.authoritative) {
          throw new Error("Session sync authority resolved without an authoritative document");
        }
        return new Set(
          state.projection.document.content.history.messages.map((message) => message.message_id)
        );
      })
      .finally(lease.release);
    await loadAroundHistory({ sessionId, options: historyOptions, authoritative });
  } finally {
    lease.release();
  }
}

export function goToNewSessionHome(spaceId: string | null = null): void {
  beginNavigation();
  setState({ newChatOpen: false });
  const s = getState();
  setState({ workspace: null });
  viewState().closePalette();
  closeReplies();
  s.setCurrentSession(null);
  holdSessionLease(null);
  s.beginNewChatDraft(spaceId);
  s.openSpace(null);
}

export async function provisionSession(
  spaceId?: string | null,
  options: { readonly name?: string } = {}
): Promise<SessionListItem> {
  const s = getState();
  const settled = selectSettledSession(s);
  const currentSpaceId = settled === undefined ? null : spaceIdOf(settled.space);
  const targetSpaceId = spaceId !== undefined ? spaceId : currentSpaceId;
  const created = await createSessionApi({
    name:
      options.name === undefined
        ? { kind: SESSION_NAME.unnamed }
        : { kind: SESSION_NAME.named, name: options.name },
    space:
      targetSpaceId === null
        ? { kind: SESSION_SPACE.none }
        : { kind: SESSION_SPACE.space, space_id: targetSpaceId },
    chat_model: { kind: SESSION_MODEL.inherited },
    origin: SESSION_ORIGIN.ordinary
  });
  const session = await resolveSessionId(created.session_id);
  if (session === null) throw new Error("The new chat could not be read back");
  getState().prependSession(session);
  return session;
}

export async function renameSession(sessionId: string, name: string): Promise<void> {
  const s = getState();
  const trimmed = name.trim();
  if (!trimmed) return;
  s.setSessions(
    s.sessions.map((sess) =>
      sess.session_id === sessionId
        ? { ...sess, name: { kind: SESSION_NAME.named, name: trimmed } }
        : sess
    )
  );
  try {
    await renameSessionApi(sessionId, trimmed);
    void refreshOpenSpaceDetail();
    void refreshQuestions();
  } catch (error) {
    void refreshSessions();
    throw error;
  }
}

export async function setChatModel(sessionId: string, model: string): Promise<void> {
  const s = getState();
  const chatModel: SessionChatModel = { kind: SESSION_MODEL.pinned, model_id: model };
  s.setSessions(
    s.sessions.map((sess) =>
      sess.session_id === sessionId ? { ...sess, chat_model: chatModel } : sess
    )
  );
  try {
    await setSessionModelApi(sessionId, chatModel);
  } catch (error) {
    void refreshSessions();
    throw error;
  }
}

export function toggleSessionPin(sessionId: string): void {
  const s = getState();
  const pinned = s.prefs.pinnedSessionIds;
  s.setPref(
    "pinnedSessionIds",
    pinned.includes(sessionId) ? pinned.filter((id) => id !== sessionId) : [...pinned, sessionId]
  );
}

export async function exportSession(sessionId: string, format: SessionExportFormat): Promise<void> {
  downloadSessionExport(await exportSessionApi(sessionId, format));
}

export async function askToRenameChat(sessionId: string, currentName: string): Promise<void> {
  const next = await askForText({
    title: "Rename chat",
    label: "Chat name",
    initial: currentName,
    confirmLabel: "Rename"
  });
  if (next !== null) await renameSession(sessionId, next);
}

export async function continueRunInChat(sessionId: string): Promise<void> {
  await continueRunApi(sessionId);
  await resolveSessionId(sessionId);
  await refreshSessions();
}

export async function branchAtMessage(messageId: string): Promise<void> {
  const s = getState();
  if (!s.currentSessionId) return;
  const sourceMessageId = s.messages.get(messageId)?.sourceMessageId ?? messageId;
  const branched = await branchSessionApi(s.currentSessionId, {
    request: { kind: BRANCH_REQUEST.keyed, request_id: crypto.randomUUID() },
    share_resources: false,
    disposition: "retained",
    name: { kind: SESSION_NAME.unnamed },
    up_to: { kind: PARENT_MESSAGE.message, message_id: sourceMessageId }
  });
  await refreshSessions();
  await switchSession(branched.session_id);
}
