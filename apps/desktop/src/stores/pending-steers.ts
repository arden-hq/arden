import { UI_ROLE } from "@/stores/message-types";
import type { PendingSteer } from "@/stores/queue-types";
import type { UiMessage, UiMessageImage } from "@/stores/message-types";
import { userRow } from "@/stores/ui-message";
import type { ChatReplyContext, ChatSentFrom } from "@arden-hq/protocol/chat";
import { readStored, removeStored, writeStored } from "@/lib/data/storage";
import { isRecord } from "@arden-hq/std/json";
import { turnMeta } from "@/stores/turn-meta";
import { CHAT_SENT_FROM, HISTORY_IMAGE_MEDIA_TYPE } from "@/lib/protocolValues/chat";

const STORAGE_KEY = "arden.desktop.pendingSteers";
const STORAGE_VERSION = 3;
const FIRST_READABLE_VERSION = 2;
const MAX_PENDING_STEERS = 100;

interface StoredPendingSteer {
  approvalReply: { readonly runId: string; readonly toolId: string } | null;
  sessionId: string;
  clientId: string;
  turnId: string | null;
  content: string;
  startedAt: number | null;
  images: UiMessageImage[];
  replyTo: ReadonlyArray<ChatReplyContext> | null;
  sentFrom: ChatSentFrom | null;
}

export function loadPendingSteers(): PendingSteer[] {
  return readStored(STORAGE_KEY, decodeStoredPendingSteers) ?? [];
}

export function tryPersistPendingSteers(pendingSteers: PendingSteer[]): boolean {
  if (pendingSteers.length > MAX_PENDING_STEERS) {
    throw new Error(`Cannot persist more than ${MAX_PENDING_STEERS} pending steers`);
  }
  if (pendingSteers.length === 0) return removeStored(STORAGE_KEY);
  let items: StoredPendingSteer[];
  try {
    items = pendingSteers.map(encodeStoredPendingSteer);
  } catch {
    return false;
  }
  return writeStored(STORAGE_KEY, { version: STORAGE_VERSION, items });
}

export function admitPendingSteer(
  pendingSteers: PendingSteer[],
  pendingSteer: PendingSteer
): PendingSteer[] | undefined {
  if (!pendingSteer.message.turnId && pendingSteer.approvalReply === null) return undefined;
  const next = reducePendingSteerAdded(pendingSteers, pendingSteer);
  if (next !== pendingSteers) {
    return tryPersistPendingSteers(next) ? next : undefined;
  }
  return pendingSteers.some(
    (item) =>
      item.sessionId === pendingSteer.sessionId && item.message.id === pendingSteer.message.id
  )
    ? pendingSteers
    : undefined;
}

function reducePendingSteerAdded(
  pendingSteers: PendingSteer[],
  pendingSteer: PendingSteer
): PendingSteer[] {
  const index = pendingSteers.findIndex(
    (item) =>
      item.sessionId === pendingSteer.sessionId && item.message.id === pendingSteer.message.id
  );
  if (index < 0) {
    return canAddPendingSteer(pendingSteers, {
      sessionId: pendingSteer.sessionId,
      clientId: pendingSteer.message.id
    })
      ? [...pendingSteers, pendingSteer]
      : pendingSteers;
  }
  if (pendingSteers[index] === pendingSteer) return pendingSteers;
  const next = pendingSteers.slice();
  next[index] = pendingSteer;
  return next;
}

export function canAddPendingSteer(
  pendingSteers: PendingSteer[],
  input: { sessionId: string; clientId: string }
): boolean {
  return (
    pendingSteers.length < MAX_PENDING_STEERS ||
    pendingSteers.some(
      (item) => item.sessionId === input.sessionId && item.message.id === input.clientId
    )
  );
}

export function reducePendingSteerRemoved(
  pendingSteers: PendingSteer[],
  input: { sessionId: string; clientId: string }
): PendingSteer[] {
  const exists = pendingSteers.some(
    (item) => item.sessionId === input.sessionId && item.message.id === input.clientId
  );
  return exists
    ? pendingSteers.filter(
        (item) => item.sessionId !== input.sessionId || item.message.id !== input.clientId
      )
    : pendingSteers;
}

export function reduceCanonicalPendingSteers(
  pendingSteers: PendingSteer[],
  input: { sessionId: string; canonicalIds: ReadonlySet<string> }
): PendingSteer[] {
  const reconciled = pendingSteers.filter(
    (item) => item.sessionId !== input.sessionId || !input.canonicalIds.has(item.message.id)
  );
  return reconciled.length === pendingSteers.length ? pendingSteers : reconciled;
}

export function pendingSteerMessages(
  pendingSteers: PendingSteer[],
  sessionId: string | null
): UiMessage[] {
  if (sessionId === null) return [];
  return pendingSteers.filter((item) => item.sessionId === sessionId).map((item) => item.message);
}

