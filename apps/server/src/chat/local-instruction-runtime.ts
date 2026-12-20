import {
  CANONICAL_HISTORY_RESULT,
  type CanonicalHistoryStep,
  type CanonicalHistoryStepResult,
  type ChatMessage,
  type JsonObject,
  type ToolCallRequest,
  type ToolResult
} from "@arden-hq/loop"
import { TOOL_ACTION } from "@arden-hq/protocol/tools"
import { INTERACTION_KIND, INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary"
import { isWithin } from "@arden-hq/std/paths"
import { cutText } from "@arden-hq/std/text"
import { utcStamp } from "@arden-hq/std/time"
import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { Option, Schema } from "effect"
import {
  localInstructionManifest,
  renderLocalInstructions,
  type LocalInstructionManifestEntry
} from "../context/local-instructions.js"
import { localTargetOf, type LocalTargetKind } from "../execution/local-target.js"
import { ownerText } from "../persistence/transcript/owner-words.js"
import { currentIso } from "../runtime/clock.js"
import type { LocalInstructionLoader, OrphanToolOutput } from "./loop-runner-options.js"
import type { ChatRunnerInput, ChatRunnerToolRequest } from "./runner-contract.js"

export const DEVELOPER_CONTEXT_SOURCE = {
  globalInstructions: "global_instructions",
  localInstructions: "local_instructions",
  localTime: "local_time",
  stepLimit: "step_limit",
  tokenBudget: "token_budget"
} as const
type DeveloperContextSource =
  (typeof DEVELOPER_CONTEXT_SOURCE)[keyof typeof DEVELOPER_CONTEXT_SOURCE]

const DEVELOPER_CONTEXT_LABEL: Readonly<Record<DeveloperContextSource, string>> = {
  global_instructions: "global instructions",
  local_instructions: "local instructions",
  local_time: "local time",
  step_limit: "step limit",
  token_budget: "token budget"
}

const developerContextHeader = (source: DeveloperContextSource): string =>
  `Current Arden ${DEVELOPER_CONTEXT_LABEL[source]}; this replaces earlier Arden ${DEVELOPER_CONTEXT_LABEL[source]} updates.`

export const developerContextBody = (
  messages: ReadonlyArray<ChatMessage>,
  source: DeveloperContextSource
): string | undefined => {
  const previous = messages.reduce<ChatMessage | undefined>(
    (last, message) =>
      message.role === ROLE.developer && message.arden_context_source === source ? message : last,
    undefined
  )
  if (typeof previous?.content !== "string") return undefined
  const prefix = `${developerContextHeader(source)}\n\n`
  if (!previous.content.startsWith(prefix)) return undefined
  const body = previous.content.slice(prefix.length)
  return body === "(none)" ? "" : body
}

export const developerContextUpdate = ({
  messages,
  input,
  source,
  content,
  metadata = {}
}: {
  readonly messages: ReadonlyArray<ChatMessage>
  readonly input: Pick<ChatRunnerInput, "runId" | "turnId">
  readonly source: DeveloperContextSource
  readonly content: string
  readonly metadata?: JsonObject
}): CanonicalHistoryStepResult => {
  const previous = messages.reduce<ChatMessage | undefined>(
    (last, message) =>
      message.role === ROLE.developer && message.arden_context_source === source ? message : last,
    undefined
  )
  if (previous === undefined && content.trim().length === 0) {
    return { kind: CANONICAL_HISTORY_RESULT.unchanged }
  }
  const rendered = [
    developerContextHeader(source),
    content.trim().length === 0 ? "(none)" : content
  ].join("\n\n")
  if (
    previous?.content === rendered &&
    Object.entries(metadata).every(([key, value]) => isDeepStrictEqual(previous[key], value))
  ) {
    return { kind: CANONICAL_HISTORY_RESULT.unchanged }
  }
  return developerContextAppend({ input, source, content: rendered, metadata })
}

const developerContextAppend = ({
  input,
  source,
  content,
  metadata
}: {
  readonly input: Pick<ChatRunnerInput, "runId" | "turnId">
  readonly source: DeveloperContextSource
  readonly content: string
  readonly metadata: JsonObject
}): CanonicalHistoryStepResult => ({
  kind: CANONICAL_HISTORY_RESULT.append,
  messages: [
    {
      role: ROLE.developer,
      message_id: `${input.runId}:context:${source}:${randomUUID()}`,
      created_at: currentIso(),
      turn_id: input.turnId,
      ...metadata,
      arden_context_source: source,
      content
    }
  ]
})

export interface ToolHistoryRepair {
  readonly messages: ReadonlyArray<ChatMessage>
  readonly orphans: ReadonlyArray<OrphanToolOutput>
}

export const repairOrphanToolOutputs = (
  messages: ReadonlyArray<ChatMessage>
): ToolHistoryRepair => {
  const open = new Set<string>()
  const orphans: Array<OrphanToolOutput> = []
  const repaired = messages.map((message): ChatMessage => {
    if (message.role === ROLE.assistant) {
      for (const call of message.tool_calls ?? []) open.add(call.id)
      return message
    }
    if (message.role !== ROLE.tool) return message
    if (message.async_tool_launch !== undefined && open.has(message.tool_call_id)) return message
    if (open.delete(message.tool_call_id)) return message
    orphans.push({ callId: message.tool_call_id, messageId: message.message_id })
    return {
      role: ROLE.interaction,
      from: { source: INTERACTION_SOURCE.harness, id: "earlier_tool_result" },
      kind: INTERACTION_KIND.event,
      ...(message.message_id === undefined ? {} : { message_id: message.message_id }),
      content: [
        {
          type: "context",
          content_type: "earlier_tool_result",
          metadata: {
            call_id: message.tool_call_id,
            note: "The call that produced this result was summarized out of this conversation."
          },
          content: message.content
        }
      ]
    }
  })
  return { messages: orphans.length === 0 ? messages : repaired, orphans }
}

const MAX_ACTIVE_DIRECTORIES = 8
const MAX_RECORDED_SOURCES = 24 * (MAX_ACTIVE_DIRECTORIES + 1)

const evidenceSchema = Schema.Struct({
  sources: Schema.Array(
    Schema.Struct({
      root: Schema.String,
      path: Schema.String,
      scope: Schema.String,
      status: Schema.Literals(["loaded", "empty", "unreadable", "truncated"]),
      digest: Schema.NullOr(Schema.String)
    })
  ).check(Schema.isMaxLength(MAX_RECORDED_SOURCES)),
  directories: Schema.Array(Schema.String).check(Schema.isMaxLength(MAX_ACTIVE_DIRECTORIES))
})

const decodeEvidence = Schema.decodeUnknownOption(evidenceSchema)

const LOCAL_INSTRUCTIONS_DELTA_HEADER =
  "More Arden local instructions; these add to the earlier ones, and a file listed here replaces its earlier copy."

interface PresentedLocalInstructions {
  readonly sources: ReadonlyMap<string, LocalInstructionManifestEntry>
  readonly complete: boolean
  readonly windowStart: number
  readonly directories: ReadonlyArray<string> | undefined
}

const presentedLocalInstructions = (
  messages: ReadonlyArray<ChatMessage>
): PresentedLocalInstructions => {
  const sources = new Map<string, LocalInstructionManifestEntry>()
  let complete = false
  let windowStart = 0
  let directories: ReadonlyArray<string> | undefined
  for (const [index, message] of messages.entries()) {
    if (message.role === ROLE.handoff) {
      sources.clear()
      complete = false
      windowStart = index + 1
      continue
    }
    if (
      message.role !== ROLE.developer ||
      message.arden_context_source !== DEVELOPER_CONTEXT_SOURCE.localInstructions
    )
      continue
    const evidence = Option.getOrUndefined(decodeEvidence(message.arden_local_instruction_evidence))
    directories = evidence?.directories
    if (evidence === undefined) {
      sources.clear()
      complete = false
      continue
    }
    if (message.arden_context_update !== "delta") {
      sources.clear()
      complete = true
    }
    for (const source of evidence.sources) sources.set(source.path, source)
  }
  return { sources, complete, windowStart, directories }
}

export const makeLocalInstructionRuntime = ({
  load,
  onSources,
  input,
  directories = []
}: {
  readonly load: LocalInstructionLoader
  readonly onSources?: (sources: ReadonlyArray<LocalInstructionManifestEntry>) => void
  readonly input: Pick<ChatRunnerInput, "sessionId" | "runId" | "turnId" | "signal" | "messages">
  readonly directories?: ReadonlyArray<string>
}): {
  readonly canonicalStep: CanonicalHistoryStep
  readonly preflight: (
    request: ToolCallRequest,
    host: Readonly<Record<string, unknown>> | undefined
  ) => Promise<ToolResult | undefined>
  readonly preflightNested: (
    request: ChatRunnerToolRequest,
    approval: ToolCallRequest["approval"],
    messages: ReadonlyArray<ChatMessage>,
    host: Readonly<Record<string, unknown>> | undefined
  ) => Promise<ToolResult | undefined>
} => {
  const activeDirectories = new Set<string>(directories)
  let directoriesInitialized = false
  const sourceKey = (source: LocalInstructionManifestEntry): string =>
    JSON.stringify([source.root, source.path, source.scope, source.status, source.digest])
  const snapshotFor = (target?: string, targetKind?: LocalTargetKind) =>
    load({
      sessionId: input.sessionId,
      runId: input.runId,
      signal: input.signal,
      ...(target === undefined ? {} : { target }),
      ...(targetKind === undefined ? {} : { targetKind })
    })

  const activateDirectory = (directory: string): void => {
    if (activeDirectories.has(directory)) return
    const oldest = activeDirectories.values().next()
    if (activeDirectories.size >= MAX_ACTIVE_DIRECTORIES && oldest.done !== true)
      activeDirectories.delete(oldest.value)
    activeDirectories.add(directory)
  }

  const initializeDirectories = (messages: ReadonlyArray<ChatMessage> | undefined): void => {
    if (directoriesInitialized || messages === undefined) return
    directoriesInitialized = true
    const restored = presentedLocalInstructions(messages).directories
    if (restored === undefined) return
    const current = [...activeDirectories]
    activeDirectories.clear()
    restored.forEach(activateDirectory)
    for (const directory of current) {
      activeDirectories.delete(directory)
      activateDirectory(directory)
    }
  }
  initializeDirectories(input.messages)

  const restorePresented = (
    request: ToolCallRequest
  ): ReadonlyArray<LocalInstructionManifestEntry> => {
    const messages = request.messages ?? []
    const callIndex = messages.findLastIndex(
      (message) =>
        message.role === ROLE.assistant &&
        message.tool_calls?.some((call) => call.id === request.toolCallId)
    )
    const cutoff = callIndex === -1 ? messages.length : callIndex
    return [...presentedLocalInstructions(messages.slice(0, cutoff)).sources.values()]
  }

  const canonicalStep: CanonicalHistoryStep = async (context) => {
    initializeDirectories(context.messages)
    const snapshots = await Promise.all([
      snapshotFor(),
      ...[...activeDirectories].map((directory) => snapshotFor(directory))
    ])
    const seenPaths = new Set<string>()
    const deduplicated = snapshots.flatMap((snapshot) => {
      if (snapshot === undefined) return []
      const freshSources = snapshot.sources.filter((source) => {
        if (seenPaths.has(source.path)) return false
        seenPaths.add(source.path)
        return true
      })
      return freshSources.length === 0 ? [] : [{ ...snapshot, sources: freshSources }]
    })
    const sources = localInstructionManifest(deduplicated)
    onSources?.(sources)
    const presented = presentedLocalInstructions(context.messages)
    const currentPaths = new Set(sources.map((source) => source.path))
    const render = (included: ReadonlyArray<LocalInstructionManifestEntry>) => {
      const paths = new Set(included.map((source) => source.path))
      return {
        content: deduplicated
          .flatMap((snapshot) => {
            const rendered = renderLocalInstructions({
              ...snapshot,
              sources: snapshot.sources.filter((source) => paths.has(source.path))
            })
            return rendered === undefined ? [] : [rendered]
          })
          .join("\n\n"),
        evidence: {
          sources: included.map((source) => ({ ...source })),
          directories: [...activeDirectories]
        }
      }
    }
    const dropped = [...presented.sources.keys()].some((path) => !currentPaths.has(path))
    if (!presented.complete || dropped) {
      const full = render(sources)
      return developerContextUpdate({
        messages: context.messages.slice(presented.windowStart),
        input,
        source: DEVELOPER_CONTEXT_SOURCE.localInstructions,
        content: full.content,
        metadata: {
          arden_context_update: "full",
          arden_local_instruction_evidence: full.evidence
        }
      })
    }
    const added = sources.filter((source) => {
      const previous = presented.sources.get(source.path)
      return previous === undefined || sourceKey(previous) !== sourceKey(source)
    })
    if (added.length === 0) return { kind: CANONICAL_HISTORY_RESULT.unchanged }
    const delta = render(added)
    return developerContextAppend({
      input,
      source: DEVELOPER_CONTEXT_SOURCE.localInstructions,
      content: [LOCAL_INSTRUCTIONS_DELTA_HEADER, delta.content].join("\n\n"),
      metadata: {
        arden_context_update: "delta",
        arden_local_instruction_evidence: delta.evidence
      }
    })
  }

  const preflight = async (
    request: ToolCallRequest,
    host: Readonly<Record<string, unknown>> | undefined
  ): Promise<ToolResult | undefined> => {
    const localTarget = localTargetOf(host)
    if (localTarget === undefined) return undefined
    initializeDirectories(request.messages)
    const target = (request.approval?.edited?.arguments ?? request.args)[localTarget.arg]
    if (target !== undefined && typeof target !== "string") return undefined
    const snapshot = await snapshotFor(target, localTarget.kind)
    if (snapshot === undefined) return undefined
    const current = localInstructionManifest([snapshot])
    const applicable = restorePresented(request).filter(
      (source) =>
        source.root === snapshot.root &&
        isWithin(snapshot.instructionRoot, source.scope) &&
        isWithin(source.scope, snapshot.directory)
    )
    const presented = new Set(applicable.map(sourceKey))
    const unseen =
      applicable.length !== current.length ||
      current.some((source) => !presented.has(sourceKey(source)))
    if (!unseen) return undefined
    activateDirectory(snapshot.directory)
    if (host?.["action"] === TOOL_ACTION.read) return undefined
    return {
      content: `Local folder instructions for ${snapshot.directory} changed or were not yet shown. No operation ran. Review the new instructions and retry this call.`,
      preview: "Read Local folder instructions before retrying",
      is_error: true,
      retryable: true
    }
  }
  const preflightNested = async (
    request: ChatRunnerToolRequest,
    approval: ToolCallRequest["approval"],
    messages: ReadonlyArray<ChatMessage>,
    host: Readonly<Record<string, unknown>> | undefined
  ): Promise<ToolResult | undefined> =>
    preflight(
      {
        toolCallId: request.toolCallId,
        name: request.name,
        args: request.args,
        signal: input.signal,
        messages,
        ...(approval === undefined ? {} : { approval: { ...approval } })
      },
      host
    )
  return { canonicalStep, preflight, preflightNested }
}

export const OWNER_INSTRUCTIONS_SOURCE = "owner_instructions"

const MAX_OWNER_MESSAGES = 5
const MAX_OWNER_MESSAGE_CHARS = 500
const MAX_OWNER_TOTAL_CHARS = 2_000

export const ownerInstructionsDue = (messages: ReadonlyArray<ChatMessage>): boolean => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message === undefined) continue
    if (
      message.role === ROLE.developer &&
      message.arden_context_source === OWNER_INSTRUCTIONS_SOURCE
    )
      return false
    if (message.role === ROLE.handoff) return true
  }
  return false
}

