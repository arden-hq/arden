import { isAgent, isCodeMode } from "@/domain/activity/agent";
import { isPeekStep, startedByStep } from "@/domain/work/workPeek";
import { toolDisplay } from "@/domain/tool-display";
import { activityItemsOf } from "@/stores/activity-item";
import { selectAgentActivityRows } from "@/stores/background-agent-domain";
import { isHiddenUserRow } from "@/stores/transcript-display";
import { selectTurnWork } from "@/stores/turn-work";
import type { ActivityItem, State, TurnMeta, UiMessage } from "@/stores/types";

// Callers wrap the array and object results in `useShallow`: each call returns a new one.

/** One run of the chat, as the peek's span rule reads it. */
interface Run {
  readonly id: string;
  /** The owner (or an Automation) asked for it: it opens a request. */
  readonly opens: boolean;
  /** It left a reply the owner can read. */
  readonly replied: boolean;
}

const runsOf = new WeakMap<
  ReadonlyMap<string, UiMessage>,
  { readonly order: readonly string[]; readonly runs: readonly Run[] }
>();

/** The chat's runs in transcript order. Kept for one `messages` Map and `order`: a commit
 *  replaces them, so every selector of one render reads the same list. */
function chatRuns(state: State): readonly Run[] {
  const held = runsOf.get(state.messages);
  if (held?.order === state.order) return held.runs;
  const facts = new Map<string, { opens: boolean; replied: boolean }>();
  // A message the owner just sent has no run yet: the next run to appear is the one it opens.
  let asked = false;
  for (const id of state.order) {
    const row = state.messages.get(id);
    if (row === undefined) continue;
    const asks = row.role === "automation" || (row.role === "user" && !isHiddenUserRow(row));
    if (row.turnId === undefined) {
      asked ||= asks;
      continue;
    }
    const fact = facts.get(row.turnId) ?? { opens: asked, replied: false };
    facts.set(row.turnId, fact);
    asked = false;
    if (asks) fact.opens = true;
    if (row.role === "assistant" && row.content.trim() !== "") fact.replied = true;
  }
  const runs = [...facts].map(([id, fact]): Run => ({ id, ...fact }));
  runsOf.set(state.messages, { order: state.order, runs });
  return runs;
}

/** The runs one peek covers, oldest first.
 *
 *  One request from the owner can take many runs: each time a helper reports, the engine starts
 *  a new one. The owner asked once, so the peek does not stop at a run's edge.
 *  - `whole` (opened from the live line): every run of the request, from the owner's message to
 *    the newest one. Runs that start later join it, so it stays right while Arden works.
 *  - Otherwise (opened from a reply): the reply's run and the runs before it that left no reply
 *    of their own, back to the last one that did. That is the work behind that reply. */
export function selectPeekTurnIds(state: State, turnId: string, whole = false): readonly string[] {
  const runs = chatRuns(state);
  const index = runs.findIndex((run) => run.id === turnId);
  if (index < 0) return [turnId];
  let first = index;
  while (first > 0 && runs[first]?.opens !== true && (whole || runs[first - 1]?.replied !== true))
    first -= 1;
  let last = index;
  while (whole && last + 1 < runs.length && runs[last + 1]?.opens !== true) last += 1;
  return runs.slice(first, last + 1).map((run) => run.id);
}

/** Every row of one run, in transcript order. A finished run's work lives in `messages`
 *  outside `order` (it is paged in on demand), so its page ids come first and the rows
 *  still in the window follow. `order`, not Map insertion order, is the transcript order. */
function runItems(state: State, turnId: string): ActivityItem[] {
  const paged = selectTurnWork(state, turnId).page?.ids ?? [];
  const windowed = state.order.filter((id) => state.messages.get(id)?.turnId === turnId);
  return [...new Set([...paged, ...windowed])].flatMap((id) => {
    const message = state.messages.get(id);
    return message?.turnId === turnId ? activityItemsOf(message) : [];
  });
}

function peekItems(state: State, turnId: string, whole: boolean): ActivityItem[] {
  return selectPeekTurnIds(state, turnId, whole).flatMap((id) => runItems(state, id));
}

