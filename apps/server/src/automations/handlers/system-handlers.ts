import { Effect, Schema } from "effect"
import type { ChatMessage } from "../../chat/message.js"
import { withoutTools } from "../../execution/toolset-middleware.js"
import type { Memory } from "../../memory/service.js"
import {
  HANDLER_ITEM_KIND,
  type HandlerItemDataOf
} from "../../persistence/automations/handler-item.js"
import { AUTOMATION_EVENT_TYPE } from "@arden-hq/protocol/automations"
import {
  AutomationId,
  CHECK_IN_AUTOMATION_ID,
  EVENTS_AUTOMATION_ID,
  ITEM_EVENTS,
  MEMORY_DREAM_AUTOMATION_ID,
  SYSTEM_HANDLER
} from "../../persistence/automations/model.js"
import { OBSERVED_RUN, type AutomationQueue } from "../../persistence/automations/queue.js"
import type {
  AutomationJobLease,
  AutomationJobResult
} from "../../persistence/automations/store.js"
import type { PostStore } from "../../persistence/posts/store.js"
import type { ReaderPosition } from "../../persistence/reader-position.js"
import type { SessionListEntry, SessionStore } from "../../persistence/sessions/store.js"
import { iso } from "../../runtime/clock.js"
import { PROMPTS } from "../../prompts/catalog.js"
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
  type SystemAutomationHandler
} from "../runner.js"
import {
  makePostActionTracker,
  makeWithPostMessageTool,
  POST_MESSAGE_TOOL,
  PREPARE_PRIVATELY_TOOL,
  resolvePostItemIds,
  StoredPostMessageResultSchema,
  StoredPreparePrivatelyResultSchema,
  type PostActionLimits
} from "./post-message-tool.js"
export type { PostMessageInput } from "./post-message-tool.js"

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

const CHECK_IN_LIMITS: PostActionLimits = {
  maxPosts: CHECK_IN_MAX_POSTS,
  onePerSpace: true
}

const withPostMessageTool = makeWithPostMessageTool()
const withCheckInPostMessageTool = makeWithPostMessageTool(CHECK_IN_LIMITS)

interface PostRunnerServices {
  readonly chat: Pick<ChatMessage["Service"], "startAutomation">
  readonly queue: Pick<AutomationQueue["Service"], "prepareRunSession" | "handlerToolResults">
  readonly posts: Pick<PostStore["Service"], "post" | "enqueuePrep" | "triageContext">
  readonly awaitRun: AwaitAutomationRun
}

const isPostHandler = (
  payload: AutomationJobLease["payload"]
): payload is Extract<AutomationJobLease["payload"], { readonly handler: "events" | "check_in" }> =>
  payload.handler === SYSTEM_HANDLER.events || payload.handler === SYSTEM_HANDLER.checkIn

