import {
  APP_EVENT,
  AUTOMATION_CONDITION,
  AUTOMATION_EVENT_TYPE,
  AUTOMATION_EVENTS,
  CONDITION_OPERATOR,
  TRIGGER_STATE,
  type AutomationComparisonCondition,
  type AutomationCondition,
  type AutomationEventCatalogEntry,
  type AutomationEventDefinition,
  type AutomationEventType,
  type EventAutomationTrigger,
  type McpEventSelector
} from "@arden-hq/protocol/automations"
import { isSpaceTaskEventType } from "@arden-hq/protocol/effect/spaces/work"
import { MCP_CONNECTION_STATUS } from "@arden-hq/protocol/mcp"
import { GLOBAL_EVENT_ACCOUNT, isConnectionEventType } from "@arden-hq/protocol/signals"
import { SERVER_EVENT_TYPE, type JsonValue } from "@arden-hq/protocol"
import type { SpaceTaskEventType } from "@arden-hq/protocol/spaces/work"
import { sha256Hex } from "@arden-hq/std/hash"
import { engineOrderedJson, sameJson } from "@arden-hq/std/json"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { clipLine } from "@arden-hq/std/text"
import { type Cause, Effect } from "effect"
import type { GoogleConnectionError } from "../google/errors.js"
import type { GoogleConnections } from "../google/service.js"
import { McpEvents, type McpEventSubscription } from "../mcp/events/subscriptions.js"
import type { McpEventOccurrence } from "../mcp/events/wire.js"
import type { McpConnections } from "../mcp/service.js"
import { causedChainDepth, wakeChainDepth } from "../persistence/automations/chain-depth.js"
import {
  ASK_REF_KIND,
  type AskFeedRow,
  type AskRef,
  type AutomationTriggerEvent,
  type EndedAutomationRun,
  type EventChat,
  type JournalReads,
  type JournalRecord,
  type QuietChat,
  type RaisedEvent,
  type TaskFeedRow
} from "../persistence/automations/model.js"
import type { AutomationStoreError } from "../persistence/automations/store.js"
import { AutomationTriggers } from "../persistence/automations/triggers.js"
import {
  effectiveSwitchEnabled,
  type SignalSwitchStore
} from "../persistence/connections/switches.js"
import { isUserAutomationPurpose } from "../persistence/job-classification.js"
import {
  INTERNAL_LIFECYCLE_EVENT,
  type CaptureArrivedEvent
} from "../persistence/sessions/internal-events.js"
import type { SignalAvailabilityContext } from "../signals/adapter.js"
import type { SignalsService } from "../signals/control.js"
import type { WikiCommitSource } from "../wiki/origin.js"
import { Wiki } from "../wiki/service.js"
import { SCRIPT_EVENT_ACCESS } from "../persistence/scripts/event-access.js"
import { calendarEndedEventProducer, calendarEventProducer } from "./producers/calendar.js"
import { signalItemEventProducers } from "./producers/connection-item.js"

export type AutomationEventProducerServices =
  | AutomationTriggers
  | GoogleConnections
  | McpEvents
  | SignalSwitchStore
  | Wiki

type ProducerPoll<R> = Effect.Effect<unknown, Cause.YieldableError, R>

type AutomationEventSource<R> =
  | { readonly kind: "always"; readonly poll: ProducerPoll<R> }
  | {
      readonly kind: "on_demand"
      readonly poll: (triggers: ReadonlyArray<EventAutomationTrigger>) => ProducerPoll<R>
    }
  | {
      readonly kind: "live"
      readonly follow: (
        triggers: ReadonlyArray<EventAutomationTrigger>
      ) => Effect.Effect<ReadonlyArray<string>, Cause.YieldableError, R>
    }
  | { readonly kind: "feed" }

export interface AutomationEventProducer<
  T extends AutomationEventType = AutomationEventType,
  R extends AutomationEventProducerServices = AutomationEventProducerServices
