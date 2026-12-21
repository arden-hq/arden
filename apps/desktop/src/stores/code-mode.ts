import {
  CODE_MODE_TRACE_AGENT_STATUS,
  SCRIPT_DATA_KIND,
  codeModeCallsFromData,
  decodeCodeModeTrace,
  traceHasWork,
  type TranscriptCodeModeSubcalls,
  type TranscriptCodeModeTrace,
  type TranscriptCodeModeTraceAgent
} from "@arden-hq/protocol/chat";
import { callKindWords, runningVerb, toolMeta } from "@/domain/activity/callWords";
import { namedTool } from "@arden-hq/protocol/views";
import { AGENT_RUN, type ScriptAgentAttempt } from "@arden-hq/protocol/workflows";
import { countOf } from "@arden-hq/std/count";

export type CodeModeTraceAgent = TranscriptCodeModeTraceAgent;
export type CodeModeTrace = TranscriptCodeModeTrace;
export { CODE_MODE_TRACE_AGENT_STATUS, SCRIPT_DATA_KIND, traceHasWork };

const SUMMARY_KINDS = 2;

export function codeModeCallsFromToolResultData(data: unknown): ReadonlyArray<string> | undefined {
  return codeModeCallsFromData(data);
}

export function codeModeCallSummary(
  calls: ReadonlyArray<string> | undefined,
  state: "running" | "done"
): string | undefined {
  if (!calls || calls.length === 0) return undefined;
  const kinds = new Map<string, { verb: string; noun: string | null; count: number }>();
  for (const name of calls) {
    const tool = { name, displayName: null };
    const { verb, noun } =
      toolMeta(name) === undefined
        ? { verb: `Used ${namedTool(tool)}`, noun: null }
        : callKindWords({ ...tool, args: null, icon: null, noun: null });
    const key = `${verb}/${noun ?? ""}`;
    const seen = kinds.get(key) ?? { verb, noun, count: 0 };
    seen.count += 1;
    kinds.set(key, seen);
  }
  const phrases = [...kinds.values()].map(({ verb, noun, count }) => {
    const done =
      noun === null
        ? `${verb}${count > 1 ? ` ×${count}` : ""}`
        : `${verb.split(" ")[0]} ${countOf(count, noun)}`;
    return state === "running" ? runningVerb(done) : done;
  });
  const shown = phrases.slice(0, SUMMARY_KINDS);
  const more = phrases.length - shown.length;
  return [...shown, ...(more > 0 ? [`+${more} more`] : [])].join(", ");
}

export function codeModeSubcallSummary(
  subcalls: TranscriptCodeModeSubcalls | null | undefined,
  state: "running" | "done"
): string | undefined {
  if (subcalls == null) return undefined;
  const total = subcalls.completed + subcalls.active + subcalls.failed;
  if (total === 0) return undefined;
  if (state === "running" && subcalls.active > 0) {
    const settled = subcalls.completed + subcalls.failed;
    return subcalls.failed > 0
      ? `${settled} / ${total} model calls (${subcalls.failed} failed)`
      : `${settled} / ${total} model calls`;
  }
  if (subcalls.completed === 0 && subcalls.failed > 0) {
    return `${countOf(subcalls.failed, "model call")} failed`;
  }
  const done = countOf(subcalls.completed + subcalls.failed, "model call");
  return subcalls.failed > 0 ? `${done} (${subcalls.failed} failed)` : done;
}

export function codeModeTraceFromData(data: unknown): CodeModeTrace | undefined {
  return decodeCodeModeTrace(data) ?? undefined;
}

export function nextCodeModeTrace(
  current: CodeModeTrace | undefined,
  data: unknown
): CodeModeTrace | undefined {
  const reported = codeModeTraceFromData(data);
  if (!reported) return current;
  if (current === undefined || traceHasWork(reported)) return reported;
  return (current.detached?.attempt ?? 1) === (reported.detached?.attempt ?? 1)
    ? {
        ...reported,
        phases: current.phases,
        tools: current.tools,
        agents: current.agents,
        deliverables: current.deliverables,
        subcalls: current.subcalls,
        replReset: current.replReset
      }
    : reported;
}

export function withKeptCallFacts(
  current: CodeModeTrace | undefined,
  next: CodeModeTrace
): CodeModeTrace {
  const held = new Map(
    (current?.tools ?? [])
      .filter((t) => t.changeEvidence !== null)
      .map((t) => [t.toolCallId, t.changeEvidence] as const)
  );
  if (held.size === 0) return next;
  return {
    ...next,
    tools: next.tools.map((tool) => {
      const kept = held.get(tool.toolCallId);
      return tool.changeEvidence === null && kept !== undefined
        ? { ...tool, changeEvidence: kept }
        : tool;
    })
  };
}

export const attemptRun = (
  attempt: ScriptAgentAttempt
): Extract<ScriptAgentAttempt["run"], { readonly kind: "run" }> | undefined =>
  attempt.run.kind === AGENT_RUN.run ? attempt.run : undefined;
