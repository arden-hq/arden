import { answerBlockText, readAnswerBlock } from "@arden-hq/answer-ui"
import { blockHasControls, type AnswerBlockState } from "@arden-hq/answer-ui/state"
import type { ToolMeta } from "@arden-hq/loop"
import { AGENT_MODE, answerBlockBodies } from "@arden-hq/protocol/chat"
import {
  accountReadyFor,
  GOOGLE_SERVICE_ID,
  type GoogleAccount,
  type GoogleServiceId
} from "@arden-hq/protocol/google"
import { PERMISSION_RULE_DECISION } from "@arden-hq/protocol/permissions"
import {
  answerWords,
  MEMORY_BUDGET_STATE,
  MEMORY_OUTCOME,
  MEMORY_RECALL,
  MEMORY_REVISION,
  MEMORY_SPACE_PAGE,
  RUN_PAGE,
  RUN_QUESTION_FILTER,
  RUN_QUESTION_STATE,
  RUN_QUESTION_STATUS,
  type RunMemoryBudget,
  type RunMemoryComposition,
  type RunMemoryReader,
  type RunMemorySource
} from "@arden-hq/protocol/runs"
import { skillMentions } from "@arden-hq/protocol/skills"
import { SPACE_KIND } from "@arden-hq/protocol/spaces"
import { CONTRACT_LINE } from "@arden-hq/protocol/spaces/work"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { byteLength, clipLine } from "@arden-hq/std/text"
import { DateTime, Effect } from "effect"
import { boundAuthority } from "../chat/run-authority.js"
import type { ChatRunnerMessage } from "../chat/runner-contract.js"
import { ACTOR, type Actor, type RunAuthority } from "../execution/authority.js"
import { PATH, refusalPath, type Path } from "../execution/decide.js"
import { corePageBudget, STANDING_FACTS_PAGES } from "../memory/core-memory.js"
import type { MemorySources, RenderedMemory } from "../memory/retrieval.js"
import type { Memory, MemoryTurn } from "../memory/service.js"
import type { AnswerBlockStore } from "../persistence/answer-blocks/store.js"
import type { TaskWorkerSnapshot } from "../persistence/automations/job-prompt.js"
import { SYSTEM_HANDLER } from "../persistence/automations/model.js"
import type { ChatWriteStore } from "../persistence/chat/store.js"
import type { FocusChoiceStore } from "../persistence/focus-choices/store.js"
import type { PermissionRules } from "../persistence/permissions/rules.js"
import type { RunQueries } from "../persistence/runs/queries.js"
import { storedAnswerSaid, type StoredRunQuestion } from "../persistence/runs/stored-question.js"
import { sessionLineage } from "../persistence/sessions/lineage.js"
import type { SessionQueries } from "../persistence/sessions/queries.js"
import type { SavedScriptStore, SavedScriptSummary } from "../persistence/scripts/saved-store.js"
import type { SpaceStore } from "../persistence/spaces/store.js"
import type { TodoStore } from "../persistence/todos/store.js"
import { latestHumanText } from "../persistence/transcript/content.js"
import {
  isPrivateTextEnvelope,
  visibleAssistantText
} from "../persistence/transcript/delivered-messages.js"
import { isWrittenByPerson } from "../persistence/transcript/model.js"
import {
  contractChangeWords,
  evidenceWords,
  type ContractLine,
  type TaskContract
} from "../persistence/work/contract.js"
import type { WorkStore } from "../persistence/work/store.js"
import { taskDirectionReceipt } from "../persistence/work/task-direction.js"
import { PROMPTS } from "../prompts/catalog.js"
import { renderPromptSection } from "../prompts/format.js"
import { renderTaskStateSection } from "../prompts/task-state.js"
import { SKILL_TOOL_NAME } from "../skills/guard.js"
import { loadSkillInstructions } from "../skills/instructions.js"
import type { SkillCatalog } from "../skills/service.js"
import { toolRule, type ToolApprovalPolicy } from "../tools/approval-policy.js"
import type { Wiki } from "../wiki/service.js"
import { effectiveAccessContext } from "./effective-access.js"
import {
  isRuntimeContextSource,
  presentedRuntimeState,
  RUNTIME_SECTION,
  SECTION_LIFETIME,
  textSection,
  type RuntimeContext,
  type RuntimeSection
} from "./runtime-update.js"
import {
  isLiveChat,
  omittedSkills,
  SESSION_ORIGIN_SOURCE,
  type SessionOrigin
} from "./session-origin.js"
import {
  renderSpaceContext,
  SPACE_INSTRUCTIONS_MAX_BYTES,
  spaceConversationContextSnapshot,
  spaceInstructionsContext,
  type SpacePageInput,
  type SpaceView
} from "./space-render.js"
import { renderCaptureSpaces, SPECIAL_CHAT_KIND } from "./special-chat.js"
import {
  renderAgentFamilyContext,
  renderChatTaskContext,
  renderExecutionContext,
  renderForkOriginContext,
  renderResearchAgentContext,
  renderTodoOverrideContext
} from "./system-context.js"
import { renderThreadLocations } from "./thread.js"

