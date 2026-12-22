import path from "node:path"
import type { ChatProjectionEvent } from "@arden-hq/protocol"
import type { ToolResult } from "@arden-hq/loop"
import { AGENT_MODE, type PersistedChildAgentMetadata } from "@arden-hq/protocol/chat"
import { SERVICE_TIER } from "@arden-hq/protocol/models"
import { DateTime, Effect, Schema } from "effect"
import { INTERACTION_KIND, INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { countOf } from "@arden-hq/std/count"
import { isActiveRunStatus } from "@arden-hq/protocol/runs"
import { isDeepStrictEqual } from "node:util"
import { isWithin } from "@arden-hq/std/paths"
import { journalHeadSequenceSql } from "@arden-hq/journal/effect"
import { sha256Hex } from "@arden-hq/std/hash"

import type { ChatRules } from "../chat/rules.js"
import { DEFAULT_MAX_AGENTS } from "../scripts/store.js"
import type { IntelligenceSettingsStore } from "../settings/store.js"
import type { RunContext } from "../runs/stored-context.js"
import {
  ChatAgentSpawnError,
  ChatWriteConflictError,
  ChatWriteError,
  type ChatWriteSpawnAgentFailure,
  type ChatWriteSpawnAgentInput,
  type ChatWriteSpawnAgentResult,
  type ChatWriteStore
} from "../chat/store.js"
import { JsonObjectSchema } from "../json.js"
import { SPAWN_AGENT_TOOL } from "../tools/tool-roles.js"
import { STORED_RUN_STATUS } from "./status-sets.js"
import { STORE_REASON } from "../errors.js"
import { ToolExecutionStoreError } from "../tools/store.js"
import {
  appendMessagesInTransaction,
  assistantTextStart,
  insertChatKey,
  loadActiveMessages,
  loadMintedMessageIds,
  schedulingForSession
} from "./chat-transcript.js"
import { captureChildTask, recordChildAttempt, withCausedBelongsTo } from "./run-context.js"
import { captureRunPolicy, workerScopes } from "./run-policy.js"
import { chatHref } from "../../sessions/chat-href.js"
import { decodeJsonWith, encodeJsonWith } from "./json.js"
import { delegateAuthority } from "./run-authority.js"
import { delegatedCauses } from "../transcript/run-causes.js"
import { detachedWorkflowCalls } from "./run-cause.js"
import { friendlySessionRef } from "../public-ref.js"
import {
  insertSession,
  makeSessionForkOrigin,
  prepareForkContext,
  sessionForkOriginMetadata,
  validateInput,
  writeError
} from "./session-rows.js"
import { nextId, type PersistenceDeps } from "./deps.js"
import {
  requireRunningToolExecutionInTransaction,
  settleToolExecutionInTransaction
} from "./tool-receipts.js"
import {
  runAutomationContextMode,
  runAutomationOrigin,
  runOutputSchema,
  type RunRow,
  setCheckpoint
} from "./chat-queue.js"
import { sessionAncestors } from "./tree-walk.js"
import { spawnClientId } from "../sessions/lineage.js"
import { storedSender } from "../transcript/interaction.js"
import { textBefore } from "../../lib/text.js"
import {
  type AgentMode,
  agentSessionMetadata,
  type NewAgentSessionMetadata,
  readAgentSessionMetadata
} from "../../sessions/agent-mode.js"
import { type MutationOperationIdentity, mutationReceiptHost } from "../tools/mutation-receipt.js"
import { type StoredMessageEnvelope, StoredMessageEnvelopeSchema } from "../transcript/model.js"

interface SpawnParentRow extends RunRow {
  readonly public_ref: string
  readonly name: string
  readonly space_id: string | null
  readonly origin_automation_id: string | null
  readonly archived_at: string | null
  readonly session_type: string
  readonly session_metadata: string | null
}

interface ExistingChildRow extends Omit<RunRow, "client_id" | "approval_mode"> {
  readonly space_id: string | null
  readonly public_ref: string
  readonly name: string | null
  readonly metadata: string | null
  readonly chat_model: string | null
  readonly session_type: string
  readonly head_sequence: number | null
}

const spawnError = (
  reason: ChatAgentSpawnError["reason"],
  message: string,
  input?: Pick<ChatWriteSpawnAgentInput["parent"], "runId" | "toolCallId">,
  cause?: unknown
) =>
  new ChatAgentSpawnError({
    reason,
    retryable: false,
    message,
    ...(input === undefined ? {} : { runId: input.runId, toolCallId: input.toolCallId }),
    ...(cause === undefined ? {} : { cause })
  })

const mapSpawnFailure =
  (input: Pick<ChatWriteSpawnAgentInput["parent"], "runId" | "toolCallId">) =>
  (cause: unknown): ChatWriteSpawnAgentFailure => {
    if (
      cause instanceof ChatAgentSpawnError ||
      cause instanceof ChatWriteError ||
      cause instanceof ChatWriteConflictError
    )
      return cause
    if (cause instanceof ToolExecutionStoreError) {
      return cause.reason === STORE_REASON.storage
        ? writeError("spawn_agent", "storage", "Could not settle the spawn tool", {
            runId: input.runId,
            cause
          })
        : spawnError("invalid_parent", cause.message, input, cause)
    }
    return writeError("spawn_agent", "storage", "Could not spawn agent", {
      runId: input.runId,
      cause
    })
  }

export const agentSpawnResult = (
  child: {
    readonly sessionId: string
    readonly sessionRef: string
    readonly name: string | null
  },
  runId: string,
  mode: AgentMode,
  spawn: MutationOperationIdentity
): ToolResult => {
  const { sessionId, sessionRef } = child
  const childAgent = {
    session_id: sessionId,
    session_ref: sessionRef,
    run_id: runId,
    status: "running",
    mode
  } satisfies PersistedChildAgentMetadata
  return {
    content: [
      `Started independent ${mode} agent [${sessionRef}](${chatHref({ publicRef: sessionRef })}).`,
      "Continue independent work. Use agent_message with this reference to coordinate or nudge. Its final result is delivered here automatically; do not claim its findings before that notification arrives."
    ].join(" "),
    preview: "Agent started",
    data: { child_agent: childAgent },
    host: mutationReceiptHost({
      identity: spawn,
      outcome: "applied",
      resource: {
        kind: "target",
        resourceRef: `session:${sessionId}`,
        domain: "session",
        title: child.name?.trim() || sessionRef,
        href: chatHref({ publicRef: sessionRef })
      }
    })
  }
}

const spawnAgentBaseFields = {
  taskItemId: Schema.optionalKey(Schema.NonEmptyString),
  outputSchema: Schema.optionalKey(JsonObjectSchema),
  parent: Schema.Struct({
    runId: Schema.NonEmptyString,
    sessionId: Schema.NonEmptyString,
    toolCallId: Schema.NonEmptyString,
    toolName: Schema.NonEmptyString,
    arguments: JsonObjectSchema,
    changesState: Schema.Boolean
  }),
  name: Schema.optionalKey(Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(80))),
  task: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(20_000)),
  model: Schema.optionalKey(Schema.NonEmptyString),
  reasoningEffort: Schema.optionalKey(Schema.NonEmptyString),
  defaultReasoningEffort: Schema.optionalKey(Schema.NonEmptyString),
  forkHistory: Schema.optionalKey(Schema.Array(Schema.Record(Schema.String, Schema.Unknown)))
}

