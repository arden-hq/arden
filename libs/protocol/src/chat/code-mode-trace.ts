import { isRecord } from "@arden-hq/std/json"

import { decoderFor, strict } from "../common/boundary.js"
import { AGENT_RUN, type ScriptAgent, type ScriptAgentAttempt } from "../workflows/schema.js"
import { parseWorkflowStatus } from "../workflows/status.js"
import { ChangeEvidenceSchema } from "./change-evidence.js"
import { RUN_STATUS, type RuntimeRunStatus } from "./runtime.js"
import type {
  TranscriptCodeModeDeliverable,
  TranscriptCodeModeSubcalls,
  TranscriptCodeModeTrace,
  TranscriptCodeModeTraceAgent,
  TranscriptCodeModeTraceTool
} from "./transcript-row.js"

export const CODE_MODE_TRACE_AGENT_STATUS = {
  running: "running",
  completed: "completed",
  failed: "failed"
} as const

type CodeModeTraceAgentStatus =
  (typeof CODE_MODE_TRACE_AGENT_STATUS)[keyof typeof CODE_MODE_TRACE_AGENT_STATUS]

export const SCRIPT_DATA_KIND = {
  script: "code_mode",
  workflow: "dynamic_workflow"
} as const

type ScriptDataKind = (typeof SCRIPT_DATA_KIND)[keyof typeof SCRIPT_DATA_KIND]

const decodeChangeEvidence = decoderFor(ChangeEvidenceSchema, "Invalid change evidence", strict)
const TRACE_STATUSES: ReadonlySet<unknown> = new Set<CodeModeTraceAgentStatus>(
  Object.values(CODE_MODE_TRACE_AGENT_STATUS)
)
const TRACE_TOOL_STATUSES: ReadonlySet<unknown> = new Set([
  "running",
  "waiting",
  "completed",
  "failed"
])
const RUN_STATUSES: ReadonlySet<unknown> = new Set(Object.values(RUN_STATUS))
const AGENT_MODES: ReadonlySet<unknown> = new Set<NonNullable<ScriptAgent["mode"]>>([
  "research",
  "code",
  "work",
  "unrecorded"
])

const isScriptDataKind = (v: unknown): v is ScriptDataKind =>
  v === SCRIPT_DATA_KIND.script || v === SCRIPT_DATA_KIND.workflow
const intGe1 = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1
const textOpt = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined

function decodeTraceTool(v: unknown): ReadonlyArray<TranscriptCodeModeTraceTool> {
  if (!isRecord(v)) return []
  const { status, tool_call_id: toolCallId, name } = v
  if (
    typeof toolCallId !== "string" ||
    typeof name !== "string" ||
    !TRACE_TOOL_STATUSES.has(status)
  )
    return []
  let changeEvidence = null
  if (v["change_evidence"] !== undefined) {
    try {
      const parsed = decodeChangeEvidence(v["change_evidence"])
      if (parsed.tool_call_id === toolCallId) changeEvidence = parsed
    } catch {}
  }
  return [
    {
      toolCallId,
      name,
      status: status as "running" | "waiting" | "completed" | "failed",
      changesState: v["changes_state"] === true,
      args: isRecord(v["args"]) ? v["args"] : {},
      preview: typeof v["preview"] === "string" ? v["preview"] : null,
      changeEvidence
    }
  ]
}

function decodeTraceDeliverable(v: unknown): ReadonlyArray<TranscriptCodeModeDeliverable> {
  if (!isRecord(v)) return []
  const { ref, title, preview, bytes, lines } = v
  if (
    typeof ref !== "string" ||
    typeof title !== "string" ||
    typeof preview !== "string" ||
    typeof bytes !== "number" ||
    typeof lines !== "number"
  )
    return []
  return [{ ref, title, preview, bytes, lines }]
}

function decodeTraceSubcalls(v: unknown): TranscriptCodeModeSubcalls | undefined {
  if (!isRecord(v)) return undefined
  const { active, completed, failed } = v
  if (typeof active !== "number" || typeof completed !== "number" || typeof failed !== "number")
    return undefined
  return { active, completed, failed }
}

