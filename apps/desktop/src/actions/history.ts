import { ACTIVE_WORK } from "@arden-hq/protocol/chat";
import {
  HISTORY_PAGE_LIMIT,
  HISTORY_WINDOW,
  pageBounds,
  type HistoryWindow
} from "@arden-hq/protocol/chat";
import { pageAfter, pageBefore, type HistoryQuery } from "@/api/chat";
import { sleep } from "@arden-hq/std/sleep";
import { getChatHistoryApi, type HistoryMessage, type HistoryResponse } from "@/api/chat";
import { getState, setState } from "@/stores";
import { cachedSessionFromHistory, projectHistoryResponse } from "@/stores/history-response";
import { putSessionCache } from "@/stores/session-cache";
import type { CachedSessionState } from "@/stores/peek-types";
import { isForegroundRunStatus } from "@arden-hq/protocol/runs";
import {
  retainHistoryPage,
  type RetainedHistoryMode,
  RETAINED_HISTORY_MODE
} from "@/stores/retained-history";
import {
  applyHistoryPage,
  applyRetainedHistoryToolResults,
  isCurrentHistoryVisit
} from "@/session-sync/historyReapply";

const cachedHistoryRefreshes = new Map<string, Promise<boolean>>();
const cachedHistoryRefreshedAt = new Map<string, number>();
const ACTIVE_SESSION_CACHE_REFRESH_MS = 5_000;
const IDLE_SESSION_CACHE_REFRESH_MS = 30_000;
const cachedHistoryPace = new Map<string, { intervalMs: number; signature: string }>();
const cachedHistoryMarks = new WeakMap<CachedSessionState, string>();

export interface LoadHistoryOptions {
  focusMessageId?: string;
  around?: string;
  aroundSeq?: number;
  limit?: number;
}

interface LoadHistoryPageOptions {
  readonly mode: RetainedHistoryMode;
  readonly before?: string;
  readonly after?: string;
  readonly limit?: number;
}

export interface LoadAroundHistoryOptions {
  readonly sessionId: string;
  readonly options: LoadHistoryOptions;
  readonly authoritative: Promise<ReadonlySet<string>>;
}

export interface LiveSessionSnapshot {
  runId?: string | null;
  sessionId: string;
  status?: string | null;
}

