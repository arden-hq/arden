import type { FindScope } from "@/features/chat/lib/chatFind";

export interface FindOpening {
  readonly scope: FindScope;
  readonly query?: string;
  readonly opened?: number;
}

type OpenFind = (opening: FindOpening) => void;

let host: OpenFind | null = null;
let pending: FindOpening | null = null;

export function registerChatFindHost(open: OpenFind): () => void {
  host = open;
  const asked = pending;
  pending = null;
  if (asked !== null) open(asked);
  return () => {
    if (host === open) host = null;
  };
}

export function chatFindHostMounted(): boolean {
  return host !== null;
}

export function requestChatFind(scope: FindScope): void {
  if (host) host({ scope });
  else pending = { scope };
}

export function carryChatFind(opening: FindOpening, settled: Promise<unknown>): void {
  pending = opening;
  void settled.then(() =>
    setTimeout(() => {
      if (pending === opening) pending = null;
    }, 1_000)
  );
}
