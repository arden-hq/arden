import { StopReason } from "@arden-hq/loop"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Option } from "effect"
import { join } from "node:path"

import { systemHandlerForAutomation } from "../../automations/system.js"
import { globalInstructionSnapshot, loadForRun } from "../../context/global-instructions.js"
import { loadLocalInstructions } from "../../context/local-instructions.js"
import {
  CONTEXT_COMPACTION_FAILURE,
  type ContextCompactionError
} from "../../context/compaction-error.js"
import { ContextCompaction } from "../../context/service.js"
import {
  omittedSkills,
  SESSION_ORIGIN_SOURCE,
  type SessionOrigin
} from "../../context/session-origin.js"
import { readSpecialChat, SPECIAL_CHAT_KIND } from "../../context/special-chat.js"
import { promptClock, renderLocalTimeContext } from "../../context/system-context.js"
import { renderThreadContext } from "../../context/thread.js"
import { renderTodoReminder } from "../../context/todo-reminder.js"
import { composeTurnContext, type TurnContextServices } from "../../context/turn-context.js"
import { VaultKeys } from "../../credentials/vault-keys.js"
import { authorityScopes } from "../../execution/authority.js"
import { LOCAL_TARGET_KIND } from "../../execution/local-target.js"
import { runPolicyOf } from "../../execution/policy.js"
import { onlyTools } from "../../execution/toolset-middleware.js"
import { GoogleConnections } from "../../google/service.js"
import { Memory } from "../../memory/service.js"
import { ModelCatalog } from "../../models/catalog.js"
import { baseSystemPrompt } from "../../models/instructions.js"
import type { ModelRoute } from "../../models/provider.js"
import { chatOutputOptions } from "../../models/structured-output.js"
import { AnswerBlockStore } from "../../persistence/answer-blocks/store.js"
import { AutomationCatalog } from "../../persistence/automations/catalog.js"
import { RUN_EVENTS_SOURCE } from "../../persistence/automations/event-batch.js"
import { batchedEventItemRef } from "../../persistence/automations/event-describe.js"
import { eventTextTools } from "../../persistence/automations/event-text.js"
import type { AutomationId } from "../../persistence/automations/model.js"
import { AutomationQueue } from "../../persistence/automations/queue.js"
import { ChatWriteStore } from "../../persistence/chat/store.js"
import { ContextVmStore } from "../../persistence/context-vm/store.js"
import type { ContextVmMode } from "../../persistence/context-vm/model.js"
import { ApprovalPolicyStore } from "../../persistence/permissions/approval-policy.js"
import { PermissionRules } from "../../persistence/permissions/rules.js"
import { MailStore } from "../../persistence/mail/store.js"
import { RunQueries } from "../../persistence/runs/queries.js"
import { SessionQueries } from "../../persistence/sessions/queries.js"
import { SavedScriptStore } from "../../persistence/scripts/saved-store.js"
import { IntelligenceSettingsStore } from "../../persistence/settings/store.js"
import { SpaceStore } from "../../persistence/spaces/store.js"
import { TodoStore } from "../../persistence/todos/store.js"
import { TranscriptQueries } from "../../persistence/transcript/queries.js"
import { WorkStore } from "../../persistence/work/store.js"
import { DataRoot } from "../../runtime/data-root.js"
import { readAgentSessionMetadata } from "../../sessions/agent-mode.js"
import { SkillCatalog } from "../../skills/service.js"
import {
  policyPathOptions,
  resolveLocalPath,
  sessionPathPolicy
} from "../../storage/local-paths.js"
import { makeToolApprovalPolicy } from "../../tools/approval-policy.js"
import { NO_REPLY_TOOL_NAME } from "../../tools/no-reply.js"
import { ONBOARDING_ONLY_TOOLS } from "../../tools/onboarding.js"
import { SEND_MESSAGE_TOOL_NAME } from "../../persistence/transcript/delivered-messages.js"
import { ServerToolRegistry } from "../../tools/registry.js"
import { SPACE_CHAT_PRELOAD, SPECIAL_CHAT_PRELOAD } from "../../tools/tool-catalog.js"
import { RULES_PAGE_PATH } from "../../wiki/code-owned-pages.js"
import { Wiki } from "../../wiki/service.js"
import { COMPACTION_MODE } from "../../context/inflight-compaction.js"
import { makeLoopChatRunner } from "../loop-runner.js"
import { LOOP_COMPACTION_RESULT, type LoopChatCompactionResult } from "../loop-runner-options.js"
import type { StoredMessageDecodeError } from "../message-errors.js"
import { boundAuthority } from "../run-authority.js"
import { toChatRunnerMessages } from "../run-driver-support.js"
import type { ChatRunner } from "../runner-contract.js"

