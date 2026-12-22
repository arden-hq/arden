import { Context, Effect, Schema } from "effect"
import type { ContextPin, ContextVmMode, ContextVmState } from "./model.js"
import { storeErrorFields } from "../errors.js"
import type { StoredMessageEnvelope } from "../transcript/model.js"

const CONTEXT_VM_OPERATIONS = [
  "state",
  "view",
  "pin",
  "unpin",
  "drop",
  "collapse",
  "flush",
  "mode",
  "materialize"
] as const
export type ContextVmOperation = (typeof CONTEXT_VM_OPERATIONS)[number]

export class ContextVmStoreError extends Schema.TaggedError<ContextVmStoreError>()(
  "ContextVmStoreError",
  {
    ...storeErrorFields({
      operations: CONTEXT_VM_OPERATIONS,
      reasons: ["invalid", "not_found", "conflict", "corrupt", "storage"]
    }),
    sessionId: Schema.optionalKey(Schema.NonEmptyString)
  }
) {}

export interface ContextVmView {
  readonly state: ContextVmState
  readonly messages: ReadonlyArray<StoredMessageEnvelope>
}

export type ContextVmPinResult =
  | {
      readonly kind: "pinned"
      readonly pin: ContextPin
      readonly usedTokens: number
      readonly budgetTokens: number
    }
  | {
      readonly kind: "over_budget"
      readonly requestedTokens: number
      readonly usedTokens: number
      readonly budgetTokens: number
    }

export type ContextVmChange =
  | {
      readonly kind: "recorded"
      readonly pinIds: ReadonlyArray<string>
      readonly blockIds: ReadonlyArray<string>
    }
  | { readonly kind: "refused"; readonly reason: string }

export type ContextVmMaterialized =
  | { readonly kind: "unchanged" }
  | {
      readonly kind: "rebuilt"
      readonly contextGeneration: number
      readonly messages: ReadonlyArray<StoredMessageEnvelope>
      readonly tombstoned: ReadonlyArray<string>
      readonly collapsed: ReadonlyArray<string>
    }

export interface ContextVmPinInput {
  readonly sessionId: string
  readonly pin: Omit<ContextPin, "pinnedAtGeneration">
  readonly budgetTokens: number
}

export interface ContextVmMaterializeInput {
  readonly sessionId: string
  readonly turnId: string
  readonly expectedGeneration: number
  readonly expectedIds: ReadonlyArray<string>
}

type Result<A> = Effect.Effect<A, ContextVmStoreError>

export class ContextVmStore extends Context.Service<
  ContextVmStore,
  {
    readonly state: (input: {
      readonly sessionId: string
      readonly defaultMode: ContextVmMode
    }) => Result<ContextVmState>
    readonly view: (input: {
      readonly sessionId: string
      readonly defaultMode: ContextVmMode
    }) => Result<ContextVmView>
    readonly pin: (input: ContextVmPinInput) => Result<ContextVmPinResult>
    readonly unpin: (input: {
      readonly sessionId: string
      readonly target: string
    }) => Result<ContextVmChange>
    readonly drop: (input: {
      readonly sessionId: string
      readonly blockId: string
    }) => Result<ContextVmChange>
    readonly collapse: (input: {
      readonly sessionId: string
      readonly collapseId: string
      readonly blockIds: ReadonlyArray<string>
      readonly summary: string
    }) => Result<ContextVmChange>
    readonly requestFlush: (sessionId: string) => Result<void>
    readonly setMode: (input: {
      readonly sessionId: string
      readonly mode: ContextVmMode
    }) => Result<void>
    readonly materialize: (input: ContextVmMaterializeInput) => Result<ContextVmMaterialized>
  }
>()("@arden-hq/server/persistence/context-vm/ContextVmStore") {}
