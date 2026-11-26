import type { ValueTable } from "@/lib/valueTable";
import {
  CALL_METER,
  CONTEXT_WINDOW,
  RUN_MODEL,
  RUN_REASONING,
  RUN_TIMING,
  STAMP,
  TURN_PLACE,
  type RunStamp,
  type SessionRunUsage
} from "@arden-hq/protocol/runs";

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

const callDuration = (admitted: RunStamp, responded: RunStamp): number | undefined =>
  admitted.kind === STAMP.at && responded.kind === STAMP.at
    ? Math.max(0, Date.parse(responded.at) - Date.parse(admitted.at))
    : undefined;

const callOf = (run: SessionRunUsage, call: SessionRunUsage["calls"][number]): TurnCall => {
  if (call.usage.kind === CALL_METER.awaiting)
    return runEnded(run) ? { state: "missing" } : { state: "waiting" };
  const usage = call.usage.usage;
  return {
    state: "answered",
    input: usage.total - usage.completion,
    cached: usage.cache_read,
    output: usage.completion,
    durationMs: callDuration(call.admitted, call.responded),
    contextWindow:
      run.context_window.kind === CONTEXT_WINDOW.known ? run.context_window.tokens : undefined
  };
};

const runEnded = (run: SessionRunUsage): boolean => run.ended.kind === STAMP.at;

const timedOf = (run: SessionRunUsage) =>
  run.timing.kind === RUN_TIMING.timed ? [run.timing] : [];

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
    const timed = turnRuns.flatMap(timedOf);
    const latest = turnRuns.at(-1);
    return {
      turnId,
      turnIndex: turnRuns.flatMap((run) =>
        run.turn.kind === TURN_PLACE.indexed ? [run.turn.index] : []
      )[0],
      running,
      wallMs: running
        ? undefined
        : turnRuns.reduce(
            (sum, run) =>
              sum +
              Date.parse(run.ended.kind === STAMP.at ? run.ended.at : run.started_at) -
              Date.parse(run.started_at),
            0
          ),
      toolMs: timed.length === 0 ? undefined : timed.reduce((sum, t) => sum + t.tool_time_ms, 0),
      steps: timed.length === 0 ? undefined : timed.reduce((sum, t) => sum + t.steps, 0),
      modelId: latest?.model.kind === RUN_MODEL.model ? latest.model.model_id : undefined,
      effort: latest?.reasoning.kind === RUN_REASONING.effort ? latest.reasoning.effort : undefined,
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