const spawnAgentInputSchema = Schema.Union([
  Schema.Struct({ ...spawnAgentBaseFields, mode: Schema.Literal(AGENT_MODE.research) }),
  Schema.Struct({ ...spawnAgentBaseFields, mode: Schema.Literal(AGENT_MODE.work) }),
  Schema.Struct({
    ...spawnAgentBaseFields,
    mode: Schema.Literal(AGENT_MODE.code),
    requestedWorkingDirectory: Schema.optionalKey(Schema.NonEmptyString),
    workspace: Schema.Struct({ root: Schema.NonEmptyString, cwd: Schema.NonEmptyString })
  })
]).check(
  Schema.makeFilter((input) => {
    const args = input.parent.arguments
    const issues: Array<Schema.FilterIssue> = []
    const check = (cond: boolean, path: ReadonlyArray<PropertyKey>, issue: string) => {
      if (cond) issues.push({ path, issue })
    }
    const checkArg = (cond: boolean, key: string, issue: string) =>
      check(cond, ["parent", "arguments", key], issue)
    checkArg(args.task_item_id !== input.taskItemId, "task_item_id", "must match the attached Task")
    checkArg(
      !isDeepStrictEqual(args.output_schema, input.outputSchema),
      "output_schema",
      "must match output schema"
    )
    check(input.parent.toolName !== SPAWN_AGENT_TOOL, ["parent", "toolName"], "must be spawn_agent")
    check(!input.parent.changesState, ["parent", "changesState"], "must be true")
    checkArg(
      typeof args.task !== "string" || args.task.trim() !== input.task,
      "task",
      "must match task after trimming"
    )
    checkArg(
      (input.name === undefined && args.name !== undefined) ||
        (input.name !== undefined &&
          (typeof args.name !== "string" || args.name.trim() !== input.name)),
      "name",
      "must match name after trimming"
    )
    checkArg(args.mode !== input.mode, "mode", "must match mode")
    checkArg(
      (args.fork_context === true) !== (input.forkHistory !== undefined),
      "fork_context",
      "must be true exactly when the parent's history is forked"
    )
    checkArg(args.model !== input.model, "model", "must match model")
    check(
      input.forkHistory !== undefined && input.model !== undefined,
      ["model"],
      "a forked child inherits the parent model"
    )
    checkArg(
      args.reasoning_effort !== input.reasoningEffort,
      "reasoning_effort",
      "must match reasoning effort"
    )
    if (input.mode !== AGENT_MODE.code) {
      checkArg(
        args.working_directory !== undefined,
        "working_directory",
        "is available only when mode is code"
      )
    } else {
      checkArg(
        (input.requestedWorkingDirectory === undefined && args.working_directory !== undefined) ||
          (input.requestedWorkingDirectory !== undefined &&
            args.working_directory !== input.requestedWorkingDirectory),
        "working_directory",
        "must match requestedWorkingDirectory"
      )
      if (!path.isAbsolute(input.workspace.root) || !path.isAbsolute(input.workspace.cwd)) {
        issues.push({ path: ["workspace"], issue: "must contain absolute paths" })
      } else if (!isWithin(input.workspace.root, input.workspace.cwd)) {
        issues.push({ path: ["workspace", "cwd"], issue: "must be inside workspace.root" })
      }
    }
    return issues
  })
)

