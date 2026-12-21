import {
  RUN_STATUS,
  chatDecoders,
  type RuntimeRunStatus,
  type TranscriptCodeModeDeliverable,
  type TranscriptCodeModeSubcalls,
  type TranscriptCodeModeTrace,
  type TranscriptCodeModeTraceAgent,
  type TranscriptCodeModeTraceTool
} from "@arden-hq/protocol/chat";
import { callKindWords, runningVerb, toolMeta } from "@/domain/activity/callWords";
import { namedTool } from "@arden-hq/protocol/views";
import {
  AGENT_RUN,
  parseWorkflowStatus,
  type ScriptAgent,
  type ScriptAgentAttempt
} from "@arden-hq/protocol/workflows";
import { countOf } from "@arden-hq/std/count";
import { isRecord } from "@arden-hq/std/json";

export type CodeModeTraceAgent = TranscriptCodeModeTraceAgent;
export type CodeModeTrace = TranscriptCodeModeTrace;
export const CODE_MODE_TRACE_AGENT_STATUS = {
  running: "running",
  completed: "completed",
  failed: "failed"
} as const;
type CodeModeTraceAgentStatus =
  (typeof CODE_MODE_TRACE_AGENT_STATUS)[keyof typeof CODE_MODE_TRACE_AGENT_STATUS];
export const SCRIPT_DATA_KIND = { script: "code_mode", workflow: "dynamic_workflow" } as const;
type ScriptDataKind = (typeof SCRIPT_DATA_KIND)[keyof typeof SCRIPT_DATA_KIND];

const SUMMARY_KINDS = 2;
const TRACE_STATUSES: ReadonlySet<unknown> = new Set<CodeModeTraceAgentStatus>(
  Object.values(CODE_MODE_TRACE_AGENT_STATUS)
);
const TRACE_TOOL_STATUSES: ReadonlySet<unknown> = new Set([
  "running",
  "waiting",
  "completed",
  "failed"
]);
const RUN_STATUSES: ReadonlySet<unknown> = new Set(Object.values(RUN_STATUS));
const AGENT_MODES: ReadonlySet<unknown> = new Set<NonNullable<ScriptAgent["mode"]>>([
  "research",
  "code",
  "work",
  "unrecorded"
]);
const isScriptDataKind = (v: unknown): v is ScriptDataKind =>
  v === SCRIPT_DATA_KIND.script || v === SCRIPT_DATA_KIND.workflow;
const intGe1 = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1;

export function codeModeCallsFromToolResultData(data: unknown): ReadonlyArray<string> | undefined {
  return isRecord(data) && Array.isArray(data["calls"])
    ? data["calls"].filter((call): call is string => typeof call === "string")
    : undefined;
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
    return `${subcalls.completed} / ${total} model calls`;
  }
  const done = countOf(subcalls.completed, "model call");
  return subcalls.failed > 0 ? `${done} (${subcalls.failed} failed)` : done;
}

function traceDeliverable(value: unknown): TranscriptCodeModeDeliverable[] {
  if (!isRecord(value)) return [];
  const { ref, title, preview, bytes, lines } = value;
  if (
    typeof ref !== "string" ||
    typeof title !== "string" ||
    typeof preview !== "string" ||
    typeof bytes !== "number" ||
    typeof lines !== "number"
  )
    return [];
  return [{ ref, title, preview, bytes, lines }];
}

function traceSubcalls(value: unknown): TranscriptCodeModeSubcalls | undefined {
  if (!isRecord(value)) return undefined;
  const { active, completed, failed } = value;
  if (typeof active !== "number" || typeof completed !== "number" || typeof failed !== "number")
    return undefined;
  return { active, completed, failed };
}