> {
  readonly eventType: T
  readonly available?: (context: SignalAvailabilityContext) => boolean
  readonly accepts?: (trigger: EventAutomationTrigger, event: AutomationTriggerEvent) => boolean
  readonly source: AutomationEventSource<R>
  readonly fromJournal?: (
    record: JournalRecord,
    read: JournalReads
  ) => Effect.Effect<ReadonlyArray<RaisedEvent>, AutomationStoreError>
  readonly failureMessage: string
}

type EventContext = Readonly<Record<string, JsonValue>>

const isJsonArray = (value: JsonValue): value is ReadonlyArray<JsonValue> => Array.isArray(value)

const objectValue = (value: JsonValue): Readonly<Record<string, JsonValue>> | null =>
  typeof value === "object" && value !== null && !isJsonArray(value) ? value : null

const readField = (context: EventContext, path: string): JsonValue | undefined => {
  let value: JsonValue = context
  for (const part of path.split(".")) {
    const object = objectValue(value)
    const next = object === null || !Object.hasOwn(object, part) ? undefined : object[part]
    if (next === undefined) return undefined
    value = next
  }
  return value
}

const conditionIssue = (
  entry: AutomationEventDefinition,
  condition: AutomationCondition
): string | null => {
  switch (condition.kind) {
    case AUTOMATION_CONDITION.and:
    case AUTOMATION_CONDITION.or: {
      for (const child of condition.conditions) {
        const issue = conditionIssue(entry, child)
        if (issue !== null) return issue
      }
      return null
    }
    case AUTOMATION_CONDITION.not:
      return conditionIssue(entry, condition.condition)
    case AUTOMATION_CONDITION.compare: {
      const field = entry.fields.find((candidate) => candidate.field === condition.field)
      if (field === undefined)
        return `Unknown ${entry.event_type} condition field: ${condition.field}`
      if (!field.operators.some((operator) => operator === condition.op)) {
        return `Operator ${condition.op} is not valid for ${condition.field}`
      }
      return null
    }
  }
}

const contains = (container: JsonValue, value: JsonValue): boolean => {
  if (typeof container === "string" && typeof value === "string") {
    return container.toLocaleLowerCase().includes(value.toLocaleLowerCase())
  }
  return (
    Array.isArray(container) &&
    container.some(
      (candidate) =>
        sameJson(candidate, value) ||
        (typeof candidate === "string" &&
          typeof value === "string" &&
          candidate.toLocaleLowerCase().includes(value.toLocaleLowerCase()))
    )
  )
}

const compare = (
  actual: JsonValue | undefined,
  condition: AutomationComparisonCondition
): boolean => {
  if (condition.op === CONDITION_OPERATOR.exists) return actual !== undefined && actual !== null
  if (actual === undefined) return false
  if (condition.op === CONDITION_OPERATOR.in)
    return condition.value.some((candidate) => sameJson(actual, candidate))
  const expected = condition.value
  switch (condition.op) {
    case CONDITION_OPERATOR.eq:
      return sameJson(actual, expected)
    case CONDITION_OPERATOR.ne:
      return !sameJson(actual, expected)
    case CONDITION_OPERATOR.gt:
      return typeof actual === "number" && typeof expected === "number" && actual > expected
    case CONDITION_OPERATOR.gte:
      return typeof actual === "number" && typeof expected === "number" && actual >= expected
    case CONDITION_OPERATOR.lt:
      return typeof actual === "number" && typeof expected === "number" && actual < expected
    case CONDITION_OPERATOR.lte:
      return typeof actual === "number" && typeof expected === "number" && actual <= expected
    case CONDITION_OPERATOR.contains:
      return contains(actual, expected)
    case CONDITION_OPERATOR.starts_with:
      return (
        typeof actual === "string" &&
        typeof expected === "string" &&
        actual.toLocaleLowerCase().startsWith(expected.toLocaleLowerCase())
      )
    case CONDITION_OPERATOR.ends_with:
      return (
        typeof actual === "string" &&
        typeof expected === "string" &&
        actual.toLocaleLowerCase().endsWith(expected.toLocaleLowerCase())
      )
  }
}

