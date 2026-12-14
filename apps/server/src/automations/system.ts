import { Effect } from "effect"
import type { ChatMessage } from "../chat/message.js"
import {
  handlerItemClientId,
  type HandlerItem,
  type HandlerItemInput,
  type HandlerItemKind
} from "../persistence/automations/handler-item.js"
import type { AutomationHandlerItems } from "../persistence/automations/handler-items.js"
import {
  SYSTEM_HANDLER,
  isSystemHandlerId,
  type AutomationId,
  type SystemAutomationSpec,
  type SystemHandlerId
} from "../persistence/automations/model.js"
import { OBSERVED_RUN, type TerminalAutomationChatRun } from "../persistence/automations/queue.js"
import type { AutomationJobLease } from "../persistence/automations/store.js"
import { EXECUTION_OUTCOME } from "../persistence/runs/outcome-verdict.js"
import { dailySummaryHandler } from "./handlers/daily-summary.js"
import { postPrepHandler } from "./handlers/post-prep.js"
import {
  chatSummariesHandler,
  checkInHandler,
  eventsHandler,
  memoryCaptureHandler,
  memoryDreamHandler,
  wikiMaintenanceHandler
} from "./handlers/system-handlers.js"
import {
  retried,
  startAutomationRun,
  type AwaitAutomationRun,
  type DescribedHandlerOutcome,
  type HandlerItemOutcome,
  type HandlerItemRunner,
  type SystemAutomationHandler
} from "./runner.js"

export const SYSTEM_HANDLERS: { readonly [Id in SystemHandlerId]: SystemAutomationHandler<Id> } = {
  memory_capture: memoryCaptureHandler,
  memory_dream: memoryDreamHandler,
  daily_summary: dailySummaryHandler,
  wiki_maintenance: wikiMaintenanceHandler,
  chat_summaries: chatSummariesHandler,
  events: eventsHandler,
  check_in: checkInHandler,
  post_prep: postPrepHandler
}

const handlers: ReadonlyArray<SystemAutomationHandler> = Object.values(SYSTEM_HANDLER).map(
  (id) => SYSTEM_HANDLERS[id]
)

export const SYSTEM_AUTOMATION_SPECS: ReadonlyArray<SystemAutomationSpec> = handlers.map(
  (handler) => handler.spec
)

export const systemSpec = (handler: string): SystemAutomationSpec | undefined =>
  isSystemHandlerId(handler) ? SYSTEM_HANDLERS[handler].spec : undefined

export const systemHandlerForAutomation = (
  automationId: AutomationId | null
): SystemAutomationHandler | undefined =>
  handlers.find((handler) => handler.spec.automationId === automationId)

const itemOwners = new Map<HandlerItemKind, SystemHandlerId>()
for (const handler of handlers) {
  if (handler.item === undefined) continue
  const owner = itemOwners.get(handler.item.kind)
  if (owner !== undefined) {
    throw new Error(
      `Handler item kind "${handler.item.kind}" has two owners: ${owner}, ${handler.spec.handler}`
    )
  }
  itemOwners.set(handler.item.kind, handler.spec.handler)
}

export const handlerItemOwner = (kind: HandlerItemKind): SystemHandlerId => {
  const owner = itemOwners.get(kind)
  if (owner === undefined) throw new Error(`No system handler owns "${kind}" handler items`)
  return owner
}

export const handlerItemPrompt = (input: HandlerItemInput): string => {
  const text = SYSTEM_HANDLERS[handlerItemOwner(input.data.kind)].item?.text(input.data)
  if (text === undefined)
    throw new Error(`No system handler renders "${input.data.kind}" handler items`)
  return `${input.instructions}\n\n${text}`
}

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
