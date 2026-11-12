import { QUEUE_CAP } from "@/stores/queue-cap";
import {
  persistQueuedMove,
  queueRestoreVerdict,
  runQueueWrite,
  waitForQueueWrites
} from "@/actions/queue";
import { takeTypedTerminalNote } from "@/stores/arden-terminals";
import {
  cancelQueuedMessageApi,
  cancelRun,
  enqueueMessageApi,
  getActiveRunsApi,
  sendChatMessageApi
} from "@/api/chat";
import { isApiRejection } from "@/api/core";
import type { ChatReplyContext, ChatSentFrom } from "@arden-hq/protocol/chat";
import { isForegroundRunStatus } from "@arden-hq/protocol/runs";
import { revertSessionApi } from "@/api/sessions";
import {
  getState,
  setState,
  type BackgroundAgent,
  type QueuedMessage,
  type UiMessage,
  type UiMessageImage
} from "@/stores";
import { moduleState } from "@/lib/data/moduleState";
import { jumpToLatest } from "@/actions/messageJump";
import {
  reduceRunCompleted,
  reduceRunFailed,
  reduceRunStarted,
  reduceRunStopCleared,
  reduceRunStopRequested
} from "@/stores/run-lifecycle";
import { clearCachedStoppingRun } from "@/stores/session-cache";
import { backgroundAgentKey } from "@/stores/background-agent-domain";
import { canAddPendingSteer } from "@/stores/pending-steers";
import { withoutEditFence, withoutLocalRow } from "@/stores/local-transcript";
import { endTurn } from "@/stores/transcript-projection-helpers";
import { provisionSession } from "@/actions/sessions";
import { refreshSessionSync } from "@/session-sync/client";
import {
  createPendingSteerRetryScheduler,
  pendingSteerIdentityKey,
  type PendingSteerIdentity,
  type PendingSteerRetryScheduler
} from "@/actions/pending-steer-retry";
import { userErrorText } from "@/lib/format/userErrorText";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { showNotice } from "@/lib/toast/toast";
import { sessionById } from "@/stores/session-sets";
import type { State } from "@/stores/types";
import {
  composerDraftKey,
  draftFor,
  withAddedFiles,
  type ComposerDraft
} from "@/stores/composer-draft";

interface SendMessageOptions {
  editDraft?: ComposerDraft | undefined;
  meta?: boolean | undefined;
  clientId?: string | undefined;
  fromQueue?: boolean | undefined;
  images?: ReadonlyArray<UiMessageImage> | undefined;
  replyTo?: ReadonlyArray<ChatReplyContext> | undefined;
  recipe?: string | undefined;
  sentFrom?: ChatSentFrom | undefined;
}

const pendingHomeSessionCreations = new Map<number, Promise<string>>();
interface SteerRecovery {
  drain: Promise<void> | null;
  readonly requests: Map<string, PendingSteerIdentity>;
  readonly active: Set<string>;
  readonly retries: PendingSteerRetryScheduler;
}
const steerRecovery = moduleState<SteerRecovery>(
  () => ({
    drain: null,
    requests: new Map(),
    active: new Set(),
    retries: createRetryScheduler()
  }),
  (recovery) => {
    recovery.retries.reset();
    recovery.requests.clear();
    recovery.active.clear();
  }
);

function createRetryScheduler(): PendingSteerRetryScheduler {
  return createPendingSteerRetryScheduler({
    onDue: (identities) => {
      void requestPendingSteerRecovery(identities);
    }
  });
}

function findPendingSteer(identity: PendingSteerIdentity) {
  return getState().pendingSteers.find(
    (pendingSteer) =>
      pendingSteer.sessionId === identity.sessionId && pendingSteer.message.id === identity.clientId
  );
}

function discardRejectedSteerBubble(identity: PendingSteerIdentity): void {
  const state = getState();
  if (state.currentSessionId === identity.sessionId) {
    state.removeLocalMessage(identity.clientId);
    return;
  }
  setState((latest) => {
    const cached = latest.sessionCache.get(identity.sessionId);
    if (!cached?.messages.has(identity.clientId)) return {};
    const messages = new Map(cached.messages);
    messages.delete(identity.clientId);
    const sessionCache = new Map(latest.sessionCache);
    sessionCache.set(identity.sessionId, {
      ...cached,
      messages,
      order: cached.order.filter((id) => id !== identity.clientId),
      localTranscript: withoutLocalRow(cached.localTranscript, identity.clientId)
    });
    return { sessionCache };
  });
}