const conditionMatches = (condition: AutomationCondition, context: EventContext): boolean => {
  switch (condition.kind) {
    case AUTOMATION_CONDITION.and:
      return condition.conditions.every((child) => conditionMatches(child, context))
    case AUTOMATION_CONDITION.or:
      return condition.conditions.some((child) => conditionMatches(child, context))
    case AUTOMATION_CONDITION.not:
      return !conditionMatches(condition.condition, context)
    case AUTOMATION_CONDITION.compare:
      return compare(readField(context, condition.field), condition)
  }
}

const ASK_OPEN_FOR_MS = 60_000
const askOpened = ({ event }: JournalRecord): AskRef | undefined => {
  if (event.type === INTERNAL_LIFECYCLE_EVENT.approvalWaiting)
    return { kind: ASK_REF_KIND.card, runId: event.run_id, toolCallId: event.tool_call_id }
  if (event.type === SERVER_EVENT_TYPE.questionChanged)
    return { kind: ASK_REF_KIND.question, questionId: event.question_id }
  return undefined
}

const askWaitingEvent = (row: AskFeedRow): AutomationTriggerEvent => ({
  eventType: "ask.waiting",
  eventKey: row.key,
  producedBy: row.producedBy ?? null,
  chainDepth: row.chainDepth,
  context: {
    ask: {
      kind: row.kind,
      text: clipLine(row.text, 500),
      ...(row.detail === undefined ? {} : { detail: clipLine(row.detail, 500) }),
      ...(row.toolName === undefined ? {} : { tool: row.toolName }),
      asked_at: row.askedAt,
      automation: row.automationName ?? "",
      ...(row.chat === undefined
        ? {}
        : {
            session_id: row.chat.sessionId,
            session_ref: row.chat.publicRef,
            chat: row.chat.name ?? "",
            space: row.chat.spaceName ?? ""
          })
    }
  }
})

export const automationRunEndedEvent = (
  run: EndedAutomationRun
): AutomationTriggerEvent | undefined => ({
  eventType: isUserAutomationPurpose(run.purpose)
    ? "automation.run_ended"
    : "automation.system_run_ended",
  eventKey: String(run.attemptId),
  producedBy: run.automationId,
  chainDepth: causedChainDepth(run.automationId, wakeChainDepth(run.wokenBy)),
  context: {
    run: {
      automation: run.name,
      automation_ref: run.automationRef,
      outcome: run.outcome,
      attempt_id: run.attemptId,
      report: clipLine(run.text, 1_000),
      ...(run.chat === undefined
        ? {}
        : { session_id: run.chat.sessionId, session_ref: run.chat.publicRef })
    }
  }
})

const captureArrivedEvent = (
  capture: CaptureArrivedEvent,
  chat: EventChat
): AutomationTriggerEvent => ({
  eventType: "capture.arrived",
  eventKey: capture.client_id,
  producedBy: null,
  chainDepth: 0,
  context: {
    capture: {
      via: capture.via,
      note: clipLine(capture.note, 500),
      screenshot: capture.screenshot,
      session_id: chat.sessionId,
      session_ref: chat.publicRef,
      chat: chat.name ?? "",
      space: chat.spaceName ?? ""
    }
  }
})

export const chatQuietEvent = (chat: QuietChat): AutomationTriggerEvent | undefined => {
  const [last] = chat.messages
  if (last === undefined) return undefined
  const yours: string[] = []
  let first = last
  for (const message of chat.messages) {
    if (Date.parse(first.createdAt) - Date.parse(message.createdAt) >= 10 * 60_000) break
    if (message.role === ROLE.user) yours.unshift(message.text)
    first = message
  }
  return {
    eventType: "chat.quiet",
    eventKey: `${chat.sessionId}:${last.seq}`,
    producedBy: null,
    chainDepth: 0,
    context: {
      chat: {
        session_id: chat.sessionId,
        session_ref: chat.publicRef,
        name: chat.name ?? "",
        space: chat.spaceName ?? "",
        your_messages: yours.length,
        from_sequence: first.seq,
        through_sequence: last.seq,
        last_message_at: last.createdAt,
        excerpts: yours.slice(-5).map((text) => clipLine(text, 300))
      }
    }
  }
}