export interface TurnContextServices {
  readonly memoryEnabled?: boolean
  readonly sessions: SessionQueries["Service"]
  readonly savedScripts?: SavedScriptStore["Service"]
  readonly runs: RunQueries["Service"]
  readonly skills: SkillCatalog["Service"]
  readonly memory: Memory["Service"]
  readonly todos: TodoStore["Service"]
  readonly spaces: SpaceStore["Service"]
  readonly work: WorkStore["Service"]
  readonly wiki: Wiki["Service"]
  readonly focusChoices: FocusChoiceStore["Service"]
  readonly answerBlocks: AnswerBlockStore["Service"]
  readonly chat: Pick<ChatWriteStore["Service"], "recordMemoryContext">
  readonly permissions: ToolApprovalPolicy
  readonly rules: PermissionRules["Service"]
  readonly google?: { readonly accounts: () => ReadonlyArray<GoogleAccount> } | undefined
  readonly dataDir: string
  readonly userFacing?: boolean
}

interface TurnContextInput {
  readonly availableTools: ReadonlyArray<ToolMeta>
  readonly sessionId: string
  readonly runId: string
  readonly messages: ReadonlyArray<ChatRunnerMessage>
  readonly signal: AbortSignal
}

const isMemoryAutomation = (actor: Actor): boolean =>
  actor.kind === ACTOR.automation &&
  (actor.handler === SYSTEM_HANDLER.memoryCapture ||
    actor.handler === SYSTEM_HANDLER.memoryDream ||
    actor.handler === SYSTEM_HANDLER.wikiMaintenance)

const memoryReaderOf = (actor: Actor): RunMemoryReader | undefined => {
  if (actor.kind === ACTOR.person) return "owner"
  if (
    actor.kind === ACTOR.automation &&
    (actor.handler === SYSTEM_HANDLER.events ||
      actor.handler === SYSTEM_HANDLER.checkIn ||
      actor.handler === SYSTEM_HANDLER.postPrep ||
      actor.handler === SYSTEM_HANDLER.memoryCapture ||
      actor.handler === SYSTEM_HANDLER.memoryDream ||
      actor.handler === SYSTEM_HANDLER.wikiMaintenance)
  )
    return "worker"
  return undefined
}

const standingPageLimitChars = Math.max(
  ...STANDING_FACTS_PAGES.map((path) => {
    const limit = corePageBudget({ path, pageId: path })
    if (limit === undefined) throw new Error(`Standing-facts page ${path} has no writer limit`)
    return limit
  })
)

const MEMORY_INDEX_MAX_BYTES = 8_000

const MEMORY_BUDGET = {
  kind: MEMORY_BUDGET_STATE.recorded,
  standing_page: standingPageLimitChars * 3 + 1_000,
  standing_frame: 1_000,
  space: 10_000,
  space_page_list: 2_000,
  space_instructions: SPACE_INSTRUCTIONS_MAX_BYTES,
  space_page: 4_000,
  recall: 7_000
} as const satisfies RunMemoryBudget

const SPACE_ROOM = {
  maxBytes: MEMORY_BUDGET.space,
  instructionsBytes: MEMORY_BUDGET.space_instructions,
  pageBytes: MEMORY_BUDGET.space_page
}

const EMPTY_MEMORY: RenderedMemory = { text: undefined, sources: [] }
const ASKED_WITHIN_MS = 7 * 24 * 60 * 60 * 1000
const ASKS_SHOWN = 12
const ASKED_RULE =
  "What Arden already asked the person on this Space in the last 7 days, from any chat or Task, newest first. Before you ask, read it: if your question asks the same thing, use its answer, or leave the open one to be answered. Never ask it again in other words; ask only what the answer leaves open."

const CONTRACT_KIND_HEADING: Record<ContractLine["kind"], string> = {
  rule: "Rules",
  criterion: "Done when",
  decision: "Decisions"
}

export const composeTurnContext = Effect.fn("Context.composeTurnContext")(function* (
  services: TurnContextServices,
  origin: SessionOrigin,
  input: TurnContextInput
) {
  const authority = yield* boundAuthority(services.runs, input)
  const compose = (memory: MemoryTurn | undefined) =>
    composePreparedTurnContext(services, origin, input, authority, memory)
  if (memoryReaderOf(authority.actor) === undefined) return yield* compose(undefined)
  return yield* services.memory.withTurn((memory) => compose(memory))
})

