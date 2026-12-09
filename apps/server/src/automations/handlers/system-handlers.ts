import { createTool, createToolset, ToolExecutionError, type Toolset } from "@arden-hq/loop"
import { Effect, Schema } from "effect"
import type { ChatMessage } from "../../chat/message.js"
import { TOOL_DISPLAY_TITLE } from "../../execution/tool-call-presentation.js"
import { mergeToolsets, withoutTools } from "../../execution/toolset-middleware.js"
import type { Memory } from "../../memory/service.js"
import type { HandlerItemDataOf } from "../../persistence/automations/handler-item.js"
import { AUTOMATION_EVENT_TYPE } from "@arden-hq/protocol/automations"
import {
  AutomationId,
  CHECK_IN_AUTOMATION_ID,
  EVENTS_AUTOMATION_ID,
  ITEM_EVENTS,
  MEMORY_DREAM_AUTOMATION_ID,
  SYSTEM_HANDLER
} from "../../persistence/automations/model.js"
import {
  OBSERVED_RUN,
  type AutomationQueue,
  type HandlerToolName
} from "../../persistence/automations/queue.js"
import type {
  AutomationJobLease,
  AutomationJobResult
} from "../../persistence/automations/store.js"
import {
  POST_TASK_BRIEF_MAX,
  POST_TASK_TITLE_MAX,
  POST_TEXT_MAX,
  PostTaskSchema,
  PostTextSchema
} from "../../persistence/posts/model.js"
import type { PostStore } from "../../persistence/posts/store.js"
import type { ReaderPosition } from "../../persistence/reader-position.js"
import {
  connectionItemRefToken,
  connectionItemToken
} from "../../persistence/connections/item-ref.js"
import { spaceChoices } from "../../persistence/spaces/store.js"
import { PROMPTS } from "../../prompts/catalog.js"
import {
  findLeakedArdenIds,
  linkBareArdenRefs,
  proseLinkViolationMessage
} from "@arden-hq/protocol/destinations"
import { WIKI_MAINTENANCE_PREPARATION } from "../../wiki/maintenance.js"
import type { Wiki } from "../../wiki/service.js"
import {
  handlerItemText,
  jobResult,
  runByRule,
  runItemLoop,
  type AutomationRunner,
  type AwaitAutomationRun,
  type ItemLoopServices,
  type SystemAutomationHandler,
  type SystemHandlerToolServices
} from "../runner.js"

const CHAT_SUMMARIES_AUTOMATION_ID = AutomationId.make("builtin-chat-summaries")
export const MEMORY_CAPTURE_AUTOMATION_ID = AutomationId.make("builtin-memory-capture")
const WIKI_MAINTENANCE_AUTOMATION_ID = AutomationId.make("builtin-wiki-maintenance")

const DEFAULT_EVENTS_RULE =
  "Something I'd want to know about or act on. Not newsletters, receipts or routine notices."

const DEFAULT_APPROACHING_RULE =
  "A meeting, deadline or event coming up where preparing context, notes or follow-ups would help. Not solo blocks, reminders or routine holds."

const DEFAULT_CHECK_IN_CHAT_RULE =
  "A real conversation where the user left a concrete unaddressed follow-up, deadline, or decision that needs background prep. Not greetings, quick Q&A, or chats already wrapped up."

const DEFAULT_CHECK_IN_CAPTURE_RULE =
  "A quick capture with a concrete note, task, deadline, reference, or screenshot worth checking. Not empty or accidental captures."

const CHECK_IN_MAX_POSTS = 2

const TIDY_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "session_list",
  "session_read",
  "session_search_transcripts",
  "skill",
  "skill_list",
  "wiki_archive_page",
  "wiki_merge_page"
])

const POST_MESSAGE_TOOL = "post_message" satisfies HandlerToolName