type TaskChange = "created" | "changed" | "blocked"
const TASK_CHANGE: Readonly<Record<SpaceTaskEventType, TaskChange | undefined>> = {
  created: "created",
  updated: "changed",
  scheduled: undefined,
  blocked: "blocked",
  unblocked: "changed",
  done: "changed",
  cancelled: "changed",
  reopened: "changed",
  on_hold: "blocked",
  reported: "changed",
  failed: "changed",
  retry_scheduled: undefined,
  stalled: "changed",
  progress: "changed",
  completed: "changed",
  inference_undone: "changed",
  owner_changed: "changed"
}

const taskChangedEvent = (row: TaskFeedRow): AutomationTriggerEvent | undefined => {
  const change = isSpaceTaskEventType(row.kind) ? TASK_CHANGE[row.kind] : "changed"
  if (change === undefined) return undefined
  return {
    eventType: "task.changed",
    eventKey: String(row.eventId),
    producedBy: row.producedBy ?? null,
    chainDepth: row.chainDepth,
    ...(row.spaceId === undefined
      ? {}
      : { access: { kind: SCRIPT_EVENT_ACCESS.space, space_id: row.spaceId } }),
    context: {
      task: {
        change,
        item_id: row.itemId,
        task_ref: row.taskRef,
        key: row.key,
        text: row.text,
        status: row.status,
        blocked: row.blocked,
        space: row.spaceName ?? "",
        ...(row.spaceId === undefined ? {} : { space_id: row.spaceId }),
        ...(row.spaceRef === undefined ? {} : { space_ref: row.spaceRef }),
        summary: row.summary,
        link: `arden:task/${encodeURIComponent(row.taskRef)}`
      }
    }
  }
}

export const wikiChangedEvent = (input: {
  readonly paths: ReadonlyArray<string>
  readonly revision: string
  readonly savedAt: string
  readonly source: WikiCommitSource
  readonly hasSpacePage: boolean
  readonly producedBy: string | null
  readonly chainDepth: number
}): AutomationTriggerEvent => ({
  eventType: "wiki.changed",
  eventKey: input.revision,
  producedBy: input.producedBy,
  chainDepth: input.chainDepth,
  context: {
    change: {
      paths: [...input.paths],
      page_count: input.paths.length,
      saved_at: input.savedAt,
      source: input.source,
      has_space_page: input.hasSpacePage
    }
  }
})

const logAndContinue = <A, E, R>(
  step: Effect.Effect<A, E, R>,
  failure: string
): Effect.Effect<void, never, R> =>
  step.pipe(
    Effect.asVoid,
    Effect.catchCause((cause) => Effect.logWarning(failure, cause))
  )

const pollMemoryChanges = Effect.fn("Wiki.pollChanges")(function* () {
  const wiki = yield* Wiki
  yield* logAndContinue(
    wiki.checkOutsideEdits(),
    "Memory changes made outside Arden were not checked"
  )
  return yield* wiki.publishChanges()
})

const MAX_MCP_DATA_BYTES = 32 * 1_024
const mcpEventSource = (selector: McpEventSelector): string =>
  `${selector.server}/${selector.event}/${sha256Hex(engineOrderedJson(selector.arguments)).slice(0, 16)}`

