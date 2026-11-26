import { activeRunId } from "@arden-hq/protocol/sessions";
import { REVERT_TO, SESSION_TARGET } from "@arden-hq/protocol/sessions";
import { appendError } from "@/actions/_shared";
import { takeTypedTerminalNote } from "@/stores/arden-terminals";
import {
  RUN_NOT_FOUND,
  cancelRun,
  getActiveRunsApi,
  receiptRunId,
  sendChatMessageApi
} from "@/api/chat";
import { isApiRejection } from "@/api/core";
import type { ChatReplyContext, ChatSentFrom } from "@arden-hq/protocol/chat";
import { isForegroundRunStatus } from "@arden-hq/protocol/runs";
import { revertSessionApi } from "@/api/sessions";
import { getState, setState, type UiMessageImage } from "@/stores";
import { jumpToLatest } from "@/actions/messageJump";
import { reduceRunCompleted, reduceRunFailed, reduceRunStarted } from "@/stores/run-lifecycle";
import { withoutEditFence } from "@/stores/local-transcript";
import { endTurn } from "@/stores/transcript-projection-helpers";
import { provisionSession } from "@/actions/sessions";
import { refreshSessionSync } from "@/session-sync/client";
import { userErrorText } from "@/lib/format/userErrorText";
import { showNotice } from "@/lib/toast/toast";
import { sessionById } from "@/stores/session-sets";
import type { State } from "@/stores/types";
import {
  composerDraftKey,
  draftFor,
  withAddedFiles,
  type ComposerDraft
} from "@/stores/composer-draft";
import { turnMeta } from "@/stores/turn-meta";
import { userRow } from "@/stores/ui-message";

interface SendMessageOptions {
  editDraft?: ComposerDraft | undefined;
  clientId?: string | undefined;
  fromQueue?: boolean | undefined;
  images?: ReadonlyArray<UiMessageImage> | undefined;
  replyTo?: ReadonlyArray<ChatReplyContext> | undefined;
  sentFrom?: ChatSentFrom | undefined;
}

const pendingHomeSessionCreations = new Map<number, Promise<string>>();

async function resolveHomeMessageSession(): Promise<string | null> {
  const initial = getState();
  const draftId = initial.pendingNewChatDraftId;
  let creation = pendingHomeSessionCreations.get(draftId);
  if (!creation) {
    creation = provisionSession(initial.pendingNewChatSpaceId).then(
      (session) => session.session_id
    );
    pendingHomeSessionCreations.set(draftId, creation);
  }
  try {
    const sessionId = await creation;
    const latest = getState();
    const stillOwnsDraft =
      latest.pendingNewChatDraftId === draftId &&
      (latest.currentSessionId === null || latest.currentSessionId === sessionId) &&
      latest.spaces.openSpaceKey === null &&
      latest.workspace === null;
    if (stillOwnsDraft && latest.currentSessionId === null) {
      latest.setCurrentSession(sessionId);
      getState().setHistory([]);
    }
    return sessionId;
  } catch (error) {
    getState().setError(userErrorText(error));
    return null;
  } finally {
    if (pendingHomeSessionCreations.get(draftId) === creation) {
      pendingHomeSessionCreations.delete(draftId);
    }
  }
}

function markMessageRunStarted(
  sessionId: string,
  runId: string | null,
  turnId: string | null
): void {
  setState((state) => {
    if (state.currentSessionId !== null) {
      return reduceRunStarted(state, { runId, turnId, sessionId });
    }
    const activeRunSessionIds = new Set(state.activeRunSessionIds);
    activeRunSessionIds.add(sessionId);
    return { activeRunSessionIds };
  });
}

async function adoptRunForUnknownSend(
  sessionId: string,
  clientId: string,
  optimisticTurnId: string | null
): Promise<boolean> {
  try {
    const { activeRuns } = await getActiveRunsApi();
    const run = activeRuns.find(
      (candidate) =>
        candidate.sessionId === sessionId &&
        candidate.turnId === clientId &&
        isForegroundRunStatus(candidate.status)
    );
    if (!run) return false;
    markMessageRunStarted(sessionId, run.runId, optimisticTurnId);
    refreshSessionSync({ sessionId });
    return true;
  } catch {
    return false;
  }
}

function markMessageRunFailed(sessionId: string): void {
  const current = getState();
  if (current.currentSessionId === sessionId) {
    endTurn(current, { endedAt: Date.now(), turnId: current.currentTurnId });
  }
  setState((state) => {
    if (state.currentSessionId !== null) {
      return reduceRunFailed(state, {
        runId: null,
        turnId: state.currentTurnId,
        sessionId
      });
    }
    const activeRunSessionIds = new Set(state.activeRunSessionIds);
    activeRunSessionIds.delete(sessionId);
    return { activeRunSessionIds };
  });
}

