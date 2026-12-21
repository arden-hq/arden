import {
  GMAIL_SEND,
  MAX_TOOL_DISPLAY_TITLE_LENGTH,
  RUN_STATUS,
  TOOL_DATA,
  TOOL_DISPLAY_TITLE_ARGUMENT,
  chatDecoders,
  type CapabilityCandidate,
  type CapabilityProposal,
  type ChangeEvidence,
  type HistoryMessage,
  type HistoryToolCall,
  type RuntimeRunStatus,
  type TranscriptApprovalEdit,
  type TranscriptAutomationCreated,
  type TranscriptCardPayment,
  type TranscriptChatSent,
  type TranscriptChildAgentRef,
  type TranscriptCodeModeDeliverable,
  type TranscriptCodeModeSubcalls,
  type TranscriptCodeModeTrace,
  type TranscriptCodeModeTraceAgent,
  type TranscriptCodeModeTraceTool,
  type TranscriptDestinationRef,
  type TranscriptMailDraftSaved,
  type TranscriptMailSendProof,
  type TranscriptNavigationRequest,
  type TranscriptSourceRef,
  type TranscriptToolApprovalFact
} from "@arden-hq/protocol/chat"
import { resolveSettingsTab, resolveSettingsTarget } from "@arden-hq/protocol/common"
import { isComputerStep, type ComputerStep } from "@arden-hq/protocol/computer"
import {
  TOOL_DISPLAY_CARD,
  TOOL_DISPLAY_RESULT,
  TOOL_DISPLAY_ROW,
  toolDisplayFact,
  type ToolDisplayCard,
  type ToolDisplayMail,
  type ToolDisplayResult,
  type ToolDisplayRow,
  type ToolDisplayTrail
} from "@arden-hq/protocol/tools"
import { parseCallArgs } from "@arden-hq/protocol/views"
import {
  AGENT_RUN,
  parseWorkflowStatus,
  type ScriptAgentAttempt
} from "@arden-hq/protocol/workflows"
import { isRecord } from "@arden-hq/std/json"
import type { ROLE } from "@arden-hq/std/message-vocabulary"
import { toolDisplayTitle } from "@arden-hq/std/text"
import { publicWebUrl } from "@arden-hq/std/url"
import { SERVER_TOOL_DISPLAY } from "../persistence/tools/approval-actions.js"

const SOURCE_REFS_MAX = 50
const LOOPBACK_HTTP = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i
const TRACE_STATUSES: ReadonlySet<unknown> = new Set(["running", "completed", "failed"])
const TRACE_TOOL_STATUSES: ReadonlySet<unknown> = new Set([
  "running",
  "waiting",
  "completed",
  "failed"
])
const AGENT_MODES: ReadonlySet<unknown> = new Set(["research", "code", "work", "unrecorded"])
const RUN_STATUSES: ReadonlySet<unknown> = new Set(Object.values(RUN_STATUS))

const textOpt = (v: unknown) => (typeof v === "string" && v.length > 0 ? v : undefined)
const str = (v: unknown): string | null => (typeof v === "string" ? v : null)
const trimStr = (v: unknown): string => (typeof v === "string" ? v.trim() : "")
const recOpt = (v: unknown): Readonly<Record<string, unknown>> | undefined =>
  isRecord(v) ? v : undefined
const intGe1 = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1
const tryDecode = <T>(raw: unknown, parse: (v: unknown) => T): T | null => {
  if (raw === undefined) return null
  try {
    return parse(raw)
  } catch {
    return null
  }
}

export interface ServerToolFacts {
  readonly mail?: ToolDisplayMail | undefined
  readonly card?: ToolDisplayCard | undefined
  readonly result?: ToolDisplayResult | undefined
  readonly row?: ToolDisplayRow | undefined
  readonly trail?: ToolDisplayTrail | undefined
}

export function serverToolFacts(name: string): ServerToolFacts {
  const d = SERVER_TOOL_DISPLAY[name]
  if (d === undefined) return {}
  return {
    mail: toolDisplayFact(d, "mail"),
    card: toolDisplayFact(d, "card"),
    result: toolDisplayFact(d, "result"),
    row: toolDisplayFact(d, "row"),
    trail: toolDisplayFact(d, "trail")
  }
}

const mayCloseJson = (text: string): boolean => {
  const t = text.trimEnd()
  return t.endsWith("}") || t.endsWith("]")
}

export interface ProjectedToolCallArguments {
  readonly args: string
  readonly displayTitle: string | null
}