const mcpAppEvent = (
  subscription: McpEventSubscription,
  occurrence: McpEventOccurrence
): AutomationTriggerEvent => {
  const dataBytes = Buffer.byteLength(JSON.stringify(occurrence.data), "utf8")
  return {
    eventType: "mcp.event",
    eventKey: `${subscription.server}:${subscription.event}:${occurrence.eventId}`,
    producedBy: null,
    chainDepth: 0,
    context: {
      app: {
        server: subscription.server,
        event: subscription.event,
        source: subscription.key,
        event_id: occurrence.eventId,
        at: occurrence.timestamp,
        ...(dataBytes > MAX_MCP_DATA_BYTES
          ? { data_omitted_bytes: dataBytes }
          : { data: occurrence.data })
      }
    }
  }
}

const feedProducer = <T extends AutomationEventType>(
  eventType: T,
  failureMessage: string,
  fromJournal?: AutomationEventProducer<T>["fromJournal"]
): AutomationEventProducer<T> => ({
  eventType,
  source: { kind: "feed" },
  ...(fromJournal === undefined ? {} : { fromJournal }),
  failureMessage
})

const producers: { readonly [T in AutomationEventType]: AutomationEventProducer<T> } = {
  ...signalItemEventProducers(),
  event_approaching: calendarEventProducer,
  event_ended: calendarEndedEventProducer,
  "wiki.changed": {
    eventType: "wiki.changed",
    source: { kind: "always", poll: pollMemoryChanges() },
    failureMessage: "Wiki event publication remains pending"
  },
  "chat.quiet": feedProducer("chat.quiet", "Chat quiet Automation trigger failed"),
  "task.changed": feedProducer(
    "task.changed",
    "Task Automation trigger failed",
    Effect.fnUntraced(function* (record, read) {
      if (record.event.type !== INTERNAL_LIFECYCLE_EVENT.taskHistoryAdded) return []
      const cause = record.event
      const row = yield* read.taskHistory(cause.event_id)
      const event =
        row === undefined
          ? undefined
          : taskChangedEvent({
              ...row,
              producedBy: cause.produced_by ?? undefined,
              chainDepth: cause.chain_depth
            })
      return event === undefined ? [] : [{ event }]
    })
  ),
  "automation.run_ended": feedProducer(
    "automation.run_ended",
    "Automation run-ended trigger failed"
  ),
  "automation.system_run_ended": feedProducer(
    "automation.system_run_ended",
    "Built-in Automation run-ended trigger failed"
  ),
  "capture.arrived": feedProducer(
    "capture.arrived",
    "Capture Automation trigger failed",
    Effect.fnUntraced(function* (record, read) {
      if (record.event.type !== INTERNAL_LIFECYCLE_EVENT.captureArrived) return []
      const chat = yield* read.chat(record.event.session_id)
      return chat === undefined ? [] : [{ event: captureArrivedEvent(record.event, chat) }]
    })
  ),
  "ask.waiting": feedProducer(
    "ask.waiting",
    "Ask Automation trigger failed",
    Effect.fnUntraced(function* (record, read) {
      const ref = askOpened(record)
      const ask = ref === undefined ? undefined : yield* read.openAsk(ref)
      return ask === undefined
        ? []
        : [{ event: askWaitingEvent(ask), dueAt: record.atMs + ASK_OPEN_FOR_MS }]
    })
  ),
  "mcp.event": {
    eventType: "mcp.event",
    available: ({ mcpServers }) =>
      mcpServers.some(
        (server) => server.status === MCP_CONNECTION_STATUS.connected && server.events.length > 0
      ),
    accepts: (trigger, event) =>
      trigger.event_type === APP_EVENT &&
      readField(event.context, "app.source") === mcpEventSource(trigger.mcp_event),
    source: {
      kind: "live",
      follow: Effect.fnUntraced(function* (triggers) {
        const events = yield* McpEvents
        const store = yield* AutomationTriggers
        const bySource = new Map<string, McpEventSubscription>()
        for (const trigger of triggers) {
          if (trigger.event_type !== APP_EVENT) continue
          const selector = trigger.mcp_event
          const key = mcpEventSource(selector)
          bySource.set(key, {
            key,
            server: selector.server,
            event: selector.event,
            arguments: selector.arguments
          })
        }
        const subscriptions = [...bySource.values()]
        yield* events.follow(subscriptions, {
          cursor: (subscription) =>
            store.readSourceCursor({ eventType: "mcp.event", source: subscription.key }),
          deliver: (subscription, batch) =>
            store
              .publishSourceEvents({
                eventType: "mcp.event",
                source: subscription.key,
                events: batch.occurrences.map((occurrence) =>
                  mcpAppEvent(subscription, occurrence)
                ),
                cursor: batch.cursor
              })
              .pipe(Effect.asVoid)
        })
        return subscriptions.map((subscription) => subscription.key)
      })
    },
    failureMessage: "App event subscriptions could not be updated"
  }
}

