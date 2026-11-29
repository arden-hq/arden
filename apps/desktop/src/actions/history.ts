import {
  HISTORY_PAGE_LIMIT,
  HISTORY_WINDOW,
  pageBounds,
  type HistoryWindow,
  type TranscriptRow
} from "@arden-hq/protocol/chat";
import {
  pageAfter,
  pageBefore,
  type HistoryQuery,
  getChatHistoryApi,
  type HistoryResponse
} from "@/api/chat";
import { getState } from "@/stores";

export interface LoadHistoryOptions {
  focusMessageId?: string;
  around?: string;
  aroundSeq?: number;
  limit?: number;
}
interface LoadHistoryPageOptions {
  readonly mode: "prepend" | "append";
  readonly before?: string;
  readonly after?: string;
  readonly limit?: number;
}
export interface LoadAroundHistoryOptions {
  readonly sessionId: string;
  readonly options: LoadHistoryOptions;
  readonly authoritative: Promise<ReadonlySet<string>>;
}

function isCurrentHistoryVisit(sessionId: string, visit: number): boolean {
  const s = getState();
  return s.currentSessionId === sessionId && s.sessionView.historyVisit === visit;
}

function historyWindow(options: LoadHistoryOptions | LoadHistoryPageOptions): HistoryWindow {
  if ("before" in options && options.before !== undefined)
    return { kind: HISTORY_WINDOW.before, cursor: options.before };
  if ("after" in options && options.after !== undefined)
    return { kind: HISTORY_WINDOW.after, cursor: options.after };
  if ("around" in options && options.around !== undefined)
    return { kind: HISTORY_WINDOW.around, cursor: options.around };
  if ("aroundSeq" in options && options.aroundSeq !== undefined)
    return { kind: HISTORY_WINDOW.aroundSeq, seq: options.aroundSeq };
  return { kind: HISTORY_WINDOW.latest };
}

const historyOptions = (
  sessionId: string,
  options: LoadHistoryOptions | LoadHistoryPageOptions
): HistoryQuery => ({
  sessionId,
  limit: options.limit ?? HISTORY_PAGE_LIMIT,
  window: historyWindow(options)
});

function historyBoundaryId(s: ReturnType<typeof getState>, edge: "first" | "last"): string | null {
  const cursor =
    edge === "first" ? s.sessionView.historyBeforeCursor : s.sessionView.historyAfterCursor;
  if (cursor) return cursor;
  const order = edge === "first" ? s.order : [...s.order].reverse();
  for (const id of order) {
    const msg = s.messages.get(id);
    if (msg?.sourceMessageId) return msg.sourceMessageId;
  }
  return null;
}

function applyHistoryPage(
  sessionId: string,
  visit: number,
  mode: "prepend" | "append",
  history: HistoryResponse
): void {
  if (!isCurrentHistoryVisit(sessionId, visit)) return;
  const items = [...history.transcript.rows];
  if (mode === "prepend") getState().prependHistory(items, history.page);
  else getState().appendHistoryPage(items, history.page, history.transcript.active_activity_id);
}

export async function loadAroundHistory({
  sessionId,
  options,
  authoritative
}: LoadAroundHistoryOptions): Promise<void> {
  const visit = getState().sessionView.historyVisit;
  const [first, canonicalIds] = await Promise.all([
    getChatHistoryApi(historyOptions(sessionId, options)),
    authoritative
  ]);
  if (!isCurrentHistoryVisit(sessionId, visit)) return;

  const pages: HistoryResponse[] = [first];
  const seenCursors = new Set<string>();
  let page = first;
  while (
    page.page.has_more_after &&
    !page.transcript.rows.some(
      (row) => row.sourceMessageId !== null && canonicalIds.has(row.sourceMessageId)
    )
  ) {
    if (!isCurrentHistoryVisit(sessionId, visit)) return;
    const cursor =
      pageAfter(page.page) ??
      page.transcript.rows.findLast((row) => row.sourceMessageId !== null)?.sourceMessageId ??
      undefined;
    if (cursor === undefined)
      throw new Error("Located history page has more after it but no continuation cursor");
    if (seenCursors.has(cursor))
      throw new Error(`Located history pagination repeated cursor ${cursor}`);
    seenCursors.add(cursor);
    page = await getChatHistoryApi({
      sessionId,
      window: { kind: HISTORY_WINDOW.after, cursor },
      limit: options.limit ?? HISTORY_PAGE_LIMIT
    });
    pages.push(page);
  }
  if (!isCurrentHistoryVisit(sessionId, visit)) return;

  const [head, tail] = [pages[0], pages.at(-1)];
  if (!head || !tail) throw new Error("Located history pagination produced no pages");
  const rows = new Map<string, TranscriptRow>();
  for (const p of pages) for (const row of p.transcript.rows) rows.set(row.id, row);
  applyHistoryPage(sessionId, visit, "prepend", {
    ...tail,
    transcript: {
      rows: [...rows.values()],
      active_activity_id: tail.transcript.active_activity_id
    },
    page: {
      has_more_before: head.page.has_more_before,
      has_more_after: false,
      bounds: pageBounds(pageBefore(head.page) ?? undefined, pageAfter(tail.page) ?? undefined)
    }
  });
}

async function loadHistoryEdge(direction: "before" | "after"): Promise<void> {
  const s = getState();
  const hasMore =
    direction === "before" ? s.sessionView.historyHasMoreBefore : s.sessionView.historyHasMoreAfter;
  const loading =
    direction === "before" ? s.sessionView.historyLoadingBefore : s.sessionView.historyLoadingAfter;
  if (!s.currentSessionId || !hasMore || loading) return;
  const [sessionId, visit] = [s.currentSessionId, s.sessionView.historyVisit];
  const cursor = historyBoundaryId(s, direction === "before" ? "first" : "last");
  if (!cursor) return;
  s.setHistoryLoading(direction, true);
  try {
    const mode = direction === "before" ? "prepend" : "append";
    const query: LoadHistoryPageOptions =
      direction === "before"
        ? { mode: "prepend", before: cursor }
        : { mode: "append", after: cursor };
    applyHistoryPage(
      sessionId,
      visit,
      mode,
      await getChatHistoryApi(historyOptions(sessionId, query))
    );
  } finally {
    if (isCurrentHistoryVisit(sessionId, visit)) getState().setHistoryLoading(direction, false);
  }
}

export const loadOlderHistory = (): Promise<void> => loadHistoryEdge("before");
export const loadNewerHistory = (): Promise<void> => loadHistoryEdge("after");