function decodeAttempt(ev: unknown): ReadonlyArray<ScriptAgentAttempt> {
  if (!isRecord(ev) || !isRecord(ev["child"])) return []
  const sessionRef = ev["child"]["sessionRef"]
  const runId = ev["child"]["runId"]
  const parentId = ev["parentToolCallId"]
  const st = ev["status"]
  if (
    typeof sessionRef !== "string" ||
    typeof runId !== "string" ||
    typeof parentId !== "string" ||
    typeof st !== "string"
  )
    return []
  return [
    {
      session_ref: sessionRef,
      tool_call_id: parentId,
      run: RUN_STATUSES.has(st)
        ? { kind: AGENT_RUN.run, run_id: runId, status: st as RuntimeRunStatus }
        : { kind: AGENT_RUN.none }
    }
  ]
}

function decodeTraceAgent(v: unknown): ReadonlyArray<TranscriptCodeModeTraceAgent> {
  if (
    !isRecord(v) ||
    typeof v["index"] !== "number" ||
    typeof v["label"] !== "string" ||
    typeof v["phase"] !== "string" ||
    !AGENT_MODES.has(v["mode"]) ||
    !TRACE_STATUSES.has(v["status"])
  )
    return []
  const attempts = Array.isArray(v["child_attempts"])
    ? v["child_attempts"].flatMap(decodeAttempt)
    : []
  const child = attempts.at(-1)
  const childRun = child?.run.kind === AGENT_RUN.run ? child.run : undefined
  return [
    {
      index: v["index"],
      label: v["label"],
      mode: v["mode"] as NonNullable<ScriptAgent["mode"]>,
      status: v["status"] as "running" | "completed" | "failed",
      attempts,
      key: typeof v["key"] === "string" ? v["key"] : null,
      reusedToolCallId:
        typeof v["reused_tool_call_id"] === "string" ? v["reused_tool_call_id"] : null,
      sessionRef: child?.session_ref ?? null,
      runId: childRun?.run_id ?? null,
      executionStatus: childRun?.status ?? null
    }
  ]
}

export function codeModeCallsFromData(data: unknown): ReadonlyArray<string> | undefined {
  return isRecord(data) && Array.isArray(data["calls"])
    ? data["calls"].filter((call): call is string => typeof call === "string")
    : undefined
}

export function decodeCodeModeTrace(data: unknown): TranscriptCodeModeTrace | null {
  if (!isRecord(data) || !isScriptDataKind(data["kind"])) return null
  const detachedRaw = data["kind"] === SCRIPT_DATA_KIND.workflow ? data : data["detached"]
  let detached: TranscriptCodeModeTrace["detached"] = null
  if (detachedRaw !== undefined) {
    if (!isRecord(detachedRaw)) return null
    const workflowRef = textOpt(detachedRaw["workflow_ref"])
    const status = parseWorkflowStatus(detachedRaw["status"])
    if (
      !workflowRef ||
      !intGe1(detachedRaw["version"]) ||
      !intGe1(detachedRaw["attempt"]) ||
      status === undefined
    )
      return null
    detached = {
      workflowRef,
      version: detachedRaw["version"],
      attempt: detachedRaw["attempt"],
      status
    }
  }
  const deliverables = Array.isArray(data["deliverables"])
    ? data["deliverables"].flatMap(decodeTraceDeliverable)
    : []
  const subcalls = decodeTraceSubcalls(data["subcalls"]) ?? null
  const replReset = typeof data["repl_reset"] === "string" ? data["repl_reset"] : null
  return {
    phases: Array.isArray(data["phases"])
      ? data["phases"].filter((i): i is string => typeof i === "string")
      : [],
    tools: Array.isArray(data["tools"]) ? data["tools"].flatMap(decodeTraceTool) : [],
    agents: Array.isArray(data["agents"]) ? data["agents"].flatMap(decodeTraceAgent) : [],
    detached,
    deliverables,
    subcalls,
    replReset
  }
}

export function traceHasWork(trace: TranscriptCodeModeTrace): boolean {
  const subcalls = trace.subcalls
  const subcallCount =
    subcalls === null ? 0 : subcalls.active + subcalls.completed + subcalls.failed
  return (
    trace.phases.length +
      trace.tools.length +
      trace.agents.length +
      trace.deliverables.length +
      subcallCount >
    0
  )
}
