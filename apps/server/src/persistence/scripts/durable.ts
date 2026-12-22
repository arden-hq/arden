import { Context, Schema, type Effect } from "effect"
import type { ScriptEventAccess, ScriptEventReach } from "./event-access.js"
import type { ScriptOrigin } from "./journal.js"
import type { SavedScriptStateSnapshot, ScriptStateBatchEntry } from "./saved-store.js"

export const SCRIPT_SCRATCH_LIMITS = {
  keys: 64,
  keyLength: 256,
  valueBytes: 512 * 1024,
  sessionBytes: 8 * 1024 * 1024
} as const

export const SCRIPT_WAIT_KIND = { sleep: "sleep", event: "event" } as const

export interface ScriptEventFilter {
  readonly topic: string
  readonly match: Readonly<Record<string, Schema.Json>>
}

export type ScriptWaitSpec =
  | { readonly kind: typeof SCRIPT_WAIT_KIND.sleep; readonly wakeAtMs: number }
  | {
      readonly kind: typeof SCRIPT_WAIT_KIND.event
      readonly filter: ScriptEventFilter
      readonly timeoutAtMs: number | undefined
    }

export const ScriptWaitResultSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("woke"), at: Schema.Number }),
  Schema.Struct({
    kind: Schema.Literal("event"),
    event: Schema.Struct({
      seq: Schema.Number,
      topic: Schema.String,
      at: Schema.String,
      payload: Schema.Record(Schema.String, Schema.Json)
    })
  }),
  Schema.Struct({ kind: Schema.Literal("timeout"), at: Schema.Number })
])

export type ScriptWaitResult = typeof ScriptWaitResultSchema.Type

export const SCRIPT_WAIT_STATE = { settled: "settled", waiting: "waiting" } as const

export type ScriptWaitState =
  | { readonly kind: typeof SCRIPT_WAIT_STATE.settled; readonly result: ScriptWaitResult }
  | { readonly kind: typeof SCRIPT_WAIT_STATE.waiting }

export type ScriptStepRecord =
  | { readonly kind: "recorded"; readonly result: Schema.Json }
  | { readonly kind: "absent" }

export interface ScriptSegment {
  readonly segment: number
  readonly input: Readonly<Record<string, Schema.Json>> | undefined
}

export const SCRIPT_PARKING = { none: "none", waiting: "waiting", woken: "woken" } as const

export type ScriptParking = (typeof SCRIPT_PARKING)[keyof typeof SCRIPT_PARKING]

export interface ScriptDurableOrigin {
  readonly ref: string
  readonly sessionId: string
  readonly origin?: ScriptOrigin
}

export interface ScriptCallOrigin {
  readonly ref: string
  readonly sessionId: string
  readonly origin: ScriptOrigin
}

export interface ScriptDecisionWrite extends ScriptCallOrigin {
  readonly segment: number
  readonly key: string
  readonly value: Schema.Json
  readonly now: number
}

export interface ScriptWakeSweep {
  readonly woken: ReadonlyArray<string>
  readonly nextWakeAt: number | undefined
}

