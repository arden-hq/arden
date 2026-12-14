import { Buffer } from "node:buffer"
import {
  ACTIVE_WORK,
  CANONICAL_TURN_WORK,
  callResult,
  CONTEXT_LIMIT,
  CONTEXT_MODEL,
  HISTORY_WINDOW,
  PAGE_BOUNDS,
  pageBounds,
  TOOL_CALL_STATUS,
  TURN_ENDING,
  TURN_WORK_VIEW,
  type ContextBudgetSnapshot,
  type HistoryMessage,
  type HistoryPage,
  type HistoryResponse,
  type HistoryRouteOptions,
  type ToolCallResponse,
  type ToolCallRouteOptions,
  type ToolResultValueResponse,
  type ToolResultValueRouteOptions,
  type TurnDetailsResponse,
  type TurnDetailsRouteOptions,
  type TurnEnding,
  type TurnWorkResponse,
  type TurnWorkRouteOptions
} from "@arden-hq/protocol/chat"
import { isForegroundRunStatus } from "@arden-hq/protocol/runs"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { readToolResult } from "@arden-hq/answer-ui/tool-result"
import { ROLE, TOOL_EXECUTION } from "@arden-hq/std/message-vocabulary"
import { Context, Effect, Layer, Predicate, Schedule, Schema } from "effect"
import { contentText } from "../lib/text.js"
import { STORE_REASON } from "../persistence/errors.js"
import { ChatEventStore } from "../persistence/events/store.js"
import { ModelStore } from "../persistence/models/store.js"
import { MessageReactionStore } from "../persistence/reactions/store.js"
import { RunQueries } from "../persistence/runs/queries.js"
import type { SessionHistoryHeader } from "../persistence/sessions/model.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import {
  ToolHistoryQueries,
  type ToolExecutionResultMetadata
} from "../persistence/tools/history-queries.js"
import type { ToolExecutionStoreError } from "../persistence/tools/store.js"
import type { TranscriptMessageRecord, TranscriptPage } from "../persistence/transcript/model.js"
import {
  deliveredCallIdsOf,
  isPrivateTextEnvelope,
  sendMessageCallIdsIn
} from "../persistence/transcript/delivered-messages.js"
import {
  TranscriptQueries,
  type TranscriptQueryFailure
} from "../persistence/transcript/queries.js"
import { SessionTurnQueries } from "../persistence/turns/queries.js"
import {
  ChatHistoryError,
  ChatHistoryInvalidCursor,
  ChatSessionNotFound,
  ChatTurnNotFound,
  type ChatHistoryFailure
} from "./history-errors.js"
import {
  activeRunSnapshot,
  compactTurnWork,
  historyPage,
  historyToolCallIds,
  historyToolCalls,
  isConversationRecord,
  mergeTurnWorkRecords,
  pinnedConversationCalls,
  projectMessages,
  requireTurnStamps,
  toolResultTexts,
  workSources,
  type ChatHandoffSource,
  type StampedTranscriptMessageRecord
} from "./history-rows.js"
import { chatOpenTimer, logChatOpenTiming } from "./open-timing.js"
import { projectHistoryTranscript, type RawActiveWork } from "./transcript-history.js"
import { projectTurnBoundaryPositions, projectTurnWorkTranscript } from "./transcript-projection.js"

const TURN_WORK_PAGE_CARRIERS = 100
const TURN_DETAILS_PAGES = 10

const IDLE_WORK: RawActiveWork = { kind: ACTIVE_WORK.idle }

const runningWork = (work: TurnWorkResponse): RawActiveWork => ({
  kind: ACTIVE_WORK.running,
  work: boundActiveWorkTail(work)
})

const pageBefore = (page: HistoryPage): string | undefined =>
  page.bounds.kind === PAGE_BOUNDS.bounded ? page.bounds.before : undefined

const turnEnding = (
  failure: { readonly code: string; readonly message: string } | undefined
): TurnEnding =>
  failure === undefined
    ? { kind: TURN_ENDING.ended }
    : { kind: TURN_ENDING.failed, code: failure.code, message: failure.message }

class HistorySnapshotChanged extends Schema.TaggedError<HistorySnapshotChanged>()(
  "HistorySnapshotChanged",
  {
    before: Schema.Int,
    after: Schema.Int
  }
) {}

const snapshotRetry = {
  times: 7,
  schedule: Schedule.exponential("10 millis"),
  while: (error: unknown) => error instanceof HistorySnapshotChanged
}