export async function sendMessage(
  text: string,
  options: SendMessageOptions = {}
): Promise<boolean> {
  const trimmedText = text.trim();
  const images = options.images ?? [];
  if (!trimmedText && images.length === 0) return false;

  const currentSessionId = getState().currentSessionId;
  const sendSessionId = currentSessionId ?? (await resolveHomeMessageSession());
  if (!sendSessionId) return false;

  const s = getState();
  const editing = s.currentSessionId === sendSessionId && s.editingId && !options.fromQueue;

  if (editing && s.editingId && !options.fromQueue) {
    const editingId = s.editingId;
    try {
      await cancelActiveRunForEdit(sendSessionId);
      await revertSessionApi({
        target: { kind: SESSION_TARGET.session, session_id: sendSessionId },
        to: { kind: REVERT_TO.message, message_id: editingId }
      });
    } catch (error) {
      restoreEditDraft(sendSessionId, options.editDraft, text, images);
      if (getState().currentSessionId === sendSessionId) {
        appendError(userErrorText(error));
      }
      return false;
    }
    if (getState().currentSessionId === sendSessionId) {
      s.truncateFrom(editingId);
      s.setEditingId(null);
    } else {
      setState((state) => {
        const cached = state.sessionCache.get(sendSessionId);
        if (!cached || cached.editingId !== editingId) return {};
        const sessionCache = new Map(state.sessionCache);
        sessionCache.set(sendSessionId, { ...cached, editingId: null });
        return { sessionCache };
      });
    }
  }

  const terminalNote = options.fromQueue ? undefined : takeTypedTerminalNote(sendSessionId);
  const messageText =
    terminalNote === undefined ? trimmedText : `${trimmedText}\n\n${terminalNote}`;

  const userMessageId = options.clientId ?? crypto.randomUUID();
  const isForeground = getState().currentSessionId === sendSessionId;
  if (isForeground) {
    s.appendLocalMessage(
      userRow({
        id: userMessageId,
        turnId: userMessageId,
        sourceMessageId: userMessageId,
        content: messageText,
        images: [...images],
        replyTo: options.replyTo ?? null,
        turn: turnMeta({ startedAt: Date.now(), endedAt: null, durationMs: null })
      })
    );
  }
  if (isForeground) jumpToLatest("glide");
  const optimisticTurnId = userMessageId;
  markMessageRunStarted(sendSessionId, null, optimisticTurnId);

  const sendClientId = userMessageId;
  try {
    const response = await sendChatMessageApi({
      message: messageText,
      sessionId: sendSessionId,
      clientId: sendClientId,
      ...(images.length === 0 ? {} : { images }),
      ...(options.replyTo === undefined ? {} : { replyTo: options.replyTo }),
      ...(options.sentFrom === undefined ? {} : { sentFrom: options.sentFrom })
    });
    markMessageRunStarted(sendSessionId, receiptRunId(response), optimisticTurnId);
    refreshSessionSync({ sessionId: sendSessionId });
    return true;
  } catch (error) {
    if (
      !isApiRejection(error) &&
      (await adoptRunForUnknownSend(sendSessionId, sendClientId, optimisticTurnId))
    ) {
      return true;
    }
    markMessageRunFailed(sendSessionId);
    if (editing) restoreEditDraft(sendSessionId, options.editDraft, text, images);
    if (getState().currentSessionId === sendSessionId) {
      if (options.fromQueue || editing) {
        getState().removeLocalMessage(userMessageId);
      }
      if (editing) {
        setState((state) => ({ localTranscript: withoutEditFence(state.localTranscript) }));
      }
      appendError(userErrorText(error));
    }
    return false;
  }
}

function restoreEditDraft(
  sessionId: string,
  submitted: ComposerDraft | undefined,
  text: string,
  images: ReadonlyArray<UiMessageImage>
): void {
  const state = getState();
  const key = composerDraftKey(sessionId);
  const current = draftFor(state, key);
  const restored = submitted ?? { ...current, text, images: [...images], files: [] };
  state.patchComposerDraft(key, {
    text: [restored.text, current.text].filter(Boolean).join("\n\n"),
    images: [...restored.images, ...current.images],
    files: withAddedFiles(restored.files, current.files),
    replyTo: current.replyTo ?? restored.replyTo
  });
  if (state.currentSessionId !== sessionId) {
    showNotice(
      {
        title: "Couldn’t confirm the edit was sent",
        detail: "Your text is saved in the original chat’s draft.",
        status: { word: "not confirmed", tone: "danger" }
      },
      `edit-send-fail:${sessionId}`
    );
  }
}

function activeRunForEdit(state: State, sessionId: string) {
  const session = sessionById(state.sessions, sessionId);
  const listedRunId = session === undefined ? null : activeRunId(session.run);
  const runId =
    state.currentSessionId === sessionId ? (state.currentRunId ?? listedRunId) : listedRunId;
  const active =
    runId !== null ||
    state.activeRunSessionIds.has(sessionId) ||
    (state.currentSessionId === sessionId && state.running);
  return { runId, active };
}

export function editStopsRun(state: State, sessionId: string): boolean {
  return activeRunForEdit(state, sessionId).active;
}

async function cancelActiveRunForEdit(sessionId: string): Promise<void> {
  const state = getState();
  const { runId, active } = activeRunForEdit(state, sessionId);
  if (!active) return;

  try {
    await cancelRun(runId, sessionId, { holdQueue: true });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== RUN_NOT_FOUND) throw error;
  }

  const latest = getState();
  setState((current) =>
    reduceRunCompleted(current, {
      runId,
      turnId: latest.currentSessionId === sessionId ? latest.currentTurnId : null,
      sessionId
    })
  );
}