const PostMessageInputSchema = Schema.Struct({
  space_ref: Schema.NonEmptyString.annotate({
    description: "The exact Space ref from space_list."
  }).pipe(Schema.optionalKey),
  text: Schema.String.check(Schema.isMaxLength(POST_TEXT_MAX))
    .annotate({
      description:
        "The message, in Markdown. Cite chats, Tasks, and external sources as clickable Markdown links ([Title](arden:...) or [Title](https://...)), never bare arden: text or raw IDs."
    })
    .pipe(Schema.decodeTo(PostTextSchema)),
  task: Schema.Struct({
    title: Schema.String.check(Schema.isMaxLength(POST_TASK_TITLE_MAX))
      .annotate({ description: "A short name for the work." })
      .pipe(Schema.decodeTo(PostTaskSchema.fields.title)),
    brief: Schema.String.check(Schema.isMaxLength(POST_TASK_BRIEF_MAX))
      .annotate({ description: "What Arden should do, and what it needs for it." })
      .pipe(Schema.decodeTo(PostTaskSchema.fields.brief))
  })
    .annotate({ description: "Work Arden can do about it." })
    .pipe(Schema.optionalKey),
  item_refs: Schema.Array(Schema.NonEmptyString)
    .annotate({
      description:
        "Exact item refs from this batch (the item=... values shown on each event) that this post is about. Include when posting separate messages for different items in a batch, or in a mixed batch with both items and upcoming calendar events (pass [] for a post about a non-item event)."
    })
    .pipe(Schema.optionalKey)
})
export type PostMessageInput = typeof PostMessageInputSchema.Type

const StoredPostMessageResultSchema = Schema.Struct({
  space_id: Schema.NonEmptyString.pipe(Schema.optionalKey),
  ...PostMessageInputSchema.fields
})

const batchItemChoices = (
  batchItems: ReadonlyArray<{ readonly itemId: string; readonly ref: string }>
): string =>
  batchItems.length === 0
    ? "This run has no batch item refs."
    : `Valid item_refs for this batch: ${batchItems.map((item) => item.ref).join(", ")}.`