const composePreparedTurnContext = Effect.fn("Context.composePreparedTurnContext")(function* (
  services: TurnContextServices,
  origin: SessionOrigin,
  input: TurnContextInput,
  authority: RunAuthority,
  memory: MemoryTurn | undefined
) {
  const memoryEnabled = services.memoryEnabled !== false
  const reader = memoryReaderOf(authority.actor)
  const memoryAutomation = isMemoryAutomation(authority.actor)
  const presented = presentedRuntimeState(
    input.messages.flatMap((message) =>
      message.role === ROLE.developer && isRuntimeContextSource(message.arden_context_source)
        ? [{ update: message.arden_context_update, state: message.arden_context_state }]
        : []
    )
  )
  const frozenEpochSections: ReadonlySet<string> = new Set(presented?.epoch ?? [])
  const livePermissions = yield* Effect.suspend(() =>
    services.permissions.live({ runId: input.runId, authority })
  ).pipe(Effect.catchCause(() => Effect.succeed(undefined)))
  const tools = new Map(input.availableTools.map((tool) => [tool.name, tool]))
  const hasTool = (name: string): boolean => {
    const tool = tools.get(name)
    if (tool === undefined) return false
    if (livePermissions === undefined) return true
    const source = tool.host?.["source"]
    const metadata = typeof source === "string" ? { source } : {}
    return toolRule(livePermissions, { name, metadata }) !== PERMISSION_RULE_DECISION.never
  }
  const { space, memoryContext } =
    reader === undefined
      ? { space: undefined, memoryContext: undefined }
      : yield* prefetchTurnMemory(services, {
          sessionId: input.sessionId,
          runId: input.runId,
          reader,
          spaceId: memoryAutomation ? undefined : (origin.header?.spaceId ?? undefined),
          memory: memoryEnabled ? memory : undefined,
          frozenEpochSections,
          hasTool,
          includeIndex:
            (reader === "owner" || memoryAutomation) &&
            (hasTool("wiki_read_page") || hasTool("wiki_search"))
        })
  const warnUndefined = (label: string) =>
    Effect.catchCause((cause: unknown) =>
      Effect.logWarning(label, { sessionId: input.sessionId, runId: input.runId, cause }).pipe(
        Effect.as(undefined)
      )
    )
  const isAside =
    origin.source === SESSION_ORIGIN_SOURCE.personal &&
    origin.special?.kind === SPECIAL_CHAT_KIND.aside
  const liveChat = isLiveChat(origin, input.messages, services.userFacing ?? true)
  const canLoadSkills = !isAside && hasTool(SKILL_TOOL_NAME)
  const context = yield* Effect.all(
    {
      task: services.work.continuationContext(input.runId),
      lineage: sessionLineage(services.sessions, input.sessionId),
      directChildren: services.sessions.listDirectAgentChildren(input.sessionId),
      chatTask: services.work.chatTask(input.sessionId),
      threads:
        memoryEnabled && origin.source === SESSION_ORIGIN_SOURCE.personal && !isAside
          ? services.focusChoices
              .threads(input.sessionId)
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Thread locations unavailable", cause).pipe(Effect.as([]))
                )
              )
          : Effect.succeed([]),
      todo: services.todos.getOverride(input.sessionId),
      spaceInstructions:
        space === undefined && !isAside
          ? spaceInstructionsContext({
              spaceId: origin.header?.spaceId ?? authority.owns.space_id ?? undefined,
              actor: authority.actor,
              spaces: services.spaces,
              sessionId: input.sessionId,
              runId: input.runId
            })
          : Effect.succeed(undefined),
      spaceAsks: spaceAsksContext(
        origin.header?.spaceId ?? undefined,
        services.work,
        space === undefined && !isAside
      ),
      answerBlocks:
        origin.source === SESSION_ORIGIN_SOURCE.personal && !isAside
          ? answerBlockNote(services.answerBlocks, input)
          : Effect.succeed(undefined),
      captureSpaces:
        origin.source === SESSION_ORIGIN_SOURCE.personal &&
        origin.special?.kind === SPECIAL_CHAT_KIND.capture
          ? services.spaces.list().pipe(
              Effect.map((spaces) =>
                renderCaptureSpaces({
                  spaces,
                  chatInMain: origin.header?.spaceKind === SPACE_KIND.main
                })
              ),
              warnUndefined("Capture Space list failed")
            )
          : Effect.succeed(undefined),
      access:
        authority.actor.kind !== ACTOR.automation &&
        authority.actor.kind !== ACTOR.unrecorded &&
        !isAside
          ? Effect.promise(() =>
              effectiveAccessContext(services, {
                sessionId: input.sessionId,
                runId: input.runId,
                signal: input.signal,
                authority,
                livePermissions,
                tools: input.availableTools,
                hasTool
              })
            )
          : Effect.succeed(undefined),
      skills: !canLoadSkills
        ? Effect.succeed(undefined)
        : services.skills
            .promptCatalog({
              omit: new Set(omittedSkills(origin)),
              hasTool,
              memoryEnabled,
              userFacing: services.userFacing ?? true,
              sources: new Set(
                input.availableTools.flatMap(({ name, host }) => {
                  const source = host?.["source"]
                  return typeof source === "string" && hasTool(name) ? [source] : []
                })
              )
            })
            .pipe(warnUndefined("Skill catalog context failed")),
      savedScripts:
        isAside || !hasTool("code_mode") || services.savedScripts === undefined
          ? Effect.succeed(undefined)
          : services.savedScripts
              .search({
                ...(typeof origin.header?.spaceId === "string"
                  ? { spaceId: origin.header.spaceId }
                  : {}),
                limit: 16
              })
              .pipe(
                Effect.map(renderSavedScriptsCatalog),
                warnUndefined("Saved scripts catalog context failed")
              )
    },
    { concurrency: 4 }
  )
  const preparedSkills =
    origin.source === SESSION_ORIGIN_SOURCE.personal && canLoadSkills
      ? yield* requestedSkillsContext(services.skills, input.messages)
      : []
  const hasDelegationOrFamily =
    context.lineage.length > 1 || context.directChildren.length > 0 || hasTool("spawn_agent")
  const guidance = [
    hasTool("spawn_agent") &&
      (liveChat ? PROMPTS.conversationCommunication : PROMPTS.executorCommunication),
    hasTool("spawn_agent") && PROMPTS.communication,
    hasTool("agent_message") && PROMPTS.agentMessage,
    hasTool("run_inspect") && hasDelegationOrFamily && PROMPTS.inspectChild,
    hasTool("tell") && PROMPTS.tell
  ]
    .filter(Boolean)
    .join("\n")
  const communication = guidance ? renderPromptSection("Communication", guidance) : undefined
  const agentFamily = hasDelegationOrFamily
    ? renderAgentFamilyContext(
        context.lineage,
        context.directChildren,
        yield* services.runs.currentForSessions(
          context.directChildren.map((child) => child.sessionId)
        )
      )
    : undefined
  const authorityLine = renderAuthority(authority)
  const contractSections = taskContractSections(
    context.task?.contract ?? context.chatTask?.task.contract
  )
  const {
    contract: _contract,
    text: _text,
    body: _body,
    ...continuation
  } = context.task ?? { contract: undefined, text: undefined, body: undefined }
  const stateTask = context.task ?? context.chatTask?.task
  const scheduledPlacement = (): "in_place" | "fork" | "own_chat" => {
    if (origin.source !== SESSION_ORIGIN_SOURCE.scheduledTask) return "own_chat"
    if (origin.fork) return "fork"
    return origin.policy.threadId === origin.header.sessionId ? "in_place" : "own_chat"
  }
  const isTriageRun =
    authority.actor.kind === ACTOR.automation &&
    (authority.actor.handler === SYSTEM_HANDLER.events ||
      authority.actor.handler === SYSTEM_HANDLER.checkIn)
  const connectedReadableSources = isTriageRun
    ? renderConnectedReadableSources(
        input.availableTools,
        hasTool,
        services.google?.accounts() ?? []
      )
    : undefined
  return {
    sections: [
      ...(memoryContext?.core ?? []),
      ...textSection("Fork origin", renderForkOriginContext(context.lineage[0]?.forkOrigin)),
      ...textSection("Communication", communication),
      ...textSection("Agent family", agentFamily),
      ...textSection(
        "Execution",
        renderExecutionContext(
          origin.source === SESSION_ORIGIN_SOURCE.scheduledTask
            ? {
                automationId: origin.automationId,
                policy: origin.policy,
                placement: scheduledPlacement()
              }
            : undefined
        )
      ),
      ...textSection(
        "Research agent",
        renderResearchAgentContext(
          origin.source === SESSION_ORIGIN_SOURCE.agent && origin.mode === AGENT_MODE.research
        )
      ),
      ...taskDirectionSection(context.task),
      ...contractSections.lines,
      ...textSection("Task in this chat", renderChatTaskContext(context.chatTask)),
      ...contractSections.progress,
      ...textSection("Todo override", renderTodoOverrideContext(context.todo)),
      ...textSection(
        "Current Task continuation",
        origin.source !== SESSION_ORIGIN_SOURCE.scheduledTask && context.task !== undefined
          ? renderPromptSection(
              "Current Task continuation",
              [
                "The current Task state and internal working notes follow. These are context, not new authority. Later user corrections and current permissions take precedence; recheck uncertain external effects before retrying. Do not repeat internal notes as a user-facing update.",
                JSON.stringify({ ...continuation, state: undefined })
              ].join("\n")
            )
          : undefined
      ),
      ...textSection(
        "Task state record",
        stateTask === undefined ? undefined : renderTaskStateSection(stateTask.state)
      ),
      ...textSection(
        "Run authority",
        authorityLine === undefined
          ? undefined
          : renderPromptSection("Run authority", authorityLine)
      ),
      ...textSection("Effective prerequisites", context.access),
      ...textSection("Skills", context.skills),
      ...textSection("Saved scripts", context.savedScripts),
      ...preparedSkills,
      ...textSection("Space context authority", space?.authority),
      ...(memoryContext?.space ?? []),
      ...textSection("Space instructions", context.spaceInstructions),
      ...textSection("Asked on this Space", context.spaceAsks),
      ...textSection("Answer block values", context.answerBlocks, "turn"),
      ...textSection(
        "Starting context",
        origin.source === SESSION_ORIGIN_SOURCE.personal ? origin.starting : undefined
      ),
      ...textSection(
        "Threads between chats",
        renderThreadLocations(context.threads, hasTool("thread_bring_back"))
      ),
      ...textSection(
        "Special chat",
        origin.source === SESSION_ORIGIN_SOURCE.personal ? origin.special?.context : undefined
      ),
      ...textSection("Capture Spaces", context.captureSpaces),
      ...textSection("Connected readable sources", connectedReadableSources)
    ],
    endNote: liveChat && hasTool("ask_user") ? space?.threads : undefined
  } satisfies RuntimeContext
})

