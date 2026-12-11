import { activeRunId, REVERT_TO, SESSION_TARGET } from "@arden-hq/protocol/sessions";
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
import {
  CHAT_RECEIPT_STATUS,
  type ChatReplyContext,
  type ChatSentFrom
} from "@arden-hq/protocol/chat";
import { isForegroundRunStatus } from "@arden-hq/protocol/runs";
import { revertSessionApi } from "@/api/sessions";
import { getState, setState, type UiMessageImage } from "@/stores";
import { jumpToLatest } from "@/actions/messageJump";
import { reduceRunFailed, reduceRunStarted } from "@/stores/run-lifecycle";
import { withoutEditFence } from "@/stores/local-transcript";
import { reduceAppendLocalMessage, reduceTruncateFrom } from "@/stores/transcript-actions";
import { provisionSession } from "@/actions/sessions";
import { refreshSessionSync, refreshSessionSyncIfDisconnected } from "@/session-sync/client";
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
import { turnMeta, userRow } from "@/stores/ui-message";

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
    if (
      latest.pendingNewChatDraftId === draftId &&
      latest.currentSessionId === null &&
      latest.spaces.openSpaceKey === null &&
      latest.workspace === null
    ) {
      latest.setCurrentSession(sessionId);
      getState().setHistory([]);
    }
    return sessionId;
  } catch (error) {
    getState().setError(userErrorText(error));
    return null;
  } finally {
    if (pendingHomeSessionCreations.get(draftId) === creation)
      pendingHomeSessionCreations.delete(draftId);
  }
}

function updateRunState(
  sessionId: string,
  started: boolean,
  runId: string | null,
  turnId: string | null
): void {
  setState((state) => {
    if (state.currentSessionId !== null)
      return started
        ? reduceRunStarted(state, { runId, turnId, sessionId })
        : reduceRunFailed(state, { runId: null, turnId: state.currentTurnId, sessionId });
    const activeRunSessionIds = new Set(state.activeRunSessionIds);
    if (started) activeRunSessionIds.add(sessionId);
    else activeRunSessionIds.delete(sessionId);
    return { activeRunSessionIds };
  });
}

async function adoptRunForUnknownSend(
  sessionId: string,
  clientId: string,
  optimisticTurnId: string | null
): Promise<boolean> {
  try {
    const { active_runs } = await getActiveRunsApi();
    const run = active_runs.find(
      (candidate) =>
        candidate.session_id === sessionId &&
        candidate.turn_id === clientId &&
        isForegroundRunStatus(candidate.status)
    );
    if (!run) return false;
    updateRunState(sessionId, true, run.run_id, optimisticTurnId);
    refreshSessionSync({ sessionId });
    return true;
  } catch {
    return false;
  }
}