function settlePendingSteer(
  identity: PendingSteerIdentity,
  options: {
    removeTracking: boolean;
    discardBubble: boolean;
    refreshHistory: boolean;
  }
): void {
  steerRecovery().retries.settled(identity);
  if (options.removeTracking) getState().removePendingSteer(identity);
  if (options.discardBubble) discardRejectedSteerBubble(identity);
  if (options.refreshHistory) refreshSessionSync({ sessionId: identity.sessionId });
}

async function recoverPendingSteer(identity: PendingSteerIdentity): Promise<void> {
  const pendingSteer = findPendingSteer(identity);
  if (pendingSteer === undefined) {
    steerRecovery().retries.settled(identity);
    return;
  }
  try {
    const response = await sendChatMessageApi({
      message: pendingSteer.message.content,
      sessionId: identity.sessionId,
      clientId: identity.clientId,
      ...(pendingSteer.approvalMode === undefined
        ? {}
        : { approvalMode: pendingSteer.approvalMode }),
      ...(pendingSteer.approvalReply === undefined
        ? {}
        : { approvalReply: pendingSteer.approvalReply }),
      ...(pendingSteer.message.images === undefined ? {} : { images: pendingSteer.message.images }),
      ...(pendingSteer.message.replyTo === undefined
        ? {}
        : { replyTo: pendingSteer.message.replyTo }),
      ...(pendingSteer.message.sentFrom === undefined
        ? {}
        : { sentFrom: pendingSteer.message.sentFrom })
    });
    if (getState().currentSessionId === identity.sessionId) {
      getState().removeQueuedMessage(identity.clientId);
    }
    if (response.status === "queued") {
      steerRecovery().retries.settled(identity);
      return;
    }
    settlePendingSteer(identity, {
      removeTracking: true,
      discardBubble: false,
      refreshHistory: true
    });
  } catch (error) {
    if (!isApiRejection(error)) {
      steerRecovery().retries.ambiguous(identity);
      return;
    }
    settlePendingSteer(identity, {
      removeTracking: true,
      discardBubble: true,
      refreshHistory: true
    });
  }
}

async function drainPendingSteerRecoveryRequests(): Promise<void> {
  while (steerRecovery().requests.size > 0) {
    const next = steerRecovery().requests.entries().next();
    if (next.done) break;
    const [key, identity] = next.value;
    steerRecovery().requests.delete(key);
    steerRecovery().active.add(key);
    try {
      await recoverPendingSteer(identity);
    } finally {
      steerRecovery().active.delete(key);
    }
  }
}

function requestPendingSteerRecovery(identities: PendingSteerIdentity[]): Promise<void> {
  for (const identity of identities) {
    const key = pendingSteerIdentityKey(identity);
    if (!steerRecovery().active.has(key)) steerRecovery().requests.set(key, identity);
  }
  const state = steerRecovery();
  if (state.drain) return state.drain;
  const drain = drainPendingSteerRecoveryRequests().finally(() => {
    if (state.drain === drain) state.drain = null;
  });
  state.drain = drain;
  return drain;
}

export function recoverPendingSteers(): Promise<void> {
  return requestPendingSteerRecovery(
    getState().pendingSteers.map((pendingSteer) => ({
      sessionId: pendingSteer.sessionId,
      clientId: pendingSteer.message.id
    }))
  );
}