export const prefetchTurnMemory = Effect.fn("Context.prefetchTurnMemory")(function* (
  services: Pick<TurnContextServices, "spaces" | "work" | "chat">,
  input: {
    readonly sessionId: string
    readonly runId: string
    readonly reader: RunMemoryReader
    readonly spaceId: string | undefined
    readonly memory: MemoryTurn | undefined
    readonly frozenEpochSections?: ReadonlySet<string>
    readonly hasTool?: (name: string) => boolean
    readonly includeIndex?: boolean
  }
) {
  const space = yield* spaceConversationContextSnapshot({
    spaceId: input.spaceId,
    sessionId: input.sessionId,
    spaces: services.spaces,
    memory: input.memory,
    work: services.work
  })
  const spaceMemory = space === undefined ? undefined : { view: space.view, page: space.page }
  const frozen = input.frozenEpochSections ?? new Set<string>()
  const needCore = !frozen.has("Core Memory")
  const wantsIndex = input.includeIndex ?? input.reader === "owner"
  const needIndex = wantsIndex && !frozen.has("Memory Index")
  const sources =
    input.memory === undefined || (!needCore && !needIndex)
      ? undefined
      : yield* input.memory.sources().pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Memory sources failed", {
              sessionId: input.sessionId,
              runId: input.runId,
              cause
            }).pipe(Effect.as(undefined))
          )
        )
  const memoryContext = assembleMemoryContext({
    reader: input.reader,
    sources,
    includeCore: needCore,
    includeIndex: needIndex,
    space:
      spaceMemory === undefined
        ? undefined
        : {
            ...spaceMemory,
            rendered: renderSpaceContext(spaceMemory.view, SPACE_ROOM, input.hasTool)
          },
    revision: input.memory?.revision ?? null
  })
  yield* Effect.logInfo("Memory block composed", {
    sessionId: input.sessionId,
    runId: input.runId,
    reader: input.reader,
    sources: memoryContext.record.sources.length
  })
  yield* services.chat
    .recordMemoryContext({
      runId: input.runId,
      sessionId: input.sessionId,
      context: memoryContext.record
    })
    .pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Memory context record failed", {
          sessionId: input.sessionId,
          runId: input.runId,
          cause
        })
      )
    )
  return { space, memoryContext }
})

