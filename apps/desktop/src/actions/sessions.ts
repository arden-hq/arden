import { EMPTY_COMPOSER_DRAFT, composerDraftKey } from "@/stores/composer-draft";
import { listWords } from "@arden-hq/std/count";
import { refreshQuestions } from "@/stores/questions";
import { viewState } from "@/stores/view";
import { invalidateHomeLetter } from "@/lib/data/homeChanges";
import { abandonMessageJump, focusMessageInChat, readyMessageJump } from "@/actions/messageJump";
import { beginNavigation } from "@/lib/navigation/navigationIntent";
import type {
  ChatRunningWork,
  SessionExportFormat,
  SessionListCursor,
  SessionListOptions
} from "@arden-hq/protocol/sessions";
import {
  archiveSessionApi,
  branchSessionApi,
  continueRunApi,
  createSessionApi,
  exportSessionApi,
  listSessionsPageApi,
  permanentlyDeleteSessionApi,
  renameSessionApi,
  setSessionModelApi,
  splitSessionCollections,
  restoreSessionApi,
  runningWorkOf,
  SESSION_FIRST_PAGE_SIZE,
  SESSION_PAGE_SIZE
} from "@/api/sessions";
import { showNotice } from "@/lib/toast/toast";
import type { CreateSessionRequest } from "@arden-hq/protocol/sessions";
import type { SessionPage } from "@/api/sessions";
import type { SessionListItem } from "@/api/types";
import { getState, setState } from "@/stores";
import { selectSettledSession, sessionById } from "@/stores/session-sets";
import { archivedSessionsRemote, automationsRemote } from "@/stores/server-lists";
import { visitedSessionIds } from "@/lib/navigation/appHistory";
import { fetchQueuedMessages } from "@/actions/queue";
import { loadAnswerBlockStates } from "@/stores/answerBlockState";
import { fetchSessionTodo } from "@/actions/todos";
import { loadAroundHistory, type LoadHistoryOptions } from "@/actions/history";
import { refreshOpenSpaceDetail } from "@/actions/spaces/records";
import { downloadSessionExport } from "@/lib/dom/sessionExport";
import {
  archivedChatName,
  chatName,
  isAgentSession,
  isConversationSession
} from "@/domain/chat/sessionPresentation";
import { stopRunningQuestion, type BusyChat } from "@/domain/chat/runningWork";
import { archiveChatQuestion } from "@/domain/automation/automationFilters";
import { askForText, confirmWithOwner } from "@/lib/desktop/ask";
import { fetchAutomations } from "@/actions/automations";
import { backgroundAgentFromSession } from "@/stores/background-agent-domain";
import { acquireSessionSync, waitForAuthoritativeSessionSync } from "@/session-sync/client";
import { materializeSessionSyncState } from "@/session-sync/materializer";
import {
  isPrimarySessionSuppressed,
  releasePrimarySession,
  suppressPrimarySession
} from "@/stores/suppressed-sessions";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { beginChatOpen, failChatOpen, markChatOpen } from "@/lib/dom/chatOpenPerformance";

let sessionCollectionsRequestEpoch = 0;
let pinnedAgentRows: SessionListItem[] = [];
let primaryRefreshGeneration = 0;
const pendingSessionRefLookups = new Map<string, Promise<SessionListItem | null>>();
let rosterGeneration = 0;
let rosterParentId: string | null | undefined;
let rosterBase: SessionListItem[] = [];
let fullRosterReads = 0;
let publishedRoster: SessionListItem[] = [];
let releaseHeldSessionLease: (() => void) | null = null;
function holdSessionLease(release: (() => void) | null): void {
  releaseHeldSessionLease?.();
  releaseHeldSessionLease = release;
}
export function invalidateSessionCollectionsRefreshes(): void {
  sessionCollectionsRequestEpoch += 1;
}

