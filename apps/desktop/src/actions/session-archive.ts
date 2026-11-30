import { SESSION_NAME } from "@arden-hq/protocol/sessions";
import { EMPTY_COMPOSER_DRAFT, composerDraftKey } from "@/stores/composer-draft";
import { listWords } from "@arden-hq/std/count";
import { refreshQuestions } from "@/stores/questions";
import type { ChatRunningWork } from "@arden-hq/protocol/sessions";
import {
  archiveSessionApi,
  permanentlyDeleteSessionApi,
  restoreSessionApi,
  runningWorkOf
} from "@/api/sessions";
import { showNotice } from "@/lib/toast/toast";
import { getState } from "@/stores";
import { sessionById } from "@/stores/session-sets";
import { archivedSessionsRemote, automationsRemote } from "@/stores/server-lists";
import { refreshOpenSpaceDetail } from "@/actions/spaces/records";
import {
  archivedChatName,
  chatName,
  isConversationSession
} from "@/domain/chat/sessionPresentation";
import { stopRunningQuestion, type BusyChat } from "@/domain/chat/runningWork";
import { archiveChatQuestion } from "@/domain/automation/automationFilters";
import { confirmWithOwner } from "@/lib/desktop/ask";
import { fetchAutomations } from "@/actions/automations";
import { releasePrimarySession, suppressPrimarySession } from "@/stores/suppressed-sessions";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { refreshSessions, reloadSessionLists } from "@/actions/session-roster";
import { goToNewSessionHome, switchSession } from "@/actions/sessions";

export async function archiveSession(sessionId: string): Promise<void> {
  suppressPrimarySession(sessionId);
  const s = getState();
  const title = chatName(
    sessionById(s.sessions, sessionId) ?? { name: { kind: SESSION_NAME.unnamed } }
  );
  const wasOpen = s.currentSessionId === sessionId;
  const remaining = s.sessions.filter((sess) => sess.session_id !== sessionId);
  const deleted = (automationsRemote.get() ?? []).filter(
    (automation) => automation.chat.kind !== "none" && automation.chat.session_id === sessionId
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
  const latest = getState();
  if (latest.prefs.pinnedSessionIds.includes(sessionId)) {
    latest.setPref(
      "pinnedSessionIds",
      latest.prefs.pinnedSessionIds.filter((id) => id !== sessionId)
    );
  }
  archivedSessionsRemote.clear();
  if (latest.currentSessionId === sessionId && latest.pendingSessionId === null) {
    const nextSession = latest.sessions.find(
      (session) => session.session_id !== sessionId && isConversationSession(session)
    );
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
  releasePrimarySession(sessionId);
  dropArchivedSession(sessionId);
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
  return session === undefined
    ? chatName({ name: { kind: SESSION_NAME.unnamed } })
    : archivedChatName(session);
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

export async function confirmArchiveChat(sessionId: string): Promise<boolean> {
  const question = archiveChatQuestion(automationsRemote.get() ?? [], sessionId);
  return question === null || (await confirmWithOwner(question));
}