const loadPage = Effect.fn("ChatHistory.loadPage")(function* (
  transcript: TranscriptQueries["Service"],
  sessionId: string,
  input: HistoryRouteOptions
): Effect.fn.Return<TranscriptPage, TranscriptQueryFailure | ChatHistoryInvalidCursor> {
  const { limit, window } = input
  switch (window.kind) {
    case HISTORY_WINDOW.latest:
      return yield* transcript.conversationPage({ _tag: "Latest", sessionId, limit })
    case HISTORY_WINDOW.aroundSeq:
      return yield* transcript.conversationPage({
        _tag: "Around",
        sessionId,
        limit,
        sequence: window.seq
      })
    case HISTORY_WINDOW.around: {
      const sequence = yield* transcript.resolveReference(sessionId, window.cursor)
      if (sequence === null) {
        return yield* new ChatHistoryInvalidCursor({ sessionId, cursor: window.cursor })
      }
      return yield* transcript.conversationPage({ _tag: "Around", sessionId, limit, sequence })
    }
    case HISTORY_WINDOW.before:
    case HISTORY_WINDOW.after: {
      const sequence = yield* transcript.resolveConversationReference(sessionId, window.cursor)
      if (sequence === null) {
        return yield* new ChatHistoryInvalidCursor({ sessionId, cursor: window.cursor })
      }
      return yield* transcript.conversationPage({
        _tag: window.kind === HISTORY_WINDOW.before ? "Before" : "After",
        sessionId,
        limit,
        sequence
      })
    }
  }
})

const loadTurnWorkPage = Effect.fn("ChatHistory.loadTurnWorkPage")(function* (
  transcript: TranscriptQueries["Service"],
  input: TurnWorkRouteOptions
): Effect.fn.Return<TranscriptPage, TranscriptQueryFailure | ChatHistoryInvalidCursor> {
  const { limit, window } = input
  if (window.kind === HISTORY_WINDOW.latest) {
    return yield* transcript.turnWorkPage({
      _tag: "Latest",
      sessionId: input.sessionId,
      turnId: input.turnId,
      limit
    })
  }
  const sequence = yield* transcript.resolveTurnWorkReference(
    input.sessionId,
    input.turnId,
    window.cursor
  )
  if (sequence === null) {
    return yield* new ChatHistoryInvalidCursor({
      sessionId: input.sessionId,
      cursor: window.cursor
    })
  }
  return yield* transcript.turnWorkPage({
    _tag: window.kind === HISTORY_WINDOW.before ? "Before" : "After",
    sessionId: input.sessionId,
    turnId: input.turnId,
    limit,
    sequence
  })
})

const loadStableSnapshot = Effect.fn("ChatHistory.loadStableSnapshot")(
  function* (
    transcript: TranscriptQueries["Service"],
    runs: RunQueries["Service"],
    journal: ChatEventStore["Service"],
    sessionId: string,
    input: HistoryRouteOptions
  ) {
    const before = yield* journal.watermarks(sessionId)
    const run = yield* runs.latestForSession(sessionId)
    const page = yield* loadPage(transcript, sessionId, input)
    const isLatestPage = input.window.kind === HISTORY_WINDOW.latest
    const activeTurnId =
      isLatestPage && run !== null && isForegroundRunStatus(run.status) ? run.turnId : null
    const workPage =
      activeTurnId !== null
        ? yield* transcript.turnWorkPage({
            _tag: "Latest",
            sessionId,
            turnId: activeTurnId,
            limit: 100
          })
        : null
    const workResults =
      workPage === null || activeTurnId === null
        ? []
        : yield* transcript.toolResultsFor(
            sessionId,
            [activeTurnId],
            historyToolCallIds(workPage.records),
            "compact"
          )
    const after = yield* journal.watermarks(sessionId)
    if (before.checkpointSequence !== after.checkpointSequence) {
      return yield* new HistorySnapshotChanged({
        before: before.checkpointSequence,
        after: after.checkpointSequence
      })
    }
    return {
      page,
      run,
      work:
        workPage === null || activeTurnId === null
          ? null
          : { turnId: activeTurnId, page: workPage, results: workResults },
      watermark: after
    }
  },
  Effect.retry(snapshotRetry),
  Effect.catchTag(
    "HistorySnapshotChanged",
    (error) =>
      new ChatHistoryError({
        message: "Chat history changed repeatedly while reading its checkpoint",
        cause: error
      })
  )
)