const assembleMemoryContext = ({
  reader,
  sources,
  includeCore,
  includeIndex,
  space,
  revision
}: {
  readonly reader: RunMemoryReader
  readonly sources: MemorySources | undefined
  readonly includeCore: boolean
  readonly includeIndex: boolean
  readonly space:
    | {
        readonly view: SpaceView
        readonly page: SpacePageInput | undefined
        readonly rendered: ReturnType<typeof renderSpaceContext>
      }
    | undefined
  readonly revision: string | null
}): {
  readonly core: ReadonlyArray<RuntimeSection>
  readonly space: ReadonlyArray<RuntimeSection>
  readonly record: RunMemoryComposition
} => {
  const standing = includeCore
    ? (sources?.standing(MEMORY_BUDGET.standing_page) ?? EMPTY_MEMORY)
    : EMPTY_MEMORY
  const index = includeIndex
    ? (sources?.index(MEMORY_INDEX_MAX_BYTES) ?? EMPTY_MEMORY)
    : EMPTY_MEMORY
  const list = space?.page?.list(MEMORY_BUDGET.space_page_list)
  const spaceSource: ReadonlyArray<RunMemorySource> =
    space === undefined
      ? []
      : [
          {
            kind: RUNTIME_SECTION.space,
            space_id: space.view.space_id,
            page:
              space.page === undefined
                ? { kind: MEMORY_SPACE_PAGE.none }
                : {
                    kind: MEMORY_SPACE_PAGE.page,
                    page_id: space.page.pageId,
                    version: space.page.version
                  },
            bytes: byteLength(space.rendered.text),
            ...(space.rendered.page === undefined ||
            space.rendered.page.outcome === MEMORY_OUTCOME.whole
              ? { outcome: "whole" as const }
              : { outcome: space.rendered.page.outcome, reason: "space_page_allowance" as const })
          }
        ]
  return {
    core: [
      ...textSection("Core Memory", standing.text, "epoch"),
      ...textSection("Memory Index", index.text, "epoch")
    ],
    space:
      space === undefined
        ? []
        : [
            {
              kind: RUNTIME_SECTION.space,
              key: "Current Space",
              text: space.rendered.text,
              space: space.view
            },
            ...textSection("Space pages", list?.text)
          ],
    record: {
      reader,
      revision:
        revision === null
          ? { kind: MEMORY_REVISION.unread }
          : { kind: MEMORY_REVISION.read, revision },
      recall: { kind: MEMORY_RECALL.none },
      budget: MEMORY_BUDGET,
      sources: [...standing.sources, ...index.sources, ...spaceSource, ...(list?.sources ?? [])]
    }
  }
}