const makePostMessageTool = (
  services: SystemHandlerToolServices,
  limits?: { readonly maxPosts: number; readonly onePerSpace: boolean }
) => {
  const postedSpaces = new Set<string>()
  let postedCount = 0
  return createTool({
    name: POST_MESSAGE_TOOL,
    description:
      "Post one message to the user in a Space's chat. Say what matters, why now, and what to do next in two or three sentences, with clickable links to sources. Leave space_ref out if no Space fits. Add task only for work Arden can do. In a batch covering different Spaces or topics, call post_message once per Space/topic and pass item_refs for the items each post covers.",
    parameters: Schema.toStandardSchemaV1(PostMessageInputSchema),
    metadata: {
      display_name: "Post a message",
      kind: "tool",
      action: "write",
      source: "_events",
      changes_state: false,
      concurrency_group: null,
      destructive: false,
      default_approval: "approve",
      internal_catalog: true
    },
    execute: async (input) => {
      if (limits !== undefined && postedCount >= limits.maxPosts)
        throw new ToolExecutionError(
          `This run already posted ${postedCount} messages (maximum ${limits.maxPosts}). Stop posting and finish the run.`,
          {
            preview: "Post limit reached",
            retryable: false
          }
        )
      let spaceId: string | undefined
      if (input.space_ref !== undefined) {
        const space = await Effect.runPromise(services.spaces.getByRef(input.space_ref))
        if (space === null) {
          const active = await Effect.runPromise(services.spaces.list())
          throw new ToolExecutionError(
            `Unknown or archived space_ref "${input.space_ref}". ${spaceChoices(active)} Leave space_ref out to post in Main Space.`,
            {
              preview: "Unknown Space ref",
              retryable: true
            }
          )
        }
        spaceId = space.space_id
      }
      const spaceKey = spaceId ?? "main"
      if (limits?.onePerSpace === true && postedSpaces.has(spaceKey))
        throw new ToolExecutionError(
          "This run already posted to that Space. Post at most once per Space in a run.",
          {
            preview: "Duplicate Space post",
            retryable: false
          }
        )
      if (
        input.item_refs === undefined &&
        services.batchItems.length > 0 &&
        services.hasNonItemEvents
      ) {
        throw new ToolExecutionError(
          `This batch mixes items and non-item events (such as upcoming calendar events). Pass item_refs with exact item=... refs for item posts, or item_refs: [] for a post about a non-item event. ${batchItemChoices(services.batchItems)}`,
          {
            preview: "Missing item_refs in mixed batch",
            retryable: true
          }
        )
      }
      if (input.item_refs !== undefined) {
        if (
          input.item_refs.length === 0 &&
          services.batchItems.length > 0 &&
          !services.hasNonItemEvents
        )
          throw new ToolExecutionError(
            `item_refs cannot be empty. ${batchItemChoices(services.batchItems)}`,
            {
              preview: "Empty item_refs",
              retryable: true
            }
          )
        const knownTokens = new Set(
          services.batchItems.map((item) => connectionItemToken(item.itemId))
        )
        const unknown = input.item_refs.filter((ref) => {
          const token = connectionItemRefToken(ref)
          return token === undefined || !knownTokens.has(token)
        })
        if (unknown.length > 0)
          throw new ToolExecutionError(
            `Unknown item_refs: ${unknown.map((ref) => JSON.stringify(ref)).join(", ")}. ${batchItemChoices(services.batchItems)}`,
            {
              preview: "Unknown item ref",
              retryable: true
            }
          )
      }
      const text = linkBareArdenRefs(input.text, () => undefined)
      const textLeaked = findLeakedArdenIds(text)
      if (textLeaked.length > 0)
        throw new ToolExecutionError(proseLinkViolationMessage(textLeaked), {
          preview: "Raw internal ID in message",
          retryable: false
        })
      if (text.length > POST_TEXT_MAX)
        throw new ToolExecutionError(
          `Message is ${text.length} characters after formatting links, which exceeds the ${POST_TEXT_MAX}-character limit. Shorten the message and retry.`,
          {
            preview: "Message too long after linking",
            retryable: false
          }
        )
      let task = input.task
      if (task !== undefined) {
        const titleLeaked = findLeakedArdenIds(task.title)
        if (titleLeaked.length > 0)
          throw new ToolExecutionError(proseLinkViolationMessage(titleLeaked), {
            preview: "Raw internal ID in task title",
            retryable: false
          })
        const brief = linkBareArdenRefs(task.brief, () => undefined)
        const briefLeaked = findLeakedArdenIds(brief)
        if (briefLeaked.length > 0)
          throw new ToolExecutionError(proseLinkViolationMessage(briefLeaked), {
            preview: "Raw internal ID in task brief",
            retryable: false
          })
        if (brief.length > POST_TASK_BRIEF_MAX)
          throw new ToolExecutionError(
            `Task brief is ${brief.length} characters after formatting links, which exceeds the ${POST_TASK_BRIEF_MAX}-character limit. Shorten the brief and retry.`,
            {
              preview: "Task brief too long after linking",
              retryable: false
            }
          )
        if (brief !== task.brief) task = { ...task, brief }
      }
      const normalized = {
        ...input,
        ...(spaceId === undefined ? {} : { space_id: spaceId }),
        text,
        ...(task === undefined ? {} : { task })
      }
      postedCount += 1
      postedSpaces.add(spaceKey)
      return {
        result: JSON.stringify(normalized),
        preview: "Message ready",
        data: { post: normalized }
      }
    }
  })
}

const makeWithPostMessageTool =
  (limits?: { readonly maxPosts: number; readonly onePerSpace: boolean }) =>
  (base: Toolset, services: SystemHandlerToolServices): Toolset => {
    const bindPostToolset = createToolset([makePostMessageTool(services, limits)], {
      toJsonSchema: (schema: Schema.Constraint): Record<string, unknown> =>
        Schema.toJsonSchemaDocument(schema).schema,
      displayTitle: TOOL_DISPLAY_TITLE
    })
    return mergeToolsets(base, {
      toolset: bindPostToolset(undefined),
      names: new Set([POST_MESSAGE_TOOL])
    })
  }