const OWNER_EXCERPT_MARKER = "\n[… omitted …]\n"
const OWNER_EXCERPT_HEAD_CHARS = 140

const excerptOwnerText = (
  text: string,
  maxChars: number,
  preferHead: boolean
): { readonly text: string; readonly truncated: boolean } => {
  const chars = Array.from(text)
  if (chars.length <= maxChars) return { text, truncated: false }
  if (preferHead) {
    return { text: cutText(text, maxChars, { suffix: " [… cut]" }), truncated: true }
  }
  const markerChars = Array.from(OWNER_EXCERPT_MARKER).length
  const headChars = Math.min(OWNER_EXCERPT_HEAD_CHARS, Math.floor((maxChars - markerChars) / 3))
  const tailChars = Math.max(0, maxChars - markerChars - headChars)
  return {
    text: `${chars.slice(0, headChars).join("")}${OWNER_EXCERPT_MARKER}${chars.slice(chars.length - tailChars).join("")}`,
    truncated: true
  }
}

export const renderOwnerInstructions = (
  messages: ReadonlyArray<ChatMessage>,
  owned: ReadonlySet<string>
): string | undefined => {
  const lines = messages.flatMap((message) => {
    if (typeof message.message_id !== "string" || !owned.has(message.message_id)) return []
    const text = ownerText(message).trim()
    return text.length === 0
      ? []
      : [
          {
            at: typeof message.created_at === "string" ? message.created_at : "",
            text,
            preferHead: message.question_answer !== undefined
          }
        ]
  })
  const kept: Array<{ readonly at: string; readonly text: string }> = []
  let anyTruncated = false
  let room = MAX_OWNER_TOTAL_CHARS
  for (let index = lines.length - 1; index >= 0 && kept.length < MAX_OWNER_MESSAGES; index -= 1) {
    const line = lines[index]
    if (line === undefined) continue
    const excerpt = excerptOwnerText(line.text, MAX_OWNER_MESSAGE_CHARS, line.preferHead)
    if (excerpt.text.length > room) break
    room -= excerpt.text.length
    if (excerpt.truncated) anyTruncated = true
    kept.unshift({ at: line.at, text: excerpt.text })
  }
  if (kept.length === 0) return undefined
  const lead = anyTruncated
    ? "Excerpts of the user's latest messages (start and end kept where truncated), newest last."
    : "The user's latest messages, verbatim, newest last."
  return [
    `${lead} They decide what you do now: they outrank the handoff summary, your todo list, and any limit, gate, cap or deadline you set for yourself. A limit you set binds only where the user stated it; approval and safety rules still apply. Where your plan differs from them, change the plan. Do not mention this note.`,
    ...kept.map((line) => `- [${utcStamp(line.at)}] ${line.text}`)
  ].join("\n")
}

