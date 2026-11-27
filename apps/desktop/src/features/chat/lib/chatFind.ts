import { after } from "@/lib/dom/schedule";

export interface FindMatch {
  readonly messageId: string;
  readonly occurrence: number;
}

export function findMatches(
  hits: ReadonlyArray<{ readonly message_id: string; readonly count: number }>
): FindMatch[] {
  const matches: FindMatch[] = [];
  for (const hit of hits) {
    for (let occurrence = 0; occurrence < hit.count; occurrence += 1)
      matches.push({ messageId: hit.message_id, occurrence });
  }
  return matches;
}

export function firstFindIndex(total: number): number | undefined {
  return total > 0 ? total - 1 : undefined;
}

export function stepFindIndex(active: number, total: number, delta: 1 | -1): number {
  if (total <= 0) return 0;
  return (((active + delta) % total) + total) % total;
}

export function activeMarkIndex(occurrence: number, drawn: number): number | undefined {
  if (drawn <= 0) return undefined;
  return Math.min(occurrence, drawn - 1);
}

export function rowsForStoredMessage(
  order: readonly string[],
  messages: ReadonlyMap<string, { readonly sourceMessageId: string | null }>,
  messageId: string
): string[] {
  return order.filter((id) => (messages.get(id)?.sourceMessageId ?? id) === messageId);
}

export function landingTurns(): { begin: () => () => boolean; cancel: () => void } {
  let turn = 0;
  return {
    begin: () => {
      turn += 1;
      const mine = turn;
      return () => mine === turn;
    },
    cancel: () => {
      turn += 1;
    }
  };
}

export const ALL_CHATS_MIN_CHARS = 2;

export function snippetSegments(
  text: string,
  ranges: ReadonlyArray<readonly [start: number, end: number]>
): Array<{ readonly text: string; readonly match: boolean }> {
  const segments: Array<{ readonly text: string; readonly match: boolean }> = [];
  let at = 0;
  for (const [start, end] of ranges) {
    if (start < at || end <= start || end > text.length) continue;
    if (start > at) segments.push({ text: text.slice(at, start), match: false });
    segments.push({ text: text.slice(start, end), match: true });
    at = end;
  }
  if (at < text.length) segments.push({ text: text.slice(at), match: false });
  return segments;
}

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
