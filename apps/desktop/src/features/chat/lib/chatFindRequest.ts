import { after } from "@/lib/dom/schedule";

export interface FindOpening {
  readonly query?: string;
  readonly messageId?: string;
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

export function carryChatFind(opening: FindOpening, settled: Promise<unknown>): void {
  pending = opening;
  void settled.then(() => {
    if (pending !== opening) return;
    if (host) {
      pending = null;
      host(opening);
      return;
    }
    after(1_000, () => {
      if (pending === opening) pending = null;
    });
  });
}
