import type { ValueTable } from "@/lib/valueTable";
import type { SessionRunUsage } from "@arden-hq/protocol/runs";

export type TurnCall =
  | {
      readonly state: "answered";
      readonly input: number;
      readonly cached: number;
      readonly output: number;
      readonly durationMs: number | undefined;
      readonly contextWindow: number | undefined;
    }
  | { readonly state: "waiting" }
  | { readonly state: "missing" };

export const TURN_CALL_STATE: ValueTable<TurnCall["state"]> = {
  waiting: "waiting",
  answered: "answered",
  missing: "missing"
};

interface TurnTokens {
  readonly input: number;
  readonly cached: number;
  readonly output: number;
}

export interface TurnUsage {
  readonly turnId: string;
  readonly turnIndex: number | undefined;
  readonly running: boolean;
  readonly wallMs: number | undefined;
  readonly toolMs: number | undefined;
  readonly steps: number | undefined;
  readonly modelId: string | undefined;
  readonly effort: string | undefined;
  readonly runs: ReadonlyArray<{ readonly runId: string; readonly startedAt: string }>;
  readonly calls: ReadonlyArray<TurnCall>;
  readonly tokens: TurnTokens;
}

const callOf = (run: SessionRunUsage, call: SessionRunUsage["calls"][number]): TurnCall => {
  if (call.usage === null) return runEnded(run) ? { state: "missing" } : { state: "waiting" };
  return {
    state: "answered",
    input: call.usage.total - call.usage.completion,
    cached: call.usage.cache_read,
    output: call.usage.completion,
    durationMs:
      call.admitted_at === null || call.responded_at === null
        ? undefined
        : Math.max(0, Date.parse(call.responded_at) - Date.parse(call.admitted_at)),
    contextWindow: run.context_window ?? undefined
  };
};

const runEnded = (run: SessionRunUsage): boolean => run.ended_at !== null;

export function turnUsage(runs: ReadonlyArray<SessionRunUsage>): TurnUsage[] {
  const byTurn = new Map<string, SessionRunUsage[]>();
  for (const run of runs) {
    const turn = byTurn.get(run.turn_id) ?? [];
    turn.unshift(run);
    byTurn.set(run.turn_id, turn);
  }
  return [...byTurn].map(([turnId, turnRuns]) => {
    const calls = turnRuns.flatMap((run) => run.calls.map((call) => callOf(run, call)));
    const answered = calls.flatMap((call) =>
      call.state === TURN_CALL_STATE.answered ? [call] : []
    );
    const running = turnRuns.some((run) => !runEnded(run));
    const timed = turnRuns.flatMap((run) => (run.timing === null ? [] : [run.timing]));
    const latest = turnRuns.at(-1);
    return {
      turnId,
      turnIndex: turnRuns.find((run) => run.turn_index !== null)?.turn_index ?? undefined,
      running,
      wallMs: running
        ? undefined
        : turnRuns.reduce(
            (sum, run) =>
              sum + Date.parse(run.ended_at ?? run.started_at) - Date.parse(run.started_at),
            0
          ),
      toolMs: timed.length === 0 ? undefined : timed.reduce((sum, t) => sum + t.tool_time_ms, 0),
      steps: timed.length === 0 ? undefined : timed.reduce((sum, t) => sum + t.steps, 0),
      modelId: latest?.model_id ?? undefined,
      effort: latest?.reasoning_effort ?? undefined,
      runs: turnRuns.map((run) => ({ runId: run.run_id, startedAt: run.started_at })),
      calls,
      tokens: {
        input: answered.reduce((sum, call) => sum + call.input, 0),
        cached: answered.reduce((sum, call) => sum + call.cached, 0),
        output: answered.reduce((sum, call) => sum + call.output, 0)
      }
    };
  });
}
