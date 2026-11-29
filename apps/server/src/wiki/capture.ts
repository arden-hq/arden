import type { ManagedFileRepositoryShape } from "@arden-hq/revisions/effect"
import { sha256Hex } from "@arden-hq/std/hash"
import { Effect } from "effect"

import type { MemoryCaptureBatchIdentity } from "../persistence/memory/store.js"
import { mapRevisionError, type WikiError } from "./errors.js"

export const captureBatchKey = (identity: MemoryCaptureBatchIdentity): string =>
  `memory-capture-final:${sha256Hex(
    JSON.stringify({
      version: 2,
      phase: "final",
      session_id: identity.sessionId,
      start: identity.start,
      end: identity.end,
      end_message_id: identity.endMessageId
    })
  )}`

export const captureSaveKey = (runId: string, request: unknown): string =>
  `memory-capture-save:${sha256Hex(JSON.stringify({ run_id: runId, request }))}`

export interface WikiCaptureMethods {
  readonly finalizeCaptureBatch: (
    batch: MemoryCaptureBatchIdentity
  ) => Effect.Effect<void, WikiError>
  readonly hasCaptureReceipt: (key: string) => Effect.Effect<boolean, WikiError>
}

export const makeWikiCaptureMethods = (
  repository: ManagedFileRepositoryShape
): WikiCaptureMethods => ({
  finalizeCaptureBatch: Effect.fn("Wiki.finalizeCaptureBatch")(function* (
    batch: MemoryCaptureBatchIdentity
  ) {
    const key = captureBatchKey(batch)
    yield* repository
      .finalizeIdempotencyReceipt(key, key)
      .pipe(Effect.mapError(mapRevisionError("update")))
  }),
  hasCaptureReceipt: Effect.fn("Wiki.hasCaptureReceipt")(function* (key: string) {
    return (
      (yield* repository
        .idempotencyReceipt(key)
        .pipe(Effect.mapError(mapRevisionError("read")))) !== null
    )
  })
})
