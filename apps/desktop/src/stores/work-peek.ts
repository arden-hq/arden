import { UI_ROLE } from "@/stores/message-types";
import { isAgent, isCodeMode } from "@/domain/activity/agent";
import { isActiveAgentStatus, isTerminalAgentStatus } from "@/domain/run/agentStatus";
import { isPeekStep, isPeekTool, startedByStep } from "@/domain/work/workPeek";
import { toolDisplay } from "@/domain/tool-display";
import { activityItemsOf } from "@/stores/activity-item";
import { selectAgentActivityRows } from "@/stores/background-agent-domain";
import { compareProjectedItems } from "@/stores/history-response";
import { isHiddenUserRow } from "@/stores/transcript-display";
import { selectTurnWork } from "@/stores/turn-work";
import type { ActivityItem } from "@/stores/activity-types";
import type { State } from "@/stores/types";
import type { TurnMeta, UiMessage } from "@/stores/message-types";
import type { WorkPeekState } from "@/stores/peek-types";
import { turnMeta } from "@/stores/turn-meta";

// What a Work peek covers. There are two rules, and both read the chat by position:
//
//   A request  (opened from the live line)  everything since the owner's message.
//   A reply    (opened from a reply)        everything since the reply before it.
//
// One request can take many engine runs: each time a helper reports, a new run starts. Neither
// rule stops at a run's edge, so the owner never has to know what a run is.
//
// Callers wrap the array and object results in `useShallow`: each call returns a new one.

/** The part of a peek that says what it covers. */
export type PeekTarget = Pick<WorkPeekState, "turnId" | "replyId">;

/** A row that is a reply the owner can read. */
function isReply(row: UiMessage): boolean {
  return row.role === UI_ROLE.assistant && row.content.trim() !== "";
}

/** The runs of the request `turnId` is part of, oldest first: from the run the owner's (or an
 *  Automation's) message opened, to the last run before the next such message. */
function requestTurnIds(state: State, turnId: string): readonly string[] {
  const runs: { readonly id: string; opens: boolean }[] = [];
  const seen = new Map<string, (typeof runs)[number]>();
  // A message the owner just sent has no run yet: the next run to appear is the one it opens.
  let asked = false;
  for (const id of state.order) {
    const row = state.messages.get(id);
    if (row === undefined) continue;
    // A message sent while Arden works steers the run it lands in; it opens no request.
    const asks =
      row.role === UI_ROLE.automation ||
      (row.role === UI_ROLE.user && !isHiddenUserRow(row) && row.startsTurn !== false);
    if (row.turnId === null) {
      asked ||= asks;
      continue;
    }
    let run = seen.get(row.turnId);
    if (run === undefined) {
      run = { id: row.turnId, opens: asked };
      seen.set(row.turnId, run);
      runs.push(run);
      asked = false;
    }
    if (asks) run.opens = true;
  }
  const index = runs.findIndex((run) => run.id === turnId);
  if (index < 0) return [turnId];
  let first = index;
  while (first > 0 && runs[first]?.opens !== true) first -= 1;
  let last = index;
  while (last + 1 < runs.length && runs[last + 1]?.opens !== true) last += 1;
  return runs.slice(first, last + 1).map((run) => run.id);
}

/** The rows of some runs in transcript order. A finished run's work lives in `messages`
 *  outside `order` (it is paged in on demand), so each such row is put at its place among the
 *  rows of the window, by its position in the stored chat. */
function rowsOf(state: State, turnIds: readonly string[]): UiMessage[] {
  const wanted = new Set(turnIds);
  const rows = state.order.flatMap((id) => {
    const row = state.messages.get(id);
    return row?.turnId != null && wanted.has(row.turnId) ? [row] : [];
  });
  const held = new Set(rows.map((row) => row.id));
  for (const turnId of turnIds) {
    for (const id of selectTurnWork(state, turnId).page?.ids ?? []) {
      const paged = state.messages.get(id);
      if (paged === undefined || paged.turnId !== turnId || held.has(id)) continue;
      held.add(id);
      // After the last stored row that comes before it. Rows of a run that is still live carry
      // no position yet; they are the newest, so a stored row never lands behind them.
      const before = rows.findLastIndex(
        (row) => row.sourceIndex !== null && compareProjectedItems(row, paged) <= 0
      );
      rows.splice(before + 1, 0, paged);
    }
  }
  return rows;
}