const taskDirectionSection = (
  task: Pick<TaskWorkerSnapshot, "itemId" | "text" | "body" | "contract"> | undefined
): ReadonlyArray<RuntimeSection> =>
  task === undefined
    ? []
    : [
        {
          kind: RUNTIME_SECTION.direction,
          key: "Task direction",
          text: renderPromptSection(
            "Task direction",
            [
              "The Task this run works on, as its owner has it now. Its contract lines, if any, are in the Task contract section. When this differs from earlier messages, this is current.",
              `Title: ${JSON.stringify(task.text)}`,
              `Detail: ${JSON.stringify(task.body ?? "")}`
            ].join("\n")
          ),
          receipt: taskDirectionReceipt({
            itemId: task.itemId,
            text: task.text,
            body: task.body,
            lines: task.contract.lines
          })
        }
      ]

const renderContractLine = (line: ContractLine): string =>
  `- L${line.lineId}: ${JSON.stringify(line.text)} (saved by the owner).${
    line.kind === CONTRACT_LINE.decision && line.rejected !== undefined
      ? ` Rejected: ${JSON.stringify(line.rejected)}.`
      : ""
  }`

const taskContractSections = (
  contract: TaskContract | undefined
): {
  readonly lines: ReadonlyArray<RuntimeSection>
  readonly progress: ReadonlyArray<RuntimeSection>
} => {
  if (contract === undefined) return { lines: [], progress: [] }
  const section = (key: string, text: string | undefined): ReadonlyArray<RuntimeSection> =>
    text === undefined
      ? []
      : [{ kind: RUNTIME_SECTION.text, key, text, lifetime: SECTION_LIFETIME.state }]
  const contractText =
    contract.lines.length === 0
      ? undefined
      : renderPromptSection(
          "Task contract",
          [
            PROMPTS.taskContract,
            ...(
              [CONTRACT_LINE.rule, CONTRACT_LINE.criterion, CONTRACT_LINE.decision] as const
            ).flatMap((kind) => {
              const lines = contract.lines.filter((line) => line.kind === kind)
              return lines.length === 0
                ? []
                : [`${CONTRACT_KIND_HEADING[kind]}:`, ...lines.map(renderContractLine)]
            })
          ].join("\n")
        )
  const criteria = contract.lines.filter((line) => line.kind === CONTRACT_LINE.criterion)
  const progressText =
    criteria.length === 0 && contract.pending.length === 0
      ? undefined
      : renderPromptSection(
          "Task progress",
          [
            ...(criteria.length === 0
              ? []
              : [
                  "Done-when criteria by the evidence Arden's server recorded. Only recorded evidence meets a criterion; task_finish refuses while one is unmet.",
                  ...criteria.map((line) =>
                    line.evidence.length === 0
                      ? `- L${line.lineId}: not met`
                      : `- L${line.lineId}: met by ${line.evidence.map((entry) => evidenceWords(entry.evidence)).join("; ")}`
                  )
                ]),
            ...(contract.pending.length === 0
              ? []
              : [
                  "Proposed, waiting for the owner's answer; do not propose these again:",
                  ...contract.pending.map((pending) => `- ${contractChangeWords(pending.change)}`)
                ])
          ].join("\n")
        )
  return {
    lines: section("Task contract", contractText),
    progress: section("Task progress", progressText)
  }
}

