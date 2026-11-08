import { sleep } from "@arden-hq/std/sleep";
import { useSyncExternalStore } from "react";
import {
  fetchAnswerBlockStates,
  saveAnswerBlockState,
  type AnswerBlockValues
} from "@/api/answerBlocks";

export interface AnswerBlockAddress {
  readonly sessionId: string;
  readonly messageId: string;
  readonly blockIndex: number;
}

const SAVE_DELAY_MS = 400;
const READ_WAIT_MS = 250;

interface ChatValues {
  readonly blocks: Map<string, AnswerBlockValues>;
  read: "none" | "reading" | "done";
  wait: Promise<void> | undefined;
  version: number;
}

const chats = new Map<string, ChatValues>();
const listeners = new Set<() => void>();
const pending = new Map<
  string,
  {
    readonly address: AnswerBlockAddress;
    values: AnswerBlockValues;
    timer: ReturnType<typeof setTimeout>;
  }
>();

const blockKey = (messageId: string, blockIndex: number) => `${messageId}\u0000${blockIndex}`;
const pendingKey = (address: AnswerBlockAddress) =>
  `${address.sessionId}\u0000${blockKey(address.messageId, address.blockIndex)}`;

const chatValues = (sessionId: string): ChatValues => {
  const existing = chats.get(sessionId);
  if (existing !== undefined) return existing;
  const created: ChatValues = { blocks: new Map(), read: "none", wait: undefined, version: 0 };
  chats.set(sessionId, created);
  return created;
};

export async function loadAnswerBlockStates(sessionId: string): Promise<void> {
  const chat = chatValues(sessionId);
  if (chat.read !== "none") return;
  chat.read = "reading";
  const read = fetchAnswerBlockStates(sessionId);
  chat.wait = Promise.race([
    read.then(
      () => undefined,
      () => undefined
    ),
    sleep(READ_WAIT_MS)
  ]);
  try {
    const { blocks } = await read;
    for (const block of blocks) {
      const key = blockKey(block.message_id, block.block_index);
      if (!chat.blocks.has(key)) chat.blocks.set(key, block.state);
    }
    chat.read = "done";
    chat.version += 1;
    for (const listener of listeners) listener();
  } catch {
    chat.read = "none";
  }
}

export function answerBlockRead(sessionId: string): Promise<void> | undefined {
  const chat = chats.get(sessionId);
  return chat?.read === "reading" ? chat.wait : undefined;
}

export function savedAnswerBlock(address: AnswerBlockAddress): AnswerBlockValues | undefined {
  return chats.get(address.sessionId)?.blocks.get(blockKey(address.messageId, address.blockIndex));
}

export function useAnswerBlockLoads(sessionId: string | undefined): number {
  return useSyncExternalStore(
    subscribe,
    () => (sessionId === undefined ? 0 : (chats.get(sessionId)?.version ?? 0)),
    () => 0
  );
}

export function writeAnswerBlock(address: AnswerBlockAddress, values: AnswerBlockValues): void {
  const chat = chatValues(address.sessionId);
  const key = blockKey(address.messageId, address.blockIndex);
  if (JSON.stringify(chat.blocks.get(key)) === JSON.stringify(values)) return;
  chat.blocks.set(key, values);
  const id = pendingKey(address);
  const waiting = pending.get(id);
  if (waiting !== undefined) clearTimeout(waiting.timer);
  pending.set(id, {
    address,
    values,
    timer: setTimeout(() => flushAnswerBlock(address), SAVE_DELAY_MS)
  });
}

export function flushAnswerBlock(address: AnswerBlockAddress): void {
  const id = pendingKey(address);
  const waiting = pending.get(id);
  if (waiting === undefined) return;
  clearTimeout(waiting.timer);
  pending.delete(id);
  const { sessionId, messageId, blockIndex } = address;
  void saveAnswerBlockState(sessionId, messageId, blockIndex, waiting.values)
    .then((saved) => {
      if (!pending.has(id))
        chatValues(sessionId).blocks.set(blockKey(messageId, blockIndex), saved.state);
    })
    .catch(() => undefined);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
