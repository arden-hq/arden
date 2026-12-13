import type { ChatReplyContext, ChatSentFrom } from "@arden-hq/protocol/chat";
import { isRecord } from "@arden-hq/std/json";
import { readStored, removeStored, writeStored } from "@/lib/data/storage";
import { UI_ROLE, type UiMessage, type UiMessageImage } from "@/stores/message-types";
import type { PendingSteer } from "@/stores/queue-types";
import { turnMeta, userRow } from "@/stores/ui-message";

const STORAGE_KEY = "arden.desktop.pendingSteers";
const STORAGE_VERSION = 3;
const FIRST_READABLE_VERSION = 2;
const MAX_PENDING_STEERS = 100;
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;

export const loadPendingSteers = (): PendingSteer[] =>
  readStored(STORAGE_KEY, decodeStoredPendingSteers) ?? [];

export function tryPersistPendingSteers(pendingSteers: PendingSteer[]): boolean {
  if (pendingSteers.length > MAX_PENDING_STEERS)
    throw new Error(`Cannot persist more than ${MAX_PENDING_STEERS} pending steers`);
  if (pendingSteers.length === 0) return removeStored(STORAGE_KEY);
  try {
    const items = pendingSteers.map((steer) => {
      if (!steer.message.turnId && steer.approvalReply === null)
        throw new Error("Cannot persist a steer without physical turn identity");
      return {
        sessionId: steer.sessionId,
        approvalReply: steer.approvalReply,
        clientId: steer.message.id,
        turnId: steer.message.turnId ?? null,
        content: steer.message.content,
        startedAt: steer.message.turn?.startedAt ?? null,
        images: steer.message.images,
        replyTo: steer.message.replyTo ?? null,
        sentFrom: steer.message.sentFrom ?? null
      };
    });
    return writeStored(STORAGE_KEY, { version: STORAGE_VERSION, items });
  } catch {
    return false;
  }
}

export function admitPendingSteer(
  pendingSteers: PendingSteer[],
  pendingSteer: PendingSteer
): PendingSteer[] | undefined {
  if (!pendingSteer.message.turnId && pendingSteer.approvalReply === null) return undefined;
  const index = pendingSteers.findIndex(
    (item) =>
      item.sessionId === pendingSteer.sessionId && item.message.id === pendingSteer.message.id
  );
  let next = pendingSteers;
  if (index < 0) {
    if (
      canAddPendingSteer(pendingSteers, {
        sessionId: pendingSteer.sessionId,
        clientId: pendingSteer.message.id
      })
    )
      next = [...pendingSteers, pendingSteer];
  } else if (pendingSteers[index] !== pendingSteer) {
    next = pendingSteers.slice();
    next[index] = pendingSteer;
  }
  if (next !== pendingSteers) return tryPersistPendingSteers(next) ? next : undefined;
  return index >= 0 ? pendingSteers : undefined;
}

export const canAddPendingSteer = (
  pendingSteers: PendingSteer[],
  input: { sessionId: string; clientId: string }
): boolean =>
  pendingSteers.length < MAX_PENDING_STEERS ||
  pendingSteers.some(
    (item) => item.sessionId === input.sessionId && item.message.id === input.clientId
  );

export function reducePendingSteerRemoved(
  pendingSteers: PendingSteer[],
  input: { sessionId: string; clientId: string }
): PendingSteer[] {
  const next = pendingSteers.filter(
    (item) => item.sessionId !== input.sessionId || item.message.id !== input.clientId
  );
  return next.length === pendingSteers.length ? pendingSteers : next;
}

export function reduceCanonicalPendingSteers(
  pendingSteers: PendingSteer[],
  input: { sessionId: string; canonicalIds: ReadonlySet<string> }
): PendingSteer[] {
  const next = pendingSteers.filter(
    (item) => item.sessionId !== input.sessionId || !input.canonicalIds.has(item.message.id)
  );
  return next.length === pendingSteers.length ? pendingSteers : next;
}

export const pendingSteerMessages = (
  pendingSteers: PendingSteer[],
  sessionId: string | null
): UiMessage[] =>
  sessionId === null
    ? []
    : pendingSteers.filter((item) => item.sessionId === sessionId).map((item) => item.message);

function decodeStoredPendingSteers(value: unknown): PendingSteer[] | undefined {
  if (
    !isRecord(value) ||
    typeof value.version !== "number" ||
    value.version < FIRST_READABLE_VERSION ||
    value.version > STORAGE_VERSION ||
    !Array.isArray(value.items) ||
    value.items.length > MAX_PENDING_STEERS
  )
    return undefined;
  const pendingSteers: PendingSteer[] = [];
  const identities = new Set<string>();
  for (const raw of value.items) {
    if (!isRecord(raw)) return undefined;
    const { sessionId, clientId, content } = raw;
    const turnId = raw.turnId ?? null;
    const approvalRaw = raw.approvalReply ?? null;
    const startedAt = raw.startedAt ?? null;
    const rawImages = raw.images ?? [];
    const rawReply = raw.replyTo ?? null;
    const sentFrom: ChatSentFrom | null =
      raw.sentFrom === "answer" || raw.sentFrom === "visualization" ? raw.sentFrom : null;
    if (
      !str(sessionId) ||
      !str(clientId) ||
      (turnId === null ? approvalRaw === null : !str(turnId)) ||
      typeof content !== "string" ||
      (startedAt !== null &&
        (typeof startedAt !== "number" || !Number.isFinite(startedAt) || startedAt < 0))
    )
      return undefined;
    let approvalReply: PendingSteer["approvalReply"] | undefined;
    if (approvalRaw === null) approvalReply = null;
    else if (
      isRecord(approvalRaw) &&
      str(approvalRaw.runId) &&
      str(approvalRaw.toolId) &&
      str(approvalRaw.askedAt)
    )
      approvalReply = {
        runId: approvalRaw.runId,
        toolId: approvalRaw.toolId,
        askedAt: approvalRaw.askedAt
      };
    if (approvalReply === undefined || !Array.isArray(rawImages)) return undefined;
    const images = rawImages.filter(
      (img): img is UiMessageImage =>
        isRecord(img) &&
        (img.mediaType === "image/png" || img.mediaType === "image/jpeg") &&
        str(img.data)
    );
    if (images.length !== rawImages.length) return undefined;
    let replyTo: ReadonlyArray<ChatReplyContext> | null = null;
    if (rawReply !== null) {
      const list = Array.isArray(rawReply) ? rawReply : [rawReply];
      const decoded = list.filter(
        (v): v is ChatReplyContext =>
          isRecord(v) &&
          str(v.messageId) &&
          (v.role === UI_ROLE.user || v.role === UI_ROLE.assistant) &&
          typeof v.content === "string"
      );
      if (decoded.length === 0 || decoded.length !== list.length) return undefined;
      replyTo = decoded;
    }
    if (content.trim().length === 0 && images.length === 0) return undefined;
    const identity = `${sessionId}\u0000${clientId}`;
    if (identities.has(identity)) return undefined;
    identities.add(identity);
    pendingSteers.push({
      sessionId,
      approvalReply,
      message: userRow({
        id: clientId,
        turnId: typeof turnId === "string" ? turnId : null,
        sourceMessageId: clientId,
        content,
        startsTurn: false,
        turn:
          typeof startedAt === "number"
            ? turnMeta({ startedAt, endedAt: null, durationMs: null })
            : null,
        images,
        replyTo,
        sentFrom
      })
    });
  }
  return pendingSteers;
}