const runMetadataColumns = (sql: PersistenceDeps["writer"]["sql"]) => sql`
  json_extract(run.metadata_json, '$.turn_id') AS turn_id,
  json_extract(run.metadata_json, '$.output_schema') AS output_schema,
  json_extract(run.metadata_json, '$.automation.task_id') AS automation_task_id,
  json_extract(run.metadata_json, '$.automation.name') AS automation_name,
  json_extract(run.metadata_json, '$.automation.context_mode') AS automation_context_mode`

const settleSpawn = (
  sql: PersistenceDeps["writer"]["sql"],
  child: { readonly sessionId: string; readonly sessionRef: string; readonly name: string | null },
  runId: string,
  mode: AgentMode,
  parent: ChatWriteSpawnAgentInput["parent"]
) =>
  DateTime.now.pipe(
    Effect.flatMap((now) =>
      settleToolExecutionInTransaction(
        sql,
        parent,
        agentSpawnResult(child, runId, mode, parent),
        DateTime.formatIso(now)
      )
    )
  )

const existingSpawnChild = Effect.fn("SqliteChatWriteStore.existingSpawnChild")(function* (
  sql: PersistenceDeps["writer"]["sql"],
  valid: typeof spawnAgentInputSchema.Type,
  controls: Effect.Success<ReturnType<IntelligenceSettingsStore["Service"]["settings"]>>
) {
  const existing = (yield* sql<ExistingChildRow>`
    SELECT session.session_id, session.public_ref, session.name, session.metadata, session.chat_model,
           session.session_type, session.space_id, run.run_id, run.status,
           run.assistant_message_id, run.model_id, run.reasoning_effort, run.service_tier, run.last_seq,
           ${journalHeadSequenceSql(sql, sql.literal("session.session_id"))} AS head_sequence,
           ${runMetadataColumns(sql)}
    FROM sessions AS session
    JOIN chat_runs AS run ON run.session_id = session.session_id
    WHERE session.session_type = 'agent'
      AND session.parent_run_id = ${valid.parent.runId}
      AND session.parent_tool_call_id = ${valid.parent.toolCallId}
      AND session.archived_at IS NULL
    ORDER BY run.started_at, run.run_id LIMIT 1`)[0]
  if (existing === undefined) return undefined
  if (!isActiveRunStatus(existing.status)) {
    return yield* spawnError(
      "invalid_parent",
      "The existing child agent run is no longer active",
      valid.parent
    )
  }
  const existingIds = { sessionId: existing.session_id, runId: existing.run_id }
  const existingMetadata = yield* decodeJsonWith(
    JsonObjectSchema,
    existing.metadata ?? "{}",
    (cause) =>
      writeError("spawn_agent", "corrupt", "Agent metadata is corrupt", { ...existingIds, cause })
  )
  const agent = readAgentSessionMetadata(existingMetadata)
  if (
    agent === null ||
    agent.mode !== valid.mode ||
    (agent.mode === AGENT_MODE.code && agent.workspace === null)
  ) {
    return yield* writeError(
      "spawn_agent",
      "corrupt",
      "Agent sandbox metadata is invalid",
      existingIds
    )
  }
  return {
    result: yield* settleSpawn(
      sql,
      { sessionId: existing.session_id, sessionRef: existing.public_ref, name: existing.name },
      existing.run_id,
      agent.mode,
      valid.parent
    ),
    child: {
      runId: existing.run_id,
      sessionId: existing.session_id,
      assistantMessageId: existing.assistant_message_id,
      mintedMessageIds: yield* loadMintedMessageIds(
        sql,
        existing.session_id,
        existing.turn_id,
        "spawn_agent"
      ),
      model: existing.model_id,
      reasoningEffort: existing.reasoning_effort,
      serviceTier: existing.service_tier,
      approvalMode: "allow",
      outputSchema: yield* runOutputSchema(existing, "spawn_agent"),
      automation: yield* runAutomationOrigin(existing, "spawn_agent"),
      automationContextMode: yield* runAutomationContextMode(existing, "spawn_agent"),
      turnId: existing.turn_id,
      activeMessages: yield* loadActiveMessages(sql, existing.session_id, "spawn_agent"),
      eventSequence: existing.head_sequence ?? existing.last_seq ?? 0,
      scheduling: yield* schedulingForSession(
        sql,
        existing.session_id,
        existing.session_type,
        controls.maxConcurrentAgents,
        "spawn_agent"
      )
    }
  } satisfies ChatWriteSpawnAgentResult
})