const loadStableTurnWorkSnapshot = Effect.fn("ChatHistory.loadStableTurnWorkSnapshot")(
  function* (
    transcript: TranscriptQueries["Service"],
    journal: ChatEventStore["Service"],
    input: TurnWorkRouteOptions
  ) {
    const before = yield* journal.watermarks(input.sessionId)
    const page = yield* loadTurnWorkPage(transcript, input)
    const results = yield* transcript.toolResultsFor(
      input.sessionId,
      [input.turnId],
      historyToolCallIds(page.records),
      input.view
    )
    const after = yield* journal.watermarks(input.sessionId)
    if (before.checkpointSequence !== after.checkpointSequence) {
      return yield* new HistorySnapshotChanged({
        before: before.checkpointSequence,
        after: after.checkpointSequence
      })
    }
    return { page, results }
  },
  Effect.retry(snapshotRetry),
  Effect.catchTag(
    "HistorySnapshotChanged",
    (error) =>
      new ChatHistoryError({
        message: "Turn work changed repeatedly while reading its checkpoint",
        cause: error
      })
  )
)

interface ContextBudgetInput {
  readonly model: string | null
  readonly inputTokens: number
  readonly messageCount: number
}

type ContextBudget = HistoryResponse["context_budget"]

export interface HistoryRead {
  readonly history: HistoryRows
  readonly budget: ContextBudgetInput
}

interface WireHistoryRead {
  readonly history: WireHistoryRows
  readonly budget: ContextBudgetInput
}

export interface ChatHistoryLiveOptions {
  readonly contextBudget: (
    input: ContextBudgetInput
  ) => Effect.Effect<ContextBudget, ChatHistoryError>
}

export interface ChatHistoryShape {
  readonly get: (
    input: HistoryRouteOptions
  ) => Effect.Effect<FullHistoryResponse, ChatHistoryFailure>
  readonly read: (input: HistoryRouteOptions) => Effect.Effect<HistoryRead, ChatHistoryFailure>
  readonly withBudget: (read: WireHistoryRead) => Effect.Effect<HistoryResponse, ChatHistoryFailure>
  readonly getTurnWork: (
    input: TurnWorkRouteOptions
  ) => Effect.Effect<TurnWorkResponse, ChatHistoryFailure>
  readonly getTurnDetails: (
    input: TurnDetailsRouteOptions
  ) => Effect.Effect<TurnDetailsResponse, ChatHistoryFailure>
  readonly getToolCall: (
    input: ToolCallRouteOptions
  ) => Effect.Effect<ToolCallResponse, ChatHistoryFailure>
  readonly getToolResultValue: (
    input: ToolResultValueRouteOptions
  ) => Effect.Effect<ToolResultValueResponse, ChatHistoryFailure>
}

