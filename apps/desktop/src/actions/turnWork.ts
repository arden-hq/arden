import { CANONICAL_TURN_WORK, HISTORY_WINDOW, TURN_WORK_VIEW } from "@arden-hq/protocol/chat";
import { getTurnWorkApi, type HistoryPage } from "@/api/chat";
import { getState, type UiMessage } from "@/stores";
import type { TurnWorkRequestState } from "@/stores/message-types";
import { appendTurnWorkPage, selectTurnWork } from "@/stores/turn-work";
import { userErrorText } from "@/lib/format/userErrorText";
import { LOAD_PHASE } from "@/lib/data/loadView";

const TURN_WORK_PAGE_LIMIT = 100;

interface LoadedTurnWorkPage {
  readonly items: UiMessage[];
  readonly page: HistoryPage;
}

export async function loadTurnWorkPage({
  sessionId,
  turnId,
  before
}: {
  readonly sessionId: string;
  readonly turnId: string;
  readonly before?: string;
}): Promise<LoadedTurnWorkPage> {
  const response = await getTurnWorkApi({
    sessionId,
    turnId,
    limit: TURN_WORK_PAGE_LIMIT,
    view: TURN_WORK_VIEW.compact,
    window:
      before === undefined
        ? { kind: HISTORY_WINDOW.latest }
        : { kind: HISTORY_WINDOW.before, cursor: before }
  });
  if (response.turn_id !== turnId) {
    throw new Error(
      `Turn-work response identity mismatch: requested ${turnId}, received ${response.turn_id}`
    );
  }
  const rows =
    response.transcript.kind === CANONICAL_TURN_WORK.projected ? response.transcript.rows : [];
  const mismatched = rows.find((row) => row.turnId !== turnId);
  if (mismatched !== undefined) {
    throw new Error(
      `Turn-work row ${mismatched.id} belongs to ${mismatched.turnId ?? "none"}, expected ${turnId}`
    );
  }
  return { items: [...rows], page: response.page };
}

export async function loadTurnWork(turnId: string): Promise<void> {
  const state = getState();
  const sessionId = state.currentSessionId;
  if (sessionId === null) return;
  const { authorityBefore, request: active, page } = selectTurnWork(state, turnId);
  if (active || page) return;
  await requestPage(turnId, {
    sessionId,
    visit: state.sessionView.historyVisit,
    authorityBefore,
    phase: "loading"
  });
}

export async function retryTurnWork(turnId: string): Promise<void> {
  const state = getState();
  const failed = selectTurnWork(state, turnId).request;
  if (failed?.phase !== LOAD_PHASE.failed) return;
  await requestPage(turnId, {
    sessionId: failed.sessionId,
    visit: failed.visit,
    authorityBefore: failed.authorityBefore,
    phase: "loading"
  });
}

async function requestPage(
  turnId: string,
  request: Extract<TurnWorkRequestState, { phase: "loading" }>
): Promise<void> {
  getState().setTurnWorkRequest(turnId, request);
  const current = () => {
    const state = getState();
    return selectTurnWork(state, turnId).request === request;
  };
  try {
    const loaded = await loadTurnWorkPage({
      sessionId: request.sessionId,
      turnId
    });
    if (!current()) return;
    const state = getState();
    const previous = selectTurnWork(state, turnId).page;
    const next = appendTurnWorkPage(previous, loaded, request.authorityBefore);
    state.hydrateTurnWork(turnId, loaded.items, next.work, next.evictedIds);
  } catch (error) {
    if (!current()) return;
    getState().setTurnWorkRequest(turnId, {
      ...request,
      phase: "failed",
      error: userErrorText(error)
    });
  }
}