/** One run's own steps: what `openWorkPeek` checks before it asks the server for them. */
export function selectRunSteps(state: State, turnId: string): readonly ActivityItem[] {
  return runItems(state, turnId).filter((item) => isPeekStep(item, toolDisplay));
}

export function selectTurnSteps(
  state: State,
  turnId: string,
  whole = false
): readonly ActivityItem[] {
  return peekItems(state, turnId, whole).filter((item) => isPeekStep(item, toolDisplay));
}

/** When the peek's runs began and ended. One run answers with its own times; several answer
 *  with the first one's start and the last one's end, waiting for helpers included. */
export function selectPeekTurn(state: State, turnId: string, whole = false): TurnMeta | undefined {
  const ids = selectPeekTurnIds(state, turnId, whole);
  const first = state.messages.get(ids[0] ?? turnId)?.turn;
  const last = state.messages.get(ids.at(-1) ?? turnId)?.turn;
  if (ids.length === 1 || last === undefined || first === undefined) return last ?? first;
  return {
    startedAt: first.startedAt,
    endedAt: last.endedAt,
    durationMs: last.endedAt === null ? null : last.endedAt - first.startedAt
  };
}

/** True while one of the peek's runs is the one Arden works in now. */
export function selectPeekRunning(state: State, turnId: string, whole = false): boolean {
  const now = state.currentTurnId;
  return state.running && now !== null && selectPeekTurnIds(state, turnId, whole).includes(now);
}

/** The helpers behind the peek's runs: started by their agent calls or their workflow steps,
 *  or, when the peek covers several runs, at work for this chat while those runs went on (a
 *  helper started in an earlier run reports into a later one). */
export function selectTurnSpawnedChildIds(
  state: State,
  turnId: string,
  whole = false
): readonly string[] {
  const items = peekItems(state, turnId, whole);
  const workflows = items.filter(isCodeMode);
  const span = selectPeekTurn(state, turnId, whole);
  const several = selectPeekTurnIds(state, turnId, whole).length > 1;
  const fromRows =
    workflows.length === 0 && !several
      ? []
      : Object.values(selectAgentActivityRows(state)).flatMap((agent) => {
          if (agent.childSessionId === undefined) return [];
          const started = workflows.some((item) => startedByStep(agent, item));
          const during =
            several &&
            span !== undefined &&
            agent.sessionId === state.currentSessionId &&
            agent.createdAt < (span.endedAt ?? Infinity) &&
            agent.updatedAt > span.startedAt;
          return started || during ? [agent.childSessionId] : [];
        });
  return [
    ...new Set([
      ...items.flatMap((item) =>
        isAgent(item) && item.childAgent?.childSessionId !== undefined
          ? [item.childAgent.childSessionId]
          : []
      ),
      ...fromRows
    ])
  ];
}

/** Whether the peek still waits for a run's stored steps, or one of those reads failed. */
export function selectPeekLoad(
  state: State,
  turnId: string,
  whole = false
): "loading" | "failed" | null {
  const phases = selectPeekTurnIds(state, turnId, whole).map(
    (id) => selectTurnWork(state, id).request?.phase
  );
  if (phases.includes("loading")) return "loading";
  return phases.includes("failed") ? "failed" : null;
}

/** The run a step belongs to: a peek can show steps of several. */
export function selectStepTurnId(state: State, itemId: string): string | undefined {
  return state.messages.get(state.activityItemIndex.get(itemId) ?? "")?.turnId;
}

/** The turn the chat's newest row belongs to. */
export function selectLatestTurnId(state: State): string | null {
  for (let index = state.order.length - 1; index >= 0; index -= 1) {
    const id = state.order[index];
    const turnId = id === undefined ? undefined : state.messages.get(id)?.turnId;
    if (turnId !== undefined) return turnId;
  }
  return null;
}

/** True when the peek's newest run is the chat's newest. */
export function selectIsLatestTurn(state: State, turnId: string, whole = false): boolean {
  return selectLatestTurnId(state) === (selectPeekTurnIds(state, turnId, whole).at(-1) ?? turnId);
}
