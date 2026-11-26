import { ModelRequestMiddlewareError, toToolFailure } from "../errors.js"
import type {
  ToolCallMiddleware,
  ToolCallNext,
  ToolCallRequest,
  ToolDeclaration,
  ToolResult
} from "../contracts/tools.js"
import {
  CANONICAL_HISTORY_RESULT,
  ToolChoice,
  type CanonicalHistoryContext,
  type CanonicalHistoryStep,
  type CanonicalHistoryStepResult,
  type CompletionResponse,
  type ModelRequest,
  type ModelRequestProjection
} from "../contracts/provider.js"
import { decodeMessages } from "../internal/validate.js"
import type { HistoryBuffer } from "./history-journal.js"
import { carryLoadedTools } from "./tool-records.js"
import { errorMessage } from "@arden-hq/std/errors"
import { isRecord } from "@arden-hq/std/json"

const toolChoices = new Set<unknown>(Object.values(ToolChoice))

const isDeclarationList = (value: unknown): boolean =>
  Array.isArray(value) && value.every((tool) => isRecord(tool) && typeof tool.name === "string")

const checkCanonicalHistoryResult = (value: unknown): CanonicalHistoryStepResult => {
  if (!isRecord(value) || (value.toolChoice !== undefined && !toolChoices.has(value.toolChoice))) {
    throw new ModelRequestMiddlewareError(
      "canonical history step failed: step must return a structurally valid result"
    )
  }
  switch (value.kind) {
    case CANONICAL_HISTORY_RESULT.unchanged:
      return value as unknown as CanonicalHistoryStepResult
    case CANONICAL_HISTORY_RESULT.append:
      if (Array.isArray(value.messages)) return value as unknown as CanonicalHistoryStepResult
      break
    case CANONICAL_HISTORY_RESULT.replace:
      if (
        Array.isArray(value.messages) &&
        (value.overflowAnswered === undefined || value.overflowAnswered === true)
      ) {
        return value as unknown as CanonicalHistoryStepResult
      }
      break
  }
  throw new ModelRequestMiddlewareError(
    "canonical history step failed: step must return a structurally valid result"
  )
}

const runCanonicalHistoryStep = async (
  step: CanonicalHistoryStep,
  context: CanonicalHistoryContext
): Promise<CanonicalHistoryStepResult> => {
  try {
    return checkCanonicalHistoryResult(await step(context))
  } catch (cause) {
    if (cause instanceof ModelRequestMiddlewareError) throw cause
    throw new ModelRequestMiddlewareError(
      `canonical history step failed: ${errorMessage(cause)}`,
      cause
    )
  }
}

export const applyCanonicalHistorySteps = async (input: {
  readonly steps: ReadonlyArray<CanonicalHistoryStep>
  readonly step: number
  readonly history: HistoryBuffer
  readonly model: string
  readonly toolChoice: ToolChoice
  readonly reasoningEffort?: string
  readonly previousResponse: CompletionResponse | null
  readonly contextOverflow: boolean
  readonly loaded: ReadonlySet<string>
  readonly activeDeferred: ReadonlyArray<ToolDeclaration>
}): Promise<{ readonly toolChoice: ToolChoice; readonly overflowAnswered: boolean }> => {
  let toolChoice = input.toolChoice
  let pendingOverflow = input.contextOverflow
  let overflowAnswered = false
  for (const step of input.steps) {
    const result = await runCanonicalHistoryStep(step, {
      step: input.step,
      messages: input.history.messages,
      model: input.model,
      toolChoice,
      ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
      previousResponse: input.previousResponse,
      ...(pendingOverflow ? { contextOverflow: true as const } : {})
    })
    switch (result.kind) {
      case CANONICAL_HISTORY_RESULT.unchanged:
        break
      case CANONICAL_HISTORY_RESULT.append:
        if (result.messages.length > 0) input.history.append(...result.messages)
        break
      case CANONICAL_HISTORY_RESULT.replace:
        input.history.replace(
          carryLoadedTools(decodeMessages(result.messages), input.loaded, input.activeDeferred)
        )
        if (result.overflowAnswered === true) {
          overflowAnswered = true
          pendingOverflow = false
        }
        break
      default: {
        const _exhaustive: never = result
        return _exhaustive
      }
    }
    if (result.toolChoice !== undefined) toolChoice = result.toolChoice
  }
  return { toolChoice, overflowAnswered }
}

const checkModelRequest = (value: unknown): ModelRequest => {
  if (
    !isRecord(value) ||
    !Number.isInteger(value.step) ||
    !Array.isArray(value.messages) ||
    typeof value.model !== "string" ||
    !isDeclarationList(value.tools) ||
    !isDeclarationList(value.deferredTools) ||
    !toolChoices.has(value.toolChoice) ||
    (value.maxOutputTokens !== undefined &&
      (!Number.isInteger(value.maxOutputTokens) || (value.maxOutputTokens as number) < 1)) ||
    (value.reasoningEffort !== undefined && typeof value.reasoningEffort !== "string") ||
    (value.cacheScope !== undefined && typeof value.cacheScope !== "string")
  ) {
    throw new ModelRequestMiddlewareError(
      "model request projection failed: projection must return a structurally valid model request"
    )
  }
  return value as unknown as ModelRequest
}

export const applyModelRequestProjections = async (
  request: ModelRequest,
  projections: ReadonlyArray<ModelRequestProjection>
): Promise<ModelRequest> => {
  let current = request
  for (const project of projections) {
    try {
      current = checkModelRequest(await project(current))
    } catch (cause) {
      if (cause instanceof ModelRequestMiddlewareError) throw cause
      throw new ModelRequestMiddlewareError(
        `model request projection failed: ${errorMessage(cause)}`,
        cause
      )
    }
  }
  return current
}

export const applyToolCallMiddleware = async (
  request: ToolCallRequest,
  terminal: ToolCallNext,
  middleware: ReadonlyArray<ToolCallMiddleware>
): Promise<ToolResult> => {
  const dispatch = (index: number, current: ToolCallRequest): Promise<ToolResult> => {
    const currentMiddleware = middleware[index]
    return currentMiddleware === undefined
      ? Promise.resolve(terminal(current))
      : Promise.resolve(
          currentMiddleware(current, (nextRequest) => dispatch(index + 1, nextRequest))
        )
  }
  try {
    return await dispatch(0, request)
  } catch (cause) {
    throw toToolFailure(cause)
  }
}