export class ChatHistory extends Context.Service<ChatHistory, ChatHistoryShape>()(
  "@arden-hq/server/chat/ChatHistory"
) {
  static readonly modelLayer = Layer.unwrap(
    Effect.gen(function* () {
      const models = yield* ModelStore
      return ChatHistory.layer({
        contextBudget: (input) =>
          models
            .contextBudget({
              modelId: input.model,
              inputTokens: input.inputTokens,
              messageCount: input.messageCount
            })
            .pipe(
              Effect.catch((error) =>
                error.reason === STORE_REASON.unavailable
                  ? Effect.succeed(unresolvedBudget(input))
                  : Effect.fail(
                      new ChatHistoryError({
                        message: "Could not resolve the Chat context budget",
                        cause: error
                      })
                    )
              )
            )
      })
    })
  )

  static layer(options: ChatHistoryLiveOptions) {
    return Layer.effect(
      ChatHistory,
      Effect.gen(function* () {
        const sessions = yield* SessionQueries
        const runs = yield* RunQueries
        const transcript = yield* TranscriptQueries
        const turns = yield* SessionTurnQueries
        const journal = yield* ChatEventStore
        const tools = yield* ToolHistoryQueries
        const reactions = yield* MessageReactionStore

        const agentParentSource = Effect.fn("ChatHistory.agentParentSource")(function* (
          header: SessionHistoryHeader
        ) {
          if (header.sessionType !== SESSION_TYPE.agent || header.parentSessionId === null)
            return undefined
          const parent = yield* sessions.loadHistoryHeader(header.parentSessionId)
          return parent === null
            ? undefined
            : { session_id: parent.sessionId, session_ref: parent.publicRef }
        })

        const read = Effect.fn("ChatHistory.read")(function* (
          input: HistoryRouteOptions
        ): Effect.fn.Return<HistoryRead, ChatHistoryFailure> {
          const timer = chatOpenTimer()
          const header = yield* sessions.loadHistoryHeader(input.sessionId)
          if (header === null) {
            return yield* new ChatSessionNotFound({ sessionId: input.sessionId })
          }

          const sessionId = header.sessionId
          const parentSource = yield* agentParentSource(header)
          const headerMs = timer?.mark()
          const snapshot = yield* loadStableSnapshot(transcript, runs, journal, sessionId, input)
          const stableSnapshotMs = timer?.mark()
          const page = snapshot.page
          const records = yield* requireTurnStamps(page.records, sessionId)
          const activeWorkTail =
            snapshot.work === null
              ? IDLE_WORK
              : runningWork(
                  compactTurnWork(
                    yield* projectTurnWork(
                      tools,
                      sessionId,
                      snapshot.work.turnId,
                      snapshot.work.page,
                      snapshot.work.results,
                      parentSource
                    )
                  )
                )
          const workProjectionMs = timer?.mark()
          const watermark = snapshot.watermark
          const run = snapshot.run
          const blockingWork = yield* sessions.blockingWork(sessionId)
          const blockingWorkMs = timer?.mark()
          const pendingApprovals = [
            ...(yield* tools.pendingApprovals(sessionId)),
            ...(yield* tools.pendingDescendantApprovals(sessionId))
          ]
          const approvalsMs = timer?.mark()
          const pendingConnections = [
            ...(yield* tools.pendingConnections(sessionId)),
            ...(yield* tools.pendingDescendantConnections(sessionId))
          ].map((connection) => connection.snapshot)
          const connectionsMs = timer?.mark()
          const turnIds = [
            ...new Set([
              ...records.map((record) => record.envelope.turn_id),
              ...(snapshot.work === null ? [] : [snapshot.work.turnId])
            ])
          ]
          const turnShells = yield* turns.shellsFor(sessionId, turnIds)
          const turnIdsWithWork = yield* transcript.turnIdsWithWork(sessionId, turnIds)
          const turnIdsWithToolWork = yield* transcript.turnIdsWithToolWork(sessionId, turnIds)
          const toolCallCounts = yield* transcript.toolCallCounts(sessionId, turnIds)
          const metadataMs = timer?.mark()
          const waitingToolCallIds = run === null ? [] : yield* runs.waitingToolCalls(run.runId)
          const activeRun = activeRunSnapshot(
            run,
            watermark.headSequence,
            watermark.checkpointSequence,
            pendingApprovals,
            pendingConnections,
            waitingToolCallIds
          )
          const messages = yield* projectConversationMessages(
            transcript,
            tools,
            reactions,
            sessionId,
            records,
            parentSource
          )
          const messageProjectionMs = timer?.mark()

          if (timer !== undefined)
            yield* logChatOpenTiming("chat.history_timing", {
              headerMs,
              stableSnapshotMs,
              workProjectionMs,
              blockingWorkMs,
              approvalsMs,
              connectionsMs,
              metadataMs,
              messageProjectionMs,
              totalMs: timer.total(),
              pageRows: page.records.length,
              turnCount: turnIds.length,
              approvalCount: pendingApprovals.length,
              connectionCount: pendingConnections.length,
              activeRun: run !== null
            })

          const baseHistory = {
            messages,
            active_work_tail: activeWorkTail,
            runtime: {
              session_id: sessionId,
              latest_event_seq: watermark.headSequence,
              checkpoint_seq: watermark.checkpointSequence,
              active_run: activeRun,
              blocking_work: blockingWork,
              pending_approvals: pendingApprovals,
              pending_connections: pendingConnections
            },
            page: historyPage(page),
            turn_shells: turnShells.map((shell) => ({
              turn_id: shell.turnId,
              message_start_seq: shell.messageStartSeq,
              message_end_seq: shell.messageEndSeq,
              started_at: shell.startedAt,
              ended_at: shell.endedAt,
              has_work: turnIdsWithWork.has(shell.turnId),
              has_tool_work: turnIdsWithToolWork.has(shell.turnId),
              tool_calls: toolCallCounts.get(shell.turnId) ?? [],
              ending: turnEnding(shell.failure)
            }))
          }
          const history: HistoryRows = {
            ...baseHistory,
            transcript: projectHistoryTranscript(baseHistory)
          }
          return {
            history,
            budget: {
              model: header.chatModel,
              inputTokens: header.lastInputTokens ?? 0,
              messageCount: header.activeMessageCount
            }
          }
        })

        const withBudget = Effect.fn("ChatHistory.withBudget")(function* (
          loaded: WireHistoryRead
        ): Effect.fn.Return<HistoryResponse, ChatHistoryFailure> {
          const budget = yield* options.contextBudget(loaded.budget)
          return { ...loaded.history, context_budget: budget }
        })

        const get = Effect.fn("ChatHistory.get")(function* (
          input: HistoryRouteOptions
        ): Effect.fn.Return<FullHistoryResponse, ChatHistoryFailure> {
          const loaded = yield* read(input)
          const budget = yield* options.contextBudget(loaded.budget)
          return { ...loaded.history, context_budget: budget }
        })

        const getTurnWork = Effect.fn("ChatHistory.getTurnWork")(function* (
          input: TurnWorkRouteOptions
        ): Effect.fn.Return<TurnWorkResponse, ChatHistoryFailure> {
          const header = yield* sessions.loadHistoryHeader(input.sessionId)
          if (header === null) {
            return yield* new ChatSessionNotFound({ sessionId: input.sessionId })
          }
          const shells = yield* turns.shellsFor(input.sessionId, [input.turnId])
          if (shells.length === 0) {
            return yield* new ChatTurnNotFound({
              sessionId: input.sessionId,
              turnId: input.turnId
            })
          }
          const parentSource = yield* agentParentSource(header)
          const snapshot = yield* loadStableTurnWorkSnapshot(transcript, journal, input)
          const response = yield* projectTurnWork(
            tools,
            input.sessionId,
            input.turnId,
            snapshot.page,
            snapshot.results,
            parentSource
          )
          const settled =
            input.view === TURN_WORK_VIEW.compact ? compactTurnWork(response) : response
          const startSeq = shells[0]?.messageStartSeq ?? 1
          const conversationSlice = yield* transcript.conversationPage({
            _tag: "After",
            sessionId: input.sessionId,
            sequence: Math.max(0, startSeq - 1),
            limit: TURN_WORK_PAGE_CARRIERS
          })
          const turnConversationRecords = (yield* requireTurnStamps(
            conversationSlice.records,
            input.sessionId
          )).filter((record) => record.envelope.turn_id === input.turnId)
          const conversationMessages = yield* projectConversationMessages(
            transcript,
            tools,
            reactions,
            input.sessionId,
            turnConversationRecords,
            parentSource
          )
          return {
            ...settled,
            transcript: {
              kind: CANONICAL_TURN_WORK.projected,
              rows: projectTurnWorkTranscript({
                sessionId: input.sessionId,
                turnId: input.turnId,
                messages: settled.messages,
                boundaries: projectTurnBoundaryPositions(conversationMessages, input.turnId)
              })
            }
          }
        })

        const getTurnDetails = Effect.fn("ChatHistory.getTurnDetails")(function* (
          input: TurnDetailsRouteOptions
        ): Effect.fn.Return<TurnDetailsResponse, ChatHistoryFailure> {
          const header = yield* sessions.loadHistoryHeader(input.sessionId)
          if (header === null) {
            return yield* new ChatSessionNotFound({ sessionId: input.sessionId })
          }
          const shells = yield* turns.shellsFor(input.sessionId, [input.turnId])
          if (shells.length === 0) {
            return yield* new ChatTurnNotFound({
              sessionId: input.sessionId,
              turnId: input.turnId
            })
          }
          const parentSource = yield* agentParentSource(header)
          const pages: Array<TurnWorkResponse> = []
          let before: string | undefined
          let complete = false
          for (let read = 0; read < TURN_DETAILS_PAGES; read += 1) {
            const snapshot = yield* loadStableTurnWorkSnapshot(transcript, journal, {
              sessionId: input.sessionId,
              turnId: input.turnId,
              limit: TURN_WORK_PAGE_CARRIERS,
              view: TURN_WORK_VIEW.compact,
              window:
                before === undefined
                  ? { kind: HISTORY_WINDOW.latest }
                  : { kind: HISTORY_WINDOW.before, cursor: before }
            })
            const page = yield* projectTurnWork(
              tools,
              input.sessionId,
              input.turnId,
              snapshot.page,
              snapshot.results,
              parentSource
            )
            pages.unshift(compactTurnWork(page))
            complete = !page.page.has_more_before
            before = pageBefore(page.page)
            if (complete || before === undefined) break
          }
          return {
            turn_id: input.turnId,
            messages: pages.flatMap((page) => page.messages),
            complete
          }
        })

        const getToolCall = Effect.fn("ChatHistory.getToolCall")(function* (
          input: ToolCallRouteOptions
        ): Effect.fn.Return<ToolCallResponse, ChatHistoryFailure> {
          const header = yield* sessions.loadHistoryHeader(input.sessionId)
          if (header === null) {
            return yield* new ChatSessionNotFound({ sessionId: input.sessionId })
          }
          const carrier = yield* transcript.toolCallCarrier(
            input.sessionId,
            input.turnId,
            input.toolCallId
          )
          const call =
            carrier === null
              ? undefined
              : historyToolCalls(carrier.envelope.tool_calls).find(
                  (candidate) => candidate.id === input.toolCallId
                )
          if (call === undefined) {
            const recorded = yield* tools.ledgerToolCall(input)
            if (recorded === undefined) {
              return yield* new ChatTurnNotFound({
                sessionId: input.sessionId,
                turnId: input.turnId
              })
            }
            return {
              tool_call_id: input.toolCallId,
              name: recorded.name,
              arguments: recorded.arguments,
              result: callResult(recorded.result),
              is_error: recorded.isError
            }
          }
          const results = yield* transcript.toolResultsFor(
            input.sessionId,
            [input.turnId],
            [input.toolCallId]
          )
          const result = results.find((record) => record.envelope.tool_call_id === input.toolCallId)
          const isError =
            result !== undefined && Predicate.isBoolean(result.envelope.is_error)
              ? result.envelope.is_error
              : call.status.kind === TOOL_CALL_STATUS.settled && call.status.is_error
          return {
            tool_call_id: call.id,
            name: call.name,
            arguments: call.arguments,
            result: callResult(
              result === undefined ? undefined : contentText(result.envelope.content)
            ),
            is_error: isError
          }
        })

        const getToolResultValue = Effect.fn("ChatHistory.getToolResultValue")(function* (
          input: ToolResultValueRouteOptions
        ): Effect.fn.Return<ToolResultValueResponse, ChatHistoryFailure> {
          const header = yield* sessions.loadHistoryHeader(input.sessionId)
          if (header === null) {
            return yield* new ChatSessionNotFound({ sessionId: input.sessionId })
          }
          const record = yield* transcript.toolResultInSession(input.sessionId, input.toolCallId)
          if (record === null) return { status: "unavailable", reason: "no_call" }
          return readToolResult(contentText(record.envelope.content), input.path)
        })

        return ChatHistory.of({
          get,
          read,
          withBudget,
          getTurnWork,
          getTurnDetails,
          getToolCall,
          getToolResultValue
        })
      })
    )
  }
}