const withPostMessageTool = makeWithPostMessageTool()
const withCheckInPostMessageTool = makeWithPostMessageTool({
  maxPosts: CHECK_IN_MAX_POSTS,
  onePerSpace: true
})

type PostItemResolution =
  | { readonly ok: true; readonly itemIds: ReadonlyArray<string> }
  | { readonly ok: false; readonly error: string }

const resolvePostItemIds = (
  itemRefs: ReadonlyArray<string> | undefined,
  batchItemIds: ReadonlyArray<string>,
  postCount: number,
  hasNonItemEvents: boolean
): PostItemResolution => {
  if (itemRefs !== undefined) {
    if (itemRefs.length === 0)
      return batchItemIds.length === 0 || hasNonItemEvents
        ? { ok: true, itemIds: [] }
        : { ok: false, error: "post_message received an empty item_refs list" }
    const byToken = new Map(batchItemIds.map((id) => [connectionItemToken(id), id]))
    const matched = new Set<string>()
    const unknown: Array<string> = []
    for (const ref of itemRefs) {
      const token = connectionItemRefToken(ref)
      const itemId = token === undefined ? undefined : byToken.get(token)
      if (itemId === undefined) unknown.push(ref)
      else matched.add(itemId)
    }
    if (unknown.length > 0)
      return {
        ok: false,
        error: `post_message referenced unknown item_refs: ${unknown.join(", ")}`
      }
    return { ok: true, itemIds: [...matched] }
  }
  if (batchItemIds.length === 0) return { ok: true, itemIds: [] }
  if (hasNonItemEvents) {
    return {
      ok: false,
      error:
        "In a mixed batch with both items and non-item events, each post_message call must pass item_refs (exact item refs, or [] for a non-item event)"
    }
  }
  if (postCount > 1) {
    return {
      ok: false,
      error: "Multiple post_message calls in one run must each include item_refs from the batch"
    }
  }
  return { ok: true, itemIds: batchItemIds }
}

interface PostRunnerServices {
  readonly chat: Pick<ChatMessage["Service"], "startAutomation">
  readonly queue: Pick<AutomationQueue["Service"], "prepareRunSession" | "handlerToolResults">
  readonly posts: Pick<PostStore["Service"], "post">
  readonly awaitRun: AwaitAutomationRun
}

const isPostHandler = (
  payload: AutomationJobLease["payload"]
): payload is Extract<AutomationJobLease["payload"], { readonly handler: "events" | "check_in" }> =>
  payload.handler === SYSTEM_HANDLER.events || payload.handler === SYSTEM_HANDLER.checkIn

