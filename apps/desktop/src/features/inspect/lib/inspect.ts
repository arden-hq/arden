import {
  CALL_METER,
  CONTEXT_WINDOW,
  RUN_MODEL,
  RUN_REASONING,
  RUN_TIMING,
  STAMP,
  TURN_PLACE,
  type RunEvent,
  type RunStamp,
  type SessionRunUsage
} from "@arden-hq/protocol/runs";

export type InspectMode = "control" | "icon" | "element";

export interface ElementMetrics {
  rect: DOMRect;
  padding: { top: number; right: number; bottom: number; left: number };
  borderRadius: string;
  gap: { axis: "row" | "column"; size: number; rect: DOMRect }[];
}

export function resolveInspectTarget(el: Element, mode: InspectMode): Element {
  switch (mode) {
    case "control":
      return (
        el.closest(
          "button, a[href], input, textarea, select, [role='button'], [role='tab'], [role='menuitem']"
        ) ??
        el.closest("svg") ??
        el
      );
    case "icon":
      return (
        el.closest("svg") ??
        Array.from(el.querySelectorAll("svg")).find((svg) => {
          for (let node: Element | null = svg; node; node = node.parentElement) {
            const style = getComputedStyle(node);
            if (style.opacity === "0" || style.visibility === "hidden" || style.display === "none")
              return false;
            if (node === el) break;
          }
          return true;
        }) ??
        el
      );
    case "element":
      return el;
  }
}

const GAP_DISPLAYS = new Set(["flex", "inline-flex", "grid", "inline-grid"]);

function computeGapStrips(el: Element, display: string): ElementMetrics["gap"] {
  if (!GAP_DISPLAYS.has(display)) return [];
  const rects = Array.from(el.children).flatMap((child) => {
    const cs = getComputedStyle(child);
    if (
      child.hasAttribute("data-inspect-ui") ||
      cs.position === "absolute" ||
      cs.position === "fixed"
    )
      return [];
    const rect = child.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 ? [rect] : [];
  });
  if (rects.length < 2) return [];
  const sameRow = Math.max(...rects.map((r) => r.top)) < Math.min(...rects.map((r) => r.bottom));
  const sameColumn = Math.max(...rects.map((r) => r.left)) < Math.min(...rects.map((r) => r.right));
  if (sameRow === sameColumn) return [];
  const sorted = rects.sort((a, b) => (sameRow ? a.left - b.left : a.top - b.top));
  return sorted.slice(1).flatMap((b, index): ElementMetrics["gap"] => {
    const a = sorted[index];
    if (a === undefined) return [];
    const size = sameRow ? b.left - a.right : b.top - a.bottom;
    if (size <= 0) return [];
    if (sameRow) {
      const top = Math.max(a.top, b.top);
      return [
        {
          axis: "row",
          size,
          rect: new DOMRect(a.right, top, size, Math.min(a.bottom, b.bottom) - top)
        }
      ];
    }
    const left = Math.max(a.left, b.left);
    return [
      {
        axis: "column",
        size,
        rect: new DOMRect(left, a.bottom, Math.min(a.right, b.right) - left, size)
      }
    ];
  });
}

export function measureElement(el: Element): ElementMetrics {
  const cs = getComputedStyle(el);
  return {
    rect: el.getBoundingClientRect(),
    padding: {
      top: parseFloat(cs.paddingTop) || 0,
      right: parseFloat(cs.paddingRight) || 0,
      bottom: parseFloat(cs.paddingBottom) || 0,
      left: parseFloat(cs.paddingLeft) || 0
    },
    borderRadius: cs.borderRadius,
    gap: computeGapStrips(el, cs.display)
  };
}

export interface RunEventRow {
  readonly firstSequence: number;
  readonly lastSequence: number;
  readonly type: string;
  readonly tool: string | undefined;
  readonly count: number;
  readonly offsetMs: number;
  readonly first: RunEvent["event"];
}

const subjectOf = (event: RunEvent["event"]): string | undefined => {
  if ("tool_call_id" in event && typeof event.tool_call_id === "string") return event.tool_call_id;
  if ("message_id" in event && typeof event.message_id === "string") return event.message_id;
  return undefined;
};

const toolOf = (event: RunEvent["event"]): string | undefined => {
  if (event.type === "TOOL_CALL_START") return event.tool_call_name;
  if (event.type === "TOOL_CALL_RESULT") return event.name;
  return undefined;
};

export function runEventRows(events: ReadonlyArray<RunEvent>, startedAt: string): RunEventRow[] {
  const start = Date.parse(startedAt);
  const rows: RunEventRow[] = [];
  const toolNames = new Map<string, string>();
  let previousSubject: string | undefined;
  for (const record of events) {
    const { event } = record;
    const subject = subjectOf(event);
    const named = toolOf(event);
    if (named !== undefined && subject !== undefined) toolNames.set(subject, named);
    const last = rows.at(-1);
    if (last !== undefined && last.type === event.type && previousSubject === subject) {
      rows[rows.length - 1] = { ...last, lastSequence: record.sequence, count: last.count + 1 };
      continue;
    }
    previousSubject = subject;
    rows.push({
      firstSequence: record.sequence,
      lastSequence: record.sequence,
      type: event.type,
      tool: named ?? (subject === undefined ? undefined : toolNames.get(subject)),
      count: 1,
      offsetMs: Math.max(0, Date.parse(record.created_at) - start),
      first: event
    });
  }
  return rows;
}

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
  readonly tokens: { readonly input: number; readonly cached: number; readonly output: number };
}

const callDuration = (admitted: RunStamp, responded: RunStamp): number | undefined =>
  admitted.kind === STAMP.at && responded.kind === STAMP.at
    ? Math.max(0, Date.parse(responded.at) - Date.parse(admitted.at))
    : undefined;

const runEnded = (run: SessionRunUsage): boolean => run.ended.kind === STAMP.at;

const callOf = (run: SessionRunUsage, call: SessionRunUsage["calls"][number]): TurnCall => {
  if (call.usage.kind === CALL_METER.awaiting)
    return runEnded(run) ? { state: "missing" } : { state: "waiting" };
  const { usage } = call.usage;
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

export function turnUsage(runs: ReadonlyArray<SessionRunUsage>): TurnUsage[] {
  const byTurn = new Map<string, SessionRunUsage[]>();
  for (const run of runs) {
    const turn = byTurn.get(run.turn_id) ?? [];
    turn.unshift(run);
    byTurn.set(run.turn_id, turn);
  }
  return [...byTurn].map(([turnId, turnRuns]) => {
    const calls = turnRuns.flatMap((run) => run.calls.map((call) => callOf(run, call)));
    const answered = calls.flatMap((call) => (call.state === "answered" ? [call] : []));
    const running = turnRuns.some((run) => !runEnded(run));
    const timed = turnRuns.flatMap((run) =>
      run.timing.kind === RUN_TIMING.timed ? [run.timing] : []
    );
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