const makePostRunner = (
  services: PostRunnerServices,
  options: {
    readonly name: string
    readonly requireEvents: boolean
    readonly limits?: PostActionLimits
  }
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
    const recentTriage = yield* services.posts.triageContext()
    const promptParts = [
      job.payload.prompt,
      ...(recentTriage.length > 0 ? [recentTriage] : []),
      ...(rules.length > 0 ? [`${ruleHeading}\n${rules.join("\n")}`] : [])
    ]
    const observed = yield* runByRule(services, job, {
      sessionId,
      prompt: promptParts.join("\n\n"),
      name: job.payload.name
    })
    const run = { chatRunId: observed.runId, chatSessionId: sessionId }
    if (observed.status !== OBSERVED_RUN.completed)
      return jobResult.failed(observed.error, observed.result, run)
    if (observed.blocked !== null) return jobResult.blocked(observed.blocked, observed.result, run)
    const postResults = yield* services.queue.handlerToolResults({
      runId: observed.runId,
      tool: POST_MESSAGE_TOOL
    })
    const prepResults = yield* services.queue.handlerToolResults({
      runId: observed.runId,
      tool: PREPARE_PRIVATELY_TOOL
    })
    const totalCalls = postResults.length + prepResults.length
    if (totalCalls === 0) {
      return observed.noChange !== null
        ? jobResult.completed("no_change", observed.noChange, run)
        : jobResult.failed(
            "The run ended without posting, queueing preparation, or reporting no change",
            observed.result,
            run
          )
    }
    const decodedPosts = yield* Effect.forEach(postResults, (entry) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(StoredPostMessageResultSchema))(
        entry.content
      ).pipe(Effect.map((post) => ({ toolCallId: entry.toolCallId, post })))
    )
    const decodedPreps = yield* Effect.forEach(prepResults, (entry) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(StoredPreparePrivatelyResultSchema))(
        entry.content
      ).pipe(Effect.map((prep) => ({ toolCallId: entry.toolCallId, prep })))
    )
    const tracker = makePostActionTracker(options.limits)
    const attributedPosts: Array<{
      readonly toolCallId: string
      readonly post: (typeof StoredPostMessageResultSchema)["Type"]
      readonly itemIds: ReadonlyArray<string>
    }> = []
    for (const entry of decodedPosts) {
      const resolved = resolvePostItemIds(
        entry.post.item_refs,
        itemIds,
        totalCalls,
        hasNonItemEvents
      )
      if (!resolved.ok) return jobResult.failed(resolved.error, observed.result, run)
      const budgetError = tracker.checkAndRecord({
        spaceKey: entry.post.space_id ?? entry.post.space_ref ?? "main",
        itemRefs: entry.post.item_refs,
        draftRefs: entry.post.draft_refs
      })
      if (budgetError !== undefined) return jobResult.failed(budgetError, observed.result, run)
      attributedPosts.push({ ...entry, itemIds: resolved.itemIds })
    }
    const attributedPreps: Array<{
      readonly toolCallId: string
      readonly prep: (typeof StoredPreparePrivatelyResultSchema)["Type"]
      readonly itemIds: ReadonlyArray<string>
    }> = []
    for (const entry of decodedPreps) {
      const resolved = resolvePostItemIds(
        entry.prep.item_refs,
        itemIds,
        totalCalls,
        hasNonItemEvents
      )
      if (!resolved.ok) return jobResult.failed(resolved.error, observed.result, run)
      const budgetError = tracker.checkAndRecord({
        spaceKey: entry.prep.space_id ?? entry.prep.space_ref ?? "main",
        itemRefs: entry.prep.item_refs
      })
      if (budgetError !== undefined) return jobResult.failed(budgetError, observed.result, run)
      attributedPreps.push({ ...entry, itemIds: resolved.itemIds })
    }
    for (const { toolCallId, post, itemIds: postItemIds } of attributedPosts) {
      yield* services.posts.post({
        automationId: job.payload.automationId,
        attemptId: job.payload.automationRunId,
        toolCallId,
        lease: { id: job.id, token: job.token },
        runId: observed.runId,
        spaceId: post.space_id,
        spaceRef: post.space_ref,
        text: post.text,
        draftRefs: post.draft_refs,
        task: post.task,
        itemIds: postItemIds
      })
    }
    const queuedPreps: Array<string> = []
    const droppedPreps: Array<string> = []
    for (const { toolCallId, prep, itemIds: prepItemIds } of attributedPreps) {
      const queued = yield* services.posts.enqueuePrep({
        automationId: job.payload.automationId,
        attemptId: job.payload.automationRunId,
        toolCallId,
        lease: { id: job.id, token: job.token },
        runId: observed.runId,
        spaceId: prep.space_id,
        spaceRef: prep.space_ref,
        title: prep.title,
        brief: prep.brief,
        contextNote: prep.context_note,
        itemIds: prepItemIds
      })
      if (queued.prepId === null) droppedPreps.push(prep.title)
      else queuedPreps.push(prep.title)
    }
    const summaryParts = [
      ...decodedPosts.map(({ post }) => post.text),
      ...queuedPreps.map((title) => `Queued silent prep: ${title}`),
      ...droppedPreps.map((title) => `Skipped silent prep (unavailable): ${title}`)
    ]
    if (attributedPosts.length === 0 && queuedPreps.length === 0) {
      return jobResult.completed("no_change", summaryParts.join("\n\n"), run)
    }
    return jobResult.completed("finished", summaryParts.join("\n\n"), run)
  })

export const makeEventsRunner = (services: PostRunnerServices): AutomationRunner =>
  makePostRunner(services, { name: "EventsRunner", requireEvents: true })

