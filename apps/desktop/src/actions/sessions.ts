import { refreshQuestions } from "@/stores/questions";
import { viewState } from "@/stores/view";
import { abandonMessageJump, focusMessageInChat, readyMessageJump } from "@/actions/messageJump";
import { beginNavigation } from "@/lib/navigation/navigationIntent";
import { nextPaint } from "@/lib/dom/schedule";
import type { SessionExportFormat } from "@arden-hq/protocol/sessions";
import {
  branchSessionApi,
  continueRunApi,
  createSessionApi,
  exportSessionApi,
  renameSessionApi,
  setSessionModelApi,
  setSessionServiceTierApi
} from "@/api/sessions";
import {
  BRANCH_REQUEST,
  PARENT_MESSAGE,
  SESSION_MODEL,
  SESSION_NAME,
  SESSION_ORIGIN,
  SESSION_SPACE,
  spaceIdOf,
  type SessionChatModel,
  type SessionServiceTier
} from "@arden-hq/protocol/sessions";
import type { SessionListItem } from "@/api/types";
import { getState, setState } from "@/stores";
import { reduceCurrentSession } from "@/stores/session-list-actions";
import { selectSettledSession } from "@/stores/session-sets";
import { selectSessionSpaceKey } from "@/stores/session-space";
import { reduceOpenSpace } from "@/stores/spaces-domain";
import { fetchQueuedMessages } from "@/actions/queue";
import { loadAnswerBlockStates } from "@/stores/answerBlockState";
import { fetchSessionTodo } from "@/actions/todos";
import { loadAroundHistory, type LoadHistoryOptions } from "@/actions/history";
import { refreshOpenSpaceDetail } from "@/actions/spaces/records";
import { downloadSessionExport } from "@/lib/dom/sessionExport";
import { askForText } from "@/lib/desktop/ask";
import { acquireSessionSync, waitForAuthoritativeSessionSync } from "@/session-sync/client";
import {
  hasRetainedSessionSyncState,
  materializeSessionSyncState
} from "@/session-sync/materializer";
import { cancelPrefetches } from "@/session-sync/prefetch";
import { beginChatOpen, failChatOpen, markChatOpen } from "@/lib/dom/chatOpenPerformance";
import {
  holdSessionRow,
  hydrateAgentRoster,
  refreshSessions,
  resolveSessionId
} from "@/actions/session-roster";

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
  if (selectSessionSpaceKey(getState(), sessionId) === undefined) {
    await holdSessionRow(sessionId);
    if (intent.aborted) return;
  }
  const s = getState();
  const switched = s.currentSessionId !== sessionId;
  cancelPrefetches(sessionId);
  const lease = acquireSessionSync({ sessionId });
  const initialSnapshot = lease.sync.getSnapshot();
  const retained = hasRetainedSessionSyncState(initialSnapshot);
  const navigationId = switched
    ? beginChatOpen({ sessionId, warm: retained, signal: intent })
    : undefined;
  viewState().closePalette();
  if (switched) {
    setState({ pendingSessionId: sessionId });
    await nextPaint(intent);
    if (intent.aborted) {
      lease.release();
      if (getState().pendingSessionId === sessionId) setState({ pendingSessionId: null });
      return;
    }
  }
  const commitSnapshot = lease.sync.getSnapshot();
  const commitRetained = hasRetainedSessionSyncState(commitSnapshot);
  setState((state) => ({
    ...reduceCurrentSession(state, sessionId, { transcript: commitRetained ? "keep" : "clear" }),
    workspace: null,
    agentChatPeek: null,
    workPeek: null
  }));
  materializeSessionSyncState(commitSnapshot);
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
    await waitForAuthoritativeSessionSync({
      sync: lease.sync,
      signal: intent
    });
    if (intent.aborted || getState().currentSessionId !== sessionId) return abandonFocus();
    materializeSessionSyncState(lease.sync.getSnapshot());
    markChatOpen({ sessionId, phase: "authoritative_wait_done", navigationId });
    void hydrateAgentRoster({ scope: "parent" }).catch(() => undefined);
    if (historyOptions.around !== undefined || historyOptions.aroundSeq !== undefined)
      await loadHistoryAround(sessionId, historyOptions);
    if (intent.aborted || getState().currentSessionId !== sessionId) return abandonFocus();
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
  options: LoadHistoryOptions
): Promise<void> {
  const lease = acquireSessionSync({ sessionId });
  try {
    const authoritative = waitForAuthoritativeSessionSync({ sync: lease.sync })
      .then((state) => {
        materializeSessionSyncState(state);
        if (state.projection.kind !== "authoritative")
          throw new Error("Session sync authority resolved without an authoritative document");
        return new Set(
          state.projection.document.content.history.transcript.rows.flatMap((row) =>
            row.sourceMessageId === null ? [] : [row.sourceMessageId]
          )
        );
      })
      .finally(lease.release);
    await loadAroundHistory({ sessionId, options, authoritative });
  } finally {
    lease.release();
  }
}

export function goToNewSessionHome(spaceId: string | null = null): void {
  beginNavigation();
  viewState().closePalette();
  holdSessionLease(null);
  setState((state) => {
    const selected = reduceCurrentSession(state, null);
    return {
      ...selected,
      newChatOpen: false,
      workspace: null,
      pendingNewChatSpaceId: spaceId,
      pendingNewChatDraftId: state.pendingNewChatDraftId + 1,
      spaces: reduceOpenSpace(selected.spaces ?? state.spaces, null)
    };
  });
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

async function mutateSessionRow(
  sessionId: string,
  patch: Partial<SessionListItem>,
  persist: () => Promise<unknown>
): Promise<void> {
  const s = getState();
  s.setSessions(
    s.sessions.map((sess) => (sess.session_id === sessionId ? { ...sess, ...patch } : sess))
  );
  try {
    await persist();
  } catch (error) {
    void refreshSessions();
    throw error;
  }
}

export async function renameSession(sessionId: string, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) return;
  await mutateSessionRow(
    sessionId,
    { name: { kind: SESSION_NAME.named, name: trimmed } },
    async () => {
      await renameSessionApi(sessionId, trimmed);
      void refreshOpenSpaceDetail();
      void refreshQuestions();
    }
  );
}

export const setChatModel = (sessionId: string, model: string): Promise<void> =>
  mutateSessionRow(
    sessionId,
    { chat_model: { kind: SESSION_MODEL.pinned, model_id: model } satisfies SessionChatModel },
    async () => {
      const updated = await setSessionModelApi(sessionId, {
        kind: SESSION_MODEL.pinned,
        model_id: model
      });
      const s = getState();
      s.setSessions(
        s.sessions.map((sess) =>
          sess.session_id === sessionId ? { ...sess, service_tier: updated.service_tier } : sess
        )
      );
    }
  );

export const setChatServiceTier = (
  sessionId: string,
  serviceTier: SessionServiceTier
): Promise<void> =>
  mutateSessionRow(sessionId, { service_tier: serviceTier }, () =>
    setSessionServiceTierApi(sessionId, serviceTier)
  );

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
    name: { kind: SESSION_NAME.unnamed },
    up_to: { kind: PARENT_MESSAGE.message, message_id: sourceMessageId }
  });
  await refreshSessions();
  await switchSession(branched.session_id);
}