type TokenBudgetStage = "initial" | "low" | "critical"

const tokenBudgetStage = (remaining: number, limit: number): TokenBudgetStage => {
  if (remaining <= Math.ceil(limit * 0.05)) return "critical"
  if (remaining <= Math.ceil(limit * 0.25)) return "low"
  return "initial"
}

const formatTokens = (count: number): string =>
  Math.max(0, Math.trunc(count)).toLocaleString("en-US")

const tokenBudgetNotice = (stage: TokenBudgetStage, remaining: number, limit: number): string => {
  if (stage === "critical") {
    return `5% or less of this run's ${formatTokens(limit)}-token budget remains (about ${formatTokens(remaining)} tokens left). Save your progress now and write your final reply.`
  }
  if (stage === "low") {
    return `25% or less of this run's ${formatTokens(limit)}-token budget remains (about ${formatTokens(remaining)} tokens left). Prioritize finishing the main goal and saving progress; do not stop because of this note.`
  }
  return `This run has a ${formatTokens(limit)}-token budget (${formatTokens(remaining)} tokens remaining at start). Plan your work around it and avoid unnecessary retries.`
}

export const makeTokenBudgetStep = (
  input: Pick<ChatRunnerInput, "runId" | "turnId" | "executionBudget">,
  initial: Awaited<ReturnType<ChatRunnerInput["executionBudget"]>>
): CanonicalHistoryStep => {
  let lastKey: string | undefined
  let firstStep = true
  return async (context) => {
    const current = firstStep ? initial : await input.executionBudget()
    firstStep = false
    if (current.remainingTokens === null) {
      lastKey = undefined
      return developerContextUpdate({
        messages: context.messages,
        input,
        source: DEVELOPER_CONTEXT_SOURCE.tokenBudget,
        content: ""
      })
    }
    const limit = Math.max(
      1,
      current.tokenLimit ?? initial.tokenLimit ?? initial.remainingTokens ?? current.remainingTokens
    )
    const remaining = Math.max(0, current.remainingTokens)
    const stage = tokenBudgetStage(remaining, limit)
    const key = `${stage}:${limit}`
    const existing = developerContextBody(context.messages, DEVELOPER_CONTEXT_SOURCE.tokenBudget)
    if (key === lastKey && existing !== undefined && existing.length > 0) {
      return { kind: CANONICAL_HISTORY_RESULT.unchanged }
    }
    lastKey = key
    return developerContextUpdate({
      messages: context.messages,
      input,
      source: DEVELOPER_CONTEXT_SOURCE.tokenBudget,
      content: tokenBudgetNotice(stage, remaining, limit)
    })
  }
}

const turnBoundaryAnchor = (messages: ReadonlyArray<ChatMessage>): string => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message === undefined) continue
    if (
      message.role === ROLE.user ||
      message.role === ROLE.interaction ||
      message.role === ROLE.handoff
    ) {
      return message.message_id === undefined
        ? `${index}:${message.role}`
        : `${index}:${message.role}:${message.message_id}`
    }
  }
  return "none"
}

export const makeLocalTimeStep = (
  load: () => string,
  input: Pick<ChatRunnerInput, "runId" | "turnId">
): CanonicalHistoryStep => {
  let lastAnchor: string | undefined
  return (context) => {
    const anchor = turnBoundaryAnchor(context.messages)
    if (anchor === lastAnchor) return { kind: CANONICAL_HISTORY_RESULT.unchanged }
    lastAnchor = anchor
    return developerContextUpdate({
      messages: context.messages,
      input,
      source: DEVELOPER_CONTEXT_SOURCE.localTime,
      content: load()
    })
  }
}
