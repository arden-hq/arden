import { appendError } from "@/actions/_shared";
import { sendChatMessageApi } from "@/api/chat";
import { CHAT_RECEIPT_STATUS } from "@/lib/protocolValues/chat";
import { isApiRejection } from "@/api/core";
import type { ChatReplyContext, ChatSentFrom } from "@arden-hq/protocol/chat";
import { getState, setState, type UiMessageImage } from "@/stores";
import { moduleState } from "@/lib/data/moduleState";
import { jumpToLatest } from "@/actions/messageJump";
import { canAddPendingSteer } from "@/stores/pending-steers";
import { withoutLocalRow } from "@/stores/local-transcript";
import { refreshSessionSync } from "@/session-sync/client";
import {
  createPendingSteerRetryScheduler,
  pendingSteerIdentityKey,
  type PendingSteerIdentity,
  type PendingSteerRetryScheduler
} from "@/actions/pending-steer-retry";
import { userErrorText } from "@/lib/format/userErrorText";
import { turnMeta } from "@/stores/turn-meta";
import { userRow } from "@/stores/ui-message";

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
      ...(pendingSteer.approvalReply === null ? {} : { approvalReply: pendingSteer.approvalReply }),
      ...(pendingSteer.message.images.length === 0 ? {} : { images: pendingSteer.message.images }),
      ...(pendingSteer.message.replyTo === null ? {} : { replyTo: pendingSteer.message.replyTo }),
      ...(pendingSteer.message.sentFrom === null ? {} : { sentFrom: pendingSteer.message.sentFrom })
    });
    if (getState().currentSessionId === identity.sessionId) {
      getState().removeQueuedMessage(identity.clientId);
    }
    if (response.status === CHAT_RECEIPT_STATUS.queued) {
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

export interface EnqueueMessageOptions {
  sentFrom?: ChatSentFrom | undefined;
  images?: ReadonlyArray<UiMessageImage> | undefined;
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
  const clientId = options.clientId ?? crypto.randomUUID();
  if (!canAddPendingSteer(s.pendingSteers, { sessionId, clientId })) {
    appendError("Too many messages are waiting to sync. Reconnect to Arden and try again.");
    return false;
  }
  const turnId = s.currentTurnId;
  const message = userRow({
    id: clientId,
    turnId,
    sourceMessageId: clientId,
    content: trimmed,
    startsTurn: false,
    turn: turnMeta({ startedAt: Date.now(), endedAt: null, durationMs: null }),
    images: [...images],
    replyTo: options.replyTo ?? null,
    sentFrom: options.sentFrom ?? null
  });
  if (
    !s.addPendingSteer({
      sessionId,
      message,
      approvalReply: options.approvalReply ?? null
    })
  ) {
    appendError(
      "Couldn’t send this message because Arden couldn’t save it for reload recovery. Try a smaller attachment or restart Arden."
    );
    return false;
  }
  s.appendLocalMessage(message);
  jumpToLatest("glide");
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
    if (response.status === CHAT_RECEIPT_STATUS.queued) {
      steerRecovery().retries.settled({ sessionId, clientId });
      return true;
    }
    settlePendingSteer(
      { sessionId, clientId },
      {
        removeTracking: true,
        discardBubble: false,
        refreshHistory: false
      }
    );
    refreshSessionSync({ sessionId });
    return true;
  } catch (error) {
    const latest = getState();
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
    if (latest.currentSessionId !== sessionId) return false;
    appendError(userErrorText(error));
    return false;
  }
}