const pendingSendMessageCalls = (
  records: ReadonlyArray<StampedTranscriptMessageRecord>
): ReadonlyArray<string> => {
  const ids: Array<string> = []
  for (const record of records) {
    if (!isPrivateTextEnvelope(record.envelope)) continue
    const delivered = deliveredCallIdsOf(record.envelope)
    for (const id of sendMessageCallIdsIn(record.envelope.tool_calls)) {
      if (!delivered.has(id)) ids.push(id)
    }
  }
  return ids
}

const projectConversationMessages = Effect.fn("ChatHistory.projectConversationMessages")(function* (
  transcript: TranscriptQueries["Service"],
  tools: ToolHistoryQueries["Service"],
  reactions: MessageReactionStore["Service"],
  sessionId: string,
  records: ReadonlyArray<StampedTranscriptMessageRecord>,
  parentSource: ChatHandoffSource | undefined
): Effect.fn.Return<
  ReadonlyArray<HistoryMessage>,
  ChatHistoryError | ToolExecutionStoreError | TranscriptQueryFailure
> {
  const pinnedByTurn = pinnedConversationCalls(records)
  const pinnedIds = [...pinnedByTurn.values()].flat()
  const pinnedResults = toolResultTexts(
    yield* transcript.toolResultsFor(sessionId, [...pinnedByTurn.keys()], pinnedIds)
  )
  const metadataIds = [...pinnedIds, ...pendingSendMessageCalls(records)]
  const resultMetadata =
    metadataIds.length === 0
      ? new Map<string, ToolExecutionResultMetadata>()
      : yield* tools.historyResultMetadata({ sessionId, toolCallIds: metadataIds })
  const conversation = records.filter(isConversationRecord)
  const reacted = yield* reactions
    .forMessages(
      sessionId,
      conversation
        .filter((record) => record.role === ROLE.user || record.role === ROLE.assistant)
        .map((record) => record.messageId)
    )
    .pipe(
      Effect.mapError(
        (cause) => new ChatHistoryError({ message: "Could not read message reactions", cause })
      )
    )
  return yield* projectMessages(conversation, resultMetadata, "conversation", {
    pinnedResults,
    parentSource,
    assignment: parentSource === undefined ? undefined : yield* tools.agentAssignment(sessionId),
    reactions: reacted
  })
})