export const makeCheckInRunner = (services: PostRunnerServices): AutomationRunner =>
  makePostRunner(services, {
    name: "CheckInRunner",
    requireEvents: false,
    limits: CHECK_IN_LIMITS
  })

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

const DREAM_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1_000
const DREAM_SESSIONS_PER_ITEM = 10
const DREAM_ITEMS_PER_RUN = 3
const DREAM_SESSION_PAGE = 100
const DREAM_SUMMARY_CHARS = 240
const DREAM_SAFETY_MARGIN_MS = 1_000

const formatDreamSessionLine = (session: SessionListEntry): string => {
  const title = session.name?.trim() || "(untitled)"
  const space = session.spaceName === undefined ? "" : ` · ${session.spaceName}`
  const archived = session.archivedAt === undefined ? "" : " · archived"
  const head = `- ${session.publicRef} · ${title}${space} · ${session.lastActivity} · ${session.messageCount} msgs${archived}`
  const summary = session.summary?.replace(/\s+/gu, " ").trim()
  if (summary === undefined || summary.length === 0) return head
  const clipped =
    summary.length > DREAM_SUMMARY_CHARS
      ? `${summary.slice(0, DREAM_SUMMARY_CHARS - 1).trimEnd()}…`
      : summary
  return `${head}\n  Summary: ${clipped}`
}

const renderDreamWindowMarkdown = (
  windowStart: string,
  windowEnd: string,
  sessions: ReadonlyArray<SessionListEntry>
): string =>
  [
    "## Consolidation window",
    `- Window: ${windowStart} to ${windowEnd} (${sessions.length} chat(s), oldest first)`,
    "- Scope: Only the chats listed below belong to this run. Inspect them with `session_read` and `session_search_transcripts`. Do not inventory older chats.",
    "",
    ...sessions.map(formatDreamSessionLine)
  ].join("\n")

const encodeDreamPending = (windowStart: string, windowEnd: string): string =>
  `${windowStart}..${windowEnd}`

const parseDreamCursor = (
  raw: string
): { readonly windowStart: string; readonly pendingEnd?: string } => {
  const sep = raw.indexOf("..")
  if (sep < 0) return { windowStart: raw }
  return { windowStart: raw.slice(0, sep), pendingEnd: raw.slice(sep + 2) }
}

