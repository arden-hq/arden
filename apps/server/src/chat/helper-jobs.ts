import { AUTOMATION_CONTEXT_MODE, type AutomationContextMode } from "@arden-hq/protocol/automations"
import { RUN_ACTIVITY_TARGET, RUN_STATUS, splitAttachedFiles } from "@arden-hq/protocol/chat"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { INTERACTION_KIND, INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary"
import { cutText } from "@arden-hq/std/text"
import type { ToolCall } from "@arden-hq/loop"
import { Cause, Effect, Option, Schema, Scope, type Semaphore } from "effect"
import { ModelProviderService } from "../models/provider.js"
import {
  type CompletionHistoryMessage,
  STRUCTURED_COMPLETION_FAILURE,
  StructuredCompletion,
  type StructuredCompletionError
} from "../models/structured-completion.js"
import { ChatWriteStore } from "../persistence/chat/store.js"
import { ChatEventStore } from "../persistence/events/store.js"
import { RunQueries } from "../persistence/runs/queries.js"
import type { SessionNameImage } from "../persistence/sessions/model.js"
import { SessionQueries, type SessionQueryFailure } from "../persistence/sessions/queries.js"
import { SessionStore, type SessionStoreError } from "../persistence/sessions/store.js"
import {
  isPrivateTextEnvelope,
  visibleAssistantText
} from "../persistence/transcript/delivered-messages.js"
import { compactAnswerBlocks, evidenceText } from "../persistence/transcript/content.js"
import { StoredInteractionSenderSchema } from "../persistence/transcript/interaction.js"
import type { StoredMessageEnvelope } from "../persistence/transcript/model.js"
import { TranscriptQueries } from "../persistence/transcript/queries.js"
import { PROMPTS } from "../prompts/catalog.js"
import {
  advanceEventSequence,
  whileRunActive,
  type ToolHost,
  type ToolRun
} from "./durable-tools.js"
import { isNamingInput, type ChatSendInput } from "./message-input.js"

const SESSION_NAMING_INPUT_MAX_CHARS = 8_000
const SESSION_NAMING_MAX_IMAGES = 1
const RUN_PURPOSE_MAX_CHARS = 160
const RUN_PURPOSE_MESSAGE_MAX_CHARS = 2_000
const RUN_PURPOSE_PRIOR_MAX_CHARS = 600
const RUN_PURPOSE_PRIOR_LIMIT = 4
const RUN_PURPOSE_REPLY_MAX_CHARS = 500
const RUN_PURPOSE_ARGS_MAX_CHARS = 500
const RUN_PURPOSE_COMPLETED_SUMMARY_MAX_CHARS = 140
const RUN_PURPOSE_AGENT_NOTE_MAX_CHARS = 280

const RunPurposeOutputSchema = Schema.Struct({
  description: Schema.String
})

const StoredReplyQuoteSchema = Schema.Struct({
  role: Schema.String,
  content: Schema.String
})
const StoredReplyFieldSchema = Schema.Union([
  StoredReplyQuoteSchema,
  Schema.Array(StoredReplyQuoteSchema)
])

const decodeReplyQuotes = (
  value: unknown
): ReadonlyArray<(typeof StoredReplyQuoteSchema)["Type"]> => {
  const decoded = Schema.decodeUnknownOption(StoredReplyFieldSchema)(value)
  if (Option.isNone(decoded)) return []
  return "content" in decoded.value ? [decoded.value] : decoded.value
}

const isAcceptedRunPurposeInteraction = (message: StoredMessageEnvelope): boolean => {
  const sender = Schema.decodeUnknownOption(StoredInteractionSenderSchema)(message)
  return (
    Option.isSome(sender) &&
    sender.value.kind !== INTERACTION_KIND.completion &&
    sender.value.from.source !== INTERACTION_SOURCE.tool
  )
}

const formatRunPurposeMessage = (
  message: StoredMessageEnvelope,
  maxChars: number
): string | undefined => {
  if (message.role === ROLE.assistant) {
    const raw = isPrivateTextEnvelope(message)
      ? visibleAssistantText(message)
      : evidenceText(message.content)
    const body = cutText(compactAnswerBlocks(raw).trim(), maxChars)
    return body.length === 0 ? undefined : `Assistant:\n${body}`
  }
  const quotes = decodeReplyQuotes(message.replyTo)
    .map((quote) => quote.content.trim())
    .filter((text) => text.length > 0)
    .map((text) => `Replying to:\n${cutText(text, RUN_PURPOSE_REPLY_MAX_CHARS)}`)
  const body = cutText(evidenceText(message.content).trim(), maxChars)
  const parts = [...quotes, ...(body.length > 0 ? [body] : [])]
  if (parts.length === 0) return undefined
  const label = message.role === ROLE.user ? "User" : "Interaction"
  return `${label}:\n${parts.join("\n")}`
}

export const selectRunPurposePriorMessages = (
  storedMessages: ReadonlyArray<StoredMessageEnvelope>,
  turnId: string,
  automationContextMode: AutomationContextMode | null
): ReadonlyArray<StoredMessageEnvelope> => {
  if (automationContextMode === AUTOMATION_CONTEXT_MODE.fresh) return []
  const turnStart = storedMessages.findIndex(
    (message) => message.turn_id === turnId || message.message_id === turnId
  )
  const beforeTurn = turnStart >= 0 ? storedMessages.slice(0, turnStart) : storedMessages
  const eligible: Array<StoredMessageEnvelope> = []
  for (const message of beforeTurn) {
    if (message.superseded === true) continue
    if (message.role === ROLE.interaction && !isAcceptedRunPurposeInteraction(message)) continue
    if (
      message.role !== ROLE.user &&
      message.role !== ROLE.interaction &&
      message.role !== ROLE.assistant
    )
      continue
    if (formatRunPurposeMessage(message, RUN_PURPOSE_PRIOR_MAX_CHARS) === undefined) continue
    eligible.push(message)
  }
  return eligible.slice(-RUN_PURPOSE_PRIOR_LIMIT)
}

const formatRunPurposeCall = (call: ToolCall): string => {
  const details = [
    ...(call.display_title ? [`display_title: ${call.display_title}`] : []),
    ...(call.function.arguments.trim().length > 0
      ? [`args: ${cutText(call.function.arguments, RUN_PURPOSE_ARGS_MAX_CHARS)}`]
      : [])
  ]
  return details.length === 0
    ? `- ${call.function.name}`
    : `- ${call.function.name} (${details.join("; ")})`
}

const formatRunPurposeCompletedTool = (tool: RunPurposeCompletedTool): string => {
  const status = tool.isError ? "error" : "ok"
  const summary =
    tool.summary === undefined
      ? ""
      : cutText(tool.summary.replace(/\s+/g, " ").trim(), RUN_PURPOSE_COMPLETED_SUMMARY_MAX_CHARS)
  return summary.length === 0
    ? `- ${tool.name} (${status})`
    : `- ${tool.name} (${status}: ${summary})`
}

const formatRunPurposeAgentNote = (note: string | undefined): string | undefined => {
  if (note === undefined) return undefined
  const compact = cutText(note.replace(/\s+/g, " ").trim(), RUN_PURPOSE_AGENT_NOTE_MAX_CHARS)
  return compact.length === 0 ? undefined : `Agent note:\n${compact}`
}

const formatRunPurposeInput = (input: {
  readonly priorMessages: ReadonlyArray<StoredMessageEnvelope>
  readonly messages: ReadonlyArray<StoredMessageEnvelope>
  readonly previousStatus: string | undefined
  readonly completedTools: ReadonlyArray<RunPurposeCompletedTool>
  readonly agentNote: string | undefined
  readonly batch: ReadonlyArray<ToolCall>
}): string => {
  const sections: Array<string> = []
  const prior = input.priorMessages
    .map((message) => formatRunPurposeMessage(message, RUN_PURPOSE_PRIOR_MAX_CHARS))
    .filter((entry): entry is string => entry !== undefined)
  if (prior.length > 0) {
    sections.push(`Recent conversation:\n${prior.join("\n\n")}`)
  }
  const current = input.messages
    .map((message) => formatRunPurposeMessage(message, RUN_PURPOSE_MESSAGE_MAX_CHARS))
    .filter((entry): entry is string => entry !== undefined)
  if (current.length > 0) {
    sections.push(`Current request:\n${current.join("\n\n")}`)
  }
  if (input.previousStatus !== undefined) {
    sections.push(`Previous status: ${input.previousStatus}`)
  }
  if (input.completedTools.length > 0) {
    sections.push(
      `Completed since last update:\n${input.completedTools.map(formatRunPurposeCompletedTool).join("\n")}`
    )
  }
  const note = formatRunPurposeAgentNote(input.agentNote)
  if (note !== undefined) {
    sections.push(note)
  }
  if (input.batch.length > 0) {
    sections.push(`Starting tool calls:\n${input.batch.map(formatRunPurposeCall).join("\n")}`)
  }
  return sections.join("\n\n")
}

const formatRunPurposeDeltaInput = (input: {
  readonly newMessages: ReadonlyArray<StoredMessageEnvelope>
  readonly completedTools: ReadonlyArray<RunPurposeCompletedTool>
  readonly agentNote: string | undefined
  readonly batch: ReadonlyArray<ToolCall>
}): string => {
  const sections: Array<string> = []
  const updates = input.newMessages
    .map((message) => formatRunPurposeMessage(message, RUN_PURPOSE_MESSAGE_MAX_CHARS))
    .filter((entry): entry is string => entry !== undefined)
  if (updates.length > 0) {
    sections.push(`Updated request:\n${updates.join("\n\n")}`)
  }
  if (input.completedTools.length > 0) {
    sections.push(
      `Completed since last update:\n${input.completedTools.map(formatRunPurposeCompletedTool).join("\n")}`
    )
  }
  const note = formatRunPurposeAgentNote(input.agentNote)
  if (note !== undefined) {
    sections.push(note)
  }
  if (input.batch.length > 0) {
    sections.push(`Starting tool calls:\n${input.batch.map(formatRunPurposeCall).join("\n")}`)
  }
  return sections.join("\n\n")
}

const normalizeRunPurposeText = (raw: string): string => {
  const firstLine =
    raw
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ""
  return cutText(
    firstLine
      .replace(/【[^】]*】/gu, " ")
      .replace(/[【】]/gu, " ")
      .replace(/`/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^["']+|["']+$/g, "")
      .replace(/\.+$/, "")
      .trim(),
    RUN_PURPOSE_MAX_CHARS
  )
}

interface SessionNamingInput {
  readonly sessionId: string
  readonly text: string
  readonly images: ReadonlyArray<SessionNameImage>
  readonly signal?: AbortSignal
}

export interface RunPurposeCompletedTool {
  readonly id: string
  readonly name: string
  readonly isError: boolean
  readonly summary?: string
}

interface RunPurposeExchange {
  readonly user: string
  readonly assistant: string
  readonly inputIds: ReadonlyArray<string>
}

export type RunPurposeResult =
  | { readonly outcome: "published"; readonly exchange?: RunPurposeExchange }
  | { readonly outcome: "skipped" }
  | { readonly outcome: "failed" }

export interface RunPurposeInput {
  readonly run: ToolRun
  readonly turnId: string
  readonly priorMessages?: ReadonlyArray<StoredMessageEnvelope>
  readonly history?: ReadonlyArray<CompletionHistoryMessage>
  readonly seenInputIds?: ReadonlySet<string>
  readonly completedTools?: ReadonlyArray<RunPurposeCompletedTool>
  readonly agentNote?: string
  readonly batch: ReadonlyArray<ToolCall>
  readonly unchanged: () => boolean
}

const makeRunPurpose = (input: {
  readonly completion: StructuredCompletion["Service"]
  readonly lifecycle: ToolHost["lifecycle"]
  readonly store: ChatWriteStore["Service"]
  readonly events: ChatEventStore["Service"]
  readonly runs: RunQueries["Service"]
  readonly transcript: TranscriptQueries["Service"]
}): ((request: RunPurposeInput) => Effect.Effect<RunPurposeResult, unknown>) =>
  Effect.fn("RunPurpose.generate")(function* (request: RunPurposeInput) {
    const taskDescription = request.batch.length === 0
    const currentPurpose = () => {
      const activity = input.events.currentActivity(request.run.sessionId, request.run.runId)
      return (taskDescription ? activity?.run_purpose : activity?.purpose) ?? undefined
    }
    const previousPurpose = currentPurpose()
    const admissible = Effect.fn("RunPurpose.admissible")(function* () {
      if (
        request.run.signal.aborted ||
        !request.unchanged() ||
        (taskDescription && currentPurpose() !== previousPurpose)
      )
        return false
      const run = yield* input.runs.get(request.run.runId)
      return (
        run?.status === RUN_STATUS.running &&
        !(yield* input.store.peekPendingInput(request.run.runId))
      )
    })
    if (!(yield* whileRunActive(input, request.run, admissible()))) return { outcome: "skipped" }
    const inputs = yield* input.transcript.turnInputs({
      sessionId: request.run.sessionId,
      turnId: request.turnId
    })
    const filteredInputs = inputs.filter(
      (message) => message.role !== ROLE.interaction || isAcceptedRunPurposeInteraction(message)
    )
    const history = request.history ?? []
    const seenInputIds = request.seenInputIds ?? new Set<string>()
    const newInputs =
      history.length === 0
        ? filteredInputs
        : filteredInputs.filter((message) => !seenInputIds.has(message.message_id))
    const completedTools = request.completedTools ?? []
    const promptInput =
      history.length === 0
        ? formatRunPurposeInput({
            priorMessages: request.priorMessages ?? [],
            messages: filteredInputs,
            previousStatus: taskDescription ? undefined : previousPurpose,
            completedTools,
            agentNote: request.agentNote,
            batch: request.batch
          })
        : formatRunPurposeDeltaInput({
            newMessages: newInputs,
            completedTools,
            agentNote: request.agentNote,
            batch: request.batch
          })
    if (promptInput.length === 0) return { outcome: "skipped" }
    const usage = {
      kind: "run_activity" as const,
      owner: { type: "session" as const, sessionId: request.run.sessionId }
    }
    const cacheScope = `run-purpose:${request.run.sessionId}`
    let usedStructured = true
    const raw = yield* input.completion
      .run({
        role: "helper",
        usage,
        system: PROMPTS.runPurpose,
        user: promptInput,
        ...(history.length === 0 ? {} : { history }),
        output: RunPurposeOutputSchema,
        outputName: "run_activity",
        cacheScope,
        maxOutputTokens: 100,
        maxReasoningEffort: "none",
        signal: request.run.signal
      })
      .pipe(
        Effect.map((result) => result.description),
        Effect.catchIf(
          (error): error is StructuredCompletionError =>
            error.reason === STRUCTURED_COMPLETION_FAILURE.unavailable,
          () => {
            usedStructured = false
            return input.completion.runText({
              role: "helper",
              usage,
              system: PROMPTS.runPurpose,
              user: promptInput,
              ...(history.length === 0 ? {} : { history }),
              cacheScope,
              maxOutputTokens: 100,
              maxCharacters: RUN_PURPOSE_MAX_CHARS * 2,
              maxReasoningEffort: "none",
              signal: request.run.signal
            })
          }
        )
      )
    const text = normalizeRunPurposeText(raw)
    if (text.length === 0) return { outcome: "failed" }
    const exchange: RunPurposeExchange = {
      user: promptInput,
      assistant: usedStructured ? JSON.stringify({ description: text }) : text,
      inputIds: newInputs.map((message) => message.message_id)
    }
    let result: RunPurposeResult = { outcome: "skipped" }
    yield* whileRunActive(
      input,
      request.run,
      Effect.gen(function* () {
        if (!(yield* admissible())) return
        if (request.run.signal.aborted || !request.unchanged()) return
        if (taskDescription && text === currentPurpose()) {
          result = { outcome: "published", exchange }
          return
        }
        const committed = yield* input.events.append({
          sessionId: request.run.sessionId,
          events: [
            {
              event: {
                type: "run_activity",
                run_id: request.run.runId,
                description: text,
                target: taskDescription
                  ? { kind: RUN_ACTIVITY_TARGET.run }
                  : {
                      kind: RUN_ACTIVITY_TARGET.calls,
                      tool_call_ids: request.batch.map((call) => call.id)
                    }
              },
              runId: request.run.runId
            }
          ]
        })
        advanceEventSequence(request.run, committed)
        result = { outcome: "published", exchange }
      })
    )
    return result
  })

const makeSessionNaming = (dependencies: {
  readonly completion: StructuredCompletion["Service"]
  readonly sessions: SessionQueries["Service"]
  readonly store: SessionStore["Service"]
}): ((
  input: SessionNamingInput
) => Effect.Effect<boolean, SessionQueryFailure | StructuredCompletionError | SessionStoreError>) =>
  Effect.fn("SessionNaming.generate")(function* (input: SessionNamingInput) {
    const header = yield* dependencies.sessions.loadHistoryHeader(input.sessionId)
    if (
      header === null ||
      header.sessionType !== SESSION_TYPE.chat ||
      header.originAutomationId !== null ||
      (header.name?.trim().length ?? 0) > 0
    )
      return false
    const seed = (yield* dependencies.sessions.loadNameSeed(input.sessionId)) ?? input
    if (seed.text.trim().length === 0 && seed.images.length === 0) return false

    const sent = splitAttachedFiles(seed.text)
    const trimmedSeed = sent.text.trim()
    const firstMessage =
      trimmedSeed.length === 0 ? null : cutText(trimmedSeed, SESSION_NAMING_INPUT_MAX_CHARS)
    const images = seed.images.slice(0, SESSION_NAMING_MAX_IMAGES)
    const name = yield* dependencies.completion.runText({
      role: "helper",
      usage: { kind: "chat_title", owner: { type: "session", sessionId: input.sessionId } },
      system: PROMPTS.sessionNaming,
      user: JSON.stringify({
        first_user_message: firstMessage,
        ...(sent.files.length === 0 ? {} : { attached_files: sent.files.map((file) => file.name) }),
        has_images: seed.images.length > 0
      }),
      ...(images.length === 0 ? {} : { images }),
      maxOutputTokens: 80,
      maxCharacters: 80,
      ...(input.signal === undefined ? {} : { signal: input.signal })
    })
    return yield* dependencies.store.renameIfEmpty(input.sessionId, name)
  })

export interface HelperJobs {
  readonly scheduleRunPurpose: (
    input: RunPurposeInput & { readonly settled: (result: RunPurposeResult) => void }
  ) => Effect.Effect<void>
  readonly scheduleNaming: (input: ChatSendInput) => Effect.Effect<void>
}

export const makeHelperJobs = Effect.fn("ChatMessage.helperJobs")(function* (input: {
  readonly lifecycle: Semaphore.Semaphore
  readonly userFacing?: boolean
}): Effect.fn.Return<
  HelperJobs,
  never,
  | Scope.Scope
  | ModelProviderService
  | StructuredCompletion
  | SessionQueries
  | SessionStore
  | ChatWriteStore
  | ChatEventStore
  | RunQueries
  | TranscriptQueries
> {
  const serverScope = yield* Scope.Scope
  const namingControllers = new Map<string, AbortController>()
  yield* Scope.addFinalizer(
    serverScope,
    Effect.sync(() => {
      for (const controller of namingControllers.values()) controller.abort()
      namingControllers.clear()
    })
  )
  const completion = yield* StructuredCompletion
  const sessions = yield* SessionQueries
  const sessionStore = yield* SessionStore
  const modelProvider = yield* ModelProviderService
  const store = yield* ChatWriteStore
  const events = yield* ChatEventStore
  const runs = yield* RunQueries
  const transcript = yield* TranscriptQueries
  const purpose = makeRunPurpose({
    completion,
    lifecycle: input.lifecycle,
    store,
    events,
    runs,
    transcript
  })
  const naming = makeSessionNaming({ completion, sessions, store: sessionStore })
  const userFacing = input.userFacing ?? true
  const unavailable = (): boolean => !userFacing || modelProvider.current() === undefined

  const scheduleNamingJob = (
    sessionId: string,
    work: (signal: AbortSignal) => Effect.Effect<boolean, unknown>
  ): Effect.Effect<void> => {
    if (unavailable() || namingControllers.has(sessionId)) return Effect.void
    const controller = new AbortController()
    namingControllers.set(sessionId, controller)
    const job = work(controller.signal).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("Could not generate the Session name", { sessionId, cause })
      ),
      Effect.ensuring(
        input.lifecycle.withPermit(
          Effect.sync(() => {
            if (namingControllers.get(sessionId) === controller) namingControllers.delete(sessionId)
            controller.abort()
          })
        )
      )
    )
    return Effect.forkIn(job, serverScope).pipe(Effect.asVoid)
  }

  const scheduleNaming = (send: ChatSendInput): Effect.Effect<void> =>
    isNamingInput(send)
      ? scheduleNamingJob(send.sessionId, (signal) =>
          naming({
            sessionId: send.sessionId,
            text: send.message,
            images: send.images ?? [],
            signal
          })
        )
      : Effect.void

  const scheduleRunPurpose: HelperJobs["scheduleRunPurpose"] = (request) => {
    if (unavailable()) return Effect.sync(() => request.settled({ outcome: "failed" }))
    let result: RunPurposeResult = { outcome: "failed" }
    return Effect.forkIn(
      purpose(request).pipe(
        Effect.tap((resolved) =>
          Effect.sync(() => {
            result = resolved
          })
        ),
        Effect.catchCause((cause) => {
          if (request.run.signal.aborted || Cause.hasInterruptsOnly(cause)) {
            result = { outcome: "skipped" }
            return Effect.void
          }
          result = { outcome: "failed" }
          return Effect.logWarning("Could not describe the current task", {
            runId: request.run.runId,
            error: Cause.pretty(cause)
          })
        }),
        Effect.ensuring(Effect.sync(() => request.settled(result)))
      ),
      serverScope
    ).pipe(Effect.asVoid)
  }

  return { scheduleNaming, scheduleRunPurpose }
})