function encodeStoredPendingSteer(pendingSteer: PendingSteer): StoredPendingSteer {
  const turnId = pendingSteer.message.turnId;
  if (!turnId && pendingSteer.approvalReply === null)
    throw new Error("Cannot persist a steer without physical turn identity");
  return {
    sessionId: pendingSteer.sessionId,
    approvalReply: pendingSteer.approvalReply,
    clientId: pendingSteer.message.id,
    turnId: turnId ?? null,
    content: pendingSteer.message.content,
    startedAt: pendingSteer.message.turn?.startedAt ?? null,
    images: pendingSteer.message.images,
    replyTo: pendingSteer.message.replyTo ?? null,
    sentFrom: pendingSteer.message.sentFrom ?? null
  };
}

function decodeStoredPendingSteers(value: unknown): PendingSteer[] | undefined {
  if (
    !isRecord(value) ||
    typeof value.version !== "number" ||
    value.version < FIRST_READABLE_VERSION ||
    value.version > STORAGE_VERSION ||
    !Array.isArray(value.items)
  ) {
    return undefined;
  }
  if (value.items.length > MAX_PENDING_STEERS) return undefined;
  const pendingSteers: PendingSteer[] = [];
  const identities = new Set<string>();
  for (const item of value.items) {
    const pendingSteer = decodeStoredPendingSteer(item);
    if (pendingSteer === undefined) return undefined;
    const identity = `${pendingSteer.sessionId}\u0000${pendingSteer.message.id}`;
    if (identities.has(identity)) return undefined;
    identities.add(identity);
    pendingSteers.push(pendingSteer);
  }
  return pendingSteers;
}

function decodeStoredPendingSteer(stored: unknown): PendingSteer | undefined {
  if (!isRecord(stored)) return undefined;
  const value: Record<string, unknown> = {
    ...stored,
    turnId: stored.turnId ?? null,
    approvalReply: stored.approvalReply ?? null,
    startedAt: stored.startedAt ?? null,
    images: stored.images ?? [],
    replyTo: stored.replyTo ?? null,
    sentFrom: stored.sentFrom ?? null
  };
  if (
    !isRecord(value) ||
    typeof value.sessionId !== "string" ||
    value.sessionId.length === 0 ||
    typeof value.clientId !== "string" ||
    value.clientId.length === 0 ||
    (value.turnId === null
      ? value.approvalReply === null
      : typeof value.turnId !== "string" || value.turnId.length === 0) ||
    typeof value.content !== "string" ||
    (value.startedAt !== null &&
      (typeof value.startedAt !== "number" ||
        !Number.isFinite(value.startedAt) ||
        value.startedAt < 0))
  ) {
    return undefined;
  }
  const approvalReply =
    value.approvalReply === null ? null : decodeApprovalReply(value.approvalReply);
  if (approvalReply === undefined) return undefined;
  const images = decodeImages(value.images);
  if (images === undefined) return undefined;
  const replyTo = value.replyTo === null ? undefined : decodeReplyQuotes(value.replyTo);
  if (value.replyTo !== null && replyTo === undefined) return undefined;
  if (value.content.trim().length === 0 && images.length === 0) return undefined;
  return {
    sessionId: value.sessionId,
    approvalReply,
    message: userRow({
      id: value.clientId,
      turnId: typeof value.turnId === "string" ? value.turnId : null,
      sourceMessageId: value.clientId,
      content: value.content,
      startsTurn: false,
      turn:
        typeof value.startedAt === "number"
          ? turnMeta({ startedAt: value.startedAt, endedAt: null, durationMs: null })
          : null,
      images,
      replyTo: replyTo ?? null,
      sentFrom:
        value.sentFrom === CHAT_SENT_FROM.answer || value.sentFrom === CHAT_SENT_FROM.visualization
          ? value.sentFrom
          : null
    })
  };
}

function decodeReplyQuotes(value: unknown): ReadonlyArray<ChatReplyContext> | undefined {
  const quotes = (Array.isArray(value) ? value : [value]).map(decodeReplyContext);
  const decoded = quotes.filter((quote) => quote !== undefined);
  return decoded.length === 0 || decoded.length !== quotes.length ? undefined : decoded;
}

function decodeReplyContext(value: unknown): ChatReplyContext | undefined {
  if (
    !isRecord(value) ||
    typeof value.messageId !== "string" ||
    value.messageId.length === 0 ||
    (value.role !== UI_ROLE.user && value.role !== UI_ROLE.assistant) ||
    typeof value.content !== "string"
  ) {
    return undefined;
  }
  return { messageId: value.messageId, role: value.role, content: value.content };
}

function decodeImages(value: unknown): UiMessageImage[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const images: UiMessageImage[] = [];
  for (const image of value) {
    if (
      !isRecord(image) ||
      (image.mediaType !== HISTORY_IMAGE_MEDIA_TYPE.imagePng &&
        image.mediaType !== HISTORY_IMAGE_MEDIA_TYPE.imageJpeg) ||
      typeof image.data !== "string" ||
      image.data.length === 0
    ) {
      return undefined;
    }
    images.push({ mediaType: image.mediaType, data: image.data });
  }
  return images;
}

function decodeApprovalReply(value: unknown): { runId: string; toolId: string } | undefined {
  if (!isRecord(value)) return undefined;
  const { runId, toolId } = value;
  if (typeof runId !== "string" || !runId || typeof toolId !== "string" || !toolId)
    return undefined;
  return { runId, toolId };
}