const loadSpawnParent = Effect.fn("SqliteChatWriteStore.loadSpawnParent")(function* (
  sql: PersistenceDeps["writer"]["sql"],
  valid: typeof spawnAgentInputSchema.Type
) {
  const parent = (yield* sql<SpawnParentRow>`
    SELECT run.run_id, run.session_id, run.status, run.client_id,
           run.assistant_message_id, run.model_id, run.reasoning_effort, run.service_tier, run.last_seq,
           ${runMetadataColumns(sql)},
           session.public_ref, session.name, session.space_id, session.origin_automation_id,
           session.archived_at, session.session_type, session.metadata AS session_metadata
    FROM chat_runs AS run JOIN sessions AS session ON session.session_id = run.session_id
    WHERE run.run_id = ${valid.parent.runId} AND run.session_id = ${valid.parent.sessionId} LIMIT 1`)[0]
  const detached =
    parent === undefined
      ? new Set<string>()
      : yield* detachedWorkflowCalls(sql, valid.parent.runId, [valid.parent.toolCallId])
  const activeParent = parent?.status === STORED_RUN_STATUS.running || detached.size > 0
  if (parent === undefined || !activeParent || parent.archived_at !== null)
    return yield* spawnError("invalid_parent", "The parent agent run is not active", valid.parent)
  const parentIds = { runId: parent.run_id, sessionId: parent.session_id }
  if (typeof parent.turn_id !== "string" || parent.turn_id.length === 0)
    return yield* writeError(
      "spawn_agent",
      "corrupt",
      "Parent Chat run has no durable turn id",
      parentIds
    )
  const parentAutomation = yield* runAutomationOrigin(parent, "spawn_agent")
  const parentAutomationContextMode = yield* runAutomationContextMode(parent, "spawn_agent")
  if (parentAutomation !== null && parentAutomationContextMode === null) {
    return yield* writeError(
      "spawn_agent",
      "corrupt",
      "Parent Automation run has no captured context mode",
      parentIds
    )
  }
  return { parent, parentAutomation, parentAutomationContextMode }
})