const makePostRunner = (
  services: PostRunnerServices,
  options: { readonly name: string; readonly requireEvents: boolean }
): AutomationRunner =>
  Effect.fn(options.name)(function* (job) {
    const itemIds = isPostHandler(job.payload) ? job.payload.itemIds : []
    const eventCount = isPostHandler(job.payload) ? job.payload.eventCount : 0
    if (options.requireEvents && itemIds.length === 0 && eventCount === 0)
      return jobResult.withoutRun("no_input", "Nothing arrived to check")
    const hasNonItemEvents = eventCount > itemIds.length
    const sessionId =
      job.payload.chatRun?.sessionId ?? (yield* services.queue.prepareRunSession(job))
    const rules = isPostHandler(job.payload) ? job.payload.rules : []
    const ruleHeading =
      job.payload.handler === SYSTEM_HANDLER.checkIn ? "## Trigger rule" : "## The user's rule"
    const observed = yield* runByRule(services, job, {
      sessionId,
      prompt:
        rules.length === 0
          ? job.payload.prompt
          : `${job.payload.prompt}\n\n${ruleHeading}\n${rules.join("\n")}`,
      name: job.payload.name
    })
    const run = { chatRunId: observed.runId, chatSessionId: sessionId }
    if (observed.status !== OBSERVED_RUN.completed)
      return jobResult.failed(observed.error, observed.result, run)
    if (observed.blocked !== null) return jobResult.blocked(observed.blocked, observed.result, run)
    const results = yield* services.queue.handlerToolResults({
      runId: observed.runId,
      tool: POST_MESSAGE_TOOL
    })
    if (results.length === 0) {
      return observed.noChange !== null
        ? jobResult.completed("no_change", observed.noChange, run)
        : jobResult.failed(
            "The run ended without posting a message or reporting no change",
            observed.result,
            run
          )
    }
    const decoded = yield* Effect.forEach(results, (entry) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(StoredPostMessageResultSchema))(
        entry.content
      ).pipe(Effect.map((post) => ({ toolCallId: entry.toolCallId, post })))
    )
    const attributed: Array<{
      readonly toolCallId: string
      readonly post: (typeof StoredPostMessageResultSchema)["Type"]
      readonly itemIds: ReadonlyArray<string>
    }> = []
    for (const entry of decoded) {
      const resolved = resolvePostItemIds(
        entry.post.item_refs,
        itemIds,
        decoded.length,
        hasNonItemEvents
      )
      if (!resolved.ok) return jobResult.failed(resolved.error, observed.result, run)
      attributed.push({ ...entry, itemIds: resolved.itemIds })
    }
    for (const { toolCallId, post, itemIds: postItemIds } of attributed) {
      yield* services.posts.post({
        automationId: job.payload.automationId,
        attemptId: job.payload.automationRunId,
        toolCallId,
        lease: { id: job.id, token: job.token },
        runId: observed.runId,
        spaceId: post.space_id,
        spaceRef: post.space_ref,
        text: post.text,
        task: post.task,
        itemIds: postItemIds
      })
    }
    return jobResult.completed("finished", decoded.map(({ post }) => post.text).join("\n\n"), run)
  })

export const makeEventsRunner = (services: PostRunnerServices): AutomationRunner =>
  makePostRunner(services, { name: "EventsRunner", requireEvents: true })

export const makeCheckInRunner = (services: PostRunnerServices): AutomationRunner =>
  makePostRunner(services, { name: "CheckInRunner", requireEvents: false })

export const eventsHandler: SystemAutomationHandler<"events"> = {
  spec: {
    automationId: EVENTS_AUTOMATION_ID,
    name: "Events",
    description:
      "Post in the right Space when an email, notification, calendar change or upcoming event matters to you.",
    prompt: PROMPTS.events,
    handler: "events",
    triggers: [
      ...ITEM_EVENTS.map((event_type) => ({
        type: "event" as const,
        event_type,
        run_only_if: { kind: "sentence" as const, sentence: DEFAULT_EVENTS_RULE },
        condition: { kind: "none" as const }
      })),
      {
        type: "event" as const,
        event_type: AUTOMATION_EVENT_TYPE.event_approaching,
        lead: { kind: "default" as const },
        run_only_if: { kind: "sentence" as const, sentence: DEFAULT_APPROACHING_RULE },
        condition: { kind: "none" as const }
      }
    ],
    enabled: true,
    cooldownMinutes: 2,
    toolScope: "read_only",
    contextMode: "fresh",
    chatSession: true,
    manualRun: false,
    promptEdit: "fixed",
    triggerScope: "item_events",
    rearmOnSeed: false
  },
  tools: withPostMessageTool,
  run: (services) =>
    makeEventsRunner({
      chat: services.chat,
      queue: services.queue,
      posts: services.posts,
      awaitRun: services.awaitRun
    })
}