async function resolveHomeMessageSession(): Promise<string | null> {
  const initial = getState();
  const draftId = initial.pendingNewChatDraftId;
  let creation = pendingHomeSessionCreations.get(draftId);
  if (!creation) {
    creation = provisionSession(initial.pendingNewChatSpaceId, {}).then(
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
      await revertSessionApi(sendSessionId, { messageId: editingId });
    } catch (error) {
      restoreEditDraft(sendSessionId, options.editDraft, text, images);
      if (getState().currentSessionId === sendSessionId) {
        s.appendLocalMessage({
          id: crypto.randomUUID(),
          role: "error",
          content: userErrorText(error)
        });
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

  const terminalNote =
    options.meta || options.fromQueue ? undefined : takeTypedTerminalNote(sendSessionId);
  const messageText =
    terminalNote === undefined ? trimmedText : `${trimmedText}\n\n${terminalNote}`;

  const userMessageId = options.clientId ?? crypto.randomUUID();
  const isForeground = getState().currentSessionId === sendSessionId;
  if (isForeground && !options.meta) {
    s.appendLocalMessage({
      id: userMessageId,
      role: "user",
      turnId: userMessageId,
      sourceMessageId: userMessageId,
      content: messageText,
      ...(images.length === 0 ? {} : { images: [...images] }),
      ...(options.replyTo === undefined ? {} : { replyTo: options.replyTo }),
      ...(options.recipe === undefined ? {} : { recipe: options.recipe }),
      turn: { startedAt: Date.now(), endedAt: null, durationMs: null }
    });
  }
  if (isForeground) jumpToLatest("glide");
  const optimisticTurnId = options.meta ? null : userMessageId;
  markMessageRunStarted(sendSessionId, null, optimisticTurnId);

  const sendClientId = options.meta ? `focus:${Date.now()}` : userMessageId;
  try {
    const response = await sendChatMessageApi({
      message: messageText,
      sessionId: sendSessionId,
      clientId: sendClientId,
      ...(images.length === 0 ? {} : { images }),
      ...(options.replyTo === undefined ? {} : { replyTo: options.replyTo }),
      ...(options.recipe === undefined ? {} : { recipe: options.recipe }),
      ...(options.sentFrom === undefined ? {} : { sentFrom: options.sentFrom })
    });
    markMessageRunStarted(sendSessionId, response.runId, optimisticTurnId);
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
      if ((options.fromQueue || editing) && !options.meta) {
        getState().removeLocalMessage(userMessageId);
      }
      if (editing) {
        setState((state) => ({ localTranscript: withoutEditFence(state.localTranscript) }));
      }
      s.appendLocalMessage({
        id: crypto.randomUUID(),
        role: "error",
        content: userErrorText(error)
      });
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
    replyTo: current.replyTo ?? restored.replyTo,
    recipe: current.recipe ?? restored.recipe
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

interface EnqueueMessageOptions {
  meta?: boolean | undefined;
  sentFrom?: ChatSentFrom | undefined;
  images?: ReadonlyArray<UiMessageImage> | undefined;
}

export async function enqueueMessage(
  text: string,
  options: EnqueueMessageOptions = {}
): Promise<void> {
  const s = getState();
  const sessionId = s.currentSessionId;
  const trimmed = text.trim();
  const images = options.images ?? [];
  if (sessionId === null) return;
  if ((!trimmed && images.length === 0) || s.queuedMessages.length >= QUEUE_CAP) return;
  const clientId = crypto.randomUUID();
  s.addQueuedMessage({
    clientId,
    text: trimmed,
    ...(images.length === 0 ? {} : { images: [...images] }),
    meta: options.meta,
    sentFrom: options.sentFrom,
    status: "pending",
    enqueuedAt: Date.now()
  });
  try {
    await runQueueWrite(sessionId, () =>
      enqueueMessageApi({
        sessionId,
        clientId,
        message: trimmed,
        ...(options.sentFrom === undefined ? {} : { sentFrom: options.sentFrom }),
        ...(images.length === 0 ? {} : { images })
      })
    );
  } catch (error) {
    if (!isApiRejection(error)) return;
    getState().removeQueuedMessage(clientId);
    if (getState().currentSessionId !== sessionId) return;
    getState().appendLocalMessage({
      id: crypto.randomUUID(),
      role: "error",
      content: userErrorText(error)
    });
  }
}

export async function steerMessage(
  text: string,
  options: EnqueueMessageOptions & {
    clientId?: string | undefined;
    replyTo?: ReadonlyArray<ChatReplyContext> | undefined;
    approvalReply?: { readonly runId: string; readonly toolId: string } | undefined;
  } = {}
): Promise<boolean> {
  const s = getState();
  if (!s.currentSessionId) return false;
  const sessionId = s.currentSessionId;
  const trimmed = text.trim();
  const images = options.images ?? [];
  if (!trimmed && images.length === 0) return false;
  const clientId = options.clientId ?? (options.meta ? `focus:${Date.now()}` : crypto.randomUUID());
  if (!options.meta && !canAddPendingSteer(s.pendingSteers, { sessionId, clientId })) {
    s.appendLocalMessage({
      id: crypto.randomUUID(),
      role: "error",
      content: "Too many messages are waiting to sync. Reconnect to Arden and try again."
    });
    return false;
  }
  if (!options.meta) {
    const turnId = s.currentTurnId;
    const message = {
      id: clientId,
      role: "user",
      ...(turnId === null ? {} : { turnId }),
      sourceMessageId: clientId,
      content: trimmed,
      startsTurn: false,
      turn: { startedAt: Date.now(), endedAt: null, durationMs: null },
      ...(images.length === 0 ? {} : { images: [...images] }),
      ...(options.replyTo === undefined ? {} : { replyTo: options.replyTo }),
      ...(options.sentFrom === undefined ? {} : { sentFrom: options.sentFrom })
    } satisfies UiMessage;
    if (
      !s.addPendingSteer({
        sessionId,
        message,
        ...(options.approvalReply === undefined ? {} : { approvalReply: options.approvalReply })
      })
    ) {
      s.appendLocalMessage({
        id: crypto.randomUUID(),
        role: "error",
        content:
          "Couldn’t send this message because Arden couldn’t save it for reload recovery. Try a smaller attachment or restart Arden."
      });
      return false;
    }
    s.appendLocalMessage(message);
    jumpToLatest("glide");
  }
  try {
    const response = await sendChatMessageApi({
      message: trimmed,
      sessionId,
      clientId,
      ...(options.approvalReply === undefined ? {} : { approvalReply: options.approvalReply }),
      ...(images.length === 0 ? {} : { images }),
      ...(options.replyTo === undefined ? {} : { replyTo: options.replyTo }),
      ...(options.sentFrom === undefined ? {} : { sentFrom: options.sentFrom })
    });
    if (response.status === "queued") {
      if (!options.meta) steerRecovery().retries.settled({ sessionId, clientId });
      return true;
    }
    if (!options.meta) {
      settlePendingSteer(
        { sessionId, clientId },
        {
          removeTracking: true,
          discardBubble: false,
          refreshHistory: false
        }
      );
    }
    refreshSessionSync({ sessionId });
    return true;
  } catch (error) {
    const latest = getState();
    if (!options.meta) {
      if (isApiRejection(error)) {
        settlePendingSteer(
          { sessionId, clientId },
          {
            removeTracking: true,
            discardBubble: true,
            refreshHistory: true
          }
        );
      } else {
        steerRecovery().retries.ambiguous({ sessionId, clientId });
        if (options.approvalReply !== undefined) return true;
      }
    }
    if (latest.currentSessionId !== sessionId) return false;
    latest.appendLocalMessage({
      id: crypto.randomUUID(),
      role: "error",
      content: userErrorText(error)
    });
    return false;
  }
}

export function cancelQueuedMessage(clientId: string): void {
  const sessionId = getState().currentSessionId;
  getState().removeQueuedMessage(clientId);
  if (sessionId === null) return;
  void runQueueWrite(sessionId, () => cancelQueuedMessageApi(sessionId, clientId)).catch(
    () => undefined
  );
}

export function cancelQueuedMessageUndoable(clientId: string, notice: { title: string }): void {
  const state = getState();
  const sessionId = state.currentSessionId;
  const index = state.queuedMessages.findIndex((item) => item.clientId === clientId);
  const message = state.queuedMessages[index];
  cancelQueuedMessage(clientId);
  if (sessionId === null || message === undefined || message.status === "sending") return;
  showNotice({
    title: notice.title,
    action: {
      label: "Undo",
      onClick: () => {
        const latest = getState();
        const verdict = queueRestoreVerdict({
          sameSession: latest.currentSessionId === sessionId,
          alreadyQueued: latest.queuedMessages.some((item) => item.clientId === clientId),
          queueLength: latest.queuedMessages.length
        });
        if (verdict === "stale") return;
        if (verdict === "full") {
          showNotice({ title: "The queue is full, so it stays where it is" });
          return;
        }
        void restoreQueuedMessage(sessionId, message, index).then((restored) => {
          if (!restored) showNotice({ title: "Could not put it back in the queue" });
        });
      }
    }
  });
}

async function restoreQueuedMessage(
  sessionId: string,
  message: QueuedMessage,
  index: number
): Promise<boolean> {
  getState().addQueuedMessage({ ...message, status: "pending" });
  if (!getState().queuedMessages.some((item) => item.clientId === message.clientId)) return false;
  try {
    await runQueueWrite(sessionId, () =>
      enqueueMessageApi({
        sessionId,
        clientId: message.clientId,
        message: message.text,
        ...(message.sentFrom === undefined ? {} : { sentFrom: message.sentFrom }),
        ...(message.images === undefined || message.images.length === 0
          ? {}
          : { images: message.images })
      })
    );
  } catch (error) {
    if (!isApiRejection(error)) return true;
    getState().removeQueuedMessage(message.clientId);
    return false;
  }
  moveQueuedMessage(message.clientId, index);
  return true;
}

export function moveQueuedMessage(clientId: string, toIndex: number): void {
  persistQueuedMove(clientId, toIndex);
}

export async function sendQueuedMessageNow(clientId: string): Promise<void> {
  const currentSessionId = getState().currentSessionId;
  if (currentSessionId === null || !(await waitForQueueWrites(currentSessionId))) return;
  const state = getState();
  if (state.currentSessionId !== currentSessionId) return;
  const sessionId = state.currentSessionId;
  const message = state.queuedMessages.find((item) => item.clientId === clientId);
  if (!message || !sessionId || message.status === "sending") return;
  state.setQueuedMessageStatus(clientId, "sending");
  const send = state.running ? steerMessage : sendMessage;
  const accepted = await send(message.text, {
    clientId,
    meta: message.meta,
    fromQueue: true,
    sentFrom: message.sentFrom,
    ...(message.images === undefined ? {} : { images: message.images })
  });
  const latest = getState();
  if (latest.currentSessionId !== sessionId) return;
  if (accepted) latest.removeQueuedMessage(clientId);
  else latest.setQueuedMessageStatus(clientId, "failed");
}

export async function stopRun(): Promise<void> {
  const s = getState();
  const sessionId = s.currentSessionId;
  const runId =
    s.currentRunId ??
    (sessionId ? (sessionById(s.sessions, sessionId)?.active_run_id ?? null) : null);
  if (!runId && !sessionId) return;
  if (runId) setState((state) => reduceRunStopRequested(state, runId));
  const clearStoppedRun = () => {
    if (!runId) return;
    const latest = getState();
    const turnId = latest.currentTurnId;
    endTurn(
      {
        ...latest,
        mutateMessage: (id, patch) => {
          const held = getState().messages.get(id);
          if (held !== undefined) getState().appendLocalMessage({ ...held, ...patch });
        }
      },
      { endedAt: Date.now(), turnId }
    );
    setState((state) =>
      reduceRunCompleted(state, {
        runId,
        turnId,
        sessionId
      })
    );
  };
  try {
    await cancelRun(runId, sessionId);
    clearStoppedRun();
  } catch (error) {
    const message = userErrorText(error);
    if (message === "Run not found") {
      clearStoppedRun();
      return;
    }
    if (runId) {
      setState((state) => ({
        ...reduceRunStopCleared(state, runId),
        ...clearCachedStoppingRun(state, sessionId, runId)
      }));
    }
    if (getState().currentSessionId === sessionId) {
      s.appendLocalMessage({
        id: crypto.randomUUID(),
        role: "error",
        content: message
      });
    }
  }
}

function activeRunForEdit(state: State, sessionId: string) {
  const runId =
    state.currentSessionId === sessionId
      ? (state.currentRunId ?? sessionById(state.sessions, sessionId)?.active_run_id ?? null)
      : (sessionById(state.sessions, sessionId)?.active_run_id ?? null);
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
    if (!(error instanceof Error) || error.message !== "Run not found") throw error;
  }

  const latest = getState();
  setState((current) =>
    reduceRunCompleted(current, {
      runId,
      turnId: latest.currentSessionId === sessionId ? latest.currentTurnId : null,
      sessionId,
      clearApprovals: true
    })
  );
}

export async function cancelAgent(agent: BackgroundAgent): Promise<boolean> {
  const s = getState();
  if (!agent.childSessionId || agent.status !== "running") return false;
  const key = backgroundAgentKey(agent.sessionId, agent.taskId);
  s.upsertBackgroundAgent({ ...agent, status: "cancel_requested", updatedAt: Date.now() });
  const requested = getState().backgroundAgents.rows[key];
  try {
    await cancelRun(null, agent.childSessionId);
    return true;
  } catch (error) {
    const current = getState().backgroundAgents.rows[key];
    if (current === requested && current?.status === "cancel_requested") {
      getState().upsertBackgroundAgent({ ...agent, updatedAt: Date.now() });
    }
    showNotice(
      {
        title: "Couldn’t stop the agent",
        detail: reportActionFailure("stop background agent", error, {
          context: { sessionId: agent.childSessionId },
          refused: "It may have finished already."
        }),
        status: { word: "failed", tone: "danger" }
      },
      `agent-stop-fail:${key}`
    );
    return false;
  }
}