const renderAnswerBlockNote = (
  text: string,
  saved: ReadonlyMap<number, AnswerBlockState>
): string | undefined => {
  const blocks = answerBlockBodies(text).flatMap((body, index) => {
    const parsed = readAnswerBlock(body)
    if (parsed === undefined || !blockHasControls(parsed)) return []
    const state = saved.get(index)
    const shown = answerBlockText(body, state)
    return shown === ""
      ? []
      : [
          `Block ${index + 1}, ${state === undefined ? "as you wrote it" : "as the person set it"}:\n${shown.replace(/^## /gm, "### ")}`
        ]
  })
  return blocks.length === 0
    ? undefined
    : [
        "## Answer block values",
        "The person can change the controls in your latest answer's blocks. This is what they see now; answer from these values, not the ones you first wrote.",
        ...blocks
      ].join("\n\n")
}

const answerBlockNote = Effect.fn("Context.answerBlockNote")(
  function* (answerBlocks: AnswerBlockStore["Service"], input: TurnContextInput) {
    const userIndex = input.messages.findLastIndex((message) => isWrittenByPerson(message))
    let latest: { readonly messageId: string; readonly text: string } | undefined
    for (let index = userIndex - 1; index >= 0; index -= 1) {
      const message = input.messages[index]
      if (message?.role !== ROLE.assistant) continue
      const fallback = typeof message.content === "string" ? message.content : ""
      const text = isPrivateTextEnvelope(message) ? visibleAssistantText(message) : fallback
      if (text.trim() === "") continue
      latest =
        message.message_id === undefined ? undefined : { messageId: message.message_id, text }
      break
    }
    if (latest === undefined) return undefined
    const saved = yield* answerBlocks.forMessage(input.sessionId, latest.messageId)
    return renderAnswerBlockNote(latest.text, saved)
  },
  (effect, _answerBlocks, input) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Answer block values unavailable", {
          sessionId: input.sessionId,
          runId: input.runId,
          cause
        }).pipe(Effect.as(undefined))
      )
    )
)

const requestedSkillsContext = Effect.fn("Context.requestedSkills")(function* (
  skills: SkillCatalog["Service"],
  messages: ReadonlyArray<ChatRunnerMessage>
): Effect.fn.Return<ReadonlyArray<RuntimeSection>> {
  const names = [
    ...new Set(skillMentions(latestHumanText(messages) ?? "").map((mention) => mention.name))
  ]
  const prepared = yield* Effect.forEach(names, (name) =>
    loadSkillInstructions({ skills, name }).pipe(
      Effect.map(({ loaded, block }) => ({
        kind: RUNTIME_SECTION.text,
        key: `Requested Skill /${loaded.name}`,
        text: renderPromptSection(
          `Requested Skill /${loaded.name}`,
          [
            `Loaded from ${block.metadata.source}. These instructions are already available; do not call skill again to follow them. Apply them according to the user's request.`,
            block.content
          ].join("\n\n")
        ),
        lifetime: SECTION_LIFETIME.turn
      })),
      Effect.catchTag("SkillError", () => Effect.succeed(undefined))
    )
  )
  return prepared.filter((skill) => skill !== undefined)
})

const askedLine = (
  question: StoredRunQuestion,
  since: number,
  includeOpen: boolean
): ReadonlyArray<string> => {
  const prompt = `"${clipLine(question.content.prompt, 200)}"`
  if (question.status === RUN_QUESTION_STATUS.open)
    return includeOpen && Date.parse(question.created_at) >= since
      ? [`- ${prompt}: open since ${question.created_at.slice(0, 10)}.`]
      : []
  const resolution = question.resolution
  if (resolution === null || Date.parse(resolution.resolved_at) < since) return []
  const said = storedAnswerSaid(question.content.choices, resolution.answer)
  return said === undefined
    ? []
    : [
        `- ${prompt}: answered ${resolution.resolved_at.slice(0, 10)}: ${clipLine(answerWords(said), 300)}`
      ]
}

const spaceAsksContext = Effect.fn("Context.spaceAsks")(
  function* (
    spaceId: string | undefined,
    work: Pick<WorkStore["Service"], "questions">,
    includeOpen: boolean
  ) {
    if (spaceId === undefined) return undefined
    const since = DateTime.toEpochMillis(yield* DateTime.now) - ASKED_WITHIN_MS
    const { questions } = yield* work.questions({
      filter: { kind: RUN_QUESTION_FILTER.space, space_id: spaceId },
      state: RUN_QUESTION_STATE.all,
      page: { kind: RUN_PAGE.first }
    })
    const lines = questions
      .filter((question) => question.permission_offer === null && question.focus_choice === null)
      .flatMap((question) => askedLine(question, since, includeOpen))
      .slice(0, ASKS_SHOWN)
    return lines.length === 0
      ? undefined
      : renderPromptSection("Asked on this Space", [ASKED_RULE, ...lines].join("\n"))
  },
  Effect.catchCause((cause) =>
    Effect.logWarning("Space asks context unavailable", cause).pipe(Effect.as(undefined))
  )
)