/** What one peek covers. */
interface Span {
  /** The rows between the two ends, in transcript order. */
  readonly rows: readonly UiMessage[];
  /** The runs those rows can belong to, oldest first: the ones to read stored steps for. */
  readonly turnIds: readonly string[];
  /** The row the span starts after and the reply it ends at; a request has neither. */
  readonly from: UiMessage | null;
  readonly reply: UiMessage | null;
}

let lastSpan:
  | {
      readonly messages: State["messages"];
      readonly order: State["order"];
      readonly turnWork: State["turnWork"];
      readonly turnId: string;
      readonly replyId: string | null;
      readonly span: Span;
    }
  | undefined;

/** The span of a peek. The last answer is kept: the selectors of one render all ask for the
 *  same peek, and a commit replaces `messages`, `order` or `turnWork`. */
function spanOf(state: State, { turnId, replyId }: PeekTarget): Span {
  const { messages, order, turnWork } = state;
  if (
    lastSpan?.messages === messages &&
    lastSpan.order === order &&
    lastSpan.turnWork === turnWork &&
    lastSpan.turnId === turnId &&
    lastSpan.replyId === replyId
  )
    return lastSpan.span;
  const span = readSpan(state, turnId, replyId);
  lastSpan = { messages, order, turnWork, turnId, replyId, span };
  return span;
}

function readSpan(state: State, turnId: string, replyId: string | null): Span {
  const request = requestTurnIds(state, turnId);
  const all = rowsOf(state, request);
  if (replyId === null) return { rows: all, turnIds: request, from: null, reply: null };
  const end = all.findIndex((row) => row.id === replyId);
  if (end < 0) return { rows: [], turnIds: [turnId], from: null, reply: null };
  const start = all.findLastIndex((row, index) => index < end && isReply(row));
  const from = all[start] ?? null;
  const reply = all[end] ?? null;
  // Work after the earlier reply can sit in that reply's own run, so its run is read too.
  const first = Math.max(0, request.indexOf(from?.turnId ?? ""));
  const last = request.indexOf(reply?.turnId ?? turnId);
  return { rows: all.slice(start + 1, end), turnIds: request.slice(first, last + 1), from, reply };
}

/** The runs whose stored steps the peek may need, oldest first. */
export function selectPeekTurnIds(state: State, peek: PeekTarget): readonly string[] {
  return spanOf(state, peek).turnIds;
}

/** One run's own steps: what `openWorkPeek` checks before it asks the server for them. */
export function selectRunSteps(state: State, turnId: string): readonly ActivityItem[] {
  return rowsOf(state, [turnId])
    .flatMap(activityItemsOf)
    .filter((item) => isPeekStep(item, toolDisplay));
}

function spanItems(state: State, peek: PeekTarget): ActivityItem[] {
  return spanOf(state, peek).rows.flatMap(activityItemsOf);
}

export function selectTurnSteps(state: State, peek: PeekTarget): readonly ActivityItem[] {
  return spanItems(state, peek).filter((item) => isPeekStep(item, toolDisplay));
}

/** When the peek's work began and ended; `endedAt` is null while Arden still works on it.
 *  A reply's work runs from the reply before it (or the request's start) to that reply. */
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

/** True while Arden works on what the peek covers. A reply's work is over once it is written. */
export function selectPeekRunning(state: State, peek: PeekTarget): boolean {
  const now = state.currentTurnId;
  return (
    peek.replyId === null &&
    state.running &&
    now !== null &&
    spanOf(state, peek).turnIds.includes(now)
  );
}