export function codeModeTraceFromData(data: unknown): CodeModeTrace | undefined {
  if (!isRecord(data) || !isScriptDataKind(data["kind"])) return undefined;
  const detachedData = data["kind"] === SCRIPT_DATA_KIND.workflow ? data : data["detached"];
  const detached = detachedData === undefined ? null : detachedScript(detachedData);
  if (detachedData !== undefined && detached === null) return undefined;
  const deliverables = Array.isArray(data["deliverables"])
    ? data["deliverables"].flatMap(traceDeliverable)
    : [];
  const subcalls = traceSubcalls(data["subcalls"]) ?? null;
  const replReset = typeof data["repl_reset"] === "string" ? data["repl_reset"] : null;
  return {
    phases: Array.isArray(data["phases"])
      ? data["phases"].filter((v): v is string => typeof v === "string")
      : [],
    tools: Array.isArray(data["tools"]) ? data["tools"].flatMap(traceTool) : [],
    agents: Array.isArray(data["agents"]) ? data["agents"].flatMap(traceAgent) : [],
    detached,
    deliverables,
    subcalls,
    replReset
  };
}

function traceHasWork(trace: CodeModeTrace): boolean {
  const subcalls = trace.subcalls;
  const subcallCount =
    subcalls === null ? 0 : subcalls.active + subcalls.completed + subcalls.failed;
  return (
    trace.phases.length +
      trace.tools.length +
      trace.agents.length +
      trace.deliverables.length +
      subcallCount >
    0
  );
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

function detachedScript(value: unknown): CodeModeTrace["detached"] {
  if (!isRecord(value)) return null;
  const { workflow_ref: workflowRef, version, attempt } = value;
  const status = parseWorkflowStatus(value["status"]);
  return typeof workflowRef === "string" &&
    workflowRef &&
    intGe1(version) &&
    intGe1(attempt) &&
    status !== undefined
    ? { workflowRef, version, attempt, status }
    : null;
}

function decodeChildAttempt(event: unknown): ScriptAgentAttempt[] {
  if (!isRecord(event) || !isRecord(event.child)) return [];
  const { sessionRef, runId } = event.child;
  const { parentToolCallId, status } = event;
  if (
    typeof sessionRef !== "string" ||
    typeof runId !== "string" ||
    typeof parentToolCallId !== "string" ||
    typeof status !== "string"
  )
    return [];
  return [
    {
      session_ref: sessionRef,
      tool_call_id: parentToolCallId,
      run: RUN_STATUSES.has(status)
        ? { kind: AGENT_RUN.run, run_id: runId, status: status as RuntimeRunStatus }
        : { kind: AGENT_RUN.none }
    }
  ];
}

function traceAgent(value: unknown): CodeModeTraceAgent[] {
  if (!isRecord(value)) return [];
  const { index, label, phase, mode, status } = value;
  if (
    typeof index !== "number" ||
    typeof label !== "string" ||
    typeof phase !== "string" ||
    !AGENT_MODES.has(mode) ||
    !TRACE_STATUSES.has(status)
  )
    return [];
  const attempts = Array.isArray(value.child_attempts)
    ? value.child_attempts.flatMap(decodeChildAttempt)
    : [];
  const child = attempts.at(-1);
  const run = child ? attemptRun(child) : undefined;
  return [
    {
      index,
      label,
      mode: mode as NonNullable<ScriptAgent["mode"]>,
      status: status as "running" | "completed" | "failed",
      attempts,
      key: typeof value.key === "string" ? value.key : null,
      reusedToolCallId:
        typeof value.reused_tool_call_id === "string" ? value.reused_tool_call_id : null,
      sessionRef: child?.session_ref ?? null,
      runId: run?.run_id ?? null,
      executionStatus: run?.status ?? null
    }
  ];
}

function traceTool(value: unknown): TranscriptCodeModeTraceTool[] {
  if (!isRecord(value)) return [];
  const { status, tool_call_id: toolCallId, name } = value;
  if (
    typeof toolCallId !== "string" ||
    typeof name !== "string" ||
    !TRACE_TOOL_STATUSES.has(status)
  )
    return [];
  let changeEvidence = null;
  if (value["change_evidence"] !== undefined) {
    try {
      const parsed = chatDecoders.changeEvidence(value["change_evidence"]);
      if (parsed.tool_call_id === toolCallId) changeEvidence = parsed;
    } catch {}
  }
  return [
    {
      toolCallId,
      name,
      status: status as "running" | "waiting" | "completed" | "failed",
      changesState: value["changes_state"] === true,
      args: isRecord(value["args"]) ? value["args"] : {},
      preview: typeof value["preview"] === "string" ? value["preview"] : null,
      changeEvidence
    }
  ];
}