export function projectToolCallArguments(
  rawArgs: string | undefined,
  rawTitle?: unknown
): ProjectedToolCallArguments {
  const args = rawArgs ?? ""
  const fallback = toolDisplayTitle(rawTitle, MAX_TOOL_DISPLAY_TITLE_LENGTH) ?? null
  const record = mayCloseJson(args) ? parseCallArgs(args) : null
  if (!record || !Object.hasOwn(record, TOOL_DISPLAY_TITLE_ARGUMENT))
    return { args, displayTitle: fallback }
  const displayTitle =
    toolDisplayTitle(record[TOOL_DISPLAY_TITLE_ARGUMENT], MAX_TOOL_DISPLAY_TITLE_LENGTH) ?? fallback
  return {
    args: JSON.stringify(
      Object.fromEntries(Object.entries(record).filter(([k]) => k !== TOOL_DISPLAY_TITLE_ARGUMENT))
    ),
    displayTitle
  }
}

export function formatCallTarget(name: string, argsJson: string, displayName?: string): string {
  const label = displayName || name
  const args = mayCloseJson(argsJson)
    ? parseCallArgs(projectToolCallArguments(argsJson).args)
    : null
  const entries = args ? Object.entries(args) : []
  return entries.length === 0
    ? label
    : `${label}(${entries.map(([k, v]) => `${k}=${JSON.stringify(v) ?? String(v)}`).join(", ")})`
}

const hasCredentials = (v: string): boolean => {
  if (!v.includes("@")) return false
  const page = publicWebUrl(v)
  return page.kind === "refused" && page.issue === "credentials"
}

function dedupeSourceRefs(
  items: ReadonlyArray<TranscriptSourceRef>
): ReadonlyArray<TranscriptSourceRef> {
  const out: Array<TranscriptSourceRef> = []
  const seen = new Set<string>()
  for (const s of items) {
    const id = `${s.provider.length}:${s.provider}${s.ref}`
    if (seen.has(id)) continue
    seen.add(id)
    out.push(s)
    if (out.length === SOURCE_REFS_MAX) break
  }
  return out
}

export function normalizeSourceRefs(raw: unknown): ReadonlyArray<TranscriptSourceRef> {
  if (!Array.isArray(raw)) return []
  const valid: Array<TranscriptSourceRef> = []
  for (const v of raw) {
    if (!isRecord(v)) continue
    const [provider, kind, ref, title] = [
      trimStr(v["provider"]),
      trimStr(v["kind"]),
      trimStr(v["ref"]),
      trimStr(v["title"])
    ]
    if (
      !provider ||
      Array.from(provider).length > 64 ||
      !kind ||
      Array.from(kind).length > 64 ||
      !ref ||
      Array.from(ref).length > 2048 ||
      !title ||
      hasCredentials(ref) ||
      (provider === "arden" && kind === "managed_output")
    )
      continue
    valid.push({
      provider,
      kind,
      ref,
      title: Array.from(hasCredentials(title) ? ref : title)
        .slice(0, 256)
        .join("")
    })
  }
  return dedupeSourceRefs(valid)
}

export function mergeSourceRefs(
  first: ReadonlyArray<TranscriptSourceRef>,
  second: ReadonlyArray<TranscriptSourceRef>
): ReadonlyArray<TranscriptSourceRef> {
  if (second.length === 0) return first
  return first.length === 0 ? second : dedupeSourceRefs([...first, ...second])
}

export function semanticKindOf(
  kind: string | undefined,
  toolName: string | undefined
): "agent" | "code" | null {
  if (kind === "agent" || kind === "code") return kind
  return toolName !== undefined && serverToolFacts(toolName).row === TOOL_DISPLAY_ROW.code
    ? "code"
    : null
}

export interface DecodedResultFields {
  readonly semanticKind: "agent" | "code" | null
  readonly sourceRefs: ReadonlyArray<TranscriptSourceRef>
  readonly capabilityProposal: CapabilityProposal | null
  readonly navigationRequest: TranscriptNavigationRequest | null
  readonly chatSent: TranscriptChatSent | null
  readonly changeEvidence: ChangeEvidence | null
  readonly approval: TranscriptToolApprovalFact | null
  readonly mailSent: TranscriptMailSendProof | null
  readonly mailDraft: TranscriptMailDraftSaved | null
  readonly computerStep: ComputerStep | null
  readonly automationCreated: TranscriptAutomationCreated | null
  readonly cardPayment: TranscriptCardPayment | null
  readonly codeModeCalls: ReadonlyArray<string> | null
  readonly codeModeTrace: TranscriptCodeModeTrace | null
  readonly childAgent: TranscriptChildAgentRef | null
}