export const automationEventProducers: ReadonlyArray<AutomationEventProducer> = Object.values(
  AUTOMATION_EVENT_TYPE
).map((type): AutomationEventProducer => producers[type])

export const eventsFromJournal = Effect.fnUntraced(function* (
  record: JournalRecord,
  read: JournalReads
) {
  const raised: Array<RaisedEvent> = []
  for (const producer of automationEventProducers) {
    if (producer.fromJournal !== undefined)
      raised.push(...(yield* producer.fromJournal(record, read)))
  }
  return raised
})

export const eventTriggerIssue = (trigger: EventAutomationTrigger): string | null =>
  trigger.condition.kind === TRIGGER_STATE.old
    ? conditionIssue(AUTOMATION_EVENTS[trigger.event_type], trigger.condition.condition)
    : null

export const eventTriggerMatches = (
  trigger: EventAutomationTrigger,
  event: AutomationTriggerEvent
): boolean => {
  if (trigger.event_type !== event.eventType) return false
  const accepts = producers[event.eventType].accepts
  if (accepts !== undefined && !accepts(trigger, event)) return false
  return (
    trigger.condition.kind !== TRIGGER_STATE.old ||
    conditionMatches(trigger.condition.condition, event.context)
  )
}

export const availableAutomationEvents = Effect.fn("Automations.availableEvents")(function* (
  google: GoogleConnections["Service"],
  mcp: McpConnections["Service"],
  options?: {
    readonly signals?: SignalsService["Service"]
    readonly switches?: SignalSwitchStore["Service"]
  }
): Effect.fn.Return<readonly AutomationEventCatalogEntry[], GoogleConnectionError> {
  const context: SignalAvailabilityContext =
    options?.signals !== undefined
      ? yield* options.signals.availability()
      : yield* Effect.all([google.list(), mcp.snapshot()]).pipe(
          Effect.map(([response, mcpServers]) => ({
            googleAccounts: response.accounts,
            mcpServers,
            githubConnected: false,
            appleMessagesReady: false
          }))
        )
  const switchRows =
    options?.switches === undefined
      ? undefined
      : yield* options.switches.list().pipe(Effect.orElseSucceed(() => []))
  const switchMap =
    switchRows === undefined
      ? undefined
      : new Map(switchRows.map((row) => [`${row.eventType}:${row.account}`, row.enabled]))

  const isEventAllowed = (eventType: AutomationEventType): boolean => {
    if (switchMap === undefined || switchRows === undefined || !isConnectionEventType(eventType))
      return true
    if (effectiveSwitchEnabled(switchMap, eventType)) return true
    return switchRows.some(
      (row) => row.eventType === eventType && row.account !== GLOBAL_EVENT_ACCOUNT && row.enabled
    )
  }

  return automationEventProducers
    .filter(
      (producer) => (producer.available?.(context) ?? true) && isEventAllowed(producer.eventType)
    )
    .map(({ eventType }) => {
      const event = AUTOMATION_EVENTS[eventType]
      return {
        event_type: event.event_type,
        label: event.label,
        fields: event.fields.map((field) => ({ ...field, operators: [...field.operators] }))
      }
    })
})