export class ScriptDurabilityError extends Schema.TaggedError<ScriptDurabilityError>()(
  "ScriptDurabilityError",
  {
    reason: Schema.Literals(["invalid", "conflict", "storage"]),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

export interface ScriptSegmentWrites {
  readonly scratch: ReadonlyArray<ScriptKvOp>
  readonly saved: ReadonlyArray<ScriptStateBatchEntry>
}

export class ScriptDurability extends Context.Service<
  ScriptDurability,
  {
    readonly segment: (
      origin: ScriptDurableOrigin
    ) => Effect.Effect<ScriptSegment, ScriptDurabilityError>
    readonly scratchSnapshot: (
      input: ScriptDurableOrigin & { readonly segment: number; readonly now: number }
    ) => Effect.Effect<ReadonlyArray<ScriptScratchEntry>, ScriptDurabilityError>
    readonly savedStateSnapshot: (
      input: ScriptDurableOrigin & {
        readonly segment: number
        readonly now: number
        readonly slug: string
      }
    ) => Effect.Effect<SavedScriptStateSnapshot, ScriptDurabilityError>
    readonly readClock: (
      input: ScriptDurableOrigin & {
        readonly segment: number
        readonly seq: number
        readonly now: number
      }
    ) => Effect.Effect<number, ScriptDurabilityError>
    readonly step: (
      input: ScriptDurableOrigin & {
        readonly segment: number
        readonly seq: number
        readonly op: string
        readonly now: number
      }
    ) => Effect.Effect<ScriptStepRecord, ScriptDurabilityError>
    readonly recordStep: (
      input: ScriptDurableOrigin & {
        readonly segment: number
        readonly seq: number
        readonly op: string
        readonly result: Schema.Json
        readonly now: number
      }
    ) => Effect.Effect<Schema.Json, ScriptDurabilityError>
    readonly wait: (
      input: ScriptDurableOrigin & {
        readonly segment: number
        readonly seq: number
        readonly spec: ScriptWaitSpec
        readonly decisions?: ReadonlyMap<string, Schema.Json> | undefined
        readonly reach: ScriptEventReach
        readonly now: number
      }
    ) => Effect.Effect<ScriptWaitState, ScriptDurabilityError>
    readonly rollOver: (
      input: ScriptDurableOrigin & {
        readonly segment: number
        readonly nextInput: Readonly<Record<string, Schema.Json>>
        readonly writes?: ScriptSegmentWrites
        readonly now: number
      }
    ) => Effect.Effect<ScriptSegment, ScriptDurabilityError>
    readonly sweep: (now: number) => Effect.Effect<ScriptWakeSweep, ScriptDurabilityError>
    readonly waitingOn: (topic: string) => Effect.Effect<boolean, ScriptDurabilityError>
    readonly parking: (ref: string) => Effect.Effect<ScriptParking, ScriptDurabilityError>
    readonly release: (
      ref: string,
      owner?: { readonly sessionId: string; readonly origin: ScriptOrigin }
    ) => Effect.Effect<void, ScriptDurabilityError>
    readonly decisions: (input: {
      readonly ref: string
      readonly sessionId: string
      readonly origin: ScriptOrigin
      readonly segment: number
    }) => Effect.Effect<
      ReadonlyArray<{ readonly key: string; readonly value: Schema.Json }>,
      ScriptDurabilityError
    >
    readonly recordDecision: (
      input: ScriptDecisionWrite
    ) => Effect.Effect<void, ScriptDurabilityError>
    readonly variables: (
      origin: ScriptCallOrigin
    ) => Effect.Effect<string | undefined, ScriptDurabilityError>
    readonly recordVariables: (
      input: ScriptCallOrigin & { readonly variables: string; readonly now: number }
    ) => Effect.Effect<void, ScriptDurabilityError>
    readonly publish: (input: {
      readonly topic: string
      readonly payload: Readonly<Record<string, Schema.Json>>
      readonly now: number
      readonly access: ScriptEventAccess
    }) => Effect.Effect<number | undefined, ScriptDurabilityError>
  }
>()("@arden-hq/server/persistence/scripts/ScriptDurability") {}

export interface ScriptScratchEntry {
  readonly key: string
  readonly json: string
}

export type ScriptKvOp =
  | { readonly kind: "put"; readonly key: string; readonly json: string }
  | { readonly kind: "delete"; readonly key: string }

export class ScriptSessionKv extends Context.Service<
  ScriptSessionKv,
  {
    readonly load: (
      sessionId: string
    ) => Effect.Effect<ReadonlyArray<ScriptScratchEntry>, ScriptDurabilityError>
    readonly commit: (input: {
      readonly sessionId: string
      readonly ops: ReadonlyArray<ScriptKvOp>
      readonly now: number
    }) => Effect.Effect<void, ScriptDurabilityError>
  }
>()("@arden-hq/server/persistence/scripts/ScriptSessionKv") {}
