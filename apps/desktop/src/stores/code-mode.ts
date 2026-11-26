import { RUN_STATUS, type RuntimeRunStatus } from "@arden-hq/protocol/chat";
import { AGENT_RUN } from "@arden-hq/protocol/workflows";
import { countOf } from "@arden-hq/std/count";
import { callKindWords, namedTool, runningVerb, toolMeta } from "@arden-hq/protocol/views";
import {
  parseWorkflowStatus,
  type ScriptAgent,
  type ScriptAgentAttempt,
  type WorkflowStatus
} from "@arden-hq/protocol/workflows";
import { chatDecoders, type ChangeEvidence } from "@arden-hq/protocol/chat";
import { isRecord } from "@arden-hq/std/json";

export function codeModeCallsFromToolResultData(data: unknown): ReadonlyArray<string> | undefined {
  if (!isRecord(data)) return undefined;
  const calls = data["calls"];
  if (!Array.isArray(calls)) return undefined;
  const names = calls.filter((call): call is string => typeof call === "string");
  return names;
}

const STATE = { running: "running", done: "done" } as const;
type State = (typeof STATE)[keyof typeof STATE];

export function codeModeCallSummary(
  calls: ReadonlyArray<string> | undefined,
  state: State
): string | undefined {
  if (!calls || calls.length === 0) return undefined;
  const kinds = new Map<string, { verb: string; noun: string | null; count: number }>();
  for (const name of calls) {
    const kind = kindWords(name);
    const key = `${kind.verb}/${kind.noun ?? ""}`;
    const seen = kinds.get(key) ?? { ...kind, count: 0 };
    seen.count += 1;
    kinds.set(key, seen);
  }
  const phrases = [...kinds.values()].map(({ verb, noun, count }) => {
    const done =
      noun === null
        ? `${verb}${count > 1 ? ` ×${count}` : ""}`
        : `${verb.split(" ")[0]} ${countOf(count, noun)}`;
    return state === STATE.running ? runningVerb(done) : done;
  });
  const shown = phrases.slice(0, SUMMARY_KINDS);
  const more = phrases.length - shown.length;
  return [...shown, ...(more > 0 ? [`+${more} more`] : [])].join(", ");
}

const SUMMARY_KINDS = 2;

function kindWords(name: string): { verb: string; noun: string | null } {
  const tool = { name, displayName: null };
  if (toolMeta(name) === undefined) return { verb: `Used ${namedTool(tool)}`, noun: null };
  const { verb, noun } = callKindWords({ ...tool, args: null, icon: null, noun: null });
  return { verb, noun };
}

interface CodeModeTraceTool {
  toolCallId: string;
  name: string;
  status: "running" | "completed" | "failed";
  changesState: boolean;
  args: Record<string, unknown>;
  preview: string | null;
  changeEvidence: ChangeEvidence | null;
}

export interface CodeModeTraceAgent {
  key: string | null;
  sessionRef: string | null;
  runId: string | null;
  reusedToolCallId: string | null;
  attempts: ReadonlyArray<ScriptAgentAttempt>;
  executionStatus: string | null;
  index: number;
  label: string;
  mode: NonNullable<ScriptAgent["mode"]>;
  status: CodeModeTraceAgentStatus;
}

export const CODE_MODE_TRACE_AGENT_STATUS = {
  running: "running",
  completed: "completed",
  failed: "failed"
} as const;
type CodeModeTraceAgentStatus =
  (typeof CODE_MODE_TRACE_AGENT_STATUS)[keyof typeof CODE_MODE_TRACE_AGENT_STATUS];

interface DetachedScript {
  workflowRef: string;
  version: number;
  attempt: number;
  status: WorkflowStatus;
}

export interface CodeModeTrace {
  phases: string[];
  tools: CodeModeTraceTool[];
  agents: CodeModeTraceAgent[];
  detached: DetachedScript | null;
}

export const SCRIPT_DATA_KIND = { script: "code_mode", workflow: "dynamic_workflow" } as const;
type ScriptDataKind = (typeof SCRIPT_DATA_KIND)[keyof typeof SCRIPT_DATA_KIND];
const SCRIPT_DATA_KINDS: ReadonlySet<unknown> = new Set(Object.values(SCRIPT_DATA_KIND));

function isScriptDataKind(value: unknown): value is ScriptDataKind {
  return SCRIPT_DATA_KINDS.has(value);
}

export function codeModeTraceFromData(data: unknown): CodeModeTrace | undefined {
  if (!isRecord(data)) return undefined;
  const kind = data["kind"];
  if (!isScriptDataKind(kind)) return undefined;
  const detachedData = kind === SCRIPT_DATA_KIND.workflow ? data : data["detached"];
  const detached = detachedData === undefined ? null : detachedScript(detachedData);
  if (detachedData !== undefined && detached === null) return undefined;
  return {
    phases: stringArray(data["phases"]),
    tools: Array.isArray(data["tools"]) ? data["tools"].flatMap(traceTool) : [],
    agents: Array.isArray(data["agents"]) ? data["agents"].flatMap(traceAgent) : [],
    detached
  };
}