export function decodeHistoryResultFields(input: {
  readonly call: HistoryToolCall
  readonly result: Extract<HistoryMessage, { readonly role: typeof ROLE.tool }> | null
}): DecodedResultFields {
  const { call, result } = input
  const data = result?.data ?? call.data ?? { kind: TOOL_DATA.none }
  const rec = data.kind === TOOL_DATA.attached ? data.value : undefined
  const facts = serverToolFacts(call.name)
  const callSettled = call.status.kind === "settled" ? call.status : undefined
  const settled = result?.status.kind === "settled" ? result.status : callSettled
  const ok = !(settled?.is_error ?? false)
  const rawChild = tryDecode(rec?.["child_agent"], chatDecoders.childAgentMetadata)
  const childAgent = rawChild
    ? {
        sessionRef: rawChild.session_ref,
        mode: rawChild.mode,
        childRunId: rawChild.run_id,
        childSessionId: rawChild.session_id,
        status: rawChild.status
      }
    : null
  const evidence = tryDecode(rec?.["change_evidence"], chatDecoders.changeEvidence)
  const draft = ok && facts.mail !== undefined ? recOpt(rec?.["gmail_draft"]) : undefined
  const firstRef = Array.isArray(rec?.["source_refs"])
    ? recOpt(rec["source_refs"][0])?.["title"]
    : undefined
  const chatRef =
    ok && facts.result === TOOL_DISPLAY_RESULT.chatSent ? textOpt(rec?.["session_ref"]) : undefined
  const autoName =
    ok && facts.result === TOOL_DISPLAY_RESULT.automationCreated ? str(rec?.["name"]) : null
  const autoRef = autoName ? str(rec?.["automation_ref"]) : null
  const cardTitle =
    ok && facts.card === TOOL_DISPLAY_CARD.vaultCardPay ? str(rec?.["card_title"]) : null
  const [amount, shop] = [str(rec?.["amount"]), str(rec?.["shop"])]
  return {
    semanticKind: childAgent ? "agent" : semanticKindOf(call.kind, call.name),
    sourceRefs: normalizeSourceRefs(rec?.["source_refs"]),
    capabilityProposal: decodeCapabilityProposal(rec),
    navigationRequest: decodeNavigationRequest(rec),
    chatSent: chatRef ? { sessionRef: chatRef, name: trimStr(firstRef) || chatRef } : null,
    changeEvidence: evidence?.tool_call_id === call.id ? evidence : null,
    approval: decodeApprovalFact(rec),
    mailSent:
      ok && facts.mail !== undefined && call.gmail_send.kind === GMAIL_SEND.confirmed
        ? { receipt: call.gmail_send.receipt, accountRef: str(rec?.["account_ref"]) }
        : null,
    mailDraft:
      draft && typeof draft["account"] === "string" && typeof draft["draft_id"] === "string"
        ? { account: draft["account"] }
        : null,
    computerStep: isComputerStep(rec?.["computer"]) ? rec["computer"] : null,
    automationCreated:
      autoRef && autoName
        ? { automationRef: autoRef, name: autoName, nextRunAt: str(rec?.["next_run_at"]) }
        : null,
    cardPayment: cardTitle && amount && shop ? { card: cardTitle, amount, shop } : null,
    codeModeCalls: Array.isArray(rec?.["calls"])
      ? rec["calls"].filter((c): c is string => typeof c === "string")
      : null,
    codeModeTrace: decodeCodeModeTrace(rec),
    childAgent
  }
}

const isApprovalEdit = (v: unknown): v is TranscriptApprovalEdit =>
  isRecord(v) &&
  typeof v["field"] === "string" &&
  typeof v["label"] === "string" &&
  typeof v["from"] === "string" &&
  typeof v["to"] === "string"

function decodeApprovalFact(
  data: Readonly<Record<string, unknown>> | undefined
): TranscriptToolApprovalFact | null {
  const approval = recOpt(data?.["approval"])
  if (!approval) return null
  const { by, decision, feedback } = approval
  if (decision !== "approved" && decision !== "rejected") return null
  if (by === "mode" || by === "helper") return { by, decision }
  if (by !== "user") return null
  return {
    by,
    decision,
    feedback: textOpt(feedback) ?? null,
    edits: Array.isArray(data?.["approval_edits"])
      ? data["approval_edits"].filter(isApprovalEdit)
      : []
  }
}