const projectTurnWork = Effect.fn("ChatHistory.projectTurnWork")(function* (
  tools: ToolHistoryQueries["Service"],
  sessionId: string,
  turnId: string,
  carrierPage: TranscriptPage,
  resultRecords: ReadonlyArray<TranscriptMessageRecord>,
  parentSource: ChatHandoffSource | undefined
): Effect.fn.Return<TurnWorkResponse, ChatHistoryError | ToolExecutionStoreError> {
  const records = mergeTurnWorkRecords(
    yield* requireTurnStamps(carrierPage.records, sessionId),
    yield* requireTurnStamps(resultRecords, sessionId)
  )
  const resultMetadata = yield* tools.historyResultMetadata({
    sessionId,
    toolCallIds: historyToolCallIds(records)
  })
  const messages = yield* projectMessages(
    records,
    resultMetadata,
    "work",
    workSources(parentSource)
  )
  return {
    turn_id: turnId,
    messages,
    page: historyPage(carrierPage),
    transcript: { kind: CANONICAL_TURN_WORK.none }
  }
})

const ACTIVE_WORK_TAIL_BYTES = 1024 * 1024

export const encodeSnapshotJson = (
  value: unknown
): { readonly data: string; readonly bytes: number } => {
  const data = JSON.stringify(value)
  if (data === undefined) throw new TypeError("Snapshot value cannot be encoded as JSON")
  return { data, bytes: Buffer.byteLength(data, "utf8") }
}