export function upsertAgentSessionRow(session: SessionListItem): void {
  const agent = backgroundAgentFromSession(session);
  if (!agent) return;
  rosterBase = mergeSessionRows(rosterBase, [session]);
  getState().upsertBackgroundAgent(agent);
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
        if (state.projection.kind !== "authoritative") {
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
  s.setCurrentSession(null);
  holdSessionLease(null);
  s.beginNewChatDraft(spaceId);
  s.openSpace(null);
}

export async function provisionSession(
  spaceId?: string | null,
  options: Pick<CreateSessionRequest, "name" | "chat_model" | "origin"> = {}
): Promise<SessionListItem> {
  const s = getState();
  const currentSpaceId = selectSettledSession(s)?.space_id ?? null;
  const targetSpaceId = spaceId !== undefined ? spaceId : currentSpaceId;
  const session = await createSessionApi({ space_id: targetSpaceId, ...options });
  getState().prependSession(session);
  return session;
}

function mergeSessionRows(
  ...groups: ReadonlyArray<ReadonlyArray<SessionListItem>>
): SessionListItem[] {
  const byId = new Map<string, SessionListItem>();
  for (const group of groups) {
    for (const session of group) byId.set(session.session_id, session);
  }
  return [...byId.values()].sort((left, right) => {
    const time = right.last_activity.localeCompare(left.last_activity);
    return time !== 0 ? time : right.session_id.localeCompare(left.session_id);
  });
}

function publishSessionRows(rows: SessionListItem[]): void {
  getState().setSessions(rows.filter((row) => !isPrimarySessionSuppressed(row.session_id)));
}

function reconcilePrimarySnapshot(
  serverRows: SessionListItem[],
  baselineRows: SessionListItem[]
): SessionListItem[] {
  const baselineById = new Map(baselineRows.map((row) => [row.session_id, row]));
  const currentRows = getState().sessions;
  const currentIds = new Set(currentRows.map((row) => row.session_id));
  const removedIds = new Set(
    baselineRows.filter((row) => !currentIds.has(row.session_id)).map((row) => row.session_id)
  );
  const localRows = currentRows.filter((row) => baselineById.get(row.session_id) !== row);
  return mergeSessionRows(
    serverRows.filter((row) => !removedIds.has(row.session_id)),
    localRows
  );
}

function publishAgentRoster(rows: SessionListItem[]): void {
  getState().setAgentSessions(rows);
}

async function pageAll(options: Omit<SessionListOptions, "cursor">): Promise<SessionListItem[]> {
  const rows: SessionListItem[] = [];
  const seen = new Set<string>();
  let cursor: SessionListCursor | null = null;
  for (;;) {
    const result: SessionPage = await listSessionsPageApi({
      ...options,
      ...(cursor === null ? {} : { cursor })
    });
    rows.push(...result.sessions);
    if (result.nextCursor === null) return rows;
    const key = `${result.nextCursor.at}:${result.nextCursor.session_id}`;
    if (seen.has(key)) {
      throw new Error(`Session listing repeated cursor ${key}`);
    }
    seen.add(key);
    cursor = result.nextCursor;
  }
}

export function resolveSessionRef(sessionRef: string): Promise<SessionListItem | null> {
  const pending = pendingSessionRefLookups.get(sessionRef);
  if (pending !== undefined) return pending;

  const lookup = findSessionRef(sessionRef)
    .then((session) => {
      if (session !== null) {
        const agent = backgroundAgentFromSession(session);
        if (agent === null) {
          publishSessionRows(mergeSessionRows(getState().sessions, [session]));
        } else {
          getState().upsertBackgroundAgent(agent);
        }
      }
      return session;
    })
    .finally(() => pendingSessionRefLookups.delete(sessionRef));
  pendingSessionRefLookups.set(sessionRef, lookup);
  return lookup;
}

async function findSessionRef(sessionRef: string): Promise<SessionListItem | null> {
  const page = await listSessionsPageApi({ scope: "all", sessionRef, limit: 1 });
  if (page.sessions[0] !== undefined) return page.sessions[0];
  const byId = await listSessionsPageApi({ scope: "all", sessionIds: [sessionRef], limit: 1 });
  return byId.sessions[0] ?? null;
}

export async function resolveSessionId(sessionId: string): Promise<SessionListItem | null> {
  const page = await listSessionsPageApi({ scope: "all", sessionIds: [sessionId], limit: 1 });
  const session = page.sessions[0] ?? null;
  if (session) {
    const agent = backgroundAgentFromSession(session);
    if (agent) getState().upsertBackgroundAgent(agent);
    else publishSessionRows(mergeSessionRows(getState().sessions, [session]));
  }
  return session;
}

async function hydrateAgentRoster({
  scope: requested = "full"
}: { scope?: "full" | "parent" } = {}): Promise<void> {
  const scope =
    requested === "parent" && rosterParentId !== undefined && fullRosterReads === 0
      ? "parent"
      : "full";
  const currentSessionId = getState().currentSessionId;
  if (scope === "parent" && rosterParentId === currentSessionId) return;
  if (scope === "full") fullRosterReads += 1;
  try {
    await readAgentRoster(scope, currentSessionId);
  } finally {
    if (scope === "full") fullRosterReads -= 1;
  }
}

async function readAgentRoster(
  scope: "full" | "parent",
  currentSessionId: string | null
): Promise<void> {
  const generation = ++rosterGeneration;
  const collections = sessionCollectionsRequestEpoch;
  const baseRead =
    scope === "parent"
      ? Promise.resolve(rosterBase)
      : Promise.all([
          listSessionsPageApi({ scope: "agent", limit: SESSION_FIRST_PAGE_SIZE, sort: "activity" }),
          pageAll({ scope: "agent", live: true, limit: SESSION_PAGE_SIZE, sort: "activity" })
        ]).then(([recent, live]) => mergeSessionRows(recent.sessions, live));
  void baseRead.catch(() => undefined);
  const [current, children] = await Promise.all([
    currentSessionId === null
      ? Promise.resolve(null)
      : listSessionsPageApi({ scope: "all", sessionIds: [currentSessionId], limit: 1 }).then(
          (page) => page.sessions[0] ?? null
        ),
    currentSessionId === null
      ? Promise.resolve([])
      : pageAll({
          scope: "agent",
          parentSessionIds: [currentSessionId],
          limit: SESSION_PAGE_SIZE,
          sort: "activity"
        })
  ]);
  if (generation !== rosterGeneration || collections !== sessionCollectionsRequestEpoch) return;
  const visitedIds = new Set(visitedSessionIds());
  const historyAgentIds = [
    ...new Set([
      ...(current?.parent_session_id ? [current.parent_session_id] : []),
      ...(scope === "full" ? visitedIds : [])
    ])
  ].filter((id) => id !== currentSessionId);
  const [base, visited] = await Promise.all([
    baseRead,
    historyAgentIds.length === 0
      ? Promise.resolve({ sessions: [], nextCursor: null })
      : listSessionsPageApi({
          scope: "agent",
          sessionIds: historyAgentIds.slice(0, 100),
          limit: 100
        })
  ]);
  if (generation !== rosterGeneration) return;
  if (collections !== sessionCollectionsRequestEpoch) return;
  if (getState().currentSessionId !== currentSessionId) return;
  rosterBase = base;
  rosterParentId = currentSessionId;
  const roster = mergeSessionRows(
    base,
    scope === "parent" ? publishedRoster.filter((row) => visitedIds.has(row.session_id)) : [],
    pinnedAgentRows,
    children,
    visited.sessions,
    current !== null && isAgentSession(current) ? [current] : []
  );
  publishedRoster = roster;
  publishAgentRoster(roster);
}

export async function refreshSessions({
  agentRoster = "wait"
}: { readonly agentRoster?: "background" | "wait" } = {}): Promise<void> {
  sessionCollectionsRequestEpoch += 1;
  const generation = ++primaryRefreshGeneration;
  const baselineRows = getState().sessions;
  const ids = [
    ...new Set([...baselineRows.map((row) => row.session_id), ...getState().prefs.pinnedSessionIds])
  ];
  const chunks: string[][] = [];
  for (let offset = 0; offset < ids.length; offset += 100)
    chunks.push(ids.slice(offset, offset + 100));
  const [activity, ...loaded] = await Promise.all([
    listSessionsPageApi({ scope: "primary", limit: SESSION_FIRST_PAGE_SIZE, sort: "activity" }),
    ...chunks.map((sessionIds) =>
      listSessionsPageApi({ scope: "all", limit: sessionIds.length, sessionIds })
    )
  ]);
  if (generation !== primaryRefreshGeneration) return;
  const collections = splitSessionCollections(loaded.flatMap((page) => page.sessions));
  publishSessionRows(
    reconcilePrimarySnapshot(mergeSessionRows(activity.sessions, collections.primary), baselineRows)
  );
  pinnedAgentRows = collections.agents;
  const rosterHydration = hydrateAgentRoster();
  if (agentRoster === "wait") await rosterHydration;
  else void rosterHydration.catch(() => undefined);
}

export async function renameSession(sessionId: string, name: string): Promise<void> {
  const s = getState();
  const trimmed = name.trim();
  if (!trimmed) return;
  s.setSessions(
    s.sessions.map((sess) => (sess.session_id === sessionId ? { ...sess, name: trimmed } : sess))
  );
  try {
    await renameSessionApi(sessionId, trimmed);
    void refreshOpenSpaceDetail();
    void refreshQuestions();
    invalidateHomeLetter();
  } catch (error) {
    void refreshSessions();
    throw error;
  }
}

export async function setChatModel(sessionId: string, model: string): Promise<void> {
  const s = getState();
  s.setSessions(
    s.sessions.map((sess) =>
      sess.session_id === sessionId ? { ...sess, chat_model: model } : sess
    )
  );
  try {
    await setSessionModelApi(sessionId, model);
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

export async function confirmArchiveChat(sessionId: string): Promise<boolean> {
  const question = archiveChatQuestion(automationsRemote.get() ?? [], sessionId);
  return question === null || (await confirmWithOwner(question));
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

export async function archiveSession(sessionId: string): Promise<void> {
  suppressPrimarySession(sessionId);
  const s = getState();
  const title = chatName(sessionById(s.sessions, sessionId) ?? {});
  const wasOpen = s.currentSessionId === sessionId;
  const remaining = s.sessions.filter((sess) => sess.session_id !== sessionId);
  const deleted = (automationsRemote.get() ?? []).filter(
    (automation) => automation.chat?.session_id === sessionId
  );
  s.setSessions(remaining);
  try {
    const archived = await endChat(
      (stop) => archiveSessionApi(sessionId, { stop }),
      "archive",
      title
    );
    if (!archived) {
      releasePrimarySession(sessionId);
      void refreshSessions();
      return;
    }
    void refreshOpenSpaceDetail();
    void refreshQuestions();
    invalidateHomeLetter();
    if (deleted.length > 0) void fetchAutomations();
  } catch (error) {
    releasePrimarySession(sessionId);
    void refreshSessions();
    throw error;
  }
  const names = deleted.map((automation) => automation.name);
  showNotice(
    names.length === 0
      ? {
          title: `${title} archived`,
          action: {
            label: "Undo",
            onClick: () => void undoSessionArchive(sessionId, title, wasOpen)
          }
        }
      : {
          title: `${title} archived`,
          detail:
            names.length === 1
              ? `Automation ${names[0]} deleted`
              : `Automations ${listWords(names)} deleted`
        }
  );
  if (s.prefs.pinnedSessionIds.includes(sessionId)) {
    s.setPref(
      "pinnedSessionIds",
      s.prefs.pinnedSessionIds.filter((id) => id !== sessionId)
    );
  }
  archivedSessionsRemote.clear();
  if (s.currentSessionId === sessionId) {
    const nextSession = remaining.find((session) => isConversationSession(session));
    if (nextSession) {
      await switchSession(nextSession.session_id);
    } else {
      goToNewSessionHome();
    }
  }
}

export async function fetchArchivedSessions(): Promise<void> {
  if (!getState().connected) return;
  await archivedSessionsRemote.read();
}

function dropArchivedSession(sessionId: string): void {
  archivedSessionsRemote.set(
    (archivedSessionsRemote.get() ?? []).filter((session) => session.session_id !== sessionId)
  );
  getState().patchComposerDraft(composerDraftKey(sessionId), EMPTY_COMPOSER_DRAFT);
}

async function takeSessionBack(sessionId: string): Promise<void> {
  await restoreSessionApi(sessionId);
  void refreshOpenSpaceDetail();
  void refreshQuestions();
  invalidateHomeLetter();
  releasePrimarySession(sessionId);
  dropArchivedSession(sessionId);
}

async function reloadSessionLists(): Promise<void> {
  await Promise.all([refreshSessions(), archivedSessionsRemote.refresh()]);
}

async function undoSessionArchive(
  sessionId: string,
  title: string,
  reopen: boolean
): Promise<void> {
  try {
    await restoreArchivedSession(sessionId);
    if (reopen) await switchSession(sessionId);
  } catch (cause) {
    showNotice({
      title: `Couldn’t bring ${title} back`,
      detail: reportActionFailure("restore archived chat", cause, { context: { sessionId } }),
      status: { word: "failed", tone: "danger" }
    });
  }
}

export async function restoreArchivedSession(sessionId: string): Promise<void> {
  await takeSessionBack(sessionId);
  await reloadSessionLists();
}

function archivedNameOf(sessionId: string): string {
  const session = archivedSessionsRemote.get()?.find((each) => each.session_id === sessionId);
  return session === undefined ? chatName({}) : archivedChatName(session);
}

export async function permanentlyDeleteArchivedSession(sessionId: string): Promise<void> {
  const deleted = await endChat(
    (stop) => permanentlyDeleteSessionApi(sessionId, { stop }),
    "delete",
    archivedNameOf(sessionId)
  );
  if (deleted) dropArchivedSession(sessionId);
}

async function endUnlessBusy(end: () => Promise<void>): Promise<ChatRunningWork | undefined> {
  try {
    await end();
    return undefined;
  } catch (error) {
    const running = runningWorkOf(error);
    if (running === undefined) throw error;
    return running;
  }
}

async function endChat(
  end: (stop: boolean) => Promise<void>,
  action: "archive" | "delete",
  name: string
): Promise<boolean> {
  const running = await endUnlessBusy(() => end(false));
  if (running === undefined) return true;
  if (!(await confirmWithOwner(stopRunningQuestion([{ name, running }], action)))) return false;
  await end(true);
  return true;
}

export async function eachArchived(
  ids: ReadonlyArray<string>,
  call: (id: string) => Promise<void>
): Promise<void> {
  const queue = [...ids];
  let failure: unknown = null;
  const worker = async () => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      try {
        await call(id);
      } catch (cause) {
        failure ??= cause;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
  if (failure !== null) throw failure;
}

export async function restoreArchivedSessions(sessionIds: ReadonlyArray<string>): Promise<void> {
  try {
    await eachArchived(sessionIds, takeSessionBack);
  } finally {
    await reloadSessionLists();
  }
}

export async function permanentlyDeleteArchivedSessions(
  sessionIds: ReadonlyArray<string>
): Promise<void> {
  const busy = new Map<string, BusyChat>();
  let failure: { readonly cause: unknown } | undefined;
  const attempt = async (calls: Promise<void>) => {
    try {
      await calls;
    } catch (cause) {
      failure ??= { cause };
    }
  };
  await attempt(
    eachArchived(sessionIds, async (sessionId) => {
      const running = await endUnlessBusy(() =>
        permanentlyDeleteSessionApi(sessionId, { stop: false })
      );
      if (running === undefined) dropArchivedSession(sessionId);
      else busy.set(sessionId, { name: archivedNameOf(sessionId), running });
    })
  );
  const busyIds = sessionIds.filter((sessionId) => busy.has(sessionId));
  const chats = busyIds.flatMap((sessionId) => busy.get(sessionId) ?? []);
  if (chats.length > 0 && (await confirmWithOwner(stopRunningQuestion(chats, "delete")))) {
    await attempt(
      eachArchived(busyIds, async (sessionId) => {
        await permanentlyDeleteSessionApi(sessionId, { stop: true });
        dropArchivedSession(sessionId);
      })
    );
  }
  if (failure !== undefined) throw failure.cause;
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
    up_to_message_id: sourceMessageId
  });
  await refreshSessions();
  await switchSession(branched.session_id);
}