function progressedCodeModeTrace(
  current: CodeModeTrace | undefined,
  reported: CodeModeTrace
): CodeModeTrace {
  if (
    current === undefined ||
    reported.phases.length + reported.tools.length + reported.agents.length > 0
  )
    return reported;
  const sameAttempt = (current.detached?.attempt ?? 1) === (reported.detached?.attempt ?? 1);
  return sameAttempt
    ? {
        ...reported,
        phases: current.phases,
        tools: current.tools,
        agents: current.agents
      }
    : reported;
}

export function nextCodeModeTrace(
  current: CodeModeTrace | undefined,
  data: unknown
): CodeModeTrace | undefined {
  const reported = codeModeTraceFromData(data);
  return reported === undefined ? current : progressedCodeModeTrace(current, reported);
}

function detachedScript(value: unknown): DetachedScript | null {
  if (!isRecord(value)) return null;
  const { workflow_ref: workflowRef, version, attempt } = value;
  const status = parseWorkflowStatus(value["status"]);
  if (typeof workflowRef !== "string" || workflowRef.length === 0) return null;
  if (!isPositiveInt(version) || !isPositiveInt(attempt) || status === undefined) return null;
  return { workflowRef, version, attempt, status };
}

const AGENT_MODES: Record<NonNullable<ScriptAgent["mode"]>, true> = {
  research: true,
  code: true,
  work: true,
  unrecorded: true
};

function isAgentMode(value: unknown): value is NonNullable<ScriptAgent["mode"]> {
  return typeof value === "string" && Object.hasOwn(AGENT_MODES, value);
}

function traceAgent(value: unknown): CodeModeTraceAgent[] {
  if (!isRecord(value)) return [];
  const { index, label, phase, mode, status } = value;
  if (
    typeof index !== "number" ||
    typeof label !== "string" ||
    typeof phase !== "string" ||
    !isAgentMode(mode) ||
    !isRunStatus(status)
  ) {
    return [];
  }
  const attempts = Array.isArray(value.child_attempts)
    ? value.child_attempts.flatMap((event): ScriptAgentAttempt[] => {
        if (
          !isRecord(event) ||
          !isRecord(event.child) ||
          typeof event.child.sessionRef !== "string" ||
          typeof event.child.runId !== "string" ||
          typeof event.parentToolCallId !== "string" ||
          typeof event.status !== "string"
        )
          return [];
        return [
          {
            session_ref: event.child.sessionRef,
            tool_call_id: event.parentToolCallId,
            run: isRuntimeRunStatus(event.status)
              ? { kind: AGENT_RUN.run, run_id: event.child.runId, status: event.status }
              : { kind: AGENT_RUN.none }
          }
        ];
      })
    : [];
  const child = attempts.at(-1);
  return [
    {
      index,
      label,
      mode,
      status,
      attempts,
      key: typeof value.key === "string" ? value.key : null,
      reusedToolCallId:
        typeof value.reused_tool_call_id === "string" ? value.reused_tool_call_id : null,
      sessionRef: child?.session_ref ?? null,
      runId: child === undefined ? null : (attemptRun(child)?.run_id ?? null),
      executionStatus: child === undefined ? null : (attemptRun(child)?.status ?? null)
    }
  ];
}

const RUN_STATUSES: ReadonlySet<unknown> = new Set(Object.values(CODE_MODE_TRACE_AGENT_STATUS));

function isRunStatus(value: unknown): value is CodeModeTraceAgentStatus {
  return RUN_STATUSES.has(value);
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

export function withKeptCallFacts(
  current: CodeModeTrace | undefined,
  next: CodeModeTrace
): CodeModeTrace {
  const held = new Map(
    (current?.tools ?? [])
      .filter((tool) => tool.changeEvidence !== null)
      .map((tool) => [tool.toolCallId, tool.changeEvidence] as const)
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

function traceTool(value: unknown): CodeModeTraceTool[] {
  if (!isRecord(value)) return [];
  const status = value["status"];
  if (
    typeof value["tool_call_id"] !== "string" ||
    typeof value["name"] !== "string" ||
    !isRunStatus(status)
  ) {
    return [];
  }
  const toolCallId = value["tool_call_id"];
  const changeEvidence = traceChangeEvidence(value["change_evidence"], toolCallId);
  return [
    {
      toolCallId,
      name: value["name"],
      status,
      changesState: value["changes_state"] === true,
      args: isRecord(value["args"]) ? value["args"] : {},
      preview: typeof value["preview"] === "string" ? value["preview"] : null,
      changeEvidence: changeEvidence ?? null
    }
  ];
}

function traceChangeEvidence(value: unknown, toolCallId: string): ChangeEvidence | undefined {
  if (value === undefined) return undefined;
  try {
    const evidence = chatDecoders.changeEvidence(value);
    return evidence.tool_call_id === toolCallId ? evidence : undefined;
  } catch {
    return undefined;
  }
}

export function attemptRun(
  attempt: ScriptAgentAttempt
): Extract<ScriptAgentAttempt["run"], { readonly kind: "run" }> | undefined {
  return attempt.run.kind === AGENT_RUN.run ? attempt.run : undefined;
}

function isRuntimeRunStatus(value: unknown): value is RuntimeRunStatus {
  return typeof value === "string" && Object.values(RUN_STATUS).some((status) => status === value);
}
