import { ToolExecutionError } from "@arden-hq/loop"
import { RUN_ORIGIN } from "@arden-hq/protocol/runs"
import { Effect, Schema } from "effect"

import { systemHandlerForAutomation } from "../automations/system.js"
import {
  MEMORY_AUTHORITY,
  type MemoryAuthority,
  type RunAuthority
} from "../execution/authority.js"
import { AutomationId, SYSTEM_HANDLER } from "../persistence/automations/model.js"
import {
  MemoryCaptureBatchIdentitySchema,
  type MemoryCaptureBatchIdentity
} from "../persistence/memory/store.js"
import type { ChatRunRecord } from "../persistence/runs/model.js"
import { RunQueryError, type RunCause, type RunQueries } from "../persistence/runs/queries.js"
import { RunContextSchema, type RunContext } from "../persistence/runs/stored-context.js"
import { GLOBAL_WIKI_LOCATION_AUTHORITY, type WikiLocationAuthority } from "../wiki/authority.js"
import { automationOrigin, upkeepOrigin, type WikiCommitOrigin } from "../wiki/origin.js"
import { refusalError } from "./refusal.js"
import { toolFault, toolRefusal } from "./tool-failure.js"
import { runEffect } from "./tool-kit.js"

export interface WikiRunIdentityContext {
  readonly runId: string
  readonly sessionId: string
  readonly signal: AbortSignal
  readonly authority: RunAuthority
}

export interface WikiWriteIdentity {
  readonly actor: string
  readonly origin: WikiCommitOrigin
  readonly captureBatch: MemoryCaptureBatchIdentity | null
  readonly authority: WikiLocationAuthority
}

const PREVIEW = "Memory write identity unavailable"
const identityUnavailable = (message: string, retryable = false): ToolExecutionError =>
  retryable ? toolFault(message, PREVIEW) : toolRefusal(message, PREVIEW)

const decodeField = <A>(
  schema: Schema.Top & { readonly Type: A },
  value: unknown,
  signal: AbortSignal,
  message: string
): Promise<A> =>
  runEffect(
    Schema.decodeUnknownEffect(schema as Schema.Decoder<A>)(value).pipe(
      Effect.mapError(() => identityUnavailable(message))
    ),
    signal
  )

export const readWikiRun = async (
  runs: Pick<RunQueries["Service"], "get">,
  input: WikiRunIdentityContext
): Promise<{ readonly record: ChatRunRecord; readonly context: RunContext }> => {
  const record = await runEffect(
    runs
      .get(input.runId)
      .pipe(
        Effect.mapError((cause) =>
          identityUnavailable(
            `Could not resolve this Run's writing identity: ${cause.message}`,
            cause instanceof RunQueryError
          )
        )
      ),
    input.signal
  )
  if (record === null || record.runId !== input.runId || record.sessionId !== input.sessionId)
    throw identityUnavailable("This Run has no matching durable writing identity.")
  const context = await decodeField(
    RunContextSchema,
    record.metadata["run_context"],
    input.signal,
    "This Run's admitted origin is invalid."
  )
  return { record, context }
}

export const memoryLocation = (memory: MemoryAuthority): WikiLocationAuthority => {
  switch (memory._tag) {
    case MEMORY_AUTHORITY.global:
    case MEMORY_AUTHORITY.capture:
      return GLOBAL_WIKI_LOCATION_AUTHORITY
    case MEMORY_AUTHORITY.space:
      return { _tag: "Space", spaceId: memory.space_id }
    case MEMORY_AUTHORITY.none:
      throw refusalError({
        what: "This run may not write Memory",
        rule: "boundary",
        instead: [{ kind: "report" }]
      })
  }
}

export const readRunCause = (
  runs: Pick<RunQueries["Service"], "cause">,
  input: Pick<WikiRunIdentityContext, "runId" | "signal">
): Promise<RunCause> =>
  runEffect(
    runs
      .cause(input.runId)
      .pipe(
        Effect.mapError((cause) =>
          identityUnavailable(`Could not resolve who caused this Run: ${cause.message}`, true)
        )
      ),
    input.signal
  )

export const agentOrigin = (sessionId: string, cause: RunCause): WikiCommitOrigin => ({
  kind: "agent",
  sessionId,
  chainDepth: cause.wakeDepth
})

export const writeIdentity = async (
  runs: Pick<RunQueries["Service"], "get" | "cause">,
  input: WikiRunIdentityContext
): Promise<WikiWriteIdentity> => {
  const { record, context } = await readWikiRun(runs, input)
  if (context.origin.kind === RUN_ORIGIN.unrecorded)
    throw identityUnavailable("This Run's writing origin was not recorded.")
  const authority = memoryLocation(input.authority.memory)
  if (
    context.origin.kind === RUN_ORIGIN.automation &&
    systemHandlerForAutomation(AutomationId.make(context.origin.automation_id))?.spec.handler ===
      SYSTEM_HANDLER.memoryCapture
  ) {
    const captureBatch = await decodeField(
      MemoryCaptureBatchIdentitySchema,
      record.metadata["memory_capture_batch"],
      input.signal,
      "This Memory Capture Run has no durable source batch identity."
    )
    return {
      actor: "memory:capture",
      origin: { kind: "capture", sessionId: captureBatch.sessionId },
      captureBatch,
      authority
    }
  }
  const cause = await readRunCause(runs, input)
  if (cause.automationId !== undefined) {
    const handler = systemHandlerForAutomation(AutomationId.make(cause.automationId))?.spec.handler
    const upkeep =
      handler === SYSTEM_HANDLER.wikiMaintenance || handler === SYSTEM_HANDLER.memoryDream
    return {
      actor: `Automation ${cause.automationId}`,
      origin: upkeep
        ? upkeepOrigin(cause.automationId, cause.wakeDepth)
        : automationOrigin(cause.automationId, cause.wakeDepth),
      captureBatch: null,
      authority
    }
  }
  if (context.origin.kind !== RUN_ORIGIN.chat)
    throw identityUnavailable("This Run's Automation is no longer recorded.")
  return {
    actor: "Agent",
    origin: agentOrigin(input.sessionId, cause),
    captureBatch: null,
    authority
  }
}