export const checkInHandler: SystemAutomationHandler<"check_in"> = {
  spec: {
    automationId: CHECK_IN_AUTOMATION_ID,
    name: "Check-in",
    description:
      "Check your Spaces daily and after real chats or Memory edits, and post when something concrete is worth moving.",
    prompt: PROMPTS.checkIn,
    handler: "check_in",
    triggers: [
      { type: "time", schedule: { kind: "daily", at: "09:00", days: "daily" } },
      {
        type: "event",
        event_type: AUTOMATION_EVENT_TYPE.chat_quiet,
        run_only_if: { kind: "sentence", sentence: DEFAULT_CHECK_IN_CHAT_RULE },
        condition: {
          kind: "old",
          condition: {
            kind: "compare",
            field: "chat.your_messages",
            op: "gte",
            value: 1
          }
        }
      },
      {
        type: "event",
        event_type: AUTOMATION_EVENT_TYPE.wiki_changed,
        run_only_if: { kind: "any_event" },
        condition: {
          kind: "old",
          condition: {
            kind: "compare",
            field: "change.source",
            op: "eq",
            value: "user"
          }
        }
      },
      {
        type: "event",
        event_type: AUTOMATION_EVENT_TYPE.capture_arrived,
        run_only_if: { kind: "sentence", sentence: DEFAULT_CHECK_IN_CAPTURE_RULE },
        condition: { kind: "none" }
      }
    ],
    enabled: true,
    cooldownMinutes: 240,
    toolScope: "read_only",
    contextMode: "fresh",
    chatSession: true,
    manualRun: true,
    promptEdit: "fixed",
    triggerScope: "any",
    rearmOnSeed: false
  },
  tools: withCheckInPostMessageTool,
  run: (services) =>
    makeCheckInRunner({
      chat: services.chat,
      queue: services.queue,
      posts: services.posts,
      awaitRun: services.awaitRun
    })
}

const currentSummaryText = (
  summary: {
    readonly title: string
    readonly summary: string
    readonly topics: ReadonlyArray<string>
  } | null
): string =>
  summary === null
    ? "## Current summary\nNone yet: this chat has not been summarized."
    : [
        "## Current summary",
        `Title: ${summary.title}`,
        `Summary: ${summary.summary}`,
        `Topics: ${summary.topics.join("; ") || "none"}`
      ].join("\n")

export const chatSummariesHandler: SystemAutomationHandler<"chat_summaries"> = {
  spec: {
    automationId: CHAT_SUMMARIES_AUTOMATION_ID,
    name: "Chat summaries",
    description: "Keep a short summary of each chat, so Arden can link back to it later.",
    prompt: PROMPTS.chatSummary,
    handler: "chat_summaries",
    triggers: [
      {
        type: "event",
        event_type: "chat.quiet",
        run_only_if: { kind: "any_event" },
        condition: {
          kind: "old",
          condition: { kind: "compare", field: "chat.your_messages", op: "gte", value: 1 }
        }
      },
      { type: "count", every_n: 25 }
    ],
    enabled: true,
    cooldownMinutes: null,
    toolScope: "chat_summary",
    contextMode: "fork",
    chatSession: false,
    manualRun: false,
    promptEdit: "owner",
    triggerScope: "any",
    rearmOnSeed: false
  },
  run: (services) =>
    Effect.fn("ChatSummariesRunner")(function* (
      job: AutomationJobLease
    ): Effect.fn.Return<AutomationJobResult, Error> {
      const fork = yield* services.queue.prepareForkSession(job)
      if (fork === null) return jobResult.withoutRun("no_input", "No chat to summarize")
      const sessionId = fork.sessionId
      const current = yield* services.summaries.chat(fork.sourceSessionId)
      const observed = yield* runByRule(services, job, {
        sessionId,
        prompt: `${job.payload.prompt}\n\n${currentSummaryText(current)}`,
        name: job.payload.name
      })
      const run = { chatRunId: observed.runId, chatSessionId: sessionId }
      if (observed.status !== OBSERVED_RUN.completed)
        return jobResult.failed(observed.error, observed.result, run)
      const saved = yield* services.summaries.chat(fork.sourceSessionId)
      return saved?.runId === observed.runId
        ? jobResult.completed("finished", "Chat summary saved", run)
        : jobResult.completed("no_change", "No new summary saved for this chat", run)
    })
}

