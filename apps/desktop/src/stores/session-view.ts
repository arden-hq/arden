import { pageAfter, pageBefore } from "@/api/chat";
import type { HistoryPage } from "@/api/chat";
import { type RelativeSide } from "@/lib/relativeSide";

type HistoryPhase = "idle" | "cached-preview";

export interface SessionViewState {
  currentSessionId: string | null;
  historyVisit: number;
  historyPhase: HistoryPhase;
  historyError: string | null;
  cachePreviewRestoredFor: string | null;
  canonicalHistoryRequired: boolean;
  historyLoadedFor: string | null;
  historyLoadedVisit: number | null;
  historyHasMoreBefore: boolean;
  historyHasMoreAfter: boolean;
  historyBeforeCursor: string | null;
  historyAfterCursor: string | null;
  historyLoadingBefore: boolean;
  historyLoadingAfter: boolean;
}

export type HistoryPageMergeMode = "replace" | "refresh" | "prepend" | "append";

export function createInitialSessionViewState(): SessionViewState {
  return {
    currentSessionId: null,
    historyVisit: 0,
    historyPhase: "idle",
    historyError: null,
    cachePreviewRestoredFor: null,
    canonicalHistoryRequired: false,
    historyLoadedFor: null,
    historyLoadedVisit: null,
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

export function reduceHistoryLoadSucceeded(
  state: SessionViewState,
  sessionId: string,
  page?: HistoryPage,
  mode: HistoryPageMergeMode = "replace"
): SessionViewState {
  return {
    ...state,
    currentSessionId: sessionId,
    historyPhase: "idle",
    historyError: null,
    cachePreviewRestoredFor: null,
    canonicalHistoryRequired: false,
    historyLoadedFor: sessionId,
    historyLoadedVisit: state.historyVisit,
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
  return direction === "before"
    ? { ...state, historyLoadingBefore: loading }
    : { ...state, historyLoadingAfter: loading };
}

function historyHasMoreBeforeAfterSuccess(
  state: SessionViewState,
  page: HistoryPage | undefined,
  mode: HistoryPageMergeMode
): boolean {
  if (mode === "append") return state.historyHasMoreBefore || Boolean(page?.has_more_before);
  if (mode === "refresh") return state.historyHasMoreBefore;
  return page?.has_more_before ?? false;
}

function historyHasMoreAfterAfterSuccess(
  state: SessionViewState,
  page: HistoryPage | undefined,
  mode: HistoryPageMergeMode
): boolean {
  if (mode === "prepend") return state.historyHasMoreAfter || Boolean(page?.has_more_after);
  return page?.has_more_after ?? false;
}

function historyBeforeCursorAfterSuccess(
  state: SessionViewState,
  page: HistoryPage | undefined,
  mode: HistoryPageMergeMode
): string | null {
  if (mode === "append") return state.historyBeforeCursor ?? pageBefore(page);
  if (mode === "refresh") return state.historyBeforeCursor;
  return pageBefore(page) ?? state.historyBeforeCursor ?? null;
}

function historyAfterCursorAfterSuccess(
  state: SessionViewState,
  page: HistoryPage | undefined,
  mode: HistoryPageMergeMode
): string | null {
  if (mode === "prepend") return state.historyAfterCursor ?? pageAfter(page);
  return pageAfter(page) ?? state.historyAfterCursor ?? null;
}
