import { CONTEXT_COMPACTION_STATUS } from "@arden-hq/protocol/context"
import { CONTEXT_COMPACTION_FAILURE } from "../../context/service.js"
import { Effect } from "effect"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import {
  ContextCompaction,
  ContextCompactionError,
  type ManualCompactionResult
} from "../../context/service.js"
import { ArdenApi } from "../api.js"
import { storeErrorToHttp } from "../errors.js"

const mapError = (cause: ContextCompactionError) => {
  if (cause.reason === CONTEXT_COMPACTION_FAILURE.provider)
    return new HttpApiError.ServiceUnavailable({})
  return storeErrorToHttp({ reason: cause.reason, message: cause.message })
}

const response = (result: ManualCompactionResult) => {
  switch (result.status) {
    case CONTEXT_COMPACTION_STATUS.noSession:
      return result
    case CONTEXT_COMPACTION_STATUS.nothingToCompact:
      return {
        status: result.status,
        message: result.message,
        message_count: result.messageCount
      } as const
    case CONTEXT_COMPACTION_STATUS.compacted:
      return {
        status: result.status,
        message: result.message,
        before_messages: result.beforeMessages,
        after_messages: result.afterMessages,
        messages_compressed: result.messagesCompressed
      } as const
  }
}

export const ContextHandlers = HttpApiBuilder.group(
  ArdenApi,
  "context",
  Effect.fn(function* (handlers) {
    const compaction = yield* ContextCompaction
    return handlers.handle("compact", ({ payload }) =>
      compaction.manual(payload.session_id).pipe(Effect.map(response), Effect.mapError(mapError))
    )
  })
)
