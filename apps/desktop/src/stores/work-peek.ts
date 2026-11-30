import { isAgent, isCodeMode } from "@/domain/activity/agent";
import { isActiveAgentStatus } from "@/domain/run/agentStatus";
import { toolDisplay } from "@/domain/tool-display";
import { isPeekStep, isPeekTool, startedByStep } from "@/domain/work/workPeek";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { activityItemsOf } from "@/stores/activity-item";
import type { ActivityItem } from "@/stores/activity-types";
import { selectAgentActivityRows } from "@/stores/background-agent-domain";
import {
  UI_ROLE,
  type TurnMeta,
  type TurnWorkRequestState,
  type UiMessage
} from "@/stores/message-types";
import type { WorkPeekState } from "@/stores/peek-types";
import { selectCurrentSessionRunning } from "@/stores/run-lifecycle";
import { compareProjectedItems } from "@/stores/runtime-snapshot";
import { isHiddenUserRow } from "@/stores/transcript-display";
import { selectTurnWork } from "@/stores/turn-work";
import type { State } from "@/stores/types";
import { turnMeta } from "@/stores/ui-message";

export type PeekTarget = Pick<WorkPeekState, "turnId" | "replyId">;
const isReply = (row: UiMessage) => row.role === UI_ROLE.assistant && row.content.trim() !== "";

interface RunEntry {
  readonly id: string;
  opens: boolean;
}

interface Span {
  readonly rows: readonly UiMessage[];
  readonly turnIds: readonly string[];
  readonly from: UiMessage | null;
  readonly reply: UiMessage | null;
}

interface SpanCache {
  readonly messages: State["messages"];
  readonly order: State["order"];
  readonly turnWork: State["turnWork"];
  readonly byTurnId: Map<string, UiMessage[]>;
  readonly runs: readonly RunEntry[];
  readonly runIndexByTurnId: Map<string, number>;
  readonly requestRows: Map<string, readonly UiMessage[]>;
  readonly spans: Map<string, Span>;
}

let spanCache: SpanCache | undefined;

function getSpanCache(state: State): SpanCache {
  const { messages, order, turnWork } = state;
  if (
    spanCache !== undefined &&
    spanCache.messages === messages &&
    spanCache.order === order &&
    spanCache.turnWork === turnWork
  )
    return spanCache;
  const byTurnId = new Map<string, UiMessage[]>();
  const runs: RunEntry[] = [];
  const runIndexByTurnId = new Map<string, number>();
  let asked = false;
  for (const id of order) {
    const row = messages.get(id);
    if (!row) continue;
    const asks =
      row.role === UI_ROLE.automation ||
      (row.role === UI_ROLE.user && !isHiddenUserRow(row) && row.startsTurn !== false);
    if (row.turnId === null) {
      asked ||= asks;
      continue;
    }
    const list = byTurnId.get(row.turnId);
    if (list === undefined) byTurnId.set(row.turnId, [row]);
    else list.push(row);
    const existingIndex = runIndexByTurnId.get(row.turnId);
    let run: RunEntry | undefined;
    if (existingIndex === undefined) {
      run = { id: row.turnId, opens: asked };
      runIndexByTurnId.set(row.turnId, runs.length);
      runs.push(run);
      asked = false;
    } else {
      run = runs[existingIndex];
    }
    if (asks && run !== undefined) run.opens = true;
  }
  spanCache = {
    messages,
    order,
    turnWork,
    byTurnId,
    runs,
    runIndexByTurnId,
    requestRows: new Map(),
    spans: new Map()
  };
  return spanCache;
}

function requestTurnIds(cache: SpanCache, turnId: string): readonly string[] {
  const { runs, runIndexByTurnId } = cache;
  const index = runIndexByTurnId.get(turnId);
  if (index === undefined) return [turnId];
  let [first, last] = [index, index];
  while (first > 0 && !runs[first]?.opens) first -= 1;
  while (last + 1 < runs.length && !runs[last + 1]?.opens) last += 1;
  if (first === last) return [runs[first]?.id ?? turnId];
  return runs.slice(first, last + 1).map((run) => run.id);
}

function requestRowsOf(
  state: State,
  cache: SpanCache,
  request: readonly string[]
): readonly UiMessage[] {
  const groupKey = request[0] ?? "";
  const cached = cache.requestRows.get(groupKey);
  if (cached !== undefined) return cached;
  const { messages } = state;
  let all: UiMessage[];
  if (request.length === 1) {
    const rows = cache.byTurnId.get(groupKey);
    all = rows === undefined ? [] : rows.slice();
  } else {
    all = [];
    const wanted = new Set(request);
    for (const id of state.order) {
      const row = messages.get(id);
      if (row?.turnId != null && wanted.has(row.turnId)) all.push(row);
    }
  }
  let held: Set<string> | undefined;
  for (const id of request) {
    const pageIds = selectTurnWork(state, id).page?.ids;
    if (pageIds === undefined || pageIds.length === 0) continue;
    held ??= new Set(all.map((row) => row.id));
    for (const rowId of pageIds) {
      const paged = messages.get(rowId);
      if (!paged || paged.turnId !== id || held.has(rowId)) continue;
      held.add(rowId);
      const before = all.findLastIndex(
        (row) => row.sourceIndex !== null && compareProjectedItems(row, paged) <= 0
      );
      all.splice(before + 1, 0, paged);
    }
  }
  cache.requestRows.set(groupKey, all);
  return all;
}

