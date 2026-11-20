import { UI_ROLE } from "@/stores/types";
import { isApprovalMode } from "@arden-hq/protocol/permissions";
import type { PendingSteer, UiMessage, UiMessageImage } from "@/stores/types";
import type { ChatApprovalMode, ChatReplyContext, ChatSentFrom } from "@arden-hq/protocol/chat";
import { readStored, removeStored, writeStored } from "@/lib/data/storage";
import { isRecord } from "@arden-hq/std/json";

const STORAGE_KEY = "arden.desktop.pendingSteers";
const STORAGE_VERSION = 2;
const MAX_PENDING_STEERS = 100;

interface StoredPendingSteer {
  approvalMode?: ChatApprovalMode;
  approvalReply?: { readonly runId: string; readonly toolId: string };
  sessionId: string;
  clientId: string;
  turnId?: string;
  content: string;
  startedAt?: number;
  images?: Array<{
    mediaType: "image/png" | "image/jpeg";
    data: string;
  }>;
  replyTo?: ReadonlyArray<ChatReplyContext>;
  sentFrom?: ChatSentFrom;
}

export function loadPendingSteers(
  options: { storage?: Pick<Storage, "getItem"> } = {}
): PendingSteer[] {
  return readStored(STORAGE_KEY, decodeStoredPendingSteers, options.storage) ?? [];
}

export function tryPersistPendingSteers(
  pendingSteers: PendingSteer[],
  options: { storage?: Pick<Storage, "removeItem" | "setItem"> } = {}
): boolean {
  if (pendingSteers.length > MAX_PENDING_STEERS) {
    throw new Error(`Cannot persist more than ${MAX_PENDING_STEERS} pending steers`);
  }
  if (pendingSteers.length === 0) return removeStored(STORAGE_KEY, options.storage);
  let items: StoredPendingSteer[];
  try {
    items = pendingSteers.map(encodeStoredPendingSteer);
  } catch {
    return false;
  }
  return writeStored(STORAGE_KEY, { version: STORAGE_VERSION, items }, options.storage);
}

export function admitPendingSteer(
  pendingSteers: PendingSteer[],
  pendingSteer: PendingSteer,
  options: { storage?: Pick<Storage, "removeItem" | "setItem"> } = {}
): PendingSteer[] | undefined {
  if (!pendingSteer.message.turnId && pendingSteer.approvalReply === undefined) return undefined;
  const next = reducePendingSteerAdded(pendingSteers, pendingSteer);
  if (next !== pendingSteers) {
    return tryPersistPendingSteers(next, options) ? next : undefined;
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
  if (!turnId && pendingSteer.approvalReply === undefined)
    throw new Error("Cannot persist a steer without physical turn identity");
  return {
    sessionId: pendingSteer.sessionId,
    ...(pendingSteer.approvalMode === undefined ? {} : { approvalMode: pendingSteer.approvalMode }),
    ...(pendingSteer.approvalReply === undefined
      ? {}
      : { approvalReply: pendingSteer.approvalReply }),
    clientId: pendingSteer.message.id,
    ...(turnId === undefined ? {} : { turnId }),
    content: pendingSteer.message.content,
    ...(pendingSteer.message.turn === undefined
      ? {}
      : { startedAt: pendingSteer.message.turn.startedAt }),
    ...(pendingSteer.message.images === undefined ? {} : { images: pendingSteer.message.images }),
    ...(pendingSteer.message.replyTo === undefined
      ? {}
      : { replyTo: pendingSteer.message.replyTo }),
    ...(pendingSteer.message.sentFrom === undefined
      ? {}
      : { sentFrom: pendingSteer.message.sentFrom })
  };
}

function decodeStoredPendingSteers(value: unknown): PendingSteer[] | undefined {
  if (!isRecord(value) || value.version !== STORAGE_VERSION || !Array.isArray(value.items)) {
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

function decodeStoredPendingSteer(value: unknown): PendingSteer | undefined {
  if (
    !isRecord(value) ||
    typeof value.sessionId !== "string" ||
    value.sessionId.length === 0 ||
    typeof value.clientId !== "string" ||
    value.clientId.length === 0 ||
    (value.turnId === undefined
      ? value.approvalReply === undefined
      : typeof value.turnId !== "string" || value.turnId.length === 0) ||
    typeof value.content !== "string" ||
    (value.startedAt !== undefined &&
      (typeof value.startedAt !== "number" ||
        !Number.isFinite(value.startedAt) ||
        value.startedAt < 0))
  ) {
    return undefined;
  }
  const approvalReply = decodeApprovalReply(value.approvalReply);
  if (value.approvalReply !== undefined && approvalReply === undefined) return undefined;
  if (value.approvalMode !== undefined && !isApprovalMode(value.approvalMode)) return undefined;
  const images = value.images === undefined ? undefined : decodeImages(value.images);
  if (value.images !== undefined && images === undefined) return undefined;
  const replyTo = value.replyTo === undefined ? undefined : decodeReplyQuotes(value.replyTo);
  if (value.replyTo !== undefined && replyTo === undefined) return undefined;
  if (value.content.trim().length === 0 && (images === undefined || images.length === 0)) {
    return undefined;
  }
  return {
    sessionId: value.sessionId,
    ...(approvalReply === undefined ? {} : { approvalReply }),
    ...(isApprovalMode(value.approvalMode) ? { approvalMode: value.approvalMode } : {}),
    message: {
      id: value.clientId,
      role: UI_ROLE.user,
      ...(typeof value.turnId === "string" ? { turnId: value.turnId } : {}),
      sourceMessageId: value.clientId,
      content: value.content,
      startsTurn: false,
      ...(value.startedAt === undefined
        ? {}
        : { turn: { startedAt: value.startedAt, endedAt: null, durationMs: null } }),
      ...(images === undefined ? {} : { images }),
      ...(replyTo === undefined ? {} : { replyTo }),
      ...(value.sentFrom === "answer" || value.sentFrom === "visualization"
        ? { sentFrom: value.sentFrom }
        : {})
    }
  };
}

/** A steer saved before multi-quote holds one quote, not a list. */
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
      (image.mediaType !== "image/png" && image.mediaType !== "image/jpeg") ||
      typeof image.data !== "string" ||
      image.data.length === 0
    ) {
      return undefined;
    }
    images.push({ mediaType: image.mediaType, data: image.data });
  }
  return images;
}

function decodeApprovalReply(value: unknown): PendingSteer["approvalReply"] {
  if (!isRecord(value)) return undefined;
  const { runId, toolId } = value;
  if (typeof runId !== "string" || !runId || typeof toolId !== "string" || !toolId)
    return undefined;
  return { runId, toolId };
}