/** The helpers behind the peek's work: started by its agent calls or its workflow steps, or
 *  begun or reported for this chat during it (a helper started before one reply reports before
 *  a later one). A reply's peek leaves out a helper that still runs. */
export function selectTurnSpawnedChildIds(state: State, peek: PeekTarget): readonly string[] {
  const items = spanItems(state, peek);
  const workflows = items.filter(isCodeMode);
  const time = selectPeekTurn(state, peek);
  const agents = Object.values(selectAgentActivityRows(state));
  const fromRows = agents.flatMap((agent) => {
    const started = workflows.some((item) => startedByStep(agent, item));
    // A helper is behind the work it began in and the work it reported into, and nothing
    // between: one still at work has not reported, so it is not behind every later reply.
    const end = time?.endedAt ?? Infinity;
    const began = time !== undefined && agent.createdAt >= time.startedAt && agent.createdAt < end;
    const reported =
      time !== undefined &&
      isTerminalAgentStatus(agent.status) &&
      agent.updatedAt > time.startedAt &&
      agent.updatedAt <= end;
    const here = agent.sessionId === state.currentSessionId && (began || reported);
    return started || here ? [agent.childSessionId] : [];
  });
  const ids = [
    ...new Set([
      ...items.flatMap((item) =>
        isAgent(item) && item.childAgent !== null ? [item.childAgent.childSessionId] : []
      ),
      ...fromRows
    ])
  ];
  if (peek.replyId === null) return ids;
  // A reply's peek is a record ("Worked for"): nothing in it still runs. A helper at work is in
  // the request's own peek, the one the live line opens, until it finishes.
  const atWork = new Set(
    agents.flatMap((agent) => (isActiveAgentStatus(agent.status) ? [agent.childSessionId] : []))
  );
  return ids.filter((id) => !atWork.has(id));
}

/** True when a reply has work behind it worth showing: a step or a helper since the reply
 *  before it. A finished run's steps are not in the store until they are paged in, so for such
 *  a run the answer comes from where the server says its tool calls sit (`toolCalls.seqs`). */
export function selectReplyHasWork(state: State, replyId: string): boolean {
  const turnId = state.messages.get(replyId)?.turnId;
  if (turnId === undefined || turnId === null) return false;
  const peek = { turnId, replyId };
  if (selectTurnSteps(state, peek).length + selectTurnSpawnedChildIds(state, peek).length > 0)
    return true;
  const { turnIds, from, reply } = spanOf(state, peek);
  const to = reply?.sourceIndex;
  if (to === undefined || to === null) return false;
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

/** Whether the peek still waits for a run's stored steps, or one of those reads failed. */
export function selectPeekLoad(state: State, peek: PeekTarget): "loading" | "failed" | null {
  const phases = spanOf(state, peek).turnIds.map((id) => selectTurnWork(state, id).request?.phase);
  if (phases.includes("loading")) return "loading";
  return phases.includes("failed") ? "failed" : null;
}

/** The run a step belongs to: a peek can show steps of several. */
export function selectStepTurnId(state: State, itemId: string): string | undefined {
  return state.messages.get(state.activityItemIndex.get(itemId) ?? "")?.turnId ?? undefined;
}

/** The turn the chat's newest row belongs to. */
export function selectLatestTurnId(state: State): string | null {
  for (let index = state.order.length - 1; index >= 0; index -= 1) {
    const id = state.order[index];
    const turnId = id === undefined ? undefined : state.messages.get(id)?.turnId;
    if (turnId != null) return turnId;
  }
  return null;
}

/** True for a request's peek when that request is the chat's newest: every helper still at
 *  work under the chat then belongs in it. */
export function selectIsLatestRequest(state: State, peek: PeekTarget): boolean {
  return peek.replyId === null && spanOf(state, peek).turnIds.at(-1) === selectLatestTurnId(state);
}
