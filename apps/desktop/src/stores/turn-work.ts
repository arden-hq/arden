import { UI_ROLE } from "@/stores/message-types";
import type { HistoryPage } from "@/api/chat";
import type { State } from "@/stores/types";
import type {
  TurnMeta,
  TurnWorkRequestState,
  TurnWorkState,
  UiMessage
} from "@/stores/message-types";
import { sameAuthority, UNKNOWN_AUTHORITY, type WorkAuthority } from "@/stores/work-authority";
import { LOAD_PHASE } from "@/lib/data/loadView";

export type SelectTurnWorkResult = {
  authorityBefore: WorkAuthority;
  page: TurnWorkState | null;
  request: TurnWorkRequestState | null;
};

export function unknownWork(turn: TurnMeta): TurnMeta {
  return { ...turn, hasWork: true, workBefore: UNKNOWN_AUTHORITY };
}

export function selectTurnWork(state: State, turnId: string): SelectTurnWorkResult {
  const authorityBefore = state.messages.get(turnId)?.turn?.workBefore ?? UNKNOWN_AUTHORITY;
  const held = state.turnWork.get(turnId);
  const pending = state.turnWorkRequests.get(turnId);
  const page =
    held !== undefined && sameAuthority(held.authorityBefore, authorityBefore) ? held : null;
  const request =
    pending !== undefined &&
    sameAuthority(pending.authorityBefore, authorityBefore) &&
    pending?.sessionId === state.currentSessionId &&
    pending?.visit === state.sessionView.historyVisit
      ? pending
      : null;
  return { authorityBefore, page, request };
}

export function carryTurnWork(
  held: Pick<State, "messages" | "turnWork">,
  messages: Map<string, UiMessage>
): Map<string, TurnWorkState> {
  const kept = new Map<string, TurnWorkState>();
  for (const [turnId, work] of held.turnWork) {
    const turn = messages.get(turnId)?.turn;
    if (turn == null || !sameAuthority(turn.workBefore, work.authorityBefore)) continue;
    const rows = work.ids.map((id) => messages.get(id) ?? held.messages.get(id));
    if (rows.some((row) => row === undefined)) continue;
    for (const row of rows)
      if (row !== undefined && !messages.has(row.id)) messages.set(row.id, row);
    kept.set(turnId, work);
  }
  return kept;
}

export function carryTurnWorkRequests(
  requests: State["turnWorkRequests"],
  messages: ReadonlyMap<string, UiMessage>
): State["turnWorkRequests"] {
  const kept = new Map<string, TurnWorkRequestState>();
  for (const [turnId, request] of requests) {
    if (request.phase !== LOAD_PHASE.loading) continue;
    const turn = messages.get(turnId)?.turn;
    if (turn == null || !sameAuthority(turn.workBefore, request.authorityBefore)) continue;
    kept.set(turnId, request);
  }
  return kept.size === requests.size ? requests : kept;
}

export function appendTurnWorkPage(
  previous: TurnWorkState | null,
  loaded: { readonly items: readonly UiMessage[]; readonly page: HistoryPage },
  authorityBefore: WorkAuthority
): { work: TurnWorkState; evictedIds: string[] } {
  const ids = loaded.items.flatMap((item) =>
    item.role === UI_ROLE.activity || item.role === UI_ROLE.reasoning ? [item.id] : []
  );
  const held = new Set(ids);
  return {
    work: {
      authorityBefore,
      ids,
      hasEarlier: loaded.page.has_more_before,
      hasLater: loaded.page.has_more_after
    },
    evictedIds: (previous?.ids ?? []).filter((id) => !held.has(id))
  };
}