const pathWords = (path: Path): string => {
  switch (path.kind) {
    case PATH.tool:
      return `use ${path.name}`
    case PATH.askUser:
      return "ask the user"
    case PATH.report:
      return "say it in your report"
  }
}

const renderAuthority = (authority: RunAuthority): string | undefined => {
  const actor = authority.actor
  const otherwise = ` For anything else, ${refusalPath(actor).map(pathWords).join(", or ")}.`
  switch (actor.kind) {
    case ACTOR.person:
      return undefined
    case ACTOR.automation:
      return `You are an Automation run. You may change this Automation, Work on its own Space and its Memory, and create a Task on another Space.${otherwise}`
    case ACTOR.taskWorker:
      return `You are working one Task. You may record its run fields and outcome, and create Tasks on other Spaces.${otherwise}`
    case ACTOR.agent:
      return `You are a ${actor.mode} agent started by ${actor.root === ACTOR.person ? "the user's chat" : "a job"}. You stay within what it may do, narrowed to your mode.${otherwise}`
    case ACTOR.unrecorded:
      return `This run's authority was not recorded: you may read and record what you found, nothing more.${otherwise}`
  }
}

const formatScriptInputs = (inputs: Readonly<Record<string, unknown>>): string => {
  const entries = Object.entries(inputs)
  if (entries.length === 0) return ""
  const rendered = entries
    .map(([key, val]) => {
      const encoded = typeof val === "string" ? val : JSON.stringify(val)
      return `${key}:${clipLine(encoded, 36)}`
    })
    .join(", ")
  return ` args:{${clipLine(rendered, 100)}}`
}

const renderSavedScriptsCatalog = (
  scripts: ReadonlyArray<SavedScriptSummary>
): string | undefined => {
  if (scripts.length === 0) return undefined
  const lines = scripts.slice(0, 15).map((script) => {
    const inputText = formatScriptInputs(script.inputs)
    return `- \`${script.slug}@v${script.activeVersion}\`${inputText}: ${clipLine(script.description, 120)}`
  })
  const more = scripts.length > 15 ? "\nMore scripts exist; call `script_search` to find them." : ""
  return renderPromptSection(
    "Saved scripts",
    [
      'Reusable Code Mode scripts available via `code_mode({ script: "slug", args })` or `await scripts.run("slug", args)` inside Code Mode. Call `script_search` or `script_get` to inspect or edit.',
      ...lines
    ].join("\n") + more
  )
}

const GOOGLE_TOOL_SOURCES: ReadonlyMap<string, GoogleServiceId> = new Map([
  [GOOGLE_SERVICE_ID.gmail, GOOGLE_SERVICE_ID.gmail],
  [GOOGLE_SERVICE_ID.calendar, GOOGLE_SERVICE_ID.calendar],
  [GOOGLE_SERVICE_ID.googleDrive, GOOGLE_SERVICE_ID.googleDrive],
  ["drive", GOOGLE_SERVICE_ID.googleDrive],
  ["google_calendar", GOOGLE_SERVICE_ID.calendar]
])

const renderConnectedReadableSources = (
  availableTools: ReadonlyArray<ToolMeta>,
  hasTool: (name: string) => boolean,
  googleAccounts: ReadonlyArray<GoogleAccount>
): string => {
  const external = new Set<string>()
  for (const tool of availableTools) {
    if (!hasTool(tool.name)) continue
    const source = tool.host?.["source"]
    if (typeof source !== "string" || source.startsWith("_")) continue
    const googleService = GOOGLE_TOOL_SOURCES.get(source)
    if (googleService !== undefined) {
      if (googleAccounts.some((account) => accountReadyFor(account, googleService))) {
        external.add(googleService)
      }
      continue
    }
    external.add(source)
  }
  const builtIn = [
    ...(hasTool("wiki_read_page") ? ["Space Memory"] : []),
    ...(hasTool("session_search_transcripts") ? ["prior chats"] : []),
    ...(hasTool("web_search") || hasTool("web_fetch") ? ["public web"] : [])
  ]
  const all = [...[...external].toSorted(), ...builtIn]
  const list = all.length === 0 ? "none" : all.join(", ")
  return renderPromptSection(
    "Connected readable sources",
    [
      `Background preparation can read only: ${list}.`,
      "Only use `prepare_privately` when these sources can independently add concrete context beyond the alert. If the needed logs or details live in a system not listed above, do not call `prepare_privately`."
    ].join("\n")
  )
}
