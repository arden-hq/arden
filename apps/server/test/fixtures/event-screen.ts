import { Effect, Schema } from "effect"
import { makeHandlerScreen, type HandlerScreen } from "../../src/automations/handler-screen.js"
import {
  StructuredCompletionError,
  type StructuredCompletion
} from "../../src/models/structured-completion.js"
import {
  AutomationEventHandlers,
  type HandlerScreenEvent,
  type HandlerScreenInput
} from "../../src/persistence/automations/event-handlers.js"
import {
  AutomationId,
  CHECK_IN_AUTOMATION_ID,
  EVENTS_AUTOMATION_ID
} from "../../src/persistence/automations/model.js"
import type {
  AutomationJobLeaseRef,
  AutomationStoreError
} from "../../src/persistence/automations/store.js"

export type ScreenCompletion = Pick<StructuredCompletion["Service"], "run">

export const answering = (
  answer: (input: {
    readonly user: string
    readonly system: string
    readonly outputName: string
  }) => unknown,
  calls: Array<string>
): ScreenCompletion => ({
  run: (input) => {
    calls.push(input.user)
    return Schema.decodeUnknownEffect(input.output)(answer(input)).pipe(
      Effect.mapError(
        (cause) =>
          new StructuredCompletionError({ reason: "invalid_output", message: "bad", cause })
      )
    )
  }
})

export const failing = (message: string): ScreenCompletion => ({
  run: () => Effect.fail(new StructuredCompletionError({ reason: "unavailable", message }))
})

export const screenEvent = (
  key: string,
  options: {
    readonly payload?: HandlerScreenEvent["payload"]
    readonly prompt?: string
    readonly conditions?: HandlerScreenEvent["conditions"]
  } = {}
): HandlerScreenEvent => ({
  key,
  eventType: "email.received",
  payload: options.payload ?? {},
  prompt: options.prompt ?? `Mail ${key}`,
  event: {
    event_type: "email.received",
    title: options.prompt ?? `Mail ${key}`,
    link: { kind: "none" }
  },
  conditions: options.conditions
})

export const screenLease = (handler: "events" | "check_in"): AutomationJobLeaseRef => ({
  id: "7",
  token: "lease-7",
  attempt: 1,
  leasedAt: 1_000,
  expiresAt: 31_000,
  payload: {
    purpose: "system",
    automationId: AutomationId.make(
      handler === "events" ? EVENTS_AUTOMATION_ID : CHECK_IN_AUTOMATION_ID
    ),
    taskItemId: null,
    name: handler === "events" ? "Events" : "Check-in",
    automationRunId: 42,
    sessionId: null,
    model: null,
    chatKind: "own",
    contextMode: "fresh",
    chatRun: null,
    occurrence: "event",
    triggeringChange: null,
    handler
  }
})

export const handlersFor = (input: HandlerScreenInput): AutomationEventHandlers["Service"] =>
  AutomationEventHandlers.of({
    get: () => Effect.succeed(input.handler),
    set: () => Effect.succeed(input.handler),
    screenInput: () => Effect.succeed(input)
  })

export const screenWith = (
  handlers: AutomationEventHandlers["Service"],
  completion: ScreenCompletion,
  owner?: string
): ((
  job: AutomationJobLeaseRef
) => Effect.Effect<HandlerScreen | undefined, AutomationStoreError>) =>
  makeHandlerScreen({
    handlers,
    kv: undefined,
    completion,
    ownerOf: () => Effect.succeed(owner)
  })

export const storedScreen = (
  completion: ScreenCompletion,
  job: AutomationJobLeaseRef
): Effect.Effect<HandlerScreen | undefined, AutomationStoreError, AutomationEventHandlers> =>
  Effect.gen(function* () {
    const handlers = yield* AutomationEventHandlers
    return yield* screenWith(handlers, completion)(job)
  })
