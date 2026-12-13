import { Effect, Option, Schema } from "effect"
import { JsonObjectSchema } from "../persistence/json.js"
import { cleanApprovalDraft } from "../persistence/tools/approval-draft.js"
import type { DeferredToolCalls } from "../persistence/tools/deferred.js"
import type { ApprovalGatePolicy } from "./approval-gate.js"
import { runEffect } from "./tool-kit.js"

export const deferApproval =
  (deferred: DeferredToolCalls["Service"]): ApprovalGatePolicy["defer"] =>
  ({ run: current, toolCallId, name, args, changesState, prompt }) =>
    runEffect(
      Effect.gen(function* () {
        const decoded = Schema.decodeUnknownOption(JsonObjectSchema)(args)
        if (Option.isNone(decoded))
          return yield* Effect.die(new Error(`${name} arguments are not JSON`))
        const presentation = cleanApprovalDraft(prompt.presentation)
        return yield* deferred.defer({
          call: {
            runId: current.runId,
            sessionId: current.sessionId,
            toolCallId,
            toolName: name,
            arguments: decoded.value,
            changesState,
            data: prompt.data
          },
          prompt: {
            ...(prompt.preview === undefined ? {} : { preview: prompt.preview }),
            ...(prompt.diff === undefined ? {} : { diff: prompt.diff }),
            ...(prompt.data === undefined ? {} : { data: prompt.data }),
            ...(presentation === undefined ? {} : { presentation })
          }
        })
      })
    )