export const makeMemoryDreamRunner = (
  services: ItemLoopServices & {
    readonly sessions: Pick<SessionStore["Service"], "list">
    readonly position: Pick<ReaderPosition<string>, "start" | "read" | "advance">
    readonly lookbackMs?: number
    readonly maxSessionsPerItem?: number
    readonly maxItemsPerRun?: number
  }
): AutomationRunner => {
  const lookbackMs = services.lookbackMs ?? DREAM_LOOKBACK_MS
  const maxSessionsPerItem = services.maxSessionsPerItem ?? DREAM_SESSIONS_PER_ITEM
  const maxItemsPerRun = services.maxItemsPerRun ?? DREAM_ITEMS_PER_RUN

  const collectEligible = Effect.fn("MemoryDream.collectEligible")(function* (
    windowStart: string,
    startMs: number,
    ceiling: string,
    ceilingMs: number
  ) {
    const eligible: Array<{ readonly session: SessionListEntry; readonly activityMs: number }> = []
    let cursor: { readonly at: string; readonly sessionId: string } | undefined
    while (true) {
      const page = yield* services.sessions.list({
        scope: "primary",
        sort: "activity",
        includeArchived: true,
        after: windowStart,
        before: ceiling,
        limit: DREAM_SESSION_PAGE,
        ...(cursor === undefined ? {} : { cursor })
      })
      for (const session of page) {
        if (session.originAutomationId !== undefined || session.messageCount <= 0) continue
        const activityMs = Date.parse(session.lastActivity)
        if (Number.isNaN(activityMs) || activityMs <= startMs || activityMs > ceilingMs) continue
        eligible.push({ session, activityMs })
      }
      const last = page.at(-1)
      if (last === undefined || page.length < DREAM_SESSION_PAGE) break
      cursor = { at: last.lastActivity, sessionId: last.sessionId }
    }
    eligible.sort(
      (left, right) =>
        left.activityMs - right.activityMs ||
        left.session.sessionId.localeCompare(right.session.sessionId)
    )
    return eligible
  })

  return (job) => {
    const ceilingMs = job.leasedAt - DREAM_SAFETY_MARGIN_MS
    const ceiling = iso(ceilingMs)
    let itemsPrepared = 0

    const settleWindow = (data: HandlerItemDataOf<"dream">) =>
      services.position.advance({
        expected: encodeDreamPending(data.windowStart, data.windowEnd),
        next: data.windowEnd
      })

    return runItemLoop(services, {
      label: "Memory Dream",
      kind: HANDLER_ITEM_KIND.dream,
      next: Effect.fn("MemoryDream.next")(function* () {
        if (itemsPrepared >= maxItemsPerRun) return "idle" as const
        const stored = yield* services.position.read().pipe(
          Effect.catchIf(
            (error) => error.reason === "missing",
            () => Effect.succeed(null)
          )
        )
        const parsed =
          stored === null ? { windowStart: iso(ceilingMs - lookbackMs) } : parseDreamCursor(stored)
        const { windowStart, pendingEnd } = parsed
        const startMs = Date.parse(windowStart)
        if (Number.isNaN(startMs)) return "idle" as const

        if (pendingEnd !== undefined) {
          const pendingMs = Date.parse(pendingEnd)
          if (Number.isNaN(pendingMs) || pendingMs <= startMs) return "idle" as const
          const frozenEligible = yield* collectEligible(windowStart, startMs, pendingEnd, pendingMs)
          if (frozenEligible.length === 0) {
            yield* services.position.advance({
              expected: encodeDreamPending(windowStart, pendingEnd),
              next: pendingEnd
            })
            return "advance" as const
          }
          itemsPrepared += 1
          return {
            kind: HANDLER_ITEM_KIND.dream,
            windowStart,
            windowEnd: pendingEnd,
            markdown: renderDreamWindowMarkdown(
              windowStart,
              pendingEnd,
              frozenEligible.map((entry) => entry.session)
            )
          }
        }

        if (startMs >= ceilingMs) return "idle" as const
        const eligible = yield* collectEligible(windowStart, startMs, ceiling, ceilingMs)
        if (eligible.length === 0) return "idle" as const
        let endIndex = Math.min(maxSessionsPerItem, eligible.length)
        const boundaryMs = eligible[endIndex - 1]?.activityMs
        while (endIndex < eligible.length && eligible[endIndex]?.activityMs === boundaryMs) {
          endIndex += 1
        }
        const batch = eligible.slice(0, endIndex)
        const lastBatch = batch.at(-1)
        if (lastBatch === undefined) return "idle" as const
        const windowEnd = iso(lastBatch.activityMs)
        const expected = stored === null ? yield* services.position.start(windowStart) : stored
        yield* services.position.advance({
          expected,
          next: encodeDreamPending(windowStart, windowEnd)
        })
        itemsPrepared += 1
        return {
          kind: HANDLER_ITEM_KIND.dream,
          windowStart,
          windowEnd,
          markdown: renderDreamWindowMarkdown(
            windowStart,
            windowEnd,
            batch.map((entry) => entry.session)
          )
        }
      }),
      commit: settleWindow,
      skip: (data) =>
        settleWindow(data).pipe(
          Effect.as(`the Memory Dream window ${data.windowStart} to ${data.windowEnd}`)
        ),
      summary: (item) =>
        item === undefined
          ? "memory dream: no new chats since last consolidation"
          : `memory dream: consolidated ${item.reviewed} window(s), skipped ${item.skipped}`,
      cancelled: "Memory Dream cancelled",
      incomplete: "Memory Dream consolidation incomplete"
    })(job)
  }
}

export const memoryDreamHandler: SystemAutomationHandler<"memory_dream"> = {
  spec: {
    automationId: MEMORY_DREAM_AUTOMATION_ID,
    name: "Memory Dream",
    description:
      "Reflect across recent chats nightly to consolidate cross-session rules, prune stale Memory, and prepare reusable patterns.",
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
  item: handlerItemText(HANDLER_ITEM_KIND.dream, (data) => data.markdown),
  run: (services) =>
    makeMemoryDreamRunner({
      sessions: services.sessions,
      position: services.positions.memoryDream,
      handlerItems: services.handlerItems,
      runItem: services.runItem
    })
}