export const makeAgentSpawner = ({
  writer,
  chatEvents,
  sessionEvents,
  intelligence,
  rules
}: Pick<PersistenceDeps, "writer" | "chatEvents" | "sessionEvents"> & {
  readonly intelligence: IntelligenceSettingsStore["Service"]
  readonly rules: ChatRules["Service"]
}): Pick<ChatWriteStore["Service"], "spawnAgent" | "prepareSpawnAgent"> => {
  const sql = writer.sql
  const prepareSpawnAgent = Effect.fn("SqliteChatWriteStore.prepareSpawnAgent")(function* (
    input: ChatWriteSpawnAgentInput,
    options?: { readonly childSessionId: string }
  ) {
    const valid = yield* validateInput(spawnAgentInputSchema, input, "spawn_agent")

    return writer
      .transactInteractive(
        Effect.gen(function* () {
          const controls = yield* intelligence.settings()
          const timestamp = DateTime.formatIso(yield* DateTime.now)
          const { parent, parentAutomation, parentAutomationContextMode } = yield* loadSpawnParent(
            sql,
            valid
          )
          const existingChild = yield* existingSpawnChild(sql, valid, controls)
          if (existingChild !== undefined) return existingChild

          yield* requireRunningToolExecutionInTransaction(sql, valid.parent)

          const lineage = (yield* sql<{
            readonly root_session_id: string
            readonly agent_depth: number
          }>`
            WITH RECURSIVE ${sessionAncestors(sql, {
              name: "lineage",
              from: sql`SELECT session_id FROM sessions WHERE session_id = ${valid.parent.sessionId}`,
              depth: { max: 64 }
            })}
            SELECT
              (SELECT session_id FROM lineage ORDER BY depth DESC LIMIT 1) AS root_session_id,
              COALESCE(SUM(CASE WHEN session.session_type = 'agent' THEN 1 ELSE 0 END), 0) AS agent_depth
            FROM lineage JOIN sessions AS session ON session.session_id = lineage.session_id`)[0]
          if (lineage === undefined || typeof lineage.root_session_id !== "string") {
            return yield* spawnError(
              "invalid_parent",
              "The parent Session lineage is invalid",
              valid.parent
            )
          }
          if (lineage.agent_depth + 1 >= controls.maxAgentDepth) {
            return yield* spawnError(
              "max_depth",
              controls.maxAgentDepth <= 1
                ? "Sub-agents are turned off in Settings"
                : `Sub-agents are limited to ${countOf(controls.maxAgentDepth - 1, "level")}`,
              valid.parent
            )
          }

          const childSessionId = options?.childSessionId ?? (yield* nextId)
          const childRunId = yield* nextId
          const childAssistantMessageId = yield* nextId
          const childClientId = spawnClientId(valid.parent.runId, valid.parent.toolCallId)
          const childRef = friendlySessionRef(childSessionId)
          const childName = valid.name ?? textBefore(valid.task, "\n").slice(0, 160)
          const parentIds = { sessionId: parent.session_id, runId: parent.run_id }
          const parentAgent =
            parent.session_type !== SESSION_TYPE.agent
              ? null
              : readAgentSessionMetadata(
                  yield* decodeJsonWith(
                    JsonObjectSchema,
                    parent.session_metadata ?? "{}",
                    (cause) =>
                      writeError("spawn_agent", "corrupt", "Parent agent metadata is corrupt", {
                        ...parentIds,
                        cause
                      })
                  )
                )
          if (parent.session_type === SESSION_TYPE.agent && parentAgent === null)
            return yield* writeError(
              "spawn_agent",
              "corrupt",
              "Parent agent metadata is invalid",
              parentIds
            )
          if (
            parentAgent !== null &&
            parentAgent.mode !== AGENT_MODE.work &&
            valid.mode !== parentAgent.mode
          ) {
            return yield* spawnError(
              "invalid_parent",
              `A ${parentAgent.mode} agent can only spawn ${parentAgent.mode} children.`,
              valid.parent
            )
          }
          const childModel = valid.model ?? parent.model_id
          const childEffort =
            valid.reasoningEffort ??
            (valid.model === undefined
              ? (valid.defaultReasoningEffort ?? parent.reasoning_effort)
              : null)
          const childServiceTier = valid.forkHistory !== undefined ? parent.service_tier : null
          let agent: NewAgentSessionMetadata
          if (valid.mode === AGENT_MODE.research) {
            agent = {
              mode: "research",
              researchWorkspaceId:
                parentAgent?.mode === AGENT_MODE.research &&
                parentAgent.researchWorkspaceId !== null
                  ? parentAgent.researchWorkspaceId
                  : rules.researchWorkspaceId(childSessionId)
            }
          } else if (valid.mode === AGENT_MODE.work) {
            agent = { mode: "work" }
          } else {
            agent = { mode: "code", workspace: valid.workspace }
          }
          const forkOriginRow =
            valid.forkHistory === undefined
              ? undefined
              : (yield* sql<{
                  readonly through_sequence: number | null
                  readonly source_message_id: string | null
                }>`SELECT MAX(seq) AS through_sequence,
                    (SELECT message_id FROM session_messages WHERE session_id = ${parent.session_id}
                      ORDER BY seq DESC LIMIT 1) AS source_message_id
                  FROM session_messages WHERE session_id = ${parent.session_id}`)[0]
          const forkOrigin =
            valid.forkHistory === undefined
              ? undefined
              : yield* makeSessionForkOrigin({
                  sourceSessionId: parent.session_id,
                  sourceSessionRef: parent.public_ref,
                  throughSequence: forkOriginRow?.through_sequence ?? -1,
                  sourceMessageId: forkOriginRow?.source_message_id ?? null,
                  createdAt: timestamp
                }).pipe(
                  Effect.mapError((cause) =>
                    writeError("spawn_agent", "invalid", "Agent fork origin is invalid", {
                      sessionId: parent.session_id,
                      cause
                    })
                  )
                )
          const invalidRun = (message: string) => (cause: unknown) =>
            writeError("spawn_agent", "invalid", message, { runId: valid.parent.runId, cause })
          const invalidFromCause = (cause: { readonly message: string }) =>
            writeError("spawn_agent", "invalid", cause.message, { runId: parent.run_id, cause })
          const metadataJson = yield* encodeJsonWith(
            JsonObjectSchema,
            {
              ...agentSessionMetadata(agent),
              ...(forkOrigin === undefined
                ? {}
                : { fork_origin: sessionForkOriginMetadata(forkOrigin) }),
              ...(valid.forkHistory === undefined
                ? {}
                : { fork: { at: timestamp, turn_id: parent.turn_id } })
            },
            invalidRun("Agent metadata cannot be encoded")
          )
          const childMessage: StoredMessageEnvelope = {
            message_id: childClientId,
            client_id: childClientId,
            role: ROLE.interaction,
            content: rules.agentAssignment(agent, valid.task),
            ...storedSender({
              kind: INTERACTION_KIND.assignment,
              from: { source: INTERACTION_SOURCE.agent, id: parent.public_ref, name: parent.name },
              to: { source: INTERACTION_SOURCE.agent, id: childRef },
              caused_by: { type: "tool_call", id: valid.parent.toolCallId }
            }),
            created_at: timestamp
          }
          const childRunContext: RunContext = yield* withCausedBelongsTo(
            sql,
            {
              origin: { kind: "chat", session_id: parent.session_id, turn_id: parent.turn_id },
              task: yield* captureChildTask({
                sql,
                parentRunId: parent.run_id,
                requestedItemId: valid.taskItemId,
                spaceId: parent.space_id
              })
            },
            { sessionId: childSessionId, causingRunId: parent.run_id, sender: undefined }
          ).pipe(Effect.mapError(invalidFromCause))
          const childPolicy = yield* captureRunPolicy(sql, {
            runId: childRunId,
            sessionId: childSessionId,
            spaceId: parent.space_id,
            mode: "worker",
            approvalMode: "ask",
            parentRunId: parent.run_id,
            ...(childRunContext.task === null ? {} : { taskItemId: childRunContext.task.item_id }),
            workerScope: workerScopes[valid.mode]
          }).pipe(Effect.mapError(invalidFromCause))
          const childAuthority = yield* delegateAuthority(sql, parent.run_id, {
            mode: valid.mode,
            sessionId: childSessionId,
            parentRunId: parent.run_id,
            workspaceRoot: agent.mode === AGENT_MODE.code ? agent.workspace.root : null,
            taskItemId: childRunContext.task?.item_id ?? null
          })
          const runMetadataJson = yield* encodeJsonWith(
            JsonObjectSchema,
            {
              turn_id: childMessage.message_id,
              ...(valid.outputSchema === undefined ? {} : { output_schema: valid.outputSchema }),
              run_context: childRunContext,
              run_policy: childPolicy,
              parent_run_id: parent.run_id,
              ...(parentAutomation === null
                ? {}
                : {
                    automation: {
                      task_id: parentAutomation.automationId,
                      name: parentAutomation.name,
                      context_mode: parentAutomationContextMode
                    }
                  })
            },
            invalidRun("Agent run metadata cannot be encoded")
          )
          const messageJson = yield* encodeJsonWith(
            StoredMessageEnvelopeSchema,
            childMessage,
            invalidRun("Agent task cannot be encoded")
          )

          const [admitted] = yield* sql`
            INSERT INTO script_run_budgets(root_run_id, launches)
            VALUES (${childAuthority.delegation.chain[0] ?? parent.run_id}, 1)
            ON CONFLICT(root_run_id) DO UPDATE SET launches = launches + 1
            WHERE launches < COALESCE(agent_limit, ${DEFAULT_MAX_AGENTS}) RETURNING root_run_id`
          if (admitted === undefined)
            return yield* spawnError(
              "launch_budget",
              "The run tree has used its child-agent launch budget",
              valid.parent
            )

          const { projection, committed, settled } = yield* insertSession({
            sql,
            session: {
              type: "agent",
              sessionId: childSessionId,
              publicRef: childRef,
              startedAt: timestamp,
              name: childName,
              metadata: metadataJson,
              spaceId: parent.space_id,
              chatModel: childModel,
              serviceTier: childServiceTier ?? SERVICE_TIER.standard,
              originAutomationId: parentAutomation?.automationId ?? parent.origin_automation_id,
              parent: {
                sessionId: parent.session_id,
                runId: parent.run_id,
                toolCallId: valid.parent.toolCallId
              }
            },
            lifecycle: {
              kind: "announce",
              events: sessionEvents,
              complete: Effect.gen(function* () {
                const forked =
                  valid.forkHistory === undefined
                    ? []
                    : yield* prepareForkContext({
                        history: valid.forkHistory,
                        parentSessionId: parent.session_id,
                        forkId: valid.parent.toolCallId,
                        closeOpenCall: (id) =>
                          id === valid.parent.toolCallId
                            ? "This call started you. Your task follows."
                            : "This call belongs to the agent that started you; its result is not available to you.",
                        timestamp,
                        operation: "spawn_agent",
                        presentation: "inherited"
                      })
                const projection = yield* appendMessagesInTransaction(
                  sql,
                  childSessionId,
                  [...forked, childMessage],
                  timestamp,
                  "spawn_agent",
                  childMessage.message_id
                )
                yield* sql`
                  INSERT INTO chat_runs (
                    run_id, session_id, status, started_at, updated_at, metadata_json,
                    client_id, assistant_message_id, model_id, reasoning_effort, service_tier, authority_json
                  ) VALUES (
                    ${childRunId}, ${childSessionId}, 'running', ${timestamp}, ${timestamp},
                    ${runMetadataJson}, ${childClientId}, ${childAssistantMessageId}, ${childModel},
                    ${childEffort}, ${childServiceTier}, ${JSON.stringify(childAuthority)})`
                yield* recordChildAttempt({
                  sql,
                  runId: childRunId,
                  sessionId: childSessionId,
                  context: childRunContext,
                  now: timestamp
                })
                yield* insertChatKey(sql, {
                  sessionId: childSessionId,
                  clientId: childClientId,
                  requestHash: sha256Hex(valid.task),
                  runId: childRunId,
                  messageId: childMessage.message_id,
                  messageJson,
                  status: "running",
                  at: timestamp
                })
                const committed = yield* chatEvents.appendInTransaction({
                  sessionId: childSessionId,
                  events: [
                    {
                      event: {
                        type: "RUN_STARTED",
                        run_id: childRunId,
                        session_id: childSessionId,
                        turn_id: childMessage.message_id,
                        causes: delegatedCauses(parentAutomation, parentAutomationContextMode)
                      } satisfies ChatProjectionEvent,
                      runId: childRunId
                    },
                    { event: assistantTextStart(childAssistantMessageId), runId: childRunId }
                  ]
                })
                yield* setCheckpoint(
                  sql,
                  chatEvents,
                  childSessionId,
                  childRunId,
                  committed.headSequence,
                  "spawn_agent"
                )
                const settled = yield* settleSpawn(
                  sql,
                  { sessionId: childSessionId, sessionRef: childRef, name: childName },
                  childRunId,
                  valid.mode,
                  valid.parent
                )
                return { projection, committed, settled }
              })
            }
          })
          return {
            result: settled,
            child: {
              runId: childRunId,
              sessionId: childSessionId,
              assistantMessageId: childAssistantMessageId,
              mintedMessageIds: [],
              model: childModel,
              reasoningEffort: childEffort,
              serviceTier: childServiceTier,
              approvalMode: "allow",
              outputSchema: valid.outputSchema ?? null,
              automation: parentAutomation,
              automationContextMode: parentAutomationContextMode,
              turnId: childMessage.message_id,
              activeMessages: projection,
              eventSequence: committed.headSequence,
              scheduling: {
                kind: "agent_tree",
                treeRootSessionId: lineage.root_session_id,
                maxConcurrentAgents: controls.maxConcurrentAgents
              }
            }
          } satisfies ChatWriteSpawnAgentResult
        })
      )
      .pipe(Effect.mapError(mapSpawnFailure(valid.parent)))
  })

  return {
    prepareSpawnAgent,
    spawnAgent: (input) => prepareSpawnAgent(input).pipe(Effect.flatten)
  }
}
