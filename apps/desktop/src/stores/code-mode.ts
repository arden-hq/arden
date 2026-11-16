import { countOf } from "@arden-hq/std/count";
import { callKindWords, namedTool, runningVerb, toolMeta } from "@arden-hq/protocol/views";
import {
  parseWorkflowStatus,
  type ScriptAgent,
  type ScriptAgentAttempt,
  type WorkflowStatus
} from "@arden-hq/protocol/workflows";
import { chatDecoders, type ChangeEvidence } from "@arden-hq/protocol/chat";
import { normalizeSourceRefs } from "@/stores/sourceRefs";
import type { SourceRef } from "@/stores/types";
import { isRecord } from "@arden-hq/std/json";

export function codeModeCallsFromToolResultData(data: unknown): ReadonlyArray<string> | undefined {
  if (!isRecord(data)) return undefined;
  const calls = data["calls"];
  if (!Array.isArray(calls)) return undefined;
  const names = calls.filter((call): call is string => typeof call === "string");
  return names;
}

export function codeModeCallSummary(
  calls: ReadonlyArray<string> | undefined,
  state: "running" | "done"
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
    return state === "running" ? runningVerb(done) : done;
  });
  const shown = phrases.slice(0, SUMMARY_KINDS);
  const more = phrases.length - shown.length;
  return [...shown, ...(more > 0 ? [`+${more} more`] : [])].join(", ");
}

const SUMMARY_KINDS = 2;

function kindWords(name: string): { verb: string; noun: string | null } {
  const tool = { name, displayName: undefined };
  if (toolMeta(name) === undefined) return { verb: `Used ${namedTool(tool)}`, noun: null };
  const { verb, noun } = callKindWords({ ...tool, args: null });
  return { verb, noun };
}

interface CodeModeTraceTool {
  toolCallId: string;
  name: string;
  status: "running" | "completed" | "failed";
  changesState: boolean;
  args: Record<string, unknown>;
  preview: string | null;
  sourceRefs?: SourceRef[];
  changeEvidence?: ChangeEvidence;
}

export interface CodeModeTraceAgent {
  key?: string;
  sessionRef?: string;
  runId?: string;
  reusedToolCallId?: string;
  attempts?: ReadonlyArray<ScriptAgentAttempt>;
  executionStatus?: string;
  index: number;
  label: string;
  mode: NonNullable<ScriptAgent["mode"]>;
  status: "running" | "completed" | "failed";
}

interface DetachedScript {
  workflowRef: string;
  version: number;
  attempt: number;
  status: WorkflowStatus;
}

export interface CodeModeTrace {
  history?: ReadonlyArray<{ attempt: number; trace: CodeModeTrace }>;
  phases: string[];
  tools: CodeModeTraceTool[];
  agents: CodeModeTraceAgent[];
  detached: DetachedScript | undefined;
}

// oxlint-disable-next-line arden/source-contracts -- data tags that share the tools' names, not a tool check
export const SCRIPT_DATA_KIND = { script: "code_mode", workflow: "dynamic_workflow" } as const;

export function codeModeTraceFromData(data: unknown): CodeModeTrace | undefined {
  if (!isRecord(data)) return undefined;
  const kind = data["kind"];
  if (kind !== SCRIPT_DATA_KIND.script && kind !== SCRIPT_DATA_KIND.workflow) return undefined;
  const detachedData = kind === SCRIPT_DATA_KIND.workflow ? data : data["detached"];
  const detached = detachedData === undefined ? undefined : detachedScript(detachedData);
  if (detachedData !== undefined && detached === undefined) return undefined;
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

function detachedScript(value: unknown): DetachedScript | undefined {
  if (!isRecord(value)) return undefined;
  const { workflow_ref: workflowRef, version, attempt } = value;
  const status = parseWorkflowStatus(value["status"]);
  if (typeof workflowRef !== "string" || workflowRef.length === 0) return undefined;
  if (!isPositiveInt(version) || !isPositiveInt(attempt) || status === undefined) return undefined;
  return { workflowRef, version, attempt, status };
}

const AGENT_MODES: Record<NonNullable<ScriptAgent["mode"]>, true> = {
  research: true,
  code: true,
  work: true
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
            run_id: event.child.runId,
            tool_call_id: event.parentToolCallId,
            status: event.status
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
      ...(typeof value.key === "string" ? { key: value.key } : {}),
      ...(typeof value.reused_tool_call_id === "string"
        ? { reusedToolCallId: value.reused_tool_call_id }
        : {}),
      ...(child
        ? {
            sessionRef: child.session_ref,
            ...(child.run_id ? { runId: child.run_id } : {}),
            executionStatus: child.status
          }
        : {})
    }
  ];
}

function isRunStatus(value: unknown): value is "running" | "completed" | "failed" {
  return value === "running" || value === "completed" || value === "failed";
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
      .filter((tool) => tool.sourceRefs !== undefined || tool.changeEvidence !== undefined)
      .map((tool) => [tool.toolCallId, tool] as const)
  );
  if (held.size === 0) return next;
  return {
    ...next,
    tools: next.tools.map((tool) => {
      const kept = held.get(tool.toolCallId);
      if (kept === undefined) return tool;
      return {
        ...tool,
        ...(tool.sourceRefs === undefined && kept.sourceRefs !== undefined
          ? { sourceRefs: kept.sourceRefs }
          : {}),
        ...(tool.changeEvidence === undefined && kept.changeEvidence !== undefined
          ? { changeEvidence: kept.changeEvidence }
          : {})
      };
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
  const sourceRefs = normalizeSourceRefs(value["source_refs"], toolCallId);
  const changeEvidence = traceChangeEvidence(value["change_evidence"], toolCallId);
  return [
    {
      toolCallId,
      name: value["name"],
      status,
      changesState: value["changes_state"] === true,
      args: isRecord(value["args"]) ? value["args"] : {},
      preview: typeof value["preview"] === "string" ? value["preview"] : null,
      ...(sourceRefs.length === 0 ? {} : { sourceRefs }),
      ...(changeEvidence === undefined ? {} : { changeEvidence })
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