function spanOf(state: State, { turnId, replyId }: PeekTarget): Span {
  const cache = getSpanCache(state);
  const key = replyId === null ? `${turnId}\u0000\u0000` : `${turnId}\u0000:${replyId}`;
  const cached = cache.spans.get(key);
  if (cached !== undefined) return cached;
  const request = requestTurnIds(cache, turnId);
  const all = requestRowsOf(state, cache, request);
  let span: Span = { rows: all, turnIds: request, from: null, reply: null };
  if (replyId !== null) {
    const end = all.findIndex((row) => row.id === replyId);
    if (end < 0) span = { rows: [], turnIds: [turnId], from: null, reply: null };
    else {
      const start = all.findLastIndex((row, index) => index < end && isReply(row));
      const [from, reply] = [all[start] ?? null, all[end] ?? null];
      span = {
        rows: all.slice(start + 1, end),
        turnIds: request.slice(
          Math.max(0, request.indexOf(from?.turnId ?? "")),
          request.indexOf(reply?.turnId ?? turnId) + 1
        ),
        from,
        reply
      };
    }
  }
  cache.spans.set(key, span);
  return span;
}

export const selectPeekTurnIds = (state: State, peek: PeekTarget): readonly string[] =>
  spanOf(state, peek).turnIds;
export const selectRunSteps = (state: State, turnId: string): readonly ActivityItem[] =>
  (getSpanCache(state).byTurnId.get(turnId) ?? [])
    .flatMap(activityItemsOf)
    .filter((item) => isPeekStep(item, toolDisplay));
export const selectTurnSteps = (state: State, peek: PeekTarget): readonly ActivityItem[] =>
  spanOf(state, peek)
    .rows.flatMap(activityItemsOf)
    .filter((item) => isPeekStep(item, toolDisplay));

export function selectPeekTurn(state: State, peek: PeekTarget): TurnMeta | undefined {
  const { turnIds, from, reply } = spanOf(state, peek);
  const first = state.messages.get(turnIds[0] ?? peek.turnId)?.turn;
  const last = state.messages.get(turnIds.at(-1) ?? peek.turnId)?.turn;
  if (reply === null && turnIds.length === 1) return last ?? undefined;
  const startedAt = from?.turn?.startedAt ?? first?.startedAt;
  const endedAt = reply === null ? last?.endedAt : (reply.turn?.startedAt ?? last?.endedAt);
  if (startedAt === undefined || endedAt === undefined) return last ?? undefined;
  return turnMeta({
    startedAt,
    endedAt,
    durationMs: endedAt === null ? null : endedAt - startedAt
  });
}

export const selectPeekRunning = (state: State, peek: PeekTarget): boolean =>
  peek.replyId === null &&
  selectCurrentSessionRunning(state) &&
  state.currentTurnId !== null &&
  spanOf(state, peek).turnIds.includes(state.currentTurnId);

export function selectTurnSpawnedChildIds(state: State, peek: PeekTarget): readonly string[] {
  const span = spanOf(state, peek);
  const items = span.rows.flatMap(activityItemsOf);
  const workflows = items.filter(isCodeMode);
  const spanTurnIds = new Set(span.turnIds);
  const agents = Object.values(selectAgentActivityRows(state));
  const ids = [
    ...new Set([
      ...items.flatMap((item) =>
        isAgent(item) && item.childAgent !== null ? [item.childAgent.childSessionId] : []
      ),
      ...agents.flatMap((agent) =>
        workflows.some((item) => startedByStep(agent, item)) ||
        (agent.sessionId === state.currentSessionId &&
          agent.parentTurnId !== null &&
          spanTurnIds.has(agent.parentTurnId))
          ? [agent.childSessionId]
          : []
      )
    ])
  ];
  if (peek.replyId === null) return ids;
  const atWork = new Set(
    agents.flatMap((a) => (isActiveAgentStatus(a.status) ? [a.childSessionId] : []))
  );
  return ids.filter((id) => !atWork.has(id));
}

export function selectReplyHasWork(state: State, replyId: string): boolean {
  const turnId = state.messages.get(replyId)?.turnId;
  if (turnId == null) return false;
  const peek = { turnId, replyId };
  const span = spanOf(state, peek);
  if (
    span.rows.some((row) => activityItemsOf(row).some((item) => isPeekStep(item, toolDisplay))) ||
    selectTurnSpawnedChildIds(state, peek).length > 0
  )
    return true;
  const { turnIds, from, reply } = span;
  const to = reply?.sourceIndex;
  if (to == null) return false;
  const after = from?.sourceIndex ?? -Infinity;
  return turnIds.some(
    (run) =>
      selectTurnWork(state, run).page === null &&
      (state.messages.get(run)?.turn?.toolCalls ?? []).some(
        (call) =>
          isPeekTool(call.name, toolDisplay) &&
          (call.seqs ?? []).some((seq) => seq >= after && seq < to)
      )
  );
}

export function selectPeekLoad(
  state: State,
  peek: PeekTarget
): TurnWorkRequestState["phase"] | null {
  const phases = spanOf(state, peek).turnIds.map((id) => selectTurnWork(state, id).request?.phase);
  if (phases.includes(LOAD_PHASE.loading)) return LOAD_PHASE.loading;
  return phases.includes(LOAD_PHASE.failed) ? LOAD_PHASE.failed : null;
}

export const selectStepTurnId = (state: State, itemId: string): string | undefined =>
  state.messages.get(state.activityItemIndex.get(itemId) ?? "")?.turnId ?? undefined;
export function selectLatestTurnId(state: State): string | null {
  for (let i = state.order.length - 1; i >= 0; i -= 1) {
    const turnId = state.messages.get(state.order[i] ?? "")?.turnId;
    if (turnId != null) return turnId;
  }
  return null;
}
export const selectIsLatestRequest = (state: State, peek: PeekTarget): boolean =>
  peek.replyId === null && spanOf(state, peek).turnIds.at(-1) === selectLatestTurnId(state);
