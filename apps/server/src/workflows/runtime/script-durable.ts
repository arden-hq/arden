import { errorMessage } from "@arden-hq/std/errors"
import type { Schema } from "effect"
import {
  SCRIPT_WAIT_KIND,
  SCRIPT_WAIT_STATE,
  type ScriptEventFilter,
  type ScriptKvOp,
  type ScriptSegment,
  type ScriptScratchEntry,
  type ScriptWaitSpec,
  type ScriptWaitState
} from "../../persistence/scripts/durable.js"
import { isParsedObject } from "../../persistence/json.js"

const MAX_TOPIC_LENGTH = 200

export const scriptSegmentPrefix = (segment: number): string =>
  segment === 0 ? "" : `~s${segment}:`

export type ScriptSuspension =
  | {
      readonly kind: "wait"
      readonly wait: ScriptWaitSpec
    }
  | { readonly kind: "continued"; readonly segment: number }

export class ScriptSuspended extends Error {
  constructor(readonly suspension: ScriptSuspension) {
    super(
      suspension.kind === "wait"
        ? "The script is waiting and will resume on its own"
        : `The script continued as segment ${suspension.segment}`
    )
  }
}

export interface ScriptDurableHost {
  readonly segment: number
  readonly scratchSnapshot: () => Promise<ReadonlyArray<ScriptScratchEntry>>
  readonly now: (seq: number) => Promise<number>
  readonly wait: (seq: number, spec: ScriptWaitSpec) => Promise<ScriptWaitState>
  readonly continueAsNew: (
    nextInput: Readonly<Record<string, Schema.Json>>,
    stage: () => Promise<ReadonlyArray<ScriptKvOp>>
  ) => Promise<ScriptSegment>
  readonly step: (seq: number, op: string, run: () => Promise<Schema.Json>) => Promise<Schema.Json>
}

const durableResult = (value: Schema.Json) =>
  ({ kind: "script_durable_result", status: "succeeded", value }) as const

const durableFailure = (message: string) =>
  ({ kind: "script_durable_result", status: "failed", message }) as const

const parseWakeTime = (value: Schema.Json | undefined, label: string): number => {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 8.64e15)
    return Math.trunc(value)
  if (typeof value === "string") {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed) && parsed >= 0) return parsed
  }
  throw new TypeError(`${label} must be epoch milliseconds or an ISO-8601 time`)
}

const eventFilter = (value: Schema.Json | undefined): ScriptEventFilter => {
  if (!isParsedObject(value)) throw new TypeError("waitForEvent expects { topic, match? }")
  const topic = value["topic"]
  if (typeof topic !== "string" || topic.trim() === "" || topic.length > MAX_TOPIC_LENGTH)
    throw new TypeError(`waitForEvent topic must be 1-${MAX_TOPIC_LENGTH} characters`)
  const match = value["match"]
  if (match !== undefined && match !== null && !isParsedObject(match))
    throw new TypeError("waitForEvent match must be an object of field values")
  return { topic: topic.trim(), match: isParsedObject(match) ? match : {} }
}

const waitSpec = (request: Readonly<Record<string, Schema.Json>>): ScriptWaitSpec => {
  if (request["kind"] === SCRIPT_WAIT_KIND.sleep)
    return { kind: SCRIPT_WAIT_KIND.sleep, wakeAtMs: parseWakeTime(request["at"], "sleepUntil") }
  const until = request["until"]
  return {
    kind: SCRIPT_WAIT_KIND.event,
    filter: eventFilter(request["filter"]),
    timeoutAtMs:
      until === undefined || until === null ? undefined : parseWakeTime(until, "waitForEvent until")
  }
}

interface DurableRpc {
  readonly isTransitionPending: () => boolean
  readonly now: () => Promise<Schema.Json>
  readonly wait: (
    request: Readonly<Record<string, Schema.Json>>,
    busy: boolean
  ) => Promise<Schema.Json>
  readonly continueAsNew: (
    request: Readonly<Record<string, Schema.Json>>,
    busy: boolean
  ) => Promise<Schema.Json>
}

export const makeDurableRpc = (input: {
  readonly host: ScriptDurableHost | undefined
  readonly suspend: (suspension: ScriptSuspension) => void
  readonly beforeContinue: () => Promise<ReadonlyArray<ScriptKvOp>>
}): DurableRpc => {
  let clockSeq = 0
  let waitSeq = 0
  let transition = false
  const unavailable = (api: string) =>
    Promise.resolve(
      durableFailure(
        `${api} runs only in a top-level Code Mode script of a chat; sub-scripts and research scripts cannot wait or read the durable clock`
      )
    )
  const pending = new Promise<never>(() => undefined)
  const now = async (): Promise<Schema.Json> => {
    if (input.host === undefined) return unavailable("now()")
    try {
      return durableResult(await input.host.now(clockSeq++))
    } catch (cause) {
      return durableFailure(errorMessage(cause, "The durable clock is unavailable"))
    }
  }
  const wait = async (
    request: Readonly<Record<string, Schema.Json>>,
    busy: boolean
  ): Promise<Schema.Json> => {
    if (input.host === undefined)
      return unavailable(request["kind"] === SCRIPT_WAIT_KIND.sleep ? "sleepUntil" : "waitForEvent")
    if (transition) return durableFailure("Await the current wait before starting another")
    if (busy) return durableFailure("Await active tools, agents and ctx calls before waiting")
    transition = true
    try {
      const spec = waitSpec(request)
      const state = await input.host.wait(waitSeq++, spec)
      if (state.kind === SCRIPT_WAIT_STATE.settled) return durableResult(state.result)
      input.suspend({ kind: "wait", wait: spec })
      return pending
    } catch (cause) {
      return durableFailure(errorMessage(cause, "The script could not wait"))
    } finally {
      transition = false
    }
  }
  const continueAsNew = async (
    request: Readonly<Record<string, Schema.Json>>,
    busy: boolean
  ): Promise<Schema.Json> => {
    if (input.host === undefined) return unavailable("continueAsNew")
    const next = request["input"] ?? {}
    if (!isParsedObject(next)) return durableFailure("continueAsNew input must be a JSON object")
    if (transition) return durableFailure("Await the current wait before continuing as new")
    if (busy)
      return durableFailure("Await active tools, agents and ctx calls before continuing as new")
    transition = true
    try {
      const segment = await input.host.continueAsNew(next, input.beforeContinue)
      input.suspend({ kind: "continued", segment: segment.segment })
      return pending
    } catch (cause) {
      return durableFailure(errorMessage(cause, "The script could not continue as new"))
    } finally {
      transition = false
    }
  }
  return { isTransitionPending: () => transition, now, wait, continueAsNew }
}