export async function sendMessage(
  text: string,
  options: SendMessageOptions = {}
): Promise<boolean> {
  const [trimmedText, images] = [text.trim(), options.images ?? []];
  if (!trimmedText && images.length === 0) return false;
  const sendSessionId = getState().currentSessionId ?? (await resolveHomeMessageSession());
  if (!sendSessionId) return false;

  const s = getState();
  const editingId = s.currentSessionId === sendSessionId && !options.fromQueue ? s.editingId : null;
  const priorRun = editingId ? activeRunForEdit(s, sendSessionId) : null;
  const rollback = editingId
    ? {
        messages: s.messages,
        order: s.order,
        transcriptDisplay: s.transcriptDisplay,
        activityItemIndex: s.activityItemIndex,
        activityChildrenIndex: s.activityChildrenIndex,
        sessionView: s.sessionView,
        localTranscript: s.localTranscript,
        editingId
      }
    : null;

  const terminalNote = options.fromQueue ? undefined : takeTypedTerminalNote(sendSessionId);
  const messageText =
    terminalNote === undefined ? trimmedText : `${trimmedText}\n\n${terminalNote}`;
  const userMessageId = options.clientId ?? crypto.randomUUID();
  const optimisticRow = userRow({
    id: userMessageId,
    turnId: userMessageId,
    sourceMessageId: userMessageId,
    content: messageText,
    images: [...images],
    replyTo: options.replyTo ?? null,
    turn: turnMeta({ startedAt: Date.now(), endedAt: null, durationMs: null })
  });
  let appendedOnStage = false;
  setState((state) => {
    let working = state;
    let patch: Partial<State> = {};
    if (state.currentSessionId === sendSessionId) {
      appendedOnStage = true;
      if (editingId) {
        const truncated = reduceTruncateFrom(working, editingId);
        working = { ...working, ...truncated, editingId: null };
        patch = { ...patch, ...truncated, editingId: null };
      }
      const appended = reduceAppendLocalMessage(working, optimisticRow);
      working = { ...working, ...appended };
      patch = { ...patch, ...appended };
    }
    const runPatch =
      working.currentSessionId !== null
        ? reduceRunStarted(working, {
            runId: null,
            turnId: userMessageId,
            sessionId: sendSessionId
          })
        : { activeRunSessionIds: new Set(working.activeRunSessionIds).add(sendSessionId) };
    return { ...patch, ...runPatch };
  });
  if (appendedOnStage) jumpToLatest("glide");

  if (editingId) {
    try {
      await cancelActiveRunForEdit(
        sendSessionId,
        priorRun ?? activeRunForEdit(getState(), sendSessionId)
      );
      await revertSessionApi({
        target: { kind: SESSION_TARGET.session, session_id: sendSessionId },
        to: { kind: REVERT_TO.message, message_id: editingId }
      });
    } catch (error) {
      restoreEditDraft(sendSessionId, options.editDraft, text, images);
      if (rollback !== null && getState().currentSessionId === sendSessionId) {
        setState((state) => ({
          ...rollback,
          ...reduceRunFailed(state, {
            runId: null,
            turnId: state.currentTurnId,
            sessionId: sendSessionId
          })
        }));
        appendError(userErrorText(error));
      } else {
        updateRunState(sendSessionId, false, null, null);
      }
      return false;
    }
  }

  try {
    const response = await sendChatMessageApi({
      message: messageText,
      sessionId: sendSessionId,
      clientId: userMessageId,
      ...(images.length === 0 ? {} : { images }),
      ...(options.replyTo === undefined ? {} : { replyTo: options.replyTo }),
      ...(options.sentFrom === undefined ? {} : { sentFrom: options.sentFrom })
    });
    const queued = response.status === CHAT_RECEIPT_STATUS.queued;
    const runTurnId = queued ? getState().currentTurnId : userMessageId;
    updateRunState(sendSessionId, true, receiptRunId(response), runTurnId);
    if (editingId !== null || queued) refreshSessionSync({ sessionId: sendSessionId });
    else refreshSessionSyncIfDisconnected({ sessionId: sendSessionId });
    return true;
  } catch (error) {
    if (
      !isApiRejection(error) &&
      (await adoptRunForUnknownSend(sendSessionId, userMessageId, userMessageId))
    )
      return true;
    const current = getState();
    if (current.currentSessionId === sendSessionId)
      current.endTurn(Date.now(), current.currentTurnId);
    updateRunState(sendSessionId, false, null, null);
    if (editingId) restoreEditDraft(sendSessionId, options.editDraft, text, images);
    if (getState().currentSessionId === sendSessionId) {
      if (options.fromQueue || editingId) getState().removeLocalMessage(userMessageId);
      if (editingId)
        setState((state) => ({ localTranscript: withoutEditFence(state.localTranscript) }));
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
  const [state, key] = [getState(), composerDraftKey(sessionId)];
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
  return {
    runId,
    active:
      runId !== null ||
      state.activeRunSessionIds.has(sessionId) ||
      (state.currentSessionId === sessionId && state.running)
  };
}

export const editStopsRun = (state: State, sessionId: string): boolean =>
  activeRunForEdit(state, sessionId).active;

async function cancelActiveRunForEdit(
  sessionId: string,
  target: { readonly runId: string | null; readonly active: boolean }
): Promise<void> {
  if (!target.active) return;
  try {
    await cancelRun(target.runId, sessionId, { holdQueue: true });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== RUN_NOT_FOUND) throw error;
  }
}
