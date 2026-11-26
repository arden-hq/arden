import { pageAfter, pageBefore } from "@/api/chat";
import type { HistoryPage } from "@/api/chat";
import type { HistoryPhase } from "@/stores/domains";
import { RELATIVE_SIDE, type RelativeSide } from "@/lib/relativeSide";

export interface SessionViewState {
  currentSessionId: string | null;
  historyVisit: number;
  historyPhase: HistoryPhase;
  historyError: string | null;
  cachePreviewRestoredFor: string | null;
  canonicalHistoryRequired: boolean;
  historyLoadedFor: string | null;
  historyHasMoreBefore: boolean;
  historyHasMoreAfter: boolean;
  historyBeforeCursor: string | null;
  historyAfterCursor: string | null;
  historyLoadingBefore: boolean;
  historyLoadingAfter: boolean;
}

export const HISTORY_PAGE_MERGE_MODE = {
  replace: "replace",
  prepend: "prepend",
  append: "append"
} as const;
export type HistoryPageMergeMode =
  (typeof HISTORY_PAGE_MERGE_MODE)[keyof typeof HISTORY_PAGE_MERGE_MODE];

export function createInitialSessionViewState(): SessionViewState {
  return {
    currentSessionId: null,
    historyVisit: 0,
    historyPhase: "idle",
    historyError: null,
    cachePreviewRestoredFor: null,
    canonicalHistoryRequired: false,
    historyLoadedFor: null,
    historyHasMoreBefore: false,
    historyHasMoreAfter: false,
    historyBeforeCursor: null,
    historyAfterCursor: null,
    historyLoadingBefore: false,
    historyLoadingAfter: false
  };
}

export function reduceSessionSelected(
  state: SessionViewState,
  sessionId: string | null
): SessionViewState {
  if (state.currentSessionId === sessionId) return state;

  const historyVisit = state.historyVisit + 1;
  if (sessionId === null) return { ...createInitialSessionViewState(), historyVisit };

  return {
    ...createInitialSessionViewState(),
    currentSessionId: sessionId,
    historyVisit,
    canonicalHistoryRequired: true
  };
}

export function reduceTranscriptReverted(state: SessionViewState): SessionViewState {
  return {
    ...state,
    historyVisit: state.historyVisit + 1,
    historyHasMoreBefore: false,
    historyHasMoreAfter: false,
    historyBeforeCursor: null,
    historyAfterCursor: null,
    historyLoadingBefore: false,
    historyLoadingAfter: false
  };
}

export function reduceCachePreviewRestored(
  state: SessionViewState,
  sessionId: string
): SessionViewState {
  const hasLoadedHistory = state.historyLoadedFor === sessionId;
  return {
    ...state,
    currentSessionId: sessionId,
    historyPhase: "cached-preview",
    historyError: null,
    cachePreviewRestoredFor: sessionId,
    canonicalHistoryRequired: true,
    historyLoadedFor: hasLoadedHistory ? sessionId : null,
    historyHasMoreBefore: hasLoadedHistory ? state.historyHasMoreBefore : false,
    historyHasMoreAfter: hasLoadedHistory ? state.historyHasMoreAfter : false,
    historyBeforeCursor: hasLoadedHistory ? state.historyBeforeCursor : null,
    historyAfterCursor: hasLoadedHistory ? state.historyAfterCursor : null,
    historyLoadingBefore: false,
    historyLoadingAfter: false
  };
}

export function reduceHistoryLoadSucceeded(
  state: SessionViewState,
  sessionId: string,
  page?: HistoryPage,
  mode: HistoryPageMergeMode = HISTORY_PAGE_MERGE_MODE.replace
): SessionViewState {
  return {
    ...state,
    currentSessionId: sessionId,
    historyPhase: "idle",
    historyError: null,
    cachePreviewRestoredFor: null,
    canonicalHistoryRequired: false,
    historyLoadedFor: sessionId,
    historyHasMoreBefore: historyHasMoreBeforeAfterSuccess(state, page, mode),
    historyHasMoreAfter: historyHasMoreAfterAfterSuccess(state, page, mode),
    historyBeforeCursor: historyBeforeCursorAfterSuccess(state, page, mode),
    historyAfterCursor: historyAfterCursorAfterSuccess(state, page, mode),
    historyLoadingBefore: false,
    historyLoadingAfter: false
  };
}

export function reduceHistoryLoadFailed(
  state: SessionViewState,
  sessionId: string,
  error: string
): SessionViewState {
  if (state.currentSessionId !== sessionId) return state;

  return {
    ...state,
    historyPhase: state.cachePreviewRestoredFor === sessionId ? "cached-preview" : "idle",
    historyError: error,
    canonicalHistoryRequired: true,
    historyLoadingBefore: false,
    historyLoadingAfter: false
  };
}

export function reduceHistoryPageLoading(
  state: SessionViewState,
  direction: RelativeSide,
  loading: boolean
): SessionViewState {
  return direction === RELATIVE_SIDE.before
    ? { ...state, historyLoadingBefore: loading }
    : { ...state, historyLoadingAfter: loading };
}

function historyHasMoreBeforeAfterSuccess(
  state: SessionViewState,
  page: HistoryPage | undefined,
  mode: HistoryPageMergeMode
): boolean {
  if (mode === HISTORY_PAGE_MERGE_MODE.append)
    return state.historyHasMoreBefore || Boolean(page?.has_more_before);
  return page?.has_more_before ?? false;
}

function historyHasMoreAfterAfterSuccess(
  state: SessionViewState,
  page: HistoryPage | undefined,
  mode: HistoryPageMergeMode
): boolean {
  if (mode === HISTORY_PAGE_MERGE_MODE.prepend)
    return state.historyHasMoreAfter || Boolean(page?.has_more_after);
  return page?.has_more_after ?? false;
}

function historyBeforeCursorAfterSuccess(
  state: SessionViewState,
  page: HistoryPage | undefined,
  mode: HistoryPageMergeMode
): string | null {
  if (mode === HISTORY_PAGE_MERGE_MODE.append) return state.historyBeforeCursor ?? pageBefore(page);
  return pageBefore(page) ?? state.historyBeforeCursor ?? null;
}

function historyAfterCursorAfterSuccess(
  state: SessionViewState,
  page: HistoryPage | undefined,
  mode: HistoryPageMergeMode
): string | null {
  if (mode === HISTORY_PAGE_MERGE_MODE.prepend) return state.historyAfterCursor ?? pageAfter(page);
  return pageAfter(page) ?? state.historyAfterCursor ?? null;
}