function decodeCapabilityProposal(
  data: Readonly<Record<string, unknown>> | undefined
): CapabilityProposal | null {
  if (!data || !Array.isArray(data["candidates"]) || data["candidates"].length === 0) return null
  const candidates: Array<CapabilityCandidate> = []
  for (const r of data["candidates"]) {
    if (!isRecord(r)) continue
    const [id, title] = [textOpt(r["id"]), textOpt(r["title"])]
    if (!id || !title) continue
    if (r["kind"] === "mcp_preset")
      candidates.push({
        kind: "mcp_preset",
        id,
        title,
        description: str(r["description"]) ?? "",
        setup_url: str(r["setup_url"])
      })
    else if (
      r["kind"] === "mcp_custom" &&
      typeof r["url"] === "string" &&
      (r["url"].startsWith("https://") || LOOPBACK_HTTP.test(r["url"])) &&
      (r["auth"] === "oauth" || r["auth"] === "none" || r["auth"] === "headers")
    ) {
      candidates.push({ kind: "mcp_custom", id, title, url: r["url"], auth: r["auth"] })
    }
  }
  return candidates.length === 0 ? null : { need: str(data["need"]) ?? "", candidates }
}

function decodeNavigationRequest(
  data: Readonly<Record<string, unknown>> | undefined
): TranscriptNavigationRequest | null {
  const nav = recOpt(data?.["navigation"])
  const label = textOpt(nav?.["label"])
  const v = recOpt(nav?.["destination"])
  if (!label || !v) return null
  let destination: TranscriptDestinationRef | undefined
  const kind = v["kind"]
  if (kind === "home") destination = { kind: "home" }
  else if (kind === "automation")
    destination = { kind: "automation", automation_ref: textOpt(v["automation_ref"]) ?? null }
  else if (kind === "memory") destination = { kind: "memory", path: textOpt(v["path"]) ?? null }
  else if (kind === "settings") {
    const target = typeof v["target"] === "string" ? resolveSettingsTarget(v["target"]) : null
    if (target !== null) {
      destination = { kind: "settings", tab: target.tab, target: target.id }
    } else {
      destination = {
        kind: "settings",
        tab: typeof v["tab"] === "string" ? resolveSettingsTab(v["tab"]) : null
      }
    }
  } else if (kind === "task" || kind === "work") {
    const id = textOpt(v["item_id"])
    if (id) destination = { kind: "task", item_id: id }
    else if (kind === "work") destination = { kind: "home" }
  } else if (kind === "session") {
    const ref = textOpt(v["session_ref"])
    if (ref)
      destination = { kind: "session", session_ref: ref, turn_id: textOpt(v["turn_id"]) ?? null }
  }
  return destination ? { destination, label } : null
}

function decodeTraceTool(v: unknown): ReadonlyArray<TranscriptCodeModeTraceTool> {
  if (!isRecord(v)) return []
  const { status, tool_call_id: toolCallId, name } = v
  if (
    typeof toolCallId !== "string" ||
    typeof name !== "string" ||
    !TRACE_TOOL_STATUSES.has(status)
  )
    return []
  const ev = tryDecode(v["change_evidence"], chatDecoders.changeEvidence)
  return [
    {
      toolCallId,
      name,
      status: status as "running" | "waiting" | "completed" | "failed",
      changesState: v["changes_state"] === true,
      args: recOpt(v["args"]) ?? {},
      preview: str(v["preview"]),
      changeEvidence: ev?.tool_call_id === toolCallId ? ev : null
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
  const [sessionRef, runId, parentId, st] = [
    ev["child"]["sessionRef"],
    ev["child"]["runId"],
    ev["parentToolCallId"],
    ev["status"]
  ]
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
      mode: v["mode"] as "research" | "code" | "work" | "unrecorded",
      status: v["status"] as "running" | "completed" | "failed",
      attempts,
      key: str(v["key"]),
      reusedToolCallId: str(v["reused_tool_call_id"]),
      sessionRef: child?.session_ref ?? null,
      runId: childRun?.run_id ?? null,
      executionStatus: childRun?.status ?? null
    }
  ]
}

function decodeCodeModeTrace(
  data: Readonly<Record<string, unknown>> | undefined
): TranscriptCodeModeTrace | null {
  if (!data || (data["kind"] !== "code_mode" && data["kind"] !== "dynamic_workflow")) return null
  const detachedRaw = data["kind"] === "dynamic_workflow" ? data : data["detached"]
  let detached: TranscriptCodeModeTrace["detached"] = null
  if (detachedRaw !== undefined) {
    if (!isRecord(detachedRaw)) return null
    const [workflowRef, status] = [
      textOpt(detachedRaw["workflow_ref"]),
      parseWorkflowStatus(detachedRaw["status"])
    ]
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
  const replReset = str(data["repl_reset"])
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