export interface CachedHistoryRefreshOptions {
  force?: boolean;
  minIntervalMs?: number;
  now?: number;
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

function historyOptions(
  sessionId: string,
  options: LoadHistoryOptions | LoadHistoryPageOptions
): HistoryQuery {
  return {
    sessionId,
    limit: options.limit ?? HISTORY_PAGE_LIMIT,
    window: historyWindow(options)
  };
}

function activeCacheSessionIds(
  runs: LiveSessionSnapshot[],
  currentSessionId: string | null
): string[] {
  const ids = new Set<string>();
  for (const run of runs) {
    if (run.sessionId === currentSessionId) continue;
    if (isForegroundRunStatus(run.status)) {
      ids.add(run.sessionId);
    }
  }
  return [...ids];
}

function cachedHistoryRefreshSessionIds(runs: LiveSessionSnapshot[]): string[] {
  return activeCacheSessionIds(runs, getState().currentSessionId);
}

const EDGE = { first: "first", last: "last" } as const;
type Edge = (typeof EDGE)[keyof typeof EDGE];

function historyBoundaryId(s: ReturnType<typeof getState>, edge: Edge): string | null {
  const cursor =
    edge === EDGE.first ? s.sessionView.historyBeforeCursor : s.sessionView.historyAfterCursor;
  if (cursor) return cursor;
  const order = edge === EDGE.first ? s.order : [...s.order].reverse();
  for (const id of order) {
    const msg = s.messages.get(id);
    if (msg?.sourceMessageId) return msg.sourceMessageId;
  }
  return null;
}

export async function refreshCachedSessionHistory(
  sessionId: string,
  options: CachedHistoryRefreshOptions = {}
): Promise<boolean> {
  const now = options.now ?? Date.now();
  const minIntervalMs =
    options.minIntervalMs ??
    cachedHistoryPace.get(sessionId)?.intervalMs ??
    ACTIVE_SESSION_CACHE_REFRESH_MS;
  const lastRefreshedAt = cachedHistoryRefreshedAt.get(sessionId) ?? 0;
  if (!options.force && lastRefreshedAt > 0 && now - lastRefreshedAt < minIntervalMs) return false;

  const existingRefresh = cachedHistoryRefreshes.get(sessionId);
  if (existingRefresh) return existingRefresh;

  const task = (async () => {
    if (!options.force && (await cachedHistoryUnchanged(sessionId))) {
      cachedHistoryRefreshedAt.set(sessionId, Date.now());
      const pace = cachedHistoryPace.get(sessionId);
      if (pace !== undefined)
        cachedHistoryPace.set(sessionId, {
          ...pace,
          intervalMs: Math.min(pace.intervalMs * 2, IDLE_SESSION_CACHE_REFRESH_MS)
        });
      return false;
    }
    const history = await getChatHistoryApi({ sessionId, limit: HISTORY_PAGE_LIMIT });
    const current = getState();
    if (current.currentSessionId === sessionId) return false;
    const existing = current.sessionCache.get(sessionId);
    const entry = cachedSessionFromHistory(sessionId, history, existing);
    cachedHistoryMarks.set(entry, historyMark(history));
    const sessionCache = new Map(current.sessionCache);
    putSessionCache(sessionCache, sessionId, entry, current, [current.currentSessionId]);
    setState({ sessionCache });
    cachedHistoryRefreshedAt.set(sessionId, Date.now());
    const signature = JSON.stringify([
      history.messages.length,
      history.messages.at(-1)?.message_id ?? null,
      history.active_work_tail.kind === ACTIVE_WORK.running
        ? history.active_work_tail.work.messages.length
        : null,
      history.runtime
    ]);
    const pace = cachedHistoryPace.get(sessionId);
    cachedHistoryPace.set(sessionId, {
      signature,
      intervalMs:
        pace?.signature === signature
          ? Math.min(pace.intervalMs * 2, IDLE_SESSION_CACHE_REFRESH_MS)
          : ACTIVE_SESSION_CACHE_REFRESH_MS
    });
    return true;
  })()
    .catch((error) => {
      if (options.force) throw error;
      return false;
    })
    .finally(() => {
      cachedHistoryRefreshes.delete(sessionId);
    });

  cachedHistoryRefreshes.set(sessionId, task);
  return task;
}

async function cachedHistoryUnchanged(sessionId: string): Promise<boolean> {
  const cached = getState().sessionCache.get(sessionId);
  const mark = cached === undefined ? undefined : cachedHistoryMarks.get(cached);
  if (mark === undefined) return false;
  const probe = await getChatHistoryApi({ sessionId, limit: 1 });
  return historyMark(probe) === mark && getState().sessionCache.get(sessionId) === cached;
}

function historyMark(history: HistoryResponse): string {
  return JSON.stringify([history.runtime, history.context_budget]);
}

export async function refreshCachedActiveSessionHistories(
  runs: LiveSessionSnapshot[],
  options: CachedHistoryRefreshOptions = {}
): Promise<void> {
  const sessionIds = cachedHistoryRefreshSessionIds(runs);
  await Promise.all(sessionIds.map((sessionId) => refreshCachedSessionHistory(sessionId, options)));
}

export async function loadAroundHistory({
  sessionId,
  options,
  authoritative
}: LoadAroundHistoryOptions): Promise<void> {
  const visit = getState().sessionView.historyVisit;
  const firstRequest = getChatHistoryApi(historyOptions(sessionId, options));
  const [first, canonicalMessageIds] = await Promise.all([firstRequest, authoritative]);
  if (!isCurrentHistoryVisit(sessionId, visit)) return;

  const pages = await loadHistoryGap({
    sessionId,
    visit,
    first,
    canonicalMessageIds,
    limit: options.limit
  });
  if (!isCurrentHistoryVisit(sessionId, visit)) return;
  const history = mergeContiguousHistoryPages(pages);
  retainHistoryPage({
    sessionId,
    visit,
    replace: true,
    page: { mode: "prepend", history }
  });
  applyHistoryPage({ sessionId, visit, mode: "prepend", history });
  applyRetainedHistoryToolResults({ sessionId, visit });
}

const nextTask = (): Promise<void> => sleep(0);

async function loadHistoryPage(sessionId: string, options: LoadHistoryPageOptions): Promise<void> {
  const visit = getState().sessionView.historyVisit;
  const history = await getChatHistoryApi(historyOptions(sessionId, options));
  if (!isCurrentHistoryVisit(sessionId, visit)) return;
  if (options.mode === RETAINED_HISTORY_MODE.prepend) {
    await nextTask();
    if (!isCurrentHistoryVisit(sessionId, visit)) return;
    const projection = projectHistoryResponse(history, false);
    await nextTask();
    if (!isCurrentHistoryVisit(sessionId, visit)) return;
    retainHistoryPage({ sessionId, visit, page: { mode: options.mode, history }, replace: false });
    applyHistoryPage({ sessionId, visit, mode: options.mode, history, projection });
    applyRetainedHistoryToolResults({ sessionId, visit });
    return;
  }
  retainHistoryPage({
    sessionId,
    visit,
    page: { mode: options.mode, history },
    replace: false
  });
  applyHistoryPage({ sessionId, visit, mode: options.mode, history });
  applyRetainedHistoryToolResults({ sessionId, visit });
}

async function loadHistoryGap({
  sessionId,
  visit,
  first,
  canonicalMessageIds,
  limit
}: {
  readonly sessionId: string;
  readonly visit: number;
  readonly first: HistoryResponse;
  readonly canonicalMessageIds: ReadonlySet<string>;
  readonly limit: number | undefined;
}): Promise<ReadonlyArray<HistoryResponse>> {
  const pages: HistoryResponse[] = [first];
  const seenCursors = new Set<string>();
  let page = first;

  while (page.page.has_more_after && !historyOverlaps(page, canonicalMessageIds)) {
    if (!isCurrentHistoryVisit(sessionId, visit)) return pages;
    const cursor = pageAfter(page.page) ?? page.messages.at(-1)?.message_id;
    if (cursor === undefined) {
      throw new Error("Located history page has more after it but no continuation cursor");
    }
    if (seenCursors.has(cursor)) {
      throw new Error(`Located history pagination repeated cursor ${cursor}`);
    }
    seenCursors.add(cursor);
    page = await getChatHistoryApi({
      sessionId,
      window: { kind: HISTORY_WINDOW.after, cursor },
      limit: limit ?? HISTORY_PAGE_LIMIT
    });
    pages.push(page);
  }
  return pages;
}

function historyOverlaps(
  history: HistoryResponse,
  canonicalMessageIds: ReadonlySet<string>
): boolean {
  return history.messages.some((message) => canonicalMessageIds.has(message.message_id));
}

function mergeContiguousHistoryPages(pages: ReadonlyArray<HistoryResponse>): HistoryResponse {
  const first = pages[0];
  const last = pages.at(-1);
  if (first === undefined || last === undefined) {
    throw new Error("Located history pagination produced no pages");
  }

  const order: string[] = [];
  const messages = new Map<string, HistoryMessage>();
  for (const page of pages) {
    for (const message of page.messages) {
      if (!messages.has(message.message_id)) order.push(message.message_id);
      messages.set(message.message_id, message);
    }
  }
  return {
    ...last,
    messages: order.flatMap((messageId) => {
      const message = messages.get(messageId);
      return message === undefined ? [] : [message];
    }),
    page: {
      has_more_before: first.page.has_more_before,
      has_more_after: false,
      bounds: pageBounds(pageBefore(first.page) ?? undefined, pageAfter(last.page) ?? undefined)
    }
  };
}

export async function loadOlderHistory(): Promise<void> {
  const s = getState();
  if (
    !s.currentSessionId ||
    !s.sessionView.historyHasMoreBefore ||
    s.sessionView.historyLoadingBefore
  )
    return;
  const sessionId = s.currentSessionId;
  const visit = s.sessionView.historyVisit;
  const before = historyBoundaryId(s, "first");
  if (!before) return;
  s.setHistoryLoading("before", true);
  try {
    await loadHistoryPage(sessionId, { mode: "prepend", before });
  } finally {
    if (isCurrentHistoryVisit(sessionId, visit)) {
      getState().setHistoryLoading("before", false);
    }
  }
}

export async function loadNewerHistory(): Promise<void> {
  const s = getState();
  if (
    !s.currentSessionId ||
    !s.sessionView.historyHasMoreAfter ||
    s.sessionView.historyLoadingAfter
  )
    return;
  const sessionId = s.currentSessionId;
  const visit = s.sessionView.historyVisit;
  const after = historyBoundaryId(s, "last");
  if (!after) return;
  s.setHistoryLoading("after", true);
  try {
    await loadHistoryPage(sessionId, { mode: "append", after });
  } finally {
    if (isCurrentHistoryVisit(sessionId, visit)) {
      getState().setHistoryLoading("after", false);
    }
  }
}