export const snapshotJsonBytes = (value: unknown): number => encodeSnapshotJson(value).bytes

export type WireHistoryRows = Pick<
  HistoryResponse,
  "active_work_tail" | "runtime" | "page" | "turn_shells" | "transcript"
>

export type HistoryRows = Pick<
  HistoryResponse,
  "runtime" | "page" | "turn_shells" | "transcript"
> & {
  readonly messages: ReadonlyArray<HistoryMessage>
  readonly active_work_tail: RawActiveWork
}

export type FullHistoryResponse = HistoryRows & {
  readonly context_budget: ContextBudget
}

const boundActiveWorkTail = (
  work: TurnWorkResponse,
  capacity = ACTIVE_WORK_TAIL_BYTES
): TurnWorkResponse => {
  if (snapshotJsonBytes(work) <= capacity) return work
  const carriers = work.messages.filter((message) => message.role !== ROLE.tool)
  const ownerByCall = new Map<string, string>()
  const costByCarrier = new Map<string, number>()
  for (const carrier of carriers) {
    costByCarrier.set(carrier.message_id, snapshotJsonBytes(carrier) + 1)
    for (const call of carrier.role === ROLE.assistant ? carrier.tool_calls : []) {
      if (call.execution !== TOOL_EXECUTION.provider) ownerByCall.set(call.id, carrier.message_id)
    }
  }
  for (const message of work.messages) {
    if (message.role !== ROLE.tool) continue
    const owner = ownerByCall.get(message.tool_call_id)
    if (owner !== undefined)
      costByCarrier.set(owner, (costByCarrier.get(owner) ?? 0) + snapshotJsonBytes(message) + 1)
  }
  let payloadBytes = [...costByCarrier.values()].reduce((sum, value) => sum + value, 0)
  let start = 0
  const pageAt = (index: number): TurnWorkResponse["page"] => ({
    ...work.page,
    bounds: pageBounds(
      carriers[index]?.message_id,
      index < carriers.length ? carriers.at(-1)?.message_id : undefined
    ),
    has_more_before: index > 0 || work.page.has_more_before
  })
  const removed = new Set<string>()
  for (const carrier of carriers) {
    const headerBytes = snapshotJsonBytes({ ...work, messages: [], page: pageAt(start) })
    if (headerBytes + Math.max(0, payloadBytes - 1) <= capacity) break
    start += 1
    removed.add(carrier.message_id)
    payloadBytes -= costByCarrier.get(carrier.message_id) ?? 0
  }
  return {
    ...work,
    messages: work.messages.filter((message) => {
      if (message.role !== ROLE.tool) return !removed.has(message.message_id)
      const owner = ownerByCall.get(message.tool_call_id)
      return owner !== undefined && !removed.has(owner)
    }),
    page: pageAt(start)
  }
}

