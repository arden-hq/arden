import { Effect, Schema } from "effect"
import type { HandlerScreenEvent } from "../persistence/automations/event-handlers.js"
import { executeCodeMode, prepareQuickJsAsyncBody } from "../workflows/runtime/code-mode-runtime.js"

const HANDLER_CPU_MS = 2_000
const HANDLER_MAX_DECISIONS = 4
export const EVENT_DECIDER_TIMEOUT_MS = 20_000
const HANDLER_TIMEOUT_MS = HANDLER_CPU_MS + HANDLER_MAX_DECISIONS * EVENT_DECIDER_TIMEOUT_MS
const MAX_BRIEF_CHARS = 500
const RPC_DECIDE = "__handler_decide"
const RUNTIME_NAME = "Event handler"

export type HandlerVerdict =
  | { readonly wake: false }
  | { readonly wake: true; readonly brief: string | undefined }

export type HandlerDecide = (input: {
  readonly question: string
  readonly over: string
  readonly signal: AbortSignal
}) => Promise<boolean>

const VerdictSchema = Schema.Union([
  Schema.Boolean,
  Schema.Struct({ wake: Schema.Literal(false) }),
  Schema.Struct({
    wake: Schema.Literal(true),
    brief: Schema.optionalKey(
      Schema.NullOr(Schema.String.check(Schema.isMaxLength(MAX_BRIEF_CHARS)))
    )
  })
])

const decodeVerdict = Schema.decodeUnknownOption(VerdictSchema)

const handlerHarness = (input: {
  readonly code: string
  readonly event: HandlerScreenEvent
  readonly env: Readonly<Record<string, Schema.Json>>
  readonly now: number
}): string => `
    const __rpc = globalThis.tools.call;
    delete globalThis.tools;
    const __freeze = (value) => {
      if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
        for (const key of Object.keys(value)) __freeze(value[key]);
        Object.freeze(value);
      }
      return value;
    };
    const __AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const event = __freeze(JSON.parse(${JSON.stringify(
      JSON.stringify({ ...input.event.payload, type: input.event.eventType })
    )}));
    const env = __freeze(JSON.parse(${JSON.stringify(JSON.stringify(input.env))}));
    const __now = ${input.now};
    const __text = ${JSON.stringify(input.event.prompt)};
    const now = () => __now;
    const decider = async (question, over) => {
      const text = over === undefined ? __text : typeof over === "string" ? over : JSON.stringify(over);
      return (await __rpc("${RPC_DECIDE}", { question: String(question), over: String(text) })) === true;
    };
    const __handler = new __AsyncFunction("event", "context", "env", "now", "decider", ${JSON.stringify('"use strict";\n')} + ${JSON.stringify(input.code)});
    const __result = await __handler(event, Object.freeze({ env, now, decider }), env, now, decider);
    return __result === undefined ? null : __result;
  `

export const conditionHandler = (conditions: readonly [string, ...Array<string>]): string => {
  const [only, ...more] = conditions
  const question =
    more.length === 0
      ? `The event matches this condition: ${only}`
      : `The event matches at least one of these conditions:\n${conditions.map((condition) => `- ${condition}`).join("\n")}`
  return `return { wake: await decider(${JSON.stringify(question)}) };`
}

export const checkEventHandler = async (code: string): Promise<string | undefined> => {
  const prepared = await prepareQuickJsAsyncBody(code)
  return prepared.ok ? undefined : prepared.message
}

export const runEventHandler = async (input: {
  readonly code: string
  readonly event: HandlerScreenEvent
  readonly env: Readonly<Record<string, Schema.Json>>
  readonly now: number
  readonly decide: HandlerDecide
  readonly signal: AbortSignal
}): Promise<HandlerVerdict> => {
  const prepared = await prepareQuickJsAsyncBody(input.code)
  if (!prepared.ok) throw new Error(`The event handler does not parse: ${prepared.message}`)
  let decisionFailure: { readonly cause: unknown } | undefined
  const outcome = await executeCodeMode({
    harness: handlerHarness({ ...input, code: prepared.code }),
    signal: input.signal,
    timeoutMs: HANDLER_TIMEOUT_MS,
    maxTotalCpuMs: HANDLER_CPU_MS,
    maxCalls: HANDLER_MAX_DECISIONS,
    maxConcurrency: 1,
    runtimeName: RUNTIME_NAME,
    nowMs: input.now,
    call: async ({ name, args, signal }) => {
      if (name !== RPC_DECIDE) throw new Error(`${name} is not available in an event handler`)
      const question = args["question"]
      const over = args["over"]
      if (typeof question !== "string" || typeof over !== "string")
        throw new Error("decider expects a question and the text it is about")
      try {
        return await Effect.runPromise(
          Effect.tryPromise({
            try: (decisionSignal) => input.decide({ question, over, signal: decisionSignal }),
            catch: (cause) => cause
          }).pipe(Effect.timeout(EVENT_DECIDER_TIMEOUT_MS)),
          { signal }
        )
      } catch (cause) {
        decisionFailure ??= { cause }
        throw cause
      }
    }
  })
  if (outcome.status === "failed") throw new Error(`The event handler failed: ${outcome.error}`)
  if (decisionFailure !== undefined)
    throw new Error("The event handler's decider failed", decisionFailure)
  const verdict = decodeVerdict(outcome.value)
  if (verdict._tag === "None")
    throw new Error(
      `The event handler must return { wake: false } or { wake: true, brief } with a brief of at most ${MAX_BRIEF_CHARS} characters`
    )
  const value = verdict.value
  if (typeof value === "boolean") return value ? { wake: true, brief: undefined } : { wake: false }
  if (!value.wake) return { wake: false }
  const brief = value.brief?.trim()
  return { wake: true, brief: brief === undefined || brief === "" ? undefined : brief }
}
