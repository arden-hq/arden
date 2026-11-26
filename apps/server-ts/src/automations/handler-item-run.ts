import {
  OBSERVED_RUN,
  type AutomationBlockedReport,
  type TerminalAutomationChatRun
} from "../persistence/automations/queue.js"
import { Effect } from "effect"
import type { ChatMessage } from "../chat/message.js"
import type { AutomationJobLease } from "../persistence/automations/store.js"
import type { AutomationHandlerItems } from "../persistence/automations/handler-items.js"
import { handlerItemClientId, type HandlerItem } from "../persistence/automations/handler-item.js"
import { EXECUTION_OUTCOME } from "../persistence/runs/outcome-verdict.js"
import { handlerItemPrompt } from "./system.js"
import { retried } from "./job-run.js"
import { startAutomationRun, type AwaitAutomationRun } from "./runner.js"

type DescribedHandlerOutcome =
  | {
      readonly state: typeof EXECUTION_OUTCOME.finished | typeof EXECUTION_OUTCOME.silent
      readonly detail: null
      readonly blocked: null
    }
  | {
      readonly state: typeof EXECUTION_OUTCOME.cancelled | typeof EXECUTION_OUTCOME.failed
      readonly detail: string | null
      readonly blocked: null
    }
  | {
      readonly state: typeof EXECUTION_OUTCOME.blocked
      readonly detail: string
      readonly blocked: AutomationBlockedReport
    }

type HandlerItemOutcome = DescribedHandlerOutcome & {
  readonly item: HandlerItem & { readonly runId: string }
  readonly result: string | null
}
export type HandlerItemRunner = (
  job: AutomationJobLease,
  item: HandlerItem
) => Effect.Effect<HandlerItemOutcome, Error>

export const makeHandlerItemRunner = (services: {
  readonly chat: Pick<ChatMessage["Service"], "startAutomation">
  readonly handlerItems: Pick<AutomationHandlerItems["Service"], "retryHandlerItem">
  readonly awaitRun: AwaitAutomationRun
}): HandlerItemRunner =>
  Effect.fn("HandlerItemRunner")(function* (
    job: AutomationJobLease,
    initial: HandlerItem
  ): Effect.fn.Return<HandlerItemOutcome, Error> {
    let item = initial
    const run = Effect.fn("HandlerItemRunner.run")(function* () {
      let runId = item.runId
      if (runId === null) {
        const receipt = yield* startAutomationRun(services.chat, job, {
          handlerItem: { id: item.id, attempt: item.attempt },
          sessionId: item.input.sessionId,
          clientId: handlerItemClientId(item),
          prompt: handlerItemPrompt(item.input),
          name: item.input.name
        })
        if (receipt.runId === null) throw new Error("Handler Chat Run has no identity")
        runId = receipt.runId
      }
      return { ...(yield* services.awaitRun(runId)), runId }
    })
    const observed = yield* retried(yield* run(), item.attempt, () =>
      services.handlerItems.retryHandlerItem(job, item).pipe(
        Effect.flatMap((next) => {
          item = next
          return run()
        })
      )
    )
    return {
      item: { ...item, runId: observed.runId },
      result: observed.result,
      ...describeOutcome(observed)
    }
  })

const describeOutcome = (observed: TerminalAutomationChatRun): DescribedHandlerOutcome => {
  if (observed.status === OBSERVED_RUN.cancelled)
    return { state: EXECUTION_OUTCOME.cancelled, detail: observed.error, blocked: null }
  if (observed.status === OBSERVED_RUN.failed)
    return { state: EXECUTION_OUTCOME.failed, detail: observed.error, blocked: null }
  if (observed.blocked !== null)
    return {
      state: EXECUTION_OUTCOME.blocked,
      detail: observed.blocked.reason,
      blocked: observed.blocked
    }
  return {
    state: observed.wrote ? EXECUTION_OUTCOME.finished : EXECUTION_OUTCOME.silent,
    detail: null,
    blocked: null
  }
}