const stripActiveWorkTail = (activeWorkTail: RawActiveWork): HistoryResponse["active_work_tail"] =>
  activeWorkTail.kind === ACTIVE_WORK.running
    ? {
        kind: ACTIVE_WORK.running,
        work: {
          turn_id: activeWorkTail.work.turn_id,
          page: activeWorkTail.work.page,
          transcript: activeWorkTail.work.transcript
        }
      }
    : activeWorkTail

export const stripHistoryRows = (history: HistoryRows): WireHistoryRows => ({
  active_work_tail: stripActiveWorkTail(history.active_work_tail),
  runtime: history.runtime,
  page: history.page,
  turn_shells: history.turn_shells,
  transcript: history.transcript
})

export const stripHistoryRawMessages = (history: FullHistoryResponse): HistoryResponse => ({
  ...stripHistoryRows(history),
  context_budget: history.context_budget
})

export const boundConversationWindow = (
  history: HistoryRows,
  capacity: number,
  project: typeof projectHistoryTranscript = projectHistoryTranscript
): WireHistoryRows => {
  const stripped = stripHistoryRows(history)
  if (snapshotJsonBytes(stripped) <= capacity) return stripped
  const last = history.messages.length - 1
  if (last <= 0) return stripped
  const after = history.page.bounds.kind === PAGE_BOUNDS.bounded ? history.page.bounds.after : ""
  const cursorBytes = history.messages.map((message) => snapshotJsonBytes(message.message_id))
  const windowFrom = (start: number): WireHistoryRows => {
    const base = {
      ...history,
      messages: history.messages.slice(start),
      page: {
        ...history.page,
        bounds: pageBounds(history.messages[start]?.message_id ?? "", after),
        has_more_before: true
      }
    }
    return stripHistoryRows({ ...base, transcript: project(base) })
  }
  const cache = new Map<number, { readonly candidate: WireHistoryRows; readonly bytes: number }>()
  const evaluate = (start: number) => {
    const existing = cache.get(start)
    if (existing !== undefined) return existing
    const candidate = windowFrom(start)
    const entry = { candidate, bytes: snapshotJsonBytes(candidate) }
    cache.set(start, entry)
    return entry
  }
  const prefixMinCursor: Array<number> = new Array(history.messages.length)
  prefixMinCursor[0] = cursorBytes[0] ?? 0
  let runningMin = Number.POSITIVE_INFINITY
  for (let index = 1; index <= last; index += 1) {
    runningMin = Math.min(runningMin, cursorBytes[index] ?? 0)
    prefixMinCursor[index] = runningMin
  }
  let low = 1
  let high = last
  let earliestPossible = last
  let bestStart: number | undefined
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    const entry = evaluate(mid)
    if (entry.bytes <= capacity) {
      bestStart = bestStart === undefined ? mid : Math.min(bestStart, mid)
      earliestPossible = Math.min(earliestPossible, mid)
      high = mid - 1
      continue
    }
    const bodyBytes = entry.bytes - (cursorBytes[mid] ?? 0)
    if (bodyBytes + (prefixMinCursor[mid] ?? 0) <= capacity) {
      earliestPossible = Math.min(earliestPossible, mid)
      high = mid - 1
    } else {
      low = mid + 1
    }
  }
  const limit = bestStart ?? last
  for (let start = earliestPossible; start <= limit; start += 1) {
    const entry = evaluate(start)
    if (entry.bytes <= capacity) return entry.candidate
  }
  return evaluate(last).candidate
}

const unresolvedBudget = (input: {
  readonly model: string | null
  readonly inputTokens: number
  readonly messageCount: number
}): ContextBudgetSnapshot => ({
  kind: CONTEXT_LIMIT.unresolved,
  model:
    input.model === null
      ? { kind: CONTEXT_MODEL.unselected }
      : { kind: CONTEXT_MODEL.selected, model_id: input.model },
  input_tokens: input.inputTokens,
  message_count: input.messageCount
})