const makeMemoryCaptureRunner =
  (
    services: ItemLoopServices & {
      readonly memory: Pick<
        Memory["Service"],
        "nextCaptureBatch" | "completeCaptureBatch" | "skipCaptureBatch"
      >
    }
  ): AutomationRunner =>
  (job) => {
    let retried = false
    return runItemLoop(services, {
      label: "Memory Capture",
      kind: "memory",
      next: Effect.fn("MemoryCapture.next")(function* () {
        let batch = yield* services.memory.nextCaptureBatch(false)
        if (batch === null && !retried) {
          retried = true
          batch = yield* services.memory.nextCaptureBatch(true)
        }
        return batch === null ? ("idle" as const) : { kind: "memory" as const, batch }
      }),
      commit: (data) => services.memory.completeCaptureBatch(data.batch),
      skip: (data) =>
        services.memory
          .skipCaptureBatch(data.batch)
          .pipe(
            Effect.as(
              `a batch of chat ${data.batch.identity.sessionId} (kept unread and tried again after a day)`
            )
          ),
      summary: (item) =>
        `memory capture: reviewed ${item?.reviewed ?? 0} batch(es), skipped ${item?.skipped ?? 0}`,
      cancelled: "Memory capture cancelled",
      incomplete: "Memory Capture review deferred"
    })(job)
  }

export const memoryCaptureHandler: SystemAutomationHandler<"memory_capture"> = {
  spec: {
    automationId: MEMORY_CAPTURE_AUTOMATION_ID,
    name: "Memory Capture",
    description: "Update the Markdown Wiki from recent chat evidence.",
    prompt: PROMPTS.memoryCapture,
    handler: "memory_capture",
    triggers: [
      { type: "idle", idle_minutes: 45 },
      { type: "count", every_n: 25 },
      { type: "time", schedule: { kind: "daily", at: "02:30", days: "daily" } }
    ],
    enabled: true,
    cooldownMinutes: 30,
    toolScope: "memory_capture",
    contextMode: "fresh",
    chatSession: true,
    manualRun: true,
    promptEdit: "owner",
    triggerScope: "any",
    rearmOnSeed: true
  },
  item: handlerItemText("memory", (data) => data.batch.markdown),
  tools: (base) => withoutTools(base, TIDY_ONLY_TOOLS),
  run: (services) =>
    makeMemoryCaptureRunner({
      memory: services.memory,
      handlerItems: services.handlerItems,
      runItem: services.runItem
    })
}

const makeWikiMaintenanceRunner = (
  services: ItemLoopServices & {
    readonly wiki: Pick<Wiki["Service"], "prepareMaintenance">
    readonly position: ReaderPosition<string | null>
    readonly hygienePosition: ReaderPosition<string | null>
  }
): AutomationRunner => {
  const advanceHead = (data: HandlerItemDataOf<"wiki">) =>
    services.position.advance({ expected: data.processedHead, next: data.sourceHead })
  const commitItem = Effect.fn("WikiMaintenance.commit")(function* (
    data: HandlerItemDataOf<"wiki">
  ) {
    yield* advanceHead(data)
    if (data.hygieneFingerprint !== undefined) {
      const current = yield* services.hygienePosition.start(null)
      if (current !== data.hygieneFingerprint) {
        yield* services.hygienePosition.advance({
          expected: current,
          next: data.hygieneFingerprint
        })
      }
    }
  })
  return (job) => {
    let sweepDone = false
    let hygieneReviewed = false
    return runItemLoop(services, {
      label: "Wiki Maintenance",
      kind: "wiki",
      next: Effect.fn("WikiMaintenance.next")(function* () {
        const processedHead = yield* services.position.read()
        const lastHygieneFingerprint = yield* services.hygienePosition.start(null)
        const prepared = yield* services.wiki.prepareMaintenance({
          processedHead,
          sweepRetention: !sweepDone,
          includeHygiene: !hygieneReviewed,
          lastHygieneFingerprint
        })
        sweepDone = true
        if (prepared.kind === WIKI_MAINTENANCE_PREPARATION.idle) {
          if (prepared.hygieneFingerprint === null && lastHygieneFingerprint !== null) {
            yield* services.hygienePosition.advance({
              expected: lastHygieneFingerprint,
              next: null
            })
          }
          return "idle" as const
        }
        if (prepared.kind === WIKI_MAINTENANCE_PREPARATION.advance) {
          yield* services.position.advance({ expected: processedHead, next: prepared.sourceHead })
          return "advance" as const
        }
        if (prepared.hygieneFingerprint !== undefined) hygieneReviewed = true
        return {
          kind: "wiki" as const,
          processedHead,
          sourceHead: prepared.sourceHead,
          markdown: prepared.markdown,
          ...(prepared.hygieneFingerprint === undefined
            ? {}
            : { hygieneFingerprint: prepared.hygieneFingerprint })
        }
      }),
      commit: commitItem,
      skip: (data) =>
        advanceHead(data).pipe(Effect.as(`the Wiki changes up to ${data.sourceHead.slice(0, 12)}`)),
      summary: (item) =>
        item === undefined
          ? "wiki maintenance: idle"
          : `wiki maintenance: reviewed ${item.reviewed}, skipped ${item.skipped}`,
      cancelled: "Wiki maintenance cancelled",
      incomplete: "Wiki Maintenance review incomplete"
    })(job)
  }
}