export const ASIDE_TOOLS: ReadonlySet<string> = new Set([
  "wiki_search",
  "wiki_read_page",
  "wiki_list_pages",
  "session_search_transcripts",
  "session_read",
  "session_list",
  "spawn_agent",
  "session_send_message",
  NO_REPLY_TOOL_NAME
])

const stoppedEarly = (reason: StopReason, maxRunSteps: number): string => {
  switch (reason) {
    case StopReason.CANCELLED:
    case StopReason.END_TURN:
    case StopReason.PAUSED:
      return ""
    case StopReason.MAX_ITERATIONS:
      return `Stopped at the ${maxRunSteps}-step limit before a final reply. The work so far is in this chat. Send it a message to continue.`
    case StopReason.NO_PROGRESS:
      return "Stopped after repeated failed steps, before a final reply."
    case StopReason.MAX_TOOL_CALLS:
    case StopReason.MAX_OUTPUT_LENGTH:
      return "Stopped at a run limit before a final reply. The work so far is in this chat."
  }
}

export const makeBuiltInChatRunners = Effect.fn("Chat.builtInRunners")(function* ({
  maxRunSteps,
  memoryEnabled = true,
  userFacing,
  workFolder,
  clockFile,
  contextVmMode
}: {
  readonly contextVmMode: ContextVmMode
  readonly maxRunSteps: number
  readonly memoryEnabled?: boolean
  readonly userFacing: boolean
  readonly workFolder: string | undefined
  readonly clockFile?: string | undefined
}) {
  const dataRoot = yield* DataRoot
  const chat = yield* ChatWriteStore
  const transcript = yield* TranscriptQueries
  const rules = yield* PermissionRules
  const todos = yield* TodoStore
  const services: TurnContextServices = {
    sessions: yield* SessionQueries,
    savedScripts: yield* SavedScriptStore,
    runs: yield* RunQueries,
    skills: yield* SkillCatalog,
    memory: yield* Memory,
    spaces: yield* SpaceStore,
    work: yield* WorkStore,
    wiki: yield* Wiki,
    memoryEnabled,
    userFacing,
    answerBlocks: yield* AnswerBlockStore,
    chat,
    permissions: makeToolApprovalPolicy({ policy: yield* ApprovalPolicyStore, rules }),
    rules,
    google: Option.getOrUndefined(yield* Effect.serviceOption(GoogleConnections)),
    dataDir: dataRoot.dir
  }
  const rulesFile = join(dataRoot.wiki.workingRoot, RULES_PAGE_PATH)
  const registry = yield* ServerToolRegistry
  const compaction = yield* ContextCompaction
  const contextVm = yield* ContextVmStore
  const catalog = yield* ModelCatalog
  const mail = Option.getOrUndefined(yield* Effect.serviceOption(MailStore))
  const automations = yield* AutomationCatalog
  const automationQueue = yield* AutomationQueue
  const settingsStore = yield* IntelligenceSettingsStore
  const vaultKeys = yield* VaultKeys

  const runEffect = <A, E>(effect: Effect.Effect<A, E>, signal?: AbortSignal): Promise<A> =>
    signal === undefined ? Effect.runPromise(effect) : Effect.runPromise(effect, { signal })

  const sessionOrigin = Effect.fn("Chat.sessionOrigin")(function* (
    sessionId: string,
    runAutomationId: AutomationId | null
  ): Effect.fn.Return<SessionOrigin, unknown> {
    const snapshot = yield* services.sessions.loadHeaderSnapshot(sessionId)
    if (snapshot === null) {
      return {
        source: SESSION_ORIGIN_SOURCE.personal,
        header: null,
        starting: undefined,
        special: undefined
      }
    }
    const { header, metadata } = snapshot
    if (header.sessionType === SESSION_TYPE.agent) {
      const agent = readAgentSessionMetadata(metadata)
      if (agent === null) return yield* Effect.fail(new Error("Agent Session metadata is invalid"))
      return { source: SESSION_ORIGIN_SOURCE.agent, mode: agent.mode, header }
    }
    const automationId = runAutomationId ?? header.originAutomationId
    if (automationId === null) {
      return {
        source: SESSION_ORIGIN_SOURCE.personal,
        header,
        starting: renderThreadContext(metadata["thread"]),
        special: readSpecialChat(metadata)
      }
    }
    const policy = yield* automations.originPolicy(automationId)
    return {
      source: SESSION_ORIGIN_SOURCE.scheduledTask,
      automationId,
      policy,
      header,
      fork: metadata["fork_origin"] !== undefined,
      ownRun: runAutomationId !== null
    }
  })

  return (route: ModelRoute): ChatRunner =>
    endsKeySessions(
      vaultKeys.end,
      makeLoopChatRunner({
        provider: route.provider,
        modelContext: (model) => catalog.installed().models.get(model)?.context,
        onRequestComplete: (input) =>
          compaction.rememberRequest({ ...input, provider: route.provider }),
        output: async (input) =>
          input.outputSchema === null
            ? undefined
            : chatOutputOptions(input.outputSchema, route.structuredOutputDialect),
        systemPrompt: (tools, interactive) =>
          runEffect(
            settingsStore.settings().pipe(
              Effect.map((settings) =>
                baseSystemPrompt({
                  assistantName: settings.assistantName,
                  tools,
                  interactive,
                  userFacing,
                  memoryEnabled
                })
              )
            )
          ),
        globalInstructions: () =>
          runEffect(
            Effect.all([settingsStore.settings(), loadForRun(services.wiki)], {
              concurrency: "unbounded"
            }).pipe(
              Effect.map(([settings, current]) =>
                globalInstructionSnapshot(settings.assistantName, rulesFile, current)
              )
            )
          ),
        onGlobalInstructionsFailure: ({ sessionId, runId, error }) =>
          Effect.runFork(
            Effect.logWarning("Running without the global instructions", {
              sessionId,
              runId,
              error
            })
          ),
        ...(workFolder === undefined ? {} : { localInstructionDirectories: [workFolder] }),
        localInstructions: async ({ sessionId, runId, signal, target, targetKind }) => {
          const policy = await sessionPathPolicy(services, { sessionId, runId, signal })
          if (target === undefined) return loadLocalInstructions({ policy })
          const resolved = await resolveLocalPath(target, policy.cwd, {
            allowMissing: targetKind === LOCAL_TARGET_KIND.file,
            ...(await policyPathOptions(policy))
          }).catch(() => undefined)
          return resolved === undefined
            ? undefined
            : loadLocalInstructions({
                policy,
                target: resolved,
                ...(targetKind === undefined ? {} : { targetKind })
              })
        },
        recordLocalInstructions: ({ runId, sources }) =>
          runEffect(chat.recordLocalInstructions({ runId, sources })),
        toolset: (run) =>
          runEffect(
            Effect.gen(function* () {
              const policy = yield* services.runs.get(run.runId).pipe(Effect.flatMap(runPolicyOf))
              const origin = yield* sessionOrigin(run.sessionId, run.automationId)
              const authority = yield* boundAuthority(services.runs, run)
              const isOnboarding =
                origin.source === SESSION_ORIGIN_SOURCE.personal &&
                origin.special?.kind === SPECIAL_CHAT_KIND.onboarding
              const omitTools = new Set<string>([
                ...(isOnboarding ? [] : ONBOARDING_ONLY_TOOLS),
                ...(run.explicitMessaging ? ["tell"] : [SEND_MESSAGE_TOOL_NAME])
              ])
              const scoped = yield* registry.runToolset(
                { ...run, policy, authority },
                {
                  omitSkills: omittedSkills(origin),
                  ...(omitTools.size === 0 ? {} : { omitTools })
                }
              )
              if (
                origin.source === SESSION_ORIGIN_SOURCE.personal &&
                origin.special?.kind === SPECIAL_CHAT_KIND.aside
              )
                return onlyTools(scoped, ASIDE_TOOLS)
              if (origin.source === SESSION_ORIGIN_SOURCE.scheduledTask && origin.fork)
                return scoped
              const handlerTools = systemHandlerForAutomation(run.automationId)?.tools
              if (handlerTools === undefined) return scoped
              const carried = yield* automationQueue
                .runEvents({ sessionId: run.sessionId, chatRunId: run.runId })
                .pipe(Effect.orElseSucceed(() => undefined))
              const carriedEvents = carried?.run === RUN_EVENTS_SOURCE.thisRun ? carried.events : []
              const batchItems = carriedEvents.flatMap((event) => {
                const ref = batchedEventItemRef(event)
                return ref === undefined ? [] : [{ itemId: event.event_key, ref }]
              })
              const hasNonItemEvents = carriedEvents.length > batchItems.length
              return handlerTools(scoped, {
                spaces: services.spaces,
                batchItems,
                hasNonItemEvents,
                ...(mail === undefined
                  ? {}
                  : {
                      listRunDrafts: () =>
                        mail
                          .list(run.sessionId)
                          .pipe(
                            Effect.map((drafts) =>
                              drafts
                                .filter(
                                  (draft) => draft.runId === run.runId && draft.state === "draft"
                                )
                                .map((draft) => draft.ref)
                            )
                          )
                    })
              })
            })
          ),
        preloadTools: ({ sessionId, runId, automationId }) =>
          runEffect(
            Effect.gen(function* () {
              const origin = yield* sessionOrigin(sessionId, automationId)
              if (
                origin.source === SESSION_ORIGIN_SOURCE.agent ||
                (origin.source === SESSION_ORIGIN_SOURCE.scheduledTask && origin.fork)
              ) {
                const scopes = authorityScopes(
                  yield* boundAuthority(services.runs, { runId, sessionId })
                )
                return registry.ownedTools(
                  origin.source === SESSION_ORIGIN_SOURCE.agent ? scopes : [scopes[0]]
                )
              }
              if (origin.source === SESSION_ORIGIN_SOURCE.personal && origin.special !== undefined)
                return registry.preloadTools(SPECIAL_CHAT_PRELOAD[origin.special.kind])
              const base =
                typeof origin.header?.spaceId === "string"
                  ? registry.preloadTools(SPACE_CHAT_PRELOAD)
                  : []
              if (origin.source !== SESSION_ORIGIN_SOURCE.scheduledTask) return base
              const carried = yield* automationQueue
                .runEvents({ sessionId, chatRunId: runId })
                .pipe(Effect.orElseSucceed(() => undefined))
              const followUps =
                carried?.run === RUN_EVENTS_SOURCE.thisRun ? eventTextTools(carried.events) : []
              return [...new Set([...base, ...followUps])]
            })
          ),
        config: {
          maxIterations: maxRunSteps,
          policy: {
            fallbackResultText: (_messages, reason) => stoppedEarly(reason, maxRunSteps)
          }
        },
        localTime:
          clockFile === undefined
            ? renderLocalTimeContext
            : () => renderLocalTimeContext({ now: promptClock(clockFile) }),
        todoReminder: ({ sessionId, signal }) =>
          runEffect(
            todos.get(sessionId).pipe(
              Effect.map(renderTodoReminder),
              Effect.catchCause((cause) =>
                Effect.logWarning("Todo reminder unavailable", { sessionId, cause }).pipe(
                  Effect.as(undefined)
                )
              )
            ),
            signal
          ),
        ownerWords: ({ sessionId, messageIds, signal }) =>
          runEffect(transcript.ownerWordsIn(sessionId, messageIds), signal),
        systemContext: (input) =>
          runEffect(
            sessionOrigin(input.sessionId, input.automationId).pipe(
              Effect.flatMap((origin) => composeTurnContext(services, origin, input))
            )
          ),
        onOrphanToolOutputs: ({ sessionId, runId, orphans }) =>
          Effect.runFork(
            Effect.logWarning("Sent orphaned tool outputs as context notes", {
              sessionId,
              runId,
              orphans
            })
          ),
        contextVm: {
          state: (sessionId) =>
            runEffect(contextVm.state({ sessionId, defaultMode: contextVmMode })),
          materialize: (input) =>
            runEffect(
              contextVm.materialize(input).pipe(
                Effect.flatMap((result) =>
                  result.kind === "unchanged"
                    ? Effect.succeed(undefined)
                    : toChatRunnerMessages(input.sessionId, result.messages)
                ),
                Effect.catchTag("ContextVmStoreError", (cause) =>
                  cause.reason === "conflict"
                    ? Effect.logDebug("Context VM rebuild deferred", cause).pipe(
                        Effect.as(undefined)
                      )
                    : Effect.logWarning("Context VM rebuild failed", cause).pipe(
                        Effect.as(undefined)
                      )
                )
              )
            )
        },
        compact: (input) =>
          runEffect(
            compaction
              .automatic({
                sessionId: input.sessionId,
                runId: input.runId,
                inputTokens: input.inputTokens,
                overflow: input.overflow,
                pendingCallIds: input.pendingCallIds,
                requiredMessageIds: input.messages.flatMap((message) =>
                  message.role !== ROLE.system && message.role !== ROLE.developer
                    ? (message.message_id ?? [])
                    : []
                ),
                cacheOptions: input.cacheOptions,
                signal: input.signal
              })
              .pipe(
                Effect.flatMap(
                  (result): Effect.Effect<LoopChatCompactionResult, StoredMessageDecodeError> =>
                    result.mode === COMPACTION_MODE.idle
                      ? Effect.succeed({ kind: LOOP_COMPACTION_RESULT.unchanged })
                      : toChatRunnerMessages(input.sessionId, result.messages).pipe(
                          Effect.map((replacement) => ({
                            kind: LOOP_COMPACTION_RESULT.replacement,
                            messages: replacement
                          }))
                        )
                ),
                Effect.catchTag(
                  "ContextCompactionError",
                  (cause): Effect.Effect<LoopChatCompactionResult, ContextCompactionError> => {
                    if (input.signal.aborted) return Effect.fail(cause)
                    if (
                      cause.reason === CONTEXT_COMPACTION_FAILURE.conflict ||
                      cause.reason === CONTEXT_COMPACTION_FAILURE.notFound ||
                      cause.reason === CONTEXT_COMPACTION_FAILURE.invalid
                    )
                      return Effect.succeed({ kind: LOOP_COMPACTION_RESULT.unchanged })
                    if (cause.reason === CONTEXT_COMPACTION_FAILURE.unavailable) {
                      return Effect.logDebug(
                        "Automatic context compaction unavailable",
                        cause
                      ).pipe(Effect.as({ kind: LOOP_COMPACTION_RESULT.unchanged }))
                    }
                    if (cause.reason === CONTEXT_COMPACTION_FAILURE.provider) {
                      return Effect.logWarning("Automatic context compaction failed", cause).pipe(
                        Effect.as({ kind: LOOP_COMPACTION_RESULT.retryableError })
                      )
                    }
                    return Effect.fail(cause)
                  }
                )
              ),
            input.signal
          )
      })
    )
})

export const endsKeySessions = <I extends { readonly runId: string }, E extends object>(
  end: (runId: string) => Promise<void>,
  runner: (input: I) => AsyncIterable<E>
): ((input: I) => AsyncIterable<E>) =>
  async function* (input) {
    let paused = false
    try {
      for await (const event of runner(input)) {
        if (!("_tag" in event) && "stop_reason" in event && event.stop_reason === StopReason.PAUSED)
          paused = true
        yield event
      }
    } finally {
      if (!paused) await end(input.runId)
    }
  }