export const wikiMaintenanceHandler: SystemAutomationHandler<"wiki_maintenance"> = {
  spec: {
    automationId: WIKI_MAINTENANCE_AUTOMATION_ID,
    name: "Wiki Maintenance",
    description:
      "Reconcile cross-page Wiki consistency, compact duplicate records, and resolve whole-wiki hygiene issues.",
    prompt: PROMPTS.wikiMaintenance,
    handler: "wiki_maintenance",
    triggers: [
      {
        type: "event",
        event_type: "wiki.changed",
        run_only_if: { kind: "any_event" },
        condition: { kind: "none" }
      },
      { type: "time", schedule: { kind: "daily", at: "03:30", days: "daily" } }
    ],
    enabled: true,
    cooldownMinutes: 360,
    toolScope: "memory_capture",
    contextMode: "fresh",
    chatSession: true,
    manualRun: true,
    promptEdit: "owner",
    triggerScope: "any",
    rearmOnSeed: false
  },
  item: handlerItemText("wiki", (data) => data.markdown),
  run: (services) =>
    makeWikiMaintenanceRunner({
      wiki: services.wiki,
      position: services.positions.maintenance,
      hygienePosition: services.positions.maintenanceHygiene,
      handlerItems: services.handlerItems,
      runItem: services.runItem
    })
}

export const memoryDreamHandler: SystemAutomationHandler<"memory_dream"> = {
  spec: {
    automationId: MEMORY_DREAM_AUTOMATION_ID,
    name: "Memory Dream",
    description:
      "Reflect across recent chats during idle time to consolidate cross-session rules, prune stale Memory, and distill reusable Skills.",
    prompt: PROMPTS.memoryDream,
    handler: "memory_dream",
    triggers: [{ type: "time", schedule: { kind: "daily", at: "04:00", days: "daily" } }],
    enabled: true,
    cooldownMinutes: 360,
    toolScope: "memory_capture",
    contextMode: "fresh",
    chatSession: true,
    manualRun: true,
    promptEdit: "owner",
    triggerScope: "any",
    rearmOnSeed: false
  },
  run: (services) =>
    Effect.fn("MemoryDreamRunner")(function* (
      job: AutomationJobLease
    ): Effect.fn.Return<AutomationJobResult, Error> {
      const sessionId =
        job.payload.chatRun?.sessionId ?? (yield* services.queue.prepareRunSession(job))
      const observed = yield* runByRule(services, job, {
        sessionId,
        prompt: job.payload.prompt,
        name: job.payload.name
      })
      const run = { chatRunId: observed.runId, chatSessionId: sessionId }
      if (observed.status !== OBSERVED_RUN.completed)
        return jobResult.failed(observed.error, observed.result, run)
      if (observed.blocked !== null)
        return jobResult.blocked(observed.blocked, observed.result, run)
      if (observed.noChange !== null)
        return jobResult.completed("no_change", observed.noChange, run)
      return jobResult.completed(
        observed.wrote ? "finished" : "no_change",
        observed.result ?? "Memory Dream consolidation complete",
        run
      )
    })
}
